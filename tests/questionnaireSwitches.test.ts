// @vitest-environment node
// The proposal questionnaire for a teammate (Dec 22): it opens with Docs alone, and says no more than their switches allow.
//   QS-1 who it can be for comes with Clients and leads (no Payments needed), and only this business's
//   QS-3 who it's for is picked with Clients and leads; with Docs alone the pick stays, and the proposal can still be finished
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
  for (const as of [w.t, w.maya]) await expect((as as typeof docs).query(api.proposals.questionnaire, { picker: true })).rejects.toThrow(); // nobody, and a client
  const theirs = JSON.stringify(await who(w.boss));
  for (const x of owners) expect(theirs).not.toContain(x.key);
});

test("QS-2 what the rates suggested", async () => {
  const w = await world();
  const [docs, clients, value, rates] = [await member(w, "pat", ["docs"]), await member(w, "kim", ["docs", "clients"]), await member(w, "lee", ["docs", "value"]), await member(w, "sky", ["docs", "clients", "value"])];
  const id = await w.heston.mutation(api.proposals.startQuestionnaire, {}) as Id<"proposals">;
  const shoot = { id: "auto-shoot", description: "Shooting · 4 days", qty: 1, unitCents: 600_000, suggestedCents: 640_000, note: "4 shoot days × 10 h × your Shooting rate", auto: "shoot" };
  await w.heston.mutation(api.proposals.saveAnswers, { proposalId: id, answers: { days: 4, __lines: [shoot] } });
  await docs.mutation(api.proposals.saveAnswers, { proposalId: id, answers: { days: 5, __hand: true, __lines: [{ ...shoot, suggestedCents: 1, note: "x" }] } });
  expect((await w.heston.query(api.proposals.get, { proposalId: id })).answers).toEqual({ days: 5, __lines: [shoot] }); // lines untouched: not by hand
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
  expect((await w.heston.query(api.proposals.get, { proposalId: id })).answers.__hand).toBe(true); // so suggestions don't go in on top
  // Someone who may see the rates saves them as they are.
  await rates.mutation(api.proposals.saveAnswers, { proposalId: id, answers: { days: 4, __lines: [{ ...shoot, suggestedCents: 650_000 }] } });
  expect(await lines(w.heston)).toEqual([{ ...shoot, suggestedCents: 650_000 }]);
  // Docs alone goes all the way through with no client.
  await docs.mutation(api.proposals.saveAnswers, { proposalId: id, answers: { client: { mode: "none", company: "", name: "", email: "" }, title: "Harbor film", type: "Brand film", scope: "One day.", days: 4, __lines: [plain] } });
  await docs.mutation(api.proposals.finish, { proposalId: id, how: "self" });
  expect(await docs.query(api.proposals.get, { proposalId: id })).toMatchObject({ filling: false, title: "Harbor film" });
});

test("QS-3 who it's for", async () => {
  const w = await world();
  const docs = await member(w, "pat", ["docs"]);
  const rest = { title: "Harbor film", type: "Brand film", scope: "One day.", days: 1, __lines: [] };
  const harbor = { mode: "existing", clientId: w.harbor, company: "Harbor Coffee", name: "Maya Brooks", email: "maya@x.example" };
  const start = async (client?: unknown) => {
    const id = await w.heston.mutation(api.proposals.startQuestionnaire, {}) as Id<"proposals">;
    if (client) await w.heston.mutation(api.proposals.saveAnswers, { proposalId: id, answers: { client } });
    return id;
  };
  const save = (id: string, client: unknown, more = {}) => docs.mutation(api.proposals.saveAnswers, { proposalId: id, answers: { ...rest, client, ...more } });
  const answer = async (id: string) => (await w.heston.query(api.proposals.get, { proposalId: id })).answers;
  const none = { mode: "none", company: "", name: "", email: "" };
  // The owner picked Harbor in the page: it can't be changed, and the teammate finishes it for Harbor.
  const a = await start(harbor);
  await save(a, none);
  expect((await answer(a)).client).toEqual(harbor);
  await docs.mutation(api.proposals.finish, { proposalId: a, how: "self" });
  expect((await w.heston.query(api.proposals.get, { proposalId: a })).client.name).toBe("Harbor Coffee");
  // Nobody picked: theirs doesn't count, however it's sent; "No client yet" does.
  const b = await start({ mode: "existing", company: "", name: "", email: "" }); // the owner opened the list and left it
  await save(b, harbor, { __for: { clientId: w.harbor } });
  expect(await answer(b)).toMatchObject({ client: { company: "" } });
  expect((await answer(b)).__for).toEqual({});
  await expect(docs.mutation(api.proposals.finish, { proposalId: b, how: "self" })).rejects.toThrow();
  await save(b, none);
  await docs.mutation(api.proposals.finish, { proposalId: b, how: "self" });
  expect((await w.heston.query(api.proposals.get, { proposalId: b })).client).toBeNull();
  // An answer that was there before the pick was recorded (or got in another way) is still refused.
  const c = await start();
  await w.t.run((ctx) => ctx.db.patch(c, { answers: { ...rest, client: harbor } }));
  await expect(docs.mutation(api.proposals.finish, { proposalId: c, how: "self" })).rejects.toThrow(/Not allowed. Someone with Clients and leads/);
  // A new lead the owner typed is made by someone who may.
  const d = await start({ mode: "new", saveAs: "lead", company: "New Co", name: "Ann", email: "ann@x.example" });
  await save(d, none);
  await expect(docs.mutation(api.proposals.finish, { proposalId: d, how: "self" })).rejects.toThrow(/Not allowed. This adds a new client or lead/);
  await w.heston.mutation(api.proposals.finish, { proposalId: d, how: "self" });
  expect((await w.heston.query(api.proposals.get, { proposalId: d })).deal).toBeTruthy();
});
