// 5n Delivery (D195, D196; Design Log "Handoff ready: Delivery" rounds 1 and 2): a long-term home for a project's final
// files, separate from Review. One delivery per project: a Video folder and Photo albums, each video and album tagged
// with a shoot day if wanted. Files are the project's own: originals from its Dropbox folder (D195) or its finished cuts;
// nothing is copied or deleted (when a delivery ends, files leave Delivery; Dropbox keeps them). The owner arranges and
// publishes by hand; the client sees only what's published, with an optional note in their Inbox. A term (Settings ›
// Payments › Delivery, changeable per delivery) sets Kept until; reminders go to the client's Inbox 30 and 7 days before
// the end; a renewal is offered like the raw-footage offer (Keep it drafts next year's invoice, Q6, which the owner
// sends; paid, it adds the year: nothing is charged automatically). The client can share a view-only link (one token per link, off any time).
//
// C-095 to C-099 (Heston, Dec 22: "Straight to build"): a delivery is a tree of folders holding any kind of file, with a
// page made to be looked at (its look), and the business makes its own links to it or to one folder (deliveryLinks.ts:
// password, end date, what people may do). Uploads and pictures are deliveryMedia.ts. Still one file, no copies: what's
// delivered points at the cut or the Dropbox file, and Download gives that very file.
import { shownName } from "./lib/names";
import { forBusiness, internalAction, internalMutation, internalQuery, mutation, query, focusBusiness, visit, action } from "./lib/functions";
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import { eachBusiness } from "./lib/eachBusiness";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server";
import { projectsFor, requireAll, requireMe, requireSignedIn, staffHere } from "./lib/access";
import { businessInScope } from "./lib/business";
import { label } from "./lib/bookingRows";
import { todayCentral } from "./lib/bookings";
import { addDays } from "./lib/gcal";
import { randomToken } from "./lib/hash";
import { postToInbox } from "./lib/inbox";
import { businessOf } from "./lib/inbox";
import { myProjects, portalPeople, portalPeopleOf } from "./projects";
import { ATTACH_LINK_SECONDS, comesAsDownload, makeClient, resolveDownload } from "./library";
import { folderNameProblem, pushFolder } from "./dropboxOut";
import { fileLink } from "./lib/fileLinks";
import { deleteFile } from "./lib/fileOwners";
import { dropAssets, sweepUp } from "./lib/deliveryDrop";
import { getAuthUserId } from "@convex-dev/auth/server";
import { safeName } from "./fileRequests";
import { placesOf } from "./lib/place";
import { assignedOnly, cleanPerms } from "./lib/perms";
import { sessionBlocked } from "./lib/sessionLock";
import { downloadFileUrl, hd1080Url, signedThumbUrl } from "./lib/media";
import { passProof } from "./lib/shareAccess";
import { addDownload, finalRow, FINALS_NOTIFY } from "./lib/downloadRows";
import { audit } from "./lib/audit";
import { billingPostal } from "./lib/postal";
import { cutStillThere, fileStillThere } from "./lib/audience";

type Ctx = QueryCtx | MutationCtx;
export type DeliverySettings = { termYears: number; priceCents: number; offerRenewal: boolean; reminders: boolean };
// Wrangler's starting term and price are samples (the frames' "2 years" and "$0,000") for Heston to set in Settings.
export const DEFAULT_DELIVERY: DeliverySettings = { termYears: 2, priceCents: 15000, offerRenewal: true, reminders: true };
// Delivery review M5: other businesses start with no renewal offer and no automatic reminders until their owner turns them on.
const OFF: DeliverySettings = { termYears: 2, priceCents: 15000, offerRenewal: false, reminders: false };
const VIDEO = /\.(mp4|mov|m4v|webm|mxf|mkv|avi)$/i, PHOTO = /\.(jpe?g|png|webp|heic|heif|gif|tiff?|avif|bmp|svg)$/i, AUDIO = /\.(mp3|wav|aiff?|m4a|aac|flac|ogg)$/i;
export type Media = "video" | "photo" | "audio" | "file";
export const mediaOf = (name: string): Media => (VIDEO.test(name) ? "video" : PHOTO.test(name) ? "photo" : AUDIO.test(name) ? "audio" : "file");
export const MAX_FILES = 2000, MAX_FOLDERS = 300, MAX_DEPTH = 6;
export const tidy = (s: string | undefined, n: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const addYears = (day: string, n: number) => { const [y, m, d] = day.split("-").map(Number); const t = new Date(Date.UTC(y + n, m - 1, d, 12)); if (t.getUTCMonth() !== m - 1) t.setUTCDate(0); return t.toISOString().slice(0, 10); };
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
const longDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });

async function settingsOf(ctx: Ctx, biz: Id<"businesses"> | null | undefined): Promise<DeliverySettings> {
  const b = biz ? await ctx.db.get(biz) : null;
  const saved = (b as { delivery?: Partial<DeliverySettings> } | null)?.delivery;
  const base = OFF; // MT1: until the owner saves their own (Wrangler's are saved in its record)
  return { ...base, ...(saved ?? {}), reminders: saved?.reminders ?? (saved ? true : base.reminders) };
}

// ---------- Settings › Payments › Delivery ----------

export const settings = query({ args: {}, handler: async (ctx) => { await requireAll(ctx, "payments"); return await settingsOf(ctx, businessInScope(ctx)); } });
export const saveSettings = mutation({
  args: { termYears: v.number(), priceCents: v.number(), offerRenewal: v.boolean(), reminders: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "payments");
    const biz = businessInScope(ctx);
    if (!biz) throw new ConvexError("Not allowed.");
    if (!Number.isInteger(a.termYears) || a.termYears < 1 || a.termYears > 10) throw new ConvexError("Pick a term of 1 to 10 years.");
    const priceCents = Math.round(a.priceCents);
    if (!Number.isFinite(priceCents) || priceCents < 0 || priceCents > 1_000_000) throw new ConvexError("Set a yearly price up to $10,000.");
    await ctx.db.patch(biz, { delivery: { termYears: a.termYears, priceCents, offerRenewal: a.offerRenewal, reminders: a.reminders ?? true }, updatedAt: Date.now() });
    return null;
  },
});

// ---------- the owner's side ----------

async function projectOf(ctx: Ctx, projectId: string) {
  const id = ctx.db.normalizeId("projects", projectId);
  const p = id ? await ctx.db.get(id) : null;
  if (!p) throw new ConvexError("That project isn't here any more.");
  return p;
}
export async function deliveryOf(ctx: Ctx, deliveryId: string) {
  const id = ctx.db.normalizeId("deliveries", deliveryId);
  const d = id ? await ctx.db.get(id) : null;
  if (!d) throw new ConvexError("That delivery isn't here any more.");
  return d;
}
export const touch = (ctx: MutationCtx, d: Doc<"deliveries">) => ctx.db.patch(d._id, { changed: d.state === "published" ? true : d.changed, updatedAt: Date.now() });

/** The picture on a delivery's card: its cover, else the first file with a picture. */
async function listCover(ctx: Ctx, d: Doc<"deliveries">, p: Doc<"projects">, assets: Doc<"deliveryAssets">[]) {
  if (d.look?.coverFileId) return await fileLink(d.look.coverFileId, "cover");
  const picked = d.look?.coverAssetId ? assets.find((x) => x._id === d.look!.coverAssetId) : null;
  for (const x of [...(picked ? [picked] : []), ...assets].slice(0, 12)) { const u = await pictureOf(ctx, p, x); if (u) return u; }
  return null;
}

/** Every delivery, with what the list shows (group by client, project or shoot; drafts; ending soon). */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireAll(ctx, "projects");
    const seesClients = !me.team || me.team.perms.clients;
    const today = todayCentral();
    const out = [];
    for (const d of await ctx.db.query("deliveries").collect()) {
      const p = await ctx.db.get(d.projectId);
      if (!p) continue;
      const c = p.clientId ? await ctx.db.get(p.clientId) : null;
      const items = await ctx.db.query("deliveryItems").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect();
      const assets = await ctx.db.query("deliveryAssets").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect();
      const shoots: Record<string, { date: string; n: number }> = {};
      for (const it of items) if (it.shootId) { const s = await ctx.db.get(it.shootId); if (s) shoots[s._id] = { date: s.date, n: (shoots[s._id]?.n ?? 0) + 1 }; }
      for (const x of assets) if (x.shootId) { const s = await ctx.db.get(x.shootId); if (s) shoots[s._id] = { date: s.date, n: (shoots[s._id]?.n ?? 0) + 1 }; }
      out.push({
        _id: d._id, projectId: p._id, project: label(p), name: d.look?.title ?? p.name, client: c ? { _id: c._id, name: shownName(c.name) } : null, state: d.state, changed: d.changed, keptUntil: d.keptUntil ?? null,
        endingSoon: !!d.keptUntil && d.state === "published" && daysBetween(today, d.keptUntil) <= 30, renewal: d.renewal ?? null,
        folders: items.sort((x, y) => x.order - y.order).map((i) => ({ _id: i._id, parentId: i.parentId ?? null, title: i.title, files: assets.filter((x) => x.itemId === i._id).length })),
        files: assets.length, size: assets.reduce((n, x) => n + (x.size ?? 0), 0), cover: await listCover(ctx, d, p, assets),
        videos: assets.filter((x) => mediaOf(x.name) === "video").length, albums: items.filter((i) => i.kind === "album").length, photos: assets.filter((x) => mediaOf(x.name) === "photo").length,
        untagged: items.some((i) => i.kind === "album" && !i.shootId) || assets.some((x) => mediaOf(x.name) === "video" && !x.shootId), shoots: Object.entries(shoots).map(([id, s]) => ({ id, ...s })), updatedAt: d.updatedAt,
      });
    }
    // Dec 22 (Heston): clients added here by hand show before anything is delivered to them (to someone who may see Clients).
    const clients = seesClients ? (await ctx.db.query("clients").collect()).filter((c) => c.onDelivery).map((c) => ({ _id: c._id, name: shownName(c.name) })) : [];
    return { today, deliveries: out.sort((a, b) => b.updatedAt - a.updatedAt), clients, canAddClients: seesClients };
  },
});

/** One project's delivery (null: none yet), with its Video folder, albums, files, the project's shoot days and the term. */
export const get = query({
  args: { projectId: v.string() },
  handler: async (ctx, { projectId }) => {
    await requireAll(ctx, "projects");
    const pid = ctx.db.normalizeId("projects", projectId);
    const p = pid ? await ctx.db.get(pid) : null;
    if (!p) return null;
    const c = p.clientId ? await ctx.db.get(p.clientId) : null;
    const shoots = (await ctx.db.query("shoots").withIndex("by_project", (q) => q.eq("projectId", p._id)).collect()).filter((s) => s.status === "scheduled").map((s) => ({ _id: s._id, date: s.date, location: s.location }));
    const d = await ctx.db.query("deliveries").withIndex("by_project", (q) => q.eq("projectId", p._id)).first();
    const s = await settingsOf(ctx, p.businessId);
    const base = { project: { _id: p._id, label: label(p), client: c ? { _id: c._id, name: c.name } : null, dropbox: !!p.dropboxFolder }, shoots, settings: s };
    if (!d) return { ...base, delivery: null };
    const items = (await ctx.db.query("deliveryItems").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect()).sort((a, b) => a.order - b.order);
    const assets = (await ctx.db.query("deliveryAssets").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect()).sort((a, b) => a.order - b.order);
    const row = async (x: Doc<"deliveryAssets">) => ({ _id: x._id, itemId: x.itemId, name: x.name, size: x.size ?? null, media: mediaOf(x.name), source: x.source, shootId: x.shootId ?? null, published: x.published, createdAt: x.createdAt, thumb: await pictureOf(ctx, p, x), wantsPicture: !x.previewId && !x.versionId && x.source === "dropbox" && !!x.previewTried && mediaOf(x.name) === "video" });
    const rows = await Promise.all(assets.map(row));
    return {
      ...base,
      delivery: {
        _id: d._id, state: d.state, changed: d.changed, publishedAt: d.publishedAt ?? null, keptUntil: d.keptUntil ?? null, termYears: d.termYears ?? s.termYears, priceCents: d.priceCents ?? s.priceCents, renewal: d.renewal ?? null, renewalInvoiceId: d.renewalInvoiceId ?? null, endedAt: d.endedAt ?? null,
        items: items.map((i) => ({ _id: i._id, parentId: i.parentId ?? null, kind: i.kind, title: i.title, shootId: i.shootId ?? null, coverId: i.coverId ?? null, published: i.published, assets: rows.filter((x) => x.itemId === i._id) })),
        look: { title: d.look?.title ?? null, description: d.look?.description ?? null, cover: d.look?.coverFileId ? "upload" : d.look?.noCover ? "none" : d.look?.coverAssetId ? "file" : "auto", coverAssetId: d.look?.coverAssetId ?? null, logo: d.look?.logoFileId ? "upload" : "auto" },
        page: await pageOf(ctx, d, p, rows, null),
        waiting: rows.filter((x) => !x.published).length + items.filter((i) => !i.published).length,
        people: (await portalPeople(ctx, p)).map((x) => x.email),
      },
    };
  },
});

/**
 * Which cuts of these videos are in Delivery, for Review: a mark on the cut, and the warning before one is removed (a
 * delivery points at the cut itself, so removing it takes it off the client's page). `live`: a client can see it now.
 * `canAdd`: may put a cut in Delivery. A video that's gone, or isn't theirs to see, is left out rather than refused, so
 * the page someone is on doesn't fail when it's deleted.
 */
export const cuts = query({
  args: { videoIds: v.array(v.id("videos")) },
  handler: async (ctx, { videoIds }) => {
    const me = await requireMe(ctx, "review");
    const only = await projectsFor(ctx, me);
    const shown: Array<{ videoId: Id<"videos">; versionId: Id<"versions">; number: number; folder: string; live: boolean }> = [];
    const pages = new Map<string, { d: Doc<"deliveries"> | null; p: Doc<"projects"> | null; items: Doc<"deliveryItems">[]; out: Set<string> }>();
    for (const id of new Set(videoIds.slice(0, 100))) {
      const vid = await ctx.db.get(id);
      if (!vid || (only && !only.has(vid.projectId))) continue;
      for (const ver of await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", id)).collect()) {
        // By the cut, not its project: one delivered before its video moved to another project of the same client still shows.
        for (const x of await ctx.db.query("deliveryAssets").withIndex("by_version", (q) => q.eq("versionId", ver._id)).collect()) {
          let page = pages.get(x.deliveryId);
          if (!page) {
            const items = await ctx.db.query("deliveryItems").withIndex("by_delivery", (q) => q.eq("deliveryId", x.deliveryId)).collect();
            const d = await ctx.db.get(x.deliveryId);
            page = { d, p: d ? await ctx.db.get(d.projectId) : null, items, out: new Set(inside(items, null, (i) => i.published).map((i) => i._id as string)) };
            pages.set(x.deliveryId, page);
          }
          if (!page.d || (only && !only.has(page.d.projectId))) continue;
          shown.push({ videoId: id, versionId: ver._id, number: ver.number, folder: page.items.find((i) => i._id === x.itemId)?.title ?? "Delivery", live: x.published && page.out.has(x.itemId) && live(page.d) && !!page.p && await stillTheirs(ctx, page.p, x) });
        }
      }
    }
    return { shown: shown.sort((a, b) => a.number - b.number), canAdd: !me.team || (me.team.perms.projects && !only) };
  },
});

async function ensureFor(ctx: MutationCtx, projectId: Id<"projects">) {
  const have = await ctx.db.query("deliveries").withIndex("by_project", (q) => q.eq("projectId", projectId)).first();
  if (have) return have._id;
  const now = Date.now();
  const id = await ctx.db.insert("deliveries", { projectId, state: "draft", changed: false, createdAt: now, updatedAt: now });
  await ctx.db.insert("deliveryItems", { deliveryId: id, kind: "videos", title: "Video", order: 0, published: false, createdAt: now });
  return id;
}
export const ensure = mutation({
  args: { projectId: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects");
    return await ensureFor(ctx, (await projectOf(ctx, a.projectId))._id);
  },
});

const clientOf = async (ctx: Ctx, raw: string) => {
  const id = ctx.db.normalizeId("clients", raw), c = id ? await ctx.db.get(id) : null;
  if (!c) throw new ConvexError("That client isn't here any more.");
  return c;
};
/** Dec 22 (Heston: "I should be able to add clients under clients and add projects under projects"): a client in
 *  Delivery's menu, one the business has or a new one (a real client, on the Clients page too). Nobody is told or invited. */
export const addClient = mutation({
  args: { clientId: v.optional(v.string()), name: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects"); await requireAll(ctx, "clients");
    const id = a.clientId !== undefined ? (await clientOf(ctx, a.clientId))._id : (await makeClient(ctx, a.name ?? "")).id;
    await ctx.db.patch(id, { onDelivery: Date.now() });
    return id;
  },
});
/** Takes a client that was added by hand off the menu. The client stays; one with a delivery still shows. */
export const dropClient = mutation({
  args: { clientId: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects"); await requireAll(ctx, "clients");
    await ctx.db.patch((await clientOf(ctx, a.clientId))._id, { onDelivery: undefined });
  },
});
/** A new project (a real one, on the Projects page too), under a client or on its own, with its delivery started: all or
 *  nothing, so a name that's refused leaves no half-made project. */
export const addProject = mutation({
  args: { name: v.string(), clientId: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects");
    if (a.clientId !== undefined) await requireAll(ctx, "clients"); // as filing anything under a client
    const c = a.clientId !== undefined ? await clientOf(ctx, a.clientId) : null;
    const name = tidy(a.name, 120);
    if (!name) throw new ConvexError("Give the project a name.");
    const bad = await folderNameProblem(ctx, "project", { name, clientId: c?._id ?? null });
    if (bad) throw new ConvexError(bad);
    const id = await ctx.db.insert("projects", { name, ...(c ? { client: c.name, clientId: c._id } : {}), createdAt: Date.now() });
    if (((await ctx.db.get(id))?.clientId ?? null) !== (c?._id ?? null)) throw new ConvexError("The project didn't take its client. Nothing was made.");
    await pushFolder(ctx, "project", id); // its folder in Dropbox, as for any new project
    await ensureFor(ctx, id);
    return id;
  },
});

/** A new folder, at the top of the page or inside another one. */
export const addAlbum = mutation({
  args: { deliveryId: v.string(), title: v.string(), shootId: v.optional(v.id("shoots")), parentId: v.optional(v.id("deliveryItems")) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects");
    const d = await deliveryOf(ctx, a.deliveryId);
    await shootOnProject(ctx, d, a.shootId);
    const items = await ctx.db.query("deliveryItems").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect();
    if (items.length >= MAX_FOLDERS) throw new ConvexError(`Up to ${MAX_FOLDERS} folders in a delivery.`);
    if (a.parentId) canHold(items, a.parentId, 1);
    const id = await ctx.db.insert("deliveryItems", { deliveryId: d._id, kind: "folder", title: tidy(a.title, 80) || "New folder", ...(a.parentId ? { parentId: a.parentId } : {}), ...(a.shootId ? { shootId: a.shootId } : {}), order: Math.max(0, ...items.map((i) => i.order)) + 1, published: false, createdAt: Date.now() });
    await touch(ctx, d);
    return id;
  },
});
/** A folder and every folder inside it, found from the top down (so a loop in the data can never be followed). */
export function inside(items: Doc<"deliveryItems">[], root: Id<"deliveryItems"> | null, only: (i: Doc<"deliveryItems">) => boolean = () => true): Doc<"deliveryItems">[] {
  const out: Doc<"deliveryItems">[] = [], seen = new Set<string>();
  const add = (i: Doc<"deliveryItems">) => { if (seen.has(i._id) || !only(i)) return; seen.add(i._id); out.push(i); for (const c of kids(i._id)) add(c); };
  const kids = (id: Id<"deliveryItems"> | null) => items.filter((i) => (i.parentId ?? null) === id).sort((a, b) => a.order - b.order);
  if (root) { const r = items.find((i) => i._id === root); if (r) add(r); } else for (const c of kids(null)) add(c);
  return out;
}
/** How many folders deep a folder is (1 at the top). */
function depthOf(items: Doc<"deliveryItems">[], id: Id<"deliveryItems"> | undefined) {
  let n = 0;
  for (let at = id; at && n <= MAX_FOLDERS; n++) at = items.find((i) => i._id === at)?.parentId;
  return n;
}
/** Can this folder hold another one that is itself `deep` folders deep? */
function canHold(items: Doc<"deliveryItems">[], parentId: Id<"deliveryItems">, deep: number) {
  if (!items.some((i) => i._id === parentId)) throw new ConvexError("That folder isn't in this delivery.");
  if (depthOf(items, parentId) + deep > MAX_DEPTH) throw new ConvexError(`Folders go up to ${MAX_DEPTH} deep.`);
}
async function shootOnProject(ctx: Ctx, d: Doc<"deliveries">, shootId: Id<"shoots"> | null | undefined) {
  if (!shootId) return;
  const s = await ctx.db.get(shootId);
  if (!s || s.projectId !== d.projectId) throw new ConvexError("That shoot day isn't on this project.");
}

/** Rename a folder, move it (into another one, or to the top with null), arrange it, tag its shoot day, pick its cover. */
export const editItem = mutation({
  args: { itemId: v.id("deliveryItems"), title: v.optional(v.string()), shootId: v.optional(v.union(v.id("shoots"), v.null())), coverId: v.optional(v.id("deliveryAssets")), parentId: v.optional(v.union(v.id("deliveryItems"), v.null())), before: v.optional(v.union(v.id("deliveryItems"), v.null())) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects");
    const it = await ctx.db.get(a.itemId);
    if (!it) throw new ConvexError("That folder isn't here any more.");
    const d = await deliveryOf(ctx, it.deliveryId);
    const items = await ctx.db.query("deliveryItems").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect();
    if (a.shootId) await shootOnProject(ctx, d, a.shootId);
    if (a.coverId) {
      const x = await ctx.db.get(a.coverId);
      if (!x || !inside(items, it._id).some((i) => i._id === x.itemId) || !["photo", "video"].includes(mediaOf(x.name)) || (it.published && !x.published)) throw new ConvexError(it.published ? "Pick a published picture or video in this folder (publish the new ones first)." : "Pick a picture or video in this folder.");
    }
    if (a.parentId) {
      const mine = inside(items, it._id);
      if (mine.some((i) => i._id === a.parentId)) throw new ConvexError("A folder can't go inside itself.");
      canHold(items, a.parentId, Math.max(...mine.map((i) => depthOf(items, i._id))) - depthOf(items, it._id) + 1);
    }
    await ctx.db.patch(it._id, { ...(a.title !== undefined ? { title: tidy(a.title, 80) || it.title } : {}), ...(a.shootId !== undefined ? { shootId: a.shootId ?? undefined } : {}), ...(a.coverId ? { coverId: a.coverId } : {}), ...(a.parentId !== undefined ? { parentId: a.parentId ?? undefined } : {}) });
    if (a.before !== undefined) {
      const parent = a.parentId !== undefined ? a.parentId : it.parentId ?? null;
      const sib = items.filter((i) => i._id !== it._id && (i.parentId ?? null) === parent).sort((x, y) => x.order - y.order);
      const at = a.before ? sib.findIndex((i) => i._id === a.before) : sib.length;
      if (at < 0) throw new ConvexError("That folder isn't next to this one.");
      sib.splice(at, 0, it);
      for (let i = 0; i < sib.length; i++) if (sib[i].order !== i + 1) await ctx.db.patch(sib[i]._id, { order: i + 1 });
    }
    await touch(ctx, d);
    return null;
  },
});

/** Covers that pointed at files that are gone. */
async function clearCovers(ctx: MutationCtx, d: Doc<"deliveries">, gone: Set<string>) {
  for (const i of await ctx.db.query("deliveryItems").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect()) if (i.coverId && gone.has(i.coverId)) await ctx.db.patch(i._id, { coverId: undefined });
  if (d.look?.coverAssetId && gone.has(d.look.coverAssetId)) await ctx.db.patch(d._id, { look: { ...d.look, coverAssetId: undefined } });
}

/** Removes a folder with everything in it from the delivery. Links to it stop working. */
export const removeItem = mutation({
  args: { itemId: v.id("deliveryItems") },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects");
    const it = await ctx.db.get(a.itemId);
    if (!it) throw new ConvexError("That folder isn't here any more.");
    const d = await deliveryOf(ctx, it.deliveryId);
    const all = inside(await ctx.db.query("deliveryItems").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect(), it._id);
    const ids = new Set<string>(all.map((i) => i._id));
    const gone = (await ctx.db.query("deliveryAssets").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect()).filter((x) => ids.has(x.itemId));
    for (const l of await ctx.db.query("deliveryLinks").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect()) if (l.itemId && l.on && all.some((i) => i._id === l.itemId)) await ctx.db.patch(l._id, { on: false });
    for (const i of all) await ctx.db.delete(i._id);
    await dropAssets(ctx, d.businessId, gone);
    await clearCovers(ctx, d, new Set(gone.map((x) => x._id)));
    await touch(ctx, d);
    return null;
  },
});

/** Add files: from the project's Dropbox folder (listed by projects.dropboxFiles) or its finished cuts, any kind, into
 *  any folder, at the end. Nothing is copied: the delivery points at the file. */
export const addFiles = mutation({
  args: {
    itemId: v.id("deliveryItems"),
    files: v.array(v.union(v.object({ kind: v.literal("dropbox"), path: v.string(), name: v.string(), size: v.optional(v.number()) }), v.object({ kind: v.literal("version"), versionId: v.id("versions") }))),
  },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects");
    const it = await ctx.db.get(a.itemId);
    if (!it) throw new ConvexError("That folder isn't here any more.");
    const d = await deliveryOf(ctx, it.deliveryId);
    const p = (await ctx.db.get(d.projectId))!;
    const have = await ctx.db.query("deliveryAssets").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect();
    if (have.length + a.files.length > MAX_FILES) throw new ConvexError("Up to 2,000 files in a delivery.");
    let order = Math.max(0, ...have.filter((x) => x.itemId === it._id).map((x) => x.order)) + 1, added = 0;
    for (const f of a.files) {
      let row: { name: string; size?: number; source: "dropbox" | "version"; dropboxPath?: string; versionId?: Id<"versions"> };
      if (f.kind === "dropbox") {
        const path = f.path.trim().toLowerCase();
        // Only the project's own Dropbox folder (the same rule as Final files).
        if (!p.dropboxFolder || !path.startsWith(`${p.dropboxFolder.toLowerCase().replace(/\/$/, "")}/`) || path.includes("..")) throw new ConvexError("That file isn't in this project's Dropbox folder.");
        // Review L7: the kind comes from the file itself (its path), not the name sent.
        const base = path.split("/").pop()!;
        const named = tidy(f.name, 200);
        row = { name: named && named.split(".").pop()?.toLowerCase() === base.split(".").pop() ? named : base, ...(f.size ? { size: f.size } : {}), source: "dropbox", dropboxPath: path };
      } else {
        const ver = await ctx.db.get(f.versionId);
        const vid = ver ? await ctx.db.get(ver.videoId) : null;
        if (!ver || !vid || vid.projectId !== p._id) throw new ConvexError("That cut isn't in this project.");
        const ext = (/\.([a-z0-9]{2,5})$/i.exec(String((ver as { fileName?: string }).fileName ?? "")) ?? [, "mp4"])[1]!.toLowerCase(); // review L9
        row = { name: `${vid.title} v${ver.number}.${VIDEO.test(`x.${ext}`) ? ext : "mp4"}`.slice(0, 200), ...(ver.fileSize ? { size: ver.fileSize } : {}), source: "version", versionId: ver._id };
      }
      if (have.some((x) => x.itemId === it._id && ((x.dropboxPath && x.dropboxPath === row.dropboxPath) || (x.versionId && x.versionId === row.versionId)))) continue;
      await ctx.db.insert("deliveryAssets", { deliveryId: d._id, itemId: it._id, ...row, order: order++, published: false, createdAt: Date.now() });
      added++;
    }
    await touch(ctx, d);
    if (added && a.files.some((f) => f.kind === "dropbox")) await ctx.scheduler.runAfter(0, internal.deliveryMedia.settle, { deliveryId: d._id });
    return { added };
  },
});

export const editAsset = mutation({
  args: { assetId: v.id("deliveryAssets"), shootId: v.optional(v.union(v.id("shoots"), v.null())), before: v.optional(v.union(v.id("deliveryAssets"), v.null())) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects");
    const x = await ctx.db.get(a.assetId);
    if (!x) throw new ConvexError("That file isn't here any more.");
    const d = await deliveryOf(ctx, x.deliveryId);
    if (a.shootId !== undefined) { await shootOnProject(ctx, d, a.shootId); await ctx.db.patch(x._id, { shootId: a.shootId ?? undefined }); }
    if (a.before !== undefined) {
      // Drag to arrange: put it before another file in the same folder (or at the end).
      const sib = (await ctx.db.query("deliveryAssets").withIndex("by_item", (q) => q.eq("itemId", x.itemId)).collect()).filter((y) => y._id !== x._id).sort((p, q) => p.order - q.order);
      const at = a.before ? sib.findIndex((y) => y._id === a.before) : sib.length;
      if (at < 0) throw new ConvexError("That file isn't in this folder.");
      sib.splice(at, 0, x);
      for (let i = 0; i < sib.length; i++) if (sib[i].order !== i + 1) await ctx.db.patch(sib[i]._id, { order: i + 1 });
    }
    await touch(ctx, d);
    return null;
  },
});

export const removeAsset = mutation({
  args: { assetId: v.id("deliveryAssets") },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects");
    const x = await ctx.db.get(a.assetId);
    if (!x) return null;
    const d = await deliveryOf(ctx, x.deliveryId);
    await dropAssets(ctx, d.businessId, [x]);
    await clearCovers(ctx, d, new Set([x._id]));
    await touch(ctx, d);
    return null;
  },
});

/** Several files at once: into another folder of the same delivery, or out of the delivery (`to: null`). */
export const moveAssets = mutation({
  args: { assetIds: v.array(v.id("deliveryAssets")), to: v.union(v.id("deliveryItems"), v.null()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects");
    if (a.assetIds.length > 500) throw new ConvexError("Up to 500 files at a time.");
    const to = a.to ? await ctx.db.get(a.to) : null;
    if (a.to && !to) throw new ConvexError("That folder isn't here any more.");
    const xs = (await Promise.all([...new Set(a.assetIds)].map((id) => ctx.db.get(id)))).filter((x): x is Doc<"deliveryAssets"> => !!x);
    if (!xs.length) return { moved: 0 };
    const d = await deliveryOf(ctx, xs[0].deliveryId);
    if (xs.some((x) => x.deliveryId !== d._id) || (to && to.deliveryId !== d._id)) throw new ConvexError("Those files aren't all in this delivery.");
    if (!to) { await dropAssets(ctx, d.businessId, xs); await clearCovers(ctx, d, new Set(xs.map((x) => x._id))); }
    else {
      let order = Math.max(0, ...(await ctx.db.query("deliveryAssets").withIndex("by_item", (q) => q.eq("itemId", to._id)).collect()).map((x) => x.order)) + 1;
      for (const x of xs) if (x.itemId !== to._id) await ctx.db.patch(x._id, { itemId: to._id, order: order++ });
    }
    await touch(ctx, d);
    return { moved: xs.length };
  },
});

/** How the page looks. Everyone who opens it sees the change at once (nothing here says anything new, so it isn't Publish's). */
export const setLook = mutation({
  args: {
    deliveryId: v.string(), title: v.optional(v.string()), description: v.optional(v.string()),
    cover: v.optional(v.union(v.literal("auto"), v.literal("none"), v.object({ assetId: v.id("deliveryAssets") }))), logo: v.optional(v.literal("auto")),
    layout: v.optional(v.union(v.literal("fit"), v.literal("fill"))), display: v.optional(v.union(v.literal("grid"), v.literal("list"))), size: v.optional(v.union(v.literal("s"), v.literal("m"), v.literal("l"))),
  },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects");
    const d = await deliveryOf(ctx, a.deliveryId);
    const look = { ...(d.look ?? {}) };
    if (a.title !== undefined) look.title = tidy(a.title, 80) || undefined;
    if (a.description !== undefined) look.description = a.description.trim().slice(0, 1000) || undefined;
    if (a.cover !== undefined) {
      if (typeof a.cover === "object") {
        const x = await ctx.db.get(a.cover.assetId);
        if (!x || x.deliveryId !== d._id || !["photo", "video"].includes(mediaOf(x.name))) throw new ConvexError("Pick a picture or video in this delivery.");
        look.coverAssetId = x._id;
        if (x.source === "dropbox" && !x.largeId) await ctx.scheduler.runAfter(0, internal.deliveryMedia.large, { assetId: x._id });
      } else look.coverAssetId = undefined;
      look.noCover = a.cover === "none" ? true : undefined;
      await deleteFile(ctx, look.coverFileId, d.businessId ?? null);
      look.coverFileId = undefined;
    }
    if (a.logo) { await deleteFile(ctx, look.logoFileId, d.businessId ?? null); look.logoFileId = undefined; }
    if (a.layout) look.layout = a.layout;
    if (a.display) look.display = a.display;
    if (a.size) look.size = a.size;
    await ctx.db.patch(d._id, { look, updatedAt: Date.now() });
    return null;
  },
});

/** Publish (changes): what's here becomes what the client sees. The first publish starts the term. `tell`: a note in
 *  the client's Inbox ("New files are ready in your Delivery"); off by default for a change. */
export const publish = mutation({
  args: { deliveryId: v.string(), tell: v.boolean() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects");
    const d = await deliveryOf(ctx, a.deliveryId);
    if (d.state === "ended") throw new ConvexError("This delivery ended. Renew it first.");
    const p = (await ctx.db.get(d.projectId))!;
    const assets = await ctx.db.query("deliveryAssets").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect();
    if (!assets.length) throw new ConvexError("Add some files first.");
    const fresh = assets.filter((x) => !x.published).length;
    for (const x of assets) if (!x.published) await ctx.db.patch(x._id, { published: true });
    for (const it of await ctx.db.query("deliveryItems").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect()) if (!it.published) await ctx.db.patch(it._id, { published: true });
    const now = Date.now(), first = d.state === "draft";
    const s = await settingsOf(ctx, p.businessId);
    await ctx.db.patch(d._id, { state: "published", changed: false, publishedAt: now, ...(first && !d.keptUntil ? { keptUntil: addYears(todayCentral(now), d.termYears ?? s.termYears) } : {}), updatedAt: now });
    let told = 0;
    const biz = await businessOf(ctx, p);
    if (a.tell && biz) for (const person of await portalPeople(ctx, p)) {
      if (await postToInbox(ctx, { businessId: biz, clientId: p.clientId, email: person.email, kind: "final_files", title: first ? "Your files are ready in Delivery" : "New files are ready in your Delivery", text: `${label(p)}${fresh ? ` · ${fresh} new` : ""}`, link: `/delivery?project=${p._id}`, linkLabel: "Open Delivery", source: { module: "projects", id: d._id }, key: `delivery:${d._id}:${now}` })) told++;
    }
    await audit(ctx, { kind: "sent", where: "Post › Delivery", link: `/delivery/${p._id}`, text: `Published ${label(p)}'s delivery${fresh ? ` (${fresh} new file${fresh === 1 ? "" : "s"})` : ""}${told ? `, told ${told}` : ""}` });
    return { told, fresh };
  },
});

/** Kept until (Change the date, or the term and price for this delivery). */
export const setTerm = mutation({
  args: { deliveryId: v.string(), keptUntil: v.optional(v.string()), priceCents: v.optional(v.number()), termYears: v.optional(v.number()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects");
    const d = await deliveryOf(ctx, a.deliveryId);
    if (a.keptUntil && (!/^\d{4}-\d{2}-\d{2}$/.test(a.keptUntil) || new Date(`${a.keptUntil}T12:00:00Z`).toISOString().slice(0, 10) !== a.keptUntil)) throw new ConvexError("Pick a day.");
    // Review M2: how long it's kept, and the price, are money: Payments (a shorter date is anyone's with Projects).
    if (a.priceCents !== undefined || a.termYears !== undefined || (a.keptUntil && a.keptUntil > (d.keptUntil ?? ""))) await requireAll(ctx, "payments");
    if (a.priceCents !== undefined && (!Number.isFinite(a.priceCents) || a.priceCents < 0 || a.priceCents > 1_000_000)) throw new ConvexError("Set a yearly price up to $10,000.");
    if (a.termYears !== undefined && (!Number.isInteger(a.termYears) || a.termYears < 1 || a.termYears > 10)) throw new ConvexError("Pick a term of 1 to 10 years.");
    if (a.keptUntil && a.keptUntil !== d.keptUntil && (await waitingInvoice(ctx, d))) throw new ConvexError(WAITING);
    await ctx.db.patch(d._id, { ...(a.keptUntil ? { keptUntil: a.keptUntil, reminded: [], renewal: undefined, ...(d.state === "ended" && a.keptUntil > todayCentral() ? { state: "published" as const, endedAt: undefined } : {}) } : {}), ...(a.priceCents !== undefined ? { priceCents: Math.round(a.priceCents) } : {}), ...(a.termYears !== undefined ? { termYears: a.termYears } : {}), updatedAt: Date.now() });
    return null;
  },
});

/** Renewal (ending soon): offer it (the client sees Keep it / No thanks), keep it another year free, or let it end. */
export const renewal = mutation({
  args: { deliveryId: v.string(), choice: v.union(v.literal("offer"), v.literal("free"), v.literal("end")) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects");
    if (a.choice !== "end") await requireAll(ctx, "payments"); // review M2: offering a price or a free year needs Payments
    const d = await deliveryOf(ctx, a.deliveryId);
    if (!d.keptUntil) throw new ConvexError("Publish it first.");
    if (await waitingInvoice(ctx, d)) throw new ConvexError(WAITING);
    const now = Date.now();
    if (a.choice === "free") await ctx.db.patch(d._id, { keptUntil: addYears(d.keptUntil > todayCentral() ? d.keptUntil : todayCentral(), 1), renewal: { status: "free", at: now }, reminded: [], ...(d.state === "ended" ? { state: "published" as const, endedAt: undefined } : {}), updatedAt: now });
    else if (a.choice === "offer") await ctx.db.patch(d._id, { renewal: { status: "offered", at: now }, updatedAt: now });
    else await ctx.db.patch(d._id, { renewal: { status: "ending", at: now }, updatedAt: now });
    return null;
  },
});

/** The owner pressed "Renewed" after the client's invoice was sent or paid: another year. */
export const renewed = mutation({
  args: { deliveryId: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "payments");
    const d = await deliveryOf(ctx, a.deliveryId);
    if (!d.keptUntil) throw new ConvexError("Publish it first.");
    if (await waitingInvoice(ctx, d)) throw new ConvexError(WAITING);
    const now = Date.now();
    await ctx.db.patch(d._id, { keptUntil: addYears(d.keptUntil > todayCentral() ? d.keptUntil : todayCentral(), 1), renewal: { status: "renewed", at: now }, renewalInvoiceId: undefined, reminded: [], ...(d.state === "ended" ? { state: "published" as const, endedAt: undefined } : {}), updatedAt: now });
    return null;
  },
});

/** Review L3: shown to the client only while published and not past its day (the daily job may not have run yet). */
export const live = (d: Doc<"deliveries">) => d.state === "published" && (!d.keptUntil || d.keptUntil >= todayCentral());

// ---------- links to a file (play, download): the owner, a client who can see it, or a shared link ----------

type AssetBy = { viewer: "owner" | "client" | "guest"; who: string; whoKey: string };
const NOT_HERE = "That file isn't available.";
const askArgs = { assetId: v.id("deliveryAssets"), token: v.optional(v.string()), proof: v.optional(v.string()), versionId: v.optional(v.id("versions")) };
type Access = { x: Doc<"deliveryAssets">; p: Doc<"projects">; businessId: Id<"businesses"> | null; download: boolean; by: AssetBy; link: Doc<"deliveryLinks"> | null; older: Doc<"versions"> | null };
/** May the caller have this file, and who are they? The owner side, a client who can see it, or a shared link (with its
 *  password's proof when it has one). `versionId`: an older version of a cut, where those may be seen. */
export async function assetAccess(ctx: Ctx, a: { assetId: Id<"deliveryAssets">; token?: string; proof?: string; versionId?: Id<"versions"> }): Promise<Access> {
  const l = a.token ? await linkByToken(ctx, a.token, a.proof) : null; // first: the link decides which business this call is for
  if (a.token && (!l || l.locked)) throw new ConvexError(NOT_HERE);
  const x = await ctx.db.get(a.assetId);
  const d = x ? await ctx.db.get(x.deliveryId) : null;
  if (!x || !d) throw new ConvexError(NOT_HERE);
  const p = await ctx.db.get(d.projectId);
  if (!p) throw new ConvexError(NOT_HERE);
  // Heston (Dec 14): a cut whose video went to another client isn't this project's to hand out any more.
  if (!(await stillTheirs(ctx, p, x))) throw new ConvexError(NOT_HERE);
  const older = async (may: boolean) => {
    if (!a.versionId || a.versionId === x.versionId) return null;
    const found = may ? (await olderCuts(ctx, await cutOf(ctx, p, x))).find((y) => y._id === a.versionId) : null;
    if (!found) throw new ConvexError(NOT_HERE);
    return found;
  };
  if (l) {
    if (l.d._id !== d._id || !(await seenBy(ctx, d, l.link.itemId ?? null, x))) throw new ConvexError(NOT_HERE);
    focusBusiness(ctx, d.businessId);
    // Second review N2: the owner or the team looking at a client's link while signed in is the owner side (kept,
    // never counted or announced). Anyone else on a shared link has no name: "someone with the link" (Dec 14, step 9).
    const staff = await staffHere(ctx);
    return { x, p, businessId: d.businessId ?? null, download: l.link.downloads, link: l.link, older: await older(l.link.versions === true), by: staff ? { viewer: "owner", who: staff.name, whoKey: "owner" } : { viewer: "guest", who: "Someone with a shared link", whoKey: `dl:${l.link._id}` } };
  }
  let owner: { name: string } | null = null;
  try { owner = await requireAll(ctx as QueryCtx, "projects"); } catch { owner = null; }
  if (owner) return { x, p, businessId: p.businessId ?? null, download: true, link: null, older: await older(true), by: { viewer: "owner", who: owner.name, whoKey: "owner" } };
  const me = await requireSignedIn(ctx as QueryCtx);
  if (me.kind !== "client" || !live(d) || !(await myProjects(ctx as QueryCtx, me.email)).has(p._id) || !(await seenBy(ctx, d, null, x))) throw new ConvexError(NOT_HERE);
  return { x, p, businessId: p.businessId ?? null, download: true, link: null, older: await older(false), by: { viewer: "client", who: `${me.name} · ${me.email}`, whoKey: `u:${me.userId}` } };
}
/** Is this published file somewhere under what's shared (everything, or one folder), with every folder above it published too? */
async function seenBy(ctx: Ctx, d: Doc<"deliveries">, root: Id<"deliveryItems"> | null, x: Doc<"deliveryAssets">) {
  if (!x.published) return false;
  const items = await ctx.db.query("deliveryItems").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect();
  return inside(items, root, (i) => i.published).some((i) => i._id === x.itemId);
}
/** Heston (Dec 14; third review T-M1): a cut, or the Dropbox original of one, only while its video is this client's. */
async function stillTheirs(ctx: Ctx, p: Doc<"projects">, x: Doc<"deliveryAssets">) {
  if (x.source === "version") return await cutStillThere(ctx, p, x.versionId);
  return x.source !== "dropbox" || mediaOf(x.name) !== "video" || await fileStillThere(ctx, p, x.dropboxPath);
}
/** The version in Review a delivered file is: the cut itself, or the one made from that very Dropbox file. */
async function cutOf(ctx: Ctx, p: Doc<"projects">, x: Doc<"deliveryAssets">): Promise<Doc<"versions"> | null> {
  if (x.versionId) return await ctx.db.get(x.versionId);
  if (x.source !== "dropbox" || !x.dropboxPath || mediaOf(x.name) !== "video") return null;
  const f = (await ctx.db.query("dropFiles").withIndex("by_business_path", (q) => q.eq("businessId", p.businessId).eq("pathLower", x.dropboxPath!)).collect()).filter((y) => y.versionId).sort((a, b) => b.firstSeenAt - a.firstSeenAt)[0];
  return f ? await ctx.db.get(f.versionId!) : null;
}
/** The versions before a delivered cut (never one made after it), newest first. */
async function olderCuts(ctx: Ctx, ver: Doc<"versions"> | null) {
  if (!ver) return [];
  return (await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", ver.videoId)).collect()).filter((y) => y.number < ver.number && y.status === "ready").sort((a, b) => b.number - a.number);
}
/** A file's small picture: its own, or its cut's. Null: none (yet). */
async function pictureOf(ctx: Ctx, p: Doc<"projects">, x: Doc<"deliveryAssets">): Promise<string | null> {
  if (x.previewId) return await fileLink(x.previewId, "picture.jpg");
  const ver = await cutOf(ctx, p, x);
  return ver ? await signedThumbUrl(ver) : null;
}

/** The Dropbox folders a project's delivered files may be in after a move: its own, and its client's part of Delivery files
 *  (deliveryMedia.ts adds the project's own part, where the file was). Projects with no client share nobody's. */
export async function homesOf(ctx: Ctx, p: Doc<"projects"> | null | undefined): Promise<string[]> {
  const c = p?.clientId ? await ctx.db.get(p.clientId) : null;
  return [...(p?.dropboxFolder ? [p.dropboxFolder.replace(/\/$/, "")] : []), ...(c?.name ? [`/Delivery files/${safeName(c.name, 80)}`] : [])];
}
export const assetFor = internalQuery({
  args: askArgs,
  handler: async (ctx, a) => {
    const f = await assetAccess(ctx, a);
    const ver = f.older ?? await cutOf(ctx, f.p, f.x);
    const ext = /\.([a-z0-9]{2,5})$/i.exec(f.x.name)?.[1] ?? "mp4";
    return {
      x: f.x, folders: await homesOf(ctx, f.p), businessId: f.businessId, download: f.download, media: mediaOf(f.x.name), older: !!f.older,
      cut: f.older?._id ?? (f.x.source === "version" ? f.x.versionId! : null), // downloaded as the cut's own file
      name: f.older ? `${f.x.name.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/ v\d+$/i, "")} v${f.older.number}.${ext}` : f.x.name,
      // To watch: the copy made for playing, so a screen never gets the master when a copy will do.
      watch: ver ? await hd1080Url(ver) ?? await downloadFileUrl(ver, "copy") : null,
    };
  },
});

/** Dec 14 (step 9): the page says a Download was pressed (the file's address is the same one it plays from, so the
 *  server can't tell a download from a play by itself). Same check as the file's address; written only when this
 *  caller may download it. The owner side's own are kept but never counted. */
export const downloaded = mutation({ whenReadOnly: true,
  args: askArgs,
  handler: async (ctx, a) => {
    const f = await assetAccess(ctx, a);
    if (!f.download) return null;
    focusBusiness(ctx, f.p.businessId); // a client of two businesses: this row and its notice are this project's business's
    const versionId = f.older?._id ?? (f.x.source === "version" ? f.x.versionId : undefined);
    await addDownload(ctx, await finalRow(ctx, f.p, { fileKey: f.x._id, name: f.x.name, ...(versionId ? { versionId } : {}), ...f.by }), FINALS_NOTIFY);
    return null;
  },
});

/** A short-lived address for one file. `use`: "view" to look at or play (a picture made of it, or the copy made for
 *  playing); "download" for the file itself, refused when downloads are off. Pages open from before Dec 22 send neither
 *  and get the file as before, unless downloads are off. `attach`: for a browser with no save box (a phone), whether the
 *  link really comes back as a download (as library.downloadLink). */
export const assetUrl = action({ whenReadOnly: true,
  args: { ...askArgs, use: v.optional(v.union(v.literal("view"), v.literal("download"))), attach: v.optional(v.boolean()) },
  handler: async (ctx, { attach, ...rest }): Promise<FileLink> => {
    const r = await linkTo(ctx, rest, attach === true && rest.use === "download");
    return attach && rest.use === "download" ? { ...r, attachment: await comesAsDownload(r.url) } : r;
  },
});
type FileLink = { url: string; name: string; download: boolean; fallback?: boolean; copy?: boolean; attachment?: boolean };
async function linkTo(ctx: ActionCtx, { use, ...a }: { assetId: Id<"deliveryAssets">; token?: string; proof?: string; versionId?: Id<"versions">; use?: "view" | "download" }, attach: boolean): Promise<FileLink> {
  const f: { x: Doc<"deliveryAssets">; businessId: Id<"businesses"> | null; download: boolean; media: Media; older: boolean; cut: Id<"versions"> | null; name: string; watch: string | null; folders: string[] } = await ctx.runQuery(internal.delivery.assetFor, a);
  if (use === "download" && !f.download) throw new ConvexError("Downloads are off for this link.");
  const looking = use === "view" || !f.download;
  const as = forBusiness(ctx, f.businessId);
  const out = (url: string) => ({ url, name: f.name, download: f.download });
  if (looking && f.watch) return out(f.watch);
  if (f.cut) {
    const r = await resolveDownload(as, f.cut, f.name, Math.floor(Date.now() / 1000) + (attach ? ATTACH_LINK_SECONDS : 4 * 3600), attach, use !== "download");
    return { url: r.url, name: r.name, download: f.download, ...(r.fallback ? { fallback: true } : {}), ...(r.copy ? { copy: true } : {}) };
  }
  if (looking && f.media === "photo") {
    const id: Id<"_storage"> | null = f.x.largeId ?? await as.runAction(internal.deliveryMedia.large, { assetId: f.x._id }) ?? f.x.previewId ?? null;
    const url = await fileLink(id, "picture.jpg");
    if (url) return out(url);
  }
  // Downloads off: a video or a sound plays from its own file (there's no other), but a picture, a logo or a document
  // that no picture could be made of isn't handed out.
  if (!f.download && f.media !== "video" && f.media !== "audio") throw new ConvexError("There's no preview of this file.");
  if (f.x.source === "file") { const url = await fileLink(f.x.fileId, f.x.name); if (!url) throw new ConvexError(NOT_HERE); return out(url); }
  return out(await as.runAction(internal.deliveryMedia.fileUrl, { path: f.x.dropboxPath!, moved: { dbxId: f.x.dbxId, size: f.x.size, folders: f.folders } }));
}

// ---------- the client's side ----------

type Shown = { _id: Id<"deliveryItems">; parentId: Id<"deliveryItems"> | null; kind: string; title: string; coverId: Id<"deliveryAssets"> | null; cover: string | null; assets: Array<{ _id: Id<"deliveryAssets">; name: string; size: number | null; media: Media; thumb: string | null; at?: number; seconds?: number | null; pixels?: string | null; version?: number | null; older?: Array<{ _id: Id<"versions">; number: number }> }> };
/** What a client, or someone with a link, sees: published folders with something in them (everything, or one folder and
 *  what's inside it, never what's around it) and their files. `link`: what that link lets people see. */
async function shownTo(ctx: Ctx, d: Doc<"deliveries">, p: Doc<"projects">, root: Id<"deliveryItems"> | null = null, link: Doc<"deliveryLinks"> | null = null): Promise<Shown[]> {
  const items = inside(await ctx.db.query("deliveryItems").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect(), root, (i) => i.published);
  const here = new Set<string>(items.map((i) => i._id));
  const details = link?.details !== false; // a client's own links, from before, show sizes as they always did
  const more = link?.by === "business" && link.details === true, versions = link?.versions === true;
  const files = (await ctx.db.query("deliveryAssets").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect()).filter((x) => x.published && here.has(x.itemId)).sort((a, b) => a.order - b.order);
  const rows = (await Promise.all(files.map(async (x) => {
    // Heston (Dec 14): a cut whose video went to another client isn't shown here any more.
    if (!(await stillTheirs(ctx, p, x))) return null;
    const ver = more || versions ? await cutOf(ctx, p, x) : null;
    return { itemId: x.itemId, row: {
      _id: x._id, name: x.name, size: details ? x.size ?? null : null, media: mediaOf(x.name), thumb: await pictureOf(ctx, p, x),
      ...(more ? { at: x.createdAt, seconds: ver?.lengthSeconds ?? null, pixels: ver?.width && ver.height ? `${ver.width} × ${ver.height}` : null, version: ver?.number ?? null } : {}),
      ...(versions ? { older: (await olderCuts(ctx, ver)).map((y) => ({ _id: y._id, number: y.number })) } : {}),
    } };
  }))).filter((r) => r !== null);
  const full = new Set<string>(rows.map((r) => r.itemId));
  for (const i of [...items].reverse()) if (full.has(i._id) && i.parentId && i._id !== root) full.add(i.parentId); // a folder's folders come after it
  return items.filter((i) => full.has(i._id)).map((i) => {
    const under = new Set<string>(inside(items, i._id).map((y) => y._id));
    const pics = rows.filter((r) => under.has(r.itemId));
    const cover = pics.find((r) => r.row._id === i.coverId) ?? pics.find((r) => r.row.thumb) ?? pics.find((r) => r.row.media === "photo");
    return { _id: i._id, parentId: i._id === root ? null : i.parentId ?? null, kind: i.kind, title: i.title, coverId: cover?.row._id ?? null, cover: cover?.row.thumb ?? null, assets: rows.filter((r) => r.itemId === i._id).map((r) => r.row) };
  });
}

/** The page around the files: its name, words, cover, logo and layout. `root`: a link to one folder says only that
 *  folder's name, with a picture from inside it: never the page's own cover or logo, which can show what else is there
 *  or whose it is (review M2). A cover picked from the files shows only where that file does. */
async function pageOf(ctx: Ctx, d: Doc<"deliveries">, p: Doc<"projects">, files: Array<{ _id: Id<"deliveryAssets">; thumb: string | null }>, root: { title: string; coverId: Id<"deliveryAssets"> | null } | null) {
  const { coverFileId, logoFileId, ...rest } = d.look ?? {};
  const look: NonNullable<Doc<"deliveries">["look"]> = root ? rest : { ...rest, coverFileId, logoFileId };
  const biz = d.businessId ? await ctx.db.get(d.businessId) : null;
  const c = p.clientId ? await ctx.db.get(p.clientId) : null;
  const at = look.coverFileId || look.noCover ? null : files.find((x) => x._id === look.coverAssetId) ?? files.find((x) => x._id === root?.coverId && x.thumb) ?? files.find((x) => x.thumb) ?? null;
  const large = at ? (await ctx.db.get(at._id))?.largeId : null;
  return {
    title: root?.title ?? look.title ?? p.name, description: root ? null : look.description ?? null,
    cover: look.coverFileId ? await fileLink(look.coverFileId, "cover") : large ? await fileLink(large, "cover.jpg") : at?.thumb ?? null,
    coverFile: at && !large ? at._id : null, // the page asks for a bigger picture of this one
    logo: look.logoFileId ? await fileLink(look.logoFileId, "logo") : root ? null : await fileLink((c?.brandKit as { logoFileId?: Id<"_storage"> } | undefined)?.logoFileId, "logo"),
    layout: look.layout ?? "fit" as const, display: look.display ?? "grid" as const, size: look.size ?? "m" as const,
    by: biz?.name ?? null,
  };
}

export const forClient = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireSignedIn(ctx);
    if (me.kind !== "client") return [];
    const mine = await myProjects(ctx, me.email);
    const out = [];
    for (const [, r] of mine) {
      const d = await ctx.db.query("deliveries").withIndex("by_project", (q) => q.eq("projectId", r.project._id)).first();
      if (!d || !live(d)) continue;
      const biz = d.businessId ? await ctx.db.get(d.businessId) : null;
      const s = await settingsOf(ctx, d.businessId);
      const today = todayCentral();
      const left = d.keptUntil ? daysBetween(today, d.keptUntil) : null;
      const links = (await ctx.db.query("deliveryLinks").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect()).filter((l) => l.by === me.email.toLowerCase());
      const items = await shownTo(ctx, d, r.project);
      out.push({
        _id: d._id, project: label(r.project), projectId: r.project._id, business: biz?.name ?? null, keptUntil: d.keptUntil ?? null, items, page: await pageOf(ctx, d, r.project, items.flatMap((i) => i.assets), null),
        offer: items.length && offerShown(d, s, today) ? { priceCents: d.priceCents ?? s.priceCents, until: d.keptUntil! } : null,
        answered: d.renewal?.status === "kept" || d.renewal?.status === "declined" ? d.renewal.status : null,
        links: links.map((l) => ({ _id: l._id, token: l.token, itemId: l.itemId ?? null, downloads: l.downloads, on: l.on })),
      });
    }
    return out;
  },
});

/** Third review T-L2: anything published left in it (a video moved to another client takes its cuts out). */
async function hasPublished(ctx: Ctx, d: Doc<"deliveries">) {
  return (await ctx.db.query("deliveryAssets").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect()).some((x) => x.published);
}

/** The renewal question shows 30 days before the end: offered by the owner, or on in Settings with nothing decided. */
function offerShown(d: Doc<"deliveries">, s: DeliverySettings, today: string) {
  const left = d.keptUntil ? daysBetween(today, d.keptUntil) : null;
  return left !== null && left >= 0 && left <= 30 && (d.renewal?.status === "offered" || (s.offerRenewal && !d.renewal));
}
async function clientDelivery(ctx: Ctx, deliveryId: Id<"deliveries">) {
  const me = await requireSignedIn(ctx);
  const d = await ctx.db.get(deliveryId);
  if (me.kind !== "client" || !d || !live(d) || !(await myProjects(ctx, me.email)).has(d.projectId)) throw new ConvexError("That delivery isn't available.");
  focusBusiness(ctx, d.businessId); // review L4: a client of two businesses
  return { me, d };
}

/** Review M1 (Nov 17): the renewal invoice this delivery is waiting on (drafted, sending or sent, not paid or voided). */
async function waitingInvoice(ctx: Ctx, d: Doc<"deliveries">) {
  const i = d.renewalInvoiceId ? await ctx.db.get(d.renewalInvoiceId) : null;
  return i && (i.status === "draft" || i.status === "sending" || i.status === "open") ? i : null;
}
const WAITING = "Its renewal invoice is waiting: paid, it adds the year. Delete or void it first (Payments › Invoices) to change the renewal.";

/** Q6: next year's invoice, drafted (never sent): billed to the client person who chose Keep it, due by the end date. */
async function draftRenewal(ctx: MutationCtx, d: Doc<"deliveries">, p: Doc<"projects">, who: { name: string; email: string }, priceCents: number) {
  const now = Date.now();
  const until = addYears(d.keptUntil! > todayCentral() ? d.keptUntil! : todayCentral(), 1);
  const soonest = addDays(todayCentral(now), 7);
  const client = p.clientId ? await ctx.db.get(p.clientId) : null;
  return await ctx.db.insert("invoices", {
    ...(d.businessId ? { businessId: d.businessId } : {}), projectId: p._id, ...(p.clientId ? { clientId: p.clientId } : {}), deliveryId: d._id,
    kind: "other", title: `Delivery, another year · ${label(p)}`.slice(0, 120),
    billTo: { name: who.name, email: who.email.toLowerCase(), ...(client?.name ? { company: shownName(client.name) } : {}), ...(await billingPostal(ctx, p.clientId)) },
    lines: [{ id: "delivery", description: `Delivery: final files kept another year (until ${longDay(until)}) · ${label(p)}`.slice(0, 300), qty: 1, unitCents: priceCents }],
    dueDate: d.keptUntil! > soonest ? d.keptUntil! : soonest, status: "draft",
    totalCents: priceCents, amountPaidCents: 0, amountRemainingCents: priceCents,
    history: [{ kind: "created", at: now, detail: `Delivery renewal: the client chose Keep it (until ${longDay(until)})` }], createdAt: now, updatedAt: now,
  });
}

/** Q6 (called from invoices when one is paid): a paid renewal invoice adds the year, once each. */
export async function deliveryPaid(ctx: MutationCtx, i: Doc<"invoices">) {
  const d = i.deliveryId ? await ctx.db.get(i.deliveryId) : null;
  // Review M1: any paid renewal invoice of this delivery adds its year, once (not only the one it points at).
  if (!d || !d.keptUntil || (d.renewalsPaid ?? []).includes(i._id)) return;
  const now = Date.now();
  await ctx.db.patch(d._id, { keptUntil: addYears(d.keptUntil > todayCentral() ? d.keptUntil : todayCentral(), 1), renewal: { status: "renewed", at: now }, renewalsPaid: [...(d.renewalsPaid ?? []), i._id], ...(d.renewalInvoiceId === i._id ? { renewalInvoiceId: undefined } : {}), reminded: [], ...(d.state === "ended" ? { state: "published" as const, endedAt: undefined } : {}), updatedAt: now });
  const p = await ctx.db.get(d.projectId);
  if (d.businessId && p) await ctx.scheduler.runAfter(0, internal.bell.post, { businessId: d.businessId, kind: "payments", title: `${label(p)}'s Delivery renewal is paid: kept another year`, key: `delivery-paid:${d._id}:${i._id}`, link: `/delivery/${p._id}`, projectId: p._id });
}

/** Q6: that invoice voided or its draft deleted: the client can answer again (the end date doesn't change). */
export async function deliveryDropped(ctx: MutationCtx, i: Doc<"invoices">) {
  const d = i.deliveryId ? await ctx.db.get(i.deliveryId) : null;
  if (!d || d.renewalInvoiceId !== i._id) return;
  await ctx.db.patch(d._id, { renewalInvoiceId: undefined, ...(d.renewal?.status === "kept" ? { renewal: { status: "offered" as const, at: Date.now() } } : {}), updatedAt: Date.now() });
}

/** 30 days before the end: Keep it (another year; its invoice is drafted for the owner to send) or No thanks. */
export const clientAnswer = mutation({
  args: { deliveryId: v.id("deliveries"), keep: v.boolean() },
  handler: async (ctx, a) => {
    const { me, d } = await clientDelivery(ctx, a.deliveryId);
    const p = (await ctx.db.get(d.projectId))!;
    // Review M3: only while the question is showing (never over the owner's free year, renewal or Let it end).
    if (!offerShown(d, await settingsOf(ctx, d.businessId), todayCentral()) || !(await hasPublished(ctx, d))) throw new ConvexError("There's nothing to answer right now.");
    const by = me.name?.trim() || me.email;
    // Heston (Nov 17, Q6): Keep it drafts next year's invoice for the owner to send, as storage renewals do (D140).
    // Nothing goes to the client until the owner sends it; paid, the delivery gets its year (deliveryPaid).
    const price = Math.round(d.priceCents ?? (await settingsOf(ctx, d.businessId)).priceCents);
    const waiting = await waitingInvoice(ctx, d); // review M1: never a second one while one waits
    const invoiceId = !a.keep ? undefined : waiting ? waiting._id : price > 0 ? await draftRenewal(ctx, d, p, { name: by, email: me.email }, price) : undefined;
    await ctx.db.patch(d._id, { renewal: { status: a.keep ? "kept" : "declined", at: Date.now(), by }, ...(invoiceId ? { renewalInvoiceId: invoiceId } : {}), updatedAt: Date.now() });
    // Review M4: the owner hears at once (bell, with a phone alert where Payments alerts are on).
    if (d.businessId) await ctx.scheduler.runAfter(0, internal.bell.post, { businessId: d.businessId, kind: "payments", title: `${by} ${a.keep ? "wants to keep" : "doesn't need"} ${label(p)}'s Delivery another year${a.keep ? (invoiceId ? ": the invoice is drafted, send it" : ": send the invoice") : ""}`, key: `delivery-renewal:${d._id}:${d.keptUntil}`, link: invoiceId ? `/payments/invoices/${invoiceId}` : `/delivery/${p._id}?renew=1`, projectId: p._id });
    await audit(ctx, { kind: "settings", where: "Post › Delivery", link: `/delivery/${p._id}`, text: `${me.name?.trim() || me.email} chose ${a.keep ? "Keep it" : "No thanks"} for ${label(p)}'s delivery`, businessId: d.businessId });
    return null;
  },
});

/** Share a link: everything, or one video folder or album; downloads on or off; one token per link. */
export const makeLink = mutation({
  args: { deliveryId: v.id("deliveries"), itemId: v.optional(v.id("deliveryItems")), downloads: v.boolean() },
  handler: async (ctx, a) => {
    const { me, d } = await clientDelivery(ctx, a.deliveryId);
    if (a.itemId) { const it = await ctx.db.get(a.itemId); if (!it || it.deliveryId !== d._id || !(await onPage(ctx, d, it._id))) throw new ConvexError("That folder isn't in this delivery."); }
    const mine = (await ctx.db.query("deliveryLinks").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect()).filter((l) => l.by === me.email.toLowerCase() && l.on);
    if (mine.length >= 30) throw new ConvexError("Turn an old link off first.");
    const token = randomToken(24);
    await ctx.db.insert("deliveryLinks", { deliveryId: d._id, ...(a.itemId ? { itemId: a.itemId } : {}), token, downloads: a.downloads, on: true, by: me.email.toLowerCase(), createdAt: Date.now() });
    return { token };
  },
});
export const setLink = mutation({
  args: { linkId: v.id("deliveryLinks"), on: v.optional(v.boolean()), downloads: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    const me = await requireSignedIn(ctx);
    const l = await ctx.db.get(a.linkId);
    if (!l || l.by !== me.email.toLowerCase()) throw new ConvexError("That link isn't yours.");
    // Delivery review H1: only while they can still open the project (a link turned off by a move stays off).
    if (a.on) await clientDelivery(ctx, l.deliveryId);
    await ctx.db.patch(l._id, { ...(a.on !== undefined ? { on: a.on } : {}), ...(a.downloads !== undefined ? { downloads: a.downloads } : {}) });
    return null;
  },
});

/** Is this folder on the page: published, with every folder above it published too (review M5)? */
async function onPage(ctx: Ctx, d: Doc<"deliveries">, itemId: Id<"deliveryItems">) {
  return inside(await ctx.db.query("deliveryItems").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect(), null, (i) => i.published).some((i) => i._id === itemId);
}
/** May this login run this business's deliveries: its owner, or one of its team with Projects who sees every project? */
export async function runsDeliveries(ctx: Ctx, email: string, businessId: Id<"businesses"> | undefined) {
  return !!businessId && (await placesOf(ctx, email)).some((m) => m.businessId === businessId
    && (m.role === "owner" || (m.role === "team" && !!m.teamRole && !assignedOnly(m.teamRole) && cleanPerms(m.teamRole, m.perms).projects)));
}
/** The person looking is one of those, on a session that still answers (review M1): they need no password for the
 *  business's own link, and comment as the business. Anyone else on the team is a visitor to the link like the rest. */
export async function runsIt(ctx: Ctx, d: { businessId?: Id<"businesses"> }) {
  const who = await staffHere(ctx);
  const uid = who ? await getAuthUserId(ctx) : null;
  const role = uid ? (await ctx.db.get(uid))?.role : null;
  if (role === "guest" || role === "admin") return false; // those logins are nobody's team (lib/access.ts viewerOf)
  return !!who && !(await sessionBlocked(ctx)) && await runsDeliveries(ctx, who.email, d.businessId);
}

/** A shared link by its secret: null when there's nothing behind it (off, ended, its folder gone). `locked`: it's there
 *  but won't open: past its day, or its password hasn't been given (`proof`, from deliveryLinks.unlock). Everything that
 *  hands something out goes through here, so a locked link gives nothing at all. */
export async function linkByToken(ctx: Ctx, token: string, proof?: string): Promise<{ link: Doc<"deliveryLinks">; d: Doc<"deliveries">; locked: "passcode" | "expired" | null } | null> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const link = await visit(ctx, (db) => db.query("deliveryLinks").withIndex("by_token", (q) => q.eq("token", token)).first());
  if (!link?.on) return null;
  const d = await ctx.db.get(link.deliveryId);
  if (!d || !live(d)) return null;
  // Review H1: a client's link works only while its maker can still open the project.
  if (link.by !== "business" && !(await myProjects(ctx as QueryCtx, link.by)).has(d.projectId)) return null;
  if (link.itemId && !(await onPage(ctx, d, link.itemId))) return null;
  if (link.expiresAt && link.expiresAt <= Date.now()) return { link, d, locked: "expired" };
  if (!link.passcodeHash) return { link, d, locked: null };
  const right = await passProof(token, link.passcodeHash);
  return { link, d, locked: proof === right || (await runsIt(ctx, d)) ? null : "passcode" };
}

/** The shared-link page (no account). Locked: only that it is (no name, count or picture). */
export const shared = query({
  args: { token: v.string(), proof: v.optional(v.string()) },
  handler: async (ctx, { token, proof }) => {
    const l = await linkByToken(ctx, token, proof);
    if (!l) return null;
    // (the empty fields are for a page still open from before Dec 22, which draws them)
    if (l.locked) return { state: l.locked, by: null, business: null, keptUntil: null, downloads: false, items: [] as Shown[] };
    focusBusiness(ctx, l.d.businessId);
    const p = await ctx.db.get(l.d.projectId);
    if (!p) return null;
    const c = p.clientId ? await ctx.db.get(p.clientId) : null;
    const biz = l.d.businessId ? await ctx.db.get(l.d.businessId) : null;
    const items = await shownTo(ctx, l.d, p, l.link.itemId ?? null, l.link);
    const root = l.link.itemId ? await ctx.db.get(l.link.itemId) : null;
    return {
      state: "open" as const, by: l.link.by === "business" ? null : c ? shownName(c.name) : null, business: biz?.name ?? null, keptUntil: l.d.keptUntil ?? null, downloads: l.link.downloads, items,
      root: root?._id ?? null, page: await pageOf(ctx, l.d, p, items.flatMap((i) => i.assets), root ? { title: root.title, coverId: root.coverId ?? null } : null),
      comments: l.link.comments === true, details: l.link.by === "business" && l.link.details === true, watermark: l.link.watermark ?? null,
    };
  },
});

/** Clears up after files, a link or a delivery taken away (lib/deliveryDrop.ts). */
export const sweep = internalMutation({
  args: { files: v.optional(v.array(v.object({ id: v.id("deliveryAssets"), parts: v.array(v.id("_storage")) }))), linkId: v.optional(v.id("deliveryLinks")), deliveryId: v.optional(v.id("deliveries")) },
  handler: async (ctx, a) => { await sweepUp(ctx, businessInScope(ctx) ?? undefined, a); return null; },
});

// ---------- the daily job: reminders 30 and 7 days before; ended deliveries leave Delivery ----------

export const runDue = internalAction({
  args: {},
  handler: async (ctx): Promise<number> => (await eachBusiness(ctx, "delivery.runDue", ctx.asBusiness, (asBusiness) => ctx.runMutation(internal.delivery.runOne, { asBusiness }))).reduce((a, b) => a + b, 0),
});
/** One business's day. */
export const runOne = internalMutation({
  args: {},
  handler: async (ctx): Promise<number> => {
    const today = todayCentral();
    let n = 0;
    let peopleOf: Awaited<ReturnType<typeof portalPeopleOf>> | null = null; // MT2: this runs for one business, so its shares are read once
    for (const d of await ctx.db.query("deliveries").collect()) {
      if (d.state !== "published" || !d.keptUntil) continue;
      const p = await ctx.db.get(d.projectId);
      if (!p) continue;
      const showing = await hasPublished(ctx, d);
      const left = daysBetween(today, d.keptUntil);
      if (left < 0) {
        // Review M4: a client who chose Keep it isn't cut off while the owner hasn't answered; the owner is told instead.
        if (d.renewal?.status === "kept") { if (d.businessId && !(d.reminded ?? []).includes(0)) { await ctx.scheduler.runAfter(0, internal.bell.post, { businessId: d.businessId, kind: "payments", title: `${label(p)}'s Delivery reached its day; the client chose Keep it: ${d.renewalInvoiceId ? "send the drafted invoice" : "send the invoice"} or let it end`, key: `delivery-ended-kept:${d._id}:${d.keptUntil}`, link: `/delivery/${p._id}?renew=1`, projectId: p._id }); await ctx.db.patch(d._id, { reminded: [...(d.reminded ?? []), 0] }); } continue; }
        await ctx.db.patch(d._id, { state: "ended", endedAt: Date.now() }); n++; continue; // files leave Delivery; nothing is deleted
      }
      const s = await settingsOf(ctx, d.businessId);
      if (!s.reminders) continue; // review M5: the owner's switch
      if (!showing) continue; // third review T-L2: nothing left in it (its cuts went with a video to another client)
      // Review M1: the nearest threshold (7 before 30); the ones above it count as sent too.
      const due = [7, 30].find((x) => left <= x);
      if (!due || (d.reminded ?? []).includes(due) || d.renewal?.status === "free" || d.renewal?.status === "renewed" || d.renewal?.status === "kept") continue;
      const offering = offerShown(d, s, today);
      const biz = await businessOf(ctx, p);
      if (biz) for (const person of await (peopleOf ??= await portalPeopleOf(ctx, biz))(p))
        await postToInbox(ctx, { businessId: biz, clientId: p.clientId, email: person.email, kind: "final_files", title: due === 7 ? "Your Delivery files leave in 7 days" : "Your Delivery files: 30 days left", text: `${label(p)} · kept until ${longDay(d.keptUntil)}. Download anything you want to keep${offering && d.renewal?.status !== "declined" ? ", or keep it all for another year" : ""}.`, link: `/delivery?project=${p._id}`, linkLabel: "Open Delivery", source: { module: "projects", id: d._id }, key: `delivery:${d._id}:remind:${due}:${d.keptUntil}` });
      await ctx.db.patch(d._id, { reminded: [...(d.reminded ?? []), ...[30, 7].filter((x) => x >= due)] });
      n++;
    }
    return n;
  },
});
export type { Doc };
