// C-058 (Dec 19): Apple (iCloud) calendars over CalDAV (RFC 4791, RFC 6578 sync). Signs in with the Apple ID and an
// app-specific password (HTTP Basic, over HTTPS only), finds the account's calendar home, lists its calendars, reads
// events in a window, follows changes with sync tokens, and writes plain events with ETags so an edit made on the iPhone
// meanwhile is never silently overwritten (412: read again first).
// Only Apple's own servers are ever called: the start is fixed (caldav.icloud.com) and every address the server hands
// back must be https on caldav.icloud.com or pNN-caldav.icloud.com, so a crafted answer can't send the password elsewhere.
import { all, escapeXml, one, parseXml, textOf, type XNode } from "./xml";

export const APPLE_START = "https://caldav.icloud.com/";
const TIMEOUT = 20_000;
export class AppleRefused extends Error {}      // 401 (403 while signing in): wrong Apple ID or password, or it was deleted at Apple
export class AppleForbidden extends Error {}    // 403/405 on a write: Apple keeps that calendar read-only
export class AppleChanged extends Error {}      // 412: the event changed on Apple's side since the portal read it
export class AppleTokenGone extends Error {}    // the sync token expired: read the calendar in full again

/** Only https to Apple's calendar hosts (caldav.icloud.com and pNN-caldav.icloud.com), default port (review L4). */
export function appleUrl(href: string, base: string): string {
  const u = new URL(href, base);
  if (u.protocol !== "https:" || !/^(p\d{1,3}-)?caldav\.icloud\.com$/.test(u.hostname) || u.port || u.username || u.password) throw new Error("Apple's calendar server pointed somewhere else.");
  u.hash = "";
  return u.toString();
}

export type Dav = (method: string, url: string, body?: string, headers?: Record<string, string>) => Promise<{ status: number; text: string; etag: string | null }>;
export type Fetcher = typeof fetch;
export function dav(appleId: string, password: string, f: Fetcher = fetch): Dav {
  const auth = `Basic ${btoa(unescape(encodeURIComponent(`${appleId}:${password}`)))}`;
  return async (method, url, body, headers = {}) => {
    const target = appleUrl(url, APPLE_START);
    const r = await f(target, { method, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT), headers: { authorization: auth, ...(body ? { "content-type": headers["content-type"] ?? "application/xml; charset=utf-8" } : {}), ...headers }, body });
    // Review M6: only 401 means the Apple ID or password is refused; a 403 is one request Apple won't allow (a read-only
    // calendar, an old sync token), handled where it happens.
    if (r.status === 401) throw new AppleRefused(String(r.status));
    if (Number(r.headers.get("content-length") ?? 0) > 20_000_000) throw new Error("Apple's answer is too big."); // review L5
    const text = await r.text();
    if (text.length > 20_000_000) throw new Error("Apple's answer is too big.");
    return { status: r.status, text, etag: r.headers.get("etag") };
  };
}
const ok = (s: number) => s >= 200 && s < 300;
const xmlBody = (inner: string) => `<?xml version="1.0" encoding="utf-8"?>\n${inner}`;
const statusOf = (n: XNode | undefined) => { const m = /\s(\d{3})\s/.exec(` ${textOf(one(n, "status"))} `); return m ? +m[1] : 200; };

/** Signs in and finds the calendar home. Throws AppleRefused for a wrong Apple ID or password. */
export async function discover(call: Dav): Promise<{ principal: string; home: string }> {
  const r1 = await call("PROPFIND", APPLE_START, xmlBody(`<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>`), { depth: "0" });
  if (r1.status === 403) throw new AppleRefused("403");
  if (r1.status !== 207) throw new Error(`Apple didn't answer (${r1.status}).`);
  const ph = textOf(one(one(parseXml(r1.text), "current-user-principal"), "href"));
  if (!ph) throw new Error("Apple didn't say whose calendars these are.");
  const principal = appleUrl(ph, APPLE_START);
  const r2 = await call("PROPFIND", principal, xmlBody(`<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>`), { depth: "0" });
  if (r2.status !== 207) throw new Error(`Apple didn't list the calendars (${r2.status}).`);
  const hh = textOf(one(one(parseXml(r2.text), "calendar-home-set"), "href"));
  if (!hh) throw new Error("Apple didn't say where the calendars are.");
  return { principal, home: appleUrl(hh, principal) };
}

export type AppleCal = { url: string; name: string; color: string | null; writable: boolean; syncToken: string | null };
/** The calendars (event calendars only: not reminders, not the inbox/outbox). */
export async function listCalendars(call: Dav, home: string): Promise<AppleCal[]> {
  const r = await call("PROPFIND", home, xmlBody(`<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/"><d:prop><d:resourcetype/><d:displayname/><a:calendar-color/><c:supported-calendar-component-set/><d:current-user-privilege-set/><d:sync-token/></d:prop></d:propfind>`), { depth: "1" });
  if (r.status !== 207) throw new Error(`Apple didn't list the calendars (${r.status}).`);
  const out: AppleCal[] = [];
  for (const resp of all(parseXml(r.text), "response")) {
    const prop = (all(resp, "propstat").find((p) => statusOf(p) === 200)) ?? resp;
    const rt = one(prop, "resourcetype");
    if (!one(rt, "calendar")) continue;
    const comps = all(one(prop, "supported-calendar-component-set") ?? prop, "comp").map((c) => (c.attrs.name ?? "").toUpperCase());
    if (comps.length && !comps.includes("VEVENT")) continue;
    const privs = all(one(prop, "current-user-privilege-set") ?? prop, "privilege").flatMap((p) => p.kids.map((k) => k.name));
    const color = textOf(one(prop, "calendar-color"));
    out.push({
      url: appleUrl(textOf(one(resp, "href")), home), name: textOf(one(prop, "displayname")).slice(0, 120) || "Calendar",
      color: /^#[0-9a-fA-F]{6}/.test(color) ? color.slice(0, 7).toLowerCase() : null,
      writable: privs.includes("write") || privs.includes("write-content") || privs.includes("all"),
      syncToken: textOf(one(prop, "sync-token")) || null,
    });
  }
  return out.slice(0, 100);
}

export type AppleObj = { href: string; etag: string | null; ics: string };
const icalStamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
/** Every event object with something in [fromMs, toMs]. */
export async function readWindow(call: Dav, calUrl: string, fromMs: number, toMs: number): Promise<AppleObj[]> {
  const body = xmlBody(`<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${icalStamp(fromMs)}" end="${icalStamp(toMs)}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`);
  const r = await call("REPORT", calUrl, body, { depth: "1" });
  if (r.status === 404) return [];
  if (r.status !== 207) throw new Error(`Apple didn't send the events (${r.status}).`);
  return objectsOf(r.text, calUrl);
}
function objectsOf(text: string, base: string): AppleObj[] {
  const out: AppleObj[] = [];
  for (const resp of all(parseXml(text), "response")) {
    const ps = all(resp, "propstat").find((p) => statusOf(p) === 200);
    const ics = textOf(one(ps, "calendar-data"));
    if (!ics) continue;
    out.push({ href: appleUrl(textOf(one(resp, "href")), base), etag: textOf(one(ps, "getetag")) || null, ics });
  }
  return out;
}

/** What changed since `token`: changed objects (read in full) and removed hrefs, and the next token. */
export async function readChanges(call: Dav, calUrl: string, token: string): Promise<{ changed: AppleObj[]; removed: string[]; token: string }> {
  const r = await call("REPORT", calUrl, xmlBody(`<d:sync-collection xmlns:d="DAV:"><d:sync-token>${escapeXml(token)}</d:sync-token><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>`), { depth: "1" });
  if (r.status === 403 || r.status === 409 || r.status === 410 || (r.status === 400 && /valid-sync-token/i.test(r.text))) throw new AppleTokenGone(String(r.status));
  if (r.status !== 207) throw new Error(`Apple didn't send the changes (${r.status}).`);
  const doc = parseXml(r.text);
  const next = textOf(one(doc, "sync-token"));
  const changed: string[] = [], removed: string[] = [];
  for (const resp of all(doc, "response")) {
    const href = appleUrl(textOf(one(resp, "href")), calUrl);
    if (href.replace(/\/$/, "") === calUrl.replace(/\/$/, "")) continue;
    if (statusOf(resp) === 404 || (!all(resp, "propstat").some((p) => statusOf(p) === 200) && /404/.test(textOf(one(resp, "status"))))) removed.push(href);
    else changed.push(href);
  }
  const objs: AppleObj[] = [];
  for (let i = 0; i < changed.length; i += 50) {
    const hrefs = changed.slice(i, i + 50).map((h) => `<d:href>${escapeXml(new URL(h).pathname)}</d:href>`).join("");
    const g = await call("REPORT", calUrl, xmlBody(`<c:calendar-multiget xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop>${hrefs}</c:calendar-multiget>`), { depth: "1" });
    if (g.status !== 207) throw new Error(`Apple didn't send the changed events (${g.status}).`);
    objs.push(...objectsOf(g.text, calUrl));
  }
  return { changed: objs, removed, token: next || token };
}
/** The calendar's current sync token (after a full read, so later reads only get changes). */
export async function syncTokenOf(call: Dav, calUrl: string): Promise<string | null> {
  const r = await call("PROPFIND", calUrl, xmlBody(`<d:propfind xmlns:d="DAV:"><d:prop><d:sync-token/></d:prop></d:propfind>`), { depth: "0" });
  if (r.status !== 207) return null;
  return textOf(one(parseXml(r.text), "sync-token")) || null;
}

/** Makes (etag null) or replaces (etag given) one event. Returns its new ETag (may be null: read it back later). */
export async function putEvent(call: Dav, href: string, ics: string, etag: string | null): Promise<string | null> {
  const r = await call("PUT", href, ics, { "content-type": "text/calendar; charset=utf-8", ...(etag ? { "if-match": etag } : { "if-none-match": "*" }) });
  if (r.status === 412) throw new AppleChanged("412");
  if (r.status === 403 || r.status === 405) throw new AppleForbidden(String(r.status));
  if (!ok(r.status)) throw new Error(`Apple didn't save the event (${r.status}).`);
  return r.etag;
}
export async function deleteEvent(call: Dav, href: string, etag: string | null): Promise<void> {
  const r = await call("DELETE", href, undefined, etag ? { "if-match": etag } : {});
  if (r.status === 412) throw new AppleChanged("412");
  if (!ok(r.status) && r.status !== 404 && r.status !== 410) throw new Error(`Apple didn't delete the event (${r.status}).`);
}
/** One event object as it is now on Apple's side (null: it's gone). */
export async function getEvent(call: Dav, href: string): Promise<AppleObj | null> {
  const r = await call("GET", href);
  if (r.status === 404 || r.status === 410) return null;
  if (!ok(r.status)) throw new Error(`Apple didn't send the event (${r.status}).`);
  return { href: appleUrl(href, APPLE_START), etag: r.etag, ics: r.text };
}
