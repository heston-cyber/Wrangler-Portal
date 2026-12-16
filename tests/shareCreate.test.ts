// Dec 16 (Heston's report, SC2): every create that the owner's Create menu reaches refuses a signed-out visitor, a
// client login and a share-link guest. The access matrix (access.test.ts) already covers every public function; this
// names the menu's own so a change to any of them shows up here by name.
import { afterEach, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import { argsFor, call, setup } from "./matrix";

const api = anyApi;
afterEach(() => vi.unstubAllGlobals());
// Invoice, Proposal, Quote, Contract, Shoot, Call sheet, Briefing, Client (and the new project a shoot can make).
const MENU = [
  ["invoices", "create"], ["invoices", "saveDraft"], ["proposals", "create"], ["quotes", "save"], ["quotes", "newLink"], ["sign", "create"],
  ["shoots", "schedule"], ["library", "createProject"], ["callSheets", "create"], ["briefings", "create"], ["library", "createClient"],
] as const;

describe("SC2 the Create menu's functions refuse everyone but the owner and team", () => {
  test("signed out, a client, a share-link guest: refused; nothing written", async () => {
    const { t, ids } = await setup();
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
    const table = argsFor(ids);
    const count = () => t.run(async (ctx) => {
      let n = 0;
      for (const tb of ["invoices", "proposals", "quotes", "wsDocuments", "shoots", "projects", "callSheets", "briefings", "clients"]) n += (await ctx.db.query(tb as never).collect()).length;
      return n;
    });
    const before = await count();
    for (const [who, as] of [["nobody", t], ["client", t.withIdentity({ subject: ids.clientSub })], ["guest", t.withIdentity({ subject: ids.guestSub })]] as const) {
      for (const [mod, fn] of MENU) {
        const key = `${mod}.${fn}`;
        expect(table[key], `${key} has test arguments`).toBeDefined();
        await expect(call(as as never, api[mod][fn], table[key], ""), `${who} ${key}`).rejects.toThrow(/Sign in first|Not allowed/);
      }
    }
    expect(await count()).toBe(before);
  }, 60_000);
});
