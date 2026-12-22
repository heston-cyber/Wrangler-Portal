// WP Notes (M1): the Notes page's list and links, and that the editor and the server agree on what a note may hold.
import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { changedAt, inView, linkFrom, mayLink, sections, uniqueNames, type NoteRow } from "../src/lib/noteList";
import { cleanBody, safeHref } from "../convex/lib/noteBody";
import { pathNeeds } from "../src/lib/teamAccess";

const n = (id: string, updatedAt: number, more: Partial<NoteRow> = {}): NoteRow => ({ _id: id, title: id, snippet: "", private: true, pinned: false, folder: null, tags: [], mine: true, by: "Heston", updatedAt, files: 0, client: null, project: null, ...more });

describe("the list", () => {
  const all = [n("old", 1), n("pin", 2, { pinned: true, folder: "Scouts" }), n("new", 9, { private: false, tags: ["Coffee"] })];
  test("NL1 pinned first, then last changed first", () => {
    expect(sections(all, { by: "all" }, false).map((g) => [g.label, g.notes.map((x) => x._id)])).toEqual([["Pinned", ["pin"]], ["Notes", ["new", "old"]]]);
    expect(sections([all[0]!], { by: "all" }, false)[0]!.label).toBeNull();
    expect(sections([], { by: "all" }, false)).toEqual([]);
  });
  test("NL2 a search keeps the order it came in", () => {
    expect(sections(all, { by: "all" }, true)[0]!.notes.map((x) => x._id)).toEqual(["old", "pin", "new"]);
  });
  test("NL3 one side, one folder, one tag, whatever the capitals", () => {
    expect(all.filter((x) => inView(x, { by: "team" })).map((x) => x._id)).toEqual(["new"]);
    expect(all.filter((x) => inView(x, { by: "private" })).map((x) => x._id)).toEqual(["old", "pin"]);
    expect(all.filter((x) => inView(x, { by: "folder", name: "scouts" })).map((x) => x._id)).toEqual(["pin"]);
    expect(all.filter((x) => inView(x, { by: "tag", name: "coffee" })).map((x) => x._id)).toEqual(["new"]);
    expect(uniqueNames(["b", null, "A", "a"])).toEqual(["A", "b"]);
  });
  test("NL4 when it changed", () => {
    const now = new Date(2026, 11, 22, 15, 40).getTime();
    expect(changedAt(now, now)).toBe("3:40 PM");
    expect(changedAt(new Date(2026, 11, 21).getTime(), now)).toBe("Dec 21");
    expect(changedAt(new Date(2025, 11, 21).getTime(), now)).toBe("Dec 21, 2025");
  });
});

describe("links", () => {
  test("NL5 a typed address is made whole; anything but the web and email is refused", () => {
    expect(linkFrom("wranglerportal.com/x?y=1")).toBe("https://wranglerportal.com/x?y=1");
    expect(linkFrom("http://a.com")).toBe("http://a.com");
    expect(linkFrom("maya@harbor.example")).toBe("mailto:maya@harbor.example");
    expect(linkFrom("a.com:8080/x")).toBe("https://a.com:8080/x");
    for (const bad of ["", "hello", "two words.com", "javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,x", "file:///etc/passwd", "vbscript:x", "https://you@evil.com"]) expect(linkFrom(bad), bad).toBeNull();
    // The editor asks this of whatever is pasted: nothing gets by on looking like an address further in.
    for (const bad of ['javascript:1,alert(1),"@a.b/"', "javascript:alert(1)//a.com", " javascript:x", "data:text/html,a.com", "hello"]) expect(mayLink(bad), bad).toBe(false);
    for (const ok of ["www.foo.com/x", "a.com:8080", "https://a.com", "maya@harbor.example"]) expect(mayLink(ok), ok).toBe(true);
  });
  test("NL6 every link the page makes is one the server keeps", () => {
    for (const t of ["wranglerportal.com", "maya@harbor.example", "http://a.com"]) expect(safeHref(linkFrom(t))).toBe(linkFrom(t));
  });
});

test("NL7 what the editor can write, the server keeps", () => {
  const src = readFileSync("src/modules/work/NoteEditor.tsx", "utf8");
  expect(src).toContain("code: false, codeBlock: false"); // the server drops both, so the editor mustn't offer them
  const words = (type: string, attrs?: object) => ({ type, ...(attrs ? { attrs } : {}), content: [{ type: "paragraph", content: [{ type: "text", text: "x" }] }] });
  const text = (...marks: object[]) => ({ type: "text", text: "x", marks });
  const doc = { type: "doc", content: [
    { type: "heading", attrs: { level: 3 }, content: [text({ type: "bold" })] },
    { type: "paragraph", content: [text({ type: "italic" }), text({ type: "underline" }), text({ type: "strike" }), text({ type: "link", attrs: { href: "https://a.com" } }), { type: "hardBreak" }] },
    { type: "bulletList", content: [words("listItem")] }, { type: "orderedList", attrs: { start: 1 }, content: [words("listItem")] },
    { type: "taskList", content: [words("taskItem", { checked: true, taskId: "jd7f3k2m9q4x8v1c5b6n0p2r3s4t5w6y" })] }, words("blockquote"), { type: "horizontalRule" }, { type: "noteImage", attrs: { fileId: "f1", alt: "a" } },
  ] };
  const kept = JSON.stringify(JSON.parse(cleanBody(JSON.stringify(doc), new Set(["f1"])).body));
  for (const k of ["heading", "bold", "italic", "underline", "strike", "link", "hardBreak", "bulletList", "orderedList", "taskList", "taskItem", "blockquote", "horizontalRule", "noteImage", "taskId"]) expect(kept, k).toContain(`"${k}"`);
});

test("NL8 the page follows the Notes switch, not Projects", () => {
  expect(pathNeeds("/work/notes")).toEqual(["notes"]);
  expect(pathNeeds("/work/lists")).toEqual(["projects"]);
});
