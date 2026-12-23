// Settings › Downloads (Heston, Dec 23: "in the app settings we should add a downloads menu for users to be able to download
// the mac app on their computer"): WP for Mac, on any computer you sign in on. Who sees it: "me and people ive invited then
// to everyone who has signed up", which is what the platform's own setting says (Admin › Mac download), so nothing here
// changes at launch. The server checks again before it hands out a link (convex/macDownload.ts), good for an hour.
import { useEffect, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Button, ListRow } from "../../ui/wp";
import { desktop } from "../../lib/desktop";
import { inIphoneApp } from "../../lib/inApp";
import { isHandheld } from "../../lib/download";
import { errText } from "../docs/pages/common";
import { SetHead } from "./Frame";

/** This login may download WP for Mac. False while it isn't known, so nothing flashes up and goes away. */
export function useMayDownloadMac(): boolean {
  return useQuery(api.macDownload.state, {})?.me?.may === "yes";
}

/** Where this page is open: only a Mac's own browser gets the file; anywhere else can email itself the link. */
export function macPlace(): "app" | "mac" | "elsewhere" {
  if (desktop()?.platform === "darwin") return "app";
  return !desktop() && !inIphoneApp() && /Macintosh/.test(navigator.userAgent) && !isHandheld() ? "mac" : "elsewhere";
}

/** "0.1.18" stays; "1.2.0" reads "1.2" (as on the product site's page). */
const shortVersion = (v: string) => v.replace(/^([1-9]\d*\.\d+)\.0$/, "$1");

function useMacDownload(show: (m: string) => void) {
  const start = useAction(api.macDownload.start), email = useMutation(api.macDownload.emailMe);
  const [busy, setBusy] = useState<"file" | "email" | null>(null), [sent, setSent] = useState(false), [started, setStarted] = useState(false);
  const run = async (what: "file" | "email", f: () => Promise<void>) => {
    setBusy(what);
    try { await f(); } catch (e) { show(errText(e)); } finally { setBusy(null); }
  };
  return {
    busy, sent, started,
    // The answer is an attachment, so the page stays where it is.
    download: () => run("file", async () => { const { url } = await start({}); location.assign(url); setStarted(true); }),
    emailMe: () => run("email", async () => { await email({}); setSent(true); }),
  };
}
const UNDER = { margin: 0, padding: "0 18px 16px" }; // in line with the row above it
type Mac = ReturnType<typeof useMacDownload>;

const EmailButton = ({ m, size }: { m: Mac; size?: "sm" }) => (m.sent
  ? <span className="wp-small secondary" role="status">Sent. Open it on your Mac.</span>
  : <Button size={size} loading={m.busy === "email"} onClick={() => void m.emailMe()}>Email me the link</Button>);
const FileButton = ({ m, size }: { m: Mac; size?: "sm" }) => (
  <Button size={size} variant={size ? undefined : "primary"} loading={m.busy === "file"} onClick={() => void m.download()}>{m.started ? "Download again" : "Download for Mac"}</Button>);

/** The owner's and team's page. */
export function DownloadsSection({ show }: { show: (m: string) => void }) {
  const st = useQuery(api.macDownload.state, {}), may = st?.me?.may === "yes";
  const m = useMacDownload(show), where = macPlace();
  const newest = useAction(api.macDownload.newest), asked = useRef(false);
  const [build, setBuild] = useState<{ version: string; size: number } | null | undefined>(undefined);
  useEffect(() => {
    if (!may || asked.current) return;
    asked.current = true;
    newest({}).then(setBuild, () => setBuild(null));
  }, [may]); // eslint-disable-line react-hooks/exhaustive-deps
  if (st === undefined) return null;
  if (!may) return <SetHead title="Nothing to download yet." sub="WP for Mac is invite only for now. Everything in WP also works in your browser." />;
  const about = build ? `Version ${shortVersion(build.version)} · ${Math.round(build.size / 1e6)} MB · macOS 13 or later` : build === null ? "There's nothing to download right now. Try again a little later." : "Checking the newest version…";
  return (
    <>
      <SetHead title="Get WP on your Mac." sub="Your projects in their own window, with alerts, a badge on the Dock and downloads saved straight to your Mac." />
      <div className="panel">
        <div className="prow">
          <span className="pl">WP for Mac<span className="psub" role="status">{about}</span></span>
          <span className="pr">{where === "mac" ? <FileButton m={m} /> : <EmailButton m={m} />}</span>
        </div>
        {where === "app" && <p className="wp-small secondary" style={UNDER}>You're using WP for Mac {desktop()!.appVersion} now, and it updates itself. For another Mac, open this page there, or email yourself the link.</p>}
        {where === "elsewhere" && <p className="wp-small secondary" style={UNDER}>It installs on the Mac you'll use it on. Open this page there, or email yourself the link.</p>}
        {where === "mac" && <ol className="wp-small secondary" style={{ ...UNDER, paddingLeft: 36, display: "grid", gap: 4 }}>
          <li>Open WP.dmg in your Downloads folder.</li>
          <li>Drag WP to Applications.</li>
          <li>Open WP. Your Mac asks once if you're sure: choose Open. Then sign in with the same email and password.</li>
        </ol>}
      </div>
    </>
  );
}

/** One row, for the settings that are a single page (a client's, a vendor's, a team member's). Nothing if they may not. */
export function MacDownloadRow({ plain, show }: { plain?: boolean; show: (m: string) => void }) {
  const may = useMayDownloadMac(), m = useMacDownload(show), where = macPlace();
  if (!may || where === "app") return null;
  const go = where === "mac" ? <FileButton m={m} size="sm" /> : <EmailButton m={m} size="sm" />;
  const sub = where === "mac" ? "WP in its own window, with alerts." : "Install it on your Mac. We'll email you the link.";
  return plain ? <div className="r"><span className="l"><b>WP for Mac</b><span>{sub}</span></span><span className="v">{go}</span></div>
    : <ListRow lead={{ icon: "laptop" }} title="WP for Mac" meta={sub} action={go} />;
}
