// MT3 (Heston, Dec 22: one login, many businesses), T3.6: a private link works for whoever holds it, whatever business
// they're signed in to. Every link page answers a person of another business (its owner, a team member, a client, a vendor)
// with exactly what it answers someone signed out; and the lookup that makes this possible (lib/functions.ts `visit`,
// which reads over every business) is only ever used with a link's secret.
import { beforeAll, describe, expect, test } from "vitest";
import { anyApi } from "convex/server";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Id } from "../convex/_generated/dataModel";
import { internal } from "../convex/_generated/api";
import { sha256Hex } from "../convex/lib/hash";
import { setup } from "./matrix";

const api = anyApi;
beforeAll(() => {
  process.env.SITE_URL = "https://app.wranglerportal.com";
  process.env.CONVEX_SITE_URL = "https://x.convex.site";
});

const convexDir = join(__dirname, "..", "convex");
const sources = ["", "lib/"].flatMap((d) => readdirSync(join(convexDir, d)).filter((f) => f.endsWith(".ts")).map((f) => ({ file: d + f, src: readFileSync(join(convexDir, d + f), "utf8") })));

describe("MT3: private links", { timeout: 30_000 }, () => {
  test("every `visit` looks one record up by its secret, never by an id or a list", () => {
    const uses: string[] = [], bad: string[] = [];
    for (const { file, src } of sources) {
      if (file === "lib/functions.ts") continue;
      src.split("\n").forEach((line, i) => {
        if (!/\bvisit\(/.test(line) || /^\s*(\/\/|\*|\/\*)/.test(line)) return;
        uses.push(`${file}:${i + 1}`);
        // One read, by an index over the secret with eq on it, for one row.
        const ok = /visit\(ctx, \(db\) => db\.query\([\w"]+\)\.withIndex\("(by_token|by_share|by_link|by_link_token|by_pay_token)", \((\w)\) => \2\.eq\("(token|share\.token|link\.token|linkToken|payToken|tokenHash)", (token|hash)\)\)\.(unique|first)\(\)/.test(line);
        if (!ok) bad.push(`${file}:${i + 1} ${line.trim().slice(0, 160)}`);
      });
      // The public booking page names a business by its address; nothing else may use that way in.
      if (/visitPublic\(/.test(src) && file !== "calls.ts") bad.push(`${file} uses visitPublic`);
    }
    expect(bad).toEqual([]);
    expect(uses.length).toBeGreaterThan(15);
  });

  test("T3.6: each link page answers a person of another business as it answers someone signed out", async () => {
    const { t, ids } = await setup();
    const T = (s: string) => `mt3link${s}`.padEnd(24, "0");
    const { subs } = await t.run(async (ctx) => {
      const a = ids.businessId, now = Date.now();
      // Everything the matrix made is this one business's, sent and shared.
      for (const table of ["shares", "videos", "versions", "projects", "wsBuilds", "quotes", "proposals", "invoices", "subscriptions", "plans", "briefings", "creativeDocs", "brandKits", "canvases", "canvasPeople", "deliveries", "deliveryItems", "deliveryAssets", "deliveryLinks", "msgThreads", "messages", "calls", "callSettings", "callSheets", "shoots", "guestPasses", "wsDocuments", "wsVersions", "clients", "clientPeople", "invites", "offerRecipients", "deals", "mktPackets"] as const)
        for (const r of await ctx.db.query(table).collect()) await ctx.db.patch(r._id as Id<"shares">, { businessId: a });
      await ctx.db.patch(a, { name: "Alpha Films", replyTo: "hello@alpha.example" });
      await ctx.db.patch(ids.quoteId, { status: "sent", linkToken: T("quote") } as never);
      await ctx.db.patch(ids.offerPersonId, { token: T("quoteperson"), name: "Pat" });
      await ctx.db.patch(ids.proposalId, { status: "sent", linkToken: T("proposal") } as never);
      await ctx.db.patch(ids.invoiceId, { status: "open", payToken: T("invoice") } as never);
      await ctx.db.patch(ids.briefingId, { status: "sent", linkToken: T("briefing"), sentAt: 1 } as never);
      await ctx.db.insert("briefingRecipients", { businessId: a, briefingId: ids.briefingId, email: "pat@x.example", name: "Pat", token: T("briefperson"), sentAt: 1, opens: 0 } as never);
      await ctx.db.patch(ids.creativeDocId, { share: { token: T("creative"), on: true, fileId: ids.storageId, at: 1 } } as never);
      await ctx.db.patch(ids.docId, { status: "sent", sentVersion: 1 } as never);
      await ctx.db.insert("wsCopies", { businessId: a, documentId: ids.docId, versionNumber: 1, email: "pat@x.example", name: "Pat", token: T("copy"), sentAt: 1, opens: 0 } as never);
      await ctx.db.patch(ids.teamInviteId, { businessId: a, tokenHash: await sha256Hex(`team-invite:${T("team")}`) });
      const deal = await ctx.db.insert("deals", { businessId: a, title: "Lead", stage: "lead", source: "hand", history: [], createdAt: 0, updatedAt: 0 });
      const lead = (await ctx.db.query("msgThreads").collect()).find((x) => x.kind === "lead")!;
      await ctx.db.patch(lead._id, { dealId: deal, token: T("lead") });
      // Beta Films, and one person in each kind of place there.
      const b = await ctx.db.insert("businesses", { slug: "beta", name: "Beta Films", createdAt: 1 });
      const person = async (role: "owner" | "team" | "client" | "vendor") => {
        const email = `${role}@beta.example`;
        const u = await ctx.db.insert("users", { email, name: `Beta ${role}`, role, emailVerificationTime: 1 });
        await ctx.db.insert("memberships", { businessId: b, email, userId: u, role, ...(role === "team" ? { teamRole: "producer" as const, perms: {} } : {}), createdAt: 1 } as never);
        if (role === "vendor") await ctx.db.insert("vendors", { businessId: b, name: "Beta vendor", email, roles: [], rates: [], joinedAt: 1, createdAt: 1, updatedAt: 1 });
        return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: now + 3_600_000 })}`;
      };
      return { subs: { owner: await person("owner"), team: await person("team"), client: await person("client"), vendor: await person("vendor") } };
    });
    const links: Array<[string, unknown, Record<string, unknown>]> = [
      ["review link", api.shares.open, { token: "tok" }],
      ["quote", api.quotes.page, { token: T("quote") }], ["quote, a person's own link", api.quotes.page, { token: T("quoteperson") }],
      ["proposal", api.proposals.page, { token: T("proposal") }],
      ["invoice", api.invoicePay.page, { token: T("invoice") }], ["subscription", api.subscriptions.page, { token: "subtokensubtoken01" }],
      ["briefing", api.briefings.page, { token: T("briefing") }], ["briefing, a person's own link", api.briefings.page, { token: T("briefperson") }],
      ["creative doc", api.creative.sharedDoc, { token: T("creative") }], ["brand kit", api.creative.sharedKit, { token: "matrixkittoken0123456789" }],
      ["marketing packet", api.mktPackets.shared, { token: "matrixpacketlink01234567" }],
      ["board", api.canvas.shared, { token: "matrixcanvaslink01234567" }], ["board, a person's own link", api.canvas.shared, { token: "matrixcanvasperson012345" }],
      ["signed copy", api.signCopies.page, { token: T("copy") }], ["booked call", api.calls.manage, { token: ids.callToken }], ["booking page", api.calls.page, { slug: "SLUG" }],
      ["lead's messages", api.messages.leadPage, { token: T("lead") }], ["call sheet", api.guests.intro, { token: "matrixinvitedtoken01234567" }], ["team invite", api.team.joinPage, { token: T("team") }],
    ];
    const slug = await t.run(async (ctx) => (await ctx.db.get(ids.businessId))!.slug);
    // What only says who's looking: their own name on what they'd write, or whether this signed-in person may see more.
    const plain = (o: unknown) => { const { viewer: _v, guest: _g, signedIn: _s, ...rest } = (o ?? {}) as Record<string, unknown>; return JSON.parse(JSON.stringify(rest).replace(/"https?:[^"]*"/g, '"url"')); };
    const dead: string[] = [], different: string[] = [];
    for (const [name, ref, raw] of links) {
      const args = raw.slug ? { slug } : raw;
      const out = await t.query(ref as never, args as never) as Record<string, unknown> | null;
      if (!out || out.state === "missing") { dead.push(name); continue; }
      for (const [who, sub] of Object.entries(subs)) {
        const theirs = await t.withIdentity({ subject: sub }).query(ref as never, args as never) as unknown;
        try { expect(plain(theirs)).toEqual(plain(out)); } catch { different.push(`${name}, opened by a ${who} of another business: ${JSON.stringify(theirs)?.slice(0, 200)} / signed out: ${JSON.stringify(out).slice(0, 200)}`); }
        const v = (theirs as { viewer?: { kind: string } | null } | null)?.viewer;
        if (v && v.kind !== "client") different.push(`${name}: a ${who} of another business is "${v.kind}" there`);
      }
    }
    expect(dead).toEqual([]); // each fixture is a link that works
    expect(different).toEqual([]);
  });

  test("T3.6: opening another business's plain link never gives a signed-in person's name or email away; its own client is named", async () => {
    const { t, ids } = await setup();
    const { subs } = await t.run(async (ctx) => {
      for (const table of ["shares", "videos", "versions", "projects"] as const) for (const r of await ctx.db.query(table).collect()) await ctx.db.patch(r._id as Id<"shares">, { businessId: ids.businessId });
      const s = (await ctx.db.query("shares").withIndex("by_token", (q) => q.eq("token", "tok")).unique())!;
      await ctx.db.patch(s._id, { downloads: true, who: "link" });
      const b = await ctx.db.insert("businesses", { slug: "beta", name: "Beta Films", createdAt: 1 });
      const person = async (name: string, businessId: Id<"businesses">, role: "owner" | "client") => {
        const email = `${name.toLowerCase()}@beta.example`, u = await ctx.db.insert("users", { email, name, role, emailVerificationTime: 1 });
        await ctx.db.insert("memberships", { businessId, email, userId: u, role, createdAt: 1 });
        return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`;
      };
      return { subs: { Robin: await person("Robin", b, "owner"), Cleo: await person("Cleo", ids.businessId, "client") } };
    });
    const share = { token: "tok" };
    for (const [name, sub] of Object.entries(subs)) {
      const me = t.withIdentity({ subject: sub });
      await me.mutation(api.shares.touch, { token: "tok", kind: "opened" });
      await me.mutation(api.views.beat, { versionId: ids.versionId, session: `session${name}`, watchedSec: 5, posSec: 5, lengthSec: 60, share });
      const dl = await t.run(async (ctx) => (await ctx.db.query("downloads").collect()).length);
      await me.mutation(internal.downloads.record, { versionId: ids.versionId, share, quality: "original", name: "cut.mp4" });
      expect(await t.run(async (ctx) => (await ctx.db.query("downloads").collect()).length)).toBe(dl + 1);
    }
    const kept = await t.run(async (ctx) => JSON.stringify([(await ctx.db.query("shareActivity").collect()), (await ctx.db.query("views").collect()), (await ctx.db.query("downloads").collect())].map((l) => (l as Array<{ who: string }>).map((r) => r.who))));
    expect(kept).not.toContain("Robin"); expect(kept).not.toContain("robin@");
    expect(kept.match(/Someone \(guest\)/g)?.length).toBeGreaterThanOrEqual(3);
    expect(kept.match(/Cleo/g)?.length).toBeGreaterThanOrEqual(3);
  });
});
