// First-time setup (Heston, Dec 22): the short steps the Mac app shows once to each person on each computer, after they
// sign in: allow alerts, then open WP at login. This file decides which steps someone gets and remembers the ones they've
// had. It is kept in the app's own storage per person, not per business, so moving between businesses doesn't bring it
// back, and someone who later joins as a client (a vendor gets no alerts) is only asked what's new. A browser, the iPhone
// app (it has its own steps) and a Mac app without the calls get no steps.
import { useEffect, useReducer, useRef } from "react";
import { desktop, getsAlerts, type DesktopBridge } from "./desktop";

export type SetupStep = "alerts" | "login";
export type SetupMe = { id: string; role?: string | null; allowed?: boolean };

/** The steps this computer can offer this person. */
export function stepsFor(d: DesktopBridge | null, me: SetupMe | null | undefined): SetupStep[] {
  if (!d || !me) return [];
  return [
    ...(getsAlerts(me) && typeof d.askAlerts === "function" && typeof d.openAlertSettings === "function" ? ["alerts" as const] : []),
    ...(typeof d.openAtLogin === "function" && typeof d.setOpenAtLogin === "function" ? ["login" as const] : []),
  ];
}

const keyOf = (id: string) => `wp.deviceSetup.${id}`;
/** Kept for this visit too, so a computer that can't save it doesn't ask again on the next page. */
const thisVisit = new Map<string, Set<string>>();
function seen(id: string): Set<string> {
  const out = new Set(thisVisit.get(id));
  try { const v: unknown = JSON.parse(localStorage.getItem(keyOf(id)) ?? "[]"); if (Array.isArray(v)) for (const x of v) if (typeof x === "string") out.add(x); } catch { /* unreadable: ask again */ }
  return out;
}
export function markSeen(id: string, step: SetupStep) {
  const all = seen(id).add(step);
  thisVisit.set(id, all);
  try { localStorage.setItem(keyOf(id), JSON.stringify([...all])); } catch { /* private window: this visit only */ }
}
export function dueSteps(d: DesktopBridge | null, me: SetupMe | null | undefined): SetupStep[] {
  const had = me ? seen(me.id) : new Set<string>();
  return stepsFor(d, me).filter((s) => !had.has(s));
}

/** Pages the steps never cover: a release being signed, a connector's request, and Google's answer coming back. */
export const keepsPage = (path: string, search: string) => /^\/(releases|confirm)\//.test(path) || new URLSearchParams(search).has("gcode");

const asks = new Set<() => void>();
/** Settings: "Set up again". */
export const setUpAgain = () => asks.forEach((f) => f());

export type SetupRun = { steps: SetupStep[]; again: boolean; close: () => void };
/** The steps to show now, or null. They're settled once per person and side, so a step just finished doesn't end the run. */
export function useDeviceSetup(me: SetupMe | null | undefined): SetupRun | null {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const run = useRef<{ who: string; steps: SetupStep[]; again: boolean } | null>(null);
  const who = me ? `${me.id}:${getsAlerts(me)}` : null;
  if (me && who && run.current?.who !== who) run.current = { who, steps: dueSteps(desktop(), me), again: false };
  const latest = useRef(me); latest.current = me;
  useEffect(() => {
    const again = () => { const m = latest.current; if (m) { run.current = { who: `${m.id}:${getsAlerts(m)}`, steps: stepsFor(desktop(), m), again: true }; redraw(); } };
    asks.add(again);
    return () => { asks.delete(again); };
  }, []);
  if (!me || !run.current?.steps.length) return null;
  return { steps: run.current.steps, again: run.current.again, close: () => { if (run.current) run.current = { ...run.current, steps: [] }; redraw(); } };
}
