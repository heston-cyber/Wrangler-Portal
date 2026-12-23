// Phase 2: the Dropbox drop folder. Renders saved to Apps/Wrangler Review/<Project>/<Video>/ become new versions.
// Flow: Dropbox tells us something changed (webhook, plus a check every minute) → we list what changed → once a
// file has stopped changing and is complete, Bunny pulls it through a share link → the link is deleted as soon as
// Bunny has the file. Tokens stay in the backend; the Settings page only ever sees names, dates and statuses.
import { httpAction } from "./_generated/server";
import { action, forBusiness, internalAction, internalMutation, internalQuery, mutation, query, actionAlways } from "./lib/functions";
import type { ActionCtx, QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { v, ConvexError } from "convex/values";
import { nameKey } from "./lib/names";
import { pausedNow } from "./lib/paused";
import { readOnlyNow } from "./lib/readOnly";
import { OVER_VIDEO, UPLOADS_GOING, noRoomFor } from "./lib/newLimits";
import type { Doc, Id } from "./_generated/dataModel";
import { requireMe, requireOwner, ownerStep } from "./lib/access";
import { bunnyCall, bunnyEnv } from "./bunny";
import { checkReviewExport, httpRangeReader, mp4HasIndex } from "./lib/mp4";
import { directLink, fileSpot, folderPlace, pickProject, placeFor, projectFolderName, projectFolderOf, projectMatches, safeFolderName, splitJob, versionInName, videoFolderPlace } from "./lib/dropboxPath";
import { highestVersion, insertVideo, parseRegisterName, shortTitleError, shortTitleFrom, videoByNumber } from "./lib/register";
import { signUrl } from "./lib/media";
import { NEW_VERSION_DELAY_MS } from "./emails";
import { mayMoveProject, moveProjectByName, moveProjectCore } from "./homes";
import { pushFolder } from "./dropboxOut";
import { refolder, repathStored, repather } from "./lib/dropboxRepath";
import { sameAudience } from "./lib/audience";
import { eachBusiness } from "./lib/eachBusiness";
import { audit } from "./lib/audit";
import { carriesText, moveVideoCore, videoCarries } from "./library";
import { SITE, SITE_SLASH } from "./lib/site";
import { businessInScope } from "./lib/business";
import { placesOf } from "./lib/place";

const API = "https://api.dropboxapi.com/2";
const SETTLE_MS = 60_000; // a file must sit unchanged this long before we look at it
// R3: a register-named MP4 is looked at sooner. The import still checks every box in the file adds up to its size
// (an unfinished render never passes), so waiting the full minute only slowed review exports down.
const FAST_SETTLE_MS = 15_000;
const fastLane = (pathDisplay: string) => {
  const p = placeFor(pathDisplay);
  // Dec 9: an MP4 directly inside a video's folder is a render too (the folder decides the video now).
  return p.ok && (p.ext === "mp4" || p.ext === "m4v") && (!!p.register || fileSpot(pathDisplay.toLowerCase()).kind === "video");
};
const MAX_CHECKS = 180; // ~3 hours of "not finished yet" before giving up
const LINK_SWEEP_MS = 3 * 3600_000; // any share link still around after this gets deleted regardless
const RECENT_DROPS = 10; // Settings shows at most this many recent drops (Heston, Oct 22)

const site = () => SITE();
const redirectUri = () => `${(process.env.CONVEX_SITE_URL || "").replace(/\/$/, "")}/dropbox/callback`;
function appCreds() {
  const key = process.env.DROPBOX_APP_KEY, secret = process.env.DROPBOX_APP_SECRET;
  if (!key || !secret) throw new ConvexError("Dropbox isn't set up yet: DROPBOX_APP_KEY and DROPBOX_APP_SECRET are missing in Convex.");
  return { key, secret };
}
function randomToken(n = 24) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
}
const errText = (e: unknown) => ((e as Error)?.message || String(e)).replace(/^.*ConvexError: /, "").split("\n")[0].slice(0, 300);

// ---------- what Settings shows ----------

export const status = query({
  args: {},
  handler: async (ctx) => {
    await requireOwner(ctx); // 5e review (answer c): Dropbox is the owner's
    const conn = await ctx.db.query("dropbox").first();
    const files = (await ctx.db.query("dropFiles").order("desc").take(40))
      .filter((f) => f.status !== "existing")
      .sort((a, b) => b.lastChangeAt - a.lastChangeAt).slice(0, RECENT_DROPS);
    const recent = [];
    for (const f of files) {
      const ver = f.versionId ? await ctx.db.get(f.versionId) : null;
      recent.push({
        _id: f._id, path: f.pathDisplay, status: f.status, reason: f.reason ?? null, at: f.lastChangeAt, size: f.size,
        videoId: ver?.videoId ?? null, versionNumber: ver?.number ?? null, linkGone: !f.shareUrl || !!f.linkRevokedAt,
      });
    }
    return {
      configured: Boolean(process.env.DROPBOX_APP_KEY && process.env.DROPBOX_APP_SECRET),
      transcripts: Boolean(process.env.ELEVENLABS_API_KEY),
      connected: Boolean(conn),
      email: conn?.email ?? null,
      name: conn?.name ?? null,
      connectedAt: conn?.connectedAt ?? null,
      lastSyncAt: conn?.lastSyncAt ?? null,
      lastError: conn?.lastError ?? null,
      recent,
      // Dec 9: folders the portal couldn't bring into step in Dropbox, and moves made in Dropbox that wait for a yes.
      outOfStep: (conn?.outErrors ?? []).map((e) => ({ kind: e.kind, id: e.id, name: e.name, text: e.text, at: e.at })),
      moveAsks: conn ? await moveAsks(ctx) : [],
      twoWay: !!conn?.twoWay,
    };
  },
});

// A project's folder dragged under another client's folder, or a video's folder into another client's project: the
// portal hasn't moved it yet (the other client's people would see its cuts), it asks.
// Third review T-L2: what Yes means for the people it's shared with now (Heston, Dec 14: "they lose access").
const LOSE = " The people it's shared with now lose its cuts: links for it alone go off, and its cuts leave their Delivery page and final files.";
async function moveAsks(ctx: QueryCtx) {
  // carries (Dec 14, review M6): what the people it is shared with now left on it, which the new people will read.
  const out: Array<{ kind: "project" | "video"; id: string; name: string; from: string; to: string; at: number; carries: string }> = [];
  for (const p of await ctx.db.query("projects").collect()) {
    if (!p.dropboxMoveAsk) continue;
    let notes = 0, approvals = 0;
    for (const x of await ctx.db.query("videos").withIndex("by_project", (q) => q.eq("projectId", p._id)).collect()) { const c = await videoCarries(ctx, x._id); notes += c.notes; approvals += c.approvals; }
    out.push({ kind: "project", id: p._id, name: p.name, from: p.client ?? "No client", to: p.dropboxMoveAsk.client ?? "No client (Projects)", at: p.dropboxMoveAsk.at, carries: carriesText({ notes, approvals }).trim() });
  }
  for (const x of await ctx.db.query("videos").collect()) {
    if (!x.dropboxMoveAsk) continue;
    const [from, to] = [await ctx.db.get(x.projectId), await ctx.db.get(x.dropboxMoveAsk.projectId)];
    out.push({ kind: "video", id: x._id, name: x.title, from: `${from?.client ? `${from.client} › ` : ""}${from?.name ?? "its project"}`, to: `${to?.client ? `${to.client} › ` : ""}${to?.name ?? "a project that's gone"}`, at: x.dropboxMoveAsk.at, carries: (carriesText(await videoCarries(ctx, x._id)) + LOSE).trim() });
  }
  return out.sort((a, b) => b.at - a.at);
}

/** Settings › Dropbox: "Folders follow the portal". Off, the portal never makes, renames or moves a folder in Dropbox
 *  (renders are still picked up from video folders, and folders made or moved in Dropbox are still followed). */
export const setTwoWay = mutation({
  args: { on: v.boolean() },
  handler: async (ctx, { on }) => {
    await requireOwner(ctx);
    const conn = await ctx.db.query("dropbox").first();
    if (!conn) throw new ConvexError("Connect Dropbox first.");
    await ctx.db.patch(conn._id, { twoWay: on });
    await audit(ctx, { kind: "settings", text: `turned ${on ? "on" : "off"} "Folders follow the portal" for Dropbox`, where: "Settings › Dropbox", link: "/settings/dropbox" });
    return on;
  },
});

/** Settings › Dropbox: "Make the folders" again (Dec 14, review L5): for every video still without a folder. It only
 *  adds folders. For when the first run was cut short, or videos were made while the switch was off. */
export const makeFolders = mutation({
  args: {},
  handler: async (ctx) => {
    await requireOwner(ctx);
    const conn = await ctx.db.query("dropbox").first();
    if (!conn?.twoWay) throw new ConvexError("Turn on \"Folders follow the portal\" first.");
    await ctx.db.patch(conn._id, { foldersStartedAt: Date.now(), foldersMadeAt: undefined });
    await ctx.scheduler.runAfter(0, internal.dropboxOut.makeAll, {});
    await audit(ctx, { kind: "settings", text: "asked for Dropbox folders for the videos that have none", where: "Settings › Dropbox", link: "/settings/dropbox" });
    return null;
  },
});

/** Settings › Dropbox: try a folder the portal couldn't rename, move or make again. */
export const retryFolder = mutation({
  args: { kind: v.union(v.literal("client"), v.literal("project"), v.literal("video")), id: v.string() },
  handler: async (ctx, a) => {
    await requireOwner(ctx);
    await pushFolder(ctx, a.kind, a.id);
  },
});

/** Settings › Dropbox: answer a move that was made in Dropbox. Yes moves it on the portal (by Move's own rules);
 *  No leaves it where it is on the portal and puts its folder back. */
export const answerMove = mutation({
  args: { kind: v.union(v.literal("project"), v.literal("video")), id: v.string(), yes: v.boolean() },
  handler: async (ctx, a) => {
    await requireOwner(ctx);
    if (a.kind === "project") {
      const id = ctx.db.normalizeId("projects", a.id);
      const p = id ? await ctx.db.get(id) : null;
      if (!p?.dropboxMoveAsk) throw new ConvexError("That move isn't waiting any more.");
      // No: it stays as it is on the portal, and that answer is kept (with the switch off the folder stays where it
      // was dragged, and the sync must not hand the project that client by itself a minute later).
      if (!a.yes) { await ctx.db.patch(p._id, { dropboxMoveAsk: undefined, dropboxMoveNo: true }); await pushFolder(ctx, "project", p._id); return { moved: false }; }
      const to = p.dropboxMoveAsk.clientId ? await ctx.db.get(p.dropboxMoveAsk.clientId) : null;
      if (p.dropboxMoveAsk.clientId && !to) throw new ConvexError("That client isn't here any more.");
      await mayMoveProject(ctx, p, !!to);
      await moveProjectCore(ctx, p, to);
      return { moved: true };
    }
    const id = ctx.db.normalizeId("videos", a.id);
    const x = id ? await ctx.db.get(id) : null;
    if (!x?.dropboxMoveAsk) throw new ConvexError("That move isn't waiting any more.");
    if (!a.yes) { await ctx.db.patch(x._id, { dropboxMoveAsk: undefined }); await pushFolder(ctx, "video", x._id); return { moved: false }; }
    const to = await ctx.db.get(x.dropboxMoveAsk.projectId);
    if (!to) throw new ConvexError("That project doesn't exist any more.");
    await moveVideoCore(ctx, x, to);
    return { moved: true };
  },
});

// R3: renders whose names need fixing (last 14 days), for the Register page.
export const flagged = query({
  args: {},
  handler: async (ctx) => {
    await requireOwner(ctx); // 5e review (answer c): Dropbox is the owner's
    const since = Date.now() - 14 * 86400_000;
    const rows = (await ctx.db.query("dropFiles").withIndex("by_status", (q) => q.eq("status", "flagged")).collect())
      .filter((f) => f.lastChangeAt > since)
      .sort((a, b) => b.lastChangeAt - a.lastChangeAt)
      .map((f) => ({ _id: f._id, path: f.pathDisplay, reason: f.reason ?? null, at: f.lastChangeAt, folder: projectFolderOf(f.pathLower, f.pathDisplay)?.folder ?? null }));
    // C7: which flagged files sit in a folder the site knows as a project (so "Register & import" can be offered).
    const out = [];
    for (const r of rows) {
      const p = r.folder ? await ctx.db.query("projects").withIndex("by_dropbox_folder", (q) => q.eq("dropboxFolder", r.folder!)).first() : null;
      const base = (r.path.split("/").pop() ?? "").replace(/\.[A-Za-z0-9]{2,4}$/, "");
      // A title to suggest: the file name without a leading number, a trailing _vN, or underscores.
      const suggestedTitle = base.replace(/^\d{5}[_\s-]+/, "").replace(/[_\s-]+[vV]\d{1,4}$/, "").replace(/[_-]+/g, " ").trim();
      out.push({ _id: r._id, path: r.path, reason: r.reason, at: r.at, project: p ? { name: p.name, client: p.client ?? null } : null, suggestedTitle });
    }
    return out;
  },
});

// Try a flagged render again (after adding its number to the register, say), without saving it again.
export const retryFlagged = mutation({
  args: { fileId: v.id("dropFiles") },
  handler: async (ctx, { fileId }) => {
    await requireOwner(ctx); // 5e review (answer c): Dropbox is the owner's
    const f = await ctx.db.get(fileId);
    if (!f || f.status !== "flagged") return false;
    await ctx.db.patch(fileId, { status: "waiting", reason: undefined, lastChangeAt: Date.now() - 10 * 60_000, checks: 0 });
    await ctx.scheduler.runAfter(0, internal.dropbox.importFile, { fileId });
    return true;
  },
});

// ---------- connecting ----------

export const authUrl = action({
  args: {},
  handler: async (ctx): Promise<string> => {
    const me: { userId: string } = await ctx.runQuery(internal.users.assertAllowed, {});
    const { key } = appCreds();
    const state = randomToken();
    await ctx.runMutation(internal.dropbox.insertState, { state, userId: me.userId });
    const q = new URLSearchParams({ client_id: key, response_type: "code", token_access_type: "offline", redirect_uri: redirectUri(), state });
    return `https://www.dropbox.com/oauth2/authorize?${q}`;
  },
});

export const insertState = internalMutation({
  args: { state: v.string(), userId: v.string(), kind: v.optional(v.string()), app: v.optional(v.string()), verifier: v.optional(v.string()) },
  handler: async (ctx, a) => {
    for (const old of await ctx.db.query("oauthStates").collect()) if (Date.now() - old.createdAt > 3600_000) await ctx.db.delete(old._id);
    const biz = businessInScope(ctx); // MT3: whoever switches business before the answer comes back still connects this one
    await ctx.db.insert("oauthStates", { ...a, ...(biz ? { startedFor: biz } : {}), createdAt: Date.now() });
  },
});

export const takeState = internalMutation({
  args: { state: v.string() },
  handler: async (ctx, { state }) => {
    const row = await ctx.db.query("oauthStates").withIndex("by_state", (q) => q.eq("state", state)).unique();
    if (!row) return false as const;
    await ctx.db.delete(row._id);
    if (Date.now() - row.createdAt >= 15 * 60_000) return false as const;
    if (row.kind && row.kind !== "dropbox") return false as const; // Phase 4: a Google Calendar sign-in's state
    // Phase 0.5d step 4: the connection belongs to the business of the owner who started it. MT3: the one they were in
    // when they did (they may own several), while they still own it.
    const user = await ctx.db.get(row.userId as Id<"users">);
    const owned = (await placesOf(ctx, user?.email ?? "")).filter((m) => m.role === "owner");
    const biz = row.startedFor ?? (owned.length === 1 ? owned[0].businessId : null);
    return { businessId: biz && owned.some((m) => m.businessId === biz) ? biz : null };
  },
});

async function tokenRequest(params: Record<string, string>) {
  const { key, secret } = appCreds();
  const res = await fetch("https://api.dropboxapi.com/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${btoa(`${key}:${secret}`)}` },
    body: new URLSearchParams(params),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; refresh_token?: string; account_id?: string; error?: string; error_description?: string };
  if (!res.ok || !body.access_token) throw new Error(`Dropbox sign-in failed: ${body.error_description || body.error || res.status}`);
  return body;
}

async function rawCall(token: string, path: string, body: unknown) {
  const res = await fetch(API + path, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body ?? null),
  });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
  return { status: res.status, json, text };
}

export class DropboxError extends Error {
  constructor(public status: number, public summary: string) { super(`Dropbox ${status}: ${summary}`); }
}

// The callback Dropbox sends Heston back to after he approves the app.
export const callback = httpAction(async (ctx, req) => {
  const u = new URL(req.url);
  const back = (q: string) => new Response(null, { status: 302, headers: { location: `${site()}/settings?${q}#dropbox` } });
  if (u.searchParams.get("error")) return back(`dropbox=error&reason=${encodeURIComponent(u.searchParams.get("error_description") || u.searchParams.get("error") || "declined")}`);
  const code = u.searchParams.get("code"), state = u.searchParams.get("state");
  const st = code && state ? await ctx.runMutation(internal.dropbox.takeState, { state }) : false;
  if (!code || !st) return back("dropbox=error&reason=expired");
  ctx = forBusiness(ctx, st.businessId);
  try {
    const tok = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri() });
    if (!tok.refresh_token) throw new Error("Dropbox didn't send a refresh token");
    const acct = await rawCall(tok.access_token!, "/users/get_current_account", null);
    const email = acct.json?.email as string | undefined;
    const name = acct.json?.name?.display_name as string | undefined;
    // Baseline: whatever is already in the folder isn't treated as a new render.
    const existing: Array<{ pathLower: string; pathDisplay: string; rev: string; size: number }> = [];
    let r = await rawCall(tok.access_token!, "/files/list_folder", { path: "", recursive: true, include_deleted: false });
    if (r.status !== 200) throw new Error(`list_folder ${r.status}: ${r.json?.error_summary ?? r.text.slice(0, 100)}`);
    for (;;) {
      for (const e of r.json.entries ?? []) if (e[".tag"] === "file") existing.push({ pathLower: e.path_lower, pathDisplay: e.path_display, rev: e.rev, size: e.size });
      if (!r.json.has_more) break;
      r = await rawCall(tok.access_token!, "/files/list_folder/continue", { cursor: r.json.cursor });
      if (r.status !== 200) throw new Error(`list_folder/continue ${r.status}`);
    }
    await ctx.runMutation(internal.dropbox.saveConnection, {
      accountId: tok.account_id ?? acct.json?.account_id ?? "unknown", email, name, refreshToken: tok.refresh_token,
      accessToken: tok.access_token!, accessExpiresAt: Date.now() + (tok.expires_in ?? 14400) * 1000, cursor: r.json.cursor,
    });
    for (let i = 0; i < existing.length; i += 50) {
      await ctx.runMutation(internal.dropbox.recordFiles, { files: existing.slice(i, i + 50), baseline: true });
    }
    return back("dropbox=connected");
  } catch (e) {
    return back(`dropbox=error&reason=${encodeURIComponent(errText(e))}`);
  }
});

export const saveConnection = internalMutation({
  args: { accountId: v.string(), email: v.optional(v.string()), name: v.optional(v.string()), refreshToken: v.string(), accessToken: v.string(), accessExpiresAt: v.number(), cursor: v.string() },
  handler: async (ctx, a) => {
    for (const old of await ctx.db.query("dropbox").collect()) await ctx.db.delete(old._id);
    await ctx.db.insert("dropbox", { ...a, connectedAt: Date.now(), lastSyncAt: Date.now() });
  },
});

export const getConnection = internalQuery({ args: {}, handler: async (ctx) => ctx.db.query("dropbox").first() });

export const patchConnection = internalMutation({
  args: { patch: v.any() },
  handler: async (ctx, { patch }) => {
    const row = await ctx.db.query("dropbox").first();
    if (!row) return;
    const allowed = ["accessToken", "accessExpiresAt", "cursor", "lastSyncAt", "lastError", "idsAt", "foldersMadeAt", "foldersStartedAt"];
    const p: Record<string, unknown> = {};
    for (const k of allowed) if (k in patch) p[k] = patch[k];
    await ctx.db.patch(row._id, p);
  },
});

export const disconnect = actionAlways({
  args: {},
  handler: async (raw) => {
    const me: { businessId: Id<"businesses"> | null } = await raw.runQuery(internal.users.assertAllowed, {});
    const ctx = forBusiness(raw, me.businessId); // the business of the check, for Dropbox's own call too
    const conn = await ctx.runQuery(internal.dropbox.getConnection, {});
    if (conn) {
      try { await rawCall(await accessToken(ctx), "/auth/token/revoke", null); } catch { /* already gone */ }
    }
    await ctx.runMutation(internal.dropbox.removeConnection, {});
  },
});

export const removeConnection = internalMutation({
  args: {},
  handler: async (ctx) => { await ownerStep(ctx); for (const row of await ctx.db.query("dropbox").collect()) await ctx.db.delete(row._id); },
});

// A fresh access token (Dropbox's last 4 hours; the refresh token doesn't expire).
async function accessToken(ctx: ActionCtx, force = false): Promise<string> {
  const conn: Doc<"dropbox"> | null = await ctx.runQuery(internal.dropbox.getConnection, {});
  if (!conn) throw new Error("Dropbox isn't connected.");
  if (!force && conn.accessToken && (conn.accessExpiresAt ?? 0) > Date.now() + 120_000) return conn.accessToken;
  const tok = await tokenRequest({ grant_type: "refresh_token", refresh_token: conn.refreshToken });
  await ctx.runMutation(internal.dropbox.patchConnection, { patch: { accessToken: tok.access_token, accessExpiresAt: Date.now() + (tok.expires_in ?? 14400) * 1000 } });
  return tok.access_token!;
}

// For backend-only Node actions that stream files (never returned to a client or logged).
export const freshToken = internalAction({ args: {}, handler: async (ctx): Promise<string> => accessToken(ctx) });

// Phase 2 Part A (Oct 29): final files. The files in a project's folder (and its subfolders), to pick from; and a
// short-lived download link for one of them (Dropbox's temporary link, about 4 hours, made on each click).
const DELIVERABLE = /\.(mov|mp4|m4v|mxf|zip|wav|mp3|aif|aiff|png|jpg|jpeg|tif|tiff|pdf|srt|vtt)$/i;
export const listFolder = internalAction({
  args: { path: v.string() },
  handler: async (ctx, { path }): Promise<{ path: string; name: string; size: number }[]> => {
    const out: { path: string; name: string; size: number }[] = [];
    let r = await dbx(ctx, "/files/list_folder", { path, recursive: true, limit: 500 });
    for (let page = 0; page < 6; page++) {
      for (const e of r.entries ?? []) if (e[".tag"] === "file" && DELIVERABLE.test(e.name)) out.push({ path: e.path_lower, name: e.name, size: e.size });
      if (!r.has_more || out.length >= 300) break;
      r = await dbx(ctx, "/files/list_folder/continue", { cursor: r.cursor });
    }
    return out.sort((a, b) => a.path.localeCompare(b.path)).slice(0, 300);
  },
});
export const temporaryLink = internalAction({
  args: { path: v.string() },
  handler: async (ctx, { path }): Promise<string> => (await dbx(ctx, "/files/get_temporary_link", { path })).link as string,
});

/** Marketing (MK2): small pictures of photos in Dropbox, for a picker. Up to 25 at a time (Dropbox's own limit); one it
 *  can't make is left out. The caller has already checked every path is in a folder the person may open. */
export const thumbs = internalAction({
  args: { paths: v.array(v.string()) },
  handler: async (ctx, { paths }): Promise<{ path: string; image: string }[]> => {
    const body = JSON.stringify({ entries: paths.slice(0, 25).map((path) => ({ path, format: "jpeg", size: "w256h256", mode: "fitone_bestfit" })) });
    const ask = async (token: string) => fetch("https://content.dropboxapi.com/2/files/get_thumbnail_batch", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body });
    let r = await ask(await accessToken(ctx));
    if (r.status === 401) r = await ask(await accessToken(ctx, true));
    if (!r.ok) throw new DropboxError(r.status, (await r.text()).slice(0, 200));
    const j = await r.json() as { entries?: Array<{ ".tag": string; metadata?: { path_lower?: string }; thumbnail?: string }> };
    return (j.entries ?? []).flatMap((e) => (e[".tag"] === "success" && e.metadata?.path_lower && e.thumbnail ? [{ path: e.metadata.path_lower, image: `data:image/jpeg;base64,${e.thumbnail}` }] : []));
  },
});

/** Dropbox saying "there's no file there" (and nothing else: a passing error is not a missing file). */
const notThere = (e: unknown) => e instanceof DropboxError && e.status === 409 && /^path\/not_found/.test(e.summary);

type Clues = { path: string; number: number; size: number | null; hash: string | null; rev: string | null; dbxId: string | null; shared: boolean; createdAt: number; folders: string[] };
type Meta = { id?: string; rev?: string; name?: string; size?: number; content_hash?: string; path_display?: string; path_lower?: string; client_modified?: string };
/** Known to be something else than what the version was made from (review H1): a path or a Dropbox id says which file it
 *  is, not what's in it, and a later render may have been saved over it. Its size always has to match. A hash that
 *  doesn't is forgiven only for the very revision that was imported (second review H-A: one kept while the file was
 *  still uploading can be out of date); a revision alone is no proof (third review M1: a row's can move on). */
const differs = (k: Clues, m: Meta) => (k.size !== null && m.size !== undefined && m.size !== k.size)
  || (!(k.rev && m.rev === k.rev) && !!k.hash && !!m.content_hash && m.content_hash !== k.hash);
/** The same, for the path kept: where a newer version was saved over it too, only the imported revision will do. */
const notHere = (k: Clues, m: Meta) => differs(k, m) || (k.shared && m.rev !== k.rev);
/** Do two file names name the same video? The register number when either has one, else the name before its version. */
function sameName(a: string, b: string): boolean {
  const num = (s: string) => /^(\d{5})(?!\d)/.exec(s)?.[1] ?? null;
  const stem = (s: string) => s.replace(/\.[^.]+$/, "").replace(/[_\s-]v\d{1,4}$/i, "").trim().toLowerCase();
  return num(a) || num(b) ? num(a) === num(b) : stem(a) === stem(b);
}

export type Master = { state: "found"; path: string; how: "path" | "id" | "size"; id?: string; hash?: string } | { state: "gone"; changed?: boolean };
/** Dec 22 (Heston: "I don't think it's downloading the original"): where a version's master is now. The path kept for it
 *  first; then Dropbox's own id for the file (the same through a rename or a move). Only for a file renamed before ids
 *  were kept (Dec 9): the one file in its old folder or its video's folder with exactly its size and its type, named
 *  for the same video and version number, that was there before the version was made and isn't another version's or on its way in.
 *  A file that now holds something else is not the master. Throws for anything but "not there" (not connected, Dropbox
 *  down), so nobody takes that for a missing file. */
async function findMaster(ctx: ActionCtx, versionId: Id<"versions">): Promise<Master> {
  const k: Clues | null = await ctx.runQuery(internal.dropbox.masterClues, { versionId });
  if (!k) return { state: "gone" };
  let changed = false;
  const at = async (path: string): Promise<Meta | null> => {
    let m: (Meta & { ".tag"?: string }) | null;
    try { m = await dbx(ctx, "/files/get_metadata", { path }); }
    catch (e) { if (notThere(e)) return null; throw e; }
    if (!m || m[".tag"] === "folder") return null;
    if (path === k.path ? notHere(k, m) : differs(k, m)) { changed = true; return null; }
    return m;
  };
  if (await at(k.path)) return { state: "found", path: k.path, how: "path" };
  const gone: Master = { state: "gone", changed };
  if (k.dbxId) {
    const m = await at(k.dbxId);
    const path = m?.path_display ?? m?.path_lower;
    // Its size or its hash has to say it's the same: an id alone never does.
    const sure = !!m && ((k.size !== null && m.size === k.size) || (!!k.hash && m.content_hash === k.hash));
    return path && sure ? { state: "found", path, how: "id" } : { state: "gone", changed };
  }
  if (!k.size) return gone;
  const ext = k.path.split(".").pop()!.toLowerCase();
  const same = new Map<string, { path: string; id: string; hash?: string }>();
  for (const folder of k.folders) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let r: any;
    try { r = await dbx(ctx, "/files/list_folder", { path: folder, recursive: false, limit: 2000 }); }
    catch (e) { if (notThere(e)) continue; throw e; }
    for (;;) {
      for (const e of r.entries ?? []) {
        if (e[".tag"] !== "file" || !e.id || !e.path_display || e.size !== k.size || differs(k, e)) continue;
        if (!String(e.name).toLowerCase().endsWith(`.${ext}`) || versionInName(String(e.name)) !== k.number || !sameName(String(e.name), k.path.split("/").pop()!)) continue;
        if (!(Date.parse(e.client_modified) <= k.createdAt)) continue;
        same.set(e.path_lower, { path: e.path_display, id: e.id, ...(e.content_hash ? { hash: e.content_hash } : {}) });
      }
      if (!r.has_more) break;
      r = await dbx(ctx, "/files/list_folder/continue", { cursor: r.cursor });
    }
  }
  // Another version's file is never it; of what's left, never a guess between two.
  const free: Array<{ path: string; id: string; hash?: string }> = [];
  if (same.size > 20) return gone;
  for (const f of same.values()) if (await ctx.runQuery(internal.dropbox.nobodyElses, { versionId, path: f.path, id: f.id })) free.push(f);
  return free.length === 1 ? { state: "found", how: "size", ...free[0] } : gone;
}

export const masterClues = internalQuery({
  args: { versionId: v.id("versions") },
  handler: async (ctx, { versionId }): Promise<Clues | null> => {
    const x = await ctx.db.get(versionId);
    if (!x?.dropboxPath) return null;
    const vid = await ctx.db.get(x.videoId);
    const rows = await ctx.db.query("dropFiles").withIndex("by_version", (q) => q.eq("versionId", versionId)).take(10);
    const row = rows.find((f) => f.dbxId) ?? rows[0];
    // Second review M-B: a newer version saved over the same path before hashes were kept. Both rows were then given the
    // id and hash of the file that was there that day, so neither says anything about this version.
    // (Rows first seen after the ids were read recorded their own.)
    const idsAt = (await ctx.db.query("dropbox").first())?.idsAt;
    const near = row && !(idsAt && row.firstSeenAt > idsAt) ? [...await ctx.db.query("dropFiles").withIndex("by_path", (q) => q.eq("pathLower", row.pathLower)).take(50), ...(row.dbxId ? await ctx.db.query("dropFiles").withIndex("by_dbx_id", (q) => q.eq("dbxId", row.dbxId)).take(50) : [])] : [];
    const newer = near.filter((f) => f._id !== row!._id && f.versionId && f.versionId !== versionId && f.firstSeenAt > row!.firstSeenAt && (!f.contentHash || !row!.contentHash || f.contentHash === row!.contentHash));
    const ownId = !newer.some((f) => f.dbxId === row!.dbxId);
    const shared = newer.some((f) => f.pathLower === x.dropboxPath!.toLowerCase());
    const parent = x.dropboxPath.slice(0, x.dropboxPath.lastIndexOf("/"));
    return { path: x.dropboxPath, number: x.number, size: x.fileSize ?? null, hash: ownId ? row?.contentHash ?? null : null, rev: row?.rev ?? null, dbxId: ownId ? row?.dbxId ?? null : null, shared, createdAt: x.createdAt,
      folders: [...new Set([parent.toLowerCase(), (vid?.dropboxFolder ?? "").toLowerCase()])].filter(Boolean) };
  },
});

/** No other version points at this file, and it isn't a render on its way in (which would become one). */
export const nobodyElses = internalQuery({
  args: { versionId: v.id("versions"), path: v.string(), id: v.string() },
  handler: async (ctx, { versionId, path, id }): Promise<boolean> => {
    const low = path.toLowerCase();
    const me = await ctx.db.get(versionId);
    if (!me) return false;
    const vers = [
      ...await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", me.videoId)).collect(), // whatever the letter case kept
      ...await ctx.db.query("versions").withIndex("by_dropbox_path", (q) => q.eq("dropboxPath", path)).take(5),
      ...await ctx.db.query("versions").withIndex("by_dropbox_path", (q) => q.eq("dropboxPath", low)).take(5),
    ];
    if (vers.some((x) => x._id !== versionId && x.dropboxPath?.toLowerCase() === low)) return false;
    const rows = [...await ctx.db.query("dropFiles").withIndex("by_path", (q) => q.eq("pathLower", low)).take(20), ...await ctx.db.query("dropFiles").withIndex("by_dbx_id", (q) => q.eq("dbxId", id)).take(20)];
    return !rows.some((f) => (f.versionId && f.versionId !== versionId) || f.status === "waiting" || f.status === "importing" || f.status === "failed");
  },
});

/** The version's master is at another path now: remember it (only if nothing changed it meanwhile). One found by its
 *  size also gets its Dropbox id kept, so from then on it's followed like any other. */
export const masterMoved = internalMutation({
  args: { versionId: v.id("versions"), was: v.string(), path: v.string(), id: v.optional(v.string()), hash: v.optional(v.string()) },
  handler: async (ctx, { versionId, was, path, id, hash }) => {
    const x = await ctx.db.get(versionId);
    if (!x || x.dropboxPath !== was) return;
    await ctx.db.patch(versionId, { dropboxPath: path });
    const row = id ? await ctx.db.query("dropFiles").withIndex("by_version", (q) => q.eq("versionId", versionId)).first() : null;
    if (row) await ctx.db.patch(row._id, { dbxId: id, ...(hash ? { contentHash: hash } : { contentHash: undefined }) });
  },
});

/** A short-lived link to a version's master, or that it isn't in Dropbox any more. Throws when Dropbox can't be asked. */
export const masterLink = internalAction({
  args: { versionId: v.id("versions"), path: v.string() },
  handler: async (ctx, { versionId, path }): Promise<{ url: string | null; off?: boolean }> => {
    if (!(await ctx.runQuery(internal.dropbox.getConnection, {}))) return { url: null, off: true };
    const k: Clues | null = await ctx.runQuery(internal.dropbox.masterClues, { versionId });
    if (!k) return { url: null };
    // The link comes with what the file is now, so it's checked against what the version was made from.
    const link = async (p: string, again = true): Promise<string | null> => {
      try { const r = await dbx(ctx, "/files/get_temporary_link", { path: p }); return r.metadata && (p === k.path ? notHere(k, r.metadata) : differs(k, r.metadata)) ? null : r.link as string; }
      catch (e) {
        if (notThere(e)) return null;
        // One more try when Dropbox is busy or stumbles: one passing error shouldn't end a whole zip.
        if (again && e instanceof DropboxError && (e.status === 429 || e.status >= 500)) { await new Promise((r) => setTimeout(r, 1000)); return await link(p, false); }
        throw e;
      }
    };
    const here = await link(path);
    if (here) return { url: here };
    const m = await findMaster(ctx, versionId);
    if (m.state === "gone") return { url: null };
    const url = await link(m.path);
    if (url && m.path !== path) await ctx.runMutation(internal.dropbox.masterMoved, { versionId, was: path, path: m.path, ...(m.id ? { id: m.id } : {}), ...(m.hash ? { hash: m.hash } : {}) });
    return { url };
  },
});

export async function dbx(ctx: ActionCtx, path: string, body: unknown): Promise<any> {
  let r = await rawCall(await accessToken(ctx), path, body);
  if (r.status === 401) r = await rawCall(await accessToken(ctx, true), path, body);
  if (r.status !== 200) throw new DropboxError(r.status, r.json?.error_summary ?? r.text.slice(0, 200));
  return r.json;
}

// ---------- noticing new files ----------

/** Dec 14 (second review N-H1): how many entries of a Dropbox page one step takes. A moved render costs about five
 *  reads; Convex allows 4,096 per function, so 200 leaves plenty of room. */
export const SLICE = 200;
const slices = <T,>(xs: T[], n = SLICE): T[][] => { const out: T[][] = []; for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n)); return out; };
/** Paths that went away, offered to each folder slice to pair a rename without ids (only same-level matches count). */
const GONE_PAIRING = 2000;

const fileArg = v.object({ pathLower: v.string(), pathDisplay: v.string(), rev: v.string(), size: v.number(), id: v.optional(v.string()), contentHash: v.optional(v.string()) });

/** Is this the file the row already stands for, with nothing new in it? Dropbox's id says which file it is and its
 *  content hash says what's in it. Two different ids are two different files. With both hashes, they decide; without
 *  (a row from before hashes were kept), the same id and the same size is taken as the same. Never on size alone. */
function sameFile(row: { dbxId?: string; contentHash?: string; size: number }, f: { dbxId?: string; contentHash?: string; size: number }): boolean {
  if (row.dbxId && f.dbxId && row.dbxId !== f.dbxId) return false;
  if (row.contentHash && f.contentHash) return row.contentHash === f.contentHash;
  return !!row.dbxId && !!f.dbxId && row.size === f.size;
}

export const recordFiles = internalMutation({
  args: { files: v.array(fileArg), baseline: v.optional(v.boolean()) },
  handler: async (ctx, { files, baseline }) => {
    const now = Date.now();
    let fresh = 0;
    for (const { id: dbxId, contentHash, ...f } of files) {
      const place = placeFor(f.pathDisplay);
      if (!place.ok && place.ignore) continue;
      const ids = { ...(dbxId ? { dbxId } : {}), ...(contentHash ? { contentHash } : {}) };
      const rows = await ctx.db.query("dropFiles").withIndex("by_path", (q) => q.eq("pathLower", f.pathLower)).collect();
      const latest = rows.sort((a, b) => b.firstSeenAt - a.firstSeenAt)[0];
      if (latest && latest.rev === f.rev) { if (dbxId && !latest.dbxId) await ctx.db.patch(latest._id, ids); continue; }
      // Dec 14 (step 7 review H2): the same file in the same place with a new revision but nothing new in it. Dropbox
      // may give a file a new revision when it, or a folder above it, is renamed or moved, and the portal has by then
      // moved its own row to the new path (after its own rename, or when the folder's entry came first). Not a render.
      if (latest && sameFile(latest, { dbxId, contentHash, size: f.size })) { await ctx.db.patch(latest._id, { rev: f.rev, ...ids }); continue; }
      // Dec 9: the same file somewhere else (it, or a folder above it, was renamed or moved): it isn't a new render.
      // Its row follows it to the new path, and the version it made keeps pointing at the file.
      if (!latest && dbxId) {
        const twin = (await ctx.db.query("dropFiles").withIndex("by_dbx_id", (q) => q.eq("dbxId", dbxId)).collect()).sort((a, b) => b.firstSeenAt - a.firstSeenAt)[0];
        const same = twin && (twin.contentHash && contentHash ? twin.contentHash === contentHash : twin.rev === f.rev || twin.size === f.size);
        if (twin && same && twin.status !== "importing") {
          // Already a version (or here before Dropbox was connected): only its path changes.
          // Dec 14 (review H1): a file is looked at afresh where it is now only when it was still waiting, or was
          // skipped just for where it sat (it may have been moved into a video's folder to be picked up). One that
          // was flagged, failed or set aside for any other reason, or before folders decided, stays set aside:
          // renaming a folder above it must never turn it into a new video and a "new cut" email.
          // Second review N-L3: one skipped for where it sat is looked at again only when it now sits in a video's
          // folder (camera files loose in a renamed project's folder stay set aside, and don't queue ahead of renders).
          const done = twin.status === "imported" || twin.status === "existing" || !!twin.versionId;
          const spot = fileSpot(f.pathLower);
          const relook = !done && (twin.status === "waiting" || (twin.status === "skipped" && twin.folderRule === true && spot.kind === "video"));
          const again = relook ? { status: (baseline ? "existing" : place.ok ? "waiting" : "skipped") as Doc<"dropFiles">["status"], reason: !place.ok ? place.reason : undefined, folderRule: undefined, lastChangeAt: now, checks: 0 }
            : twin.status === "skipped" && twin.folderRule === true && spot.kind !== "video" ? { reason: FOLDER_RULE[spot.kind] } : {};
          await ctx.db.patch(twin._id, { pathLower: f.pathLower, pathDisplay: f.pathDisplay, rev: f.rev, ...ids, ...again });
          if (twin.versionId) { const ver = await ctx.db.get(twin.versionId); if (ver?.dropboxPath) await ctx.db.patch(ver._id, { dropboxPath: f.pathDisplay }); }
          if (relook && again.status === "waiting") fresh++;
          continue;
        }
      }
      const status = baseline ? "existing" : place.ok ? "waiting" : "skipped";
      const reason = !place.ok ? place.reason : undefined;
      if (latest && !baseline && (latest.status === "waiting" || (latest.status === "failed" && !latest.versionId) || latest.status === "skipped" || latest.status === "flagged")) {
        // Saved again with something new in it: looked at afresh, whatever it was set aside for.
        await ctx.db.patch(latest._id, { rev: f.rev, size: f.size, pathDisplay: f.pathDisplay, status, reason, folderRule: undefined, lastChangeAt: now, checks: 0, ...ids });
      } else if (!latest || latest.status !== "importing") {
        await ctx.db.insert("dropFiles", { ...f, ...ids, status, reason, firstSeenAt: now, lastChangeAt: now, checks: 0 });
      } else {
        // Being imported right now: the import re-checks the revision and starts over if it changed.
        continue;
      }
      if (status === "waiting") fresh++;
    }
    return fresh;
  },
});

/** Dropbox's own ids for files and folders the portal already knows by path (run once per connection; see sync). */
export const recordIds = internalMutation({
  args: { known: v.array(v.object({ pathLower: v.string(), id: v.string(), folder: v.boolean(), contentHash: v.optional(v.string()) })) },
  handler: async (ctx, { known }) => {
    const plain: string[] = [];
    for (const k of known) {
      if (!k.folder) {
        for (const f of await ctx.db.query("dropFiles").withIndex("by_path", (q) => q.eq("pathLower", k.pathLower)).collect()) {
          if (!f.dbxId) await ctx.db.patch(f._id, { dbxId: k.id, ...(k.contentHash ? { contentHash: k.contentHash } : {}) });
        }
        continue;
      }
      for (const c of await ctx.db.query("clients").withIndex("by_dropbox_folder", (q) => q.eq("dropboxFolder", k.pathLower)).collect()) if (!c.dropboxId) await ctx.db.patch(c._id, { dropboxId: k.id });
      for (const p of await ctx.db.query("projects").withIndex("by_dropbox_folder", (q) => q.eq("dropboxFolder", k.pathLower)).collect()) if (!p.dropboxId) await ctx.db.patch(p._id, { dropboxId: k.id });
      const linked = await ctx.db.query("videos").withIndex("by_dropbox_folder", (q) => q.eq("dropboxFolder", k.pathLower)).collect();
      for (const x of linked) if (!x.dropboxId) await ctx.db.patch(x._id, { dropboxId: k.id });
      // A folder already inside a project's folder that no video follows: it was the editor's own tidiness.
      if (!linked.length && videoFolderPlace(k.pathLower)) plain.push(k.id);
    }
    if (plain.length) {
      const conn = await ctx.db.query("dropbox").first();
      if (conn) await ctx.db.patch(conn._id, { plainFolders: [...new Set([...(conn.plainFolders ?? []), ...plain])].slice(0, 5000) });
    }
    return null;
  },
});

// A file (or folder) was deleted or moved away: anything still waiting under that path won't be imported.
// Versions already made stay; the review site never deletes anything because of Dropbox.
export const recordRemoved = internalMutation({
  args: { pathsLower: v.array(v.string()) },
  handler: async (ctx, { pathsLower }) => {
    for (const status of ["waiting", "importing", "flagged"] as const) {
      for (const f of await ctx.db.query("dropFiles").withIndex("by_status", (q) => q.eq("status", status)).collect()) {
        if (pathsLower.some((p) => f.pathLower === p || f.pathLower.startsWith(p + "/"))) {
          // Second review N-L1: a render still waiting whose folder was renamed (the "deleted" half of the rename can
          // arrive a page before the files at their new path) is looked at again where it turns up: folderRule marks
          // it as set aside only for where it was. A flagged one stays set aside, and so does one that was being
          // imported (third review T-L3: it may already be a version; looking again could make it twice).
          await ctx.db.patch(f._id, { status: "skipped", reason: status === "flagged" ? "Renamed or removed in Dropbox." : "Removed from Dropbox before it was imported.", ...(status === "waiting" ? { folderRule: true } : {}), lastChangeAt: Date.now() });
        }
      }
    }
  },
});

export const dueFiles = internalQuery({
  args: { now: v.number() },
  handler: async (ctx, { now }) => {
    const waiting = await ctx.db.query("dropFiles").withIndex("by_status", (q) => q.eq("status", "waiting")).collect();
    const stuck = (await ctx.db.query("dropFiles").withIndex("by_status", (q) => q.eq("status", "importing")).collect())
      .filter((f) => now - f.lastChangeAt > 20 * 60_000); // an import that died mid-way gets another go
    return [...waiting.filter((f) => now - f.lastChangeAt >= (fastLane(f.pathDisplay) ? FAST_SETTLE_MS : SETTLE_MS)), ...stuck].slice(0, 5).map((f) => f._id);
  },
});

export const linksToSweep = internalQuery({
  args: { now: v.number() },
  handler: async (ctx, { now }) =>
    (await ctx.db.query("dropFiles").withIndex("by_status", (q) => q.eq("status", "imported")).collect())
      .filter((f) => f.shareUrl && !f.linkRevokedAt && now - (f.importedAt ?? 0) > LINK_SWEEP_MS)
      .map((f) => f._id),
});

// C7 (Oct 24): folders make projects. Clients/<Client>/<Project>/ makes the client and the project; Projects/<Project>/
// makes a project with no client. A folder is remembered on what it made (dropboxFolder), so renaming the folder
// renames the project or client (a rename arrives as the old path deleted and the new one added, in one batch).
// Deleting a folder deletes nothing here: it just forgets the link. Returns how many things were made or renamed.
export const recordFolders = internalMutation({
  // forget: false (Dec 14): pair renames with what went away, but leave the forgetting to a later step (see sync).
  args: { folders: v.array(v.object({ pathLower: v.string(), pathDisplay: v.string(), id: v.optional(v.string()) })), gone: v.array(v.string()), forget: v.optional(v.boolean()) },
  handler: async (ctx0, { folders, gone, forget }) => {
    // Dec 14 (third review T-M2): the whole projects and clients lists are read once per step, not once per new folder
    // (200 new project folders against 80 projects used to pass what one step may read). Every write to either table
    // in this step, here or in what it calls, goes through `db` below and keeps that copy true.
    let projCache: Doc<"projects">[] | null = null, cliCache: Doc<"clients">[] | null = null;
    const keep = async (id: string) => {
      for (const [table, cache] of [["projects", projCache], ["clients", cliCache]] as const) {
        if (!cache || !ctx0.db.normalizeId(table, id)) continue;
        const doc = (await ctx0.db.get(id as never)) as never;
        const i = (cache as Array<{ _id: string }>).findIndex((x) => x._id === id);
        if (doc && i >= 0) (cache as unknown[])[i] = doc; else if (doc) (cache as unknown[]).push(doc); else if (i >= 0) (cache as unknown[]).splice(i, 1);
      }
    };
    const db = new Proxy(ctx0.db, {
      get(target, prop, recv) {
        if (prop === "patch" || prop === "replace") return async (id: string, v: unknown) => { await (target as any)[prop](id, v); await keep(id); };
        if (prop === "insert") return async (t: string, v: unknown) => { const id = await (target as any).insert(t, v); await keep(id); return id; };
        if (prop === "delete") return async (id: string) => { await target.delete(id as never); await keep(id); };
        const x = Reflect.get(target, prop, recv);
        return typeof x === "function" ? x.bind(target) : x;
      },
    });
    const ctx = { ...ctx0, db } as typeof ctx0;
    const allProjects = async () => (projCache ??= await ctx0.db.query("projects").collect());
    const allClients = async () => (cliCache ??= await ctx0.db.query("clients").collect());
    let changed = 0;
    const now = Date.now();
    const goneLeft = new Set(gone.map((g) => g.toLowerCase()));
    const sameLevel = (a: string, b: string) => a.split("/").length === b.split("/").length && a.slice(0, a.lastIndexOf("/")) === b.slice(0, b.lastIndexOf("/"));
    const norm = nameKey; // review N1 (Nov 19): the same name rule as everywhere else (Mac folder names are NFD)
    const plainIds = new Set((await ctx.db.query("dropbox").first())?.plainFolders ?? []);
    const repath = repather(ctx); // Dec 14 (review M3): stored paths follow by index, the small tables read once per step
    const base = (path: string) => path.split("/").pop() ?? "";
    // Dec 14 (review M2): a folder can't carry every name ("Acme, Inc." is the folder "Acme, Inc"; "Recap: Day 2" is
    // "Recap- Day 2"). When the folder's name is the portal's name as a folder can hold it, the two are in step and the
    // portal's name stays. (The sync used to read its own folder back and rename the client or project to it.)
    const nfc = (s: string) => s.normalize("NFC").trim();
    const inStep = (portalName: string, folderName: string) => nfc(folderName) === nfc(portalName) || nfc(folderName) === nfc(safeFolderName(portalName));
    // Dec 14 (review L2): a path that is here again in this batch didn't go away (deleted and made again, or a
    // "deleted" entry for a folder that only changed): its link is kept.
    const seen = (folder: string) => { goneLeft.delete(folder); };
    // Dec 14 (review M4): where a folder last was, when its old path went away in an earlier step than its new one came.
    // Dec 14 (second review N-M4): only while nothing else on the portal follows that path now. A new folder of the
    // same name made in the meantime has its own renders and final files there; they must never be moved away with
    // the old one when it turns up again somewhere else.
    const taken = async (path: string) =>
      !!(await ctx.db.query("clients").withIndex("by_dropbox_folder", (q) => q.eq("dropboxFolder", path)).first()) ||
      !!(await ctx.db.query("projects").withIndex("by_dropbox_folder", (q) => q.eq("dropboxFolder", path)).first()) ||
      !!(await ctx.db.query("videos").withIndex("by_dropbox_folder", (q) => q.eq("dropboxFolder", path)).first());
    const lastOf = async (row: { dropboxFolder?: string; dropboxWas?: string }) =>
      row.dropboxFolder ?? (row.dropboxWas && !(await taken(row.dropboxWas)) ? row.dropboxWas : undefined);

    const ensureClient = async (name: string, folder: string, id?: string) => {
      seen(folder);
      // Dec 9: Dropbox's own id for the folder is the same through a rename, so a renamed client folder is known for
      // sure (it used to be guessed from the old path going away in the same batch).
      const byId = id ? await ctx.db.query("clients").withIndex("by_dropbox_id", (q) => q.eq("dropboxId", id)).first() : null;
      if (byId) {
        const to = inStep(byId.name, name) ? byId.name : name;
        if (byId.dropboxFolder !== folder || byId.name !== to) { await renameClient(to, byId, (await lastOf(byId)) ?? folder, folder); changed++; }
        return to;
      }
      const byFolder = await ctx.db.query("clients").withIndex("by_dropbox_folder", (q) => q.eq("dropboxFolder", folder)).first();
      if (byFolder) {
        if ((id && byFolder.dropboxId !== id) || byFolder.dropboxWas) await ctx.db.patch(byFolder._id, { dropboxWas: undefined, ...(id ? { dropboxId: id } : {}) });
        if (inStep(byFolder.name, name)) return byFolder.name;
        await renameClient(name, byFolder, folder, folder); changed++;
        return name;
      }
      const all = await allClients();
      const byNames = all.filter((c) => norm(c.name) === norm(name) || norm(safeFolderName(c.name)) === norm(name));
      // D56 re-review N3/L-a: two clients with this name: the folder joins neither, and the sync carries on.
      if (byNames.length > 1) return name;
      const byName = byNames[0];
      // Review R2 (Nov 19): a client already following another folder isn't taken over by a second, similarly named one.
      if (byName?.dropboxFolder && byName.dropboxFolder !== folder) return name;
      if (byName) { await ctx.db.patch(byName._id, { dropboxFolder: folder, dropboxWas: undefined, fromProjects: undefined, ...(id ? { dropboxId: id } : {}) }); return byName.name; }
      // The old folder of a renamed client went away in the same batch.
      for (const g of goneLeft) {
        if (!sameLevel(g, folder)) continue;
        const old = all.find((c) => c.dropboxFolder === g);
        if (old) { goneLeft.delete(g); await renameClient(name, old, g, folder); await ctx.db.patch(old._id, { dropboxWas: undefined, ...(id ? { dropboxId: id } : {}) }); changed++; return name; }
      }
      // Projects already filed under this client name (made on the site) count as the client existing.
      const projectsUnder = (await allProjects()).some((p) => norm(p.client ?? "") === norm(name));
      await ctx.db.insert("clients", { name, createdAt: now, dropboxFolder: folder, ...(id ? { dropboxId: id } : {}) });
      if (!projectsUnder) changed++;
      return name;
    };
    // A client's projects follow it: their client name, and their folders (which moved with the client folder).
    const renameClient = async (to: string, c: Doc<"clients">, oldFolder: string, newFolder: string) => {
      await ctx.db.patch(c._id, { name: to, dropboxFolder: newFolder, dropboxWas: undefined });
      // Re-review M-b: this client's own projects (by id, never by name: two clients can share a name).
      for (const p of await ctx.db.query("projects").withIndex("by_client", (q) => q.eq("clientId", c._id)).collect()) {
        // The writer relinks a project's client by name; set it back to this exact client.
        if (p.client !== to) { await ctx.db.patch(p._id, { client: to }); await ctx.db.patch(p._id, { clientId: c._id }); }
      }
      if (oldFolder !== newFolder) {
        // Dec 14 (review M3): once, at the client's folder: everything stored under it, then the folders inside it.
        await repath(oldFolder, newFolder);
        await refolder(ctx, "projects", oldFolder, newFolder);
        await refolder(ctx, "videos", oldFolder, newFolder);
      }
    };

    // Dec 9: a project's folder went somewhere else (renamed, or moved): its videos' folders went too.
    const repathVideos = async (oldFolder: string, newFolder: string) => {
      if (oldFolder === newFolder) return;
      await repath(oldFolder, newFolder); // final files, originals and the drop list keep pointing at the files
      await refolder(ctx, "videos", oldFolder, newFolder);
    };

    // D56 re-review N3: a new project takes its client folder's own client by id; a name two clients share gives none
    // (rather than the wrong one, or a failed sync that never moves on).
    const clientFields = async (client: string | undefined, clientFolder: string | undefined) => {
      if (!client) return {};
      const byFolder = clientFolder ? await ctx.db.query("clients").withIndex("by_dropbox_folder", (q) => q.eq("dropboxFolder", clientFolder)).first() : null;
      if (byFolder) return { client: byFolder.name, clientId: byFolder._id };
      const same = (await allClients()).filter((c) => norm(c.name) === norm(client));
      return same.length > 1 ? {} : { client };
    };
    const clientFolderOf = (projectFolder: string | undefined) => (projectFolder?.startsWith("/clients/") ? "/" + projectFolder.split("/").filter(Boolean).slice(0, 2).join("/") : null);
    // Dec 9 (Heston): a project's folder now sits under another client's folder (or under none). On Nov 16 a folder
    // move never changed a project's client; now it may, but moving a project shows its videos to the other client's
    // people, so it waits for a Confirm on the site (the project's Move dialog). Back under its own client's folder:
    // nothing to confirm.
    // Dec 14 (review M1): a project with no client dragged under a client's folder waits for the Confirm too (it used
    // to be given that client at once, with its links still on).
    // Dec 14 (second review N-M1): every client change that comes from Dropbox goes through here, a project with no
    // client included (the sync used to give one its folder's client by itself when it was first linked, or after a
    // No and a rename). A No stands until the folder is moved under yet another client's folder.
    const clientMoved = async (p: Doc<"projects">, clientFolder: string | undefined) => {
      const own = p.clientId ? await ctx.db.get(p.clientId) : null;
      const target = clientFolder ? await ctx.db.query("clients").withIndex("by_dropbox_folder", (q) => q.eq("dropboxFolder", clientFolder)).first() : null;
      if ((target?._id ?? null) === (own?._id ?? null)) { if (p.dropboxMoveAsk) await ctx.db.patch(p._id, { dropboxMoveAsk: undefined }); return; }
      if (clientFolder && !target) return; // a client folder the portal doesn't know (two clients share its name): left alone
      if (p.dropboxMoveNo) return; // answered No, and not moved since
      if (p.dropboxMoveAsk && (p.dropboxMoveAsk.clientId ?? null) === (target?._id ?? null)) return; // already asked
      await ctx.db.patch(p._id, { dropboxMoveAsk: { client: target?.name ?? null, ...(target ? { clientId: target._id } : {}), at: now } });
      changed++;
    };
    const ensureProject = async (folderName: string, client: string | undefined, folder: string, clientFolder?: string, id?: string) => {
      seen(folder);
      const split = splitJob(folderName);
      const fits = (p: Doc<"projects">) => inStep(projectFolderName(p), folderName);
      // Dec 9: Dropbox's own id finds the project wherever its folder went (renamed, or moved under another client).
      const byId = id ? await ctx.db.query("projects").withIndex("by_dropbox_id", (q) => q.eq("dropboxId", id)).first() : null;
      if (byId && byId.dropboxFolder !== folder) {
        const old = await lastOf(byId);
        const oldJob = old ? splitJob(base(old)).jobNumber : undefined;
        const jobNumber = split.jobNumber ?? (oldJob && byId.jobNumber === oldJob ? undefined : byId.jobNumber);
        const renamed = (!old || nameKey(base(old)) !== nameKey(base(folder))) && !fits(byId);
        // A No is kept through a rename inside the same client's folder (second review N-M1); moved under another
        // client's folder, it's a new question.
        const otherClient = !old || clientFolderOf(old) !== (clientFolder ?? null);
        await ctx.db.patch(byId._id, { dropboxFolder: folder, dropboxWas: undefined, ...(otherClient ? { dropboxMoveNo: undefined } : {}), ...(renamed ? { name: split.name, jobNumber } : {}) });
        if (old) await repathVideos(old, folder);
        changed++;
        if (otherClient) await clientMoved({ ...byId, dropboxFolder: folder, ...(otherClient ? { dropboxMoveNo: undefined } : {}) }, clientFolder);
        return;
      }
      const byFolder = byId ?? await ctx.db.query("projects").withIndex("by_dropbox_folder", (q) => q.eq("dropboxFolder", folder)).first();
      if (byFolder) {
        const patch: Record<string, unknown> = {};
        // The folder hasn't gone anywhere. A name it was matched to loosely when it was linked ("4MLC_Arizona2026" for
        // 4MLC Arizona2026, "26210" alone for job 26210) still stands for the project: the portal's name stays. (Review
        // M2 and L6: a folder kept under its old name through a move was read back and renamed the project to it.)
        // Only its capitals changing still shows on the portal.
        const loose = projectMatches(folderName, byFolder) && nameKey(split.name) !== nameKey(byFolder.name);
        if (!fits(byFolder) && !loose) {
          if (byFolder.name !== split.name) patch.name = split.name;
          if (split.jobNumber && byFolder.jobNumber !== split.jobNumber) patch.jobNumber = split.jobNumber;
        }
        if (id && byFolder.dropboxId !== id) patch.dropboxId = id;
        if (byFolder.dropboxWas) patch.dropboxWas = undefined;
        if (Object.keys(patch).length) { await ctx.db.patch(byFolder._id, patch); if ("name" in patch || "jobNumber" in patch) changed++; }
        // Heston (Nov 16): a linked folder only links. A move on the site stands; the folder sitting under another
        // client's folder never changes the project's client by itself. Dec 14 (second review N-M1): one with no client
        // isn't given it by itself either any more: that's asked (Settings › Dropbox), like any other client change.
        if (client && !byFolder.clientId) await clientMoved(byFolder, clientFolder);
        return;
      }
      const all = await allProjects();
      const picked = pickProject(all.filter((p) => !p.dropboxFolder), folderName, client);
      if (picked) {
        await ctx.db.patch(picked.project._id, { dropboxFolder: folder, dropboxWas: undefined, ...(id ? { dropboxId: id } : {}) });
        if (picked.setClient && client) await clientMoved(picked.project, clientFolder); // asked (second review N-M1)
        return;
      }
      for (const g of goneLeft) {
        if (!sameLevel(g, folder)) continue;
        const old = all.find((p) => p.dropboxFolder === g);
        if (old) {
          goneLeft.delete(g);
          // A job number the old folder name carried goes with it; one set on the site stays.
          const oldJob = splitJob(base(g)).jobNumber;
          const jobNumber = split.jobNumber ?? (oldJob && old.jobNumber === oldJob ? undefined : old.jobNumber);
          await ctx.db.patch(old._id, { ...(fits(old) ? {} : { name: split.name, jobNumber }), dropboxFolder: folder, dropboxWas: undefined, ...(id ? { dropboxId: id } : {}) });
          await repathVideos(g, folder);
          // A renamed folder renames; it never changes the project's client by itself (Heston, Nov 16). One with no
          // client is asked about its folder's client (second review N-M1).
          if (client && !old.clientId) await clientMoved(old, clientFolder);
          changed++;
          return;
        }
      }
      await ctx.db.insert("projects", { name: split.name, ...(split.jobNumber ? { jobNumber: split.jobNumber } : {}), ...(await clientFields(client, clientFolder)), createdAt: now, dropboxFolder: folder, ...(id ? { dropboxId: id } : {}) });
      changed++;
    };

    // Dec 9 (Heston): a folder inside a project's folder is a video. A new folder makes the video (even empty); a
    // renamed folder renames it; a folder moved into another project moves it (into another client's project: that
    // waits for a Confirm on the site). The folder's name is the video's title when the folder is made or renamed.
    const ensureVideo = async (vp: { video: string; folder: string; projectFolder: string }, id?: string) => {
      seen(vp.folder);
      const project = await ctx.db.query("projects").withIndex("by_dropbox_folder", (q) => q.eq("dropboxFolder", vp.projectFolder)).first();
      if (!project) return;
      const moveTo = async (vid: Doc<"videos">, old: string | undefined) => {
        if (old) await repath(old, vp.folder);
        const patch: Record<string, unknown> = { dropboxFolder: vp.folder, dropboxWas: undefined, ...(id ? { dropboxId: id } : {}) };
        // Renamed in Dropbox: the folder's name is the title (unless it is the portal's title as a folder can hold it).
        if ((!old || nameKey(base(old)) !== nameKey(base(vp.folder))) && !inStep(vid.title, vp.video)) patch.title = vp.video.slice(0, 200);
        if (vid.projectId !== project._id) {
          const from = await ctx.db.get(vid.projectId);
          // Dec 14 (review M1): only between two projects of one and the same client. Two projects with no client
          // (or one that only names a client) are not "the same client": each is shared with its own people.
          if (sameAudience(from, project)) { patch.projectId = project._id; patch.dropboxMoveAsk = undefined; }
          else patch.dropboxMoveAsk = { projectId: project._id, at: now };
        } else if (vid.dropboxMoveAsk) patch.dropboxMoveAsk = undefined;
        await ctx.db.patch(vid._id, { ...patch, updatedAt: now });
        changed++;
      };
      const byId = id ? await ctx.db.query("videos").withIndex("by_dropbox_id", (q) => q.eq("dropboxId", id)).first() : null;
      if (byId) { if (byId.dropboxFolder !== vp.folder) await moveTo(byId, await lastOf(byId)); return; }
      const byFolder = await ctx.db.query("videos").withIndex("by_dropbox_folder", (q) => q.eq("dropboxFolder", vp.folder)).first();
      if (byFolder) { if ((id && byFolder.dropboxId !== id) || byFolder.dropboxWas) await ctx.db.patch(byFolder._id, { dropboxWas: undefined, ...(id ? { dropboxId: id } : {}) }); return; }
      const inProject = await ctx.db.query("videos").withIndex("by_project", (q) => q.eq("projectId", project._id)).collect();
      // A video already here under this name, with no folder yet (made on the site): the folder is its folder.
      const byTitle = inProject.filter((x) => !x.dropboxFolder && (nameKey(x.title) === nameKey(vp.video) || nameKey(safeFolderName(x.title)) === nameKey(vp.video)));
      if (byTitle.length === 1) { await ctx.db.patch(byTitle[0]._id, { dropboxFolder: vp.folder, dropboxWas: undefined, ...(id ? { dropboxId: id } : {}) }); return; }
      if (byTitle.length > 1) return; // two videos share the name: the folder joins neither
      // Renamed with no id to go by: its old folder went away in the same batch, at the same level.
      for (const g of goneLeft) {
        if (!sameLevel(g, vp.folder)) continue;
        const old = inProject.find((x) => x.dropboxFolder === g);
        if (old) { goneLeft.delete(g); await moveTo(old, g); return; }
      }
      // A folder that was already there before folders made videos stays just a folder (until a render lands in it).
      if (id && plainIds.has(id)) return;
      const { videoId } = await insertVideo(ctx, { projectId: project._id, title: vp.video.slice(0, 200) });
      await ctx.db.patch(videoId, { dropboxFolder: vp.folder, ...(id ? { dropboxId: id } : {}) });
      changed++;
    };

    // Shallow first, so a client folder exists before the project folders inside it.
    const sorted = [...folders].sort((a, b) => a.pathLower.split("/").length - b.pathLower.split("/").length);
    for (const f of sorted) {
      const place = folderPlace(f.pathLower, f.pathDisplay);
      if (!place) continue;
      if (place.kind === "client") { await ensureClient(place.client, place.folder, f.id); continue; }
      const client = place.client && place.clientFolder ? await ensureClient(place.client, place.clientFolder) : undefined;
      await ensureProject(place.project, client, place.folder, place.clientFolder, f.pathLower === place.folder ? f.id : undefined);
      const vp = videoFolderPlace(f.pathLower, f.pathDisplay);
      if (vp) await ensureVideo(vp, f.id);
    }
    // Folders that went away without coming back under a new name: forget the link, keep everything else.
    // (Dropbox's id for the folder is kept, and where it was: a move can arrive as its old path going away first and
    // its new path in a later step. Review M4: without the old path the final files stored under it couldn't follow.)
    for (const g of forget === false ? [] : goneLeft) {
      for (const p of await ctx.db.query("projects").withIndex("by_dropbox_folder", (q) => q.eq("dropboxFolder", g)).collect()) await ctx.db.patch(p._id, { dropboxFolder: undefined, dropboxMoveAsk: undefined, ...(p.dropboxId ? { dropboxWas: g } : {}) });
      for (const c of await ctx.db.query("clients").withIndex("by_dropbox_folder", (q) => q.eq("dropboxFolder", g)).collect()) await ctx.db.patch(c._id, { dropboxFolder: undefined, ...(c.dropboxId ? { dropboxWas: g } : {}) });
      for (const vid of await ctx.db.query("videos").withIndex("by_dropbox_folder", (q) => q.eq("dropboxFolder", g)).collect()) await ctx.db.patch(vid._id, { dropboxFolder: undefined, ...(vid.dropboxId ? { dropboxWas: g } : {}) });
    }
    return changed;
  },
});

/** Dec 14: the rest of a very large folder's stored paths (lib/dropboxRepath.ts moves them a batch at a time). */
export const repathMore = internalMutation({
  args: { from: v.string(), to: v.string() },
  handler: async (ctx, a) => { await repathStored(ctx, a.from, a.to); },
});

// Runs every minute (crons.ts) and whenever Dropbox's webhook fires.
// Phase 0.5d step 4: with no business given (the cron, the webhook), sync every business that has Dropbox connected,
// each acting only for itself. With one (Sync now), just that business.
export const connectedBusinesses = internalQuery({
  args: {},
  handler: async (ctx) => {
    const off = new Set([...(await pausedNow(ctx)), ...(await readOnlyNow(ctx))]); // MT4; MT5-D9: nothing new comes in, and it catches up when it's back
    return [...new Set((await ctx.db.query("dropbox").collect()).map((d) => d.businessId).filter((b): b is Id<"businesses"> => !!b && !off.has(b)))];
  },
});

export const sync = internalAction({
  args: {},
  handler: async (ctx): Promise<{ connected: boolean; changes?: number; due?: number; error?: string; businesses?: number }> => {
    if (!ctx.asBusiness) {
      const bizs: Id<"businesses">[] = await ctx.runQuery(internal.dropbox.connectedBusinesses, {});
      const each: number[] = await eachBusiness(ctx, "dropbox.sync", bizs, async (asBusiness) => ((await ctx.runAction(internal.dropbox.sync, { asBusiness })) as { changes?: number }).changes ?? 0); // MT2: one business's failure doesn't stop the others
      return { connected: bizs.length > 0, changes: each.reduce((a, b) => a + b, 0), businesses: bizs.length };
    }
    const conn = await ctx.runQuery(internal.dropbox.getConnection, {});
    if (!conn) return { connected: false };
    let changes = 0;
    try {
      // Dec 9: once, Dropbox's own ids are read for every file and folder already known (they were never kept), so a
      // file or folder renamed or moved later is known for what it is rather than taken for a new one.
      if (conn.cursor && !conn.idsAt) {
        let page: any = await dbx(ctx, "/files/list_folder", { path: "", recursive: true, include_deleted: false });
        for (;;) {
          const known = (page.entries ?? []).filter((e: any) => (e[".tag"] === "file" || e[".tag"] === "folder") && typeof e.id === "string")
            .map((e: any) => ({ pathLower: e.path_lower as string, id: e.id as string, folder: e[".tag"] === "folder", ...(typeof e.content_hash === "string" ? { contentHash: e.content_hash as string } : {}) }));
          for (const part of slices<any>(known)) await ctx.runMutation(internal.dropbox.recordIds, { known: part });
          if (!page.has_more) break;
          page = await dbx(ctx, "/files/list_folder/continue", { cursor: page.cursor });
        }
        await ctx.runMutation(internal.dropbox.patchConnection, { patch: { idsAt: Date.now() } });
      }
      // "Make the folders" (Heston): once, the videos already on the portal get their folders (see dropboxOut.ts).
      // Dec 14 (review L5): "made" is set when the run finishes (dropboxOut.madeAll), not when it starts, so a run that
      // was cut short is started again half an hour on. It only ever adds the folders still missing.
      if (conn.cursor && conn.twoWay && !conn.foldersMadeAt && (!conn.foldersStartedAt || Date.now() - conn.foldersStartedAt > 30 * 60_000)) {
        await ctx.runMutation(internal.dropbox.patchConnection, { patch: { foldersStartedAt: Date.now() } });
        await ctx.scheduler.runAfter(5000, internal.dropboxOut.makeAll, {});
      }
      let cursor = conn.cursor;
      let r: any = cursor ? await dbx(ctx, "/files/list_folder/continue", { cursor }).catch((e) => {
        if (e instanceof DropboxError && e.status === 409 && /reset/.test(e.summary)) return null;
        throw e;
      }) : null;
      if (!r) r = await dbx(ctx, "/files/list_folder", { path: "", recursive: true, include_deleted: false });
      for (;;) {
        const files = (r.entries ?? []).filter((e: any) => e[".tag"] === "file")
          .map((e: any) => ({ pathLower: e.path_lower, pathDisplay: e.path_display, rev: e.rev, size: e.size, ...(typeof e.id === "string" ? { id: e.id } : {}), ...(typeof e.content_hash === "string" ? { contentHash: e.content_hash } : {}) }));
        // Dec 14 (second review N-H1): a page (up to ~2,000 entries) is handed over in slices, so no one step goes past
        // what Convex lets one function read. A step that fails is tried again the next minute from the same page.
        for (const part of slices<any>(files)) changes += await ctx.runMutation(internal.dropbox.recordFiles, { files: part });
        const gone = (r.entries ?? []).filter((e: any) => e[".tag"] === "deleted").map((e: any) => e.path_lower as string);
        if (gone.length) await ctx.runMutation(internal.dropbox.recordRemoved, { pathsLower: gone });
        // C7: folders under Clients/ and Projects/ make (or rename) clients and projects. Shallow first across the
        // whole page, so a client's folder is in before the projects inside it. Every slice sees what went away (a
        // rename without ids pairs the two halves); only the last forgets the folders that didn't come back.
        const folders = (r.entries ?? []).filter((e: any) => e[".tag"] === "folder").map((e: any) => ({ pathLower: e.path_lower as string, pathDisplay: e.path_display as string, ...(typeof e.id === "string" ? { id: e.id as string } : {}) }))
          .sort((a: { pathLower: string }, b: { pathLower: string }) => a.pathLower.split("/").length - b.pathLower.split("/").length);
        const parts = slices<any>(folders);
        for (let i = 0; i < parts.length; i++) changes += await ctx.runMutation(internal.dropbox.recordFolders, { folders: parts[i], gone: gone.slice(0, GONE_PAIRING), forget: false });
        // Third review T-M3: a path reported gone and there again in the same page (deleted and made again, a rename
        // that only changed capitals) keeps its link: only what's still gone is forgotten.
        const here = new Set<string>(folders.map((f: { pathLower: string }) => f.pathLower));
        for (const part of slices<string>(gone.filter((g: string) => !here.has(g)))) changes += await ctx.runMutation(internal.dropbox.recordFolders, { folders: [], gone: part });
        cursor = r.cursor;
        if (!r.has_more) break;
        r = await dbx(ctx, "/files/list_folder/continue", { cursor });
      }
      await ctx.runMutation(internal.dropbox.patchConnection, { patch: { cursor, lastSyncAt: Date.now(), lastError: undefined } });
    } catch (e) {
      await ctx.runMutation(internal.dropbox.patchConnection, { patch: { lastError: errText(e), lastSyncAt: Date.now() } });
      return { connected: true, error: errText(e) };
    }
    const due: Id<"dropFiles">[] = await ctx.runQuery(internal.dropbox.dueFiles, { now: Date.now() });
    for (const fileId of due) await ctx.scheduler.runAfter(0, internal.dropbox.importFile, { fileId });
    // Something new came in: look again just after the short wait, rather than at the next minute's check.
    if (changes > 0) await ctx.scheduler.runAfter(FAST_SETTLE_MS + 2000, internal.dropbox.sync, {});
    for (const fileId of await ctx.runQuery(internal.dropbox.linksToSweep, { now: Date.now() })) {
      await ctx.scheduler.runAfter(0, internal.dropbox.revokeLink, { fileId });
    }
    return { connected: true, changes, due: due.length };
  },
});

export const syncNow = action({
  args: {},
  handler: async (ctx) => {
    const me: { businessId: Id<"businesses"> | null } = await ctx.runQuery(internal.users.assertAllowed, {}); // the owner only (5e review, answer c)
    await ctx.scheduler.runAfter(0, internal.dropbox.sync, me.businessId ? { asBusiness: me.businessId } : {});
  },
});

// Dropbox webhook: GET answers the one-time challenge; POST means "something changed".
export const webhookVerify = httpAction(async (_ctx, req) => {
  const challenge = new URL(req.url).searchParams.get("challenge") ?? "";
  return new Response(challenge, { status: 200, headers: { "content-type": "text/plain", "x-content-type-options": "nosniff" } });
});

export async function dropboxSignatureOk(body: string, signature: string | null, secret: string) {
  if (!signature) return false;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(body)));
  const hex = Array.from(mac).map((b) => b.toString(16).padStart(2, "0")).join("");
  if (hex.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

export const webhookNotify = httpAction(async (ctx, req) => {
  const body = await req.text();
  const secret = process.env.DROPBOX_APP_SECRET;
  if (!secret || !(await dropboxSignatureOk(body, req.headers.get("x-dropbox-signature"), secret))) return new Response("bad signature", { status: 403 });
  await ctx.scheduler.runAfter(0, internal.dropbox.sync, {});
  return new Response(null, { status: 200 });
});

// ---------- importing one file ----------

export const claim = internalMutation({
  args: { fileId: v.id("dropFiles") },
  handler: async (ctx, { fileId }) => {
    const f = await ctx.db.get(fileId);
    if (!f) return null;
    const stuck = f.status === "importing" && Date.now() - f.lastChangeAt > 20 * 60_000;
    if (f.status !== "waiting" && !stuck) return null;
    await ctx.db.patch(fileId, { status: "importing", lastChangeAt: Date.now() });
    return f;
  },
});

export const patchFile = internalMutation({
  args: { fileId: v.id("dropFiles"), patch: v.any() },
  handler: async (ctx, { fileId, patch }) => {
    const allowed = ["status", "reason", "rev", "size", "lastChangeAt", "checks", "shareUrl", "linkRevokedAt", "folderRule", "dbxId", "contentHash"];
    const p: Record<string, unknown> = {};
    for (const k of allowed) if (k in patch) p[k] = patch[k];
    await ctx.db.patch(fileId, p);
  },
});

// Finds the project and video for /<Project>/<Video>/, making them if they're new.
export const findOrCreateTarget = internalMutation({
  args: { client: v.optional(v.string()), project: v.string(), video: v.string(), fileName: v.optional(v.string()) },
  handler: async (ctx, a) => {
    // A file named for the register (00001_LCArizona_v4.mp4) goes to that video, whatever folder it's in.
    const reg = a.fileName ? parseRegisterName(a.fileName) : null;
    const numbered = reg ? await videoByNumber(ctx, reg.number) : null;
    if (numbered) return { projectId: numbered.projectId, videoId: numbered._id };
    const now = Date.now();
    const projects = await ctx.db.query("projects").collect();
    const picked = pickProject(projects, a.project, a.client);
    let project = picked?.project;
    if (picked?.setClient && a.client) {
      try { await moveProjectByName(ctx, picked.project, a.client.trim()); } catch (e) { if (!(e instanceof ConvexError)) throw e; } // a name two clients share: no move
    }
    if (!project) {
      const { jobNumber, name } = splitJob(a.project);
      const twin = a.client ? (await ctx.db.query("clients").collect()).filter((c) => nameKey(c.name) === nameKey(a.client!)).length > 1 : false;
      const id = await ctx.db.insert("projects", { name, ...(jobNumber ? { jobNumber } : {}), ...(a.client && !twin ? { client: a.client.trim() } : {}), createdAt: now });
      project = (await ctx.db.get(id))!;
    }
    const videos = await ctx.db.query("videos").withIndex("by_project", (q) => q.eq("projectId", project!._id)).collect();
    const t = a.video.trim().toLowerCase();
    let video = videos.find((x) => x.title.trim().toLowerCase() === t);
    if (!video) {
      const { videoId } = await insertVideo(ctx, { projectId: project._id, title: a.video.trim() });
      video = (await ctx.db.get(videoId))!;
    }
    return { projectId: project._id, videoId: video._id };
  },
});

// Dec 9 (Heston): the folder decides the video. A video file directly inside a video's folder
// (Clients/<Client>/<Project>/<Video>/ or Projects/<Project>/<Video>/) is that video's next version, whatever the file
// is called: the video keeps the title it has on the portal. A file anywhere else isn't picked up, and says why.
export const FOLDER_RULE = {
  project: "It's loose in a project's folder. Put it in a folder named for its video (Project/Video/) and it becomes that video's next version.",
  deep: "It's in a folder inside a video's folder. Only files directly in a video's folder are picked up.",
  outside: "It isn't in a video's folder (Clients/Client/Project/Video/ or Projects/Project/Video/).",
};
/** MT4-D5: a new business's uploads are all going at once: this file waits its turn and is looked at again. */
const later = () => ({ status: "waiting" as const, reason: UPLOADS_GOING, lastChangeAt: Date.now() });
export const folderTarget = internalMutation({
  args: { fileId: v.id("dropFiles") },
  handler: async (ctx, { fileId }): Promise<{ ok: true; videoId: Id<"videos">; projectId: Id<"projects">; version: number | null } | { ok: false; reason: string; wait?: boolean; rule?: boolean }> => {
    const f = await ctx.db.get(fileId);
    if (!f) return { ok: false, reason: "The file is gone." };
    const spot = fileSpot(f.pathLower);
    // rule: skipped only for where it sits, so moving it into a video's folder picks it up (review H1).
    if (spot.kind !== "video") return { ok: false, rule: true, reason: FOLDER_RULE[spot.kind] };
    const fileName = f.pathDisplay.split("/").pop() ?? "";
    let video = await ctx.db.query("videos").withIndex("by_dropbox_folder", (q) => q.eq("dropboxFolder", spot.videoFolder)).first();
    if (!video) {
      // The folder hasn't made its video yet (it was there before folders made videos, or the file came first).
      const project = await ctx.db.query("projects").withIndex("by_dropbox_folder", (q) => q.eq("dropboxFolder", spot.projectFolder)).first();
      if (!project) return { ok: false, wait: true, rule: true, reason: "Waiting for its project's folder to be picked up." };
      const parts = f.pathDisplay.split("/").filter(Boolean);
      const name = (parts[parts.length - 2] ?? "").trim().slice(0, 200);
      if (!name) return { ok: false, reason: FOLDER_RULE.outside };
      const inProject = await ctx.db.query("videos").withIndex("by_project", (q) => q.eq("projectId", project._id)).collect();
      const byTitle = inProject.filter((x) => !x.dropboxFolder && nameKey(x.title) === nameKey(name));
      if (byTitle.length > 1) return { ok: false, reason: `Two videos in this project are called ${name}. Rename one on the portal, then save the file again.` };
      if (byTitle.length === 1) { await ctx.db.patch(byTitle[0]._id, { dropboxFolder: spot.videoFolder, dropboxWas: undefined }); video = byTitle[0]; }
      else {
        const made = await insertVideo(ctx, { projectId: project._id, title: name });
        await ctx.db.patch(made.videoId, { dropboxFolder: spot.videoFolder });
        video = (await ctx.db.get(made.videoId))!;
      }
    }
    // The same render again (its folder was renamed or it was dragged around, and Dropbox's id didn't carry over):
    // never a second version of it, and no "new cut" email.
    // Dec 14 (review H2): what's in the file decides. A file whose content is already a version of this video isn't
    // imported again, wherever it now sits and whatever it's called. (It used to go by path: "the same path saved
    // again is a new render", which a new revision without new content walked straight through.) Only a row from
    // before hashes were kept still goes by name, size and path.
    for (const x of await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", video!._id)).collect()) {
      if (x.status === "failed") continue;
      const at = await ctx.db.query("dropFiles").withIndex("by_version", (q) => q.eq("versionId", x._id)).first();
      if (at?._id === f._id) continue;
      const known = at?.contentHash && f.contentHash ? at.contentHash === f.contentHash : null;
      if (known === true) return { ok: false, reason: `Already on the portal as v${x.number} (the same file).` };
      if (known === null && x.fileName === fileName && x.fileSize === f.size && at?.pathLower !== f.pathLower) return { ok: false, reason: `Already on the portal as v${x.number} (the same file, moved).` };
    }
    const no = await noRoomFor(ctx, video.businessId, f.size);
    if (no) return { ok: false, reason: no }; // MT4-D5
    return { ok: true, videoId: video._id, projectId: video.projectId, version: versionInName(fileName) };
  },
});

export const addVersion = internalMutation({
  args: { fileId: v.id("dropFiles"), videoId: v.id("videos"), bunnyGuid: v.string(), fileName: v.string(), fileSize: v.number(), dropboxPath: v.string(), shareUrl: v.optional(v.string()), number: v.optional(v.number()), note: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const no = await noRoomFor(ctx, (await ctx.db.get(a.videoId))?.businessId, a.fileSize); // MT4-D5: again here, so imports going together can't all pass
    if (no) throw new ConvexError(no);
    const existing = await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", a.videoId)).collect();
    const number = a.number && !existing.some((x) => x.number === a.number) ? a.number : existing.reduce((m, x) => Math.max(m, x.number), 0) + 1;
    const now = Date.now();
    const versionId = await ctx.db.insert("versions", {
      videoId: a.videoId, number, status: "processing", pollCount: 0, bunnyGuid: a.bunnyGuid, fileName: a.fileName.slice(0, 300),
      fileSize: a.fileSize, startTimecode: "01:00:00:00", uploaderName: "Dropbox", dropboxPath: a.dropboxPath, createdAt: now,
      qualityMenu: true, // Nov 4: 1080p by default, 4K when there is one
    });
    await ctx.db.patch(a.videoId, { updatedAt: now, final: undefined }); // a new version reopens an approved video
    await ctx.db.patch(a.fileId, { status: "imported", versionId, shareUrl: a.shareUrl, importedAt: now, lastChangeAt: now, reason: a.note });
    return { versionId, number };
  },
});

// ---------- Render-to-review (R3, Oct 22) ----------

// What a register name points at: the video for its number, and whether its version number is free.
export const registerTarget = internalQuery({
  args: { number: v.number(), version: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const vid = await videoByNumber(ctx, a.number);
    if (!vid) return { found: false as const };
    const versions = await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", vid._id)).collect();
    const top = versions.reduce((m, x) => Math.max(m, x.number), 0);
    const taken = a.version !== undefined && versions.some((x) => x.number === a.version);
    return { found: true as const, videoId: vid._id, projectId: vid.projectId, shortTitle: vid.shortTitle ?? "", next: top + 1, taken };
  },
});

// C7: when a register-named file sits in a project folder that isn't the video's project, a note for the drop list.
export const folderNote = internalQuery({
  args: { pathLower: v.string(), pathDisplay: v.string(), projectId: v.id("projects") },
  handler: async (ctx, a) => {
    const pf = projectFolderOf(a.pathLower, a.pathDisplay);
    if (!pf) return null;
    const folderProject = await ctx.db.query("projects").withIndex("by_dropbox_folder", (q) => q.eq("dropboxFolder", pf.folder)).first();
    if (!folderProject || folderProject._id === a.projectId) return null;
    const own = await ctx.db.get(a.projectId);
    return `Saved under ${pf.client ? `${pf.client} › ` : ""}${pf.project}, but video is in ${own?.client ? `${own.client} › ` : ""}${own?.name ?? "another project"} (the number wins).`;
  },
});

// C7: "Register & import" on a flagged render that sits in a project folder: registers a new video in that project
// (title and short title from the file name unless given), and imports the file as its v1 under the register name.
// The file in Dropbox keeps its own name; only the site's copy is named by the register.
export const registerFlagged = mutation({
  args: { fileId: v.id("dropFiles"), title: v.optional(v.string()), shortTitle: v.optional(v.string()), videoId: v.optional(v.id("videos")) },
  handler: async (ctx, a) => {
    await requireOwner(ctx); // 5e review (answer c): Dropbox is the owner's
    const f = await ctx.db.get(a.fileId);
    if (!f || f.status !== "flagged") throw new ConvexError("That file isn't waiting to be registered.");
    const ext = f.pathDisplay.split(".").pop();
    // The next version of a video that's already in the register (a plain-named render of an existing cut).
    if (a.videoId) {
      const vid = await ctx.db.get(a.videoId);
      if (!vid?.number || !vid.shortTitle) throw new ConvexError("That video isn't in the register yet.");
      const version = (await highestVersion(ctx, vid._id)) + 1;
      await ctx.db.patch(f._id, { status: "waiting", reason: undefined, registerAs: { number: vid.number, shortTitle: vid.shortTitle, version }, lastChangeAt: Date.now() - 10 * 60_000, checks: 0 });
      await ctx.scheduler.runAfter(0, internal.dropbox.importFile, { fileId: f._id });
      const p = await ctx.db.get(vid.projectId);
      return { videoId: vid._id, number: String(vid.number).padStart(5, "0"), fileName: `${String(vid.number).padStart(5, "0")}_${vid.shortTitle}_v${version}.${ext}`, project: p?.name ?? "", client: p?.client ?? null };
    }
    const pf = projectFolderOf(f.pathLower, f.pathDisplay);
    if (!pf) throw new ConvexError("Move it into a project folder first (Clients/<Client>/<Project>/ or Projects/<Project>/).");
    const project = await ctx.db.query("projects").withIndex("by_dropbox_folder", (q) => q.eq("dropboxFolder", pf.folder)).first();
    if (!project) throw new ConvexError("That folder hasn't been picked up as a project yet. Give it a minute, then try again.");
    const base = (f.pathDisplay.split("/").pop() ?? "video").replace(/\.[A-Za-z0-9]{2,4}$/, "");
    const title = (a.title ?? "").trim().slice(0, 160) || base.replace(/[_-]+/g, " ").trim() || "Video";
    const shortTitle = (a.shortTitle ?? "").trim() || shortTitleFrom(title);
    const bad = shortTitleError(shortTitle);
    if (bad) throw new ConvexError(bad);
    const made = await insertVideo(ctx, { projectId: project._id, title, shortTitle });
    await ctx.db.patch(f._id, { status: "waiting", reason: undefined, registerAs: { number: made.number, shortTitle, version: 1 }, lastChangeAt: Date.now() - 10 * 60_000, checks: 0 });
    await ctx.scheduler.runAfter(0, internal.dropbox.importFile, { fileId: f._id });
    return { videoId: made.videoId, number: String(made.number).padStart(5, "0"), fileName: `${made.fileName}.${ext}`, project: project.name, client: project.client ?? null };
  },
});

export const flagFile = internalMutation({
  args: { fileId: v.id("dropFiles"), reason: v.string() },
  handler: async (ctx, { fileId, reason }) => {
    await ctx.db.patch(fileId, { status: "flagged", reason, lastChangeAt: Date.now() });
  },
});

// A review export: the version starts as "processing" while the render is copied into Bunny Storage.
export const addFileVersion = internalMutation({
  args: {
    fileId: v.id("dropFiles"), videoId: v.id("videos"), number: v.optional(v.number()), fileName: v.string(), fileSize: v.number(), dropboxPath: v.string(),
    frames: v.number(), fpsNum: v.number(), fpsDen: v.number(), width: v.number(), height: v.number(), seconds: v.number(), note: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const no = await noRoomFor(ctx, (await ctx.db.get(a.videoId))?.businessId, a.fileSize); // MT4-D5: again here, so imports going together can't all pass
    if (no) throw new ConvexError(no);
    const existing = await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", a.videoId)).collect();
    const number = a.number && !existing.some((x) => x.number === a.number) ? a.number : existing.reduce((m, x) => Math.max(m, x.number), 0) + 1;
    const now = Date.now();
    const rand = Array.from(crypto.getRandomValues(new Uint8Array(8))).map((b) => b.toString(16).padStart(2, "0")).join("");
    const safe = a.fileName.replace(/[^\w.-]+/g, "_").replace(/\.{2,}/g, "_").slice(0, 120);
    const storagePath = `review/${a.videoId}/${rand}/${safe}`;
    const versionId = await ctx.db.insert("versions", {
      videoId: a.videoId, number, status: "processing", source: "file", bunnyGuid: "", storagePath, fileName: a.fileName.slice(0, 300), fileSize: a.fileSize,
      fpsNum: a.fpsNum, fpsDen: a.fpsDen, frameCount: a.frames, frameCountFrom: "file", width: a.width, height: a.height, lengthSeconds: a.seconds,
      mp4Heights: [], startTimecode: "01:00:00:00", uploaderName: "Dropbox", dropboxPath: a.dropboxPath, createdAt: now, encodeProgress: 0,
      qualityMenu: true, // Nov 4: a render bigger than 1080p plays at 1080p (scrub library copy) once that's made; 4K on choice
    });
    await ctx.db.patch(a.videoId, { updatedAt: now, final: undefined });
    await ctx.db.patch(a.fileId, { status: "imported", versionId, importedAt: now, lastChangeAt: now, reason: a.note });
    return { versionId, number, storagePath };
  },
});

// The copy finished: the version plays now. Transcript, waveform, Slack and the scrub copy follow.
export const fileReady = internalMutation({
  args: { versionId: v.id("versions"), fileUrl: v.string(), bytes: v.number(), copyMs: v.number() },
  handler: async (ctx, a) => {
    const ver = await ctx.db.get(a.versionId);
    if (!ver || (ver.status === "ready" && ver.fileUrl)) return; // already done (a second copy run finds it ready)
    const now = Date.now();
    await ctx.db.patch(a.versionId, { status: "ready", readyAt: now, fileUrl: a.fileUrl, storageBytes: a.bytes, storageCheckedAt: now, encodeProgress: 100, copyError: undefined, copyMs: a.copyMs });
    await ctx.db.patch(ver.videoId, { updatedAt: now });
    await ctx.scheduler.runAfter(0, internal.slack.versionReady, { versionId: a.versionId });
    await ctx.scheduler.runAfter(NEW_VERSION_DELAY_MS, internal.emails.newVersion, { versionId: a.versionId }); // C4
    if (process.env.ELEVENLABS_API_KEY) await ctx.runMutation(internal.transcripts.markPending, { versionId: a.versionId });
    await ctx.scheduler.runAfter(0, internal.transcribe.run, { versionId: a.versionId, attempt: 0 });
    await ctx.runMutation(internal.waveforms.markPending, { versionId: a.versionId });
    await ctx.scheduler.runAfter(2000, internal.waveform.run, { versionId: a.versionId, attempt: 0 });
    await ctx.scheduler.runAfter(0, internal.reviewFiles.startScrub, { versionId: a.versionId });
  },
});

export const fileVersionsWithoutScrub = internalQuery({
  args: {},
  handler: async (ctx) => (await ctx.db.query("versions").collect())
    .filter((x) => x.source === "file" && x.status === "ready" && x.fileUrl && (!x.scrubGuid || x.scrubStatus === "failed"))
    .map((x) => x._id as string),
});

async function shareLink(ctx: ActionCtx, path: string): Promise<{ url: string; shared: boolean }> {
  try {
    const r = await dbx(ctx, "/sharing/create_shared_link_with_settings", { path, settings: { audience: "public", access: "viewer", allow_download: true } });
    return { url: r.url, shared: true };
  } catch (e) {
    if (e instanceof DropboxError && e.status === 409 && /shared_link_already_exists/.test(e.summary)) {
      const l = await dbx(ctx, "/sharing/list_shared_links", { path, direct_only: true });
      if (l.links?.[0]?.url) return { url: l.links[0].url, shared: true };
    }
    // The team may not allow public links. A temporary link (4 hours, nothing to clean up) is the fallback.
    const t = await dbx(ctx, "/files/get_temporary_link", { path });
    return { url: t.link, shared: false };
  }
}

async function revokeUrl(ctx: ActionCtx, url: string) {
  try {
    await dbx(ctx, "/sharing/revoke_shared_link", { url });
  } catch (e) {
    if (e instanceof DropboxError && e.status === 409 && /shared_link_not_found|shared_link_access_denied/.test(e.summary)) return;
    throw e;
  }
}

export const importFile = internalAction({
  args: { fileId: v.id("dropFiles") },
  handler: async (ctx, { fileId }): Promise<{ result: string }> => {
    const f: Doc<"dropFiles"> | null = await ctx.runMutation(internal.dropbox.claim, { fileId });
    if (!f) return { result: "not waiting" };
    const place = placeFor(f.pathDisplay);
    if (!place.ok) {
      await ctx.runMutation(internal.dropbox.patchFile, { fileId, patch: { status: "skipped", reason: place.reason } });
      return { result: "skipped" };
    }
    let link: { url: string; shared: boolean } | null = null;
    try {
      const meta = await dbx(ctx, "/files/get_metadata", { path: f.pathLower });
      if (meta[".tag"] !== "file") throw new Error("It's no longer a file.");
      if (meta.rev !== f.rev) {
        await ctx.runMutation(internal.dropbox.patchFile, { fileId, patch: { status: "waiting", rev: meta.rev, size: meta.size, ...(typeof meta.id === "string" ? { dbxId: meta.id } : {}), ...(typeof meta.content_hash === "string" ? { contentHash: meta.content_hash } : {}), lastChangeAt: Date.now(), checks: 0 } });
        return { result: "changed again; waiting" };
      }
      // R3: the name decides the video. Anything that doesn't match is flagged, never guessed.
      // C7: "Register & import" on a flagged file gives it a register name on the site without renaming the file.
      // Dec 9 (Heston): the register is paused. A render still named for it (one in flight, or an old habit) goes to
      // its number's video when that number exists and the version is free; everything else goes by its folder.
      const reg = f.registerAs ?? place.register;
      const hit = reg ? await ctx.runQuery(internal.dropbox.registerTarget, { number: reg.number, version: reg.version ?? undefined }) : null;
      const byNumber = reg && hit?.found && !hit.taken ? { videoId: hit.videoId, projectId: hit.projectId, version: reg.version } : null;
      let byFolder: { videoId: Id<"videos">; projectId: Id<"projects">; version: number | null } | null = null;
      if (!byNumber) {
        const t = await ctx.runMutation(internal.dropbox.folderTarget, { fileId });
        if (!t.ok) {
          const checks = f.checks + 1;
          await ctx.runMutation(internal.dropbox.patchFile, {
            fileId, patch: t.reason === UPLOADS_GOING ? later() : t.wait && checks < 10 ? { status: "waiting", reason: t.reason, lastChangeAt: Date.now(), checks } : { status: "skipped", reason: t.wait ? FOLDER_RULE.outside : t.reason, ...(t.rule ? { folderRule: true } : {}) },
          });
          return { result: t.wait && checks < 10 ? "waiting for its folder" : `skipped: ${t.reason}` };
        }
        byFolder = t;
      }
      const to = (byNumber ?? byFolder)!;
      const no: string | null = byNumber ? await ctx.runQuery(internal.limits.room, { videoId: byNumber.videoId, size: meta.size }) : null; // MT4-D5 (by its folder: folderTarget asked)
      if (no) { await ctx.runMutation(internal.dropbox.patchFile, { fileId, patch: no === UPLOADS_GOING ? later() : { status: "skipped", reason: no } }); return { result: `skipped: ${no}` }; }
      const fileName = f.registerAs ? `${String(f.registerAs.number).padStart(5, "0")}_${f.registerAs.shortTitle}_v${f.registerAs.version}.${place.ext}` : place.fileName;
      let tempLink: string | null = null;
      if (place.checkIndex) {
        const t = await dbx(ctx, "/files/get_temporary_link", { path: f.pathLower });
        tempLink = t.link as string;
        const complete = await mp4HasIndex(httpRangeReader(t.link), meta.size);
        if (!complete) {
          const checks = f.checks + 1;
          await ctx.runMutation(internal.dropbox.patchFile, {
            fileId, patch: checks >= MAX_CHECKS
              ? { status: "failed", reason: "This file never finished: it has no index. Render or export it again.", checks }
              : { status: "waiting", reason: "Waiting for the file to finish.", lastChangeAt: Date.now(), checks },
          });
          return { result: "not finished yet" };
        }
      }
      const target = { videoId: to.videoId };
      // C7: the number wins over the folder; say so when they disagree, so a misfiled render is easy to spot.
      const folderNote: string | null = byNumber ? await ctx.runQuery(internal.dropbox.folderNote, { pathLower: f.pathLower, pathDisplay: f.pathDisplay, projectId: to.projectId }) : null;
      // A review export (H.264 + AAC MP4, index at the front) is stored and played as it is.
      let why = "";
      if (tempLink && (place.ext === "mp4" || place.ext === "m4v")) {
        const chk = await checkReviewExport(httpRangeReader(tempLink), meta.size);
        if (chk.ok) {
          const r = await ctx.runMutation(internal.dropbox.addFileVersion, {
            fileId, videoId: target.videoId, number: to.version ?? undefined, fileName, fileSize: meta.size, dropboxPath: f.pathDisplay,
            frames: chk.frames, fpsNum: chk.fpsNum, fpsDen: chk.fpsDen, width: chk.width, height: chk.height, seconds: chk.seconds, note: folderNote ?? undefined,
          });
          await ctx.scheduler.runAfter(0, internal.reviewFiles.copy, { versionId: r.versionId, dropboxPath: f.pathLower, size: meta.size, attempt: 0 });
          return { result: "copying a review export" };
        }
        why = chk.reason;
      } else {
        why = `.${place.ext} file`;
      }
      // Anything else goes to Bunny Stream to be converted, as before.
      link = await shareLink(ctx, f.pathLower);
      const { lib } = bunnyEnv();
      const tag = `wr-import-${fileId}`;
      const fetched = (await bunnyCall(`/library/${lib}/videos/fetch`, { method: "POST", body: JSON.stringify({ url: link.shared ? directLink(link.url) : link.url, title: tag }) })) as { id?: string };
      // Bunny returns the new video's id (seen live, Oct 21), though its docs don't promise it: if it's missing,
      // find the video by its one-off title. Then give it the file's name.
      let guid: string | null = typeof fetched?.id === "string" && fetched.id ? fetched.id : null;
      for (let i = 0; i < 20 && !guid; i++) {
        await new Promise((r) => setTimeout(r, i === 0 ? 1500 : 3000));
        const found = (await bunnyCall(`/library/${lib}/videos?page=1&itemsPerPage=10&search=${encodeURIComponent(tag)}`)) as { items?: Array<{ guid: string; title: string }> };
        guid = found.items?.find((x) => x.title === tag)?.guid ?? null;
      }
      if (!guid) throw new Error("Bunny didn't start the import.");
      await bunnyCall(`/library/${lib}/videos/${guid}`, { method: "POST", body: JSON.stringify({ title: fileName }) }).catch(() => null);
      const { versionId } = await ctx.runMutation(internal.dropbox.addVersion, {
        fileId, videoId: target.videoId, bunnyGuid: guid, fileName, fileSize: f.size, dropboxPath: f.pathDisplay,
        shareUrl: link.shared ? link.url : undefined, number: to.version ?? undefined, note: `Converted by Bunny (not a review export: ${why})${folderNote ? ` · ${folderNote}` : ""}`,
      }).catch(async (e) => { await bunnyCall(`/library/${lib}/videos/${guid}`, { method: "DELETE" }).catch(() => null); throw e; });
      await ctx.scheduler.runAfter(5000, internal.uploads.poll, { versionId });
      return { result: "imported" };
    } catch (e) {
      if (link?.shared) await revokeUrl(ctx, link.url).catch(() => null);
      if (e instanceof DropboxError && e.status === 409 && /not_found/.test(e.summary)) {
        await ctx.runMutation(internal.dropbox.patchFile, { fileId, patch: { status: "skipped", reason: "Removed from Dropbox before it was imported." } });
        return { result: "removed before import" };
      }
      const limit = e instanceof ConvexError && (e.data === OVER_VIDEO || e.data === UPLOADS_GOING) ? String(e.data) : null; // MT4-D5: filled up while this one was on its way
      await ctx.runMutation(internal.dropbox.patchFile, { fileId, patch: limit === UPLOADS_GOING ? later() : { status: limit ? "skipped" : "failed", reason: limit ?? errText(e) } });
      return { result: `failed: ${errText(e)}` };
    }
  },
});

// Called by the upload poll once Bunny has the file (and by the sweep): deletes the share link.
export const fileForVersion = internalQuery({
  args: { versionId: v.id("versions") },
  handler: async (ctx, { versionId }) => (await ctx.db.query("dropFiles").withIndex("by_version", (q) => q.eq("versionId", versionId)).first())?._id ?? null,
});

export const revokeForVersion = internalAction({
  args: { versionId: v.id("versions") },
  handler: async (ctx, { versionId }) => {
    const fileId = await ctx.runQuery(internal.dropbox.fileForVersion, { versionId });
    if (fileId) await ctx.runAction(internal.dropbox.revokeLink, { fileId });
  },
});

export const getFile = internalQuery({ args: { fileId: v.id("dropFiles") }, handler: async (ctx, { fileId }) => ctx.db.get(fileId) });

export const revokeLink = internalAction({
  args: { fileId: v.id("dropFiles") },
  handler: async (ctx, { fileId }) => {
    const f = await ctx.runQuery(internal.dropbox.getFile, { fileId });
    if (!f?.shareUrl || f.linkRevokedAt) return { revoked: false };
    await revokeUrl(ctx, f.shareUrl);
    await ctx.runMutation(internal.dropbox.patchFile, { fileId, patch: { linkRevokedAt: Date.now() } });
    return { revoked: true };
  },
});

// For tests and the CI check: are any share links left on files in the drop folder? Counts only.
export const shareLinkCount = internalAction({
  args: {},
  handler: async (ctx) => {
    const conn = await ctx.runQuery(internal.dropbox.getConnection, {});
    if (!conn) return { connected: false };
    let r = await dbx(ctx, "/sharing/list_shared_links", {});
    let n = (r.links ?? []).length;
    while (r.has_more) { r = await dbx(ctx, "/sharing/list_shared_links", { cursor: r.cursor }); n += (r.links ?? []).length; }
    return { connected: true, sharedLinks: n };
  },
});

// Live check of the Bunny half of an import, without Dropbox: Bunny fetches an existing version's small MP4
// (with the site as referer), we find the new video by its one-off title, then delete it. Returns steps only.
export const bunnyFetchCheck = internalAction({
  args: {},
  handler: async (ctx) => {
    const { lib } = bunnyEnv();
    const src: { guid: string; height: number } | null = await ctx.runQuery(internal.dropbox.anyReadyMp4, {});
    if (!src) return { ok: false, step: "no ready version with an MP4 copy" };
    const site = SITE_SLASH();
    const url = await signUrl(`https://${process.env.BUNNY_STREAM_CDN || "vz-3ba0610b-f90.b-cdn.net"}/${src.guid}/play_${src.height}p.mp4`);
    const tag = `wr-fetch-check-${randomToken(6)}`;
    const steps: string[] = [];
    let guid: string | null = null;
    try {
      const r = await bunnyCall(`/library/${lib}/videos/fetch`, { method: "POST", body: JSON.stringify({ url, title: tag, headers: { Referer: site } }) });
      steps.push(`fetch accepted: ${JSON.stringify(r).slice(0, 80)}`);
      for (let i = 0; i < 20 && !guid; i++) {
        await new Promise((res) => setTimeout(res, i === 0 ? 1500 : 3000));
        const found = (await bunnyCall(`/library/${lib}/videos?page=1&itemsPerPage=10&search=${encodeURIComponent(tag)}`)) as { items?: Array<{ guid: string; title: string }> };
        guid = found.items?.find((x) => x.title === tag)?.guid ?? null;
      }
      steps.push(guid ? "found the new video by its title" : "never found the new video");
      if (guid) {
        let status = -1;
        for (let i = 0; i < 20 && status < 1; i++) {
          await new Promise((res) => setTimeout(res, 3000));
          status = ((await bunnyCall(`/library/${lib}/videos/${guid}`)) as { status: number }).status;
        }
        steps.push(`status after fetch: ${status}`);
        await bunnyCall(`/library/${lib}/videos/${guid}`, { method: "POST", body: JSON.stringify({ title: "fetch check (renamed)" }) });
        steps.push("renamed");
      }
      return { ok: Boolean(guid), steps };
    } catch (e) {
      steps.push(`error: ${errText(e)}`);
      return { ok: false, steps };
    } finally {
      if (guid) { await bunnyCall(`/library/${lib}/videos/${guid}`, { method: "DELETE" }).catch(() => null); steps.push("deleted the test video"); }
    }
  },
});

export const anyReadyMp4 = internalQuery({
  args: {},
  handler: async (ctx) => {
    for (const ver of await ctx.db.query("versions").order("desc").collect()) {
      if (ver.status === "ready" && ver.mp4Heights?.length) return { guid: ver.bunnyGuid, height: Math.min(...ver.mp4Heights) };
    }
    return null;
  },
});

// For the CI check (public logs): what the drop folder has seen, without names or paths.
export const debugSummary = internalQuery({
  args: {},
  handler: async (ctx) => {
    const conn = await ctx.db.query("dropbox").first();
    const now = Date.now();
    const files = (await ctx.db.query("dropFiles").collect()).map((f) => ({
      depth: f.pathDisplay.split("/").filter(Boolean).length,
      ext: (f.pathDisplay.split(".").pop() ?? "").toLowerCase(),
      sizeMB: Math.round(f.size / 1e5) / 10,
      status: f.status, checks: f.checks, reason: f.reason ?? null,
      seenMinAgo: Math.round((now - f.firstSeenAt) / 60000), changedMinAgo: Math.round((now - f.lastChangeAt) / 60000),
      hasVersion: Boolean(f.versionId), linkOpen: Boolean(f.shareUrl && !f.linkRevokedAt),
    }));
    return {
      connected: Boolean(conn), connectedMinAgo: conn ? Math.round((now - conn.connectedAt) / 60000) : null,
      lastSyncSecAgo: conn?.lastSyncAt ? Math.round((now - conn.lastSyncAt) / 1000) : null, lastError: conn?.lastError ?? null,
      hasCursor: Boolean(conn?.cursor), files,
    };
  },
});

// For the CI check: list the drop folder's top two levels as Dropbox sees it (depth and counts only, no names).
export const folderShape = internalAction({
  args: {},
  handler: async (ctx) => {
    const conn = await ctx.runQuery(internal.dropbox.getConnection, {});
    if (!conn) return { connected: false };
    let r = await dbx(ctx, "/files/list_folder", { path: "", recursive: true, include_deleted: false });
    const entries: Array<{ tag: string; depth: number; ext: string | null; sizeMB: number | null }> = [];
    for (;;) {
      for (const e of r.entries ?? []) entries.push({ tag: e[".tag"], depth: (e.path_display as string).split("/").filter(Boolean).length, ext: e[".tag"] === "file" ? (e.name.split(".").pop() ?? "").toLowerCase() : null, sizeMB: e.size ? Math.round(e.size / 1e5) / 10 : null });
      if (!r.has_more) break;
      r = await dbx(ctx, "/files/list_folder/continue", { cursor: r.cursor });
    }
    const acct = await dbx(ctx, "/users/get_current_account", null).catch(() => null);
    return { connected: true, accountType: acct?.account_type?.[".tag"] ?? null, team: Boolean(acct?.team), rootIsTeamSpace: acct?.root_info?.[".tag"] ?? null, entries };
  },
});

// For the CI check: drop rows and Dropbox-made versions with ids and times only (no names), to trace an import.
export const debugTrace = internalQuery({
  args: {},
  handler: async (ctx) => {
    const t = (x?: number) => (x ? new Date(x).toISOString().slice(11, 19) : null);
    const files = (await ctx.db.query("dropFiles").collect()).map((f) => ({
      id: f._id.slice(-6), status: f.status, rev: f.rev, created: t(f._creationTime), firstSeen: t(f.firstSeenAt), lastChange: t(f.lastChangeAt), imported: t(f.importedAt), version: f.versionId?.slice(-6) ?? null, sizeMB: Math.round(f.size / 1e5) / 10,
    }));
    const versions = (await ctx.db.query("versions").collect()).filter((x) => x.dropboxPath).map((x) => ({
      id: x._id.slice(-6), number: x.number, video: x.videoId.slice(-6), guid: x.bunnyGuid.slice(0, 8), created: t(x.createdAt), status: x.status,
    }));
    const scheduled = (await ctx.db.system.query("_scheduled_functions").order("desc").take(60))
      .filter((s) => s.name.includes("importFile") || s.name.includes("dropbox:sync"))
      .map((s) => ({ name: s.name, at: t(s.scheduledTime), state: s.state.kind, args: s.name.includes("importFile") ? String((s.args[0] as { fileId?: string })?.fileId ?? "").slice(-6) : null }));
    return { files, versions, scheduled };
  },
});

// Oct 28 (Phase 0.5d step 4): run the minute job once, by hand, and report only whether it ran (counts, no names).
export const syncSelfTest = internalAction({
  args: {},
  handler: async (ctx): Promise<{ ok: boolean; connected: boolean; businesses?: number; changes?: number; error?: string }> => {
    const r: { connected: boolean; businesses?: number; changes?: number; error?: string } = await ctx.runAction(internal.dropbox.sync, {});
    return { ok: r.connected && !r.error, connected: r.connected, businesses: r.businesses, changes: r.changes, error: r.error ? "failed" : undefined };
  },
});

// Dec 22: are the masters still where the portal thinks? Reads only, counts only (these logs can be read by others).
export const mastersSelfTest = internalAction({
  args: {},
  handler: async (ctx): Promise<{ ok: boolean; versions: number; path: number; id: number; size: number; changed: number; gone: number; failed: number }> => {
    // changed: a later render was saved over it; gone: it isn't there.
    const n = { versions: 0, path: 0, id: 0, size: 0, changed: 0, gone: 0, failed: 0 };
    if (!ctx.asBusiness) {
      for (const b of await ctx.runQuery(internal.dropbox.connectedBusinesses, {}) as Id<"businesses">[]) {
        const r: typeof n = await ctx.runAction(internal.dropbox.mastersSelfTest, { asBusiness: b });
        for (const k of Object.keys(n) as Array<keyof typeof n>) n[k] += r[k];
      }
      return { ok: n.versions > 0 && !n.changed && !n.gone && !n.failed, ...n };
    }
    const ids: Id<"versions">[] = await ctx.runQuery(internal.dropbox.withMasters, {});
    for (let i = 0; i < ids.length; i += 8) await Promise.all(ids.slice(i, i + 8).map(async (versionId) => {
      n.versions++;
      try { const m = await findMaster(ctx, versionId); n[m.state === "found" ? m.how : m.changed ? "changed" : "gone"]++; } catch { n.failed++; }
    }));
    return { ok: !n.changed && !n.gone && !n.failed, ...n };
  },
});
export const withMasters = internalQuery({
  args: {},
  handler: async (ctx) => (await ctx.db.query("versions").withIndex("by_dropbox_path", (q) => q.gt("dropboxPath", "")).take(3000)).filter((x) => x.status === "ready" && x.source !== "file").map((x) => x._id),
});
