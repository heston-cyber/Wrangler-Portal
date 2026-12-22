// Budget (B2): reading a file downloaded from a bank. Runs in the browser, so the file itself never leaves it: only the
// lines picked to bring in are sent, and the server checks each of those again (convex/budgetImport.ts).
// Kept from an account: its kind and last four digits. Never the full number.
import { NEAR_DAYS, addDays, cleanPayee, daysBetween, isDay } from "./money";

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_IMPORT = 1500; // lines in one go
/** Convex stops a step after one second, and writing a line takes about 5 ms of it (measured Dec 22: 200 lines, 1.0 s). So
 *  lines are written this many at a time, and a file is looked at a stretch of days at a time. */
export const WRITES = 40, STRETCH = 300;
export type FileRow = { day: string; cents: number; text: string; fit?: string; key?: string }; // key: the bank connection's own (lib/plaid.ts)
export type FileAccount = { kind: "checking" | "savings" | "card" | "other"; last4: string | null; rows: FileRow[]; bad: Array<{ line: number; why: string }> };
export type CsvLayout = { header: string[] | null; rows: string[][]; firstLine: number; date: number; amount: number; debit: number; credit: number; text: number[]; type: number; status: number; dayFirst: boolean };
export type Parsed = { ok: true; format: "ofx"; accounts: FileAccount[] } | { ok: true; format: "csv"; layout: CsvLayout } | { ok: false; error: string };

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const p2 = (n: number | string) => String(n).padStart(2, "0");
/** A date as banks write it: 2026-06-12, 6/12/2026, 6/12/26, 12.06.2026, Jun 12, 2026, 12 Jun 2026, 20260612. */
export function readDay(raw: string, dayFirst = false): string | null {
  const s = raw.trim().replace(/[T ]\d{1,2}:\d{2}.*$/, "").trim();
  let m: RegExpExecArray | null, day: string | null = null;
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s))) day = `${m[1]}-${p2(m[2])}-${p2(m[3])}`;
  else if ((m = /^(\d{4})(\d{2})(\d{2})$/.exec(s))) day = `${m[1]}-${m[2]}-${m[3]}`;
  else if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})$/.exec(s))) { const y = m[3].length === 2 ? `20${m[3]}` : m[3]; day = dayFirst ? `${y}-${p2(m[2])}-${p2(m[1])}` : `${y}-${p2(m[1])}-${p2(m[2])}`; }
  else if ((m = /^([A-Za-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})$/.exec(s))) { const i = MONTHS.indexOf(m[1].toLowerCase()); if (i >= 0) day = `${m[3]}-${p2(i + 1)}-${p2(m[2])}`; }
  else if ((m = /^(\d{1,2})[ -]([A-Za-z]{3})[a-z]*\.?[ -](\d{4}|\d{2})$/.exec(s))) { const i = MONTHS.indexOf(m[2].toLowerCase()); if (i >= 0) day = `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${p2(i + 1)}-${p2(m[1])}`; }
  return isDay(day) ? day : null;
}
/** An amount in cents: 1,234.56  -12.00  (12.00)  12.00-  $5  +5.00  12.00 CR. Null when it isn't plainly one. */
export function readCents(raw: string): number | null {
  let s = raw.trim().replace(/[−–]/g, "-").replace(/\u00a0/g, " "), neg = false;
  const tail = /\s*(cr|dr)$/i.exec(s);
  if (tail) { s = s.slice(0, tail.index); neg = tail[1].toLowerCase() === "dr"; }
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/-$/.test(s)) { neg = !neg; s = s.slice(0, -1); }
  s = s.replace(/^([+-]?)\s*(?:US)?\$\s*/i, "$1").replace(/\s*USD$/i, "").trim();
  if (/^-/.test(s)) { neg = !neg; s = s.slice(1); } else s = s.replace(/^\+/, "");
  s = s.replace(/^\$/, "").trim();
  const m = /^(\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d{1,2})0*)?$/.exec(s); // "1.234,56" isn't US money: refused, not guessed
  if (!m || (!m[1] && !m[2])) return null;
  const cents = Number((m[1] ?? "0").replace(/,/g, "")) * 100 + Number((m[2] ?? "").padEnd(2, "0") || 0);
  return Number.isSafeInteger(cents) && cents <= 100_000_000_00 ? (neg && cents ? -cents : cents) : null;
}
const tidy = (s: string) => Array.from(s.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, " ").replace(/\s+/g, " ").trim()).slice(0, 200).join("");

// ---------- OFX, QFX ----------
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const plain = (s: string) => s.replace(/&(?:#(\d{1,6})|([a-z]+));/gi, (w, n: string, k: string) => (n ? String.fromCodePoint(Math.min(+n, 0x10ffff)) : ENT[k.toLowerCase()] ?? w));
const tag = (s: string, name: string) => { const m = new RegExp(`<${name}>([^<\\r\\n]*)`, "i").exec(s); return m ? plain(m[1]).trim() : ""; };
const blocks = (s: string, name: string) => { // OFX 1 may leave closing tags out: a block ends at its close or at the next one
  const parts = s.split(new RegExp(`<${name}>`, "i")).slice(1), end = new RegExp(`</${name}>`, "i");
  return parts.map((x) => x.split(end)[0]);
};
function readOfx(text: string): Parsed {
  const statements = [...blocks(text, "STMTRS").map((b) => ({ b, card: false })), ...blocks(text, "CCSTMTRS").map((b) => ({ b, card: true }))];
  if (!statements.length) return { ok: false, error: "That file has no account in it. Download it again from your bank, as QFX, OFX or CSV." };
  const accounts = statements.map(({ b, card }): FileAccount => {
    const id = tag(b, "ACCTID").replace(/\W/g, ""), type = tag(b, "ACCTTYPE").toUpperCase();
    const a: FileAccount = { kind: card || type === "CREDITLINE" ? "card" : type === "SAVINGS" || type === "MONEYMRKT" ? "savings" : type === "CHECKING" || !type ? "checking" : "other", last4: id.length >= 4 ? id.slice(-4) : null, rows: [], bad: [] };
    const seen = new Set<string>();
    blocks(b, "STMTTRN").forEach((t, i) => {
      const day = readDay(tag(t, "DTPOSTED").slice(0, 8)), cents = readCents(tag(t, "TRNAMT"));
      if (!day || cents === null) { a.bad.push({ line: i + 1, why: !day ? "no date" : "no amount" }); return; }
      if (!cents) return;
      const name = tag(t, "NAME") || tag(t, "PAYEE"), memo = tag(t, "MEMO"), check = tag(t, "CHECKNUM");
      const words = tidy([name || (check ? `Check ${check}` : ""), memo && memo.toLowerCase() !== name.toLowerCase() ? memo : ""].filter(Boolean).join(" ")) || tidy(tag(t, "TRNTYPE")) || "No description";
      const fit = tag(t, "FITID").slice(0, 100);
      // A bank that gives two lines one id is wrong about the id, not about the money: the second keeps its own.
      const key = fit && seen.has(fit) ? `${fit}~${day}~${cents}~${i}` : fit;
      if (fit) seen.add(fit);
      a.rows.push({ day, cents, text: words, ...(key ? { fit: key } : {}) });
    });
    return a;
  });
  return accounts.some((a) => a.rows.length || a.bad.length) ? { ok: true, format: "ofx", accounts } : { ok: false, error: "That file has no transactions in it. Pick a longer range at your bank and download it again." };
}

// ---------- CSV ----------
function splitCsv(text: string, sep: string): string[][] | null {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c; }
    else if (c === '"' && !cell.trim()) { quoted = true; cell = ""; }
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (c !== "\r") cell += c;
  }
  if (quoted) return null; // a quote that never closes: the rest of the file is one cell, so nothing in it can be trusted
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
const H = {
  date: /^(?:(?:transaction|trans\.?|posting|posted|post|effective|value|booking)[ _]*)?date(?:[ _]*(?:posted|of transaction))?$/i, dateBest: /transaction|trans/i,
  amount: /^(?:transaction |net )?amount(?: \(?(?:usd|\$)\)?)?$|^value$|^net$/i, debit: /^(?:debit|debits|withdrawals?|money out|paid out|charges?|debit amount|amount debit|withdrawal amount|outflow)(?: \(?(?:usd|\$)\)?)?$/i,
  credit: /^(?:credit|credits|deposits?|money in|paid in|credit amount|amount credit|deposit amount|payments?|inflow)(?: \(?(?:usd|\$)\)?)?$/i,
  text: /^(?:(?:original|transaction|full|extended|appears on your statement as) ?)?(?:description|details?|payee|merchant(?: name)?|name|memo|narrative|particulars|reference text)$/i,
  type: /^(?:(?:transaction|credit debit|debit\/credit|credit\/debit|dr\/cr|cr\/dr) ?)?(?:type|indicator)$|^debit\/credit$|^credit\/debit$|^dr\/cr$|^cr\/dr$/i, status: /^status$/i,
};
const sideOf = (s: string) => (/^(?:debit|dr|d|withdrawal|sale|purchase|charge)$/i.test(s.trim()) ? -1 : /^(?:credit|cr|c|deposit|payment|refund|return)$/i.test(s.trim()) ? 1 : 0);

function layoutOf(all: string[][]): CsvLayout | null {
  // The header is the first line that names a date and an amount (banks put a few lines about the account above it).
  for (let i = 0; i < Math.min(all.length, 30); i++) {
    const h = all[i].map((c) => tidy(c).replace(/^\*|\*$/g, ""));
    const dates = h.flatMap((c, j) => (H.date.test(c) ? [j] : []));
    const amount = h.findIndex((c) => H.amount.test(c)), debit = h.findIndex((c) => H.debit.test(c)), credit = h.findIndex((c) => H.credit.test(c));
    if (!dates.length || (amount < 0 && debit < 0 && credit < 0)) continue;
    const rows = all.slice(i + 1), date = dates.find((j) => H.dateBest.test(h[j])) ?? dates[0];
    return { header: h, rows, firstLine: i + 2, date, amount, debit: amount >= 0 ? -1 : debit, credit: amount >= 0 ? -1 : credit, text: textCols(h), type: h.findIndex((c) => H.type.test(c)), status: h.findIndex((c) => H.status.test(c)), dayFirst: isDayFirst(rows, date) };
  }
  // No header (Wells Fargo, some credit unions): the column that is all dates, the first that is all amounts, the wordiest.
  const rows = all.filter((r) => r.some((c) => c.trim())), wide = Math.max(0, ...rows.map((r) => r.length));
  if (!rows.length || wide < 3) return null;
  const share = (j: number, ok: (s: string) => boolean) => rows.filter((r) => ok(r[j] ?? "")).length / rows.length;
  const cols = [...Array(wide).keys()];
  const date = cols.find((j) => share(j, (s) => !!readDay(s) || !!readDay(s, true)) > 0.9);
  const amount = cols.find((j) => j !== date && share(j, (s) => readCents(s) !== null && /[.,]\d{2}\)?-?$|^-?\$?\d+$/.test(s.trim())) > 0.9);
  const words = cols.filter((j) => j !== date && j !== amount).map((j) => ({ j, n: rows.reduce((t, r) => t + (r[j] ?? "").replace(/[^A-Za-z]/g, "").length, 0) })).sort((a, b) => b.n - a.n)[0];
  if (date === undefined || amount === undefined || !words?.n) return null;
  return { header: null, rows, firstLine: 1, date, amount, debit: -1, credit: -1, text: [words.j], type: -1, status: -1, dayFirst: isDayFirst(rows, date) };
}
const textCols = (h: string[]) => { const l = h.flatMap((c, j) => (H.text.test(c) ? [j] : [])); return l.length ? l : h.flatMap((c, j) => (/descr|payee|merchant|detail/i.test(c) ? [j] : [])).slice(0, 1); };
const isDayFirst = (rows: string[][], date: number) => rows.some((r) => +(/^(\d{1,2})[-/.]\d{1,2}[-/.]/.exec((r[date] ?? "").trim())?.[1] ?? 0) > 12);

/** The CSV's lines, read with a layout. `flip`: the file writes spending as more than zero (American Express does). */
export function csvRows(l: CsvLayout, flip: boolean): FileAccount {
  const a: FileAccount = { kind: "other", last4: null, rows: [], bad: [] };
  l.rows.forEach((r, i) => {
    if (!r.some((c) => c.trim())) return;
    const at = (j: number) => (j >= 0 ? (r[j] ?? "").trim() : ""), line = l.firstLine + i;
    if (/^pending$/i.test(at(l.status))) return; // it posts later, sometimes for another amount
    const day = readDay(at(l.date), l.dayFirst);
    let cents: number | null;
    if (l.amount >= 0) {
      cents = readCents(at(l.amount));
      const side = sideOf(at(l.type));
      if (cents !== null && cents > 0 && side < 0 && !flip && l.rows.every((x) => !/^\s*[-(−]/.test(x[l.amount] ?? ""))) cents = -cents; // amounts without signs: the type says which way
      else if (cents !== null && flip) cents = 0 - cents;
    } else {
      const d = at(l.debit), c = at(l.credit), dn = d ? readCents(d) : 0, cn = c ? readCents(c) : 0;
      cents = (d && dn === null) || (c && cn === null) || (!d && !c) ? null : Math.abs(cn ?? 0) - Math.abs(dn ?? 0);
    }
    if (!day || cents === null) { a.bad.push({ line, why: !day && cents === null ? "no date or amount" : !day ? "no date" : "no amount" }); return; }
    if (!cents) return;
    const words = [...new Set(l.text.map(at).filter(Boolean))].join(" ");
    a.rows.push({ day, cents, text: tidy(words) || "No description" });
  });
  return a;
}
/** Most amounts above zero in a file with a mix of signs: spending is probably written that way round. */
export function looksFlipped(l: CsvLayout, kind: string): boolean {
  if (l.amount < 0 || kind !== "card") return false;
  const c = l.rows.map((r) => readCents(r[l.amount] ?? "") ?? 0);
  return c.filter((x) => x > 0).length > c.filter((x) => x < 0).length;
}

/** A bank's file, or why it can't be read. */
export function readBankFile(name: string, text: string): Parsed {
  if (!text.trim()) return { ok: false, error: "That file is empty." };
  const head = text.slice(0, 4000);
  if (/^%PDF/.test(head)) return { ok: false, error: "That's a PDF statement. Download the transactions as CSV, QFX or OFX instead." };
  if (/^PK\u0003\u0004|^\u00d0\u00cf/.test(head) || /\.xlsx?$/i.test(name)) return { ok: false, error: "That's an Excel file. Save it as CSV, or download CSV, QFX or OFX from your bank." };
  if (/<OFX>|OFXHEADER/i.test(head)) return readOfx(text);
  if (/^\s*!(?:Type|Account)/i.test(head)) return { ok: false, error: "That's a QIF file, which WP doesn't read. Pick CSV, QFX or OFX at your bank." };
  if (/\u0000/.test(head) || /^\s*<(?:!doctype|html|\?xml)/i.test(head) || /^\s*[{[]/.test(head)) return { ok: false, error: "That isn't a bank file. Download the transactions as CSV, QFX or OFX." };
  for (const sep of [",", ";", "\t", "|"]) {
    const rows = splitCsv(text.replace(/^\ufeff/, ""), sep);
    if (!rows) return { ok: false, error: "That file looks cut off: a quote in it never closes. Download it again." };
    const layout = rows[0] && rows.some((r) => r.length > 2) ? layoutOf(rows) : null;
    if (layout) {
      const a = csvRows(layout, false);
      if (!a.rows.length && !a.bad.length) return { ok: false, error: "That file has no transactions in it. Pick a longer range at your bank and download it again." };
      // Reading most of a file as nonsense means the wrong columns, not a few odd lines.
      if (a.bad.length > a.rows.length) continue;
      return { ok: true, format: "csv", layout };
    }
  }
  return { ok: false, error: "WP can't find a date and an amount in that file. Download the transactions as CSV, QFX or OFX." };
}

// ---------- the same line twice ----------
export const importKeys = (rows: readonly FileRow[]): string[] => {
  // Two real purchases can be the same in every way. Counting them within the file keeps both, and a second import of
  // the file counts them the same way, so neither comes in again.
  const n = new Map<string, number>();
  return rows.map((r) => {
    if (r.key) return r.key;
    if (r.fit) return `fit:${r.fit}`;
    const k = `csv:${r.day}|${r.cents}|${r.text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()}`, i = (n.get(k) ?? 0) + 1;
    n.set(k, i);
    return `${k}#${i}`;
  });
};
/** asked: WP already asks whether another line of this file is this one, so a new one can fill it in but not ask again. */
export type Have = { id: string; day: string; cents: number; key?: string; hand: boolean; text?: string; asked?: boolean };
/** had: the lines already here, and which each one is (dup is the same, without which). ask: lines that are new, but could be the same money as one already here. A person says which. */
export type Plan = { add: number[]; dup: number[]; had: Array<{ row: number; id: string }>; fill: Array<{ row: number; id: string }>; ask: Array<{ row: number; id: string }> };
const kindOf = (key: string) => key.slice(0, 4);
const FEW = new Set(["the", "and", "for", "from", "with", "payment", "paid", "card", "purchase", "check", "cash", "zelle", "venmo", "paypal", "debit", "credit", "online", "transfer", "deposit", "mobile", "bank", "ach", "wire", "inc", "llc", "company"]);
const wordsOf = (s: string) => new Set(s.toLowerCase().normalize("NFKD").split(/[^\p{L}]+/u).filter((w) => w.length > 2 && !FEW.has(w)));
/** Whether a name and a bank's text have a word in common. The town a shop is in isn't one. */
export const shareWord = (name: string, bank: string) => { const x = wordsOf(name); return [...wordsOf(cleanPayee(bank))].some((w) => x.has(w)); };
/** A typed line and the bank's copy of it: a check can take a month to clear, and one is sometimes typed days later. */
export const TYPED_LATE = 30, TYPED_EARLY = 10;
export const typedNear = (typed: string, bank: string) => { const n = daysBetween(typed, bank); return n >= -TYPED_EARLY && n <= TYPED_LATE; };
/** How badly a typed line and the bank's fit: the bank's day comes after the typed one, so before it is a worse fit. */
export const typedOff = (typed: string, bank: string) => { const n = daysBetween(typed, bank); return n >= 0 ? n : 2 * TYPED_LATE - n; };
/**
 * Which lines are new. In order, each line already there used up once:
 *   1. the same id (or the same day, amount, words and count) is the same line;
 *   2. a line of that day and amount that this file covers but doesn't have in its own words: the bank worded it
 *      differently this time, so it's the same line;
 *   3. from another kind of file (QFX, then CSV) or the bank connection: the same amount within three days, on a day this
 *      file covers. On a day it doesn't, the file can't say, so it comes in and WP asks;
 *   4. one typed in by hand, the same amount within five days and a word in common: the bank's line fills it in. With no
 *      word in common, or further apart, it comes in and WP asks: $20 cash and $20 of gas are two things.
 *  since: the bank connection reads a few days at a time, and covers every day from its first one on.
 *  The last two go to the closest pair first, whatever order the file is in: June's rent isn't July's.
 */
export function planImport(rows: readonly FileRow[], have: readonly Have[], since?: string): Plan {
  const keys = importKeys(rows), free = new Map(have.map((h) => [h.id, h])), byKey = new Map<string, Have>(), byCents = new Map<number, Have[]>();
  for (const h of have) { if (h.key) byKey.set(h.key, h); (byCents.get(h.cents) ?? byCents.set(h.cents, []).get(h.cents)!).push(h); }
  const plan: Plan = { add: [], dup: [], had: [], fill: [], ask: [] }, days = rows.map((r) => r.day).sort(), first = since && since < days[0] ? since : days[0], last = days[days.length - 1];
  let left: number[] = [];
  const isDup = (i: number, h: Have) => { plan.dup.push(i); plan.had.push({ row: i, id: h.id }); };
  keys.forEach((k, i) => { const h = byKey.get(k); if (h && free.has(h.id)) { free.delete(h.id); isDup(i, h); } else left.push(i); });
  const off = (a: string, b: string) => Math.abs(daysBetween(a, b)), other = (h: Have, k: string) => !!h.key && kindOf(h.key) !== kindOf(k);
  const take = (ok: (h: Have, r: FileRow, key: string) => boolean, cost: (h: Have, r: FileRow) => number, then: (i: number, h: Have) => void) => {
    const fits = left.flatMap((i) => (byCents.get(rows[i].cents) ?? []).filter((h) => free.has(h.id) && ok(h, rows[i], keys[i])).map((h) => ({ i, h, off: cost(h, rows[i]) }))).sort((a, b) => a.off - b.off), used = new Set<number>();
    for (const { i, h } of fits) if (!used.has(i) && free.has(h.id)) { used.add(i); free.delete(h.id); then(i, h); }
    return used;
  };
  const drop = (used: Set<number>) => { left = left.filter((i) => !used.has(i)); }, apart = (h: Have, r: FileRow) => off(h.day, r.day);
  left = left.filter((i) => { const h = (byCents.get(rows[i].cents) ?? []).find((x) => !!x.key && x.day === rows[i].day && free.has(x.id)); if (h) { free.delete(h.id); isDup(i, h); } return !h; });
  drop(take((h, r, k) => other(h, k) && h.day >= first && h.day <= last && off(h.day, r.day) <= 3, apart, isDup));
  drop(take((h, r) => h.hand && !h.key && off(h.day, r.day) <= 5 && shareWord(h.text ?? "", r.text), (h, r) => typedOff(h.day, r.day), (i, h) => { plan.fill.push({ row: i, id: h.id }); }));
  take((h, r, k) => !h.asked && ((other(h, k) && off(h.day, r.day) <= 3) || (h.hand && !h.key && typedNear(h.day, r.day))), (h, r) => (h.key ? off(h.day, r.day) : typedOff(h.day, r.day)), (i, h) => { plan.ask.push({ row: i, id: h.id }); });
  plan.add = left;
  plan.dup.sort((a, b) => a - b); plan.fill.sort((a, b) => a.row - b.row); plan.ask.sort((a, b) => a.row - b.row);
  return plan;
}
/** What's wrong with a line, if one is. The page looks at the whole file first, so one bad line keeps all of it out. */
export function notRight(rows: ReadonlyArray<{ day: string; cents: number }>, most = 1_000_000_000): string | null {
  const soon = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  if (rows.some((r) => !isDay(r.day) || r.day > soon)) return "One of the dates in that file isn't right, so nothing was brought in.";
  return rows.some((r) => !Number.isInteger(r.cents) || !r.cents || Math.abs(r.cents) > most) ? "One of the amounts in that file isn't right, so nothing was brought in." : null;
}
/** A file in stretches of days, in day order. A day is never cut in two: same-day lines are told apart by counting them.
 *  others: lines outside a stretch for an amount in it, close enough that one payment could be either. */
export function stretches(rows: readonly FileRow[], size = STRETCH): Array<{ rows: FileRow[]; others: Array<{ day: string; cents: number }> }> {
  const all = [...rows].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0)), out: FileRow[][] = [];
  for (const r of all) { const l = out[out.length - 1]; if (!l || (l.length >= size && l[l.length - 1].day !== r.day)) out.push([r]); else l.push(r); }
  return out.map((s) => ({ rows: s, others: rivalsOf(s, all) }));
}
/** The lines of `all` outside `some` that a payment for one of `some` could be too. */
export function rivalsOf(some: ReadonlyArray<{ day: string; cents: number }>, all: ReadonlyArray<{ day: string; cents: number }>): Array<{ day: string; cents: number }> {
  if (!some.length || some.length === all.length) return [];
  const mine = new Set(some), cents = new Set(some.map((r) => r.cents)), days = some.map((r) => r.day).sort(), from = addDays(days[0], -2 * NEAR_DAYS), to = addDays(days[days.length - 1], 2 * NEAR_DAYS);
  return all.filter((r) => !mine.has(r) && cents.has(r.cents) && r.day >= from && r.day <= to).slice(0, 300).map((r) => ({ day: r.day, cents: r.cents }));
}
/** The days an import has to look at: a line it filled in or WP asked about keeps the day it was typed with. */
export const windowOf = (rows: readonly FileRow[]) => { const d = rows.map((r) => r.day).sort(); return { from: addDays(d[0], -TYPED_LATE - 7), to: addDays(d[d.length - 1], TYPED_EARLY + 7) }; };
