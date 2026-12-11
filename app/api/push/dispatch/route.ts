import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { serverClient } from "../../_server";
import { deliverWebPush, type PushEndpoint } from "../_webpush";

export const runtime = "nodejs";
export const maxDuration = 60;
type NotificationRow = { id: number; recipient_username: string | null; type: string; title: string; body: string; link_view: string | null; created_at: string };
type SubscriberRow = { id: number; username: string; endpoint: string; p256dh: string; auth: string; created_at: string; categories: Record<string, boolean>; active: boolean };
type DeliveryRow = { notification_id: number; subscription_id: number; status: string; attempts: number };

export async function POST(request: Request) {
  try {
    const db = serverClient();
    const { data: config, error: configError } = await db.from("push_server_config").select("*").eq("id", true).single();
    if (configError || !config) return NextResponse.json({ error: "Push not configured." }, { status: 503 });
    const received = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
    const secret = String(config.dispatch_secret || "");
    if (!received || received.length !== secret.length || !timingSafeEqual(Buffer.from(received), Buffer.from(secret))) {
      return NextResponse.json({ error: "Forbidden." }, { status: 403 });
    }

    const earliest = new Date(Date.now() - 72 * 3600_000).toISOString();
    const subs: SubscriberRow[] = [];
    const allNotifs: NotificationRow[] = [];
    const pageSize = 500;
    await Promise.all([
      (async () => {
        let after = 0;
        for (;;) {
          const { data, error } = await db.from("hub_notifications")
            .select("id,recipient_username,type,title,body,link_view,created_at")
            .not("recipient_username", "is", null).gte("created_at", earliest)
            .gt("id", after).order("id").limit(pageSize);
          if (error) throw error;
          if (!data?.length) break;
          allNotifs.push(...data);
          after = data[data.length - 1].id;
          if (data.length < pageSize) break;
        }
      })(),
      (async () => {
        let after = 0;
        for (;;) {
          const { data, error } = await db.from("push_subscriptions")
            .select("id,username,endpoint,p256dh,auth,created_at,categories,active")
            .eq("active", true).gt("id", after).order("id").limit(pageSize);
          if (error) throw error;
          if (!data?.length) break;
          subs.push(...data);
          after = data[data.length - 1].id;
          if (data.length < pageSize) break;
        }
      })(),
    ]);
    const grouped = new Map<string, SubscriberRow[]>();
    for (const sub of subs) grouped.set(sub.username, [...(grouped.get(sub.username) || []), sub]);
    const deliveries: { notification_id: number; subscription_id: number; status: string }[] = [];
    for (const n of allNotifs) for (const sub of grouped.get(n.recipient_username || "") || []) {
      if (new Date(n.created_at).getTime() < new Date(sub.created_at).getTime()) continue;
      const category = n.type === "campaign" ? "campaigns" : n.type === "milestones" ? "milestones" :
        n.type === "battles" ? "battles" : "announcements";
      if (sub.categories?.[category] === false) continue;
      deliveries.push({ notification_id: n.id, subscription_id: sub.id, status: "pending" });
    }
    // Ignore existing rows: previously sent pushes are never resent on the next cron tick.
    for (let i = 0; i < deliveries.length; i += 500) {
      const { error } = await db.from("push_deliveries").upsert(deliveries.slice(i, i + 500), {
        onConflict: "notification_id,subscription_id", ignoreDuplicates: true,
      });
      if (error) throw error;
    }

    // The dispatch function can run for at most one minute. Reclaim interrupted sends.
    const { error: recoveryError } = await db.from("push_deliveries")
      .update({ status: "retry", next_attempt_at: new Date().toISOString() })
      .eq("status", "sending").lt("updated_at", new Date(Date.now() - 120000).toISOString());
    if (recoveryError) throw recoveryError;
    const { data: pending, error: pe } = await db.from("push_deliveries").select("notification_id,subscription_id,status,attempts")
      .in("status", ["pending","retry"])
      .lte("next_attempt_at", new Date().toISOString()).order("next_attempt_at", { ascending: true }).limit(120);
    if (pe) throw pe;
    const selected = (pending || []) as DeliveryRow[];
    const subMap = new Map(subs.map(sub => [sub.id, sub]));
    const notifMap = new Map(allNotifs.map(n => [n.id, n]));
    let sent = 0, failed = 0;
    for (let i = 0; i < selected.length; i += 8) {
      await Promise.all(selected.slice(i, i + 8).map(async row => {
        const sub = subMap.get(row.subscription_id);
        const n = notifMap.get(row.notification_id);
        const category = n?.type === "campaign" ? "campaigns" : n?.type === "milestones" ? "milestones" :
          n?.type === "battles" ? "battles" : "announcements";
        if (!sub || !n || sub.username !== n.recipient_username || sub.categories?.[category] === false ||
            new Date(n.created_at) < new Date(sub.created_at)) {
          const { error } = await db.from("push_deliveries").update({ status: "expired" })
            .eq("notification_id", row.notification_id).eq("subscription_id", row.subscription_id)
            .in("status", ["pending", "retry"]);
          if (error) throw error;
          return;
        }
        const { data: claimed, error: claimError } = await db.from("push_deliveries")
          .update({ status: "sending", attempts: row.attempts + 1, updated_at: new Date().toISOString() })
          .eq("notification_id", row.notification_id).eq("subscription_id", row.subscription_id)
          .in("status", ["pending","retry"]).select("notification_id").maybeSingle();
        if (claimError) throw claimError;
        if (!claimed) return;
        try {
          await deliverWebPush(sub as PushEndpoint, config, {
            id: n.id, title: n.title, body: n.body, link_view: n.link_view || "dashboard",
          });
          sent++;
          await db.from("push_deliveries").update({ status:"sent", updated_at:new Date().toISOString(),last_error:null })
            .eq("notification_id",n.id).eq("subscription_id",sub.id);
          await db.from("push_subscriptions").update({ last_success_at:new Date().toISOString() }).eq("id",sub.id);
        } catch (error) {
          failed++;
          const status = (error as { status?: number }).status;
          if (status === 404 || status === 410) {
            await db.from("push_subscriptions").update({ active:false,updated_at:new Date().toISOString() }).eq("id",sub.id);
          }
          await db.from("push_deliveries").update({
            status: status === 404 || status === 410 ? "expired" : "retry",
            next_attempt_at: new Date(Date.now() + Math.min(60, (row.attempts + 1) ** 2 * 2) * 60000).toISOString(),
            last_error: error instanceof Error ? error.message.slice(0,150) : "Delivery error",
            updated_at:new Date().toISOString(),
          }).eq("notification_id",n.id).eq("subscription_id",sub.id);
        }
      }));
    }
    return NextResponse.json({ ok:true, sent, failed, queued:deliveries.length, processed:selected.length });
  } catch (error) {
    return NextResponse.json({ error:error instanceof Error?error.message:"Dispatch unavailable." }, { status:503 });
  }
}
