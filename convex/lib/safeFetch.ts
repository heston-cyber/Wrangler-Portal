"use node";
// C-181: opening an address someone put in a message, from the server, without it ever reaching anything private.
//   - https only, on its usual port, to a name on the public internet (linkTags.ts okUrl), and not a one-time or keyed link (mayLook);
//   - the name is looked up here and every address it has must be a public one; the connection is then made to the address
//     that was checked (the check is the connection's own lookup), so a name that changes its answer in between gains nothing;
//   - a redirect is followed by hand, at most three times, each one checked the same way from the start;
//   - no cookies, no sign-in, nothing about who asked; a limit on time and on size; packed (compressed) answers refused.
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request } from "node:https";
import { BlockList, isIPv4, isIPv6, type LookupFunction } from "node:net";
import { mayLook } from "./linkTags";

const no4 = new BlockList(), yes6 = new BlockList(), no6 = new BlockList();
for (const [a, n] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.31.196.0", 24], ["192.52.193.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["192.175.48.0", 24], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) no4.addSubnet(a, n, "ipv4");
yes6.addSubnet("2000::", 3, "ipv6"); // the public part of IPv6: loopback, private, link-local, mapped and translated addresses are all outside it
for (const [a, n] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20], ["2620:4f:8000::", 48]] as const) no6.addSubnet(a, n, "ipv6");
/** Whether an address is on the public internet. */
export function isPublic(ip: string): boolean {
  if (isIPv4(ip)) return !no4.check(ip, "ipv4");
  return isIPv6(ip) && !ip.includes("%") && yes6.check(ip, "ipv6") && !no6.check(ip, "ipv6");
}

type Resolve = (host: string, done: (e: Error | null, found: LookupAddress[]) => void) => void;
const resolve: Resolve = (host, done) => dnsLookup(host, { all: true, verbatim: true }, (e, found) => done(e, found));
/** The connection's own lookup: refuses a name when any address it has isn't public. */
export const guarded = (find: Resolve = resolve): LookupFunction => (host, options, done) => find(host, (e, found) => {
  const bad = e ?? (!found.length || !found.every((a) => isPublic(a.address)) ? new Error("Not a public address.") : null);
  if (bad) { done(bad, "", 0); return; }
  if (options.all) (done as unknown as (e: null, all: LookupAddress[]) => void)(null, found); else done(null, found[0].address, found[0].family);
});

export type Got = { url: string; type: string; body: Uint8Array };
type Ask = { types: RegExp; max: number; /** a page's first part is enough */ part?: boolean; until: AbortSignal; /** tests only */ via?: { lookup?: LookupFunction; port?: number; ca?: string } };
type Answer = { to: string } | { got: Got } | null;

function once(u: URL, a: Ask): Promise<Answer> {
  return new Promise((done) => {
    const end = (x: Answer) => { done(x); req.destroy(); };
    const req = request({
      host: u.hostname, servername: u.hostname, port: a.via?.port ?? 443, path: `${u.pathname}${u.search}`, method: "GET", agent: false, signal: a.until, lookup: a.via?.lookup ?? guarded(), maxHeaderSize: 32_768,
      ...(a.via?.ca ? { ca: a.via.ca } : {}),
      headers: { Host: u.host, "User-Agent": "Mozilla/5.0 (compatible; LinkPreview/1.0)", Accept: a.part ? "text/html,application/xhtml+xml" : "*/*", "Accept-Encoding": "identity", "Accept-Language": "en" },
    }, (res) => {
      const code = res.statusCode ?? 0, type = String(res.headers["content-type"] ?? "").trim();
      if (code >= 300 && code < 400) { end(res.headers.location ? { to: res.headers.location } : null); return; }
      const packed = String(res.headers["content-encoding"] ?? "identity").toLowerCase() !== "identity", size = Number(res.headers["content-length"] ?? 0);
      if (code !== 200 || packed || !a.types.test(type) || (!a.part && size > a.max)) { end(null); return; }
      const parts: Buffer[] = [];
      let n = 0;
      const whole = () => ({ got: { url: u.href, type, body: new Uint8Array(Buffer.concat(parts).subarray(0, a.max)) } });
      res.on("data", (b: Buffer) => { parts.push(b); n += b.length; if (n > a.max) end(a.part ? whole() : null); });
      res.on("end", () => end(res.complete ? whole() : null));
      res.on("error", () => end(null));
    });
    req.on("error", () => done(null)); // refused by the lookup, out of time, or it just didn't answer
    // However else it ends (a site that answers "switching protocols" gives neither an answer nor an error), it ends here.
    req.on("close", () => done(null));
    a.until.addEventListener("abort", () => done(null), { once: true });
    req.end();
  });
}
/** What's at an address, or null. Never throws, and never says why: the caller has nothing to pass on. */
export async function safeGet(from: string, a: Ask): Promise<Got | null> {
  let next = from;
  for (let hop = 0; hop <= 3; hop++) {
    const u = mayLook(next);
    if (!u || a.until.aborted) return null;
    const r = await once(u, a);
    if (!r) return null;
    if ("got" in r) return r.got;
    try { next = new URL(r.to, u).href; } catch { return null; }
  }
  return null;
}
