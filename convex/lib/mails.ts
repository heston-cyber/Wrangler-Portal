// Phase 1 step 5 (Oct 29): each approved email (page "S5 · Emails", numbers as drawn) as a pure function of its data.
// The wording is today's, with "Wrangler Review" now "WranglerPortal" and the business's own name where it was
// Wrangler's. Senders: review@ for Review and sign-in, contracts@ for Sign, updates@ for notes (Heston, Oct 29).
import { type Block, type MailBrand, clientFooter, fromLine, renderMail } from "./mail";
import { PRODUCT_SITE, SITE, SITE_HOST } from "./site";
import { dateRange } from "./bookings";
import { PLATFORM_NAMES, type Platform } from "./posts";
import { platformsText } from "./social";

/** `link` is the mail's own button (its first one): where it sends the reader. The owner's bell opens there too
 *  (Dec 14: it used to take the first portal address anywhere in the words, which a client's or lead's own message
 *  could supply). */
export type Mail = { from: string; subject: string; html: string; text: string; link?: string };
const first = (name: string | null | undefined) => (name ?? "").trim().split(/\s+/)[0] || "";
const hi = (name: string | null | undefined): Block => ({ t: "p", text: first(name) ? `Hi ${first(name)},` : "Hi," });
const hello = (name: string | null | undefined): Block => ({ t: "p", text: first(name) ? `Hi ${first(name)},` : "Hello," }); // D149 (Q98)
/** "Heston at Wrangler Productions" (or just the business when no owner name is set). */
/** "Juniper & Ash’s", "Wrangler Productions’" (email 37). */
const poss = (name: string) => (/s$/i.test(name.trim()) ? `${name.trim()}’` : `${name.trim()}’s`);
const byline = (b: MailBrand, full = false) => (b.ownerName ? `${full ? b.ownerName : first(b.ownerName)} at ${b.name}` : b.name);
const SIGN_HOST = "sign.wranglerportal.com";
const mk = (b: MailBrand, address: "review" | "contracts" | "updates", subject: string, blocks: Block[], footer: Block[], preheader?: string): Mail =>
  ({ from: fromLine(b, address), subject, ...renderMail(b, blocks, { footer, preheader }), ...((): { link?: string } => { const btn = blocks.find((x) => x.t === "button"); return btn && btn.t === "button" ? { link: btn.href } : {}; })() });

// ---------- 01 · 02: sign-in code and password reset ----------
export function signInCodeMail(b: MailBrand, d: { code: string; minutes: number }): Mail {
  return mk(b, "review", `${d.code} is your WranglerPortal code`, [
    { t: "p", text: "Your code is" }, { t: "code", code: d.code },
    { t: "p", text: `It works for ${d.minutes} minutes.` },
    { t: "p", text: "Enter it on the page where you were signing in." },
    { t: "small", text: "If you didn't ask for it, ignore this email." },
  ], [{ t: "small", text: `WranglerPortal · ${SITE_HOST()}` }], `It works for ${d.minutes} minutes.`);
}
export function resetMail(b: MailBrand, d: { code: string; minutes: number }): Mail {
  return mk(b, "review", "Reset your WranglerPortal password", [
    { t: "p", text: "Someone asked to reset the password for this email on WranglerPortal. Your reset code is" }, { t: "code", code: d.code },
    { t: "p", text: `It works for ${d.minutes} minutes.` },
    { t: "small", text: "If that wasn't you, ignore this email and nothing changes." },
  ], [{ t: "small", text: `WranglerPortal · ${SITE_HOST()}` }]);
}

// ---------- 03: share invite (and the portal invite, which uses its layout) ----------
export function shareInviteMail(b: MailBrand, d: { kind: string; label: string; sub: string | null; access: string; hasAccount: boolean; name: string | null; link: string }): Mail {
  const what = d.kind === "client" ? `everything for ${d.label}` : d.kind === "project" ? `the project ${d.label}` : `the video "${d.label}"${d.sub ? ` (${d.sub})` : ""}`;
  return mk(b, "review", `${b.ownerName ? first(b.ownerName) : b.name} shared ${d.label} with you on WranglerPortal`, [
    hi(d.name),
    { t: "p", text: `${byline(b)} shared ${what} with you on WranglerPortal${d.access === "comment" ? ", and you can leave notes on it" : ""}.` },
    { t: "p", text: "Open it here:", tone: "muted" },
    { t: "button", label: `Open ${d.label}`, href: d.link }, { t: "link", href: d.link },
    { t: "p", text: d.hasAccount ? `Sign in with your WranglerPortal account to see it. If it asks, press Join to add ${b.name}.` : "It's for this email address only. The first time, you'll create your account (a password, then a six-digit code we send you); after that, just sign in." },
    { t: "p", text: "Reply to this email if anything doesn't work.", tone: "muted" },
  ], clientFooter(b));
}
/** 03b Portal invite (drawn Oct 29): "Invite to the portal" / "Resend invite" from the client page. */
export function portalInviteMail(b: MailBrand, d: { name: string | null; email: string; hasAccount: boolean }): Mail {
  const link = `${SITE()}/?invited=${encodeURIComponent(d.email).replace(/%40/g, "@")}&side=client${d.hasAccount ? "&have=1" : ""}`; // a client-and-vendor login lands on the client side; have=1: opens on Sign in (Phase 7)
  const who = byline(b);
  return mk(b, "review", `${who} invited you to WranglerPortal`, [
    hi(d.name),
    { t: "p", text: `${who} invited you to WranglerPortal. It's where you'll find the cuts, documents and notes ${b.name} shares with you.` },
    { t: "p", text: "Open it here:", tone: "muted" },
    { t: "button", label: d.hasAccount ? "Sign in to WranglerPortal" : "Open WranglerPortal", href: link }, { t: "link", href: link, full: true },
    { t: "p", text: d.hasAccount ? `Sign in with your WranglerPortal account (${d.email}). Your email is filled in for you. If it asks, press Accept to add ${b.name}.` : "The first time, you'll create your account: a password, then a six-digit code we send you. After that, just sign in.", tone: "muted" },
    { t: "p", text: "Reply to this email if anything doesn't work.", tone: "muted" },
  ], b.noPoweredBy ? [{ t: "small", text: "— WranglerPortal" }] : [{ t: "small", text: "Powered by WranglerPortal" }]);
}

// ---------- 04 · 05: new version, reply to a note ----------
export function newVersionMail(b: MailBrand, d: { title: string; number: number; description: string | null; project: string; name: string | null; link: string; unsub: string; thumbUrl: string | null }): Mail {
  return mk(b, "review", `${d.title} v${d.number} is ready to review`, [
    ...(d.thumbUrl ? [{ t: "image", src: d.thumbUrl, alt: `${d.title} v${d.number}`, href: d.link } as Block] : []),
    hi(d.name),
    { t: "p", text: `A new cut of "${d.title}" is ready to review on WranglerPortal: version ${d.number}${d.project ? ` (${d.project})` : ""}.` },
    ...(d.description ? [{ t: "p", text: `What changed: ${d.description}`, tone: "muted" } as Block] : []),
    { t: "p", text: "Watch it here:", tone: "muted" },
    { t: "button", label: `Watch v${d.number}`, href: d.link }, { t: "link", href: d.link },
    { t: "p", text: "Reply to this email if anything doesn't work.", tone: "muted" },
  ], clientFooter(b, { what: "new versions", href: d.unsub }), d.description ? `What changed: ${d.description}` : undefined);
}
export function replyMail(b: MailBrand, d: { name: string | null; replyAuthor: string; replyText: string; noteText: string; when: string; title: string; number: number; project: string; link: string; unsub: string }): Mail {
  return mk(b, "review", `${d.replyAuthor} replied on ${d.title}`, [
    hi(d.name),
    { t: "p", text: `${d.replyAuthor} replied to your note on "${d.title}" v${d.number}${d.project ? ` (${d.project})` : ""}, at ${d.when}:` },
    { t: "quote", rows: [{ who: "You", text: d.noteText || "(drawing)" }, { who: d.replyAuthor, text: d.replyText }] },
    { t: "p", text: "See it here:", tone: "muted" },
    { t: "button", label: "See the reply", href: d.link }, { t: "link", href: d.link },
  ], clientFooter(b, { what: "replies", href: d.unsub }), d.replyText.slice(0, 120));
}

// ---------- 06: the owner's alert about new client notes ----------
export function ownerAlertMail(b: MailBrand, d: { title: string; project: string; rows: Array<{ version: number; author: string; text: string; drawing: boolean; voice: boolean; when: string; link: string }> }): Mail {
  const who = [...new Set(d.rows.map((r) => r.author))];
  const n = d.rows.length, notes = `${n} new ${n === 1 ? "note" : "notes"}`;
  return mk(b, "review", `${notes} on ${d.title} from ${who[0]}${who.length > 1 ? ` and ${who.length - 1} more` : ""}`, [
    { t: "p", text: `${notes} from ${who.join(", ")} on "${d.title}"${d.project ? ` (${d.project})` : ""}.` },
    ...d.rows.map((r): Block => ({ t: "card", meta: `v${r.version} · ${r.when} · ${r.author}${r.drawing ? " · drawing" : ""}${r.voice ? " · voice" : ""}`, text: r.text || "(no words)", href: r.link })),
  ], [{ t: "small", text: "— WranglerPortal" }]);
}

// ---------- 07 · 07b · 08 · 09: signing ----------
export function pleaseSignMail(b: MailBrand, d: { name: string; title: string; label: string; link: string; until: string | null; reminder: boolean; copied?: string[] }): Mail {
  return mk(b, "contracts", `${d.reminder ? "Reminder: " : ""}Please sign: ${d.title} (${d.label})`, [
    hi(d.name),
    { t: "p", text: `${d.reminder ? "A reminder: " : ""}${byline(b, true)} sent you "${d.title}" (${d.label}) to review and sign.` },
    { t: "p", text: "Review and sign here:", tone: "muted" },
    { t: "button", label: "Review and sign", href: d.link }, { t: "link", href: d.link },
    { t: "p", text: "You'll confirm this email address with a 6-digit code, read the document, add your initials where asked, and sign. It takes a few minutes on a phone or a computer.", tone: "muted" },
    ...(d.until ? [{ t: "p", text: `The link works until ${d.until}.`, tone: "muted" } as Block] : []),
    ...(d.copied?.length ? [{ t: "p", text: `Copied: ${d.copied.join(", ")}.`, tone: "muted" } as Block] : []), // D160: nobody is copied without the signers knowing
    { t: "p", text: "Questions, or would you rather sign on paper? Reply to this email.", tone: "muted" },
  ], [{ t: "small", text: `${b.footerName} · ${SIGN_HOST}` }]);
}
/** D160 (Nov 6, built without frames): someone copied on a contract, when it's sent. A view-only link; nothing to sign. */
export function copiedMail(b: MailBrand, d: { name: string | null; title: string; label: string; signers: string[]; link: string }): Mail {
  return mk(b, "contracts", `Copy: ${d.title} (${d.label}) was sent for signature`, [
    hi(d.name),
    { t: "p", text: `${byline(b, true)} sent "${d.title}" (${d.label}) for signature, and copied you.` },
    { t: "p", text: "Sent to:" }, { t: "list", items: d.signers },
    { t: "p", text: "You're copied, so there's nothing for you to sign. You can read it here:", tone: "muted" },
    { t: "button", label: "View the document", href: d.link }, { t: "link", href: d.link },
    { t: "p", text: "When everyone has signed, you'll get the signed copy too. Questions? Reply to this email.", tone: "muted" },
  ], [{ t: "small", text: `${b.footerName} · ${SIGN_HOST}` }]);
}
/** D160: someone copied on a contract that was then cancelled. */
export function copiedCancelledMail(b: MailBrand, d: { name: string | null; title: string; label: string; reason: string | null }): Mail {
  return mk(b, "contracts", `Cancelled: ${d.title} (${d.label})`, [
    hi(d.name),
    { t: "p", text: `${byline(b, true)} cancelled "${d.title}" (${d.label}), which you were copied on. Its links no longer work.` },
    ...(d.reason ? [{ t: "box", text: `Reason: ${d.reason}` } as Block] : []),
    { t: "p", text: "Questions? Reply to this email.", tone: "muted" },
  ], [{ t: "small", text: b.name }]);
}
export function cancelledMail(b: MailBrand, d: { name: string; title: string; label: string; reason: string | null }): Mail {
  return mk(b, "contracts", `Cancelled: ${d.title} (${d.label})`, [
    hi(d.name),
    { t: "p", text: `${byline(b, true)} cancelled "${d.title}" (${d.label}). The signing link you were sent no longer works, and there's nothing for you to do.` },
    ...(d.reason ? [{ t: "box", text: `Reason: ${d.reason}` } as Block] : []),
    { t: "p", text: "Questions? Reply to this email.", tone: "muted" },
  ], [{ t: "small", text: b.name }]);
}
export function signerCodeMail(b: MailBrand, d: { code: string; title: string; label: string }): Mail {
  return mk(b, "contracts", `${d.code} is your code to sign ${d.label}`, [
    { t: "p", text: "Your code is" }, { t: "code", code: d.code },
    { t: "p", text: `Enter it on the signing page to open "${d.title}" from ${b.name}. It works for 10 minutes.` },
    { t: "small", text: "If you didn't ask for it, ignore this email: nothing happens without the code." },
  ], [{ t: "small", text: `${b.name} · ${SIGN_HOST}` }]);
}

// ---------- 10 · 11 · 12: the owner hears about signing ----------
export function ownerSignedMail(b: MailBrand, d: { signer: string; title: string; label: string; left: string[]; link: string; yours?: string[] }): Mail {
  return mk(b, "contracts", `${d.signer} signed ${d.label}`, [
    { t: "p", text: `${d.signer} signed "${d.title}" (${d.label}).` },
    ...(d.left.length ? [{ t: "p", text: `Still to sign: ${d.left.join(", ")}.`, tone: "muted" } as Block] : []),
    ...(d.yours?.length ? [{ t: "p", text: `You're sending these links yourself: ${d.yours.join(" and ")} can sign now. Copy the link from the document's page and send it.` } as Block] : []),
    { t: "button", label: "Open it", href: d.link }, { t: "link", href: d.link },
  ], []);
}
/** The fallback when the signed copy couldn't be made (the copy email is the usual one). */
export function ownerAllSignedMail(b: MailBrand, d: { title: string; label: string; link: string }): Mail {
  return mk(b, "contracts", `Signed by everyone: ${d.title} (${d.label})`, [
    { t: "p", text: `Everyone has signed "${d.title}" (${d.label}).` },
    { t: "button", label: "Open it", href: d.link }, { t: "link", href: d.link },
  ], []);
}
export function ownerLockedMail(b: MailBrand, d: { signer: string; title: string; label: string; link: string }): Mail {
  return mk(b, "contracts", `Signing link locked: ${d.label}`, [
    { t: "p", text: `${d.signer}'s signing link for "${d.title}" (${d.label}) had too many wrong codes, so it's locked for good.` },
    { t: "p", text: `If that was ${first(d.signer) || d.signer} having trouble, cancel the document and send it again for a fresh link. If not, someone else may have the link.`, tone: "muted" },
    { t: "button", label: "Open it", href: d.link }, { t: "link", href: d.link },
  ], []);
}

// ---------- 13 · 13b: the signed copy ----------
export function signedCopyMail(b: MailBrand, d: {
  owner: boolean; name: string; title: string; label: string; fileName: string; fileMeta: string; signedBy: string[]; sha256: string; verifyUrl: string; link: string;
  invoice: { kind: "created"; amount: string; testMode: boolean; url: string } | { kind: "failed"; error: string } | null;
}): Mail {
  const verify = d.verifyUrl.replace(/^https?:\/\//, "");
  const common: Block[] = [
    { t: "file", name: d.fileName, meta: d.fileMeta },
    { t: "p", text: "Signed by:" }, { t: "list", items: d.signedBy },
    { t: "p", text: "The attached PDF ends with a certificate listing every step. Its SHA-256 fingerprint is:", tone: "muted" },
    { t: "mono", text: d.sha256 },
    { t: "p", text: `To check a copy later, open ${verify} and choose the file.`, tone: "muted" },
  ];
  if (d.owner) {
    return mk(b, "contracts", `Signed: ${d.title} (${d.label})`, [
      { t: "p", text: `Everyone has signed "${d.title}" (${d.label}). The signed copy is attached, and a copy went to every signer.` },
      ...common,
      { t: "button", label: "Open it", href: d.link }, { t: "link", href: d.link },
      ...(d.invoice?.kind === "created" ? [{ t: "box", text: `Draft invoice for ${d.invoice.amount}${d.invoice.testMode ? " (Stripe test mode)" : ""}, ready for you to review and send: ${d.invoice.url}` } as Block]
        : d.invoice?.kind === "failed" ? [{ t: "box", text: `The Stripe draft invoice couldn't be made: ${d.invoice.error}. Retry it from the document page.` } as Block] : []),
    ], []);
  }
  return mk(b, "contracts", `Signed: ${d.title} (${d.label})`, [
    hi(d.name),
    { t: "p", text: `Everyone has signed "${d.title}" (${d.label}). Your signed copy is attached.` },
    ...common,
    { t: "p", text: "Please keep this email for your records. Questions? Reply to this email.", tone: "muted" },
  ], [{ t: "small", text: `${b.footerName} · ${SIGN_HOST}` }]);
}

// ---------- Inbox alert: a note from the business ----------
export function noteMail(b: MailBrand, d: { title: string; text: string; link: string | null; linkLabel: string | null; unsub?: string }): Mail {
  const href = d.link ? (/^https:\/\//.test(d.link) ? d.link : `${SITE()}${d.link}`) : `${SITE()}/inbox`;
  return mk(b, "updates", d.title, [
    { t: "eyebrow", text: `A note from ${b.name}` },
    { t: "title", text: d.title },
    ...(d.text ? [{ t: "p", text: d.text } as Block] : []),
    { t: "button", label: d.link && d.linkLabel ? d.linkLabel : "Open in the portal", href },
  ], [
    { t: "small", text: `${b.footerName} · Replies go to ${b.replyTo} ·`, link: { label: "Email settings", href: `${SITE()}/settings` } },
    ...(d.unsub ? [{ t: "small", text: "Stop emails about notes:", link: { label: "unsubscribe", href: d.unsub } } as Block] : []),
    ...(!b.noPoweredBy ? [{ t: "small", text: "Powered by WranglerPortal" } as Block] : []),
  ], d.text.slice(0, 120));
}

// ---------- 08 · Invoice sent (Phase 2 Part B, step 3) ----------
/** "Wrangler Productions, a DBA of Hill Creative LLC · {address} · {email} · Privacy policy" (as drawn on 08–12). */
const moneyFooter = (b: MailBrand): Block => ({ t: "small", text: [b.footerName, b.address, b.replyTo].filter(Boolean).join(" · ") + (b.privacyUrl ? " ·" : ""), ...(b.privacyUrl ? { link: { label: "Privacy policy", href: b.privacyUrl } } : {}) });
const usd = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const longDate = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

export function invoiceMail(b: MailBrand, d: { name: string; number: string; title: string; project: string | null; amountCents: number; dueDate: string; memo: string | null; link: string }): Mail {
  const owner = first(b.ownerName);
  return mk(b, "updates", `Invoice ${d.number} from ${b.name}: ${usd(d.amountCents)} due ${longDate(d.dueDate)}`, [
    hi(d.name),
    { t: "p", text: d.project ? `Here’s invoice ${d.number} for ${d.project}.` : `Here’s invoice ${d.number}.` },
    { t: "sums", rows: [{ label: "Amount due", value: usd(d.amountCents), big: true }, { label: "Due", value: longDate(d.dueDate) }, { label: "Invoice", value: `${d.number} · ${d.title}` }] },
    ...(d.memo ? [{ t: "p", text: d.memo, tone: "muted" } as Block] : []),
    { t: "p", text: "You can pay by card or bank account on the invoice page. The PDF is there too." },
    { t: "button", label: "View and pay", href: d.link }, { t: "link", href: d.link },
  ], [
    { t: "small", text: owner ? `— ${owner}, ${b.name}` : `— ${b.name}` },
    moneyFooter(b),
    ...(!b.noPoweredBy ? [{ t: "small", text: "Powered by WranglerPortal" } as Block] : []),
  ], `${usd(d.amountCents)} due ${longDate(d.dueDate)}`);
}

// ---------- 09 · 10 · 11 · 12: reminders, receipt, payment failed (Phase 2 Part B, step 4) ----------
const signoff = (b: MailBrand): Block[] => [
  { t: "small", text: first(b.ownerName) ? `— ${first(b.ownerName)}, ${b.name}` : `— ${b.name}` },
  moneyFooter(b),
  ...(!b.noPoweredBy ? [{ t: "small", text: "Powered by WranglerPortal" } as Block] : []),
];
const at = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

export function reminderMail(b: MailBrand, d: { kind: "before" | "overdue"; name: string; number: string; title: string; amountCents: number; dueDate: string; link: string }): Mail {
  const due = longDate(d.dueDate);
  if (d.kind === "before") return mk(b, "updates", `Reminder: invoice ${d.number} from ${b.name} is due ${due}`, [
    hi(d.name),
    { t: "p", text: `A quick reminder that invoice ${d.number} is due on ${due}.` },
    { t: "sums", rows: [{ label: "Amount due", value: usd(d.amountCents), big: true }, { label: "Due", value: due }, { label: "Invoice", value: `${d.number} · ${d.title}` }] },
    { t: "p", text: "If you’ve already paid, thank you. You can ignore this." },
    { t: "button", label: "View and pay", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), `${usd(d.amountCents)} due ${due}`);
  return mk(b, "updates", `Invoice ${d.number} from ${b.name} is overdue`, [
    hi(d.name),
    { t: "p", text: `Invoice ${d.number} was due on ${due} and is still open.` },
    { t: "sums", rows: [{ label: "Amount due", value: usd(d.amountCents), big: true }, { label: "Was due", value: due }, { label: "Invoice", value: `${d.number} · ${d.title}` }] },
    { t: "p", text: "If you’ve already paid, thank you. You can ignore this. If something’s wrong with the invoice, just reply." },
    { t: "button", label: "View and pay", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), `${usd(d.amountCents)} was due ${due}`);
}

export function receiptMail(b: MailBrand, d: { name: string; number: string; title: string; paidCents: number; paidAt: number; method: string; amountCents: number; link: string }): Mail {
  return mk(b, "updates", `Receipt from ${b.name}: ${usd(d.paidCents)} paid`, [
    hi(d.name),
    { t: "p", text: "Thank you. We received your payment." },
    { t: "sums", rows: [{ label: "Amount paid", value: usd(d.paidCents), big: true }, { label: "Paid", value: at(d.paidAt) }, { label: "Method", value: d.method }, { label: "Invoice", value: `${d.number} · ${d.title}` }, { label: "Amount remaining", value: usd(d.amountCents) }] },
    { t: "p", text: "Keep this email as your receipt. The receipt PDF is on the invoice page." },
    { t: "button", label: "View receipt", href: d.link }, { t: "link", href: d.link },
  ], [...signoff(b), { t: "small", text: `Payment processed by Stripe for ${b.footerName}.` }], `${usd(d.paidCents)} paid · ${d.number}`);
}

export function paymentFailedMail(b: MailBrand, d: { name: string; number: string; title: string; amountCents: number; dueDate: string; message: string; link: string }): Mail {
  // Stripe's reason when it's a card decline ("Your card was declined."), in the design's words.
  const declined = /declin/i.test(d.message);
  return mk(b, "updates", `Payment didn’t go through: invoice ${d.number} from ${b.name}`, [
    hi(d.name),
    { t: "p", text: declined ? "Your card was declined, so nothing was charged." : `Your payment didn’t go through, so nothing was charged.${d.message && !/payment attempt failed/i.test(d.message) ? ` Stripe said: ${d.message.replace(/\.$/, "")}.` : ""}` },
    { t: "sums", rows: [{ label: "Amount due", value: usd(d.amountCents), big: true }, { label: "Due", value: longDate(d.dueDate) }, { label: "Invoice", value: `${d.number} · ${d.title}` }] },
    { t: "p", text: "You can try again, or use a different card or your bank account." },
    { t: "button", label: "Try again", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), `Nothing was charged · ${d.number}`);
}

// ---------- 13 · 14 · 15 · 16 · 17: subscriptions (Phase 2b) ----------
const periodWords = (every: string) => every.replace(/^\/ /, "every ");

export function subscriptionStartedMail(b: MailBrand, d: { name: string; plan: string; price: string; every: string; starts: string; firstCharge: string; description: string | null; link: string }): Mail {
  return mk(b, "updates", `${b.name} started your ${d.plan} plan`, [
    hi(d.name),
    { t: "p", text: `${b.name} set up ${d.plan} for you: ${d.price} ${periodWords(d.every)}.` },
    { t: "sums", rows: [{ label: "Price", value: `${d.price} ${d.every}`, big: true }, { label: "Starts", value: d.starts }, { label: "First charge", value: d.firstCharge }] },
    ...(d.description ? [{ t: "p", text: d.description, tone: "muted" } as Block] : []),
    { t: "p", text: "Add a card or bank account to get it going. Nothing is charged until you do; after that it’s charged automatically each period, and you get a receipt each time." },
    { t: "button", label: "Add payment method", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), `Add a payment method for ${d.plan}`);
}

export function upcomingChargeMail(b: MailBrand, d: { name: string; plan: string; amountCents: number; on: string; method: string | null; link: string }): Mail {
  return mk(b, "updates", `Your ${d.plan} plan renews on ${d.on}`, [
    hi(d.name),
    { t: "p", text: `A heads-up: ${usd(d.amountCents)} for ${d.plan} will be charged on ${d.on}${d.method ? ` to ${d.method}` : ""}.` },
    { t: "sums", rows: [{ label: "Amount", value: usd(d.amountCents), big: true }, { label: "Charged on", value: d.on }, ...(d.method ? [{ label: "Payment method", value: d.method }] : [])] },
    { t: "p", text: "Nothing to do if that’s all right. To use a different card or bank account, update it on your subscription page." },
    { t: "button", label: "View subscription", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), `${usd(d.amountCents)} on ${d.on}`);
}

export function subscriptionFailedMail(b: MailBrand, d: { name: string; plan: string; amountCents: number; reason: string; nextTry: string | null; link: string }): Mail {
  return mk(b, "updates", `Your payment for ${d.plan} didn’t go through`, [
    hi(d.name),
    { t: "p", text: `We tried to charge ${usd(d.amountCents)} for ${d.plan}, and it didn’t go through.` },
    { t: "sums", rows: [{ label: "Amount", value: usd(d.amountCents), big: true }, { label: "Reason", value: d.reason }, ...(d.nextTry ? [{ label: "Next try", value: d.nextTry }] : [])] },
    { t: "p", text: "Update your card or bank account so your plan keeps going. Saving a new one tries the payment again straight away." },
    { t: "button", label: "Update payment method", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), `${usd(d.amountCents)} for ${d.plan} didn’t go through`);
}

export function subscriptionCancelledMail(b: MailBrand, d: { name: string; plan: string; ends: string; ended: boolean; link: string }): Mail {
  return mk(b, "updates", d.ended ? `Your ${d.plan} plan has ended` : `Your ${d.plan} plan will end on ${d.ends}`, [
    hi(d.name),
    { t: "p", text: d.ended ? `${b.name} cancelled ${d.plan}. There are no more charges.` : `${b.name} cancelled ${d.plan}. It runs until ${d.ends}, and there are no charges after that.` },
    { t: "p", text: "Your past invoices and receipts stay on your subscription page. Questions? Just reply." },
    { t: "button", label: "View subscription", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), d.ended ? `${d.plan} has ended` : `${d.plan} ends ${d.ends}`);
}

/** 17 · to the owner (D61), in the alert layout. */
export function ownerSubscriptionFailedMail(b: MailBrand, d: { client: string; plan: string; amountCents: number; reason: string; nextTry: string | null; link: string }): Mail {
  return mk(b, "updates", `Payment failed: ${d.client} · ${d.plan}`, [
    { t: "p", text: `${d.client}’s ${usd(d.amountCents)} payment for ${d.plan} didn’t go through.` },
    { t: "sums", rows: [{ label: "Reason", value: d.reason }, ...(d.nextTry ? [{ label: "Stripe tries again", value: d.nextTry }] : [{ label: "Stripe tries again", value: "No more tries" }])] },
    { t: "p", text: "They’ve been emailed a link to update their payment method." },
    { t: "button", label: "Open the subscription", href: d.link }, { t: "link", href: d.link },
  ], [{ t: "small", text: "WranglerPortal" }], `${d.client}: ${usd(d.amountCents)} didn’t go through`);
}

// ---------- 18 · 20 · 21: quick quotes (Phase 3b, S5 · Phase 3b 723:12971, 723:13026, 723:13052) ----------
/** 18 · the quote, to the person it's for (no account needed, D81). */
export function quoteMail(b: MailBrand, d: { name: string; number: string; title: string; totalCents: number; validUntil: string; terms: string | null; link: string }): Mail {
  return mk(b, "updates", `Quote ${d.number} from ${b.name}: ${usd(d.totalCents)}`, [
    hello(d.name), // Q98: "Hi {name},", or "Hello," with no name
    { t: "p", text: `Here’s quote ${d.number} for ${d.title}.` },
    { t: "sums", rows: [{ label: "Total", value: usd(d.totalCents), big: true }, { label: "Valid until", value: longDate(d.validUntil) }, { label: "Quote", value: `${d.number} · ${d.title}` }] },
    ...(d.terms ? [{ t: "p", text: d.terms, tone: "muted" } as Block] : []),
    { t: "p", text: "Accept or decline it on the quote page. No account needed. The PDF is there too." },
    { t: "button", label: "View and accept", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), `${usd(d.totalCents)} · valid until ${longDate(d.validUntil)}`);
}

/** 19 · a proposal to the client (S5 · Phase 3b): read it and press Accept on its page; no account needed (D73). */
export function proposalMail(b: MailBrand, d: { name: string; number: string; title: string; totalCents: number; sentAt: number; message: string | null; link: string }): Mail {
  const sent = new Date(d.sentAt).toLocaleDateString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", year: "numeric" });
  return mk(b, "updates", `Proposal from ${b.name}: ${d.title}`, [
    hello(d.name), // Q98: "Hi {name},", or "Hello," with no name
    { t: "p", text: `Here’s our proposal for ${d.title}.` },
    { t: "sums", rows: [{ label: "Investment", value: usd(d.totalCents), big: true }, { label: "Sent", value: sent }, { label: "Proposal", value: `${d.number} · ${d.title}` }] },
    ...(d.message ? [{ t: "p", text: d.message } as Block] : []),
    { t: "p", text: "Read it and press Accept on the proposal page. No account needed. The PDF is there too." },
    { t: "button", label: "View proposal", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), `${d.title} · ${usd(d.totalCents)}`);
}

/** 22 · 23 · to the owner when the client answers a proposal (D84: nothing is drafted or moved). */
export function ownerProposalAnsweredMail(b: MailBrand, d: { kind: "accepted" | "declined"; who: string; number: string; company: string; title: string; totalCents: number; at: string; reason: string | null; link: string }): Mail {
  const accepted = d.kind === "accepted";
  return mk(b, "updates", `${d.who} ${d.kind} proposal ${d.number}`, [
    { t: "eyebrow", text: `${d.who} ${d.kind} proposal ${d.number}` },
    { t: "title", text: `${d.company} · ${d.title} · ${usd(d.totalCents)}` },
    { t: "p", text: accepted
      ? `Accepted ${d.at}. Start the contract from it when you’re ready. Nothing has been drafted or moved.`
      : `Declined ${d.at}.${d.reason ? "" : " No reason given."}` },
    ...(!accepted && d.reason ? [{ t: "box", text: `Reason: ${d.reason}` } as Block] : []),
    { t: "button", label: "Open the proposal", href: d.link },
  ], [{ t: "small", text: "Sent to you when a client answers · WranglerPortal" }], `${d.who} ${d.kind} ${d.number}`);
}

/** 20 · 21 · to the owner when the person answers (D84: nothing is drafted or moved). */
export function ownerQuoteAnsweredMail(b: MailBrand, d: { kind: "accepted" | "declined"; who: string; number: string; company: string; title: string; totalCents: number; at: string; reason: string | null; link: string }): Mail {
  const accepted = d.kind === "accepted";
  return mk(b, "updates", `${d.who} ${d.kind} quote ${d.number}`, [
    { t: "eyebrow", text: `${d.who} ${d.kind} quote ${d.number}` },
    { t: "title", text: `${d.company} · ${d.title} · ${usd(d.totalCents)}` },
    { t: "p", text: accepted
      ? `Accepted ${d.at}. Draft a contract, an invoice, or both from it when you’re ready. Nothing has been drafted or moved.`
      : `Declined ${d.at}.${d.reason ? "" : " No reason given."}` },
    ...(!accepted && d.reason ? [{ t: "box", text: `Reason: ${d.reason}` } as Block] : []),
    { t: "button", label: "Open the quote", href: d.link },
  ], [{ t: "small", text: "Sent to you when a client answers · WranglerPortal" }], `${d.who} ${d.kind} ${d.number}`);
}

// ---------- 24: a booking offered to a vendor (Phase 3c, S5 · Phase 3c 735:5139) ----------
export { dateRange };
const dollars = (cents: number) => (cents % 100 === 0 ? `$${(cents / 100).toLocaleString("en-US")}` : usd(cents));
export function bookingOfferMail(b: MailBrand, d: { name: string; role: string; project: string; start: string; end: string; rateCents: number; unit: "day" | "hour"; hours: number | null; location: string | null; note: string | null; link: string }): Mail {
  const article = /^[aeiou]/i.test(d.role) ? "an" : "a";
  const extra = [d.location ? `${d.location.replace(/\.$/, "")}.` : null, d.note].filter(Boolean).join(" ");
  return mk(b, "updates", `${b.name} would like to book you: ${d.project}`, [
    hi(d.name),
    { t: "p", text: `${b.name} would like to book you as ${article} ${d.role}.` },
    { t: "sums", rows: [
      { label: "Rate", value: `${dollars(d.rateCents)} / ${d.unit}`, big: true },
      { label: "Dates", value: dateRange(d.start, d.end) },
      ...(d.unit === "hour" && d.hours ? [{ label: "Expected hours", value: String(d.hours) }] : []),
      { label: "Project", value: d.project },
    ] },
    ...(extra ? [{ t: "p", text: extra, tone: "muted" } as Block] : []),
    { t: "p", text: "Accept or decline it in your vendor portal." },
    { t: "button", label: "View the booking", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), `${d.role} · ${dateRange(d.start, d.end)} · ${dollars(d.rateCents)} / ${d.unit}`);
}

// ---------- 25: a briefing sent to a booked vendor (Phase 3c, S5 · Phase 3c 735:5165) ----------
const andList = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
export function briefingMail(b: MailBrand, d: { name: string; kind: string; project: string; title: string; role: string; start: string; end: string; headings: string[]; link: string }): Mail {
  const sender = first(b.ownerName) || b.name;
  const parts = d.headings.slice(0, 4).map((h, i) => (i === 0 ? h : h.toLowerCase()));
  return mk(b, "updates", `Brief: ${d.project}`, [
    hi(d.name),
    { t: "p", text: `${sender} sent you the ${d.kind.toLowerCase()} for ${d.project}.` },
    { t: "sums", rows: [{ label: "Dates", value: dateRange(d.start, d.end), big: true }, { label: "Role", value: d.role }, { label: "Brief", value: d.title }] },
    ...(parts.length ? [{ t: "p", text: `${andList(parts)} ${parts.length === 1 ? "is" : "are"} in the brief.`, tone: "muted" } as Block] : []),
    { t: "p", text: "Read it in your portal and press “I’ve read it”." },
    { t: "button", label: "Read the brief", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), `${d.title} · ${dateRange(d.start, d.end)}`);
}

// ---------- 58: a briefing sent to anyone (D147, S5 · Phase 3c 863:17928): a no-login link, one per person ----------
// The rows come from the briefing itself (Q91 g): its dates field and its project when they're set, and its title.
/** D161 (Nov 6, built without frames): a sent briefing was updated; their same link shows the new version. */
export function briefingUpdatedMail(b: MailBrand, d: { name: string | null; kind: string; title: string; dates: string | null; link: string }): Mail {
  return mk(b, "updates", `Updated: ${d.title}`, [
    hello(d.name),
    { t: "p", text: `${byline(b, true)} updated the ${d.kind.toLowerCase()} "${d.title}"${d.dates ? ` (${d.dates})` : ""}.` },
    { t: "p", text: "Your link shows the new version:", tone: "muted" },
    { t: "button", label: "Read the briefing", href: d.link }, { t: "link", href: d.link },
    { t: "p", text: "Questions? Reply to this email.", tone: "muted" },
  ], [{ t: "small", text: b.footerName }]);
}
export function briefingLinkMail(b: MailBrand, d: { name: string | null; kind: string; project: string | null; title: string; dates: string | null; headings: string[]; note: string | null; link: string }): Mail {
  const sender = first(b.ownerName) || b.name;
  const parts = d.headings.slice(0, 4).map((h, i) => (i === 0 ? h : h.toLowerCase()));
  const rows = [...(d.dates ? [{ label: "Dates", value: d.dates, big: true }] : []), ...(d.project ? [{ label: "Project", value: d.project }] : []), { label: "Brief", value: d.title }];
  return mk(b, "updates", d.project ? `Briefing: ${d.project}` : `Briefing from ${b.name}`, [
    { t: "p", text: first(d.name) ? `Hi ${first(d.name)},` : "Hello," },
    { t: "p", text: `${sender} sent you a briefing: the ${d.kind.toLowerCase()}${d.project ? ` for ${d.project}` : ""}.` },
    ...(d.note ? [{ t: "p", text: d.note } as Block] : []),
    { t: "sums", rows },
    ...(parts.length ? [{ t: "p", text: `${andList(parts)} ${parts.length === 1 ? "is" : "are"} in the brief.`, tone: "muted" } as Block] : []),
    { t: "p", text: "Read it on the page. No login needed. You can press “I’ve read it” there, and download it as a PDF." },
    { t: "button", label: "Read the briefing", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), d.dates ? `${d.title} · ${d.dates}` : d.title);
}

// ---------- the vendor portal invite (Phase 3c step 4; the portal invite's layout, 03b) ----------
/** 37 · Vendor invite (Phase 7, 753:2091, redrawn Nov 3 with the password). The link opens the vendor side on this
 *  business (`biz`), where their onboarding starts: the full one, or (D94) only this business's W-9 and payment method
 *  for someone who already has a login. */
export function vendorInviteMail(b: MailBrand, d: { name: string; email: string; hasAccount: boolean; vendorElsewhere: boolean; roles: string[]; businessId: string | null; until: string | null }): Mail {
  const link = `${SITE()}/?invited=${encodeURIComponent(d.email).replace(/%40/g, "@")}&side=vendor${d.businessId ? `&biz=${encodeURIComponent(d.businessId)}` : ""}${d.hasAccount ? "&have=1" : ""}`; // lands on the vendor side; have=1: opens on Sign in
  return mk(b, "updates", `${byline(b)} invited you to WranglerPortal`, [
    hi(d.name),
    { t: "p", text: `${b.name} added you as a vendor.` },
    { t: "sums", rows: [
      ...(d.roles.length ? [{ label: "Roles", value: d.roles.join(", "), big: true }] : []),
      ...(b.ownerName ? [{ label: "From", value: b.ownerName }] : []),
      { label: "Portal", value: "WranglerPortal" },
    ] },
    { t: "p", text: "You’ll accept bookings, read briefs and send invoices there." },
    { t: "p", text: d.vendorElsewhere
      ? `You already have a WranglerPortal login (${d.email}). Sign in and press Accept, then add ${poss(b.name)} own W-9 and how you like to be paid. Your profile is already done, and ${poss(b.name)} work stays separate from the other businesses you work for.`
      : d.hasAccount
        ? `Set up takes about 5 minutes. Sign in with your WranglerPortal login (${d.email}) and press Accept; your vendor side is added to it.`
        : "Set up takes about 5 minutes. You’ll create a password, then confirm your email with a code." },
    ...(d.until ? [{ t: "p", text: `The link works until ${d.until}.`, tone: "muted" } as Block] : []),
    { t: "button", label: d.hasAccount ? "Sign in to WranglerPortal" : "Set up my vendor portal", href: link }, { t: "link", href: link, full: true },
  ], signoff(b), d.vendorElsewhere ? `Add ${poss(b.name)} W-9 and how you like to be paid.` : "Set up takes about 5 minutes.");
}

// ---------- to the owner when a vendor accepts a booking (Heston, Nov 2; the alert layout, like 22) ----------
export function ownerBookingAcceptedMail(b: MailBrand, d: { vendor: string; role: string; project: string; start: string; end: string; rateCents: number; unit: "day" | "hour"; link: string }): Mail {
  return mk(b, "updates", `${d.vendor} accepted the booking: ${d.project}`, [
    { t: "eyebrow", text: `${d.vendor} accepted the booking` },
    { t: "title", text: `${d.project} · ${d.role} · ${dateRange(d.start, d.end)}` },
    { t: "p", text: `At ${dollars(d.rateCents)} / ${d.unit}. It's on the project's Crew card. Send them the briefing when it's ready.` },
    { t: "button", label: "Open the booking", href: d.link },
  ], [{ t: "small", text: "Sent to you when a vendor accepts a booking · WranglerPortal" }], `${d.vendor} · ${d.role} · ${dateRange(d.start, d.end)}`);
}

// ---------- 26: to the owner when a vendor sends an invoice (S5 · Phase 3c 735:5243) ----------
export function ownerVendorInvoiceMail(b: MailBrand, d: { vendor: string; number: string; project: string; role: string; amount: string; totalCents: number; expectedCents: number | null; link: string }): Mail {
  const first = d.vendor.trim().split(/\s+/)[0] || d.vendor;
  const vs = d.expectedCents === null ? "" : d.totalCents === d.expectedCents ? "It matches the agreed rate on the booking. " : `It's ${d.totalCents > d.expectedCents ? "more" : "less"} than the booking's expected ${usd(d.expectedCents)}. `;
  return mk(b, "updates", `${d.vendor} sent invoice ${d.number}`, [
    { t: "eyebrow", text: `${d.vendor} sent invoice ${d.number}` },
    { t: "title", text: `${d.project} · ${d.role}${d.amount ? `, ${d.amount}` : ""} · ${usd(d.totalCents)}` },
    { t: "p", text: `${vs}Approve it to add it to the Ledger, then mark it paid when you pay ${first}.` },
    { t: "button", label: "Review it", href: d.link },
  ], [{ t: "small", text: "Sent to you when a vendor sends an invoice · WranglerPortal" }], `${d.project} · ${usd(d.totalCents)}`);
}

// ---------- 27 · 28: to the vendor when the owner approves an invoice, then marks it paid (Phase 3c, 735:5191 · 735:5217) ----------
const ymdLong = (ymd: string) => dateRange(ymd, ymd);
export function vendorInvoiceApprovedMail(b: MailBrand, d: { name: string; number: string; project: string; totalCents: number; approvedOn: string; link: string }): Mail {
  const sender = first(b.ownerName) || b.name;
  return mk(b, "updates", `Invoice ${d.number} approved`, [
    hi(d.name),
    { t: "p", text: `${sender} approved your invoice ${d.number}.` },
    { t: "sums", rows: [{ label: "Total", value: usd(d.totalCents), big: true }, { label: "Approved", value: ymdLong(d.approvedOn) }, { label: "Invoice", value: `${d.number} · ${d.project}` }] },
    { t: "p", text: "You’ll get another email when it’s paid.", tone: "muted" },
    { t: "p", text: "You can see its status in your portal." },
    { t: "button", label: "View the invoice", href: d.link }, { t: "link", href: d.link },
  ], vendorFoot(b), `${d.number} · ${usd(d.totalCents)} approved`);
}
export function vendorInvoicePaidMail(b: MailBrand, d: { name: string; number: string; project: string; paidCents: number; paidOn: string; method: string; link: string }): Mail {
  return mk(b, "updates", `Invoice ${d.number} paid`, [
    hi(d.name),
    { t: "p", text: `${b.name} paid your invoice ${d.number}.` },
    { t: "sums", rows: [{ label: "Paid", value: usd(d.paidCents), big: true }, { label: "Paid on", value: `${ymdLong(d.paidOn)} · ${d.method}` }, { label: "Invoice", value: `${d.number} · ${d.project}` }] },
    { t: "p", text: first(d.name) ? `Thanks for the work, ${first(d.name)}.` : "Thanks for the work.", tone: "muted" },
    { t: "p", text: `It counts toward your ${d.paidOn.slice(0, 4)} total with ${b.name}.` },
    { t: "button", label: "View the invoice", href: d.link }, { t: "link", href: d.link },
  ], vendorFoot(b), `${d.number} · ${usd(d.paidCents)} paid`);
}

// ---------- Nov 2 (Heston: email notifications for everything): the events that had no email. No frames: each uses
// the layout of its nearest drawn sibling (owner alerts like 26; vendor emails like 27). ----------
const ownerFoot = (what: string): Block[] => [{ t: "small", text: `Sent to you when ${what} · Change which emails you get in Settings › Notifications · WranglerPortal` }];
export function ownerBookingDeclinedMail(b: MailBrand, d: { vendor: string; role: string; project: string; start: string; end: string; reason: string | null; link: string }): Mail {
  return mk(b, "updates", `${d.vendor} declined the booking: ${d.project}`, [
    { t: "eyebrow", text: `${d.vendor} declined the booking` },
    { t: "title", text: `${d.project} · ${d.role} · ${dateRange(d.start, d.end)}` },
    ...(d.reason ? [{ t: "box", text: `Reason: ${d.reason}` } as Block] : []),
    { t: "p", text: "It's off the project's expected costs. Book someone else from the project's Crew card." },
    { t: "button", label: "Open the booking", href: d.link },
  ], ownerFoot("a vendor declines a booking"), `${d.vendor} · ${d.role} · ${dateRange(d.start, d.end)}`);
}
export function ownerBriefingReadMail(b: MailBrand, d: { vendor: string; title: string; project: string; link: string }): Mail {
  return mk(b, "updates", `${d.vendor} read the brief: ${d.project}`, [
    { t: "eyebrow", text: `${d.vendor} read the brief` },
    { t: "title", text: d.title },
    { t: "p", text: `They pressed “I’ve read it” in their portal.` },
    { t: "button", label: "Open the briefing", href: d.link },
  ], ownerFoot("a vendor reads a briefing"), `${d.vendor} · ${d.project}`);
}
export function ownerW9Mail(b: MailBrand, d: { vendor: string; replaced: boolean; link: string }): Mail {
  return mk(b, "updates", `${d.vendor} ${d.replaced ? "replaced their" : "uploaded a"} W-9`, [
    { t: "eyebrow", text: `${d.vendor} ${d.replaced ? "replaced their" : "uploaded a"} W-9` },
    { t: "p", text: "It's on their vendor page under Tax, for your 1099s. Only you, and anyone you give Vendor payments, can open it." },
    { t: "button", label: "Open their page", href: d.link },
  ], ownerFoot("a vendor uploads a W-9"));
}
export function ownerPaidMail(b: MailBrand, d: { client: string; number: string; title: string; paidCents: number; method: string; leftCents: number; link: string }): Mail {
  return mk(b, "updates", `${d.client} paid ${usd(d.paidCents)}: invoice ${d.number}`, [
    { t: "eyebrow", text: `${d.client} paid invoice ${d.number}` },
    { t: "sums", rows: [{ label: "Paid", value: usd(d.paidCents), big: true }, { label: "Method", value: d.method }, { label: "Invoice", value: `${d.number} · ${d.title}` }, { label: "Left to pay", value: usd(d.leftCents) }] },
    { t: "button", label: "Open the invoice", href: d.link },
  ], ownerFoot("a client pays an invoice"), `${usd(d.paidCents)} · ${d.number}`);
}
const vendorFoot = (b: MailBrand): Block[] => [...signoff(b), { t: "small", text: `Choose which emails you get in your portal’s Settings › Notifications.` }];
export function vendorBookingCancelledMail(b: MailBrand, d: { name: string; role: string; project: string; start: string; end: string; wasAccepted: boolean; link: string }): Mail {
  return mk(b, "updates", `Booking cancelled: ${d.project}`, [
    hi(d.name),
    { t: "p", text: `${b.name} ${d.wasAccepted ? "cancelled your booking" : "took back the booking offer"} as ${/^[aeiou]/i.test(d.role) ? "an" : "a"} ${d.role}.` },
    { t: "sums", rows: [{ label: "Dates", value: dateRange(d.start, d.end), big: true }, { label: "Project", value: d.project }] },
    { t: "p", text: `Reply to this email if you have questions.`, tone: "muted" },
    { t: "button", label: "View your bookings", href: d.link }, { t: "link", href: d.link },
  ], vendorFoot(b), `${d.role} · ${dateRange(d.start, d.end)}`);
}
export function vendorInvoiceDeclinedMail(b: MailBrand, d: { name: string; number: string; project: string; totalCents: number; reason: string; link: string }): Mail {
  const sender = first(b.ownerName) || b.name;
  return mk(b, "updates", `Invoice ${d.number} declined`, [
    hi(d.name),
    { t: "p", text: `${sender} declined your invoice ${d.number}.` },
    { t: "box", text: `Reason: ${d.reason}` },
    { t: "sums", rows: [{ label: "Total", value: usd(d.totalCents), big: true }, { label: "Invoice", value: `${d.number} · ${d.project}` }] },
    { t: "p", text: "Fix it in your portal and send it again." },
    { t: "button", label: "Fix the invoice", href: d.link }, { t: "link", href: d.link },
  ], vendorFoot(b), `${d.number} · ${usd(d.totalCents)}`);
}

// ---------- Nov 2: Pay in portal (vendorPayouts.ts). Layouts of their siblings (owner alerts like 26; vendor like 27). ----------
export function ownerPayoutMail(b: MailBrand, d: { what: "posted" | "failed" | "returned"; vendor: string; number: string; project: string; cents: number; reason: string | null; link: string }): Mail {
  if (d.what === "posted") return mk(b, "updates", `Paid ${d.vendor} ${usd(d.cents)}: invoice ${d.number}`, [
    { t: "eyebrow", text: `Your payment to ${d.vendor} went out` },
    { t: "sums", rows: [{ label: "Paid", value: usd(d.cents), big: true }, { label: "Method", value: "Direct deposit (Stripe)" }, { label: "Invoice", value: `${d.number} · ${d.project}` }] },
    { t: "p", text: "It left your Stripe balance. The invoice is marked paid and they've been told." },
    { t: "button", label: "Open the invoice", href: d.link },
  ], ownerFoot("a vendor payment goes out through Stripe"), `${usd(d.cents)} · ${d.number}`);
  const back = d.what === "returned";
  return mk(b, "updates", back ? `Payment to ${d.vendor} came back: invoice ${d.number}` : `Payment to ${d.vendor} didn't go through: invoice ${d.number}`, [
    { t: "eyebrow", text: back ? `Your payment to ${d.vendor} came back from their bank` : `Your payment to ${d.vendor} didn't go through` },
    { t: "title", text: `${usd(d.cents)} · ${d.number} · ${d.project}` },
    ...(d.reason ? [{ t: "box", text: `Stripe says: ${d.reason}` } as Block] : []),
    { t: "p", text: "The money is back in your Stripe balance and the invoice is back to Approved. Ask them to check their direct deposit, then pay it again, or pay another way and mark it paid." },
    { t: "button", label: "Open the invoice", href: d.link },
  ], ownerFoot("a vendor payment through Stripe fails"), `${usd(d.cents)} · ${d.number}`);
}
export function vendorPayoutSetupMail(b: MailBrand, d: { name: string; link: string }): Mail {
  const sender = first(b.ownerName) || b.name;
  return mk(b, "updates", `Set up direct deposit with ${b.name}`, [
    hi(d.name),
    { t: "p", text: `${sender} would like to pay your invoices by direct deposit.` },
    { t: "p", text: "Set it up once in your portal's Settings. You'll enter your bank details on Stripe's secure form; they never pass through the portal or email." },
    { t: "button", label: "Set up direct deposit", href: d.link }, { t: "link", href: d.link },
  ], vendorFoot(b));
}
export function vendorPayoutReturnedMail(b: MailBrand, d: { name: string; number: string; project: string; cents: number; reason: string | null; link: string }): Mail {
  return mk(b, "updates", `Your payment for invoice ${d.number} came back`, [
    hi(d.name),
    { t: "p", text: `${b.name}'s direct deposit of ${usd(d.cents)} for invoice ${d.number} came back from your bank${d.reason ? ` (${d.reason})` : ""}, so it isn't paid yet.` },
    { t: "p", text: "Check your bank details in your portal's Settings › Direct deposit. Your invoice is back to Approved and will be paid again." },
    { t: "button", label: "Check your direct deposit", href: d.link }, { t: "link", href: d.link },
  ], vendorFoot(b), `${d.number} · ${usd(d.cents)}`);
}

/** Nov 18 (Heston: "You write the copy and go with your suggestion"): to the vendor's OLD address when the owner changes the email
 *  on their vendor record and they had a login or direct deposit. A safety notice: it names the new address only in part. */
export function vendorEmailChangedMail(b: MailBrand, d: { name: string; newEmailMasked: string }): Mail {
  return mk(b, "updates", `Your email on the ${b.name} vendor list was changed`, [
    hi(d.name),
    { t: "p", text: `${b.name} changed the email on your vendor record to ${d.newEmailMasked}.` },
    { t: "p", text: "Because of that, this address can no longer open your bookings, briefings or invoices, and your direct deposit details were cleared. When the new address is invited, sign in there and set up direct deposit again in Settings." },
    { t: "p", text: `If this wasn't expected, reply to this email to let ${b.name} know.` },
  ], signoff(b));
}

// ---------- Phase 4 (frames 742:2564, 742:2590): 29 · Shoot scheduled, 30 · Shoot moved; and the owner's note when a
// client confirms (no frame: the owner-alert layout of 26). ----------
export const clock = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
export const shootDay = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
export function shootMail(b: MailBrand, d: { name: string | null; project: string; date: string; call: string; location: string; moved: null | { date: string; call: string; location: string }; prepare?: boolean; link: string }): Mail {
  if (!d.moved) return mk(b, "updates", `Your shoot for ${d.project} is set: ${shootDay(d.date)}`, [
    hi(d.name),
    { t: "p", text: `Your shoot for ${d.project} is set.` },
    { t: "sums", rows: [{ label: "Date", value: shootDay(d.date), big: true }, { label: "Call", value: clock(d.call) }, { label: "Where", value: d.location }] },
    ...(d.prepare !== false ? [{ t: "p", text: "What to prepare is on the shoot page.", tone: "muted" } as Block] : []),
    { t: "p", text: "Please confirm it in your portal." },
    { t: "button", label: "Confirm the shoot", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), `${shootDay(d.date)} · ${clock(d.call)} call`);
  const m = d.moved;
  const sameDay = m.date === d.date, sameCall = m.call === d.call, samePlace = m.location === d.location;
  return mk(b, "updates", `Your shoot for ${d.project} has moved: ${shootDay(d.date)}`, [
    hi(d.name),
    { t: "p", text: `Your shoot for ${d.project} has moved.` },
    { t: "sums", rows: [
      { label: sameDay ? "Date" : "New date", value: shootDay(d.date), big: true },
      ...(sameDay ? [] : [{ label: "Was", value: shootDay(m.date) }]),
      ...(sameCall ? [] : [{ label: "Call", value: `${clock(d.call)} (was ${clock(m.call)})` }]),
      { label: "Where", value: samePlace ? `${d.location} (same)` : `${d.location} (was ${m.location})` },
    ] },
    ...(sameCall ? [{ t: "p", text: `Same call time: ${clock(d.call)}.`, tone: "muted" } as Block] : []),
    { t: "p", text: sameDay ? "Please confirm it again in your portal." : "Please confirm the new date in your portal." },
    { t: "button", label: sameDay ? "Confirm the shoot" : "Confirm the new date", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), `Now ${shootDay(d.date)} · ${clock(d.call)} call`);
}
export function ownerShootConfirmedMail(b: MailBrand, d: { who: string; project: string; date: string; call: string; link: string }): Mail {
  return mk(b, "updates", `${d.who} confirmed the shoot: ${d.project}`, [
    { t: "eyebrow", text: `${d.who} confirmed the shoot` },
    { t: "title", text: `${shootDay(d.date)} · ${clock(d.call)} call · ${d.project}` },
    { t: "button", label: "Open the project", href: d.link },
  ], ownerFoot("a client confirms a shoot"), `${shootDay(d.date)} · ${d.project}`);
}

// ---------- Phase 4 (742:2616, 742:2642): 31 · Files requested, 32 · Files due tomorrow; the owner's note when files
// arrive (no frame: the owner-alert layout of 26). ----------
/** "Upload your logo and brand guide" → "Logo and brand guide" (the email's For row). */
export const requestFor = (title: string) => { const t = title.replace(/^(please\s+)?(upload|send|share)\s+(us\s+)?(your|the)\s+/i, "").trim() || title; return t[0].toUpperCase() + t.slice(1); };
export function fileRequestMail(b: MailBrand, d: { kind: "asked" | "tomorrow"; name: string | null; project: string; title: string; details: string | null; due: string; uploaded: number; link: string }): Mail {
  const owner = first(b.ownerName) || b.name;
  const due = shootDay(d.due).replace(/^(\w+),/, "$1,");
  if (d.kind === "asked") return mk(b, "updates", `${owner} asked for files: ${requestFor(d.title)}`, [
    hi(d.name),
    { t: "p", text: `${owner} asked for a few files for ${d.project}.` },
    { t: "sums", rows: [{ label: "Due", value: due, big: true }, { label: "For", value: requestFor(d.title) }, { label: "Project", value: d.project }] },
    ...(d.details ? [{ t: "p", text: d.details, tone: "muted" } as Block] : []),
    { t: "p", text: "Upload them in your portal, up to 2 GB a file." },
    { t: "button", label: "Upload files", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), `Due ${due} · ${requestFor(d.title)}`);
  return mk(b, "updates", `Reminder: files due tomorrow for ${d.project}`, [
    hi(d.name),
    { t: "p", text: `A reminder: the files for ${d.project} are due tomorrow.` },
    { t: "sums", rows: [{ label: "Due", value: due, big: true }, { label: "For", value: requestFor(d.title) }, { label: "Uploaded so far", value: d.uploaded ? `${d.uploaded} ${d.uploaded === 1 ? "file" : "files"}` : "Nothing yet" }] },
    { t: "p", text: "If you’ve sent them another way, reply and let us know.", tone: "muted" },
    { t: "p", text: "Upload them in your portal." },
    { t: "button", label: "Upload files", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), `Due tomorrow · ${requestFor(d.title)}`);
}
// D248 (Dec 8): a task reminder, to the person the task is given to (the owner or a team member; never a client or vendor).
export function taskReminderMail(b: MailBrand, d: { name: string | null; title: string; note: string | null; when: string; due: string | null; dueTime?: string | null; deadline: string | null; project: string | null; link: string }): Mail {
  const rows = [
    ...(d.due ? [{ label: "Date", value: `${shootDay(d.due)}${d.dueTime ? ` · ${clock(d.dueTime)}` : ""}`, big: true }] : []),
    ...(d.deadline ? [{ label: "Deadline", value: shootDay(d.deadline), ...(d.due ? {} : { big: true }) }] : []),
    ...(d.project ? [{ label: "Project", value: d.project }] : []),
  ];
  return mk(b, "updates", `Reminder: ${d.title}`, [
    { t: "eyebrow", text: `Reminder · ${d.when}` },
    { t: "title", text: d.title },
    ...(d.note ? [{ t: "p", text: d.note, tone: "muted" } as Block] : []),
    ...(rows.length ? [{ t: "sums", rows } as Block] : []),
    { t: "button", label: "Open the task", href: d.link },
  ], ownerFoot("a reminder you set on a task comes"), d.project ? `${d.when} · ${d.project}` : d.when);
}
export function dateReminderMail(b: MailBrand, d: { when: string; label: string; date: string; time: string | null; project: string; link: string }): Mail {
  return mk(b, "updates", `Reminder: ${d.label} · ${d.project}`, [
    { t: "eyebrow", text: `Reminder · ${d.when}` },
    { t: "title", text: d.label },
    { t: "sums", rows: [{ label: "Date", value: `${shootDay(d.date)}${d.time ? ` · ${clock(d.time)}` : ""}`, big: true }, { label: "Project", value: d.project }] },
    { t: "button", label: "Open the project", href: d.link },
  ], ownerFoot("a reminder you set on a project's key date comes"), `${d.when} · ${d.project}`);
}
/** MK4 (Dec 22): a post that's a person's to put up now, or one a platform didn't take. */
export function postAlertMail(b: MailBrand, d: { kind: "reminder" | "failed"; title: string; sends: Array<{ platform: Platform; text: string; unsure: boolean }>; link: string }): Mail {
  const on = platformsText(d.sends.map((s) => s.platform)), bad = d.kind === "failed";
  return mk(b, "updates", bad ? `${on} didn't take ${d.title}` : `Time to post on ${on}: ${d.title}`, [
    { t: "eyebrow", text: bad ? `${on} didn't take this post` : `Time to post on ${on}` },
    { t: "title", text: d.title },
    ...d.sends.filter((s) => s.text).map((s): Block => ({ t: "p", text: d.sends.length > 1 ? `${PLATFORM_NAMES[s.platform]}: ${s.text}` : s.text, tone: "muted" })),
    ...(d.sends.some((s) => s.unsure) ? [{ t: "box", text: "It may have gone up all the same. Look at the account before you post it again." } as Block] : []),
    { t: "p", text: bad ? "Open the post to see what to do, then try again." : "The file and the caption are ready to save and copy." },
    { t: "button", label: bad ? "Open the post" : "Get it ready to post", href: d.link },
  ], ownerFoot(bad ? "a post fails" : "it's time to post something yourself"), d.title);
}
export function socialSigninMail(b: MailBrand, d: { platform: string; account: string | null; text: string; link: string }): Mail {
  return mk(b, "updates", `Sign in to ${d.platform} again`, [
    { t: "eyebrow", text: `${d.platform} needs attention` },
    { t: "title", text: d.account ?? d.platform },
    { t: "p", text: d.text },
    { t: "p", text: `Until you sign in again, ${d.platform} posts come to you as reminders instead of going out on their own.`, tone: "muted" },
    { t: "button", label: "Open Integrations", href: d.link },
  ], ownerFoot("Instagram or YouTube needs you to sign in again"), d.account ?? d.platform);
}
export function ownerFilesMail(b: MailBrand, d: { who: string; count: number; title: string; project: string; folder: string; link: string }): Mail {
  return mk(b, "updates", `${d.who} uploaded ${d.count} ${d.count === 1 ? "file" : "files"}: ${requestFor(d.title)}`, [
    { t: "eyebrow", text: `${d.who} uploaded ${d.count === 1 ? "a file" : `${d.count} files`}` },
    { t: "title", text: `${requestFor(d.title)} · ${d.project}` },
    { t: "p", text: `They're in your Dropbox: Apps › Wrangler Review${d.folder.replace(/\//g, " › ")}.` },
    { t: "button", label: "Open the project", href: d.link },
  ], ownerFoot("a client uploads files you asked for"), `${d.count} ${d.count === 1 ? "file" : "files"} · ${d.project}`);
}

/** Dec 14 (step 9, built without a frame, from the owner emails' pieces): someone downloaded cuts through a review
 *  link, or a project's final files. One email per sitting. */
export function ownerDownloadMail(b: MailBrand, d: { lines: Array<{ who: string; text: string }>; where: string; final: boolean; link: string }): Mail {
  const who = [...new Set(d.lines.map((l) => l.who))];
  const n = d.lines.length, names = `${who[0]}${who.length > 1 ? ` and ${who.length - 1} more` : ""}`;
  const what = n === 1 ? d.lines[0].text : `${n} files`;
  return mk(b, "updates", `${names} downloaded ${what}${n === 1 && !d.final ? "" : `: ${d.where}`}`, [
    { t: "eyebrow", text: `${names} started ${n === 1 ? "a download" : `${n} downloads`}` },
    { t: "title", text: d.final ? `Final files · ${d.where}` : d.where },
    { t: "list", items: d.lines.map((l) => (who.length > 1 ? `${l.who}: ${l.text}` : l.text)) },
    { t: "p", text: "The portal hands the file over and can't see whether the download finished.", tone: "muted" },
    { t: "button", label: d.final ? "Open the project" : "Open in Review", href: d.link },
  ], ownerFoot("someone downloads a video or a final file"), `${n} ${n === 1 ? "download" : "downloads"} · ${d.where}`);
}

// ---------- Phase 4 (Nov 2): the kickoff brief ----------

/** Email 33 (742:2668): "Before we start, tell us about {project}". Also the owner's reminder. */
export function briefMail(b: MailBrand, d: { kind: "sent" | "reminder"; name: string | null; project: string; covers: string; started: boolean; link: string }): Mail {
  const owner = first(b.ownerName) || b.name;
  const reminder = d.kind === "reminder";
  return mk(b, "updates", reminder ? `Reminder: the kickoff brief for ${d.project}` : `Before we start, tell us about ${d.project}`, [
    hi(d.name),
    { t: "p", text: reminder ? `A reminder from ${owner}: the kickoff brief for ${d.project} is still open.` : `Before we start, tell us about ${d.project}.` },
    { t: "sums", rows: [{ label: "Takes", value: "About 10 minutes", big: true }, { label: "Covers", value: d.covers }, { label: "Project", value: d.project }] },
    { t: "p", text: d.started ? "Your answers so far are saved. Pick up where you left off." : "You can save and come back any time.", tone: "muted" },
    { t: "p", text: "Answer it in your portal." },
    { t: "button", label: d.started ? "Finish the brief" : "Start the brief", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), `About 10 minutes · ${d.covers}`);
}
/** To the owner when the brief comes back (or is changed afterwards). */
export function ownerBriefMail(b: MailBrand, d: { who: string; project: string; changed: boolean; answers: Array<{ question: string; answer: string }>; link: string }): Mail {
  const shown = d.answers.slice(0, 6);
  return mk(b, "updates", `${d.who} ${d.changed ? "changed" : "answered"} the kickoff brief: ${d.project}`, [
    { t: "eyebrow", text: `${d.who} ${d.changed ? "changed their answers" : "answered the kickoff brief"}` },
    { t: "title", text: d.project },
    ...(shown.length ? [{ t: "sums", rows: shown.map((a) => ({ label: a.question, value: a.answer.length > 90 ? `${a.answer.slice(0, 88)}…` : a.answer })) } as Block] : []),
    ...(d.answers.length > shown.length ? [{ t: "p", text: `And ${d.answers.length - shown.length} more on the project page.`, tone: "muted" } as Block] : []),
    { t: "button", label: "Open the project", href: d.link },
  ], ownerFoot("a client sends back the kickoff brief"), `${d.answers.length} ${d.answers.length === 1 ? "answer" : "answers"} · ${d.project}`);
}

// ---------- Phase 5 (Nov 3): raw footage storage (emails 34, 36) and the testimonial request (35) ----------

const keepDay = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
const keepShort = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
const perYear = (cents: number) => `${usd(cents).replace(/\.00$/, "")} / year`;

/** Email 34 (744:1854): "Keep your raw footage?", with the final files. */
export function footageOfferMail(b: MailBrand, d: { name: string | null; project: string; priceCents: number; keepUntil: string; link: string }): Mail {
  return mk(b, "updates", `Keep your raw footage? ${d.project}`, [
    hi(d.name),
    { t: "p", text: `Your final files for ${d.project} are ready, and we still have every raw clip.` },
    { t: "sums", rows: [{ label: "Keep it for", value: perYear(d.priceCents), big: true }, { label: "Kept until", value: keepDay(d.keepUntil) }, { label: "Project", value: d.project }] },
    { t: "p", text: `If you keep it, you can ask for new cuts any time. If not, we let it go on ${keepShort(d.keepUntil)}.` },
    { t: "p", text: "Choose on your delivery page." },
    { t: "button", label: "Keep my footage", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), `Kept until ${keepShort(d.keepUntil)} · ${perYear(d.priceCents)}`);
}

/** Email 35 (744:1880): "A few words?", sent when the owner asks for a testimonial from the Inbox composer (D139). */
export function testimonialAskMail(b: MailBrand, d: { name: string | null; project: string; link: string; unsub?: string }): Mail {
  return mk(b, "updates", `How did ${d.project} go?`, [
    hi(d.name),
    { t: "p", text: `Thanks for working with us on ${d.project}. Could you tell us how it went?` },
    { t: "sums", rows: [{ label: "Takes", value: "About a minute", big: true }, { label: "Questions", value: "Two" }, { label: "Project", value: d.project }] },
    { t: "p", text: "Nothing is posted without your OK." },
    { t: "p", text: "Answer in your portal." },
    { t: "button", label: "Share a few words", href: d.link }, { t: "link", href: d.link },
  ], [...signoff(b), ...(d.unsub ? [{ t: "small", text: "Stop emails about notes:", link: { label: "unsubscribe", href: d.unsub } } as Block] : [])], "About a minute · two questions");
}

/** Email 36 (744:1906), to the owner on the keep day: the raw footage wasn't kept (or a paid year ended unrenewed). */
export function ownerFootageEndedMail(b: MailBrand, d: { client: string; project: string; day: string; lapsed: boolean; link: string }): Mail {
  return mk(b, "updates", `Raw footage not kept: ${d.project}`, [
    { t: "eyebrow", text: `Raw footage not kept · ${d.project}` },
    { t: "title", text: d.lapsed ? `${d.client}'s storage year ended without renewal. Today is ${keepShort(d.day)}.` : `${d.client} didn't keep their raw footage. Today is ${keepShort(d.day)}.` },
    { t: "p", text: "Delete it or move it to cold storage when you're ready. The portal never deletes files itself." },
    { t: "button", label: "Open the project", href: d.link },
  ], [{ t: "small", text: "Sent to you on the keep date · WranglerPortal ·", link: { label: "Email settings", href: `${SITE()}/settings/notifications` } }], `${d.client} · ${d.project}`);
}

/** To the owner (no frame: the owner-alert layout): a client pressed Keep it, or next year's invoice is drafted (D140). */
export function ownerFootageMail(b: MailBrand, d: { what: "kept" | "renewal"; who: string; project: string; priceCents: number; until: string | null; link: string }): Mail {
  const kept = d.what === "kept";
  return mk(b, "updates", kept ? `${d.who} is keeping their raw footage: ${d.project}` : `Next year's storage invoice is ready: ${d.project}`, [
    { t: "eyebrow", text: kept ? `${d.who} is keeping their raw footage` : "Raw footage storage renews soon" },
    { t: "title", text: `${d.project} · ${perYear(d.priceCents)}` },
    { t: "p", text: kept ? `A ${usd(d.priceCents)} invoice draft is in Payments for you to check and send. It covers a year from the day it's paid, and that date becomes the yearly renewal date.` : `A ${usd(d.priceCents)} invoice draft for the next year is in Payments. The paid year runs until ${keepDay(d.until!)}. Send it, or stop storing on the project's Delivery tab.` },
    { t: "button", label: "Open the project", href: d.link },
  ], ownerFoot(kept ? "a client keeps their raw footage" : "a storage year is about to renew"), `${d.project} · ${perYear(d.priceCents)}`);
}

/** To the owner when a client sends a testimonial (no frame: the owner-alert layout). */
export function ownerTestimonialMail(b: MailBrand, d: { who: string; company: string | null; project: string; working: string; film: string; permission: boolean; link: string }): Mail {
  const q = (s: string) => (s.length > 220 ? `“${s.slice(0, 218).trimEnd()}…”` : `“${s}”`);
  return mk(b, "updates", `${d.who} sent a few words: ${d.project}`, [
    { t: "eyebrow", text: `${d.who}${d.company ? ` · ${d.company}` : ""} sent a few words` },
    { t: "title", text: d.project },
    ...(d.working ? [{ t: "p", text: q(d.working) } as Block] : []),
    ...(d.film ? [{ t: "p", text: q(d.film) } as Block] : []),
    { t: "p", text: d.permission ? "They said you can use their words and name." : "Private: they didn't give permission to use it publicly.", tone: "muted" },
    { t: "button", label: "Open Testimonials", href: d.link },
  ], ownerFoot("a client sends a testimonial"), `${d.who} · ${d.project}`);
}

/** To the owner (no frame: the owner-alert layout of 36): Keep it was pressed but the invoice isn't paid (review M3), or a
 *  storage invoice was paid after the footage ended, was stopped or was deleted (review H1). */
export function ownerFootageAlertMail(b: MailBrand, d: { what: "unpaid" | "paidLate"; client: string; project: string; number: string | null; link: string }): Mail {
  const unpaid = d.what === "unpaid";
  return mk(b, "updates", unpaid ? `Raw footage storage not paid: ${d.project}` : `A storage invoice was paid late: ${d.project}`, [
    { t: "eyebrow", text: `${unpaid ? "Storage not paid" : "Paid late"} · ${d.project}` },
    { t: "title", text: unpaid ? `${d.client} pressed Keep it, but the storage invoice${d.number ? ` ${d.number}` : ""} isn't paid and the keep date has passed.` : `${d.client} paid a storage invoice after their raw footage stopped being kept.` },
    { t: "p", text: unpaid ? "The footage is still marked as kept. Remind them, or void the invoice: then it's treated as not kept and you get the usual reminder." : "Nothing changed by itself. On the project's Delivery tab, keep it for a year from the day they paid, or refund the payment in Stripe." },
    { t: "button", label: "Open the project", href: d.link },
  ], [{ t: "small", text: "Sent to you about raw footage · WranglerPortal ·", link: { label: "Email settings", href: `${SITE()}/settings/notifications` } }], `${d.client} · ${d.project}`);
}

// ---------- Phase 5b step 3 (Nov 3): call sheets (emails 40 and 42; 41, the guest's, is step 4) ----------

/** Email 40 · Call sheet · crew and client (768:6432). A reminder (Remind on the Detail page) is the same email, marked. */
export function callSheetMail(b: MailBrand, d: { name: string | null; title: string; date: string; dayLong: string; call: string; where: string; from: string; message?: string | null; reminder?: boolean; link: string }): Mail {
  return mk(b, "updates", `${d.reminder ? "Reminder: c" : "C"}all sheet for ${d.dayLong}: ${d.title}`, [
    hi(d.name),
    { t: "p", text: `${d.reminder ? "A reminder: here’s" : "Here’s"} the call sheet for ${d.dayLong}: ${d.title}.` },
    { t: "sums", rows: [...(d.call ? [{ label: "Call", value: d.call, big: true }] : []), ...(d.where ? [{ label: "Where", value: d.where }] : []), { label: "From", value: d.from }] },
    ...(d.message ? [{ t: "p", text: d.message } as Block] : []),
    { t: "p", text: "Read it in WranglerPortal on your phone or computer. Changes show up as soon as they’re sent.", tone: "muted" },
    { t: "p", text: "You’ll get another email if the sheet is updated." },
    { t: "button", label: "Open the call sheet", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), `${d.call ? `${d.call} call · ` : ""}${d.where || d.title}`);
}

/** Email 42 · Call sheet · updated (768:6484). */
export function callSheetUpdateMail(b: MailBrand, d: { name: string | null; title: string; dayLong: string; changed: string; call: string; was: string | null; from: string; message?: string | null; link: string }): Mail {
  const same = !d.was || d.was === d.call;
  return mk(b, "updates", `Call sheet updated for ${d.dayLong}: ${d.title}`, [
    hi(d.name),
    { t: "p", text: `The call sheet for ${d.dayLong} was updated.` },
    { t: "sums", rows: [{ label: "What changed", value: d.changed, big: true }, ...(d.call ? [{ label: "Your call", value: same ? `${d.call} (same)` : `${d.call} (was ${d.was})` }] : []), { label: "From", value: d.from }] },
    ...(d.message ? [{ t: "p", text: d.message } as Block] : []),
    { t: "p", text: "Open it to see the new sheet.", tone: "muted" },
    ...(same ? [{ t: "p", text: "Nothing else changed for you." } as Block] : []),
    { t: "button", label: "Open the call sheet", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), d.changed);
}

/** Email 41 · Call sheet · guest (768:6458): a guest's link to the sheet, signed into with a code (D127). Sent on Send
 *  and Remind; a guest it already went to gets email 42 for an update, with the same link. */
export function guestCallSheetMail(b: MailBrand, d: { name: string | null; title: string; dayLong: string; call: string; where: string; from: string; message?: string | null; reminder?: boolean; link: string }): Mail {
  return mk(b, "updates", `${d.reminder ? "Reminder: c" : "C"}all sheet for ${d.dayLong}: ${d.title}`, [
    hi(d.name),
    { t: "p", text: `${d.reminder ? "A reminder: " : ""}${b.name} added you to the call sheet for ${d.dayLong}.` },
    { t: "sums", rows: [...(d.call ? [{ label: "Your call", value: d.call, big: true }] : []), ...(d.where ? [{ label: "Where", value: d.where }] : []), { label: "From", value: d.from }] },
    ...(d.message ? [{ t: "p", text: d.message } as Block] : []),
    { t: "p", text: "Open the link to read the whole sheet. You sign in with a 6-digit code we email you. No account needed." },
    { t: "p", text: "Your access ends the day after the shoot, or sooner if the project is closed, the shoot is cancelled or your access is ended." },
    { t: "button", label: "Open the call sheet", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), `${d.call ? `${d.call} call · ` : ""}${d.where || d.title}`);
}

// ---------- Phase 5d step 1: booking calls (emails 43, 52–56; S5 · Phase 5d "Call notice emails") ----------
/** "Thu, Nov 5 · 10:00 – 10:30 AM (Central Time)" in a time zone. */
export function callWhen(start: number, end: number, tz: string): string {
  let zone = tz;
  try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); } catch { zone = "America/Chicago"; }
  const day = new Date(start).toLocaleDateString("en-US", { timeZone: zone, weekday: "short", month: "short", day: "numeric" });
  const t = (ms: number, ap: boolean) => new Date(ms).toLocaleTimeString("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" }).replace(ap ? /$^/ : / ?[AP]M$/, "");
  const sameHalf = t(start, true).slice(-2) === t(end, true).slice(-2);
  const name = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longGeneric" }).formatToParts(new Date(start)).find((p) => p.type === "timeZoneName")?.value ?? zone;
  return `${day} · ${sameHalf ? t(start, false) : t(start, true)} – ${t(end, true)} (${name})`;
}
const minutes = (start: number, end: number) => `${Math.round((end - start) / 60_000)} minutes`;
const withWho = (b: MailBrand) => (b.ownerName ? `${b.ownerName}, ${b.name}` : b.name);

/** 43 · to the lead: booked (and the same layout again after a reschedule is 56). */
export function callBookedMail(b: MailBrand, d: { name: string; start: number; end: number; tz: string; meet: string | null; invite?: boolean; link: string }): Mail {
  const len = Math.round((d.end - d.start) / 60_000);
  return mk(b, "updates", `Your call with ${b.name} is booked`, [
    hello(d.name),
    { t: "p", text: `Your ${len}-minute call with ${b.name} is booked.` },
    { t: "sums", rows: [{ label: "When", value: callWhen(d.start, d.end, d.tz), big: true }, { label: "Length", value: minutes(d.start, d.end) }, { label: "With", value: withWho(b) }, ...(d.meet ? [{ label: "Video", value: "Google Meet" }] : [])] },
    ...(d.meet ? [{ t: "p", text: `Join on Google Meet: ${d.meet}` } as Block] : d.invite ? [{ t: "p", text: "The details are in the calendar invite.", tone: "muted" } as Block] : [{ t: "p", text: `${b.name} will send you the details for joining.`, tone: "muted" } as Block]),
    { t: "p", text: "Need another time? You can move or cancel it from this link." },
    { t: "button", label: "Reschedule or cancel", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), callWhen(d.start, d.end, d.tz));
}
/** 56 · to the lead: moved. */
export function callMovedMail(b: MailBrand, d: { name: string; start: number; end: number; wasStart: number; wasEnd: number; tz: string; meet: string | null; link: string }): Mail {
  return mk(b, "updates", `Your call with ${b.name} is moved`, [
    hello(d.name),
    { t: "p", text: `Your call with ${b.name} is now at a new time.` },
    { t: "sums", rows: [{ label: "When", value: callWhen(d.start, d.end, d.tz), big: true }, { label: "Was", value: callWhen(d.wasStart, d.wasEnd, d.tz) }, { label: "With", value: withWho(b) }, ...(d.meet ? [{ label: "Video", value: "Google Meet" }] : [])] },
    ...(d.meet ? [{ t: "p", text: `Join on Google Meet: ${d.meet}` } as Block] : []),
    { t: "button", label: "Reschedule or cancel", href: d.link }, { t: "link", href: d.link },
  ], signoff(b), callWhen(d.start, d.end, d.tz));
}
/** 55 · to the lead: cancelled. */
export function callCancelledMail(b: MailBrand, d: { name: string; start: number; end: number; tz: string; bookLink: string }): Mail {
  return mk(b, "updates", `Your call with ${b.name} is cancelled`, [
    hello(d.name),
    { t: "p", text: `Your call with ${b.name} on ${callWhen(d.start, d.end, d.tz)} is cancelled. It's off the calendar.` },
    { t: "p", text: "Want to talk after all? Pick another time." },
    { t: "button", label: "Book another time", href: d.bookLink },
  ], signoff(b), "Cancelled");
}
/** 52, 53, 54 · to the owner: a lead booked, cancelled or moved a call. */
export function ownerCallMail(b: MailBrand, d: { kind: "booked" | "cancelled" | "moved"; who: string; email: string; start: number; end: number; wasStart?: number; wasEnd?: number; note: string | null; onCalendar?: boolean; link: string }): Mail {
  const tz = "America/Chicago";
  const head = d.kind === "booked" ? `${d.who} booked a call` : d.kind === "cancelled" ? `${d.who} cancelled their call` : `${d.who} moved their call`;
  return mk(b, "updates", `${head}: ${callWhen(d.start, d.end, tz).split(" (")[0]}`, [
    { t: "eyebrow", text: head },
    { t: "title", text: callWhen(d.start, d.end, tz) },
    ...(d.kind === "moved" && d.wasStart && d.wasEnd ? [{ t: "p", text: `Was ${callWhen(d.wasStart, d.wasEnd, tz)}.`, tone: "muted" } as Block] : []),
    { t: "p", text: d.kind === "cancelled" ? "It's off your calendar." : d.onCalendar === false ? "It didn't reach your Google Calendar. Check Settings › Calendar, and send them the details yourself." : "It's on your calendar with a Google Meet link." },
    ...(d.note ? [{ t: "box", text: `Their note: ${d.note}` } as Block] : []),
    { t: "p", text: `${d.who} · ${d.email}`, tone: "muted" },
    { t: "button", label: "Open the lead", href: d.link },
  ], ownerFoot("a lead books, moves or cancels a call"), `${d.who} · ${callWhen(d.start, d.end, tz)}`);
}

// ---------- Phase 5d step 2: Messages (emails 44 to the client or lead, 45 to the owner) ----------
const snippet = (t: string) => (t.length > 400 ? `${t.slice(0, 400).trim()}…` : t);
/** 44 · a message from the business. */
export function messageMail(b: MailBrand, d: { name: string | null; sender: string; about: string; text: string; files: number; more: number; link: string; lead: boolean }): Mail {
  const about = d.about ? ` about ${d.about}` : ""; // a lead's email names no project (review M2)
  return mk(b, "updates", `${first(d.sender) || d.sender} sent you a message${about}`, [
    hello(d.name),
    { t: "p", text: `${d.sender} sent you a message${about}.` },
    { t: "quote", rows: [{ who: d.sender, text: snippet(d.text) || (d.files ? `${d.files} ${d.files === 1 ? "file" : "files"}` : "") }] },
    ...(d.more > 0 ? [{ t: "p", text: `And ${d.more} more ${d.more === 1 ? "message" : "messages"}.`, tone: "muted" } as Block] : []),
    { t: "button", label: "Read and reply", href: d.link },
    ...(d.lead ? [{ t: "p", text: "No login needed: the link opens your conversation.", tone: "muted" } as Block] : []),
  ], d.lead ? signoff(b) : [...signoff(b), { t: "small", text: "You can switch these emails off in your portal's Settings › Notifications." }], snippet(d.text).slice(0, 90));
}
/** 45 · to the owner: a client or lead wrote. */
export function ownerMessageMail(b: MailBrand, d: { who: string; about: string; text: string; files: number; more: number; link: string }): Mail {
  return mk(b, "updates", `${d.who} sent a message about ${d.about}`, [
    { t: "eyebrow", text: `${d.who} sent a message` },
    { t: "title", text: d.about },
    { t: "quote", rows: [{ who: d.who, text: snippet(d.text) || (d.files ? `${d.files} ${d.files === 1 ? "file" : "files"}` : "") }] },
    ...(d.more > 0 ? [{ t: "p", text: `And ${d.more} more ${d.more === 1 ? "message" : "messages"}.`, tone: "muted" } as Block] : []),
    { t: "button", label: "Read and reply", href: d.link },
  ], ownerFoot("a client or lead sends you a message"), snippet(d.text).slice(0, 90));
}

/** Channels, phase 3: someone named them, wrote to them directly, or a client wrote (the owner, the team, crew). */
export function channelMail(b: MailBrand, d: { line: string; sender: string; text: string; files: number; more: number; link: string }): Mail {
  return mk(b, "updates", d.line, [
    { t: "eyebrow", text: d.line },
    { t: "quote", rows: [{ who: d.sender, text: snippet(d.text) || (d.files ? `${d.files} ${d.files === 1 ? "file" : "files"}` : "") }] },
    ...(d.more > 0 ? [{ t: "p", text: `And ${d.more} more ${d.more === 1 ? "message" : "messages"}.`, tone: "muted" } as Block] : []),
    { t: "button", label: "Read and reply", href: d.link },
  ], [{ t: "small", text: `Answer in Messages: a reply to this email goes to ${b.name}, not to the conversation.` }, ...ownerFoot("someone names you or writes to you in Messages")], snippet(d.text).slice(0, 90));
}

/** Booking calls (Heston, Nov 4, 21:57): the 6-digit code that confirms a lead's email before their time is booked. */
export function callCodeMail(b: MailBrand, d: { code: string; minutes: number; when: string }): Mail {
  return mk(b, "updates", `${d.code} is your code to book with ${b.name}`, [
    { t: "p", text: `To book your call with ${b.name} (${d.when}), enter this code on the booking page:` },
    { t: "code", code: d.code },
    { t: "p", text: `It works for ${d.minutes} minutes. Your time is held until then.` },
    { t: "small", text: "If you didn't try to book a call, ignore this email. Nothing is booked without the code." },
  ], [{ t: "small", text: `${b.name} · sent through WranglerPortal` }], `It works for ${d.minutes} minutes.`);
}

// ---------- 39: a client asks to add someone (Phase 7, frame 753:2144), to the owner ----------
export function clientAddRequestMail(b: MailBrand, d: { by: string; name: string | null; email: string; company: string; link: string }): Mail {
  const who = d.name || d.email;
  return mk(b, "updates", `${d.by} wants to add ${who}`, [
    { t: "p", text: `${d.company} · ${d.name ? `${d.name} · ` : ""}${d.email}` },
    { t: "p", text: `They'll see everything ${first(d.by) || d.by} sees for ${d.company}. Approve to send their invite; nothing reaches them until you do.` },
    { t: "button", label: "Approve or decline", href: d.link }, { t: "link", href: d.link },
  ], [{ t: "small", text: "Sent to you when a client adds someone · WranglerPortal" }], `${d.by} wants to add ${who} to ${d.company}.`);
}

// ---------- 38: a business invite (Phase 7, frame 753:2117), from WranglerPortal ----------
/** MT4 step 4: the code for Create account. */
export function newAccountCodeMail(b: MailBrand, d: { code: string; minutes: number }): Mail {
  return mk(b, "review", `${d.code} is your WranglerPortal code`, [
    { t: "p", text: "Your code to create your WranglerPortal account is" }, { t: "code", code: d.code },
    { t: "p", text: `It works for ${d.minutes} minutes. Enter it on the page where you were creating your account.` },
    { t: "small", text: "If you didn't ask for it, ignore this email. Nothing is made without the code." },
  ], [{ t: "small", text: `WranglerPortal · ${SITE_HOST()}` }], `It works for ${d.minutes} minutes.`);
}
/** MT4-D4 (its words are frame 854:12185's): Create account was used with an email that already has a login. The page says
 *  "Check your email" either way, so only the address's owner learns it. */
export function haveLoginMail(b: MailBrand, d: { email: string; link: string; resetLink: string }): Mail {
  return mk(b, "review", "You already have a WranglerPortal login", [
    { t: "p", text: "Hello," },
    { t: "p", text: `Someone used ${d.email} to create a WranglerPortal account. This email already has one, so nothing was made.` },
    { t: "p", text: "Sign in with your password. To add another business, open the business menu once you're in and choose Start a business." },
    { t: "button", label: "Sign in", href: d.link },
    { t: "small", text: "Forgot your password?", link: { label: "Reset it", href: d.resetLink } },
    { t: "small", text: "If this wasn't you, ignore this email." },
  ], [{ t: "small", text: `WranglerPortal · ${SITE_HOST()}` }], "This email already has a login. Sign in instead.");
}
/** Email 57 (854:12268), to the platform's own address: someone asked for an invite. */
export function accessRequestMail(b: MailBrand, d: { name: string; business: string; does: string | null; email: string; website: string | null; about: string | null; link: string }): Mail {
  return mk(b, "review", `${d.name} asked for an invite`, [
    { t: "p", text: "Hi Heston," },
    { t: "p", text: `${d.name} asked for an invite to WranglerPortal.` },
    { t: "sums", rows: [{ label: "Business", value: d.business }, ...(d.does ? [{ label: "Does", value: d.does }] : []), { label: "Email", value: d.email }, ...(d.website ? [{ label: "Website", value: d.website }] : [])] },
    ...(d.about ? [{ t: "p" as const, text: `“${d.about}”`, tone: "muted" as const }] : []),
    { t: "p", text: "Nothing is sent to them until you press Invite." },
    { t: "button", label: "Review the request", href: d.link }, { t: "link", href: d.link },
  ], [{ t: "small", text: "— WranglerPortal" }], `${d.business} would like an invite.`);
}
export function businessInviteMail(b: MailBrand, d: { business: string; note: string | null; link: string; until: string }): Mail {
  return mk(b, "review", `Heston Hill invited ${d.business} to WranglerPortal`, [
    { t: "p", text: "Hello," },
    { t: "p", text: `Heston Hill invited ${d.business} to WranglerPortal.` },
    ...(d.note ? [{ t: "p" as const, text: d.note }] : []),
    { t: "sums", rows: [{ label: "Price", value: "Free in beta" }, { label: "Setup", value: "About 15 minutes" }, { label: "Includes", value: "Review · Docs · Payments · Proposals" }] },
    { t: "p", text: "Free while WranglerPortal is in beta. Before paid plans start, you choose a plan or export your data.", tone: "muted" },
    { t: "p", text: "A client portal and back office in your own look." },
    { t: "p", text: `The first time, you'll create your account: a password, then a six-digit code we send once to confirm your email. The link works until ${d.until}.` },
    { t: "button", label: "Set up my business", href: d.link }, { t: "link", href: d.link },
  ], [{ t: "small", text: "— Heston Hill, WranglerPortal" }, { t: "small", text: `WranglerPortal, run by Hill Creative LLC${b.privacyUrl ? ` · Privacy policy: ${b.privacyUrl}` : ""}` }], `Free while WranglerPortal is in beta. The link works until ${d.until}.`);
}

// ---------- WP for Mac (Dec 22, Figma DL1 "Email · Your WP for Mac invite"), from WranglerPortal ----------
/** `kind`: "invite" is the platform admin's (`business` when it also sets up a new business); "link" is what someone who
 *  opened the page on a phone sends to themselves. */
export function macDownloadMail(b: MailBrand, d: { kind: "invite" | "link"; name: string | null; have: boolean; business: string | null; note: string | null; link: string; until: string | null }): Mail {
  const invite = d.kind === "invite";
  return mk(b, "review", invite ? "Heston Hill invited you to WP for Mac" : "Your link to WP for Mac", [
    hello(d.name),
    { t: "p", text: invite ? "Heston Hill invited you to use WP on your Mac. Your projects get their own window, with alerts and downloads saved straight to your computer." : "Here's the link to download WP for Mac. Open it on the Mac you'll use WP on." },
    ...(d.note ? [{ t: "p" as const, text: `“${d.note}”` }] : []),
    ...(d.business ? [{ t: "p" as const, text: `The invite also sets up WP for ${d.business}. Free while in beta. Before paid plans start, you choose a plan or export your data.` }] : []),
    ...(invite ? [{ t: "p" as const, text: d.have ? "Sign in with the account you already have, then download it." : "The first time, you'll create your account: a password, then a six-digit code we send once to confirm your email." }] : []),
    { t: "button", label: "Get WP for Mac", href: d.link }, { t: "link", href: d.link },
    { t: "p", text: `Open this on your Mac.${invite ? ` The link is for this email address only${d.until ? ` and works until ${d.until}` : ""}.` : ""}`, tone: "muted" },
  ], [{ t: "small", text: `WranglerPortal, run by Hill Creative LLC · Privacy policy: ${PRODUCT_SITE()}/privacy/` }], invite ? "Your projects in their own window on your Mac." : "Open it on your Mac.");
}

// ---------- 46: team invite (Phase 5e, frame 816:12391) ----------
export function teamInviteMail(b: MailBrand, d: { invitedBy: string; role: string; until: string; link: string; have?: boolean }): Mail {
  return mk(b, "review", `${d.invitedBy} invited you to join ${b.name} on the portal`, [
    { t: "p", text: `${d.invitedBy} invited you to join ${b.name} on the portal. The link works until ${d.until}.` },
    { t: "sums", rows: [{ label: "Business", value: b.name }, { label: "Your role", value: d.role }, { label: "Invited by", value: d.invitedBy }] },
    { t: "p", text: d.have ? "You already have a WranglerPortal login with this email. Open the link, sign in and press Join. It's added to your login, separate from the other businesses you're in." : "The first time, you'll create your account: a password, then a six-digit code we send once to confirm your email. After that, you sign in with your email and password." },
    { t: "button", label: "Join the team", href: d.link }, { t: "link", href: d.link },
  ], clientFooter(b), `The link works until ${d.until}.`);
}

// ---------- 47, 50, 51 and the new-address code: security (Phase 5e step 2, frames 819:14153, 842:10984) ----------
const SECURITY_LINK = () => `${SITE()}/settings/security`;
/** 47 · a sign-in from a device not seen before (owner and team). The frame's "Near" line is left out: the portal doesn't see where a sign-in comes from. */
export function newDeviceMail(b: MailBrand, d: { name: string | null; when: string; device: string; silent?: "live" | "ended" }): Mail {
  return mk(b, "review", "New sign-in to your portal", [
    hi(d.name),
    // Dec 17 (Fable review): a sign-in that never said which device it is (security.silentClaim).
    { t: "p", text: d.silent ? "Someone just signed in to your portal, and the device didn't say which it is." : "Your portal was just opened from a device we have not seen before." },
    { t: "sums", rows: [{ label: "When", value: d.when }, { label: "Device", value: d.device }] },
    { t: "p", text: "If this was you, there is nothing to do.", tone: "muted" },
    { t: "p", text: d.silent === "ended" ? "That sign-in has already ended. If it was not you, change your password." : "If it was not, sign that device out in Settings › Security and change your password." },
    { t: "button", label: "Review sign-ins", href: SECURITY_LINK() }, { t: "link", href: SECURITY_LINK() },
  ], [{ t: "small", text: "— Wrangler Portal" }]);
}
/** 50 · to the OLD address after an email change. The frame said "reset your password", which the old address can no longer do; replying reaches support instead. */
export function emailChangedMail(b: MailBrand, d: { name: string | null; when: string; old: string; next: string }): Mail {
  return mk(b, "review", "The email you sign in with was changed", [
    hi(d.name),
    { t: "p", text: "The email address you sign in with was just changed." },
    { t: "sums", rows: [{ label: "When", value: d.when }, { label: "Old email", value: d.old }, { label: "New email", value: d.next }] },
    { t: "p", text: "If you did this, there is nothing to do. From now on, sign in with the new address.", tone: "muted" },
    { t: "p", text: "If you did not, reply to this email right away and we'll lock the account." },
  ], [{ t: "small", text: "— Wrangler Portal" }]);
}
/** 51 · your password was changed. */
export function passwordChangedMail(b: MailBrand, d: { name: string | null; when: string; resetLink: string }): Mail {
  return mk(b, "review", "Your portal password was changed", [
    hi(d.name),
    { t: "p", text: "The password for your portal account was just changed. Any other devices were signed out." },
    { t: "sums", rows: [{ label: "When", value: d.when }] },
    { t: "p", text: "If you did this, there is nothing to do.", tone: "muted" },
    { t: "p", text: "If you did not, reset your password right away." },
    { t: "button", label: "Reset your password", href: d.resetLink }, { t: "link", href: d.resetLink },
  ], [{ t: "small", text: "— Wrangler Portal" }]);
}
/** Two-step sign-in (Dec 22): something about how they sign in changed, or five wrong codes. */
export function stepChangedMail(b: MailBrand, d: { name: string | null; did: string; when: string; resetLink: string }): Mail {
  const line = d.did.replace("their ", "your ").replace(/^./, (c) => c.toUpperCase());
  return mk(b, "review", "Two-step sign-in on your account", [
    hi(d.name),
    { t: "p", text: "This just happened on your WranglerPortal account:" },
    { t: "sums", rows: [{ label: "What", value: line }, { label: "When", value: d.when }] },
    { t: "p", text: "If this was you, or someone you asked, there is nothing to do.", tone: "muted" },
    { t: "p", text: "If it was not, someone may know your password. Choose a new one right away, then check your devices in Settings › Security." },
    { t: "button", label: "Reset your password", href: d.resetLink }, { t: "link", href: d.resetLink },
  ], [{ t: "small", text: "— WranglerPortal" }]);
}
/** The admin was asked to reset it: a day's wait, and the link that stops it. */
export function stepResetMail(b: MailBrand, d: { name: string | null; when: string; link: string }): Mail {
  return mk(b, "review", "Did you ask us to reset your two-step sign-in?", [
    hi(d.name),
    { t: "p", text: "Someone asked WP support to reset two-step sign-in on your account, because they lost the phone or codes they sign in with." },
    { t: "sums", rows: [{ label: "It resets", value: d.when }] },
    { t: "p", text: "If this was you, there is nothing to do. After that time, sign in with your password and set it up again.", tone: "muted" },
    { t: "p", text: "If it was not you, stop it now. Then choose a new password." },
    { t: "button", label: "Stop the reset", href: d.link }, { t: "link", href: d.link },
  ], [{ t: "small", text: "— WranglerPortal" }]);
}
/** Email 48 (Phase 5e step 6): the owner's export is ready. A link to Settings › Your data, where they sign in to download. */
export function exportReadyMail(b: MailBrand, d: { name: string | null; business: string; made: string; size: string; until: string; link: string }): Mail {
  return mk(b, "review", `Your ${d.business} export is ready`, [
    hi(d.name),
    { t: "p", text: `The export of your ${d.business} records is ready.` },
    { t: "sums", rows: [{ label: "Made", value: d.made }, { label: "Size", value: d.size }, { label: "Link works until", value: d.until }] },
    { t: "p", text: "It holds your records and links to your files. The files themselves stay in Dropbox." },
    { t: "p", text: "Sign in to download it.", tone: "muted" },
    { t: "button", label: "Download the export", href: d.link }, { t: "link", href: d.link },
  ], [{ t: "small", text: "— Wrangler Portal" }]);
}
/** Email 49 (Phase 5e step 6): deletion scheduled; and, in the same layout, the reminder a week before (approved Nov 6). */
export function deletionMail(b: MailBrand, d: { name: string | null; business: string; askedBy: string; on: string; link: string; reminder?: boolean }): Mail {
  return mk(b, "review", d.reminder ? `${d.business} will be deleted on ${d.on}` : `${d.business} is scheduled for deletion`, [
    hi(d.name),
    { t: "p", text: d.reminder ? `${d.business} will be deleted from the portal in a week.` : `You asked to delete ${d.business} from the portal.` },
    { t: "sums", rows: [{ label: "Business", value: d.business }, { label: "Asked by", value: d.askedBy }, { label: "Deleted on", value: d.on }] },
    { t: "p", text: "Your records and the files kept in the portal (such as W-9s) are deleted. Files in your Dropbox stay where they are." },
    { t: "p", text: "Changed your mind? Cancel the deletion before then." },
    { t: "button", label: "Cancel the deletion", href: d.link }, { t: "link", href: d.link },
  ], [{ t: "small", text: "— Wrangler Portal" }]);
}
/** Delete my account (Dec 16): the confirmation, to the person only, from WranglerPortal (the login spanned businesses). */
export function accountDeletedMail(b: MailBrand, d: { email: string; on: string; label: string; businesses: string[] }): Mail {
  const rows = [{ label: "Account", value: d.email }, { label: "Deleted on", value: d.on }, ...(d.businesses.length ? [{ label: "Removed from", value: d.businesses.join(", ") }] : [])];
  return mk(b, "review", "Your WranglerPortal account is deleted", [
    { t: "p", text: "Your WranglerPortal account is deleted. You're signed out on every device, and this email can't sign in any more." },
    { t: "sums", rows },
    { t: "p", text: `What you wrote (notes, replies, messages) stays with each business, shown as "${d.label}". Signed documents, invoices and each business's own contact details for you stay with that business.` },
    { t: "p", text: "Deleting your account doesn't cancel a contract or a bill." },
    { t: "p", text: "Want to come back? Ask the business to invite you again." },
    { t: "small", text: "Didn't do this? Reply to this email and we'll look into it." },
  ], [{ t: "small", text: `WranglerPortal · ${SITE_HOST()}` }], "You're signed out on every device.");
}
/** The 6-digit code that proves it's them, before they set up Face ID or a passkey for a second step (secondStep.ts). */
export function secondStepMail(b: MailBrand, d: { code: string; minutes: number }): Mail {
  return mk(b, "review", "Your code to confirm it's you", [ // not the code itself: a subject shows on a locked phone
    { t: "p", text: "Enter this code in WranglerPortal to confirm it's you:" }, { t: "code", code: d.code },
    { t: "p", text: `It works for ${d.minutes} minutes. Don't share it with anyone.` },
    { t: "small", text: "If you didn't ask for this, someone may be signed in as you. Change your password in WranglerPortal." },
  ], [{ t: "small", text: `WranglerPortal · ${SITE_HOST()}` }], `It works for ${d.minutes} minutes.`);
}
/** The 6-digit code that confirms a new email address (Change email, step 2). */
export function newEmailCodeMail(b: MailBrand, d: { code: string; minutes: number }): Mail {
  return mk(b, "review", `${d.code} is your code to confirm your new email`, [
    { t: "p", text: "Enter this code to make this your new sign-in email:" }, { t: "code", code: d.code },
    { t: "p", text: `It works for ${d.minutes} minutes.` },
    { t: "small", text: "If you didn't ask for this, ignore this email. Nothing changes without the code." },
  ], [{ t: "small", text: `WranglerPortal · ${SITE_HOST()}` }], `It works for ${d.minutes} minutes.`);
}
