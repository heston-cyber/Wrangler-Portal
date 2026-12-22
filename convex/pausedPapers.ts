// Wrangler Portal, MT4-D2 (Heston, Dec 22): what a client or vendor can still get from a business that is paused: the
// papers they signed and the receipts for what they paid, to download. Nothing else, and nothing when it was paused with
// "Shut everyone out". Staff get nothing (the business's own records wait until it's turned back on).
//
// The guard hides a paused business from every ordinary function, so these read with plain access and check it all here:
// the business is the one this device is in, it's paused, the person is its client or vendor, and each paper is one their
// own email signed or was billed for.
import { ConvexError, v } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { query as rawQuery, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { clientView, isTheirs } from "./invoicePay";
import { fileLink } from "./lib/fileLinks";
import { pauseOf } from "./lib/paused";
import { placeOf } from "./lib/place";
import { sessionBlocked } from "./lib/sessionLock";
import { docLabel } from "./lib/wsLayout";

async function here(ctx: QueryCtx): Promise<{ email: string; businessId: Id<"businesses">; kind: "client" | "vendor" } | null> {
  const userId = await getAuthUserId(ctx), user = userId ? await ctx.db.get(userId) : null;
  if (!user?.email || user.role === "guest" || user.role === "admin" || (await sessionBlocked(ctx))) return null;
  const { place } = await placeOf(ctx, user);
  if (!place || (place.role !== "client" && place.role !== "vendor")) return null;
  const pause = await pauseOf(ctx, place.businessId);
  return pause && !pause.hard ? { email: user.email.toLowerCase(), businessId: place.businessId, kind: place.role } : null;
}

/** The finished document, if this person signed the version that was finished. */
async function signedBy(ctx: QueryCtx, me: { email: string; businessId: Id<"businesses"> }, documentId: Id<"wsDocuments">) {
  const d = await ctx.db.get(documentId);
  if (!d || d.businessId !== me.businessId || d.status !== "completed" || !d.final) return null;
  const mine = (await ctx.db.query("wsSignings").withIndex("by_document", (q) => q.eq("documentId", documentId)).collect()).some((s) => s.email === me.email && s.versionNumber === d.sentVersion);
  return mine ? { ...d, final: d.final } : null;
}

/** Paid: what the invoice page offers a receipt for. */
const receipted = (i: Doc<"invoices">) => !!i.payToken && i.status === "paid";

export const mine = rawQuery({
  args: {},
  handler: async (ctx) => {
    const me = await here(ctx);
    if (!me) return null;
    const ids = new Set((await ctx.db.query("wsSignings").withIndex("by_email", (q) => q.eq("email", me.email)).collect()).filter((s) => s.businessId === me.businessId).map((s) => s.documentId));
    const signed = [];
    for (const id of ids) {
      const d = await signedBy(ctx, me, id);
      if (d) signed.push({ documentId: d._id, label: docLabel(d.number), title: d.title, at: d.completedAt ?? null });
    }
    const receipts = [];
    if (me.kind === "client") {
      const seen = new Map<string, Doc<"invoices">>();
      for (const i of await ctx.db.query("invoices").withIndex("by_bill_email", (q) => q.eq("billTo.email", me.email)).collect()) seen.set(i._id, i);
      for (const cp of await ctx.db.query("clientPeople").withIndex("by_email", (q) => q.eq("email", me.email)).collect()) {
        if (cp.removedAt || cp.businessId !== me.businessId) continue;
        for (const i of await ctx.db.query("invoices").withIndex("by_client", (q) => q.eq("clientId", cp.clientId)).collect()) seen.set(i._id, i);
      }
      for (const i of seen.values()) if (i.businessId === me.businessId && receipted(i) && (await isTheirs(ctx, i, me.email))) receipts.push(await clientView(ctx, i));
    }
    return { signed: signed.sort((a, b) => (b.at ?? 0) - (a.at ?? 0)), receipts: receipts.sort((a, b) => (b.paidAt ?? 0) - (a.paidAt ?? 0)) };
  },
});

export const signedCopy = rawQuery({
  args: { documentId: v.id("wsDocuments") },
  handler: async (ctx, { documentId }) => {
    const me = await here(ctx), d = me ? await signedBy(ctx, me, documentId) : null;
    if (!d) throw new ConvexError("Not allowed.");
    return { url: await fileLink(d.final.fileId, d.final.fileName), fileName: d.final.fileName };
  },
});
