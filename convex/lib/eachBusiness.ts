// MT2 (Dec 22): how a scheduled job that covers every business runs: once per business, each acting only for that one
// (asBusiness). No single read or write then grows with the number of businesses, and one business's failure doesn't
// stop the others: the rest still run, then the job fails and Site watch is told (Convex keeps no record of a failed
// cron that it could find on its own). So a job does all of a business's work inside its own turn.
//
// Convex stops an action after ten minutes and nothing can catch that, so after five the businesses still waiting are
// each given a run of their own, and after nine the one still going is reported.
import { makeFunctionReference } from "convex/server";
import type { ActionCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";

type Biz = Id<"businesses">;
const HAND_OVER = 5 * 60_000, TOO_LONG = 9 * 60_000;
const LATE = Symbol("late");
/** What `p` gives, or LATE once `ms` have gone by. */
async function within<T>(p: Promise<T>, ms: number): Promise<T | typeof LATE> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([p, new Promise<typeof LATE>((r) => { timer = setTimeout(() => r(LATE), Math.max(0, ms)); })]); }
  finally { clearTimeout(timer); }
}

/** Runs `job` for each business in turn (or just `only`: one, or a list), and returns what each one gave. `name` is the
 *  function's own, "footage.runDue"; `args` are what it was called with, for the runs it hands over. */
export async function eachBusiness<T>(ctx: Pick<ActionCtx, "runQuery" | "runMutation" | "scheduler">, name: string, only: Biz | Biz[] | undefined, job: (asBusiness: Biz) => Promise<T>, args: Record<string, unknown> = {}): Promise<T[]> {
  const all: Biz[] = Array.isArray(only) ? only : only ? [only] : await ctx.runQuery(internal.business.everyId, {});
  const out: T[] = [];
  const failed: string[] = [];
  const started = Date.now(), waiting = [...all];
  const handOver = async () => { for (const b of waiting.splice(0)) await ctx.scheduler.runAfter(0, makeFunctionReference<"action">(name.replace(".", ":")), { ...args, asBusiness: b }); };
  for (let b = waiting.shift(); b; b = waiting.shift()) {
    try {
      const going = job(b);
      going.catch(() => {}); // once given up on, how it ends isn't waited for
      let r = await within(going, started + HAND_OVER - Date.now());
      if (r === LATE) { await handOver(); r = await within(going, started + TOO_LONG - Date.now()); }
      if (r === LATE) throw new Error("still going after nine minutes");
      out.push(r);
    } catch (e) { failed.push(`${b}: ${String((e as Error)?.message ?? e).split("\n")[0].slice(0, 200)}`); }
  }
  if (failed.length) {
    const error = `Failed for ${failed.length} of ${all.length} businesses: ${failed.slice(0, 5).join("; ")}`;
    await ctx.runMutation(internal.siteWatch.jobFailed, { name, error });
    throw new Error(error);
  }
  return out;
}
