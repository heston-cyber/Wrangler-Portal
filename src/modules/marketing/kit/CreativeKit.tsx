// Marketing › Creative kit (D242): "A style direction built from reference media and your saved ideas, to inform Flow."
// The list of kits, and one kit open as a page that saves as it's typed.
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import { linkProps, navigate } from "../../../lib/router";
import { linkFrom } from "../../../lib/noteList";
import { QUESTIONS, briefOf, hostOf, type Answers } from "../../../lib/marketing";
import { useAutosave } from "../../../lib/useAutosave";
import { Menu, MenuItem, Modal, useConfirm, useToast } from "../../../ui/kit";
import { Button, Card, DialogHeader, EmptyState, PageHeader, SkeletonRows, StatusChip, TextArea, TextField } from "../../../ui/wp";
import { Icon } from "../../../ui/Icon";
import { errLine } from "../../../ui/hold";
import type { MarketingPageProps } from "../live";
import { Crumbs, Drop, Files, HomePick, HomeTag, PICTURES, Part, Said, SaveTrouble, TitleBox, Unsaved, copyText, plural, useUploads, type Show } from "../shared/parts";

type Kit = NonNullable<FunctionReturnType<typeof api.mktKits.get>>;
type Row = FunctionReturnType<typeof api.mktKits.list>[number];
type Swatch = { hex: string; name?: string };
const PAGE = "/marketing/kit";

export default function CreativeKit({ id }: MarketingPageProps) {
  const [toast, show] = useToast();
  return <>{id ? <OpenKit key={id} kitId={id} show={show} /> : <Kits show={show} />}{toast}</>;
}

function Kits({ show }: { show: Show }) {
  const kits = useQuery(api.mktKits.list, {});
  const [adding, setAdding] = useState(false);
  return (
    <>
      <Crumbs page="Creative kit" to={PAGE} />
      <div className="wp-page mk-page">
        <PageHeader eyebrow="Marketing" title="Creative kit" sub="The style you're going for, built from pictures and ideas you've saved." actions={<Button variant="primary" icon="plus" onClick={() => setAdding(true)}>New creative kit</Button>} />
        {kits === undefined ? <Card label="Loading"><SkeletonRows n={3} /></Card> : !kits.length ? (
          <div className="wp-tablecard glass"><EmptyState icon="palette" title="No creative kits yet." body="A creative kit is a direction: who it's for, how it feels, how it looks. It can sit on a brand kit, but it isn't one." actions={<Button variant="primary" icon="plus" onClick={() => setAdding(true)}>New creative kit</Button>} /></div>
        ) : <div className="mk-grid" style={{ marginTop: 24 }}>{kits.map((k) => <KitCard key={k._id} k={k} />)}</div>}
      </div>
      {adding && <NewKit onClose={() => setAdding(false)} show={show} />}
    </>
  );
}
function KitCard({ k }: { k: Row }) {
  const bits = [k.answered ? `${k.answered} of ${QUESTIONS.length} answered` : "", k.ideas ? plural(k.ideas, "idea") : ""].filter(Boolean);
  return (
    <a className="mk-card" {...linkProps(`${PAGE}/${k._id}`)}>
      {k.pictures.length ? <span className="mk-strip">{k.pictures.map((p) => <img key={p} src={p} alt="" loading="lazy" />)}</span> : k.colors.length ? <span className="mk-strip" aria-hidden>{k.colors.map((c, i) => <i key={i} style={{ background: c.hex }} />)}</span> : <span className="mk-strip empty"><Icon name="palette" size={24} /></span>}
      <span className="in">
        <span className="top"><b>{k.name}</b><Unsaved id={k._id} />{k.inUse && <StatusChip tone="success">In use</StatusChip>}</span>
        {k.pictures.length > 0 && k.colors.length > 0 && <span className="mk-dots" aria-hidden>{k.colors.map((c, i) => <i key={i} style={{ background: c.hex }} />)}</span>}
        <span className="foot"><span>{bits.join(" · ") || "Nothing in it yet"}</span><HomeTag home={k.home} /></span>
      </span>
    </a>
  );
}
function NewKit({ onClose, show }: { onClose: () => void; show: Show }) {
  const create = useMutation(api.mktKits.create);
  const [name, setName] = useState(""), [busy, setBusy] = useState(false);
  const go = async () => { if (!name.trim() || busy) return; setBusy(true); try { navigate(`${PAGE}/${await create({ name })}`); } catch (e) { show(errLine(e)); setBusy(false); } };
  return (
    <Modal onClose={onClose} label="New creative kit" width={440}>
      <form className="mk-dlg" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <DialogHeader eyebrow="Creative kit" title="New creative kit" onClose={onClose} />
        <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Warm and handmade" autoFocus />
        <div className="dfoot"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" loading={busy} disabled={!name.trim()}>Create</Button></div>
      </form>
    </Modal>
  );
}

function OpenKit({ kitId, show }: { kitId: string; show: Show }) {
  const kit = useQuery(api.mktKits.get, { kitId });
  if (kit) return <KitSheet kit={kit} show={show} />;
  return <><Crumbs page="Creative kit" to={PAGE} here="" /><div className="wp-page mk-page">{kit === undefined ? <SkeletonRows n={6} /> : <EmptyState icon="palette" title="This creative kit isn't here." body="It may have been deleted." actions={<Button onClick={() => navigate(PAGE)}>All creative kits</Button>} />}</div></>;
}

type Words = { name: string; answers: Answers; colors: Swatch[]; lines: string[]; links: { url: string; label: string }[] };
const wordsOf = (k: Kit): Words => ({ name: k.name, answers: k.answers, colors: k.colors, lines: k.lines, links: k.links });

function KitSheet({ kit, show }: { kit: Kit; show: Show }) {
  const save = useMutation(api.mktKits.save), create = useMutation(api.mktKits.create), set = useMutation(api.mktKits.set), remove = useMutation(api.mktKits.remove);
  const up = useUploads("mktKits", show);
  const [ask, confirmNode] = useConfirm();
  // The lines are typed as one box; blank ones are dropped when it's saved, not while someone is typing.
  const [lines, setLines] = useState<string | null>(null);
  const s = useAutosave<Words>({
    id: kit._id, value: wordsOf(kit), rev: kit.rev, save: (v, rev) => save({ kitId: kit._id, rev, ...v }),
    onSwap: () => setLines(null), // the box shows theirs too, never our older words over it
    asNew: async (v) => { const name = `${v.name.slice(0, 100) || "Creative kit"} (my version)`; await save({ kitId: await create({ name }), rev: 1, ...v, name }); },
    called: (v) => v.name, say: show,
  });
  const v = s.value;
  const one = (p: Omit<Parameters<typeof set>[0], "kitId">, said?: string) => void set({ kitId: kit._id, ...p }).then(() => { if (said) show(said); }, (e) => show(errLine(e)));
  const del = async () => { if (!(await ask({ title: `Delete ${kit.name}?`, body: "Its answers, colours and pictures are deleted for good. The ideas in it stay in Ideas.", yes: "Delete", danger: true }))) return; const back = s.drop(); try { await remove({ kitId: kit._id }); show("Deleted."); navigate(PAGE); } catch (e) { back(); show(errLine(e)); } };
  return (
    <>
      <Crumbs page="Creative kit" to={PAGE} here={v.name || "Untitled"} />
      <div className="wp-page mk-page reading"><div className="mk-open">
        <a className="wp-setback nt-back" {...linkProps(PAGE)}><Icon name="arrow-left" size={20} />Creative kit</a>
        <header className="nt-head"><Said state={s.state} at={kit.updatedAt} /><span className="sp" />
          {kit.inUse ? <StatusChip tone="success">In use</StatusChip> : <Button size="sm" onClick={() => one({ inUse: true }, "This is the kit in use now.")}>Use this one</Button>}
          <Button size="sm" icon="copy" onClick={() => copyText(briefOf({ ...v, ideas: kit.ideas, brand: kit.brand?.to ? kit.brand : null }), show, "Copied as a brief.")}>Copy as a brief</Button>
          <Menu label="Kit options" align="end" trigger={(p) => <button {...p} type="button" className="nt-tool" aria-label="Kit options"><Icon name="more" size={16} /></button>}>
            {kit.inUse && <MenuItem icon={<Icon name="close" size={16} />} onSelect={() => one({ inUse: false })}>Stop using it</MenuItem>}
            <MenuItem danger icon={<Icon name="trash" size={16} />} onSelect={() => void del()}>Delete</MenuItem>
          </Menu></header>
        <SaveTrouble s={s} ask={ask} what="kit" />
        <TitleBox value={v.name} onChange={(name) => s.set({ name })} label="Name" />
        <div className="mk-line"><HomePick home={kit.home} onPick={(h) => one({ home: h && { type: h.type, id: h.id } })} /></div>

        <Part title="Direction">
          <div className="mk-two">{QUESTIONS.map(([k, label, eg]) => <TextArea key={k} label={label} rows={3} maxLength={2000} placeholder={eg} value={v.answers[k] ?? ""} onChange={(e) => s.set({ answers: { ...v.answers, [k]: e.target.value } })} />)}</div>
        </Part>

        <Part title="Reference pictures" note="Stills, frames, posters: anything with the right feel.">
          <Files files={kit.files} onRemove={async (f) => { if (await ask({ title: `Remove ${f.name}?`, body: "The file is deleted from this kit.", yes: "Remove", danger: true })) void up.remove(kit._id, f.id); }} />
          <Drop onFiles={(f) => void up.add(kit._id, f)} busy={up.busy} accept={PICTURES}>Add pictures</Drop>
        </Part>

        <Part title="Ideas" note="From your Ideas page." action={<IdeaMenu used={kit.ideas.map((i) => i._id as string)} onPick={(i) => one({ addIdea: i })} />}>
          {kit.ideas.length ? <div className="mk-grid">{kit.ideas.map((i) => (
            <div key={i._id} className="mk-card">{i.cover && <img className="cover" src={i.cover} alt="" loading="lazy" />}<span className="in"><span className="top"><b><a {...linkProps(`/marketing/ideas/${i._id}`)}>{i.name}</a></b><button type="button" className="icon-btn sm" aria-label={`Take ${i.name} out of the kit`} title="Take it out of the kit" onClick={() => one({ dropIdea: i._id })}><Icon name="close" size={14} /></button></span>{i.text && i.text !== i.name && <p>{i.text}</p>}{i.link && <span className="foot">{hostOf(i.link)}</span>}</span></div>
          ))}</div> : <p className="mk-none">No ideas in it yet.</p>}
        </Part>

        <Part title="Colours"><Colors colors={v.colors} onChange={(colors) => s.set({ colors })} /></Part>

        <Part title="Lines and words" note="Phrases to reuse, one on each line.">
          <TextArea aria-label="Lines and words" rows={4} value={lines ?? v.lines.join("\n")} placeholder={"Made slowly, on purpose\nCome see how it's done"} onChange={(e) => { setLines(e.target.value); s.set({ lines: e.target.value.split("\n") }); }} onBlur={() => setLines(null)} />
        </Part>

        <Part title="Links" note="Films, accounts and pages to look at.">
          {v.links.map((l, i) => <div key={i} className="mg-file"><Icon name="link" size={16} /><a className="nm" href={linkFrom(l.url) ?? undefined} target="_blank" rel="noreferrer">{l.label || hostOf(l.url)}</a><span className="by">{hostOf(l.url)}</span><button type="button" className="icon-btn sm" aria-label={`Remove ${l.label || l.url}`} onClick={() => s.set({ links: v.links.filter((_, j) => j !== i) })}><Icon name="close" size={14} /></button></div>)}
          <LinkAdd onAdd={(l) => s.set({ links: [...v.links, l] })} />
        </Part>

        <Part title="Brand under it" note="The brand's own logo, colours and fonts." action={<BrandMenu kit={kit} onPick={(brand) => one({ brand })} />}>
          {kit.brand ? <div className="mk-brand"><b>{kit.brand.name}</b>{kit.brand.colors.length > 0 && <span className="dots">{kit.brand.colors.slice(0, 8).map((c, i) => <i key={i} style={{ background: c.hex }} title={c.name || c.hex} />)}</span>}{(kit.brand.fonts.heading || kit.brand.fonts.body) && <span className="secondary">{[kit.brand.fonts.heading, kit.brand.fonts.body].filter(Boolean).join(" and ")}</span>}{kit.brand.tone.length > 0 && <span className="secondary">{kit.brand.tone.join(", ")}</span>}<span className="sp" />{kit.brand.to && <a className="btn sm ghost" {...linkProps(kit.brand.to)}>Open</a>}</div> : <p className="mk-none">No brand kit picked.</p>}
        </Part>
      </div></div>
      {confirmNode}
    </>
  );
}

function Colors({ colors, onChange }: { colors: Swatch[]; onChange: (c: Swatch[]) => void }) {
  const [t, setT] = useState(""), [bad, setBad] = useState(false);
  const add = () => { const h = t.trim().replace(/^#?/, "#"), full = /^#[0-9a-f]{3}$/i.test(h) ? `#${[...h.slice(1)].map((c) => c + c).join("")}` : h; if (!/^#[0-9a-f]{6}$/i.test(full)) { setBad(true); return; } onChange([...colors, { hex: full.toUpperCase() }]); setT(""); };
  const put = (i: number, p: Partial<Swatch>) => onChange(colors.map((c, j) => (j === i ? { ...c, ...p } : c)));
  return (
    <>
      {colors.length > 0 && <div className="mk-swatches">{colors.map((c, i) => (
        <div key={i} className="mk-swatch"><label style={{ background: c.hex }} title="Change this colour"><input type="color" value={c.hex.toLowerCase()} aria-label={`Change ${c.name || c.hex}`} onChange={(e) => put(i, { hex: e.target.value.toUpperCase() })} /></label>
          <input className="nm" value={c.name ?? ""} maxLength={40} placeholder="Name" aria-label={`Name for ${c.hex}`} onChange={(e) => put(i, { name: e.target.value })} /><span className="hx">{c.hex}</span>
          <button type="button" className="x" aria-label={`Remove ${c.name || c.hex}`} onClick={() => onChange(colors.filter((_, j) => j !== i))}><Icon name="close" size={14} /></button></div>
      ))}</div>}
      {colors.length < 24 && <form className="mk-add" onSubmit={(e) => { e.preventDefault(); add(); }}><input className="input" value={t} maxLength={9} onChange={(e) => { setT(e.target.value); setBad(false); }} placeholder="#3B2A20" aria-label="Colour code" aria-invalid={bad} /><Button type="submit" icon="plus" disabled={!t.trim()}>Add</Button></form>}
      {bad && <p className="error" role="alert">That isn't a colour code. It looks like #3B2A20.</p>}
    </>
  );
}
function LinkAdd({ onAdd }: { onAdd: (l: { url: string; label: string }) => void }) {
  const [t, setT] = useState(""), [bad, setBad] = useState(false);
  const add = () => { const url = linkFrom(t); if (!url || !/^https?:/i.test(url)) { setBad(true); return; } onAdd({ url, label: hostOf(url) }); setT(""); };
  return <><form className="mk-add" onSubmit={(e) => { e.preventDefault(); add(); }}><input className="input" inputMode="url" value={t} maxLength={2000} onChange={(e) => { setT(e.target.value); setBad(false); }} placeholder="Paste a link" aria-label="Link" aria-invalid={bad} /><Button type="submit" icon="plus" disabled={!t.trim()}>Add</Button></form>{bad && <p className="error" role="alert">That isn't a web address.</p>}</>;
}
function IdeaMenu({ used, onPick }: { used: string[]; onPick: (id: string) => void }) {
  return <Menu label="Add an idea" align="end" trigger={(p) => <Button {...p} size="sm" icon="plus">Add an idea</Button>}><IdeaItems used={used} onPick={onPick} /></Menu>;
}
function IdeaItems({ used, onPick }: { used: string[]; onPick: (id: string) => void }) {
  const c = useQuery(api.mktKits.choices, {});
  const [t, setT] = useState("");
  const shown = (c?.ideas ?? []).filter((i) => `${i.name} ${i.tags.join(" ")}`.toLowerCase().includes(t.trim().toLowerCase())).slice(0, 40);
  return (
    <><div className="mg-menufield"><input className="input sm" autoFocus={window.innerWidth > 899} value={t} onChange={(e) => setT(e.target.value)} placeholder="Find an idea" aria-label="Find an idea" maxLength={100} /></div>
      <div className="nt-options">{shown.map((i) => <MenuItem key={i._id} keepOpen checked={used.includes(i._id)} disabled={used.includes(i._id)} onSelect={() => onPick(i._id)}>{i.name}</MenuItem>)}{!shown.length && <p className="nt-none">{!c ? "Loading…" : c.ideas.length ? "Nothing by that name." : "Save some on the Ideas page first."}</p>}</div></>
  );
}
function BrandMenu({ kit, onPick }: { kit: Kit; onPick: (b: { kind: "business" | "client" | "kit"; id?: string } | null) => void }) {
  return <Menu label="Pick a brand kit" align="end" trigger={(p) => <Button {...p} size="sm">{kit.brand ? "Change" : "Pick a brand kit"}</Button>}><BrandItems kit={kit} onPick={onPick} /></Menu>;
}
function BrandItems({ kit, onPick }: Parameters<typeof BrandMenu>[0]) {
  const c = useQuery(api.mktKits.choices, {});
  return (
    <><div className="nt-options">{(c?.brands ?? []).map((b) => <MenuItem key={`${b.kind}${b.id}`} checked={kit.brand?.kind === b.kind && kit.brand.id === b.id} onSelect={() => onPick({ kind: b.kind, ...(b.id ? { id: b.id } : {}) })}>{b.name} · {b.sub}</MenuItem>)}{!c?.brands.length && <p className="nt-none">{!c ? "Loading…" : "No brand kits you can open."}</p>}</div>
      {kit.brand && <><hr className="sep" /><MenuItem icon={<Icon name="close" size={16} />} onSelect={() => onPick(null)}>No brand kit</MenuItem></>}</>
  );
}
