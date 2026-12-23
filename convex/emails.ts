// Emails (client side C4, Oct 23), all through Resend from review@wranglerportal.com, reply-to Heston:
//   newVersion   a version became playable → each person on an invited share covering it (switch per share)
//   replyToNote  Heston replied to a client's note (or showed a hidden reply) → the note's author (client accounts)
//   ownerAlert   clients or guests left notes → one email to Heston per sitting, 10 minutes after the last note
// Every client email carries an unsubscribe link for that kind; each email is logged by key so it goes out once.
// Bodies name the video and its project only, never other clients; links carry the share token, never a key.
import { clientHere } from "./lib/roles";
import { asBusinessArg, internalAction, internalMutation, internalQuery, query, mutation } from "./lib/functions";
import { requireSignedIn } from "./lib/access";
import { httpAction, internalMutation as rawInternalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { hasLogin } from "./lib/joining";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { frameTc } from "./lib/frames";
import { randomToken } from "./lib/hash";
import { businessInScope } from "./lib/business";
import { SITE, sendEmail } from "./lib/email";
import { clientKey, sameBusiness, shareCovers, shareState } from "./lib/shareAccess";
import { emailThumbUrl } from "./lib/media";
import { mailBrandOf } from "./lib/mail";
import { switchFor } from "./lib/notify";
import { type Mail, newVersionMail, noteMail, ownerAlertMail, portalInviteMail, replyMail, testimonialAskMail } from "./lib/mails";

export const ALERT_DELAY_MS = 10 * 60_000;
export const NEW_VERSION_DELAY_MS = 60_000;
type Kind = "versions" | "replies" | "notes";
const projectLabel = (p: { name: string; jobNumber?: string } | null) => (p ? (p.jobNumber ? `${p.jobNumber} ${p.name}` : p.name) : "");


// ---------- preferences and the log ----------

/** Step 6: a person has one prefs row per business; pick the one for the business this call acts for, never another
 *  business's (MT1: acting for none, none). */
async function prefsRow(ctx: QueryCtx | MutationCtx, email: string) {
  const biz = businessInScope(ctx);
  if (!biz) return null;
  const rows = await ctx.db.query("emailPrefs").withIndex("by_email", (q) => q.eq("email", email)).collect();
  return rows.find((r) => r.businessId === biz) ?? null;
}

async function prefsFor(ctx: MutationCtx, email: string) {
  const row = await prefsRow(ctx, email);
  if (row) return row;
  const id = await ctx.db.insert("emailPrefs", { email, key: randomToken(18), updatedAt: Date.now() });
  return (await ctx.db.get(id))!;
}

/** Who may still get which kinds; makes the prefs row (and its unsubscribe key) on first use. */
export const recipients = internalMutation({
  args: { emails: v.array(v.string()), kind: v.union(v.literal("versions"), v.literal("replies"), v.literal("notes")) },
  handler: async (ctx, { emails, kind }) => {
    const out: Array<{ email: string; key: string }> = [];
    for (const e of [...new Set(emails.map((x) => x.trim().toLowerCase()).filter(Boolean))]) {
      const p = await prefsFor(ctx, e);
      // Notes stop only when the client has switched everything off (Settings › "Email me when something new arrives").
      if (kind === "versions" ? p.versionsOff : kind === "replies" ? p.repliesOff : notesOff(p)) continue;
      out.push({ email: e, key: p.key });
    }
    return out;
  },
});

/** Nov 2 (notifications): has this person switched this kind of email off, in this business? Kinds that are always
 *  sent (lib/notify.ts) never are. Versions, replies and notes keep their own columns (and unsubscribe links). */
export async function switchedOff(ctx: QueryCtx | MutationCtx, email: string, kind: string, biz?: Doc<"businesses">["_id"] | null): Promise<boolean> {
  const n = switchFor(kind);
  if (!n) return false;
  const e = email.trim().toLowerCase();
  const b = biz ?? businessInScope(ctx);
  const row = b ? (await ctx.db.query("emailPrefs").withIndex("by_email", (q) => q.eq("email", e)).collect()).find((r) => r.businessId === b) : null;
  if (!row) return false;
  if (n.key === "versions") return !!row.versionsOff;
  if (n.key === "replies") return !!row.repliesOff;
  if (n.key === "notes") return notesOff(row);
  return (row.off ?? []).includes(n.key);
}

/** For senders that don't go through a claim (signing's owner emails). */
export const isOff = internalQuery({
  args: { email: v.string(), kind: v.string(), businessId: v.optional(v.id("businesses")) },
  handler: async (ctx, a) => await switchedOff(ctx, a.email, a.kind, a.businessId ?? null),
});

/** Claims a send: true the first time a key is seen, false after (so nothing goes out twice). */
export const claim = internalMutation({
  args: { key: v.string(), kind: v.string(), to: v.string() },
  handler: async (ctx, a) => {
    if (await switchedOff(ctx, a.to, a.kind)) return false; // they switched these off (Settings › Notifications)
    if (await ctx.db.query("emailLog").withIndex("by_key", (q) => q.eq("key", a.key)).unique()) return false;
    await ctx.db.insert("emailLog", { key: a.key, kind: a.kind, to: a.to, at: Date.now() });
    return true;
  },
});

export const sent = internalMutation({
  args: { key: v.string(), resendId: v.string() },
  handler: async (ctx, { key, resendId }) => {
    const row = await ctx.db.query("emailLog").withIndex("by_key", (q) => q.eq("key", key)).unique();
    if (row) await ctx.db.patch(row._id, { resendId });
  },
});

// Plain: the email log and Site watch belong to no business, and a client of two has none this could act for.
export const unclaim = rawInternalMutation({
  args: { ...asBusinessArg, key: v.string(), error: v.optional(v.string()), quiet: v.optional(v.boolean()) }, // quiet (MT4): held back by a limit, not a failure
  handler: async (ctx, { key, error, quiet }) => {
    const row = await ctx.db.query("emailLog").withIndex("by_key", (q) => q.eq("key", key)).unique();
    if (row && !row.resendId) {
      await ctx.db.delete(row._id);
      // Phase 5c: Site watch counts it, as its own step, so nothing there can stop the retry (review L3).
      if (!quiet) await ctx.scheduler.runAfter(0, internal.siteWatch.emailFailed, { kind: row.kind, ...(error ? { error } : {}) });
    }
  },
});

export const unsubUrl = (key: string, kind: Kind) => `${process.env.CONVEX_SITE_URL ?? ""}/email/stop?k=${encodeURIComponent(key)}&t=${kind}`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function deliver(ctx: { runMutation: (ref: any, args: any) => Promise<any> }, key: string, kind: string, to: string, m: Mail, business: Id<"businesses"> | null, unsubscribe?: string, replyTo?: string | null): Promise<boolean> {
  if (!(await ctx.runMutation(internal.emails.claim, { key, kind, to }))) return false;
  try {
    const id = await sendEmail({ from: m.from, to, subject: m.subject, text: m.text, html: m.html, tag: kind, unsubscribe, replyTo, business }, ctx);
    if (id === "limit") { await ctx.runMutation(internal.emails.unclaim, { key, quiet: true }); return false; }
    await ctx.runMutation(internal.emails.sent, { key, resendId: id || "sent" });
    return id !== "paused";
  } catch (e) {
    await ctx.runMutation(internal.emails.unclaim, { key, error: String((e as Error)?.message ?? e).slice(0, 2000) }); // let a retry try again
    throw e;
  }
}

// ---------- new version ----------

export const newVersionData = internalQuery({
  args: { versionId: v.id("versions") },
  handler: async (ctx, { versionId }) => {
    const ver = await ctx.db.get(versionId);
    if (!ver || ver.status !== "ready") return null;
    const vid = await ctx.db.get(ver.videoId);
    if (!vid?.businessId) return null;
    const project = await ctx.db.get(vid.projectId);
    // Invited shares that cover this video, are on, and want these emails.
    const shares = (await ctx.db.query("shares").withIndex("by_business", (q) => q.eq("businessId", vid.businessId)).collect()).filter((s) => s.who === "invited" && s.emailNewVersions && !shareState(s) && shareCovers(s, vid, project));
    const people: Array<{ email: string; token: string; name: string | null }> = [];
    for (const s of shares) {
      for (const m of await ctx.db.query("shareMembers").withIndex("by_share", (q) => q.eq("shareId", s._id)).collect()) {
        if (people.some((p) => p.email === m.email)) continue; // one email per person even if several shares cover it
        const invite = (await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", m.email)).collect()).find((i) => !i.revokedAt && sameBusiness(s, i));
        if (!invite) continue;
        const user = invite.userId ? await ctx.db.get(invite.userId) : null;
        people.push({ email: m.email, token: s.token, name: user?.name ?? invite.name ?? null });
      }
    }
    return { title: vid.title, number: ver.number, description: ver.description ?? null, project: projectLabel(project), videoId: vid._id, people, businessId: vid.businessId ?? null, thumbUrl: await emailThumbUrl(ver), brand: await mailBrandOf(ctx, vid.businessId) };
  },
});


export const newVersion = internalAction({
  args: { versionId: v.id("versions") },
  handler: async (ctx, { versionId }): Promise<{ sent: number }> => {
    try { await ctx.runMutation(internal.inbox.onVersionReady, { versionId }); } catch (e) { console.error("inbox", String((e as Error).message).slice(0, 120)); } // Phase 1: the Inbox (never blocks the email)
    const d = await ctx.runQuery(internal.emails.newVersionData, { versionId });
    if (!d || !d.people.length) return { sent: 0 };
    const ok: Array<{ email: string; key: string }> = await ctx.runMutation(internal.emails.recipients, { emails: d.people.map((p: { email: string }) => p.email), kind: "versions" });
    let sent = 0;
    for (const r of ok) {
      const p = d.people.find((x: { email: string }) => x.email === r.email)!;
      const m = newVersionMail(d.brand, { ...d, name: p.name, link: `${SITE()}/s/${p.token}/v/${d.videoId}?version=${d.number}`, unsub: unsubUrl(r.key, "versions") });
      if (await deliver(ctx, `version:${versionId}:${r.email}`, "versions", r.email, m, d.businessId, unsubUrl(r.key, "versions"), d.brand.replyTo)) { sent++; await ctx.runMutation(internal.emails.markInboxEmailed, { key: `version:${versionId}`, email: r.email }); }
    }
    return { sent };
  },
});

// ---------- a reply to a client's note ----------

export const replyData = internalQuery({
  args: { replyId: v.id("replies") },
  handler: async (ctx, { replyId }) => {
    const r = await ctx.db.get(replyId);
    if (!r || r.hidden) return null;
    const n = await ctx.db.get(r.noteId);
    if (!n || n.visibility !== "shared" || !n.authorId) return null; // guests have no email; private notes have no client
    const author = await ctx.db.get(n.authorId);
    if (!author?.email) return null;
    if (r.authorId && r.authorId === n.authorId) return null; // their own reply
    const ver = await ctx.db.get(n.versionId);
    const vid = ver ? await ctx.db.get(ver.videoId) : null;
    if (!ver || !vid) return null;
    if (!(await clientHere(ctx, author, vid.businessId))) return null;
    const project = await ctx.db.get(vid.projectId);
    const share = n.shareId ? await ctx.db.get(n.shareId) : null;
    const fps = { num: ver.fpsNum ?? 24000, den: ver.fpsDen ?? 1001 };
    const when = n.kind === "general" ? "the whole video" : n.kind === "range" ? `${frameTc(n.inFrame!, ver.startTimecode, fps)} → ${frameTc(n.outFrame!, ver.startTimecode, fps)}` : frameTc(n.inFrame!, ver.startTimecode, fps);
    return {
      to: author.email.toLowerCase(), name: author.name ?? null, replyAuthor: r.authorName, replyText: r.text, noteText: n.text, when,
      title: vid.title, number: ver.number, project: projectLabel(project), brand: await mailBrandOf(ctx, vid.businessId),
      link: share && !shareState(share) ? `${SITE()}/s/${share.token}/v/${vid._id}?version=${ver.number}&note=${n._id}` : `${SITE()}/`,
    };
  },
});


export const replyToNote = internalAction({
  args: { replyId: v.id("replies") },
  handler: async (ctx, { replyId }): Promise<{ sent: number }> => {
    try { await ctx.runMutation(internal.inbox.onReply, { replyId }); } catch (e) { console.error("inbox", String((e as Error).message).slice(0, 120)); } // Phase 1: the Inbox (never blocks the email)
    const d = await ctx.runQuery(internal.emails.replyData, { replyId });
    if (!d) return { sent: 0 };
    const ok: Array<{ email: string; key: string }> = await ctx.runMutation(internal.emails.recipients, { emails: [d.to], kind: "replies" });
    if (!ok.length) return { sent: 0 };
    const m = replyMail(d.brand, { ...d, unsub: unsubUrl(ok[0].key, "replies") });
    const sent = await deliver(ctx, `reply:${replyId}`, "replies", d.to, m, d.brand.businessId ?? null, unsubUrl(ok[0].key, "replies"), d.brand.replyTo);
    if (sent) await ctx.runMutation(internal.emails.markInboxEmailed, { key: `reply:${replyId}`, email: d.to });
    return { sent: sent ? 1 : 0 };
  },
});

// ---------- Heston's alert ----------

export const alertData = internalQuery({
  args: { videoId: v.id("videos") },
  handler: async (ctx, { videoId }) => {
    const notes = (await ctx.db.query("notes").withIndex("by_video", (q) => q.eq("videoId", videoId)).collect())
      .filter((n) => n.shareId && !n.alertedAt).sort((a, b) => a.createdAt - b.createdAt);
    if (!notes.length) return null;
    const newest = Math.max(...notes.map((n) => n.createdAt));
    const vid = await ctx.db.get(videoId);
    if (!vid) return null;
    const project = await ctx.db.get(vid.projectId);
    const versions = new Map<string, Doc<"versions">>();
    const rows = [];
    for (const n of notes) {
      let ver = versions.get(n.versionId);
      if (!ver) { const x = await ctx.db.get(n.versionId); if (!x) continue; versions.set(n.versionId, x); ver = x; }
      const fps = { num: ver.fpsNum ?? 24000, den: ver.fpsDen ?? 1001 };
      rows.push({
        id: n._id, version: ver.number, author: n.authorName, text: n.text, drawing: !!n.drawing, voice: !!n.voice,
        when: n.kind === "general" ? "Whole video" : n.kind === "range" ? `${frameTc(n.inFrame!, ver.startTimecode, fps)} → ${frameTc(n.outFrame!, ver.startTimecode, fps)}` : frameTc(n.inFrame!, ver.startTimecode, fps),
        link: `${SITE()}/v/${videoId}?version=${ver.number}&note=${n._id}`,
      });
    }
    return { title: vid.title, project: projectLabel(project), newest, videoId, noteIds: notes.map((n) => n._id), rows, brand: await mailBrandOf(ctx, vid.businessId), businessId: vid.businessId ?? null, projectId: vid.projectId };
  },
});

export const markAlerted = internalMutation({
  args: { noteIds: v.array(v.id("notes")) },
  handler: async (ctx, { noteIds }) => { const now = Date.now(); for (const id of noteIds) if (await ctx.db.get(id)) await ctx.db.patch(id, { alertedAt: now }); },
});


// Runs 10 minutes after each client/guest note. If a newer note landed in the meantime, a later run handles the batch.
export const ownerAlert = internalAction({
  args: { videoId: v.id("videos") },
  handler: async (ctx, { videoId }): Promise<{ sent: number; reason?: string; notes?: number }> => {
    const d = await ctx.runQuery(internal.emails.alertData, { videoId });
    if (!d) return { sent: 0, reason: "nothing new" };
    if (Date.now() - d.newest < ALERT_DELAY_MS - 5_000) return { sent: 0, reason: "still writing" };
    const m = ownerAlertMail(d.brand, d);
    // Phase 0.5d step 4: the owner of this video's business. D151 (Nov 4): Wrangler Productions too, like any
    // business (the old ALERT_EMAIL copy for the first business is gone).
    const biz = await ctx.runQuery(internal.business.contact, {});
    const to = biz.ownerEmail;
    // 5e review (Nov 6): client notes reach the bell too, even with the email off (D146), naming the project so an
    // Editor assigned to it hears (D157).
    const bizId = d.businessId ?? biz.businessId ?? null;
    if (bizId) await ctx.runMutation(internal.bell.post, { businessId: bizId, kind: "notes", title: m.subject, key: `alert:${videoId}:${d.noteIds[d.noteIds.length - 1]}`, link: `/v/${videoId}`, projectId: d.projectId });
    // Review fix: switched off (Settings › Notifications): these notes count as told, so they don't pile up for later.
    if (await ctx.runQuery(internal.emails.isOff, { email: to, kind: "alert", ...(biz.businessId ? { businessId: biz.businessId } : {}) })) {
      await ctx.runMutation(internal.emails.markAlerted, { noteIds: d.noteIds });
      return { sent: 0, reason: "switched off", notes: d.noteIds.length };
    }
    const ok = await deliver(ctx, `alert:${videoId}:${d.noteIds[d.noteIds.length - 1]}`, "alert", to, m, bizId, undefined, null);
    if (ok) await ctx.runMutation(internal.emails.markAlerted, { noteIds: d.noteIds });
    return { sent: ok ? 1 : 0, notes: d.noteIds.length };
  },
});

// ---------- unsubscribe (the link in every client email) ----------

export const setOff = internalMutation({
  args: { key: v.string(), kind: v.union(v.literal("versions"), v.literal("replies"), v.literal("notes")), off: v.boolean() },
  handler: async (ctx, { key, kind, off }) => {
    const row = await ctx.db.query("emailPrefs").withIndex("by_key", (q) => q.eq("key", key)).unique();
    if (!row) return null;
    await ctx.db.patch(row._id, { ...(kind === "versions" ? { versionsOff: off } : kind === "replies" ? { repliesOff: off } : { notesOff: off }), updatedAt: Date.now() });
    return row.email;
  },
});

// The unsubscribe pages (P1 / Client / Unsubscribe: Ask, Done, Bad link): one glass card on the portal's dark page.
const ICONS = {
  mail: '<path d="M3 6h18v12H3z M3 6l9 7 9-7" fill="none" stroke="#E10600" stroke-width="1.5" stroke-linejoin="round"/>',
  check: '<circle cx="12" cy="12" r="9" fill="none" stroke="#E10600" stroke-width="1.5"/><path d="M8 12.5l2.7 2.7L16.5 9.5" fill="none" stroke="#E10600" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
  alert: '<path d="M12 3l10 18H2z" fill="none" stroke="#E10600" stroke-width="1.5" stroke-linejoin="round"/><path d="M12 10v5M12 18v.01" stroke="#E10600" stroke-width="1.5" stroke-linecap="round"/>',
};
export const page = (title: string, body: string, icon: keyof typeof ICONS = "mail") => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${title} · WranglerPortal</title>
<style>:root{color-scheme:light dark;--bg:#fff;--card:#fff;--line:#E9E9E7;--tx:#37352F;--mu:#5F5E5B;--se:#787774}@media (prefers-color-scheme:dark){:root{--bg:#191919;--card:#252525;--line:#2F2F2F;--tx:#E6E6E5;--mu:#B5B4B1;--se:#959491}}.on-dark{display:none}@media (prefers-color-scheme:dark){.on-dark{display:inline}.on-light{display:none}}</style>
<body style="margin:0;min-height:100vh;display:flex;flex-direction:column;background:var(--bg);color:var(--tx);font:15px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Helvetica,Arial,sans-serif">
<header style="padding:22px 40px;display:flex;align-items:center;gap:12px"><span style="width:12px;height:12px;border-radius:6px;background:#E10600"></span><span class="on-light" style="font:600 16px/24px 'Industry','Saira',-apple-system,Helvetica,Arial,sans-serif">WranglerPortal</span><img class="on-dark" src="${SITE()}/brand/wp-logo-email.png" alt="WranglerPortal" height="24" style="height:24px"></header>
<main style="flex:1;display:flex;align-items:center;justify-content:center;padding:24px 16px">
<div style="width:100%;max-width:520px;box-sizing:border-box;padding:36px 32px 32px;border-radius:16px;border:1px solid var(--line);background:var(--card);display:flex;flex-direction:column;gap:16px;align-items:flex-start">
<svg width="30" height="30" viewBox="0 0 24 24" aria-hidden="true">${ICONS[icon]}</svg>
<h1 style="margin:0;font:600 24px/26.88px 'Industry','Saira',-apple-system,Helvetica,Arial,sans-serif;letter-spacing:-.24px">${title}</h1>
<div style="margin:0;color:var(--mu)">${body}</div></div></main>
<footer style="padding:18px;text-align:center;font-size:13px;color:var(--se)">WranglerPortal</footer></body></html>`;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// GET shows a button (mail scanners follow links; they don't press buttons); POST does it.
export const stop = httpAction(async (ctx, req) => {
  const u = new URL(req.url);
  const key = u.searchParams.get("k") ?? "", t = u.searchParams.get("t");
  const kind: Kind | null = t === "versions" || t === "replies" || t === "notes" ? t : null;
  const html = (s: string, b: string, status = 200, icon: keyof typeof ICONS = "mail") => new Response(page(s, b, icon), { status, headers: { "content-type": "text/html; charset=utf-8" } });
  if (!key || !kind || key.length > 64) return html("That link isn't right.", "Use the link at the bottom of the email, whole.", 400, "alert");
  const what = kind === "versions" ? "new versions" : kind === "replies" ? "replies to your notes" : "notes";
  if (req.method !== "POST") {
    return html(`Stop emails about ${what}?`, `<form method="post" action="${esc(u.pathname)}?k=${encodeURIComponent(key)}&amp;t=${kind}" style="margin:0"><button style="font:400 15px/15px 'Industry','Saira',-apple-system,Helvetica,Arial,sans-serif;background:#E10600;color:#fff;border:0;border-radius:12px;height:44px;padding:0 20px;cursor:pointer">Yes, stop them</button></form><span style="display:block;margin-top:16px;font-size:13px;color:var(--se)">Emails you ask for yourself (sign-in codes) still arrive.</span>`);
  }
  const email = await ctx.runMutation(internal.emails.setOff, { key, kind, off: true });
  if (!email) return html("That link isn't right.", "Use the link at the bottom of the email, whole.", 404, "alert");
  return html(`Done. No more emails about ${what}.`, `${esc(email)} won't get them any more. Changed your mind? Reply to any WranglerPortal email.`, 200, "check");
});

/** For Settings › Clients: each invited person's choices. */
export async function prefsByEmail(ctx: QueryCtx, emails: string[]) {
  const out = new Map<string, { versionsOff: boolean; repliesOff: boolean }>();
  for (const e of emails) {
    const p = await prefsRow(ctx, e);
    if (p) out.set(e, { versionsOff: !!p.versionsOff, repliesOff: !!p.repliesOff });
  }
  return out;
}

/** Notes stop when asked for directly, or (rows from before notes had their own switch) when both others are off. */
const notesOff = (p: { versionsOff?: boolean; repliesOff?: boolean; notesOff?: boolean }) => p.notesOff ?? (!!p.versionsOff && !!p.repliesOff);

// ---------- the client's own choice (Settings › "Email me when something new arrives", Phase 1) ----------
// One switch for the client: off stops both kinds (new versions and replies); on turns both back on.

export const myPrefs = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireSignedIn(ctx);
    const rows = await myPrefRows(ctx, me.email);
    return { on: !(rows.length && rows.every((p) => p.versionsOff && p.repliesOff && notesOff(p))) };
  },
});

export const setMine = mutation({ whenReadOnly: true,
  args: { on: v.boolean() },
  handler: async (ctx, { on }) => {
    const me = await requireSignedIn(ctx);
    // MT3 (D2): one row per business; the switch is for the business they're in now.
    const now = Date.now();
    const have = await myPrefRows(ctx, me.email);
    for (const biz of await clientBusinesses(ctx, me.email)) {
      const row = have.find((r) => String(r.businessId ?? "") === biz);
      if (row) await ctx.db.patch(row._id, { versionsOff: !on, repliesOff: !on, notesOff: !on, updatedAt: now });
      else await ctx.db.insert("emailPrefs", { businessId: biz as Doc<"businesses">["_id"], email: me.email, key: randomToken(18), versionsOff: !on, repliesOff: !on, notesOff: !on, updatedAt: now });
    }
    return null;
  },
});

/** The business this client is in now (MT3, D2: a client sees and sets one business at a time), as a list of one or none. */
async function clientBusinesses(ctx: QueryCtx | MutationCtx, email: string) {
  const here = businessInScope(ctx);
  return here && (await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", email)).collect()).some((i) => !i.revokedAt && i.businessId === here) ? [String(here)] : [];
}
/** This person's prefs row there (MT1: a row of no business is nobody's). */
async function myPrefRows(ctx: QueryCtx | MutationCtx, email: string) {
  const mine = new Set(await clientBusinesses(ctx, email));
  return (await ctx.db.query("emailPrefs").withIndex("by_email", (q) => q.eq("email", email)).collect())
    .filter((r) => mine.has(String(r.businessId ?? "")));
}

// ---------- a note from the business (Inbox alert layout, from updates@) ----------

export const noteEmailData = internalQuery({
  args: { noteId: v.id("inboxNotes") },
  handler: async (ctx, { noteId }) => {
    const n = await ctx.db.get(noteId);
    if (!n || n.status !== "sent" || n.emailThem === false) return null;
    const items = await ctx.db.query("inboxItems").withIndex("by_note", (q) => q.eq("noteId", noteId)).collect();
    // Phase 5 (D139): a testimonial request goes out as email 35, about its project.
    const p = n.testimonialProjectId ? await ctx.db.get(n.testimonialProjectId) : null;
    const ask = p ? { project: p.jobNumber ? `${p.jobNumber} ${p.name}` : p.name } : null;
    return { title: n.title, text: n.text, link: n.link ?? null, linkLabel: n.linkLabel ?? null, emails: items.map((i) => i.email), brand: await mailBrandOf(ctx, n.businessId), ask };
  },
});

export const noteEmails = internalAction({
  args: { noteId: v.id("inboxNotes") },
  handler: async (ctx, { noteId }): Promise<{ sent: number }> => {
    const d = await ctx.runQuery(internal.emails.noteEmailData, { noteId });
    if (!d || !d.emails.length) return { sent: 0 };
    const ok: Array<{ email: string; key: string }> = await ctx.runMutation(internal.emails.recipients, { emails: d.emails, kind: "notes" });
    let sent = 0;
    for (const r of ok) {
      const m = d.ask && d.link
        ? testimonialAskMail(d.brand, { name: await ctx.runQuery(internal.shoots.nameOf, { email: r.email }), project: d.ask.project, link: `${SITE()}${d.link}`, unsub: unsubUrl(r.key, "notes") })
        : noteMail(d.brand, { ...d, unsub: unsubUrl(r.key, "notes") });
      if (await deliver(ctx, `note:${noteId}:${r.email}`, "notes", r.email, m, d.brand.businessId ?? null, unsubUrl(r.key, "notes"), d.brand.replyTo)) { sent++; await ctx.runMutation(internal.emails.markInboxEmailed, { key: `note:${noteId}`, email: r.email }); }
    }
    return { sent };
  },
});

// ---------- "Invite to the portal" from the client page ----------

export const portalInviteData = internalQuery({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const inv = (await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", email)).collect()).find((i) => !i.revokedAt);
    if (!inv) return null;
    const person = (await ctx.db.query("clientPeople").withIndex("by_email", (q) => q.eq("email", email)).collect()).find((p) => !p.removedAt);
    return { name: person?.name ?? inv.name ?? null, hasAccount: !!inv.acceptedAt || (await hasLogin(ctx, email)), brand: await mailBrandOf(ctx, inv.businessId ?? null) };
  },
});

export const portalInvite = internalAction({
  args: { email: v.string(), sendKey: v.string() },
  handler: async (ctx, { email, sendKey }): Promise<{ sent: boolean }> => {
    const d = await ctx.runQuery(internal.emails.portalInviteData, { email });
    if (!d) return { sent: false };
    const m = portalInviteMail(d.brand, { name: d.name, email, hasAccount: d.hasAccount });
    return { sent: await deliver(ctx, `portal-invite:${email}:${sendKey}`, "invite", email, m, d.brand.businessId ?? null, undefined, d.brand.replyTo) };
  },
});

/** The one-email switch (Phase 1 step 5): the Inbox item for the same event notes that its email went out. */
export const markInboxEmailed = internalMutation({
  args: { key: v.string(), email: v.string() },
  handler: async (ctx, { key, email }) => {
    const item = await ctx.db.query("inboxItems").withIndex("by_key", (q) => q.eq("key", `${key}:${email.toLowerCase()}`)).first();
    if (item && !item.emailedAt) await ctx.db.patch(item._id, { emailedAt: Date.now() });
    return null;
  },
});
