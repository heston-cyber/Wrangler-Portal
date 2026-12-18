// Dec 17 (Fable review M-C, Heston "onward"): a sign-in is happening. Called inside the sign-in's own mutation, just
// before its session is made (auth.ts beforeSessionCreation; appHandoff.redeem for an app's page). Its session's first
// check-in clears the row (security.seenDevice); two minutes on, security.silentClaim tells one still there.
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { isDemoDeployment } from "./demo";

export const SILENT_AFTER_MS = 120_000;

/** A told row is kept this long, so a burst of silent sign-ins sends one email (re-check L2). */
export const SILENT_MAIL_GAP_MS = 600_000;

export async function silentStart(ctx: MutationCtx, userId: Id<"users">, page = false) {
  // The demo signs in again in place when its bar switches sides, and sends no email anyway (re-check L5).
  if (isDemoDeployment()) return;
  // Never refuse a sign-in over this (the library takes a throw here as "reject").
  try {
    const rowId = await ctx.db.insert("silentSignins", { userId, since: Date.now(), ...(page ? { page: true } : {}) });
    await ctx.scheduler.runAfter(SILENT_AFTER_MS, internal.security.silentClaim, { rowId });
  } catch (e) { console.error("silent sign-in check not started", String(e)); }
}
