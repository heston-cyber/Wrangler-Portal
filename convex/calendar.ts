// Phase 4 (Nov 2): Settings › Calendar (frame 741:1953). Each business connects its own Google account and picks a
// calendar (D32). Shoots ticked "Add to {calendar}" go on it, move with it and come off it when cancelled; booked
// vendors and the client's people can be invited (Google sends the invites). Tokens stay in the backend.
// Needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Convex (Heston's own Google Cloud sign-in setup) and the
// redirect address below added to it. Until then the section says so and shoots save without a calendar event.
import { httpAction } from "./_generated/server";
import { audit } from "./lib/audit";
import { action, forBusiness, internalAction, internalMutation, internalQuery, mutation, query, type Scope } from "./lib/functions";
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx, MutationCtx } from "./_generated/server";
import { requireMe } from "./lib/access";
import { startedHere } from "./lib/business";
import { portalPeople } from "./projects";
import { label } from "./lib/bookingRows";
import { demoFlag } from "./lib/demo";
import { SITE, SITE_DEFAULT } from "./lib/site";
import { base64url, randomToken as randomSecret } from "./lib/hash";
import { backToApp } from "./lib/backToApp";

export const SCOPES = ["openid", "email", "https://www.googleapis.com/auth/calendar.calendarlist.readonly", "https://www.googleapis.com/auth/calendar.events"];
const TZ = "America/Chicago"; // the businesses' wall clock (shoot times are local)
/** C-082 (Dec 21): the iPhone app's own addresses (the live app, and the practice one), and the Mac app's (Dec 22: live, and
 *  WP Preview). Only these can be sent Google's answer. Another app on the phone or computer could claim the same address and see the code, so each sign-in carries a secret that
 *  never leaves the server (pkce): the code only works with the state it was asked for, by the person who started it. */
export const APP_SCHEMES = ["wranglerportal", "wranglerportal-practice", "wranglerportal-mac", "wranglerportal-mac-preview"] as const;
export const APP_SCHEME = v.union(v.literal("wranglerportal"), v.literal("wranglerportal-practice"), v.literal("wranglerportal-mac"), v.literal("wranglerportal-mac-preview"));
export const creds = () => ({ id: process.env.GOOGLE_CLIENT_ID ?? "", secret: process.env.GOOGLE_CLIENT_SECRET ?? "" });
export const hasKeys = () => !!(creds().id && creds().secret);
/** Where Google sends its answer. Google only verifies an app whose return address is on a domain we own, so the live
 *  site's is its own (infra/cloudflare-app passes /google/callback on to `callback` here). The preview, the demo and
 *  practice builds keep their backend's address. Both addresses must be on the Google client's list. */
export const redirectUri = () => {
  const backend = (process.env.CONVEX_SITE_URL ?? "").replace(/\/+$/, "");
  return backend === LIVE_BACKEND ? `${SITE_DEFAULT}/google/callback` : `${backend}/calendar/callback`;
};
const LIVE_BACKEND = "https://handsome-hummingbird-11.convex.site"; // as in infra/cloudflare-app/app-worker.js
/** Review fix H1: every internal function here acts for one business. A job with none (the old unscoped way) would read
 *  whichever business's connection comes first, so it's refused. Queries and mutations: a signed-in owner or asBusiness. */
export function scoped(ctx: object) {
  const s = (ctx as { scope?: Scope | null }).scope;
  if (!s?.owner) throw new Error("Google Calendar work runs for one business at a time.");
  return s.owner;
}
/** Actions: asBusiness (the scheduler and forBusiness carry it). */
export function scopedAction(ctx: { asBusiness?: Id<"businesses"> }) {
  if (!ctx.asBusiness) throw new Error("Google Calendar work runs for one business at a time.");
  return ctx.asBusiness;
}
const randomToken = () => { const b = new Uint8Array(24); crypto.getRandomValues(b); return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join(""); };

// ---------- the owner's settings ----------

export const settings = query({
  args: {},
  handler: async (ctx) => {
    await requireMe(ctx);
    const c = await ctx.db.query("calendars").first();
    return {
      keys: hasKeys(), redirect: redirectUri(),
      connection: c ? { email: c.email, calendarId: c.calendarId ?? null, calendarName: c.calendarName ?? null, inviteVendors: c.inviteVendors, inviteClient: c.inviteClient, connectedAt: c.connectedAt, lastError: c.lastError ?? null, disconnected: !!c.disconnectedAt } : null,
    };
  },
});

/** Google's sign-in page for a calendar. Spaces go as %20 (C-082): "+" is only safe where nothing rewrites the address. */
export const googleSignIn = (extra: Record<string, string>) =>
  `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ client_id: creds().id, redirect_uri: redirectUri(), response_type: "code", scope: SCOPES.join(" "), access_type: "offline", ...extra }).toString().replace(/\+/g, "%20")}`;

/** The secret behind one sign-in (PKCE): Google gets its fingerprint with the question and the secret itself with the code. */
export async function pkce() {
  const verifier = randomSecret(32);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, ask: { code_challenge: base64url(new Uint8Array(hash)), code_challenge_method: "S256" } };
}
/** Trading Google's code: with the sign-in's secret (none: one started just before this went live). */
export const codeParams = (code: string, verifier?: string) => ({ grant_type: "authorization_code", code, redirect_uri: redirectUri(), ...(verifier ? { code_verifier: verifier } : {}) });

/** `app` (Dec 22): started in the Mac app, as calendarAccounts.addGoogle. */
export const authUrl = action({
  args: { app: v.optional(APP_SCHEME) },
  handler: async (ctx, { app }): Promise<string> => {
    const me: { userId: string } = await ctx.runQuery(internal.users.assertAllowed, {});
    if (!hasKeys()) throw new ConvexError("Google Calendar isn't set up for the portal yet (the Google sign-in keys go in Convex).");
    const state = randomToken();
    const { verifier, ask } = await pkce();
    await ctx.runMutation(internal.dropbox.insertState, { state, userId: me.userId, kind: "calendar", verifier, ...(app ? { app } : {}) });
    return googleSignIn({ prompt: "consent", include_granted_scopes: "true", state, ...ask });
  },
});

export async function tokenRequest(params: Record<string, string>) {
  if (demoFlag()) throw new ConvexError("Google Calendar is off in the demo.");
  const res = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: creds().id, client_secret: creds().secret, ...params }) });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; refresh_token?: string; id_token?: string; error?: string; error_description?: string };
  if (!res.ok || !body.access_token) throw new Error(`Google sign-in failed: ${body.error_description || body.error || res.status}`);
  return body;
}
export const emailOf = (idToken?: string) => {
  try { return String(JSON.parse(atob((idToken ?? "").split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).email ?? ""); } catch { return ""; }
};

/** Google sends the browser back here; it goes on to Settings › Calendar, where the signed-in owner who started the
 *  connection finishes it (finish). Nothing is saved here, so a consent link sent to someone else connects nothing.
 *  C-082 (Dec 21): a sign-in started in the iPhone app goes back to the app instead, which finishes it itself; one started
 *  in the Mac app (Dec 22) goes back there through a small page that says the tab can be closed, and the app opens Settings › Calendar in its own window to finish it. */
export const callback = httpAction(async (ctx, req) => {
  const u = new URL(req.url);
  const q = new URLSearchParams();
  if (u.searchParams.get("error")) { q.set("calendar", "error"); q.set("reason", (u.searchParams.get("error") || "declined").slice(0, 80)); }
  else { q.set("gcode", (u.searchParams.get("code") ?? "").slice(0, 600)); q.set("gstate", (u.searchParams.get("state") ?? "").slice(0, 80)); }
  const app: string | null = await ctx.runQuery(internal.calendarAccounts.stateApp, { state: (u.searchParams.get("state") ?? "").slice(0, 80) });
  if (app === "wranglerportal-mac" || app === "wranglerportal-mac-preview") return backToApp(`${app}://calendar-added?${q}`, app === "wranglerportal-mac" ? "WP" : "WP Preview", q.get("reason"));
  return new Response(null, { status: 302, headers: { location: app ? `${app}://calendar-added?${q}` : `${SITE()}/settings/calendar?${q}` } });
});

export const finish = action({
  args: { code: v.string(), state: v.string() },
  handler: async (raw, { code, state }): Promise<{ email: string }> => {
    // C-058: the same Google sign-in also adds more accounts ("Add a Google account", which team members with the
    // calendar may do for their own calendars); the saved state says which. The main account stays the owner's.
    const who: { userId: string; businessId: Id<"businesses"> | null } = await raw.runQuery(internal.users.assertAllowed, { perm: ["shoots", "production"] });
    if (who.businessId && (await forBusiness(raw, who.businessId).runQuery(internal.calendarAccounts.stateKind, { state })) === "calendarAdd") return await forBusiness(raw, who.businessId).runAction(internal.calendarAccounts.finishGoogle, { code, state, userId: who.userId });
    const me: { userId: string; businessId: Id<"businesses"> | null } = await raw.runQuery(internal.users.assertAllowed, {});
    if (!me.businessId) throw new ConvexError("Which business this is for isn't clear.");
    const ctx = forBusiness(raw, me.businessId); // review fix H1: everything from here on, scheduled jobs too, is this business's
    const ok = await ctx.runMutation(internal.calendar.takeState, { state, userId: me.userId });
    if (!ok) throw new ConvexError("That sign-in expired or was started by someone else. Press Connect Google Calendar again.");
    try {
      const tok = await tokenRequest(codeParams(code, ok.verifier));
      if (!tok.refresh_token) throw new Error("Google didn't send a refresh token. Remove the portal from your Google account's third-party access, then connect again.");
      const email = emailOf(tok.id_token) || "your Google account";
      await ctx.runMutation(internal.calendar.saveConnection, { email, refreshToken: tok.refresh_token, accessToken: tok.access_token!, accessExpiresAt: Date.now() + (tok.expires_in ?? 3600) * 1000 });
      await ctx.runAction(internal.calendar.resync, {}); // sendUpdates "none" (review fixes M1, L5)
      await ctx.scheduler.runAfter(0, internal.calendarSync.pull, {}); // Phase 5b step 5: the calendar page's events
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
    return row.kind === "calendar" && row.userId === userId && startedHere(ctx, row) && Date.now() - row.createdAt < 15 * 60_000 ? { verifier: row.verifier } : false;
  },
});

export const saveConnection = internalMutation({
  args: { email: v.string(), refreshToken: v.string(), accessToken: v.string(), accessExpiresAt: v.number() },
  handler: async (ctx, a) => {
    scoped(ctx);
    const old = await ctx.db.query("calendars").first();
    const same = old && old.email.toLowerCase() === a.email.toLowerCase();
    // Phase 5b step 5: reconnecting the same account keeps the calendar list and where each calendar's sync had got to.
    const keep = old ? { ...(same ? { calendarId: old.calendarId, calendarName: old.calendarName, list: old.list, lastSyncedAt: old.lastSyncedAt } : {}), inviteVendors: old.inviteVendors, inviteClient: old.inviteClient } : { inviteVendors: true, inviteClient: false };
    if (old) await ctx.db.delete(old._id);
    if (old && !same) await forgetGoogle(ctx); // another account: its events and the shoots' links to them go (review fixes L5, M7)
    await ctx.db.insert("calendars", { ...a, ...keep, connectedAt: Date.now() });
  },
});
/** The portal's copies of one Google account: the shoots stop pointing at its events and the moved-in-Google notes go
 *  (review fix L5), and the copied events are deleted in batches after (review fix M7; rows made from now on stay). */
async function forgetGoogle(ctx: MutationCtx) {
  const now = Date.now();
  for (const s of await ctx.db.query("shoots").collect()) {
    const openNote = s.googleMove && !s.googleMove.doneAt;
    if (s.calendarEvent || openNote || s.calError) await ctx.db.patch(s._id, { calendarEvent: undefined, calError: undefined, ...(openNote ? { googleMove: undefined } : {}) });
  }
  await ctx.scheduler.runAfter(0, internal.calendarSync.purge, { why: "all", before: now });
}
export const getConnection = internalQuery({ args: {}, handler: async (ctx) => { scoped(ctx); return await ctx.db.query("calendars").first(); } });
export const patchConnection = internalMutation({
  args: { accessToken: v.optional(v.string()), accessExpiresAt: v.optional(v.number()), lastError: v.optional(v.string()), clearError: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    scoped(ctx);
    const c = await ctx.db.query("calendars").first();
    if (!c) return;
    await ctx.db.patch(c._id, { ...(a.accessToken ? { accessToken: a.accessToken, accessExpiresAt: a.accessExpiresAt } : {}), ...(a.lastError ? { lastError: a.lastError.slice(0, 300) } : {}), ...(a.clearError ? { lastError: undefined } : {}) });
  },
});

/** Phase 5b step 5: Google no longer lets the portal in (access removed, password changed, token expired). */
export class Disconnected extends Error {}
type Runner = Pick<ActionCtx, "runQuery" | "runMutation">;
/** `fresh`: ask Google for a new access token even when the saved one looks valid (after a 401: review fix L4). */
export async function accessToken(ctx: Runner, fresh = false): Promise<string> {
  const c: Doc<"calendars"> | null = await ctx.runQuery(internal.calendar.getConnection, {});
  if (!c) throw new Error("Google Calendar isn't connected.");
  if (!fresh && c.accessToken && (c.accessExpiresAt ?? 0) > Date.now() + 120_000) return c.accessToken;
  let tok;
  try { tok = await tokenRequest({ grant_type: "refresh_token", refresh_token: c.refreshToken }); }
  catch (e) {
    const m = String((e as Error).message);
    if (/invalid_grant|unauthorized_client|revoked|expired/i.test(m)) { await ctx.runMutation(internal.calendar.markDisconnected, {}); throw new Disconnected(m); }
    throw e;
  }
  await ctx.runMutation(internal.calendar.patchConnection, { accessToken: tok.access_token, accessExpiresAt: Date.now() + (tok.expires_in ?? 3600) * 1000 });
  return tok.access_token!;
}
export const markDisconnected = internalMutation({
  args: {},
  handler: async (ctx) => { scoped(ctx); const c = await ctx.db.query("calendars").first(); if (c && !c.disconnectedAt) await ctx.db.patch(c._id, { disconnectedAt: Date.now(), accessToken: undefined, accessExpiresAt: undefined }); },
});
export async function gcal(token: string, method: string, path: string, body?: unknown) {
  const r = await fetch(`https://www.googleapis.com/calendar/v3${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { status: r.status, json, text };
}
export type Google = (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any; text: string }>;
/** Calls Google with the saved sign-in. Review fix L4: a 401 first gets a fresh access token and one more try; only a
 *  second 401 (or Google refusing the refresh) marks the connection disconnected. Throws Disconnected then. */
export async function google(ctx: Runner): Promise<Google> {
  let token = await accessToken(ctx);
  let refreshed = false;
  return async (method, path, body) => {
    let r = await gcal(token, method, path, body);
    if (r.status === 401 && !refreshed) {
      refreshed = true;
      token = await accessToken(ctx, true);
      r = await gcal(token, method, path, body);
    }
    if (r.status === 401) { await ctx.runMutation(internal.calendar.markDisconnected, {}); throw new Disconnected("401"); }
    return r;
  };
}

/** The calendars to pick from (ones the account can add events to). */
export const calendars = action({ whenReadOnly: true,
  args: {},
  handler: async (raw): Promise<Array<{ id: string; name: string; primary: boolean }>> => {
    const me: { businessId: Id<"businesses"> | null } = await raw.runQuery(internal.users.assertAllowed, {});
    const ctx = forBusiness(raw, me.businessId); // the business of the check, for Google's own call too
    let token: string;
    try { token = await accessToken(ctx); } catch { throw new ConvexError("Google didn't let the portal in. Disconnect, then connect again."); }
    const r = await gcal(token, "GET", "/users/me/calendarList?minAccessRole=writer&maxResults=250");
    if (r.status !== 200) throw new ConvexError("Google didn't list your calendars. Try connecting again.");
    return (r.json?.items ?? []).map((c: any) => ({ id: String(c.id), name: String(c.summaryOverride ?? c.summary ?? c.id), primary: !!c.primary }));
  },
});

export const save = mutation({
  args: { calendarId: v.string(), calendarName: v.string(), inviteVendors: v.boolean(), inviteClient: v.boolean() },
  handler: async (ctx, a) => {
    await requireMe(ctx);
    await audit(ctx, { kind: "settings", text: "changed the Google Calendar settings", where: "Settings › Calendar", link: "/settings/calendar" });
    const c = await ctx.db.query("calendars").first();
    if (!c) throw new ConvexError("Connect Google Calendar first.");
    const calendarId = a.calendarId.slice(0, 300);
    // Phase 5b step 5: the picked calendar is shown on Production › Calendar (and always pulled).
    const list = (c.list ?? []).map((x) => (x.id === calendarId ? { ...x, on: true, removed: undefined, teamHid: undefined } : x.id === c.calendarId ? { ...x, teamHid: undefined } : x)); // the one before is the owner's to show again
    await ctx.db.patch(c._id, { calendarId, calendarName: a.calendarName.slice(0, 120), inviteVendors: a.inviteVendors, inviteClient: a.inviteClient, ...(c.list ? { list } : {}) });
    await ctx.scheduler.runAfter(0, internal.calendar.resync, {}); // shoots ticked before, or on another calendar
    if (c.calendarId !== calendarId) await ctx.scheduler.runAfter(0, internal.calendarSync.pull, {}); // and the edit dates move with it
    return null;
  },
});

// Review fix M7: in three steps, so a cleanup that fails can be run again (press Disconnect again): the connection is
// marked disconnected first (nothing syncs from then on, the shoots stop pointing at its events), then Google's access
// is revoked, then the connection and the copies of its events are removed (the events in batches).
export const disconnect = action({ whenReadOnly: true,
  args: {},
  handler: async (raw) => {
    const me: { businessId: Id<"businesses"> | null } = await raw.runQuery(internal.users.assertAllowed, {});
    if (!me.businessId) throw new ConvexError("Which business this is for isn't clear.");
    const ctx = forBusiness(raw, me.businessId);
    const c: Doc<"calendars"> | null = await ctx.runQuery(internal.calendar.getConnection, {});
    if (!c) return null;
    await ctx.runMutation(internal.calendar.beginDisconnect, {});
    if (!demoFlag()) try { await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(c.refreshToken)}`, { method: "POST" }); } catch { /* already gone */ }
    await ctx.runMutation(internal.calendar.removeConnection, {});
    return null;
  },
});
export const beginDisconnect = internalMutation({ args: {}, handler: async (ctx) => {
  scoped(ctx);
  const c = await ctx.db.query("calendars").first();
  if (!c) return;
  await ctx.db.patch(c._id, { disconnectedAt: c.disconnectedAt ?? Date.now(), accessToken: undefined, accessExpiresAt: undefined, pullingSince: undefined, pullRun: undefined });
  await forgetGoogle(ctx);
} });
export const removeConnection = internalMutation({ args: {}, handler: async (ctx) => {
  scoped(ctx);
  for (const c of await ctx.db.query("calendars").collect()) await ctx.db.delete(c._id);
  await ctx.scheduler.runAfter(0, internal.calendarSync.purge, { why: "all", before: Date.now() }); // and anything made meanwhile
} });

// ---------- shoots on the calendar ----------

/** What the event should be (null: it shouldn't be on the calendar). */
export const eventFor = internalQuery({
  args: { shootId: v.id("shoots") },
  handler: async (ctx, { shootId }) => {
    scoped(ctx);
    const s = await ctx.db.get(shootId);
    if (!s) return null;
    const c = await ctx.db.query("calendars").first();
    const p = await (s.projectId ? ctx.db.get(s.projectId) : null);
    const want = !!c?.calendarId && s.status === "scheduled" && !!s.calendar && !!p;
    if (!want) return { want: false as const, event: s.calendarEvent ?? null };
    const attendees: string[] = [];
    if (c!.inviteVendors) for (const m of s.crew) if (m.vendorId) { const vd = await ctx.db.get(m.vendorId); if (vd?.email) attendees.push(vd.email); }
    // A shoot moved to another client keeps that client's people off the event until Ask to confirm (s.clientHold).
    if (c!.inviteClient && !s.clientHold) for (const x of await portalPeople(ctx, p!)) attendees.push(x.email);
    const h = Number(s.call.slice(0, 2));
    const end = s.wrap ?? (h >= 22 ? "23:59" : `${String(h + 2).padStart(2, "0")}${s.call.slice(2)}`);
    return {
      want: true as const, calendarId: c!.calendarId!, event: s.calendarEvent ?? null,
      body: {
        summary: `Shoot · ${label(p!)}`, location: s.location,
        description: [s.prepare.length ? `What to prepare:\n${s.prepare.map((l) => `• ${l}`).join("\n")}` : "", s.crew.length ? `Who's coming: ${s.crew.map((m) => `${m.name} (${m.role})`).join(", ")}` : "", `${SITE()}/projects/${p!._id}`].filter(Boolean).join("\n\n"),
        start: { dateTime: `${s.date}T${s.call}:00`, timeZone: TZ }, end: { dateTime: `${s.date}T${end}:00`, timeZone: TZ },
        attendees: [...new Set(attendees.map((e) => e.toLowerCase()))].map((email) => ({ email })),
        guestsCanSeeOtherGuests: false, guestsCanInviteOthers: false, status: "confirmed",
        extendedProperties: { private: { portalShoot: String(s._id) } },
      },
    };
  },
});
export const setEvent = internalMutation({
  args: { shootId: v.id("shoots"), event: v.optional(v.object({ id: v.string(), calendarId: v.string(), updated: v.optional(v.number()), at: v.optional(v.number()) })) },
  handler: async (ctx, { shootId, event }) => { scoped(ctx); if (await ctx.db.get(shootId)) await ctx.db.patch(shootId, { calendarEvent: event, calError: undefined }); },
});
/** Review fix M2: the shoot's last write to Google failed (the calendar page's toast says so). */
export const shootError = internalMutation({
  args: { shootId: v.id("shoots"), error: v.string() },
  handler: async (ctx, { shootId, error }) => { scoped(ctx); if (await ctx.db.get(shootId)) await ctx.db.patch(shootId, { calError: error.slice(0, 200) }); },
});

/** The event's own id: fixed per shoot (Google takes base32hex ids), so two syncs at once can't make two events. */
export const eventId = (shootId: string) => `shoot${Array.from(new TextEncoder().encode(shootId), (b) => b.toString(16).padStart(2, "0")).join("")}`;

/** Puts a shoot on the calendar, moves it, or takes it off: whatever its state calls for now (checked again after). */
// Phase 5b step 5: the `updated` Google answers is saved, so the next pull knows this version is the portal's own.
// Review fixes H2, M1, L5: Google emails the guests ("all") only when the owner's own edit asks for it (scheduling,
// editing or cancelling a shoot, or "Move and notify"); anything the portal does on its own writes with "none".
export const syncShoot = internalAction({
  args: { shootId: v.id("shoots"), sendUpdates: v.optional(v.union(v.literal("all"), v.literal("none"))) },
  handler: async (ctx, { shootId, sendUpdates }): Promise<string> => {
    scopedAction(ctx);
    if (!hasKeys()) return "off";
    const conn = await ctx.runQuery(internal.calendar.getConnection, {});
    if (!conn || conn.disconnectedAt) return "off";
    try {
      const call = await google(ctx);
      const path = (cal: string, id?: string) => `/calendars/${encodeURIComponent(cal)}/events${id ? `/${encodeURIComponent(id)}` : ""}?sendUpdates=${sendUpdates ?? "none"}`;
      const remove = async (ev: { id: string; calendarId: string }) => {
        const r = await call("DELETE", path(ev.calendarId, ev.id));
        if (r.status >= 300 && r.status !== 404 && r.status !== 410) throw new Error(`delete ${r.status}`);
      };
      const id = eventId(shootId);
      for (let pass = 0; pass < 2; pass++) {
        const d = await ctx.runQuery(internal.calendar.eventFor, { shootId });
        if (!d) return "gone";
        if (!d.want) {
          // Off the calendar: the saved event, and the fixed id in case an add was still on its way.
          if (d.event) await remove(d.event);
          if (conn.calendarId && (!d.event || d.event.calendarId !== conn.calendarId || d.event.id !== id)) await remove({ id, calendarId: conn.calendarId });
          await ctx.runMutation(internal.calendar.setEvent, { shootId });
          return "removed";
        }
        if (pass === 1) return "added";
        if (d.event && d.event.calendarId !== d.calendarId) await remove(d.event); // another calendar picked since
        let r = await call("PATCH", path(d.calendarId, id), d.body);
        if (r.status === 404 || r.status === 410) r = await call("POST", path(d.calendarId), { ...d.body, id });
        if (r.status === 409) r = await call("PATCH", path(d.calendarId, id), d.body); // made by a sync running at the same time
        if (r.status >= 300 || !r.json?.id) throw new Error(`${r.status}: ${r.json?.error?.message ?? r.text.slice(0, 120)}`);
        await ctx.runMutation(internal.calendar.setEvent, { shootId, event: { id: String(r.json.id), calendarId: d.calendarId, updated: Date.parse(String(r.json.updated ?? "")) || Date.now(), at: Date.now() } });
        await ctx.runMutation(internal.calendar.patchConnection, { clearError: true });
        // pass 1: if the shoot was cancelled or unticked meanwhile, it comes off again.
      }
      return "added";
    } catch (e) {
      if (e instanceof Disconnected) return "disconnected";
      const m = String((e as Error).message);
      await ctx.runMutation(internal.calendar.patchConnection, { lastError: `A shoot didn't reach your calendar: ${m}` });
      await ctx.runMutation(internal.calendar.shootError, { shootId, error: m });
      return "failed";
    }
  },
});
/** Every scheduled shoot from today on that's ticked or already on a calendar (after connecting or Settings change). */
// Review fixes M1, L5: the portal does this on its own (a reconnect, a new account, another calendar picked), so Google
// emails nobody.
export const resync = internalAction({
  args: {},
  handler: async (ctx): Promise<number> => {
    scopedAction(ctx);
    const ids: Array<Id<"shoots">> = await ctx.runQuery(internal.calendar.futureShoots, {});
    for (const id of ids) await ctx.runAction(internal.calendar.syncShoot, { shootId: id, sendUpdates: "none" });
    return ids.length;
  },
});
export const futureShoots = internalQuery({
  args: {},
  handler: async (ctx) => {
    scoped(ctx);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: TZ });
    return (await ctx.db.query("shoots").withIndex("by_date", (q) => q.gte("date", today)).collect()).filter((s) => s.calendar || s.calendarEvent).map((s) => s._id);
  },
});

/** For shoots.ts: line up a calendar sync (after the shoot's own write). Review fix H2: who Google emails is always
 *  said: "all" only for the owner's own edit that asks for it, "none" for anything the portal does on its own. */
export async function queueCalendar(ctx: { scheduler: { runAfter: (d: number, f: any, a: any) => Promise<unknown> } }, shootId: Id<"shoots">, sendUpdates: "all" | "none") {
  await ctx.scheduler.runAfter(0, internal.calendar.syncShoot, { shootId, sendUpdates });
}
