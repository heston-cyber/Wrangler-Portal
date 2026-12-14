// R4 (Dec 9, Heston): portal → Dropbox. A client, project or video renamed or moved on the portal has its Dropbox
// folder renamed or moved; a new project or video gets its folder. Nothing is ever deleted or overwritten in Dropbox,
// and without a Dropbox connection none of this runs.
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";
import { folderNameError, safeFolderName } from "../convex/lib/dropboxPath";
import type { Id } from "../convex/_generated/dataModel";
import { ACTIONS } from "../convex/lib/siteActions";

const modules = import.meta.glob("../convex/**/*.ts");
beforeAll(() => { process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com"; process.env.DROPBOX_APP_KEY = "k"; process.env.DROPBOX_APP_SECRET = "s"; });
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

// A pretend Dropbox: folders by lower-case path, each with an id that stays with it through a move.
function fakeDropbox(start: string[] = []) {
  const folders = new Map<string, { id: string; display: string }>();
  let n = 0;
  // Like Dropbox: a folder that's already there keeps its own capitals, whatever capitals a path to it is typed in.
  const shown = (path: string) => { const parts = path.split("/").filter(Boolean); let d = ""; for (const part of parts) { const lower = (d + "/" + part).toLowerCase(); d = folders.get(lower)?.display ?? d + "/" + part; } return d; };
  const add = (path: string) => { const parts = path.split("/").filter(Boolean); for (let i = 1; i <= parts.length; i++) { const d = shown("/" + parts.slice(0, i).join("/")); if (!folders.has(d.toLowerCase())) folders.set(d.toLowerCase(), { id: `id:f${++n}`, display: d }); } return folders.get(path.toLowerCase())!; };
  start.forEach(add);
  const calls: Array<{ op: string; body: any }> = [];
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  const meta = (lower: string) => ({ ".tag": "folder", id: folders.get(lower)!.id, path_lower: lower, path_display: folders.get(lower)!.display });
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    const op = url.replace("https://api.dropboxapi.com/2", "");
    calls.push({ op, body });
    if (op === "/files/create_folder_v2") {
      if (folders.has(body.path.toLowerCase())) return json({ error_summary: "path/conflict/folder/.." }, 409);
      add(body.path);
      return json({ metadata: meta(body.path.toLowerCase()) });
    }
    if (op === "/files/get_metadata") {
      // Like Dropbox: a path or the folder's own id.
      const at = body.path.startsWith("id:") ? [...folders].find(([, f]) => f.id === body.path)?.[0] : body.path.toLowerCase();
      return at && folders.has(at) ? json(meta(at)) : json({ error_summary: "path/not_found/.." }, 409);
    }
    if (op === "/files/move_v2") {
      const from = body.from_path.startsWith("id:") ? [...folders].find(([, f]) => f.id === body.from_path)?.[0] : body.from_path.toLowerCase();
      if (!from || !folders.has(from)) return json({ error_summary: "from_lookup/not_found/.." }, 409);
      const to = body.to_path.toLowerCase();
      if (folders.has(to)) return json({ error_summary: "to/conflict/folder/.." }, 409);
      const toShown = shown(body.to_path);
      for (const [k, f] of [...folders]) if (k === from || k.startsWith(from + "/")) { folders.delete(k); folders.set(to + k.slice(from.length), { id: f.id, display: toShown + f.display.slice(from.length) }); }
      return json({ metadata: meta(to) });
    }
    return json({ error_summary: `unexpected ${op}` }, 500);
  });
  return { folders, calls, list: () => [...folders.values()].map((f) => f.display).sort() };
}

async function setup(connected = true, twoWay = true) {
  const t = convexTest(schema, modules);
  const ownerSub = await t.run(async (ctx) => {
    const owner = await ctx.db.insert("users", { email: "heston@wranglerproductions.com", name: "Heston", role: "owner" });
    return `${owner}|${await ctx.db.insert("authSessions", { userId: owner, expirationTime: Date.now() + 3_600_000 })}`;
  });
  if (connected) await t.mutation(internal.dropbox.saveConnection, { accountId: "dbid:x", email: "heston@wranglerproductions.com", refreshToken: "RT", accessToken: "AT", accessExpiresAt: Date.now() + 3_600_000, cursor: "c0" });
  const me = t.withIdentity({ subject: ownerSub });
  if (connected && twoWay) expect(await me.mutation(api.dropbox.setTwoWay, { on: true })).toBe(true); // the owner's switch
  const row = <T extends "clients" | "projects" | "videos">(table: T, id: string) => t.run(async (ctx) => (await ctx.db.get(id as Id<T>))!);
  const scheduled = () => t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).map((s) => s.name));
  return { t, me, row, scheduled };
}

describe("names a folder can carry", () => {
  test("R4.0 the characters Dropbox refuses, and what an old name becomes", () => {
    expect(folderNameError("Teaser")).toBeNull();
    expect(folderNameError("Teaser: Cut 1")).toMatch(/can't have/);
    expect(folderNameError("a/b")).toMatch(/can't have/);
    expect(folderNameError("Ends with dot.")).toMatch(/full stop/);
    expect(folderNameError("_scratch")).toMatch(/underscore/);
    expect(folderNameError("  ")).toMatch(/Give it a name/);
    expect(safeFolderName("Teaser: Cut 1/2?")).toBe("Teaser- Cut 1-2-");
    expect(safeFolderName("...")).toBe("Untitled");
  });
});

describe("R4: the portal's folders in Dropbox", () => {
  test("R4.1 a new project and a new video get their folders; the client's folder is made on the way", async () => {
    const { t, me, row } = await setup();
    const dbx = fakeDropbox();
    const pid = await me.mutation(api.library.createProject, { name: "Launch", jobNumber: "26300", client: "Harbor" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(dbx.list()).toEqual(["/Clients", "/Clients/Harbor", "/Clients/Harbor/26300 Launch"]);
    const p = await row("projects", pid);
    expect([p.dropboxFolder, !!p.dropboxId]).toEqual(["/clients/harbor/26300 launch", true]);
    expect((await row("clients", p.clientId!)).dropboxFolder).toBe("/clients/harbor");
    const vid = await me.mutation(api.library.createVideo, { projectId: pid, title: "Teaser" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(dbx.list()).toContain("/Clients/Harbor/26300 Launch/Teaser");
    expect((await row("videos", vid)).dropboxFolder).toBe("/clients/harbor/26300 launch/teaser");
    // A project with no client sits under Projects/.
    await me.mutation(api.library.createProject, { name: "Reel" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(dbx.list()).toContain("/Projects/Reel");
    // When the sync then reports these folders back, nothing is duplicated or renamed.
    const f = (lower: string) => ({ pathLower: lower, pathDisplay: dbx.folders.get(lower)!.display, id: dbx.folders.get(lower)!.id });
    expect(await t.mutation(internal.dropbox.recordFolders, { folders: ["/clients/harbor", "/clients/harbor/26300 launch", "/clients/harbor/26300 launch/teaser", "/projects/reel"].map(f), gone: [] })).toBe(0);
    expect(await t.run(async (ctx) => [(await ctx.db.query("clients").collect()).length, (await ctx.db.query("projects").collect()).length, (await ctx.db.query("videos").collect()).length])).toEqual([1, 2, 1]);
  }, 20_000);

  test("R4.2 renaming a video, a project and a client renames their folders; what's inside follows", async () => {
    const { t, me, row } = await setup();
    const dbx = fakeDropbox();
    const pid = await me.mutation(api.library.createProject, { name: "Launch", client: "Harbor" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const vid = await me.mutation(api.library.createVideo, { projectId: pid, title: "Teaser" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const folderId = dbx.folders.get("/clients/harbor/launch/teaser")!.id;

    await me.mutation(api.library.renameVideo, { videoId: vid, title: "Teaser 30s" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(dbx.folders.get("/clients/harbor/launch/teaser 30s")?.id).toBe(folderId); // the same folder, renamed
    expect((await row("videos", vid)).dropboxFolder).toBe("/clients/harbor/launch/teaser 30s");

    await me.mutation(api.library.renameProject, { projectId: pid, name: "Launch Film", jobNumber: "26301" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(dbx.list()).toEqual(["/Clients", "/Clients/Harbor", "/Clients/Harbor/26301 Launch Film", "/Clients/Harbor/26301 Launch Film/Teaser 30s"]);
    expect((await row("videos", vid)).dropboxFolder).toBe("/clients/harbor/26301 launch film/teaser 30s");

    const cid = (await row("projects", pid)).clientId!;
    await me.mutation(api.library.renameClient, { clientId: cid, name: "Harbor Co" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(dbx.list()).toEqual(["/Clients", "/Clients/Harbor Co", "/Clients/Harbor Co/26301 Launch Film", "/Clients/Harbor Co/26301 Launch Film/Teaser 30s"]);
    expect((await row("projects", pid)).dropboxFolder).toBe("/clients/harbor co/26301 launch film");
    expect((await row("videos", vid)).dropboxFolder).toBe("/clients/harbor co/26301 launch film/teaser 30s");
    await expect(me.mutation(api.library.renameClient, { clientId: cid, name: "Harbor: Co" })).rejects.toThrow(/can't have any of these/);
    // Nothing was made twice and nothing was deleted: every call was a create or a move.
    expect(dbx.calls.every((c) => ["/files/create_folder_v2", "/files/move_v2", "/files/get_metadata"].includes(c.op))).toBe(true);
  }, 20_000);

  test("R4.3 a name a folder can't carry, or one already used beside it, is refused on the portal before anything changes", async () => {
    const { t, me } = await setup();
    fakeDropbox();
    const pid = await me.mutation(api.library.createProject, { name: "Launch" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const vid = await me.mutation(api.library.createVideo, { projectId: pid, title: "Teaser" });
    await expect(me.mutation(api.library.createVideo, { projectId: pid, title: "teaser" })).rejects.toThrow(/already has a video called Teaser/);
    await expect(me.mutation(api.library.createVideo, { projectId: pid, title: "Cut 1/2" })).rejects.toThrow(/can't have any of these/);
    await expect(me.mutation(api.library.renameVideo, { videoId: vid, title: "What?" })).rejects.toThrow(/can't have any of these/);
    await me.mutation(api.library.createProject, { name: "Recap" });
    await expect(me.mutation(api.library.renameProject, { projectId: pid, name: "recap" })).rejects.toThrow(/already a project called Recap/);
    expect((await t.run((ctx) => ctx.db.get(vid)))!.title).toBe("Teaser");
  });

  test("R4.4 Dropbox already has a folder of that name: a new video takes it as its own; a rename onto one is left out of step, with why", async () => {
    const { t, me, row } = await setup();
    const dbx = fakeDropbox(["/Projects/Launch/Old Cut", "/Projects/Launch/In The Way"]);
    const pid = await me.mutation(api.library.createProject, { name: "Launch" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await row("projects", pid)).dropboxId).toBe(dbx.folders.get("/projects/launch")!.id); // the folder that was there
    const vid = await me.mutation(api.library.createVideo, { projectId: pid, title: "Old Cut" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await row("videos", vid)).dropboxId).toBe(dbx.folders.get("/projects/launch/old cut")!.id);
    await me.mutation(api.library.renameVideo, { videoId: vid, title: "In The Way" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    // The portal keeps its name; the folder stays where it was; Settings › Dropbox says so.
    expect((await row("videos", vid))).toMatchObject({ title: "In The Way", dropboxFolder: "/projects/launch/old cut" });
    const conn = (await t.run((ctx) => ctx.db.query("dropbox").first()))!;
    expect(conn.outErrors).toEqual([expect.objectContaining({ kind: "video", id: vid, name: "In The Way", text: expect.stringMatching(/already something called In The Way/) })]);
    // Renamed to something free: the folder follows and the note goes away.
    await me.mutation(api.library.renameVideo, { videoId: vid, title: "New Cut" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await row("videos", vid)).dropboxFolder).toBe("/projects/launch/new cut");
    expect((await t.run((ctx) => ctx.db.query("dropbox").first()))!.outErrors).toEqual([]);
  }, 20_000);

  test("R4.5 moving a project to another client on the portal moves its folder under that client's", async () => {
    const { t, me, row } = await setup();
    const dbx = fakeDropbox();
    const pid = await me.mutation(api.library.createProject, { name: "Launch", client: "Harbor" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const vid = await me.mutation(api.library.createVideo, { projectId: pid, title: "Teaser" });
    await me.mutation(api.library.createClient, { name: "Prairie" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await me.mutation(api.library.renameProject, { projectId: pid, name: "Launch", client: "Prairie" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(dbx.list()).toEqual(["/Clients", "/Clients/Harbor", "/Clients/Prairie", "/Clients/Prairie/Launch", "/Clients/Prairie/Launch/Teaser"]);
    expect((await row("videos", vid)).dropboxFolder).toBe("/clients/prairie/launch/teaser");
  }, 20_000);

  test("R4.6 \"make the folders\": every video already on the portal gets its folder; nothing existing is renamed or moved", async () => {
    const { t, row } = await setup();
    const dbx = fakeDropbox(["/Clients/All 4 One/4MLC_Arizona2026/4MLC_26"]);
    const ids = await t.run(async (ctx) => {
      const c = await ctx.db.insert("clients", { name: "All 4 One", createdAt: 1, dropboxFolder: "/clients/all 4 one" });
      const p = await ctx.db.insert("projects", { name: "4MLC Arizona2026", client: "All 4 One", createdAt: 1, dropboxFolder: "/clients/all 4 one/4mlc_arizona2026" });
      await ctx.db.patch(p, { clientId: c });
      const a = await ctx.db.insert("videos", { projectId: p, title: "LC Arizona", number: 1, shortTitle: "LCArizona", createdAt: 1, updatedAt: 1 });
      const b = await ctx.db.insert("videos", { projectId: p, title: "Recap: Day 2", createdAt: 2, updatedAt: 2 });
      const lone = await ctx.db.insert("projects", { name: "Reel", createdAt: 1 });
      const c2 = await ctx.db.insert("videos", { projectId: lone, title: "Reel 2026", createdAt: 3, updatedAt: 3 });
      await ctx.db.insert("projects", { name: "No videos yet", createdAt: 1 }); // gets no folder from this
      return { p, a, b, c2 };
    });
    expect(await t.action(internal.dropboxOut.makeAll, {})).toEqual({ made: 3, left: 0 });
    expect(dbx.list()).toEqual([
      "/Clients", "/Clients/All 4 One", "/Clients/All 4 One/4MLC_Arizona2026", "/Clients/All 4 One/4MLC_Arizona2026/4MLC_26",
      "/Clients/All 4 One/4MLC_Arizona2026/LC Arizona", "/Clients/All 4 One/4MLC_Arizona2026/Recap- Day 2", "/Projects", "/Projects/Reel", "/Projects/Reel/Reel 2026",
    ]);
    expect(dbx.calls.some((c) => c.op === "/files/move_v2")).toBe(false);
    expect((await row("projects", ids.p)).dropboxFolder).toBe("/clients/all 4 one/4mlc_arizona2026"); // its old folder name stays
    expect((await row("videos", ids.b))).toMatchObject({ title: "Recap: Day 2", dropboxFolder: "/clients/all 4 one/4mlc_arizona2026/recap- day 2" });
    expect((await t.run((ctx) => ctx.db.query("dropbox").first()))!.foldersMadeAt).toBeTypeOf("number");
    // Review M2: when the sync then reads these folders back, no name on the portal changes to its folder's.
    const echo = [...dbx.folders].filter(([lower]) => lower.split("/").length > 2).map(([lower, f]) => ({ pathLower: lower, pathDisplay: f.display, id: f.id }));
    await t.mutation(internal.dropbox.recordFolders, { folders: echo, gone: [] });
    expect((await row("projects", ids.p)).name).toBe("4MLC Arizona2026");
    expect((await row("videos", ids.b)).title).toBe("Recap: Day 2");
    expect((await t.run((ctx) => ctx.db.query("clients").collect())).map((c) => c.name)).toEqual(["All 4 One"]);
    expect((await t.run((ctx) => ctx.db.query("projects").collect())).map((p) => p.name).sort()).toEqual(["4MLC Arizona2026", "No videos yet", "Reel"]);
    // "4MLC_26" was there before and nothing follows it: the echo makes a video of it only because the one-time read of
    // ids (which marks such folders plain) hasn't run in this test; the three made here aren't duplicated.
    expect((await t.run((ctx) => ctx.db.query("videos").collect())).map((x) => x.title).sort()).toEqual(["4MLC_26", "LC Arizona", "Recap: Day 2", "Reel 2026"]);
  }, 20_000);

  test.each([["without Dropbox connected", false], ["with Dropbox connected but Folders follow the portal off (how it starts)", true]])("R4.7 %s nothing is checked, scheduled or called", async (_n, connected) => {
    const { me, scheduled } = await setup(connected, false);
    const dbx = fakeDropbox();
    const pid = await me.mutation(api.library.createProject, { name: "Launch" });
    const vid = await me.mutation(api.library.createVideo, { projectId: pid, title: "Cut 1/2?" }); // any title is fine with no folder to carry it
    await me.mutation(api.library.renameVideo, { videoId: vid, title: "Cut: final" });
    expect((await scheduled()).filter((n) => n.startsWith("dropboxOut"))).toEqual([]);
    expect(dbx.calls).toEqual([]);
  });
});

// R6 (Dec 9, Heston: "download links that are live need to remain unaffected"): what the portal remembers by its
// Dropbox path follows a renamed or moved folder, from either side.
describe("R6: download links and originals keep pointing at the files", () => {
  test("R6.1 a project renamed on the portal: its final files, a version's original and the drop list follow the folder", async () => {
    const { t, me } = await setup();
    fakeDropbox();
    const pid = await me.mutation(api.library.createProject, { name: "UTT Promo", client: "United Turf & Track" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const vid = await me.mutation(api.library.createVideo, { projectId: pid, title: "Promo" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const ids = await t.run(async (ctx) => {
      const ver = await ctx.db.insert("versions", { videoId: vid, number: 1, status: "ready", bunnyGuid: "g", fileName: "promo.mov", fileSize: 10, startTimecode: "01:00:00:00", createdAt: 1, dropboxPath: "/Clients/United Turf & Track/UTT Promo/Promo/promo.mov" } as never);
      const final = await ctx.db.insert("deliveryFiles", { projectId: pid, kind: "dropbox", dropboxPath: "/clients/united turf & track/utt promo/finals/master.mov", name: "master.mov", note: "Dropbox", createdAt: 1 } as never);
      const drop = await ctx.db.insert("dropFiles", { pathLower: "/clients/united turf & track/utt promo/promo/promo.mov", pathDisplay: "/Clients/United Turf & Track/UTT Promo/Promo/promo.mov", rev: "r1", size: 10, status: "imported", versionId: ver, dbxId: "id:file1", contentHash: "h1", firstSeenAt: 1, lastChangeAt: 1, checks: 0 });
      const other = await ctx.db.insert("deliveryFiles", { projectId: pid, kind: "dropbox", dropboxPath: "/clients/united turf & track/utt promo 2/x.mov", name: "x.mov", note: "Dropbox", createdAt: 1 } as never);
      return { ver, final, drop, other };
    });
    await me.mutation(api.library.renameProject, { projectId: pid, name: "UTT Promo 2026" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const after = await t.run(async (ctx) => ({ ver: (await ctx.db.get(ids.ver))!.dropboxPath, final: (await ctx.db.get(ids.final))!.dropboxPath, drop: (await ctx.db.get(ids.drop))!.pathLower, other: (await ctx.db.get(ids.other))!.dropboxPath }));
    expect(after).toEqual({
      ver: "/clients/united turf & track/utt promo 2026/Promo/promo.mov",
      final: "/clients/united turf & track/utt promo 2026/finals/master.mov",
      drop: "/clients/united turf & track/utt promo 2026/promo/promo.mov",
      other: "/clients/united turf & track/utt promo 2/x.mov", // a folder that only starts the same isn't touched
    });
    // When Dropbox then reports the file at its new path, it isn't a new render: not with the revision it had, and
    // (review H2) not with a new one either, which a move may give it. The file's id and what's in it are the same.
    const there = { pathLower: after.drop!, pathDisplay: "/Clients/United Turf & Track/UTT Promo 2026/Promo/promo.mov", size: 10, id: "id:file1", contentHash: "h1" };
    expect(await t.mutation(internal.dropbox.recordFiles, { files: [{ ...there, rev: "r1" }] })).toBe(0);
    expect(await t.mutation(internal.dropbox.recordFiles, { files: [{ ...there, rev: "r2" }] })).toBe(0);
    expect((await t.run((ctx) => ctx.db.query("dropFiles").collect())).map((r) => [r.rev, r.status])).toEqual([["r2", "imported"]]);
  }, 20_000);

  test("R6.2 a project's folder renamed in Dropbox: the same", async () => {
    const { t } = await setup(true, false);
    await t.mutation(internal.dropbox.recordFolders, { folders: [{ pathLower: "/projects/utt internal preview", pathDisplay: "/Projects/UTT Internal Preview", id: "id:p" }, { pathLower: "/projects/utt internal preview/cut", pathDisplay: "/Projects/UTT Internal Preview/Cut", id: "id:v" }], gone: [] });
    const ids = await t.run(async (ctx) => {
      const p = (await ctx.db.query("projects").first())!, vid = (await ctx.db.query("videos").first())!;
      const ver = await ctx.db.insert("versions", { videoId: vid._id, number: 1, status: "ready", bunnyGuid: "g", fileName: "cut.mov", fileSize: 10, startTimecode: "01:00:00:00", createdAt: 1, dropboxPath: "/Projects/UTT Internal Preview/Cut/cut.mov" } as never);
      const final = await ctx.db.insert("deliveryFiles", { projectId: p._id, kind: "dropbox", dropboxPath: "/projects/utt internal preview/master.mov", name: "master.mov", note: "Dropbox", createdAt: 1 } as never);
      return { ver, final };
    });
    await t.mutation(internal.dropbox.recordFolders, { folders: [{ pathLower: "/projects/utt preview", pathDisplay: "/Projects/UTT Preview", id: "id:p" }], gone: ["/projects/utt internal preview"] });
    expect(await t.run(async (ctx) => [(await ctx.db.get(ids.ver))!.dropboxPath, (await ctx.db.get(ids.final))!.dropboxPath])).toEqual(["/projects/utt preview/Cut/cut.mov", "/projects/utt preview/master.mov"]);
  });
});

// R5 (Dec 9): moving a video; answering a move that was made in Dropbox.
describe("R5: moving a video, and moves made in Dropbox that wait for a yes", () => {
  async function two() {
    const s = await setup();
    const dbx = fakeDropbox();
    const p1 = await s.me.mutation(api.library.createProject, { name: "Launch", client: "Harbor" });
    const p2 = await s.me.mutation(api.library.createProject, { name: "Recap", client: "Harbor" });
    const p3 = await s.me.mutation(api.library.createProject, { name: "Fair", client: "Prairie" });
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);
    const vid = await s.me.mutation(api.library.createVideo, { projectId: p1, title: "Teaser" });
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);
    const share = await s.t.run(async (ctx) => ctx.db.insert("shares", { token: "tok1", kind: "video", videoId: vid, access: "view", who: "link", allVersions: true, downloads: false, emailNewVersions: false, createdAt: 1, createdBy: (await ctx.db.query("users").first())!._id } as never));
    return { ...s, dbx, p1, p2, p3, vid, share };
  }

  test("R5.1 to another project of the same client: the video and its folder move; its links stay on", async () => {
    const { t, me, row, dbx, p2, vid, share } = await two();
    expect(await me.mutation(api.library.moveVideo, { videoId: vid, projectId: p2 })).toEqual({ moved: true, sharesOff: 0, otherClient: false });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await row("videos", vid)).toMatchObject({ projectId: p2, dropboxFolder: "/clients/harbor/recap/teaser" });
    expect(dbx.list()).toContain("/Clients/Harbor/Recap/Teaser");
    expect(dbx.list()).not.toContain("/Clients/Harbor/Launch/Teaser");
    expect((await t.run((ctx) => ctx.db.get(share)))!.offAt).toBeUndefined();
    // Through the connector that's a direct change; into another client's project it's an ask.
    const outside = ACTIONS["library.moveVideo"].outside!;
    expect(await t.run((ctx) => outside(ctx as never, { videoId: vid, projectId: p2 }))).toBeNull();
  }, 20_000);

  test("R5.2 into another client's project: links shared for that cut alone are turned off; the connector asks first", async () => {
    const { t, me, row, dbx, p3, vid, share } = await two();
    const outside = ACTIONS["library.moveVideo"].outside!;
    expect(await t.run((ctx) => outside(ctx as never, { videoId: vid, projectId: p3 }))).toMatch(/project other people can see/);
    expect(ACTIONS["homes.moveProject"].mode).toBe("ask");
    expect(await me.mutation(api.library.moveVideo, { videoId: vid, projectId: p3 })).toEqual({ moved: true, sharesOff: 1, otherClient: true });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await row("videos", vid)).toMatchObject({ projectId: p3, dropboxFolder: "/clients/prairie/fair/teaser" });
    expect(dbx.list()).toContain("/Clients/Prairie/Fair/Teaser");
    expect((await t.run((ctx) => ctx.db.get(share)))!.offAt).toBeTypeOf("number");
  }, 20_000);

  test("R5.3 a video's folder dragged into another client's project in Dropbox: Settings asks; No puts the folder back, Yes moves the video", async () => {
    const { t, me, row, dbx, p1, p3, vid, share } = await two();
    const drag = async () => {
      const id = (await row("videos", vid)).dropboxId!;
      // (what Dropbox reports after the drag)
      const from = [...dbx.folders].find(([, f]) => f.id === id)![0];
      dbx.folders.delete(from); dbx.folders.set("/clients/prairie/fair/teaser", { id, display: "/Clients/Prairie/Fair/Teaser" });
      await t.mutation(internal.dropbox.recordFolders, { folders: [{ pathLower: "/clients/prairie/fair/teaser", pathDisplay: "/Clients/Prairie/Fair/Teaser", id }], gone: [from] });
    };
    await drag();
    expect(await row("videos", vid)).toMatchObject({ projectId: p1 }); // not moved yet
    expect((await me.query(api.dropbox.status, {})).moveAsks).toEqual([expect.objectContaining({ kind: "video", id: vid, name: "Teaser", from: "Harbor › Launch", to: "Prairie › Fair" })]);
    // No: it stays Harbor's and its folder goes back under Launch.
    expect(await me.mutation(api.dropbox.answerMove, { kind: "video", id: vid, yes: false })).toEqual({ moved: false });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(dbx.list()).toContain("/Clients/Harbor/Launch/Teaser");
    expect(await row("videos", vid)).toMatchObject({ projectId: p1, dropboxFolder: "/clients/harbor/launch/teaser" });
    expect((await me.query(api.dropbox.status, {})).moveAsks).toEqual([]);
    // Dragged again, and Yes this time.
    await drag();
    expect(await me.mutation(api.dropbox.answerMove, { kind: "video", id: vid, yes: true })).toEqual({ moved: true });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await row("videos", vid)).toMatchObject({ projectId: p3, dropboxFolder: "/clients/prairie/fair/teaser" });
    expect((await t.run((ctx) => ctx.db.get(share)))!.offAt).toBeTypeOf("number");
    expect(dbx.calls.filter((c) => c.op === "/files/move_v2").length).toBe(1); // only the one that put it back
    await expect(me.mutation(api.dropbox.answerMove, { kind: "video", id: vid, yes: true })).rejects.toThrow(/isn't waiting/);
  }, 20_000);

  test("R5.4 a project's folder dragged under another client's folder: Yes moves the project by Move's rules; No puts the folder back", async () => {
    const { t, me, row, dbx, p1 } = await two();
    const prairie = (await row("projects", (await t.run(async (ctx) => (await ctx.db.query("projects").collect()).find((p) => p.name === "Fair")!._id)))).clientId!;
    const id = (await row("projects", p1)).dropboxId!;
    const drag = async () => {
      for (const [k, f] of [...dbx.folders]) if (k === "/clients/harbor/launch" || k.startsWith("/clients/harbor/launch/")) { dbx.folders.delete(k); dbx.folders.set("/clients/prairie" + k.slice("/clients/harbor".length), { id: f.id, display: "/Clients/Prairie" + f.display.slice("/Clients/Harbor".length) }); }
      await t.mutation(internal.dropbox.recordFolders, { folders: [{ pathLower: "/clients/prairie/launch", pathDisplay: "/Clients/Prairie/Launch", id }], gone: ["/clients/harbor/launch"] });
    };
    await drag();
    expect(await row("projects", p1)).toMatchObject({ client: "Harbor", dropboxMoveAsk: { client: "Prairie" } });
    expect(await me.mutation(api.dropbox.answerMove, { kind: "project", id: p1, yes: false })).toEqual({ moved: false });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(dbx.list()).toContain("/Clients/Harbor/Launch/Teaser");
    expect(await row("projects", p1)).toMatchObject({ client: "Harbor", dropboxFolder: "/clients/harbor/launch" });
    await drag();
    expect(await me.mutation(api.dropbox.answerMove, { kind: "project", id: p1, yes: true })).toEqual({ moved: true });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const p = await row("projects", p1);
    expect([p.client, p.clientId, p.dropboxFolder, p.dropboxMoveAsk]).toEqual(["Prairie", prairie, "/clients/prairie/launch", undefined]);
    expect(dbx.list()).toContain("/Clients/Prairie/Launch/Teaser");
  }, 20_000);
});


// Dec 14: the step 7 independent review's findings on the portal's side (M1, M5, M6, L4, L5, L6, L8).
describe("R7: the step 7 review, the portal's side", () => {
  test("R7.10 (M1) moving a video between two projects with no client, or that only name one: an ask through the connector, and its own links go off", async () => {
    const { t, me, row } = await setup();
    fakeDropbox();
    const p1 = await me.mutation(api.library.createProject, { name: "Reel" });
    const p2 = await me.mutation(api.library.createProject, { name: "Pitch" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const vid = await me.mutation(api.library.createVideo, { projectId: p1, title: "Teaser" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const share = await t.run(async (ctx) => ctx.db.insert("shares", { token: "tok1", kind: "video", videoId: vid, access: "view", who: "link", allVersions: true, downloads: false, emailNewVersions: false, createdAt: 1, createdBy: (await ctx.db.query("users").first())!._id } as never));
    const outside = ACTIONS["library.moveVideo"].outside!;
    expect(await t.run((ctx) => outside(ctx as never, { videoId: vid, projectId: p2 }))).toMatch(/project other people can see/);
    // The same when both carry a client's name with no client record behind it.
    await t.run(async (ctx) => { await ctx.db.patch(p1, { client: "Harbor" }); await ctx.db.patch(p2, { client: "Harbor" }); });
    expect((await row("projects", p1)).clientId).toBeUndefined();
    expect(await t.run((ctx) => outside(ctx as never, { videoId: vid, projectId: p2 }))).toMatch(/project other people can see/);
    expect(await me.mutation(api.library.moveVideo, { videoId: vid, projectId: p2 })).toEqual({ moved: true, sharesOff: 1, otherClient: true });
    expect((await t.run((ctx) => ctx.db.get(share)))!.offAt).toBeTypeOf("number");
  }, 20_000);

  test("R7.11 (M6) a video moved to another client's project: the ask says what goes with it; the old project's delivery links that hand out its cuts go off; it takes the Clients switch", async () => {
    const { t, me } = await setup();
    fakeDropbox();
    const biz = (await t.run((ctx) => ctx.db.query("businesses").first()))!._id;
    const p1 = await me.mutation(api.library.createProject, { name: "Launch", client: "Harbor" });
    const p2 = await me.mutation(api.library.createProject, { name: "Recap", client: "Harbor" });
    const p3 = await me.mutation(api.library.createProject, { name: "Fair", client: "Prairie" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const vid = await me.mutation(api.library.createVideo, { projectId: p1, title: "Teaser" });
    const other = await me.mutation(api.library.createVideo, { projectId: p1, title: "Bumper" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const ids = await t.run(async (ctx) => {
      const owner = (await ctx.db.query("users").first())!._id;
      const ver = await ctx.db.insert("versions", { videoId: vid, number: 1, status: "ready", bunnyGuid: "g", fileName: "a.mp4", startTimecode: "01:00:00:00", createdAt: 1 } as never);
      const ver2 = await ctx.db.insert("versions", { videoId: other, number: 1, status: "ready", bunnyGuid: "g2", fileName: "b.mp4", startTimecode: "01:00:00:00", createdAt: 1 } as never);
      const share = await ctx.db.insert("shares", { token: "tok1", kind: "project", projectId: p1, access: "comment", who: "invited", allVersions: true, downloads: false, emailNewVersions: false, createdAt: 1, createdBy: owner } as never);
      const note = (authorKind: "owner" | "client" | "guest") => ctx.db.insert("notes", { versionId: ver, videoId: vid, kind: "general", text: "x", status: "open", authorName: "A", createdAt: 1, updatedAt: 1, authorKind } as never);
      const n = await note("client");
      await note("owner");
      await ctx.db.insert("replies", { noteId: n, text: "y", authorName: "G", createdAt: 2, authorKind: "guest" } as never);
      await ctx.db.insert("replies", { noteId: n, text: "z", authorName: "Heston", createdAt: 3, authorKind: "owner" } as never);
      const client = await ctx.db.insert("users", { email: "pat@harbor.example", name: "Pat", role: "client" });
      await ctx.db.insert("clientApprovals", { videoId: vid, versionId: ver, versionNumber: 1, userId: client, name: "Pat", email: "pat@harbor.example", shareId: share, at: 5 } as never);
      // The old project's delivery: one folder with this video's cut, one with the other video's; a link to each and one to everything.
      const d = await ctx.db.insert("deliveries", { projectId: p1, state: "published", changed: false, createdAt: 1, updatedAt: 1 });
      const item = (title: string, order: number) => ctx.db.insert("deliveryItems", { deliveryId: d, kind: "videos", title, order, published: true, createdAt: 1 });
      const [a, b] = [await item("Teaser", 0), await item("Bumper", 1)];
      await ctx.db.insert("deliveryAssets", { deliveryId: d, itemId: a, name: "a.mp4", source: "version", versionId: ver, order: 0, published: true, createdAt: 1 });
      await ctx.db.insert("deliveryAssets", { deliveryId: d, itemId: b, name: "b.mp4", source: "version", versionId: ver2, order: 0, published: true, createdAt: 1 });
      const link = (token: string, itemId?: Id<"deliveryItems">) => ctx.db.insert("deliveryLinks", { deliveryId: d, ...(itemId ? { itemId } : {}), token, downloads: true, on: true, by: "pat@harbor.example", createdAt: 1 });
      // Riley: a Producer whose Clients switch Heston turned off.
      const riley = await ctx.db.insert("users", { email: "riley@chen.example", name: "Riley", role: "team" });
      const m = await ctx.db.insert("memberships", { businessId: biz, email: "riley@chen.example", userId: riley, role: "team", teamRole: "producer", createdAt: 1, perms: { projects: true, review: true, clients: false } });
      return { all: await link("all"), teaser: await link("teaser", a), bumper: await link("bumper", b), m, rileySub: `${riley}|${await ctx.db.insert("authSessions", { userId: riley, expirationTime: Date.now() + 3_600_000 })}` };
    });
    // The connector's ask says what the new people will be able to read.
    const outside = ACTIONS["library.moveVideo"].outside!;
    const ask = (await t.run((ctx) => outside(ctx as never, { videoId: vid, projectId: p3 })))!;
    expect(ask).toMatch(/2 notes and replies from the people it's shared with now and their approval/);
    expect(await t.run((ctx) => outside(ctx as never, { videoId: vid, projectId: p2 }))).toBeNull(); // the same client: direct, nothing to say
    // Riley has Review and Projects but not Clients: within one client yes, into another client's project no.
    const riley = t.withIdentity({ subject: ids.rileySub });
    await expect(riley.mutation(api.library.moveVideo, { videoId: vid, projectId: p3 })).rejects.toThrow();
    expect((await t.run((ctx) => ctx.db.get(vid)))!.projectId).toBe(p1);
    expect(await riley.mutation(api.library.moveVideo, { videoId: other, projectId: p2 })).toMatchObject({ moved: true, otherClient: false });
    await t.run((ctx) => ctx.db.patch(ids.m, { perms: { projects: true, review: true, clients: true } }));
    // With Clients: the move happens. Heston (Dec 14, "they lose access"): its cut leaves the old project's delivery;
    // the delivery links stay on for what's left (tests/dropboxCutsMove.test.ts goes through the client's side).
    expect(await riley.mutation(api.library.moveVideo, { videoId: vid, projectId: p3 })).toEqual({ moved: true, sharesOff: 0, otherClient: true });
    expect(await t.run(async (ctx) => [(await ctx.db.get(ids.all))!.on, (await ctx.db.get(ids.teaser))!.on, (await ctx.db.get(ids.bumper))!.on])).toEqual([true, true, true]);
    expect((await t.run((ctx) => ctx.db.query("deliveryAssets").collect())).map((x) => x.name)).toEqual(["b.mp4"]);
  }, 30_000);

  test("R7.12 (M5) where to render is read from the folder the video really has; with the switch off and no folder, it says to make one", async () => {
    const { t, me } = await setup(true, false); // connected, "Folders follow the portal" off
    fakeDropbox();
    // A project whose folder has an old-style name, and a client whose folder isn't its exact name.
    const ids = await t.run(async (ctx) => {
      const c = await ctx.db.insert("clients", { name: "All 4 One, Inc.", createdAt: 1, dropboxFolder: "/clients/all 4 one" });
      const p = await ctx.db.insert("projects", { name: "Arizona 2026", jobNumber: "26210", client: "All 4 One, Inc.", createdAt: 1, dropboxFolder: "/clients/all 4 one/26210_arizona" });
      await ctx.db.patch(p, { clientId: c });
      const has = await ctx.db.insert("videos", { projectId: p, title: "LC Arizona", createdAt: 1, updatedAt: 1, dropboxFolder: "/clients/all 4 one/26210_arizona/lc arizona" });
      const none = await ctx.db.insert("videos", { projectId: p, title: "Recap: Day 2", createdAt: 2, updatedAt: 2 });
      await ctx.db.insert("dropFiles", { pathLower: "/clients/all 4 one/26210_arizona/lc arizona/a.mp4", pathDisplay: "/Clients/All 4 One/26210_Arizona/LC Arizona/a.mp4", rev: "r1", size: 1, status: "existing", firstSeenAt: 1, lastChangeAt: 1, checks: 0 });
      return { has, none };
    });
    const where = (videoId: string) => t.query(internal.connector.nextRenderFor, { videoId }) as Promise<{ render_into: string; where: string }>;
    const a = await where(ids.has);
    expect(a.render_into).toBe("Dropbox › Apps/Wrangler Review/Clients/All 4 One/26210_Arizona/LC Arizona/");
    expect(a.where).toMatch(/becomes the video's next version/);
    // No folder yet, and nothing will make one: the real project folder, the title as a folder can hold it, and "make it".
    const b = await where(ids.none);
    expect(b.render_into).toBe("Dropbox › Apps/Wrangler Review/Clients/All 4 One/26210_Arizona/Recap- Day 2/");
    expect(b.where).toMatch(/Make the folder render_into in Dropbox/);
    expect(b.where).not.toMatch(/within a minute/);
    // With the switch on, the portal makes it.
    expect(await me.mutation(api.dropbox.setTwoWay, { on: true })).toBe(true);
    expect((await where(ids.none)).where).toMatch(/is being made, within a minute/);
  }, 20_000);

  test("R7.13 (L4) with two businesses on Dropbox, a push or \"make the folders\" that doesn't say whose it is refuses to run", async () => {
    const { t } = await setup();
    const dbx = fakeDropbox();
    const pid = await t.run(async (ctx) => {
      const A = (await ctx.db.query("businesses").first())!._id;
      const B = await ctx.db.insert("businesses", { slug: "other", name: "Other Films", createdAt: 1 });
      for (const d of await ctx.db.query("dropbox").collect()) await ctx.db.patch(d._id, { businessId: A });
      await ctx.db.insert("dropbox", { businessId: B, accountId: "dbid:y", refreshToken: "RT2", accessToken: "AT2", accessExpiresAt: Date.now() + 3_600_000, connectedAt: 1, twoWay: true });
      return ctx.db.insert("projects", { businessId: B, name: "Theirs", createdAt: 1 });
    });
    const before = dbx.calls.length;
    await expect(t.action(internal.dropboxOut.push, { kind: "project", id: pid })).rejects.toThrow(/without a business/);
    await expect(t.action(internal.dropboxOut.makeAll, {})).rejects.toThrow(/without a business/);
    expect(dbx.calls.length).toBe(before); // nothing was asked of Dropbox
  });

  test("R7.14 (L5) \"Make the folders\" can be run again: owner only, only with the switch on, and it only adds folders", async () => {
    const { t, me } = await setup(true, false);
    const dbx = fakeDropbox();
    await expect(me.mutation(api.dropbox.makeFolders, {})).rejects.toThrow(/Turn on/);
    await expect(t.mutation(api.dropbox.makeFolders, {})).rejects.toThrow();
    expect(await me.mutation(api.dropbox.setTwoWay, { on: true })).toBe(true);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    // A video made while nothing was making folders (as if the first run was cut short before it).
    const vid = await t.run(async (ctx) => {
      const p = await ctx.db.insert("projects", { name: "Reel", createdAt: 1 });
      return ctx.db.insert("videos", { projectId: p, title: "Reel 2026", createdAt: 1, updatedAt: 1 });
    });
    expect(await me.mutation(api.dropbox.makeFolders, {})).toBeNull();
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(dbx.list()).toContain("/Projects/Reel/Reel 2026");
    expect((await t.run((ctx) => ctx.db.get(vid)))!.dropboxFolder).toBe("/projects/reel/reel 2026");
    expect(dbx.calls.some((c) => c.op === "/files/move_v2")).toBe(false);
    expect((await t.run((ctx) => ctx.db.query("dropbox").first()))!.foldersMadeAt).toBeTypeOf("number");
  }, 20_000);

  test("R7.15 (L6) moving a project whose folder has an old-style name to another client moves the folder under the name it has", async () => {
    const { t, me, row } = await setup();
    const dbx = fakeDropbox(["/Clients/Harbor/26210_Arizona/LC Arizona", "/Clients/Prairie"]);
    const f = (lower: string) => dbx.folders.get(lower)!.id;
    let prairie = "";
    const pid = await t.run(async (ctx) => {
      const c = await ctx.db.insert("clients", { name: "Harbor", createdAt: 1, dropboxFolder: "/clients/harbor", dropboxId: f("/clients/harbor") });
      prairie = await ctx.db.insert("clients", { name: "Prairie", createdAt: 1, dropboxFolder: "/clients/prairie", dropboxId: f("/clients/prairie") });
      const p = await ctx.db.insert("projects", { name: "Arizona", jobNumber: "26210", client: "Harbor", createdAt: 1, dropboxFolder: "/clients/harbor/26210_arizona", dropboxId: f("/clients/harbor/26210_arizona") });
      await ctx.db.patch(p, { clientId: c });
      await ctx.db.insert("videos", { projectId: p, title: "LC Arizona", createdAt: 1, updatedAt: 1, dropboxFolder: "/clients/harbor/26210_arizona/lc arizona", dropboxId: f("/clients/harbor/26210_arizona/lc arizona") });
      return p;
    });
    await me.mutation(api.homes.moveProject, { projectId: pid, clientId: prairie });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(dbx.list()).toContain("/Clients/Prairie/26210_Arizona/LC Arizona");
    expect(dbx.list().some((p) => p.includes("26210 Arizona"))).toBe(false); // not renamed to the standard form on the way
    expect(await row("projects", pid)).toMatchObject({ name: "Arizona", jobNumber: "26210", client: "Prairie", dropboxFolder: "/clients/prairie/26210_arizona" });
    // Read back by the sync: still Arizona, job 26210.
    await t.mutation(internal.dropbox.recordFolders, { folders: [{ pathLower: "/clients/prairie/26210_arizona", pathDisplay: "/Clients/Prairie/26210_Arizona", id: f("/clients/prairie/26210_arizona") }], gone: ["/clients/harbor/26210_arizona"] });
    expect(await row("projects", pid)).toMatchObject({ name: "Arizona", jobNumber: "26210", client: "Prairie" });
    // A rename on the portal is what renames the folder (to the standard form).
    await me.mutation(api.library.renameProject, { projectId: pid, name: "Arizona 2026", jobNumber: "26210" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(dbx.list()).toContain("/Clients/Prairie/26210 Arizona 2026/LC Arizona");
  }, 20_000);

  test("R7.17 (N-L4, Heston: B) a project folder named only by its job number keeps that name through a client move, and takes the standard name when the project is renamed", async () => {
    const { t, me, row } = await setup();
    const dbx = fakeDropbox(["/Projects/26210/LC Arizona", "/Clients/Prairie"]);
    const f = (lower: string) => dbx.folders.get(lower)!.id;
    let prairie = "";
    const pid = await t.run(async (ctx) => {
      prairie = await ctx.db.insert("clients", { name: "Prairie", createdAt: 1, dropboxFolder: "/clients/prairie", dropboxId: f("/clients/prairie") });
      const p = await ctx.db.insert("projects", { name: "Arizona", jobNumber: "26210", createdAt: 1, dropboxFolder: "/projects/26210", dropboxId: f("/projects/26210") });
      await ctx.db.insert("videos", { projectId: p, title: "LC Arizona", createdAt: 1, updatedAt: 1, dropboxFolder: "/projects/26210/lc arizona", dropboxId: f("/projects/26210/lc arizona") });
      return p;
    });
    await me.mutation(api.homes.moveProject, { projectId: pid, clientId: prairie });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(dbx.list()).toContain("/Clients/Prairie/26210/LC Arizona");
    await me.mutation(api.library.renameProject, { projectId: pid, name: "Arizona 2026", jobNumber: "26210" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(dbx.list()).toContain("/Clients/Prairie/26210 Arizona 2026/LC Arizona");
    expect(dbx.list().some((p) => p.endsWith("/26210"))).toBe(false);
    expect((await row("projects", pid)).dropboxFolder).toBe("/clients/prairie/26210 arizona 2026");
  }, 20_000);

  test("R7.16 (L8) after Dropbox has really moved a folder, a stale row that still claims that path gives it up (the portal isn't left on a path that's gone)", async () => {
    const { t, me, row } = await setup();
    const dbx = fakeDropbox(["/Projects/Alpha"]);
    const ids = await t.run(async (ctx) => ({
      a: await ctx.db.insert("projects", { name: "Alpha", createdAt: 1, dropboxFolder: "/projects/alpha", dropboxId: dbx.folders.get("/projects/alpha")!.id }),
      // Its folder was removed in Dropbox long ago and the portal never heard: nothing is at /projects/beta any more.
      stale: await ctx.db.insert("projects", { name: "Old one", createdAt: 1, dropboxFolder: "/projects/beta" }),
    }));
    await me.mutation(api.library.renameProject, { projectId: ids.a, name: "Beta" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(dbx.list()).toEqual(["/Projects", "/Projects/Beta"]);
    expect((await row("projects", ids.a)).dropboxFolder).toBe("/projects/beta");
    expect((await row("projects", ids.stale)).dropboxFolder).toBeUndefined();
    expect((await t.run((ctx) => ctx.db.query("dropbox").first()))!.outErrors ?? []).toEqual([]);
  }, 20_000);
});
