// Wrangler Portal, MT4 (Heston, Dec 22): what every email asks before it leaves (lib/email.ts, the one door out).
//   paused   the business is paused: nothing of its goes out, and what was held isn't sent later.
//   limit    a business still on the starting limits (lib/newLimits.ts) has sent today's emails.
// Codes, signed copies and receipts go also at the limit and don't count towards it; they have a higher one of their own.
import { v } from "convex/values";
import { internalMutation as rawInternalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { asBusinessArg } from "./lib/functions";
import { pauseOf } from "./lib/paused";
import { STILL_SENT, isReadOnly } from "./lib/readOnly";
import { ALL_MUST_A_DAY, ALL_NEW_A_DAY, ALWAYS_A_DAY, ALWAYS_SENT, EMAILS_A_DAY, PORTALS_OWN, allMustKey, allNewKey, alwaysKey, countOf, emailKey, onNewLimits } from "./lib/newLimits";

export const ask = rawInternalMutation({
  args: { ...asBusinessArg, business: v.string(), kind: v.string() },
  handler: async (ctx, { business, kind }): Promise<"ok" | "paused" | "limit"> => {
    const id = ctx.db.normalizeId("businesses", business);
    if (!id || PORTALS_OWN.has(kind)) return "ok"; // (a business that's been deleted: its last emails are the platform's to send)
    if (await pauseOf(ctx, id)) return "paused";
    if (!ALWAYS_SENT.has(kind) && !STILL_SENT.has(kind) && (await isReadOnly(ctx, id))) return "paused"; // MT5-D9: it sends nothing new
    if (!(await onNewLimits(ctx, id))) return "ok";
    const must = ALWAYS_SENT.has(kind), counts = [[must ? alwaysKey(id) : emailKey(id), must ? ALWAYS_A_DAY : EMAILS_A_DAY], [must ? allMustKey() : allNewKey(), must ? ALL_MUST_A_DAY : ALL_NEW_A_DAY]] as const;
    for (const [key, max] of counts) if ((await countOf(ctx, key)) >= max) return "limit";
    // Every new business together: their codes and copies have a count apart from the rest, so ordinary email can't stop them.
    // The admin hears when either is used up (Site watch).
    if ((await countOf(ctx, counts[1][0])) === counts[1][1] - 1) await ctx.scheduler.runAfter(0, internal.siteWatch.jobFailed, { name: "new businesses' email", error: `All new businesses together have sent today's ${counts[1][1]} ${must ? "codes, copies and receipts" : "emails"}. More wait until tomorrow (UTC).` });
    for (const [key] of counts) {
      const row = await ctx.db.query("rateLimits").withIndex("by_key", (q) => q.eq("key", key)).unique();
      if (row) await ctx.db.patch(row._id, { count: row.count + 1 });
      else await ctx.db.insert("rateLimits", { key, count: 1, hour: Math.floor(Date.now() / 3_600_000) });
    }
    return "ok";
  },
});
