// MT4 (Heston, Dec 22): names a business can't take, because its clients would think it's us: WranglerPortal, Wrangler
// Productions and Hill Creative, however they're spelled (spacing, marks, lookalike letters and digits don't get around it).
import { nameKey } from "./names";

export function takenName(name: string): boolean {
  const k = nameKey(name.normalize("NFKD").replace(/\p{M}/gu, "")).replace(/0/g, "o").replace(/[1|!]/g, "l").replace(/3/g, "e").replace(/[^a-z0-9]+/g, "");
  return k === "wp" || /wranglerp(ortal|roduction)/.test(k) || ["wrangler", "wranglers", "hillcreative", "hillcreativellc"].includes(k);
}
export const TAKEN = "That name is too close to ours. Use your own business's name.";
