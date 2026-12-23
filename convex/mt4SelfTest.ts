// TEMPORARY (MT4, plan tests T4.1 to T4.11): on the practice deployment only. Opens Create account for a while, readies a
// made-up person's sign-up (their code's hash is given, so the code itself is nowhere), and pauses made-up businesses
// (placesPracticeSelfTest.ts). Then it listens for a while: what that person's own practice business calls its clients says
// what to do next ("PAUSE", "UNPAUSE", "LIMIT", "LIFT", "CLOSE", "CLEAR"), so one run covers a whole check. It puts everything
// back by itself at the end. Never merge this file to main.
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { makeFunctionReference, type FunctionReference } from "convex/server";
import { internalMutation } from "./lib/functions";
import { BUSINESS_TABLES } from "./lib/tenancy";
import { EMAILS_A_DAY, emailKey } from "./lib/newLimits";

const PAUSED: Array<[string, boolean]> = [["practice-storyline", false], ["practice-juniper", false], ["practice-redbarn", true]];
const LISTEN = makeFunctionReference<"mutation", { email: string; until: number; did: string[] }, void>("mt4SelfTest:listen") as unknown as FunctionReference<"mutation", "internal", { email: string; until: number; did: string[] }, void>; // by name, so the generated list needs no change
const EVERY = 15_000, FOR = 40 * 60_000;
const practiceOnly = (email: string) => { if (!process.env.EMAIL_ONLY_TO || !/@[a-z0-9-]+\.example$/.test(email)) throw new Error("Only a made-up person on the practice deployment."); };
const bySlug = (ctx: MutationCtx, slug: string) => ctx.db.query("businesses").withIndex("by_slug", (q) => q.eq("slug", slug)).first();
async function setOpen(ctx: MutationCtx, open: boolean) {
  const m = await ctx.db.query("signupMode").withIndex("by_key", (q) => q.eq("key", "signup")).unique(), x = { open, at: Date.now(), by: "practice" };
  if (m) await ctx.db.patch(m._id, x); else await ctx.db.insert("signupMode", { key: "signup", ...x });
}
async function setPaused(ctx: MutationCtx, on: boolean) {
  let n = 0;
  for (const [slug, hard] of PAUSED) {
    const b = await bySlug(ctx, slug);
    if (!b) continue;
    const p = await ctx.db.query("businessPauses").withIndex("by_business_ended", (q) => q.eq("businessId", b._id).eq("endedAt", undefined)).first();
    if (on && !p) await ctx.db.insert("businessPauses", { businessId: b._id, at: Date.now(), by: "practice", reason: "Practice", ...(hard ? { hard } : {}) });
    if (!on && p) await ctx.db.patch(p._id, { endedAt: Date.now(), endedBy: "practice" });
    n++;
  }
  return n;
}
async function theirs(ctx: MutationCtx, email: string) {
  const out: Array<Id<"businesses">> = [];
  for (const m of await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", email)).collect()) if (m.role === "owner") out.push(m.businessId);
  return out;
}

export const goSelfTest = internalMutation({
  args: { email: v.string(), codeHash: v.string() },
  handler: async (ctx, { email, codeHash }) => {
    practiceOnly(email);
    await clearOf(ctx, email);
    await setOpen(ctx, true);
    const now = Date.now(), paused = await setPaused(ctx, true);
    await ctx.db.insert("signupStarts", { email, codeHash, tries: 0, at: now, expiresAt: now + FOR });
    await ctx.scheduler.runAfter(EVERY, LISTEN, { email, until: now + FOR, did: [] });
    return { ok: true, paused };
  },
});

export const listen = internalMutation({
  args: { email: v.string(), until: v.number(), did: v.array(v.string()) },
  handler: async (ctx, a): Promise<void> => {
    practiceOnly(a.email);
    if (Date.now() > a.until) { await setPaused(ctx, false); await setOpen(ctx, false); return; }
    const did = [...a.did];
    for (const biz of await theirs(ctx, a.email)) for (const c of await ctx.db.query("clients").withIndex("by_business", (q) => q.eq("businessId", biz)).collect()) {
      if (did.includes(c._id)) continue;
      did.push(c._id);
      if (c.name === "PAUSE") await setPaused(ctx, true);
      if (c.name === "UNPAUSE") await setPaused(ctx, false);
      if (c.name === "CLOSE") await setOpen(ctx, false);
      if (c.name === "LIFT") await ctx.db.patch(biz, { newLimits: undefined });
      if (c.name === "LIMIT") {
        const key = emailKey(biz), r = await ctx.db.query("rateLimits").withIndex("by_key", (q) => q.eq("key", key)).unique();
        if (r) await ctx.db.patch(r._id, { count: EMAILS_A_DAY }); else await ctx.db.insert("rateLimits", { key, count: EMAILS_A_DAY, hour: 0 });
      }
      if (c.name === "CLEAR") { await setPaused(ctx, false); await setOpen(ctx, false); await clearOf(ctx, a.email); return; }
    }
    await ctx.scheduler.runAfter(EVERY, LISTEN, { email: a.email, until: a.until, did });
  },
});

export const clearSelfTest = internalMutation({
  args: { email: v.string() },
  handler: async (ctx, { email }) => { practiceOnly(email); await setPaused(ctx, false); await setOpen(ctx, false); return { ok: true, gone: await clearOf(ctx, email) }; },
});
/** The made-up person, their login, the businesses they made, and their requests. */
async function clearOf(ctx: MutationCtx, email: string) {
  let gone = 0;
  const drop = async (id: Id<"users">) => { await ctx.db.delete(id); gone++; };
  for (const biz of await theirs(ctx, email)) {
    const b = await ctx.db.get(biz);
    if (!b || b.protected || PAUSED.some(([slug]) => slug === b.slug)) continue;
    for (const table of BUSINESS_TABLES) for (const r of table === "calendarAccounts" ? await ctx.db.query(table).filter((q) => q.eq(q.field("businessId"), biz)).collect() : await ctx.db.query(table as "tasks").withIndex("by_business", (q) => q.eq("businessId", biz)).collect()) await drop(r._id as unknown as Id<"users">);
    for (const m of await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", biz)).collect()) await drop(m._id as unknown as Id<"users">);
    await drop(biz as unknown as Id<"users">);
  }
  for (const r of await ctx.db.query("signupStarts").withIndex("by_email", (q) => q.eq("email", email)).collect()) await drop(r._id as unknown as Id<"users">);
  for (const r of await ctx.db.query("accessRequests").withIndex("by_email", (q) => q.eq("email", email)).collect()) await drop(r._id as unknown as Id<"users">);
  for (const r of await ctx.db.query("businessInvites").withIndex("by_email", (q) => q.eq("email", email)).collect()) await drop(r._id as unknown as Id<"users">);
  for (const u of await ctx.db.query("users").withIndex("email", (q) => q.eq("email", email)).collect()) {
    for (const s of await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", u._id)).collect()) {
      for (const t of await ctx.db.query("authRefreshTokens").withIndex("sessionId", (q) => q.eq("sessionId", s._id)).collect()) await drop(t._id as unknown as Id<"users">);
      await drop(s._id as unknown as Id<"users">);
    }
    for (const x of await ctx.db.query("authAccounts").withIndex("userIdAndProvider", (q) => q.eq("userId", u._id)).collect()) await drop(x._id as unknown as Id<"users">);
    await drop(u._id);
  }
  return gone;
}
