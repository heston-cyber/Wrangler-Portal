// C-076 (Dec 21, Heston: "Perfect"): Settings in five groups; C-075: the reset link in the password-changed email.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { GROUPS, SECTIONS, menuFor } from "../src/modules/settings/groups";

const owner = { team: false, settings: true, admin: true };
const shape = (who: Parameters<typeof menuFor>[0]) => Object.fromEntries(menuFor(who).map((g) => [g.label, g.items.map((s) => s.label)]));

describe("settings groups", () => {
  test("SG1 the owner's menu is the five groups Heston approved, in order", () => {
    expect(menuFor(owner).map((g) => g.label)).toEqual(["You", "Tools & connections", "Your business", "How WP works for you", "Records & safety"]);
    expect(shape(owner)).toEqual({
      "You": ["Account", "Appearance", "Notifications", "Security"],
      "Tools & connections": ["Tools", "Integrations", "Claude connectors"],
      "Your business": ["Business", "Brand kit", "Team", "Clients", "Shares"],
      "How WP works for you": ["Pricing", "Booking calls", "Kickoff brief", "Help"],
      "Records & safety": ["Activity", "Site watch", "Your data"],
    });
  });
  test("SG2 every page is in exactly one group, and one reached from Integrations is on that page", () => {
    expect(new Set(SECTIONS.map((s) => s.key)).size).toBe(SECTIONS.length);
    for (const s of SECTIONS) expect(GROUPS.filter((g) => g.key === s.group)).toHaveLength(1);
    const page = readFileSync("src/modules/settings/Integrations.tsx", "utf8");
    const under = SECTIONS.filter((s) => s.under);
    expect(under.map((s) => s.key).sort()).toEqual(["calendar", "dropbox", "payments", "sheet", "social"]);
    for (const s of under) { expect(s.under).toBe("integrations"); expect(page).toContain(`to: "/settings/${s.key}"`); }
    const settings = readFileSync("src/modules/settings/Settings.tsx", "utf8");
    for (const s of SECTIONS) expect(settings, s.key).toContain(`key === "${s.key}"`); // each opens something
  });
  test("SG3 a team member sees their own pages, plus what the Settings switch opens; Site watch is the admins'", () => {
    expect(shape({ team: true, settings: false, admin: false })).toEqual({ You: ["Account", "Notifications", "Security"] });
    expect(shape({ team: true, settings: true, admin: false })).toEqual({ You: ["Account", "Notifications", "Security"], "Your business": ["Business", "Brand kit"], "How WP works for you": ["Booking calls"] });
    expect(shape({ ...owner, admin: false })["Records & safety"]).toEqual(["Activity", "Your data"]);
  });
  test("SG4 the reset link in the password-changed email opens the reset step with the email filled in", () => {
    expect(readFileSync("convex/security.ts", "utf8")).toContain("/?reset=${encodeURIComponent(me.email)}");
    expect(readFileSync("src/App.tsx", "utf8")).toContain('resetEmail={new URLSearchParams(location.search).get("reset")}');
    const signIn = readFileSync("src/shell/SignIn.tsx", "utf8");
    expect(signIn).toContain('useState<Flow>(resetEmail ? "reset"');
    expect(signIn).toContain("Forgot my password");
  });
});
