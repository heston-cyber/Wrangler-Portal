// MT2 (Dec 22), T2.6: the check in tests/setup.ts that catches a read across every business, and the indexes the guard
// narrows with (convex/lib/narrow.ts). A new table, index or read that breaks either fails here or in the file that ran it.
import { readFileSync } from "node:fs";
import { afterEach, expect, test } from "vitest";
import schema from "../convex/schema";
import { BUSINESS_TABLES, BUSINESS_TWINS, businessIndexOf } from "../convex/lib/tenancy";
import { forgetWideReads, narrows, watchDb, wideReads } from "./helpers/readWatch";
import { ALLOWED, notAllowed } from "./helpers/wideReads";

type Table = { tableName: string; indexes: Array<{ indexDescriptor: string; fields: string[] }>; documentType: { value: Record<string, { fieldType: { type: string } }> } };
const tables = (JSON.parse((schema as never as { export(): string }).export()).tables as Table[]).filter((t) => BUSINESS_TABLES.includes(t.tableName));
afterEach(forgetWideReads);

test("every business table has an index on its business alone, so a list keeps the order it was made in", () => {
  expect(tables).toHaveLength(BUSINESS_TABLES.length);
  for (const t of tables) expect([t.tableName, t.indexes.find((i) => i.indexDescriptor === businessIndexOf(t.tableName))?.fields]).toEqual([t.tableName, ["businessId"]]);
});

test("every twin is its index with the business in front, so the same records come back in the same order", () => {
  for (const [table, twins] of Object.entries(BUSINESS_TWINS)) for (const [index, twin] of Object.entries(twins)) {
    const fields = (name: string) => tables.find((t) => t.tableName === table)?.indexes.find((i) => i.indexDescriptor === name)?.fields;
    expect(fields(index), `${table}.${index}`).toBeDefined();
    expect([table, index, fields(twin)]).toEqual([table, index, ["businessId", ...fields(index)!]]);
  }
});

// Indexes with no twin are ones that find one person's or one record's rows (readWatch.ts `narrows`), or a job's
// batch of what's due. Anything else (a date, a status, a name) spans every business and needs a twin.
const FOR_JOBS = ["tasks.by_remind", "projects.by_remind", "todoLists.by_completed", "dataExports.by_expires", "bellItems.by_at", "transcripts.by_status",
  "posts.by_send", "posts.by_remind", "postSends.by_next"]; // MK4: the minute-by-minute posting job
test("an index that spans every business has a twin", () => {
  const missing = tables.flatMap((t) => t.indexes.filter((i) => {
    return !narrows(t.tableName, i.fields[0]) && !BUSINESS_TWINS[t.tableName]?.[i.indexDescriptor] && !FOR_JOBS.includes(`${t.tableName}.${i.indexDescriptor}`);
  }).map((i) => `${t.tableName}.${i.indexDescriptor}`));
  expect(missing).toEqual([]);
});

test("the check catches a read across every business, and lets one business's through", async () => {
  const q = { withIndex: (_: string, r?: (b: unknown) => unknown) => { r?.(b); return q; }, order: () => q, collect: async () => [], take: async () => [], first: async () => null, paginate: async () => ({}) };
  type B = { eq(f?: string, v?: unknown): B; gt(): B; lt(): B };
  const b: B = { eq: () => b, gt: () => b, lt: () => b };
  type Q = { withIndex(n: string, r?: (x: B) => unknown): Q; order(o: string): Q; collect(): Promise<unknown>; take(n: number): Promise<unknown>; paginate(o: object): Promise<unknown> };
  const db = watchDb({ query: () => q }) as unknown as { query(t: string): Q };
  await db.query("tasks").withIndex("by_business", (x) => x.eq("businessId", "b")).collect();
  await db.query("tasks").withIndex("by_project", (x) => x.eq("projectId", "p").gt()).order("desc").take(5);
  await db.query("tasks").paginate({}); // a job walking the table page by page
  await db.query("businesses").collect(); // not one business's
  expect(wideReads()).toEqual([]);
  await db.query("tasks").collect();
  await db.query("tasks").withIndex("by_order").collect();
  await db.query("tasks").withIndex("by_remind", (x) => x.lt()).order("desc").take(5);
  await db.query("pendingActions").withIndex("by_status", (x) => x.eq("status", "running").gt()).collect();
  expect(wideReads().map((r) => [r.table, r.how])).toEqual([["tasks", "every record"], ["tasks", "every record, by by_order"], ["tasks", "a range of by_remind"], ["pendingActions", "by_status = running"]]);
});

test("a read is allowed only by its own line on the list, and every line on the list is still in the code", () => {
  const read = { table: "tasks", how: "every record", at: "work.ts:3" };
  expect(notAllowed([read], () => '  const t = await ctx.db.query("tasks").collect();')).toEqual(['convex/work.ts:3 tasks (every record): const t = await ctx.db.query("tasks").collect();']);
  const [file, line] = ALLOWED[0];
  expect(notAllowed([{ ...read, at: `${file}:9` }], () => line)).toEqual([]);
  expect(notAllowed([{ ...read, at: "work.ts:9" }], () => line)).toHaveLength(1);
  for (const [f, has] of ALLOWED) expect([f, readFileSync(`convex/${f}`, "utf8").includes(has)]).toEqual([f, true]);
});
