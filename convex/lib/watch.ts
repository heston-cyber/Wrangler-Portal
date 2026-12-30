// Nov 25 (Heston, approved): Claude keeps watching for what Heston does on the site (approving or sending a contract), so it
// notices without him saying so in chat. One call watches for up to WATCH_MS and answers the moment it changes; Claude
// calls again (the instructions say for up to WATCH_FOR_MIN minutes in all).
export const WATCH_MS = 50_000;
export const POLL_MS = 2_000;
export const WATCH_FOR_MIN = 10;

/** Reads `read` until `busy` says it's settled or `maxMs` passes; returns the last read and whether it's still busy. */
export async function watchUntil<T>(
  read: () => Promise<T>,
  busy: (r: T) => boolean,
  { maxMs = WATCH_MS, everyMs = POLL_MS, now = () => Date.now(), sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) } = {},
): Promise<{ last: T; still: boolean }> {
  const until = now() + maxMs;
  let last = await read();
  while (busy(last)) {
    const left = until - now();
    if (left <= 0) return { last, still: true };
    await sleep(Math.min(everyMs, left));
    last = await read();
  }
  return { last, still: false };
}

/** What Claude is told after a watch that ended still waiting. */
export const keepWatching = (what: string) =>
  `Still ${what}. Call this again with wait: true to keep watching, for up to ${WATCH_FOR_MIN} minutes in all since you gave the owner the link. After that, stop and tell them you'll check when they message you.`;
