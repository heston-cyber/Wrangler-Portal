// Dec 9 (Heston, approved 13:56): addresses keep their line breaks, and a phone has its own field: on the business
// (Settings › Business), on a client's billing details and on an invoice's bill-to. They're printed on the portal's
// invoice page, PDF and receipt. Stripe's own copy of an invoice isn't given them (it wants a structured address).
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

export const ADDRESS_LINES = 5;
export const ADDRESS_CHARS = 300;
export const PHONE_CHARS = 40;

// Review (Dec 9) L3: control characters, zero-width characters and the marks that flip text direction never print as
// typed (a direction mark can make a printed address read differently); angle brackets and braces go, as elsewhere.
const UNSAFE = /[\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff<>{}]/g;
/** At most n characters, never half of a character pair (an emoji). */
const cut = (s: string, n: number) => Array.from(s).slice(0, n).join("");
const linesOf = (raw: string | null | undefined) => String(raw ?? "").replace(/\r\n?/g, "\n").replace(UNSAFE, " ").split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);

/** An address as typed, tidied: each line trimmed and its inner spaces collapsed, empty lines dropped, at most
 *  ADDRESS_LINES lines and ADDRESS_CHARS characters. "" when there's nothing. */
export function cleanAddress(raw: string | null | undefined): string {
  return cut(linesOf(raw).slice(0, ADDRESS_LINES).join("\n"), ADDRESS_CHARS).trim();
}

/** Why an address can't be kept as typed, or null. Review (Dec 9) L4: said, not silently cut (a ZIP on a sixth line
 *  would vanish from receipts). */
export function addressError(raw: string | null | undefined): string | null {
  const lines = linesOf(raw);
  if (lines.length > ADDRESS_LINES) return `Keep the address to ${ADDRESS_LINES} lines.`;
  if (Array.from(lines.join("\n")).length > ADDRESS_CHARS) return `Keep the address under ${ADDRESS_CHARS} characters.`;
  return null;
}

/** A phone as typed, on one line. Nothing is assumed about its format (extensions, other countries). */
export function cleanPhone(raw: string | null | undefined): string {
  return cut(String(raw ?? "").replace(UNSAFE, " ").replace(/\s+/g, " ").trim(), PHONE_CHARS).trim();
}

/** An address's lines, for a page or a PDF. */
export const addressLines = (a: string | null | undefined): string[] => String(a ?? "").split("\n").map((l) => l.trim()).filter(Boolean);

/** An address on one line ("P.O. Box 12, Oklahoma City, OK 73101"), for a footer or an email. null when empty. */
export const addressOneLine = (a: string | null | undefined): string | null => addressLines(a).join(", ") || null;

/** A client's billing address and phone, for an invoice's bill-to. Review (Dec 9) L2: every way a draft is made for a
 *  client starts with them (the editor, a contract, a quote, a final invoice, storage and delivery renewals). */
export async function billingPostal(ctx: QueryCtx | MutationCtx, clientId: Id<"clients"> | null | undefined): Promise<{ address?: string; phone?: string }> {
  const c = clientId ? await ctx.db.get(clientId) : null;
  return { ...(c?.billing?.address ? { address: c.billing.address } : {}), ...(c?.billing?.phone ? { phone: c.billing.phone } : {}) };
}
