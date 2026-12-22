// WP Notes (M1) and Meetings (M2): the parts of the page that both have: the title, what to do when a save didn't work,
// the menus under the title, and the files. Moved out of Notes.tsx as they were.
import { useMemo, useState, useSyncExternalStore } from "react";
import type { Id } from "../../../convex/_generated/dataModel";
import { MAX_NOTE_FILE_BYTES, MAX_NOTE_TITLE, whole } from "../../../convex/lib/noteBody";
import { Menu, MenuItem, useMenuClose } from "../../ui/kit";
import { Button } from "../../ui/wp";
import { Icon, type IconName } from "../../ui/Icon";
import { errLine } from "../../ui/hold";
import { linkProps } from "../../lib/router";
import { held, type useAutosave } from "./autosave";

type Show = (m: string) => void;
type Ask = (q: { title: string; body: string; yes: string; danger?: boolean }) => Promise<boolean>;
type Saving = ReturnType<typeof useAutosave>;
type FileShown = { id: string; name: string; size: number; inline: boolean; by: string; url?: string | null };
const sizeText = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
export const isWide = () => window.innerWidth > 899;

/** Not saved: what went wrong, or someone else's version to choose between. `kept` runs once ours is a new one. */
export function SaveWarning({ s, what, ask, show, kept }: { s: Saving; what: "note" | "meeting"; ask: Ask; show: Show; kept: (id: string) => void }) {
  if (s.state === "error") return <div className="nt-warn" role="alert"><p>{s.why} Your words are still here, but not saved.</p><Button size="sm" onClick={s.retry}>Try again</Button></div>;
  if (s.state !== "conflict") return null;
  return (
    <div className="nt-warn" role="alert"><p>Someone else changed this {what} while you were writing. Yours isn't saved yet.</p>
      <Button size="sm" loading={s.copying} onClick={() => void s.mineAsNew().then((id) => { if (id) kept(id); }, (e) => show(errLine(e)))}>Keep mine as a new {what}</Button>
      <Button size="sm" variant="ghost" onClick={async () => { if (await ask({ title: "Use their version?", body: "What you wrote since your last save is thrown away.", yes: "Use theirs", danger: true })) s.useTheirs(); }}>Use theirs</Button></div>
  );
}

/** On a page that's gone (deleted, or made private by its author while someone else was typing): their unsaved words, which
 *  can still be kept as a new one. */
export function HeldWords({ id, what, copy, show, kept }: { id: string; what: "note" | "meeting"; copy: (title: string, body: string) => Promise<string>; show: Show; kept: (id: string) => void }) {
  useSyncExternalStore(held.subscribe, () => held.ids);
  const [busy, setBusy] = useState(false);
  const h = held.notes.get(id);
  if (!h) return null;
  const keep = async () => { setBusy(true); try { const made = await copy(`${whole(h.title || "Untitled", MAX_NOTE_TITLE - 13)} (my version)`, h.body); held.set(id, null); kept(made); } catch (e) { show(errLine(e)); setBusy(false); } };
  return <div className="nt-warn" role="alert"><p>What you wrote in “{h.title || "Untitled"}” isn't saved.</p><Button size="sm" loading={busy} onClick={() => void keep()}>Keep mine as a new {what}</Button></div>;
}

export function TitleBox({ s, focus }: { s: Saving; focus: boolean }) {
  return (
    <textarea className="nt-title" rows={1} value={s.title} readOnly={s.copying} maxLength={MAX_NOTE_TITLE} placeholder="Untitled" aria-label="Title" autoFocus={focus}
      ref={(el) => { if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; } }}
      onChange={(e) => s.onTitle(e.target.value.replace(/\n/g, " "))} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); const ed = s.editor.current; if (ed) { ed.commands.setTextSelection(1); ed.view.focus(); } } }} />
  );
}

/** The files on a page: adding them (into the words, or under Files) and the list at its foot. */
export function useFiles({ s, what, list, show, attachUrl, attach }: {
  s: Saving; what: "note" | "meeting"; list: FileShown[]; show: Show; attachUrl: () => Promise<string>;
  attach: (f: { storageId: Id<"_storage">; name: string; inline: boolean }) => Promise<{ id: string; url: string | null } | { error: string }>;
}) {
  const [busy, setBusy] = useState(false);
  // A picture shows as soon as it's up, before the page's own list of files arrives.
  const [fresh, setFresh] = useState<Record<string, string | null>>({});
  const pictures = useMemo(() => new Map<string, string | null>([...Object.entries(fresh), ...list.map((f) => [f.id, f.url ?? null] as const)]), [fresh, list]);
  const add = async (files: File[], inline: boolean) => {
    if (busy) { show("One moment, the last file is still uploading."); return; }
    setBusy(true);
    try {
      for (const f of files) {
        if (f.size > MAX_NOTE_FILE_BYTES) { show(`${f.name} is over 25 MB.`); continue; }
        const r = await fetch(await attachUrl(), { method: "POST", headers: { "Content-Type": f.type || "application/octet-stream" }, body: f });
        if (!r.ok) { show("The file didn't upload. Try again."); continue; }
        const { storageId } = (await r.json()) as { storageId: Id<"_storage"> };
        const asPicture = inline && s.here(); // it was left while it uploaded: it goes under Files, not into words nobody has open
        const got = await attach({ storageId, name: f.name, inline: asPicture });
        if ("error" in got) { show(got.error); continue; }
        if (inline && !s.here()) { show(`You left the ${what} while ${f.name} was uploading. ${asPicture ? "Add it again there." : "It's under Files there."}`); continue; }
        if (inline) {
          setFresh((x) => ({ ...x, [got.id]: got.url }));
          s.editor.current?.chain().focus().insertContent({ type: "noteImage", attrs: { fileId: got.id, alt: f.name.replace(/\.[^.]+$/, "") } }).run();
        }
      }
    } catch (e) { show(errLine(e)); } finally { setBusy(false); }
  };
  return { busy, pictures, add };
}
export function FileList({ files, busy, what, ask, show, detach }: { files: FileShown[]; busy: boolean; what: "note" | "meeting"; ask: Ask; show: Show; detach: (fileId: string) => Promise<unknown> }) {
  if (!files.length && !busy) return null;
  return (
    <div className="mg-sec nt-files"><h3>Files</h3>
      {files.map((f) => <div key={f.id} className="mg-file"><Icon name="document" size={16} />{f.url ? <a className="nm" href={f.url} target="_blank" rel="noreferrer">{f.name}</a> : <span className="nm">{f.name}</span>}<span className="by">{sizeText(f.size)} · {f.by}</span>
        <button type="button" className="icon-btn sm" aria-label={`Remove ${f.name}`} onClick={async () => { if (await ask({ title: `Remove ${f.name}?`, body: `The file is deleted from the ${what}.`, yes: "Remove", danger: true })) void detach(f.id).catch((e) => show(errLine(e))); }}><Icon name="close" size={14} /></button></div>)}
      {busy && <p className="nt-none">Uploading…</p>}
    </div>
  );
}

export type Option = { id: string; name: string };
/** A menu to pick from (or type into). `options` is a list, or a hook that asks for one (clients, projects), run only while the menu is open. `make` lets a new name be typed in. */
export function Pick({ label, icon, on, options, picked, onPick, make, clear, keepOpen, children }: {
  label: string; icon?: IconName; on: boolean; options: Option[] | (() => Option[] | undefined); picked: (o: Option) => boolean; onPick: (o: Option) => void; make?: { say: string; max: number; go: (name: string) => void };
  clear?: { say: string; go: () => void }; keepOpen?: boolean; children: React.ReactNode;
}) {
  return (
    <Menu label={label} trigger={(p) => <button {...p} type="button" className={`nt-fact${on ? " set" : ""}`}>{icon && <Icon name={icon} size={14} />}<span>{children}</span></button>}>
      <PickList {...{ label, options, picked, onPick, make, clear, keepOpen }} />
    </Menu>
  );
}
function PickList({ label, options, picked, onPick, make, clear, keepOpen }: Omit<Parameters<typeof Pick>[0], "icon" | "on" | "children">) {
  const [t, setT] = useState("");
  const close = useMenuClose();
  const q = t.trim().toLowerCase();
  const [ask] = useState(() => (typeof options === "function" ? options : null)); // the same hook for as long as the menu is open
  const asked = ask?.();
  const all = typeof options === "function" ? asked : options;
  const shown = (all ?? []).filter((o) => o.name.toLowerCase().includes(q)).slice(0, 40);
  const exact = all?.find((o) => o.name.toLowerCase() === q);
  const enter = () => { if (!q) return; const o = exact ?? (make ? null : shown[0]); if (o) onPick(o); else if (make) make.go(t.trim()); else return; setT(""); if (!keepOpen) close(); };
  return (
    <>
      <div className="mg-menufield"><input className="input sm" autoFocus={isWide()} value={t} maxLength={make?.max ?? 100} onChange={(e) => setT(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); enter(); } }} placeholder={make?.say ?? "Search"} aria-label={make?.say ?? `Search: ${label}`} /></div>
      <div className="nt-options">
        {shown.map((o) => <MenuItem key={o.id} keepOpen={keepOpen} checked={picked(o)} onSelect={() => onPick(o)}>{o.name}</MenuItem>)}
        {!shown.length && !make && <p className="nt-none">{!all ? "Loading…" : q ? "Nothing by that name." : "None yet."}</p>}
        {make && q && !exact && <MenuItem keepOpen={keepOpen} icon={<Icon name="plus" size={16} />} onSelect={enter}>{t.trim()}</MenuItem>}
      </div>
      {clear && <><hr className="sep" /><MenuItem icon={<Icon name="close" size={16} />} onSelect={clear.go}>{clear.say}</MenuItem></>}
    </>
  );
}

type Named = { _id: string; name: string };
/** The client and the project it's on, each with a way to its page. A side the person can't see isn't shown. */
export function LinkFacts({ on, choices, tab, set }: {
  on: { client: Named | null; project: Named | null; canClient: boolean; canProject: boolean }; choices: () => { clients?: Named[] | null; projects?: Named[] | null } | undefined;
  tab: "notes" | "meetings"; set: (p: { clientId?: string | null; projectId?: string | null }) => void;
}) {
  const list = (k: "clients" | "projects") => () => choices()?.[k]?.map((x) => ({ id: x._id, name: x.name })) ?? undefined;
  const go = (to: string, name: string) => <a className="go" {...linkProps(to)} aria-label={`Open ${name}`} title={`Open ${name}`}><Icon name="arrow-up-right" size={14} /></a>;
  return (
    <>
      {on.canClient && <span className="pair"><Pick label="Client" icon="building" on={!!on.client} options={list("clients")} picked={(o) => o.id === on.client?._id} onPick={(o) => set({ clientId: o.id })} clear={on.client ? { say: "No client", go: () => set({ clientId: null }) } : undefined}>{on.client?.name ?? "Client"}</Pick>
        {on.client && go(`/clients/${on.client._id}?tab=${tab}`, on.client.name)}</span>}
      {on.canProject && <span className="pair"><Pick label="Project" icon="folder" on={!!on.project} options={list("projects")} picked={(o) => o.id === on.project?._id} onPick={(o) => set({ projectId: o.id })} clear={on.project ? { say: "No project", go: () => set({ projectId: null }) } : undefined}>{on.project?.name ?? "Project"}</Pick>
        {on.project && go(tab === "notes" ? `/projects/${on.project._id}` : `/projects/${on.project._id}?tab=meetings`, on.project.name)}</span>}
    </>
  );
}
