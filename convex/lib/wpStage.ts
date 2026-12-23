// Wrangler Portal, MT5 step 4 (Heston, Dec 23: "Approved, all recommendations"): where a business is with paying for WP.
// Nothing here reads or writes anything, so every step of the clock can be tested.
//
//   none      it has no billing at all: every business from before plans, and any the platform admin keeps free
//   trial     14 days, no card (MT5-D8)
//   paid      its subscription is good
//   grace     its card failed: two weeks in which everything still works (MT5-D9)
//   readonly  staff can look and export, but not add or send. Clients can still sign, pay and download
//   lapsed    60 days later: paused, as MT4 pauses a business. Nothing is ever deleted, and paying brings it all back
export const DAY = 86_400_000;
export const TRIAL_DAYS = 14, GRACE_DAYS = 14, READONLY_DAYS = 60;

export type Stage = "none" | "trial" | "paid" | "grace" | "readonly" | "lapsed";
export type Why = "trial" | "card" | "ended";
export type Clock = {
  free?: boolean;        // the platform admin set its plan by hand, with nothing to pay
  ok?: boolean;          // Stripe says its subscription is good (paid, or with a card in its free days)
  failedAt?: number;     // when its card first failed, kept until a payment goes through
  endedAt?: number;      // when its last subscription ended
  trialEndsAt?: number;  // the free trial it started with
};
/** `readOnlyAt`, `pausedAt`: when each comes (or came), once something is wrong or a trial is running out. */
export type Standing = { stage: Stage; why: Why | null; readOnlyAt: number | null; pausedAt: number | null };

const from = (readOnlyAt: number, why: Why, before: Stage, now: number): Standing => {
  const pausedAt = readOnlyAt + READONLY_DAYS * DAY;
  return { stage: now >= pausedAt ? "lapsed" : now >= readOnlyAt ? "readonly" : before, why, readOnlyAt, pausedAt };
};

export function standingOf(c: Clock | null | undefined, now = Date.now()): Standing {
  const fine = (stage: Stage): Standing => ({ stage, why: null, readOnlyAt: null, pausedAt: null });
  if (!c || c.free) return fine("none");
  if (c.ok) return fine("paid");
  if (c.failedAt !== undefined) return from(c.failedAt + GRACE_DAYS * DAY, "card", "grace", now);
  // Someone who chose a plan and left it again before their trial was over still has the rest of it.
  const trialLeft = c.trialEndsAt !== undefined && c.trialEndsAt > now;
  if (c.endedAt !== undefined && !trialLeft) return from(Math.max(c.endedAt, c.trialEndsAt ?? 0), "ended", "readonly", now);
  if (c.trialEndsAt !== undefined) return from(c.trialEndsAt, "trial", "trial", now);
  return fine("none");
}
