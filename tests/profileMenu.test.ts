// Dec 19 (M8, Mac parity for C-004/C-005): the owner's profile circle opens Account, Business, Preferences and More
// settings (as the iPhone's profile menu), and the menu's square shows the business's own logo from Settings.
//   PM1 the owner's account menu rows and where they go; Business only for someone who can change settings
//   PM2 the square shows the uploaded logo, else the initials; clients and vendors keep their own menu
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const src = readFileSync("src/shell/Shell.tsx", "utf8");

describe("M8 profile menu and logo", () => {
  it("PM1 rows", () => {
    const m = src.slice(src.indexOf('<Menu side="top" label="Account"'), src.indexOf("</Menu>", src.indexOf('<Menu side="top" label="Account"')));
    const rows = [...m.matchAll(/(?:navigate|jump)\("(\/settings[^"]*)"\)\}>([^<]+)</g)].map((x) => [x[2], x[1]]);
    expect(rows.slice(0, 4)).toEqual([["Account", "/settings/account"], ["Business", "/settings/business"], ["Preferences", "/settings/appearance"], ["More settings", "/settings"]]);
    expect(m).toContain("(!acctPerms.team || acctPerms.perms.settings) && <MenuItem icon={<Icon name=\"briefcase\"");
    expect(m).toContain(': <MenuItem icon={<Icon name="settings" size={20} />} onSelect={() => jump("/settings")}>Settings</MenuItem>}');
    expect(m.indexOf("Sign out")).toBeGreaterThan(m.indexOf("More settings"));
  });
  it("PM2 logo", () => {
    expect(src).toContain('{logo && logo !== wpLogo ? <img src={logo} alt="" /> : bizName.split(');
    expect(src).toContain("logo={brand?.logoUrl ?? wpLogo}");
  });
});
