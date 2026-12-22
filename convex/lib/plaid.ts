// Budget (B4): talking to Plaid, the service that connects a bank (BG-D1). Only actions call it. The keys are Convex settings:
// PLAID_CLIENT_ID, PLAID_SECRET, PLAID_ENV and BANK_SECRET_KEY. Without PLAID_ENV=production it's Plaid's sandbox, whose banks and money are
// made up, so no real bank can be reached until Heston sets that.
//
// Read-only: "transactions" is the only product asked for, so no key here can move money. The person signs in on Plaid's own
// page (Hosted Link), so WP never sees a bank password and runs none of Plaid's code on its own pages.
import { canSeal } from "./secretBox";
import { cleanPayee, isDay } from "./money";
import type { FileRow } from "./bankFile";

export type PlaidEnv = "sandbox" | "production";
const HOST: Record<PlaidEnv, string> = { sandbox: "https://sandbox.plaid.com", production: "https://production.plaid.com" };
export const plaidEnv = (): PlaidEnv => (process.env.PLAID_ENV === "production" ? "production" : "sandbox");
/** What the banks' access keys are locked with: BANK_SECRET_KEY, which nothing else uses, so changing another key can't strand a
 *  bank's access where nobody can end it. Real banks need it; without it, test ones use what the calendars do. */
export const bankLock = () => (process.env.BANK_SECRET_KEY ?? "").length >= 32 ? process.env.BANK_SECRET_KEY : undefined;
export const plaidReady = () => !!process.env.PLAID_CLIENT_ID && !!process.env.PLAID_SECRET && (!!bankLock() || (plaidEnv() === "sandbox" && canSeal()));

/** What Plaid refused, by its code only: its own words can quote what was sent. */
export class PlaidError extends Error {
  constructor(readonly code: string, readonly type: string) { super(`Plaid: ${code}`); }
}
export async function plaid<T = Record<string, unknown>>(path: string, body: Record<string, unknown>): Promise<T> {
  let r: Response, j: Record<string, unknown>;
  try {
    r = await fetch(`${HOST[plaidEnv()]}${path}`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(60_000), body: JSON.stringify(body),
      headers: { "content-type": "application/json", "plaid-version": "2020-09-14", "plaid-client-id": process.env.PLAID_CLIENT_ID ?? "", "plaid-secret": process.env.PLAID_SECRET ?? "" },
    });
    j = await r.json() as Record<string, unknown>;
  } catch { throw new PlaidError("NO_ANSWER", "NETWORK"); }
  if (!r.ok) throw new PlaidError(code(j?.error_code) || `HTTP_${r.status}`, code(j?.error_type) || "HTTP");
  return j as T;
}
const code = (x: unknown) => (typeof x === "string" ? x.replace(/[^A-Z0-9_]/g, "").slice(0, 60) : "");

/** login: the person signs in again (Plaid's update mode). gone: the access itself has ended, so it's connected afresh.
 *  later: Plaid or the bank is having trouble, and the next check tries again. */
export function troubleOf(e: unknown): "login" | "gone" | "later" {
  if (!(e instanceof PlaidError)) return "later";
  if (/^(ITEM_NOT_FOUND|INVALID_ACCESS_TOKEN|USER_PERMISSION_REVOKED|ACCESS_NOT_GRANTED)$/.test(e.code)) return "gone";
  return /^(ITEM_LOGIN_REQUIRED|INVALID_CREDENTIALS|INVALID_MFA|INVALID_UPDATED_USERNAME|INSUFFICIENT_CREDENTIALS|ITEM_LOCKED|USER_SETUP_REQUIRED|USER_INPUT_TIMEOUT|NO_ACCOUNTS)$/.test(e.code) ? "login" : "later";
}

// ---------- Plaid's records, made into WP's ----------
export type PlaidAccount = { account_id: string; name?: string | null; official_name?: string | null; mask?: string | null; type?: string; subtype?: string | null; balances?: { current?: number | null; iso_currency_code?: string | null } | null };
export type PlaidTransaction = { transaction_id: string; account_id: string; amount: number; date: string; pending?: boolean; name?: string | null; merchant_name?: string | null; original_description?: string | null; iso_currency_code?: string | null };
export type BankAccount = { id: string; name: string; kind: "checking" | "savings" | "card" | "other"; last4?: string; cents?: number };
export type BankRow = FileRow & { key: string; id: string; account: string; payee?: string };

const toCents = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? Math.round(n * 100) : null);
/** Four digits only, never more: some banks give a longer mask. */
const lastFour = (m: unknown) => { const d = typeof m === "string" ? m.replace(/\D/g, "") : ""; return d.length >= 4 ? d.slice(-4) : undefined; };
/** Checking, savings and cards. Loans and investments aren't money in and out, so they're left out. */
export function accountOf(a: PlaidAccount): BankAccount | null {
  if (a.type !== "depository" && a.type !== "credit") return null;
  const last4 = lastFour(a.mask), cents = a.balances?.iso_currency_code === "USD" ? toCents(a.balances.current) : null;
  return {
    id: a.account_id, name: (a.name || a.official_name || "Account").slice(0, 60), ...(last4 ? { last4 } : {}), ...(cents !== null ? { cents } : {}),
    kind: a.type === "credit" ? "card" : a.subtype === "checking" ? "checking" : a.subtype === "savings" || a.subtype === "money market" ? "savings" : "other",
  };
}
/** A posted transaction as a line. Pending ones wait: they can change or vanish, and Plaid sends a new one when they post.
 *  Plaid writes money out as more than zero; WP writes it as less. "foreign": not US dollars, so it can't be added up. */
export function rowOf(t: PlaidTransaction, keyFor: (id: string) => string): BankRow | "foreign" | null {
  if (t.pending || !t.transaction_id || !isDay(t.date)) return null;
  const cents = toCents(t.amount);
  if (!cents) return null;
  if (t.iso_currency_code !== "USD") return "foreign";
  const text = (t.original_description || t.name || t.merchant_name || "No description").slice(0, 200), payee = t.merchant_name?.trim().slice(0, 80);
  return { id: t.transaction_id, account: t.account_id, day: t.date, cents: -cents, text, key: keyFor(t.transaction_id), ...(payee && cleanPayee(text) !== payee ? { payee } : {}) };
}
