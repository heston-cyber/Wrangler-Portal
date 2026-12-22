// Two-step sign-in: the authenticator codes against the standard's own test values, and the recovery codes.
import { describe, expect, it } from "vitest";
import { cleanRecovery, counterAt, fromBase32, newRecoveryCode, newTotpKey, otpauth, toBase32, totpCode, totpMatch } from "../convex/lib/totp";

const RFC = toBase32(new TextEncoder().encode("12345678901234567890"));

describe("authenticator codes (RFC 6238)", () => {
  it("gives the standard's own codes (appendix B, last six digits)", async () => {
    for (const [s, code] of [[59, "287082"], [1111111109, "081804"], [1111111111, "050471"], [1234567890, "005924"], [2000000000, "279037"], [20000000000, "353130"]] as const)
      expect(await totpCode(RFC, counterAt(s * 1000))).toBe(code);
  });
  it("base32 goes both ways", () => {
    expect(RFC).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(new TextDecoder().decode(fromBase32(RFC))).toBe("12345678901234567890");
    const k = newTotpKey();
    expect(k).toMatch(/^[A-Z2-7]{32}$/);
    expect(toBase32(fromBase32(k))).toBe(k);
  });
  it("takes this window and one either side, and never the same one twice", async () => {
    const now = 1_800_000_015_000, c = counterAt(now);
    for (const d of [-1, 0, 1]) expect(await totpMatch(RFC, await totpCode(RFC, c + d), now)).toBe(c + d);
    for (const d of [-2, 2]) expect(await totpMatch(RFC, await totpCode(RFC, c + d), now)).toBeNull();
    expect(await totpMatch(RFC, await totpCode(RFC, c), now, c)).toBeNull();
    expect(await totpMatch(RFC, await totpCode(RFC, c - 1), now, c)).toBeNull();
    expect(await totpMatch(RFC, await totpCode(RFC, c + 1), now, c)).toBe(c + 1);
    for (const bad of ["", "12345", "1234567", "abcdef", "12 456"]) expect(await totpMatch(RFC, bad, now)).toBeNull();
  });
  it("the square names WP and the login", () => {
    expect(otpauth("ABC", "a+b@c.co")).toBe("otpauth://totp/WP:a%2Bb%40c.co?secret=ABC&issuer=WP&algorithm=SHA1&digits=6&period=30");
  });
});

describe("recovery codes", () => {
  it("are 12 clear letters and numbers, and read however they're typed", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const c = newRecoveryCode();
      expect(c).toMatch(/^[A-HJKMNP-TV-Z2-9]{4}(-[A-HJKMNP-TV-Z2-9]{4}){2}$/);
      expect(cleanRecovery(` ${c.toLowerCase().replace(/-/g, " ")} `)).toBe(c.replace(/-/g, ""));
      seen.add(c);
    }
    expect(seen.size).toBe(200);
    for (const bad of ["", "ABCD-EFGH", "ABCD-EFGH-JK0M", "ABCD-EFGH-JKMNP"]) expect(cleanRecovery(bad)).toBeNull();
  });
});
