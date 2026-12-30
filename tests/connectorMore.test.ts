// C-197: the parts of the site the connector gained (convex/lib/siteMore.ts). What only the team sees is done at once; what
// reaches someone waits for the owner's words; nothing with a contract or pay link leaves, a calendar invite included.
//   CM1 calendar   CM2 messages   CM3 notes and meetings   CM4 lists and boards
//   CM5 marketing   CM6 Budget   CM7 the Gallery, looks and sun views   CM8 projects, Review, Delivery and documents
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { setup } from "./matrix";
import { business, person, type T } from "./helpers/places";

const PAY = "https://app.wranglerportal.com/i/abcdefghijklmnop"; // an invoice's own page (made up)
let t: T, a: Awaited<ReturnType<typeof business>>;
const base = (action: string, args: object) => ({ asBusiness: a.biz, action, args });
const read = (action: string, args: object = {}): Promise<any> => t.query(internal.siteRun.read, base(action, args));
const change = (action: string, args: object = {}): Promise<any> => t.mutation(internal.siteRun.change, base(action, args));
const go = (action: string, args: object = {}, dry = false): Promise<any> => t.mutation(internal.siteRun.act, { ...base(action, args), said: "Yes, do that please", dry });
/** Why it was refused: what it would have sent, what only the owner does, or the site's own words. */
const why = async (x: Promise<unknown>): Promise<any> => { try { await x; } catch (e) { const d = (e as { data?: unknown }).data; return typeof d === "string" ? (() => { try { return JSON.parse(d); } catch { return d; } })() : d ?? (e as Error).message; } return null; };
/** This business's own rows. */
const rows = (table: string): Promise<any[]> => t.run(async (ctx) => (await ctx.db.query(table as never).collect()).filter((x: any) => x.businessId === a.biz));

beforeEach(async () => {
  process.env.GOOGLE_CLIENT_ID = "test"; process.env.GOOGLE_CLIENT_SECRET = "test"; // Google itself is never called here
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
  ({ t } = await setup());
  a = await business(t, "North Films");
  await t.run(async (ctx) => { await ctx.db.insert("calendars", { businessId: a.biz, email: "cal@north.example", refreshToken: "r", calendarId: "main@north", calendarName: "Main", inviteVendors: true, inviteClient: true, connectedAt: 1, list: [{ id: "main@north", name: "Main", color: 1, on: true, writable: true, primary: true }] } as never); });
});
afterEach(() => { vi.unstubAllGlobals(); delete process.env.GOOGLE_CLIENT_ID; delete process.env.GOOGLE_CLIENT_SECRET; });

describe("C-197 the calendar", () => {
  const event = { title: "Scout", date: "2030-03-01", endDate: "2030-03-01", start: "09:00", end: "10:00", guests: [] as string[] };
  test("CM1.1 an event of the owner's own is added, moved and edited at once; one with guests waits for their words", async () => {
    const id = await change("calendarSync.create", event);
    await change("calendarSync.move", { eventId: id, date: "2030-03-02", endDate: "2030-03-02", start: "09:00", end: "10:00", notify: true });
    expect((await rows("calendarEvents"))[0]).toMatchObject({ title: "Scout", date: "2030-03-02", businessId: a.biz });
    const guests = ["maya@harbor.example"];
    expect(await why(change("calendarSync.create", { ...event, guests }))).toEqual({ blocked: true, outbound: [{ what: "Calendar invite or update from Google", to: guests }] });
    expect(await why(change("calendarSync.update", { eventId: id, ...event, guests, notify: false }))).toMatch(/has guests/);
    expect(await why(go("calendarSync.create", { ...event, guests }, true))).toMatchObject({ tried: true, outbound: [{ to: guests }] });
    expect(await rows("calendarEvents")).toHaveLength(1);
    expect((await go("calendarSync.create", { ...event, guests })).outbound).toEqual([{ what: "Calendar invite or update from Google", to: guests }]);
    const invited = (await rows("calendarEvents")).find((e) => e.guests.length)!;
    expect(await why(change("calendarSync.move", { eventId: invited._id, date: "2030-03-05", endDate: "2030-03-05", notify: false }))).toMatch(/has guests/);
  });

  test("CM1.2 an invite with a contract or pay link in it never goes, whoever asked, even one already on the calendar", async () => {
    const guests = ["maya@harbor.example"];
    for (const bad of [{ description: `Pay here: ${PAY}` }, { location: PAY }, { title: `Sign: https://sign.wranglerportal.com/abcdefghijklmnop` }])
      expect(await why(go("calendarSync.create", { ...event, guests, ...bad })), JSON.stringify(bad)).toMatchObject({ ownerOnly: true });
    // Alone on the owner's calendar it's fine; inviting someone to it isn't, nor is a message about its move.
    const id = await change("calendarSync.create", { ...event, description: PAY });
    expect(await why(go("calendarSync.update", { eventId: id, ...event, guests, notify: true }))).toMatchObject({ ownerOnly: true });
    await t.run(async (ctx) => { await ctx.db.patch(id as Id<"calendarEvents">, { guests: [{ email: guests[0]! }] }); });
    expect(await why(go("calendarSync.move", { eventId: id, date: "2030-03-05", endDate: "2030-03-05", start: "09:00", end: "10:00", notify: true }))).toMatchObject({ ownerOnly: true });
  });

  test("CM1.3 a shoot moved with an invite is read for pay links too", async () => {
    const shoot = (more: object) => t.run(async (ctx) => {
      const vendorId = await ctx.db.insert("vendors", { businessId: a.biz, name: "Sam", email: "sam@crew.example", roles: [], rates: [], createdAt: 0, updatedAt: 0 } as never);
      return await ctx.db.insert("shoots", { businessId: a.biz, projectId: a.project, date: "2030-03-01", call: "08:00", wrap: "17:00", location: "Barn", prepare: [], crew: [{ name: "Sam", role: "Shooter", vendorId }], status: "scheduled", calendar: true, history: [], createdAt: 0, updatedAt: 0, ...more } as never);
    });
    const to = { date: "2030-03-02", call: "09:00", notify: true };
    const ok = await shoot({});
    expect((await go("calendarSync.moveShoot", { shootId: ok, ...to })).outbound).toEqual(expect.arrayContaining([{ what: "Calendar invite from Google", to: ["sam@crew.example"] }]));
    const bad = await shoot({ parking: `Deposit: ${PAY}` });
    expect(await why(go("calendarSync.moveShoot", { shootId: bad, ...to }))).toMatchObject({ ownerOnly: true });
  });

  test("CM1.4 connecting an account stays the owner's; taking an added one off is a delete", async () => {
    expect(await why(go("calendarAccounts.addApple", { appleId: "x", appPassword: "y" }))).toMatchObject({ ownerOnly: true });
    expect(JSON.stringify(await read("calendarAccounts.list"))).not.toContain('"r"');
  });
});

describe("C-197 messages", () => {
  test("CM2.1 a channel is opened and set up at once; a post, a reaction and adding people wait for the owner's words", async () => {
    const pat = (await person(t, "pat@north.example", [[a.biz, "team"]])).ids[0]!;
    const team = await change("channels.createTeam", { name: "Editors", people: [] });
    expect(await why(change("channels.createTeam", { name: "Other", people: [pat] }))).toMatch(/see the channel at once/);
    expect(await why(change("channels.post", { channelId: team, text: "Hi" }))).toMatch(/site_do/);
    await go("channels.addPeople", { channelId: team, people: [pat] });
    const out = await go("channels.post", { channelId: team, text: "Cut is up" });
    expect(out.outbound.map((o: any) => o.what)).toContain("Message in a channel");
    expect((await read("channels.get", { channelId: team })).messages.map((m: any) => m.text)).toEqual(["Cut is up"]);
    await change("channelTools.describe", { channelId: team, about: "Cuts" });
    const direct = await change("channels.openDirect", { person: pat });
    expect((await rows("channels")).find((x) => x._id === direct)).toMatchObject({ kind: "direct", businessId: a.biz });
    await go("channelTools.react", { channelId: team, seq: 1, emoji: "👍", on: true });
    // Activity says what Claude did and on whose word, never the message itself.
    const lines = (await rows("auditLog")).map((x) => `${x.who}: ${x.text}`);
    expect(lines.some((l) => l.startsWith("Claude: Post a message"))).toBe(true); expect(lines.join()).not.toContain("Cut is up");
  });

  test("CM2.2 no message, pin or description a client reads carries a contract or pay link", async () => {
    await person(t, "client@north.example", [[a.biz, "client"]]);
    const ch = await change("channels.openProject", { projectId: a.project });
    for (const args of [{ text: `Here: ${PAY}` }, { text: "Here", link: { label: "Invoice", path: "/i/abcdefghijklmnop" } }, { text: "Here", link: { label: "Invoice", path: "/payments/abc" } }])
      expect(await why(go("channels.post", { channelId: ch, ...args })), JSON.stringify(args)).toMatchObject({ ownerOnly: true });
    const pdf = await t.run(async (ctx) => { const id = await ctx.storage.store(new Blob(["%PDF-"], { type: "application/pdf" })); await ctx.db.patch(id as never, { contentType: "application/pdf" } as never); return id; });
    expect(await why(go("channels.post", { channelId: ch, text: "The file", files: [{ storageId: pdf, name: "a.pdf" }] }))).toMatchObject({ ownerOnly: true });
    expect(await why(change("channelTools.describe", { channelId: ch, about: "Hello" }))).toMatch(/see this at once/);
    expect(await why(go("channelTools.describe", { channelId: ch, about: PAY }))).toMatchObject({ ownerOnly: true });
    expect(await why(go("channelTools.pin", { channelId: ch, link: { url: PAY } }))).toMatchObject({ ownerOnly: true });
    expect(await rows("channelMessages")).toEqual([]); expect(await rows("channelPins")).toEqual([]);
    await go("channels.post", { channelId: ch, text: "The cut is ready" });
    expect(await rows("channelMessages")).toHaveLength(1);
  });
});

describe("C-197 notes and meetings", () => {
  test("CM3.1 a note is written, read and changed as Markdown, and stays the editor's own page underneath", async () => {
    const id = await change("workNotes.create", { title: "Plan", body: "# Day 1\n\n- [ ] Rent **two** domes\n- [x] Book van" });
    const n = await read("workNotes.get", { noteId: id });
    expect(n).toMatchObject({ title: "Plan", private: true, rev: 1, body: "# Day 1\n\n- [ ] Rent **two** domes\n- [x] Book van" });
    expect(JSON.parse((await rows("workNoteBodies"))[0].body).content.map((x: any) => x.type)).toEqual(["heading", "taskList"]);
    const task = await change("workNotes.makeTask", { noteId: id, text: "Rent two domes" });
    expect(await change("workNotes.save", { noteId: id, rev: 1, title: "Plan", body: n.body.replace("domes", `domes {task:${task}}`) })).toEqual({ rev: 2, conflict: false });
    expect((await read("workNotes.get", { noteId: id })).body).toContain(`{task:${task}}`);
    expect(await change("workNotes.save", { noteId: id, rev: 1, title: "Old", body: "old" })).toEqual({ rev: 2, conflict: true });
    expect(await why(change("workNotes.remove", { noteId: id }))).toMatch(/site_do/);
    await go("workNotes.remove", { noteId: id });
    expect(await rows("workNotes")).toEqual([]);
  });

  test("CM3.2 a meeting is made with its notes and event; inviting its people waits for the owner's words", async () => {
    const m = { title: "Kickoff", date: "2030-03-01", start: "10:00", end: "11:00", people: [{ name: "Maya", email: "maya@harbor.example" }], body: "Agenda:\n\n1. Dates" };
    const id = await change("meetings.create", { ...m, calendar: { invite: false } });
    expect(await read("meetings.get", { meetingId: id })).toMatchObject({ title: "Kickoff", body: "Agenda:\n\n1. Dates", rev: 1 });
    expect(await why(change("meetings.create", { ...m, calendar: { invite: true } }))).toMatchObject({ blocked: true, outbound: [{ to: ["maya@harbor.example"] }] });
    expect((await go("meetings.create", { ...m, calendar: { invite: true } })).outbound).toHaveLength(1);
    expect(await rows("meetings")).toHaveLength(2);
  });
});

describe("C-197 lists and boards", () => {
  test("CM4.1 lists, items, comments and board cells are changed at once; deleting waits for the owner's words", async () => {
    const list = await change("lists.create", { name: "Kit" }), id = list?.listId ?? list?._id ?? list;
    await change("lists.addItem", { listId: id, text: "Batteries" });
    expect(JSON.stringify(await read("lists.get", { listId: id }))).toContain("Batteries");
    expect(await why(change("lists.remove", { listId: id }))).toMatch(/site_do/);
    await go("lists.remove", { listId: id });
    await change("boards.addItem", { projectId: a.project, name: "Edit" });
    const task = (await rows("tasks")).find((x) => x.title === "Edit")!;
    await change("work.comment", { taskId: task._id, text: "On it" });
    const board = await read("boards.get", { projectId: a.project });
    const status = board.columns.find((c: any) => c.kind === "status");
    await change("boards.setCell", { taskId: task._id, columnId: status.id, value: status.labels[0].id });
    await t.run(async (ctx) => { await ctx.db.patch(task._id, { audience: "client" }); });
    expect(await why(change("boards.setCell", { taskId: task._id, columnId: status.id, value: null }))).toMatch(/portal/);
  });
});

describe("C-197 marketing", () => {
  const blast = async (body: string) => {
    const id = await change("mktThreads.create", { subject: "Spring news", preview: "What we made", body });
    return id as string;
  };
  beforeEach(() => { vi.stubEnv("BLAST_RESEND_API_KEY", "re_blast"); vi.stubEnv("BLAST_FROM_DOMAIN", "news.example.com"); vi.stubEnv("BLAST_WEBHOOK_SECRET", "whsec_x"); vi.stubEnv("RESEND_API_KEY", "re_main"); vi.stubEnv("CONVEX_SITE_URL", "https://site.example"); });
  afterEach(() => { vi.unstubAllEnvs(); });

  test("CM5.1 an email blast is written at once, goes only on the owner's words, and never with a pay link in it", async () => {
    await t.run(async (ctx) => { await ctx.db.patch(a.biz, { address: "1 Main St, Tulsa OK" } as never); });
    const people = { people: [{ email: "maya@harbor.example", name: "Maya" }, { email: "lee@harbor.example", name: "Lee" }], how: "Asked at the open house", sure: true };
    expect(await why(change("mktPeople.add", people))).toMatch(/site_do/);
    await go("mktPeople.add", people);
    const good = await blast("Hi, **come see** what we made."), x = await read("mktThreads.get", { blastId: good });
    expect(JSON.stringify(x)).toContain("**come see**");
    const args = { blastId: good, rev: 1, count: 2 };
    expect(await why(change("mktThreads.send", args))).toMatch(/site_do/);
    expect(await why(go("mktThreads.send", args, true))).toMatchObject({ tried: true, more: expect.arrayContaining([{ label: "Goes to", value: "2 people" }]) });
    expect(await rows("mktBlastSends")).toEqual([]);
    const bad = await blast(`Pay your deposit: ${PAY}`);
    expect(await why(go("mktThreads.send", { ...args, blastId: bad }))).toMatchObject({ ownerOnly: true });
    expect(await rows("mktBlastSends")).toEqual([]);
    await go("mktThreads.send", args);
    expect((await rows("mktBlastSends")).map((s) => s.email).sort()).toEqual(["lee@harbor.example", "maya@harbor.example"]);
    expect(await why(change("mktThreads.remove", { blastId: bad }))).toMatch(/site_do/);
  });

  test("CM5.2 a packet is built at once; its link and changes under an open link wait for the owner's words; no pay link in one", async () => {
    const id = await change("mktPackets.create", { name: "Brand pack" }), link = (url: string) => ({ packetId: id, kind: "link", title: "See it", url });
    await change("mktPackets.putItem", link("https://harbor.example"));
    expect(await why(change("mktPackets.share", { packetId: id, on: true }))).toMatch(/Whoever has the link/);
    const { result } = await go("mktPackets.share", { packetId: id, on: true });
    expect(result.url).toMatch(/\/pk\/[\w-]{16,}$/);
    expect((await read("mktPackets.get", { packetId: id })).url).toBe(result.url);
    expect(await why(change("mktPackets.putItem", link("https://harbor.example/2")))).toMatch(/link is on/);
    expect(await why(go("mktPackets.putItem", link(PAY)))).toMatchObject({ ownerOnly: true });
    await change("mktPackets.share", { packetId: id, on: false });
    // One already in it, or inside something it points at: the link isn't turned on.
    expect(await why(change("mktPackets.putItem", link(PAY)))).toMatchObject({ ownerOnly: true }); // the owner's own doing, then:
    await t.run(async (ctx) => { const p = (await ctx.db.get(id as Id<"mktPackets">))!; await ctx.db.patch(p._id, { items: [...p.items, { id: "pay", kind: "link", title: "See it", url: PAY }] }); });
    expect(await why(go("mktPackets.share", { packetId: id, on: true }))).toMatchObject({ ownerOnly: true });
  });

  test("CM5.3 an article is Markdown and its pages stay the editor's; a packet holding one with a pay link isn't shared", async () => {
    const id = await change("mktJournal.create", { title: "Dawn shoot", body: "## Early\n\nWe left at four." });
    expect((await read("mktJournal.get", { articleId: id })).body).toContain("## Early");
    const packet = await change("mktPackets.create", { name: "Press" });
    expect(await why(change("mktJournal.update", { articleId: id, publishedUrl: PAY }))).toMatchObject({ ownerOnly: true });
    await t.run(async (ctx) => { for (const b of await ctx.db.query("mktArticleBodies").collect()) if (b.articleId === id) await ctx.db.patch(b._id, { body: `We left at four. ${PAY}` } as never); await ctx.db.patch(id as Id<"mktArticles">, { status: "published", publishedUrl: "https://north.example/dawn" } as never); await ctx.db.patch(packet as Id<"mktPackets">, { items: [{ id: "i1", kind: "article", ref: id, title: "Dawn shoot" }] } as never); });
    expect(await why(go("mktPackets.share", { packetId: packet, on: true }))).toMatchObject({ ownerOnly: true });
  });

  test("CM5.4 a post is drafted at once; approving, scheduling and changing one on the schedule wait for the owner's words", async () => {
    const id = await change("posts.create", { title: "Reel", day: "2030-03-01", time: "09:00" });
    await change("posts.update", { postId: id, title: "Barn reel" });
    for (const status of ["approved", "scheduled"]) expect(await why(change("posts.setStatus", { postId: id, status }))).toMatch(/site_do/);
    expect(await why(change("posts.schedule", { postId: id, day: "2030-03-01", time: "09:00" }))).toMatch(/site_do/);
    await t.run(async (ctx) => { await ctx.db.patch(id as Id<"posts">, { status: "scheduled" }); });
    expect(await why(change("posts.update", { postId: id, title: "X" }))).toMatch(/on the schedule/);
    await go("posts.update", { postId: id, title: "Barn reel 2" });
    expect(await why(go("social.disconnect", { platform: "instagram" }))).toMatchObject({ ownerOnly: true });
  });
});

describe("C-197 Budget", () => {
  test("CM6.1 lines are added and sorted at once; bank digits, connections and the accountant's file stay the owner's", async () => {
    const acct = await change("budget.saveAccount", { name: "Checking", kind: "checking" });
    expect(await why(change("budget.saveAccount", { name: "Card", kind: "card", last4: "4242" }))).toMatch(/bank details/);
    await t.run(async (ctx) => { await ctx.db.patch(acct as Id<"moneyAccounts">, { last4: "1234" }); });
    await change("budget.saveAccount", { id: acct, name: "Main checking", kind: "checking" });
    expect((await rows("moneyAccounts"))[0]).toMatchObject({ name: "Main checking", last4: "1234" });
    await change("budget.save", { day: "2026-12-01", cents: -4200, payee: "Lens rental", accountId: acct });
    const seen = JSON.stringify(await read("budget.transactions", { from: "2026-12-01", to: "2026-12-31", tz: "America/Chicago" }));
    expect(seen).toContain("Lens rental");
    const line = (await rows("moneyEntries"))[0]!;
    expect(await why(change("budget.remove", { id: line._id }))).toMatch(/site_do/);
    for (const [k, x] of [["budgetBank.disconnect", {}], ["budgetTax.forAccountant", { year: 2026 }]] as const) expect(await why(go(k, x)), k).toMatchObject({ ownerOnly: true });
    expect(await why(read("budgetTax.forAccountant", { year: 2026 }))).toMatchObject({ ownerOnly: true });
  });
});

describe("C-197 the Gallery, looks and sun views", () => {
  const view = { name: "Barn at six", lat: 36.15, lng: -95.99, up: 0, date: "2030-03-01", minute: 1080, middle: { lat: 36.15, lng: -95.99 }, camera: { x: 0, y: 0, dist: 300, az: 200, tilt: 45 }, layers: { look: "outdoor", detailed: true, trees: true, seasons: false, path: true, beam: false, hold: true } };
  test("CM7.1 folders and recipes at once, deletes on the owner's words, and a shoot's sun view is told to be its crew's too", async () => {
    await change("pictures.addFolder", { name: "Scouts" });
    expect(JSON.stringify(await read("pictures.folders"))).toContain("Scouts");
    const f = (await rows("pictureFolders"))[0]!;
    expect(await why(change("pictures.removeFolder", { folderId: f._id }))).toMatch(/site_do/);
    const { id } = await change("sunPlanner.saveView", view);
    const shootId = await t.run(async (ctx) => await ctx.db.insert("shoots", { businessId: a.biz, projectId: a.project, date: "2030-03-01", call: "08:00", wrap: "17:00", location: "Barn", prepare: [], crew: [], status: "scheduled", calendar: false, history: [], createdAt: 0, updatedAt: 0 } as never));
    expect(await why(change("sunPlanner.saveView", { ...view, shootId }))).toMatch(/crew booked/);
    await go("sunPlanner.saveView", { ...view, id, shootId });
    expect(await rows("sunViews")).toHaveLength(1);
    expect(await why(change("sunPlanner.renameView", { id, name: "Six" }))).toMatch(/crew booked/);
  });
});

describe("C-197 the last gaps", () => {
  /** The connector itself, for what runs in steps (a site function that is a Convex action). */
  const tool = async (name: string, args: object): Promise<{ error: boolean; text: string; data: any }> => {
    const { key } = await t.withIdentity({ subject: a.bossSub }).action(api.portalKeys.createKey, {}) as { key: string };
    const r = await t.fetch("/portal-mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    const j = await r.json() as { result: { isError?: boolean; content: { text: string }[]; structuredContent: unknown } };
    return { error: j.result.isError === true, text: j.result.content[0]!.text, data: j.result.structuredContent };
  };
  const note = (text: string) => t.run(async (ctx) => {
    const videoId = await ctx.db.insert("videos", { businessId: a.biz, projectId: a.project, title: "Teaser", createdAt: 0, updatedAt: 0 } as never);
    const versionId = await ctx.db.insert("versions", { businessId: a.biz, videoId, number: 1, status: "ready", bunnyGuid: "g", fileName: "teaser.mp4", startTimecode: "01:00:00:00", createdAt: 0 } as never);
    const noteId = await ctx.db.insert("notes", { businessId: a.biz, videoId, versionId, kind: "general", text, status: "open", authorName: "Boss", authorKind: "owner", visibility: "private", createdAt: 0, updatedAt: 0 } as never);
    const replyId = await ctx.db.insert("replies", { businessId: a.biz, noteId, text, authorName: "Claude", hidden: true, createdAt: 0 } as never);
    return { noteId, replyId };
  });

  test("CM8.1 a project is kept up at once; a note or reply is shown to the client on the owner's words, never with a pay link in it", async () => {
    await change("projects.setDone", { projectId: a.project, done: true });
    await change("projects.setNotes", { projectId: a.project, blocks: [{ id: "b1", type: "text", text: "Gate code 4411" }] });
    await change("clients.setAbout", { clientId: a.client, blocks: [{ id: "b1", type: "text", text: "Likes mornings" }] });
    const ok = await note("Tighten the open"), bad = await note(`Pay first: ${PAY}`);
    expect(await why(change("notes.setVisibility", { noteId: ok.noteId, visibility: "shared" }))).toMatch(/sees the note/);
    await go("notes.setVisibility", { noteId: ok.noteId, visibility: "shared" });
    expect(await why(go("notes.setVisibility", { noteId: bad.noteId, visibility: "shared" }))).toMatchObject({ ownerOnly: true });
    expect(await why(go("notes.setReplyHidden", { replyId: bad.replyId, hidden: false }))).toMatchObject({ ownerOnly: true });
    expect(await why(change("notes.editText", { noteId: ok.noteId, text: "Tighten it more" }))).toMatch(/client can see this note/);
    expect(await why(go("notes.editText", { noteId: ok.noteId, text: PAY }))).toMatchObject({ ownerOnly: true });
    expect(await why(change("notes.editText", { noteId: ok.noteId, text: "x", share: { token: "abc" } }))).toMatch(/share/);
  });

  test("CM8.2 a draft Inbox note is saved at once with a pay link in it, and can't be sent; a delivery link opens up only on the owner's words", async () => {
    const id = await change("inbox.saveNote", { clientId: a.client, title: "Invoice", text: `Here it is: ${PAY}` });
    expect((await rows("inboxNotes"))[0]).toMatchObject({ status: "draft" });
    expect(await why(go("inbox.sendNote", { noteId: id }))).toMatchObject({ ownerOnly: true });
    const link = await t.run(async (ctx) => {
      const deliveryId = await ctx.db.insert("deliveries", { businessId: a.biz, projectId: a.project, state: "published", changed: false, createdAt: 0, updatedAt: 0 } as never);
      return await ctx.db.insert("deliveryLinks", { businessId: a.biz, deliveryId, token: "k".repeat(24), downloads: false, on: true, by: "business", createdAt: 0 } as never);
    });
    expect(await why(change("deliveryLinks.update", { linkId: link, downloads: true }))).toMatch(/people can download/);
    await go("deliveryLinks.update", { linkId: link, downloads: true });
    await change("deliveryLinks.update", { linkId: link, on: false });
    expect((await rows("deliveryLinks"))[0]).toMatchObject({ on: false, downloads: true });
    expect(await why(change("deliveryLinks.remove", { linkId: link }))).toMatch(/site_do/);
  });

  test("CM8.3 what runs in steps works with the business's own key, and what's only the owner's is told with its page", async () => {
    const no = await tool("site_change", { action: "crm.makeContract", args: { estimateId: await t.run(async (ctx) => await ctx.db.insert("estimates", { businessId: a.biz, title: "Launch film", scope: "", clientId: a.client, projectId: a.project, input: {}, rates: {}, result: { lines: [{ name: "Shoot", unit: "day", qty: 1, clientCents: 100_000 }] }, createdAt: 0, updatedAt: 0 } as never)) } });
    expect(no.text).toMatch(/There's no template named/); // it ran as far as the business's own templates
    await t.run(async (ctx) => { await ctx.db.insert("wsTemplates", { businessId: a.biz, name: "Service Agreement", blocks: [], fields: { client: {}, line_items: [] }, style: {}, createdAt: 0, updatedAt: 0 } as never); });
    for (const [action, args, page] of [["sign.send", {}, "/sign"], ["products.save", { name: "Day", amountCents: 1 }, "/payments/products"], ["yourData.requestExport", {}, "/settings/your-data"]] as const) {
      const r = await tool("site_do", { action, args, owner_ok: "yes do it" });
      expect(r.error, action).toBe(true);
      expect(r.text, action).toContain(page);
    }
  });

  test("CM8.4 a contract's record says it was Claude who put it away or started a new version", async () => {
    const documentId = await t.run(async (ctx) => await ctx.db.insert("wsDocuments", { businessId: a.biz, number: 7, title: "Agreement", status: "voided", currentVersion: 1, createdAt: 0, updatedAt: 0 } as never));
    await change("sign.setHidden", { documentId, hidden: true });
    expect((await t.run((ctx) => ctx.db.query("wsEvents").collect())).filter((e) => e.documentId === documentId).map((e) => [e.kind, e.actor])).toEqual([["hidden_from_list", "claude"]]);
    expect(await why(change("sign.remove", { documentId }))).toMatch(/site_do/);
  });
});
