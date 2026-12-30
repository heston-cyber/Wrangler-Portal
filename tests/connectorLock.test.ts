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
    fakeStripe({ credit: 100 });
    const three = await draft();
    await w.heston.action(api.invoices.create, { invoiceId: three });
    expect(await status(three)).toBe("open");
  });
});
