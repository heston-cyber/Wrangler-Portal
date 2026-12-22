// WP Notes (M1): how the Notes page sorts and groups its list. No React here, so the tests can read it.
import { safeHref } from "../../convex/lib/noteBody";

export type NoteRow = {
  _id: string; title: string; snippet: string; private: boolean; pinned: boolean; folder: string | null; tags: string[]; mine: boolean; by: string; updatedAt: number; files: number;
  client: { _id: string; name: string } | null; project: { _id: string; name: string } | null;
};
/** What the list shows: everything, one side of the private/team split, one folder, or one tag. */
export type NoteView = { by: "all" } | { by: "private" } | { by: "team" } | { by: "folder"; name: string } | { by: "tag"; name: string };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
export function inView(n: NoteRow, v: NoteView): boolean {
  if (v.by === "private") return n.private;
  if (v.by === "team") return !n.private;
  if (v.by === "folder") return !!n.folder && same(n.folder, v.name);
  if (v.by === "tag") return n.tags.some((t) => same(t, v.name));
  return true;
}
export const viewName = (v: NoteView): string => (v.by === "all" ? "All notes" : v.by === "private" ? "Only me" : v.by === "team" ? "Team" : v.by === "folder" ? v.name : `#${v.name}`);

/** The words used as folders or tags, once each whatever their capitals, in order. */
export function uniqueNames(names: (string | null)[]): string[] {
  const out = new Map<string, string>();
  for (const n of names) if (n && !out.has(n.toLowerCase())) out.set(n.toLowerCase(), n);
  return [...out.values()].sort((a, b) => a.localeCompare(b));
}

/** Pinned first, then the rest; last changed first in each. A search keeps the server's order (best match first). */
export function sections(notes: NoteRow[], v: NoteView, searching: boolean): { label: string | null; notes: NoteRow[] }[] {
  const shown = notes.filter((n) => inView(n, v));
  if (searching) return shown.length ? [{ label: null, notes: shown }] : [];
  const byDate = [...shown].sort((a, b) => b.updatedAt - a.updatedAt);
  const pinned = byDate.filter((n) => n.pinned), rest = byDate.filter((n) => !n.pinned);
  return [...(pinned.length ? [{ label: "Pinned", notes: pinned }] : []), ...(rest.length ? [{ label: pinned.length ? "Notes" : null, notes: rest }] : [])];
}

/** "3:40 PM" today, "Dec 21" this year, "Dec 21, 2025" before that. */
export function changedAt(ms: number, now = Date.now()): string {
  const d = new Date(ms), n = new Date(now);
  if (d.toDateString() === n.toDateString()) return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(d.getFullYear() === n.getFullYear() ? {} : { year: "numeric" }) });
}
/** A web or email address someone typed into the link box, made whole ("wranglerportal.com" → "https://…"), or null. */
export function linkFrom(typed: string): string | null {
  const t = typed.trim();
  if (!t || /\s/.test(t)) return null;
  const full = /^(https?:\/\/|mailto:)/i.test(t) ? t : /^[^@/:]+@[^@/:]+\.[^@/:]+$/.test(t) ? `mailto:${t}` : /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(t) ? null : `https://${t}`;
  if (!full) return null;
  if (!safeHref(full)) return null; // the server's own rule: what it wouldn't keep is never offered
  const u = new URL(full);
  return u.protocol === "mailto:" || (!u.username && u.hostname.includes(".")) ? full : null;
}
/** May the editor make this a link? A whole web or email address, or one typed without its start ("wranglerportal.com"). */
export const mayLink = (raw: string): boolean => !!safeHref(raw) || (/^([\w-]+(\.[\w-]+)+([:/?#]|$)|[^\s@/:]+@[^\s@/:]+$)/.test(raw) && !!linkFrom(raw));
