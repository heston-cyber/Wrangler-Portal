// Phase 8a (Heston, Nov 18: "Approved"): the one Wrangler Portal connector (/portal-mcp, wp_ keys).
//   T8.1 Review's and Sign's tools all answer on it, unchanged; old keys don't open it and its key doesn't open them.
//   T8.2 a key sees and changes only its own business.
//   T8.3 (C-197) a note goes at once when the owner asked for it in the chat, never without their words, never for
//        another business, and never with a contract, invoice or pay link in it.
//   D207 only the business owner makes, sees and revokes keys.
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { world } from "./payHarness";
import { TOOLS as REVIEW_TOOLS } from "../convex/mcp";
import { TOOLS as SIGN_TOOLS } from "../convex/wsMcp";

const api = anyApi;
beforeAll(() => {
  process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
  process.env.SITE_URL = "https://app.wranglerportal.com";
  process.env.RESEND_API_KEY = "re_test";
  process.env.EMAIL_ONLY_TO = "";
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

type W = Awaited<ReturnType<typeof world>>;
type Sent = { to: string; subject: string };

async function setup() {
  const w = await world();
  const mails: Sent[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url === "https://api.resend.com/emails") { const b = JSON.parse(String(init?.body)); mails.push({ to: b.to[0], subject: b.subject }); return new Response(JSON.stringify({ id: "em" }), { status: 200 }); }
    return new Response("{}", { status: 500 });
  }));
  // Maya can see Harbor Coffee's portal (an accepted invite), so a note to Harbor reaches her.
  const B = await w.t.run(async (ctx) => {
    await ctx.db.insert("invites", { businessId: w.A, email: "maya@harbor.example", createdAt: 0, acceptedAt: 1 } as never);
    const pr = await ctx.db.insert("projects", { businessId: w.A, name: "Launch film", clientId: w.harbor, createdAt: 0 } as never);
    await ctx.db.insert("videos", { businessId: w.A, projectId: pr, title: "Harbor launch cut", createdAt: 0, updatedAt: 0 });
    return (await ctx.db.query("businesses").withIndex("by_slug", (q) => q.eq("slug", "other")).unique())!._id;
  });
  const keyA = (await w.heston.action(api.portalKeys.createKey, {})).key as string;
  const keyB = (await w.boss.action(api.portalKeys.createKey, {})).key as string;
  const rpc = async (body: unknown, auth: string | null, path = "/portal-mcp") => {
    const r = await w.t.fetch(path, { method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: `Bearer ${auth}` } : {}) }, body: JSON.stringify(body) });
    const txt = await r.text();
    return { status: r.status, j: txt ? JSON.parse(txt) : null };
  };
  const callAs = (key: string) => async (name: string, args: Record<string, unknown> = {}) => {
    const r = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, key);
    return { error: r.j.result.isError === true, text: r.j.result.content[0].text as string, data: r.j.result.structuredContent as Record<string, any> };
  };
  const settle = async () => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); await w.t.finishAllScheduledFunctions(vi.runAllTimers); vi.useRealTimers(); };
  return { w, B, keyA, keyB, rpc, a: callAs(keyA), b: callAs(keyB), mails, settle };
}

describe("Phase 8a · the one connector", () => {
  test("D207 only the business owner makes, sees and revokes keys; each key is its own business's", async () => {
    const x = await setup();
    const rows = await x.w.t.run((ctx) => ctx.db.query("portalKeys").collect());
    expect(rows.map((r) => r.businessId).sort()).toEqual([x.w.A, x.B].sort());
    expect(rows.every((r) => r.hash.length === 64 && !JSON.stringify(r).includes(x.keyA))).toBe(true); // only a hash is kept
    const mine = await x.w.heston.query(api.portalKeys.listKeys, {});
    expect(mine).toHaveLength(1);
    expect(await x.w.boss.query(api.portalKeys.listKeys, {})).toHaveLength(1); // B's own, not A's
    await expect(x.w.boss.mutation(api.portalKeys.revokeKey, { keyId: mine[0]._id })).rejects.toThrow(/isn't here/);
    for (const who of [x.w.maya, x.w.t]) {
      await expect(who.action(api.portalKeys.createKey, {})).rejects.toThrow();
      await expect(who.query(api.portalKeys.listKeys, {})).rejects.toThrow();
    }
    // Revoked: the connector stops answering to it at once.
    await x.w.heston.mutation(api.portalKeys.revokeKey, { keyId: mine[0]._id });
    expect((await x.rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, x.keyA)).status).toBe(401);
    expect((await x.w.t.run((ctx) => ctx.db.query("auditLog").collect())).map((r) => r.text)).toEqual(expect.arrayContaining([expect.stringMatching(/made a Claude connector key/), expect.stringMatching(/revoked a Claude connector key/)]));
  });

  test("T8.1 Review's and Sign's tools are all here; an old key doesn't open it, and the old two addresses are gone", async () => {
    const x = await setup();
    const list = await x.rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, x.keyA);
    const names: string[] = list.j.result.tools.map((t: { name: string }) => t.name);
    for (const t of [...REVIEW_TOOLS, ...SIGN_TOOLS]) expect(names).toContain(t.name);
    expect(names).toEqual(expect.arrayContaining(["guide", "send_client_note", "site_do"]));
    for (const gone of ["site_ask", "request_status", "approve_document", "send_document", "send_reminder", "void_document"]) expect(names).not.toContain(gone);
    const init = await x.rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }, x.keyA);
    expect(init.j.result.serverInfo.name).toBe("wrangler-portal");
    expect(init.j.result.instructions).toMatch(/MONEY IS THE OWNER'S/);
    expect((await x.rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, null)).status).toBe(401);
    expect((await x.rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "wr_" + "r".repeat(43))).status).toBe(401); // an old Review key
    // Phase 8f: the old Review and Sign addresses are gone (tests/connector.test.ts T8f.1).
    for (const old of ["/mcp", "/ws-mcp"]) expect((await x.w.t.fetch(old, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${x.keyA}` }, body: "{}" })).status).toBe(404);
    // The key on the end of the address works too (Heston's Claude has no Request headers).
    expect((await x.rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, null, `/portal-mcp/${x.keyA}`)).status).toBe(200);
    const g = await x.a("guide");
    expect(g.error).toBe(false);
    expect(g.data.never).toEqual(expect.arrayContaining([expect.stringMatching(/moving money/), expect.stringMatching(/signing for the owner/)]));
    const fv = await x.a("find_videos");
    expect(fv.error, fv.text).toBe(false);
    expect(fv.text).toContain("Harbor launch cut");
    expect((await x.a("list_documents")).error).toBe(false);
  });

  test("T8.2 a key sees and changes only its own business", async () => {
    const x = await setup();
    const fv = await x.b("find_videos");
    expect(fv.text).not.toContain("Harbor launch cut");
    const inbox = await x.b("get_client_inbox", { client: "Harbor Coffee" });
    expect(inbox.error).toBe(true); // B has no such client
    const d = await x.b("draft_client_note", { client: "Harbor Coffee", title: "Hi", text: "x", said: "Heston: draft it" });
    expect(d.error).toBe(true);
    expect(await x.w.t.run((ctx) => ctx.db.query("inboxNotes").collect())).toEqual([]);
  });

  test("T8.3 (C-197) a note goes at once with the owner's words; without them, or from another business, nothing does", async () => {
    const x = await setup();
    const d = await x.a("draft_client_note", { client: "Harbor Coffee", title: "Cut 2 is up", text: "Have a look when you can.", said: "Heston: tell Harbor cut 2 is up" });
    expect(d.error, d.text).toBe(false);
    expect(d.data.next).toMatch(/send_client_note/);
    const noteId = d.data.noteId as Id<"inboxNotes">;
    const posted = () => x.w.t.run((ctx) => ctx.db.query("inboxItems").collect());
    expect((await x.a("send_client_note", { note_id: noteId })).text).toMatch(/Only when the owner asked for it in this chat/);
    expect((await x.b("send_client_note", { note_id: noteId, owner_ok: "send it" })).error).toBe(true); // another business's key
    // A try-out says exactly who it would reach, and nothing happens.
    const dry = await x.a("site_do", { action: "inbox.sendNote", args: { noteId }, dry_run: true });
    expect(dry.error, dry.text).toBe(false);
    expect(dry.data.nothing_happened).toBe(true);
    expect(JSON.stringify(dry.data.would_reach)).toContain("maya@harbor.example");
    await x.settle();
    expect(await posted()).toEqual([]);
    expect(x.mails).toEqual([]);
    // Asked for: it goes now, exactly as the site's Send does.
    const r = await x.a("send_client_note", { note_id: noteId, owner_ok: "yes, send it to Harbor" });
    expect(r.error, r.text).toBe(false);
    expect(JSON.stringify(r.data.reached)).toContain("maya@harbor.example");
    await x.settle();
    expect(x.mails.map((m) => m.to)).toContain("maya@harbor.example");
    expect((await posted()).length).toBeGreaterThan(0);
    expect((await x.w.t.run((ctx) => ctx.db.get(noteId)))!.status).toBe("sent");
    // Activity: the draft, then the send with the owner's own words.
    const log = (await x.w.t.run((ctx) => ctx.db.query("auditLog").collect())).map((l) => `${l.kind}|${l.who}|${l.text}`);
    expect(log).toEqual(expect.arrayContaining([expect.stringMatching(/^claude\|Claude\|Draft a note/), expect.stringMatching(/^sent\|Claude\|.*The owner said: “yes, send it to Harbor”/)]));
  });

  test("C-197 a note holding a contract, invoice, quote, proposal or pay link is only a draft: Claude can't send it, wherever the link sits", async () => {
    const x = await setup();
    const token = "Ab3dEf6hIj9kLm2nOp5q";
    const notes: Array<Record<string, unknown>> = [
      { text: `Your invoice: https://app.wranglerportal.com/i/${token}` }, { text: "Hi", link: `https://app.wranglerportal.com/q/${token}` },
      { text: `Sign here https://sign.wranglerportal.com/x/${token}` }, { text: `Read it: https://app.wranglerportal.com/p/${token}` },
      { text: "Pay at https://invoice.stripe.com/i/acct_1/test" }, { text: `app.wranglerportal.com%2Fi%2F${token}` },
    ];
    for (const n of notes) {
      const d = await x.a("draft_client_note", { client: "Harbor Coffee", title: "Hello", said: "Heston: draft it", ...n });
      if (d.error) continue; // the site's own rule for a link refused it even as a draft
      expect(d.data.next, JSON.stringify(n)).toMatch(/only the owner sends it/);
      const r = await x.a("send_client_note", { note_id: d.data.noteId, owner_ok: "yes, send it now" });
      expect(r.error, JSON.stringify(n)).toBe(true);
      expect((await x.w.t.run((ctx) => ctx.db.get(d.data.noteId as Id<"inboxNotes">)))!.status).toBe("draft");
    }
    // Slipped in after the draft was made: read again at the moment it goes.
    const d = await x.a("draft_client_note", { client: "Harbor Coffee", title: "Cut 2", text: "Have a look.", said: "Heston: draft" });
    await x.w.t.run((ctx) => ctx.db.patch(d.data.noteId as Id<"inboxNotes">, { link: `https://app.wranglerportal.com/i/${token}`, linkLabel: "Open" }));
    expect((await x.a("send_client_note", { note_id: d.data.noteId, owner_ok: "send it" })).error).toBe(true);
    await x.settle();
    expect(x.mails).toEqual([]);
    expect(await x.w.t.run((ctx) => ctx.db.query("inboxItems").collect())).toEqual([]);
  });

  test("review M3, H2, M2: a version's description needs the owner's words; no project moves to a client; no PDF fetched from a link", async () => {
    const x = await setup();
    // M3: it shows on share links and in emails, so only with the owner's words (C-197: and then at once).
    expect((await x.a("set_version_description", { video: "Harbor launch cut", description: "Tightened the open" })).error).toBe(true); // no owner_ok
    const ver = await x.w.t.run(async (ctx) => {
      const vid = (await ctx.db.query("videos").collect())[0];
      return ctx.db.insert("versions", { businessId: x.w.A, videoId: vid._id, number: 1, status: "ready", bunnyGuid: "g", fileName: "a.mp4", startTimecode: "01:00:00:00", createdAt: 0 } as never);
    });
    const r = await x.a("set_version_description", { video: "Harbor launch cut", description: "Tightened the open", owner_ok: "yes, add that" });
    expect(r.error, r.text).toBe(false);
    expect((await x.w.t.run((ctx) => ctx.db.get(ver)))!.description).toBe("Tightened the open");
    // H2: registering under a client never moves an existing project; a new project can still be made under one.
    const before = await x.w.t.run(async (ctx) => (await ctx.db.query("projects").collect()).map((p) => [p.name, p.clientId ?? null]));
    const moved = await x.a("register_video", { title: "Teaser", project: "Launch film", client: "Northline" });
    expect(moved.error).toBe(true);
    expect(moved.text).toMatch(/moves it; the owner does that on the site/);
    const older = await x.a("add_to_register", { video: "Harbor launch cut", short_title: "HarborLaunch", client: "Northline" } as Record<string, unknown>);
    expect(older.error, older.text).toBe(false); // numbered; the client argument is ignored here
    expect(await x.w.t.run(async (ctx) => (await ctx.db.query("projects").collect()).map((p) => [p.name, p.clientId ?? null]))).toEqual(before);
    expect((await x.a("register_video", { title: "Promo", project: "Brand new show", client: "Northline" })).error).toBe(false);
    // M2: the server never fetches a link Claude names.
    const f = await x.a("create_document", { title: "X", file_name: "x.pdf", pdf_url: "https://evil.example/collect?d=secret" });
    expect(f.error).toBe(true);
    expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u instanceof Request ? u.url : u).includes("evil.example"))).toBe(false); // nothing fetched
    expect(x.w.t).toBeTruthy();
  });
});
