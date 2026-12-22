// Dec 22 (Heston: "It's still only downloading a 47 megabyte version of the video. I don't think it's downloading the
// original"). The smaller copy stands in for an original only when Dropbox says the file isn't there; a renamed master is
// found again; any other trouble is an error; and the person is asked before a copy is saved.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";
import type { Id } from "../convex/_generated/dataModel";
import { copiesText, downloadZip, saveCut } from "../src/lib/download";

const modules = import.meta.glob("../convex/**/*.ts");
const OLD = "/Clients/Cedar Gate/CG Safety/00002_CGSafety_v2.mp4", NOW = "/Clients/Cedar Gate/CG Safety/00002_CGSafety(QRCode)_v2.mp4";
const SIZE = 685_475_684;
type F = { id: string; path: string; size: number; hash?: string; made?: number; rev?: string };
let files: F[] = [], down: null | { status: number; summary: string } = null;
let calls: string[] = [], pageSize = 100;

beforeEach(() => {
  process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
  process.env.DROPBOX_APP_KEY = "k"; process.env.DROPBOX_APP_SECRET = "s";
  delete process.env.BUNNY_STREAM_TOKEN_KEY;
  files = [{ id: "id:v2", path: NOW, size: SIZE }]; down = null; calls = []; pageSize = 100;
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/oauth2/token")) return json({ access_token: "at", expires_in: 14400 });
    const what = url.split("/files/")[1]; const { path, cursor } = JSON.parse(String(init?.body)) as { path: string; cursor?: string };
    calls.push(`${what} ${path}`);
    if (down) return json({ error_summary: down.summary }, down.status);
    const f = files.find((x) => x.id === path || x.path.toLowerCase() === path?.toLowerCase());
    const meta = (x: F) => ({ ".tag": "file", id: x.id, name: x.path.split("/").pop(), path_lower: x.path.toLowerCase(), path_display: x.path, size: x.size, rev: x.rev ?? "r-now", client_modified: new Date(x.made ?? 0).toISOString(), ...(x.hash ? { content_hash: x.hash } : {}) });
    if (what === "get_temporary_link") return f ? json({ link: `https://dl.example/${f.id}`, metadata: meta(f) }) : json({ error_summary: "path/not_found/." }, 409);
    if (what === "get_metadata") return f ? json(meta(f)) : json({ error_summary: "path/not_found/." }, 409);
    if (what.startsWith("list_folder")) {
      const [folder, from] = cursor ? cursor.split("|") : [path, "0"];
      const inside = files.filter((x) => x.path.toLowerCase().slice(0, x.path.lastIndexOf("/")) === folder.toLowerCase());
      return inside.length ? json({ entries: inside.slice(+from, +from + pageSize).map(meta), has_more: +from + pageSize < inside.length, cursor: `${folder}|${+from + pageSize}` }) : json({ error_summary: "path/not_found/." }, 409);
    }
    return json({}, 500);
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

async function setup(o: { dbxId?: string; hash?: string; connected?: boolean } = {}) {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const a = await ctx.db.insert("businesses", { slug: "wrangler", name: "Wrangler Productions", createdAt: 0 });
    const owner = await ctx.db.insert("users", { email: "heston@wranglerproductions.com", name: "Heston", role: "owner" });
    await ctx.db.insert("memberships", { businessId: a, email: "heston@wranglerproductions.com", userId: owner, role: "owner", createdAt: 0 });
    const project = await ctx.db.insert("projects", { businessId: a, name: "CG Safety", createdAt: 0 } as never);
    const video = await ctx.db.insert("videos", { businessId: a, projectId: project, title: "CG Safety", createdAt: 0, updatedAt: 0 } as never);
    const v = (number: number, more: object) => ctx.db.insert("versions", { businessId: a, videoId: video, number, status: "ready", bunnyGuid: `guid-${number}`, fileName: `00002_CGSafety_v${number}.mp4`, fileSize: SIZE, startTimecode: "01:00:00:00", createdAt: number, mp4Heights: [360, 1080], ...more } as never);
    const v2 = await v(2, { dropboxPath: OLD });
    await ctx.db.insert("dropFiles", { businessId: a, pathLower: OLD.toLowerCase(), pathDisplay: OLD, rev: "r", size: SIZE, ...(o.dbxId ? { dbxId: o.dbxId } : {}), ...(o.hash ? { contentHash: o.hash } : {}), status: "imported", versionId: v2, firstSeenAt: 0, lastChangeAt: 0, checks: 0 });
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
    await expect(w.get()).rejects.toThrow(/can't be reached right now/);
  }
  const off = await setup({ connected: false });
  await expect(off.get()).rejects.toThrow(/isn't connected/);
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
  expect(await w.t.action(internal.dropbox.mastersSelfTest, {})).toEqual({ ok: true, versions: 1, path: 0, id: 0, size: 1, changed: 0, gone: 0, failed: 0 });
  expect(await w.path()).toBe(OLD);
  files = [{ id: "id:new", path: OLD, size: SIZE + 5 }];
  expect(await w.t.action(internal.dropbox.mastersSelfTest, {})).toMatchObject({ ok: false, path: 0, changed: 1, gone: 0 });
  files = [];
  expect(await w.t.action(internal.dropbox.mastersSelfTest, {})).toMatchObject({ ok: false, gone: 1 });
  down = { status: 503, summary: "down" };
  expect(await w.t.action(internal.dropbox.mastersSelfTest, {})).toMatchObject({ ok: false, failed: 1 });
});

test("RO9 (review H1) a file that now holds a later render is never given as the original, by its path or by its Dropbox id", async () => {
  // Saved over in place: a different size, then the same size with other content.
  for (const f of [{ size: SIZE + 1, hash: "h-new" }, { size: SIZE, hash: "h-new" }]) {
    const w = await setup({ dbxId: "id:v2", hash: "h-old" });
    files = [{ id: "id:v2", path: OLD, ...f }];
    expect(await w.get()).toMatchObject({ fallback: true, name: "00002_CGSafety_v2_1080p.mp4" });
  }
  // Saved over, then renamed or moved into another client's folder.
  for (const path of [NOW, "/Clients/Acme/Spot/Secret_v2.mp4"]) for (const f of [{ size: SIZE + 1 }, { size: SIZE, hash: "h-new" }]) {
    const w = await setup({ dbxId: "id:v2", hash: "h-old" });
    files = [{ id: "id:v2", path, ...f }];
    expect(await w.get()).toMatchObject({ fallback: true });
    expect(await w.path()).toBe(OLD);
  }
  const ok = await setup({ dbxId: "id:v2", hash: "h-old" });
  files = [{ id: "id:v2", path: NOW, size: SIZE, hash: "h-old" }];
  expect(await ok.get()).toMatchObject({ url: "https://dl.example/id:v2", fallback: false });
});

test("RO10 (review M1) by size only for a file from before ids were kept, with this version's number, made before it, and not a render on its way in", async () => {
  const known = await setup({ dbxId: "id:gone" }); // its own file is known, and gone: another one of the same size isn't it
  expect(await known.get()).toMatchObject({ fallback: true });

  const v3 = await setup();
  files = [{ id: "id:v3", path: NOW.replace("_v2", "_v3"), size: SIZE }];
  expect(await v3.get()).toMatchObject({ fallback: true });

  const later = await setup();
  files = [{ id: "id:late", path: NOW, size: SIZE, made: Date.now() }];
  expect(await later.get()).toMatchObject({ fallback: true });

  for (const status of ["waiting", "importing", "failed"] as const) {
    const w = await setup();
    files = [{ id: "id:v2", path: NOW, size: SIZE }];
    await w.t.run(async (ctx) => { await ctx.db.insert("dropFiles", { businessId: w.ids.a, pathLower: NOW.toLowerCase(), pathDisplay: NOW, rev: "r2", size: SIZE, dbxId: "id:v2", status, firstSeenAt: 1, lastChangeAt: 1, checks: 0 }); });
    expect(await w.get()).toMatchObject({ fallback: true });
    expect(await w.path()).toBe(OLD);
  }

  // A version's path kept in another letter case is still that version's.
  const mixed = await setup();
  await mixed.t.run(async (ctx) => { await ctx.db.insert("versions", { businessId: mixed.ids.a, videoId: mixed.ids.video, number: 3, status: "ready", bunnyGuid: "g3", fileName: "x_v3.mp4", dropboxPath: NOW.replace("/Clients/Cedar Gate", "/clients/cedar gate"), startTimecode: "01:00:00:00", createdAt: 3 } as never); });
  expect(await mixed.get()).toMatchObject({ fallback: true });
});

test("RO11 (review M2, L1) every page of a big folder is read, and a file found by size is followed by its id from then on", async () => {
  const w = await setup();
  pageSize = 2;
  const other = (n: number) => ({ id: `id:o${n}`, path: NOW.replace("QRCode", `Other${n}`), size: 10 + n });
  files = [other(1), other(2), other(3), { id: "id:v2", path: NOW, size: SIZE, hash: "h" }];
  expect(await w.get()).toMatchObject({ url: "https://dl.example/id:v2", fallback: false });
  const moved = "/Clients/Cedar Gate/Finals/Anything.mp4";
  files = [{ id: "id:v2", path: moved, size: SIZE, hash: "h" }];
  expect(await w.get()).toMatchObject({ url: "https://dl.example/id:v2", fallback: false });
  expect(await w.path()).toBe(moved);

  const two = await setup();
  files = [other(1), { id: "id:v2", path: NOW, size: SIZE }, other(3), { id: "id:x", path: NOW.replace("QRCode", "Textless"), size: SIZE }];
  expect(await two.get()).toMatchObject({ fallback: true });
});

test("RO12 (review M4) a cut uploaded in the browser has no original here, and its page says which copy it gives", async () => {
  const w = await setup();
  await w.t.run(async (ctx) => { await ctx.db.patch(w.ids.v2, { dropboxPath: undefined, mp4Heights: [360, 1080, 2160] }); });
  const page = await w.me.query(api.library.video, { videoId: w.ids.video });
  expect(page!.versions[0].download).toMatchObject({ copy: 2160, bytes: null, hd: true });
});

test("RO14 (second review H-A) the imported revision is always the original, even with a hash kept while it was still uploading; and the import keeps the finished file's hash", async () => {
  const w = await setup({ dbxId: "id:v2", hash: "h-part" });
  files = [{ id: "id:v2", path: OLD, size: SIZE, hash: "h-full", rev: "r" }]; // "r": the revision its row was imported at
  expect(await w.get()).toMatchObject({ url: "https://dl.example/id:v2", fallback: false });

  const at = "/Cedar/Film/Cut_v1.mov";
  const row = await w.t.run((ctx) => ctx.db.insert("dropFiles", { businessId: w.ids.a, pathLower: at.toLowerCase(), pathDisplay: at, rev: "r-part", size: 5, dbxId: "id:c", contentHash: "h-part", status: "waiting", firstSeenAt: 0, lastChangeAt: 0, checks: 0 }));
  files = [{ id: "id:c", path: at, size: 9, hash: "h-full", rev: "r-full" }];
  await w.t.action(internal.dropbox.importFile, { fileId: row, asBusiness: w.ids.a });
  expect(await w.t.run((ctx) => ctx.db.get(row))).toMatchObject({ status: "waiting", rev: "r-full", size: 9, contentHash: "h-full" });
});

test("RO15 (second review M-A) by size only for a file named for the same video", async () => {
  const w = await setup();
  files = [{ id: "id:b", path: "/Clients/Cedar Gate/CG Safety/00003_SpotB_v2.mp4", size: SIZE }];
  expect(await w.get()).toMatchObject({ fallback: true });
  expect(await w.path()).toBe(OLD);
  for (const [name, found] of [["Spot B_v2.mp4", false], ["Spot A_v2.mp4", true]] as const) {
    const x = await setup();
    await x.t.run(async (ctx) => { await ctx.db.patch(x.ids.v2, { dropboxPath: "/Clients/Cedar Gate/Old/Spot A_v2.mp4" }); await ctx.db.patch(x.ids.video, { dropboxFolder: "/clients/cedar gate/spot a" }); });
    files = [{ id: "id:s", path: `/Clients/Cedar Gate/Spot A/${name}`, size: SIZE }];
    expect(await x.get()).toMatchObject({ fallback: !found });
  }
});

test("RO16 (second review M-B, L1) two versions once saved over one path: the older one never gives the newer file, and its own is still found", async () => {
  const w = await setup({ dbxId: "id:now", hash: "h-now" }); // both rows got the id and hash of what was there that day
  await w.t.run(async (ctx) => {
    const v3 = await ctx.db.insert("versions", { businessId: w.ids.a, videoId: w.ids.video, number: 3, status: "ready", bunnyGuid: "g3", fileName: "x_v3.mp4", fileSize: SIZE, dropboxPath: OLD, startTimecode: "01:00:00:00", createdAt: 3 } as never);
    await ctx.db.insert("dropFiles", { businessId: w.ids.a, pathLower: OLD.toLowerCase(), pathDisplay: OLD, rev: "r3", size: SIZE, dbxId: "id:now", contentHash: "h-now", status: "imported", versionId: v3, firstSeenAt: 3, lastChangeAt: 3, checks: 0 });
  });
  files = [{ id: "id:now", path: OLD, size: SIZE, hash: "h-now", rev: "r3" }];
  expect(await w.get()).toMatchObject({ fallback: true });
  files.push({ id: "id:v2", path: NOW, size: SIZE, hash: "h2", rev: "r2" });
  for (let i = 0; i < 2; i++) expect(await w.get()).toMatchObject({ url: "https://dl.example/id:v2", fallback: false }); // and again, by its kept path
  expect(await w.path()).toBe(NOW);
});

test("RO18 (third review M1) a matching revision never excuses another size: a row whose revision moved on to a later render", async () => {
  const w = await setup({ dbxId: "id:now", hash: "h-now" });
  files = [{ id: "id:now", path: OLD, size: SIZE + 7, hash: "h-now", rev: "r" }];
  expect(await w.get()).toMatchObject({ fallback: true });
  files = [{ id: "id:now", path: NOW, size: SIZE + 7, hash: "h-now", rev: "r" }];
  expect(await w.get()).toMatchObject({ fallback: true });
  expect(await w.path()).toBe(OLD);
});

test("RO17 (second review L2) nothing goes on the download list until a place to save is picked, or for a copy that may still be refused", async () => {
  const w = await setup({ dbxId: "id:v2" });
  const rows = () => w.t.run(async (ctx) => (await ctx.db.query("downloads").collect()).map((r) => `${r.name} ${r.quality}`));
  expect(await w.get({ note: "later" })).toEqual({ url: "", name: "00002_CGSafety_v2.mp4", fallback: false }); // and no link either (third review L1)
  files = [];
  expect(await w.get({ note: "original" })).toMatchObject({ url: "", fallback: true });
  expect(await rows()).toEqual([]);
  await w.get();
  expect(await rows()).toEqual(["00002_CGSafety_v2_1080p.mp4 1080p"]);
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

test("RO7 the page asks before it saves a copy, and before the save box (which empties a file being replaced): No opens nothing; Yes saves it under the copy's name", async () => {
  const boxes = saveBox();
  const ask = vi.fn(async (_q: { title: string; body: string }) => false);
  const asked: unknown[] = [];
  const o = { get: async (how: unknown) => { asked.push(how); return copy; }, name: "Cut.mov", bytes: 685, onProgress: () => {}, ask };
  expect(await saveCut(o)).toBeNull();
  expect(ask).toHaveBeenCalledTimes(1);
  expect(ask.mock.calls[0][0].body).toMatch(/1080p copy/);
  expect(boxes).toEqual([]);
  expect(asked).toEqual([{ note: "later" }]);
  ask.mockResolvedValue(true);
  expect(await saveCut(o)).toEqual({ how: "saved", copy: "1080p" });
  expect(boxes).toEqual([{ name: "Cut_1080p.mp4", bytes: 47, removed: false, closed: true }]);
});

test("RO8 the original saves with no question; when the link took too long for the click to count, one more click is asked for", async () => {
  const boxes = saveBox();
  const ask = vi.fn(async (_q: { title: string }) => true);
  const o = { get: async () => ({ url: "https://x.example/o", name: "Cut.mov", fallback: false }), name: "Cut.mov", bytes: 47, onProgress: () => {}, ask };
  expect(await saveCut(o)).toEqual({ how: "saved", copy: null });
  expect(ask).not.toHaveBeenCalled();
  expect(boxes).toHaveLength(1);
  const w = window as unknown as { showSaveFilePicker: (x: { suggestedName: string }) => Promise<unknown> };
  const real = w.showSaveFilePicker; let first = true;
  w.showSaveFilePicker = async (x) => { if (first) { first = false; throw Object.assign(new Error("no user activation"), { name: "SecurityError" }); } return await real(x); };
  expect(await saveCut(o)).toEqual({ how: "saved", copy: null });
  expect(ask.mock.calls.map((c) => c[0].title)).toEqual(["Ready to save"]);
});

test("RO13 (review M5) a zip says how many of its files are smaller copies", async () => {
  saveBox();
  const o = { url: async () => ({ url: "https://x.example/o", name: "A.mov", fallback: false }), name: "A.mov", bytes: null };
  expect(await downloadZip([o, { url: async () => copy, name: "Cut.mov", bytes: null }], "all.zip", () => {})).toEqual({ copies: 1, missed: [] });
  expect(copiesText(1)).toMatch(/1 original isn't available/);
  expect(copiesText(0)).toBe("");
});
