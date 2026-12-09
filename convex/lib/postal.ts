// Dec 9 (Heston, approved 13:56): addresses keep their line breaks, and a phone has its own field: on the business
// (Settings › Business), on a client's billing details and on an invoice's bill-to. They're printed on the portal's
// invoice page, PDF and receipt. Stripe's own copy of an invoice isn't given them (it wants a structured address).

export const ADDRESS_LINES = 5;
export const ADDRESS_CHARS = 300;
export const PHONE_CHARS = 40;

/** An address as typed, tidied: each line trimmed and its inner spaces collapsed, empty lines dropped, at most
 *  ADDRESS_LINES lines and ADDRESS_CHARS characters. "" when there's nothing. */
export function cleanAddress(raw: string | null | undefined): string {
  const lines = String(raw ?? "").split(/\r\n|\r|\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, ADDRESS_LINES);
  return lines.join("\n").slice(0, ADDRESS_CHARS).trim();
}

/** A phone as typed, on one line. Nothing is assumed about its format (extensions, other countries). */
export function cleanPhone(raw: string | null | undefined): string {
  return String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, PHONE_CHARS);
}

/** An address's lines, for a page or a PDF. */
export const addressLines = (a: string | null | undefined): string[] => String(a ?? "").split("\n").map((l) => l.trim()).filter(Boolean);

/** An address on one line ("P.O. Box 12, Oklahoma City, OK 73101"), for a footer or an email. null when empty. */
export const addressOneLine = (a: string | null | undefined): string | null => addressLines(a).join(", ") || null;
