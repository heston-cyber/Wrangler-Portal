// Dec 19 (C-037): the iPhone app's Dashboard widgets are saved in prefs "dashWidgets".
//   DW1 a layout is up to 12 widgets, each { id, kind, size, fields }: known kinds and sizes only, unique ids, short
//       field names, nothing else in a widget
//   DW2 saved and reloaded through prefs; a bad layout is refused and the saved one stays; per login; clients can't
//   DW3 the app's call (prefs:set) is in the app contract
// C-039: each top-level section's dashboard keeps its own layout in prefs "sectionWidgets".
//   DW4 sectionWidgets is an object of known sections only, each a layout DW1 accepts
//   DW5 saved and reloaded through prefs, up to 8,000 characters (other settings stay at 2,000); bad ones refused
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DASH_KINDS, SECTIONS, dashWidgetsOk, sectionWidgetsOk } from "../convex/lib/dashWidgets";

const good = [
  { id: "w1", kind: "today", size: "wide", fields: ["shoots", "calls"] },
  { id: "w2", kind: "money", size: "small", fields: [] },
  { id: "w3", kind: "messages", size: "tall", fields: ["unread"] },
];

describe("C-037 Dashboard widgets", () => {
  it("DW1 only a well-formed layout passes", () => {
    expect(dashWidgetsOk(good)).toBe(true);
    expect(dashWidgetsOk([])).toBe(true);
    expect([...DASH_KINDS]).toEqual(["today", "edits", "money", "needs", "coming", "tasks", "messages", "notes", "cuts"]);
    const bad: unknown[] = [
      null, "x", {}, [null], [[]],
      Array.from({ length: 13 }, (_, i) => ({ id: `w${i}`, kind: "today", size: "small", fields: [] })),
      [{ id: "w1", kind: "weather", size: "small", fields: [] }],
      [{ id: "w1", kind: "today", size: "huge", fields: [] }],
      [{ id: "w1", kind: "today", size: "small" }],
      [{ id: "w1", kind: "today", size: "small", fields: "all" }],
      [{ id: "w1", kind: "today", size: "small", fields: [3] }],
      [{ id: "w1", kind: "today", size: "small", fields: ["<script>"] }],
      [{ id: "w1", kind: "today", size: "small", fields: Array.from({ length: 13 }, (_, i) => `f${i}`) }],
      [{ id: "w 1", kind: "today", size: "small", fields: [] }],
      [{ id: "w1", kind: "today", size: "small", fields: [] }, { id: "w1", kind: "money", size: "small", fields: [] }],
      [{ id: "w1", kind: "today", size: "small", fields: [], href: "https://x" }],
    ];
    for (const b of bad) expect(dashWidgetsOk(b), JSON.stringify(b)).toBe(false);
  });

  it("DW2 saved through prefs, refused when malformed, per login, not for clients", async () => {
    const { world } = await import("./payHarness");
    const { anyApi } = await import("convex/server");
    process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
    const w = await world();
    await w.heston.mutation(anyApi.prefs.set, { key: "dashWidgets", value: good });
    expect((await w.heston.query(anyApi.prefs.mine, {})).dashWidgets).toEqual(good);
    await expect(w.heston.mutation(anyApi.prefs.set, { key: "dashWidgets", value: [{ id: "x", kind: "nope", size: "small", fields: [] }] })).rejects.toThrow(/can't be saved/);
    await expect(w.heston.mutation(anyApi.prefs.set, { key: "dashWidgets", value: { w1: good[0] } })).rejects.toThrow(/can't be saved/);
    expect((await w.heston.query(anyApi.prefs.mine, {})).dashWidgets).toEqual(good);
    expect((await w.boss.query(anyApi.prefs.mine, {})).dashWidgets).toBeUndefined();
    expect((await w.maya.query(anyApi.prefs.mine, {})).dashWidgets).toBeUndefined();
    await expect(w.maya.mutation(anyApi.prefs.set, { key: "dashWidgets", value: good })).rejects.toThrow();
  });

  it("DW3 prefs:set is in the app contract", () => {
    const src = readFileSync("tests/appContract.test.ts", "utf8");
    expect(src).toMatch(/"prefs:set": \{ kind: "mutation", args: \{ key: \{ type: "string" \}, value: \{ type: "any" \} \} \}/);
  });

  it("DW4 section layouts: known sections only, each a good layout", () => {
    expect([...SECTIONS]).toEqual(["projects", "creative", "prepro", "shoots", "review", "delivery", "clients", "sales", "finances", "marketing"]);
    expect(sectionWidgetsOk({})).toBe(true);
    expect(sectionWidgetsOk({ projects: good, review: [], finances: good })).toBe(true);
    const bad: unknown[] = [null, [], "x", good, { dashboard: good }, { projects: good, nope: [] }, { review: { w1: good[0] } },
      { review: [{ id: "w1", kind: "weather", size: "small", fields: [] }] }, JSON.parse('{"__proto__":[]}'), { constructor: good }];
    for (const b of bad) expect(sectionWidgetsOk(b), JSON.stringify(b)).toBe(false);
  });

  it("DW5 section layouts saved through prefs, 8,000 characters for this key only", async () => {
    const { world } = await import("./payHarness");
    const { anyApi } = await import("convex/server");
    process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
    const w = await world();
    const big = Array.from({ length: 12 }, (_, i) => ({ id: `w${i}`, kind: "today", size: "wide", fields: Array.from({ length: 4 }, (_, j) => `field_${j}`) }));
    const full = big.map((x) => ({ ...x, fields: Array.from({ length: 12 }, (_, j) => `field_${j}`) }));
    const value = { projects: full, review: big, finances: good };
    const size = JSON.stringify(value).length;
    expect(size).toBeGreaterThan(2000);
    expect(size).toBeLessThanOrEqual(8000);
    await w.heston.mutation(anyApi.prefs.set, { key: "sectionWidgets", value });
    expect((await w.heston.query(anyApi.prefs.mine, {})).sectionWidgets).toEqual(value);
    const huge = Object.fromEntries(SECTIONS.map((s) => [s, full]));
    expect(JSON.stringify(huge).length).toBeGreaterThan(8000);
    await expect(w.heston.mutation(anyApi.prefs.set, { key: "sectionWidgets", value: huge })).rejects.toThrow(/too big/);
    await expect(w.heston.mutation(anyApi.prefs.set, { key: "dashWidgets", value: full })).rejects.toThrow(/too big/);
    await expect(w.heston.mutation(anyApi.prefs.set, { key: "sectionWidgets", value: { home: good } })).rejects.toThrow(/can't be saved/);
    await expect(w.heston.mutation(anyApi.prefs.set, { key: "sectionWidgets", value: good })).rejects.toThrow(/can't be saved/);
    expect((await w.heston.query(anyApi.prefs.mine, {})).sectionWidgets).toEqual(value);
    expect((await w.maya.query(anyApi.prefs.mine, {})).sectionWidgets).toBeUndefined();
    await expect(w.maya.mutation(anyApi.prefs.set, { key: "sectionWidgets", value })).rejects.toThrow();
  });
});
