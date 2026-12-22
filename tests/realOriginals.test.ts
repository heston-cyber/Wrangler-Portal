// Dec 22 (Heston: "It's still only downloading a 47 megabyte version of the video. I don't think it's downloading the
// original"). The smaller copy stands in for an original only when Dropbox says the file isn't there; a renamed master is
// found again; any other trouble is an error; and the person is asked before a copy is saved.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";
import type { Id } from "../convex/_generated/dataModel";
import { COPY_ASK, saveCut } from "../src/lib/download";

const modules = import.meta.glob("../convex/**/*.ts");
const OLD = "/Clients/Cedar Gate/CG Safety/00002_CGSafety_v2.mp4", NOW = "/Clients/Cedar Gate/CG Safety/00002_CGSafety(QRCode)_v2.mp4";
const SIZE = 685_475_684;
type F = { id: string; path: string; size: number };
let files: F[] = [], down: null | { status: number; summary: string } = null;
let calls: string[] = [];

beforeEach(() => {
  process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
  process.env.DROPBOX_APP_KEY = "k"; process.env.DROPBOX_APP_SECRET = "s";
  delete process.env.BUNNY_STREAM_TOKEN_KEY;
  files = [{ id: "id:v2", path: NOW, size: SIZE }]; down = null; calls = [];
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/oauth2/token")) return json({ access_token: "at", expires_in: 14400 });
    const what = url.split("/files/")[1]; const { path } = JSON.parse(String(init?.body)) as { path: string };
    calls.push(`${what} ${path}`);
    if (down) return json({ error_summary: down.summary }, down.status);
    const f = files.find((x) => x.id === path || x.path.toLowerCase() === path.toLowerCase());
    if (what === "get_temporary_link") return f ? json({ link: `https://dl.example/${f.id}` }) : json({ error_summary: "path/not_found/." }, 409);
    if (what === "get_metadata") return f ? json({ ".tag": "file", id: f.id, path_lower: f.path.toLowerCase(), path_display: f.path, size: f.size }) : json({ error_summary: "path/not_found/." }, 409);
    if (what === "list_folder") {
      const inside = files.filter((x) => x.path.toLowerCase().slice(0, x.path.lastIndexOf("/")) === path.toLowerCase());
      return inside.length ? json({ entries: inside.map((x) => ({ ".tag": "file", name: x.path.split("/").pop(), path_lower: x.path.toLowerCase(), path_display: x.path, size: x.size })), has_more: false }) : json({ error_summary: "path/not_found/." }, 409);
    }
    return json({}, 500);
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

async function setup(o: { dbxId?: string; connected?: boolean } = {}) {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const a = await ctx.db.insert("businesses", { slug: "wrangler", name: "Wrangler Productions", createdAt: 0 });
    const owner = await ctx.db.insert("users", { email: "heston@wranglerproductions.com", name: "Heston", role: "owner" });
    await ctx.db.insert("memberships", { businessId: a, email: "heston@wranglerproductions.com", userId: owner, role: "owner", createdAt: 0 });
    const project = await ctx.db.insert("projects", { businessId: a, name: "CG Safety", createdAt: 0 } as never);
    const video = await ctx.db.insert("videos", { businessId: a, projectId: project, title: "CG Safety", createdAt: 0, updatedAt: 0 } as never);
    const v = (number: number, more: object) => ctx.db.insert("versions", { businessId: a, videoId: video, number, status: "ready", bunnyGuid: `guid-${number}`, fileName: `00002_CGSafety_v${number}.mp4`, fileSize: SIZE, startTimecode: "01:00:00:00", createdAt: number, mp4Heights: [360, 1080], ...more } as never);
    const v2 = await v(2, { dropboxPath: OLD });
    await ctx.db.insert("dropFiles", { businessId: a, pathLower: OLD.toLowerCase(), pathDisplay: OLD, rev: "r", size: SIZE, ...(o.dbxId ? { dbxId: o.dbxId } : {}), status: "imported", versionId: v2, firstSeenAt: 0, lastChangeAt: 0, checks: 0 });
    return { a, project, video, v2, sub: `${owner}|${await ctx.db.insert("authSessions", { userId: owner, expirationTime: Date.now() + 3_600_000 })}` };
  });
  if (o.connected !== false) await t.mutation(internal.dropbox.saveConnection, { asBusiness: ids.a, accountId: "dbid:x", email: "h@x.example", refreshToken: "RT", accessToken: "AT", accessExpiresAt: Date.now() + 3_600_000, cursor: "c0" });
  const me = t.withIdentity({ subject: ids.sub });
  const get = (more: object = {}) => me.action(api.library.downloadLink, { versionId: ids.v2, ...more });
  const path = () => t.run(async (ctx) => (await ctx.db.get(ids.v2))!.dropboxPath);
  return { t, ids, me, get, path };
}

test("RO1 a master renamed in Dropbox is found by its Dropbox id, and its new path is kept", async () => {
  const w = await setup({ dbxId: "id:v2" });
  expect(await w.get()).toEqual({ url: "https://dl.example/id:v2", name: "00002_CGSafety_v2.mp4", fallback: false });
  expect(await w.path()).toBe(NOW);
  calls = [];
  await w.get();
  expect(calls).toEqual([`get_temporary_link ${NOW}`]); // straight there next time
});

test("RO2 one renamed before ids were kept is found by its exact size in its folder, never one that's another version's, never a guess between two", async () => {
  const w = await setup();
  expect(await w.get()).toMatchObject({ url: "https://dl.example/id:v2", fallback: false });
  expect(await w.path()).toBe(NOW);

  const two = await setup();
  files.push({ id: "id:x", path: NOW.replace("QRCode", "Other"), size: SIZE });
  expect(await two.get()).toMatchObject({ fallback: true });

  const theirs = await setup();
  files = [{ id: "id:v2", path: NOW, size: SIZE }];
  await theirs.t.run(async (ctx) => { await ctx.db.insert("versions", { businessId: theirs.ids.a, videoId: theirs.ids.video, number: 3, status: "ready", bunnyGuid: "guid-3", fileName: "00002_CGSafety_v3.mp4", dropboxPath: NOW, startTimecode: "01:00:00:00", createdAt: 3 } as never); });
  expect(await theirs.get()).toMatchObject({ fallback: true });
  expect(await theirs.path()).toBe(OLD);

  const other = await setup();
  files = [{ id: "id:v2", path: NOW, size: SIZE - 1 }];
  expect(await other.get()).toMatchObject({ fallback: true });
});

test("RO3 the copy only when the file is really gone, and its name says it's the copy", async () => {
  const w = await setup({ dbxId: "id:v2" });
  files = [];
  expect(await w.get()).toMatchObject({ name: "00002_CGSafety_v2_1080p.mp4", fallback: true });
});

test("RO4 Dropbox not answering, limited, or not connected is an error, never the copy", async () => {
  const w = await setup({ dbxId: "id:v2" });
  for (const d of [{ status: 503, summary: "down" }, { status: 429, summary: "too_many_requests/" }, { status: 409, summary: "path/restricted_content/" }]) {
    down = d;
    await expect(w.get()).rejects.toThrow(/can't be reached right now.*1080p copy/);
  }
  const off = await setup({ connected: false });
  await expect(off.get()).rejects.toThrow(/can't be reached right now/);
  expect(await off.get({ quality: "1080p" })).toMatchObject({ name: "00002_CGSafety_v2_1080p.mp4", fallback: false });
});

test("RO5 Delivery: a cut still plays from the copy when Dropbox can't be asked, and says it's the copy; a final file doesn't", async () => {
  const w = await setup({ dbxId: "id:v2" });
  const x = await w.t.run(async (ctx) => {
    const d = await ctx.db.insert("deliveries", { businessId: w.ids.a, projectId: w.ids.project, state: "published", changed: false, createdAt: 0, updatedAt: 0 } as never);
    const i = await ctx.db.insert("deliveryItems", { businessId: w.ids.a, deliveryId: d, kind: "videos", title: "Videos", order: 0, published: true, createdAt: 0 } as never);
    return {
      asset: await ctx.db.insert("deliveryAssets", { businessId: w.ids.a, deliveryId: d, itemId: i, name: "CG Safety.mp4", source: "version", versionId: w.ids.v2, order: 0, published: true, createdAt: 0 } as never) as Id<"deliveryAssets">,
      file: await ctx.db.insert("deliveryFiles", { businessId: w.ids.a, projectId: w.ids.project, kind: "version", versionId: w.ids.v2, name: "CG Safety.mp4", createdAt: 0 } as never) as Id<"deliveryFiles">,
    };
  });
  expect(await w.me.action(api.delivery.assetUrl, { assetId: x.asset })).not.toHaveProperty("fallback");
  down = { status: 503, summary: "down" };
  expect(await w.me.action(api.delivery.assetUrl, { assetId: x.asset })).toMatchObject({ fallback: true, name: "CG Safety_1080p.mp4" });
  await expect(w.me.action(api.projects.deliveryLink, { fileId: x.file })).rejects.toThrow(/can't be reached/);
  down = null; files = [];
  expect(await w.me.action(api.projects.deliveryLink, { fileId: x.file })).toMatchObject({ fallback: true, name: "CG Safety_1080p.mp4" });
});

test("RO6 the self-test counts where masters are and changes nothing", async () => {
  const w = await setup();
  expect(await w.t.action(internal.dropbox.mastersSelfTest, {})).toEqual({ ok: true, versions: 1, path: 0, id: 0, size: 1, gone: 0, failed: 0 });
  expect(await w.path()).toBe(OLD);
  files = [];
  expect(await w.t.action(internal.dropbox.mastersSelfTest, {})).toMatchObject({ ok: false, gone: 1 });
  down = { status: 503, summary: "down" };
  expect(await w.t.action(internal.dropbox.mastersSelfTest, {})).toMatchObject({ ok: false, failed: 1 });
});

// ---------- the page ----------

function saveBox() {
  const boxes: Array<{ name: string; bytes: number; removed: boolean; closed: boolean }> = [];
  vi.stubGlobal("window", { showSaveFilePicker: async (o: { suggestedName: string }) => {
    const b = { name: o.suggestedName, bytes: 0, removed: false, closed: false }; boxes.push(b);
    return { getFile: async () => ({ size: b.closed ? b.bytes : 0 }), remove: async () => { b.removed = true; }, createWritable: async () => ({ write: async (c: Uint8Array) => { b.bytes += c.byteLength; }, close: async () => { b.closed = true; }, abort: async () => {} }) };
  } });
  vi.stubGlobal("fetch", async () => new Response(new Uint8Array(47)));
  return boxes;
}
const copy = { url: "https://x.example/copy", name: "Cut_1080p.mp4", fallback: true };

test("RO7 the page asks before it saves a copy: No saves nothing and leaves no empty file; Yes saves it under the copy's name", async () => {
  const boxes = saveBox();
  const ask = vi.fn(async () => false);
  const o = { get: async () => copy, name: "Cut.mov", bytes: 685, onProgress: () => {}, ask };
  expect(await saveCut(o)).toBeNull();
  expect(ask).toHaveBeenCalledTimes(1);
  expect(boxes).toEqual([{ name: "Cut.mov", bytes: 0, removed: true, closed: false }]);
  ask.mockResolvedValue(true);
  expect(await saveCut(o)).toEqual({ how: "saved", copy: true });
  expect(boxes.at(-1)).toEqual({ name: "Cut_1080p.mp4", bytes: 47, removed: false, closed: true });
  expect(COPY_ASK.body).toMatch(/1080p copy/);
});

test("RO8 the original saves with no question", async () => {
  const boxes = saveBox();
  const ask = vi.fn(async () => true);
  expect(await saveCut({ get: async () => ({ url: "https://x.example/o", name: "Cut.mov", fallback: false }), name: "Cut.mov", bytes: 47, onProgress: () => {}, ask })).toEqual({ how: "saved", copy: false });
  expect(ask).not.toHaveBeenCalled();
  expect(boxes).toHaveLength(1);
});
