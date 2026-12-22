// Wrangler Portal, Phase 0.5d step 1 (Oct 28): businesses and memberships. MT1 (Dec 21): there is no default business
// and no owner list: a login is an owner only by its owner membership, a client by its client membership, and the
// platform admin's login belongs to no business at all.
import { convexTest } from "convex-test";
import { afterAll, beforeAll, expect, test } from "vitest";
import { anyApi } from "convex/server";
import schema from "../convex/schema";
import type { Id } from "../convex/_generated/dataModel";
import { viewerOf } from "../convex/lib/access";

const modules = import.meta.glob("../convex/**/*.ts");
const internal = anyApi;

beforeAll(() => { delete process.env.ALLOWED_EMAILS; process.env.PLATFORM_ADMINS = "admin@platform.example"; });
afterAll(() => { delete process.env.PLATFORM_ADMINS; });

async function setup(opts: { memberships?: boolean } = {}) {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const biz = await ctx.db.insert("businesses", { slug: "harbor-films", name: "Harbor Films", createdAt: 1 });
    const owner = await ctx.db.insert("users", { email: "owner@harbor.example", name: "Olive", role: "owner" });
    const maya = await ctx.db.insert("users", { email: "maya@client.example", name: "Maya", role: "client" });
    const stranger = await ctx.db.insert("users", { email: "who@example.com", name: "Who" });
    const admin = await ctx.db.insert("users", { email: "admin@platform.example", name: "Admin", role: "admin" });
    if (opts.memberships !== false) {
      await ctx.db.insert("memberships", { businessId: biz, email: "owner@harbor.example", role: "owner", createdAt: 1, userId: owner });
      await ctx.db.insert("memberships", { businessId: biz, email: "maya@client.example", role: "client", createdAt: 2, userId: maya });
    }
    const sess = async (userId: Id<"users">) => `${userId}|${await ctx.db.insert("authSessions", { userId, expirationTime: Date.now() + 3_600_000 })}`;
    return { biz, owner, maya, stranger, ownerSub: await sess(owner), mayaSub: await sess(maya), strangerSub: await sess(stranger), adminSub: await sess(admin) };
  });
  return { t, ids };
}

test("MT1: viewerOf carries the business of the membership; roles alone make nobody an owner or a client", async () => {
  const { t, ids } = await setup({ memberships: false });
  // No memberships: the owner role and the client role alone open nothing (no owner list, no default business).
  expect(await t.withIdentity({ subject: ids.ownerSub }).run((ctx) => viewerOf(ctx))).toEqual({ kind: "nobody" });
  const maya0 = await t.withIdentity({ subject: ids.mayaSub }).run((ctx) => viewerOf(ctx));
  expect(maya0.kind === "nobody" || (maya0 as { businessId: unknown }).businessId === null).toBe(true);
  await t.run(async (ctx) => {
    await ctx.db.insert("memberships", { businessId: ids.biz, email: "owner@harbor.example", role: "owner", createdAt: 1, userId: ids.owner });
    await ctx.db.insert("memberships", { businessId: ids.biz, email: "maya@client.example", role: "client", createdAt: 2, userId: ids.maya });
  });
  expect(await t.withIdentity({ subject: ids.ownerSub }).run((ctx) => viewerOf(ctx))).toMatchObject({ kind: "owner", businessId: ids.biz });
  expect(await t.withIdentity({ subject: ids.mayaSub }).run((ctx) => viewerOf(ctx))).toMatchObject({ kind: "client", businessId: ids.biz });
  expect(await t.withIdentity({ subject: ids.strangerSub }).run((ctx) => viewerOf(ctx))).toEqual({ kind: "nobody" });
  expect(await t.run((ctx) => viewerOf(ctx))).toEqual({ kind: "nobody" });
  // The platform admin's login is nobody to every business.
  expect(await t.withIdentity({ subject: ids.adminSub }).run((ctx) => viewerOf(ctx))).toEqual({ kind: "nobody" });
  expect(await t.query(internal.business.selfTest, {})).toEqual({ businesses: 1, owners: 1, clients: 1, accountsWithout: 0, ok: true });
});

test("a revoked membership is ignored", async () => {
  const { t, ids } = await setup();
  await t.run(async (ctx) => {
    for (const email of ["maya@client.example", "owner@harbor.example"]) {
      const m = (await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", email)).first())!;
      await ctx.db.patch(m._id, { revokedAt: Date.now() });
    }
  });
  expect(await t.withIdentity({ subject: ids.ownerSub }).run((ctx) => viewerOf(ctx))).toEqual({ kind: "nobody" });
  const v = await t.withIdentity({ subject: ids.mayaSub }).run((ctx) => viewerOf(ctx));
  expect(v.kind === "nobody" || (v as { businessId: unknown }).businessId === null).toBe(true); // a client of no business
  expect(await t.query(internal.business.selfTest, {})).toMatchObject({ owners: 0, clients: 0, accountsWithout: 2, ok: false });
});
