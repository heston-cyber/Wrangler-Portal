// C-181 (Heston, Dec 23: "Images should load a thumbnail preview as well as videos and links"): what a web page says
// about itself, for the small card under a message, and which address in a message is looked at. Words only: nothing from
// the page is run, and every answer is plain text that the pages show as text. The fetching is lib/safeFetch.ts.

const URLS = /https:\/\/[^\s<>"'`]{4,1000}/i;
/** Words in an address that mark it as someone's own key, a one-time link or a signed file: opening one could use it up. */
const KEYED = /[?&#;/](token|key|sig|signature|code|password|passcode|pass|pwd|auth|secret|otp|invite|session|jwt|access_token|ticket|reset|unsubscribe|verify|confirm|magic)([=/]|$)/i;
/** The portal's own pages and files, which open only for who may open them. */
const OURS = /(^|\.)(wranglerportal\.com|convex\.(site|cloud))$/i;

/** The address as it can be looked at, or null: https on its usual port, a real name on the public internet, no sign-in in it. */
export function okUrl(raw: string): URL | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (u.protocol !== "https:" || u.port || u.username || u.password || u.href.length > 2000) return null;
  if (host.includes(":") || host.startsWith("[") || /^[\d.]+$/.test(host)) return null; // a number, not a name (URL has already turned 0x7f.1 and 2130706433 into one)
  if (!/^([a-z0-9_]([a-z0-9_-]{0,62})\.)+[a-z][a-z0-9-]{1,62}$/.test(host)) return null;
  if (/\.(local|localhost|localdomain|internal|intranet|lan|home|corp|private|arpa|test|invalid|example|onion)$/.test(host)) return null;
  u.hash = "";
  return u;
}
/** The first address in a message worth a card, or null. */
export function linkIn(text: string): string | null {
  const raw = URLS.exec(text)?.[0].replace(/[.,;:!?)\]}'"…]+$/, "");
  const u = raw ? okUrl(raw) : null;
  return u && !KEYED.test(raw!.slice("https://".length)) && !OURS.test(u.hostname) ? u.href : null;
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", middot: "·", bull: "•", copy: "©", reg: "®", trade: "™" };
const decode = (s: string) => s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (all, dec, hex, name) => {
  if (name) return NAMED[name.toLowerCase()] ?? all;
  const n = dec ? Number(dec) : parseInt(hex, 16);
  return n >= 32 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : " ";
});
/** One line of plain text: no control characters, and none that turn the writing round or hide in it. */
export const plain = (s: unknown, max: number) => {
  if (typeof s !== "string") return "";
  const t = decode(s.slice(0, max * 8)).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, " ").replace(/\s+/g, " ").trim();
  return t.length > max ? `${[...t].slice(0, max - 1).join("").trim()}…` : t;
};

export type Card = { title: string; text: string; image: string | null };
/** A page's card, from its first part. Null when it has no title. */
export function cardOf(html: string, at: string): Card | null {
  const head = html.slice(0, 1_500_000), tags = new Map<string, string>();
  for (const m of head.matchAll(/<meta\s([^<>]{1,4000})>/gi)) {
    let key = "", content = "";
    for (const a of m[1].matchAll(/([a-z:_-]{1,30})\s{0,5}=\s{0,5}(?:"([^"]{0,3500})"|'([^']{0,3500})'|([^\s"'>]{1,2000}))/gi)) {
      const v = a[2] ?? a[3] ?? a[4] ?? "", k = a[1].toLowerCase();
      if (k === "property" || k === "name") key ||= v.toLowerCase(); else if (k === "content") content ||= v;
    }
    if (key && content && !tags.has(key)) tags.set(key, content);
    if (tags.size > 200) break;
  }
  const first = (...ks: string[]) => ks.map((k) => tags.get(k)).find((x) => x?.trim());
  const title = plain(first("og:title", "twitter:title") ?? /<title[^<>]{0,300}>([^<]{1,1000})/i.exec(head)?.[1], 140);
  if (!title) return null;
  const pic = first("og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src");
  return { title, text: plain(first("og:description", "twitter:description", "description"), 240), image: pic ? pictureAt(decode(pic.trim()), at) : null };
}
export const pictureAt = (src: string, at: string) => { try { return okUrl(new URL(src, at).href)?.href ?? null; } catch { return null; } };

/** YouTube and Vimeo say what a video is at an address made for that, much smaller than the page. */
export function oembedOf(url: string): string | null {
  const h = new URL(url).hostname.replace(/^(www|m)\./, "");
  if (h === "youtube.com" || h === "youtu.be") return `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`;
  if (h === "vimeo.com") return `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(url)}`;
  return null;
}
export function cardOfOembed(json: string, at: string): Card | null {
  let d: Record<string, unknown>;
  try { d = JSON.parse(json) as Record<string, unknown>; } catch { return null; }
  if (!d || typeof d !== "object") return null;
  const title = plain(d.title, 140);
  return title ? { title, text: plain(d.author_name, 100), image: typeof d.thumbnail_url === "string" ? pictureAt(d.thumbnail_url, at) : null } : null;
}

/** What a picture really is, by its first bytes, whatever its page called it. */
export function pictureType(b: Uint8Array): "image/jpeg" | "image/png" | "image/webp" | "image/gif" | null {
  const is = (at: number, ...x: number[]) => x.every((v, i) => b[at + i] === v);
  if (is(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (is(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (is(0, 0x52, 0x49, 0x46, 0x46) && is(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  if (is(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif";
  return null;
}
