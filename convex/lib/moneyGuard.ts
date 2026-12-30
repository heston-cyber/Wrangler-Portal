// C-197 (Heston, Dec 28 and 30): the connector does everything on the site except send contracts, invoices "or other
// money stuff". "It can even go as far as to add the links to email drafts, but it can't send an email draft with a link
// to a contract or invoice or other money stuff. I have to actually send those emails."
//
// This is the lock on that rule, and it doesn't depend on what Claude was told or believes: whatever the connector is
// about to send (a message, an Inbox note, an invite's words, a post) is read here first, and anything holding a link to
// a contract, an invoice, a quote, a proposal, a subscription or a place to pay is refused. siteGuard.ts also refuses
// every email of the portal's own that is about money (MONEY_JOBS), and siteActions.ts marks the buttons that are only
// Heston's (mode "owner").

const INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff]/g;

/** Text as a browser or a mail app would read it: look-alike characters folded, invisible ones out, %2F and &#47; undone. */
function plain(s: string): string {
  let t = s.normalize("NFKC").replace(INVISIBLE, "");
  for (let i = 0; i < 3; i++) {
    const was = t;
    t = t.replace(/&#x([0-9a-f]{1,6});?/gi, (m, h) => code(parseInt(h, 16), m)).replace(/&#(\d{1,7});?/g, (m, d) => code(Number(d), m))
      .replace(/&(?:sol|slash);/gi, "/").replace(/&period;/gi, ".").replace(/&colon;/gi, ":").replace(/&amp;/gi, "&")
      .replace(/%([0-7][0-9a-f])/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)));
    if (t === was) break;
  }
  return t.replace(INVISIBLE, "").replace(/\\/g, "/").replace(/[\u3002\uff0e\uff61]/g, ".");
}
const code = (n: number, was: string) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : was);

const TOKEN = "[A-Za-z0-9_-]{16,64}";
/** The portal's own pages about money, by the start of their path. */
const OURS: Array<[string, string]> = [
  [`i/+${TOKEN}`, "an invoice's pay link"], [`q/+${TOKEN}`, "a quote's link"], [`p/+${TOKEN}`, "a proposal's link"],
  [`sub/+${TOKEN}`, "a subscription's link"], [`x/+(?:c/+)?${TOKEN}`, "a contract's signing link"],
  ["(?:sign|payments|proposals|budget|vendor/+invoices|vendors/+payments|settings/+payments)(?![A-Za-z0-9_-])", "a contract's, proposal's or payment's page"],
];
const esc = (h: string) => h.replace(/[.]/g, "\\.");
const hostOf = (u: string | undefined) => { try { return u ? new URL(u).host.toLowerCase() : null; } catch { return null; } };
/** Our own addresses, with those set in the environment (the preview, a moved site), so a new one is covered the day it's set. */
const ourHosts = () => ["(?:[a-z0-9-]+\\.)*wranglerportal\\.com", ...[process.env.SITE_URL, process.env.PRODUCT_SITE_URL].map(hostOf).filter((h): h is string => !!h).map(esc)].join("|");
function onOurs(t: string): string | null {
  const sign = ["sign\\.(?:[a-z0-9-]+\\.)*wranglerportal\\.com", ...[hostOf(process.env.SIGN_SITE_URL)].filter((h): h is string => !!h && h !== hostOf(process.env.SITE_URL)).map(esc)].join("|");
  if (new RegExp(`(?<![a-z0-9-])(?:${sign})(?![a-z0-9-])`, "i").test(t)) return "a contract's signing link";
  for (const [path, what] of OURS) {
    if (new RegExp(`(?<![a-z0-9-])(?:${ourHosts()})(?::\\d+)?/+(?:#/*)?${path}`, "i").test(t)) return what;
    // The path with no address in front of it: what the portal's own rows hold ("/i/…"), or a redirect to one.
    if (new RegExp(`(?:^|[\\s"'(<=\\[])/${path}`, "i").test(t)) return what;
  }
  return null;
}
/** Places to pay or sign that aren't ours. */
const ELSEWHERE: Array<[string, string]> = [
  ...["stripe.com", "stripe.me", "paypal.com", "paypal.me", "venmo.com", "cash.app", "cash.me", "squareup.com", "square.link", "square.site", "squareinvoices.com", "wise.com", "zellepay.com", "bill.com", "waveapps.com", "freshbooks.com",
    "intuit.com", "quickbooks.com", "xero.com", "zohoinvoice.com", "invoiceninja.com", "honeybook.com", "dubsado.com", "bonsai.com", "hellobonsai.com", "gocardless.com", "plaid.com", "melio.com", "meliopayments.com", "invoicehome.com", "buymeacoffee.com", "ko-fi.com"].map((h) => [h, "a payment link"] as [string, string]),
  ...["docusign.com", "docusign.net", "pandadoc.com", "hellosign.com", "sign.dropbox.com", "dropboxsign.com", "echosign.com", "adobesign.com", "signnow.com", "signwell.com", "eversign.com"].map((h) => [h, "a contract's signing link"] as [string, string]),
  ...["bit.ly", "bitly.com", "tinyurl.com", "t.co", "goo.gl", "ow.ly", "is.gd", "v.gd", "rebrand.ly", "buff.ly", "shorturl.at", "cutt.ly", "rb.gy", "t.ly", "lnkd.in", "tiny.cc", "s.id", "shorturl.com", "dub.sh"].map((h) => [h, "a shortened link, which hides where it goes (use the full address)"] as [string, string]),
];
const HOSTS = ELSEWHERE.map(([h, what]) => [new RegExp(`(?<![a-z0-9-])(?:[a-z0-9-]+\\.)*${h.replace(/\./g, "\\.")}(?![a-z0-9-]|\\.[a-z0-9-])`, "i"), what] as const);

/** What kind of money link this text holds, in words, or null. */
export function moneyLinkIn(text: string): string | null {
  if (!text || !/[./]|&#|%|\u3002|\uff0e|\uff61|\\/.test(text)) return null;
  const t = plain(text);
  const ours = onOurs(t);
  if (ours) return ours;
  const links = t.replace(/[^\s@/:<>"'(]+@[a-z0-9.-]+\.[a-z]{2,}(?![\w/])/gi, " "); // someone's address at such a company isn't a link
  for (const [re, what] of HOSTS) if (re.test(links)) return what;
  return null;
}

/** Every piece of text in a value, and the runs of text a page's editor splits into pieces (a link half in bold is still
 *  one link to whoever reads it). */
export function moneyLinkInAny(x: unknown, depth = 0): string | null {
  if (depth > 40 || x === null || x === undefined) return null;
  if (typeof x === "string") {
    const hit = moneyLinkIn(x);
    if (hit) return hit;
    // A page or board kept as text: read as what it is.
    if (x.length > 1 && (x[0] === "{" || x[0] === "[")) { try { return moneyLinkInAny(JSON.parse(x), depth + 1); } catch { /* plain text */ } }
    return null;
  }
  if (Array.isArray(x)) {
    const run = x.map((y) => (y && typeof y === "object" && typeof (y as { text?: unknown }).text === "string" ? (y as { text: string }).text : "")).join("");
    const hit = run ? moneyLinkIn(run) : null;
    if (hit) return hit;
    for (const y of x) { const h = moneyLinkInAny(y, depth + 1); if (h) return h; }
    return null;
  }
  if (typeof x === "object") for (const [k, y] of Object.entries(x as Record<string, unknown>)) {
    const h = moneyLinkIn(k) ?? moneyLinkInAny(y, depth + 1);
    if (h) return h;
  }
  return null;
}

/** Files that could be a contract or an invoice: Claude can't send one, because nobody can tell from here what it says. */
const PAPERS = /\.(pdf|docx?|pages|odt|rtf|xlsx?|numbers|csv|html?|eml|zip)$/i;
const PAPER_TYPES = /pdf|msword|officedocument|opendocument|rtf|html|csv|excel|zip/i;
export function paperIn(x: unknown, depth = 0): string | null {
  if (depth > 12 || !x || typeof x !== "object") return null;
  if (Array.isArray(x)) { for (const y of x) { const h = paperIn(y, depth + 1); if (h) return h; } return null; }
  const o = x as Record<string, unknown>;
  const name = [o.name, o.fileName, o.filename].find((n) => typeof n === "string") as string | undefined;
  const type = [o.contentType, o.mimeType, o.mime, o.type].find((n) => typeof n === "string") as string | undefined;
  const file = o.storageId ?? o.fileId;
  if (typeof file === "string" && ((name && PAPERS.test(name.trim())) || (type && PAPER_TYPES.test(type)))) return name ?? "a document";
  for (const y of Object.values(o)) { const h = paperIn(y, depth + 1); if (h) return h; }
  return null;
}

export const MONEY_REFUSED = (what: string) => `Nothing was sent: it holds ${what}. Only the owner sends contracts, invoices, quotes, proposals and anything to do with paying. Draft it for them with the link in it, and they send it.`;
