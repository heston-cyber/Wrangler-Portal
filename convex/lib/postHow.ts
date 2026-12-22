// Marketing: how each place a post goes to will be done at its time: by WP, or by a person (MK4).
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { businessInScope } from "./business";
import { PLATFORM_NAMES, isFormat, type Place, type Platform } from "./posts";
import { cantPost, connects, maybeText } from "./social";

/** Which places WP would post to itself, and why not the others. For the post's page, and at its time. */
export async function howItGoes(ctx: QueryCtx | MutationCtx, p: Pick<Doc<"posts">, "places" | "media" | "maybeUp">): Promise<{ platform: Platform; why: string | null; maybe?: boolean }[]> {
  const biz = businessInScope(ctx), out = [];
  for (const x of p.places.filter(isFormat)) {
    let why = cantPost(x as Place, p.media);
    if (!why && connects(x.platform)) {
      const on = x.platform;
      const r = biz ? await ctx.db.query("socialAccounts").withIndex("by_business_platform", (q) => q.eq("businessId", biz).eq("platform", on)).first() : null;
      if (!r?.accessToken) why = `${PLATFORM_NAMES[on]} isn't connected.`;
      else if (r.trouble) why = `The ${PLATFORM_NAMES[on]} sign-in stopped working.`;
    }
    // It could go, but the last try may have put it up already: a person looks first.
    const maybe = !why && connects(x.platform) && !!p.maybeUp?.includes(x.platform);
    out.push({ platform: x.platform, why: maybe ? maybeText(x.platform) : why, ...(maybe ? { maybe } : {}) });
  }
  return out;
}

