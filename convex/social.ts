// Marketing › posting (MK4, Dec 22): a business's own Instagram and YouTube. Each business makes its own developer app
// (MK-D1), pastes that app's keys here, and signs in to its account with it. Settings › Integrations is the page.
//
// The owner's alone: every public function here needs the owner. The app secret and the sign-ins are sealed the moment
// they arrive (lib/secretBox.ts, a key of their own, bound to the row), opened only inside an action that is about to use
// one, and never given to a page: `accounts` says what's connected and what's wrong, not with what. Sealing is done in
// actions because a mutation's random numbers can be worked out again.
//
// The sign-in comes back to the site's own address, /connect/instagram or /connect/youtube. That page hands the code to
// `finish`, which only takes it from the owner who started it, in the business it was started in, within 15 minutes.
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import type { QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { httpAction } from "./_generated/server";
import { action, forBusiness, internalAction, internalMutation, internalQuery, query, actionAlways } from "./lib/functions";
import { ownerStep, requireOwner } from "./lib/access";
import { audit } from "./lib/audit";
import { businessContact, businessInScope, startedHere } from "./lib/business";
import { demoFlag } from "./lib/demo";
import { eachBusiness } from "./lib/eachBusiness";
import { randomToken } from "./lib/hash";
import { mailBrandOf } from "./lib/mail";
import { socialSigninMail } from "./lib/mails";
import { PLATFORM_NAMES } from "./lib/posts";
import { SITE } from "./lib/site";
import { json, kept, openFor, post, sealFor, useAccount, type GoogleTok } from "./lib/socialUse";
import { CONNECTS, IG_SCOPES, PlatformError, YT_SCOPES, cleanKey, keysProblem, ytRefusal, type Connects } from "./lib/social";
import { pkce } from "./calendar";
import { deliverOnce } from "./invoiceReminders";

const platform = v.union(v.literal("instagram"), v.literal("youtube"));
type Row = Doc<"socialAccounts">;
const rowOf = async (ctx: QueryCtx, p: Connects): Promise<Row | null> => {
  const biz = businessInScope(ctx);
  return biz ? await ctx.db.query("socialAccounts").withIndex("by_business_platform", (q) => q.eq("businessId", biz).eq("platform", p)).first() : null;
};
export const redirectFor = (p: Connects) => `${SITE()}/connect/${p}`;
const hooks = () => (process.env.CONVEX_SITE_URL ?? "").replace(/\/+$/, "");
/** Is there an account to post to right now? */
export const ready = (r: Row | null) => !!r?.accessToken && !!r.accountId && !r.trouble;

// ---------- what Settings shows ----------

export const accounts = query({
  args: {},
  handler: async (ctx) => {
    await requireOwner(ctx);
    const biz = businessInScope(ctx);
    const waiting = biz ? await ctx.db.query("posts").withIndex("by_business_status", (q) => q.eq("businessId", biz).eq("status", "scheduled")).take(300) : [];
    return await Promise.all(CONNECTS.map(async (p) => {
      const r = await rowOf(ctx, p);
      return {
        platform: p, appId: r?.appId ?? null, hasSecret: !!r?.appSecret, redirect: redirectFor(p),
        connected: !!r?.accessToken, name: r?.accountName ?? null, kind: r?.accountKind ?? null, connectedAt: r?.connectedAt ?? null, connectedBy: r?.connectedBy ?? null,
        trouble: r?.trouble ?? null, scheduled: waiting.filter((x) => x.places.some((y) => y.platform === p) && !x.results?.some((y) => y.platform === p)).length,
        // The two addresses Meta's form asks for. They're only good for this row, and only with Meta's signature.
        ...(p === "instagram" && r ? { deauthorize: `${hooks()}/social/instagram/off/${r._id}`, deletion: `${hooks()}/social/instagram/delete/${r._id}` } : {}),
      };
    }));
  },
});

// ---------- keys ----------

export const startKeys = internalMutation({
  args: { platform, appId: v.string() },
  handler: async (ctx, a): Promise<{ id: Id<"socialAccounts">; appId: string | null; appSecret: string | null }> => {
    await ownerStep(ctx);
    if (!businessInScope(ctx)) throw new ConvexError("Which business this is for isn't clear.");
    const r = await rowOf(ctx, a.platform);
    if (r) return { id: r._id, appId: r.appId, appSecret: r.appSecret ?? null };
    return { id: await ctx.db.insert("socialAccounts", { platform: a.platform, appId: a.appId, keysAt: Date.now() }), appId: null, appSecret: null };
  },
});
export const keepKeys = internalMutation({
  args: { id: v.id("socialAccounts"), appId: v.string(), appSecret: v.string() },
  handler: async (ctx, a) => {
    await ownerStep(ctx);
    const r = await ctx.db.get(a.id);
    if (!r) throw new ConvexError("Those keys were removed. Paste them again.");
    // Another app: a sign-in made with the old one is no use with it.
    const other = r.appId !== a.appId;
    await ctx.db.patch(r._id, { appId: a.appId, appSecret: a.appSecret, keysAt: Date.now(), ...(other ? GONE : {}) });
    await audit(ctx, { kind: "settings", text: `saved the ${PLATFORM_NAMES[r.platform]} app keys`, where: "Settings › Integrations", link: "/settings/social" });
  },
});
const GONE = { accountId: undefined, scopedId: undefined, accountName: undefined, accountKind: undefined, accessToken: undefined, accessExpiresAt: undefined, refreshToken: undefined, connectedAt: undefined, connectedBy: undefined, refreshedAt: undefined, trouble: undefined };

/** Google says at once whether an app's keys are right: a made-up code is refused for the code when they are, and for the
 *  app when they aren't. (Meta has no such check: its keys are tried by signing in.) */
async function googleKeys(appId: string, secret: string): Promise<{ field: "appId" | "secret"; text: string } | null> {
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: appId, client_secret: secret, code: "wp-check", grant_type: "authorization_code", redirect_uri: redirectFor("youtube") }) }).catch(() => null);
  const e = r ? ((await r.json().catch(() => null)) as { error?: string; error_description?: string } | null) : null;
  if (e?.error === "invalid_client") return /not found/i.test(e.error_description ?? "") ? { field: "appId", text: "Google has no app with this client ID. Copy it again from Clients in your Google Cloud project." } : { field: "secret", text: "Google says this secret doesn't match the client ID. Copy it again from Clients in your Google Cloud project." };
  if (e?.error === "redirect_uri_mismatch") return { field: "appId", text: "The redirect address below isn't in this Google app yet. Add it under Authorized redirect URIs, wait a minute, then try again." };
  return null; // right, or Google couldn't be asked: signing in will tell
}

/** The app's keys. With no secret typed, the one kept stays. Says which box is wrong rather than failing. */
export const saveKeys = action({
  args: { platform, appId: v.string(), secret: v.optional(v.string()) },
  handler: async (raw, a): Promise<{ ok: true } | { ok: false; field: "appId" | "secret"; text: string }> => {
    const me: { businessId: Id<"businesses"> | null } = await raw.runQuery(internal.users.assertAllowed, {});
    if (!me.businessId) throw new ConvexError("Which business this is for isn't clear.");
    if (demoFlag()) throw new ConvexError("Connecting accounts is off in the demo.");
    const ctx = forBusiness(raw, me.businessId);
    const appId = cleanKey(a.appId), typed = a.secret?.trim() ? cleanKey(a.secret) : null;
    const no = keysProblem(a.platform, appId, typed);
    if (no) return { ok: false, ...no };
    const had: { platform: Connects; appId: string; secret: string } | null = await kept(ctx, a.platform);
    if (!typed && (!had || had.appId !== appId)) return { ok: false, field: "secret", text: had ? "This is another app, so paste its secret too." : "Paste the app's secret." };
    const secret = typed ?? had!.secret;
    const wrong = a.platform === "youtube" ? await googleKeys(appId, secret) : null;
    if (wrong) return { ok: false, ...wrong };
    // A sign-in made with another app is over: ended at Google too.
    const was: Row | null = had && had.appId !== appId && a.platform === "youtube" ? await ctx.runQuery(internal.social.row, { platform: a.platform }) : null;
    const { id }: { id: Id<"socialAccounts"> } = await ctx.runMutation(internal.social.startKeys, { platform: a.platform, appId });
    if (typed || had?.appId !== appId) await ctx.runMutation(internal.social.keepKeys, { id, appId, appSecret: await sealFor(id, "secret", secret) });
    const old = was ? await openFor(was._id, "refresh", was.refreshToken) : null;
    if (old) await post("https://oauth2.googleapis.com/revoke", { token: old }).catch(() => null);
    return { ok: true };
  },
});

export const row = internalQuery({ args: { platform }, handler: async (ctx, a): Promise<Row | null> => await rowOf(ctx, a.platform) });
// ---------- signing in ----------

export const authUrl = action({
  args: { platform },
  handler: async (raw, a): Promise<string> => {
    const me: { userId: string; businessId: Id<"businesses"> | null } = await raw.runQuery(internal.users.assertAllowed, {});
    if (!me.businessId) throw new ConvexError("Which business this is for isn't clear.");
    if (demoFlag()) throw new ConvexError("Connecting accounts is off in the demo.");
    const ctx = forBusiness(raw, me.businessId);
    const keys = await kept(ctx, a.platform);
    if (!keys) throw new ConvexError("Paste the app's keys first.");
    const state = randomToken(24), base = { client_id: keys.appId, redirect_uri: redirectFor(a.platform), response_type: "code", state };
    const { verifier, ask } = await pkce();
    await ctx.runMutation(internal.dropbox.insertState, { state, userId: me.userId, kind: `social:${a.platform}`, ...(a.platform === "youtube" ? { verifier } : {}) });
    return a.platform === "instagram"
      ? `https://www.instagram.com/oauth/authorize?${new URLSearchParams({ ...base, scope: IG_SCOPES, force_reauth: "true" })}`
      : `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ ...base, scope: YT_SCOPES, access_type: "offline", prompt: "consent select_account", ...ask })}`;
  },
});

export const takeState = internalMutation({
  args: { state: v.string(), userId: v.string(), platform },
  handler: async (ctx, a) => {
    const r = await ctx.db.query("oauthStates").withIndex("by_state", (q) => q.eq("state", a.state)).unique();
    if (!r || r.kind !== `social:${a.platform}`) return false as const;
    await ctx.db.delete(r._id);
    return r.userId === a.userId && startedHere(ctx, r) && Date.now() - r.createdAt < 15 * 60_000 ? { verifier: r.verifier ?? null } : (false as const);
  },
});

type SignedIn = { accountId: string; scopedId?: string; name: string; kind?: string; access: string; expiresAt: number; refresh?: string };
const IG_DOWN = "Instagram isn't answering properly right now. Try again in a few minutes.";
async function signInInstagram(keys: { appId: string; secret: string }, code: string): Promise<SignedIn> {
  const r = await post("https://api.instagram.com/oauth/access_token", { client_id: keys.appId, client_secret: keys.secret, grant_type: "authorization_code", redirect_uri: redirectFor("instagram"), code: code.replace(/#_$/, "") });
  const b = await json(r);
  type Tok = { access_token?: string; user_id?: string | number; permissions?: string | string[] };
  const t: Tok | undefined = Array.isArray(b?.data) ? (b.data as Tok[])[0] : (b as Tok | null) ?? undefined;
  if (!r.ok || !t?.access_token) {
    const said = String((b as { error_message?: string; error?: { message?: string } } | null)?.error_message ?? (b as { error?: { message?: string } } | null)?.error?.message ?? "");
    if (/secret/i.test(said)) throw new ConvexError("Meta says this secret doesn't match the app ID. Copy it again from Instagram › API setup, save it, then sign in again.");
    if (/redirect/i.test(said)) throw new ConvexError("Meta doesn't have this redirect address. Paste it into your Meta app under Business login settings, then sign in again.");
    throw new ConvexError(r.status >= 500 ? IG_DOWN : "Instagram didn't finish the sign-in. Try again.");
  }
  const perms = Array.isArray(t.permissions) ? t.permissions.join(",") : t.permissions ?? "";
  if (perms && !perms.includes("instagram_business_content_publish")) throw new ConvexError("WP wasn't given permission to post. Sign in again and leave every switch on.");
  // Meta takes the secret only in the address, so a failed connection's own words (which may repeat it) go no further.
  const l = await fetch(`https://graph.instagram.com/access_token?${new URLSearchParams({ grant_type: "ig_exchange_token", client_secret: keys.secret, access_token: t.access_token })}`).catch(() => null);
  if (!l) throw new ConvexError(IG_DOWN);
  const long = (await json(l)) as { access_token?: string; expires_in?: number } | null;
  if (!l.ok || !long?.access_token) throw new ConvexError("Instagram signed in, but didn't give WP a lasting sign-in. Check the app secret, then try again.");
  const m = await fetch("https://graph.instagram.com/me?fields=id,user_id,username,account_type", { headers: { authorization: `Bearer ${long.access_token}` } }).catch(() => null);
  if (!m) throw new ConvexError(IG_DOWN);
  const who = (await json(m)) as { id?: string | number; user_id?: string | number; username?: string; account_type?: string } | null;
  const accountId = who?.user_id ?? t.user_id;
  if (!m.ok || !accountId) throw new ConvexError("Instagram signed in, but WP couldn't read the account. It has to be a Business or Creator account.");
  return { accountId: String(accountId), ...(who?.id ? { scopedId: String(who.id) } : {}), name: who?.username ? `@${who.username}` : "Your account", kind: /creator/i.test(who?.account_type ?? "") ? "creator account" : "business account", access: long.access_token, expiresAt: Date.now() + (long.expires_in ?? 60 * 86_400) * 1000 };
}

async function signInYouTube(keys: { appId: string; secret: string }, code: string, verifier: string | null): Promise<SignedIn> {
  const r = await post("https://oauth2.googleapis.com/token", { client_id: keys.appId, client_secret: keys.secret, grant_type: "authorization_code", redirect_uri: redirectFor("youtube"), code, ...(verifier ? { code_verifier: verifier } : {}) });
  const t = (await json(r)) as GoogleTok | null;
  if (!r.ok || !t?.access_token) throw new ConvexError(t?.error === "invalid_client" ? "Google says the client secret is wrong. Copy it again from Clients in your Google Cloud project." : r.status >= 500 ? "Google isn't answering properly right now. Try again in a few minutes." : "Google didn't finish the sign-in. Try again.");
  if (t.scope !== undefined && !t.scope.split(" ").includes(YT_SCOPES)) throw new ConvexError("WP wasn't given permission to manage YouTube. Sign in again and tick the YouTube box.");
  if (!t.refresh_token) throw new ConvexError("Google didn't give WP a lasting sign-in. Remove the app under your Google Account's third-party access, then sign in again.");
  const c = await fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", { headers: { authorization: `Bearer ${t.access_token}` } });
  const b = await json(c);
  if (!c.ok) throw new ConvexError(ytRefusal(c.status, b).text);
  const ch = (b as { items?: { id: string; snippet?: { title?: string } }[] } | null)?.items?.[0];
  if (!ch) throw new ConvexError("That Google account has no YouTube channel. Sign in again and pick the account, or the brand, that has it.");
  return { accountId: ch.id, name: ch.snippet?.title || "Your channel", access: t.access_token, expiresAt: Date.now() + (t.expires_in ?? 3600) * 1000, refresh: t.refresh_token };
}

export const finish = action({
  args: { platform, code: v.string(), state: v.string() },
  handler: async (raw, a): Promise<{ name: string }> => {
    const me: { userId: string; name: string; businessId: Id<"businesses"> | null } = await raw.runQuery(internal.users.assertAllowed, {});
    if (!me.businessId) throw new ConvexError("Which business this is for isn't clear.");
    const ctx = forBusiness(raw, me.businessId); // everything from here on is this business's
    const ok: { verifier: string | null } | false = await ctx.runMutation(internal.social.takeState, { state: a.state.slice(0, 100), userId: me.userId, platform: a.platform });
    if (!ok) throw new ConvexError("That sign-in ran out, or was started by someone else or in another business. Press Sign in again.");
    if (demoFlag()) throw new ConvexError("Connecting accounts is off in the demo.");
    const keys = await kept(ctx, a.platform), r: Row | null = await ctx.runQuery(internal.social.row, { platform: a.platform });
    if (!keys || !r) throw new ConvexError("Paste the app's keys first.");
    const code = a.code.slice(0, 2000);
    const s = a.platform === "instagram" ? await signInInstagram(keys, code) : await signInYouTube(keys, code, ok.verifier);
    await ctx.runMutation(internal.social.connected, {
      id: r._id, keysAt: r.keysAt, accountId: s.accountId, ...(s.scopedId ? { scopedId: s.scopedId } : {}), name: s.name.slice(0, 120), ...(s.kind ? { kind: s.kind } : {}), by: me.name,
      accessToken: await sealFor(r._id, "access", s.access), accessExpiresAt: s.expiresAt, ...(s.refresh ? { refreshToken: await sealFor(r._id, "refresh", s.refresh) } : {}),
    });
    return { name: s.name };
  },
});
export const connected = internalMutation({
  args: { id: v.id("socialAccounts"), keysAt: v.number(), accountId: v.string(), scopedId: v.optional(v.string()), name: v.string(), kind: v.optional(v.string()), by: v.string(), accessToken: v.string(), accessExpiresAt: v.number(), refreshToken: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await ownerStep(ctx);
    const r = await ctx.db.get(a.id), now = Date.now();
    if (!r || r.keysAt !== a.keysAt) throw new ConvexError("The app's keys changed while you signed in. Sign in again.");
    await ctx.db.patch(r._id, { ...GONE, accountId: a.accountId, scopedId: a.scopedId, accountName: a.name, accountKind: a.kind, connectedAt: now, connectedBy: a.by, refreshedAt: now, accessToken: a.accessToken, accessExpiresAt: a.accessExpiresAt, refreshToken: a.refreshToken });
    await audit(ctx, { kind: "settings", text: `connected ${PLATFORM_NAMES[r.platform]}`, where: "Settings › Integrations", link: "/settings/social" });
  },
});

/** Signs the account out here, and at Google too. With `keys`, the app's keys go as well. What's already posted stays up. */
export const disconnect = actionAlways({
  args: { platform, keys: v.optional(v.boolean()) },
  handler: async (raw, a): Promise<null> => {
    const me: { businessId: Id<"businesses"> | null } = await raw.runQuery(internal.users.assertAllowed, {});
    if (!me.businessId) return null;
    const ctx = forBusiness(raw, me.businessId);
    const r: Row | null = await ctx.runQuery(internal.social.row, { platform: a.platform });
    if (!r) return null;
    const token = a.platform === "youtube" ? await openFor(r._id, "refresh", r.refreshToken) : null;
    await ctx.runMutation(internal.social.cut, { id: r._id, keys: !!a.keys });
    if (token && !demoFlag()) await post("https://oauth2.googleapis.com/revoke", { token }).catch(() => null); // gone here either way
    return null;
  },
});
export const cut = internalMutation({
  args: { id: v.id("socialAccounts"), keys: v.boolean() },
  handler: async (ctx, a) => {
    await ownerStep(ctx);
    const r = await ctx.db.get(a.id);
    if (!r) return;
    if (a.keys) await ctx.db.delete(r._id); else await ctx.db.patch(r._id, GONE);
    await audit(ctx, { kind: "settings", text: a.keys ? `removed the ${PLATFORM_NAMES[r.platform]} app keys` : `disconnected ${PLATFORM_NAMES[r.platform]}`, where: "Settings › Integrations", link: "/settings/social" });
  },
});

// ---------- using it ----------

/** `was`: the sign-in the caller used. When someone has signed in again since, or signed out, theirs stands. */
export const renewed = internalMutation({
  args: { id: v.id("socialAccounts"), was: v.string(), accessToken: v.string(), accessExpiresAt: v.number() },
  handler: async (ctx, a) => {
    const r = await ctx.db.get(a.id);
    if (r?.accessToken === a.was) await ctx.db.patch(r._id, { accessToken: a.accessToken, accessExpiresAt: a.accessExpiresAt, refreshedAt: Date.now() });
  },
});
export const trouble = internalMutation({
  args: { id: v.id("socialAccounts"), was: v.optional(v.string()), text: v.string() },
  handler: async (ctx, a) => {
    const r = await ctx.db.get(a.id), now = Date.now();
    if (!r?.accessToken || r.trouble || (a.was !== undefined && r.accessToken !== a.was)) return;
    await ctx.db.patch(r._id, { trouble: { at: now, text: a.text } });
    await ctx.scheduler.runAfter(0, internal.social.tellTrouble, { id: r._id, at: now });
  },
});
export const troubleMail = internalQuery({
  args: { id: v.id("socialAccounts"), at: v.number() },
  handler: async (ctx, a) => {
    const r = await ctx.db.get(a.id), biz = businessInScope(ctx);
    if (!r?.trouble || r.trouble.at !== a.at || !biz) return null; // signed in again since
    return { businessId: biz, brand: await mailBrandOf(ctx, biz), to: (await businessContact(ctx, biz)).ownerEmail, platform: PLATFORM_NAMES[r.platform], account: r.accountName ?? null, text: r.trouble.text };
  },
});
export const tellTrouble = internalAction({
  args: { id: v.id("socialAccounts"), at: v.number() },
  handler: async (ctx, a): Promise<string> => {
    const d = await ctx.runQuery(internal.social.troubleMail, a);
    return d ? await deliverOnce(ctx, `social-signin:${a.id}:${a.at}`, "social_signin", d.to, socialSigninMail(d.brand, { ...d, link: `${SITE()}/settings/social` }), d.brand.replyTo, d.businessId, { link: "/settings/social" }) : "skipped";
  },
});

/** Every day: renews each sign-in, so one that stopped working is found before a post needs it. */
export const keepUp = internalAction({
  args: {},
  handler: async (ctx): Promise<number> => (await eachBusiness(ctx, "social.keepUp", ctx.asBusiness, async (biz) => {
    const b = forBusiness(ctx, biz);
    for (const p of CONNECTS) {
      const r: Row | null = await b.runQuery(internal.social.row, { platform: p });
      if (!ready(r)) continue;
      try { await useAccount(b, p, { fresh: true }); } catch (e) { if (!(e instanceof PlatformError)) throw e; } // "later": tomorrow; "signin": it's been said
    }
  })).length,
});

// ---------- what Meta sends ----------

/** Meta's signed_request: a signature, a dot, and what it says, all base64url. Null unless this app's secret made it. */
export async function readSigned(signed: string, secret: string): Promise<{ user_id?: string; issued_at?: number } | null> {
  const [sig, body, ...more] = signed.split(".");
  if (!sig || !body || more.length || signed.length > 4000) return null;
  const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  try {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    if (!(await crypto.subtle.verify("HMAC", key, bytes(sig), new TextEncoder().encode(body)))) return null;
    const d = JSON.parse(new TextDecoder().decode(bytes(body))) as { algorithm?: string; user_id?: string | number; issued_at?: number };
    return String(d.algorithm ?? "").toUpperCase() === "HMAC-SHA256" ? { ...(d.user_id !== undefined ? { user_id: String(d.user_id) } : {}), ...(d.issued_at ? { issued_at: d.issued_at } : {}) } : null;
  } catch { return null; }
}
export const rowById = internalQuery({ args: { id: v.string() }, handler: async (ctx, { id }): Promise<Row | null> => { const x = ctx.db.normalizeId("socialAccounts", id); return x ? await ctx.db.get(x) : null; } });
export const metaCut = internalMutation({
  args: { id: v.id("socialAccounts"), user: v.string(), issuedAt: v.number() },
  handler: async (ctx, a) => {
    const r = await ctx.db.get(a.id);
    // About the account connected now, and said after it was: an old notice sent again does nothing.
    if (!r?.accessToken || (r.accountId !== a.user && r.scopedId !== a.user) || a.issuedAt * 1000 < (r.connectedAt ?? 0) - 5_000) return false;
    await ctx.db.patch(r._id, GONE);
    await audit(ctx, { kind: "settings", text: "Instagram was disconnected: WP was removed in Instagram", where: "Settings › Integrations", link: "/settings/social", by: { name: "Instagram", role: "System" } });
    return true;
  },
});

/** "Deauthorize callback" and "Data deletion request": someone removed the app in Instagram. All WP holds of them is the
 *  sign-in and the account's name, so both do the same. */
export const metaHook = httpAction(async (ctx, req) => {
  const [, , , what, id] = new URL(req.url).pathname.split("/");
  const no = (status: number) => new Response(null, { status, headers: { "cache-control": "no-store" } });
  if ((what !== "off" && what !== "delete") || !id || Number(req.headers.get("content-length") ?? 0) > 10_000) return no(404);
  const r: Row | null = await ctx.runQuery(internal.social.rowById, { id: id.slice(0, 60) });
  const secret = r?.platform === "instagram" ? await openFor(r._id, "secret", r.appSecret) : null;
  if (!r || !secret) return no(404);
  const signed = new URLSearchParams((await req.text()).slice(0, 10_000)).get("signed_request") ?? "";
  const said = await readSigned(signed, secret);
  if (!said?.user_id) return no(400);
  await ctx.runMutation(internal.social.metaCut, { id: r._id, user: said.user_id, issuedAt: said.issued_at ?? 0, ...(r.businessId ? { asBusiness: r.businessId } : {}) });
  if (what === "off") return no(200);
  const code = randomToken(8);
  return new Response(JSON.stringify({ url: `${SITE()}/connect/deleted?code=${code}`, confirmation_code: code }), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } });
});
