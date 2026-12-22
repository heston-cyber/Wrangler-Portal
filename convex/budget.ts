// Budget (D241; read-back approved by Heston, Dec 22): the money center in Finances. This file is the everyday part:
// the Overview, the list of transactions, categories, budgets, accounts and receipts. Bank files are budgetImport.ts;
// taxes, mileage and recurring bills are budgetTax.ts. The sums themselves are lib/money.ts.
//
// Who (BG-D2): the owner, and somebody they gave the Budget switch. Never an Editor, a client or a vendor. Every function
// starts with requireAll(ctx, "budget"). The Claude connector has none of these (lib/siteActions.ts).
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
import { catsOf, dayIn, entriesIn, has, liveByKey, liveLines, moneyIn, namer, rangeOk, settingsOf, stands, type Entry, type Row } from "./lib/budgetRead";
import { TAX_LINES, addDays, addMonths, budgetsFor, counts, daysBetween, feeBetween, guessCategory, isDay, isMonth, isUnsorted, matchesFor, monthEnd, monthsOf, paceOf, ruleWords, totalsOf, type Category } from "./lib/money";

export const MAX_CENTS = 1_000_000_000; // $10,000,000 on one line
export const MAX_FILES = 5, MAX_FILE = 15 * 1024 * 1024;
const RECEIPT = /^(?:image\/(?:png|jpeg|webp|gif|heic|heif|avif)|application\/pdf)$/;
const GONE = "That transaction isn't here any more.";
const who = (me: Me) => me.name?.trim() || me.email;
export const one = (s: string | undefined | null, max: number) => tidyName((s ?? "").replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff<>]/g, " "), max);
export const usd = (cents: number) => `$${(Math.abs(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export async function mustHave(ctx: MutationCtx, id: string): Promise<Entry> {
  const n = ctx.db.normalizeId("moneyEntries", id), e = n ? await ctx.db.get(n) : null;
  if (!e || e.gone) throw new ConvexError(GONE);
  return e;
}
export async function mustCategory(ctx: MutationCtx, key: string): Promise<Category> {
  const c = (await catsOf(ctx)).map.get(key);
  if (!c) throw new ConvexError("That category isn't here any more.");
  return c;
}
/** Putting a line on a project needs Projects, as everything filed on one does. */
export async function projectFor(ctx: MutationCtx, id: string): Promise<Id<"projects">> {
  await requireAll(ctx, "projects");
  const n = ctx.db.normalizeId("projects", id);
  if (!n || !(await ctx.db.get(n))) throw new ConvexError("That project isn't here any more.");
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
    const { rows } = await moneyIn(ctx, from, a.to, a.tz);
    const lines = rows.map((r) => r.line), t = totalsOf(lines, map, a.from, a.to);
    const months = new Map(monthsOf(from, `${month}-01`).slice(-12).map((m) => [m, { month: m, inCents: 0, outCents: 0 }]));
    let invoiceCents = 0;
    for (const { line, live } of rows) {
      const m = months.get(line.day.slice(0, 7));
      if (m) for (const c of counts(line, map)) if (c.group === "income") m.inCents += c.cents; else m.outCents += c.cents;
      if (live && live.kind !== "vendor" && line.day >= a.from) invoiceCents += line.cents;
    }
    const budgets = budgetsFor(await ctx.db.query("moneyBudgets").collect(), month), used = totalsOf(lines, map, `${month}-01`, monthEnd(month) < a.to ? monthEnd(month) : a.to);
    const byCategory = list.filter((c) => t.byCategory[c.key]).map((c) => ({ key: c.key, name: c.name, group: c.group, cents: t.byCategory[c.key] })).sort((x, y) => y.cents - x.cents);
    return {
      from: a.from, to: a.to, inCents: t.inCents, outCents: t.outCents, leftCents: t.leftCents, invoiceCents, byCategory, unsorted: t.unsorted, months: [...months.values()], month,
      budgets: list.filter((c) => budgets.has(c.key)).map((c) => { const b = budgets.get(c.key)!, spent = used.byCategory[c.key] ?? 0; return { key: c.key, name: c.name, budgetCents: b, spentCents: spent, pace: paceOf(spent, b, month, today) }; })
        .sort((x, y) => y.spentCents / y.budgetCents - x.spentCents / x.budgetCents),
      empty: !rows.length,
    };
  },
});

// ---------- the list ----------
const SHOW = v.union(v.literal("all"), v.literal("unsorted"), v.literal("in"), v.literal("out"), v.literal("receipt"));
const day0 = (a: Row, b: Row) => (a.line.day < b.line.day ? 1 : a.line.day > b.line.day ? -1 : (b.entry?.createdAt ?? 0) - (a.entry?.createdAt ?? 0));

export const transactions = query({
  args: { from: v.string(), to: v.string(), tz: v.string(), show: v.optional(SHOW), accountId: v.optional(v.string()), category: v.optional(v.string()), text: v.optional(v.string()), limit: v.optional(v.number()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    rangeOk(a.from, a.to);
    const { map } = await catsOf(ctx), { rows, live } = await moneyIn(ctx, a.from, a.to, a.tz);
    const taken = new Set<string>();
    const show = a.show ?? "all", text = (a.text ?? "").trim().toLowerCase().slice(0, 100), limit = Math.min(Math.max(Math.round(a.limit ?? 200), 1), 1000);
    const names = await namer(ctx, text ? rows.length : Math.min(rows.length, limit));
    const accounts = new Map((await ctx.db.query("moneyAccounts").collect()).map((x) => [x._id as string, x.name]));
    for (const r of rows) for (const k of r.entry?.pair?.keys ?? []) taken.add(k);
    const wanted: Array<Row & { found?: Awaited<ReturnType<typeof names.payee>> }> = [];
    for (const r of rows.sort(day0)) {
      const { line, entry } = r;
      if (a.accountId && entry?.accountId !== a.accountId) continue;
      if (a.category && line.category !== a.category && !(line.paired && a.category === "fees" && line.feeCents)) continue;
      if (show === "unsorted" && !isUnsorted(line, map)) continue;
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
    const out = [], free = live.filter((x) => x.cents && !taken.has(x.key));
    for (const { line, entry: e, live: l, found } of wanted.slice(0, limit)) {
      const unsorted = isUnsorted(line, map), n = l ? found ?? await names.payee(l) : null;
      const guess = e && unsorted ? guessCategory(`${e.bankText ?? ""} ${e.payee}`, e.cents) : null;
      out.push({
        key: l ? l.key : (e!._id as string), id: e?._id ?? null, day: line.day, cents: line.cents, payee: n ? n.payee : e!.payee, detail: n ? n.detail : e!.note ?? null, to: n?.to ?? null,
        category: line.category, unsorted, guess: guess && map.has(guess) && !map.get(guess)!.hidden ? guess : null, paired: !!line.paired, feeCents: line.feeCents ?? 0, broken: !!e?.pair && !line.paired,
        // Worth a look before it's sorted: a payment WP already counted could be this same money.
        match: !!e && unsorted && matchesFor({ day: e.day, cents: e.cents, text: `${e.bankText ?? ""} ${e.payee}` }, free).length > 0,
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
    const n = ctx.db.normalizeId("moneyEntries", a.id), e = n ? await ctx.db.get(n) : null;
    if (!e || e.gone) return null;
    const { map } = await catsOf(ctx), names = await namer(ctx, 1);
    const files = [];
    for (const f of e.files ?? []) files.push({ id: f.id, name: f.name, size: f.size, type: f.type, url: await ctx.storage.getUrl(f.storageId) });
    const shown = async (key: string) => { const l = await liveByKey(ctx, key, a.tz); return l ? { key, day: l.day, cents: l.cents, ...(await names.payee(l)) } : null; };
    const paid = e.pair ? await Promise.all(e.pair.keys.map(shown)) : [], keys = new Set(paid.flatMap((p) => (p ? [p.key] : [])));
    const options = [];
    if (!stands(e, keys)) for (const m of matchesFor({ day: e.day, cents: e.cents, text: `${e.bankText ?? ""} ${e.payee}` }, await freeLive(ctx, e, a.tz)).slice(0, 3)) {
      options.push({ keys: m.keys, feeCents: m.feeCents, lines: (await Promise.all(m.keys.map(shown))).filter((x) => x !== null) });
    }
    const guess = guessCategory(`${e.bankText ?? ""} ${e.payee}`, e.cents);
    return {
      _id: e._id, day: e.day, cents: e.cents, payee: e.payee, bankText: e.bankText ?? null, category: e.category && map.has(e.category) ? e.category : null, note: e.note ?? null, accountId: e.accountId ?? null,
      project: await names.project(e.projectId), source: e.source, fromFile: !!e.importKey, files, createdBy: e.createdBy, guess: guess && !map.get(guess)?.hidden ? guess : null,
      words: ruleWords(e.bankText ?? e.payee, e.payee),
      pair: stands(e, keys) ? { feeCents: e.pair!.feeCents, lines: paid.filter((x) => x !== null) } : null, broken: !!e.pair && !stands(e, keys), options,
      double: await inLedger(ctx, e),
    };
  },
});
/** A line and the payment it's paired with are never further apart than this, so what holds a payment is near it. */
export const PAIR_DAYS = 60;
/** The payments that lines on these days are paired with. */
export async function takenIn(ctx: Parameters<typeof liveLines>[0], from: string, to: string, not?: Entry["_id"]) {
  return new Set((await entriesIn(ctx, from, to)).flatMap((x) => (x._id === not ? [] : x.pair?.keys ?? [])));
}
/** The payments near this line's day that no other line is paired with. */
async function freeLive(ctx: Parameters<typeof liveLines>[0], e: Entry, tz: string) {
  const near = (await liveLines(ctx, tz)).filter((l) => l.cents && Math.abs(daysBetween(l.day, e.day)) <= 15);
  if (!near.length) return [];
  const taken = await takenIn(ctx, addDays(e.day, -15 - PAIR_DAYS), addDays(e.day, 15 + PAIR_DAYS), e._id);
  return near.filter((l) => !taken.has(l.key));
}
/** The same cost typed into the project's ledger by hand: it would count twice in that project's profit. */
async function inLedger(ctx: Parameters<typeof liveLines>[0], e: Entry): Promise<boolean> {
  if (!e.projectId || e.cents >= 0) return false;
  const near = (d: string) => Math.abs(daysBetween(d, e.day)) <= 14;
  return (await ctx.db.query("ledgerEntries").withIndex("by_project", (q) => q.eq("projectId", e.projectId!)).collect()).some((x) => x.kind === "cost" && !x.draft && !x.vendorInvoiceId && x.cents === -e.cents && near(x.date));
}

// ---------- writing ----------

/** Add a line, or change one. A bank's line keeps its day, amount and account: those are the bank's to say. */
export const save = mutation({
  args: {
    id: v.optional(v.string()), day: v.string(), cents: v.number(), payee: v.string(), category: v.optional(v.union(v.string(), v.null())),
    accountId: v.optional(v.union(v.string(), v.null())), projectId: v.optional(v.union(v.string(), v.null())), note: v.optional(v.union(v.string(), v.null())),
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
      if (cur?.pair && (cur.cents !== a.cents || cur.day !== a.day)) throw new ConvexError("This is paired with a payment. Unpair it first, then change the amount or day.");
      p.day = a.day; p.cents = a.cents;
      if (a.accountId !== undefined) p.accountId = a.accountId ? (await mustAccount(ctx, a.accountId))._id : undefined;
    }
    if (a.category !== undefined) p.category = a.category ? (await mustCategory(ctx, a.category)).key : undefined;
    if (a.projectId !== undefined && (a.projectId ?? null) !== (cur?.projectId ?? null)) {
      if (!a.projectId) await requireAll(ctx, "projects");
      p.projectId = a.projectId ? await projectFor(ctx, a.projectId) : undefined; p.tagged = a.projectId ? "yes" : undefined;
    }
    if (a.note !== undefined) p.note = one(a.note, 500) || undefined;
    if (cur) { await ctx.db.patch(cur._id, p); return cur._id; }
    return await ctx.db.insert("moneyEntries", { source: "hand", createdBy: who(me), createdAt: Date.now(), ...p } as never);
  },
});

/** One category for up to 500 lines at once ("Accept all" sends each its own). Lines paired with a payment stay as they are. */
export const sort = mutation({
  args: { items: v.array(v.object({ id: v.string(), category: v.union(v.string(), v.null()) })) },
  handler: async (ctx, { items }) => {
    await requireAll(ctx, "budget");
    if (items.length > 500) throw new ConvexError("That's more than 500 at once. Do them in two goes.");
    const { map } = await catsOf(ctx), now = Date.now();
    let n = 0;
    for (const x of items) {
      if (x.category && !map.has(x.category)) throw new ConvexError("That category isn't here any more.");
      const id = ctx.db.normalizeId("moneyEntries", x.id), e = id ? await ctx.db.get(id) : null;
      if (!e || e.gone) continue;
      // Sorting a line whose payment has gone settles it: from here on it's a line like any other.
      if (e.pair) { const live = await Promise.all(e.pair.keys.map((k) => liveByKey(ctx, k, "America/Chicago"))); if (live.every(Boolean)) continue; }
      await ctx.db.patch(e._id, { category: x.category ?? undefined, pair: undefined, updatedAt: now });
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
    const id = ctx.db.normalizeId("moneyEntries", a.id), e = id ? await ctx.db.get(id) : null;
    if (!e || e.gone) return null;
    for (const f of e.files ?? []) await deleteFile(ctx, f.storageId, e.businessId ?? null);
    if (e.importKey) await ctx.db.patch(e._id, { gone: true, files: undefined, pair: undefined, projectId: undefined, tagged: undefined, updatedAt: Date.now() });
    else await ctx.db.delete(e._id);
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
    if (live.some((l) => !l || !l.cents)) throw new ConvexError("That payment isn't here any more.");
    const fee = feeBetween(e.cents, live.map((l) => l!.cents));
    if (fee === null) throw new ConvexError("The amounts are too far apart to be the same money.");
    if (live.some((l) => Math.abs(daysBetween(l!.day, e.day)) > PAIR_DAYS)) throw new ConvexError("Those are more than two months apart, so they can't be the same money.");
    const taken = await takenIn(ctx, addDays(e.day, -2 * PAIR_DAYS), addDays(e.day, 2 * PAIR_DAYS), e._id);
    if (keys.some((k) => taken.has(k))) throw new ConvexError("Another transaction is already paired with that payment.");
    await ctx.db.patch(e._id, { pair: { keys, feeCents: fee }, category: undefined, projectId: undefined, tagged: undefined, updatedAt: Date.now() });
    return { feeCents: fee };
  },
});
export const unpair = mutation({
  args: { id: v.string() },
  handler: async (ctx, a) => { await requireAll(ctx, "budget"); await ctx.db.patch((await mustHave(ctx, a.id))._id, { pair: undefined, updatedAt: Date.now() }); return null; },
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
    await ctx.db.patch(e._id, { files: [...(e.files ?? []), { id, name: one(a.name, 120).replace(/[\\/]/g, "-") || "Receipt", storageId: a.storageId, size: meta.size, type, at: Date.now() }], updatedAt: Date.now() });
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
    await ctx.db.patch(e._id, { files: left.length ? left : undefined, updatedAt: Date.now() });
    return null;
  },
});

// ---------- accounts, categories, settings ----------
const KIND = v.union(v.literal("checking"), v.literal("savings"), v.literal("card"), v.literal("cash"), v.literal("other"));
export async function mustAccount(ctx: MutationCtx, id: string) {
  const n = ctx.db.normalizeId("moneyAccounts", id), a = n ? await ctx.db.get(n) : null;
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
    const p = { name, kind: a.kind, last4: last4 || undefined, closed: a.closed || undefined };
    if (cur) { await ctx.db.patch(cur._id, p); return cur._id; }
    if (all.length >= 50) throw new ConvexError("That's the most accounts a business can have.");
    return await ctx.db.insert("moneyAccounts", { ...p, createdAt: Date.now() });
  },
});

/** Rename, move to another tax line, or hide a category; or add one. Never deleted: lines filed under it keep it. */
export const saveCategory = mutation({
  args: { key: v.optional(v.string()), name: v.string(), group: v.optional(v.union(v.literal("income"), v.literal("expense"), v.literal("neutral"))), line: v.optional(v.union(v.string(), v.null())), pct: v.optional(v.number()), hidden: v.optional(v.boolean()) },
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
    const pct = Math.round(a.pct ?? cur?.pct ?? 100);
    if (!(pct >= 0 && pct <= 100)) throw new ConvexError("The share written off is between 0 and 100%.");
    const row = cur ? (await ctx.db.query("moneyCategories").collect()).find((r) => r.key === cur.key) : null;
    if (!cur && list.length >= 150) throw new ConvexError("That's the most categories a business can have.");
    const p = { name, line, hidden: a.hidden || undefined, ...(cur && !cur.custom ? {} : { group, pct: group === "neutral" ? 0 : pct }) };
    if (row) { await ctx.db.patch(row._id, p); return row.key; }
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
    if (row) await ctx.db.patch(row._id, p); else await ctx.db.insert("moneySettings", p);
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
    const total = cats.filter((c) => c.budgetCents);
    return { month: a.month, cats, budgetCents: total.reduce((t, c) => t + c.budgetCents, 0), spentCents: total.reduce((t, c) => t + c.spentCents, 0), otherCents: cats.reduce((t, c) => t + (c.budgetCents ? 0 : c.spentCents), 0), unsorted: now.unsorted, inCents: now.inCents };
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
    if (row) await ctx.db.patch(row._id, { cents: a.cents }); else await ctx.db.insert("moneyBudgets", { category: a.category, from: a.month, cents: a.cents });
    return null;
  },
});
