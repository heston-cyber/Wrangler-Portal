// C-153: a crew vendor's side of pictures. They add stills to a shoot they're booked on (their booking accepted, the
// shoot still on), and see, rename and delete their own there, while they're booked on it: never the team's or another vendor's, and no folders.
import { v, ConvexError } from "convex/values";
import { mutation, query } from "./lib/functions";
import type { Doc, Id } from "./_generated/dataModel";
import { label } from "./lib/bookingRows";
import { audit } from "./lib/audit";
import { bump } from "./lib/rate";
import { GONE, MAX_ON, clearPicture, linkOn, noRoomOn, pictureName, pictureOf, recount, saveArgs, showAll, takePicture, type Ctx, type Picture, type Saved } from "./lib/pictures";
import { coversShoot } from "./callSheets";
import { asVendor } from "./vendorPortal";

/** The most pictures one vendor puts on a shoot, so there's room for the rest of the crew and the team. */
const MAX_CREW = 100;
const NOT_BOOKED = "You can add pictures to a shoot once you're booked on it.";

/** The shoots an accepted booking of theirs is for, the newest first. */
export async function booked(ctx: Ctx, vendorId: Id<"vendors">): Promise<Doc<"shoots">[]> {
  const out = new Map<string, Doc<"shoots">>();
  for (const k of await ctx.db.query("vendorBookings").withIndex("by_vendor", (q) => q.eq("vendorId", vendorId)).collect()) {
    if (k.status !== "accepted") continue;
    for (const s of await ctx.db.query("shoots").withIndex("by_project", (q) => q.eq("projectId", k.projectId)).collect()) if (s.status === "scheduled" && coversShoot(k, s)) out.set(s._id, s);
  }
  return [...out.values()].sort((a, b) => b.date.localeCompare(a.date));
}
/** The vendor calling, on this shoot. A vendor login first, whether or not the shoot exists. */
async function onShoot(ctx: Ctx, shootId: string) {
  const id = ctx.db.normalizeId("shoots", shootId), s = id ? await ctx.db.get("shoots", id) : null;
  const me = await asVendor(ctx, s?.businessId);
  if (!s || !(await booked(ctx, me.vendor._id)).some((x) => x._id === s._id)) throw new ConvexError(NOT_BOOKED);
  return { me, s };
}
/** One of their own pictures, on a shoot they're still booked on. After that it's the team's to change. */
async function own(ctx: Ctx, pictureId: string) {
  const p = await pictureOf(ctx, pictureId), me = await asVendor(ctx, p?.businessId);
  if (!p || p.vendorId !== me.vendor._id || p.byId !== me.user._id) throw new ConvexError(GONE);
  const on = await booked(ctx, me.vendor._id);
  for (const s of on) if (await linkOn(ctx, { pictureId: p._id }, "shoot", s._id)) return p;
  throw new ConvexError(NOT_BOOKED);
}

/** This vendor's pictures on a shoot. */
async function mine(ctx: Ctx, shootId: Id<"shoots">, vendorId: Id<"vendors">): Promise<Picture[]> {
  const out: Picture[] = [];
  for (const l of await ctx.db.query("pictureLinks").withIndex("by_item", (q) => q.eq("kind", "shoot").eq("itemId", shootId)).take(MAX_ON)) {
    const p = l.pictureId ? await ctx.db.get("pictures", l.pictureId) : null;
    if (p?.vendorId === vendorId) out.push(p);
  }
  return out;
}

export const shoots = query({
  args: { businessId: v.optional(v.id("businesses")) },
  handler: async (ctx, a) => {
    const me = await asVendor(ctx, a.businessId);
    const out = [];
    for (const s of (await booked(ctx, me.vendor._id)).slice(0, 60)) { const p = s.projectId ? await ctx.db.get("projects", s.projectId) : null; out.push({ _id: s._id, project: p ? label(p) : "A project", date: s.date }); }
    return out;
  },
});

export const list = query({
  args: { shootId: v.string() },
  handler: async (ctx, a) => {
    const { me, s } = await onShoot(ctx, a.shootId);
    const out = (await mine(ctx, s._id, me.vendor._id)).filter((p) => p.byId === me.user._id);
    // The folder the team filed one in is the team's.
    return (await showAll(ctx, out.sort((x, y) => y.at - x.at), me.user._id)).map((p) => ({ ...p, folderId: null }));
  },
});

export const uploadUrl = mutation({
  args: { shootId: v.string() },
  handler: async (ctx, a) => { const { me } = await onShoot(ctx, a.shootId); await bump(ctx, "pictureUpload", me.user._id); return await ctx.storage.generateUploadUrl(); },
});

export const save = mutation({
  args: { ...saveArgs, shootId: v.string() },
  handler: async (ctx, { shootId, ...a }): Promise<Saved> => {
    const { me, s } = await onShoot(ctx, shootId);
    const full = (await mine(ctx, s._id, me.vendor._id)).length >= MAX_CREW ? "This shoot has all the pictures you can add." : await noRoomOn(ctx, "shoot", s._id);
    const r = await takePicture(ctx, { biz: me.biz, userId: me.user._id, name: me.vendor.name, vendorId: me.vendor._id }, a, null, full);
    if (!("error" in r) && !(await linkOn(ctx, { pictureId: r.id }, "shoot", s._id))) await ctx.db.insert("pictureLinks", { businessId: me.biz, pictureId: r.id, kind: "shoot", itemId: s._id, createdAt: Date.now() });
    return r;
  },
});

export const rename = mutation({
  args: { id: v.string(), name: v.string() },
  handler: async (ctx, a) => { const p = await own(ctx, a.id); if (a.name.trim()) await ctx.db.patch("pictures", p._id, { name: pictureName(a.name) }); return null; },
});

export const remove = mutation({
  args: { id: v.string() },
  handler: async (ctx, a) => {
    const p = await own(ctx, a.id);
    await clearPicture(ctx, p);
    if (p.folderId) await recount(ctx, new Map([[p.folderId, -1]]));
    await audit(ctx, { kind: "deleted", text: `Deleted their own picture "${p.name}"`, link: "/production/pictures", businessId: p.businessId });
    return null;
  },
});
