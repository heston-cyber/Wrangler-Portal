// Budget (B3): the year's write-offs by Schedule C line, mileage, what to set aside, the accountant's file, and the bills
// that come back. It adds up what's recorded; it doesn't file anything, and the page says so. The sums are lib/money.ts.
import { v, ConvexError } from "convex/values";
import { mutation, query, mutationAlways } from "./lib/functions";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAll } from "./lib/access";
import { businessInScope } from "./lib/business";
import { audit } from "./lib/audit";
import { one, projectFor } from "./budget";
import { catsOf, dayIn, moneyIn, namer, newestIn, settingsOf, taxPaidFor, twiceIn, type Ctx } from "./lib/budgetRead";
import { MILE_RATES, OFTEN_NAME, addDays, byMiles, findRecurring, isDay, isUnsorted, lineIn, lineName, mileRate, milesOf, taxesOf } from "./lib/money";

const yearOk = (y: number) => { if (!Number.isInteger(y) || y < 2000 || y > 2100) throw new ConvexError("Pick a year."); };
const MAX_TRIPS = 3000;
async function tripsIn(ctx: Ctx, from: string, to: string): Promise<Doc<"moneyTrips">[]> {
  const biz = businessInScope(ctx);
  return biz ? await ctx.db.query("moneyTrips").withIndex("by_business_day", (q) => q.eq("businessId", biz).gte("day", from).lte("day", to)).take(MAX_TRIPS) : [];
}

export const taxes = query({
  args: { year: v.number(), tz: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    yearOk(a.year);
    const from = `${a.year}-01-01`, to = `${a.year}-12-31`;
    const { list, map } = await catsOf(ctx), s = await settingsOf(ctx), got = await moneyIn(ctx, from, to, a.tz), { rows } = got, trips = await tripsIn(ctx, from, to);
    const t = taxesOf(rows.map((r) => r.line), trips, list, { ...s, year: a.year, taxPaidCents: await taxPaidFor(ctx, a.year) }), miles = milesOf(trips), names = await namer(ctx, trips.length);
    const open = rows.filter((r) => isUnsorted(r.line, map));
    const flags = await twiceIn(ctx, got, got.entries, map, { entries: got.entries, from }, from, to), twice = rows.filter((r) => r.entry && flags.has(r.entry._id) && !isUnsorted(r.line, map));
    const bare = rows.filter((r) => r.entry && !r.entry.files?.length && r.line.cents < 0 && map.get(r.line.category ?? "")?.group === "expense");
    const out = [];
    for (const x of [...trips].reverse()) out.push({ _id: x._id, day: x.day, miles10: x.miles10, purpose: x.purpose, from: x.from ?? null, to: x.to ?? null, project: await names.project(x.projectId), cents: Math.round((x.miles10 * (mileRate(x.day)?.rate ?? 0)) / 100) });
    return {
      year: a.year, ...t, setAsidePct: s.setAsidePct, car: s.car, miles: { rows: miles.rows, miles10: miles.miles10, cents: miles.cents, noRate10: miles.noRate10 }, trips: out,
      unsorted: { count: open.length, outCents: open.reduce((n, r) => n + Math.max(0, -r.line.cents), 0), inCents: open.reduce((n, r) => n + Math.max(0, r.line.cents), 0) },
      twice: { count: twice.length, cents: twice.reduce((n, r) => n + Math.abs(r.line.cents), 0) },
      // The IRS asks for a receipt from $75 up (and for lodging at any price).
      noReceipt: { count: bare.length, over75: bare.filter((r) => r.line.cents <= -7500).length },
      empty: !rows.length && !trips.length,
    };
  },
});

// ---------- mileage ----------
export const saveTrip = mutation({
  args: { id: v.optional(v.string()), day: v.string(), miles: v.number(), roundTrip: v.optional(v.boolean()), purpose: v.string(), from: v.optional(v.string()), to: v.optional(v.string()), projectId: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, a): Promise<Id<"moneyTrips">> => {
    const me = await requireAll(ctx, "budget");
    if (!isDay(a.day) || a.day > addDays(new Date().toISOString().slice(0, 10), 1)) throw new ConvexError("Pick the day you drove.");
    if (a.day < MILE_RATES[0].from) throw new ConvexError(`Budget has the IRS's rates from ${MILE_RATES[0].from.slice(0, 4)} on.`);
    const miles10 = Math.round(a.miles * 10) * (a.roundTrip ? 2 : 1), purpose = one(a.purpose, 160);
    if (!(miles10 > 0 && miles10 <= 50_000)) throw new ConvexError("Type the miles you drove.");
    if (!purpose) throw new ConvexError("Say what the drive was for. The IRS asks for it.");
    const id = a.id ? ctx.db.normalizeId("moneyTrips", a.id) : null, cur = id ? await ctx.db.get("moneyTrips", id) : null;
    if (a.id && !cur) throw new ConvexError("That drive isn't here any more.");
    const p: Partial<Doc<"moneyTrips">> = { day: a.day, miles10, purpose, from: one(a.from, 100) || undefined, to: one(a.to, 100) || undefined };
    if (a.projectId !== undefined && (a.projectId ?? null) !== (cur?.projectId ?? null)) { if (!a.projectId) await requireAll(ctx, "projects"); p.projectId = a.projectId ? await projectFor(ctx, a.projectId) : undefined; }
    if (cur) { await ctx.db.patch("moneyTrips", cur._id, p); return cur._id; }
    if ((await tripsIn(ctx, `${a.day.slice(0, 4)}-01-01`, `${a.day.slice(0, 4)}-12-31`)).length >= MAX_TRIPS) throw new ConvexError("That's the most drives one year can hold.");
    return await ctx.db.insert("moneyTrips", { createdBy: me.name?.trim() || me.email, createdAt: Date.now(), ...p } as never);
  },
});
export const removeTrip = mutation({
  args: { id: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    const id = ctx.db.normalizeId("moneyTrips", a.id), t = id ? await ctx.db.get("moneyTrips", id) : null;
    if (!id || !t) return null;
    await ctx.db.delete("moneyTrips", id);
    await audit(ctx, { kind: "deleted", text: `removed a drive (${t.miles10 / 10} miles, ${t.day})`, where: "Budget", link: "/budget/taxes" });
    return null;
  },
});

// ---------- the accountant's file ----------
/** Everything behind the year's totals, a row each. The page makes the files from this. */
export const forAccountant = query({
  args: { year: v.number(), tz: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    yearOk(a.year);
    const from = `${a.year}-01-01`, to = `${a.year}-12-31`;
    const { list, map } = await catsOf(ctx), s = await settingsOf(ctx), { rows } = await moneyIn(ctx, from, to, a.tz), trips = await tripsIn(ctx, from, to), names = await namer(ctx, rows.length);
    const taxLine = (l: string) => `${lineIn(l, a.year)} ${lineName(l)}`;
    const accounts = new Map((await ctx.db.query("moneyAccounts").collect()).map((x) => [x._id as string, x.name])), lines = [];
    for (const { line, entry: e, live: l } of rows.sort((x, y) => (x.line.day < y.line.day ? -1 : x.line.day > y.line.day ? 1 : 0))) {
      const c = map.get(line.category ?? ""), n = l ? await names.payee(l) : null, fee = line.paired ? map.get("fees") : undefined;
      lines.push({
        day: line.day, payee: n ? n.payee : e!.payee, detail: n ? n.detail : [e!.note, e!.bankText].filter(Boolean).join(" · ") || null, cents: line.cents,
        category: line.paired ? "Paired with a payment already counted" : (c && e?.taxYear && c.key === "income_tax" ? `${c.name} (for ${e.taxYear})` : c?.name) ?? "Not sorted", taxLine: line.paired ? null : c?.line ? taxLine(c.line) : null,
        counts: line.paired ? "No" : !c ? "No, not sorted" : c.group === "neutral" ? "No" : !c.line ? "No, not a write-off" : byMiles(c, s.car) ? "No, covered by miles" : c.pct < 100 ? `Yes, ${c.pct}%` : "Yes", feeCents: line.feeCents ?? 0, feeLine: fee?.line && line.feeCents ? taxLine(fee.line) : null,
        account: e?.accountId ? accounts.get(e.accountId) ?? null : null, project: (await names.project(e?.projectId ?? l?.projectId))?.name ?? null, receipts: e?.files?.length ?? 0,
      });
    }
    return {
      year: a.year, taxes: taxesOf(rows.map((r) => r.line), trips, list, { ...s, year: a.year, taxPaidCents: await taxPaidFor(ctx, a.year) }), setAsidePct: s.setAsidePct, car: s.car, lines,
      trips: trips.map((x) => ({ day: x.day, miles: x.miles10 / 10, purpose: x.purpose, from: x.from ?? null, to: x.to ?? null, rate: (mileRate(x.day)?.rate ?? 0) / 1000 })), mileRows: milesOf(trips).rows,
    };
  },
});
export const logExport = mutationAlways({
  args: { year: v.number() },
  handler: async (ctx, a) => { await requireAll(ctx, "budget"); yearOk(a.year); await audit(ctx, { kind: "export", text: `downloaded the accountant's file for ${a.year}`, where: "Budget", link: "/budget/taxes" }); return null; },
});

// ---------- recurring ----------
/** Bills and subscriptions found in the last two years of spending (a yearly one shows twice in that), or in the newest lines
 *  when that's more than one page can read. */
export const recurring = query({
  args: { tz: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    const today = dayIn(Date.now(), a.tz), { map } = await catsOf(ctx), s = await settingsOf(ctx), skip = new Set(s.notBills);
    // Only what the business typed in or brought from its bank: vendor payments follow jobs, not the calendar. Transfers
    // and personal lines aren't the business's bills. One that isn't sorted yet still shows, so it can be.
    const spend = (await newestIn(ctx, addDays(today, -770), today)).filter((e) => !e.pair && (!e.category || map.get(e.category)?.group !== "neutral"));
    const all = findRecurring(spend.map((e) => ({ day: e.day, cents: e.cents, payee: e.payee, category: e.category && map.has(e.category) ? e.category : null })), today);
    const shown = all.filter((r) => !skip.has(r.key)), live = shown.filter((r) => !r.ended);
    return {
      today, bills: shown.map((r) => ({ ...r, often: OFTEN_NAME[r.often], categoryName: r.category ? map.get(r.category)?.name ?? null : null })), yearCents: live.reduce((t, r) => t + r.yearCents, 0),
      monthCents: Math.round(live.reduce((t, r) => t + r.yearCents, 0) / 12), dueCents: live.filter((r) => r.nextDay <= addDays(today, 30)).reduce((t, r) => t + r.lastCents, 0),
      hidden: all.filter((r) => skip.has(r.key)).map((r) => ({ key: r.key, payee: r.payee })),
    };
  },
});
/** "Not a bill": leave this payee out of Recurring, or bring it back. */
export const setBill = mutation({
  args: { key: v.string(), bill: v.boolean() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    const key = one(a.key, 100), row = await ctx.db.query("moneySettings").first(), now = (row?.notBills ?? []).filter((k) => k !== key), next = a.bill || !key ? now : [...now, key];
    if (next.length > 500) throw new ConvexError("That's too many to leave out.");
    if (row) await ctx.db.patch("moneySettings", row._id, { notBills: next }); else await ctx.db.insert("moneySettings", { notBills: next });
    return null;
  },
});
