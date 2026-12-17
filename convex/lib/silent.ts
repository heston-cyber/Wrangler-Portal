// Dec 17 (Fable review M-C, Heston "onward"): a sign-in is happening. Called inside the sign-in's own mutation, just
// before its session is made (auth.ts beforeSessionCreation; appHandoff.redeem for an app's page). Its session's first
// check-in clears the row (security.seenDevice); two minutes on, security.silentClaim tells one still there.
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

export const SILENT_AFTER_MS = 120_000;

export async function silentStart(ctx: MutationCtx, userId: Id<"users">, page = false) {
  // Never refuse a sign-in over this (the library takes a throw here as "reject").
  try {
    const since = Date.now();
    await ctx.db.insert("silentSignins", { userId, since, ...(page ? { page: true } : {}) });
    await ctx.scheduler.runAfter(SILENT_AFTER_MS, internal.security.silentClaim, { userId, since });
  } catch (e) { console.error("silent sign-in check not started", String(e)); }
}
