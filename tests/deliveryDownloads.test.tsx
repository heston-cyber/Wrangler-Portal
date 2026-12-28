// @vitest-environment jsdom
// What a Delivery download arrives as (C-202; Heston, Dec 28: "when a single item just downloads as its own file. But if
// multiple items or a folder is selected, it downloads as a folder").
//   DD-1 one file ticked: the file itself, no zip
//   DD-2 several ticked: one zip holding one folder, named after the page, with ticked folders and theirs inside it
//   DD-3 a folder, from its menu or ticked on its own: that folder, once, even with a single file in it
//   DD-4 the page's Download all: the page's folder; a page of one file gives the file
//   DD-5 a name Windows or a zip can't hold is made safe; files of one name all arrive
//   DD-6 a phone: a folder of one big file still saves (the file itself); several big ones say why not
//   DD-7 every file that arrived is noted for the owner, one that couldn't be had is named and left out
import { strFromU8, unzipSync } from "fflate";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const server = vi.hoisted(() => ({ asked: [] as string[], noted: [] as string[], gone: new Set<string>() }));
vi.mock("convex/react", () => ({
  useQuery: () => null,
  useMutation: () => async (a: { assetId: string }) => { server.noted.push(a.assetId); },
  useAction: () => async (a: { assetId: string; use: string; attach?: boolean }) => {
    if (server.gone.has(a.assetId)) throw new Error("gone");
    if (a.use === "download") server.asked.push(a.assetId);
    return { url: `https://x.example/${a.assetId}`, name: `${a.assetId}.jpg`, download: true, attachment: !!a.attach && PHONE.on };
  },
}));
const PHONE = { on: false };
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
import { Gallery } from "../src/modules/delivery/Gallery";
import { AccessCtx, useDownloads, type Downloads } from "../src/modules/delivery/files";
import { filesUnder, takeOf, type GFile, type GFolder, type GPage } from "../src/modules/delivery/model";

const file = (id: string, size = 1000): GFile => ({ _id: id, name: `${id}.jpg`, size, media: "photo", thumb: `https://x.example/${id}` });
const folder = (id: string, parentId: string | null, assets: GFile[], title = id): GFolder => ({ _id: id, parentId, kind: "folder", title, coverId: null, assets });
const all = [folder("Stills", null, [file("s1"), file("s2")]), folder("Selects", "Stills", [file("e1")]), folder("Solo", null, [file("o1")])];
const page: GPage = { title: "Launch", description: null, cover: null, coverFile: null, logo: null, layout: "fit", display: "grid", size: "m", by: null };

let root: Root, box: HTMLDivElement, saved: Array<{ name: string; blob: Blob }>;
beforeEach(() => {
  box = document.body.appendChild(document.createElement("div")); root = createRoot(box);
  saved = []; server.asked = []; server.noted = []; server.gone.clear(); PHONE.on = false;
  let last: Blob;
  vi.stubGlobal("fetch", async (u: string) => new Response(`bytes of ${u.split("/").pop()}`));
  URL.createObjectURL = (b) => { last = b as Blob; return "blob:x"; }; URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { saved.push({ name: this.download, blob: last }); });
});
afterEach(() => { act(() => root.unmount()); box.remove(); vi.restoreAllMocks(); });

const draw = (at: string | null = null, folders = all) => act(() => root.render(<Gallery page={page} folders={folders} at={at} go={() => {}} downloads open={null} onOpen={() => {}} />));
const press = (label: string) => act(async () => { const all = [...document.querySelectorAll<HTMLElement>("button")], b = all.find((x) => (x.getAttribute("aria-label") ?? x.textContent!.trim()) === label); if (!b) throw new Error(`No "${label}" among ${all.map((x) => x.getAttribute("aria-label") ?? x.textContent).join(", ")}`); b.click(); });
const settled = async (n = 1) => { await act(() => vi.waitFor(() => { if (saved.length < n) throw new Error("not yet"); })); };
const bytes = (b: Blob) => new Promise<Uint8Array>((ok) => { const r = new FileReader(); r.onload = () => ok(new Uint8Array(r.result as ArrayBuffer)); r.readAsArrayBuffer(b); });
const inside = async (b: Blob) => Object.fromEntries(Object.entries(unzipSync(await bytes(b))).map(([k, v]) => [k, strFromU8(v)]));
/** The hook on its own, for what a page can't easily show. */
async function hook() {
  let d!: Downloads; const said: string[] = [];
  const Host = () => { d = useDownloads((m) => said.push(m)); return d.node; };
  await act(async () => root.render(<AccessCtx.Provider value={{}}><Host /></AccessCtx.Provider>));
  return { said, many: (...a: Parameters<Downloads["many"]>) => act(() => d.many(...a)) };
}

test("DD-1 one file ticked downloads as itself", async () => {
  draw("Stills");
  await press("Select s1.jpg"); await press("Download"); await settled();
  expect(saved.map((s) => s.name)).toEqual(["s1.jpg"]);
  expect(new TextDecoder().decode(await bytes(saved[0].blob))).toBe("bytes of s1");
});

test("DD-2 several ticked arrive in one folder named after where they were picked", async () => {
  draw("Stills");
  await press("Select s1.jpg"); await press("Select s2.jpg"); await press("Select the folder Selects"); await press("Download"); await settled();
  expect(saved.map((s) => s.name)).toEqual(["Stills.zip"]);
  expect(await inside(saved[0].blob)).toEqual({ "Stills/s1.jpg": "bytes of s1", "Stills/s2.jpg": "bytes of s2", "Stills/Selects/e1.jpg": "bytes of e1" });
});

test("DD-2 two folders ticked at the top keep their own folders inside the page's", async () => {
  draw();
  await press("Select the folder Stills"); await press("Select the folder Solo"); await press("Download"); await settled();
  expect(saved[0].name).toBe("Launch.zip");
  expect(Object.keys(await inside(saved[0].blob)).sort()).toEqual(["Launch/Solo/o1.jpg", "Launch/Stills/Selects/e1.jpg", "Launch/Stills/s1.jpg", "Launch/Stills/s2.jpg"]);
});

test("DD-3 a folder arrives as that folder, once, even with one file in it: ticked, and from its own button", async () => {
  draw();
  await press("Select the folder Solo"); await press("Download"); await settled();
  draw("Solo");
  await press("Download folder"); await settled(2);
  for (const s of saved) { expect(s.name).toBe("Solo.zip"); expect(await inside(s.blob)).toEqual({ "Solo/o1.jpg": "bytes of o1" }); }
  expect(takeOf(all, ["Stills", "e1"], null, "Launch")).toMatchObject({ name: "Stills", folder: true, set: [{ dir: [] }, { dir: [] }, { dir: ["Selects"] }] });
});

test("DD-4 Download all is the page's folder; a page of one file gives the file", async () => {
  const h = await hook();
  await h.many(filesUnder(all, null, null), "Launch");
  expect(Object.keys(await inside(saved[0].blob)).every((k) => k.startsWith("Launch/"))).toBe(true);
  expect(h.said[0]).toBe("Downloaded the folder “Launch” with 4 files. Open the zip to see it");
  await h.many(filesUnder([all[2]], null, null), "Launch");
  expect(saved[1].name).toBe("o1.jpg");
});

test("DD-5 names are made safe, and files of one name all arrive", async () => {
  const h = await hook();
  const twin = (id: string) => ({ file: { ...file(id), name: "a.jpg" }, dir: ["..", "Day 1/2"] });
  await h.many([twin("t1"), twin("t1"), twin("t1")], "Acme Inc.");
  expect(saved[0].name).toBe("Acme Inc..zip");
  expect(Object.keys(await inside(saved[0].blob))).toEqual(["Acme Inc/folder/Day 1-2/t1.jpg", "Acme Inc/folder/Day 1-2/t1 (2).jpg", "Acme Inc/folder/Day 1-2/t1 (3).jpg"]);
});

test("DD-6 on a phone a folder of one big file still saves; several big ones say why not", async () => {
  PHONE.on = true;
  vi.stubGlobal("navigator", { userAgent: "iPhone", maxTouchPoints: 5 });
  const tab = { closed: false, opener: null, document: { write() {} }, location: { replace: vi.fn() }, close() {} };
  vi.stubGlobal("open", () => tab); window.open = (() => tab) as never;
  const h = await hook();
  await h.many([{ file: file("big", 1e9) }], "Film", true);
  expect(tab.location.replace).toHaveBeenCalledWith("https://x.example/big");
  await h.many([{ file: file("b1", 1e9) }, { file: file("b2", 1e9) }], "Films", true);
  expect(h.said.at(-1)).toMatch(/more than a phone can save/);
  expect(saved).toEqual([]);
  vi.unstubAllGlobals();
});

test("DD-7 what arrived is noted for the owner; what couldn't be had is named", async () => {
  server.gone.add("s2");
  const h = await hook();
  await h.many(filesUnder(all, "Stills", null), "Stills", true);
  expect(Object.keys(await inside(saved[0].blob))).toEqual(["Stills/s1.jpg", "Stills/Selects/e1.jpg"]);
  expect(server.noted).toEqual(["s1", "e1"]);
  expect(h.said[0]).toBe("Downloaded the folder “Stills” with 2 files. Open the zip to see it. 1 file couldn't be reached: s2.jpg");
});
