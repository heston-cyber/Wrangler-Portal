// @vitest-environment jsdom
// Delivery's folders as a list, and the pictures on a folder (C-199, C-200; Heston, Dec 28).
//   DL-1 icons or a list, for the owner and for clients: folders on one left edge, closed; a click drops one open, and
//        each level inside steps in once more; a second click closes it
//   DL-2 ticking a folder and something inside it takes that thing once
//   DL-3 a file from another folder dropped on a file goes into that file's folder; from the same folder, in front of it
//   DL-4 a folder shows as many pictures as it has files, three at most, its own first
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("convex/react", () => ({ useQuery: () => null, useMutation: () => async () => null, useAction: () => async () => null }));
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
import { drag, Gallery, type Tools } from "../src/modules/delivery/Gallery";
import { peeksOf, topPicks, type GFile, type GFolder, type GPage } from "../src/modules/delivery/model";

const file = (id: string, thumb = true): GFile => ({ _id: id, name: `${id}.jpg`, size: 1000, media: "photo", thumb: thumb ? `https://x.example/${id}` : null });
const folder = (id: string, parentId: string | null, assets: GFile[], coverId: string | null = null): GFolder => ({ _id: id, parentId, kind: "folder", title: id, coverId, assets });
const all = [folder("Stills", null, [file("s1"), file("s2")]), folder("Selects", "Stills", [file("e1")]), folder("Print", "Selects", [file("p1")]), folder("Empty", null, [])];
const page: GPage = { title: "Launch", description: null, cover: null, coverFile: null, logo: null, layout: "fit", display: "grid", size: "m", by: null };

let root: Root, box: HTMLDivElement;
beforeEach(() => { box = document.body.appendChild(document.createElement("div")); root = createRoot(box); });
afterEach(() => { act(() => root.unmount()); box.remove(); drag.now = null; });
const draw = (tools?: Tools, on: Partial<GPage> = {}) => act(() => root.render(<Gallery page={{ ...page, ...on }} folders={all} at={null} go={() => {}} downloads tools={tools} open={null} onOpen={() => {}} />));
const press = (sel: string) => act(() => box.querySelector<HTMLElement>(sel)!.click());
const seen = () => [...box.querySelectorAll<HTMLElement>(".as-list > *")].map((r) => `${r.style.getPropertyValue("--d")} ${r.querySelector("b")?.textContent ?? r.textContent}`);
const row = (t: string) => `.dv-row .hit[aria-label^="${t},"]`;
const makeTools = (many: (ids: string[]) => void, more: object = {}) => ({ cover: null, logo: null, add: null, empty: null, setTitle() {}, setDescription() {}, folderMenu: () => null, fileMenu: () => null, many: (ids: string[]) => { many(ids); return null; }, dropOn() {}, dropBefore() {}, dropFiles() {}, ...more }) as Tools;

test("DL-1 the list drops folders open where they are, one step further in each time", () => {
  draw();
  expect(box.querySelectorAll(".dv-folder")).toHaveLength(2);
  press('[aria-label="Folders as a list"]');
  expect(box.querySelectorAll(".dv-folder")).toHaveLength(0);
  expect(seen()).toEqual(["0 Stills", "0 Empty"]);
  press(row("Stills")); press(row("Selects")); press(row("Print")); press(row("Empty"));
  expect(seen()).toEqual(["0 Stills", "1 Selects", "2 Print", "3 p1.jpg", "2 e1.jpg", "1 s1.jpg", "1 s2.jpg", "0 Empty", "1 Empty"]);
  expect(box.querySelector(row("Stills"))!.getAttribute("aria-expanded")).toBe("true");
  press(row("Stills"));
  expect(seen()).toEqual(["0 Stills", "0 Empty", "1 Empty"]);
  press('[aria-label="Folders as icons"]');
  expect(box.querySelectorAll(".dv-folder")).toHaveLength(2);
});
test("DL-1b the owner has the same two buttons, and a page set to List opens as one", () => {
  draw(makeTools(() => {}), { display: "list" });
  expect(seen()).toEqual(["0 Stills", "0 Empty"]);
  press('[aria-label="Folders as icons"]');
  expect(box.querySelectorAll(".dv-folder")).toHaveLength(2);
  draw(makeTools(() => {}), { display: "grid" }); draw(makeTools(() => {}), { display: "list" }); // changed in the panel: the page follows
  expect(seen()).toEqual(["0 Stills", "0 Empty"]);
});
test("DL-2 what's inside a ticked folder isn't taken twice", () => {
  let got: string[] = [];
  draw(makeTools((ids) => { got = ids; }), { display: "list" });
  press(row("Stills")); press(row("Selects"));
  for (const t of ["the folder Stills", "the folder Selects", "e1.jpg", "s1.jpg", "the folder Empty"]) press(`.tick[aria-label="Select ${t}"]`);
  expect(got).toEqual(["Stills", "Empty"]);
  expect(topPicks(all, ["e1", "s1", "Print"])).toEqual(["e1", "s1", "Print"]);
});
test("DL-3 a file dropped on another folder's file goes into that folder", () => {
  const went: unknown[] = [];
  draw(makeTools(() => {}, { dropOn: (f: string, d: unknown) => went.push(["into", f, d]), dropBefore: (x: string, d: unknown) => went.push(["before", x, d]) }), { display: "list" });
  press(row("Stills")); press(row("Selects"));
  const drop = (from: string, on: string) => { drag.now = { files: [from] }; const at = [...box.querySelectorAll<HTMLElement>(".dv-file")].find((x) => x.textContent!.includes(on))!; const e = new Event("drop", { bubbles: true, cancelable: true }); Object.assign(e, { dataTransfer: { types: [], files: [] } }); act(() => { at.dispatchEvent(e); }); };
  drop("e1", "s1.jpg"); drop("s2", "s1.jpg");
  expect(went).toEqual([["into", "Stills", { files: ["e1"] }], ["before", "s1", { files: ["s2"] }]]);
});
test("DL-4 a folder's pictures: as many as its files, three at most, its own first", () => {
  expect(peeksOf(all, all[0]).map((x) => x._id)).toEqual(["s1", "s2", "e1"]);
  expect(peeksOf(all, all[3])).toEqual([]);
  expect(peeksOf([], folder("a", null, [file("x")])).length).toBe(0); // not on this page
  const mixed = [folder("m", null, [file("n1", false), file("t1"), file("t2")], "t2")];
  expect(peeksOf(mixed, mixed[0]).map((x) => x._id)).toEqual(["t2", "t1", "n1"]);
  draw();
  expect([...box.querySelectorAll(".dv-folder")].map((f) => f.querySelectorAll(".peek").length)).toEqual([3, 0]);
});
