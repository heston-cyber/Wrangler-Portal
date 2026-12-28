import { openAppCalendar } from "./inApp";
import { useEffect, useState } from "react";
import { openWith, startHere, type Step } from "./trail";

// A tiny path router (GitHub Pages serves index.html for unknown paths via 404.html).
/** True when the last change of page was the browser's back/forward (a swipe from the edge, the back button): the browser
 *  shows its own slide then, so the portal's doesn't play a second one (Heston, Nov 17: slides on phones too). */
let byBrowser = false;
export const cameBackByBrowser = () => byBrowser;
if (typeof window !== "undefined") window.addEventListener("popstate", () => { byBrowser = true; }); // added first, so it runs before the hooks' own
/** `start`: from the menu, search or an alert, so the breadcrumb starts again (C-201). `via`: pages the click passed through. */
export function navigate(to: string, how?: { start?: boolean; via?: Step[] }) {
  if (to === location.pathname + location.search) { if (how?.start) startHere(); return; }
  if (/^\/marketing\/calendar(\?|$)/.test(to) && openAppCalendar("marketing")) return; // C-174: the iPhone app's own calendar
  byBrowser = false;
  history.pushState(openWith(to, how), "", to);
  window.dispatchEvent(new Event("wr:navigate"));
  window.scrollTo(0, 0);
}

/** An old address that has moved: opens the new one in its place, so Back doesn't land on the old one again. */
export function Moved({ to }: { to: string }) {
  useEffect(() => { history.replaceState(null, "", to); window.dispatchEvent(new Event("wr:navigate")); }, [to]);
  return null;
}

export function useLocation() {
  const [loc, setLoc] = useState(() => ({ path: location.pathname, search: location.search }));
  useEffect(() => {
    const on = () => setLoc({ path: location.pathname, search: location.search });
    window.addEventListener("popstate", on);
    window.addEventListener("wr:navigate", on);
    return () => { window.removeEventListener("popstate", on); window.removeEventListener("wr:navigate", on); };
  }, []);
  return loc;
}

/** A link inside anything marked data-trail-start (the menu, the tab bar, the setup list) starts the breadcrumb again. */
export function linkProps(to: string, via?: Step[]) {
  return {
    href: to,
    onClick: (e: React.MouseEvent) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      navigate(to, { start: !!(e.currentTarget as Element | null)?.closest?.("[data-trail-start]"), via });
    },
  };
}
