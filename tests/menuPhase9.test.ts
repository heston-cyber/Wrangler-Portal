// Phase 9 step 3 (Dec 5, D240–D243): the new sidebar, its Coming soon pages, old addresses and who can open what.
import { describe, expect, it } from "vitest";
import { ownerItems, MARKETING_PAGES } from "../src/shell/Shell";
import { marketingLive } from "../src/modules/marketing/live";
import { canOpen, pathNeeds } from "../src/lib/teamAccess";
import { PERMS, SUGGESTED, TEAM_ROLES, cleanPerms, type Perms } from "../convex/lib/perms";
import { readFileSync } from "node:fs";

const owner = ownerItems(true);
const all = Object.fromEntries(PERMS.map((p) => [p, true])) as Perms;
const none = Object.fromEntries(PERMS.map((p) => [p, false])) as Perms;
const app = readFileSync("src/App.tsx", "utf8");

describe("Phase 9 step 3: the new menu", () => {
  it("T2 the owner menu is Heston's list, in order, with Marketing last", () => {
    // D248 (Dec 6): Tasks is Manager, and Projects lives inside it
    expect(owner.main.map((i) => i.label)).toEqual(["Dashboard", "Messages", "Manager", "Calendar", "Creative planning", "Pre pro", "Shoots", "Production tools", "Review", "Delivery", "Clients", "Sales", "Finances", "Marketing"]);
    const sub = (l: string) => owner.main.find((i) => i.label === l)!.layer!.map((s) => s.label);
    expect(sub("Manager")).toEqual(["To-do lists", "Tasks", "Notes", "Meetings", "Projects"]);
    expect(owner.main.find((i) => i.label === "Manager")!.layer!.map((s) => s.to)).toEqual(["/work/lists", "/work", "/work/notes", "/work/meetings", "/projects"]); // Notes: M1 (Heston, Dec 21)
    // each Manager page lights exactly one of the four
    const lit = (p: string) => owner.main.find((i) => i.label === "Manager")!.layer!.filter((s) => s.match(p)).map((s) => s.label);
    for (const [p, l] of [["/work", "Tasks"], ["/work/all", "Tasks"], ["/work/templates", "Tasks"], ["/work/lists", "To-do lists"], ["/work/notes", "Notes"], ["/work/meetings", "Meetings"], ["/projects", "Projects"], ["/projects/not-attached", "Projects"], ["/projects/abc123", "Projects"]]) expect(lit(p), p).toEqual([l]);
    expect(sub("Creative planning")).toEqual(["Canvas", "Docs", "Brand kits", "Locations"]);
    expect(sub("Pre pro")).toEqual(["Docs", "Shot lists", "Call sheets", "Crew", "Bookings", "Briefings", "Gear"]);
    expect(sub("Sales")).toEqual(["Pipeline", "Follow-ups", "Proposals", "Quotes", "Contracts"]);
    expect(sub("Finances")).toEqual(["Payments", "Invoices", "Subscriptions", "Plans", "Products", "Vendor payments", "Reports", "Budget"]);
    expect(sub("Marketing")).toEqual(["Planner", "Calendar", "Flow", "Ideas", "Creative kit", "Threads", "Journal", "Packets"]);
    // "Soon" on each page that isn't finished, and only on those (modules/marketing/live.ts)
    expect(owner.main.find((i) => i.label === "Marketing")!.layer!.filter((s) => !s.soon).map((s) => s.to)).toEqual(MARKETING_PAGES.map((m) => m[0]).filter(marketingLive).map((k) => `/marketing/${k}`));
    // Pre pro › Docs is its own address (the same doc maker as Creative planning › Docs)
    expect(owner.main.find((i) => i.label === "Pre pro")!.layer![0].to).toBe("/pre-pro/docs");
  });
  it("T2b the phone's bottom bar is Dashboard, Messages, Manager, Calendar (Manager opens Tasks)", () => {
    expect(owner.tabs.map((i) => i.label)).toEqual(["Dashboard", "Messages", "Manager", "Calendar"]);
    expect(owner.tabs[2].to).toBe("/work");
  });
  it("T2c a menu saved before D248 keeps its order; its Projects folds into Manager, and Projects having been off hides nothing", () => {
    const old = { order: ["dashboard", "messages", "calendar", "projects", "work", "creative", "prepro", "shoots", "review", "delivery", "clients", "sales", "finances", "marketing"], hidden: ["projects"], widgets: [] };
    const m = ownerItems(true, old as never).main.map((i) => i.label);
    expect(m).toEqual(["Dashboard", "Messages", "Calendar", "Manager", "Creative planning", "Pre pro", "Shoots", "Production tools", "Review", "Delivery", "Clients", "Sales", "Finances", "Marketing"]);
  });
  it("T3 every old address still lands inside some menu item", () => {
    const old = ["/", "/messages", "/sent", "/work", "/work/all", "/work/lists", "/work/templates", "/production/calendar", "/projects", "/projects/not-attached", "/production", "/production/shoots", "/production/shot-lists", "/production/call-sheets",
      "/production/gear", "/production/pre-pro", "/production/prin-pro", "/production/post-pro", "/production/delivery", "/creative", "/creative/docs", "/creative/canvas", "/creative/kits", "/creative/locations", "/vendors", "/vendors/bookings", "/vendors/briefings", "/vendors/payments",
      "/review", "/review/overview", "/review/library", "/activity", "/register", "/delivery", "/clients", "/clients/overview", "/clients/pipeline", "/clients/follow-ups", "/clients/testimonials", "/proposals", "/proposals/new", "/proposals/templates",
      "/payments", "/payments/invoices", "/payments/quotes", "/payments/subscriptions", "/payments/plans", "/payments/products", "/payments/reports", "/sign/docs", "/sign/new", "/sign/templates", "/sign/signature"];
    for (const p of old) {
      const hit = owner.main.some((it) => it.match(p) || it.tab?.(p) || it.layer?.some((s) => s.match(p)));
      expect(hit, p).toBe(true);
    }
    // and each is still routed in App.tsx (its page didn't go anywhere)
    for (const frag of ["/production\\/shoots", "/sign\\/docs", "/payments\\/products", "/creative\\/kits", "/vendors\\/bookings", "/review\\/library", "/clients\\/pipeline"]) expect(app).toContain(frag);
  });
  it("T3b the new addresses are routed", () => {
    for (const frag of ["pre-pro", "sales", "finances", "budget", "marketing"]) expect(app).toContain(`\\/${frag}`);
  });
  it("T6 Budget and Marketing each have their own switch; the landing pages open for whoever can open a page inside", () => {
    for (const p of ["/marketing", ...MARKETING_PAGES.map((m) => `/marketing/${m[0]}`), "/marketing/planner/abc123"]) {
      expect(pathNeeds(p), p).toEqual(["marketing"]);
      expect(canOpen(p, { ...all, marketing: false }, true, "producer"), p).toBe(false); // every other switch isn't enough
      expect(canOpen(p, { ...none, marketing: true }, true, "producer"), p).toBe(true);
      expect(canOpen(p, none, false), p).toBe(true); // the owner
    }
    for (const role of TEAM_ROLES) expect(SUGGESTED[role].marketing, role).toBe(false); // off until the owner turns it on
    expect(cleanPerms("editor", all).marketing).toBe(false); // and never for an Editor
    // BG-D2 (Heston, Dec 22): Budget is the owner's, and a Producer's or Bookkeeper's only once they turn its switch on.
    expect(pathNeeds("/budget")).toEqual(["budget"]);
    expect(canOpen("/budget", { ...all, budget: false }, true, "producer")).toBe(false);
    expect(canOpen("/budget", { ...none, budget: true }, true, "bookkeeper")).toBe(true);
    expect(canOpen("/budget", none, false)).toBe(true);
    expect(canOpen("/sales", none, true, "producer")).toBe(false);
    expect(canOpen("/sales", { ...none, docs: true }, true, "producer")).toBe(true);
    expect(canOpen("/finances", { ...none, reports: true }, true, "producer")).toBe(true);
    expect(canOpen("/pre-pro", { ...none, shoots: true }, true, "producer")).toBe(true);
    expect(canOpen("/pre-pro", none, true, "producer")).toBe(false);
    // an Editor sees Dashboard and Review only
    for (const p of ["/sales", "/finances", "/pre-pro", "/marketing", "/budget"]) expect(canOpen(p, all, true, "editor"), p).toBe(false);
  });
  it("T4 old addresses keep their old rules", () => {
    expect(pathNeeds("/payments/reports")).toEqual(["reports"]);
    expect(pathNeeds("/vendors/payments")).toEqual(["vendorPayments"]);
    expect(pathNeeds("/production/shoots")).toEqual(["shoots"]);
    expect(pathNeeds("/sign/signature")).toBe("owner");
    expect(pathNeeds("/work")).toBe("any");
  });
});
