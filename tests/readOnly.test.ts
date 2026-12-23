// MT5 step 4 (Heston, Dec 23, MT5-D9): a read-only business. T5.10: its owner and team can look at everything and export it,
// but no save or action of theirs adds, changes or sends anything; its clients and vendors go on as before. This file calls
// every public function, so a new one is checked the day it's written. What staff may still do is listed here by name.
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { BUSINESS_TABLES } from "../convex/lib/tenancy";
import { READ_ONLY } from "../convex/lib/readOnly";
import { internal } from "../convex/_generated/api";
import { argsFor, call, modules, publicFunctions, setup as matrix } from "./matrix";

const api = anyApi;
beforeAll(() => {
  process.env.ALLOWED_EMAILS = "nobody@x.example";
  process.env.PLATFORM_ADMINS = "admin@platform.example";
  process.env.SITE_URL = "https://app.wranglerportal.com";
  process.env.CONVEX_SITE_URL = "https://x.convex.site";
  process.env.RESEND_API_KEY = "re_test";
  process.env.EMAIL_ONLY_TO = "";
  process.env.DROPBOX_APP_KEY = "k"; process.env.DROPBOX_APP_SECRET = "s";
  process.env.BUNNY_STREAM_LIBRARY_ID = "1"; process.env.BUNNY_STREAM_API_KEY = "b";
  process.env.WP_BILLING = "on";
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

/** The matrix, with its owner and client as people of its business (as sign-up leaves them). */
async function setup() {
  const m = await matrix();
  await m.t.run(async (ctx) => {
    for (const [sub, role] of [[m.ids.ownerSub, "owner"], [(m.ids as unknown as { clientSub: string }).clientSub, "client"]] as const) {
      const u = (await ctx.db.get(sub.split("|")[0] as Id<"users">))!;
      if (!(await ctx.db.query("memberships").collect()).some((x) => x.email === u.email)) await ctx.db.insert("memberships", { businessId: m.ids.businessId, email: u.email!, userId: u._id, role, createdAt: 0 });
    }
  });
  return m;
}
type S = Awaited<ReturnType<typeof setup>>;
const readOnly = ({ t, ids }: S, stage = "readonly") => t.run((ctx) => ctx.db.insert("wpBilling", { businessId: ids.businessId, stage, trialEndsAt: 1, seq: 0, applied: 0, createdAt: 0, updatedAt: 0 } as never));
const snapshot = ({ t }: S, biz: string) => t.run(async (ctx) => {
  const out: Record<string, string> = {};
  for (const table of BUSINESS_TABLES) out[table] = JSON.stringify(((await ctx.db.query(table as never).collect()) as Array<{ businessId?: string }>).filter((r) => r.businessId === biz || r.businessId === undefined));
  return out;
});

/** Every save and action marked as still allowed, read from the code. */
const always = readdirSync("convex").filter((f) => f.endsWith(".ts")).flatMap((f) => [...readFileSync(`convex/${f}`, "utf8").matchAll(/export const (\w+) = (?:mutation|action)\(\{ whenReadOnly: true/g)].map((m) => `${f.slice(0, -3)}.${m[1]}`)).sort();
const ALWAYS = `
  bell.here bell.markAllRead bell.markRead bell.phoneAllOff bell.setPref bell.subscribe
  bell.unsubscribe briefings.markRead briefings.opened briefings.setLinkOff budgetBank.disconnect budgetTax.logExport calendar.calendars
  calendar.disconnect calendarAccounts.remove calendarAccounts.setRemoved callSheets.endGuest callSheets.opened callSheets.removeGuest canvas.opened
  canvas.removePerson canvas.stopSharing channels.leave channels.read channels.removePerson channels.setAlerts clients.removePerson clients.revokeInvite
  delivery.assetUrl delivery.downloaded deliveryLinks.opened deliveryLinks.remove dropbox.disconnect emails.setMine guests.opened handBack.removePasskey
  handBack.setPin handBack.signOutHere handBack.unlockWithPin inbox.markAllRead inbox.markRead invoicePay.markViewed invoicePay.ownerLink
  invoicePay.refresh library.downloadLink library.markOpened library.reportFrameCount messages.read notifications.setOwner payments.disconnect
  payments.refresh player.fileFailed player.log portalKeys.revokeKey posts.dropboxThumbs posts.fileUrl prefs.set projects.dropboxFiles
  proposals.markViewed proposals.stopLink push.ensureKey quotes.markViewed quotes.stopLink r1results.report register.removeSheetKey reports.logExport
  secondStep.checkCode security.seenDevice setup.hide setupTrack.finish setupTrack.macDone setupTrack.skip setupTrack.walked shares.remove shares.removeMember shares.setOff shares.touch shares.unlock signCopies.opened
  signDone.downloadAudit social.disconnect subscriptions.cancel subscriptions.pause sunPlanner.area sunPlanner.find team.cancelInvite team.remove
  testimonials.markRead twoStep.resetMember users.setName users.setTools users.switchSide vendorPayouts.balance vendorPayouts.checkNow vendorSun.area
  vendors.archive views.beat wsArchive.disconnect yourData.cancelDeletion yourData.cancelExport yourData.exportLink yourData.finalExportLink
  yourData.requestExport yourData.scheduleDeletion zoom.disconnect
`.split(/\s+/).filter(Boolean);

describe("T5.10 a read-only business", { timeout: 60_000 }, () => {
  test("what its staff may still do, by name (a new one is a decision, not an accident)", () => { expect(always).toEqual(ALWAYS); });

  test("the tests that call every public function find every one there is", async () => {
    const found = new Set(publicFunctions().map((f) => f.key)), missed: string[] = [];
    for (const [path, load] of Object.entries(modules)) {
      const file = path.replace("../convex/", "").replace(/\.ts$/, "");
      if (file.includes("_generated") || file.includes(".test") || file === "auth") continue;
      for (const [name, f] of Object.entries((await load()) as Record<string, { isPublic?: boolean }>)) if (f?.isPublic && !found.has(`${file.replace(/\//g, ".")}.${name}`)) missed.push(`${file}.${name}`);
    }
    expect(missed).toEqual([]);
  });

  for (const who of ["owner", "producer", "editor", "bookkeeper"] as const) {
    test(`${who}: nothing else they call changes or sends anything`, async () => {
      const s = await setup(), { t, ids } = s, sent: string[] = [];
      vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => { if (init?.method && init.method !== "GET" && !/"value":"code"/.test(String(init.body ?? ""))) sent.push(String(url)); /* (their own login's code goes out whatever their business is) */ return new Response("{}", { status: 500 }); }));
      await readOnly(s);
      const as = t.withIdentity({ subject: { owner: ids.ownerSub, producer: ids.producerSub, editor: ids.editorSub, bookkeeper: ids.bookkeeperSub }[who] });
      const table = argsFor(ids), changed: string[] = [];
      let before = await snapshot(s, ids.businessId), refused = 0, read = 0;
      for (const f of publicFunctions()) {
        if (!table[f.key] || always.includes(f.key)) continue;
        const n = sent.length;
        try { await call(as, f.ref, table[f.key], ""); read++; } catch (e) { if (String((e as Error).message).includes(READ_ONLY)) refused++; }
        const after = await snapshot(s, ids.businessId), diff = Object.keys(before).filter((k) => before[k] !== after[k]);
        if (diff.length || sent.length > n) changed.push(`${f.key}: ${diff.join(", ")}${sent.length > n ? ` sent ${sent.slice(n).join(" ")}` : ""}`);
        before = after;
      }
      expect(changed).toEqual([]);
      expect(refused).toBeGreaterThan(who === "owner" ? 100 : 5);
      expect(read).toBeGreaterThan(20);
    });
  }
});
