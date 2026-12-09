// Dec 9 (Heston, approved 13:56): invoices the portal never made (an older Stripe account, a check before the portal).
// They're a record only: a number, what was billed, what was paid and when. They count in a client's Billed and Paid
// and in Reports' income on the day they were paid, marked as recorded from outside the portal. They never reach
// Stripe, can't be sent or paid online, and the client never sees them. Money code (Opus, high; independent review).
import { mutation, query } from "./lib/functions";
import { v, ConvexError } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireAll } from "./lib/access";
import { audit } from "./lib/audit";

export const PAST_METHODS = ["check", "cash", "bank", "card", "other"] as const;
export type PastMethod = (typeof PAST_METHODS)[number];
export const PAST_LABEL: Record<PastMethod, string> = { check: "Check", cash: "Cash", bank: "Bank transfer", card: "Card", other: "Other" };
const methodV = v.union(v.literal("check"), v.literal("cash"), v.literal("bank"), v.literal("card"), v.literal("other"));
export const MAX_PAST_CENTS = 100_000_000; // $1,000,000, as an invoice line's cap
const MAX_PER_CLIENT = 500;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (d: string) => DAY.test(d) && !Number.isNaN(Date.parse(`${d}T12:00:00-06:00`)) && new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) === d;
const todayCentral = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
const one = (s: string | undefined | null, max: number) => Array.from((s ?? "").replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩﻿<>{}]/g, " ").replace(/\s+/g, " ").trim()).slice(0, max).join("");
/** Noon Central on a day, for the sums that work in moments. */
export const pastMoment = (day: string) => Date.parse(`${day}T12:00:00-06:00`);

const rowOf = (r: Doc<"pastInvoices">, project?: string | null) => ({
  _id: r._id, clientId: r.clientId, projectId: r.projectId ?? null, project: project ?? null, number: r.number ?? null, title: r.title,
  issuedOn: r.issuedOn, totalCents: r.totalCents, paidCents: r.paidCents, paidOn: r.paidOn ?? null,
  method: r.method ?? null, methodLabel: r.method ? PAST_LABEL[r.method] : null, note: r.note ?? null, createdBy: r.createdBy, createdAt: r.createdAt,
});

/** A client's recorded invoices from outside the portal, newest first. */
export const list = query({
  args: { clientId: v.string() },
  handler: async (ctx, { clientId }) => {
    await requireAll(ctx, "payments");
    const id = ctx.db.normalizeId("clients", clientId);
    if (!id || !(await ctx.db.get(id))) return [];
    const rows = await ctx.db.query("pastInvoices").withIndex("by_client", (q) => q.eq("clientId", id)).collect();
    const out = [];
    for (const r of rows.sort((a, b) => b.issuedOn.localeCompare(a.issuedOn) || b.createdAt - a.createdAt)) {
      const p = r.projectId ? await ctx.db.get(r.projectId) : null;
      out.push(rowOf(r, p ? (p.jobNumber ? `${p.jobNumber} ${p.name}` : p.name) : null));
    }
    return out;
  },
});

/** Record one (or change it). Amounts in cents. Paid nothing: leave paidCents at 0 and paidOn out. */
export const save = mutation({
  args: {
    id: v.optional(v.id("pastInvoices")), clientId: v.id("clients"), projectId: v.optional(v.union(v.id("projects"), v.null())),
    number: v.optional(v.union(v.string(), v.null())), title: v.string(), issuedOn: v.string(), totalCents: v.number(),
    paidCents: v.optional(v.number()), paidOn: v.optional(v.union(v.string(), v.null())), method: v.optional(v.union(methodV, v.null())), note: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, a): Promise<Id<"pastInvoices">> => {
    const me = await requireAll(ctx, "payments");
    const client = await ctx.db.get(a.clientId); // row-level rules: this business's only
    if (!client) throw new ConvexError("This client doesn't exist any more.");
    const project = a.projectId ? await ctx.db.get(a.projectId) : null;
    if (a.projectId && (!project || project.clientId !== client._id)) throw new ConvexError("That project isn't one of this client's.");
    const title = one(a.title, 120);
    if (!title) throw new ConvexError("Say what it was for.");
    const total = Math.round(a.totalCents), paid = Math.round(a.paidCents ?? 0);
    if (!Number.isFinite(total) || total <= 0 || total > MAX_PAST_CENTS) throw new ConvexError("Type the invoice's total.");
    if (!Number.isFinite(paid) || paid < 0) throw new ConvexError("The amount paid can't be less than zero.");
    if (paid > total) throw new ConvexError("The amount paid can't be more than the total.");
    const today = todayCentral();
    if (!isDay(a.issuedOn) || a.issuedOn < "2000-01-01") throw new ConvexError("Pick the day it was invoiced.");
    if (a.issuedOn > today) throw new ConvexError("The day it was invoiced can't be in the future.");
    const paidOn = a.paidOn || undefined;
    if (paid > 0 && !paidOn) throw new ConvexError("Pick the day it was paid.");
    if (paidOn && (!isDay(paidOn) || paidOn < "2000-01-01")) throw new ConvexError("Pick the day it was paid.");
    if (paidOn && paidOn > today) throw new ConvexError("The day it was paid can't be in the future.");
    if (paidOn && paid === 0) throw new ConvexError("Type what was paid, or leave the day it was paid empty.");
    const number = one(a.number, 40) || undefined, note = one(a.note, 300) || undefined;
    const now = Date.now();
    const fields = {
      clientId: client._id, projectId: project?._id, number, title, issuedOn: a.issuedOn, totalCents: total, paidCents: paid,
      paidOn: paid > 0 ? paidOn : undefined, method: paid > 0 ? a.method ?? undefined : undefined, note, updatedAt: now,
    };
    const what = `${number ?? title} for ${client.name}`;
    // The same invoice recorded twice would count twice (review, Low 4): not another record's number, and not the
    // number of an invoice the portal made for this client (that one is already counted).
    const have = await ctx.db.query("pastInvoices").withIndex("by_client", (q) => q.eq("clientId", client._id)).collect();
    if (number && have.some((r) => r._id !== a.id && r.number?.toLowerCase() === number.toLowerCase())) throw new ConvexError(`${number} is already recorded for ${client.name}.`);
    if (number && (await ctx.db.query("invoices").withIndex("by_client", (q) => q.eq("clientId", client._id)).collect()).some((i) => (i.number ?? i.stripe?.number ?? "").toLowerCase() === number.toLowerCase())) throw new ConvexError(`${number} is an invoice the portal made, so it's already counted.`);
    if (a.id) {
      const cur = await ctx.db.get(a.id);
      if (!cur) throw new ConvexError("That record isn't here any more.");
      if (cur.clientId !== client._id) throw new ConvexError("A recorded invoice stays with its client. Remove it and record it again under the other one.");
      await ctx.db.patch(a.id, fields);
      await audit(ctx, { kind: "settings", text: `changed a recorded invoice from outside the portal (${what})`, where: "Clients", link: `/clients/${client._id}` });
      return a.id;
    }
    if (have.length >= MAX_PER_CLIENT) throw new ConvexError("That's the most recorded invoices one client can have.");
    const id = await ctx.db.insert("pastInvoices", { ...fields, createdBy: me.name || me.email, createdAt: now });
    await audit(ctx, { kind: "settings", text: `recorded an invoice from outside the portal (${what})`, where: "Clients", link: `/clients/${client._id}` });
    return id;
  },
});

/** Take a record away (it was typed wrong). Nothing in Stripe or on any real invoice changes. */
export const remove = mutation({
  args: { id: v.string() }, // a string, so one that's already gone (or mistyped) is simply not there
  handler: async (ctx, a) => {
    await requireAll(ctx, "payments");
    const id = ctx.db.normalizeId("pastInvoices", a.id);
    const r = id ? await ctx.db.get(id) : null;
    if (!r || !id) return null;
    const c = await ctx.db.get(r.clientId);
    await ctx.db.delete(id);
    await audit(ctx, { kind: "deleted", text: `removed a recorded invoice from outside the portal (${r.number ?? r.title}${c ? ` for ${c.name}` : ""})`, where: "Clients", ...(c ? { link: `/clients/${c._id}` } : {}) });
    return null;
  },
});

/** One client's recorded invoices, for the sums (Billed, Paid, Outstanding). */
export async function pastFor(ctx: QueryCtx | MutationCtx, clientId: Id<"clients">) {
  return await ctx.db.query("pastInvoices").withIndex("by_client", (q) => q.eq("clientId", clientId)).collect();
}
