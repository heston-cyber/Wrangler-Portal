// WP for Mac's download (Heston, Dec 22: "Approve the plan and design"; Figma DL1 1370:189, 1370:281, 1370:299): who may
// open the download page on the product site and get the Mac app. The platform admin only. Someone who owns a business
// shows by name with their business, as on Businesses; anyone else is the email you typed, never whose client they are
// (D110).
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import { Button, EmptyState, SkeletonRows, StatusChip, TextArea, TextField } from "../../ui/wp";
import { Modal } from "../../ui/kit";
import { errLine } from "../../ui/hold";

type Data = FunctionReturnType<typeof api.macDownload.people>;
type Mode = Data["mode"];
type Person = Data["rows"][number];
const day = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const MODES: Array<{ key: Mode; label: string; hint: string }> = [
  { key: "closed", label: "Nobody", hint: "The download is closed." },
  { key: "invited", label: "Only people I invite", hint: "The page and the file open only for the people below." },
  { key: "accounts", label: "Anyone with a WP account", hint: "For launch. The file still needs a signed-in account." },
];
const SAID: Record<Mode, string> = { closed: "Downloads are closed.", invited: "Only people you invite can download.", accounts: "Anyone with a WP account can download." };
const CHIP: Record<Person["status"], ["success" | "warning" | "neutral", string]> = {
  downloaded: ["success", "Downloaded"], invited: ["warning", "Invited"], expired: ["neutral", "Expired"], removed: ["neutral", "Removed"],
};

export function MacDownloadTab({ show, asking, setAsking }: { show: (m: string) => void; asking: boolean; setAsking: (on: boolean) => void }) {
  const data = useQuery(api.macDownload.people, {});
  const setMode = useMutation(api.macDownload.setMode);
  const resend = useMutation(api.macDownload.resend);
  const remove = useMutation(api.macDownload.remove);
  const [opening, setOpening] = useState<Mode | null>(null), [removing, setRemoving] = useState<Person | null>(null);
  const fail = (e: unknown) => show(errLine(e));
  const choose = (m: Mode) => void setMode({ mode: m }).then(() => show(SAID[m]), fail);
  const again = (p: Person) => void resend({ id: p._id }).then(() => show(`Sent to ${p.email}. It works for 14 days.`), fail);
  if (!data) return <section className="wp-card glass pa-list" aria-label="Mac download"><SkeletonRows n={3} /></section>;
  return (
    <>
      <h2 className="md-label" id="md-who">Who can download</h2>
      <div className="md-modes" role="radiogroup" aria-labelledby="md-who">
        {MODES.map((m) => (
          <label key={m.key} className={`md-mode${data.mode === m.key ? " on" : ""}`}>
            {/* Closing is immediate; opening it to anyone asks first. */}
            <input type="radio" name="md-mode" checked={data.mode === m.key} onChange={() => (m.key === "closed" ? choose(m.key) : setOpening(m.key))} />
            <span><b>{m.label}</b><span className="wp-small secondary">{m.hint}</span></span>
          </label>
        ))}
      </div>
      {!data.rows.length ? (
        <section className="wp-card glass pa-list" aria-label="People"><EmptyState icon="users" title="Nobody invited yet." body={data.mode === "closed" ? "Choose Only people I invite, then invite someone." : "Invite someone and they get an email with a link to the download page."} /></section>
      ) : (
        <div className="md-table" role="table" aria-label="People">
          <div className="md-row head" role="row">{["Person", "Business", "Status", "Last download", ""].map((h) => <span key={h} role="columnheader">{h}</span>)}</div>
          {data.rows.map((p) => (
            <div className="md-row" role="row" key={p._id}>
              <span role="cell" className="who"><b>{p.name ?? p.email}</b>{p.name && <span className="wp-small secondary">{p.email}</span>}</span>
              <span role="cell">{p.business ? `${p.business} · ${p.joined ? "owner" : "new business"}` : p.joined ? "Has a WP account" : "Not on WP yet"}</span>
              <span role="cell"><StatusChip tone={CHIP[p.status][0]}>{CHIP[p.status][1]}</StatusChip></span>
              <span role="cell">{p.lastAt ? `${day(p.lastAt)}, version ${p.lastVersion}` : p.status === "invited" ? `Not yet · works until ${day(p.expiresAt)}` : "Not yet"}</span>
              <span role="cell" className="acts">
                {p.status !== "downloaded" && <button type="button" className="linkbtn" onClick={() => again(p)}>{p.status === "removed" ? "Invite again" : "Send again"}</button>}
                {p.status !== "removed" && <button type="button" className="linkbtn" onClick={() => setRemoving(p)}>Remove</button>}
              </span>
            </div>
          ))}
        </div>
      )}
      {asking && <InviteToMac mode={data.mode} onClose={() => setAsking(false)} show={show} />}
      {opening && (
        <Ask title={opening === "accounts" ? "Open it to anyone with a WP account?" : "Open it to people you invite?"} go={opening === "accounts" ? "Open to everyone" : "Open to my list"} onClose={() => setOpening(null)}
          body={opening === "accounts" ? "Everyone who can sign in to WP, clients and vendors too, can download the Mac app. People you removed still can’t." : "The people on your list can sign in and download the Mac app. Nobody else can."}
          onGo={() => choose(opening)} />
      )}
      {removing && (
        <Ask title={`Remove ${removing.name ?? removing.email}?`} go="Remove" onClose={() => setRemoving(null)}
          body={`They can’t download WP for Mac again${removing.business && !removing.joined ? `, and the invite to set up ${removing.business} stops working` : ""}. A copy already on their Mac keeps working. You can invite them again.`}
          onGo={() => void remove({ id: removing._id }).then(() => show("Removed. Their link no longer works."), fail)} />
      )}
    </>
  );
}

function Ask({ title, body, go, onGo, onClose }: { title: string; body: string; go: string; onGo: () => void; onClose: () => void }) {
  return (
    <Modal onClose={onClose} label={title} width={480}>
      <div className="crm-dialog">
        <div className="dhead"><div><h2 className="headline">{title}</h2><p className="caption">{body}</p></div></div>
        <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button variant="primary" onClick={() => { onClose(); onGo(); }}>{go}</Button></div>
      </div>
    </Modal>
  );
}

/** 1370:281 (already on WP) and 1370:299 (new: the invite also sets up their business). Nothing is sent until Send invite. */
function InviteToMac({ mode, onClose, show }: { mode: Mode; onClose: () => void; show: (m: string) => void }) {
  const invite = useMutation(api.macDownload.invite);
  const [email, setEmail] = useState(""), [business, setBusiness] = useState(""), [note, setNote] = useState("");
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const typed = email.trim().toLowerCase(), whole = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(typed);
  const is = useQuery(api.macDownload.lookup, whole ? { email: typed } : "skip")?.kind;
  const go = async () => {
    setBusy(true); setErr(null);
    try { await invite({ email: typed, ...(is === "new" ? { business } : {}), ...(note.trim() ? { note } : {}) }); show(`Invite sent to ${typed}. It works for 14 days.`); onClose(); }
    catch (e) { setErr(errLine(e)); } finally { setBusy(false); }
  };
  const line = is === "account" ? "This email is already on WP, so they sign in with the same account."
    : is === "waiting" ? "This email already has an invite to WP. They make their account from it, then download."
    : is === "new" ? "This email isn’t on WP yet. The invite also sets up a business for them."
    : is === "admin" ? "That’s your own admin login. It can already download." : null;
  return (
    <Modal onClose={onClose} label="Invite someone to WP for Mac" width={560}>
      <form className="crm-dialog" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <div className="dhead"><div><h2 className="headline">Invite someone to WP for Mac</h2>
          <p className="caption">{mode === "closed" ? "Downloads are closed. Choose Only people I invite first." : "They get an email with a link to the download page. It works for 14 days."}</p></div></div>
        <TextField label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus required />
        {line && <p className="wp-small secondary" role="status">{line}</p>}
        {is === "new" && <TextField label="Business name" value={business} onChange={(e) => setBusiness(e.target.value)} maxLength={80} required />}
        <TextArea label="Note in the email (optional)" rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={600} placeholder="e.g. Here’s the Mac app I told you about." />
        {err && <p className="error" role="alert">{err}</p>}
        <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button type="submit" variant="primary" loading={busy} disabled={mode === "closed" || !is || is === "admin" || is === "invalid" || (is === "new" && !business.trim())}>Send invite</Button></div>
      </form>
    </Modal>
  );
}
