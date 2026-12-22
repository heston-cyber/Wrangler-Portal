// Channels, phase 3 (Dec 22): who hears about a message, and how. Nothing here leaves the test: Apple and Resend are stand-ins.
//   CH3.1 a client writes: the owners and the team with Clients; one item and one email a stretch
//   CH3.2 the business writes: that client only, in their Inbox, on their iPhone and by email
//   CH3.3 team talk is silent until it names someone
//   CH3.4 a direct message: its other person only, each one on the phone
//   CH3.5 muted, already read, or taken out before it goes: nothing. Reading clears what they were told
//   CH3.6 crew: their app and an email, numbered from where they start
//   CH3.7 one person in two businesses: the Channels switches are each business's own
//   CH3.8 the switches: saved lists follow Messages until changed; emails can be switched off
//   CH3.9 no alert carries what was said
import { EventEmitter } from "node:events";
import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { SUGGESTED, type TeamRole } from "../convex/lib/perms";
import { setup } from "./matrix";
import { business, person, type T } from "./helpers/places";

const apple: Array<{ token: string; aps: { alert: { title: string; body: string } }; url: string; in?: string }> = [];
vi.mock("node:http2", () => {
  const connect = () => ({
    on: () => undefined, close: () => undefined,
    request: (h: Record<string, string>) => {
      const req = new EventEmitter() as EventEmitter & { setTimeout: () => void; close: () => void; end: (b: string) => void };
      req.setTimeout = () => undefined; req.close = () => undefined;
      req.end = (body) => { apple.push({ token: h[":path"].split("/").pop()!, ...JSON.parse(body) }); queueMicrotask(() => { req.emit("response", { ":status": 200 }); req.emit("end"); }); };
      return req;
    },
  });
  return { default: { connect }, connect };
});

type Someone = { as: ReturnType<T["withIdentity"]>; id: Id<"memberships">; user: Id<"users">; email: string; token: string };
let t: T, north: Awaited<ReturnType<typeof business>>, mails: Array<{ to: string; subject: string; text: string }> = [];
let boss: Someone, producer: Someone, editor: Someone, client: Someone, client2: Someone, crew: Someone;
let phones = 0;
async function withPhone(as: Someone["as"]) {
  const token = (++phones).toString(16).padStart(64, "0");
  await as.mutation(api.appDevices.registerDevice, { platform: "ios", token, appVersion: "1.0" });
  return token;
}
async function join(name: string, role: "team" | "client" | "vendor", teamRole?: TeamRole): Promise<Someone> {
  const email = `${name.toLowerCase()}@x.example`, p = await person(t, email, [[north.biz, role]]);
  await t.run(async (ctx) => { await ctx.db.patch(p.user, { name }); if (teamRole) await ctx.db.patch(p.ids[0], { teamRole, perms: SUGGESTED[teamRole] }); });
  const as = t.withIdentity({ subject: p.subs[0] });
  return { as, id: p.ids[0], user: p.user, email, token: await withPhone(as) };
}
const say = (p: Someone, channelId: Id<"channels">, text: string, more: object = {}) => p.as.mutation(api.channels.post, { channelId, text, ...more });
const settle = () => t.finishAllScheduledFunctions(vi.runAllTimers); // beforeEach stops the clock, so each job waits for this
const project = () => boss.as.mutation(api.channels.openProject, { projectId: north.project });
const bell = (p: Someone) => t.run(async (ctx) => (await ctx.db.query("bellItems").collect()).filter((b) => b.userId === p.user));
const inbox = (p: Someone) => t.run(async (ctx) => (await ctx.db.query("inboxItems").collect()).filter((i) => i.email === p.email));
const buzz = (p: Someone) => apple.filter((a) => a.token === p.token).map((a) => a.aps.alert.body);
const mailTo = (p: Someone) => mails.filter((m) => m.to === p.email).map((m) => m.subject);
const heard = async () => {
  const out: Record<string, { told: number; phone: number; mail: number }> = {};
  for (const [name, p] of Object.entries({ boss, producer, editor, client, client2, crew })) {
    const x = { told: (await bell(p)).length + (await inbox(p)).length, phone: buzz(p).length, mail: mailTo(p).length };
    if (x.told || x.phone || x.mail) out[name] = x;
  }
  return out;
};

beforeAll(() => { Object.assign(process.env, { SITE_URL: "https://app.wranglerportal.com", CONVEX_SITE_URL: "https://x.convex.site", RESEND_API_KEY: "re_test", EMAIL_ONLY_TO: "", APNS_KEY_ID: "k", APNS_TEAM_ID: "t", APNS_TOPIC: "x", APNS_KEY: generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString() }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
beforeEach(async () => {
  apple.length = 0; mails = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url) !== "https://api.resend.com/emails") return new Response("{}", { status: 500 });
    const b = JSON.parse(String(init?.body)); mails.push({ to: b.to[0], subject: b.subject, text: b.text });
    return new Response(JSON.stringify({ id: "em" }), { status: 200 });
  }));
  t = (await setup()).t;
  north = await business(t, "North Films");
  const as = t.withIdentity({ subject: north.bossSub });
  const m = await t.run(async (ctx) => (await ctx.db.query("memberships").collect()).find((x) => x.businessId === north.biz && x.role === "owner")!);
  await t.run((ctx) => ctx.db.patch(m.userId!, { name: "Bea" }));
  boss = { as, id: m._id, user: m.userId!, email: m.email, token: await withPhone(as) };
  producer = await join("Pat", "team", "producer"); editor = await join("Ed", "team", "editor");
  client = await join("Cass", "client"); client2 = await join("Dana", "client"); crew = await join("Vic", "vendor");
  await t.run(async (ctx) => {
    const c = await ctx.db.insert("clients", { businessId: north.biz, name: "Dana Co", createdAt: 0 });
    for (const x of await ctx.db.query("clientPeople").collect()) if (x.email === client2.email) await ctx.db.patch(x._id, { clientId: c });
    const shareId = await ctx.db.insert("shares", { businessId: north.biz, token: "northshare", kind: "project", projectId: north.project, access: "view", who: "invited", allVersions: true, downloads: false, emailNewVersions: false, createdAt: 0, createdBy: boss.user } as never);
    await ctx.db.insert("shareMembers", { businessId: north.biz, shareId, email: client.email, addedAt: 0 });
    const v = (await ctx.db.query("vendors").collect()).find((x) => x.businessId === north.biz && x.email === crew.email)!;
    await ctx.db.insert("vendorBookings", { businessId: north.biz, vendorId: v._id, projectId: north.project, role: "Shooter", start: "2030-01-01", end: "2030-01-02", rate: { cents: 1, unit: "day" }, status: "accepted", offeredAt: 0, createdAt: 0, updatedAt: 0 });
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

describe("who hears about a message", { timeout: 60_000 }, () => {
  test("CH3.1: a client writes: the owner and the team with Clients, once a stretch; only the owner by email", async () => {
    const c = await project();
    await say(client, c, "Is Tuesday fine?"); await say(client, c, "Or Wednesday");
    await settle();
    expect(await heard()).toEqual({ boss: { told: 1, phone: 1, mail: 1 }, producer: { told: 1, phone: 1, mail: 0 } });
    expect((await bell(boss))[0]).toMatchObject({ kind: "channels", title: "Cass wrote in North Films project", link: `/messages?channel=${c}&at=1` });
    expect(mails[0].text).toMatch(/Is Tuesday fine\?|Or Wednesday/);
    const first = await t.run(async (ctx) => (await ctx.db.query("channelMessages").collect()).find((m) => m.text === "Is Tuesday fine?")!._id);
    expect(await t.query(internal.channelAlerts.mailData, { messageId: first })).toMatchObject({ text: "Is Tuesday fine?", more: 1, to: [{ email: boss.email }] });
    await boss.as.mutation(api.channels.read, { channelId: c });
    await say(client, c, "Hello?");
    await settle();
    expect(await heard()).toEqual({ boss: { told: 2, phone: 2, mail: 2 }, producer: { told: 1, phone: 1, mail: 0 } }); // Pat still hasn't read the first
  });

  test("CH3.1: a client writing to the business directly", async () => {
    const c = await client.as.mutation(api.channels.openDirect, {});
    await say(client, c, "One"); await say(client, c, "Two");
    await settle();
    expect(await heard()).toEqual({ boss: { told: 1, phone: 2, mail: 1 }, producer: { told: 1, phone: 1, mail: 0 } });
    expect(buzz(boss)[0]).toBe("Cass sent you a message"); expect(buzz(producer)[0]).toBe("Cass sent a message");
    await say(producer, c, "Pat here"); await settle();
    expect((await heard()).client).toEqual({ told: 1, phone: 1, mail: 1 });
    expect((await heard()).boss).toEqual({ told: 1, phone: 2, mail: 1 }); // a colleague's answer isn't news to the owner
  });

  test("CH3.2: the business writes in a project's channel: its client only", async () => {
    const c = await project();
    await say(boss, c, "The cut is ready"); await say(boss, c, "Tell me what you think");
    await settle();
    expect(await heard()).toEqual({ client: { told: 1, phone: 1, mail: 1 } });
    expect((await inbox(client))[0]).toMatchObject({ kind: "message", title: "Bea wrote in North Films project", link: `/messages?channel=${c}&at=1` });
    expect(mailTo(client)).toEqual(["Bea sent you a message about North Films project"]);
    expect(apple[0].url).toBe("/inbox");
  });

  test("CH3.3: team talk is silent until it names someone", async () => {
    const c = await boss.as.mutation(api.channels.createTeam, { name: "Edit room", people: [producer.id, editor.id, crew.id] });
    await say(boss, c, "Morning all"); await settle();
    expect(await heard()).toEqual({});
    await say(boss, c, "Can you look?", { mentions: [editor.id] }); await say(boss, c, "And this", { mentions: [editor.id] }); await settle();
    expect(await heard()).toEqual({ editor: { told: 2, phone: 2, mail: 1 } });
    expect(buzz(editor)[0]).toBe("Bea mentioned you in Edit room");
    expect(mailTo(editor)).toEqual(["Bea mentioned you in Edit room"]);
  });

  test("CH3.4: a direct message: its other person only, not even an owner", async () => {
    const c = await producer.as.mutation(api.channels.openDirect, { person: editor.id });
    await say(producer, c, "One"); await say(producer, c, "Two"); await settle();
    expect(await heard()).toEqual({ editor: { told: 1, phone: 2, mail: 1 } });
  });

  test("CH3.5: muted, already read, or taken out: nothing; reading clears it", async () => {
    const c = await project();
    await boss.as.mutation(api.channels.setAlerts, { channelId: c, alerts: "none" });
    await producer.as.mutation(api.channels.setAlerts, { channelId: c, alerts: "mentions" });
    await say(client, c, "Anyone?", { mentions: [boss.id] }); await settle();
    expect(await heard()).toEqual({});
    await boss.as.mutation(api.channels.setAlerts, { channelId: c, alerts: "usual" });
    await say(client, c, "Hello"); await settle();
    expect(Object.keys(await heard())).toEqual(["boss"]);
    expect((await bell(boss))[0].readAt).toBeUndefined();
    await boss.as.mutation(api.channels.read, { channelId: c, seq: 1 });
    expect((await bell(boss))[0].readAt).toBeUndefined(); // not to the end yet
    await boss.as.mutation(api.channels.read, { channelId: c });
    expect((await bell(boss))[0].readAt).toBeGreaterThan(0);
    await say(boss, c, "Yes"); await client.as.mutation(api.channels.read, { channelId: c }); await settle();
    expect((await heard()).client).toBeUndefined(); // read before it went
    await say(boss, c, "Still there?"); await settle();
    expect((await inbox(client))[0].readAt).toBeUndefined();
    await say(client, c, "Yes"); // writing reads it
    expect((await inbox(client))[0].readAt).toBeGreaterThan(0);
    const team = await boss.as.mutation(api.channels.createTeam, { name: "Edit room", people: [editor.id] });
    await say(boss, team, "Look", { mentions: [editor.id] });
    await boss.as.mutation(api.channels.removePerson, { channelId: team, person: editor.id });
    await settle();
    expect((await heard()).editor).toBeUndefined();
  });

  test("CH3.6: crew hear when named or written to, numbered from where they start", async () => {
    const c = await project();
    await say(boss, c, "Before Vic"); await say(boss, c, "Also before");
    await boss.as.mutation(api.channels.addPeople, { channelId: c, people: [crew.id] });
    await settle(); expect((await heard()).crew).toBeUndefined();
    await say(boss, c, "Vic is on this one"); await settle(); expect((await heard()).crew).toBeUndefined();
    await say(boss, c, "Call is 6am", { mentions: [crew.id] }); await settle();
    expect((await heard()).crew).toEqual({ told: 0, phone: 1, mail: 1 });
    expect(apple.find((a) => a.token === crew.token)!.url).toBe(`/messages?channel=${c}&at=2`);
    expect(mailTo(crew)).toEqual(["Bea mentioned you in North Films project"]);
    const dm = await crew.as.mutation(api.channels.openDirect, { person: boss.id, businessId: north.biz });
    await say(crew, dm, "Where do I park?"); await settle();
    expect((await heard()).boss).toEqual({ told: 1, phone: 1, mail: 1 });
  });

  test("CH3.7: one person in two businesses: turning Channels off in one leaves the other alone", async () => {
    const south = await business(t, "South Films");
    const robin = await person(t, "robin@x.example", [[north.biz, "team"], [south.biz, "team"]]);
    const me = t.withIdentity({ subject: robin.subs[0] }), token = await withPhone(me);
    const southBoss = t.withIdentity({ subject: south.bossSub });
    const phoneOn = async () => (await me.query(api.bell.prefs, {})).kinds.find((k: { kind: string }) => k.kind === "channels");
    await me.mutation(api.switcher.go, { to: north.biz });
    await me.mutation(api.bell.setPref, { kind: "channels", bell: false, phone: false });
    expect(await phoneOn()).toEqual({ kind: "channels", bell: false, phone: false });
    await me.mutation(api.switcher.go, { to: south.biz });
    expect(await phoneOn()).toEqual({ kind: "channels", bell: true, phone: true });
    const a = await boss.as.mutation(api.channels.openDirect, { person: robin.ids[0] }), b = await southBoss.mutation(api.channels.openDirect, { person: robin.ids[1] });
    await say(boss, a, "North"); await southBoss.mutation(api.channels.post, { channelId: b, text: "South" });
    await settle();
    expect((await t.run((ctx) => ctx.db.query("bellItems").collect())).filter((x) => x.userId === robin.user).map((x) => x.businessId)).toEqual([south.biz]);
    expect(apple.filter((x) => x.token === token)).toMatchObject([{ aps: { alert: { title: "South Films · Channels" } }, in: south.biz }]);
    const links = mails.filter((m) => m.to === "robin@x.example").map((m) => /in=(\w+)/.exec(m.text)?.[1]);
    expect(links.sort()).toEqual([north.biz, south.biz].map(String).sort()); // each email opens in its own business
  });

  test("CH3.8: a list saved before follows Messages until it's changed; an email can be switched off", async () => {
    const kind = async (k: string) => (await boss.as.query(api.bell.prefs, {})).kinds.find((x: { kind: string }) => x.kind === k);
    await t.run(async (ctx) => { await ctx.db.insert("alertPrefs", { userId: boss.user, businessId: north.biz, bellOff: [], phoneOn: ["messages"] }); });
    expect(await kind("channels")).toMatchObject({ bell: true, phone: true });
    await t.run(async (ctx) => { const r = (await ctx.db.query("alertPrefs").collect())[0]; await ctx.db.patch(r._id, { bellOff: ["messages"], phoneOn: [] }); });
    expect(await kind("channels")).toMatchObject({ bell: false, phone: false });
    await boss.as.mutation(api.bell.setPref, { kind: "channels", bell: true });
    expect(await kind("channels")).toMatchObject({ bell: true, phone: false });
    expect(await kind("messages")).toMatchObject({ bell: false, phone: false });
    await boss.as.mutation(api.notifications.setOwner, { key: "channel_messages", on: false });
    const c = await project();
    await say(client, c, "Hi"); await settle();
    expect((await heard()).boss).toEqual({ told: 1, phone: 0, mail: 0 });
  });

  test("CH3.9: no alert carries what was said, and a deleted message or channel sends nothing", async () => {
    const c = await project();
    await say(client, c, "SECRET-WORDS", { mentions: [producer.id] }); await say(boss, c, "SECRET-WORDS"); await settle();
    expect(apple.length).toBe(2); // Pat is named; Bea read it by answering; Cass gets the answer
    expect(JSON.stringify(apple)).not.toContain("SECRET");
    expect(JSON.stringify([await bell(boss), await bell(producer)])).not.toContain("SECRET");
    const n = [apple.length, mails.length];
    await say(client, c, "Gone");
    await t.run(async (ctx) => { await ctx.db.delete(c); });
    await settle();
    expect([apple.length, mails.length]).toEqual(n);
  });
});
