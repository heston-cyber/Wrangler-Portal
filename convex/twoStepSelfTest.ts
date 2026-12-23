// TEMPORARY (two-step sign-in, plan test MF-T11): on the practice deployment only. A made-up owner of a made-up business
// signs in with a password through the site's own front door (HTTP), sets up an authenticator, signs in with it, gets back
// in with a recovery code and after a reset, and turns it off. It answers with what passed (these logs are public, so no
// email, password, key or code is ever in it) and takes everything it made away again. Never merge this file to main.
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { v } from "convex/values";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalMutation } from "./_generated/server";
import { asBusinessArg } from "./lib/functions";
import { passwordCrypto } from "./lib/passwordKey";
import { BUSINESS_TABLES } from "./lib/tenancy";
import { counterAt, totpCode } from "./lib/totp";

const SLUG = "practice-twostep", EMAIL = "twostep@practice.example";
const practice = () => { if (!process.env.EMAIL_ONLY_TO) throw new Error("Only on the practice deployment."); };
const ref = (name: string) => makeFunctionReference<"mutation", Record<string, unknown>, unknown>(`twoStepSelfTest:${name}`) as never; // by name, so the generated list needs no change

export const make = internalMutation({
  args: { secret: v.string(), ...asBusinessArg },
  handler: async (ctx, { secret }) => {
    practice();
    const now = Date.now();
    const businessId = await ctx.db.insert("businesses", { slug: SLUG, name: "Two Step Practice", ownerName: "Sam Practice", createdAt: now, setupDoneAt: now });
    const userId = await ctx.db.insert("users", { email: EMAIL, name: "Sam Practice", role: "owner", emailVerificationTime: now });
    await ctx.db.insert("authAccounts", { userId, provider: "password", providerAccountId: EMAIL, secret, emailVerified: EMAIL });
    await ctx.db.insert("memberships", { businessId, email: EMAIL, userId, role: "owner", createdAt: now });
    return userId;
  },
});
/** As the emailed code would leave it: email to made-up people is held on the practice deployment, so nobody could read it. */
export const prove = internalMutation({
  args: { userId: v.id("users"), ...asBusinessArg },
  handler: async (ctx, { userId }) => {
    practice();
    const s = (await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", userId)).collect()).sort((a, b) => b._creationTime - a._creationTime)[0]!, now = Date.now();
    const r = await ctx.db.query("secondSteps").withIndex("by_session", (q) => q.eq("sessionId", s._id)).unique();
    if (r) await ctx.db.patch(r._id, { method: "email", at: now, by: s._id }); else await ctx.db.insert("secondSteps", { userId, sessionId: s._id, method: "email", at: now, by: s._id, tries: 0, updatedAt: now });
  },
});
/** Eleven minutes go by. */
export const later = internalMutation({
  args: { userId: v.id("users"), ...asBusinessArg },
  handler: async (ctx, { userId }) => {
    practice();
    for (const r of await ctx.db.query("secondSteps").collect()) if (r.userId === userId && r.at) await ctx.db.patch(r._id, { at: r.at - 11 * 60_000 });
  },
});
export const clear = internalMutation({
  args: { ...asBusinessArg },
  handler: async (ctx) => {
    practice();
    let gone = 0;
    const drop = async (id: Id<"users">) => { await ctx.db.delete(id); gone++; };
    for (const u of await ctx.db.query("users").withIndex("email", (q) => q.eq("email", EMAIL)).collect()) {
      for (const s of await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", u._id)).collect()) {
        for (const x of await ctx.db.query("authRefreshTokens").withIndex("sessionId", (q) => q.eq("sessionId", s._id)).collect()) await drop(x._id as never);
        for (const x of await ctx.db.query("secondSteps").withIndex("by_session", (q) => q.eq("sessionId", s._id)).collect()) await drop(x._id as never);
        await drop(s._id as never);
      }
      for (const t of ["twoStep", "stepDoors", "handBack", "pushSubs"] as const) for (const x of await ctx.db.query(t as "twoStep").withIndex("by_user", (q) => q.eq("userId", u._id)).collect()) await drop(x._id as never);
      for (const x of await ctx.db.query("authAccounts").withIndex("userIdAndProvider", (q) => q.eq("userId", u._id)).collect()) await drop(x._id as never);
      await drop(u._id);
    }
    for (const b of await ctx.db.query("businesses").withIndex("by_slug", (q) => q.eq("slug", SLUG)).collect()) {
      for (const t of BUSINESS_TABLES) if (t !== "calendarAccounts") for (const x of await ctx.db.query(t as "tasks").withIndex("by_business", (q) => q.eq("businessId", b._id)).collect()) await drop(x._id as never);
      for (const m of await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", b._id)).collect()) await drop(m._id as never);
      await drop(b._id as never);
    }
    return gone;
  },
});

export const runSelfTest = internalAction({
  args: { ...asBusinessArg },
  handler: async (ctx): Promise<{ ok: boolean; passed: string[]; failed: string[]; tookMs: Record<string, number>; cleared: number }> => {
    practice();
    const passed: string[] = [], failed: string[] = [], tookMs: Record<string, number> = {};
    const check = (name: string, yes: boolean) => { (yes ? passed : failed).push(name); };
    const refused = async (f: () => Promise<unknown>, re: RegExp) => { try { await f(); return false; } catch (e) { return re.test(String((e as { data?: unknown }).data ?? (e as Error).message)); } };
    await ctx.runMutation(ref("clear"), {} as never);
    try {
      const password = crypto.randomUUID() + crypto.randomUUID();
      const userId = (await ctx.runMutation(ref("make"), { secret: await passwordCrypto.hashSecret(password) } as never)) as unknown as Id<"users">;
      const signIn = async () => {
        const c = new ConvexHttpClient(process.env.CONVEX_CLOUD_URL!), t0 = Date.now();
        const r = (await c.action(api.auth.signIn, { provider: "password", params: { flow: "signIn", email: EMAIL, password } })) as { tokens?: { token: string } | null };
        if (!r.tokens) throw new Error("no sign-in");
        tookMs.signIn = Math.max(tookMs.signIn ?? 0, Date.now() - t0);
        c.setAuth(r.tokens.token);
        return c;
      };
      const me = async (c: ConvexHttpClient) => { const m = (await c.query(api.users.me, {})) as { role?: string | null; step?: string } | null; return `${m?.role ?? "none"}/${m?.step ?? "in"}`; };
      const prove = () => ctx.runMutation(ref("prove"), { userId } as never);

      // Before: nothing changes for someone who never set it up.
      const mac = await signIn();
      check("1 without it, a password signs in as before", (await me(mac)) === "owner/in");
      await mac.query(api.library.projectNames, {});
      await mac.mutation(api.handBack.setPin, { pin: "4821" });
      check("2 without it, a risky change isn't asked", true);

      // Setting it up.
      check("3 setting it up needs the emailed code first", await refused(() => mac.mutation(api.twoStep.startApp, {}), /Confirm it's you/));
      await prove();
      const { key } = await mac.mutation(api.twoStep.startApp, {});
      const now = counterAt(Date.now());
      check("4 the authenticator's first code is taken", "ok" in (await mac.mutation(api.twoStep.confirmApp, { code: await totpCode(key, now) })));
      const { codes } = await mac.mutation(api.twoStep.newCodes, {});
      await mac.mutation(api.twoStep.keptCodes, {});
      const mine = await mac.query(api.twoStep.mine, {});
      check("5 it's on, with ten recovery codes, and this device stays in", mine.on && mine.codes?.left === 10 && !!mine.codes.kept && (await me(mac)) === "owner/in");

      // Signing in with it.
      const phone = await signIn();
      check("6 a new sign-in is asked, and is nobody until then", (await me(phone)) === "none/ask");
      check("7 and gets nothing of the business", await refused(() => phone.query(api.library.projectNames, {}), /Not allowed|Sign in first/));
      const wrong = await phone.mutation(api.twoStep.enter, { code: "000000" });
      check("8 a wrong code is refused and counted", !wrong.ok && "left" in wrong && wrong.left === 4);
      const right = await phone.mutation(api.twoStep.enter, { code: await totpCode(key, now + 1) });
      check("9 the right code lets them in", right.ok && (await me(phone)) === "owner/in");
      await phone.query(api.library.projectNames, {});
      await phone.mutation(api.handBack.setPin, { pin: "4822" });
      await ctx.runMutation(ref("later"), { userId } as never);
      check("10 a risky change asks again after ten minutes", await refused(() => phone.mutation(api.handBack.setPin, { pin: "4823" }), /Confirm it's you/));

      // Lost phone: a recovery code, once.
      const lost = await signIn();
      check("11 the same authenticator code never works twice", !(await lost.mutation(api.twoStep.enter, { code: await totpCode(key, now + 1) })).ok);
      const back = await lost.mutation(api.twoStep.enter, { code: codes[0]! });
      check("12 a recovery code lets them in, nine left", back.ok && "left" in back && back.left === 9 && (await me(lost)) === "owner/in");
      check("13 and never works twice", !(await (await signIn()).mutation(api.twoStep.enter, { code: codes[0]! })).ok);

      // Lost everything: reset.
      await ctx.runMutation(internal.twoStep.emergencyReset, { email: EMAIL });
      check("14 after a reset every device is asked to set it up again", (await me(phone)) === "none/setup");
      const fresh = await signIn();
      check("15 so is a new sign-in", (await me(fresh)) === "none/setup");
      await prove();
      const again = await fresh.mutation(api.twoStep.startApp, {}), n2 = counterAt(Date.now());
      await fresh.mutation(api.twoStep.confirmApp, { code: await totpCode(again.key, n2) });
      const second = await fresh.mutation(api.twoStep.newCodes, {});
      check("16 setting it up again lets them in", (await me(fresh)) === "owner/in");
      check("17 the old recovery codes are gone, the new ones work", !(await phone.mutation(api.twoStep.enter, { code: codes[1]! })).ok && (await phone.mutation(api.twoStep.enter, { code: second.codes[0]! })).ok);

      // Off again.
      await fresh.mutation(api.twoStep.turnOff, {});
      check("18 turned off, a password is enough again", (await me(await signIn())) === "owner/in");
    } catch (e) { failed.push(`stopped after ${passed.length + failed.length}: ${String((e as { data?: unknown }).data ?? (e as Error).message).replace(/[^\x20-\x7e]/g, " ").slice(0, 200)}`); }
    const cleared = (await ctx.runMutation(ref("clear"), {} as never)) as unknown as number;
    return { ok: !failed.length, passed, failed, tookMs, cleared };
  },
});
