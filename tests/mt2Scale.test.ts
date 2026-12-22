// MT2 (Dec 22): the portal at 50 businesses, each with 2,000 projects, clients, review links, videos and versions, and
// the owner's with 2,000 of the next busiest records too.
//   T2.1  every page, for each kind of login, stays inside Convex's limits for one call (mt2Changes: every action)
//   T2.2  with 49 other businesses there, it reads exactly what it reads alone, and says the same
// The world is tests/helpers/bigWorld.ts; the first test checks that it answers as convex-test does.
import { beforeAll, describe, expect, test, vi } from "vitest";
import { argsFor, call } from "./matrix";
import { BUSINESS_TABLES } from "../convex/lib/tenancy";
import { bigWorld, caller, engineMs, over } from "./helpers/bigWorld";
import { apart, big, busySeed, functions, home, logins, makeSeed, mixed, plain, realArgs, said, seed, w } from "./helpers/busyWorld";

beforeAll(makeSeed);

test("the big world answers every page exactly as convex-test does", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { db } = bigWorld(seed, home, 1, () => 1);
  const args = argsFor(w.ids as never) as Record<string, Record<string, unknown>>;
  const wrong: string[] = [];
  let same = 0;
  for (const { name, key, ref, kind } of await functions()) {
    if (kind !== "query") continue;
    for (const [who, sub] of Object.entries(logins())) {
      const t = sub ? w.t.withIdentity({ subject: sub }) : w.t;
      const theirs = await call(t as never, ref, args[key] ?? {}, "query").then(plain, said);
      const ours = await caller(db, sub).run(name, args[key] ?? {}).then(plain, said);
      if (theirs === ours) same++;
      else wrong.push(`${key} as ${who}: ${apart(theirs, ours)}`);
    }
  }
  vi.useRealTimers();
  expect(wrong).toEqual([]);
  expect(same).toBeGreaterThan(1000);
}, 120_000);

describe("50 businesses, 2,000 records each", () => {
  test("T2.1 and T2.2: every page, for every login", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const args = realArgs();
    const { db } = bigWorld(busySeed(), home, 50, big, mixed), alone = bigWorld(busySeed(), home, 1, big, mixed).db;
    expect(db.count("projects")).toBe(100_000);
    expect(BUSINESS_TABLES.filter((t) => !db.count(t))).toEqual([]); // a page over an empty table proves nothing
    expect(db.all("wsSignings").filter((s) => s.businessId === home)).toHaveLength(2000);
    const tooMuch: string[] = [], grew: string[] = [], broke: string[] = [];
    let ran = 0;
    for (const { name, kind } of await functions()) {
      if (kind !== "query") continue;
      for (const [who, sub] of Object.entries(logins())) {
        const c = caller(db, sub), only = caller(alone, sub), a = args[name.replace(":", ".")] ?? {};
        let value: unknown = null;
        const answer = await c.run(name, a).then((v) => plain((value = v)), said);
        if (/undefined|not a function/.test(answer) && answer.startsWith("threw")) broke.push(`${name} as ${who}: ${answer}`);
        for (const n of c.notes) if (over(n.reads).length) tooMuch.push(`${name} as ${who}: ${over(n.reads).join(", ")}`);
        const ms = c.notes[0] ? engineMs(c.notes[0].reads, value) : 0;
        if (ms > 950) tooMuch.push(`${name} as ${who}: about ${ms} ms of Convex's one second`);
        const before = await only.run(name, a).then(plain, said);
        if (JSON.stringify(c.notes.map((n) => n.reads)) !== JSON.stringify(only.notes.map((n) => n.reads))) grew.push(`${name} as ${who}: ${JSON.stringify(only.notes[0]?.reads)} alone, ${JSON.stringify(c.notes[0]?.reads)} beside 49`);
        if (answer !== before) grew.push(`${name} as ${who} says something else: ${apart(before, answer)}`);
        ran++;
      }
    }
    vi.useRealTimers();
    expect(broke).toEqual([]);
    expect(tooMuch).toEqual([]);
    expect(grew).toEqual([]);
    expect(ran).toBeGreaterThan(1000);
  }, 300_000);
});
