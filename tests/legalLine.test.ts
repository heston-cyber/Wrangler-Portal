import { describe, expect, it } from "vitest";
import { legalLine } from "../src/modules/docs/lib/legalLine";
describe("legalLine", () => {
  it("shows Wrangler's stored legal name once", () => expect(legalLine("Wrangler Productions", "Wrangler Productions, a DBA of Hill Creative LLC")).toBe("Wrangler Productions, a DBA of Hill Creative LLC"));
  it("adds the DBA when the legal name is a different company", () => expect(legalLine("Other Films", "Other Films Holdings LLC")).toBe("Other Films Holdings LLC"));
  it("builds 'a DBA of' when the name is not inside the legal name", () => expect(legalLine("Studio X", "Hill Creative LLC")).toBe("Studio X, a DBA of Hill Creative LLC"));
  it("falls back to the name with no legal name", () => expect(legalLine("Studio X", null)).toBe("Studio X"));
});
