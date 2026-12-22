// Budget (B2): bringing a bank's file in. The browser reads the file (lib/bankFile.ts) and sends only its lines; each is
// checked again here. One import is one step: every line of it, or none.
//
//   - A line that's already there is skipped (planImport says how it knows). One typed in by hand is filled in.
//   - A line for exactly the amount of one payment WP already counts, near its day, is paired with it, when nothing else
//     fits either of them. Everything less certain is only suggested.
//   - A rule files a line that isn't paired. Anything else waits to be sorted, and counts nowhere until it is.
//   - An import can be undone, which takes out exactly what it brought in.
import { v, ConvexError } from "convex/values";
import { mutation, query } from "./lib/functions";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { requireAll } from "./lib/access";
import { audit } from "./lib/audit";
import { deleteFile } from "./lib/fileOwners";
import { MAX_CENTS, mustAccount, mustCategory, one, takenIn, PAIR_DAYS } from "./budget";
import { catsOf, entriesIn, liveLines, type Entry } from "./lib/budgetRead";
import { MAX_IMPORT, importKeys, planImport, windowOf, type FileRow, type Have } from "./lib/bankFile";
import { addDays, cleanPayee, isDay, isUnsorted, ruleFor, surePairs } from "./lib/money";

const rowV = v.object({ day: v.string(), cents: v.number(), text: v.string(), fit: v.optional(v.string()) });

function checked(rows: Array<{ day: string; cents: number; text: string; fit?: string }>): FileRow[] {
  if (!rows.length) throw new ConvexError("There's nothing in that file to bring in.");
  if (rows.length > MAX_IMPORT) throw new ConvexError(`That's ${rows.length.toLocaleString("en-US")} transactions. WP brings in up to ${MAX_IMPORT.toLocaleString("en-US")} at a time, so pick a shorter range.`);
  const soon = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  return rows.map((r) => {
    if (!isDay(r.day) || r.day > soon) throw new ConvexError("One of the dates in that file isn't right, so nothing was brought in.");
    if (!Number.isInteger(r.cents) || !r.cents || Math.abs(r.cents) > MAX_CENTS) throw new ConvexError("One of the amounts in that file isn't right, so nothing was brought in.");
    const fit = r.fit ? one(r.fit, 160) : "";
    return { day: r.day, cents: r.cents, text: one(r.text, 200) || "No description", ...(fit ? { fit } : {}) };
  });
}
/** This account's lines on those days (taken-out ones too: they stay out), and typed ones on no account. */
async function haves(ctx: MutationCtx | Parameters<typeof entriesIn>[0], accountId: Id<"moneyAccounts">, rows: FileRow[]): Promise<Have[]> {
  const w = windowOf(rows);
  const mine = await ctx.db.query("moneyEntries").withIndex("by_account", (q) => q.eq("accountId", accountId).gte("day", w.from).lte("day", w.to)).collect();
  const loose = (await entriesIn(ctx, w.from, w.to)).filter((e) => !e.accountId && e.source === "hand" && !e.importKey);
  return [...mine, ...loose].map((e: Entry) => ({ id: e._id, day: e.day, cents: e.cents, hand: e.source === "hand" && !e.gone, ...(e.importKey ? { key: e.importKey } : {}) }));
}

/** What an import would do, before it's done. */
export const preview = query({
  args: { accountId: v.string(), rows: v.array(rowV) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    const id = ctx.db.normalizeId("moneyAccounts", a.accountId);
    if (!id || !(await ctx.db.get(id))) return null;
    const rows = checked(a.rows), plan = planImport(rows, await haves(ctx, id, rows));
    return { add: plan.add.length, fill: plan.fill.length, skip: plan.dup.length };
  },
});

export const bringIn = mutation({
  args: { accountId: v.string(), fileName: v.string(), rows: v.array(rowV), tz: v.string() },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "budget");
    const account = await mustAccount(ctx, a.accountId), rows = checked(a.rows), keys = importKeys(rows);
    const plan = planImport(rows, await haves(ctx, account._id, rows));
    const days = rows.map((r) => r.day).sort(), now = Date.now(), by = me.name?.trim() || me.email;
    if (!plan.add.length && !plan.fill.length) return { added: 0, filled: 0, skipped: plan.dup.length, sorted: 0, paired: 0, importId: null };
    const importId = await ctx.db.insert("moneyImports", { accountId: account._id, fileName: one(a.fileName, 120) || "Bank file", from: days[0], to: days[days.length - 1], added: plan.add.length, filled: plan.fill.length, skipped: plan.dup.length, createdBy: by, createdAt: now });
    const { map } = await catsOf(ctx), rules = (await ctx.db.query("moneyRules").collect()).filter((r) => map.has(r.category));

    // Payments near these days that no line is paired with yet (a pair is never more than PAIR_DAYS apart). A sure match
    // goes before a rule: a rule that files "Zelle" under income would count an invoice's payment a second time.
    const w = windowOf(rows), taken = await takenIn(ctx, addDays(w.from, -PAIR_DAYS), addDays(w.to, PAIR_DAYS));
    const free = (await liveLines(ctx, a.tz)).filter((l) => l.cents && l.day >= addDays(w.from, -10) && l.day <= w.to && !taken.has(l.key));
    const pairs = surePairs(plan.add.map((i) => ({ id: String(i), ...rows[i] })), free);

    let sorted = 0;
    for (const i of plan.add) {
      const r = rows[i], key = pairs.get(String(i)), u = key ? null : ruleFor(r.text, rules);
      if (u) sorted++;
      await ctx.db.insert("moneyEntries", {
        accountId: account._id, day: r.day, cents: r.cents, payee: u?.payee ?? cleanPayee(r.text), bankText: r.text, source: "file", importId, importKey: keys[i], createdBy: by, createdAt: now - i, updatedAt: now,
        ...(u ? { category: u.category } : key ? { pair: { keys: [key], feeCents: 0 } } : {}),
      });
    }
    for (const f of plan.fill) await ctx.db.patch(f.id as Id<"moneyEntries">, { accountId: account._id, bankText: rows[f.row].text, importId, importKey: keys[f.row], updatedAt: now });
    await audit(ctx, { kind: "settings", text: `brought in ${plan.add.length + plan.fill.length} transactions for ${account.name}`, where: "Budget", link: "/budget/transactions" });
    return { added: plan.add.length, filled: plan.fill.length, skipped: plan.dup.length, sorted, paired: pairs.size, importId };
  },
});

export const imports = query({
  args: {},
  handler: async (ctx) => {
    await requireAll(ctx, "budget");
    const accounts = new Map((await ctx.db.query("moneyAccounts").collect()).map((x) => [x._id as string, x.name]));
    return (await ctx.db.query("moneyImports").order("desc").take(50)).map((i) => ({ _id: i._id, account: accounts.get(i.accountId) ?? "An account", fileName: i.fileName, from: i.from, to: i.to, added: i.added, filled: i.filled, skipped: i.skipped, by: i.createdBy, at: i.createdAt }));
  },
});

/** Undo an import: its lines go, with what was done to them since. Typed lines it filled in go back to being typed. */
export const undo = mutation({
  args: { id: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    const id = ctx.db.normalizeId("moneyImports", a.id), m = id ? await ctx.db.get(id) : null;
    if (!m || !id) return 0;
    let n = 0;
    for (const e of await ctx.db.query("moneyEntries").withIndex("by_import", (q) => q.eq("importId", id)).collect()) {
      if (e.source === "hand" && !e.gone) await ctx.db.patch(e._id, { importId: undefined, importKey: undefined, bankText: undefined, updatedAt: Date.now() });
      else { for (const f of e.files ?? []) await deleteFile(ctx, f.storageId, e.businessId ?? null); await ctx.db.delete(e._id); n++; }
    }
    await ctx.db.delete(id);
    await audit(ctx, { kind: "deleted", text: `undid an import (${m.fileName}, ${n} transactions)`, where: "Budget", link: "/budget/transactions" });
    return n;
  },
});

// ---------- rules ----------
export const rules = query({
  args: {},
  handler: async (ctx) => {
    await requireAll(ctx, "budget");
    const { map } = await catsOf(ctx);
    return (await ctx.db.query("moneyRules").collect()).sort((a, b) => a.match.localeCompare(b.match)).map((r) => ({ _id: r._id, match: r.match, category: r.category, name: map.get(r.category)?.name ?? "A category that's gone", payee: r.payee ?? null }));
  },
});
const words = (s: string) => one(s, 80).toLowerCase();
/** "Always file Adobe under Software". Also files the unsorted lines it fits that are already here (the last two years). */
export const saveRule = mutation({
  args: { id: v.optional(v.string()), match: v.string(), category: v.string(), payee: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    const match = words(a.match);
    if (match.length < 3) throw new ConvexError("Type at least three letters of what the bank calls it.");
    const c = await mustCategory(ctx, a.category), { map } = await catsOf(ctx), all = await ctx.db.query("moneyRules").collect();
    const id = a.id ? ctx.db.normalizeId("moneyRules", a.id) : null;
    if (a.id && !all.some((r) => r._id === id)) throw new ConvexError("That rule isn't here any more.");
    const same = all.find((r) => r.match === match && r._id !== id);
    if (same && a.id) throw new ConvexError("There's already a rule for those words.");
    if (!id && !same && all.length >= 300) throw new ConvexError("That's the most rules a business can have.");
    const p = { match, category: c.key, payee: one(a.payee, 80) || undefined }, at = id ?? same?._id ?? null;
    if (at) await ctx.db.patch(at, p); else await ctx.db.insert("moneyRules", { ...p, createdAt: Date.now() });
    const now = await ctx.db.query("moneyRules").collect(), today = new Date().toISOString().slice(0, 10);
    let n = 0;
    for (const e of await entriesIn(ctx, `${+today.slice(0, 4) - 2}${today.slice(4, 8)}01`, "2100-12-31")) {
      if (e.pair || !isUnsorted({ day: e.day, cents: e.cents, category: e.category ?? null }, map)) continue;
      const r = ruleFor(e.bankText ?? e.payee, now);
      if (r?.match !== match || n >= 1000) continue;
      await ctx.db.patch(e._id, { category: c.key, ...(p.payee ? { payee: p.payee } : {}), updatedAt: Date.now() } as Partial<Doc<"moneyEntries">>);
      n++;
    }
    return n;
  },
});
export const removeRule = mutation({
  args: { id: v.string() },
  handler: async (ctx, a) => { await requireAll(ctx, "budget"); const id = ctx.db.normalizeId("moneyRules", a.id); if (id && await ctx.db.get(id)) await ctx.db.delete(id); return null; },
});
