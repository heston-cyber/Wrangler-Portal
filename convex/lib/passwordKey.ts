// Dec 22: checking a password. The library (Convex Auth) works the key out from the password (scrypt, slow on purpose)
// inside a mutation, and Convex stops a mutation after one second of work: on Dec 22 every try to sign in with a password
// on the live site ran out of time, and the page said the password was wrong. So the slow part is done here, in the
// action that calls the library, which has minutes; the mutation only compares the finished key with the one it keeps.
//
// Nothing else changes: the same scrypt and the same stored form ("<salt>:<key>", so every password made before still
// works), and the library still finds the account, compares, and counts wrong tries.
//
// The library is handed "key1:<salt>:<key>", made only by passwordKey. What someone types is always worked through scrypt
// first, so typing a stored key (or one that starts "key1:") is only another wrong password.
import { retrieveAccount } from "@convex-dev/auth/server";
import { scrypt } from "@noble/hashes/scrypt";
import type { ActionCtx } from "../_generated/server";

const MARK = "key1:";
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const newSalt = () => hex(crypto.getRandomValues(new Uint8Array(16)));

/** The library's own form: 16,384 rounds, block size 16, a 64-byte key. */
export const storedForm = (password: string, salt: string) => {
  const enc = new TextEncoder();
  return `${salt}:${hex(scrypt(enc.encode(password.normalize("NFKC")), enc.encode(salt), { N: 16384, r: 16, p: 1, dkLen: 64 }))}`;
};

/** What to hand the library in place of a typed password. `fresh`: a password being set (its own new salt); otherwise one
 *  being checked, worked out with the account's salt. An email with no account takes as long as one with. */
export async function passwordKey(ctx: ActionCtx, email: string, password: string, fresh = false): Promise<string> {
  let salt = "";
  if (!fresh) {
    try { salt = ((await retrieveAccount(ctx as never, { provider: "password", account: { id: email } })).account as { secret?: string }).secret?.split(":")[0] ?? ""; }
    catch (e) { if (!/InvalidAccountId/.test(String((e as Error).message))) throw e; }
  }
  return MARK + storedForm(password, salt || newSalt());
}

/** For the library: it stores and compares finished keys, and refuses anything that isn't one. */
export const passwordCrypto = {
  async hashSecret(secret: string) {
    if (!secret.startsWith(MARK)) throw new Error("A password reached the library without being worked out first.");
    return secret.slice(MARK.length);
  },
  async verifySecret(secret: string, stored: string) {
    if (!secret.startsWith(MARK) || !stored) return false;
    const a = secret.slice(MARK.length);
    let diff = a.length ^ stored.length;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ (stored.charCodeAt(i) || 0);
    return diff === 0;
  },
};

/** The library's ways of saying "no": anything else is a fault on our side, not a wrong password. */
export const saysNo = (e: unknown) => /InvalidAccountId|InvalidSecret|TooManyFailedAttempts/.exec(String((e as Error)?.message ?? e))?.[0] ?? null;
