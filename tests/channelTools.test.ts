// Channels, the round of Dec 23 (C-181 to C-183, C-192). North Films and South Films, as in channels.test.ts.
//   CT1  a description and pins: who may change them, and who sees which
//   CT2  pins never show a message, a file or an address from before someone joined; nor after a move to another client
//   CT3  reactions: anyone who can read the message, once each; no alert, nothing unread, nothing moves
//   CT4  a reaction, a pin or a search never reaches a message from before someone joined
//   CT5  search finds only what the searcher can read, in one channel and across them
//   CT6  Activity: who named me, and who reacted to me
//   CT7  small pictures on files: taken only when they're right, and never someone else's file
//   CT8  link previews: asked for once, kept on the message, its picture the business's own
//   CT9  the export leaves a direct message's pins out; one business never reaches the other's
//   CT10 an archived channel is read and not changed; crew for two businesses; a deleted account's reactions
import { beforeEach, describe, expect, test, vi, afterEach } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { SUGGESTED, type TeamRole } from "../convex/lib/perms";
import { partOf } from "../convex/fileTickets";
import { setup } from "./matrix";
import { business, person, type Biz, type T } from "./helpers/places";

type Someone = { as: ReturnType<T["withIdentity"]>; id: Id<"memberships">; user: Id<"users">; email: string };
type Ch = Id<"channels">;
let t: T, north: Awaited<ReturnType<typeof business>>, south: Awaited<ReturnType<typeof business>>;
let boss: Someone, producer: Someone, editor: Someone, client: Someone, client2: Someone, crew: Someone, southBoss: Someone;
const GONE = /isn't here any more/, NO = /Not allowed/;

async function join(biz: Biz, email: string, role: "team" | "client" | "vendor", teamRole?: TeamRole): Promise<Someone> {
  const p = await person(t, email, [[biz, role]]);
  await t.run(async (ctx) => { await ctx.db.patch(p.user, { name: email.split("@")[0] }); if (teamRole) await ctx.db.patch(p.ids[0], { teamRole, perms: SUGGESTED[teamRole] }); });
  return { as: t.withIdentity({ subject: p.subs[0] }), id: p.ids[0], user: p.user, email };
}
async function theBoss(b: Awaited<ReturnType<typeof business>>): Promise<Someone> {
  const m = await t.run(async (ctx) => (await ctx.db.query("memberships").collect()).find((x) => x.businessId === b.biz && x.role === "owner")!);
  return { as: t.withIdentity({ subject: b.bossSub }), id: m._id, user: m.userId!, email: m.email };
}
const say = (p: Someone, channelId: Ch, text: string, more: object = {}) => p.as.mutation(api.channels.post, { channelId, text, ...more });
const open = (p: Someone, projectId: Id<"projects">) => p.as.mutation(api.channels.openProject, { projectId });
const top = (p: Someone, channelId: string) => p.as.query(api.channelTools.top, { channelId });
const pin = (p: Someone, channelId: Ch, what: object) => p.as.mutation(api.channelTools.pin, { channelId, ...what });
const react = (p: Someone, channelId: Ch, seq: number, emoji: string, on = true) => p.as.mutation(api.channelTools.react, { channelId, seq, emoji, on });
const find = async (p: Someone, text: string, channelId?: string) => (await p.as.query(api.channelTools.search, { text, ...(channelId ? { channelId } : {}) })).found.map((f) => f.text);
const see = async (p: Someone, channelId: string) => (await p.as.query(api.channels.get, { channelId }))!;
const store = (type: string, body: BlobPart = "x") => t.run(async (ctx) => {
  const id = await ctx.storage.store(new Blob([body], { type }));
  await ctx.db.patch(id as never, { contentType: type } as never); // the test storage doesn't keep a file's kind; Convex does
  return id;
});
/** Vic is booked on North's project and added to its channel. */
async function addCrew(c: Ch) {
  await t.run(async (ctx) => {
    const v = (await ctx.db.query("vendors").collect()).find((x) => x.businessId === north.biz && x.email === crew.email)!;
  await ctx.db.insert("vendorBookings", { businessId: north.biz, vendorId: v._id, projectId: north.project, role: "Shooter", start: "2030-01-01", end: "2030-01-02", rate: { cents: 1, unit: "day" }, status: "accepted", offeredAt: 0, createdAt: 0, updatedAt: 0 });
  });
  await boss.as.mutation(api.channels.addPeople, { channelId: c, people: [crew.id] });
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
beforeEach(async () => {
  t = (await setup()).t;
  north = await business(t, "North Films"); south = await business(t, "South Films");
  boss = await theBoss(north); southBoss = await theBoss(south);
  producer = await join(north.biz, "pat@x.example", "team", "producer");
  editor = await join(north.biz, "ed@x.example", "team", "editor");
  client = await join(north.biz, "cass@x.example", "client");
  client2 = await join(north.biz, "dana@x.example", "client");
  crew = await join(north.biz, "vic@x.example", "vendor");
  await t.run(async (ctx) => {
    const shareId = await ctx.db.insert("shares", { businessId: north.biz, token: "northshare", kind: "project", projectId: north.project, access: "view", who: "invited", allVersions: true, downloads: false, emailNewVersions: false, createdAt: 0, createdBy: boss.user } as never);
    await ctx.db.insert("shareMembers", { businessId: north.biz, shareId, email: client.email, addedAt: 0 });
    await ctx.db.insert("projectTeam", { businessId: north.biz, projectId: north.project, userId: editor.user, createdAt: 0 } as never);
  });
});

describe("the top of a channel", () => {
  test("CT1: whoever runs it writes the description and pins; everyone in it sees them; nobody else does", async () => {
    const c = await open(boss, north.project);
    await say(client, c, "The script is final");
    await boss.as.mutation(api.channelTools.describe, { channelId: c, about: "  Spring film.\nShoot is May 4.  " });
    await pin(producer, c, { seq: 1 });
    await pin(producer, c, { link: { url: "vimeo.com/123", label: "Rough cut" } });
    await pin(producer, c, { link: { url: "https://vimeo.com/123" } }); await pin(producer, c, { seq: 1 }); // the same ones again
    for (const p of [boss, producer, editor, client]) {
      const x = (await top(p, c))!;
      expect(x.about).toBe("Spring film.\nShoot is May 4.");
      expect(x.pins).toMatchObject([{ kind: "link", label: "Rough cut", url: "https://vimeo.com/123" }, { kind: "message", seq: 1, name: "cass", text: "The script is final" }]);
      expect([x.canPin, x.canDescribe]).toEqual(p === boss || p === producer ? [true, true] : [false, false]);
    }
    for (const p of [client2, crew, southBoss]) {
      expect(await top(p, c)).toBeNull();
      await expect(pin(p, c, { seq: 1 })).rejects.toThrow(GONE);
      await expect(p.as.mutation(api.channelTools.describe, { channelId: c, about: "x" })).rejects.toThrow(GONE);
    }
    for (const p of [client, editor]) {
      await expect(pin(p, c, { seq: 1 })).rejects.toThrow(NO);
      await expect(p.as.mutation(api.channelTools.describe, { channelId: c, about: "x" })).rejects.toThrow(NO);
      await expect(p.as.mutation(api.channelTools.unpin, { channelId: c, pinId: (await top(boss, c))!.pins[0]._id })).rejects.toThrow(NO);
    }
    for (const url of ["javascript:alert(1)", "http://vimeo.com/1", "https://127.0.0.1/", "https://user:pw@vimeo.com/", "data:text/html,x", "nope"]) await expect(pin(boss, c, { link: { url } })).rejects.toThrow(/web address/);
    for (const seq of [0, -1, 2, 1.5, NaN]) await expect(pin(boss, c, { seq })).rejects.toThrow(GONE);
    await expect(pin(boss, c, { seq: 1, file: 0 })).rejects.toThrow(GONE); // it has no files
    await boss.as.mutation(api.channelTools.unpin, { channelId: c, pinId: (await top(boss, c))!.pins[0]._id });
    expect((await top(client, c))!.pins).toHaveLength(1);
    await t.run(async (ctx) => { await ctx.db.patch(north.project, { doneAt: 5 }); });
    await expect(pin(boss, c, { seq: 1 })).rejects.toThrow(/Nobody can write/);
    expect(await top(boss, c)).toMatchObject({ canPin: false, canDescribe: false });
  });

  test("CT1b: a team channel is its maker's and the owners'; a direct message has pins for both and no description", async () => {
    const team = await producer.as.mutation(api.channels.createTeam, { name: "Edit room", people: [editor.id] });
    await producer.as.mutation(api.channelTools.describe, { channelId: team, about: "Cuts" });
    await boss.as.mutation(api.channelTools.describe, { channelId: team, about: "Cuts and grades" });
    await expect(editor.as.mutation(api.channelTools.describe, { channelId: team, about: "Mine" })).rejects.toThrow(NO);
    const dm = await boss.as.mutation(api.channels.openDirect, { person: editor.id });
    await say(boss, dm, "Call me");
    await pin(editor, dm, { seq: 1 });
    expect(await top(boss, dm)).toMatchObject({ about: "", canPin: true, canDescribe: false, pins: [{ text: "Call me" }] });
    await expect(boss.as.mutation(api.channelTools.describe, { channelId: dm, about: "x" })).rejects.toThrow(/Only a channel/);
    // A pin is taken off through its own channel only.
    const p = (await top(boss, dm))!.pins[0]._id;
    await producer.as.mutation(api.channelTools.unpin, { channelId: team, pinId: p });
    expect((await top(boss, dm))!.pins).toHaveLength(1);
  });

  test("CT2: crew who join later never see a pin from before; from then on they do", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const c = await open(boss, north.project);
    await say(client, c, "The budget is 40k", { files: [{ storageId: await store("application/pdf"), name: "Budget.pdf" }] });
    await pin(boss, c, { seq: 1 }); await pin(boss, c, { seq: 1, file: 0 }); await pin(boss, c, { link: { url: "https://bank.example.com/statement", label: "Money" } });
    vi.advanceTimersByTime(1000);
    await addCrew(c);
    expect(await top(crew, c)).toEqual({ about: "", aboutOld: false, pins: [], canPin: false, canDescribe: false });
    vi.advanceTimersByTime(1000);
    await pin(boss, c, { link: { url: "https://maps.example.com/set", label: "Set" } });
    await say(boss, c, "Call time 7", { files: [{ storageId: await store("application/pdf"), name: "Call sheet.pdf" }] });
    await pin(boss, c, { seq: 2, file: 0 });
    const x = (await top(crew, c))!;
    expect(x.pins).toMatchObject([{ kind: "file", seq: 1, file: { name: "Call sheet.pdf" } }, { kind: "link", label: "Set" }]);
    expect(JSON.stringify(x)).not.toMatch(/40k|Budget|Money|bank/);
    expect((await top(client, c))!.pins).toHaveLength(5);
  });

  test("CT2b: a project moved to another client: the new one's people see no pin from before", async () => {
    const c = await open(boss, north.project);
    await say(client, c, "Our secret plan");
    await pin(boss, c, { seq: 1 }); await pin(boss, c, { link: { url: "https://old.example.com/", label: "Old client's folder" } });
    await boss.as.mutation(api.channelTools.describe, { channelId: c, about: "Cass Co launch, budget 40k" });
    // Moved the way the site moves it, to Dana's company; Dana is then invited to the project.
    const danaCo = await t.run(async (ctx) => {
      const co = async (name: string) => await ctx.db.insert("clients", { ...(await ctx.db.query("clients").collect()).find((x) => x.businessId === north.biz)!, _id: undefined, _creationTime: undefined, name } as never) as Id<"clients">;
      const cassCo = await co("Cass Co"), to = await co("Dana Co");
      for (const x of await ctx.db.query("clientPeople").collect()) if (x.email === client2.email) await ctx.db.patch(x._id, { clientId: to }); else if (x.email === client.email) await ctx.db.patch(x._id, { clientId: cassCo });
      await ctx.db.patch(north.project, { client: "Cass Co", clientId: cassCo });
      return to;
    });
    vi.useFakeTimers({ toFake: ["Date"] }); vi.advanceTimersByTime(1000);
    await boss.as.mutation(api.homes.moveProject, { projectId: north.project, clientId: danaCo });
    await t.run(async (ctx) => { for (const s of await ctx.db.query("shareMembers").collect()) await ctx.db.delete(s._id); const s = (await ctx.db.query("shares").collect()).find((x) => x.token === "northshare")!; await ctx.db.patch(s._id, { offAt: undefined }); await ctx.db.insert("shareMembers", { businessId: north.biz, shareId: s._id, email: client2.email, addedAt: 0 }); });
    expect(await top(client2, c)).toMatchObject({ about: "", aboutOld: false, pins: [] });
    expect(await top(boss, c)).toMatchObject({ about: "Cass Co launch, budget 40k", aboutOld: true });
    expect((await top(boss, c))!.pins).toHaveLength(2);
    // Pinned again, and written again, for the people who are here now.
    vi.advanceTimersByTime(1000);
    await pin(boss, c, { link: { url: "https://old.example.com/", label: "The folder" } }); await boss.as.mutation(api.channelTools.describe, { channelId: c, about: "Dana Co launch" });
    expect(await top(client2, c)).toMatchObject({ about: "Dana Co launch", pins: [{ kind: "link", label: "The folder" }] });
    expect((await top(boss, c))!.pins).toHaveLength(2);
  });
});

describe("reactions", () => {
  test("CT3: everyone who can read a message, once each, and it tells nobody", async () => {
    const c = await open(boss, north.project);
    await say(client, c, "We got the grant!");
    const before = await t.run(async (ctx) => ({ c: await ctx.db.get(c), jobs: (await ctx.db.system.query("_scheduled_functions").collect()).length, reads: await ctx.db.query("channelReads").collect() }));
    await react(boss, c, 1, "🎉"); await react(boss, c, 1, "🎉"); await react(editor, c, 1, "🎉"); await react(client, c, 1, "❤️"); await react(boss, c, 1, "❤");
    expect((await see(client, c)).messages[0].reactions).toEqual([
      { emoji: "🎉", n: 2, mine: false, names: ["North Films boss", "ed"] }, { emoji: "❤️", n: 2, mine: true, names: ["cass", "North Films boss"] }]);
    const after = await t.run(async (ctx) => ({ c: await ctx.db.get(c), jobs: (await ctx.db.system.query("_scheduled_functions").collect()).length, reads: await ctx.db.query("channelReads").collect() }));
    expect(after).toEqual(before); // nothing unread, nothing sent, not moved up the list
    await react(boss, c, 1, "🎉", false); await react(editor, c, 1, "🎉", false); await react(editor, c, 1, "🎉", false);
    expect((await see(boss, c)).messages[0].reactions.map((r) => r.emoji)).toEqual(["❤️"]);
    for (const p of [client2, crew, southBoss]) await expect(react(p, c, 1, "🎉")).rejects.toThrow(GONE);
    for (const e of ["", "a", "ok", "🎉🎉", "🎉 ", "<b>", "1", "🎉x", "\u200d", "👍".repeat(30)]) await expect(react(boss, c, 1, e)).rejects.toThrow(/Pick an emoji/);
    for (const e of ["👍🏽", "👩‍💻", "🏳️‍🌈", "🇺🇸", "1️⃣", "👨‍👩‍👧‍👦", "🏴󠁧󠁢󠁳󠁣󠁴󠁿", "☺️", "🫶🏿"]) await react(boss, c, 1, e);
    expect((await see(boss, c)).messages[0].reactions).toHaveLength(10);
    await t.run(async (ctx) => { await ctx.db.patch(editor.id, { revokedAt: 5 }); await ctx.db.patch(north.project, { doneAt: 5 }); });
    await expect(react(boss, c, 1, "🎉")).rejects.toThrow(/Nobody can write/);
  });
  test("CT3b: someone who left is counted without their name; at most twenty kinds on a message", async () => {
    const team = await boss.as.mutation(api.channels.createTeam, { name: "All", people: [producer.id, editor.id] });
    await say(boss, team, "Lunch?");
    await react(editor, team, 1, "👍");
    await t.run(async (ctx) => { await ctx.db.patch(editor.id, { revokedAt: 5 }); });
    expect((await see(boss, team)).messages[0].reactions).toEqual([{ emoji: "👍", n: 1, mine: false, names: ["Someone who left"] }]);
    const many = [..."🍎🍏🍐🍊🍋🍌🍉🍇🍓🍈🍒🍑🥭🍍🥥🥝🍅🍆🥑"];
    for (const e of many) await react(producer, team, 1, e);
    await expect(react(producer, team, 1, "🥦")).rejects.toThrow(/Up to 20/);
    await react(producer, team, 1, "👍"); // one that's there already is fine
  });
});

test("CT4: nothing reaches a message from before someone joined", async () => {
  const c = await open(boss, north.project);
  await say(client, c, "The budget is forty thousand"); await say(boss, c, "Agreed on the budget");
  await addCrew(c);
  await say(boss, c, "Budget call sheet for Vic");
  expect((await see(crew, c)).messages.map((m) => [m.seq, m.text])).toEqual([[1, "Budget call sheet for Vic"]]);
  for (const seq of [0, -1, -0.5]) await expect(react(crew, c, seq, "👍")).rejects.toThrow(GONE);
  await react(crew, c, 1, "👍"); // theirs is the channel's third
  expect((await see(boss, c)).messages.map((m) => m.reactions.length)).toEqual([0, 0, 1]);
  expect(await find(crew, "budget", c)).toEqual(["Budget call sheet for Vic"]);
  expect(await find(crew, "budget")).toEqual(["Budget call sheet for Vic"]);
  expect(await find(crew, "forty")).toEqual([]);
  // However many earlier messages say it, their own is found: what's missing from an answer says nothing about the rest.
  await t.run(async (ctx) => { for (let i = 1; i <= 250; i++) await ctx.db.insert("channelMessages", { businessId: north.biz, channelId: c, seq: -i, memberId: boss.id, role: "owner", name: "x", text: "budget budget", files: [], shared: false, createdAt: 0 }); });
  expect(await find(crew, "budget", c)).toEqual(["Budget call sheet for Vic"]); expect(await find(crew, "budg")).toEqual(["Budget call sheet for Vic"]);
});

test("CT5: search finds only what they can read", async () => {
  const c = await open(boss, north.project), team = await boss.as.mutation(api.channels.createTeam, { name: "Plans", people: [producer.id] });
  const dm = await producer.as.mutation(api.channels.openDirect, { person: editor.id });
  await say(client, c, "Sunset looks great", { files: [{ storageId: await store("application/pdf"), name: "Storyboard v2.pdf" }] });
  await say(boss, team, "Sunset is over budget"); await say(producer, dm, "Sunset is a mess");
  expect((await find(boss, "sunset")).sort()).toEqual(["Sunset is over budget", "Sunset looks great"]); // never two other people's direct message
  expect((await find(producer, "sunset"))).toHaveLength(3);
  expect(await find(client, "sunset")).toEqual(["Sunset looks great"]);
  expect((await find(editor, "sunset")).sort()).toEqual(["Sunset is a mess", "Sunset looks great"]);
  for (const p of [client2, crew, southBoss]) { expect(await find(p, "sunset")).toEqual([]); expect(await find(p, "sunset", c)).toEqual([]); }
  expect(await find(client, "sunset", team)).toEqual([]);
  expect(await find(client, "storyboard", c)).toEqual(["Sunset looks great"]); // a file's name, in its channel
  expect(await find(boss, "s")).toEqual([]); // one letter isn't a search
  expect(await find(boss, "sunset", "nope")).toEqual([]);
});

test("CT6: Activity is what names me, and reactions to what I wrote, in what I can read", async () => {
  const c = await open(boss, north.project), team = await boss.as.mutation(api.channels.createTeam, { name: "Plans", people: [producer.id] });
  await say(client, c, "@pat can you call?", { mentions: [producer.id] }); await say(producer, team, "Done"); await say(boss, team, "Thanks");
  await react(boss, team, 1, "🙏"); await react(producer, team, 1, "👍"); await react(producer, team, 2, "👍");
  const act = (p: Someone) => p.as.query(api.channelTools.activity, {});
  expect(await act(producer)).toMatchObject([{ kind: "reaction", title: "Plans", name: "North Films boss", emoji: ["🙏"], n: 1, text: "Done" }, { kind: "named", name: "cass", text: "@pat can you call?", seq: 1 }]);
  expect(await act(client)).toEqual([]);
  expect(await act(boss)).toMatchObject([{ kind: "reaction", name: "pat", text: "Thanks" }]);
  await t.run(async (ctx) => { for (const r of await ctx.db.query("channelMembers").collect()) if (r.memberId === producer.id) await ctx.db.delete(r._id); });
  expect((await act(producer)).map((x) => x.kind)).toEqual(["named"]); // taken out of Plans
  // Crew named before they were taken out and added again: only what's been said since.
  await addCrew(c); await say(boss, c, "@vic bring lights", { mentions: [crew.id] });
  expect(await act(crew)).toMatchObject([{ kind: "named", text: "@vic bring lights", seq: 1 }]);
  await boss.as.mutation(api.channels.removePerson, { channelId: c, person: crew.id }); await boss.as.mutation(api.channels.addPeople, { channelId: c, people: [crew.id] });
  expect(await act(crew)).toEqual([]);
});

test("CT7: a file's small picture is taken only when it's right, and never someone else's file", async () => {
  const c = await open(boss, north.project);
  const png = (w: number, h: number) => { const b = new Uint8Array(33); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); new DataView(b.buffer).setUint32(16, w); new DataView(b.buffer).setUint32(20, h); return b; };
  const photo = (w = 960, h = 720) => store("image/jpeg", png(w, h)), small = await photo();
  const look = async () => { const m = (await t.run(async (ctx) => await ctx.db.query("channelMessages").withIndex("by_channel", (q) => q.eq("channelId", c)).order("desc").first()))!; await t.action(internal.linkPreview.small, { messageId: m._id }); };
  await say(boss, c, "", { files: [{ storageId: await photo(), name: "a.jpg", thumb: small, w: 4032, h: 3024, secs: 9 }] });
  let f = (await see(client, c)).messages[0].files[0];
  expect(f).toMatchObject({ w: 4032, h: 3024, secs: null, thumb: null }); // not until the server has looked at it
  await look(); f = (await see(client, c)).messages[0].files[0];
  expect(f).toMatchObject({ w: 4032, h: 3024 }); expect(f.thumb).toMatch(/\/fl\//); expect(f.thumb).not.toBe(f.url);
  const taken = await store("image/png"), big = await store("image/jpeg", "x".repeat(600_001)), page = await store("text/html"), mine = await photo();
  await t.run(async (ctx) => { await ctx.db.insert("fileOwners", { storageId: taken, businessId: south.biz, purpose: "logo", at: 0 }); });
  for (const thumb of [taken, big, page, small, mine]) {
    const file = thumb === mine ? mine : await photo();
    await say(boss, c, "", { files: [{ storageId: file, name: "b.jpg", thumb, w: -3, h: 10 }] });
    await look();
    f = (await see(client, c)).messages.at(-1)!.files[0];
    expect(f).toMatchObject({ thumb: null, w: null, h: null });
  }
  expect(await t.run(async (ctx) => (await ctx.db.query("fileOwners").collect()).filter((x) => x.storageId === taken))).toHaveLength(1);
  for (const bad of [await photo(30_000, 30_000), await store("image/jpeg", "<svg onload=1>")]) { // says it's small and isn't, or isn't a picture
    await say(boss, c, "", { files: [{ storageId: await photo(), name: "e.jpg", thumb: bad }] }); await look();
    expect((await see(client, c)).messages.at(-1)!.files[0]).toMatchObject({ name: "e.jpg", thumb: null });
    expect(await t.run(async (ctx) => await ctx.db.system.get(bad))).toBeNull();
  }
  await say(boss, c, "", { files: [{ storageId: await store("application/pdf"), name: "c.pdf", thumb: await photo(), w: 1, h: 1 }] }); // only pictures and videos have one
  expect((await see(client, c)).messages.at(-1)!.files[0]).toMatchObject({ thumb: null, w: null });
  await say(boss, c, "", { files: [{ storageId: await store("video/mp4"), name: "d.mp4", thumb: await photo(), w: 1920, h: 1080, secs: 61.4 }] });
  expect((await see(client, c)).messages.at(-1)!.files[0]).toMatchObject({ w: 1920, secs: 61 });
});
test("CT7b: a video's address answers for a part of it", () => {
  expect(partOf("bytes=0-1", 10)).toEqual({ from: 0, to: 1 }); expect(partOf("bytes=4-", 10)).toEqual({ from: 4, to: 9 }); expect(partOf("bytes=-3", 10)).toEqual({ from: 7, to: 9 }); expect(partOf("bytes=5-99", 10)).toEqual({ from: 5, to: 9 });
  for (const r of [null, "", "bytes=-", "bytes=9-4", "bytes=10-", "bytes=0-1,4-5", "items=0-1", "bytes=-0"]) expect(partOf(r, 10)).toBeNull();
});

test("CT8: an address in a message is looked at once, and what's found stays with the message", async () => {
  const c = await open(boss, north.project);
  const asked = () => t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((j) => j.name.startsWith("linkPreview")).map((j) => (j.args[0] as { url: string }).url));
  await say(client, c, "Look: https://vimeo.com/76979871, and https://example.org/b"); await say(client, c, "No address here");
  await say(client, c, "https://app.wranglerportal.com/s/abc https://x.y/z"); await say(client, c, "https://shop.example.org/reset?token=abc123");
  expect(await asked()).toEqual(["https://vimeo.com/76979871"]); // the portal's own, and one with a key in it, are left alone
  for (let i = 0; i < 8; i++) await say(boss, c, `https://example.org/${i}`); // a burst: the messages go, the looking waits
  expect(await asked()).toHaveLength(7);
  const m = (await see(boss, c)).messages[0], image = await store("image/jpeg");
  const keep = (preview: object) => t.mutation(internal.channelTools.keepPreview, { messageId: m._id, preview: { url: "https://vimeo.com/76979871", site: "vimeo.com", title: "The film", ...preview } as never });
  await keep({ text: "By someone", image });
  const extra = await store("image/jpeg"); await keep({ title: "Again", image: extra });
  const got = (await see(client, c)).messages[0].previews;
  expect(got).toMatchObject([{ url: "https://vimeo.com/76979871", site: "vimeo.com", title: "The film", text: "By someone" }]); expect(got[0].image).toMatch(/\/fl\//);
  expect(await t.run(async (ctx) => ({ owner: (await ctx.db.query("fileOwners").collect()).find((x) => x.storageId === image)?.businessId, extra: await ctx.db.system.get(extra) }))).toEqual({ owner: north.biz, extra: null });
});

test("CT9: an export has the channels' pins without the direct messages'; South never reaches North's", async () => {
  const c = await open(boss, north.project), dm = await producer.as.mutation(api.channels.openDirect, { person: editor.id });
  await say(boss, c, "Shared"); await say(producer, dm, "Private");
  await pin(boss, c, { seq: 1 }); await pin(producer, dm, { link: { url: "https://private.example.com/", label: "Ours" } });
  const out = await t.query(internal.yourData.exportPage, { asBusiness: north.biz, table: "channelPins", cursor: null } as never) as { docs: Array<{ seq?: number }> };
  expect(out.docs).toMatchObject([{ seq: 1 }]);
  expect(JSON.stringify(out)).not.toMatch(/private\.example/);
  const pinId = (await top(boss, c))!.pins[0]._id;
  await expect(southBoss.as.mutation(api.channelTools.unpin, { channelId: c, pinId })).rejects.toThrow(GONE);
  expect((await top(boss, c))!.pins).toHaveLength(1);
});

test("CT10: closed channels, two businesses, and a deleted account", async () => {
  const c = await open(boss, north.project), team = await boss.as.mutation(api.channels.createTeam, { name: "All", people: [producer.id, editor.id] });
  await say(producer, c, "Sunset at the lake"); await say(boss, team, "Lunch?"); await react(editor, team, 1, "👍");
  // Archived: read as before, changed by nobody.
  await boss.as.mutation(api.channels.update, { channelId: team, archived: true });
  for (const go of [react(editor, team, 1, "🎉"), react(editor, team, 1, "👍", false), pin(boss, team, { seq: 1 }), boss.as.mutation(api.channelTools.describe, { channelId: team, about: "x" })]) await expect(go).rejects.toThrow(/Nobody can write/);
  expect(await top(boss, team)).toMatchObject({ canPin: false, canDescribe: false }); expect((await see(boss, team)).messages[0].reactions).toHaveLength(1);
  // Crew for both businesses: what they ask one is never answered with the other's; naming a business that isn't theirs is refused.
  const both = await person(t, "robin@x.example", [[north.biz, "vendor"], [south.biz, "vendor"]]), robin = t.withIdentity({ subject: both.subs[0] });
  const s = await southBoss.as.mutation(api.channels.createTeam, { name: "South", people: [both.ids[1]] });
  await southBoss.as.mutation(api.channels.post, { channelId: s, text: "Sunset in the south", mentions: [both.ids[1]] });
  expect((await robin.query(api.channelTools.search, { text: "sunset", businessId: south.biz })).found).toHaveLength(1);
  expect((await robin.query(api.channelTools.search, { text: "sunset", businessId: north.biz })).found).toEqual([]);
  expect(await robin.query(api.channelTools.activity, { businessId: north.biz })).toEqual([]); expect(await robin.query(api.channelTools.activity, { businessId: south.biz })).toHaveLength(1);
  for (const f of [crew.as.query(api.channelTools.search, { text: "sunset", businessId: south.biz }), crew.as.query(api.channelTools.activity, { businessId: south.biz })]) await expect(f).rejects.toThrow(NO);
  // An account that's deleted: the reaction is still counted, with no name to it.
  await react(producer, c, 1, "🔥"); await react(boss, c, 1, "🔥");
  vi.useFakeTimers(); vi.advanceTimersByTime(1000); vi.stubGlobal("fetch", async () => new Response("{}", { status: 200 }));
  await producer.as.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" }); await t.finishAllScheduledFunctions(vi.runAllTimers, 500);
  const m = (await see(boss, c)).messages[0]; expect(m.reactions).toMatchObject([{ emoji: "🔥", n: 2, mine: true }]);
  expect(JSON.stringify(m)).not.toMatch(/"pat"/);
});
