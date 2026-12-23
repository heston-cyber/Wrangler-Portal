// Delete my account (Dec 16; read-back approved Dec 16 11:13 PM CT). Figma page "A1 · Apps": the Account row 1314:9683,
// the confirm page for a client 1314:9862, a vendor 1315:10018, a team member 1315:10202, the only owner 1315:10367
// (dark twins 1,900 px below), the done page 1314:10118. Desktop: the same page in one centred column about 560 px wide
// (the designer's note), same order and wording, the red button above "Keep my account", the title in the serif.
// The backend: convex/accountDeletion.ts.
import { useEffect, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { useAuthActions } from "@convex-dev/auth/react";
import { api } from "../../../convex/_generated/api";
import { Icon, type IconName } from "../../ui/Icon";
import { Button } from "../../ui/wp";
import { linkProps, navigate } from "../../lib/router";
import { errText } from "../../lib/errText";
import { TopBar } from "../../shell/Shell";
import { useStepUp } from "../../ui/StepUp";

export const DELETE_PATH = "/settings/delete-account";
export const DONE_PATH = "/account-deleted";
const DONE_KEY = "wp-account-deleted"; // the done page's email and business names (this tab only; cleared on Close)

/** The red row, last on the Account page, below a divider (1314:9683). */
export function DeleteAccountRow() {
  return (
    <a className="acctdel-row" {...linkProps(DELETE_PATH)}>
      <span className="acctdel-row-t"><b>Delete my account</b><span>Removes your sign-in for good.</span></span>
      <Icon name="chevron-right" size={16} />
    </a>
  );
}

type Line = { icon: IconName; text: string };
const and = (xs: string[]) => (xs.length <= 1 ? xs[0] ?? "" : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** What the page says, by kind of login (the frames' words). */
export function linesFor(p: { kind: "client" | "vendor" | "team" | "owner"; label: string; businesses: string[] }): Line[] {
  const first = p.businesses[0] ?? "the business";
  const each = p.businesses.length > 1 ? "each business" : first;
  const out: Line[] = [{ icon: "user-x", text: "Your sign-in, name and phone alerts are removed, on this phone and every other one." }];
  out.push({ icon: "note", text: `Notes, replies and messages you left stay for ${p.businesses.length > 1 ? "each business" : first}, shown as \u201c${p.label}\u201d.` });
  if (p.kind === "vendor") {
    out.push({ icon: "document", text: "Your W-9 and the invoices you sent stay with each business for its tax records." });
    out.push({ icon: "invoice", text: "Deleting your account doesn\u2019t cancel a contract or an unpaid invoice." });
  } else if (p.kind === "team" || p.kind === "owner") {
    out.push({ icon: "folder", text: `Projects, tasks and files you worked on stay with ${each}.` });
  } else {
    out.push({ icon: "document", text: `Signed documents and invoices stay with ${each} for its records, along with its own contact details for you.` });
    out.push({ icon: "invoice", text: "Deleting your account doesn\u2019t cancel a contract or a bill." });
  }
  if (p.businesses.length > 1) out.push({ icon: "briefcase", text: `You use this sign-in with ${and(p.businesses.slice(1))} too. You\u2019ll be removed from ${p.businesses.length > 2 ? "all of them" : "both"}.` });
  out.push({ icon: "alert", text: "This can\u2019t be undone. To use the portal again, you\u2019d need a new invite." });
  return out;
}

function Mark({ icon, tone }: { icon: IconName; tone?: "danger" }) {
  return <span className={`acctdel-mark${tone ? ` ${tone}` : ""}`} aria-hidden><Icon name={icon} size={24} /></span>;
}
function Lines({ lines }: { lines: Line[] }) {
  return <ul className="acctdel-lines">{lines.map((l) => <li key={l.text}><Icon name={l.icon} size={20} /><span>{l.text}</span></li>)}</ul>;
}
const back = () => (history.length > 1 ? history.back() : navigate("/settings"));

/** The confirm page (or, for a business's only owner, "Delete the business instead."). */
export function DeleteAccountPage() {
  return <><TopBar><a href="/settings">Settings</a><span className="here">Delete account</span></TopBar><DeleteAccountBody /></>;
}
function DeleteAccountBody() {
  const p = useQuery(api.accountDeletion.preview, {});
  const del = useStepUp(useMutation(api.accountDeletion.deleteMine));
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (p === undefined) return <div className="acctdel"><div className="acctdel-col" aria-busy="true" /></div>;
  if (p === null) return <div className="acctdel"><div className="acctdel-col"><h1 className="wp-h2 acctdel-title">Not allowed.</h1></div></div>;
  if (p.blocked) {
    const biz = and(p.ownerOf);
    const page: Record<string, { title: string; lines: Line[] }> = {
      admin: { title: "This login can\u2019t be deleted here.", lines: [{ icon: "lock", text: "This is the portal\u2019s admin login, so it can\u2019t be removed from inside the portal." }] },
      demo: { title: "Not in the demo.", lines: [{ icon: "lock", text: "The demo\u2019s sample accounts can\u2019t be deleted." }] },
      onlyOwner: { title: "Delete the business instead.", lines: [
        { icon: "building", text: `You\u2019re the only owner of ${biz || "your business"}, so your account can\u2019t be removed on its own.` },
        { icon: "clock", text: "Delete the business in Settings \u203a Your data. Everything is kept for 60 days in case you change your mind, then removed." },
      ] },
      scheduled: { title: "A business deletion is waiting.", lines: [
        { icon: "clock", text: `You\u2019ve asked to delete ${biz || "a business"}. Cancel that in Settings \u203a Your data first, or wait until it\u2019s done.` },
      ] },
    };
    const x = page[p.blocked] ?? page.admin;
    return (
      <div className="acctdel">
        <div className="acctdel-col">
          <Mark icon="trash" tone="danger" />
          <h1 className="wp-h2 acctdel-title">{x.title}</h1>
          <Lines lines={x.lines} />
          <div className="acctdel-acts">
            {(p.blocked === "onlyOwner" || p.blocked === "scheduled") && <a className="btn primary" {...linkProps("/settings/data")}>Go to Your data</a>}
            <Button onClick={back}>Keep my account</Button>
          </div>
        </div>
      </div>
    );
  }
  const ok = typed.trim() === "DELETE";
  const go = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await del({ typed });
      if ("error" in r) { setErr("Type DELETE in capitals to confirm."); setBusy(false); return; }
      // The done page acts only with this marker (an outside link to it does nothing). A browser that refuses storage
      // still deletes; its done page then can't name the email.
      try { sessionStorage.setItem(DONE_KEY, JSON.stringify({ email: p.email, businesses: p.businesses })); } catch { /* storage refused */ }
      let kept = false;
      try { kept = !!sessionStorage.getItem(DONE_KEY); } catch { /* storage refused */ }
      location.replace(kept ? DONE_PATH : `${DONE_PATH}?done=1`); // a fresh page: this login is gone
    } catch (e) { setErr(errText(e)); setBusy(false); }
  };
  return (
    <div className="acctdel">
      <div className="acctdel-col">
        <Mark icon="trash" tone="danger" />
        <h1 className="wp-h2 acctdel-title">Delete your account?</h1>
        <Lines lines={linesFor(p)} />
        <label className="wp-field acctdel-field">
          <span className="wp-field-label">Type DELETE to confirm</span>
          <input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false}
            aria-label="Type DELETE to confirm" onKeyDown={(e) => { if (e.key === "Enter" && ok && !busy) void go(); }} />
        </label>
        {err && <p className="wp-small acctdel-err" role="alert">{err}</p>}
        <div className="acctdel-acts">
          <Button variant="primary" disabled={!ok} loading={busy} onClick={() => void go()}>Delete my account</Button>
          <Button onClick={back} disabled={busy}>Keep my account</Button>
        </div>
      </div>
    </div>
  );
}

/** The done page (1314:10118). It stands on its own and signs this browser out, but only right after a deletion in this
 *  tab (the marker); anyone sent here by a link is taken home instead, still signed in. */
export function AccountDeleted() {
  const { signOut } = useAuthActions();
  const [facts] = useState<{ email?: string; businesses?: string[] } | null>(() => {
    try {
      const raw = sessionStorage.getItem(DONE_KEY);
      if (raw) return JSON.parse(raw);
    } catch { /* storage refused */ }
    return new URLSearchParams(location.search).get("done") === "1" && !storageWorks() ? {} : null;
  });
  useEffect(() => {
    if (!facts) { location.replace("/"); return; }
    try { sessionStorage.removeItem(DONE_KEY); } catch { /* storage refused */ }
    void signOut().catch(() => undefined);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!facts) return null;
  const biz = and(facts.businesses ?? []);
  return (
    <div className="acctdel acctdel-done">
      <div className="acctdel-col">
        <Mark icon="check-circle" />
        <h1 className="wp-h2 acctdel-title">Your account is deleted.</h1>
        <p className="wp-body acctdel-sub">
          {facts.email ? <>We{"\u2019"}ll email a confirmation to {facts.email}.</> : <>We{"\u2019"}ll email you a confirmation.</>}
          {biz ? ` Thanks for working with ${biz}.` : ""}
        </p>
        <div className="acctdel-acts"><Button onClick={() => location.assign("/")}>Close</Button></div>
      </div>
    </div>
  );
}

/** True when this browser keeps sessionStorage (so a missing marker means the page wasn't reached by a deletion). */
function storageWorks() {
  try { sessionStorage.setItem("wp-probe", "1"); sessionStorage.removeItem("wp-probe"); return true; } catch { return false; }
}
