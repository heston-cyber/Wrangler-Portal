// @vitest-environment jsdom
// Delivery's right-hand panel (Dec 22): a change always lands on the link that's showing.
//   DPN-1 turning a link off keeps the panel on it (it used to move to another one), so turning it on again is the same link
//   DPN-2 Edit in the Links tab opens that link's own settings
//   DPN-3 a link to a removed folder can only be deleted
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const row = (id: string, more: object) => ({ _id: id, itemId: null, token: `token-${id}`, name: id, on: true, downloads: true, comments: false, details: true, versions: false, expiresAt: null, password: false, watermark: null, opens: 0, openedAt: null, createdAt: 1, ...more });
let links: Array<ReturnType<typeof row>>;
const calls: Array<Record<string, unknown>> = [];
let paint = () => {};
vi.mock("convex/react", () => ({
  useQuery: () => links,
  useMutation: () => async (a: { linkId?: string }) => { calls.push(a); links = links.map((l) => (l._id === a.linkId ? { ...l, ...a } : l)); paint(); },
}));
import { Panel } from "../src/modules/delivery/Panel";

let root: Root, box: HTMLDivElement;
const went: Array<string | null> = [];
const d = { _id: "d", state: "published", waiting: 0, page: { layout: "fit", display: "grid", size: "m" } };
const draw = () => act(() => root.render(<Panel g={{} as never} d={d as never} here={null} items={[{ _id: "f1", parentId: null, title: "Stills" }] as never} go={(f) => went.push(f)} show={() => {}} onClose={() => {}} onDialog={() => {}} />));
const by = (label: string) => box.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
const press = async (el: HTMLElement) => { await act(async () => { el.click(); }); draw(); };
const words = (w: string, within: ParentNode = box) => [...within.querySelectorAll<HTMLElement>("button, [role=radio], [role=tab], label")].find((b) => b.textContent === w || (w !== "Links" && b.textContent!.includes(w)))!;
const card = (name: string) => [...box.querySelectorAll<HTMLElement>(".dv-links li")].find((x) => x.textContent!.startsWith(name))!;
beforeEach(() => { calls.length = 0; went.length = 0; box = document.body.appendChild(document.createElement("div")); root = createRoot(box); });
afterEach(() => { act(() => root.unmount()); box.remove(); });

test("DPN-1 a link turned off stays the one showing", async () => {
  links = [row("Old", { on: false }), row("Now", {})];
  draw();
  await press(by("Link visibility"));
  await press(by("Download files"));
  await press(by("Link visibility"));
  expect(calls).toEqual([{ linkId: "Now", on: false }, { linkId: "Now", downloads: false }, { linkId: "Now", on: true }]);
  expect(links.find((l) => l._id === "Old")!.on).toBe(false);
});

test("DPN-2 Edit opens that link", async () => {
  links = [row("Old", { on: false }), row("Now", {}), row("Maya", { itemId: "f1" })];
  draw();
  await press(words("Links"));
  await press(words("Edit", card("Old")));
  expect(went).toEqual([]);
  await press(by("Comment"));
  expect(calls).toEqual([{ linkId: "Old", comments: true }]);
  await press(words("Links"));
  await press(words("Edit", card("Maya")));
  expect(went).toEqual(["f1"]);
});

test("DPN-3 a removed folder's link", async () => {
  links = [row("Whole", {}), row("Gone", { itemId: "f9", on: false })];
  draw();
  await press(words("Links"));
  const c = card("Gone");
  expect(c.textContent).toContain("Its folder was removed");
  expect((words("Edit", c) as HTMLButtonElement).disabled).toBe(true);
  expect((words("Copy", c) as HTMLButtonElement).disabled).toBe(true);
  expect((words("Delete", c) as HTMLButtonElement).disabled).toBe(false);
  expect(c.querySelector<HTMLButtonElement>('[aria-label="Gone: link on"]')!.disabled).toBe(true);
});
