// Dec 19 (M7, Mac parity for C-050): the desktop To-do lists page shows the iPhone's smart-list tiles (Today, Scheduled,
// All, Flagged, Urgent, Completed, each with its count from lists:mine) above "My Lists"; a tile shows its items from
// every list (lists:smart), each tickable where it lives (lists:completeItem) and linked to its list.
//   ST1 the six tiles in the iPhone's order and names, and the server knows each kind
//   ST2 the page wires counts, the smart view and My Lists
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SMART_TILES } from "../src/modules/work/Work";

describe("M7 smart tiles", () => {
  it("ST1 tiles", () => {
    expect(SMART_TILES.map((t) => t.label)).toEqual(["Today", "Scheduled", "All", "Flagged", "Urgent", "Completed"]);
    const server = readFileSync("convex/lists.ts", "utf8");
    expect(server).toContain(`const SMART = [${SMART_TILES.map((t) => `"${t.kind}"`).join(", ")}] as const;`);
  });
  it("ST2 wiring", () => {
    const src = readFileSync("src/modules/work/Work.tsx", "utf8");
    expect(src).toContain("const mine = useQuery(api.lists.mine);");
    expect(src).toContain('{mine ? mine.smart[t.kind] : "–"}');
    expect(src).toContain("const items = useQuery(api.lists.smart, { kind });");
    expect(src).toContain("complete({ listId: i.listId!, itemId: i.id, done: !i.done })");
    expect(src).toContain('<span className="td-cap">My Lists</span>');
    expect(src.indexOf('className="td-smart"')).toBeLessThan(src.indexOf('className="td-cap"'));
  });
});
