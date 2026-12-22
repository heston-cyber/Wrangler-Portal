// @vitest-environment jsdom
// Marketing's autosave (src/lib/useAutosave.ts): one save at a time, nothing overwritten, nothing lost when it's refused.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useAutosave, useUnsaved } from "../src/lib/useAutosave";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type V = { name: string };
let root: Root, s: ReturnType<typeof useAutosave<V>>, saves: [V, number][], kept: V[], said: string[], answer: (v: V, rev: number) => Promise<{ rev: number; conflict: boolean }>;
function Page({ id, value, rev }: { id: string; value: V; rev: number }) {
  s = useAutosave<V>({ id, value, rev, save: (v, r) => { saves.push([v, r]); return answer(v, r); }, asNew: async (v) => { kept.push(v); }, called: (v) => v.name, say: (m) => { said.push(m); } });
  return <p>{s.value.name} {s.state}</p>;
}
const draw = (id: string, name: string, rev: number) => act(async () => root.render(<Page key={id} id={id} value={{ name }} rev={rev} />));
const wait = (ms = 800) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const type = (name: string) => act(async () => s.set({ name }));
const text = () => document.querySelector("p")?.textContent;
beforeEach(() => { vi.useFakeTimers(); const h = document.createElement("div"); document.body.append(h); root = createRoot(h); saves = []; kept = []; said = []; answer = async (_v, rev) => ({ rev: rev + 1, conflict: false }); });
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.useRealTimers(); });

test("typing is saved once it pauses, each save on the version before it", async () => {
  await draw("a", "One", 1);
  await type("Two"); await type("Three"); expect(text()).toBe("Three typing"); await wait();
  expect(saves).toEqual([[{ name: "Three" }, 1]]); expect(text()).toBe("Three saved");
  await type("Four"); await wait(); expect(saves[1]).toEqual([{ name: "Four" }, 2]);
});
test("what's typed while a save is on its way is saved next, never at the same time", async () => {
  let done: (() => void) | null = null;
  answer = (_v, rev) => new Promise((ok) => { done = () => ok({ rev: rev + 1, conflict: false }); });
  await draw("b", "One", 1); await type("Two"); await wait(); await type("Three"); await wait(3000);
  expect(saves).toHaveLength(1);
  await act(async () => done!()); await wait(); expect(saves[1]).toEqual([{ name: "Three" }, 2]);
  await act(async () => done!()); expect(text()).toBe("Three saved");
});
test("someone else's newer version shows when nothing is waiting, and is never written over", async () => {
  await draw("c", "One", 1); await draw("c", "Theirs", 2); expect(text()).toBe("Theirs saved");
  answer = async (_v, rev) => ({ rev: 3, conflict: rev !== 3 });
  await type("Mine"); await wait(); expect(text()).toBe("Mine conflict");
  await draw("c", "Theirs again", 3); expect(text()).toBe("Mine conflict");
  await type("Mine still"); await wait(); expect(saves).toHaveLength(1); // nothing more goes out until they choose
  await act(async () => s.keepMine()); expect(saves[1]).toEqual([{ name: "Mine still" }, 3]); expect(text()).toBe("Mine still saved");
});
test("choosing theirs throws mine away", async () => {
  await draw("d", "One", 1); answer = async () => ({ rev: 2, conflict: true }); await type("Mine"); await wait();
  await draw("d", "Theirs", 2); await act(async () => s.useTheirs()); expect(text()).toBe("Theirs saved");
});
test("leaving the page saves what's typed; refused words come back when it's opened again", async () => {
  await draw("e", "One", 1); await type("Two"); await draw("other", "x", 1); expect(saves).toEqual([[{ name: "Two" }, 1]]);
  await draw("f", "One", 1); answer = async () => { throw new Error("Too long."); }; await type("Kept"); await draw("other", "x", 1); await wait(0);
  expect(said).toEqual([expect.stringMatching(/“Kept” isn't saved/)]);
  const List = () => <p>{useUnsaved().includes("f") ? "marked" : "no"}</p>;
  await act(async () => root.render(<List />)); expect(text()).toBe("marked");
  await draw("f", "One", 1); expect(text()).toBe("Kept error");
  answer = async (_v, rev) => ({ rev: rev + 1, conflict: false }); await act(async () => s.retry()); expect(text()).toBe("Kept saved");
});
test("a record being deleted saves nothing more, unless the delete fails", async () => {
  await draw("g", "One", 1); await type("Two"); let back = () => {}; await act(async () => { back = s.drop(); }); await wait(); expect(saves).toEqual([]);
  await act(async () => back()); await wait(); expect(saves).toHaveLength(1);
});
test("left while someone else's version is in the way, or on something deleted since: kept as a new one", async () => {
  await draw("h", "One", 1); answer = async () => ({ rev: 2, conflict: true }); await type("Mine"); await wait(); expect(text()).toBe("Mine conflict");
  await draw("other", "x", 1); await wait(0);
  expect(kept).toEqual([{ name: "Mine" }]); expect(said).toEqual([expect.stringMatching(/Someone else changed “Mine” too/)]);
  await draw("i", "One", 1); answer = async () => { throw new Error("That article isn't here any more."); }; await type("Gone"); await draw("other", "x", 1); await wait(0);
  expect(kept[1]).toEqual({ name: "Gone" }); expect(said[1]).toMatch(/was deleted while you were writing/);
  const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); expect(e.defaultPrevented).toBe(false); // nothing left waiting in this tab
});
