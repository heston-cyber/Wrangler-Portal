// Threads: a blast as an email. The words come from the Notes editor and were cleaned when they were saved
// (lib/noteBody.ts: known pieces only, web and email links only), and every word is escaped again here. The email itself
// (card, colours, dark mode) is the same one the portal's other emails use (lib/mail.ts).
import { LOOK, esc, renderMail, type Block, type MailBrand } from "./mail";
import { safeHref } from "./noteBody";

type Node = { type: string; text?: string; attrs?: Record<string, unknown>; marks?: Array<{ type: string; attrs?: { href?: string } }>; content?: Node[] };
export type Letter = { subject: string; preview: string; body: string; button?: { label: string; url: string } };

/** "{first name}" becomes the person's first name, or "there" when it isn't known ("Hi there"). */
export const fill = (s: string, name: string | null | undefined) => s.replace(/\{\s*first[ _-]?name\s*\}/gi, () => (name ?? "").trim().split(/\s+/)[0] || "there");

/** The words as email HTML and as plain text. `pictures`: each picture's address, by file id. */
export function letterBody(body: string, o: { name?: string | null; accent: string; pictures: Record<string, string> }): { html: string; text: string } {
  const { C, FONT, TITLE } = LOOK;
  const words = (nodes: Node[] | undefined): { html: string; text: string } => {
    let html = "", text = "";
    for (const n of nodes ?? []) {
      if (n.type === "hardBreak") { html += "<br>"; text += "\n"; continue; }
      if (n.type !== "text" || !n.text) continue;
      const t = fill(n.text, o.name);
      let h = esc(t);
      let shown = t;
      for (const m of n.marks ?? []) {
        if (m.type === "bold") h = `<strong>${h}</strong>`;
        else if (m.type === "italic") h = `<em>${h}</em>`;
        else if (m.type === "underline") h = `<u>${h}</u>`;
        else if (m.type === "strike") h = `<s>${h}</s>`;
        else if (m.type === "link") {
          const href = safeHref(m.attrs?.href);
          if (!href) continue;
          h = `<a href="${esc(href)}" style="color:${o.accent};text-decoration:underline">${h}</a>`;
          if (href !== t && href !== `mailto:${t}`) shown = `${t} (${href.replace(/^mailto:/, "")})`;
        }
      }
      html += h; text += shown;
    }
    return { html, text };
  };
  const P = `font:400 15px/22.5px ${FONT};color:${C.primary}`;
  const one = (n: Node, last: boolean): { html: string; text: string } => {
    const gap = last ? "0" : "0 0 14px";
    switch (n.type) {
      case "paragraph": { const w = words(n.content); return { html: `<p style="margin:${gap};${P}">${w.html || "&nbsp;"}</p>`, text: w.text }; }
      case "heading": {
        const w = words(n.content), [size, lh] = n.attrs?.level === 1 ? [24, 28] : n.attrs?.level === 2 ? [20, 24] : [16, 22];
        return { html: `<p style="margin:${gap};font:600 ${size}px/${lh}px ${TITLE};color:${C.primary}">${w.html || "&nbsp;"}</p>`, text: w.text };
      }
      case "bulletList": case "orderedList": case "taskList": {
        const ordered = n.type === "orderedList", start = Number(n.attrs?.start) || 1, items = n.content ?? [];
        const got = items.map((li, i) => ({ li, mark: ordered ? `${start + i}.` : n.type === "taskList" ? (li.attrs?.checked ? "\u2611" : "\u2610") : "\u2022", in: all(li.content, true) }));
        return {
          html: `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:${gap}">${got.map((g) => `<tr><td style="padding:0 10px 6px 4px;vertical-align:top;${P}">${g.mark}</td><td style="padding:0 0 6px;vertical-align:top">${g.in.html}</td></tr>`).join("")}</table>`,
          text: got.map((g) => `${ordered ? g.mark : n.type === "taskList" ? (g.li.attrs?.checked ? "[x]" : "[ ]") : "-"} ${g.in.text.replace(/\n+/g, "\n  ")}`).join("\n"),
        };
      }
      case "blockquote": { const x = all(n.content, true); return { html: `<div style="margin:${gap};border-left:2px solid ${o.accent};padding:0 0 0 12px">${x.html}</div>`, text: x.text.split("\n").map((l) => `> ${l}`).join("\n") }; }
      case "horizontalRule": return { html: `<div style="margin:${last ? "0" : "4px 0 18px"};height:1px;line-height:1px;font-size:1px;background:${C.edge}">&nbsp;</div>`, text: "---" };
      case "noteImage": {
        const src = o.pictures[String(n.attrs?.fileId)], alt = String(n.attrs?.alt ?? "");
        return src ? { html: `<img src="${esc(src)}" alt="${esc(alt)}" width="520" style="display:block;margin:${gap};width:100%;max-width:520px;height:auto;border:0;border-radius:12px">`, text: alt ? `[${alt}]` : "" } : { html: "", text: "" };
      }
      default: return { html: "", text: "" };
    }
  };
  const all = (nodes: Node[] | undefined, tight = false): { html: string; text: string } => {
    const list = nodes ?? [], out = list.map((n, i) => one(n, i === list.length - 1));
    return { html: out.map((x) => x.html).join(""), text: out.map((x) => x.text).filter(Boolean).join(tight ? "\n" : "\n\n") };
  };
  return all((JSON.parse(body) as Node).content);
}

/** The whole email to one person. `stop`: their own unsubscribe link. The footer carries what US law asks of a
 *  marketing email (CAN-SPAM): that it is one, who sent it, a postal address, and a way to stop. */
export function blastMail(brand: MailBrand, letter: Letter, to: { name?: string | null; stop: string }, pictures: Record<string, string>): { subject: string; html: string; text: string } {
  const body = letterBody(letter.body, { name: to.name, accent: brand.accent, pictures });
  const href = letter.button ? safeHref(letter.button.url) : null;
  const blocks: Block[] = [{ t: "rich", ...body }, ...(letter.button && href ? [{ t: "button", label: letter.button.label, href } as Block] : [])];
  const footer: Block[] = [
    { t: "small", text: `This is a marketing email from ${brand.footerName}. You're getting it because you asked to hear from us.` },
    { t: "small", text: "Don't want these?", link: { label: "Unsubscribe", href: to.stop } },
    ...(brand.address ? [{ t: "small", text: `${brand.name}, ${brand.address}` } as Block] : []),
    ...(!brand.noPoweredBy ? [{ t: "small", text: "Powered by WranglerPortal" } as Block] : []),
  ];
  const subject = fill(letter.subject, to.name).replace(/[\r\n]+/g, " ").trim();
  return { subject, ...renderMail(brand, blocks, { preheader: fill(letter.preview, to.name) || undefined, footer }) };
}
