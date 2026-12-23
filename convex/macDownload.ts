// WP for Mac's download (Heston, Dec 22: "Approve the plan and design"; plan "WP for Mac: download and install", Figma
// DL1). Nobody gets the app without an account: first only people the platform admin invites, at launch anyone with one.
// Three settings, changed only on Admin › Mac download: Nobody (no row; how it starts), Only people I invite, Anyone with
// a WP account. The people list is the platform's own (lib/tenancy.ts GLOBAL_TABLES): an email address the admin typed.
// Never whose client or vendor they are (D110).
//
// Someone invited who isn't on WP yet also gets a business invite, because every account belongs to a business (D106).
// These work on the platform's own list and the signed-in person's own email, never on a business's records, so they use
// plain access and check it themselves (as switcher.ts does): someone in several businesses isn't asked which one.
// The file is on the download server, which opens only for a link signed here (lib/macLink.ts), good for one hour.
import { v, ConvexError } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { action, internalMutation, mutation, query } from "./_generated/server";
import { asBusinessArg, internalAction } from "./lib/functions"; // asBusiness: named by the plain internal ones, used by none
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requirePlatformAdmin } from "./lib/access";
import { isPlatformAdmin } from "./lib/owners";
import { INVITE_MS, inviteFor } from "./lib/invites";
import { placesOf } from "./lib/place";
import { sessionBlocked } from "./lib/sessionLock";
import { sha256Hex } from "./lib/hash";
import { macDownloadMail } from "./lib/mails";
import { platformBrand } from "./lib/mail";
import { SUPPORT } from "./lib/email";
import { PRODUCT_SITE } from "./lib/site";
import { newestBuild, signedDownload } from "./lib/macLink";
import { deliverOnce } from "./invoiceReminders";
import { openBusinessInvite } from "./platform";
import { bump, bumpDay } from "./lib/rate";
import { noteDownload } from "./lib/myApps";

const EMAIL = /^[^\s@<>,;"']+@[^\s@<>,;"']+\.[^\s@<>,;"']{2,}$/;
const clean = (s: string, max: number) => s.replace(/[\u0000-\u001f\u007f<>{}]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
type Ctx = QueryCtx | MutationCtx;
type Mode = Doc<"macDownload">["mode"];
type Person = Doc<"macDownloadPeople">;

const settingOf = async (ctx: Ctx) => await ctx.db.query("macDownload").withIndex("by_key", (q) => q.eq("key", "mac")).unique();
const modeOf = async (ctx: Ctx): Promise<Mode> => (await settingOf(ctx))?.mode ?? "closed";
const rowsOf = async (ctx: Ctx, email: string) => await ctx.db.query("macDownloadPeople").withIndex("by_email", (q) => q.eq("email", email)).collect();
/** An invite works 14 days. Once they've downloaded, they keep access (a new Mac, a reinstall) until it's removed. */
const live = (p: Person, now: number) => !p.revokedAt && (!!p.firstAt || p.expiresAt > now);
/** The login for an email. A call-sheet guest's isn't an account (lib/guests.ts), nor is a sign-up whose email was never
 *  confirmed (review, Dec 22: anyone can start one with somebody's address, and their invite must stay as it was). */
async function loginOf(ctx: Ctx, email: string) {
  const u = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", email)).collect()).find((x) => x.role !== "guest");
  if (!u) return null;
  return u.emailVerificationTime || (await ctx.db.query("authAccounts").withIndex("userIdAndProvider", (q) => q.eq("userId", u._id)).collect()).some((a) => a.emailVerified) ? u : null;
}
/** The unused business invite this one made, if it's still this one's: not sent again, renamed or cancelled on Businesses
 *  since. One that Remove cancelled counts (Invite again brings it back). */
async function ownInvite(ctx: Ctx, p: Person) {
  const b = p.inviteId ? await ctx.db.get(p.inviteId) : null;
  return b && !b.acceptedAt && b.sentAt === p.inviteSentAt && (!b.revokedAt || b.revokedAt === p.revokedAt) ? b : null;
}

/** Who is asking: a real account on a sign-in that's still good, whatever their side or business (a client or vendor may
 *  have the app too). Signing in at all takes a confirmed email (auth.ts). Never a call-sheet guest or a handed-over phone. */
export async function callerOf(ctx: Ctx): Promise<{ userId: Id<"users">; email: string; name: string | null } | null> {
  const userId = await getAuthUserId(ctx);
  const user = userId ? await ctx.db.get(userId) : null;
  const email = (user?.email ?? "").toLowerCase();
  if (!user || !email || user.role === "guest" || (await sessionBlocked(ctx))) return null;
  // The oldest logins have no side written on them (Heston's own; found in the test on Dec 22). A business having them
  // makes it an account, as everywhere else in the portal; with none, it's nobody's.
  if (!user.role && !(await placesOf(ctx, email)).length) return null;
  // Review, Dec 22: the product site's sign-in is a session of its own, so a phone handed over for a release is asked about
  // by person here, not only by session.
  if ((await ctx.db.query("sessionLocks").withIndex("by_user", (q) => q.eq("userId", user._id)).collect()).some((l) => !l.signedOut)) return null;
  return { userId: user._id, email, name: user.name ?? null };
}

/** The one check: the page, the version note, the email to yourself and the link all ask it. */
export async function mayDownload(ctx: Ctx, email: string, now = Date.now()): Promise<"yes" | "closed" | "notInvited" | "expired"> {
  const mode = await modeOf(ctx);
  if (mode === "closed") return "closed";
  if (isPlatformAdmin(email)) return "yes"; // their own setting
  const rows = await rowsOf(ctx, email);
  if (rows.some((p) => live(p, now))) return "yes";
  const removed = rows.some((p) => p.revokedAt);
  if (mode === "accounts" && !removed) return "yes"; // taking someone off the list holds in either setting
  return !removed && rows.length ? "expired" : "notInvited";
}
const NO: Record<"closed" | "notInvited" | "expired", string> = {
  closed: "WP for Mac isn't open for downloads yet.",
  notInvited: "This email isn't on the list for WP for Mac yet.",
  expired: "This invite has expired. Ask whoever invited you to send it again.",
};

// ---------- the product site's download page ----------

/** What the page shows. Signed out: only whether downloads are open at all. Signed in: this person's own answer. */
export const state = query({
  args: {},
  handler: async (ctx) => {
    const me = await callerOf(ctx), mode = await modeOf(ctx);
    if (!me) return { open: mode !== "closed", anyone: mode === "accounts", me: null };
    return { open: mode !== "closed", anyone: mode === "accounts", me: { email: me.email, name: me.name, may: await mayDownload(ctx, me.email) } };
  },
});

/** The emailed link: whose it is, and whether they sign in or make an account. Only for that link's own long random
 *  token; it opens nothing by itself (the download needs that person's sign-in). */
export const invited = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    if (!/^[a-f0-9]{64}$/.test(token)) return { state: "missing" as const };
    const linkHash = await sha256Hex(token);
    const p = await ctx.db.query("macDownloadPeople").withIndex("by_link", (q) => q.eq("linkHash", linkHash)).unique();
    if (!p || p.revokedAt || p.linkFor !== p.email || (await modeOf(ctx)) === "closed") return { state: "missing" as const };
    if (p.expiresAt <= Date.now()) return { state: "expired" as const };
    return { state: "ok" as const, email: p.email, have: !!(await loginOf(ctx, p.email)) };
  },
});

/** The version and size on the page. null while there is no build to download. */
export const newest = action({
  args: {},
  handler: async (ctx): Promise<{ version: string; size: number } | null> => {
    await ctx.runMutation(internal.macDownload.check, { what: "page" });
    const b = await newestBuild();
    return b && { version: b.version, size: b.size };
  },
});

/** Download for Mac: checks the person, then an address that opens the newest disk image for an hour. */
export const start = action({
  args: {},
  handler: async (ctx): Promise<{ url: string; version: string }> => {
    const { userId, email } = await ctx.runMutation(internal.macDownload.check, { what: "file" });
    const b = await newestBuild();
    if (!b) throw new ConvexError("There's nothing to download yet. Try again a little later.");
    // Checked again as it's written down, so a link is never made for someone taken off the list in between.
    await ctx.runMutation(internal.macDownload.started, { userId, email, version: b.version });
    return { url: await signedDownload(b.file), version: b.version };
  },
});

/** "Email me the link", for someone who opened the page on a phone: to their own address only. */
export const emailMe = mutation({
  args: {},
  handler: async (ctx) => {
    const me = await callerOf(ctx);
    if (!me) throw new ConvexError("Sign in first.");
    const may = await mayDownload(ctx, me.email);
    if (may !== "yes") throw new ConvexError(NO[may]);
    await bumpDay(ctx, "macDownloadMail", me.email);
    await ctx.scheduler.runAfter(0, internal.macDownload.mailSelf, { email: me.email, name: me.name, at: Date.now() });
    return null;
  },
});

export const check = internalMutation({
  args: { ...asBusinessArg, what: v.union(v.literal("page"), v.literal("file")) },
  handler: async (ctx, { what }): Promise<{ userId: Id<"users">; email: string }> => {
    const me = await callerOf(ctx);
    if (!me) throw new ConvexError("Sign in first.");
    const may = await mayDownload(ctx, me.email);
    if (may !== "yes") throw new ConvexError(NO[may]);
    await bump(ctx, what === "file" ? "macDownload" : "macDownloadPage", me.email);
    return { userId: me.userId, email: me.email };
  },
});
export const started = internalMutation({
  args: { ...asBusinessArg, userId: v.id("users"), email: v.string(), version: v.string() },
  handler: async (ctx, { userId, email, version }) => {
    const now = Date.now(), may = await mayDownload(ctx, email, now);
    if (may !== "yes") throw new ConvexError(NO[may]);
    for (const p of await rowsOf(ctx, email)) if (live(p, now)) await ctx.db.patch(p._id, { firstAt: p.firstAt ?? now, lastAt: now, lastVersion: version });
    await noteDownload(ctx, userId, version, now); // their own Settings › Downloads
    return null;
  },
});

// ---------- Admin › Mac download (the platform admin only) ----------

/** The setting and everyone on the list. A business's owner shows their name and business, as on Businesses; anyone else
 *  shows only the email the admin typed, never whose client, vendor or team member they are (D110). */
export const people = query({
  args: {},
  handler: async (ctx) => {
    await requirePlatformAdmin(ctx);
    const now = Date.now();
    const rows = await Promise.all((await ctx.db.query("macDownloadPeople").order("desc").take(500)).map(async (p) => {
      const login = await loginOf(ctx, p.email);
      let business: string | null = null;
      const own = login ? null : await ownInvite(ctx, p);
      if (login) {
        const own = (await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", p.email)).collect()).filter((m) => m.role === "owner" && !m.revokedAt).sort((a, b) => a.createdAt - b.createdAt)[0];
        business = own ? (await ctx.db.get(own.businessId))?.name ?? null : null;
      } else business = own?.business ?? null;
      return {
        _id: p._id, email: p.email, name: business && login ? login.name ?? null : null, business, joined: !!login, cancels: !!own && !own.revokedAt, // Remove cancels their business invite too
        status: p.revokedAt ? "removed" as const : p.firstAt ? "downloaded" as const : p.expiresAt > now ? "invited" as const : "expired" as const,
        sentAt: p.sentAt, expiresAt: p.expiresAt, lastAt: p.lastAt ?? null, lastVersion: p.lastVersion ?? null,
      };
    }));
    return { mode: await modeOf(ctx), rows };
  },
});

/** What inviting this email would mean, for the dialog. Yes or no only, never who they are to another business (D110). */
export const lookup = query({
  args: { email: v.string() },
  handler: async (ctx, a) => {
    await requirePlatformAdmin(ctx);
    const email = a.email.trim().toLowerCase();
    if (!EMAIL.test(email) || email.length > 254) return { kind: "invalid" as const };
    if (isPlatformAdmin(email)) return { kind: "admin" as const };
    if (await loginOf(ctx, email)) return { kind: "account" as const };
    return { kind: (await inviteFor(ctx, email)).kind ? "waiting" as const : "new" as const };
  },
});

export const setMode = mutation({
  args: { mode: v.union(v.literal("closed"), v.literal("invited"), v.literal("accounts")) },
  handler: async (ctx, { mode }) => {
    await requirePlatformAdmin(ctx);
    const row = await settingOf(ctx), updatedAt = Date.now();
    if (row) await ctx.db.patch(row._id, { mode, updatedAt }); else await ctx.db.insert("macDownload", { key: "mac", mode, updatedAt });
    return null;
  },
});

/** Invited again: 14 days from now. Someone taken off the list starts over, so the end date holds for them too. */
const again = (p: Person, now: number) => ({ sentAt: now, expiresAt: now + INVITE_MS, revokedAt: undefined, ...(p.revokedAt ? { firstAt: undefined } : {}) });

/** How someone without a login gets one: an invite they already have to WP (left as it is), the business invite this one
 *  made (renewed with it), or a new business invite, which needs the business's name. Nothing for someone with a login. */
async function wayIn(ctx: MutationCtx, email: string, p: Person | null, note: string, business?: string): Promise<{ inviteId?: Id<"businessInvites">; inviteSentAt?: number }> {
  if (await loginOf(ctx, email)) return {};
  const own = p && (await ownInvite(ctx, p)), waiting = await inviteFor(ctx, email);
  if (waiting.kind && !(waiting.kind === "business" && waiting.invite._id === own?._id)) return {};
  const name = business?.trim() || own?.business;
  if (!name) throw new ConvexError(p ? "Their invite to WP has ended. Use Invite someone, and type their business's name." : "This email isn't on WP yet. Type their business's name too.");
  const r = await openBusinessInvite(ctx, { business: name, email, note });
  return { inviteId: r.inviteId, inviteSentAt: r.now };
}

/** Send invite. `business` is needed only for someone with no login and no invite: it makes their business invite too. */
export const invite = mutation({
  args: { email: v.string(), business: v.optional(v.string()), note: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await requirePlatformAdmin(ctx);
    if ((await modeOf(ctx)) === "closed") throw new ConvexError("Downloads are closed. Choose Only people I invite first.");
    const email = a.email.trim().toLowerCase(), note = a.note ? clean(a.note, 600) : "";
    if (!EMAIL.test(email) || email.length > 254) throw new ConvexError("Type their email.");
    if (isPlatformAdmin(email)) throw new ConvexError("That's the platform admin's own email. It can already download.");
    await bump(ctx, "businessInvite", "platform");
    const now = Date.now(), [first, ...more] = await rowsOf(ctx, email);
    let made = await wayIn(ctx, email, first ?? null, note, a.business);
    // Two rows only after an email change met an invite: one person, one row.
    for (const p of more) { if (!made.inviteId && !first.inviteId && p.inviteId) made = { inviteId: p.inviteId, inviteSentAt: p.inviteSentAt }; await ctx.db.delete(p._id); }
    let id: Id<"macDownloadPeople">;
    if (first) { id = first._id; await ctx.db.patch(id, { note: note || undefined, ...made, ...again(first, now) }); }
    else id = await ctx.db.insert("macDownloadPeople", { email, ...(note ? { note } : {}), ...made, createdAt: now, sentAt: now, expiresAt: now + INVITE_MS });
    await ctx.scheduler.runAfter(0, internal.macDownload.mail, { id, at: now });
    return { id };
  },
});

/** Send again: a new link, 14 more days (and for their business invite, when that's still waiting). */
export const resend = mutation({
  args: { id: v.string() },
  handler: async (ctx, a) => {
    await requirePlatformAdmin(ctx);
    if ((await modeOf(ctx)) === "closed") throw new ConvexError("Downloads are closed. Choose Only people I invite first.");
    const id = ctx.db.normalizeId("macDownloadPeople", a.id), p = id ? await ctx.db.get(id) : null;
    if (!p) throw new ConvexError("That person isn't on the list.");
    await bump(ctx, "businessInvite", "platform");
    const now = Date.now();
    const made = await wayIn(ctx, p.email, p, p.note ?? "");
    await ctx.db.patch(p._id, { ...made, ...again(p, now) });
    await ctx.scheduler.runAfter(0, internal.macDownload.mail, { id: p._id, at: now });
    return null;
  },
});

/** Remove: no new downloads, and the emailed link stops. A business invite that only came with this one goes too. */
export const remove = mutation({
  args: { id: v.string() },
  handler: async (ctx, a) => {
    await requirePlatformAdmin(ctx);
    const id = ctx.db.normalizeId("macDownloadPeople", a.id), p = id ? await ctx.db.get(id) : null;
    if (!p) return null;
    const now = Date.now();
    for (const r of await rowsOf(ctx, p.email)) {
      if (r.revokedAt) continue;
      const own = await ownInvite(ctx, r);
      if (own && !own.revokedAt) await ctx.db.patch(own._id, { revokedAt: now });
      await ctx.db.patch(r._id, { revokedAt: now, linkHash: undefined, linkFor: undefined });
    }
    return null;
  },
});

// ---------- the emails ----------

/** The link's token is made in the job and lives only there and in the email; the database keeps its hash. */
const newToken = () => [...crypto.getRandomValues(new Uint8Array(32))].map((x) => x.toString(16).padStart(2, "0")).join("");

export const setLink = internalMutation({
  args: { ...asBusinessArg, id: v.id("macDownloadPeople"), at: v.number(), linkHash: v.string() },
  handler: async (ctx, { id, at, linkHash }) => {
    const p = await ctx.db.get(id);
    if (!p || p.revokedAt || p.sentAt !== at || (await modeOf(ctx)) === "closed") return null; // removed, sent again or closed since
    await ctx.db.patch(id, { linkHash, linkFor: p.email });
    const login = await loginOf(ctx, p.email), own = login ? null : await ownInvite(ctx, p);
    return { email: p.email, name: login?.name ?? null, have: !!login, business: own && !own.revokedAt ? own.business : null, note: p.note ?? null, expiresAt: p.expiresAt };
  },
});
export const mail = internalAction({
  args: { id: v.id("macDownloadPeople"), at: v.number() },
  handler: async (ctx, { id, at }): Promise<void> => {
    const token = newToken();
    const d: { email: string; name: string | null; have: boolean; business: string | null; note: string | null; expiresAt: number } | null = await ctx.runMutation(internal.macDownload.setLink, { id, at, linkHash: await sha256Hex(token) });
    if (!d) return;
    const until = new Date(d.expiresAt).toLocaleDateString("en-US", { timeZone: "America/Chicago", month: "long", day: "numeric" });
    await deliverOnce(ctx, `mac-download:${id}:${at}`, "mac_download", d.email, macDownloadMail(platformBrand(null), { kind: "invite", name: d.name, have: d.have, business: d.business, note: d.note, link: `${PRODUCT_SITE()}/get/#i=${token}`, until }), SUPPORT(), null);
  },
});
export const mailSelf = internalAction({
  args: { email: v.string(), name: v.union(v.string(), v.null()), at: v.number() },
  handler: async (ctx, { email, name, at }): Promise<void> => {
    await deliverOnce(ctx, `mac-download-self:${await sha256Hex(email)}:${at}`, "mac_download", email, macDownloadMail(platformBrand(null), { kind: "link", name, have: true, business: null, note: null, link: `${PRODUCT_SITE()}/get/`, until: null }), SUPPORT(), null);
  },
});
