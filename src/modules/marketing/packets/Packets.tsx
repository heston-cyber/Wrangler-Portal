// Marketing › Packets (D242): "A client's or project's finished brand work and assets, ready to reuse in Flow." The list,
// and one packet open: what's in it, and its view-only link for the client (off until it's turned on).
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import { linkProps, navigate } from "../../../lib/router";
import { changedAt } from "../../../lib/noteList";
import { useAutosave } from "../../../lib/useAutosave";
import { Menu, MenuItem, Modal, useConfirm, useToast } from "../../../ui/kit";
import { Button, Card, DialogHeader, EmptyState, PageHeader, SkeletonRows, StatusChip, TextArea, TextField } from "../../../ui/wp";
import { Icon, type IconName } from "../../../ui/Icon";
import { errLine } from "../../../ui/hold";
import type { MarketingPageProps } from "../live";
import { Crumbs, Drop, Find, HomePick, HomeTag, Part, Said, SaveTrouble, TitleBox, Unsaved, copyText, plural, useUploads, type Home, type Show } from "../shared/parts";

type Packet = NonNullable<FunctionReturnType<typeof api.mktPackets.get>>;
type Item = Packet["items"][number];
type Points = "brandKit" | "video" | "delivery" | "doc" | "style" | "article";
const PAGE = "/marketing/packets";
const KINDS: Record<Item["kind"], [string, IconName]> = { brandKit: ["Brand kit", "swatch"], video: ["Final cut or video", "video"], delivery: ["Delivery", "package"], doc: ["Creative doc", "document"], style: ["Creative kit", "palette"], article: ["Article", "note"], link: ["Link", "link"], file: ["File", "upload"], words: ["Words", "quote"] };
const ADD: Points[] = ["brandKit", "video", "delivery", "article", "style", "doc"];

export default function Packets({ id }: MarketingPageProps) {
  const [toast, show] = useToast();
  return <>{id ? <OpenPacket key={id} packetId={id} show={show} /> : <List show={show} />}{toast}</>;
}

function List({ show }: { show: Show }) {
  const got = useQuery(api.mktPackets.list, {});
  const [adding, setAdding] = useState(false), [t, setT] = useState("");
  const shown = (got ?? []).filter((p) => `${p.name} ${p.home?.name ?? ""} ${p.about}`.toLowerCase().includes(t.trim().toLowerCase()));
  const add = <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>New packet</Button>;
  return (
    <>
      <Crumbs page="Packets" to={PAGE} />
      <div className="wp-page mk-page">
        <PageHeader eyebrow="Marketing" title="Packets" sub="Finished work for a client or project, in one place to use again." actions={add} />
        {got === undefined ? <Card label="Loading"><SkeletonRows n={3} /></Card> : !got.length ? <div className="wp-tablecard glass"><EmptyState icon="package" title="No packets yet." body="Put a client's brand kit, final cuts, links and files together, and share them with the client if you like." actions={add} /></div> : (
          <>
            <div className="mk-bar"><Find value={t} onChange={setT} label="Search packets" /></div>
            {shown.length ? <div className="mk-grid">{shown.map((p) => (
              <a key={p._id} className="mk-card" {...linkProps(`${PAGE}/${p._id}`)}><span className="in"><span className="top"><b>{p.name}</b><Unsaved id={p._id} />{p.shared && <StatusChip tone="success">Link on</StatusChip>}</span>{p.about && <p>{p.about}</p>}
                <span className="foot"><span>{p.items ? plural(p.items, "thing") : "Empty"}{p.cuts ? ` · ${plural(p.cuts, "video")}` : ""}{p.files ? ` · ${plural(p.files, "file")}` : ""}</span><HomeTag home={p.home} /><span>{changedAt(p.updatedAt)}</span></span></span></a>
            ))}</div> : <p className="mk-none">Nothing found for “{t.trim()}”.</p>}
          </>
        )}
      </div>
      {adding && <NewPacket onClose={() => setAdding(false)} show={show} />}
    </>
  );
}
function NewPacket({ onClose, show }: { onClose: () => void; show: Show }) {
  const create = useMutation(api.mktPackets.create);
  const [name, setName] = useState(""), [home, setHome] = useState<Home>(null), [busy, setBusy] = useState(false);
  const say = name.trim() || home?.name || "";
  const go = async () => { if (!say || busy) return; setBusy(true); try { navigate(`${PAGE}/${await create({ name: say, ...(home ? { home: { type: home.type, id: home.id } } : {}) })}`); } catch (e) { show(errLine(e)); setBusy(false); } };
  return (
    <Modal onClose={onClose} label="New packet" width={440}>
      <form className="mk-dlg" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <DialogHeader eyebrow="Packets" title="New packet" onClose={onClose} />
        <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder={home?.name ?? "Spring launch"} autoFocus />
        <HomePick home={home} onPick={setHome} />
        <div className="dfoot"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" loading={busy} disabled={!say}>Create</Button></div>
      </form>
    </Modal>
  );
}

function OpenPacket({ packetId, show }: { packetId: string; show: Show }) {
  const p = useQuery(api.mktPackets.get, { packetId });
  if (p) return <Sheet p={p} show={show} />;
  return <><Crumbs page="Packets" to={PAGE} here="" /><div className="wp-page mk-page">{p === undefined ? <SkeletonRows n={6} /> : <EmptyState icon="package" title="This packet isn't here." body="It may have been deleted." actions={<Button onClick={() => navigate(PAGE)}>All packets</Button>} />}</div></>;
}

function Sheet({ p, show }: { p: Packet; show: Show }) {
  const save = useMutation(api.mktPackets.save), create = useMutation(api.mktPackets.create), setHome = useMutation(api.mktPackets.setHome), edit = useMutation(api.mktPackets.editItem), share = useMutation(api.mktPackets.share), remove = useMutation(api.mktPackets.remove);
  const up = useUploads("mktPackets", show);
  const [ask, confirmNode] = useConfirm();
  const s = useAutosave({ id: p._id, value: { name: p.name, about: p.about }, rev: p.rev, save: (v, rev) => save({ packetId: p._id, rev, ...v }), called: (v) => v.name, say: show,
    asNew: async (v) => { const name = `${v.name.slice(0, 100) || "Packet"} (my version)`; await save({ packetId: await create({ name }), rev: 1, about: v.about, name }); } });
  const [picking, setPicking] = useState<Points | null>(null), [writing, setWriting] = useState<{ kind: "link" | "words"; item?: Item } | null>(null), [busy, setBusy] = useState(false);
  const did = (w: Promise<unknown>, said?: string) => void w.then(() => { if (said) show(said); }, (e) => show(errLine(e)));
  const on = !!p.share?.on, link = p.share?.token ? `${location.origin}/pk/${p.share.token}` : "", seen = p.items.filter((i) => i.onLink).length;
  const turn = async (to: boolean) => {
    if (busy) return;
    if (!to && !(await ask({ title: "Turn off the link?", body: "Anyone who has it can't open the packet any more. If you turn it on again it gets a new address.", yes: "Turn it off", danger: true }))) return;
    setBusy(true);
    try { const token = await share({ packetId: p._id, on: to }); if (to && token) copyText(`${location.origin}/pk/${token}`, show, "The link is on, and copied."); else show("The link is off."); } catch (e) { show(errLine(e)); } finally { setBusy(false); }
  };
  const move = async (h: Home) => {
    if ((h?.id ?? null) === (p.home?.id ?? null)) return;
    if (on && !(await ask({ title: "Change who it's for?", body: "The link is on. It turns off, so the person who has it now doesn't see what you add for someone else.", yes: "Change it", danger: false }))) return;
    did(setHome({ packetId: p._id, home: h && { type: h.type, id: h.id } }).then((r) => { if (r.linkOff) show("Changed, and the link is off."); }));
  };
  const take = async (i: Item) => { if (i.kind !== "file" || (await ask({ title: `Remove ${i.title}?`, body: "The file is deleted from this packet.", yes: "Remove", danger: true }))) did(edit({ packetId: p._id, itemId: i.id, remove: true })); };
  const del = async () => { if (!(await ask({ title: `Delete ${p.name}?`, body: `Its files, links and words are deleted for good${on ? ", and its link stops working" : ""}. The videos, brand kits and articles it points to stay where they are.`, yes: "Delete", danger: true }))) return; const back = s.drop(); try { await remove({ packetId: p._id }); show("Deleted."); navigate(PAGE); } catch (e) { back(); show(errLine(e)); } };
  return (
    <>
      <Crumbs page="Packets" to={PAGE} here={s.value.name || "Untitled"} />
      <div className="wp-page mk-page reading"><div className="mk-open">
        <a className="wp-setback nt-back" {...linkProps(PAGE)}><Icon name="arrow-left" size={20} />Packets</a>
        <header className="nt-head"><Said state={s.state} at={p.updatedAt} /><span className="sp" />
          <Menu label="Packet options" align="end" trigger={(x) => <button {...x} type="button" className="nt-tool" aria-label="Packet options"><Icon name="more" size={16} /></button>}><MenuItem danger icon={<Icon name="trash" size={16} />} onSelect={() => void del()}>Delete</MenuItem></Menu></header>
        <SaveTrouble s={s} ask={ask} what="packet" />
        <TitleBox value={s.value.name} onChange={(name) => s.set({ name })} label="Name" />
        <div className="mk-line"><HomePick home={p.home} onPick={(h) => void move(h)} /></div>
        <TextArea aria-label="About" rows={2} maxLength={2000} value={s.value.about} onChange={(e) => s.set({ about: e.target.value })} placeholder="What it's for. The client sees this if you share the link." />

        <Part title="What's in it" action={<Menu label="Add" align="end" trigger={(x) => <Button {...x} size="sm" variant="primary" icon="plus">Add</Button>}>
          {ADD.map((k) => <MenuItem key={k} icon={<Icon name={KINDS[k][1]} size={16} />} onSelect={() => setPicking(k)}>{KINDS[k][0]}</MenuItem>)}
          <hr className="sep" />
          <MenuItem icon={<Icon name="link" size={16} />} onSelect={() => setWriting({ kind: "link" })}>Website, post or other link</MenuItem>
          <MenuItem icon={<Icon name="quote" size={16} />} onSelect={() => setWriting({ kind: "words" })}>Brand voice or other words</MenuItem>
        </Menu>}>
          {p.items.length > 0 ? <div className="mk-items">{p.items.map((i, n) => <ItemRow key={i.id} i={i} first={!n} last={n === p.items.length - 1} linkOn={on}
            onMove={(move) => did(edit({ packetId: p._id, itemId: i.id, move }))} onTeam={() => did(edit({ packetId: p._id, itemId: i.id, team: !i.team }), i.team ? "It can be on the link again." : "Only your team sees it now.")} onEdit={() => setWriting({ kind: i.kind as "link" | "words", item: i })} onRemove={() => void take(i)} />)}</div>
            : <p className="mk-none">Nothing in it yet. Add work that's already in the portal, or drop in files.</p>}
          <Drop onFiles={(f) => void up.add(p._id, f)} busy={up.busy}>Add files, up to 25 MB each</Drop>
        </Part>

        <Part title="Client's link" note="View only. No sign-in.">
          <div className="mk-link">
            <span className="wd"><b>{on ? "The link is on" : "The link is off"}</b><span>{on ? `Anyone with it sees ${seen === p.items.length ? "everything in this packet" : `${seen} of ${plural(p.items.length, "thing")}`}, and downloads its files.${link ? "" : " There's something on it you can't open yourself, so you don't get its address."}` : seen ? `Turned on, a client with it would see ${seen === p.items.length ? "everything in this packet" : `${seen} of ${plural(p.items.length, "thing")}`}.` : "Nobody outside your team can open this packet."}</span></span>
            {link && <><Button size="sm" icon="copy" onClick={() => copyText(link, show, "The link is copied.")}>Copy link</Button><a className="btn sm" href={link} target="_blank" rel="noreferrer"><Icon name="eye" size={16} />See it</a></>}
            <Button size="sm" variant={on ? "ghost" : "secondary"} loading={busy} onClick={() => void turn(!on)}>{on ? "Turn off" : "Turn on"}</Button>
          </div>
          <p className="mk-hint">Creative docs, creative kits, deliveries, unpublished articles and anything you mark for the team only are never on it. Videos show by name and picture; share the video itself from Review.</p>
        </Part>
      </div></div>
      {picking && <Pick p={p} kind={picking} onClose={() => setPicking(null)} show={show} />}
      {writing && <Write p={p} kind={writing.kind} item={writing.item} onClose={() => setWriting(null)} />}
      {confirmNode}
    </>
  );
}

function ItemRow({ i, first, last, linkOn, onMove, onTeam, onEdit, onRemove }: { i: Item; first: boolean; last: boolean; linkOn: boolean; onMove: (m: "up" | "down") => void; onTeam: () => void; onEdit: () => void; onRemove: () => void }) {
  const [kind, icon] = KINDS[i.kind], ok = i.state === "ok";
  const title = ok ? i.title : i.state === "gone" ? `${kind}: not here any more` : `${kind}: you can't open this one`;
  const why = !ok ? null : i.team ? "Team only" : i.onLink ? null : "Not on the link";
  return (
    <div className={`mk-item${ok ? "" : " off"}`}>
      {i.picture ? <img className="pic" src={i.picture} alt="" loading="lazy" /> : i.colors.length ? <span className="pic colors" aria-hidden>{i.colors.map((c, n) => <i key={n} style={{ background: c }} />)}</span> : <span className="pic"><Icon name={icon} size={20} /></span>}
      <span style={{ minWidth: 0 }}>
        {i.to ? <a className="tt" {...linkProps(i.to)}>{title}</a> : i.url ? <a className="tt" href={i.url} target="_blank" rel="noreferrer">{title}</a> : <span className="tt">{title}</span>}
        <span className="sb">{i.sub && <span>{i.sub}</span>}{why && <span className="no">{why}</span>}</span>
        {i.text && <p className="wd">{i.text}</p>}
      </span>
      <Menu label={`Options for ${title}`} align="end" trigger={(x) => <button {...x} type="button" className="nt-tool" aria-label={`Options for ${title}`}><Icon name="more" size={16} /></button>}>
        {(i.kind === "link" || i.kind === "words") && <MenuItem icon={<Icon name="edit" size={16} />} onSelect={onEdit}>Edit</MenuItem>}
        {!first && <MenuItem icon={<Icon name="arrow-up" size={16} />} onSelect={() => onMove("up")}>Move up</MenuItem>}
        {!last && <MenuItem icon={<Icon name="arrow-down" size={16} />} onSelect={() => onMove("down")}>Move down</MenuItem>}
        <MenuItem icon={<Icon name={i.team ? "eye" : "eye-off"} size={16} />} onSelect={onTeam}>{i.team ? "Let the client's link show it" : linkOn ? "Take it off the client's link" : "Team only"}</MenuItem>
        <hr className="sep" /><MenuItem danger icon={<Icon name={i.kind === "file" ? "trash" : "close"} size={16} />} onSelect={onRemove}>Remove</MenuItem>
      </Menu>
    </div>
  );
}

const PICK: Record<Points, [string, string]> = { brandKit: ["Add a brand kit", "No brand kits you can open."], video: ["Add a video", "No videos you can open."], delivery: ["Add a delivery", "No deliveries you can open."], doc: ["Add a creative doc", "No creative docs you can open."], style: ["Add a creative kit", "No creative kits yet."], article: ["Add an article", "No articles yet."] };
function Pick({ p, kind, onClose, show }: { p: Packet; kind: Points; onClose: () => void; show: Show }) {
  const got = useQuery(api.mktPackets.choices, { packetId: p._id, kind });
  const add = useMutation(api.mktPackets.addItem);
  const [t, setT] = useState(""), [busy, setBusy] = useState("");
  const q = t.trim().toLowerCase(), shown = (got ?? []).filter((c) => `${c.name} ${c.sub}`.toLowerCase().includes(q)).slice(0, 100);
  const pick = async (ref: string, name: string) => { if (busy) return; setBusy(ref); try { await add({ packetId: p._id, kind, ref }); show(`${name} is in the packet.`); } catch (e) { show(errLine(e)); } finally { setBusy(""); } };
  return (
    <Modal onClose={onClose} label={PICK[kind][0]} width={520}>
      <div className="mk-dlg">
        <DialogHeader eyebrow={p.name} title={PICK[kind][0]} body={p.home && kind !== "brandKit" ? `The ones for ${p.home.name} come first.` : undefined} onClose={onClose} />
        <Find value={t} onChange={setT} label="Search" />
        <div className="mk-choices">{shown.map((c) => <button key={c.ref} type="button" className="mk-choice" disabled={!!busy} onClick={() => void pick(c.ref, c.name)}><span>{c.name}</span><span className="sb">{c.sub}</span><Icon name="plus" size={16} /></button>)}{kind === "doc" && got && got.length >= 100 && <p className="mk-none">The newest docs are listed. An older one shows once its project or client is this packet's.</p>}{!shown.length && <p className="mk-none">{!got ? "Loading…" : q ? "Nothing by that name." : p.items.some((i) => i.kind === kind) ? "They're all in the packet." : PICK[kind][1]}</p>}</div>
        <div className="dfoot"><Button variant="primary" onClick={onClose}>Done</Button></div>
      </div>
    </Modal>
  );
}
function Write({ p, kind, item, onClose }: { p: Packet; kind: "link" | "words"; item?: Item; onClose: () => void }) {
  const put = useMutation(api.mktPackets.putItem);
  const [title, setTitle] = useState(item?.title ?? ""), [url, setUrl] = useState(item?.url ?? ""), [text, setText] = useState(item?.text ?? ""), [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const go = async () => { if (busy) return; setBusy(true); setErr(""); try { await put({ packetId: p._id, kind, title, ...(item ? { itemId: item.id } : {}), ...(kind === "link" ? { url } : { text }) }); onClose(); } catch (e) { setErr(errLine(e)); setBusy(false); } };
  const head = kind === "link" ? (item ? "Edit the link" : "Add a link") : item ? "Edit the words" : "Add words";
  return (
    <Modal onClose={onClose} label={head} width={520}>
      <form className="mk-dlg" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <DialogHeader eyebrow={p.name} title={head} onClose={onClose} />
        {kind === "link" ? <><TextField label="Address" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} maxLength={2000} placeholder="harborcoffee.com" autoFocus /><TextField label="Name (optional)" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} placeholder="Website" /></>
          : <><TextField label="Name" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} placeholder="Brand voice" autoFocus /><TextArea label="Words" rows={8} value={text} onChange={(e) => setText(e.target.value)} maxLength={5000} /></>}
        {err && <p className="error" role="alert">{err}</p>}
        <div className="dfoot"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" loading={busy} disabled={kind === "link" ? !url.trim() : !text.trim()}>{item ? "Save" : "Add"}</Button></div>
      </form>
    </Modal>
  );
}
