// Marketing › posting (MK4, Dec 22; plan "WP - Marketing Planner and Calendar"). T4.1 a scheduled post goes out on time to
// Instagram and YouTube with its links, and its TikTok version arrives as a reminder. T4.2 an outage is tried again, then
// Failed, and said once. T4.3 a sign-in that stopped working shows and turns posts into reminders. T4.4 what a platform
// won't take from an app becomes a reminder. T4.5 a big video goes up in pieces and carries on where it was. T4.6 wrong
// keys say what to fix. Then: never twice, never when it isn't approved, never the other business's.
// The platforms here are stand-ins that answer as their developer pages say (Dec 22, 2026).
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { world } from "./payHarness";
import { PERMS, type Perm } from "../convex/lib/perms";
import { open, seal } from "../convex/lib/secretBox";
import { cantPost, igRefusal, igStatusRefusal, keysProblem, ytRefusal, ytVerdict } from "../convex/lib/social";
import { readSigned } from "../convex/social";
import { reviewForInstagram } from "../convex/lib/postMedia";
import { OMIT_TABLES } from "../convex/yourData";

const api = anyApi, internal = anyApi;
type W = Awaited<ReturnType<typeof world>>;
const KEYS = { instagram: { appId: "123456789012345", secret: "0123456789abcdef0123456789abcdef" }, youtube: { appId: "1234567890-abc.apps.googleusercontent.com", secret: "GOCSPX-abcdefghijklmnop" } };

// The copy made for Instagram goes to Convex's own upload address through node:https.
let test$: W["t"] | null = null;
const copied: Array<{ bytes: number; type: string }> = [];
vi.mock("node:https", () => ({ default: { request: (_url: string, opts: { headers: Record<string, string> }, cb: (r: unknown) => void) => {
  let bytes = 0; const h: Record<string, (x?: unknown) => void> = {};
  const req = {
    on: () => req, once: () => req, emit: () => true, removeListener: () => req, destroy: () => req,
    write: (b: Uint8Array) => { bytes += b.length; return true; },
    end: () => { void (async () => {
      copied.push({ bytes, type: opts.headers["content-type"]! });
      const id = await test$!.run(async (ctx) => ctx.storage.store(new Blob(["copy"])));
      cb({ statusCode: 200, setEncoding() {}, on: (k: string, f: (x?: unknown) => void) => { h[k] = f; if (k === "end") { h.data?.(JSON.stringify({ storageId: id })); f(); } } });
    })(); },
  };
  return req;
} } }));
vi.mock("node:stream", () => ({ Readable: { fromWeb: (body: ReadableStream<Uint8Array>) => ({ on() { return this; }, pipe(req: { write: (b: Uint8Array) => void; end: () => void }) { void (async () => { const r = body.getReader(); for (;;) { const { done, value } = await r.read(); if (done) break; req.write(value); } req.end(); })(); } }) } }));

/** Instagram, YouTube, Google, Dropbox's link and Bunny, with what they were told. `trip` lets a test answer first. */
function platforms(o: { size?: number; trip?: (url: string, init: RequestInit, n: number) => Response | Error | undefined; processed?: () => Record<string, unknown> } = {}) {
  const said: Array<{ at: number; method: string; url: string; body: string; auth: string | null; range: string | null }> = [];
  const size = o.size ?? 1000, ok = (x: unknown, init?: ResponseInit) => new Response(JSON.stringify(x), init);
  const ig = { containers: new Map<string, string>(), posted: 0 }, yt = { got: 0, videos: 0 };
  const count = new Map<string, number>();
  vi.stubGlobal("fetch", vi.fn(async (u: string | URL, init: RequestInit = {}) => {
    const url = String(u), h = new Headers(init.headers), method = init.method ?? "GET";
    const body = init.body instanceof Uint8Array ? `[${init.body.length} bytes]` : String(init.body ?? "");
    said.push({ at: Date.now(), method, url, body: url.includes("api.resend.com") ? body : decodeURIComponent(body.replace(/\+/g, " ")), auth: h.get("authorization"), range: h.get("content-range") ?? h.get("range") });
    const key = `${method} ${url.split("?")[0]}`; count.set(key, (count.get(key) ?? 0) + 1);
    const t = o.trip?.(url, init, count.get(key)!);
    if (t instanceof Error) throw t;
    if (t) return t;
    const p = new URL(url);
    if (p.host === "api.resend.com") return ok({ id: "re" });
    if (p.host === "graph.instagram.com") {
      if (p.pathname === "/IG1/media" && method === "POST") { const id = `c${ig.containers.size + 1}`; ig.containers.set(id, "FINISHED"); return ok({ id }); }
      if (p.pathname === "/IG1/media") return ok({ data: ig.posted ? [{ permalink: "https://www.instagram.com/reel/found/", timestamp: new Date().toISOString() }] : [] });
      if (p.pathname === "/IG1/media_publish") { ig.posted++; ig.containers.set(new URLSearchParams(String(init.body)).get("creation_id")!, "PUBLISHED"); return ok({ id: "m1" }); }
      if (p.pathname === "/m1") return ok({ permalink: "https://www.instagram.com/reel/abc/" });
      if (ig.containers.has(p.pathname.slice(1))) return ok({ status_code: ig.containers.get(p.pathname.slice(1)) });
      if (p.pathname === "/access_token") return ok({ access_token: "ig-long", expires_in: 60 * 86400 });
      if (p.pathname === "/refresh_access_token") return ok({ access_token: "ig-new", expires_in: 60 * 86400 });
      if (p.pathname === "/me") return ok({ id: "scoped1", user_id: "IG1", username: "harborfilms", account_type: "BUSINESS" });
    }
    if (p.host === "api.instagram.com") return ok({ data: [{ access_token: "ig-short", user_id: "scoped1", permissions: "instagram_business_basic,instagram_business_content_publish" }] });
    if (p.host === "oauth2.googleapis.com") {
      const f = new URLSearchParams(String(init.body));
      if (p.pathname === "/revoke") return ok({});
      if (f.get("code") === "wp-check") return ok({ error: f.get("client_secret") === KEYS.youtube.secret ? "invalid_grant" : "invalid_client", error_description: "Unauthorized" }, { status: 401 });
      return ok({ access_token: `yt-${f.get("grant_type")}`, expires_in: 3600, scope: "https://www.googleapis.com/auth/youtube", ...(f.get("code") ? { refresh_token: "yt-refresh" } : {}) });
    }
    if (p.host === "www.googleapis.com") {
      if (p.pathname === "/youtube/v3/channels") return ok({ items: [{ id: "UC1", snippet: { title: "Harbor Films" } }] });
      if (p.pathname === "/upload/youtube/v3/videos" && method === "POST") return new Response("", { headers: { location: "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=SECRET" } });
      if (p.pathname === "/upload/youtube/v3/videos") {
        const total = Number(/\/(\d+)$/.exec(h.get("content-range")!)![1]), part = /bytes (\d+)-(\d+)/.exec(h.get("content-range")!);
        if (part) { if (Number(part[1]) !== yt.got) return ok({}, { status: 400 }); yt.got = Number(part[2]) + 1; }
        if (yt.got === total) { yt.videos = Math.max(1, yt.videos); return ok({ id: "vid1" }, { status: 201 }); }
        return new Response(null, { status: 308, headers: yt.got ? { range: `bytes=0-${yt.got - 1}` } : {} });
      }
      if (p.pathname === "/youtube/v3/videos") return ok({ items: [{ status: o.processed?.() ?? { uploadStatus: "processed", privacyStatus: "public" } }] });
      if (p.pathname === "/youtube/v3/playlists") return ok({ items: [{ id: "PL1", snippet: { title: "Client work" } }] });
      if (p.pathname === "/youtube/v3/playlistItems" || p.pathname === "/upload/youtube/v3/thumbnails/set") return ok({});
    }
    if (p.host.endsWith(".b-cdn.net")) {
      if (h.get("referer") === null) return new Response("", { status: 403 });
      const r = /bytes=(\d+)-(\d+)/.exec(h.get("range") ?? "");
      if (!r) return new Response(new Uint8Array(size), { headers: { "content-length": String(size) } });
      const n = Number(r[2]) - Number(r[1]) + 1;
      return new Response(new Uint8Array(n), { status: 206, headers: { "content-range": `bytes ${r[1]}-${r[2]}/${size}` } });
    }
    return ok({ error: { code: 999, message: `unexpected ${url}` } }, { status: 400 });
  }));
  return { said, ig, yt, to: (x: string) => said.filter((s) => s.url.includes(x)) };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"], now: new Date("2027-01-05T15:00:00Z") });
  process.env.JWT_PRIVATE_KEY = "a-long-enough-test-key-for-sealing-boxes"; process.env.CONVEX_SITE_URL = "https://backend.example"; copied.length = 0;
});
process.env.RESEND_API_KEY = "re_test"; // emails go to the stand-in above
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
const MIN = 60_000;
/** The minute-by-minute job for this long, with everything it starts. */
async function pass(w: W, minutes: number) {
  for (let i = 0; i < minutes; i++) { await vi.advanceTimersByTimeAsync(MIN); await w.t.action(internal.publish.runDue, {}); await settle(w); }
}
/** Waits until nothing that's due is left to run, by the real clock: sealing a sign-in and loading a file for the first
 *  time take real time, so a fixed number of turns isn't enough on a busy computer (these failed that way in full runs).
 *  A job started while the faked clock is ticking waits 1 ms of it, so the clock moves that much when one hasn't begun. */
async function settle(w: W) {
  let step = 0;
  for (const from = performance.now(); performance.now() - from < 20_000;) {
    await vi.advanceTimersByTimeAsync(step); await w.t.finishInProgressScheduledFunctions();
    const due = await w.t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((f) => f.scheduledTime <= Date.now()).map((f) => f.state.kind));
    if (!due.some((k) => k === "pending" || k === "inProgress")) return;
    step = due.includes("pending") ? 1 : 0;
    await new Promise((ok) => setImmediate(ok)); // a real turn: setImmediate isn't one of the faked clocks
  }
  throw new Error("Something that was due never finished.");
}
async function connect(w: W, who = w.heston, biz = w.A) {
  for (const p of ["instagram", "youtube"] as const) {
    expect(await who.action(api.social.saveKeys, { platform: p, ...KEYS[p] })).toEqual({ ok: true });
    const state = new URL(await who.action(api.social.authUrl, { platform: p })).searchParams.get("state")!;
    await who.action(api.social.finish, { platform: p, code: "code#_", state });
  }
  void biz;
}
/** An approved post for tomorrow at 9:00, Central, with one 1080p cut from Review. */
async function post(w: W, places: [string, string][], o: { seconds?: number; schedule?: boolean; words?: object } = {}) {
  const versionId = await w.t.run(async (ctx) => {
    const videoId = await ctx.db.insert("videos", { businessId: w.A, projectId: w.p, title: "Teaser", createdAt: 0, updatedAt: 0 });
    return await ctx.db.insert("versions", { businessId: w.A, videoId, number: 1, status: "ready", bunnyGuid: "g1", mp4Heights: [360, 720, 1080], width: 1920, height: 1080, fileName: "a.mov", startTimecode: "01:00:00:00", lengthSeconds: o.seconds ?? 20, createdAt: 0 } as never);
  });
  const id = await w.heston.mutation(api.posts.create, { title: "Northline teaser" }) as Id<"posts">;
  await w.heston.mutation(api.posts.addMedia, { postId: id, items: [{ from: "review", versionId }] });
  for (const [platform, format] of places) await w.heston.mutation(api.posts.update, { postId: id, where: { platform, format } });
  await w.heston.mutation(api.posts.saveWords, { postId: id, rev: 1, caption: "Out Friday.", youtube: { kids: false, title: "Northline" }, ...o.words });
  await w.heston.mutation(api.posts.update, { postId: id, day: "2027-01-05", time: "09:30" }); // 15:30 UTC: 30 minutes from now
  const stamp = (await w.heston.query(api.posts.get, { postId: id })).stamp;
  await w.heston.mutation(api.posts.setStatus, { postId: id, status: "approved", seen: stamp });
  if (o.schedule !== false) await w.heston.mutation(api.posts.setStatus, { postId: id, status: "scheduled", seen: stamp });
  return id;
}
const get = async (w: W, id: string) => await w.heston.query(api.posts.get, { postId: id });
const bells = (w: W) => w.t.run(async (ctx) => (await ctx.db.query("bellItems").collect()).filter((b) => b.kind === "posts").map((b) => b.title));
const start = async () => { const w = await world(); test$ = w.t; return w; };

describe("Marketing: posting on time (MK4)", () => {
  test("MT4: a paused business posts nothing; turned back on long after, its post is left for a person", async () => {
    const w = await start(), f = platforms();
    await connect(w);
    const id = await post(w, [["instagram", "reel"]]);
    const p = await w.t.run((ctx) => ctx.db.insert("businessPauses", { businessId: w.A, at: 1, by: "a@b.example", reason: "Not paid" }));
    await pass(w, 35);
    expect(f.to("/IG1/media")).toEqual([]);
    await vi.advanceTimersByTimeAsync(5 * 3_600_000);
    await w.t.run((ctx) => ctx.db.patch(p, { endedAt: 2 }));
    await pass(w, 2);
    expect(f.to("/IG1/media")).toEqual([]);
    expect((await get(w, id)).sends).toMatchObject([{ platform: "instagram", state: expect.stringMatching(/reminder|failed/) }]);
  });
  test("T4.1 goes out on time to Instagram and YouTube with links; TikTok comes as a reminder", async () => {
    const w = await start(), f = platforms({ processed: () => ({ uploadStatus: "processed", privacyStatus: "unlisted" }) });
    await connect(w);
    const id = await post(w, [["instagram", "reel"], ["youtube", "short"], ["tiktok", "video"]], { words: { youtube: { kids: false, title: "Northline", visibility: "unlisted", playlist: "client WORK" } } });
    expect((await get(w, id)).how).toEqual([{ platform: "instagram", why: null }, { platform: "youtube", why: null }, { platform: "tiktok", why: "TikTok doesn't let apps post for you." }]);
    await pass(w, 29);
    expect(f.to("/IG1/media")).toEqual([]); // not a minute early
    expect((await get(w, id)).sends).toEqual([]);
    await pass(w, 4);
    const p = await get(w, id);
    expect([...p.results].sort((a: any, b: any) => (a.platform < b.platform ? -1 : 1))).toMatchObject([{ platform: "instagram", by: "WP", auto: true, url: "https://www.instagram.com/reel/abc/" }, { platform: "youtube", by: "WP", auto: true, url: "https://www.youtube.com/shorts/vid1" }]);
    expect(p.sends).toMatchObject([{ platform: "tiktok", state: "reminder" }]);
    expect(p.status).toBe("scheduled");
    // Instagram was given a copy it can open, never Review's own file; the copy is gone now.
    const made = f.said.find((s) => s.url === "https://graph.instagram.com/IG1/media" && s.method === "POST")!;
    expect(made.at).toBeGreaterThanOrEqual(Date.parse("2027-01-05T15:30:00Z"));
    expect(made.at).toBeLessThan(Date.parse("2027-01-05T15:32:00Z"));
    expect(made.body).toContain("media_type=REELS"); expect(made.body).toContain("caption=Out Friday."); expect(made.body).not.toContain("b-cdn");
    expect(copied).toEqual([{ bytes: 1000, type: "video/mp4" }]);
    expect(await w.t.run(async (ctx) => [(await ctx.db.query("postSends").collect()).length, (await ctx.db.query("fileOwners").collect()).filter((x) => x.purpose === "post-copy").length])).toEqual([0, 0]);
    const y = f.said.find((s) => s.url.includes("uploadType=resumable") && s.method === "POST")!;
    expect(JSON.parse(y.body)).toMatchObject({ snippet: { title: "Northline", description: "Out Friday." }, status: { privacyStatus: "unlisted", selfDeclaredMadeForKids: false } });
    expect(f.to("playlistItems")[0]!.body).toContain("PL1");
    expect(f.ig.posted).toBe(1);
    expect(await bells(w)).toEqual(["Time to post on TikTok: Northline teaser"]);
    // The person posts it on TikTok: everywhere is done.
    await w.heston.mutation(api.posts.markPosted, { postId: id, places: [{ platform: "tiktok", url: "https://www.tiktok.com/@h/video/1" }] });
    expect(await get(w, id)).toMatchObject({ status: "posted", sends: [] });
    // Marked by mistake: only that mark comes off, and TikTok waits again. What WP posted is up.
    await w.heston.mutation(api.posts.unmarkPosted, { postId: id });
    expect(await get(w, id)).toMatchObject({ status: "scheduled", sends: [{ platform: "tiktok", state: "reminder" }] });
    await expect(w.heston.mutation(api.posts.unmarkPosted, { postId: id })).rejects.toThrow(/posted it itself/);
    // The owner's email about it, once, with a way to it.
    const mail = f.to("api.resend.com").filter((s) => /TikTok/.test(s.body));
    expect(mail).toHaveLength(1);
    expect(mail[0]!.body).toContain(`/marketing/planner/${id}`);
    // Nobody's sign-in is anywhere a page can read it.
    expect(JSON.stringify([await w.heston.query(api.social.accounts, {}), await get(w, id)])).not.toMatch(/v1\.|yt-|ig-|GOCSPX|0123456789abcdef/);
  });

  test("a carousel is made of its parts, and a Story has no caption", async () => {
    const w = await start(), f = platforms();
    await connect(w);
    const one = await post(w, [["instagram", "story"]]);
    await pass(w, 32);
    expect((await get(w, one)).status).toBe("posted");
    const story = f.said.find((s) => s.url.endsWith("/IG1/media") && s.method === "POST")!.body;
    expect(story).toContain("media_type=STORIES"); expect(story).not.toContain("caption");
    const id = await w.heston.mutation(api.posts.create, { title: "Stills" });
    const files = await w.t.run(async (ctx) => { const out = []; for (const n of ["a.jpg", "b.jpg"]) { const s = await ctx.storage.store(new Blob([n])); out.push({ id: n, source: "upload" as const, kind: "photo" as const, name: n, storageId: s, size: 5 }); } await ctx.db.patch(id, { media: out, places: [{ platform: "instagram", format: "carousel" }] }); return out; });
    expect(files).toHaveLength(2);
    await w.heston.mutation(api.posts.saveWords, { postId: id, rev: 1, caption: "Two" });
    await w.heston.mutation(api.posts.update, { postId: id, day: "2027-01-05", time: "10:00" });
    const seen = (await get(w, id)).stamp;
    await w.heston.mutation(api.posts.setStatus, { postId: id, status: "approved", seen }); await w.heston.mutation(api.posts.setStatus, { postId: id, status: "scheduled", seen });
    await pass(w, 32);
    expect((await get(w, id)).status).toBe("posted");
    const made = f.said.filter((s) => s.url.endsWith("/IG1/media") && s.method === "POST").slice(1).map((s) => s.body);
    expect(made).toHaveLength(3);
    expect(made[0]).toContain("is_carousel_item=true"); expect(made[0]).not.toContain("caption");
    expect(made[2]).toContain("media_type=CAROUSEL"); expect(made[2]).toContain("children=c2,c3"); expect(made[2]).toContain("caption=Two");
  });

  test("T4.2 an outage is tried four more times, then it's Failed and said once; Try again sends it", async () => {
    const w = await start();
    let down = true;
    const f = platforms({ trip: (u, i) => (down && u.endsWith("/IG1/media") && i.method === "POST" ? new Response("{}", { status: 503 }) : undefined) });
    await connect(w);
    const id = await post(w, [["instagram", "reel"], ["youtube", "video"]]);
    await pass(w, 33);
    let p = await get(w, id);
    expect(p.sends).toMatchObject([{ platform: "instagram", state: "sending" }]);
    expect(p.results).toMatchObject([{ platform: "youtube", url: "https://www.youtube.com/watch?v=vid1" }]);
    // Nothing about it can change while it's going up.
    for (const f of [() => w.heston.mutation(api.posts.saveWords, { postId: id, rev: 2, caption: "New" }), () => w.heston.mutation(api.posts.remove, { postId: id }), () => w.heston.mutation(api.posts.setStatus, { postId: id, status: "drafting" })]) await expect(f()).rejects.toThrow(/posting it right now/);
    await pass(w, 60);
    p = await get(w, id);
    expect(p.sends).toMatchObject([{ platform: "instagram", state: "failed", text: expect.stringMatching(/tried 5 times/) }]);
    expect(p.sends[0].unsure).toBeUndefined();
    expect(f.said.filter((s) => s.url.endsWith("/IG1/media") && s.method === "POST").length).toBe(5);
    expect(await bells(w)).toEqual(["Instagram didn't take Northline teaser"]);
    await pass(w, 120);
    expect(f.said.filter((s) => s.url.endsWith("/IG1/media") && s.method === "POST").length).toBe(5); // it stays failed
    down = false;
    expect(await w.heston.mutation(api.publish.tryAgain, { postId: id, platform: "instagram" })).toEqual({ sending: true, why: null });
    expect(await w.heston.mutation(api.publish.tryAgain, { postId: id, platform: "instagram" })).toEqual({ sending: true, why: null }); // pressed twice
    await pass(w, 3);
    expect(await get(w, id)).toMatchObject({ status: "posted", sends: [] });
    expect([f.ig.posted, f.yt.videos]).toEqual([1, 1]);
    expect(await bells(w)).toHaveLength(1);
  });

  test("T4.3 a sign-in that was ended shows as Needs attention, and its posts become reminders", async () => {
    const w = await start();
    let ended = false;
    platforms({ trip: (u) => (ended && u.includes("graph.instagram.com") ? new Response(JSON.stringify({ error: { code: 190, message: "secret words" } }), { status: 400 }) : undefined) });
    await connect(w);
    const a = await post(w, [["instagram", "reel"]]);
    ended = true;
    await pass(w, 32);
    expect((await get(w, a)).sends).toMatchObject([{ state: "reminder", text: "Instagram isn't letting WP in any more." }]);
    const acct = (await w.heston.query(api.social.accounts, {}))[0];
    expect(acct).toMatchObject({ connected: true, name: "@harborfilms", trouble: { text: "Instagram isn't letting WP in any more." } });
    expect((await bells(w)).sort()).toEqual(["Sign in to Instagram again", "Time to post on Instagram: Northline teaser"]);
    expect(await w.heston.mutation(api.publish.tryAgain, { postId: a, platform: "instagram" })).toMatchObject({ sending: false, why: "The Instagram sign-in stopped working." });
    // The next one doesn't even ask.
    const b = await post(w, [["instagram", "reel"]], { schedule: false });
    await w.heston.mutation(api.posts.schedule, { postId: b, day: "2027-01-05", time: "10:00" });
    await pass(w, 32);
    expect((await get(w, b)).sends).toMatchObject([{ state: "reminder", text: "The Instagram sign-in stopped working." }]);
    // The Dashboard names each one; the other business's owner sees none of it.
    const needs = async (who: typeof w.heston) => (await who.query(api.home.needs, {})).filter((n: { kind: string }) => n.kind === "post" || n.kind === "social");
    expect((await needs(w.heston)).map((n: any) => [n.kind, n.what ?? n.platform, n.on ?? n.name]).sort()).toEqual([["post", "remind", "Instagram"], ["post", "remind", "Instagram"], ["social", "instagram", "Instagram"]]);
    expect(await needs(w.boss)).toEqual([]);
    // Signed in again: the same post goes out.
    ended = false;
    const state = new URL(await w.heston.action(api.social.authUrl, { platform: "instagram" })).searchParams.get("state")!;
    await w.heston.action(api.social.finish, { platform: "instagram", code: "c", state });
    expect(await w.heston.mutation(api.publish.tryAgain, { postId: a, platform: "instagram" })).toMatchObject({ sending: true });
    await pass(w, 3);
    expect((await get(w, a)).status).toBe("posted");
  });

  test("the daily check finds an ended sign-in before a post needs it, and renews the rest", async () => {
    const w = await start();
    const f = platforms({ trip: (u, i) => (u.includes("oauth2.googleapis.com/token") && String(i.body).includes("grant_type=refresh_token") ? new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }) : undefined) });
    await connect(w);
    await vi.advanceTimersByTimeAsync(8 * 86_400_000);
    await w.t.action(internal.social.keepUp, {});
    const [ig, yt] = await w.heston.query(api.social.accounts, {});
    expect(ig.trouble).toBeNull(); expect(yt.trouble.text).toMatch(/Google ended the sign-in/);
    expect(f.to("refresh_access_token")).toHaveLength(1);
    const row = await w.t.run(async (ctx) => (await ctx.db.query("socialAccounts").collect()).find((r) => r.platform === "instagram")!);
    expect(await open(row.accessToken!, `${row._id}:access`, "social")).toBe("ig-new");
    // A box opens only on its own row, for its own thing, and never as another kind of secret.
    expect([await open(row.accessToken!, `${row._id}:secret`, "social"), await open(row.accessToken!, `${row._id}:access`), await open(await seal("x", "r"), "r", "social")]).toEqual([null, null, null]);
  });

  test("T4.4 what a platform won't take from an app becomes a reminder, and so does one without an account or an hour late", async () => {
    const w = await start(), f = platforms();
    await connect(w);
    const long = await post(w, [["instagram", "story"]], { seconds: 90 });
    await pass(w, 32);
    expect((await get(w, long)).sends).toMatchObject([{ state: "reminder", text: "Instagram takes Story videos up to 60 seconds from apps." }]);
    const late = await post(w, [["instagram", "reel"]], { schedule: false });
    await w.heston.mutation(api.posts.schedule, { postId: late, day: "2027-01-05", time: "10:00" });
    await vi.advanceTimersByTimeAsync(3 * 3_600_000); // nothing ran for hours
    await pass(w, 1);
    expect((await get(w, late)).sends).toMatchObject([{ state: "reminder", text: expect.stringMatching(/already passed/) }]);
    await w.heston.action(api.social.disconnect, { platform: "instagram" });
    expect(await w.heston.mutation(api.publish.tryAgain, { postId: late, platform: "instagram" })).toMatchObject({ sending: false, why: "Instagram isn't connected." });
    expect(f.to("/IG1/media")).toEqual([]);
    expect(cantPost({ platform: "instagram", format: "feed" }, [{ kind: "photo", name: "a.png", source: "upload" }])).toMatch(/only JPG/);
    expect(cantPost({ platform: "instagram", format: "reel" }, [{ kind: "video", name: "a.mp4", source: "dropbox", seconds: 1000 }])).toMatch(/15 minutes/);
    expect(cantPost({ platform: "youtube", format: "video" }, [{ kind: "video", name: "a.mov", source: "dropbox", size: 9e10 }])).toBeNull();
  });

  test("T4.5 a big video goes up in pieces, carries on after a break, and is never sent twice", async () => {
    const w = await start();
    const size = 50 * 1024 * 1024 + 7;
    let broke = 0;
    const f = platforms({ size, trip: (u, i) => (u.includes("upload_id=SECRET") && new Headers(i.headers).get("content-range")?.startsWith("bytes 33554432-") && !broke++ ? new TypeError("fetch failed") : undefined) });
    await connect(w);
    const id = await post(w, [["youtube", "video"]]);
    await pass(w, 34);
    expect(await get(w, id)).toMatchObject({ status: "posted", results: [{ url: "https://www.youtube.com/watch?v=vid1" }] });
    const pieces = f.said.filter((s) => s.url.includes("upload_id=SECRET") && s.body);
    expect(pieces.map((s) => s.range!.split("/")[0])).toEqual(["bytes 0-16777215", "bytes 16777216-33554431", "bytes 33554432-50331647", "bytes 33554432-50331647", "bytes 50331648-52428806"]);
    expect(f.said.filter((s) => s.url.includes("uploadType=resumable")).length).toBe(1);
    expect(f.said.every((s) => !s.url.includes("yt-") && !s.url.includes("GOCSPX"))).toBe(true);
  }, 60_000);

  test("T4.6 wrong or missing keys say what to fix", async () => {
    const w = await start();
    platforms({ trip: (u) => (u.includes("api.instagram.com") ? new Response(JSON.stringify({ error_type: "OAuthException", code: 400, error_message: "Error validating client secret." }), { status: 400 }) : undefined) });
    const save = (platform: string, appId: string, secret?: string) => w.heston.action(api.social.saveKeys, { platform, appId, ...(secret === undefined ? {} : { secret }) });
    expect(await save("instagram", "my app")).toMatchObject({ ok: false, field: "appId" });
    expect(await save("instagram", KEYS.instagram.appId)).toMatchObject({ ok: false, field: "secret", text: "Paste the app's secret." });
    expect(await save("instagram", KEYS.instagram.appId, "short")).toMatchObject({ ok: false, field: "secret" });
    expect(await save("youtube", KEYS.youtube.appId, "GOCSPX-wrongwrongwrong")).toMatchObject({ ok: false, field: "secret", text: expect.stringMatching(/doesn't match the client ID/) });
    expect(await w.t.run(async (ctx) => (await ctx.db.query("socialAccounts").collect()).length)).toBe(0); // nothing wrong is kept
    await expect(w.heston.action(api.social.authUrl, { platform: "instagram" })).rejects.toThrow(/keys first/);
    expect(await save("instagram", " 1234 5678 9012 345 ", KEYS.instagram.secret)).toEqual({ ok: true });
    expect(await save("instagram", KEYS.instagram.appId)).toEqual({ ok: true }); // the kept secret stays
    expect(await save("instagram", "999999999999")).toMatchObject({ ok: false, field: "secret", text: expect.stringMatching(/another app/) });
    const u = new URL(await w.heston.action(api.social.authUrl, { platform: "instagram" }));
    expect([u.origin + u.pathname, u.searchParams.get("redirect_uri"), u.searchParams.get("client_id")]).toEqual(["https://www.instagram.com/oauth/authorize", "https://app.wranglerportal.com/connect/instagram", KEYS.instagram.appId]);
    await expect(w.heston.action(api.social.finish, { platform: "instagram", code: "c", state: u.searchParams.get("state") })).rejects.toThrow(/secret doesn't match the app ID/);
    expect(keysProblem("youtube", "nope", null)?.text).toMatch(/googleusercontent/);
  });

  test("cut off right after Instagram was told to publish: it's asked, not told again", async () => {
    const w = await start();
    let cut = true;
    const f = platforms({ trip: (u) => { if (cut && u.endsWith("/media_publish")) { cut = false; f.ig.posted++; f.ig.containers.set("c1", "PUBLISHED"); return new TypeError("fetch failed"); } return undefined; } });
    await connect(w);
    const id = await post(w, [["instagram", "reel"]]);
    await pass(w, 36);
    expect(await get(w, id)).toMatchObject({ status: "posted", results: [{ url: "https://www.instagram.com/reel/found/" }] });
    expect([f.ig.posted, f.to("/media_publish").length]).toEqual([1, 1]);
  });

  test("when nobody can say whether it went up, it's Failed with 'look first', never tried again by itself", async () => {
    const w = await start();
    let told = false, dead = true;
    const f = platforms({ trip: (u, i) => { if (dead && u.endsWith("/media_publish")) { told = true; return new TypeError("fetch failed"); } return told && u.includes("graph.instagram.com") && (i.method ?? "GET") === "GET" ? new Response("{}", { status: 500 }) : undefined; } });
    await connect(w);
    const id = await post(w, [["instagram", "reel"]]);
    await pass(w, 100);
    expect((await get(w, id)).sends).toMatchObject([{ state: "failed", unsure: true }]);
    expect(f.to("/media_publish")).toHaveLength(1);
    // A later time doesn't make WP forget: it's a person's until someone has looked (review of Dec 22, finding 1).
    expect(await w.heston.mutation(api.publish.tryAgain, { postId: id, platform: "instagram" })).toMatchObject({ sending: false, why: expect.stringMatching(/may already be on Instagram/) });
    told = false; dead = false;
    await w.heston.mutation(api.posts.update, { postId: id, time: "13:00" });
    expect(await get(w, id)).toMatchObject({ sends: [], how: [{ platform: "instagram", maybe: true, why: expect.stringMatching(/may already be/) }] });
    await pass(w, 160);
    expect((await get(w, id)).sends).toMatchObject([{ state: "reminder", unsure: true }]);
    await w.heston.mutation(api.posts.setStatus, { postId: id, status: "drafting" });
    expect((await get(w, id)).how).toMatchObject([{ maybe: true }]);
    expect(f.to("/media_publish")).toHaveLength(1);
    // Looked, and it isn't there: now it goes, once.
    await w.heston.mutation(api.publish.notThere, { postId: id, platform: "instagram" });
    await w.heston.mutation(api.posts.update, { postId: id, day: "2027-01-06", time: "09:00" });
    const stamp = (await get(w, id)).stamp;
    await w.heston.mutation(api.posts.setStatus, { postId: id, status: "approved", seen: stamp });
    await w.heston.mutation(api.posts.setStatus, { postId: id, status: "scheduled", seen: stamp });
    await vi.advanceTimersByTimeAsync(Date.parse("2027-01-06T14:58:00Z") - Date.now());
    await pass(w, 6);
    expect((await get(w, id)).status).toBe("posted");
    expect(f.to("/media_publish")).toHaveLength(2);
  });

  test("a run that keeps being cut off ends as Failed, and holds the post for half an hour at most", async () => {
    const w = await start();
    platforms();
    await connect(w);
    const id = await post(w, [["instagram", "reel"], ["youtube", "video"]]);
    await vi.advanceTimersByTimeAsync(31 * MIN);
    await w.t.mutation(internal.publish.begin, { postId: id, asBusiness: w.A });
    const rows = await w.t.run(async (ctx) => await ctx.db.query("postSends").collect());
    // YouTube had every byte when it was cut off, so nobody can say; Instagram hadn't been told anything.
    await w.t.run(async (ctx) => { const y = rows.find((r) => r.platform === "youtube")!; await ctx.db.patch(y._id, { step: "upload", total: 1000, offset: 1000 }); });
    for (let i = 0; i < 3; i++) { for (const r of rows) expect(await w.t.mutation(internal.publish.claim, { sendId: r._id, asBusiness: w.A })).not.toBeNull(); vi.setSystemTime(Date.now() + 11 * MIN); }
    for (const r of rows) expect(await w.t.mutation(internal.publish.claim, { sendId: r._id, asBusiness: w.A })).toBeNull();
    const sends = [...(await get(w, id)).sends].sort((a: any, b: any) => (a.platform < b.platform ? -1 : 1));
    expect(sends).toMatchObject([{ platform: "instagram", state: "failed" }, { platform: "youtube", state: "failed", unsure: true }]);
    expect(sends[0].unsure).toBeUndefined();
    await w.heston.mutation(api.posts.remove, { postId: id }); // nothing holds it
  });

  test("a place added after its time waits for a person; one still going up doesn't stop another being marked", async () => {
    const w = await start(), f = platforms({ trip: (u) => (u.endsWith("/IG1/media") ? new Response("{}", { status: 500 }) : undefined) });
    await connect(w);
    const id = await post(w, [["tiktok", "video"]]);
    await pass(w, 32);
    await w.heston.mutation(api.posts.update, { postId: id, where: { platform: "youtube", format: "video" } });
    expect((await get(w, id)).sends).toMatchObject([{ platform: "tiktok", state: "reminder" }, { platform: "youtube", state: "reminder", text: "Its time had already passed." }]);
    await pass(w, 5);
    expect(f.to("uploadType=resumable")).toEqual([]); // a switch never makes it public
    await w.heston.mutation(api.posts.update, { postId: id, where: { platform: "instagram", format: "reel" } });
    expect(await w.heston.mutation(api.publish.tryAgain, { postId: id, platform: "instagram" })).toEqual({ sending: true, why: null });
    await expect(w.heston.mutation(api.posts.markPosted, { postId: id, places: [{ platform: "instagram" }] })).rejects.toThrow();
    await w.heston.mutation(api.posts.markPosted, { postId: id, places: [{ platform: "tiktok" }] });
    expect((await get(w, id)).sends).toMatchObject([{ platform: "youtube" }, { platform: "instagram", state: "sending" }]);
  });

  test("approval turned back on while it was going out: the owner approves before it's tried again", async () => {
    const w = await start();
    let down = true;
    platforms({ trip: (u) => (down && u.endsWith("/IG1/media") ? new Response(JSON.stringify({ error: { code: 100, error_subcode: 2207026, message: "x" } }), { status: 400 }) : undefined) });
    await connect(w);
    const id = await post(w, [["instagram", "reel"]]);
    await w.t.run(async (ctx) => { await ctx.db.patch(id, { approvedByOwner: false }); }); // a teammate did, while approval was off
    await w.t.run(async (ctx) => { await ctx.db.patch(w.A, { marketing: { skipApproval: true } }); });
    await pass(w, 32);
    expect((await get(w, id)).sends).toMatchObject([{ state: "failed" }]);
    await w.t.run(async (ctx) => { await ctx.db.patch(w.A, { marketing: undefined }); });
    down = false;
    const kim = w.t.withIdentity({ subject: await w.t.run(async (ctx) => {
      const u = await ctx.db.insert("users", { email: "kim@w.example", name: "Kim", role: "team", emailVerificationTime: 0 });
      await ctx.db.insert("memberships", { businessId: w.A, email: "kim@w.example", userId: u, role: "team", teamRole: "producer", perms: Object.fromEntries(PERMS.map((x) => [x, x === "marketing"])) as never, createdAt: 1 });
      return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 9e8 })}`;
    }) });
    const { stamp } = await get(w, id);
    await expect(kim.mutation(api.publish.tryAgain, { postId: id, platform: "instagram", seen: stamp })).rejects.toThrow(/owner has to approve/);
    // The owner's own press is their approval, of what the page shows.
    await expect(w.heston.mutation(api.publish.tryAgain, { postId: id, platform: "instagram", seen: stamp + 1 })).rejects.toThrow(/changed since/);
    expect(await w.heston.mutation(api.publish.tryAgain, { postId: id, platform: "instagram", seen: stamp })).toMatchObject({ sending: true });
    await pass(w, 4);
    expect((await get(w, id)).status).toBe("posted");
  });

  test("whatever is said after a lost answer, it's 'look first', never a plain Try again (second review)", async () => {
    const again = async (w: W, id: string, platform: string) => { expect((await get(w, id)).sends.filter((s: any) => s.platform === platform)).toMatchObject([{ state: "failed", unsure: true }]); expect(await w.heston.mutation(api.publish.tryAgain, { postId: id, platform })).toMatchObject({ sending: false }); };
    // Instagram: told to publish and cut off; asked how it went, it refuses the question, or the second telling.
    for (const refuse of ["status", "publish"] as const) {
      vi.setSystemTime(new Date("2027-01-05T15:00:00Z"));
      const w = await start();
      let asked = 0;
      const no = () => new Response(JSON.stringify({ error: { code: 100, message: "x" } }), { status: 400 });
      const f = platforms({ trip: (u, i) => {
        if (u.endsWith("/media_publish")) { asked++; return asked === 1 ? new TypeError("fetch failed") : no(); }
        return asked && refuse === "status" && /graph\.instagram\.com\/c\d/.test(u) && (i.method ?? "GET") === "GET" ? no() : undefined;
      } });
      await connect(w);
      const id = await post(w, [["instagram", "reel"]]);
      await pass(w, 60);
      await again(w, id, "instagram");
      expect(f.to("/media_publish").length).toBe(refuse === "status" ? 1 : 2);
    }
    // YouTube: it took every byte, and its answer can't be read.
    vi.setSystemTime(new Date("2027-01-05T15:00:00Z"));
    const w = await start();
    platforms({ trip: (u, i) => (u.includes("upload_id=") && /bytes \d+-999\/1000/.test(new Headers(i.headers).get("content-range") ?? "") ? new Response("<html>", { status: 200 }) : undefined) });
    await connect(w);
    const id = await post(w, [["tiktok", "video"], ["youtube", "video"]]);
    await pass(w, 40);
    await again(w, id, "youtube");
    // Taken off and put on again, it still says so.
    await w.heston.mutation(api.posts.update, { postId: id, where: { platform: "youtube", format: null } });
    await w.heston.mutation(api.posts.update, { postId: id, where: { platform: "youtube", format: "video" } });
    expect((await get(w, id)).sends).toMatchObject([{ platform: "tiktok" }, { platform: "youtube", state: "reminder", unsure: true }]);
  });

  test("a status Instagram doesn't make clear is never a go", async () => {
    const w = await start();
    let ready = 0;
    const f = platforms({ trip: (u, i) => (/graph\.instagram\.com\/c\d/.test(u) && (i.method ?? "GET") === "GET" && ++ready > 1 ? new Response("{}") : undefined) });
    await connect(w);
    await post(w, [["instagram", "reel"]]);
    await pass(w, 60);
    expect(f.to("/media_publish")).toEqual([]);
  });

  test("marks taken off: WP asks before it posts to any of those places", async () => {
    const w = await start(), f = platforms();
    const id = await post(w, [["instagram", "reel"], ["tiktok", "video"]]); // nothing connected yet: both are a person's
    await pass(w, 32);
    await w.heston.mutation(api.posts.markPosted, { postId: id, places: [{ platform: "instagram" }, { platform: "tiktok" }] });
    await w.heston.mutation(api.posts.unmarkPosted, { postId: id });
    await connect(w);
    expect(await get(w, id)).toMatchObject({ status: "approved", how: [{ platform: "instagram", maybe: true }, { platform: "tiktok" }] });
    await w.heston.mutation(api.posts.schedule, { postId: id, day: "2027-01-05", time: "10:00" });
    await pass(w, 32);
    expect(f.to("/media_publish")).toEqual([]);
    expect((await get(w, id)).sends).toHaveLength(2);
  });

  test("YouTube keeping a public video private is said in the bell; a Dropbox file downloads from the reminder", async () => {
    const w = await start();
    platforms({ processed: () => ({ uploadStatus: "processed", privacyStatus: "private" }), trip: (u) => (u.includes("get_temporary_link") ? new Response(JSON.stringify({ link: "https://dl.dropboxusercontent.com/x/teaser.mp4", metadata: {} })) : u.includes("oauth2/token") ? new Response(JSON.stringify({ access_token: "dbx", expires_in: 14_400 })) : u.includes("dl.dropboxusercontent.com") ? new Response(null, { status: 206, headers: { "content-disposition": "attachment" } }) : undefined) });
    await connect(w);
    const id = await post(w, [["youtube", "video"]]);
    await pass(w, 34);
    expect((await get(w, id)).status).toBe("posted");
    expect(await bells(w)).toEqual(["Look at Northline teaser: YouTube made it private"]);
    const t = await w.heston.mutation(api.posts.create, { title: "From Dropbox" }) as Id<"posts">;
    await w.t.run(async (ctx) => {
      await ctx.db.insert("dropbox", { businessId: w.A, refreshToken: "r", accountId: "d", email: "d@w.example", connectedAt: 1 } as never);
      await ctx.db.patch(w.p, { dropboxFolder: "/Apps/Wrangler/Harbor" });
      await ctx.db.patch(t, { media: [{ id: "d1", source: "dropbox", kind: "video", name: "teaser.mp4", path: "/teaser.mp4", projectId: w.p }] });
    });
    process.env.DROPBOX_APP_KEY = "k"; process.env.DROPBOX_APP_SECRET = "s";
    expect(await w.heston.action(api.publish.saveLink, { postId: t, mediaId: "d1" })).toMatchObject({ url: "https://dl.dropboxusercontent.com/x/teaser.mp4", name: "teaser.mp4" });
  });

  test("the export leaves out the app's secret and anything about a post on its way", async () => {
    const w = await start();
    platforms();
    await connect(w);
    const stripped = await w.t.query(internal.yourData.exportPage, { table: "socialAccounts", cursor: null, asBusiness: w.A });
    expect(JSON.stringify(stripped.docs)).toContain("harborfilms");
    expect(JSON.stringify(stripped.docs)).not.toMatch(/v1\./);
    expect(OMIT_TABLES.has("postSends")).toBe(true);
  });

  test("a run that was cut off is taken up again; two runs at once do it once", async () => {
    const w = await start(), f = platforms();
    await connect(w);
    const id = await post(w, [["youtube", "video"]]);
    await vi.advanceTimersByTimeAsync(31 * MIN);
    const post$ = await w.t.run(async (ctx) => (await ctx.db.get(id))!);
    await w.t.mutation(internal.publish.begin, { postId: id, asBusiness: w.A });
    await w.t.mutation(internal.publish.begin, { postId: id, asBusiness: w.A }); // the same minute's job, twice
    expect(post$.sendAt).toBe(Date.parse("2027-01-05T15:30:00Z"));
    const s = await w.t.run(async (ctx) => await ctx.db.query("postSends").collect());
    expect(s).toHaveLength(1);
    const first = await w.t.mutation(internal.publish.claim, { sendId: s[0]!._id, asBusiness: w.A });
    expect(first.send.run).toBe(1);
    expect(await w.t.mutation(internal.publish.claim, { sendId: s[0]!._id, asBusiness: w.A })).toBeNull();
    // Eleven minutes later nobody has said anything: another run takes it, and the first one's late answer is dropped.
    await pass(w, 16);
    expect((await get(w, id)).status).toBe("posted");
    await w.t.mutation(internal.publish.record, { sendId: s[0]!._id, run: 1, end: { is: "failed", text: "late" }, asBusiness: w.A });
    expect((await get(w, id)).status).toBe("posted");
    expect(f.said.filter((x) => x.url.includes("uploadType=resumable")).length).toBe(1);
  });

  test("nothing goes out that isn't approved, was moved, or was deleted from Review", async () => {
    const w = await start(), f = platforms();
    await connect(w);
    const moved = await post(w, [["instagram", "reel"]]), back = await post(w, [["instagram", "reel"]]), gone = await post(w, [["instagram", "reel"]]);
    await w.heston.mutation(api.posts.update, { postId: moved, time: "11:00" });
    await w.heston.mutation(api.posts.setStatus, { postId: back, status: "drafting" });
    await w.t.run(async (ctx) => { const p = (await ctx.db.get(gone))!; const v = (await ctx.db.get(p.media[0]!.versionId!))!; await ctx.db.delete(v.videoId); });
    await pass(w, 40);
    expect((await get(w, moved)).sends).toEqual([]);
    expect(await get(w, back)).toMatchObject({ status: "drafting", sends: [] });
    expect((await get(w, gone)).sends).toMatchObject([{ state: "reminder", text: expect.stringMatching(/deleted from Review/) }]);
    expect(f.to("/IG1/media")).toEqual([]);
    await pass(w, 85); // 11:00 Central
    expect((await get(w, moved)).status).toBe("posted");
  });

  test("only the owner connects accounts, in the business it was started in; the team can post and try again", async () => {
    const w = await start();
    platforms();
    await connect(w);
    const team = async (email: string, on: Perm[]) => w.t.withIdentity({ subject: await w.t.run(async (ctx) => {
      const u = await ctx.db.insert("users", { email, name: email.split("@")[0]!, role: "team", emailVerificationTime: 0 });
      await ctx.db.insert("memberships", { businessId: w.A, email, userId: u, role: "team", teamRole: "producer", perms: Object.fromEntries(PERMS.map((x) => [x, on.includes(x)])), createdAt: 1 });
      return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 9e8 })}`;
    }) });
    const pat = await team("pat@w.example", ["marketing", "settings"]);
    await expect(pat.query(api.social.accounts, {})).rejects.toThrow(/Not allowed/);
    for (const f of [() => pat.action(api.social.saveKeys, { platform: "youtube", ...KEYS.youtube }), () => pat.action(api.social.authUrl, { platform: "youtube" }), () => pat.action(api.social.disconnect, { platform: "youtube" })]) await expect(f()).rejects.toThrow(/Not allowed/);
    // The other business's owner has none of it, and can't use a sign-in started here.
    expect((await w.boss.query(api.social.accounts, {})).map((x: any) => [x.connected, x.appId])).toEqual([[false, null], [false, null]]);
    const state = new URL(await w.heston.action(api.social.authUrl, { platform: "youtube" })).searchParams.get("state")!;
    await expect(w.boss.action(api.social.finish, { platform: "youtube", code: "c", state })).rejects.toThrow(/started by someone else/);
    await expect(w.heston.action(api.social.finish, { platform: "youtube", code: "c", state })).rejects.toThrow(/ran out/); // used up
    const s2 = new URL(await w.heston.action(api.social.authUrl, { platform: "youtube" })).searchParams.get("state")!;
    await expect(w.heston.action(api.social.finish, { platform: "instagram", code: "c", state: s2 })).rejects.toThrow(/ran out/);
    await vi.advanceTimersByTimeAsync(16 * MIN);
    await expect(w.heston.action(api.social.finish, { platform: "youtube", code: "c", state: s2 })).rejects.toThrow(/ran out/);
    // "Remind me in 1 hour" comes to the one who asked.
    const id = await post(w, [["tiktok", "video"]], { schedule: false });
    await w.heston.mutation(api.posts.schedule, { postId: id, day: "2027-01-05", time: "10:00" });
    await pass(w, 46);
    // The reminder's Download: Review's own file, for the team that runs Marketing and nobody else.
    const m = (await get(w, id)).mediaList[0].id, link = { postId: id, mediaId: m };
    expect(await pat.action(api.publish.saveLink, link)).toMatchObject({ name: "Teaser v1.mp4", url: expect.stringMatching(/b-cdn\.net\/.*mp4/) });
    const lee = await team("lee@w.example", ["review"]);
    await expect(lee.action(api.publish.saveLink, link)).rejects.toThrow(/Not allowed/);
    await expect(w.boss.action(api.publish.saveLink, link)).rejects.toThrow();
    await expect(w.t.action(api.publish.saveLink, link)).rejects.toThrow();
    await expect(pat.action(api.publish.saveLink, { postId: id, mediaId: "nope" })).rejects.toThrow(/isn't on this post/);
    await pat.mutation(api.publish.remindLater, { postId: id });
    await pass(w, 62);
    const got = await w.t.run(async (ctx) => Promise.all((await ctx.db.query("bellItems").collect()).filter((b) => b.kind === "posts").map(async (b) => (await ctx.db.get(b.userId))!.name)));
    expect(got.sort()).toEqual(["Heston", "pat", "pat"]);
    await expect(w.boss.mutation(api.publish.tryAgain, { postId: id, platform: "instagram" })).rejects.toThrow(/isn't here/);
  });

  test("Meta's own notices count only with this app's signature, about this account, after it was connected", async () => {
    const w = await start();
    platforms();
    await connect(w);
    const row = await w.t.run(async (ctx) => (await ctx.db.query("socialAccounts").collect()).find((r) => r.platform === "instagram")!);
    const b64 = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const sign = async (o: object, secret = KEYS.instagram.secret) => {
      const body = b64(JSON.stringify(o)), k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      return `${b64(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(body)))))}.${body}`;
    };
    const send = async (what: string, signed: string, id: string = row._id) => await w.t.fetch(`/social/instagram/${what}/${id}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ signed_request: signed }).toString() });
    const on = async () => (await w.heston.query(api.social.accounts, {}))[0].connected;
    const now = Math.floor(Date.now() / 1000), good = { algorithm: "HMAC-SHA256", user_id: "scoped1", issued_at: now };
    expect((await send("off", await sign(good, "f".repeat(32)))).status).toBe(400);
    expect((await send("off", "x.y")).status).toBe(400);
    expect((await send("off", await sign(good), "nope")).status).toBe(404);
    expect((await send("off", await sign({ ...good, user_id: "someone" }))).status).toBe(200);
    expect((await send("off", await sign({ ...good, issued_at: now - 86_400 }))).status).toBe(200);
    expect(await on()).toBe(true);
    const r = await send("delete", await sign(good));
    expect(await r.json()).toMatchObject({ url: expect.stringMatching(/\/connect\/deleted\?code=/), confirmation_code: expect.any(String) });
    expect(await on()).toBe(false);
    expect(await readSigned(await sign({ ...good, algorithm: "none" }), KEYS.instagram.secret)).toBeNull();
  });

  test("an upright video's own render goes to Instagram before its small copy", async () => {
    process.env.BUNNY_SCRUB_CDN = "vz-scrub.b-cdn.net";
    const v = (o: object) => ({ status: "ready", source: "file", fileUrl: "https://r.b-cdn.net/review/a.mp4", scrubGuid: "s1", scrubHeights: [360, 1080], ...o }) as never;
    expect(await reviewForInstagram(v({ width: 1080, height: 1920 }))).toEqual(["https://r.b-cdn.net/review/a.mp4", "https://vz-scrub.b-cdn.net/s1/play_1080p.mp4"]);
    expect(await reviewForInstagram(v({ width: 3840, height: 2160 }))).toEqual(["https://vz-scrub.b-cdn.net/s1/play_1080p.mp4"]);
    delete process.env.BUNNY_SCRUB_CDN;
  });

  test("what a refusal means", () => {
    expect(igRefusal(400, { error: { code: 190 } }).kind).toBe("signin");
    expect(igRefusal(400, { error: { code: 36003, error_subcode: 2207009 } })).toMatchObject({ kind: "no", text: expect.stringMatching(/4:5/) });
    expect(igRefusal(400, { error: { code: -1, error_subcode: 2207053 } })).toMatchObject({ kind: "later", restart: true });
    expect(igRefusal(400, { error: { code: 9007, error_subcode: 2207027 } }).kind).toBe("later");
    expect(igRefusal(502, null).kind).toBe("later");
    expect(igStatusRefusal("Error: Media upload has failed with error code 2207026")).toMatchObject({ kind: "no" });
    expect(ytRefusal(403, { error: { errors: [{ reason: "quotaExceeded" }] } })).toMatchObject({ kind: "no", text: expect.stringMatching(/midnight Pacific/) });
    expect(ytRefusal(403, { error: { errors: [{ reason: "rateLimitExceeded" }] } }).kind).toBe("later");
    expect(ytRefusal(401, null).kind).toBe("signin");
    expect(ytVerdict({ uploadStatus: "rejected", rejectionReason: "duplicate" })).toMatch(/copy of a video/);
    expect(ytVerdict({ uploadStatus: "uploaded" })).toBeNull();
  });
});
