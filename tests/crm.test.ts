// Phase 3 (Oct 31): the CRM. T3.1 website leads, T3.2 a card through every stage on events, T3.4 totals, T3.5 clients
// see nothing (also covered by the access matrix and the isolation test).
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { fakeStripe, sent, world } from "./payHarness";
import { webflowSignatureOk, looksLikeSpam } from "../convex/leads";

const api = anyApi;
const internal = anyApi;
const SECRET = "wf_secret";
beforeAll(() => {
  process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
  process.env.SITE_URL = "https://app.wranglerportal.com";
  process.env.WEBFLOW_WEBHOOK_SECRET = SECRET;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function sign(body: string, t = Date.now()) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`${t}:${body}`)))].map((x) => x.toString(16).padStart(2, "0")).join("");
  return { "x-webflow-timestamp": String(t), "x-webflow-signature": sig };
}

describe("T3.1 leads from the website", () => {
  test("a signed submission becomes a Lead card; a forged or stale one is refused; spam is dropped; a double submit is one lead", async () => {
    const w = await world();
    const body = JSON.stringify({ triggerType: "form_submission", payload: { name: "Quote", id: "sub_1", data: { Name: "Dana Fox", Email: "dana@okieroasters.example", Company: "Okie Roasters", Message: "Brand film, 4 days", Budget: "$15k–25k" } } });
    expect((await w.t.fetch("/leads/webflow", { method: "POST", body, headers: { "x-webflow-timestamp": String(Date.now()), "x-webflow-signature": "00" } })).status).toBe(400);
    expect((await w.t.fetch("/leads/webflow", { method: "POST", body, headers: await sign(body, Date.now() - 10 * 60_000) })).status).toBe(400);
    expect((await w.t.fetch("/leads/webflow", { method: "POST", body, headers: await sign(body) })).status).toBe(200);
    expect((await w.t.fetch("/leads/webflow", { method: "POST", body, headers: await sign(body) })).status).toBe(200);
    const spam = JSON.stringify({ triggerType: "form_submission", payload: { data: { Name: "x", Email: "x@y.example", hp: "http://spam.example" } } });
    await w.t.fetch("/leads/webflow", { method: "POST", body: spam, headers: await sign(spam) });
    const b = await w.heston.query(api.crm.board, {});
    expect(b.deals).toEqual([expect.objectContaining({ title: "Okie Roasters", stage: "lead", website: true, company: "Okie Roasters" })]);
    const d = await w.heston.query(api.crm.deal, { dealId: b.deals[0]._id });
    expect(d.lead).toMatchObject({ name: "Dana Fox", email: "dana@okieroasters.example", message: "Brand film, 4 days", fields: [{ label: "Budget", value: "$15k–25k" }] });
    expect(looksLikeSpam({ Email: "no-at-sign" })).toBe("no email");
    expect(await webflowSignatureOk("{}", null, null, SECRET)).toBe(false);
  });

  test("off until the secret is set", async () => {
    const w = await world();
    delete process.env.WEBFLOW_WEBHOOK_SECRET;
    expect((await w.t.fetch("/leads/webflow", { method: "POST", body: "{}" })).status).toBe(404);
    process.env.WEBFLOW_WEBHOOK_SECRET = SECRET;
  });
});

// D56 fix (Heston, Nov 19, 14:40 "onward with your suggestions"; 14:51 after the review: a clash gets a clearly
// different name, and an email on several companies goes to the one they typed). A website lead is filed under an
// existing company only when their email is already one of its people, never by the company's name alone, and no two
// companies ever share a name (several parts of the site pick a company by name).
describe("D56 a lead's company at its first estimate", () => {
  type W = Awaited<ReturnType<typeof world>>;
  const leadDeal = (w: W, name: string, email: string, company: string) =>
    w.t.run((ctx) => ctx.db.insert("deals", { businessId: w.A, title: `${company} website lead`, stage: "lead", source: "website", lead: { name, email, company, fields: [], at: 0 }, history: [], createdAt: 0, updatedAt: 0 } as never)) as Promise<Id<"deals">>;
  const estimate = (w: W, dealId: Id<"deals">) => w.heston.mutation(api.crm.saveEstimate, { dealId, title: "Brand film", scope: "", input: { unit: "days", amount: 1 } });
  const peopleOf = (w: W, clientId: Id<"clients">) =>
    w.t.run(async (ctx) => (await ctx.db.query("clientPeople").withIndex("by_client", (q) => q.eq("clientId", clientId)).collect()).filter((p) => !p.removedAt).map((p) => p.email).sort());
  const companyOf = async (w: W, dealId: Id<"deals">) => (await w.heston.query(api.crm.deal, { dealId })).company as { _id: Id<"clients">; name: string };

  test("T-D56.1 a client's name typed by someone else makes a new, differently named company; they reach nothing of the client", async () => {
    const w = await world();
    process.env.STRIPE_PLATFORM_KEY = "sk_test_platform";
    fakeStripe();
    await sent(w); // Harbor Coffee has a sent invoice
    expect((await w.maya.query(api.invoicePay.mine, {})).length).toBeGreaterThan(0); // its own people do see it
    const before = await peopleOf(w, w.harbor);
    // Sam already has a portal login in this business (another client's person), so a wrong filing would show at once.
    const dealId = await leadDeal(w, "Sam", "sam@elsewhere.example", "Harbor Coffee");
    await estimate(w, dealId);
    const c = await companyOf(w, dealId);
    expect(c._id).not.toBe(w.harbor);
    expect(c.name).toBe("Harbor Coffee (website lead)");
    expect(await peopleOf(w, c._id)).toEqual(["sam@elsewhere.example"]);
    expect(await peopleOf(w, w.harbor)).toEqual(before);
    // What Sam can see: nothing of Harbor Coffee's.
    expect(await w.sam.query(api.invoicePay.mine, {})).toEqual([]);
    expect(JSON.stringify(await w.sam.query(api.projects.mine, {}))).not.toContain("Launch");
    // Picking a company by name reaches the right one for each name (the review's Share scenario).
    const { linkClient } = await import("../convex/lib/functions");
    const ids = await w.t.run(async (ctx) => [await linkClient(ctx.db, w.A, "Harbor Coffee"), await linkClient(ctx.db, w.A, "Harbor Coffee (website lead)")]);
    expect(ids).toEqual([w.harbor, c._id]);
    // A second clash gets its own number.
    const again = await leadDeal(w, "Pat", "pat@elsewhere.example", "  harbor   COFFEE ");
    await estimate(w, again);
    expect((await companyOf(w, again)).name).toBe("harbor COFFEE (website lead 2)");
  });

  test("T-D56.2 a lead whose email is already one of a company's people goes on that company (any case or spaces)", async () => {
    const w = await world();
    const before = await peopleOf(w, w.harbor);
    const dealId = await leadDeal(w, "Maya Brooks", "  Maya@Harbor.EXAMPLE ", "Harbor Coffee Co.");
    await estimate(w, dealId);
    expect((await companyOf(w, dealId))._id).toBe(w.harbor);
    expect(await peopleOf(w, w.harbor)).toEqual(before); // nobody added twice
    expect(await w.t.run(async (ctx) => (await ctx.db.query("clients").collect()).length)).toBe(1);
  });

  test("T-D56.3 a person removed from a company isn't filed back under it", async () => {
    const w = await world();
    await w.t.run(async (ctx) => {
      const jo = (await ctx.db.query("clientPeople").collect()).find((p) => p.email === "jo@harbor.example")!;
      await ctx.db.patch(jo._id, { removedAt: 1 });
    });
    const dealId = await leadDeal(w, "Jo", "jo@harbor.example", "Harbor Coffee");
    await estimate(w, dealId);
    const c = await companyOf(w, dealId);
    expect(c._id).not.toBe(w.harbor);
    expect(c.name).toBe("Harbor Coffee (website lead)");
    expect(await peopleOf(w, w.harbor)).not.toContain("jo@harbor.example");
  });

  test("T-D56.4 an email on more than one company goes to the one they typed; otherwise a new company", async () => {
    const w = await world();
    const roastery = await w.t.run(async (ctx) => {
      const id = await ctx.db.insert("clients", { businessId: w.A, name: "Harbor Roastery", createdAt: 1 });
      await ctx.db.insert("clientPeople", { businessId: w.A, clientId: id, email: "maya@harbor.example", name: "Maya Brooks", role: "signer", createdAt: 1 });
      return id;
    });
    const typed = await leadDeal(w, "Maya Brooks", "maya@harbor.example", "harbor roastery");
    await estimate(w, typed);
    expect((await companyOf(w, typed))._id).toBe(roastery);
    const neither = await leadDeal(w, "Maya Brooks", "maya@harbor.example", "Maya's Side Project");
    await estimate(w, neither);
    const c = await companyOf(w, neither);
    expect([w.harbor, roastery]).not.toContain(c._id);
    expect(c.name).toBe("Maya's Side Project (website lead)"); // every lead-made company is tagged until renamed
  });

  test("T-D56.5 picking a company by name refuses when two share it", async () => {
    const w = await world();
    await w.t.run(async (ctx) => {
      await ctx.db.insert("clients", { businessId: w.A, name: "Twin Co", createdAt: 1 });
      await ctx.db.insert("clients", { businessId: w.A, name: "twin co", createdAt: 2 });
    });
    const { linkClient } = await import("../convex/lib/functions");
    await expect(w.t.run((ctx) => linkClient(ctx.db, w.A, "Twin Co"))).rejects.toThrow(/Two clients are called Twin Co/);
    // The Dropbox sync carries on: a render for "Twin Co" makes its project with no client, not the wrong one (N3).
    const target = await w.t.mutation(internal.dropbox.findOrCreateTarget, { asBusiness: w.A, client: "Twin Co", project: "Spring Promo", video: "Teaser" });
    const p = await w.t.run((ctx) => ctx.db.get(target.projectId));
    expect(p).toMatchObject({ name: "Spring Promo" });
    expect(p!.clientId).toBeUndefined();
  });

  test("T-D56.7 the Dropbox folder sync: a same-named pair stalls nothing; a new folder project takes its client folder's client by id", async () => {
    const w = await world();
    const twins = await w.t.run(async (ctx) => [
      await ctx.db.insert("clients", { businessId: w.A, name: "Twin Co", createdAt: 1 }),
      await ctx.db.insert("clients", { businessId: w.A, name: "Twin Co", createdAt: 2 }),
    ]);
    const f = (path: string) => ({ pathLower: path.toLowerCase(), pathDisplay: path });
    await w.t.mutation(internal.dropbox.recordFolders, { asBusiness: w.A, folders: [f("/Clients/Twin Co"), f("/Clients/Twin Co/Spring Job"), f("/Clients/Harbor Coffee"), f("/Clients/Harbor Coffee/Launch Two")], gone: [] });
    const r = await w.t.run(async (ctx) => ({
      twins: await Promise.all(twins.map((id) => ctx.db.get(id))),
      spring: (await ctx.db.query("projects").collect()).find((p) => p.name === "Spring Job"),
      launch: (await ctx.db.query("projects").collect()).find((p) => p.name === "Launch Two"),
    }));
    expect(r.twins.map((c) => c!.dropboxFolder)).toEqual([undefined, undefined]); // the folder joins neither twin
    expect(r.spring).toBeDefined();
    expect(r.spring!.clientId).toBeUndefined(); // no client rather than the wrong one
    expect(r.launch!.clientId).toBe(w.harbor); // by the client folder's own client
  });

  test("T-D56.8 a Dropbox folder named on a Mac (decomposed accents) joins the existing client instead of making a twin", async () => {
    const w = await world();
    const cafe = await w.heston.mutation(api.library.createClient, { name: "Café Rouge" }); // typed in the browser (NFC)
    const nfd = "Café Rouge"; // the Mac's file name for the same word (NFD)
    const f = (path: string) => ({ pathLower: path.toLowerCase(), pathDisplay: path });
    await w.t.mutation(internal.dropbox.recordFolders, { asBusiness: w.A, folders: [f(`/Clients/${nfd}`), f(`/Clients/${nfd}/Menu Film`)], gone: [] });
    const r = await w.t.run(async (ctx) => ({ clients: (await ctx.db.query("clients").collect()).filter((c) => c.name.normalize("NFC") === "Café Rouge"), menu: (await ctx.db.query("projects").collect()).find((p) => p.name === "Menu Film") }));
    expect(r.clients).toHaveLength(1);
    expect(cafe).toBe("Café Rouge");
    expect(r.menu!.clientId).toBe(r.clients[0]._id);
    // Linking a project by the typed name still works (no twin to refuse).
    await w.heston.mutation(api.library.createProject, { name: "Spring film", client: "Café Rouge" });
    // Review R2: a second, similarly spelled folder doesn't take the client over from its own folder.
    await w.t.mutation(internal.dropbox.recordFolders, { asBusiness: w.A, folders: [f(`/Clients/${nfd}`), f("/Clients/Café  Rouge")], gone: [] });
    const still = await w.t.run((ctx) => ctx.db.get(r.clients[0]._id));
    expect(still!.dropboxFolder).toBe(`/clients/${nfd}`.toLowerCase());
  });

  test("T-D56.6 lookalike names (zero-width characters, Cyrillic letters) count as a clash", async () => {
    const w = await world();
    for (const [i, typed] of ["Harbor\u200B Coffee", "H\u0430rbor Coffee", "Harbor Co\u200Dffee", "Harbor Coffee\u034F", "Harbor Coffee\uFE0F"].entries()) {
      const dealId = await leadDeal(w, `Lookalike ${i}`, `look${i}@elsewhere.example`, typed);
      await estimate(w, dealId);
      const c = await companyOf(w, dealId);
      expect(c._id).not.toBe(w.harbor);
      expect(c.name).toMatch(/\(website lead( \d)?\)$/);
    }
  });
});

// Nov 19 (Heston, "take care of them"): Clients › the company › Rename takes a website lead's "(website lead)" tag off.
describe("Renaming a client", () => {
  test("its people, projects, shares and invoices stay with it; a taken or lookalike name is refused; a Dropbox client renames by its folder", async () => {
    const w = await world();
    const dealId = await w.t.run((ctx) => ctx.db.insert("deals", { businessId: w.A, title: "Lead", stage: "lead", source: "website", lead: { name: "Dana Fox", email: "dana@okie.example", company: "Okie Roasters", fields: [], at: 0 }, history: [], createdAt: 0, updatedAt: 0 } as never)) as Id<"deals">;
    await w.heston.mutation(api.crm.saveEstimate, { dealId, title: "Brand film", scope: "", input: { unit: "days", amount: 1 } });
    const c = (await w.heston.query(api.crm.deal, { dealId })).company as { _id: Id<"clients">; name: string };
    expect(c.name).toBe("Okie Roasters (website lead)");
    // Review L3: the tag is Heston's note: a contract from the estimate carries the plain name.
    const estimateId = (await w.heston.query(api.crm.deal, { dealId })).estimates[0]._id;
    expect((await w.heston.query(internal.crm.contractTarget, { estimateId })).company).toBe("Okie Roasters");
    const pid = await w.heston.mutation(api.library.createProject, { name: "Spring film", client: "Okie Roasters (website lead)" }) as Id<"projects">;
    expect(await w.heston.mutation(api.library.renameClient, { clientId: c._id, name: "  Okie   Roasters " })).toBe("Okie Roasters");
    const after = await w.t.run(async (ctx) => ({ client: (await ctx.db.get(c._id))!, project: (await ctx.db.get(pid))!, people: (await ctx.db.query("clientPeople").collect()).filter((p) => p.clientId === c._id).map((p) => p.email) }));
    expect(after.client.name).toBe("Okie Roasters");
    expect(after.project).toMatchObject({ client: "Okie Roasters", clientId: c._id });
    expect(after.people).toEqual(["dana@okie.example"]);
    // Taken names are refused, lookalikes included; Harbor Coffee keeps its own.
    for (const taken of ["Harbor Coffee", "harbor  coffee", "Hаrbor Coffee", "Harbor​ Coffee"]) {
      await expect(w.heston.mutation(api.library.renameClient, { clientId: c._id, name: taken })).rejects.toThrow(/already a client called/);
    }
    // A client that follows a Dropbox folder is renamed there (with "Folders follow the portal" on, Dec 9, it's renamed
    // here and the folder follows: tests/dropboxOut.test.ts R4.2).
    await w.t.run((ctx) => ctx.db.patch(w.harbor, { dropboxFolder: "/clients/harbor coffee" } as never));
    await expect(w.heston.mutation(api.library.renameClient, { clientId: w.harbor, name: "Harbor & Co" })).rejects.toThrow(/Dropbox/);
    // A client can't rename their company this way; another business's owner can't see it.
    await expect(w.maya.mutation(api.library.renameClient, { clientId: c._id, name: "Mine now" })).rejects.toThrow();
    await expect(w.boss.mutation(api.library.renameClient, { clientId: c._id, name: "Mine now" })).rejects.toThrow(/isn't here/);
  });
});

// Nov 19 (Heston, "take care of them"): the website form's email isn't checked, so a lead using a client person's
// email is marked Unconfirmed, and its phone and message never become the client's.
describe("Unconfirmed website leads", () => {
  test("a lead with a client person's email is Unconfirmed on the board and the deal; a new email isn't; nothing is copied onto the client", async () => {
    const w = await world();
    const post = async (data: Record<string, string>) => {
      const body = JSON.stringify({ triggerType: "form_submission", payload: { data } });
      await w.t.fetch("/leads/webflow", { method: "POST", body, headers: await sign(body) });
    };
    await post({ Name: "Maya Brooks", Email: "Maya@Harbor.example", Company: "Harbor Coffee", Phone: "555-0199", Message: "New number, call me about the deposit" });
    await post({ Name: "New Person", Email: "new@person.example", Company: "Fresh Co" });
    const board = (await w.heston.query(api.crm.board, {})).deals as Array<{ _id: Id<"deals">; company: string; unconfirmed: boolean }>;
    const maya = board.find((d) => d.company === "Harbor Coffee")!, fresh = board.find((d) => d.company === "Fresh Co")!;
    expect([maya.unconfirmed, fresh.unconfirmed]).toEqual([true, false]);
    expect((await w.heston.query(api.crm.deal, { dealId: maya._id })).unconfirmed).toBe(true);
    // Filed under Harbor Coffee by the email (D56), the client's person keeps their own details.
    await w.heston.mutation(api.crm.saveEstimate, { dealId: maya._id, title: "Promo", scope: "", input: { unit: "days", amount: 1 } });
    const person = await w.t.run(async (ctx) => (await ctx.db.query("clientPeople").collect()).find((p) => p.email === "maya@harbor.example")!);
    expect(JSON.stringify(person)).not.toMatch(/555-0199|deposit/);
    // A brand-new lead stays confirmed even after it becomes its own company's person.
    await w.heston.mutation(api.crm.saveEstimate, { dealId: fresh._id, title: "Intro", scope: "", input: { unit: "days", amount: 1 } });
    expect((await w.heston.query(api.crm.deal, { dealId: fresh._id })).unconfirmed).toBe(false);
  });
});

describe("T3.2 a card moves on events (forward only, D60)", () => {
  test("estimate (D56 makes the company and contact) → contract sent → signed → in production → delivered → paid; a hand move stays until a later event", async () => {
    const w = await world();
    const body = JSON.stringify({ triggerType: "form_submission", payload: { data: { Name: "Dana Fox", Email: "dana@okieroasters.example", Company: "Okie Roasters" } } });
    await w.t.fetch("/leads/webflow", { method: "POST", body, headers: await sign(body) });
    const dealId = (await w.heston.query(api.crm.board, {})).deals[0]._id as Id<"deals">;
    const estimateId = await w.heston.mutation(api.crm.saveEstimate, { dealId, title: "Brand film", scope: "4 shoot days", input: { unit: "days", amount: 4, travelOver: true, travelDays: 1 } });
    let d = await w.heston.query(api.crm.deal, { dealId });
    expect(d).toMatchObject({ stage: "quoted", valueCents: 1_987_500, company: { name: "Okie Roasters (website lead)" } });
    const est = await w.heston.query(api.crm.getEstimate, { estimateId });
    expect(est.result).toMatchObject({ priceCents: 1_987_500, netCents: 961_500, reserveCents: 240_375 });
    // Link the deal to a document and a project, as the contract draft and the project would.
    const { docId, projectId } = await w.t.run(async (ctx) => {
      const docId = await ctx.db.insert("wsDocuments", { businessId: w.A, number: 30, title: "Service Agreement", status: "approved", currentVersion: 1, createdAt: 0, updatedAt: 0 });
      await ctx.db.patch(dealId, { documentId: docId, projectId: w.p });
      return { docId, projectId: w.p };
    });
    const { crmDocument, crmProject } = await import("../convex/crm");
    const step = (f: (ctx: never) => Promise<void>) => w.t.run(async (ctx) => { await f(ctx as never); });
    await step((ctx) => crmDocument(ctx, docId, "contract_sent", "sent"));
    await step((ctx) => crmDocument(ctx, docId, "signed", "signed"));
    expect((await w.heston.query(api.crm.deal, { dealId })).stage).toBe("signed");
    await w.heston.mutation(api.crm.moveDeal, { dealId, stage: "delivered" }); // by hand, ahead
    await step((ctx) => crmDocument(ctx, docId, "signed", "signed again")); // an earlier stage's event doesn't pull it back
    expect((await w.heston.query(api.crm.deal, { dealId })).stage).toBe("delivered");
    await w.heston.mutation(api.crm.moveDeal, { dealId, stage: "quoted" }); // by hand, backwards: it stays until a later event
    expect((await w.heston.query(api.crm.deal, { dealId })).stage).toBe("quoted");
    await w.heston.mutation(api.projects.setStage, { projectId, stage: "production", post: false });
    expect((await w.heston.query(api.crm.deal, { dealId })).stage).toBe("in_production");
    await step((ctx) => crmProject(ctx, projectId, "delivered", "files"));
    await step((ctx) => crmProject(ctx, projectId, "paid", "final paid"));
    d = await w.heston.query(api.crm.deal, { dealId });
    expect(d.stage).toBe("paid");
  });
});

describe("T3.4 totals, follow-ups, the ledger; T3.5 clients see none of it", () => {
  test("company totals from the invoices; follow-ups due; ledger actual vs estimate; client refused everywhere", async () => {
    const w = await world();
    await w.t.run(async (ctx) => {
      const base = { businessId: w.A, clientId: w.harbor, kind: "other" as const, title: "T", billTo: { name: "M", email: "maya@harbor.example" }, lines: [], dueDate: "2030-01-01", history: [], createdAt: 0, updatedAt: 0 };
      await ctx.db.insert("invoices", { ...base, status: "paid", totalCents: 300000, amountPaidCents: 300000, amountRemainingCents: 0 });
      await ctx.db.insert("invoices", { ...base, status: "open", totalCents: 900000, amountPaidCents: 100000, amountRemainingCents: 800000 });
      await ctx.db.insert("invoices", { ...base, status: "draft", totalCents: 50000, amountPaidCents: 0, amountRemainingCents: 50000 });
    });
    expect(await w.heston.query(api.crm.company, { clientId: w.harbor })).toMatchObject({ billedCents: 1_200_000, paidCents: 400_000, outstandingCents: 800_000 });
    await w.heston.mutation(api.crm.addFollowUp, { who: "Maya", about: "Check in on v2", due: "2020-01-01", clientId: w.harbor });
    expect(await w.heston.query(api.crm.due, {})).toEqual([expect.objectContaining({ who: "Maya", overdue: true })]);
    await w.heston.mutation(api.crm.saveEstimate, { clientId: w.harbor, projectId: w.p, title: "Launch", scope: "", input: { unit: "days", amount: 4 } });
    await w.heston.mutation(api.crm.logEntry, { projectId: w.p, kind: "hours", workId: "shooting", hours: 30, date: "2026-10-31" });
    await w.heston.mutation(api.crm.logEntry, { projectId: w.p, kind: "hours", workId: "editing", hours: 70, date: "2026-10-31" });
    await w.heston.mutation(api.crm.logEntry, { projectId: w.p, kind: "cost", cents: 25000, note: "Drone", date: "2026-10-31" });
    const l = await w.heston.query(api.crm.ledger, { projectId: w.p });
    // Actual: 30 × $125 + 70 × $90 + $250 = $3,750 + $6,300 + $250 = $10,300 against $19,200.
    expect(l.estimate.priceCents).toBe(1_920_000);
    expect(l.actual).toMatchObject({ expenseCents: 1_030_000, netCents: 890_000, reserveCents: 222_500, ownerCents: 667_500 });
    await expect(w.maya.query(api.crm.board, {})).rejects.toThrow();
    await expect(w.maya.query(api.crm.ledger, { projectId: w.p })).rejects.toThrow();
    await expect(w.maya.query(api.crm.company, { clientId: w.harbor })).rejects.toThrow();
    // Another business's owner sees only their own (empty) pipeline, and none of this business's projects.
    expect((await w.boss.query(api.crm.board, {})).deals).toEqual([]);
    expect(await w.boss.query(api.crm.ledger, { projectId: w.p })).toBeNull();
    expect(await w.boss.query(api.crm.company, { clientId: w.harbor })).toBeNull();
  });
});

describe("Phase 3 screens' extras (Oct 31)", () => {
  test("a card linked to its project moves with it; day-before reminders; per-kind actuals at the picked cost; billed price; export all", async () => {
    const w = await world();
    const dealId = await w.heston.mutation(api.crm.addDeal, { title: "Launch", clientId: w.harbor });
    await w.heston.mutation(api.crm.saveEstimate, { dealId, title: "Launch", scope: "", input: { unit: "days", amount: 4 } });
    await w.heston.mutation(api.crm.linkProject, { dealId, projectId: w.p });
    expect((await w.heston.query(api.crm.deal, { dealId })).projectId).toBe(w.p);
    await w.heston.mutation(api.projects.setStage, { projectId: w.p, stage: "production", post: false });
    expect((await w.heston.query(api.crm.deal, { dealId })).stage).toBe("in_production");
    // The estimate now belongs to the project, so the ledger compares against it.
    const tomorrow = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + 86_400_000));
    await w.heston.mutation(api.crm.addFollowUp, { who: "Maya", about: "", due: tomorrow, remind: "day_before" });
    await w.heston.mutation(api.crm.addFollowUp, { who: "Jordan", about: "", due: tomorrow });
    expect((await w.heston.query(api.crm.due, {})).map((f: { who: string }) => f.who)).toEqual(["Maya"]);
    await w.heston.mutation(api.crm.logEntry, { projectId: w.p, kind: "hours", workId: "editing", costId: "editor", hours: 10, date: "2026-10-31" });
    await expect(w.heston.mutation(api.crm.logEntry, { projectId: w.p, kind: "hours", workId: "editing", costId: "shooter", hours: 1, date: "2026-10-31" })).rejects.toThrow(/Pick a cost/);
    let l = await w.heston.query(api.crm.ledger, { projectId: w.p });
    const editing = l.kinds.find((k: { id: string }) => k.id === "editing");
    expect(editing).toMatchObject({ estQty: 64, actQty: 10, estCents: 576_000, actCents: 90_000 });
    expect(l.actual).toMatchObject({ priceCents: 1_920_000, billed: false });
    await w.t.run(async (ctx) => {
      await ctx.db.insert("invoices", { businessId: w.A, clientId: w.harbor, projectId: w.p, kind: "deposit", title: "Deposit", billTo: { name: "M", email: "maya@harbor.example" }, lines: [], dueDate: "2030-01-01", history: [], createdAt: 0, updatedAt: 0,
        status: "paid", totalCents: 480_000, amountPaidCents: 480_000, amountRemainingCents: 0 });
    });
    l = await w.heston.query(api.crm.ledger, { projectId: w.p });
    expect(l).toMatchObject({ billedCents: 480_000, paidCents: 480_000, actual: { priceCents: 1_920_000, billed: false } });
    await w.t.run(async (ctx) => {
      await ctx.db.insert("invoices", { businessId: w.A, clientId: w.harbor, projectId: w.p, kind: "final", title: "Final", billTo: { name: "M", email: "maya@harbor.example" }, lines: [], dueDate: "2030-01-01", history: [], createdAt: 0, updatedAt: 0,
        status: "open", totalCents: 1_440_000, amountPaidCents: 0, amountRemainingCents: 1_440_000, refundedCents: 0 });
    });
    l = await w.heston.query(api.crm.ledger, { projectId: w.p });
    expect(l.actual).toMatchObject({ priceCents: 1_920_000, billed: true });
    expect(await w.heston.mutation(api.crm.setLedgerExportAll, {})).toBe(1);
    expect((await w.heston.query(api.crm.ledger, { projectId: w.p })).exportedAt).toBeTruthy();
  });
});

describe("review fixes (Oct 31)", () => {
  test("another business can't hang a card on this business's project, company or card", async () => {
    const w = await world();
    await expect(w.boss.mutation(api.crm.saveEstimate, { projectId: w.p, title: "x", scope: "", input: { unit: "days", amount: 1 } })).rejects.toThrow();
    await expect(w.boss.mutation(api.crm.saveEstimate, { clientId: w.harbor, title: "x", scope: "", input: { unit: "days", amount: 1 } })).rejects.toThrow();
    await expect(w.boss.mutation(api.crm.addFollowUp, { who: "x", about: "", due: "2030-01-01", clientId: w.harbor })).rejects.toThrow();
    // Even a card stored with this project's id (written straight to the table) isn't moved by its events.
    const other = await w.t.run(async (ctx) => {
      const B = (await ctx.db.query("businesses").collect()).find((b) => b._id !== w.A)!._id;
      return ctx.db.insert("deals", { businessId: B, title: "theirs", projectId: w.p, stage: "lead", source: "hand", history: [], createdAt: 0, updatedAt: 0 });
    });
    const { crmProject } = await import("../convex/crm");
    await w.t.run(async (ctx) => { await crmProject(ctx as never, w.p, "paid", "final paid"); });
    expect(await w.t.run((ctx) => ctx.db.get(other))).toMatchObject({ stage: "lead" });
  });

  test("a lead from an existing client's person reuses the company and contact; one card per project", async () => {
    const w = await world();
    const dealId = await w.t.run((ctx) => ctx.db.insert("deals", { businessId: w.A, title: "Harbor", stage: "lead", source: "website", contactEmail: "maya@harbor.example",
      lead: { name: "Maya Brooks", email: "maya@harbor.example", company: "Harbor Coffee", fields: [], at: 0 }, history: [], createdAt: 0, updatedAt: 0 }));
    await w.heston.mutation(api.crm.saveEstimate, { dealId, title: "Spring", scope: "", input: { unit: "days", amount: 1 } });
    const counts = await w.t.run(async (ctx) => ({ clients: (await ctx.db.query("clients").collect()).filter((c) => c.businessId === w.A).length, maya: (await ctx.db.query("clientPeople").collect()).filter((p) => p.email === "maya@harbor.example").length }));
    expect(counts).toEqual({ clients: 1, maya: 1 });
    expect((await w.heston.query(api.crm.deal, { dealId })).clientId).toBe(w.harbor);
    await w.heston.mutation(api.crm.linkProject, { dealId, projectId: w.p });
    await w.heston.mutation(api.crm.saveEstimate, { projectId: w.p, clientId: w.harbor, title: "From the ledger", scope: "", input: { unit: "days", amount: 2 } });
    expect((await w.heston.query(api.crm.board, {})).deals.length).toBe(1);
  });

  test("logged work is priced at the current rates; hours need a kind; unpriced hours are shown; a deposit isn't a loss", async () => {
    const w = await world();
    await w.heston.mutation(api.crm.saveEstimate, { projectId: w.p, clientId: w.harbor, title: "Job", scope: "", input: { unit: "days", amount: 4 } });
    const r = (await w.heston.query(api.crm.rates, {})).rates;
    await w.heston.mutation(api.crm.saveRates, { rates: { ...r, kinds: [...r.kinds, { id: "color", name: "Color", unit: "hour", clientCents: 15000 }, { id: "admin", name: "Admin", unit: "hour", clientCents: 0 }], costs: [...r.costs, { id: "colorist", name: "Colorist", kindId: "color", cents: 10000 }] } });
    await w.heston.mutation(api.crm.logEntry, { projectId: w.p, kind: "hours", workId: "color", hours: 10, date: "2026-10-31" });
    await w.heston.mutation(api.crm.logEntry, { projectId: w.p, kind: "hours", workId: "admin", hours: 2, date: "2026-10-31" });
    await expect(w.heston.mutation(api.crm.logEntry, { projectId: w.p, kind: "hours", hours: 3, date: "2026-10-31" })).rejects.toThrow(/kind of work/);
    const l = await w.heston.query(api.crm.ledger, { projectId: w.p });
    expect(l.kinds.find((k: { id: string }) => k.id === "color")).toMatchObject({ actQty: 10, actCents: 100_000 });
    expect(l.entries.find((e: { workId: string }) => e.workId === "admin")).toMatchObject({ unpriced: true, cents: 0 });
    await w.t.run(async (ctx) => {
      await ctx.db.insert("invoices", { businessId: w.A, clientId: w.harbor, projectId: w.p, kind: "deposit", title: "Deposit", billTo: { name: "M", email: "maya@harbor.example" }, lines: [], dueDate: "2030-01-01", history: [], createdAt: 0, updatedAt: 0,
        status: "paid", totalCents: 480_000, amountPaidCents: 480_000, amountRemainingCents: 0 });
    });
    const after = await w.heston.query(api.crm.ledger, { projectId: w.p });
    expect(after.actual).toMatchObject({ priceCents: 1_920_000, billed: false });
    expect(after).toMatchObject({ billedCents: 480_000, paidCents: 480_000 });
  });
});

describe("Phase 3b step 1: brand kits", () => {
  test("the owner saves the business's and a company's kit; limits hold (D90); clients and other businesses can't", async () => {
    const w = await world();
    await w.heston.mutation(api.brandKit.save, { colors: [{ hex: "#e10600" }], fonts: { heading: "Anton" }, links: [{ url: "instagram.com/wranglerproductions" }], tone: ["Cinematic", "Warm", "Warm"] });
    expect(await w.heston.query(api.brandKit.get, {})).toMatchObject({ kind: "business", colors: [{ hex: "#E10600" }], fonts: { heading: "Anton" }, links: [{ label: "Instagram" }], tone: ["Cinematic", "Warm"] });
    await w.heston.mutation(api.brandKit.save, { clientId: w.harbor, colors: [{ hex: "#3B2A20" }], fonts: {}, links: [], tone: ["Community"] });
    expect(await w.heston.query(api.brandKit.get, { clientId: w.harbor })).toMatchObject({ kind: "company", name: "Harbor Coffee", tone: ["Community"] });
    await expect(w.heston.mutation(api.brandKit.save, { colors: [{ hex: "red" }], fonts: {}, links: [], tone: [] })).rejects.toThrow(/colour/);
    // A 26 MB upload is refused and deleted; a small one is kept.
    const big = await w.t.run((ctx) => ctx.storage.store(new Blob([new Uint8Array(26 * 1024 * 1024)], { type: "application/pdf" })));
    expect((await w.heston.mutation(api.brandKit.addFile, { storageId: big, name: "huge.pdf" })).error).toMatch(/25 MB/);
    expect(await w.t.run((ctx) => ctx.storage.getUrl(big))).toBeNull();
    const small = await w.t.run((ctx) => ctx.storage.store(new Blob(["%PDF"], { type: "application/pdf" })));
    expect((await w.heston.mutation(api.brandKit.addFile, { storageId: small, name: "guide.pdf" })).error).toBeNull();
    expect((await w.heston.query(api.brandKit.get, {})).files).toEqual([expect.objectContaining({ name: "guide.pdf" })]);
    await expect(w.maya.query(api.brandKit.get, {})).rejects.toThrow();
    await expect(w.boss.query(api.brandKit.get, { clientId: w.harbor })).rejects.toThrow();
    await expect(w.boss.mutation(api.brandKit.save, { clientId: w.harbor, colors: [], fonts: {}, links: [], tone: [] })).rejects.toThrow();
  });
});
