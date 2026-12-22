// Channels, phase 1 (Dec 22): who may open what, and what they see. Two businesses, North Films and South Films, with the
// same people in both where it matters.
//   CH1.1  a project's channel: who opens it, and who doesn't
//   CH1.2  a client never sees a team channel, someone else's project, the job's client name or a direct message
//   CH1.3  crew: only while added and booked, and only from when they were added
//   CH1.4  team channels: the owners and the people added; who may make and run one
//   CH1.5  direct messages: their two people only, not even an owner; who may start one
//   CH1.6  a client and the business
//   CH1.7  removed, and invited back: nothing comes back
//   CH1.8  unread and mentions, and a mention of someone who can't open it does nothing
//   CH1.9  done and archived channels are read-only; a message with nobody left to read it is refused
//   CH1.10 files and links
//   CH1.11 paging, opening at a message
//   CH1.14 a project moved to another client; crew cancelled and booked again; taking out someone who wasn't added (review)
//   CH1.12 one business's people never reach the other's
//   CH2.1  what the page needs beside each channel: whose words were last, when it was seen, its project
//   CH1.13 deleting an account, a business's export, and the Confirm page
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { SUGGESTED, type TeamRole } from "../convex/lib/perms";
import { BUSINESS_TABLES } from "../convex/lib/tenancy";
import { OMIT_TABLES } from "../convex/yourData";
import { setup } from "./matrix";
import { business, person, type Biz, type T } from "./helpers/places";

type Member = Id<"memberships">;
type Someone = { as: ReturnType<T["withIdentity"]>; id: Member; user: Id<"users">; email: string };
let t: T, north: Awaited<ReturnType<typeof business>>, south: Awaited<ReturnType<typeof business>>;
let boss: Someone, producer: Someone, editor: Someone, books: Someone, client: Someone, client2: Someone, crew: Someone, southBoss: Someone;
const GONE = /isn't here any more/;

async function join(biz: Biz, email: string, role: "team" | "client" | "vendor", teamRole?: TeamRole): Promise<Someone> {
  const p = await person(t, email, [[biz, role]]);
  await t.run(async (ctx) => {
    await ctx.db.patch(p.user, { name: email.split("@")[0] });
    if (teamRole) await ctx.db.patch(p.ids[0], { teamRole, perms: SUGGESTED[teamRole] });
  });
  return { as: t.withIdentity({ subject: p.subs[0] }), id: p.ids[0], user: p.user, email };
}
async function theBoss(b: Awaited<ReturnType<typeof business>>): Promise<Someone> {
  const m = await t.run(async (ctx) => (await ctx.db.query("memberships").collect()).find((x) => x.businessId === b.biz && x.role === "owner")!);
  return { as: t.withIdentity({ subject: b.bossSub }), id: m._id, user: m.userId!, email: m.email };
}
const book = (biz: Biz, projectId: Id<"projects">, email: string, status: "accepted" | "offered" = "accepted") => t.run(async (ctx) => {
  const v = (await ctx.db.query("vendors").collect()).find((x) => x.businessId === biz && x.email === email)!;
  return await ctx.db.insert("vendorBookings", { businessId: biz, vendorId: v._id, projectId, role: "Shooter", start: "2030-01-01", end: "2030-01-02", rate: { cents: 1, unit: "day" }, status, offeredAt: 0, createdAt: 0, updatedAt: 0 });
});
/** A second project, for another client of the same business. */
const otherProject = (biz: Biz) => t.run(async (ctx) => {
  const clientId = await ctx.db.insert("clients", { businessId: biz, name: "Harbor Secret", createdAt: 0 });
  return await ctx.db.insert("projects", { businessId: biz, name: "Harbor film", client: "Harbor Secret", clientId, createdAt: 0 });
});
const say = (p: Someone, channelId: Id<"channels">, text: string, more: object = {}) => p.as.mutation(api.channels.post, { channelId, text, ...more });
const open = (p: Someone, projectId: Id<"projects">) => p.as.mutation(api.channels.openProject, { projectId });
const see = (p: Someone, channelId: string, more: object = {}) => p.as.query(api.channels.get, { channelId, ...more });
const listed = async (p: Someone) => (await p.as.query(api.channels.list, {})).channels;
const texts = async (p: Someone, channelId: string) => (await see(p, channelId))?.messages.map((m: { text: string }) => m.text) ?? null;
/** Everything this person can ask about a channel answers as if it weren't there. */
async function shutOut(p: Someone, channelId: Id<"channels">) {
  expect(await see(p, channelId)).toBeNull();
  expect(await p.as.query(api.channels.info, { channelId })).toBeNull();
  expect(await p.as.query(api.channels.files, { channelId })).toBeNull();
  expect((await listed(p)).map((c) => c._id)).not.toContain(channelId);
  await expect(say(p, channelId, "Let me in")).rejects.toThrow(GONE);
  await expect(p.as.mutation(api.channels.read, { channelId })).rejects.toThrow(GONE);
  await expect(p.as.mutation(api.channels.setAlerts, { channelId, alerts: "all" })).rejects.toThrow(GONE);
  await expect(p.as.mutation(api.channels.uploadUrl, { channelId })).rejects.toThrow(GONE);
  await expect(p.as.mutation(api.channels.leave, { channelId })).rejects.toThrow(GONE);
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
beforeEach(async () => {
  t = (await setup()).t;
  north = await business(t, "North Films");
  south = await business(t, "South Films");
  boss = await theBoss(north); southBoss = await theBoss(south);
  producer = await join(north.biz, "pat@x.example", "team", "producer");
  editor = await join(north.biz, "ed@x.example", "team", "editor");
  books = await join(north.biz, "bo@x.example", "team", "bookkeeper");
  client = await join(north.biz, "cass@x.example", "client");
  client2 = await join(north.biz, "dana@x.example", "client");
  // Dana is another client's person, not North's first one.
  await t.run(async (ctx) => {
    const c = await ctx.db.insert("clients", { businessId: north.biz, name: "Dana Co", createdAt: 0 });
    for (const x of await ctx.db.query("clientPeople").collect()) if (x.email === client2.email) await ctx.db.patch(x._id, { clientId: c });
  });
  crew = await join(north.biz, "vic@x.example", "vendor");
  // Cass is invited to North's project (a client's projects are those a live share invites them to); Dana to none.
  await t.run(async (ctx) => {
    const shareId = await ctx.db.insert("shares", { businessId: north.biz, token: "northshare", kind: "project", projectId: north.project, access: "view", who: "invited", allVersions: true, downloads: false, emailNewVersions: false, createdAt: 0, createdBy: boss.user } as never);
    await ctx.db.insert("shareMembers", { businessId: north.biz, shareId, email: client.email, addedAt: 0 });
  });
});

describe("a project's channel", () => {
  test("CH1.1: the owner, the team with Projects and the project's client open it; nobody else", async () => {
    const c = await open(client, north.project);
    expect(await open(boss, north.project)).toBe(c); // one channel a project
    await say(client, c, "Morning");
    await say(producer, c, "Morning, Cass");
    for (const p of [boss, producer, client]) expect(await texts(p, c)).toEqual(["Morning", "Morning, Cass"]);
    for (const p of [editor, books, client2, crew, southBoss]) await shutOut(p, c);
    for (const p of [editor, books, client2, crew, southBoss]) await expect(open(p, north.project)).rejects.toThrow(/isn't here any more/);
    await t.run(async (ctx) => { await ctx.db.insert("projectTeam", { businessId: north.biz, projectId: north.project, userId: editor.user, createdAt: 0 } as never); });
    expect(await texts(editor, c)).toHaveLength(2); // assigned to it now
    await t.run(async (ctx) => { await ctx.db.patch(producer.id, { perms: { ...SUGGESTED.producer, projects: false } }); });
    await shutOut(producer, c);
    await t.run(async (ctx) => { await ctx.db.delete(north.project); });
    await shutOut(boss, c); // its project is gone
  });

  test("CH1.2: what a client is told", async () => {
    const hidden = await otherProject(north.biz);
    const h = await open(boss, hidden), c = await open(boss, north.project);
    const team = await boss.as.mutation(api.channels.createTeam, { name: "Secret plans", people: [producer.id] });
    const dm = await boss.as.mutation(api.channels.openDirect, { person: producer.id });
    await say(boss, h, "Harbor only"); await say(boss, team, "Team only"); await say(boss, dm, "Pat only"); await say(boss, c, "Hello Cass");
    for (const x of [h, team, dm]) await shutOut(client, x);
    const said = JSON.stringify([await client.as.query(api.channels.list, {}), await see(client, c), await client.as.query(api.channels.info, { channelId: c }), await client.as.query(api.channels.people, {})]);
    expect(said).not.toMatch(/Secret|Harbor|Team only|Pat only|North Films client|@/);
    expect((await see(client, c))?.sub).toBe("North Films");
    expect((await see(boss, c))?.sub).toBe("North Films client");
    const info = await client.as.query(api.channels.info, { channelId: c });
    expect(info?.people.map((p: { name: string; role: string }) => `${p.name}: ${p.role}`)).toEqual(["North Films boss: Owner", "pat: Producer", "cass: Client"]);
    expect(info).toMatchObject({ canEdit: false, canAdd: false, canLeave: false });
    await expect(client.as.mutation(api.channels.createTeam, { name: "Mine", people: [] })).rejects.toThrow(/Not allowed/);
    await expect(client.as.mutation(api.channels.openDirect, { person: producer.id })).rejects.toThrow(/can't start/);
  });

  test("CH1.3: crew only while added and booked, and only from when they were added", async () => {
    const c = await open(boss, north.project);
    await say(client, c, "The budget is 40k", { mentions: [crew.id] });
    await expect(boss.as.mutation(api.channels.addPeople, { channelId: c, people: [crew.id] })).rejects.toThrow(/can't be added/); // not booked
    const booking = await book(north.biz, north.project, crew.email, "offered");
    await expect(boss.as.mutation(api.channels.addPeople, { channelId: c, people: [crew.id] })).rejects.toThrow(/can't be added/); // not accepted
    await t.run(async (ctx) => { await ctx.db.patch(booking, { status: "accepted" }); });
    await shutOut(crew, c); // booked, not added
    await expect(open(crew, north.project)).rejects.toThrow(GONE);
    for (const p of [client, editor, crew]) await expect(p.as.mutation(api.channels.addPeople, { channelId: c, people: [crew.id] })).rejects.toThrow(/Not allowed/);
    await producer.as.mutation(api.channels.addPeople, { channelId: c, people: [crew.id] });
    // Added, and nothing said since: not one word of what came before.
    const before = JSON.stringify([await crew.as.query(api.channels.list, {}), await see(crew, c), await see(crew, c, { at: 1 }), await see(crew, c, { before: 5 }), await crew.as.query(api.channels.files, { channelId: c }), await crew.as.query(api.channels.info, { channelId: c })]);
    expect(before).not.toMatch(/budget|"lastName":"cass"|North Films client/);
    expect((await listed(crew))[0]).toMatchObject({ _id: c, lastAt: null, unread: 0, mention: false });
    await say(producer, c, "Welcome, Vic");
    expect(await texts(crew, c)).toEqual(["Welcome, Vic"]);
    expect((await listed(crew))[0]).toMatchObject({ lastText: "Welcome, Vic", unread: 1 });
    await say(crew, c, "Thanks");
    expect(await texts(client, c)).toEqual(["The budget is 40k", "Welcome, Vic", "Thanks"]);
    await t.run(async (ctx) => { await ctx.db.patch(booking, { status: "cancelled" }); });
    await shutOut(crew, c); // the booking is off
    await t.run(async (ctx) => { await ctx.db.patch(booking, { status: "accepted" }); });
    expect(await texts(crew, c)).toHaveLength(2);
    // Numbers count from where they start: nothing says how much was said before.
    expect(await see(crew, c)).toMatchObject({ seq: 2, readSeq: 2, messages: [{ seq: 1 }, { seq: 2 }] });
    expect((await say(crew, c, "On my way")).seq).toBe(3);
    await say(producer, c, "Great");
    await crew.as.mutation(api.channels.read, { channelId: c, seq: 3 });
    expect((await listed(crew))[0]).toMatchObject({ unread: 1 });
    expect((await see(crew, c, { before: 3 }))?.messages.map((m) => m.seq)).toEqual([1, 2]);
    await producer.as.mutation(api.channels.removePerson, { channelId: c, person: crew.id });
    await shutOut(crew, c);
  });
});

describe("team channels", () => {
  test("CH1.4: the owners and the people added; who makes and runs one", async () => {
    const c = await producer.as.mutation(api.channels.createTeam, { name: "  # Edit   room ", people: [editor.id, crew.id] });
    await say(editor, c, "Cut 2 is up");
    expect((await see(boss, c))?.title).toBe("Edit room");
    for (const p of [boss, producer, editor, crew]) expect(await texts(p, c)).toEqual(["Cut 2 is up"]);
    for (const p of [books, client, southBoss]) await shutOut(p, c);
    // A client can't be put in one, nor someone from another business: the whole change is refused.
    for (const id of [client.id, southBoss.id]) await expect(producer.as.mutation(api.channels.addPeople, { channelId: c, people: [books.id, id] })).rejects.toThrow(/can't be added/);
    await expect(producer.as.mutation(api.channels.createTeam, { name: "X", people: [client.id] })).rejects.toThrow(/can't be added/);
    await shutOut(books, c);
    for (const p of [editor, crew]) await expect(p.as.mutation(api.channels.createTeam, { name: "Mine", people: [] })).rejects.toThrow(/Not allowed/);
    for (const p of [editor, crew]) await expect(p.as.mutation(api.channels.update, { channelId: c, name: "Ours" })).rejects.toThrow(/Not allowed/);
    await producer.as.mutation(api.channels.addPeople, { channelId: c, people: [books.id] });
    await expect(books.as.mutation(api.channels.update, { channelId: c, name: "Ours" })).rejects.toThrow(/Not allowed/); // in it, didn't make it
    await expect(books.as.mutation(api.channels.removePerson, { channelId: c, person: editor.id })).rejects.toThrow(/Not allowed/);
    await books.as.mutation(api.channels.leave, { channelId: c });
    await shutOut(books, c);
    await boss.as.mutation(api.channels.removePerson, { channelId: c, person: editor.id });
    await shutOut(editor, c);
    await expect(boss.as.mutation(api.channels.leave, { channelId: c })).rejects.toThrow(/can't leave/);
    await expect(boss.as.mutation(api.channels.createTeam, { name: "  # ", people: [] })).rejects.toThrow(/a name/);
    // Crew are only offered to, and added by, someone who sees Production.
    const own = await books.as.mutation(api.channels.createTeam, { name: "Money", people: [] });
    await expect(books.as.mutation(api.channels.addPeople, { channelId: own, people: [crew.id] })).rejects.toThrow(/can't be added/);
    expect((await books.as.query(api.channels.people, { channelId: own })).people.map((p) => p.id).sort()).toEqual([producer.id, editor.id].sort());
  });
});

describe("direct messages", () => {
  test("CH1.5: their two people only", async () => {
    const c = await producer.as.mutation(api.channels.openDirect, { person: editor.id });
    expect(await editor.as.mutation(api.channels.openDirect, { person: producer.id })).toBe(c); // the same one, from either side
    await say(producer, c, "Between us");
    expect(await texts(editor, c)).toEqual(["Between us"]);
    expect((await see(editor, c))?.title).toBe("pat");
    for (const p of [boss, books, client, crew, southBoss]) await shutOut(p, c);
    await expect(producer.as.mutation(api.channels.leave, { channelId: c })).rejects.toThrow(/can't leave/);
    for (const p of [boss, producer]) await expect(p.as.mutation(api.channels.addPeople, { channelId: c, people: [books.id] })).rejects.toThrow(/Not allowed|isn't here/);
    // Crew write to the owner, not to each other or the team; the team to crew only with Production; nobody to themselves.
    await expect(crew.as.mutation(api.channels.openDirect, { person: producer.id })).rejects.toThrow(/can't start/);
    await expect(crew.as.mutation(api.channels.openDirect, { person: client.id })).rejects.toThrow(/can't start/);
    await expect(editor.as.mutation(api.channels.openDirect, { person: crew.id })).rejects.toThrow(/can't start/);
    await expect(editor.as.mutation(api.channels.openDirect, { person: client.id })).rejects.toThrow(/can't start/);
    for (const id of [boss.id, southBoss.id]) await expect(boss.as.mutation(api.channels.openDirect, { person: id })).rejects.toThrow(/can't start/);
    expect((await crew.as.query(api.channels.people, {})).people.map((p) => p.id)).toEqual([boss.id]);
    expect((await editor.as.query(api.channels.people, {})).people.map((p) => p.id).sort()).toEqual([boss.id, producer.id, books.id].sort());
    const d = await crew.as.mutation(api.channels.openDirect, { person: boss.id });
    await say(crew, d, "Running late");
    expect(await texts(boss, d)).toEqual(["Running late"]);
    await shutOut(producer, d);
  });

  test("CH1.6: a client and the business", async () => {
    const c = await client.as.mutation(api.channels.openDirect, {});
    expect(await producer.as.mutation(api.channels.openDirect, { person: client.id })).toBe(c);
    await say(client, c, "A quick question");
    expect((await see(client, c))?.title).toBe("North Films");
    for (const p of [boss, producer]) expect(await see(p, c)).toMatchObject({ title: "cass", sub: "Client" });
    for (const p of [editor, client2, crew, southBoss]) await shutOut(p, c);
    await t.run(async (ctx) => { await ctx.db.patch(producer.id, { perms: { ...SUGGESTED.producer, clients: false } }); });
    await shutOut(producer, c);
  });
});

test("CH1.7: someone removed, and invited back, gets nothing back", async () => {
  const team = await boss.as.mutation(api.channels.createTeam, { name: "Core", people: [producer.id] });
  const dm = await boss.as.mutation(api.channels.openDirect, { person: producer.id });
  const mine = await client.as.mutation(api.channels.openDirect, {});
  await say(boss, team, "One"); await say(boss, dm, "Two"); await say(client, mine, "Three");
  await t.run(async (ctx) => { await ctx.db.patch(producer.id, { revokedAt: 5 }); await ctx.db.patch(client.id, { revokedAt: 5 }); });
  await expect(producer.as.query(api.channels.list, {})).rejects.toThrow(/Not allowed/);
  // A client in no business keeps their menu, so Messages opens for them, with nothing in it (phase 2 review M1).
  expect(await client.as.query(api.channels.list, {})).toEqual({ me: null, channels: [], canMake: false });
  expect(await client.as.query(api.channels.people, {})).toEqual({ people: [], projects: [], business: false });
  for (const q of [api.channels.get, api.channels.info, api.channels.files]) expect(await client.as.query(q as typeof api.channels.info, { channelId: dm })).toBeNull();
  expect((await see(boss, dm))).toMatchObject({ title: "Someone who left", canWrite: false, shut: "left" });
  await expect(say(boss, dm, "Still there?")).rejects.toThrow(/aren't here any more/);
  await expect(say(boss, mine, "Still there?")).rejects.toThrow(/aren't here any more/);
  const again = await t.run(async (ctx) => {
    const id = await ctx.db.insert("memberships", { businessId: north.biz, email: producer.email, userId: producer.user, role: "team", teamRole: "producer", perms: SUGGESTED.producer, createdAt: 50 });
    const c = await ctx.db.insert("memberships", { businessId: north.biz, email: client.email, userId: client.user, role: "client", createdAt: 50 });
    return { id, c };
  });
  for (const c of [team, dm]) await shutOut(producer, c);
  await shutOut(client, mine);
  const dm2 = await boss.as.mutation(api.channels.openDirect, { person: again.id });
  expect(dm2).not.toBe(dm);
  expect(await texts(producer, dm2)).toEqual([]);
});

test("CH1.8: unread and mentions", async () => {
  const c = await open(boss, north.project), team = await boss.as.mutation(api.channels.createTeam, { name: "Core", people: [producer.id] });
  await say(boss, c, "One"); await say(boss, c, "Two");
  const mine = async (p: Someone, id = c) => (await listed(p)).find((x) => x._id === id);
  expect(await mine(client)).toMatchObject({ unread: 2, mention: false, lastText: "Two", lastName: "North Films boss", alerts: "mentions" });
  expect(await mine(boss)).toMatchObject({ unread: 0 }); // writing reads it
  expect(await client.as.query(api.channels.unread, {})).toEqual({ channels: 1, mentions: 0 });
  await say(producer, c, "Look, @cass", { mentions: [client.id, client2.id, editor.id, southBoss.id, producer.id] });
  expect(await mine(client)).toMatchObject({ unread: 3, mention: true });
  expect((await see(client, c))?.messages.at(-1)).toMatchObject({ mentions: [client.id], mentionsMe: true }); // only who can open it
  await client.as.mutation(api.channels.setAlerts, { channelId: c, alerts: "none" });
  expect(await client.as.query(api.channels.unread, {})).toEqual({ channels: 1, mentions: 1 }); // a mention still counts
  await client.as.mutation(api.channels.read, { channelId: c, seq: 2 });
  expect(await mine(client)).toMatchObject({ unread: 1, mention: true });
  await client.as.mutation(api.channels.read, { channelId: c, seq: 999 });
  await client.as.mutation(api.channels.read, { channelId: c, seq: 1 }); // never back
  expect(await mine(client)).toMatchObject({ unread: 0, mention: false, alerts: "none" });
  await say(boss, c, "Four");
  expect(await client.as.query(api.channels.unread, {})).toEqual({ channels: 0, mentions: 0 }); // alerts off, no mention
  expect((await see(producer, c))?.seenBy).toEqual([]);
  await client.as.mutation(api.channels.read, { channelId: c });
  expect((await see(boss, c))?.seenBy).toEqual(["cass"]);
  // A mention leaves nothing behind for someone who can't open the channel.
  await say(boss, team, "@cass", { mentions: [client.id] });
  expect(await t.run(async (ctx) => (await ctx.db.query("channelReads").collect()).filter((r) => r.channelId === team && r.memberId === client.id))).toEqual([]);
  expect(await t.query(api.channels.unread, {})).toEqual({ channels: 0, mentions: 0 }); // signed out
});

test("CH1.9: done and archived channels are read-only", async () => {
  const c = await open(boss, north.project), team = await producer.as.mutation(api.channels.createTeam, { name: "Core", people: [editor.id] });
  await say(client, c, "Before");
  await t.run(async (ctx) => { await ctx.db.patch(north.project, { doneAt: 5 }); });
  expect(await see(client, c)).toMatchObject({ canWrite: false, shut: "archived" });
  expect(await texts(client, c)).toEqual(["Before"]);
  for (const p of [boss, client]) await expect(say(p, c, "After")).rejects.toThrow(/archived/);
  await expect(client.as.mutation(api.channels.uploadUrl, { channelId: c })).rejects.toThrow(/Nobody can write/);
  const done = await otherProject(north.biz);
  await t.run(async (ctx) => { await ctx.db.patch(done, { doneAt: 5 }); });
  await expect(open(boss, done)).rejects.toThrow(/is done/);
  await producer.as.mutation(api.channels.update, { channelId: team, archived: true });
  await expect(say(editor, team, "After")).rejects.toThrow(/archived/);
  await expect(producer.as.mutation(api.channels.addPeople, { channelId: team, people: [books.id] })).rejects.toThrow(/archived/);
  await producer.as.mutation(api.channels.update, { channelId: team, archived: false });
  expect((await say(editor, team, "Back")).seq).toBe(1);
});

test("CH1.10: files and links", async () => {
  const c = await open(boss, north.project);
  const store = (type: string) => t.run(async (ctx) => await ctx.storage.store(new Blob(["x"], { type })));
  const pdf = await store("application/pdf");
  expect(await say(client, c, "", { files: [{ storageId: pdf, name: "Brief.pdf" }] })).toMatchObject({ error: null, seq: 1 });
  expect((await listed(boss))[0]).toMatchObject({ lastText: "1 file" });
  // The same file can't be sent again by naming its id: not by its sender elsewhere, not by anyone else.
  const team = await boss.as.mutation(api.channels.createTeam, { name: "Core", people: [producer.id] });
  expect((await say(producer, team, "Mine now", { files: [{ storageId: pdf, name: "Brief.pdf" }] })).error).toBeTruthy();
  expect((await say(client, c, "x", { files: [{ storageId: await store("text/html"), name: "a.html" }] })).error).toBeTruthy();
  for (const path of ["https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)", "projects"]) await expect(say(boss, c, "x", { link: { label: "L", path } })).rejects.toThrow(/page of the portal/);
  await expect(say(client, c, "x", { link: { label: "Your invoice", path: "/settings" } })).rejects.toThrow(/Not allowed/); // only the business sends one
  await say(boss, c, "", { link: { label: "Cut 2", path: "/v/abc?at=10" } });
  expect((await client.as.query(api.channels.files, { channelId: c }))?.map((m) => m.link?.label ?? m.files[0].name)).toEqual(["Cut 2", "Brief.pdf"]);
  expect((await client.as.query(api.channels.info, { channelId: c }))?.files).toBe(2);
  await expect(say(boss, c, "   ")).rejects.toThrow(/Write a message/);
});

test("CH1.11: paging, and opening at a message", async () => {
  const c = await open(boss, north.project);
  await t.run(async (ctx) => {
    for (let seq = 1; seq <= 100; seq++) await ctx.db.insert("channelMessages", { businessId: north.biz, channelId: c, seq, memberId: boss.id, role: "owner", name: "B", text: `m${seq}`, files: [], shared: false, createdAt: seq });
    await ctx.db.patch(c, { seq: 100, lastAt: 100, lastText: "m100" });
  });
  const seqs = async (more: object) => { const r = (await see(client, c, more))!; return [r.messages[0].seq, r.messages.at(-1)!.seq, r.more, r.newer]; };
  expect(await seqs({})).toEqual([61, 100, true, false]);
  expect(await seqs({ before: 61 })).toEqual([21, 60, true, true]);
  expect(await seqs({ before: 21 })).toEqual([1, 20, false, true]);
  expect(await seqs({ at: 50 })).toEqual([30, 69, true, true]);
  expect(await seqs({ at: 999 })).toEqual([61, 100, true, false]);
  expect(await see(client, "nonsense")).toBeNull();
});

describe("CH1.14 (review)", () => {
  test("a project moved to another client starts afresh for the new one's people", async () => {
    const c = await open(boss, north.project);
    await say(boss, c, "Your budget is 40k"); await say(client, c, "Thanks", { mentions: [client2.id] });
    const dana = await t.run(async (ctx) => {
      const id = (await ctx.db.query("clientPeople").collect()).find((x) => x.email === client2.email)!.clientId;
      const shareId = await ctx.db.insert("shares", { businessId: north.biz, token: "danashare", kind: "client", clientId: id, client: "Dana Co", access: "view", who: "invited", allVersions: true, downloads: false, emailNewVersions: false, createdAt: 0, createdBy: boss.user } as never);
      await ctx.db.insert("shareMembers", { businessId: north.biz, shareId, email: client2.email, addedAt: 0 });
      return id;
    });
    await shutOut(client2, c);
    await boss.as.mutation(api.homes.moveProject, { projectId: north.project, clientId: dana });
    await shutOut(client, c); // no longer theirs
    expect(JSON.stringify([await see(client2, c), await listed(client2), await client2.as.query(api.channels.info, { channelId: c })])).not.toMatch(/40k|Thanks|cass/);
    await say(client2, c, "Hello");
    expect(await texts(client2, c)).toEqual(["Hello"]);
    expect(await texts(boss, c)).toHaveLength(3); // the business keeps all of it
    expect((await boss.as.query(api.channels.info, { channelId: c }))?.people.map((p) => p.name)).toContain("dana");
  });

  test("crew cancelled and booked again have to be added again, and start from there", async () => {
    const c = await open(boss, north.project), first = await book(north.biz, north.project, crew.email);
    await boss.as.mutation(api.channels.addPeople, { channelId: c, people: [crew.id] });
    await t.run(async (ctx) => { await ctx.db.patch(first, { status: "cancelled" }); });
    await say(boss, c, "Don't tell Vic");
    const again = await book(north.biz, north.project, crew.email);
    await t.run(async (ctx) => { await ctx.db.patch(again, { answeredAt: Date.now() + 1000 }); });
    await shutOut(crew, c);
    expect((await boss.as.query(api.channels.people, { channelId: c })).people.map((p) => p.id)).toEqual([crew.id]);
    await t.run(async (ctx) => { await ctx.db.patch(again, { answeredAt: Date.now() }); for (const r of await ctx.db.query("channelMembers").collect()) if (r.memberId === crew.id) await ctx.db.patch(r._id, { addedAt: 1 }); });
    await boss.as.mutation(api.channels.addPeople, { channelId: c, people: [crew.id] });
    expect(await texts(crew, c)).toEqual([]);
    await say(boss, c, "Welcome back");
    expect(await texts(crew, c)).toEqual(["Welcome back"]);
  });

  test("a booking replaced by another keeps crew in; a gap doesn't", async () => {
    const c = await open(boss, north.project), at = Date.now();
    const set = (id: Id<"vendorBookings">, d: object) => t.run(async (ctx) => { await ctx.db.patch(id, d); });
    const first = await book(north.biz, north.project, crew.email);
    await set(first, { answeredAt: at - 1000 });
    await boss.as.mutation(api.channels.addPeople, { channelId: c, people: [crew.id] });
    await say(boss, c, "New dates coming");
    const second = await book(north.biz, north.project, crew.email);
    await set(second, { answeredAt: at + 5000 });
    await set(first, { status: "cancelled", cancelledAt: at + 6000 });
    expect(await texts(crew, c)).toEqual(["New dates coming"]);
    await set(first, { cancelledAt: at + 4000 }); // off for a second before the new one
    await shutOut(crew, c);
    await set(second, { status: "cancelled", cancelledAt: at + 7000 });
    await set(first, { cancelledAt: at + 9000 });
    await shutOut(crew, c); // both off
  });

  test("a project filed under its first client: the client already on it keeps the conversation; anyone else starts afresh", async () => {
    const c = await open(boss, north.project), cassCo = north.client;
    await say(client, c, "Hi from Cass");
    const move = (clientId: Id<"clients"> | null) => boss.as.mutation(api.homes.moveProject, { projectId: north.project, clientId });
    const loose = () => t.run(async (ctx) => { await ctx.db.patch(north.project, { clientId: undefined, client: undefined }); await ctx.db.patch(c, { clientFromSeq: undefined }); });
    await loose();
    await move(cassCo);
    expect(await texts(client, c)).toEqual(["Hi from Cass"]);
    await loose();
    const danaCo = await t.run(async (ctx) => (await ctx.db.query("clientPeople").collect()).find((x) => x.email === client2.email)!.clientId);
    await move(danaCo);
    expect(await t.run(async (ctx) => (await ctx.db.get(c))?.clientFromSeq)).toBe(1);
  });

  test("being added isn't having seen it, and a part of a message can't be read", async () => {
    const c = await boss.as.mutation(api.channels.createTeam, { name: "Core", people: [editor.id] });
    await say(editor, c, "One");
    await boss.as.mutation(api.channels.addPeople, { channelId: c, people: [producer.id] });
    expect((await see(editor, c))?.seenBy).toEqual([]);
    expect((await listed(producer))[0]).toMatchObject({ unread: 0 });
    await producer.as.mutation(api.channels.read, { channelId: c });
    expect((await see(editor, c))?.seenBy).toEqual(["pat"]);
    await say(editor, c, "Two");
    for (const seq of [1.5, NaN, -3]) await producer.as.mutation(api.channels.read, { channelId: c, seq });
    expect((await listed(producer))[0]).toMatchObject({ unread: 1 });
  });

  test("only someone who was added can be taken out, and nobody else loses their marks", async () => {
    const c = await open(boss, north.project);
    await say(boss, c, "One");
    await client.as.mutation(api.channels.setAlerts, { channelId: c, alerts: "none" });
    for (const id of [client.id, boss.id]) await expect(producer.as.mutation(api.channels.removePerson, { channelId: c, person: id })).rejects.toThrow(/weren't added/);
    expect((await see(client, c))?.alerts).toBe("none");
  });

  test("the menu's count is 0 for crew no business has any more; a file's link runs out; a nameless person shows no email", async () => {
    const c = await boss.as.mutation(api.channels.createTeam, { name: "Core", people: [crew.id] });
    const file = await t.run(async (ctx) => await ctx.storage.store(new Blob(["x"], { type: "application/pdf" })));
    await say(boss, c, "", { files: [{ storageId: file, name: "a.pdf" }] });
    expect((await see(crew, c))?.messages[0].files[0].url).toMatch(/\/fl\/\w+\/\d+\//);
    await t.run(async (ctx) => { await ctx.db.patch(crew.user, { name: undefined }); });
    expect((await boss.as.query(api.channels.info, { channelId: c }))?.people.map((p) => p.name)).toEqual(["North Films boss", "Crew"]);
    await t.run(async (ctx) => { await ctx.db.patch(crew.id, { revokedAt: 5 }); });
    expect(await crew.as.query(api.channels.unread, {})).toEqual({ channels: 0, mentions: 0 });
  });
});

test("CH1.12: someone in two businesses is two people", async () => {
  const both = await person(t, "robin@x.example", [[north.biz, "vendor"], [south.biz, "vendor"]]);
  const robin = t.withIdentity({ subject: both.subs[0] });
  const n = await robin.mutation(api.channels.openDirect, { person: boss.id, businessId: north.biz });
  const s = await robin.mutation(api.channels.openDirect, { person: southBoss.id, businessId: south.biz });
  await robin.mutation(api.channels.post, { channelId: n, text: "For North" });
  await robin.mutation(api.channels.post, { channelId: s, text: "For South" });
  for (const [biz, id] of [[north.biz, n], [south.biz, s]] as const) expect((await robin.query(api.channels.list, { businessId: biz })).channels.map((c) => c._id)).toEqual([id]);
  await expect(robin.mutation(api.channels.openDirect, { person: southBoss.id, businessId: north.biz })).rejects.toThrow(/can't start/);
  for (const [p, id] of [[boss, s], [southBoss, n]] as const) await shutOut(p, id);
  // Naming another business's id is refused, whoever asks.
  await expect(boss.as.query(api.channels.list, { businessId: south.biz })).rejects.toThrow(/Not allowed/);
  await expect(crew.as.query(api.channels.list, { businessId: south.biz })).rejects.toThrow(/Not allowed/);
});

test("CH1.13: a deleted account leaves its words without its name; an export leaves direct messages out", async () => {
  const team = await boss.as.mutation(api.channels.createTeam, { name: "Core", people: [producer.id] });
  const dm = await producer.as.mutation(api.channels.openDirect, { person: editor.id });
  const secret = await t.run(async (ctx) => await ctx.storage.store(new Blob(["x"], { type: "application/pdf" })));
  await say(boss, team, "Boss words"); await say(editor, dm, "Ed words");
  await say(producer, team, "Team words"); await say(producer, dm, "Private words", { files: [{ storageId: secret, name: "Resignation.pdf" }] });
  const out: string[] = [];
  for (const table of BUSINESS_TABLES.filter((x) => !OMIT_TABLES.has(x))) out.push(JSON.stringify(await t.query(internal.yourData.exportPage, { asBusiness: north.biz, table, cursor: null } as never)));
  expect(out.join()).toContain("Team words");
  expect(out.join()).not.toContain("Private words");
  for (const x of [dm, secret, "Resignation", "Ed words"]) expect(out.join()).not.toContain(x);
  vi.useFakeTimers();
  vi.advanceTimersByTime(1000); // the run takes what was made before it started
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 200 }));
  await producer.as.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" });
  await t.finishAllScheduledFunctions(vi.runAllTimers, 500);
  const left = await t.run(async (ctx) => ({
    members: (await ctx.db.query("channelMembers").collect()).filter((r) => r.memberId === producer.id), reads: (await ctx.db.query("channelReads").collect()).filter((r) => r.memberId === producer.id),
    messages: (await ctx.db.query("channelMessages").collect()).filter((m) => m.memberId === producer.id),
  }));
  expect(left.members).toEqual([]); expect(left.reads).toEqual([]);
  expect(left.messages.map((m) => m.text)).toEqual(["Team words", "Private words"]);
  for (const m of left.messages) { expect(m.userId).toBeUndefined(); expect(m.name).not.toBe("pat"); }
  // Everyone else's stay as they were, in both channels.
  expect((await see(boss, team))?.messages.map((m) => [m.text, m.by.name === "pat"])).toEqual([["Boss words", false], ["Team words", false]]);
  expect((await see(boss, team))?.messages[0].by.name).toBe("North Films boss");
  expect((await see(editor, dm))?.messages[0]).toMatchObject({ text: "Ed words", by: { name: "ed" } });
  const row = (await listed(boss)).find((c) => c._id === team);
  expect(row?.lastName).not.toBe("pat");
});

test("CH2.1: the list says whose words were last; a channel says when it was seen, and names its project", async () => {
  const c = await open(client, north.project);
  await say(client, c, "Morning");
  const row = async (p: Someone) => (await listed(p)).find((x) => x._id === c);
  expect((await row(client))?.lastMine).toBe(true);
  expect((await row(boss))?.lastMine).toBe(false);
  expect((await see(client, c))?.seenAt).toBeNull();
  const before = Date.now();
  await boss.as.mutation(api.channels.read, { channelId: c });
  const seen = await client.as.query(api.channels.get, { channelId: c, fresh: 7 });
  expect(seen?.seenBy).toEqual(["North Films boss"]);
  expect(seen!.seenAt).toBeGreaterThanOrEqual(before);
  expect((await client.as.query(api.channels.info, { channelId: c }))?.projectId).toBe(north.project);
  // Someone added later isn't told whose the last words were: they can't see them.
  await book(north.biz, north.project, crew.email);
  await boss.as.mutation(api.channels.addPeople, { channelId: c, people: [crew.id] });
  expect(await row(crew)).toMatchObject({ lastMine: false, lastText: "", lastName: null });
});
