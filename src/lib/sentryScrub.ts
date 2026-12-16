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
const TOKEN_KINDS = ["s", "q", "p", "b", "i", "m", "dl", "sub", "call", "x", "join", "cd", "kit", "cv", "guest", "d", "book"];
const KEEP_SEGMENTS = new Set(["v", "c", "verify"]); // words in a link's own path, never secrets

/** A URL or path cut to origin + path; every segment after a no-login kind becomes `:token`. No query, no hash. */
export function scrubUrl(input: unknown): string {
  const raw = String(input ?? "");
  const m = /^([a-z][a-z0-9+.-]*:\/\/[^/?#]*)?([^?#]*)/i.exec(raw);
  const origin = m?.[1] ?? "";
  const segs = (m?.[2] ?? "").split("/");
  let after = false;
  const out = segs.map((seg, i) => {
    if (i === 0 || seg === "") return seg;
    if (after) return KEEP_SEGMENTS.has(seg) ? seg : ":token";
    if (TOKEN_KINDS.includes(seg)) after = true;
    return seg;
  });
  return origin + out.join("/");
}

/** Phone numbers (7+ digits with separators) and any run of 6+ digits. */
function maskDigits(s: string): string {
  return s
    .replace(/(?<![\w.])\+?\(?\d[\d\s().-]{5,}\d(?![\w])/g, (m) => (m.replace(/\D/g, "").length >= 7 ? "…" : m))
    .replace(/\d{6,}/g, "…");
}

/** Convex's validator and server errors print the offending values after these labels: cut everything from there. */
function cutConvexValues(s: string): string {
  const i = s.search(/\b(?:Value|Object|Arguments):/);
  return i < 0 ? s : s.slice(0, i).trimEnd() + "\n…";
}

/** Text rules for any string that came from the app or the page. */
export function scrubText(input: unknown): string {
  return maskDigits(maskText(cutConvexValues(String(input ?? ""))));
}

// Contexts Sentry fills with facts about the browser and the code, not about people (left as they are).
const SKIP_DEEP = new Set(["trace", "device", "os", "browser", "runtime", "culture", "app", "cloud_resource"]);
function deep(v: unknown, depth = 0): unknown {
  if (depth > 8) return "…";
  if (typeof v === "string") return /^https?:\/\/|^\//.test(v) ? scrubUrl(v) : scrubText(v);
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => deep(x, depth + 1));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, deep(x, depth + 1)]));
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
        value: x.value === undefined ? undefined : scrubText(x.value),
        stacktrace: x.stacktrace ? { ...x.stacktrace, frames: (x.stacktrace.frames ?? []).map((f: Obj) => ({ ...f, abs_path: f.abs_path ? scrubUrl(f.abs_path) : f.abs_path, filename: f.filename ? scrubUrl(f.filename) : f.filename, vars: undefined, pre_context: undefined, context_line: undefined, post_context: undefined })) } : undefined,
        mechanism: x.mechanism ? { ...x.mechanism, data: undefined } : undefined,
      })),
    };
  }
  if (e.breadcrumbs) {
    const list = Array.isArray(e.breadcrumbs) ? e.breadcrumbs : e.breadcrumbs.values ?? [];
    const cleaned = list.map((b: Obj) => scrubCrumb(b)).filter(Boolean);
    e.breadcrumbs = Array.isArray(e.breadcrumbs) ? cleaned : { ...e.breadcrumbs, values: cleaned };
  }
  if (e.extra) e.extra = deep(e.extra);
  if (e.tags) e.tags = deep(e.tags);
  if (e.contexts) e.contexts = Object.fromEntries(Object.entries(e.contexts).map(([k, v]) => [k, SKIP_DEEP.has(k) ? v : deep(v)]));
  // User: the account id only. Never an email, name, username or IP.
  e.user = e.user?.id ? { id: String(e.user.id) } : undefined;
  return e;
}
