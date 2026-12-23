// What the Messages pages share: how times and sizes read, who an "@name" means, and where a shared link opens for the
// person looking at it. No React here, so tests/channelsPage.test.tsx checks it directly.

export const MAX_FILES = 10, MAX_BYTES = 25 * 1024 * 1024;
export const hm = (t: number) => new Date(t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
export const dayOf = (t: number) => new Date(t).toDateString();
/** Whole calendar days from `t` to now: 0 today, 1 yesterday. */
const daysAgo = (t: number) => { const a = new Date(t), b = new Date(); return Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 86_400_000); };
export function dayWord(t: number) {
  const n = daysAgo(t), d = new Date(t);
  if (n === 0) return "Today";
  if (n === 1) return "Yesterday";
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) });
}
export function listTime(t: number) {
  const n = daysAgo(t), d = new Date(t);
  if (n <= 0) return hm(t);
  if (n === 1) return "Yesterday";
  return d.toLocaleDateString("en-US", n < 7 ? { weekday: "short" } : { month: "short", day: "numeric" });
}
export const mb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** The files someone picked, added to the ones waiting to go: all of them, or why not. */
export function addFiles(have: File[], more: File[]): { files: File[]; error: string | null } {
  const next = [...have, ...more], big = next.find((f) => f.size > MAX_BYTES);
  if (big) return { files: have, error: `${big.name} is over 25 MB. Share a link to big files instead.` };
  if (next.length > MAX_FILES) return { files: have, error: `Up to ${MAX_FILES} files a message.` };
  return { files: next, error: null };
}

// ---------- names ----------

export type Person = { id: string; name: string; role: string };
export const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;
/** "Maya", "Maya and Alex", "Maya, Alex and 3 others". */
export function nameList(names: string[]) {
  const n = names.map(firstName);
  if (n.length > 3) return `${n.slice(0, 2).join(", ")} and ${n.length - 2} others`;
  return n.length > 1 ? `${n.slice(0, -1).join(", ")} and ${n.at(-1)}` : n[0] ?? "";
}
/** The small line under a person's name: a team role says it's the team's; the rest speak for themselves. */
export const roleWord = (role: string) => (/^(Owner|Client|Crew)$/.test(role) ? role : `${role} · team`);
/** A project channel's name for the business's own people: "Harbor Coffee · Spring spot". A client or crew sees the project. */
export function channelTitle(c: { kind: string; title: string; sub: string }, staff: boolean) {
  return c.kind === "project" && staff && c.sub && !c.title.toLowerCase().startsWith(c.sub.toLowerCase()) ? `${c.sub} · ${c.title}` : c.title;
}

// ---------- mentions ----------

/** What "@…" is written for someone: their first name, or all of it when someone else here shares the first. */
export function mentionName(p: Person, people: Person[]) {
  const first = firstName(p.name);
  return people.some((x) => x.id !== p.id && firstName(x.name).toLowerCase() === first.toLowerCase()) ? p.name : first;
}
const LETTER = /[\p{L}\p{N}_]/u;
/** Web addresses in a message. Their "@" is part of the address ("youtube.com/@name"), never a mention. */
export const URL_IN = /(https?:\/\/[^\s<>"]+[^\s<>"'.,;:!?)\]])/g;
export type Piece = { text: string; id?: string };
/** The message cut into plain words and mentions: "@" at the start of a word, then a name of someone here (the longest
 *  that fits). A name two people share means neither of them. */
export function mentionPieces(text: string, people: Person[]): Piece[] {
  const names = new Map<string, string | null>();
  for (const p of people) for (const n of new Set([p.name, firstName(p.name)].map((x) => x.trim().toLowerCase()))) if (n) names.set(n, names.has(n) ? null : p.id);
  // A full name is that person's even when it's also someone's first name ("Sam" and "Sam Ortiz").
  for (const p of people) { const n = p.name.trim().toLowerCase(); if (people.filter((x) => x.name.trim().toLowerCase() === n).length === 1) names.set(n, p.id); }
  const byLength = [...names.keys()].sort((a, b) => b.length - a.length);
  const low = text.toLowerCase(), out: Piece[] = [];
  const links = [...text.matchAll(URL_IN)].map((m) => [m.index, m.index + m[0].length]);
  let from = 0;
  for (let i = text.indexOf("@"); i >= 0; i = text.indexOf("@", i + 1)) {
    if (i > 0 && (LETTER.test(text[i - 1]) || text[i - 1] === "/")) continue; // an email or web address
    if (links.some(([a, b]) => i > a && i < b)) continue;
    const n = byLength.find((x) => low.startsWith(x, i + 1) && !LETTER.test(text[i + 1 + x.length] ?? ""));
    const id = n && names.get(n);
    if (!n || !id) continue;
    if (i > from) out.push({ text: text.slice(from, i) });
    from = i + 1 + n.length;
    out.push({ text: text.slice(i, from), id });
    i = from - 1;
  }
  if (from < text.length) out.push({ text: text.slice(from) });
  return out;
}
export const mentionedIn = (text: string, people: Person[]) => [...new Set(mentionPieces(text, people).flatMap((p) => (p.id ? [p.id] : [])))];
/** The "@…" being typed at the cursor, or null: where it starts and what's typed so far. */
export function mentionTyped(text: string, cursor: number): { from: number; typed: string } | null {
  const m = /(?:^|[^\p{L}\p{N}_/])@([\p{L}\p{N}_'’-]*(?: [\p{L}\p{N}_'’-]*)?)$/u.exec(text.slice(0, cursor));
  return m ? { from: cursor - m[1].length - 1, typed: m[1].toLowerCase() } : null;
}
/** Whether what's typed after "@" is already someone's name and a space: they're picked, and the picker is done. */
export const mentionDone = (typed: string, people: Person[]) => typed.endsWith(" ") && people.some((p) => typed.trim() === mentionName(p, people).toLowerCase());
export const mentionMatches = (typed: string, people: Person[]) => people.filter((p) => { const n = p.name.toLowerCase(); return n.startsWith(typed) || n.split(/\s+/).some((w) => w.startsWith(typed)); }).slice(0, 6);

// ---------- links to the portal's own pages ----------

export type Side = "owner" | "client" | "vendor";
/** A cut or a delivery is shared by its address on the owner's side. A client opens the same thing on their project's
 *  page or their Delivery, and crew in their Review; each page checks what they may see, as always. */
export function openPath(path: string, side: Side, projectId: string | null): string | null {
  if (side === "owner") return path;
  if (/^\/v\/[^/?]+$/.test(path)) return side === "vendor" ? "/vendor/review" : projectId ? `/projects/${projectId}?tab=videos` : "/review";
  if (/^\/delivery(\/|$)/.test(path)) return side === "client" ? "/delivery" : null;
  return null;
}

/** Text style (C-180, the phone's Aa): *bold*, _italic_ and ~struck~, each around whole words on one line. A star or a line
 *  anywhere else is just that ("5 * 4", "file_name_2"). The app has the same rule (mobile/src/lib/textStyle.ts). */
export type Styled = { text: string; b?: true; i?: true; s?: true };
const STYLE = /(^|[\s([{"'“‘])([*_~])(?=\S)([^\n]*?\S)\2(?=$|[\s)\]}"'”’.,!?;:…])/, WHICH = { "*": "b", _: "i", "~": "s" } as const;
export function styled(text: string, on: Omit<Styled, "text"> = {}, deep = 0): Styled[] {
  const out: Styled[] = [], plain = (t: string) => { if (t) out.push({ text: t, ...on }); };
  for (let rest = text; ;) {
    const m = deep < 3 ? STYLE.exec(rest) : null;
    if (!m) { plain(rest); return out; }
    plain(rest.slice(0, m.index) + m[1]);
    out.push(...styled(m[3], { ...on, [WHICH[m[2] as "*"]]: true }, deep + 1));
    rest = rest.slice(m.index + m[0].length);
  }
}
/** The same words without the marks, where they're only a line in a list. */
export const unstyled = (text: string) => styled(text).map((x) => x.text).join("");
