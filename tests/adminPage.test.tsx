// @vitest-environment jsdom
// Dec 22 (found on the preview): someone who isn't the platform admin and opened /admin?tab=mac got "Something broke on this
// page", because the tab asked for its list before the page knew who was looking, and the server's refusal took it down.
//   AP1 while that isn't known, and for anyone who isn't the admin, no tab asks for anything
//   AP2 anyone else sees "Not available."; the admin sees the tab
//   AP3 every tab opens from every other (Heston, Dec 22: after Site watch the others changed the address, not the page)
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ admin: undefined as { admin: boolean } | undefined, asked: [] as string[] }));
vi.mock("convex/react", async (orig) => ({
  ...(await orig<typeof import("convex/react")>()),
  useQuery: (f: never, args: unknown) => {
    const name = getFunctionName(f);
    if (name === "platform:me") return h.admin;
    if (args === "skip") return undefined;
    h.asked.push(name);
    if (!h.admin?.admin) throw new Error(`Not allowed: ${name}`); // as the server answers
    return name === "macDownload:people" ? { mode: "closed", rows: [] } : undefined;
  },
  useMutation: () => async () => null,
  useAction: () => async () => null,
}));
vi.mock("@convex-dev/auth/react", async (orig) => ({ ...(await orig<typeof import("@convex-dev/auth/react")>()), useAuthActions: () => ({ signIn: async () => ({}), signOut: async () => {} }) }));

import PlatformAdmin from "../src/modules/platform/Admin";

describe("AP the platform admin's page", () => {
  let root: Root, el: HTMLElement;
  beforeEach(() => { h.admin = undefined; h.asked = []; el = document.body.appendChild(document.createElement("div")); root = createRoot(el); });
  afterEach(() => { act(() => root.unmount()); el.remove(); history.replaceState(null, "", "/"); });
  const show = () => act(() => root.render(<PlatformAdmin me={{ name: null, email: "someone@example.com" }} />));

  for (const tab of ["businesses", "demos", "mac", "sitewatch", "deleted", "security"]) it(`${tab}: nothing is asked for anyone but the admin`, () => {
    history.replaceState(null, "", tab === "sitewatch" ? "/settings/sitewatch" : `/admin?tab=${tab}`);
    show();
    expect(h.asked).toEqual([]);
    h.admin = { admin: false }; show();
    expect(h.asked).toEqual([]);
    expect(el.textContent).toContain("Not available.");
  });
  it("the admin sees Mac download, closed", () => {
    history.replaceState(null, "", "/admin?tab=mac");
    show(); h.admin = { admin: true }; show();
    expect(h.asked).toContain("macDownload:people");
    expect(el.textContent).toContain("Who can download");
  });
  it("every tab opens from every other, Site watch included, and Back returns", async () => {
    history.replaceState(null, "", "/admin");
    h.admin = { admin: true }; show();
    const tabs = ["Businesses", "Demos", "Mac download", "Site watch", "Deleted businesses", "Security"];
    const open = (name: string) => act(() => [...el.querySelectorAll<HTMLElement>('[role="tab"]')].find((b) => b.textContent === name)!.click());
    const title = () => el.querySelector("h1")!.textContent;
    for (const from of tabs) for (const to of tabs) { open(from); expect(title()).toBe(from); open(to); expect(title()).toBe(to); }
    open("Mac download"); open("Site watch");
    await act(async () => { history.back(); await new Promise((r) => window.addEventListener("popstate", r, { once: true })); });
    expect(title()).toBe("Mac download");
  });
});
