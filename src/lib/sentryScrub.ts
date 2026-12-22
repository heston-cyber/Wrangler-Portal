// What an error report may carry out of the browser (Hardening H3, Dec 16, 2026; Heston approved the plan 11:10 AM CT).
// The repo is public, the site is public, and Sentry holds a copy, so a report is cut down to: what broke (masked), where
// in the code, the page's path with every link token replaced, and the signed-in account's id. Pure functions; the
// rules are tested in tests/sentryScrub.test.ts. The text rules are the Site watch's (convex/lib/mask.ts), plus phone
// numbers and long digit runs.
import { maskText } from "../../convex/lib/mask";

/** Paths whose next segment is a secret (a link anyone holding it can open). Checked against the router in App.tsx:
 *  /s share, /q quote, /p proposal, /b briefing, /i invoice, /m lead messages, /dl delivery, /sub subscription,
 *  /call call page, /x signing, /team/join, /join, /cd creative doc, /kit brand kit, /cv canvas; also /guest (call-sheet
 *  guest link), /d (demo link) and /book (public booking slug, masked to be safe). */
const TOKEN_KINDS = ["s", "q", "p", "b", "i", "m", "dl", "sub", "call", "x", "join", "cd", "kit", "cv", "pk", "guest", "d", "book"];
const KEEP_SEGMENTS = new Set(["v", "c", "verify"]); // words in a link's own path, never secrets

/** Short route words (the router's own: "projects", "not-attached", "subscriptions"). Link tokens are 16+ characters and ids
 *  hold digits or capitals, so anything else in a path is replaced. Privacy check S8 (Dec 16): an allow-list, not a list of kinds. */
const ROUTE_WORD = /^[a-z][a-z-]{0,14}$/;

/** A URL or path cut to origin + path. No query, no hash. Every segment after a no-login kind is `:token`; every other
 *  segment that isn't a short route word is `:id` (sign-host links with no prefix, Bunny directory tokens, stored-file ids,
 *  record ids); a segment holding = & @ % is `:token`. A value with white space isn't an address: it gets the text rules. */
export function scrubUrl(input: unknown): string {
  const raw = String(input ?? "").replace(/\\/g, "/"); // a browser reads "\" in a web address as "/"
  if (/\s/.test(raw)) return scrubText(raw);
  const m = /^([a-z][a-z0-9+.-]*:\/\/[^/?#]*)?([^?#]*)/i.exec(raw);
  const origin = (m?.[1] ?? "").replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, "$1"); // no user:password@
  const segs = (m?.[2] ?? "").split("/");
  let after = false;
  const out = segs.map((seg, i) => {
    if (i === 0 || seg === "") return seg;
    if (/[=&@%]/.test(seg)) return ":token";
    if (after) return KEEP_SEGMENTS.has(seg) ? seg : ":token";
    if (TOKEN_KINDS.includes(seg)) { after = true; return seg; }
    return ROUTE_WORD.test(seg) ? seg : ":id";
  });
  return origin + maskText(out.join("/")); // the host (ours, or Bunny's) stays readable
}

/** A script's own address (stack frames). Sentry matches a frame to its source map by this name (and the debug id), so the
 *  site's own bundle files, /assets/<name>.js, are kept as they are (query cut): the build makes those names and no page
 *  token can be in them. Any other address (an inline script reports the page's own address) gets the page rules. */
export function scrubFileUrl(input: unknown): string {
  const raw = String(input ?? "").replace(/\\/g, "/");
  const bare = raw.replace(/[?#].*$/, "");
  if (/^(?:[a-z][a-z0-9+.-]*:\/\/[^/@\s]*)?\/assets\/[A-Za-z0-9._-]+\.m?js$/i.test(bare)) return bare;
  return scrubUrl(bare);
}

/** Phone numbers (7+ digits with separators) and any run of 6+ digits. */
function maskDigits(s: string): string {
  return s
    .replace(/(?<![\w.])\+?\(?\d[\d\s().-]{5,}\d(?![\w])/g, (m) => (m.replace(/\D/g, "").length >= 7 ? "…" : m))
    .replace(/\d{6,}/g, "…");
}

/** Convex's validator and server errors print the offending values after these labels, and a ConvexError's text is written
 *  for people and can name a client, vendor or signer: cut everything from there, keeping the [CONVEX M(fn)] head. */
function cutConvexValues(s: string): string {
  const i = s.search(/\b(?:Value|Object|Arguments):|(?:Uncaught )?ConvexError\b/);
  return i < 0 ? s : s.slice(0, i).trimEnd() + "\n…";
}

/** A ConvexError's own value is written for people and can name them: keep only the "[CONVEX M(module:function)]" head. */
function convexHead(v: unknown): string {
  const m = /^\[CONVEX [A-Z]\([^)\s]{1,80}\)\]/.exec(String(v ?? ""));
  return m ? `${m[0]} …` : "…";
}

/** Text rules for any string that came from the app or the page. */
export function scrubText(input: unknown): string {
  return maskDigits(maskText(cutConvexValues(String(input ?? ""))));
}

// Contexts Sentry fills with facts about the browser and the code, not about people (left as they are).
const SKIP_DEEP = new Set(["trace", "device", "os", "browser", "runtime", "culture", "app", "cloud_resource"]);
function deep(v: unknown, depth = 0): unknown {
  if (depth > 8) return "…";
  if (typeof v === "string") return /^https?:\/\/|^\//.test(v) && !/\s/.test(v) ? scrubUrl(v) : scrubText(v);
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => deep(x, depth + 1));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [scrubText(k), deep(x, depth + 1)]));
  return v;
}

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const URL_KEYS = ["url", "from", "to", "abs_path", "filename"];

function scrubCrumbData(c: Obj): Obj {
  const cat = String(c.category ?? "");
  const d: Obj = c.data ?? {};
  // fetch / XHR: method, status, host and masked path only (no bodies, no sizes, no headers)
  if (cat === "fetch" || cat === "xhr") return { method: d.method, status_code: d.status_code, url: scrubUrl(d.url) };
  const out: Obj = {};
  for (const [k, v] of Object.entries(d)) out[k] = URL_KEYS.includes(k) ? scrubUrl(v) : deep(v);
  return out;
}

/** Sentry `beforeBreadcrumb`. */
export function scrubCrumb(crumb: Obj): Obj | null {
  const c: Obj = { ...crumb };
  if (c.message) c.message = scrubText(c.message);
  if (c.data) c.data = scrubCrumbData(c);
  return c;
}

/** Sentry `beforeSend`: every rule above applied to one event. Returns the event, never drops it. */
export function scrub(event: Obj): Obj {
  const e: Obj = { ...event };
  // Request: only the masked address. No headers, cookies, body or query string.
  if (e.request) e.request = e.request.url ? { url: scrubUrl(e.request.url), method: e.request.method } : undefined;
  if (e.transaction) e.transaction = scrubUrl(e.transaction);
  if (e.message) e.message = scrubText(e.message);
  if (e.logentry) e.logentry = { ...e.logentry, message: scrubText(e.logentry.message), params: undefined };
  // Exceptions: value text masked; stack frames keep file, function and position, with query strings cut from the file.
  if (e.exception?.values) {
    e.exception = {
      ...e.exception,
      values: e.exception.values.map((x: Obj) => ({
        ...x,
        value: x.value === undefined ? undefined : x.type === "ConvexError" ? convexHead(x.value) : scrubText(x.value), // a ConvexError's text is for people, and can name them
        stacktrace: x.stacktrace ? { ...x.stacktrace, frames: (x.stacktrace.frames ?? []).map((f: Obj) => ({ ...f, abs_path: f.abs_path ? scrubFileUrl(f.abs_path) : f.abs_path, filename: f.filename ? scrubFileUrl(f.filename) : f.filename, vars: undefined, pre_context: undefined, context_line: undefined, post_context: undefined })) } : undefined,
        mechanism: x.mechanism ? { ...x.mechanism, data: undefined } : undefined,
      })),
    };
  }
  if (e.breadcrumbs) {
    const list = Array.isArray(e.breadcrumbs) ? e.breadcrumbs : e.breadcrumbs.values ?? [];
    const cleaned = list.map((b: Obj) => scrubCrumb(b)).filter(Boolean);
    e.breadcrumbs = Array.isArray(e.breadcrumbs) ? cleaned : { ...e.breadcrumbs, values: cleaned };
  }
  if (e.extra) { const { __serialized__: _dropped, ...rest } = e.extra; e.extra = deep(rest); } // a thrown plain object's values are copied into __serialized__
  if (e.tags) e.tags = deep(e.tags);
  if (e.contexts) e.contexts = Object.fromEntries(Object.entries(e.contexts).map(([k, v]) => [k, SKIP_DEEP.has(k) ? v : deep(v)]));
  // User: the account id only. Never an email, name, username or IP.
  e.user = e.user?.id ? { id: String(e.user.id) } : undefined;
  return e;
}
