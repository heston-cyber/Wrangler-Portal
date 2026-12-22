// Wrangler Portal, Phase 0.5d (Oct 28): the query and mutation builders every backend file uses.
//
// Step 2: a new record in a business-owned table (lib/tenancy.ts) gets its `businessId` filled in.
// Step 3: every PUBLIC query and mutation runs behind a database guard that only lets it see and change records of
// the caller's business:
//   - an owner (an owner membership; MT1: nothing else makes an owner) sees only their own business;
//   - a signed-in client sees the businesses they're a client of;
//   - anyone else (a guest on a share link, a signer on a signing link) is pinned to the business of the first
//     record they reach (the share or signing link itself), and sees nothing of any other business.
// Records outside the scope are simply invisible (a lookup answers null, a list leaves them out), and changing one
// is refused. Internal functions are trusted server code: they keep plain access.
// MT1 (Heston, Dec 21): there is no default business. A record without a businessId belongs to no business: nobody's scope
// reaches it, and nothing may write one (a write that can't say whose it is, is refused rather than given to anyone).
import { ConvexError } from "convex/values";
import { nameKey } from "./names";
import { customAction, customCtx, customMutation, customQuery } from "convex-helpers/server/customFunctions";
import { v } from "convex/values";
import { wrapDatabaseReader, wrapDatabaseWriter, type Rules } from "convex-helpers/server/rowLevelSecurity";
import { getAuthUserId } from "@convex-dev/auth/server";
import { internalAction as rawInternalAction, internalMutation as rawInternalMutation, internalQuery as rawInternalQuery, mutation as rawMutation, query as rawQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "../_generated/server";
import type { DataModel, Id } from "../_generated/dataModel";
import { installDemoFetchGuard } from "./demo";

// D218 (Dec 4): on the demo deployment nothing leaves, whatever code tries (lib/demo.ts).
installDemoFetchGuard();
import { BUSINESS_TABLES, INHERITED_TABLES } from "./tenancy";
import { sideOf } from "./roles";

export type Scope = {
  owner: Id<"businesses"> | null;        // an owner: exactly this business
  members: Set<string>;                   // a client: these businesses
  pin: Id<"businesses"> | null;           // anyone else: the first business they reach
  only: Id<"businesses"> | null;          // step 6: set once a share or link is resolved; then only its business
  isOwner: boolean;
  isTeam?: boolean;                       // Phase 5e: a team member: exactly `owner`'s business, like the owner (not an owner)
  none?: boolean;                         // MT1: a job that acts for no business: it reaches none, ever (it never pins)
};

/** Who is calling and which businesses they may see. Reads only global tables (users, memberships, businesses). */
export async function scopeFor(ctx: QueryCtx | MutationCtx): Promise<Scope> {
  const scope: Scope = { owner: null, members: new Set(), pin: null, only: null, isOwner: false };
  const userId = await getAuthUserId(ctx);
  const user = userId ? await ctx.db.get(userId) : null;
  const email = (user?.email ?? "").toLowerCase();
  if (!email) return scope;
  // Phase 5b step 4 (D127): a call-sheet guest gets no owner or client reach, like someone signed out (lib/guests.ts).
  if (user?.role === "guest") return scope;
  // MT1 review: the platform admin's login reaches no business's records, whatever memberships its email may carry.
  if (user?.role === "admin") { scope.none = true; return scope; }
  // Second review A (Nov 17): a blocked session keeps its own business here (an action already running can't spill into
  // another business); refusing it is viewerOf's and the sign-in helpers' job (lib/sessionLock.ts).
  const ms = (await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", email)).collect()).filter((m) => !m.revokedAt);
  const ownerM = ms.filter((m) => m.role === "owner").sort((a, b) => a.createdAt - b.createdAt)[0];
  if (ownerM) { scope.owner = ownerM.businessId; scope.isOwner = true; return scope; }
  // Phase 5e: a team member sees only the business they work in (what they may do there is each function's own check).
  const teamM = ms.filter((m) => m.role === "team").sort((a, b) => a.createdAt - b.createdAt)[0];
  if (teamM && user?.role === "team") { scope.owner = teamM.businessId; scope.isTeam = true; return scope; }
  if (user?.role === "team") return scope;
  // Nov 2: a login on its vendor side gets no client reach (vendor calls focus on one of their vendor businesses).
  if (sideOf(user?.role, ms) !== "vendor") for (const m of ms) if (m.role === "client") scope.members.add(m.businessId);
  return scope;
}

export function allowed(scope: Scope, businessId: Id<"businesses"> | undefined | null): boolean {
  const b = businessId ?? null;
  if (!b) return false; // MT1: a record of no business is nobody's
  if (scope.none) return false; // MT1 review: a job acting for no business reaches none (it doesn't pin the first it reads)
  if (scope.isOwner || scope.isTeam) return b === scope.owner;
  if (scope.only) return b === scope.only;
  if (b && scope.members.has(b)) return true;
  if (scope.pin === null) { scope.pin = b; return true; }
  return b === scope.pin;
}

/** The business a new record made by this caller belongs to. */
// Step 6: a non-owner's new record belongs to the share or link they're acting through. With none resolved yet,
// a client of exactly one business stamps that one; anything else is ambiguous and refused.
export function stampFor(scope: Scope): Id<"businesses"> | null {
  if (scope.none) return null;
  if (scope.isOwner || scope.isTeam) return scope.owner;
  if (scope.only) return scope.only;
  if (scope.pin) return scope.pin;
  if (scope.members.size === 1) return [...scope.members][0] as Id<"businesses">;
  return null;
}

/** Step 6: the business a job scheduled by this caller acts for. Like stamping: never unscoped for a client whose
 *  business is unclear (that would run the job with full access). MT1: a caller who has reached no business yet (signed
 *  out, nothing opened) schedules a job that acts for no business: it runs with an empty scope, so it can't read or
 *  write any business's records (see `noBusiness` below), never with plain access and never as anyone's. */
function jobBusiness(scope: Scope): Id<"businesses"> | typeof NO_BIZ {
  const b = stampFor(scope);
  if (b) return b;
  if (!scope.members.size && !scope.pin) return NO_BIZ;
  throw new Error("Which business this belongs to isn't clear.");
}

/**
 * Step 6: narrow a non-owner caller to one business, once the share or link they came through is known. After this
 * the call sees only that business, even when the caller is a client of others too, and anything it writes or
 * schedules belongs to it. Owners are already scoped to their own business; trusted server code (no scope) is left alone.
 */
export function focusBusiness(ctx: object, businessId: Id<"businesses"> | undefined | null) {
  const scope = (ctx as { scope?: Scope | null }).scope;
  if (!scope || scope.isOwner || scope.isTeam) return;
  const b = businessId ?? null;
  if (!b) throw new Error("That record belongs to no business."); // MT1: never focus on "no business" (it would widen nothing, but says something is wrong)
  if (scope.only && scope.only !== b) throw new Error("Already acting for another business.");
  scope.only = b;
  scope.pin = scope.pin ?? b;
}

function rulesFor(scope: Scope, raw: QueryCtx["db"]): Rules<unknown, DataModel> {
  const rules: Record<string, unknown> = {};
  const rule = async (_: unknown, doc: { businessId?: Id<"businesses"> }) => allowed(scope, doc.businessId);
  for (const t of BUSINESS_TABLES) rules[t] = { read: rule, modify: rule, insert: rule };
  // Wrangler Sign's audit trail belongs to its document's business.
  for (const t of INHERITED_TABLES) {
    const viaDoc = async (_: unknown, ev: { documentId: Id<"wsDocuments"> }) => allowed(scope, (await raw.get(ev.documentId))?.businessId);
    rules[t] = { read: viaDoc, modify: viaDoc, insert: viaDoc };
  }
  return rules as Rules<unknown, DataModel>;
}

/**
 * Step 5: the client record a project or share names (matched by name, ignoring case, within the business; made if
 * there isn't one, marked fromProjects so it doesn't show as a separate "New client"). Returns its id.
 */
export async function linkClient(db: MutationCtx["db"], businessId: Id<"businesses"> | null | undefined, name: string): Promise<Id<"clients"> | undefined> {
  const n = name.trim();
  if (!n || !businessId) return undefined; // MT1 review: no business, no client to link (never another business's or nobody's)
  const rows = (await db.query("clients").collect()).filter((c) => c.businessId === businessId);
  const found = rows.filter((c) => nameKey(c.name) === nameKey(n)); // review L4: lookalikes count as the same name
  // D56 review H1 (Nov 19): never take the first of two same-named clients; a share or project would reach the wrong one.
  if (found.length > 1) throw new ConvexError(`Two clients are called ${n}. Rename one in Clients first, then try again.`);
  if (found.length === 1) return found[0]._id;
  return await db.insert("clients", { name: n, createdAt: Date.now(), fromProjects: true, businessId });
}

/** Wraps a writer so new business records get a businessId, and projects and shares stay linked to their client. */
export function stampingDb(db: MutationCtx["db"], businessId: () => Promise<Id<"businesses"> | null>): MutationCtx["db"] {
  const withClient = async (table: string, doc: Record<string, unknown>, biz: Id<"businesses"> | null | undefined, explicit?: Id<"clients">) => {
    const names = table === "projects" || (table === "shares" && doc.kind === "client");
    if (!names || !("client" in doc)) return doc;
    const name = typeof doc.client === "string" ? doc.client : "";
    // D56 review: a company picked by id (moving a project to the one Heston chose) wins over looking it up by name,
    // as long as it really has that name; two same-named companies are never resolved by name alone.
    const picked = explicit ? ((await db.get(explicit)) as { name?: string; businessId?: Id<"businesses"> } | null) : null;
    const sameBiz = !!biz && picked?.businessId === biz; // D56 re-review L-c: never another business's (MT1: nor nobody's)
    if (picked && sameBiz && name.trim() && (picked.name ?? "").trim().toLowerCase() === name.trim().toLowerCase()) return { ...doc, clientId: explicit };
    return { ...doc, clientId: name.trim() ? await linkClient(db, biz, name) : undefined };
  };
  const insert = (async (table: string, doc: Record<string, unknown>) => {
    let d = doc;
    if (BUSINESS_TABLES.includes(table) && d.businessId === undefined) {
      const b = await businessId();
      // MT1: every business record names its business; one that can't is refused, never written untagged.
      if (!b) throw new Error(`A ${table} record must belong to a business.`);
      d = { ...d, businessId: b };
    }
    d = await withClient(table, d, d.businessId as Id<"businesses"> | undefined, typeof d.clientId === "string" ? d.clientId as Id<"clients"> : undefined);
    return db.insert(table as never, d as never);
  }) as MutationCtx["db"]["insert"];
  const patch = (async (a0: unknown, a1: unknown, a2?: unknown) => {
    // Both forms: patch(id, value) and patch(table, id, value).
    const [table, id, value] = a2 === undefined ? [null, a0, a1] : [a0 as string, a1, a2];
    const v0 = value as Record<string, unknown>;
    // MT1: a record's business is never taken away (a patch can't unset it).
    if (v0 && "businessId" in v0 && v0.businessId === undefined) throw new Error("A record's business can't be removed.");
    if (v0 && "client" in v0) {
      const t = table ?? (db.normalizeId("projects", id as string) ? "projects" : db.normalizeId("shares", id as string) ? "shares" : null);
      if (t === "projects" || t === "shares") {
        const cur = (await db.get(id as never)) as Record<string, unknown> | null;
        if (cur) {
          const next = await withClient(t, { ...cur, ...v0 }, cur.businessId as Id<"businesses"> | undefined, typeof v0.clientId === "string" ? v0.clientId as Id<"clients"> : undefined);
          const v1 = "clientId" in next ? { ...v0, clientId: next.clientId } : v0;
          return table ? db.patch(table as never, id as never, v1 as never) : db.patch(id as never, v1 as never);
        }
      }
    }
    return table ? db.patch(table as never, id as never, value as never) : db.patch(id as never, value as never);
  }) as MutationCtx["db"]["patch"];
  return new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "insert") return insert;
      if (prop === "patch") return patch;
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}

/** An owner's view of one business: used when trusted server code acts for a business (asBusiness). */
function ownerScope(biz: Id<"businesses">): Scope {
  return { owner: biz, members: new Set(), pin: null, only: null, isOwner: true };
}

/** MT1: what a job scheduled by someone who reached no business acts for: an empty scope (sees and writes nothing of any
 *  business), carried in `asBusiness` as this marker so the job can't fall back to plain access. */
export const NO_BIZ = "none" as const;
const emptyScope = (): Scope => ({ owner: null, members: new Set(), pin: null, only: null, isOwner: false, none: true });

// Step 4: trusted server code (crons, the Claude connectors, signing links) says which business it's acting for by
// passing `asBusiness`. Every internal function accepts it; inside, that function then sees only that business, and
// anything it runs or schedules carries the business along.
// Exported for the few plain internal functions (from _generated/server) that business-scoped code runs: the business
// comes along in their arguments, and Convex refuses an argument a function doesn't name.
export const asBusinessArg = { asBusiness: v.optional(v.union(v.id("businesses"), v.literal(NO_BIZ))) };
// A carried business wins over one the call names (code acting for one business can't name another), except NO_BIZ:
// code acting for no business that names one (a fan-out, a record it was handed) acts for that one.
const withBiz = (args: unknown, biz: Id<"businesses"> | typeof NO_BIZ | null | undefined) => {
  if (!biz) return args;
  const a = (args as Record<string, unknown>) ?? {};
  if (biz === NO_BIZ && a.asBusiness) return args;
  return { ...a, asBusiness: biz };
};

type Scheduler = MutationCtx["scheduler"];
// Step 6: the business can be decided when the job is scheduled (a function), not when the call starts, so a guest's
// job belongs to the share they reached during the call.
type BizSource = Id<"businesses"> | typeof NO_BIZ | null | undefined | (() => Id<"businesses"> | typeof NO_BIZ | null | undefined);
function carryingScheduler(s: Scheduler, src: BizSource): Scheduler {
  if (!src) return s;
  const biz = () => (typeof src === "function" ? src() : src);
  return new Proxy(s, {
    get(target, prop, receiver) {
      if (prop === "runAfter") return ((d: number, f: never, a?: unknown) => target.runAfter(d, f, withBiz(a, biz()) as never)) as Scheduler["runAfter"];
      if (prop === "runAt") return ((d: number | Date, f: never, a?: unknown) => target.runAt(d, f, withBiz(a, biz()) as never)) as Scheduler["runAt"];
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}

// MT1 (Dec 21): a mutation that runs another function in place (ctx.runQuery / ctx.runMutation) passes its business on,
// as its scheduler does; without this the inner function would act for no business and its writes would be refused.
type Runs = Pick<MutationCtx, "runQuery" | "runMutation">;
function carryingRuns(ctx: MutationCtx, src: () => Id<"businesses"> | typeof NO_BIZ | null | undefined): Runs {
  return {
    runQuery: ((f: never, a?: unknown, ...o: never[]) => ctx.runQuery(f, withBiz(a, src()) as never, ...o)) as unknown as MutationCtx["runQuery"],
    runMutation: ((f: never, a?: unknown, ...o: never[]) => ctx.runMutation(f, withBiz(a, src()) as never, ...o)) as unknown as MutationCtx["runMutation"],
  };
}

/** An action context whose runQuery / runMutation / runAction / scheduler all act for this business. MT1 review: no
 *  business (a token or record that names none) acts for none (NO_BIZ), never with plain access. */
export function forBusiness<C extends ActionCtx>(ctx: C, biz: Id<"businesses"> | typeof NO_BIZ | null | undefined): C {
  return carrying(ctx, biz ?? NO_BIZ);
}
function carrying<C extends ActionCtx>(ctx: C, biz: Id<"businesses"> | typeof NO_BIZ | undefined): C {
  if (!biz) return ctx;
  return new Proxy(ctx, {
    get(target, prop, receiver) {
      if (prop === "runQuery") return ((f: never, a?: unknown) => target.runQuery(f, withBiz(a, biz) as never)) as ActionCtx["runQuery"];
      if (prop === "runMutation") return ((f: never, a?: unknown) => target.runMutation(f, withBiz(a, biz) as never)) as ActionCtx["runMutation"];
      if (prop === "runAction") return ((f: never, a?: unknown) => target.runAction(f, withBiz(a, biz) as never)) as ActionCtx["runAction"];
      if (prop === "scheduler") return carryingScheduler(target.scheduler, biz);
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}

export const query = customQuery(rawQuery, customCtx(async (ctx: QueryCtx) => {
  const scope = await scopeFor(ctx);
  return { db: wrapDatabaseReader(ctx, ctx.db, rulesFor(scope, ctx.db)), scope };
}));

const stampOf = (scope: Scope) => async () => {
  const b = stampFor(scope);
  if (b) return b;
  if (!scope.members.size && !scope.pin) return null; // nobody, nothing reached yet: no business to give it (refused at insert)
  throw new Error("Which business this belongs to isn't clear.");
};

export const mutation = customMutation(rawMutation, customCtx(async (ctx: MutationCtx) => {
  const scope = await scopeFor(ctx);
  const guarded = wrapDatabaseWriter(ctx, ctx.db, rulesFor(scope, ctx.db)) as unknown as MutationCtx["db"];
  const stamp = stampOf(scope);
  return { db: stampingDb(guarded, stamp), scope, scheduler: carryingScheduler(ctx.scheduler, () => jobBusiness(scope)), ...carryingRuns(ctx, () => jobBusiness(scope)) };
}));

// Internal functions. Called from an action on behalf of a signed-in person (Convex passes their sign-in along), they
// get the same guard as a public function. Called with `asBusiness` (trusted server code acting for a business),
// they see only that business (NO_BIZ: none at all). Called with neither, they're trusted server code with plain
// access; MT1: a business record they write must name its business itself (nothing is stamped for them).
export const internalQuery = customQuery(rawInternalQuery, {
  args: asBusinessArg,
  input: async (ctx: QueryCtx, { asBusiness }: { asBusiness?: Id<"businesses"> | typeof NO_BIZ }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity && !asBusiness) return { ctx: { db: ctx.db, scope: null as Scope | null, asBusiness: undefined as Id<"businesses"> | undefined }, args: {} };
    const biz = asBusiness === NO_BIZ ? undefined : asBusiness;
    const scope = identity ? await scopeFor(ctx) : biz ? ownerScope(biz) : emptyScope();
    if (identity && biz) focusBusiness({ scope }, biz); // a signed-in client, acting through one business's share
    return { ctx: { db: wrapDatabaseReader(ctx, ctx.db, rulesFor(scope, ctx.db)), scope, asBusiness: biz }, args: {} };
  },
});

export const internalMutation = customMutation(rawInternalMutation, {
  args: asBusinessArg,
  input: async (ctx: MutationCtx, { asBusiness }: { asBusiness?: Id<"businesses"> | typeof NO_BIZ }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity && !asBusiness) return { ctx: { db: stampingDb(ctx.db, async () => null), scheduler: ctx.scheduler, scope: null as Scope | null, asBusiness: undefined as Id<"businesses"> | undefined }, args: {} };
    const biz = asBusiness === NO_BIZ ? undefined : asBusiness;
    const scope = identity ? await scopeFor(ctx) : biz ? ownerScope(biz) : emptyScope();
    if (identity && biz) focusBusiness({ scope }, biz); // a signed-in client, acting through one business's share
    const guarded = wrapDatabaseWriter(ctx, ctx.db, rulesFor(scope, ctx.db)) as unknown as MutationCtx["db"];
    return { ctx: { db: stampingDb(guarded, stampOf(scope)), scheduler: carryingScheduler(ctx.scheduler, () => jobBusiness(scope)), ...carryingRuns(ctx, () => jobBusiness(scope)), scope: scope as Scope | null, asBusiness: biz }, args: {} };
  },
});

export const internalAction = customAction(rawInternalAction, {
  args: asBusinessArg,
  input: async (ctx: ActionCtx, { asBusiness }: { asBusiness?: Id<"businesses"> | typeof NO_BIZ }) => {
    const s = carrying(ctx, asBusiness); // no business named (a cron): the same context, unchanged; NO_BIZ is carried on to what it runs
    // ctx.asBusiness: the business this run acts for (undefined when it acts for none in particular).
    return { ctx: { runQuery: s.runQuery, runMutation: s.runMutation, runAction: s.runAction, scheduler: s.scheduler, asBusiness: asBusiness === NO_BIZ ? undefined : asBusiness }, args: {} };
  },
});
