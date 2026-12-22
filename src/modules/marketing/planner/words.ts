// A post's words, saved as they're typed. The server keeps a number for each save (rev): when someone else saved since,
// nothing is written over and the person chooses. Words that couldn't be saved are kept until the post is opened again.
import { useEffect, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Words } from "../../../../convex/lib/posts";
import { errLine } from "../../../ui/hold";
import type { Post } from "./parts";

export type SaveState = "saved" | "typing" | "saving" | "error" | "conflict";
const held = new Map<string, { words: Words; rev: number }>();
window.addEventListener("beforeunload", (e) => { if (held.size) e.preventDefault(); }); // closing the tab would lose them

export function useWords(post: Post, say: (text: string) => void) {
  const save = useMutation(api.posts.saveWords);
  const id = post._id as string;
  const [words, setWords] = useState<Words>(() => held.get(id)?.words ?? post.words);
  const [state, setState] = useState<SaveState>(held.has(id) ? "error" : "saved");
  const [why, setWhy] = useState("");
  const latest = useRef(post); latest.current = post;
  const w = useRef({ words, rev: held.get(id)?.rev ?? post.rev, dirty: held.has(id), busy: false, stuck: false, here: true, dropped: false, timer: 0 }).current;

  /** Someone else's newer words, when nothing of ours is waiting. */
  const catchUp = () => {
    const p = latest.current;
    if (w.dirty || w.busy || w.stuck || p.rev <= w.rev) return;
    w.rev = p.rev; w.words = p.words; setWords(p.words);
  };
  const run = async (): Promise<boolean> => {
    window.clearTimeout(w.timer);
    if (w.busy || w.stuck || w.dropped) return false;
    if (!w.dirty) return true;
    w.busy = true; if (w.here) setState("saving");
    try {
      do {
        w.dirty = false;
        const { caption, split, captions, notes, youtube } = w.words;
        const r = await save({ postId: id, rev: w.rev, caption, ...(split ? { split } : {}), ...(captions ? { captions } : {}), ...(notes ? { notes } : {}), ...(youtube ? { youtube } : {}) });
        if (r.conflict) { w.stuck = true; w.dirty = true; break; }
        w.rev = r.rev; held.delete(id);
        if (r.back) say(r.back);
      } while (w.dirty);
      if (w.stuck && !w.here) { held.set(id, { words: w.words, rev: w.rev }); say("Someone else changed that post too, so your words aren't saved yet. Open it again to choose."); }
      if (w.here) setState(w.stuck ? "conflict" : "saved");
      return !w.stuck;
    } catch (e) {
      w.dirty = true; setWhy(errLine(e));
      if (w.here) setState("error"); else if (!w.dropped) { held.set(id, { words: w.words, rev: w.rev }); say("Your last words on that post aren't saved. Open it again before you close this tab."); }
      return false;
    } finally { w.busy = false; if (w.here) catchUp(); }
  };
  useEffect(() => { catchUp(); }, [post.rev]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    w.here = true;
    const hide = () => { if (document.visibilityState === "hidden") void run(); };
    const leave = (e: BeforeUnloadEvent) => { if (w.dirty || w.busy) { void run(); e.preventDefault(); } };
    document.addEventListener("visibilitychange", hide); window.addEventListener("beforeunload", leave);
    return () => { document.removeEventListener("visibilitychange", hide); window.removeEventListener("beforeunload", leave); w.here = false; if (w.stuck) held.set(id, { words: w.words, rev: w.rev }); void run(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    words, state, why,
    change: (next: Words) => {
      w.words = next; setWords(next); w.dirty = true;
      if (w.stuck) return;
      if (!w.busy) setState("typing");
      window.clearTimeout(w.timer); w.timer = window.setTimeout(() => void run(), 700);
    },
    /** Saves what's waiting now. False when it couldn't, so a move to the next step waits for it. */
    flush: async () => { for (let i = 0; w.busy && i < 100; i++) await new Promise((r) => window.setTimeout(r, 100)); return await run(); },
    /** The post is being deleted: nothing more is saved. */
    drop: () => { w.dropped = true; window.clearTimeout(w.timer); held.delete(id); },
    useTheirs: () => { w.stuck = false; w.dirty = false; held.delete(id); w.rev = 0; setState("saved"); catchUp(); },
    keepMine: () => { w.stuck = false; w.rev = latest.current.rev; w.dirty = true; void run(); },
  };
}
