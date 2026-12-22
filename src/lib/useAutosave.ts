// Saves a page's words as they're typed (Marketing's Creative kit, Journal and Packets; the Notes page has its own).
// One save at a time, each naming the version it was written on. If someone else saved in between, nothing is
// overwritten: the person is asked. Words never go quietly (as Notes): left while refused, they stay in this tab, the
// list says "Not saved", and they come back when it's opened again; left while someone else's version was in the way, or
// on something that's been deleted since, they're kept as a new one.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { errLine } from "../ui/hold";

export type SaveState = "saved" | "typing" | "saving" | "error" | "conflict";
type Kept = { value: object; rev: number; why: string };
const kept = new Map<string, Kept>(), listeners = new Set<() => void>();
let ids = "";
const keep = (id: string, k: Kept | null) => { if (k) kept.set(id, k); else if (!kept.delete(id)) return; ids = [...kept.keys()].join(" "); listeners.forEach((f) => f()); };
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
/** Ids of what holds words that aren't saved, for a list to mark. */
export const useUnsaved = (): string[] => useSyncExternalStore(subscribe, () => ids).split(" ");
if (typeof window !== "undefined") window.addEventListener("beforeunload", (e) => { if (kept.size) e.preventDefault(); });
const goneSaid = (e: unknown) => /isn't here any more/.test(errLine(e));

export function useAutosave<T extends object>({ id, value: theirs, rev, save, onSwap, asNew, called, say }: {
  id: string; value: T; rev: number; save: (value: T, rev: number) => Promise<{ rev: number; conflict: boolean }>;
  /** Someone else's version is going on screen (an editor that holds its own copy puts it in). */
  onSwap?: (value: T) => void;
  /** Keeps these words as a new record of their own. */
  asNew: (value: T) => Promise<unknown>;
  /** Its name, for a message. */
  called: (value: T) => string;
  say: (message: string) => void;
}) {
  const [was] = useState(() => kept.get(id) ?? null);
  const [value, setValue] = useState<T>((was?.value as T | undefined) ?? theirs);
  const [state, setState] = useState<SaveState>(was ? "error" : "saved");
  const [why, setWhy] = useState(was?.why ?? "");
  const now = useRef({ theirs, rev, save, onSwap, asNew, called, say }); now.current = { theirs, rev, save, onSwap, asNew, called, say };
  const w = useRef({ value, rev: was?.rev ?? rev, dirty: !!was, busy: false, stuck: false, here: true, gone: false, timer: 0 }).current;

  const catchUp = () => {
    const n = now.current;
    if (w.dirty || w.busy || w.stuck || w.gone || n.rev <= w.rev) return;
    w.rev = n.rev; w.value = n.theirs;
    setValue(n.theirs); n.onSwap?.(n.theirs);
  };
  const named = () => `“${now.current.called(w.value) || "Untitled"}”`;
  const hold = (reason: string) => { keep(id, { value: w.value, rev: w.rev, why: reason }); now.current.say(`${named()} isn't saved. Your words are still in it: open it again before you close this tab.`); };
  const later = () => { window.clearTimeout(w.timer); w.timer = window.setTimeout(() => void run(), 700); };
  const run = async () => {
    window.clearTimeout(w.timer);
    if (w.busy || w.stuck || w.gone || !w.dirty) return;
    w.busy = true;
    if (w.here) setState("saving");
    try {
      do {
        w.dirty = false;
        const r = await now.current.save(w.value, w.rev);
        if (r.conflict) { w.stuck = true; w.dirty = true; break; }
        w.rev = r.rev; keep(id, null);
      } while (w.dirty && !w.here && !w.gone);
      if (w.stuck && !w.here && !w.gone) { await now.current.asNew(w.value); w.dirty = false; keep(id, null); now.current.say(`Someone else changed ${named()} too, so yours is kept as a new one.`); }
      if (w.here) { setState(w.stuck ? "conflict" : w.dirty ? "typing" : "saved"); if (w.dirty && !w.stuck) later(); }
    } catch (e) {
      w.dirty = true;
      if (w.gone) return;
      if (w.here) { setWhy(errLine(e)); setState("error"); }
      else if (goneSaid(e)) await now.current.asNew(w.value).then(() => { w.dirty = false; keep(id, null); now.current.say(`${named()} was deleted while you were writing, so your words are kept as a new one.`); }, () => hold(errLine(e)));
      else hold(errLine(e));
    } finally { w.busy = false; if (w.here) catchUp(); }
  };

  useEffect(() => { catchUp(); }, [rev]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    w.here = true; keep(id, null); // it's on screen again
    const hide = () => { if (document.visibilityState === "hidden") void run(); };
    const leave = (e: BeforeUnloadEvent) => { if (w.dirty || w.busy) { void run(); e.preventDefault(); } };
    document.addEventListener("visibilitychange", hide); window.addEventListener("beforeunload", leave);
    return () => {
      document.removeEventListener("visibilitychange", hide); window.removeEventListener("beforeunload", leave);
      w.here = false; w.stuck = false; // the save says again if someone else's version is in the way
      void run();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    value, state, why,
    /** `draw: false`: the editor already shows it, so the page isn't drawn again for every key. */
    set: (p: Partial<T>, draw = true) => {
      if (w.gone) return;
      w.value = { ...w.value, ...p }; w.dirty = true;
      if (draw) setValue(w.value);
      if (!w.stuck) { if (!w.busy) setState("typing"); later(); }
    },
    latest: () => w.value,
    here: () => w.here,
    retry: () => void run(),
    /** Being deleted: nothing more is saved or kept. Answers with a way back, for when the delete doesn't work. */
    drop: () => { window.clearTimeout(w.timer); w.gone = true; return () => { w.gone = false; if (w.dirty) later(); }; },
    useTheirs: () => { w.stuck = false; w.dirty = false; setState("saved"); catchUp(); },
    /** The person chose theirs over the other one. */
    keepMine: () => { w.stuck = false; w.dirty = true; w.rev = now.current.rev; void run(); },
  };
}
