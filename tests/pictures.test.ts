// C-153 (Heston, Dec 23): "Ability to select images and move to new folder, add to a shoot, board, project or link to
// anything across the app. Can select a whole folder of images and link it". The server side: the three rules of
// convex/lib/pictures.ts, folders, live folder links, the crew's side, and what happens when things are deleted.
import { afterEach, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { world as base } from "./payHarness";
import { PERMS, type Perm } from "../convex/lib/perms";
import { TARGETS, TARGET_KINDS } from "../convex/lib/pictures";

const api = anyApi;
afterEach(() => vi.useRealTimers());
type W = Awaited<ReturnType<typeof world>>;

async function world() {
  const w = await base();
  const more = await w.t.run(async (ctx) => {
    const B = (await ctx.db.query("businesses").withIndex("by_slug", (q) => q.eq("slug", "other")).unique())!._id;
    const shootAt = (date: string) => ctx.db.insert("shoots", { businessId: w.A, projectId: w.p, date, call: "07:00", location: "Lobby", prepare: [], crew: [], status: "scheduled", history: [], createdAt: 0, updatedAt: 0 });
    const shoot = await shootAt("2030-01-02"), later = await shootAt("2030-03-01");
    const boss = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", "boss@other.example")).first())!._id;
    return { B, shoot, later, bossId: boss };
  });
  return { ...w, ...more };
}
async function login(w: W, email: string, role: "team" | "vendor", member: Record<string, unknown>, biz: Id<"businesses"> = w.A) {
  const sub = await w.t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email, name: email.split("@")[0], role, emailVerificationTime: 0 });
    await ctx.db.insert("memberships", { businessId: biz, email, userId: u, role, createdAt: 1, ...member } as never);
    return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`;
  });
  return Object.assign(w.t.withIdentity({ subject: sub }), { uid: sub.split("|")[0] as Id<"users"> });
}
const teamUser = (w: W, email: string, on: Perm[], teamRole = "producer") => login(w, email, "team", { teamRole, perms: Object.fromEntries(PERMS.map((x) => [x, on.includes(x)])) });
/** A crew vendor with a login; booked on Jan 1 to 3 when `status` is given. */
async function crew(w: W, email: string, status?: "offered" | "accepted" | "cancelled", biz: Id<"businesses"> = w.A) {
  const who = await login(w, email, "vendor", {}, biz);
  const ids = await w.t.run(async (ctx) => {
    const vendorId = await ctx.db.insert("vendors", { businessId: biz, name: email.split("@")[0]!, email, roles: [], rates: [], joinedAt: 1, createdAt: 0, updatedAt: 0 } as never) as Id<"vendors">;
    const bookingId = status ? await ctx.db.insert("vendorBookings", { businessId: biz, vendorId, projectId: w.p, role: "Camera", start: "2030-01-01", end: "2030-01-03", rate: { cents: 1, unit: "day" }, status, offeredAt: 0, createdAt: 0, updatedAt: 0 }) : null;
    return { vendorId, bookingId };
  });
  return Object.assign(who, ids);
}
const file = (w: W, type = "image/jpeg", bytes = "x") => w.t.run(async (ctx) => {
  const id = await ctx.storage.store(new Blob([bytes], { type }));
  await ctx.db.patch(id as never, { contentType: type } as never); // the test storage doesn't keep a file's kind; Convex does
  return id;
});
const alive = (w: W, id: string) => w.t.run(async (ctx) => !!(await ctx.db.system.get(id as Id<"_storage">)));
let n = 0;
const still = async (w: W, more: Record<string, unknown> = {}) => ({ storageId: await file(w), key: `capture-${++n}-key`, tool: "viewfinder", name: `Still ${n}`, facts: ["35 mm", "f/2.8"], at: 1000 + n, w: 1920, h: 1080, ...more });
async function save(w: W, who: any, more: Record<string, unknown> = {}): Promise<Id<"pictures">> {
  const r = await who.mutation(api.pictures.save, await still(w, more));
  if (r.error) throw new Error(r.error);
  return r.id;
}
const rows = (w: W, table: "pictures" | "pictureLinks" | "pictureFolders") => w.t.run(async (ctx) => (await ctx.db.query(table).collect()) as any[]);
const on = (who: any, kind: string, itemId: string) => who.query(api.pictureLinks.on, { kind, itemId });
const names = (r: any) => r.pictures.map((p: any) => p.name).sort();
const denied = /Not allowed/;

describe("Pictures (C-153): saving and folders", () => {
  test("P1 a capture is saved once, however often the phone sends it, and the spare file goes", async () => {
    const w = await world(), a = await still(w), thumbId = await file(w, "image/jpeg", "t");
    const first = await w.heston.mutation(api.pictures.save, { ...a, thumbId });
    expect(first).toMatchObject({ again: false });
    const spare = await file(w), again = await w.heston.mutation(api.pictures.save, { ...a, storageId: spare });
    expect(again).toEqual({ id: first.id, again: true });
    expect([await alive(w, spare), await alive(w, a.storageId), await alive(w, thumbId)]).toEqual([false, true, true]);
    // The very same call twice (the answer was lost on the way) keeps its files too.
    expect(await w.heston.mutation(api.pictures.save, { ...a, thumbId })).toEqual({ id: first.id, again: true });
    expect(await alive(w, a.storageId)).toBe(true);
    expect(await w.heston.query(api.pictures.have, { keys: [a.key, "capture-none-key"] })).toEqual([{ key: a.key, id: first.id, name: a.name, folderId: null }]);
    const lib = await w.heston.query(api.pictures.library, {});
    expect(lib.pictures).toMatchObject([{ _id: first.id, name: a.name, tool: "viewfinder", facts: ["35 mm", "f/2.8"], at: a.at, w: 1920, h: 1080, by: "Heston", mine: true, folderId: null }]);
    expect(lib.pictures[0].url).not.toBe(lib.pictures[0].thumb);
    // The key is the person's own: a teammate's phone with the same key is another picture.
    const mate = await teamUser(w, "mate@x.example", ["shoots"]);
    expect(await mate.query(api.pictures.have, { keys: [a.key] })).toEqual([]);
    expect(await mate.mutation(api.pictures.save, { ...a, storageId: await file(w) })).toMatchObject({ again: false });
  });

  test("P2 what isn't a picture, is too big or goes in a folder that's gone is refused, and its file deleted", async () => {
    const w = await world();
    for (const [more, why] of [[{ storageId: await file(w, "image/svg+xml") }, /JPEG/], [{ storageId: await file(w, "video/mp4") }, /JPEG/], [{ thumbId: await file(w, "text/html") }, /small copy/], [{ key: "no" }, /can't be saved/], [{ folderId: "nope" }, /folder/], [{ to: { kind: "shoot", id: "nope" } }, /goes on/]] as const) {
      const a = await still(w, more), r = await w.heston.mutation(api.pictures.save, a);
      expect(r.error).toMatch(why); expect(await alive(w, a.storageId as string)).toBe(false);
    }
    expect(await rows(w, "pictures")).toEqual([]);
    // Another business's file, or one already used for something else here, is never taken or deleted.
    const theirs = await file(w); await w.boss.mutation(api.pictures.save, await still(w, { storageId: theirs }));
    await expect(w.heston.mutation(api.pictures.save, await still(w, { storageId: theirs }))).rejects.toThrow(/isn't one of yours/);
    const used = await still(w); await w.heston.mutation(api.pictures.save, used);
    expect((await w.heston.mutation(api.pictures.save, await still(w, { storageId: used.storageId }))).error).toMatch(/didn't upload/);
    expect([await alive(w, theirs), await alive(w, used.storageId)]).toEqual([true, true]);
  });

  test("P3 several go into a new folder and out again; counts, pages and covers follow", async () => {
    const w = await world(), ids = [await save(w, w.heston), await save(w, w.heston), await save(w, w.heston)];
    const f = await w.heston.mutation(api.pictures.addFolder, { name: "  Lobby   scout ", key: "phone-folder-1" });
    expect(await w.heston.mutation(api.pictures.addFolder, { name: "Again", key: "phone-folder-1" })).toBe(f);
    await w.heston.mutation(api.pictures.move, { ids: [ids[0], ids[1], ids[0]], folderId: f });
    await w.heston.mutation(api.pictures.move, { ids: [ids[0]], folderId: f }); // already there: not counted twice
    expect(await w.heston.query(api.pictures.folders, {})).toMatchObject([{ _id: f, name: "Lobby scout", count: 2, key: "phone-folder-1", links: 0 }]);
    expect((await w.heston.query(api.pictures.library, { folderId: f })).pictures).toHaveLength(2);
    expect((await w.heston.query(api.pictures.library, { unfiled: true })).pictures.map((p: any) => p._id)).toEqual([ids[2]]);
    const g = await w.heston.mutation(api.pictures.addFolder, { name: "Roof" });
    await w.heston.mutation(api.pictures.move, { ids: [ids[1], ids[2]], folderId: g });
    await w.heston.mutation(api.pictures.move, { ids: [ids[0]], folderId: null });
    expect((await w.heston.query(api.pictures.folders, {})).map((x: any) => [x.name, x.count])).toEqual([["Lobby scout", 0], ["Roof", 2]]);
    await w.heston.mutation(api.pictures.remove, { ids: [ids[1]] });
    await w.heston.mutation(api.pictures.renameFolder, { folderId: g, name: "Rooftop" });
    expect((await w.heston.query(api.pictures.folders, {})).map((x: any) => [x.name, x.count])).toEqual([["Lobby scout", 0], ["Rooftop", 1]]);
    await expect(w.heston.mutation(api.pictures.move, { ids: Array(21).fill(ids[0]), folderId: g })).rejects.toThrow(/Up to 20/);
    await expect(w.heston.mutation(api.pictures.move, { ids: [ids[0]], folderId: "nope" })).rejects.toThrow(/folder isn't here/);
  });

  test("P4 a long library comes a page at a time, each picture once", async () => {
    const w = await world(), storageId = await file(w);
    const me = await w.t.run(async (ctx) => { const u = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", "heston@wranglerproductions.com")).first())!._id;
      for (let i = 0; i < 130; i++) await ctx.db.insert("pictures", { businessId: w.A, byId: u, by: "Heston", key: `many-${i}-key`, tool: "sun", name: `S${i}`, facts: [], at: i, storageId, size: 1, w: 1, h: 1, createdAt: 0 }); return u; });
    expect(me).toBeTruthy();
    const seen: string[] = []; let cursor: string | null = null, pages = 0;
    do { const r: any = await w.heston.query(api.pictures.library, { cursor }); seen.push(...r.pictures.map((p: any) => p.name)); cursor = r.next; pages++; } while (cursor && pages < 9);
    expect([pages, seen.length, new Set(seen).size, seen[0], seen[129]]).toEqual([3, 130, 130, "S129", "S0"]);
  });

  test("P5 deleting a folder keeps its pictures; a team member deletes only what they saved, the owner anything", async () => {
    vi.useFakeTimers();
    const w = await world(), mate = await teamUser(w, "mate@x.example", ["shoots"]);
    const f = await w.heston.mutation(api.pictures.addFolder, { name: "Lobby" });
    const a = await still(w, { folderId: f }), mine = (await w.heston.mutation(api.pictures.save, a)).id, theirs = await save(w, mate, { folderId: f });
    for (let i = 0; i < 25; i++) await save(w, mate, { folderId: f });
    await w.heston.mutation(api.pictureLinks.link, { folderId: f, kind: "shoot", itemId: w.shoot });
    await w.heston.mutation(api.pictures.removeFolder, { folderId: f });
    await w.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await rows(w, "pictureFolders")).toEqual([]); expect(await rows(w, "pictureLinks")).toEqual([]);
    const left = await rows(w, "pictures"); expect(left).toHaveLength(27); expect(left.every((p) => p.folderId === undefined)).toBe(true);
    await expect(mate.mutation(api.pictures.remove, { ids: [theirs, mine] })).rejects.toThrow(/The owner can delete the others/);
    expect(await rows(w, "pictures")).toHaveLength(27);
    expect(await mate.mutation(api.pictures.remove, { ids: [theirs] })).toBe(1);
    expect(await w.heston.mutation(api.pictures.remove, { ids: [mine] })).toBe(1);
    expect(await alive(w, a.storageId)).toBe(false);
  });
});

describe("Pictures (C-153): linked to anything", () => {
  /** One of everything a picture can be linked to. */
  const things = (w: W) => w.t.run(async (ctx) => {
    const b = { businessId: w.A, createdAt: 0, updatedAt: 0 }, me = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", "heston@wranglerproductions.com")).first())!._id;
    const buildId = await ctx.db.insert("wsBuilds", { ...b, title: "Treatment", kind: "creative", blocks: { type: "doc", content: [] }, fields: {}, signers: [], style: {} } as never) as Id<"wsBuilds">;
    return {
      project: w.p, shoot: w.shoot, client: w.harbor,
      task: await ctx.db.insert("tasks", { ...b, title: "Scout", status: "todo", priority: "normal", projectId: w.p, audience: "team", order: 1 }),
      canvas: await ctx.db.insert("canvases", { ...b, name: "Mood", kind: "mood", items: [], rev: 0, files: [] } as never),
      lead: await ctx.db.insert("deals", { ...b, title: "Bakery", stage: "lead", source: "hand", history: [] } as never),
      place: await ctx.db.insert("places", { ...b, name: "Old mill", address: "1 Main St", tags: [], photos: [] }),
      shotList: await ctx.db.insert("shotLists", { ...b, projectId: w.p, shootId: w.shoot }),
      creativeDoc: await ctx.db.insert("creativeDocs", { ...b, buildId, kind: "treatment", projectId: w.p } as never),
      todoList: await ctx.db.insert("todoLists", { ...b, name: "Packing", items: [] }),
      note: await ctx.db.insert("workNotes", { ...b, authorId: me, authorName: "Heston", title: "Lighting", snippet: "", private: false, rev: 1 }),
      meeting: await ctx.db.insert("meetings", { ...b, authorId: me, authorName: "Heston", title: "Kickoff", snippet: "", private: false, date: "2030-01-02", endDate: "2030-01-02", people: [], rev: 1 } as never),
    } as Record<(typeof TARGET_KINDS)[number], string>;
  });

  test("L1 one, several or a folder on every kind of thing; it shows there, and what it's on shows on the picture", async () => {
    const w = await world(), all = await things(w), a = await save(w, w.heston), b = await save(w, w.heston), f = await w.heston.mutation(api.pictures.addFolder, { name: "Lobby" });
    await save(w, w.heston, { folderId: f });
    const found = await w.heston.query(api.pictureLinks.targets, {});
    expect(found.kinds.map((k: any) => k.kind)).toEqual([...TARGET_KINDS]);
    for (const kind of TARGET_KINDS) {
      expect(found.items.some((t: any) => t.kind === kind && t.id === all[kind])).toBe(true);
      expect(await w.heston.mutation(api.pictureLinks.link, { ids: [a, b], folderId: f, kind, itemId: all[kind] })).toBe(3);
      expect(await w.heston.mutation(api.pictureLinks.link, { ids: [a, b], folderId: f, kind, itemId: all[kind] })).toBe(0); // twice is once
      const r = await on(w.heston, kind, all[kind]);
      expect(r.pictures).toHaveLength(2); expect(r.folders).toMatchObject([{ _id: f, name: "Lobby", count: 1 }]); expect(r.folders[0].pictures).toHaveLength(1);
    }
    const of = await w.heston.query(api.pictureLinks.of, { id: a });
    expect(of.map((x: any) => x.kind).sort()).toEqual([...TARGET_KINDS].sort());
    expect(of.find((x: any) => x.kind === "project")).toMatchObject({ path: `/projects/${w.p}?tab=pictures`, folder: false });
    await w.heston.mutation(api.pictureLinks.unlink, { id: a, kind: "shoot", itemId: w.shoot });
    await w.heston.mutation(api.pictureLinks.unlink, { folderId: f, kind: "shoot", itemId: w.shoot });
    const left = await on(w.heston, "shoot", w.shoot);
    expect(left.pictures.map((p: any) => p._id)).toEqual([b]); expect(left.folders).toEqual([]);
    expect(await rows(w, "pictures")).toHaveLength(3); // unlinking deletes nothing
  });

  test("L2 a linked folder is as it is now: a picture added later shows, one moved out doesn't, and none shows twice", async () => {
    const w = await world(), f = await w.heston.mutation(api.pictures.addFolder, { name: "Lobby" }), a = await save(w, w.heston, { folderId: f });
    await w.heston.mutation(api.pictureLinks.link, { ids: [a], folderId: f, kind: "project", itemId: w.p });
    let r = await on(w.heston, "project", w.p);
    expect([r.pictures.length, r.folders[0].pictures.length]).toEqual([0, 1]);
    const later = await save(w, w.heston, { folderId: f });
    expect((await on(w.heston, "project", w.p)).folders[0]).toMatchObject({ count: 2 });
    expect((await w.heston.query(api.pictureLinks.of, { id: later }))).toMatchObject([{ kind: "project", folder: true }]);
    await w.heston.mutation(api.pictures.move, { ids: [a, later], folderId: null });
    r = await on(w.heston, "project", w.p);
    expect(r.folders).toMatchObject([{ count: 0, pictures: [] }]); expect(r.pictures.map((p: any) => p._id)).toEqual([a]); // its own link is still there
  });

  test("L3 each thing needs its own switch, to find, link, unlink and see it", async () => {
    const w = await world(), all = await things(w), a = await save(w, w.heston);
    for (const kind of TARGET_KINDS) await w.heston.mutation(api.pictureLinks.link, { ids: [a], kind, itemId: all[kind] });
    const only = await teamUser(w, "only@x.example", ["shoots"]);
    const mine = TARGET_KINDS.filter((k) => TARGETS[k].perm === "shoots");
    const got = await only.query(api.pictureLinks.targets, {});
    expect(got.kinds.map((k: any) => k.kind)).toEqual(mine); expect(got.items.every((t: any) => mine.includes(t.kind))).toBe(true);
    expect((await only.query(api.pictureLinks.targets, { kind: "client" })).items).toEqual([]);
    expect((await only.query(api.pictureLinks.of, { id: a })).map((x: any) => x.kind).sort()).toEqual([...mine].sort());
    for (const kind of TARGET_KINDS) if (!mine.includes(kind)) {
      expect(await on(only, kind, all[kind])).toBeNull();
      for (const f of ["link", "unlink"] as const) await expect(only.mutation(api.pictureLinks[f], { ...(f === "link" ? { ids: [a] } : { id: a }), kind, itemId: all[kind] })).rejects.toThrow(/isn't here/);
      expect((await only.mutation(api.pictures.save, await still(w, { to: { kind, id: all[kind] } }))).error).toMatch(/goes on/);
    }
    // Without Shoots there are no pictures at all, whatever else is on.
    const not = await teamUser(w, "not@x.example", PERMS.filter((x) => x !== "shoots"));
    await expect(on(not, "project", w.p)).rejects.toThrow(denied); await expect(not.query(api.pictures.library, {})).rejects.toThrow(denied);
    const editor = await teamUser(w, "ed@x.example", [...PERMS], "editor");
    await expect(editor.query(api.pictures.library, {})).rejects.toThrow(denied);
  });

  test("L4 someone's private note or meeting is found, linked and shown only for them, and never named in Activity", async () => {
    const w = await world(), all = await things(w), mate = await teamUser(w, "mate@x.example", ["shoots", "notes", "meetings"]), a = await save(w, w.heston);
    await w.t.run(async (ctx) => { await ctx.db.patch(all.note as Id<"workNotes">, { private: true, title: "Secret raise" }); await ctx.db.patch(all.meeting as Id<"meetings">, { private: true, title: "Secret chat" }); });
    for (const kind of ["note", "meeting"] as const) {
      await w.heston.mutation(api.pictureLinks.link, { ids: [a], kind, itemId: all[kind] });
      expect((await mate.query(api.pictureLinks.targets, { kind })).items).toEqual([]);
      expect(await on(mate, kind, all[kind])).toBeNull();
      await expect(mate.mutation(api.pictureLinks.link, { ids: [a], kind, itemId: all[kind] })).rejects.toThrow(/isn't here/);
    }
    expect(await mate.query(api.pictureLinks.of, { id: a })).toEqual([]);
    expect(await w.heston.query(api.pictureLinks.of, { id: a })).toHaveLength(2);
    expect(JSON.stringify(await w.t.run(async (ctx) => await ctx.db.query("auditLog").collect()))).not.toMatch(/Secret/);
  });

  test("L5 words find a thing by its name, its project or its place", async () => {
    const w = await world(), all = await things(w), find = async (q: string) => (await w.heston.query(api.pictureLinks.targets, { q })).items.map((t: any) => t.kind);
    expect(await find("old mill")).toEqual(["place"]);
    expect(await find("mood")).toEqual(["canvas"]);
    expect(await find("launch")).toEqual(expect.arrayContaining(["project", "shoot", "task", "shotList", "creativeDoc"]));
    expect(await find("zebra")).toEqual([]);
    await w.t.run(async (ctx) => { await ctx.db.patch(all.task as Id<"tasks">, { status: "done" }); await ctx.db.patch(w.shoot, { status: "cancelled" }); await ctx.db.patch(w.later, { status: "cancelled" }); });
    expect((await find("launch")).filter((k: string) => k === "task" || k === "shoot")).toEqual([]);
  });

  // ---------- C-184: the Gallery ----------

  const lib = (who: any, a: Record<string, unknown>) => who.query(api.pictures.library, a);
  test("G1 a picture shows under the project and client of what it's on, through its folder too; the rest are loose", async () => {
    const w = await world(), all = await things(w), acme = await w.t.run(async (ctx) => (await ctx.db.get(w.p))!.clientId);
    expect(acme).toBeTruthy();
    const f = await w.heston.mutation(api.pictures.addFolder, { name: "Lobby" }), inIt = await save(w, w.heston, { folderId: f, name: "In the folder" });
    const shot = await save(w, w.heston, { name: "On a shoot", tool: "planner", to: { kind: "shoot", id: w.shoot } }), client = await save(w, w.heston, { name: "On the client", to: { kind: "client", id: acme } });
    const place = await save(w, w.heston, { name: "On a place", to: { kind: "place", id: all.place } }), alone = await save(w, w.heston, { name: "Alone" });
    expect(names(await lib(w.heston, { projectId: w.p }))).toEqual(["On a shoot"]);
    await w.heston.mutation(api.pictureLinks.link, { folderId: f, ids: [inIt], kind: "creativeDoc", itemId: all.creativeDoc }); // the folder, and one in it by itself: shows once
    expect(names(await lib(w.heston, { projectId: w.p }))).toEqual(["In the folder", "On a shoot"]);
    const c = await lib(w.heston, { clientId: acme });
    expect(names(c)).toEqual(["In the folder", "On a shoot", "On the client"]); expect(c.group).toMatchObject({ kind: "client", _id: acme }); expect(c.next).toBeNull();
    const loose = await lib(w.heston, { loose: true });
    expect(loose.pictures.map((p: any) => p._id).sort()).toEqual([place, alone].sort());
    const g = await w.heston.query(api.pictures.groups, {});
    expect(g.projects).toEqual([]); expect(g.clients).toMatchObject([{ _id: acme, projects: [{ _id: w.p }] }]); expect(g.clients[0].cover).toBeTruthy(); expect(g.clients[0].projects[0].cover).toBeTruthy();
    await w.heston.mutation(api.pictureLinks.unlink, { id: shot, kind: "shoot", itemId: w.shoot }); await w.heston.mutation(api.pictureLinks.unlink, { id: client, kind: "client", itemId: acme });
    expect(names(await lib(w.heston, { clientId: acme }))).toEqual(["In the folder"]);
    expect((await lib(w.heston, { loose: true })).pictures).toHaveLength(4);
  });

  test("G2 a group and the loose ones come a page at a time, each once, also when many were taken in the same moment", async () => {
    const w = await world(), f = await w.heston.mutation(api.pictures.addFolder, { name: "Lots" });
    await w.t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["x"]));
      const put = (i: number, more: Record<string, unknown>) => ctx.db.insert("pictures", { businessId: w.A, by: "H", key: `bulk-picture-${i}`, tool: "meter", name: `B${i}`, facts: [], at: 5000 + (i % 3), storageId, size: 1, w: 1, h: 1, createdAt: 0, ...more } as never);
      for (let i = 0; i < 90; i++) await put(i, { folderId: f });
      for (let i = 90; i < 160; i++) await ctx.db.insert("pictureLinks", { businessId: w.A, pictureId: await put(i, {}) as never, kind: "project", itemId: w.p, createdAt: 0 });
      for (let i = 160; i < 230; i++) await put(i, {});
      await ctx.db.insert("pictureLinks", { businessId: w.A, folderId: f as never, kind: "shoot", itemId: w.shoot, createdAt: 0 });
      await ctx.db.patch(f as Id<"pictureFolders">, { count: 90 });
    });
    const walk = async (a: Record<string, unknown>) => { const got: any[] = []; let cursor: string | null = null, n = 0; do { const r: any = await lib(w.heston, { ...a, cursor }); got.push(...r.pictures); cursor = r.next; } while (cursor && ++n < 20); return got; };
    for (const [a, many] of [[{ projectId: w.p }, 160], [{ loose: true }, 70]] as const) {
      const got = await walk(a);
      expect(got).toHaveLength(many); expect(new Set(got.map((p) => p._id)).size).toBe(many); expect(got.every((p, i) => !i || got[i - 1].at >= p.at)).toBe(true);
    }
  });

  test("G3 a client's name and its pictures' place there are for whoever has Clients; a private note never counts", async () => {
    const w = await world(), acme = await w.t.run(async (ctx) => (await ctx.db.get(w.p))!.clientId);
    const a = await save(w, w.heston, { to: { kind: "shoot", id: w.shoot } }), b = await save(w, w.heston, { to: { kind: "client", id: acme } }), all = await things(w), c = await save(w, w.heston, { to: { kind: "task", id: all.task } });
    const shoots = await teamUser(w, "shoots@wranglerproductions.com", ["shoots"]), both = await teamUser(w, "both@wranglerproductions.com", ["shoots", "clients"]);
    const g = await shoots.query(api.pictures.groups, {});
    expect(g.clients).toEqual([]); expect(g.projects).toMatchObject([{ _id: w.p }]);
    expect(await lib(shoots, { clientId: acme })).toBeNull();
    expect((await lib(shoots, { projectId: w.p })).pictures.map((p: any) => p._id)).toEqual([a]); // the board item isn't theirs to see
    expect((await lib(shoots, { loose: true })).pictures.map((p: any) => p._id).sort()).toEqual([b, c].sort());
    expect((await lib(both, { clientId: acme })).pictures.map((p: any) => p._id).sort()).toEqual([a, b].sort());
    const note = await save(w, w.heston, { to: { kind: "note", id: all.note } });
    expect((await lib(w.heston, { loose: true })).pictures.map((p: any) => p._id)).toEqual([note]);
  });

  test("G4 another business, a client and crew get no groups; another business's client or project answers like none", async () => {
    const w = await world(), acme = await w.t.run(async (ctx) => (await ctx.db.get(w.p))!.clientId), c = await crew(w, "crew@crew.example", "accepted");
    await save(w, w.heston, { to: { kind: "project", id: w.p } });
    expect(await w.boss.query(api.pictures.groups, {})).toEqual({ clients: [], projects: [] });
    for (const a of [{ projectId: w.p }, { clientId: acme }]) expect(await lib(w.boss, a)).toBeNull();
    for (const who of [w.maya, c]) { await expect(who.query(api.pictures.groups, {})).rejects.toThrow(); await expect(lib(who, { projectId: w.p })).rejects.toThrow(); }
    expect(await lib(w.heston, { projectId: "nope" })).toBeNull();
  });

  test("G5 the switch for sending by themselves is one yes or no, kept with the account", async () => {
    const w = await world();
    expect((await w.heston.query(api.prefs.mine, {})).gallery).toBeUndefined();
    await w.heston.mutation(api.prefs.set, { key: "gallery", value: { auto: false } });
    expect((await w.heston.query(api.prefs.mine, {})).gallery).toEqual({ auto: false });
    for (const value of [null, true, {}, { auto: "no" }, { auto: true, more: 1 }]) await expect(w.heston.mutation(api.prefs.set, { key: "gallery", value })).rejects.toThrow("can't be saved");
  });

  test("L6 when the thing is deleted its links go and the pictures stay", async () => {
    const w = await world(), all = await things(w), a = await save(w, w.heston);
    const gone = { task: api.work.remove, place: api.places.remove, note: api.workNotes.remove, meeting: api.meetings.remove, todoList: api.work.removeList, canvas: api.canvas.remove, creativeDoc: api.creative.removeDoc, shotList: api.shotLists.remove } as const;
    const arg = { task: "taskId", place: "placeId", note: "noteId", meeting: "meetingId", todoList: "listId", canvas: "canvasId", creativeDoc: "docId", shotList: "listId" } as const;
    for (const kind of Object.keys(gone) as Array<keyof typeof gone>) {
      await w.heston.mutation(api.pictureLinks.link, { ids: [a], kind, itemId: all[kind] });
      await w.heston.mutation(gone[kind], { [arg[kind]]: all[kind] });
      expect([kind, await rows(w, "pictureLinks")]).toEqual([kind, []]);
    }
    await w.heston.mutation(api.pictureLinks.link, { ids: [a], kind: "project", itemId: w.p });
    await w.heston.mutation(api.library.deleteProject, { projectId: w.p });
    expect(await w.heston.query(api.pictureLinks.of, { id: a })).toEqual([]);
    expect(await rows(w, "pictures")).toHaveLength(1);
  });
});

describe("Pictures (C-153): who can't", () => {
  test("W1 a client, a stranger and another business reach nothing, by any id", async () => {
    const w = await world(), f = await w.heston.mutation(api.pictures.addFolder, { name: "Lobby" }), a = await save(w, w.heston, { folderId: f });
    await w.heston.mutation(api.pictureLinks.link, { ids: [a], folderId: f, kind: "project", itemId: w.p });
    for (const who of [w.maya, w.t]) for (const go of [() => (who as any).query(api.pictures.library, {}), () => on(who, "project", w.p), () => (who as any).mutation(api.pictures.uploadUrl, {}), () => (who as any).query(api.vendorPictures.shoots, {})]) await expect(go()).rejects.toThrow(/Not allowed|Sign in/);
    expect((await w.boss.query(api.pictures.library, {})).pictures).toEqual([]); expect(await w.boss.query(api.pictures.library, { folderId: f })).toBeNull();
    expect(await on(w.boss, "project", w.p)).toBeNull(); expect(await w.boss.query(api.pictureLinks.of, { id: a, folderId: f })).toEqual([]);
    const own = await save(w, w.boss);
    await expect(w.boss.mutation(api.pictureLinks.link, { ids: [own], kind: "project", itemId: w.p })).rejects.toThrow(/isn't here/);
    await expect(w.boss.mutation(api.pictures.move, { ids: [own], folderId: f })).rejects.toThrow(/folder isn't here/);
    const bp = await w.t.run(async (ctx) => await ctx.db.insert("projects", { businessId: w.B, name: "Theirs", createdAt: 0 }));
    expect(await w.boss.mutation(api.pictureLinks.link, { ids: [a, own], kind: "project", itemId: bp })).toBe(1); // only their own
    expect(await w.boss.mutation(api.pictures.remove, { ids: [a] })).toBe(0);
    expect(JSON.stringify(await w.boss.query(api.pictureLinks.targets, { q: "launch" }))).not.toContain(w.p);
    expect(await rows(w, "pictures")).toHaveLength(2);
  });

  test("V1 crew add to a shoot they've accepted a booking for, and see only their own there", async () => {
    const w = await world(), kai = await crew(w, "kai@crew.example", "accepted"), lee = await crew(w, "lee@crew.example", "accepted");
    expect((await kai.query(api.vendorPictures.shoots, {})).map((s: any) => s._id)).toEqual([w.shoot]); // not the March one
    await w.heston.mutation(api.pictureLinks.link, { ids: [await save(w, w.heston)], kind: "shoot", itemId: w.shoot });
    expect(typeof await kai.mutation(api.vendorPictures.uploadUrl, { shootId: w.shoot })).toBe("string");
    const a = await still(w), r = await kai.mutation(api.vendorPictures.save, { ...a, shootId: w.shoot });
    expect(r).toMatchObject({ again: false });
    expect(await kai.mutation(api.vendorPictures.save, { ...a, storageId: await file(w), shootId: w.shoot })).toEqual({ id: r.id, again: true });
    expect((await kai.query(api.vendorPictures.list, { shootId: w.shoot })).map((p: any) => p._id)).toEqual([r.id]);
    expect(await lee.query(api.vendorPictures.list, { shootId: w.shoot })).toEqual([]);
    const team = await on(w.heston, "shoot", w.shoot); expect(team.pictures).toHaveLength(2); expect(team.pictures.find((p: any) => p._id === r.id)).toMatchObject({ by: "kai", mine: false });
    for (const f of ["rename", "remove"] as const) await expect(lee.mutation(api.vendorPictures[f], { id: r.id, ...(f === "rename" ? { name: "Mine" } : {}) })).rejects.toThrow(/isn't here/);
    // The team files it: the folder is the team's to see.
    const f = await w.heston.mutation(api.pictures.addFolder, { name: "Private name" }); await w.heston.mutation(api.pictures.move, { ids: [r.id], folderId: f });
    const mine = await kai.query(api.vendorPictures.list, { shootId: w.shoot }); expect(mine[0].folderId).toBeNull(); expect(JSON.stringify(mine)).not.toContain("Private");
    await kai.mutation(api.vendorPictures.rename, { id: r.id, name: "Wide" }); await kai.mutation(api.vendorPictures.remove, { id: r.id });
    expect((await w.heston.query(api.pictures.folders, {}))[0].count).toBe(0); expect(await rows(w, "pictures")).toHaveLength(1);
    for (const go of [() => kai.query(api.pictures.library, {}), () => on(kai, "shoot", w.shoot), () => kai.mutation(api.pictures.save, a)]) await expect(go()).rejects.toThrow(denied);
  });

  test("V3 once they're off the job their pictures are the team's: no renaming or deleting; and a crew delete is in Activity", async () => {
    const w = await world(), kai = await crew(w, "kai@crew.example", "accepted");
    const one = (await kai.mutation(api.vendorPictures.save, { ...(await still(w)), shootId: w.shoot })).id, two = (await kai.mutation(api.vendorPictures.save, { ...(await still(w, { name: "Mistake" })), shootId: w.shoot })).id;
    await kai.mutation(api.vendorPictures.remove, { id: two });
    expect(await w.t.run(async (ctx) => (await ctx.db.query("auditLog").collect()).map((x: any) => `${x.who}: ${x.text} ${x.businessId}`))).toContain(`kai: Deleted their own picture "Mistake" ${w.A}`);
    await w.t.run(async (ctx) => { await ctx.db.patch(kai.bookingId!, { status: "cancelled" }); });
    await expect(kai.mutation(api.vendorPictures.rename, { id: one, name: "x" })).rejects.toThrow(/once you're booked/);
    await expect(kai.mutation(api.vendorPictures.remove, { id: one })).rejects.toThrow(/once you're booked/);
    expect(await rows(w, "pictures")).toHaveLength(1);
  });

  test("V2 not booked, only offered, cancelled, another day, a cancelled shoot or another business: refused", async () => {
    const w = await world(), a = { ...(await still(w)), shootId: w.shoot }, no = /once you're booked/;
    for (const [i, status] of ([undefined, "offered", "cancelled"] as const).entries()) { const v = await crew(w, `v${i}@crew.example`, status); await expect(v.mutation(api.vendorPictures.save, a)).rejects.toThrow(no); await expect(v.mutation(api.vendorPictures.uploadUrl, { shootId: w.shoot })).rejects.toThrow(no); await expect(v.query(api.vendorPictures.list, { shootId: w.shoot })).rejects.toThrow(no); }
    const kai = await crew(w, "kai@crew.example", "accepted");
    await expect(kai.mutation(api.vendorPictures.save, { ...a, shootId: w.later })).rejects.toThrow(no);
    await expect(kai.mutation(api.vendorPictures.save, { ...a, shootId: "nope" })).rejects.toThrow(no);
    const other = await crew(w, "bv@other.example", undefined, w.B); await expect(other.mutation(api.vendorPictures.save, a)).rejects.toThrow(no); // the same as one that doesn't exist
    await w.t.run(async (ctx) => { await ctx.db.patch(w.shoot, { status: "cancelled" }); });
    await expect(kai.mutation(api.vendorPictures.save, a)).rejects.toThrow(no); expect(await kai.query(api.vendorPictures.shoots, {})).toEqual([]);
    expect(await alive(w, a.storageId)).toBe(true); expect(await rows(w, "pictures")).toEqual([]);
  });

  // The independent review (Dec 23).
  test("R1 nothing says a teammate's private note exists: not a folder's count, not the business's export", async () => {
    const w = await world(), mate = await teamUser(w, "mate@team.example", ["shoots", "notes"]);
    const f = await w.heston.mutation(api.pictures.addFolder, { name: "Lobby" }), note = await w.heston.mutation(api.workNotes.create, {});
    await w.heston.mutation(api.workNotes.update, { noteId: note, private: true });
    await w.heston.mutation(api.pictureLinks.link, { folderId: f, kind: "note", itemId: note });
    await w.heston.mutation(api.pictureLinks.link, { folderId: f, kind: "client", itemId: w.harbor });
    await w.heston.mutation(api.pictureLinks.link, { folderId: f, kind: "shoot", itemId: w.shoot });
    expect((await mate.query(api.pictures.folders, {}))[0].links).toBe(1); // the shoot: they have no Clients
    expect((await w.heston.query(api.pictures.folders, {}))[0].links).toBe(2);
    const out = async () => ((await w.t.query(api.yourData.exportPage as any, { asBusiness: w.A, table: "pictureLinks", cursor: null })) as any).docs.map((d: any) => d.kind).sort();
    expect(await out()).toEqual(["client", "shoot"]);
    await w.heston.mutation(api.workNotes.update, { noteId: note, private: false });
    expect(await out()).toEqual(["client", "note", "shoot"]);
  });

  test("R2 a note's project is named, and searched by, only for someone with Projects; a lead needs what its own page needs", async () => {
    const w = await world(), note = await w.heston.mutation(api.workNotes.create, { projectId: w.p });
    await w.heston.mutation(api.workNotes.update, { noteId: note, private: false });
    const deal = await w.t.run((ctx) => ctx.db.insert("deals", { businessId: w.A, title: "Harbor film", stage: "lead", source: "hand", history: [], createdAt: 0, updatedAt: 0 } as never));
    const find = async (who: any, kind: string, q?: string) => (await who.query(api.pictureLinks.targets, { kind, ...(q ? { q } : {}) })).items;
    const mine = await find(w.heston, "note"); expect(mine[0].sub).toBeTruthy();
    const mate = await teamUser(w, "mate@team.example", ["shoots", "notes", "clients"]);
    expect((await find(mate, "note"))[0]).toMatchObject({ id: note, sub: null });
    expect(await find(mate, "note", mine[0].sub)).toEqual([]);
    expect(await find(mate, "lead")).toEqual([]);
    await expect(mate.mutation(api.pictureLinks.link, { ids: [await save(w, mate)], kind: "lead", itemId: deal })).rejects.toThrow(/isn't here/);
    expect((await find(await teamUser(w, "pro@team.example", ["shoots", "clients", "value"]), "lead")).map((x: any) => x.id)).toEqual([deal]);
  });

  test("R3 the limits hold: 300 on a thing however it's added, 50 things for a picture, 5 deleted at a time; a thing with hundreds is still deletable", async () => {
    const w = await world(); vi.useFakeTimers();
    const task = await w.t.run((ctx) => ctx.db.insert("tasks", { businessId: w.A, title: "Big", status: "todo", priority: "normal", audience: "team", order: 1, createdAt: 0, updatedAt: 0 } as never)) as string, p = await save(w, w.heston);
    await w.t.run(async (ctx) => { for (let i = 0; i < 300; i++) await ctx.db.insert("pictureLinks", { businessId: w.A, pictureId: p, kind: "task", itemId: task, createdAt: i }); });
    const a = await still(w);
    expect(await w.heston.mutation(api.pictures.save, { ...a, to: { kind: "task", id: task } })).toEqual({ error: expect.stringMatching(/Up to 300/) });
    expect(await alive(w, a.storageId)).toBe(false);
    await expect(w.heston.mutation(api.pictureLinks.link, { ids: [p], kind: "shoot", itemId: w.shoot })).rejects.toThrow(/up to 50 things/);
    await expect(w.heston.mutation(api.pictures.remove, { ids: ["a", "b", "c", "d", "e", "f"] })).rejects.toThrow(/Up to 5/);
    await w.heston.mutation(api.work.remove, { taskId: task });
    await w.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await rows(w, "pictureLinks")).toEqual([]); expect(await rows(w, "pictures")).toHaveLength(1);
  });

  test("D1 someone who deletes their account leaves the pictures, without their name", async () => {
    const w = await world(), mate = await teamUser(w, "mate@x.example", ["shoots"]);
    const f = await mate.mutation(api.pictures.addFolder, { name: "Lobby", key: "phone-folder-9" }); await save(w, mate, { folderId: f });
    vi.useFakeTimers({ now: Date.now() + 1000 });
    await mate.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" });
    await w.t.finishAllScheduledFunctions(vi.runAllTimers);
    const [p] = await rows(w, "pictures"), [g] = await rows(w, "pictureFolders");
    expect(p.byId).toBeUndefined(); expect(p.by).not.toMatch(/mate/i); expect(g.byId).toBeUndefined(); expect(g.count).toBe(1);
    expect((await w.heston.query(api.pictures.library, {})).pictures).toHaveLength(1);
  });
});
