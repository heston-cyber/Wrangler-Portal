// Phase 9 step 6b: the connector's own wording (its instructions, each tool's description and the guide) was written
// for Wrangler: "Heston", "Wrangler Productions", "Hill Creative LLC". Another business's Claude reads the same
// wording with that business's owner and names in their place. Only the connector's fixed text is reworded; what a
// tool returns (clients, notes, documents) is never touched, and argument names (heston_ok) and the {{sign:heston}}
// marker stay as they are, so nothing a tool accepts changes.
export type Voice = { owner: string | null; business: string; legal: string };

const START = /(^|[.!?:]\s+|\n\s*|["“(]\s*)$/;

export function inVoice(text: string, v: Voice): string {
  const first = v.owner?.trim().split(/\s+/)[0] || null;
  const legalLine = !v.legal || v.legal === v.business ? v.business : v.legal.toLowerCase().includes(v.business.toLowerCase()) ? v.legal : `${v.business} (a DBA of ${v.legal})`;
  return text
    .replace(/Wrangler Productions \(a DBA of Hill Creative LLC\)|Wrangler Productions, a DBA of Hill Creative LLC/g, legalLine)
    .replace(/Hill Creative LLC/g, v.legal || v.business)
    .replace(/Wrangler Productions/g, v.business)
    .replace(/\bHeston Hill\b/g, v.owner?.trim() || "the owner")
    .replace(/\bHeston\b/g, (_m, at: number, all: string) => first ?? (START.test(all.slice(0, at)) ? "The owner" : "the owner"));
}

/** A tool's input schema with only its wording reworded (description and title); names, enums and required lists stay exact. */
export function schemaInVoice<T>(x: T, v: Voice): T {
  if (Array.isArray(x)) return x.map((y) => schemaInVoice(y, v)) as unknown as T;
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x as Record<string, unknown>).map(([k, y]) => [k, (k === "description" || k === "title") && typeof y === "string" ? inVoice(y, v) : schemaInVoice(y, v)])) as T;
  return x;
}

/** The same rewording through every string of a JSON value (the guide's answer, which is all fixed wording). */
export function deepInVoice<T>(x: T, v: Voice): T {
  if (typeof x === "string") return inVoice(x, v) as unknown as T;
  if (Array.isArray(x)) return x.map((y) => deepInVoice(y, v)) as unknown as T;
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x as Record<string, unknown>).map(([k, y]) => [k, deepInVoice(y, v)])) as T;
  return x;
}
