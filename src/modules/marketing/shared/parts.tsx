// What Marketing's pages share: who a thing is for, tags, pictures, uploads, the search box, and the lines that say
// whether it's saved.
import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Sep, TopBar } from "../../../shell/Shell";
import { linkProps } from "../../../lib/router";
import { usePerms } from "../../../lib/teamAccess";
import { changedAt } from "../../../lib/noteList";
import { useUnsaved, type SaveState } from "../../../lib/useAutosave";
import { Menu, MenuItem, useMenuClose } from "../../../ui/kit";
import { Button, StatusChip } from "../../../ui/wp";
import { Icon, type IconName } from "../../../ui/Icon";
import { errLine } from "../../../ui/hold";
import "./marketing.css";

export type Show = (m: string) => void;
export type Home = { type: "client" | "project"; id: string; name: string } | null;
export type Table = "mktIdeas" | "mktKits" | "mktArticles" | "mktPackets" | "mktBlasts";
export type FileOut = { id: string; name: string; size: number; type: string; picture: boolean; inline: boolean; url: string | null };
export const PICTURES = "image/png,image/jpeg,image/gif,image/webp,image/avif";
const MAX_BYTES = 25 * 1024 * 1024;
export const sizeText = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const copyText = (t: string, show: Show, said = "Copied.") => void navigator.clipboard.writeText(t).then(() => show(said), () => show("It couldn't be copied."));

export function Crumbs({ page, to, here }: { page: string; to: string; here?: string }) {
  return <TopBar><a {...linkProps("/marketing")}>Marketing</a><Sep />{here === undefined ? <span className="here">{page}</span> : <><a {...linkProps(to)}>{page}</a><Sep /><span className="here">{here}</span></>}</TopBar>;
}

export const Find = ({ value, onChange, label }: { value: string; onChange: (t: string) => void; label: string }) => (
  <label className="nt-find mk-find"><Icon name="search" size={16} /><input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={label} aria-label={label} maxLength={200} /></label>
);

// ---------- who it's for ----------

export const HomeTag = ({ home }: { home: Home }) => (home ? <span className="mk-tag"><Icon name={home.type === "client" ? "building" : "folder"} size={14} /><span>{home.name}</span></span> : null);

/** "For": a client or project. Someone without Clients and Projects sees nothing here. */
export function HomePick({ home, onPick }: { home: Home; onPick: (h: Home) => void }) {
  const { perms } = usePerms();
  if (!perms.clients && !perms.projects) return null;
  const open = home && (home.type === "client" ? `/clients/${home.id}` : `/projects/${home.id}`);
  return (
    <span className="mk-home">
      <Menu label="Who it's for" trigger={(p) => <button {...p} type="button" className="td-home"><Icon name={home?.type === "client" ? "building" : "folder"} size={14} /><span>{home?.name ?? "Client or project"}</span><Icon name="chevron-down" size={14} /></button>}><HomeList home={home} onPick={onPick} /></Menu>
      {open && <a className="nt-tool" {...linkProps(open)} aria-label={`Open ${home.name}`} title={`Open ${home.name}`}><Icon name="arrow-up-right" size={14} /></a>}
    </span>
  );
}
function HomeList({ home, onPick }: { home: Home; onPick: (h: Home) => void }) {
  const got = useQuery(api.mktFiles.homes, {}); // asked only while the menu is open
  const [t, setT] = useState("");
  const close = useMenuClose();
  const q = t.trim().toLowerCase();
  const all = useMemo(() => [...(got?.clients ?? []).map((c) => ({ ...c, type: "client" as const })), ...(got?.projects ?? []).map((c) => ({ ...c, type: "project" as const }))], [got]);
  const shown = all.filter((o) => o.name.toLowerCase().includes(q)).slice(0, 50);
  return (
    <>
      <div className="mg-menufield"><input className="input sm" autoFocus={window.innerWidth > 899} value={t} onChange={(e) => setT(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && q && shown[0]) { e.preventDefault(); onPick(shown[0]); close(); } }} placeholder="Find a client or project" aria-label="Find a client or project" maxLength={100} /></div>
      <div className="nt-options">
        {shown.map((o) => <MenuItem key={o.id} icon={<Icon name={o.type === "client" ? "building" : "folder"} size={16} />} checked={o.id === home?.id} onSelect={() => onPick(o)}>{o.name}</MenuItem>)}
        {!shown.length && <p className="nt-none">{!got ? "Loading…" : q ? "Nothing by that name." : "None yet."}</p>}
      </div>
      {home && <><hr className="sep" /><MenuItem icon={<Icon name="close" size={16} />} onSelect={() => onPick(null)}>No client or project</MenuItem></>}
    </>
  );
}

// ---------- tags ----------

const MAX_TAGS = 10; // as the server (lib/noteBody.ts MAX_NOTE_TAGS)
export function TagField({ tags, onChange, label = "Tags" }: { tags: string[]; onChange: (t: string[]) => void; label?: string }) {
  const [t, setT] = useState("");
  const add = (raw: string) => {
    const next = [...tags];
    for (const x of raw.split(",").map((y) => y.replace(/^#+/, "").trim().slice(0, 30))) if (x && next.length < MAX_TAGS && !next.some((y) => y.toLowerCase() === x.toLowerCase())) next.push(x);
    if (next.length !== tags.length) onChange(next);
    setT("");
  };
  return (
    <div className="wp-field"><span className="wp-field-label">{label}</span>
      <div className="mk-tags input">
        {tags.map((x) => <span key={x} className="mk-tag on">#{x}<button type="button" aria-label={`Remove the tag ${x}`} onClick={() => onChange(tags.filter((y) => y !== x))}><Icon name="close" size={14} /></button></span>)}
        <input value={t} onChange={(e) => (e.target.value.includes(",") ? add(e.target.value) : setT(e.target.value))} onBlur={() => t && add(t)} maxLength={200}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); add(t); } else if (e.key === "Backspace" && !t && tags.length) onChange(tags.slice(0, -1)); }} placeholder={tags.length ? "" : "Type a tag, then Enter"} aria-label={`Add to ${label.toLowerCase()}`} />
      </div>
    </div>
  );
}

// ---------- uploads and pictures ----------

export function useUploads(table: Table, show: Show) {
  const uploadUrl = useMutation(api.mktFiles.uploadUrl), attach = useMutation(api.mktFiles.attach), detach = useMutation(api.mktFiles.detach);
  const [busy, setBusy] = useState(0);
  return {
    busy: busy > 0,
    /** Uploads each file onto the record, one after another. Answers with the ones that made it. */
    add: async (id: string, files: File[], inline?: () => boolean): Promise<{ id: string; url: string | null; name: string; inline: boolean }[]> => {
      const made: { id: string; url: string | null; name: string; inline: boolean }[] = [];
      setBusy((n) => n + 1);
      try {
        for (const f of files) {
          if (f.size > MAX_BYTES) { show(`${f.name} is over 25 MB.`); continue; }
          const r = await fetch(await uploadUrl({ on: { table, id } }), { method: "POST", headers: { "Content-Type": f.type || "application/octet-stream" }, body: f });
          if (!r.ok) { show(`${f.name} didn't upload. Try again.`); continue; }
          const { storageId } = (await r.json()) as { storageId: Id<"_storage"> };
          const words = !!inline?.();
          const got = await attach({ on: { table, id }, storageId, name: f.name, inline: words });
          if ("error" in got) show(got.error); else made.push({ ...got, name: f.name, inline: words });
        }
      } catch (e) { show(errLine(e)); } finally { setBusy((n) => n - 1); }
      return made;
    },
    remove: (id: string, fileId: string) => detach({ on: { table, id }, fileId }).then(() => undefined, (e) => show(errLine(e))),
  };
}

/** A place to drop or pick files. */
export function Drop({ onFiles, busy, accept, children }: { onFiles: (f: File[]) => void; busy?: boolean; accept?: string; children: React.ReactNode }) {
  const pick = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <button type="button" className={`bk-drop${over ? " over" : ""}`} disabled={busy} onClick={() => pick.current?.click()}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); const f = [...e.dataTransfer.files]; if (f.length && !busy) onFiles(f); }}>
      <Icon name="upload" size={16} /><span>{busy ? "Uploading…" : children}</span>
      <input ref={pick} type="file" multiple hidden accept={accept} onClick={(e) => e.stopPropagation()} onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ""; if (f.length) onFiles(f); }} />
    </button>
  );
}
/** Pictures as a grid; other files as rows under it. */
export function Files({ files, onRemove }: { files: FileOut[]; onRemove?: (f: FileOut) => void }) {
  const pics = files.filter((f) => f.picture && f.url), rest = files.filter((f) => !(f.picture && f.url));
  return (
    <>
      {pics.length > 0 && <div className="mk-pics">{pics.map((f) => <figure key={f.id}><a href={f.url!} target="_blank" rel="noreferrer" title={f.name}><img src={f.url!} alt={f.name} loading="lazy" /></a>{onRemove && <button type="button" className="x" aria-label={`Remove ${f.name}`} onClick={() => onRemove(f)}><Icon name="close" size={14} /></button>}</figure>)}</div>}
      {rest.map((f) => <div key={f.id} className="mg-file"><Icon name="document" size={16} />{f.url ? <a className="nm" href={f.url} target="_blank" rel="noreferrer">{f.name}</a> : <span className="nm">{f.name}</span>}<span className="by">{sizeText(f.size)}</span>{onRemove && <button type="button" className="icon-btn sm" aria-label={`Remove ${f.name}`} onClick={() => onRemove(f)}><Icon name="close" size={14} /></button>}</div>)}
    </>
  );
}

// ---------- saved or not ----------

/** On a list: this one holds words that didn't save. */
export const Unsaved = ({ id }: { id: string }) => (useUnsaved().includes(id) ? <StatusChip tone="danger">Not saved</StatusChip> : null);

export const Said = ({ state, at }: { state: SaveState; at: number }) => <span className={`nt-said${state === "error" || state === "conflict" ? " bad" : ""}`} role="status">{state === "saved" ? `Changed ${changedAt(at)}` : state === "error" || state === "conflict" ? "Not saved" : "Saving…"}</span>;
export function SaveTrouble({ s, ask, what }: { s: { state: SaveState; why: string; retry: () => void; useTheirs: () => void; keepMine: () => void }; ask: (a: { title: string; body?: string; yes?: string; danger?: boolean }) => Promise<boolean>; what: string }) {
  if (s.state === "error") return <div className="nt-warn" role="alert"><p>{s.why} Your changes are still here, but not saved.</p><Button size="sm" onClick={s.retry}>Try again</Button></div>;
  if (s.state !== "conflict") return null;
  return (
    <div className="nt-warn" role="alert"><p>Someone else changed this {what} while you were writing. Yours isn't saved yet.</p>
      <Button size="sm" onClick={async () => { if (await ask({ title: "Keep your version?", body: "It replaces what they just saved.", yes: "Keep mine", danger: true })) s.keepMine(); }}>Keep mine</Button>
      <Button size="sm" variant="ghost" onClick={async () => { if (await ask({ title: "Use their version?", body: "What you wrote since your last save is thrown away.", yes: "Use theirs", danger: true })) s.useTheirs(); }}>Use theirs</Button></div>
  );
}
/** One line to type a name in, at the top of a page. */
export const TitleBox = ({ value, onChange, label, placeholder = "Untitled", max = 120, autoFocus, onEnter }: { value: string; onChange: (t: string) => void; label: string; placeholder?: string; max?: number; autoFocus?: boolean; onEnter?: () => void }) => (
  <textarea className="nt-title" rows={1} value={value} maxLength={max} placeholder={placeholder} aria-label={label} autoFocus={autoFocus} ref={(el) => { if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; } }}
    onChange={(e) => onChange(e.target.value.replace(/\n/g, " "))} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); onEnter ? onEnter() : e.currentTarget.blur(); } }} />
);
/** A titled part of a page. */
export const Part = ({ title, note, action, children }: { title: string; note?: string; action?: React.ReactNode; children: React.ReactNode }) => (
  <section className="mk-part" aria-label={title}><header><h2>{title}</h2>{note && <p>{note}</p>}<span className="sp" />{action}</header>{children}</section>
);
export type { IconName };
