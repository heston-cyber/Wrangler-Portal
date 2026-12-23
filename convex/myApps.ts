// Settings › Downloads: what this person already has of WP's own apps (lib/myApps.ts), and whether they may have each. Their
// own login only, the same in every business, so plain access with macDownload's own check (as switcher.ts does).
import { v, ConvexError } from "convex/values";
import { mutation, query } from "./_generated/server";
import { bump } from "./lib/rate";
import { appsOf, noteOpened } from "./lib/myApps";
import { callerOf, mayDownload } from "./macDownload";

/** null: signed out, a call-sheet guest, or a phone handed over. */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const me = await callerOf(ctx);
    if (!me) return null;
    const { mac, iphone } = await appsOf(ctx, { _id: me.userId, email: me.email });
    return { mac: { may: (await mayDownload(ctx, me.email)) === "yes", ...mac }, iphone };
  },
});

/** The Mac app says it's open, signed in as this person. (The iPhone app's own check-in says so: security.seenDevice.) */
export const opened = mutation({
  args: { version: v.string() },
  handler: async (ctx, { version }): Promise<null> => {
    const me = await callerOf(ctx);
    if (!me) throw new ConvexError("Sign in first.");
    if (!/^\d{1,4}(\.\d{1,4}){1,3}$/.test(version)) return null;
    await bump(ctx, "appOpened", String(me.userId));
    await noteOpened(ctx, me.userId, "mac", version);
    return null;
  },
});
