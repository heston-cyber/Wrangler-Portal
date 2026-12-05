// Wrangler artwork. Phase 1 (Oct 29): the wordmark is the approved Logo component (the business-accent REC dot and
// the WP mark, Figma 02 · Components › Logo); the spark and watermark files stay for the few places that use them.
import { asset } from "../config";
import wpLogo from "../assets/d1/wp-logo.png";

const FILES = {
  spark: "/brand/spark-cream.png",
  watermark: "/brand/spark-watermark.png",
} as const;

/** A business's own logos, for dark and for light pages (either may be missing; one stands in for the other). */
export type OwnLogo = { dark: string | null; light: string | null } | null;

export function BrandImg({ name, className, alt = "", hidden, logo }: { name: "wordmark" | keyof typeof FILES; className?: string; alt?: string; hidden?: boolean; logo?: OwnLogo }) {
  if (name === "wordmark") {
    // Phase 9 step 6b: a public page shows the logo of the business behind it; the WP mark only when it has none.
    const dark = logo?.dark ?? logo?.light, light = logo?.light ?? logo?.dark;
    if (dark && light) {
      return (
        <span className={`wp-logo own${className ? " " + className : ""}`} role={alt ? "img" : undefined} aria-label={alt || undefined} aria-hidden={hidden || !alt || undefined}>
          <img className="on-dark" src={dark} alt="" /><img className="on-light" src={light} alt="" />
        </span>
      );
    }
    return (
      <span className={`wp-logo${className ? " " + className : ""}`} role={alt ? "img" : undefined} aria-label={alt || undefined} aria-hidden={hidden || !alt || undefined}>
        <span className="rec" aria-hidden /><img src={wpLogo} alt="" />
      </span>
    );
  }
  return <img className={className} src={asset(FILES[name])} alt={alt} aria-hidden={hidden || undefined} />;
}
