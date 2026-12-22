// Dec 14: the second independent review of step 7 (two-way Dropbox). Each test is a case the review found failing at
// 1c18170: N-H1 (a Dropbox page too big for one step), N-M1 (a client change without a Confirm), N-M2 (a folder made by
// hand from "where to render" made a second project), N-M4 (an old folder coming back moved a new one's files),
// N-L1 (a render waiting when its folder was renamed was never imported), N-L3 (loose files queued again).
import { convexTest } from "convex-test";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";
import type { Id } from "../convex/_generated/dataModel";

const modules = import.meta.glob("../convex/**/*.ts");
beforeAll(() => { process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com"; process.env.DROPBOX_APP_KEY = "k"; process.env.DROPBOX_APP_SECRET = "s"; });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const F = (display: string) => ({ pathLower: display.toLowerCase(), pathDisplay: display });

async function setup(twoWay = false) {
  const t = convexTest(schema, modules);
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
  const ownerSub = await t.run(async (ctx) => {
    const owner = await ctx.db.insert("users", { email: "heston@wranglerproductions.com", name: "Heston", role: "owner" });
    return `${owner}|${await ctx.db.insert("authSessions", { userId: owner, expirationTime: Date.now() + 3_600_000 })}`;
  });
  await t.mutation(internal.dropbox.saveConnection, { accountId: "dbid:x", email: "heston@wranglerproductions.com", refreshToken: "RT", accessToken: "AT", accessExpiresAt: Date.now() + 3_600_000, cursor: "c0" });
  const me = t.withIdentity({ subject: ownerSub });
  if (twoWay) await me.mutation(api.dropbox.setTwoWay, { on: true });
  const fo = (fs: Array<[string, string?]>, gone: string[] = []) =>
    t.mutation(internal.dropbox.recordFolders, { folders: fs.map(([d, id]) => ({ ...F(d), ...(id ? { id } : {}) })), gone: gone.map((g) => g.toLowerCase()) });
  return { t, me, fo };
}

describe("R8: the second review of step 7", () => {
  test("R8.1 (N-M1) a No stands through a rename inside the same client's folder; a new video folder in it doesn't hand the project that client", async () => {
    const { t, me, fo } = await setup(false);
    await fo([["/Clients/Acme", "id:c"], ["/Projects/Reel", "id:p"]]);
    const reel = async () => (await t.run((ctx) => ctx.db.query("projects").collect())).find((p) => p.dropboxId === "id:p")!;
    await fo([["/Clients/Acme/Reel", "id:p"]], ["/Projects/Reel"]);
    expect((await reel()).dropboxMoveAsk).toMatchObject({ client: "Acme" });
    expect(await me.mutation(api.dropbox.answerMove, { kind: "project", id: (await reel())._id, yes: false })).toEqual({ moved: false });
    await fo([["/Clients/Acme/Reel v2", "id:p"]], ["/Clients/Acme/Reel"]);
    expect(await reel()).toMatchObject({ name: "Reel v2", dropboxMoveNo: true });
    expect((await reel()).dropboxMoveAsk).toBeUndefined();
    await fo([["/Clients/Acme/Reel v2/Teaser", "id:v"]]);
    await fo([["/Clients/Acme", "id:c"], ["/Clients/Acme/Reel v2", "id:p"], ["/Clients/Acme/Reel v2/Teaser", "id:v"]]); // a full re-list too
    expect((await reel()).clientId).toBeUndefined();
    expect((await reel()).dropboxMoveAsk).toBeUndefined();
    // Moved under yet another client's folder: that's a new question.
    await fo([["/Clients/Prairie", "id:c2"]]);
    await fo([["/Clients/Prairie/Reel v2", "id:p"]], ["/Clients/Acme/Reel v2"]);
    expect(await reel()).toMatchObject({ dropboxMoveAsk: { client: "Prairie" } });
    expect((await reel()).dropboxMoveNo).toBeUndefined();
    expect((await reel()).clientId).toBeUndefined();
  });

  test("R8.2 (N-M1) a project made on the site with no client, whose folder turns up under a client's folder: linked, and asked about, not given the client", async () => {
    const { t, me, fo } = await setup(false);
    const pid = await t.run((ctx) => ctx.db.insert("projects", { name: "Spring Promo", createdAt: 1 }));
    await fo([["/Clients/Acme", "id:c"], ["/Clients/Acme/Spring Promo", "id:p"]]);
    const p = (await t.run((ctx) => ctx.db.get(pid)))!;
    expect(p).toMatchObject({ dropboxFolder: "/clients/acme/spring promo", dropboxMoveAsk: { client: "Acme" } });
    expect(p.clientId).toBeUndefined();
    expect((await t.run((ctx) => ctx.db.query("projects").collect())).length).toBe(1);
    // Listed again: asked once, not again and again.
    expect(await fo([["/Clients/Acme", "id:c"], ["/Clients/Acme/Spring Promo", "id:p"]])).toBe(0);
    // Yes: it moves, by Move's rules.
    expect(await me.mutation(api.dropbox.answerMove, { kind: "project", id: pid, yes: true })).toEqual({ moved: true });
    expect((await t.run((ctx) => ctx.db.get(pid)))!).toMatchObject({ client: "Acme" });
  });

  test("R8.3 (N-M2) the editor makes the folder that \"where to render\" names, for a project whose name a folder can't hold: no second project", async () => {
    const { t, fo } = await setup(false);
    const ids = await t.run(async (ctx) => {
      const c = await ctx.db.insert("clients", { name: "Acme", createdAt: 1, dropboxFolder: "/clients/acme", dropboxId: "id:c" });
      const p = await ctx.db.insert("projects", { name: "Recap: Day 2", jobNumber: "26300", client: "Acme", createdAt: 1 });
      await ctx.db.patch(p, { clientId: c });
      const v = await ctx.db.insert("videos", { projectId: p, title: "Interview", createdAt: 1, updatedAt: 1 });
      return { p, v };
    });
    const where = (await t.query(internal.connector.nextRenderFor, { videoId: ids.v })) as { render_into: string };
    expect(where.render_into).toBe("Dropbox › Apps/Wrangler Review/Clients/Acme/26300 Recap- Day 2/Interview/");
    const path = where.render_into.replace("Dropbox › Apps/Wrangler Review", "").replace(/\/$/, "");
    await fo([[path.slice(0, path.lastIndexOf("/")), "id:p"], [path, "id:v"]]);
    const projects = await t.run((ctx) => ctx.db.query("projects").collect());
    expect(projects.map((p) => [p.name, p.jobNumber, p.dropboxFolder])).toEqual([["Recap: Day 2", "26300", "/clients/acme/26300 recap- day 2"]]);
    expect((await t.run((ctx) => ctx.db.query("videos").collect())).map((x) => [x._id === ids.v, x.dropboxFolder])).toEqual([[true, "/clients/acme/26300 recap- day 2/interview"]]);
  });

  test("R8.4 (N-M4) an old folder that went away comes back under another name after a new one took its place: the new one's files stay where they are", async () => {
    const { t, fo } = await setup(false);
    await fo([["/Clients/Acme", "id:c"], ["/Clients/Acme/Recap", "id:p"], ["/Clients/Acme/Recap/Interview", "id:Y"]]);
    const V = (await t.run((ctx) => ctx.db.query("videos").first()))!;
    await t.run((ctx) => ctx.db.patch(V._id, { title: "Interview Long" })); // renamed on the portal, switch off: folder keeps its name
    await fo([], ["/Clients/Acme/Recap/Interview"]); // dragged out of the app folder
    await fo([["/Clients/Acme/Recap/Interview", "id:Z"]]); // a fresh folder of the same name: a new video
    const W = (await t.run((ctx) => ctx.db.query("videos").collect())).find((x) => x.dropboxId === "id:Z")!;
    expect(W._id).not.toBe(V._id);
    const ids = await t.run(async (ctx) => {
      const ver = await ctx.db.insert("versions", { videoId: W._id, number: 1, status: "ready", bunnyGuid: "g", fileName: "w.mp4", fileSize: 5, startTimecode: "01:00:00:00", createdAt: 1, dropboxPath: "/Clients/Acme/Recap/Interview/w.mp4" } as never);
      const drop = await ctx.db.insert("dropFiles", { pathLower: "/clients/acme/recap/interview/w.mp4", pathDisplay: "/Clients/Acme/Recap/Interview/w.mp4", rev: "r1", size: 5, status: "imported", versionId: ver, dbxId: "id:w", contentHash: "hw", firstSeenAt: 1, lastChangeAt: 1, checks: 0 });
      const final = await ctx.db.insert("deliveryFiles", { projectId: W.projectId, kind: "dropbox", dropboxPath: "/clients/acme/recap/interview/w.mp4", name: "w.mp4", note: "Dropbox", createdAt: 1 } as never);
      return { ver, drop, final };
    });
    await fo([["/Clients/Acme/Recap/Interview (old)", "id:Y"]]); // the old folder dragged back in
    expect(await t.run(async (ctx) => [(await ctx.db.get(ids.ver))!.dropboxPath, (await ctx.db.get(ids.drop))!.pathLower, (await ctx.db.get(ids.final))!.dropboxPath, (await ctx.db.get(W._id))!.dropboxFolder])).toEqual(
      ["/Clients/Acme/Recap/Interview/w.mp4", "/clients/acme/recap/interview/w.mp4", "/clients/acme/recap/interview/w.mp4", "/clients/acme/recap/interview"]);
    // The old video follows its own folder again.
    expect((await t.run((ctx) => ctx.db.get(V._id)))!).toMatchObject({ dropboxFolder: "/clients/acme/recap/interview (old)" });
    expect((await t.run((ctx) => ctx.db.get(V._id)))!.dropboxWas).toBeUndefined();
  });

  test("R8.5 (N-L1) a render still waiting when its project folder is renamed, the rename seen over two pages (the deleted half first): still imported", async () => {
    const { t, fo } = await setup(false);
    await fo([["/Clients/Acme", "id:c"], ["/Clients/Acme/Recap", "id:p"], ["/Clients/Acme/Recap/Teaser", "id:v"]]);
    await t.mutation(internal.dropbox.recordFiles, { files: [{ ...F("/Clients/Acme/Recap/Teaser/cut.mp4"), rev: "r1", size: 9, id: "id:f", contentHash: "h1" }] });
    await t.mutation(internal.dropbox.recordRemoved, { pathsLower: ["/clients/acme/recap"] });
    await fo([], ["/Clients/Acme/Recap"]);
    expect(await t.mutation(internal.dropbox.recordFiles, { files: [{ ...F("/Clients/Acme/Recap 2026/Teaser/cut.mp4"), rev: "r2", size: 9, id: "id:f", contentHash: "h1" }] })).toBe(1);
    await fo([["/Clients/Acme/Recap 2026", "id:p"], ["/Clients/Acme/Recap 2026/Teaser", "id:v"]]);
    expect((await t.run((ctx) => ctx.db.query("dropFiles").collect())).map((r) => [r.pathLower, r.status])).toEqual([["/clients/acme/recap 2026/teaser/cut.mp4", "waiting"]]);
    // A flagged one in the same place stays set aside (the first review's H1).
    await t.run(async (ctx) => { const r = (await ctx.db.query("dropFiles").first())!; await ctx.db.patch(r._id, { status: "flagged", reason: "No video 00012." }); });
    await t.mutation(internal.dropbox.recordRemoved, { pathsLower: ["/clients/acme/recap 2026"] });
    expect(await t.mutation(internal.dropbox.recordFiles, { files: [{ ...F("/Clients/Acme/Recap 26/Teaser/cut.mp4"), rev: "r3", size: 9, id: "id:f", contentHash: "h1" }] })).toBe(0);
    expect((await t.run((ctx) => ctx.db.query("dropFiles").first()))!.status).toBe("skipped");
  });

  test("R8.6 (N-L3) files set aside for sitting loose in a project's folder stay set aside when the folder is renamed; moved into a video's folder, they're looked at", async () => {
    const { t } = await setup(false);
    await t.run(async (ctx) => {
      for (const n of ["a", "b"]) await ctx.db.insert("dropFiles", { pathLower: `/projects/reel/${n}.mov`, pathDisplay: `/Projects/Reel/${n}.mov`, rev: "r1", size: 1, dbxId: `id:${n}`, contentHash: `h${n}`, status: "skipped", folderRule: true, reason: "It's loose.", firstSeenAt: 1, lastChangeAt: 1, checks: 0 });
    });
    expect(await t.mutation(internal.dropbox.recordFiles, { files: [
      { ...F("/Projects/Reel 2026/a.mov"), rev: "r2", size: 1, id: "id:a", contentHash: "ha" },
      { ...F("/Projects/Reel 2026/Teaser/b.mov"), rev: "r2", size: 1, id: "id:b", contentHash: "hb" },
    ] })).toBe(1);
    const rows = Object.fromEntries((await t.run((ctx) => ctx.db.query("dropFiles").collect())).map((r) => [r.pathDisplay, [r.status, r.folderRule ?? null]]));
    expect(rows).toEqual({ "/Projects/Reel 2026/a.mov": ["skipped", true], "/Projects/Reel 2026/Teaser/b.mov": ["waiting", null] });
  });
});

// N-H1: Convex lets one step read about 4,096 index ranges and 32,000 documents. convex-test enforces those limits
// when asked (transactionLimits). A Dropbox page carries up to about 2,000 entries; the sync hands it over in slices.
describe("R8: one Dropbox page, within Convex's limits", () => {
  test("R8.7 (N-H1) the first sync after deploy (Dropbox's ids read for everything known) and then a client renamed in Dropbox, each a full page, go through", async () => {
    const t = convexTest({ schema, modules, transactionLimits: true } as never) as ReturnType<typeof convexTest>;
    const A = await t.run((ctx) => ctx.db.insert("businesses", { slug: "wrangler", name: "Wrangler Productions", createdAt: 0 }));
    await t.mutation(internal.dropbox.saveConnection, { asBusiness: A, accountId: "dbid:x", email: "heston@wranglerproductions.com", refreshToken: "RT", accessToken: "AT", accessExpiresAt: Date.now() + 3_600_000, cursor: "c0" });
    // Acme: 10 projects with 8 video folders each and 60 plain footage folders; 1,300 files, 800 of them renders.
    const P = 10, V = 8, PLAIN = 60, RENDERS = 800, FOOTAGE = 500;
    const folders: Array<{ path: string; id: string }> = [{ path: "/Clients/Acme", id: "id:c" }];
    const files: Array<{ path: string; id: string; hash: string; render: boolean }> = [];
    for (let p = 0; p < P; p++) {
      folders.push({ path: `/Clients/Acme/Job ${p}`, id: `id:p${p}` });
      for (let v = 0; v < V; v++) folders.push({ path: `/Clients/Acme/Job ${p}/Cut ${v}`, id: `id:v${p}-${v}` });
      for (let k = 0; k < PLAIN; k++) folders.push({ path: `/Clients/Acme/Job ${p}/Footage/Card ${k}`, id: `id:x${p}-${k}` });
    }
    for (let i = 0; i < RENDERS; i++) files.push({ path: `/Clients/Acme/Job ${i % P}/Cut ${Math.floor(i / P) % V}/r${i}.mp4`, id: `id:r${i}`, hash: `hr${i}`, render: true });
    for (let i = 0; i < FOOTAGE; i++) files.push({ path: `/Clients/Acme/Job ${i % P}/Footage/Card ${i % PLAIN}/a${i}.mov`, id: `id:a${i}`, hash: `ha${i}`, render: false });
    expect(folders.length + files.length).toBeGreaterThan(1990);
    // What the portal knew before this deploy (no Dropbox ids yet).
    await t.run(async (ctx) => {
      const c = await ctx.db.insert("clients", { businessId: A, name: "Acme", createdAt: 1, dropboxFolder: "/clients/acme" } as never);
      for (let p = 0; p < P; p++) {
        const pid = await ctx.db.insert("projects", { businessId: A, name: `Job ${p}`, client: "Acme", clientId: c, createdAt: 1, dropboxFolder: `/clients/acme/job ${p}` } as never);
        for (let v = 0; v < V; v++) await ctx.db.insert("videos", { businessId: A, projectId: pid, title: `Cut ${v}`, createdAt: 1, updatedAt: 1, dropboxFolder: `/clients/acme/job ${p}/cut ${v}` } as never);
      }
    });
    const videoOf = await t.run(async (ctx) => Object.fromEntries((await ctx.db.query("videos").collect()).map((x) => [x.dropboxFolder!, x._id])));
    for (let start = 0; start < files.length; start += 250) {
      await t.run(async (ctx) => {
        for (const f of files.slice(start, start + 250)) {
          const lower = f.path.toLowerCase();
          const ver = f.render ? await ctx.db.insert("versions", { businessId: A, videoId: videoOf[lower.slice(0, lower.lastIndexOf("/"))] as Id<"videos">, number: 1, status: "ready", bunnyGuid: "g", fileName: "r.mp4", fileSize: 1, startTimecode: "01:00:00:00", createdAt: 1, dropboxPath: f.path } as never) : undefined;
          await ctx.db.insert("dropFiles", { businessId: A, pathLower: lower, pathDisplay: f.path, rev: "r1", size: 1, status: f.render ? "imported" : "existing", ...(ver ? { versionId: ver } : {}), firstSeenAt: 1, lastChangeAt: 1, checks: 0 } as never);
        }
      });
    }
    // Dropbox: the first page lists everything (for the ids); the next, from the saved cursor, is the client's folder
    // renamed "Acme Co" (the old path as deleted, every folder and file under the new one, each with a new revision).
    const moved = (p: string) => p.replace("/Clients/Acme", "/Clients/Acme Co");
    const entry = (path: string, more: Record<string, unknown>) => ({ path_lower: path.toLowerCase(), path_display: path, ...more });
    const listing = [...folders.map((f) => entry(f.path, { ".tag": "folder", id: f.id })), ...files.map((f) => entry(f.path, { ".tag": "file", id: f.id, content_hash: f.hash, rev: "r1", size: 1 }))];
    const renamed = [{ ".tag": "deleted", path_lower: "/clients/acme", path_display: "/Clients/Acme" }, ...folders.map((f) => entry(moved(f.path), { ".tag": "folder", id: f.id })), ...files.map((f) => entry(moved(f.path), { ".tag": "file", id: f.id, content_hash: f.hash, rev: "r2", size: 1 }))];
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
      if (url.endsWith("/files/list_folder")) return json({ entries: listing, cursor: "c-full", has_more: false });
      if (url.endsWith("/files/list_folder/continue") && body.cursor === "c0") return json({ entries: renamed, cursor: "c1", has_more: false });
      return new Response(JSON.stringify({ error_summary: `unexpected ${url}` }), { status: 500 });
    });
    const r = await t.action(internal.dropbox.sync, { asBusiness: A } as never) as { error?: string };
    expect(r.error).toBeUndefined();
    const after = await t.run(async (ctx) => ({
      conn: await ctx.db.query("dropbox").first(),
      client: (await ctx.db.query("clients").first())!,
      versions: (await ctx.db.query("versions").collect()).map((x) => x.dropboxPath!),
      drops: await ctx.db.query("dropFiles").collect(),
      projects: (await ctx.db.query("projects").collect()).map((x) => x.dropboxFolder!),
      videos: (await ctx.db.query("videos").collect()).length,
    }));
    expect(after.conn).toMatchObject({ cursor: "c1" });
    expect(after.conn!.lastError).toBeUndefined();
    expect(after.conn!.idsAt).toBeTypeOf("number");
    expect(after.client).toMatchObject({ name: "Acme Co", dropboxFolder: "/clients/acme co", dropboxId: "id:c" });
    expect(after.versions.every((p) => p.startsWith("/Clients/Acme Co/"))).toBe(true);
    expect(after.drops.length).toBe(files.length);
    expect(after.drops.every((d) => d.pathLower.startsWith("/clients/acme co/") && (d.status === "imported" || d.status === "existing"))).toBe(true);
    expect(after.projects.every((p) => p.startsWith("/clients/acme co/"))).toBe(true);
    expect(after.videos).toBe(P * V); // nothing new made of the footage folders (marked plain at the id read)
  }, 300_000);
});
