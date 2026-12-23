// Channels at the size MT2 holds the portal to (tests/mt2Scale.test.ts): a business with 2,000 projects, each with its
// channel, 2,000 clients and 2,000 crew with a login, and every kind of login on far more channels than anyone reads.
// Every page and change of channels.ts stays inside Convex's limits for one call.
import { beforeAll, expect, test, vi } from "vitest";
import { bigWorld, caller, engineMs, over, type Row } from "./helpers/bigWorld";
import { big, busySeed, home, logins, makeSeed, mixed } from "./helpers/busyWorld";

beforeAll(makeSeed);

test("every page and change fits, for each kind of login", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { db } = bigWorld(busySeed(), home, 1, big, mixed);
  let n = 0;
  const put = (table: string, d: object) => { const _id = `ch${++n};${table}`; db.put(table, { _id, _creationTime: 1_800_000_000_000 + n, businessId: home, ...d } as Row); return _id; };
  const subs = logins();
  const member = (who: string) => db.all("memberships").find((m) => m.businessId === home && m.userId === subs[who]!.split("|")[0])!;
  const [owner, producer, editor, client, vendor] = ["owner", "producer", "editor", "client", "vendor"].map(member);
  for (const c of db.all("channels")) db.put("channels", { ...c, projectId: undefined, kind: "team" }); // the copies make way for the ones below
  const channel = (d: object) => put("channels", { seq: 60, lastAt: n, lastText: "Hi", lastName: "X", createdAt: 0, ...d });
  const add = (channelId: string, m: Row) => { put("channelMembers", { channelId, memberId: m._id, userId: m.userId, fromSeq: 0, addedAt: 5 }); put("channelReads", { channelId, memberId: m._id, userId: m.userId, readSeq: 1, readAt: 1 }); };
  const projects = db.all("projects").filter((p) => p.businessId === home);
  expect(projects).toHaveLength(2000);
  // A client-wide review link to 500 projects, with 20 of the client's people on it; the matrix's own client is one.
  const theirs = projects[0];
  projects.slice(1, 500).forEach((p) => db.put("projects", { ...p, clientId: theirs.clientId, client: theirs.client }));
  const wide = put("shares", { token: "wide-token", kind: "client", clientId: theirs.clientId, client: theirs.client, access: "view", who: "invited", allVersions: true, downloads: false, emailNewVersions: false, createdAt: 0 });
  put("shareMembers", { shareId: wide, email: client.email, addedAt: 0 });
  const channels = projects.map((p) => channel({ kind: "project", projectId: p._id }));
  const mates = Array.from({ length: 20 }, (_, i) => `mate${i}@client.example`);
  for (const email of mates) { put("shareMembers", { shareId: wide, email, addedAt: 0 }); put("invites", { email, createdAt: 0, acceptedAt: 1 }); }
  const people = (role: string, i: number, email = `${role}${i}@big.example`) => {
    const userId = put("users", { email, name: `${role} ${i}`, role });
    return put("memberships", { email, userId, role, createdAt: 1 });
  };
  const mateIds = mates.map((email, i) => people("client", i, email));
  const clients = Array.from({ length: 1900 }, (_, i) => people("client", 100 + i));
  const crew = Array.from({ length: 1900 }, (_, i) => people("vendor", i));
  for (const [i, id] of crew.entries()) { // 60 of them booked on the first project and in its channel
    const email = `vendor${i}@big.example`, vendorId = put("vendors", { name: email, email, roles: [], rates: [], createdAt: 0, updatedAt: 0 });
    if (i < 60) { put("vendorBookings", { vendorId, projectId: theirs._id, role: "Shooter", status: "accepted", answeredAt: 1, createdAt: 0, updatedAt: 0 }); add(channels[0], db.docs.get(id)!); }
  }
  for (const id of clients.slice(0, 300)) channel({ kind: "client", clientMemberId: id });
  for (let i = 0; i < 300; i++) {
    const team = channel({ kind: "team", name: `Team ${i}`, makerId: producer._id });
    for (const m of [producer, editor, vendor]) add(team, m);
    const dm = channel({ kind: "direct", pair: `x ${i}` });
    add(dm, [owner, producer, editor, vendor][i % 4]); add(dm, db.docs.get(crew[i])!);
  }
  const mine = channel({ kind: "client", clientMemberId: client._id });
  for (const p of projects.slice(0, 500)) put("projectTeam", { projectId: p._id, userId: editor.userId, createdAt: 0 });
  for (const c of [channels[0], mine]) for (let i = 0; i < 29; i++) put("channelPins", { channelId: c, ...(i % 2 ? { seq: i } : { link: { url: `https://x.example/${i}`, label: "Link" } }), memberId: producer._id, createdAt: 9 });
  for (const c of [channels[0], mine]) for (let seq = 1; seq <= 60; seq++) put("channelMessages", { channelId: c, seq, memberId: producer._id, role: "team", name: "P", text: "x".repeat(500), files: [], shared: seq % 2 === 0, createdAt: seq });

  const first = { channelId: channels[0] }, tooMuch: string[] = [], broke: string[] = [];
  const calls: Array<[string, object, string[]]> = [
    ["list", {}, ["owner", "producer", "editor", "client", "vendor"]], ["unread", {}, ["owner", "producer", "editor", "client", "vendor"]], ["people", {}, ["owner", "producer", "editor", "client", "vendor"]],
    ["get", first, ["owner", "producer", "editor", "client"]], ["info", first, ["owner", "producer", "editor", "client"]], ["files", first, ["owner", "client"]], ["people", first, ["owner", "producer"]],
    ["Tools:top", first, ["owner", "producer", "editor", "client"]], ["Tools:activity", {}, ["owner", "producer", "editor", "client", "vendor"]], ["Tools:react", { ...first, seq: 5, emoji: "👍", on: true }, ["owner", "client"]], ["Tools:pin", { ...first, seq: 40 }, ["owner"]], ["Tools:describe", { ...first, about: "Gear" }, ["owner"]],
    ["post", { ...first, text: "Hello all", mentions: mateIds }, ["owner", "producer", "editor", "client"]], ["read", first, ["client"]], ["addPeople", { ...first, people: crew.slice(0, 60) }, ["owner"]], ["createTeam", { name: "Big", people: crew.slice(0, 100) }, ["owner"]],
  ];
  const most: Record<string, string> = {};
  for (const [name, args, who] of calls) for (const p of who) {
    const c = caller(db, subs[p]);
    let answer: unknown = null;
    await db.trying(async () => { answer = await c.run(name.startsWith("Tools:") ? `channel${name}` : `channels:${name}`, { ...args }); }).catch((e) => broke.push(`${name} as ${p}: ${(e as Error).message}`));
    if (answer === null && !["read", "addPeople", "Tools:react", "Tools:pin", "Tools:describe"].includes(name)) broke.push(`${name} as ${p}: nothing came back`);
    const r = c.notes[0].reads, ms = engineMs(r, answer);
    most[`${name} as ${p}`] = `${r.ranges} ranges, ${r.documentsRead} records, ${ms} ms`;
    if (over(r).length || ms > 950) tooMuch.push(`${name} as ${p}: ${over(r).join(", ")} ${ms} ms`);
  }
  // Phase 3: the jobs a message starts, on the channel with the most people in it, which nobody has read.
  const said = db.all("channelMessages").find((m) => m.channelId === channels[0] && m.seq === 60)!, c = caller(db, null);
  db.put("channelMessages", { ...said, memberId: owner._id, role: "owner", mentions: [...mateIds.slice(0, 10), ...crew.slice(0, 10)] });
  let to: string[] = [];
  for (const name of ["hear", "ring", "mailData"]) {
    c.notes.length = 0;
    let answer: unknown = null;
    await db.trying(async () => { answer = await c.run(`channelAlerts:${name}`, { messageId: said._id, ...(name === "hear" ? {} : { to }) }); }).catch((e) => broke.push(`${name}: ${(e as Error).message}`));
    if (name === "hear") to = c.jobs[0].args.to as string[];
    const r = c.notes[0].reads, ms = engineMs(r, answer);
    most[name] = `${r.ranges} ranges, ${r.documentsRead} records, ${ms} ms, ${JSON.stringify(answer ?? null).slice(0, 80)}`;
    if (over(r).length || ms > 950) tooMuch.push(`${name}: ${over(r).join(", ")} ${ms} ms`);
  }
  vi.useRealTimers();
  if (process.env.SHOW_READS) console.log(most);
  expect(broke).toEqual([]);
  expect(tooMuch).toEqual([]);
}, 120_000);
