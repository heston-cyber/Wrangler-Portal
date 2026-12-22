// Flow's ready-made step lists, to begin from and change. days: how long before it goes up a step is due.
export type Step = { id: string; title: string; note?: string; days?: number };
export const newStep = (title = "", days?: number, note?: string): Step => ({ id: crypto.randomUUID().slice(0, 12), title, ...(note ? { note } : {}), ...(days !== undefined ? { days } : {}) });

export const STARTERS: { name: string; steps: Step[] }[] = [
  { name: "Video post", steps: [newStep("Script", 10, "The first line, what happens, and how it ends."), newStep("Shoot", 7), newStep("Edit", 3), newStep("Caption", 1, "The words, the hashtags and the cover frame.")] },
  { name: "Photo post", steps: [newStep("Pick the photos", 4), newStep("Color and crop", 2), newStep("Caption", 1)] },
  { name: "Article and post", steps: [newStep("Outline", 10), newStep("Write it in the Journal", 7), newStep("Edit and add pictures", 4), newStep("Put it on the website", 1), newStep("Caption", 1)] },
];

/** "Fri, Jan 2" (with the year when it isn't this one). */
export function dayText(day: string): string {
  const d = new Date(`${day}T12:00:00Z`), year = d.getUTCFullYear() !== new Date().getFullYear();
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });
}
