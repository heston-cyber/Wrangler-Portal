// C-181 (Heston, Dec 23: "Images should load a thumbnail preview as well as videos and links"): what a web page says
// about itself, for the small card under a message, and which address in a message is looked at. Words only: nothing from
// the page is run, and every answer is plain text that the pages show as text. The fetching is lib/safeFetch.ts.

const URLS = /https:\/\/[^\s<>"'`]{4,1000}/i;
/** Words in an address that mark it as someone's own key, a one-time link or a signed file: opening one could use it up. */
const KEYED = /[?&#;/_-](tokens?|key|sig|signature|code|password|passcode|pass|pwd|pw|auth|secret|otp|invites?|invitation|join|accept|session|jwt|ticket|reset|unsubscribe|unsub|optout|verify|verification|confirm|confirmation|magic|activate|activation|login|signin|sso|oauth|callback|redeem|claim|click|upn|once|onetime|expires)(?![a-z])/i;
/** Sites whose links are for one person or one opening: secrets that show once, and the counters email senders put in front of a link. */
const ONCE = /(^|\.)(pwpush\.com|onetimesecret\.com|privnote\.com|1ty\.me|sendgrid\.net|mailgun\.org|list-manage\.com|mandrillapp\.com|hubspotlinks\.com|rs6\.net|mailchi\.mp|safelinks\.protection\.outlook\.com|urldefense\.com|docusign\.net|hellosign\.com)$/i;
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
  u.hostname = host; u.hash = "";
  return u;
}
/** The same, and one the server may open by itself: not the portal's own, and none that looks like someone's own key or a
 *  one-time link, since opening that could use it up. Asked of the address in the message, of everywhere it redirects to,
 *  and of its picture. It can't know every such link: the ones that say nothing about themselves are still opened. */
export function mayLook(raw: string): URL | null {
  const u = okUrl(raw);
  if (!u || OURS.test(u.hostname) || ONCE.test(u.hostname)) return null;
  const said = raw.replace(/^[a-z]+:\/\/[^/?#]*/i, "").replace(/%([2-7][0-9a-f])/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))); // letter by letter, so one bad escape can't hide the rest
  return KEYED.test(said) ? null : u;
}
/** The first address in a message worth a card, or null. */
export function linkIn(text: string): string | null {
  const raw = URLS.exec(text)?.[0].replace(/[.,;:!?)\]}'"…]+$/, "");
  return raw && mayLook(raw) ? raw : null;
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
  const t = decode(s.slice(0, max * 8)).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\u034f\u115f\u1160\u180b-\u180f\u2800\u3164\uffa0]/gu, " ").replace(/\s+/g, " ").trim();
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
export const pictureAt = (src: string, at: string) => { try { return mayLook(new URL(src, at).href)?.href ?? null; } catch { return null; } };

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

/** How many pixels a picture says it has, from its header, so one that would fill a phone's memory is never kept. */
export function pictureSize(b: Uint8Array): { w: number; h: number } | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), type = pictureType(b);
  try {
    if (type === "image/png") return { w: v.getUint32(16), h: v.getUint32(20) };
    if (type === "image/gif") return null; // each of its pictures says its own size, whatever the file says: not used
    if (type === "image/webp") {
      const kind = String.fromCharCode(...b.subarray(12, 16)), three = (i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
      if (kind === "VP8X" && b.length > 29) return { w: three(24) + 1, h: three(27) + 1 };
      if (kind === "VP8 ") return { w: v.getUint16(26, true) & 0x3fff, h: v.getUint16(28, true) & 0x3fff };
      if (kind === "VP8L") { const n = v.getUint32(21, true); return { w: (n & 0x3fff) + 1, h: ((n >>> 14) & 0x3fff) + 1 }; }
      return null;
    }
    if (type !== "image/jpeg") return null;
    for (let i = 2; i + 9 < b.length;) { // from part to part, up to the one that says its size
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; } // these say no length
      if (m === 0xd8) return null; // a second picture inside
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: v.getUint16(i + 7), h: v.getUint16(i + 5) };
      const n = v.getUint16(i + 2);
      if (n < 2) return null;
      i += 2 + n;
    }
  } catch { /* cut short */ }
  return null;
}
/** Whether a picture is really one, and small enough to show in a list. */
export const showable = (b: Uint8Array, side: number) => { const s = pictureSize(b); return !!s && s.w > 0 && s.h > 0 && s.w <= side && s.h <= side && s.w * s.h <= 20_000_000; };
