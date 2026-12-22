// Wrangler Portal Phase 1 (Oct 29): the back-office Home's "Needs you today" card (P1 / Owner / Home).
// Four kinds, in this order:
//   notes    client and guest notes still open with no reply yet, one row per person per version
//   doc      a sent document waiting on a client signer whose turn it is (with Remind)
//   draft    an Inbox note Claude drafted, waiting for you to confirm it on the site
//   request  something Claude asked to do in Sign (approve, send, cancel), waiting for you to confirm
import { v } from "convex/values";
import { query } from "./lib/functions";
import { requireMe } from "./lib/access";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { docLabel, OWNER_KEY } from "./lib/wsLayout";
import { REQUEST_TTL, stillFits } from "./sign";
import { quoteNeeds } from "./quotes";
import { proposalNeeds } from "./proposals";
import { footageNeeds } from "./footage";
import { testimonialNeeds } from "./testimonials";
import { shootRows, scheduled, liveEdits } from "./production";
import { overviewData } from "./invoices";
import { todayCentral } from "./lib/bookings";
import { shootMoveNeeds } from "./calendarSync";
import { weatherNeeds } from "./callSheets";
import { callNeeds } from "./calls";
import { postNeeds } from "./publish";

const MAX_NOTE_GROUPS = 10;

export type Need =
  | { kind: "notes"; at: number; who: string; count: number; videoId: Id<"videos">; video: string; version: number }
  | { kind: "doc"; at: number; documentId: Id<"wsDocuments">; label: string; title: string; waitingOn: string[]; signerKey: string; sentAt: number; client: string | null; lastEmailAt: number | null }
  | { kind: "draft"; at: number; noteId: Id<"inboxNotes">; title: string; client: string | null }
  | { kind: "request"; at: number; documentId: Id<"wsDocuments">; label: string; title: string; what: "approve" | "send" | "cancel" }
  | { kind: "quote"; at: number; quoteId: Id<"quotes">; number: string; company: string; title: string; what: "accepted" | "declined"; who: string } // Phase 3b
  | { kind: "proposal"; at: number; proposalId: Id<"proposals">; number: string; company: string; title: string; what: "accepted" | "declined"; who: string } // Phase 3b
  | { kind: "vendorInvoice"; at: number; invoiceId: Id<"vendorInvoices">; vendorId: Id<"vendors">; vendor: string; number: string; project: string; totalCents: number } // Phase 3c
  | { kind: "footage"; at: number; what: "kept" | "renewal" | "ended" | "unpaid" | "paidLate"; projectId: Id<"projects">; project: string; client: string | null } // Phase 5
  | { kind: "testimonial"; at: number; testimonialId: Id<"testimonials">; who: string; project: string } // Phase 5
  | { kind: "shootMoved"; at: number; shootId: Id<"shoots">; projectId: Id<"projects">; project: string; date: string; call: string; wasDate: string; wasCall: string; people: number; crew: number; sheetId: Id<"callSheets"> | null; kept: boolean } // Phase 5b step 5 (D143); kept: review fix H2
  | { kind: "call"; at: number; callId: Id<"calls">; dealId: Id<"deals"> | null; who: string; what: "booked" | "moved" | "cancelled"; start: number; end: number; was: number | null; calError: string | null } // Phase 5d (Q86)
  | { kind: "weatherChanged"; at: number; callSheetId: Id<"callSheets">; title: string; date: string; line: string; was: string } // D148: the forecast changed after the sheet was sent
  | { kind: "post"; at: number; postId: Id<"posts">; title: string; what: "failed" | "remind"; on: string } // Marketing (MK4): it didn't go up, or it's time to post it by hand
  | { kind: "social"; at: number; platform: "instagram" | "youtube"; name: string; text: string }; // MK4: an account that needs a new sign-in

/** The client a document belongs to: the client of its first signer that's one of a client's people. */
export async function docClient(ctx: QueryCtx, emails: string[]) {
  for (const e of emails) {
    const p = (await ctx.db.query("clientPeople").withIndex("by_email", (q) => q.eq("email", e)).collect()).find((x) => !x.removedAt);
    if (p) return (await ctx.db.get(p.clientId))?.name ?? null;
  }
  return null;
}

export const needs = query({
  args: {},
  handler: async (ctx) => {
    await requireMe(ctx);
    const out: Need[] = [];

    // Notes from clients and guests that are still open and haven't had a reply.
    const notes = (await ctx.db.query("notes").order("desc").take(1000)).filter((n) => n.status === "open" && (n.shareId || n.authorKind === "client" || n.authorKind === "guest") && n.authorKind !== "owner");
    const groups = new Map<string, Extract<Need, { kind: "notes" }>>();
    const versions = new Map<string, Doc<"versions"> | null>();
    const videos = new Map<string, Doc<"videos"> | null>();
    for (const n of notes) {
      if ((await ctx.db.query("replies").withIndex("by_note", (q) => q.eq("noteId", n._id)).collect()).some((r) => !r.hidden)) continue;
      const k = `${n.authorName}|${n.versionId}`;
      const g = groups.get(k);
      if (g) { g.count++; continue; }
      if (groups.size >= MAX_NOTE_GROUPS) continue;
      if (!versions.has(n.versionId)) versions.set(n.versionId, await ctx.db.get(n.versionId));
      if (!videos.has(n.videoId)) videos.set(n.videoId, await ctx.db.get(n.videoId));
      const ver = versions.get(n.versionId), vid = videos.get(n.videoId);
      if (!ver || !vid) continue;
      groups.set(k, { kind: "notes", at: n.createdAt, who: n.authorName, count: 1, videoId: vid._id, video: vid.title, version: ver.number });
    }
    out.push(...groups.values());

    // Sent documents waiting on a client signer whose turn it is.
    const now = Date.now();
    for (const d of (await ctx.db.query("wsDocuments").collect()).filter((x) => x.status === "sent" && !(x.expiresAt && x.expiresAt < now))) {
      const sig = (await ctx.db.query("wsSignings").withIndex("by_document", (q) => q.eq("documentId", d._id)).collect()).filter((s) => s.versionNumber === d.sentVersion);
      const waiting = sig.filter((s) => s.status === "sent" && s.signerKey !== OWNER_KEY);
      if (!waiting.length) continue;
      out.push({
        kind: "doc", at: d.sentAt ?? d.updatedAt, documentId: d._id, label: docLabel(d.number), title: d.title,
        waitingOn: waiting.map((s) => s.name), signerKey: waiting[0].signerKey, sentAt: d.sentAt ?? d.updatedAt,
        client: await docClient(ctx, sig.map((s) => s.email)), lastEmailAt: Math.max(...waiting.map((s) => s.lastEmailAt ?? 0)) || null,
      });
    }

    // Claude's drafts and requests: nothing happens until you confirm them on the site.
    for (const n of await ctx.db.query("inboxNotes").withIndex("by_status", (q) => q.eq("status", "draft")).order("desc").collect()) {
      if (n.draftedBy !== "claude") continue;
      out.push({ kind: "draft", at: n.createdAt, noteId: n._id, title: n.title, client: (await ctx.db.get(n.clientId))?.name ?? null });
    }
    for (const r of await ctx.db.query("wsRequests").withIndex("by_status", (q) => q.eq("status", "pending")).order("desc").take(50)) {
      if (now - r.createdAt >= REQUEST_TTL) continue;
      const d = await ctx.db.get(r.documentId);
      if (d && stillFits(r.what, d.status)) out.push({ kind: "request", at: r.createdAt, documentId: d._id, label: docLabel(d.number), title: d.title, what: r.what });
    }

    // Phase 3b: a quote the client answered, until the owner drafts from it (accepted) or has seen it (declined).
    out.push(...(await quoteNeeds(ctx)));
    out.push(...(await proposalNeeds(ctx))); // and a proposal, until the contract starts / Not now (accepted) or it's seen (declined)
    // Phase 3c (step 4): a vendor's invoice waiting for approval (email 26 too), until it's approved (step 5).
    for (const x of await ctx.db.query("vendorInvoices").withIndex("by_status", (q) => q.eq("status", "sent")).collect()) {
      const vendor = await ctx.db.get(x.vendorId);
      const p = await ctx.db.get(x.projectId);
      out.push({ kind: "vendorInvoice", at: x.sentAt ?? x.updatedAt, invoiceId: x._id, vendorId: x.vendorId, vendor: vendor?.name ?? "A vendor", number: x.number, project: p?.name ?? "A project", totalCents: x.totalCents });
    }
    // Phase 5: raw footage (an invoice draft to send, or past its keep day) and new testimonials.
    out.push(...(await footageNeeds(ctx)));
    out.push(...(await testimonialNeeds(ctx)));
    // Phase 5b step 5 (D143): a shoot moved in Google Calendar (nobody was emailed): tell the crew and client.
    out.push(...(await shootMoveNeeds(ctx)));
    // D148 (Nov 4): a sent call sheet's forecast changed: readers still have the sent line until an update goes out.
    out.push(...(await weatherNeeds(ctx)));
    out.push(...(await callNeeds(ctx))); // Phase 5d (Q86): a lead booked, moved or cancelled a call, until Done
    out.push(...(await postNeeds(ctx))); // MK4: posts that failed or wait for a person, and accounts to sign in to again
    const order = { post: 0, social: 0, call: 0, shootMoved: 0, weatherChanged: 0, proposal: 0, quote: 0, vendorInvoice: 0, footage: 0, testimonial: 0, notes: 1, doc: 2, draft: 3, request: 4 } as const;
    return out.sort((a, b) => order[a.kind] - order[b.kind] || b.at - a.at);
  },
});

/** The Dashboard's Today tile, Coming up, Live edits and Money this month (Nov 3, frame 767:8254). The Needs list is `needs`. */
export const dashboard = query({
  args: { tzOffsetMin: v.optional(v.number()) },
  handler: async (ctx, { tzOffsetMin }) => {
    await requireMe(ctx);
    const today = todayCentral();
    const upcoming = (await scheduled(ctx)).filter((s) => s.date >= today);
    const todays = upcoming.filter((s) => s.date === today);
    const edits = await liveEdits(ctx, today);
    const money = await overviewData(ctx, tzOffsetMin ?? 0);
    return {
      today,
      tiles: { today: todays.length, todayFirst: todays[0] ? (await shootRows(ctx, [todays[0]]))[0] ?? null : null, edits: edits.length },
      coming: await shootRows(ctx, upcoming.slice(0, 3)), comingTotal: upcoming.length,
      edits: edits.slice(0, 3),
      money: { stripe: money.stripe, paid: money.paid.month, due: money.due.cents, overdue: money.overdue.cents },
    };
  },
});
