// The setup tracker's list (convex/setupTrack.ts), for the tracker at the top right, the walk-through after sign-in and the
// setup pages, which all show the same count. Null (nothing to show) once it's all done, for a demo copy, and inside the
// iPhone app, which has its own steps (Heston, Dec 23: "Approve it all"; the iPhone app comes later).
import { useContext, useEffect, useMemo, useRef } from "react";
import { useMutation, useQueries, type RequestForQueries, type useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { Ctx } from "../modules/vendor/ctx";
import { inIphoneApp } from "./inApp";
import { captureError } from "./sentry";
import { desktop } from "./desktop";
import { setUpAgain, stepsFor } from "./deviceSetup";
import { navigate, useLocation } from "./router";

export type Track = NonNullable<ReturnType<typeof useQuery<typeof api.setupTrack.progress>>>;
export type TrackStep = Track["steps"][number];
/** A vendor's list is for the business their side is showing; everyone else's is for the one they're in. */
export function useTrackBiz(vendor: boolean): { businessId?: Id<"businesses"> } | "skip" {
  const { biz } = useContext(Ctx);
  return inIphoneApp() || (vendor && !biz) ? "skip" : vendor ? { businessId: biz! } : {};
}
/** Asked with useQueries, which hands a failure back instead of throwing it: the tracker sits on every page, so a slow or
 *  failed answer (a release under way, say) only leaves the tracker out, and never takes the page down with it. */
function useAnswer(vendor: boolean): Track | null | undefined | Error {
  const which = useTrackBiz(vendor), biz = which === "skip" ? which : which.businessId;
  return useQueries(useMemo((): RequestForQueries => (biz === "skip" ? {} : { t: { query: api.setupTrack.progress, args: biz ? { businessId: biz } : {} } }), [biz])).t;
}
export function useTrack(vendor = false): Track | null | undefined {
  const a = useAnswer(vendor);
  return a instanceof Error ? null : a;
}
export const isOver = (s: TrackStep) => s.done || s.skipped;
export const countText = (t: Pick<Track, "done" | "total">) => `${t.done} of ${t.total} done`;

/** After sign-in, once: their first page is Home, so the first step that's left opens. Someone who came to a page of its
 *  own (a link from an email, a shared link) stays on it, and isn't walked through until they next sign in. */
export function useWalkThrough(vendor: boolean) {
  const a = useAnswer(vendor), failed = a instanceof Error ? a : null, t = failed ? null : a as Track | null | undefined, { path } = useLocation();
  useEffect(() => { if (failed) captureError(failed); }, [failed]); // here only: this is on every page, once
  const which = useTrackBiz(vendor), walked = useMutation(api.setupTrack.walked), went = useRef<string | null>(null);
  const walk = t?.walk ?? null, at = t === undefined || which === "skip" ? null : which.businessId ?? "mine";
  useEffect(() => { // only on the page's first answer: a step that turns up later never pulls them away from an open Home
    if (!at || which === "skip" || went.current === at) return;
    went.current = at;
    if (!walk) return;
    void walked(which).catch(() => undefined);
    if (/^\/(dashboard\/?)?$/.test(path) && !location.search) navigate(walk, { start: true });
  }, [walk, at]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each business they open
}

/** The setup pages opened any other way (a link, the tracker) count as this sign-in's walk-through too. */
export function useWalked(t: Track | null | undefined, vendor = false) {
  const which = useTrackBiz(vendor), walked = useMutation(api.setupTrack.walked), did = useRef(false);
  const due = !!t?.walk && which !== "skip";
  useEffect(() => { if (due && !did.current) { did.current = true; void walked(which as object).catch(() => undefined); } }, [due]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** The setup page to open after this one: the next with a step left, or null when there's none. `pages`: each page's own
 *  steps, in order. */
export function nextPage<P>(t: Track | null | undefined, pages: { page: P; keys: string[] }[], at: P): P | null {
  const i = pages.findIndex((x) => x.page === at), rest = pages.slice(i + 1);
  if (!t) return rest[0]?.page ?? null; // no list (already all done, or a demo copy): the pages in order, as before
  return rest.find((x) => t.steps.some((s) => x.keys.includes(s.key) && !isOver(s)))?.page ?? null;
}

/** Inside the Mac app, its own two steps open its own setup screens; anywhere else, the page that says how to get it. */
const MAC: Record<string, "alerts" | "login"> = { macAlerts: "alerts", macLogin: "login" };
export function openOnMac(key: string, me: Parameters<typeof stepsFor>[1]): (() => void) | null {
  return MAC[key] && stepsFor(desktop(), me).includes(MAC[key]) ? setUpAgain : null;
}
/** WP was set to open at login outside its setup screens (its own menu, or before the tracker): tick the step. */
export function useLoginTick(t: Track | null | undefined) {
  const done = useMutation(api.setupTrack.macDone);
  const ask = !!t?.steps.some((s) => s.key === "macLogin" && !s.done) && typeof desktop()?.openAtLogin === "function";
  useEffect(() => {
    if (ask) void Promise.resolve().then(() => desktop()!.openAtLogin!()).then((on) => (on === true ? done({ step: "login" }) : null)).catch(() => undefined);
  }, [ask]); // eslint-disable-line react-hooks/exhaustive-deps
}
