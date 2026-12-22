// Budget (B4): a bank connected through Plaid (BG-D1, Heston, Dec 22: "Plaid, free plan"). lib/plaid.ts talks to Plaid and
// says how its records read here; what comes in goes through the same step as a bank's file (budgetImport.place), so the
// same rules keep money from counting twice.
//
//   Connecting   The owner is sent to Plaid's own page (Hosted Link) and back. Plaid answers with a one-time code that WP
//                trades for the bank's access key. If the person never comes back to WP, a check every few minutes still
//                finishes it, because a bank login counts against the plan whether WP noticed it or not.
//   Reading      Every 6 hours, and on "Check now": what's new, changed or taken back since last time. Pending ones wait
//                until they post. A page of Plaid's answer can be read twice with nothing counted twice.
//   Signing in   A bank asks for it again now and then: the same page, the same connection, nothing brought in twice.
//   Leaving      Plaid is told first, so the access really ends; then the key is deleted. The lines stay, or go, as asked.
//
// Who: the owner connects, signs in again and disconnects. Somebody with the Budget switch sees that a bank is connected and
// can ask it to check. The access key is locked to its row and only opened inside these actions; no function returns it.
import { v, ConvexError } from "convex/values";
import { action, internalAction, internalMutation, internalQuery, mutation, query } from "./lib/functions";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireAll, viewerOf } from "./lib/access";
import { audit } from "./lib/audit";
import { businessInScope } from "./lib/business";
import { eachBusiness } from "./lib/eachBusiness";
import { SITE } from "./lib/site";
import { open, seal } from "./lib/secretBox";
import { MAX_CENTS, one } from "./budget";
import { haves, place, release, takeOut, typedAgain } from "./budgetImport";
import { importKeys, planImport, windowOf } from "./lib/bankFile";
import { PAIR_DAYS, rawIn, type Entry } from "./lib/budgetRead";
import { addDays, isDay } from "./lib/money";
import { PlaidError, accountOf, plaid, plaidEnv, plaidReady, rowOf, troubleOf, type BankAccount, type BankRow, type PlaidAccount, type PlaidTransaction } from "./lib/plaid";

type Bank = Doc<"moneyBanks">;
type Biz = Id<"businesses">;
const LINK_MINUTES = 30, LOOKS = [2, 5, 9, 14, 19, 24, 29, 36]; // when to look whether the person finished on Plaid's page
const SOON = [0.25, 1, 5, 20, 60, 180];                         // a new bank's older transactions take Plaid a while
const CHUNK = 200, PAGES = 40, BUSY = 10 * 60_000, MAX_BANKS = 10;
const GONE = "That bank isn't connected any more.", OWNER = "Not allowed. Only the owner can connect or disconnect a bank.";
const bind = (id: string) => `moneyBanks:${id}`, prefixOf = (id: string) => `bnk:${id}:`;
const token = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (x) => x.toString(16).padStart(2, "0")).join("");
function scoped(ctx: object): Biz {
  const b = businessInScope(ctx);
  if (!b) throw new Error("Bank work runs for one business at a time.");
  return b;
}

// ---------- what the page reads ----------

export const banks = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireAll(ctx, "budget"), owner = !me.team, all = await ctx.db.query("moneyBanks").collect(), live = all.filter((b) => b.status !== "linking");
    const names = new Map((await ctx.db.query("moneyAccounts").collect()).map((a) => [a._id as string, a]));
    return {
      ready: plaidReady(), test: plaidEnv() === "sandbox", owner, left: plaidReady() && owner ? await leftFor(ctx, live) : 0,
      banks: live.sort((a, b) => a.createdAt - b.createdAt).map((b) => ({
        _id: b._id, name: b.name, test: b.env === "sandbox", status: b.status as "ok" | "login" | "gone", busy: !!b.run && Date.now() - (b.runAt ?? 0) < BUSY, history: !!b.history,
        lastSyncedAt: b.lastSyncedAt ?? null, lastError: b.lastError ?? null, foreign: b.foreign ?? 0, by: b.createdBy, connectedAt: b.connectedAt ?? b.createdAt,
        accounts: b.accounts.map((a) => { const n = names.get(a.accountId); return { _id: a.accountId, name: n?.name ?? a.name, last4: n?.last4 ?? a.last4 ?? null, card: n?.kind === "card", cents: a.cents ?? null }; }),
      })),
    };
  },
});
/** How many more banks this business may connect. Plaid's free plan has 10 real logins for all of WP, ever, so a business has
 *  none until it's given some (allow, below). Its made-up test banks cost nothing. */
async function leftFor(ctx: QueryCtx | MutationCtx, live: Bank[]) {
  const room = MAX_BANKS - live.length;
  if (plaidEnv() === "sandbox") return Math.max(0, room);
  const b = await ctx.db.get(scoped(ctx)), has = b?.bankLogins ?? { limit: 0, used: 0 };
  return Math.max(0, Math.min(room, has.limit - has.used));
}
/** Run from the Convex dashboard: how many real bank logins a business may use, ever. */
export const allow = internalMutation({
  args: { limit: v.number() },
  handler: async (ctx, { limit }) => {
    const id = scoped(ctx), b = await ctx.db.get(id);
    if (!b || !Number.isInteger(limit) || limit < 0 || limit > 1000) throw new Error("Give a business and a whole number.");
    await ctx.db.patch(id, { bankLogins: { limit, used: b.bankLogins?.used ?? 0 } });
    return { limit, used: b.bankLogins?.used ?? 0 };
  },
});

// ---------- connecting ----------

/** The owner, in this business, or nobody. */
export const ownerHere = internalQuery({
  args: {},
  handler: async (ctx) => {
    const w = await viewerOf(ctx);
    if (w.kind !== "owner") throw new ConvexError(w.kind === "team" ? OWNER : "Not allowed.");
    if (!w.businessId) throw new ConvexError("Which business this is for isn't clear.");
    return { businessId: w.businessId as Biz, by: w.name?.trim() || w.email };
  },
});
const mine = async (ctx: QueryCtx | MutationCtx, id: string) => { const n = ctx.db.normalizeId("moneyBanks", id); return n ? await ctx.db.get(n) : null; };

/** Where to send the owner: Plaid's own page, for a new bank or (bankId) to sign in to one again. */
export const connect = action({
  args: { tz: v.string(), bankId: v.optional(v.string()) },
  handler: async (ctx, a): Promise<{ url: string }> => {
    const me: { businessId: Biz; by: string } = await ctx.runQuery(internal.budgetBank.ownerHere, {}), as = { asBusiness: me.businessId };
    if (!plaidReady()) throw new ConvexError("Connecting a bank isn't set up yet.");
    const b: { id: Id<"moneyBanks">; sealed: string | null } = await ctx.runMutation(internal.budgetBank.begin, { ...as, by: me.by, tz: a.tz.slice(0, 64), ...(a.bankId ? { bankId: a.bankId } : {}) });
    const again = !!b.sealed, key = b.sealed ? await open(b.sealed, bind(b.id)) : null;
    if (again && !key) throw new ConvexError("WP can't open this connection any more. Disconnect the bank, then connect it again.");
    let r: { link_token?: string; hosted_link_url?: string };
    try {
      r = await plaid("/link/token/create", {
        client_name: "Wrangler Portal", language: "en", country_codes: ["US"], user: { client_user_id: me.businessId }, // an id that means nothing outside WP
        hosted_link: { completion_redirect_uri: `${SITE()}/budget/setup?bank=${b.id}`, url_lifetime_seconds: LINK_MINUTES * 60 },
        ...(key ? { access_token: key, update: { account_selection_enabled: true } } : { products: ["transactions"], transactions: { days_requested: 730 }, account_filters: { depository: { account_subtypes: ["all"] }, credit: { account_subtypes: ["all"] } } }),
      });
      const u = new URL(r.hosted_link_url ?? "");
      if (!r.link_token || u.protocol !== "https:" || !/(^|\.)plaid\.com$/.test(u.hostname)) throw new PlaidError("NO_LINK", "WP");
    } catch (e) {
      if (!again) await ctx.runMutation(internal.budgetBank.giveUp, { ...as, bankId: b.id });
      throw new ConvexError(e instanceof PlaidError && e.type === "RATE_LIMIT_EXCEEDED" ? "That's a lot of tries. Wait a few minutes, then try again." : "Plaid didn't answer. Try again in a minute.");
    }
    if (again) for (const m of LOOKS) await ctx.scheduler.runAfter(m * 60_000, internal.budgetBank.pull, { asBusiness: me.businessId, bankId: b.id, ifAsked: true });
    else await ctx.runMutation(internal.budgetBank.sent, { ...as, bankId: b.id, linkToken: r.link_token! });
    return { url: r.hosted_link_url! };
  },
});
export const begin = internalMutation({
  args: { by: v.string(), tz: v.string(), bankId: v.optional(v.string()) },
  handler: async (ctx, a) => {
    scoped(ctx);
    if (a.bankId) {
      const b = await mine(ctx, a.bankId);
      if (!b || b.status === "linking" || !b.sealed) throw new ConvexError(GONE);
      if (b.status === "gone" || b.env !== plaidEnv()) throw new ConvexError("This connection has ended. Disconnect the bank, then connect it again.");
      return { id: b._id, sealed: b.sealed };
    }
    const all = await ctx.db.query("moneyBanks").collect();
    if (!(await leftFor(ctx, all.filter((b) => b.status !== "linking")))) throw new ConvexError("That's every bank login this business can use. Bring in a bank file instead.");
    if (all.filter((b) => b.status === "linking").length >= 5) throw new ConvexError("You've started this a few times. Finish on Plaid's page, or wait half an hour and try again.");
    return { id: await ctx.db.insert("moneyBanks", { env: plaidEnv(), status: "linking", name: "Your bank", accounts: [], tz: a.tz, createdBy: a.by, createdAt: Date.now() }), sealed: null };
  },
});
export const sent = internalMutation({
  args: { bankId: v.id("moneyBanks"), linkToken: v.string() },
  handler: async (ctx, a) => {
    scoped(ctx);
    if (!(await ctx.db.get(a.bankId))) return;
    await ctx.db.patch(a.bankId, { linkToken: a.linkToken, linkAt: Date.now() });
    for (const [i, m] of LOOKS.entries()) await ctx.scheduler.runAfter(m * 60_000, internal.budgetBank.settle, { bankId: a.bankId, last: i === LOOKS.length - 1 });
  },
});
export const giveUp = internalMutation({
  args: { bankId: v.id("moneyBanks") },
  handler: async (ctx, { bankId }) => { scoped(ctx); if ((await ctx.db.get(bankId))?.status === "linking") await ctx.db.delete(bankId); },
});

/** Back from Plaid's page: did it work? */
export const finish = action({
  args: { bankId: v.string() },
  handler: async (ctx, { bankId }): Promise<Settled> => {
    const me: { businessId: Biz } = await ctx.runQuery(internal.budgetBank.ownerHere, {}), as = { asBusiness: me.businessId };
    const b: { id: Id<"moneyBanks">; status: Bank["status"] } | null = await ctx.runQuery(internal.budgetBank.stateOf, { ...as, bankId });
    if (!b) return "nothing";
    if (b.status === "linking") return await ctx.runAction(internal.budgetBank.settle, { ...as, bankId: b.id });
    await ctx.runAction(internal.budgetBank.pull, { ...as, bankId: b.id });
    const now: { status: Bank["status"] } | null = await ctx.runQuery(internal.budgetBank.stateOf, { ...as, bankId });
    return now?.status === "ok" ? "ok" : "nothing";
  },
});
export const stateOf = internalQuery({
  args: { bankId: v.string() },
  handler: async (ctx, { bankId }) => { scoped(ctx); const b = await mine(ctx, bankId); return b ? { id: b._id, status: b.status } : null; },
});

/** ok: connected. nothing: the person hasn't finished on Plaid's page. twice: that bank was connected already. */
type Settled = "ok" | "nothing" | "twice";
type LinkState = { link_sessions?: Array<{ results?: { item_add_results?: Array<{ public_token?: string }> | null } | null; on_success?: { public_token?: string } | null }> };
export const settle = internalAction({
  args: { bankId: v.id("moneyBanks"), last: v.optional(v.boolean()) },
  handler: async (ctx, { bankId, last }): Promise<Settled> => {
    const linkToken: string | null = await ctx.runMutation(internal.budgetBank.claim, { bankId });
    let key: string | undefined, saved = false;
    if (!linkToken) return "nothing";
    try {
      const s = await plaid<LinkState>("/link/token/get", { link_token: linkToken });
      const code = (s.link_sessions ?? []).flatMap((x) => [...(x.results?.item_add_results ?? []).map((r) => r.public_token), x.on_success?.public_token]).find((x) => !!x);
      if (!code) {
        await ctx.runMutation(last ? internal.budgetBank.giveUp : internal.budgetBank.unclaim, { bankId });
        return "nothing";
      }
      const t = await plaid<{ access_token?: string; item_id?: string }>("/item/public_token/exchange", { public_token: code });
      if (!t.access_token || !t.item_id) throw new PlaidError("NO_KEY", "WP");
      key = t.access_token;
      const { item } = await plaid<{ item?: { institution_id?: string | null; institution_name?: string | null } }>("/item/get", { access_token: key });
      const { accounts } = await plaid<{ accounts?: PlaidAccount[] }>("/accounts/get", { access_token: key });
      const r: Settled = await ctx.runMutation(internal.budgetBank.connected, {
        bankId, itemId: t.item_id, sealed: await seal(key, bind(bankId)), name: item?.institution_name ?? "Your bank", ...(item?.institution_id ? { institution: item.institution_id } : {}), accounts: (accounts ?? []).map(accountOf).filter((x) => x !== null),
      });
      saved = r === "ok";
      return r;
    } catch (e) {
      // Without a key yet, the next look tries again. With one, the code is used up: end it at Plaid rather than lose track of it.
      if (!key && !last) { await ctx.runMutation(internal.budgetBank.unclaim, { bankId }); return "nothing"; }
      console.error("bank connect", e instanceof PlaidError ? e.code : "failed");
      await ctx.runMutation(internal.budgetBank.giveUp, { bankId });
      throw new ConvexError("The bank connected, but WP couldn't finish it. Try again.");
    } finally {
      if (key && !saved) await plaid("/item/remove", { access_token: key }).catch(() => {});
    }
  },
});
/** One look at a time: the page's and the timer's can come together, and Plaid's code works once. */
export const claim = internalMutation({
  args: { bankId: v.id("moneyBanks") },
  handler: async (ctx, { bankId }) => {
    scoped(ctx);
    const b = await ctx.db.get(bankId);
    if (b?.status !== "linking" || !b.linkToken || (b.claimedAt && Date.now() - b.claimedAt < 5 * 60_000)) return null;
    await ctx.db.patch(bankId, { claimedAt: Date.now() });
    return b.linkToken;
  },
});
export const unclaim = internalMutation({
  args: { bankId: v.id("moneyBanks") },
  handler: async (ctx, { bankId }) => { scoped(ctx); if ((await ctx.db.get(bankId))?.status === "linking") await ctx.db.patch(bankId, { claimedAt: undefined }); },
});

const accountV = v.object({ id: v.string(), name: v.string(), kind: v.union(v.literal("checking"), v.literal("savings"), v.literal("card"), v.literal("other")), last4: v.optional(v.string()), cents: v.optional(v.number()) });
export const connected = internalMutation({
  args: { bankId: v.id("moneyBanks"), itemId: v.string(), sealed: v.string(), name: v.string(), institution: v.optional(v.string()), accounts: v.array(accountV) },
  handler: async (ctx, a): Promise<"ok" | "twice"> => {
    const biz = scoped(ctx), b = await ctx.db.get(a.bankId);
    if (b?.status !== "linking") throw new Error("That connection was given up on.");
    // A login is used up at Plaid whatever happens next.
    if (b.env === "production") { const x = await ctx.db.get(biz); await ctx.db.patch(biz, { bankLogins: { limit: x?.bankLogins?.limit ?? 0, used: (x?.bankLogins?.used ?? 0) + 1 } }); }
    const same = (o: Bank) => o._id !== b._id && o.status !== "linking" && o.env === b.env && !!a.institution && o.institution === a.institution && o.accounts.some((x) => a.accounts.some((y) => x.last4 === y.last4 && x.name === y.name));
    if ((await ctx.db.query("moneyBanks").collect()).some(same)) { await ctx.db.delete(b._id); return "twice"; }
    const name = one(a.name, 60) || "Your bank";
    await ctx.db.patch(b._id, { status: "ok", name, institution: a.institution, itemId: a.itemId, sealed: a.sealed, linkToken: undefined, linkAt: undefined, claimedAt: undefined, connectedAt: Date.now() });
    await keepAccounts(ctx, (await ctx.db.get(b._id))!, a.accounts);
    await audit(ctx, { kind: "settings", text: `connected ${name} to Budget${b.env === "sandbox" ? " (a test bank)" : ""}`, where: "Budget › Set up", link: "/budget/setup" });
    await ctx.scheduler.runAfter(0, internal.budgetBank.pull, { bankId: b._id });
    return "ok";
  },
});
/** The bank's accounts, each on one of WP's: the one with the same last four digits that no other bank is on, or a new one. */
async function keepAccounts(ctx: MutationCtx, b: Bank, list: BankAccount[]): Promise<Bank["accounts"]> {
  const out = [...b.accounts], held = new Set((await ctx.db.query("moneyBanks").collect()).flatMap((x) => (x._id === b._id ? [] : x.accounts.map((y) => y.accountId as string))));
  for (const a of list.slice(0, 50)) {
    const i = out.findIndex((x) => x.id === a.id);
    if (i >= 0) { out[i] = { ...out[i], ...(a.cents !== undefined ? { cents: a.cents } : {}) }; continue; }
    const all = await ctx.db.query("moneyAccounts").collect();
    const fit = all.filter((x) => !!a.last4 && x.last4 === a.last4 && !x.closed && !held.has(x._id) && !out.some((o) => o.accountId === x._id) && (x.kind === a.kind || x.kind === "other" || a.kind === "other"));
    const named = one(a.name, 60) || "Account", taken = all.some((x) => !x.closed && x.name.toLowerCase() === named.toLowerCase());
    const accountId = fit.length === 1 ? fit[0]._id : await ctx.db.insert("moneyAccounts", { name: taken ? one(`${b.name} ${named}`, 60) : named, kind: a.kind, ...(a.last4 ? { last4: a.last4 } : {}), createdAt: Date.now() });
    const day = new Date().toISOString().slice(0, 10);
    const importId = await ctx.db.insert("moneyImports", { accountId, fileName: `${b.name} (connected)`, from: day, to: day, added: 0, filled: 0, skipped: 0, bankId: b._id, createdBy: b.createdBy, createdAt: Date.now() });
    out.push({ id: a.id, name: named, ...(a.last4 ? { last4: a.last4 } : {}), accountId, importId, ...(a.cents !== undefined ? { cents: a.cents } : {}) });
  }
  await ctx.db.patch(b._id, { accounts: out });
  return out;
}

// ---------- reading ----------

export const pullAll = internalAction({
  args: {},
  handler: async (ctx): Promise<number> => {
    if (!plaidReady()) return 0;
    return (await eachBusiness(ctx, "budgetBank.pullAll", ctx.asBusiness, async (asBusiness): Promise<number> => await ctx.runMutation(internal.budgetBank.queue, { asBusiness }))).reduce((t, n) => t + n, 0);
  },
});
export const queue = internalMutation({
  args: {},
  handler: async (ctx) => {
    scoped(ctx);
    const all = await ctx.db.query("moneyBanks").collect();
    for (const b of all) if (b.status === "linking" && Date.now() - b.createdAt > 2 * 3600_000) await ctx.db.delete(b._id); // never finished
    const due = all.filter((b) => b.status === "ok" || b.status === "login"); // one signed in to again somewhere else mends itself
    for (const b of due) await ctx.scheduler.runAfter(0, internal.budgetBank.pull, { bankId: b._id });
    return due.length;
  },
});
/** "Check now". */
export const check = mutation({
  args: { id: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "budget");
    const b = await mine(ctx, a.id);
    if (!b || b.status === "linking") throw new ConvexError(GONE);
    if (b.status === "gone") throw new ConvexError("This connection has ended. Disconnect the bank, then connect it again.");
    if (b.lastSyncedAt && Date.now() - b.lastSyncedAt < 60_000) throw new ConvexError("WP checked a moment ago.");
    await ctx.scheduler.runAfter(0, internal.budgetBank.pull, { bankId: b._id });
    return null;
  },
});

type Sync = { accounts?: PlaidAccount[]; added?: PlaidTransaction[]; modified?: PlaidTransaction[]; removed?: Array<{ transaction_id?: string }>; next_cursor?: string; has_more?: boolean; transactions_update_status?: string };
/** Reads what's new at one bank. tries: how many looks a new bank has had for its older transactions. */
export const pull = internalAction({
  args: { bankId: v.id("moneyBanks"), tries: v.optional(v.number()), ifAsked: v.optional(v.boolean()) },
  handler: async (ctx, { bankId, tries, ifAsked }): Promise<"ok" | "busy" | "failed"> => {
    const b: { run: string; sealed: string; cursor: string | null } | null = await ctx.runMutation(internal.budgetBank.start, { bankId, ...(ifAsked ? { ifAsked } : {}) });
    if (!b) return "busy";
    const end = (x: { status?: "login" | "gone"; error?: string; cursor?: string; history?: boolean; foreign?: number }) => ctx.runMutation(internal.budgetBank.end, { bankId, run: b.run, ...x });
    try {
      const key = await open(b.sealed, bind(bankId));
      if (!key) { await end({ status: "gone", error: "WP can't open this connection any more." }); return "failed"; }
      for (let round = 0; ; round++) try {
        let cursor = b.cursor ?? "", more = true, state = "", foreign = 0;
        for (let p = 0; more && p < PAGES; p++) {
          const r = await plaid<Sync>("/transactions/sync", { access_token: key, count: 500, options: { include_original_description: true }, ...(cursor ? { cursor } : {}) });
          const read = (l: PlaidTransaction[] | undefined): BankRow[] => (l ?? []).flatMap((t) => { const x = rowOf(t, (id) => prefixOf(bankId) + id); if (x === "foreign") foreign++; return x && x !== "foreign" ? [x] : []; });
          const accounts = (r.accounts ?? []).map(accountOf).filter((x) => x !== null), removed = (r.removed ?? []).flatMap((x) => (x.transaction_id ? [prefixOf(bankId) + x.transaction_id] : []));
          // What was taken back goes first: a transaction the bank sends again under a new name then finds its old line.
          const steps: Array<{ accounts: BankAccount[]; removed: string[]; rows: BankRow[] }> = [{ accounts, removed: removed.splice(0, CHUNK), rows: [] }];
          while (removed.length) steps.push({ accounts: [], removed: removed.splice(0, CHUNK), rows: [] });
          // In day order, so each step looks at a short stretch of days.
          const rows = [...read(r.modified), ...read(r.added)].sort((x, y) => (x.day < y.day ? -1 : x.day > y.day ? 1 : 0));
          while (rows.length) steps.push({ accounts: [], removed: [], rows: rows.splice(0, CHUNK) });
          for (const s of steps) {
            const ok: boolean = await ctx.runMutation(internal.budgetBank.apply, { bankId, run: b.run, ...s });
            if (!ok) return "failed"; // disconnected meanwhile
          }
          cursor = r.next_cursor ?? ""; more = !!r.has_more; state = r.transactions_update_status ?? "";
        }
        const history = state === "HISTORICAL_UPDATE_COMPLETE", n = tries ?? 0;
        await end({ ...(cursor ? { cursor } : {}), ...(foreign ? { foreign } : {}), ...(history ? { history } : {}) });
        if (more) await ctx.scheduler.runAfter(0, internal.budgetBank.pull, { bankId, ...(tries !== undefined ? { tries } : {}) });
        else if (!history && n < SOON.length && (tries !== undefined || !b.cursor)) await ctx.scheduler.runAfter(SOON[n] * 60_000, internal.budgetBank.pull, { bankId, tries: n + 1 });
        return "ok";
      } catch (e) {
        // The bank changed something while its pages were read: Plaid says start again from where this began.
        if (e instanceof PlaidError && e.code === "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION" && round < 3) continue;
        throw e;
      }
    } catch (e) {
      const t = troubleOf(e);
      console.error("bank read", e instanceof PlaidError ? e.code : String((e as Error)?.message ?? e).slice(0, 120));
      await end(t === "later" ? { error: "The bank didn't answer. WP tries again in a few hours." } : { status: t });
      return "failed";
    }
  },
});
export const start = internalMutation({
  args: { bankId: v.id("moneyBanks"), ifAsked: v.optional(v.boolean()) },
  handler: async (ctx, { bankId, ifAsked }) => {
    scoped(ctx);
    const b = await ctx.db.get(bankId), now = Date.now();
    if (!b || !b.sealed || b.status === "linking" || b.status === "gone" || (ifAsked && b.status !== "login")) return null; // ifAsked: only while it still waits to be signed in to
    if (b.run && now - (b.runAt ?? 0) < BUSY) return null;
    if (b.env !== plaidEnv()) { await ctx.db.patch(b._id, { status: "gone" }); return null; } // a test bank, once WP is on real ones
    const run = token();
    await ctx.db.patch(b._id, { run, runAt: now });
    return { run, sealed: b.sealed, cursor: b.cursor ?? null };
  },
});
export const end = internalMutation({
  args: { bankId: v.id("moneyBanks"), run: v.string(), status: v.optional(v.union(v.literal("login"), v.literal("gone"))), error: v.optional(v.string()), cursor: v.optional(v.string()), history: v.optional(v.boolean()), foreign: v.optional(v.number()) },
  handler: async (ctx, a) => {
    scoped(ctx);
    const b = await ctx.db.get(a.bankId);
    if (!b || b.run !== a.run) return;
    const ok = !a.status && !a.error;
    await ctx.db.patch(b._id, { run: undefined, runAt: undefined, lastError: a.error, ...(ok ? { status: "ok", lastSyncedAt: Date.now() } : a.status ? { status: a.status } : {}), ...(a.cursor ? { cursor: a.cursor } : {}), ...(a.history ? { history: true } : {}), ...(a.foreign ? { foreign: (b.foreign ?? 0) + a.foreign } : {}) });
  },
});

const byKey = async (ctx: MutationCtx, biz: Biz, key: string) => await ctx.db.query("moneyEntries").withIndex("by_business_bank", (q) => q.eq("businessId", biz).eq("bankKey", key)).first();
const bankRowV = v.object({ id: v.string(), account: v.string(), key: v.string(), day: v.string(), cents: v.number(), text: v.string(), payee: v.optional(v.string()) });
/** One step of what the bank sent: what it took back, then what it changed, then what's new. Doing it twice changes nothing. */
export const apply = internalMutation({
  args: { bankId: v.id("moneyBanks"), run: v.string(), accounts: v.array(accountV), removed: v.array(v.string()), rows: v.array(bankRowV) },
  handler: async (ctx, a): Promise<boolean> => {
    const biz = scoped(ctx), b = await ctx.db.get(a.bankId);
    if (!b || b.run !== a.run) return false;
    await ctx.db.patch(b._id, { runAt: Date.now() }); // still going
    const accounts = a.accounts.length ? await keepAccounts(ctx, b, a.accounts) : b.accounts;
    for (const k of a.removed) { const e = await byKey(ctx, biz, k); if (e) await takeBack(ctx, e); }
    const fresh = new Map<string, typeof a.rows>(), soon = addDays(new Date().toISOString().slice(0, 10), 2);
    for (const r of a.rows) {
      if (!r.key.startsWith(prefixOf(b._id)) || !isDay(r.day) || r.day > soon || !Number.isInteger(r.cents) || !r.cents || Math.abs(r.cents) > MAX_CENTS) continue;
      const row = { ...r, text: one(r.text, 200) || "No description" }, e = await byKey(ctx, biz, r.key);
      if (e) await change(ctx, e, row); else fresh.set(r.account, [...(fresh.get(r.account) ?? []), row]);
    }
    for (const [plaidId, rows] of fresh) {
      const at = accounts.find((x) => x.id === plaidId), account = at ? await ctx.db.get(at.accountId) : null;
      if (!at || !account) continue; // an investment or a loan
      // This connection's own lines are known by name alone: two coffees for the same price on one day are two coffees.
      const keys = importKeys(rows), w = windowOf(rows), near = await rawIn(ctx, addDays(w.from, -PAIR_DAYS), addDays(w.to, PAIR_DAYS));
      const plan = planImport(rows, haves(near.filter((e) => e.day >= w.from && e.day <= w.to && !e.bankKey?.startsWith(prefixOf(b._id))), account._id));
      await place(ctx, { account, rows, keys, plan, near, importId: at.importId, source: "bank", by: b.createdBy, tz: b.tz });
      for (const h of plan.had) { // here already, from a file or an earlier connection: known by this name too from now on
        const e = await ctx.db.get(h.id as Id<"moneyEntries">);
        if (e) await ctx.db.patch(e._id, { bankKey: keys[h.row], ...(e.bankGone ? { gone: undefined, bankGone: undefined } : {}) });
      }
      const m = await ctx.db.get(at.importId), days = rows.map((r) => r.day).sort();
      if (m) await ctx.db.patch(m._id, { from: !m.added && !m.filled ? days[0] : days[0] < m.from ? days[0] : m.from, to: days[days.length - 1] > m.to ? days[days.length - 1] : m.to, added: m.added + plan.add.length, filled: m.filled + plan.fill.length, skipped: m.skipped + plan.dup.length });
    }
    return true;
  },
});
/** The bank says it was another amount, day or name. What was answered about the old amount no longer holds. */
async function change(ctx: MutationCtx, e: Entry, r: { day: string; cents: number; text: string }) {
  const p: Partial<Entry> = {};
  if (e.bankText !== r.text) p.bankText = r.text;
  if ((e.bankDay ?? e.day) !== r.day) Object.assign(p, e.source === "hand" ? { bankDay: r.day } : { day: r.day, bankDay: undefined });
  if (e.cents !== r.cents) Object.assign(p, { cents: r.cents, pair: undefined, twin: undefined, apart: undefined });
  if (Object.keys(p).length) await ctx.db.patch(e._id, { ...p, updatedAt: Date.now() });
}
/** The bank took a transaction back. One typed in is typed again; one a file brought in stays, because the bank's own file says
 *  so; one that came only from here goes out of sight, with what was written on it, in case the bank sends it again. */
async function takeBack(ctx: MutationCtx, e: Entry) {
  if (e.gone || (e.source !== "hand" && !e.importKey?.startsWith("bnk:"))) { await ctx.db.patch(e._id, { bankKey: undefined }); return; }
  await release(ctx, e);
  if (e.source === "hand") await ctx.db.patch(e._id, typedAgain(e));
  else if (e.absorbed?.length) await ctx.db.delete(e._id); // the line it stood for is back on its own
  else await ctx.db.patch(e._id, { gone: true, bankGone: true, bankKey: undefined, pair: undefined, twin: undefined, updatedAt: Date.now() });
}

// ---------- disconnecting ----------

/** Ends the access at Plaid, then deletes the key. lines: keep what came in, or take it out (typed lines stay, as typed). */
export const disconnect = action({
  args: { id: v.string(), lines: v.union(v.literal("keep"), v.literal("delete")) },
  handler: async (ctx, a): Promise<null> => {
    const me: { businessId: Biz } = await ctx.runQuery(internal.budgetBank.ownerHere, {}), as = { asBusiness: me.businessId };
    const b: { id: Id<"moneyBanks">; sealed: string | null; env: string } | null = await ctx.runQuery(internal.budgetBank.keyOf, { ...as, bankId: a.id });
    if (!b) throw new ConvexError(GONE);
    const key = b.sealed && b.env === plaidEnv() ? await open(b.sealed, bind(b.id)) : null;
    if (key) try { await plaid("/item/remove", { access_token: key }); }
    catch (e) { if (troubleOf(e) !== "gone") throw new ConvexError("Plaid didn't answer, so the bank is still connected. Try again in a minute."); }
    await ctx.runMutation(internal.budgetBank.drop, { ...as, bankId: b.id, lines: a.lines });
    return null;
  },
});
export const keyOf = internalQuery({
  args: { bankId: v.string() },
  handler: async (ctx, { bankId }) => { scoped(ctx); const b = await mine(ctx, bankId); return b && b.status !== "linking" ? { id: b._id, sealed: b.sealed ?? null, env: b.env } : null; },
});
export const drop = internalMutation({
  args: { bankId: v.id("moneyBanks"), lines: v.union(v.literal("keep"), v.literal("delete")) },
  handler: async (ctx, a) => {
    scoped(ctx);
    const b = await ctx.db.get(a.bankId);
    if (!b) return;
    await ctx.db.delete(b._id);
    for (const x of b.accounts) {
      const m = await ctx.db.get(x.importId);
      if (!m) continue;
      if (!m.added && !m.filled) await ctx.db.delete(m._id);
      else await ctx.db.patch(m._id, { bankId: undefined, fileName: `${b.name} (was connected)` }); // from now on it's undone like a file
    }
    if (a.lines === "delete") await ctx.scheduler.runAfter(0, internal.budgetBank.clear, { imports: b.accounts.map((x) => x.importId) });
    await audit(ctx, { kind: "deleted", text: `disconnected ${b.name} from Budget and ${a.lines === "delete" ? "took its transactions out" : "kept its transactions"}`, where: "Budget › Set up", link: "/budget/setup" });
  },
});
export const clear = internalMutation({
  args: { imports: v.array(v.id("moneyImports")) },
  handler: async (ctx, { imports }) => {
    scoped(ctx);
    const [id, ...rest] = imports;
    if (!id) return;
    const m = await ctx.db.get(id), more = m ? (await takeOut(ctx, id)).more : false;
    if (m && !more) await ctx.db.delete(id);
    if (more || rest.length) await ctx.scheduler.runAfter(0, internal.budgetBank.clear, { imports: more ? imports : rest });
  },
});
/** For a business being deleted: ends every bank's access at Plaid, from what's still known of it. Call before its records go. */
export async function endBanks(ctx: MutationCtx) {
  for (const b of await ctx.db.query("moneyBanks").collect()) if (b.sealed) await ctx.scheduler.runAfter(0, internal.budgetBank.forget, { bankId: b._id as string, sealed: b.sealed, env: b.env });
}
export const forget = internalAction({
  args: { bankId: v.string(), sealed: v.string(), env: v.string(), tries: v.optional(v.number()) },
  handler: async (ctx, a): Promise<void> => {
    const key = a.env === plaidEnv() ? await open(a.sealed, bind(a.bankId)) : null, n = a.tries ?? 0;
    if (key) try { await plaid("/item/remove", { access_token: key }); }
    catch (e) { if (troubleOf(e) !== "gone" && n < 6) await ctx.scheduler.runAfter(4 ** n * 60_000, internal.budgetBank.forget, { ...a, tries: n + 1 }); }
  },
});
