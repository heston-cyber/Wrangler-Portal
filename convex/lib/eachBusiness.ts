// MT2 (Dec 22): how a scheduled job that covers every business runs: once per business, each acting only for that one
// (asBusiness). No single read or write then grows with the number of businesses, and one business's failure doesn't
// stop the others: the rest still run, then the job reports it, so Site watch hears of it.
import type { ActionCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";

type Biz = Id<"businesses">;

/** Runs `job` for each business in turn (or just `only`), and returns what each one gave. */
export async function eachBusiness<T>(ctx: Pick<ActionCtx, "runQuery">, only: Biz | undefined, job: (asBusiness: Biz) => Promise<T>): Promise<T[]> {
  const all: Biz[] = only ? [only] : await ctx.runQuery(internal.business.everyId, {});
  const out: T[] = [];
  const failed: string[] = [];
  for (const b of all) {
    try { out.push(await job(b)); } catch (e) { failed.push(`${b}: ${String((e as Error)?.message ?? e).split("\n")[0].slice(0, 200)}`); }
  }
  if (failed.length) throw new Error(`Failed for ${failed.length} of ${all.length} businesses: ${failed.slice(0, 5).join("; ")}`);
  return out;
}
