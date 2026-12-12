"use client";

import {useEffect, useRef, useState} from "react";
import {Bell, CheckCheck, Smartphone, BellRing, BellOff, Send} from "lucide-react";
import type {Profile} from "./shared";
import {supabase} from "./supabase";

type Notice={id:number;title:string;body:string;read_at?:string;created_at:string;link_view?:string};
type Categories=Record<"campaigns"|"milestones"|"battles"|"announcements",boolean>;
const defaults: Categories={campaigns:true,milestones:true,battles:true,announcements:true};
const categoryLabels: {key:keyof Categories;label:string}[]=[
  {key:"campaigns",label:"Campaign updates"},
  {key:"milestones",label:"Incentive milestones"},
  {key:"battles",label:"Arranged battles"},
  {key:"announcements",label:"Agency announcements"},
];
const base64URL=(bytes:Uint8Array)=>btoa(Array.from(bytes,byte=>String.fromCharCode(byte)).join("")).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");
const asUint=(buffer:ArrayBuffer|null)=>buffer?new Uint8Array(buffer):new Uint8Array();

export default function Notifications({profile,onOpen}:{profile:Profile;onOpen:(view:string)=>void}){
  const [items,setItems]=useState<Notice[]>([]);
  const [open,setOpen]=useState(false);
  const [pushKey,setPushKey]=useState("");
  const [pushEnabled,setPushEnabled]=useState(false);
  const [pushBusy,setPushBusy]=useState(false);
  const [pushMessage,setPushMessage]=useState("");
  const [categories,setCategories]=useState<Categories>(defaults);
  const [canPush,setCanPush]=useState(true);
  const ref=useRef<HTMLDivElement>(null);
  const isIOS=typeof navigator!=="undefined"&&/iPad|iPhone|iPod/.test(navigator.userAgent);
  const isInstalled=typeof window!=="undefined"&&(
    window.matchMedia("(display-mode: standalone)").matches ||
    Boolean((navigator as Navigator & {standalone?:boolean}).standalone)
  );

  const headers=async(json=false)=>{
    const token=(await supabase?.auth.getSession())?.data.session?.access_token;
    const h=new Headers();
    if(token)h.set("Authorization",`Bearer ${token}`);
    if(json)h.set("Content-Type","application/json");
    return h;
  };
  const load=async()=>{
    try {
      const r=await fetch(`/api/notifications?creator=${encodeURIComponent(profile.username)}`,{headers:await headers(),cache:"no-store"});
      if(!r.ok)return;
      const data=await r.json();
      setItems(data.notifications||[]);
    } catch {/* Keep existing notifications when offline. */}
  };
  useEffect(()=>{void load();const t=setInterval(()=>void load(),12000);return()=>clearInterval(t);},[profile.username]);
  useEffect(()=>{
    const handler=(event:MouseEvent)=>{if(ref.current&&!ref.current.contains(event.target as Node))setOpen(false);};
    document.addEventListener("mousedown",handler);
    return()=>document.removeEventListener("mousedown",handler);
  },[]);
  const checkPhone=async()=>{
    if(!("serviceWorker" in navigator)||!("PushManager" in window)||!("Notification" in window)){
      setCanPush(false);return;
    }
    try{
      const reg=await navigator.serviceWorker.register("/push-sw.js",{scope:"/"});
      const sub=await reg.pushManager.getSubscription();
      const url=sub?`?endpoint=${encodeURIComponent(sub.endpoint)}`:"";
      const response=await fetch("/api/push/subscription"+url,{headers:await headers(),cache:"no-store"});
      if(!response.ok)throw new Error("Push setup is unavailable.");
      const data=await response.json();
      setPushKey(data.publicKey||"");
      setPushEnabled(Boolean(data.subscribed)&&Notification.permission==="granted");
      setCategories({...defaults,...data.categories});
    }catch{setPushMessage("Phone alert setup is temporarily unavailable.");}
  };
  useEffect(()=>{void checkPhone();},[profile.username]);
  useEffect(()=>{if(open)void checkPhone();},[open,profile.username]);

  const unread=items.filter(x=>!x.read_at).length;
  const mark=async()=>{
    const ids=items.filter(x=>!x.read_at).map(x=>x.id);
    if(!ids.length)return;
    try {
      const r=await fetch("/api/notifications",{method:"POST",headers:await headers(true),body:JSON.stringify({action:"read",ids})});
      if(!r.ok)throw new Error("Failed to mark notifications as read.");
      setItems(v=>v.map(x=>({...x,read_at:x.read_at||new Date().toISOString()})));
    }catch{setPushMessage("Unable to mark notifications as read.");}
  };

  const enablePhone=async()=>{
    if(isIOS&&!isInstalled){setPushMessage("iPhone: Open Safari's Share menu, choose Add to Home Screen, then open the installed Creator Hub and enable alerts.");return;}
    if(!canPush){setPushMessage("This browser doesn't support Web Push. Try Safari on an installed iPhone app or Chrome on Android.");return;}
    setPushBusy(true);setPushMessage("");
    try {
      // Permission must be requested directly from this button tap, especially on iOS.
      const permission=await Notification.requestPermission();
      if(permission!=="granted")throw new Error("Notifications were not allowed. Enable them in your phone settings.");
      const reg=await navigator.serviceWorker.register("/push-sw.js",{scope:"/"});
      const ready=await navigator.serviceWorker.ready;
      const response=await fetch("/api/push/subscription",{headers:await headers(),cache:"no-store"});
      const data=await response.json();
      const key=pushKey||data.publicKey;
      if(!key)throw new Error("The agency's push key is not ready.");
      const padded=key.replace(/-/g,"+").replace(/_/g,"/").padEnd(Math.ceil(key.length/4)*4,"=");
      const binary=Uint8Array.from(atob(padded),c=>c.charCodeAt(0));
      let existing=await ready.pushManager.getSubscription();
      const oldKey=existing?.options.applicationServerKey;
      if(existing&&oldKey&&base64URL(new Uint8Array(oldKey))!==base64URL(binary)){
        await existing.unsubscribe();
        existing=null;
      }
      const sub=existing||await ready.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:binary});
      const p256dh=base64URL(asUint(sub.getKey("p256dh")));
      const auth=base64URL(asUint(sub.getKey("auth")));
      const r=await fetch("/api/push/subscription",{method:"POST",headers:await headers(true),
        body:JSON.stringify({action:"subscribe",endpoint:sub.endpoint,keys:{p256dh,auth},categories})});
      if(!r.ok){const detail=await r.json().catch(()=>({}));throw new Error(detail.error||"Phone activation failed.");}
      setPushEnabled(true);
      setPushMessage("Phone alerts are enabled. Use Test alert to check your phone.");
      void reg; 
    }catch(err){setPushMessage(err instanceof Error?err.message:"Could not enable phone alerts.");}
    finally{setPushBusy(false);}
  };
  const disablePhone=async()=>{
    setPushBusy(true);
    try{
      const reg=await navigator.serviceWorker.ready;
      const sub=await reg.pushManager.getSubscription();
      if(sub){
        const r=await fetch("/api/push/subscription",{method:"POST",headers:await headers(true),
          body:JSON.stringify({action:"unsubscribe",endpoint:sub.endpoint})});
        if(!r.ok)throw new Error("Couldn't remove this phone from alerts.");
        await sub.unsubscribe();
      }
      setPushEnabled(false);setPushMessage("Phone alerts disabled on this device.");
    }catch(err){setPushMessage(err instanceof Error?err.message:"Unable to disable alerts.");}
    finally{setPushBusy(false);}
  };
  const toggleCategory=async(key:keyof Categories)=>{
    const newCategories={...categories,[key]:!categories[key]};
    setCategories(newCategories);
    try{
      const reg=await navigator.serviceWorker.ready;
      const sub=await reg.pushManager.getSubscription();
      if(!sub)return;
      const r=await fetch("/api/push/subscription",{method:"POST",headers:await headers(true),
        body:JSON.stringify({action:"preferences",endpoint:sub.endpoint,categories:newCategories})});
      if(!r.ok)throw new Error("Could not save preferences.");
    }catch{setCategories(categories);setPushMessage("Unable to save alert preferences.");}
  };
  const test=async()=>{
    setPushBusy(true);
    setPushMessage("");
    try{
      if(!("Notification" in window)||Notification.permission!=="granted") {
        throw new Error("Your phone has not allowed notifications. Enable alerts in your phone's app settings.");
      }
      const reg=await navigator.serviceWorker.ready;
      const subscription=await reg.pushManager.getSubscription();
      if(!subscription) throw new Error("This phone is not registered. Turn phone alerts on again.");
      const r=await fetch("/api/push/subscription",{
        method:"POST",headers:await headers(true),
        body:JSON.stringify({action:"test",endpoint:subscription.endpoint}),
      });
      const data=await r.json();
      if(!r.ok)throw new Error(data.error||"The phone push service did not accept the test.");
      setPushMessage("Test sent to your phone's push service. Check the lock screen or notification centre. If nothing appears, check your phone's notification settings and Focus/Do Not Disturb.");
      void load();
    }catch(err){setPushMessage(err instanceof Error?err.message:"Could not send a system notification.");}
    finally{setPushBusy(false);}
  };
  return <div className="notification-wrap" ref={ref}>
    <button type="button" className="notification-button platinum-alerts-trigger" onClick={()=>setOpen(!open)} aria-label={`Alerts${unread ? `, ${unread} unread` : ""}`} aria-expanded={open}><Bell size={20}/><span className="platinum-alerts-label">Alerts</span>{unread>0&&<span className="platinum-alerts-unread">{unread>9?"9+":unread}</span>}</button>
    {open&&<div className="notification-pop platinum-phone-notifications">
      <div className="notification-head"><b>Notifications</b><button onClick={()=>void mark()}><CheckCheck size={15}/> Mark read</button></div>
      <section className="platinum-push-setup">
        <div className="platinum-push-heading"><Smartphone size={19}/><div><strong>Phone lock-screen alerts</strong><small>{pushEnabled?"System push enabled on this device":"Get alerts in your phone notification tray, even with the app closed"}</small></div></div>
        {isIOS&&!isInstalled&&<p className="platinum-push-hint">iPhone: Open this website in Safari, tap Share → Add to Home Screen, then open Creator Hub from the Home Screen. iOS 16.4 or later is required for phone push alerts.</p>}
        {typeof window!=="undefined"&&"Notification" in window&&Notification.permission==="denied"&&<p className="platinum-push-hint">Notifications are blocked in your phone settings. Allow notifications for Creator Hub, then try again.</p>}
        {pushEnabled&&<details className="platinum-push-hint">
          <summary>Show alerts on my lock screen</summary>
          <p>{isIOS
            ? "On iPhone, open Settings → Notifications → the installed dashboard app. Turn on Allow Notifications and select Lock Screen. If you use Focus, allow the app in that Focus."
            : "On Android, open Settings → Notifications → Lock screen notifications and allow notifications. Check that notifications are also allowed for the dashboard or its browser. Menu names vary by phone."}</p>
          <p>Keep each alert category you want switched on below.</p>
        </details>}
        <div className="platinum-push-actions">
          <button type="button" disabled={pushBusy} onClick={()=>void(pushEnabled?disablePhone():enablePhone())}>
            {pushEnabled?<BellOff size={15}/>:<BellRing size={15}/>} {pushEnabled?"Turn off phone alerts":"Enable phone alerts"}
          </button>
          {pushEnabled&&<button type="button" disabled={pushBusy} onClick={()=>void test()}><Send size={14}/> Send lock-screen test</button>}
        </div>
        {pushEnabled&&<div className="platinum-push-categories">{categoryLabels.map(item=><label key={item.key}>
          <input type="checkbox" checked={categories[item.key]} onChange={()=>void toggleCategory(item.key)}/>
          {item.label}
        </label>)}</div>}
        {pushMessage&&<p className="platinum-push-message" role="status">{pushMessage}</p>}
      </section>
      <div className="platinum-push-inbox">
        {!items.length&&<div className="empty-state">No notifications yet.</div>}
        {items.slice(0,12).map(n=><button type="button" className={`notification-item ${!n.read_at?"unread":""}`} key={n.id}
          onClick={()=>{if(n.link_view)onOpen(n.link_view);setOpen(false)}}>
          <b>{n.title}</b><span>{n.body}</span><small>{new Date(n.created_at).toLocaleString()}</small>
        </button>)}
      </div>
    </div>}
  </div>;
}
