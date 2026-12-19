// C-051..C-053 (Dec 19, the Manager round): to-do list items' fields beyond text, done and date, and the checks that
// keep them small. Shared by work.ts (the website's lists) and lists.ts (the app's lists).
import { v } from "convex/values";
import { TIME } from "./tasks";

export const MAX_ITEMS = 300;
export const ITEM_EXTRAS = {
  time: v.optional(v.string()), note: v.optional(v.string()), flagged: v.optional(v.boolean()), urgent: v.optional(v.boolean()),
  tags: v.optional(v.array(v.string())), section: v.optional(v.string()), doneAt: v.optional(v.number()),
};
export type ItemExtras = { time?: string; note?: string; flagged?: boolean; urgent?: boolean; tags?: string[]; section?: string; doneAt?: number };

export const cleanTag = (t: string) => t.replace(/^#+/, "").replace(/\s+/g, "-").trim().slice(0, 30);
export function cleanTags(tags: string[] | undefined): string[] | undefined {
  if (!tags) return undefined;
  const out = [...new Set(tags.map(cleanTag).filter(Boolean))].slice(0, 10);
  return out.length ? out : undefined;
}
/** The extra fields, checked and trimmed (anything wrong is dropped, not refused: old pages send what they got). */
export function cleanExtras(i: ItemExtras): ItemExtras {
  const note = (i.note ?? "").replace(/\r\n?/g, "\n").trim().slice(0, 2000);
  const tags = cleanTags(i.tags);
  const section = (i.section ?? "").trim().slice(0, 40);
  return {
    ...(i.time && TIME.test(i.time) ? { time: i.time } : {}), ...(note ? { note } : {}), ...(i.flagged ? { flagged: true } : {}), ...(i.urgent ? { urgent: true } : {}),
    ...(tags ? { tags } : {}), ...(section ? { section } : {}), ...(typeof i.doneAt === "number" && Number.isFinite(i.doneAt) ? { doneAt: i.doneAt } : {}),
  };
}

/** Groceries (C-052 list type): the store section an item most likely belongs to, by its words. */
const AISLES: Array<[string, RegExp]> = [
  ["Produce", /\b(apple|banana|berr(y|ies)|lettuce|spinach|kale|tomato|onion|garlic|potato|carrot|pepper|avocado|lemon|lime|orange|grape|cucumber|celery|broccoli|mushroom|herb|cilantro|parsley|fruit|veg|salad)s?\b/i],
  ["Dairy & eggs", /\b(milk|cheese|butter|yogurt|yoghurt|cream|egg|eggs)\b/i],
  ["Meat & seafood", /\b(chicken|beef|pork|turkey|bacon|sausage|steak|ham|fish|salmon|tuna|shrimp|meat)\b/i],
  ["Bakery", /\b(bread|bagel|bun|roll|tortilla|muffin|croissant|cake)s?\b/i],
  ["Frozen", /\b(frozen|ice cream|pizza)\b/i],
  ["Pantry", /\b(rice|pasta|flour|sugar|salt|oil|vinegar|sauce|beans|cereal|oats|soup|spice|coffee|tea|honey|peanut butter|jam|snack|chips|crackers|nuts)\b/i],
  ["Drinks", /\b(water|juice|soda|beer|wine|sparkling|kombucha)\b/i],
  ["Household", /\b(paper towel|toilet paper|soap|detergent|trash bag|foil|wrap|sponge|cleaner|batteries|bulb)s?\b/i],
  ["Personal care", /\b(shampoo|conditioner|toothpaste|toothbrush|deodorant|lotion|razor|floss|vitamin)s?\b/i],
];
export const aisleOf = (text: string) => AISLES.find(([, re]) => re.test(text))?.[0] ?? "Other";
