// Phase 9 step 8 (layout and motion test, Dec 6): the few small menus that aren't built on the shared Menu (a guest's
// account menu, a to-do list's options, a delivery photo's options) now close the way every other menu does: on Escape,
// and on a press anywhere outside them.
import { useEffect } from "react";

/** While `open`, Escape calls `close`; so does a press outside anything matching `inside` (a CSS selector), when given. */
export function useDismiss(open: boolean, close: () => void, inside?: string) {
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    const down = (e: MouseEvent) => { if (inside && !(e.target as HTMLElement | null)?.closest?.(inside)) close(); };
    window.addEventListener("keydown", key);
    if (inside) document.addEventListener("mousedown", down);
    return () => { window.removeEventListener("keydown", key); document.removeEventListener("mousedown", down); };
  }, [open, close, inside]);
}
