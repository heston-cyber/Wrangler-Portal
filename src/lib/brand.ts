// Wrangler Portal Phase 1 (Oct 29): each business's look. The approved tokens (styles.css, from the Figma
// Foundations) are the Wrangler theme; another business's accent and background from Business settings override
// the accent family at runtime. Button text on the accent is picked to reach 4.5:1 (lib/color.ts). Wrangler's own
// red keeps the approved exception, so its look doesn't change.
import { useEffect } from "react";
import { shade, textOn } from "../../convex/lib/color";

export type Brand = { name: string; accent: string | null; background: string | null; logoUrl: string | null };

const VARS = ["--accent", "--accent-hover", "--accent-tint", "--accent-ring", "--text-accent", "--on-accent", "--bubble-mine"] as const;

function alpha(hex: string, a: number) {
  const h = hex.replace("#", "");
  const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
  return `rgba(${n(0)}, ${n(2)}, ${n(4)}, ${a})`;
}

/** The CSS variables a brand sets; empty for Wrangler's own theme (no overrides). */
/** Wrangler's own red, old (#FF0000, the saved default) or new: the theme's own #E10600 family, no override (C-024). */
export const THEME_REDS = ["#ff0000", "#e10600"];
export function brandVars(b: Brand | null): Record<string, string> {
  if (!b) return {};
  const out: Record<string, string> = {};
  if (b.accent && !THEME_REDS.includes(b.accent.trim().toLowerCase())) {
    out["--accent"] = b.accent;
    out["--accent-hover"] = shade(b.accent, 0.12);
    out["--accent-tint"] = alpha(b.accent, 0.12);
    out["--accent-ring"] = alpha(b.accent, 0.65);
    out["--text-accent"] = b.accent;
    out["--on-accent"] = textOn(b.accent).text;
    out["--bubble-mine"] = alpha(b.accent, 0.12); // your own messages in Messages, as in the iPhone app
  }
  // Phase 9 (new look): a business's saved background colour no longer repaints the page. The page is white (light) or
  // #191919 (dark) for everyone, and only the accent is the business's own. (Wrangler's saved background is black, which
  // would break the light look.) Reported to Heston; the background field in Business settings is kept but unused.
  return out;
}

/** Applies a business's look to the whole page while mounted. */
export function useBrand(b: Brand | null) {
  useEffect(() => {
    const root = document.documentElement;
    const vars = brandVars(b);
    for (const [k, val] of Object.entries(vars)) root.style.setProperty(k, val);
    return () => { for (const k of VARS) root.style.removeProperty(k); };
  }, [b?.accent, b?.background]);
}
