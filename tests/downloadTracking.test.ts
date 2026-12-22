// Step 9 (Dec 14, Heston: "I want to add download tracking to videos"; "yes download notifications (toggle switch for
// sharelinks)"; final files too). A row is written each time someone asks for a file to download.
//   T9.1 a guest's downloads through a review link: who, version, quality, which link; counted once per person and
//        file inside five minutes; shown on the video, in the link's activity and as the library's count
//   T9.2 an invited client is named with their email; the owner's own are kept but never counted or announced
//   T9.3 nothing is written when the download is refused (downloads off, a hidden version, a stranger, nobody)
//   T9.4 the owner is told once per sitting, 10 minutes after the last download: the email and the bell; each link has
//        its own switch; the Settings switch stops the email but not the bell
//   T9.5 final files: the project's files and the delivery page (a client, a shared link), and their notice
//   T9.6 another business: its own downloads go to its own owner; this business's are never seen from there
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { world } from "./payHarness";
import { ownerDownloadMail } from "../convex/lib/mails";
import { brandFrom } from "../convex/lib/mail";

const SITE_URL = "https://review.wranglerportal.com";
type Mail = { to: string; subject: string; text: string; tag: string };
let mails: Mail[] = [];

beforeAll(() => {
  process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
  process.env.RESEND_API_KEY = "re_test";
  process.env.SITE_URL = SITE_URL;
  process.env.BUNNY_STILLS_CDN = "wrangler-review-stills.b-cdn.net";
  process.env.DROPBOX_APP_KEY = "test-key";
  process.env.DROPBOX_APP_SECRET = "test-secret";
  delete process.env.BUNNY_STREAM_CDN;
});
beforeEach(() => {
  mails = [];
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url === "https://api.resend.com/emails") { const b = JSON.parse(String(init?.body)); mails.push({ to: b.to[0], subject: b.subject, text: b.text, tag: b.tags?.[0]?.value }); return json({ id: "em_" + mails.length }); }
    if (url === "https://api.dropboxapi.com/oauth2/token") return json({ access_token: "at", expires_in: 14400 });
    if (url.endsWith("/files/get_temporary_link")) return json({ link: "https://dl.dropboxusercontent.com/master.mov" });
    if (/^https:\/\/(dl\.dropboxusercontent\.com|wrangler-review-stills\.b-cdn\.net|vz-)/.test(url)) return new Response("x", { status: 206, headers: { "content-type": "video/mp4" } });
    return new Response("{}", { status: 500 });
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function setup() {
  const w = await world();
  const ids = await w.t.run(async (ctx) => {
    const now = Date.now();
    const owner = (await ctx.db.query("users").collect()).find((u) => u.email === "heston@wranglerproductions.com")!._id;
    const boss = (await ctx.db.query("users").collect()).find((u) => u.email === "boss@other.example")!._id;
    const B = (await ctx.db.query("businesses").collect()).find((b) => b.slug === "other")!._id;
    const video = await ctx.db.insert("videos", { businessId: w.A, projectId: w.p, title: "Brand Film", createdAt: now, updatedAt: now } as never);
    // v1: a master in Dropbox with a 1080p copy; v2: uploaded in the browser (the MP4 copy).
    const v1 = await ctx.db.insert("versions", { businessId: w.A, videoId: video, number: 1, status: "ready", bunnyGuid: "guid-1", fileName: "Brand_v1.mov", fileSize: 21_000_000_000, dropboxPath: "/projects/26127 launch/brand_v1.mov", startTimecode: "01:00:00:00", createdAt: now, frameCount: 100, mp4Heights: [360, 1080] } as never);
    const v2 = await ctx.db.insert("versions", { businessId: w.A, videoId: video, number: 2, status: "ready", bunnyGuid: "guid-2", fileName: "upload.mov", fileSize: 9_000_000_000, startTimecode: "01:00:00:00", createdAt: now + 1, frameCount: 100, mp4Heights: [360, 1080] } as never);
    // Maya can open the project (an invited share on it, downloads off).
    const s = await ctx.db.insert("shares", { businessId: w.A, token: "tok-proj-1", kind: "project", projectId: w.p, access: "comment", who: "invited", allVersions: true, downloads: false, emailNewVersions: false, createdAt: 0, createdBy: owner });
    await ctx.db.insert("shareMembers", { businessId: w.A, shareId: s, email: "maya@harbor.example", addedAt: 0 });
    // The other business has a video and a link of its own.
    const pB = await ctx.db.insert("projects", { businessId: B, name: "Their Spot", createdAt: now } as never);
    const videoB = await ctx.db.insert("videos", { businessId: B, projectId: pB, title: "Their Film", createdAt: now, updatedAt: now } as never);
    const vB = await ctx.db.insert("versions", { businessId: B, videoId: videoB, number: 1, status: "ready", bunnyGuid: "guid-b", fileName: "b.mov", startTimecode: "01:00:00:00", createdAt: now, frameCount: 100, mp4Heights: [1080] } as never);
    const shareB = await ctx.db.insert("shares", { businessId: B, token: "tok-other-biz-1", kind: "video", videoId: videoB, access: "view", who: "link", allVersions: false, downloads: true, emailNewVersions: false, createdAt: 0, createdBy: boss });
    return { video: video as Id<"videos">, v1: v1 as Id<"versions">, v2: v2 as Id<"versions">, B, pB, videoB: videoB as Id<"videos">, vB: vB as Id<"versions">, shareB };
  });
  await w.heston.mutation(internal.dropbox.saveConnection, { accountId: "dbid:x", email: "heston@wranglerproductions.com", refreshToken: "RT", accessToken: "AT", accessExpiresAt: Date.now() + 3_600_000, cursor: "c0" });
  const share = async (more: Record<string, unknown> = {}) => await w.heston.mutation(api.shares.create, { target: { kind: "video", videoId: ids.video }, access: "comment", who: "link", allVersions: true, downloads: true, emailNewVersions: false, ...more } as never) as { shareId: Id<"shares">; token: string };
  const rows = () => w.t.run((ctx) => ctx.db.query("downloads").collect());
  /** As if this long had passed since every download so far. */
  const age = (minutes: number) => w.t.run(async (ctx) => { for (const r of await ctx.db.query("downloads").collect()) await ctx.db.patch(r._id, { at: r.at - minutes * 60_000 }); });
  /** Runs what's booked for right away (invite emails and the like). */
  const flush = async () => { vi.useFakeTimers(); await w.t.finishAllScheduledFunctions(vi.runAllTimers); vi.useRealTimers(); };
  /** Does something, then lets the clock run until everything it booked has happened (the 10-minute notices included). */
  const later = async (f: () => Promise<unknown>) => { vi.useFakeTimers(); try { await f(); await w.t.finishAllScheduledFunctions(vi.runAllTimers); } finally { vi.useRealTimers(); } };
  return { w, ids, share, rows, age, flush, later };
}
const guest = (token: string, name = "Pat", key = "gk-pat") => ({ token, guestKey: key, guestName: name });

test("T9.1 a guest's downloads: who, version, quality, the link; once per person and file; on the video, the link and the library", async () => {
  const { w, ids, share, rows } = await setup();
  const { shareId, token } = await share();
  await w.t.action(api.library.downloadLink, { versionId: ids.v2, share: guest(token) });
  await w.t.action(api.library.downloadLink, { versionId: ids.v1, share: guest(token), quality: "1080p" });
  // The same person asking for the same file again (a second tap, a phone's own download manager) isn't a second download.
  await w.t.action(api.library.downloadLink, { versionId: ids.v1, share: guest(token), quality: "1080p" });
  await w.t.action(api.library.downloadLink, { versionId: ids.v1, share: guest(token), quality: "1080p", attach: true });
  const d = await w.heston.query(api.downloads.forVideo, { videoId: ids.video });
  expect(d).toMatchObject({ downloads: 2, people: 1, last: { who: "Pat (guest)" } });
  expect(d.rows.map((r) => ({ who: r.who, kind: r.kind, what: r.what, version: r.version, quality: r.quality, name: r.name, via: r.via }))).toEqual([
    { who: "Pat (guest)", kind: "guest", what: "cut", version: 1, quality: "1080p", name: "Brand Film_v1_1080p.mp4", via: "Brand Film" },
    { who: "Pat (guest)", kind: "guest", what: "cut", version: 2, quality: "original", name: "Brand Film_v2.mp4", via: "Brand Film" },
  ]);
  // The original of v1 is a different file from its 1080p copy; someone else on the same link is another person.
  await w.t.action(api.library.downloadLink, { versionId: ids.v1, share: guest(token) });
  await w.t.action(api.library.downloadLink, { versionId: ids.v2, share: guest(token, "Lee", "gk-lee") });
  expect(await w.heston.query(api.downloads.forVideo, { videoId: ids.video })).toMatchObject({ downloads: 4, people: 2, last: { who: "Lee (guest)" } });
  // Five minutes on, the same file again is a new download.
  await w.t.run(async (ctx) => { for (const r of await ctx.db.query("downloads").collect()) await ctx.db.patch(r._id, { at: r.at - 6 * 60_000 }); });
  await w.t.action(api.library.downloadLink, { versionId: ids.v2, share: guest(token) });
  expect((await w.heston.query(api.downloads.forVideo, { videoId: ids.video })).downloads).toBe(5);
  // The link's activity says what was downloaded; the library row carries the count.
  const act = (await w.heston.query(api.shares.activity, { shareId })).filter((r) => r.kind === "downloaded");
  expect(act).toHaveLength(5);
  expect(act[act.length - 1]).toMatchObject({ who: "Pat (guest)", videoTitle: "Brand Film", download: { version: 2, quality: "original" } });
  expect((await w.heston.query(api.library.overview, {})).videos.find((x) => x._id === ids.video)!.downloads).toBe(5);
  // Every row belongs to this business, though a guest's call carries no sign-in.
  expect((await rows()).every((r) => r.businessId === w.A && r.shareId === shareId && r.projectId === w.p)).toBe(true);
});

test("T9.2 an invited client is named with their email; the owner's own are kept, never counted, never announced", async () => {
  const { w, ids, rows, flush, later } = await setup();
  const inv = await w.heston.mutation(api.shares.create, { target: { kind: "video", videoId: ids.video }, access: "view", who: "invited", allVersions: true, downloads: true, emailNewVersions: false, emails: ["maya@harbor.example"] });
  await flush(); mails.length = 0; // the invite email
  await later(async () => {
    await w.heston.action(api.library.downloadLink, { versionId: ids.v2 });
    await w.heston.action(api.library.downloadLink, { versionId: ids.v1, quality: "1080p" });
  });
  expect(mails).toHaveLength(0);
  expect((await rows()).map((r) => [r.viewer, r.who, r.notifiedAt !== undefined])).toEqual([["owner", "Heston", true], ["owner", "Heston", true]]);
  expect(await w.heston.query(api.downloads.forVideo, { videoId: ids.video })).toMatchObject({ downloads: 0, people: 0, last: null, rows: [] });
  expect((await w.heston.query(api.library.overview, {})).videos.find((x) => x._id === ids.video)!.downloads).toBe(0);
  // Maya, signed in, through her invited link (view only shows the latest version).
  await w.maya.action(api.library.downloadLink, { versionId: ids.v2, share: { token: inv.token } });
  const d = await w.heston.query(api.downloads.forVideo, { videoId: ids.video });
  expect(d).toMatchObject({ downloads: 1, people: 1 });
  expect(d.rows[0]).toMatchObject({ who: "Maya Brooks · maya@harbor.example", kind: "client", version: 2, quality: "original" });
});

test("T9.3 a refused download writes nothing: downloads off, a hidden version, a stranger, nobody", async () => {
  const { w, ids, share, rows } = await setup();
  const off = await share({ downloads: false });
  const latest = await share({ allVersions: false });
  await expect(w.t.action(api.library.downloadLink, { versionId: ids.v2, share: guest(off.token) })).rejects.toThrow(/Downloads aren't on/);
  await expect(w.t.action(api.library.downloadLink, { versionId: ids.v1, share: guest(latest.token) })).rejects.toThrow(/Downloads aren't on/);
  await expect(w.sam.action(api.library.downloadLink, { versionId: ids.v2 })).rejects.toThrow();
  await expect(w.t.action(api.library.downloadLink, { versionId: ids.v2 })).rejects.toThrow(/Sign in first/);
  await expect(w.boss.action(api.library.downloadLink, { versionId: ids.v2 })).rejects.toThrow();
  await expect(w.t.action(api.library.downloadLink, { versionId: ids.v2, share: guest("not-a-real-token-123") })).rejects.toThrow();
  expect(await rows()).toHaveLength(0);
  // The recorder itself checks again (it never trusts its caller for who may download).
  expect(await w.t.mutation(internal.downloads.record, { versionId: ids.v2, share: guest(off.token), name: "x.mp4" })).toBeNull();
  expect(await w.t.mutation(internal.downloads.record, { versionId: ids.v1, share: guest(latest.token), name: "x.mp4" })).toBeNull();
  await expect(w.t.mutation(internal.downloads.record, { versionId: ids.v2, name: "x.mp4" })).rejects.toThrow(/Sign in first/);
  expect(await w.boss.mutation(internal.downloads.record, { versionId: ids.v2, name: "x.mp4" })).toBeNull(); // another business's owner can't even see it
  await expect(w.sam.mutation(internal.downloads.record, { versionId: ids.v2, name: "x.mp4" })).rejects.toThrow();
  expect(await rows()).toHaveLength(0);
  // The owner's lists are the owner side's only.
  await expect(w.maya.query(api.downloads.forVideo, { videoId: ids.video })).rejects.toThrow();
  await expect(w.t.query(api.downloads.forVideo, { videoId: ids.video })).rejects.toThrow();
  await expect(w.maya.query(api.downloads.forProject, { projectId: w.p })).rejects.toThrow();
  await expect(w.t.query(api.downloads.forProject, { projectId: w.p })).rejects.toThrow();
});

test("T9.4 the owner is told once per sitting: the email, the bell, the link's switch, the Settings switch", async () => {
  const { w, ids, share, rows, age, later } = await setup();
  const { shareId, token } = await share();
  expect((await w.heston.query(api.shares.list, {})).find((s) => s._id === shareId)!.notifyDownloads).toBe(true); // on unless switched off
  await w.t.action(api.library.downloadLink, { versionId: ids.v2, share: guest(token) });
  await w.t.action(api.library.downloadLink, { versionId: ids.v1, share: guest(token), quality: "1080p" });
  // Too soon: the newest is seconds old, so this run waits for a later one.
  expect((await w.t.action(internal.downloads.notify, { shareId })).reason).toBe("still downloading");
  expect(mails).toHaveLength(0);
  await age(11);
  expect(await w.t.action(internal.downloads.notify, { shareId })).toMatchObject({ sent: 1, downloads: 2 });
  expect(mails).toHaveLength(1);
  expect(mails[0]).toMatchObject({ to: "heston@wranglerproductions.com", subject: "Pat (guest) downloaded 2 files: Brand Film", tag: "download" });
  expect(mails[0].text).toContain("Brand Film v2 · Original");
  expect(mails[0].text).toContain("Brand Film v1 · 1080p");
  expect(mails[0].text).toContain(`${SITE_URL}/v/${ids.video}`);
  expect(mails[0].text).toContain("can't see whether the download finished");
  const bell = () => w.t.run(async (ctx) => (await ctx.db.query("bellItems").collect()).map((x) => ({ kind: x.kind, title: x.title, link: x.link, businessId: x.businessId })));
  expect(await bell()).toEqual([{ kind: "notes", title: "Pat (guest) downloaded 2 files: Brand Film", link: `/v/${ids.video}`, businessId: w.A }]);
  expect((await w.t.action(internal.downloads.notify, { shareId })).reason).toBe("nothing new");
  expect((await rows()).every((r) => r.notifiedAt !== undefined)).toBe(true);
  // The real thing: a download books its own notice for 10 minutes on.
  await later(() => w.t.action(api.library.downloadLink, { versionId: ids.v2, share: guest(token, "Lee", "gk-lee") }));
  expect(mails).toHaveLength(2);
  expect(mails[1].subject).toBe("Lee (guest) downloaded Brand Film v2 · Original");
  // The link's own switch, off: downloads are still listed, nobody is told.
  await w.heston.mutation(api.shares.update, { shareId, notifyDownloads: false });
  expect((await w.heston.query(api.shares.list, {})).find((s) => s._id === shareId)!.notifyDownloads).toBe(false);
  await later(() => w.t.action(api.library.downloadLink, { versionId: ids.v1, share: guest(token, "Lee", "gk-lee") }));
  expect(mails).toHaveLength(2);
  expect((await w.heston.query(api.downloads.forVideo, { videoId: ids.video })).downloads).toBe(4);
  // Switched off between the download and its notice: counted as told, nothing sent.
  await w.heston.mutation(api.shares.update, { shareId, notifyDownloads: true });
  await w.t.action(api.library.downloadLink, { versionId: ids.v1, share: guest(token, "Kim", "gk-kim") });
  await w.heston.mutation(api.shares.update, { shareId, notifyDownloads: false });
  await age(11);
  expect(await w.t.action(internal.downloads.notify, { shareId })).toMatchObject({ sent: 0, reason: "switched off on the link", downloads: 1 });
  expect((await w.t.action(internal.downloads.notify, { shareId })).reason).toBe("nothing new");
  // A link made with the switch off never tells.
  const quiet = await share({ notifyDownloads: false });
  await later(() => w.t.action(api.library.downloadLink, { versionId: ids.v2, share: guest(quiet.token) }));
  expect(mails).toHaveLength(2);
  // Settings › Notifications: the email off, the bell still hears (D146).
  expect((await w.heston.query(api.notifications.owner, {})).items.some((r: { key: string }) => r.key === "review_downloads")).toBe(true);
  await w.heston.mutation(api.notifications.setOwner, { key: "review_downloads", on: false });
  await w.heston.mutation(api.shares.update, { shareId, notifyDownloads: true });
  const before = (await bell()).length;
  await w.t.action(api.library.downloadLink, { versionId: ids.v2, share: guest(token, "Ana", "gk-ana") });
  await age(11);
  expect(await w.t.action(internal.downloads.notify, { shareId })).toMatchObject({ sent: 0, reason: "switched off", downloads: 1 });
  expect(mails).toHaveLength(2);
  expect((await bell()).length).toBe(before + 1);
});

test("T9.4b the email reads well", () => {
  const b = brandFrom(null, { ownerEmail: "h@x", logoUrl: null, noPoweredBy: true });
  const one = ownerDownloadMail(b, { lines: [{ who: "Pat (guest)", text: "UTT Promo v4 · 1080p" }], where: "UTT Promo", final: false, link: "https://x/v/1" });
  expect(one.subject).toBe("Pat (guest) downloaded UTT Promo v4 · 1080p");
  const many = ownerDownloadMail(b, { lines: [{ who: "Pat (guest)", text: "Spot v2 · Original" }, { who: "Maya Chen · maya@harbor.example", text: "Spot v1 · 1080p" }], where: "26201 Launch", final: false, link: "https://x/settings/shares" });
  expect(many.subject).toBe("Pat (guest) and 1 more downloaded 2 files: 26201 Launch");
  expect(many.text).toContain("Maya Chen · maya@harbor.example: Spot v1 · 1080p");
  const fin = ownerDownloadMail(b, { lines: [{ who: "Maya Chen · maya@harbor.example", text: "Hero.mp4" }], where: "26201 Launch", final: true, link: "https://x/delivery/1" });
  expect(fin.subject).toBe("Maya Chen · maya@harbor.example downloaded Hero.mp4: 26201 Launch");
  expect(fin.text).toContain("Final files · 26201 Launch");
});

test("T9.5 final files: the project's files and the delivery page, a client and a shared link, and their notice", async () => {
  const { w, ids, rows, age, flush, later } = await setup();
  // The project's own final files (Projects › Delivery): one from Dropbox, one of the project's cuts.
  await w.heston.mutation(api.projects.addDeliveryFile, { projectId: w.p, file: { kind: "dropbox", path: "/Projects/26127 Launch/Hero.mp4", name: "Hero.mp4" } });
  await w.heston.mutation(api.projects.addDeliveryFile, { projectId: w.p, file: { kind: "version", versionId: ids.v2 } });
  const files = await w.t.run((ctx) => ctx.db.query("deliveryFiles").collect());
  const hero = files.find((f) => f.kind === "dropbox")!._id, cut = files.find((f) => f.kind === "version")!._id;
  await expect(w.maya.action(api.projects.deliveryLink, { fileId: hero })).rejects.toThrow(/aren't open yet/); // locked: nothing written
  expect(await rows()).toHaveLength(0);
  await w.heston.mutation(api.projects.setDelivery, { projectId: w.p, unlocked: true });
  await flush(); mails.length = 0;
  await w.maya.action(api.projects.deliveryLink, { fileId: hero });
  await w.maya.action(api.projects.deliveryLink, { fileId: hero }); // again at once: one download
  await w.maya.action(api.projects.deliveryLink, { fileId: cut });
  await w.heston.action(api.projects.deliveryLink, { fileId: hero }); // the owner's own copy: not counted
  await expect(w.sam.action(api.projects.deliveryLink, { fileId: hero })).rejects.toThrow();
  await expect(w.boss.action(api.projects.deliveryLink, { fileId: hero })).rejects.toThrow();
  // Jo is a client of the other business too: her download still lands in this one (and books its notice).
  await w.t.run(async (ctx) => {
    const jo = (await ctx.db.query("users").collect()).find((u) => u.email === "jo@harbor.example")!._id;
    await ctx.db.insert("memberships", { businessId: ids.B, email: "jo@harbor.example", userId: jo, role: "client", createdAt: 0 });
    const s = (await ctx.db.query("shares").collect()).find((x) => x.token === "tok-proj-1")!._id;
    await ctx.db.insert("shareMembers", { businessId: w.A, shareId: s, email: "jo@harbor.example", addedAt: 0 });
  });
  await w.jo.action(api.projects.deliveryLink, { fileId: hero });
  expect((await rows()).filter((r) => r.who === "Jo · jo@harbor.example").map((r) => [r.businessId, r.notifiedAt === undefined])).toEqual([[w.A, true]]);
  await w.t.run(async (ctx) => { for (const r of await ctx.db.query("downloads").collect()) if (r.who.startsWith("Jo ")) await ctx.db.delete(r._id); });
  const p1 = await w.heston.query(api.downloads.forProject, { projectId: w.p });
  expect(p1).toMatchObject({ downloads: 2, people: 1 });
  expect(p1.rows.map((r) => [r.who, r.what, r.name])).toEqual([["Maya Brooks · maya@harbor.example", "final", "BrandFilm_v2.mp4"], ["Maya Brooks · maya@harbor.example", "final", "Hero.mp4"]]);
  // A final file that is one of the cuts also shows on that video.
  const onVideo = await w.heston.query(api.downloads.forVideo, { videoId: ids.video });
  expect(onVideo.rows.map((r) => [r.what, r.version, r.name])).toEqual([["final", 2, "BrandFilm_v2.mp4"]]);
  // The notice, once for the sitting.
  await age(11);
  expect(await w.t.action(internal.downloads.notify, { projectId: w.p, asBusiness: w.A })).toMatchObject({ sent: 1, downloads: 2 });
  expect(mails[0]).toMatchObject({ to: "heston@wranglerproductions.com", subject: "Maya Brooks · maya@harbor.example downloaded 2 files: 26127 Launch" });
  expect(mails[0].text).toContain(`${SITE_URL}/projects/${w.p}`);
  mails.length = 0;

  // The delivery page (Production › Delivery): the page says when Download is pressed.
  const deliveryId = await w.heston.mutation(api.delivery.ensure, { projectId: w.p });
  const g = await w.heston.query(api.delivery.get, { projectId: w.p });
  await w.t.run((ctx) => ctx.db.patch(w.p, { dropboxFolder: "/Projects/26127 Launch" }));
  const album = await w.heston.mutation(api.delivery.addAlbum, { deliveryId, title: "Stills" });
  await w.heston.mutation(api.delivery.addFiles, { itemId: g!.delivery!.items[0]._id, files: [{ kind: "dropbox", path: "/projects/26127 launch/final.mp4", name: "Final.mp4" }] });
  await w.heston.mutation(api.delivery.addFiles, { itemId: album, files: [{ kind: "dropbox", path: "/projects/26127 launch/a.jpg", name: "a.jpg" }] });
  const g2 = await w.heston.query(api.delivery.get, { projectId: w.p });
  const final = g2!.delivery!.items[0].assets[0]._id as Id<"deliveryAssets">, still = g2!.delivery!.items.find((i) => i.kind === "folder")!.assets[0]._id as Id<"deliveryAssets">;
  await expect(w.maya.mutation(api.delivery.downloaded, { assetId: final })).rejects.toThrow(/isn't available/); // not published yet
  await w.heston.mutation(api.delivery.publish, { deliveryId, tell: false });
  const n0 = (await rows()).length;
  await later(async () => {
    await w.maya.mutation(api.delivery.downloaded, { assetId: final });
    await w.jo.mutation(api.delivery.downloaded, { assetId: final }); // a client of two businesses
    await w.heston.mutation(api.delivery.downloaded, { assetId: final }); // the owner's own: kept, not counted
    // A shared link: with downloads on it counts (nobody on it has a name); with downloads off, or outside what it shares, nothing.
    const open = await w.maya.mutation(api.delivery.makeLink, { deliveryId, downloads: true });
    const noDl = await w.maya.mutation(api.delivery.makeLink, { deliveryId, downloads: false });
    const albumOnly = await w.maya.mutation(api.delivery.makeLink, { deliveryId, itemId: album, downloads: true });
    await w.t.mutation(api.delivery.downloaded, { assetId: still, token: open.token });
    expect(await w.t.mutation(api.delivery.downloaded, { assetId: still, token: noDl.token })).toBeNull();
    await expect(w.t.mutation(api.delivery.downloaded, { assetId: final, token: albumOnly.token })).rejects.toThrow(/isn't available/);
    await expect(w.t.mutation(api.delivery.downloaded, { assetId: final })).rejects.toThrow();
    await expect(w.sam.mutation(api.delivery.downloaded, { assetId: final })).rejects.toThrow(/isn't available/);
    await expect(w.boss.mutation(api.delivery.downloaded, { assetId: final })).rejects.toThrow();
  });
  const added = (await rows()).slice(n0);
  expect(added.map((r) => [r.viewer, r.who, r.name, r.businessId === w.A])).toEqual([
    ["client", "Maya Brooks · maya@harbor.example", "Final.mp4", true], ["client", "Jo · jo@harbor.example", "Final.mp4", true], ["owner", "Heston", "Final.mp4", true], ["guest", "Someone with a shared link", "a.jpg", true],
  ]);
  expect((await w.heston.query(api.downloads.forProject, { projectId: w.p })).downloads).toBe(5);
  // Booked by the downloads themselves: one email for the sitting.
  expect(mails.map((m) => [m.to, m.subject])).toEqual([["heston@wranglerproductions.com", "Maya Brooks · maya@harbor.example and 2 more downloaded 3 files: 26127 Launch"]]);
  expect(mails[0].text).toContain(`${SITE_URL}/delivery/${w.p}`);
});

test("T9.6 another business: its downloads are its own (and its owner's notice); this business's are never seen from there", async () => {
  const { w, ids, share, rows, later } = await setup();
  const { shareId, token } = await share();
  await later(async () => {
    await w.t.action(api.library.downloadLink, { versionId: ids.v2, share: guest(token) });
    // A guest on the other business's link: the row is that business's, though nobody is signed in.
    await w.t.action(api.library.downloadLink, { versionId: ids.vB, share: guest("tok-other-biz-1", "Rae", "gk-rae") });
  });
  const all = await rows();
  expect(all.map((r) => [r.who, r.businessId])).toEqual([["Pat (guest)", w.A], ["Rae (guest)", ids.B]]);
  // Each owner sees only their own.
  expect((await w.boss.query(api.downloads.forVideo, { videoId: ids.videoB })).rows.map((r) => r.who)).toEqual(["Rae (guest)"]);
  expect(await w.boss.query(api.downloads.forVideo, { videoId: ids.video })).toEqual({ downloads: 0, people: 0, last: null, rows: [] });
  expect(await w.boss.query(api.downloads.forProject, { projectId: w.p })).toEqual({ downloads: 0, people: 0, rows: [] });
  expect(await w.boss.query(api.shares.activity, { shareId })).toEqual([]);
  expect((await w.heston.query(api.downloads.forVideo, { videoId: ids.videoB })).rows).toEqual([]);
  expect((await w.boss.query(api.library.overview, {})).videos.map((x) => [x.title, x.downloads])).toEqual([["Their Film", 1]]);
  // The other business's owner can't switch this business's link, and can't record against its video.
  await expect(w.boss.mutation(api.shares.update, { shareId, notifyDownloads: false })).rejects.toThrow();
  // Each notice goes to its own business's owner, and to its own bell.
  expect(mails.map((m) => [m.to, m.subject]).sort()).toEqual([
    ["boss@other.example", "Rae (guest) downloaded Their Film v1 · Original"],
    ["heston@wranglerproductions.com", "Pat (guest) downloaded Brand Film v2 · Original"],
  ]);
  const bell = await w.t.run(async (ctx) => (await ctx.db.query("bellItems").collect()).map((x) => [x.businessId, x.title]));
  expect(bell.sort()).toEqual([[w.A, "Pat (guest) downloaded Brand Film v2 · Original"], [ids.B, "Rae (guest) downloaded Their Film v1 · Original"]].sort());
});

// ---------- after the independent review (Dec 14) ----------

const jobs = (w: Awaited<ReturnType<typeof setup>>["w"]) => w.t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((j) => j.name === "downloads:notify" && j.state.kind === "pending").length);
const hour = () => Math.floor(Date.now() / 3_600_000);

test("T9.7 (review M3) a guest changing their browser key can't run up rows or jobs: one job per sitting, a cap per link, a cap per person", async () => {
  const { w, ids, share, rows } = await setup();
  const { shareId, token } = await share();
  for (let i = 0; i < 40; i++) await w.t.action(api.library.downloadLink, { versionId: ids.v2, share: guest(token, "Pat", `gk-${i}`) });
  expect(await rows()).toHaveLength(40);
  expect(await jobs(w)).toBe(1); // not one per download
  // The link's hourly allowance is spent: the file still comes, nothing more is written.
  await w.t.run(async (ctx) => { const r = (await ctx.db.query("rateLimits").collect()).find((x) => x.key === `downloadsGroup:s:${shareId}:${hour()}`)!; await ctx.db.patch(r._id, { count: 600 }); });
  expect((await w.t.action(api.library.downloadLink, { versionId: ids.v2, share: guest(token, "Pat", "gk-new") })).url).toContain("guid-2");
  expect(await rows()).toHaveLength(40);
  // Another link has its own allowance; one person on it has theirs (120 an hour).
  const two = await share();
  await w.t.action(api.library.downloadLink, { versionId: ids.v2, share: guest(two.token, "Lee", "gk-lee") });
  expect(await rows()).toHaveLength(41);
  await w.t.run(async (ctx) => { const r = (await ctx.db.query("rateLimits").collect()).find((x) => x.key === `downloads:${two.shareId}:g:gk-lee:${hour()}`)!; await ctx.db.patch(r._id, { count: 120 }); });
  await w.t.action(api.library.downloadLink, { versionId: ids.v1, share: guest(two.token, "Lee", "gk-lee") });
  expect(await rows()).toHaveLength(41);
  expect(await jobs(w)).toBe(2); // one for each link's sitting
});

test("T9.8 (review M2) words a guest types never decide where the notice opens", async () => {
  const { w, ids, share, later } = await setup();
  const { token } = await share();
  await later(() => w.t.action(api.library.downloadLink, { versionId: ids.v2, share: guest(token, `${SITE_URL}//evil.example/p`, "gk-x") }));
  expect(mails).toHaveLength(1);
  const bell = await w.t.run(async (ctx) => (await ctx.db.query("bellItems").collect()).map((x) => x.link));
  expect(bell).toEqual([`/v/${ids.video}`]);
  // And for every other owner email: a path that starts "//" is never taken as this site's page.
  const { bellLink } = await import("../convex/lib/bell");
  expect(bellLink(`${SITE_URL}//evil.example/p started a download. Open ${SITE_URL}/v/abc`, SITE_URL)).toBe("/v/abc");
  expect(bellLink(`${SITE_URL}//evil.example/p`, SITE_URL)).toBeNull();
});

test("T9.9 (review L3, L5) the team through a link is the owner side; a client is one person on every link; a client of two businesses", async () => {
  const { w, ids, share, rows, flush, later } = await setup();
  const { token } = await share();
  const ed = await w.t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email: "ed@studio.example", name: "Ed", role: "team" });
    await ctx.db.insert("memberships", { businessId: w.A, email: "ed@studio.example", userId: u, role: "team", teamRole: "editor", perms: { review: true, projects: true }, createdAt: 1 } as never);
    return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`;
  });
  // An Editor who isn't on this project opens the client's link and downloads: kept, not counted, nobody told.
  await later(() => w.t.withIdentity({ subject: ed }).action(api.library.downloadLink, { versionId: ids.v2, share: guest(token, "Ed", "gk-ed") }));
  expect((await rows()).map((r) => [r.viewer, r.who, r.counts, r.shareId ?? null, r.notifiedAt !== undefined])).toEqual([["owner", "Ed", false, null, true]]);
  expect(mails).toHaveLength(0);
  expect((await w.heston.query(api.downloads.forVideo, { videoId: ids.video })).downloads).toBe(0);
  // MT3 (T3.6): another business's owner, signed in, uses the link as a guest would: counted as one person, unnamed, in this business only.
  await w.boss.action(api.library.downloadLink, { versionId: ids.v2, share: guest(token, "Boss", "gk-boss") });
  expect((await rows()).filter((r) => r.counts).map((r) => [r.viewer, r.who, r.businessId])).toEqual([["guest", "Someone (guest)", w.A]]);
  await w.t.run(async (ctx) => { for (const r of await ctx.db.query("downloads").collect()) if (r.counts) await ctx.db.delete(r._id); });
  // Maya, a client of the other business too, through two invited links, and a final file that is the same cut: one person.
  await w.t.run(async (ctx) => { const maya = (await ctx.db.query("users").collect()).find((u) => u.email === "maya@harbor.example")!._id; await ctx.db.insert("memberships", { businessId: ids.B, email: "maya@harbor.example", userId: maya, role: "client", createdAt: 0 }); });
  const inv = { access: "view" as const, who: "invited" as const, allVersions: true, downloads: true, emailNewVersions: false, emails: ["maya@harbor.example"] };
  const a = await w.heston.mutation(api.shares.create, { target: { kind: "video", videoId: ids.video }, ...inv });
  const b = await w.heston.mutation(api.shares.create, { target: { kind: "project", projectId: w.p }, ...inv });
  await w.heston.mutation(api.projects.addDeliveryFile, { projectId: w.p, file: { kind: "version", versionId: ids.v2 } });
  await w.heston.mutation(api.projects.setDelivery, { projectId: w.p, unlocked: true });
  await flush(); mails.length = 0;
  await w.maya.action(api.library.downloadLink, { versionId: ids.v2, share: { token: a.token } });
  await w.maya.action(api.library.downloadLink, { versionId: ids.v2, share: { token: b.token } });
  await w.maya.action(api.projects.deliveryLink, { fileId: (await w.t.run((ctx) => ctx.db.query("deliveryFiles").first()))!._id });
  const mine = (await rows()).filter((r) => r.viewer === "client");
  expect(mine.map((r) => [r.what, r.businessId, r.notifiedAt === undefined])).toEqual([["cut", w.A, true], ["final", w.A, true]]); // the same cut through her second link, at once, is the same download
  expect(await w.heston.query(api.downloads.forVideo, { videoId: ids.video })).toMatchObject({ downloads: 2, people: 1 }); // Maya: the cut, and the final file that is that cut
});

test("T9.10 (review) the email can't be sent: tried again, then the bell stands; a link or video deleted before the notice", async () => {
  const { w, ids, share, rows, age } = await setup();
  const { shareId, token } = await share();
  await w.t.action(api.library.downloadLink, { versionId: ids.v2, share: guest(token) });
  await age(11);
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => (String(input).includes("api.resend.com") ? new Response("down", { status: 500 }) : real(input as never, init)));
  expect(await w.t.action(internal.downloads.notify, { shareId })).toMatchObject({ sent: 0, reason: "email failed, trying again" });
  expect((await rows())[0].notifiedAt).toBeUndefined(); // still waiting
  expect(await w.t.action(internal.downloads.notify, { shareId, attempt: 2 })).toMatchObject({ sent: 0, reason: "email failed" });
  expect((await rows())[0].notifiedAt).toBeDefined(); // given up: the bell has it
  expect(await w.t.run(async (ctx) => (await ctx.db.query("bellItems").collect()).length)).toBe(1);
  vi.stubGlobal("fetch", real);
  // Sent on the second try when the mail service is back.
  await w.t.action(api.library.downloadLink, { versionId: ids.v1, share: guest(token) });
  await age(11);
  expect(await w.t.action(internal.downloads.notify, { shareId, attempt: 1 })).toMatchObject({ sent: 1, downloads: 1 });
  // The video deleted before the notice: the file's own name, and the links list to open.
  await w.t.action(api.library.downloadLink, { versionId: ids.v2, share: guest(token, "Lee", "gk-lee") });
  await age(11);
  await w.t.run((ctx) => ctx.db.delete(ids.video));
  mails.length = 0;
  expect(await w.t.action(internal.downloads.notify, { shareId })).toMatchObject({ sent: 1 });
  expect(mails[0].subject).toBe("Lee (guest) downloaded Brand Film_v2.mp4");
  expect(mails[0].text).toContain(`${SITE_URL}/settings/shares`);
  // The link deleted before the notice: nobody is told, nothing is left waiting.
  const gone = await w.heston.mutation(api.shares.create, { target: { kind: "project", projectId: w.p }, access: "view", who: "link", allVersions: true, downloads: true, emailNewVersions: false });
  await w.t.run(async (ctx) => { await ctx.db.insert("downloads", { businessId: w.A, what: "cut", shareId: gone.shareId, projectId: w.p, name: "x.mp4", viewer: "guest", counts: true, who: "Pat (guest)", whoKey: "k", at: Date.now() - 11 * 60_000 }); await ctx.db.delete(gone.shareId); });
  expect(await w.t.action(internal.downloads.notify, { shareId: gone.shareId })).toMatchObject({ sent: 0, reason: "switched off on the link" });
  expect((await rows()).every((r) => r.notifiedAt !== undefined)).toBe(true);
});

test("T9.11 (review L1) the counts hold when the owner's own rows, or the project's cuts, are the newest by far", async () => {
  const { w, ids, share } = await setup();
  const { shareId, token } = await share();
  await w.t.action(api.library.downloadLink, { versionId: ids.v2, share: guest(token) });
  await w.heston.mutation(api.projects.addDeliveryFile, { projectId: w.p, file: { kind: "dropbox", path: "/Projects/26127 Launch/Hero.mp4", name: "Hero.mp4" } });
  await w.heston.mutation(api.projects.setDelivery, { projectId: w.p, unlocked: true });
  await w.maya.action(api.projects.deliveryLink, { fileId: (await w.t.run((ctx) => ctx.db.query("deliveryFiles").first()))!._id });
  await w.t.run(async (ctx) => {
    const base = { businessId: w.A, what: "cut" as const, videoId: ids.video, versionId: ids.v2, version: 2, projectId: w.p, name: "x.mp4" };
    for (let i = 0; i < 520; i++) await ctx.db.insert("downloads", { ...base, viewer: "owner", counts: false, who: "Heston", whoKey: "owner", at: Date.now() + i, notifiedAt: 1 });
    for (let i = 0; i < 510; i++) await ctx.db.insert("downloads", { ...base, shareId, viewer: "guest", counts: true, who: "Bo (guest)", whoKey: `k${i}`, at: Date.now() + 1000 + i, notifiedAt: 1 });
  });
  expect((await w.heston.query(api.library.overview, {})).videos.find((x) => x._id === ids.video)!.downloads).toBe(100); // "99+"
  expect((await w.heston.query(api.downloads.forVideo, { videoId: ids.video })).downloads).toBe(500); // the latest 500, none of them the owner's
  expect(await w.heston.query(api.downloads.forProject, { projectId: w.p })).toMatchObject({ downloads: 1, people: 1 }); // the final file, not buried by the cuts
  expect(await w.t.action(internal.downloads.notify, { projectId: w.p, asBusiness: w.A })).toMatchObject({ reason: "still downloading" }); // its notice is found too
});

test("T9.12 (review) the delivery page's Download: a link switched off, an ended delivery, another delivery's file", async () => {
  const { w, rows } = await setup();
  await w.t.run((ctx) => ctx.db.patch(w.p, { dropboxFolder: "/Projects/26127 Launch" }));
  const deliveryId = await w.heston.mutation(api.delivery.ensure, { projectId: w.p });
  const g = await w.heston.query(api.delivery.get, { projectId: w.p });
  await w.heston.mutation(api.delivery.addFiles, { itemId: g!.delivery!.items[0]._id, files: [{ kind: "dropbox", path: "/projects/26127 launch/final.mp4", name: "Final.mp4" }] });
  await w.heston.mutation(api.delivery.publish, { deliveryId, tell: false });
  const final = (await w.heston.query(api.delivery.get, { projectId: w.p }))!.delivery!.items[0].assets[0]._id as Id<"deliveryAssets">;
  const link = await w.maya.mutation(api.delivery.makeLink, { deliveryId, downloads: true });
  const linkId = (await w.t.run((ctx) => ctx.db.query("deliveryLinks").first()))!._id;
  // Second review N2: the owner looking at the client's link while signed in is the owner side: kept, not counted, nobody told.
  await w.heston.mutation(api.delivery.downloaded, { assetId: final, token: link.token });
  expect((await rows()).map((r) => [r.viewer, r.who, r.counts, r.notifiedAt !== undefined])).toEqual([["owner", "Heston", false, true]]);
  expect(await jobs(w)).toBe(0);
  await w.t.run(async (ctx) => { for (const r of await ctx.db.query("downloads").collect()) await ctx.db.delete(r._id); });
  await w.maya.mutation(api.delivery.setLink, { linkId, on: false });
  await expect(w.t.mutation(api.delivery.downloaded, { assetId: final, token: link.token })).rejects.toThrow(/isn't available/);
  await w.maya.mutation(api.delivery.setLink, { linkId, on: true });
  await expect(w.t.mutation(api.delivery.downloaded, { assetId: final, token: "x".repeat(20) })).rejects.toThrow(/isn't available/);
  // The delivery ended: the client and the link get nothing, and nothing is written.
  await w.t.run((ctx) => ctx.db.patch(deliveryId as Id<"deliveries">, { state: "ended" }));
  await expect(w.t.mutation(api.delivery.downloaded, { assetId: final, token: link.token })).rejects.toThrow(/isn't available/);
  await expect(w.maya.mutation(api.delivery.downloaded, { assetId: final })).rejects.toThrow(/isn't available/);
  expect(await rows()).toHaveLength(0);
});

test("T9.13 (second review N1, N3) a download that lands while the notice is being sent gets its own; a sitting that never pauses is told after an hour", async () => {
  const { w, ids, share, rows, age } = await setup();
  const { shareId, token } = await share();
  await w.t.action(api.library.downloadLink, { versionId: ids.v2, share: guest(token) });
  await age(11);
  const before = await jobs(w);
  // Lee downloads at the very moment Pat's notice is going out.
  const real = globalThis.fetch;
  let once = false;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).includes("api.resend.com") && !once) { once = true; await w.t.action(api.library.downloadLink, { versionId: ids.v2, share: guest(token, "Lee", "gk-lee") }); }
    return real(input as never, init);
  });
  expect(await w.t.action(internal.downloads.notify, { shareId })).toMatchObject({ sent: 1, downloads: 1 });
  expect(mails.map((m) => m.subject)).toEqual(["Pat (guest) downloaded Brand Film v2 · Original"]);
  // Lee's is still waiting, and a notice is booked for it (it booked none itself: Pat's was still in hand).
  expect((await rows()).map((r) => [r.who, r.notifiedAt !== undefined])).toEqual([["Pat (guest)", true], ["Lee (guest)", false]]);
  expect(await jobs(w)).toBe(before + 1);
  await age(11);
  expect(await w.t.action(internal.downloads.notify, { shareId })).toMatchObject({ sent: 1, downloads: 1 });
  expect(mails[1].subject).toBe("Lee (guest) downloaded Brand Film v2 · Original");
  expect(await jobs(w)).toBe(before + 1); // nothing left waiting, nothing more booked
  // A sitting still going (the newest is 3 minutes old) waits; one that began over an hour ago is told anyway.
  await w.t.action(api.library.downloadLink, { versionId: ids.v1, share: guest(token, "Kim", "gk-kim") });
  await age(3);
  expect(await w.t.action(internal.downloads.notify, { shareId })).toMatchObject({ sent: 0, reason: "still downloading" });
  expect(await w.t.action(internal.downloads.notify, { shareId, since: Date.now() - 61 * 60_000 })).toMatchObject({ sent: 1, downloads: 1 });
});

test("T9.14 (Heston, Dec 14) a link's download records are deleted along with the link; nothing else is", async () => {
  const { w, ids, share, rows } = await setup();
  const one = await share(), two = await share();
  await w.t.action(api.library.downloadLink, { versionId: ids.v2, share: guest(one.token) });
  await w.t.action(api.library.downloadLink, { versionId: ids.v1, share: guest(one.token), quality: "1080p" });
  await w.t.action(api.library.downloadLink, { versionId: ids.v2, share: guest(two.token, "Lee", "gk-lee") });
  await w.heston.action(api.library.downloadLink, { versionId: ids.v2 }); // his own: not through any link
  expect(await rows()).toHaveLength(4);
  // Only the owner side may delete a link (and so its records); another business's owner can't.
  await expect(w.boss.mutation(api.shares.remove, { shareId: one.shareId })).rejects.toThrow();
  await expect(w.maya.mutation(api.shares.remove, { shareId: one.shareId })).rejects.toThrow();
  expect(await rows()).toHaveLength(4);
  await w.heston.mutation(api.shares.remove, { shareId: one.shareId });
  expect((await rows()).map((r) => [r.who, r.shareId ?? null])).toEqual([["Lee (guest)", two.shareId], ["Heston", null]]);
  expect(await w.heston.query(api.downloads.forVideo, { videoId: ids.video })).toMatchObject({ downloads: 1, people: 1, last: { who: "Lee (guest)" } });
  expect((await w.heston.query(api.library.overview, {})).videos.find((x) => x._id === ids.video)!.downloads).toBe(1);
  // The deleted link's waiting notice finds nothing to say.
  expect(await w.t.action(internal.downloads.notify, { shareId: one.shareId })).toMatchObject({ sent: 0, reason: "nothing new" });
  expect(mails).toHaveLength(0);
  // Switching a link off, or changing it, deletes nothing.
  await w.heston.mutation(api.shares.setOff, { shareId: two.shareId, off: true });
  await w.heston.mutation(api.shares.update, { shareId: two.shareId, downloads: false });
  expect(await rows()).toHaveLength(2);
  // A link with more records than one step removes: the rest follow, and only ever for a link that is gone.
  expect(await w.t.mutation(internal.downloads.purgeShare, { shareId: two.shareId })).toBeNull();
  expect(await rows()).toHaveLength(2);
  await w.t.run(async (ctx) => { for (let i = 0; i < 1005; i++) await ctx.db.insert("downloads", { businessId: w.A, what: "cut", videoId: ids.video, shareId: two.shareId, projectId: w.p, name: "x.mp4", viewer: "guest", counts: true, who: "Bo (guest)", whoKey: `k${i}`, at: i, notifiedAt: 1 }); });
  vi.useFakeTimers();
  await w.heston.mutation(api.shares.remove, { shareId: two.shareId });
  await w.t.finishAllScheduledFunctions(vi.runAllTimers);
  vi.useRealTimers();
  expect((await rows()).map((r) => r.who)).toEqual(["Heston"]);
});
