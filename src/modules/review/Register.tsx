// The register (Phase R2, Oct 22): every numbered video in one table, New video, and the file name to render next.
import { useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { REGISTER_ON, shortTitleError, shortTitleFrom } from "../../../convex/lib/register";
import { SettingsFrame, SetHead } from "../settings/Frame";
import { Icon } from "../../ui/Icon";
import { Button, EmptyState } from "../../ui/wp";
import { linkProps, navigate } from "../../lib/router";
import { Modal, useToast } from "../../ui/kit";
import { ago } from "../../lib/format";
import { projectLabel } from "../../lib/format";
import { FIELDS, fieldText, pad5, useLibrarySettings } from "../../lib/details";
import { FinalBadge } from "./VideoRows";
import { RenameVideo } from "./RenameVideo";
import { ShowDetails } from "./ShowDetails";
import { ApproveFinal } from "./ApproveFinal";
import { errText } from "../../lib/errText";
import { usePerms } from "../../lib/teamAccess";

export async function copyText(text: string, show: (m: string) => void, what = "Copied") {
  try { await navigator.clipboard.writeText(text); show(what); }
  catch { show("Couldn't copy. Select the text and copy it yourself."); }
}

export function FileName({ name, show, compact }: { name: string; show: (m: string) => void; compact?: boolean }) {
  return (
    <span className={`fname${compact ? " compact" : ""}`}>
      <code className="mono">{name}</code>
      <button className="icon-btn" onClick={(e) => { e.preventDefault(); e.stopPropagation(); void copyText(name, show, "File name copied"); }} aria-label={`Copy ${name}`} title="Copy the file name"><Icon name="copy" size={14} /></button>
    </span>
  );
}

export default function Register() {
  const overview = useQuery(api.library.overview);
  const lib = useLibrarySettings();
  const [toast, show] = useToast();
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const [approving, setApproving] = useState<{ _id: Id<"videos">; title: string } | null>(null);
  const [renaming, setRenaming] = useState<{ _id: Id<"videos">; title: string; shortTitle: string | null } | null>(null);
  const [details, setDetails] = useState(false);
  const pmap = useMemo(() => new Map((overview?.projects ?? []).map((p) => [p._id as string, p])), [overview]);
  const numbered = useMemo(() => (overview?.videos ?? []).filter((x) => x.number).sort((a, b) => b.number! - a.number!), [overview]);
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return numbered.filter((x) => {
      const p = pmap.get(x.projectId);
      return !needle || `${pad5(x.number!)} ${x.title} ${x.shortTitle ?? ""} ${p?.client ?? ""} ${p?.name ?? ""} ${p?.jobNumber ?? ""}`.toLowerCase().includes(needle);
    });
  }, [numbered, pmap, q]);
  const cols = lib.fields.filter((k) => k !== "number");
  const nextName = (x: (typeof numbered)[number]) => x.shortTitle ? `${pad5(x.number!)}_${x.shortTitle}_v${(x.latest?.number ?? 0) + 1}.mp4` : null;
  const unnumbered = (overview?.videos ?? []).length - numbered.length;

  return (
    <>
      <SettingsFrame section="register" right={
        <>
          <button className="icon-btn sm" onClick={() => setDetails(true)} aria-label="Show details" title="Show details"><Icon name="menu" size={20} /></button>
          <Button variant="primary" size="sm" icon="plus" onClick={() => setAdding(true)}>New video</Button>
        </>
      }>
        <div className="register">
          <SetHead eyebrow="Every video, numbered" title="The register." sub="Render each version with the name under Next render. It's also the Resolve timeline name." />
          <label className="ws-search regsearch">
            <Icon name="search" size={16} />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a number, title or project" aria-label="Find in the register" />
          </label>

          <FlaggedDrops show={show} videos={numbered.map((x) => { const p = pmap.get(x.projectId); return { videoId: x._id, numberText: pad5(x.number!), title: x.title, project: p?.name ?? "", client: p?.client?.trim() || null, latest: x.latest?.number ?? null }; })} />

          {overview === undefined ? null : numbered.length === 0 ? (
            <EmptyState icon="register" title="No numbered videos yet." body="New video gives out the next number." actions={<Button variant="primary" icon="plus" onClick={() => setAdding(true)}>New video</Button>} />
          ) : (
            <div className="wp-tablecard glass regcard">
              <table className="regtable wp-regtable">
                <thead>
                  <tr>
                    <th scope="col">No.</th>
                    <th scope="col">Video</th>
                    {cols.map((k) => <th scope="col" key={k} className={k === "activity" || k === "firstUpload" || k === "source" ? "hide-sm" : undefined}>{FIELDS.find((f) => f.key === k)!.label.replace(" and job number", "").replace("Resolution and frame rate", "Format")}</th>)}
                    <th scope="col" className="hide-sm">Next render</th>
                    {lib.approveFinal && <th scope="col" className="hide-sm"><span className="sr-only">Approve final</span></th>}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((x) => {
                    const p = pmap.get(x.projectId);
                    const next = nextName(x);
                    return (
                      <tr key={x._id} onClick={() => navigate(`/v/${x._id}`)}>
                        <td className="num mono">{pad5(x.number!)}</td>
                        <td className="vid">
                          <span className="vidline"><a {...linkProps(`/v/${x._id}`)} onClick={(e) => e.stopPropagation()}>{x.title}</a><FinalBadge final={x.final} /><button type="button" className="icon-btn bare sm" aria-label={`Rename ${x.title}`} title="Rename" onClick={(e) => { e.stopPropagation(); setRenaming({ _id: x._id, title: x.title, shortTitle: x.shortTitle ?? "" }); }}><Icon name="edit" size={14} /></button></span>
                          {next && <span className="mobile-only regnext"><FileName name={next} show={show} compact /></span>}
                        </td>
                        {cols.map((k) => <td key={k} className={`${k === "activity" || k === "firstUpload" || k === "source" ? "hide-sm " : ""}secondary`}>{fieldText(k, x, p) ?? ""}</td>)}
                        <td className="hide-sm">{next ? <FileName name={next} show={show} compact /> : null}</td>
                        {lib.approveFinal && (
                          <td className="hide-sm" onClick={(e) => e.stopPropagation()}>
                            {x.latest && <button className={`btn sm approve${x.final ? " done" : ""}`} onClick={() => setApproving({ _id: x._id, title: x.title })}>{x.final ? `Final v${x.final.version}` : "Approve final"}</button>}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                  {rows.length === 0 && <tr><td colSpan={cols.length + 4} className="secondary">Nothing matches “{q}”.</td></tr>}
                </tbody>
              </table>
            </div>
          )}
          {overview && unnumbered > 0 && (
            <p className="caption secondary regnote">{unnumbered === 1 ? "1 video from before numbering isn't in the register." : `${unnumbered} videos from before numbering aren't in the register.`} They're still on the <a {...linkProps("/review/library")}>All cuts</a> page; add one from its page (⋯ › Add to the register).</p>
          )}
        </div>
      </SettingsFrame>
      {adding && <NewVideo onClose={() => setAdding(false)} show={show} />}
      {details && <ShowDetails fields={lib.fields} onChange={lib.setFields} onClose={() => setDetails(false)} />}
      {approving && <ApproveFinal videoId={approving._id} title={approving.title} onClose={() => setApproving(null)} onDone={show} />}
      {renaming && <RenameVideo videoId={renaming._id} title={renaming.title} shortTitle={renaming.shortTitle} onClose={() => setRenaming(null)} />}
      {toast}
    </>
  );
}

// R3: renders in Dropbox whose names don't match the register. Rename the file in Dropbox (it's picked up again), or
// add the number to the register and press Try again.
type PickRow = { videoId: Id<"videos">; numberText: string; title: string; project: string; client: string | null; latest: number | null };
function FlaggedDrops({ show, videos }: { show: (m: string) => void; videos: PickRow[] }) {
  const flagged = useQuery(api.dropbox.flagged, {});
  const retry = useMutation(api.dropbox.retryFlagged);
  const [registering, setRegistering] = useState<NonNullable<typeof flagged>[number] | null>(null);
  if (!flagged?.length) return null;
  return (
    <div className="flagbox" role="status">
      {registering && <RegisterFlagged file={registering} videos={videos} show={show} onClose={() => setRegistering(null)} />}
      <p className="flaghead"><Icon name="alert" size={16} /> <b>{flagged.length === 1 ? "1 render in Dropbox needs a new name" : `${flagged.length} renders in Dropbox need new names`}</b></p>
      {flagged.map((f) => (
        <div className="flagrow" key={f._id}>
          <span className="fl">
            <code className="mono">{f.path.split("/").filter(Boolean).join(" › ")}</code>
            <span className="secondary">{f.reason} · {ago(f.at)}</span>
          </span>
          <span style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
            {(f.project || videos.length > 0) && <button className="btn sm primary" onClick={() => setRegistering(f)}><Icon name="plus" size={14} />Register & import</button>}
            <button className="btn sm" onClick={async () => { await retry({ fileId: f._id }); show("Trying it again"); }}><Icon name="refresh" size={14} />Try again</button>
          </span>
        </div>
      ))}
    </div>
  );
}

// C7: a flagged render in a project folder becomes a new video in that project, and imports as its v1. The file in
// Dropbox keeps its name; the site's copy gets the register name.
function RegisterFlagged({ file, videos, show, onClose }: { file: { _id: Id<"dropFiles">; path: string; project: { name: string; client: string | null } | null; suggestedTitle: string }; videos: PickRow[]; show: (m: string) => void; onClose: () => void }) {
  const register = useMutation(api.dropbox.registerFlagged);
  // Videos in the file's own project first, then the rest.
  const sortedVideos = [...videos].sort((a, b) => Number(b.project === file.project?.name) - Number(a.project === file.project?.name) || a.numberText.localeCompare(b.numberText));
  const [mode, setMode] = useState<"new" | "version">(file.project ? "new" : "version");
  const [videoId, setVideoId] = useState<string>(sortedVideos[0]?.videoId ?? "");
  const picked = sortedVideos.find((x) => x.videoId === videoId) ?? null;
  const [title, setTitle] = useState(file.suggestedTitle);
  const [short, setShort] = useState("");
  const [shortEdited, setShortEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shortTitle = shortEdited ? short : shortTitleFrom(title);
  const shortBad = title.trim() || shortEdited ? shortTitleError(shortTitle) : null;
  const where = file.project ? `${file.project.client ? file.project.client + " › " : ""}${file.project.name}` : "";
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (mode === "version" && !picked) { setError("Pick the video this is a new version of."); return; }
    if (mode === "new" && !title.trim()) { setError("Give the video a title."); return; }
    if (mode === "new" && shortBad) { setError(shortBad); return; }
    setBusy(true);
    try {
      const r = mode === "version" && picked ? await register({ fileId: file._id, videoId: picked.videoId }) : await register({ fileId: file._id, title, shortTitle });
      show(mode === "version" ? `Importing as ${r.fileName}` : `${r.number} registered in ${r.project}; importing as ${r.fileName}`);
      onClose();
    } catch (err) {
      setError(errText(err));
    } finally { setBusy(false); }
  }
  return (
    <Modal onClose={onClose} label="Register and import" width={560}>
      <form onSubmit={submit} style={{ display: "grid", gap: 18 }}>
        <div className="dhead">
          <div style={{ display: "grid", gap: 6 }}>
            <span className="eyebrow">Register</span>
            <h2 className="headline">{mode === "new" ? <>New video in {where}. <span className="rest">Then this render imports as its v1.</span></> : <>Next version. <span className="rest">This render imports as v{(picked?.latest ?? 0) + 1} of the video you pick.</span></>}</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" size={20} /></button>
        </div>
        <p className="caption secondary" style={{ margin: 0 }}><code className="mono">{file.path.split("/").filter(Boolean).join(" › ")}</code> keeps its name in Dropbox; the site's copy gets the register name.</p>
        <span className="seg" role="radiogroup" aria-label="What this render is">
          <button type="button" className={`segbtn${mode === "new" ? " on" : ""}`} role="radio" aria-checked={mode === "new"} disabled={!file.project} title={file.project ? undefined : "Not in a project folder"} onClick={() => setMode("new")}>New video{where ? ` in ${where}` : ""}</button>
          <button type="button" className={`segbtn${mode === "version" ? " on" : ""}`} role="radio" aria-checked={mode === "version"} disabled={!sortedVideos.length} onClick={() => setMode("version")}>Next version of a video</button>
        </span>
        {mode === "version" && (
          <label className="field"><span className="label">Video</span>
            <select className="input" value={videoId} onChange={(e) => setVideoId(e.target.value)}>
              {sortedVideos.map((x) => <option key={x.videoId} value={x.videoId}>{x.numberText} · {x.title} — {x.client ? `${x.client} › ` : ""}{x.project}{x.latest ? ` (v${x.latest} so far)` : ""}</option>)}
            </select>
          </label>
        )}
        {mode === "new" && <div className="row2">
          <label className="field"><span className="label">Title</span><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus /></label>
          <label className="field">
            <span className="label">Short title (file names)</span>
            <input className="input mono" value={shortTitle} onChange={(e) => { setShort(e.target.value); setShortEdited(true); }} spellCheck={false} aria-invalid={Boolean(shortBad)} />
          </label>
        </div>}
        {(error || (mode === "new" && shortBad)) && <p className="error" role="alert">{error ?? shortBad}</p>}
        <div className="dfoot">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}><Icon name="check" size={16} />{busy ? "One moment…" : mode === "new" ? "Register & import" : "Import as next version"}</button>
        </div>
      </form>
    </Modal>
  );
}

type Made = { videoId: Id<"videos">; numberText: string; fileName: string; project: string; client: string | null; title: string; renderInto: string; foldersMade: boolean };

export function NewVideo({ onClose, show, projectId: initialProject }: { onClose: () => void; show: (m: string) => void; projectId?: Id<"projects"> }) {
  const overview = useQuery(api.library.overview);
  const create = useMutation(api.register.newVideo);
  const projects = [...(overview?.projects ?? [])].sort((a, b) => b.updatedAt - a.updatedAt);
  const clientNames = [...new Set([...(overview?.clients ?? []), ...(overview?.projects ?? []).map((p) => p.client?.trim() ?? "").filter(Boolean)])].sort((a, b) => a.localeCompare(b));
  const [title, setTitle] = useState("");
  const [short, setShort] = useState("");
  const [shortEdited, setShortEdited] = useState(false);
  const [projectId, setProjectId] = useState<string>(initialProject ?? "");
  const [newName, setNewName] = useState("");
  const [job, setJob] = useState("");
  const mayFile = usePerms().perms.clients; // a project goes under a client only with the Clients switch
  const [client, setClient] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<Made | null>(null);
  const chosen = projectId || (projects[0]?._id ?? "__new");
  const isNew = chosen === "__new";
  const shortTitle = shortEdited ? short : shortTitleFrom(title);
  const shortBad = title.trim() || shortEdited ? shortTitleError(shortTitle) : null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!title.trim()) { setError("Give the video a title."); return; }
    if (REGISTER_ON && shortBad) { setError(shortBad); return; }
    if (isNew && !newName.trim()) { setError("Name the new project."); return; }
    setBusy(true);
    try {
      const st = REGISTER_ON ? { shortTitle } : {}; // paused: the backend makes one quietly from the title
      const r = await create(isNew
        ? { title, ...st, projectName: newName, jobNumber: job || undefined, client: (mayFile && client.trim()) || undefined }
        : { title, ...st, projectId: chosen as Id<"projects"> });
      setMade({ videoId: r.videoId, numberText: r.numberText, fileName: r.fileName, project: r.projectFolder || r.project, client: r.client, title: title.trim(), renderInto: r.renderInto.replace(/^Dropbox › /, ""), foldersMade: r.foldersMade });
    } catch (err) {
      setError(errText(err));
    } finally { setBusy(false); }
  }

  if (made) {
    const folder = made.client ? `Apps/Wrangler Review/Clients/${made.client}/${made.project}/` : `Apps/Wrangler Review/Projects/${made.project}/`;
    return (
      <Modal onClose={onClose} label="New video" width={560}>
        <div style={{ display: "grid", gap: 18 }}>
          <div className="dhead">
            <div style={{ display: "grid", gap: 6 }}>
              <span className="eyebrow">{REGISTER_ON ? "Registered" : "Video made"}</span>
              {REGISTER_ON
                ? <h2 className="headline"><span className="mono">{made.numberText}</span>. <span className="rest">Render v1 with this name.</span></h2>
                : <h2 className="headline">{made.title}. <span className="rest">Render v1 into its folder.</span></h2>}
            </div>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" size={20} /></button>
          </div>
          {REGISTER_ON ? (
            <>
              <div className="keyline rect">
                <span className="rlabel">File name (and Resolve timeline name)</span>
                <FileName name={`${made.fileName}.mp4`} show={show} />
              </div>
              <ul className="caption secondary madelist">
                <li>Name the Resolve timeline <code className="mono">{made.fileName}</code>.</li>
                <li>Render with the <b>Wrangler Review</b> preset that fits the timeline (16x9, Scope or Vertical).</li>
                <li>Save it in Dropbox › <code className="mono">{folder}</code> (any folder inside the drop folder works: the number puts it on this video).</li>
              </ul>
            </>
          ) : (
            <>
              <div className="keyline rect">
                <span className="rlabel">{made.foldersMade ? "Its folder in Dropbox (made within a minute)" : "Its folder in Dropbox (make it yourself: the portal isn't set to make folders)"}</span>
                <FileName name={made.renderInto} show={show} />
              </div>
              <ul className="caption secondary madelist">
                <li>Render with the <b>Wrangler Review</b> preset that fits the timeline (16x9, Scope or Vertical).</li>
                <li>Save the file in that folder under any name: each file saved there is the video's next version.</li>
              </ul>
            </>
          )}
          <div className="dfoot">
            <button className="btn" onClick={onClose}>Done</button>
            <button className="btn primary" onClick={() => { onClose(); navigate(`/v/${made.videoId}`); }}><Icon name="check" size={16} />Open the video</button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal onClose={onClose} label="New video" width={560}>
      <form onSubmit={submit} style={{ display: "grid", gap: 18 }}>
        <div className="dhead">
          <div style={{ display: "grid", gap: 6 }}>
            <span className="eyebrow">{REGISTER_ON ? "Register" : "Review"}</span>
            <h2 className="headline">New video. <span className="rest">{REGISTER_ON ? "It gets the next number and its file name." : "It gets its own folder in Dropbox to render into."}</span></h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" size={20} /></button>
        </div>
        <div className="row2">
          <label className="field"><span className="label">Title</span><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="LC Arizona" autoFocus /></label>
          {REGISTER_ON && (
            <label className="field">
              <span className="label">Short title (file names)</span>
              <input className="input mono" value={shortTitle} onChange={(e) => { setShort(e.target.value); setShortEdited(true); }} placeholder="LaunchFilm" spellCheck={false} aria-invalid={Boolean(shortBad)} />
            </label>
          )}
        </div>
        {REGISTER_ON && <p className="caption secondary" style={{ margin: "-8px 0 0" }}>First file: <code className="mono">NNNNN_{shortTitle || "ShortTitle"}_v1.mp4</code></p>}
        <label className="field">
          <span className="label">Project</span>
          <select className="input" value={chosen} onChange={(e) => setProjectId(e.target.value)}>
            {projects.map((p) => <option key={p._id} value={p._id}>{p.client ? `${p.client} · ` : ""}{projectLabel(p)}</option>)}
            <option value="__new">New project…</option>
          </select>
        </label>
        {isNew && (
          <>
            <div className="row2">
              <label className="field"><span className="label">Project name</span><input className="input" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Floor Trader Backrooms" /></label>
              <label className="field"><span className="label">Job number</span><input className="input" value={job} onChange={(e) => setJob(e.target.value)} placeholder="26127" /></label>
            </div>
            {mayFile && <label className="field">
              <span className="label">Client (optional)</span>
              <input className="input" value={client} onChange={(e) => setClient(e.target.value)} placeholder="Floor Trader" list="wr-reg-clients" />
              <datalist id="wr-reg-clients">{clientNames.map((c) => <option key={c} value={c} />)}</datalist>
            </label>}
          </>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dfoot">
          <button className="btn" type="button" onClick={onClose}>Cancel</button>
          <button className="btn primary" type="submit" disabled={busy}><Icon name="plus" size={16} />{REGISTER_ON ? (busy ? "Registering…" : "Register video") : busy ? "Making…" : "Make video"}</button>
        </div>
      </form>
    </Modal>
  );
}
