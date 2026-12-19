// M4 (Mac parity, C-037/C-038): the Dashboard widgets, the same layout as the iPhone app's (prefs "dashWidgets", one
// per section in "sectionWidgets"). Kept in step with the app's mobile/src/lib/widgets.ts: the kinds, their fields, the
// default four, and the rules a saved layout is made safe with. The website checks saves (convex/lib/dashWidgets.ts).

export type WidgetKind = "today" | "edits" | "money" | "needs" | "coming" | "tasks" | "messages" | "notes" | "cuts";
/** One cell, two cells side by side, or two cells stacked. */
export type WidgetSize = "small" | "wide" | "tall";
export type Widget = { id: string; kind: WidgetKind; size: WidgetSize; fields: string[] };

/** What each widget can be, and the fields it can show (all on by default). */
export const KINDS: Record<WidgetKind, { label: string; fields: Array<{ key: string; label: string }> }> = {
  today: { label: "Today", fields: [{ key: "count", label: "Number of shoots" }, { key: "first", label: "First shoot" }, { key: "call", label: "Call time" }, { key: "location", label: "Location" }] },
  edits: { label: "Live edits", fields: [{ key: "count", label: "Number of edits" }, { key: "list", label: "The edits" }, { key: "next", label: "Next step" }] },
  money: { label: "Money this month", fields: [{ key: "paid", label: "Paid" }, { key: "due", label: "Due" }, { key: "overdue", label: "Overdue" }] },
  needs: { label: "Needs you", fields: [{ key: "count", label: "How many" }, { key: "list", label: "What they are" }] },
  coming: { label: "Coming up", fields: [{ key: "count", label: "How many" }, { key: "list", label: "The shoots" }, { key: "call", label: "Call times" }] },
  tasks: { label: "Tasks", fields: [{ key: "count", label: "Open tasks" }, { key: "list", label: "The tasks" }, { key: "due", label: "Due dates" }] },
  messages: { label: "Messages", fields: [{ key: "count", label: "Unread" }, { key: "list", label: "Latest conversations" }] },
  notes: { label: "Open notes", fields: [{ key: "count", label: "How many" }, { key: "list", label: "Cuts with notes" }] },
  cuts: { label: "Recent cuts", fields: [{ key: "count", label: "Number of cuts" }, { key: "list", label: "The cuts" }, { key: "version", label: "Version" }] },
};
export const WIDGET_KINDS = Object.keys(KINDS) as WidgetKind[];
export const allFields = (k: WidgetKind) => KINDS[k].fields.map((f) => f.key);

/** The four the Dashboard had, in his order (the tiles the website showed: Today, Live edits, Money, Needs you). */
export const DEFAULT_WIDGETS: Widget[] = [
  { id: "w1", kind: "today", size: "small", fields: allFields("today") },
  { id: "w2", kind: "edits", size: "small", fields: allFields("edits") },
  { id: "w3", kind: "money", size: "small", fields: allFields("money") },
  { id: "w4", kind: "needs", size: "small", fields: allFields("needs") },
];
export const WIDGETS_MAX = 12;

/** A saved layout made safe: known kinds, sizes and fields only, unique ids, at most 12. Anything else: the default. */
export function widgetsOf(saved: unknown, fallback: Widget[] = DEFAULT_WIDGETS): Widget[] {
  if (!Array.isArray(saved)) return fallback;
  const out: Widget[] = [], seen = new Set<string>();
  for (const raw of saved.slice(0, WIDGETS_MAX)) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const kind = r.kind as WidgetKind;
    if (!(typeof kind === "string" && kind in KINDS)) continue;
    const size: WidgetSize = r.size === "wide" || r.size === "tall" ? r.size : "small";
    let id = typeof r.id === "string" && /^[A-Za-z0-9_-]{1,24}$/.test(r.id) ? r.id : "";
    if (!id || seen.has(id)) id = newId(seen);
    seen.add(id);
    const known = allFields(kind);
    const fields = Array.isArray(r.fields) ? known.filter((f) => (r.fields as unknown[]).includes(f)) : known;
    out.push({ id, kind, size, fields });
  }
  return out;
}

function newId(seen: Set<string>): string {
  for (let i = 1; ; i++) if (!seen.has(`w${i}`)) return `w${i}`;
}

/** A new widget of a kind, with a fresh id. */
export function addWidget(list: Widget[], kind: WidgetKind): Widget[] {
  if (list.length >= WIDGETS_MAX) return list;
  return [...list, { id: newId(new Set(list.map((w) => w.id))), kind, size: "small", fields: allFields(kind) }];
}

/** The next size when the resize corner is clicked: one cell, two wide, two tall, back to one. */
export const nextSize = (s: WidgetSize): WidgetSize => (s === "small" ? "wide" : s === "wide" ? "tall" : "small");

/** Moves a widget to another place in the order. */
export function moveWidget(list: Widget[], from: number, to: number): Widget[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const next = [...list];
  const [w] = next.splice(from, 1);
  next.splice(to, 0, w);
  return next;
}

/** A widget kind changed: its fields become all of the new kind's. */
export const withKind = (w: Widget, kind: WidgetKind): Widget => ({ ...w, kind, fields: allFields(kind) });
/** A field turned on or off, kept in the kind's order. */
export function withField(w: Widget, key: string, on: boolean): Widget {
  return { ...w, fields: on ? allFields(w.kind).filter((x) => x === key || w.fields.includes(x)) : w.fields.filter((x) => x !== key) };
}
