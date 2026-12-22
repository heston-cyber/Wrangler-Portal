// Wrangler Portal, Phase 0.5d step 1 (Oct 28): businesses and memberships.
// MT1 (Heston, Dec 21): every business is one tenant like any other. There is no default business: a person's business
// is their membership's, a record's business is the one it names, and nothing falls back to Wrangler's. What Wrangler
// still has of its own (its four special features, its starter contract, its email look, not being deletable) is in
// flags on its own record (`legacy`, `protected`), set once by migrations:mt1Wrangler, until MT6 gives every business its own.
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { rolePerms } from "./perms";
import { clientLive, vendorLive } from "./inviteLive";
import { SUPPORT } from "./email";

/** What stands in for a business's name when there is no business record (gone, or never named): the portal's own name, never another business's. */
export const NO_BUSINESS = "WranglerPortal";

/** MT1: the features one business keeps for now because they run on one shared key or one channel (MT6 makes each per business). */
export type Legacy = { slack?: boolean; leads?: boolean; signStripe?: boolean; payouts?: boolean; starter?: boolean; noPoweredBy?: boolean };
export async function legacyOf(ctx: QueryCtx | MutationCtx, businessId: Id<"businesses"> | null | undefined): Promise<Legacy> {
  const b = businessId ? await ctx.db.get(businessId) : null;
  return b?.legacy ?? {};
}

/** A business that's gone or being deleted takes nobody in any more: an invite still waiting, or an old one read again at
 *  a sign-in, opens nothing (security check, Dec 22, L3). */
export const closing = async (ctx: QueryCtx | MutationCtx, b: Id<"businesses">): Promise<boolean> => !(await ctx.db.get(b))
  || (await ctx.db.query("businessDeletions").withIndex("by_business", (q) => q.eq("businessId", b)).collect()).some((d) => d.status === "running" || d.status === "failed");

/** Adds an active membership for this email in this business with this role, unless one exists. True if it added one. */
export async function ensureMembership(ctx: MutationCtx, businessId: Id<"businesses">, email: string, role: "owner" | "client" | "vendor", userId?: Id<"users">): Promise<boolean> {
  const e = email.trim().toLowerCase();
  if (!e || await closing(ctx, businessId)) return false;
  const rows = await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", businessId).eq("email", e)).collect();
  const live = rows.find((m) => !m.revokedAt && m.role === role);
  if (live) {
    if (userId && !live.userId) await ctx.db.patch(live._id, { userId });
    return false;
  }
  await ctx.db.insert("memberships", { businessId, email: e, role, createdAt: Date.now(), ...(userId ? { userId } : {}) });
  return true;
}

/** The business a person works in or is a client of: their first active membership of that role (MT1: else none). */
export async function businessFor(ctx: QueryCtx | MutationCtx, email: string, role: "owner" | "client"): Promise<Id<"businesses"> | null> {
  const rows = await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", email)).collect();
  const live = rows.filter((m) => !m.revokedAt && m.role === role).sort((a, b) => a.createdAt - b.createdAt)[0];
  return live?.businessId ?? null;
}

/**
 * A business's name and legal name, and whether its record is gone (6b review: the signing steps ask this on every
 * step, so it reads the one business row and nothing else). MT1: a record that names no business is treated as gone
 * (it belongs to nobody, so it never borrows a business's name).
 */
export async function businessNames(ctx: QueryCtx | MutationCtx, businessId?: Id<"businesses"> | null): Promise<{ gone: boolean; name: string; legalName: string }> {
  const biz = businessId ? await ctx.db.get(businessId) : null;
  return { gone: !biz, name: biz?.name ?? NO_BUSINESS, legalName: biz?.legalName ?? biz?.name ?? NO_BUSINESS };
}

/**
 * Who a business is, for documents and emails (Phase 0.5d step 4): its name, legal name and the owner's email (its first
 * owner's, MT1: from the owner memberships only). `gone` when there is no record (deleted, or none named): then the name
 * is the portal's and the email is the portal's support address, never another business's.
 */
export async function businessContact(ctx: QueryCtx | MutationCtx, businessId?: Id<"businesses"> | null): Promise<{ businessId: Id<"businesses"> | null; gone: boolean; legacy: Legacy; name: string; legalName: string; ownerEmail: string }> {
  const biz = businessId ? await ctx.db.get(businessId) : null;
  const owners = biz ? (await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", biz._id)).collect()).filter((m) => !m.revokedAt && m.role === "owner").sort((a, b) => a.createdAt - b.createdAt) : [];
  return {
    businessId: biz?._id ?? null,
    gone: !biz,
    legacy: biz?.legacy ?? {},
    name: biz?.name ?? NO_BUSINESS,
    legalName: biz?.legalName ?? biz?.name ?? NO_BUSINESS,
    ownerEmail: owners[0]?.email ?? SUPPORT(),
  };
}

/**
 * Phase 9 step 6b: what a public page (signing, a share link, a guest's call sheet) shows of the business behind it:
 * its name and its own logos, if it uploaded any (none: the page shows the portal's mark). Nothing else.
 */
export type PublicLogo = { dark: string | null; light: string | null } | null;
export async function publicBrand(ctx: QueryCtx | MutationCtx, businessId?: Id<"businesses"> | null): Promise<{ from: string; logo: PublicLogo }> {
  const biz = businessId ? await ctx.db.get(businessId) : null;
  const dark = biz?.logoFileId ? await ctx.storage.getUrl(biz.logoFileId) : null;
  const light = biz?.logoLightFileId ? await ctx.storage.getUrl(biz.logoLightFileId) : null;
  return { from: biz?.name ?? NO_BUSINESS, logo: dark || light ? { dark, light } : null };
}

/** The business a function is working for: the business it acts for, else the caller's (MT1: else none). */
export function businessInScope(ctx: unknown): Id<"businesses"> | null {
  const c = ctx as { asBusiness?: Id<"businesses">; scope?: { owner: Id<"businesses"> | null; only?: Id<"businesses"> | null; pin: Id<"businesses"> | null; members: Set<string> } | null };
  if (c.asBusiness) return c.asBusiness;
  const s = c.scope;
  if (!s) return null;
  if (s.owner) return s.owner;
  if (s.only) return s.only;
  if (s.pin) return s.pin;
  if (s.members.size === 1) return [...s.members][0] as Id<"businesses">;
  return null;
}

/** MT3: a sign-in started in one business is finished in that one only (its owner may have switched meanwhile). */
export const startedHere = (ctx: object, row: Pick<Doc<"oauthStates">, "startedFor">) => !row.startedFor || row.startedFor === businessInScope(ctx);

/**
 * Step 6: a client account's memberships come from its invites: one client membership in each business that has a
 * live invite for this email (MT1: an invite that names no business adds none). Run when the
 * account is made and at every sign-in, so an invite from a second business takes effect too.
 */
export async function syncClientMemberships(ctx: MutationCtx, email: string, userId: Id<"users">): Promise<number> {
  const e = email.trim().toLowerCase();
  // Phase 7 reviews (M1): only invites that still work (D134's 14 days, unless accepted) add a business.
  const invites = (await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", e)).collect()).filter((i) => clientLive(i));
  let made = 0;
  for (const i of invites) {
    if (!i.businessId) continue;
    if (await ensureMembership(ctx, i.businessId, e, "client", userId)) made++;
  }
  return made;
}

/**
 * Phase 3c step 4 · vendors (D94): one login across the businesses a vendor works for. A vendor membership for each
 * business with a live (not archived) vendor record for this email that has been invited to the portal. Marks each of
 * those records joined. Trusted code only (sign-in, and the owner's invite). Returns how many it added.
 */
export async function syncVendorMemberships(ctx: MutationCtx, email: string, userId?: Id<"users">): Promise<number> {
  const e = email.trim().toLowerCase();
  // Phase 7 reviews (M1): only portal invites that still work (D134's 14 days, unless they joined) add a business.
  const rows = (await ctx.db.query("vendors").withIndex("by_email", (q) => q.eq("email", e)).collect()).filter((x) => vendorLive(x));
  let made = 0;
  for (const x of rows) {
    if (!x.businessId) continue; // MT1: a vendor record that names no business joins none
    if (await ensureMembership(ctx, x.businessId, e, "vendor", userId)) made++;
    if (userId && !x.joinedAt) await ctx.db.patch(x._id, { joinedAt: Date.now() });
  }
  return made;
}

/** Phase 5e: a team invite that can still be accepted (not cancelled, not used, not past its 14 days). */
export async function liveTeamInvite(ctx: QueryCtx | MutationCtx, email: string): Promise<Doc<"teamInvites"> | null> {
  const e = email.trim().toLowerCase();
  const now = Date.now();
  const rows = (await ctx.db.query("teamInvites").withIndex("by_email", (q) => q.eq("email", e)).collect())
    .filter((i) => !i.revokedAt && !i.acceptedAt && !i.declinedAt && i.expiresAt > now).sort((a, b) => a.createdAt - b.createdAt);
  // Two businesses can each invite the same email (neither can see the other's invites): a new team login joins the first;
  // the other waits for their answer in the switcher (MT3, lib/joining.ts).
  for (const i of rows) if (i.businessId && !(await closing(ctx, i.businessId))) return i;
  return null;
}

/**
 * Phase 5e: a team login's membership comes from its invite. Run only once the email is proved (the 6-digit code), and
 * at later sign-ins: the newest live invite becomes a team membership in its business with that role's switches, and is
 * marked accepted (the oldest live one, if two businesses invited the same email). One business per team login. Trusted code only (auth.ts). Returns true if it made one.
 */
export async function syncTeamMembership(ctx: MutationCtx, email: string, userId: Id<"users">): Promise<boolean> {
  const e = email.trim().toLowerCase();
  const inv = await liveTeamInvite(ctx, e);
  if (!inv?.businessId) return false;
  const now = Date.now();
  const ms = await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", e)).collect();
  // never alongside an owner, client or vendor membership (team.invite refuses those emails; this is the backstop)
  if (ms.some((m) => !m.revokedAt && m.role !== "team")) return false;
  const live = ms.find((m) => !m.revokedAt && m.role === "team");
  if (live && live.businessId !== inv.businessId) return false; // one business per team login
  const biz = await ctx.db.get(inv.businessId);
  const perms = rolePerms(biz?.teamRoles, inv.teamRole);
  if (live) await ctx.db.patch(live._id, { teamRole: inv.teamRole, perms, userId, invitedBy: inv.invitedBy });
  else await ctx.db.insert("memberships", { businessId: inv.businessId, email: e, role: "team", teamRole: inv.teamRole, perms, userId, invitedBy: inv.invitedBy, createdAt: now });
  await ctx.db.patch(inv._id, { acceptedAt: now, userId });
  return true;
}
