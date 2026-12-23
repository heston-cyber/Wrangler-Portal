// MT4 (Heston, Dec 22: "looks good"): the two pages anyone can open. Request an invite (Figma 756:1152, sent 756:1432) and
// Create your account (854:12120). Create account shows its form only while the platform admin has it open to everyone;
// the server decides (convex/signup.ts), this only follows. Neither page says whether an email already has a login (MT4-D4).
import { useEffect, useRef, useState } from "react";
import { useAction, useConvexAuth, useQuery } from "convex/react";
import { useAuthActions } from "@convex-dev/auth/react";
import { api } from "../../convex/_generated/api";
import { errText } from "../lib/errText";
import { navigate, useLocation } from "../lib/router";
import { Icon } from "../ui/Icon";
import { Button, Checkbox, TextArea, TextField } from "../ui/wp";
import { BotCheck } from "./BotCheck";
import { CardLogo, CenterCard, CodeBoxes, SystemPage } from "./SignIn";

const DOES = ["Freelance filmmaker", "YouTuber", "Editor", "Small agency", "Photographer"];
const Loading = () => <div className="signin"><span className="label">Loading…</span></div>;

export default function SignUpPage() {
  const { path, search } = useLocation();
  const { isLoading, isAuthenticated } = useConvexAuth();
  const page = useQuery(api.signup.page, {});
  const create = /^\/create-account/.test(path);
  // Already signed in (or just now, by making the account): the portal itself, where a new business's setup opens.
  useEffect(() => { if (create && isAuthenticated) navigate("/"); }, [create, isAuthenticated]);
  if (page === undefined || isLoading || (create && isAuthenticated)) return <Loading />;
  if (create) return page.open && page.siteKey ? <CreateAccount siteKey={page.siteKey} terms={page.terms} home={page.home} /> : <InviteOnly />;
  if (!page.siteKey) return <SystemPage eyebrow="WranglerPortal beta" title="This form isn't open yet." body="Try again soon." />;
  return <RequestInvite siteKey={page.siteKey} from={page.from} home={page.home} demo={new URLSearchParams(search).get("from") === "demo"} />;
}

const InviteOnly = () => (
  <SystemPage eyebrow="WranglerPortal beta" title="WranglerPortal is invite only right now." body="Tell us a little about your work and we'll email you when your invite is ready. Been invited already? Use the link in that email.">
    <div className="team-acts"><Button variant="primary" onClick={() => navigate("/request-invite")}>Request an invite</Button><Button onClick={() => navigate("/")}>Log in</Button></div>
  </SystemPage>
);
const Privacy = ({ home }: { home: string }) => <a href={`${home}/privacy/`} target="_blank" rel="noreferrer">Privacy policy</a>;

function RequestInvite({ siteKey, from, home, demo }: { siteKey: string; from: string; home: string; demo: boolean }) {
  const send = useAction(api.signup.request);
  const [f, setF] = useState({ name: "", email: "", business: "", website: "", about: "" });
  const [does, setDoes] = useState<string | null>(null), [other, setOther] = useState("");
  const [bot, setBot] = useState<string | null>(null), [again, setAgain] = useState(0);
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null), [sent, setSent] = useState(false);
  const put = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  if (sent) return (
    <SystemPage eyebrow="WranglerPortal beta" title="Thanks, we've got it." body={`You'll get an email from Heston when your invite is ready. It comes from ${from}, so check your spam folder if it's quiet.`}>
      <p className="su-sent" role="status"><Icon name="check-circle" size={20} /><span><b>Request sent</b><span className="wp-small secondary">We'll reply to the email you gave.</span></span></p>
      <Button style={{ alignSelf: "flex-start" }} onClick={() => window.location.assign(home)}>Back to the site</Button>
    </SystemPage>
  );
  const go = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bot) { setErr("Wait a moment for the check that you're a person, then send it."); return; }
    const what = does === "Other" ? other.trim() : does;
    setBusy(true); setErr(null);
    try {
      await send({ name: f.name, email: f.email, business: f.business, ...(what ? { does: what } : {}), ...(f.website.trim() ? { website: f.website } : {}), ...(f.about.trim() ? { about: f.about } : {}), ...(demo ? { from: "demo" as const } : {}), bot });
      setSent(true);
    } catch (x) { setErr(errText(x, "That didn't send. Try again in a minute.")); setAgain((n) => n + 1); }
    finally { setBusy(false); }
  };
  return (
    <CenterCard wide>
      <form className="wp-form" onSubmit={(e) => void go(e)}>
        <CardLogo />
        <span className="wp-eyebrow">WranglerPortal beta</span>
        <h1 className="wp-h3">Request an invite.</h1>
        <p className="wp-body">Tell us a little about your work. Heston reads every request and sends invites in small batches.</p>
        <TextField label="Your name" autoComplete="name" value={f.name} onChange={put("name")} maxLength={80} required />
        <TextField label="Email" type="email" autoComplete="email" value={f.email} onChange={put("email")} maxLength={200} required />
        <TextField label="Business name" autoComplete="organization" value={f.business} onChange={put("business")} maxLength={80} required />
        <div className="wp-field" role="group" aria-label="What do you do?">
          <span className="wp-field-label">What do you do?</span>
          <div className="su-does">{[...DOES, "Other"].map((d) => (
            <button key={d} type="button" className="wp-layerchip su-chip" aria-pressed={does === d} onClick={() => setDoes(does === d ? null : d)}>{d === "Other" ? "+ Other" : d}</button>
          ))}</div>
          {does === "Other" && <input className="input" aria-label="What you do" value={other} onChange={(e) => setOther(e.target.value)} maxLength={60} placeholder="In a few words" autoFocus />}
        </div>
        <TextField label="Website or portfolio (optional)" inputMode="url" autoComplete="url" value={f.website} onChange={put("website")} maxLength={200} />
        <TextArea label="Anything else? (optional)" rows={3} value={f.about} onChange={put("about")} maxLength={1000} placeholder="How many clients you work with, what you use now..." />
        <BotCheck siteKey={siteKey} action="request" onToken={setBot} again={again} />
        {err && <p className="error" role="alert" style={{ margin: 0 }}>{err}</p>}
        <Button variant="primary" type="submit" loading={busy} style={{ width: "100%" }}>Send request</Button>
        <p className="wp-small secondary">We only use this to get back to you. <Privacy home={home} /></p>
      </form>
    </CenterCard>
  );
}

function CreateAccount({ siteKey, terms, home }: { siteKey: string; terms: { version: string; url: string } | null; home: string }) {
  const start = useAction(api.signup.start);
  const { signIn } = useAuthActions();
  const [name, setName] = useState(""), [email, setEmail] = useState(""), [agree, setAgree] = useState(false);
  const pw = useRef(""); // kept only until the code is typed; never stored
  const [step, setStep] = useState<"form" | "code">("form"), [code, setCode] = useState("");
  const [bot, setBot] = useState<string | null>(null), [again, setAgain] = useState(0);
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null), [note, setNote] = useState<string | null>(null);
  const mail = email.trim().toLowerCase();
  const ask = async (): Promise<boolean> => {
    if (!bot) { setErr("Wait a moment for the check that you're a person, then try again."); return false; }
    setBusy(true); setErr(null); setNote(null);
    try { await start({ name, email: mail, bot }); return true; }
    catch (x) { setErr(errText(x, "That didn't work. Try again in a minute.")); return false; }
    finally { setBusy(false); setAgain((n) => n + 1); }
  };
  const confirm = async () => {
    setBusy(true); setErr(null); setNote(null);
    try { await signIn("new-account", { email: mail, code: code.trim(), password: pw.current, name, ...(terms && agree ? { terms: terms.version } : {}) }); pw.current = ""; } // signed in: this page moves on to the portal
    catch (x) { setErr(errText(x, "That code didn't match, or it's older than 10 minutes. Ask for a new one.")); setBusy(false); }
  };
  // One check on the page for both steps: asking for another code needs a fresh answer.
  const check = <BotCheck siteKey={siteKey} action="create" onToken={setBot} again={again} />;
  if (step === "code") return (
    <CenterCard>
      <form className="wp-form" onSubmit={(e) => { e.preventDefault(); void confirm(); }}>
        <CardLogo />
        <h1 className="wp-h3">Check your email.</h1>
        <p className="wp-body">We sent an email to {mail}. Type the 6-digit code from it here. If you already have a WranglerPortal login, the email says how to sign in instead.</p>
        {note && <p className="wp-small" role="status">{note}</p>}
        <CodeBoxes value={code} onChange={setCode} />
        {err && <p className="error" role="alert" style={{ margin: 0 }}>{err}</p>}
        <Button variant="primary" type="submit" loading={busy} disabled={code.length !== 6} style={{ width: "100%" }}>Continue</Button>
        {check}
        <button className="wp-link" type="button" disabled={busy || !bot} onClick={() => void ask().then((ok) => { if (ok) { setCode(""); setNote("A new code is on its way."); } })}>Send a new code</button>
        <button className="wp-link quiet" type="button" onClick={() => { setStep("form"); setCode(""); setErr(null); setNote(null); }}>Use another email</button>
      </form>
    </CenterCard>
  );
  return (
    <CenterCard>
      <form className="wp-form" onSubmit={(e) => { e.preventDefault(); pw.current = String(new FormData(e.currentTarget).get("password") ?? ""); void ask().then((ok) => { if (ok) { setCode(""); setStep("code"); } }); }}>
        <CardLogo />
        <h1 className="wp-h3">Create your account.</h1>
        <p className="wp-body">Start your business on WranglerPortal. We email a 6-digit code once, to confirm your email.</p>
        <TextField label="Your name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required />
        <TextField label="Email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} required />
        <TextField label="Password" name="password" type="password" autoComplete="new-password" minLength={10} maxLength={1000} placeholder="At least 10 characters" required />
        {terms && <Checkbox checked={agree} onChange={setAgree} label={<>I agree to the <a href={terms.url} target="_blank" rel="noreferrer">terms</a> and the <Privacy home={home} />.</>} />}
        {check}
        {err && <p className="error" role="alert" style={{ margin: 0 }}>{err}</p>}
        <Button variant="primary" type="submit" loading={busy} disabled={!!terms && !agree} style={{ width: "100%" }}>Create account</Button>
        <p className="wp-small secondary">After you confirm your email, you set up your business: its name, its look and your first client.</p>
        <button className="wp-link" type="button" onClick={() => navigate("/")}>Already have an account? Log in</button>
      </form>
    </CenterCard>
  );
}
