// Marketing: the small pieces with no React in them, so the tests can read them (marketingLib.test.ts).

/** The Clip button: a bookmark that opens Ideas with the page someone is on filled in. Nothing is sent or saved until
 *  they press Save there. */
export const clipCode = (origin: string): string =>
  `javascript:(()=>{const q=encodeURIComponent,s=String(getSelection()||"").slice(0,1500);window.open(${JSON.stringify(origin)}+"/marketing/ideas?clip="+q(location.href)+"&t="+q(document.title.slice(0,200))+"&x="+q(s),"_blank","noopener")})()`;

/** What the Clip button passed along, or null when the page was opened the usual way. */
export function clipped(params: URLSearchParams): { title: string; text: string; link: string } | null {
  const link = params.get("clip");
  if (link === null) return null;
  return { title: (params.get("t") ?? "").trim().slice(0, 200), text: (params.get("x") ?? "").trim().slice(0, 1500), link: /^https?:\/\//i.test(link) ? link.slice(0, 2000) : "" };
}

/** Could the server take this as a web page's address (convex/lib/mkt.ts webLink)? */
export const looksLikeLink = (raw: string): boolean => {
  const t = raw.trim();
  if (!t || /\s/.test(t) || (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(t) && !/^https?:\/\//i.test(t))) return false;
  try { return /\.[^.]/.test(new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`).hostname); } catch { return false; }
};

export const hostOf = (url: string): string => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };

export const QUESTIONS = [
  ["audience", "Who it's for", "Parents of high-school athletes in Oklahoma"],
  ["feel", "How it should feel", "Unhurried, close, a little nostalgic"],
  ["look", "How it looks", "Natural light, 35 mm, grain, no drone"],
  ["voice", "How it talks", "Short sentences. First names. No hype."],
  ["always", "Always", "A real person's voice in the first five seconds"],
  ["never", "Never", "Stock music, lower thirds, slow-motion handshakes"],
] as const;
export type Answers = Partial<Record<(typeof QUESTIONS)[number][0], string>>;

/** A creative kit as plain words: to paste in an email, a brief, or an AI writing tool. */
export function briefOf(k: { name: string; answers: Answers; colors: { hex: string; name?: string }[]; lines: string[]; links: { url: string; label: string }[]; ideas: { name: string; text: string; link: string | null }[]; brand: { name: string; tone: string[]; colors: { hex: string; name?: string }[]; fonts: { heading?: string; body?: string } } | null }): string {
  const out = [`Creative kit: ${k.name}`], color = (c: { hex: string; name?: string }) => (c.name ? `${c.name} ${c.hex}` : c.hex);
  const add = (head: string, body: string[]) => { if (body.length) out.push(`${head}\n${body.join("\n")}`); };
  for (const [key, label] of QUESTIONS) add(label, k.answers[key]?.trim() ? [k.answers[key]!.trim()] : []);
  add("Colours", k.colors.map((c) => `- ${color(c)}`));
  add("Lines and words", k.lines.map((l) => `- ${l}`));
  add("Ideas", k.ideas.map((i) => `- ${[i.name, i.text && i.text !== i.name ? i.text.replace(/\s+/g, " ") : "", i.link ?? ""].filter(Boolean).join(": ")}`));
  add("References", k.links.map((l) => `- ${l.label}: ${l.url}`));
  if (k.brand) add(`Brand: ${k.brand.name}`, [k.brand.tone.length ? `Tone: ${k.brand.tone.join(", ")}` : "", k.brand.colors.length ? `Colours: ${k.brand.colors.map(color).join(", ")}` : "", k.brand.fonts.heading ? `Headings: ${k.brand.fonts.heading}` : "", k.brand.fonts.body ? `Body: ${k.brand.fonts.body}` : ""].filter(Boolean));
  return out.join("\n\n");
}
