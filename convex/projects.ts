// Phase 2 Part A (Oct 29): the project hub. One page per job: its stage (the Wrangler Way, Discovery → Delivery),
// next step, key dates, cuts with their revision rounds, the client's documents, and the final files.
//
// Owner functions use requireMe; the database guard (lib/functions) keeps them to the owner's business.
// Clients see a project only when one of their live share invites covers it (the same rule as Review), and the
// final files only once the owner (or, in Part B, a paid final invoice) unlocks them, until the links expire.
import { internalQuery, mutation, query } from "./lib/functions";
import { action } from "./_generated/server";
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireAll, requireFor, requireMe, requireProject, requireSignedIn } from "./lib/access";
import { clampRounds, roundOf, roundsFor } from "./lib/rounds";
import { postToInbox, businessOf, hasAccess } from "./lib/inbox";
import { coveredProjects, coveredVideos, coversProject, sameBusiness, shareState } from "./lib/shareAccess";
import { downloadInfo, signedThumbUrl, signStillUrl } from "./lib/media";
import { resolveDownload } from "./library";
import { docLabel } from "./lib/wsLayout";
import { crmProject } from "./crm";
import { deliveredBefore, offerOnDelivery } from "./footage";
import { cutStillThere, fileStillThere } from "./lib/audience";
import { cleanBlocks } from "./lib/profiles";
import { TIME } from "./lib/tasks";
import { arm } from "./lib/taskTime";
import { clientDates, myDates, saveDates } from "./lib/dateReminders";

export const STAGES = ["discovery", "strategy", "production", "polish", "delivery"] as const;
export type Stage = (typeof STAGES)[number];
const stageArg = v.union(v.literal("discovery"), v.literal("strategy"), v.literal("production"), v.literal("polish"), v.literal("delivery"));
export const stageName = (s: Stage) => s[0].toUpperCase() + s.slice(1);
const DAY = 86_400_000;
const LINK_DAYS = 7;
const label = (p: { name: string; jobNumber?: string }) => (p.jobNumber ? `${p.jobNumber} ${p.name}` : p.name);

function deliveryState(p: Doc<"projects">, now = Date.now()) {
  const linkDays = p.deliveryLinkDays ?? LINK_DAYS;
  const unlockedAt = p.deliveryUnlockedAt ?? null;
  const expiresAt = unlockedAt ? unlockedAt + linkDays * DAY : null;
  return { unlockedAt, linkDays, expiresAt, open: !!unlockedAt && !!expiresAt && expiresAt > now };
}

async function ownedProject(ctx: QueryCtx | MutationCtx, raw: string) {
  const id = ctx.db.normalizeId("projects", raw);
  const p = id ? await ctx.db.get(id) : null;
  if (!p) throw new ConvexError("This project doesn't exist any more.");
  return p;
}

/** Who hears about this project (stage moves, final files): the invited members of live project or client shares that
 *  cover it, with a live invite in its business. The same people who can open its project page (myProjects). */
export async function portalPeople(ctx: QueryCtx | MutationCtx, p: Doc<"projects">) {
  const biz = await businessOf(ctx, p);
  const now = biz ? await ctx.db.get(p._id) : null; // as it is now: a caller may have just moved it to another client
  return biz && now ? await (await portalPeopleOf(ctx, biz))(now) : [];
}
/** The same for many projects of one business: its shares, and each one's people, are read once (MT2). */
export async function portalPeopleOf(ctx: QueryCtx | MutationCtx, biz: Id<"businesses">) {
  const on = await invitedPeople(ctx, biz);
  return (p: Doc<"projects">) => on((s) => coversProject(s, p));
}
/** The people on a business's live project and client shares (with a live invite), for the shares asked about. */
export async function invitedPeople(ctx: QueryCtx | MutationCtx, biz: Id<"businesses">) {
  const shares = (await ctx.db.query("shares").withIndex("by_business", (q) => q.eq("businessId", biz)).collect()).filter((s) => s.who === "invited" && s.kind !== "video" && !shareState(s));
  const known = new Map<string, string[]>();
  return async (which: (s: Doc<"shares">) => boolean) => {
    const seen = new Set<string>();
    const out: Array<{ email: string }> = [];
    for (const s of shares) {
      if (!which(s)) continue;
      let emails = known.get(s._id);
      if (!emails) {
        emails = [];
        for (const m of await ctx.db.query("shareMembers").withIndex("by_share", (q) => q.eq("shareId", s._id)).collect()) if (await hasAccess(ctx, biz, m.email)) emails.push(m.email);
        known.set(s._id, emails);
      }
      for (const email of emails) if (!seen.has(email.toLowerCase())) { seen.add(email.toLowerCase()); out.push({ email }); }
    }
    return out;
  };
}

export async function clientDocs(ctx: QueryCtx | MutationCtx, emails: Set<string>, businessId: Id<"businesses"> | undefined) {
  const docs = new Map<string, { _id: Id<"wsDocuments">; label: string; title: string; status: string; sentAt: number | null; completedAt: number | null }>();
  for (const e of emails) {
    for (const sg of await ctx.db.query("wsSignings").withIndex("by_email", (q) => q.eq("email", e)).collect()) {
      const d = await ctx.db.get(sg.documentId);
      if (!d || docs.has(d._id) || (businessId && d.businessId !== businessId) || d.status === "draft" || d.status === "approved" || d.hiddenAt) continue;
      docs.set(d._id, { _id: d._id, label: docLabel(d.number), title: d.title, status: d.status, sentAt: d.sentAt ?? null, completedAt: d.completedAt ?? null });
    }
  }
  return [...docs.values()].sort((a, b) => (b.sentAt ?? 0) - (a.sentAt ?? 0));
}

async function filesOf(ctx: QueryCtx | MutationCtx, projectId: Id<"projects">) {
  const rows = await ctx.db.query("deliveryFiles").withIndex("by_project", (q) => q.eq("projectId", projectId)).collect();
  return rows.map((f) => ({ _id: f._id, name: f.name, size: f.size ?? null, kind: f.kind, note: f.note ?? null }));
}

// ---------- owner ----------

/** The owner's project page. */
export const page = query({
  args: { projectId: v.string() },
  handler: async (ctx, { projectId }) => {
    const me = await requireMe(ctx, "projects");
    const id = ctx.db.normalizeId("projects", projectId);
    const p = id ? await ctx.db.get(id) : null;
    if (!p) return null;
    await requireProject(ctx, me, p._id); // Phase 5e: an Editor's assigned projects only
    const client = p.clientId ? await ctx.db.get(p.clientId) : null;
    const r = await roundsFor(ctx, p);
    const videos = [];
    for (const vid of await ctx.db.query("videos").withIndex("by_project", (q) => q.eq("projectId", p._id)).collect()) {
      const vs = (await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", vid._id)).collect()).sort((a, b) => b.number - a.number);
      const latest = vs[0] ?? null;
      const open = latest ? (await ctx.db.query("notes").withIndex("by_version", (q) => q.eq("versionId", latest._id)).collect()).filter((n) => n.status === "open").length : 0;
      videos.push({
        _id: vid._id, number: vid.number ?? null, title: vid.title, updatedAt: vid.updatedAt,
        latest: latest && { versionId: latest._id, number: latest.number, status: latest.status, versions: vs.length },
        round: latest && !r.off ? roundOf(latest.number, r.included) : null,
        openNotes: open, final: vid.final ? { version: vid.final.version } : null,
        thumbUrl: latest ? (await signStillUrl(latest.posterUrl)) ?? (await signedThumbUrl(latest)) : null,
      });
    }
    videos.sort((a, b) => b.updatedAt - a.updatedAt);
    const people = p.clientId ? (await ctx.db.query("clientPeople").withIndex("by_client", (q) => q.eq("clientId", p.clientId!)).collect()).filter((x) => !x.removedAt) : [];
    return {
      _id: p._id, name: p.name, jobNumber: p.jobNumber ?? null, label: label(p),
      client: client ? { _id: client._id, name: client.name, watermarkOff: !!client.watermarkOff } : null,
      stage: (p.stage ?? "discovery") as Stage, nextStep: p.nextStep ?? null, description: p.description ?? null, notes: p.notes ?? [], keyDates: myDates(p, me.userId), doneAt: p.doneAt ?? null, doneBy: p.doneBy ?? null,
      rounds: { included: r.included, off: r.off, from: r.from, project: p.rounds ?? null, client: r.clientRounds, business: r.businessRounds, businessOff: r.businessOff },
      videos,
      documents: await clientDocs(ctx, new Set(people.map((x) => x.email)), p.businessId),
      people: people.map((x) => ({ _id: x._id, name: x.name ?? null, email: x.email, role: x.role })),
      delivery: { ...deliveryState(p), files: await filesOf(ctx, p._id) },
      dropbox: !!p.dropboxFolder,
    };
  },
});

/** D248 (Heston, Dec 8: "Make a finished state"): Mark done, or open it again. A done project leaves the Clients menu
 *  and the Active list; its stage, cuts, documents, invoices and the client's own view stay exactly as they are. */
export const setDone = mutation({
  args: { projectId: v.string(), done: v.boolean() },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "projects"); // not an Editor
    const p = await ownedProject(ctx, a.projectId);
    const now = Date.now();
    if (a.done === !!p.doneAt) return null;
    await ctx.db.patch(p._id, a.done ? { doneAt: now, doneBy: me.name?.trim() || me.email, updatedAt: now } : { doneAt: undefined, doneBy: undefined, updatedAt: now });
    return null;
  },
});

/** Move the stage; optionally tell the client's people in their Inbox (with an optional note). */
export const setStage = mutation({
  args: { projectId: v.string(), stage: stageArg, post: v.boolean(), note: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects"); // Phase 5e: not an Editor
    const p = await ownedProject(ctx, a.projectId);
    const now = Date.now();
    await ctx.db.patch(p._id, { stage: a.stage, updatedAt: now });
    if (["production", "polish", "delivery"].includes(a.stage)) await crmProject(ctx, p._id, "in_production", `project stage: ${a.stage}`); // Phase 3
    let posted = 0;
    if (a.post) {
      const biz = await businessOf(ctx, p);
      const note = (a.note ?? "").trim().slice(0, 400);
      if (biz) for (const person of await portalPeople(ctx, p)) {
        if (await postToInbox(ctx, {
          businessId: biz, clientId: p.clientId, email: person.email, kind: "stage", title: `Stage moved to ${stageName(a.stage)}`,
          text: note || label(p), link: `/projects/${p._id}`, linkLabel: "Open project", source: { module: "projects", id: p._id }, key: `stage:${p._id}:${a.stage}:${now}`,
        })) posted++;
      }
    }
    return { posted };
  },
});

export const setNextStep = mutation({
  args: { projectId: v.string(), text: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects"); // Phase 5e: not an Editor
    const p = await ownedProject(ctx, a.projectId);
    const t = a.text.trim().replace(/\s+/g, " ");
    if (t.length > 200) throw new ConvexError("Keep the next step under 200 characters.");
    await ctx.db.patch(p._id, { nextStep: t || undefined, updatedAt: Date.now() });
    return null;
  },
});

/** D248 step 6 (Dec 14): the line under the project's title on its page. The team's own. */
export const setDescription = mutation({
  args: { projectId: v.string(), text: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects"); // not an Editor
    const p = await ownedProject(ctx, a.projectId);
    const t = a.text.replace(/\s+/g, " ").trim();
    if (t.length > 400) throw new ConvexError("Keep the description under 400 characters.");
    await ctx.db.patch(p._id, { description: t || undefined, updatedAt: Date.now() });
    return null;
  },
});

/** D248 step 6 (Dec 14, Heston: "notes with headings and checklists"): the project page's notes. The team's own. */
export const setNotes = mutation({
  args: { projectId: v.string(), blocks: v.array(v.object({ id: v.string(), type: v.union(v.literal("text"), v.literal("h"), v.literal("check")), text: v.string(), done: v.optional(v.boolean()) })) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects"); // not an Editor
    const p = await ownedProject(ctx, a.projectId);
    await ctx.db.patch(p._id, { notes: cleanBlocks(a.blocks), updatedAt: Date.now() }); // an empty page of notes is no notes
    return null;
  },
});

export const setKeyDates = mutation({
  args: { projectId: v.string(), dates: v.array(v.object({
    id: v.optional(v.union(v.string(), v.null())),   // as the page was given it (null: none)
    label: v.string(), date: v.string(),
    time: v.optional(v.union(v.string(), v.null())), // C-091: "14:00", Central; left out: as it was
    before: v.optional(v.array(v.number())),         // the caller's own reminders: 15, 30 or 60 minutes before
  })) },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "projects"); // Phase 5e: not an Editor
    const p = await ownedProject(ctx, a.projectId);
    if (a.dates.length > 12) throw new ConvexError("Up to 12 key dates.");
    const dates = [];
    for (const d of a.dates) {
      const l = d.label.trim().replace(/\s+/g, " ").slice(0, 40);
      if (!l && !d.date) continue;
      if (!l) throw new ConvexError("Each date needs a name.");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date) || Number.isNaN(Date.parse(d.date))) throw new ConvexError(`Pick a date for "${l}".`);
      if (d.time && !TIME.test(d.time)) throw new ConvexError(`Pick a time for "${l}".`);
      dates.push({ id: d.id, label: l, date: d.date, time: d.time, before: d.before });
    }
    const saved = saveDates(p, me.userId, dates);
    await ctx.db.patch(p._id, { ...saved, updatedAt: Date.now() });
    await arm(ctx, saved.remindAt, p.remindAt);
    await ctx.scheduler.runAfter(0, internal.calendarSync.pushDates, {}); // Phase 5b step 5: edit dates go to Google (portal → Google only)
    return null;
  },
});

/** Rounds per video on this project; null goes back to the client's (or the business's) setting. */
export const setRounds = mutation({
  args: { projectId: v.string(), rounds: v.union(v.number(), v.null()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects"); // Phase 5e: not an Editor
    const p = await ownedProject(ctx, a.projectId);
    await ctx.db.patch(p._id, { rounds: a.rounds === null ? undefined : clampRounds(a.rounds), updatedAt: Date.now() });
    return null;
  },
});

/** The rounds a new version would be on, for the upload's change-order prompt. */
export const nextRound = query({
  args: { videoId: v.id("videos") },
  handler: async (ctx, { videoId }) => {
    await requireFor(ctx, ["projects", "review"], videoId);
    const vid = await ctx.db.get(videoId);
    if (!vid) return null;
    const p = await ctx.db.get(vid.projectId);
    const r = await roundsFor(ctx, p);
    const vs = await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", videoId)).collect();
    const next = vs.reduce((m, x) => Math.max(m, x.number), 0) + 1;
    const client = p?.clientId ? await ctx.db.get(p.clientId) : null;
    return { next, included: r.included, over: !r.off && next > r.included, project: p ? label(p) : null, projectId: p?._id ?? null, client: client?.name ?? null, video: vid.title };
  },
});

// ---------- final files ----------

export const addDeliveryFile = mutation({
  args: {
    projectId: v.string(),
    file: v.union(
      v.object({ kind: v.literal("dropbox"), path: v.string(), name: v.string(), size: v.optional(v.number()) }),
      v.object({ kind: v.literal("version"), versionId: v.id("versions") }),
    ),
  },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects");
    const p = await ownedProject(ctx, a.projectId);
    const existing = await ctx.db.query("deliveryFiles").withIndex("by_project", (q) => q.eq("projectId", p._id)).collect();
    if (existing.length >= 50) throw new ConvexError("Up to 50 final files per project.");
    if (a.file.kind === "dropbox") {
      const path = a.file.path.trim().toLowerCase();
      if (!path.startsWith("/") || path.includes("..")) throw new ConvexError("That isn't a Dropbox path.");
      if (existing.some((f) => f.dropboxPath === path)) return null;
      await ctx.db.insert("deliveryFiles", { projectId: p._id, kind: "dropbox", dropboxPath: path, name: a.file.name.slice(0, 200), size: a.file.size, note: "Dropbox", createdAt: Date.now() });
    } else {
      const ver = await ctx.db.get(a.file.versionId);
      const vid = ver ? await ctx.db.get(ver.videoId) : null;
      if (!ver || !vid || vid.projectId !== p._id) throw new ConvexError("That version isn't in this project.");
      if (existing.some((f) => f.versionId === ver._id)) return null;
      const name = `${vid.number ? String(vid.number).padStart(5, "0") + "_" : ""}${(vid.shortTitle || vid.title).replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "")}_v${ver.number}.mp4`;
      await ctx.db.insert("deliveryFiles", { projectId: p._id, kind: "version", versionId: ver._id, name, size: ver.fileSize, note: "From the site", createdAt: Date.now() });
    }
    await ctx.db.patch(p._id, { updatedAt: Date.now() });
    return null;
  },
});

export const removeDeliveryFile = mutation({
  args: { fileId: v.id("deliveryFiles") },
  handler: async (ctx, { fileId }) => {
    await requireAll(ctx, "projects");
    const f = await ctx.db.get(fileId);
    if (f) await ctx.db.delete(f._id);
    return null;
  },
});

/** Unlock or lock the final files by hand (Part B unlocks them when the final invoice is paid), or change how long
 *  the links last. Unlocking tells the client's people ("Final files ready"). */
export const setDelivery = mutation({
  args: { projectId: v.string(), unlocked: v.optional(v.boolean()), linkDays: v.optional(v.number()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects"); // Phase 5e: not an Editor
    const p = await ownedProject(ctx, a.projectId);
    const patch: Partial<Doc<"projects">> = { updatedAt: Date.now() };
    if (a.linkDays !== undefined) patch.deliveryLinkDays = Math.max(1, Math.min(90, Math.round(a.linkDays)));
    let posted = 0;
    // D142 (review M1): locking again keeps the fact that the files were opened, so a later Unlock offers no storage.
    if (a.unlocked === false) { patch.deliveryUnlockedAt = undefined; if (p.deliveryUnlockedAt && !p.deliveryFirstOpenedAt) patch.deliveryFirstOpenedAt = p.deliveryUnlockedAt; }
    if (a.unlocked === true) {
      const files = await ctx.db.query("deliveryFiles").withIndex("by_project", (q) => q.eq("projectId", p._id)).first();
      if (!files) throw new ConvexError("Add the final files first.");
    }
    await ctx.db.patch(p._id, patch);
    if (a.unlocked === true) posted = (await openDelivery(ctx, p)) ?? 0;
    return { posted };
  },
});

/** Opens the final files for the client (the owner's Unlock, or a paid final invoice): the links start now, and the
 *  project's people get "Final files ready". Returns how many were told, or null when there are no files to open. */
export async function openDelivery(ctx: MutationCtx, p: Doc<"projects">): Promise<number | null> {
  const files = await ctx.db.query("deliveryFiles").withIndex("by_project", (q) => q.eq("projectId", p._id)).first();
  if (!files) return null;
  const now = Date.now();
  // Phase 5 (D142, review M1): only a project's very first opening offers raw footage storage. Earlier openings are
  // known from the never-cleared deliveryFirstOpenedAt (from now on) or, for projects delivered before it existed, from
  // their "Final files ready" Inbox items or a delivered pipeline card (checked before the new items are posted below).
  const firstTime = !p.deliveryUnlockedAt && !p.deliveryFirstOpenedAt && !(await deliveredBefore(ctx, p._id));
  await ctx.db.patch(p._id, { deliveryUnlockedAt: now, ...(p.deliveryFirstOpenedAt ? {} : { deliveryFirstOpenedAt: now }), updatedAt: now });
  await crmProject(ctx, p._id, "delivered", "final files opened"); // Phase 3
  let posted = 0;
  const biz = await businessOf(ctx, p);
  if (biz) for (const person of await portalPeople(ctx, p)) {
    if (await postToInbox(ctx, {
      businessId: biz, clientId: p.clientId, email: person.email, kind: "final_files", title: "Final files ready", text: label(p),
      link: `/projects/${p._id}`, linkLabel: "Download", source: { module: "projects", id: p._id }, key: `final:${p._id}:${now}`,
    })) posted++;
  }
  await offerOnDelivery(ctx, p, firstTime); // Phase 5: "Keep your raw footage?" (D98)
  return posted;
}

/** Files in the project's Dropbox folder, to pick final files from. */
export const dropboxFiles = action({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }): Promise<{ path: string; name: string; size: number }[]> => {
    const me: { businessId: Id<"businesses"> | null } = await ctx.runQuery(internal.users.assertAllowed, { perm: ["projects"] });
    const folder: string | null = await ctx.runQuery(internal.projects.folderOf, { projectId });
    if (!folder) throw new ConvexError("This project has no Dropbox folder.");
    return await ctx.runAction(internal.dropbox.listFolder, { path: folder, ...(me.businessId ? { asBusiness: me.businessId } : {}) });
  },
});
export const folderOf = internalQuery({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => (await ctx.db.get(projectId))?.dropboxFolder ?? null,
});

// ---------- the client side ----------

/** The projects a signed-in client can see: those a live project or client share they're invited to covers. A share
 *  of one video doesn't open its project page (stage, documents, final files); it adds that video to a project page
 *  the person can already see. */
export async function myProjects(ctx: QueryCtx, email: string) {
  type Row = { project: Doc<"projects">; videos: Map<string, { video: Doc<"videos">; token: string }> };
  const out = new Map<string, Row>();
  const invites = (await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", email)).collect()).filter((i) => !i.revokedAt);
  if (!invites.length) return out;
  const live = [];
  for (const m of await ctx.db.query("shareMembers").withIndex("by_email", (q) => q.eq("email", email)).collect()) {
    const s = await ctx.db.get(m.shareId);
    if (s && !shareState(s) && invites.some((i) => sameBusiness(s, i))) live.push(s);
  }
  for (const s of live) if (s.kind !== "video") for (const p of await coveredProjects(ctx, s)) if (!out.has(p._id)) out.set(p._id, { project: p, videos: new Map() });
  for (const s of live) {
    for (const vid of await coveredVideos(ctx, s)) {
      const row = out.get(vid.projectId);
      if (row && !row.videos.has(vid._id)) row.videos.set(vid._id, { video: vid, token: s.token });
    }
  }
  return out;
}

/** The client's projects (Home's project card and the Review layer). */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireSignedIn(ctx);
    if (me.kind !== "client") return [];
    const out = [];
    for (const { project: p } of (await myProjects(ctx, me.email)).values()) {
      const biz = p.businessId ? await ctx.db.get(p.businessId) : null;
      out.push({ _id: p._id, label: label(p), stage: (p.stage ?? "discovery") as Stage, nextStep: p.nextStep ?? null, business: biz?.name ?? null, updatedAt: p.updatedAt ?? p.createdAt, delivery: deliveryState(p).open });
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  },
});

/** One project as its client sees it. */
export const forClient = query({
  args: { projectId: v.string() },
  handler: async (ctx, { projectId }) => {
    const me = await requireSignedIn(ctx);
    if (me.kind !== "client") return null;
    const id = ctx.db.normalizeId("projects", projectId);
    const row = id ? (await myProjects(ctx, me.email)).get(id) : undefined;
    if (!row) return null;
    const p = row.project;
    const r = await roundsFor(ctx, p);
    const videos = [];
    for (const { video: vid, token } of row.videos.values()) {
      const ready = (await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", vid._id)).collect()).filter((x) => x.status === "ready").sort((a, b) => b.number - a.number);
      const last = ready[0];
      if (!last) continue;
      const approved = (await ctx.db.query("clientApprovals").withIndex("by_version_user", (q) => q.eq("versionId", last._id).eq("userId", me.userId)).first()) !== null;
      videos.push({ _id: vid._id, title: vid.title, token, version: last.number, round: r.off ? null : roundOf(last.number, r.included), approved, final: !!vid.final, thumbUrl: (await signStillUrl(last.posterUrl)) ?? (await signedThumbUrl(last)), updatedAt: vid.updatedAt });
    }
    videos.sort((a, b) => b.updatedAt - a.updatedAt);
    const d = deliveryState(p);
    const biz = p.businessId ? await ctx.db.get(p.businessId) : null;
    return {
      _id: p._id, label: label(p), business: biz?.name ?? null,
      stage: (p.stage ?? "discovery") as Stage, nextStep: p.nextStep ?? null, keyDates: clientDates(p),
      rounds: r.off ? null : r.included, videos,
      documents: await clientDocs(ctx, new Set([me.email]), p.businessId),
      delivery: { open: d.open, expiresAt: d.open ? d.expiresAt : null, expired: !!d.unlockedAt && !d.open, files: d.open ? await filesOf(ctx, p._id) : [], count: (await filesOf(ctx, p._id)).length },
    };
  },
});

/** A download link for one final file: the owner any time; a client only while the files are unlocked. */
export const deliveryLink = action({
  args: { fileId: v.id("deliveryFiles") },
  handler: async (ctx, { fileId }): Promise<{ url: string; name: string; fallback?: boolean }> => {
    const f: { kind: "dropbox" | "version"; path: string | null; versionId: Id<"versions"> | null; name: string; until: number; businessId: Id<"businesses"> | null; projectId: Id<"projects">; by: { viewer: "owner" | "client"; who: string; whoKey: string } } = await ctx.runQuery(internal.projects.canDownload, { fileId });
    // Dec 14 (step 9): who asked for it, for the owner's download list. Never in the way of the download itself.
    const noted = async (name = f.name) => {
      try { await ctx.runMutation(internal.downloads.recordFinal, { projectId: f.projectId, fileKey: fileId, name, ...(f.versionId ? { versionId: f.versionId } : {}), ...f.by }); }
      catch (e) { console.error("download not recorded", String((e as Error).message).slice(0, 120)); }
    };
    if (f.kind === "dropbox") {
      const url: string = await ctx.runAction(internal.dropbox.temporaryLink, { path: f.path!, ...(f.businessId ? { asBusiness: f.businessId } : {}) });
      await noted();
      return { url, name: f.name };
    }
    // D152: the render itself, or the master from Dropbox (never a Stream link: review fix H1). Review fix L1: a Bunny
    // link ends when the delivery window does (Dropbox's own links last 4 hours, inside the window's 4-hour cap).
    const ext: string | null = await ctx.runQuery(internal.projects.versionExt, { versionId: f.versionId! });
    if (!ext) throw new ConvexError("That file isn't available.");
    const r = await resolveDownload(ctx, f.versionId!, f.name.replace(/\.[^.]+$/, "") + `.${ext}`, Math.floor(f.until / 1000));
    await noted(r.fallback ? r.name : f.name);
    return { url: r.url, name: r.name, ...(r.fallback ? { fallback: true } : {}) };
  },
});
export const canDownload = internalQuery({
  args: { fileId: v.id("deliveryFiles") },
  handler: async (ctx, { fileId }) => {
    const me = await requireSignedIn(ctx);
    const f = await ctx.db.get(fileId);
    const p = f ? await ctx.db.get(f.projectId) : null;
    if (!f || !p) throw new ConvexError("That file isn't available.");
    // Heston (Dec 14): a cut whose video went to another client isn't this project's final file any more.
    if (f.kind === "version" && !(await cutStillThere(ctx, p, f.versionId))) throw new ConvexError("That file isn't available.");
    if (f.kind === "dropbox" && !(await fileStillThere(ctx, p, f.dropboxPath))) throw new ConvexError("That file isn't available."); // third review T-M1
    const now = Date.now();
    let until = now + 4 * 3_600_000;
    if (me.kind === "client") {
      const d = deliveryState(p, now);
      if (!d.open || !(await myProjects(ctx, me.email)).has(p._id)) throw new ConvexError("The final files aren't open yet.");
      until = Math.min(until, d.expiresAt!);
    }
    // Dec 14 (step 9): who this is, for the download list (the owner side's own are kept but never counted).
    const by = me.kind === "client" ? { viewer: "client" as const, who: `${me.name} · ${me.email}`, whoKey: `u:${me.userId}` } : { viewer: "owner" as const, who: me.name, whoKey: "owner" };
    return { kind: f.kind, path: f.dropboxPath ?? null, versionId: f.versionId ?? null, name: f.name, until, businessId: p.businessId ?? null, projectId: p._id, by };
  },
});
export const versionExt = internalQuery({
  args: { versionId: v.id("versions") },
  handler: async (ctx, { versionId }) => {
    const ver = await ctx.db.get(versionId);
    return ver ? downloadInfo(ver)?.ext ?? null : null;
  },
});
