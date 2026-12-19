// C-058 (Dec 19): a small XML reader for CalDAV answers (Apple's calendar server). Convex has no DOM parser, so this
// reads elements, text, CDATA and the five standard entities (plus numeric ones), and drops namespace prefixes:
// CalDAV answers mix DAV:, caldav and Apple namespaces under prefixes that change from server to server, and the local
// names never clash in what the portal reads. No DTDs, no external entities: anything like that is skipped as text.

export type XNode = { name: string; attrs: Record<string, string>; kids: XNode[]; text: string };

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "";
    }
    return ENT[e] ?? m;
  });
}
export const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const local = (n: string) => n.slice(n.indexOf(":") + 1).toLowerCase();

/** The document's root element (throws on text that isn't XML). Capped at 20 MB and 200 levels deep. */
export function parseXml(src: string): XNode {
  if (src.length > 20_000_000) throw new Error("The calendar server's answer is too big.");
  const root: XNode = { name: "#root", attrs: {}, kids: [], text: "" };
  const stack: XNode[] = [root];
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf("<", i);
    const top = stack[stack.length - 1];
    if (lt < 0) { top.text += unescapeXml(src.slice(i)); break; }
    if (lt > i) top.text += unescapeXml(src.slice(i, lt));
    if (src.startsWith("<![CDATA[", lt)) {
      const end = src.indexOf("]]>", lt);
      if (end < 0) throw new Error("Bad XML (CDATA).");
      top.text += src.slice(lt + 9, end);
      i = end + 3;
      continue;
    }
    if (src.startsWith("<!--", lt)) { const end = src.indexOf("-->", lt); i = end < 0 ? src.length : end + 3; continue; }
    if (src[lt + 1] === "?" || src[lt + 1] === "!") { const end = src.indexOf(">", lt); i = end < 0 ? src.length : end + 1; continue; }
    const gt = findTagEnd(src, lt);
    if (gt < 0) throw new Error("Bad XML (tag).");
    const raw = src.slice(lt + 1, gt);
    i = gt + 1;
    if (raw[0] === "/") {
      const name = local(raw.slice(1).trim());
      // Close back to the matching element (tolerates a stray close tag).
      for (let k = stack.length - 1; k > 0; k--) if (stack[k].name === name) { stack.length = k; break; }
      continue;
    }
    const self = raw.endsWith("/");
    const body = self ? raw.slice(0, -1) : raw;
    const m = /^([^\s/>]+)/.exec(body);
    if (!m) continue;
    const node: XNode = { name: local(m[1]), attrs: {}, kids: [], text: "" };
    for (const a of body.slice(m[1].length).matchAll(/([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) node.attrs[local(a[1])] = unescapeXml(a[3] ?? a[4] ?? "");
    top.kids.push(node);
    if (!self) {
      if (stack.length > 200) throw new Error("Bad XML (too deep).");
      stack.push(node);
    }
  }
  const el = root.kids[0];
  if (!el) throw new Error("The calendar server's answer wasn't XML.");
  return el;
}
function findTagEnd(src: string, from: number): number {
  let q: string | null = null;
  for (let k = from + 1; k < src.length; k++) {
    const c = src[k];
    if (q) { if (c === q) q = null; continue; }
    if (c === '"' || c === "'") q = c;
    else if (c === ">") return k;
  }
  return -1;
}

/** Every descendant (and the node itself) with this local name. */
export function all(n: XNode, name: string, out: XNode[] = []): XNode[] {
  if (n.name === name) out.push(n);
  for (const k of n.kids) all(k, name, out);
  return out;
}
/** The first descendant with this local name. */
export function one(n: XNode | undefined, name: string): XNode | undefined {
  if (!n) return undefined;
  for (const k of n.kids) { if (k.name === name) return k; const d = one(k, name); if (d) return d; }
  return undefined;
}
/** A node's own text plus its children's, trimmed. */
export function textOf(n: XNode | undefined): string {
  if (!n) return "";
  return (n.text + n.kids.map(textOf).join("")).trim();
}
