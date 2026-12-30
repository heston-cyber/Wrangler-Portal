// C-197: a note's page as plain text with Markdown, so Claude can read and write Notes, Meetings, the Journal and email
// blasts. The editor keeps a page as Tiptap JSON (lib/noteBody.ts says what it may hold, and still has the last word on
// what's saved); everything it can hold has a way of being written here, so reading a page, changing a line and saving it
// loses nothing but blank lines. A picture is ![what it shows](file:ID); a checkbox made into a task ends in {task:ID}.
import { MAX_NOTE_DEPTH, safeHref } from "./noteBody";

type Mark = { type: string; attrs?: Record<string, unknown> };
type Node = { type: string; text?: string; attrs?: Record<string, unknown>; marks?: Mark[]; content?: Node[] };

// ---------- Markdown to a page ----------

const LIST = /^( *)(?:([-*+])|(\d{1,5})[.)])( +|$)/;
const TASK = /^\[([ xX])\](?: +|$)/;
const TASK_ID = /\s*\{task:([a-z0-9]{16,64})\}\s*$/;
const PICTURE = /^!\[([^\]\n]*)\]\(file:([A-Za-z0-9_-]{1,100})\)\s*$/;
const HEADING = /^(#{1,6})[ \t]+(.*?)[ \t]*$/;
const RULE = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const starts = (l: string) => HEADING.test(l) || RULE.test(l) || PICTURE.test(l) || LIST.test(l) || /^ {0,3}>/.test(l);
const indent = (l: string) => l.length - l.trimStart().length;

export function noteFromMarkdown(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n");
  const content = blocks(lines, 0);
  return JSON.stringify({ type: "doc", content: content.length ? content : [{ type: "paragraph" }] });
}

const paragraph = (lines: string[]): Node => { const c = inline(lines.map((l) => l.trim()).join("\n")); return { type: "paragraph", ...(c.length ? { content: c } : {}) }; };

function blocks(lines: string[], depth: number): Node[] {
  const out: Node[] = [];
  // Deeper than a page can go (noteBody refuses it): the rest is kept as plain lines rather than read any further.
  if (depth >= MAX_NOTE_DEPTH) { const t = lines.filter((l) => l.trim()); return t.length ? [paragraph(t)] : []; }
  for (let i = 0; i < lines.length;) {
    const l = lines[i]!;
    if (!l.trim()) { i++; continue; }
    const h = HEADING.exec(l), pic = PICTURE.exec(l.trim());
    if (RULE.test(l)) { out.push({ type: "horizontalRule" }); i++; continue; }
    if (h) { const c = inline(h[2]!); out.push({ type: "heading", attrs: { level: Math.min(3, h[1]!.length) }, ...(c.length ? { content: c } : {}) }); i++; continue; }
    if (pic) { out.push({ type: "noteImage", attrs: { fileId: pic[2], alt: pic[1] } }); i++; continue; }
    if (/^ {0,3}>/.test(l)) {
      const q: string[] = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i]!)) q.push(lines[i++]!.replace(/^ {0,3}> ?/, ""));
      const c = blocks(q, depth + 1);
      out.push({ type: "blockquote", content: c.length ? c : [{ type: "paragraph" }] });
      continue;
    }
    const first = LIST.exec(l);
    if (first) {
      const at = first[1]!.length, kindOf = (m: RegExpExecArray, line: string) => (m[3] !== undefined ? "orderedList" : TASK.test(line.slice(m[0].length)) ? "taskList" : "bulletList"), kind = kindOf(first, l);
      const items: Node[] = [];
      while (i < lines.length) {
        const m = LIST.exec(lines[i]!);
        if (!m || m[1]!.length < at || m[1]!.length > at + 1 || kindOf(m, lines[i]!) !== kind || RULE.test(lines[i]!)) break;
        const wide = m[0].length, mine = [lines[i]!.slice(wide)];
        i++;
        // Its own lines: everything set further in than its mark, and a blank line only when more of it follows.
        while (i < lines.length) {
          const n = lines[i]!;
          if (n.trim()) { if (indent(n) <= at + 1) break; mine.push(n.slice(Math.min(indent(n), wide))); i++; continue; }
          let k = i; while (k < lines.length && !lines[k]!.trim()) k++;
          if (k < lines.length && indent(lines[k]!) > at + 1) { mine.push(""); i++; continue; }
          break;
        }
        let attrs: Record<string, unknown> | undefined;
        if (kind === "taskList") {
          const t = TASK.exec(mine[0]!)!; mine[0] = mine[0]!.slice(t[0].length);
          const id = TASK_ID.exec(mine[0]!); if (id) mine[0] = mine[0]!.slice(0, id.index);
          attrs = { checked: t[1] !== " ", ...(id ? { taskId: id[1] } : {}) };
        }
        const c = blocks(mine, depth + 2);
        if (c[0]?.type !== "paragraph") c.unshift({ type: "paragraph" });
        items.push({ type: kind === "taskList" ? "taskItem" : "listItem", ...(attrs ? { attrs } : {}), content: c });
        let k = i; while (k < lines.length && !lines[k]!.trim()) k++; // blank lines between two of its items
        const next = k < lines.length ? LIST.exec(lines[k]!) : null;
        if (next && next[1]!.length >= at && next[1]!.length <= at + 1 && kindOf(next, lines[k]!) === kind) i = k;
      }
      out.push({ type: kind, ...(kind === "orderedList" ? { attrs: { start: Number(first[3]) || 1 } } : {}), content: items });
      continue;
    }
    const p = [l]; i++;
    while (i < lines.length && lines[i]!.trim() && !starts(lines[i]!)) p.push(lines[i++]!);
    out.push(paragraph(p));
  }
  return out;
}

const WORD = /[\p{L}\p{N}]/u;
const PAIRS: Array<[string, string, string]> = [["**", "**", "bold"], ["~~", "~~", "strike"], ["<u>", "</u>", "underline"], ["*", "*", "italic"], ["_", "_", "italic"]];

function inline(s: string, marks: Mark[] = []): Node[] {
  const out: Node[] = [];
  let buf = "";
  const flush = () => { if (buf) out.push({ type: "text", text: buf, ...(marks.length ? { marks } : {}) }); buf = ""; };
  const has = (t: string) => marks.some((m) => m.type === t);
  const none = new Set<string>(); // marks that never close again from here on: not looked for twice
  const closer = (open: string, close: string, from: number): number => {
    for (let k = s.indexOf(close, from); k >= 0; k = s.indexOf(close, k + 1)) {
      let b = 0; while (s[k - 1 - b] === "\\") b++;
      if (b % 2) continue;
      if (close === "*" && s[k + 1] === "*") { k++; continue; }              // half of a **
      if (close === "**" && s[k + 2] === "*") { k++; }                        // the last two of ***
      if (/\s/.test(s[k - 1] ?? " ") || k <= from - 1 || k === from) continue;
      if (open === "_" && WORD.test(s[k + 1] ?? " ")) continue;               // snake_case
      return k;
    }
    return -1;
  };
  for (let i = 0; i < s.length;) {
    const ch = s[i]!;
    if (ch === "\\" && /[!-/:-@[-`{-~]/.test(s[i + 1] ?? "")) { buf += s[i + 1]; i += 2; continue; }
    if (ch === "\n") { flush(); out.push({ type: "hardBreak" }); i++; continue; }
    if (ch === "[" && !has("link")) {
      let k = i + 1, open = 1;
      for (; k < s.length && k < i + 500; k++) { if (s[k] === "\\") k++; else if (s[k] === "[") open++; else if (s[k] === "]" && !--open) break; }
      const m = s[k] === "]" ? /^\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)/.exec(s.slice(k, k + 2100)) : null, href = m && safeHref(m[1]);
      if (m && href && k > i + 1) { flush(); out.push(...inline(s.slice(i + 1, k), [...marks, { type: "link", attrs: { href } }])); i = k + m[0].length; continue; }
    }
    if (ch === "h" && !has("link") && !WORD.test(s[i - 1] ?? " ")) {
      const m = /^https?:\/\/[^\s<>]+/.exec(s.slice(i, i + 2000));
      const url = m?.[0].replace(/[.,;:!?'"*_~]+$/, "").replace(/\)$/, (x) => (m[0].includes("(") ? x : "")), href = url && safeHref(url);
      if (url && href) { flush(); out.push({ type: "text", text: url, marks: [...marks, { type: "link", attrs: { href } }] }); i += url.length; continue; }
    }
    const pair = PAIRS.find(([o]) => s.startsWith(o, i));
    if (pair && !has(pair[2]) && !none.has(pair[0]) && !/\s/.test(s[i + pair[0].length] ?? " ") && !(pair[0] === "_" && WORD.test(s[i - 1] ?? " "))) {
      const from = i + pair[0].length, k = closer(pair[0], pair[1], from);
      if (k > 0) { flush(); out.push(...inline(s.slice(from, k), [...marks, { type: pair[2] }])); i = k + pair[1].length; continue; }
      none.add(pair[0]);
    }
    if (pair && pair[0].length > 1 && pair[0] !== "<u>") { buf += pair[0]; i += pair[0].length; continue; }
    buf += ch; i++;
  }
  flush();
  return out;
}

// ---------- a page to Markdown ----------

export function noteToMarkdown(body: string): string {
  let doc: Node;
  try { doc = JSON.parse(body) as Node; } catch { return body; }
  return write(doc.content ?? [], 0).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
/** Whether this text is a page as the editor keeps it. */
export const isPageJson = (x: unknown): x is string => typeof x === "string" && /^\s*\{\s*"type"\s*:\s*"doc"/.test(x);

function write(list: Node[], depth: number, inItem = false): string[] {
  const out: string[] = [];
  if (depth > MAX_NOTE_DEPTH + 2) return out;
  const pad = (lines: string[], first: string, rest: string) => lines.map((l, i) => (i ? (l ? rest + l : "") : first + l));
  for (const n of list) {
    const inner = n.content ?? [];
    let lines: string[] = [];
    if (n.type === "paragraph") lines = words(inner).split("\n").map(lineStart);
    else if (n.type === "heading") lines = [`${"#".repeat(Number(n.attrs?.level) || 3)} ${words(inner).replace(/\n/g, " ")}`];
    else if (n.type === "horizontalRule") lines = ["---"];
    else if (n.type === "noteImage") lines = [`![${String(n.attrs?.alt ?? "").replace(/[\]\n]/g, " ")}](file:${String(n.attrs?.fileId ?? "")})`];
    else if (n.type === "blockquote") lines = trimmed(write(inner, depth + 1)).map((l) => (l ? `> ${l}` : ">"));
    else if (n.type === "bulletList" || n.type === "orderedList" || n.type === "taskList") {
      let at = Number(n.attrs?.start) || 1;
      for (const it of inner) {
        const mark = n.type === "orderedList" ? `${at++}. ` : "- ", box = n.type === "taskList" ? `[${it.attrs?.checked ? "x" : " "}] ` : "";
        const own = trimmed(write(it.content ?? [], depth + 1, true));
        if (!own.length) own.push("");
        if (typeof it.attrs?.taskId === "string") own[0] += ` {task:${it.attrs.taskId}}`;
        lines.push(...pad(own, mark + box, " ".repeat(mark.length)));
      }
    } else continue;
    out.push(...lines);
    // A list inside an item sits right under its line; everything else has a blank line after it.
    if (!(inItem && n === list[0] && list[1] && /List$/.test(list[1].type))) out.push("");
  }
  return out;
}

const trimmed = (l: string[]) => { while (l.length && !l[l.length - 1]) l.pop(); return l; };
/** A line that would read as something else (a heading, a list, a quote) keeps its words. */
const lineStart = (l: string) => (/^\d{1,5}[.)]( |$)/.test(l) ? l.replace(/[.)]/, "\\$&") : /^(#{1,6}\s|>|[-+]( |$)|-{3,}\s*$|!\[)/.test(l) ? `\\${l}` : l);

const TAGS: Record<string, [string, string]> = { bold: ["**", "**"], strike: ["~~", "~~"], underline: ["<u>", "</u>"], italic: ["_", "_"] };
const ORDER = ["link", "bold", "underline", "strike", "italic"];
const same = (a: Mark, b: Mark) => a.type === b.type && a.attrs?.href === b.attrs?.href;

/** What comes right after this mark ends: a word's letter, or nothing that matters (a space, another mark's own sign). */
function after(list: Node[], i: number, m: Mark): string {
  let k = i + 1; while (list[k]?.marks?.some((x) => same(x, m))) k++;
  const n = list[k];
  return !n?.text || (n.marks ?? []).some((x) => !(list[i]!.marks ?? []).some((y) => same(x, y))) ? " " : n.text[0]!;
}

function words(list: Node[]): string {
  let out = "";
  const open: Array<{ m: Mark; close: string }> = [];
  const shut = (to: number) => { while (open.length > to) { const tail = /\s*$/.exec(out)![0]; out = out.slice(0, out.length - tail.length) + open.pop()!.close + tail; } };
  for (const [i, n] of list.entries()) {
    if (n.type === "hardBreak") { shut(0); out += "\n"; continue; }
    if (n.type !== "text" || !n.text) continue;
    const blank = !n.text.trim();
    const marks = blank ? open.map((o) => o.m).filter((m) => (n.marks ?? []).some((x) => same(x, m))) : [...(n.marks ?? [])].filter((m) => ORDER.includes(m.type)).sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type));
    const href = marks.find((m) => m.type === "link")?.attrs?.href;
    let keep = 0;
    while (keep < open.length && marks.some((m) => same(m, open[keep]!.m))) keep++;
    shut(keep);
    const fresh = marks.filter((m) => !open.some((o) => same(o.m, m)));
    if (href === n.text && fresh.some((m) => m.type === "link") && !(list[i + 1]?.marks ?? []).some((m) => m.attrs?.href === href)) { out += n.text; continue; } // a bare address
    const lead = fresh.length ? /^\s*/.exec(n.text)![0] : "";
    out += lead;
    for (const m of fresh) {
      if (m.type === "link") { out += "["; open.push({ m, close: `](${String(m.attrs?.href ?? "").replace(/\(/g, "%28").replace(/\)/g, "%29")})` }); continue; }
      let [a, b] = TAGS[m.type]!;
      if (m.type === "italic" && (WORD.test(out.at(-1) ?? " ") || WORD.test(after(list, i, m)))) a = b = "*"; // inside a word
      out += a; open.push({ m, close: b });
    }
    out += escaped(n.text.slice(lead.length));
  }
  shut(0);
  return out;
}
const escaped = (t: string) => t.replace(/\\(?=[!-/:-@[-`{-~])|\*|\[|~~|<u>/g, (x) => (x === "~~" ? "\\~\\~" : `\\${x}`)).replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "\\_");

// ---------- an action's own page fields ----------

/** The arguments with each page written in Markdown turned into the page the site keeps (one already in that form stays). */
export function pagesIn(a: Record<string, unknown>, fields: string[] | undefined): Record<string, unknown> {
  if (!fields?.length) return a;
  const out = { ...a };
  for (const f of fields) if (typeof out[f] === "string" && !isPageJson(out[f])) out[f] = noteFromMarkdown(out[f] as string);
  return out;
}
/** The answer with its pages as Markdown. */
export function pagesOut(x: unknown, fields: string[] | undefined): unknown {
  if (!fields?.length || !x || typeof x !== "object" || Array.isArray(x)) return x;
  const out = { ...(x as Record<string, unknown>) };
  for (const f of fields) if (isPageJson(out[f])) out[f] = noteToMarkdown(out[f] as string);
  return out;
}
