// MT2 (Dec 22), T2.3: the reads that start from the caller's business give the same answers, in the same order, and make
// the same changes as the old ones (which read every business's records and let the guard drop the others'). Every
// function, for every kind of login, one login that is a client of two businesses and one that is a vendor of two.
//   old   the guard with no narrowing (lib/narrow.ts off)
//   new   as it ships
//   long  as it ships, with every list read the way a long one is (lib/together.ts)
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { forgetWideReads } from "./helpers/readWatch";
import { bigWorld, caller, type BigDb } from "./helpers/bigWorld";
import { apart, busySeed, functions, home, logins, makeSeed, mixed, plain, realArgs, said, samePerson, w } from "./helpers/busyWorld";

const how = vi.hoisted(() => ({ now: "new" as "old" | "new" | "long" }));
vi.mock("../convex/lib/narrow", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../convex/lib/narrow")>();
  return { ...mod, narrowDb: (db: never, scope: never) => (how.now === "old" ? db : mod.narrowDb(db, scope)) };
});
vi.mock("../convex/lib/together", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../convex/lib/together")>();
  const rows = (n: number) => (how.now === "long" ? Infinity : n);
  return { ...mod, belonging: (c: never, t: never, i: never, f: never, n: number) => mod.belonging(c, t, i, f, rows(n)), recalling: (c: never, t: never, n: number) => mod.recalling(c, t, rows(n)) };
});

let made = 1; // what the last "random" number was
let one: BigDb, two: BigDb;
beforeAll(async () => {
  await makeSeed();
  one = bigWorld(busySeed(), home, 5, () => 6, mixed).db;
  // The same, with the client and the vendor also people of business 1.
  const both = bigWorld(busySeed(), home, 5, () => 6, mixed, samePerson);
  two = both.db;
  for (const [sub, role] of [[w.ids.clientSub, "client"], [w.ids.vendorSub, "vendor"]] as const) {
    const userId = String(sub).split("|")[0], email = two.docs.get(userId)!.email;
    two.put("memberships", { _id: `two-${role};memberships`, _creationTime: 2, businessId: both.ids[1], email, userId, role, createdAt: 2 });
  }
});

test.each(["query", "mutation", "action"] as const)("T2.3: every %s answers and changes the same as before", async (kind) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.spyOn(crypto, "getRandomValues").mockImplementation(((a: Uint8Array) => { for (let i = 0; i < a.length; i++) a[i] = made = (made * 73 + 41) % 251; return a; }) as never);
  vi.spyOn(crypto, "randomUUID").mockImplementation(() => `00000000-0000-4000-8000-${String((made = (made * 73 + 41) % 99991)).padStart(12, "0")}`);
  vi.spyOn(Math, "random").mockImplementation(() => (made = (made * 73 + 41) % 251) / 251);
  const args = realArgs();
  const differ: string[] = [];
  let ran = 0;
  const everyone: Array<[string, BigDb, string | null]> = [...Object.entries(logins()).map(([who, sub]) => [who, one, sub] as [string, BigDb, string | null]),
    ["client of two", two, w.ids.clientSub], ["vendor of two", two, w.ids.vendorSub]];
  for (const f of await functions()) {
    if (f.kind !== kind || f.name === "push:ensureKey") continue; // (that one makes a new key pair every time)
    for (const [who, db, sub] of everyone) {
      const go = async (way: typeof how.now) => {
        how.now = way;
        made = 1; // the same "random" tokens each time, so what is written can be compared word for word
        const c = caller(db, sub);
        const answer = await db.trying(() => c.run(f.name, args[f.key] ?? {})).then(plain, said);
        return kind === "query" ? answer : JSON.stringify([answer, db.changed, c.jobs]);
      };
      const before = await go("old");
      for (const way of ["new", "long"] as const) { const now = await go(way); if (now !== before) differ.push(`${f.name} as ${who} (${way}): ${apart(before, now)}`); }
      ran++;
    }
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
  expect(differ).toEqual([]);
  expect(ran).toBeGreaterThan(100);
}, 120_000);

afterAll(forgetWideReads); // the old way reads every business's records: that's what it's here to show

test("Home's recent activity: the copies and invoice events after a contract is finished don't push its signatures out", async () => {
  how.now = "new";
  const doc = one.all("wsDocuments").find((d) => d.businessId === home)!, signing = one.all("wsSignings").find((s) => s.documentId === doc._id)!;
  await one.trying(async () => {
    for (const e of one.all("wsEvents")) await one.db().delete(e._id);
    one.put("wsSignings", { ...signing, signedAt: Date.now() });
    ["opened", "signed", "opened", "signed", "all_signed", ...Array(9).fill("copy_sent"), "invoice_draft"].forEach((kind, i) => one.put("wsEvents", { _id: `ev${i};wsEvents`, _creationTime: 1e13 + i, documentId: doc._id, seq: i, at: Date.now() + i, kind, actor: "system", prevHash: "x", hash: "x" }));
    const rows = await caller(one, logins().owner).run("activity:recent", { limit: 8 }) as Array<{ what: string }>;
    expect(rows.filter((r) => r.what.startsWith("doc_")).map((r) => r.what)).toEqual(["doc_all_signed", "doc_signed", "doc_viewed", "doc_signed", "doc_viewed"]);
  });
});

test("a business deletion that is started again begins its table from the start, not from a cursor an older index made", async () => {
  await one.trying(async () => {
    const biz = "biz1;businesses";
    one.put("businessDeletions", { _id: "del;businessDeletions", _creationTime: 1, businessId: biz, name: "Business 1", ownerEmail: "x", requestedBy: "x", requestedAt: 1, deleteAt: 1, status: "failed", step: "tables", tableIndex: 3, cursor: "from-before", attempts: 1 });
    await caller(one, null).run("yourData:startDeletion", { deletionId: "del;businessDeletions", resume: true, asBusiness: biz });
    expect(one.docs.get("del;businessDeletions")).toMatchObject({ status: "running", tableIndex: 3, cursor: null, attempts: 2 });
  });
});
