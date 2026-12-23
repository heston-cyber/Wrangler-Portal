// C-047 (Dec 19, Heston: "Video conferencing we need to setup"): Settings › Calendar › Zoom. Each business connects
// its own Zoom account (OAuth, like Google Calendar); a new event can then have a Zoom meeting made for it
// (calendarSync.push). Tokens stay in the backend, like Google's.
// Needs ZOOM_CLIENT_ID and ZOOM_CLIENT_SECRET in Convex (a Zoom "General app", user-managed, made by Heston in the Zoom
// App Marketplace) with the redirect address below added to it, and the scopes user:read:user, meeting:write:meeting,
// meeting:update:meeting, meeting:delete:meeting. Until then Settings says so and events offer Google Meet only.
import { httpAction } from "./_generated/server";
import { action, forBusiness, internalMutation, internalQuery, query, type Scope } from "./lib/functions";
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import { requireMe } from "./lib/access";
import { startedHere } from "./lib/business";
import { SITE } from "./lib/site";

export const zoomCreds = () => ({ id: process.env.ZOOM_CLIENT_ID ?? "", secret: process.env.ZOOM_CLIENT_SECRET ?? "" });
export const zoomKeys = () => !!(zoomCreds().id && zoomCreds().secret);
export const zoomRedirect = () => `${(process.env.CONVEX_SITE_URL ?? "").replace(/\/+$/, "")}/zoom/callback`;
const TZ = "America/Chicago"; // the businesses' wall clock, as for Google
const randomToken = () => { const b = new Uint8Array(24); crypto.getRandomValues(b); return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join(""); };
function scoped(ctx: object) {
  const s = (ctx as { scope?: Scope | null }).scope;
  if (!s?.owner) throw new Error("Zoom work runs for one business at a time.");
  return s.owner;
}

// ---------- the owner's settings ----------

export const settings = query({
  args: {},
  handler: async (ctx) => {
    await requireMe(ctx);
    const z = await ctx.db.query("zoomConnections").first();
    return { keys: zoomKeys(), redirect: zoomRedirect(), connection: z ? { email: z.email, connectedAt: z.connectedAt, disconnected: !!z.disconnectedAt, lastError: z.lastError ?? null } : null };
  },
});

export const authUrl = action({
  args: {},
  handler: async (ctx): Promise<string> => {
    const me: { userId: string } = await ctx.runQuery(internal.users.assertAllowed, {});
    if (!zoomKeys()) throw new ConvexError("Zoom isn't set up for the portal yet (the Zoom app keys go in Convex).");
    const state = randomToken();
    await ctx.runMutation(internal.dropbox.insertState, { state, userId: me.userId, kind: "zoom" });
    const q = new URLSearchParams({ response_type: "code", client_id: zoomCreds().id, redirect_uri: zoomRedirect(), state });
    return `https://zoom.us/oauth/authorize?${q}`;
  },
});

/** Zoom sends the browser back here; it goes on to Settings › Calendar, where the signed-in owner who started it
 *  finishes it (finish). Nothing is saved here, so a consent link sent to someone else connects nothing. */
export const callback = httpAction(async (_ctx, req) => {
  const u = new URL(req.url);
  const q = new URLSearchParams();
  if (u.searchParams.get("error")) { q.set("zoom", "error"); q.set("reason", (u.searchParams.get("error") || "declined").slice(0, 80)); }
  else { q.set("zcode", (u.searchParams.get("code") ?? "").slice(0, 600)); q.set("zstate", (u.searchParams.get("state") ?? "").slice(0, 80)); }
  return new Response(null, { status: 302, headers: { location: `${SITE()}/settings/calendar?${q}` } });
});

type Tok = { access_token?: string; refresh_token?: string; expires_in?: number; error?: string; reason?: string };
/** Zoom refused the sign-in; `grant`: it was the refresh token it refused (Zoom's invalid_grant), not the app's keys. */
class TokenRefused extends Error { constructor(m: string, readonly grant: boolean) { super(m); } }
const basicAuth = () => `Basic ${btoa(`${zoomCreds().id}:${zoomCreds().secret}`)}`;
const TIMEOUT = () => AbortSignal.timeout(10_000); // review M1: a slow Zoom can't outlast the refresh lease
async function tokenRequest(params: Record<string, string>): Promise<Tok & { access_token: string; refresh_token: string }> {
  const res = await fetch("https://zoom.us/oauth/token", { method: "POST", headers: { authorization: basicAuth(), "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(params), signal: TIMEOUT() });
  const body = (await res.json().catch(() => ({}))) as Tok;
  if (!res.ok || !body.access_token || !body.refresh_token) {
    const m = `Zoom sign-in failed: ${String(body.reason || body.error || res.status).slice(0, 120)}`;
    if (res.status >= 400 && res.status < 500) throw new TokenRefused(m, body.error === "invalid_grant");
    throw new Error(m);
  }
  return body as Tok & { access_token: string; refresh_token: string };
}

export const finish = action({
  args: { code: v.string(), state: v.string() },
  handler: async (raw, { code, state }): Promise<{ email: string }> => {
    const me: { userId: string; businessId: Id<"businesses"> | null } = await raw.runQuery(internal.users.assertAllowed, {});
    if (!me.businessId) throw new ConvexError("Which business this is for isn't clear.");
    const ctx = forBusiness(raw, me.businessId);
    const ok = await ctx.runMutation(internal.zoom.takeState, { state, userId: me.userId });
    if (!ok) throw new ConvexError("That sign-in expired or was started by someone else. Press Connect Zoom again.");
    try {
      const tok = await tokenRequest({ grant_type: "authorization_code", code: code.slice(0, 600), redirect_uri: zoomRedirect() });
      const u = await fetch("https://api.zoom.us/v2/users/me", { headers: { authorization: `Bearer ${tok.access_token}` }, signal: TIMEOUT() });
      const user = (await u.json().catch(() => ({}))) as { email?: string };
      const email = String(user.email ?? "").slice(0, 200) || "your Zoom account";
      await ctx.runMutation(internal.zoom.saveConnection, { email, refreshToken: tok.refresh_token, accessToken: tok.access_token, accessExpiresAt: Date.now() + (tok.expires_in ?? 3600) * 1000 });
      return { email };
    } catch (e) { throw new ConvexError(String((e as Error).message).replace(/^Uncaught Error: /, "").slice(0, 200)); }
  },
});
export const takeState = internalMutation({
  args: { state: v.string(), userId: v.string() },
  handler: async (ctx, { state, userId }) => {
    const row = await ctx.db.query("oauthStates").withIndex("by_state", (q) => q.eq("state", state)).unique();
    if (!row) return false;
    await ctx.db.delete(row._id);
    return row.kind === "zoom" && row.userId === userId && startedHere(ctx, row) && Date.now() - row.createdAt < 15 * 60_000;
  },
});
export const saveConnection = internalMutation({
  args: { email: v.string(), refreshToken: v.string(), accessToken: v.string(), accessExpiresAt: v.number() },
  handler: async (ctx, a) => {
    scoped(ctx);
    for (const old of await ctx.db.query("zoomConnections").collect()) await ctx.db.delete(old._id);
    await ctx.db.insert("zoomConnections", { ...a, connectedAt: Date.now() });
  },
});

export const disconnect = action({ whenReadOnly: true,
  args: {},
  handler: async (raw) => {
    const me: { businessId: Id<"businesses"> | null } = await raw.runQuery(internal.users.assertAllowed, {});
    if (!me.businessId) throw new ConvexError("Which business this is for isn't clear.");
    const ctx = forBusiness(raw, me.businessId);
    const z: Doc<"zoomConnections"> | null = await ctx.runQuery(internal.zoom.getConnection, {});
    if (!z) return null;
    // Review L4: Zoom is told first (the token in the body, not the address); the portal forgets it either way.
    try { await fetch("https://zoom.us/oauth/revoke", { method: "POST", headers: { authorization: basicAuth(), "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: z.refreshToken }), signal: TIMEOUT() }); }
    catch { /* already gone, or Zoom is down: the token is forgotten here all the same */ }
    await ctx.runMutation(internal.zoom.removeConnection, {});
    return null;
  },
});
export const removeConnection = internalMutation({ args: {}, handler: async (ctx) => {
  scoped(ctx);
  for (const z of await ctx.db.query("zoomConnections").collect()) await ctx.db.delete(z._id);
} });
export const getConnection = internalQuery({ args: {}, handler: async (ctx) => { scoped(ctx); return await ctx.db.query("zoomConnections").first(); } });

// ---------- the token (Zoom hands out a new refresh token each time: only one refresh may run at once) ----------
// Review M1: the lease is taken and the tokens read in one step; only the lease holder saves, to the same row; a failed
// refresh never writes tokens; a refused refresh token that was meanwhile replaced isn't taken as Zoom saying no.

export class ZoomGone extends Error {}
type Claim = { token: string } | { wait: true } | { lease: string; rowId: Id<"zoomConnections">; refreshToken: string } | { gone: true };
export const claimRefresh = internalMutation({
  args: { bad: v.optional(v.string()) },
  handler: async (ctx, { bad }): Promise<Claim> => {
    scoped(ctx);
    const z = await ctx.db.query("zoomConnections").first();
    if (!z || z.disconnectedAt) return { gone: true };
    if (z.accessToken && z.accessToken !== bad && (z.accessExpiresAt ?? 0) > Date.now() + 120_000) return { token: z.accessToken };
    if ((z.refreshingUntil ?? 0) > Date.now()) return { wait: true };
    const lease = randomToken();
    await ctx.db.patch(z._id, { refreshingUntil: Date.now() + 30_000, refreshLease: lease });
    return { lease, rowId: z._id, refreshToken: z.refreshToken };
  },
});
export const saveTokens = internalMutation({
  args: { rowId: v.id("zoomConnections"), lease: v.string(), refreshToken: v.string(), accessToken: v.string(), accessExpiresAt: v.number() },
  handler: async (ctx, { rowId, lease, ...t }): Promise<boolean> => {
    scoped(ctx);
    const z = await ctx.db.get(rowId);
    if (!z || z.refreshLease !== lease) return false; // reconnected or disconnected meanwhile: not this row's tokens
    await ctx.db.patch(z._id, { ...t, refreshingUntil: undefined, refreshLease: undefined, lastError: undefined });
    return true;
  },
});
/** A refresh that didn't work: the lease goes. "gone": Zoom refused the very token this row still holds. */
export const refreshFailed = internalMutation({
  args: { rowId: v.id("zoomConnections"), lease: v.string(), used: v.string(), refused: v.boolean(), error: v.string() },
  handler: async (ctx, a): Promise<"gone" | "retry"> => {
    scoped(ctx);
    const z = await ctx.db.get(a.rowId);
    if (!z || z.refreshLease !== a.lease) return "retry";
    if (a.refused && z.refreshToken === a.used) {
      await ctx.db.patch(z._id, { disconnectedAt: z.disconnectedAt ?? Date.now(), accessToken: undefined, accessExpiresAt: undefined, refreshingUntil: undefined, refreshLease: undefined, lastError: a.error.slice(0, 300) });
      return "gone";
    }
    await ctx.db.patch(z._id, { refreshingUntil: undefined, refreshLease: undefined, ...(a.refused ? {} : { lastError: a.error.slice(0, 300) }) });
    return "retry";
  },
});
export const markGone = internalMutation({
  args: { error: v.string() },
  handler: async (ctx, { error }) => {
    scoped(ctx);
    const z = await ctx.db.query("zoomConnections").first();
    if (z) await ctx.db.patch(z._id, { disconnectedAt: z.disconnectedAt ?? Date.now(), accessToken: undefined, accessExpiresAt: undefined, refreshingUntil: undefined, refreshLease: undefined, lastError: error.slice(0, 300) });
  },
});
type Runner = Pick<ActionCtx, "runQuery" | "runMutation">;
/** `bad`: an access token Zoom just answered 401 to (a fresh one is needed). */
async function zoomToken(ctx: Runner, bad?: string): Promise<string> {
  for (let i = 0; i < 8; i++) {
    const c: Claim = await ctx.runMutation(internal.zoom.claimRefresh, bad ? { bad } : {});
    if ("gone" in c) throw new ZoomGone("Zoom isn't connected.");
    if ("token" in c) return c.token;
    if ("wait" in c) { await new Promise((r) => setTimeout(r, 1500)); continue; } // another job is refreshing: use what it saves
    try {
      const tok = await tokenRequest({ grant_type: "refresh_token", refresh_token: c.refreshToken });
      if (await ctx.runMutation(internal.zoom.saveTokens, { rowId: c.rowId, lease: c.lease, refreshToken: tok.refresh_token, accessToken: tok.access_token, accessExpiresAt: Date.now() + (tok.expires_in ?? 3600) * 1000 })) return tok.access_token;
      throw new ZoomGone("Zoom was disconnected meanwhile.");
    } catch (e) {
      if (e instanceof ZoomGone) throw e;
      const refused = e instanceof TokenRefused && e.grant;
      const r = await ctx.runMutation(internal.zoom.refreshFailed, { rowId: c.rowId, lease: c.lease, used: c.refreshToken, refused, error: String((e as Error).message) });
      if (r === "gone") throw new ZoomGone(String((e as Error).message));
      if (!refused) throw e; // Zoom down, or the app's keys refused: the connection stays as it was
    }
  }
  throw new Error("Zoom is busy. Try again in a minute.");
}
export type ZoomCall = (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any }>;
/** Calls Zoom's API with the saved sign-in; a 401 gets a fresh token and one more try. */
export async function zoom(ctx: Runner): Promise<ZoomCall> {
  let token = await zoomToken(ctx);
  let refreshed = false;
  const once = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`https://api.zoom.us/v2${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: TIMEOUT() });
    const text = await r.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    return { status: r.status, json };
  };
  return async (method, path, body) => {
    let r = await once(method, path, body);
    if (r.status === 401 && !refreshed) { refreshed = true; token = await zoomToken(ctx, token); r = await once(method, path, body); }
    if (r.status === 401) { await ctx.runMutation(internal.zoom.markGone, { error: "Zoom refused the sign-in." }); throw new ZoomGone("401"); }
    return r;
  };
}

/** The meeting's time, from an event's day and times (local wall clock). All-day events get a meeting with no time. */
export function meetingTime(e: { title: string; date: string; start?: string; end?: string }) {
  const minutes = (s?: string) => { const m = /^(\d\d):(\d\d)$/.exec(s ?? ""); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
  const a = minutes(e.start), b = minutes(e.end);
  const duration = a !== null && b !== null && b > a ? b - a : 60;
  return a === null
    ? { topic: e.title.slice(0, 200), type: 3 } // a meeting with no fixed time (review M3: Zoom's own join rules, no join before the host)
    : { topic: e.title.slice(0, 200), type: 2, start_time: `${e.date}T${e.start}:00`, timezone: TZ, duration };
}
