// Marketing: reading and noting on a post, for the Planner (posts.ts) and for posting it (publish.ts).
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { businessInScope } from "./business";
import { MAX_LOG, type Words } from "./posts";

type Ctx = QueryCtx | MutationCtx;
type Body = Doc<"postBodies">;
export const bodyOf = async (ctx: Ctx, p: Pick<Doc<"posts">, "_id">) => await ctx.db.query("postBodies").withIndex("by_post", (q) => q.eq("postId", p._id)).unique();
export const wordsOf = (b: Body | null): Words => ({ caption: b?.caption ?? "", ...(b?.split ? { split: true } : {}), ...(b?.captions ? { captions: b.captions } : {}), ...(b?.notes ? { notes: b.notes } : {}), ...(b?.youtube ? { youtube: b.youtube } : {}) });
/** The owner turned approval off for this business (posts.setApproval). */
export async function approvalOff(ctx: Ctx): Promise<boolean> {
  const biz = businessInScope(ctx);
  return !!(biz && (await ctx.db.get(biz))?.marketing?.skipApproval);
}
/** A cut deleted from Review can't be posted: what to say, or null. */
export async function stillInReview(ctx: Ctx, p: Pick<Doc<"posts">, "media">): Promise<string | null> {
  for (const m of p.media) {
    const ver = m.versionId ? await ctx.db.get(m.versionId) : null;
    if (m.source === "review" && !(ver && (await ctx.db.get(ver.videoId)))) return `${m.name} was deleted from Review. Take it off, or add it again.`;
  }
  return null;
}
/** WP is posting it at this moment, so it can't be changed. */
export const sendingNow = (p: Pick<Doc<"posts">, "sends">) => !!p.sends?.some((s) => s.state === "sending");

/** Its Activity with these lines added. Typing saves every few seconds: one line for a sitting, not one for each save. */
export function withLines(log: Body["log"], by: string, lines: readonly string[], now = Date.now()): Body["log"] {
  const out = [...log];
  for (const text of lines) {
    const last = out.at(-1);
    if (last && last.text === text && last.by === by && now - last.at < 3_600_000) out[out.length - 1] = { ...last, at: now };
    else out.push({ at: now, by, text });
  }
  return out.slice(-MAX_LOG);
}
export async function addLog(ctx: MutationCtx, postId: Id<"posts">, by: string, ...lines: string[]) {
  const b = await bodyOf(ctx, { _id: postId });
  if (b) await ctx.db.patch(b._id, { log: withLines(b.log, by, lines) });
}
