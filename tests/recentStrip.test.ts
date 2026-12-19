// Dec 19 (M5, Mac parity for C-040): each section dashboard on the desktop shows a strip of the pages and items opened
// lately in that section, like the iPhone's. Kept in this browser only, cleared on sign out.
//   RS1 a page goes to the right section (longest prefix wins), dashboards themselves are never a row
//   RS2 newest first, one row per page, at most 40
//   RS3 the top bar records the page's name; the strip sits on every section dashboard; sign out clears it
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isDashboard, pushRecent, sectionOfPath, type RecentItem } from "../src/lib/recent";

describe("M5 recents strip", () => {
  it("RS1 sections and dashboards", () => {
    expect(sectionOfPath("/payments/invoices/abc")).toBe("finances");
    expect(sectionOfPath("/vendors/payments")).toBe("finances");
    expect(sectionOfPath("/vendors/bookings")).toBe("prepro");
    expect(sectionOfPath("/payments/quotes/q1")).toBe("sales");
    expect(sectionOfPath("/sign/docs?x=1")).toBe("sales");
    expect(sectionOfPath("/v/abc123")).toBe("review");
    expect(sectionOfPath("/production/calendar")).toBe("shoots");
    expect(sectionOfPath("/production/call-sheets/cs1")).toBe("prepro");
    expect(sectionOfPath("/clients/c1")).toBe("clients");
    expect(sectionOfPath("/projects/p1")).toBe("projects");
    expect(sectionOfPath("/creative/canvas/x")).toBe("creative");
    expect(sectionOfPath("/settings")).toBeUndefined();
    for (const d of ["/", "/finances", "/sales/", "/clients/overview", "/creative", "/pre-pro", "/marketing", "/review/overview"]) expect(isDashboard(d)).toBe(true);
    expect(isDashboard("/payments/invoices")).toBe(false);
  });

  it("RS2 order and size", () => {
    const r = (path: string, at: number): RecentItem => ({ path, label: path, at });
    let l: RecentItem[] = [];
    for (let i = 0; i < 50; i++) l = pushRecent(l, r(`/p/${i}`, i));
    expect(l).toHaveLength(40);
    expect(l[0].path).toBe("/p/49");
    l = pushRecent(l, r("/p/30", 99));
    expect(l[0]).toMatchObject({ path: "/p/30", at: 99 });
    expect(l.filter((x) => x.path === "/p/30")).toHaveLength(1);
  });

  it("RS3 wired into the top bar, the dashboards and sign out", () => {
    const shell = readFileSync("src/shell/Shell.tsx", "utf8");
    expect(shell).toMatch(/if \(side !== "owner"\) return;\n\s+const here = ref\.current\?\.querySelector\("\.crumbs \.here"\)/);
    const ov = readFileSync("src/modules/overviews/Overviews.tsx", "utf8");
    expect(ov.match(/<RecentStrip section=/g)).toHaveLength(5);
    const land = readFileSync("src/modules/landing/Landing.tsx", "utf8");
    expect(land).toContain("<RecentStrip section={section} />");
    for (const k of ["prepro", "sales", "finances", "marketing"]) expect(land).toContain(`section="${k}"`);
    expect(readFileSync("src/modules/creative/Creative.tsx", "utf8")).toContain('<RecentStrip section="creative" />');
    expect(readFileSync("src/shell/SignOut.tsx", "utf8")).toContain("clearRecent(); void signOut();");
    expect(readFileSync("src/lib/recent.ts", "utf8")).not.toMatch(/fetch\(|useMutation|api\./);
  });
});
