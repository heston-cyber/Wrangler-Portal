// Settings › Integrations › Social posting (MK4, Dec 22; Figma D12, D13 and P5): the accounts approved posts go out to. Each
// business uses its own Meta and Google apps (MK-D1), so connecting is: get the app's keys, paste them, sign in. Owner only;
// the secret goes straight to the server, which keeps it sealed and never sends it back.
import { useEffect, useRef, useState } from "react";
import { useAction, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import { PLATFORM_NAMES } from "../../../convex/lib/posts";
import { Button, ButtonLink, DialogHeader, SkeletonRows, StatusChip, TextField } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { Modal, useConfirm } from "../../ui/kit";
import { useLocation } from "../../lib/router";
import { errText } from "../docs/pages/common";
import { Mark } from "../marketing/planner/parts";
import { SetHead } from "./Frame";
import { SocialGuide } from "./SocialGuide";
import "./social.css";

export type Account = FunctionReturnType<typeof api.social.accounts>[number];
type On = Account["platform"];
const TZ = "America/Chicago";
const day = (ms: number) => new Date(ms).toLocaleDateString("en-US", { timeZone: TZ, month: "short", day: "numeric" });
const when = (ms: number) => (day(ms) === day(Date.now()) ? `today at ${new Date(ms).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" })}` : day(ms));
const APP = { instagram: { a: "a Meta app", your: "your Meta app", site: "Meta for Developers", id: "Instagram app ID", secret: "Instagram app secret" }, youtube: { a: "a Google Cloud app", your: "your Google Cloud app", site: "Google Cloud", id: "Client ID", secret: "Client secret" } } as const;
const things = (a: Account) => `${a.scheduled} ${a.platform === "youtube" ? "video" : "post"}${a.scheduled === 1 ? "" : "s"}`;

export function SocialSettings({ show }: { show: (m: string) => void }) {
  const accounts = useQuery(api.social.accounts, {});
  const { search } = useLocation();
  const [open, setOpen] = useState<{ platform: On; step: 1 | 2 | 3 } | null>(null), [guide, setGuide] = useState<On | null>(null);
  const said = useRef(false);
  useEffect(() => { // just signed in (SocialReturn.tsx)
    const on = new URLSearchParams(search).get("connected");
    if (said.current || !accounts || (on !== "instagram" && on !== "youtube")) return;
    said.current = true;
    history.replaceState(null, "", "/settings/social");
    if (accounts.some((a) => a.platform === on && a.connected && !a.trouble)) show(`${PLATFORM_NAMES[on]} is connected.`);
  }, [accounts, search, show]);
  const chosen = accounts?.find((a) => a.platform === open?.platform);
  return (
    <>
      <SetHead title="Post to your social accounts." sub="Connect each account once. Approved posts then go out on their own at the time you picked." />
      <div className="soc">
        <span className="wp-eyebrow">Social posting</span>
        {!accounts ? <SkeletonRows n={3} label="Loading your accounts" /> : accounts.map((a) => <AccountCard key={a.platform} a={a} show={show} onSetUp={(step) => setOpen({ platform: a.platform, step })} />)}
        <section className="soc-card" aria-label="TikTok">
          <span className="tile"><Mark platform="tiktok" size={20} /></span>
          <div className="txt"><h2>TikTok <StatusChip tone="neutral">Reminders only</StatusChip></h2><p>TikTok doesn't let small apps post for you. When a TikTok post is due, you get a reminder with the video and caption ready to go.</p></div>
          <div className="acts"><ButtonLink to="/settings/notifications" size="sm" icon="bell">Reminder settings</ButtonLink></div>
        </section>
        <section className="soc-why"><div><h2>Each business uses its own developer apps</h2><p>Instagram needs a Meta app and YouTube needs a Google Cloud app. Setting both up takes about an hour, once.</p></div><Button size="sm" icon="document" onClick={() => setGuide("instagram")}>Open setup guide</Button></section>
      </div>
      {open && chosen && !guide && <Connect key={open.platform} a={chosen} from={open.step} onGuide={() => setGuide(open.platform)} onClose={() => setOpen(null)} />}
      {guide && <SocialGuide at={guide} accounts={accounts ?? []} onClose={() => setGuide(null)} back={!!open} />}
    </>
  );
}

function AccountCard({ a, show, onSetUp }: { a: Account; show: (m: string) => void; onSetUp: (step: 1 | 2 | 3) => void }) {
  const authUrl = useAction(api.social.authUrl), disconnect = useAction(api.social.disconnect);
  const [busy, setBusy] = useState<"in" | "out" | null>(null), [error, setError] = useState<string | null>(null);
  const [ask, confirmNode] = useConfirm();
  const name = PLATFORM_NAMES[a.platform], app = APP[a.platform];
  const signIn = async () => { setBusy("in"); setError(null); try { window.location.assign(await authUrl({ platform: a.platform })); } catch (e) { setError(errText(e)); setBusy(null); } };
  const off = async () => {
    if (!(await ask({ title: `Disconnect ${name}?`, body: `${a.scheduled ? `${things(a)} on the schedule will turn into reminders. ` : ""}Your app's keys stay, so you can sign in again. Posts already up stay there.`, yes: "Disconnect" }))) return;
    setBusy("out"); setError(null);
    try { await disconnect({ platform: a.platform }); show(`${name} is disconnected.`); } catch (e) { setError(errText(e)); } finally { setBusy(null); }
  };
  const meta = a.connected ? [a.trouble ? a.name : null, a.kind, a.trouble ? null : a.connectedAt ? `Signed in ${day(a.connectedAt)}` : null, `keys from ${app.your}`].filter(Boolean).join(" · ") : a.appId ? `Keys saved from ${app.your}` : null;
  return (
    <section className={`soc-card${a.trouble ? " bad" : ""}`} aria-label={name}>
      <span className="tile"><Mark platform={a.platform} size={20} /></span>
      <div className="txt">
        <h2>{name} {a.trouble ? <StatusChip tone="danger">Needs attention</StatusChip> : a.connected ? <StatusChip tone="success">Connected</StatusChip> : <StatusChip tone="neutral">Not connected</StatusChip>}</h2>
        {a.trouble ? <p className="red">{a.trouble.text} It stopped {when(a.trouble.at)}. Until you sign in again, {name} posts turn into reminders.</p>
          : a.connected ? <p>{a.name}. {a.scheduled ? `${things(a)} ${a.scheduled === 1 ? "is" : "are"} scheduled.` : "Nothing is scheduled there right now."}</p>
          : <p>{a.appId ? `The keys are in. Sign in with the ${name} account you post from.` : `Connect it with ${app.a}. Until then, ${name} posts come to you as reminders.`}</p>}
        {meta && <span className="meta">{meta}</span>}
        {error && <p className="error" role="alert">{error}</p>}
      </div>
      <div className="acts">
        {a.appId ? <Button size="sm" icon="key" onClick={() => onSetUp(2)}>Keys</Button> : <Button size="sm" variant="primary" onClick={() => onSetUp(1)}>Connect</Button>}
        {a.trouble || (a.appId && !a.connected) ? <Button size="sm" variant="primary" loading={busy === "in"} onClick={() => void signIn()}>{a.trouble ? "Sign in again" : "Sign in"}</Button> : a.connected ? <Button size="sm" variant="ghost" loading={busy === "out"} onClick={() => void off()}>Disconnect</Button> : null}
      </div>
      {confirmNode}
    </section>
  );
}

/** The three steps: make the app, paste its keys, sign in. */
function Connect({ a, from, onClose, onGuide }: { a: Account; from: 1 | 2 | 3; onClose: () => void; onGuide: () => void }) {
  const save = useAction(api.social.saveKeys), authUrl = useAction(api.social.authUrl), disconnect = useAction(api.social.disconnect);
  const [step, setStep] = useState(from), [id, setId] = useState(a.appId ?? ""), [secret, setSecret] = useState("");
  const [busy, setBusy] = useState<"save" | "in" | "gone" | null>(null), [bad, setBad] = useState<{ field: "appId" | "secret" | "all"; text: string } | null>(null);
  const [ask, confirmNode] = useConfirm();
  const name = PLATFORM_NAMES[a.platform], app = APP[a.platform], same = a.hasSecret && id.trim() === a.appId && !secret.trim();
  const keep = async (): Promise<boolean> => {
    if (same) return true;
    setBusy("save"); setBad(null);
    try { const r = await save({ platform: a.platform, appId: id, ...(secret.trim() ? { secret } : {}) }); if (!r.ok) { setBad({ field: r.field, text: r.text }); return false; } setSecret(""); return true; }
    catch (e) { setBad({ field: "all", text: errText(e) }); return false; } finally { setBusy(null); }
  };
  const signIn = async () => { setBusy("in"); setBad(null); try { window.location.assign(await authUrl({ platform: a.platform })); } catch (e) { setBad({ field: "all", text: errText(e) }); setBusy(null); } };
  const forget = async () => {
    if (!(await ask({ title: `Remove the ${name} keys?`, body: `WP forgets ${app.your}'s keys and signs out of ${name}. ${name} posts turn into reminders until you set it up again.`, yes: "Remove keys" }))) return;
    setBusy("gone");
    try { await disconnect({ platform: a.platform, keys: true }); onClose(); } catch (e) { setBad({ field: "all", text: errText(e) }); setBusy(null); }
  };
  const all = bad?.field === "all" && <p className="error" role="alert">{bad.text}</p>;
  return (
    <Modal onClose={onClose} label={`Connect ${name}`} width={520}>
      <form className="crm-dialog soc-steps" onSubmit={(e) => { e.preventDefault(); if (step === 1) setStep(2); else if (step === 2) void keep().then((ok) => ok && setStep(3)); else void signIn(); }}>
        <DialogHeader eyebrow={`Step ${step} of 3`} title={`Connect ${name}`} onClose={onClose}
          body={step === 1 ? `First, make ${app.a} for your business. It's free, and only your business uses it.` : step === 2 ? `Paste the keys from ${app.your}. WP uses them only to post for this business.` : `Sign in with the ${name} account you post from. ${name === "Instagram" ? "It has to be a Business or Creator account." : "Pick the Google account, or the brand, that has the channel."}`} />
        {step === 1 && <>
          <ol className="soc-list">
            {(a.platform === "instagram" ? ["Go to Meta for Developers and create an app for managing content on Instagram.", "Under Instagram, open API setup with Instagram login. The app ID and secret are at the top.", "Paste WP's redirect address there, on the next step."]
              : ["Go to Google Cloud, make a project, and turn on YouTube Data API v3.", "Set up Google's sign-in screen, then press Publish app, so the sign-in doesn't end every 7 days.", "Make an OAuth client for a web application. It gives you the client ID and secret."]).map((t) => <li key={t}>{t}</li>)}
          </ol>
          <p className="soc-note">The setup guide has every click, with the exact words to pick.</p>
        </>}
        {step === 2 && <>
          <TextField label={app.id} value={id} autoComplete="off" spellCheck={false} data-1p-ignore onChange={(e) => { setId(e.target.value); setBad(null); }} error={bad?.field === "appId" ? bad.text : undefined} />
          <TextField label={app.secret} type="password" value={secret} autoComplete="new-password" spellCheck={false} data-1p-ignore placeholder={a.hasSecret ? "Saved. Paste a new one to change it" : ""} onChange={(e) => { setSecret(e.target.value); setBad(null); }} error={bad?.field === "secret" ? bad.text : undefined} />
          <Address label={a.platform === "instagram" ? "Redirect address" : "Authorized redirect address"} value={a.redirect} hint={a.platform === "instagram" ? "Paste this into your Meta app under Business login settings, as the OAuth redirect URI." : "Paste this into your OAuth client under Authorized redirect URIs."} />
          <p className="soc-note"><Icon name="lock" size={16} />Only owners can open this page. The secret is stored locked and is never shown again after you save it.</p>
          {a.appId && <button type="button" className="soc-link" disabled={!!busy} onClick={() => void forget()}>Remove these keys</button>}
        </>}
        {step === 3 && <>
          {"deauthorize" in a && a.deauthorize && <>
            <Address label="Deauthorize callback URL" value={a.deauthorize} />
            <Address label="Data deletion request URL" value={a.deletion!} hint="Paste both into your Meta app under Business login settings. Meta uses them to tell WP when someone takes its access away." />
          </>}
          <p className="soc-note"><Icon name="info" size={16} />{name === "Instagram" ? "Leave every switch on when Instagram asks, or WP can't post." : "Google may say it hasn't checked this app. It's your own app, so open Advanced and continue, then tick the YouTube box."}</p>
        </>}
        {all}
        <div className="dfoot">
          {step > 1 && <Button variant="ghost" onClick={() => { setBad(null); setStep(step === 3 ? 2 : 1); }}>Back</Button>}
          <Button onClick={onGuide}>Open setup guide</Button>
          <Button variant="primary" type="submit" loading={busy === "save" || busy === "in"} disabled={!!busy || (step === 2 && !id.trim())}>{step === 1 ? "I have the app" : step === 2 ? "Save and continue" : `Sign in with ${name === "YouTube" ? "Google" : name}`}</Button>
        </div>
      </form>
      {confirmNode}
    </Modal>
  );
}

/** An address to paste into the platform's form. */
export function Address({ label, value, hint }: { label: string; value: string; hint?: string }) {
  const [did, setDid] = useState<string | null>(null), box = useRef<HTMLInputElement>(null);
  const copy = async () => { try { await navigator.clipboard.writeText(value); setDid("Copied"); } catch { box.current?.select(); setDid("Press copy on your keyboard"); } window.setTimeout(() => setDid(null), 2500); };
  return (
    <div className="soc-addr"><span className="wp-field-label">{label}</span>
      <div><input ref={box} className="input" readOnly value={value} aria-label={label} onFocus={(e) => e.currentTarget.select()} /><Button icon="copy" onClick={() => void copy()}>{did ?? "Copy"}</Button></div>
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}
