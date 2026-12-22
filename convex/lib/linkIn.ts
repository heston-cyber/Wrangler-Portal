// MT3 (Dec 22): links into the portal for someone in several businesses. An alert or an email about one business's record
// opens there: the link carries `?in=<business id>`, and the website moves this device to it before it shows the page
// (switcher.go; it only ever moves someone to a business they're already in). Private link pages (a review link, an
// invoice, a signing page) need none: they open for whoever holds them, whichever business they're in (lib/functions.ts visit).
const LINK_PAGE = /^\/(?:s|i|sub|q|p|b|dl|cd|kit|cv|pk|m|call|book|guest|team\/join|x|d|email|app-handoff|account-deleted)(?:\/|$)/;

/** A portal path with the business it's for. Link pages, and links that already say (or sign someone in), stay as they are. */
export function pathIn(path: string, businessId: string, amp = "&"): string {
  const [, page, query = "", hash = ""] = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(path) ?? [];
  if (!page?.startsWith("/") || LINK_PAGE.test(page) || /[?;&](?:in|invited|reset|code)=/.test(query)) return path;
  return `${page}${query ? `${query}${amp}` : "?"}in=${businessId}${hash}`;
}

/** Every link to this portal in an email's words (or its HTML, where `&` is written `&amp;`). */
export function linksIn(body: string, site: string, businessId: string, html = false): string {
  const at = site.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return body.replace(new RegExp(`${at}(/[^\\s"'<>)]*)`, "g"), (_, path: string) => {
    const end = /[.,;:!?]*$/.exec(path)![0]; // a full stop after a link isn't part of it
    return `${site}${pathIn(path.slice(0, path.length - end.length), businessId, html ? "&amp;" : "&")}${end}`;
  });
}
