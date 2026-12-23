"use node";
// Phase 5e step 4 (Nov 5): phone alerts (Web Push). The portal's push key pair is made here the first time someone turns
// alerts on and kept in the pushKeys table (approved pick #2: no key for Heston to paste). The private half never leaves
// the backend. Each alert goes to every phone the person turned on; a phone that's gone (404/410) is dropped.
import webpush from "web-push";
import http2 from "node:http2";
import { createPrivateKey, sign } from "node:crypto";
import { v, ConvexError } from "convex/values";
import { internalAction, action } from "./lib/functions";
import { type ActionCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { SUPPORT } from "./lib/email";
import { demoFlag } from "./lib/demo";
import { pathIn } from "./lib/linkIn";

// D218 review M3: Web Push goes out through node:https, which the demo fetch guard can't see, so the demo has no phone
// alerts at all (a visitor could otherwise point one at any address).
const NO_DEMO = "Phone alerts are off in the demo. In your own portal, they go to the phones you turn on.";

/** The public key a phone needs to turn alerts on (made once, on the first ask). Owner and team only. */
export const ensureKey = action({ whenReadOnly: true,
  args: {},
  handler: async (ctx): Promise<string> => {
    if (demoFlag()) throw new ConvexError(NO_DEMO);
    if (!(await ctx.runQuery(internal.bell.canAlert, {}))) throw new ConvexError("Not allowed.");
    const have = await ctx.runQuery(internal.bell.keyPair, {});
    if (have) return have.publicKey;
    const k = webpush.generateVAPIDKeys();
    await ctx.runMutation(internal.bell.saveKeyPair, { publicKey: k.publicKey, privateKey: k.privateKey });
    return (await ctx.runQuery(internal.bell.keyPair, {}))!.publicKey; // another phone may have saved first
  },
});

export const send = internalAction({
  // App build N2: appOnly sends to the iPhone app only (a client's Inbox alerts). MT3: `business` is the one it's about;
  // the app icon's number is counted here (`badge` is only from alerts scheduled before that).
  args: { userId: v.id("users"), head: v.string(), body: v.string(), url: v.string(), tag: v.string(), badge: v.optional(v.number()), business: v.optional(v.id("businesses")), appOnly: v.optional(v.boolean()) },
  handler: async (ctx, a): Promise<number> => {
    if (demoFlag()) return 0;
    if (a.business && (await ctx.runQuery(internal.business.paused, { businessId: a.business }))) return 0; // MT4
    let sent = 0;
    const keys = a.appOnly ? null : await ctx.runQuery(internal.bell.keyPair, {});
    const subs = keys ? await ctx.runQuery(internal.bell.subsOf, { userId: a.userId }) : [];
    const at = await ctx.runQuery(internal.appDevices.alertFor, { userId: a.userId });
    const to = at.several && a.business ? a.business : undefined; // someone in several businesses: the page opens in this one
    const body = JSON.stringify({ title: a.head, body: a.body, url: to ? pathIn(a.url, to) : a.url, tag: a.tag });
    for (const s of subs) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, {
          TTL: 24 * 3600, urgency: "normal",
          vapidDetails: { subject: `mailto:${SUPPORT()}`, publicKey: keys!.publicKey, privateKey: keys!.privateKey },
        });
        sent++;
        await ctx.runMutation(internal.bell.pushResult, { subId: s._id, gone: false, ok: true });
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        await ctx.runMutation(internal.bell.pushResult, { subId: s._id, gone: code === 404 || code === 410, ok: false });
      }
    }
    sent += await sendApns(ctx, { userId: a.userId, head: a.head, body: a.body, url: a.url, tag: a.tag, badge: at.badge, ...(to ? { in: to } : {}) });
    return sent;
  },
});

// ---------- App build N2 (Dec 17): the iPhone app, straight through Apple (APNs, HTTP/2, token sign-in with a .p8 key) ----------
// Heston pastes APNS_KEY_ID, APNS_TEAM_ID, APNS_KEY (the .p8 file's text), APNS_TOPIC (com.hillcreative.portal) and
// APNS_ENV (production or sandbox) in the Convex dashboard once the Apple membership is active. Until then nothing is sent.
type Apns = { keyId: string; teamId: string; key: string; topic: string; host: string };
export function apnsConfig(): Apns | null {
  const keyId = process.env.APNS_KEY_ID, teamId = process.env.APNS_TEAM_ID, key = process.env.APNS_KEY, topic = process.env.APNS_TOPIC;
  if (!keyId || !teamId || !key || !topic) return null;
  return { keyId, teamId, key, topic, host: process.env.APNS_ENV === "sandbox" ? "https://api.sandbox.push.apple.com" : "https://api.push.apple.com" };
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
/** Apple's provider token: ES256, signed with the .p8 key, good for an hour. */
export function apnsJwt(c: Pick<Apns, "keyId" | "teamId" | "key">, nowSec: number) {
  const head = b64url(JSON.stringify({ alg: "ES256", kid: c.keyId })), claims = b64url(JSON.stringify({ iss: c.teamId, iat: nowSec }));
  const sig = sign("sha256", Buffer.from(`${head}.${claims}`), { key: createPrivateKey(c.key.replace(/\\n/g, "\n")), dsaEncoding: "ieee-p1363" });
  return `${head}.${claims}.${b64url(sig)}`;
}

/** The alert as Apple wants it. The app opens `url` (a portal path) when it is tapped; `in` (MT3) is the business it's in,
 *  for someone with several. */
export function apnsPayload(a: { head: string; body: string; url: string; tag: string; badge?: number; in?: string }) {
  return JSON.stringify({ aps: { alert: { title: a.head, body: a.body }, sound: "default", "thread-id": a.tag.slice(0, 64), ...(a.badge !== undefined ? { badge: Math.max(0, Math.min(9999, a.badge)) } : {}) }, url: a.url, ...(a.in ? { in: a.in } : {}) });
}

/** Apple's answers that mean the phone is gone for good (the app was removed): drop the device at once. */
export const APNS_GONE = (status: number, reason: string) => status === 410 || reason === "Unregistered";
/** Apple calls the token bad. A wrong APNS_ENV or APNS_TOPIC gives the same answers for every phone (Fable re-check L4), so
 *  these only count; a device goes after APNS_BAD_LIMIT in a row. */
export const APNS_BAD = (reason: string) => reason === "BadDeviceToken" || reason === "DeviceTokenNotForTopic";

async function sendApns(ctx: ActionCtx, a: { userId: Id<"users">; head: string; body: string; url: string; tag: string; badge?: number; in?: string }): Promise<number> {
  const c = apnsConfig();
  if (!c) return 0;
  const devices = await ctx.runQuery(internal.appDevices.iosOf, { userId: a.userId });
  if (!devices.length) return 0;
  const now = Math.floor(Date.now() / 1000);
  const kept = await ctx.runQuery(internal.appDevices.apnsToken, { keyId: c.keyId });
  let jwt = kept && now - kept.issuedAt < 50 * 60 ? kept.jwt : null;
  if (!jwt) { jwt = apnsJwt(c, now); await ctx.runMutation(internal.appDevices.saveApnsToken, { keyId: c.keyId, jwt, issuedAt: now }); }
  const payload = apnsPayload(a);
  const session = http2.connect(c.host);
  session.on("error", () => undefined);
  let sent = 0;
  try {
    for (const d of devices) {
      const r = await new Promise<{ status: number; reason: string }>((resolve) => {
        const req = session.request({ ":method": "POST", ":path": `/3/device/${d.token}`, authorization: `bearer ${jwt}`, "apns-topic": c.topic, "apns-push-type": "alert", "apns-priority": "10", "apns-expiration": String(now + 24 * 3600), "content-type": "application/json" });
        let status = 0, data = "";
        req.setTimeout(10_000, () => { req.close(); resolve({ status: 0, reason: "timeout" }); });
        req.on("response", (h) => { status = Number(h[":status"]); });
        req.on("data", (x) => { data += x; });
        req.on("end", () => { let reason = ""; try { reason = JSON.parse(data || "{}").reason ?? ""; } catch { /* no body */ } resolve({ status, reason }); });
        req.on("error", () => resolve({ status: 0, reason: "error" }));
        req.end(payload);
      });
      if (r.status === 200) sent++;
      // A refused sign-in token: forget it, so the next alert signs a new one.
      if (r.reason === "ExpiredProviderToken" || r.reason === "InvalidProviderToken") await ctx.runMutation(internal.appDevices.saveApnsToken, { keyId: c.keyId, jwt: "", issuedAt: 0 });
      await ctx.runMutation(internal.appDevices.result, { deviceId: d._id, gone: APNS_GONE(r.status, r.reason), bad: APNS_BAD(r.reason), ok: r.status === 200 });
    }
  } finally { session.close(); }
  return sent;
}
