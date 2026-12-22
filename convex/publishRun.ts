"use node";
// Marketing › posting (MK4, Dec 22): one step of putting a post on Instagram or YouTube. publish.ts keeps the state,
// starts these runs and decides what a failure means; the rules of each platform are in lib/social.ts.
//
// Instagram fetches the file itself from an address anyone can open, so it gets a Dropbox link that lasts four hours, or
// a copy made for it here and deleted when the post is done (Review's own files only answer the portal's pages). It then
// takes a while to read the file, and is told to publish once it says it's ready.
//
// YouTube is sent the file: read from where it is and passed on 16 MB at a time, never held whole, and written down after
// each piece, so a file of any size carries on from where it was after a run ends or is cut off.
//
// Runs in Node for the streaming. Nothing here logs an address, a token or an answer's text.
import { v } from "convex/values";
import https from "node:https";
import { Readable } from "node:stream";
import { internal } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";
import type { FunctionReturnType } from "convex/server";
import type { Id } from "./_generated/dataModel";
import { internalAction } from "./lib/functions";
import { demoFlag } from "./lib/demo";
import { reviewForInstagram, reviewForYouTube } from "./lib/postMedia";
import { captionFor, youtubeTitle } from "./lib/posts";
import { open, seal } from "./lib/secretBox";
import { SITE } from "./lib/site";
import { PlatformError, igRefusal, igStatusRefusal, ytRefusal, ytVerdict, youtubeLink } from "./lib/social";
import { json, refused, useAccount } from "./lib/socialUse";

type Job = NonNullable<FunctionReturnType<typeof internal.publish.claim>>;
type Media = Job["media"][number];
type Patch = { step?: string; files?: Array<{ mediaId: string; storageId: Id<"_storage"> }>; children?: string[]; container?: string; askedAt?: number; session?: string; total?: number; offset?: number; videoId?: string; checks?: number };
type End =
  | { is: "next"; patch: Patch; wait: number; keep?: boolean } // keep: nothing moved, so the tries so far still count
  | { is: "done"; url?: string; notes: string[]; look?: string } // look: up, but not as asked: said in the bell
  | { is: "failed"; text: string; unsure?: boolean };
type Run = { ctx: ActionCtx; job: Job; token: string; account: string; note: (p: Patch) => Promise<void> };

const PIECE = 16 * 1024 * 1024; // YouTube takes multiples of 256 KB
const WORK_MS = 6 * 60_000; // hand over to a new run well before Convex's ten minutes
const MB = 1024 * 1024, SEC = 1000, MIN = 60_000;
const fail = (kind: "later" | "signin" | "no", text: string, restart = false) => new PlatformError({ kind, text, ...(restart ? { restart } : {}) });
/** A run that lost its row stops quietly: another one has it. */
class Lost extends Error {}

const own = () => ({ Referer: `${SITE()}/`, Origin: SITE() }); // Bunny only answers the portal's own address

export const step = internalAction({
  args: { sendId: v.id("postSends") },
  handler: async (ctx, { sendId }): Promise<string> => {
    const job: Job | null = await ctx.runMutation(internal.publish.claim, { sendId });
    if (!job) return "nothing";
    const s = job.send, run = s.run;
    // Told to publish, or given the whole file, by an earlier run: whatever is said now, it may be up already.
    const before = !!s.askedAt || !!s.videoId || (!!s.total && s.offset === s.total);
    const record = async (end: End | { is: "later"; text: string; restart: boolean } | { is: "signin"; text: string }) => { await ctx.runMutation(internal.publish.record, { sendId, run, end }); return end.is; };
    if (demoFlag()) return await record({ is: "failed", text: "Posting is off in the demo." });
    try {
      let { token, accountId } = await useAccount(ctx as ActionCtx, s.platform);
      // The post was started for one account; if another has been connected since, that's a person's call.
      if (accountId !== s.accountId) return await record({ is: "failed", text: "Another account was connected while it was going out.", ...(before ? { unsure: true } : {}) });
      const go = async () => await (s.platform === "instagram" ? instagram : youtube)({ ctx: ctx as ActionCtx, job, token, account: accountId, note: async (patch) => { if (!(await ctx.runMutation(internal.publish.note, { sendId, run, patch }))) throw new Lost(); } });
      let end: End;
      try { end = await go(); } catch (e) {
        // An access token can stop working early. One fresh one settles whether it's that or the sign-in itself.
        if (!(e instanceof PlatformError) || e.refusal.kind !== "signin" || s.platform !== "youtube") throw e;
        ({ token, accountId } = await useAccount(ctx as ActionCtx, s.platform, { fresh: true }));
        end = await go();
      }
      return await record(end);
    } catch (e) {
      if (e instanceof Lost) return "lost";
      if (s.step === "finish" && s.videoId) { // the video is on YouTube: whatever went wrong since, it's posted
        const r = e instanceof PlatformError ? e.refusal : null, checks = (s.checks ?? 0) + 1;
        if (r?.kind === "signin") await refused(ctx as ActionCtx, s.platform, s.accountId, r.text);
        else if (checks < 30) return await record({ is: "next", patch: { checks }, wait: MIN });
        return await record({ is: "done", url: youtubeLink(s.format, s.videoId), notes: ["couldn't check it, or add its cover and playlist. Look at it in YouTube Studio"] });
      }
      if (!(e instanceof PlatformError)) { // a lost connection, or our own trouble: either way it's tried again
        console.error("publish step", s.platform, s.step, (e as Error)?.name ?? "Error");
        return await record({ is: "later", text: "The connection dropped.", restart: false });
      }
      const r = e.refusal;
      if (r.kind === "signin") { await refused(ctx as ActionCtx, s.platform, s.accountId, r.text); return await record({ is: "signin", text: r.text }); }
      if (r.kind === "no") return await record({ is: "failed", text: r.text, ...(r.unsure || before ? { unsure: true } : {}) });
      // Told to publish already: making it again could post it twice.
      if (r.restart && (s.askedAt || s.videoId)) return await record({ is: "failed", text: r.text, unsure: true });
      return await record({ is: "later", text: r.text, restart: !!r.restart });
    }
  },
});

// ---------- files ----------

const dropboxLink = async (r: Run, path: string): Promise<string> => {
  try { return await r.ctx.runAction(internal.dropbox.temporaryLink, { path }); } catch (e) {
    if (/not_found|not_file/.test(String((e as Error).message))) throw fail("no", "The file isn't in Dropbox any more. Take it off the post and add it again.");
    throw fail("later", "Dropbox isn't answering properly right now.");
  }
};

/** Copies a file from the portal's own store to one Instagram can open, passing it straight through. */
async function copy(r: Run, m: Media, from: Response, type: string): Promise<void> {
  const size = Number(from.headers.get("content-length") ?? 0);
  const to = await r.ctx.storage.generateUploadUrl();
  const answer = await new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = https.request(to, { method: "POST", headers: { "content-type": type, ...(size ? { "content-length": String(size) } : {}) } }, (res) => {
      let text = ""; res.setEncoding("utf8"); res.on("data", (x: string) => { if (text.length < 2000) text += x; }); res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
    });
    req.on("error", reject);
    Readable.fromWeb(from.body as never).on("error", (e) => { req.destroy(); reject(e); }).pipe(req);
  });
  const storageId = answer.status === 200 ? (JSON.parse(answer.text) as { storageId?: Id<"_storage"> }).storageId : undefined;
  if (!storageId) throw fail("later", "The file couldn't be copied for Instagram.");
  if (!(await r.ctx.runMutation(internal.publish.copied, { sendId: r.job.send._id, run: r.job.send.run, mediaId: m.id, storageId }))) throw new Lost();
}

const isJpg = (name: string) => /\.jpe?g$/i.test(name);
/** Does Instagram need a copy of this one? A Review cut, and a Dropbox photo it wouldn't take as it is. */
const needsCopy = (m: Media) => m.source === "review" || (m.source === "dropbox" && m.kind === "photo" && (!isJpg(m.name) || !m.size || m.size > 7.5 * MB));

async function makeCopy(r: Run, m: Media): Promise<void> {
  if (m.source === "review") {
    if (!m.version) throw fail("no", `${m.name} was deleted from Review. Take it off, or add it again.`);
    const max = (r.job.send.format === "story" ? 100 : 300) * MB;
    const links = await reviewForInstagram(m.version);
    if (!links.length) throw fail("no", "Review has no copy of this cut that Instagram can take. Export it at 1080p and send it to Review again.");
    let answered = false;
    for (const url of links) {
      const from = await fetch(url, { headers: own() });
      if (!from.ok || !from.body) { await from.body?.cancel().catch(() => {}); continue; }
      answered = true;
      if (Number(from.headers.get("content-length") ?? 0) > max) { await from.body.cancel().catch(() => {}); continue; }
      return await copy(r, m, from, "video/mp4");
    }
    throw answered ? fail("no", `Instagram takes ${r.job.send.format === "story" ? "Story videos up to 100 MB" : "videos up to 300 MB"} from apps. Export a smaller one.`) : fail("later", "The file couldn't be read from Review.");
  }
  if (!m.dropbox) throw fail("no", "That file's project has no Dropbox folder any more. Take it off and add it again.");
  const token: string = await r.ctx.runAction(internal.dropbox.freshToken, {});
  const x = await fetch("https://content.dropboxapi.com/2/files/get_thumbnail_v2", { method: "POST", headers: { authorization: `Bearer ${token}`, "Dropbox-API-Arg": JSON.stringify({ resource: { ".tag": "path", path: m.dropbox }, format: "jpeg", size: "w2048h1536", mode: "bestfit" }).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`) } });
  if (!x.ok || !x.body) throw x.status === 409 ? fail("no", "Dropbox couldn't make a JPG of this photo. Take it off and add a JPG.") : fail("later", "Dropbox isn't answering properly right now.");
  await copy(r, m, x, "image/jpeg");
}

/** An address Instagram can fetch this file from. */
async function openTo(r: Run, m: Media): Promise<string> {
  const mine = r.job.files.find((f) => f.mediaId === m.id)?.url;
  if (mine) return mine;
  if (m.source === "upload") { if (m.url) return m.url; throw fail("no", `${m.name} isn't here any more. Take it off and add it again.`); }
  if (m.dropbox) return await dropboxLink(r, m.dropbox);
  throw fail("no", "That file's project has no Dropbox folder any more. Take it off and add it again.");
}

// ---------- Instagram ----------

async function instagram(r: Run): Promise<End> {
  const { job, token } = r, s = job.send, account = encodeURIComponent(r.account);
  const ask = async (path: string, q: Record<string, string>, method: "GET" | "POST" = "GET") => {
    const x = await fetch(`https://graph.instagram.com/${path}${method === "GET" ? `?${new URLSearchParams(q)}` : ""}`, { method, headers: { authorization: `Bearer ${token}` }, ...(method === "POST" ? { body: new URLSearchParams(q) } : {}) });
    const b = await json(x);
    if (!x.ok || b?.error) throw new PlatformError(igRefusal(x.status, b));
    return b ?? {};
  };
  const idOf = (b: Record<string, unknown>) => { if (!b.id) throw fail("later", "Instagram isn't answering properly right now."); return String(b.id); };
  const caption = s.format === "story" ? "" : captionFor(job.words, "instagram");

  if (s.step === "files") {
    const m = job.media.find((x) => needsCopy(x) && !job.files.some((f) => f.mediaId === x.id));
    if (!m) return { is: "next", patch: { step: "make" }, wait: 0 };
    await makeCopy(r, m);
    return { is: "next", patch: {}, wait: 0 }; // the next file, or on
  }

  if (s.step === "make") {
    const many = s.format === "carousel";
    const one = async (m: Media) => {
      const url = await openTo(r, m), video = m.kind === "video";
      const cover: Record<string, string> = video && !many && s.format === "reel" && job.cover ? (job.cover.url ? { cover_url: job.cover.url } : { thumb_offset: String(Math.round(job.cover.at * 1000)) }) : {};
      return idOf(await ask(`${account}/media`, {
        ...(video ? { video_url: url } : { image_url: url }), ...(many ? { is_carousel_item: "true", ...(video ? { media_type: "VIDEO" } : {}) } : s.format === "story" ? { media_type: "STORIES" } : video ? { media_type: "REELS", share_to_feed: "true" } : {}),
        ...(many || !caption ? {} : { caption }), ...cover,
      }, "POST"));
    };
    if (!many) return { is: "next", patch: { step: "wait", container: await one(job.media[0]!), checks: 0 }, wait: job.media[0]!.kind === "video" ? 30 * SEC : 5 * SEC };
    const children = [...(s.children ?? [])];
    for (const m of job.media.slice(children.length)) { children.push(await one(m)); await r.note({ children }); }
    return { is: "next", patch: { step: "wait", children, checks: 0 }, wait: job.media.some((m) => m.kind === "video") ? 30 * SEC : 5 * SEC };
  }

  const stateOf = async (id: string) => { const b = await ask(encodeURIComponent(id), { fields: "status_code,status" }); return { code: String(b.status_code ?? ""), status: String(b.status ?? "") }; };
  const bad = (x: { code: string; status: string }) => {
    if (x.code === "ERROR") throw new PlatformError(igStatusRefusal(x.status));
    if (x.code === "EXPIRED") throw fail("later", "Instagram let the post go stale.", true);
  };

  if (s.step === "wait") {
    const checks = (s.checks ?? 0) + 1;
    const all = await Promise.all((s.container ? [s.container] : s.children ?? []).map(stateOf));
    for (const x of all) bad(x);
    if (all.some((x) => x.code !== "FINISHED" && x.code !== "PUBLISHED")) {
      if (checks > 60) return { is: "failed", text: "Instagram took more than an hour to read the file. It may be a kind of video it can't use: MP4 in H.264 works best." };
      return { is: "next", patch: { checks }, wait: MIN };
    }
    if (s.container) return { is: "next", patch: { step: "publish" }, wait: 0 };
    const container = idOf(await ask(`${account}/media`, { media_type: "CAROUSEL", children: (s.children ?? []).join(","), ...(caption ? { caption } : {}) }, "POST"));
    return { is: "next", patch: { container, checks: 0 }, wait: 5 * SEC };
  }

  // publish. Asked first whether it's up already: the last run may have been cut off before it heard.
  const at = await stateOf(s.container!);
  if (at.code === "PUBLISHED") return { is: "done", ...(await newest(ask, account, s.startedAt)), notes: [] };
  bad(at);
  if (at.code !== "FINISHED") throw fail("later", "Instagram isn't answering properly right now."); // no clear answer is never a go
  if (s.askedAt && Date.now() - s.askedAt < 3 * MIN) return { is: "next", patch: {}, wait: 3 * MIN, keep: true }; // it may still be going up
  await r.note({ askedAt: Date.now() });
  s.askedAt = Date.now();
  const media = idOf(await ask(`${account}/media_publish`, { creation_id: s.container! }, "POST"));
  const link = await ask(encodeURIComponent(media), { fields: "permalink" }).catch(() => ({} as Record<string, unknown>));
  return { is: "done", ...(typeof link.permalink === "string" ? { url: link.permalink } : {}), notes: [] };
}
/** The link to a post that went up without telling us its number: the only one on the account since this began. */
async function newest(ask: (path: string, q: Record<string, string>) => Promise<Record<string, unknown>>, account: string, since: number): Promise<{ url?: string }> {
  const b = await ask(`${account}/media`, { fields: "permalink,timestamp", limit: "5" }).catch(() => ({} as Record<string, unknown>));
  const mine = ((b.data ?? []) as { permalink?: string; timestamp?: string }[]).filter((x) => x.permalink && Date.parse(x.timestamp ?? "") >= since);
  return mine.length === 1 ? { url: mine[0]!.permalink } : {};
}

// ---------- YouTube ----------

const sessionOf = (id: Id<"postSends">) => `${id}:upload`;
async function source(r: Run): Promise<{ url: string; headers: Record<string, string> }> {
  const m = r.job.media[0]!;
  if (m.source === "upload") { if (m.url) return { url: m.url, headers: {} }; throw fail("no", `${m.name} isn't here any more. Take it off and add it again.`); }
  if (m.source === "dropbox") { if (m.dropbox) return { url: await dropboxLink(r, m.dropbox), headers: {} }; throw fail("no", "That file's project has no Dropbox folder any more. Take it off and add it again."); }
  const from = m.version ? await reviewForYouTube(m.version) : null;
  if (!from) throw fail("no", `${m.name} isn't ready in Review. Take it off, or add it again.`);
  return "dropbox" in from ? { url: await dropboxLink(r, from.dropbox), headers: {} } : { url: from.url, headers: own() };
}
const sizeOf = (x: Response) => Number(/\/(\d+)$/.exec(x.headers.get("content-range") ?? "")?.[1] ?? 0);

async function youtube(r: Run): Promise<End> {
  const { job, token } = r, s = job.send, auth = { authorization: `Bearer ${token}` }, w = job.words;
  const type = "video/*";

  if (s.step === "start") {
    const from = await source(r);
    const x = await fetch(from.url, { headers: { ...from.headers, Range: "bytes=0-0" } });
    await x.body?.cancel().catch(() => {});
    const total = sizeOf(x);
    if (x.status !== 206 || !total) throw fail("later", "The video file couldn't be read.");
    const title = youtubeTitle(w), body = { snippet: { title, description: captionFor(w, "youtube"), categoryId: "22" }, status: { privacyStatus: w.youtube?.visibility ?? "public", selfDeclaredMadeForKids: !!w.youtube?.kids } };
    const u = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", { method: "POST", headers: { ...auth, "content-type": "application/json; charset=UTF-8", "X-Upload-Content-Length": String(total), "X-Upload-Content-Type": type }, body: JSON.stringify(body) });
    const to = u.headers.get("location");
    if (!u.ok || !to) throw new PlatformError(ytRefusal(u.status, await json(u)));
    if (new URL(to).protocol !== "https:" || !new URL(to).hostname.endsWith(".googleapis.com")) throw fail("later", "YouTube isn't answering properly right now.");
    return { is: "next", patch: { step: "upload", session: await seal(to, sessionOf(s._id), "social"), total, offset: 0 }, wait: 0 };
  }

  if (s.step === "upload") {
    const to = await open(s.session ?? "", sessionOf(s._id), "social"), total = s.total!;
    if (!to) throw fail("later", "The upload has to start again.", true);
    const until = Date.now() + WORK_MS;
    /** What YouTube has: the finished video, or how many bytes. */
    const heard = async (x: Response, sent: boolean): Promise<{ id: string } | { offset: number }> => {
      if (x.status === 200 || x.status === 201) { const id = (await json(x))?.id; if (id) return { id: String(id) }; throw new PlatformError({ kind: "no", text: "YouTube took the file but didn't say where it is.", unsure: true }); }
      if (x.status === 308) { const m = /bytes=0-(\d+)/.exec(x.headers.get("range") ?? ""); return { offset: m ? Number(m[1]) + 1 : 0 }; }
      const b = await json(x);
      // Its address stopped working. With every byte sent, the video may be there all the same.
      if (x.status === 404 || x.status === 410) throw sent ? new PlatformError({ kind: "no", text: "YouTube stopped answering at the end of the upload.", unsure: true }) : fail("later", "The upload has to start again.", true);
      const r = ytRefusal(x.status, b);
      throw new PlatformError(sent && r.kind === "no" ? { ...r, unsure: true } : r);
    };
    // Always asked first where it had got to: the last run may have sent more than was written down.
    let at = await heard(await fetch(to, { method: "PUT", headers: { ...auth, "Content-Range": `bytes */${total}` } }), (s.offset ?? 0) >= total);
    const from = "id" in at ? null : await source(r);
    while (!("id" in at)) {
      const a: number = at.offset;
      if (a >= total) throw fail("later", "YouTube isn't answering properly right now."); // it has it all: asked again shortly
      if (Date.now() > until) return { is: "next", patch: { offset: a }, wait: 0 };
      const b = Math.min(a + PIECE, total) - 1;
      const x = await fetch(from!.url, { headers: { ...from!.headers, Range: `bytes=${a}-${b}` } });
      if (x.status !== 206) { await x.body?.cancel().catch(() => {}); throw fail("later", "The video file couldn't be read."); }
      if (sizeOf(x) !== total) { await x.body?.cancel().catch(() => {}); throw fail("no", "The video file was changed while it was going up. Look at it, then try again."); }
      const piece = new Uint8Array(await x.arrayBuffer());
      if (piece.length !== b - a + 1) throw fail("later", "The video file couldn't be read.");
      if (b + 1 === total) await r.note({ offset: total }); // the last of it: from here the video may exist
      at = await heard(await fetch(to, { method: "PUT", headers: { ...auth, "content-type": type, "Content-Range": `bytes ${a}-${b}/${total}` }, body: piece }), b + 1 === total);
      if ("offset" in at) { if (at.offset <= a) throw fail("later", "YouTube isn't answering properly right now."); await r.note({ offset: at.offset }); }
    }
    return { is: "next", patch: { step: "finish", videoId: at.id, offset: total, checks: 0 }, wait: 20 * SEC };
  }

  // finish: it's there. YouTube reads the file now, and may still turn it down.
  const id = s.videoId!, checks = (s.checks ?? 0) + 1;
  const x = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=status&id=${encodeURIComponent(id)}`, { headers: auth });
  const b = await json(x);
  if (!x.ok) throw new PlatformError(ytRefusal(x.status, b));
  const st = (b as { items?: { status?: { uploadStatus?: string; failureReason?: string; rejectionReason?: string; privacyStatus?: string } }[] } | null)?.items?.[0]?.status;
  const no = ytVerdict(st);
  if (no) return { is: "failed", text: no };
  if (st?.uploadStatus !== "processed" && checks < 30) return { is: "next", patch: { checks }, wait: checks < 5 ? 20 * SEC : MIN };
  const notes = [...(await cover(r, id, auth)), ...(await playlist(id, w.youtube?.playlist, auth))];
  if (st?.privacyStatus && st.privacyStatus !== (w.youtube?.visibility ?? "public")) notes.push(`noticed YouTube made it ${st.privacyStatus}. Change that in YouTube Studio`);
  return { is: "done", url: youtubeLink(s.format, id), notes, ...(st?.privacyStatus && st.privacyStatus !== (w.youtube?.visibility ?? "public") ? { look: `YouTube made it ${st.privacyStatus}` } : {}) };
}

/** The cover and the playlist come after the video is up, so trouble with one is said, and never undoes the post. */
async function cover(r: Run, id: string, auth: Record<string, string>): Promise<string[]> {
  if (!r.job.cover?.url) return [];
  try {
    const p = await fetch(r.job.cover.url), pic = new Uint8Array(await p.arrayBuffer());
    if (!p.ok) return ["couldn't add the cover. Add it in YouTube Studio"];
    const x = await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?uploadType=media&videoId=${encodeURIComponent(id)}`, { method: "POST", headers: { ...auth, "content-type": p.headers.get("content-type") ?? "image/jpeg" }, body: pic });
    if (x.ok) { await x.body?.cancel().catch(() => {}); return []; }
    return [x.status === 403 ? "couldn't add the cover: YouTube allows covers once the channel's phone number is verified" : "couldn't add the cover. Add it in YouTube Studio"];
  } catch { return ["couldn't add the cover. Add it in YouTube Studio"]; }
}
async function playlist(id: string, name: string | undefined, auth: Record<string, string>): Promise<string[]> {
  if (!name) return [];
  const no = [`couldn't put it in the playlist "${name}". Add it in YouTube Studio`];
  try {
    let page = "", list: string | undefined;
    for (let i = 0; i < 10 && !list; i++) {
      const x = await fetch(`https://www.googleapis.com/youtube/v3/playlists?part=snippet&mine=true&maxResults=50${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`, { headers: auth });
      const b = (await json(x)) as { items?: { id: string; snippet?: { title?: string } }[]; nextPageToken?: string } | null;
      if (!x.ok) return no;
      list = b?.items?.find((p) => p.snippet?.title?.trim().toLowerCase() === name.trim().toLowerCase())?.id;
      page = b?.nextPageToken ?? "";
      if (!page) break;
    }
    if (!list) return [`found no playlist called "${name}" on the channel`];
    const x = await fetch("https://www.googleapis.com/youtube/v3/playlistItems?part=snippet", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ snippet: { playlistId: list, resourceId: { kind: "youtube#video", videoId: id } } }) });
    await x.body?.cancel().catch(() => {});
    return x.ok ? [] : no;
  } catch { return no; }
}
