// Settings that follow Heston's account to every device (R2b): which details show next to videos, and in what
// order; and whether the Approve final button is on. Kept per user.
import { query, mutation } from "./lib/functions";
import { v, ConvexError } from "convex/values";
import { requireMe, viewerOf } from "./lib/access";
import { CREATE_TAPS } from "./lib/tools";
import { tableColsOf } from "./lib/tableCols";
import { dashWidgetsOk, sectionWidgetsOk } from "./lib/dashWidgets";
import { calendarPrefsOk } from "./lib/calendarPrefs";

const KEYS = ["details", "approveFinal", "quickAdd", "createTap", "tableCols", "dashWidgets", "sectionWidgets", "calendar", "gallery"] as const; // quickAdd (D248, Dec 14): which buttons Tasks › quick add shows
// createTap (Dec 19, C-014 W2): what one tap of the phone tab bar's Create does (lib/tools.ts CREATE_TAPS; the web and the iPhone app)
// tableCols (Dec 19, C-016 W4): each table's columns (order, hidden, sort), lib/tableCols.ts; saved made whole
// dashWidgets (Dec 19, C-037): the iPhone app's Dashboard widgets (which, what size, which fields), lib/dashWidgets.ts
// sectionWidgets (Dec 19, C-039): the same, one layout per section dashboard; up to 8,000 characters (the rest 2,000)
// gallery (Dec 23, C-184): { auto }: whether the phone's Scout tools send what they save to the Gallery by themselves (missing: yes)
// calendar (Dec 19, calendar round): the calendar's own settings (which view it opens in, week start, ...), lib/calendarPrefs.ts

// Anyone may ask (the video page does, whoever is looking); only the owner has any settings. Clients and guests get
// an empty answer rather than an error (C5 fix, Oct 24: a client opening a shared video hit "Not allowed." here).
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const me = await viewerOf(ctx);
    const out: Record<string, unknown> = {};
    if (me.kind !== "owner") return out;
    for (const k of KEYS) {
      const row = await ctx.db.query("userPrefs").withIndex("by_user_key", (q) => q.eq("userId", me.userId).eq("key", k)).first();
      if (row) out[k] = row.value;
    }
    return out;
  },
});

export const set = mutation({ whenReadOnly: true,
  args: { key: v.string(), value: v.any() },
  handler: async (ctx, { key, value: given }) => {
    let value = given;
    const me = await requireMe(ctx);
    if (!(KEYS as readonly string[]).includes(key)) throw new ConvexError("Unknown setting.");
    if (JSON.stringify(value ?? null).length > (key === "sectionWidgets" ? 8000 : 2000)) throw new ConvexError("That setting is too big.");
    if (key === "createTap" && !(CREATE_TAPS as readonly unknown[]).includes(value)) throw new ConvexError("Unknown choice.");
    if (key === "dashWidgets" && !dashWidgetsOk(value)) throw new ConvexError("Those widgets can't be saved.");
    if (key === "sectionWidgets" && !sectionWidgetsOk(value)) throw new ConvexError("Those widgets can't be saved.");
    if (key === "calendar" && !calendarPrefsOk(value)) throw new ConvexError("Those calendar settings can't be saved.");
    if (key === "gallery" && !(value && typeof value === "object" && Object.keys(value).length === 1 && typeof (value as { auto?: unknown }).auto === "boolean")) throw new ConvexError("That setting can't be saved.");
    const row = await ctx.db.query("userPrefs").withIndex("by_user_key", (q) => q.eq("userId", me.userId).eq("key", key)).first();
    // tableCols: the tables sent replace their own entry; the others stay (review L4: two devices, or a save before load)
    if (key === "tableCols") value = { ...tableColsOf(row?.value), ...tableColsOf(value) };
    if (row) await ctx.db.patch(row._id, { value, updatedAt: Date.now() });
    else await ctx.db.insert("userPrefs", { userId: me.userId, key, value, updatedAt: Date.now() });
  },
});
