// Marketing (D242, Dec 22): Ideas, Creative kit, Journal and Packets, the server side.
//   T1 ideas: saved, found, changed, archived, deleted; an older copy never overwrites; only web links are kept
//   T2 creative kit: one in use, its ideas and brand, colours checked
//   T3 journal: started from an idea, its pictures come and go with the words, published with an address
//   T4 packets: points at real work, gone and closed things say so, order, team only
//   T5 the client's link: only while on, only finished things, a new address each time it's turned on
//   T6 another business reaches nothing; T7 the Marketing switch, and what the other switches still hide
import { describe, expect, test } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { internal } from "../convex/_generated/api";
import { world as base } from "./payHarness";
import { PERMS, SUGGESTED, type Perm } from "../convex/lib/perms";
import { webLink } from "../convex/lib/mkt";

const api = anyApi;
const world = async () => { const w = await base(); return { ...w, B: await w.t.run(async (ctx) => (await ctx.db.query("businesses").withIndex("by_slug", (q) => q.eq("slug", "other")).unique())!._id) }; };
type W = Awaited<ReturnType<typeof world>>;
const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...content: unknown[]) => JSON.stringify({ type: "doc", content });
const idea = (o: Record<string, unknown> = {}) => ({ title: "Rooftop at dusk", text: "One long take", link: "", tags: [], ...o });
async function teamUser(w: W, email: string, on: Perm[]) {
  const sub = await w.t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email, name: email.split("@")[0], role: "team", emailVerificationTime: 0 });
    await ctx.db.insert("memberships", { businessId: w.A, email, userId: u, role: "team", teamRole: "producer", perms: Object.fromEntries(PERMS.map((x) => [x, on.includes(x)])), createdAt: 1 });
    return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`;
  });
  return w.t.withIdentity({ subject: sub });
}
const upload = (w: W, type = "image/png", bytes = "x") => w.t.run(async (ctx) => {
  const id = await ctx.storage.store(new Blob([bytes], { type }));
  await ctx.db.patch(id as never, { contentType: type } as never);
  return id;
});
const alive = (w: W, id: string) => w.t.run(async (ctx) => !!(await ctx.db.system.get(id as Id<"_storage">)));
const attach = async (w: W, table: string, id: string, o: Record<string, unknown> = {}) => { const storageId = await upload(w); return { storageId, ...(await w.heston.mutation(api.mktFiles.attach, { on: { table, id }, storageId, name: "still.png", ...o }) as { id: string; error?: string }) }; };
async function video(w: W, o: { final?: boolean } = {}) {
  return await w.t.run(async (ctx) => {
    const id = await ctx.db.insert("videos", { businessId: w.A, projectId: w.p, title: "Launch film", createdAt: 0, updatedAt: 0, ...(o.final ? { final: { version: 1, at: 0 } } : {}) } as never);
    for (const n of [1, 2]) await ctx.db.insert("versions", { businessId: w.A, videoId: id, number: n, status: "ready", bunnyGuid: `secretguid${n}`, fileName: "a.mp4", startTimecode: "01:00:00:00", posterUrl: `https://stills.example/v${n}.jpg`, createdAt: 0 } as never);
    return id as string;
  });
}

describe("Marketing", () => {
  test("T1 ideas are saved, found, changed, archived and deleted", async () => {
    const w = await world();
    const id = await w.heston.mutation(api.mktIdeas.create, idea({ link: "vimeo.com/123", tags: ["#Night", "night"], home: { type: "client", id: w.harbor } }));
    expect((await w.heston.query(api.mktIdeas.list, {})).ideas).toMatchObject([{ _id: id, name: "Rooftop at dusk", link: "https://vimeo.com/123", tags: ["Night"], home: { type: "client", id: w.harbor } }]);
    for (const text of ["dusk", "take", "vimeo", "night"]) expect(await w.heston.query(api.mktIdeas.search, { text })).toHaveLength(1);
    expect(await w.heston.mutation(api.mktIdeas.save, { ideaId: id, rev: 1, ...idea({ title: "", text: "Two takes" }) })).toEqual({ rev: 2, conflict: false });
    expect(await w.heston.mutation(api.mktIdeas.save, { ideaId: id, rev: 1, ...idea({ text: "stale" }) })).toEqual({ rev: 2, conflict: true });
    expect(await w.heston.query(api.mktIdeas.get, { ideaId: id })).toMatchObject({ name: "Two takes", text: "Two takes", link: null, home: { id: w.harbor } });
    expect(await w.heston.query(api.mktIdeas.search, { text: "vimeo" })).toEqual([]);
    await w.heston.mutation(api.mktIdeas.mark, { ideaId: id, archived: true });
    expect((await w.heston.query(api.mktIdeas.list, {})).ideas).toEqual([]);
    expect((await w.heston.query(api.mktIdeas.list, { archived: true })).ideas).toHaveLength(1);
    const f = await attach(w, "mktIdeas", id);
    expect(await w.heston.query(api.mktIdeas.get, { ideaId: id })).toMatchObject({ fileList: [{ id: f.id, name: "still.png", picture: true }] });
    await w.heston.mutation(api.mktIdeas.remove, { ideaId: id });
    expect(await w.heston.query(api.mktIdeas.get, { ideaId: id })).toBeNull();
    expect(await alive(w, f.storageId)).toBe(false);
    // Only a web page's address is ever kept.
    expect(webLink("example.com/a")).toBe("https://example.com/a");
    expect(webLink("  ")).toBeUndefined();
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "localhost", "ftp://x.com"]) expect(() => webLink(bad)).toThrow(/web address/);
    await expect(w.heston.mutation(api.mktIdeas.create, idea({ link: "javascript:alert(1)" }))).rejects.toThrow(/web address/);
  });

  test("T1b uploads: nothing that can run, nothing too big, and never someone else's file", async () => {
    const w = await world();
    const id = await w.heston.mutation(api.mktIdeas.create, idea());
    const svg = await upload(w, "image/svg+xml");
    expect(await w.heston.mutation(api.mktFiles.attach, { on: { table: "mktIdeas", id }, storageId: svg, name: "a.svg" })).toMatchObject({ error: expect.stringMatching(/can't be added/) });
    expect(await alive(w, svg)).toBe(false);
    const ok = await attach(w, "mktIdeas", id);
    // A file already in use somewhere can't be claimed a second time, and stays where it is.
    const other = await w.heston.mutation(api.mktIdeas.create, idea());
    expect(await w.heston.mutation(api.mktFiles.attach, { on: { table: "mktIdeas", id: other }, storageId: ok.storageId, name: "x.png" })).toMatchObject({ error: expect.any(String) });
    expect(await alive(w, ok.storageId)).toBe(true);
    await w.heston.mutation(api.mktFiles.detach, { on: { table: "mktIdeas", id }, fileId: ok.id });
    expect(await alive(w, ok.storageId)).toBe(false);
  });

  test("T2 a creative kit holds its answers, colours, ideas and the brand under it", async () => {
    const w = await world();
    const i = await w.heston.mutation(api.mktIdeas.create, idea());
    const a = await w.heston.mutation(api.mktKits.create, { name: "Warm film", ideaId: i }), b = await w.heston.mutation(api.mktKits.create, { name: "Night" });
    const inUse = async () => (await w.heston.query(api.mktKits.list, {})).filter((k: any) => k.inUse).map((k: any) => k.name);
    expect(await inUse()).toEqual(["Warm film"]);
    await w.heston.mutation(api.mktKits.set, { kitId: b, inUse: true });
    expect(await inUse()).toEqual(["Night"]);
    const kit = { kitId: a, rev: 1, name: "Warm film", answers: { feel: "Unhurried", never: "" }, colors: [{ hex: "#3b2a20", name: "Roast" }], lines: ["Made slowly", " "], links: [{ url: "are.na/warm" }] };
    expect(await w.heston.mutation(api.mktKits.save, kit)).toEqual({ rev: 2, conflict: false });
    expect(await w.heston.mutation(api.mktKits.save, kit)).toEqual({ rev: 2, conflict: true });
    await expect(w.heston.mutation(api.mktKits.save, { ...kit, rev: 2, colors: [{ hex: "red;background:url(x)" }] })).rejects.toThrow(/isn't a colour/);
    await w.t.run((ctx) => ctx.db.patch(w.harbor, { brandKit: { colors: [{ hex: "#F2E8DC" }], fonts: { heading: "Fraunces" }, files: [], links: [], tone: ["Warm"] } }));
    await w.heston.mutation(api.mktKits.set, { kitId: a, brand: { kind: "client", id: w.harbor }, home: { type: "client", id: w.harbor } });
    expect(await w.heston.query(api.mktKits.get, { kitId: a })).toMatchObject({ answers: { feel: "Unhurried" }, colors: [{ hex: "#3B2A20", name: "Roast" }], lines: ["Made slowly"], links: [{ url: "https://are.na/warm" }], ideas: [{ _id: i }], brand: { kind: "client", colors: [{ hex: "#F2E8DC" }], tone: ["Warm"] } });
    expect((await w.heston.query(api.mktKits.choices, {})).brands.map((x: any) => x.kind)).toEqual(expect.arrayContaining(["business", "client"]));
    // Deleting an idea takes it out of the kits that used it.
    await w.heston.mutation(api.mktIdeas.remove, { ideaId: i });
    expect((await w.heston.query(api.mktKits.get, { kitId: a })).ideas).toEqual([]);
    expect(await w.t.run(async (ctx) => (await ctx.db.get(a as Id<"mktKits">))!.ideaIds)).toEqual([]);
  });

  test("T3 an article starts from an idea, keeps its pictures with its words, and is published with an address", async () => {
    const w = await world();
    const i = await w.heston.mutation(api.mktIdeas.create, idea({ link: "https://vimeo.com/1", tags: ["night"] }));
    const id = await w.heston.mutation(api.mktJournal.create, { ideaId: i });
    const first = await w.heston.query(api.mktJournal.get, { articleId: id });
    expect(first).toMatchObject({ title: "Rooftop at dusk", status: "draft", idea: { _id: i }, tags: ["night"] });
    expect(first.body).toMatch(/One long take/);
    const pic = await attach(w, "mktArticles", id, { inline: true });
    const img = { type: "noteImage", attrs: { fileId: pic.id, alt: "" } };
    expect(await w.heston.mutation(api.mktJournal.save, { articleId: id, rev: first.rev, title: "Dusk", summary: "How we lit it", body: doc(p("Blue hour runs twenty minutes"), img) })).toMatchObject({ conflict: false });
    expect(await w.heston.mutation(api.mktJournal.save, { articleId: id, rev: first.rev, title: "Old", summary: "", body: doc(p("old")) })).toMatchObject({ conflict: true });
    expect((await w.heston.query(api.mktJournal.get, { articleId: id })).body).toContain(pic.id);
    expect(await w.heston.query(api.mktJournal.search, { text: "hour" })).toMatchObject([{ _id: id, title: "Dusk", snippet: "How we lit it" }]);
    await expect(w.heston.mutation(api.mktJournal.update, { articleId: id, publishedUrl: "javascript:alert(1)" })).rejects.toThrow(/web address/);
    await expect(w.heston.mutation(api.mktJournal.update, { articleId: id, coverId: pic.id })).rejects.toThrow(/isn't on this/); // a picture in the words isn't a cover: it goes when the words let it go
    const cover = await attach(w, "mktArticles", id);
    await w.heston.mutation(api.mktJournal.update, { articleId: id, status: "published", publishedUrl: "northline.example/journal/dusk", publishedOn: "2026-12-20", coverId: cover.id });
    expect(await w.heston.query(api.mktJournal.get, { articleId: id })).toMatchObject({ status: "published", publishedUrl: "https://northline.example/journal/dusk", publishedOn: "2026-12-20", coverId: cover.id });
    expect((await w.heston.query(api.mktJournal.list, {})).articles).toHaveLength(1);
    await w.heston.mutation(api.mktJournal.remove, { articleId: id });
    expect(await w.t.run(async (ctx) => [(await ctx.db.query("mktArticles").collect()).length, (await ctx.db.query("mktArticleBodies").collect()).length])).toEqual([0, 0]);
    expect(await alive(w, pic.storageId)).toBe(false);
  });

  test("T4 a packet points at real work, in order, and says what's gone", async () => {
    const w = await world();
    const vid = await video(w, { final: true });
    const id = await w.heston.mutation(api.mktPackets.create, { name: "Harbor launch", home: { type: "project", id: w.p } });
    expect(await w.heston.query(api.mktPackets.choices, { packetId: id, kind: "video" })).toMatchObject([{ ref: vid, here: true }]);
    await w.heston.mutation(api.mktPackets.addItem, { packetId: id, kind: "video", ref: vid });
    await w.heston.mutation(api.mktPackets.addItem, { packetId: id, kind: "video", ref: vid }); // twice is once
    expect(await w.heston.query(api.mktPackets.choices, { packetId: id, kind: "video" })).toEqual([]);
    const words = await w.heston.mutation(api.mktPackets.putItem, { packetId: id, kind: "words", title: "Voice", text: "Plain and warm" });
    await w.heston.mutation(api.mktPackets.putItem, { packetId: id, kind: "words", itemId: words, title: "Brand voice", text: "Plain" });
    await expect(w.heston.mutation(api.mktPackets.putItem, { packetId: id, kind: "link", title: "", url: "javascript:x" })).rejects.toThrow(/web address/);
    await w.heston.mutation(api.mktPackets.putItem, { packetId: id, kind: "link", title: "", url: "harborcoffee.example" });
    const f = await attach(w, "mktPackets", id);
    const items = async () => (await w.heston.query(api.mktPackets.get, { packetId: id })).items as any[];
    expect(await items()).toMatchObject([{ kind: "video", title: "Launch film", sub: "Final · v1", picture: "https://stills.example/v1.jpg", to: `/v/${vid}` }, { title: "Brand voice", text: "Plain" }, { kind: "link", url: expect.stringMatching(/^https:\/\/harborcoffee\.example/) }, { kind: "file", title: "still.png" }]);
    await w.heston.mutation(api.mktPackets.editItem, { packetId: id, itemId: words, move: "up" });
    expect((await items())[0].id).toBe(words);
    await w.heston.mutation(api.mktPackets.editItem, { packetId: id, itemId: f.id, remove: true });
    expect(await alive(w, f.storageId)).toBe(false);
    await w.t.run((ctx) => ctx.db.delete(vid as Id<"videos">));
    expect((await items())[1]).toMatchObject({ kind: "video", state: "gone" });
    await expect(w.heston.mutation(api.mktPackets.addItem, { packetId: id, kind: "video", ref: "nope" })).rejects.toThrow(/isn't here/);
    expect(await w.heston.mutation(api.mktPackets.save, { packetId: id, rev: 1, name: "Launch", about: "For socials" })).toEqual({ rev: 2, conflict: false });
    expect(await w.heston.mutation(api.mktPackets.save, { packetId: id, rev: 1, name: "Old", about: "" })).toEqual({ rev: 2, conflict: true });
  });

  test("T5 the client's link shows only finished things, only while it's on", async () => {
    const w = await world();
    const vid = await video(w, { final: true });
    await w.t.run((ctx) => ctx.db.patch(w.harbor, { brandKit: { colors: [{ hex: "#F2E8DC" }], fonts: {}, files: [{ name: "Secret logo.ai", storageId: "x" }], links: [], tone: ["Warm"] } }));
    const id = await w.heston.mutation(api.mktPackets.create, { name: "Launch", home: { type: "client", id: w.harbor } });
    const add = (kind: string, ref: string) => w.heston.mutation(api.mktPackets.addItem, { packetId: id, kind, ref });
    await add("video", vid); await add("brandKit", `client:${w.harbor}`);
    const kit = await w.heston.mutation(api.mktKits.create, { name: "TEAM creative kit" }); await add("style", kit);
    const draft = await w.heston.mutation(api.mktJournal.create, { title: "DRAFT article" }); await add("article", draft);
    const out = await w.heston.mutation(api.mktJournal.create, { title: "Live article" }); await w.heston.mutation(api.mktJournal.update, { articleId: out, status: "published", publishedUrl: "https://northline.example/a" }); await add("article", out);
    const mine = await w.heston.mutation(api.mktPackets.putItem, { packetId: id, kind: "words", title: "TEAM words", text: "budget is tight" });
    await w.heston.mutation(api.mktPackets.editItem, { packetId: id, itemId: mine, team: true });
    await w.heston.mutation(api.mktPackets.putItem, { packetId: id, kind: "words", title: "Voice", text: "Plain" });
    const f = await attach(w, "mktPackets", id);
    const marks = (await w.heston.query(api.mktPackets.get, { packetId: id })).items.map((i: any) => [i.title, i.onLink]);
    expect(marks).toEqual([["Launch film", true], ["Harbor Coffee", true], ["TEAM creative kit", false], ["DRAFT article", false], ["Live article", true], ["TEAM words", false], ["Voice", true], ["still.png", true]]);
    expect((await w.heston.query(api.mktPackets.get, { packetId: id })).share).toBeNull(); // off to start
    const token = await w.heston.mutation(api.mktPackets.share, { packetId: id, on: true });
    expect(token.length).toBeGreaterThanOrEqual(24);
    const seen = await w.t.query(api.mktPackets.shared, { token });
    expect(seen).toMatchObject({ name: "Launch", from: "Wrangler Productions" });
    expect(seen.items.map((i: any) => i.title)).toEqual(marks.filter((m: any) => m[1]).map((m: any) => m[0]));
    // Nothing a client shouldn't have: no team things, no record ids, no video file. (A file's signed link names the file, as every shared page's does.)
    const all = JSON.stringify(seen);
    for (const no of ["TEAM", "DRAFT", "budget", "secretguid", vid, id, w.harbor as string, w.A as string]) expect(all).not.toContain(no);
    // Off means off, and on again is a new address: the old one stays dead.
    await w.heston.mutation(api.mktPackets.share, { packetId: id, on: false });
    expect(await w.t.query(api.mktPackets.shared, { token })).toBeNull();
    const again = await w.heston.mutation(api.mktPackets.share, { packetId: id, on: true });
    expect(again).not.toBe(token);
    expect(await w.t.query(api.mktPackets.shared, { token })).toBeNull();
    // Moved to someone else: the link goes off, since the old client still has the address.
    expect(await w.heston.mutation(api.mktPackets.setHome, { packetId: id, home: null })).toEqual({ linkOff: true });
    expect(await w.t.query(api.mktPackets.shared, { token: again })).toBeNull();
    for (const bad of ["", "x", "x".repeat(24), "../../etc"]) expect(await w.t.query(api.mktPackets.shared, { token: bad })).toBeNull();
  });

  test("T6 another business sees, changes and points at nothing", async () => {
    const w = await world();
    const vid = await video(w);
    const i = await w.heston.mutation(api.mktIdeas.create, idea()), k = await w.heston.mutation(api.mktKits.create, { name: "K" }), a = await w.heston.mutation(api.mktJournal.create, { title: "Dusk" }), pk = await w.heston.mutation(api.mktPackets.create, { name: "P" });
    expect([(await w.boss.query(api.mktIdeas.list, {})).ideas, await w.boss.query(api.mktKits.list, {}), (await w.boss.query(api.mktJournal.list, {})).articles, await w.boss.query(api.mktPackets.list, {})]).toEqual([[], [], [], []]);
    expect([await w.boss.query(api.mktIdeas.search, { text: "dusk" }), await w.boss.query(api.mktJournal.search, { text: "dusk" })]).toEqual([[], []]);
    expect([await w.boss.query(api.mktIdeas.get, { ideaId: i }), await w.boss.query(api.mktKits.get, { kitId: k }), await w.boss.query(api.mktJournal.get, { articleId: a }), await w.boss.query(api.mktPackets.get, { packetId: pk })]).toEqual([null, null, null, null]);
    for (const [table, id] of [["mktIdeas", i], ["mktKits", k], ["mktArticles", a], ["mktPackets", pk]]) await expect(w.boss.mutation(api.mktFiles.uploadUrl, { on: { table, id } })).rejects.toThrow(/isn't here/);
    for (const [ref, args] of [[api.mktIdeas.remove, { ideaId: i }], [api.mktKits.remove, { kitId: k }], [api.mktJournal.remove, { articleId: a }], [api.mktPackets.remove, { packetId: pk }]] as const) await w.boss.mutation(ref, args);
    expect(await w.t.run(async (ctx) => [(await ctx.db.query("mktIdeas").collect()).length, (await ctx.db.query("mktKits").collect()).length, (await ctx.db.query("mktArticles").collect()).length, (await ctx.db.query("mktPackets").collect()).length])).toEqual([1, 1, 1, 1]);
    // Its own packet and kit can't point at the first business's work, client or ideas.
    const theirs = await w.boss.mutation(api.mktPackets.create, { name: "Theirs" }), theirKit = await w.boss.mutation(api.mktKits.create, { name: "Theirs" });
    for (const [kind, ref] of [["video", vid], ["brandKit", `client:${w.harbor}`], ["style", k], ["article", a]]) await expect(w.boss.mutation(api.mktPackets.addItem, { packetId: theirs, kind, ref })).rejects.toThrow(/isn't here/);
    await expect(w.boss.mutation(api.mktPackets.setHome, { packetId: theirs, home: { type: "client", id: w.harbor } })).rejects.toThrow(/isn't here/);
    await expect(w.boss.mutation(api.mktKits.set, { kitId: theirKit, addIdea: i })).rejects.toThrow(/isn't here/);
    await expect(w.boss.mutation(api.mktKits.set, { kitId: theirKit, brand: { kind: "client", id: w.harbor } })).rejects.toThrow(/isn't here/);
    // Even a row that somehow named it shows nothing, in the app and on the link.
    await w.t.run((ctx) => ctx.db.patch(theirs as Id<"mktPackets">, { items: [{ id: "z1", kind: "video", ref: vid }, { id: "z2", kind: "brandKit", ref: `client:${w.harbor}` }], share: { token: "crossbusinesstoken012345", on: true } }));
    expect((await w.boss.query(api.mktPackets.get, { packetId: theirs })).items.map((x: any) => [x.state, x.title])).toEqual([["gone", ""], ["gone", ""]]);
    expect((await w.t.query(api.mktPackets.shared, { token: "crossbusinesstoken012345" })).items).toEqual([]);
  });

  test("T7 the Marketing switch opens it; the other switches still hide what's theirs", async () => {
    const w = await world();
    for (const r of Object.values(SUGGESTED)) expect(r.marketing).toBeFalsy();
    const vid = await video(w);
    const none = await teamUser(w, "none@x.example", ["projects", "clients", "review"]), only = await teamUser(w, "only@x.example", ["marketing"]);
    const pk = await w.heston.mutation(api.mktPackets.create, { name: "P", home: { type: "client", id: w.harbor } });
    await w.heston.mutation(api.mktPackets.addItem, { packetId: pk, kind: "video", ref: vid });
    await w.heston.mutation(api.mktPackets.addItem, { packetId: pk, kind: "brandKit", ref: "business" });
    for (const [ref, args] of [[api.mktIdeas.list, {}], [api.mktKits.list, {}], [api.mktJournal.list, {}], [api.mktPackets.get, { packetId: pk }]] as const) {
      await expect(none.query(ref, args)).rejects.toThrow(/Not allowed/);
      await expect(w.maya.query(ref, args)).rejects.toThrow();
      await only.query(ref, args);
    }
    // Marketing alone: no client's name, no cut's title or picture, no brand; and it can't add, move or share them.
    const got = await only.query(api.mktPackets.get, { packetId: pk });
    expect(got.home).toBeNull();
    expect(got.items).toMatchObject([{ state: "closed", title: "", picture: null, to: null }, { state: "closed", title: "", colors: [] }]);
    expect(await only.query(api.mktFiles.homes, {})).toEqual({ clients: null, projects: null });
    expect(await only.query(api.mktPackets.choices, { packetId: pk, kind: "video" })).toEqual([]);
    expect(await only.query(api.mktPackets.choices, { packetId: pk, kind: "delivery" })).toEqual([]);
    const own = await only.mutation(api.mktPackets.create, { name: "Own" });
    await expect(only.mutation(api.mktPackets.addItem, { packetId: own, kind: "video", ref: vid })).rejects.toThrow(/Not allowed/);
    await expect(only.mutation(api.mktPackets.setHome, { packetId: pk, home: null })).rejects.toThrow(/Not allowed/);
    const hidden = (await w.heston.query(api.mktPackets.get, { packetId: pk })).items[0].id;
    await only.mutation(api.mktPackets.editItem, { packetId: pk, itemId: hidden, team: true }); // hiding is always fine; showing it again isn't theirs
    await expect(only.mutation(api.mktPackets.editItem, { packetId: pk, itemId: hidden, team: false })).rejects.toThrow(/Not allowed/);
    await expect(only.mutation(api.mktPackets.share, { packetId: pk, on: true })).rejects.toThrow(/can't open yourself/);
    await expect(only.mutation(api.mktIdeas.create, idea({ home: { type: "client", id: w.harbor } }))).rejects.toThrow(/Not allowed/);
  });

  // Independent review, Dec 22.
  test("T8 video pictures go out signed, in the app and on the client's link", async () => {
    const w = await world();
    process.env.BUNNY_STILLS_CDN = "stills.example"; process.env.BUNNY_STILLS_TOKEN_KEY = "k";
    try {
      const vid = await video(w, { final: true }), id = await w.heston.mutation(api.mktPackets.create, { name: "P" });
      await w.heston.mutation(api.mktPackets.addItem, { packetId: id, kind: "video", ref: vid });
      const token = await w.heston.mutation(api.mktPackets.share, { packetId: id, on: true });
      expect((await w.heston.query(api.mktPackets.get, { packetId: id })).items[0].picture).toMatch(/v1\.jpg\?token=/);
      expect((await w.t.query(api.mktPackets.shared, { token })).items[0].picture).toMatch(/v1\.jpg\?token=/);
      await w.t.run(async (ctx) => { for (const x of await ctx.db.query("versions").collect()) await ctx.db.patch(x._id, { posterUrl: undefined }); });
      expect((await w.t.query(api.mktPackets.shared, { token })).items[0].picture).toMatch(/thumbnail\.jpg/); // no poster: its thumbnail
    } finally { delete process.env.BUNNY_STILLS_CDN; delete process.env.BUNNY_STILLS_TOKEN_KEY; }
  });

  test("T9 a project moved to another client takes its packet's link off", async () => {
    const w = await world();
    const to = await w.t.run((ctx) => ctx.db.insert("clients", { businessId: w.A, name: "Northline", createdAt: 0 } as never));
    await w.t.run((ctx) => ctx.db.patch(w.p, { clientId: w.harbor, client: "Harbor Coffee" } as never));
    const id = await w.heston.mutation(api.mktPackets.create, { name: "P", home: { type: "project", id: w.p } }), other = await w.heston.mutation(api.mktPackets.create, { name: "Other" });
    const token = await w.heston.mutation(api.mktPackets.share, { packetId: id, on: true }), stays = await w.heston.mutation(api.mktPackets.share, { packetId: other, on: true });
    await w.heston.mutation(api.homes.moveProject, { projectId: w.p, clientId: to });
    expect(await w.t.query(api.mktPackets.shared, { token })).toBeNull();
    expect(await w.t.query(api.mktPackets.shared, { token: stays })).toMatchObject({ name: "Other" });
  });

  test("T10 a link that shows what someone can't open never gives them its address", async () => {
    const w = await world();
    const vid = await video(w), only = await teamUser(w, "only@x.example", ["marketing"]);
    const id = await w.heston.mutation(api.mktPackets.create, { name: "P" });
    await w.heston.mutation(api.mktPackets.addItem, { packetId: id, kind: "video", ref: vid });
    const token = await w.heston.mutation(api.mktPackets.share, { packetId: id, on: true });
    expect((await w.heston.query(api.mktPackets.get, { packetId: id })).share).toEqual({ on: true, token });
    expect((await only.query(api.mktPackets.get, { packetId: id })).share).toEqual({ on: true, token: null });
    await expect(only.mutation(api.mktPackets.share, { packetId: id, on: true })).rejects.toThrow(/can't open yourself/);
    expect(await only.mutation(api.mktPackets.share, { packetId: id, on: false })).toBeNull(); // turning it off is always fine
    // The same for a client's brand kit under a creative kit: closed says nothing about whose it is.
    await w.t.run((ctx) => ctx.db.patch(w.harbor, { brandKit: { colors: [], fonts: {}, files: [], links: [], tone: [] } }));
    const kit = await w.heston.mutation(api.mktKits.create, { name: "K" });
    await w.heston.mutation(api.mktKits.set, { kitId: kit, brand: { kind: "client", id: w.harbor } });
    expect(JSON.stringify(await only.query(api.mktKits.get, { kitId: kit }))).not.toContain(w.harbor);
  });

  test("T11 a kit's lines are refused, never cut short; a picture that never made it into the words goes a day later", async () => {
    const w = await world();
    const k = await w.heston.mutation(api.mktKits.create, { name: "K" }), kit = { kitId: k, rev: 1, name: "K", answers: {}, colors: [], links: [] };
    await expect(w.heston.mutation(api.mktKits.save, { ...kit, lines: Array.from({ length: 80 }, (_, n) => `Line ${n}`) })).rejects.toThrow(/Up to 60 lines/);
    await expect(w.heston.mutation(api.mktKits.save, { ...kit, lines: ["x".repeat(301)] })).rejects.toThrow(/up to 300 characters/);
    expect(await w.heston.mutation(api.mktKits.save, { ...kit, lines: ["x".repeat(300), "", ...Array.from({ length: 59 }, () => "a")] })).toEqual({ rev: 2, conflict: false });
    const a = await w.heston.mutation(api.mktJournal.create, { title: "A" }), used = await attach(w, "mktArticles", a, { inline: true }), stray = await attach(w, "mktArticles", a, { inline: true });
    await w.heston.mutation(api.mktJournal.save, { articleId: a, rev: 1, title: "A", summary: "", body: doc(p("Hi"), { type: "noteImage", attrs: { fileId: used.id, alt: "" } }) });
    await w.t.run(async (ctx) => { const x = (await ctx.db.get(a as Id<"mktArticles">))!; await ctx.db.patch(x._id, { files: x.files!.map((f) => (f.goneAt ? { ...f, goneAt: f.goneAt - 86_500_000 } : f)) }); });
    for (const f of [used, stray]) await w.t.mutation(internal.mktFiles.dropGone, { on: { table: "mktArticles", id: a }, fileId: f.id });
    expect([await alive(w, used.storageId), await alive(w, stray.storageId)]).toEqual([true, false]);
  });
});
