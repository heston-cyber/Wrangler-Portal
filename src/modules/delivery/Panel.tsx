// The owner's right-hand panel (C-097): the link to what's open (the whole page, or one folder), what people with it may
// do, how the page looks, and its security. Every switch saves as it's pressed and is checked on the server.
import { useEffect, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { DateInput } from "../../ui/pickers";
import { Icon, type IconName } from "../../ui/Icon";
import { Menu, MenuItem, useConfirm } from "../../ui/kit";
import { Button, IconButton, Segmented, SkeletonRows, StatusChip, Toggle } from "../../ui/wp";
import { errLine } from "../../ui/hold";
import { ago } from "../../lib/format";
import { linkProps } from "../../lib/router";
import { AskName, DownloadsCard, type Data } from "./dialogs";
import { copyText, linkUrl, longDay, pathOf, plural, usd, type GFolder, type Mark } from "./model";

type D = NonNullable<Data["delivery"]>;
type LinkRow = NonNullable<ReturnType<typeof useLinks>>[number];
type Change = Omit<Parameters<ReturnType<typeof useMutation<typeof api.deliveryLinks.update>>>[0], "linkId">;
export const useLinks = (deliveryId: string) => useQuery(api.deliveryLinks.list, { deliveryId });

export function Panel({ g, d, here, items, go, show, onClose, onDialog }: { g: Data; d: D; here: GFolder | null; items: GFolder[]; /** opens a folder (null: the whole page) */ go: (folder: string | null) => void; show: (t: string) => void; onClose: () => void; onDialog: (k: "publish" | "renew" | "term") => void }) {
  const [tab, setTab] = useState<"share" | "links" | "about">("share");
  const [picked, setPicked] = useState<string | null>(null); // the link the Share tab is on
  return (
    <aside className="dv-panel" aria-label="Sharing and settings">
      <div className="ph"><Segmented label="Panel" value={tab} onChange={setTab} items={[{ key: "share", label: "Share" }, { key: "links", label: "Links" }, { key: "about", label: "Details" }]} /><span className="sp" /><IconButton icon="close" label="Close this panel" iconSize={16} className="sm" bare onClick={onClose} /></div>
      {tab === "share" ? <Share key={here?._id ?? "all"} d={d} here={here} picked={picked} setPicked={setPicked} show={show} onDialog={onDialog} />
        : tab === "links" ? <Links d={d} here={here} items={items} show={show} onEdit={(l) => { setPicked(l._id); setTab("share"); if ((l.itemId ?? null) !== (here?._id ?? null)) go(l.itemId ?? null); }} />
        : <About g={g} d={d} onDialog={onDialog} />}
    </aside>
  );
}

const DELETE = { title: "Delete this link?", body: "Its address stops working for good, and the comments left through it go too. To close it for a while, turn it off instead." };
const openedText = (l: LinkRow) => (l.opens ? `Opened ${plural(l.opens, "time")}${l.openedAt ? `, last ${ago(l.openedAt)}` : ""}` : "Not opened yet");

/** Every link to this delivery (Heston, Dec 22: "a little link manager tab"): the whole page's and each folder's, the ones
 *  that are on first. One that's off stays here, to turn on again. */
function Links({ d, here, items, show, onEdit }: { d: D; here: GFolder | null; items: GFolder[]; show: (t: string) => void; onEdit: (l: LinkRow) => void }) {
  const all = useLinks(d._id);
  const create = useMutation(api.deliveryLinks.create), update = useMutation(api.deliveryLinks.update), remove = useMutation(api.deliveryLinks.remove);
  const [ask, askNode] = useConfirm();
  const [naming, setNaming] = useState<null | "new" | LinkRow>(null);
  const failed = (e: unknown) => show(errLine(e));
  const opens = (l: LinkRow) => (l.itemId ? pathOf(items, l.itemId).map((x) => x.title).join(" › ") || "A removed folder" : "The whole page");
  const over = (l: LinkRow) => !!l.expiresAt && l.expiresAt < Date.now();
  const gone = (l: LinkRow) => !!l.itemId && !items.some((i) => i._id === l.itemId); // its folder was removed: it can only be deleted
  const works = (l: LinkRow) => l.on && !over(l) && !gone(l);
  const rows = [...(all ?? [])].sort((a, b) => Number(works(b)) - Number(works(a)) || b.createdAt - a.createdAt);
  const on = rows.filter(works).length;
  const copy = async (l: LinkRow) => show((await copyText(linkUrl(l.token))) ? "Link copied." : linkUrl(l.token));
  const del = async (l: LinkRow) => { if (await ask({ ...DELETE, yes: "Delete" })) void remove({ linkId: l._id }).then(() => show("Link deleted."), failed); };
  const card = (l: LinkRow) => {
    const name = l.name ?? opens(l), end = l.expiresAt ? longDay(dayOf(l.expiresAt)) : null;
    return (
      <li key={l._id} className={works(l) ? undefined : "off"}>
        <div className="row strong"><span className="l" title={name}>{name}</span><Toggle label={`${name}: link on`} checked={l.on && !gone(l)} disabled={gone(l)} onChange={(v) => void update({ linkId: l._id, on: v }).then(() => show(v ? "Link on." : "Link off. Its address stays the same."), failed)} /></div>
        <p className="what">{[gone(l) ? "Its folder was removed, so it can't be turned on again" : l.name ? `Opens ${l.itemId ? opens(l) : "the whole page"}` : null, openedText(l)].filter(Boolean).join(" · ")}</p>
        <p className="what tags">{!l.on ? <span>Off</span> : null}{l.password && <span><Icon name="lock" size={14} />Password</span>}{end && <span className={over(l) ? "bad" : undefined}>{over(l) ? "Ended" : "Ends"} {end}</span>}<span>{l.downloads ? "Downloads on" : "View only"}</span></p>
        <div className="acts">
          <Button size="sm" variant="ghost" icon="link" disabled={!works(l)} onClick={() => void copy(l)}>Copy</Button>
          <Button size="sm" variant="ghost" icon="edit" disabled={gone(l)} onClick={() => onEdit(l)}>Edit</Button>
          <Button size="sm" variant="ghost" icon="trash" onClick={() => void del(l)}>Delete</Button>
          <span className="sp" />
          <Menu align="end" label={name} trigger={(p) => <button type="button" className="icon-btn sm bare" aria-label={`More about ${name}`} {...p}><Icon name="more" size={16} /></button>}>
            <MenuItem icon={<Icon name="external" size={16} />} disabled={!works(l)} onSelect={() => window.open(linkUrl(l.token), "_blank", "noopener")}>Open its page</MenuItem>
            <MenuItem icon={<Icon name="edit" size={16} />} onSelect={() => setNaming(l)}>{l.name ? "Rename…" : "Name it…"}</MenuItem>
          </Menu>
        </div>
      </li>
    );
  };
  return (
    <>
      <div className="pb">
        {all === undefined ? <section><SkeletonRows n={3} /></section>
          : !rows.length ? <section><h3>No links yet</h3><p className="what">Make one for the whole page, or open a folder and make one for just that folder.</p></section>
          : <><p className="count">{on ? `${plural(on, "link")} on` : "No links on"}{rows.length > on ? `, ${rows.length - on} off or ended` : ""}</p><ul className="dv-links">{rows.map(card)}</ul></>}
      </div>
      <div className="pf one"><Button size="sm" icon="plus" disabled={all === undefined} onClick={() => setNaming("new")}>{here ? `New link to ${here.title}` : "New link to the whole page"}</Button></div>
      {naming && <AskName title={naming === "new" ? "New link" : "Name this link"} body={naming === "new" ? "Name it for who it's for. It starts on, with downloads on and no password. Only you see the name." : "Only you see the name."} label="Name" start={naming === "new" ? "" : naming.name ?? ""} yes={naming === "new" ? "Make it" : "Save"} onClose={() => setNaming(null)}
        save={async (name) => { if (naming === "new") await create({ deliveryId: d._id, name, ...(here ? { itemId: here._id as Id<"deliveryItems"> } : {}) }); else await update({ linkId: naming._id, name }); }} />}
      {askNode}
    </>
  );
}

function Share({ d, here, picked: pickedId, setPicked, show, onDialog }: { d: D; here: GFolder | null; picked: string | null; setPicked: (id: string) => void; show: (t: string) => void; onDialog: (k: "publish") => void }) {
  const all = useLinks(d._id);
  const create = useMutation(api.deliveryLinks.create), update = useMutation(api.deliveryLinks.update), remove = useMutation(api.deliveryLinks.remove);
  const setLook = useMutation(api.delivery.setLook);
  const [ask, askNode] = useConfirm();
  const [naming, setNaming] = useState<null | "new" | "rename">(null);
  const [busy, setBusy] = useState(false);
  const mine = (all ?? []).filter((l) => (l.itemId ?? null) === (here?._id ?? null));
  const l = mine.find((x) => x._id === pickedId) ?? mine.find((x) => x.on) ?? mine[0] ?? null;
  // A change keeps the panel on the link it was made to: turned off, it would otherwise give way to another one that's on.
  const save = (c: Change) => { if (!l) return; setPicked(l._id); void update({ linkId: l._id, ...c }).catch((e) => show(errLine(e))); };
  const make = async (name?: string) => { const r = await create({ deliveryId: d._id, ...(here ? { itemId: here._id as Id<"deliveryItems"> } : {}), ...(name ? { name } : {}) }); setPicked(r.linkId); return r; };
  const flip = async (on: boolean) => { if (l) { save({ on }); return; } if (busy) return; setBusy(true); try { await make(); } catch (e) { show(errLine(e)); } setBusy(false); };
  const copy = async () => { if (l) show((await copyText(linkUrl(l.token))) ? "Link copied." : linkUrl(l.token)); };
  const live = !!l?.on, over = !!l?.expiresAt && l.expiresAt < Date.now();
  const look = (c: Omit<Parameters<typeof setLook>[0], "deliveryId">) => void setLook({ deliveryId: d._id, ...c }).catch((e) => show(errLine(e)));
  const may = (k: "downloads" | "comments" | "details" | "versions", icon: IconName, label: string) => <Row icon={icon} label={label}><Toggle label={label} checked={!!l?.[k]} disabled={!l} onChange={(on) => save({ [k]: on })} /></Row>;
  return (
    <>
      <div className="pb">
        {(d.state !== "published" || d.waiting > 0) && <div className="pnote">
          <p>{d.state === "draft" ? "Nothing is published yet, so a link shows an empty page." : d.state === "ended" ? "This delivery has ended, so its links are closed." : `${plural(d.waiting, "new file or folder", "new files and folders")} not on the page yet.`}</p>
          {d.state !== "ended" && <button type="button" onClick={() => onDialog("publish")}>Publish</button>}
        </div>}
        <section>
          <Row strong label="Link visibility"><Toggle label="Link visibility" checked={live} disabled={busy || all === undefined} onChange={(on) => void flip(on)} /></Row>
          <p className="what">{here ? <>Shows only <b>{here.title}</b> and what's inside it.</> : "Shows everything on this page."}</p>
          <div className={`url${live ? "" : " off"}`}><span>{l && live ? linkUrl(l.token).replace(/^https?:\/\//, "") : "Turn on to see the link"}</span><button type="button" disabled={!live} aria-label="Copy the link" onClick={() => void copy()}><Icon name="copy" size={16} /></button></div>
          {l && <div className="which">
            {mine.length > 1 ? <select className="input sm" value={l._id} onChange={(e) => setPicked(e.target.value)} aria-label="Which link">{mine.map((x, i) => <option key={x._id} value={x._id}>{x.name ?? `Link ${i + 1}`}{x.on ? "" : " (off)"}</option>)}</select> : <span>{openedText(l)}</span>}
            <Menu align="end" label="This link" trigger={(p) => <button type="button" className="icon-btn sm bare" aria-label="More about this link" {...p}><Icon name="more" size={16} /></button>}>
              <MenuItem icon={<Icon name="plus" size={16} />} onSelect={() => setNaming("new")}>Another link…</MenuItem>
              <MenuItem icon={<Icon name="edit" size={16} />} onSelect={() => setNaming("rename")}>Name this link…</MenuItem>
              <MenuItem danger icon={<Icon name="trash" size={16} />} onSelect={async () => { if (await ask({ ...DELETE, yes: "Delete" })) void remove({ linkId: l._id }).then(() => show("Link deleted."), (e) => show(errLine(e))); }}>Delete this link…</MenuItem>
            </Menu>
          </div>}
          {l && mine.length > 1 && <p className="what">{openedText(l)}.</p>}
        </section>
        <section aria-disabled={!l}>
          <h3>Allow users to</h3>
          {may("downloads", "download", "Download files")}
          {may("comments", "note", "Comment")}
          {may("details", "info", "See file details")}
          {may("versions", "layers", "See older versions")}
        </section>
        <section>
          <h3>Customize layout</h3>
          <p className="what">Changes show right away, for everyone.</p>
          <Pick label="Layout" value={d.page.layout} items={[["fit", "Fit"], ["fill", "Fill"]]} on={(v) => look({ layout: v })} />
          <Pick label="Display" value={d.page.display} items={[["grid", "Grid"], ["list", "List"]]} on={(v) => look({ display: v })} />
          <Pick label="Card size" value={d.page.size} items={[["s", "Small"], ["m", "Medium"], ["l", "Large"]]} on={(v) => look({ size: v })} />
        </section>
        <section aria-disabled={!l}>
          <h3>Security</h3>
          <Ends key={`e${l?._id}`} l={l} live={!!l} save={save} />
          <Password key={`p${l?._id}`} l={l} live={!!l} set={(passcode) => { setPicked(l!._id); return update({ linkId: l!._id, passcode }); }} show={show} />
          <Marks key={`w${l?._id}`} l={l} live={!!l} save={save} />
        </section>
      </div>
      <div className="pf">
        <Button size="sm" icon="external" disabled={!live} onClick={() => window.open(linkUrl(l!.token), "_blank", "noopener")}>Open page</Button>
        <Button size="sm" variant="primary" icon="link" disabled={!live || over} onClick={() => void copy()}>Copy link</Button>
      </div>
      {naming && <AskName title={naming === "new" ? "Another link" : "Name this link"} body={naming === "new" ? "Its own password, end date and settings, separate from the others." : "Only you see the name."} label="Name" start={naming === "rename" ? l?.name ?? "" : ""} yes={naming === "new" ? "Make it" : "Save"} onClose={() => setNaming(null)} save={(name) => (naming === "new" ? make(name) : update({ linkId: l!._id, name }))} />}
      {askNode}
    </>
  );
}

const Row = ({ icon, label, strong, children }: { icon?: IconName; label: string; strong?: boolean; children: React.ReactNode }) => <div className={`row${strong ? " strong" : ""}`}>{icon && <Icon name={icon} size={16} />}<span className="l">{label}</span>{children}</div>;
function Pick<K extends string>({ label, value, items, on, disabled }: { label: string; value: K; items: Array<[K, string]>; on: (v: K) => void; disabled?: boolean }) {
  return <Row label={label}><select className="input sm" value={value} disabled={disabled} onChange={(e) => on(e.target.value as K)} aria-label={label}>{items.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Row>;
}

const dayOf = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
function Ends({ l, live, save }: { l: LinkRow | null; live: boolean; save: (c: Change) => void }) {
  const [open, setOpen] = useState(false);
  const set = (day: string) => { if (!/^\d{4}-\d\d-\d\d$/.test(day)) return; const [y, m, d] = day.split("-").map(Number); if (y < 2000) return; save({ expiresAt: new Date(y, m - 1, d, 23, 59, 59).getTime() }); setOpen(false); };
  const over = !!l?.expiresAt && l.expiresAt < Date.now();
  if (open) return <Row label="Ends on"><span onBlur={(e) => { if (!(e.relatedTarget as Element | null)?.closest(".pick-pop")) setOpen(false); }}><DateInput className="input sm" min={dayOf(Date.now())} value={l?.expiresAt ? dayOf(l.expiresAt) : ""} required autoFocus aria-label="The link's last day" onChange={(e) => set(e.target.value)} /></span></Row>;
  return <Row label="Link expiration">{l?.expiresAt ? <><button type="button" className={`val${over ? " bad" : ""}`} disabled={!live} onClick={() => setOpen(true)}>{over ? "Ended " : ""}{longDay(dayOf(l.expiresAt))}</button><button type="button" className="x" aria-label="Remove the end date" disabled={!live} onClick={() => save({ expiresAt: null })}><Icon name="close" size={14} /></button></> : <Button size="sm" disabled={!live} onClick={() => setOpen(true)}>Add</Button>}</Row>;
}
function Password({ l, live, set, show }: { l: LinkRow | null; live: boolean; set: (p: string | null) => Promise<unknown>; show: (t: string) => void }) {
  const [open, setOpen] = useState(false), [p, setP] = useState(""), [err, setErr] = useState<string | null>(null);
  if (open) return (
    <form className="pass" onSubmit={(e) => { e.preventDefault(); set(p).then(() => { setOpen(false); setP(""); setErr(null); show("Password set. Send it to them separately from the link."); }, (x) => setErr(errLine(x))); }}>
      <input className="input sm" value={p} onChange={(e) => setP(e.target.value)} placeholder="At least 8 characters" aria-label="The link's password" autoComplete="off" autoFocus maxLength={100} />
      {err && <p className="err" role="alert">{err}</p>}
      <div><Button size="sm" variant="ghost" onClick={() => { setOpen(false); setErr(null); setP(""); }}>Cancel</Button><Button size="sm" type="submit" disabled={p.trim().length < 8}>Set password</Button></div>
    </form>
  );
  return <Row label="Password">{l?.password ? <><button type="button" className="val" disabled={!live} onClick={() => setOpen(true)}><Icon name="lock" size={14} />On · Change</button><button type="button" className="x" aria-label="Remove the password" disabled={!live} onClick={() => void set(null).then(() => show("Password removed."), (e) => show(errLine(e)))}><Icon name="close" size={14} /></button></> : <Button size="sm" disabled={!live} onClick={() => setOpen(true)}>Add</Button>}</Row>;
}
const WHERE: Array<[Mark["position"], string]> = [["center", "Center"], ["tile", "Repeated"], ["tl", "Top left"], ["tr", "Top right"], ["bl", "Bottom left"], ["br", "Bottom right"]];
const SIZES = [12, 16, 20, 24, 32, 42, 56, 72];
function Marks({ l, live, save }: { l: LinkRow | null; live: boolean; save: (c: Change) => void }) {
  const w = (l?.watermark ?? null) as Mark | null;
  const [open, setOpen] = useState(!!w), [text, setText] = useState(w?.text ?? "");
  useEffect(() => { if (w) { setOpen(true); setText(w.text); } }, [w?.text]); // eslint-disable-line react-hooks/exhaustive-deps
  const put = (c: Partial<Mark>) => { const n = { text: text.trim(), position: "center" as const, size: 24, ...w, ...c }; if (n.text) save({ watermark: n }); };
  return <>
    <Row label="Watermark"><Toggle label="Watermark" checked={open} disabled={!live} onChange={(on) => { setOpen(on); if (!on && w) save({ watermark: null }); if (on && text.trim()) put({}); }} /></Row>
    {open && live && <div className="marks">
      <Row label="Text"><input className="input sm" value={text} maxLength={80} placeholder="Your words" aria-label="The watermark's words" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} onBlur={() => { const t = text.trim(); if (t && t !== w?.text) put({ text: t }); if (!t && w) setText(w.text); }} /></Row>
      <Pick label="Position" value={w?.position ?? "center"} items={WHERE} disabled={!w} on={(position) => put({ position })} />
      <Row label="Font size"><select className="input sm" value={w?.size ?? 24} disabled={!w} aria-label="Font size" onChange={(e) => put({ size: Number(e.target.value) })}>{[...new Set([...SIZES, w?.size ?? 24])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}px</option>)}</select></Row>
      <p className="what">It shows over pictures and videos on the page. Downloaded files stay clean.</p>
    </div>}
  </>;
}

/** Kept until, the renewal, who can see it signed in, and who downloaded what. */
function About({ g, d, onDialog }: { g: Data; d: D; onDialog: (k: "renew" | "term") => void }) {
  const left = d.keptUntil ? Math.round((Date.parse(`${d.keptUntil}T12:00:00Z`) - Date.now()) / 86_400_000) : null;
  return (
    <div className="pb">
      <section>
        <Row strong label="Status">{d.state === "draft" ? <StatusChip tone="neutral">Draft</StatusChip> : d.state === "ended" ? <StatusChip tone="neutral">Ended</StatusChip> : d.changed ? <StatusChip tone="accent">Unpublished changes</StatusChip> : <StatusChip tone="success">Published</StatusChip>}</Row>
        <Row icon="folder" label="Project"><a className="val" {...linkProps(`/projects/${g.project._id}`)}>{g.project.label}</a></Row>
        {g.project.client && <Row icon="building" label="Client"><a className="val" {...linkProps(`/clients/${g.project.client._id}`)}>{g.project.client.name}</a></Row>}
      </section>
      <section>
        <Row strong label="Kept until"><Button size="sm" onClick={() => onDialog("term")}>Change</Button></Row>
        <b className="big">{d.keptUntil ? longDay(d.keptUntil) : `${plural(d.termYears, "year")} from publishing`}</b>
        <p className="what">{plural(d.termYears, "year")} included, then {usd(d.priceCents)} a year to keep it. The usual term and price are in Settings.</p>
        {left !== null && left <= 30 && d.state !== "ended" && <Button size="sm" onClick={() => onDialog("renew")}>Renewal…</Button>}
        {d.renewal && <p className="what">{d.renewal.status === "kept" ? (d.renewalInvoiceId ? <>{d.renewal.by ?? "The client"} chose Keep it. Their invoice is drafted: <a {...linkProps(`/payments/invoices/${d.renewalInvoiceId}`)}>open it and send it</a>. Paid, it adds the year.</> : `${d.renewal.by ?? "The client"} chose Keep it. Send them the invoice, then mark it renewed.`) : d.renewal.status === "declined" ? `${d.renewal.by ?? "The client"} said No thanks.` : d.renewal.status === "offered" ? "Renewal offered in their Delivery." : d.renewal.status === "free" ? "Kept another year, free." : d.renewal.status === "ending" ? "Letting it end." : "Renewed."}</p>}
      </section>
      <section>
        <h3>Who sees it signed in</h3>
        <p className="what">The people who can open this project, as in Review.</p>
        {d.people.map((e) => <div key={e} className="who">{e}</div>)}
        {d.people.length === 0 && <p className="what">Nobody yet. Share the project with the client, or send a link.</p>}
      </section>
      <DownloadsCard projectId={g.project._id} />
    </div>
  );
}
