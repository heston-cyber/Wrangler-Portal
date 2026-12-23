// MT5 step 2 (Heston, Dec 23): WP's own plans, what each one includes, and who takes a seat. The platform admin puts a
// business on a plan (platform.ts setPlan), or its owner buys one (wpBilling.ts); a business without one has no limits, as
// before. The device numbers are only counted so far (lib/deviceLimit.ts): the limits go on last, on Heston's own go.
// (The `plans` table is something else: a business's own service plans for its clients.)
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

type Ctx = QueryCtx | MutationCtx;
export type PlanKind = "freelancer" | "multi" | "agency";
/** `seats`: how many people (the owner, the team and invites still waiting). The device numbers are for each person
 *  (MT5-D1, D3). `cents`: a month's price; none: agreed later. */
export type PlanTerms = { kind: PlanKind; name: string; seats: number; mobile: number; desktop: number; web: number; cents: number | null;
  /** Video kept, and transcripts a calendar month (UTC). none: as agreed, so WP doesn't stop at a number (Agency). */
  bytes: number | null; seconds: number | null };
export const PLAN_NAMES: Record<PlanKind, string> = { freelancer: "Freelancer", multi: "Multi-user", agency: "Agency" };
/** MT5-D7: a month's price. A new price also needs a new version in lib/wpStripe.ts. */
export const PLAN_CENTS = { freelancer: 3900, multi: 9900 } as const;
/** The two plans with set terms (MT5-D1, D3, D7). An Agency's own are on its record, as agreed with it. */
const SET: Record<Exclude<PlanKind, "agency">, Omit<PlanTerms, "kind" | "name">> = {
  freelancer: { seats: 1, mobile: 1, desktop: 1, web: 1, cents: PLAN_CENTS.freelancer, bytes: 500e9, seconds: 20 * 3600 },
  multi: { seats: 3, mobile: 1, desktop: 1, web: 1, cents: PLAN_CENTS.multi, bytes: 1500e9, seconds: 60 * 3600 },
};
export const MAX_SEATS = 500, MAX_DEVICES = 20, MAX_CENTS = 10_000_000;

/** What a business's plan includes; null when it isn't on one. */
export function termsOf(b: Pick<Doc<"businesses">, "plan"> | null | undefined): PlanTerms | null {
  const p = b?.plan;
  if (!p) return null;
  if (p.kind !== "agency") return { kind: p.kind, name: PLAN_NAMES[p.kind], ...SET[p.kind] };
  const a = p.agreed;
  return { kind: "agency", name: PLAN_NAMES.agency, seats: a?.seats ?? 1, mobile: a?.mobile ?? 1, desktop: a?.desktop ?? 1, web: a?.web ?? 1, cents: a?.cents ?? null, bytes: null, seconds: null };
}

/** Transcripts are counted by the calendar month (UTC). */
export const monthOf = (now = Date.now()) => new Date(now).toISOString().slice(0, 7);
export const monthSecondsOf = (b: Pick<Doc<"businesses">, "monthSeconds"> | null | undefined, now = Date.now()) => (b?.monthSeconds?.month === monthOf(now) ? b.monthSeconds.n : 0);

/** An invite that holds a seat: it can still be accepted (the same test as lib/joining.ts waitingFor). */
export const holdsSeat = (i: Doc<"teamInvites">, now = Date.now()) => !i.revokedAt && !i.acceptedAt && !i.declinedAt && i.expiresAt > now;

/** Who takes a seat, by email, so one person never takes two. Clients and vendors don't (MT5-D4). Needs a context that
 *  can read this business's team invites: its own owner's, or plain access. */
export async function seatsOf(ctx: Ctx, businessId: Id<"businesses">, now = Date.now()): Promise<{ used: number; waiting: number }> {
  const people = new Set((await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", businessId)).collect())
    .filter((m) => !m.revokedAt && (m.role === "owner" || m.role === "team")).map((m) => m.email));
  const waiting = new Set((await ctx.db.query("teamInvites").withIndex("by_business", (q) => q.eq("businessId", businessId)).collect())
    .filter((i) => holdsSeat(i, now) && !people.has(i.email)).map((i) => i.email));
  return { used: people.size + waiting.size, waiting: waiting.size };
}

const people = (n: number) => (n === 1 ? "1 person" : `${n} people`);
export const NO_SEAT = (p: PlanTerms) => p.kind === "freelancer"
  ? "Your Freelancer plan is for one person, so this invite wasn't sent. A bigger plan has room for a team."
  : `Every seat on your ${p.name} plan is taken (${people(p.seats)}, counting invites still waiting), so this invite wasn't sent. Remove someone, cancel an invite or move to a bigger plan.`;

/** Is there a seat for one more? Asked in the same step that makes the invite, so two at once can't both take the last one. */
export async function refuseNoSeat(ctx: MutationCtx, businessId: Id<"businesses">) {
  const p = termsOf(await ctx.db.get(businessId)), { used } = await seatsOf(ctx, businessId);
  if (p && used >= p.seats) throw new ConvexError(NO_SEAT(p));
  // A plan they're paying for on a page that's open now: nobody more than it has room for, until that's paid or given up.
  const wants = (await ctx.db.query("wpBilling").withIndex("by_business", (q) => q.eq("businessId", businessId)).first())?.wants;
  if (wants && wants.until > Date.now() && used >= wants.seats) throw new ConvexError(`The plan being paid for now is for ${people(wants.seats)}, so this invite wasn't sent. Try again once it's paid, or in an hour if you gave it up.`);
}
