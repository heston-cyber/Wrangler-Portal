// MT4 step 4: may anyone make a business now? The platform admin's switch (platform.ts), and the reasons it must stay
// closed whatever the switch says. Asked again at every step of signing up, not only when the switch is turned: a bot check
// that was taken away later closes it again.
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { SITE, SITE_DEFAULT } from "./site";
import { TERMS } from "./terms";
import { turnstileKeys } from "./turnstile";

/** MT4-D7: not on the live site before the lawyer's terms are in, nor anywhere without the bot check. */
export const whyClosed = () => (!turnstileKeys() ? "The bot check isn't set up yet." : !TERMS && SITE() === SITE_DEFAULT ? "It opens after plans are live and your lawyer's terms are in." : null);
export const signupOpen = async (ctx: QueryCtx | MutationCtx) => !whyClosed() && !!(await ctx.db.query("signupMode").withIndex("by_key", (q) => q.eq("key", "signup")).unique())?.open;
