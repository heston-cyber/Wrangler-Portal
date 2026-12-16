// Preview only (H3-T1..T4): a hidden way to throw a test error from a page render, so the error page, its reference
// code and the masking can be checked against a real report. `?sentry-test=1` plain; `=pii` carries made-up private
// values; `=convex` looks like a Convex validator error that prints its argument. Compiled out of the live site.
import { sentryEnv } from "./sentry";

export function PreviewTestThrow() {
  if (sentryEnv !== "preview") return null;
  const mode = new URLSearchParams(location.search).get("sentry-test");
  if (!mode) return null;
  if (mode === "pii") throw new Error("Preview test: mail pat.test@example.com, phone (555) 010-4477, key sk_test_ABCDEF1234567890, link token q8Zk3mN7vR2xT5pL9wB4cD");
  if (mode === "convex") throw new Error('[CONVEX M(shares:create)] ArgumentValidationError: Value does not match validator.\nPath: .email\nValue: "pat.test@example.com"\nValidator: v.string()');
  throw new Error("Preview test error");
}
