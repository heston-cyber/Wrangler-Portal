// C-097 and C-098 (Heston, Dec 22): the business's own links to a delivery, or to one folder of it. A link opens in any
// browser with no account; it can end on a day and ask for a password first, and says what people may do: download,
// comment, see details, see older versions. What a link shows is delivery.ts's `shared` (published files only); this
// file makes and changes links, checks a password, and keeps the comments left through them.
import { v, ConvexError } from "convex/values";
import { focusBusiness, mutation, query } from "./lib/functions";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireAll, staffHere } from "./lib/access";
import { audit } from "./lib/audit";
import { label } from "./lib/bookingRows";
import { randomToken } from "./lib/hash";
import { bump } from "./lib/rate";
import { MIN_PASSCODE, passcodeHash, passProof } from "./lib/shareAccess";
import { assetAccess, deliveryOf, linkByToken, runsIt, tidy } from "./delivery";
import { dropLinkComments } from "./lib/deliveryDrop";

type Ctx = QueryCtx | MutationCtx;
const MAX_LINKS = 60;

/** A business link as the panel shows it: never the password (it isn't kept), only that there is one. */
const row = (l: Doc<"deliveryLinks">) => ({
  _id: l._id, itemId: l.itemId ?? null, token: l.token, name: l.name ?? null, on: l.on, downloads: l.downloads, comments: l.comments === true, details: l.details === true, versions: l.versions === true,
  expiresAt: l.expiresAt ?? null, password: !!l.passcodeHash, watermark: l.watermark ?? null, opens: l.opens ?? 0, openedAt: l.openedAt ?? null, createdAt: l.createdAt,
});
const linksOf = (ctx: Ctx, d: Doc<"deliveries">) => ctx.db.query("deliveryLinks").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect();
/** One of the business's own links (never one a client made: those are theirs). */
async function mine(ctx: Ctx, linkId: Id<"deliveryLinks">) {
  await requireAll(ctx as QueryCtx, "projects");
  const l = await ctx.db.get(linkId);
  if (!l || l.by !== "business") throw new ConvexError("That link isn't here any more.");
  return l;
}

export const list = query({
  args: { deliveryId: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects");
    const d = await deliveryOf(ctx, a.deliveryId);
    return (await linksOf(ctx, d)).filter((l) => l.by === "business").sort((x, y) => x.createdAt - y.createdAt).map(row);
  },
});

/** A new link, to everything or to one folder: on, with downloads and details, no password. */
export const create = mutation({
  args: { deliveryId: v.string(), itemId: v.optional(v.id("deliveryItems")), name: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects");
    const d = await deliveryOf(ctx, a.deliveryId);
    const it = a.itemId ? await ctx.db.get(a.itemId) : null;
    if (a.itemId && it?.deliveryId !== d._id) throw new ConvexError("That folder isn't in this delivery.");
    if ((await linksOf(ctx, d)).filter((l) => l.by === "business").length >= MAX_LINKS) throw new ConvexError("That's a lot of links. Delete one you don't use first.");
    const token = randomToken(24), name = tidy(a.name, 60);
    const id = await ctx.db.insert("deliveryLinks", { deliveryId: d._id, ...(it ? { itemId: it._id } : {}), token, downloads: true, details: true, on: true, by: "business", ...(name ? { name } : {}), createdAt: Date.now() });
    const p = await ctx.db.get(d.projectId);
    await audit(ctx, { kind: "sent", where: "Post › Delivery", link: `/delivery/${d.projectId}`, text: `Made a link to ${it ? `the folder ${it.title} in ` : ""}${p ? label(p) : "a project"}'s delivery` });
    return { linkId: id, token };
  },
});

export const update = mutation({
  args: {
    linkId: v.id("deliveryLinks"), name: v.optional(v.string()), on: v.optional(v.boolean()), downloads: v.optional(v.boolean()), comments: v.optional(v.boolean()), details: v.optional(v.boolean()), versions: v.optional(v.boolean()),
    expiresAt: v.optional(v.union(v.number(), v.null())), passcode: v.optional(v.union(v.string(), v.null())),
    watermark: v.optional(v.union(v.null(), v.object({ text: v.string(), position: v.union(v.literal("tile"), v.literal("center"), v.literal("tl"), v.literal("tr"), v.literal("bl"), v.literal("br")), size: v.number() }))),
  },
  handler: async (ctx, a) => {
    const l = await mine(ctx, a.linkId);
    if (a.on && l.itemId && !(await ctx.db.get(l.itemId))) throw new ConvexError("That link's folder was removed, so it can't be turned on.");
    const patch: Partial<Doc<"deliveryLinks">> = {};
    if (a.name !== undefined) patch.name = tidy(a.name, 60) || undefined;
    for (const k of ["on", "downloads", "comments", "details", "versions"] as const) if (a[k] !== undefined) patch[k] = a[k];
    if (a.expiresAt !== undefined) {
      if (a.expiresAt !== null && !(a.expiresAt > Date.now() && a.expiresAt < Date.now() + 10 * 366 * 86_400_000)) throw new ConvexError("Pick a day that hasn't passed.");
      patch.expiresAt = a.expiresAt ?? undefined;
    }
    if (a.passcode !== undefined) {
      const pass = a.passcode?.trim() ?? null;
      if (pass !== null && (pass.length < MIN_PASSCODE || pass.length > 100)) throw new ConvexError(`Use at least ${MIN_PASSCODE} characters.`);
      // A changed password also ends every page the old one had opened (its proof no longer fits).
      patch.passcodeHash = pass === null ? undefined : await passcodeHash(l.token, pass);
      patch.passFails = 0; patch.passLockedUntil = undefined;
    }
    if (a.watermark !== undefined) {
      const w = a.watermark, text = tidy(w?.text, 80);
      if (w && !text) throw new ConvexError("Type the words for the watermark.");
      if (w && !(w.size >= 10 && w.size <= 72)) throw new ConvexError("Pick a font size from 10 to 72.");
      patch.watermark = w ? { text, position: w.position, size: Math.round(w.size) } : undefined;
    }
    await ctx.db.patch(l._id, patch);
    return null;
  },
});

/** Deletes a link with the comments left through it. */
export const remove = mutation({ whenReadOnly: true,
  args: { linkId: v.id("deliveryLinks") },
  handler: async (ctx, a) => {
    const l = await mine(ctx, a.linkId);
    await ctx.db.delete(l._id);
    await dropLinkComments(ctx, l.businessId, l._id);
    return null;
  },
});

// ---------- someone with the link ----------

/** A password tried on a link. Right: a proof the page holds (never the password). Five wrong ones in a row lock it, for
 *  a minute at first and up to an hour (the same as a Review link). */
export const unlock = mutation({
  args: { token: v.string(), passcode: v.string() },
  handler: async (ctx, { token, passcode }) => {
    const l = await linkByToken(ctx, token);
    if (!l || l.locked === "expired") return { state: "missing" as const };
    const { link } = l;
    if (!link.passcodeHash) return { state: "none" as const };
    const now = Date.now();
    if (link.passLockedUntil && link.passLockedUntil > now) return { state: "locked" as const, seconds: Math.ceil((link.passLockedUntil - now) / 1000) };
    if ((await passcodeHash(token, passcode.trim().slice(0, 200))) !== link.passcodeHash) {
      const fails = (link.passFails ?? 0) + 1;
      const lock = fails >= 5 ? Math.min(60, 2 ** (fails - 5)) * 60_000 : 0;
      await ctx.db.patch(link._id, { passFails: fails, ...(lock ? { passLockedUntil: now + lock } : {}) });
      return lock ? { state: "locked" as const, seconds: lock / 1000 } : { state: "wrong" as const };
    }
    if (link.passFails) await ctx.db.patch(link._id, { passFails: 0, passLockedUntil: undefined });
    return { state: "ok" as const, proof: await passProof(token, link.passcodeHash) };
  },
});

/** The page opened: how often and when, for the panel. The owner's side isn't counted, nor a reload within ten minutes. */
export const opened = mutation({ whenReadOnly: true,
  args: { token: v.string(), proof: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const l = await linkByToken(ctx, a.token, a.proof);
    if (!l || l.locked || l.link.by !== "business" || (await staffHere(ctx))) return null;
    const now = Date.now();
    if (now - (l.link.openedAt ?? 0) > 10 * 60_000) await ctx.db.patch(l.link._id, { opens: (l.link.opens ?? 0) + 1, openedAt: now });
    return null;
  },
});

// ---------- comments ----------

const talk = (c: Doc<"deliveryComments">) => ({ _id: c._id, side: c.side, name: c.name, text: c.text, at: c.at });
/** A file someone with this link may comment on, or refused. */
async function commentable(ctx: Ctx, a: { token: string; proof?: string; assetId: Id<"deliveryAssets"> }) {
  const f = await assetAccess(ctx, a);
  if (!f.link || f.link.by !== "business" || !f.link.comments) throw new ConvexError("Comments are off for this link.");
  return { ...f, link: f.link };
}
const talkOf = (ctx: Ctx, linkId: Id<"deliveryLinks">, assetId: Id<"deliveryAssets">) => ctx.db.query("deliveryComments").withIndex("by_link_asset", (q) => q.eq("linkId", linkId).eq("assetId", assetId)).take(500);

/** A file's comments through this link (another link's are never shown here). */
export const comments = query({
  args: { token: v.string(), proof: v.optional(v.string()), assetId: v.id("deliveryAssets") },
  handler: async (ctx, a) => {
    const f = await commentable(ctx, a);
    return (await talkOf(ctx, f.link._id, a.assetId)).map(talk);
  },
});
export const comment = mutation({
  args: { token: v.string(), proof: v.optional(v.string()), assetId: v.id("deliveryAssets"), name: v.string(), text: v.string() },
  handler: async (ctx, a) => {
    const f = await commentable(ctx, a);
    focusBusiness(ctx, f.businessId);
    const text = a.text.trim().slice(0, 2000), typed = tidy(a.name, 60);
    if (!text) throw new ConvexError("Write something first.");
    const staff = await runsIt(ctx, { ...(f.businessId ? { businessId: f.businessId } : {}) });
    const biz = f.businessId ? await ctx.db.get(f.businessId) : null;
    if (!staff) {
      if (!typed) throw new ConvexError("Add your name first.");
      await bump(ctx, "deliveryComment", `${f.link._id}:${typed.toLowerCase()}`);
      await bump(ctx, "deliveryCommentLink", f.link._id);
    }
    if ((await talkOf(ctx, f.link._id, a.assetId)).length >= 500) throw new ConvexError("That's the most comments one file takes.");
    await ctx.db.insert("deliveryComments", { ...(f.businessId ? { businessId: f.businessId } : {}), deliveryId: f.x.deliveryId, linkId: f.link._id, assetId: a.assetId, side: staff ? "business" : "guest", name: staff ? biz?.name ?? "The studio" : typed, text, at: Date.now() });
    // One notice per link and hour (review L9), so a run of comments is one line in the bell.
    if (!staff && f.businessId) await ctx.scheduler.runAfter(0, internal.bell.post, { businessId: f.businessId, kind: "notes", title: `${typed} commented on ${f.x.name} in ${label(f.p)}'s Delivery`, key: `delivery-comment:${f.link._id}:${Math.floor(Date.now() / 3_600_000)}`, link: `/delivery/${f.p._id}?file=${a.assetId}`, projectId: f.p._id });
    return null;
  },
});

/** The owner's side: every comment on a delivery, with the link each came through. */
export const allComments = query({
  args: { deliveryId: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects");
    const d = await deliveryOf(ctx, a.deliveryId);
    const names = new Map((await linksOf(ctx, d)).map((l) => [l._id as string, l.name ?? null]));
    return (await ctx.db.query("deliveryComments").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).order("desc").take(1000)).reverse().map((c) => ({ ...talk(c), assetId: c.assetId, linkId: c.linkId, link: names.get(c.linkId) ?? null }));
  },
});
/** The business answers on a file, through the link the comment came by. */
export const reply = mutation({
  args: { linkId: v.id("deliveryLinks"), assetId: v.id("deliveryAssets"), text: v.string() },
  handler: async (ctx, a) => {
    const l = await mine(ctx, a.linkId);
    const x = await ctx.db.get(a.assetId);
    const text = a.text.trim().slice(0, 2000);
    if (!x || x.deliveryId !== l.deliveryId) throw new ConvexError("That file isn't in this delivery.");
    if (!text) throw new ConvexError("Write something first.");
    const biz = l.businessId ? await ctx.db.get(l.businessId) : null;
    await ctx.db.insert("deliveryComments", { deliveryId: l.deliveryId, linkId: l._id, assetId: x._id, side: "business", name: biz?.name ?? "The studio", text, at: Date.now() });
    return null;
  },
});
export const removeComment = mutation({
  args: { commentId: v.id("deliveryComments") },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects");
    if (await ctx.db.get(a.commentId)) await ctx.db.delete(a.commentId);
    return null;
  },
});
