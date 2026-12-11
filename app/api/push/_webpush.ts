import { createCipheriv, createECDH, createHmac, createPrivateKey, randomBytes, sign } from "node:crypto";

export type PushEndpoint = { endpoint: string; p256dh: string; auth: string };
export type PushKeys = { vapid_public_key: string; vapid_private_key: string };
const base = (value: Buffer | string) => Buffer.isBuffer(value) ? value.toString("base64url") : Buffer.from(value).toString("base64url");

export function validPushEndpoint(endpoint: string) {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash) return false;
    const host = url.hostname.toLowerCase();
    return host === "fcm.googleapis.com" || host === "fcm-xm.googleapis.com"
      || host === "updates.push.services.mozilla.com" || host === "push.services.mozilla.com"
      || host === "web.push.apple.com" || host.endsWith(".push.apple.com")
      || host.endsWith(".notify.windows.com");
  } catch { return false; }
}

const hkdf = (salt: Buffer, data: Buffer, info: Buffer, length: number) => {
  const prk = createHmac("sha256", salt).update(data).digest();
  let previous = Buffer.alloc(0);
  let output = Buffer.alloc(0);
  let counter = 0;
  while (output.length < length) {
    previous = createHmac("sha256", prk)
      .update(Buffer.concat([previous, info, Buffer.from([++counter])])).digest();
    output = Buffer.concat([output, previous]);
  }
  return output.subarray(0, length);
};

function encrypt(payload: Buffer, subscription: PushEndpoint) {
  const uaPublic = Buffer.from(subscription.p256dh, "base64url");
  const auth = Buffer.from(subscription.auth, "base64url");
  if (uaPublic.length !== 65 || uaPublic[0] !== 4 || auth.length !== 16) throw new Error("Invalid subscription keys.");
  const server = createECDH("prime256v1");
  server.generateKeys();
  const asPublic = server.getPublicKey();
  const shared = server.computeSecret(uaPublic);
  const ikm = hkdf(auth, shared, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]), 32);
  const salt = randomBytes(16);
  const cek = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const plaintext = Buffer.concat([payload, Buffer.from([2])]);
  if (plaintext.length + 16 > 4096) throw new Error("Push message is too large.");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return Buffer.concat([salt, Buffer.from([0, 0, 16, 0, asPublic.length]), asPublic, encrypted]);
}

function vapidToken(endpoint: string, keys: PushKeys) {
  const publicKey = Buffer.from(keys.vapid_public_key, "base64url");
  const privateKey = Buffer.from(keys.vapid_private_key, "base64url");
  if (publicKey.length !== 65 || privateKey.length !== 32) throw new Error("Invalid server push keys.");
  const privateJwk = {
    kty: "EC" as const, crv: "P-256" as const, x: base(publicKey.subarray(1, 33)),
    y: base(publicKey.subarray(33)), d: base(privateKey),
  };
  const header = base(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const body = base(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + (12 * 60 * 60),
    sub: "https://managment-dash.vercel.app",
  }));
  const message = `${header}.${body}`;
  const signature = sign("sha256", Buffer.from(message), { key: createPrivateKey({ key: privateJwk, format: "jwk" }), dsaEncoding: "ieee-p1363" });
  return `${message}.${base(signature)}`;
}

export async function deliverWebPush(subscription: PushEndpoint, keys: PushKeys, data: {
  title: string; body: string; link_view?: string; id: number;
}) {
  if (!validPushEndpoint(subscription.endpoint)) throw new Error("Unrecognised push service endpoint.");
  const message = Buffer.from(JSON.stringify({
    title: data.title.slice(0, 110), body: data.body.slice(0, 500),
    view: data.link_view || "dashboard", id: data.id,
  }), "utf8");
  const encrypted = encrypt(message, subscription);
  const response = await fetch(subscription.endpoint, {
    method: "POST",
    headers: {
      "Authorization": `vapid t=${vapidToken(subscription.endpoint, keys)}, k=${keys.vapid_public_key}`,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      "TTL": "86400",
      "Urgency": "normal",
    },
    body: new Uint8Array(encrypted),
    signal: AbortSignal.timeout(10000),
  });
  if (![200, 201, 202].includes(response.status)) {
    throw Object.assign(new Error(`Push service returned ${response.status}`), { status: response.status });
  }
  return response.status;
}
