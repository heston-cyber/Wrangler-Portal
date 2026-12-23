// Screenshot harness only: sample recipes and LUTs (C-166). The LUTs are worked out here, nobody's own.
import { PLAIN } from "../src/lib/look/recipe";
const cube = (title: string, f: (r: number, g: number, b: number) => number[]) => {
  const n = 17, rows = [`TITLE "${title}"`, `LUT_3D_SIZE ${n}`];
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) rows.push(f(r / (n - 1), g / (n - 1), b / (n - 1)).map((v) => Math.min(1, Math.max(0, v)).toFixed(5)).join(" "));
  return URL.createObjectURL(new Blob([rows.join("\n")]));
};
const warm = cube("Warm print", (r, g, b) => [r * 1.08 + 0.02, g, b * 0.82 + 0.04]), night = cube("Night drive", (r, g, b) => [r * 0.8, g * 0.92 + 0.02, b * 1.05 + 0.06]);
const lut = (id: string, name: string, url: string, size: number, mine: boolean) => ({ id, name, made: null as string | null, points: 33, size, at: 1_766_400_000_000, url, by: mine ? "Heston" : "Kai", changedBy: mine ? "Heston" : "Kai", mine });
let luts = [lut("lut-warm0001", "Warm print", warm, 1_020_000, true), lut("lut-night001", "Night drive", night, 7_400_000, false)];
const row = (id: string, name: string, star: boolean, recipe: object) => ({ id, name, star, at: 1_766_400_000_000, recipe: JSON.stringify({ ...PLAIN, ...recipe }), by: "Heston", changedBy: "Heston", mine: true });
let recipes = [
  row("rx-diner0001", "Diner at dusk", true, { lut: "lut-warm0001", log: "709", mix: 80, vignette: 35, grain: 20 }), row("rx-roof00001", "Roof, golden", false, { own: "homestead", warm: 18, curve: [4, 26, 54, 80, 98] }),
  row("rx-night0001", "Night plates", false, { lut: "lut-night001", log: "709", ev: 0.4 }), row("rx-plain0001", "Soft print", false, { curve: [8, 28, 52, 74, 93], tint: 6 }), row("rx-gone00001", "Old show look", false, { lut: "lut-gone0001", log: "709" }),
];
export const looksQuery = (name: string) => (name === "looks:list" ? { place: null, recipes, luts } : null);
export function looksMutation(name: string, a: { id: string; name?: string; recipe?: string; on?: boolean; made?: string | null }) {
  if (name === "looks:saveRecipe") { const was = recipes.find((r) => r.id === a.id); recipes = [{ ...(was ?? row(a.id, "", false, {})), name: a.name ?? was?.name ?? "", recipe: a.recipe ?? was?.recipe ?? "{}", at: Date.now() }, ...recipes.filter((r) => r.id !== a.id)]; return { id: a.id, kept: true }; }
  if (name === "looks:starRecipe") recipes = recipes.map((r) => (r.id === a.id ? { ...r, star: !!a.on } : r));
  if (name === "looks:removeRecipe") recipes = recipes.filter((r) => r.id !== a.id);
  if (name === "looks:changeLut") luts = luts.map((l) => (l.id === a.id ? { ...l, name: a.name ?? l.name, made: a.made !== undefined ? a.made : l.made } : l));
  if (name === "looks:removeLut") luts = luts.filter((l) => l.id !== a.id);
  return { id: a.id, kept: true };
}
