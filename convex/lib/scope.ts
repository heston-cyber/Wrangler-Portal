// Which businesses a call may reach, and the one rule that decides it for a record (used by lib/functions.ts and lib/narrow.ts).
import type { Id } from "../_generated/dataModel";

export type Scope = {
  owner: Id<"businesses"> | null;        // an owner: exactly this business
  members: Set<string>;                   // a client: these businesses
  pin: Id<"businesses"> | null;           // anyone else: the first business they reach
  only: Id<"businesses"> | null;          // step 6: set once a share or link is resolved; then only its business
  isOwner: boolean;
  client?: boolean;                       // MT3: signed in as a client: `members` is the one business they're in
  clientOf?: Set<string>;                 // MT3: every business this person is a client of (for private links only)
  place?: string;                         // MT3: the membership this call is for
  isTeam?: boolean;                       // Phase 5e: a team member: exactly `owner`'s business, like the owner (not an owner)
  visit?: boolean;                        // MT3: here by a private link (lib/functions.ts visit): `only`'s business, as anyone with that link
  paused?: boolean;                       // MT4: the business they're in is paused: `none` is set too, so they reach nothing (a vendor: only the other businesses they work for, when a call names one)
  trusted?: boolean;                      // MT4: server code acting for one business (a job, Stripe's events): a pause doesn't stop it recording
  none?: boolean;                         // MT1: a job that acts for no business: it reaches none, ever (it never pins)
};

export function allowed(scope: Scope, businessId: Id<"businesses"> | undefined | null): boolean {
  const b = businessId ?? null;
  if (!b) return false; // MT1: a record of no business is nobody's
  if (scope.none) return false; // MT1 review: a job acting for no business reaches none (it doesn't pin the first it reads)
  if (scope.isOwner || scope.isTeam) return b === scope.owner;
  if (scope.only) return b === scope.only;
  if (b && scope.members.has(b)) return true;
  if (scope.paused) return false; // MT4: only the ones above; it never takes up the first it reads
  if (scope.pin === null) { scope.pin = b; return true; }
  return b === scope.pin;
}
