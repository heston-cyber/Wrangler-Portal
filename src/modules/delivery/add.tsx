// Adding to Delivery's menu (Heston, Dec 22: "I should be able to add clients under clients and add projects under
// projects"). Each box makes a new one from the name typed, or takes one the business already has from the list under it.
// What's made is a real client or project, the same as from its own page; nobody is told or invited.
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { navigate } from "../../lib/router";
import { Modal } from "../../ui/kit";
import { Button, DialogHeader, SkeletonRows, TextField } from "../../ui/wp";
import { Icon, type IconName } from "../../ui/Icon";
import { errLine } from "../../ui/hold";

type Item = { _id: string; name: string; sub?: string };
const same = (a: string, b: string) => a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();

function Have({ icon, title, items, typed, busy, on }: { icon: IconName; title: string; items: Item[] | undefined; typed: string; busy: boolean; on: (id: string) => void }) {
  const q = typed.trim().toLowerCase();
  const rows = (items ?? []).filter((x) => !q || `${x.name} ${x.sub ?? ""}`.toLowerCase().includes(q));
  if (items && !rows.length) return null;
  return (
    <div className="dv-have"><h3>{title}</h3>
      {items === undefined ? <SkeletonRows n={3} /> : <div className="hm-list">{rows.map((x) => <button key={x._id} type="button" className="hm-row" disabled={busy} onClick={() => on(x._id)}><Icon name={icon} size={20} /><span className="t"><b>{x.name}</b>{x.sub && <span className="secondary">{x.sub}</span>}</span></button>)}</div>}
    </div>
  );
}

/** `here`: the clients in the menu now. */
export function AddClient({ here, onClose }: { here: Set<string>; onClose: () => void }) {
  const all = useQuery(api.homes.clientChoices, {});
  const add = useMutation(api.delivery.addClient);
  const [name, setName] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const open = (id: string) => { onClose(); navigate(`/delivery?area=clients&client=${id}`); };
  const go = async (a: { clientId: string } | { name: string }) => { setBusy(true); setErr(null); try { open(await add(a)); } catch (e) { setErr(errLine(e)); setBusy(false); } };
  const known = all?.find((c) => same(c.name, name));
  return (
    <Modal onClose={onClose} label="New client" width={480}>
      <form className="crm-dialog" onSubmit={(e) => { e.preventDefault(); if (!name.trim() || busy || !all) return; if (known && here.has(known._id)) open(known._id); else void go(known ? { clientId: known._id } : { name }); }}>
        <DialogHeader eyebrow="Delivery" title="New client" body="It's added to your Clients page too. Nobody is emailed or invited." onClose={onClose} />
        <TextField label="Client's name" value={name} onChange={(e) => { setName(e.target.value); setErr(null); }} maxLength={120} error={err ?? undefined} autoFocus />
        <Have icon="building" title="Or pick one you have" items={all?.filter((c) => !here.has(c._id))} typed={name} busy={busy} on={(clientId) => void go({ clientId })} />
        <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button variant="primary" type="submit" loading={busy} disabled={!name.trim() || !all}>{known ? (here.has(known._id) ? "Open it" : "Add it") : "Make client"}</Button></div>
      </form>
    </Modal>
  );
}

/** `client`: the one it goes under; null for a one-off; left out, the box asks. `have`: projects with a delivery already. */
export function AddProject({ client, have, canFile, onClose }: { client?: { _id: string; name: string } | null; have: Set<string>; canFile: boolean; onClose: () => void }) {
  const asks = client === undefined && canFile;
  const board = useQuery(api.homes.projectsBoard);
  const clients = useQuery(api.homes.clientChoices, asks ? {} : "skip");
  const make = useMutation(api.delivery.addProject), ensure = useMutation(api.delivery.ensure);
  const [name, setName] = useState(""), [under, setUnder] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const go = async (run: () => Promise<string>) => { setBusy(true); setErr(null); try { const id = await run(); onClose(); navigate(`/delivery/${id}`); } catch (e) { setErr(errLine(e)); setBusy(false); } };
  const clientId = client ? client._id : asks && under !== "none" ? under : undefined;
  const ready = !!name.trim() && (!asks || !!under);
  const oneoff = client === null || (client === undefined && !canFile);
  return (
    <Modal onClose={onClose} label={oneoff ? "New one-off" : "New project"} width={480}>
      <form className="crm-dialog" onSubmit={(e) => { e.preventDefault(); if (ready && !busy) void go(() => make({ name, ...(clientId ? { clientId } : {}) })); }}>
        <DialogHeader eyebrow={client?.name ?? "Delivery"} title={oneoff ? "New one-off" : "New project"} body={`${oneoff ? "A project with no client. " : ""}It's added to your Projects page too. Nobody is emailed or invited.`} onClose={onClose} />
        <TextField label="Project's name" value={name} onChange={(e) => { setName(e.target.value); setErr(null); }} maxLength={120} error={err ?? undefined} autoFocus />
        {asks && <label className="wp-field"><span className="wp-field-label">Client</span><select className="input" value={under} onChange={(e) => setUnder(e.target.value)}>
          <option value="" disabled>Pick a client</option>{(clients ?? []).map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}<option value="none">No client (goes under One-offs)</option>
        </select></label>}
        <Have icon="briefcase" title="Or pick one you have" typed={name} busy={busy} on={(id) => void go(async () => { await ensure({ projectId: id }); return id; })}
          items={board?.projects.filter((p) => !have.has(p._id) && (client ? p.clientId === client._id : client === null ? !p.clientId : true)).map((p) => ({ _id: p._id, name: p.label, sub: p.client ?? "One-off" }))} />
        <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button variant="primary" type="submit" loading={busy} disabled={!ready}>Make project</Button></div>
      </form>
    </Modal>
  );
}
