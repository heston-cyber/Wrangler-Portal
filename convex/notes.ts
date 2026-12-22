import { internalMutation, internalQuery, mutation, query } from "./lib/functions";
import { claimUpload, deleteFile } from "./lib/fileOwners";
import { businessInScope } from "./lib/business";
import { internal } from "./_generated/api";
import { audit } from "./lib/audit";
import { v, ConvexError } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { requireFor, requireMe } from "./lib/access";
import { accessToVersion, authorOf, limitKey, noteVisible, ownsNote, shareArg, through, type Access } from "./lib/viewer";
import { bump } from "./lib/rate";
import { stillOk } from "./lib/stillOk";
import { signStillUrl } from "./lib/media";
import { ALERT_DELAY_MS } from "./emails";

const kind = v.union(v.literal("frame"), v.literal("range"), v.literal("general"));
const voiceArg = v.object({
  storageId: v.id("_storage"),
  mime: v.string(),
  durationMs: v.number(),
  language: v.optional(v.string()),
  played: v.boolean(),
  words: v.array(v.object({ t: v.string(), f: v.number(), s: v.number(), e: v.number() })),
  pointers: v.array(v.object({ word: v.string(), i: v.number(), f: v.number(), s: v.number(), still: v.optional(v.string()) })),
});
const MAX_TEXT = 5000;
const NOTIFY_DELAY_MS = 90_000; // gather notes for 90 s, then one Slack message

// The notes on a version. The owner sees every note and reply; a client or guest (through a share) sees shared notes
// and their visible replies. Stills come back as signed links when the stills zone needs them.
export const forVersion = query({
  args: { versionId: v.id("versions"), share: shareArg },
  handler: async (ctx, { versionId, share }) => {
    const { access } = await accessToVersion(ctx, versionId, share);
    if (access.can === "view") return []; // a view-only link shows no notes at all (Heston, Oct 23)
    const notes = await ctx.db.query("notes").withIndex("by_version", (q) => q.eq("versionId", versionId)).collect();
    const out = [];
    for (const n of notes) {
      if (!noteVisible(access, n)) continue;
      const replies = (await ctx.db.query("replies").withIndex("by_note", (q) => q.eq("noteId", n._id)).collect()).filter((r) => access.kind === "owner" || !r.hidden);
      const voiceUrl = n.voice ? await ctx.storage.getUrl(n.voice.storageId) : null;
      // Only what the page needs: never another person's guestKey, ids or storage handles (security review, Oct 23).
      out.push({
        _id: n._id, _creationTime: n._creationTime, versionId: n.versionId, videoId: n.videoId, kind: n.kind,
        inFrame: n.inFrame, outFrame: n.outFrame, drawFrame: n.drawFrame, text: n.text, drawing: n.drawing,
        still: await signStillUrl(n.still), stillIn: await signStillUrl(n.stillIn), stillOut: await signStillUrl(n.stillOut),
        voice: n.voice ? { mime: n.voice.mime, durationMs: n.voice.durationMs, language: n.voice.language, played: n.voice.played, words: n.voice.words, pointers: await Promise.all(n.voice.pointers.map(async (p) => ({ ...p, still: await signStillUrl(p.still) }))) } : undefined,
        status: n.status, authorName: n.authorName, authorKind: kindOfNote(n),
        createdAt: n.createdAt, updatedAt: n.updatedAt, doneAt: n.doneAt,
        voiceUrl, replies: replies.sort((a, b) => a.createdAt - b.createdAt).map((r) => ({ _id: r._id, text: r.text, authorName: r.authorName, authorKind: r.authorKind ?? (r.guestKey ? "guest" as const : "owner" as const), createdAt: r.createdAt, hidden: r.hidden ?? false })),
        mine: ownsNote(access, n), // may edit or delete (the owner: always; others: their own open notes)
        visibility: (n.visibility ?? "private") as "private" | "shared",
      });
    }
    // General notes first, then by frame.
    return out.sort((a, b) => (a.inFrame ?? -1) - (b.inFrame ?? -1) || a.createdAt - b.createdAt);
  },
});

// Who wrote a note: stored since the security review (Oct 23); older rows are read from what they carry.
const kindOfNote = (n: Pick<Doc<"notes">, "authorKind" | "shareId" | "authorId" | "guestKey">): "owner" | "client" | "guest" =>
  n.authorKind ?? (n.shareId || n.guestKey ? (n.authorId ? "client" : "guest") : "owner");

function checkFrames(k: string, inFrame?: number, outFrame?: number) {
  const ok = (f?: number) => f !== undefined && Number.isInteger(f) && f >= 0 && f < 10_000_000;
  if (k === "frame" && !ok(inFrame)) throw new ConvexError("A frame note needs a frame.");
  if (k === "range") {
    if (!ok(inFrame) || !ok(outFrame)) throw new ConvexError("A range note needs a start and an end.");
    if ((outFrame as number) < (inFrame as number)) throw new ConvexError("The range ends before it starts.");
  }
}

export const create = mutation({
  args: {
    versionId: v.id("versions"),
    kind,
    inFrame: v.optional(v.number()),
    outFrame: v.optional(v.number()),
    drawFrame: v.optional(v.number()),
    text: v.string(),
    drawing: v.optional(v.any()),
    still: v.optional(v.string()),
    stillIn: v.optional(v.string()),
    stillOut: v.optional(v.string()),
    voice: v.optional(voiceArg),
    shared: v.optional(v.boolean()), // the owner's "Shared" switch on the note box; notes through a share are always shared
    share: shareArg,
  },
  handler: async (ctx, a) => {
    const { access, version: ver } = await accessToVersion(ctx, a.versionId, a.share, "comment");
    if (access.kind !== "owner") await bump(ctx, "notes", limitKey(access));
    checkFrames(a.kind, a.inFrame, a.outFrame);
    const text = a.text.trim().slice(0, MAX_TEXT);
    if (!text && !a.drawing && !a.voice) throw new ConvexError("Write a note or draw something first.");
    if (a.voice) {
      if (a.voice.words.length > 20_000 || a.voice.pointers.length > 20) throw new ConvexError("That voice note is too long.");
      if (!(await ctx.db.system.get(a.voice.storageId)) || !(await voiceRow(ctx, a.voice.storageId))) throw new ConvexError("The recording didn't upload. Try again.");
    }
    if (a.drawing && JSON.stringify(a.drawing).length > 200_000) throw new ConvexError("That drawing is too big.");
    if (access.kind !== "owner") for (const u of [a.still, a.stillIn, a.stillOut, ...(a.voice?.pointers.map((p) => p.still) ?? [])]) if (u && !stillOk(u)) throw new ConvexError("That still isn't one of ours.");
    const now = Date.now();
    const id = await ctx.db.insert("notes", {
      versionId: a.versionId,
      videoId: ver.videoId,
      kind: a.kind,
      inFrame: a.kind === "general" ? undefined : a.inFrame,
      outFrame: a.kind === "range" ? a.outFrame : undefined,
      drawFrame: a.drawFrame,
      text,
      drawing: a.drawing,
      still: a.still,
      stillIn: a.stillIn,
      stillOut: a.stillOut,
      voice: a.voice,
      status: "open",
      authorName: authorOf(access),
      authorKind: access.kind,
      authorId: access.kind === "guest" ? undefined : access.userId,
      guestKey: access.kind === "guest" ? access.guestKey ?? undefined : undefined,
      shareId: access.share?._id,
      visibility: access.kind === "owner" ? (a.shared ? "shared" : "private") : "shared",
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(ver.videoId, { updatedAt: now });
    if (access.share) {
      // whoKey (Dec 17): who left it, for telling people apart (and for Delete my account); never shown.
      await ctx.db.insert("shareActivity", { shareId: access.share._id, kind: "note", who: access.kind === "client" ? `${access.name} · ${access.email}` : authorOf(access), whoKey: access.kind === "client" ? `u:${access.userId}` : `g:${(access.guestKey ?? "").slice(0, 80)}`, videoId: ver.videoId, noteId: id, at: now });
      // C4: Heston's email, 10 minutes after the last note of the sitting (client and guest notes don't go to Slack).
      await ctx.scheduler.runAfter(ALERT_DELAY_MS, internal.emails.ownerAlert, { videoId: ver.videoId });
    } else {
      await ctx.scheduler.runAfter(NOTIFY_DELAY_MS, internal.slack.newNotes, { versionId: a.versionId });
    }
    return id;
  },
});

// A still URL a note may carry: only our stills zone or Convex storage, never an arbitrary address.

async function noteFor(ctx: Parameters<typeof accessToVersion>[0], noteId: Id<"notes">, share: Parameters<typeof accessToVersion>[2], need: "view" | "comment"): Promise<{ note: Doc<"notes">; access: Access }> {
  await through(ctx, share);
  const note = await ctx.db.get(noteId);
  if (!note) throw new ConvexError("That note no longer exists.");
  const { access } = await accessToVersion(ctx, note.versionId, share, need);
  if (!noteVisible(access, note)) throw new ConvexError("Not allowed.");
  return { note, access };
}

export const editText = mutation({
  args: { noteId: v.id("notes"), text: v.string(), share: shareArg },
  handler: async (ctx, { noteId, text, share }) => {
    const { note, access } = await noteFor(ctx, noteId, share, "comment");
    if (!ownsNote(access, note)) throw new ConvexError(note.status === "done" ? "That note is marked done; it can't be changed now." : "You can only change your own notes.");
    await ctx.db.patch(noteId, { text: text.trim().slice(0, MAX_TEXT), updatedAt: Date.now() });
  },
});

// Owner only: done / open.
/** Dec 9 (Heston): move a note on the timeline: a frame note's frame, or a range note's start and end (a note saved
 *  on the wrong frame used to be stuck there). Whoever may change the note's words may move it. The note keeps its
 *  kind; its stills were of the old frames, so they're dropped (the page shows the note without them). A note with a
 *  drawing or a voice note is pinned to the frames it was made on and can't be moved. */
export const editRange = mutation({
  args: { noteId: v.id("notes"), inFrame: v.number(), outFrame: v.optional(v.number()), share: shareArg },
  handler: async (ctx, { noteId, inFrame, outFrame, share }) => {
    const { note, access } = await noteFor(ctx, noteId, share, "comment");
    if (!ownsNote(access, note)) throw new ConvexError(note.status === "done" ? "That note is marked done; it can't be changed now." : "You can only change your own notes.");
    if (note.kind === "general") throw new ConvexError("This note is about the whole video, so it has no place on the timeline to move.");
    if (note.drawing || note.voice) throw new ConvexError(`This note has a ${note.drawing ? "drawing" : "voice note"} made on its own frames, so it can't be moved. Add a new note where you want it.`);
    checkFrames(note.kind, inFrame, note.kind === "range" ? outFrame : undefined);
    const ver = await ctx.db.get(note.versionId);
    const last = ver?.frameCount ? ver.frameCount - 1 : null;
    const end = note.kind === "range" ? (outFrame as number) : inFrame;
    if (last !== null && end > last) throw new ConvexError("That's past the end of this version.");
    if (note.inFrame === inFrame && (note.kind !== "range" || note.outFrame === outFrame)) return null;
    await ctx.db.patch(noteId, { inFrame, outFrame: note.kind === "range" ? outFrame : undefined, still: undefined, stillIn: undefined, stillOut: undefined, updatedAt: Date.now() });
    return null;
  },
});

export const setStatus = mutation({
  args: { noteId: v.id("notes"), status: v.union(v.literal("open"), v.literal("done")) },
  handler: async (ctx, { noteId, status }) => {
    await requireFor(ctx, "review", noteId);
    await ctx.db.patch(noteId, { status, doneAt: status === "done" ? Date.now() : undefined, updatedAt: Date.now() });
  },
});

// Owner only (C3): the Shared switch on a note. Shared = everyone on a share covering the video can see it.
export const setVisibility = mutation({
  args: { noteId: v.id("notes"), visibility: v.union(v.literal("private"), v.literal("shared")) },
  handler: async (ctx, { noteId, visibility }) => {
    await requireFor(ctx, "review", noteId);
    if (!(await ctx.db.get(noteId))) throw new ConvexError("That note no longer exists.");
    await ctx.db.patch(noteId, { visibility });
  },
});

// Owner only (C3): show or hide one reply (Claude's replies start hidden).
export const setReplyHidden = mutation({
  args: { replyId: v.id("replies"), hidden: v.boolean() },
  handler: async (ctx, { replyId, hidden }) => {
    await requireFor(ctx, "review", replyId);
    if (!(await ctx.db.get(replyId))) throw new ConvexError("That reply no longer exists.");
    await ctx.db.patch(replyId, { hidden });
    if (!hidden) await ctx.scheduler.runAfter(0, internal.emails.replyToNote, { replyId }); // shown to the client: tell them (once)
  },
});

export const remove = mutation({
  args: { noteId: v.id("notes"), share: shareArg },
  handler: async (ctx, { noteId, share }) => {
    const { note, access } = await noteFor(ctx, noteId, share, "comment");
    if (!ownsNote(access, note)) throw new ConvexError(note.status === "done" ? "That note is marked done; it can't be deleted now." : "You can only delete your own notes.");
    const replies = await ctx.db.query("replies").withIndex("by_note", (q) => q.eq("noteId", noteId)).collect();
    for (const r of replies) await ctx.db.delete(r._id);
    if (note.voice) await deleteFile(ctx as unknown as MutationCtx, note.voice.storageId, note.businessId ?? null); // only a file this business owns
    await ctx.db.delete(noteId);
    // Phase 5e: a note deleted from the back office (the owner or the team) goes in the Activity log.
    if (access.kind === "owner") { const vid = await ctx.db.get(note.videoId); await audit(ctx, { kind: "deleted", text: `deleted a note${note.text ? `: "${note.text.slice(0, 60)}"` : ""}`, where: vid?.title ?? "Review", link: vid ? `/v/${vid._id}` : undefined }); }
  },
});

export const reply = mutation({
  args: { noteId: v.id("notes"), text: v.string(), share: shareArg },
  handler: async (ctx, { noteId, text, share }) => {
    const { access } = await noteFor(ctx, noteId, share, "comment");
    if (access.kind !== "owner") await bump(ctx, "replies", limitKey(access));
    const t = text.trim().slice(0, MAX_TEXT);
    if (!t) throw new ConvexError("Write a reply first.");
    const replyId = await ctx.db.insert("replies", {
      noteId, text: t, authorName: authorOf(access), authorKind: access.kind, authorId: access.kind === "guest" ? undefined : access.userId,
      guestKey: access.kind === "guest" ? access.guestKey ?? undefined : undefined, createdAt: Date.now(),
    });
    // C4: the owner's reply to a client's note goes to them by email (emails.replyData decides who qualifies).
    if (access.kind === "owner") await ctx.scheduler.runAfter(0, internal.emails.replyToNote, { replyId });
    return replyId;
  },
});

// ---- internal, used by slack.ts ----

export const unnotified = internalQuery({
  args: { versionId: v.id("versions") },
  handler: async (ctx, { versionId }) => {
    const notes = await ctx.db.query("notes").withIndex("by_version", (q) => q.eq("versionId", versionId)).collect();
    return notes.filter((n) => !n.notifiedAt).sort((a, b) => (a.inFrame ?? -1) - (b.inFrame ?? -1));
  },
});

export const markNotified = internalMutation({
  args: { noteIds: v.array(v.id("notes")) },
  handler: async (ctx, { noteIds }) => {
    const now = Date.now();
    for (const id of noteIds) if (await ctx.db.get(id)) await ctx.db.patch(id, { notifiedAt: now });
  },
});

// Voice notes: where the browser sends the recording (private Convex storage). Anyone who may comment on the version.
export const voiceUploadUrl = mutation({
  args: { versionId: v.optional(v.id("versions")), share: shareArg },
  handler: async (ctx, { versionId, share }) => {
    if (versionId) { const { access } = await accessToVersion(ctx, versionId, share, "comment"); if (access.kind !== "owner") await bump(ctx, "voice", limitKey(access)); }
    else await requireMe(ctx, "review");
    return await ctx.storage.generateUploadUrl();
  },
});

// Security review (Oct 27): the voice-note functions take a storage id from the page; they only ever touch a
// recording that went through voiceWords (checked there to be audio), so a guest can't read or delete any other
// stored file (Sign PDFs, signatures).
const voiceRow = (ctx: { db: any }, storageId: Id<"_storage">): Promise<Doc<"voiceUploads"> | null> =>
  ctx.db.query("voiceUploads").withIndex("by_storage", (q: any) => q.eq("storageId", storageId)).first();

export const registerVoice = internalMutation({
  args: { storageId: v.id("_storage"), versionId: v.optional(v.id("versions")) },
  handler: async (ctx, { storageId, versionId }) => {
    await claimUpload(ctx as unknown as MutationCtx, storageId, businessInScope(ctx), "voice"); // review fix (Nov 6): only this business's own fresh recording
    if (!(await voiceRow(ctx, storageId))) await ctx.db.insert("voiceUploads", { storageId, versionId, createdAt: Date.now() });
    return null;
  },
});

// A recorded draft you threw away: remove the recording (only if no note uses it).
export const discardVoice = mutation({
  args: { storageId: v.id("_storage"), versionId: v.optional(v.id("versions")), share: shareArg },
  handler: async (ctx, { storageId, versionId, share }) => {
    if (versionId) await accessToVersion(ctx, versionId, share, "comment"); else await requireMe(ctx, "review");
    const row = await voiceRow(ctx, storageId);
    if (!row) return; // only a voice recording, never another stored file
    const used = (await ctx.db.query("notes").collect()).some((n) => n.voice?.storageId === storageId);
    if (!used) { await deleteFile(ctx as unknown as MutationCtx, storageId, row.businessId ?? null); await ctx.db.delete(row._id); }
  },
});
