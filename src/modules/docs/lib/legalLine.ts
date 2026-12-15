/** The line that names who a document is from: the legal name alone when it already contains the name
 *  ("Wrangler Productions, a DBA of Hill Creative LLC"), "name, a DBA of legal" otherwise (same rule as the emails' footer). */
export function legalLine(name?: string | null, legal?: string | null): string {
  const n = (name ?? "").trim(), l = (legal ?? "").trim();
  if (!l) return n;
  if (!n || l.toLowerCase().includes(n.toLowerCase())) return l;
  return `${n}, a DBA of ${l}`;
}
