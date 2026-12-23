// Budget (B4): a bank connected through Plaid (BG-D1, Heston, Dec 22: "Plaid, free plan"). lib/plaid.ts talks to Plaid and
// says how its records read here; what comes in goes through the same step as a bank's file (budgetImport.place), so the
// same rules keep money from counting twice.
//
//   Connecting   The owner is sent to Plaid's own page (Hosted Link) and back. Plaid answers with a one-time code that WP
//                trades for the bank's access key. If the person never comes back to WP, a check every few minutes still
//                finishes it, because a bank login counts against the plan whether WP noticed it or not. When a bank's account
//                could be one WP has already (from a bank file, say), the owner says which before anything is read.
//   Reading      Every 6 hours, and on "Check now": what's new, changed or taken back since last time. Pending ones wait
//                until they post. A page of Plaid's answer can be read twice with nothing counted twice.
//   Signing in   A bank asks for it again now and then: the same page, the same connection, nothing brought in twice.
//   Leaving      Plaid is told first, so the access really ends; then the key is deleted. The lines stay, or go, as asked.
//
// First (Dec 22): before Plaid opens, for a new bank or to sign in to one again, the owner has just passed a second step on
// this sign-in (lib/secondStep.ts) and agreed to what WP gets and keeps (lib/bankAgree.ts), which is kept with the date.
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
import { BANK_AGREE } from "./lib/bankAgree";
import { requireSecondStep, stepLogin } from "./lib/secondStep";
import { businessInScope } from "./lib/business";
import { eachBusiness } from "./lib/eachBusiness";
import { pauseOf } from "./lib/paused";
import { SITE } from "./lib/site";
import { open, seal } from "./lib/secretBox";
import { MAX_CENTS, one } from "./budget";
import { haves, place, release, takeOut, typedAgain } from "./budgetImport";
import { WRITES, importKeys, planImport, rivalsOf, windowOf } from "./lib/bankFile";
import { PAIR_DAYS, rawIn, type Entry } from "./lib/budgetRead";
import { addDays, isDay } from "./lib/money";
import { PlaidError, accountOf, bankLock, plaid, plaidEnv, plaidReady, rowOf, troubleOf, type BankAccount, type BankRow, type PlaidAccount, type PlaidTransaction } from "./lib/plaid";

type Bank = Doc<"moneyBanks">;
type Biz = Id<"businesses">;
const LINK_MINUTES = 30, LOOKS = [2, 5, 9, 14, 19, 24, 29, 36, 45, 60]; // when to look whether the person finished on Plaid's page
const SOON = [0.25, 1, 5, 20, 60, 180];                         // a new bank's older transactions take Plaid a while
const CHUNK = WRITES, PAGES = 40, BUSY = 10 * 60_000, MAX_BANKS = 10;
const GONE = "That bank isn't connected any more.", OWNER = "Not allowed. Only the owner can connect or disconnect a bank.";
const OFF = "WP's bank connections are switched off right now. Try again later.", SHUT = "WP can't open this connection's key right now, so nothing was changed. Try again later.";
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
    const free = openAccounts([...names.values()], all);
    return {
      ready: plaidReady(), test: plaidEnv() === "sandbox", owner, agreed: owner && !!saidYes(await ctx.db.query("moneySettings").first(), me.userId), left: plaidReady() && owner ? await leftFor(ctx, live) : 0, // links still open aren't counted here: begin says so
      banks: live.sort((a, b) => a.createdAt - b.createdAt).map((b) => ({
        _id: b._id, name: b.name, test: b.env === "sandbox", status: b.status as "ok" | "login" | "gone", busy: !!b.run && Date.now() - (b.runAt ?? 0) < BUSY, history: !!b.history,
        lastSyncedAt: b.lastSyncedAt ?? null, lastError: b.lastError ?? null, foreign: b.foreign ?? 0, waiting: owner ? (b.waiting ?? []).map((a) => ({ id: a.id, name: a.name, last4: a.last4 ?? null, fits: [...free].sort((x, y) => +couldBe(y, a) - +couldBe(x, a)) })) : [], ask: !!b.waiting?.length, by: b.createdBy, connectedAt: b.connectedAt ?? b.createdAt,
        accounts: b.accounts.map((a) => { const n = names.get(a.accountId); return { _id: a.accountId, name: n?.name ?? a.name, last4: n?.last4 ?? a.last4 ?? null, card: n?.kind === "card", cents: a.cents ?? null }; }),
      })),
    };
  },
});
/** The accounts a bank's could be: open ones that no working bank is on. */
const openAccounts = (accounts: Doc<"moneyAccounts">[], all: Bank[]) => { const held = new Set(all.filter((b) => b.status !== "gone").flatMap((b) => b.accounts.map((y) => y.accountId as string))); return accounts.filter((a) => !a.closed && a.kind !== "cash" && !held.has(a._id)).map((a) => ({ _id: a._id, name: a.name, kind: a.kind, last4: a.last4 ?? null })); };
/** Whether one looks like the other: not a different kind, and not different last four digits. A file's can differ on both and
 *  still be the same account, so this only says which to put first. */
const couldBe = (a: { kind: string; last4?: string | null }, b: { kind: string; last4?: string | null }) => (a.kind === b.kind || a.kind === "other" || b.kind === "other") && (!a.last4 || !b.last4 || a.last4 === b.last4);
/** How many more banks this business may connect. Plaid's free plan has 10 real logins for all of WP, ever, so a business has
 *  none until it's given some (allow, below). Its made-up test banks cost nothing. */
async function leftFor(ctx: QueryCtx | MutationCtx, live: Bank[]) {
  const room = MAX_BANKS - live.length;
  if (plaidEnv() === "sandbox") return Math.max(0, room);
  const b = await ctx.db.get("businesses", scoped(ctx)), has = b?.bankLogins ?? { limit: 0, used: 0 };
  return Math.max(0, Math.min(room, has.limit - has.used));
}
/** Run from the Convex dashboard: how many real bank logins a business may use, ever. */
export const allow = internalMutation({
  args: { limit: v.number() },
  handler: async (ctx, { limit }) => {
    const id = scoped(ctx), b = await ctx.db.get("businesses", id);
    if (!b || !Number.isInteger(limit) || limit < 0 || limit > 1000) throw new Error("Give a business and a whole number.");
    await ctx.db.patch("businesses", id, { bankLogins: { limit, used: b.bankLogins?.used ?? 0 } });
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
const mine = async (ctx: QueryCtx | MutationCtx, id: string) => { const n = ctx.db.normalizeId("moneyBanks", id); return n ? await ctx.db.get("moneyBanks", n) : null; };

/** Where to send the owner: Plaid's own page, for a new bank or (bankId) to sign in to one again. */
export const connect = action({
  args: { tz: v.string(), bankId: v.optional(v.string()), agree: v.optional(v.string()) }, // agree: the version of the wording they ticked
  handler: async (ctx, a): Promise<{ url: string }> => {
    const me: { businessId: Biz; by: string } = await ctx.runQuery(internal.budgetBank.ownerHere, {}), as = { asBusiness: me.businessId };
    if (!plaidReady()) throw new ConvexError("Connecting a bank isn't set up yet.");
    const b: { id: Id<"moneyBanks">; sealed: string | null } = await ctx.runMutation(internal.budgetBank.begin, { ...as, by: me.by, tz: a.tz.slice(0, 64), ...(a.bankId ? { bankId: a.bankId } : {}), ...(a.agree ? { agree: a.agree } : {}) });
    const again = !!b.sealed, key = b.sealed ? await open(b.sealed, bind(b.id), "bank", bankLock()) : null;
    if (again && !key) throw new ConvexError(SHUT);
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
  args: { by: v.string(), tz: v.string(), bankId: v.optional(v.string()), agree: v.optional(v.string()) },
  handler: async (ctx, a) => {
    scoped(ctx);
    await requireSecondStep(ctx);
    if (a.bankId) {
      const b = await mine(ctx, a.bankId);
      if (!b || b.status === "linking" || !b.sealed) throw new ConvexError(GONE);
      if (b.status === "gone" || b.env !== plaidEnv()) throw new ConvexError("This connection has ended. Disconnect the bank, then connect it again.");
      await agreed(ctx, a, false);
      return { id: b._id, sealed: b.sealed };
    }
    const all = await ctx.db.query("moneyBanks").collect();
    const left = await leftFor(ctx, all.filter((b) => b.status !== "linking")), open = all.filter((b) => b.status === "linking" && !b.sealed).length; // still on Plaid's page: each could use a login up
    if (!left) throw new ConvexError("That's every bank login this business can use. Bring in a bank file instead.");
    if (open >= Math.min(5, left)) throw new ConvexError("You've started connecting a bank already. Finish on Plaid's page, or wait an hour and try again.");
    await agreed(ctx, a, true);
    return { id: await ctx.db.insert("moneyBanks", { env: plaidEnv(), status: "linking", name: "Your bank", accounts: [], tz: a.tz, createdBy: a.by, createdAt: Date.now() }), sealed: null };
  },
});
/** This person's own yes to the wording as it is now. */
const saidYes = (s: Doc<"moneySettings"> | null, userId: Id<"users">) => (s?.bankAgreed ?? []).filter((x) => x.userId === userId && x.version === BANK_AGREE.version).at(-1);
/** Keeps their yes. A new bank asks every time; signing in to one again only when this owner hasn't agreed to this wording. */
async function agreed(ctx: MutationCtx, a: { by: string; agree?: string }, always: boolean) {
  const s = await ctx.db.query("moneySettings").first(), me = await stepLogin(ctx), last = saidYes(s, me.userId);
  if (a.agree !== BANK_AGREE.version) {
    if (!always && last) return;
    throw new ConvexError(a.agree ? "The wording has changed. Reload this page, then read it again." : "Tick that you agree first.");
  }
  if (last && Date.now() - last.at < 3600_000) return; // another try at the same thing
  const bankAgreed = [...(s?.bankAgreed ?? []), { at: Date.now(), by: a.by, email: me.email, userId: me.userId, version: a.agree }];
  if (s) await ctx.db.patch("moneySettings", s._id, { bankAgreed }); else await ctx.db.insert("moneySettings", { bankAgreed });
  await audit(ctx, { kind: "settings", text: `agreed that WP gets and keeps their bank's data through Plaid (wording of ${BANK_AGREE.version})`, where: "Budget › Set up", link: "/budget/setup" });
}
export const sent = internalMutation({
  args: { bankId: v.id("moneyBanks"), linkToken: v.string() },
  handler: async (ctx, a) => {
    scoped(ctx);
    if (!(await ctx.db.get("moneyBanks", a.bankId))) return;
    await ctx.db.patch("moneyBanks", a.bankId, { linkToken: a.linkToken, linkAt: Date.now() });
    for (const [i, m] of LOOKS.entries()) await ctx.scheduler.runAfter(m * 60_000, internal.budgetBank.settle, { bankId: a.bankId, last: i === LOOKS.length - 1 });
  },
});
export const giveUp = internalMutation({
  args: { bankId: v.id("moneyBanks") },
  handler: async (ctx, { bankId }) => { scoped(ctx); const b = await ctx.db.get("moneyBanks", bankId); if (b?.status === "linking") { await endAtPlaid(ctx, b); await ctx.db.delete("moneyBanks", bankId); } },
});

/** Back from Plaid's page: did it work? */
export const finish = action({
  args: { bankId: v.string() },
  handler: async (ctx, { bankId }): Promise<Settled> => {
    const me: { businessId: Biz } = await ctx.runQuery(internal.budgetBank.ownerHere, {}), as = { asBusiness: me.businessId };
    type State = { id: Id<"moneyBanks">; status: Bank["status"]; ask: boolean; working: boolean } | null;
    const b: State = await ctx.runQuery(internal.budgetBank.stateOf, { ...as, bankId });
    if (!b) return "nothing";
    if (b.status === "linking") {
      const r: Settled = await ctx.runAction(internal.budgetBank.settle, { ...as, bankId: b.id });
      if (r !== "nothing") return r;
    } else await ctx.runAction(internal.budgetBank.pull, { ...as, bankId: b.id });
    const now: State = await ctx.runQuery(internal.budgetBank.stateOf, { ...as, bankId });
    return now?.status === "linking" ? (now.working ? "soon" : "nothing") : now?.ask && now.status !== "gone" ? "ask" : now?.status === "ok" ? "ok" : "nothing";
  },
});
export const stateOf = internalQuery({
  args: { bankId: v.string() },
  handler: async (ctx, { bankId }) => { scoped(ctx); const b = await mine(ctx, bankId); return b ? { id: b._id, status: b.status, ask: !!b.waiting?.length, working: !!b.sealed || !!b.claimedAt } : null; }, // working: the timer's look is at it right now
});

/** ok: connected. ask: connected, and the owner has to say which account is which. soon: connected at Plaid, and WP is still
 *  finishing. nothing: the person hasn't finished on Plaid's page. twice: that bank was connected already. */
type Settled = "ok" | "ask" | "soon" | "nothing" | "twice";
type LinkState = { link_sessions?: Array<{ results?: { item_add_results?: Array<{ public_token?: string }> | null } | null; on_success?: { public_token?: string } | null }> };
export const settle = internalAction({
  args: { bankId: v.id("moneyBanks"), last: v.optional(v.boolean()) },
  handler: async (ctx, { bankId, last }): Promise<Settled> => {
    const c: { linkToken: string; sealed: string | null } | null = await ctx.runMutation(internal.budgetBank.claim, { bankId });
    if (!c) return "nothing";
    let key = c.sealed ? await open(c.sealed, bind(bankId), "bank", bankLock()) : null;
    try {
      if (!key) {
        const s = await plaid<LinkState>("/link/token/get", { link_token: c.linkToken });
        const code = (s.link_sessions ?? []).flatMap((x) => [...(x.results?.item_add_results ?? []).map((r) => r.public_token), x.on_success?.public_token]).find((x) => !!x);
        if (!code) throw new PlaidError("NOT_YET", "WP");
        const t = await plaid<{ access_token?: string }>("/item/public_token/exchange", { public_token: code });
        if (!t.access_token) throw new PlaidError("NO_KEY", "WP");
        key = t.access_token;
        // Kept at once: the code works one time, and a key nobody has is access nobody can end.
        if (!(await ctx.runMutation(internal.budgetBank.traded, { bankId, sealed: await seal(key, bind(bankId), "bank", bankLock()) }))) throw new PlaidError("GIVEN_UP", "WP");
      }
      const { item } = await plaid<{ item?: { item_id?: string; institution_id?: string | null; institution_name?: string | null } }>("/item/get", { access_token: key });
      const { accounts } = await plaid<{ accounts?: PlaidAccount[] }>("/accounts/get", { access_token: key });
      const r: Settled = await ctx.runMutation(internal.budgetBank.connected, {
        bankId, itemId: item?.item_id ?? "", name: item?.institution_name ?? "Your bank", ...(item?.institution_id ? { institution: item.institution_id } : {}), accounts: (accounts ?? []).map(accountOf).filter((x) => x !== null),
      });
      return r;
    } catch (e) {
      const code = e instanceof PlaidError ? e.code : "failed";
      if (code !== "NOT_YET") console.error("bank connect", code);
      await ctx.runMutation(last ? internal.budgetBank.giveUp : internal.budgetBank.unclaim, { bankId }); // another look comes, or this was the last
      return key && !last ? "soon" : "nothing";
    }
  },
});
/** One look at a time: the page's and the timer's can come together, and Plaid's code works once. */
export const claim = internalMutation({
  args: { bankId: v.id("moneyBanks") },
  handler: async (ctx, { bankId }) => {
    scoped(ctx);
    const b = await ctx.db.get("moneyBanks", bankId);
    if (!plaidReady() || b?.status !== "linking" || !b.linkToken || b.env !== plaidEnv() || (b.claimedAt && Date.now() - b.claimedAt < 5 * 60_000)) return null;
    await ctx.db.patch("moneyBanks", bankId, { claimedAt: Date.now() });
    return { linkToken: b.linkToken, sealed: b.sealed ?? null };
  },
});
/** Plaid's code was traded for the bank's key. A login is used up at Plaid from here on, whatever happens next. */
export const traded = internalMutation({
  args: { bankId: v.id("moneyBanks"), sealed: v.string() },
  handler: async (ctx, { bankId, sealed }) => {
    const biz = scoped(ctx), b = await ctx.db.get("moneyBanks", bankId);
    if (b?.status === "linking") await ctx.db.patch("moneyBanks", bankId, { sealed });
    else await ctx.scheduler.runAfter(0, internal.budgetBank.forget, { bankId, sealed, env: plaidEnv() }); // given up on meanwhile
    if (plaidEnv() === "production") { const x = await ctx.db.get("businesses", biz); await ctx.db.patch("businesses", biz, { bankLogins: { limit: x?.bankLogins?.limit ?? 0, used: (x?.bankLogins?.used ?? 0) + 1 } }); }
    return b?.status === "linking";
  },
});
export const unclaim = internalMutation({
  args: { bankId: v.id("moneyBanks") },
  handler: async (ctx, { bankId }) => { scoped(ctx); if ((await ctx.db.get("moneyBanks", bankId))?.status === "linking") await ctx.db.patch("moneyBanks", bankId, { claimedAt: undefined }); },
});

const accountV = v.object({ id: v.string(), name: v.string(), kind: v.union(v.literal("checking"), v.literal("savings"), v.literal("card"), v.literal("other")), last4: v.optional(v.string()), cents: v.optional(v.number()) });
export const connected = internalMutation({
  args: { bankId: v.id("moneyBanks"), itemId: v.string(), name: v.string(), institution: v.optional(v.string()), accounts: v.array(accountV) },
  handler: async (ctx, a): Promise<"ok" | "ask" | "twice"> => {
    scoped(ctx);
    const b = await ctx.db.get("moneyBanks", a.bankId);
    if (b?.status !== "linking" || !b.sealed) throw new Error("That connection was given up on.");
    const same = (await ctx.db.query("moneyBanks").collect()).filter((o) => o._id !== b._id && o.status !== "linking" && o.env === b.env && !!a.institution && o.institution === a.institution
      && [...o.accounts, ...(o.waiting ?? [])].some((x) => a.accounts.some((y) => (x.last4 === y.last4 && x.name === y.name) || (o.status === "gone" && (x.name === y.name || (!!x.last4 && x.last4 === y.last4)))))); // renamed, or a new card
    if (same.some((o) => o.status === "ok")) { await endAtPlaid(ctx, b); await ctx.db.delete("moneyBanks", b._id); return "twice"; }
    for (const o of same) { await endAtPlaid(ctx, o); await dropBank(ctx, o, "keep"); } // one that had ended, or wanted a sign-in: this takes its place
    const name = one(a.name, 60) || "Your bank";
    await ctx.db.patch("moneyBanks", b._id, { status: "ok", name, institution: a.institution, itemId: a.itemId, linkToken: undefined, linkAt: undefined, claimedAt: undefined, connectedAt: Date.now() });
    const r = await keepAccounts(ctx, (await ctx.db.get("moneyBanks", b._id))!, a.accounts, same.flatMap((o) => o.accounts));
    await audit(ctx, { kind: "settings", text: `connected ${name} to Budget${b.env === "sandbox" ? " (a test bank)" : ""}`, where: "Budget › Set up", link: "/budget/setup" });
    if (r.waiting.length) return "ask";
    await ctx.scheduler.runAfter(0, internal.budgetBank.pull, { bankId: b._id });
    return "ok";
  },
});
/** The bank's accounts, each on one of WP's: the one of its kind with the same last four digits, when there's exactly one.
 *  While WP has any other account without a bank, it could be that one (a bank file's, with no digits or other ones), so it
 *  waits for the owner. Otherwise it's a new one. before: what a connection this one replaces had them on. */
async function keepAccounts(ctx: MutationCtx, b: Bank, list: BankAccount[], before: Bank["accounts"] = []): Promise<{ accounts: Bank["accounts"]; waiting: BankAccount[] }> {
  const seen = new Set(list.map((a) => a.id)), banks = (await ctx.db.query("moneyBanks").collect()).filter((x) => x._id !== b._id), free = async () => openAccounts(await ctx.db.query("moneyAccounts").collect(), [...banks, { ...b, accounts }]);
  let accounts = b.accounts, left: BankAccount[] = [];
  for (const a of [...list, ...(b.waiting ?? []).filter((x) => !seen.has(x.id))].slice(0, 50)) {
    if (accounts.some((x) => x.id === a.id)) { accounts = accounts.map((x) => (x.id === a.id && a.cents !== undefined ? { ...x, cents: a.cents } : x)); continue; }
    const now = await free(), was = before.find((x) => x.name === a.name && x.last4 === a.last4), known = now.find((x) => x._id === was?.accountId), sure = now.filter((x) => !!a.last4 && x.last4 === a.last4 && couldBe(x, a));
    if (known || sure.length === 1) accounts = [...accounts, await putOn(ctx, b, a, (known ?? sure[0])._id)]; else left.push(a);
  }
  if (!(await free()).length) { for (const a of left) accounts = [...accounts, await putOn(ctx, b, a, null)]; left = []; }
  await ctx.db.patch("moneyBanks", b._id, { accounts, waiting: left.length ? left : undefined });
  return { accounts, waiting: left };
}
/** Puts one of the bank's accounts on one of WP's, or on a new one. */
async function putOn(ctx: MutationCtx, b: Bank, a: BankAccount, on: Id<"moneyAccounts"> | null): Promise<Bank["accounts"][number]> {
  const name = one(a.name, 60) || "Account", all = await ctx.db.query("moneyAccounts").collect(), taken = all.some((x) => !x.closed && x.name.toLowerCase() === name.toLowerCase());
  const accountId = on ?? await ctx.db.insert("moneyAccounts", { name: taken ? one(`${b.name} ${name}`, 60) : name, kind: a.kind, ...(a.last4 ? { last4: a.last4 } : {}), createdAt: Date.now() });
  if (on && a.last4 && !all.find((x) => x._id === on)?.last4) await ctx.db.patch("moneyAccounts", on, { last4: a.last4 });
  const day = new Date().toISOString().slice(0, 10);
  const importId = await ctx.db.insert("moneyImports", { accountId, fileName: `${b.name} (connected)`, from: day, to: day, added: 0, filled: 0, skipped: 0, bankId: b._id, createdBy: b.createdBy, createdAt: Date.now() });
  return { id: a.id, name: a.name, ...(a.last4 ? { last4: a.last4 } : {}), accountId, importId, ...(a.cents !== undefined ? { cents: a.cents } : {}) };
}
/** The owner says which of WP's accounts each waiting one is (null: none of them). Then it's read. */
export const choose = mutation({
  args: { id: v.string(), picks: v.array(v.object({ id: v.string(), accountId: v.union(v.string(), v.null()) })) },
  handler: async (ctx, a) => {
    if ((await requireAll(ctx, "budget")).team) throw new ConvexError(OWNER);
    const b = await mine(ctx, a.id);
    if (!b || b.status === "linking" || !b.waiting?.length) throw new ConvexError(b ? "That's done already." : GONE);
    let accounts = b.accounts;
    const banks = (await ctx.db.query("moneyBanks").collect()).filter((x) => x._id !== b._id);
    for (const w of b.waiting) {
      const pick = a.picks.find((x) => x.id === w.id);
      if (!pick) throw new ConvexError("Pick one for each account.");
      const on = pick.accountId ? openAccounts(await ctx.db.query("moneyAccounts").collect(), [...banks, { ...b, accounts }]).find((x) => x._id === pick.accountId) : null;
      if (pick.accountId && !on) throw new ConvexError("Pick a different account for each one.");
      accounts = [...accounts, await putOn(ctx, b, w, on?._id ?? null)];
    }
    await ctx.db.patch("moneyBanks", b._id, { accounts, waiting: undefined, run: undefined, runAt: undefined }); // a read that's still going stops at its next step
    await ctx.scheduler.runAfter(0, internal.budgetBank.pull, { bankId: b._id });
    return null;
  },
});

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
    for (const b of all) if (b.status === "linking" && Date.now() - b.createdAt > 2 * 3600_000) { await endAtPlaid(ctx, b); await ctx.db.delete("moneyBanks", b._id); } // never finished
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
    if (!plaidReady() || (b.env === "production" && plaidEnv() !== "production")) throw new ConvexError(OFF);
    if (b.waiting?.length) throw new ConvexError("First, the owner says which account is which.");
    if (b.lastSyncedAt && Date.now() - b.lastSyncedAt < 60_000) throw new ConvexError("WP checked a moment ago.");
    await ctx.scheduler.runAfter(0, internal.budgetBank.pull, { bankId: b._id });
    return null;
  },
});

type Sync = { accounts?: PlaidAccount[]; added?: PlaidTransaction[]; modified?: PlaidTransaction[]; removed?: Array<{ transaction_id?: string }>; next_cursor?: string; has_more?: boolean; transactions_update_status?: string };
type Got = { accounts: BankAccount[]; removed: string[]; rows: BankRow[]; foreign: number; cursor: string; more: boolean; history: boolean };
/** Every page since the cursor. Null: the bank changed something meanwhile, and Plaid says start again from where this began. */
async function readAll(key: string, from: string | null, bankId: string): Promise<Got | null> {
  const got: Got = { accounts: [], removed: [], rows: [], foreign: 0, cursor: from ?? "", more: true, history: false }, name = (id: string) => prefixOf(bankId) + id, rows = new Map<string, BankRow>(), accounts = new Map<string, BankAccount>();
  for (let p = 0; got.more && p < PAGES; p++) {
    let r: Sync;
    try { r = await plaid<Sync>("/transactions/sync", { access_token: key, count: 500, options: { include_original_description: true }, ...(got.cursor ? { cursor: got.cursor } : {}) }); }
    catch (e) { if (e instanceof PlaidError && e.code === "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION") return null; throw e; }
    for (const t of [...(r.added ?? []), ...(r.modified ?? [])]) { const x = rowOf(t, name); if (x === "foreign") got.foreign++; else if (x) rows.set(x.key, x); } // the latest word on each
    for (const x of r.removed ?? []) if (x.transaction_id) { rows.delete(name(x.transaction_id)); got.removed.push(name(x.transaction_id)); }
    for (const x of (r.accounts ?? []).map(accountOf)) if (x) accounts.set(x.id, x);
    got.cursor = r.next_cursor ?? ""; got.more = !!r.has_more; got.history = r.transactions_update_status === "HISTORICAL_UPDATE_COMPLETE";
  }
  return { ...got, accounts: [...accounts.values()], rows: [...rows.values()].sort((x, y) => (x.day < y.day ? -1 : x.day > y.day ? 1 : 0)) };
}
/** Reads what's new at one bank. tries: how many looks a new bank has had for its older transactions. */
export const pull = internalAction({
  args: { bankId: v.id("moneyBanks"), tries: v.optional(v.number()), ifAsked: v.optional(v.boolean()) },
  handler: async (ctx, { bankId, tries, ifAsked }): Promise<"ok" | "busy" | "failed"> => {
    const b: { run: string; sealed: string; cursor: string | null; env: string; redo: number | null } | null = await ctx.runMutation(internal.budgetBank.start, { bankId, ...(ifAsked ? { ifAsked } : {}) });
    if (!b) return "busy";
    const end = (x: { status?: "login" | "gone"; error?: string; cursor?: string; history?: boolean; foreign?: number; stopped?: boolean }) => ctx.runMutation(internal.budgetBank.end, { bankId, run: b.run, ...x });
    try {
      const key = await open(b.sealed, bind(bankId), "bank", bankLock());
      if (!key) { await end(b.env === "production" ? { error: "WP can't open this connection's key right now. It tries again in a few hours." } : { status: "gone" }); return "failed"; } // a lock that's wrong can be put right; a test bank is just connected again
      // Everything is read before anything is written, so pages that change while they're read leave nothing behind.
      let got = await readAll(key, b.cursor, bankId);
      for (let round = 0; !got && round < 3; round++) got = await readAll(key, b.cursor, bankId);
      if (!got) throw new PlaidError("KEPT_CHANGING", "WP");
      // The last read stopped part way: what it brought in and the bank doesn't send any more was dropped in between.
      if (b.redo) for (let at = 0, after = 0; ; ) {
        const x: { keys: string[]; next: number | null } | null = await ctx.runQuery(internal.budgetBank.addedSince, { bankId, since: b.redo, at, after });
        if (!x) break;
        const sent = new Set(got.rows.map((r) => r.key));
        got.removed.push(...x.keys.filter((k) => !sent.has(k)));
        if (x.next) after = x.next; else { at++; after = 0; }
      }
      // What was taken back goes first: a transaction the bank sends again under a new name then finds its old line. Then the
      // rest in day order, so each step looks at a short stretch of days.
      const steps: Array<{ accounts: BankAccount[]; removed: string[]; rows: BankRow[] }> = [{ accounts: got.accounts, removed: got.removed.splice(0, CHUNK), rows: [] }];
      while (got.removed.length) steps.push({ accounts: [], removed: got.removed.splice(0, CHUNK), rows: [] });
      while (got.rows.length) steps.push({ accounts: [], removed: [], rows: got.rows.splice(0, CHUNK) });
      const all = steps.flatMap((s) => s.rows); // a payment that fits a line in another step too isn't sure
      for (const s of steps) {
        const ok: boolean = await ctx.runMutation(internal.budgetBank.apply, { bankId, run: b.run, ...s, others: rivalsOf(s.rows, all) });
        if (!ok) { await end({ stopped: true }); return "failed"; } // disconnected meanwhile, or an account the owner has to place first
      }
      const n = tries ?? 0;
      await end({ ...(got.cursor ? { cursor: got.cursor } : {}), ...(got.foreign ? { foreign: got.foreign } : {}), ...(got.history ? { history: true } : {}) });
      if (got.more) await ctx.scheduler.runAfter(0, internal.budgetBank.pull, { bankId, ...(tries !== undefined ? { tries } : {}) });
      else if (!got.history && n < SOON.length && (tries !== undefined || !b.cursor)) await ctx.scheduler.runAfter(SOON[n] * 60_000, internal.budgetBank.pull, { bankId, tries: n + 1 });
      return "ok";
    } catch (e) {
      const t = troubleOf(e);
      console.error("bank read", e instanceof PlaidError ? e.code : String((e as Error)?.message ?? e).slice(0, 120));
      await end(t !== "later" ? { status: t } : { error: e instanceof PlaidError ? "The bank didn't answer. WP tries again in a few hours." : "WP couldn't save what the bank sent. It tries again in a few hours." });
      return "failed";
    }
  },
});
export const start = internalMutation({
  args: { bankId: v.id("moneyBanks"), ifAsked: v.optional(v.boolean()) },
  handler: async (ctx, { bankId, ifAsked }) => {
    scoped(ctx);
    const b = await ctx.db.get("moneyBanks", bankId), now = Date.now();
    if (!plaidReady() || !b || !b.sealed || b.status === "linking" || b.status === "gone" || b.waiting?.length || (ifAsked && b.status !== "login")) return null; // ifAsked: only while it still waits to be signed in to
    if (await pauseOf(ctx, b.businessId)) return null; // MT4: paused since this look was set off; the 6-hourly one starts it again
    if (b.run && now - (b.runAt ?? 0) < BUSY) return null;
    // A test bank is over once WP is on real ones. The other way round is a setting gone wrong: real banks wait for it.
    if (b.env !== plaidEnv()) { if (b.env === "sandbox") await ctx.db.patch("moneyBanks", b._id, { status: "gone" }); return null; }
    const run = token();
    await ctx.db.patch("moneyBanks", b._id, { run, runAt: now, runFrom: b.runFrom ?? now });
    return { run, sealed: b.sealed, cursor: b.cursor ?? null, env: b.env, redo: b.runFrom ?? null };
  },
});
export const end = internalMutation({
  args: { bankId: v.id("moneyBanks"), run: v.string(), status: v.optional(v.union(v.literal("login"), v.literal("gone"))), error: v.optional(v.string()), cursor: v.optional(v.string()), history: v.optional(v.boolean()), foreign: v.optional(v.number()), stopped: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    scoped(ctx);
    const b = await ctx.db.get("moneyBanks", a.bankId);
    if (!b || b.run !== a.run) return;
    if (a.stopped) { await ctx.db.patch("moneyBanks", b._id, { run: undefined, runAt: undefined }); return; }
    const ok = !a.status && !a.error;
    await ctx.db.patch("moneyBanks", b._id, { run: undefined, runAt: undefined, lastError: a.error, ...(ok ? { status: "ok", lastSyncedAt: Date.now(), runFrom: undefined } : a.status ? { status: a.status } : {}), ...(a.cursor ? { cursor: a.cursor } : {}), ...(a.history ? { history: true } : {}), ...(a.foreign ? { foreign: (b.foreign ?? 0) + a.foreign } : {}) });
  },
});

/** What a read that stopped part way had brought in, a page at a time. */
export const addedSince = internalQuery({
  args: { bankId: v.id("moneyBanks"), since: v.number(), at: v.number(), after: v.number() },
  handler: async (ctx, a) => {
    scoped(ctx);
    const x = (await ctx.db.get("moneyBanks", a.bankId))?.accounts[a.at];
    if (!x) return null;
    const rows = await ctx.db.query("moneyEntries").withIndex("by_import", (q) => q.eq("importId", x.importId).gt("_creationTime", Math.max(a.since - 1, a.after))).take(500);
    return { keys: rows.flatMap((e) => (e.bankKey && !e.gone ? [e.bankKey] : [])), next: rows.length === 500 ? rows[499]._creationTime : null };
  },
});

const byKey = async (ctx: MutationCtx, biz: Biz, key: string) => await ctx.db.query("moneyEntries").withIndex("by_business_bank", (q) => q.eq("businessId", biz).eq("bankKey", key)).first();
const bankRowV = v.object({ id: v.string(), account: v.string(), key: v.string(), day: v.string(), cents: v.number(), text: v.string(), payee: v.optional(v.string()) });
/** One step of what the bank sent: what it took back, then what it changed, then what's new. Doing it twice changes nothing. */
export const apply = internalMutation({
  args: { bankId: v.id("moneyBanks"), run: v.string(), accounts: v.array(accountV), removed: v.array(v.string()), rows: v.array(bankRowV), others: v.optional(v.array(v.object({ day: v.string(), cents: v.number() }))) },
  handler: async (ctx, a): Promise<boolean> => {
    const biz = scoped(ctx), b = await ctx.db.get("moneyBanks", a.bankId);
    if (!b || b.run !== a.run) return false;
    await ctx.db.patch("moneyBanks", b._id, { runAt: Date.now() }); // still going
    const { accounts, waiting } = a.accounts.length ? await keepAccounts(ctx, b, a.accounts) : { accounts: b.accounts, waiting: [] };
    if (waiting.length) return false; // the owner says which account it is first; then this is read again from the same place
    for (const k of a.removed) { const e = await byKey(ctx, biz, k); if (e) await takeBack(ctx, e); }
    const fresh = new Map<string, typeof a.rows>(), soon = addDays(new Date().toISOString().slice(0, 10), 2);
    for (const r of a.rows) {
      if (!r.key.startsWith(prefixOf(b._id)) || !isDay(r.day) || r.day > soon || !Number.isInteger(r.cents) || !r.cents || Math.abs(r.cents) > MAX_CENTS) continue;
      const row = { ...r, text: one(r.text, 200) || "No description" }, e = await byKey(ctx, biz, r.key);
      if (e) await change(ctx, e, row); else fresh.set(r.account, [...(fresh.get(r.account) ?? []), row]);
    }
    for (const [plaidId, rows] of fresh) {
      const at = accounts.find((x) => x.id === plaidId), account = at ? await ctx.db.get("moneyAccounts", at.accountId) : null;
      if (!at || !account) continue; // an investment or a loan
      // This connection's own lines are known by name alone: two coffees for the same price on one day are two coffees.
      const keys = importKeys(rows), w = windowOf(rows), near = await rawIn(ctx, addDays(w.from, -PAIR_DAYS), addDays(w.to, PAIR_DAYS));
      const m = await ctx.db.get("moneyImports", at.importId), plan = planImport(rows, haves(near.filter((e) => e.day >= w.from && e.day <= w.to && !e.bankKey?.startsWith(prefixOf(b._id))), account._id), m && (m.added || m.filled || m.skipped) ? m.from : undefined);
      await place(ctx, { account, rows, keys, plan, near, importId: at.importId, source: "bank", by: b.createdBy, tz: b.tz, rivals: [...(a.others ?? []), ...[...fresh].flatMap(([id, l]) => (id === plaidId ? [] : l))] });
      for (const h of plan.had) { // here already, from a file or an earlier connection: known by this name too from now on
        const e = await ctx.db.get("moneyEntries", h.id as Id<"moneyEntries">);
        if (e) await ctx.db.patch("moneyEntries", e._id, { bankKey: keys[h.row], ...(e.bankGone ? { gone: undefined, bankGone: undefined } : {}) });
      }
      const days = rows.map((r) => r.day).sort();
      if (m) await ctx.db.patch("moneyImports", m._id, { from: !m.added && !m.filled && !m.skipped ? days[0] : days[0] < m.from ? days[0] : m.from, to: days[days.length - 1] > m.to ? days[days.length - 1] : m.to, added: m.added + plan.add.length, filled: m.filled + plan.fill.length, skipped: m.skipped + plan.dup.length });
    }
    return true;
  },
});
/** The bank says it was another amount, day or name. A line typed in or from a file keeps its own day. What was answered about the old amount no longer holds. */
async function change(ctx: MutationCtx, e: Entry, r: { day: string; cents: number; text: string }) {
  const p: Partial<Entry> = {};
  if (e.bankText !== r.text) p.bankText = r.text;
  if ((e.bankDay ?? e.day) !== r.day) Object.assign(p, e.source === "bank" ? { day: r.day, bankDay: undefined } : { bankDay: r.day });
  if (e.cents !== r.cents) Object.assign(p, { cents: r.cents, pair: undefined, twin: undefined, apart: undefined });
  if (Object.keys(p).length) await ctx.db.patch("moneyEntries", e._id, { ...p, updatedAt: Date.now() });
}
/** The bank took a transaction back. One typed in is typed again; one a file brought in stays, because the bank's own file says
 *  so; one that came only from here goes out of sight, with what was written on it, in case the bank sends it again. */
async function takeBack(ctx: MutationCtx, e: Entry) {
  if (e.gone || (e.source !== "hand" && !e.importKey?.startsWith("bnk:"))) { await ctx.db.patch("moneyEntries", e._id, { bankKey: undefined }); return; }
  await release(ctx, e);
  if (e.source === "hand") await ctx.db.patch("moneyEntries", e._id, typedAgain(e));
  else if (e.absorbed?.length) await ctx.db.delete("moneyEntries", e._id); // the line it stood for is back on its own
  else await ctx.db.patch("moneyEntries", e._id, { gone: true, bankGone: true, bankKey: undefined, pair: undefined, twin: undefined, updatedAt: Date.now() });
}

// ---------- disconnecting ----------

/** Ends the access at Plaid, then deletes the key. lines: keep what came in, or take it out (typed lines stay, as typed).
 *  A real bank whose key can't be opened stays: its row holds the only way to end the access. If the key is lost for good, end the
 *  access in Plaid's dashboard and run drop from Convex's. */
export const disconnect = action({
  args: { id: v.string(), lines: v.union(v.literal("keep"), v.literal("delete")) },
  handler: async (ctx, a): Promise<null> => {
    const me: { businessId: Biz } = await ctx.runQuery(internal.budgetBank.ownerHere, {}), as = { asBusiness: me.businessId };
    const b: { id: Id<"moneyBanks">; sealed: string | null; env: string } | null = await ctx.runQuery(internal.budgetBank.keyOf, { ...as, bankId: a.id });
    if (!b) throw new ConvexError(GONE);
    if (b.env === "production" && (plaidEnv() !== "production" || !plaidReady())) throw new ConvexError(OFF);
    const key = b.sealed && b.env === plaidEnv() ? await open(b.sealed, bind(b.id), "bank", bankLock()) : null;
    if (!key && b.env === "production") throw new ConvexError(SHUT);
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
    const b = await ctx.db.get("moneyBanks", a.bankId);
    if (!b) return;
    await dropBank(ctx, b, a.lines);
    await audit(ctx, { kind: "deleted", text: `disconnected ${b.name} from Budget and ${a.lines === "delete" ? "took its transactions out" : "kept its transactions"}`, where: "Budget › Set up", link: "/budget/setup" });
  },
});
async function dropBank(ctx: MutationCtx, b: Bank, lines: "keep" | "delete") {
  await ctx.db.delete("moneyBanks", b._id);
  for (const x of b.accounts) {
    if (!(await ctx.db.get("moneyImports", x.importId))) continue;
    if (await ctx.db.query("moneyEntries").withIndex("by_import", (q) => q.eq("importId", x.importId)).first()) await ctx.db.patch("moneyImports", x.importId, { bankId: undefined, fileName: `${b.name} (was connected)` }); // from now on it's undone like a file
    else await ctx.db.delete("moneyImports", x.importId);
  }
  if (lines === "delete") await ctx.scheduler.runAfter(0, internal.budgetBank.clear, { imports: b.accounts.map((x) => x.importId) });
}
export const clear = internalMutation({
  args: { imports: v.array(v.id("moneyImports")) },
  handler: async (ctx, { imports }) => {
    scoped(ctx);
    const [id, ...rest] = imports;
    if (!id) return;
    const m = await ctx.db.get("moneyImports", id), more = m ? (await takeOut(ctx, id)).more : false;
    if (m && !more) await ctx.db.delete("moneyImports", id);
    if (more || rest.length) await ctx.scheduler.runAfter(0, internal.budgetBank.clear, { imports: more ? imports : rest });
  },
});
/** A bank whose row is going: ends its access at Plaid from the locked key, trying again if Plaid doesn't answer. */
async function endAtPlaid(ctx: MutationCtx, b: Bank) {
  if (b.sealed) await ctx.scheduler.runAfter(0, internal.budgetBank.forget, { bankId: b._id as string, sealed: b.sealed, env: b.env });
}
/** For a business being deleted: every bank's access at Plaid. Call before its records go. */
export async function endBanks(ctx: MutationCtx) { for (const b of await ctx.db.query("moneyBanks").collect()) await endAtPlaid(ctx, b); }
export const forget = internalAction({
  args: { bankId: v.string(), sealed: v.string(), env: v.string(), tries: v.optional(v.number()) },
  handler: async (ctx, a): Promise<void> => {
    const n = a.tries ?? 0, on = a.env === plaidEnv() && plaidReady(), key = on ? await open(a.sealed, bind(a.bankId), "bank", bankLock()) : null;
    if (key) try { await plaid("/item/remove", { access_token: key }); return; } catch (e) { if (troubleOf(e) === "gone") return; }
    else if (a.env === "sandbox") return; // a made-up bank: nothing to end
    if (n < 8) await ctx.scheduler.runAfter(4 ** n * 60_000, internal.budgetBank.forget, { ...a, tries: n + 1 });
    else console.error("bank forget: gave up, end it in Plaid's dashboard", a.bankId);
  },
});
