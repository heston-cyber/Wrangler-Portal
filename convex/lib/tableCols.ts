// Dec 19 (C-016, W4): how a person has shaped a table (src/ui/columns.tsx): its columns' order, the ones hidden and a
// sort. Kept with the owner's prefs ("tableCols": one entry per table); made whole here, so a bad save never breaks a page.
export const TABLE_IDS = ["projects", "tasks"] as const;
export type TableId = (typeof TABLE_IDS)[number];
export type ColPrefs = { order: string[]; hidden: string[]; sort?: { key: string; dir: "asc" | "desc" } };

const keys = (x: unknown): string[] => (Array.isArray(x) ? [...new Set(x.filter((k): k is string => typeof k === "string" && /^[a-z][a-z0-9]{0,23}$/i.test(k)))].slice(0, 24) : []);

export function colPrefsOf(x: unknown): ColPrefs {
  const o = (x && typeof x === "object" && !Array.isArray(x) ? x : {}) as Record<string, unknown>;
  const s = (o.sort && typeof o.sort === "object" ? o.sort : null) as Record<string, unknown> | null;
  const sortKey = s ? keys([s.key])[0] : undefined;
  return { order: keys(o.order), hidden: keys(o.hidden), ...(sortKey && (s!.dir === "asc" || s!.dir === "desc") ? { sort: { key: sortKey, dir: s!.dir } } : {}) };
}

/** The saved value of prefs "tableCols": only known tables, each made whole. */
export function tableColsOf(x: unknown): Partial<Record<TableId, ColPrefs>> {
  const o = (x && typeof x === "object" && !Array.isArray(x) ? x : {}) as Record<string, unknown>;
  const out: Partial<Record<TableId, ColPrefs>> = {};
  for (const t of TABLE_IDS) if (t in o) out[t] = colPrefsOf(o[t]);
  return out;
}
