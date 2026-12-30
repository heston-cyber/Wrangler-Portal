// C-197: Notes, Meetings and the other pages as Markdown for the connector (convex/lib/noteMarkdown.ts).
import { describe, expect, test } from "vitest";
import { cleanBody } from "../convex/lib/noteBody";
import { noteFromMarkdown as from, noteToMarkdown as to, pagesIn, pagesOut } from "../convex/lib/noteMarkdown";

const FILE = "file123", TASK = "k17abc4567890123456789";
const kept = (j: string) => cleanBody(j, new Set([FILE])).body;
const page = (md: string) => JSON.parse(kept(from(md))).content;

describe("C-197 a page as Markdown", () => {
  test("everything a page can hold is written and read back the same", () => {
    const md = [
      "# Plan", "", "Bring the **big light** and _two_ stands, ~~not three~~, <u>today</u>.", "Second line, same paragraph", "",
      "- one", "  - inside", "    1. deeper", "    2. still", "- two", "", "3. third", "4. fourth", "",
      `- [ ] Call Sam {task:${TASK}}`, "- [x] Pay the parking", "", "> A quote", ">", "> - with a list", "", "---", "", `![The set](file:${FILE})`, "",
      "See [the page](https://example.com/a) or https://example.com/b_c_d.", "", "snake_case_name, 2 * 3 * 4, 5 < 6",
    ].join("\n");
    const once = to(kept(from(md)));
    expect(once).toBe(md.replace("2 * 3 * 4", "2 \\* 3 \\* 4"));
    expect(kept(from(once))).toBe(kept(from(md)));
    const p = page(md);
    expect(p.map((n: any) => n.type)).toEqual(["heading", "paragraph", "bulletList", "orderedList", "taskList", "blockquote", "horizontalRule", "noteImage", "paragraph", "paragraph"]);
    expect(p[4].content[0].attrs).toEqual({ checked: false, taskId: TASK });
    expect(p[8].content.filter((t: any) => t.marks).map((t: any) => t.marks[0].attrs.href)).toEqual(["https://example.com/a", "https://example.com/b_c_d"]);
  });

  test("words that look like Markdown stay words", () => {
    const say = (text: string) => JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
    for (const t of ["# not a heading", "- not a list", "1. not a list", "> not a quote", "---", "*stars*", "a [link](x)", "[x][y]", "_under_", "~~no~~", "<u>no</u>", "\\*", "**", "snake_case", "![x](file:y)", "[ ] box", "a\\b", "+ plus", "2) two", "***"])
      expect(kept(from(to(say(t)))), t).toBe(kept(say(t)));
  });

  test("marks next to and inside each other survive", () => {
    const T = (text: string, ...marks: string[]) => ({ type: "text", text, ...(marks.length ? { marks: marks.map((type) => (type.startsWith("http") ? { type: "link", attrs: { href: type } } : { type })) } : {}) });
    const flat = (j: string) => JSON.parse(kept(j)).content[0].content.flatMap((n: any) => [...(n.text ?? "\n")].map((ch: string) => ch + (n.marks ?? []).map((m: any) => m.attrs?.href ?? m.type).sort().join(","))).filter((x: string) => !/^\s/.test(x));
    for (const c of [
      [T("a", "bold"), T("b", "bold", "italic"), T("c", "bold")], [T("a", "italic"), T("b", "bold")], [T("un"), T("believ", "italic"), T("able")], [T("one "), T(" two ", "bold"), T("three")],
      [T("x", "bold", "italic")], [T("go ", "https://a.example/x"), T("now", "https://a.example/x", "bold"), T(" ok")], [T("s", "strike"), T("u", "underline"), T("b", "bold")], [T("a*b", "bold"), T("*")], [T("https://a.example/x", "https://a.example/x"), T(", then")],
    ]) { const j = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: c }] }); expect(flat(from(to(j))), to(j)).toEqual(flat(j)); }
  });

  test("nothing dangerous gets in, and long or deep text is quick", () => {
    expect(JSON.stringify(page("[x](javascript:alert(1)) and ![y](file:other) <script>x</script>"))).not.toMatch(/"link"|noteImage/);
    const t0 = Date.now();
    for (const s of ["*".repeat(100_000), "[".repeat(100_000), "> ".repeat(20_000) + "x", "- ".repeat(20_000) + "x", "**a ".repeat(30_000), "_a ".repeat(30_000), "a\n".repeat(50_000)]) from(s);
    expect(Date.now() - t0).toBeLessThan(5_000);
  });

  test("a page already in the site's own form is left as it is, and only the named fields change", () => {
    const j = from("Hello");
    expect(pagesIn({ body: j, title: "# x" }, ["body"])).toEqual({ body: j, title: "# x" });
    expect(pagesIn({ body: "**hi**" }, ["body"]).body).toContain('"bold"');
    expect(pagesOut({ body: from("**hi**"), title: "t" }, ["body"])).toEqual({ body: "**hi**", title: "t" });
    expect(pagesOut(null, ["body"])).toBeNull();
  });
});
