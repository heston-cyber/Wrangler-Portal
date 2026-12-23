// @vitest-environment jsdom
// Dec 16 (Heston's report): a signed-out visitor on a share link (/s/<token>) saw the owner's + New button, and its
// Create menu opened. The share page's video view draws the page header (TopBar) with no app shell around it, and the
// header took "no shell" to mean the owner. Display only: every create function refuses anyone but the owner and team
// (SC2, and the access matrix in access.test.ts).
//   SC1 the header shows + New and search only inside the signed-in app, and only on the owner's side
//   SC2 every create the menu reaches refuses a signed-out visitor, a client and a share-link guest
import { act } from "react";
import { createRoot } from "react-dom/client";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("convex/react", async (orig) => ({
  ...(await orig<typeof import("convex/react")>()),
  useQuery: (f: never) => (getFunctionName(f) === "setupTrack:progress" ? null : {}), // the owner's profile: every Create item allowed; no setup steps left
  useMutation: () => async () => null,
  useAction: () => async () => null,
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: false }),
}));

import { ShellContext, TopBar } from "../src/shell/Shell";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const base = { openSidebar: () => {}, peekSidebar: () => {}, openSearch: () => {}, overlay: false, trail: [], canSearch: true, bell: true };

describe("SC1 owner buttons in the page header", () => {
  let host: HTMLDivElement; let root: ReturnType<typeof createRoot>;
  beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); host.remove(); });
  const draw = (node: React.ReactNode) => act(() => root.render(node));
  const bar = <TopBar><span className="here">About Us Header</span></TopBar>;
  const hasNew = () => [...host.querySelectorAll("button")].some((b) => /New/.test(b.textContent ?? ""));

  it("a share link's header (no app around it) has no + New, no search, no bell", () => {
    draw(bar);
    expect(host.querySelector(".topglobal")).toBeNull();
    expect(host.querySelector(".topsearch")).toBeNull();
    expect(hasNew()).toBe(false);
    expect(host.textContent).toContain("About Us Header");
  });
  it("inside the signed-in app, the owner's header keeps + New and search", () => {
    draw(<ShellContext.Provider value={{ ...base, side: "owner", inApp: true }}>{bar}</ShellContext.Provider>);
    expect(host.querySelector(".topglobal")).not.toBeNull();
    expect(host.querySelector(".topsearch")).not.toBeNull();
    expect(hasNew()).toBe(true);
  });
  it("a client's app has none", () => {
    draw(<ShellContext.Provider value={{ ...base, side: "client", inApp: true }}>{bar}</ShellContext.Provider>);
    expect(host.querySelector(".topglobal")).toBeNull();
    expect(host.querySelector(".topsearch")).toBeNull();
  });
});
