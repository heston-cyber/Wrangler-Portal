// @vitest-environment jsdom
// Dec 16 (Native App Build thread, found on a practice copy in demo mode): on the demo site a signed-in client's "Review"
// button (and an invoice's "View and pay") opened Home, because every address went straight to the signed-in pages.
//   DL1 the demo site's link addresses are recognised, and its signed-in pages' addresses aren't
//   DL2 signed in on the demo site, a link opens its own page under the demo bar; other addresses still open the app
//   DL3 signed out on the demo site it is unchanged (asked for the link again); the live site's routing is unchanged
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ auth: { isLoading: false, isAuthenticated: true }, demo: true }));
vi.mock("convex/react", async (orig) => ({
  ...(await orig<typeof import("convex/react")>()),
  useConvexAuth: () => h.auth,
  useQuery: () => null, // "no signed-in profile": a link page then shows itself rather than the client shell
  useMutation: () => async () => null,
  useAction: () => async () => null,
}));
vi.mock("../src/modules/demo/Demo", () => ({
  isDemoSite: () => h.demo,
  DemoBar: () => <div data-x="demo-bar" />,
  DemoSignedOut: () => <div data-x="demo-signed-out" />,
  DemoWelcome: ({ token }: { token: string }) => <div data-x="demo-welcome">{token}</div>,
}));
vi.mock("../src/modules/review/SharePage", () => ({
  default: (p: { token: string; videoId: string | null; versionNumber: number | null }) => <div data-x="share">{`${p.token}|${p.videoId}|${p.versionNumber}`}</div>,
}));
vi.mock("@convex-dev/auth/react", async (orig) => ({ ...(await orig<typeof import("@convex-dev/auth/react")>()), useAuthActions: () => ({ signIn: async () => ({}), signOut: async () => {} }) }));

import App, { DEMO_LINK } from "../src/App";

describe("DL1 which addresses are links", () => {
  const tok = "AbCdEfGhIjKlMnOpQrSt";
  it("recognises the link pages a demo person can reach", () => {
    for (const p of ["/s/abc123", "/s/abc123/v/k57xyz", `/i/${tok}`, `/sub/${tok}`, `/q/${tok}`, `/p/${tok}`, `/b/${tok}`, `/dl/${tok}`, `/cd/${tok}`, `/kit/${tok}`, `/cv/${tok}`, `/pk/${tok}`, "/s/abc123/"]) expect(DEMO_LINK.test(p), p).toBe(true);
  });
  it("leaves the signed-in pages, the demo welcome and signing links alone", () => {
    for (const p of ["/", "/review", "/inbox", "/projects/k57", "/payments/invoices", "/s", "/s/", `/d/${tok}`, `/x/${tok}`, `/i/short`, "/settings", "/sign"]) expect(DEMO_LINK.test(p), p).toBe(false);
  });
});

describe("DL2 and DL3 what the demo site shows", () => {
  let root: Root, el: HTMLElement;
  const open = async (path: string) => {
    history.replaceState(null, "", path);
    window.dispatchEvent(new Event("wr:navigate"));
    await act(async () => { root.render(<App />); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    return [...el.querySelectorAll("[data-x]")].map((n) => `${n.getAttribute("data-x")}${n.textContent ? `:${n.textContent}` : ""}`);
  };
  beforeEach(() => { el = document.createElement("div"); document.body.appendChild(el); root = createRoot(el); h.auth = { isLoading: false, isAuthenticated: true }; h.demo = true; });
  afterEach(async () => { await act(async () => { root.unmount(); }); el.remove(); });

  it("a signed-in demo client's Review link opens the video under the demo bar", async () => {
    expect(await open("/s/tok1/v/vid9?version=2")).toEqual(["demo-bar", "share:tok1|vid9|2"]);
    expect(await open("/s/tok1")).toEqual(["demo-bar", "share:tok1|null|null"]);
  });
  it("other demo addresses still open the signed-in app under the bar", async () => {
    const seen = await open("/review");
    expect(seen[0]).toBe("demo-bar");
    expect(seen).not.toContain("share:tok1|null|null");
  });
  it("signed out on the demo site, a link still asks for the demo link again", async () => {
    h.auth = { isLoading: false, isAuthenticated: false };
    expect(await open("/s/tok1/v/vid9")).toEqual(["demo-signed-out"]);
  });
  it("the demo welcome page is unchanged", async () => {
    h.auth = { isLoading: false, isAuthenticated: false };
    expect(await open("/d/AbCdEfGhIjKlMnOpQrSt")).toEqual(["demo-welcome:AbCdEfGhIjKlMnOpQrSt"]);
  });
  it("on the live site a share link signed out shows the share page, with no demo bar", async () => {
    h.demo = false;
    h.auth = { isLoading: false, isAuthenticated: false };
    expect(await open("/s/tok1/v/vid9?version=3")).toEqual(["share:tok1|vid9|3"]);
  });
});
