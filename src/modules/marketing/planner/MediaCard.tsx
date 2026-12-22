// A post's photos and videos: adding (MediaPicker.tsx), their order (drag, or a hold for the options), the cover frame, and
// a newer cut from Review. A file from Dropbox or an upload has no picture of its own, so the first person who opens the
// post makes a small one in the browser.
import { useEffect, useRef, useState } from "react";
import { useAction, useMutation } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { MAX_MEDIA } from "../../../../convex/lib/posts";
import { Button, DialogHeader } from "../../../ui/wp";
import { Icon } from "../../../ui/Icon";
import { Modal } from "../../../ui/kit";
import { errLine, type ItemSpec } from "../../../ui/hold";
import { DragScope, Holdable, dropZone, reorder } from "../../../ui/holdDrag";
import { clockText } from "../../../lib/format";
import { asJpg, pictureOf, send, smallPicture } from "./media";
import { MediaPicker } from "./MediaPicker";
import { Pic, type MediaItem, type Post } from "./parts";

const tried = new Set<string>(); // items this tab already tried to make a picture for

/** A link to play or show an item: a Dropbox file's is asked for when it's wanted. */
export function useMediaUrl(postId: string, m: MediaItem | undefined): { url: string | null; error: string | null } {
  const ask = useAction(api.posts.fileUrl);
  const [got, setGot] = useState<{ id: string; url: string | null; error: string | null } | null>(null);
  const id = m?.source === "dropbox" ? m.id : null;
  useEffect(() => {
    if (!id) return;
    let on = true;
    ask({ postId, mediaId: id }).then((url) => on && setGot({ id, url, error: null }), (e) => on && setGot({ id, url: null, error: errLine(e) }));
    return () => { on = false; };
  }, [id, postId, ask]);
  if (!m) return { url: null, error: null };
  if (m.source !== "dropbox") return { url: m.url, error: m.url ? null : m.gone ? "It was deleted from Review." : "It can't be played right now." };
  return got?.id === m.id ? got : { url: null, error: null };
}

export function MediaCard({ post, locked, tell }: { post: Post; locked: boolean; tell: (t: string) => void }) {
  const arrange = useMutation(api.posts.arrangeMedia), newest = useMutation(api.posts.useNewest), setCover = useMutation(api.posts.setCover), attachUrl = useMutation(api.posts.attachUrl), attach = useMutation(api.posts.attach);
  const fileUrl = useAction(api.posts.fileUrl);
  const [adding, setAdding] = useState(false), [open, setOpen] = useState<{ id: string; cover: boolean } | null>(null);
  const [sending, setSending] = useState<{ name: string; part: number }[]>([]);
  const list = post.mediaList, ids = list.map((m) => m.id), video = list.find((m) => m.kind === "video"), shown = list.find((m) => m.id === open?.id);
  const run = async (f: () => Promise<{ back: string | null } | null | unknown>) => { try { const r = await f() as { back?: string | null } | null; if (r?.back) tell(r.back); } catch (e) { tell(errLine(e)); } };
  const put = (next: string[]) => { if (next.join() !== ids.join()) void run(() => arrange({ postId: post._id, ids: next })); };
  const takeOff = (id: string) => void run(() => arrange({ postId: post._id, remove: [id] }));

  useEffect(() => {
    if (locked) return;
    for (const m of list) {
      if (m.hasThumb || tried.has(m.id)) continue;
      tried.add(m.id);
      void (async () => {
        try {
          const url = m.url ?? await fileUrl({ postId: post._id, mediaId: m.id });
          const pic = await smallPicture(url, m.kind);
          if (pic) await attach({ postId: post._id, storageId: await send(await attachUrl({ postId: post._id }), pic.blob), as: { kind: "thumb", mediaId: m.id, ...(pic.seconds ? { seconds: pic.seconds } : {}) } });
        } catch { /* the tile keeps its icon */ }
      })();
    }
  }, [ids.join(), locked]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveCover = async (m: MediaItem, at: number, blob: Blob | null) => {
    if (blob) {
      const r = await attach({ postId: post._id, storageId: await send(await attachUrl({ postId: post._id }), blob), as: { kind: "cover", mediaId: m.id, at } });
      if ("error" in r) throw new Error(r.error);
      if (r.back) tell(r.back);
    } else { const r = await setCover({ postId: post._id, cover: { mediaId: m.id, at } }); if (r.back) tell(r.back); }
  };
  const upload = async (files: File[]) => {
    for (const given of files) {
      const f = await asJpg(given); // Instagram takes only JPGs
      const row = { name: f.name, part: 0 };
      const show = () => setSending((s) => (s.includes(row) ? [...s] : [...s, row])), end = () => setSending((s) => s.filter((x) => x !== row));
      show();
      try {
        const r = await attach({ postId: post._id, storageId: await send(await attachUrl({ postId: post._id }), f, (p) => { row.part = p; show(); }), as: { kind: "media", name: f.name } });
        if ("error" in r) tell(r.error); else if (r.back) tell(r.back);
      } catch (e) { tell(e instanceof Error && /upload|connection/.test(e.message) ? e.message : errLine(e)); } finally { end(); }
    }
  };
  const spec = (m: MediaItem, i: number): ItemSpec => ({
    id: m.id, title: m.name, actions: [
      { key: "open", label: m.kind === "video" ? "Play" : "Open", icon: <Icon name={m.kind === "video" ? "play" : "eye"} size={16} />, run: () => setOpen({ id: m.id, cover: false }) },
      ...(locked ? [] : [
        ...(m.kind === "video" ? [{ key: "cover", label: "Pick the cover", icon: <Icon name="image" size={16} />, run: () => setOpen({ id: m.id, cover: true }) }] : []),
        ...(m.newer && post.canReview ? [{ key: "newer", label: `Use version ${m.newer}`, icon: <Icon name="refresh" size={16} />, run: () => run(() => newest({ postId: post._id, mediaId: m.id })) }] : []),
        ...(i > 0 ? [{ key: "left", label: "Move earlier", icon: <Icon name="arrow-left" size={16} />, run: () => put(ids.map((x, k) => (k === i - 1 ? m.id : k === i ? ids[i - 1]! : x))) }] : []),
        ...(i < ids.length - 1 ? [{ key: "right", label: "Move later", icon: <Icon name="arrow-right" size={16} />, run: () => put(ids.map((x, k) => (k === i + 1 ? m.id : k === i ? ids[i + 1]! : x))) }] : []),
        { key: "off", label: "Take it off", danger: true, icon: <Icon name="close" size={16} />, run: () => takeOff(m.id) },
      ]),
    ],
  });
  const from = (["review", "dropbox", "upload"] as const).filter((s) => list.some((m) => m.source === s)).map((s) => (s === "review" ? "Review" : s === "dropbox" ? "Dropbox" : "your uploads"));
  const full = list.length >= MAX_MEDIA;
  return (
    <section className="mkp-box" aria-label="Media">
      <h2>Media{from.length > 0 && <span className="hint r">From {from.join(" and ")}{list.length === 1 && ` · ${list[0]!.name}${list[0]!.version ? ` v${list[0]!.version}` : ""}`}</span>}{!locked && list.length > 0 && <Button size="sm" icon="plus" disabled={full} onClick={() => setAdding(true)}>Add media</Button>}</h2>
      <DragScope group="post-media" onDrop={(id, at) => put(reorder(ids, id, at.before))}>
        <div className="mkp-tiles" {...dropZone("post-media", "all", { line: true })}>
          {list.map((m, i) => <Tile key={m.id} m={m} spec={spec(m, i)} drag={!locked && list.length > 1} n={list.length > 1 ? i + 1 : null} onOpen={() => setOpen({ id: m.id, cover: false })} />)}
          {video && (post.cover || !locked) && (
            <button type="button" className="mkp-tile cover" disabled={locked} onClick={() => setOpen({ id: post.cover?.mediaId ?? video.id, cover: true })}>
              <Pic src={post.cover?.url ?? null} kind="photo" className="tall" />
              <span className="nm">Cover</span><span className="hint">{post.cover ? `Frame at ${clockText(post.cover.at)}` : "Pick a frame"}</span>
            </button>
          )}
          {sending.map((s, i) => <span key={i} className="mkp-tile" role="status"><span className="mkp-pic tall sending"><b>{Math.round(s.part * 100)}%</b><i style={{ width: `${s.part * 100}%` }} /></span><span className="nm">{s.name}</span><span className="hint">Uploading</span></span>)}
          {!locked && !full && <button type="button" className="mkp-tile add" onClick={() => setAdding(true)}><span className="mkp-pic tall"><Icon name="plus" size={20} />Add media</span></button>}
          {locked && !list.length && <p className="mkp-quiet">No media.</p>}
        </div>
      </DragScope>
      {adding && <MediaPicker post={post} onClose={() => setAdding(false)} onFiles={(f) => void upload(f)} tell={tell} />}
      {shown && <Viewer post={post} m={shown} cover={open!.cover && !locked} onClose={() => setOpen(null)} onCover={(at, blob) => saveCover(shown, at, blob)} />}
    </section>
  );
}

function Tile({ m, spec, drag, n, onOpen }: { m: MediaItem; spec: ItemSpec; drag: boolean; n: number | null; onOpen: () => void }) {
  const [ratio, setRatio] = useState(9 / 16);
  return (
    <Holdable as="div" id={m.id} spec={spec} drag={drag} className="mkp-tile" role="button" tabIndex={0} aria-label={`${m.name}. Open`} style={{ "--r": ratio } as React.CSSProperties}
      onClick={onOpen} onKeyDown={(e: React.KeyboardEvent) => { if (e.key === "Enter" && e.target === e.currentTarget) onOpen(); }} onLoadCapture={(e: React.SyntheticEvent) => { const i = e.target as HTMLImageElement; if (i.naturalHeight) setRatio(i.naturalWidth / i.naturalHeight); }}>
      <Pic src={m.thumb} kind={m.kind} seconds={m.seconds} className="tall" />
      {n && <b className="n">{n}</b>}
      <span className="nm">{m.name}</span>
      <span className={`hint${m.gone ? " over" : ""}`}>{m.gone ? "Deleted from Review" : m.newer ? `Version ${m.version} · ${m.newer} is out` : m.version ? `Version ${m.version}` : m.source === "dropbox" ? "Dropbox" : "Uploaded"}</span>
    </Holdable>
  );
}

/** Plays a video or shows a photo; for a cover, steps to a frame and keeps it. */
function Viewer({ post, m, cover, onClose, onCover }: { post: Post; m: MediaItem; cover: boolean; onClose: () => void; onCover: (at: number, blob: Blob | null) => Promise<void> }) {
  const { url, error } = useMediaUrl(post._id, m);
  const video = useRef<HTMLVideoElement>(null);
  const [plain, setPlain] = useState(false); // the site it's on doesn't let its frames be read: it still plays
  const [t, setT] = useState(post.cover?.mediaId === m.id ? post.cover.at : 0), [len, setLen] = useState(m.seconds ?? 0);
  const [busy, setBusy] = useState(false), [bad, setBad] = useState<string | null>(null);
  const seek = (x: number) => { setT(x); if (video.current) video.current.currentTime = x; };
  const keep = async () => {
    const v = video.current; if (!v) return;
    v.pause(); setBusy(true); setBad(null);
    try { await onCover(v.currentTime, plain ? null : await pictureOf(v, 1920)); onClose(); } catch (e) { setBad(errLine(e)); setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label={cover ? "Pick the cover" : m.name} width={560}>
      <div className="crm-dialog">
        <DialogHeader title={cover ? "Pick the cover" : m.name} body={cover ? "Move to the frame people should see first." : undefined} onClose={onClose} />
        <div className="mkp-view">
          {error ? <p className="error">{error}</p> : !url ? <p className="mkp-quiet">Opening…</p>
            : m.kind === "photo" ? <img src={url} alt={m.name} />
            : <video key={String(plain)} ref={video} src={url} {...(plain ? {} : { crossOrigin: "anonymous" as const })} controls={!cover} playsInline preload="auto" muted={cover}
                onError={() => (plain ? setBad("This browser can't play it. It can still be posted.") : setPlain(true))}
                onLoadedMetadata={(e) => { setLen(e.currentTarget.duration || 0); if (cover) e.currentTarget.currentTime = t || 0.01; }} />}
        </div>
        {cover && m.kind === "video" && url && <label className="mkp-scrub"><span>{clockText(t)}</span><input type="range" aria-label="Frame" min={0} max={len || 1} step={1 / 30} value={t} onChange={(e) => seek(+e.target.value)} /><span>{clockText(len)}</span></label>}
        {bad && <p className="error" role="alert">{bad}</p>}
        {cover && <div className="dfoot"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!url} onClick={() => void keep()}>Use this frame</Button></div>}
      </div>
    </Modal>
  );
}
