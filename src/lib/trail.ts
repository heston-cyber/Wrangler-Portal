// C-201 (Heston, Dec 28): the breadcrumb is the path you clicked, from the menu down: Review › All cuts › the cut. A click
// in the page adds the page you were on; a click in the menu, search or an alert starts again; opening a page that is
// already in the path goes back to it. A page opened with no clicks (a direct link) shows the section it belongs to.
//
// The path is kept with the browser's own history entry, so Back and Forward bring back each page's path, a refresh keeps
// it and every tab has its own. It never leaves this browser, and is dropped at sign-out and in another business.
import { useSyncExternalStore } from "react";
import { placeKey } from "./place";

/** One page of the path. `up`: what the page itself says it sits under, so pages side by side take each other's place. */
export type Step = { to?: string; label: string; up?: string };
/** What the top bar shows now: the pages before this one, this page's name, and the page it says it sits under. `self`: the
 *  page's own crumbs before its name (a project's name, on its Cuts tab). */
export type Shown = { url: string; steps: Step[]; self?: Step[]; label: string; up?: Step };

const MAX = 12; // the first page and the latest ones; the middle of a longer path is let go
const bare = (u: string) => u.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
export const samePage = (a?: string, b?: string) => !!a && !!b && bare(a) === bare(b);
const sameAddress = (a?: string, b?: string) => {
  if (!samePage(a, b)) return false;
  const q = (u: string) => [...new URLSearchParams(u.split("?")[1] ?? "")].map((x) => x.join("=")).sort().join("&");
  return q(a!) === q(b!);
};
const keyOf = (s?: Step) => (s ? `${s.label}|${s.to ? bare(s.to) : ""}` : undefined);

/** One page under one name: the same page, or a tab of it (All tasks, under Tasks). A client and its project may share a name. */
const sameStep = (a: Step, b: Step) => {
  if (a.label !== b.label) return false;
  if (!a.to || !b.to) return a.to === b.to;
  const [x, y] = [bare(a.to), bare(b.to)];
  return x === y || y.startsWith(`${x}/`) || x.startsWith(`${y}/`);
};
/** A page is in the path once: coming to it again goes back to it. Also cleans a path kept before this rule. */
export const tidy = (path: Step[]): Step[] => path.reduce<Step[]>((out, s) => {
  const i = out.findIndex((o) => sameStep(o, s));
  return [...(i < 0 ? out : out.slice(0, i)), s];
}, []);

/** The path for `to`, opened by a click on the page `at`. Null: the page's own place. */
export function stepsAfter(at: Shown, to: string, via: Step[] = []): Step[] | null {
  if (bare(to) === "/") return null;
  if (samePage(at.url, to) && !via.length) return at.steps.length ? at.steps : null;
  const name = at.label.trim();
  const me: Step[] = name && name !== "…" ? [{ to: at.url, label: name.slice(0, 80), up: keyOf(at.up) }] : [];
  me.unshift(...(at.self ?? []));
  // Going up to the page this one sits under ("All projects", or after deleting it): it isn't a step on the way there.
  const chain = samePage(at.up?.to, to) ? [...at.steps] : [...at.steps, ...me];
  for (const v of via) if (!chain.some((s) => samePage(s.to, v.to) || s.label === v.label)) chain.push(v);
  const seen = chain.findIndex((s) => samePage(s.to, to));
  const path = tidy(seen < 0 ? chain : chain.slice(0, seen));
  return !path.length ? null : path.length > MAX ? [path[0], ...path.slice(1 - MAX)] : path;
}

/** What the top bar shows before the page's name. `own`: the crumbs the page wrote. `menu`: where the page sits in the menu. */
export function resolveSteps({ steps, own, here, url, menu = [] }: { steps: Step[] | null; own: Step[]; here: string; url: string; menu?: Step[] }): { steps: Step[]; up?: Step } {
  // Its own place: the menu's path to it, when it is a menu page or names one (so Quotes sits under Sales, as in the menu).
  let home = own;
  const at = menu.map((m) => (m.to?.includes("?") ? sameAddress(m.to, url) : samePage(m.to, url))).lastIndexOf(true);
  if (at >= 0) home = menu.slice(0, at);
  else for (let i = own.length - 1; i >= 0; i--) {
    const m = menu.map((x) => sameAddress(x.to, own[i].to)).lastIndexOf(true);
    if (m >= 0) { home = [...menu.slice(0, m), ...own.slice(i)]; break; }
  }
  if (home.at(-1)?.label === here) home = home.slice(0, -1);
  const up = home.at(-1), last = steps?.at(-1);
  if (!steps || !last) return { steps: home, up };
  let path = tidy(steps);
  // Pages side by side (two settings, two cuts of the same list, a new proposal and what it became) replace each other.
  if (last.up === keyOf(up) && (up || last.label === here)) path = path.slice(0, -1);
  // Its parent is one view of a page (a client's folder in Delivery): keep the page's own steps down to that view.
  else if (up && sameAddress(last.to, up.to)) path = path.length > 1 ? tidy([...path.slice(0, -1), ...home.slice(home.findIndex((s) => samePage(s.to, up.to)))]) : home;
  if (path.length && sameStep(path[path.length - 1], { to: url, label: here })) path = path.slice(0, -1); // this page, under its own name
  return { steps: path.length ? path : home, up };
}

/** A path too long for the bar: its first and last pages, with the ones between behind "…". */
export function foldSteps(steps: Step[], max = 3): { first: Step[]; middle: Step[]; last: Step[] } {
  return steps.length <= max ? { first: steps, middle: [], last: [] } : { first: steps.slice(0, 1), middle: steps.slice(1, -1), last: steps.slice(-1) };
}

// ---------- this tab's path ----------
type Kept = { tag: string; steps: Step[] };
const RUN = "wp.trail";
/** Who the path belongs to: this sign-in and this business. */
const tag = () => {
  try {
    let run = sessionStorage.getItem(RUN);
    if (!run) sessionStorage.setItem(RUN, (run = Math.random().toString(36).slice(2)));
    return `${run}.${placeKey(RUN)}`;
  } catch { return placeKey(RUN); }
};
const fromHistory = (): Kept | null => {
  const k = typeof history === "undefined" ? null : (history.state as { wpTrail?: Kept } | null)?.wpTrail;
  return k && typeof k.tag === "string" && Array.isArray(k.steps) ? k : null;
};
const urlNow = () => location.pathname + location.search;
let kept: Kept | null = fromHistory();
let at = typeof location === "undefined" ? "" : urlNow();
let shown: Shown | null = null;
const subs = new Set<() => void>();
const tell = () => subs.forEach((f) => f());

/** The clicked path of the page that is open, or null when it was opened without one. */
export const clickedSteps = (): Step[] | null => (kept && kept.steps.length && kept.tag === tag() ? kept.steps : null);

/** Several pages tidy their address (replaceState), which clears what was kept with it: put it back. */
export function keepSteps() {
  at = urlNow();
  if (!kept || fromHistory()) return;
  try { history.replaceState({ ...(history.state as object | null), wpTrail: kept }, ""); } catch { /* the browser limits how often */ }
}
if (typeof window !== "undefined") {
  // Added before any page's own listeners, so the path is right when they draw.
  window.addEventListener("popstate", () => { const k = fromHistory(); if (k || !samePage(at, urlNow())) kept = k; at = urlNow(); });
  window.addEventListener("pagehide", keepSteps);
}

/** The history state for a page about to open (lib/router.ts). */
export function openWith(to: string, { start, via }: { start?: boolean; via?: Step[] } = {}): { wpTrail: Kept } | null {
  keepSteps();
  const now: Shown = shown && samePage(shown.url, urlNow()) ? { ...shown, url: urlNow() } : { url: urlNow(), steps: clickedSteps() ?? [], label: "" };
  // Moving inside a page (a folder of a delivery) keeps the path that was clicked, not what the bar made of it: that would be worked out again, on top.
  const steps = start ? (via?.length ? via : null) : samePage(now.url, to) && !via?.length ? clickedSteps() : stepsAfter(now, to, via);
  kept = steps && { tag: tag(), steps };
  at = to;
  return kept && { wpTrail: kept };
}
/** The menu's link to the page already open: its path starts again there. */
export function startHere() {
  if (!kept) return;
  kept = null;
  history.replaceState(null, "");
  window.dispatchEvent(new Event("wr:navigate"));
}

/** The top bar says what it shows; the next click starts from it. */
export function showSteps(s: Shown | null) {
  if (JSON.stringify(s) === JSON.stringify(shown)) return;
  shown = s; tell();
}
export const useShownSteps = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => shown, () => null);
/** The page you came from, for a page that closes itself (a deleted cut). */
export const cameFrom = (): string | undefined => clickedSteps()?.at(-1)?.to;

/** Signed out: the names in this tab's paths aren't for whoever signs in next. */
export function clearTrail() {
  kept = null; shown = null;
  try { sessionStorage.removeItem(RUN); } catch { /* private window */ }
}
