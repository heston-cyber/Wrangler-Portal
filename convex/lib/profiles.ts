// Dec 17 (Heston): a client's or vendor's picture (their logo or a photo, shown in place of their initials everywhere
// the owner sees them) and their About (lines of text, headings and checklists, like a project's notes).
// A client's picture is the logo in their brand kit (one logo, used by pitch decks too); a vendor's is pictureFileId.
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { ConvexError } from "convex/values";

export type NoteBlock = { id: string; type: "text" | "h" | "check"; text: string; done?: boolean };
export const MAX_BLOCKS = 300;
export const PICTURE_TYPES = /^image\/(png|svg\+xml|jpeg|webp)$/;
export const MAX_PICTURE_BYTES = 5 * 1024 * 1024;

/** Cleans a page of notes for saving; an empty page is no notes (undefined). */
export function cleanBlocks(blocks: NoteBlock[]): NoteBlock[] | undefined {
  if (blocks.length > MAX_BLOCKS) throw new ConvexError(`Up to ${MAX_BLOCKS} lines of notes.`);
  const out = blocks.map((b) => ({ id: b.id.slice(0, 40) || Math.random().toString(36).slice(2, 10), type: b.type, text: b.text.slice(0, 2000), ...(b.type === "check" ? { done: !!b.done } : {}) }));
  return out.every((b) => !b.text.trim()) ? undefined : out;
}

export async function clientPicture(ctx: Pick<QueryCtx, "storage">, c: Doc<"clients"> | null | undefined): Promise<string | null> {
  const id = (c?.brandKit as { logoFileId?: Parameters<QueryCtx["storage"]["getUrl"]>[0] } | undefined)?.logoFileId;
  return id ? await ctx.storage.getUrl(id) : null;
}

export async function vendorPicture(ctx: Pick<QueryCtx, "storage">, x: Doc<"vendors"> | null | undefined): Promise<string | null> {
  return x?.pictureFileId ? await ctx.storage.getUrl(x.pictureFileId) : null;
}
