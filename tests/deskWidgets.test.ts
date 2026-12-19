// Dec 19 (M4, Mac parity for C-037/C-038): the desktop Dashboard's widgets use the iPhone's layout from prefs
// "dashWidgets", with the same edit mode: right-click or hold to arrange, remove, edit, drag, resize, click outside saves.
//   DK1 the desktop reads a saved layout the way the iPhone does (unknown kinds dropped, ids made unique, fields kept
//       to the kind's own) and every layout it makes passes the server's check (dashWidgetsOk)
//   DK2 add, move, resize, change kind and fields behave like the iPhone's
//   DK3 the Dashboard shows DashWidgets in place of the old four tiles; edit mode saves through prefs:set only on settle
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DASH_KINDS, dashWidgetsOk } from "../convex/lib/dashWidgets";
import { DEFAULT_WIDGETS, KINDS, WIDGETS_MAX, WIDGET_KINDS, addWidget, moveWidget, nextSize, widgetsOf, withField, withKind } from "../src/lib/widgets";

describe("M4 desktop Dashboard widgets", () => {
  it("DK1 reads saved layouts like the iPhone and only makes layouts the server accepts", () => {
    expect([...WIDGET_KINDS].sort()).toEqual([...DASH_KINDS].sort());
    expect(widgetsOf(undefined)).toBe(DEFAULT_WIDGETS);
    expect(widgetsOf("nope")).toBe(DEFAULT_WIDGETS);
    const l = widgetsOf([{ id: "a", kind: "money", size: "wide", fields: ["due", "bogus"] }, { id: "a", kind: "today", size: "huge" }, { kind: "weather" }, null]);
    expect(l).toHaveLength(2);
    expect(l[0]).toEqual({ id: "a", kind: "money", size: "wide", fields: ["due"] });
    expect(l[1].id).not.toBe("a");
    expect(l[1].size).toBe("small");
    expect(l[1].fields).toEqual(KINDS.today.fields.map((f) => f.key));
    expect(dashWidgetsOk(DEFAULT_WIDGETS)).toBe(true);
    let big = DEFAULT_WIDGETS;
    for (let i = 0; i < 20; i++) big = addWidget(big, WIDGET_KINDS[i % WIDGET_KINDS.length]);
    expect(big).toHaveLength(WIDGETS_MAX);
    expect(dashWidgetsOk(big)).toBe(true);
    expect(dashWidgetsOk(widgetsOf(Array.from({ length: 30 }, (_, i) => ({ id: `x${i}`, kind: "tasks" }))))).toBe(true);
  });

  it("DK2 add, move, resize, kind and fields", () => {
    const l = addWidget(DEFAULT_WIDGETS, "tasks");
    expect(l.at(-1)).toMatchObject({ kind: "tasks", size: "small" });
    expect(new Set(l.map((w) => w.id)).size).toBe(l.length);
    const m = moveWidget(l, 4, 0);
    expect(m[0].kind).toBe("tasks");
    expect(m.slice(1).map((w) => w.id)).toEqual(l.slice(0, 4).map((w) => w.id));
    expect(moveWidget(l, 0, 99)).toBe(l);
    expect([nextSize("small"), nextSize("wide"), nextSize("tall")]).toEqual(["wide", "tall", "small"]);
    const k = withKind(l[0], "notes");
    expect(k.fields).toEqual(KINDS.notes.fields.map((f) => f.key));
    const off = withField(k, k.fields[0], false);
    expect(off.fields).not.toContain(k.fields[0]);
    expect(withField(off, k.fields[0], true).fields).toEqual(k.fields);
  });

  it("DK3 the Dashboard uses DashWidgets and saves on settle", () => {
    const home = readFileSync("src/modules/home/OwnerHome.tsx", "utf8");
    expect(home).toContain("<DashWidgets dash={dash} needs={needs}");
    expect(home).not.toContain('className="pov-stats ov-tiles"');
    const ui = readFileSync("src/ui/DashWidgets.tsx", "utf8");
    expect(ui).toContain('{ key: "dashWidgets", value: l }');
    expect(ui).toContain("onContextMenu");
    expect(ui).toMatch(/const settle = useCallback\(\(\) => \{ setEditing\(false\); setDragId\(null\); void save\(latest\.current\); \}/);
    expect(ui).toContain('window.addEventListener("pointerdown", down, true)');
    const css = readFileSync("src/portal.css", "utf8");
    expect(css).toMatch(/\.dw\.editing \.dw-cell \{ animation: dw-wiggle/);
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{ \.dw\.editing \.dw-cell \{ animation: none/);
  });
});
