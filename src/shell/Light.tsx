// Phase 9 (new look): there is no background scene or WebGL glass any more. The page is a flat white or #191919 ground.
// This stays as an empty component until the glass code (src/lib/glass.ts) is deleted in the sweep.
export function Light({ className }: { className: string; src: string }) {
  return <div className={className} aria-hidden />;
}
