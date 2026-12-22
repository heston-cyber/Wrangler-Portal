// Threads: reading a pasted list of people. No server in here: the page shows what it found before anything is saved,
// and the server checks every address again with the same rule.

export type Person = { email: string; name: string };
/** One plain address. Letters outside a-z aren't taken: the email service refuses the whole group for one of them. */
export const okEmail = (e: string) => e.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/i.test(e) && !/^\.|\.\.|\.@/.test(e);

/** Reads "Maya <maya@x.com>", "maya@x.com, Maya", "Maya, maya@x.com" (also with tabs or semicolons, as a spreadsheet
 *  pastes them) and several addresses on one line. Lines with something in them but no address come back as `bad`. */
export function readPeople(text: string): { people: Person[]; bad: string[] } {
  const seen = new Map<string, Person>(), bad: string[] = [];
  const clean = (s: string) => s.replace(/["<>()]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cells = line.split(/[,;\t]/).map((c) => c.trim()).filter(Boolean);
    const found = cells.map((c) => ({ c, email: (c.match(/[^\s<>()"]+@[^\s<>()"]+/) ?? [])[0]?.replace(/^mailto:/i, "").toLowerCase() ?? "" }));
    const good = found.filter((f) => okEmail(f.email));
    if (!good.length) { if (!/^\W*(e-?mail|name|first)/i.test(line)) bad.push(line.trim().slice(0, 120)); continue; }
    for (const f of found) if (f.email && !okEmail(f.email)) bad.push(f.c.slice(0, 120));
    const beside = good.length === 1 ? clean(found.filter((f) => !f.email && !/\d{3}/.test(f.c)).slice(0, 2).map((f) => f.c).join(" ")) : "";
    for (const f of good) {
      const own = clean(f.c.replace(/[^\s<>()"]+@[^\s<>()"]+/, ""));
      const was = seen.get(f.email);
      if (!was) seen.set(f.email, { email: f.email, name: own || beside });
      else if (!was.name) was.name = own || beside;
    }
  }
  return { people: [...seen.values()], bad };
}
