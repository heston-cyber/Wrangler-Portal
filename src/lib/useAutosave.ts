// Saves a page's words as they're typed (Marketing's Creative kit, Journal and Packets; the Notes page has its own).
// One save at a time, each naming the version it was written on. If someone else saved in between, nothing is
// overwritten: the person is asked. Words the server refused, on a page that was then left, stay in this tab and come
// back when it's opened again; the browser asks before closing the tab.
import { useEffect, useRef, useState } from "react";
import { errLine } from "../ui/hold";

export type SaveState = "saved" | "typing" | "saving" | "error" | "conflict";
type Kept = { value: object; rev: number; why: string };
const kept = new Map<string, Kept>();
if (typeof window !== "undefined") window.addEventListener("beforeunload", (e) => { if (kept.size) e.preventDefault(); });

export function useAutosave<T extends object>({ id, value: theirs, rev, save, onSwap }: {
  id: string; value: T; rev: number; save: (value: T, rev: number) => Promise<{ rev: number; conflict: boolean }>;
  /** Someone else's version is going on screen (an editor that holds its own copy puts it in). */
  onSwap?: (value: T) => void;
}) {
  const [was] = useState(() => kept.get(id) ?? null);
  const [value, setValue] = useState<T>((was?.value as T | undefined) ?? theirs);
  const [state, setState] = useState<SaveState>(was ? "error" : "saved");
  const [why, setWhy] = useState(was?.why ?? "");
  const now = useRef({ theirs, rev, save, onSwap }); now.current = { theirs, rev, save, onSwap };
  const w = useRef({ value, rev: was?.rev ?? rev, dirty: !!was, busy: false, stuck: false, here: true, gone: false, timer: 0 }).current;

  const catchUp = () => {
    const n = now.current;
    if (w.dirty || w.busy || w.stuck || w.gone || n.rev <= w.rev) return;
    w.rev = n.rev; w.value = n.theirs;
    setValue(n.theirs); n.onSwap?.(n.theirs);
  };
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
        w.rev = r.rev; kept.delete(id);
      } while (w.dirty && !w.here && !w.gone);
      if (w.stuck && !w.here && !w.gone) kept.set(id, { value: w.value, rev: w.rev, why: "Someone else changed this while you were away." });
      if (w.here) { setState(w.stuck ? "conflict" : w.dirty ? "typing" : "saved"); if (w.dirty && !w.stuck) later(); }
    } catch (e) {
      w.dirty = true;
      if (w.gone) return;
      if (w.here) { setWhy(errLine(e)); setState("error"); } else kept.set(id, { value: w.value, rev: w.rev, why: errLine(e) });
    } finally { w.busy = false; if (w.here) catchUp(); }
  };

  useEffect(() => { catchUp(); }, [rev]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    w.here = true; kept.delete(id); // it's on screen again
    const hide = () => { if (document.visibilityState === "hidden") void run(); };
    const leave = (e: BeforeUnloadEvent) => { if (w.dirty || w.busy) { void run(); e.preventDefault(); } };
    document.addEventListener("visibilitychange", hide); window.addEventListener("beforeunload", leave);
    return () => {
      document.removeEventListener("visibilitychange", hide); window.removeEventListener("beforeunload", leave);
      w.here = false;
      if (w.stuck && w.dirty && !w.gone) kept.set(id, { value: w.value, rev: w.rev, why: "Someone else changed this while you were writing." });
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
