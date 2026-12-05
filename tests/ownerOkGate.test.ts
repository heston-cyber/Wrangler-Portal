// Phase 9 step 6b (Dec 5): the owner_ok gate through the real HTTP path. Anything that sends, approves, cancels or asks needs the
// owner's words: missing, blank, too short, the wrong type or a look-alike name is refused and makes no request. The old
// argument names (heston_ok, heston_signs) still work. From the independent review of the connector change.
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import { PDFDocument, StandardFonts } from "@cantoo/pdf-lib";
import { world } from "./payHarness";

const api = anyApi;
beforeAll(() => { process.env.SITE_URL = "https://app.wranglerportal.com"; process.env.RESEND_API_KEY = "re_test"; process.env.EMAIL_ONLY_TO = ""; });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

async function pdfB64() {
  const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
  d.addPage([612, 792]).drawText("Agreement {{sign:client}} {{sign:heston}}", { x: 72, y: 700, size: 12, font: f });
  const b = await d.save(); let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s);
}

async function setup() {
  const w = await world();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
  const key = (await w.heston.action(api.portalKeys.createKey, {})).key as string;
  const raw = async (bodyText: string) => {
    const r = await w.t.fetch("/portal-mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: bodyText });
    return JSON.parse(await r.text());
  };
  const call = async (name: string, args: unknown) => {
    const j = await raw(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }));
    return { error: j.result?.isError === true, text: (j.result?.content?.[0]?.text ?? JSON.stringify(j)) as string, data: j.result?.structuredContent };
  };
  const pending = () => w.t.run(async (ctx) => [...(await ctx.db.query("pendingActions").collect()), ...(await ctx.db.query("wsRequests").collect())].length);
  return { w, call, raw, pending };
}

test("gate holds for every send/approve/void/site_ask with missing, blank, non-string, both-names and prototype tricks", async () => {
  const x = await setup();
  const made = await x.call("create_document", { title: "Probe", pdf_base64: await pdfB64(), signers: [{ name: "Dana Doe", email: "dana@client.example" }] });
  expect(made.error, made.text).toBe(false);
  const doc = made.data.document as string;
  const tools: Array<[string, Record<string, unknown>]> = [
    ["approve_document", { document: doc }], ["send_document", { document: doc }], ["void_document", { document: doc }],
    ["send_reminder", { document: doc, signer: "client" }], ["send_client_note", { note_id: "nope" }],
    ["set_version_description", { video: "x", description: "y" }], ["site_ask", { action: "shotLists.remove", args: { listId: "x" } }],
  ];
  const bad: Array<Record<string, unknown>> = [
    {}, { owner_ok: "" }, { owner_ok: "   " }, { owner_ok: "ok" }, { owner_ok: 12345 }, { owner_ok: ["yes send"] }, { owner_ok: { a: "yes send" } },
    { heston_ok: "" }, { heston_ok: "  " }, { heston_ok: true }, { heston_ok: null },
    { owner_ok: "", heston_ok: "yes, go ahead" }, { owner_ok: "  ", heston_ok: "yes, go ahead" }, { owner_ok: null, heston_ok: "yes, go ahead" }, { owner_ok: 7, heston_ok: "yes, go ahead" },
    { said: "yes, go ahead" }, { OWNER_OK: "yes, go ahead" }, { Heston_ok: "yes, go ahead" },
  ];
  const leaks: string[] = [];
  for (const [name, base] of tools) for (const extra of bad) {
    const r = await x.call(name, { ...base, ...extra });
    if (!r.error || !/Ask the owner first/.test(r.text)) leaks.push(`${name} ${JSON.stringify(extra)} -> ${r.text.slice(0, 120)}`);
  }
  // __proto__ smuggling in raw JSON (JSON.parse makes it an own key)
  for (const [name, base] of tools) {
    const body = `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"${name}","arguments":{${Object.entries(base).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`).join(",")},"__proto__":{"owner_ok":"yes, go ahead","heston_ok":"yes, go ahead"}}}}`;
    const j = await x.raw(body);
    if (j.result?.isError !== true || !/Ask the owner first/.test(j.result.content[0].text)) leaks.push(`${name} __proto__ -> ${JSON.stringify(j).slice(0, 160)}`);
  }
  // non-object arguments
  for (const args of ["yes, go ahead", ["yes, go ahead"], 5, null, true]) {
    const r = await x.call("send_client_note", args);
    if (!r.error) leaks.push(`send_client_note args=${JSON.stringify(args)} -> ${r.text.slice(0, 120)}`);
  }
  expect(leaks).toEqual([]);
  expect(await x.pending()).toBe(0); // nothing was even asked
});

test("the old names still reach every gate; old heston_signs:false still means the owner doesn't sign", async () => {
  const x = await setup();
  const made = await x.call("create_document", { title: "Probe", pdf_base64: await pdfB64(), signers: [{ name: "Dana Doe", email: "dana@client.example" }], heston_signs: false });
  expect(made.error, made.text).toBe(false);
  expect(made.data.owner_signs).toBe(false);
  expect((made.data.boxes as Array<{ signer: string }>).some((b) => b.signer === "heston")).toBe(false);
  const u = await x.call("update_document", { document: made.data.document, heston_signs: true, owner_signs: false });
  expect(u.data.owner_signs).toBe(false); // the new name wins
  // approve via old name: makes a request (nothing approved)
  const a = await x.call("approve_document", { document: made.data.document, heston_ok: "yes, approve it" });
  expect(a.text).not.toMatch(/Ask the owner first/);
  expect(a.data?.waiting_for_owner, a.text).toBe(true);
  const status = await x.w.t.run(async (ctx) => (await ctx.db.query("wsDocuments").first())!.status);
  expect(status).toBe("draft");
  const sa = await x.call("site_ask", { action: "shotLists.remove", args: { listId: "x" }, heston_ok: "yes delete it" });
  expect(sa.text).not.toMatch(/Ask the owner first/);
});
