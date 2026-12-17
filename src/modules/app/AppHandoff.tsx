// App build N2 (Dec 17): the page the iPhone or Mac app opens in its web view: /app-handoff#code=<one-time code>&to=<path>.
// It signs in with the code (the "app-handoff" provider), ties the new web session to the app's session (so the app can
// end it when it signs out), turns on in-app page mode and goes to <path>. Proved in N1 (apps repo practice/handoff.patch).
import { useEffect, useRef, useState } from "react";
import { useConvexAuth, useMutation } from "convex/react";
import { useAuthActions } from "@convex-dev/auth/react";
import { api } from "../../../convex/_generated/api";
import { safeAppPath, setInApp } from "../../lib/inApp";

export const HANDOFF_FAILED = "This page couldn't be opened. Go back and open it again.";

export function AppHandoff() {
  const { signIn, signOut } = useAuthActions();
  const { isAuthenticated } = useConvexAuth();
  const signedIn = useRef(false);
  useEffect(() => { signedIn.current = isAuthenticated; }, [isAuthenticated]);
  const attach = useMutation(api.appHandoff.attach);
  const [failed, setFailed] = useState(false);
  const once = useRef(false);
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    const h = new URLSearchParams(location.hash.slice(1));
    const code = h.get("code") ?? "", to = safeAppPath(h.get("to"));
    history.replaceState(null, "", "/app-handoff"); // the code leaves the address bar and the history at once
    setInApp(); // inside the app whatever happens: the failure page has no portal menu either
    (async () => {
      try {
        if (!/^[0-9a-f]{64}$/.test(code)) throw new Error("no code");
        signedIn.current = false; // an older sign-in in this web view must not count as the new one
        await signIn("app-handoff", { code });
        // signIn returns before the connection carries the new login, and a call made then counts as signed out. So wait
        // for it, then tie this session to the app's. Not tied means the app couldn't end it: sign out, show nothing.
        for (let i = 0; i < 100 && !signedIn.current; i++) await new Promise((r) => setTimeout(r, 100));
        if (!signedIn.current || !(await attach({ code }))) { await signOut().catch(() => undefined); throw new Error("not tied"); }
        history.replaceState(null, "", to); // the page replaces the hand-off address: Back goes to the app, not here
        window.dispatchEvent(new Event("wr:navigate"));
      } catch { setFailed(true); }
    })();
  }, [signIn, signOut, attach]);
  return (
    <div className="signin"><span className="label" role={failed ? "alert" : "status"}>{failed ? HANDOFF_FAILED : "Opening…"}</span></div>
  );
}
