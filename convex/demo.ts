// D212 (Heston, Dec 4): demo mode and demo links. Runs only on the demo deployment (DEMO_MODE=1, D218), which holds no
// email, Stripe, Bunny, Dropbox or ElevenLabs keys and no real business: each link Heston makes in the live /admin ›
// Demos has its own copy of the made-up sample business (businesses.demo), signed into without a password as its
// owner, a client or a vendor. Ending a link (or day 14) signs them out and clears the copy.
//
// Everything here is raw (not lib/functions): it works on platform tables (demoLinks, users, memberships) and on a copy
// as a whole, never as a signed-in business. Each public function decides who may call it.
import { ConvexError, v } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { action, httpAction, internalAction, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { DAY, DEMO_DAYS, DEMO_SIDES, VISIT_GAP, isDemoDeployment, newToken, secretOk, type DemoSide } from "./lib/demo";
import { BUSINESS_TABLES, businessIndexOf } from "./lib/tenancy";
import { forBusiness, internalMutation as scopedInternalMutation } from "./lib/functions";
import { businessInScope } from "./lib/business";
import { demoPeople, seedSample, type SampleCut, type SampleDocs, type SampleFiles } from "./lib/demoSeed";
import { agreementPdf, briefPdf, changeOrderPdf, scribblePng } from "./lib/demoDocs";
import { sha256Bytes } from "./lib/wsPdf";

const PAGE = 200;
const sideArg = v.union(v.literal("owner"), v.literal("client"), v.literal("vendor"));
const clean = (s: string, max: number) => s.replace(/[\u0000-\u001f\u007f<>{}]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

function needDemo() {
  if (!isDemoDeployment()) throw new ConvexError("Not allowed."); // the live portal has no demo
}
const live = (l: Doc<"demoLinks">, now = Date.now()) => !l.endedAt && l.endsAt > now;
const linkByToken = (ctx: QueryCtx, token: string) =>
  /^[A-Za-z0-9]{16,64}$/.test(token) ? ctx.db.query("demoLinks").withIndex("by_token", (q) => q.eq("token", token)).unique() : Promise.resolve(null);

/** The link (and side) of a signed-in demo login, or null. */
async function myLink(ctx: QueryCtx) {
  const userId = await getAuthUserId(ctx);
  if (!userId) return null;
  const user = await ctx.db.get(userId);
  if (!user) return null;
  const m = (await ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", userId)).collect()).find((x) => !x.revokedAt);
  const biz = m ? await ctx.db.get(m.businessId) : null;
  const link = biz?.demo ? await ctx.db.get(biz.demo.linkId) : null;
  if (!link || !link.users) return null;
  const side: DemoSide | null = link.users.owner === userId ? "owner" : link.users.client === userId ? "client" : link.users.vendor === userId ? "vendor" : null;
  if (!side) return null;
  return { link, side, userId, business: biz! };
}

// ---------- the visitor ----------

/** The welcome page (no sign-in): whose link it is, or that it ended. Says nothing else about the link. */
export const welcome = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    if (!isDemoDeployment()) return { state: "missing" as const };
    const l = await linkByToken(ctx, token);
    if (!l) return { state: "missing" as const };
    if (!live(l)) return { state: "ended" as const };
    return { state: "open" as const, name: l.name.split(" ")[0] };
  },
});

/** For the demo bar: which side this login is, the names to switch to, and when the link ends. */
export const me = query({
  args: {},
  handler: async (ctx) => {
    if (!isDemoDeployment()) return null;
    const r = await myLink(ctx);
    if (!r) return null;
    const people = demoPeople(r.link.tag);
    return {
      side: r.side, ended: !live(r.link), endsAt: r.link.endsAt, business: r.business.name, asked: !!r.link.askedInviteAt,
      names: { owner: people.owner.name, client: people.client.name, vendor: people.vendor.name },
      token: r.link.token, // the switch signs in again with the same link
    };
  },
});

const START_OVERS_PER_HOUR = 5;
/** Start over (D213): a fresh copy of the sample; the link keeps working and the old copy is cleared behind it. */
export const startOver = mutation({
  args: {},
  handler: async (ctx) => {
    needDemo();
    const r = await myLink(ctx);
    if (!r) throw new ConvexError("Not allowed.");
    if (!live(r.link)) throw new ConvexError("This demo has ended.");
    // Review L7: each Start over makes a whole new copy, so a few an hour at most.
    const now = Date.now();
    const recent = (r.link.recentStartOvers ?? []).filter((t) => now - t < 3_600_000);
    if (recent.length >= START_OVERS_PER_HOUR) throw new ConvexError("You've started over a few times in the last hour. Try again a little later.");
    if (!r.link.businessId) throw new ConvexError("A fresh copy is still being set up. Try again in a moment.");
    await retireCopy(ctx, r.link, false);
    await ctx.db.patch(r.link._id, { businessId: undefined, startOvers: (r.link.startOvers ?? 0) + 1, recentStartOvers: [...recent, now] });
    await ctx.scheduler.runAfter(0, internal.demo.makeCopy, { linkId: r.link._id });
    return { ok: true };
  },
});

/** "Want your own? Request an invite" (D217): marked on the link in /admin › Demos; nothing is emailed. */
export const askInvite = mutation({
  args: {},
  handler: async (ctx) => {
    needDemo();
    const r = await myLink(ctx);
    if (!r) throw new ConvexError("Not allowed.");
    if (!r.link.askedInviteAt) await ctx.db.patch(r.link._id, { askedInviteAt: Date.now() });
    return { ok: true };
  },
});

/** Whether the copy is ready yet (Start over makes it in the background, a second or two). */
export const ready = query({
  args: {},
  handler: async (ctx) => {
    if (!isDemoDeployment()) return null;
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const link = (await ctx.db.query("demoLinks").collect()).find((l) => l.users && Object.values(l.users).includes(userId));
    return link ? { ready: !!link.businessId && live(link), ended: !live(link) } : null;
  },
});

// ---------- signing in (auth.ts's "demo" provider) ----------

/** Before signing in: is the link live, and does it have its copy yet? */
export const checkLink = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    if (!isDemoDeployment()) return { error: "This link doesn't go anywhere." };
    const l = await linkByToken(ctx, token);
    if (!l) return { error: "This link doesn't go anywhere." };
    if (!live(l)) return { error: "This demo has ended." };
    return { linkId: l._id, hasCopy: !!l.businessId };
  },
});

/** The sign-in itself: the login for that side of this link's copy. Counts the visit and the side. */
const SESSIONS_KEPT = 10;
export const signInAs = internalMutation({
  args: { token: v.string(), side: sideArg },
  handler: async (ctx, { token, side }): Promise<{ userId: Id<"users"> } | { error: string }> => {
    if (!isDemoDeployment()) return { error: "This link doesn't go anywhere." };
    const l = await linkByToken(ctx, token);
    if (!l) return { error: "This link doesn't go anywhere." };
    if (!live(l)) return { error: "This demo has ended." };
    if (!l.businessId || !l.users) return { error: "The demo is still being set up. Try again in a moment." };
    const now = Date.now();
    const visit = !l.lastVisitAt || now - l.lastVisitAt > VISIT_GAP;
    await ctx.db.patch(l._id, {
      lastOpenedAt: now, firstOpenedAt: l.firstOpenedAt ?? now, lastVisitAt: now,
      visits: l.visits + (visit ? 1 : 0), sides: l.sides.includes(side) ? l.sides : [...l.sides, side],
    });
    const userId = l.users[side];
    await ctx.db.patch(userId, { lastSignInAt: now });
    // Re-review L4: each sign-in adds a session, so a login keeps only its newest few (ending a link then stays small
    // enough for one run, however many times someone signs in).
    const sessions = (await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", userId)).collect()).sort((a, b) => b._creationTime - a._creationTime);
    for (const sess of sessions.slice(SESSIONS_KEPT - 1)) {
      for (const t of await ctx.db.query("authRefreshTokens").withIndex("sessionId", (q) => q.eq("sessionId", sess._id)).collect()) await ctx.db.delete(t._id);
      await ctx.db.delete(sess._id);
    }
    return { userId };
  },
});

// ---------- making and clearing a copy ----------

/** Makes the link's copy: the business, its three logins and the sample. Runs as an action so each copy gets its own
 *  files (a copy's files are its own, so deleting one in a copy never touches another's). */
export const makeCopy = internalAction({
  args: { linkId: v.id("demoLinks") },
  handler: async (ctx, { linkId }): Promise<Id<"businesses"> | null> => {
    if (!isDemoDeployment()) return null;
    const assets: Array<{ key: string; id: Id<"_storage"> }> = await ctx.runQuery(internal.demoAssets.list, {});
    const files: SampleFiles = {};
    for (const a of assets) {
      const blob = await ctx.storage.get(a.id);
      if (blob) files[a.key] = await ctx.storage.store(blob);
    }
    // This copy's own contracts, brief and signature images (lib/demoDocs.ts), made fresh each time.
    const docs: SampleDocs = {};
    const put = async (key: string, bytes: Uint8Array, type: string) => { files[key] = await ctx.storage.store(new Blob([new Uint8Array(bytes)], { type })); return sha256Bytes(bytes); };
    for (const [key, make] of [["agreement", agreementPdf], ["changeOrder", changeOrderPdf], ["brief", briefPdf]] as const) {
      const d = await make();
      await put(key, d.bytes, "application/pdf");
      docs[key] = { sha: d.sha, bytes: d.bytes.length, pages: d.pages, boxes: d.boxes };
    }
    for (const [key, seed] of [["ownerSig", 11], ["ownerIni", 12], ["clientSig", 21], ["clientIni", 22]] as const) {
      const png = key.endsWith("Ini") ? scribblePng(seed, 140, 60) : scribblePng(seed);
      docs[key] = { sha: await put(key, png, "image/png"), bytes: png.length, pages: [], boxes: [] };
    }
    const cuts: SampleCut[] = await ctx.runQuery(internal.demoAssets.cuts, {});
    const r: { businessId: Id<"businesses"> | null; unused: Id<"_storage">[] } = await ctx.runMutation(internal.demo.attachCopy, { linkId, files, cuts, docs });
    for (const id of r.unused) await ctx.storage.delete(id); // a second, simultaneous copy: not needed
    return r.businessId;
  },
});

export const attachCopy = internalMutation({
  args: { linkId: v.id("demoLinks"), files: v.record(v.string(), v.id("_storage")), cuts: v.optional(v.array(v.any())), docs: v.optional(v.any()) },
  handler: async (ctx, { linkId, files, cuts, docs }) => {
    needDemo(); // R9 review: a second layer, even though only guarded paths call it
    const l = await ctx.db.get(linkId);
    if (!l || !live(l) || l.businessId) return { businessId: l?.businessId ?? null, unused: Object.values(files) };
    const now = Date.now();
    const people = demoPeople(l.tag);
    const businessId = await ctx.db.insert("businesses", {
      slug: `demo-${l.tag}-${now.toString(36)}`.toLowerCase(), name: "Juniper & Ash Films", demo: { linkId }, createdAt: now, setupDoneAt: now,
      legalName: "Juniper & Ash Films LLC", ownerName: people.owner.name, emailFromName: "Juniper & Ash Films", replyTo: people.owner.email,
      accent: "#6FA3D8", modules: { review: true, docs: true, payments: true, projects: true },
    });
    // The three logins (made once per link; Start over points them at the new copy).
    let users = l.users;
    if (!users) {
      const mk = (p: { email: string; name: string }, role: "owner" | "client" | "vendor") =>
        ctx.db.insert("users", { email: p.email, name: p.name, role, emailVerificationTime: now });
      users = { owner: await mk(people.owner, "owner"), client: await mk(people.client, "client"), vendor: await mk(people.vendor, "vendor") };
    }
    for (const side of DEMO_SIDES) await ctx.db.insert("memberships", { businessId, email: people[side].email, userId: users[side], role: side, createdAt: now });
    for (const [, id] of Object.entries(files)) await ctx.db.insert("fileOwners", { storageId: id, businessId, purpose: "demo", at: now });
    const seeded = await seedSample(ctx, businessId, people, users, files, now, (cuts ?? []) as SampleCut[], (docs ?? {}) as SampleDocs);
    await ctx.db.patch(linkId, { businessId, users });
    // The signed agreement's stamped copy, made by Sign's own finish step for this copy (as for a real document).
    if (seeded.signedDocument) await ctx.scheduler.runAfter(0, internal.signDone.finish, { documentId: seeded.signedDocument, steps: ["pdf"], asBusiness: businessId });
    return { businessId, unused: [] as Id<"_storage">[] };
  },
});

/** Every session of a login. */
async function endSessions(ctx: MutationCtx, userId: Id<"users">) {
  for (const sess of await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", userId)).collect()) {
    for (const t of await ctx.db.query("authRefreshTokens").withIndex("sessionId", (q) => q.eq("sessionId", sess._id)).collect()) await ctx.db.delete(t._id);
    await ctx.db.delete(sess._id);
  }
}

/** Takes a link's copy out of use: nobody can reach it (its memberships go at once), then it's cleared page by page.
 *  With `end`, the link's logins are signed out and go too. */
async function retireCopy(ctx: MutationCtx, l: Doc<"demoLinks">, end: boolean) {
  const now = Date.now();
  if (l.businessId) {
    const b = await ctx.db.get(l.businessId);
    if (b?.demo) await ctx.db.patch(b._id, { demo: { ...b.demo, retiredAt: now } });
    for (const m of await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", l.businessId!)).collect()) await ctx.db.delete(m._id);
    await ctx.scheduler.runAfter(0, internal.demo.clearStep, { businessId: l.businessId, table: 0 });
  }
  if (end && l.users) for (const u of Object.values(l.users)) await endSessions(ctx, u);
}

/** One page of clearing a retired copy; schedules the next until the copy (and its files) are gone. */
export const clearStep = internalMutation({
  args: { businessId: v.id("businesses"), table: v.number(), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { businessId, table, cursor }) => {
    if (!isDemoDeployment()) return; // review L8: never on live, whatever the row says
    const b = await ctx.db.get(businessId);
    if (!b?.demo?.retiredAt) return; // only ever a retired demo copy
    // Several tables a run (most are empty in a copy), up to PAGE rows deleted; then the next run carries on from the
    // same table (what it deleted is gone, so it picks up the rest).
    void cursor;
    let i = table, done = 0;
    while (BUSINESS_TABLES[i] && done < PAGE) {
      const name = BUSINESS_TABLES[i];
      const rows = await ctx.db.query(name as "projects").withIndex(businessIndexOf(name) as "by_business", (q) => q.eq("businessId", businessId)).take(PAGE - done);
      for (const row of rows) {
        if (name === "wsDocuments") for (const e of await ctx.db.query("wsEvents").withIndex("by_document", (q) => q.eq("documentId", row._id as unknown as Id<"wsDocuments">)).collect()) await ctx.db.delete(e._id);
        await ctx.db.delete(row._id);
      }
      done += rows.length;
      if (done < PAGE) i++;
    }
    if (BUSINESS_TABLES[i]) { await ctx.scheduler.runAfter(0, internal.demo.clearStep, { businessId, table: i }); return; }
    // The copy's own files, then the copy itself.
    const owned = await ctx.db.query("fileOwners").withIndex("by_business", (q) => q.eq("businessId", businessId)).take(PAGE);
    for (const o of owned) { await ctx.storage.delete(o.storageId).catch(() => {}); await ctx.db.delete(o._id); }
    if (owned.length === PAGE) { await ctx.scheduler.runAfter(0, internal.demo.clearStep, { businessId, table, cursor: null }); return; }
    await ctx.db.delete(businessId);
  },
});

/** Ends a link (End now, or day 14): signs its three logins out, clears its copy, then removes the logins. */
async function endLink(ctx: MutationCtx, l: Doc<"demoLinks">) {
  const now = Date.now();
  await retireCopy(ctx, l, true);
  if (l.users) for (const u of Object.values(l.users)) {
    for (const a of await ctx.db.query("authAccounts").withIndex("userIdAndProvider", (q) => q.eq("userId", u)).collect()) await ctx.db.delete(a._id);
    for (const t of ["sessionDevices", "silentSignins", "alertPrefs", "pushSubs", "handBack", "sessionLocks", "sessionPlaces", "secondSteps", "twoStep", "stepDoors", "signInLog", "emailChanges", "appHandoffs", "appDevices", "myApps", "setupTracks"] as const)
      for (const row of await ctx.db.query(t).withIndex("by_user", (q) => q.eq("userId", u)).collect()) await ctx.db.delete(row._id);
    for (const row of await ctx.db.query("userPrefs").withIndex("by_user_key", (q) => q.eq("userId", u)).collect()) await ctx.db.delete(row._id);
    if (await ctx.db.get(u)) await ctx.db.delete(u); // review L6: a login already gone doesn't stop the link ending
  }
  await ctx.db.patch(l._id, { endedAt: now, endsAt: Math.min(l.endsAt, now), businessId: undefined, users: undefined });
}

/** Hourly: links past their 14 days end, a few per run, by index (review L6). Each login keeps at most a few sessions
 *  (signInAs), so ending a link always fits in one run. */
export const expire = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (!isDemoDeployment()) return 0;
    const now = Date.now();
    const due = await ctx.db.query("demoLinks").withIndex("by_open_ends", (q) => q.eq("endedAt", undefined).lte("endsAt", now)).take(EXPIRE_BATCH + 1);
    for (const l of due.slice(0, EXPIRE_BATCH)) await endLink(ctx, l);
    if (due.length > EXPIRE_BATCH) await ctx.scheduler.runAfter(0, internal.demo.expire, {});
    return Math.min(due.length, EXPIRE_BATCH);
  },
});
const EXPIRE_BATCH = 5;

// ---------- /admin › Demos (from the live deployment, through /demo-admin) ----------

const SITE = () => (process.env.SITE_URL ?? "https://demo.wranglerportal.com").replace(/\/+$/, "");
const row = (l: Doc<"demoLinks">) => ({
  id: l._id, name: l.name, email: l.email ?? null, note: l.note ?? null, link: `${SITE()}/d/${l.token}`,
  createdAt: l.createdAt, endsAt: l.endsAt, ended: !live(l), endedAt: l.endedAt ?? null,
  visits: l.visits, sides: l.sides, firstOpenedAt: l.firstOpenedAt ?? null, lastOpenedAt: l.lastOpenedAt ?? null,
  startOvers: l.startOvers ?? 0, askedInviteAt: l.askedInviteAt ?? null,
});

export const adminList = internalQuery({
  args: {},
  handler: async (ctx) => { needDemo(); return (await ctx.db.query("demoLinks").order("desc").take(500)).map(row); },
});

/** Review L5: a tag no other link has (it's in the copy's login emails, so two links must never share one). */
async function freshTag(ctx: MutationCtx) {
  for (let i = 0; i < 20; i++) {
    const b = crypto.getRandomValues(new Uint8Array(10));
    const tag = Array.from(b, (x) => "abcdefghijkmnpqrstuvwxyz23456789"[x & 31]).join("");
    if (!(await ctx.db.query("demoLinks").withIndex("by_tag", (q) => q.eq("tag", tag)).first())) return tag;
  }
  throw new ConvexError("Couldn't make a link just now. Try again.");
}

export const adminCreate = internalMutation({
  args: { name: v.string(), email: v.optional(v.string()), note: v.optional(v.string()) },
  handler: async (ctx, a) => {
    needDemo();
    const name = clean(a.name, 60);
    if (!name) throw new ConvexError("Say who it's for.");
    const email = a.email ? clean(a.email, 120).toLowerCase() : undefined;
    if (email && !/^[^\s@<>,;"']+@[^\s@<>,;"']+\.[^\s@<>,;"']{2,}$/.test(email)) throw new ConvexError("That email doesn't look right.");
    const now = Date.now();
    const id = await ctx.db.insert("demoLinks", {
      token: newToken(), tag: await freshTag(ctx), name, ...(email ? { email } : {}), ...(a.note && clean(a.note, 300) ? { note: clean(a.note, 300) } : {}),
      createdAt: now, endsAt: now + DEMO_DAYS * DAY, visits: 0, sides: [],
    });
    await ctx.scheduler.runAfter(0, internal.demo.makeCopy, { linkId: id }); // ready before they open it
    return row((await ctx.db.get(id))!);
  },
});

export const adminExtend = internalMutation({
  args: { id: v.id("demoLinks") },
  handler: async (ctx, { id }) => {
    needDemo();
    const l = await ctx.db.get(id);
    if (!l) throw new ConvexError("No such link.");
    if (l.endedAt) throw new ConvexError("This link has ended. Make a new one.");
    await ctx.db.patch(id, { endsAt: Math.max(l.endsAt, Date.now()) + DEMO_DAYS * DAY });
    return row((await ctx.db.get(id))!);
  },
});

export const adminEnd = internalMutation({
  args: { id: v.id("demoLinks") },
  handler: async (ctx, { id }) => {
    needDemo();
    const l = await ctx.db.get(id);
    if (!l) throw new ConvexError("No such link.");
    if (!l.endedAt) await endLink(ctx, l);
    return row((await ctx.db.get(id))!);
  },
});

/** POST /demo-admin {op, ...}: the live /admin › Demos, with the shared secret (DEMO_ADMIN_SECRET on both deployments). */
export const adminHttp = httpAction(async (ctx, req) => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if (!isDemoDeployment()) return json({ error: "Not here." }, 404);
  const auth = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null;
  if (!(await secretOk(auth, process.env.DEMO_ADMIN_SECRET))) return json({ error: "Not allowed." }, 401);
  let b: { op?: string; id?: string; name?: string; email?: string; note?: string };
  try { b = await req.json(); } catch { return json({ error: "Bad request." }, 400); }
  try {
    if (b.op === "list") return json({ links: await ctx.runQuery(internal.demo.adminList, {}) });
    if (b.op === "assets") return json({ assets: (await ctx.runQuery(internal.demoAssets.cuts, {})).map((c) => c.key) });
    if (b.op === "create") return json({ link: await ctx.runMutation(internal.demo.adminCreate, { name: String(b.name ?? ""), ...(b.email ? { email: String(b.email) } : {}), ...(b.note ? { note: String(b.note) } : {}) }) });
    const id = String(b.id ?? "") as Id<"demoLinks">;
    if (b.op === "extend") return json({ link: await ctx.runMutation(internal.demo.adminExtend, { id }) });
    if (b.op === "end") return json({ link: await ctx.runMutation(internal.demo.adminEnd, { id }) });
    return json({ error: "Unknown op." }, 400);
  } catch (e) {
    const data = (e as { data?: unknown }).data;
    return json({ error: typeof data === "string" ? data : "That didn't work." }, 400);
  }
});

// ---------- "In your own portal, this would …" (Part 2) ----------

/** Called by the email sender on the demo deployment instead of sending: one notice for the copy's demo bar. */
export const notice = scopedInternalMutation({
  args: { to: v.string(), subject: v.string(), tag: v.string(), code: v.optional(v.string()) },
  handler: async (ctx, a) => {
    if (!isDemoDeployment()) return;
    const biz = businessInScope(ctx);
    const b = biz ? await ctx.db.get(biz) : null;
    if (!b?.demo) return;
    const link = await ctx.db.get(b.demo.linkId);
    const to = a.to.trim().toLowerCase();
    const people = link ? demoPeople(link.tag) : null;
    const name = (await ctx.db.query("clientPeople").withIndex("by_email", (q) => q.eq("email", to)).collect()).find((p) => p.businessId === biz)?.name
      ?? (await ctx.db.query("vendors").withIndex("by_email", (q) => q.eq("email", to)).collect()).find((p) => p.businessId === biz)?.name
      ?? (people && to === people.owner.email ? people.owner.name : null) ?? to;
    const see = people && to === people.client.email ? "client" as const : people && to === people.vendor.email ? "vendor" as const : undefined;
    const subject = clean(a.subject, 140);
    const text = a.code ? `email ${name} the code ${a.code}` : `email “${subject}” to ${name}`;
    await ctx.db.insert("demoNotices", { businessId: biz!, text, ...(see ? { see, seeName: name.split(" ")[0] } : {}), at: Date.now() });
  },
});

/** The demo bar's notices: the copy's newest, after `since` (when the page opened). Nothing for anyone else. */
export const notices = query({
  args: { since: v.number() },
  handler: async (ctx, { since }) => {
    if (!isDemoDeployment()) return [];
    const r = await myLink(ctx);
    if (!r) return [];
    const rows = await ctx.db.query("demoNotices").withIndex("by_business_at", (q) => q.eq("businessId", r.business._id).gt("at", since)).order("desc").take(5);
    return rows.map((n) => ({ id: n._id, text: n.text, see: n.see ?? null, seeName: n.seeName ?? null, at: n.at }));
  },
});

/** The client's Pay page in a demo (D212): Stripe's form can't load, so "Pretend she paid" marks the invoice paid the
 *  way Stripe telling the portal would (receipt "email" as a notice, Payment received, the pipeline and final files). */
export const pretendPaid = action({
  args: { token: v.string() },
  handler: async (ctx, { token }): Promise<{ ok: true }> => {
    needDemo();
    const t = await ctx.runQuery(internal.invoicePay.payTarget, { token });
    if (!t || !t.businessId) throw new ConvexError("This invoice isn't here.");
    if (!t.open) throw new ConvexError("There's nothing to pay on this invoice.");
    const inv: { total: number; remaining: number; number: string | null } | null = await ctx.runQuery(internal.demo.payAmounts, { token });
    if (!inv) throw new ConvexError("This invoice isn't here.");
    const run = forBusiness(ctx, t.businessId);
    await run.runMutation(internal.invoicePay.applyPayments, {
      accountId: t.accountId, stripeId: t.stripeId, processing: false, failure: null,
      payments: [{ id: `pi_demo_${Date.now().toString(36)}`, at: Date.now(), method: "Visa •••• 4242", cents: inv.remaining, status: "paid" }],
    });
    await run.runMutation(internal.invoices.applyStripeInvoice, {
      accountId: t.accountId, invoice: { id: t.stripeId, status: "paid", total: inv.total, amount_paid: inv.total, amount_remaining: 0, number: inv.number },
    });
    return { ok: true };
  },
});

export const payAmounts = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const i = (await ctx.db.query("invoices").withIndex("by_pay_token", (q) => q.eq("payToken", token)).collect())[0];
    if (!i) return null;
    const b = i.businessId ? await ctx.db.get(i.businessId) : null;
    if (!b?.demo || b.demo.retiredAt) return null; // only ever a demo copy's invoice
    return { total: i.totalCents, remaining: i.amountRemainingCents, number: i.number ?? null };
  },
});
