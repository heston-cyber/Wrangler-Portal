// MT2 (Dec 22): the pages that were made lighter for a business with a lot in it. Each is asked for its answer in a world
// of 230 of everything (past the point where a list reads a table once, lib/together.ts), and that is checked against
// the answer worked out here from the records, the slow and plain way. tests/mt2Same.test.ts can't do this: it compares
// two ways of reading under the same page code.
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { signBunnyUrl } from "../convex/lib/bunnySign";
import { eachBusiness } from "../convex/lib/eachBusiness";
import { bigWorld, caller, type BigDb, type Row } from "./helpers/bigWorld";
import { busySeed, home, logins, makeSeed, mixed, samePerson, w } from "./helpers/busyWorld";

const N = 230, FROM = "2026-12-01", TO = "2026-12-31", NOW = Date.UTC(2026, 11, 22, 18);
const day = (i: number) => new Date(Date.UTC(2026, 10, 20 + (i % 60))).toISOString().slice(0, 10);
const vary = (t: string, i: number): object => ({ ...mixed(t, i), ...(i ? ({
  projects: { keyDates: [{ label: "Rough cut", date: day(i) }, { label: "Shoot", date: day(i + 3) }, { label: "Final", date: day(i + 11) }] },
  tasks: { title: `Task ${i}`, status: i % 4 ? "todo" : "done", due: i % 3 ? day(i) : undefined, deadline: i % 2 ? day(i * 7) : undefined },
  shoots: { date: day(i), status: i % 5 ? "scheduled" : "cancelled" },
  followUps: { due: day(i * 13), doneAt: i % 6 ? undefined : 1, draft: undefined },
  deals: { title: `Deal ${i}`, closedAt: undefined, quiet: undefined },
  shares: { kind: i % 2 ? "video" : "project", offAt: i % 7 ? undefined : 1, expiresAt: undefined },
  versions: { status: i % 4 ? "ready" : "encoding" },
  videos: { final: undefined },
  invites: { acceptedAt: i % 3 ? 5 : undefined, revokedAt: undefined, userId: undefined },
} as Record<string, object>)[t] : {}) });
let db: BigDb;
const mine = (t: string) => db.all(t).filter((d) => d.businessId === home);
const page = (name: string, args = {}) => caller(db, logins().owner).run(name, args);
const within = (d?: string) => !!d && d >= FROM && d <= TO;
beforeAll(async () => {
  await makeSeed();
  const from = busySeed();
  // Several follow-ups to a deal, so there is a next one to choose.
  from.followUps = [0, 1, 2].map((n) => ({ ...from.followUps[0], _id: `fu${n};followUps`, dealId: from.deals[0]._id, doneAt: undefined, draft: undefined, due: day(n * 5 + 2) }));
  ({ db } = bigWorld(from, home, 2, () => N, vary));
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  return () => { vi.useRealTimers(); };
});
afterEach(() => { vi.unstubAllGlobals(); });

test("Calendar: the tasks and key dates of the days shown", async () => {
  const r = await page("calendarSync:range", { from: FROM, to: TO });
  const tasks = mine("tasks").filter((t) => !t.parentId && t.status !== "done").sort((a, b) => a._creationTime - b._creationTime).flatMap((t) => [
    ...(within(t.due) ? [[t._id, t.due, false]] : []), ...(within(t.deadline) && t.deadline !== t.due ? [[t._id, t.deadline, true]] : [])]);
  expect(tasks.length).toBeGreaterThan(80);
  expect(tasks.some((t) => t[1] === TO) && tasks.some((t) => t[2])).toBe(true);
  expect(r.tasks.map((t: Row) => [t._id, t.date, t.deadline])).toEqual(tasks);
  const dates = mine("projects").flatMap((p) => (p.keyDates ?? []).filter((d: Row) => d.label !== "Shoot" && within(d.date)).map((d: Row) => `${p._id} ${d.label} ${d.date}`)).sort();
  expect(dates.some((d) => d.endsWith(TO)) && dates.some((d) => d.endsWith(FROM))).toBe(true);
  expect(r.dates.map((d: Row) => `${d.projectId} ${d.label} ${d.date}`).sort()).toEqual(dates);
});

test("Pipeline: each deal's next follow-up; Shot lists: each shoot day's project", async () => {
  const board = await page("crm:board"), cards = (board.deals ?? board.cards ?? board) as Row[];
  const next = (id: string) => mine("followUps").filter((f) => f.dealId === id && !f.doneAt && !f.draft).map((f) => f.due as string).sort()[0] ?? null;
  expect(cards.length).toBeGreaterThan(200);
  expect(cards.filter((c) => c.followUp).length).toBeGreaterThan(150);
  for (const c of cards) expect([c._id, c.followUp]).toEqual([c._id, next(c._id)]);
  const shoots = ((await page("homes:places", { kind: "shotList" })) as Row[]).filter((p) => p.type === "shoot");
  expect(shoots).toHaveLength(mine("shoots").filter((s) => s.status === "scheduled").length);
  for (const s of shoots) expect(s.name).toContain(db.docs.get(db.docs.get(s.id)!.projectId)!.name);
});

test("Review overview: every cut a live link shows, by its video or its project", async () => {
  const live = mine("shares").filter((s) => !s.offAt), shown = mine("videos").filter((v) => !v.final && live.some((s) => (s.kind === "video" ? s.videoId === v._id : s.kind === "project" && s.projectId === v.projectId)) && mine("versions").some((x) => x.videoId === v._id && x.status === "ready"));
  const byProject = shown.filter((v) => !live.some((s) => s.kind === "video" && s.videoId === v._id));
  expect(byProject.length).toBeGreaterThan(20);
  expect((await page("overviews:review")).waitingTotal).toBe(shown.length);
});

test("Clients: how many documents each one's people have to sign, and who has an account", async () => {
  const rows = (await page("clients:directory")) as Row[];
  const people = mine("clientPeople").filter((p) => !p.removedAt);
  const toSign = (id: string) => new Set(people.filter((p) => p.clientId === id).flatMap((p) => mine("wsSignings").filter((s) => s.email === p.email && s.status === "sent")).filter((s) => { const d = db.docs.get(s.documentId)!; return d.status === "sent" && d.sentVersion === s.versionNumber && !(d.expiresAt && d.expiresAt < NOW); }).map((s) => s.documentId)).size;
  const active = (id: string) => people.filter((p) => p.clientId === id && mine("invites").some((i) => i.email === p.email && !i.revokedAt && (i.acceptedAt || (i.userId && db.docs.get(i.userId))))).length;
  expect(rows).toHaveLength(mine("clients").length);
  expect(rows.reduce((n, r) => n + r.toSign, 0)).toBeGreaterThan(20);
  for (const r of rows) expect([r._id, r.toSign, r.active]).toEqual([r._id, toSign(r._id), active(r._id)]);
});

test("MT3 D2: a client of two businesses sees one business's tasks at a time on their Tasks page", async () => {
  const both = bigWorld(busySeed(), home, 3, () => 6, mixed, samePerson), two = both.db, userId = String(w.ids.clientSub).split("|")[0], email = two.docs.get(userId)!.email as string;
  two.put("memberships", { _id: "two;memberships", _creationTime: 2, businessId: both.ids[1], email, userId, role: "client", createdAt: 2 });
  both.ids.forEach((b, k) => {
    const put = (t: string, d: object) => two.put(t, { _id: `forboth${k};${t}`, _creationTime: 10 - k, businessId: b, createdAt: 0, ...d } as unknown as Row);
    const projectId = two.all("projects").find((p) => p.businessId === b)!._id;
    put("tasks", { title: `From ${k}`, status: "todo", priority: "none", audience: "client", order: 1, due: `2026-12-2${k}`, projectId, updatedAt: 0 });
    if (k === 2) return; // the third business shares nothing with them
    put("invites", { email });
    put("shares", { token: `both${k}`, kind: "project", projectId, who: "invited", access: "view", allVersions: true, downloads: false, emailNewVersions: false });
    put("shareMembers", { shareId: `forboth${k};shares`, email, addedAt: 0 });
  });
  const seen = ((await caller(two, w.ids.clientSub).run("work:forClient")) as Row[]).map((t) => t.title).filter((t) => t.startsWith("From "));
  expect(seen).toEqual(["From 0"]); // the one they started with; never the other's, or the third business's
});

test("links signed with two keys at once each keep their own, and a key that failed is tried again", async () => {
  const opts = { ttlSeconds: 0, expiresAt: 1598024587 }, sign = (key: string) => signBunnyUrl("https://token-tester.b-cdn.net/300kb.jpg", key, opts);
  const right = (await sign("SecurityKey"));
  expect(right).toContain("HS256-o10JRWlsAItyAsdKS6jJKjabHN4FrFsplDHPV1idcX4");
  const many = await Promise.all(["SecurityKey", "Other", "SecurityKey", "Other", "SecurityKey"].map(sign));
  expect(many.map((u) => u === right)).toEqual([true, false, true, false, true]);
  expect(many[1]).toBe(many[3]);
  const once = vi.spyOn(crypto.subtle, "importKey").mockRejectedValueOnce(new Error("busy"));
  await expect(sign("Third")).rejects.toThrow("busy");
  await expect(sign("Third")).resolves.toContain("HS256-");
  once.mockRestore();
});

test("a job that is running long gives the businesses still waiting runs of their own, and reports one that never ends", async () => {
  vi.useRealTimers();
  vi.useFakeTimers({ now: NOW });
  const handed: unknown[] = [], told: Array<{ name: string; error: string }> = [];
  const ctx = { runQuery: async () => ["a", "b", "c", "d"], runMutation: async (_: unknown, a: { name: string; error: string }) => { told.push(a); }, scheduler: { runAfter: async (_: number, _f: unknown, a: unknown) => { handed.push(a); } } };
  const did: string[] = [];
  const run = eachBusiness(ctx as never, "uploads.refreshStorage", undefined, async (b) => { did.push(b); if (b === ("b" as never)) await new Promise(() => {}); return b; }, { all: true });
  const ended = expect(run).rejects.toThrow("Failed for 1 of 4 businesses: b: still going after nine minutes");
  await vi.advanceTimersByTimeAsync(5 * 60_000 + 1);
  expect(handed).toEqual([{ all: true, asBusiness: "c" }, { all: true, asBusiness: "d" }]);
  expect(told).toEqual([]);
  await vi.advanceTimersByTimeAsync(4 * 60_000);
  await ended;
  expect(did).toEqual(["a", "b"]);
  expect(told.map((t) => t.name)).toEqual(["uploads.refreshStorage"]);
  vi.useRealTimers();
});
