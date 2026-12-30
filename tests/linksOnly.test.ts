// C-197 (Heston, Dec 30): "Make links, don't email" in Sign. The same send, only the owner emails the links. What a signer
// does with one is the same, step for step (tests/signing.test.ts holds those steps; they're unchanged).
//   LO1 the owner signs, the links work, nobody is emailed or told in the portal
//   LO2 nobody can be copied; one signer can be emailed after all; a cancel tells only them; the next send is a usual one
//   LO3 one after another: the next link starts working without an email, and the owner hears
import { convexTest } from "convex-test";
import { PDFDocument, StandardFonts } from "@cantoo/pdf-lib";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");
const OWNER = "owner@north.example";
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
type Mail = { to: string; subject: string };

beforeEach(() => { vi.stubEnv("ALLOWED_EMAILS", OWNER); vi.stubEnv("RESEND_API_KEY", "re_test"); vi.stubEnv("SITE_URL", "https://app.wranglerportal.com"); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); });

async function setup(order: "any" | "sequence" = "any") {
  const t = convexTest(schema, modules), mails: Mail[] = [], texts: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== "https://api.resend.com/emails") return new Response("{}", { status: 500 });
    const b = JSON.parse(String(init?.body)); mails.push({ to: b.to[0], subject: b.subject }); texts.push(String(b.text ?? b.html));
    return new Response(JSON.stringify({ id: "em" }), { status: 200 });
  });
  const subject = await t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email: OWNER, name: "Robin North", role: "owner" });
    return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`;
  });
  const me = t.withIdentity({ subject });
  const store = (b: BlobPart, type: string) => t.run((ctx) => ctx.storage.store(new Blob([b], { type })));
  const png = () => store(Uint8Array.from(atob(PNG_B64), (c) => c.charCodeAt(0)), "image/png");
  const d = await PDFDocument.create();
  d.addPage([612, 792]).drawText("Agreement", { x: 72, y: 700, size: 12, font: await d.embedFont(StandardFonts.Helvetica) });
  await me.action(api.sign.adoptSignature, { name: "Robin North", title: "Founder", method: "typed", signatureStorageId: await png(), initialsStorageId: await png() });
  const { documentId } = await me.action(api.sign.create, { storageId: await store((await d.save()) as BlobPart, "application/pdf"), fileName: "Agreement.pdf" });
  const get = async () => (await me.query(api.sign.get, { documentId }))!;
  const versionId = (await get()).version._id;
  await me.mutation(api.sign.saveLayout, {
    versionId, title: "Service Agreement", signingOrder: order, payment: null,
    signers: [{ key: "heston", name: "", email: "", order: 1 }, { key: "client", name: "Jordan Sample", email: "jordan@example.com", order: 1 }, { key: "client2", name: "Casey Lee", email: "casey@example.com", order: 2 }],
    boxes: [
      { id: "j-ini", signer: "client", kind: "initials", page: 0, x: 0.1, y: 0.2, w: 0.1, h: 0.03 },
      { id: "j-sign", signer: "client", kind: "sign", page: 0, x: 0.1, y: 0.7, w: 0.3, h: 0.05 },
      { id: "c-sign", signer: "client2", kind: "sign", page: 0, x: 0.1, y: 0.8, w: 0.3, h: 0.05 },
      { id: "o-sign", signer: "heston", kind: "sign", page: 0, x: 0.5, y: 0.9, w: 0.3, h: 0.05 },
    ],
  });
  await me.mutation(api.sign.approve, { versionId });
  const flush = async () => { vi.useFakeTimers(); await t.finishAllScheduledFunctions(vi.runAllTimers); vi.useRealTimers(); };
  const links = async (more: object = {}) => { const r = await me.mutation(api.sign.send, { versionId, linksOnly: true, ...more }); await flush(); return r; };
  const call = async (op: string, body: object) => (await (await t.fetch(`/ws/${op}`, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.1", origin: "https://sign.wranglerportal.com" }, body: JSON.stringify(body) })).json()) as Record<string, any>;
  const tokens = async () => Object.fromEntries((await t.run((ctx) => ctx.db.query("wsSignings").collect())).map((s) => [s.signerKey, s.token]));
  const verified = async (token: string, email: string) => {
    await call("code", { token });
    const code = [...mails].reverse().find((m) => m.to === email && /code/.test(m.subject))!.subject.match(/^(\d{6})/)![1];
    return (await call("verify", { token, code })).session as string;
  };
  const adopt = (token: string, session: string, name: string) => call("adopt", { token, session, name, method: "typed", signature: PNG_B64, initials: PNG_B64 });
  return { t, me, mails, texts, documentId, versionId, get, flush, links, call, tokens, verified, adopt };
}

describe("make links, don't email", () => {
  test("LO1 the owner signs, the links work, and nobody is emailed or told in the portal", async () => {
    const x = await setup();
    expect((await x.links({ expiresInDays: 14 })).sent).toBe(2);
    expect(x.mails).toEqual([]);
    expect(await x.t.run((ctx) => ctx.db.query("inboxItems").collect())).toEqual([]);
    const d = await x.get(), { client } = await x.tokens();
    expect(d.doc).toMatchObject({ status: "sent", linksOnly: true });
    expect(d.version.ownerSignedAt).toBeTruthy();
    expect(d.signings.map((s) => [s.key, s.status, s.lastEmailAt])).toEqual([["client", "sent", null], ["client2", "sent", null]]);
    expect(d.events.filter((e) => e.kind === "sent").map((e) => /not emailed/.test(e.detail ?? ""))).toEqual([true, true]);
    expect(d.events.some((e) => e.kind === "email_delivered_to_resend")).toBe(false);
    expect(d.chain.ok).toBe(true);
    expect(d.signings[0]!.link).toBe(`https://sign.wranglerportal.com/${client}`);
    expect(await x.call("open", { token: client })).toMatchObject({ state: "ready", verified: false });
  });

  test("LO2 nobody can be copied; one signer can be emailed after all; a cancel tells only them; the next send is a usual one", async () => {
    const x = await setup();
    await expect(x.me.mutation(api.sign.send, { versionId: x.versionId, linksOnly: true, cc: [{ email: "boss@example.com" }] })).rejects.toThrow(/copied/);
    await x.links();
    const email = async () => { await x.me.mutation(api.sign.resend, { documentId: x.documentId, signerKey: "client" }); await x.flush(); };
    await email();
    expect(x.mails).toEqual([{ to: "jordan@example.com", subject: expect.stringMatching(/^Please sign/) }]);
    await x.t.run(async (ctx) => { for (const s of await ctx.db.query("wsSignings").collect()) if (s.lastEmailAt) await ctx.db.patch(s._id, { lastEmailAt: s.lastEmailAt - 120_000 }); });
    await email();
    expect((await x.get()).events.filter((e) => e.kind === "reminder_sent")).toHaveLength(1);
    x.mails.length = 0;
    await x.me.mutation(api.sign.voidDocument, { documentId: x.documentId });
    await x.flush();
    expect(x.mails.map((m) => m.to)).toEqual(["jordan@example.com"]);
    await x.me.mutation(api.sign.revise, { documentId: x.documentId });
    const versionId = (await x.get()).version._id;
    await x.me.mutation(api.sign.approve, { versionId });
    x.mails.length = 0;
    await x.me.mutation(api.sign.send, { versionId });
    await x.flush();
    expect(x.mails.map((m) => m.to).sort()).toEqual(["casey@example.com", "jordan@example.com"]);
    expect((await x.get()).doc.linksOnly).toBeUndefined();
  });

  test("LO3 one after another: no step is skipped, the next link starts working without an email, and the owner hears", async () => {
    const x = await setup("sequence");
    await x.links();
    const { client, client2 } = await x.tokens();
    expect((await x.call("open", { token: client2 })).state).not.toBe("ready");
    const s = await x.verified(client!, "jordan@example.com");
    expect((await x.call("sign", { token: client, session: s, agreed: true })).error).toMatch(/sign electronically/);
    await x.call("consent", { token: client, session: s, agreed: true });
    await x.adopt(client!, s, "Jordan Sample");
    expect((await x.call("sign", { token: client, session: s, agreed: true })).error).toMatch(/initial/);
    await x.call("initial", { token: client, session: s, boxId: "j-ini" });
    x.mails.length = 0;
    expect(await x.call("sign", { token: client, session: s, agreed: true })).toMatchObject({ ok: true, complete: false });
    await x.flush();
    expect(x.mails.map((m) => m.to)).toEqual([OWNER]); // the owner hears it's signed; the next signer isn't emailed
    expect(x.texts.at(-1)).toMatch(/Casey Lee can sign now/); // and that the next link is theirs to send
    expect((await x.call("open", { token: client2 })).state).toBe("ready");
    expect((await x.get()).events.some((e) => e.kind === "sent" && /their turn\. It was not emailed/.test(e.detail ?? ""))).toBe(true);
    const c = await x.verified(client2!, "casey@example.com");
    await x.call("consent", { token: client2, session: c, agreed: true });
    await x.adopt(client2!, c, "Casey Lee");
    expect(await x.call("sign", { token: client2, session: c, agreed: true })).toMatchObject({ ok: true, complete: true });
  });
});
