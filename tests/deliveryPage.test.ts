// C-095 to C-099 (Dec 22): the redrawn Delivery.
//   T-DP.1 folders in folders with any kind of file: moving, the limits, removing; another business reaches nothing
//   T-DP.2 a link to one folder shows only that folder and what's inside it, never its parents, neighbours or their files
//   T-DP.3 a password: before it's right nothing at all comes back (page, files, comments, downloads); five wrong lock it
//   T-DP.4 off, past its day, ended or its folder gone: nothing; a client's links and the business's are kept apart
//   T-DP.5 downloads off is refused on the server, not only hidden
//   T-DP.6 comments only where they're on; one link never sees another's
//   T-DP.7 older versions only where they're on, and never a newer one
//   T-DP.8 uploads: into Dropbox (a new file only) or kept in the portal; a stranger's upload is refused
//   T-DP.9 pictures and Dropbox's ids: read only, one time; a moved file is still found
//   T-DP.10 the page's look: a cover or name from outside a shared folder isn't shown
//   T-DP.12 (review M1) a password holds for the team too, unless they run deliveries; so does commenting as the business
//   T-DP.13 (review M5) a folder moved inside an unpublished one is off through its own link too
//   T-DP.14 (review M4, L7) a big folder comes off in one go, and its pictures and comments with it; so does a deleted project's delivery
//   T-DP.15 (review L6) a file moved in Dropbox is followed only when it's the same file, still in this client's folders
//   T-DP.16 (review L10) an upload stops when whoever started it is off the team
//   T-DP.17 clients and projects are added from Delivery's menu: real ones, nobody told, nothing half-made
//   T-DP.18 a link that's off can be set up before it's turned on again, and keeps its address
//   T-DP.11 Review knows which cuts are in Delivery; adding one leaves every other version and the Final mark alone
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { world } from "./payHarness";

const api = anyApi, internal = anyApi;
process.env.FILE_LINK_SECRET = "test-secret";
process.env.CONVEX_SITE_URL = "https://site.example";
beforeEach(() => vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }))); // nothing leaves a test
afterEach(() => vi.unstubAllGlobals());
const drop = (name: string, size = 1000) => ({ kind: "dropbox" as const, path: `/projects/26127 launch/${name.toLowerCase()}`, name, size });

/** Brand (Logos (mark.png, guide.pdf), hero.jpg), Films (film.mp4), and Drafts, not published. */
async function setup() {
  const w = await world();
  await w.t.run(async (ctx) => {
    await ctx.db.patch(w.p, { dropboxFolder: "/Projects/26127 Launch" });
    const owner = (await ctx.db.query("users").first())!._id;
    const s = await ctx.db.insert("shares", { businessId: w.A, token: "tok-proj-1", kind: "project", projectId: w.p, access: "comment", who: "invited", allVersions: true, downloads: false, emailNewVersions: true, createdAt: 0, createdBy: owner });
    await ctx.db.insert("shareMembers", { businessId: w.A, shareId: s, email: "maya@harbor.example", addedAt: 0 });
  });
  const deliveryId = await w.heston.mutation(api.delivery.ensure, { projectId: w.p });
  const folder = (title: string, parentId?: Id<"deliveryItems">): Promise<Id<"deliveryItems">> => w.heston.mutation(api.delivery.addAlbum, { deliveryId, title, ...(parentId ? { parentId } : {}) });
  const brand = await folder("Brand"), logos = await folder("Logos", brand), films = await folder("Films");
  await w.heston.mutation(api.delivery.addFiles, { itemId: logos, files: [drop("mark.png"), drop("guide.pdf")] });
  await w.heston.mutation(api.delivery.addFiles, { itemId: brand, files: [drop("hero.jpg")] });
  await w.heston.mutation(api.delivery.addFiles, { itemId: films, files: [drop("film.mp4")] });
  await w.heston.mutation(api.delivery.publish, { deliveryId, tell: false });
  const drafts = await folder("Drafts", logos);
  await w.heston.mutation(api.delivery.addFiles, { itemId: drafts, files: [drop("rough.jpg")] });
  const files = await w.t.run(async (ctx) => Object.fromEntries((await ctx.db.query("deliveryAssets").collect()).map((x) => [x.name, x._id])));
  const link = async (itemId?: Id<"deliveryItems">, more: object = {}) => {
    const l = await w.heston.mutation(api.deliveryLinks.create, { deliveryId, ...(itemId ? { itemId } : {}) });
    if (Object.keys(more).length) await w.heston.mutation(api.deliveryLinks.update, { linkId: l.linkId, ...more });
    return l as { linkId: Id<"deliveryLinks">; token: string };
  };
  return { w, deliveryId, brand, logos, films, drafts, files, link, folder };
}

/** A stand-in Dropbox: answers for the files it has, and keeps every call made to it. */
function fakeDropbox(files: Record<string, { id: string; size: number }>) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const path = String(input).replace(/^https:\/\/(api|content)\.dropboxapi\.com\/2/, "");
    calls.push(path);
    const h = (init?.headers ?? {}) as Record<string, string>;
    const body = h["Dropbox-API-Arg"] ? JSON.parse(h["Dropbox-API-Arg"]) : init?.body && typeof init.body === "string" ? JSON.parse(init.body) : {};
    const at = (p: string) => Object.entries(files).find(([k, f]) => k === String(p).toLowerCase() || f.id === p);
    const ok = (o: unknown) => new Response(JSON.stringify(o)), none = () => new Response(JSON.stringify({ error_summary: "path/not_found/." }), { status: 409 });
    const meta = (p: string) => { const f = at(p); return f ? { ".tag": "file", id: f[1].id, size: f[1].size, name: f[0].split("/").pop(), path_lower: f[0], path_display: f[0] } : null; };
    if (path === "/files/get_metadata") { const m = meta(body.path); return m ? ok(m) : none(); }
    if (path === "/files/get_temporary_link") return at(body.path) ? ok({ link: `https://dl.example/${at(body.path)![0]}` }) : none();
    if (path === "/files/get_thumbnail_batch") return ok({ entries: body.entries.map((e: { path: string }) => (meta(e.path) ? { ".tag": "success", metadata: meta(e.path), thumbnail: btoa("pic") } : { ".tag": "failure" })) });
    if (path === "/files/get_thumbnail_v2") return at(body.resource.path) ? new Response("large picture") : none();
    if (path === "/files/list_folder") return ok({ entries: [{ name: "clip.mp4" }], has_more: false });
    if (path === "/files/get_temporary_upload_link") { files[body.commit_info.path.toLowerCase()] = { id: "id:new", size: 5 }; return ok({ link: "https://up.example/1" }); }
    throw new Error(`Dropbox isn't asked for ${path}`);
  }));
  return calls;
}
const connect = (w: Awaited<ReturnType<typeof world>>) => w.t.run((ctx) => ctx.db.insert("dropbox", { businessId: w.A, accountId: "acct-a", refreshToken: "ra", accessToken: "at", accessExpiresAt: Date.now() + 3_600_000, connectedAt: 0 } as never));

describe("delivery page", () => {
  test("T-DP.1 folders in folders, any file", async () => {
    const { w, deliveryId, brand, logos, films, files, folder } = await setup();
    await expect(w.heston.mutation(api.delivery.editItem, { itemId: brand, parentId: logos })).rejects.toThrow(/inside itself/);
    await expect(w.heston.mutation(api.delivery.editItem, { itemId: brand, parentId: brand })).rejects.toThrow(/inside itself/);
    let at = films;
    for (let i = 2; i <= 6; i++) at = await folder(`Level ${i}`, at);
    await expect(folder("Level 7", at)).rejects.toThrow(/6 deep/);
    await expect(w.heston.mutation(api.delivery.editItem, { itemId: brand, parentId: at })).rejects.toThrow(/6 deep/);
    // To the top and back under another folder; then a file into another folder.
    await w.heston.mutation(api.delivery.editItem, { itemId: logos, parentId: null });
    await w.heston.mutation(api.delivery.editItem, { itemId: logos, parentId: films });
    await w.heston.mutation(api.delivery.moveAssets, { assetIds: [files["hero.jpg"]], to: films });
    const g = await w.heston.query(api.delivery.get, { projectId: w.p });
    const of = (id: string) => g.delivery.items.find((i: { _id: string }) => i._id === id);
    expect(of(logos).parentId).toBe(films);
    expect(of(films).assets.map((x: { name: string; media: string }) => [x.name, x.media])).toEqual([["film.mp4", "video"], ["hero.jpg", "photo"]]);
    // Another business's owner, and a client, change nothing.
    for (const who of [w.boss, w.maya, w.t]) {
      await expect(who.mutation(api.delivery.addAlbum, { deliveryId, title: "X" })).rejects.toThrow();
      await expect(who.mutation(api.delivery.moveAssets, { assetIds: [files["hero.jpg"]], to: null }).then((r: { moved: number }) => { if (!r.moved) throw new Error("nothing"); })).rejects.toThrow();
      await expect(who.mutation(api.delivery.setLook, { deliveryId, title: "X" })).rejects.toThrow();
      await expect(who.mutation(api.deliveryLinks.create, { deliveryId })).rejects.toThrow();
    }
    // Removing a folder takes everything inside it, and turns links into it off.
    const l = await w.heston.mutation(api.deliveryLinks.create, { deliveryId, itemId: logos });
    await w.heston.mutation(api.delivery.removeItem, { itemId: films });
    const left = await w.t.run(async (ctx) => ({ folders: (await ctx.db.query("deliveryItems").collect()).map((i) => i.title), files: (await ctx.db.query("deliveryAssets").collect()).length, on: (await ctx.db.get(l.linkId as Id<"deliveryLinks">))!.on }));
    expect(left).toEqual({ folders: ["Video", "Brand"], files: 0, on: false });
  });

  test("T-DP.2 a link to one folder shows only what's inside it", async () => {
    const { w, logos, brand, files, link } = await setup();
    const { token } = await link(logos);
    const s = await w.t.query(api.delivery.shared, { token });
    expect(s).toMatchObject({ state: "open", business: "Wrangler Productions", by: null, page: { title: "Logos", description: null } });
    expect(s.items.map((i: { title: string; parentId: unknown; assets: Array<{ name: string }> }) => [i.title, i.parentId, i.assets.map((x) => x.name)])).toEqual([["Logos", null, ["mark.png", "guide.pdf"]]]);
    const text = JSON.stringify(s);
    for (const hidden of ["Brand", "Films", "Drafts", "Launch", "hero", "film.mp4", "rough", "Harbor", brand]) expect(text).not.toContain(hidden);
    for (const name of ["hero.jpg", "film.mp4", "rough.jpg"]) {
      await expect(w.t.action(api.delivery.assetUrl, { assetId: files[name], token, use: "view" })).rejects.toThrow(/isn't available/);
      await expect(w.t.mutation(api.delivery.downloaded, { assetId: files[name], token })).rejects.toThrow(/isn't available/);
    }
    // The folder above opens with everything inside it, except what isn't published.
    const up = await w.t.query(api.delivery.shared, { token: (await link(brand)).token });
    expect(up.items.map((i: { title: string; parentId: unknown }) => [i.title, i.parentId])).toEqual([["Brand", null], ["Logos", brand]]);
    // A published file moved into a folder that isn't published leaves the link until Publish.
    const all = (await link()).token;
    await w.heston.mutation(api.delivery.moveAssets, { assetIds: [files["mark.png"]], to: (await w.t.run((ctx) => ctx.db.query("deliveryItems").collect())).find((i) => i.title === "Drafts")!._id });
    expect(JSON.stringify(await w.t.query(api.delivery.shared, { token: all }))).not.toContain("mark.png");
    await expect(w.t.action(api.delivery.assetUrl, { assetId: files["mark.png"], token: all })).rejects.toThrow(/isn't available/);
  });

  test("T-DP.3 a password gives nothing until it's right", async () => {
    const { w, files, link } = await setup();
    await expect(link(undefined, { passcode: "short" })).rejects.toThrow(/at least 8/);
    const { token, linkId } = await link(undefined, { passcode: "harbor-2026", comments: true, name: "Press kit" });
    const locked = { state: "passcode", by: null, business: null, keptUntil: null, downloads: false, items: [] };
    const asset = { assetId: files["hero.jpg"], token };
    for (const proof of [undefined, "", "0".repeat(64), "harbor-2026"]) {
      const p = proof === undefined ? {} : { proof };
      for (const who of [w.t, w.maya, w.boss]) expect(await who.query(api.delivery.shared, { token, ...p })).toEqual(locked);
      await expect(w.t.action(api.delivery.assetUrl, { ...asset, ...p, use: "view" })).rejects.toThrow(/isn't available/);
      await expect(w.t.mutation(api.delivery.downloaded, { ...asset, ...p })).rejects.toThrow(/isn't available/);
      await expect(w.t.query(api.deliveryLinks.comments, { ...asset, ...p })).rejects.toThrow(/isn't available/);
      await expect(w.t.mutation(api.deliveryLinks.comment, { ...asset, ...p, name: "A", text: "hi" })).rejects.toThrow(/isn't available/);
    }
    expect(await w.t.mutation(api.deliveryLinks.unlock, { token, passcode: "wrong-one" })).toEqual({ state: "wrong" });
    const r = await w.t.mutation(api.deliveryLinks.unlock, { token, passcode: " harbor-2026 " });
    expect(r.state).toBe("ok");
    expect((await w.t.query(api.delivery.shared, { token, proof: r.proof })).items.length).toBeGreaterThan(0);
    // The owner's side skips it. What they get names no password, and neither does the panel's list.
    expect((await w.heston.query(api.delivery.shared, { token })).state).toBe("open");
    const listed = await w.heston.query(api.deliveryLinks.list, { deliveryId: (await w.t.run((ctx) => ctx.db.query("deliveries").first()))!._id });
    expect(listed.at(-1)).toMatchObject({ password: true, name: "Press kit" });
    expect(JSON.stringify(listed)).not.toMatch(/passcodeHash|harbor-2026/);
    // A new password closes the pages the old one had opened.
    await w.heston.mutation(api.deliveryLinks.update, { linkId, passcode: "another-one" });
    expect(await w.t.query(api.delivery.shared, { token, proof: r.proof })).toEqual(locked);
    // Five wrong in a row lock it, for the right one too.
    for (let i = 0; i < 4; i++) expect((await w.t.mutation(api.deliveryLinks.unlock, { token, passcode: "nope-nope" })).state).toBe("wrong");
    expect((await w.t.mutation(api.deliveryLinks.unlock, { token, passcode: "nope-nope" })).state).toBe("locked");
    expect((await w.t.mutation(api.deliveryLinks.unlock, { token, passcode: "another-one" })).state).toBe("locked");
  });

  test("T-DP.4 off, past its day, ended; whose link it is", async () => {
    const { w, deliveryId, files, link } = await setup();
    const { token, linkId } = await link();
    expect((await w.t.query(api.delivery.shared, { token })).state).toBe("open");
    await expect(w.heston.mutation(api.deliveryLinks.update, { linkId, expiresAt: Date.now() - 1 })).rejects.toThrow(/hasn't passed/);
    await w.t.run((ctx) => ctx.db.patch(linkId, { expiresAt: Date.now() - 1 }));
    expect(await w.t.query(api.delivery.shared, { token })).toEqual({ state: "expired", by: null, business: null, keptUntil: null, downloads: false, items: [] });
    await expect(w.t.action(api.delivery.assetUrl, { assetId: files["hero.jpg"], token })).rejects.toThrow(/isn't available/);
    await w.heston.mutation(api.deliveryLinks.update, { linkId, expiresAt: null, on: false });
    expect(await w.t.query(api.delivery.shared, { token })).toBeNull();
    // A client can't change the business's link, nor the business a client's.
    await expect(w.maya.mutation(api.delivery.setLink, { linkId, on: true })).rejects.toThrow(/isn't yours/);
    const hers = await w.maya.mutation(api.delivery.makeLink, { deliveryId, downloads: true });
    const hersId = (await w.t.run((ctx) => ctx.db.query("deliveryLinks").withIndex("by_token", (q) => q.eq("token", hers.token)).first()))!._id;
    await expect(w.heston.mutation(api.deliveryLinks.update, { linkId: hersId, downloads: false })).rejects.toThrow(/isn't here/);
    expect((await w.maya.query(api.delivery.forClient, {}))[0].links).toHaveLength(1);
    // Opens are counted for others, not for the owner's side, and not twice in ten minutes.
    await w.heston.mutation(api.deliveryLinks.update, { linkId, on: true });
    await w.heston.mutation(api.deliveryLinks.opened, { token });
    for (let i = 0; i < 3; i++) await w.t.mutation(api.deliveryLinks.opened, { token });
    expect((await w.t.run((ctx) => ctx.db.get(linkId)))!.opens).toBe(1);
    // The delivery's own end still ends every link.
    await w.t.run((ctx) => ctx.db.patch(deliveryId, { state: "ended" }));
    expect(await w.t.query(api.delivery.shared, { token })).toBeNull();
  });

  test("T-DP.5 downloads off is off on the server", async () => {
    const { w, files, link } = await setup();
    await connect(w);
    fakeDropbox({ "/projects/26127 launch/hero.jpg": { id: "id:hero", size: 1000 }, "/projects/26127 launch/guide.pdf": { id: "id:guide", size: 1000 }, "/projects/26127 launch/film.mp4": { id: "id:film", size: 1000 } });
    const { token, linkId } = await link(undefined, { downloads: false });
    const url = (name: string, use?: string) => w.t.action(api.delivery.assetUrl, { assetId: files[name], token, ...(use ? { use } : {}) });
    for (const name of ["hero.jpg", "guide.pdf", "film.mp4"]) await expect(url(name, "download")).rejects.toThrow(/Downloads are off/);
    // To look at: a picture made of the photo, never the photo; no document at all; a video plays.
    for (const use of ["view", undefined]) {
      expect((await url("hero.jpg", use)).url).toMatch(/^https:\/\/site\.example\/fl\//);
      await expect(url("guide.pdf", use)).rejects.toThrow(/no preview/);
      expect((await url("film.mp4", use)).download).toBe(false);
    }
    await w.t.mutation(api.delivery.downloaded, { assetId: files["hero.jpg"], token });
    expect(await w.t.run((ctx) => ctx.db.query("downloads").collect())).toEqual([]);
    await w.heston.mutation(api.deliveryLinks.update, { linkId, downloads: true });
    expect((await url("hero.jpg", "download")).url).toBe("https://dl.example//projects/26127 launch/hero.jpg");
    await w.t.mutation(api.delivery.downloaded, { assetId: files["hero.jpg"], token });
    expect((await w.t.run((ctx) => ctx.db.query("downloads").collect()))[0]).toMatchObject({ viewer: "guest", counts: true, name: "hero.jpg" });
  });

  test("T-DP.6 comments", async () => {
    const { w, deliveryId, files, link } = await setup();
    const one = await link(), two = await link(undefined, { comments: true });
    const at = { assetId: files["hero.jpg"] };
    await expect(w.t.mutation(api.deliveryLinks.comment, { ...at, token: one.token, name: "Ann", text: "Love it" })).rejects.toThrow(/Comments are off/);
    await w.heston.mutation(api.deliveryLinks.update, { linkId: one.linkId, comments: true });
    await expect(w.t.mutation(api.deliveryLinks.comment, { ...at, token: one.token, name: " ", text: "x" })).rejects.toThrow(/your name/);
    await w.t.mutation(api.deliveryLinks.comment, { ...at, token: one.token, name: "Ann", text: "Love it" });
    expect((await w.t.query(api.deliveryLinks.comments, { ...at, token: one.token })).map((c: { text: string }) => c.text)).toEqual(["Love it"]);
    expect(await w.t.query(api.deliveryLinks.comments, { ...at, token: two.token })).toEqual([]);
    await w.heston.mutation(api.deliveryLinks.reply, { linkId: one.linkId, ...at, text: "Thank you" });
    const all = await w.heston.query(api.deliveryLinks.allComments, { deliveryId });
    expect(all.map((c: { side: string; name: string }) => [c.side, c.name])).toEqual([["guest", "Ann"], ["business", "Wrangler Productions"]]);
    await expect(w.boss.mutation(api.deliveryLinks.reply, { linkId: one.linkId, ...at, text: "x" })).rejects.toThrow();
    await w.boss.mutation(api.deliveryLinks.removeComment, { commentId: all[0]._id }).catch(() => null);
    expect(await w.heston.query(api.deliveryLinks.allComments, { deliveryId })).toHaveLength(2);
    // Removing the file, or the link, takes its comments with it.
    await w.heston.mutation(api.delivery.removeAsset, at);
    expect(await w.t.run((ctx) => ctx.db.query("deliveryComments").collect())).toEqual([]);
  });

  test("T-DP.7 older versions, never newer ones", async () => {
    const { w, deliveryId, films, link } = await setup();
    const vers = await w.t.run(async (ctx) => {
      const vid = await ctx.db.insert("videos", { businessId: w.A, projectId: w.p, title: "Teaser", createdAt: 1, updatedAt: 1 } as never);
      const out = [];
      for (const number of [1, 2, 3]) out.push(await ctx.db.insert("versions", { businessId: w.A, videoId: vid, number, status: "ready", bunnyGuid: `g${number}`, fileName: "teaser.mp4", fileSize: 10, mp4Heights: [360, 720], startTimecode: "01:00:00:00", createdAt: number } as never));
      return out as Id<"versions">[];
    });
    await w.heston.mutation(api.delivery.addFiles, { itemId: films, files: [{ kind: "version", versionId: vers[1] }] });
    await w.heston.mutation(api.delivery.publish, { deliveryId, tell: false });
    const { token, linkId } = await link(films);
    const cut = async () => (await w.t.query(api.delivery.shared, { token })).items[0].assets.find((x: { name: string }) => /Teaser/.test(x.name));
    const x = await cut();
    expect(x).not.toHaveProperty("older");
    const url = (versionId: Id<"versions">) => w.t.action(api.delivery.assetUrl, { assetId: x._id, token, versionId, use: "view" });
    await expect(url(vers[0])).rejects.toThrow(/isn't available/);
    await w.heston.mutation(api.deliveryLinks.update, { linkId, versions: true });
    expect((await cut()).older).toEqual([{ _id: vers[0], number: 1 }]);
    expect((await url(vers[0])).url).toContain("/g1/play_720p.mp4");
    expect((await url(vers[0])).name).toMatch(/v1\./);
    await expect(url(vers[2])).rejects.toThrow(/isn't available/);
  });

  test("T-DP.8 uploads", async () => {
    const { w, brand, films } = await setup();
    // No Dropbox: small files stay in the portal; big ones say what to do.
    await expect(w.heston.action(api.deliveryMedia.start, { itemId: brand, name: "big.mov", size: 200 * 1024 ** 2 })).rejects.toThrow(/Connect Dropbox/);
    await expect(w.boss.action(api.deliveryMedia.start, { itemId: brand, name: "x.png", size: 5 })).rejects.toThrow();
    await expect(w.maya.action(api.deliveryMedia.start, { itemId: brand, name: "x.png", size: 5 })).rejects.toThrow();
    const u = await w.heston.action(api.deliveryMedia.start, { itemId: brand, name: "Song.wav", size: 5 });
    expect(u.mode).toBe("portal");
    const storageId = await w.t.run((ctx) => ctx.storage.store(new Blob(["12345"])));
    await expect(w.boss.mutation(api.deliveryMedia.finishPortal, { uploadId: u.uploadId, storageId })).rejects.toThrow();
    const { assetId } = await w.heston.mutation(api.deliveryMedia.finishPortal, { uploadId: u.uploadId, storageId });
    expect(await w.t.run((ctx) => ctx.db.get(assetId as Id<"deliveryAssets">))).toMatchObject({ name: "Song.wav", source: "file", published: false, itemId: brand, size: 5 });
    expect((await w.heston.action(api.delivery.assetUrl, { assetId })).url).toMatch(/\/fl\//);
    // With Dropbox: a new file under Delivery files, with a name that's free there.
    await connect(w);
    const calls = fakeDropbox({});
    const d = await w.heston.action(api.deliveryMedia.start, { itemId: films, name: "clip.mp4", size: 5 });
    expect(d).toMatchObject({ mode: "direct", url: "https://up.example/1" });
    const done = await w.heston.action(api.deliveryMedia.finishDirect, { uploadId: d.uploadId });
    expect(await w.t.run((ctx) => ctx.db.get(done.assetId as Id<"deliveryAssets">))).toMatchObject({ dropboxPath: "/delivery files/harbor coffee/26127 launch/clip (2).mp4", dbxId: "id:new", source: "dropbox" });
    expect(calls.filter((c) => /move|delete|copy|create_folder/.test(c))).toEqual([]);
    const { placeFor } = await import("../convex/lib/dropboxPath");
    expect(placeFor("/Delivery files/Harbor Coffee/26127 Launch/00001_Clip_v2.mp4")).toMatchObject({ ok: false, ignore: true });
  });

  test("T-DP.9 pictures and Dropbox's ids", async () => {
    const { w, deliveryId, files, link } = await setup();
    await connect(w);
    const box = { "/projects/26127 launch/hero.jpg": { id: "id:hero", size: 1000 }, "/projects/26127 launch/guide.pdf": { id: "id:guide", size: 1000 } } as Record<string, { id: string; size: number }>;
    const calls = fakeDropbox(box);
    expect(await w.t.action(api.deliveryMedia.settle, { deliveryId, asBusiness: w.A })).toBe(5);
    expect(await w.t.action(api.deliveryMedia.settle, { deliveryId, asBusiness: w.A })).toBe(0); // once
    const row = await w.t.run((ctx) => ctx.db.get(files["hero.jpg"] as Id<"deliveryAssets">));
    expect(row).toMatchObject({ dbxId: "id:hero" });
    expect(row!.previewId).toBeTruthy();
    expect(calls.filter((c) => !/get_thumbnail|get_metadata/.test(c))).toEqual([]);
    // Moved in Dropbox by hand: still found, by its id.
    box["/projects/26127 launch/finals/guide.pdf"] = box["/projects/26127 launch/guide.pdf"]; delete box["/projects/26127 launch/guide.pdf"];
    const { token } = await link();
    expect((await w.t.action(api.delivery.assetUrl, { assetId: files["guide.pdf"], token, use: "download" })).url).toBe("https://dl.example//projects/26127 launch/finals/guide.pdf");
    // The picture is the business's file, and goes with the delivered file.
    const owned = await w.t.run((ctx) => ctx.db.query("fileOwners").withIndex("by_storage", (q) => q.eq("storageId", row!.previewId!)).first());
    expect(owned!.businessId).toBe(w.A);
    await w.heston.mutation(api.delivery.removeAsset, { assetId: files["hero.jpg"] });
    expect(await w.t.run((ctx) => ctx.db.system.get(row!.previewId!))).toBeNull();
  });

  test("T-DP.10 the page's look", async () => {
    const { w, deliveryId, logos, files, link } = await setup();
    const pic = async (assetId: string) => w.t.run(async (ctx) => { const id = await ctx.storage.store(new Blob(["p"], { type: "image/jpeg" })); await ctx.db.patch(assetId as Id<"deliveryAssets">, { previewId: id }); return id; });
    const hero = await pic(files["hero.jpg"]), mark = await pic(files["mark.png"]);
    await w.heston.mutation(api.delivery.setLook, { deliveryId, title: "Harbor, rebranded", description: "Everything we made", cover: { assetId: files["hero.jpg"] }, size: "l", display: "list" });
    const all = await w.t.query(api.delivery.shared, { token: (await link()).token });
    expect(all.page).toMatchObject({ title: "Harbor, rebranded", description: "Everything we made", size: "l", display: "list", layout: "fit", by: "Wrangler Productions" });
    expect(all.page.cover).toContain(hero);
    const one = await w.t.query(api.delivery.shared, { token: (await link(logos)).token });
    expect(one.page.cover).toContain(mark);
    expect(JSON.stringify(one)).not.toMatch(/rebranded|Everything we made/);
    expect(JSON.stringify(one)).not.toContain(hero);
    // A picture of the owner's own: refused when it isn't one; another business can't set it.
    const bad = await w.t.run((ctx) => ctx.storage.store(new Blob(["x"], { type: "text/html" })));
    expect((await w.heston.mutation(api.deliveryMedia.setPicture, { deliveryId, storageId: bad, as: "cover" })).error).toMatch(/PNG, JPG or WebP/);
    const good = await w.t.run(async (ctx) => { const id = await ctx.storage.store(new Blob(["x"])); await ctx.db.patch(id as never, { contentType: "image/png" } as never); return id; }); // the test storage doesn't keep a file's kind; Convex does
    await expect(w.boss.mutation(api.deliveryMedia.setPicture, { deliveryId, storageId: good, as: "cover" })).rejects.toThrow();
    expect((await w.heston.mutation(api.deliveryMedia.setPicture, { deliveryId, storageId: good, as: "cover" })).error).toBeNull();
    expect((await w.t.query(api.delivery.shared, { token: (await link()).token })).page.cover).toContain(good);
    // Review M2: a link to one folder never shows the page's own cover or logo (or the client's), only a picture from inside it.
    await w.t.run(async (ctx) => {
      const logo = await ctx.storage.store(new Blob(["l"])), p = (await ctx.db.get(w.p))!;
      await ctx.db.patch(p.clientId!, { brandKit: { logoFileId: logo } } as never);
    });
    const folder = await w.t.query(api.delivery.shared, { token: (await link(logos)).token });
    expect(folder.page.cover).toContain(mark);
    expect(folder.page.logo).toBeNull();
    expect((await w.t.query(api.delivery.shared, { token: (await link()).token })).page.logo).toContain("https://site.example");
  });

  test("T-DP.11 which cuts are in Delivery", async () => {
    const { w, deliveryId, films, drafts } = await setup();
    const { vid, vers, editor, session } = await w.t.run(async (ctx) => {
      const vid = await ctx.db.insert("videos", { businessId: w.A, projectId: w.p, title: "Teaser", createdAt: 1, updatedAt: 1 } as never);
      const vers = [];
      for (const number of [1, 2, 3]) vers.push(await ctx.db.insert("versions", { businessId: w.A, videoId: vid, number, status: "ready", bunnyGuid: `g${number}`, fileName: "teaser.mp4", fileSize: 10, startTimecode: "01:00:00:00", createdAt: number } as never));
      const editor = await ctx.db.insert("users", { email: "ed@crew.example", name: "Ed", role: "team" });
      const session = await ctx.db.insert("authSessions", { userId: editor, expirationTime: Date.now() + 3_600_000 });
      await ctx.db.insert("memberships", { businessId: w.A, userId: editor, role: "team", teamRole: "editor", perms: { review: true, projects: true }, email: "ed@crew.example", createdAt: 0 } as never);
      return { vid: vid as Id<"videos">, vers: vers as Id<"versions">[], editor, session };
    });
    const cuts = async (who = w.heston) => await who.query(api.delivery.cuts, { videoIds: [vid] });
    expect(await cuts()).toEqual({ shown: [], canAdd: true });
    await w.heston.mutation(api.delivery.addFiles, { itemId: films, files: [{ kind: "version", versionId: vers[1] }] });
    expect((await cuts()).shown).toEqual([{ videoId: vid, versionId: vers[1], number: 2, folder: "Films", live: false }]);
    await w.heston.mutation(api.delivery.addFiles, { itemId: drafts, files: [{ kind: "version", versionId: vers[2] }] });
    await w.heston.mutation(api.delivery.publish, { deliveryId, tell: false });
    expect((await cuts()).shown.map((x: { number: number; live: boolean }) => [x.number, x.live])).toEqual([[2, true], [3, true]]);
    // Nothing else moved: every version is still there and the video isn't marked final.
    expect(await w.t.run(async (ctx) => [(await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", vid)).collect()).length, (await ctx.db.get(vid))!.final ?? null])).toEqual([3, null]);
    // An Editor hears only about projects they're on, and can't add; a client, a stranger and another business hear nothing.
    const ed = w.t.withIdentity({ subject: `${editor}|${session}` });
    expect(await cuts(ed as never)).toEqual({ shown: [], canAdd: false });
    await w.t.run((ctx) => ctx.db.insert("projectTeam", { businessId: w.A, projectId: w.p, userId: editor, createdAt: 0 } as never));
    expect((await cuts(ed as never)).shown).toHaveLength(2);
    // Delivered, then moved to another project of the same client: still in the first one's delivery, which the owner is
    // told and an Editor of the second project alone isn't.
    await w.t.run(async (ctx) => {
      const p = (await ctx.db.get(w.p))!;
      const other = await ctx.db.insert("projects", { businessId: w.A, name: "Second", clientId: p.clientId, createdAt: 0, updatedAt: 0 } as never);
      for (const r of await ctx.db.query("projectTeam").collect()) await ctx.db.patch(r._id, { projectId: other } as never);
      await ctx.db.patch(vid, { projectId: other } as never);
    });
    expect((await cuts()).shown.map((x: { live: boolean }) => x.live)).toEqual([true, true]);
    expect((await cuts(ed as never)).shown).toEqual([]);
    await w.t.run((ctx) => ctx.db.patch(vid, { projectId: w.p } as never));
    await expect(cuts(w.maya)).rejects.toThrow(); await expect(cuts(w.t as never)).rejects.toThrow();
    expect(await cuts(w.boss).catch(() => ({ shown: [] }))).toMatchObject({ shown: [] });
    // Deleting a delivered version takes it off the client's page, and the answer follows; a deleted video is just empty.
    const { token } = await w.heston.mutation(api.deliveryLinks.create, { deliveryId, itemId: films });
    const names = async () => (await w.t.query(api.delivery.shared, { token })).items.flatMap((i: { assets: Array<{ name: string }> }) => i.assets.map((x) => x.name));
    expect(await names()).toContain("Teaser v2.mp4");
    await w.heston.mutation(api.library.deleteVersion, { versionId: vers[1] });
    expect(await names()).not.toContain("Teaser v2.mp4");
    expect((await cuts()).shown.map((x: { number: number }) => x.number)).toEqual([3]);
    await w.heston.mutation(api.library.deleteVideo, { videoId: vid });
    expect((await cuts()).shown).toEqual([]);
  });

  /** A login on the team, with a real session. */
  const member = (w: Awaited<ReturnType<typeof world>>, email: string, teamRole: string, perms: object) => w.t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email, name: email.split("@")[0], role: "team" });
    const m = await ctx.db.insert("memberships", { businessId: w.A, email, userId: u, role: "team", teamRole, perms, createdAt: 1 } as never);
    const s = await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 });
    return { as: `${u}|${s}`, session: s, membership: m };
  });

  test("T-DP.12 a password holds for the team too", async () => {
    const { w, logos, files, link } = await setup();
    const { token } = await link(logos, { passcode: "open sesame", comments: true });
    const books = await member(w, "books@crew.example", "bookkeeper", { payments: true }), ed = await member(w, "ed@crew.example", "editor", { projects: true, review: true }), pro = await member(w, "pro@crew.example", "producer", { projects: true });
    const see = async (subject: string) => await w.t.withIdentity({ subject }).query(api.delivery.shared, { token });
    for (const x of [books, ed]) {
      expect(await see(x.as)).toMatchObject({ state: "passcode", items: [] });
      await expect(w.t.withIdentity({ subject: x.as }).action(api.delivery.assetUrl, { assetId: files["mark.png"], token })).rejects.toThrow(/isn't available/);
    }
    // Someone who runs deliveries needs none, and nobody is handed the password's proof.
    for (const s of [await see(pro.as), await w.heston.query(api.delivery.shared, { token })]) { expect(s.state).toBe("open"); expect(s).not.toHaveProperty("proof"); }
    await w.t.withIdentity({ subject: pro.as }).mutation(api.deliveryLinks.comment, { token, assetId: files["mark.png"], name: "", text: "From us" });
    // With the password a Bookkeeper is a visitor like anyone: under their own name.
    const { proof } = await w.t.mutation(api.deliveryLinks.unlock, { token, passcode: "open sesame" });
    await w.t.withIdentity({ subject: books.as }).mutation(api.deliveryLinks.comment, { token, proof, assetId: files["mark.png"], name: "Bo", text: "Hi" });
    expect((await w.t.query(api.deliveryLinks.comments, { token, proof, assetId: files["mark.png"] })).map((c: { side: string; name: string }) => [c.side, c.name])).toEqual([["business", "Wrangler Productions"], ["guest", "Bo"]]);
    // A session ended on the server is nobody.
    await w.t.run((ctx) => ctx.db.delete(pro.session));
    expect(await see(pro.as)).toMatchObject({ state: "passcode", items: [] });
  });

  test("T-DP.13 a folder moved inside an unpublished one", async () => {
    const { w, deliveryId, brand, logos, files, link, folder } = await setup();
    const { token } = await link(logos);
    const own = await w.maya.mutation(api.delivery.makeLink, { deliveryId, itemId: logos, downloads: true });
    const hold = await folder("Hold back");
    await w.heston.mutation(api.delivery.editItem, { itemId: logos, parentId: hold });
    for (const t of [token, own.token]) {
      expect(await w.t.query(api.delivery.shared, { token: t })).toBeNull();
      await expect(w.t.action(api.delivery.assetUrl, { assetId: files["mark.png"], token: t })).rejects.toThrow(/isn't available/);
    }
    await expect(w.maya.mutation(api.delivery.makeLink, { deliveryId, itemId: logos, downloads: true })).rejects.toThrow(/isn't in this delivery/);
    await w.heston.mutation(api.delivery.editItem, { itemId: logos, parentId: brand });
    expect((await w.t.query(api.delivery.shared, { token })).state).toBe("open");
  });

  test("T-DP.14 a big folder, a link and a deleted project's delivery come off", async () => {
    vi.useFakeTimers();
    try {
      const { w, deliveryId, films, logos, files, link } = await setup();
      const { linkId, token } = await link(logos, { comments: true });
      for (let i = 0; i < 6; i++) await link();
      const pics = await w.t.run(async (ctx) => {
        const out: Id<"_storage">[] = [];
        for (let i = 0; i < 900; i++) {
          const pic = i % 300 ? undefined : await ctx.storage.store(new Blob([`p${i}`]));
          if (pic) { out.push(pic); await ctx.db.insert("fileOwners", { storageId: pic, businessId: w.A, purpose: "delivery-picture", at: 0 }); }
          await ctx.db.insert("deliveryAssets", { businessId: w.A, deliveryId, itemId: films, name: `n${i}.jpg`, source: "dropbox", dropboxPath: `/projects/26127 launch/n${i}.jpg`, ...(pic ? { previewId: pic } : {}), order: i, published: true, createdAt: 0 } as never);
        }
        for (let i = 0; i < 45; i++) await ctx.db.insert("deliveryComments", { businessId: w.A, deliveryId, linkId, assetId: files["mark.png"], side: "guest", name: "G", text: "t", at: i } as never);
        return out;
      });
      const left = () => w.t.run(async (ctx) => ({ films: (await ctx.db.query("deliveryAssets").withIndex("by_item", (q) => q.eq("itemId", films)).collect()).length, pics: (await Promise.all(pics.map((p) => ctx.db.system.get(p)))).filter(Boolean).length, talk: (await ctx.db.query("deliveryComments").collect()).length }));
      await w.heston.mutation(api.delivery.removeItem, { itemId: films });
      expect((await w.t.query(api.delivery.shared, { token: (await link()).token })).items.map((i: { title: string }) => i.title)).not.toContain("Films");
      await w.t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(await left()).toEqual({ films: 0, pics: 0, talk: 45 });
      await w.heston.mutation(api.delivery.removeAsset, { assetId: files["mark.png"] });
      await w.t.finishAllScheduledFunctions(vi.runAllTimers);
      expect((await left()).talk).toBe(0);
      // The project is deleted: its links stop at once, and nothing of the delivery is left behind.
      await w.heston.mutation(api.library.deleteProject, { projectId: w.p });
      expect(await w.t.query(api.delivery.shared, { token })).toBeNull();
      await w.t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(await w.t.run(async (ctx) => (await Promise.all((["deliveries", "deliveryItems", "deliveryAssets", "deliveryLinks", "deliveryComments", "deliveryUploads"] as const).map((t) => ctx.db.query(t).collect()))).flat().length)).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  test("T-DP.15 a file moved in Dropbox", async () => {
    const { w, files, link } = await setup();
    await connect(w);
    const { token } = await link();
    await w.t.run((ctx) => ctx.db.patch(files["guide.pdf"], { dbxId: "id:guide" }));
    const get = () => w.t.action(api.delivery.assetUrl, { assetId: files["guide.pdf"], token, use: "download" });
    fakeDropbox({ "/projects/26127 launch/finals/guide.pdf": { id: "id:guide", size: 1000 } });
    expect((await get()).url).toContain("finals/guide.pdf");
    fakeDropbox({ "/projects/26127 launch/finals/guide.pdf": { id: "id:guide", size: 2000 } }); // saved over
    await expect(get()).rejects.toThrow(/isn't in Dropbox any more/);
    fakeDropbox({ "/projects/26200 other client/guide.pdf": { id: "id:guide", size: 1000 } }); // filed under someone else
    await expect(get()).rejects.toThrow(/isn't in Dropbox any more/);
    // Uploaded here: the client's part of Delivery files is fine; with no client, only the project's own (one-offs share nothing).
    const name = await w.t.run(async (ctx) => { await ctx.db.patch(files["guide.pdf"], { dropboxPath: "/delivery files/one-offs/26127 launch/guide.pdf" }); return (await ctx.db.get((await ctx.db.get(w.p))!.clientId!))!.name.toLowerCase(); });
    fakeDropbox({ [`/delivery files/${name}/tidy/guide.pdf`]: { id: "id:guide", size: 1000 } });
    expect((await get()).url).toContain("tidy/guide.pdf");
    await w.t.run((ctx) => ctx.db.patch(w.p, { clientId: undefined }));
    await expect(get()).rejects.toThrow(/isn't in Dropbox any more/);
    fakeDropbox({ "/delivery files/one-offs/26200 someone else/guide.pdf": { id: "id:guide", size: 1000 } });
    await expect(get()).rejects.toThrow(/isn't in Dropbox any more/);
    fakeDropbox({ "/delivery files/one-offs/26127 launch/old/guide.pdf": { id: "id:guide", size: 1000 } });
    expect((await get()).url).toContain("old/guide.pdf");
  });

  test("T-DP.16 an upload stops when its person leaves the team", async () => {
    const { w, deliveryId, films } = await setup();
    const pro = await member(w, "pro@crew.example", "producer", { projects: true });
    await w.t.run((ctx) => ctx.db.insert("deliveryUploads", { businessId: w.A, deliveryId, itemId: films, name: "big.mov", size: 9, path: "/x", mode: "chunks", token: "tok", email: "pro@crew.example", offset: 0, status: "uploading", expiresAt: Date.now() + 1e6, createdAt: 0 } as never));
    expect(await w.t.query(internal.deliveryMedia.byToken, { token: "tok" })).not.toBeNull();
    await w.t.run((ctx) => ctx.db.patch(pro.membership, { revokedAt: 1 } as never));
    expect(await w.t.query(internal.deliveryMedia.byToken, { token: "tok" })).toBeNull();
  });

  test("T-DP.17 clients and projects are added from the menu", async () => {
    const { w } = await setup();
    const list = async (who = w.heston) => await who.query(api.delivery.list, {});
    const count = () => w.t.run(async (ctx) => ({ clients: (await ctx.db.query("clients").collect()).length, projects: (await ctx.db.query("projects").collect()).length, inbox: (await ctx.db.query("inboxItems" as never).collect()).length }));
    expect((await list()).clients).toEqual([]);
    // A new client: a real one, in the menu before it has a project.
    const c = await w.heston.mutation(api.delivery.addClient, { name: "  Prairie   Fitness " });
    expect(await list()).toMatchObject({ clients: [{ _id: c, name: "Prairie Fitness" }], canAddClients: true });
    expect(await w.heston.query(api.homes.clientChoices, {})).toContainEqual({ _id: c, name: "Prairie Fitness" });
    const before = await count();
    await expect(w.heston.mutation(api.delivery.addClient, { name: "prairie fitness" })).rejects.toThrow(/already a client/);
    await expect(w.heston.mutation(api.delivery.addClient, {})).rejects.toThrow(/name/);
    // One the business has is only shown, not made again.
    expect(await w.heston.mutation(api.delivery.addClient, { clientId: c })).toBe(c);
    expect(await count()).toEqual(before);
    // A new project under it, with its delivery started; and one on its own.
    const p = await w.heston.mutation(api.delivery.addProject, { name: "Spring launch", clientId: c });
    const one = await w.heston.mutation(api.delivery.addProject, { name: "Lake drone" });
    const rows = (await list()).deliveries as Array<{ projectId: string; client: unknown; state: string; folders: unknown[] }>;
    expect(rows.find((r) => r.projectId === p)).toMatchObject({ client: { _id: c }, state: "draft", folders: [{ title: "Video" }] });
    expect(rows.find((r) => r.projectId === one)).toMatchObject({ client: null });
    expect(await w.t.run(async (ctx) => (await ctx.db.query("clients").collect()).length)).toBe(before.clients);
    // Refused: nothing half-made.
    const made = await count();
    await expect(w.heston.mutation(api.delivery.addProject, { name: "  ", clientId: c })).rejects.toThrow(/name/);
    await expect(w.heston.mutation(api.delivery.addProject, { name: "Lost", clientId: "nope" })).rejects.toThrow(/client/);
    expect(await count()).toEqual(made);
    // Off the menu: the client stays, and one with a delivery still shows through it.
    await w.heston.mutation(api.delivery.dropClient, { clientId: c });
    expect((await list()).clients).toEqual([]);
    expect(await w.t.run(async (ctx) => (await ctx.db.get(c as Id<"clients">))?.name)).toBe("Prairie Fitness");
    // Another business can't use this one's client, and someone on the team without the Clients switch can't add or see one.
    for (const [f, a] of [["addClient", { clientId: c }], ["dropClient", { clientId: c }], ["addProject", { name: "X", clientId: c }]] as const) await expect(w.boss.mutation(api.delivery[f], a), f).rejects.toThrow();
    await w.heston.mutation(api.delivery.addClient, { clientId: c });
    expect((await list(w.boss)).clients).toEqual([]);
    const pro = w.t.withIdentity({ subject: (await member(w, "pro@crew.example", "producer", { projects: true })).as });
    expect(await list(pro as never)).toMatchObject({ clients: [], canAddClients: false });
    await expect(pro.mutation(api.delivery.addClient, { name: "Mine" })).rejects.toThrow(/Not allowed/);
    await expect(pro.mutation(api.delivery.addProject, { name: "Mine", clientId: c })).rejects.toThrow(/Not allowed/);
    expect(await pro.mutation(api.delivery.addProject, { name: "Mine" })).toBeTruthy();
    // Nobody was written to.
    expect((await count()).inbox).toBe(before.inbox);
  });

  test("T-DP.18 a link that's off is set up again before it's turned on, at the same address", async () => {
    const { w, link, films } = await setup();
    const l = await link(films, { on: false });
    expect(await w.t.query(api.delivery.shared, { token: l.token })).toBeNull();
    await w.heston.mutation(api.deliveryLinks.update, { linkId: l.linkId, passcode: "quiet-river-9", downloads: false });
    expect(await w.t.query(api.delivery.shared, { token: l.token })).toBeNull();
    await w.heston.mutation(api.deliveryLinks.update, { linkId: l.linkId, on: true });
    expect(await w.t.query(api.delivery.shared, { token: l.token })).toMatchObject({ state: "passcode", items: [] });
    // Its folder removed: it's off for good, and says so.
    await w.heston.mutation(api.delivery.removeItem, { itemId: films });
    await expect(w.heston.mutation(api.deliveryLinks.update, { linkId: l.linkId, on: true })).rejects.toThrow(/folder was removed/);
    await w.heston.mutation(api.deliveryLinks.remove, { linkId: l.linkId });
  });
});
