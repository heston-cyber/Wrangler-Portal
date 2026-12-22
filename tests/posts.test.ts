// Marketing › Planner (MK2, Dec 22; plan "WP - Marketing Planner and Calendar"). T2.1 a carousel from Review, edited per
// platform and taken from Idea to Approved. T2.2 nothing is scheduled before it's approved. T2.3 each platform's limits.
// T2.4 another business sees none of it. Then who may approve, files, posted by hand, copies and Dropbox.
import { describe, expect, test } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { world as base } from "./payHarness";
import { PERMS, type Perm } from "../convex/lib/perms";
import { captionLength, checklistOf, cleanWords, momentFor, postLink, problemsOf, whyNot, youtubeTitle } from "../convex/lib/posts";

const api = anyApi;
const world = async () => { const w = await base(); return { ...w, B: await w.t.run(async (ctx) => (await ctx.db.query("businesses").withIndex("by_slug", (q) => q.eq("slug", "other")).unique())!._id) }; };
type W = Awaited<ReturnType<typeof world>>;
const HOUR = 3_600_000;
const soon = () => ({ day: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10), time: "09:00" });

async function teamUser(w: W, email: string, on: Perm[]) {
  const sub = await w.t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email, name: email.split("@")[0], role: "team", emailVerificationTime: 0 });
    await ctx.db.insert("memberships", { businessId: w.A, email, userId: u, role: "team", teamRole: "producer", perms: Object.fromEntries(PERMS.map((x) => [x, on.includes(x)])), createdAt: 1 });
    return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + HOUR })}`;
  });
  return w.t.withIdentity({ subject: sub });
}
/** A video in Review with its cuts ready, in this business (or another). */
const cut = (w: W, title: string, o: { biz?: Id<"businesses">; versions?: number; status?: "ready" | "processing" } = {}) => w.t.run(async (ctx) => {
  const businessId = o.biz ?? w.A;
  const projectId = o.biz ? await ctx.db.insert("projects", { businessId, name: "Theirs", createdAt: 0 }) : w.p;
  const videoId = await ctx.db.insert("videos", { businessId, projectId, title, createdAt: 0, updatedAt: 0 });
  const ids: Id<"versions">[] = [];
  for (let n = 1; n <= (o.versions ?? 1); n++) ids.push(await ctx.db.insert("versions", { businessId, videoId, number: n, status: o.status ?? "ready", bunnyGuid: `g${title}${n}`, fileName: "a.mp4", startTimecode: "01:00:00:00", lengthSeconds: 12, createdAt: 0 } as never));
  return ids;
});
const upload = (w: W, type: string, bytes = "x") => w.t.run(async (ctx) => {
  const id = await ctx.storage.store(new Blob([bytes], { type }));
  await ctx.db.patch(id as never, { contentType: type } as never); // the test storage doesn't keep a file's kind; Convex does
  return id;
});
const alive = (w: W, id: string) => w.t.run(async (ctx) => !!(await ctx.db.system.get(id as Id<"_storage">)));
/** Where it goes, one platform at a time (as the page sends it). */
const goes = async (w: W, postId: string, ...places: [string, string | null][]) => { for (const [platform, format] of places) await w.heston.mutation(api.posts.update, { postId, where: { platform, format } }); };
/** Moves it along as someone looking at it as it is now. */
const go = async (who: any, postId: string, status: string) => who.mutation(api.posts.setStatus, { postId, status, seen: (await get(who, postId)).stamp });
const get = (who: any, postId: string) => who.query(api.posts.get, { postId }) as Promise<any>;
const words = async (who: any, postId: string, a: Record<string, unknown>) => who.mutation(api.posts.saveWords, { postId, rev: (await get(who, postId)).rev, caption: "", ...a });
/** A Reel that's good to go. */
async function reel(w: W, who: any = w.heston, o: { when?: boolean } = {}) {
  const [v] = await cut(w, `Teaser ${Math.random()}`);
  const id = await w.heston.mutation(api.posts.create, { title: "Teaser" });
  await w.heston.mutation(api.posts.addMedia, { postId: id, items: [{ from: "review", versionId: v }] });
  await w.heston.mutation(api.posts.update, { postId: id, where: { platform: "instagram", format: "reel" }, ...(o.when ? soon() : {}) });
  await words(w.heston, id, { caption: "Out Friday." });
  void who;
  return id as string;
}
const dropbox = (w: W, folder = "/Clients/Harbor/Spot") => w.t.run(async (ctx) => { await ctx.db.patch(w.p, { dropboxFolder: folder }); });

describe("Marketing: Planner (MK2)", () => {
  test("T2.1 a carousel from Review is edited per platform and goes from Idea to Approved", async () => {
    const w = await world();
    const [a] = await cut(w, "One"), [b] = await cut(w, "Two"), [c] = await cut(w, "Three");
    const id = await w.heston.mutation(api.posts.create, { title: "  Harbor   launch ", notes: "Tag the roaster", clientId: w.harbor });
    expect((await w.heston.query(api.posts.list, {})).posts).toMatchObject([{ _id: id, title: "Harbor launch", status: "idea", client: { _id: w.harbor }, places: [], media: 0, problem: "Add a video or a photo." }]);
    const found = await w.heston.query(api.posts.reviewVideos, { text: "t" });
    expect(found.map((x: any) => x.title).sort()).toEqual(["Three", "Two"]);
    await w.heston.mutation(api.posts.addMedia, { postId: id, items: [a, b, c].map((versionId) => ({ from: "review", versionId })) });
    // The same cut twice is one.
    expect((await w.heston.mutation(api.posts.addMedia, { postId: id, items: [{ from: "review", versionId: a }] })).added).toEqual([]);
    await goes(w, id, ["instagram", "carousel"]);
    let p = await get(w.heston, id);
    expect(p.mediaList.map((m: any) => [m.name, m.version, m.seconds])).toEqual([["One", 1, 12], ["Two", 1, 12], ["Three", 1, 12]]);
    await w.heston.mutation(api.posts.arrangeMedia, { postId: id, ids: [p.mediaList[2].id, p.mediaList[0].id], remove: [p.mediaList[1].id] });
    p = await get(w.heston, id);
    expect(p.mediaList.map((m: any) => m.name)).toEqual(["Three", "One"]);
    await words(w.heston, id, { caption: "For everyone", split: true, captions: { instagram: "For Instagram #coffee" }, notes: "Tag the roaster" });
    await go(w.heston, id, "drafting");
    await go(w.heston, id, "review");
    await go(w.heston, id, "approved");
    p = await get(w.heston, id);
    expect(p).toMatchObject({ status: "approved", problem: null, words: { caption: "For everyone", split: true, captions: { instagram: "For Instagram #coffee" }, notes: "Tag the roaster" } });
    expect(p.approvedAt).toBeGreaterThan(0);
    expect(p.log.map((l: any) => l.text)).toEqual(["made this post", "added 3 files", "changed where it goes", "took Two off", "edited the words", "moved it to Drafting", "said it's ready for review", "approved it"]);
  });

  test("T2.2 a post can't be Scheduled before it's Approved, or without a day and time to come", async () => {
    const w = await world();
    const id = await reel(w, w.heston, { when: true });
    const to = (status: string) => go(w.heston, id, status);
    for (const from of ["idea", "drafting", "review"]) {
      await to(from);
      await expect(to("scheduled")).rejects.toThrow(/Approve it first/);
      await expect(to("posted")).rejects.toThrow(/Say where it was posted/);
    }
    await to("approved");
    await w.heston.mutation(api.posts.update, { postId: id, time: null });
    await expect(to("scheduled")).rejects.toThrow(/Pick a day and a time/);
    await w.heston.mutation(api.posts.update, { postId: id, day: "2020-01-01", time: "09:00" });
    await expect(to("scheduled")).rejects.toThrow(/has passed/);
    await w.heston.mutation(api.posts.update, { postId: id, ...soon() });
    await to("scheduled");
    expect(await get(w.heston, id)).toMatchObject({ status: "scheduled", at: momentFor(soon().day, "09:00") });
    // Its date can move, but not into the past; taking the date off takes it off the schedule, still approved.
    await expect(w.heston.mutation(api.posts.update, { postId: id, day: "2020-01-01" })).rejects.toThrow(/has passed/);
    expect(await w.heston.mutation(api.posts.update, { postId: id, day: null })).toMatchObject({ status: "approved" });
    expect((await get(w.heston, id)).approvedAt).toBeGreaterThan(0);
  });

  test("T2.3 a caption too long for one platform is kept, said, and stops the post there alone", async () => {
    const w = await world();
    const id = await reel(w);
    await goes(w, id, ["tiktok", "video"], ["youtube", "short"]);
    const long = "a".repeat(2341);
    await words(w.heston, id, { caption: long, youtube: { title: "Launch", kids: false } });
    let p = await get(w.heston, id);
    expect(p.words.caption).toBe(long);
    expect(problemsOf({ media: p.mediaList, places: p.places }, p.words)).toEqual([{ key: "caption", platform: "instagram", text: "Instagram caption is 141 characters too long", detail: "2,341 of 2,200." }]);
    await expect(go(w.heston, id, "review")).rejects.toThrow(/Instagram caption is 141 characters too long: 2,341 of 2,200/);
    // Its own shorter words for Instagram, and it can go.
    await words(w.heston, id, { caption: long, split: true, captions: { instagram: "Short" }, youtube: { title: "Launch", kids: false } });
    await go(w.heston, id, "review");
    // Too long again while it waits: back to Drafting, and the page is told why.
    expect((await words(w.heston, id, { caption: long, split: true, captions: { instagram: "b".repeat(2201) }, youtube: { title: "Launch", kids: false } })).back).toMatch(/back in Drafting: Instagram caption is 1 character too long/);
    p = await get(w.heston, id);
    expect(p).toMatchObject({ status: "drafting", approvedAt: null });
  });

  test("T2.3b the rules: every platform's own limit, hashtags, YouTube's title and audience, and what each format takes", () => {
    const video = { id: "v", kind: "video" as const }, photo = { id: "p", kind: "photo" as const };
    const on = (platform: string, format: string, media: any[], w: any = { caption: "x" }) => problemsOf({ media, places: [{ platform, format }] }, w).map((x) => x.text);
    expect(on("tiktok", "video", [video], { caption: "a".repeat(4000) })).toEqual([]);
    expect(on("tiktok", "video", [video], { caption: "a".repeat(4001) })).toEqual(["TikTok caption is 1 character too long"]);
    const yt = { title: "T", kids: false };
    expect(on("youtube", "video", [video], { caption: "a".repeat(5000), youtube: yt })).toEqual([]);
    expect(on("youtube", "video", [video], { caption: "é".repeat(2501), youtube: yt })).toEqual(["YouTube caption is 2 characters too long"]); // YouTube counts bytes
    expect(on("youtube", "video", [video], { caption: "x", youtube: { title: "t".repeat(101), kids: true } })).toEqual(["YouTube title is 1 character too long"]);
    expect(on("youtube", "video", [video], { caption: "a <b>", youtube: yt })[0]).toMatch(/< or >/);
    expect(on("youtube", "video", [video], { caption: "" })).toEqual(["YouTube needs a title.", "Say whether the YouTube video is made for kids."]);
    expect(youtubeTitle({ caption: "\nFirst line\nmore" })).toBe("First line");
    expect(on("instagram", "reel", [video], { caption: "#a ".repeat(30) })).toEqual([]);
    expect(on("instagram", "reel", [video], { caption: "#a ".repeat(31) })).toEqual(["Instagram allows 30 hashtags"]);
    expect(on("instagram", "story", [photo], { caption: "a".repeat(9000) })).toEqual([]); // a Story has no caption
    expect(on("instagram", "feed", [video])[0]).toMatch(/as a Reel/);
    expect(on("instagram", "feed", [photo, photo])[0]).toMatch(/one photo/);
    expect(on("instagram", "carousel", [photo])[0]).toMatch(/2 to 10/);
    expect(on("instagram", "reel", [photo])[0]).toMatch(/one video/);
    expect(on("tiktok", "video", [video, video])).toEqual(["TikTok takes one video."]);
    expect(captionLength("👍🏽", "instagram")).toBe(2);
    // The rule for moving is one function, on the server and on the page.
    const by = { owner: false, approvalOff: false, now: 0 };
    expect(whyNot({ status: "review", at: 9 }, "approved", [], by)).toMatch(/Only the owner/);
    expect(whyNot({ status: "scheduled", at: 9 }, "approved", [], by)).toBeNull();
    expect(whyNot({ status: "posted" }, "idea", [], { ...by, owner: true })).toMatch(/locked/);
    expect(checklistOf({ status: "drafting", media: [photo], places: [{ platform: "instagram", format: "feed" }] }, { caption: "x" }).map((c) => [c.key, c.done])).toEqual([["media", true], ["caption", true], ["approved", false]]);
    expect(cleanWords({ caption: "a\r\nb", notes: "  ", youtube: { title: " " } })).toEqual({ caption: "a\nb" });
    expect(postLink("instagram", "https://www.instagram.com/reel/abc/")).toBe("https://www.instagram.com/reel/abc/");
    for (const bad of ["javascript:alert(1)", "http://instagram.com/x", "https://instagram.com.evil.example/x", "https://a@instagram.com/x", "https://tiktok.com/x", "nope"]) expect(postLink("instagram", bad)).toBeNull();
    expect(momentFor("2026-07-01", "09:00")).toBe(Date.parse("2026-07-01T14:00:00Z")); // Central, summer
    expect(momentFor("2026-12-01", "09:00")).toBe(Date.parse("2026-12-01T15:00:00Z")); // and winter
  });

  test("T2.4 another business sees none of these posts, and can't use its videos, clients or posts here", async () => {
    const w = await world();
    const id = await reel(w), mine = await w.boss.mutation(api.posts.create, { title: "Theirs" });
    const m = (await get(w.heston, id)).mediaList[0].id;
    expect((await w.boss.query(api.posts.list, {})).posts.map((p: any) => p.title)).toEqual(["Theirs"]);
    expect((await w.heston.query(api.posts.list, {})).posts.map((p: any) => p.title)).toEqual(["Teaser"]);
    expect(await get(w.boss, id)).toBeNull();
    for (const [fn, a] of Object.entries({ saveWords: { rev: 1, caption: "x" }, update: { title: "x" }, setStatus: { status: "drafting" }, markPosted: { places: [{ platform: "instagram" }] }, unmarkPosted: {}, duplicate: {}, addMedia: { items: [] }, attachUrl: {}, setCover: { cover: null }, arrangeMedia: { ids: [] }, useNewest: { mediaId: m } }))
      await expect(w.boss.mutation(api.posts[fn], { postId: id, ...a }), fn).rejects.toThrow(/isn't here any more/);
    await w.boss.mutation(api.posts.remove, { postId: id });
    expect(await get(w.heston, id)).toMatchObject({ title: "Teaser", mediaList: [{ id: m }] });
    // Its own post can't be given this business's cut, client or Dropbox file.
    const [v] = await cut(w, "Ours");
    await dropbox(w);
    await expect(w.boss.mutation(api.posts.addMedia, { postId: mine, items: [{ from: "review", versionId: v }] })).rejects.toThrow(/isn't ready in Review/);
    await expect(w.boss.mutation(api.posts.addMedia, { postId: mine, items: [{ from: "dropbox", projectId: w.p, path: "/clients/harbor/spot/a.mp4" }] })).rejects.toThrow(/isn't in this project/);
    await expect(w.boss.mutation(api.posts.update, { postId: mine, clientId: w.harbor })).rejects.toThrow(/isn't here any more/);
    expect(await w.boss.query(api.posts.reviewVideos, {})).toEqual([]);
    expect((await w.boss.query(api.posts.sources, {})).projects.some((p: any) => p._id === w.p)).toBe(false);
    await expect(w.boss.action(api.posts.dropboxThumbs, { projectId: w.p, paths: ["/clients/harbor/spot/a.jpg"] })).rejects.toThrow(/no Dropbox folder/);
    // A file this business uploaded can't be put on theirs.
    const f = await upload(w, "image/jpeg");
    expect(await w.heston.mutation(api.posts.attach, { postId: await w.heston.mutation(api.posts.create, {}), storageId: f, as: { kind: "media", name: "a.jpg" } })).toMatchObject({ id: expect.any(String) });
    await expect(w.boss.mutation(api.posts.attach, { postId: mine, storageId: f, as: { kind: "media", name: "a.jpg" } })).rejects.toThrow(/isn't one of yours/);
    expect(await alive(w, f)).toBe(true);
  });

  test("only someone with Marketing may use it, and only the owner approves, until the owner turns approval off", async () => {
    const w = await world();
    const id = await reel(w, w.heston, { when: true });
    const none = await teamUser(w, "none@x.example", PERMS.filter((p) => p !== "marketing")), mate = await teamUser(w, "mate@x.example", ["marketing"]);
    for (const who of [none, w.t]) {
      await expect(who.query(api.posts.list, {})).rejects.toThrow();
      await expect(get(who, id)).rejects.toThrow();
      await expect(who.mutation(api.posts.create, { title: "x" })).rejects.toThrow();
    }
    // Marketing alone: posts, but no client names, no picking from Review or Dropbox.
    await w.heston.mutation(api.posts.update, { postId: id, clientId: w.harbor });
    expect(await get(mate, id)).toMatchObject({ client: null, owner: false, canClient: false, canReview: false, canDropbox: false });
    await expect(mate.query(api.posts.reviewVideos, {})).rejects.toThrow(/Not allowed/);
    await expect(mate.mutation(api.posts.addMedia, { postId: id, items: [{ from: "dropbox", projectId: w.p, path: "/x" }] })).rejects.toThrow(/Not allowed/);
    await expect(mate.mutation(api.posts.update, { postId: id, clientId: null })).rejects.toThrow(/Not allowed/);
    expect(await mate.query(api.posts.sources, {})).toEqual({ review: false, dropbox: false, projects: [] });
    await expect(mate.mutation(api.posts.setApproval, { skip: true })).rejects.toThrow(/Not allowed/);
    // They get it ready; the owner approves; they may then schedule it.
    await go(mate, id, "review");
    await expect(go(mate, id, "approved")).rejects.toThrow(/Only the owner/);
    await go(w.heston, id, "approved");
    await go(mate, id, "scheduled");
    // Notes and dates leave the approval alone. New words from the team need it again; the owner's own don't.
    expect((await words(mate, id, { caption: "Out Friday.", notes: "call them" })).back).toBeNull();
    await words(w.heston, id, { caption: "Out Friday!", notes: "call them" });
    expect((await get(mate, id)).status).toBe("scheduled");
    expect((await words(mate, id, { caption: "Out now", notes: "call them" })).back).toMatch(/changed after it was approved/);
    expect(await get(mate, id)).toMatchObject({ status: "drafting", approvedAt: null, approvedBy: null });
    await expect(go(mate, id, "scheduled")).rejects.toThrow(/Approve it first/);
    // Approval off: the team may take it all the way, and it still has to be good to go.
    await w.heston.mutation(api.posts.setApproval, { skip: true });
    expect((await get(mate, id)).approvalOff).toBe(true);
    await go(mate, id, "scheduled");
    expect(await get(mate, id)).toMatchObject({ status: "scheduled", approvedBy: "mate" });
    expect((await words(mate, id, { caption: "a".repeat(3000) })).back).toMatch(/too long/);
    expect((await w.boss.query(api.posts.list, {})).approvalOff).toBe(false); // this business's choice alone
  });

  test("words saved on an older copy never overwrite newer ones", async () => {
    const w = await world();
    const id = await reel(w), rev = (await get(w.heston, id)).rev;
    expect(await w.heston.mutation(api.posts.saveWords, { postId: id, rev, caption: "New" })).toMatchObject({ rev: rev + 1, conflict: false });
    expect(await w.heston.mutation(api.posts.saveWords, { postId: id, rev, caption: "Old" })).toMatchObject({ rev: rev + 1, conflict: true });
    expect((await get(w.heston, id)).words.caption).toBe("New");
  });

  test("files: a photo, its picture and a cover are kept, refused ones deleted, and a copy keeps what it shares", async () => {
    const w = await world();
    const id = await w.heston.mutation(api.posts.create, { title: "Files" });
    const attach = (storageId: string, as: Record<string, unknown>, postId = id) => w.heston.mutation(api.posts.attach, { postId, storageId, as }) as Promise<any>;
    for (const [type, name] of [["image/svg+xml", "a.svg"], ["text/html", "a.jpg"], ["video/mp4", "a.jpg"], ["application/pdf", "a.pdf"]] as const) {
      const f = await upload(w, type);
      expect((await attach(f, { kind: "media", name })).error, name).toMatch(/can't be posted/);
      expect(await alive(w, f)).toBe(false);
    }
    const film = await upload(w, "video/mp4"), small = await upload(w, "image/jpeg"), cover = await upload(w, "image/jpeg"), cover2 = await upload(w, "image/jpeg");
    const { id: m } = await attach(film, { kind: "media", name: "clip.mp4", seconds: 9.5 });
    await attach(small, { kind: "thumb", mediaId: m });
    await attach(cover, { kind: "cover", mediaId: m, at: 4 });
    expect(await get(w.heston, id)).toMatchObject({ mediaList: [{ id: m, seconds: 9.5, hasThumb: true }], cover: { mediaId: m, at: 4 } });
    await attach(cover2, { kind: "cover", mediaId: m, at: 5 });
    expect([await alive(w, cover), await alive(w, cover2)]).toEqual([false, true]);
    // Someone else's file id already in use is never attached again, or deleted.
    expect((await attach(film, { kind: "media", name: "clip.mp4" })).error).toMatch(/didn't upload/);
    expect(await alive(w, film)).toBe(true);
    const copy = await w.heston.mutation(api.posts.duplicate, { postId: id });
    const third = await w.heston.mutation(api.posts.duplicate, { postId: copy });
    expect(await get(w.heston, copy)).toMatchObject({ title: "Files (copy)", status: "drafting", approvedAt: null, day: null });
    await w.heston.mutation(api.posts.remove, { postId: id });
    expect(await alive(w, film)).toBe(true);
    await w.heston.mutation(api.posts.arrangeMedia, { postId: copy, remove: [m] });
    expect((await get(w.heston, copy)).cover).toBeNull();
    expect([await alive(w, film), await alive(w, small), await alive(w, cover2)]).toEqual([true, true, true]);
    await w.heston.mutation(api.posts.remove, { postId: third });
    expect([await alive(w, film), await alive(w, small), await alive(w, cover2)]).toEqual([false, false, false]);
    expect(await w.t.run(async (ctx) => (await ctx.db.query("postBodies").collect()).length)).toBe(1);
  });

  test("posted by hand: one platform at a time, real links only, then locked; taken back; a copy starts again", async () => {
    const w = await world();
    const id = await reel(w);
    await goes(w, id, ["tiktok", "video"]);
    const mark = (places: unknown[]) => w.heston.mutation(api.posts.markPosted, { postId: id, places });
    await expect(mark([{ platform: "instagram" }])).rejects.toThrow(/Approve it first/);
    await go(w.heston, id, "approved");
    await expect(mark([{ platform: "youtube" }])).rejects.toThrow(/doesn't go to YouTube/);
    await expect(mark([{ platform: "instagram", url: "javascript:alert(1)" }])).rejects.toThrow(/isn't a link to Instagram/);
    expect(await mark([{ platform: "instagram", url: "https://www.instagram.com/reel/abc/" }])).toEqual({ status: "approved" });
    await expect(w.heston.mutation(api.posts.update, { postId: id, where: { platform: "instagram", format: null } })).rejects.toThrow(/already on Instagram/);
    expect(await mark([{ platform: "tiktok" }])).toEqual({ status: "posted" });
    expect(await get(w.heston, id)).toMatchObject({ status: "posted", results: [{ platform: "instagram", url: "https://www.instagram.com/reel/abc/" }, { platform: "tiktok" }] });
    for (const f of [() => words(w.heston, id, { caption: "x" }), () => w.heston.mutation(api.posts.update, { postId: id, title: "x" }), () => go(w.heston, id, "idea"), () => w.heston.mutation(api.posts.arrangeMedia, { postId: id, ids: [] })])
      await expect(f()).rejects.toThrow(/locked/);
    const month = new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" }).slice(0, 7);
    expect((await w.heston.query(api.posts.list, { month })).posts).toHaveLength(1);
    expect((await w.heston.query(api.posts.list, { month: "2020-12" })).posts).toHaveLength(0);
    await expect(w.heston.query(api.posts.list, { month: "soon" })).rejects.toThrow(/Pick a month/);
    const copy = await get(w.heston, await w.heston.mutation(api.posts.duplicate, { postId: id }));
    expect(copy).toMatchObject({ status: "drafting", results: [], words: { caption: "Out Friday." } });
    await w.heston.mutation(api.posts.unmarkPosted, { postId: id });
    expect(await get(w.heston, id)).toMatchObject({ status: "approved", results: [] });
  });

  test("a newer cut in Review is offered and swapped in; one that's gone is said", async () => {
    const w = await world();
    const [v1, , v3] = await cut(w, "Film", { versions: 3 });
    const id = await w.heston.mutation(api.posts.create, { title: "Film" });
    await w.heston.mutation(api.posts.addMedia, { postId: id, items: [{ from: "review", versionId: v1 }] });
    const m = (await get(w.heston, id)).mediaList[0];
    expect(m).toMatchObject({ version: 1, newer: 3, gone: false });
    await w.heston.mutation(api.posts.setCover, { postId: id, cover: { mediaId: m.id, at: 4 } });
    await w.heston.mutation(api.posts.useNewest, { postId: id, mediaId: m.id });
    expect(await get(w.heston, id)).toMatchObject({ mediaList: [{ id: m.id, version: 3, newer: null }], cover: null });
    await w.t.run(async (ctx) => { await ctx.db.delete(v3!); });
    expect((await get(w.heston, id)).mediaList[0]).toMatchObject({ gone: true, name: "Film", thumb: null });
    const [notReady] = await cut(w, "Later", { status: "processing" });
    await expect(w.heston.mutation(api.posts.addMedia, { postId: id, items: [{ from: "review", versionId: notReady }] })).rejects.toThrow(/isn't ready/);
  });

  test("Dropbox: only photos and videos in the project's own folder, and only while they're still in it", async () => {
    const w = await world();
    await dropbox(w);
    const id = await w.heston.mutation(api.posts.create, { title: "Box" });
    const add = (path: string) => w.heston.mutation(api.posts.addMedia, { postId: id, items: [{ from: "dropbox", projectId: w.p, path }] });
    for (const bad of ["/clients/other/a.mp4", "/clients/harbor/spot2/a.mp4", "/clients/harbor/spot/../../other/a.mp4", "/a.mp4"]) await expect(add(bad), bad).rejects.toThrow(/isn't in this project/);
    await expect(add("/clients/harbor/spot/contract.pdf")).rejects.toThrow(/can't be posted/);
    await add("/Clients/Harbor/Spot/Stills/One.JPG");
    const m = (await get(w.heston, id)).mediaList[0];
    expect(m).toMatchObject({ source: "dropbox", kind: "photo", name: "one.jpg", url: null });
    // The project's folder is renamed or moved: the file is looked for in its new place.
    const { internal } = await import("../convex/_generated/api");
    const at = () => w.heston.query(internal.posts.fileFor as never, { postId: id, mediaId: m.id } as never) as Promise<{ path: string }>;
    expect((await at()).path).toBe("/clients/harbor/spot/stills/one.jpg");
    await dropbox(w, "/Clients/Harbor Coffee/Spot 2");
    expect((await at()).path).toBe("/clients/harbor coffee/spot 2/stills/one.jpg");
    // The same file, picked again after the move, is still one.
    expect((await add("/clients/harbor coffee/spot 2/stills/one.jpg")).added).toEqual([]);
    // The project has no folder any more: the link stops.
    await w.t.run(async (ctx) => { await ctx.db.patch(w.p, { dropboxFolder: undefined }); });
    await expect(w.heston.action(api.posts.fileUrl, { postId: id, mediaId: m.id })).rejects.toThrow(/has no Dropbox folder any more/);
  });

  test("a post holds ten, its name and dates are checked, and deleting one leaves a line in Activity", async () => {
    const w = await world();
    const id = await w.heston.mutation(api.posts.create, { title: "Ten", day: "2026-12-24", status: "drafting" });
    const vs = []; for (let i = 0; i < 11; i++) vs.push((await cut(w, `C${i}`))[0]);
    await w.heston.mutation(api.posts.addMedia, { postId: id, items: vs.slice(0, 10).map((versionId) => ({ from: "review", versionId })) });
    await expect(w.heston.mutation(api.posts.addMedia, { postId: id, items: [{ from: "review", versionId: vs[10] }] })).rejects.toThrow(/up to 10/);
    for (const [a, why] of [[{ day: "2026-13-01" }, /Pick a day/], [{ time: "25:00" }, /Pick a time/], [{ where: { platform: "youtube", format: "reel" } }, /one of that platform's formats/]] as const)
      await expect(w.heston.mutation(api.posts.update, { postId: id, ...a })).rejects.toThrow(why);
    await w.heston.mutation(api.posts.remove, { postId: id });
    await w.heston.mutation(api.posts.remove, { postId: id }); // twice is fine
    expect((await w.heston.query(api.posts.list, {})).posts).toEqual([]);
    expect(await w.t.run(async (ctx) => (await ctx.db.query("auditLog").collect()).filter((l) => /the post Ten/.test(l.text)).map((l) => l.text))).toEqual(["deleted the post Ten"]);
  });

  // ---------- what the independent review found (Dec 22) ----------
  test("two people at once: a new order or a platform never undoes what someone else just added", async () => {
    const w = await world();
    const id = await w.heston.mutation(api.posts.create, { title: "Both" });
    const attach = async (name: string) => (await w.heston.mutation(api.posts.attach, { postId: id, storageId: await upload(w, "image/jpeg"), as: { kind: "media", name } })).id as string;
    const a = await attach("a.jpg"), b = await attach("b.jpg");
    const c = await attach("c.jpg"); // someone else's, after this page was drawn
    await w.heston.mutation(api.posts.arrangeMedia, { postId: id, ids: [b, a] });
    let p = await get(w.heston, id);
    expect(p.mediaList.map((m: any) => m.name)).toEqual(["b.jpg", "a.jpg", "c.jpg"]);
    await w.heston.mutation(api.posts.arrangeMedia, { postId: id, remove: [a] });
    p = await get(w.heston, id);
    expect(p.mediaList.map((m: any) => m.id)).toEqual([b, c]);
    expect(p.mediaList.every((m: any) => !!m.url)).toBe(true); // their files are still there
    await goes(w, id, ["instagram", "carousel"], ["tiktok", "video"], ["instagram", "reel"], ["tiktok", null], ["youtube", "short"]);
    expect((await get(w.heston, id)).places).toEqual([{ platform: "instagram", format: "reel" }, { platform: "youtube", format: "short" }]);
  });

  test("an approval is only of what the owner's page showed, and a change since it was sent is said", async () => {
    const w = await world();
    const id = await reel(w), mate = await teamUser(w, "mate@x.example", ["marketing"]);
    await go(mate, id, "review");
    const seen = (await get(w.heston, id)).stamp, row = async () => (await w.heston.query(api.posts.list, {})).posts[0];
    expect((await row()).changed).toBe(false);
    await words(mate, id, { caption: "Something else entirely" });
    expect(await row()).toMatchObject({ status: "review", changed: true });
    for (const a of [{ seen }, {}]) await expect(w.heston.mutation(api.posts.setStatus, { postId: id, status: "approved", ...a })).rejects.toThrow(/changed since you opened it/);
    // Their notes are no change to what's posted. The owner's own words come back with the number they may approve.
    const r = await w.heston.mutation(api.posts.saveWords, { postId: id, rev: (await get(w.heston, id)).rev, caption: "Mine" });
    await words(mate, id, { caption: "Mine", notes: "call them" });
    await w.heston.mutation(api.posts.setStatus, { postId: id, status: "approved", seen: r.stamp });
    // Sent, then changed by the owner alone: nothing to point out.
    await go(w.heston, id, "review");
    await words(w.heston, id, { caption: "Mine again" });
    expect((await row()).changed).toBe(false);
  });

  test("approval turned back on: what the team approved in the meantime waits for the owner; the owner's own stands", async () => {
    const w = await world();
    const mate = await teamUser(w, "mate@x.example", ["marketing"]);
    const mine = await reel(w, w.heston, { when: true }), theirs = await reel(w, w.heston, { when: true }), touched = await reel(w, w.heston, { when: true });
    for (const id of [mine, touched]) await go(w.heston, id, "approved");
    const other = await w.boss.mutation(api.posts.create, { title: "Not this business's" });
    await w.t.run(async (ctx) => { await ctx.db.patch(other, { status: "approved", approvedAt: 1, approvedBy: "x" }); });
    const checks = async (id: string) => (await get(w.heston, id)).checks;
    expect(await checks(mine)).toEqual({ done: 3, of: 4 }); // all but the cover
    await w.heston.mutation(api.posts.setApproval, { skip: true });
    expect(await checks(mine)).toEqual({ done: 2, of: 3 }); // counted as the switch is now, not as it was at the last save
    await go(mate, theirs, "scheduled");
    await go(mate, touched, "scheduled");
    await words(mate, touched, { caption: "Changed while nobody had to approve" });
    expect(await get(mate, touched)).toMatchObject({ status: "scheduled", approvedBy: "mate" });
    expect(await w.heston.mutation(api.posts.setApproval, { skip: false })).toEqual({ waiting: 2 });
    expect(await get(w.heston, mine)).toMatchObject({ status: "approved" });
    for (const id of [theirs, touched]) expect(await get(w.heston, id)).toMatchObject({ status: "review", approvedAt: null, changed: false });
    expect((await get(w.boss, other)).status).toBe("approved");
  });

  test("a deleted cut can't be approved, a picture is made once, and a late upload leaves no file behind", async () => {
    const w = await world();
    const id = await reel(w), m = (await get(w.heston, id)).mediaList[0].id;
    const attach = async (postId: string, storageId: string, as: Record<string, unknown>) => w.heston.mutation(api.posts.attach, { postId, storageId, as }) as Promise<any>;
    await go(w.heston, id, "review");
    await w.t.run(async (ctx) => { await ctx.db.delete((await ctx.db.get(id as Id<"posts">))!.media[0]!.versionId!); });
    await expect(go(w.heston, id, "approved")).rejects.toThrow(/was deleted from Review/);
    await go(w.heston, id, "drafting"); // it can still go back to be fixed
    await w.heston.mutation(api.posts.arrangeMedia, { postId: id, remove: [m] });
    const film = await upload(w, "video/mp4"), one = await upload(w, "image/jpeg"), two = await upload(w, "image/jpeg"), three = await upload(w, "image/jpeg"), shot = await upload(w, "image/jpeg");
    const { id: v } = await attach(id, film, { kind: "media", name: "clip.mp4" }), { id: ph } = await attach(id, shot, { kind: "media", name: "a.jpg" });
    await attach(id, one, { kind: "thumb", mediaId: v });
    expect((await attach(id, two, { kind: "thumb", mediaId: v })).error).toMatch(/already/);
    expect((await attach(id, three, { kind: "thumb", mediaId: ph })).error).toMatch(/already/);
    expect([await alive(w, one), await alive(w, two), await alive(w, three)]).toEqual([true, false, false]);
    await w.heston.mutation(api.posts.remove, { postId: id });
    const late = await upload(w, "image/jpeg");
    expect((await attach(id, late, { kind: "media", name: "late.jpg" })).error).toMatch(/isn't here any more/);
    expect(await alive(w, late)).toBe(false);
  });

  test("the last place it was waiting for comes off: it's posted. A month finds its posts however many are open", async () => {
    const w = await world();
    const id = await reel(w);
    await goes(w, id, ["tiktok", "video"]);
    await go(w.heston, id, "approved");
    await w.heston.mutation(api.posts.markPosted, { postId: id, places: [{ platform: "instagram" }] });
    expect(await w.heston.mutation(api.posts.update, { postId: id, where: { platform: "tiktok", format: null } })).toMatchObject({ status: "posted" });
    expect((await get(w.heston, id)).postedAt).toBeGreaterThan(0);
    const old = await w.heston.mutation(api.posts.create, { title: "Far ahead", day: "2027-05-20" });
    await w.t.run(async (ctx) => { for (let i = 0; i < 305; i++) await ctx.db.insert("posts", { businessId: w.A, title: `n${i}`, status: "idea", media: [], places: [], checks: { done: 0, of: 1 }, createdBy: "x", rev: 1, createdAt: 1, updatedAt: Date.now() + 1000 + i }); });
    const all = await w.heston.query(api.posts.list, {});
    expect([all.more, all.posts.some((p: any) => p._id === old)]).toEqual([true, false]);
    expect((await w.heston.query(api.posts.list, { month: "2027-05" })).posts.map((p: any) => p.title)).toEqual(["Far ahead"]);
  });

  test("someone without Clients isn't told which client a project is for", async () => {
    const w = await world();
    await w.t.run(async (ctx) => { await ctx.db.patch(w.p, { clientId: w.harbor }); });
    const mate = await teamUser(w, "mate@x.example", ["marketing", "review", "projects"]);
    const of = async (who: any) => (await who.query(api.posts.sources, {})).projects.find((p: any) => p._id === w.p);
    expect((await of(w.heston)).clientId).toBe(w.harbor);
    expect(await of(mate)).toMatchObject({ clientId: null });
    expect(Object.keys(await of(mate))).not.toContain("client");
  });
});

describe("Marketing: Calendar (MK3)", () => {
  const plus = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const range = (who: any, from: string, to: string) => who.query(api.posts.range, { from, to }) as Promise<any>;
  const ids = (rows: any[]) => rows.map((p) => p._id);

  test("T3.1 a post moved to another day keeps its time and its status, and the calendar shows it there alone", async () => {
    const w = await world();
    const id = await reel(w, w.heston, { when: true }), { day, time } = soon(), next = plus(day, 2);
    for (const status of ["drafting", "review", "approved", "scheduled"]) {
      await go(w.heston, id, status);
      await w.heston.mutation(api.posts.update, { postId: id, day: next });
      expect(await get(w.heston, id)).toMatchObject({ status, day: next, time, at: momentFor(next, time) });
      await w.heston.mutation(api.posts.update, { postId: id, day, time }); // Undo
      expect(await get(w.heston, id)).toMatchObject({ status, day, time });
    }
    // A week: its new time too.
    await w.heston.mutation(api.posts.update, { postId: id, day: next, time: "14:15" });
    expect(await get(w.heston, id)).toMatchObject({ status: "scheduled", at: momentFor(next, "14:15") });
    expect(ids((await range(w.heston, next, next)).posts)).toEqual([id]);
    expect((await range(w.heston, day, plus(day, 1))).posts).toEqual([]);
  });

  test("T3.2 one dragged in from Unscheduled is scheduled in one save, or not touched at all", async () => {
    const w = await world();
    const id = await reel(w), { day, time } = soon();
    const drop = (o: Record<string, unknown> = {}) => w.heston.mutation(api.posts.schedule, { postId: id, day, time, ...o });
    expect((await range(w.heston, day, day)).waiting).toEqual([]);
    for (const status of ["idea", "drafting", "review"]) { await go(w.heston, id, status); await expect(drop()).rejects.toThrow(/Approve it first/); }
    await go(w.heston, id, "approved");
    expect(ids((await range(w.heston, day, day)).waiting)).toEqual([id]);
    await expect(drop({ day: "2020-01-01" })).rejects.toThrow(/has passed/);
    await expect(drop({ time: "9" })).rejects.toThrow(/Pick a time/);
    await expect(drop({ day: "Friday" })).rejects.toThrow(/Pick a day/);
    expect(await get(w.heston, id)).toMatchObject({ status: "approved", day: null, time: null });
    await drop();
    const r = await range(w.heston, day, day);
    expect([ids(r.posts), r.waiting]).toEqual([[id], []]);
    expect(await get(w.heston, id)).toMatchObject({ status: "scheduled", at: momentFor(day, time) });
    expect((await get(w.heston, id)).log.at(-1).text).toBe("scheduled it");
    await expect(drop()).rejects.toThrow(/on the schedule already/);
    // Undo: back in the tray, still approved.
    await w.heston.mutation(api.posts.update, { postId: id, day: null, time: null });
    expect(ids((await range(w.heston, day, day)).waiting)).toEqual([id]);
    expect((await get(w.heston, id)).approvedAt).toBeGreaterThan(0);
    // A cut deleted from Review since then stops it.
    await w.t.run(async (ctx) => { await ctx.db.delete((await ctx.db.get(id as Id<"posts">))!.media[0]!.versionId!); });
    await expect(drop()).rejects.toThrow(/was deleted from Review/);
  });

  test("Unscheduled says so when there are more than it shows", async () => {
    const w = await world();
    const id = await reel(w), { day } = soon();
    await go(w.heston, id, "approved");
    const more = (n: number) => w.t.run(async (ctx) => {
      const { _id, _creationTime, ...one } = (await ctx.db.get(id as Id<"posts">))!;
      for (let i = 0; i < n; i++) await ctx.db.insert("posts", one);
    });
    await more(98);
    expect(await range(w.heston, day, day)).toMatchObject({ waiting: { length: 99 }, moreWaiting: false });
    await more(2);
    expect(await range(w.heston, day, day)).toMatchObject({ waiting: { length: 100 }, moreWaiting: true });
  });

  test("a posted post is on the day it went up, Central time, and the days asked for are kept to two months", async () => {
    const w = await world();
    const id = await reel(w, w.heston, { when: true });
    await go(w.heston, id, "approved");
    await w.heston.mutation(api.posts.markPosted, { postId: id, places: [{ platform: "instagram" }] });
    await w.t.run(async (ctx) => { await ctx.db.patch(id as Id<"posts">, { postedAt: Date.parse("2026-12-05T05:30:00Z") }); }); // 11:30 PM on the 4th in Central
    expect(ids((await range(w.heston, "2026-12-04", "2026-12-04")).posts)).toEqual([id]);
    expect((await range(w.heston, "2026-12-05", "2026-12-05")).posts).toEqual([]);
    expect((await range(w.heston, soon().day, soon().day)).posts).toEqual([]);
    const far = await w.heston.mutation(api.posts.create, { title: "Far", day: "2027-06-01" });
    expect(ids((await range(w.heston, "2027-04-02", "2027-12-31")).posts)).toEqual([far]);
    expect((await range(w.heston, "2027-03-31", "2027-12-31")).posts).toEqual([]);
    await expect(range(w.heston, "2027-02-01", "2027-01-01")).rejects.toThrow(/Pick the days/);
    await expect(range(w.heston, "x", "2027-01-01")).rejects.toThrow(/Pick the days/);
  });

  test("another business, and a teammate without Marketing, get nothing from the calendar", async () => {
    const w = await world();
    const id = await reel(w), { day, time } = soon();
    await go(w.heston, id, "approved");
    expect(await range(w.boss, day, day)).toMatchObject({ posts: [], waiting: [] });
    await expect(w.boss.mutation(api.posts.schedule, { postId: id, day, time })).rejects.toThrow(/isn't here any more/);
    const crew = await teamUser(w, "crew@x.example", ["production", "shoots"]), mate = await teamUser(w, "mate@x.example", ["marketing"]);
    await expect(range(crew, day, day)).rejects.toThrow(/Not allowed/);
    await expect(crew.mutation(api.posts.schedule, { postId: id, day, time })).rejects.toThrow(/Not allowed/);
    // With Marketing, someone on the team may put an approved post on the schedule, but it stays the owner's approval.
    const { approvedBy, approvedAt } = await get(w.heston, id);
    await mate.mutation(api.posts.schedule, { postId: id, day, time });
    expect(approvedBy).toBeTruthy();
    expect(await get(w.heston, id)).toMatchObject({ status: "scheduled", approvedBy, approvedAt });
    // On its day it's still nobody else's to see, and neither is a posted one.
    const up = await reel(w);
    await go(w.heston, up, "approved");
    await w.heston.mutation(api.posts.markPosted, { postId: up, places: [{ platform: "instagram" }] });
    const now = new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
    expect(ids((await range(w.heston, now, day)).posts).sort()).toEqual([id, up].sort());
    expect(await range(w.boss, now, day)).toMatchObject({ posts: [], waiting: [] });
  });

  test("the calendar names a post's client only to people with Clients, and a post made on an hour can be scheduled as it is", async () => {
    const w = await world();
    const { day, time } = soon();
    const id = await w.heston.mutation(api.posts.create, { title: "From a slot", day, time, clientId: w.harbor });
    expect((await range(w.heston, day, day)).posts).toMatchObject([{ _id: id, time, at: momentFor(day, time), client: { _id: w.harbor } }]);
    await expect(w.heston.mutation(api.posts.create, { title: "x", day, time: "25:00" })).rejects.toThrow(/Pick a time/);
    const [v] = await cut(w, "Slot");
    await w.heston.mutation(api.posts.addMedia, { postId: id, items: [{ from: "review", versionId: v }] });
    await goes(w, id, ["instagram", "reel"]);
    await go(w.heston, id, "approved");
    const mate = await teamUser(w, "mate@x.example", ["marketing"]);
    expect((await range(mate, day, day)).posts).toMatchObject([{ _id: id, client: null }]);
    await go(w.heston, id, "scheduled");
    expect((await get(w.heston, id)).status).toBe("scheduled");
    await w.heston.mutation(api.posts.update, { postId: id, day: null });
    expect((await range(mate, day, day)).waiting).toMatchObject([{ _id: id, client: null, time }]);
  });
});
