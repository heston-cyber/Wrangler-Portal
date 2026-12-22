// Sign in, set a password (invited clients), prove the email with a code, reset a password (C1, Oct 23).
// Look: the approved P1 sign-in (Figma "S5 · Client + Share › Sign in", Oct 29). The flow and its checks are
// unchanged: a code is only asked for when Convex Auth needs one (sign-up, or a first sign-in since verification).
import { useEffect, useRef, useState } from "react";
import { useAuthActions } from "@convex-dev/auth/react";
import { useConvex } from "convex/react";
import { ConvexError } from "convex/values";
import { Curtain } from "./Curtain";
import { api } from "../../convex/_generated/api";
import { Icon } from "../ui/Icon";
import { Button } from "../ui/wp";
import wpLogo from "../assets/d1/wp-logo.svg";

type Flow = "signIn" | "signUp" | "code" | "reset" | "resetCode";

const TITLES: Record<Flow, string> = {
  signIn: "Sign in", signUp: "Set your password", code: "Sign in", reset: "Reset your password", resetCode: "Reset your password",
};

/** The sign-in light (12, Eclipse corona) and the glass card, shared by the sign-in and system pages. */
export function CenterCard({ children, wide }: { children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="signin wp-center">
      <div className="wp-centercard glass" style={wide ? { width: "min(560px, 100%)" } : undefined}>{children}</div>
    </div>
  );
}
export const CardLogo = () => <span className="wp-logo"><span className="rec" aria-hidden /><img src={wpLogo} alt="WranglerPortal" /></span>;

export default function SignIn({ invitedEmail, note: lead, owner, vendor, have, resetEmail }: { invitedEmail?: string | null; note?: React.ReactNode; owner?: boolean; vendor?: boolean; have?: boolean; resetEmail?: string | null }) {
  const { signIn } = useAuthActions();
  const convex = useConvex();
  // Phase 7 (753:1808's case): an invite to an email that already has a login (have=1 in its link) opens on Sign in.
  const [flow, setFlow] = useState<Flow>(resetEmail ? "reset" : invitedEmail && !have ? "signUp" : "signIn");
  const [email, setEmail] = useState(resetEmail ?? invitedEmail ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [code, setCode] = useState("");
  // C-075 (Dec 21): "Reset your password" in the password-changed email (?reset=<email>) opens here; the address then
  // leaves the bar, so a reload or a copied link doesn't carry the email.
  useEffect(() => { if (resetEmail) history.replaceState(null, "", location.pathname); }, [resetEmail]);
  const pw = useRef(""); // kept only to resend a code; never stored

  const [locked, setLocked] = useState<number | null>(null); // Phase 5e step 2: Too many tries (minutes to wait)
  const [expired, setExpired] = useState(false); // Phase 7 (D134, frame 753:1687): the invite ran out
  const explain = (msg: string, f: Flow, known = true) => {
    if (/invite has expired/i.test(msg)) { setExpired(true); return "This invite has expired."; }
    if (/invited/i.test(msg)) return "This email hasn't been invited to WranglerPortal. Ask the person who shared with you to invite it.";
    if (/valid email/i.test(msg)) return "Enter a valid email.";
    if (/1,000 characters/.test(msg)) return "Use a password under 1,000 characters.";
    if (/lot of codes/i.test(msg)) return "That's a lot of codes in one hour. Use the newest one we sent, or try again later."; // MT4: five an hour
    if (/10 characters/.test(msg)) return "Use at least 10 characters for the password.";
    if (/Invalid code|Could not verify code|expired/i.test(msg)) return "That code didn't match, or it's older than 10 minutes. Ask for a new one.";
    if (/Resend|Email isn't set up/i.test(msg)) return "The code email couldn't be sent. Try again in a minute.";
    if (f === "signIn" && !known) return "Something went wrong on our side, not with your password. Wait a minute and try again.";
    if (f === "signIn") return "That email and password don't match. First time here? Choose Create your account.";
    if (f === "signUp") return "Couldn't create the account. If you already made one, sign in instead.";
    if (f === "reset") return "Couldn't start the reset. Check the email and try again.";
    return "Something went wrong. Try again.";
  };

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null); setNote(null); setBusy(true);
    const fd = new FormData(e.currentTarget);
    const mail = String(fd.get("email") ?? email).trim().toLowerCase();
    setEmail(mail);
    try {
      if (flow === "signUp") {
        const can = await convex.query(api.clients.canSignUp, { email: mail });
        if (!can.ok && can.reason === "expired") { setExpired(true); return; }
        if (!can.ok) { setError(can.reason === "invalid" ? "Enter a valid email." : "This email hasn't been invited to WranglerPortal. Ask the person who shared with you to invite it."); return; }
      }
      if (flow === "signIn" || flow === "signUp") {
        fd.set("flow", flow);
        fd.set("email", mail);
        pw.current = String(fd.get("password") ?? "");
        const r = await signIn("password", fd);
        // Email verification turned on (sign-up, or a first sign-in since it was): a code went out.
        if (!r.signingIn) { setCode(""); setFlow("code"); }
      } else if (flow === "code") {
        await signIn("password", { flow: "email-verification", email: mail, code: code.trim() });
      } else if (flow === "reset") {
        await signIn("password", { flow: "reset", email: mail });
        setFlow("resetCode");
      } else if (flow === "resetCode") {
        await signIn("password", { flow: "reset-verification", email: mail, code: String(fd.get("code") ?? "").replace(/\D/g, ""), newPassword: String(fd.get("newPassword") ?? "") });
      }
    } catch (err) {
      // D146: after 5 wrong tries the sign-in rests; say so rather than "doesn't match".
      const known = err instanceof ConvexError; // Dec 22: only the site's own "no" is a wrong password; a fault isn't, and isn't counted as a try
      if ((flow === "signIn" && known) || flow === "code") {
        const l = await convex.mutation(api.security.signInLocked, { email: mail }).catch(() => null); // counts this failed try (5e review)
        if (l?.locked) { setLocked(l.minutes); return; }
      }
      if (flow === "reset" && /lot of codes/i.test((err as Error).message || "")) setFlow("resetCode"); // MT4: the newest one we sent still works; this is where it goes
      setError(explain((err as Error).message || "", flow, known));
    } finally {
      setBusy(false);
    }
  }

  const go = (f: Flow) => { setFlow(f); setError(null); setNote(null); };
  async function resend() {
    setError(null); setNote(null); setBusy(true);
    try {
      await signIn("password", { flow: "signIn", email, password: pw.current });
      setNote("A new code is on its way.");
    } catch (err) { setError(explain((err as Error).message || "", "code")); }
    finally { setBusy(false); }
  }
  if (locked !== null) return (
    <Curtain legal="WranglerPortal">
      <div className="wsx-card glass team-join">
        <span className="wp-eyebrow">Sign in</span>
        <h1 className="headline">Too many tries</h1>
        <p className="caption">That was 5 wrong tries. Wait {locked > 15 ? `${locked} minutes` : "15 minutes"} and try again, or reset your password now.</p>
        <div className="team-acts"><Button onClick={() => { setLocked(null); go("reset"); }}>Reset your password</Button><button type="button" className="linkbtn wp-small secondary" onClick={() => { setLocked(null); go("signIn"); }}>Back to sign in</button></div>
      </div>
    </Curtain>
  );
  // Phase 7 (D134, frame 753:1687). The frame names the business and the day it ran out; the page doesn't, since anyone can
  // type an email here and that would tell them who invited it.
  if (expired) return (
    <Curtain legal="WranglerPortal">
      <div className="wsx-card glass team-join">
        <span className="wp-eyebrow">Invite</span>
        <h1 className="headline">This invite has expired.</h1>
        <p className="caption">Invites last 14 days. Ask whoever invited you to send a new one; it only takes them a click.</p>
        <div className="team-acts"><Button onClick={() => { setExpired(false); go("signIn"); }}>Already set up? Sign in</Button></div>
      </div>
    </Curtain>
  );
  const askEmail = flow === "signIn" || flow === "signUp" || flow === "reset";
  const invited = flow === "signUp" && !!invitedEmail;
  return (
    <CenterCard>
      <form onSubmit={onSubmit} className="wp-form">
        <CardLogo />
        {lead && <p className="wp-cardnote">{lead}</p>}
        <h1 className="wp-h3">{flow === "signUp" && invitedEmail && vendor && !owner ? "Welcome." : TITLES[flow]}</h1>
        {flow === "signUp" && invitedEmail && !owner && !vendor && <p className="wp-body">You've been invited. Set a password for this email to see what's been shared with you.</p>}
        {/* Phase 7 (vendor Welcome, 749:540): step 1 of 5. Like the business Welcome, the page doesn't name the business or the person. */}
        {flow === "signUp" && invitedEmail && vendor && !owner && <>
          <span className="ob-prog" style={{ gridTemplateColumns: "repeat(5, 1fr)" }} aria-label="Step 1 of 5"><i className="on" /><i /><i /><i /><i /></span>
          <span className="wp-small secondary">Step 1 of 5 · Sign in</span>
          <span className="wp-eyebrow">You've been added as a vendor</span>
          <p className="wp-body">Accept bookings, read briefs and send invoices here. Set a password for your email; we'll email a code once to confirm it.</p>
        </>}
        {/* Phase 7 (business Welcome, 750:916): step 1 of 6. The frame names the business; the page doesn't (anyone can open the link). */}
        {flow === "signUp" && invitedEmail && owner && <>
          <span className="ob-prog" aria-label="Step 1 of 6"><i className="on" /><i /><i /><i /><i /><i /></span>
          <span className="wp-small secondary">Step 1 of 6 · Sign in</span>
          <span className="wp-eyebrow">You have been invited</span>
          <p className="wp-body">Set up your business on WranglerPortal: a portal for your clients (review, sign, pay) and a back office for you. Setup takes about 15 minutes; you can finish later.</p>
          <p className="wp-small secondary">You'll create a password. We email a 6-digit code once, to confirm your email. Free while WranglerPortal is in beta. Before paid plans start, you choose a plan or export your data.</p>
        </>}
        {flow === "signIn" && invitedEmail && have && <>
          <span className="wp-eyebrow">You already have a login</span>
          <p className="wp-body">This email already has a WranglerPortal login. Sign in with your password, and the business that invited you is added to it.</p>
        </>}
        {flow === "code" && <p className="wp-body">Enter the 6-digit code we emailed to {email}.</p>}
        {flow === "reset" && <p className="wp-body">We'll email you a 6-digit code. Enter it with a new password.</p>}
        {note && <p className="wp-small" role="status">{note}</p>}

        {askEmail && (
          <div className="wp-field">
            <label className="wp-field-label" htmlFor="email">Email</label>
            <div className="wp-lockwrap">
              <input className="input" id="email" name="email" type="email" autoComplete="email" required defaultValue={email} readOnly={invited} aria-readonly={invited || undefined} />
              {invited && <Icon name="lock" size={14} className="lock" label="Can't be changed" />}
            </div>
          </div>
        )}
        {flow === "signUp" && !(vendor && invitedEmail) && (
          <div className="wp-field">
            <label className="wp-field-label" htmlFor="name">Your name (shown on your notes)</label>
            <input className="input" id="name" name="name" type="text" autoComplete="name" maxLength={60} />
          </div>
        )}
        {(flow === "signIn" || flow === "signUp") && (
          <div className="wp-field">
            <label className="wp-field-label" htmlFor="password">Password</label>
            <input className="input" id="password" name="password" type="password" autoComplete={flow === "signIn" ? "current-password" : "new-password"} minLength={10} required placeholder={flow === "signUp" ? "At least 10 characters" : undefined} />
          </div>
        )}
        {flow === "code" && <CodeBoxes value={code} onChange={setCode} />}
        {flow === "resetCode" && (
          <>
            <div className="wp-field">
              <label className="wp-field-label" htmlFor="code">6-digit code</label>
              <input className="input" id="code" name="code" inputMode="numeric" pattern="[0-9 ]{6,7}" autoComplete="one-time-code" maxLength={7} required autoFocus onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
            </div>
            <div className="wp-field">
              <label className="wp-field-label" htmlFor="newPassword">New password</label>
              <input className="input" id="newPassword" name="newPassword" type="password" autoComplete="new-password" minLength={10} required placeholder="At least 10 characters" />
            </div>
          </>
        )}

        {error && <p className="error" role="alert" style={{ margin: 0 }}>{error}</p>}
        <Button variant="primary" type="submit" loading={busy} disabled={flow === "code" && code.length !== 6} style={{ width: "100%" }}>
          {flow === "signIn" ? "Sign in" : flow === "signUp" ? "Send me a code" : flow === "code" ? "Continue" : flow === "reset" ? "Send me a code" : "Reset"}
        </Button>

        {flow === "signIn" && <>
          <button className="wp-link" type="button" onClick={() => go("reset")}>Forgot my password</button>
          <button className="wp-link quiet" type="button" onClick={() => go("signUp")}>First time here? Set your password</button>
        </>}
        {flow === "signUp" && <button className="wp-link" type="button" onClick={() => go("signIn")}>I already have one</button>}
        {flow === "code" && <button className="wp-link" type="button" disabled={busy || !pw.current} onClick={() => void resend()}>Resend code</button>}
        {flow === "resetCode" && <button className="wp-link" type="button" onClick={() => go("reset")}>Start over</button>}
        {flow === "reset" && <button className="wp-link" type="button" onClick={() => go("signIn")}>Back to sign in</button>}
      </form>
    </CenterCard>
  );
}

/** Six boxes over one real field, so paste, autofill and screen readers work as with any code input. */
export function CodeBoxes({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [focus, setFocus] = useState(true);
  return (
    <div className="wp-code">
      <input aria-label="6-digit code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus required value={value}
        onFocus={() => setFocus(true)} onBlur={() => setFocus(false)} onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))} />
      {Array.from({ length: 6 }, (_, i) => (
        <span key={i} className={`box${focus && i === Math.min(value.length, 5) ? " on" : ""}`} aria-hidden>{value[i] ?? ""}</span>
      ))}
    </div>
  );
}

/** A system page (P1 / Client / System): the sign-in light, a glass card, an icon, a line or two, buttons. */
export function SystemPage({ icon, eyebrow, title, body, children }: { icon?: "alert" | "lock"; eyebrow?: string; title: string; body?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <CenterCard>
      <div className="stack">
        <CardLogo />
        {icon && <Icon name={icon} size={24} />}
        {eyebrow && <span className="wp-eyebrow">{eyebrow}</span>}
        <h1 className="wp-h3">{title}</h1>
        {body && <p className="wp-body">{body}</p>}
        {children}
      </div>
    </CenterCard>
  );
}
