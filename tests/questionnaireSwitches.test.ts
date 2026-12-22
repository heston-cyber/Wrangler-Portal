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
  const save = (id: string, client: unknown) => docs.mutation(api.proposals.saveAnswers, { proposalId: id, answers: { ...rest, client } });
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
  await save(b, harbor);
  expect(await answer(b)).toMatchObject({ client: { company: "" } });
  await expect(docs.mutation(api.proposals.finish, { proposalId: b, how: "self" })).rejects.toThrow();
  await save(b, none);
  await docs.mutation(api.proposals.finish, { proposalId: b, how: "self" });
  expect((await w.heston.query(api.proposals.get, { proposalId: b })).client).toBeNull();
  // An answer that got in another way is refused, and the owner's page saving it back unchanged doesn't make it a pick.
  const c = await start();
  await w.t.run((ctx) => ctx.db.patch(c, { answers: { ...rest, client: harbor } }));
  await expect(docs.mutation(api.proposals.finish, { proposalId: c, how: "self" })).rejects.toThrow(/Not allowed. Someone with Clients and leads/);
  await w.heston.mutation(api.proposals.saveAnswers, { proposalId: c, answers: { ...rest, days: 2, client: harbor } });
  await expect(docs.mutation(api.proposals.finish, { proposalId: c, how: "self" })).rejects.toThrow(/Not allowed. Someone with Clients and leads/);
  // A new lead the owner typed is made by someone who may.
  const d = await start({ mode: "new", saveAs: "lead", company: "New Co", name: "Ann", email: "ann@x.example" });
  await save(d, none);
  await expect(docs.mutation(api.proposals.finish, { proposalId: d, how: "self" })).rejects.toThrow(/Not allowed. This adds a new client or lead/);
  await w.heston.mutation(api.proposals.finish, { proposalId: d, how: "self" });
  expect((await w.heston.query(api.proposals.get, { proposalId: d })).deal).toBeTruthy();
});

test("QS-4 the pick follows the last person who may pick", async () => {
  const w = await world();
  const docs = await member(w, "pat", ["docs"]), both = await member(w, "kim", ["docs", "clients"]);
  const other = await w.t.run((ctx) => ctx.db.insert("clients", { businessId: w.A, name: "Other Co", createdAt: 0 }));
  const rest = { title: "Film", type: "Brand film", scope: "One day.", days: 1, colors: ["#1F4E79"], __lines: [] };
  const harbor = { mode: "existing", clientId: w.harbor, company: "Harbor Coffee", name: "Maya Brooks", email: "maya@x.example" };
  const row = (id: Id<"proposals">) => w.t.run((ctx) => ctx.db.get(id));
  const kit = () => w.t.run(async (ctx) => (await ctx.db.get(w.harbor))!.brandKit ?? null);
  // Moved to another client after it was finished: a teammate's edit can't take it back.
  const a = await w.heston.mutation(api.proposals.startQuestionnaire, {}) as Id<"proposals">;
  await both.mutation(api.proposals.saveAnswers, { proposalId: a, answers: { ...rest, colors: [], client: harbor } }); // Clients without the rates can pick
  expect((await row(a))!.clientId).toBe(w.harbor);
  await docs.mutation(api.proposals.finish, { proposalId: a, how: "self" });
  await w.t.run((ctx) => ctx.db.patch(a, { clientId: other })); // what Move does
  const now = (await w.heston.query(api.proposals.get, { proposalId: a })).answers;
  await w.heston.mutation(api.proposals.saveAnswers, { proposalId: a, answers: { ...now, days: 3 } });
  await docs.mutation(api.proposals.saveAnswers, { proposalId: a, answers: { ...now, scope: "Two days." } });
  await expect(docs.mutation(api.proposals.finish, { proposalId: a, how: "self" })).rejects.toThrow(/Not allowed/);
  expect((await row(a))!.clientId).toBe(other);
  // Started from Harbor's page, then changed: it's for whoever was picked, and Harbor's brand kit isn't touched.
  const before = await kit();
  const change = async (client: unknown) => {
    const id = await w.heston.mutation(api.proposals.startQuestionnaire, { clientId: w.harbor }) as Id<"proposals">;
    await w.heston.mutation(api.proposals.saveAnswers, { proposalId: id, answers: { ...rest, client } });
    await w.heston.mutation(api.proposals.finish, { proposalId: id, how: "self" });
    return (await w.heston.query(api.proposals.get, { proposalId: id }));
  };
  expect((await change({ mode: "none", company: "", name: "", email: "" })).client).toBeNull();
  expect((await change({ mode: "new", saveAs: "company", company: "New Co", name: "Ann", email: "ann@x.example" })).client.name).toBe("New Co");
  const lead = await change({ mode: "new", saveAs: "lead", company: "Lead Co", name: "Bo", email: "bo@x.example" });
  expect(lead).toMatchObject({ client: null, deal: { stage: "lead" } });
  expect(await kit()).toEqual(before);
});

test("QS-5 the client question can't be swapped, and a finished proposal changes client only when it's finished again", async () => {
  const w = await world();
  const docs = await member(w, "pat", ["docs"]);
  const other = await w.t.run((ctx) => ctx.db.insert("clients", { businessId: w.A, name: "Other Co", createdAt: 0 }));
  const lead = await w.t.run((ctx) => ctx.db.insert("deals", { businessId: w.A, title: "Harbor job", clientId: w.harbor, stage: "lead", source: "hand", history: [], createdAt: 0, updatedAt: 0 }));
  const rest = { title: "Film", type: "Brand film", scope: "One day.", days: 1, __lines: [] };
  const harbor = { mode: "existing", clientId: w.harbor, company: "Harbor Coffee", name: "Maya Brooks", email: "maya@x.example" };
  const otherCo = { mode: "existing", clientId: other, company: "Other Co", name: "Bo", email: "bo@x.example" };
  const row = async (id: string) => (await w.t.run((ctx) => ctx.db.get(id as Id<"proposals">)))!;
  const answers = async (id: string) => (await w.heston.query(api.proposals.get, { proposalId: id })).answers;
  const save = (as: typeof docs, id: string, a: unknown) => as.mutation(api.proposals.saveAnswers, { proposalId: id, answers: a });

  // A teammate renames the client question to a key they filled in earlier, or adds a second one: it's still "client".
  const qn = (await w.heston.query(api.proposals.questionnaire, {})).questionnaire;
  const renamed = JSON.parse(JSON.stringify(qn).replace('"id":"client","label"', '"id":"x1","label"'));
  renamed.steps[1].questions.unshift({ id: "client", label: "Name", type: "short" }, { id: "x2", label: "Client", type: "client", bind: "client" });
  const a = await w.heston.mutation(api.proposals.startQuestionnaire, {}) as Id<"proposals">;
  await save(docs, a, { ...rest, x1: harbor, x2: harbor, client: harbor });
  expect((await answers(a)).client).toBeUndefined();
  await docs.mutation(api.proposals.saveQuestionnaire, { questionnaire: renamed });
  const qs = (await w.heston.query(api.proposals.questionnaire, {})).questionnaire.steps.flatMap((s: { questions: unknown[] }) => s.questions) as Array<{ id: string; type: string; bind?: string }>;
  expect(qs.filter((x) => x.bind === "client" || x.type === "client" || x.id === "client")).toEqual([expect.objectContaining({ id: "client", type: "client", bind: "client" })]);
  await save(w.heston, a, { ...(await answers(a)), days: 2 }); // the owner's page saving by itself
  expect((await row(a)).clientId).toBeUndefined();
  await expect(docs.mutation(api.proposals.finish, { proposalId: a, how: "self" })).rejects.toThrow();
  await w.heston.mutation(api.proposals.resetQuestionnaire, {});

  // Someone else at the same company: the lead it came from stays. A made-up client id next to a real lead isn't written.
  const b = await w.heston.mutation(api.proposals.startQuestionnaire, { dealId: lead }) as Id<"proposals">;
  await w.t.run((ctx) => ctx.db.patch(b, { clientId: w.harbor }));
  await save(w.heston, b, { ...rest, client: { ...harbor, name: "Jo", email: "jo@x.example" } });
  expect(await row(b)).toMatchObject({ clientId: w.harbor, dealId: lead });
  const gone = await w.t.run(async (ctx) => { const id = await ctx.db.insert("clients", { businessId: w.A, name: "Gone", createdAt: 0 }); await ctx.db.delete(id); return id; });
  await save(w.heston, b, { ...rest, client: { ...harbor, clientId: gone, dealId: lead } });
  expect(await row(b)).toMatchObject({ dealId: lead });
  expect((await row(b)).clientId).toBeUndefined();

  // The lead has since become Harbor (its first estimate does that), and the owner picks Harbor; clearing the picker first loses nothing.
  const d = await w.heston.mutation(api.proposals.startQuestionnaire, { dealId: lead }) as Id<"proposals">;
  await save(w.heston, d, { ...rest, client: { mode: "existing", company: "", name: "", email: "" } });
  await save(w.heston, d, { ...rest, client: harbor });
  await w.heston.mutation(api.proposals.finish, { proposalId: d, how: "self" });
  expect(await row(d)).toMatchObject({ clientId: w.harbor, dealId: lead });

  // Finished for Harbor, then edited to Other Co: nothing moves until the owner finishes; a teammate can't finish that change.
  const c = await w.heston.mutation(api.proposals.startQuestionnaire, { dealId: lead }) as Id<"proposals">;
  await save(w.heston, c, { ...rest, client: harbor });
  await w.heston.mutation(api.proposals.finish, { proposalId: c, how: "self" });
  await save(w.heston, c, { ...rest, client: otherCo });
  expect((await row(c)).clientId).toBe(w.harbor);
  await expect(docs.mutation(api.proposals.finish, { proposalId: c, how: "self" })).rejects.toThrow(/Not allowed/);
  await w.heston.mutation(api.proposals.finish, { proposalId: c, how: "self" });
  expect((await row(c)).clientId).toBe(other);
  expect((await row(c)).dealId).toBeUndefined();
});

test("QS-6 one client's brand answers don't show up in the next empty kit", async () => {
  const w = await world();
  const other = await w.t.run((ctx) => ctx.db.insert("clients", { businessId: w.A, name: "Other Co", createdAt: 0 }));
  const go = async (clientId: string, company: string, extra: object) => {
    const id = await w.heston.mutation(api.proposals.startQuestionnaire, {}) as Id<"proposals">;
    await w.heston.mutation(api.proposals.saveAnswers, { proposalId: id, answers: { title: "Film", type: "Brand film", scope: "One day.", days: 1, __lines: [], ...extra, client: { mode: "existing", clientId, company, name: "Ann", email: "ann@x.example" } } });
    await w.heston.mutation(api.proposals.finish, { proposalId: id, how: "self" });
    return w.t.run(async (ctx) => ((await ctx.db.get(clientId as Id<"clients">))!.brandKit as { colors: unknown[] }).colors);
  };
  expect(await go(w.harbor, "Harbor Coffee", { colors: ["#1F4E79"] })).toHaveLength(1);
  expect(await go(other, "Other Co", {})).toEqual([]);
});
