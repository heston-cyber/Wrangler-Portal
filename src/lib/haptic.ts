// Nov 17 (Heston): a tap of haptic feedback when a hold press opens its menu. Android: the Vibration API.
// iPhone: tested on Heston's phone (12:00): only a real switch his finger taps gives a tap; nothing a page starts does
// (no Vibration API; a switch flipped by the page is silent). So on iPhone the hold's feedback is the press-in only.
// Dec 19 (C-026): inside the iPhone app the page asks the app for the tap (window.wranglerApp.haptic, apps eb5991f).
type Kind = "hold" | "select";
function appTap(kind: Kind): boolean {
  try {
    const w = window as unknown as { wranglerApp?: { v?: number; haptic?: (k: Kind) => void } };
    if (w.wranglerApp?.v === 1 && typeof w.wranglerApp.haptic === "function") { w.wranglerApp.haptic(kind); return true; }
  } catch { /* fall through */ }
  return false;
}
export function hapticHold() {
  if (appTap("hold")) return;
  try { if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") navigator.vibrate(12); } catch { /* none */ }
}
/** A lighter tap as a finger slides onto a menu row (inside the app; a short buzz on Android). */
export function hapticSelect() {
  if (appTap("select")) return;
  try { if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") navigator.vibrate(6); } catch { /* none */ }
}
