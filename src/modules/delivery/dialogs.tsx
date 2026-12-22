// The owner's Delivery dialogs: add files from Dropbox or the cuts, publish, the renewal, how long it's kept, and who
// downloaded what (moved here from Delivery.tsx in the Dec 22 redraw; the last four work as they did).
import { useEffect, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Modal } from "../../ui/kit";
import { Button, Card, DialogHeader, SectionHead, SkeletonRows, TextField } from "../../ui/wp";
import { DateInput } from "../../ui/pickers";
import { Icon } from "../../ui/Icon";
import { errLine } from "../../ui/hold";
import { bytesText } from "../../lib/download";
import { ago } from "../../lib/format";
import { longDay, plural, usd } from "./model";

export type Data = NonNullable<ReturnType<typeof useDelivery>>;
export const useDelivery = (projectId: string | null) => useQuery(api.delivery.get, projectId ? { projectId } : "skip");

/** Files that are already somewhere: the project's Dropbox folder, or its cuts in Review. The delivery points at them;
 *  nothing is copied. `into`: the folder they go in, made if there isn't one open. */
export function AddFiles({ projectId, from, hasDropbox, into, where, onClose, show }: { projectId: string; from: "dropbox" | "cuts"; hasDropbox: boolean; into: () => Promise<string>; where: string; onClose: () => void; show: (t: string) => void }) {
  const list = useAction(api.projects.dropboxFiles);
  const page = useQuery(api.projects.page, from === "cuts" ? { projectId: projectId as Id<"projects"> } : "skip");
  const add = useMutation(api.delivery.addFiles);
  const [files, setFiles] = useState<Array<{ path: string; name: string; size: number }> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (from === "dropbox" && hasDropbox) list({ projectId: projectId as Id<"projects"> }).then(setFiles, (e) => setErr(errLine(e))); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const cuts = ((page?.videos ?? []) as Array<{ _id: string; title: string; latest?: { status: string; number: number; versionId: Id<"versions"> } | null }>).flatMap((x) => (x.latest?.status === "ready" ? [{ key: x.latest.versionId as string, name: `${x.title} · version ${x.latest.number}`, sub: "The newest cut" }] : []));
  const rows = (from === "cuts" ? cuts : (files ?? []).map((f) => ({ key: f.path, name: f.name, sub: bytesText(f.size) }))).filter((r) => r.name.toLowerCase().includes(q.trim().toLowerCase()));
  const loading = from === "cuts" ? page === undefined : hasDropbox && files === null;
  const go = async () => {
    setBusy(true);
    try {
      const itemId = (await into()) as Id<"deliveryItems">;
      const r = await add({ itemId, files: from === "cuts" ? [...pick].map((versionId) => ({ kind: "version" as const, versionId: versionId as Id<"versions"> })) : (files ?? []).filter((f) => pick.has(f.path)).map((f) => ({ kind: "dropbox" as const, path: f.path, name: f.name, size: f.size })) });
      show(r.added ? `Added ${plural(r.added, "file")}. Publish when they're ready to be seen.` : "Those are in this folder already."); onClose();
    } catch (e) { show(errLine(e)); setBusy(false); }
  };
  const all = rows.length > 0 && rows.every((r) => pick.has(r.key));
  return (
    <Modal onClose={onClose} label="Add files" width={640}>
      <div className="crm-dialog">
        <DialogHeader eyebrow={where} title={from === "cuts" ? "Add cuts from Review" : "Add files from Dropbox"} body={from === "cuts" ? "People see and download the same file that's in Review. Nothing is copied." : "From the project's own Dropbox folder. The files stay where they are."} onClose={onClose} />
        {from === "dropbox" && !hasDropbox ? <p className="secondary">This project has no Dropbox folder yet. You can upload files from this computer instead.</p>
          : err ? <p className="rl-err">{err}</p> : loading ? <SkeletonRows n={3} />
          : (from === "cuts" ? cuts : files ?? []).length === 0 ? <p className="secondary">{from === "cuts" ? "No finished cuts in this project." : "No files in the project's folder."}</p>
          : <><div className="dv-pickbar"><TextField value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a file" aria-label="Find a file" /><Button size="sm" onClick={() => setPick(all ? new Set([...pick].filter((k) => !rows.some((r) => r.key === k))) : new Set([...pick, ...rows.map((r) => r.key)]))}>{all ? "Unselect all" : "Select all"}</Button></div>
            <div className="pj-picklist">{rows.map((r) => <label key={r.key} className="pj-pick"><input type="checkbox" checked={pick.has(r.key)} onChange={(e) => { const s = new Set(pick); if (e.target.checked) s.add(r.key); else s.delete(r.key); setPick(s); }} /><span className="txt"><b>{r.name}</b><span>{r.sub}</span></span></label>)}</div></>}
        <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button variant="primary" loading={busy} disabled={!pick.size} onClick={() => void go()}>Add {pick.size || ""}</Button></div>
      </div>
    </Modal>
  );
}

/** One short answer: a folder's name, a one-off's. */
export function AskName({ title, body, label, start = "", yes, extra, onClose, save }: { extra?: React.ReactNode; title: string; body?: string; label: string; start?: string; yes: string; onClose: () => void; save: (name: string) => Promise<unknown> }) {
  const [name, setName] = useState(start), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  return (
    <Modal onClose={onClose} label={title} width={440}>
      <form className="crm-dialog" onSubmit={async (e) => { e.preventDefault(); if (!name.trim() || busy) return; setBusy(true); setErr(null); try { await save(name.trim()); onClose(); } catch (x) { setErr(errLine(x)); setBusy(false); } }}>
        <DialogHeader title={title} body={body} onClose={onClose} />
        <TextField label={label} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} error={err ?? undefined} autoFocus onFocus={(e) => e.currentTarget.select()} />
        <div className="dfoot">{extra}{extra && <span className="sp" />}<button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button variant="primary" type="submit" loading={busy} disabled={!name.trim()}>{yes}</Button></div>
      </form>
    </Modal>
  );
}

export function Publish({ d, fresh, onClose, show }: { d: NonNullable<Data["delivery"]>; fresh: number; onClose: () => void; show: (t: string) => void }) {
  const publish = useMutation(api.delivery.publish);
  const reach = d.people.length > 0; // a one-off, or a project not shared with its client yet: there's no one to tell
  const [tell, setTell] = useState(reach && d.state === "draft");
  const [busy, setBusy] = useState(false);
  return (
    <Modal onClose={onClose} label="Publish" width={480}>
      <div className="crm-dialog">
        <DialogHeader eyebrow="Delivery" title={d.state === "draft" ? "Publish the delivery?" : "Publish changes?"} body={`${fresh ? `${fresh} new file${fresh === 1 ? " goes" : "s go"} on the page.` : "The page changes to how it is now."} ${reach ? "The client sees it, and so does anyone with a link." : "Anyone with a link sees it."}`} onClose={onClose} />
        {reach && <label className="cr-switch"><input type="checkbox" checked={tell} onChange={(e) => setTell(e.target.checked)} /> Tell the client in their Inbox: “New files are ready in your Delivery.”</label>}
        <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button variant="primary" loading={busy} onClick={async () => { setBusy(true); try { const r = await publish({ deliveryId: d._id, tell }); show(r.told ? `Published. ${r.told} told.` : "Published."); onClose(); } catch (e) { show(errLine(e)); setBusy(false); } }}>Publish</Button></div>
      </div>
    </Modal>
  );
}

export function Renewal({ d, onClose, show }: { d: NonNullable<Data["delivery"]>; onClose: () => void; show: (t: string) => void }) {
  const renew = useMutation(api.delivery.renewal);
  const renewed = useMutation(api.delivery.renewed);
  const go = (choice: "offer" | "free" | "end") => void renew({ deliveryId: d._id, choice }).then(() => { show(choice === "offer" ? "Offered in their Delivery." : choice === "free" ? "Kept another year." : "It ends on the day."); onClose(); }, (e) => show(errLine(e)));
  return (
    <Modal onClose={onClose} label="Renewal" width={520}>
      <div className="crm-dialog hm-pick">
        <DialogHeader eyebrow="Renewal" title={d.keptUntil ? `Ends ${longDay(d.keptUntil)}` : "Renewal"} body={d.keptUntil ? `On ${longDay(d.keptUntil)} the files leave Delivery. The client is reminded 7 days before to download them.` : undefined} onClose={onClose} />
        <div className="hm-list">
          <button className="hm-row" onClick={() => go("offer")}><Icon name="invoice" size={20} /><span className="t"><b>Offer a renewal</b><span className="secondary">A Keep it button in their Delivery, {usd(d.priceCents)} a year. If they choose it, their invoice is drafted for you to send.</span></span></button>
          <button className="hm-row" onClick={() => go("free")}><Icon name="star" size={20} /><span className="t"><b>Keep it another year, free</b></span></button>
          <button className="hm-row" onClick={() => go("end")}><Icon name="clock" size={20} /><span className="t"><b>Let it end</b><span className="secondary">Nothing is deleted from Dropbox.</span></span></button>
          {d.renewal?.status === "kept" && <button className="hm-row" onClick={() => void renewed({ deliveryId: d._id }).then(() => { show("Renewed for a year."); onClose(); }, (e) => show(errLine(e)))}><Icon name="check-circle" size={20} /><span className="t"><b>Mark it renewed</b><span className="secondary">Paid another way, or no invoice: another year now. A paid invoice adds it by itself.</span></span></button>}
        </div>
      </div>
    </Modal>
  );
}

export function Term({ d, onClose, show }: { d: NonNullable<Data["delivery"]>; onClose: () => void; show: (t: string) => void }) {
  const set = useMutation(api.delivery.setTerm);
  const [until, setUntil] = useState(d.keptUntil ?? ""), [years, setYears] = useState(d.termYears), [price, setPrice] = useState((d.priceCents / 100).toFixed(2));
  return (
    <Modal onClose={onClose} label="Kept until" width={460}>
      <form className="crm-dialog" onSubmit={(e) => { e.preventDefault(); void set({ deliveryId: d._id, ...(until ? { keptUntil: until } : {}), termYears: years, priceCents: Math.round(Number(price) * 100) }).then(() => { show("Saved."); onClose(); }, (er) => show(errLine(er))); }}>
        <DialogHeader title="Change for this delivery" onClose={onClose} />
        {d.keptUntil ? <label className="wp-field"><span className="wp-field-label">Kept until</span><DateInput value={until} onChange={(e) => setUntil(e.target.value)} /></label>
          : <label className="wp-field"><span className="wp-field-label">Included term</span><select className="input" value={years} onChange={(e) => setYears(Number(e.target.value))}>{[1, 2, 3, 4, 5, 10].map((n) => <option key={n} value={n}>{n} year{n === 1 ? "" : "s"}</option>)}</select></label>}
        <TextField label="Then, per year ($)" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
        <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button variant="primary" type="submit">Save</Button></div>
      </form>
    </Modal>
  );
}

/** Dec 14 (step 9): who downloaded the final files (the owner side's own aren't counted). */
export function DownloadsCard({ projectId }: { projectId: Id<"projects"> }) {
  const d = useQuery(api.downloads.forProject, { projectId });
  if (!d) return null;
  return (
    <Card label="Downloads" head={<SectionHead label="Downloads" count={d.downloads} />}>
      <div className="cr-pad">
        {d.rows.length === 0 ? <p className="secondary wp-small">Nobody has downloaded a file yet.</p>
          : d.rows.slice(0, 12).map((r, i) => <div key={i} className="wp-small"><b>{r.who}</b> · {r.name}<span className="secondary"> · {ago(r.at)}</span></div>)}
        {d.rows.length > 12 && <p className="secondary wp-small">And {d.rows.length - 12} more.</p>}
        <p className="secondary wp-small">Counted when someone asks for a file; the portal can't see whether it finished.</p>
      </div>
    </Card>
  );
}
