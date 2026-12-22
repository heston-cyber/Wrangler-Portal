// WP Notes (M1) and Meetings (M2): how a page of words is saved as it's typed. Moved out of Notes.tsx as it was, so a
// meeting saves exactly as a note does.
import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { MAX_NOTE_TITLE, whole } from "../../../convex/lib/noteBody";
import { errLine } from "../../ui/hold";
import { swapWords } from "./NoteEditor";

export type Written = { _id: string; title: string; body: string; rev: number };
export type SavesTo = {
  what: "note" | "meeting";
  save: (rev: number, title: string, body: string) => Promise<{ rev: number; conflict: boolean }>;
  /** Keeps these words as a new note or meeting, and answers with its id. */
  copy: (title: string, body: string) => Promise<string>;
};
export type SaveState = "saved" | "saving" | "typing" | "error" | "conflict";

/** Words the server refused, for a page (a note or a meeting) that was then closed. Kept in this tab only, until it is opened again: the
 *  browser asks before closing the tab, and the list says which one it is. */
type Held = { title: string; body: string; rev: number; why: string };
export const held = {
  notes: new Map<string, Held>(), listeners: new Set<() => void>(), ids: "",
  set(id: string, h: Held | null) { if (h) held.notes.set(id, h); else if (!held.notes.delete(id)) return; held.ids = [...held.notes.keys()].join(" "); held.listeners.forEach((f) => f()); },
  subscribe: (f: () => void) => { held.listeners.add(f); return () => { held.listeners.delete(f); }; },
};
if (typeof window !== "undefined") window.addEventListener("beforeunload", (e) => { if (held.notes.size) e.preventDefault(); });
const goneSaid = (e: unknown) => /isn't here any more/.test(errLine(e));

/** Saves the title and words as they're typed: one save at a time, each naming the version it was written on. If someone
 *  else saved in between, nothing is overwritten: the person is asked, and their words are kept until they answer. */
export function useAutosave(note: Written, to: SavesTo, show: (m: string) => void) {
  const id = note._id, what = to.what;
  const [kept] = useState(() => held.notes.get(id) ?? null);
  const [title, setTitle] = useState(kept?.title ?? note.title);
  const [state, setState] = useState<SaveState>(kept ? "error" : "saved");
  const [why, setWhy] = useState(kept?.why ?? "");
  const [copying, setCopying] = useState(false);
  const ed = useRef<Editor | null>(null);
  const latest = useRef(note); latest.current = note;
  // base: the words as they were opened, until something is typed (doc).
  const w = useRef({ title: kept?.title ?? note.title, base: kept?.body ?? note.body, doc: null as Editor["state"]["doc"] | null, rev: kept?.rev ?? note.rev, dirty: !!kept, busy: false, stuck: false, here: true, deleted: false, timer: 0 }).current;
  const words = () => (w.doc ? JSON.stringify(w.doc.toJSON()) : w.base);

  /** Puts someone else's newer version on screen, when nothing of ours is waiting. */
  const catchUp = () => {
    const n = latest.current;
    if (w.dirty || w.busy || w.stuck || w.deleted || n.rev <= w.rev) return;
    w.rev = n.rev; w.title = n.title; w.base = n.body; w.doc = null;
    setTitle(n.title);
    if (ed.current && !ed.current.isDestroyed) swapWords(ed.current, n.body);
  };
  /** Ours, kept as a new one of our own, in one step (so words the server refuses leave nothing empty behind). */
  const copy = () => to.copy(`${whole(w.title || "Untitled", MAX_NOTE_TITLE - 13)} (my version)`, words());
  const hold = (reason: string) => { held.set(id, { title: w.title, body: words(), rev: w.rev, why: reason }); show(`“${w.title || "Untitled"}” isn't saved. Your words are still in it: open it again before you close this tab.`); };
  const run = async () => {
    window.clearTimeout(w.timer);
    if (w.busy || w.stuck || w.deleted || !w.dirty) return;
    w.busy = true;
    if (w.here) setState("saving");
    try {
      do {
        w.dirty = false;
        const r = await to.save(w.rev, w.title, words());
        if (r.conflict) { w.stuck = true; w.dirty = true; break; }
        w.rev = r.rev;
        held.set(id, null);
      } while (w.dirty && !w.here && !w.deleted);
      if (w.stuck && !w.here && !w.deleted) { await copy(); held.set(id, null); show(`Someone else changed that ${what} too, so yours is kept as a new ${what}.`); }
      if (w.here) setState(w.stuck ? "conflict" : w.dirty ? "typing" : "saved");
      if (w.here && w.dirty && !w.stuck) later();
    } catch (e) {
      w.dirty = true;
      const reason = errLine(e);
      setWhy(reason);
      if (w.deleted) { /* it was being deleted: nothing to keep */ }
      else if (w.here) setState("error");
      else if (goneSaid(e)) await copy().then(() => show(`That ${what} was deleted while you were writing, so your words are kept as a new ${what}.`), () => hold(reason));
      else hold(reason);
    } finally { w.busy = false; if (w.here) catchUp(); }
  };
  const later = () => { window.clearTimeout(w.timer); w.timer = window.setTimeout(() => void run(), 700); };
  const touched = () => { if (w.deleted) return; w.dirty = true; if (!w.stuck) { if (!w.busy) setState("typing"); later(); } };

  useEffect(() => { catchUp(); }, [note.rev]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    w.here = true;
    held.set(id, null); // it's on screen again
    // Leaving the page or the app: save now; if a save is still on its way, the browser asks before closing.
    const hide = () => { if (document.visibilityState === "hidden") void run(); };
    const leave = (e: BeforeUnloadEvent) => { if (w.dirty || w.busy) { void run(); e.preventDefault(); } };
    document.addEventListener("visibilitychange", hide); window.addEventListener("beforeunload", leave);
    return () => { document.removeEventListener("visibilitychange", hide); window.removeEventListener("beforeunload", leave); w.here = false; w.stuck = false; void run(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    title, state, why, copying, editor: ed, body: w.base,
    /** Is this still the one on screen? */
    here: () => w.here,
    onTitle: (t: string) => { w.title = t; setTitle(t); touched(); },
    onWords: (e: Editor) => { w.doc = e.state.doc; touched(); },
    retry: () => void run(),
    /** It is being deleted: nothing more is saved or kept. Answers with a way back, for when the delete doesn't work. */
    drop: () => { window.clearTimeout(w.timer); w.deleted = true; return () => { w.deleted = false; if (w.dirty) later(); }; },
    useTheirs: () => { w.stuck = false; w.dirty = false; setState("saved"); catchUp(); },
    /** Nothing can be typed while the copy is made, and it's made once. */
    mineAsNew: async () => {
      if (copying) return null;
      setCopying(true); ed.current?.setEditable(false, false);
      try { const made = await copy(); w.stuck = false; w.dirty = false; setState("saved"); catchUp(); return made; }
      finally { setCopying(false); if (ed.current && !ed.current.isDestroyed) ed.current.setEditable(true, false); }
    },
  };
}
