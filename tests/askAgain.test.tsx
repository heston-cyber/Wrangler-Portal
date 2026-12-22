// @vitest-environment jsdom
// Dec 22: on the preview, Projects' one question ran out of its second and the whole page became "Something broke on this page".
//   A1 a question the server didn't answer is asked again, and the page comes back by itself
//   A2 one that never works still ends on the error page, after three more tries, not a loop
//   A3 a refusal (the server's own words) and an error of the page's own go straight through
//   A4 the live wording (no reason given) counts as unanswered too
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";
import { AskAgain, ErrorBoundary, NotAllowedBoundary, forgetAsked, unanswered } from "../src/ErrorBoundary";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const SLOW = "[CONVEX Q(homes:projectsBoard)] [Request ID: 807508e19a493b24] Server Error\nFunction execution timed out (maximum duration: 1s)";
let host: HTMLDivElement; let root: ReturnType<typeof createRoot>; let fail: Error[]; let asks: number;
beforeEach(() => {
  vi.useFakeTimers(); forgetAsked(); fail = []; asks = 0;
  vi.spyOn(console, "error").mockImplementation(() => {}); vi.spyOn(console, "warn").mockImplementation(() => {});
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host, { onCaughtError: () => {}, onUncaughtError: () => {} });
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); });
/** Fails with the first error in `fail` until the boundary around it asks again (a new mount takes the next). */
function Page(): ReactNode { const e = fail[0]; if (e) throw e; return <p>Projects</p>; }
const show = (inner: ReactNode) => act(() => root.render(<ErrorBoundary><AskAgain waiting={<i>Loading…</i>}>{inner}</AskAgain></ErrorBoundary>));
const second = () => act(() => { asks++; vi.advanceTimersByTime(1_000); });

describe("a page whose question wasn't answered", () => {
  it("A1 asks again and comes back by itself", () => {
    fail = [new Error(SLOW)];
    show(<Page />);
    expect(host.textContent).toBe("Loading…");
    fail = []; second();
    expect(host.textContent).toBe("Projects");
  });
  it("A2 stops after three more tries", () => {
    fail = [new Error(SLOW)];
    show(<Page />);
    while (host.textContent === "Loading…" && asks < 10) second();
    expect(asks).toBe(3);
    expect(host.textContent).toContain("Something broke on this page.");
  });
  it("A3 a refusal and the page's own error go straight through", () => {
    fail = [new ConvexError("Not allowed.")];
    show(<NotAllowedBoundary fallback={<p>No access</p>}><Page /></NotAllowedBoundary>);
    expect(host.textContent).toBe("No access");
    expect(unanswered(new Error("[CONVEX Q(x:y)] [Request ID: 1] Server Error\nUncaught ConvexError: Not allowed."))).toBe(false);
    expect(unanswered(new TypeError("x is undefined"))).toBe(false);
    expect(unanswered(new Error("[CONVEX M(x:y)] [Request ID: 1] Server Error"))).toBe(false); // a save is never repeated
  });
  it("A3 the page's own error shows the error page at once", () => {
    fail = [new TypeError("x is undefined")];
    show(<Page />);
    expect(host.textContent).toContain("Something broke on this page.");
  });
  it("A4 the live site's wording counts", () => {
    expect(unanswered(new Error("[CONVEX Q(homes:projectsBoard)] [Request ID: 8] Server Error"))).toBe(true);
    expect(unanswered(Object.assign(new Error("[CONVEX Q(a:b)] [Request ID: 8] Server Error"), { data: "Not allowed." }))).toBe(false);
  });
});
