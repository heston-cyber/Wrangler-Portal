// One file open over the whole screen: play it, look at it, step through the rest, read its details, comment on it, and
// (when the link allows) see its older versions. Dark in both looks, so nothing competes with the picture.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Icon } from "../../ui/Icon";
import { Menu, MenuItem } from "../../ui/kit";
import { errLine } from "../../ui/hold";
import { ago } from "../../lib/format";
import { bytesText } from "../../lib/download";
import { readGuestName, writeGuestName } from "../../lib/viewer";
import { KIND_ICON, Pic, useView, Watermark } from "./files";
import { clock, tagOf, type GFile, type Mark } from "./model";

/** Who can talk about a file here: someone with a link, or the owner (who sees what every link's people said). */
export type Talking = { as: "guest"; token: string; proof?: string } | { as: "owner"; deliveryId: string };

export function Viewer({ files, at, go, mark, details, talking, download, onClose }: {
  files: GFile[]; at: string; go: (id: string) => void; mark?: Mark | null; details: boolean; talking?: Talking;
  download?: (x: GFile, versionId?: string) => void; onClose: () => void;
}) {
  const i = Math.max(0, files.findIndex((x) => x._id === at)), x = files[i];
  const [older, setOlder] = useState<{ of: string; id: string; number: number } | null>(null);
  const [side, setSide] = useState<null | "info" | "talk">(null);
  const box = useRef<HTMLDivElement>(null);
  const film = useRef<HTMLDivElement>(null);
  const startX = useRef<number | null>(null);
  const old = x && older?.of === x._id ? older : null;
  const step = (n: number) => { const to = files[i + n]; if (to) go(to._id); };
  useEffect(() => {
    const was = document.activeElement as HTMLElement | null;
    box.current?.focus();
    const scroll = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = scroll; was?.focus?.(); };
  }, []);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName) || document.querySelector(".menu, .dialog")) return;
      if (e.key === "Escape") { e.stopPropagation(); onClose(); }
      if ((e.target as HTMLElement).tagName === "VIDEO") return; // the arrows move through the video then
      if (e.key === "ArrowRight") step(1);
      if (e.key === "ArrowLeft") step(-1);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  });
  useEffect(() => { film.current?.querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "center" }); }, [at]);
  if (!x) return null;
  const facts = ([["Type", tagOf(x.name)], ["Size", x.size && !old ? bytesText(x.size) : null], ["Length", x.seconds ? clock(x.seconds) : null], ["Dimensions", x.pixels ?? null], ["Version", old ? String(old.number) : x.version ? String(x.version) : null], ["Added", x.at ?? x.createdAt ? new Date((x.at ?? x.createdAt)!).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : null]] as Array<[string, string | null]>).filter((f): f is [string, string] => !!f[1]);
  return createPortal(
    <div className="dv-view" role="dialog" aria-modal="true" aria-label={x.name} ref={box} tabIndex={-1}>
      <header>
        <span className="t"><b>{x.name}</b><span>{files.length > 1 ? `${i + 1} of ${files.length}` : tagOf(x.name)}</span></span>
        {!!x.older?.length && <Menu align="end" label="Versions" trigger={(p) => <button type="button" className="vb" {...p}><Icon name="layers" size={16} />{old ? `Version ${old.number}` : "Latest"}</button>}>
          <MenuItem checked={!old} onSelect={() => setOlder(null)}>Latest{x.version ? ` (version ${x.version})` : ""}</MenuItem>
          {x.older.map((v) => <MenuItem key={v._id} checked={old?.id === v._id} onSelect={() => setOlder({ of: x._id, id: v._id, number: v.number })}>Version {v.number}</MenuItem>)}
        </Menu>}
        {details && facts.length > 0 && <button type="button" className={`vb i${side === "info" ? " on" : ""}`} aria-label="Details" aria-pressed={side === "info"} onClick={() => setSide(side === "info" ? null : "info")}><Icon name="info" size={20} /></button>}
        {talking && <button type="button" className={`vb i${side === "talk" ? " on" : ""}`} aria-label="Comments" aria-pressed={side === "talk"} onClick={() => setSide(side === "talk" ? null : "talk")}><Icon name="note" size={20} /></button>}
        {download && <button type="button" className="vb go" onClick={() => download(x, old?.id)}><Icon name="download" size={16} /><span>Download</span></button>}
        <button type="button" className="vb i" aria-label="Close" onClick={onClose}><Icon name="close" size={20} /></button>
      </header>
      <div className="mid">
        <div className="show" onTouchStart={(e) => { startX.current = e.touches.length === 1 ? e.touches[0].clientX : null; }}
          onTouchEnd={(e) => { if (startX.current === null) return; const dx = e.changedTouches[0].clientX - startX.current; if (Math.abs(dx) > 60) step(dx < 0 ? 1 : -1); }}>
          <Shown key={`${x._id}:${old?.id ?? ""}`} file={x} versionId={old?.id} mark={mark} saving={!!download} />
          {i > 0 && <button type="button" className="nav l" aria-label="Previous" onClick={() => step(-1)}><Icon name="chevron-left" size={24} /></button>}
          {i < files.length - 1 && <button type="button" className="nav r" aria-label="Next" onClick={() => step(1)}><Icon name="chevron-right" size={24} /></button>}
        </div>
        {side && <aside aria-label={side === "info" ? "Details" : "Comments"}>
          {side === "info" ? <><h2>Details</h2><dl>{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></> : talking!.as === "guest" ? <GuestTalk key={x._id} file={x._id} {...(talking as Extract<Talking, { as: "guest" }>)} /> : <OwnerTalk key={x._id} file={x._id} deliveryId={(talking as Extract<Talking, { as: "owner" }>).deliveryId} />}
        </aside>}
      </div>
      {files.length > 1 && <div className="film" ref={film}>{files.map((f) => <button key={f._id} type="button" className={f._id === x._id ? "on" : ""} aria-label={f.name} onClick={() => go(f._id)}><Pic file={f} /></button>)}</div>}
    </div>, document.body);
}

/** The file itself. `saving` off: the browser's own save choices are left out too (someone can still record a screen). */
function Shown({ file, versionId, mark, saving }: { file: GFile; versionId?: string; mark?: Mark | null; saving: boolean }) {
  const { url, bad } = useView(file._id, versionId);
  const [broken, setBroken] = useState(false);
  const hold = saving ? {} : { onContextMenu: (e: React.MouseEvent) => e.preventDefault(), draggable: false };
  if (bad || broken || (url && file.media === "file")) {
    return <div className="cant"><Icon name={KIND_ICON[file.media]} size={24} /><b>{tagOf(file.name)}</b><p>{file.media === "file" ? "This kind of file doesn't open here." : "This file can't be shown in the browser."}{saving ? " Download it to open it." : ""}</p></div>;
  }
  if (!url) return <div className="wait">{file.thumb && <img src={file.thumb} alt="" />}<span className="wp-spin" role="status" aria-label="Opening" /></div>;
  if (file.media === "audio") return <div className="sound"><Icon name="volume" size={24} /><b>{file.name}</b><audio src={url} controls autoPlay controlsList={saving ? undefined : "nodownload"} onError={() => setBroken(true)} {...hold} /></div>;
  return (
    <div className="shown">
      {file.media === "video" ? <video src={url} poster={file.thumb ?? undefined} controls autoPlay playsInline controlsList={saving ? undefined : "nodownload"} onError={() => setBroken(true)} {...hold} />
        : <img src={url} alt={file.name} onError={() => setBroken(true)} {...hold} />}
      <Watermark mark={mark} />
    </div>
  );
}

type Said = { _id: string; side: string; name: string; text: string; at: number; link?: string | null };
function Lines({ rows, onRemove }: { rows: Said[] | undefined; onRemove?: (id: string) => void }) {
  if (!rows) return <p className="dim">Opening…</p>;
  if (!rows.length) return <p className="dim">No comments yet.</p>;
  return <div className="said">{rows.map((c) => <div key={c._id} className={c.side === "business" ? "ours" : ""}><b>{c.name}</b><time>{ago(c.at)}</time>{onRemove && <button type="button" aria-label="Delete this comment" onClick={() => onRemove(c._id)}><Icon name="trash" size={14} /></button>}<p>{c.text}</p>{c.link && <small>Through “{c.link}”</small>}</div>)}</div>;
}
function Write({ children, send, label }: { children?: React.ReactNode; send: (text: string) => Promise<unknown>; label: string }) {
  const [text, setText] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  return (
    <form onSubmit={async (e) => { e.preventDefault(); if (!text.trim() || busy) return; setBusy(true); setErr(null); try { await send(text); setText(""); } catch (x) { setErr(errLine(x)); } setBusy(false); }}>
      {children}
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={2000} placeholder={label} aria-label={label} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit(); }} />
      {err && <p className="err" role="alert">{err}</p>}
      <button type="submit" className="vb go" disabled={!text.trim() || busy}>Send</button>
    </form>
  );
}
function GuestTalk({ file, token, proof }: { file: string; token: string; proof?: string }) {
  const a = { token, ...(proof ? { proof } : {}), assetId: file as Id<"deliveryAssets"> };
  const rows = useQuery(api.deliveryLinks.comments, a);
  const say = useMutation(api.deliveryLinks.comment);
  const [name, setName] = useState(readGuestName);
  return <><h2>Comments</h2><Lines rows={rows} />
    <Write label="Say something about this file" send={async (text) => { await say({ ...a, name, text }); writeGuestName(name.trim()); }}>
      <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Your name" aria-label="Your name" autoComplete="name" />
    </Write></>;
}
function OwnerTalk({ file, deliveryId }: { file: string; deliveryId: string }) {
  const all = useQuery(api.deliveryLinks.allComments, { deliveryId });
  const reply = useMutation(api.deliveryLinks.reply), remove = useMutation(api.deliveryLinks.removeComment);
  const rows = all?.filter((c) => c.assetId === file);
  const last = rows?.filter((c) => c.side === "guest").at(-1); // the answer goes through the link they wrote on
  const several = new Set(rows?.map((c) => c.linkId)).size > 1;
  return <><h2>Comments</h2><Lines rows={rows?.map((c) => ({ ...c, link: several ? c.link ?? "Link" : null }))} onRemove={(id) => void remove({ commentId: id as Id<"deliveryComments"> })} />
    {last ? <Write label={`Answer ${last.name}`} send={(text) => reply({ linkId: last.linkId, assetId: file as Id<"deliveryAssets">, text })} /> : rows && <p className="dim">People with a link can comment when you turn Comment on for it.</p>}</>;
}
