// Phase 9 step 6b (Dec 5): every business reads as itself. A second business's signers, share links, contracts and
// Claude connector never show Wrangler's name, owner or legal name; Wrangler's own stay exactly as they were.
//   T-6b.1 signing: the link names the business that sent it, in every state; the open call's exact shape.
//   T-6b.2 two businesses' links don't cross; a link whose business is gone goes nowhere.
//   T-6b.3 share links and their previews name the business that shared.
//   T-6b.4 a new business's document details and starter contract are its own.
//   T-6b.5 the connector's wording is in the business's own names; what it accepts doesn't change.
import { convexTest } from "convex-test";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";
import type { Id } from "../convex/_generated/dataModel";
import { PDFDocument, StandardFonts } from "@cantoo/pdf-lib";

const modules = import.meta.glob("../convex/**/*.ts");
const OWNER = "heston@wranglerproductions.com";
const MAYA = "maya@storyline.example";
beforeAll(() => {
  process.env.ALLOWED_EMAILS = OWNER;
  process.env.RESEND_API_KEY = "re_test";
  process.env.SITE_URL = "https://review.wranglerportal.com";
  process.env.CONVEX_SITE_URL = "https://example.convex.site";
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
const WRANGLER = /Wrangler Productions|Hill Creative|Heston/;
const META = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };

async function pdf(): Promise<Uint8Array> {
  const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
  d.addPage([612, 792]).drawText("Agreement", { x: 72, y: 700, size: 12, font: f });
  return d.save();
}

async function setup() {
  const t = convexTest(schema, modules);
  const mails: Array<{ to: string; subject: string; text: string; from: string }> = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url === "https://api.resend.com/emails") { const b = JSON.parse(String(init?.body)); mails.push({ to: b.to[0], subject: b.subject, text: b.text, from: b.from }); return new Response(JSON.stringify({ id: "em" }), { status: 200 }); }
    return new Response("{}", { status: 500 });
  });
  const ids = await t.run(async (ctx) => {
    const a = await ctx.db.insert("businesses", { slug: "wrangler", name: "Wrangler Productions", legalName: "Wrangler Productions, a DBA of Hill Creative LLC", createdAt: 0 });
    const b = await ctx.db.insert("businesses", { slug: "storyline", name: "Storyline Creative", legalName: "Storyline Creative LLC", ownerName: "Maya Ortiz", address: "Tulsa, OK", createdAt: 1 });
    const heston = await ctx.db.insert("users", { email: OWNER, name: "Heston", role: "owner" });
    const maya = await ctx.db.insert("users", { email: MAYA, name: "Maya Ortiz" });
    await ctx.db.insert("memberships", { businessId: a, email: OWNER, userId: heston, role: "owner", createdAt: 0 });
    await ctx.db.insert("memberships", { businessId: b, email: MAYA, userId: maya, role: "owner", createdAt: 1 });
    const sess = async (u: Id<"users">) => `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`;
    return { a, b, hestonSub: await sess(heston), mayaSub: await sess(maya) };
  });
  const heston = t.withIdentity({ subject: ids.hestonSub }), maya = t.withIdentity({ subject: ids.mayaSub });
  const store = (bytes: Uint8Array, type: string) => t.run((ctx) => ctx.storage.store(new Blob([bytes], { type })));
  const flush = async () => { vi.useFakeTimers(); await t.finishAllScheduledFunctions(vi.runAllTimers); vi.useRealTimers(); };
  /** One contract with one client signer, sent by this owner. Returns the client's signing link token. */
  const sendContract = async (who: typeof heston, name: string, signer: string) => {
    await who.action(api.sign.adoptSignature, { name, title: "Founder", method: "typed", signatureStorageId: await store(PNG, "image/png"), initialsStorageId: await store(PNG, "image/png") });
    const { documentId } = await who.action(api.sign.create, { storageId: await store(await pdf(), "application/pdf"), fileName: "Agreement.pdf" });
    const versionId = (await who.query(api.sign.get, { documentId }))!.version._id;
    await who.mutation(api.sign.saveLayout, {
      versionId, title: "Service Agreement", signingOrder: "any", payment: null,
      signers: [{ key: "heston", name: "", email: "", order: 1 }, { key: "client", name: "Jordan Sample", email: signer, order: 1 }],
      boxes: [{ id: "c-sign", signer: "client", kind: "sign", page: 0, x: 0.1, y: 0.7, w: 0.3, h: 0.05 }, { id: "o-sign", signer: "heston", kind: "sign", page: 0, x: 0.5, y: 0.7, w: 0.3, h: 0.05 }],
    });
    await who.mutation(api.sign.approve, { versionId });
    await who.mutation(api.sign.send, { versionId });
    await flush();
    const token = (await t.run((ctx) => ctx.db.query("wsSignings").collect())).find((s) => s.documentId === documentId && s.signerKey === "client")!.token;
    return { documentId, token };
  };
  const call = async (op: string, body: Record<string, unknown>) => {
    const r = await t.fetch(`/ws/${op}`, { method: "POST", headers: { "content-type": "application/json", origin: "https://sign.wranglerportal.com" }, body: JSON.stringify(body) });
    return (await r.json()) as Record<string, any>;
  };
  const mcp = async (key: string, method: string, params: Record<string, unknown> = {}) => JSON.stringify(await (await t.fetch("/portal-mcp", {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}`, "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: META } }),
  })).json());
  return { t, ...ids, heston, maya, mails, sendContract, call, mcp, flush };
}

describe("T-6b.1 a signing link names the business that sent it", () => {
  test("ready: the name, legal name and exactly these fields; never Wrangler's for another business", async () => {
    const x = await setup();
    const s = await x.sendContract(x.maya, "Maya Ortiz", "jordan@example.com");
    const open = await x.call("open", { token: s.token });
    expect(open).toMatchObject({ state: "ready", from: "Storyline Creative", legal: "Storyline Creative LLC", logo: null, verified: false });
    expect(Object.keys(open).sort()).toEqual(["email", "expiresAt", "from", "label", "legal", "logo", "signer", "state", "title", "verified"]);
    expect(JSON.stringify(open)).not.toMatch(WRANGLER);
    // the owner's side of the audit trail (which is printed on the signed copy's certificate) names no one else either
    expect(JSON.stringify((await x.maya.query(api.sign.get, { documentId: s.documentId }))!.events)).not.toMatch(WRANGLER);
  });

  test("a business that uploaded its own logos: the signing page gets those, for dark and for light", async () => {
    const x = await setup();
    const store = () => x.t.run((ctx) => ctx.storage.store(new Blob([PNG], { type: "image/png" })));
    const dark = await store(), light = await store();
    await x.t.run((ctx) => ctx.db.patch(x.b, { logoFileId: dark, logoLightFileId: light }));
    const s = await x.sendContract(x.maya, "Maya Ortiz", "jordan@example.com");
    const open = await x.call("open", { token: s.token });
    expect(open.logo.dark).toMatch(/^https?:\/\//);
    expect(open.logo.light).toMatch(/^https?:\/\//);
    // Wrangler, with none uploaded, gets the portal's mark (no logo sent)
    const w = await x.sendContract(x.heston, "Heston Hill", "jordan@example.com");
    expect((await x.call("open", { token: w.token })).logo).toBeNull();
  });

  test("expired, cancelled and locked for good: each message names the sender", async () => {
    const x = await setup();
    const s = await x.sendContract(x.maya, "Maya Ortiz", "jordan@example.com");
    await x.t.run((ctx) => ctx.db.patch(s.documentId, { expiresAt: Date.now() - 1 }));
    const expired = await x.call("open", { token: s.token });
    expect(expired).toMatchObject({ state: "expired", from: "Storyline Creative", message: "This link has expired. Ask Storyline Creative to send it again." });
    expect((await x.call("code", { token: s.token })).error).toBe("This link has expired. Ask Storyline Creative to send it again.");
    await x.t.run((ctx) => ctx.db.patch(s.documentId, { expiresAt: Date.now() + 86_400_000 }));
    // locked for good
    await x.t.run(async (ctx) => { const row = (await ctx.db.query("wsSignings").collect()).find((y) => y.token === s.token)!; await ctx.db.patch(row._id, { lockedUntil: Number.MAX_SAFE_INTEGER }); });
    const locked = await x.call("code", { token: s.token });
    expect(locked).toMatchObject({ code: "locked", error: "This link is locked after too many wrong codes. Ask Storyline Creative to send it again." });
    await x.maya.mutation(api.sign.voidDocument, { documentId: s.documentId, reason: "Scope changed" });
    await x.flush();
    const voided = await x.call("open", { token: s.token });
    expect(voided).toMatchObject({ state: "voided", message: "This document was cancelled by Storyline Creative. The link no longer works." });
    for (const r of [expired, locked, voided]) expect(JSON.stringify(r)).not.toMatch(WRANGLER);
  });

  test("Wrangler's own links read as they always did", async () => {
    const x = await setup();
    const s = await x.sendContract(x.heston, "Heston Hill", "jordan@example.com");
    expect(await x.call("open", { token: s.token })).toMatchObject({ state: "ready", from: "Wrangler Productions", legal: "Wrangler Productions, a DBA of Hill Creative LLC" });
    await x.t.run((ctx) => ctx.db.patch(s.documentId, { expiresAt: Date.now() - 1 }));
    expect((await x.call("open", { token: s.token })).message).toBe("This link has expired. Ask Wrangler Productions to send it again.");
  });
});

describe("T-6b.2 two businesses' links don't cross", () => {
  test("each link answers for its own business, and one's session opens nothing of the other's", async () => {
    const x = await setup();
    const w = await x.sendContract(x.heston, "Heston Hill", "jordan@example.com");
    const s = await x.sendContract(x.maya, "Maya Ortiz", "jordan@example.com");
    expect((await x.call("open", { token: w.token })).from).toBe("Wrangler Productions");
    expect((await x.call("open", { token: s.token })).from).toBe("Storyline Creative");
    // the same person verifies on Wrangler's link; that session is nothing on Storyline's
    expect((await x.call("code", { token: w.token })).sent).toBe(true);
    const code = [...x.mails].reverse().find((m) => m.to === "jordan@example.com" && /code/.test(m.subject))!.subject.match(/^(\d{6})/)![1];
    const session = (await x.call("verify", { token: w.token, code })).session as string;
    expect(session).toBeTruthy();
    expect((await x.call("doc", { token: w.token, session })).title).toBe("Service Agreement");
    expect((await x.call("doc", { token: s.token, session })).code).toBe("session");
    // the code email came from the business whose link asked for it
    expect(x.mails.find((m) => /code/.test(m.subject))!.from).toMatch(/^Wrangler Productions </);
  });

  test("a link whose business no longer exists goes nowhere, under no one's name", async () => {
    const x = await setup();
    const s = await x.sendContract(x.maya, "Maya Ortiz", "jordan@example.com");
    await x.t.run((ctx) => ctx.db.delete(x.b));
    const open = await x.call("open", { token: s.token });
    expect(open).toEqual({ state: "missing", message: "This link doesn't go anywhere." });
    expect(await x.call("code", { token: s.token })).toMatchObject({ code: "missing" });
    expect((await x.call("doc", { token: s.token, session: "x" })).code).toBe("missing");
  });
});

describe("T-6b.3 share links name the business that shared", () => {
  test("an open link, its preview, and a switched-off link; a missing link names no one", async () => {
    const x = await setup();
    const p = await x.maya.mutation(api.library.createProject, { name: "Launch" });
    const videoId = await x.maya.mutation(api.library.createVideo, { projectId: p, title: "Launch Film" });
    const base = { allVersions: true, downloads: true, emailNewVersions: false };
    const link = await x.maya.mutation(api.shares.create, { target: { kind: "video", videoId }, ...base, access: "comment", who: "link" });
    const open = await x.t.query(api.shares.open, { token: link.token });
    expect(open).toMatchObject({ state: "ok", from: "Storyline Creative", logo: null });
    const og = await x.t.query(internal.og.forShare, { token: link.token });
    expect(og.description).toBe("A cut to review from Storyline Creative. Watch, leave notes on exact frames, download.");
    expect(og.siteName).toBe("WranglerPortal");
    await x.maya.mutation(api.shares.setOff, { shareId: link.shareId, off: true });
    expect(await x.t.query(api.shares.open, { token: link.token })).toMatchObject({ state: "off", from: "Storyline Creative" });
    expect(await x.t.query(api.shares.open, { token: "nope" })).toEqual({ state: "missing", label: null, from: null, logo: null });
    expect(JSON.stringify([open, og])).not.toMatch(WRANGLER);
    // a passcode link names no one until the passcode is right
    const gated = await x.maya.mutation(api.shares.create, { target: { kind: "video", videoId }, ...base, access: "comment", who: "link", passcode: "coffeecup" });
    expect(await x.t.query(api.shares.open, { token: gated.token })).toEqual({ state: "passcode", label: null, from: null, logo: null });
  });
});

describe("T-6b.4 a new business's documents start as its own", () => {
  test("the document details come from its own record, never Wrangler's; Wrangler's are unchanged", async () => {
    const x = await setup();
    const mine = await x.maya.query(api.builder.getProfile, {});
    expect(mine).toEqual({ name: "Storyline Creative", legalName: "Storyline Creative LLC", contact: "Maya Ortiz", title: "", email: MAYA, phone: "", address: "Tulsa, OK" });
    expect(await x.heston.query(api.builder.getProfile, {})).toMatchObject({ name: "Wrangler Productions", legalName: "Hill Creative LLC", contact: "Heston Hill" });
    // what the owner saves still wins
    await x.maya.mutation(api.builder.saveProfile, { business: { ...mine, title: "Producer" } });
    expect((await x.maya.query(api.builder.getProfile, {})).title).toBe("Producer");
  });

  test("Wrangler's contract is Wrangler's only: another business is given no starter contract and no clauses (Heston, Dec 5)", async () => {
    const x = await setup();
    expect(await x.maya.mutation(api.builder.ensureStarter, {})).toEqual({ added: false });
    expect(await x.maya.mutation(api.builder.ensureStarter, {})).toEqual({ added: false });
    expect(await x.heston.mutation(api.builder.ensureStarter, {})).toEqual({ added: true });
    const rows = await x.t.run((ctx) => ctx.db.query("wsTemplates").collect());
    expect(rows.filter((r) => r.businessId === x.b)).toEqual([]);
    expect(await x.maya.query(api.builder.listTemplates, {})).toEqual([]);
    const ours = rows.filter((r) => r.businessId === x.a);
    expect(ours).toHaveLength(1);
    expect(JSON.stringify(ours[0].blocks)).toContain("entered into by and between Wrangler Productions, a DBA of Hill Creative LLC (hereinafter");
    const clauses = await x.t.run((ctx) => ctx.db.query("wsClauses").collect());
    expect(clauses.filter((c) => c.businessId === x.b)).toEqual([]);
    expect(clauses.filter((c) => c.businessId === x.a).length).toBeGreaterThan(5);
    // Wrangler's own templates and clauses are never in another business's lists
    expect(JSON.stringify(await x.maya.query(api.builder.listClauses, {}))).not.toMatch(/COMPANY|Oklahoma/);
  });
});

describe("T-6b.5 the connector is the same for every business", () => {
  test("one wording (\"the owner\"), one first line saying whose key it is; nothing of Wrangler's in another business's answers", async () => {
    const x = await setup();
    const { key: ka } = await x.heston.action(api.portalKeys.createKey, {});
    const { key: kb } = await x.maya.action(api.portalKeys.createKey, {});
    const call = (key: string, name: string, args: Record<string, unknown> = {}) => x.mcp(key, "tools/call", { name, arguments: args });
    const theirs = [await x.mcp(kb, "server/discover"), await x.mcp(kb, "tools/list"), await call(kb, "guide"), await call(kb, "site_actions"),
      await call(kb, "send_client_note", { note_id: "nope" }), await call(kb, "site_change", { action: "messages.send", args: {} }), await call(kb, "list_documents")];
    for (const body of theirs) expect(body).not.toMatch(WRANGLER);
    expect(theirs[4]).toContain("Only when the owner asked for it");
    const rules = (body: string) => JSON.parse(body).result.instructions as string;
    expect(rules(theirs[0]).split("\n")[0]).toBe('This key is for Storyline Creative. Its owner is Maya Ortiz. "The owner" below means that person.');
    const ours = [await x.mcp(ka, "server/discover"), await x.mcp(ka, "tools/list"), await call(ka, "guide")];
    expect(rules(ours[0]).split("\n")[0]).toBe('This key is for Wrangler Productions. Its owner is Heston Hill. "The owner" below means that person.'); // MT1: the owner name on its record
    // everything after that first line is word for word the same for both, and names no one
    expect(rules(ours[0]).split("\n").slice(1)).toEqual(rules(theirs[0]).split("\n").slice(1));
    expect(JSON.parse(ours[1]).result.tools).toEqual(JSON.parse(theirs[1]).result.tools);
    expect(ours[2]).toBe(theirs[2]);
    expect(rules(ours[0]).split("\n").slice(1).join("\n") + ours[1] + ours[2]).not.toMatch(/Heston|Hill Creative|\bhe\b|\bhim\b|\bhis\b/);
  });

  test("the argument is owner_ok now; the old name (heston_ok) still works, so older chats and skills don't break", async () => {
    const x = await setup();
    const { key } = await x.heston.action(api.portalKeys.createKey, {});
    const send = async (args: Record<string, unknown>) => x.mcp(key, "tools/call", { name: "send_client_note", arguments: { note_id: "nope", ...args } });
    expect(await x.mcp(key, "tools/list")).toContain("owner_ok");
    expect(await x.mcp(key, "tools/list")).not.toContain("heston_ok");
    expect(await send({})).toContain("Only when the owner asked for it");
    for (const args of [{ owner_ok: "yes, send it" }, { heston_ok: "yes, send it" }]) expect(await send(args)).not.toContain("Only when the owner asked for it"); // past the ask: it now fails on the made-up note instead
  });
});
