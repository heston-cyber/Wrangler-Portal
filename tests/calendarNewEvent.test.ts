// Dec 19 (the iPhone app's Figma check): Calendar's New event read as faded on phones (disabled without Google).
//   CN1 it's never disabled; without Google Calendar it says where to connect (or to reconnect)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("CN1 Calendar's New event", () => {
  it("is never disabled; without Google it says where to connect", () => {
    const cal = readFileSync("src/modules/production/Calendar.tsx", "utf8");
    const btn = cal.slice(cal.indexOf("const cantAdd = () =>"), cal.indexOf(">New event</Button>;"));
    expect(btn).not.toContain("disabled=");
    expect(btn).toContain("canAdd ? startForm({ init: {} }) : cantAdd()");
    expect(btn).toContain("Connect Google Calendar in Settings › Calendar to add events.");
    expect(btn).toContain("Reconnect Google Calendar to add events");
  });
});
