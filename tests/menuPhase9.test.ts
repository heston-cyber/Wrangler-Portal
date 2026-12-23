// Phase 9 step 3 (Dec 5, D240–D243): the new sidebar, its Coming soon pages, old addresses and who can open what.
import { describe, expect, it } from "vitest";
import { holdEntries, ownerItems, trailOf, MARKETING_PAGES } from "../src/shell/Shell";
import { chatGroups } from "../src/shell/MenuChats";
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
    expect(owner.main.map((i) => i.label)).toEqual(["Dashboard", "Messages", "Manager", "Calendar", "Creative planning", "Pre pro", "Shoots", "Scout tools", "Review", "Delivery", "Clients", "Sales", "Finances", "Marketing"]);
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
  it("C-177 Delivery folds open to Clients, Projects and One-offs, and each address lights the right one", () => {
    const it_ = owner.main.find((i) => i.label === "Delivery")!;
    expect(it_.layer!.map((s) => [s.label, s.to])).toEqual([["Clients", "/delivery?area=clients"], ["Projects", "/delivery?area=projects"], ["One-offs", "/delivery?area=oneoffs"]]);
    const lit = (p: string, q = "") => [...(it_.match(p) ? ["Delivery"] : []), ...it_.layer!.filter((s) => s.match(p, q)).map((s) => s.label)];
    expect(lit("/delivery")).toEqual(["Clients"]); // where /delivery opens
    expect(lit("/delivery", "?area=clients&client=k1")).toEqual(["Clients"]);
    expect(lit("/delivery", "?area=projects")).toEqual(["Projects"]);
    expect(lit("/delivery", "?area=oneoffs")).toEqual(["One-offs"]);
    expect(lit("/delivery", "?area=nonsense")).toEqual(["Clients"]);
    expect(lit("/delivery/p1", "?folder=f1")).toEqual(["Delivery"]);
    for (const p of ["/delivery", "/delivery/p1"]) expect(it_.layerHas!(p)).toBe(true);
    expect(trailOf(it_, owner.main, "/delivery", "owner", "?area=oneoffs").map((c) => c.label)).toEqual(["Delivery", "One-offs"]);
    expect(holdEntries(it_, "/delivery", "?area=projects").filter((e) => e.current).map((e) => e.label)).toEqual(["Projects"]);
    // the switches decide each page as they decide Delivery itself
    for (const s of it_.layer!) { expect(canOpen(s.to, { ...none, projects: true }, true)).toBe(true); expect(canOpen(s.to, { ...all, projects: false }, true)).toBe(false); }
  });
  it("C-178 Messages folds open to its conversations, with a dot on what's unread", () => {
    const m = owner.main.find((i) => i.label === "Messages")!;
    expect(m.chats).toEqual({ leads: true, sent: true });
    expect([m.layerHas!("/messages"), m.layerHas!("/sent"), m.match("/sent"), m.tab!("/sent")]).toEqual([true, true, false, true]);
    const c = (_id: string, kind: string, x = {}) => ({ _id, kind, title: _id, sub: "", archived: false, unread: 0, mention: false, alerts: "all", ...x }) as never;
    const g = chatGroups([c("t1", "team"), c("t2", "team", { unread: 2 }), c("quiet", "team", { unread: 4, alerts: "none" }), c("named", "team", { unread: 4, mention: true, alerts: "none" }),
      ...[1, 2, 3, 4, 5, 6].map((n) => c(`p${n}`, "project")), c("p7", "project", { unread: 1 }), c("gone", "project", { archived: true }), c("gone2", "project", { archived: true, unread: 1 }), c("d1", "direct")],
      [{ _id: "l1", kind: "lead", title: "Priya", unread: true }, { _id: "o1", kind: "project", title: "Old", unread: false }, { _id: "o2", kind: "project", title: "Old two", unread: true }] as never);
    expect(g.map((x) => x.label)).toEqual(["Team channels", "Projects", "Direct messages", "Leads", "Earlier conversations"]);
    const dots = Object.fromEntries(g.map((x) => [x.label, x.rows.filter((r) => r.unread).map((r) => r.to)]));
    expect(dots).toEqual({ "Team channels": ["/messages?channel=t2", "/messages?channel=named"], Projects: ["/messages?channel=p7", "/messages?channel=gone2"], "Direct messages": [], Leads: ["/messages?thread=l1"], "Earlier conversations": ["/messages?thread=o2"] });
    // five a group: every unread one, then the newest; the rest are counted, an archived one isn't
    expect(g[1].rows.map((r) => r.to.slice(18))).toEqual(["p1", "p2", "p3", "p7", "gone2"]);
    expect(g[1].more).toBe(3);
    expect(chatGroups([], [])).toEqual([]);
  });
  it("T2b the phone's bottom bar is Dashboard, Messages, Manager, Calendar (Manager opens Tasks)", () => {
    expect(owner.tabs.map((i) => i.label)).toEqual(["Dashboard", "Messages", "Manager", "Calendar"]);
    expect(owner.tabs[2].to).toBe("/work");
  });
  it("T2c a menu saved before D248 keeps its order; its Projects folds into Manager, and Projects having been off hides nothing", () => {
    const old = { order: ["dashboard", "messages", "calendar", "projects", "work", "creative", "prepro", "shoots", "review", "delivery", "clients", "sales", "finances", "marketing"], hidden: ["projects"], widgets: [] };
    const m = ownerItems(true, old as never).main.map((i) => i.label);
    expect(m).toEqual(["Dashboard", "Messages", "Calendar", "Manager", "Creative planning", "Pre pro", "Shoots", "Scout tools", "Review", "Delivery", "Clients", "Sales", "Finances", "Marketing"]);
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
