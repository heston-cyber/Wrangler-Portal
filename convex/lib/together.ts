// Wrangler Portal, MT2 (Dec 22): pages that list everything a business has.
//
// A list of projects that looks up each project's videos, then each video's versions, asks the database once per row.
// Convex allows about 4,000 asks in one call, so such a page stopped working at a couple of thousand rows. For a long
// list these read each related table once, for the whole business, and hand out each row's share of it; for a short
// one they ask per row as before, so a small business (or an editor on three projects) reads no more than it needs.
// Both give the same records in the same order. Only through the guarded ctx (lib/functions.ts): that is what makes
// "the whole table" mean this business's.
import type { QueryCtx } from "../_generated/server";
import type { DataModel, Doc, Id } from "../_generated/dataModel";
import { BUSINESS_TABLES } from "./tenancy";

/** Rows from which one read of the related table is better than an ask per row. */
export const MANY = 200;

type Table = keyof DataModel & string;
type Ctx = Pick<QueryCtx, "db">;
type AnyQuery = { withIndex: (i: string, r: (q: { eq: (f: string, v: unknown) => unknown }) => unknown) => AnyQuery; collect: () => Promise<Array<Record<string, unknown>>> };

/**
 * The records of `table` that belong to a row: `index` starts with `field`, the row's id (or email). In the order they
 * were made. `rows` is how many rows the page will ask for. `only`: a long list's read of just the part of the table the
 * page can use (the ones in one status, say), when the rest of it would only be dropped.
 */
export async function belonging<T extends Table>(ctx: Ctx, table: T, index: string, field: string, rows: number, only?: { index: string; field: string; is: string }): Promise<(key: string) => Promise<Doc<T>[]>> {
  const q = () => ctx.db.query(table as never) as unknown as AnyQuery;
  const inOrder = (l: Doc<T>[]) => l.sort((a, b) => a._creationTime - b._creationTime);
  if (rows <= MANY || !BUSINESS_TABLES.includes(table as never)) return async (key) => inOrder(await q().withIndex(index, (r) => r.eq(field, key)).collect() as unknown as Doc<T>[]);
  const by = new Map<unknown, Doc<T>[]>();
  for (const d of await (only ? q().withIndex(only.index, (r) => r.eq(only.field, only.is)) : q()).collect() as unknown as Doc<T>[]) {
    const k = (d as Record<string, unknown>)[field], l = by.get(k);
    if (l) l.push(d); else by.set(k, [d]);
  }
  return async (key) => [...(by.get(key) ?? [])];
}

/**
 * The same ctx for reading only, where a record already fetched isn't fetched again, and (for a long list) the named
 * tables are read once up front. For helpers that look up a row's project, client or shoot by its id.
 */
export async function recalling<C extends Ctx>(ctx: C, tables: Table[], rows: number): Promise<C> {
  const held = new Map<string, Promise<unknown> | unknown>();
  if (rows > MANY) for (const t of tables) for (const d of await ctx.db.query(t as never).collect() as Array<{ _id: string }>) held.set(d._id, d);
  const get = (id: Id<Table>) => {
    if (!held.has(id)) held.set(id, ctx.db.get(id));
    return Promise.resolve(held.get(id));
  };
  const db = new Proxy(ctx.db, { get: (target, prop, receiver) => {
    if (prop === "get") return get;
    const v = Reflect.get(target, prop, receiver) as unknown;
    return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
  } });
  return { ...ctx, db };
}
