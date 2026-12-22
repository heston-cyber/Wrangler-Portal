// Marketing › Ideas (D242): "Store and clip ideas with notes, and turn an idea into content in Flow." Cards of what's
// being kept; one opens in a window to read or change. The Clip button is a bookmark that opens this page with the form
// filled in (lib/marketing.ts). S9 has no frame for it, so it's built from the kit, as Notes was.
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import { linkProps, navigate } from "../../../lib/router";
import { clipCode, clipped, hostOf } from "../../../lib/marketing";
import { uniqueNames } from "../../../lib/noteList";
import { Menu, MenuItem, Modal, useConfirm, useToast } from "../../../ui/kit";
import { Button, Card, DialogHeader, EmptyState, PageHeader, Segmented, SkeletonRows, TextArea, TextField } from "../../../ui/wp";
import { Icon } from "../../../ui/Icon";
import { errLine } from "../../../ui/hold";
import type { MarketingPageProps } from "../live";
import { Crumbs, Drop, Files, Find, HomePick, HomeTag, PICTURES, TagField, copyText, useUploads, type Home, type Show } from "../shared/parts";

type Row = FunctionReturnType<typeof api.mktIdeas.list>["ideas"][number];
type Full = NonNullable<FunctionReturnType<typeof api.mktIdeas.get>>;
const PAGE = "/marketing/ideas";

export default function Ideas({ id, params }: MarketingPageProps) {
  const [shelf, setShelf] = useState<"kept" | "archive">("kept");
  const got = useQuery(api.mktIdeas.list, shelf === "archive" ? { archived: true } : {});
  const [toast, show] = useToast();
  const [typed, setTyped] = useState(""), [asked, setAsked] = useState(""), [tag, setTag] = useState<string | null>(null);
  useEffect(() => { const h = window.setTimeout(() => setAsked(typed.trim()), 250); return () => clearTimeout(h); }, [typed]);
  const found = useQuery(api.mktIdeas.search, asked ? { text: asked } : "skip");
  const last = useRef<Row[]>([]);
  if (found) last.current = found;
  const clip = clipped(params);
  const [adding, setAdding] = useState(false), [clipping, setClipping] = useState(false);
  const all = got?.ideas ?? [], tags = useMemo(() => uniqueNames(all.flatMap((i) => i.tags)), [all]);
  const list = asked ? found ?? last.current : all.filter((i) => !tag || i.tags.some((t) => t.toLowerCase() === tag.toLowerCase()));
  const shown = asked ? list : [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned));
  const close = () => { setAdding(false); if (id || clip) navigate(PAGE); };
  const bare = got !== undefined && !all.length && shelf === "kept" && !asked;
  return (
    <>
      <Crumbs page="Ideas" to={PAGE} />
      <div className="wp-page mk-page">
        <PageHeader eyebrow="Marketing" title="Ideas" sub="Keep what's worth making: a thought, a link, a picture." actions={<><Button icon="bookmark-plus" onClick={() => setClipping(true)}>Clip button</Button><Button variant="primary" icon="plus" onClick={() => setAdding(true)}>New idea</Button></>} />
        {got === undefined && !asked ? <Card label="Loading"><SkeletonRows n={4} /></Card> : bare ? (
          <>
            <div className="mk-bar"><Segmented label="Which ideas" value={shelf} onChange={setShelf} items={[{ key: "kept", label: "Kept" }, { key: "archive", label: "Archive" }]} /></div>
            <div className="wp-tablecard glass"><EmptyState icon="star" title="No ideas yet." body="Write one down, or add the Clip button to your browser and save pages as you find them." actions={<Button variant="primary" icon="plus" onClick={() => setAdding(true)}>New idea</Button>} /></div>
          </>
        ) : (
          <>
            <div className="mk-bar">
              <Find value={typed} onChange={setTyped} label="Search ideas" />
              <Segmented label="Which ideas" value={shelf} onChange={(k) => { setShelf(k); setTag(null); }} items={[{ key: "kept", label: "Kept" }, { key: "archive", label: "Archive" }]} />
              {tags.length > 0 && !asked && <Menu label="Tag" trigger={(p) => <button {...p} type="button" className="nt-view">{tag ? `#${tag}` : "All tags"}<Icon name="chevron-down" size={14} /></button>}>
                <MenuItem checked={!tag} onSelect={() => setTag(null)}>All tags</MenuItem>
                {tags.map((t) => <MenuItem key={t} checked={t === tag} onSelect={() => setTag(t)}>#{t}</MenuItem>)}
              </Menu>}
            </div>
            {shown.length ? <div className="mk-grid">{shown.map((i) => <IdeaCard key={i._id} i={i} />)}</div>
              : <p className="mk-none">{asked ? (found === undefined ? "Searching…" : `Nothing found for “${asked}”.`) : shelf === "archive" ? "Nothing archived. Ideas you're done with can be put here." : "No ideas with that tag."}</p>}
            {got?.more && !asked && <p className="mk-none">Older ideas aren't listed. Search finds them.</p>}
          </>
        )}
      </div>
      {clipping && <ClipDialog onClose={() => setClipping(false)} show={show} />}
      {id ? <OpenIdea key={id} ideaId={id} onClose={close} show={show} /> : (adding || clip) && <IdeaForm key={clip ? "clip" : "new"} start={clip ?? undefined} onClose={close} show={show} />}
      {toast}
    </>
  );
}

function IdeaCard({ i }: { i: Row }) {
  return (
    <a className="mk-card" {...linkProps(`${PAGE}/${i._id}`)}>
      {i.cover && <img className="cover" src={i.cover} alt="" loading="lazy" />}
      <span className="in">
        <span className="top"><b>{i.name}</b>{i.pinned && <Icon name="bookmark-plus" size={16} label="Pinned" />}</span>
        {i.snippet && <p>{i.snippet}</p>}
        {(i.link || i.tags.length > 0 || i.home) && <span className="foot">{i.link && hostOf(i.link) !== i.name && <span className="mk-tag"><Icon name="link" size={14} /><span>{hostOf(i.link)}</span></span>}<HomeTag home={i.home} />{i.tags.map((t) => <span key={t}>#{t}</span>)}</span>}
      </span>
    </a>
  );
}

function OpenIdea({ ideaId, onClose, show }: { ideaId: string; onClose: () => void; show: Show }) {
  const idea = useQuery(api.mktIdeas.get, { ideaId });
  if (idea) return <IdeaForm idea={idea} onClose={onClose} show={show} />;
  return <Modal onClose={onClose} label="Idea" width={620}>{idea === undefined ? <SkeletonRows n={4} /> : <EmptyState icon="star" title="This idea isn't here." body="It may have been deleted." actions={<Button onClick={onClose}>All ideas</Button>} />}</Modal>;
}

/** What was typed on a form the browser's Back button closed: it's there again when the form is opened next. */
type Draft = { title: string; text: string; link: string; tags: string[]; home: Home };
const drafts = new Map<string, { f: Draft; rev: number; waiting: File[]; made: string | null }>();

/** A new idea, one from the Clip button (start), or one that's already kept (idea). Words are saved together with Save;
 *  pictures on a kept idea are added and removed right away. */
function IdeaForm({ idea, start, onClose, show }: { idea?: Full; start?: { title: string; text: string; link: string }; onClose: () => void; show: Show }) {
  const create = useMutation(api.mktIdeas.create), save = useMutation(api.mktIdeas.save), mark = useMutation(api.mktIdeas.mark), remove = useMutation(api.mktIdeas.remove);
  const toArticle = useMutation(api.mktJournal.create), setKit = useMutation(api.mktKits.set), newKit = useMutation(api.mktKits.create);
  const up = useUploads("mktIdeas", show);
  const first = { title: idea?.title ?? start?.title ?? "", text: idea?.text ?? start?.text ?? "", link: idea?.link ?? start?.link ?? "", tags: idea?.tags ?? [] as string[], home: (idea?.home ?? null) as Home } satisfies Draft;
  const key = idea?._id ?? start?.link ?? "new", [draft] = useState(() => drafts.get(key));
  const [f, setF] = useState<Draft>(draft?.f ?? first), [base, setBase] = useState<Draft>(first), [rev, setRev] = useState(draft?.rev ?? idea?.rev ?? 0);
  // Pictures picked before it's kept go up when it is; one that doesn't stays here to try again (made: it's kept by then).
  const [waiting, setWaiting] = useState<File[]>(draft?.waiting ?? []), [made, setMade] = useState<string | null>(draft?.made ?? null);
  const [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const [ask, confirmNode] = useConfirm();
  const dirty = JSON.stringify(f) !== JSON.stringify(base), empty = !f.title.trim() && !f.text.trim() && !f.link.trim() && !waiting.length;
  const done = useRef(false), now = useRef<{ f: Draft; rev: number; waiting: File[]; made: string | null } | null>(null);
  now.current = !done.current && (dirty || waiting.length > 0) && !empty ? { f, rev, waiting, made } : null;
  useEffect(() => { drafts.delete(key); return () => { if (now.current && !done.current) drafts.set(key, now.current); }; }, [key]);
  const finish = () => { done.current = true; onClose(); };
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  // Someone else's change shows as long as nothing here is waiting to be saved.
  useEffect(() => { if (idea && idea.rev > rev && !dirty && !busy) { setF(first); setBase(first); setRev(idea.rev); } }, [idea?.rev]); // eslint-disable-line react-hooks/exhaustive-deps
  const words = () => ({ title: f.title, text: f.text, link: f.link, tags: f.tags });
  const homeArg = () => (f.home ? { type: f.home.type, id: f.home.id } : null);
  const leave = async () => { if (busy || ((dirty || waiting.length > 0 || (!idea && !!start)) && !empty && !(await ask({ title: idea || made ? "Leave without saving?" : "Leave without keeping it?", body: made && !dirty ? "The idea is kept, without the pictures that didn't upload." : "What you wrote here is thrown away.", yes: "Leave", danger: true })))) return; finish(); };
  /** Saves what's typed. False: it didn't, and says why. */
  const keep = async (): Promise<boolean> => {
    setErr("");
    const id = idea?._id ?? made;
    if (!id || !dirty) return true;
    const r = await save({ ideaId: id, rev, ...words(), ...(f.home?.id !== base.home?.id ? { home: homeArg() } : {}) });
    if (r.conflict) { setErr("Someone else changed this idea while you were writing. Copy anything you need, close it, and open it again."); return false; }
    setRev(r.rev); setBase(f);
    return true;
  };
  const go = async (work: () => Promise<void>) => { if (busy) return; setBusy(true); setErr(""); try { await work(); } catch (e) { setErr(errLine(e)); } finally { setBusy(false); } };
  const onSave = () => go(async () => {
    if (idea) { if (await keep()) { show("Saved."); finish(); } return; }
    let id = made;
    if (!id) { id = await create({ ...words(), ...(f.home ? { home: homeArg() } : {}) }); setMade(id); setBase(f); setRev(1); }
    else if (!(await keep())) return;
    const failed: File[] = [];
    for (const x of waiting) if (!(await up.add(id, [x])).length) failed.push(x);
    setWaiting(failed);
    if (failed.length) { setErr(`The idea is kept, but ${failed.length === 1 ? `${failed[0]!.name} didn't upload` : `${failed.length} pictures didn't upload`}. Try again, or take ${failed.length === 1 ? "it" : "them"} off.`); return; }
    show("Kept."); finish();
  });
  const addFiles = (files: File[]) => { if (idea) void up.add(idea._id, files); else setWaiting((w) => [...w, ...files]); };
  const article = () => go(async () => { if (await keep()) navigate(`/marketing/journal/${await toArticle({ ideaId: idea!._id })}`); });
  const archive = () => go(async () => { if (await keep()) { await mark({ ideaId: idea!._id, archived: !idea!.archived }); show(idea!.archived ? "Back in your ideas." : "Archived."); finish(); } });
  const del = async () => { if (await ask({ title: `Delete ${idea!.name}?`, body: "Its words and pictures are deleted for good. A creative kit that uses it goes on without it.", yes: "Delete", danger: true })) void go(async () => { await remove({ ideaId: idea!._id }); show("Deleted."); finish(); }); };
  return (
    <Modal onClose={() => void leave()} label={idea ? idea.name : "New idea"} width={620}>
      <form className="mk-dlg" onSubmit={(e) => { e.preventDefault(); if (!empty) void onSave(); }}>
        <DialogHeader eyebrow="Ideas" title={idea ? "Idea" : start ? "Clip this page" : "New idea"} onClose={() => void leave()} />
        <TextField label="Title" value={f.title} onChange={(e) => set({ title: e.target.value })} maxLength={200} placeholder="What is it?" autoFocus={!idea && window.innerWidth > 899} />
        <TextArea label="Notes" rows={5} value={f.text} onChange={(e) => set({ text: e.target.value })} maxLength={5000} placeholder="Why it's worth making, how you'd shoot it, the first line" />
        <TextField label="Link" inputMode="url" value={f.link} onChange={(e) => set({ link: e.target.value })} maxLength={2000} placeholder="Where you saw it" />
        {base.link && base.link === f.link && idea && <a className="mk-tag" href={base.link} target="_blank" rel="noreferrer"><Icon name="external" size={14} /><span>Open {hostOf(base.link)}</span></a>}
        <TagField tags={f.tags} onChange={(tags) => set({ tags })} />
        <HomePick home={f.home} onPick={(home) => set({ home })} />
        {idea && <Files files={idea.fileList} onRemove={async (x) => { if (await ask({ title: `Remove ${x.name}?`, body: "The file is deleted from this idea.", yes: "Remove", danger: true })) void up.remove(idea._id, x.id); }} />}
        {waiting.map((x, i) => <div key={i} className="mg-file"><Icon name="image" size={16} /><span className="nm">{x.name}</span><button type="button" className="icon-btn sm" aria-label={`Remove ${x.name}`} onClick={() => setWaiting((w) => w.filter((_, j) => j !== i))}><Icon name="close" size={14} /></button></div>)}
        <Drop onFiles={addFiles} busy={up.busy} accept={PICTURES}>Add pictures</Drop>
        {idea && idea.kits.length > 0 && <p className="mk-hint">In {idea.kits.map((k, i) => <span key={k._id}>{i > 0 && ", "}<a {...linkProps(`/marketing/kit/${k._id}`)}>{k.name}</a></span>)}</p>}
        {idea && idea.flows.length > 0 && <p className="mk-hint">Started: {idea.flows.map((k, i) => <span key={k._id}>{i > 0 && ", "}<a {...linkProps(`/marketing/flow/${k._id}`)}>{k.name}</a></span>)}</p>}
        {err && <p className="error" role="alert">{err}</p>}
        <div className="dfoot">
          {idea && <>
            <Menu label="More" side="top" trigger={(p) => <Button {...p} variant="ghost" icon="more">More</Button>}>
              <MenuItem icon={<Icon name="bookmark-plus" size={16} />} onSelect={() => void mark({ ideaId: idea._id, pinned: !idea.pinned }).catch((e) => show(errLine(e)))}>{idea.pinned ? "Unpin" : "Pin to the top"}</MenuItem>
              <MenuItem icon={<Icon name="layers" size={16} />} onSelect={() => void go(async () => { if (await keep()) { done.current = true; navigate(`/marketing/flow?idea=${idea._id}`); } })}>Start a flow</MenuItem>
              <MenuItem icon={<Icon name="note" size={16} />} onSelect={() => void article()}>Start an article</MenuItem>
              <KitItems used={idea.kits.map((k) => k._id as string)} onPick={(k) => void go(async () => { if (!(await keep())) return; if (k) { await setKit({ kitId: k.id, addIdea: idea._id }); show(`Added to ${k.name}.`); } else navigate(`/marketing/kit/${await newKit({ name: f.title.trim() || idea.name, ideaId: idea._id })}`); })} />
              <hr className="sep" />
              <MenuItem icon={<Icon name="archive" size={16} />} onSelect={() => void archive()}>{idea.archived ? "Take out of the archive" : "Archive"}</MenuItem>
              <MenuItem danger icon={<Icon name="trash" size={16} />} onSelect={() => void del()}>Delete</MenuItem>
            </Menu><span className="sp" /></>}
          <Button variant="ghost" onClick={() => void leave()}>{idea && !dirty ? "Close" : "Cancel"}</Button>
          <Button variant="primary" type="submit" loading={busy} disabled={empty || (!!idea && !dirty)}>{idea ? "Save" : "Keep it"}</Button>
        </div>
      </form>
      {confirmNode}
    </Modal>
  );
}

/** "Add to" each creative kit, in the menu: asked for only while it's open. */
function KitItems({ used, onPick }: { used: string[]; onPick: (k: { id: string; name: string } | null) => void }) {
  const kits = useQuery(api.mktKits.list, {});
  return (
    <>
      {(kits ?? []).slice(0, 8).map((k) => <MenuItem key={k._id} icon={<Icon name="palette" size={16} />} checked={used.includes(k._id)} disabled={used.includes(k._id)} onSelect={() => onPick({ id: k._id, name: k.name })}>Add to {k.name}</MenuItem>)}
      <MenuItem icon={<Icon name="palette" size={16} />} onSelect={() => onPick(null)}>New creative kit from it</MenuItem>
    </>
  );
}

function ClipDialog({ onClose, show }: { onClose: () => void; show: Show }) {
  const code = clipCode(window.location.origin);
  return (
    <Modal onClose={onClose} label="Clip button" width={520}>
      <div className="mk-dlg">
        <DialogHeader eyebrow="Ideas" title="Clip button" body="A bookmark for your browser. On any page, press it and the page's name, address and the words you've selected are filled in here. Nothing is saved until you press Keep it." onClose={onClose} />
        {/* React won't write a javascript: address itself; this one is ours, and only ever dragged or copied. */}
        <p className="mk-hint">On a computer, drag this to your bookmarks bar:</p>
        <p style={{ margin: 0 }}><a ref={(el) => el?.setAttribute("href", code)} className="btn" draggable onClick={(e) => { e.preventDefault(); show("Drag it to your bookmarks bar."); }}><Icon name="bookmark-plus" size={20} />Clip to WP</a></p>
        <p className="mk-hint">Or make a bookmark yourself: copy the button's address, add any bookmark, then edit it and paste this in as its address. That works on a phone too.</p>
        <div className="dfoot"><Button icon="copy" onClick={() => copyText(code, show, "Copied. Paste it as the bookmark's address.")}>Copy the address</Button><Button variant="primary" onClick={onClose}>Done</Button></div>
      </div>
    </Modal>
  );
}
