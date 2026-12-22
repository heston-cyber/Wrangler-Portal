import { describe, expect, it } from "vitest";
import { brandVars } from "../src/lib/brand";

const brand = (accent: string | null) => ({ name: "Juniper & Ash", accent, background: null, logoUrl: null });

describe("a business's own colour", () => {
  it("reaches the bubbles of your own messages", () => {
    expect(brandVars(brand("#6FA3D8"))["--bubble-mine"]).toBe("rgba(111, 163, 216, 0.12)");
  });
  it("leaves the theme alone for Wrangler's red, and when no colour is saved", () => {
    for (const accent of [null, "#e10600", "#FF0000"]) expect(brandVars(brand(accent))).toEqual({});
  });
});
