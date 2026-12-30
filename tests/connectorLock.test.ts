// C-197, the independent review of Dec 30: every way it found to get a pay link or a contract past the lock, kept shut.
//   CL1 a change can't put a pay link where people outside can see it, now or later; what stays with the team may hold one
//   CL2 what's already in a delivery, a kit, a board, a channel or a packet is read before it's shared or someone's let in
//   CL3 a portal file's own address, and an address written to look like another
//   CL4 a paper from Dropbox; a vendor's login email; a render that would tell clients
//   CL5 two owners: each one's key opens only their own private things
//   CL6 an invoice a client's credit would pay is the owner's to make
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { fileLink } from "../convex/lib/fileLinks";
import { setup } from "./matrix";
import { due, fakeStripe, world } from "./payHarness";
import { business, person, type T } from "./helpers/places";

const PAY = "https://app.wranglerportal.com/i/abcdefghijklmnop";
let t: T, a: Awaited<ReturnType<typeof business>>;
const change = (action: string, args: object = {}): Promise<any> => t.mutation(internal.siteRun.change, { asBusiness: a.biz, action, args });
const go = (action: string, args: object = {}): Promise<any> => t.mutation(internal.siteRun.act, { asBusiness: a.biz, action, args, said: "Yes, do that please" });
const why = async (x: Promise<unknown>): Promise<any> => { try { await x; } catch (e) { const d = (e as { data?: unknown }).data; return typeof d === "string" ? (() => { try { return JSON.parse(d); } catch { return d; } })() : d ?? (e as Error).message; } return null; };
const put = (table: string, d: object): Promise<any> => t.run(async (ctx) => await ctx.db.insert(table as never, { businessId: a.biz, createdAt: 0, ...d } as never));
/** The test storage doesn't keep a file's kind; Convex does. */
const pdf = () => t.run(async (ctx) => { const id = await ctx.storage.store(new Blob(["%PDF-1.4 contract"], { type: "application/pdf" })); await ctx.db.patch(id as never, { contentType: "application/pdf" } as never); return id; });
const OWNERS = { ownerOnly: true };

beforeEach(async () => {
  vi.stubEnv("CONVEX_SITE_URL", "https://happy-otter-1.convex.site");
  vi.stubEnv("ALLOWED_EMAILS", "heston@wranglerproductions.com"); vi.stubEnv("STRIPE_PLATFORM_KEY", "sk_test_platform"); vi.stubEnv("SITE_URL", "https://app.wranglerportal.com");
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
  ({ t } = await setup());
  a = await business(t, "North Films");
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("the lock, after its review", () => {
  test("CL1 a change is refused a pay link or a paper, whatever it's on; tasks, notes, meetings and drafts may hold one", async () => {
    const deliveryId = await put("deliveries", { projectId: a.project, state: "draft", changed: false, updatedAt: 0 });
    const listId = await put("shotLists", { projectId: a.project, updatedAt: 0 });
    for (const [action, args] of [
      ["projects.setNextStep", { projectId: a.project, text: `Pay here: ${PAY}` }], ["brandKit.save", { clientId: a.client, colors: [], fonts: {}, tone: [], links: [{ label: "Pay", url: PAY }] }],
      ["delivery.addAlbum", { deliveryId, title: `Pay: ${PAY}` }], ["shotLists.addSetup", { listId, title: PAY }], ["library.renameProject", { projectId: a.project, name: PAY }],
    ] as const) expect(await why(change(action, args)), action).toMatchObject({ ...OWNERS, why: expect.stringMatching(/Nothing was changed/) });
    const kitId = await change("creative.newKit", { name: "Harbor" });
    const id = typeof kitId === "string" ? kitId : kitId.kitId ?? kitId._id;
    expect(await why(change("brandKit.addFile", { kitId: id, storageId: await pdf(), name: "Guide" }))).toMatchObject(OWNERS);
    await change("work.create", { title: "Chase the invoice", notes: PAY });
    await change("crm.addFollowUp", { clientId: a.client, title: `Ask about ${PAY}`, due: "2030-01-05", dueDate: "2030-01-05", text: PAY }).catch((e) => expect(JSON.stringify(e.data ?? e.message)).not.toMatch(/ownerOnly/));
    await change("workNotes.create", { title: "Money", doc: `Link: ${PAY}` }).catch((e) => expect(JSON.stringify(e.data ?? e.message)).not.toMatch(/ownerOnly/));
  });

  test("CL2 what's already there is read before it's shared: a delivery's files, a kit's PDF, a board's, a channel's topic, a packet's client kit, final files", async () => {
    // A delivery with an album named with a pay link; another with an invoice among its files.
    for (const bad of [{ title: `Pay: ${PAY}` }, { title: "Album", file: "Invoice 1042.pdf" }]) {
      const deliveryId = await put("deliveries", { projectId: a.project, state: "draft", changed: false, updatedAt: 0 });
      const itemId = await put("deliveryItems", { deliveryId, kind: "album", title: bad.title, order: 1, published: false });
      if (bad.file) await put("deliveryAssets", { deliveryId, itemId, source: "dropbox", name: bad.file, dropboxPath: `/x/${bad.file.toLowerCase()}`, published: false, order: 1 });
      expect(await why(go("delivery.publish", { deliveryId, tell: true })), bad.title).toMatchObject(OWNERS);
      await t.run(async (ctx) => { await ctx.db.delete(deliveryId); });
    }
    const file = await pdf();
    const kitId = await put("brandKits", { name: "Harbor", brandKit: { files: [{ fileId: file, name: "Harbor contract" }] }, updatedAt: 0 });
    expect(await why(go("creative.shareKit", { kitId, on: true }))).toMatchObject(OWNERS);
    const canvasId = await put("canvases", { name: "Board", kind: "canvas", items: [{ id: "x", type: "file", fileId: file, name: "Harbor" }], rev: 1, files: [file], updatedAt: 0 });
    expect(await why(go("canvas.setLink", { canvasId, on: true }))).toMatchObject(OWNERS);
    await t.run(async (ctx) => { await ctx.db.patch(a.client, { brandKit: { links: [{ label: "Pay", url: PAY }] } } as never); });
    const packetId = await put("mktPackets", { name: "Packet", about: "", items: [{ id: "0", kind: "brandKit", ref: `client:${a.client}` }], files: [], rev: 1, updatedAt: 0 });
    expect(await why(go("mktPackets.share", { packetId, on: true }))).toMatchObject(OWNERS);
    await put("deliveryFiles", { projectId: a.project, kind: "dropbox", name: "Harbor contract.pdf", dropboxPath: "/legal/harbor contract.pdf" });
    expect(await why(go("projects.setDelivery", { projectId: a.project, unlocked: true }))).toMatchObject(OWNERS);
    // A vendor let into a team channel sees its topic, its pins and what was said.
    const v = await person(t, "sam@crew.example", [[a.biz, "vendor"]]);
    for (const how of ["topic", "pin", "none"] as const) {
      const ch = await change("channels.createTeam", { name: `Crew ${how}`, people: [] }), channelId = (typeof ch === "string" ? ch : ch.channelId ?? ch._id) as Id<"channels">;
      expect(await why(change("channelTools.describe", { channelId, about: `Pay: ${PAY}` }))).toMatchObject(OWNERS);
      if (how === "topic") await t.run(async (ctx) => { await ctx.db.patch(channelId, { about: `Pay: ${PAY}` }); });
      if (how === "pin") await t.run(async (ctx) => { const m = (await ctx.db.query("memberships").collect()).find((x) => x.businessId === a.biz && x.role === "owner")!; await ctx.db.insert("channelPins", { businessId: a.biz, channelId, link: { label: "Pay", url: PAY }, memberId: m._id, createdAt: 0 }); });
      const said = await why(go("channels.addPeople", { channelId, people: [v.ids[0]] }));
      if (how === "none") expect(said).toBeNull(); else expect(said, how).toMatchObject(OWNERS);
    }
    // Nothing about money in it: it goes.
    const clean = await put("canvases", { name: "Board 2", kind: "canvas", items: [], rev: 1, files: [], updatedAt: 0 });
    expect(await why(go("canvas.setLink", { canvasId: clean, on: true }))).toBeNull();
  });

  test("CL3 a signed contract's own file address, and pay addresses dressed up, never reach a client's Inbox", async () => {
    vi.stubEnv("FILE_LINK_SECRET", "test-secret");
    const signed = String(await fileLink(await pdf(), "Harbor contract (signed).pdf"));
    expect(signed).toContain("/fl/");
    for (const text of [`Here it is: ${signed}`, "https://app.wranglerportal.com/./i/abcdefghijklmnop", "https://app.wranglerportal.com./i/abcdefghijklmnop"]) {
      const n = await change("inbox.saveNote", { clientId: a.client, title: "Hello", text });
      expect(await why(go("inbox.sendNote", { noteId: typeof n === "string" ? n : n.noteId })), text).toMatchObject(OWNERS);
    }
    expect(await t.run((ctx) => ctx.db.query("inboxItems").collect()).then((x) => x.filter((i) => i.businessId === a.biz))).toEqual([]);
  });

  test("CL4 a paper from Dropbox isn't a final file; a vendor's login email is an ask, and the owner's once they've joined; bringing a render in is an ask", async () => {
    expect(await why(go("projects.addDeliveryFile", { projectId: a.project, file: { kind: "dropbox", path: "/Legal/Harbor contract.pdf", name: "Harbor" } }))).toMatchObject(OWNERS);
    const v = (more: object) => put("vendors", { name: "Sam", email: "sam@crew.example", roles: [], rates: [], updatedAt: 0, ...more });
    const args = (vendorId: string, email: string) => ({ vendorId, name: "Sam", email, roles: [], rates: [] });
    const fresh = await v({});
    expect(await why(change("vendors.update", args(fresh, "sam@crew.example")))).toBeNull();
    expect(await why(change("vendors.update", args(fresh, "else@crew.example")))).toMatch(/new login/);
    expect(await why(go("vendors.update", args(fresh, "else@crew.example")))).toBeNull();
    const joined = await v({ email: "kim@crew.example", joinedAt: 1 });
    expect(await why(go("vendors.update", args(joined, "else2@crew.example")))).toMatchObject(OWNERS);
    const fileId = await put("dropFiles", { path: "x" }).catch(() => null);
    expect(await why(change("dropbox.registerFlagged", { fileId: fileId ?? a.client }))).toMatch(/site_do|should be/);
  });

  test("CL5 with two owners, each one's key opens their own private notes and never the other's", async () => {
    const second = await t.run(async (ctx) => {
      const u = await ctx.db.insert("users", { email: "second@north.example", name: "Second Owner", role: "owner", emailVerificationTime: 1 });
      await ctx.db.insert("memberships", { businessId: a.biz, email: "second@north.example", userId: u, role: "owner", createdAt: 5 });
      return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`;
    });
    const boss = t.withIdentity({ subject: a.bossSub }), other = t.withIdentity({ subject: second });
    const ask = async (key: string, name: string, args: object) => (await (await t.fetch("/portal-mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })).json()).result.content[0].text as string;
    const mine = (await boss.action(api.portalKeys.createKey, {})).key as string, theirs = (await other.action(api.portalKeys.createKey, {})).key as string;
    expect(await ask(mine, "site_change", { action: "workNotes.create", args: { title: "Boss only plans" } })).toMatch(/done/);
    expect(await ask(mine, "site_read", { action: "workNotes.list" })).toContain("Boss only plans");
    const seen = await ask(theirs, "site_read", { action: "workNotes.list" });
    expect(seen).not.toContain("Boss only plans");
    expect(seen).toContain("result");
  });
});

describe("the lock, after its second review", () => {
  const as = (p: { subs: string[] }) => t.withIdentity({ subject: p.subs[0]! });

  test("CL7 a pay link can't be written into a help guide clients and vendors read; any other template may hold one", async () => {
    const c = await person(t, "maya@harbor.example", [[a.biz, "client"]]);
    const slug = (await as(c).query(api.help.list, {}) as { slug: string }[])[0]!.slug;
    const templateId = await change("help.edit", { slug }) as Id<"wsTemplates">;
    const g = (await t.run((ctx) => ctx.db.get(templateId)))!;
    const save = (more: object) => change("builder.updateTemplate", { templateId, name: "Read this", blocks: g.blocks, fields: g.fields, style: g.style, ...more });
    expect(await why(save({ description: `Pay: ${PAY}` }))).toMatchObject(OWNERS);
    expect(await why(save({ blocks: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: PAY }] }] } }))).toMatchObject(OWNERS);
    expect(JSON.stringify(await as(c).query(api.help.guide, { slug }))).not.toContain(PAY);
    expect(await why(save({ description: "How it works" }))).toBeNull();
    const other = await put("wsTemplates", { name: "Invoice email", blocks: g.blocks, fields: g.fields, style: g.style, updatedAt: 0 });
    expect(await why(save({ templateId: other, description: PAY }))).toBeNull();
  });

  test("CL8 a pay link kept in a questionnaire's answers never reaches a client's kit, or a client's name", async () => {
    const packetId = await change("mktPackets.create", { name: "Packet" });
    await change("mktPackets.addItem", { packetId, kind: "brandKit", ref: `client:${a.client}` });
    await go("mktPackets.share", { packetId, on: true });
    const token = (await t.run((ctx) => ctx.db.get(packetId as Id<"mktPackets">)))!.share!.token;
    const finish = async (client: object, links: string[]) => {
      const r = await change("proposals.startQuestionnaire", { clientId: a.client }), proposalId = typeof r === "string" ? r : r.proposalId ?? r._id;
      const qn = ((await t.query(internal.siteRun.read, { asBusiness: a.biz, action: "proposals.questionnaire", args: {} })) as any).questionnaire;
      const answers: Record<string, unknown> = {};
      for (const s of qn.steps) for (const q of s.questions) {
        if (q.bind === "client") answers[q.id] = client; else if (q.bind === "brand.links") answers[q.id] = links;
        else if (q.required) answers[q.id] = q.type === "number" ? 1 : ["multi", "chips"].includes(q.type) ? [q.options?.[0] ?? "x"] : q.options?.[0] ?? "Film";
      }
      expect(await why(change("proposals.saveAnswers", { proposalId, answers }))).toBeNull();
      return await why(change("proposals.finish", { proposalId, how: "claude" }));
    };
    const known = { mode: "existing", clientId: a.client, name: "Maya", email: "maya@harbor.example", company: "Harbor" };
    expect(await finish(known, [PAY])).toMatchObject(OWNERS);
    expect(await finish({ mode: "new", saveAs: "company", name: "Kim", email: "kim@new.example", company: `Pay ${PAY}` }, [])).toMatchObject(OWNERS);
    expect(JSON.stringify(await t.query(api.mktPackets.shared, { token }))).not.toContain(PAY);
    expect(await finish(known, ["https://harbor.example"])).toBeNull();
    expect(JSON.stringify(await t.query(api.mktPackets.shared, { token }))).toContain("harbor.example");
  });

  test("CL9 a pay link as a lead's name never becomes the name they're greeted by", async () => {
    const deal = (title: string) => change("crm.addDeal", { title, contactEmail: "lead@new.example" });
    expect(await why(deal(`Deposit ${PAY}`).then((dealId) => change("messages.start", { dealId })))).toMatchObject(OWNERS);
    expect(await why(deal("Harbor film").then((dealId) => change("messages.start", { dealId })))).toBeNull();
  });

  test("CL10 ordinary work isn't stopped: a blast with the business's logo, a board that already has the owner's PDF, a big delivery, plain words", async () => {
    const logo = await t.run(async (ctx) => { const id = await ctx.storage.store(new Blob(["pic"], { type: "image/png" })); await ctx.db.patch(id as never, { contentType: "image/png" } as never); await ctx.db.patch(a.biz, { logoFileId: id }); return id; });
    const { moneyIn } = await import("../convex/lib/siteGuard");
    const blast = (body: string) => put("mktBlasts", { counts: { total: 1, sent: 0, failed: 0, bounced: 0, complained: 0, off: 0 }, batch: 0, beat: 0, files: [], subject: "Hi", preview: "", snippet: "", body, tags: [], rev: 1, status: "sending", updatedAt: 0, brand: JSON.stringify({ logoUrl: `https://happy-otter-1.convex.cloud/api/storage/${logo}` }) });
    const read = (id: string) => t.run(async (ctx) => await moneyIn(ctx as never, { blastId: id }));
    expect(await read(await blast("Our new film is out"))).toBeNull();
    expect(await read(await blast(`Pay ${PAY}`))).not.toBeNull();
    // A delivery's photos are looked through once in a run, not once for each person told.
    const deliveryId = await put("deliveries", { projectId: a.project, state: "draft", changed: false, updatedAt: 0 }), itemId = await put("deliveryItems", { deliveryId, kind: "album", title: "Stills", order: 1, published: false });
    for (let i = 0; i < 20; i++) await put("deliveryAssets", { deliveryId, itemId, source: "dropbox", name: `Still ${i}.jpg`, dropboxPath: `/x/still ${i}.jpg`, previewId: logo, published: false, order: i });
    const counted = await t.run(async (ctx) => {
      let reads = 0;
      const db = new Proxy(ctx.db, { get: (o, k, r) => { const f = Reflect.get(o, k, r); return typeof f !== "function" ? f : (...x: unknown[]) => { if (k === "get" || k === "query") reads++; return f.apply(o, x); }; } });
      const c = { ...ctx, db } as never, done = new Set<string>(), hit = await moneyIn(c, { deliveryId }, false, done), first = reads;
      return { hit, first, again: (await moneyIn(c, { deliveryId }, false, done), reads - first) };
    });
    expect(counted).toMatchObject({ hit: null, again: 0 });
    expect(counted.first).toBeLessThan(20);
    const file = await pdf(), item = { id: "x", type: "file", fileId: file, name: "Shot list.pdf", x: 0, y: 0, w: 100, h: 100 };
    const canvasId = await put("canvases", { name: "Board", kind: "canvas", items: [item], rev: 1, files: [file], updatedAt: 0 });
    const note = (text: string) => ({ id: "n", type: "text", text, x: 0, y: 0, w: 100, h: 100 });
    const refused = await why(change("canvas.save", { canvasId, rev: 1, items: [item, note("Hello")] }));
    expect(JSON.stringify(refused)).not.toMatch(/ownerOnly/);
    expect(refused).toBeNull();
    expect(await why(change("canvas.save", { canvasId, rev: 2, items: [item, note(PAY)] }))).toMatchObject(OWNERS);
    const { moneyLinkInAny } = await import("../convex/lib/moneyGuard");
    for (const x of ["Finish the bit.Do it Friday", "Meet me at p/abcdefghijklmnop-qrstuv", "https://app.wranglerportal.com/docs?tab=signed"]) expect(moneyLinkInAny(x), x).toBeNull();
    for (const x of ["https://app.wranglerportal.com/docs", "https://app.wranglerportal.com/docs/", "https://bit.ly/3xYz", "https://bit.do/abc", '<a href="i/abcdefghijklmnop">', "./i/abcdefghijklmnop"]) expect(moneyLinkInAny(x), x).not.toBeNull();
  });
});

describe("a client's credit", () => {
  test("CL6 an invoice their credit would pay at once is left as a draft for the owner", async () => {
    const w = await world();
    const draft = () => w.t.mutation(internal.siteRun.change, { asBusiness: w.A, action: "invoices.saveDraft", args: { clientId: w.harbor, projectId: w.p, kind: "final", title: "Final invoice", billTo: { name: "Maya Brooks", email: "maya@harbor.example" }, lines: [{ id: "a", description: "Final payment", qty: 1, unitCents: 450000 }], dueDate: due } });
    const { key } = await w.heston.action(api.portalKeys.createKey, {}) as { key: string };
    const make = async (invoiceId: string) => (await (await w.t.fetch("/portal-mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "site_change", arguments: { action: "invoices.create", args: { invoiceId } } } }) })).json()).result as { isError?: boolean; content: { text: string }[] };
    const status = (id: string) => w.t.run(async (ctx) => (await ctx.db.get(id as Id<"invoices">))!.status);
    const calls = fakeStripe({ credit: 450000 });
    const one = await draft(), r = await make(one);
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/credit in Stripe/);
    expect(await status(one)).toBe("draft");
    expect(calls.filter((x) => x.path.endsWith("/finalize"))).toEqual([]);
    // With no credit it's made as before, and the owner's own button isn't stopped by one.
    fakeStripe();
    const two = await draft();
    expect((await make(two)).isError ?? false).toBe(false);
    expect(await status(two)).toBe("open");
    // One that stopped partway is the owner's to finish, and Claude trying doesn't restart its wait.
    const partway = await draft(), at = Date.now() - 20 * 60_000;
    await w.t.run(async (ctx) => { await ctx.db.patch(partway as Id<"invoices">, { status: "sending", updatedAt: at }); });
    expect((await make(partway)).content[0]!.text).toMatch(/stopped partway/);
    expect(await w.t.run(async (ctx) => (await ctx.db.get(partway as Id<"invoices">))!.updatedAt)).toBe(at);
    fakeStripe({ credit: 100 });
    const three = await draft();
    await w.heston.action(api.invoices.create, { invoiceId: three });
    expect(await status(three)).toBe("open");
  });
});
