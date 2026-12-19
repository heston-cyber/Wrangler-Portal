// D174 (Heston Nov 12): the Dashboard's red button says "Create" and opens one menu of everything that can be made.
// Each item reuses the page or dialog that already makes the thing; a team member only sees what their role allows.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CREATE_ITEMS } from "../src/modules/home/CreateMenu";
import { pathNeeds } from "../src/lib/teamAccess";

const menu = readFileSync("src/modules/home/CreateMenu.tsx", "utf8");
const home = readFileSync("src/modules/home/OwnerHome.tsx", "utf8");
const production = readFileSync("src/modules/production/Production.tsx", "utf8");
const css = readFileSync("src/portal.css", "utf8");
const dashboard = home.slice(home.indexOf("<PageHeader"), home.indexOf("<PageHeader") + 1200);

describe("D174 Create menu", () => {
  it("174.1 the red button is the same menu, now labelled New and in the top bar (Phase 9); the Dashboard has no second one", () => {
    expect(home).not.toContain("<CreateMenu");
    expect(readFileSync("src/shell/Shell.tsx", "utf8")).toContain('<CreateMenu label="New" />');
    expect(dashboard).not.toContain("New call sheet");
    expect(menu).toMatch(/Create <Icon name="chevron-down"/);
    expect(menu).toContain('variant="primary"');
  });

  it("174.2 every thing Heston listed can be created, in his order", () => {
    expect(CREATE_ITEMS.map((i) => i.label)).toEqual(["Invoice", "Proposal", "Quote", "Contract", "Shoot", "Call sheet", "Briefing", "Client", "Task", "Calendar event"]); // Task, Calendar event: Dec 19 (W2)
  });

  it("174.3 each item goes to a new-thing page or opens a dialog, never both", () => {
    for (const i of CREATE_ITEMS) expect(Boolean(i.to) !== Boolean(i.dialog), i.key).toBe(true);
    expect(CREATE_ITEMS.filter((i) => i.to).map((i) => i.to)).toEqual([
      "/payments/invoices/new", "/proposals/new", "/payments/quotes/new", "/sign/new", "/production/call-sheets/new", "/work?new=1", "/production/calendar?new=1",
    ]);
    expect(CREATE_ITEMS.filter((i) => i.dialog).map((i) => i.dialog)).toEqual(["shoot", "briefing", "client"]);
  });

  it("174.4 an item is shown by the same access rule as its page (a stranger sees none, no item is owner-only by accident)", () => {
    for (const i of CREATE_ITEMS) {
      const n = pathNeeds(i.needs);
      // A task is the one thing every team member makes (My tasks is everyone's own, 5m); the rest need a switch.
      if (i.key === "task") { expect(n).toBe("any"); continue; }
      expect(Array.isArray(n), `${i.key} needs ${i.needs}`).toBe(true);
    }
    expect(pathNeeds("/payments/invoices/new")).toEqual(["payments"]);
    expect(pathNeeds("/production/shoots")).toEqual(["shoots"]);
    expect(pathNeeds("/clients")).toEqual(["clients"]);
    expect(menu).toMatch(/pathNeeds/);
    expect(menu).toMatch(/!items\.length\) return null/);
  });

  it("174.5 the menu writes nothing itself", () => {
    expect(menu).not.toMatch(/useMutation|useAction|useQuery/);
  });

  it("174.6 a shoot can be made on its own: + New project… inside the shoot dialog, only with the Projects switch", () => {
    const shoot = production.slice(production.indexOf("export function NewShoot"), production.indexOf("export default function"));
    expect(shoot).toContain("+ New project…");
    expect(shoot).toContain("api.library.createProject");
    expect(shoot).toMatch(/mayStart/);
    expect(shoot).not.toContain("No open projects yet");
  });

  it("174.7 the options sheet is lighter glass and rises quickly; reduced motion turns it off", () => {
    expect(css).toMatch(/\.dialog:not\(\[data-full\]\):has\(\.hold-sheet\) \{[^}]*animation: wp-sheet-up 200ms/); // R7: the WebGL rim (--lg-ink) is gone
    expect(css).toContain("@keyframes wp-sheet-up");
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{ \.backdrop, \.backdrop > \.dialog \{ animation: none/);
  });

  it("174.8 the sheet slides back down when dismissed, and never animates opacity (that delays the blur behind it)", () => {
    const kit = readFileSync("src/ui/kit.tsx", "utf8");
    const hold = readFileSync("src/ui/hold.tsx", "utf8");
    expect(hold).toMatch(/<Modal [^>]*slideOut>/);
    expect(kit).toContain("data-closing");
    expect(kit).toMatch(/Escape[^\n]*dismiss\(\)/);
    expect(kit).toMatch(/e\.target === e\.currentTarget\) \{ swallowNextClick\(\); dismiss\(\); \}/); // Nov 17: the tap that closes it opens nothing
    expect(css).toContain("@keyframes wp-sheet-down");
    for (const k of ["wp-sheet-up", "wp-sheet-down", "wp-sheet-scrim", "wp-sheet-scrim-out"]) {
      const body = css.slice(css.indexOf(`@keyframes ${k}`), css.indexOf("\n", css.indexOf(`@keyframes ${k}`)));
      expect(body, k).not.toMatch(/opacity/);
    }
  });

  it("174.9 the word Create at the top of the menu is in the serif of the page titles", () => {
    expect(css).toMatch(/\.hold-title \.rbold \{[^}]*var\(--font-serif\)/);
  });
});
