// D212 (Heston, Dec 4): /admin › Demos. Personal links to the made-up sample business on the demo site (D218); each
// person gets their own copy, nothing they do is sent to anyone. Making a link emails nobody (D214): copy it and send
// it yourself. Reference frames 1110-2489 (list) and 1110-2614 (Make a demo link); no design round (Heston, 08:25).
import { useCallback, useEffect, useState } from "react";
import { useAction } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { DemoRow } from "../../../convex/demoAdmin";
import { Button, EmptyState, ListRow, SkeletonRows, StatusChip, TextArea, TextField } from "../../ui/wp";
import { Modal } from "../../ui/kit";
import { Icon } from "../../ui/Icon";
import { errLine } from "../../ui/hold";

const day = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const SIDE = { owner: "Owner", client: "Client", vendor: "Vendor" } as Record<string, string>;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

export function DemosTab({ show, making, setMaking }: { show: (m: string) => void; making: boolean; setMaking: (on: boolean) => void }) {
  const list = useAction(api.demoAdmin.list);
  const extend = useAction(api.demoAdmin.extend);
  const end = useAction(api.demoAdmin.end);
  const [rows, setRows] = useState<DemoRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ending, setEnding] = useState<DemoRow | null>(null);
  const load = useCallback(() => { list({}).then((r) => { setRows(r); setErr(null); }, (e) => setErr(errLine(e))); }, [list]);
  useEffect(() => { load(); const iv = setInterval(load, 30_000); return () => clearInterval(iv); }, [load]);
  const put = (r: DemoRow) => setRows((rs) => (rs ? [r, ...rs.filter((x) => x.id !== r.id)].sort((a, b) => b.createdAt - a.createdAt) : [r]));

  return (
    <>
      <p className="wp-body secondary pa-lede">Personal links to a sample business. Each person gets their own copy to click around in; nothing they do is sent to anyone.</p>
      <section className="wp-card glass pa-list" aria-label="Demo links">
        {err ? <EmptyState icon="alert" title="Couldn't load the demo links." body={err} actions={<Button onClick={load}>Try again</Button>} />
          : !rows ? <SkeletonRows n={3} />
          : !rows.length ? <EmptyState icon="globe" title="No demo links yet." body="Make one for someone who might become a portal user. They can try it for 14 days." actions={<Button variant="primary" icon="plus" onClick={() => setMaking(true)}>Make a demo link</Button>} />
          : rows.map((r) => (
            <ListRow key={r.id} lead={{ icon: "globe" }} title={r.name}
              meta={<span className="pa-meta">{[
                r.email, `made ${day(r.createdAt)}`,
                r.lastOpenedAt ? `opened ${day(r.lastOpenedAt)} · ${plural(r.visits, "visit")}${r.sides.length ? ` · tried ${r.sides.map((s) => SIDE[s] ?? s).join(", ")}` : ""}` : "not opened yet",
                r.ended ? `ended ${day(r.endedAt ?? r.endsAt)}` : `ends ${day(r.endsAt)}`,
                r.askedInviteAt ? `asked for an invite ${day(r.askedInviteAt)}` : null,
                r.note,
              ].filter(Boolean).join(" · ")}
                {!r.ended && <span className="pa-acts">
                  <button type="button" className="linkbtn" onClick={() => void copyText(r.link).then((ok) => show(ok ? "Link copied." : r.link))}>Copy link</button>
                  <button type="button" className="linkbtn" onClick={() => void extend({ id: r.id }).then((x) => { put(x); show(`${r.name}'s link now works until ${day(x.endsAt)}.`); }, (e) => show(errLine(e)))}>Add 14 days</button>
                  <button type="button" className="linkbtn" onClick={() => setEnding(r)}>End now</button>
                </span>}</span>}
              chip={<StatusChip tone={r.ended ? "neutral" : r.askedInviteAt ? "accent" : "success"}>{r.ended ? "Ended" : r.askedInviteAt ? "Asked for an invite" : "Live"}</StatusChip>} />
          ))}
      </section>
      {making && <MakeDemoLink onClose={() => setMaking(false)} onMade={put} />}
      {ending && (
        <Modal onClose={() => setEnding(null)} label="End this demo" width={480}>
          <div className="crm-dialog">
            <div className="dhead"><div><span className="wp-eyebrow">Demo link</span><h2 className="headline">End {ending.name}'s demo?</h2>
              <p className="caption">Their copy of the sample business is cleared and the link shows “This demo has ended.” It can't be undone.</p></div>
              <button type="button" className="icon-btn" onClick={() => setEnding(null)} aria-label="Close"><Icon name="close" size={18} /></button></div>
            <div className="dfoot"><button type="button" className="btn ghost" onClick={() => setEnding(null)}>Keep it</button>
              <Button variant="primary" onClick={() => { const r = ending; setEnding(null); void end({ id: r.id }).then((x) => { put(x); show(`${r.name}'s demo has ended.`); }, (e) => show(errLine(e))); }}>End now</Button></div>
          </div>
        </Modal>
      )}
    </>
  );
}

/** 1110-2614: who it's for, an email for your list only, a note; then the link with Copy. Nothing is emailed (D214). */
function MakeDemoLink({ onClose, onMade }: { onClose: () => void; onMade: (r: DemoRow) => void }) {
  const create = useAction(api.demoAdmin.create);
  const [name, setName] = useState(""), [email, setEmail] = useState(""), [note, setNote] = useState("");
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const [made, setMade] = useState<DemoRow | null>(null), [copied, setCopied] = useState(false);
  const go = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await create({ name, ...(email.trim() ? { email } : {}), ...(note.trim() ? { note } : {}) });
      setMade(r); onMade(r); setCopied(await copyText(r.link));
    } catch (e) { setErr(errLine(e)); } finally { setBusy(false); }
  };
  const first = (made?.name ?? name).trim().split(" ")[0] || "them";
  return (
    <Modal onClose={onClose} label="Make a demo link" width={560}>
      {made ? (
        <div className="crm-dialog">
          <div className="dhead"><div><span className="wp-eyebrow">Demo link</span><h2 className="headline">{first}'s link is ready.</h2>
            <p className="caption">Send it to {first} yourself, by text or email. It works for 14 days.</p></div>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" size={18} /></button></div>
          <div className="pa-linkrow"><input className="input mono" readOnly value={made.link} onFocus={(e) => e.currentTarget.select()} aria-label="Demo link" />
            <Button onClick={() => void copyText(made.link).then(setCopied)}>{copied ? "Copied" : "Copy"}</Button></div>
          <div className="dfoot"><Button variant="primary" onClick={onClose}>Done</Button></div>
        </div>
      ) : (
        <form className="crm-dialog" onSubmit={(e) => { e.preventDefault(); void go(); }}>
          <div className="dhead"><div><span className="wp-eyebrow">Demos</span><h2 className="headline">Make a demo link.</h2>
            <p className="caption">They get their own copy of the sample business, with no sign-in. Nothing is emailed: you copy the link and send it yourself.</p></div>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" size={18} /></button></div>
          <TextField label="Who it's for" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="e.g. Sam Ortega" autoFocus required />
          <TextField label="Their email (optional, for your list only)" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <TextArea label="Note (optional)" rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="e.g. Met at the Austin expo." />
          {err && <p className="error" role="alert">{err}</p>}
          <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button type="submit" variant="primary" loading={busy} disabled={!name.trim()}>Make link</Button></div>
        </form>
      )}
    </Modal>
  );
}
