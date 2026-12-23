// Wrangler Portal, MT5 step 4: is WP charging for itself on this deployment? On its own, so the guard of every save
// (lib/readOnly.ts) and billing itself (lib/wpBill.ts) ask the same thing.
import { isDemoDeployment } from "./demo";
import { SITE, SITE_DEFAULT } from "./site";
import { keyMode, platformKey } from "./stripeApi";

/** Off until WP_BILLING is "on": then no trial starts, nothing lapses and there's no Plan page. What's kept already still
 *  counts, so switching it off frees everyone at once (wpBill.ts stageNow). On the live site a Stripe test key is off too:
 *  real businesses can't buy a plan with a test card, and their free trial doesn't run against one (security review, Dec 23). */
export const billingOn = () => process.env.WP_BILLING === "on" && !isDemoDeployment() && !(SITE() === SITE_DEFAULT && keyMode(platformKey()) === "test");
