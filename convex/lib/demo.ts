// D212 (Heston, Dec 4): demo mode. The demo runs on its own deployment (D218): DEMO_MODE=1 there, and that deployment
// holds no email, Stripe, Bunny, Dropbox or ElevenLabs keys, so nothing can leave it even if a path is missed. The live
// deployment never has DEMO_MODE; every demo function refuses to run without it.

export const DEMO_DAYS = 14;
export const DAY = 86_400_000;
/** A visit counts once per half hour (several page loads in one sitting are one visit). */
export const VISIT_GAP = 30 * 60_000;

export const isDemoDeployment = () => process.env.DEMO_MODE === "1";

/** The settings the demo deployment must never hold (DM8: the demo deploy refuses if any is set). */
export const DEMO_FORBIDDEN_ENV = [
  "RESEND_API_KEY", "STRIPE_SIGN_KEY", "STRIPE_PLATFORM_KEY", "STRIPE_PAYOUTS_KEY", "STRIPE_CONNECT_WEBHOOK_SECRET",
  "BUNNY_STREAM_API_KEY", "BUNNY_SCRUB_API_KEY", "BUNNY_STORAGE_PASSWORD", "BUNNY_STREAM_TOKEN_KEY", "BUNNY_SCRUB_TOKEN_KEY",
  "BUNNY_REVIEW_TOKEN_KEY", "BUNNY_STILLS_TOKEN_KEY", "BUNNY_SIGN_TEST_KEY",
  "DROPBOX_APP_KEY", "DROPBOX_APP_SECRET", "WS_DROPBOX_APP_KEY", "WS_DROPBOX_APP_SECRET", "ELEVENLABS_API_KEY",
  "SLACK_WEBHOOK_URL", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "WEBFLOW_WEBHOOK_SECRET", "SITE_WATCH_KEY", "ALLOWED_EMAILS",
];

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
