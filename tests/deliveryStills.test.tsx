// @vitest-environment jsdom
// Videos with no small picture in Delivery (Heston, Dec 29: "Some thumbnails not loading").
//   DS-1 a card shows the video's own frame once it's on screen, and the small picture when there is one; a folder's
//        little pictures never fetch the file; a video the browser can't open shows the plain card
//   DS-2 the owner's page makes the missing ones one at a time, each once, and goes on after that page is left
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { asked, waits, client } = vi.hoisted(() => {
  const asked: string[] = [], waits: Array<() => void> = [];
  return { asked, waits, client: { action: (_: unknown, a: { assetId: string }) => { asked.push(a.assetId); return new Promise((_ok, no) => waits.push(() => no(new Error("no video here")))); } } };
});
vi.mock("convex/react", () => ({ useQuery: () => null, useConvex: () => client, useMutation: () => async () => null, useAction: () => async (a: { assetId: string; use: string }) => ({ url: `https://x.example/${a.assetId}.mp4`, name: a.assetId, download: true, use: a.use }) }));
let show: Array<() => void> = [];
vi.stubGlobal("IntersectionObserver", class { constructor(go: (e: Array<{ isIntersecting: boolean }>) => void) { show.push(() => go([{ isIntersecting: true }])); } observe() {} disconnect() {} });
import { Pic } from "../src/modules/delivery/files";
import { useStills } from "../src/modules/delivery/upload";

let root: Root, box: HTMLDivElement;
beforeEach(() => { show = []; box = document.body.appendChild(document.createElement("div")); root = createRoot(box); });
afterEach(() => { act(() => root.unmount()); box.remove(); });
const onScreen = () => act(async () => { show.splice(0).forEach((f) => f()); });
const clip = (id: string, thumb: string | null = null) => ({ _id: id, name: `${id}.mp4`, media: "video" as const, thumb });

test("DS-1 a video with no picture shows its own frame, once it's on screen", async () => {
  act(() => root.render(<Pic file={clip("a")} big />));
  expect(box.querySelector("video")).toBeNull();
  await onScreen();
  const v = box.querySelector("video")!;
  expect(v.getAttribute("src")).toBe("https://x.example/a.mp4#t=1");
  expect(v.getAttribute("preload")).toBe("metadata");
  act(() => { v.dispatchEvent(new Event("error")); });
  expect(box.querySelector("video")).toBeNull();
  expect(box.querySelector(".none")).not.toBeNull();

  act(() => root.render(<Pic key="b" file={clip("b", "https://x.example/b.jpg")} big />));
  await onScreen();
  expect(box.querySelector("img")!.getAttribute("src")).toBe("https://x.example/b.jpg");
  expect(box.querySelector("video")).toBeNull();

  act(() => root.render(<Pic key="c" file={clip("c")} small />));
  await onScreen();
  expect(box.querySelector("video, img")).toBeNull();
});

test("DS-2 the missing pictures are made one at a time, and the rest go on after the page is left", async () => {
  const Page = ({ want }: { want: string[] }) => { useStills("d", want.map((x) => clip(x))); return null; };
  const step = () => act(async () => { waits.shift()?.(); await new Promise((r) => setTimeout(r)); });
  await act(async () => root.render(<Page want={["1", "2", "3"]} />));
  expect(asked).toEqual(["1"]);
  await act(async () => root.render(<Page want={["1", "2", "3", "4"]} />));
  await step();
  expect(asked).toEqual(["1", "2"]);
  await act(async () => root.render(<p />));
  await step(); await step(); await step();
  expect(asked).toEqual(["1", "2", "3", "4"]);
});
