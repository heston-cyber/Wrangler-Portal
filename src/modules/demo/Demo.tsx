// D212 (Heston, Dec 4): the demo site (demo.wranglerportal.com, D218). A personal link opens a welcome page with no
// sign-in; the visitor starts as the owner, a client or a vendor of their own copy of the made-up sample business, and
// a demo bar on every page switches sides, starts over and asks for an invite. Wording from the reference frames
// (1111-2534 welcome, 1111-2633 bar, 1112-3677 Start over, 1112-3613 ended, 1112-3922 phone); no design round.
import { useEffect, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { useAuthActions } from "@convex-dev/auth/react";
import { api } from "../../../convex/_generated/api";
import { Button } from "../../ui/wp";
import { Modal } from "../../ui/kit";
import { Icon } from "../../ui/Icon";
import { navigate } from "../../lib/router";

type Side = "owner" | "client" | "vendor";

/** The demo site: its own address, or a build made for it (VITE_DEMO=1). */
export function isDemoSite() {
  return (typeof location !== "undefined" && /^demo\./i.test(location.hostname)) || import.meta.env.VITE_DEMO === "1";
}

const KEY = "wp-demo-token";
const remember = (token: string) => { try { localStorage.setItem(KEY, token); } catch { /* private window: the bar still has it */ } };

const SIDES: Array<{ side: Side; title: string; who: string; body: string }> = [
  { side: "owner", title: "The owner", who: "Casey Morgan, Juniper & Ash Films", body: "Run the business: clients, projects, shoots, cuts, contracts, invoices and vendors." },
  { side: "client", title: "A client", who: "Maya Brooks, Harbor Coffee", body: "Watch a cut and leave notes, sign a contract and pay an invoice." },
  { side: "vendor", title: "A vendor", who: "Jordan Ellis, shooter and editor", body: "Accept a booking, read a briefing and send an invoice." },
];

function Page({ children }: { children: React.ReactNode }) {
  return <main className="demo-page"><div className="demo-card glass">{children}</div></main>;
}

/** /d/<token>: "Hi Sam. Have a look around." */
export function DemoWelcome({ token }: { token: string }) {
  const w = useQuery(api.demo.welcome, { token });
  const { signIn } = useAuthActions();
  const [busy, setBusy] = useState<Side | null>(null), [err, setErr] = useState<string | null>(null);
  if (w === undefined) return <Page><p className="wp-body secondary">Opening…</p></Page>;
  if (w.state !== "open") return <DemoEnded missing={w.state === "missing"} />;
  const start = async (side: Side) => {
    setBusy(side); setErr(null);
    try { await signIn("demo", { token, side }); remember(token); navigate("/"); }
    catch (e) { setErr(String((e as { data?: string }).data ?? "That didn't work. Try again in a moment.")); setBusy(null); }
  };
  return (
    <Page>
      <span className="wp-eyebrow">WranglerPortal demo</span>
      <h1 className="wp-h2">Hi {w.name}. Have a look around.</h1>
      <p className="wp-body">This is Juniper &amp; Ash Films, a made-up video business, in its own portal. Click anything and change anything. Nothing is sent to anyone, and nothing here is real.</p>
      <p className="wp-small secondary">Start as:</p>
      <div className="demo-sides">
        {SIDES.map((s) => (
          <button key={s.side} type="button" className="demo-side" onClick={() => void start(s.side)} disabled={!!busy}>
            <b>{s.title}</b><span className="wp-small">{s.who}</span><span className="wp-small secondary">{s.body}</span>
            <span className="demo-go">{busy === s.side ? "Opening…" : <>Start <Icon name="arrow-right" size={14} /></>}</span>
          </button>
        ))}
      </div>
      {err && <p className="error" role="alert">{err}</p>}
      <p className="wp-small secondary">You can switch sides any time from the bar at the top. Your copy stays as you leave it until the link ends; Start over puts it back.</p>
      <p className="wp-small secondary">Sample film: <i>Tears of Steel</i>, © Blender Foundation, mango.blender.org, CC BY 3.0. Every person and business here is made up.</p>
    </Page>
  );
}

/** 1112-3613: after End now or day 14, or a link that never existed. */
export function DemoEnded({ missing }: { missing?: boolean }) {
  return (
    <Page>
      <span className="wp-eyebrow">WranglerPortal demo</span>
      <h1 className="wp-h2">{missing ? "This link doesn't go anywhere." : "This demo has ended."}</h1>
      <p className="wp-body">Want another look? Ask Heston for a new link.</p>
    </Page>
  );
}

/** The demo site with nobody signed in (an ended link signs them out): open your link again. */
export function DemoSignedOut() {
  let token: string | null = null;
  try { token = localStorage.getItem(KEY); } catch { /* none */ }
  const w = useQuery(api.demo.welcome, token ? { token } : "skip");
  if (token && w === undefined) return <Page><p className="wp-body secondary">Opening…</p></Page>;
  if (token && w?.state === "open") return <DemoWelcome token={token} />;
  return <DemoEnded missing={!token} />;
}

/** The demo bar, on every page of the demo site (desktop: a capsule at the top; phone: compact, the rest under ⋯). */
export function DemoBar() {
  const me = useQuery(api.demo.me, {});
  const ready = useQuery(api.demo.ready, {});
  const { signIn } = useAuthActions();
  const startOver = useMutation(api.demo.startOver);
  const ask = useMutation(api.demo.askInvite);
  const [confirm, setConfirm] = useState(false), [more, setMore] = useState(false), [msg, setMsg] = useState<string | null>(null);
  const [switching, setSwitching] = useState<Side | null>(null);
  // "Done. In the demo, nothing is sent. In your own portal, this would …" (1111-3063): each send's notice, newest first.
  const [since] = useState(() => Date.now() - 5_000);
  const notes = useQuery(api.demo.notices, { since });
  const [seen, setSeen] = useState<string[]>([]);
  const note = (notes ?? []).find((n) => !seen.includes(n.id));
  useEffect(() => { if (!note) return; const t = setTimeout(() => setSeen((x) => [...x, note.id]), 12_000); return () => clearTimeout(t); }, [note?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (me?.token) remember(me.token); }, [me?.token]);
  useEffect(() => { if (!msg) return; const t = setTimeout(() => setMsg(null), 6000); return () => clearTimeout(t); }, [msg]);
  if (ready?.ended || me?.ended) return <div className="demo-cover"><DemoEnded /></div>;
  if (ready && !ready.ready) return <div className="demo-cover"><Page><p className="wp-body">Setting up a fresh copy…</p></Page></div>;
  if (!me) return null;
  const go = async (side: Side) => {
    if (side === me.side) return;
    setSwitching(side); setMore(false);
    try { await signIn("demo", { token: me.token, side }); navigate("/"); } catch { setMsg("That didn't work. Try again."); }
    setSwitching(null);
  };
  const invite = async () => { setMore(false); await ask({}); setMsg("Thanks. Heston will be in touch about your own portal."); };
  return (
    <>
      <div className="demo-bar glass" role="region" aria-label="Demo">
        <span className="demo-chip">DEMO</span>
        <span className="demo-line wp-small">Nothing is sent<span className="demo-wide"> to anyone</span></span>
        <div className="demo-switch" role="group" aria-label="See it as">
          <span className="demo-wide wp-small secondary">See it as</span>
          {(["owner", "client", "vendor"] as const).map((s) => (
            <button key={s} type="button" className="demo-seg" aria-pressed={me.side === s} onClick={() => void go(s)} title={me.names[s]}>
              {switching === s ? "…" : s === "owner" ? "Owner" : s === "client" ? "Client" : "Vendor"}
            </button>
          ))}
        </div>
        <span className="demo-wide demo-acts">
          <button type="button" className="linkbtn" onClick={() => setConfirm(true)}>Start over</button>
          <button type="button" className="linkbtn demo-ask" onClick={() => void invite()} disabled={me.asked}>{me.asked ? "Invite asked for" : "Want your own? Request an invite"}</button>
        </span>
        <button type="button" className="icon-btn demo-narrow" aria-label="More" aria-expanded={more} onClick={() => setMore((m) => !m)}><Icon name="more" size={16} /></button>
        {more && (
          <div className="demo-more glass" role="menu">
            <button type="button" role="menuitem" onClick={() => { setMore(false); setConfirm(true); }}>Start over</button>
            <button type="button" role="menuitem" onClick={() => void invite()} disabled={me.asked}>{me.asked ? "Invite asked for" : "Want your own? Request an invite"}</button>
          </div>
        )}
      </div>
      {msg && <div className="demo-toast glass" role="status">{msg}</div>}
      {!msg && note && (
        <div className="demo-toast glass" role="status">
          <b>Done.</b> In the demo, nothing is sent. In your own portal, this would {note.text}.
          {note.see && note.see !== me.side && <button type="button" className="linkbtn" onClick={() => { setSeen((x) => [...x, note.id]); void go(note.see as Side); }}>See what {note.seeName} sees ›</button>}
          <button type="button" className="linkbtn" onClick={() => setSeen((x) => [...x, note.id])}>OK</button>
        </div>
      )}
      {confirm && (
        <Modal onClose={() => setConfirm(false)} label="Start over" width={460}>
          <div className="crm-dialog">
            <div className="dhead"><div><span className="wp-eyebrow">Demo</span><h2 className="headline">Start over?</h2>
              <p className="caption">Your copy goes back to the start: anything you changed or made is cleared. Your link keeps working.</p></div>
              <button type="button" className="icon-btn" onClick={() => setConfirm(false)} aria-label="Close"><Icon name="close" size={18} /></button></div>
            <div className="dfoot"><button type="button" className="btn ghost" onClick={() => setConfirm(false)}>Keep my changes</button>
              <Button variant="primary" onClick={() => { setConfirm(false); void startOver({}).then(() => navigate("/"), () => setMsg("That didn't work. Try again.")); }}>Start over</Button></div>
          </div>
        </Modal>
      )}
    </>
  );
}
