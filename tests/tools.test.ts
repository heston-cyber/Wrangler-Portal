// Nov 2 · Settings › Tools: the owner's own menu (order, tools off it) and the Dashboard's widgets, kept per login;
// whatever is saved comes back whole (new tools and widgets join at their default place); only owners save one.
import { describe, expect, test } from "vitest";
import { anyApi } from "convex/server";
import { world } from "./payHarness";
import { DEFAULT_TOOLS, TOOLS, WIDGETS, toolsOf } from "../convex/lib/tools";

const api = anyApi;
describe("tools", () => {
  test("saved per owner, made whole, Dashboard always on; clients can't", async () => {
    process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
    const w = await world();
    expect((await w.heston.query(api.users.me, {})).tools).toEqual(DEFAULT_TOOLS);
    await w.heston.mutation(api.users.setTools, { tools: { order: ["clients", "dashboard", "nope", "clients", "calendar", "messages"], hidden: ["dashboard", "clients"], widgets: [{ id: "activity", on: false }, { id: "x", on: true }] } });
    const t = (await w.heston.query(api.users.me, {})).tools;
    // Nov 16: the groups are fixed; the saved order counts inside each (Calendar before Messages in Every day).
    expect(t.order.slice(0, 4)).toEqual(["dashboard", "calendar", "messages", "work"]);
    expect([...t.order].sort()).toEqual([...TOOLS].sort());
    expect(t.hidden).toEqual(["clients"]); // Dashboard can't be hidden
    expect(t.widgets[0]).toEqual({ id: "activity", on: false });
    expect(t.widgets.map((x: { id: string }) => x.id).sort()).toEqual([...WIDGETS].sort());
    // Another owner's menu is their own.
    expect((await w.boss.query(api.users.me, {})).tools).toEqual(DEFAULT_TOOLS);
    await expect(w.maya.mutation(api.users.setTools, { tools: {} })).rejects.toThrow(/Not allowed/);
    expect((await w.maya.query(api.users.me, {})).tools).toBeUndefined();
  });
  test("menus saved before Dec 5 fold into the tools of the new menu (D248: Projects is inside Manager; Dec 23: Production tools)", () => {
    // People → Clients, Docs and Payments → Sales and Finances, Sent → Messages, Production → Pre pro (its stages join beside it).
    const old = toolsOf({ order: ["sent", "dashboard", "people", "messages", "production", "docs", "payments"], hidden: ["payments", "sent"] });
    expect(old.order).toEqual(["messages", "work", "calendar", "dashboard", "creative", "prepro", "shoots", "prodtools", "review", "delivery", "clients", "sales", "finances", "marketing"]);
    // What an old tool being off turned off is off in the new menu.
    expect(old.hidden).toEqual([]); // hiding Payments or Sent in an older menu is dropped
    expect(toolsOf({ hidden: ["production"] }).hidden).toEqual(["creative", "prepro", "shoots", "prodtools", "review", "delivery"]);
    // Review and Creative were tools before Nov 17 too: a menu from then starts them at their default place; one saved since keeps them
    expect(toolsOf({ order: ["review", "creative", "dashboard", "production"], hidden: ["review"] })).toMatchObject({ hidden: [] });
    const kept = toolsOf({ order: ["review", "prepro", "dashboard"] }).order;
    expect(kept.indexOf("review")).toBeLessThan(kept.indexOf("prepro")); // saved since Phase 9: the order counts inside its group
    expect(toolsOf({ hidden: ["money"] }).hidden).toEqual(["sales", "finances"]);
    // The previous default order (eight tools) becomes the new default order, Marketing last.
    expect(toolsOf({ order: ["dashboard", "messages", "work", "calendar", "projects", "production", "clients", "money"] }).order).toEqual([...TOOLS]);
    expect(TOOLS.at(-1)).toBe("marketing");
    expect(toolsOf({}).order).toEqual([...TOOLS]);
  });
});
