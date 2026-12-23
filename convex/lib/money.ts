// Budget (D241; Heston, Dec 22: "Approved, all recommendations"): the sums, with no database in them, so the tests can
// check them against answers worked out by hand and the page can use the same words and rules as the server.
//
// Money is whole cents: more than zero came in, less than zero went out. Days are YYYY-MM-DD.
// What counts:
//   - A line counts once it has a category. A line nobody has sorted counts nowhere; pages say how many there are.
//   - A refund on an expense takes that much off the expense; money sent back on income takes it off the income.
//   - Transfers, owner's pay, income tax and personal lines are kept in the list but are never income or an expense.
//   - An invoice or vendor payment WP already knows is a line of its own ("live"). The bank's copy of the same money is
//     paired with it and doesn't count again; only what Stripe or the bank kept in between counts, as a fee.

export type Group = "income" | "expense" | "neutral";
export type Category = { key: string; name: string; group: Group; line: string | null; pct: number; hint?: string; hidden?: boolean; custom?: boolean; car?: boolean }; // car: part of what the car costs, so it isn't written off beside miles

/** Schedule C lines Budget uses, as the 2026 form numbers them (irs.gov, checked Dec 22, 2026). lineIn has the older forms'. */
export const TAX_LINES: Array<{ line: string; name: string }> = [
  { line: "1", name: "Gross receipts" }, { line: "6", name: "Other income" },
  { line: "8", name: "Advertising" }, { line: "9", name: "Car and truck expenses" }, { line: "10", name: "Commissions and fees" }, { line: "11", name: "Contract labor" },
  { line: "13", name: "Depreciation and section 179" }, { line: "15", name: "Insurance (other than health)" }, { line: "16c", name: "Interest, other" }, { line: "17", name: "Legal and professional services" },
  { line: "18", name: "Office expense" }, { line: "20a", name: "Rent: vehicles, machinery, equipment" }, { line: "20b", name: "Rent: other business property" }, { line: "21", name: "Repairs and maintenance" },
  { line: "22", name: "Supplies" }, { line: "23", name: "Taxes and licenses" }, { line: "24a", name: "Travel" }, { line: "24b", name: "Deductible meals" }, { line: "25", name: "Utilities" },
  { line: "26", name: "Wages" }, { line: "27b", name: "Other expenses" },
];
export const lineName = (line: string) => TAX_LINES.find((l) => l.line === line)?.name ?? line;
/** A line's number on that year's form: other interest was 16b until 2026 (16b is now a vehicle loan's), and other expenses
 *  were 27a until 2025 (27a is now energy efficient buildings). */
export const lineIn = (line: string, year: number) => (line === "16c" && year < 2026 ? "16b" : line === "27b" && year < 2025 ? "27a" : line);
const LINE_ORDER = new Map(TAX_LINES.map((l, i) => [l.line, i]));

const inc = (key: string, name: string, line: string, hint?: string): Category => ({ key, name, group: "income", line, pct: 100, ...(hint ? { hint } : {}) });
const exp = (key: string, name: string, line: string, hint?: string, pct = 100): Category => ({ key, name, group: "expense", line, pct, ...(hint ? { hint } : {}) });
const out = (key: string, name: string, hint: string): Category => ({ key, name, group: "neutral", line: null, pct: 0, hint });

export const CATEGORIES: Category[] = [
  inc("client_income", "Client payments", "1", "Paid invoices land here by themselves"),
  inc("other_income", "Other income", "6", "Interest, rebates, gear you rented out"),
  exp("contractors", "Contractors", "11", "Vendor payments land here by themselves"),
  exp("software", "Software and subscriptions", "27b"),
  exp("gear", "Gear", "13", "Cameras, lenses, computers. Your accountant decides how it's written off"),
  exp("gear_rental", "Gear rental", "20a"),
  exp("supplies", "Supplies", "22", "Batteries, media, tape, props"),
  exp("music", "Music and stock footage", "27b"),
  exp("meals", "Business meals", "24b", "Half is written off", 50),
  exp("travel", "Travel", "24a", "Flights, hotels, rental cars, rideshares away from home"),
  { ...exp("car", "Gas and car costs", "9", "Gas, repairs and insurance for the car. Written off only if you use actual car costs instead of miles"), car: true },
  exp("parking", "Parking and tolls", "9"),
  exp("advertising", "Advertising", "8"),
  exp("insurance", "Business insurance", "15", "Not the car's: that's a car cost"),
  exp("legal", "Legal and accounting", "17"),
  exp("office", "Office costs", "18"),
  exp("rent", "Studio or office rent", "20b"),
  exp("utilities", "Phone, internet and utilities", "25"),
  exp("repairs", "Repairs", "21", "Gear and studio. The car's are a car cost"),
  exp("fees", "Payment processing fees", "10", "What Stripe keeps from a payment"),
  exp("bank_fees", "Bank fees", "27b"),
  exp("interest", "Interest", "16c"),
  exp("licenses", "Licenses and business taxes", "23"),
  exp("wages", "Wages", "26"),
  exp("education", "Training and education", "27b"),
  exp("other_expense", "Other business cost", "27b"),
  out("transfer", "Transfer", "Between your own accounts, a card payment, or a Stripe deposit WP already counted"),
  out("owner_pay", "Owner's pay", "Money you paid yourself"),
  out("owner_in", "Money you put in", "From you to the business"),
  out("income_tax", "Income tax payment", "Counts toward what you've set aside, not as a write-off"),
  out("personal", "Personal", "Stays out of every total"),
];

/** A business's own changes to the list: a built-in one renamed, moved to another line or hidden, and ones it added. */
export type CategoryRow = { key: string; name?: string; group?: Group; line?: string | null; pct?: number; hidden?: boolean; car?: boolean };
export function categoriesOf(rows: readonly CategoryRow[]): Category[] {
  const by = new Map(rows.map((r) => [r.key, r]));
  const built = CATEGORIES.map((c) => {
    const r = by.get(c.key);
    return r ? { ...c, name: r.name ?? c.name, line: r.line !== undefined && c.group !== "neutral" ? r.line : c.line, ...(c.group === "expense" ? { car: r.car ?? c.car } : {}), ...(r.hidden ? { hidden: true } : {}) } : c;
  });
  const keys = new Set(CATEGORIES.map((c) => c.key));
  const own = rows.filter((r) => !keys.has(r.key) && r.name && r.group).map((r): Category => ({
    key: r.key, name: r.name!, group: r.group!, line: r.group === "neutral" ? null : r.line ?? (r.group === "income" ? "6" : "27b"), pct: r.group === "neutral" ? 0 : r.group === "income" ? 100 : r.pct ?? 100, custom: true, ...(r.group === "expense" && r.car ? { car: true } : {}), ...(r.hidden ? { hidden: true } : {}),
  }));
  const rank: Record<Group, number> = { income: 0, expense: 1, neutral: 2 };
  return [...built, ...own].sort((a, b) => rank[a.group] - rank[b.group]);
}

// ---------- days ----------
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const isDay = (d: unknown): d is string => typeof d === "string" && DAY_RE.test(d) && !Number.isNaN(Date.parse(`${d}T12:00:00Z`)) && new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) === d && d >= "1990-01-01" && d <= "2100-12-31";
export const isMonth = (m: unknown): m is string => typeof m === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(m) && m >= "1990-01" && m <= "2100-12";
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** Days since 1970. Without reading a date each time: pairing asks it for thousands of lines in one call. */
export const dayNum = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86_400_000;
export const daysBetween = (a: string, b: string) => dayNum(b) - dayNum(a);
export const addMonths = (month: string, n: number) => { const t = +month.slice(0, 4) * 12 + (+month.slice(5, 7) - 1) + n; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`; };
export const monthEnd = (month: string) => addDays(`${addMonths(month, 1)}-01`, -1);
export function monthsOf(from: string, to: string): string[] {
  const all: string[] = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = addMonths(m, 1)) all.push(m);
  return all;
}

// ---------- totals ----------
/** One line as the sums see it. category null: not sorted yet. feeCents: what was kept between a payment and its deposit. */
export type Line = { day: string; cents: number; category: string | null; paired?: boolean; feeCents?: number };

export type Totals = {
  inCents: number; outCents: number; leftCents: number;
  byCategory: Record<string, number>;                         // signed as it counts: income up, expense up
  unsorted: { count: number; inCents: number; outCents: number };
};
const blank = (): Totals => ({ inCents: 0, outCents: 0, leftCents: 0, byCategory: {}, unsorted: { count: 0, inCents: 0, outCents: 0 } });

/** What a line adds, by category key: nothing when it's paired (but for its fee), neutral, or not sorted. */
export function counts(l: Line, cats: ReadonlyMap<string, Category>): Array<{ key: string; group: "income" | "expense"; cents: number }> {
  if (l.paired) return l.feeCents ? [{ key: "fees", group: "expense", cents: l.feeCents }] : [];
  const c = l.category ? cats.get(l.category) : undefined;
  if (!c || c.group === "neutral") return [];
  return [{ key: c.key, group: c.group, cents: c.group === "income" ? l.cents : 0 - l.cents }];
}
/** Not sorted: no category, or one that no longer exists. A paired line never needs one. */
export const isUnsorted = (l: Line, cats: ReadonlyMap<string, Category>) => !l.paired && (!l.category || !cats.has(l.category));

export function addLine(t: Totals, l: Line, cats: ReadonlyMap<string, Category>) {
  if (isUnsorted(l, cats)) { t.unsorted.count++; if (l.cents > 0) t.unsorted.inCents += l.cents; else t.unsorted.outCents -= l.cents; return; }
  for (const x of counts(l, cats)) {
    t.byCategory[x.key] = (t.byCategory[x.key] ?? 0) + x.cents;
    if (x.group === "income") t.inCents += x.cents; else t.outCents += x.cents;
  }
  t.leftCents = t.inCents - t.outCents;
}
export function totalsOf(lines: Iterable<Line>, cats: ReadonlyMap<string, Category>, from = "", to = "9999"): Totals {
  const t = blank();
  for (const l of lines) if (l.day >= from && l.day <= to) addLine(t, l, cats);
  return t;
}
export const catMap = (cats: Category[]) => new Map(cats.map((c) => [c.key, c]));

// ---------- budgets ----------
export type BudgetRow = { category: string; from: string; cents: number };
/** The amount for each category in a month: the last one set at or before it. 0 is "no budget from here on". */
export function budgetsFor(rows: readonly BudgetRow[], month: string): Map<string, number> {
  const last = new Map<string, BudgetRow>();
  for (const r of rows) if (r.from <= month && (last.get(r.category)?.from ?? "") <= r.from) last.set(r.category, r);
  return new Map([...last].filter(([, r]) => r.cents > 0).map(([k, r]) => [k, r.cents]));
}
export type Pace = "over" | "close" | "fast" | "ok";
/** Over the amount; 85% used; spending faster than the month is passing (once a tenth of it is used); or fine. */
export function paceOf(spent: number, budget: number, month: string, today: string): Pace {
  if (spent > budget) return "over";
  const end = monthEnd(month);
  if (today > end) return "ok";
  if (spent >= budget * 0.85) return "close";
  const gone = today < `${month}-01` ? 0 : (daysBetween(`${month}-01`, today) + 1) / +end.slice(8);
  return spent > budget * 0.1 && spent / budget > gone + 0.15 ? "fast" : "ok";
}

// ---------- payees ----------
const PREFIX = /^(?:(?:pos|debit card|check ?card|visa|recurring|purchase|online|electronic|preauthorized|pre-authorized|authorized|ach|web|ppd|ccd|withdrawal|payment|debit|credit|card|on|\d{2}\/\d{2}(?:\/\d{2,4})?|\d{4,})[\s:#*-]+)+/i;
const INITIALS = /\b(?:irs|ups|usps|atm|usa|llc|qt|bp|cvs|hsn|kfc|att|dmv|hbo|okc|nyc|dfw|ymca|aaa|bmw|gmc|ikea|rei|ihop)\b/gi;
/** A bank's text made readable: "DEBIT CARD PURCHASE 06/12 SQ *JOES COFFEE 8829 TULSA OK" becomes "Joes Coffee". */
export function cleanPayee(raw: string): string {
  let s = raw.replace(/\s+/g, " ").trim();
  const whole = s;
  s = s.replace(PREFIX, "").replace(/^(?:sq|tst|sp|py|pp|paypal|in|fs|bt|dd|ic|zsk)\s?\*\s?/i, "");
  s = s.replace(/\b(?:x{2,}\d+|\*{2,}\d+)\b.*$/i, "").replace(/[#*]\s?[\w-]*\d[\w-]*.*$/, "").replace(/\b\d{3}-?\d{3}-?\d{4}\b.*$/, "").replace(/\s\d{4,}\b.*$/, "").replace(/\s\d{2}\/\d{2}\b.*$/, "");
  s = s.replace(/\s+(?:[A-Za-z.]+\s+)?(?:A[LKZR]|C[AOT]|D[EC]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])(?:\s+(?:US|USA))?$/, "");
  s = s.replace(/[\s*#,;:.-]+$/, "").trim();
  if (!/[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(s)) s = whole.replace(/[\s*#,;:./-]+$/, "") || whole; // nothing but marks left ("CREDIT CARD 3333 PAYMENT *//")
  s = s.replace(/([A-Za-z])\s?\*+\s?(?=[A-Za-z])/g, "$1 ");
  if (s === s.toUpperCase() || s === s.toLowerCase()) s = s.toLowerCase().replace(/(^|[\s/&*-])([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase()).replace(INITIALS, (w) => w.toUpperCase());
  return Array.from(s).slice(0, 80).join("");
}
/** What groups the same payee together: letters only, so store and reference numbers don't matter. */
export const payeeKey = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}]+/gu, " ").trim().split(" ").slice(0, 3).join(" ");

const GUESS: Array<[RegExp, string]> = [
  [/\b(uber eats|doordash|grubhub)\b/, "meals"],
  [/\bstripe\b.*\bfees?\b/, "fees"],
  [/\b(geico|progressive|(?:auto|car) insurance)\b/, "car"],
  [/\b(adobe|frame ?io|dropbox|google (?:workspace|one|storage|cloud)|gsuite|microsoft|openai|chatgpt|anthropic|claude|notion|slack|zoom|figma|canva|squarespace|webflow|godaddy|namecheap|cloudflare|github|icloud|apple com bill|setapp|1password|todoist|elevenlabs|blackmagic|topaz|maxon|boris|later|calendly|honeybook|quickbooks|intuit)\b/, "software"],
  [/\b(artlist|musicbed|epidemic sound|soundstripe|motion array|envato|storyblocks|shutterstock|getty|splice|filmsupply|pond5)\b/, "music"],
  [/\b(b h photo|bhphoto|adorama|kessler|sweetwater|moment inc|dji|best buy|apple store|small ?rig|aputure|sigma|mpb)\b/, "gear"],
  [/\b(lensrentals|sharegrid|kitsplit|borrowlenses|bedford camera|rental house)\b/, "gear_rental"],
  [/\b((?:delta|american|united) air(?:lines?)?|southwest|expedia|airbnb|vrbo|marriott|hilton|hyatt|holiday inn|hampton|booking com|hertz|enterprise rent|avis|budget rent|uber|lyft|frontier air(?:lines?)?|allegiant)\b/, "travel"],
  [/\b(shell|exxon|chevron|conoco|phillips|quiktrip|qt|oncue|loves|valero|bp|circle k|7 eleven|jiffy lube|autozone|oreilly|discount tire|car wash)\b/, "car"],
  [/\b(parking|parkmobile|paybyphone|pikepass|ez ?pass|toll|turnpike)\b/, "parking"],
  [/\b(starbucks|coffee|cafe|restaurant|grill|pizza|chipotle|chick fil|mcdonalds?|taco|bbq|sushi|diner|bistro|bakery|panera|whataburger|braums)\b/, "meals"],
  [/\b(facebk|facebook ads|meta ads|google ads|linkedin|instagram|tiktok ads|vistaprint|moo print)\b/, "advertising"],
  [/\b(state farm|hiscox|next insur|the hartford|insurance|allstate|thimble)\b/, "insurance"],
  [/\b(verizon|t mobile|tmobile|cox comm|spectrum|comcast|xfinity|at t|att|psoklahoma|electric|utility|natural gas|internet)\b/, "utilities"],
  [/\b(gusto|payroll)\b/, "wages"],
  [/\b(staples|office depot|fedex|ups store|usps|stamps com)\b/, "office"],
  [/\b(irs|usataxpymt|eftps|tax commission)\b/, "income_tax"],
  [/\b(interest (?:paid|payment|earned)|cash ?back|cashback|rebate)\b/, "other_income"],
  [/\b(monthly (?:service|maintenance) fee|overdraft|wire fee|atm fee|service charge|foreign transaction)\b/, "bank_fees"],
  [/\b(online transfer|transfer (?:to|from)|payment thank you|credit card payment|credit crd|crd autopay|card autopay|epay|zelle to self)\b/, "transfer"],
];
/** A first guess at a category from the bank's words. Only ever a suggestion: it counts once somebody accepts it. */
export function guessCategory(text: string, cents: number): string | null {
  const s = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  // "Autopay" on money in is a card being paid off; on money out it could be any bill. A Stripe deposit WP can't match is
  // money it knows nothing about, so there's no guess for it.
  if (cents > 0 && /\b(autopay|automatic payment|card payment)\b/.test(s)) return "transfer";
  for (const [re, key] of GUESS) if (re.test(s)) {
    if (cents > 0 && (key === "other_income" || key === "transfer")) return key;
    if (cents < 0 && key !== "other_income") return key;
  }
  return null;
}
/** way: 1 files only money in, -1 only money out. Without it, both. */
export type Rule = { match: string; category: string; payee?: string; way?: 1 | -1 };
/** A rule works the way its category goes: "venmo is Contractors" is about money out, so money in from Venmo waits. */
export const wayOf = (c: Category | undefined): { way?: 1 | -1 } => (c?.group === "income" ? { way: 1 } : c?.group === "expense" ? { way: -1 } : {});
/** Whether a rule's words are in a bank's text (lower case, single spaces). Two letters ("qt", "bp") have to be a word of their own. */
const fits = (s: string, match: string) => (match.length > 2 ? s.includes(match) : match.length === 2 && ` ${s.replace(/[^a-z0-9]+/g, " ")} `.includes(` ${match} `));
export const hasWords = (text: string, match: string) => fits(text.toLowerCase().replace(/\s+/g, " "), match);
/** The rule for a line: the longest words that appear in it, so "adobe stock" beats "adobe". */
export function ruleFor<R extends Rule>(text: string, rules: readonly R[], cents = 0): R | null {
  const s = text.toLowerCase().replace(/\s+/g, " ");
  return rules.filter((r) => (!r.way || !cents || Math.sign(cents) === r.way) && fits(s, r.match)).sort((a, b) => b.match.length - a.match.length)[0] ?? null;
}
/** The words a new rule for this payee looks for: as much of its name as the bank's own text has in it. Null when none is. */
export function ruleWords(text: string, payee: string): string | null {
  const s = text.toLowerCase().replace(/\s+/g, " "), w = payee.toLowerCase().split(/\s+/).filter(Boolean);
  for (let n = w.length; n; n--) { const m = w.slice(0, n).join(" "); if (fits(s, m)) return m; }
  return null;
}

// ---------- pairing the bank's lines with payments WP already counted ----------
/** An invoice payment (above zero), a refund of one or a vendor payment (below), as WP knows it. cents: what it counts for.
 *  bankCents: what the bank saw, where that isn't the same (a payment later refunded in part still arrived whole).
 *  stripe: it went through Stripe. */
export type Live = { key: string; day: string; cents: number; bankCents?: number; stripe?: boolean };
export type BankLine = { day: string; cents: number; text: string };
export const atBank = (l: Live) => l.bankCents ?? l.cents;

// Stripe's money is there within ten days. A check can sit in a drawer for three weeks. A day written down late: three before.
const EARLY = 3, LATE = 21, STRIPE_LATE = 10;
/** How far from a line's day its payment is looked for. */
export const NEAR_DAYS = 25;
/** The most that can go missing between payments and their deposit and still be the fee: 10% and $1. */
export const maxFee = (gross: number) => Math.round(Math.abs(gross) * 0.1) + 100;
/** What was kept between the payments and the bank's line, or null when the two can't be the same money. What Stripe moves
 *  may be payments less a refund it took out of them, even below zero. */
export function feeBetween(bank: number, live: readonly number[]): number | null {
  const sum = live.reduce((t, c) => t + c, 0);
  if (!live.length || !bank || Math.sign(sum) !== Math.sign(bank)) return null;
  const fee = sum - bank; // in: 1,000 paid, 971 arrives, 29 kept. out: -500 owed, -515 left the bank, 15 for sending it
  return fee >= 0 && fee <= maxFee(live.reduce((t, c) => t + Math.max(0, c), 0) || sum) ? fee : null;
}
export type Match = { keys: string[]; feeCents: number; exact: boolean };
/** Finds the payments that could be a bank line, best first: the same amount near the same day; for a Stripe deposit also
 *  the run of payments whose total less Stripe's fee gives it. Built once for many lines. `not`: payments a person said
 *  aren't this line. `exact` is the same amount to the cent. */
export function matcher(live: readonly Live[]): (b: BankLine, not?: ReadonlySet<string>) => Match[] {
  const all = live.filter((l) => atBank(l)).map((l) => ({ ...l, bank: atBank(l), n: dayNum(l.day) })), byCents = new Map<number, typeof all>();
  for (const l of all) (byCents.get(l.bank) ?? byCents.set(l.bank, []).get(l.bank)!).push(l);
  const stripe = all.filter((l) => l.stripe).sort((x, y) => x.n - y.n || y.bank - x.bank);
  return (b, not) => {
    const n = dayNum(b.day), near = (l: { key: string; n: number }) => n - l.n >= -EARLY && n - l.n <= LATE && !not?.has(l.key);
    const found: Array<Match & { off: number }> = (byCents.get(b.cents) ?? []).filter(near).map((l) => ({ keys: [l.key], feeCents: 0, exact: true, off: Math.abs(n - l.n) }));
    // A wire costs something to send, and the bank takes both at once.
    if (b.cents < 0 && /\bwire\b/i.test(b.text)) for (const l of all) { const fee = l.bank - b.cents; if (l.bank < 0 && fee > 0 && fee <= Math.min(5000, maxFee(l.bank)) && near(l)) found.push({ keys: [l.key], feeCents: fee, exact: false, off: Math.abs(n - l.n) }); }
    if (/stripe/i.test(b.text)) {
      // Stripe pays out everything of a stretch of days together, so what's behind a deposit follows each other.
      const s = stripe.filter((l) => near(l) && n - l.n <= STRIPE_LATE);
      for (let i = 0; i < s.length; i++) for (let j = i, gross = 0, paid = 0, least = 0, most = 0; j < s.length && j < i + 40; j++) {
        gross += s[j].bank;
        if (s[j].bank > 0) { paid += s[j].bank; least += Math.min(500, Math.floor(s[j].bank * 0.008)); most += Math.ceil(s[j].bank * 0.06) + 60; }
        const fee = gross - b.cents;
        if (fee > 0 && fee >= least && fee <= most) found.push({ keys: s.slice(i, j + 1).map((l) => l.key), feeCents: fee, exact: false, off: Math.abs(fee / paid - 0.029) * 100 });
      }
    }
    return found.sort((x, y) => Number(y.exact) - Number(x.exact) || x.off - y.off).slice(0, 5).map(({ keys, feeCents, exact }) => ({ keys, feeCents, exact }));
  };
}
export const matchesFor = (b: BankLine, live: readonly Live[], not?: ReadonlySet<string>) => matcher(live)(b, not);

const PAYS = /\b(?:zelle|venmo|cash app|paypal|ach|wire|bill ?pay|e?check|direct dep|deposit|payment (?:to|from))\b/i, NOT_PAID = /\b(?:purchase|pos|check ?card|debit card|transfer (?:to|from)|savings|stripe)\b/i;
/** Whether a line reads as a payment between two people. That and the amount still aren't enough: who it names has to be who
 *  WP says was paid (budgetImport.ts). A card never pays a vendor's invoice by itself, and what a rule or the bank's own
 *  words put somewhere else is left for a person. */
export function plainlyPaid(b: BankLine, kind: string, ruled: string | null): boolean {
  const its = b.cents > 0 ? "client_income" : "contractors", guess = guessCategory(b.text, b.cents);
  return kind !== "card" && (!ruled || ruled === its) && (!guess || guess === its) && PAYS.test(b.text) && !NOT_PAID.test(b.text);
}
/** Which bank lines could be paired without asking: the amount is exact, only one payment fits it, no other line fits that
 *  payment, and the line is plainly a payment. */
export function surePairs<B extends BankLine & { id: string; plain: boolean }>(lines: readonly B[], find: ReturnType<typeof matcher>): Map<string, string> {
  const mine = new Map(lines.map((b) => [b.id, find({ ...b, text: "" }).filter((m) => m.exact)]));
  const wanted = new Map<string, number>();
  for (const l of mine.values()) for (const m of l) wanted.set(m.keys[0], (wanted.get(m.keys[0]) ?? 0) + 1);
  const sure = new Map<string, string>();
  for (const b of lines) { const l = mine.get(b.id)!; if (b.plain && l.length === 1 && wanted.get(l[0].keys[0]) === 1) sure.set(b.id, l[0].keys[0]); }
  return sure;
}

// ---------- recurring ----------
export type Often = "week" | "2weeks" | "month" | "quarter" | "year";
const OFTEN: Array<{ key: Often; days: number; slack: number; least: number; perYear: number }> = [
  { key: "week", days: 7, slack: 2, least: 4, perYear: 52 }, { key: "2weeks", days: 14, slack: 3, least: 3, perYear: 26 }, { key: "month", days: 30.4, slack: 6, least: 3, perYear: 12 },
  { key: "quarter", days: 91.3, slack: 12, least: 3, perYear: 4 }, { key: "year", days: 365, slack: 20, least: 2, perYear: 1 },
];
export const OFTEN_NAME: Record<Often, string> = { week: "Every week", "2weeks": "Every two weeks", month: "Every month", quarter: "Every three months", year: "Every year" };
export type Spend = { day: string; cents: number; payee: string; category: string | null };
export type Recurring = { key: string; payee: string; category: string | null; often: Often; lastCents: number; lastDay: string; nextDay: string; yearCents: number; times: number; changedFrom: number | null; ended: boolean };
const step = (day: string, o: Often) => {
  if (o === "week") return addDays(day, 7);
  if (o === "2weeks") return addDays(day, 14);
  const m = addMonths(day.slice(0, 7), o === "month" ? 1 : o === "quarter" ? 3 : 12), last = +monthEnd(m).slice(8);
  return `${m}-${String(Math.min(+day.slice(8), last)).padStart(2, "0")}`;
};
/** Bills and subscriptions: money out to the same payee at a steady interval, at about the same amount each time. */
export function findRecurring(spend: Iterable<Spend>, today: string): Recurring[] {
  const by = new Map<string, Spend[]>();
  for (const s of spend) { if (s.cents >= 0) continue; const k = payeeKey(s.payee); if (k) (by.get(k) ?? by.set(k, []).get(k)!).push(s); }
  const found: Recurring[] = [];
  for (const [key, all] of by) {
    // Two charges on one day are one payment here; the amounts add up.
    const days = new Map<string, Spend>();
    for (const s of all) { const d = days.get(s.day); days.set(s.day, d ? { ...s, cents: d.cents + s.cents } : s); }
    const l = [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
    if (l.length < 2) continue;
    const gaps = l.slice(1).map((s, i) => daysBetween(l[i].day, s.day)), mid = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
    const o = OFTEN.find((x) => Math.abs(mid - x.days) <= x.slack);
    if (!o || l.length < o.least || gaps.filter((g) => Math.abs(g - o.days) <= o.slack).length < gaps.length * 0.75) continue;
    // Groceries every week aren't a bill: most amounts stay near the usual one.
    const amounts = l.map((s) => -s.cents).sort((a, b) => a - b), usual = amounts[Math.floor(amounts.length / 2)];
    if (amounts.filter((a) => Math.abs(a - usual) <= Math.max(usual * 0.25, 200)).length < amounts.length * 0.75) continue;
    const last = l[l.length - 1], before = l[l.length - 2], next = step(last.day, o.key);
    found.push({ key, payee: last.payee, category: last.category, often: o.key, lastCents: -last.cents, lastDay: last.day, nextDay: next, yearCents: -last.cents * o.perYear, times: l.length,
      changedFrom: before.cents !== last.cents ? -before.cents : null, ended: daysBetween(next, today) > Math.max(7, o.days * 0.5) });
  }
  return found.sort((a, b) => Number(a.ended) - Number(b.ended) || (a.nextDay < b.nextDay ? -1 : a.nextDay > b.nextDay ? 1 : 0));
}

// ---------- mileage ----------
/** The IRS's standard rate for business miles, in tenths of a cent a mile (irs.gov, checked Dec 22, 2026). */
export const MILE_RATES: Array<{ from: string; to: string; rate: number }> = [
  { from: "2022-01-01", to: "2022-06-30", rate: 585 }, { from: "2022-07-01", to: "2022-12-31", rate: 625 }, { from: "2023-01-01", to: "2023-12-31", rate: 655 },
  { from: "2024-01-01", to: "2024-12-31", rate: 670 }, { from: "2025-01-01", to: "2025-12-31", rate: 700 }, { from: "2026-01-01", to: "2026-06-30", rate: 725 }, { from: "2026-07-01", to: "2026-12-31", rate: 760 },
];
/** The rate on a day. After the last one published: that one, marked as not final. Before the first: none. */
export function mileRate(day: string): { rate: number; from: string; final: boolean } | null {
  const r = MILE_RATES.find((x) => day >= x.from && day <= x.to), last = MILE_RATES[MILE_RATES.length - 1];
  return r ? { rate: r.rate, from: r.from, final: true } : day > last.to ? { rate: last.rate, from: `${day.slice(0, 4)}-01-01`, final: false } : null;
}
export type Trip = { day: string; miles10: number }; // tenths of a mile
/** Miles and what they're worth, a row per rate. Each row is rounded once, to the cent. */
export function milesOf(trips: Iterable<Trip>): { rows: Array<{ from: string; rate: number; final: boolean; miles10: number; cents: number }>; miles10: number; cents: number; noRate10: number } {
  const by = new Map<string, { from: string; rate: number; final: boolean; miles10: number; cents: number }>();
  let noRate10 = 0, miles10 = 0;
  for (const t of trips) {
    miles10 += t.miles10;
    const r = mileRate(t.day);
    if (!r) { noRate10 += t.miles10; continue; }
    const row = by.get(r.from) ?? { from: r.from, rate: r.rate, final: r.final, miles10: 0, cents: 0 };
    row.miles10 += t.miles10; by.set(r.from, row);
  }
  const rows = [...by.values()].sort((a, b) => (a.from < b.from ? -1 : 1)).map((r) => ({ ...r, cents: Math.round((r.miles10 * r.rate) / 100) }));
  return { rows, miles10, cents: rows.reduce((t, r) => t + r.cents, 0), noRate10 };
}

// ---------- Schedule C ----------
export type CarMethod = "miles" | "actual";
export type TaxLine = { line: string; name: string; cents: number; spentCents: number; parts: Array<{ key: string; name: string; spentCents: number; cents: number; note?: string }> };
export type Taxes = { income: TaxLine[]; deductions: TaxLine[]; incomeCents: number; deductionCents: number; netCents: number; taxPaidCents: number; setAsideCents: number; setAsideLeftCents: number };
/** The year an income tax payment is for, until someone says: one made in January is last year's fourth quarter. */
export const taxYearOf = (day: string) => +day.slice(0, 4) - (day.slice(5, 7) === "01" ? 1 : 0);
/** Whether a category's spending is left out of the write-offs because miles are written off instead. */
export const byMiles = (c: Category, car: CarMethod) => !!c.car && car === "miles";
/** A year's lines and miles as Schedule C sees them: what's written off, not what was spent (half of meals; miles or the
 *  car's costs, never both). A category's own percent and line are the business's to change. taxPaidCents: what was paid
 *  toward this year's income tax, whenever it was paid. */
export function taxesOf(lines: Iterable<Line>, trips: Iterable<Trip>, cats: Category[], o: { year: number; car: CarMethod; setAsidePct: number; taxPaidCents: number }): Taxes {
  const t = totalsOf(lines, catMap(cats)), rows = new Map<string, TaxLine>();
  const put = (line: string, part: TaxLine["parts"][number]) => {
    const r = rows.get(line) ?? { line, name: lineName(line), cents: 0, spentCents: 0, parts: [] };
    r.parts.push(part); r.cents += part.cents; r.spentCents += part.spentCents; rows.set(line, r);
  };
  for (const c of cats) {
    const spent = t.byCategory[c.key];
    if (!spent || !c.line) continue;
    const off = byMiles(c, o.car);
    put(c.line, { key: c.key, name: c.name, spentCents: spent, cents: off ? 0 : Math.round((spent * c.pct) / 100), ...(off ? { note: "Covered by your miles" } : c.pct !== 100 ? { note: `${c.pct}% written off` } : {}) });
  }
  const miles = milesOf(trips);
  if (o.car === "miles" && miles.cents) put("9", { key: "miles", name: `Business miles (${(miles.miles10 / 10).toLocaleString("en-US")})`, spentCents: 0, cents: miles.cents });
  const all = [...rows.values()].sort((a, b) => (LINE_ORDER.get(a.line) ?? 99) - (LINE_ORDER.get(b.line) ?? 99)).map((r) => ({ ...r, line: lineIn(r.line, o.year) }));
  const isIncome = (l: TaxLine) => l.line === "1" || l.line === "6";
  const income = all.filter(isIncome), deductions = all.filter((l) => !isIncome(l));
  const sum = (l: TaxLine[]) => l.reduce((n, x) => n + x.cents, 0);
  const net = sum(income) - sum(deductions), aside = net > 0 ? Math.round((net * o.setAsidePct) / 100) : 0;
  return { income, deductions, incomeCents: sum(income), deductionCents: sum(deductions), netCents: net, taxPaidCents: o.taxPaidCents, setAsideCents: aside, setAsideLeftCents: Math.max(0, aside - o.taxPaidCents) };
}
