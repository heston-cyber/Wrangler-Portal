// C-153 (Heston, Dec 23): "select images and move to new folder, add to a shoot, board, project or link to anything
// across the app". What the team's pictures (pictures.ts, pictureLinks.ts) and the crew's (vendorPictures.ts) share: how
// a picture is taken in, shown and deleted, and what a picture or a folder can be linked to.
//
// The rules (tests/pictures.test.ts holds each one):
//   1. Pictures are the team's own: the owner, and team members with Shoots. A client or guest never reads these tables.
//   2. A crew vendor only reaches their own pictures, on a shoot they're booked on (vendorPictures.ts).
//   3. A link shows a picture, or a folder as it is now, on something else. It never moves or shares anything. Making,
//      taking off or seeing one needs that thing's own switch too, checked again on every read.
import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Me } from "./access";
import type { Perm } from "./perms";
import { label } from "./bookingRows";
import { claimUpload, deleteFile } from "./fileOwners";
import { tidyName } from "./noteBody";

export type Ctx = QueryCtx | MutationCtx;
export type Picture = Doc<"pictures">;
export const TOOLS = ["viewfinder", "meter", "sun", "planner", "upload"] as const; // planner: Sun Planner and its shadow map (C-184)
/** The most pictures one call changes (each is a few reads and writes). */
export const STEP = 20;
/** Fewer when they're deleted: each is two files, their owner rows, its links and itself. */
export const STEP_REMOVE = 5;
export const PAGE = 60;
export const MAX_FOLDERS = 200, MAX_IN_FOLDER = 1000, MAX_ON = 300, STRIP = 12;
/** How many things one picture, or one folder, can be linked to. */
export const MAX_LINKS = 50;
const MAX_BYTES = 10 * 1024 * 1024, MAX_THUMB = 500 * 1024;
export const GONE = "That picture isn't here any more.", FOLDER_GONE = "That folder isn't here any more.";

/** What the phone (or this site) sends with a picture it has just uploaded. */
export const saveArgs = {
  storageId: v.id("_storage"), thumbId: v.optional(v.id("_storage")), key: v.string(), tool: v.union(...TOOLS.map((t) => v.literal(t))),
  name: v.string(), facts: v.array(v.string()), at: v.number(), w: v.number(), h: v.number(),
};
type SaveArgs = { storageId: Id<"_storage">; thumbId?: Id<"_storage">; key: string; tool: (typeof TOOLS)[number]; name: string; facts: string[]; at: number; w: number; h: number };
export type Saved = { id: Id<"pictures">; again: boolean } | { error: string };
export const pictureName = (s: string) => tidyName(s, 80) || "Picture";
export const goodKey = (k: string) => /^[A-Za-z0-9_-]{8,60}$/.test(k);

/** A person's own picture by the key their phone gave it: saving it twice makes one. */
export const byKey = (ctx: Ctx, biz: Id<"businesses">, userId: Id<"users">, key: string) =>
  ctx.db.query("pictures").withIndex("by_key", (q) => q.eq("businessId", biz).eq("byId", userId).eq("key", key)).first();

/** Takes in a picture that has just been uploaded. One that's refused is deleted and the reason returned (throwing would
 *  undo the delete). `before` is asked first: a reason it can't go where it's meant to. */
export async function takePicture(ctx: MutationCtx, by: { biz: Id<"businesses">; userId: Id<"users">; name: string; vendorId?: Id<"vendors"> }, a: SaveArgs, folder: Doc<"pictureFolders"> | null, before?: string | null): Promise<Saved> {
  const { biz } = by, ids = [a.storageId, ...(a.thumbId && a.thumbId !== a.storageId ? [a.thumbId] : [])];
  // Only this person's own fresh uploads, and only those may be deleted on a refusal (lib/fileOwners).
  for (const id of ids) if (!(await ctx.db.system.get(id))) return { error: "The picture didn't upload. Try again." };
  const fresh: Array<Id<"_storage">> = [];
  for (const id of ids) if ((await claimUpload(ctx, id, biz, "picture", by.userId)).fresh) fresh.push(id);
  const drop = async () => { for (const id of fresh) await deleteFile(ctx, id, biz); };
  const refuse = async (error: string) => { await drop(); return { error }; };
  if (!goodKey(a.key)) return await refuse("That picture can't be saved.");
  const had = await byKey(ctx, biz, by.userId, a.key);
  if (had) {
    for (const id of fresh) if (id !== had.storageId && id !== had.thumbId) await deleteFile(ctx, id, biz);
    return { id: had._id, again: true };
  }
  if (fresh.length !== ids.length) return await refuse("The picture didn't upload. Try again.");
  if (before) return await refuse(before);
  const [full, small] = await Promise.all(ids.map((id) => ctx.db.system.get(id)));
  if (!/^image\/(jpeg|png|webp)$/.test(full?.contentType ?? "")) return await refuse("Only JPEG, PNG and WebP pictures can be saved.");
  if ((full?.size ?? 0) > MAX_BYTES) return await refuse("That picture is over 10 MB.");
  if (small && (!/^image\/(jpeg|png|webp)$/.test(small.contentType ?? "") || small.size > MAX_THUMB)) return await refuse("The small copy of that picture can't be used.");
  if (folder && folder.count >= MAX_IN_FOLDER) return await refuse(`A folder holds up to ${MAX_IN_FOLDER} pictures.`);
  const now = Date.now(), side = (n: number) => Math.min(20_000, Math.max(1, Math.round(n) || 1));
  const id = await ctx.db.insert("pictures", {
    businessId: biz, ...(folder ? { folderId: folder._id } : {}), ...(by.vendorId ? { vendorId: by.vendorId } : {}), byId: by.userId, by: by.name, key: a.key, tool: a.tool,
    name: pictureName(a.name), facts: a.facts.map((f) => tidyName(f, 200)).filter(Boolean).slice(0, 8), at: a.at > 0 && a.at < now + 86_400_000 ? a.at : now,
    storageId: a.storageId, ...(ids[1] ? { thumbId: ids[1] } : {}), size: full!.size, w: side(a.w), h: side(a.h), createdAt: now,
  });
  if (folder) await ctx.db.patch("pictureFolders", folder._id, { count: folder.count + 1 });
  return { id, again: false };
}

/** A picture as a page or the phone shows it. */
export async function shown(ctx: Ctx, p: Picture, userId: Id<"users">) {
  const url = await ctx.storage.getUrl(p.storageId);
  return { _id: p._id, name: p.name, tool: p.tool, facts: p.facts, at: p.at, w: p.w, h: p.h, url, thumb: p.thumbId ? await ctx.storage.getUrl(p.thumbId) : url, folderId: p.folderId ?? null, by: p.by, mine: p.byId === userId };
}
export const showAll = async (ctx: Ctx, all: Picture[], userId: Id<"users">) => { const out = []; for (const p of all) out.push(await shown(ctx, p, userId)); return out; };

export async function folderOf(ctx: Ctx, folderId: string): Promise<Doc<"pictureFolders"> | null> {
  const id = ctx.db.normalizeId("pictureFolders", folderId);
  return id ? await ctx.db.get("pictureFolders", id) : null;
}
export async function pictureOf(ctx: Ctx, pictureId: string): Promise<Picture | null> {
  const id = ctx.db.normalizeId("pictures", pictureId);
  return id ? await ctx.db.get("pictures", id) : null;
}
/** A folder's count after pictures came in or went. */
export async function recount(ctx: MutationCtx, by: Map<Id<"pictureFolders">, number>) {
  for (const [id, n] of by) { const f = n ? await ctx.db.get("pictureFolders", id) : null; if (f) await ctx.db.patch("pictureFolders", id, { count: Math.max(0, f.count + n) }); }
}
/** The picture, its files and its links. The caller has checked whose it is. */
export async function clearPicture(ctx: MutationCtx, p: Picture) {
  for (const l of await ctx.db.query("pictureLinks").withIndex("by_picture", (q) => q.eq("pictureId", p._id)).collect()) await ctx.db.delete("pictureLinks", l._id);
  await deleteFile(ctx, p.storageId, p.businessId ?? null);
  if (p.thumbId) await deleteFile(ctx, p.thumbId, p.businessId ?? null);
  await ctx.db.delete("pictures", p._id);
}

// ---------- what a picture or a folder can be linked to ----------

export const TARGET_KINDS = ["project", "shoot", "task", "canvas", "client", "lead", "place", "shotList", "creativeDoc", "todoList", "note", "meeting"] as const;
export type TargetKind = (typeof TARGET_KINDS)[number];
export const kindArg = v.union(...TARGET_KINDS.map((k) => v.literal(k)));
type Target = { id: string; title: string; sub: string | null; path: string };
type Row = Record<string, unknown> & { _id: string };
type Def = {
  label: string; perm: Perm; path: (id: string) => string;
  table: "projects" | "shoots" | "tasks" | "canvases" | "clients" | "deals" | "places" | "shotLists" | "creativeDocs" | "todoLists" | "workNotes" | "meetings";
  /** Rows that are big, or whose name needs another read: fewer are looked through. */
  heavy?: boolean;
  /** Someone else's private one answers like one that isn't there. */
  private?: boolean;
};
export const TARGETS: Record<TargetKind, Def> = {
  project: { label: "Projects", perm: "projects", table: "projects", path: (id) => `/projects/${id}?tab=pictures` },
  shoot: { label: "Shoots", perm: "shoots", table: "shoots", path: (id) => `/production/shoots/${id}?tab=pictures` },
  task: { label: "Board items and tasks", perm: "projects", table: "tasks", path: (id) => `/work/all?task=${id}` },
  canvas: { label: "Canvases and mood boards", perm: "projects", table: "canvases", heavy: true, path: (id) => `/creative/canvas/${id}` },
  client: { label: "Clients", perm: "clients", table: "clients", path: (id) => `/clients/${id}?tab=pictures` },
  lead: { label: "Leads", perm: "clients", table: "deals", path: (id) => `/clients/deals/${id}` },
  place: { label: "Locations", perm: "shoots", table: "places", path: (id) => `/creative/locations/${id}` },
  shotList: { label: "Shot lists", perm: "shoots", table: "shotLists", heavy: true, path: (id) => `/production/shot-lists/${id}` },
  creativeDoc: { label: "Creative docs", perm: "projects", table: "creativeDocs", heavy: true, path: (id) => `/creative/docs/${id}` },
  todoList: { label: "To-do lists", perm: "projects", table: "todoLists", heavy: true, path: (id) => `/work/lists?list=${id}` },
  note: { label: "Notes", perm: "notes", table: "workNotes", private: true, path: (id) => `/work/notes?note=${id}` },
  meeting: { label: "Meetings", perm: "meetings", table: "meetings", private: true, path: (id) => `/work/meetings?meeting=${id}` },
};
/** `me` has passed requireAll(ctx, "shoots"), so an Editor never gets here. */
export const canKind = (me: Me, k: TargetKind) => !me.team || (me.team.perms[TARGETS[k].perm] === true && (k !== "lead" || me.team.perms.value === true)); // a lead's own page asks for both
/** May this person be told that something is linked to a thing of this kind, without looking at the thing? */
export const mayCount = (me: Me, k: string) => (TARGET_KINDS as readonly string[]).includes(k) && !TARGETS[k as TargetKind].private && canKind(me, k as TargetKind);

/** "2026-12-29" as "Dec 29, 2026". */
const dayName = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }) : d);

async function describe(ctx: Ctx, me: Me, k: TargetKind, d: Row, memo: Map<string, unknown>): Promise<Target | null> {
  const def = TARGETS[k];
  if (def.private && d.private !== false && d.authorId !== me.userId) return null;
  const once = async <T,>(id: unknown, read: () => Promise<T>): Promise<T | null> => { if (!id) return null; const key = String(id); if (!memo.has(key)) memo.set(key, await read()); return memo.get(key) as T; };
  const shoot = await once(d.shootId, () => ctx.db.get("shoots", d.shootId as Id<"shoots">));
  // A project's name is for whoever has Projects, or the shoot it's on (as those things' own pages have it).
  const named = TARGETS[k].perm === "projects" || TARGETS[k].perm === "shoots" || canKind(me, "project");
  const pid = k === "project" || !named ? null : ((d.projectId ?? shoot?.projectId ?? null) as Id<"projects"> | null);
  const project = await once(pid, () => ctx.db.get("projects", pid!));
  const title =
    k === "project" ? label(d as unknown as Doc<"projects">)
    : k === "shoot" ? `${project ? label(project) : "Shoot"} · ${dayName(String(d.date))}`
    : k === "shotList" ? String(d.title || (shoot ? `Shot list · ${dayName(shoot.date)}` : "Shot list"))
    : k === "creativeDoc" ? (await once(d.buildId, () => ctx.db.get("wsBuilds", d.buildId as Id<"wsBuilds">)))?.title || "Creative doc"
    : String(d.title || d.name || "Untitled");
  const sub = k === "project" ? null : k === "shoot" ? String(d.location ?? "") || null : k === "place" ? String(d.address ?? "") || null : k === "meeting" ? dayName(String(d.date)) : project ? label(project) : k === "canvas" ? (d.kind === "mood" ? "Mood board" : "Canvas") : null;
  return { id: d._id, title: title.slice(0, 200), sub: sub?.slice(0, 200) ?? null, path: def.path(d._id) };
}

/** The thing itself, when it's here and this person may open it; else null. */
export async function target(ctx: Ctx, me: Me, k: TargetKind, itemId: string, memo: Map<string, unknown> = new Map()): Promise<Target | null> {
  if (!canKind(me, k)) return null;
  const table = TARGETS[k].table, id = ctx.db.normalizeId(table, itemId);
  const d = id ? ((await ctx.db.get(table, id)) as Row | null) : null;
  return d ? await describe(ctx, me, k, d, memo) : null;
}

/** Things to link to: the newest of each kind this person may open, or the ones with these words in their name. */
export async function findTargets(ctx: Ctx, me: Me, q: string, only: TargetKind | null) {
  const out: Array<{ kind: TargetKind } & Target> = [], memo = new Map<string, unknown>(), words = q.trim().toLowerCase().slice(0, 80);
  for (const k of TARGET_KINDS) {
    if (!canKind(me, k) || (only && only !== k)) continue;
    const { table, heavy } = TARGETS[k], show = only ? 40 : words ? 6 : 3;
    const rows = (await ctx.db.query(table).order("desc").take(words ? (heavy ? (only ? 40 : 15) : 200) : heavy ? 15 : only ? 80 : 30)) as Row[];
    let n = 0;
    for (const d of rows) {
      if (n >= show) break;
      if (k === "task" && d.status === "done" || k === "shoot" && d.status === "cancelled" || k === "lead" && d.closedAt) continue;
      // A name that's on the row itself is checked before anything else is read for it.
      if (words && !heavy && k !== "shoot" && k !== "project" && !d.projectId && !String(d.title ?? d.name ?? "").toLowerCase().includes(words)) continue;
      const t = await describe(ctx, me, k, d, memo);
      if (!t || (words && !`${t.title} ${t.sub ?? ""}`.toLowerCase().includes(words))) continue;
      out.push({ kind: k, ...t }); n++;
    }
  }
  return out;
}

// ---------- C-184 (Heston, Dec 23): the Gallery "organized in folders and projects and clients" ----------
// A picture belongs to a project or a client through what it (or its folder) is linked to: the thing itself, or a shoot,
// board item, canvas, shot list, creative doc or to-do list of that project. Nothing new is stored, so filing a picture is
// linking it. The rule for who may see a link (canKind) holds here too; private notes and meetings never count.

const FILED: readonly TargetKind[] = ["client", "project", "shoot", "task", "canvas", "shotList", "creativeDoc", "todoList"];
/** The newest links looked through. */
const SCAN = 3000;
export type Group = { clientId: Id<"clients"> } | { projectId: Id<"projects"> };
type Home = { client: Doc<"clients"> | null; project: Doc<"projects"> | null };

async function homeOf(ctx: Ctx, me: Me, l: { kind: string; itemId: string }, memo: Map<string, unknown>): Promise<Home | null> {
  const k = l.kind as TargetKind;
  if (!FILED.includes(k) || !canKind(me, k)) return null;
  const once = async <T,>(key: string, read: () => Promise<T>): Promise<T> => { if (!memo.has(key)) memo.set(key, await read()); return memo.get(key) as T; };
  return await once(`home:${k}:${l.itemId}`, async () => {
    const table = TARGETS[k].table, id = ctx.db.normalizeId(table, l.itemId), d = id ? ((await ctx.db.get(table, id)) as Row | null) : null;
    if (!d) return null;
    if (k === "client") return { client: d as unknown as Doc<"clients">, project: null };
    const shoot = k !== "project" && !d.projectId && d.shootId ? await once(`shoots:${d.shootId}`, () => ctx.db.get("shoots", d.shootId as Id<"shoots">)) : null;
    const pid = (k === "project" ? null : d.projectId ?? shoot?.projectId ?? null) as Id<"projects"> | null;
    const project = k === "project" ? (d as unknown as Doc<"projects">) : pid ? await once(`projects:${pid}`, () => ctx.db.get("projects", pid)) : null;
    if (!project) return null;
    const cid = canKind(me, "client") ? project.clientId ?? null : null; // a client's name is for whoever has Clients
    return { client: cid ? await once(`clients:${cid}`, () => ctx.db.get("clients", cid)) : null, project };
  });
}

/** The clients and projects that have pictures, each with its newest one as the cover. `projects`: the ones with no client. */
export async function groupsOf(ctx: Ctx, me: Me, biz: Id<"businesses">) {
  type P = { _id: Id<"projects">; name: string; cover: string | null };
  type C = { _id: Id<"clients">; name: string; cover: string | null; projects: P[] };
  const memo = new Map<string, unknown>(), clients = new Map<string, C>(), projects = new Map<string, P>(), loose: P[] = [];
  const coverOf = async (l: Doc<"pictureLinks">): Promise<string | null> => {
    const key = `cover:${l._id}`;
    if (!memo.has(key)) {
      const p = l.pictureId ? await ctx.db.get("pictures", l.pictureId) : await ctx.db.query("pictures").withIndex("by_home", (q) => q.eq("businessId", biz).eq("folderId", l.folderId)).order("desc").first();
      memo.set(key, p ? await ctx.storage.getUrl(p.thumbId ?? p.storageId) : null);
    }
    return memo.get(key) as string | null;
  };
  for (const l of await ctx.db.query("pictureLinks").withIndex("by_business", (q) => q.eq("businessId", biz)).order("desc").take(SCAN)) {
    const h = await homeOf(ctx, me, l, memo);
    if (!h) continue;
    let c = h.client ? clients.get(h.client._id) : undefined, p = h.project ? projects.get(h.project._id) : undefined;
    if ((!h.client || c?.cover) && (!h.project || p?.cover)) continue;
    const cover = await coverOf(l);
    if (h.client && !c) clients.set(h.client._id, (c = { _id: h.client._id, name: h.client.name, cover: null, projects: [] }));
    if (h.project && !p) { projects.set(h.project._id, (p = { _id: h.project._id, name: label(h.project), cover: null })); (c ? c.projects : loose).push(p); }
    if (c) c.cover ??= cover;
    if (p) p.cover ??= cover;
  }
  const az = <T extends { name: string }>(all: T[]) => all.sort((x, y) => x.name.localeCompare(y.name));
  return { clients: az([...clients.values()]).map((c) => ({ ...c, projects: az(c.projects) })), projects: az(loose) };
}

/** Where a page of merged pictures ended: when that one was taken, and when it was saved. */
const after = (cursor: string | null) => { const [at, made] = (cursor ?? "").split(":").map(Number); return Number.isFinite(at) && Number.isFinite(made) ? { at: at!, made: made! } : null; };
const isAfter = (p: Picture, c: { at: number; made: number } | null) => !c || p.at < c.at || (p.at === c.at && p._creationTime < c.made);
const newest = (x: Picture, y: Picture) => y.at - x.at || y._creationTime - x._creationTime;
const cursorOf = (p: Picture) => `${p.at}:${p._creationTime}`;

/** One client's or project's pictures, a page at a time: linked ones and whole linked folders, each picture once. */
export async function inGroup(ctx: Ctx, me: Me, biz: Id<"businesses">, g: Group, cursor: string | null): Promise<{ pictures: Picture[]; next: string | null }> {
  const memo = new Map<string, unknown>(), c = after(cursor), ids = new Set<Id<"pictures">>(), folders = new Set<Id<"pictureFolders">>(), found = new Map<string, Picture>();
  for (const l of await ctx.db.query("pictureLinks").withIndex("by_business", (q) => q.eq("businessId", biz)).order("desc").take(SCAN)) {
    const h = await homeOf(ctx, me, l, memo);
    if (!h || ("clientId" in g ? h.client?._id !== g.clientId : h.project?._id !== g.projectId)) continue;
    if (l.pictureId) ids.add(l.pictureId); else if (l.folderId) folders.add(l.folderId);
  }
  for (const id of ids) { const p = await ctx.db.get("pictures", id); if (p && isAfter(p, c)) found.set(p._id, p); }
  for (const f of folders) {
    let n = 0;
    for await (const p of ctx.db.query("pictures").withIndex("by_home", (q) => { const x = q.eq("businessId", biz).eq("folderId", f); return c ? x.lte("at", c.at) : x; }).order("desc")) {
      if (!isAfter(p, c)) continue;
      found.set(p._id, p);
      if (++n > PAGE) break;
    }
  }
  const all = [...found.values()].sort(newest), pictures = all.slice(0, PAGE);
  return { pictures, next: all.length > PAGE ? cursorOf(pictures[PAGE - 1]!) : null };
}

/** The ones that sit loose: in no folder, and on no client or project this person can see. */
export async function looseOnes(ctx: Ctx, me: Me, biz: Id<"businesses">, cursor: string | null): Promise<{ pictures: Picture[]; next: string | null }> {
  const memo = new Map<string, unknown>(), c = after(cursor), pictures: Picture[] = [];
  let read = 0;
  for await (const p of ctx.db.query("pictures").withIndex("by_home", (q) => { const x = q.eq("businessId", biz).eq("folderId", undefined); return c ? x.lte("at", c.at) : x; }).order("desc")) {
    if (!isAfter(p, c)) continue;
    let filed = false;
    for (const l of await ctx.db.query("pictureLinks").withIndex("by_picture", (q) => q.eq("pictureId", p._id)).take(MAX_LINKS)) if (await homeOf(ctx, me, l, memo)) { filed = true; break; }
    if (!filed) pictures.push(p);
    // A page can come back short, with more after it: `next` is where the looking stopped.
    if (++read >= PAGE * 5 || pictures.length >= PAGE) return { pictures, next: cursorOf(p) };
  }
  return { pictures, next: null };
}

export const linkOn = (ctx: Ctx, w: { pictureId: Id<"pictures"> } | { folderId: Id<"pictureFolders"> }, k: TargetKind, itemId: string) => ("pictureId" in w
  ? ctx.db.query("pictureLinks").withIndex("by_picture", (q) => q.eq("pictureId", w.pictureId).eq("kind", k).eq("itemId", itemId)).first()
  : ctx.db.query("pictureLinks").withIndex("by_folder", (q) => q.eq("folderId", w.folderId).eq("kind", k).eq("itemId", itemId)).first());
/** Why one more link can't be made on a thing, or null. */
export async function noRoomOn(ctx: Ctx, k: TargetKind, itemId: string, max = MAX_ON): Promise<string | null> {
  const n = (await ctx.db.query("pictureLinks").withIndex("by_item", (q) => q.eq("kind", k).eq("itemId", itemId)).take(max)).length;
  return n >= max ? `Up to ${MAX_ON} linked pictures and folders here. Link a folder instead.` : null;
}
