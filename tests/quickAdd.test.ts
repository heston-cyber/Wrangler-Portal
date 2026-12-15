// D248 (Heston, Dec 14: "Build both"): quick add's Customize quick add and Save as template.
//   QA1 the owner's choice of buttons follows their account; only known buttons are kept by the page
//   QA2 Save as template makes a one-task template under Templates; Projects is needed to save one
import { beforeAll, describe, expect, test } from "vitest";
import { anyApi } from "convex/server";
import { world } from "./payHarness";

const api = anyApi;
beforeAll(() => { process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com"; process.env.SITE_URL = "https://app.wranglerportal.com"; });

describe("quick add", () => {
  test("QA1 Customize quick add is saved on the owner's account", async () => {
    const w = await world();
    await w.heston.mutation(api.prefs.set, { key: "quickAdd", value: ["date", "priority", "assign"] });
    expect((await w.heston.query(api.prefs.mine, {})).quickAdd).toEqual(["date", "priority", "assign"]);
    // A client has no settings and can't save any.
    expect(await w.maya.query(api.prefs.mine, {})).toEqual({});
    await expect(w.maya.mutation(api.prefs.set, { key: "quickAdd", value: ["date"] })).rejects.toThrow();
  });

  test("QA2 Save as template makes a one-task template", async () => {
    const w = await world();
    await w.heston.mutation(api.work.saveTemplate, { name: "Parking permit", items: [{ id: "a", title: "Book the parking permit", from: "delivery", days: 0, role: "Owner", audience: "team", priority: "high" }] });
    const tpls = await w.heston.query(api.work.templates, {});
    expect(tpls).toMatchObject([{ name: "Parking permit", items: [{ title: "Book the parking permit", priority: "high", audience: "team" }] }]);
    await expect(w.maya.mutation(api.work.saveTemplate, { name: "x", items: [] })).rejects.toThrow();
  });
});
