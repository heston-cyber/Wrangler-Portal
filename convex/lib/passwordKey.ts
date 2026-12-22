// Dec 22: checking a password fast enough. Convex stops a mutation after one second of work, and the auth library checks
// a password inside one, with a scrypt written in plain JavaScript. In mid-December Convex began running our code on a
// new, slower engine (github.com/convex/convex-auth/issues/1022), so on the live site every password sign-in ran out of
// time and the page said the password was wrong. This is the same scrypt from hash-wasm (WebAssembly), many times
// faster, with the library's own numbers and stored form ("<salt>:<key>"), so every password made before still works.
import { scrypt } from "hash-wasm";

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** The library's own form: 16,384 rounds, block size 16, a 64-byte key. */
export const storedForm = async (password: string, salt: string) =>
  `${salt}:${await scrypt({ password: password.normalize("NFKC"), salt, costFactor: 16384, blockSize: 16, parallelism: 1, hashLength: 64, outputType: "hex" })}`;

export const passwordCrypto = {
  hashSecret: (password: string) => storedForm(password, hex(crypto.getRandomValues(new Uint8Array(16)))),
  async verifySecret(password: string, stored: string) {
    const [salt, key, more] = stored.split(":");
    if (!password || !salt || !key || more !== undefined) return false;
    const got = await storedForm(password, salt);
    let diff = got.length ^ stored.length;
    for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ (stored.charCodeAt(i) || 0);
    return diff === 0;
  },
};

/** The library's ways of saying "no": anything else is a fault on our side, not a wrong password. */
export const saysNo = (e: unknown) => /InvalidAccountId|InvalidSecret|TooManyFailedAttempts/.exec(String((e as Error)?.message ?? e))?.[0] ?? null;

/** Longer isn't a password; it's only work. */
export const TOO_LONG = "Use a password under 1,000 characters.";
export const tooLong = (x: unknown) => typeof x === "string" && x.length > 1000;
