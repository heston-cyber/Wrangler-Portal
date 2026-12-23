// M5 (Mac parity for C-040, Heston Dec 19 9:00 AM CT): every section dashboard gets a thin strip of the pages and items
// opened lately in that section, to pick up where he left off. Like the iPhone's (apps mobile/src/lib/recent.ts), kept in
// this browser only, never sent anywhere. The page's name is the top bar's last crumb.
import { useEffect, useState } from "react";
import { placeKey } from "./place";

export type SectionKey = "projects" | "creative" | "prepro" | "shoots" | "prodtools" | "review" | "delivery" | "clients" | "sales" | "finances" | "marketing";
export type RecentItem = { path: string; label: string; at: number; section?: SectionKey };

/** Each section's dashboard, then the pages under it (the iPhone's SECTIONS: root, pages and also). */
export const SECTION_PATHS: Record<SectionKey, { root: string; under: string[] }> = {
  projects: { root: "/work", under: ["/work", "/projects"] },
  creative: { root: "/creative", under: ["/creative"] },
  prepro: { root: "/pre-pro", under: ["/pre-pro", "/production/shot-lists", "/production/call-sheets", "/production/gear", "/vendors", "/production/pre-pro"] },
  shoots: { root: "/production/shoots", under: ["/production/shoots", "/production/calendar", "/production"] },
  prodtools: { root: "/production/tools", under: ["/production/tools", "/production/pictures", "/production/looks", "/production/sun"] },
  review: { root: "/review", under: ["/review", "/register", "/activity", "/v", "/cut"] },
  delivery: { root: "/delivery", under: ["/delivery", "/production/delivery"] },
  clients: { root: "/clients/overview", under: ["/clients"] },
  sales: { root: "/sales", under: ["/sales", "/proposals", "/payments/quotes", "/sign"] },
  finances: { root: "/finances", under: ["/finances", "/payments", "/budget", "/vendors/payments"] },
  marketing: { root: "/marketing", under: ["/marketing"] },
};
const KEYS = Object.keys(SECTION_PATHS) as SectionKey[];
/** Dashboards themselves aren't worth a row: they're where the strip is. */
const DASHBOARDS = new Set(["/", "/work", "/creative", "/pre-pro", "/production/tools", "/review", "/review/overview", "/delivery", "/clients/overview", "/sales", "/finances", "/marketing",
  "/production", "/payments", "/sign/overview", "/proposals/overview", "/vendors/overview"]);

const bare = (p: string) => { const q = p.split(/[?#]/)[0].replace(/\/+$/, ""); return q || "/"; };
const isUnder = (k: string, b: string) => k === b || k.startsWith(`${b}/`);

/** Which section a page belongs to: the longest matching prefix wins (so /vendors/payments is Finances). */
export function sectionOfPath(path: string): SectionKey | undefined {
  const k = bare(path);
  let best: SectionKey | undefined, len = 0;
  for (const key of KEYS) for (const b of SECTION_PATHS[key].under) if (isUnder(k, b) && b.length > len) { best = key; len = b.length; }
  return best;
}

export const isDashboard = (path: string) => DASHBOARDS.has(bare(path));

/** A page opened: newest first, one row per page (path with its query), at most `max`. */
export function pushRecent(list: RecentItem[], r: RecentItem, max = 40): RecentItem[] {
  return [r, ...list.filter((x) => x.path !== r.path)].slice(0, max);
}

const KEY = "wp.recentItems";
const MAX = 40;
const subs = new Set<(r: RecentItem[]) => void>();
function read(): RecentItem[] {
  try {
    const v = JSON.parse(localStorage.getItem(placeKey(KEY)) ?? "[]");
    return Array.isArray(v) ? v.filter((r) => r && typeof r.path === "string" && typeof r.label === "string" && typeof r.at === "number").slice(0, MAX) : [];
  } catch { return []; }
}
let list: RecentItem[] | null = null;
const all = () => (list ??= read());

/** Remember a page someone opened, by its name. The Dashboard and the section dashboards are skipped. */
export function noteRecent(path: string, label: string) {
  const name = label.trim().slice(0, 60);
  if (!name || isDashboard(path)) return;
  const section = sectionOfPath(path);
  if (!section) return;
  const cur = all();
  if (cur[0]?.path === path && cur[0].label === name) return;
  list = pushRecent(cur, { path, label: name, at: Date.now(), section }, MAX);
  try { localStorage.setItem(placeKey(KEY), JSON.stringify(list)); } catch { /* private window */ }
  subs.forEach((f) => f(list!));
}

export function clearRecent() {
  list = [];
  try { for (const k of Object.keys(localStorage)) if (k === KEY || k.startsWith(`${KEY}.`)) localStorage.removeItem(k); } catch { /* private window */ }
  subs.forEach((f) => f([]));
}

/** A section's own, newest first (15 at most). */
export function useSectionRecent(key: SectionKey): RecentItem[] {
  const [r, setR] = useState<RecentItem[]>(() => all());
  useEffect(() => { subs.add(setR); setR(all()); return () => { subs.delete(setR); }; }, []);
  return r.filter((x) => x.section === key).slice(0, 15);
}
