import { assertNoDemoConflict, isDemoDeployment } from "./demo";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
// Outgoing email through Resend (client side, Oct 23). From review@wranglerportal.com (verified domain).
// RESEND_API_KEY is in the Convex dashboard. Returns the Resend id or throws.
// MT4: every email names the `business` it's from (null: the portal's own), and asks mailGate.ts before it leaves. Not sent
// because the business is paused: "paused". Past a new business's daily limit: "limit". `must` throws instead, for the
// signing emails, whose audit trail says what was really sent. `didntGo` tells the two from a real id.
export const FROM = () => process.env.EMAIL_FROM || "Wrangler Review <review@wranglerportal.com>";
/** D151 (Heston, Nov 4): Wrangler Portal is its own business. Its own mail (Site watch, failed emails and jobs,
 *  servicing, the portal's support contact) goes to its support address, never to a business that uses the portal.
 *  A business's own mail uses that business's settings (its reply-to and owner), Wrangler Productions included. */
export const SUPPORT = () => (process.env.SUPPORT_EMAIL ?? "").trim() || "support@wranglerproductions.com";
/** Replies to an email that names no reply-to: the portal's support address (every business email names its own). */
export const REPLY_TO = SUPPORT;
/** The portal's own sender name, for its system mail (same verified address). */
export const PORTAL_FROM = () => FROM().replace(/^[^<]*</, "Wrangler Portal <");
import { SITE } from "./site";
import { linksIn } from "./linkIn";
import { PAUSED } from "./paused";
import { ALWAYS_SENT, OVER_ALWAYS, OVER_EMAILS } from "./newLimits";
export { SITE };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
// A plain HTML twin of the text (mail filters trust multipart text+HTML more than text alone): paragraphs kept,
// links clickable, nothing fancy.
export function htmlFromText(text: string): string {
  const paras = text.split(/\n{2,}/).map((p) => esc(p).replace(/\n/g, "<br>").replace(/(https?:\/\/[^\s<&]+(?:&amp;[^\s<&]+)*)/g, '<a href="$1" style="color:#c8102e">$1</a>'));
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#ffffff;color:#1a1a1a;font:15px/1.55 -apple-system,Helvetica,Arial,sans-serif"><div style="max-width:560px;margin:0 auto">${paras.map((p) => `<p style="margin:0 0 14px">${p}</p>`).join("")}</div></body></html>`;
}

/** The email wasn't sent, and nothing went wrong: its business is paused, or past its daily limit. */
export const didntGo = (id: string): id is "paused" | "limit" => id === "paused" || id === "limit";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Runner = { runMutation: (ref: any, args: any) => Promise<any>; runQuery?: (ref: any, args: any) => Promise<any>; asBusiness?: string };
/** On the preview (EMAIL_ONLY_TO set), whether this person is one it may not reach. */
export function previewHolds(email: string) {
  const only = (process.env.EMAIL_ONLY_TO ?? "").split(/[,;\s]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
  return only.length > 0 && !only.includes(email.trim().toLowerCase());
}
export async function sendEmail(msg: { to: string; subject: string; text: string; html?: string; replyTo?: string | null; tag?: string; unsubscribe?: string; from?: string; attachments?: Array<{ filename: string; content: string }>; business: Id<"businesses"> | null; must?: boolean }, ctx?: Runner): Promise<string> {
  // D212/D218 (Dec 4): the demo deployment never sends email. The send "finishes", and the demo bar says what it would
  // have done ("In your own portal, this would email … to Maya Brooks"); the code in a code email shows there too.
  assertNoDemoConflict(); // review H1: DEMO_MODE beside live keys sends nothing and says so
  if (isDemoDeployment()) {
    if (ctx) await ctx.runMutation(internal.demo.notice, { to: msg.to, subject: msg.subject, tag: msg.tag ?? "email", ...(/\b\d{6}\b/.test(msg.subject) || /code/i.test(msg.tag ?? "") ? { code: (msg.text.match(/\b\d{6}\b/) ?? [])[0] } : {}) }).catch(() => {});
    return "demo";
  }
  const biz = msg.business ?? ctx?.asBusiness ?? null;
  if (biz && ctx) {
    const gate: "ok" | "paused" | "limit" = await ctx.runMutation(internal.mailGate.ask, { business: biz, kind: msg.tag ?? "email" });
    if (gate !== "ok") {
      if (msg.must) throw new Error(gate === "paused" ? PAUSED : ALWAYS_SENT.has(msg.tag ?? "") ? OVER_ALWAYS : OVER_EMAILS);
      return gate;
    }
  }
  // The preview (Phase 1, Oct 29): on a deployment with EMAIL_ONLY_TO set (the dev copy of live data), email goes only
  // to those addresses. Anyone else's email is held: nothing is sent, and the caller sees an ordinary success.
  if (previewHolds(msg.to)) { console.log(`email held (preview): ${msg.tag ?? "email"}`); return "held"; }
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error("Email isn't set up (no Resend key).");
  // MT3: to someone in several businesses, a link into the portal says which one it's about (lib/linkIn.ts).
  const several = !!biz && !!ctx?.runQuery && (await ctx.runQuery(internal.appDevices.inSeveral, { email: msg.to }).catch(() => false));
  const html = msg.html ?? htmlFromText(msg.text);
  const body: Record<string, unknown> = { from: msg.from ?? FROM(), to: [msg.to], subject: msg.subject, text: several ? linksIn(msg.text, SITE(), biz!) : msg.text, html: several ? linksIn(html, SITE(), biz!, true) : html };
  if (msg.attachments?.length) body.attachments = msg.attachments;
  if (msg.unsubscribe) body.headers = { "List-Unsubscribe": `<${msg.unsubscribe}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
  if (msg.replyTo !== null) body.reply_to = msg.replyTo ?? REPLY_TO();
  if (msg.tag) body.tags = [{ name: "kind", value: msg.tag }];
  const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({})) as { id?: string; message?: string };
  if (!r.ok) throw new Error(`Resend ${r.status}: ${(j.message || "").slice(0, 160)}`);
  return j.id ?? "";
}

export const sixDigits = () => { const b = new Uint32Array(1); crypto.getRandomValues(b); return String(100000 + (b[0] % 900000)); };
