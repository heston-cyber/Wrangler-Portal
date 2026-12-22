// MT2 (Dec 22): convex/lib/narrow.ts on its own. Random reads, by every kind of caller, over records of several
// businesses (some of none), must give exactly what the guard alone gives: the same records in the same order. (One
// case is narrower on purpose: a client who lists a table sees the businesses they belong to or came in through, and
// no longer takes on the first other business whose record they happen to read.)
import { expect, test } from "vitest";
import { wrapDatabaseReader } from "convex-helpers/server/rowLevelSecurity";
import schema from "../convex/schema";
import { BUSINESS_TWINS } from "../convex/lib/tenancy";
import { narrowDb } from "../convex/lib/narrow";
import { allowed, type Scope } from "../convex/lib/scope";
import { BigDb, type Row } from "./helpers/bigWorld";

let seed = 7;
const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const pick = <T,>(l: T[]) => l[rnd(l.length)];
const BIZ = ["a;businesses", "b;businesses", "c;businesses", "d;businesses"];
const scope = (s: Partial<Record<keyof Scope, unknown>>): Scope => ({ owner: null, members: new Set(), pin: null, only: null, isOwner: false, ...s }) as Scope;
const CALLERS: Array<[string, () => Scope]> = [
  ["owner", () => scope({ owner: BIZ[1], isOwner: true })], ["team", () => scope({ owner: BIZ[2], isTeam: true })],
  ["client of one", () => scope({ members: new Set([BIZ[0]]) })], ["client of three", () => scope({ members: new Set([BIZ[3], BIZ[0], BIZ[2]]) })],
  ["client of two, come in through a third", () => scope({ members: new Set([BIZ[3], BIZ[1]]), pin: BIZ[0] })],
  ["guest of a link", () => scope({ only: BIZ[2] })], ["job for no business", () => scope({ none: true })],
  ["someone who hasn't reached a business yet", () => scope({})],
];
type Read = { withIndex(n: string, r?: (q: never) => unknown): Read; order(o: string): Read; filter(f: (q: never) => unknown): Read; collect(): Promise<Row[]>; take(n: number): Promise<Row[]>; first(): Promise<Row | null> } & AsyncIterable<Row>;

test("every narrowed read gives what the guard alone gives, in the same order", async () => {
  const fields = (t: string, i: string) => (schema.tables as never as Record<string, { " indexes"(): Array<{ indexDescriptor: string; fields: string[] }> }>)[t][" indexes"]().find((x) => x.indexDescriptor === i)!.fields;
  const wrong: string[] = [];
  let some = 0, merged = 0;
  for (const [table, twins] of Object.entries(BUSINESS_TWINS)) {
    const db = new BigDb();
    const paths = [...new Set(Object.keys(twins).flatMap((i) => fields(table, i)))];
    for (let n = 0; n < 40; n++) {
      const row = { _id: `${String(rnd(1e6)).padStart(6, "0")}${n};${table}`, _creationTime: n + 1, ...(n % 9 ? { businessId: pick(BIZ) } : {}) } as Row;
      for (const p of paths) if (rnd(6)) { // sometimes left out
        const at = p.split("."), last = at.pop()!;
        let o: Record<string, unknown> = row;
        for (const k of at) o = (o[k] ??= {}) as Record<string, unknown>;
        o[last] = rnd(4);
      }
      db.put(table, row);
    }
    for (const index of [undefined, ...Object.keys(twins)]) for (const [who, of] of CALLERS) for (let n = 0; n < 6; n++) {
      const f = index ? fields(table, index)[0] : "", v = rnd(4), how = pick(["", "eq", "gte", "lt"]), order = pick(["", "asc", "desc"]), end = pick(["collect", "take", "first", "loop"]), only = rnd(3) === 0;
      const read = async (narrow: boolean) => {
        const s = of(), raw = db.db() as never;
        if (!narrow && s.members.size) s.pin ??= "none;businesses" as never;
        const safe = wrapDatabaseReader({} as never, (narrow ? narrowDb(raw, s) : raw) as never, { [table]: { read: async (_: never, d: Row) => allowed(s, d.businessId) } } as never) as never as { query(t: string): Read };
        let q = safe.query(table);
        if (index) q = q.withIndex(index, how ? (b) => (b as never as Record<string, (f: string, v: unknown) => unknown>)[how](f, v) : undefined);
        if (order) q = q.order(order);
        if (only) q = q.filter((b: never) => { const x = b as { lt(a: unknown, b: unknown): unknown; field(p: string): unknown }; return x.lt(x.field("_creationTime"), 25); });
        if (end === "take") return (await q.take(3)).map((d) => d._id);
        if (end === "first") return [(await q.first())?._id];
        if (end === "collect") return (await q.collect()).map((d) => d._id);
        const out: string[] = [];
        for await (const d of q) out.push(d._id);
        return out;
      };
      const plain = await read(false), narrowed = await read(true);
      if (JSON.stringify(plain) !== JSON.stringify(narrowed)) wrong.push(`${table}.${index ?? "-"} ${who} ${how} ${v} ${order} ${end}: ${plain.join()} | ${narrowed.join()}`);
      if (plain.length > 1) { some++; if (/three|third/.test(who)) merged++; }
    }
  }
  expect(wrong.slice(0, 5)).toEqual([]);
  expect(some).toBeGreaterThan(1000);
  expect(merged).toBeGreaterThan(500);
});
