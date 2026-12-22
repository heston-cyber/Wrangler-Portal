// Budget (D241): what its pages read. Money WP already knows (invoice payments, invoices recorded from outside, vendor
// invoices marked paid) is read from its own records each time and never copied, so a refund or a correction there shows
// here at once, and Budget's income is Reports' revenue for the same days.
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { requireAll } from "./access";
import { businessInScope } from "./business";
import { recalling } from "./together";
import { dayOf } from "./days";
import { label } from "./bookingRows";
import { outsidePayment } from "../invoices";
import { addDays, catMap, categoriesOf, isDay, type Category, type Line, type Live } from "./money";

export type Ctx = QueryCtx | MutationCtx;
export type Entry = Doc<"moneyEntries">;
/** More lines than this in one range isn't added up in part: the page asks for a shorter range. */
export const MAX_LINES = 6000;
const MAX_INVOICES = 2000; // as Reports reads them
export const TOO_MANY = "That's more transactions than one page can add up. Pick a shorter range.";

export const dayIn = (ms: number, tz: string) => { try { return dayOf(ms, tz.slice(0, 64)); } catch { return dayOf(ms, "America/Chicago"); } };
export function rangeOk(from: string, to: string) {
  if (!isDay(from) || !isDay(to) || from > to) throw new ConvexError("Pick a start and an end date.");
}
export const has = async (ctx: Ctx, perm: Parameters<typeof requireAll>[1]) => { try { await requireAll(ctx, perm); return true; } catch { return false; } };

/** What a line of WP's own is: the key a bank line is paired with, and where it opens. */
export type LiveLine = Live & { kind: "invoice" | "past" | "vendor"; title: string; ref: string; clientId?: Id<"clients">; vendorId?: Id<"vendors">; projectId?: Id<"projects">; method?: string; company?: string | null };

/** Each payment on an invoice, on the day it was paid, less what was refunded from it (as Reports counts it). */
export function invoiceLines(i: Doc<"invoices">, tz: string): LiveLine[] {
  if (i.status === "draft" || i.status === "sending") return [];
  const base = { kind: "invoice" as const, title: i.number ?? i.stripe?.number ?? i.title, ref: i._id as string, clientId: i.clientId, projectId: i.projectId, company: i.billTo.company ?? i.billTo.name ?? null };
  const outside = outsidePayment(i);
  const paid = (i.payments ?? []).filter((p) => p.status === "paid");
  const rows = [...paid.map((p) => ({ id: p.id, at: p.at, cents: p.cents - (p.refundedCents ?? 0), stripe: true, method: p.method as string | undefined })), ...(outside ? [{ id: outside.id, at: outside.at, cents: outside.cents, stripe: false, method: outside.method as string | undefined }] : [])];
  if (!rows.length && i.amountPaidCents > 0) rows.push({ id: "paid", at: i.paidAt ?? i.updatedAt, cents: i.amountPaidCents - (i.refundedCents ?? 0), stripe: true, method: undefined });
  // One refunded in full stays, at zero: its bank line is still that payment. It adds nothing and no page lists it.
  return rows.map((r) => ({ ...base, key: `inv:${i._id}:${r.id}`, day: dayIn(r.at, tz), cents: r.cents, stripe: r.stripe, ...(r.method ? { method: r.method } : {}) }));
}
export const pastLines = (r: Doc<"pastInvoices">): LiveLine[] => (r.paidOn && r.paidCents > 0 ? [{ kind: "past", key: `past:${r._id}`, day: r.paidOn, cents: r.paidCents, title: r.number ?? r.title, ref: r.clientId, clientId: r.clientId, projectId: r.projectId }] : []);
export function vendorLines(x: Doc<"vendorInvoices">, tz: string): LiveLine[] {
  if (x.status !== "paid") return [];
  const day = isDay(x.paidOn) ? x.paidOn : x.paidAt ? dayIn(x.paidAt, tz) : null, cents = x.paidCents ?? x.totalCents;
  return day && cents > 0 ? [{ kind: "vendor", key: `vendor:${x._id}`, day, cents: -cents, title: x.number, ref: x._id, vendorId: x.vendorId, projectId: x.projectId }] : [];
}

export async function liveLines(ctx: Ctx, tz: string): Promise<LiveLine[]> {
  const all: LiveLine[] = [];
  for (const i of await ctx.db.query("invoices").withIndex("by_updated").order("desc").take(MAX_INVOICES)) all.push(...invoiceLines(i, tz));
  for (const r of await ctx.db.query("pastInvoices").collect()) all.push(...pastLines(r));
  for (const x of await ctx.db.query("vendorInvoices").withIndex("by_status", (q) => q.eq("status", "paid")).collect()) all.push(...vendorLines(x, tz));
  return all;
}
/** One of them by its key, or null when it isn't there any more (unmarked as paid, or removed). */
export async function liveByKey(ctx: Ctx, key: string, tz: string): Promise<LiveLine | null> {
  const [kind, id] = key.split(":");
  const rows = async (): Promise<LiveLine[]> => {
    if (kind === "inv") { const d = ctx.db.normalizeId("invoices", id ?? ""), i = d && await ctx.db.get(d); return i ? invoiceLines(i, tz) : []; }
    if (kind === "past") { const d = ctx.db.normalizeId("pastInvoices", id ?? ""), r = d && await ctx.db.get(d); return r ? pastLines(r) : []; }
    if (kind === "vendor") { const d = ctx.db.normalizeId("vendorInvoices", id ?? ""), x = d && await ctx.db.get(d); return x ? vendorLines(x, tz) : []; }
    return [];
  };
  return (await rows()).find((l) => l.key === key) ?? null;
}

/** This business's lines on these days, oldest first. Ones taken out (`gone`) never come back from here. */
export async function entriesIn(ctx: Ctx, from: string, to: string): Promise<Entry[]> {
  const biz = businessInScope(ctx);
  if (!biz) return [];
  const rows = await ctx.db.query("moneyEntries").withIndex("by_business_day", (q) => q.eq("businessId", biz).gte("day", from).lte("day", to)).take(MAX_LINES + 1);
  if (rows.length > MAX_LINES) throw new ConvexError(TOO_MANY);
  return rows.filter((e) => !e.gone);
}
export async function catsOf(ctx: Ctx): Promise<{ list: Category[]; map: Map<string, Category> }> {
  const list = categoriesOf(await ctx.db.query("moneyCategories").collect());
  return { list, map: catMap(list) };
}
export async function settingsOf(ctx: Ctx) {
  const biz = businessInScope(ctx);
  const s = await ctx.db.query("moneySettings").first(), b = biz ? await ctx.db.get(biz) : null;
  // BG-D4: each business's own percent; until it picks one, the business reserve in its pricing, else 25.
  const reserve = (b?.estimateRates as { reservePct?: number } | undefined)?.reservePct;
  return { row: s, setAsidePct: s?.setAsidePct ?? (typeof reserve === "number" && reserve > 0 && reserve <= 60 ? reserve : 25), car: s?.car ?? ("miles" as const), notBills: s?.notBills ?? [] };
}

export type Row = { line: Line; entry?: Entry; live?: LiveLine };
/** A bank line whose payments are all still there. When one is gone, the line has nothing to stand for it: it goes back to
 *  "to sort", so its money isn't quietly lost. */
export const stands = (e: Entry, keys: ReadonlySet<string>) => !!e.pair && e.pair.keys.every((k) => keys.has(k));
export const lineOf = (e: Entry, keys: ReadonlySet<string>): Line => (stands(e, keys)
  ? { day: e.day, cents: e.cents, category: null, paired: true, feeCents: e.pair!.feeCents }
  : { day: e.day, cents: e.cents, category: e.pair ? null : e.category ?? null });
export const liveCategory = (l: LiveLine) => (l.kind === "vendor" ? "contractors" : "client_income");

/** Everything in and out on these days: the business's own lines, and WP's. */
export async function moneyIn(ctx: Ctx, from: string, to: string, tz: string): Promise<{ rows: Row[]; live: LiveLine[]; keys: Set<string>; entries: Entry[] }> {
  const live = await liveLines(ctx, tz), keys = new Set(live.map((l) => l.key));
  const entries = await entriesIn(ctx, from, to);
  // An invoice older than the ones read above still holds its pair up.
  for (const e of entries) for (const k of e.pair?.keys ?? []) if (!keys.has(k) && k.startsWith("inv:") && await liveByKey(ctx, k, tz)) keys.add(k);
  const rows: Row[] = entries.map((e) => ({ line: lineOf(e, keys), entry: e }));
  for (const l of live) if (l.cents && l.day >= from && l.day <= to) rows.push({ line: { day: l.day, cents: l.cents, category: liveCategory(l) }, live: l });
  return { rows, live, keys, entries };
}

/** Names for WP's own lines and for projects, for someone who may see them: a client's name needs Payments or Reports, a
 *  vendor's needs Vendor payments, a project's needs Projects. */
export async function namer(ctx: Ctx, many: number) {
  const can = { pay: (await has(ctx, "payments")) || (await has(ctx, "reports")), vendor: await has(ctx, "vendorPayments"), projects: await has(ctx, "projects") };
  const db = (await recalling(ctx, ["clients", "vendors", "projects"], many)).db;
  return {
    can,
    async payee(l: LiveLine): Promise<{ payee: string; detail: string | null; to: string | null }> {
      if (l.kind === "vendor") {
        if (!can.vendor) return { payee: "Vendor payment", detail: null, to: null };
        return { payee: (l.vendorId && (await db.get(l.vendorId))?.name) || "A vendor", detail: `Vendor invoice ${l.title}`, to: `/vendors/${l.vendorId}` };
      }
      if (!can.pay) return { payee: "Invoice payment", detail: null, to: null };
      const name = (l.clientId && (await db.get(l.clientId))?.name) || l.company || "A client";
      return l.kind === "past" ? { payee: name, detail: `${l.title} · recorded from outside WP`, to: `/clients/${l.ref}` } : { payee: name, detail: `${l.title}${l.method ? ` · ${l.method}` : ""}`, to: `/payments/invoices/${l.ref}` };
    },
    async project(id: Id<"projects"> | undefined) { const p = id && can.projects ? await db.get(id) : null; return p ? { _id: p._id, name: label(p) } : null; },
  };
}

/** BG-D5: what Budget's lines cost each project, for the job ledger. Only sorted expenses count (a refund takes off); a
 *  line paired with a vendor payment doesn't, because approving that vendor's invoice already put it in the ledger. */
export function projectCosts(entries: readonly Entry[], cats: ReadonlyMap<string, Category>): Array<{ entry: Entry; cents: number }> {
  return entries.filter((e) => !e.gone && !e.pair && e.category && cats.get(e.category)?.group === "expense").map((e) => ({ entry: e, cents: 0 - e.cents }));
}
