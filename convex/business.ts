// Wrangler Portal, Phase 0.5d step 1 (Oct 28). Internal only: run by hand through the "Convex run" workflow.
// Its output is counts only (the repo and its CI logs are public).
import { internalMutation, internalQuery, mutation, query } from "./lib/functions";
import { claimUpload, deleteFile } from "./lib/fileOwners";
import { audit } from "./lib/audit";
import { v, ConvexError } from "convex/values";
import { addressError, cleanAddress, cleanPhone } from "./lib/postal";
import { requireMe, requireSignedIn, requireAll, viewerOf } from "./lib/access";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { businessContact, businessInScope, legacyOf } from "./lib/business";
import { textOn } from "./lib/color";
import { mailBrandOf } from "./lib/mail";
import { pauseOf, pausedNow } from "./lib/paused";
import { isReadOnly } from "./lib/readOnly";
import { TAKEN, TAKEN_PERSON, takenName } from "./lib/taken";
import { nameKey } from "./lib/names";

/** MT4: is this business paused? For the doors that are actions (the signing page, the connector, uploads, the feed). */
export const paused = internalQuery({
  args: { businessId: v.optional(v.union(v.id("businesses"), v.null())) },
  handler: async (ctx, { businessId }) => !!(await pauseOf(ctx, businessId ?? ctx.asBusiness)),
});

/** MT5-D9: is it read-only? For the connector, which is trusted code. */
export const readOnly = internalQuery({
  args: { businessId: v.id("businesses") },
  handler: async (ctx, { businessId }) => await isReadOnly(ctx, businessId),
});

/** MT2: every business that isn't paused (MT4), for the jobs that run once per business (lib/eachBusiness.ts). */
export const everyId = internalQuery({
  args: {},
  handler: async (ctx): Promise<Array<Id<"businesses">>> => {
    const off = await pausedNow(ctx);
    return (await ctx.db.query("businesses").collect()).map((b) => b._id).filter((b) => !off.has(b));
  },
});

/** Counts only: businesses, memberships by role, and owner or client accounts without a membership (MT1: an owner is an
 *  owner only by membership, so an owner login with none is counted). */
export const selfTest = internalQuery({
  args: {},
  handler: async (ctx) => {
    const businesses = (await ctx.db.query("businesses").collect()).length;
    const ms = await ctx.db.query("memberships").collect();
    const live = ms.filter((m) => !m.revokedAt);
    const withMembership = new Set(live.map((m) => m.email));
    let accountsWithout = 0;
    for await (const u of ctx.db.query("users")) {
      const e = (u.email ?? "").toLowerCase();
      if (e && (u.role === "owner" || u.role === "client") && !withMembership.has(e)) accountsWithout++;
    }
    return { businesses, owners: live.filter((m) => m.role === "owner").length, clients: live.filter((m) => m.role === "client").length, accountsWithout, ok: businesses >= 1 && accountsWithout === 0 };
  },
});

/** For actions: who the business they act for is (name, legal name, owner's email). */
export const contact = internalQuery({
  args: {},
  handler: async (ctx) => businessContact(ctx, businessInScope(ctx)),
});

/** MT1 (Dec 21): which of the shared integrations (one Stripe key, one Slack webhook, one website form) this business
 *  keeps until MT6 gives each business its own: the flags on its own record (none for a record of no business). */
export const legacy = internalQuery({
  args: { businessId: v.optional(v.union(v.id("businesses"), v.null())) },
  handler: async (ctx, { businessId }) => legacyOf(ctx, businessId ?? null),
});

// ---------- Phase 1 (Oct 29): Business settings ----------
// The owner's business only (from their scope: an owner sees exactly one business). The businesses table is
// global, so these check the business explicitly rather than relying on the row guard.

const HEX = /^#[0-9a-fA-F]{6}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Dec 9 (Heston): the old `modules` flags (review, docs, payments, projects) are no longer shown or saved. Nothing has
// read them since the module switches went (Nov 2); `payments: false` on every business only raised questions. What's
// stored on a business is left as it is.
const WATERMARK_DEFAULT: { corner: "tl" | "tr" | "bl" | "br" | "c"; size: "small" | "large"; opacity: number; mark?: "logo" | "text" | "both"; text?: string } = { corner: "br", size: "small", opacity: 0.35 };

function ownBusiness(ctx: unknown): Id<"businesses"> {
  const id = businessInScope(ctx);
  if (!id) throw new ConvexError("Not allowed.");
  return id;
}

async function settingsOf(ctx: QueryCtx, b: Doc<"businesses">) {
  const c = await businessContact(ctx, b._id);
  return {
    name: b.name, legalName: b.legalName ?? null, ownerName: b.ownerName ?? null, emailFromName: b.emailFromName ?? null,
    replyTo: b.replyTo ?? null, address: b.address ?? null, phone: b.phone ?? null, privacyUrl: b.privacyUrl ?? null, ownerEmail: c.ownerEmail, accent: b.accent ?? null, background: b.background ?? null,
    logoUrl: b.logoFileId ? await ctx.storage.getUrl(b.logoFileId) : null,
    logoLightUrl: b.logoLightFileId ? await ctx.storage.getUrl(b.logoLightFileId) : null,
    // Phase 2 Part A: revision rounds (D23b: 2) and the watermark look on review copies (D24).
    roundsDefault: b.roundsDefault ?? 2, roundsOff: !!b.roundsOff, watermark: b.watermark ?? WATERMARK_DEFAULT,
    // Settings shows a small warning when no text colour reaches 4.5:1 on the accent (Heston, Oct 29).
    accentCheck: b.accent ? (({ ratio, ok }) => ({ ratio: Math.round(ratio * 100) / 100, ok }))(textOn(b.accent)) : null,
  };
}

/** Settings › Business: the owner's own business. */
export const settings = query({
  args: {},
  handler: async (ctx) => {
    await requireAll(ctx, "settings");
    const b = await ctx.db.get(ownBusiness(ctx));
    if (!b) throw new ConvexError("Not allowed.");
    return await settingsOf(ctx, b);
  },
});

export const updateSettings = mutation({
  args: {
    name: v.optional(v.string()), legalName: v.optional(v.union(v.string(), v.null())), ownerName: v.optional(v.union(v.string(), v.null())),
    emailFromName: v.optional(v.union(v.string(), v.null())), replyTo: v.optional(v.union(v.string(), v.null())),
    address: v.optional(v.union(v.string(), v.null())), phone: v.optional(v.union(v.string(), v.null())), privacyUrl: v.optional(v.union(v.string(), v.null())),
    accent: v.optional(v.union(v.string(), v.null())), background: v.optional(v.union(v.string(), v.null())),
    roundsDefault: v.optional(v.number()),
    roundsOff: v.optional(v.boolean()),
    watermark: v.optional(v.object({ corner: v.union(v.literal("tl"), v.literal("tr"), v.literal("bl"), v.literal("br"), v.literal("c")), size: v.union(v.literal("small"), v.literal("large")), opacity: v.number(), mark: v.optional(v.union(v.literal("logo"), v.literal("text"), v.literal("both"))), text: v.optional(v.string()) })),
  },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "settings");
    // 5e review (Heston, Nov 6, answer c): the Settings switch covers the business's look (colours, logo, watermark);
    // its details (names, emails, address, phone, privacy link, revision rounds) are the owner's.
    if (me.team) {
      const LOOK = new Set(["accent", "background", "watermark"]);
      const other = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined && !LOOK.has(k));
      if (other.length) throw new ConvexError("Only the owner can change the business's details. You can change its colours, logo and watermark.");
    }
    const id = ownBusiness(ctx);
    const patch: Record<string, unknown> = { updatedAt: Date.now() };
    { const changed = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
      await audit(ctx, { kind: "settings", text: `changed the business settings (${changed.join(", ").slice(0, 120) || "nothing"})`, where: "Settings › Business", link: "/settings/business" }); }
    const text = (k: string, val: string | null | undefined, max: number, required = false) => {
      if (val === undefined) return;
      const s = (val ?? "").trim().replace(/\s+/g, " ");
      if (!s) { if (required) throw new ConvexError("The business name can't be empty."); patch[k] = undefined; return; }
      if (s.length > max) throw new ConvexError(`Keep it under ${max} characters.`);
      patch[k] = s;
    };
    text("name", a.name, 80, true);
    text("legalName", a.legalName, 160);
    text("ownerName", a.ownerName, 80);
    text("emailFromName", a.emailFromName, 80);
    { // MT4: nobody but us calls themselves WranglerPortal, Wrangler Productions or Hill Creative (a name kept as it was is fine)
      const was = await ctx.db.get(id);
      if (!was?.protected) for (const k of ["name", "legalName", "ownerName", "emailFromName"] as const) {
        const to = patch[k] as string | undefined;
        if (to && to !== was?.[k] && takenName(to)) throw new ConvexError(k === "ownerName" ? TAKEN_PERSON : TAKEN);
      }
    }
    // Dec 9 (Heston): the address keeps its line breaks (it used to be squeezed onto one line), and a phone of its own.
    if (a.address !== undefined) { const bad = addressError(a.address); if (bad) throw new ConvexError(bad); patch.address = cleanAddress(a.address) || undefined; }
    if (a.phone !== undefined) patch.phone = cleanPhone(a.phone) || undefined;
    if (a.privacyUrl !== undefined) {
      const u = (a.privacyUrl ?? "").trim();
      if (u && !/^https:\/\/[^\s]+\.[^\s]+$/i.test(u)) throw new ConvexError("The privacy policy link should start with https://");
      patch.privacyUrl = u || undefined;
    }
    if (a.replyTo !== undefined) {
      const e = (a.replyTo ?? "").trim().toLowerCase();
      if (e && !EMAIL.test(e)) throw new ConvexError("Enter a valid reply-to email.");
      patch.replyTo = e || undefined;
    }
    for (const k of ["accent", "background"] as const) {
      if (a[k] === undefined) continue;
      const c = (a[k] ?? "").trim();
      if (c && !HEX.test(c)) throw new ConvexError("Colours are written like #A1B2C3.");
      patch[k] = c ? c.toUpperCase() : undefined;
    }
    if (a.roundsOff !== undefined) patch.roundsOff = a.roundsOff || undefined;
    if (a.roundsDefault !== undefined) patch.roundsDefault = Math.max(1, Math.min(20, Math.round(a.roundsDefault)));
    if (a.watermark) {
      // Nov 2 (Heston): the logo, your own text, or both. Text is one short line; with none typed, the logo shows.
      const text = (a.watermark.text ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
      const mark = a.watermark.mark ?? "logo"; // "text" with nothing typed yet shows the logo
      patch.watermark = { corner: a.watermark.corner, size: a.watermark.size, opacity: Math.max(0.05, Math.min(1, Math.round(a.watermark.opacity * 100) / 100)), mark, ...(text ? { text } : {}) };
    }
    await ctx.db.patch(id, patch as never);
    return null;
  },
});

export const logoUploadUrl = mutation({
  args: {},
  handler: async (ctx) => { await requireAll(ctx, "settings"); ownBusiness(ctx); return await ctx.storage.generateUploadUrl(); },
});

/** The logo for dark backgrounds (the portal), or with which: "light", the one for light backgrounds (emails, PDFs). */
export const setLogo = mutation({
  args: { storageId: v.union(v.id("_storage"), v.null()), which: v.optional(v.union(v.literal("dark"), v.literal("light"))) },
  handler: async (ctx, { storageId, which }) => {
    await requireAll(ctx, "settings");
    await audit(ctx, { kind: "settings", text: `changed the ${which === "light" ? "light " : ""}logo`, where: "Settings › Business", link: "/settings/business" });
    const id = ownBusiness(ctx);
    const b = await ctx.db.get(id);
    if (!b) throw new ConvexError("Not allowed.");
    if (storageId) {
      const meta = await ctx.db.system.get(storageId);
      if (!meta || !/^image\/(png|jpeg|svg\+xml|webp)$/.test(meta.contentType ?? "") || meta.size > 1_000_000) {
        throw new ConvexError("Use a PNG, JPG, SVG or WebP image under 1 MB.");
      }
      // 5e review (Nov 6): this business's own upload only; second review (Nov 10): a new upload, not a file already in use
      if (!(await claimUpload(ctx, storageId, id, "logo")).fresh) throw new ConvexError("Upload the logo again.");
    }
    const field = which === "light" ? "logoLightFileId" : "logoFileId";
    const old = b[field];
    if (old && old !== storageId) await deleteFile(ctx, old, id);
    await ctx.db.patch(id, { [field]: storageId ?? undefined, updatedAt: Date.now() });
    return null;
  },
});

/** The look of each business the caller belongs to (its client side wears it). Owner: their own; client: each one. */
export const brand = query({
  args: {},
  handler: async (ctx) => {
    if ((await viewerOf(ctx)).kind !== "team") await requireSignedIn(ctx); // Phase 5e: a team member too
    const scope = (ctx as { scope?: { isOwner: boolean; isTeam?: boolean; owner: Id<"businesses"> | null; members: Set<string> } }).scope;
    const ids = scope?.isOwner || scope?.isTeam ? [scope.owner] : [...(scope?.members ?? [])]; // Phase 5e: a team member wears their business's look
    const out = [];
    for (const id of ids) {
      const b = id ? await ctx.db.get(id as Id<"businesses">) : null;
      if (!b) continue;
      out.push({ businessId: b._id, name: b.name, accent: b.accent ?? null, background: b.background ?? null, logoUrl: b.logoFileId ? await ctx.storage.getUrl(b.logoFileId) : null });
    }
    return out;
  },
});

/** Phase 9 step 6b: whose key a connector request carries: the business's name and its owner's (for the instructions' first line). */
export const connectorOwner = internalQuery({
  args: { by: v.optional(v.id("users")) }, // the owner who made the key: where a business has two, that's who Claude works for
  handler: async (ctx, { by }) => {
    const c = await businessContact(ctx, businessInScope(ctx));
    const biz = c.businessId ? await ctx.db.get(c.businessId) : null;
    const owners = biz ? (await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", biz._id)).collect()).filter((m) => !m.revokedAt && m.role === "owner") : [];
    let owner = (by && owners.length > 1 ? (await ctx.db.get(by))?.name?.trim() : null) || biz?.ownerName?.trim() || null;
    if (!owner && biz) {
      const first = (await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", biz._id)).collect()).filter((m) => !m.revokedAt && m.role === "owner" && m.userId).sort((x, y) => x.createdAt - y.createdAt)[0];
      owner = first?.userId ? (await ctx.db.get(first.userId))?.name?.trim() || null : null;
    }
    return { business: c.name, owner };
  },
});

export const mailBrand = internalQuery({
  args: { businessId: v.optional(v.union(v.id("businesses"), v.null())) },
  handler: async (ctx, { businessId }) => mailBrandOf(ctx, businessId ?? businessInScope(ctx)),
});
