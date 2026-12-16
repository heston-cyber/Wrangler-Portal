// Settings › Dropbox drop folder: connect, see recent drops, and how to render into it.
import { DEFAULT_ROOT, dropboxRoot, setDropboxRoot } from "../../lib/finder";
import { Icon } from "../../ui/Icon";
import { useEffect, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { ago } from "../../lib/format";
import { linkProps } from "../../lib/router";
import { Modal, Spinner } from "../../ui/kit";
import { errText } from "../../lib/errText";

const STATUS: Record<string, string> = {
  waiting: "Waiting for it to finish",
  importing: "Importing",
  imported: "Imported",
  skipped: "Not imported",
  failed: "Failed",
  flagged: "Needs a new name",
};
const KIND: Record<string, string> = { client: "Client", project: "Project", video: "Video" };

export function DropboxSettings({ show }: { show: (m: string) => void }) {
  const s = useQuery(api.dropbox.status, {});
  const authUrl = useAction(api.dropbox.authUrl);
  const disconnect = useAction(api.dropbox.disconnect);
  const syncNow = useAction(api.dropbox.syncNow);
  const retryFolder = useMutation(api.dropbox.retryFolder);
  const answerMove = useMutation(api.dropbox.answerMove);
  const setTwoWay = useMutation(api.dropbox.setTwoWay);
  const makeFolders = useMutation(api.dropbox.makeFolders);
  const [busy, setBusy] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const [answering, setAnswering] = useState<string | null>(null);
  const answer = async (m: { kind: "project" | "video"; id: string; name: string }, yes: boolean) => {
    setAnswering(m.id);
    try { await answerMove({ kind: m.kind, id: m.id, yes }); show(yes ? `${m.name} moved` : s?.twoWay ? `${m.name} stays; its folder is going back` : `${m.name} stays where it is on the portal`); }
    catch (e) { show(errText(e)); }
    finally { setAnswering(null); }
  };

  // Back from Dropbox's approval page.
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const r = q.get("dropbox");
    if (!r) return;
    show(r === "connected" ? "Dropbox connected" : `Dropbox didn't connect: ${q.get("reason") ?? "unknown reason"}`);
    history.replaceState(null, "", "/settings/dropbox"); window.dispatchEvent(new Event("wr:navigate"));
    document.getElementById("dropbox")?.scrollIntoView({ block: "start" });
  }, [show]);

  const connect = async () => {
    setBusy(true);
    try { location.href = await authUrl({}); }
    catch (e) { setBusy(false); show(errText(e)); }
  };

  return (
    <>
      <div style={{ display: "grid", gap: 8 }} id="dropbox">
        <span className="eyebrow">Dropbox drop folder</span>
        <h1 className="headline">Render straight to review. <span className="rest">A render saved in a video's Dropbox folder becomes that video's next version.</span></h1>
      </div>

      <div className="panel">
        <div className="prow">
          <span className="pl">Dropbox
            <span className="secondary" style={{ display: "block", fontSize: 12.5 }}>
              {s === undefined ? "…" : !s.configured ? "Waiting on the Dropbox app key and secret in Convex." : s.connected ? `Connected${s.email ? ` as ${s.email}` : ""}${s.connectedAt ? ` · ${ago(s.connectedAt)}` : ""}` : "Not connected yet."}
            </span>
          </span>
          <span className="pr">
            {s?.connected ? (
              <>
                <button className="btn sm" onClick={async () => { await syncNow({}); show("Checking Dropbox now"); }}><Icon name="refresh" size={14} />Check now</button>
                <button className="btn sm" onClick={() => setConfirmOff(true)}>Disconnect</button>
              </>
            ) : (
              <button className="btn primary sm" disabled={busy || !s?.configured} onClick={() => void connect()}><Icon name="folder" size={16} />{busy ? "Opening Dropbox…" : "Connect Dropbox"}</button>
            )}
          </span>
        </div>
        {s?.connected && (
          <div className="prow">
            <span className="pl">Drop folder <span className="secondary" style={{ display: "block", fontSize: 12.5 }}>Checked every minute{s.lastSyncAt ? ` · last ${ago(s.lastSyncAt)}` : ""}.</span></span>
            <span className="pr"><code className="mono addr">Dropbox › Apps › Wrangler Review</code></span>
          </div>
        )}
        {s?.lastError && <div className="prow"><span className="pl error" style={{ fontSize: 13 }}>Last check failed: {s.lastError}</span></div>}
        {s?.connected && (
          <div className="prow">
            <span className="pl">Folders follow the portal
              <span className="secondary" style={{ display: "block", fontSize: 12.5 }}>
                {s.twoWay
                  ? "On: a client, project or video renamed or moved here has its Dropbox folder renamed or moved, and new projects and videos get folders. Nothing in Dropbox is ever deleted."
                  : "Off: the portal never makes, renames or moves a folder in Dropbox. Turning it on also makes a folder for every video already here (it adds folders; it moves and renames nothing)."}
              </span>
            </span>
            <span className="pr">
              <span className="rtag">{s.twoWay ? "On" : "Off"}</span>
              {s.twoWay && <button className="btn sm" title="Makes a folder for every video that has none. It only adds folders." onClick={async () => { try { await makeFolders({}); show("Making folders for the videos that have none."); } catch (e) { show(errText(e)); } }}>Make the folders</button>}
              <button className="btn sm" onClick={async () => { try { const on = await setTwoWay({ on: !s.twoWay }); show(on ? "On. Folders for the videos already here are being made." : "Off. The portal won't change folders in Dropbox."); } catch (e) { show(errText(e)); } }}>{s.twoWay ? "Turn off" : "Turn on"}</button>
            </span>
          </div>
        )}
        <div className="prow">
          <span className="pl">Dropbox on this Mac <span className="secondary" style={{ display: "block", fontSize: 12.5 }}>For Reveal in Finder (it copies the path for Finder's ⌘⇧G). Kept in this browser. To get it: in Finder, right-click your Dropbox folder, hold Option, choose Copy “Dropbox” as Pathname, and paste it here.</span></span>
          <span className="pr"><input className="input mono" style={{ minWidth: 260 }} defaultValue={dropboxRoot()} placeholder={DEFAULT_ROOT} aria-label="Dropbox folder on this Mac"
            onBlur={(e) => { const v = e.currentTarget.value.replace(/^file:\/\//, "").trim(); if (v !== dropboxRoot()) { setDropboxRoot(v); show("Saved for this browser."); } }}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} /></span>
        </div>
        <div className="prow">
          <span className="pl">Transcripts <span className="secondary" style={{ display: "block", fontSize: 12.5 }}>{s?.transcripts ? "Every new version is transcribed by ElevenLabs, word by word." : "Off until the ElevenLabs key is in Convex."}</span></span>
          <span className="pr"><span className="rtag">{s?.transcripts ? "On" : "Off"}</span></span>
        </div>
      </div>

      {s?.connected && s.moveAsks.length > 0 && (
        <div className="panel">
          <div className="prow"><span className="pl"><b>Moved in Dropbox</b> <span className="secondary" style={{ display: "block", fontSize: 12.5 }}>These folders were moved to another client in Dropbox. The portal hasn't moved them yet: moving one lets the other client's people see its cuts.</span></span></div>
          {s.moveAsks.map((m) => (
            <div className="prow droprow" key={m.id}>
              <span className="pl">
                <b>{m.name}</b>
                <span className="secondary" style={{ display: "block", fontSize: 12.5 }}>{KIND[m.kind]} · from {m.from} to {m.to} · {ago(m.at)}</span>
                {m.carries && <span className="secondary" style={{ display: "block", fontSize: 12.5 }}>{m.carries}</span>}
              </span>
              <span className="pr">
                <button className="btn sm" disabled={answering === m.id} onClick={() => void answer(m, false)}>{s.twoWay ? "Put the folder back" : "Leave it where it is here"}</button>
                <button className="btn primary sm" disabled={answering === m.id} onClick={() => void answer(m, true)}>Move it</button>
              </span>
            </div>
          ))}
        </div>
      )}

      {s?.connected && s.outOfStep.length > 0 && (
        <div className="panel">
          <div className="prow"><span className="pl"><b>Out of step with Dropbox</b> <span className="secondary" style={{ display: "block", fontSize: 12.5 }}>The portal couldn't rename, move or make these folders. Nothing was lost; the portal's name stands.</span></span></div>
          {s.outOfStep.map((e) => (
            <div className="prow droprow" key={e.id}>
              <span className="pl">
                <b>{e.name}</b>
                <span className="secondary error" style={{ display: "block", fontSize: 12.5 }}>{KIND[e.kind]} · {e.text} · {ago(e.at)}</span>
              </span>
              <span className="pr"><button className="btn sm" onClick={async () => { await retryFolder({ kind: e.kind, id: e.id }); show("Trying again"); }}><Icon name="refresh" size={14} />Try again</button></span>
            </div>
          ))}
        </div>
      )}

      {s?.connected && (
        <div className="panel">
          <div className="prow"><span className="pl"><b>Recent drops</b></span></div>
          {s.recent.length === 0 ? (
            <div className="prow"><span className="pl secondary">Nothing dropped yet.</span></div>
          ) : s.recent.map((f) => (
            <div className="prow droprow" key={f._id}>
              <span className="pl">
                <code className="mono">{f.path.split("/").filter(Boolean).join(" › ")}</code>
                <span className={`secondary busyline${f.status === "failed" || f.status === "flagged" ? " error" : ""}`} style={{ fontSize: 12.5 }}>
                  {(f.status === "waiting" || f.status === "importing") && <Spinner />}{STATUS[f.status] ?? f.status}{f.status === "imported" ? (f.versionNumber ? ` as v${f.versionNumber}` : " · its version was deleted on the site") : ""}
                  {f.reason && f.status !== "waiting" && f.status !== "importing" ? ` · ${f.reason}` : ""} · {ago(f.at)}
                </span>
              </span>
              {f.videoId && <span className="pr"><a className="btn sm" {...linkProps(`/v/${f.videoId}?version=${f.versionNumber}`)}><Icon name="arrow-up-right" size={14} />Open</a></span>}
            </div>
          ))}
        </div>
      )}

      <div className="panel setup">
        <div className="prow"><span className="pl"><b>How to render into it</b> <span className="secondary" style={{ display: "block", fontSize: 12.5 }}>The folder decides the video: <code className="mono">Clients/‹Client›/‹Project›/‹Video›/</code> or <code className="mono">Projects/‹Project›/‹Video›/</code>.</span></span></div>
        <ol className="steps">
          <li>Every video has its own folder inside its project's folder. Make a folder in Dropbox and the video appears here (even empty); with <b>Folders follow the portal</b> on, a video made here gets its folder in Dropbox.</li>
          <li>In Resolve's Deliver page, pick the <b>Wrangler Review</b> preset that fits (16x9, Scope or Vertical) and set <b>Location</b> to the video's folder. Any file name works: each file saved there is the video's next version. A name ending in <code className="mono">_v3</code> becomes version 3 when that number is free.</li>
          <li>A render made with a Wrangler Review preset plays on the site about a minute after Dropbox finishes, exactly as rendered. Anything else (ProRes, a .mov, an MP4 with the index at the end) is converted by Bunny first, which takes longer.</li>
          <li>A file that isn't directly inside a video's folder (loose in the project's folder, or in a folder deeper down) isn't picked up; Recent drops says why. Your original always stays in Dropbox.</li>
          <li>Rename or move a folder in Dropbox and the portal follows within a minute. With <b>Folders follow the portal</b> on it works the other way too: rename or move a client, project or video here and its folder is renamed or moved. Download links keep working through a rename. The video's title on the portal is its name: a file's name never changes it. Deleting never crosses over, either way. A folder moved to another client waits above for your yes.</li>
          <li>A project folder named <code className="mono">26122 Spirit Days</code> gives the project job 26122. Folders starting with <code className="mono">_</code> and anything else at the top level are left alone.</li>
        </ol>
      </div>

      {confirmOff && (
        <Modal onClose={() => setConfirmOff(false)} label="Disconnect Dropbox" width={460}>
          <div style={{ display: "grid", gap: 18 }}>
            <div className="dhead">
              <h2 className="headline">Disconnect Dropbox? <span className="rest">New renders stop showing up. Versions already imported stay, and nothing in Dropbox is touched.</span></h2>
            </div>
            <div className="dfoot">
              <button className="btn" onClick={() => setConfirmOff(false)}>Cancel</button>
              <button className="btn primary" onClick={async () => { await disconnect({}); setConfirmOff(false); show("Dropbox disconnected"); }}>Disconnect</button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
