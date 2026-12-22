// MT2 (Dec 22): notices every read that covers more than one business's records, and the line that made it.
// tests/setup.ts puts it under every Convex function the tests run, below the guard, so it sees what is really asked of
// the database: a list the guard narrowed to one business is fine, the same list with nothing to narrow it is not.
import schema from "../../convex/schema";
import { BUSINESS_TABLES, BUSINESS_TWINS } from "../../convex/lib/tenancy";

export type WideRead = { table: string; how: string; at: string };
const TABLES = new Set([...BUSINESS_TABLES, "wsEvents", "memberships", "users"]);
const seen = new Map<string, WideRead>();
export const wideReads = () => [...seen.values()];
export const forgetWideReads = () => seen.clear();

const OWN = /lib\/(narrow|functions)\.ts/;
/** The app line that asked, from the call stack: "work.ts:209" (and what called it, when that is a shared helper). */
function askedFrom(): string {
  const lines = (new Error().stack ?? "").split("\n").map((l) => /\/convex\/((?!_generated)[\w/.-]+\.ts):(\d+)/.exec(l)).filter((m): m is RegExpExecArray => !!m && !OWN.test(m[1]));
  const at = lines.map((m) => `${m[1]}:${m[2]}`);
  return at.length ? [at[0], ...(at[0].startsWith("lib/") ? at.slice(1, 2) : [])].join(" < ") : "?";
}
function note(table: string, how: string) {
  const at = askedFrom();
  seen.set(`${at} ${table} ${how}`, { table, how, at });
}

// A field that names one person or one record: an id, an email, a token, an outside service's id.
export const ONE_PERSONS_OR_RECORDS = /^(businessId|email|assigneeEmail|billTo\.email|token|tokenHash|linkToken|payToken|share\.token|link\.token|hash|key|who|kind|dropboxId|dbxId|bunnyGuid|final\.sha256|stripe\.\w+)$/;
type Shape = { tableName: string; documentType: { value: Record<string, { fieldType: { type: string } }> } };
const shapes = new Map((JSON.parse((schema as never as { export(): string }).export()).tables as Shape[]).map((t) => [t.tableName, t.documentType.value]));
export const narrows = (table: string, field: string) => ONE_PERSONS_OR_RECORDS.test(field) || shapes.get(table)?.[field]?.fieldType.type === "id";

type Any = Record<string | symbol, unknown>;
/** Follows one query to where it runs. `narrow` once an index range starts from a value. */
function watchQuery(q: Any, table: string, how: string | null): Any {
  return new Proxy(q, {
    get(target, prop) {
      const v = target[prop];
      if (typeof v !== "function") return v;
      const f = v.bind(target) as (...a: unknown[]) => unknown;
      if (prop === "withIndex") return (name: string, range?: (b: unknown) => unknown) => {
        let kind: string | null = `every record, by ${name}`;
        // An index that has a twin spans businesses, whatever its field is called (counters by key).
        const onePersons = (field: string) => narrows(table, field) && !BUSINESS_TWINS[table]?.[name];
        // eq on the index's first field is one person's or record's rows when that field names one; on anything else (a
        // status, a date), and for a range, it runs across every business.
        const spy = (b: Any): Any => new Proxy(b, { get: (t, p) => {
          const step = t[p] as (...x: unknown[]) => Any;
          if (typeof step !== "function" || !["eq", "gt", "gte", "lt", "lte"].includes(String(p))) return typeof step === "function" ? step.bind(t) : step;
          return (...x: unknown[]) => { if (kind?.startsWith("every")) kind = p === "eq" && onePersons(String(x[0])) ? null : p === "eq" ? `${name} = ${String(x[1])}` : `a range of ${name}`; return spy(step.apply(t, x)); };
        } });
        const own = range ? (b: Any) => range(spy(b)) : undefined;
        const next = f(name, own) as Any; // runs the range, which settles `kind`
        return watchQuery(next, table, kind);
      };
      if (prop === "withSearchIndex") return (...a: unknown[]) => watchQuery(f(...a) as Any, table, null);
      if (prop === "order" || prop === "filter" || prop === "fullTableScan") return (...a: unknown[]) => watchQuery(f(...a) as Any, table, how);
      // One page at a time is how a job may walk a whole table.
      if (how && (prop === "collect" || prop === "take" || prop === "first" || prop === "unique" || prop === Symbol.asyncIterator)) note(table, how);
      return f;
    },
  });
}
export function watchDb<D extends object>(db: D): D {
  return new Proxy(db, {
    get(target, prop) {
      const v = (target as Any)[prop];
      if (prop === "query") return (table: string) => { const q = (v as (t: string) => Any).call(target, table); return TABLES.has(table) ? watchQuery(q, table, "every record") : q; };
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

type Def = { handler: (ctx: { db: object }, args: unknown) => unknown } | ((ctx: { db: object }, args: unknown) => unknown);
const WATCHED = Symbol("watched"); // a function run inside another (the connector acting for the owner) is already watched below its guard
/** A query or mutation builder whose functions get the watched database. */
export const watching = <B extends (d: never) => unknown>(build: B): B => ((def: Def) => {
  const run = typeof def === "function" ? def : def.handler;
  const handler = (ctx: { db: object }, args: unknown) => run(ctx.db && !(WATCHED in ctx) ? { ...ctx, db: watchDb(ctx.db), [WATCHED]: true } : ctx, args);
  return build((typeof def === "function" ? handler : { ...def, handler }) as never);
}) as unknown as B;
