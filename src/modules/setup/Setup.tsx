// Phase 7 step 2 (D109, D111): a new business's setup, frames 750:1123 (2 Your business), 750:1399 (3 Email), 750:1649
// (4 Pricing), 750:1885 (5 Connections), 750:2099 (6 First client). Step 1 is the sign-in (SignIn's owner Welcome). Every
// step has Finish later; Continue saves and moves on to the next page with something left. From step 3 the page wears the
// colours just chosen (Q33: it starts in the WranglerPortal look and becomes theirs).
// Dec 23 (Heston; Figma 1379:176663): the pages show the setup tracker's own count (lib/setupTrack.ts), which replaced
// Home's checklist (751:1096); Wrangler Productions has them too; and page 7 is WP's own apps, for a team member as well.
// Not built from the frames: step 2's Time zone. Every date the portal shows is in Central Time today; a per-business
// time zone is a separate change (reported to Heston, Nov 18).
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { Id } from "../../../convex/_generated/dataModel";
import { api } from "../../../convex/_generated/api";
import { Button, StatusChip, TextArea, TextField } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { errLine } from "../../ui/hold";
import { navigate, linkProps } from "../../lib/router";
import { Frame } from "../payments/ClientInvoice";
import { isOver, nextPage, openOnMac, useTrack, type Track } from "../../lib/setupTrack";
import { SetupHead, SkipStep } from "./SetupHead";

type Step = 2 | 3 | 4 | 5 | 6;
const APPS = ["mac", "macAlerts", "macLogin", "iphone"];
/** Each page's own steps in the tracker. */
const PAGES: { page: Step | 7; keys: string[] }[] = [{ page: 2, keys: ["business"] }, { page: 3, keys: ["emails"] }, { page: 4, keys: ["rates"] }, { page: 5, keys: ["stripe", "dropbox", "claude", "calendar"] }, { page: 6, keys: ["client"] }, { page: 7, keys: APPS }];
const TITLES: Record<Step, [string, string, string]> = {
  2: ["Your business", "Your business and its look.", "Clients see this on every page and email."],
  3: ["Email", "How your emails look.", "Invoices, invites and updates go out under your name."],
  4: ["Pricing", "Your rates.", "Quotes, proposals and estimates suggest prices from these. Fill in what you know; the rest lives in Settings › Pricing."],
  5: ["Connect your tools", "Connect your tools.", "All optional. Skip any you don't use; you can connect them later in Settings."],
  6: ["First client", "Invite your first client.", "They get a welcome email in your look and set up their side."],
};
const KEY: Record<Step, "business" | "email" | "pricing" | "connections" | "client"> = { 2: "business", 3: "email", 4: "pricing", 5: "connections", 6: "client" };
const hex = (v: string) => /^#[0-9a-fA-F]{6}$/.test(v);

/** `team`: a team member sets up only WP's own apps; the rest is the owner's. */
export default function Setup({ start, team }: { start: number | null; team?: boolean }) {
  return team || start === 7 ? <AppsPage team={!!team} /> : <OwnerSetup key={start ?? ""} start={start} />;
}

function OwnerSetup({ start }: { start: number | null }) {
  const track = useTrack();
  const st = useQuery(api.setup.state, {});
  const biz = useQuery(api.business.settings, {});
  const mark = useMutation(api.setup.step);
  const [step, setStep] = useState<Step>(() => (start && start >= 2 && start <= 6 ? start : 2) as Step);
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const placed = useRef(false);
  useEffect(() => { // open on the step they left, unless a step was asked for
    if (placed.current || !st || start) return;
    placed.current = true;
    setStep(Math.min(6, Math.max(2, st.step + 2)) as Step);
  }, [st, start]);
  if (st === null) return <Frame inShell={false} bar={null}><p className="wp-body">Setup is done for this business. <a {...linkProps("/")}>Back to the portal</a></p></Frame>;
  if (!st || !biz) return <Frame inShell={false} bar={null}><p className="wp-small secondary">Loading…</p></Frame>;
  const themed = step >= 3 && hex(biz.accent ?? "");
  const later = async () => { await mark({ at: step - 2 }).catch(() => undefined); navigate("/"); };
  const on = () => { // the next page with something left; with nothing left, their Home
    const n = nextPage(track, PAGES, step);
    if (n === null || (n === 7 && !track)) navigate("/"); else if (n === 7) navigate("/setup?step=7"); else { setErr(null); setStep(n as Step); window.scrollTo(0, 0); }
  };
  const go = async (save: () => Promise<unknown>) => {
    setBusy(true); setErr(null);
    try { await save(); await mark({ done: KEY[step], at: step - 1 }); on(); }
    catch (e) { setErr(errLine(e)); } finally { setBusy(false); }
  };
  const [label, title, sub] = TITLES[step];
  return (
    <Frame inShell={false} bar={null} brand={step >= 3 ? { name: biz.name, logoUrl: biz.logoUrl } : null}>
      <div className="ob" style={themed ? { ["--accent" as string]: biz.accent!, ["--ob-bg" as string]: hex(biz.background ?? "") ? biz.background! : undefined } : undefined}>
        {step < 3 && <span className="ob-brand">WranglerPortal</span>}
        <SetupHead t={track} label={label} />
        <h1 className="wp-h2">{title}</h1>
        <p className="wp-body secondary">{sub}</p>
        {step === 2 && <BusinessStep biz={biz} busy={busy} err={err} onNext={go} onLater={later} onBack={null} />}
        {step === 3 && <EmailStep skip={<SkipStep t={track} k="emails" onSkip={on} />} biz={biz} busy={busy} err={err} onNext={go} onLater={later} onBack={() => setStep(2)} />}
        {step === 4 && <PricingStep skip={<SkipStep t={track} k="rates" onSkip={on} />} rates={st.rates} perDay={st.perDay} busy={busy} err={err} onNext={go} onLater={later} onBack={() => setStep(3)} />}
        {step === 5 && <ConnectStep t={track} c={st.connections} busy={busy} err={err} onNext={go} onLater={later} onBack={() => setStep(4)} />}
        {step === 6 && <ClientStep skip={<SkipStep t={track} k="client" onSkip={on} />} busy={busy} err={err} onNext={go} onLater={later} onBack={() => setStep(5)} />}
      </div>
    </Frame>
  );
}

type Biz = NonNullable<ReturnType<typeof useQuery<typeof api.business.settings>>>;
type StepProps = { busy: boolean; err: string | null; onNext: (save: () => Promise<unknown>) => Promise<void>; onLater: () => Promise<void>; onBack: (() => void) | null; skip?: React.ReactNode };

function Foot({ busy, err, onLater, onBack, skip, next = "Continue", disabled }: Omit<StepProps, "onNext"> & { next?: string; disabled?: boolean }) {
  return (
    <>
      {err && <p className="error" role="alert">{err}</p>}
      <div className="ob-foot">
        <button type="button" className="linkbtn" onClick={() => void onLater()}>Finish later</button>
        <span className="sp" />
        {skip}
        {onBack && <Button variant="ghost" onClick={onBack}>Back</Button>}
        <Button type="submit" variant="primary" loading={busy} disabled={disabled}>{next}</Button>
      </div>
    </>
  );
}

function BusinessStep({ biz, ...p }: { biz: Biz } & StepProps) {
  const save = useMutation(api.business.updateSettings);
  const [f, setF] = useState({ name: biz.name, legalName: biz.legalName ?? "", accent: biz.accent ?? "", background: biz.background ?? "" });
  const bad = (v: string) => !!v && !hex(v);
  return (
    <form onSubmit={(e) => { e.preventDefault(); void p.onNext(() => save({ name: f.name, legalName: f.legalName || null, accent: f.accent.toUpperCase() || null, background: f.background.toUpperCase() || null })); }}>
      <div className="ob-card glass">
        <div className="ob-two">
          <TextField label="Business name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required maxLength={80} />
          <TextField label="Legal name" value={f.legalName} onChange={(e) => setF({ ...f, legalName: e.target.value })} maxLength={120} />
        </div>
        <div className="ob-two"><LogoPick label="Logo · on dark" which="dark" url={biz.logoUrl} /><LogoPick label="Logo · on light" which="light" url={biz.logoLightUrl ?? null} /></div>
        <div className="ob-two">
          <TextField label="Accent colour" value={f.accent} onChange={(e) => setF({ ...f, accent: e.target.value.trim() })} placeholder="#FF0000" maxLength={7} error={bad(f.accent) ? "A colour like #2F7BFF." : undefined} />
          <TextField label="Background colour" value={f.background} onChange={(e) => setF({ ...f, background: e.target.value.trim() })} placeholder="#030104" maxLength={7} error={bad(f.background) ? "A colour like #06080D." : undefined} />
        </div>
        <p className="wp-small secondary">Logos up to 1 MB: PNG, JPG, SVG or WebP. You can change all of this in Settings › Business.</p>
      </div>
      <Foot {...p} disabled={!f.name.trim() || bad(f.accent) || bad(f.background)} />
    </form>
  );
}

function LogoPick({ label, which, url }: { label: string; which: "dark" | "light"; url: string | null }) {
  const uploadUrl = useMutation(api.business.logoUploadUrl);
  const setLogo = useMutation(api.business.setLogo);
  const input = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const pick = async (file: File) => {
    if (!/^image\/(png|jpeg|svg\+xml|webp)$/.test(file.type) || file.size > 1_000_000) { setMsg("Use a PNG, JPG, SVG or WebP image under 1 MB."); return; }
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(await uploadUrl({}), { method: "POST", headers: { "Content-Type": file.type }, body: file });
      if (!r.ok) throw new Error("The upload didn't finish. Try again.");
      const { storageId } = (await r.json()) as { storageId: Id<"_storage"> };
      await setLogo({ storageId, which });
    } catch (e) { setMsg(errLine(e)); } finally { setBusy(false); }
  };
  return (
    <div className="wp-field">
      <span className="wp-field-label">{label}</span>
      <button type="button" className={`ob-drop${which === "light" ? " light" : ""}`} aria-busy={busy || undefined} onClick={() => input.current?.click()}
        onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) void pick(f); }}>
        {url ? <img src={url} alt="" /> : <><Icon name="upload" size={16} /> Drop, or <b>browse</b></>}
      </button>
      {msg && <span className="wp-small error">{msg}</span>}
      <input ref={input} type="file" hidden accept="image/png,image/jpeg,image/svg+xml,image/webp" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void pick(f); }} />
    </div>
  );
}

function EmailStep({ biz, ...p }: { biz: Biz } & StepProps) {
  const save = useMutation(api.business.updateSettings);
  const [f, setF] = useState({ emailFromName: biz.emailFromName ?? biz.name, replyTo: biz.replyTo ?? biz.ownerEmail ?? "", address: biz.address ?? "", privacyUrl: biz.privacyUrl ?? "" });
  return (
    <form onSubmit={(e) => { e.preventDefault(); void p.onNext(() => save({ emailFromName: f.emailFromName || null, replyTo: f.replyTo || null, address: f.address || null, privacyUrl: f.privacyUrl || null })); }}>
      <div className="ob-card glass">
        <div className="ob-two">
          <TextField label="From name" value={f.emailFromName} onChange={(e) => setF({ ...f, emailFromName: e.target.value })} maxLength={80} />
          <TextField label="Replies go to" type="email" value={f.replyTo} onChange={(e) => setF({ ...f, replyTo: e.target.value })} />
        </div>
        <TextArea label="Business address" value={f.address} rows={3} onChange={(e) => setF({ ...f, address: e.target.value })} placeholder={"Street\nCity, state ZIP"} maxLength={300} />
        <TextField label="Privacy policy link" type="url" value={f.privacyUrl} onChange={(e) => setF({ ...f, privacyUrl: e.target.value })} placeholder="https://" />
        <p className="wp-small secondary">Stripe needs the address and privacy link on receipts.</p>
      </div>
      <Foot {...p} />
    </form>
  );
}

type RatesIn = { hourly: number | null; daily: number | null; shooting: number | null; editing: number | null };
/** `perDay`: a kind of work charged by the day, which this page (rates per hour) only shows. */
function PricingStep({ rates, perDay, ...p }: { rates: RatesIn; perDay: Record<"shooting" | "editing", number | null> } & StepProps) {
  const save = useMutation(api.setup.saveRates);
  const [f, setF] = useState(() => Object.fromEntries(Object.entries(rates).map(([k, x]) => [k, x === null ? "" : String(x)])) as Record<keyof RatesIn, string>);
  const num = (s: string) => (s.trim() === "" ? undefined : Number(s.replace(/[$,]/g, "")));
  const bad = Object.values(f).some((s) => s.trim() !== "" && !(Number(s.replace(/[$,]/g, "")) >= 0));
  const field = (k: keyof RatesIn, label: string, ph: string) => <TextField label={label} inputMode="decimal" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} placeholder={ph} />;
  const kind = (k: "shooting" | "editing", label: string) => perDay[k] === null ? field(k, label, "$000 / hour") : <TextField label={label} value={`$${perDay[k]!.toLocaleString("en-US")} / day`} disabled readOnly />;
  return (
    <form onSubmit={(e) => { e.preventDefault(); void p.onNext(() => save({ hourly: num(f.hourly), daily: num(f.daily), shooting: num(f.shooting), editing: num(f.editing) })); }}>
      <div className="ob-card glass">
        <div className="ob-two">{field("hourly", "Hourly rate", "$000")}{field("daily", "Daily rate", "$0,000")}</div>
        <div className="ob-two">{kind("shooting", "Shooting rate")}{kind("editing", "Editing rate")}</div>
        <p className="wp-small secondary">Discounts, multipliers, subcontractor costs and a custom formula are in Settings › Pricing.</p>
      </div>
      <Foot {...p} disabled={bad} />
    </form>
  );
}

const TOOLS = [
  { k: "stripe", name: "Stripe", sub: "Send invoices and take card and bank payments", to: "/settings/payments", verb: "Connect" },
  { k: "dropbox", name: "Dropbox", sub: "Final files, uploads and file requests", to: "/settings/dropbox", verb: "Connect" },
  { k: "claude", name: "Claude connectors", sub: "Draft proposals, notes and ledger entries from your own Claude app", to: "/settings/connectors", verb: "Set up" },
  { k: "calendar", name: "Google Calendar", sub: "Put shoots on your calendar", to: "/settings/calendar", verb: "Connect" },
] as const;
function ConnectStep({ t: track, c, ...p }: { t: Track | null | undefined; c: Record<"stripe" | "dropbox" | "claude" | "calendar", boolean> } & StepProps) {
  return (
    <form onSubmit={(e) => { e.preventDefault(); void p.onNext(async () => null); }}>
      <div className="ob-card glass ob-tools">
        {TOOLS.map((t) => (
          <div key={t.k} className="ob-tool"><span><b>{t.name}</b><span className="wp-small secondary">{t.sub}</span></span>
            {c[t.k] ? <StatusChip tone="success">Connected</StatusChip> : <span className="ob-toolacts"><Skippable t={track} k={t.k} /><Button size="sm" onClick={() => navigate(t.to)}>{t.verb}</Button></span>}</div>
        ))}
        <p className="wp-small secondary">Each one opens its page in Settings. The setup icon at the top right shows what's left.</p>
      </div>
      <Foot {...p} />
    </form>
  );
}

function ClientStep(p: StepProps) {
  const send = useMutation(api.setup.firstClient);
  const [f, setF] = useState({ company: "", name: "", email: "" });
  return (
    <form onSubmit={(e) => { e.preventDefault(); void p.onNext(() => send(f)); }}>
      <div className="ob-card glass">
        <TextField label="Company" value={f.company} onChange={(e) => setF({ ...f, company: e.target.value })} maxLength={80} required />
        <div className="ob-two">
          <TextField label="Contact name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={60} />
          <TextField label="Email" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required />
        </div>
        <p className="wp-small secondary">Or skip this and invite clients later from Clients › Companies.</p>
      </div>
      <Foot {...p} next="Send invite" disabled={!f.company.trim() || !f.email.trim()} />
    </form>
  );
}

/** Skip, or "Skipped" once it is (the step can still be done). */
function Skippable({ t, k }: { t: Track | null | undefined; k: string }) {
  return t?.steps.some((s) => s.key === k && s.skipped) ? <span className="wp-small secondary">Skipped</span> : <SkipStep t={t} k={k} />;
}

/** Page 7: WP's own apps, for whoever they're open to. The Mac's own two steps can only be done in the Mac app. */
const VERB: Record<string, string> = { mac: "Get it", macAlerts: "Turn on", macLogin: "Turn on", iphone: "Get it" };
function AppsPage({ team }: { team: boolean }) {
  const track = useTrack(), me = useQuery(api.users.me), brand = useQuery(api.business.brand)?.[0] ?? null;
  const rows = track?.steps.filter((s) => APPS.includes(s.key)) ?? [];
  if (track === undefined) return <Frame inShell={false} bar={null}><p className="wp-small secondary">Loading…</p></Frame>;
  if (!track || !rows.length) return <Frame inShell={false} bar={null}><p className="wp-body">You're all set up. <a {...linkProps("/")}>Back to the portal</a></p></Frame>;
  const mac = rows.some((s) => s.key === "mac"), themed = hex(brand?.accent ?? "");
  const title = !mac ? "Get WP on your iPhone" : rows.length === 4 ? "Get WP on your Mac and iPhone" : "Get WP on your Mac";
  return (
    <Frame inShell={false} bar={null} brand={brand ? { name: brand.name, logoUrl: brand.logoUrl } : null}>
      <div className="ob" style={themed ? { ["--accent" as string]: brand!.accent!, ["--ob-bg" as string]: hex(brand!.background ?? "") ? brand!.background! : undefined } : undefined}>
        <SetupHead t={track} label={title} />
        <h1 className="wp-h2">{title}.</h1>
        <p className="wp-body secondary">All optional. Skip any you don't use; you can get them later in {team ? "your Account page" : "Settings › Downloads"}.</p>
        <form onSubmit={(e) => { e.preventDefault(); navigate("/"); }}>
          <div className="ob-card glass ob-tools">
            {rows.map((s) => {
              const here = openOnMac(s.key, me), only = !here && (s.key === "macAlerts" || s.key === "macLogin");
              return (
                <div key={s.key} className="ob-tool"><span><b>{s.title}</b><span className="wp-small secondary">{only ? "Open WP on your Mac to turn it on" : here ? "WP asks your Mac for you" : s.sub}</span></span>
                  {s.done ? <StatusChip tone="success">Done</StatusChip> : <span className="ob-toolacts"><Skippable t={track} k={s.key} />{!only && <Button size="sm" onClick={here ?? (() => navigate(s.to))}>{VERB[s.key]}</Button>}</span>}</div>
              );
            })}
          </div>
          <Foot busy={false} err={null} onLater={async () => navigate("/")} onBack={team ? null : () => navigate("/setup?step=6")} next={rows.every(isOver) ? "Done" : "Continue"} />
        </form>
      </div>
    </Frame>
  );
}
