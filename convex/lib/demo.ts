import { ConvexError } from "convex/values";
// D212 (Heston, Dec 4): demo mode. The demo runs on its own deployment (D218): DEMO_MODE=1 there, and that deployment
// holds no email, Stripe, Bunny, Dropbox or ElevenLabs keys, so nothing can leave it even if a path is missed. The live
// deployment never has DEMO_MODE; every demo function refuses to run without it.

export const DEMO_DAYS = 14;
export const DAY = 86_400_000;
/** A visit counts once per half hour (several page loads in one sitting are one visit). */
export const VISIT_GAP = 30 * 60_000;

/** The settings the demo deployment must never hold (DM8: the demo deploy refuses if any is set). */
export const DEMO_FORBIDDEN_ENV = [
  "RESEND_API_KEY", "STRIPE_SIGN_KEY", "STRIPE_PLATFORM_KEY", "STRIPE_PAYOUTS_KEY", "STRIPE_CONNECT_WEBHOOK_SECRET",
  "BUNNY_STREAM_API_KEY", "BUNNY_SCRUB_API_KEY", "BUNNY_STORAGE_PASSWORD", "BUNNY_STREAM_TOKEN_KEY", "BUNNY_SCRUB_TOKEN_KEY",
  "BUNNY_REVIEW_TOKEN_KEY", "BUNNY_STILLS_TOKEN_KEY", "BUNNY_SIGN_TEST_KEY",
  "DROPBOX_APP_KEY", "DROPBOX_APP_SECRET", "WS_DROPBOX_APP_KEY", "WS_DROPBOX_APP_SECRET", "ELEVENLABS_API_KEY", "APNS_KEY",
  "SLACK_WEBHOOK_URL", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "ZOOM_CLIENT_ID", "ZOOM_CLIENT_SECRET", "WEBFLOW_WEBHOOK_SECRET", "SITE_WATCH_KEY", "SUNPLANNER_KEY", "ALLOWED_EMAILS", "PLATFORM_ADMINS",
];

// Review H1 (Dec 4): DEMO_MODE alone never turns demo behaviour on. It counts only on a deployment that holds none of
// the live keys; DEMO_MODE beside any live key (set on the live portal by mistake, or a key put on the demo deployment)
// is a conflict, and anything that would send then fails loudly instead of pretending (assertNoDemoConflict).
/** DEMO_MODE is set (the demo deployment, or a conflict): anything that would reach outside refuses. */
export const demoFlag = () => process.env.DEMO_MODE === "1";
export const liveKeysPresent = () => DEMO_FORBIDDEN_ENV.filter((k) => !!process.env[k]);
export const isDemoDeployment = () => demoFlag() && liveKeysPresent().length === 0;
export const demoConflict = () => demoFlag() && liveKeysPresent().length > 0;
export function assertNoDemoConflict() {
  if (demoConflict()) throw new Error("Refused: DEMO_MODE is set on a deployment that holds live keys. Remove DEMO_MODE (live) or the keys (demo).");
}

export type DemoSide = "owner" | "client" | "vendor";
export const DEMO_SIDES: readonly DemoSide[] = ["owner", "client", "vendor"];

/** A link's secret part: 24 random URL-safe characters. */
export function newToken(len = 24) {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const b = new Uint8Array(len);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => abc[x % abc.length]).join("");
}

/** Plain words for "what it would have done" (D212): "In your own portal, this would {text}." */
export const wouldText = (text: string) => `Done. In the demo, nothing is sent. In your own portal, this would ${text}.`;

/** The secret check for /demo-admin: same-length compare of SHA-256 digests (never the secret itself). */
export async function secretOk(given: string | null, expected: string | undefined): Promise<boolean> {
  if (!given || !expected || expected.length < 24) return false;
  const h = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [a, b] = [await h(given), await h(expected)];
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** What a blocked call would have reached, in plain words. */
export function serviceOf(host: string) {
  if (/stripe\.com$/.test(host)) return "Stripe";
  if (/b-cdn\.net$|bunny\.net$|bunnycdn\.com$/.test(host)) return "the video host";
  if (/dropbox(api)?\.com$/.test(host)) return "Dropbox";
  if (/resend\.com$/.test(host)) return "email";
  if (/elevenlabs\.io$/.test(host)) return "transcription";
  if (/google(apis)?\.com$/.test(host)) return "Google Calendar";
  if (/slack\.com$/.test(host)) return "Slack";
  if (/todoist\.com$/.test(host)) return "Todoist";
  if (/webflow\.com$/.test(host)) return "Webflow";
  return host;
}

/** D218 backstop: on the demo deployment, every outside call is refused before it leaves (whatever code makes it),
 *  with the line the visitor sees. The deployment's own addresses are the only ones allowed. Installed when a module
 *  loads on the demo deployment (lib/functions.ts); the deployment also holds no keys (DM8), so a path it can't cover
 *  fails rather than sends. */
export function installDemoFetchGuard() {
  // Only where DEMO_MODE is set (the demo deployment, or a conflict, which must fail rather than send): the live
  // portal's fetch is never wrapped (not even a pass-through).
  if (!demoFlag()) return;
  const g = globalThis as unknown as { fetch: typeof fetch; __demoGuard?: boolean };
  if (g.__demoGuard || typeof g.fetch !== "function") return;
  const original = g.fetch.bind(globalThis);
  g.__demoGuard = true;
  g.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (demoFlag()) {
      let host = "";
      try { host = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).host; } catch { host = "?"; }
      const own = [process.env.CONVEX_SITE_URL, process.env.CONVEX_CLOUD_URL].map((u) => { try { return u ? new URL(u).host : ""; } catch { return ""; } });
      // Public fonts for the doc builder are only read, never sent anything: allowed.
      if (!own.includes(host) && host !== "fonts.googleapis.com" && host !== "fonts.gstatic.com") throw new DemoBlocked(serviceOf(host));
    }
    return original(input as RequestInfo, init);
  }) as typeof fetch;
}

export class DemoBlocked extends ConvexError<string> {
  constructor(service: string) {
    super(`In your own portal, this would go to ${service}. The demo doesn't connect to anything outside, so nothing was sent.`);
  }
}
