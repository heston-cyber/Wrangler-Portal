// Dec 9 (Heston, live: Settings › Payments showed "[CONVEX A(taxId:fromStripe)] [Request ID: …] Server Error").
// On the live site Convex hides an error's message: every failed call's message is "… Server Error", and what the
// server actually said (a ConvexError's text) arrives only in the error's `data`. The preview and the tests carry it in
// the message too, which is why pages that read only the message looked right everywhere except live.
// Every page reads a failed call through here, so the words the server chose are what's shown, on live as well.

const GENERIC = "Something went wrong. Try again.";

/** What the server said, unshortened: the ConvexError's text when there is one, otherwise the error's message. */
export function errSaid(e: unknown): string {
  const data = (e as { data?: unknown } | null | undefined)?.data;
  if (typeof data === "string" && data.trim()) return data.trim();
  return String((e as Error | null | undefined)?.message ?? e ?? "");
}

/** One line a person can read. `fallback` is shown when the server's words were hidden (or there were none). */
export function errText(e: unknown, fallback: string = GENERIC): string {
  const data = (e as { data?: unknown } | null | undefined)?.data;
  if (typeof data === "string" && data.trim()) return data.trim().split("\n")[0].slice(0, 300);
  const m = String((e as Error | null | undefined)?.message ?? (typeof e === "string" ? e : ""));
  // The preview and the tests: "… Uncaught ConvexError: the words\n    at handler …".
  const said = m.match(/(?:ConvexError|Uncaught Error): ([^\n]*)/);
  if (said?.[1]?.trim()) return said[1].trim().slice(0, 300);
  // Live, and not a ConvexError: nothing readable came back. Never show the "[CONVEX …] [Request ID: …]" line.
  if (!m.trim() || /^\[CONVEX |\bServer Error\b/.test(m)) return fallback;
  return m.split("\n")[0].slice(0, 300);
}
