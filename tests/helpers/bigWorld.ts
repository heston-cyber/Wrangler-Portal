// MT2 (Dec 22): a portal with 50 businesses, quick enough to run every page and job over it. convex-test looks through
// every record for every read, so at this size one page would take minutes; this keeps each index's records together
// (as Convex does) and counts what each call reads, against Convex's own limits per call
// (docs.convex.dev/production/state/limits: 32,000 records and 16 MiB read, 4,096 index ranges, 16,000 written).
// tests/mt2Scale.test.ts checks that it answers exactly as convex-test does on a small world.
import { getFunctionName } from "convex/server";
import { compareValues, type Value } from "convex/values";
import schema from "../../convex/schema";
import { BUSINESS_TABLES } from "../../convex/lib/tenancy";
import { watchDb } from "./readWatch";

// Convex also stops a page or change after one second of our own code, and handing it records is most of that. Timed on
// the practice deployment (Dec 22): 16,000 records of about 20 fields took 946 ms to read, which is about 2.85 µs a
// field, and an answer costs about 5.3 µs a field. So `valuesRead` stops at 0.9 s of reading, and `engineMs` adds the answer.
export const LIMITS = { documentsRead: 32_000, bytesRead: 16 * 1024 * 1024, ranges: 4_096, documentsWritten: 16_000, valuesRead: 315_000 };
export type Reads = { [K in keyof typeof LIMITS]: number };
export const values = (x: unknown): number => (x && typeof x === "object" ? Object.values(x).reduce<number>((n, y) => n + values(y), 1) : 1);
export const engineMs = (r: Reads, answer: unknown) => Math.round((r.valuesRead * 2.85 + values(answer) * 5.3) / 1000);
export const over = (r: Reads) => (Object.keys(LIMITS) as Array<keyof Reads>).filter((k) => r[k] > LIMITS[k]).map((k) => `${k} ${r[k].toLocaleString("en-US")} of ${LIMITS[k].toLocaleString("en-US")}`);

export type Row = Record<string, any> & { _id: string; _creationTime: number };
const at = (d: Row, path: string) => path.split(".").reduce<any>((x, k) => (x === undefined || x === null ? undefined : x[k]), d);
const FIELDS = new Map<string, string[]>();
for (const [t, def] of Object.entries((schema as any).tables)) for (const i of (def as any)[" indexes"]()) FIELDS.set(`${t}.${i.indexDescriptor}`, i.fields);
const cmp = (fields: string[]) => (a: Row, b: Row) => {
  for (const f of fields) { const c = compareValues(at(a, f) as Value, at(b, f) as Value); if (c) return c; }
  return a._creationTime - b._creationTime || (a._id < b._id ? -1 : 1);
};
type Step = [op: string, field: string, value: unknown];
type Plan = { index: string | null; steps: Step[]; order: "asc" | "desc"; filters: Array<(q: unknown) => unknown> };
const zero = (): Reads => ({ documentsRead: 0, bytesRead: 0, ranges: 0, documentsWritten: 0, valuesRead: 0 });

export class BigDb {
  docs = new Map<string, Row>();
  private tableOf = new Map<string, string>();
  private tables = new Map<string, Map<string, Row>>();
  private buckets = new Map<string, Map<unknown, Row[]>>(); // "table.index" -> first field's value -> its records, in order
  private whole = new Map<string, Row[]>();
  private sizes = new WeakMap<Row, [bytes: number, values: number]>();
  private clock = 0;
  private made = 0;
  reads: Reads = zero();
  start() { this.reads = zero(); }

  private undo: Array<[table: string, before: Row | undefined, after: Row | undefined]> | null = null;
  /** What the last `trying` changed: the table, the record, and everything it came to hold. */
  changed: string[] = [];
  /** Runs something and then puts every record back as it was. */
  async trying<T>(f: () => Promise<T>): Promise<T> {
    const log: NonNullable<typeof this.undo> = (this.undo = []);
    this.made = 0;
    try { return await f(); }
    finally {
      this.undo = null;
      this.changed = log.map(([t, before, after]) => `${t} ${(after ?? before)!._id} ${after ? JSON.stringify(Object.fromEntries(Object.entries(after).filter(([f]) => f !== "_creationTime").sort(([a], [b]) => (a < b ? -1 : 1)))) : "deleted"}`);
      for (const [t, before, after] of log.reverse()) this.swap(t, after, before);
    }
  }
  put(table: string, d: Row) { this.swap(table, this.docs.get(d._id), d); }
  /** One record out and/or one in, keeping every list already made in order. */
  private swap(table: string, before: Row | undefined, after: Row | undefined) {
    this.undo?.push([table, before, after]);
    let t = this.tables.get(table);
    if (!t) this.tables.set(table, (t = new Map()));
    if (before && !after) { this.docs.delete(before._id); this.tableOf.delete(before._id); t.delete(before._id); }
    if (after) { this.docs.set(after._id, after); this.tableOf.set(after._id, table); t.set(after._id, after); this.clock = Math.max(this.clock, after._creationTime); }
    const fix = (list: Row[], order: (a: Row, b: Row) => number, d: Row, add: boolean) => {
      let lo = 0, hi = list.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (order(list[m], d) < 0) lo = m + 1; else hi = m; }
      if (add) list.splice(lo, 0, d); else if (list[lo] === d) list.splice(lo, 1);
    };
    for (const [key, list] of this.whole) if (key.startsWith(`${table}.`)) {
      const order = cmp(FIELDS.get(key) ?? []);
      if (before) fix(list, order, before, false);
      if (after) fix(list, order, after, true);
    }
    for (const [key, b] of this.buckets) if (key.startsWith(`${table}.`)) {
      const fields = FIELDS.get(key)!, order = cmp(fields);
      if (before) fix(b.get(at(before, fields[0])) ?? [], order, before, false);
      if (after) { const v = at(after, fields[0]); let l = b.get(v); if (!l) b.set(v, (l = [])); fix(l, order, after, true); }
    }
  }
  count(table: string) { return this.tables.get(table)?.size ?? 0; }
  all(table: string) { return [...(this.tables.get(table)?.values() ?? [])]; }
  private touch(d: Row) {
    this.reads.documentsRead++;
    let n = this.sizes.get(d);
    if (n === undefined) this.sizes.set(d, (n = [JSON.stringify(d).length, values(d)]));
    this.reads.bytesRead += n[0];
    this.reads.valuesRead += n[1];
    return d;
  }
  /** The records an index range covers, in the index's order. */
  private range(table: string, index: string | null, steps: Step[]): Row[] {
    this.reads.ranges++;
    const key = `${table}.${index ?? ""}`;
    const fields = index ? FIELDS.get(key) : [];
    if (!fields) throw new Error(`Index ${key} not found.`);
    const one = steps[0]?.[0] === "eq";
    let rows: Row[];
    if (one) {
      if (steps[0][1] !== fields[0]) throw new Error(`Index ${key} starts with ${fields[0]}, not ${steps[0][1]}.`);
      let b = this.buckets.get(key);
      if (!b) {
        this.buckets.set(key, (b = new Map()));
        for (const d of this.tables.get(table)?.values() ?? []) {
          const v = at(d, fields[0]), l = b.get(v);
          if (l) l.push(d); else b.set(v, [d]);
        }
        for (const l of b.values()) l.sort(cmp(fields));
      }
      rows = b.get(steps[0][2]) ?? [];
    } else {
      let w = this.whole.get(key);
      if (!w) this.whole.set(key, (w = this.all(table).sort(cmp(fields))));
      rows = w;
    }
    const rest = one ? steps.slice(1) : steps;
    const meets = (d: Row) => rest.every(([op, f, v]) => {
      if (op === "search") return String(v).toLowerCase().split(/\s+/).filter(Boolean).some((w) => String(at(d, f) ?? "").toLowerCase().split(/\s+/).some((x) => x.startsWith(w)));
      const c = compareValues(at(d, f) as Value, v as Value);
      return op === "eq" ? c === 0 : op === "gt" ? c > 0 : op === "gte" ? c >= 0 : op === "lt" ? c < 0 : c <= 0;
    });
    return rest.length ? rows.filter(meets) : this.undo ? rows.slice() : rows;
  }

  private query(table: string, s: Plan): any {
    const self = this;
    const make = (m: Partial<Plan>) => self.query(table, { ...s, ...m });
    function* rows(): Generator<Row> {
      const all = self.range(table, s.index, s.steps);
      for (let i = 0; i < all.length; i++) {
        const d = self.touch(all[s.order === "desc" ? all.length - 1 - i : i]);
        if (s.filters.every((f) => lit(f(FILTER))(d) === true)) yield structuredClone(d);
      }
    }
    const take = (n: number) => {
      const out: Row[] = [];
      if (n > 0) for (const d of rows()) if (out.push(d) >= n) break;
      return out;
    };
    return {
      withIndex: (index: string, range?: (b: any) => any) => {
        const steps: Step[] = [];
        const b: any = Object.fromEntries(["eq", "gt", "gte", "lt", "lte"].map((op) => [op, (f: string, v: unknown) => { steps.push([op, f, v]); return b; }]));
        range?.(b);
        return make({ index: index === "by_creation_time" ? null : index, steps });
      },
      // As convex-test does it: any word that starts with one of those typed, in the order they were made (Convex ranks them),
      // and only what matches is read.
      withSearchIndex: (_index: string, search: (b: any) => any) => {
        const steps: Step[] = [];
        const b: any = { search: (f: string, v: string) => { steps.push(["search", f, v]); return b; }, eq: (f: string, v: unknown) => { steps.push(["eq", f, v]); return b; } };
        search(b);
        return make({ index: null, steps });
      },
      fullTableScan: () => make({}),
      order: (order: "asc" | "desc") => make({ order }),
      filter: (f: (q: unknown) => unknown) => make({ filters: [...s.filters, f] }),
      collect: async () => [...rows()],
      take: async (n: number) => take(n),
      first: async () => take(1)[0] ?? null,
      unique: async () => {
        const r = take(2);
        if (r.length > 1) throw new Error("unique() query returned more than one result");
        return r[0] ?? null;
      },
      paginate: async ({ cursor, numItems }: { cursor: string | null; numItems: number }) => {
        const all = self.range(table, s.index, s.steps), from = cursor ? Number(cursor) : 0;
        const page = all.slice(from, from + numItems).map((d) => structuredClone(self.touch(d)));
        return { page, continueCursor: String(from + page.length), isDone: from + page.length >= all.length };
      },
      [Symbol.asyncIterator]: async function* () { yield* rows(); },
    };
  }

  /** The database as a function sees it. */
  db(): any {
    const self = this;
    const plain: Plan = { index: null, steps: [], order: "asc", filters: [] };
    const save = (table: string, d: Row) => { self.reads.documentsWritten++; self.put(table, d); };
    return {
      get: async (a: string, b?: string) => {
        const id = b ?? a;
        self.reads.ranges++;
        const d = self.docs.get(id);
        return d && (b === undefined || self.tableOf.get(id) === a) ? structuredClone(self.touch(d)) : null;
      },
      query: (table: string) => self.query(table, plain),
      normalizeId: (table: string, id: string) => (self.tableOf.get(id) === table ? id : null),
      system: { get: async () => null, query: () => self.query("_system", plain) },
      insert: async (table: string, v: Record<string, unknown>) => {
        const d = { ...structuredClone(v), _id: `new${++self.made};${table}`, _creationTime: self.clock + 1 } as unknown as Row;
        save(table, d);
        return d._id;
      },
      patch: async (a: any, b: any, c?: any) => {
        const [id, v] = c === undefined ? [a, b] : [b, c];
        const d = self.docs.get(id);
        if (!d) throw new Error(`patch: ${id} isn't there`);
        const next: Row = { ...d };
        for (const [k, x] of Object.entries(v)) if (x === undefined) delete next[k]; else next[k] = structuredClone(x);
        save(self.tableOf.get(id)!, next);
      },
      replace: async (a: any, b: any, c?: any) => {
        const [id, v] = c === undefined ? [a, b] : [b, c];
        const d = self.docs.get(id);
        if (!d) throw new Error(`replace: ${id} isn't there`);
        save(self.tableOf.get(id)!, { ...structuredClone(v), _id: id, _creationTime: d._creationTime });
      },
      delete: async (a: string, b?: string) => {
        const id = b ?? a, t = self.tableOf.get(id);
        if (!t) throw new Error(`delete: ${id} isn't there`);
        self.reads.documentsWritten++;
        self.swap(t, self.docs.get(id), undefined);
      },
    };
  }
}

// `.filter((q) => q.eq(q.field("x"), 1))`: kept as small functions of the record.
const lit = (v: unknown): ((d: Row) => unknown) => (typeof v === "function" ? (v as (d: Row) => unknown) : () => v);
const two = (f: (c: number) => boolean) => (a: unknown, b: unknown) => (d: Row) => f(compareValues(lit(a)(d) as Value, lit(b)(d) as Value));
const FILTER = {
  field: (p: string) => (d: Row) => at(d, p),
  eq: two((c) => c === 0), neq: two((c) => c !== 0), lt: two((c) => c < 0), lte: two((c) => c <= 0), gt: two((c) => c > 0), gte: two((c) => c >= 0),
  and: (...x: unknown[]) => (d: Row) => x.every((f) => lit(f)(d) === true),
  or: (...x: unknown[]) => (d: Row) => x.some((f) => lit(f)(d) === true),
  not: (x: unknown) => (d: Row) => lit(x)(d) !== true,
};

// ---------- calling the portal's own functions ----------

const modules = import.meta.glob("../../convex/**/*.ts") as Record<string, () => Promise<Record<string, any>>>;
export type CallNote = { name: string; reads: Reads };
type Args = Record<string, unknown>;

/** Calls functions as this login (or as nobody). Every query and mutation, nested ones too, is counted on its own.
 *  `breaks`: the calls that fail, for seeing what a job does then. */
export function caller(db: BigDb, sub: string | null, breaks: (name: string, args: Args) => boolean = () => false) {
  const notes: CallNote[] = [];
  const jobs: Array<{ name: string; args: Args }> = [];
  const auth = { getUserIdentity: async () => (sub ? { subject: sub, issuer: "test", tokenIdentifier: `test|${sub}` } : null) };
  const schedule = async (_when: unknown, ref: unknown, args: Args = {}) => { jobs.push({ name: getFunctionName(ref as never), args }); return "job"; };
  const scheduler = { runAfter: schedule, runAt: schedule, cancel: async () => {} };
  const storage = { getUrl: async () => "https://files.example/x", get: async () => null, delete: async () => {}, store: async () => "file", generateUploadUrl: async () => "https://files.example/up" };
  const run = async (name: string, args: Args = {}): Promise<any> => {
    const [mod, fn] = name.split(":");
    const def = (await modules[`../../convex/${mod}.ts`]())[fn ?? "default"];
    if (!def?._handler) throw new Error(`${name} isn't a function`);
    if (breaks(name, args)) throw new Error(`${name} broke`);
    const nested = (ref: unknown, a?: Args) => run(getFunctionName(ref as never), a);
    const ctx = { auth, storage, scheduler, runQuery: nested, runMutation: nested, runAction: nested };
    if (def.isAction) return def._handler(ctx, args);
    const outer = db.reads;
    db.start();
    try { return await def._handler({ ...ctx, db: watchDb(db.db()) }, args); }
    finally { notes.push({ name, reads: db.reads }); db.reads = outer; }
  };
  return { run, notes, jobs };
}

// ---------- making it big ----------

const OWN = new Set(BUSINESS_TABLES);
/** One of a kind for each business: its connections and settings. */
const ONE = new Set(["sheetKeys", "counters", "dropbox", "wsDropbox", "wsProfile", "calendars", "zoomConnections", "calendarAccounts", "callSettings", "brandKits"]);
const UNIQUE = /token|hash|guid|slug|^key$|accountId|paymentIntent|invoiceId$|subscriptionId$|dropboxFolder|dropboxPath|pathLower|dropboxId/i;
const ADDRESS = /^[^\s@]+@[^\s@]+$/;

/**
 * `seed`: one business's records, by table (tests/matrix.ts makes one of nearly everything). Each business gets copies of
 * them: `size(table, business)` of each, tied to each other as the originals are (the 7th video is in the 7th project).
 * `samePerson`: an email that stays as it is there, for someone in two businesses. `vary` changes a copy (some invoices paid, some documents signed). Business 0 is the original one, and its first copy is the original itself, so ids and links from the seed still work.
 */
export function bigWorld(seed: Record<string, Row[]>, home: string, businesses: number, size: (table: string, business: number) => number, vary: (table: string, i: number) => object = () => ({}), samePerson: (email: string, k: number, i: number) => boolean = () => false): { db: BigDb; ids: string[] } {
  const db = new BigDb();
  const mine: Array<[string, Row]> = [];
  const tableOf = new Map<string, string>();
  for (const [t, rows] of Object.entries(seed)) for (const d of rows) {
    if (OWN.has(t) ? d.businessId === home : t === "wsEvents") { mine.push([t, d]); tableOf.set(d._id, t); }
    else db.put(t, d);
  }
  const n = (t: string, k: number) => (ONE.has(t) ? 1 : Math.max(1, size(t, k)));
  const base = seed.businesses.find((b) => b._id === home)!;
  const ids = [home];
  for (let k = 1; k < businesses; k++) {
    const id = `biz${k};businesses`, email = `boss@biz${k}.example`;
    ids.push(id);
    db.put("businesses", { ...base, _id: id, slug: `biz-${k}`, name: `Business ${k}`, protected: undefined, legacy: undefined, createdAt: k } as Row);
    db.put("users", { _id: `boss${k};users`, _creationTime: k, email, name: `Boss ${k}`, role: "owner" });
    db.put("memberships", { _id: `ms${k};memberships`, _creationTime: k, businessId: id, email, userId: `boss${k};users`, role: "owner", createdAt: k });
  }
  const people = new Set(seed.users.map((u) => u._id));
  const idFor = (orig: string, k: number, i: number) => {
    const j = i % n(tableOf.get(orig)!, k);
    return k === 0 && j === 0 ? orig : `${orig}~${k}~${j}`;
  };
  let table = ""; // the one being copied: only a document's and a video's number count up (a version's is its own)
  const copy = (x: any, k: number, i: number, field = ""): any => {
    if (typeof x === "string") {
      if (x === home) return ids[k];
      if (tableOf.has(x)) return idFor(x, k, i);
      if (k && people.has(x)) return `boss${k};users`; // "by" someone: another business's own person
      if (k === 0 && i === 0) return x;
      if (ADDRESS.test(x)) return samePerson(x, k, i) ? x : `${k}.${i}.${x}`;
      return UNIQUE.test(field) ? `${x}~${k}~${i}` : x;
    }
    if (typeof x === "number") return field === "order" || (field === "number" && /^(wsDocuments|videos)$/.test(table)) ? x + i : x;
    if (Array.isArray(x)) return x.map((y) => copy(y, k, i, field));
    if (x && typeof x === "object" && Object.getPrototypeOf(x) === Object.prototype) return Object.fromEntries(Object.entries(x).map(([f, y]) => [f, copy(y, k, i, f)]));
    return x;
  };
  let clock = 1_700_000_000_000;
  const most = Math.max(...mine.map(([t]) => n(t, 0)), ...mine.map(([t]) => (businesses > 1 ? n(t, 1) : 0)));
  // Every business's records arrive mixed together, as they would: the first of each, then the second of each…
  for (let i = 0; i < most; i++) for (let k = 0; k < businesses; k++) for (const [t, d] of mine) {
    if (i >= n(t, k)) continue;
    table = t;
    const { _creationTime: _c, ...rest } = d;
    db.put(t, { ...copy(rest, k, i), ...vary(t, i), _id: idFor(d._id, k, i), _creationTime: k === 0 && i === 0 ? d._creationTime : ++clock });
  }
  return { db, ids };
}
