import { NextResponse } from "next/server";
import { currentCreator } from "../../creator-login/session";
import { serverClient, staffFromRequest } from "../../_server";
import { deliverWebPush, validPushEndpoint } from "../_webpush";

export const runtime = "nodejs";
const clean = (value: string) => value.trim().replace(/^@/, "").toLowerCase();

async function loggedInUser(request: Request) {
  const creator = await currentCreator();
  if (creator) return clean(creator);
  const staff = await staffFromRequest(request);
  return staff ? clean(staff.username) : null;
}
function publicSettings(row: Record<string, unknown> | null) {
  return { subscribed: Boolean(row?.active), categories: row?.categories || {
    campaigns: true, milestones: true, battles: true, announcements: true,
  } };
}
export async function GET(request: Request) {
  try {
    const username = await loggedInUser(request);
    if (!username) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
    const db = serverClient();
    const { data: config, error } = await db.from("push_server_config").select("vapid_public_key").eq("id", true).single();
    if (error || !config?.vapid_public_key) return NextResponse.json({ error: "Phone alerts are not configured." }, { status: 503 });
    const endpoint = new URL(request.url).searchParams.get("endpoint");
    let existing = null;
    if (endpoint && endpoint.length <= 2048) {
      const result = await db.from("push_subscriptions").select("active,categories")
        .eq("endpoint", endpoint).eq("username", username).maybeSingle();
      existing = result.data;
    }
    return NextResponse.json({ publicKey: config.vapid_public_key, ...publicSettings(existing) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Could not load notification preferences." }, { status: 503 });
  }
}

export async function POST(request: Request) {
  try {
    const username = await loggedInUser(request);
    if (!username) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
    const input = await request.json() as { action?: string; endpoint?: string; keys?: { p256dh?: string; auth?: string }; categories?: Record<string, boolean> };
    const db = serverClient();
    if (input.action === "test") {
      if (typeof input.endpoint !== "string" || !validPushEndpoint(input.endpoint)) {
        return NextResponse.json({ error: "Enable phone notifications on this device before testing." }, { status: 400 });
      }
      const { data: subscription, error: subscriptionError } = await db.from("push_subscriptions")
        .select("id,endpoint,p256dh,auth").eq("username", username).eq("endpoint", input.endpoint)
        .eq("active", true).maybeSingle();
      if (subscriptionError) throw subscriptionError;
      if (!subscription) {
        return NextResponse.json({ error: "This phone is not subscribed. Tap Enable phone alerts first." }, { status: 409 });
      }
      const since = new Date(Date.now() - 120000).toISOString();
      const { data: recent } = await db.from("hub_notifications").select("id")
        .eq("recipient_username", username).eq("type", "test").gte("created_at", since).limit(1);
      if (recent?.length) return NextResponse.json({ error: "You can send another test in two minutes." }, { status: 429 });
      const { data: notification, error: notificationError } = await db.from("hub_notifications").insert({
        recipient_username: username, type: "test", title: "Platinum phone alerts are working!",
        body: "This is a real system push notification. Future campaign, incentive and battle updates can appear here too.",
        link_view: "dashboard",
      }).select("id").single();
      if (notificationError || !notification) throw notificationError || new Error("Could not create test notification.");
      const { data: keys, error: configError } = await db.from("push_server_config")
        .select("vapid_public_key,vapid_private_key").eq("id", true).single();
      if (configError || !keys) throw configError || new Error("Push keys are unavailable.");
      // Send directly so the test confirms system push rather than only the in-app inbox.
      try {
        const pushStatus = await deliverWebPush(subscription, keys, {
          id: notification.id,
          title: "Platinum phone alerts are working!",
          body: "This is a real system push notification. Future campaign, incentive and battle updates can appear here too.",
          link_view: "dashboard",
        });
        await db.from("push_deliveries").upsert({
          notification_id: notification.id, subscription_id: subscription.id,
          status: "sent", attempts: 1, updated_at: new Date().toISOString(),
        }, { onConflict: "notification_id,subscription_id" });
        await db.from("push_subscriptions").update({ last_success_at: new Date().toISOString() }).eq("id",subscription.id);
        return NextResponse.json({
          ok: true, acceptedByPushService: true, pushStatus,
          message: "Push service accepted the phone notification. Check your notification tray or lock screen.",
        });
      } catch (error) {
        // Preserve the notification in the in-app inbox and queue it for automatic retry.
        await db.from("push_deliveries").upsert({
          notification_id: notification.id, subscription_id: subscription.id,
          status: "retry", attempts: 1, next_attempt_at: new Date(Date.now() + 60000).toISOString(),
          last_error: error instanceof Error ? error.message.slice(0,150) : "Push delivery failed",
          updated_at: new Date().toISOString(),
        }, { onConflict: "notification_id,subscription_id" });
        return NextResponse.json({
          error: "Phone push service did not accept the alert. A retry is scheduled. Check notifications permission or re-enable alerts.",
        }, { status: 502 });
      }
    }
    if (typeof input.endpoint !== "string" || input.endpoint.length > 2048 || !validPushEndpoint(input.endpoint)) {
      return NextResponse.json({ error: "This phone's push service is not supported." }, { status: 400 });
    }
    if (input.action === "unsubscribe") {
      const { error } = await db.from("push_subscriptions").delete()
        .eq("endpoint", input.endpoint).eq("username", username);
      if (error) throw error;
      return NextResponse.json({ ok: true });
    }
    if (input.action === "preferences") {
      const categories = sanitizeCategories(input.categories);
      const { error } = await db.from("push_subscriptions").update({ categories, updated_at: new Date().toISOString() })
        .eq("endpoint", input.endpoint).eq("username", username);
      if (error) throw error;
      return NextResponse.json({ ok: true, categories });
    }
    if (input.action !== "subscribe") return NextResponse.json({ error: "Invalid action." }, { status: 400 });
    const p256dh = input.keys?.p256dh || "";
    const auth = input.keys?.auth || "";
    if (!/^[A-Za-z0-9_-]{80,100}$/.test(p256dh) || !/^[A-Za-z0-9_-]{20,28}$/.test(auth)
      || Buffer.from(p256dh, "base64url").length !== 65 || Buffer.from(auth, "base64url").length !== 16) {
      return NextResponse.json({ error: "Invalid phone notification keys." }, { status: 400 });
    }
    const { data: existing } = await db.from("push_subscriptions").select("username,categories")
      .eq("endpoint", input.endpoint).maybeSingle();
    if (existing && existing.username !== username) {
      return NextResponse.json({ error: "This device is linked to another account. Unsubscribe it there first." }, { status: 409 });
    }
    const { error } = await db.from("push_subscriptions").upsert({
      username, endpoint: input.endpoint, p256dh, auth, active: true,
      categories: existing?.categories || sanitizeCategories(input.categories),
      updated_at: new Date().toISOString(),
    }, { onConflict: "endpoint" });
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Phone notifications could not be updated." }, { status: 503 });
  }
}
function sanitizeCategories(categories: unknown) {
  const values = (typeof categories === "object" && categories !== null ? categories : {}) as Record<string, unknown>;
  return Object.fromEntries(["campaigns", "milestones", "battles", "announcements"].map(key => [key, values[key] !== false]));
}
