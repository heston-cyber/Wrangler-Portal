// Delete my account, AD-T11 (words): the confirm page says what the frames say, for each kind of login
// (Figma A1 · Apps 1314:9862 client, 1315:10018 vendor, 1315:10202 team member). The look is checked on the preview.
import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { linesFor, DELETE_PATH, DONE_PATH } from "../src/modules/account/DeleteAccount";
import { guideOf } from "../convex/lib/helpGuides";

const words = (p: Parameters<typeof linesFor>[0]) => linesFor(p).map((l) => l.text);

describe("Delete my account pages", () => {
  test("a client of one business (1314:9862)", () => {
    expect(words({ kind: "client", label: "Former client", businesses: ["Wrangler Productions"] })).toEqual([
      "Your sign-in, name and phone alerts are removed, on this phone and every other one.",
      "Notes, replies and messages you left stay for Wrangler Productions, shown as \u201cFormer client\u201d.",
      "Signed documents and invoices stay with Wrangler Productions for its records, along with its own contact details for you.",
      "Deleting your account doesn\u2019t cancel a contract or a bill.",
      "This can\u2019t be undone. To use the portal again, you\u2019d need a new invite.",
    ]);
  });
  test("a vendor of two businesses names the other one and the W-9 (1315:10018)", () => {
    const w = words({ kind: "vendor", label: "Former vendor", businesses: ["Wrangler Productions", "Juniper & Ash"] });
    expect(w).toContain("Your W-9 and the invoices you sent stay with each business for its tax records.");
    expect(w).toContain("Deleting your account doesn\u2019t cancel a contract or an unpaid invoice.");
    expect(w).toContain("You use this sign-in with Juniper & Ash too. You\u2019ll be removed from both.");
    expect(w[1]).toContain("\u201cFormer vendor\u201d");
  });
  test("a team member (1315:10202)", () => {
    const w = words({ kind: "team", label: "Former team member", businesses: ["Wrangler Productions"] });
    expect(w).toContain("Projects, tasks and files you worked on stay with Wrangler Productions.");
    expect(w.some((x) => /W-9|bill/.test(x))).toBe(false);
  });
  test("the row is on every Account page, and the pages have their routes", () => {
    for (const f of ["src/modules/clients/ClientSettings.tsx", "src/modules/vendor/VendorWork.tsx", "src/modules/team/TeamPages.tsx", "src/modules/settings/Settings.tsx"])
      expect(readFileSync(f, "utf8")).toContain("<DeleteAccountRow />");
    const app = readFileSync("src/App.tsx", "utf8");
    expect(DELETE_PATH).toBe("/settings/delete-account");
    expect(DONE_PATH).toBe("/account-deleted");
    expect(app.split("settings\\/delete-account").length - 1).toBe(3); // owner, team member, client
    expect(readFileSync("src/modules/vendor/VendorApp.tsx", "utf8")).toContain("settings\\/delete-account");
    // The done page comes before any sign-in check (the login is gone by then).
    expect(app.indexOf("account-deleted")).toBeLessThan(app.indexOf("if (isLoading) return <Loading />"));
  });
  test("Help has the guide", () => {
    expect(guideOf("deleting-your-account")?.audience).toBe("both");
  });
});
