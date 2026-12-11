"use client";
import {useEffect,useState} from "react";
import {Download, ExternalLink, Megaphone, Share2, Trash2, Upload} from "lucide-react";
import {supabase} from "./supabase";

const CAMPAIGN_URL="https://www.tiktok.com/live/reflow/campaign-center?coverUrl=https%3A%2F%2Fp16-webcast-no.tiktokcdn-eu.com%2Fwebcast-no%2Fsub_d1ac9258960e10508e90a238856c248ffdc926aa624dad8ffc4acde2078d9979_1784292650354917~tplv-obj.png&enter_from_merge=live_take_page_campaign_center_new";

async function authHeaders(): Promise<Headers>{
  const headers = new Headers();
  const sessionResult = await supabase?.auth.getSession();
  const token = sessionResult?.data.session?.access_token;
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return headers;
}

type Banner={id:number;title:string;image_url:string;created_at:string;artwork?:Partial<Record<'vertical'|'horizontal',{url:string}>>};

function safeFileName(title:string,contentType:string){
  const ext=contentType.includes("png")?"png":contentType.includes("webp")?"webp":"jpg";
  const base=(title||"campaign-banner").trim().replace(/[^a-z0-9]+/gi,"-").replace(/^-+|-+$/g,"").toLowerCase()||"campaign-banner";
  return `${base}.${ext}`;
}

async function saveBanner(b:Banner,setStatus:(value:string)=>void){
  setStatus("Preparing banner…");
  try{
    const response=await fetch(b.image_url,{cache:"no-store"});
    if(!response.ok)throw new Error("Could not load banner");
    const blob=await response.blob();
    const file=new File([blob],safeFileName(b.title,blob.type),{type:blob.type||"image/jpeg"});

    if(typeof navigator!=="undefined" && navigator.share && (!navigator.canShare || navigator.canShare({files:[file]}))){
      try{
        await navigator.share({files:[file],title:b.title});
        setStatus("Choose Save Image / Save to Photos to add it to your camera roll.");
        return;
      }catch(error){
        if(error instanceof DOMException && error.name==="AbortError"){
          setStatus("");
          return;
        }
      }
    }

    const objectUrl=URL.createObjectURL(blob);
    const a=document.createElement("a");
    a.href=objectUrl;
    a.download=file.name;
    a.rel="noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(()=>URL.revokeObjectURL(objectUrl),1500);
    setStatus("Banner saved to your device downloads.");
  }catch{
    window.open(b.image_url,"_blank","noopener,noreferrer");
    setStatus("Banner opened. Press and hold the image to save it to Photos.");
  }
}

export function CreatorCampaignBanners(){
  const [items,setItems]=useState<Banner[]>([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const [saving,setSaving]=useState<number|null>(null);
  const [status,setStatus]=useState<Record<number,string>>({});
  useEffect(()=>{
    let mounted=true;
    fetch("/api/campaign-banners",{cache:"no-store"})
      .then(async response=>{if(!response.ok)throw new Error("Campaign artwork could not be loaded.");return response.json();})
      .then(data=>{if(mounted)setItems(Array.isArray(data.banners)?data.banners:[]);})
      .catch(()=>{if(mounted)setError("Campaign artwork is temporarily unavailable. You can still open TikTok Campaign Centre.");})
      .finally(()=>{if(mounted)setLoading(false);});
    return ()=>{mounted=false;};
  },[]);
  const runSave=async(b:Banner)=>{
    setSaving(b.id);
    await saveBanner(b,(value)=>setStatus(prev=>({...prev,[b.id]:value})));
    setSaving(null);
  };
  return <section className="platinum-campaign-gallery" aria-label="Agency campaign artwork">
    <div className="platinum-campaign-gallery-heading">
      <div><span className="eyebrow">FROM PLATINUM MANAGEMENT</span><h2>Campaign posters & banners</h2><p>Artwork shared by your agency. Save it to your phone or use it in your LIVE.</p></div>
      {!loading && !error && <span className="platinum-campaign-count">{items.length} {items.length===1?"poster":"posters"} available</span>}
    </div>
    {loading ? <div className="platinum-campaign-empty">Loading agency campaign posters…</div> :
    error ? <div className="platinum-campaign-empty">{error}</div> :
    !items.length ? <div className="platinum-campaign-empty">
      <Megaphone size={30}/><h3>No campaign posters yet</h3><p>Agency managers can upload posters in Admin. In the meantime, check the official TikTok Campaign Centre for current opportunities.</p>
      <a href={CAMPAIGN_URL} target="_blank" rel="noopener noreferrer">Explore TikTok campaigns <ExternalLink size={15}/></a>
    </div> : <div className="platinum-campaign-grid">
      {items.map(b=><article className="platinum-campaign-poster" key={b.id}>
        <div className="platinum-campaign-art"><img src={b.image_url} alt={b.title} loading="lazy"/></div>
        <div className="platinum-campaign-poster-body">
          <span className="platinum-campaign-poster-tag"><Megaphone size={13}/> AGENCY CAMPAIGN ARTWORK</span>
          <h3>{b.title}</h3>
          <p>Confirm eligibility, campaign dates and rewards inside TikTok before joining.</p>
          <div className="platinum-campaign-poster-actions">
            {b.artwork ? (['vertical','horizontal'] as const).map(format=>{
              const art=b.artwork?.[format];
              return art && <button key={format} type="button" disabled={saving===b.id} onClick={()=>void runSave({...b,image_url:art.url,title:b.title+'-'+format})}><Download size={16}/>Save {format}</button>;
            }) : <button type="button" disabled={saving===b.id} onClick={()=>void runSave(b)}><Download size={16}/>{saving===b.id?"Preparing…":"Save poster"}</button>}
            <a href={CAMPAIGN_URL} target="_blank" rel="noopener noreferrer">Campaign info <ExternalLink size={15}/></a>
          </div>
          {status[b.id] && <small className="platinum-campaign-save-status" role="status">{status[b.id]}</small>}
        </div>
      </article>)}
    </div>}
  </section>;
}

export function AdminCampaignBanners(){
  const [items,setItems]=useState<Banner[]>([]);
  const [msg,setMsg]=useState('');
  const [busy,setBusy]=useState(false);
  const load=()=>fetch('/api/campaign-banners',{cache:'no-store'}).then(r=>r.json()).then(x=>setItems(x.banners||[]));
  useEffect(()=>{void load()},[]);
  const upload=async(event:React.FormEvent<HTMLFormElement>)=>{
    event.preventDefault();
    if(busy)return;
    const form=event.currentTarget;
    const data=new FormData(form);
    const formats=['vertical','horizontal'] as const;
    for(const key of formats){
      const file=data.get(key);
      if(!(file instanceof File) || !file.size)data.delete(key);
    }
    if(!formats.some(key=>data.has(key)))return setMsg('Choose a vertical or horizontal banner first.');
    setBusy(true);
    setMsg('');
    try{
      const response=await fetch('/api/campaign-banners',{method:'POST',headers:await authHeaders(),body:data});
      if(response.status===413)throw new Error('These images are too large to upload together. Use smaller copies and try again.');
      if(!response.ok)throw new Error((await response.json()).error||'Upload failed.');
      form.reset();
      setMsg('Campaign artwork uploaded.');
      await load();
    }catch(error){setMsg(error instanceof Error?error.message:'Upload failed. Please try again.');}
    finally{setBusy(false);}
  };
  const remove=async(id:number)=>{if(!confirm('Remove this campaign banner?'))return;const headers=await authHeaders();headers.set('Content-Type','application/json');await fetch('/api/campaign-banners',{method:'DELETE',headers,body:JSON.stringify({id})});load()};
  return <section className="panel campaign-admin-panel">
    <div className="quick-chat-head"><Megaphone/><div><h2>Creator campaign banners</h2><p>Add either format or both for the same campaign.</p></div></div>
    <form className="campaign-upload-row" onSubmit={upload}>
      <input name="title" aria-label="Campaign title" placeholder="Campaign title"/>
      {(['vertical','horizontal'] as const).map(format=><label key={format}>
        {format==='vertical'?'Vertical banner (portrait)':'Horizontal banner (landscape)'}
        <input name={format} type="file" accept="image/png,image/jpeg,image/webp"/>
      </label>)}
      <button className="primary-button" disabled={busy} type="submit"><Upload size={16}/>{busy?'Uploading…':'Upload campaign artwork'}</button>
    </form>
    {msg&&<div className="admin-message" role="status">{msg}</div>}
    <div className="campaign-admin-list">{items.map(b=><div key={b.id}><span><b>{b.title}</b><small>{new Date(b.created_at).toLocaleDateString('en-GB')}</small></span><button className="danger-button" onClick={()=>remove(b.id)}><Trash2 size={15}/> Remove</button></div>)}</div></section>}
