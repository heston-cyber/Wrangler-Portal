// Transcript bookkeeping (the ElevenLabs call itself is in transcribe.ts, which runs in Node for the memory).
import { tryEnded } from "./limits";
import { internalMutation, internalQuery, mutation, query } from "./lib/functions";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import { recordFile } from "./lib/fileOwners";
import { requireFor, requireMe } from "./lib/access";
import { accessToVersion, shareArg } from "./lib/viewer";
import { findVideo, pickVersion, versionInfo } from "./connector";

export const begin = internalMutation({
  args: { versionId: v.id("versions") },
  handler: async (ctx, { versionId }) => {
    const row = await ctx.db.query("transcripts").withIndex("by_version", (q) => q.eq("versionId", versionId)).first();
    const now = Date.now();
    if (row) {
      await ctx.db.patch(row._id, { status: "running", attempts: row.attempts + 1, updatedAt: now, error: undefined });
      return row.attempts + 1;
    }
    await ctx.db.insert("transcripts", { versionId, status: "running", attempts: 1, updatedAt: now });
    return 1;
  },
});

export const markPending = internalMutation({
  args: { versionId: v.id("versions"), note: v.optional(v.string()) },
  handler: async (ctx, { versionId, note }) => {
    const row = await ctx.db.query("transcripts").withIndex("by_version", (q) => q.eq("versionId", versionId)).first();
    if (row) await ctx.db.patch(row._id, { status: "pending", error: note, updatedAt: Date.now() });
    else await ctx.db.insert("transcripts", { versionId, status: "pending", error: note, attempts: 0, updatedAt: Date.now() });
  },
});

export const finish = internalMutation({
  args: { versionId: v.id("versions"), storageId: v.id("_storage"), language: v.optional(v.string()), wordCount: v.number(), segmentCount: v.number(), model: v.string() },
  handler: async (ctx, a) => {
    const row = await ctx.db.query("transcripts").withIndex("by_version", (q) => q.eq("versionId", a.versionId)).first();
    await recordFile(ctx as never, a.storageId, (await ctx.db.get(a.versionId))?.businessId ?? null, "transcript"); // 5e review (Nov 6)
    const patch = { status: "done" as const, storageId: a.storageId, language: a.language, wordCount: a.wordCount, segmentCount: a.segmentCount, model: a.model, error: undefined, updatedAt: Date.now() };
    if (row) {
      if (row.storageId && row.storageId !== a.storageId) await ctx.storage.delete(row.storageId);
      await ctx.db.patch(row._id, patch);
      await tryEnded(ctx, row, true); // MT4-D5
    } else await ctx.db.insert("transcripts", { versionId: a.versionId, attempts: 1, ...patch });
  },
});

export const fail = internalMutation({
  args: { versionId: v.id("versions"), error: v.string() },
  handler: async (ctx, { versionId, error }) => {
    const row = await ctx.db.query("transcripts").withIndex("by_version", (q) => q.eq("versionId", versionId)).first();
    if (row) await ctx.db.patch(row._id, { status: "failed", error: error.slice(0, 300), updatedAt: Date.now() });
    else await ctx.db.insert("transcripts", { versionId, status: "failed", error: error.slice(0, 300), attempts: 1, updatedAt: Date.now() });
  },
});

// Dec 16 (site watch: transcribe.run ran out of memory): a job that is killed (out of memory or out of time) never reaches
// its own error handling, so its row said "running" for ever and nothing tried again. A Node action stops at 10 minutes, so
// a row still "running" 20 minutes after it started has surely died. It is tried again (three tries in all, counting the one
// that died), then marked failed so the page, the connector and Site watch say so. Runs every 15 minutes (crons.ts).
export const STUCK_AFTER_MS = 20 * 60_000;
export const sweepStuck = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ retried: number; failed: number }> => {
    const now = Date.now();
    let retried = 0, failed = 0;
    for (const row of await ctx.db.query("transcripts").withIndex("by_status", (q) => q.eq("status", "running").lte("updatedAt", now - STUCK_AFTER_MS)).take(100)) {
      await tryEnded(ctx, row, false); // MT4-D5: the try that died gives its time back; the next one counts it again
      if (row.attempts < 3) {
        await ctx.db.patch(row._id, { status: "pending", error: "Trying again: the last try stopped before it finished.", updatedAt: now });
        // MT1: the run acts for the row's own business (this sweep runs for none).
        await ctx.scheduler.runAfter(0, internal.transcribe.run, { versionId: row.versionId, attempt: 0, ...(row.businessId ? { asBusiness: row.businessId } : {}) });
        retried++;
      } else {
        await ctx.db.patch(row._id, { status: "failed", error: "Transcribing stopped before it finished (three tries).", updatedAt: now });
        failed++;
      }
    }
    return { retried, failed };
  },
});

// Transcribe every ready version that doesn't have a transcript yet (run once from CI after setup). Returns a count.
export const backfill = internalMutation({
  args: {},
  handler: async (ctx) => {
    let n = 0;
    for (const ver of await ctx.db.query("versions").collect()) {
      if (ver.status !== "ready") continue;
      const t = await ctx.db.query("transcripts").withIndex("by_version", (q) => q.eq("versionId", ver._id)).first();
      if (t && t.status !== "failed") continue;
      await ctx.scheduler.runAfter(n * 20_000, internal.transcribe.run, { versionId: ver._id, attempt: 0, ...(ver.businessId ? { asBusiness: ver.businessId } : {}) });
      n++;
    }
    return { scheduled: n };
  },
});

// For the CI check: how transcripts are doing. Counts and statuses only (the logs are public).
export const summary = internalQuery({
  args: {},
  handler: async (ctx) => (await ctx.db.query("transcripts").collect()).map((t) => ({
    status: t.status, words: t.wordCount ?? null, lines: t.segmentCount ?? null, language: t.language ?? null, model: t.model ?? null, attempts: t.attempts,
    error: t.error ? t.error.replace(/[A-Za-z0-9_-]{24,}/g, "…") : null,
  })),
});

// Heston's "Transcribe again" button.
export const retry = mutation({
  args: { versionId: v.id("versions") },
  handler: async (ctx, { versionId }) => {
    await requireFor(ctx, "review", versionId);
    const row = await ctx.db.query("transcripts").withIndex("by_version", (q) => q.eq("versionId", versionId)).first();
    if (row) await ctx.db.patch(row._id, { status: "pending", error: undefined, updatedAt: Date.now() });
    else await ctx.db.insert("transcripts", { versionId, status: "pending", attempts: 0, updatedAt: Date.now() });
    await ctx.scheduler.runAfter(0, internal.transcribe.run, { versionId, attempt: 0 });
  },
});

// The review page's Transcript tab: status, plus a URL for the transcript file when it's ready.
export const forVersion = query({
  args: { versionId: v.id("versions"), share: shareArg },
  handler: async (ctx, { versionId, share }) => {
    const { access } = await accessToVersion(ctx, versionId, share);
    if (access.can === "view") return null; // a view-only link is just the video (Heston, Oct 23)
    const row = await ctx.db.query("transcripts").withIndex("by_version", (q) => q.eq("versionId", versionId)).first();
    if (!row) return null;
    return {
      status: row.status, language: row.language ?? null, wordCount: row.wordCount ?? null, error: row.error ?? null, updatedAt: row.updatedAt,
      url: row.status === "done" && row.storageId ? await ctx.storage.getUrl(row.storageId) : null,
    };
  },
});

// For the connector's get_transcript tool.
export const forTool = internalQuery({
  args: { videoId: v.optional(v.string()), video: v.optional(v.string()), version: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const found = await findVideo(ctx, a.videoId, a.video);
    if ("error" in found) return found;
    const pv = await pickVersion(ctx, found.video._id, a.version);
    if ("error" in pv) return { error: pv.error };
    const row = await ctx.db.query("transcripts").withIndex("by_version", (q) => q.eq("versionId", pv.ver._id)).first();
    return {
      video: { video_id: found.video._id as string, title: found.video.title, project: found.project?.name ?? null },
      version: versionInfo(pv.ver),
      startTimecode: pv.ver.startTimecode,
      fps: { num: pv.ver.fpsNum ?? 24000, den: pv.ver.fpsDen ?? 1001 },
      transcript: row ? { status: row.status, storageId: row.storageId ?? null, error: row.error ?? null, language: row.language ?? null } : null,
    };
  },
});
