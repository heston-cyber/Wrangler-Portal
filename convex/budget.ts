// Budget (D241; read-back approved by Heston, Dec 22): the money center in Finances. This file is the everyday part:
// the Overview, the list of transactions, categories, budgets, accounts and receipts. Bank files are budgetImport.ts;
// taxes, mileage and recurring bills are budgetTax.ts. The sums themselves are lib/money.ts.
//
// Who (BG-D2): the owner, and somebody they gave the Budget switch. Never an Editor, a client or a vendor. Every function
// starts with requireAll(ctx, "budget"). The Claude connector sorts and reads as the owner (C-197,
// lib/siteMore.ts); connecting a bank and the accountant's file stay on the site.
import { v, ConvexError } from "convex/values";
import { mutation, query } from "./lib/functions";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { requireAll, type Me } from "./lib/access";
import { businessInScope } from "./lib/business";
import { audit } from "./lib/audit";
import { claimUpload, deleteFile } from "./lib/fileOwners";
import { canRun, tidyName } from "./lib/noteBody";
import { label } from "./lib/bookingRows";
import { PAIR_DAYS, asBank, catsOf, dayIn, entriesIn, has, heldBy, liveByKey, liveLines, moneyIn, namer, rangeOk, isTwin, settingsOf, stands, twiceIn, type Entry, type Row } from "./lib/budgetRead";
import { TYPED_EARLY, TYPED_LATE, typedNear, typedOff } from "./lib/bankFile";
import { NEAR_DAYS, TAX_LINES, addDays, addMonths, atBank, budgetsFor, counts, daysBetween, feeBetween, guessCategory, isDay, isMonth, isUnsorted, matcher, monthEnd, monthsOf, paceOf, ruleWords, taxYearOf, totalsOf, type Category } from "./lib/money";

export const MAX_CENTS = 1_000_000_000; // $10,000,000 on one line
export const MAX_FILES = 5, MAX_FILE = 15 * 1024 * 1024;
const RECEIPT = /^(?:image\/(?:png|jpeg|webp|gif|heic|heif|avif)|application\/pdf)$/;
const GONE = "That transaction isn't here any more.";
const who = (me: Me) => me.name?.trim() || me.email;
export const one = (s: string | undefined | null, max: number) => tidyName((s ?? "").replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff<>]/g, " "), max);
export const usd = (cents: number) => `$${(Math.abs(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export async function mustHave(ctx: MutationCtx, id: string): Promise<Entry> {
  const n = ctx.db.normalizeId("moneyEntries", id), e = n ? await ctx.db.get("moneyEntries", n) : null;
  if (!e || e.gone) throw new ConvexError(GONE);
  return e;
}
export async function mustCategory(ctx: MutationCtx, key: string): Promise<Category> {
  const c = (await catsOf(ctx)).map.get(key);
  if (!c) throw new ConvexError("That category isn't here any more.");
  return c;
}
/** What filing a line under a category sets. An income tax payment also says which year it's for. */
export const filed = (category: string | undefined, day: string, taxYear?: number) => ({ category, taxYear: category === "income_tax" ? taxYear ?? taxYearOf(day) : undefined });
/** Putting a line on a project needs Projects, as everything filed on one does. */
export async function projectFor(ctx: MutationCtx, id: string): Promise<Id<"projects">> {
  await requireAll(ctx, "projects");
  const n = ctx.db.normalizeId("projects", id);
  if (!n || !(await ctx.db.get("projects", n))) throw new ConvexError("That project isn't here any more.");
  return n;
}

// ---------- what the pages start from ----------

/** The menus: accounts, categories, settings, and the projects someone may tag. */
export const setup = query({
  args: {},
  handler: async (ctx) => {
    await requireAll(ctx, "budget");
    const { list } = await catsOf(ctx), s = await settingsOf(ctx);
    const accounts = (await ctx.db.query("moneyAccounts").collect()).map((a) => ({ _id: a._id, name: a.name, kind: a.kind, last4: a.last4 ?? null, closed: !!a.closed }));
    return { accounts, categories: list, taxLines: TAX_LINES, setAsidePct: s.setAsidePct, car: s.car, canProjects: await has(ctx, "projects") };
  },
});
/** Projects to tag a line with, newest first. Only for someone who may open them. */
export const projectChoices = query({
  args: {},
  handler: async (ctx) => {
    await requireAll(ctx, "budget");
    if (!(await has(ctx, "projects"))) return [];
    return (await ctx.db.query("projects").order("desc").take(500)).map((p) => ({ _id: p._id, name: label(p) }));
  },
});

/** Money in, money out, what's left, where it went, and how the last months compare. */
export const overview = query({
  args: { from: v.string(), to: v.string(), tz: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    rangeOk(a.from, a.to);
    const { list, map } = await catsOf(ctx);
    // At least six months, so there is something to compare with.
    // A range that runs past today ("This year") is compared up to this month, not to months that haven't come.
    const today = dayIn(Date.now(), a.tz), month = (today >= a.from && today < a.to ? today : a.to).slice(0, 7);
    const sixBack = `${addMonths(month, -5)}-01`, from = sixBack < a.from ? sixBack : a.from;
    const got = await moneyIn(ctx, from, a.to, a.tz), { rows } = got;
    const lines = rows.map((r) => r.line), t = totalsOf(lines, map, a.from, a.to);
    const months = new Map(monthsOf(from, `${month}-01`).slice(-12).map((m) => [m, { month: m, inCents: 0, outCents: 0 }]));
    let invoiceCents = 0;
    for (const { line, live } of rows) {
      const m = months.get(line.day.slice(0, 7));
      if (m) for (const c of counts(line, map)) if (c.group === "income") m.inCents += c.cents; else m.outCents += c.cents;
      if (live && live.kind !== "vendor" && line.day >= a.from) invoiceCents += line.cents;
    }
    const budgets = budgetsFor(await ctx.db.query("moneyBudgets").collect(), month), used = totalsOf(lines, map, `${month}-01`, monthEnd(month) < a.to ? monthEnd(month) : a.to);
    // Counted, but maybe counted twice. Ones still to sort aren't counted at all, so they aren't in this.
    const flags = await twiceIn(ctx, got, got.entries, map, { entries: got.entries, from }, a.from, a.to), twice = { count: 0, cents: 0 };
    for (const { line, entry } of rows) if (entry && flags.has(entry._id) && counts(line, map).length) { twice.count++; twice.cents += Math.abs(line.cents); }
    const byCategory = list.filter((c) => t.byCategory[c.key]).map((c) => ({ key: c.key, name: c.name, group: c.group, cents: t.byCategory[c.key] })).sort((x, y) => y.cents - x.cents);
    return {
      from: a.from, to: a.to, inCents: t.inCents, outCents: t.outCents, leftCents: t.leftCents, invoiceCents, byCategory, unsorted: t.unsorted, twice, months: [...months.values()], month,
      budgets: list.filter((c) => budgets.has(c.key)).map((c) => { const b = budgets.get(c.key)!, spent = used.byCategory[c.key] ?? 0; return { key: c.key, name: c.name, budgetCents: b, spentCents: spent, pace: paceOf(spent, b, month, today) }; })
        .sort((x, y) => y.spentCents / y.budgetCents - x.spentCents / x.budgetCents),
      empty: !rows.length,
    };
  },
});

// ---------- the list ----------
const SHOW = v.union(v.literal("all"), v.literal("unsorted"), v.literal("in"), v.literal("out"), v.literal("receipt"), v.literal("twice"));
const day0 = (a: Row, b: Row) => (a.line.day < b.line.day ? 1 : a.line.day > b.line.day ? -1 : (b.entry?.createdAt ?? 0) - (a.entry?.createdAt ?? 0));

export const transactions = query({
  args: { from: v.string(), to: v.string(), tz: v.string(), show: v.optional(SHOW), accountId: v.optional(v.string()), category: v.optional(v.string()), text: v.optional(v.string()), limit: v.optional(v.number()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    rangeOk(a.from, a.to);
    const { map } = await catsOf(ctx), got = await moneyIn(ctx, a.from, a.to, a.tz), { rows } = got;
    const flags = await twiceIn(ctx, got, got.entries, map, { entries: got.entries, from: a.from }, a.from, a.to), inLedger = ledgerTwins(ctx, got.keys);
    const show = a.show ?? "all", text = (a.text ?? "").trim().toLowerCase().slice(0, 100), limit = Math.min(Math.max(Math.round(a.limit ?? 200), 1), 1000);
    const names = await namer(ctx, text ? rows.length : Math.min(rows.length, limit));
    const accounts = new Map((await ctx.db.query("moneyAccounts").collect()).map((x) => [x._id as string, x.name]));
    const wanted: Array<Row & { found?: Awaited<ReturnType<typeof names.payee>> }> = [];
    for (const r of rows.sort(day0)) {
      const { line, entry } = r;
      if (a.accountId && entry?.accountId !== a.accountId) continue;
      if (a.category && line.category !== a.category && !(line.paired && a.category === "fees" && line.feeCents)) continue;
      if (show === "unsorted" && !isUnsorted(line, map)) continue;
      if (show === "twice" && !(entry && flags.has(entry._id))) continue;
      if (show === "in" && line.cents < 0) continue;
      if (show === "out" && line.cents > 0) continue;
      if (show === "receipt" && !(entry && !entry.files?.length && map.get(line.category ?? "")?.group === "expense")) continue;
      if (text) {
        const found = r.live ? await names.payee(r.live) : undefined, p = await names.project(entry?.projectId ?? r.live?.projectId);
        const words = [entry?.payee, entry?.bankText, entry?.note, found?.payee, found?.detail, p?.name, map.get(line.category ?? "")?.name, (Math.abs(line.cents) / 100).toFixed(2)].filter(Boolean).join(" ").toLowerCase();
        if (!words.includes(text)) continue;
        wanted.push({ ...r, found });
      } else wanted.push(r);
    }
    const out = [];
    for (const { line, entry: e, live: l, found } of wanted.slice(0, limit)) {
      const unsorted = isUnsorted(line, map), n = l ? found ?? await names.payee(l) : null;
      const guess = e && unsorted ? guessCategory(asBank(e).text, e.cents) : null;
      out.push({
        key: l ? l.key : (e!._id as string), id: e?._id ?? null, day: line.day, cents: line.cents, payee: n ? n.payee : e!.payee, detail: n ? n.detail : e!.note ?? null, to: n?.to ?? null,
        category: line.category, unsorted, guess: guess && map.has(guess) && !map.get(guess)!.hidden ? guess : null, paired: !!line.paired, feeCents: line.feeCents ?? 0, broken: !!e?.pair && !line.paired,
        // Worth a look: this could be a payment WP already counted ("paid"), or another line here ("twin"). Or it's a cost the
        // project's ledger has too.
        twice: (e && flags.get(e._id)) ?? null, inLedger: !!e && !!(await inLedger(e, map)),
        account: e?.accountId ? accounts.get(e.accountId) ?? null : null, project: await names.project(e?.projectId ?? l?.projectId), files: e?.files?.length ?? 0, live: l?.kind ?? null, source: e?.source ?? null,
        words: e && unsorted ? ruleWords(e.bankText ?? e.payee, e.payee) : null, // what "always file this way" would look for
      });
    }
    const t = totalsOf(wanted.map((r) => r.line), map);
    return { rows: out, total: wanted.length, inCents: t.inCents, outCents: t.outCents, unsorted: t.unsorted };
  },
});

/** One line, with its receipts and the payments it may be. */
export const entry = query({
  args: { id: v.string(), tz: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    const n = ctx.db.normalizeId("moneyEntries", a.id), e = n ? await ctx.db.get("moneyEntries", n) : null;
    if (!e || e.gone) return null;
    const { map } = await catsOf(ctx), names = await namer(ctx, 1);
    const files = [];
    for (const f of e.files ?? []) files.push({ id: f.id, name: f.name, size: f.size, type: f.type, url: await ctx.storage.getUrl(f.storageId) });
    const shown = async (key: string) => { const l = await liveByKey(ctx, key, a.tz); return l ? { key, day: l.day, cents: atBank(l), ...(await names.payee(l)) } : null; };
    const paid = e.pair ? await Promise.all(e.pair.keys.map(shown)) : [], keys = new Set(paid.flatMap((p) => (p ? [p.key] : [])));
    const options = [];
    if (!stands(e, keys)) for (const m of matcher(await freeLive(ctx, e, a.tz))(asBank(e), new Set(e.apart)).slice(0, 3)) {
      options.push({ keys: m.keys, feeCents: m.feeCents, lines: (await Promise.all(m.keys.map(shown))).filter((x) => x !== null) });
    }
    const guess = guessCategory(asBank(e).text, e.cents), other = e.twin ? await ctx.db.get("moneyEntries", e.twin) : null, at = other?.accountId ? await ctx.db.get("moneyAccounts", other.accountId) : null;
    return {
      _id: e._id, day: e.day, cents: e.cents, payee: e.payee, bankText: e.bankText ?? null, category: e.category && map.has(e.category) ? e.category : null, note: e.note ?? null, accountId: e.accountId ?? null,
      project: await names.project(e.projectId), source: e.source, fromFile: !!e.importKey, files, createdBy: e.createdBy, guess: guess && !map.get(guess)?.hidden ? guess : null,
      words: ruleWords(e.bankText ?? e.payee, e.payee),
      pair: stands(e, keys) ? { feeCents: e.pair!.feeCents, lines: paid.filter((x) => x !== null) } : null, broken: !!e.pair && !stands(e, keys), options,
      twin: isTwin(e, other) ? { day: other.day, cents: other.cents, payee: other.payee, typed: !other.importKey, account: at?.name ?? null } : null,
      apart: !!e.apart?.length, taxYear: e.taxYear ?? null, inLedger: await ledgerTwins(ctx)(e, map),
    };
  },
});
/** The payments that lines on these days are paired with. */
export async function takenIn(ctx: Parameters<typeof liveLines>[0], from: string, to: string, not?: Entry["_id"]) {
  return heldBy(await entriesIn(ctx, from, to), not);
}
/** The payments near this line's day that no other line is paired with. */
async function freeLive(ctx: Parameters<typeof liveLines>[0], e: Entry, tz: string) {
  const near = (await liveLines(ctx, tz)).filter((l) => atBank(l) && Math.abs(daysBetween(l.day, e.day)) <= NEAR_DAYS);
  if (!near.length) return [];
  const taken = await takenIn(ctx, addDays(e.day, -NEAR_DAYS - PAIR_DAYS), addDays(e.day, NEAR_DAYS + PAIR_DAYS), e._id);
  return near.filter((l) => !taken.has(l.key));
}
/** Whether a project's ledger already has this cost: "typed" there by hand, or a "vendor"'s approved invoice that isn't marked
 *  paid yet (once it is, WP asks about the payment instead). Either way it's in that project's profit twice, unless a person
 *  said they're two costs. paid: the payments WP has, when they're already read. */
function ledgerTwins(ctx: Parameters<typeof liveLines>[0], paid?: ReadonlySet<string>) {
  const by = new Map<string, Array<{ cents: number; date: string; kind: "typed" | "vendor" }>>();
  const costs = async (id: Id<"projects">) => {
    const out: Array<{ cents: number; date: string; kind: "typed" | "vendor" }> = [];
    for (const x of await ctx.db.query("ledgerEntries").withIndex("by_project", (q) => q.eq("projectId", id)).collect()) {
      if (x.kind !== "cost" || x.draft || !x.cents) continue;
      if (x.vendorInvoiceId && (paid ? paid.has(`vendor:${x.vendorInvoiceId}`) : (await ctx.db.get("vendorInvoices", x.vendorInvoiceId))?.status === "paid")) continue;
      out.push({ cents: x.cents, date: x.date, kind: x.vendorInvoiceId ? "vendor" : "typed" });
    }
    return out;
  };
  return async (e: Entry, cats: ReadonlyMap<string, Category>): Promise<"typed" | "vendor" | null> => {
    if (!e.projectId || e.cents >= 0 || e.pair || e.apart?.includes("ledger") || cats.get(e.category ?? "")?.group === "neutral") return null;
    if (!by.has(e.projectId)) by.set(e.projectId, await costs(e.projectId));
    return by.get(e.projectId)!.find((x) => x.cents === -e.cents && Math.abs(daysBetween(x.date, e.day)) <= (x.kind === "vendor" ? 60 : 14))?.kind ?? null;
  };
}

// ---------- writing ----------

/** Add a line, or change one. A bank's line keeps its day, amount and account: those are the bank's to say. */
export const save = mutation({
  args: {
    id: v.optional(v.string()), day: v.string(), cents: v.number(), payee: v.string(), category: v.optional(v.union(v.string(), v.null())),
    accountId: v.optional(v.union(v.string(), v.null())), projectId: v.optional(v.union(v.string(), v.null())), note: v.optional(v.union(v.string(), v.null())), taxYear: v.optional(v.number()),
  },
  handler: async (ctx, a): Promise<Id<"moneyEntries">> => {
    const me = await requireAll(ctx, "budget");
    const cur = a.id ? await mustHave(ctx, a.id) : null;
    const payee = one(a.payee, 80);
    if (!payee) throw new ConvexError("Say who it was paid to, or who paid you.");
    const p: Partial<Doc<"moneyEntries">> = { payee, updatedAt: Date.now() };
    if (!cur?.importKey) {
      if (!isDay(a.day)) throw new ConvexError("Pick the day.");
      if (!Number.isInteger(a.cents) || !a.cents || Math.abs(a.cents) > MAX_CENTS) throw new ConvexError("Type the amount.");
      if (cur?.pair && (cur.cents !== a.cents || cur.day !== a.day)) {
        if (await pairHolds(ctx, cur)) throw new ConvexError("This is paired with a payment. Unpair it first, then change the amount or day.");
        p.pair = undefined; // its payment is gone, so there's nothing left to keep it to
      }
      p.day = a.day; p.cents = a.cents;
      if (a.accountId !== undefined) p.accountId = a.accountId ? (await mustAccount(ctx, a.accountId))._id : undefined;
      // New, or corrected: the bank's copy of it may be here already. Answers about another amount no longer hold.
      const at = "accountId" in p ? p.accountId : cur?.accountId, moved = !cur || cur.cents !== a.cents || cur.day !== a.day || cur.accountId !== at;
      if (cur && cur.cents !== a.cents) p.apart = undefined;
      if (moved) p.twin = await twinFor(ctx, { day: a.day, cents: a.cents, accountId: at, apart: cur && cur.cents === a.cents ? cur.apart : undefined });
    }
    const day = p.day ?? cur!.day;
    if (a.taxYear !== undefined && !(Number.isInteger(a.taxYear) && Math.abs(a.taxYear - +day.slice(0, 4)) <= 10)) throw new ConvexError("Pick the year that payment is for.");
    if (a.category !== undefined && !(cur?.pair && await pairHolds(ctx, cur))) { // one that's paired is counted by its payment
      Object.assign(p, filed(a.category ? (await mustCategory(ctx, a.category)).key : undefined, day, a.taxYear ?? (a.category === cur?.category && day === cur?.day ? cur?.taxYear : undefined)));
      // Its payment is gone and it has a category now: from here on it's a line like any other, and it counts.
      if (p.category && cur?.pair) p.pair = undefined;
    }
    if (a.projectId !== undefined && (a.projectId ?? null) !== (cur?.projectId ?? null)) {
      if (!a.projectId) await requireAll(ctx, "projects");
      p.projectId = a.projectId ? await projectFor(ctx, a.projectId) : undefined; p.tagged = a.projectId ? "yes" : undefined;
    }
    if (a.note !== undefined) p.note = one(a.note, 500) || undefined;
    if (cur) { await ctx.db.patch("moneyEntries", cur._id, p); return cur._id; }
    return await ctx.db.insert("moneyEntries", { source: "hand", createdBy: who(me), createdAt: Date.now(), ...p } as never);
  },
});

const pairHolds = async (ctx: MutationCtx, e: Entry) => (await Promise.all((e.pair?.keys ?? []).map((k) => liveByKey(ctx, k, "America/Chicago")))).every(Boolean);
/** The bank's own copy of a line being typed, if it looks like it's already here. Cash never reaches a bank. */
async function twinFor(ctx: MutationCtx, x: { day: string; cents: number; accountId?: Id<"moneyAccounts">; apart?: string[] }) {
  if (x.accountId && (await ctx.db.get("moneyAccounts", x.accountId))?.kind === "cash") return undefined;
  const near = (await entriesIn(ctx, addDays(x.day, -TYPED_EARLY), addDays(x.day, TYPED_LATE))).filter((e) => e.importKey && e.source !== "hand" && e.cents === x.cents && typedNear(x.day, e.day) && (!x.accountId || e.accountId === x.accountId) && !x.apart?.includes(e._id));
  return near.sort((a, b) => typedOff(x.day, a.day) - typedOff(x.day, b.day))[0]?._id;
}

/** One category for up to 100 lines at once ("Accept all" sends each its own). Lines paired with a payment stay as they are. */
export const sort = mutation({
  args: { items: v.array(v.object({ id: v.string(), category: v.union(v.string(), v.null()) })) },
  handler: async (ctx, { items }) => {
    await requireAll(ctx, "budget");
    if (items.length > 100) throw new ConvexError("That's more than 100 at once. Do them in a few goes.");
    const { map } = await catsOf(ctx), now = Date.now();
    let n = 0;
    for (const x of items) {
      if (x.category && !map.has(x.category)) throw new ConvexError("That category isn't here any more.");
      const id = ctx.db.normalizeId("moneyEntries", x.id), e = id ? await ctx.db.get("moneyEntries", id) : null;
      if (!e || e.gone) continue;
      // Sorting a line whose payment has gone settles it: from here on it's a line like any other.
      if (e.pair && await pairHolds(ctx, e)) continue;
      await ctx.db.patch("moneyEntries", e._id, { ...filed(x.category ?? undefined, e.day, e.taxYear), pair: undefined, updatedAt: now });
      n++;
    }
    return n;
  },
});

/** Take a line out. A typed one is deleted. One from the bank is kept out of sight, or the next import would bring it back. */
export const remove = mutation({
  args: { id: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    const id = ctx.db.normalizeId("moneyEntries", a.id), e = id ? await ctx.db.get("moneyEntries", id) : null;
    if (!e || e.gone) return null;
    for (const f of e.files ?? []) await deleteFile(ctx, f.storageId, e.businessId ?? null);
    if (e.importKey) await ctx.db.patch("moneyEntries", e._id, { gone: true, files: undefined, pair: undefined, projectId: undefined, tagged: undefined, updatedAt: Date.now() });
    else await ctx.db.delete("moneyEntries", e._id);
    await audit(ctx, { kind: "deleted", text: `removed a transaction (${e.payee}, ${usd(e.cents)}, ${e.day})`, where: "Budget", link: "/budget/transactions" });
    return null;
  },
});

/** This bank line is money WP already counted: it stops counting, and what was kept in between counts as a fee. */
export const pair = mutation({
  args: { id: v.string(), keys: v.array(v.string()), tz: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    const e = await mustHave(ctx, a.id), keys = [...new Set(a.keys)];
    if (!keys.length || keys.length > 40) throw new ConvexError("Pick the payment it goes with.");
    const live = await Promise.all(keys.map((k) => liveByKey(ctx, k, a.tz)));
    if (live.some((l) => !l || !atBank(l))) throw new ConvexError("That payment isn't here any more.");
    const fee = feeBetween(e.cents, live.map((l) => atBank(l!)));
    if (fee === null) throw new ConvexError("The amounts are too far apart to be the same money.");
    if (live.some((l) => Math.abs(daysBetween(l!.day, e.day)) > PAIR_DAYS)) throw new ConvexError("Those are more than two months apart, so they can't be the same money.");
    const taken = await takenIn(ctx, addDays(e.day, -2 * PAIR_DAYS), addDays(e.day, 2 * PAIR_DAYS), e._id);
    if (keys.some((k) => taken.has(k))) throw new ConvexError("Another transaction is already paired with that payment.");
    await ctx.db.patch("moneyEntries", e._id, { pair: { keys, feeCents: fee }, ...filed(undefined, e.day), twin: undefined, projectId: undefined, tagged: undefined, updatedAt: Date.now() });
    // A copy of this money that's still here on its own was asked about until now. It still has to be: it's this line's twin.
    const find = matcher(live.map((l) => l!)), near = await entriesIn(ctx, addDays(e.day, -NEAR_DAYS - TYPED_LATE), addDays(e.day, NEAR_DAYS + TYPED_LATE));
    for (const o of near) {
      if (o._id === e._id || o.pair || o.apart?.includes(e._id)) continue;
      const typed = !o.importKey !== !e.importKey && (o.cents === e.cents ? (e.importKey ? typedNear(o.day, e.day) : typedNear(e.day, o.day)) : find(asBank(o)).length > 0);
      if (typed || o._id === e.twin || o.twin === e._id) await ctx.db.patch("moneyEntries", o._id, { twin: e._id });
    }
    return { feeCents: fee };
  },
});
/** "These aren't the same": the line waits to be sorted again, and WP doesn't suggest that payment for it again. */
export const unpair = mutation({
  args: { id: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    const e = await mustHave(ctx, a.id);
    if (e.pair) await ctx.db.patch("moneyEntries", e._id, { pair: undefined, apart: apartWith(e, e.pair.keys), updatedAt: Date.now() });
    return null;
  },
});
const apartWith = (e: Entry, more: string[]) => [...new Set([...(e.apart ?? []), ...more])].slice(-300);
/** "No, it's separate": this line isn't any of the payments WP can see for it ("payments"), isn't the other line ("line"), or
 *  is a second cost beside the one in the project's ledger ("ledger"). WP doesn't ask about those again, until "again". */
export const notSame = mutation({
  args: { id: v.string(), what: v.union(v.literal("payments"), v.literal("line"), v.literal("ledger"), v.literal("again")), tz: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    const e = await mustHave(ctx, a.id), p: Partial<Doc<"moneyEntries">> = { updatedAt: Date.now() };
    if (a.what === "ledger") p.apart = apartWith(e, ["ledger"]);
    if (a.what === "line") { p.twin = undefined; if (e.twin) p.apart = apartWith(e, [e.twin]); }
    if (a.what === "again") { p.apart = undefined; if (!e.importKey) p.twin = await twinFor(ctx, e); }
    if (a.what === "payments") {
      const find = matcher(await freeLive(ctx, e, a.tz)), no = new Set(e.apart), said: string[] = [];
      for (let n = 0; n < 50; n++) { const more = find(asBank(e), no).flatMap((m) => m.keys); if (!more.length) break; for (const k of more) { if (!no.has(k)) said.push(k); no.add(k); } }
      p.apart = apartWith(e, said);
    }
    await ctx.db.patch("moneyEntries", e._id, p);
    return null;
  },
});
/** "Yes, keep one": two lines that are one piece of money. A typed one is filled in by the bank's and keeps what was written on
 *  it. Of two from the bank, the older stays and the newer is kept out of sight, so no later import brings it back. When the
 *  amounts differ, the other is a deposit already paired with the payment this one was typed for, and it stays. */
export const merge = mutation({
  args: { id: v.string() },
  handler: async (ctx, a): Promise<Id<"moneyEntries">> => {
    await requireAll(ctx, "budget");
    const e = await mustHave(ctx, a.id), t = e.twin ? await ctx.db.get("moneyEntries", e.twin) : null;
    if (!isTwin(e, t)) throw new ConvexError("The other one isn't here any more, or it's for another amount now.");
    if (!t.importKey && !e.importKey) throw new ConvexError("Both of those were typed in. Take one of them out instead.");
    const typed = t.cents !== e.cents ? null : !t.importKey ? t : !e.importKey ? e : null, keep = typed ?? t, drop = keep._id === t._id ? e : t, now = Date.now();
    const pair = keep.pair ?? drop.pair, category = pair ? undefined : keep.category ?? drop.category, project = pair ? undefined : keep.projectId ?? drop.projectId, files = [...(keep.files ?? []), ...(drop.files ?? [])];
    const hidden = !typed && !!drop.importKey, absorbed = [...(keep.absorbed ?? []), ...(drop.absorbed ?? []), ...(hidden ? [drop._id] : [])];
    // Another line WP asked about because of the one that goes: it's asked about the one that stays.
    for (const o of await entriesIn(ctx, addDays(drop.day, -NEAR_DAYS - TYPED_LATE), addDays(drop.day, NEAR_DAYS + TYPED_LATE))) if (o.twin === drop._id && o._id !== keep._id) await ctx.db.patch("moneyEntries", o._id, { twin: keep._id });
    if (hidden) await ctx.db.patch("moneyEntries", drop._id, { gone: true, files: undefined, pair: undefined, projectId: undefined, tagged: undefined, twin: undefined, absorbed: undefined, updatedAt: now });
    else await ctx.db.delete("moneyEntries", drop._id);
    await ctx.db.patch("moneyEntries", keep._id, {
      pair, ...filed(category, keep.day, keep.taxYear ?? drop.taxYear), projectId: project, tagged: project ? "yes" : undefined, note: keep.note ?? drop.note, files: files.length ? files : undefined, updatedAt: now,
      twin: keep.twin === drop._id ? undefined : keep.twin, absorbed: absorbed.length ? absorbed : undefined, apart: keep.apart || drop.apart ? apartWith(keep, drop.apart ?? []) : undefined,
      ...(typed ? { accountId: drop.accountId, wasLoose: typed.accountId ? undefined : true, bankText: drop.bankText, bankDay: drop.bankDay ?? drop.day, importId: drop.importId, importKey: drop.importKey, bankKey: drop.bankKey } : {}),
    });
    return keep._id;
  },
});

// ---------- receipts ----------
export const attachUrl = mutation({
  args: { id: v.string() },
  handler: async (ctx, a) => { await requireAll(ctx, "budget"); await mustHave(ctx, a.id); return await ctx.storage.generateUploadUrl(); },
});
/** After the browser uploads a receipt: a photo or PDF up to 15 MB, five a line. A refused file is deleted and the reason
 *  returned (throwing would undo the delete). */
export const attach = mutation({
  args: { id: v.string(), storageId: v.id("_storage"), name: v.string() },
  handler: async (ctx, a): Promise<{ id: string } | { error: string }> => {
    const me = await requireAll(ctx, "budget");
    const e = await mustHave(ctx, a.id), biz = e.businessId ?? null, lost = { error: "The file didn't upload. Try again." };
    const meta = await ctx.db.system.get(a.storageId);
    if (!meta || !(await claimUpload(ctx, a.storageId, biz, "receipt", me.userId)).fresh) return lost;
    const refuse = async (error: string) => { await deleteFile(ctx, a.storageId, biz); return { error }; };
    const type = (meta.contentType ?? "").split(";")[0].trim().toLowerCase();
    if (meta.size > MAX_FILE) return await refuse("That file is over 15 MB.");
    if ((e.files ?? []).length >= MAX_FILES) return await refuse(`A transaction holds up to ${MAX_FILES} receipts.`);
    if (!RECEIPT.test(type) || canRun(type, a.name)) return await refuse("A receipt has to be a photo or a PDF.");
    const id = String(a.storageId);
    await ctx.db.patch("moneyEntries", e._id, { files: [...(e.files ?? []), { id, name: one(a.name, 120).replace(/[\\/]/g, "-") || "Receipt", storageId: a.storageId, size: meta.size, type, at: Date.now() }], updatedAt: Date.now() });
    return { id };
  },
});
export const detach = mutation({
  args: { id: v.string(), fileId: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    const e = await mustHave(ctx, a.id), f = (e.files ?? []).find((x) => x.id === a.fileId);
    if (!f) return null;
    await deleteFile(ctx, f.storageId, e.businessId ?? null);
    const left = e.files!.filter((x) => x.id !== f.id);
    await ctx.db.patch("moneyEntries", e._id, { files: left.length ? left : undefined, updatedAt: Date.now() });
    return null;
  },
});

// ---------- accounts, categories, settings ----------
const KIND = v.union(v.literal("checking"), v.literal("savings"), v.literal("card"), v.literal("cash"), v.literal("other"));
export async function mustAccount(ctx: MutationCtx, id: string) {
  const n = ctx.db.normalizeId("moneyAccounts", id), a = n ? await ctx.db.get("moneyAccounts", n) : null;
  if (!a) throw new ConvexError("That account isn't here any more.");
  return a;
}
export const saveAccount = mutation({
  args: { id: v.optional(v.string()), name: v.string(), kind: KIND, last4: v.optional(v.union(v.string(), v.null())), closed: v.optional(v.boolean()) },
  handler: async (ctx, a): Promise<Id<"moneyAccounts">> => {
    await requireAll(ctx, "budget");
    const name = one(a.name, 60), last4 = (a.last4 ?? "").replace(/\D/g, "");
    if (!name) throw new ConvexError("Name the account.");
    // Only ever four digits: a whole account number typed here by mistake is refused, never kept.
    if (last4 && last4.length !== 4) throw new ConvexError("Type only the last four digits.");
    const all = await ctx.db.query("moneyAccounts").collect(), cur = a.id ? await mustAccount(ctx, a.id) : null;
    if (all.some((x) => x._id !== cur?._id && !x.closed && x.name.toLowerCase() === name.toLowerCase() && (x.last4 ?? "") === last4)) throw new ConvexError("You already have an account with that name.");
    // Left out on a change, the digits stay as they are (the connector never handles them).
    const p = { name, kind: a.kind, last4: a.last4 === undefined ? cur?.last4 : last4 || undefined, closed: a.closed || undefined };
    if (cur) { await ctx.db.patch("moneyAccounts", cur._id, p); return cur._id; }
    if (all.length >= 50) throw new ConvexError("That's the most accounts a business can have.");
    return await ctx.db.insert("moneyAccounts", { ...p, createdAt: Date.now() });
  },
});

/** An account added by mistake. Only an empty one: anything ever on it, or a bank connected to it, and it can only be closed. */
export const removeAccount = mutation({
  args: { id: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    const id = ctx.db.normalizeId("moneyAccounts", a.id), cur = id ? await ctx.db.get("moneyAccounts", id) : null;
    if (!id || !cur) return null;
    const used = (await ctx.db.query("moneyEntries").withIndex("by_account", (q) => q.eq("accountId", id)).first()) || (await ctx.db.query("moneyImports").collect()).some((i) => i.accountId === id)
      || (await ctx.db.query("moneyBanks").collect()).some((b) => b.accounts.some((x) => x.accountId === id));
    if (used) throw new ConvexError("Only an empty account can be removed. Mark this one closed instead, and its transactions stay.");
    await ctx.db.delete("moneyAccounts", id);
    await audit(ctx, { kind: "deleted", text: `removed the empty account ${cur.name}`, where: "Budget", link: "/budget/setup" });
    return null;
  },
});

/** Rename, move to another tax line, or hide a category; or add one. Never deleted: lines filed under it keep it. */
export const saveCategory = mutation({
  args: { key: v.optional(v.string()), name: v.string(), group: v.optional(v.union(v.literal("income"), v.literal("expense"), v.literal("neutral"))), line: v.optional(v.union(v.string(), v.null())), pct: v.optional(v.number()), hidden: v.optional(v.boolean()), car: v.optional(v.boolean()) },
  handler: async (ctx, a): Promise<string> => {
    await requireAll(ctx, "budget");
    const { list, map } = await catsOf(ctx), cur = a.key ? map.get(a.key) : undefined;
    if (a.key && !cur) throw new ConvexError("That category isn't here any more.");
    const name = one(a.name, 50), group = cur?.group ?? a.group ?? "expense";
    if (!name) throw new ConvexError("Name the category.");
    if (list.some((c) => c.key !== cur?.key && c.name.toLowerCase() === name.toLowerCase())) throw new ConvexError(`There's already a category called ${name}.`);
    const line = group === "neutral" ? null : a.line === undefined ? cur?.line ?? (group === "income" ? "6" : "27b") : a.line;
    const income = line === "1" || line === "6";
    if (line !== null && (!TAX_LINES.some((l) => l.line === line) || income !== (group === "income"))) throw new ConvexError("Pick a tax line for that kind of category.");
    if (group === "income" && line === null) throw new ConvexError("Income always has a tax line.");
    const pct = group === "income" ? 100 : Math.round(a.pct ?? cur?.pct ?? 100); // income counts whole, always
    if (!(pct >= 0 && pct <= 100)) throw new ConvexError("The share written off is between 0 and 100%.");
    const row = cur ? (await ctx.db.query("moneyCategories").collect()).find((r) => r.key === cur.key) : null;
    if (!cur && list.length >= 150) throw new ConvexError("That's the most categories a business can have.");
    const p = { name, line, hidden: a.hidden || undefined, ...(group === "expense" ? { car: a.car ?? cur?.car ?? (!cur && line === "9") } : {}), ...(cur && !cur.custom ? {} : { group, pct: group === "neutral" ? 0 : pct }) };
    if (row) { await ctx.db.patch("moneyCategories", row._id, p); return row.key; }
    const key = cur?.key ?? `own_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    await ctx.db.insert("moneyCategories", { key, ...p });
    return key;
  },
});

export const saveSettings = mutation({
  args: { setAsidePct: v.optional(v.number()), car: v.optional(v.union(v.literal("miles"), v.literal("actual"))) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    if (a.setAsidePct !== undefined && !(a.setAsidePct >= 0 && a.setAsidePct <= 60)) throw new ConvexError("Pick a share between 0 and 60%.");
    const p = { ...(a.setAsidePct !== undefined ? { setAsidePct: Math.round(a.setAsidePct * 10) / 10 } : {}), ...(a.car ? { car: a.car } : {}) };
    const row = await ctx.db.query("moneySettings").first();
    if (row) await ctx.db.patch("moneySettings", row._id, p); else await ctx.db.insert("moneySettings", p);
    return null;
  },
});

// ---------- budgets ----------
/** Each category's amount for a month, what's used, the pace, and what the three months before it averaged. */
export const budgets = query({
  args: { month: v.string(), tz: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    if (!isMonth(a.month)) throw new ConvexError("Pick a month.");
    const { list, map } = await catsOf(ctx), first = `${addMonths(a.month, -3)}-01`, start = `${a.month}-01`;
    const { rows } = await moneyIn(ctx, first, monthEnd(a.month), a.tz), lines = rows.map((r) => r.line), today = dayIn(Date.now(), a.tz);
    const now = totalsOf(lines, map, start), before = totalsOf(lines, map, first, monthEnd(addMonths(a.month, -1)));
    const set = budgetsFor(await ctx.db.query("moneyBudgets").collect(), a.month);
    const cats = list.filter((c) => c.group === "expense" && (!c.hidden || set.has(c.key))).map((c) => {
      const spent = now.byCategory[c.key] ?? 0, b = set.get(c.key) ?? 0;
      return { key: c.key, name: c.name, budgetCents: b, spentCents: spent, usualCents: Math.max(0, Math.round((before.byCategory[c.key] ?? 0) / 3)), pace: b ? paceOf(spent, b, a.month, today) : null };
    });
    const total = cats.filter((c) => c.budgetCents), spent = total.reduce((t, c) => t + c.spentCents, 0);
    return { month: a.month, cats, budgetCents: total.reduce((t, c) => t + c.budgetCents, 0), spentCents: spent, otherCents: now.outCents - spent, // hidden categories too: their spending still counts
      unsorted: now.unsorted, inCents: now.inCents };
  },
});
/** An amount from this month on. Months before keep what they had; an amount set later on stays too. */
export const saveBudget = mutation({
  args: { category: v.string(), month: v.string(), cents: v.number() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    if (!isMonth(a.month)) throw new ConvexError("Pick a month.");
    if (!Number.isInteger(a.cents) || a.cents < 0 || a.cents > MAX_CENTS) throw new ConvexError("Type the amount for a month.");
    if ((await mustCategory(ctx, a.category)).group !== "expense") throw new ConvexError("A budget is for a kind of spending.");
    const all = await ctx.db.query("moneyBudgets").collect(), row = all.find((r) => r.category === a.category && r.from === a.month);
    if (row) await ctx.db.patch("moneyBudgets", row._id, { cents: a.cents }); else await ctx.db.insert("moneyBudgets", { category: a.category, from: a.month, cents: a.cents });
    return null;
  },
});
