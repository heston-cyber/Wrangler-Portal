// Budget › Taxes: the accountant's file. Three CSVs in a zip, from budgetTax.forAccountant: the year on Schedule C's lines,
// every transaction behind it, and the mileage log. Written by the same rules as Reports' files (reportsCsv.ts): plain
// dollars, and no cell a spreadsheet would run as a formula.
import { strToU8, zipSync } from "fflate";
import { csv, dollars, type Cell } from "./reportsCsv";
import type { Taxes } from "../../convex/lib/money";

export type AccountantData = {
  year: number; taxes: Taxes; setAsidePct: number; car: "miles" | "actual";
  lines: Array<{ day: string; payee: string; detail: string | null; cents: number; category: string; taxLine: string | null; counts: string; feeCents: number; feeLine: string | null; account: string | null; project: string | null; receipts: number }>;
  trips: Array<{ day: string; miles: number; purpose: string; from: string | null; to: string | null; rate: number }>;
  mileRows: Array<{ from: string; rate: number; final: boolean; miles10: number; cents: number }>;
};
export function summaryRows(d: AccountantData, business: string): Cell[][] {
  const t = d.taxes, part = (l: Taxes["income"][number]): Cell[][] => l.parts.map((p) => ["", p.name, dollars(p.spentCents), dollars(p.cents), p.note ?? null]);
  const block = (rows: Taxes["income"]): Cell[][] => rows.flatMap((l) => [[`Line ${l.line}`, l.name, dollars(l.spentCents), dollars(l.cents), null], ...part(l)]);
  return [
    [business], [`${d.year}, by Schedule C line. Cash basis: money counts on the day it moved.`], ["Totals of what was recorded in WP. Not a tax return."], [],
    ["Schedule C", "What", "Moved (USD)", "Counted (USD)", "Note"], ["Income"], ...block(t.income), ["", "Total income", null, dollars(t.incomeCents)], [],
    ["Write-offs"], ...block(t.deductions), ["", "Total write-offs", null, dollars(t.deductionCents)], [], ["", "Profit", null, dollars(t.netCents)], ["", `Income tax paid for ${d.year}, whenever it was paid (not a write-off)`, null, dollars(t.taxPaidCents)], [],
    ["Car", d.car === "miles" ? "Standard mileage rate" : "Actual costs"], ["", "Miles driven", "Miles", "Counted (USD)", "Note"],
    ...d.mileRows.map((r): Cell[] => ["", `From ${r.from}`, r.miles10 / 10, dollars(d.car === "miles" ? r.cents : 0), d.car === "miles" ? `${r.rate / 10} cents a mile${r.final ? "" : ", last year's rate until the IRS posts the new one"}` : "Not counted: actual costs are written off instead"]),
  ];
}
export const lineRows = (d: AccountantData): Cell[][] => [
  ["Day", "Payee", "Details", "Amount (USD, minus is out)", "Category", "Schedule C line", "Counts", "Fee kept (USD)", "Fee's line", "Account", "Project", "Receipts in WP"],
  ...d.lines.map((l): Cell[] => [l.day, l.payee, l.detail, dollars(l.cents), l.category, l.taxLine, l.counts, l.feeCents ? dollars(l.feeCents) : null, l.feeLine, l.account, l.project, l.receipts]),
];
export const tripRows = (d: AccountantData): Cell[][] => [["Day", "Miles", "Business purpose", "From", "To", "Rate (USD a mile)"], ...d.trips.map((t): Cell[] => [t.day, t.miles, t.purpose, t.from, t.to, t.rate])];

export function accountantZip(d: AccountantData, business: string): { name: string; type: string; bytes: Uint8Array } {
  const slug = business.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "business", files: Record<string, Uint8Array> = {
    [`${d.year}-schedule-c-summary.csv`]: strToU8(csv(summaryRows(d, business))), [`${d.year}-transactions.csv`]: strToU8(csv(lineRows(d))), [`${d.year}-mileage.csv`]: strToU8(csv(tripRows(d))),
  };
  return { name: `${slug}-${d.year}-taxes.zip`, type: "application/zip", bytes: zipSync(files, { level: 6 }) };
}
