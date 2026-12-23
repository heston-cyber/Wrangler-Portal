// Nov 2 · Settings › Notifications for the business owner, and the client's list (Heston: "email notifications for
// everything, with a notifications settings menu so every business, vendor and client can configure their
// notifications"). The vendor's list is in vendorPortal.ts (it works per business they work for). Every email is in
// lib/notify.ts; the check that skips a switched-off one is emails.switchedOff, on every send.
import { mutation, query, mutationAlways } from "./lib/functions";
import { v, ConvexError } from "convex/values";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireMe, requireSignedIn, viewerOf } from "./lib/access";
import { businessContact, businessInScope } from "./lib/business";
import { NOTICES } from "./lib/notify";
import { prefRow, setSwitch, viewFor } from "./lib/notifyPrefs";

/** A team member's own few (Channels, phase 3): the emails that go to them by name, switched for themself only. */
const TEAM_KEYS = new Set(NOTICES.filter((n) => n.team).map((n) => n.key));
async function ownerScope(ctx: QueryCtx | MutationCtx) {
  const v0 = await viewerOf(ctx);
  if (v0.kind === "team" && v0.businessId) return { me: { email: v0.email }, biz: v0.businessId, to: [v0.email.trim().toLowerCase()], team: true };
  const me = await requireMe(ctx);
  const biz = businessInScope(ctx);
  if (!biz) throw new ConvexError("Not allowed.");
  // The owner's emails go to the business contact address; a switch is set on each so it holds wherever the email
  // goes. D151 (Nov 4): no extra alert address for the first business.
  const c = await businessContact(ctx, biz);
  const to = [...new Set([me.email, c.ownerEmail].map((e) => e.trim().toLowerCase()).filter(Boolean))];
  return { me, biz, to, team: false };
}

export const owner = query({
  args: {},
  handler: async (ctx) => {
    const { me, biz, to, team } = await ownerScope(ctx);
    const row = await prefRow(ctx, me.email, biz);
    return { to, items: viewFor("owner", row).filter((i) => !team || TEAM_KEYS.has(i.key)) };
  },
});

export const setOwner = mutationAlways({
  args: { key: v.string(), on: v.boolean() },
  handler: async (ctx, { key, on }) => {
    const { biz, to, team } = await ownerScope(ctx);
    if (team && !TEAM_KEYS.has(key)) throw new ConvexError("Not allowed.");
    try { for (const e of to) await setSwitch(ctx, e, biz, "owner", key, on); } catch (e) { throw new ConvexError((e as Error).message); }
    return null;
  },
});

// ---------- the client (MT3, D2: for the business they're in now) ----------

export const client = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireSignedIn(ctx);
    const biz = me.kind === "client" ? businessInScope(ctx) : null;
    return { items: viewFor("client", biz ? await prefRow(ctx, me.email.toLowerCase(), biz) : null) };
  },
});

export const setClient = mutation({
  args: { key: v.string(), on: v.boolean() },
  handler: async (ctx, { key, on }) => {
    const me = await requireSignedIn(ctx);
    const biz = me.kind === "client" ? businessInScope(ctx) : null;
    try { if (biz) await setSwitch(ctx, me.email.toLowerCase(), biz, "client", key, on); } catch (e) { throw new ConvexError((e as Error).message); }
    return null;
  },
});
