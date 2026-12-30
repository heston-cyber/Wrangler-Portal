// Phase 8b (Heston, Nov 18, D208/D209): the connector runs a site function as the business owner (lib/siteActions.ts
// lists which, lib/siteGuard.ts watches what it would send). Called only by the connector (portalMcp.ts), always with
// the key's business as asBusiness (lib/mcpServer.ts forBusiness). The site function's own wrapper then sees exactly
// what the owner signed in would: only that business, through the same row-level guard.
//
// C-197 (Heston, Dec 28: "get rid of the it asking for confirmation on the app before doing things. It should be able to
// do everything except actually send contracts or invoices"): what reaches someone or deletes something now happens at
// once, when Heston asked for it in the chat (`act`, with his words). Money keeps its lock: the guard refuses anything
// about a contract or a payment, and actions marked "owner" never run here at all.
import { v, ConvexError } from "convex/values";
import { getFunctionName, type Scheduler } from "convex/server";
import { internalMutation as rawInternalMutation, internalQuery as rawInternalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { ACTIONS, argsOf } from "./lib/siteActions";
import type { Entry } from "./lib/siteEntry";
import { pagesIn, pagesOut } from "./lib/noteMarkdown";
import { argsProblem, asUser, moneyHandedIn, moneyIn, ownerOnly, ownerUserOf, recording, scrub, summarize, type Outbound } from "./lib/siteGuard";
import { MONEY_KEPT_OUT, MONEY_REFUSED } from "./lib/moneyGuard";
import { STEP_ACTIONS, stepFn } from "./lib/siteSteps";
import { viewerOf } from "./lib/access";
import { audit } from "./lib/audit";
import { bump } from "./lib/rate";
import { asBusinessArg, scopeFor } from "./lib/functions";
import { SITE } from "./lib/site";
import { BUSINESS_TABLES } from "./lib/tenancy";

/** Re-review Med-1: the state-aware checks read records before the site function's own scoping, so they run only when
 *  every record the arguments name is this business's (otherwise the site function itself refuses, as for any id). */
async function allMine(ctx: QueryCtx | MutationCtx, biz: Id<"businesses">, x: unknown, depth = 0): Promise<boolean> {
  if (depth > 5) return true;
  if (typeof x === "string") {
    for (const t of BUSINESS_TABLES) {
      const id = ctx.db.normalizeId(t as never, x);
      if (!id) continue;
      const d = (await ctx.db.get(id)) as { businessId?: Id<"businesses"> } | null;
      return !d || d.businessId === biz;
    }
    return true;
  }
  if (Array.isArray(x)) { for (const y of x) if (!(await allMine(ctx, biz, y, depth + 1))) return false; return true; }
  if (x && typeof x === "object") { for (const y of Object.values(x)) if (!(await allMine(ctx, biz, y, depth + 1))) return false; }
  return true;
}
/** Dec 9 (step 8 review M1): when something in the arguments is another business's record, the state-aware check can't be
 *  run, so nothing is done. (It used to be skipped, which let any text holding such an id carry a change past its check.) */
const NOT_MINE = "Something named here isn't this business's.";
async function outsideOf(ctx: QueryCtx | MutationCtx, biz: Id<"businesses">, act: Entry, a: Record<string, unknown>): Promise<string | null> {
  if ((act.outside || act.ownerWhen || act.shows) && !(await allMine(ctx, biz, a))) throw new ConvexError(NOT_MINE);
  const no = await act.ownerWhen?.(ctx as QueryCtx, a);
  if (no) throw ownerOnly(no);
  return act.askWhen?.(a) ?? (await act.outside?.(ctx as QueryCtx, a)) ?? null;
}

// by: the owner who made the key (their own private things, never another owner's).
const runArgs = { by: v.optional(v.id("users")), asBusiness: v.optional(v.id("businesses")), action: v.string(), args: v.any() };

/** Signed in as the key's business's owner. The site's own checks must see the owner of THIS business, or nothing runs. */
async function asOwner<C extends QueryCtx | MutationCtx>(ctx: C, biz: Id<"businesses"> | "none" | "nowhere" | undefined, by?: Id<"users">): Promise<C> {
  if (!biz || biz === "none" || biz === "nowhere") throw new ConvexError("The connector has no business here.");
  const as = asUser(ctx, await ownerUserOf(ctx, biz, by), biz);
  const who = await viewerOf(as);
  const scope = await scopeFor(as);
  if (who.kind !== "owner" || who.businessId !== biz || scope.owner !== biz) throw new ConvexError("The connector can't act as this business's owner.");
  return as;
}

/** The action, its arguments checked as Convex would, and a context signed in as the key's business's owner. */
async function prepare<C extends QueryCtx | MutationCtx>(ctx: C, biz: Id<"businesses"> | undefined, by: Id<"users"> | undefined, action: string, args: unknown, fits: (e: Entry) => string | null) {
  const act: Entry | undefined = Object.prototype.hasOwnProperty.call(ACTIONS, action) ? ACTIONS[action] : undefined;
  if (!act) throw new ConvexError(`There's no action called ${action}. site_actions lists them.`);
  if (act.mode === "owner") throw ownerOnly(`Only the owner does this (${act.does}), on the site: ${SITE()}${act.at ?? "/"}`);
  const wrong = fits(act);
  if (wrong) throw new ConvexError(wrong);
  const a = (args ?? {}) as Record<string, unknown>;
  const problem = argsProblem(argsOf(action), a, "args", (table, id) => !!(table.startsWith("_") ? ctx.db.system.normalizeId(table as never, id) : ctx.db.normalizeId(table as never, id)));
  if (problem) throw new ConvexError(`${problem}. site_actions shows ${action}'s arguments.`);
  const no = act.refuse?.(a);
  if (no) throw new ConvexError(no);
  return { act, a: pagesIn(a, act.page), as: await asOwner(ctx, biz, by) };
}

/** Whatever reaches someone is read first: a contract, invoice, quote, proposal or pay link in it, and nothing is done. */
async function noMoney(ctx: QueryCtx | MutationCtx, e: Entry, a: unknown, done?: Set<string>) {
  const hit = await moneyIn(ctx, a, e.opens, done);
  if (hit) throw ownerOnly(MONEY_REFUSED(hit));
}
/** Review H1: a change doesn't send, but most of what it writes can be seen outside sooner or later (a client's Home, a
 *  shared board), and no list of "is it shared now?" checks can be trusted to be whole. So a money link or a paper is
 *  refused in every change but the ones marked as staying with the team. */
async function keptOut(ctx: QueryCtx | MutationCtx, e: Entry, a: unknown) {
  const hit = e.inner || e.whole || e.mode === "read" ? null : await moneyHandedIn(ctx, a);
  if (hit) throw ownerOnly(MONEY_KEPT_OUT(hit));
}

/** What Claude is told: never a secret, a page's text as Markdown, and a link as its address rather than its bare token. */
function told(e: Entry, answer: unknown): unknown {
  if (e.gives) return scrub(e.gives(answer) ?? null, e.hide);
  const more = e.adds && answer && typeof answer === "object" && !Array.isArray(answer) ? e.adds(answer as Record<string, unknown>) : null;
  const out = pagesOut(scrub(answer ?? null, e.hide), e.page);
  return more ? { ...(out as object), ...more } : out;
}

const changes = (action: string) => (e: Entry) => (e.mode === "read" ? `${action} only reads: use site_read.` : null);

/** The owner's view of anything (clipped; W-9s, tax IDs, bank details and secrets never leave). */
export const read = rawInternalQuery({
  args: runArgs,
  handler: async (ctx, x) => {
    const { act, a, as } = await prepare(ctx, x.asBusiness, x.by, x.action, x.args, (e) => (e.mode !== "read" || !e.fn.isQuery ? `${x.action} changes things: use site_change or site_do.` : null));
    return told(act, await act.fn._handler(as, a));
  },
});

/**
 * A change, made directly. If it would reach anyone, it's undone (the whole run) and Claude is told what it would have
 * sent, so it can ask Heston in the chat.
 */
export const change = rawInternalMutation({
  args: runArgs,
  handler: async (ctx, x) => {
    const { act, a, as } = await prepare(ctx, x.asBusiness, x.by, x.action, x.args, (e) => changes(x.action)(e) ?? (e.mode !== "change" || !e.fn.isMutation ? `${x.action} reaches someone or deletes something: only when the owner asked for it in this chat, with site_do.` : null));
    const why = await outsideOf(as, x.asBusiness!, act, a);
    if (why) throw new ConvexError(`${why} Do it only when the owner asked for it in this chat, with site_do and their words.`);
    await keptOut(as, act, a);
    const seen: Outbound[] = [];
    const result = await act.fn._handler(recording(as as MutationCtx, seen), a);
    // Dec 9: what this action is allowed to make directly (a plain review link) doesn't count; anything else still does.
    const sent = seen.filter((o) => !(act.quiet ?? []).includes(o.what));
    if (sent.length) throw new ConvexError({ blocked: true, outbound: summarize(sent) });
    return told(act, result);
  },
});

const clip = (s: string, n: number) => s.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const reachText = (o: Outbound[]) => o.map((x) => `${x.what}${x.to.length ? ` to ${x.to.slice(0, 6).join(", ")}${x.to.length > 6 ? ` and ${x.to.length - 6} more` : ""}` : ""}`).join("; ");
/** The line in Activity: what Claude did, on which words of Heston's, and who it reached. */
const wrote = async (ctx: MutationCtx, businessId: Id<"businesses">, act: Entry, said: string, out: Outbound[]) => audit(ctx, {
  businessId, // named here: this mutation is a plain one, so nothing stamps the row for it
  kind: act.mode === "delete" ? "deleted" : out.length || act.mode === "ask" ? "sent" : "claude", by: { name: "Claude", role: "Connector" },
  text: `${clip(act.does, 70)}${out.length ? ` (${clip(reachText(out), 70)})` : ""}. The owner said: “${clip(said, 50)}”`, where: `Claude connector${out.length ? ` › ${clip(reachText(out), 90)}` : ""}`,
});

/**
 * Something that reaches someone or deletes something, because Heston asked for it in the chat (`said`: his words). It
 * happens now. With `dry` it's tried and undone, and Claude is told what would go out and to whom.
 */
export const act = rawInternalMutation({
  args: { ...runArgs, said: v.string(), dry: v.optional(v.boolean()) },
  handler: async (ctx, x) => {
    const { act: e, a, as } = await prepare(ctx, x.asBusiness, x.by, x.action, x.args, (y) => changes(x.action)(y) ?? (y.fn.isMutation ? null : `${x.action} can't be run this way.`));
    if (!x.dry && clip(x.said, 500).length < 3) throw new ConvexError("Pass what the owner said in this chat asking for this, as owner_ok.");
    const why = await outsideOf(as, x.asBusiness!, e, a);
    const done = new Set<string>();
    if (e.mode === "ask" || why) await noMoney(as, e, a, done); else await keptOut(as, e, a);
    const more = x.dry && e.shows ? await e.shows(as as QueryCtx, a) : [];
    const seen: Outbound[] = [];
    const result = await e.fn._handler(recording(as as MutationCtx, seen, done), a);
    const out = summarize(seen);
    if (x.dry) throw new ConvexError({ tried: true, outbound: out, more, ...(why ? { why } : {}), ...(e.note ? { note: e.note } : {}) });
    if (out.length) await bump(ctx, "connectorSend", x.asBusiness!);
    await wrote(as as MutationCtx, x.asBusiness!, e, x.said, out);
    return { result: told(e, result), outbound: out };
  },
});

// ---------- a site function that is an action (lib/siteSteps.ts) ----------

/** Before one starts: the action, its arguments, the money lock, what it will send, and the line in Activity. */
export const begin = rawInternalMutation({
  args: { ...runArgs, said: v.optional(v.string()), dry: v.optional(v.boolean()), reading: v.optional(v.boolean()) },
  handler: async (ctx, x) => {
    const { act: e, a, as } = await prepare(ctx, x.asBusiness, x.by, x.action, x.args, (y) => (x.reading ? (y.mode === "read" ? null : `${x.action} changes things: use site_change or site_do.`) : changes(x.action)(y)) ?? (!y.fn.isAction ? `${x.action} can't be run this way.` : null));
    const why = await outsideOf(as, x.asBusiness!, e, a);
    const direct = (e.mode === "change" || e.mode === "read") && !why;
    if (!direct && !x.dry && clip(x.said ?? "", 500).length < 3) throw new ConvexError(`${why ?? `${x.action} reaches someone or deletes something.`} Do it only when the owner asked for it in this chat, with site_do and their words.`);
    if (!direct) await noMoney(as, e, a); else await keptOut(as, e, a);
    const more = e.shows ? await e.shows(as as QueryCtx, a) : [];
    if (x.dry) return { more, note: e.note ?? null, why };
    if (e.mode === "ask") await bump(ctx, "connectorSend", x.asBusiness!);
    if (!direct) await wrote(as as MutationCtx, x.asBusiness!, e, x.said ?? "", more.filter((l) => l.label === "Sends").map((l) => ({ what: l.value, to: [] })));
    return { more, note: e.note ?? null, why };
  },
});

const stepArgs = { fn: v.string(), args: v.any(), by: v.optional(v.id("users")) };
const NO_STEP = (name: string) => new ConvexError(`That can't be done through the connector (${name}).`);
export const stepRead = rawInternalQuery({
  args: { ...asBusinessArg, ...stepArgs },
  handler: async (ctx, x) => {
    const f = stepFn(x.fn);
    if (!f?.isQuery) throw NO_STEP(x.fn);
    return await f._handler(await asOwner(ctx, x.asBusiness, x.by), { ...x.args, asBusiness: x.asBusiness });
  },
});
export const stepWrite = rawInternalMutation({
  args: { ...asBusinessArg, ...stepArgs },
  handler: async (ctx, x) => {
    const f = stepFn(x.fn);
    if (!f?.isMutation) throw NO_STEP(x.fn);
    return await f._handler(recording(await asOwner(ctx, x.asBusiness, x.by) as MutationCtx, []), { ...x.args, asBusiness: x.asBusiness });
  },
});
/** Who the owner is, for the action's own sign-in. */
export const ownerId = rawInternalQuery({ args: { ...asBusinessArg, by: v.optional(v.id("users")) }, handler: async (ctx, x) => { await asOwner(ctx, x.asBusiness, x.by); return await ownerUserOf(ctx, x.asBusiness as Id<"businesses">, x.by); } });

/** Runs a site action as the owner, every step of it under the guard. `ctx` is the connector's own, which already carries
 *  the key's business into each call (lib/functions.ts forBusiness). */
export async function runAction(ctx: ActionCtx, action: string, args: Record<string, unknown>, by?: Id<"users">): Promise<unknown> {
  const e = ACTIONS[action];
  const userId = await ctx.runQuery(internal.siteRun.ownerId, { by });
  const identity = { subject: userId as string, issuer: "wrangler-portal-connector", tokenIdentifier: `wrangler-portal-connector|${userId}` };
  const step = (ref: unknown) => getFunctionName(ref as never);
  const inner: ActionCtx = {
    ...ctx, storage: ctx.storage, auth: { getUserIdentity: async () => identity },
    runQuery: (async (ref: unknown, a?: unknown) => await ctx.runQuery(internal.siteRun.stepRead, { fn: step(ref), args: a ?? {}, by })) as ActionCtx["runQuery"],
    runMutation: (async (ref: unknown, a?: unknown) => await ctx.runMutation(internal.siteRun.stepWrite, { fn: step(ref), args: a ?? {}, by })) as ActionCtx["runMutation"],
    runAction: (async (ref: unknown, a?: unknown) => { // only the ones that read from Dropbox or Google and reach nobody
      if (!STEP_ACTIONS.has(step(ref))) throw NO_STEP(step(ref));
      return await ctx.runAction(ref as never, (a ?? {}) as never);
    }) as ActionCtx["runAction"],
    vectorSearch: (async () => { throw NO_STEP("a search"); }) as unknown as ActionCtx["vectorSearch"],
    scheduler: { runAfter: async (ms: number, ref: unknown, a?: unknown) => { if (!STEP_ACTIONS.has(step(ref))) throw NO_STEP("a later job"); return await ctx.scheduler.runAfter(ms, ref as never, (a ?? {}) as never); }, runAt: async () => { throw NO_STEP("a later job"); }, cancel: async () => { throw NO_STEP("a later job"); } } as unknown as Scheduler,
  };
  return told(e, await e.fn._handler(inner, args));
}
