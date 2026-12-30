// C-197 (Heston, Dec 28: "the Claude connector should be able to execute every function on the site"): every public function
// is either something the connector runs (ACTIONS) or on the list of what it doesn't, with why (lib/siteNotHere.ts). A new
// one in neither fails here, so the connector can't fall behind the site again.
import { describe, expect, test } from "vitest";
import { ACTIONS } from "../convex/lib/siteActions";
import { NOT_HERE } from "../convex/lib/siteNotHere";

const files = import.meta.glob("../convex/*.ts", { eager: true }) as Record<string, Record<string, unknown>>;
type Fn = { isPublic?: boolean; isQuery?: boolean; isMutation?: boolean; isAction?: boolean };
const PUBLIC: string[] = Object.entries(files).flatMap(([path, m]) => Object.entries(m).filter(([, f]) => { const x = f as Fn | null; return !!x && (typeof x === "function" || typeof x === "object") && x.isPublic === true && !!(x.isQuery || x.isMutation || x.isAction); }).map(([n]) => `${path.split("/").pop()!.replace(/\.ts$/, "")}.${n}`));

describe("C-197 the connector covers the whole site", () => {
  test("W1 every public function is an action, or left out for a reason", () => {
    expect(PUBLIC.length).toBeGreaterThan(1000);
    expect(PUBLIC.filter((k) => !(k in ACTIONS) && !(k in NOT_HERE)).sort()).toEqual([]);
  });
  test("W2 the list of what's left out holds only real functions that aren't actions", () => {
    const real = new Set(PUBLIC);
    expect(Object.keys(NOT_HERE).filter((k) => !real.has(k) || k in ACTIONS).sort()).toEqual([]);
    expect(Object.keys(ACTIONS).filter((k) => !real.has(k)).sort()).toEqual([]);
  });
});
