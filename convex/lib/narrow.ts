// Wrangler Portal, MT2 (Heston, Dec 22): each business's reads start from its own records.
//
// The guard (lib/functions.ts) checks every record a call reads against the caller's business. Before MT2 a list with
// no index read every business's records and dropped the others, so one business's pages slowed down (and at 32,000
// records failed) because of how many businesses the portal had. This sits under the guard and turns such a read into
// one of the caller's business only, through an index that starts with businessId:
//   - no index (`db.query("projects").collect()`): the table's "by_business", which keeps creation order, so the same
//     records come back in the same order;
//   - an index that isn't tied to one record or person (by_updated, by_date, by_status …; BUSINESS_TWINS in
//     lib/tenancy.ts): its twin, the same fields after businessId, so again the same order.
// It only makes reads smaller. The guard's record-by-record check stays on top of it and decides what is visible.
import type { GenericDatabaseReader } from "convex/server";
import { compareValues, type Value } from "convex/values";
import schema from "../schema";
import type { DataModel, Id } from "../_generated/dataModel";
import { BUSINESS_TABLES, BUSINESS_TWINS, businessIndexOf } from "./tenancy";
import { allowed, type Scope } from "./scope";

type Biz = Id<"businesses">;
type Row = { _id: string; _creationTime: number; businessId?: Biz };
/** The part of Convex's query object used here (every stage has the same methods). */
type Q = {
  withIndex: (name: string, range?: (q: never) => unknown) => Q;
  withSearchIndex: (name: string, search: (q: never) => unknown) => Q;
  fullTableScan: () => Q;
  order: (o: "asc" | "desc") => Q;
  filter: (f: (q: never) => unknown) => Q;
  collect: () => Promise<Row[]>;
  take: (n: number) => Promise<Row[]>;
  first: () => Promise<Row | null>;
  unique: () => Promise<Row | null>;
  paginate: (o: { numItems: number; cursor: string | null }) => Promise<unknown>;
  [Symbol.asyncIterator]: () => AsyncIterator<Row>;
};
type Steps = { index?: string; range?: (q: never) => unknown; order?: "asc" | "desc"; filters: Array<(q: never) => unknown> };

const TABLES = new Set(BUSINESS_TABLES);

/** The one index that gives this read for one business, or null when it must stay as written. */
function twinOf(table: string, index: string | undefined): string | null {
  if (!index) return businessIndexOf(table);
  return BUSINESS_TWINS[table]?.[index] ?? null;
}

/** An index's fields, from the schema. */
function fieldsOf(table: string, index: string): string[] {
  const t = (schema.tables as unknown as Record<string, { " indexes"(): Array<{ indexDescriptor: string; fields: string[] }> }>)[table];
  return t[" indexes"]().find((i) => i.indexDescriptor === index)?.fields ?? [];
}
const valueAt = (row: Row, path: string) => path.split(".").reduce<unknown>((x, k) => (x as Record<string, unknown> | undefined)?.[k], row) as Value | undefined;

/** The businesses a read can be narrowed to, or null when the caller hasn't reached one yet. */
function reach(scope: Scope): Biz[] | null {
  if (scope.none) return [];
  if (scope.isOwner || scope.isTeam) return scope.owner ? [scope.owner] : [];
  if (scope.only) return [scope.only];
  const all = new Set([...scope.members, ...(scope.pin ? [scope.pin] : [])]) as Set<Biz>;
  return all.size ? [...all] : null;
}

/**
 * A query whose start is chosen when it runs, not when it is written: which business a guest is acting for can be
 * settled in between (the share or link they came through).
 */
class NarrowQuery implements Q {
  constructor(private db: { query: (t: string) => Q }, private table: string, private scope: Scope, private s: Steps = { filters: [] }) {}

  private with(s: Partial<Steps>) { return new NarrowQuery(this.db, this.table, this.scope, { ...this.s, ...s }); }
  withIndex(index: string, range?: (q: never) => unknown) { return this.with({ index, range }); }
  order(order: "asc" | "desc") { return this.with({ order }); }
  filter(f: (q: never) => unknown) { return this.with({ filters: [...this.s.filters, f] }); }
  fullTableScan() { return this.with({}); }
  // A search ranks its results; a twin can't give that order. Search indexes name the business in their own filter.
  withSearchIndex(name: string, search: (q: never) => unknown) { return this.db.query(this.table).withSearchIndex(name, search); }

  private finish(q: Q): Q {
    if (this.s.order) q = q.order(this.s.order);
    for (const f of this.s.filters) q = q.filter(f);
    return q;
  }
  /** Exactly what was written, over every business. */
  private asWritten(): Q {
    const q = this.db.query(this.table);
    return this.finish(this.s.index ? q.withIndex(this.s.index, this.s.range) : q);
  }
  private of(twin: string, b: Biz): Q {
    const { range } = this.s;
    return this.finish(this.db.query(this.table).withIndex(twin, ((q: { eq: (f: string, v: unknown) => never }) => {
      const own = q.eq("businessId", b);
      return range ? range(own) : own;
    }) as (q: never) => unknown));
  }
  /** One query per business this read covers, or null to run it as written. A lookup by a person or a record (an email,
   *  a token) has no twin, so it stays as written: it may be how a client reaches another business. */
  private parts(): Q[] | null {
    const twin = twinOf(this.table, this.s.index);
    const biz = twin && reach(this.scope);
    if (!twin || !biz) return null;
    return biz.map((b) => this.of(twin, b));
  }
  /** Someone who hasn't reached a business yet acts for the one of the first record they read (the guard's rule), so
   *  find that record first; the read is then that business's. */
  private async settle(): Promise<void> {
    if (this.s.index || reach(this.scope)) return;
    for await (const row of this.asWritten() as AsyncIterable<Row>) if (allowed(this.scope, row.businessId)) return;
  }
  /** The index's own order: its fields, then when the record was made. */
  private before = (a: Row, b: Row) => {
    let c = 0;
    for (const f of this.s.index ? fieldsOf(this.table, this.s.index) : []) if ((c = compareValues(valueAt(a, f), valueAt(b, f)))) break;
    return (c || a._creationTime - b._creationTime || (a._id < b._id ? -1 : 1)) * (this.s.order === "desc" ? -1 : 1);
  };

  async collect(): Promise<Row[]> {
    if (!reach(this.scope)) await this.settle();
    const parts = this.parts();
    if (!parts) return this.asWritten().collect();
    if (parts.length === 1) return parts[0].collect();
    return (await Promise.all(parts.map((p) => p.collect()))).flat().sort(this.before);
  }
  async paginate(o: { numItems: number; cursor: string | null }) {
    const parts = this.parts();
    // Several businesses can't share one page cursor; that read stays as written (the guard still drops the others).
    return parts?.length === 1 ? parts[0].paginate(o) : this.asWritten().paginate(o);
  }
  async take(n: number): Promise<Row[]> {
    const out: Row[] = [];
    if (n > 0) for await (const row of this) if (out.push(row) >= n) break;
    return out;
  }
  async first(): Promise<Row | null> { return (await this.take(1))[0] ?? null; }
  async unique(): Promise<Row | null> {
    const two = await this.take(2);
    if (two.length > 1) throw new Error(`unique() query returned more than one result from table ${this.table}:\n [${two[0]._id}, ${two[1]._id}, ...]`);
    return two[0] ?? null;
  }
  [Symbol.asyncIterator](): AsyncIterator<Row> { return this.rows(); }

  private async *rows(): AsyncGenerator<Row, void> {
    if (!reach(this.scope)) await this.settle();
    const parts = this.parts();
    if (!parts || parts.length === 1) { yield* (parts?.[0] ?? this.asWritten()) as AsyncIterable<Row>; return; }
    // Several businesses: always the earliest (or latest) of what each has next.
    const its = parts.map((p) => p[Symbol.asyncIterator]());
    try {
      const next = await Promise.all(its.map(async (i) => { const r = await i.next(); return r.done ? null : r.value; }));
      for (;;) {
        let at = -1;
        next.forEach((r, i) => { if (r && (at < 0 || this.before(r, next[at]!) < 0)) at = i; });
        if (at < 0) return;
        yield next[at]!;
        const r = await its[at].next();
        next[at] = r.done ? null : r.value;
      }
    } finally {
      await Promise.all(its.map((i) => i.return?.()));
    }
  }
}

/** The same database, with reads of business tables starting from the caller's business. */
export function narrowDb<D extends GenericDatabaseReader<DataModel>>(db: D, scope: Scope): D {
  const query = (table: string) => (TABLES.has(table) ? new NarrowQuery(db as never, table, scope) : db.query(table as never));
  return new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "query") return query;
      const v = Reflect.get(target, prop, receiver) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}
