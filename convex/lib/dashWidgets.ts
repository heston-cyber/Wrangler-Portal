// Dec 19 (C-037, Heston: Dashboard widgets you hold to edit, move, resize and change, built in the iPhone app): the
// layout the app saves in prefs "dashWidgets". Checked here so a bad save can't land in the account's settings.
export const DASH_KINDS = ["today", "edits", "money", "needs", "coming", "tasks", "messages", "notes", "cuts"] as const; // notes, cuts: the app thread, Dec 19
export const DASH_SIZES = ["small", "wide", "tall"] as const;
export const DASH_MAX = 12;
export const DASH_FIELDS_MAX = 12;
const ID = /^[A-Za-z0-9_-]{1,40}$/;
const FIELD = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

/** True when `v` is a list of at most 12 widgets, each { id, kind, size, fields }, ids unique, nothing else in them. */
export function dashWidgetsOk(v: unknown): boolean {
  if (!Array.isArray(v) || v.length > DASH_MAX) return false;
  const ids = new Set<string>();
  for (const w of v) {
    if (!w || typeof w !== "object" || Array.isArray(w)) return false;
    const o = w as Record<string, unknown>;
    if (Object.keys(o).some((k) => !["id", "kind", "size", "fields"].includes(k))) return false;
    if (typeof o.id !== "string" || !ID.test(o.id) || ids.has(o.id)) return false;
    ids.add(o.id);
    if (!(DASH_KINDS as readonly unknown[]).includes(o.kind)) return false;
    if (!(DASH_SIZES as readonly unknown[]).includes(o.size)) return false;
    if (!Array.isArray(o.fields) || o.fields.length > DASH_FIELDS_MAX || o.fields.some((f) => typeof f !== "string" || !FIELD.test(f))) return false;
  }
  return true;
}

// Dec 19 (C-039, Heston: every top-level side-menu item opens a dashboard of its own section): prefs "sectionWidgets"
// holds one layout per section, each the same list as the Dashboard's.
export const SECTIONS = ["projects", "creative", "prepro", "shoots", "review", "delivery", "clients", "sales", "finances", "marketing"] as const;

/** True when `v` is an object whose keys are known sections only, each a layout dashWidgetsOk accepts. */
export function sectionWidgetsOk(v: unknown): boolean {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  return Object.entries(v as Record<string, unknown>).every(([k, layout]) => (SECTIONS as readonly string[]).includes(k) && dashWidgetsOk(layout));
}
