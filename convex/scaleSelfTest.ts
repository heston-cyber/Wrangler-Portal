// TEMPORARY (MT2, Dec 22): how long Convex's new engine takes for the kinds of work our pages do. Runs on the practice
// deployment only; prints times and counts. Removed right after.
import { internalAction, internalQuery } from "./lib/functions";
import { anyApi as internal } from "convex/server";
import { v, convexToJson, jsonToConvex, type JSONValue } from "convex/values";

const doc = (i: number) => ({ _id: `id${i}`, _creationTime: 1e12 + i, businessId: "b1", projectId: `p${i % 500}`, title: `Harbor Coffee ${i}`, number: i, status: i % 3 ? "ready" : "failed", createdAt: 1e12 + i, updatedAt: 1e12 + i, due: "2026-12-22", audience: "team", assignee: { name: "Sam", at: i }, checklist: [{ id: "a", done: true, text: "one" }, { id: "b", done: false, text: "two" }], notes: "x".repeat(400) });
const allow = async (d: { businessId?: string }) => d.businessId === "b1";

export const inQuery = internalQuery({
  args: { kind: v.string(), n: v.number() },
  handler: async (_ctx, { kind, n }) => {
    let out = 0;
    if (kind === "convert") { const s = JSON.stringify(doc(1)); for (let i = 0; i < n; i++) out += Object.keys(jsonToConvex(JSON.parse(s)) as object).length; }
    return out;
  },
});

export const speedSelfTest = internalAction({
  args: {},
  handler: async (ctx) => {
    const t: Record<string, number | string> = {};
    const time = async (name: string, f: () => unknown) => { const a = Date.now(); await f(); t[name] = Date.now() - a; };
    await time("loop 5M", () => { let x = 1; for (let i = 0; i < 5e6; i++) x = (x * 31 + i) | 0; return x; });
    const texts = Array.from({ length: 5000 }, (_, i) => JSON.stringify(doc(i)));
    let docs: Array<ReturnType<typeof doc>> = [];
    await time("parse 5000", () => texts.map((s) => JSON.parse(s)));
    await time("parse+convert 5000", () => { docs = texts.map((s) => jsonToConvex(JSON.parse(s))) as never; });
    await time("guard 5000", async () => { for (const d of docs) await allow(d); });
    await time("filter 2000x2000", () => { let k = 0; for (let i = 0; i < 2000; i++) k += docs.slice(0, 2000).filter((d) => d.projectId === docs[i].projectId).length; return k; });
    await time("map group 5000", () => { const m = new Map<string, unknown[]>(); for (const d of docs) { const l = m.get(d.projectId); if (l) l.push(d); else m.set(d.projectId, [d]); } });
    await time("sort 5000", () => [...docs].sort((a, b) => a.title.localeCompare(b.title)));
    await time("sort dates 5000", () => [...docs].sort((a, b) => b.updatedAt - a.updatedAt));
    await time("Intl 500", () => { for (let i = 0; i < 500; i++) new Date(1e12 + i * 1e7).toLocaleDateString("en-US", { timeZone: "America/Chicago" }); });
    await time("answer 2000", () => JSON.stringify(convexToJson(docs.slice(0, 2000) as never) as JSONValue));
    for (const [kind, n] of [["convert", 2000], ["convert", 8000], ["convert", 16000], ["convert", 32000]] as const) {
      const a = Date.now();
      try { const k = await ctx.runQuery(internal.scaleSelfTest.inQuery, { kind, n }); t[`query ${kind} ${n}`] = `${Date.now() - a} (${k})`; } catch (e) { t[`query ${kind} ${n}`] = `${Date.now() - a} failed: ${String((e as Error).message).slice(0, 90)}`; }
    }
    return t;
  },
});
