// MT4 (Heston, Dec 22): names a business or its owner can't take, because clients would think it's us: WranglerPortal,
// Wrangler Productions, Hill Creative and Heston Hill, however they're spelled (spacing, accents, lookalike letters and
// digits don't get around it). "Wrangler Ranch Films", "Cat Wrangler Productions", "Uphill Creative" and "Cheston Hill" are
// other people's names, and fine.
import { nameKey } from "./names";

const SAME: Record<string, string> = { "ɑ": "a", "ɡ": "g", "ı": "l", "ɩ": "l", "ɭ": "l", "ɫ": "l", "ɪ": "l", "ʟ": "l", "ɴ": "n", "ʀ": "r", "ʜ": "h", "ᴡ": "w", "ᴘ": "p", "ᴏ": "o", "ᴇ": "e", "ᴀ": "a", "ɢ": "g", "ø": "o", "ł": "l", "ѡ": "w", "ԝ": "w", "ꮃ": "w", "Ꮃ": "w", "ꮲ": "p", "Ꮲ": "p", "ƿ": "p", "@": "a", "$": "s", "0": "o", "1": "l", "3": "e", "5": "s", "i": "l", "|": "l", "!": "l" };
/** A name as the eye reads it: no spacing or marks, letters that look alike are the same letter, a repeated one counts once.
 *  "Hill" keeps its three strokes (as "h^"), or "Hi Creative" and "HL Creative" would read the same. */
const fold = (x: string) => [...nameKey(x.normalize("NFKD").replace(/\p{M}/gu, "")).normalize("NFKD").replace(/\p{M}/gu, "")].map((c) => SAME[c] ?? c).join("").replace(/vv/g, "w").replace(/[^a-z0-9]+/g, "").replace(/hl{3,}/g, "h^").replace(/(.)\1+/g, "$1");

// Read word by word instead of with one big pattern, which long made-up names could hang (review, Dec 22). `At` is every
// place in the name the words so far can end.
type At = ReadonlySet<number>;
const words = (...list: string[]) => list.flatMap((w) => [fold(w), fold(`${w}s`)]);
/** One of these words next. Where two words meet on the same letter it was folded into one, so a word may start on it. */
function next(k: string, at: At, list: readonly string[]): Set<number> {
  const out = new Set<number>();
  for (const p of at) for (const w of list) {
    if (k.startsWith(w, p)) out.add(p + w.length);
    if (p > 0 && k[p - 1] === w[0] && w.length > 1 && k.startsWith(w, p - 1)) out.add(p - 1 + w.length);
  }
  return out;
}
const or = (...sets: At[]): Set<number> => new Set(sets.flatMap((x) => [...x]));
/** Any number of these words, none included. */
function any(k: string, at: At, list: readonly string[]): Set<number> {
  const all = new Set(at);
  for (let now: At = at; now.size;) { now = new Set([...next(k, now, list)].filter((p) => !all.has(p))); for (const p of now) all.add(p); }
  return all;
}
const LEAD = words("the", "official", "team", "mr"); // in front of ours
const END = words("inc", "llc", "ltd", "co", "corp", "company", "com"); // how a company's name ends
const ends = (k: string, at: At) => or(at, next(k, at, END)).has(k.length);
const FILL = words("the", "client", "customer", "video", "online", "by", "from"); // words that change nothing
const OURS = words("portal", "production", "prod", "review", "sign", "support", "team", "help", "desk", "service desk", "admin", "billing", "security", "payment", "account", "official", "inbox", "docs", "login", "hq", "care", "verification"); // what makes "Wrangler …" sound like the portal
const AFTER = words("center", "department", "dept", "alert", "notice", "line", "office"); // after one of those
const HILL = words("group", "studio", "agency", "media", "film", "video", "production", "creative", "business", "owner", "jr", "sr");
const WRANGLER = words("wrangler"), PRODUCTION = words("production"), APP = words("app"), CREATIVE = words("creative"), HESTON = [fold("heston")], HILLS = words("hill"), WP = [fold("wp")], PORTALS = [fold("wrangler portal"), fold("wranglers portal")];

export function takenName(name: string): boolean {
  const k = fold(name);
  if (PORTALS.some((x) => k.includes(x))) return true; // wherever it stands
  const from = any(k, new Set([0]), LEAD);
  // "Wrangler", "The Wrangler Inc"; "Wrangler Productions" and whatever follows; "Wrangler Client Support Center"; "WP Portal".
  const w = next(k, from, WRANGLER), wp = next(k, from, WP);
  if (next(k, w, PRODUCTION).size) return true;
  for (const [at, ours] of [[w, [...OURS, ...APP]], [wp, OURS]] as const) if (ends(k, at) || ends(k, any(k, next(k, any(k, at, FILL), ours), [...FILL, ...ours, ...AFTER]))) return true;
  // "Hill Creative", "Hill Creative Films"; "Heston Hill", "Heston J. Hill", "Hill, Heston".
  const tail = [...HILL, ...OURS, ...AFTER], letter = (at: At) => or(at, new Set([...at].filter((p) => p < k.length).map((p) => p + 1)));
  if (ends(k, any(k, next(k, next(k, from, HILLS), CREATIVE), tail))) return true;
  if (ends(k, any(k, next(k, letter(next(k, from, HESTON)), HILLS), tail))) return true;
  return letter(next(k, next(k, from, HILLS), HESTON)).has(k.length);
}
export const TAKEN = "That name is too close to ours. Use your own business's name.";
export const TAKEN_PERSON = "That name is too close to ours. Use your own first and last name.";

/** Names only the platform's own people use, lower-case (security review, Oct 23): OWNER_NAMES, else the portal's own list. */
export const ownerNames = () => new Set((process.env.OWNER_NAMES || "Heston,Heston Hill,Wrangler,Wrangler Productions,Claude").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
/** Is this one of them, compared the way company names are: spacing, invisible characters and lookalike letters don't get
 *  around it (review, Dec 22, L2); or one that would look like us (MT4). For a person's name, wherever they type it. */
export const reservedName = (name: string) => { const k = nameKey(name); return takenName(name) || [...ownerNames()].some((n) => nameKey(n) === k); };
