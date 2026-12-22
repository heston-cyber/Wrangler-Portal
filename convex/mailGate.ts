// Wrangler Portal, MT4 (Heston, Dec 22): what every email asks before it leaves (lib/email.ts, the one door out).
//   paused   the business is paused: nothing of its goes out, and what was held isn't sent later.
//   limit    a business still on the starting limits (lib/newLimits.ts) has sent today's emails.
// Codes, signed copies and receipts go also at the limit and don't count towards it; they have a higher one of their own.
import { v } from "convex/values";
import { internalMutation as rawInternalMutation } from "./_generated/server";
import { asBusinessArg } from "./lib/functions";
import { pauseOf } from "./lib/paused";
import { ALL_NEW_A_DAY, ALWAYS_A_DAY, ALWAYS_SENT, EMAILS_A_DAY, PORTALS_OWN, allNewKey, alwaysKey, countOf, emailKey, onNewLimits } from "./lib/newLimits";

export const ask = rawInternalMutation({
  args: { ...asBusinessArg, business: v.string(), kind: v.string() },
  handler: async (ctx, { business, kind }): Promise<"ok" | "paused" | "limit"> => {
    const id = ctx.db.normalizeId("businesses", business);
    if (!id || PORTALS_OWN.has(kind)) return "ok"; // (a business that's been deleted: its last emails are the platform's to send)
    if (await pauseOf(ctx, id)) return "paused";
    if (!(await onNewLimits(ctx, id))) return "ok";
    const must = ALWAYS_SENT.has(kind), counts = [[must ? alwaysKey(id) : emailKey(id), must ? ALWAYS_A_DAY : EMAILS_A_DAY], [allNewKey(), ALL_NEW_A_DAY]] as const;
    for (const [key, max] of counts) if ((await countOf(ctx, key)) >= max) return "limit";
    for (const [key] of counts) {
      const row = await ctx.db.query("rateLimits").withIndex("by_key", (q) => q.eq("key", key)).unique();
      if (row) await ctx.db.patch(row._id, { count: row.count + 1 });
      else await ctx.db.insert("rateLimits", { key, count: 1, hour: Math.floor(Date.now() / 3_600_000) });
    }
    return "ok";
  },
});
