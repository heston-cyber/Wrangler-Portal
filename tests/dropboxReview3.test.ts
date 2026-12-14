// Dec 14: the third independent review of step 7. Each test is a case that review found failing at c494fd6:
// T-M3 (a path gone and back in one page lost its link), T-M1 (a cut delivered by its Dropbox path stayed with the old
// client), T-L1 (moved within a client, then that project moved), T-M2 (big steps past Convex's limits), T-L2 (an
// emptied delivery still reminded and offered), T-L3 (a render being imported looked at again).
import { convexTest } from "convex-test";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import { internal } from "../convex/_generated/api";
import schema from "../convex/schema";
import type { Id } from "../convex/_generated/dataModel";
import { world } from "./payHarness";

const api = anyApi;
const modules = import.meta.glob("../convex/**/*.ts");
beforeAll(() => { process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com"; process.env.DROPBOX_APP_KEY = "k"; process.env.DROPBOX_APP_SECRET = "s"; });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const names = (items: any[] | undefined) => (items ?? []).flatMap((i: any) => i.assets.map((a: any) => a.name)).sort();
function stubPages(pages: Record<string, { entries: unknown[]; cursor: string }>) {
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
    if (url.endsWith("/files/list_folder/continue") && pages[body.cursor]) return json({ ...pages[body.cursor], has_more: false });
    return new Response(JSON.stringify({ error_summary: `unexpected ${url}` }), { status: 500 });
  });
}
async function mayaSees(w: Awaited<ReturnType<typeof world>>, projectId: Id<"projects">) {
  await w.t.run(async (ctx) => {
    const owner = (await ctx.db.query("users").first())!._id;
    const s = await ctx.db.insert("shares", { businessId: w.A, token: `tok-${projectId}`, kind: "project", projectId, access: "comment", who: "invited", allVersions: true, downloads: false, emailNewVersions: true, createdAt: 0, createdBy: owner } as never);
    await ctx.db.insert("shareMembers", { businessId: w.A, shareId: s, email: "maya@harbor.example", addedAt: 0 } as never);
  });
}

describe("R9: the third review of step 7", () => {
  test("R9.1 (T-M3) a folder reported deleted and there again in the same Dropbox page keeps its link, through the sync", async () => {
    const t = convexTest(schema, modules);
    const A = await t.run((ctx) => ctx.db.insert("businesses", { slug: "wrangler", name: "Wrangler Productions", createdAt: 0 }));
    await t.mutation(internal.dropbox.saveConnection, { accountId: "dbid:x", email: "heston@wranglerproductions.com", refreshToken: "RT", accessToken: "AT", accessExpiresAt: Date.now() + 3_600_000, cursor: "c0" });
    const p = await t.run(async (ctx) => {
      const c = await ctx.db.query("dropbox").first(); await ctx.db.patch(c!._id, { idsAt: 1 });
      return ctx.db.insert("projects", { businessId: A, name: "Launch", createdAt: 1, dropboxFolder: "/projects/launch", dropboxId: "id:p" } as never);
    });
    stubPages({ c0: { cursor: "c1", entries: [
      { ".tag": "deleted", path_lower: "/projects/launch", path_display: "/Projects/Launch" },
      { ".tag": "folder", path_lower: "/projects/launch", path_display: "/Projects/LAUNCH", id: "id:p" },
    ] } });
    expect(((await t.action(internal.dropbox.sync, { asBusiness: A } as never)) as { error?: string }).error).toBeUndefined();
    expect(await t.run((ctx) => ctx.db.get(p))).toMatchObject({ dropboxFolder: "/projects/launch" });
    expect((await t.run((ctx) => ctx.db.get(p)))!.dropboxWas).toBeUndefined();
  });

  test("R9.2 (T-M1) a video made before Dec 9 (no folder of its own), its render delivered as a Dropbox file, moved to another client: the old client loses it", async () => {
    const w = await world();
    const path = "/clients/harbor coffee/26127 launch/renders/00012_teaser_v3.mp4";
    const ids = await w.t.run(async (ctx) => {
      await ctx.db.patch(w.p, { dropboxFolder: "/clients/harbor coffee/26127 launch" });
      const vid = await ctx.db.insert("videos", { businessId: w.A, projectId: w.p, title: "Teaser", createdAt: 1, updatedAt: 1 } as never);
      const ver = await ctx.db.insert("versions", { businessId: w.A, videoId: vid, number: 3, status: "ready", bunnyGuid: "g", fileName: "00012_Teaser_v3.mp4", fileSize: 10, startTimecode: "01:00:00:00", createdAt: 1, dropboxPath: "/Clients/Harbor Coffee/26127 Launch/Renders/00012_Teaser_v3.mp4" } as never);
      await ctx.db.insert("dropFiles", { businessId: w.A, pathLower: path, pathDisplay: "/Clients/Harbor Coffee/26127 Launch/Renders/00012_Teaser_v3.mp4", rev: "r1", size: 10, status: "imported", versionId: ver, firstSeenAt: 1, lastChangeAt: 1, checks: 0 } as never);
      const prairie = await ctx.db.insert("clients", { businessId: w.A, name: "Prairie", createdAt: 0 });
      const p3 = await ctx.db.insert("projects", { businessId: w.A, name: "Fair", client: "Prairie", clientId: prairie, createdAt: 0 });
      return { vid, ver, p3 };
    });
    await mayaSees(w, w.p);
    const deliveryId = await w.heston.mutation(api.delivery.ensure, { projectId: w.p });
    const g = await w.heston.query(api.delivery.get, { projectId: w.p });
    const item = g.delivery.items[0]._id;
    await w.heston.mutation(api.delivery.addFiles, { itemId: item, files: [{ kind: "dropbox", path, name: "00012_Teaser_v3.mp4" }, { kind: "dropbox", path: "/clients/harbor coffee/26127 launch/renders/other.mp4", name: "other.mp4" }] });
    await w.heston.mutation(api.delivery.publish, { deliveryId, tell: false });
    await w.heston.mutation(api.projects.addDeliveryFile, { projectId: w.p, file: { kind: "dropbox", path, name: "00012_Teaser_v3.mp4" } });
    await w.heston.mutation(api.projects.setDelivery, { projectId: w.p, unlocked: true });
    const { token } = await w.maya.mutation(api.delivery.makeLink, { deliveryId, downloads: true });
    expect(await w.heston.mutation(api.library.moveVideo, { videoId: ids.vid, projectId: ids.p3 })).toMatchObject({ moved: true, otherClient: true });
    expect(names((await w.maya.query(api.delivery.forClient, {}))[0]?.items)).toEqual(["other.mp4"]);
    expect(names((await w.t.query(api.delivery.shared, { token }))?.items)).toEqual(["other.mp4"]);
    expect(await w.t.run((ctx) => ctx.db.query("deliveryFiles").collect())).toEqual([]);
    // Anything left behind is refused at the door: the file is that cut's original.
    const stray = await w.t.run(async (ctx) => ({
      asset: await ctx.db.insert("deliveryAssets", { businessId: w.A, deliveryId, itemId: item, name: "again.mp4", source: "dropbox", dropboxPath: path, order: 9, published: true, createdAt: 1 } as never),
      file: await ctx.db.insert("deliveryFiles", { businessId: w.A, projectId: w.p, kind: "dropbox", dropboxPath: path, name: "again.mp4", note: "x", createdAt: 1 } as never),
    }));
    expect(names((await w.maya.query(api.delivery.forClient, {}))[0]?.items)).toEqual(["other.mp4"]);
    await expect(w.t.query(internal.delivery.assetFor as never, { assetId: stray.asset, token } as never)).rejects.toThrow(/isn't available/);
    await expect(w.maya.query(internal.projects.canDownload as never, { fileId: stray.file } as never)).rejects.toThrow(/isn't available/);
    // The activity says what was taken off.
    expect((await w.t.run((ctx) => ctx.db.query("auditLog").collect())).some((x: any) => /2 delivered files of it taken off/.test(JSON.stringify(x)))).toBe(true);
  }, 60_000);

  test("R9.3 (T-L1) moved within the client, then that project moved to another client: the first project's delivery loses the video's cuts and master", async () => {
    const w = await world();
    const ids = await w.t.run(async (ctx) => {
      await ctx.db.patch(w.p, { dropboxFolder: "/clients/harbor coffee/26127 launch" });
      const p2 = await ctx.db.insert("projects", { businessId: w.A, name: "Recap", client: "Harbor Coffee", clientId: w.harbor, createdAt: 0 });
      const vid = await ctx.db.insert("videos", { businessId: w.A, projectId: w.p, title: "Teaser", createdAt: 1, updatedAt: 1, dropboxFolder: "/clients/harbor coffee/26127 launch/teaser" } as never);
      const ver = await ctx.db.insert("versions", { businessId: w.A, videoId: vid, number: 1, status: "ready", bunnyGuid: "g", fileName: "teaser.mp4", fileSize: 10, startTimecode: "01:00:00:00", createdAt: 1 } as never);
      const prairie = await ctx.db.insert("clients", { businessId: w.A, name: "Prairie", createdAt: 0 });
      return { p2, vid, ver, prairie };
    });
    await mayaSees(w, w.p);
    const deliveryId = await w.heston.mutation(api.delivery.ensure, { projectId: w.p });
    const g = await w.heston.query(api.delivery.get, { projectId: w.p });
    await w.heston.mutation(api.delivery.addFiles, { itemId: g.delivery.items[0]._id, files: [
      { kind: "version", versionId: ids.ver },
      { kind: "dropbox", path: "/clients/harbor coffee/26127 launch/teaser/teaser master.mov", name: "Teaser master.mov" },
      { kind: "dropbox", path: "/clients/harbor coffee/26127 launch/b roll/b.mov", name: "b.mov" },
    ] });
    await w.heston.mutation(api.delivery.publish, { deliveryId, tell: false });
    expect(await w.heston.mutation(api.library.moveVideo, { videoId: ids.vid, projectId: ids.p2 })).toMatchObject({ otherClient: false });
    expect(names((await w.maya.query(api.delivery.forClient, {})).find((d: any) => d.projectId === w.p)?.items)).toEqual(["Teaser master.mov", "Teaser v1.mp4", "b.mov"]);
    await w.heston.mutation(api.homes.moveProject, { projectId: ids.p2, clientId: ids.prairie });
    expect(names((await w.maya.query(api.delivery.forClient, {})).find((d: any) => d.projectId === w.p)?.items)).toEqual(["b.mov"]);
  }, 60_000);

  test("R9.4 (T-L2) a delivery left with nothing in it sends no reminders and offers no renewal", async () => {
    const w = await world();
    const ids = await w.t.run(async (ctx) => {
      const vid = await ctx.db.insert("videos", { businessId: w.A, projectId: w.p, title: "Teaser", createdAt: 1, updatedAt: 1 } as never);
      const ver = await ctx.db.insert("versions", { businessId: w.A, videoId: vid, number: 1, status: "ready", bunnyGuid: "g", fileName: "teaser.mp4", fileSize: 10, startTimecode: "01:00:00:00", createdAt: 1 } as never);
      const prairie = await ctx.db.insert("clients", { businessId: w.A, name: "Prairie", createdAt: 0 });
      const p3 = await ctx.db.insert("projects", { businessId: w.A, name: "Fair", client: "Prairie", clientId: prairie, createdAt: 0 });
      return { vid, ver, p3 };
    });
    await mayaSees(w, w.p);
    const deliveryId = await w.heston.mutation(api.delivery.ensure, { projectId: w.p });
    const g = await w.heston.query(api.delivery.get, { projectId: w.p });
    await w.heston.mutation(api.delivery.addFiles, { itemId: g.delivery.items[0]._id, files: [{ kind: "version", versionId: ids.ver }] });
    await w.heston.mutation(api.delivery.publish, { deliveryId, tell: false });
    const soon = new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);
    await w.t.run((ctx) => ctx.db.patch(deliveryId as Id<"deliveries">, { keptUntil: soon }));
    expect((await w.maya.query(api.delivery.forClient, {}))[0].offer).not.toBeNull(); // the 30-day question shows
    await w.heston.mutation(api.library.moveVideo, { videoId: ids.vid, projectId: ids.p3 });
    expect((await w.maya.query(api.delivery.forClient, {}))[0]).toMatchObject({ items: [], offer: null });
    await expect(w.maya.mutation(api.delivery.clientAnswer, { deliveryId, keep: true })).rejects.toThrow(/nothing to answer/);
    expect(await w.t.mutation(internal.delivery.runDue, {})).toBe(0);
    expect((await w.t.run((ctx) => ctx.db.query("invoices").collect())).filter((i: any) => i.deliveryId === deliveryId)).toEqual([]);
  }, 60_000);

  test("R9.5 (T-L3) a render being imported when its folder is renamed isn't looked at again", async () => {
    const t = convexTest(schema, modules);
    await t.run((ctx) => ctx.db.insert("dropFiles", { pathLower: "/projects/reel/cut/a.mp4", pathDisplay: "/Projects/Reel/Cut/a.mp4", rev: "r1", size: 1, dbxId: "id:a", contentHash: "ha", status: "importing", firstSeenAt: 1, lastChangeAt: 1, checks: 0 }));
    await t.mutation(internal.dropbox.recordRemoved, { pathsLower: ["/projects/reel"] });
    expect(await t.mutation(internal.dropbox.recordFiles, { files: [{ pathLower: "/projects/reel 2/cut/a.mp4", pathDisplay: "/Projects/Reel 2/Cut/a.mp4", rev: "r2", size: 1, id: "id:a", contentHash: "ha" }] })).toBe(0);
    expect((await t.run((ctx) => ctx.db.query("dropFiles").first()))!.status).toBe("skipped");
  });
});

describe("R9: big steps within Convex's limits (T-M2)", () => {
  test("R9.6 one slice of 200 new project folders with 150 projects already on the portal", async () => {
    const t = convexTest({ schema, modules, transactionLimits: true } as never) as ReturnType<typeof convexTest>;
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
    const A = await t.run((ctx) => ctx.db.insert("businesses", { slug: "wrangler", name: "Wrangler Productions", createdAt: 0 }));
    await t.run(async (ctx) => {
      await ctx.db.insert("clients", { businessId: A, name: "Archive", createdAt: 1, dropboxFolder: "/clients/archive", dropboxId: "id:c" } as never);
      for (let i = 0; i < 150; i++) await ctx.db.insert("projects", { businessId: A, name: `Old ${i}`, createdAt: 1 } as never);
    });
    const folders = Array.from({ length: 200 }, (_, i) => ({ pathLower: `/clients/archive/25${String(i).padStart(3, "0")} job ${i}`, pathDisplay: `/Clients/Archive/25${String(i).padStart(3, "0")} Job ${i}`, id: `id:n${i}` }));
    await t.mutation(internal.dropbox.recordFolders, { folders, gone: [], forget: false, asBusiness: A } as never);
    const made = (await t.run((ctx) => ctx.db.query("projects").collect())).filter((p) => p.dropboxFolder?.startsWith("/clients/archive/"));
    expect(made.length).toBe(200);
    expect(new Set(made.map((p) => p.dropboxFolder)).size).toBe(200);
  }, 300_000);

  test("R9.7 three project folders of 1,400 files each moved under another client in one step: within limits, and the rest follows in later steps", async () => {
    vi.useFakeTimers();
    const t = convexTest({ schema, modules, transactionLimits: true } as never) as ReturnType<typeof convexTest>;
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
    const A = await t.run((ctx) => ctx.db.insert("businesses", { slug: "wrangler", name: "Wrangler Productions", createdAt: 0 }));
    const P = 3, N = 1400;
    await t.run(async (ctx) => {
      const a = await ctx.db.insert("clients", { businessId: A, name: "Acme", createdAt: 1, dropboxFolder: "/clients/acme", dropboxId: "id:a" } as never);
      await ctx.db.insert("clients", { businessId: A, name: "Archive", createdAt: 1, dropboxFolder: "/clients/archive", dropboxId: "id:z" } as never);
      for (let p = 0; p < P; p++) await ctx.db.insert("projects", { businessId: A, name: `Job ${p}`, client: "Acme", clientId: a, createdAt: 1, dropboxFolder: `/clients/acme/job ${p}`, dropboxId: `id:p${p}` } as never);
    });
    for (let p = 0; p < P; p++) await t.run(async (ctx) => {
      for (let i = 0; i < N; i++) await ctx.db.insert("dropFiles", { businessId: A, pathLower: `/clients/acme/job ${p}/footage/a${i}.mov`, pathDisplay: `/Clients/Acme/Job ${p}/Footage/a${i}.mov`, rev: "r1", size: 1, status: "existing", dbxId: `id:f${p}-${i}`, firstSeenAt: 1, lastChangeAt: 1, checks: 0 } as never);
    });
    const folders = Array.from({ length: P }, (_, p) => ({ pathLower: `/clients/archive/job ${p}`, pathDisplay: `/Clients/Archive/Job ${p}`, id: `id:p${p}` }));
    await t.mutation(internal.dropbox.recordFolders, { folders, gone: folders.map((_, p) => `/clients/acme/job ${p}`), forget: false, asBusiness: A } as never);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const rows = await t.run((ctx) => ctx.db.query("dropFiles").collect());
    expect(rows.filter((r) => r.pathLower.startsWith("/clients/archive/job ")).length).toBe(P * N);
  }, 600_000);
});
