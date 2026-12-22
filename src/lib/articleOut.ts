// Journal: an article's words (the editor's JSON) as HTML or Markdown, to take to a website. No React here; everything
// someone typed is escaped, and only web and email links and this article's own pictures come through.
import { safeHref } from "../../convex/lib/noteBody";

type Mark = { type: string; attrs?: Record<string, unknown> };
export type ArticleNode = { type: string; attrs?: Record<string, unknown>; content?: ArticleNode[]; text?: string; marks?: Mark[] };
type Pictures = Map<string, string | null>;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const kids = (n: ArticleNode) => n.content ?? [];
const level = (n: ArticleNode) => Math.min(3, Math.max(1, Number(n.attrs?.level) || 1));
const picture = (n: ArticleNode, p: Pictures) => p.get(String(n.attrs?.fileId ?? "")) ?? null;
const alt = (n: ArticleNode) => String(n.attrs?.alt ?? "");
const href = (m: Mark) => safeHref(String(m.attrs?.href ?? ""));

export const parseBody = (body: string): ArticleNode => { try { const d = JSON.parse(body) as ArticleNode; return d?.type === "doc" ? d : { type: "doc" }; } catch { return { type: "doc" }; } };

const TAGS: Record<string, string> = { bold: "strong", italic: "em", underline: "u", strike: "s" };
/** A heading 1 in the words becomes an h2: the article's title is the page's h1. */
function html(n: ArticleNode, p: Pictures): string {
  const inner = () => kids(n).map((k) => html(k, p)).join("");
  switch (n.type) {
    case "doc": return kids(n).map((k) => html(k, p)).filter(Boolean).join("\n");
    case "text": return (n.marks ?? []).reduce((s, m) => { const u = m.type === "link" ? href(m) : null; return u ? `<a href="${esc(u)}">${s}</a>` : TAGS[m.type] ? `<${TAGS[m.type]}>${s}</${TAGS[m.type]}>` : s; }, esc(n.text ?? ""));
    case "hardBreak": return "<br>";
    case "paragraph": { const s = inner(); return s ? `<p>${s}</p>` : ""; }
    case "heading": { const s = inner(); return s ? `<h${level(n) + 1}>${s}</h${level(n) + 1}>` : ""; }
    case "bulletList": case "taskList": return `<ul>${inner()}</ul>`;
    case "orderedList": { const at = Number(n.attrs?.start) || 1; return `<ol${at !== 1 ? ` start="${at}"` : ""}>${inner()}</ol>`; }
    case "listItem": case "taskItem": { const only = kids(n); return `<li>${n.type === "taskItem" ? (n.attrs?.checked ? "☑ " : "☐ ") : ""}${only.map((k) => (k.type === "paragraph" ? kids(k).map((x) => html(x, p)).join("") : html(k, p))).join("")}</li>`; }
    case "blockquote": return `<blockquote>${inner()}</blockquote>`;
    case "horizontalRule": return "<hr>";
    case "noteImage": { const u = picture(n, p); return u ? `<figure><img src="${esc(u)}" alt="${esc(alt(n))}"></figure>` : ""; }
    default: return inner();
  }
}
export const toHtml = (body: string, pictures: Pictures = new Map()): string => html(parseBody(body), pictures);

const mdText = (s: string) => s.replace(/([\\`*_[\]<>~|])/g, "\\$1");
/** Each line that would read as a heading, a list or a quote is escaped at its start. */
const mdStart = (s: string) => s.split("\n").map((l) => l.replace(/^(\s*)(#{1,6}|[+>-])(?=\s|$)/, "$1\\$2").replace(/^(\s*)(-{2,}|=+)(?=\s*$)/, "$1\\$2").replace(/^(\s*\d+)([.)])(?=\s)/, "$1\\$2")).join("\n");
const mdUrl = (u: string) => u.replace(/[()\s<>]/g, (c) => encodeURIComponent(c).replace("(", "%28").replace(")", "%29"));
function mdLine(ns: ArticleNode[]): string {
  return ns.map((n) => {
    if (n.type === "hardBreak") return "  \n";
    const raw = n.text ?? "", inner = raw.trim();
    if (!inner) return raw;
    // Marks go round the words, not the spaces beside them: "** bold**" isn't bold.
    const [before, after] = [raw.slice(0, raw.indexOf(inner)), raw.slice(raw.indexOf(inner) + inner.length)];
    const has = (t: string) => (n.marks ?? []).some((m) => m.type === t);
    let s = mdText(inner);
    if (has("strike")) s = `~~${s}~~`;
    if (has("italic")) s = `*${s}*`;
    if (has("bold")) s = `**${s}**`;
    const l = (n.marks ?? []).find((m) => m.type === "link"), u = l && href(l);
    return before + (u ? `[${s}](${mdUrl(u)})` : s) + after;
  }).reduce((all, s) => (s.startsWith("[") && all.endsWith("!") ? `${all.slice(0, -1)}\\!${s}` : all + s), ""); // "Watch this!" before a link isn't a picture
}
const indent = (s: string, by: string) => s.split("\n").map((l, i) => (i && l ? by + l : l)).join("\n");
function md(n: ArticleNode, p: Pictures): string {
  const blocks = (ns: ArticleNode[], gap = "\n\n") => ns.map((k) => md(k, p)).filter(Boolean).join(gap);
  switch (n.type) {
    case "doc": return blocks(kids(n));
    case "paragraph": return mdStart(mdLine(kids(n)));
    case "heading": { const s = mdLine(kids(n)); return s ? `${"#".repeat(level(n) + 1)} ${s}` : ""; }
    case "bulletList": case "taskList": return kids(n).map((k) => `- ${n.type === "taskList" ? (k.attrs?.checked ? "[x] " : "[ ] ") : ""}${indent(blocks(kids(k), "\n"), "  ")}`).join("\n");
    case "orderedList": { const at = Number(n.attrs?.start) || 1; return kids(n).map((k, i) => { const no = `${at + i}. `; return no + indent(blocks(kids(k), "\n"), " ".repeat(no.length)); }).join("\n"); }
    case "blockquote": return blocks(kids(n)).split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n");
    case "horizontalRule": return "---";
    case "noteImage": { const u = picture(n, p); return u ? `![${mdText(alt(n))}](${mdUrl(u)})` : ""; }
    default: return blocks(kids(n));
  }
}
export const toMarkdown = (body: string, pictures: Pictures = new Map()): string => md(parseBody(body), pictures);

const plain = (n: ArticleNode): string => (n.type === "text" ? n.text ?? "" : n.type === "hardBreak" ? " " : kids(n).map(plain).join("") + (n.type === "doc" || !n.content ? "" : " "));
export const wordCount = (n: ArticleNode): number => plain(n).split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

/** The whole article as one web page to download. */
export const htmlPage = (title: string, summary: string, body: string, pictures: Pictures = new Map()): string =>
  `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>${esc(title)}</title>\n${summary ? `<meta name="description" content="${esc(summary)}">\n` : ""}</head>\n<body>\n<article>\n<h1>${esc(title)}</h1>\n${toHtml(body, pictures)}\n</article>\n</body>\n</html>\n`;
export const markdownFile = (title: string, summary: string, body: string, pictures: Pictures = new Map()): string =>
  [`# ${mdText(title)}`, summary && `*${mdText(summary.replace(/\s+/g, " "))}*`, toMarkdown(body, pictures)].filter(Boolean).join("\n\n") + "\n";
/** The pictures an article shows, in order, each with the name it gets in a download: "images/1-still.jpg". */
export function picturesIn(body: string, files: { id: string; name: string }[]): Map<string, string> {
  const out = new Map<string, string>(), name = new Map(files.map((f) => [f.id, f.name]));
  const walk = (n: ArticleNode) => { const id = String(n.attrs?.fileId ?? ""); if (n.type === "noteImage" && name.has(id) && !out.has(id)) { const [, base = "", ext = ""] = /^(.*?)(\.[A-Za-z0-9]{1,5})?$/.exec(name.get(id)!) ?? []; out.set(id, `images/${out.size + 1}-${slug(base) === "article" ? "picture" : slug(base)}${ext.toLowerCase()}`); } kids(n).forEach(walk); };
  walk(parseBody(body));
  return out;
}
/** "Lighting a gym at dusk" → "lighting-a-gym-at-dusk", for the file's name. */
export const slug = (title: string): string => title.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "article";
