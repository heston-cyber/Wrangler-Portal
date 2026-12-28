// Dec 19 (M6, Mac parity for C-060/C-061): a cut's page on the desktop has the iPhone's ⋯ actions (Share, Upload a new
// version, Download, Rename, Approve final, Move to project, Copy link, Delete in red last) and the Share button.
//   CM1 the owner's ⋯ menu has Move to project (other projects), Copy link and Delete video last, in red, after a check
//   CM2 delete goes back to the cut's project (or Review); Share opens the review-link dialog that lists, turns off,
//       tightens and deletes this cut's links
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const src = readFileSync("src/modules/review/VideoPage.tsx", "utf8");
const menu = src.slice(src.indexOf('label="Video options"'), src.indexOf("</Menu>", src.indexOf('label="Video options"')));

describe("M6 cut page menu", () => {
  it("CM1 the owner's menu", () => {
    for (const t of ["Share…", "Upload a new version", "Download this version", "Rename video", 'label="Move to project"', ">Copy link<", ">Delete video<"]) expect(menu).toContain(t);
    expect(menu.indexOf("Delete video")).toBeGreaterThan(menu.indexOf("Keyboard shortcuts"));
    expect(menu).toContain('dele: <MenuItem icon={<Icon name="trash" size={16} />} danger onSelect={() => void deleteCut()}>Delete video</MenuItem>');
    // C-094: last in the Mac app's grouped menu and in everyone else's.
    expect(menu.match(/\{row\.dele\}\s*<\/>/g)).toHaveLength(2);
    for (const k of ["share", "up", "rename", "move", "link", "reg", "final", "name", "tc", "finder", "edl", "keys", "dele"]) expect(menu.split(`{row.${k}}`), k).toHaveLength(3);
    expect(menu).toContain("disabled={data.project?._id === p._id}");
    expect(src).toContain('const libOv = useQuery(api.library.overview, owner ? {} : "skip");');
  });
  it("CM2 delete asks first and goes back; Share manages links", () => {
    const del = src.slice(src.indexOf("const deleteCut = async"), src.indexOf("const deleteCut = async") + 700);
    expect(del.indexOf("await confirmDel(")).toBeLessThan(del.indexOf("await deleteVideo("));
    expect(del).toContain("if (!ok) return;");
    expect(del).toContain('const back = cameFrom() ?? (data.project ? `/projects/${data.project._id}` : "/review");');
    expect(src).toContain('{dialog === "share" && <ShareDialog target={{ kind: "video", videoId: data._id }}');
    const share = readFileSync("src/modules/review/Share.tsx", "utf8");
    for (const f of ["api.shares.forTarget", "api.shares.create", "api.shares.setOff", "api.shares.update", "api.shares.remove"]) expect(share).toContain(f);
  });
});
