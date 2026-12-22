// MT4 (Heston, Dec 22): the bot check on the public forms: Cloudflare Turnstile. The page shows its box and sends the token
// it gives; only this check counts. Cloudflare takes each token once, for five minutes.
// Heston pastes TURNSTILE_SITE_KEY (public) and TURNSTILE_SECRET into the Convex dashboard. Without both, the forms are
// closed: they never go unchecked.
import { SITE, SITE_DEFAULT, siteHost } from "./site";

export const NOT_A_PERSON = "We couldn't check that you're a person. Try again.";
/** Cloudflare's own test secrets (they start 1x, 2x or 3x and pass or fail everything): for the preview and the tests only. */
export const isTestSecret = (secret: string) => /^[123]x0{10}/.test(secret);

/** Cloudflare's public test pair, which passes everyone: the preview's, until it has keys of its own (nobody pastes any). */
const PREVIEW = "https://preview.wranglerportal.com", PREVIEW_KEYS = { siteKey: "1x00000000000000000000AA", secret: "1x0000000000000000000000000000000AA" };

export function turnstileKeys(): { siteKey: string; secret: string } | null {
  const siteKey = (process.env.TURNSTILE_SITE_KEY ?? "").trim(), secret = (process.env.TURNSTILE_SECRET ?? "").trim();
  if (!siteKey && !secret && SITE() === PREVIEW) return PREVIEW_KEYS;
  if (!siteKey || !secret || (isTestSecret(secret) && SITE() === SITE_DEFAULT)) return null; // a test secret on the live site is no check at all
  return { siteKey, secret };
}

/** Did a person on this site's own page just pass the check, on this form (`action`)? */
export async function isPerson(token: string, action: string): Promise<boolean> {
  const k = turnstileKeys();
  if (!k || !token || token.length > 2048) return false;
  try {
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ secret: k.secret, response: token }) });
    const j = (await r.json()) as { success?: boolean; hostname?: string; action?: string };
    if (!j.success) return false;
    return isTestSecret(k.secret) || (j.hostname === siteHost() && j.action === action);
  } catch { return false; }
}
