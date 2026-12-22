// MT4 (Heston, Dec 22): names a business or its owner can't take, because clients would think it's us: WranglerPortal,
// Wrangler Productions and Hill Creative, however they're spelled (spacing, accents, lookalike letters and digits don't get
// around it). "Wrangler Ranch Films" and "Uphill Creative" are other people's names, and fine.
import { nameKey } from "./names";

const SAME: Record<string, string> = { "ɑ": "a", "ɡ": "g", "ı": "l", "ɩ": "l", "ɭ": "l", "ɫ": "l", "ɪ": "l", "ʟ": "l", "ɴ": "n", "ʀ": "r", "ʜ": "h", "ᴡ": "w", "ᴘ": "p", "ᴏ": "o", "ᴇ": "e", "ᴀ": "a", "ɢ": "g", "ø": "o", "ł": "l", "ѡ": "w", "ԝ": "w", "ƿ": "p", "@": "a", "$": "s", "0": "o", "1": "l", "3": "e", "5": "s", "i": "l", "|": "l", "!": "l" };
/** A name as the eye reads it: no spacing or marks, and letters that look alike are the same letter. */
const fold = (x: string) => [...nameKey(x.normalize("NFKD").replace(/\p{M}/gu, "")).normalize("NFKD").replace(/\p{M}/gu, "")].map((c) => SAME[c] ?? c).join("").replace(/vv/g, "w").replace(/[^a-z0-9]+/g, "");

// What would make "Wrangler …" or "WP …" sound like the portal itself.
const OURS = ["portal", "production", "review", "sign", "support", "team", "help", "admin", "billing", "security", "payment", "account", "app", "official", "desk", "service", "inbox", "docs", "login"].map(fold).join("|");
const WRANGLER = new RegExp(`wranglers?(the)?(${OURS})`), WP = new RegExp(`^(the)?wp(${OURS})s?$`), JUST = new Set(["wp", "wrangler", "wranglers", "thewrangler"].map(fold)), HILL = fold("hillcreative"), HESTON = fold("hestonhill");

export function takenName(name: string): boolean {
  const k = fold(name);
  return JUST.has(k) || WRANGLER.test(k) || WP.test(k) || k.startsWith(HILL) || k.includes(HESTON);
}
export const TAKEN = "That name is too close to ours. Use your own business's name.";
export const TAKEN_PERSON = "That name is too close to ours. Use your own name.";
