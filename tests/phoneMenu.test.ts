// Phase 5g (D172, Heston Nov 11): on a phone the sidebar slides in from a menu button, and the rows of chips became one
// path of crumbs (Production › Pre-pro › Briefings) whose crumbs open the pages beside them. Desktop crumbs get the same arrows.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ownerItems, trailOf } from "../src/shell/Shell";

const shell = readFileSync("src/shell/Shell.tsx", "utf8");
const css = readFileSync("src/portal.css", "utf8");
const owner = ownerItems(true);
const split = (to: string) => { const [p, q = ""] = to.split("?"); return [p, q && `?${q}`] as const; };
const sectionOf = (path: string) => [...owner.main, ...owner.tabs].find((it) => (it.tab ?? it.match)(path))!;
const trail = (to: string) => { const [path, q] = split(to); return trailOf(sectionOf(path), owner.main, path, "owner", q); };

describe("5g phone menu", () => {
  it("5g.1 no phone page draws a chip row any more", () => {
    const phoneTop = shell.slice(shell.indexOf("function PhoneTop"), shell.indexOf("function TabBar"));
    expect(phoneTop).not.toMatch(/wp-chips|wp-layerchip/);
    expect(phoneTop).toContain("NavTrail");
    expect(css).not.toMatch(/has\(\.wp-ptop \.wp-chips\)/);
  });

  it("5g.2 the path says where you are, and the section crumb lists every menu item", () => {
    const t = trail("/vendors/briefings");
    // Dec 5 (Phase 9, D240): each stage of the old Production is a menu item of its own, so the path is shorter.
    expect(t.map((c) => c.label)).toEqual(["Pre pro", "Briefings"]);
    expect(trail("/creative/canvas").map((c) => c.label)).toEqual(["Creative planning", "Canvas"]);
    expect(trail("/review/library").map((c) => c.label)).toEqual(["Review", "All cuts"]);
    expect(trail("/delivery").map((c) => c.label)).toEqual(["Delivery", "Clients"]); // C-177: Clients, Projects, One-offs
    expect(trail("/delivery?area=projects").map((c) => c.label)).toEqual(["Delivery", "Projects"]);
    expect(trail("/delivery/p1").map((c) => c.label)).toEqual(["Delivery"]);
    expect(t[0].options.map((o) => o.label)).toEqual(owner.main.map((i) => i.label));
    expect(t[0].options.filter((o) => o.current).map((o) => o.label)).toEqual(["Pre pro"]);
    expect(trail("/payments/invoices").map((c) => c.label)).toEqual(["Finances", "Invoices"]);
    expect(trail("/proposals/templates").map((c) => c.label)).toEqual(["Sales", "Proposals"]);
    // D248 (Dec 8): Projects is inside Manager, and Manager has no page of its own, so Tasks gets its crumb too.
    expect(trail("/projects/not-attached").map((c) => c.label)).toEqual(["Manager", "Projects"]);
    expect(trail("/projects").map((c) => c.label)).toEqual(["Manager", "Projects"]);
    expect(trail("/work").map((c) => c.label)).toEqual(["Manager", "Tasks"]);
    expect(trail("/work/all").map((c) => c.label)).toEqual(["Manager", "Tasks"]);
    expect(trail("/work/lists").map((c) => c.label)).toEqual(["Manager", "To-do lists"]);
  });

  it("5g.3 every page in every layer can be reached from a crumb beside where you are", () => {
    for (const it of owner.main) for (const s of it.layer ?? []) {
      if (s.only) continue;
      const t = trail(s.to);
      const reach = t.flatMap((c) => c.options.map((o) => o.to));
      expect(reach, `${it.label} › ${s.label}`).toContain(s.to);
      for (const c of t) {
        expect(new Set(c.options.map((o) => o.to)).size).toBe(c.options.length); // no two options go to the same place
        expect(c.options.filter((o) => o.current).length).toBeLessThanOrEqual(1);
      }
    }
  });

  it("5g.4 labelled for keyboard and screen readers; Escape and a swipe close the menu", () => {
    expect(shell).toContain('label="Open menu"');
    expect(shell).toContain('aria-current={i === crumbs.length - 1 ? "location" : undefined}');
    expect(shell).toMatch(/e\.key === "Escape"\) \{ setPhoneMenu\(false\)/);
    expect(shell).toMatch(/clientX - x0 < -60\) onClose\(\)/);
    expect(shell).toContain("Pages beside ${crumb.label}");
  });
});

describe("5g phone keyboard", () => {
  it("5g.5 the tab bar steps aside while a text box has the keyboard, and the background is sized to the full screen", () => {
    expect(shell).toContain('root.classList.toggle("kb"');
    expect(css).toMatch(/html\.kb \.wp-tabbar/);
    expect(css).not.toMatch(/\.wp-light[ .{>]/); // R7: the background scene is gone (Phase 9 new look)
  });
  it("5g.6 the invoice and subscription client pickers can make a new client", () => {
    for (const f of ["src/modules/payments/InvoiceEditor.tsx", "src/modules/payments/SubscriptionsPage.tsx"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).toContain("+ New client…");
      expect(src, f).toContain("<NewClient");
    }
  });
});
