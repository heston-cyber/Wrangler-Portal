// MT2 (Dec 22): how a scheduled job that covers every business runs: once per business, each acting only for that one
// (asBusiness). No single read or write then grows with the number of businesses, and one business's failure doesn't
// stop the others: the rest still run, then the job fails and Site watch is told (Convex keeps no record of a failed
// cron that it could find on its own). So a job does all of a business's work inside its own turn.
import type { ActionCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";

type Biz = Id<"businesses">;

/** Runs `job` for each business in turn (or just `only`), and returns what each one gave. `name` is the function's own,
 *  "footage.runDue". */
export async function eachBusiness<T>(ctx: Pick<ActionCtx, "runQuery" | "runMutation">, name: string, only: Biz | undefined, job: (asBusiness: Biz) => Promise<T>): Promise<T[]> {
  const all: Biz[] = only ? [only] : await ctx.runQuery(internal.business.everyId, {});
  const out: T[] = [];
  const failed: string[] = [];
  for (const b of all) {
    try { out.push(await job(b)); } catch (e) { failed.push(`${b}: ${String((e as Error)?.message ?? e).split("\n")[0].slice(0, 200)}`); }
  }
  if (failed.length) {
    const error = `Failed for ${failed.length} of ${all.length} businesses: ${failed.slice(0, 5).join("; ")}`;
    await ctx.runMutation(internal.siteWatch.jobFailed, { name, error });
    throw new Error(error);
  }
  return out;
}
