// C-058 (Dec 19, Heston: "Approved, Apple on the server"): the Apple app-specific password is kept encrypted.
// AES-256-GCM with a key derived (HKDF-SHA-256) from CALENDAR_SECRET_KEY, or, when that isn't set, from the portal's
// own sign-in key (JWT_PRIVATE_KEY, already in Convex): no new secret for Heston to paste. Each box carries its own
// random 12-byte nonce, and the account row's id is bound in as associated data, so a box copied onto another row
// doesn't open. Changing the sign-in key means Apple accounts are asked to reconnect (the box no longer opens).
// Only actions open a box; no query or mutation returns one to a page.
// Marketing (MK4, Dec 22): the same box keeps a business's own Instagram and YouTube app secrets and sign-ins, under a key
// of their own (`use`), so a box made for one thing never opens as the other.

const enc = new TextEncoder();
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function material(own?: string): string {
  const s = own || process.env.CALENDAR_SECRET_KEY || process.env.JWT_PRIVATE_KEY || "";
  if (s.length < 32) throw new Error("The portal has no key to lock calendar passwords with.");
  return s;
}
export const canSeal = () => { try { material(); return true; } catch { return false; } };

export type BoxUse = "calendar" | "social" | "bank" | "step";
const USES: Record<BoxUse, { salt: string; info: string }> = {
  calendar: { salt: "wrangler-portal/calendar-accounts", info: "apple-app-password/v1" },
  step: { salt: "wrangler-portal/two-step", info: "authenticator-key/v1" },
  bank: { salt: "wrangler-portal/bank-accounts", info: "bank-access-key/v1" },
  social: { salt: "wrangler-portal/social-accounts", info: "app-secret-and-sign-in/v1" },
};
async function keyFor(use: BoxUse, own?: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", enc.encode(material(own)), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: enc.encode(USES[use].salt), info: enc.encode(USES[use].info) },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

/** "v1.<nonce>.<ciphertext>" (base64). `bind`: the row it belongs to. `own`: another key than the calendars' (the banks'). */
export async function seal(plain: string, bind: string, use: BoxUse = "calendar", own?: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(bind) }, await keyFor(use, own), enc.encode(plain)));
  return `v1.${b64(iv)}.${b64(ct)}`;
}
/** The plain text, or null when the box doesn't open (another key, another row, tampered). */
export async function open(box: string, bind: string, use: BoxUse = "calendar", own?: string): Promise<string | null> {
  const m = /^v1\.([A-Za-z0-9+/=]+)\.([A-Za-z0-9+/=]+)$/.exec(box);
  if (!m) return null;
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(m[1]), additionalData: enc.encode(bind) }, await keyFor(use, own), unb64(m[2]));
    return new TextDecoder().decode(pt);
  } catch { return null; }
}
