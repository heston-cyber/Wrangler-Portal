// The Activity page: new videos, new versions and notes, newest first.
// Notes left in one sitting (same person, same version, no gap over 3 hours) are one entry.
import { v } from "convex/values";
import { query } from "./lib/functions";
import { requireMe } from "./lib/access";
import type { Doc, Id } from "./_generated/dataModel";
import { signedThumbUrl } from "./lib/media";
import { labelOf } from "./lib/shareAccess";
import { docLabel } from "./lib/wsLayout";
import { docClient } from "./home";

const SITTING_GAP_MS = 3 * 3600_000;

type VersionInfo = {
  versionId: Id<"versions">; videoId: Id<"videos">; videoTitle: string; projectName: string | null;
  number: number; bunnyGuid: string; thumbUrl: string | null; status: Doc<"versions">["status"]; frameCount: number | null;
  fpsNum: number; fpsDen: number; startTimecode: string;
};

export const feed = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, { limit }) => {
    await requireMe(ctx);
    const max = Math.min(Math.max(limit ?? 60, 1), 200);
    const versions = await ctx.db.query("versions").collect();
    const videos = new Map((await ctx.db.query("videos").collect()).map((x) => [x._id as string, x]));
    const projects = new Map((await ctx.db.query("projects").collect()).map((x) => [x._id as string, x]));
    const info = new Map<string, VersionInfo>();
    for (const ver of versions) {
      const vid = videos.get(ver.videoId);
      if (!vid) continue;
      info.set(ver._id, {
        versionId: ver._id, videoId: ver.videoId, videoTitle: vid.title, projectName: projects.get(vid.projectId)?.name ?? null,
        number: ver.number, bunnyGuid: ver.bunnyGuid, thumbUrl: await signedThumbUrl(ver), status: ver.status, frameCount: ver.frameCount ?? null,
        fpsNum: ver.fpsNum ?? 24000, fpsDen: ver.fpsDen ?? 1001, startTimecode: ver.startTimecode,
      });
    }

    type Event =
      | { type: "version"; at: number; actor: string | null; version: VersionInfo }
      | { type: "notes"; at: number; actor: string; version: VersionInfo; notes: NoteCard[] }
      | { type: "share"; at: number; actor: string; kind: "opened" | "viewed"; share: { _id: Id<"shares">; label: string; shareKind: Doc<"shares">["kind"] }; videoId: Id<"videos"> | null; videoTitle: string | null }
      | { type: "approval"; at: number; actor: string; version: VersionInfo };
    type NoteCard = { _id: Id<"notes">; kind: Doc<"notes">["kind"]; inFrame: number | null; outFrame: number | null; text: string; hasDrawing: boolean; still: string | null; status: Doc<"notes">["status"]; createdAt: number };
    const events: Event[] = [];

    for (const ver of versions) {
      const i = info.get(ver._id);
      if (i) events.push({ type: "version", at: ver.createdAt, actor: ver.uploaderName ?? null, version: i });
    }

    const notes = (await ctx.db.query("notes").order("desc").take(1000)).sort((a, b) => b.createdAt - a.createdAt);
    let open: Extract<Event, { type: "notes" }> | null = null;
    let lastAt = 0;
    for (const n of notes) {
      const i = info.get(n.versionId);
      if (!i) continue;
      const card: NoteCard = {
        _id: n._id, kind: n.kind, inFrame: n.inFrame ?? null, outFrame: n.outFrame ?? null, text: n.text.slice(0, 400),
        hasDrawing: Boolean(n.drawing), still: n.still ?? null, status: n.status, createdAt: n.createdAt,
      };
      if (open && open.version.versionId === n.versionId && open.actor === n.authorName && lastAt - n.createdAt <= SITTING_GAP_MS) {
        open.notes.push(card);
      } else {
        open = { type: "notes", at: n.createdAt, actor: n.authorName, version: i, notes: [card] };
        events.push(open);
      }
      lastAt = n.createdAt;
    }
    // Share activity (C2): someone opened a share or viewed a video through it. Notes they leave are notes above.
    const labels = new Map<string, { label: string; shareKind: Doc<"shares">["kind"] }>();
    for (const a of await ctx.db.query("shareActivity").withIndex("by_at").order("desc").take(300)) {
      if (a.kind === "note") continue;
      let l = labels.get(a.shareId);
      if (!l) {
        const s = await ctx.db.get(a.shareId);
        if (!s) continue;
        l = { label: (await labelOf(ctx, s)).label, shareKind: s.kind };
        labels.set(a.shareId, l);
      }
      const vid = a.videoId ? videos.get(a.videoId) : null;
      events.push({ type: "share", at: a.at, actor: a.who, kind: a.kind, share: { _id: a.shareId, ...l }, videoId: a.videoId ?? null, videoTitle: vid?.title ?? null });
    }
    // Client approvals (Phase 1): "{name} approved v{n} of {video}".
    for (const a of await ctx.db.query("clientApprovals").withIndex("by_at").order("desc").take(300)) {
      const i = info.get(a.versionId);
      if (i) events.push({ type: "approval", at: a.at, actor: a.name, version: i });
    }
    // Inside a sitting, show notes in timeline order.
    for (const e of events) if (e.type === "notes") e.notes.sort((a, b) => (a.inFrame ?? -1) - (b.inFrame ?? -1) || a.createdAt - b.createdAt);
    return events.sort((a, b) => b.at - a.at).slice(0, max);
  },
});

// ---------- Phase 1 (Oct 29): recent activity on the back-office Home ----------
// One list across Review (opened, watched, notes), Sign (viewed, signed, all signed) and the Inbox (read), newest
// first: "Maya watched Harbor Coffee 30s v2", "Jordan left 2 notes", "Maya read your note", "WS-00004 signed by Maya".
const SIGN_KINDS: Record<string, "viewed" | "signed" | "all_signed"> = { link_opened: "viewed", opened: "viewed", viewed: "viewed", signed: "signed", all_signed: "all_signed" };

export const recent = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, { limit }) => {
    await requireMe(ctx);
    const max = Math.min(Math.max(limit ?? 20, 1), 100);
    // label: the old one-line subject (kept for the connector and tests). subject + detail: the two lines on Home.
    type Row = {
      at: number; who: string; what: "opened" | "watched" | "notes" | "read" | "approved" | "doc_viewed" | "doc_signed" | "doc_all_signed";
      label: string; subject: string; detail: string | null; count?: number; ref: { kind: "share" | "video" | "document" | "note"; id: string; version?: number };
    };
    const rows: Row[] = [];
    const vids = new Map<string, { title: string; client: string | null }>();
    const videoOf = async (id: Id<"videos">) => {
      if (vids.has(id)) return vids.get(id)!;
      const vid = await ctx.db.get(id);
      const proj = vid ? await ctx.db.get(vid.projectId) : null;
      const client = proj?.clientId ? (await ctx.db.get(proj.clientId))?.name ?? proj.client ?? null : proj?.client ?? null;
      const r = { title: vid?.title ?? "a video", client };
      vids.set(id, r);
      return r;
    };
    // Watched: one row per person per version, from the player's sittings (owner sittings never count).
    const seen = new Set<string>();
    for (const w of await ctx.db.query("views").order("desc").take(400)) {
      if (w.kind === "owner" || w.watchedSec < 1) continue;
      const k = `${w.whoKey}|${w.versionId}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const ver = await ctx.db.get(w.versionId);
      const vid = await videoOf(w.videoId);
      const n = ver?.number ?? null;
      rows.push({ at: w.lastAt, who: w.who, what: "watched", label: vid.title, subject: n ? `${vid.title} v${n}` : vid.title, detail: vid.client, ref: { kind: "video", id: w.videoId, ...(n ? { version: n } : {}) } });
    }
    for (const a of await ctx.db.query("shareActivity").withIndex("by_at").order("desc").take(300)) {
      if (a.kind !== "opened") continue; // notes come from the notes table, grouped; watching from views
      const s = await ctx.db.get(a.shareId);
      if (!s) continue;
      const l = (await labelOf(ctx, s)).label;
      rows.push({ at: a.at, who: a.who, what: "opened", label: l, subject: l, detail: null, ref: { kind: "share", id: s._id } });
    }
    for (const a of await ctx.db.query("clientApprovals").withIndex("by_at").order("desc").take(200)) {
      const vid = await videoOf(a.videoId);
      rows.push({ at: a.at, who: a.name, what: "approved", label: `v${a.versionNumber} of ${vid.title}`, subject: `${vid.title} v${a.versionNumber}`, detail: vid.client, ref: { kind: "video", id: a.videoId, version: a.versionNumber } });
    }
    // Client and guest notes, one row per person per video per sitting.
    const notes = (await ctx.db.query("notes").order("desc").take(500)).filter((n) => n.shareId);
    const groups = new Map<string, Row>();
    for (const n of notes) {
      const k = `${n.authorName}|${n.videoId}|${Math.floor(n.createdAt / SITTING_GAP_MS)}`;
      const g = groups.get(k);
      if (g) { g.count = (g.count ?? 1) + 1; continue; }
      const vid = await videoOf(n.videoId);
      const ver = await ctx.db.get(n.versionId);
      const row: Row = { at: n.createdAt, who: n.authorName, what: "notes", label: vid.title, subject: vid.title, detail: ver ? `${vid.title} · v${ver.number}` : vid.title, count: 1, ref: { kind: "video", id: n.videoId, ...(ver ? { version: ver.number } : {}) } };
      groups.set(k, row); rows.push(row);
    }
    const docClients = new Map<string, string | null>();
    // MT2: the audit trail names a document, not a business, so it is read through this business's own documents: the
    // ones a signer last touched (each of the newest `max` events is in one of the newest `max` of them).
    const touched = new Map<Id<"wsDocuments">, number>();
    for (const s of await ctx.db.query("wsSignings").collect()) {
      const at = Math.max(s.lastOpenEventAt ?? 0, s.openedAt ?? 0, s.signedAt ?? 0);
      if (at > (touched.get(s.documentId) ?? 0)) touched.set(s.documentId, at);
    }
    const newest = [...touched].sort((a, b) => b[1] - a[1]).slice(0, max);
    const events = (await Promise.all(newest.map(([id]) => ctx.db.query("wsEvents").withIndex("by_document", (q) => q.eq("documentId", id)).order("desc").filter((q) => q.or(...Object.keys(SIGN_KINDS).map((k) => q.eq(q.field("kind"), k)))).take(max)))).flat();
    for (const e of events.sort((a, b) => b._creationTime - a._creationTime).slice(0, 400)) {
      const what = SIGN_KINDS[e.kind];
      if (!what) continue;
      const d = await ctx.db.get(e.documentId);
      if (!d) continue;
      const signings = await ctx.db.query("wsSignings").withIndex("by_document", (q) => q.eq("documentId", d._id)).collect();
      const signer = e.email ? signings.find((s) => s.email === e.email)?.name : undefined;
      if (!docClients.has(d._id)) docClients.set(d._id, await docClient(ctx, signings.map((s) => s.email)));
      const client = docClients.get(d._id) ?? null;
      const label = docLabel(d.number);
      rows.push({
        at: e.at, who: signer ?? (e.actor.startsWith("signer:") ? "A signer" : "System"), what: what === "viewed" ? "doc_viewed" : what === "signed" ? "doc_signed" : "doc_all_signed",
        label: `${label} ${d.title}`, subject: label, detail: client ? `${d.title} · ${client}` : d.title, ref: { kind: "document", id: d._id },
      });
    }
    for (const i of (await ctx.db.query("inboxItems").order("desc").take(500)).filter((x) => x.readAt && x.kind === "note")) {
      const u = await ctx.db.query("users").withIndex("email", (q) => q.eq("email", i.email)).unique();
      rows.push({ at: i.readAt!, who: (u?.name as string | undefined) ?? i.email, what: "read", label: i.title, subject: i.title, detail: i.title, ref: { kind: "note", id: i.noteId ?? i._id } });
    }
    return rows.sort((a, b) => b.at - a.at).slice(0, max);
  },
});
