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
import { makeFunctionReference } from "convex/server";
import { customAction, customCtx, customMutation, customQuery } from "convex-helpers/server/customFunctions";
import { v, type PropertyValidators } from "convex/values";
import { wrapDatabaseReader, wrapDatabaseWriter, type Rules } from "convex-helpers/server/rowLevelSecurity";
import { getAuthUserId } from "@convex-dev/auth/server";
import { action as rawAction, internalAction as rawInternalAction, internalMutation as rawInternalMutation, internalQuery as rawInternalQuery, mutation as rawMutation, query as rawQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "../_generated/server";
import type { DataModel, Id } from "../_generated/dataModel";
import { installDemoFetchGuard } from "./demo";

// D218 (Dec 4): on the demo deployment nothing leaves, whatever code tries (lib/demo.ts).
installDemoFetchGuard();
import { BUSINESS_TABLES, INHERITED_TABLES } from "./tenancy";
import { placeOf } from "./place";
import { narrowDb } from "./narrow";
import { allowed, type Scope } from "./scope";
import { pauseOf, pausedError } from "./paused";
import { isReadOnly, readOnlyError } from "./readOnly";
export { allowed, type Scope } from "./scope";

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
  // MT3: exactly one business, the one of the place this device is in (lib/place.ts): an owner's and a team member's as
  // before; a client's is the only one their call can reach. A vendor's is where their call starts; it may name another
  // they work for (the apps' "Working for" choice), and then acts for that one only (vendorPortal.ts).
  const { places, place } = await placeOf(ctx, user!);
  // Signed in, but in no business (their access was taken back, or they left): they reach none, and don't settle on the first
  // one a record of theirs turns up in, as a signed-out visitor with a link does (Dec 22). A link still opens (`visit`).
  if (!place) { scope.none = true; return scope; }
  scope.place = place._id;
  scope.clientOf = new Set(places.filter((m) => m.role === "client").map((m) => m.businessId as string));
  // MT4: the business they're in is paused: they reach nothing of it (lib/access.ts tells them why). Their other businesses
  // are a switch away, and another business's private link still opens (`visit`).
  // A vendor's call may still name another business they work for (the apps' "Working for"): those are all it can reach, and
  // it does nothing for any until it names one (vendorPortal.ts; `stampFor`).
  if (await pauseOf(ctx, place.businessId)) {
    scope.paused = true;
    if (place.role === "vendor") for (const m of places) if (m.role === "vendor" && !(await pauseOf(ctx, m.businessId))) scope.members.add(m.businessId);
    scope.none = !scope.members.size;
    return scope;
  }
  if (place.role === "owner") { scope.owner = place.businessId; scope.isOwner = true; return scope; }
  if (place.role === "team") { scope.owner = place.businessId; scope.isTeam = true; return scope; } // Phase 5e: what they may do there is each function's own check
  scope.client = place.role === "client";
  for (const m of places) if (m._id === place._id || (place.role === "vendor" && m.role === "vendor")) scope.members.add(m.businessId);
  scope.pin = place.businessId;
  return scope;
}

/** The business a new record made by this caller belongs to. */
// Step 6: a non-owner's new record belongs to the share or link they're acting through. With none resolved yet,
// a client of exactly one business stamps that one; anything else is ambiguous and refused.
export function stampFor(scope: Scope): Id<"businesses"> | null {
  if (scope.none) return null;
  if (scope.isOwner || scope.isTeam) return scope.owner;
  if (scope.only) return scope.only;
  if (scope.paused) return null; // MT4: their own is paused, and they named no other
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
  if (scope.paused || (!scope.members.size && !scope.pin)) return NO_BIZ;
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

/** The database under the guard, for `visit` below and nothing else. */
const beneath = new WeakMap<Scope, QueryCtx["db"]>();

/** Moves a call to one business. In a business they're in now, a person stays who they are. In any other, they're just
 *  someone with the link: never its owner or team; its client if they are one (`link`, for the call that opened it). */
function moveTo(scope: Scope, b: Id<"businesses">, link: boolean): boolean {
  if ((scope.isOwner || scope.isTeam) && scope.owner === b) return true; // the business they're in: as themselves
  if (scope.only) return scope.only === b; // a call acts for one business from start to end
  if (scope.members.has(b) && (scope.client || !link || !scope.clientOf?.has(b))) { scope.only = b; return true; }
  if (!scope.isOwner && !scope.isTeam && !scope.members.size && scope.pin && scope.pin !== b) return false; // signed out, and already reading another's
  scope.owner = null; scope.isOwner = false; scope.isTeam = false; scope.none = false; scope.paused = false; scope.client = false; scope.members = new Set();
  scope.only = b; scope.pin = b; scope.visit = true;
  return true;
}

/**
 * MT3 (Heston, Dec 22): a private link (a review link, an invoice, a briefing, a quote) opens for whoever holds it, also
 * when they're signed in to another business. `find` looks up one record by the link's secret, over every business; the
 * rest of the call then reaches only that record's business, as anyone with the link would: a client there if they are one
 * (viewerOf), and otherwise a visitor. Without this, someone signed in to their own business was told "missing".
 * Only ever look up by a secret here: tests/mt3Links.test.ts holds every use to a token index.
 */
export async function visit<T extends { businessId?: Id<"businesses"> }>(ctx: QueryCtx | MutationCtx, find: (db: QueryCtx["db"]) => Promise<T | null>): Promise<T | null> {
  const scope = (ctx as { scope?: Scope | null }).scope;
  if (!scope) { // trusted server code: also the first step of an action someone signed out started with a link
    const row = await find(ctx.db);
    if (await pauseOf(ctx, row?.businessId)) throw pausedError();
    return row;
  }
  const row = await find(beneath.get(scope) ?? ctx.db);
  if (!row?.businessId || (scope.none && !(await ctx.auth.getUserIdentity()))) return null; // a job acting for no business stays there
  if (!scope.trusted && (await pauseOf(ctx, row.businessId))) throw pausedError(); // MT4: the page says so, instead of "missing"
  return moveTo(scope, row.businessId, true) ? row : null;
}
/** The same for a business's public booking page, found by its address (businesses are not secret; what it shows is). */
export async function visitPublic(ctx: QueryCtx | MutationCtx, businessId: Id<"businesses">) {
  const scope = (ctx as { scope?: Scope | null }).scope;
  if (!scope?.trusted && (await pauseOf(ctx, businessId))) throw pausedError();
  if (scope && !moveTo(scope, businessId, true)) throw new Error("Already acting for another business.");
}

function rulesFor(scope: Scope, raw: QueryCtx["db"]): Rules<unknown, DataModel> {
  const rules: Record<string, unknown> = {};
  // MT4: whichever way a call got here, a paused business's records are invisible to it and can't be changed. Only server
  // code acting for the business (`trusted`) goes on: Stripe's events are recorded, a job that was running finishes.
  const paused = new Map<string, Promise<boolean>>();
  const open = async (b: Id<"businesses"> | undefined) => {
    if (!allowed(scope, b)) return false;
    if (scope.trusted) return true;
    if (!paused.has(b!)) paused.set(b!, pauseOf({ db: raw }, b).then((p) => !!p));
    return !(await paused.get(b!));
  };
  const rule = async (_: unknown, doc: { businessId?: Id<"businesses"> }) => open(doc.businessId);
  for (const t of BUSINESS_TABLES) rules[t] = { read: rule, modify: rule, insert: rule };
  // Wrangler Sign's audit trail belongs to its document's business.
  for (const t of INHERITED_TABLES) {
    const viaDoc = async (_: unknown, ev: { documentId: Id<"wsDocuments"> }) => open((await raw.get(ev.documentId))?.businessId);
    rules[t] = { read: viaDoc, modify: viaDoc, insert: viaDoc };
  }
  return rules as Rules<unknown, DataModel>;
}
// The guard. MT2: under the rules, a read of a business table starts from the caller's own records (lib/narrow.ts), so
// it costs the same however many businesses there are. The rules still check every record that comes back.
const guardedReader = (ctx: QueryCtx, scope: Scope) => (beneath.set(scope, ctx.db), wrapDatabaseReader(ctx, narrowDb(ctx.db, scope), rulesFor(scope, ctx.db)));
const guardedWriter = (ctx: MutationCtx, scope: Scope) => (beneath.set(scope, ctx.db), wrapDatabaseWriter(ctx, narrowDb(ctx.db, scope), rulesFor(scope, ctx.db))) as unknown as MutationCtx["db"];

/**
 * Step 5: the client record a project or share names (matched by name, ignoring case, within the business; made if
 * there isn't one, marked fromProjects so it doesn't show as a separate "New client"). Returns its id.
 */
export async function linkClient(db: MutationCtx["db"], businessId: Id<"businesses"> | null | undefined, name: string): Promise<Id<"clients"> | undefined> {
  const n = name.trim();
  if (!n || !businessId) return undefined; // MT1 review: no business, no client to link (never another business's or nobody's)
  const rows = await db.query("clients").withIndex("by_business", (q) => q.eq("businessId", businessId)).collect();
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
  return { owner: biz, members: new Set(), pin: null, only: null, isOwner: true, trusted: true };
}

/** MT1: what a job scheduled by someone who reached no business acts for: an empty scope (sees and writes nothing of any
 *  business), carried in `asBusiness` as this marker so the job can't fall back to plain access. */
export const NO_BIZ = "none" as const;
/** MT3 (security check, Dec 22): an action started by someone signed in who was in no business. Its later steps still may
 *  act for nobody but the person: if they've joined a business since, the step is refused, or the first step's check could
 *  be passed in one business and the rest done in the next. */
export const NOWHERE = "nowhere" as const;
const emptyScope = (): Scope => ({ owner: null, members: new Set(), pin: null, only: null, isOwner: false, none: true });

// Step 4: trusted server code (crons, the Claude connectors, signing links) says which business it's acting for by
// passing `asBusiness`. Every internal function accepts it; inside, that function then sees only that business, and
// anything it runs or schedules carries the business along.
// Exported for the few plain internal functions (from _generated/server) that business-scoped code runs: the business
// comes along in their arguments, and Convex refuses an argument a function doesn't name.
export const asBusinessArg = { asBusiness: v.optional(v.union(v.id("businesses"), v.literal(NO_BIZ), v.literal(NOWHERE))) };
// A carried business wins over one the call names (code acting for one business can't name another), except NO_BIZ:
// code acting for no business that names one (a fan-out, a record it was handed) acts for that one.
const withBiz = (args: unknown, biz: Id<"businesses"> | typeof NO_BIZ | typeof NOWHERE | null | undefined) => {
  if (!biz) return args;
  const a = (args as Record<string, unknown>) ?? {};
  if ((biz === NO_BIZ || biz === NOWHERE) && a.asBusiness) return args;
  return { ...a, asBusiness: biz };
};

type Scheduler = MutationCtx["scheduler"];
// Step 6: the business can be decided when the job is scheduled (a function), not when the call starts, so a guest's
// job belongs to the share they reached during the call.
type Marked = Id<"businesses"> | typeof NO_BIZ | typeof NOWHERE;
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
  return { db: guardedReader(ctx, scope), scope };
}));

const stampOf = (scope: Scope) => async () => {
  const b = stampFor(scope);
  if (b) return b;
  if (!scope.members.size && !scope.pin) return null; // nobody, nothing reached yet: no business to give it (refused at insert)
  throw new Error("Which business this belongs to isn't clear.");
};

/**
 * MT3: the place (membership) the page was showing when someone pressed the button. The website adds it to every save for
 * people with more than one (src/lib/place.ts). If this device has moved to another business since, in another tab, the
 * save is refused: nothing a page of one business sends can land in another. Left out (the apps, link pages, people with
 * one place), nothing changes.
 */
export const placeArg = { place: v.optional(v.string()) };
export const MOVED = "You're in another business now. Reload this page, then try again.";

/** MT5-D9. `whenReadOnly: true` on a save or action: staff can still use it while their business is read-only. For their own
 *  settings and what they've read, taking someone's access or a link away, disconnecting a service, exporting, and deleting
 *  the business. An option, not a builder of its own, so everything that finds public functions by `mutation(` still finds
 *  these. tests/readOnly.test.ts holds the list. */
type Held = { whenReadOnly?: true };
export const mutation = customMutation(rawMutation, {
  args: placeArg,
  input: async (ctx: MutationCtx, { place }: { place?: string }, { whenReadOnly }: Held) => {
    const scope = await scopeFor(ctx);
    if (place !== undefined && scope.place !== place) throw new ConvexError(MOVED);
    const guarded = guardedWriter(ctx, scope);
    const stamp = stampOf(scope);
    const own = { db: stampingDb(guarded, stamp), scheduler: carryingScheduler(ctx.scheduler, () => jobBusiness(scope)), ...carryingRuns(ctx, () => jobBusiness(scope)) };
    const held = !whenReadOnly && (scope.isOwner || scope.isTeam) && (await isReadOnly(ctx, scope.owner));
    return { ctx: { scope, ...(held ? changingNothing(own, ctx.storage, () => scope.isOwner || !!scope.isTeam) : own) }, args: {} };
  },
});
/** MT5-D9: staff of a read-only business change nothing: the first write, job or inner call of a save is refused, and all of
 *  it with that. `staff` is asked each time, because a private link of another business moves the call there (`visit`), where
 *  they're a client like any other. Counting how often something is tried is let through. */
function changingNothing<T extends { db: MutationCtx["db"]; scheduler: Scheduler } & Runs>(own: T, storage: MutationCtx["storage"], staff: () => boolean) {
  const stop = () => { if (staff()) throw readOnlyError(); };
  const refusing = <O extends object>(o: O, names: readonly string[], fine: (args: unknown[]) => boolean = () => false): O => new Proxy(o, {
    get(target, prop, receiver) {
      const x = Reflect.get(target, prop, receiver);
      if (typeof x !== "function") return x;
      return names.includes(String(prop)) ? async (...args: unknown[]) => { if (!fine(args)) stop(); return await (x as (...a: unknown[]) => unknown).apply(target, args); } : x.bind(target);
    },
  });
  const tries = ([a]: unknown[]) => a === "rateLimits" || (typeof a === "string" && !!own.db.normalizeId("rateLimits", a));
  const run = refusing({ runMutation: own.runMutation }, ["runMutation"]);
  return { ...own, db: refusing(own.db, ["insert", "patch", "replace", "delete"], tries), scheduler: refusing(own.scheduler, ["runAfter", "runAt"]), runMutation: run.runMutation, storage: refusing(storage, ["generateUploadUrl", "delete"]) };
}

// (by name, not through _generated/api, whose types are made from every file that imports this one)
const hereRef = makeFunctionReference<"query", { place?: string; vendorOf?: string; always?: boolean }, Id<"businesses"> | typeof NOWHERE | null>("switcher:here");
const named = (args: unknown, biz: Id<"businesses"> | typeof NOWHERE | typeof NO_BIZ) => ((args as { asBusiness?: unknown } | undefined)?.asBusiness ? args : withBiz(args, biz));
/** What an action started from one business's page runs stays in that business, also if the person switches while it runs
 *  (lib/functions.ts moveTo then lets it reach nothing). A step that names its own business keeps it. */
function staying(ctx: ActionCtx, biz: Id<"businesses"> | typeof NOWHERE): ActionCtx {
  const later = biz === NOWHERE ? NO_BIZ : biz; // (a job runs with nobody signed in: started from no business, it acts for none)
  return new Proxy(ctx, {
    get(target, prop, receiver) {
      if (prop === "runQuery" || prop === "runMutation" || prop === "runAction") return (f: never, a?: unknown) => (target[prop] as (f: never, a: never) => unknown)(f, named(a, biz) as never);
      if (prop === "scheduler") return { runAfter: (d: number, f: never, a?: unknown) => target.scheduler.runAfter(d, f, named(a, later) as never), runAt: (d: number, f: never, a?: unknown) => target.scheduler.runAt(d, f, named(a, later) as never), cancel: (id: never) => target.scheduler.cancel(id) };
      const x = Reflect.get(target, prop, receiver);
      return typeof x === "function" ? x.bind(target) : x;
    },
  });
}
const placedAction = customAction(rawAction, { args: placeArg, input: async (_ctx: ActionCtx, _args: { place?: string }, _held: Held) => ({ ctx: {}, args: {} }) });
type PlacedAction = typeof placedAction;
/** A public action. An action runs in steps, and each step asks afresh who is calling: someone who switches business while
 *  it runs would have it check their rights in one and work in the other (security check, Dec 22, H1). So the business is
 *  read once, here, whether or not the caller sent the page's place, and every step stays in it. One that acts through a
 *  link (`token`, `share`) works for the link's business instead, which its own check finds; `tokenAction` below is for one
 *  whose `token` is something else. Someone signed out has none to hold; someone in no business stays in none (NOWHERE). A
 *  vendor's call may name another business they work for (`businessId`, the apps' "Working for"): then it's held there. */
const heldAction = (links: boolean) => ((def: Held & { args?: PropertyValidators; handler: (ctx: ActionCtx, args: Record<string, unknown>) => unknown }) => rawAction({
  args: { ...def.args, ...placeArg },
  handler: async (ctx, { place, ...args }: Record<string, unknown>) => {
    const linked = links && !!(args.token || args.share);
    if (linked && place === undefined) return await def.handler(ctx, args);
    const biz = await ctx.runQuery(hereRef, { ...(place === undefined ? {} : { place: place as string }), ...(typeof args.businessId === "string" ? { vendorOf: args.businessId } : {}), ...(def.whenReadOnly || linked ? { always: true } : {}) });
    return await def.handler(linked || !biz ? ctx : staying(ctx, biz), args);
  },
})) as unknown as PlacedAction;
export const action = heldAction(true);
/** The same for an action whose `token` isn't a link of ours (Todoist's key). */
export const tokenAction = heldAction(false);

// Internal functions. Called from an action on behalf of a signed-in person (Convex passes their sign-in along), they
// get the same guard as a public function. Called with `asBusiness` (trusted server code acting for a business),
// they see only that business (NO_BIZ: none at all). Called with neither, they're trusted server code with plain
// access; MT1: a business record they write must name its business itself (nothing is stamped for them).
const unlessMoved = async (ctx: QueryCtx | MutationCtx, b: Marked | undefined) => {
  if (b !== NOWHERE) return b;
  if ((await scopeFor(ctx)).place) throw new ConvexError(MOVED);
  return undefined;
};
export const internalQuery = customQuery(rawInternalQuery, {
  args: asBusinessArg,
  input: async (ctx: QueryCtx, { asBusiness: named }: { asBusiness?: Marked }) => {
    const asBusiness = await unlessMoved(ctx, named);
    const identity = await ctx.auth.getUserIdentity();
    if (!identity && !asBusiness) return { ctx: { db: ctx.db, scope: null as Scope | null, asBusiness: undefined as Id<"businesses"> | undefined }, args: {} };
    const biz = asBusiness === NO_BIZ ? undefined : asBusiness;
    const scope = identity && asBusiness !== NO_BIZ ? await scopeFor(ctx) : biz ? ownerScope(biz) : emptyScope();
    if (identity && biz && !moveTo(scope, biz, false)) throw new Error("Already acting for another business."); // someone signed in, acting through one business's link (MT3: whichever business they're in)
    return { ctx: { db: guardedReader(ctx, scope), scope, asBusiness: biz }, args: {} };
  },
});

export const internalMutation = customMutation(rawInternalMutation, {
  args: asBusinessArg,
  input: async (ctx: MutationCtx, { asBusiness: named }: { asBusiness?: Marked }) => {
    const asBusiness = await unlessMoved(ctx, named);
    const identity = await ctx.auth.getUserIdentity();
    if (!identity && !asBusiness) return { ctx: { db: stampingDb(ctx.db, async () => null), scheduler: ctx.scheduler, scope: null as Scope | null, asBusiness: undefined as Id<"businesses"> | undefined }, args: {} };
    const biz = asBusiness === NO_BIZ ? undefined : asBusiness;
    const scope = identity && asBusiness !== NO_BIZ ? await scopeFor(ctx) : biz ? ownerScope(biz) : emptyScope();
    if (identity && biz && !moveTo(scope, biz, false)) throw new Error("Already acting for another business."); // someone signed in, acting through one business's link (MT3: whichever business they're in)
    const guarded = guardedWriter(ctx, scope);
    return { ctx: { db: stampingDb(guarded, stampOf(scope)), scheduler: carryingScheduler(ctx.scheduler, () => jobBusiness(scope)), ...carryingRuns(ctx, () => jobBusiness(scope)), scope: scope as Scope | null, asBusiness: biz }, args: {} };
  },
});

export const internalAction = customAction(rawInternalAction, {
  args: asBusinessArg,
  input: async (ctx: ActionCtx, { asBusiness: named }: { asBusiness?: Marked }) => {
    const asBusiness = named === NOWHERE ? undefined : named;
    const s = named === NOWHERE ? staying(ctx, NOWHERE) : carrying(ctx, asBusiness); // no business named (a cron): the same context, unchanged; NO_BIZ is carried on to what it runs
    // ctx.asBusiness: the business this run acts for (undefined when it acts for none in particular).
    return { ctx: { runQuery: s.runQuery, runMutation: s.runMutation, runAction: s.runAction, scheduler: s.scheduler, asBusiness: asBusiness === NO_BIZ ? undefined : asBusiness }, args: {} };
  },
});
