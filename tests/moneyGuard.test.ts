// C-197 (Heston, Dec 28 and 30): the lock on "it can't send contracts, invoices or other money stuff", on its own.
//   MG1 every kind of money link is spotted, however it's written
//   MG2 ordinary text, other websites and email addresses are left alone
//   MG3 split, nested and hidden links; files that could be a contract
//   MG4 every job the site schedules is classed: reaches nobody, reaches someone, or money (never through the connector)
//   MG5 every kind of email the site logs about money is refused by its name
//   MG6 every business table is classed: read for money links when it's sent or shared, or holding none of its own words
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { moneyLinkIn, moneyLinkInAny, paperIn } from "../convex/lib/moneyGuard";
import { HAS_WORDS, JOB_KNOWN, MONEY_JOBS, MONEY_MAIL, NO_WORDS } from "../convex/lib/siteGuard";
import { BUSINESS_TABLES } from "../convex/lib/tenancy";

const T = "Ab3dEf6hIj9kLm2nOp5q";
const was = { ...process.env };
beforeEach(() => { process.env.SITE_URL = "https://app.wranglerportal.com"; process.env.SIGN_SITE_URL = "https://sign.wranglerportal.com"; });
afterEach(() => { process.env = { ...was }; });

describe("money links", () => {
  test("MG1 each kind is spotted, however it's written", () => {
    const yes: string[] = [
      `https://app.wranglerportal.com/i/${T}`, `app.wranglerportal.com/i/${T}`, `Pay here: HTTPS://APP.WRANGLERPORTAL.COM/i/${T}?x=1`, `https://app.wranglerportal.com/q/${T}`, `https://app.wranglerportal.com/p/${T}.`,
      `https://app.wranglerportal.com/sub/${T}`, `https://sign.wranglerportal.com/x/${T}`, `https://app.wranglerportal.com/x/c/${T}`, `https://preview.wranglerportal.com/i/${T}`, `/i/${T}`, `see (/q/${T})`,
      `https://app.wranglerportal.com//i//${T}`, `https://app.wranglerportal.com/%69/${T}`, `https%3A%2F%2Fapp.wranglerportal.com%2Fi%2F${T}`, `https://app.wranglerportal.com&#47;i&#47;${T}`, `https://app.wranglerportal\u200b.com/i/${T}`,
      `https:\\\\app.wranglerportal.com\\i\\${T}`, `https://app。wranglerportal。com/i/${T}`, `https://ａｐｐ.wranglerportal.com/i/${T}`, "https://app.wranglerportal.com/sign/d/abc", "https://app.wranglerportal.com/payments/invoices/x",
      `<a href="https://app.wranglerportal.com/i/${T}">your bill</a>`, `[your bill](https://app.wranglerportal.com/i/${T})`,
      "https://invoice.stripe.com/i/acct_1/live", "https://buy.stripe.com/abc", "paypal.me/wrangler", "https://www.paypal.com/invoice/p/#X", "https://venmo.com/u/x", "https://cash.app/$x", "https://app.pandadoc.com/d/1", "https://na3.docusign.net/x", "bit.ly/3abc",
      // The review of Dec 30: the ways round it that a browser takes back to the same page.
      `https://app.wranglerportal.com/./i/${T}`, `https://app.wranglerportal.com./i/${T}`, `https://app.wranglerportal.com/a/../i/${T}`, `https://app.wranglerportal.com/%2e/i/${T}`, `https://app.wranglerportal.com/\ti/${T}`, `https://app.wranglerportal.com\n/i/${T}`,
      `./i/${T}`, `../i/${T}`, `[bill](i/${T})`, "https://app.wranglerportal.com/documents", "https://app.wranglerportal.com/docs?tab=to_sign", "https://app.wranglerportal.com/projects/abc?tab=documents",
      "https://happy-otter-1.convex.site/fl/kg2abc/1798644600000/x/Contract.pdf", "https://happy-otter-1.convex.cloud/api/storage/53fX0", "/fl/kg2abc/1798644600000/x/Contract.pdf", "https://www.dropbox.com/scl/fi/abc/Harbor.pdf?rlkey=x", "https://example.com/files/Invoice-1042.pdf", "https://qrco.de/abc",
    ];
    expect(yes.filter((s) => !moneyLinkIn(s))).toEqual([]);
  });
  test("MG1 a moved or preview site's own address counts too", () => {
    process.env.SITE_URL = "https://portal.elsewhere.example";
    expect(moneyLinkIn(`https://portal.elsewhere.example/i/${T}`)).toMatch(/invoice/);
    expect(moneyLinkIn(`https://app.wranglerportal.com/i/${T}`)).toMatch(/invoice/);
  });
  test("MG2 ordinary words, other sites, review links and email addresses pass", () => {
    const no: string[] = [
      "The invoice is on its way and the contract looks good.", "Pay attention to the light at 7.30", `https://app.wranglerportal.com/s/${T}`, "https://app.wranglerportal.com/projects/abc", "https://app.wranglerportal.com/inbox",
      `https://www.instagram.com/p/${T}/`, "https://example.com/i/photo-of-the-day-number-one", "https://otherwise.com/x", "maya@stripe.com", "Email billing@paypal.com about it", "https://vimeo.com/123456789", "1/2 day, 3/4 day", "https://notwise.com",
      "https://maps.google.com/?q=Tulsa", "https://www.dropbox.com/s/abc/file.mov", "and/or", "https://app.wranglerportal.com/projects/abc?tab=videos", "https://example.com/documents", "https://example.com/brand-guide.pdf", "https://www.dropbox.com/scl/fi/abc/Launch.mp4?rlkey=x", "documents/scans", "https://convex.site.example/x", "https://substripe.computer/x", "",
    ];
    expect(no.filter((s) => moneyLinkIn(s))).toEqual([]);
  });
  test("MG3 a link split across bold and plain text, nested, kept as text, or as a key; and files that could be a contract", () => {
    expect(moneyLinkInAny([{ type: "text", text: "https://app.wranglerportal" }, { type: "text", marks: [{ type: "bold" }], text: `.com/i/${T}` }])).toMatch(/invoice/);
    expect(moneyLinkInAny({ a: { b: [{ href: `https://app.wranglerportal.com/q/${T}` }] } })).toMatch(/quote/);
    expect(moneyLinkInAny(JSON.stringify({ doc: [{ text: "x", attrs: { href: "https://buy.stripe.com/abc" } }] }))).toMatch(/payment/);
    expect(moneyLinkInAny({ [`https://app.wranglerportal.com/p/${T}`]: 1 })).toMatch(/proposal/);
    expect(moneyLinkInAny({ text: "Cut 2 is up", n: 4, x: null, y: undefined, z: [true] })).toBeNull();
    expect(paperIn({ files: [{ storageId: "k1", name: "Final invoice.pdf" }] })).toBe("Final invoice.pdf");
    expect(paperIn({ fileId: "k1", contentType: "application/pdf" })).toBe("a document");
    expect(paperIn({ files: [{ storageId: "k1", name: "frame.png", type: "image/png" }] })).toBeNull();
    expect(paperIn({ file: { kind: "dropbox", path: "/Legal/Harbor contract.pdf" } })).toBe("Harbor contract.pdf");
    expect(paperIn({ paths: ["/a/Film.mp4", "/a/Terms.docx"] })).toBe("Terms.docx");
    expect(paperIn({ paths: ["/a/Film.mp4", "/a/Photos.zip"] })).toBeNull();
  });
});

describe("what the site sends on its own", () => {
  const files = fs.readdirSync(path.join(__dirname, "../convex"), { recursive: true }).map(String).filter((f) => f.endsWith(".ts") && !f.startsWith("_generated"));
  const src = files.map((f) => [f, fs.readFileSync(path.join(__dirname, "../convex", f), "utf8")] as const);
  test("MG4 every scheduled job is classed, so a new one can't slip out through the connector unread", () => {
    const jobs = new Map<string, string>();
    for (const [f, s] of src) for (const m of s.matchAll(/scheduler\s*\.\s*run(?:After|At)\(\s*[^;]*?internal\.([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)/g)) jobs.set(`${m[1]}:${m[2]}`, f);
    expect(jobs.size).toBeGreaterThan(120);
    // Left unclassed on purpose, so the connector refuses anything that starts one: sign-in and security, account and
    // business deletion, exports, the bank connection, the platform's own admin, and the site's own alarms. A NEW job
    // failing here: class it in lib/siteGuard.ts (QUIET_JOBS, JOB_NAMES or MONEY_JOBS), or add it here if it's Heston's alone.
    const REFUSED = "accountDeletion:doneMail accountDeletion:step budgetBank:clear budgetBank:forget budgetBank:pull calls:codeMail demo:clearStep demo:expire demo:makeCopy macDownload:mail macDownload:mailSelf platform:mailInvite secondStep:codeMail security:changedMail security:codeMail security:deviceMail security:silentClaim security:silentMail signInLog:clearEnded signInLog:countOne signInLog:moreOthers signInLog:purge signInLog:wrongNoted signup:purge signup:tellAdmin siteWatch:emailFailed siteWatch:jobFailed siteWatch:urgentMail social:tellTrouble twoStep:changedMail twoStep:resetMail twoStep:runReset vendorPortal:mailInvoice wpBilling:closePage wpBilling:endAtStripe wpBilling:sync yourData:buildExport yourData:deleteStep yourData:runDeletion yourData:sendDeletionMail";
    expect([...jobs.keys()].filter((j) => !JOB_KNOWN(j)).sort()).toEqual(REFUSED.split(" "));
  });
  test("MG5 emails about money are refused by the kind they're logged as", () => {
    for (const k of ["quote", "proposal", "invoice", "invoice_reminder", "receipt", "subscription", "vendor-paid", "footage-offer", "signing", "contract"]) expect(MONEY_MAIL.test(k), k).toBe(true);
    for (const k of ["note", "call-sheet", "invite", "share", "new-version"]) expect(MONEY_MAIL.test(k), k).toBe(false);
    for (const j of ["invoicePay:sendInvoiceEmail", "invoiceReminders:sendReminderEmail", "signing:emailInvite", "vendorPayments:mailPaid", "subscriptions:sendStartedEmail"]) expect(MONEY_JOBS.has(j), j).toBe(true);
  });
  test("MG6 every business table is classed, so words or files in a new one can't be shared unread", () => {
    expect(BUSINESS_TABLES.filter((t) => !HAS_WORDS.has(t) && !NO_WORDS.has(t))).toEqual([]);
    expect([...HAS_WORDS].filter((t) => NO_WORDS.has(t))).toEqual([]);
    expect([...HAS_WORDS, ...NO_WORDS].filter((t) => !BUSINESS_TABLES.includes(t))).toEqual([]);
  });
});
