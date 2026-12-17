// Dec 17 (Heston): a client's or vendor's picture (a logo or photo in place of their initials, everywhere the team sees
// them) and their About (lines, headings and checklists, like a project's notes). The access and isolation suites cover
// every caller; here the data itself is checked: the picture shows in the lists, a bad file is refused and deleted, and
// About is the team's own (never in anything the client or vendor can open).
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import { argsFor, call, publicFunctions, setup } from "./matrix";

const api = anyApi;
beforeAll(() => { process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com"; });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const SECRET = "ZEBRA-about-only-for-the-team";

async function owner() {
  const { t, ids } = await setup();
  const store = (bytes: Uint8Array, type: string) => t.run((ctx) => ctx.storage.store(new Blob([bytes], { type })));
  return { t, ids, store, me: t.withIdentity({ subject: ids.ownerSub }) };
}

// convex-test keeps no content type for a stored file, so a picture that passes the type check is put in place the way a
// successful upload leaves it (the file claimed for this business, the field pointing at it); the refusals run for real.
async function placed(t: Awaited<ReturnType<typeof owner>>["t"], ids: Awaited<ReturnType<typeof owner>>["ids"], purpose: string) {
  return t.run(async (ctx) => {
    const id = await ctx.storage.store(new Blob([PNG], { type: "image/png" }));
    void ids; // the owner's business is Wrangler's (the matrix owner, as in isolation.test.ts)
    const biz = (await ctx.db.query("businesses").withIndex("by_slug", (q) => q.eq("slug", "wrangler")).unique())?._id ?? await ctx.db.insert("businesses", { slug: "wrangler", name: "Wrangler Productions", createdAt: 0 });
    await ctx.db.insert("fileOwners", { storageId: id, businessId: biz, purpose, at: Date.now() });
    return id;
  });
}

describe("client picture (their brand kit logo)", () => {
  test("PP-T1 a logo shows on the client page, the Clients list and the side menu; removing it brings the initials back and deletes the file", async () => {
    const { t, ids, me } = await owner();
    expect((await me.query(api.clients.page, { clientId: ids.clientRecId })).client.picture).toBeNull();
    const id = await placed(t, ids, "brandKit");
    await t.run(async (ctx) => { const c = (await ctx.db.get(ids.clientRecId))!; await ctx.db.patch(c._id, { brandKit: { ...(c.brandKit ?? {}), logoFileId: id } }); });
    const page = await me.query(api.clients.page, { clientId: ids.clientRecId });
    expect(page.client.picture).toMatch(/^https?:/);
    expect(JSON.stringify(await me.query(api.clients.directory, {}))).toContain(page.client.picture);
    expect(JSON.stringify(await me.query(api.clients.menu, {}))).toContain(page.client.picture);
    await me.mutation(api.brandKit.removeFile, { clientId: ids.clientRecId, fileId: id, logo: true });
    expect((await me.query(api.clients.page, { clientId: ids.clientRecId })).client.picture).toBeNull();
    expect(await t.run((ctx) => ctx.storage.getUrl(id))).toBeNull();
  });

  test("PP-T2 a full brand kit can still change its logo; a logo that isn't a picture is refused and deleted (client rows made before tenancy too)", async () => {
    const { t, ids, store, me } = await owner();
    await t.run(async (ctx) => {
      const c = (await ctx.db.get(ids.clientRecId))!;
      const files = await Promise.all(Array.from({ length: 30 }, async (_, i) => ({ fileId: await ctx.storage.store(new Blob([PNG], { type: "image/png" })), name: `f${i}.png`, size: 12, type: "image/png", addedAt: 1 })));
      await ctx.db.patch(c._id, { brandKit: { ...(c.brandKit ?? {}), files } });
    });
    await expect(me.mutation(api.brandKit.uploadUrl, { clientId: ids.clientRecId })).rejects.toThrow(/up to/);
    expect(await me.mutation(api.brandKit.uploadUrl, { clientId: ids.clientRecId, logo: true })).toMatch(/^https?:/);
    const pdf = await store(new Uint8Array([0x25, 0x50, 0x44, 0x46]), "application/pdf");
    expect((await me.mutation(api.brandKit.addFile, { clientId: ids.clientRecId, storageId: pdf, name: "x.pdf", logo: true })).error).toMatch(/SVG, PNG/);
    expect(await t.run((ctx) => ctx.storage.getUrl(pdf))).toBeNull();
  });
});

describe("vendor picture", () => {
  test("PP-T3 the list and the vendor page show it; removing it deletes the file", async () => {
    const { t, ids, me } = await owner();
    const a = await placed(t, ids, "vendorPicture");
    await t.run((ctx) => ctx.db.patch(ids.vendorId, { pictureFileId: a }));
    const got = await me.query(api.vendors.get, { vendorId: ids.vendorId });
    expect(got.picture).toMatch(/^https?:/);
    expect(JSON.stringify(await me.query(api.vendors.list, {}))).toContain(got.picture);
    await me.mutation(api.vendors.removePicture, { vendorId: ids.vendorId });
    expect((await me.query(api.vendors.get, { vendorId: ids.vendorId })).picture).toBeNull();
    expect(await t.run((ctx) => ctx.storage.getUrl(a))).toBeNull();
  });

  test("PP-T4 a file that isn't a picture, or is over 5 MB, is refused and deleted and the old picture stays; a file already used is refused; an old upload is refused", async () => {
    const { t, ids, store, me } = await owner();
    const keep = await placed(t, ids, "vendorPicture");
    await t.run((ctx) => ctx.db.patch(ids.vendorId, { pictureFileId: keep }));
    const pdf = await store(new Uint8Array([0x25, 0x50, 0x44, 0x46]), "application/pdf");
    expect((await me.mutation(api.vendors.setPicture, { vendorId: ids.vendorId, storageId: pdf })).error).toMatch(/PNG, JPG/);
    expect(await t.run((ctx) => ctx.storage.getUrl(pdf))).toBeNull();
    const big = await store(new Uint8Array(5 * 1024 * 1024 + 1), "image/png");
    expect((await me.mutation(api.vendors.setPicture, { vendorId: ids.vendorId, storageId: big })).error).toMatch(/limit is 5 MB/);
    expect(await t.run((ctx) => ctx.storage.getUrl(big))).toBeNull();
    expect(await t.run((ctx) => ctx.storage.getUrl(keep))).toMatch(/^https?:/); // the picture on file is untouched
    // A file this business already uses for something else can't become a picture (and isn't deleted).
    const used = await placed(t, ids, "brandKit");
    expect((await me.mutation(api.vendors.setPicture, { vendorId: ids.vendorId, storageId: used })).error).toMatch(/didn't upload/);
    expect(await t.run((ctx) => ctx.storage.getUrl(used))).toMatch(/^https?:/);
    expect((await t.run((ctx) => ctx.db.get(ids.vendorId)))!.pictureFileId).toBe(keep);
    // An old upload (past the fresh window) is refused.
    const old = await store(PNG, "image/png");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 48 * 3600_000);
    await expect(me.mutation(api.vendors.setPicture, { vendorId: ids.vendorId, storageId: old })).rejects.toThrow();
  });
});

describe("About", () => {
  test("PP-T5 a client's and a vendor's About save like project notes; an empty page is no notes; too many lines are refused", async () => {
    const { ids, me } = await owner();
    const blocks = [{ id: "a", type: "h", text: "Who they are" }, { id: "b", type: "text", text: "Agency in OKC." }, { id: "c", type: "check", text: "Send W-9", done: true }];
    await me.mutation(api.clients.setAbout, { clientId: ids.clientRecId, blocks });
    expect((await me.query(api.clients.page, { clientId: ids.clientRecId })).client.about).toEqual(blocks);
    await me.mutation(api.vendors.setAbout, { vendorId: ids.vendorId, blocks });
    expect((await me.query(api.vendors.get, { vendorId: ids.vendorId })).about).toEqual(blocks);
    await me.mutation(api.clients.setAbout, { clientId: ids.clientRecId, blocks: [{ id: "a", type: "text", text: "  " }] });
    expect((await me.query(api.clients.page, { clientId: ids.clientRecId })).client.about).toEqual([]);
    const many = Array.from({ length: 301 }, (_, i) => ({ id: `x${i}`, type: "text", text: "x" }));
    await expect(me.mutation(api.vendors.setAbout, { vendorId: ids.vendorId, blocks: many })).rejects.toThrow(/Up to 300/);
  });

  test("PP-T6 About is never in anything the client or the vendor can open (every public function, as each of them)", async () => {
    const { t, ids, me } = await owner();
    const blocks = [{ id: "a", type: "text", text: SECRET }];
    await me.mutation(api.clients.setAbout, { clientId: ids.clientRecId, blocks });
    await me.mutation(api.vendors.setAbout, { vendorId: ids.vendorId, blocks });
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 })); // nothing external may be reached
    const table = argsFor(ids);
    for (const sub of [ids.clientSub, ids.vendorSub]) {
      const as = t.withIdentity({ subject: sub });
      const leaked: string[] = [];
      for (const f of publicFunctions()) {
        try { if (JSON.stringify((await call(as, f.ref, table[f.key], "")) ?? null).includes(SECRET)) leaked.push(f.key); } catch { /* refused */ }
      }
      expect(leaked).toEqual([]);
    }
  }, 60_000);
});
