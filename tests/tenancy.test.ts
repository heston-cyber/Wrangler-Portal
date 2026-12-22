// Wrangler Portal, Phase 0.5d step 2 (Oct 28): every table is classified; new records get their business; the
// tagging migration fills in existing records once and leaves Wrangler Sign's audit trail alone.
import { convexTest } from "convex-test";
import { beforeAll, expect, test } from "vitest";
import { anyApi } from "convex/server";
import { readFileSync } from "node:fs";
import schema from "../convex/schema";
import type { Id } from "../convex/_generated/dataModel";
import { BUSINESS_TABLES, GLOBAL_TABLES, INHERITED_TABLES } from "../convex/lib/tenancy";
import { appendEvent, eventsOf, verifyChain } from "../convex/lib/wsAudit";

const modules = import.meta.glob("../convex/**/*.ts");
const api = anyApi;
const internal = anyApi;

beforeAll(() => { process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com"; });

test("every table is classified once, and every business table has a businessId field", () => {
  const src = readFileSync("convex/schema.ts", "utf8");
  const tables = [...src.matchAll(/^ {2}(\w+): defineTable\(\{/gm)].map((m) => m[1]);
  const classified = [...BUSINESS_TABLES, ...GLOBAL_TABLES, ...INHERITED_TABLES];
  expect([...classified].sort()).toEqual([...tables].sort());
  expect(new Set(classified).size).toBe(classified.length);
  for (const t of BUSINESS_TABLES) {
    const block = src.slice(src.indexOf(`  ${t}: defineTable({`)).split(/\n {2}\w+: defineTable\(/)[0];
    expect(block, t).toContain('businessId: v.optional(v.id("businesses"))');
  }
});

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const owner = await ctx.db.insert("users", { email: "heston@wranglerproductions.com", name: "Heston", role: "owner" });
    const sess = `${owner}|${await ctx.db.insert("authSessions", { userId: owner, expirationTime: Date.now() + 3_600_000 })}`;
    return { owner, sess };
  });
  return { t, ids };
}

test("a record made through the app gets the default business, even before bootstrap ran", async () => {
  const { t, ids } = await setup();
  const me = t.withIdentity({ subject: ids.sess });
  const projectId = await me.mutation(api.library.createProject, { name: "Harbor Coffee Launch", client: "Harbor Coffee" });
  const { inviteId } = await me.mutation(api.clients.invite, { email: "maya@harbor.example" });
  const got = await t.run(async (ctx) => ({
    biz: (await ctx.db.query("businesses").collect()).map((b) => b._id),
    project: await ctx.db.get(projectId as Id<"projects">),
    invite: await ctx.db.get(inviteId as Id<"invites">),
  }));
  expect(got.biz).toHaveLength(1);
  expect(got.project?.businessId).toBe(got.biz[0]);
  expect(got.invite?.businessId).toBe(got.biz[0]);
});

test("MT1: a record with no business belongs to nobody: the server refuses to write one, and the self-test counts any left", async () => {
  process.env.MT1_NO_SHIM = "1";
  try {
    const { t } = await setup();
    // An unnamed background write (no login, no business) is refused, and leaves nothing behind.
    await expect(t.run(async (ctx) => {
      const { stampingDb } = await import("../convex/lib/functions");
      await stampingDb(ctx.db as never, async () => null).insert("projects" as never, { name: "Old", createdAt: 1 } as never);
    })).rejects.toThrow(/must belong to a business/);
    // A record written around the server's guard (as a raw import would) is counted, so it can't go unnoticed.
    const ids = await t.run(async (ctx) => {
      const doc = await ctx.db.insert("wsDocuments", { number: 1, title: "Old contract", status: "draft", currentVersion: 1, createdAt: 1, updatedAt: 1 });
      await appendEvent(ctx as never, doc as Id<"wsDocuments">, { kind: "created", actor: "heston" });
      return { doc };
    });
    const r = await t.query(internal.migrations.tagSelfTest, {});
    expect(r.tables.wsDocuments).toEqual({ rows: 1, missing: 1 });
    expect(r.ok).toBe(false);
    // The audit trail is never touched by any of this.
    const events = await t.run(async (ctx) => eventsOf(ctx, ids.doc as Id<"wsDocuments">));
    expect(await verifyChain(events)).toEqual({ ok: true, count: 1 });
  } finally { delete process.env.MT1_NO_SHIM; }
});
