// Marketing (Ideas, Creative kit, Journal, Packets): what the four share. Every function there starts at `marketing(ctx)`:
// the owner, or a team member whose Marketing switch is on (off for every role to start). Clients, vendors and guests
// never pass it; the one thing they can open is a packet's own view-only link (mktPackets.shared).
import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { requireAll, type Me } from "./access";
import { businessInScope } from "./business";
import { label } from "./bookingRows";
import { deleteFile } from "./fileOwners";
import { safeHref, tidyName, whole } from "./noteBody";
import type { Perm } from "./perms";

export type Ctx = QueryCtx | MutationCtx;
export type MktTable = "mktIdeas" | "mktKits" | "mktArticles" | "mktPackets" | "mktBlasts" | "mktFlows" | "mktRuns";
export type MktFile = NonNullable<Doc<"mktIdeas">["files"]>[number];

export const LIST_MAX = 300;
export const FOUND_MAX = 40;
export const MAX_FILES = 40;
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

export async function marketing(ctx: Ctx): Promise<{ me: Me; biz: Id<"businesses"> }> {
  const me = await requireAll(ctx, "marketing");
  const biz = businessInScope(ctx);
  if (!biz) throw new ConvexError("Not allowed.");
  return { me, biz };
}
/** Does this caller also have another switch? (A client's name, a cut or a brand kit shows only to who may open it.) */
export async function has(ctx: Ctx, perm: Perm): Promise<boolean> { try { await requireAll(ctx, perm); return true; } catch { return false; } }

const GONE: Record<MktTable, string> = { mktIdeas: "That idea isn't here any more.", mktKits: "That creative kit isn't here any more.", mktArticles: "That article isn't here any more.", mktPackets: "That packet isn't here any more.", mktBlasts: "That email isn't here any more.", mktFlows: "That flow isn't here any more.", mktRuns: "That one isn't here any more." };
/** One record of this business, or null (gone and another business's answer the same: the guard hides it). */
export async function find<T extends MktTable>(ctx: Ctx, table: T, raw: string): Promise<Doc<T> | null> {
  const id = ctx.db.normalizeId(table, raw);
  return id ? ((await ctx.db.get(id)) as Doc<T> | null) : null;
}
export async function must<T extends MktTable>(ctx: Ctx, table: T, raw: string): Promise<Doc<T>> {
  const d = await find(ctx, table, raw);
  if (!d) throw new ConvexError(GONE[table]);
  return d;
}

// ---------- the client or project it's for ----------

export type HomeIn = { type: "client" | "project"; id: string } | null;
type Homed = { clientId?: Id<"clients">; projectId?: Id<"projects"> };
/** Both fields, so setting one clears the other. Naming a client or project needs that page's own switch. */
export async function homeFor(ctx: MutationCtx, h: HomeIn, was: Homed = {}): Promise<{ clientId: Id<"clients"> | undefined; projectId: Id<"projects"> | undefined }> {
  if (was.clientId) await requireAll(ctx, "clients"); // taking one off needs the same switch as putting one on
  if (was.projectId) await requireAll(ctx, "projects");
  if (!h) return { clientId: undefined, projectId: undefined };
  if (h.type === "client") {
    await requireAll(ctx, "clients");
    const id = ctx.db.normalizeId("clients", h.id);
    if (!id || !(await ctx.db.get(id))) throw new ConvexError("That client isn't here any more.");
    return { clientId: id, projectId: undefined };
  }
  await requireAll(ctx, "projects");
  const id = ctx.db.normalizeId("projects", h.id);
  if (!id || !(await ctx.db.get(id))) throw new ConvexError("That project isn't here any more.");
  return { clientId: undefined, projectId: id };
}
export type HomeOut = { type: "client" | "project"; id: string; name: string } | null;
/** Answers each record's home by name, reading each client and project once, and only for someone who may open those. */
export async function homesOf(ctx: Ctx): Promise<(d: Homed) => Promise<HomeOut>> {
  const can = { clients: await has(ctx, "clients"), projects: await has(ctx, "projects") };
  const seen = new Map<string, HomeOut>();
  return async (d) => {
    const id = d.projectId ?? d.clientId;
    if (!id || !(d.projectId ? can.projects : can.clients)) return null;
    if (!seen.has(id)) {
      if (d.projectId) { const p = await ctx.db.get(d.projectId); seen.set(id, p && { type: "project", id: p._id, name: label(p) }); }
      else { const c = await ctx.db.get(d.clientId!); seen.set(id, c && { type: "client", id: c._id, name: c.name }); }
    }
    return seen.get(id) ?? null;
  };
}

// ---------- files ----------

export const isPicture = (type: string) => /^image\/(png|jpeg|gif|webp|avif)$/.test(type);
export async function filesOut(ctx: Ctx, files: MktFile[] | undefined) {
  const out = [];
  for (const f of files ?? []) if (!f.goneAt) out.push({ id: f.id, name: f.name, size: f.size, type: f.type, picture: isPicture(f.type), inline: !!f.inline, url: await ctx.storage.getUrl(f.storageId) });
  return out;
}
/** Addresses of the first few pictures, for a card. */
export async function picturesOf(ctx: Ctx, files: MktFile[] | undefined, n: number): Promise<string[]> {
  const out: string[] = [];
  for (const f of files ?? []) {
    if (out.length === n) break;
    if (!isPicture(f.type) || f.goneAt) continue;
    const u = await ctx.storage.getUrl(f.storageId);
    if (u) out.push(u);
  }
  return out;
}
const DAY = 86_400_000;
/** The files after the words were saved. A picture taken out of them keeps its file for a day (undo brings it back),
 *  then it's deleted (mktFiles.dropGone). `used`: the pictures the words show now. */
export async function keepPictures(ctx: MutationCtx, on: { table: "mktArticles" | "mktBlasts"; id: string }, had: MktFile[] | undefined, used: Set<string>, biz: Id<"businesses">): Promise<MktFile[] | undefined> {
  const now = Date.now(), files: MktFile[] = [];
  for (const f of had ?? []) {
    if (!f.inline || used.has(f.id)) { const { goneAt, ...rest } = f; void goneAt; files.push(rest); }
    else if (f.goneAt && f.goneAt < now - DAY) await deleteFile(ctx, f.storageId, biz);
    else {
      if (!f.goneAt) await ctx.scheduler.runAfter(DAY + 60_000, internal.mktFiles.dropGone, { on, fileId: f.id });
      files.push({ ...f, goneAt: f.goneAt ?? now });
    }
  }
  return files.length ? files : undefined;
}
export async function dropFiles(ctx: MutationCtx, d: { files?: MktFile[]; businessId?: Id<"businesses"> }) {
  for (const f of d.files ?? []) await deleteFile(ctx, f.storageId, d.businessId ?? null);
}

// ---------- words ----------

/** A web address someone typed or clipped, made whole, or undefined for none. Only http and https are ever kept. */
export function webLink(raw: string | null | undefined): string | undefined {
  const t = (raw ?? "").trim();
  if (!t) return undefined;
  const full = /^https?:\/\//i.test(t) ? t : /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(t) ? "" : `https://${t}`;
  const ok = safeHref(full);
  if (!ok || !/^https?:/i.test(ok) || !new URL(ok).hostname.includes(".")) throw new ConvexError("That isn't a web address.");
  return ok;
}
/** Several lines of words, tidied but with their line breaks kept. */
export const lines = (s: string, n: number) => whole(s.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{4,}/g, "\n\n\n").trim(), n);
export const oneLine = tidyName;
