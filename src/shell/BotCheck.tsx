// MT4 (Heston, Dec 22): "I'm not a robot" on the two pages anyone can open (Request an invite, Create your account).
// Cloudflare Turnstile: most people never have to click anything. The server checks each answer once (convex/lib/turnstile.ts).
import { useEffect, useRef, useState } from "react";

type Turnstile = { render: (el: HTMLElement, o: Record<string, unknown>) => string; reset: (id: string) => void; remove: (id: string) => void };
const SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let loading: Promise<Turnstile> | null = null;
const w = () => window as unknown as { turnstile?: Turnstile };
function load(): Promise<Turnstile> {
  if (w().turnstile) return Promise.resolve(w().turnstile!);
  loading ??= new Promise<Turnstile>((done, fail) => {
    const s = document.createElement("script");
    s.src = SRC; s.async = true;
    s.onload = () => (w().turnstile ? done(w().turnstile!) : fail(new Error("no turnstile")));
    s.onerror = () => { s.remove(); loading = null; fail(new Error("no turnstile")); };
    document.head.appendChild(s);
  });
  return loading;
}

/** `again`: change it after a try, for a fresh answer (each one works once). */
export function BotCheck({ siteKey, action, onToken, again }: { siteKey: string; action: "request" | "create"; onToken: (t: string | null) => void; again: number }) {
  const box = useRef<HTMLDivElement>(null), id = useRef<string | null>(null), tell = useRef(onToken);
  tell.current = onToken;
  const [failed, setFailed] = useState(false), [tries, setTries] = useState(0);
  useEffect(() => {
    let gone = false;
    setFailed(false);
    load().then((t) => {
      if (gone || !box.current) return;
      id.current = t.render(box.current, {
        sitekey: siteKey, action, size: "flexible", theme: document.documentElement.dataset.theme === "dark" ? "dark" : "light",
        callback: (x: string) => tell.current(x), "expired-callback": () => tell.current(null), "error-callback": () => { tell.current(null); setFailed(true); return true; },
      });
    }, () => { if (!gone) setFailed(true); });
    return () => { gone = true; if (id.current) { try { w().turnstile?.remove(id.current); } catch { /* already gone */ } id.current = null; } };
  }, [siteKey, action, tries]);
  useEffect(() => { if (again && id.current) { tell.current(null); w().turnstile?.reset(id.current); } }, [again]);
  return (
    <div className="wp-botcheck">
      <div ref={box} />
      {failed && <p className="wp-small secondary" role="status">The check that you're a person didn't load. <button type="button" className="linkbtn" onClick={() => setTries((n) => n + 1)}>Try again</button></p>}
    </div>
  );
}
