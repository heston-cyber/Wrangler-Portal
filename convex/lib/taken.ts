// MT4 (Heston, Dec 22): names a business or its owner can't take, because clients would think it's us: WranglerPortal,
// Wrangler Productions, Hill Creative and Heston Hill, however they're spelled (spacing, accents, lookalike letters and
// digits don't get around it). "Wrangler Ranch Films", "Cat Wrangler Productions", "Uphill Creative" and "Cheston Hill" are
// other people's names, and fine.
import { nameKey } from "./names";

const SAME: Record<string, string> = { "ɑ": "a", "ɡ": "g", "ı": "l", "ɩ": "l", "ɭ": "l", "ɫ": "l", "ɪ": "l", "ʟ": "l", "ɴ": "n", "ʀ": "r", "ʜ": "h", "ᴡ": "w", "ᴘ": "p", "ᴏ": "o", "ᴇ": "e", "ᴀ": "a", "ɢ": "g", "ø": "o", "ł": "l", "ѡ": "w", "ԝ": "w", "ꮃ": "w", "Ꮃ": "w", "ꮲ": "p", "Ꮲ": "p", "ƿ": "p", "@": "a", "$": "s", "0": "o", "1": "l", "3": "e", "5": "s", "i": "l", "|": "l", "!": "l" };
/** A name as the eye reads it: no spacing or marks, letters that look alike are the same letter. */
const fold = (x: string) => [...nameKey(x.normalize("NFKD").replace(/\p{M}/gu, "")).normalize("NFKD").replace(/\p{M}/gu, "")].map((c) => SAME[c] ?? c).join("").replace(/vv/g, "w").replace(/[^a-z0-9]+/g, "");
/** A word, however many times each letter is repeated. */
const word = (w: string) => fold(w).replace(/(.)\1*/g, "$1+");
const any = (...words: string[]) => `(?:${words.map(word).join("|")})`;

const END = `${any("inc", "llc", "ltd", "co", "corp", "company", "com")}?$`; // how a company's name ends
const FILL = ["the", "client", "customer", "video", "official", "online", "hq", "by", "from"]; // words that change nothing
const OURS = ["portal", "production", "prod", "review", "sign", "support", "team", "help", "desk", "admin", "billing", "security", "payment", "account", "official", "inbox", "docs", "login"]; // what makes "Wrangler …" sound like the portal
const LIKE_US = [
  new RegExp(`${word("wrangler")}${any("portal")}`), // wherever it stands
  new RegExp(`^${any("the")}?${word("wrangler")}s?${any("production")}`),
  new RegExp(`^${any("the")}?${word("wrangler")}s?(?:${any(...FILL, ...OURS, "app")}s?)*${END}`),
  new RegExp(`^${any("the")}?wp(?:${any(...FILL, ...OURS)}s?)*${END}`),
  new RegExp(`^${any("the")}?${word("hill")}s?${word("creative")}s?${any("group", "studio", "agency", "media", "film", "video", "production", "team", "support")}?s?${END}`),
  new RegExp(`^${any("mr")}?${word("heston")}[a-z]?${word("hill")}s?${any("business", "film", "production", "creative", "studio", "media", "video")}?s?${END}`),
  new RegExp(`^${word("hill")}${word("heston")}[a-z]?$`),
];

export function takenName(name: string): boolean {
  const k = fold(name);
  return LIKE_US.some((r) => r.test(k));
}
export const TAKEN = "That name is too close to ours. Use your own business's name.";
export const TAKEN_PERSON = "That name is too close to ours. Use your own first and last name.";

/** Names only the platform's own people use, lower-case (security review, Oct 23): OWNER_NAMES, else the portal's own list. */
export const ownerNames = () => new Set((process.env.OWNER_NAMES || "Heston,Heston Hill,Wrangler,Wrangler Productions,Claude").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
/** Is this one of them, compared the way company names are: spacing, invisible characters and lookalike letters don't get
 *  around it (review, Dec 22, L2); or one that would look like us (MT4). For a person's name, wherever they type it. */
export const reservedName = (name: string) => { const k = nameKey(name); return takenName(name) || [...ownerNames()].some((n) => nameKey(n) === k); };
