// Marketing's pieces with no server or page in them: an article as HTML and Markdown, the Clip button, a kit as a brief.
import { describe, expect, test } from "vitest";
import { htmlPage, markdownFile, parseBody, picturesIn, slug, toHtml, toMarkdown, wordCount } from "../src/lib/articleOut";
import { briefOf, clipCode, clipped, hostOf } from "../src/lib/marketing";

const t = (text: string, ...marks: unknown[]) => ({ type: "text", text, ...(marks.length ? { marks } : {}) });
const p = (...content: unknown[]) => ({ type: "paragraph", content });
const doc = (...content: unknown[]) => JSON.stringify({ type: "doc", content });
const li = (...content: unknown[]) => ({ type: "listItem", content });
const link = (href: string) => ({ type: "link", attrs: { href } });
const b = { type: "bold" }, i = { type: "italic" };

describe("an article to take away", () => {
  const body = doc({ type: "heading", attrs: { level: 1 }, content: [t("Setup")] }, p(t("Use "), t("one dome", b), t(" and "), t("a flag", b, i), t(".")), p(t("See "), t("the site", link("https://x.example/a(b)?c=1&d=2"))),
    { type: "bulletList", content: [li(p(t("Two stands")), { type: "bulletList", content: [li(p(t("Sandbags")))] }), li(p(t("Tape")))] }, { type: "orderedList", attrs: { start: 3 }, content: [li(p(t("Third")))] },
    { type: "taskList", content: [{ type: "taskItem", attrs: { checked: true }, content: [p(t("Van"))] }] }, { type: "blockquote", content: [p(t("Slow down"))] }, { type: "horizontalRule" }, { type: "noteImage", attrs: { fileId: "f1", alt: "Gym" } }, { type: "noteImage", attrs: { fileId: "other", alt: "x" } }, { type: "paragraph" });
  const pics = new Map([["f1", "https://files.example/f1"]]);
  test("as HTML: its headings start at h2, and only its own pictures come along", () => {
    expect(toHtml(body, pics).split("\n")).toEqual(["<h2>Setup</h2>", "<p>Use <strong>one dome</strong> and <em><strong>a flag</strong></em>.</p>", `<p>See <a href="https://x.example/a(b)?c=1&amp;d=2">the site</a></p>`,
      "<ul><li>Two stands<ul><li>Sandbags</li></ul></li><li>Tape</li></ul>", `<ol start="3"><li>Third</li></ol>`, "<ul><li>☑ Van</li></ul>", "<blockquote><p>Slow down</p></blockquote>", "<hr>", `<figure><img src="https://files.example/f1" alt="Gym"></figure>`]);
  });
  test("as Markdown", () => {
    expect(toMarkdown(body, pics)).toBe(["## Setup", "Use **one dome** and ***a flag***.", "See [the site](https://x.example/a%28b%29?c=1&d=2)", "- Two stands\n  - Sandbags\n- Tape", "3. Third", "- [x] Van", "> Slow down", "---", "![Gym](https://files.example/f1)"].join("\n\n"));
  });
  test("what someone types can't become code, a heading or a list", () => {
    const bad = doc(p(t(`<script>alert("1")</script> & "q"`)), p(t("click", link("javascript:alert(1)"))), p(t("# not a heading")), p(t("1. not a list")), p(t("a*b_c [d]")));
    const h = toHtml(bad), m = toMarkdown(bad);
    expect(h).not.toMatch(/<script|javascript:/); expect(h).toContain("&lt;script&gt;"); expect(h).toContain("<p>click</p>");
    expect(m).not.toMatch(/javascript:|^# |^1\. /m); expect(m).toContain("\\# not a heading"); expect(m).toContain("1\\. not a list"); expect(m).toContain("a\\*b\\_c \\[d\\]");
    expect(htmlPage("<b>T</b>", `"s"`, bad)).toContain("<title>&lt;b&gt;T&lt;/b&gt;</title>");
    expect(toHtml("not json")).toBe(""); expect(toMarkdown("{}")).toBe("");
  });
  test("an exclamation mark before a link isn't a picture, and a new line can't become a heading", () => {
    expect(toMarkdown(doc(p(t("Watch this!"), t("the film", link("https://x.example/f")))))).toBe("Watch this\\![the film](https://x.example/f)");
    expect(toMarkdown(doc(p(t("One"), { type: "hardBreak" }, t("## two"), { type: "hardBreak" }, t("---"))))).toBe("One  \n\\## two  \n\\---");
  });
  test("pictures are named for the download, once each, in order", () => {
    const pic = (fileId: string) => ({ type: "noteImage", attrs: { fileId } });
    expect([...picturesIn(doc(pic("b"), pic("a"), pic("b"), pic("gone")), [{ id: "a", name: "Gym still.PNG" }, { id: "b", name: "../../x.jpg" }, { id: "c", name: "unused.png" }])]).toEqual([["b", "images/1-x.jpg"], ["a", "images/2-gym-still.png"]]);
  });
  test("bold with a space at its edge still reads as bold", () => expect(toMarkdown(doc(p(t("a"), t(" b ", b), t("c"))))).toBe("a **b** c"));
  test("the file, its name and the word count", () => {
    expect(markdownFile("Dusk", "How we lit it", doc(p(t("Blue hour")))) ).toBe("# Dusk\n\n*How we lit it*\n\nBlue hour\n");
    expect([slug("Lighting a gym, at DUSK!"), slug("Café"), slug("???")]).toEqual(["lighting-a-gym-at-dusk", "cafe", "article"]);
    expect(wordCount(parseBody(doc(p(t("Blue hour")), p(t("runs "), t("twenty", b), t(" minutes.")))))).toBe(5);
  });
});

describe("the Clip button and a kit's brief", () => {
  test("the button opens Ideas with the page filled in, and only a web address comes through", () => {
    const code = clipCode("https://app.example");
    expect(code).toMatch(/^javascript:/);
    let opened = "";
    const run = new Function("window", "location", "document", "getSelection", code.slice("javascript:".length));
    run({ open: (u: string) => { opened = u; } }, { href: "https://vimeo.com/1?a=b&c=d" }, { title: "A film & more" }, () => "one long take");
    const u = new URL(opened);
    expect(u.pathname).toBe("/marketing/ideas");
    expect(clipped(u.searchParams)).toEqual({ title: "A film & more", text: "one long take", link: "https://vimeo.com/1?a=b&c=d" });
    expect(clipped(new URLSearchParams("clip=javascript:alert(1)&t=x"))).toEqual({ title: "x", text: "", link: "" });
    expect(clipped(new URLSearchParams(""))).toBeNull();
    expect(hostOf("https://www.vimeo.com/1")).toBe("vimeo.com");
  });
  test("a brief has only what was filled in", () => {
    const k = { name: "Warm film", answers: { feel: "Unhurried" }, colors: [{ hex: "#3B2A20", name: "Roast" }], lines: ["Made slowly"], links: [], ideas: [{ name: "Rooftop", text: "One long take", link: null }], brand: { name: "Harbor", tone: ["Warm"], colors: [], fonts: { heading: "Fraunces" } } };
    expect(briefOf(k)).toBe("Creative kit: Warm film\n\nHow it should feel\nUnhurried\n\nColours\n- Roast #3B2A20\n\nLines and words\n- Made slowly\n\nIdeas\n- Rooftop: One long take\n\nBrand: Harbor\nTone: Warm\nHeadings: Fraunces");
  });
});
