// WP Notes (M1, Dec 22): what a note's body may hold. The editor sends Tiptap JSON; the server keeps only what it knows
// (these node types, these marks, web and email links, this note's own files) and drops the rest, so nothing a page or a
// script sends can put anything else in front of a teammate. The body is stored as text (JSON), never as HTML.
import { ConvexError } from "convex/values";

export const MAX_NOTE_TITLE = 200;
export const MAX_NOTE_BYTES = 400_000;      // the body's JSON; a stored record can't be over 1 MB
export const MAX_NOTE_SEARCH = 200_000;     // the plain copy search reads
export const MAX_NOTE_DEPTH = 40;
export const MAX_NOTE_FILES = 50;
export const MAX_NOTE_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_NOTE_TAGS = 10;
export const EMPTY_BODY = JSON.stringify({ type: "doc", content: [{ type: "paragraph" }] });

type Node = { type: string; text?: string; attrs?: Record<string, unknown>; marks?: Array<{ type: string; attrs?: Record<string, unknown> }>; content?: Node[] };

const BLOCKS = new Set(["paragraph", "heading", "bulletList", "orderedList", "taskList", "blockquote", "horizontalRule", "noteImage"]);
/** What each kind may hold (anything else inside it is dropped). Text and line breaks go in paragraphs and headings. */
const INSIDE: Record<string, Set<string>> = {
  doc: BLOCKS, blockquote: BLOCKS, listItem: BLOCKS, taskItem: BLOCKS,
  bulletList: new Set(["listItem"]), orderedList: new Set(["listItem"]), taskList: new Set(["taskItem"]),
  paragraph: new Set(["text", "hardBreak"]), heading: new Set(["text", "hardBreak"]), horizontalRule: new Set(), noteImage: new Set(), hardBreak: new Set(),
};
const PLAIN_MARKS = new Set(["bold", "italic", "underline", "strike"]);

/** A web or email link, or null. Control characters and spaces (used to hide "javascript:") never get through. */
export function safeHref(x: unknown): string | null {
  if (typeof x !== "string" || !x || x.length > 2000 || /[\u0000-\u0020\u007f-\u009f\u2028\u2029]/.test(x)) return null;
  let u: URL;
  try { u = new URL(x); } catch { return null; }
  return u.protocol === "https:" || u.protocol === "http:" || u.protocol === "mailto:" ? x : null;
}

/** The first n characters, never half an emoji: a string cut inside one isn't valid text, and the database refuses it. */
export const whole = (s: string, n: number) => s.slice(0, n).replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");
const str = (x: unknown, n: number) => (typeof x === "string" ? whole(x, n) : "");
// Files that can run when they're opened from their link: web pages, scripts, SVG (as Messages refuses them, messages.ts).
const ACTIVE_TYPE = /^(text\/html|application\/xhtml|image\/svg|text\/xml|application\/xml|text\/javascript|application\/(x-)?javascript|application\/ecmascript|text\/xsl|[a-z]+\/[^;]*\+xml)/i;
const ACTIVE_NAME = /\.(html?|xhtml|svgz?|xml|xsl|xslt|js|mjs)$/i;
export const canRun = (type: string, name: string) => ACTIVE_TYPE.test(type) || ACTIVE_NAME.test(name.trim());

/** The body as it's kept, its plain words, and the pictures it shows. `files` are the note's own file ids: a picture of
 *  anything else is dropped. */
export function cleanBody(raw: string, files: Set<string>): { body: string; text: string; images: Set<string> } {
  if (raw.length > MAX_NOTE_BYTES * 2) throw new ConvexError("That note is too long. Split it into two.");
  let doc: unknown;
  try { doc = JSON.parse(raw); } catch { throw new ConvexError("That note can't be saved."); }
  const images = new Set<string>();
  const words: string[] = [];
  const walk = (x: unknown, parent: string, depth: number): Node | null => {
    if (!x || typeof x !== "object" || Array.isArray(x)) return null;
    const n = x as Record<string, unknown>, type = String(n.type);
    if (depth > MAX_NOTE_DEPTH) throw new ConvexError("That note's lists go too deep.");
    if (parent ? !INSIDE[parent]?.has(type) : type !== "doc") return null;
    if (type === "text") {
      const text = typeof n.text === "string" ? n.text : "";
      if (!text) return null;
      words.push(text);
      const seen = new Set<string>(), marks: NonNullable<Node["marks"]> = [];
      for (const m of Array.isArray(n.marks) ? n.marks : []) {
        const mark = m as { type?: unknown; attrs?: { href?: unknown } } | null, kind = String(mark?.type);
        if (seen.has(kind)) continue;
        if (PLAIN_MARKS.has(kind)) marks.push({ type: kind });
        else if (kind === "link") { const href = safeHref(mark?.attrs?.href); if (!href) continue; marks.push({ type: "link", attrs: { href } }); }
        else continue;
        seen.add(kind);
      }
      return { type, text, ...(marks.length ? { marks } : {}) };
    }
    const a = (n.attrs && typeof n.attrs === "object" ? n.attrs : {}) as Record<string, unknown>;
    let attrs: Record<string, unknown> | undefined;
    if (type === "heading") attrs = { level: a.level === 1 || a.level === 2 ? a.level : 3 };
    else if (type === "orderedList") attrs = { start: Number.isInteger(a.start) && (a.start as number) > 0 && (a.start as number) < 100_000 ? a.start : 1 };
    // The task a checkbox line was made into (workNotes.makeTask). Only an id: opening it checks the reader as always.
    else if (type === "taskItem") attrs = { checked: a.checked === true, ...(typeof a.taskId === "string" && /^[a-z0-9]{16,64}$/.test(a.taskId) ? { taskId: a.taskId } : {}) };
    else if (type === "noteImage") {
      const id = str(a.fileId, 100);
      if (!files.has(id)) return null;
      images.add(id);
      attrs = { fileId: id, alt: str(a.alt, 200) };
    }
    const content: Node[] = [];
    for (const c of Array.isArray(n.content) ? n.content : []) { const k = walk(c, type, depth + 1); if (k) content.push(k); }
    if (type === "hardBreak") words.push(" ");
    else if (type !== "doc") words.push("\n");
    // The editor refuses an empty list or list line, so an emptied one goes (or keeps one blank line).
    if ((type === "bulletList" || type === "orderedList" || type === "taskList") && !content.length) return null;
    if ((type === "listItem" || type === "taskItem") && content[0]?.type !== "paragraph") content.unshift({ type: "paragraph" });
    if ((type === "doc" || type === "blockquote") && !content.length) content.push({ type: "paragraph" });
    return { type, ...(attrs ? { attrs } : {}), ...(content.length ? { content } : {}) };
  };
  const out = walk(doc, "", 0);
  if (!out) throw new ConvexError("That note can't be saved.");
  const body = JSON.stringify(out);
  if (new TextEncoder().encode(body).length > MAX_NOTE_BYTES) throw new ConvexError("That note is too long. Split it into two.");
  return { body, text: plain(words.join("")), images };
}

/** One line for each line that has words. Line by line, so a long run of spaces costs no more than its length. */
const plain = (t: string) => whole(t, t.length).split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");

/** The line under a note's name in the list. */
export const snippetOf = (text: string) => whole(text.slice(0, 1000).replace(/\s+/g, " "), 160);
/** A folder's or tag's name, tidied (a tag loses its #). */
export const tidyName = (s: string, n: number) => whole(s.replace(/\s+/g, " ").trim(), n);
export function cleanTags(tags: string[]): string[] {
  const out: string[] = [];
  for (const t of tags) { const x = tidyName(t.replace(/^#+/, ""), 40); if (x && !out.some((y) => y.toLowerCase() === x.toLowerCase())) out.push(x); }
  if (out.length > MAX_NOTE_TAGS) throw new ConvexError(`A note holds up to ${MAX_NOTE_TAGS} tags.`);
  return out;
}
