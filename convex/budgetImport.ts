// Budget (B2): bringing a bank's file in. The browser reads the file (lib/bankFile.ts) and sends only its lines; each is
// checked again here. One import is one step: every line of it, or none.
//
//   - A line that's already there is skipped (planImport says how it knows). One plainly typed in by hand is filled in.
//   - A line for exactly the amount of one payment WP already counts, near its day, that reads as a payment and names who
//     was paid (or who paid), is paired with it when nothing else fits either of them. Everything else is only suggested.
//   - A line that could be counted already, or here already, waits for a person: no rule files it.
//   - A rule files the rest it fits. Anything else waits to be sorted, and counts nowhere until it is.
//   - An import can be undone, which takes out exactly what it brought in and gives typed lines back as they were.
import { v, ConvexError } from "convex/values";
import { mutation, query } from "./lib/functions";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { requireAll } from "./lib/access";
import { audit } from "./lib/audit";
import { deleteFile } from "./lib/fileOwners";
import { MAX_CENTS, filed, mustAccount, mustCategory, one } from "./budget";
import { PAIR_DAYS, asBank, catsOf, heldBy, isTwin, liveLines, newestIn, rawIn, type Entry, type LiveLine } from "./lib/budgetRead";
import { MAX_IMPORT, WRITES, importKeys, notRight, planImport, shareWord, typedNear, windowOf, type FileRow, type Have, type Plan } from "./lib/bankFile";
import { NEAR_DAYS, addDays, atBank, cleanPayee, hasWords, isDay, isUnsorted, matcher, plainlyPaid, ruleFor, surePairs, wayOf } from "./lib/money";

const rivalV = v.array(v.object({ day: v.string(), cents: v.number() }));
const rowV = v.object({ day: v.string(), cents: v.number(), text: v.string(), fit: v.optional(v.string()) });

function checked(rows: Array<{ day: string; cents: number; text: string; fit?: string }>): FileRow[] {
  if (!rows.length) throw new ConvexError("There's nothing in that file to bring in.");
  if (rows.length > MAX_IMPORT) throw new ConvexError(`That's ${rows.length.toLocaleString("en-US")} transactions. WP brings in up to ${MAX_IMPORT.toLocaleString("en-US")} at a time, so pick a shorter range.`);
  const bad = notRight(rows, MAX_CENTS);
  if (bad) throw new ConvexError(bad);
  return rows.map((r) => {
    const fit = r.fit ? one(r.fit, 160) : "";
    return { day: r.day, cents: r.cents, text: one(r.text, 200) || "No description", ...(fit ? { fit } : {}) };
  });
}
/** This account's lines (taken-out ones too: they stay out), and typed ones on no account. */
export const haves = (near: Entry[], accountId: Id<"moneyAccounts">): Have[] => near.filter((e) => e.accountId === accountId || (!e.accountId && e.source === "hand" && !e.importKey))
  .map((e) => ({ id: e._id, day: e.bankDay ?? e.day, cents: e.cents, text: e.payee, hand: e.source === "hand" && !e.gone, ...(e.importKey ? { key: e.importKey } : {}) }));

/** Who WP says was paid, or paid. Stripe moves an invoice's card payment under its own name, so none is on the bank's line. */
async function nameOn(ctx: MutationCtx, l: LiveLine): Promise<string> {
  if (l.stripe) return "";
  if (l.vendorId) return (await ctx.db.get("vendors", l.vendorId))?.name ?? "";
  return [l.clientId ? (await ctx.db.get("clients", l.clientId))?.name : "", l.company].filter(Boolean).join(" ");
}

/** What an import would do, before it's done. */
export const preview = query({
  args: { accountId: v.string(), rows: v.array(rowV) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    const id = ctx.db.normalizeId("moneyAccounts", a.accountId);
    if (!id || !(await ctx.db.get("moneyAccounts", id))) return null;
    try {
      const rows = checked(a.rows), w = windowOf(rows), plan = planImport(rows, haves(await rawIn(ctx, w.from, w.to), id));
      return { add: plan.add.length, fill: plan.fill.length, skip: plan.dup.length, ask: plan.ask.length, error: null };
    } catch (e) { if (!(e instanceof ConvexError)) throw e; return { add: 0, fill: 0, skip: 0, ask: 0, error: String(e.data) }; } // said beside the file, not as a broken page
  },
});

/** Puts a plan's lines in: the new ones, paired, sorted or waiting, and the typed ones the bank fills in. Shared with the bank
 *  connection (budgetBank.ts). near: this business's lines around these days, PAIR_DAYS further out than the plan looked.
 *  Writes at most WRITES of a file's; the rest wait for the next step. rivals: lines still to come that a payment could be too. */
export async function place(ctx: MutationCtx, a: { account: Doc<"moneyAccounts">; rows: Array<FileRow & { payee?: string }>; keys: string[]; plan: Plan; near: Entry[]; importId: Id<"moneyImports">; source: "file" | "bank"; by: string; tz: string; rivals: ReadonlyArray<{ day: string; cents: number }>; at?: number }) {
  const { account, rows, keys, plan, near, importId, by } = a, now = Date.now(), first = a.at ?? now, fill = plan.fill.slice(0, WRITES), add = plan.add.slice(0, WRITES - fill.length), days = rows.map((r) => r.day).sort(), bankKey = (i: number) => (a.source === "bank" ? { bankKey: keys[i] } : {});
  const { map } = await catsOf(ctx), rules = (await ctx.db.query("moneyRules").collect()).filter((r) => map.has(r.category)).map((r) => ({ ...r, ...wayOf(map.get(r.category)) }));

  // Payments near these days that no line is paired with yet (a pair is never more than PAIR_DAYS apart). They go before the
  // rules: a rule that files "Zelle" under income would count an invoice's payment a second time.
  const taken = heldBy(near), free = (await liveLines(ctx, a.tz)).filter((l) => atBank(l) && l.day >= addDays(days[0], -NEAR_DAYS) && l.day <= addDays(days[days.length - 1], NEAR_DAYS) && !taken.has(l.key)), live = new Map(free.map((l) => [l.key, l])), find = matcher(free);
  const twins = new Map(plan.ask.map((x) => [x.row, x.id as Id<"moneyEntries">])), ruled = new Map(add.map((i) => [i, ruleFor(rows[i].text, rules, rows[i].cents)]));
  // A typed line for the same money, on any account, is a question for a person first.
  const typed = near.filter((e) => !e.gone && !e.importKey && !e.pair), copy = (r: FileRow) => typed.some((e) => e.cents === r.cents && typedNear(e.day, r.day));
  // Another line that fits a payment as well makes neither sure, also when it went in a step ago or comes in the next one.
  const amounts = new Set(add.map((i) => rows[i].cents)), later = plan.add.slice(add.length).map((i) => rows[i]), before = near.filter((e) => e.importId === importId && !e.gone && !e.pair && !e.category).map((e) => ({ day: e.bankDay ?? e.day, cents: e.cents }));
  const others = [...later, ...a.rivals, ...before].filter((x) => amounts.has(x.cents)).map((x, n) => ({ id: `other:${n}`, day: x.day, cents: x.cents, text: "", plain: false }));
  const pairs = surePairs([...add.map((i) => ({ ...rows[i], id: String(i), plain: !twins.has(i) && !copy(rows[i]) && plainlyPaid(rows[i], account.kind, ruled.get(i)?.category ?? null) })), ...others], find);

  // Nor is it sure when a bank line that's here already, on any account, fits the payment and names the same person.
  const waiting = near.filter((e) => e.importKey && !e.gone && !e.pair && amounts.has(e.cents)), fits = (e: Entry, key: string) => find({ day: e.bankDay ?? e.day, cents: e.cents, text: "" }, new Set(e.apart)).some((m) => m.exact && m.keys[0] === key);
  for (const [i, key] of pairs) { const name = await nameOn(ctx, live.get(key)!); if (!shareWord(name, rows[+i].text) || waiting.some((e) => fits(e, key) && shareWord(name, e.bankText ?? e.payee))) pairs.delete(i); }

  let sorted = 0;
  for (const i of add) {
    const r = rows[i], key = pairs.get(String(i)), twin = twins.get(i), u = key || twin || find(r).length ? null : ruled.get(i);
    if (u) sorted++;
    await ctx.db.insert("moneyEntries", {
      accountId: account._id, day: r.day, cents: r.cents, payee: u?.payee ?? (r.payee ? one(r.payee, 80) : cleanPayee(r.text)), bankText: r.text, source: a.source, importId, importKey: keys[i], ...bankKey(i), createdBy: by, createdAt: first - i, updatedAt: now,
      ...(twin ? { twin } : {}), ...(u ? filed(u.category, r.day) : key ? { pair: { keys: [key], feeCents: 0 } } : {}),
    });
  }
  const loose = new Set(near.filter((e) => !e.accountId).map((e) => e._id as string));
  for (const f of fill) await ctx.db.patch("moneyEntries", f.id as Id<"moneyEntries">, { accountId: account._id, ...(loose.has(f.id) ? { wasLoose: true } : {}), twin: undefined, bankText: rows[f.row].text, bankDay: rows[f.row].day, importId, importKey: keys[f.row], ...bankKey(f.row), updatedAt: now });
  return { added: add.length, filled: fill.length, sorted, paired: pairs.size };
}

/** Brings a file's lines in, WRITES at a time. more: call again with the same lines and the importId it gave. A step looks at
 *  everything afresh and knows what earlier ones brought in by its key, so one that failed is just done again. skipped: what earlier stretches skipped, when none has brought anything in yet. */
export const bringIn = mutation({
  args: { accountId: v.string(), fileName: v.string(), rows: v.array(rowV), tz: v.string(), importId: v.optional(v.string()), others: v.optional(rivalV), skipped: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "budget");
    const account = await mustAccount(ctx, a.accountId), rows = checked(a.rows), keys = importKeys(rows), fileName = one(a.fileName, 120) || "Bank file";
    const on = a.importId ? ctx.db.normalizeId("moneyImports", a.importId) : null, going = on ? await ctx.db.get("moneyImports", on) : null;
    if (a.importId && (!going || going.accountId !== account._id || going.bankId || going.createdAt < Date.now() - 6 * 3_600_000)) throw new ConvexError("That file's import isn't here any more. Pick the file again.");
    const w = windowOf(rows), near = await rawIn(ctx, addDays(w.from, -PAIR_DAYS), addDays(w.to, PAIR_DAYS)), ours = new Set(going ? near.filter((e) => e.importId === going._id).map((e) => e._id as string) : []);
    // A typed line an earlier step already asked about isn't asked about again.
    const asked = new Set(near.filter((e) => ours.has(e._id)).map((e) => e.twin as string | undefined));
    const plan = planImport(rows, haves(near.filter((e) => e.day >= w.from && e.day <= w.to), account._id).map((h) => ({ ...h, asked: asked.has(h.id) })));
    const days = rows.map((r) => r.day).sort(), by = me.name?.trim() || me.email, skipped = plan.had.filter((h) => !ours.has(h.id)).length;
    if (!plan.add.length && !plan.fill.length) {
      if (going && skipped) await ctx.db.patch("moneyImports", going._id, { skipped: going.skipped + skipped });
      return { added: 0, filled: 0, skipped, sorted: 0, paired: 0, importId: going?._id ?? null, more: false };
    }
    const importId = going?._id ?? await ctx.db.insert("moneyImports", { accountId: account._id, fileName, from: days[0], to: days[days.length - 1], added: 0, filled: 0, skipped: Math.min(Math.max(Math.round(a.skipped ?? 0) || 0, 0), MAX_IMPORT), createdBy: by, createdAt: Date.now() });
    const m = (await ctx.db.get("moneyImports", importId))!, did = await place(ctx, { account, rows, keys, plan, near, importId, source: "file", by, tz: a.tz, rivals: (a.others ?? []).slice(0, 300), at: m.createdAt });
    const more = did.added < plan.add.length || did.filled < plan.fill.length, left = more ? 0 : skipped; // counted once, with the last of these lines
    await ctx.db.patch("moneyImports", importId, { added: m.added + did.added, filled: m.filled + did.filled, skipped: m.skipped + left, ...(days[0] < m.from ? { from: days[0] } : {}), ...(days[days.length - 1] > m.to ? { to: days[days.length - 1] } : {}) });
    if (!going) await audit(ctx, { kind: "settings", text: `brought ${fileName} into ${account.name}`, where: "Budget", link: "/budget/transactions" });
    return { ...did, skipped: left, importId, more };
  },
});

export const imports = query({
  args: {},
  handler: async (ctx) => {
    await requireAll(ctx, "budget");
    const accounts = new Map((await ctx.db.query("moneyAccounts").collect()).map((x) => [x._id as string, x.name]));
    return (await ctx.db.query("moneyImports").order("desc").take(100)).filter((i) => !i.bankId).slice(0, 50).map((i) => ({ _id: i._id, account: accounts.get(i.accountId) ?? "An account", fileName: i.fileName, from: i.from, to: i.to, added: i.added, filled: i.filled, skipped: i.skipped, by: i.createdBy, at: i.createdAt }));
  },
});

/** A typed line the bank had filled in is a typed line again. */
export const typedAgain = (e: Entry) => ({ ...(e.wasLoose ? { accountId: undefined, wasLoose: undefined } : {}), importId: undefined, importKey: undefined, bankKey: undefined, bankText: undefined, bankDay: undefined, absorbed: undefined, updatedAt: Date.now() });
/** The lines a person said were this one, which is going: they're on their own again. */
export async function release(ctx: MutationCtx, e: Entry) {
  if (!e.gone) for (const x of e.absorbed ?? []) { const o = await ctx.db.get("moneyEntries", x); if (o?.gone) await ctx.db.patch("moneyEntries", x, { gone: undefined, updatedAt: Date.now() }); }
}
const RECEIPT = 8;
/** Takes an import's lines out, up to WRITES at a time. more: call again. */
export async function takeOut(ctx: MutationCtx, id: Id<"moneyImports">): Promise<{ n: number; more: boolean }> {
  const lines = await ctx.db.query("moneyEntries").withIndex("by_import", (q) => q.eq("importId", id)).take(WRITES + 1), banks = new Map((await ctx.db.query("moneyBanks").collect()).map((b) => [b._id as string, b]));
  let n = 0, did = 0, work = 0; // a receipt is several things to look up and delete
  for (const e of lines) {
    if (did && work + 1 + RECEIPT * (e.files?.length ?? 0) > WRITES) break;
    did++; work += 1 + RECEIPT * (e.files?.length ?? 0);
    // The bank connection has this line too, and won't send it again: it's the connection's from now on.
    const bank = banks.get(e.bankKey?.split(":")[1] ?? "")?.accounts.find((x) => x.accountId === e.accountId);
    if (bank && bank.importId !== id) { await ctx.db.patch("moneyEntries", e._id, { source: e.source === "file" ? "bank" : e.source, importId: bank.importId, importKey: e.bankKey }); continue; }
    if (e.source === "hand" && !e.gone) await ctx.db.patch("moneyEntries", e._id, typedAgain(e));
    else { for (const f of e.files ?? []) await deleteFile(ctx, f.storageId, e.businessId ?? null); await ctx.db.delete("moneyEntries", e._id); n++; }
    await release(ctx, e);
  }
  return { n, more: lines.length > did };
}
/** Undo an import: its lines go, with what was done to them since. Typed lines it filled in go back to being typed. A big one
 *  takes a few steps: the page calls again while there's more. */
export const undo = mutation({
  args: { id: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    const id = ctx.db.normalizeId("moneyImports", a.id), m = id ? await ctx.db.get("moneyImports", id) : null;
    if (!m || !id) return { n: 0, more: false };
    if (m.bankId) throw new ConvexError("That bank is still connected. Disconnect it first.");
    const r = await takeOut(ctx, id);
    if (r.more) return r;
    await ctx.db.delete("moneyImports", id);
    await audit(ctx, { kind: "deleted", text: `undid an import (${m.fileName})`, where: "Budget", link: "/budget/transactions" });
    return r;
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
/** "Always file Adobe under Software". Also files the unsorted lines it fits that are already here (the last two years, or the
 *  newest ones when that's more than one step can read), but for any that could be counted or here already. WRITES at a time:
 *  more: call again with the same words. */
export const saveRule = mutation({
  args: { id: v.optional(v.string()), match: v.string(), category: v.string(), payee: v.optional(v.union(v.string(), v.null())), tz: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    const match = words(a.match);
    if (match.length < 2) throw new ConvexError("Type at least two letters of what the bank calls it.");
    const c = await mustCategory(ctx, a.category), { map } = await catsOf(ctx), all = await ctx.db.query("moneyRules").collect();
    const id = a.id ? ctx.db.normalizeId("moneyRules", a.id) : null;
    if (a.id && !all.some((r) => r._id === id)) throw new ConvexError("That rule isn't here any more.");
    const same = all.find((r) => r.match === match && r._id !== id);
    if (same && a.id) throw new ConvexError("There's already a rule for those words.");
    if (!id && !same && all.length >= 300) throw new ConvexError("That's the most rules a business can have.");
    const p = { match, category: c.key, payee: one(a.payee, 80) || undefined }, at = id ?? same?._id ?? null;
    if (at) await ctx.db.patch("moneyRules", at, p); else await ctx.db.insert("moneyRules", { ...p, createdAt: Date.now() });
    const now = (await ctx.db.query("moneyRules").collect()).map((r) => ({ ...r, ...wayOf(map.get(r.category)) })), today = new Date().toISOString().slice(0, 10);
    const recent = await newestIn(ctx, `${+today.slice(0, 4) - 2}${today.slice(4, 8)}01`, "2100-12-31");
    const fit = recent.filter((e) => !e.pair && isUnsorted({ day: e.day, cents: e.cents, category: e.category ?? null }, map) && hasWords(e.bankText ?? e.payee, match) && ruleFor(e.bankText ?? e.payee, now, e.cents)?.match === match);
    if (!fit.length) return { n: 0, more: false };
    const taken = heldBy(recent), find = matcher((await liveLines(ctx, a.tz)).filter((l) => atBank(l) && !taken.has(l.key)));
    let n = 0;
    for (const e of fit) {
      if (find(asBank(e), new Set(e.apart)).length || (e.twin && isTwin(e, await ctx.db.get("moneyEntries", e.twin)))) continue;
      if (n >= WRITES) return { n, more: true };
      await ctx.db.patch("moneyEntries", e._id, { ...filed(c.key, e.day), ...(p.payee ? { payee: p.payee } : {}), updatedAt: Date.now() });
      n++;
    }
    return { n, more: false };
  },
});
export const removeRule = mutation({
  args: { id: v.string() },
  handler: async (ctx, a) => { await requireAll(ctx, "budget"); const id = ctx.db.normalizeId("moneyRules", a.id); if (id && await ctx.db.get("moneyRules", id)) await ctx.db.delete("moneyRules", id); return null; },
});
