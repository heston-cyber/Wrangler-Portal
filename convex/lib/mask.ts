// The one place that decides what counts as private text inside an error or log line. Used by the Site watch
// (convex/siteWatch.ts clean()) and by the site's error reports to Sentry (src/lib/sentryScrub.ts), so they never differ.
// Mask first, then cut (review L4): addresses (plain, %40 and "Name <address>"), keys and link tokens.
export function maskText(text: string | undefined | null): string {
  return String(text ?? "")
    .replace(/"?[A-Za-z][^"<>@,;:\n]{0,60}"?\s*<[^<>\s]+@[^<>\s]+>/g, "…@…")
    .replace(/[A-Z0-9._%+-]+(?:@|%40)[A-Z0-9.-]+\.[A-Z]{2,}/gi, "…@…")
    .replace(/\b(sk|rk|pk|re|whsec|acct|in|pi|cus|sub|ch|py|po|tok)_[A-Za-z0-9_]{6,}/g, "$1_…")
    // Link tokens are 22–24 characters (randomToken): any 16+ run with a digit, - or _, or mixed case.
    .replace(/[A-Za-z0-9_-]{16,}/g, (m) => (/[0-9_-]/.test(m) || (/[a-z]/.test(m) && /[A-Z]/.test(m)) ? "…" : m));
}
