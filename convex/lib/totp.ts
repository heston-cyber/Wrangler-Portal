// Two-step sign-in (MF, Heston approved Dec 22): the codes an authenticator app shows (RFC 6238: SHA-1, 30 seconds, six
// digits, the shape Google Authenticator, 1Password and Apple's Passwords all read), with Web Crypto.
const STEP_S = 30;
const DIGITS = 6;
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function toBase32(bytes: Uint8Array): string {
  let bits = 0, acc = 0, out = "";
  for (const b of bytes) {
    acc = (acc << 8) | b; bits += 8;
    while (bits >= 5) { bits -= 5; out += B32[(acc >>> bits) & 31]; }
    acc &= (1 << bits) - 1;
  }
  return bits ? out + B32[(acc << (5 - bits)) & 31] : out;
}
export function fromBase32(s: string): Uint8Array {
  const clean = s.toUpperCase().replace(/[\s=-]/g, "");
  const out: number[] = [];
  let bits = 0, acc = 0;
  for (const c of clean) {
    const i = B32.indexOf(c);
    if (i < 0) throw new Error("Not a base32 key.");
    acc = (acc << 5) | i; bits += 5;
    if (bits >= 8) { bits -= 8; out.push((acc >>> bits) & 255); acc &= (1 << bits) - 1; }
  }
  return new Uint8Array(out);
}

/** A new key: 160 random bits, in the letters an authenticator app takes. */
export function newTotpKey(): string {
  const b = new Uint8Array(20);
  crypto.getRandomValues(b);
  return toBase32(b);
}

export const counterAt = (ms: number) => Math.floor(ms / 1000 / STEP_S);

/** The code for one 30-second window. */
export async function totpCode(key: string, counter: number): Promise<string> {
  const msg = new Uint8Array(8);
  new DataView(msg.buffer).setBigUint64(0, BigInt(counter));
  const k = await crypto.subtle.importKey("raw", fromBase32(key) as unknown as BufferSource, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, msg));
  const at = mac[mac.length - 1] & 15;
  const n = ((mac[at] & 127) << 24) | (mac[at + 1] << 16) | (mac[at + 2] << 8) | mac[at + 3];
  return String(n % 10 ** DIGITS).padStart(DIGITS, "0");
}

/** The window a code belongs to (this one, or one either side for a clock that's off), or null. A window at or before
 *  `after` is never taken again, so a code someone saw typed can't be used a second time. */
export async function totpMatch(key: string, code: string, now: number, after = -1): Promise<number | null> {
  if (!/^\d{6}$/.test(code)) return null;
  const c = counterAt(now);
  let hit: number | null = null;
  for (const w of [c - 1, c, c + 1]) if (w > after && (await totpCode(key, w)) === code) hit = w;
  return hit;
}

/** What the square to scan says. */
export const otpauth = (key: string, email: string, issuer = "WP") =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(email)}?secret=${key}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_S}`;

// ---------- recovery codes ----------

export const RECOVERY_CODES = 10;
const LETTERS = "ABCDEFGHJKMNPQRSTVWXYZ23456789"; // no I, L, O, U, 0 or 1: nothing to misread on paper
/** One recovery code, "XXXX-XXXX-XXXX" (about 58 bits). */
export function newRecoveryCode(): string {
  let s = "";
  while (s.length < 12) {
    const b = new Uint8Array(24);
    crypto.getRandomValues(b);
    for (const x of b) if (x < 240 && s.length < 12) s += LETTERS[x % LETTERS.length]; // 240 = 8 × 30: every letter as likely
  }
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}
/** As typed: any case, spaces or dashes. Null when it can't be one. */
export function cleanRecovery(s: string): string | null {
  const c = s.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return c.length === 12 && [...c].every((x) => LETTERS.includes(x)) ? c : null;
}
