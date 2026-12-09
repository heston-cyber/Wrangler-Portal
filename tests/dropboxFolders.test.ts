// C7 (Oct 24): folders make projects. Clients/<Client>/<Project>/ and Projects/<Project>/ in the drop folder make
// clients and projects the minute they appear; a renamed folder renames; a deleted folder deletes nothing. A flagged
// render in a project folder can be registered and imported in one go (the Dropbox file keeps its name).
import { convexTest } from "convex-test";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";
import { folderPlace, projectFolderOf } from "../convex/lib/dropboxPath";
import type { Id } from "../convex/_generated/dataModel";

const modules = import.meta.glob("../convex/**/*.ts");
beforeAll(() => { process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com"; });

const F = (display: string) => ({ pathLower: display.toLowerCase(), pathDisplay: display });

describe("what a folder means", () => {
  test("Clients/ and Projects/ are read; the rest of the top level is left alone", () => {
    expect(folderPlace("/clients/floor trader", "/Clients/Floor Trader")).toEqual({ kind: "client", client: "Floor Trader", folder: "/clients/floor trader" });
    expect(folderPlace("/clients/floor trader/backrooms", "/Clients/Floor Trader/Backrooms")).toEqual({ kind: "project", client: "Floor Trader", project: "Backrooms", folder: "/clients/floor trader/backrooms", clientFolder: "/clients/floor trader" });
    expect(folderPlace("/projects/26122 spirit days", "/Projects/26122 Spirit Days")).toEqual({ kind: "project", project: "26122 Spirit Days", folder: "/projects/26122 spirit days" });
    expect(folderPlace("/clients", "/Clients")).toBeNull();
    expect(folderPlace("/floor trader/backrooms", "/Floor Trader/Backrooms")).toBeNull();
    expect(folderPlace("/_tests/r1", "/_tests/r1")).toBeNull();
    // Deeper folders are the editor's own tidiness.
    expect(folderPlace("/clients/floor trader/backrooms/renders", "/Clients/Floor Trader/Backrooms/renders")).toEqual(expect.objectContaining({ kind: "project", project: "Backrooms" }));
  });
  test("the project folder a file sits in", () => {
    expect(projectFolderOf("/clients/floor trader/backrooms/renders/00009_Backrooms_v1.mp4", "/Clients/Floor Trader/Backrooms/renders/00009_Backrooms_v1.mp4")?.folder).toBe("/clients/floor trader/backrooms");
    expect(projectFolderOf("/projects/spirit days/00010_x_v1.mp4", "/Projects/Spirit Days/00010_x_v1.mp4")?.project).toBe("Spirit Days");
    expect(projectFolderOf("/projects/00010_x_v1.mp4", "/Projects/00010_x_v1.mp4")).toBeNull(); // not inside a project folder
    expect(projectFolderOf("/clients/floor trader/00010_x_v1.mp4", "/Clients/Floor Trader/00010_x_v1.mp4")).toBeNull();
    expect(projectFolderOf("/misc/x/00010_x_v1.mp4", "/misc/x/00010_x_v1.mp4")).toBeNull();
  });
});

async function setup() {
  const t = convexTest(schema, modules);
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
  const ownerSub = await t.run(async (ctx) => {
    const owner = await ctx.db.insert("users", { email: "heston@wranglerproductions.com", name: "Heston", role: "owner" });
    return `${owner}|${await ctx.db.insert("authSessions", { userId: owner, expirationTime: Date.now() + 3_600_000 })}`;
  });
  const projects = () => t.run(async (ctx) => (await ctx.db.query("projects").collect()).map((p) => ({ name: p.name, client: p.client ?? null, jobNumber: p.jobNumber ?? null, folder: p.dropboxFolder ?? null })));
  const clients = () => t.run(async (ctx) => (await ctx.db.query("clients").collect()).map((c) => ({ name: c.name, folder: c.dropboxFolder ?? null })));
  const folders = (fs: string[], gone: string[] = []) => t.mutation(internal.dropbox.recordFolders, { folders: fs.map(F), gone: gone.map((g) => g.toLowerCase()) });
  return { t, me: t.withIdentity({ subject: ownerSub }), projects, clients, folders };
}

describe("folders make projects", () => {
  test("a client folder, a project inside it, a lone project with a job number; the rest ignored", async () => {
    const { t, projects, clients, folders } = await setup();
    const n = await folders(["/Clients", "/Projects", "/Clients/Floor Trader", "/Clients/Floor Trader/Backrooms", "/Projects/26122 Spirit Days", "/Random/Thing", "/_tests/r1", "/Clients/Floor Trader/Backrooms/Teaser", "/Clients/Floor Trader/Backrooms/Teaser/audio", "/Clients/Floor Trader/Backrooms/_scratch"]);
    expect(n).toBe(4); // client, project, project, and (Dec 9) the video its folder makes
    // Dec 9: a folder inside a project's folder is a video; deeper folders and _scratch ones are the editor's own.
    expect((await t.run((ctx) => ctx.db.query("videos").collect())).map((x) => [x.title, x.dropboxFolder])).toEqual([["Teaser", "/clients/floor trader/backrooms/teaser"]]);
    expect(await clients()).toEqual([{ name: "Floor Trader", folder: "/clients/floor trader" }]);
    expect(await projects()).toEqual(expect.arrayContaining([
      { name: "Backrooms", client: "Floor Trader", jobNumber: null, folder: "/clients/floor trader/backrooms" },
      { name: "Spirit Days", client: null, jobNumber: "26122", folder: "/projects/26122 spirit days" },
    ]));
    expect((await projects()).length).toBe(2);
    // Seen again (a full re-list): nothing new.
    expect(await folders(["/Clients/Floor Trader", "/Clients/Floor Trader/Backrooms", "/Projects/26122 Spirit Days"])).toBe(0);
    expect((await projects()).length).toBe(2);
  });

  test("the project folder arrives without its client folder in the batch: the client is still made", async () => {
    const { projects, clients, folders } = await setup();
    await folders(["/Clients/Harbor/Launch"]);
    expect(await clients()).toEqual([{ name: "Harbor", folder: "/clients/harbor" }]);
    expect(await projects()).toEqual([{ name: "Launch", client: "Harbor", jobNumber: null, folder: "/clients/harbor/launch" }]);
  });

  test("a project already made on the site is matched, not duplicated", async () => {
    const { t, projects, folders } = await setup();
    await t.run((ctx) => ctx.db.insert("projects", { name: "Arizona", client: "4M LC", jobNumber: "26210", createdAt: 1 }));
    await folders(["/Clients/4M LC", "/Clients/4M LC/26210 Arizona"]);
    expect(await projects()).toEqual([{ name: "Arizona", client: "4M LC", jobNumber: "26210", folder: "/clients/4m lc/26210 arizona" }]);
    // And a same-named project under another client is NOT taken over.
    await folders(["/Clients/Prairie/26210 Arizona"]);
    expect((await projects()).map((p) => `${p.client}/${p.name}`).sort()).toEqual(["4M LC/Arizona", "Prairie/Arizona"]);
  });

  test("renaming a project folder renames the project (videos stay); renaming a client folder follows through its projects", async () => {
    const { t, projects, clients, folders } = await setup();
    await folders(["/Clients/Floor Trader", "/Clients/Floor Trader/Backrooms"]);
    const before = await projects();
    const pid = await t.run(async (ctx) => (await ctx.db.query("projects").first())!._id);
    await t.run((ctx) => ctx.db.insert("videos", { projectId: pid, title: "Teaser", createdAt: 1, updatedAt: 1 }));
    // Dropbox reports a rename as the old path deleted and the new one added.
    expect(await folders(["/Clients/Floor Trader/Backrooms Halloween"], ["/Clients/Floor Trader/Backrooms"])).toBe(1);
    expect(await projects()).toEqual([{ ...before[0], name: "Backrooms Halloween", folder: "/clients/floor trader/backrooms halloween" }]);
    expect((await t.run((ctx) => ctx.db.query("videos").collect())).length).toBe(1);
    // Client rename: its project folders come along as new paths in the same batch.
    expect(await folders(["/Clients/Floor Trader Inc", "/Clients/Floor Trader Inc/Backrooms Halloween"], ["/Clients/Floor Trader"])).toBe(1);
    expect(await clients()).toEqual([{ name: "Floor Trader Inc", folder: "/clients/floor trader inc" }]);
    expect(await projects()).toEqual([{ name: "Backrooms Halloween", client: "Floor Trader Inc", jobNumber: null, folder: "/clients/floor trader inc/backrooms halloween" }]);
  });

  test("a job number from the folder name leaves with it on a rename; one set on the site stays", async () => {
    const { t, projects, folders } = await setup();
    await folders(["/Projects/00002 CG Safety Video"]);
    expect(await projects()).toEqual([{ name: "CG Safety Video", client: null, jobNumber: "00002", folder: "/projects/00002 cg safety video" }]);
    await folders(["/Projects/CG Safety Video"], ["/Projects/00002 CG Safety Video"]);
    expect(await projects()).toEqual([{ name: "CG Safety Video", client: null, jobNumber: null, folder: "/projects/cg safety video" }]);
    // Set on the site: a folder rename without a number keeps it.
    const pid = await t.run(async (ctx) => (await ctx.db.query("projects").first())!._id);
    await t.run((ctx) => ctx.db.patch(pid, { jobNumber: "26300" }));
    await folders(["/Projects/Safety Video"], ["/Projects/CG Safety Video"]);
    expect(await projects()).toEqual([{ name: "Safety Video", client: null, jobNumber: "26300", folder: "/projects/safety video" }]);
  });

  test("deleting a folder deletes nothing on the site; it only forgets the link", async () => {
    const { projects, folders } = await setup();
    await folders(["/Projects/Spirit Days"]);
    expect(await folders([], ["/Projects/Spirit Days"])).toBe(0);
    expect(await projects()).toEqual([{ name: "Spirit Days", client: null, jobNumber: null, folder: null }]);
    // The folder coming back links up again by name instead of making a second project.
    await folders(["/Projects/Spirit Days"]);
    expect(await projects()).toEqual([{ name: "Spirit Days", client: null, jobNumber: null, folder: "/projects/spirit days" }]);
  });
});

describe("a flagged render in a project folder", () => {
  async function flaggedIn(path: string) {
    const s = await setup();
    await s.folders(["/Clients/Floor Trader", "/Clients/Floor Trader/Backrooms"]);
    const fileId = await s.t.run((ctx) => ctx.db.insert("dropFiles", { pathLower: path.toLowerCase(), pathDisplay: path, rev: "r1", size: 10, status: "flagged", reason: "Not a register name.", firstSeenAt: 1, lastChangeAt: Date.now(), checks: 0 }));
    return { ...s, fileId };
  }

  test("the Register page knows which project it sits in and suggests a title", async () => {
    const { me, t } = await flaggedIn("/Clients/Floor Trader/Backrooms/backrooms_teaser-cut.mp4");
    const rows = await me.query(api.dropbox.flagged, {});
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ project: { name: "Backrooms", client: "Floor Trader" }, suggestedTitle: "backrooms teaser cut" });
    await t.run((ctx) => ctx.db.insert("dropFiles", { pathLower: "/clients/floor trader/backrooms/00002_cgsafetyvideo_v1.mp4", pathDisplay: "/Clients/Floor Trader/Backrooms/00002_CGSafetyVideo_v1.mp4", rev: "r2", size: 10, status: "flagged", firstSeenAt: 1, lastChangeAt: Date.now(), checks: 0 }));
    expect((await me.query(api.dropbox.flagged, {})).find((r) => /CGSafety/.test(r.path))?.suggestedTitle).toBe("CGSafetyVideo");
  });

  test("Register & import: a new video in that project; the file imports as its v1 under the register name", async () => {
    const { t, me, fileId } = await flaggedIn("/Clients/Floor Trader/Backrooms/teaser.mp4");
    const r = await me.mutation(api.dropbox.registerFlagged, { fileId, title: "Backrooms Teaser" });
    expect(r).toMatchObject({ number: "00001", fileName: "00001_BackroomsTeaser_v1.mp4", project: "Backrooms", client: "Floor Trader" });
    const vid = await t.run((ctx) => ctx.db.get(r.videoId as Id<"videos">));
    expect(vid).toMatchObject({ title: "Backrooms Teaser", number: 1, shortTitle: "BackroomsTeaser" });
    const f = await t.run((ctx) => ctx.db.get(fileId));
    expect(f).toMatchObject({ status: "waiting", registerAs: { number: 1, shortTitle: "BackroomsTeaser", version: 1 } });
    // A second press is refused: it's no longer flagged.
    await expect(me.mutation(api.dropbox.registerFlagged, { fileId })).rejects.toThrow(/isn't waiting/);
  });

  test("…or the next version of a video already in the register, wherever the file sits", async () => {
    const { t, me, fileId } = await flaggedIn("/Clients/Floor Trader/Backrooms/teaser (qr code).mp4");
    const videoId = await t.run(async (ctx) => {
      const p = (await ctx.db.query("projects").first())!;
      const id = await ctx.db.insert("videos", { projectId: p._id, title: "Teaser", number: 7, shortTitle: "Teaser", createdAt: 1, updatedAt: 1 });
      await ctx.db.insert("versions", { videoId: id, number: 1, status: "ready", bunnyGuid: "g", fileName: "00007_Teaser_v1.mp4", startTimecode: "01:00:00:00", createdAt: 1 } as never);
      return id;
    });
    const r = await me.mutation(api.dropbox.registerFlagged, { fileId, videoId });
    expect(r).toMatchObject({ number: "00007", fileName: "00007_Teaser_v2.mp4", project: "Backrooms" });
    expect(await t.run((ctx) => ctx.db.get(fileId))).toMatchObject({ status: "waiting", registerAs: { number: 7, shortTitle: "Teaser", version: 2 } });
    expect((await t.run((ctx) => ctx.db.query("videos").collect())).length).toBe(1); // no new video
  });

  test("outside a project folder there is nothing to register into", async () => {
    const { me, fileId } = await flaggedIn("/Clients/Floor Trader/teaser.mp4");
    expect((await me.query(api.dropbox.flagged, {}))[0].project).toBeNull();
    await expect(me.mutation(api.dropbox.registerFlagged, { fileId })).rejects.toThrow(/Move it into a project folder/);
  });

  test("a register-named file in the wrong project folder still imports, with a note (the number wins)", async () => {
    const { t, folders } = await setup();
    await folders(["/Clients/Floor Trader", "/Clients/Floor Trader/Backrooms", "/Projects/Tests"]);
    const tests = await t.run(async (ctx) => (await ctx.db.query("projects").collect()).find((p) => p.name === "Tests")!._id);
    const note = await t.query(internal.dropbox.folderNote, { pathLower: "/clients/floor trader/backrooms/00001_x_v1.mp4", pathDisplay: "/Clients/Floor Trader/Backrooms/00001_x_v1.mp4", projectId: tests });
    expect(note).toBe("Saved under Floor Trader › Backrooms, but video is in Tests (the number wins).");
    const backrooms = await t.run(async (ctx) => (await ctx.db.query("projects").collect()).find((p) => p.name === "Backrooms")!._id);
    expect(await t.query(internal.dropbox.folderNote, { pathLower: "/clients/floor trader/backrooms/00001_x_v1.mp4", pathDisplay: "/Clients/Floor Trader/Backrooms/00001_x_v1.mp4", projectId: backrooms })).toBeNull();
    expect(await t.query(internal.dropbox.folderNote, { pathLower: "/misc/00001_x_v1.mp4", pathDisplay: "/misc/00001_x_v1.mp4", projectId: tests })).toBeNull();
  });

  test("re-review M-a, M-b: a renamed client folder renames only its own client's projects; a renamed project folder never changes a project's client", async () => {
    const { t, folders } = await setup();
    // Two clients called Northline: B owns the folder; A's project only shares the name.
    const ids = await t.run(async (ctx) => {
      const a = await ctx.db.insert("clients", { name: "Northline", createdAt: 0 });
      const b = await ctx.db.insert("clients", { name: "Northline", createdAt: 1, dropboxFolder: "/clients/northline" });
      const pa = await ctx.db.insert("projects", { name: "A film", client: "Northline", createdAt: 0 });
      const pb = await ctx.db.insert("projects", { name: "B film", client: "Northline", createdAt: 0, dropboxFolder: "/clients/northline/b film" });
      await ctx.db.patch(pa, { clientId: a }); await ctx.db.patch(pb, { clientId: b });
      return { a, b, pa, pb };
    });
    await folders(["/Clients/Northline Co"], ["/Clients/Northline"]);
    const r = await t.run(async (ctx) => ({ pa: (await ctx.db.get(ids.pa))!, pb: (await ctx.db.get(ids.pb))! }));
    expect(r.pb).toMatchObject({ client: "Northline Co", clientId: ids.b });
    expect(r.pa).toMatchObject({ client: "Northline", clientId: ids.a });
    // B film was moved on the site to Prairie (its folder stayed under Northline Co). Heston (Nov 16): the folder only
    // links, so renaming it in place renames the project and leaves it with Prairie.
    const prairie = await t.run(async (ctx) => {
      const c = await ctx.db.insert("clients", { name: "Prairie", createdAt: 2 });
      await ctx.db.patch(ids.pb, { client: "Prairie" }); await ctx.db.patch(ids.pb, { clientId: c });
      return c;
    });
    await folders(["/Clients/Northline Co/B film cut"], ["/Clients/Northline Co/B film"]);
    expect(await t.run(async (ctx) => (await ctx.db.get(ids.pb))!)).toMatchObject({ name: "B film cut", clientId: prairie, client: "Prairie", dropboxFolder: "/clients/northline co/b film cut" });
    // A full re-list doesn't move it back either.
    await folders(["/Clients/Northline Co", "/Clients/Northline Co/B film cut"]);
    expect(await t.run(async (ctx) => (await ctx.db.get(ids.pb))!.clientId)).toBe(prairie);
  });
});

// R3 (Dec 9, Heston): Dropbox → portal for a folder per video. Dropbox's own id for a folder is the same through a
// rename or a move, so the portal follows it rather than guessing.
describe("R3: video folders, and following a folder by Dropbox's id", () => {
  const withIds = (t: Awaited<ReturnType<typeof setup>>["t"]) => (fs: Array<[string, string]>, gone: string[] = []) =>
    t.mutation(internal.dropbox.recordFolders, { folders: fs.map(([d, id]) => ({ ...F(d), id })), gone: gone.map((g) => g.toLowerCase()) });
  const videos = (t: Awaited<ReturnType<typeof setup>>["t"]) => t.run(async (ctx) => Promise.all((await ctx.db.query("videos").collect()).map(async (x) => ({ title: x.title, folder: x.dropboxFolder ?? null, project: (await ctx.db.get(x.projectId))!.name, ask: x.dropboxMoveAsk ? (await ctx.db.get(x.dropboxMoveAsk.projectId))!.name : null }))));

  test("R3.1 a new folder makes the video (even empty); renamed, it renames the video; its versions stay", async () => {
    const { t } = await setup();
    const fo = withIds(t);
    await fo([["/Clients/Harbor", "id:c"], ["/Clients/Harbor/Launch", "id:p"], ["/Clients/Harbor/Launch/Teaser", "id:v"]]);
    expect(await videos(t)).toEqual([{ title: "Teaser", folder: "/clients/harbor/launch/teaser", project: "Launch", ask: null }]);
    const vid = (await t.run((ctx) => ctx.db.query("videos").first()))!;
    await t.run((ctx) => ctx.db.insert("versions", { videoId: vid._id, number: 1, status: "ready", bunnyGuid: "g", fileName: "a.mp4", startTimecode: "01:00:00:00", createdAt: 1 } as never));
    // Renamed in Dropbox (no "gone" needed: the id says it's the same folder).
    await fo([["/Clients/Harbor/Launch/Teaser 30s", "id:v"]]);
    expect(await videos(t)).toEqual([{ title: "Teaser 30s", folder: "/clients/harbor/launch/teaser 30s", project: "Launch", ask: null }]);
    expect((await t.run((ctx) => ctx.db.query("versions").collect())).map((x) => x.videoId)).toEqual([vid._id]);
    // Seen again in a full re-list: nothing changes, nothing is duplicated.
    expect(await fo([["/Clients/Harbor", "id:c"], ["/Clients/Harbor/Launch", "id:p"], ["/Clients/Harbor/Launch/Teaser 30s", "id:v"]])).toBe(0);
    expect((await videos(t)).length).toBe(1);
  });

  test("R3.2 the portal's title is the truth: a folder already linked doesn't rename the video back on a re-list", async () => {
    const { t } = await setup();
    const fo = withIds(t);
    await fo([["/Projects/Launch", "id:p"], ["/Projects/Launch/Teaser", "id:v"]]);
    const vid = (await t.run((ctx) => ctx.db.query("videos").first()))!;
    await t.run((ctx) => ctx.db.patch(vid._id, { title: "The Big Teaser" })); // renamed on the portal (the folder follows in step 7c)
    await fo([["/Projects/Launch", "id:p"], ["/Projects/Launch/Teaser", "id:v"]]);
    expect((await videos(t))[0].title).toBe("The Big Teaser");
  });

  test("R3.3 a video's folder moved to another project of the same client moves the video; into another client's project it waits for a Confirm", async () => {
    const { t } = await setup();
    const fo = withIds(t);
    await fo([["/Clients/Harbor", "id:c1"], ["/Clients/Harbor/Launch", "id:p1"], ["/Clients/Harbor/Recap", "id:p2"], ["/Clients/Prairie", "id:c2"], ["/Clients/Prairie/Fair", "id:p3"], ["/Clients/Harbor/Launch/Teaser", "id:v"]]);
    await fo([["/Clients/Harbor/Recap/Teaser", "id:v"]], ["/Clients/Harbor/Launch/Teaser"]);
    expect(await videos(t)).toEqual([{ title: "Teaser", folder: "/clients/harbor/recap/teaser", project: "Recap", ask: null }]);
    await fo([["/Clients/Prairie/Fair/Teaser", "id:v"]], ["/Clients/Harbor/Recap/Teaser"]);
    // Still Harbor's on the portal (Prairie's people see nothing yet); the move is asked for.
    expect(await videos(t)).toEqual([{ title: "Teaser", folder: "/clients/prairie/fair/teaser", project: "Recap", ask: "Fair" }]);
    // Moved back: nothing left to confirm.
    await fo([["/Clients/Harbor/Recap/Teaser", "id:v"]], ["/Clients/Prairie/Fair/Teaser"]);
    expect(await videos(t)).toEqual([{ title: "Teaser", folder: "/clients/harbor/recap/teaser", project: "Recap", ask: null }]);
  });

  test("R3.4 a project's folder moved under another client's folder: its videos' folders follow; the client change waits for a Confirm", async () => {
    const { t } = await setup();
    const fo = withIds(t);
    await fo([["/Clients/Harbor", "id:c1"], ["/Clients/Prairie", "id:c2"], ["/Clients/Harbor/Launch", "id:p1"], ["/Clients/Harbor/Launch/Teaser", "id:v"]]);
    await fo([["/Clients/Prairie/Launch", "id:p1"], ["/Clients/Prairie/Launch/Teaser", "id:v"]], ["/Clients/Harbor/Launch"]);
    const p = (await t.run((ctx) => ctx.db.query("projects").first()))!;
    expect(p).toMatchObject({ name: "Launch", client: "Harbor", dropboxFolder: "/clients/prairie/launch", dropboxMoveAsk: { client: "Prairie" } });
    expect(await videos(t)).toEqual([{ title: "Teaser", folder: "/clients/prairie/launch/teaser", project: "Launch", ask: null }]);
    // Moved back under its own client: the ask goes away.
    await fo([["/Clients/Harbor/Launch", "id:p1"]], ["/Clients/Prairie/Launch"]);
    expect((await t.run((ctx) => ctx.db.query("projects").first()))!.dropboxMoveAsk).toBeUndefined();
  });

  test("R3.5 a client's folder renamed: its projects' and videos' folders follow", async () => {
    const { t } = await setup();
    const fo = withIds(t);
    await fo([["/Clients/Harbor", "id:c1"], ["/Clients/Harbor/Launch", "id:p1"], ["/Clients/Harbor/Launch/Teaser", "id:v"]]);
    await fo([["/Clients/Harbor Co", "id:c1"]]);
    expect((await t.run((ctx) => ctx.db.query("clients").first()))!).toMatchObject({ name: "Harbor Co", dropboxFolder: "/clients/harbor co" });
    expect((await t.run((ctx) => ctx.db.query("projects").first()))!).toMatchObject({ client: "Harbor Co", dropboxFolder: "/clients/harbor co/launch" });
    expect((await videos(t))[0].folder).toBe("/clients/harbor co/launch/teaser");
  });

  test("R3.6 a deleted folder deletes nothing; the same folder coming back (a move seen in two halves) links again", async () => {
    const { t } = await setup();
    const fo = withIds(t);
    await fo([["/Projects/Launch", "id:p"], ["/Projects/Launch/Teaser", "id:v"]]);
    await fo([], ["/Projects/Launch/Teaser"]);
    expect(await videos(t)).toEqual([{ title: "Teaser", folder: null, project: "Launch", ask: null }]);
    await fo([["/Projects/Launch/Teaser B", "id:v"]]);
    expect(await videos(t)).toEqual([{ title: "Teaser B", folder: "/projects/launch/teaser b", project: "Launch", ask: null }]);
  });

  test("R3.7 folders that were already inside a project's folder before this stay plain folders, until a render is saved into one", async () => {
    const { t } = await setup();
    const fo = withIds(t);
    await t.mutation(internal.dropbox.saveConnection, { accountId: "dbid:x", email: "heston@wranglerproductions.com", refreshToken: "RT", accessToken: "AT", accessExpiresAt: Date.now() + 3_600_000, cursor: "c0" });
    await folders_(t, ["/Clients/All 4 One", "/Clients/All 4 One/Arizona"]);
    // The one-time read of ids: the project and client get theirs; the old subfolder is remembered as plain.
    await t.mutation(internal.dropbox.recordIds, { known: [
      { pathLower: "/clients/all 4 one", id: "id:c", folder: true }, { pathLower: "/clients/all 4 one/arizona", id: "id:p", folder: true },
      { pathLower: "/clients/all 4 one/arizona/4mlc_26", id: "id:old", folder: true },
    ] });
    expect((await t.run((ctx) => ctx.db.query("projects").first()))!.dropboxId).toBe("id:p");
    expect((await t.run((ctx) => ctx.db.query("dropbox").first()))!.plainFolders).toEqual(["id:old"]);
    // A full re-list (or the folder being renamed) makes no video out of it; a brand new folder beside it does.
    await fo([["/Clients/All 4 One/Arizona/4MLC_26", "id:old"], ["/Clients/All 4 One/Arizona/Recap", "id:new"]]);
    expect((await videos(t)).map((x) => x.title)).toEqual(["Recap"]);
  });
});

async function folders_(t: Awaited<ReturnType<typeof setup>>["t"], fs: string[]) {
  await t.mutation(internal.dropbox.recordFolders, { folders: fs.map(F), gone: [] });
}
