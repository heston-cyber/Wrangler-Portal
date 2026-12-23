import { internalQuery, query, mutation } from "./lib/functions";
import { lockOf, sessionDead } from "./lib/sessionLock";
import { owedStep } from "./lib/twoStep";
import { v, ConvexError } from "convex/values";
import { platformAdminOf, projectOf, projectsFor, requireMe, requireSignedIn, viewerOf, whyNobody } from "./lib/access";
import { pauseOf } from "./lib/paused";
import { PERMS } from "./lib/perms";
import { toolsOf } from "./lib/tools";
import { BUSINESS_TABLES } from "./lib/tenancy";
import { getAuthUserId } from "@convex-dev/auth/server";
import { reservedName } from "./auth";
import { sidesOf } from "./lib/roles";
import { goTo, placeOf, placesOf } from "./lib/place";

// The signed-in person, or null. `allowed` = owner (the site as before); `role` tells the page which side to show.
export const me = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const user = await ctx.db.get(userId);
    if (!user) return null;
    const email = (user.email ?? "").toLowerCase();
    const local = email.split("@")[0] ?? "";
    const fallback = local ? local[0].toUpperCase() + local.slice(1) : null;
    // Second review L1: a session ended on the server (any way) tells the browser to sign out.
    if (await sessionDead(ctx) && !(await lockOf(ctx))) return { id: userId, email, name: (user.name as string | undefined) || fallback, allowed: false, role: null, sides: [] as Awaited<ReturnType<typeof sidesOf>>, team: null, tools: undefined as ReturnType<typeof toolsOf> | undefined, locked: null, ended: true };
    // Q2 (Nov 17): a phone handed over for a release shows its release and the hand-back, whatever page is opened.
    const lock = await lockOf(ctx);
    if (lock && lock.userId === userId) {
      const r = await ctx.db.get(lock.releaseId);
      return { id: userId, email, name: (user.name as string | undefined) || fallback, allowed: false, role: null, sides: [] as Awaited<ReturnType<typeof sidesOf>>, team: null, tools: undefined as ReturnType<typeof toolsOf> | undefined, locked: { releaseId: lock.releaseId, signer: r?.name ?? "the signer", signedOut: !!lock.signedOut } };
    }
    // Two-step sign-in (Dec 22): only the password so far, and a second step is due. Nobody until it's passed: the page asks.
    const step = await owedStep(ctx);
    if (step) return { id: userId, email, name: (user.name as string | undefined) || fallback, allowed: false, role: null, sides: [] as Awaited<ReturnType<typeof sidesOf>>, team: null, tools: undefined as ReturnType<typeof toolsOf> | undefined, locked: null, step };
    const v = await viewerOf(ctx);
    // MT4: the business they're in is paused: the page says so (src/shell/Paused.tsx), and what a client or vendor can still get.
    if (v.kind === "nobody" && v.paused) {
      const { place } = await placeOf(ctx, user);
      const pause = await pauseOf(ctx, place?.businessId), b = place ? await ctx.db.get(place.businessId) : null;
      return { id: userId, email, name: (user.name as string | undefined) || fallback, allowed: false, role: null, sides: [] as Awaited<ReturnType<typeof sidesOf>>, team: null, tools: undefined as ReturnType<typeof toolsOf> | undefined, locked: null, paused: { name: b?.name ?? "This business", kind: place!.role, papers: !pause?.hard && (place!.role === "client" || place!.role === "vendor") } };
    }
    const owner = v.kind === "owner";
    // Phase 5b step 4: a call-sheet guest's login (D127): the page shows it the guest pages and nothing else.
    // MT1 (Dec 21): "admin", the platform admin's own login (lib/access.ts platformAdminOf): the page shows it the admin pages only.
    const admin = !!(await platformAdminOf(ctx));
    const role: "owner" | "client" | "vendor" | "guest" | "team" | "admin" | null = owner ? "owner" : v.kind === "client" ? "client" : v.kind === "vendor" ? "vendor" : v.kind === "team" ? "team" : user.role === "guest" ? "guest" : admin ? "admin" : null;
    // Nov 2: a login that is a client and a vendor shows a switch between the two sides.
    const sides = owner || role === "guest" || role === "team" || role === "admin" ? [] : await sidesOf(ctx, email);
    // Phase 5e: a team member's role and switches decide their menu (the server checks every call again).
    const team = v.kind === "team" ? { role: v.team.role, perms: v.team.perms } : null;
    return { id: userId, email, name: (user.name as string | undefined) || fallback, allowed: owner, role, sides, team, locked: null, ...(owner ? { tools: toolsOf((await placeOf(ctx, user)).place?.tools ?? user.tools) } : {}) };
  },
});

/** Moves a client-and-vendor login to its other side (only to a side it has a live membership on). MT3: the website uses
 *  places.go; this stays for the iPhone app and for tabs opened before it. */
export const switchSide = mutation({ whenReadOnly: true,
  args: { side: v.union(v.literal("client"), v.literal("vendor")) },
  handler: async (ctx, { side }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Sign in first.");
    const user = await ctx.db.get(userId);
    const email = (user?.email ?? "").toLowerCase();
    if (!user || !email) throw new ConvexError("Sign in first.");
    const kind = (await viewerOf(ctx)).kind;
    if (kind !== "client" && kind !== "vendor") throw new ConvexError("Not allowed.");
    const { places, place } = await placeOf(ctx, user);
    const to = place?.role === side ? place : places.find((m) => m.role === side);
    if (!to) throw new ConvexError(side === "vendor" ? "No business has you as a vendor." : "No business has you as a client.");
    if (to !== place) await goTo(ctx, user, places, to);
    return side;
  },
});

// Used by actions: throws unless the caller is signed in as an owner. Phase 0.5d step 3: an action passes the ids it
// was given, and each must be a record of the owner's own business (anything else is "Not allowed.").
// Phase 5e: `perm` lets a team member with that switch through (an Editor only when every record named is on a project
// they're assigned to). Without it, the owner only.
export const assertAllowed = internalQuery({
  args: { ids: v.optional(v.array(v.string())), perm: v.optional(v.array(v.union(...PERMS.map((p) => v.literal(p))))) },
  handler: async (ctx, { ids, perm }) => {
    const v = await viewerOf(ctx);
    if (v.kind === "nobody") throw await whyNobody(ctx, v);
    if (v.kind === "team" && perm?.some((p) => v.team.perms[p])) {
      const only = await projectsFor(ctx, { userId: v.userId, name: v.name, email: v.email, team: v.team });
      if (only) for (const id of ids ?? []) { const p = await projectOf(ctx, id); if (!p || !only.has(p)) throw new Error("Not allowed."); }
      if (only && !ids?.length) throw new Error("Not allowed.");
    } else if (v.kind !== "owner") throw new Error("Not allowed.");
    const biz = v.businessId ?? null;
    for (const id of ids ?? []) {
      const table = BUSINESS_TABLES.find((t) => ctx.db.normalizeId(t as never, id));
      if (!table) continue; // not a business record (e.g. a file in storage)
      const doc = (await ctx.db.get(id as never)) as { businessId?: string } | null;
      if (!doc || !biz || doc.businessId !== biz) throw new Error("Not allowed.");
    }
    const name = v.name || "Owner";
    return { userId: v.userId, name, businessId: biz };
  },
});

// The name shown on notes and replies.
/** Settings › Tools (owner): saves the menu order, the tools off the menu and the Dashboard's widgets. */
export const setTools = mutation({ whenReadOnly: true,
  args: { tools: v.any() },
  handler: async (ctx, { tools }) => {
    const me = await requireMe(ctx);
    if (JSON.stringify(tools ?? null).length > 4000) throw new ConvexError("That's too long.");
    const user = await ctx.db.get(me.userId);
    const { place } = await placeOf(ctx, user!);
    if (place?.role !== "owner") throw new ConvexError("Not allowed.");
    await ctx.db.patch(place._id, { tools: toolsOf(tools) }); // MT3: this business's menu; their others keep theirs
    return null;
  },
});

export const setName = mutation({ whenReadOnly: true,
  args: { name: v.string() },
  handler: async (ctx, { name }) => {
    // Phase 5e: a team member names themselves too (Settings › Account).
    const who = await viewerOf(ctx);
    const me = who.kind === "team" ? { userId: who.userId, kind: "team" as const } : await requireSignedIn(ctx);
    const n = name.trim().replace(/\s+/g, " ").slice(0, 60);
    if (!n) throw new ConvexError("Enter a name.");
    // The reserved names are for the owners of the platform's own business (the protected one). A login has one name in all
    // its businesses, so any other owner could carry one into a business they're a client of (security check, Dec 22, L2).
    const user = await ctx.db.get(me.userId);
    let reserved = false;
    if (me.kind === "owner") for (const m of await placesOf(ctx, user?.email ?? "")) if (m.role === "owner" && (await ctx.db.get(m.businessId))?.protected) reserved = true;
    if (!reserved && n !== user?.name && reservedName(n)) throw new ConvexError("That name is taken.");
    await ctx.db.patch(me.userId, { name: n });
  },
});
