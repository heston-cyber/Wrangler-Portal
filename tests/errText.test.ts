// Dec 9 (Heston, live): Settings › Payments showed "[CONVEX A(taxId:fromStripe)] [Request ID: …] Server Error" instead
// of what the server said. On live, Convex puts a ConvexError's words in the error's `data` and hides the message; the
// preview and the tests carry them in the message too. Every page reads a failed call through src/lib/errText.ts.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import { errSaid, errText } from "../src/lib/errText";
import { isNotAllowed } from "../src/lib/teamAccess";
import { errLine } from "../src/ui/hold";

/** A failed call as the live site's browser gets it: the message hidden, the words in `data`. */
const live = (data: unknown, fn = "taxId:fromStripe") => Object.assign(new ConvexError(`[CONVEX A(${fn})] [Request ID: 4af01192e45dc44f] Server Error\n  Called by client`), { data });
/** The same on the preview: the words are in the message as well. */
const preview = (said: string) => Object.assign(new ConvexError(`[CONVEX A(taxId:set)] [Request ID: abc] Server Error\nUncaught ConvexError: ${said}\n    at handler (../convex/taxId.ts:10:4)\n\n  Called by client`), { data: said });
const STRIPE = "Stripe didn't answer as expected. Nothing changed; try again in a minute.";

describe("what a failed call says on the page", () => {
  it("E1 · live: the server's own words are shown, never the [CONVEX …] line", () => {
    expect(errText(live(STRIPE))).toBe(STRIPE);
    expect(errLine(live("An EIN is nine digits, like 12-3456789."))).toBe("An EIN is nine digits, like 12-3456789.");
    expect(errText(live(STRIPE))).not.toMatch(/CONVEX|Request ID|Server Error/);
  });

  it("E2 · the preview and the tests read the same", () => {
    expect(errText(preview(STRIPE))).toBe(STRIPE);
    expect(errText(new Error(`[CONVEX M(x:y)] [Request ID: abc] Server Error\nUncaught ConvexError: Not allowed.\n    at handler`))).toBe("Not allowed.");
    expect(errText(new Error("Uncaught Error: The file is too big.\n    at x"))).toBe("The file is too big.");
  });

  it("E3 · live, and the server's words were hidden (not a ConvexError): a plain line, never the request line", () => {
    const hidden = new Error("[CONVEX A(taxId:fromStripe)] [Request ID: 4af01192e45dc44f] Server Error\n  Called by client");
    expect(errText(hidden)).toBe("Something went wrong. Try again.");
    expect(errText(hidden, "Download didn't work.")).toBe("Download didn't work.");
    expect(errText(live({ blocked: true }))).toBe("Something went wrong. Try again."); // data that isn't words
    expect(errText(undefined)).toBe("Something went wrong. Try again.");
  });

  it("E4 · an error made in the browser keeps its own words", () => {
    expect(errText(new Error("Pick a file first."))).toBe("Pick a file first.");
    expect(errText("Couldn't reach the server.")).toBe("Couldn't reach the server.");
    expect(errText(new Error("line one\nline two"))).toBe("line one");
  });

  it("E5 · live: a refused call is still known as Not allowed (the no-access page, not the error page)", () => {
    expect(errSaid(live("Not allowed."))).toBe("Not allowed.");
    expect(isNotAllowed(live("Not allowed.", "projects:page"))).toBe(true);
    expect(isNotAllowed(live(STRIPE))).toBe(false);
    expect(readFileSync("src/ErrorBoundary.tsx", "utf8")).toMatch(/Not allowed\/\.test\(errSaid\(error\)\)/);
  });

  it("E6 · no page reads a failed call's message by hand", () => {
    // The two that already read `data` first keep their own helper: Sign's pages (signing stays as built) and the
    // client's invoice page.
    const own = new Set(["src/lib/errText.ts", "src/modules/docs/pages/common.tsx", "src/modules/payments/ClientInvoice.tsx"]);
    const files: string[] = [];
    const walk = (dir: string) => { for (const f of readdirSync(dir)) { const p = join(dir, f); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(f)) files.push(p); } };
    walk("src");
    const byHand = files.filter((p) => !own.has(p) && !p.startsWith("src/lab/") && /ConvexError(: |\|)/.test(readFileSync(p, "utf8")));
    expect(byHand).toEqual([]);
    for (const p of own) if (p !== "src/lib/errText.ts") expect(readFileSync(p, "utf8")).toMatch(/\{ data\?: unknown \}\)\?\.data/);
  });
});
