// D212/D218 (Dec 4): /admin › Demos on the live portal. The links and their copies live on the demo deployment; these
// actions are the remote control, for the platform admin only (Heston), with the shared secret DEMO_ADMIN_SECRET and
// the demo deployment's address DEMO_API_URL (its .convex.site address) set in this deployment's settings.
import { ConvexError, v } from "convex/values";
import { action } from "./_generated/server";
import type { ActionCtx } from "./_generated/server";
import { api } from "./_generated/api";

export type DemoRow = {
  id: string; name: string; email: string | null; note: string | null; link: string; createdAt: number; endsAt: number;
  ended: boolean; endedAt: number | null; visits: number; sides: string[]; firstOpenedAt: number | null; lastOpenedAt: number | null;
  startOvers: number; askedInviteAt: number | null;
};

async function call(ctx: ActionCtx, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const me: { admin: boolean } = await ctx.runQuery(api.platform.me, {});
  if (!me.admin) throw new ConvexError("Not allowed.");
  const url = (process.env.DEMO_API_URL ?? "").replace(/\/+$/, ""), secret = process.env.DEMO_ADMIN_SECRET;
  if (!/^https:\/\/[a-z0-9-]+\.convex\.site$/.test(url) || !secret) throw new ConvexError("The demo site isn't set up yet.");
  let r: Response;
  try {
    r = await fetch(`${url}/demo-admin`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${secret}` }, body: JSON.stringify(body) });
  } catch {
    throw new ConvexError("Couldn't reach the demo site. Try again in a moment.");
  }
  const j = await r.json().catch(() => ({})) as Record<string, unknown>;
  if (!r.ok) throw new ConvexError(typeof j.error === "string" ? j.error : "The demo site said no.");
  return j;
}

export const list = action({
  args: {},
  handler: async (ctx) => (await call(ctx, { op: "list" })).links as DemoRow[],
});

export const create = action({
  args: { name: v.string(), email: v.optional(v.string()), note: v.optional(v.string()) },
  handler: async (ctx, a) => (await call(ctx, { op: "create", ...a })).link as DemoRow,
});

export const extend = action({
  args: { id: v.string() },
  handler: async (ctx, { id }) => (await call(ctx, { op: "extend", id })).link as DemoRow,
});

export const end = action({
  args: { id: v.string() },
  handler: async (ctx, { id }) => (await call(ctx, { op: "end", id })).link as DemoRow,
});
