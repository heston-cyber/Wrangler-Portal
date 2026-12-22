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
  const args = realArgs();
  const differ: string[] = [];
  let ran = 0;
  const everyone: Array<[string, BigDb, string | null]> = [...Object.entries(logins()).map(([who, sub]) => [who, one, sub] as [string, BigDb, string | null]),
    ["client of two", two, w.ids.clientSub], ["vendor of two", two, w.ids.vendorSub]];
  for (const f of await functions()) {
    if (f.kind !== kind) continue;
    for (const [who, db, sub] of everyone) {
      const go = async (way: typeof how.now) => {
        how.now = way;
        const c = caller(db, sub);
        const answer = await db.trying(() => c.run(f.name, args[f.key] ?? {})).then(plain, said);
        // A change's answer may hold a token made up on the spot; what it changed says more.
        return kind === "query" ? answer : JSON.stringify([answer.startsWith("threw") ? answer : answer.length, db.changed, c.jobs.map((j) => j.name)]);
      };
      const before = await go("old");
      for (const way of ["new", "long"] as const) { const now = await go(way); if (now !== before) differ.push(`${f.name} as ${who} (${way}): ${apart(before, now)}`); }
      ran++;
    }
  }
  vi.useRealTimers();
  expect(differ).toEqual([]);
  expect(ran).toBeGreaterThan(100);
}, 120_000);

afterAll(forgetWideReads); // the old way reads every business's records: that's what it's here to show
