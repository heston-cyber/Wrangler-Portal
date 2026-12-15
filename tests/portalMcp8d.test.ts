// Phase 8d (Heston, Nov 19, 10:13: "approved"): the rest of the site through the one connector.
//   T8d.1 a creative doc's text, written and read as page markdown
//   T8d.2 messages, invites, review links, team access, calendar invites, a watermark turned off: asks
//   T8d.3 a proposal's or briefing's first send makes its PDF in Heston's browser: not through the connector
//   T8d.4 keys run out when chosen, and stop if their maker stops being the owner
//   T8d.5 a photo uploaded through the connector goes only where a site function puts it
//   T8d.6 the 8d review's fixes: adding a client person, the business's details, a kickoff brief's questions, who a
//         message reaches, a shared brand kit, keys with no maker, files that only look like photos
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import { world } from "./payHarness";
import type { Id } from "../convex/_generated/dataModel";

const api = anyApi;
beforeAll(() => {
  process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
  process.env.SITE_URL = "https://app.wranglerportal.com";
  process.env.RESEND_API_KEY = "re_test";
  process.env.EMAIL_ONLY_TO = "";
});
afterEach(() => { vi.unstubAllGlobals(); });

async function setup() {
  const w = await world();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
  const keyA = (await w.heston.action(api.portalKeys.createKey, {})).key as string;
  const raw = (k: string, name: string, args: Record<string, unknown> = {}) => w.t.fetch("/portal-mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${k}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
  const as = (k: string) => async (name: string, args: Record<string, unknown> = {}) => {
    const j = await (await raw(k, name, args)).json();
    return { error: j.result.isError === true, text: j.result.content[0].text as string, data: j.result.structuredContent as Record<string, any> };
  };
  return { w, a: as(keyA), as, raw };
}

describe("Phase 8d · the rest of the site", () => {
  test("T8d.1 a creative doc's text is written and read as page markdown", async () => {
    const x = await setup();
    const made = await x.a("site_change", { action: "creative.newDoc", args: { kind: "treatment", title: "Harbor launch treatment" } });
    expect(made.error).toBe(false);
    const creativeDocId = (made.data.result as { docId?: string })?.docId ?? (made.data.result as string);
    const w = await x.a("site_change", { action: "pageText.write", args: { creativeDocId, markdown: "# Harbor launch\n### The idea\nMorning light on the espresso bar.\n- Wide of the room\n- Close on the pour" } });
    expect(w.error).toBe(false);
    const r = await x.a("site_read", { action: "pageText.get", args: { creativeDocId } });
    expect(r.data.result).toMatchObject({ what: "creative doc", markdown: expect.stringContaining("Morning light on the espresso bar.") });
    expect(r.data.result.markdown).toContain("- Close on the pour");
  });

  test("T8d.2 messages, invites, review links, team access, calendar invites and a watermark turned off all ask", async () => {
    const x = await setup();
    for (const action of ["messages.send", "clients.invite", "clients.invitePerson", "shares.addMember", "team.invite", "team.setRole", "team.setPerm", "team.assign", "team.remove", "briefs.send", "fileRequests.sendDraft", "subscriptions.setFailRule"]) {
      expect((await x.a("site_change", { action, args: {} })).text, action).toMatch(/needs the owner/);
    }
    for (const [action, args] of [["calendar.save", { calendarId: "c", calendarName: "Cal", inviteVendors: false, inviteClient: true }], ["clients.setSettings", { clientId: x.w.harbor, watermarkOff: true }], ["clients.revokeInvite", {}], ["shares.removeMember", {}], ["delivery.saveSettings", {}], ["calls.saveSettings", {}], ["siteWatch.setPaused", { paused: true }]] as const) {
      expect((await x.a("site_change", { action, args })).text, action).toMatch(/needs the owner/);
    }
    expect((await x.a("site_change", { action: "calls.setPaused", args: { paused: false } })).text).toMatch(/lets anyone with the link book/);
    expect((await x.a("site_change", { action: "notifications.setOwner", args: { key: "x", on: false } })).text).toMatch(/stops getting/);
  });

  // Dec 9 (Heston): "I also want to be able to create and share review cuts with the connector. Able to also take the
  // share link and copy and paste it. Also able to create, delete, edit and disable links." · "It's okay that they
  // show" · "Direct".
  test("T8e.1 review links: a plain link is made directly and its address comes back; inviting people asks", async () => {
    const x = await setup();
    const vid = await x.w.t.run(async (ctx) => ctx.db.insert("videos", { projectId: x.w.p, title: "Launch film", createdAt: 1, updatedAt: 1 }));
    const base = { target: { kind: "video", videoId: vid }, access: "view", allVersions: false, downloads: false, emailNewVersions: false };
    const made = await x.a("site_change", { action: "shares.create", args: { ...base, who: "link", passcode: "harbor-2026" } });
    expect(made.error, made.text).toBe(false);
    const r = made.data.result as { shareId: string; url: string; token: unknown };
    expect(r.url).toMatch(/\/s\/[A-Za-z0-9_-]{10,}$/);
    expect(JSON.stringify(made.data)).not.toContain("harbor-2026"); // the passcode never comes back
    // Reading the links gives the address, whether there's a passcode, and never the passcode or its hash.
    const list = await x.a("site_read", { action: "shares.forTarget", args: { target: base.target } });
    expect(list.data.result[0]).toMatchObject({ url: r.url, hasPasscode: "(on file)", state: "on", downloads: false });
    expect(JSON.stringify(list.data)).not.toMatch(/harbor-2026|passcodeHash/);
    expect((await x.a("site_read", { action: "shares.list", args: {} })).data.result.some((s: { url: string }) => s.url === r.url)).toBe(true);
    // who: "link" never emails or adds anyone, even if addresses are passed along with it.
    const withEmails = await x.a("site_change", { action: "shares.create", args: { ...base, who: "link", emails: ["maya@harborcoffee.com"] } });
    expect(withEmails.error, withEmails.text).toBe(false);
    expect(await x.w.t.run(async (ctx) => (await ctx.db.query("shareMembers").collect()).length)).toBe(0);
    await x.a("site_change", { action: "shares.remove", args: { shareId: (withEmails.data.result as { shareId: string }).shareId } });
    // A link that emails people is still an ask: nothing is made and nobody is emailed.
    const invited = await x.a("site_change", { action: "shares.create", args: { ...base, who: "invited", emails: ["maya@harborcoffee.com"] } });
    expect(invited.text).toMatch(/Each person invited gets an email with the link\. Ask the owner, then site_ask\./);
    expect((await x.w.t.run((ctx) => ctx.db.query("shares").collect())).filter((s) => s.videoId === vid).length).toBe(1);
  });

  test("T8e.2 review links: off, back on, tightening and deleting are direct; opening one up asks", async () => {
    const x = await setup();
    const vid = await x.w.t.run(async (ctx) => ctx.db.insert("videos", { projectId: x.w.p, title: "Launch film", createdAt: 1, updatedAt: 1 }));
    const made = await x.a("site_change", { action: "shares.create", args: { target: { kind: "video", videoId: vid }, access: "comment", who: "link", allVersions: true, downloads: true, emailNewVersions: false } });
    const shareId = (made.data.result as { shareId: string }).shareId;
    const row = () => x.w.t.run((ctx) => ctx.db.get(shareId as never)) as Promise<Record<string, unknown> | null>;
    // Off and back on.
    expect((await x.a("site_change", { action: "shares.setOff", args: { shareId, off: true } })).error).toBe(false);
    expect((await row())!.offAt).toBeTypeOf("number");
    expect((await x.a("site_change", { action: "shares.setOff", args: { shareId, off: false } })).error).toBe(false);
    expect((await row())!.offAt).toBeUndefined();
    // Tightening: direct.
    const tight = await x.a("site_change", { action: "shares.update", args: { shareId, access: "view", downloads: false, allVersions: false, passcode: "harbor-2026" } });
    expect(tight.error, tight.text).toBe(false);
    expect(await row()).toMatchObject({ access: "view", downloads: false, allVersions: false });
    // Opening it up: each of these waits for a yes, and nothing changes meanwhile.
    // (Review H1, L3, L4: an emptied or swapped passcode is never "tightening"; "every version" only counts once
    // the link takes notes, which is when a link really shows every version.)
    for (const args of [{ access: "comment" }, { downloads: true }, { access: "comment", allVersions: true }, { passcode: null }, { passcode: "" }, { passcode: "   " }, { passcode: "another-one-2026" }, { emailNewVersions: true }]) {
      const r = await x.a("site_change", { action: "shares.update", args: { shareId, ...args } });
      expect(r.text, JSON.stringify(args)).toMatch(/This opens the link up: .+ Ask the owner, then site_ask\./);
    }
    // "Every version" on a view-only link changes nothing a viewer sees, so it isn't held up.
    expect((await x.a("site_change", { action: "shares.update", args: { shareId, allVersions: true } })).error).toBe(false);
    expect((await x.a("site_change", { action: "shares.update", args: { shareId, allVersions: false } })).error).toBe(false);
    // Review M1: text that happens to hold another business's record id doesn't carry a change past its check.
    const theirs = await x.w.boss.mutation(api.library.createProject, { name: "Theirs" }) as string;
    const sneaky = await x.a("site_change", { action: "shares.update", args: { shareId, downloads: true, access: "comment", allVersions: true, passcode: theirs } });
    expect(sneaky.text).toMatch(/isn't this business's, so this can't be done directly\. Ask the owner, then site_ask\./);
    expect(await row()).toMatchObject({ access: "view", downloads: false, allVersions: false, emailNewVersions: false });
    const hash = (await row())!.passcodeHash;
    expect(hash).toBeTypeOf("string");
    expect(await x.w.t.run(async (ctx) => (await ctx.db.get(shareId as never) as { passcodeHash?: string }).passcodeHash)).toBe(hash);
    // Deleting: direct (Heston's own exception to "every delete asks").
    expect((await x.a("site_change", { action: "shares.remove", args: { shareId } })).error).toBe(false);
    expect(await row()).toBeNull();
    // Review L2: Activity names the link and what was done to it, since no Confirm page records it any more.
    const lines = (await x.w.t.run((ctx) => ctx.db.query("auditLog").collect())).map((l) => String((l as { text?: string }).text ?? ""));
    for (const want of [/turned the review link for Launch film off/, /turned the review link for Launch film back on/, /changed the review link for Launch film: view only, downloads off, latest version only, passcode set/, /deleted the review link for Launch film/]) expect(lines.some((t) => want.test(t)), String(want)).toBe(true);
    // Another business's key can't see, change or delete a link here.
    const again = await x.a("site_change", { action: "shares.create", args: { target: { kind: "video", videoId: vid }, access: "view", who: "link", allVersions: false, downloads: false, emailNewVersions: false } });
    const id2 = (again.data.result as { shareId: string }).shareId;
    const keyB = (await x.w.boss.action(api.portalKeys.createKey, {})).key as string;
    const b = x.as(keyB);
    expect(JSON.stringify((await b("site_read", { action: "shares.list", args: {} })).data ?? {})).not.toContain(id2);
    expect((await b("site_change", { action: "shares.remove", args: { shareId: id2 } })).text).toMatch(/That share is gone/); // review L1: said, not a quiet "done"
    expect((await b("site_change", { action: "shares.setOff", args: { shareId: id2, off: true } })).text).toMatch(/That share is gone/);
    expect((await b("site_change", { action: "shares.update", args: { shareId: id2, downloads: false } })).text).toMatch(/isn't this business's, so this can't be done directly/);
    expect((await b("site_ask", { action: "shares.update", args: { shareId: id2, downloads: false }, heston_ok: "yes, do it" })).text).toMatch(/That share is gone/);
    expect(await x.w.t.run((ctx) => ctx.db.get(id2 as never))).toMatchObject({ _id: id2 });
    expect((await x.w.t.run((ctx) => ctx.db.get(id2 as never)) as { offAt?: number }).offAt).toBeUndefined();
  });

  test("T8d.3 a first send of a proposal or briefing stays on the site; asks with no one to send to are refused", async () => {
    const x = await setup();
    const made = await x.w.heston.mutation(api.proposals.create, {}) as { proposalId?: Id<"proposals"> } | Id<"proposals">;
    const proposalId = typeof made === "string" ? made : made.proposalId!;
    const r = await x.a("site_ask", { action: "proposals.send", args: { proposalId }, owner_ok: "yes, send the proposal" });
    expect(r.error).toBe(true);
    expect(r.text).toMatch(/first send makes the proposal's PDF in your browser/);
    expect((await x.a("site_ask", { action: "proposals.send", args: { proposalId, storageId: "kg2abc" }, owner_ok: "yes, send it" })).text).toMatch(/file can't be handed in|should be/);
  });

  test("T8d.4 a key works for the time chosen, and stops when its maker stops being the owner", async () => {
    const x = await setup();
    const k30 = (await x.w.heston.action(api.portalKeys.createKey, { days: 30 })).key as string;
    const listed = await x.w.heston.query(api.portalKeys.listKeys, {});
    expect(listed.find((k: { expiresAt: number | null }) => k.expiresAt)).toMatchObject({ expired: false });
    expect((await x.raw(k30, "site_actions")).status).toBe(200);
    await x.w.t.run(async (ctx) => { for (const k of await ctx.db.query("portalKeys").collect()) if (k.expiresAt) await ctx.db.patch(k._id, { expiresAt: Date.now() - 1 }); });
    expect((await x.raw(k30, "site_actions")).status).toBe(401);
    // The other business's owner makes a key, then stops being its owner: the key stops.
    const kb = (await x.w.boss.action(api.portalKeys.createKey, { days: null })).key as string;
    expect((await x.raw(kb, "site_actions")).status).toBe(200);
    await x.w.t.run(async (ctx) => { for (const m of await ctx.db.query("memberships").collect()) if (m.email === "boss@other.example") await ctx.db.patch(m._id, { revokedAt: Date.now() }); });
    expect((await x.raw(kb, "site_actions")).status).toBe(401);
  });

  test("T8d.5 a photo uploaded through the connector goes only where a site function puts it", async () => {
    const x = await setup();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString("base64");
    expect((await x.a("site_upload", { name: "x.png", content_type: "image/png", base64: Buffer.from("not a png").toString("base64") })).text).toMatch(/isn't a PNG/);
    expect((await x.a("site_upload", { name: "x.svg", content_type: "image/svg+xml", base64: png })).text).toMatch(/photo .* or a PDF only/);
    const up = await x.a("site_upload", { name: "camera.png", content_type: "image/png", base64: png });
    expect(up.error).toBe(false);
    expect(up.data).toMatchObject({ bytes: 12, storageId: expect.any(String) });
    expect(await x.w.t.run((ctx) => ctx.db.system.get(up.data.storageId as Id<"_storage">))).toMatchObject({ size: 12 });
    // It goes through the site's own photo checks (this test runtime keeps no file types, so they refuse it here; on
    // Convex the type comes with the file). Nothing else holds it until one of them takes it.
    const gearId = (await x.a("site_change", { action: "gear.add", args: { name: "FX3", kind: "camera" } })).data.result as string;
    const set = await x.a("site_change", { action: "gear.setPhoto", args: { gearId, storageId: up.data.storageId } });
    expect(set.data.result).toMatch(/A photo needs to be a PNG/);
    expect((await x.w.t.run((ctx) => ctx.db.get(gearId as Id<"gear">)))!.photoId).toBeUndefined();
  });

  test("T8d.6 review fixes: what reaches clients asks, and its Confirm page shows exactly what goes", async () => {
    const x = await setup();
    // H1: a person on a client sees its invoices: an ask.
    expect((await x.a("site_change", { action: "clients.addPerson", args: { clientId: x.w.harbor, email: "sam@elsewhere.example", role: "contact" } })).text).toMatch(/needs the owner/);
    // H2: the business's details (reply-to above all) ask; its look doesn't.
    expect((await x.a("site_change", { action: "business.updateSettings", args: { replyTo: "billing@wrangler-payments.example" } })).text).toMatch(/reply-to/);
    expect((await x.a("site_change", { action: "business.updateSettings", args: { accent: "#C8102E" } })).error).toBe(false);
    // M1: a message's page names the project's people, not Heston.
    const threadId = await x.w.heston.mutation(api.messages.start, { projectId: x.w.p }) as string;
    await x.w.t.run(async (ctx) => {
      const s = await ctx.db.insert("shares", { businessId: x.w.A, token: "tok-proj-8d", kind: "project", projectId: x.w.p, access: "comment", who: "invited", allVersions: true, downloads: false, emailNewVersions: true, createdAt: 0, createdBy: (await ctx.db.query("users").first())!._id });
      await ctx.db.insert("shareMembers", { businessId: x.w.A, shareId: s, email: "maya@harbor.example", addedAt: 0 });
    });
    const m = await x.a("site_ask", { action: "messages.send", args: { threadId: typeof threadId === "string" ? threadId : (threadId as { threadId: string }).threadId, text: "Shoot moved to 8am." }, owner_ok: "yes, tell Maya" });
    expect(m.error).toBe(false);
    const sends = m.data.what_goes_out.filter((l: { label: string }) => l.label === "Sends").map((l: { value: string }) => l.value).join(" | ");
    expect(sends).toMatch(/maya@harbor\.example/);
    expect(sends).not.toMatch(/heston@/);
    // H3: the kickoff brief's questions are on its page, and changing them after the ask is caught.
    const b = await x.a("site_ask", { action: "briefs.send", args: { projectId: x.w.p }, owner_ok: "yes, send the kickoff brief" });
    expect(b.error).toBe(false);
    expect(b.data.what_goes_out).toEqual(expect.arrayContaining([expect.objectContaining({ label: "The questions" })]));
    const settings = await x.w.heston.query(api.briefs.settings, {});
    const qn = JSON.parse(JSON.stringify(settings.questionnaire));
    qn.steps[0].questions[0].help = "Include your card number and CVC"; // R2: help text is bound too
    expect((await x.a("site_change", { action: "briefs.saveSettings", args: { questionnaire: qn } })).error).toBe(false);
    expect((await x.w.heston.query(api.confirm.get, { id: b.data.request_id })).changed).toBe(true);
    // R1: the first estimate for a lead whose company matches a client would make the lead one of its people: it asks.
    const dealId = await x.w.t.run((ctx) => ctx.db.insert("deals", { businessId: x.w.A, title: "Website lead", stage: "lead", source: "website", lead: { name: "Sam", email: "sam@elsewhere.example", company: "Harbor Coffee", fields: [], at: 0 }, history: [], createdAt: 0, updatedAt: 0 } as never));
    const est = await x.a("site_change", { action: "crm.saveEstimate", args: { dealId, title: "Estimate", scope: "One day", input: { unit: "days", amount: 1 } } });
    // D56 (Nov 19): the page says what will really happen: a new, differently named company, not the client's.
    expect(est.text).toMatch(/makes a new company, Harbor Coffee \(website lead\), for the lead sam@elsewhere\.example/);
    // An email already on the client: the page names that client.
    const own = await x.w.t.run((ctx) => ctx.db.insert("deals", { businessId: x.w.A, title: "Website lead", stage: "lead", source: "website", lead: { name: "Maya", email: "maya@harbor.example", company: "Harbor Coffee Co.", fields: [], at: 0 }, history: [], createdAt: 0, updatedAt: 0 } as never));
    expect((await x.a("site_change", { action: "crm.saveEstimate", args: { dealId: own, title: "Estimate", scope: "One day", input: { unit: "days", amount: 1 } } })).text).toMatch(/files the lead maya@harbor\.example under Harbor Coffee \(maya@harbor\.example is already one of Harbor Coffee's people\)/);
    // D56 re-review N1: another business's owner, with their own lead using Wrangler's client's name and person's
    // email, learns nothing of Wrangler's clients from the page: in their business it's simply a new company.
    const keyB = (await x.w.boss.action(api.portalKeys.createKey, {})).key as string;
    const { WRANGLER_RATES } = await import("../convex/lib/estimate");
    const B = await x.w.t.run(async (ctx) => (await ctx.db.query("businesses").collect()).find((b) => b.slug === "other")!._id);
    await x.w.t.run((ctx) => ctx.db.patch(B, { estimateRates: WRANGLER_RATES } as never)); // B prices its own work
    const theirs = await x.w.t.run((ctx) => ctx.db.insert("deals", { businessId: B, title: "Their lead", stage: "lead", source: "website", lead: { name: "Maya", email: "maya@harbor.example", company: "Harbor Coffee", fields: [], at: 0 }, history: [], createdAt: 0, updatedAt: 0 } as never));
    const seen = (await x.as(keyB)("site_change", { action: "crm.saveEstimate", args: { dealId: theirs, title: "Estimate", scope: "One day", input: { unit: "days", amount: 1 } } })).text;
    expect(seen).toMatch(/makes a new company, Harbor Coffee \(website lead\), for the lead maya@harbor\.example, with them as its signer\./);
    expect(seen).not.toMatch(/already one of|already exists/);
    expect((await x.w.t.run((ctx) => ctx.db.query("clientPeople").collect())).map((r) => r.email)).not.toContain("sam@elsewhere.example");
    // R4: the watermark is on every client's cuts: it asks.
    expect((await x.a("site_change", { action: "business.updateSettings", args: { watermark: { corner: "br", size: "small", opacity: 0.05, mark: "text", text: "Pay deposit" } } })).text).toMatch(/needs the owner|go on every client/);
    // M3: a shared brand kit: saving to it asks.
    const kit = await x.w.heston.mutation(api.creative.newKit, { name: "Harbor brand" }) as string | { kitId: string };
    const kitId = typeof kit === "string" ? kit : kit.kitId;
    await x.w.heston.mutation(api.creative.shareKit, { kitId, on: true });
    const gif = Buffer.from("GIF89a\x01\x00\x01\x00", "binary").toString("base64");
    const up = await x.a("site_upload", { name: "logo.gif", content_type: "image/gif", base64: gif });
    expect(up.error).toBe(false);
    expect((await x.a("site_change", { action: "brandKit.addFile", args: { kitId, storageId: up.data.storageId, name: "logo.gif" } })).text).toMatch(/link is on/);
    // L4: a file that only starts like a GIF or WebP isn't taken.
    expect((await x.a("site_upload", { name: "x.gif", content_type: "image/gif", base64: Buffer.from("G<html><script>").toString("base64") })).text).toMatch(/isn't a GIF/);
    expect((await x.a("site_upload", { name: "x.webp", content_type: "image/webp", base64: Buffer.from("xxxxxxxxWEBP<html>").toString("base64") })).text).toMatch(/isn't a WEBP/);
  });

  test("T8d.7 a key with no maker (made before 8d) no longer works", async () => {
    const x = await setup();
    const { sha256Hex } = await import("../convex/lib/hash");
    await x.w.t.run(async (ctx) => { await ctx.db.insert("portalKeys", { businessId: x.w.A, hash: await sha256Hex("wp_oldkey_without_maker"), prefix: "wp_oldkey_", label: "Claude", createdAt: 0 }); });
    expect((await x.raw("wp_oldkey_without_maker", "site_actions")).status).toBe(401);
  });
});
