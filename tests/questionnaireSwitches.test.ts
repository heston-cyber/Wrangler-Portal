// @vitest-environment node
// The proposal questionnaire for a teammate (Dec 22): it opens with Docs alone, and says no more than their switches allow.
//   QS-1 who it can be for comes with Clients and leads (no Payments needed), and only this business's
//   QS-2 what the rates suggested stays out of the answers without the switches Pricing asks for, and saving keeps it
import { expect, test } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { world } from "./payHarness";

const api = anyApi;
type W = Awaited<ReturnType<typeof world>>;
const member = async (w: W, name: string, on: string[]) => w.t.withIdentity({ subject: await w.t.run(async (ctx) => {
  const email = `${name}@x.example`, u = await ctx.db.insert("users", { email, name, role: "team", emailVerificationTime: 0 });
  await ctx.db.insert("memberships", { businessId: w.A, email, userId: u, role: "team", teamRole: "producer", perms: Object.fromEntries(on.map((p) => [p, true])), createdAt: 1 } as never);
  return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`;
}) });

test("QS-1 the client list", async () => {
  const w = await world();
  await w.t.run((ctx) => ctx.db.insert("deals", { businessId: w.A, title: "Lead", stage: "lead", source: "hand", lead: { name: "Jane", email: "jane@x.example", fields: [], at: 0 }, history: [], createdAt: 0, updatedAt: 0 } as never));
  const docs = await member(w, "pat", ["docs"]), both = await member(w, "kim", ["docs", "clients"]);
  const who = async (as: typeof docs, picker = true) => (await as.query(api.proposals.questionnaire, { picker })).who;
  expect(await who(docs)).toBeNull();
  expect(await who(both, false)).toBeNull(); // only the page that shows the picker asks for it
  const owners = await who(w.heston);
  expect(owners.map((x: { name: string }) => x.name)).toEqual(expect.arrayContaining(["Maya Brooks", "Jane"]));
  expect(await who(both)).toEqual(owners);
  expect((await w.heston.query(api.quotes.options, {})).who).toEqual(owners); // the quotes' picker still has the same list
  const theirs = JSON.stringify(await who(w.boss));
  for (const x of owners) expect(theirs).not.toContain(x.key);
});

test("QS-2 what the rates suggested", async () => {
  const w = await world();
  const [docs, clients, value, rates] = [await member(w, "pat", ["docs"]), await member(w, "kim", ["docs", "clients"]), await member(w, "lee", ["docs", "value"]), await member(w, "sky", ["docs", "clients", "value"])];
  const id = await w.heston.mutation(api.proposals.startQuestionnaire, {}) as Id<"proposals">;
  const shoot = { id: "auto-shoot", description: "Shooting · 4 days", qty: 1, unitCents: 600_000, suggestedCents: 640_000, note: "4 shoot days × 10 h × your Shooting rate", auto: "shoot" };
  await w.heston.mutation(api.proposals.saveAnswers, { proposalId: id, answers: { days: 4, __lines: [shoot] } });
  const lines = async (as: typeof docs) => (await as.query(api.proposals.get, { proposalId: id })).answers.__lines;
  const { suggestedCents: _s, note: _n, ...plain } = shoot;
  for (const as of [docs, clients, value]) {
    await expect(as.query(api.crm.rates, {})).rejects.toThrow(/Not allowed/); // the same people Pricing refuses
    expect(await lines(as)).toEqual([plain]);
  }
  expect(await lines(rates)).toEqual([shoot]);
  // Their save changes the price and adds a line; the suggestion under it stays, and theirs can't carry a made-up one.
  await docs.mutation(api.proposals.saveAnswers, { proposalId: id, answers: { days: 4, __lines: [{ ...plain, unitCents: 500_000, suggestedCents: 1, note: "made up" }, { id: "x", description: "Drone", qty: 1, unitCents: 90_000, suggestedCents: 2, note: "made up" }] } });
  expect(await lines(w.heston)).toEqual([{ ...shoot, unitCents: 500_000 }, { id: "x", description: "Drone", qty: 1, unitCents: 90_000 }]);
  // Someone who may see the rates saves them as they are.
  await rates.mutation(api.proposals.saveAnswers, { proposalId: id, answers: { days: 4, __lines: [{ ...shoot, suggestedCents: 650_000 }] } });
  expect(await lines(w.heston)).toEqual([{ ...shoot, suggestedCents: 650_000 }]);
  // Docs alone goes all the way through with no client.
  await docs.mutation(api.proposals.saveAnswers, { proposalId: id, answers: { client: { mode: "none", company: "", name: "", email: "" }, title: "Harbor film", type: "Brand film", scope: "One day.", days: 4, __lines: [plain] } });
  await docs.mutation(api.proposals.finish, { proposalId: id, how: "self" });
  expect(await docs.query(api.proposals.get, { proposalId: id })).toMatchObject({ filling: false, title: "Harbor film" });
});
