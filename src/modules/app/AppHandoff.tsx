// App build N2 (Dec 17): the page the iPhone app opens in its web view: /app-handoff#to=<path>, with the one-time code in
// window.wranglerApp.handoff (Fable re-check L1: never in the address).
// It signs in with the code (the "app-handoff" provider: the server makes this page's session already tied to the app's,
// so the app can end it when it signs out), turns on in-app page mode and goes to <path>. Proved in N1 (apps repo
// practice/handoff.patch). Only inside the apps (Fable review M1): in an ordinary browser a code someone sent would sign
// that browser in as them, so it does nothing there.
import { useEffect, useRef, useState } from "react";
import { useConvexAuth } from "convex/react";
import { useAuthActions } from "@convex-dev/auth/react";
import { handoffCode, inAppShell, safeAppPath, setInApp } from "../../lib/inApp";

export const HANDOFF_FAILED = "This page couldn't be opened. Go back and open it again.";

export function AppHandoff() {
  const { signIn, signOut } = useAuthActions();
  const { isAuthenticated } = useConvexAuth();
  const signedIn = useRef(false);
  useEffect(() => { signedIn.current = isAuthenticated; }, [isAuthenticated]);
  const [failed, setFailed] = useState(false);
  const once = useRef(false);
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    const h = new URLSearchParams(location.hash.slice(1));
    const code = handoffCode(), to = safeAppPath(h.get("to")); // the code from the app itself, not the address
    history.replaceState(null, "", "/app-handoff"); // the code leaves the address bar and the history at once
    setInApp(); // inside the app whatever happens: the failure page has no portal menu either
    (async () => {
      try {
        if (!inAppShell() || !code) throw new Error("not in the app");
        signedIn.current = false; // an older sign-in in this web view must not count as the new one
        await signIn("app-handoff", { code });
        // signIn returns before the connection carries the new login: wait for it before showing the page.
        for (let i = 0; i < 100 && !signedIn.current; i++) await new Promise((r) => setTimeout(r, 100));
        if (!signedIn.current) { await signOut().catch(() => undefined); throw new Error("not signed in"); }
        history.replaceState(null, "", to); // the page replaces the hand-off address: Back goes to the app, not here
        window.dispatchEvent(new Event("wr:navigate"));
      } catch {
        if (inAppShell()) await signOut().catch(() => undefined); // Fable re-check L6: no older login stays in the web view
        setFailed(true);
      }
    })();
  }, [signIn, signOut]);
  return (
    <div className="signin"><span className="label" role={failed ? "alert" : "status"}>{failed ? HANDOFF_FAILED : "Opening…"}</span></div>
  );
}
