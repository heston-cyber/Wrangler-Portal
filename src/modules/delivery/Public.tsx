// What other people see of a delivery: the client signed in to the portal, and anyone with a link (C-095, C-098, C-099).
// The page is the same one the owner lays out. A link's password is asked for first, and until it's right the server
// sends nothing but "it needs a password".
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { TopBar } from "../../shell/Shell";
import { navigate, useLocation } from "../../lib/router";
import { Modal, useIsNarrow, useToast } from "../../ui/kit";
import { Button, DialogHeader, EmptyState, PageHeader, SkeletonRows } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { errLine } from "../../ui/hold";
import { readPasscode, writePasscode } from "../../lib/viewer";
import { AccessCtx, useDownloads } from "./files";
import { Gallery } from "./Gallery";
import { copyText, filesUnder, kidsOf, linkUrl, longDay, usd, type GFolder, type GPage } from "./model";
import "./delivery.css";

/** The folder that is the page: a link's own, or the only one there is when it holds nothing but files. */
const topOf = (folders: GFolder[], root: string | null) => { if (root) return root; const top = kidsOf(folders, null); return top.length === 1 && !kidsOf(folders, top[0]._id).length ? top[0]._id : null; };

// ---------- the client's Delivery ----------

export function ClientDelivery() {
  const ds = useQuery(api.delivery.forClient);
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const answer = useMutation(api.delivery.clientAnswer);
  const [toast, show] = useToast();
  const [sharing, setSharing] = useState(false);
  const inPage = useIsNarrow() || document.documentElement.classList.contains("in-app"); // no top bar there
  const d = (ds ?? []).find((x) => x.projectId === params.get("project")) ?? (ds ?? [])[0];
  const folders = (d?.items ?? []) as unknown as GFolder[];
  const go = (f: string | null, x: string | null = null, p = d?.projectId as string | undefined) => navigate(`/delivery?${[`project=${p}`, f && `folder=${f}`, x && `file=${x}`].filter(Boolean).join("&")}`);
  if (!d) return (
    <>
      <TopBar><span className="here">Delivery</span></TopBar>
      <div className="wp-page"><PageHeader title="Delivery" sub="Your final videos and photos, once they're ready." />
        {ds === undefined ? <SkeletonRows n={3} /> : <div className="wp-tablecard glass"><EmptyState icon="package" title="Nothing delivered yet." body="When your files are ready they show up here." /></div>}</div>
    </>
  );
  const controls = <>
    {ds!.length > 1 && <select className="input sm dv-which" value={d.projectId} onChange={(e) => go(null, null, e.target.value)} aria-label="Project">{ds!.map((x) => <option key={x._id} value={x.projectId}>{x.project}</option>)}</select>}
    {inPage && <span className="sp" />}
    <Button size="sm" onClick={() => setSharing(true)}><Icon name="share" size={16} />Share a link</Button>
  </>;
  return (
    <>
      <TopBar right={inPage ? undefined : controls}><span className="here">Delivery</span></TopBar>
      <div className="dv-shell">
        <div className="dv-mid">
          {inPage && <div className="dv-ctl">{controls}</div>}
          <Gallery key={d._id} page={d.page as GPage} folders={folders} root={topOf(folders, null)} at={params.get("folder")} go={(f) => go(f)} downloads open={params.get("file")} onOpen={(x) => go(params.get("folder"), x)}
            top={d.offer && !d.answered ? <div className="dv-note offer"><Icon name="clock" size={20} /><span><b>Keep them another year for {usd(d.offer.priceCents)}?</b> Your files leave Delivery on {longDay(d.offer.until)}. Download anything you want first, or keep it all here for another year. You’d get an invoice; nothing happens unless you choose.</span>
              <Button variant="primary" size="sm" onClick={() => void answer({ deliveryId: d._id, keep: true }).then(() => show("Thanks. You'll get an invoice."), (e) => show(errLine(e)))}>Keep it</Button><Button size="sm" onClick={() => void answer({ deliveryId: d._id, keep: false }).then(() => show("Okay. Download what you want before then."), (e) => show(errLine(e)))}>No thanks</Button></div> : undefined} />
          <footer className="dv-foot">{d.business ? `${d.business} keeps these files` : "These files are kept"}{d.keptUntil ? ` until ${longDay(d.keptUntil)}` : ""}.</footer>
        </div>
      </div>
      {sharing && <ShareLink d={d} folders={folders} onClose={() => setSharing(false)} show={show} />}
      {toast}
    </>
  );
}

/** The client's own links: everything or one folder; downloads on or off; turn it off any time. */
function ShareLink({ d, folders, onClose, show }: { d: NonNullable<ReturnType<typeof useQuery<typeof api.delivery.forClient>>>[number]; folders: GFolder[]; onClose: () => void; show: (t: string) => void }) {
  const make = useMutation(api.delivery.makeLink), setL = useMutation(api.delivery.setLink);
  const [what, setWhat] = useState(""), [dl, setDl] = useState(true);
  return (
    <Modal onClose={onClose} label="Share a link" width={540}>
      <div className="crm-dialog">
        <DialogHeader title="Share a link" body="Anyone with the link can see what you shared, without signing in. Nothing else in your portal. Turn the link off any time." onClose={onClose} />
        <label className="wp-field"><span className="wp-field-label">Share</span><select className="input" value={what} onChange={(e) => setWhat(e.target.value)}><option value="">Everything</option>{folders.map((i) => <option key={i._id} value={i._id}>{i.title}</option>)}</select></label>
        <label className="cr-switch"><input type="checkbox" checked={dl} onChange={(e) => setDl(e.target.checked)} /> Let people download</label>
        <p className="secondary wp-small">Without it there's no Download button, but people watching can still save what they see.</p>
        <div className="dfoot"><span className="sp" /><Button variant="primary" onClick={() => void make({ deliveryId: d._id, ...(what ? { itemId: what as Id<"deliveryItems"> } : {}), downloads: dl }).then(async (r) => show((await copyText(linkUrl(r.token))) ? "Link copied." : linkUrl(r.token)), (e) => show(errLine(e)))}>Copy a new link</Button></div>
        {d.links.length > 0 && <div className="cv-people"><span className="wp-field-label">Your links</span>{d.links.map((l) => (
          <div key={l._id} className="cv-person"><Icon name="globe" size={20} /><span className="t"><b>{l.itemId ? folders.find((i) => i._id === l.itemId)?.title ?? "One folder" : "Everything"}</b><span className="secondary">{l.on ? (l.downloads ? "On · with downloads" : "On · no downloads") : "Off"}</span></span>
            {l.on && <button className="btn ghost sm" onClick={() => void copyText(linkUrl(l.token)).then(() => show("Copied."))}>Copy</button>}
            <button className="btn ghost sm" onClick={() => void setL({ linkId: l._id, on: !l.on })}>{l.on ? "Turn off" : "Turn on"}</button></div>
        ))}</div>}
      </div>
    </Modal>
  );
}

// ---------- a link, with no account ----------

export function SharedDelivery({ token }: { token: string }) {
  const [proof, setProof] = useState<string | undefined>(() => readPasscode(token)); // what `unlock` gave back; never the password
  const s = useQuery(api.delivery.shared, { token, ...(proof ? { proof } : {}) });
  const access = useMemo(() => ({ token, ...(proof ? { proof } : {}) }), [token, proof]);
  if (s === undefined) return <div className="dv-gate"><span className="wp-spin" role="status" aria-label="Opening" /></div>;
  if (s === null) return <Gate icon="link" title="This link isn't working." body="It may have been turned off. Ask whoever sent it for a new one." />;
  if (s.state === "expired") return <Gate icon="clock" title="This link has ended." body="Ask whoever sent it for a new one." />;
  if (s.state === "passcode") return <Unlock token={token} stale={!!proof} onOpen={(p) => { if (p) writePasscode(token, p); setProof(p); }} />;
  return <AccessCtx.Provider value={access}><OpenLink token={token} proof={proof} s={s} /></AccessCtx.Provider>;
}

const Gate = ({ icon, title, body, children }: { icon: "link" | "clock" | "lock"; title: string; body: string; children?: React.ReactNode }) => <main className="dv-gate"><div><span className="ic"><Icon name={icon} size={24} /></span><h1>{title}</h1><p>{body}</p>{children}</div></main>;

function Unlock({ token, stale, onOpen }: { token: string; stale: boolean; onOpen: (proof: string | undefined) => void }) {
  const unlock = useMutation(api.deliveryLinks.unlock);
  const [p, setP] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(stale ? "The password has changed. Type the new one." : null);
  const go = async () => {
    if (!p.trim() || busy) return;
    setBusy(true); setErr(null);
    try {
      const r = await unlock({ token, passcode: p });
      if (r.state === "ok") { onOpen(r.proof); return; }
      if (r.state === "none") { onOpen(undefined); return; }
      setErr(r.state === "missing" ? "This link isn't working any more." : r.state === "locked" ? `Too many tries. Wait ${r.seconds > 90 ? `${Math.ceil(r.seconds / 60)} minutes` : "a minute"}, then try again.` : "That's not it. Check it and try again.");
    } catch (e) { setErr(errLine(e)); }
    setBusy(false);
  };
  return <Gate icon="lock" title="These files have a password." body="Type the one you were given.">
    <form onSubmit={(e) => { e.preventDefault(); void go(); }}>
      <input className="input" type="password" value={p} onChange={(e) => setP(e.target.value)} aria-label="Password" placeholder="Password" autoComplete="off" autoFocus aria-invalid={err ? true : undefined} />
      {err && <p className="err" role="alert">{err}</p>}
      <Button variant="primary" type="submit" loading={busy} disabled={!p.trim()}>Open</Button>
    </form>
  </Gate>;
}

type Open = NonNullable<ReturnType<typeof useQuery<typeof api.delivery.shared>>>;
function OpenLink({ token, proof, s }: { token: string; proof?: string; s: Open }) {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const opened = useMutation(api.deliveryLinks.opened);
  const [toast, show] = useToast();
  const save = useDownloads(show);
  const page = s.page as GPage, folders = s.items as unknown as GFolder[], root = topOf(folders, s.root ?? null);
  const every = filesUnder(folders, root, root);
  useEffect(() => { void opened({ token, ...(proof ? { proof } : {}) }).catch(() => null); }, [token, proof]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const was = document.title; document.title = page.title; return () => { document.title = was; }; }, [page.title]);
  const go = (f: string | null, x: string | null = null) => navigate(`/dl/${token}${(f && f !== root) || x ? "?" : ""}${[f && f !== root && `folder=${f}`, x && `file=${x}`].filter(Boolean).join("&")}`);
  return (
    <div className="dv-public">
      <header className="dv-pubbar"><span>{s.by ?? s.business ? <>Shared by <b>{s.by ?? s.business}</b></> : "Shared files"}</span><span className="sp" />
        {s.downloads && every.length > 0 && <Button size="sm" disabled={save.busy} onClick={() => void save.many(every, page.title)}><Icon name="download" size={16} />Download all</Button>}</header>
      <Gallery page={page} folders={folders} root={root} at={params.get("folder")} go={(f) => go(f)} downloads={s.downloads} details={s.details} mark={s.watermark} open={params.get("file")} onOpen={(x) => go(params.get("folder"), x)}
        talking={s.comments ? { as: "guest", token, ...(proof ? { proof } : {}) } : undefined} />
      {s.keptUntil && <footer className="dv-foot">{s.business ? `${s.business} keeps these files` : "These files are kept"} until {longDay(s.keptUntil)}.</footer>}
      {save.node}{toast}
    </div>
  );
}
