// Client accounts (client side C1, Oct 23). Owner only: invite an email, see and revoke invites. An invited email
// can then make an account on the sign-in page; everyone else is refused by auth.ts. Shares (C2) call invite too.
import { refuseOverEmails } from "./lib/newLimits";
import { INVITE_MS, inviteFor } from "./lib/invites";
import { type MutationCtx, type QueryCtx, query as rawQuery } from "./_generated/server";
import { audit } from "./lib/audit";
import { mutation, query } from "./lib/functions";
import { clampRounds } from "./lib/rounds";
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import { requireMe, requireSignedIn, requireAll } from "./lib/access";
import { belonging, grouped, recalling } from "./lib/together";
import { isPlatformAdmin } from "./lib/owners";
import { prefsByEmail } from "./emails";
import { businessInScope, ensureMembership } from "./lib/business";
import { joinsAtOnce, ownsHere } from "./lib/joining";
import { inviteCap } from "./lib/rate";
import type { Doc, Id } from "./_generated/dataModel";
import { signedThumbUrl, signStillUrl } from "./lib/media";
import { docLabel } from "./lib/wsLayout";
import { label as projectLabel } from "./lib/bookingRows";
import { addressError, cleanAddress, cleanPhone } from "./lib/postal";
import { cleanBlocks, clientPicture } from "./lib/profiles";
import { noteBlocksV } from "./schema";

const cleanEmail = (e: string) => e.trim().toLowerCase();
const valid = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 200;

// Make sure an email is invited (an unrevoked invite exists). Returns the clean email and whether it was new.
export async function ensureInvite(ctx: MutationCtx, rawEmail: string, rawName?: string) {
  const email = cleanEmail(rawEmail);
  if (!valid(email)) throw new ConvexError("Enter a valid email.");
  if (isPlatformAdmin(email)) throw new ConvexError("That's the platform admin's email, so it can't be invited as a client.");
  const biz = businessInScope(ctx);
  // MT3: only this business's own owner is refused. What else an address is used for on WranglerPortal is never said.
  if (await ownsHere(ctx, email, biz)) throw new ConvexError("That's this business's owner, so it can't be invited as a client.");
  const name = rawName?.trim().replace(/\s+/g, " ").slice(0, 60) || undefined;
  const existing = (await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", email)).collect()).find((i) => !i.revokedAt);
  if (existing) {
    // Phase 7 (D134): an invite not yet accepted works 14 days from when it's sent again (Resend, a new share).
    await ctx.db.patch(existing._id, { ...(name && name !== existing.name ? { name } : {}), ...(existing.acceptedAt ? {} : { expiresAt: Date.now() + INVITE_MS, declinedAt: undefined }) });
    if (!existing.acceptedAt) await joinIfFree(ctx, biz, email); // sent again to a login that has since left everywhere else
    return { inviteId: existing._id, email, name: existing.name ?? name, already: true };
  }
  const inviteId = await ctx.db.insert("invites", { email, name, createdAt: Date.now(), expiresAt: Date.now() + INVITE_MS });
  await joinIfFree(ctx, biz, email);
  return { inviteId, email, name, already: false };
}
/** MT3 (D3): someone who already has a login is asked first (it waits in their switcher); a login with nothing left
 *  becomes a client of this business at once, as before. A call-sheet guest gets it too, as Phase 5b designed: from then
 *  on the guest login gets nothing. */
async function joinIfFree(ctx: MutationCtx, biz: Id<"businesses"> | null | undefined, email: string) {
  const user = await ctx.db.query("users").withIndex("email", (q) => q.eq("email", email)).unique();
  if (biz && user && (await joinsAtOnce(ctx, user))) await ensureMembership(ctx, biz, email, "client", user._id);
}

export const invite = mutation({
  args: { email: v.string(), name: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "clients");
    const r = await ensureInvite(ctx, a.email, a.name);
    if (!r.already) await audit(ctx, { kind: "sent", text: `invited ${a.email.trim().toLowerCase()} to the portal`, where: "Clients" });
    return { inviteId: r.inviteId, already: r.already };
  },
});

export const revokeInvite = mutation({ whenReadOnly: true,
  args: { inviteId: v.id("invites") },
  handler: async (ctx, { inviteId }) => {
    await requireAll(ctx, "clients");
    const inv = await ctx.db.get(inviteId);
    if (!inv || inv.revokedAt) return;
    await ctx.db.patch(inviteId, { revokedAt: Date.now() });
    // Step 6: and they're no longer a client of this business (other businesses' memberships stay).
    const biz = inv.businessId ?? businessInScope(ctx);
    for (const m of await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", inv.email)).collect())
      if (m.role === "client" && !m.revokedAt && m.businessId === biz) await ctx.db.patch(m._id, { revokedAt: Date.now() });
    // An account they already made keeps its role, but nothing is shared with a revoked email (C2 checks invites).
  },
});

export const listInvites = query({
  args: {},
  handler: async (ctx) => {
    await requireAll(ctx, "clients");
    const rows = await ctx.db.query("invites").collect();
    const prefs = await prefsByEmail(ctx, rows.map((i) => i.email));
    const out = [];
    for (const i of rows.sort((a, b) => b.createdAt - a.createdAt)) {
      const user = i.userId ? await ctx.db.get(i.userId) : null;
      out.push({
        _id: i._id, email: i.email, name: user?.name ?? i.name ?? null, createdAt: i.createdAt, revokedAt: i.revokedAt ?? null,
        acceptedAt: i.acceptedAt ?? null, lastSignInAt: user?.lastSignInAt ?? null,
        emails: prefs.get(i.email) ?? { versionsOff: false, repliesOff: false }, // C4: what they've switched off
      });
    }
    return out;
  },
});

// May this email make an account? Asked by the sign-up page before it tries, so the reason is plain when it can't
// (the auth error itself is redacted in production). Says only invited / not invited, nothing else.
// Phase 7 reviews (L2): plain access, as inviteFor expects. The row-level guard pinned a signed-out caller to the first
// business it read, so a live invite from a second business could be missed and an expired one shown instead.
export const canSignUp = rawQuery({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const e = cleanEmail(email);
    if (!valid(e)) return { ok: false, reason: "invalid" as const };
    // Phase 7 (D134): the same check the sign-up makes (client, vendor, team and business invites, 14 days each), so a
    // vendor or an invited business owner isn't told they weren't invited, and a lapsed invite says so.
    const c = await inviteFor(ctx, e);
    // MT1 review: one answer for every login that may be made (the admin's, an owner's, an invite), so a stranger can't
    // learn from it who owns a business here.
    if (c.kind) return { ok: true, reason: "invited" as const };
    return { ok: false, reason: c.expired ? "expired" as const : "notInvited" as const };
  },
});

// A signed-in account's own details, for the account page (owner or client).
export const account = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireSignedIn(ctx);
    return { email: me.email, name: me.name, kind: me.kind };
  },
});

// ---------- Phase 1 (Oct 29): a client's people, the client page and the Clients list ----------
// Each person has a role ("Signs documents" or "Contact"). Portal access comes from their invite: not invited,
// invited on a date, or active once they've made an account.

type Access = { state: "none" } | { state: "invited"; at: number; declined?: boolean } | { state: "active"; since: number; lastSignInAt: number | null };

export async function accessOf(ctx: Pick<QueryCtx, "db">, email: string): Promise<Access> {
  return await accessBy(ctx, (await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", email)).collect()).find((i) => !i.revokedAt));
}
async function accessBy(ctx: Pick<QueryCtx, "db">, inv: Doc<"invites"> | undefined): Promise<Access> {
  if (!inv) return { state: "none" };
  // Review (Oct 29): only this invite's own account; never another business's user found by email.
  const user = inv.userId ? await ctx.db.get(inv.userId) : null;
  if (inv.acceptedAt || user) return { state: "active", since: inv.acceptedAt ?? inv.createdAt, lastSignInAt: (user?.lastSignInAt as number | undefined) ?? null };
  return { state: "invited", at: inv.createdAt, ...(inv.declinedAt ? { declined: true } : {}) };
}

const roleArg = v.union(v.literal("signer"), v.literal("contact"));

export const people = query({
  args: { clientId: v.id("clients") },
  handler: async (ctx, { clientId }) => {
    await requireAll(ctx, "clients");
    if (!(await ctx.db.get(clientId))) return [];
    const rows = (await ctx.db.query("clientPeople").withIndex("by_client", (q) => q.eq("clientId", clientId)).collect()).filter((p) => !p.removedAt);
    const out = [];
    for (const p of rows.sort((a, b) => a.createdAt - b.createdAt)) out.push({ _id: p._id, email: p.email, name: p.name ?? null, role: p.role, access: await accessOf(ctx, p.email) });
    return out;
  },
});

export const addPerson = mutation({
  args: { clientId: v.id("clients"), email: v.string(), name: v.optional(v.string()), role: roleArg },
  handler: async (ctx, a) => {
    await requireAll(ctx, "clients");
    if (!(await ctx.db.get(a.clientId))) throw new ConvexError("That client isn't here.");
    const email = cleanEmail(a.email);
    if (!valid(email)) throw new ConvexError("Enter a valid email.");
    if (isPlatformAdmin(email)) throw new ConvexError("That's the platform admin's email.");
    const name = a.name?.trim().replace(/\s+/g, " ").slice(0, 60) || undefined;
    const same = (await ctx.db.query("clientPeople").withIndex("by_client", (q) => q.eq("clientId", a.clientId)).collect()).find((p) => p.email === email);
    if (same && !same.removedAt) throw new ConvexError("That person is already on this client.");
    if (same) { await ctx.db.patch(same._id, { removedAt: undefined, name: name ?? same.name, role: a.role }); return same._id; }
    return await ctx.db.insert("clientPeople", { clientId: a.clientId, email, role: a.role, createdAt: Date.now(), ...(name ? { name } : {}) });
  },
});

export const updatePerson = mutation({
  args: { personId: v.id("clientPeople"), name: v.optional(v.string()), role: v.optional(roleArg) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "clients");
    const p = await ctx.db.get(a.personId);
    if (!p || p.removedAt) throw new ConvexError("That person isn't here.");
    const patch: Record<string, unknown> = {};
    if (a.name !== undefined) patch.name = a.name.trim().replace(/\s+/g, " ").slice(0, 60) || undefined;
    if (a.role) patch.role = a.role;
    await ctx.db.patch(a.personId, patch as never);
    return null;
  },
});

/** Takes the person off this client. Their portal access is separate (revoke the invite in Settings › Clients). */
export const removePerson = mutation({ whenReadOnly: true,
  args: { personId: v.id("clientPeople") },
  handler: async (ctx, { personId }) => {
    await requireAll(ctx, "clients");
    const p = await ctx.db.get(personId);
    if (!p || p.removedAt) return null;
    await ctx.db.patch(personId, { removedAt: Date.now() });
    return null;
  },
});

/** "Invite to the portal" / "Resend invite": makes (or keeps) their invite and emails them the invite. */
export const invitePerson = mutation({
  args: { personId: v.id("clientPeople") },
  handler: async (ctx, { personId }) => {
    await requireAll(ctx, "clients");
    const p = await ctx.db.get(personId);
    if (!p || p.removedAt) throw new ConvexError("That person isn't here.");
    await refuseOverEmails(ctx, businessInScope(ctx)); // MT4
    const r = await ensureInvite(ctx, p.email, p.name);
    await audit(ctx, { kind: "sent", text: `sent a portal invite to ${p.name ?? p.email}`, where: "Clients", link: `/clients/${p.clientId}` });
    // Phase 1 step 5: the invite email (one per press; a second press within a minute doesn't send another).
    await inviteCap(ctx, businessInScope(ctx) ?? "default", r.email); // Phase 7 reviews (M4)
    await ctx.scheduler.runAfter(0, internal.emails.portalInvite, { email: r.email, sendKey: String(Math.floor(Date.now() / 60_000)) });
    return { already: r.already, emailed: true };
  },
});

/** The client page (P1 / Owner / Client page): who they are, their people, projects, what's shared with them (each
 *  version they can see, with Not watched / {n} notes / Approved), their documents and Inbox counts. */
export const page = query({
  args: { clientId: v.string() }, // a string, so a mistyped address shows "isn't here" rather than an error
  handler: async (ctx, a) => {
    await requireAll(ctx, "clients");
    const clientId = ctx.db.normalizeId("clients", a.clientId);
    const client = clientId ? await ctx.db.get(clientId) : null;
    if (!client || !clientId) return null;
    const people = (await ctx.db.query("clientPeople").withIndex("by_client", (q) => q.eq("clientId", clientId)).collect()).filter((p) => !p.removedAt);
    const projects = (await ctx.db.query("projects").collect()).filter((p) => p.clientId === clientId);
    const projectIds = new Set(projects.map((p) => p._id as string));
    const videos = (await ctx.db.query("videos").collect()).filter((x) => projectIds.has(x.projectId));
    const videoIds = new Set(videos.map((x) => x._id as string));
    const shares = (await ctx.db.query("shares").collect()).filter((s) =>
      (s.kind === "client" && s.clientId === clientId) || (s.kind === "project" && !!s.projectId && projectIds.has(s.projectId)) || (s.kind === "video" && !!s.videoId && videoIds.has(s.videoId)));
    const emails = new Set(people.map((p) => p.email));
    const now = Date.now();

    // Versions per video, ready only, newest first.
    const versionsOf = new Map<string, Doc<"versions">[]>();
    for (const x of videos) versionsOf.set(x._id, (await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", x._id)).collect()).filter((r) => r.status === "ready").sort((a, b) => b.number - a.number));

    const projectRows = [];
    for (const p of projects.sort((a, b) => b.createdAt - a.createdAt)) {
      const mine = videos.filter((x) => x.projectId === p._id);
      const latest = mine.map((x) => versionsOf.get(x._id)?.[0]).filter(Boolean).sort((a, b) => b!.createdAt - a!.createdAt)[0];
      projectRows.push({
        _id: p._id, name: p.name, jobNumber: p.jobNumber ?? null, videos: mine.length,
        updatedAt: Math.max(p.createdAt, ...mine.map((x) => x.updatedAt)), thumbUrl: latest ? (await signStillUrl(latest.posterUrl)) ?? (await signedThumbUrl(latest)) : null,
        shared: shares.some((s) => !s.offAt && (s.kind === "client" || (s.kind === "project" && s.projectId === p._id) || (s.kind === "video" && mine.some((x) => x._id === s.videoId)))),
      });
    }

    // What's shared with them: each version a live share lets them see.
    const live = shares.filter((s) => !s.offAt && !(s.expiresAt && s.expiresAt < now));
    const seen = new Map<string, { share: (typeof shares)[number]; at: number }>();
    for (const s of live) {
      const covered = videos.filter((x) => s.kind === "client" || (s.kind === "project" ? x.projectId === s.projectId : x._id === s.videoId));
      for (const x of covered) {
        const vs = versionsOf.get(x._id) ?? [];
        for (const r of s.allVersions ? vs : vs.slice(0, 1)) {
          const at = Math.max(s.createdAt, r.createdAt);
          const cur = seen.get(r._id);
          if (!cur || at < cur.at) seen.set(r._id, { share: s, at });
        }
      }
    }
    const shared = [];
    for (const [versionId, { at, share }] of seen) {
      const r = (await ctx.db.get(versionId as Id<"versions">))!;
      const x = videos.find((y) => y._id === r.videoId)!;
      const approved = (await ctx.db.query("clientApprovals").withIndex("by_version_user", (q) => q.eq("versionId", r._id)).collect()).length > 0;
      const notes = (await ctx.db.query("notes").withIndex("by_version", (q) => q.eq("versionId", r._id)).collect()).filter((n) => n.authorKind === "client" || n.authorKind === "guest" || (!!n.shareId && n.authorKind !== "owner")).length;
      const watched = (await ctx.db.query("views").withIndex("by_version", (q) => q.eq("versionId", r._id)).collect()).some((w) => w.kind !== "owner");
      shared.push({
        videoId: x._id, projectId: x.projectId, versionId: r._id, token: share.token, invited: share.who === "invited", number: r.number, title: x.title, fileName: r.fileName ?? null, sharedAt: at,
        thumbUrl: (await signStillUrl(r.posterUrl)) ?? (await signedThumbUrl(r)), state: approved ? "approved" : notes ? "notes" : watched ? "watched" : "not_watched", notes,
      } as const);
    }
    shared.sort((a, b) => b.sharedAt - a.sharedAt || b.number - a.number);

    // Their documents: anything sent through Sign to one of their people.
    const docs = new Map<string, { _id: Id<"wsDocuments">; number: number; label: string; title: string; status: string; sentAt: number | null; completedAt: number | null; voidedAt: number | null; waitingOn: string[] }>();
    for (const e of emails) {
      for (const sg of await ctx.db.query("wsSignings").withIndex("by_email", (q) => q.eq("email", e)).collect()) {
        const d = await ctx.db.get(sg.documentId);
        if (!d || docs.has(d._id) || d.status === "draft" || d.status === "approved") continue;
        const all = (await ctx.db.query("wsSignings").withIndex("by_document", (q) => q.eq("documentId", d._id)).collect()).filter((x) => x.versionNumber === d.sentVersion);
        docs.set(d._id, {
          _id: d._id, number: d.number, label: docLabel(d.number), title: d.title, status: d.status, sentAt: d.sentAt ?? null, completedAt: d.completedAt ?? null, voidedAt: d.voidedAt ?? null,
          waitingOn: d.status === "sent" ? all.filter((x) => x.status === "sent" && emails.has(x.email)).map((x) => x.name) : [],
        });
      }
    }
    const items = await ctx.db.query("inboxItems").withIndex("by_client", (q) => q.eq("clientId", clientId)).collect();
    return {
      client: { _id: client._id, name: client.name, picture: await clientPicture(ctx, client), about: client.about ?? [] }, // Dec 17: logo + About
      // Dec 9: billing details (theirs from onboarding, or typed here); an invoice draft's bill-to starts from them.
      billing: { name: client.billing?.name ?? null, email: client.billing?.email ?? null, address: client.billing?.address ?? null, phone: client.billing?.phone ?? null },
      settings: await (async () => { const b = client.businessId ? await ctx.db.get(client.businessId) : null; return { rounds: client.rounds ?? null, watermarkOff: !!client.watermarkOff, businessRounds: b?.roundsDefault ?? 2, businessRoundsOff: !!b?.roundsOff }; })(),
      people: await Promise.all(people.sort((a, b) => a.createdAt - b.createdAt).map(async (p) => ({ _id: p._id, email: p.email, name: p.name ?? null, role: p.role, access: await accessOf(ctx, p.email) }))),
      projects: projectRows,
      shares: shares.map((s) => ({ _id: s._id, kind: s.kind, who: s.who, access: s.access, off: !!s.offAt, expiresAt: s.expiresAt ?? null })),
      shared,
      documents: [...docs.values()].sort((a, b) => (b.sentAt ?? 0) - (a.sentAt ?? 0)),
      inbox: { items: items.length, unread: items.filter((i) => !i.readAt).length },
    };
  },
});

/** Phase 2 Part A: a client's rounds per video (null: the business's) and whether their review copies skip the
 *  watermark (D24: watermarked unless switched off here). */
export const setSettings = mutation({
  args: { clientId: v.string(), rounds: v.optional(v.union(v.number(), v.null())), watermarkOff: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "clients");
    const id = ctx.db.normalizeId("clients", a.clientId);
    const c = id ? await ctx.db.get(id) : null;
    if (!c) throw new ConvexError("This client doesn't exist any more.");
    const patch: Partial<Doc<"clients">> = {};
    if (a.rounds !== undefined) patch.rounds = a.rounds === null ? undefined : clampRounds(a.rounds); // 0 = no rounds for this client
    if (a.watermarkOff !== undefined) patch.watermarkOff = a.watermarkOff || undefined;
    await ctx.db.patch(c._id, patch);
    return null;
  },
});

/** Dec 9 (Heston): a client's billing details, set from their page: who invoices are made out to, the billing email,
 *  the address (its lines kept) and a phone. An invoice draft's bill-to starts from them; invoices already made keep
 *  what they were made with. null clears a field. */
export const setBilling = mutation({
  args: { clientId: v.string(), name: v.optional(v.union(v.string(), v.null())), email: v.optional(v.union(v.string(), v.null())), address: v.optional(v.union(v.string(), v.null())), phone: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "clients");
    const id = ctx.db.normalizeId("clients", a.clientId);
    const c = id ? await ctx.db.get(id) : null;
    if (!c) throw new ConvexError("This client doesn't exist any more.");
    const next: NonNullable<Doc<"clients">["billing"]> = { ...(c.billing ?? {}) };
    const put = (k: "name" | "email" | "address" | "phone", val: string) => { if (val) next[k] = val; else delete next[k]; };
    if (a.name !== undefined) put("name", (a.name ?? "").replace(/\s+/g, " ").trim().slice(0, 120));
    if (a.email !== undefined) {
      const email = (a.email ?? "").trim().toLowerCase();
      if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) throw new ConvexError("The billing email doesn't look right."); // review L5: never cut to fit
      put("email", email);
    }
    if (a.address !== undefined) { const bad = addressError(a.address); if (bad) throw new ConvexError(bad); put("address", cleanAddress(a.address)); }
    if (a.phone !== undefined) put("phone", cleanPhone(a.phone));
    await ctx.db.patch(c._id, { billing: Object.keys(next).length ? next : undefined });
    await audit(ctx, { kind: "settings", text: `changed ${c.name}'s billing details`, where: "Clients", link: `/clients/${c._id}` });
    return null;
  },
});

/** "{n} to sign · {n} to review": documents waiting on one of their people's signature, and cuts (each video's
 *  latest ready version) that nobody outside the business has watched yet. */
async function waitingFor(ctx: Pick<QueryCtx, "db">, rows: { people: number; projects: number }) {
  const now = Date.now();
  const signingsOf = await belonging(ctx, "wsSignings", "by_email", "email", rows.people, { index: "by_status", field: "status", is: "sent" });
  const videosOf = await belonging(ctx, "videos", "by_project", "projectId", rows.projects);
  const versionsOf = await belonging(ctx, "versions", "by_video", "videoId", rows.projects);
  const doc = (await recalling(ctx, [], 0)).db;
  // Review (Oct 29): only cuts a live share actually shows this client.
  const live = { client: new Set<string>(), project: new Set<string>(), video: new Set<string>() };
  for (const s of await ctx.db.query("shares").collect()) {
    if (s.offAt || (s.expiresAt && s.expiresAt < now)) continue;
    const of = s.kind === "client" ? s.clientId : s.kind === "project" ? s.projectId : s.videoId;
    if (of) live[s.kind].add(of);
  }
  return async (clientId: Id<"clients">, emails: string[], projectIds: Id<"projects">[]) => {
    const seenDocs = new Set<string>();
    for (const e of emails) for (const s of await signingsOf(e)) {
      if (s.status !== "sent" || seenDocs.has(s.documentId)) continue;
      const d = await doc.get(s.documentId);
      if (d && d.status === "sent" && d.sentVersion === s.versionNumber && !(d.expiresAt && d.expiresAt < now)) seenDocs.add(s.documentId);
    }
    let toReview = 0;
    for (const pid of projectIds) for (const vid of await videosOf(pid)) {
      if (!live.client.has(clientId) && !live.project.has(vid.projectId) && !live.video.has(vid._id)) continue;
      const latest = (await versionsOf(vid._id)).filter((x) => x.status === "ready").sort((a, b) => b.number - a.number)[0];
      if (!latest) continue;
      if (!(await ctx.db.query("views").withIndex("by_version", (q) => q.eq("versionId", latest._id)).filter((q) => q.neq(q.field("kind"), "owner")).first())) toReview++;
    }
    return { toSign: seenDocs.size, toReview };
  };
}

/**
 * D247 (Heston, Dec 6): the side menu's Clients tree, client › project. Every client A–Z with its projects' names (the
 * most recently worked on first). For the owner or a team member with Clients on; the projects come along only for
 * someone who may open a project page (Projects on), so the menu never lists a page it would then refuse.
 */
export const menu = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireAll(ctx, "clients"); // refuses an Editor, so a team member here sees every project their Projects switch opens
    // D248: a project marked done leaves the menu (it's still under Done in Manager › Projects).
    const seeProjects = !me.team || me.team.perms.projects;
    const open = grouped((seeProjects ? await ctx.db.query("projects").collect() : []).filter((p) => !p.doneAt), (p) => p.clientId);
    return (await Promise.all((await ctx.db.query("clients").collect()).map(async (c) => ({
      _id: c._id, name: c.name, picture: await clientPicture(ctx, c), // Dec 17: their logo in place of the initials
      projects: (open.get(c._id) ?? []).sort((a, b) => (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt)).map((p) => ({ _id: p._id, label: projectLabel(p) })),
    })))).sort((a, b) => a.name.localeCompare(b.name));
  },
});

/** The Clients list: each client with its people and what's going on. */
export const directory = query({
  args: {},
  handler: async (ctx) => {
    await requireAll(ctx, "clients");
    const clients = await ctx.db.query("clients").collect();
    const people = (await ctx.db.query("clientPeople").collect()).filter((p) => !p.removedAt);
    const projects = await ctx.db.query("projects").collect();
    // MT2: each table once for the whole list, then shared out by client.
    const peopleOf = new Map<string, string[]>(), projectsOf = new Map<string, Id<"projects">[]>();
    for (const p of people) peopleOf.set(p.clientId, [...(peopleOf.get(p.clientId) ?? []), p.email]);
    for (const p of projects) if (p.clientId) projectsOf.set(p.clientId, [...(projectsOf.get(p.clientId) ?? []), p._id]);
    const invitesOf = await belonging(ctx, "invites", "by_email", "email", people.length);
    const waiting = await waitingFor(ctx, { people: people.length, projects: projects.length });
    const out = [];
    for (const c of clients) {
      const mine = peopleOf.get(c._id) ?? [], theirs = projectsOf.get(c._id) ?? [];
      let active = 0;
      for (const e of mine) {
        const inv = (await invitesOf(e)).find((i) => !i.revokedAt);
        if (inv?.acceptedAt || (await accessBy(ctx, inv)).state === "active") active++; // MT2: accepted says it already, without reading the login
      }
      const w = await waiting(c._id, mine, theirs);
      out.push({ _id: c._id, name: c.name, picture: await clientPicture(ctx, c), people: mine.length, active, projects: theirs.length, fromProjects: !!c.fromProjects, toSign: w.toSign, toReview: w.toReview });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  },
});

/** Dec 17 (Heston): the client's About, written under their name like a project's notes (text, headings, checklists).
 *  The owner's and team's own; never shown to the client. */
export const setAbout = mutation({
  args: { clientId: v.id("clients"), blocks: noteBlocksV },
  handler: async (ctx, a) => {
    await requireAll(ctx, "clients");
    const c = await ctx.db.get(a.clientId);
    if (!c) throw new ConvexError("That client isn't here.");
    await ctx.db.patch(c._id, { about: cleanBlocks(a.blocks) });
    return null;
  },
});
