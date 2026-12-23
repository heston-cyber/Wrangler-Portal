// Marketing › Threads (Dec 22): email blasts.
//   TH1 people: only added with how they asked; reading a pasted list; tags; the business can't turn anyone back on
//   TH2 the email: words escaped, first name, button, address, unsubscribe in both parts and headers
//   TH3 Send: only the owner, only what they were looking at, only with its own sending account, a day's limit
//   TH4 a send in groups: each person once, whoever left meanwhile is skipped, a lost answer never sends twice
//   TH5 one bad address doesn't hold up the rest; a used-up plan stops it and says so
//   TH6 the unsubscribe link: a button first, then done, undo, and never for a bounced address
//   TH7 what came back: only when signed; bounces and complaints turn people off; a bad list stops itself
//   TH9 (the review, Dec 22) who gets it is fixed at Send; a send never says sent when it wasn't; a copy leaves out
//       whoever got the first one; a send that went quiet starts again
//   TH10 (the second review) nobody gets an email and its copy, whenever it was copied; the day's limit is given back;
//       a long email's small groups are watched too; ten bad addresses at the front don't block the rest
//   TH8 the preview emails only the allowed addresses; another business reaches nothing
import { ALL_BLASTS_A_DAY, allBlastsKey } from "../convex/lib/newLimits";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { internal } from "../convex/_generated/api";
import { world as base } from "./payHarness";
import { okEmail, readPeople } from "../convex/lib/contacts";
import { fill, letterBody } from "../convex/lib/blastMail";
import { signedOk } from "../convex/mktThreads";
import { PERMS } from "../convex/lib/perms";

const api = anyApi;
const SECRET = `whsec_${btoa("a-test-secret-of-24-bytes")}`;
const p = (text: string, marks?: unknown[]) => ({ type: "paragraph", content: [{ type: "text", text, ...(marks ? { marks } : {}) }] });
const doc = (...content: unknown[]) => JSON.stringify({ type: "doc", content });
const env = (on: boolean) => {
  vi.stubEnv("BLAST_RESEND_API_KEY", on ? "re_blast" : ""); vi.stubEnv("BLAST_FROM_DOMAIN", on ? "news.example.com" : ""); vi.stubEnv("BLAST_WEBHOOK_SECRET", on ? SECRET : "");
  vi.stubEnv("CONVEX_SITE_URL", "https://site.example"); vi.stubEnv("RESEND_API_KEY", "re_main"); vi.stubEnv("EMAIL_ONLY_TO", "");
};
type Mail = { from: string; to: string[]; subject: string; html: string; text: string; reply_to: string; headers: Record<string, string>; tags: { name: string; value: string }[] };
type Req = { url: string; key: string; auth: string; mails: Mail[] };
/** The email service: keeps each key's request, as the real one does. `say` answers before it does. */
function service(say: (r: Req, n: number) => { status: number; body?: unknown; lose?: boolean } | null = () => null) {
  const asked: Req[] = [], inbox: Mail[] = [], keys = new Map<string, { body: string; ids: { id: string }[] }>();
  vi.stubGlobal("fetch", async (url: string, init: { headers: Record<string, string>; body: string }) => {
    const r: Req = { url: String(url), key: init.headers["Idempotency-Key"]!, auth: init.headers.Authorization!, mails: JSON.parse(init.body) };
    asked.push(r);
    const no = say(r, asked.length);
    if (no && !no.lose) return new Response(JSON.stringify(no.body ?? {}), { status: no.status });
    const was = keys.get(r.key);
    if (was && was.body !== init.body) return new Response(JSON.stringify({ name: "invalid_idempotent_request" }), { status: 409 });
    if (!was) { inbox.push(...r.mails); keys.set(r.key, { body: init.body, ids: r.mails.map((_, i) => ({ id: `${r.key}-${i}` })) }); }
    if (no?.lose) throw new TypeError("connection lost");
    return new Response(JSON.stringify({ data: keys.get(r.key)!.ids }), { status: 200 });
  });
  return { asked, inbox };
}
async function world() {
  const w = await base();
  const B = await w.t.run(async (ctx) => (await ctx.db.query("businesses").withIndex("by_slug", (q) => q.eq("slug", "other")).unique())!._id);
  await w.t.run(async (ctx) => { await ctx.db.patch(w.A, { name: "Northline", emailFromName: undefined, address: "1 Main St\nTulsa, OK 74103" }); });
  return { ...w, B };
}
type W = Awaited<ReturnType<typeof world>>;
const people = (n: number) => Array.from({ length: n }, (_, i) => ({ email: `p${i}@list.example`, name: `Person ${i}` }));
const add = async (w: W, list: { email: string; name: string }[], o: Record<string, unknown> = {}) => { let last; for (let i = 0; i < list.length; i += 500) last = await w.heston.mutation(api.mktPeople.add, { people: list.slice(i, i + 500), how: "Signed up at the open house", sure: true, ...o }); return last; };
async function blast(w: W, o: Record<string, unknown> = {}) {
  const id = await w.heston.mutation(api.mktThreads.create, {});
  await w.heston.mutation(api.mktThreads.save, { blastId: id, rev: 1, subject: "Spring news", preview: "What we made", body: doc(p("Hi {first name}, come see.")), button: null, tags: [], ...o });
  return id as string;
}
const row = (w: W, id: string) => w.t.run(async (ctx) => (await ctx.db.get(id as Id<"mktBlasts">))!);
const sends = (w: W) => w.t.run(async (ctx) => ctx.db.query("mktBlastSends").collect());
const contact = (w: W, email: string) => w.t.run(async (ctx) => (await ctx.db.query("mktContacts").collect()).find((c) => c.email === email)!);
const send = (w: W, id: string, count: number, rev = 2) => w.heston.mutation(api.mktThreads.send, { blastId: id, rev, count });
const step = async (w: W, id: string) => w.t.action(internal.mktThreads.step, { asBusiness: w.A, blastId: id, beat: (await row(w, id)).beat } as never);
const run = async (w: W) => { await w.t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(61_000)); };
const patch = (w: W, id: string, f: (x: Awaited<ReturnType<typeof row>>) => Record<string, unknown>) => w.t.run(async (ctx) => { const x = (await ctx.db.get(id as Id<"mktBlasts">))!; await ctx.db.patch(x._id, f(x)); });
async function teamUser(w: W) {
  const sub = await w.t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email: "mia@x.example", name: "Mia", role: "team", emailVerificationTime: 0 });
    await ctx.db.insert("memberships", { businessId: w.A, email: "mia@x.example", userId: u, role: "team", teamRole: "producer", perms: Object.fromEntries(PERMS.map((x) => [x, x === "marketing"])), createdAt: 1 });
    return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 90 * 86_400_000 })}`;
  });
  return w.t.withIdentity({ subject: sub });
}
async function signed(body: string, at = Math.floor(Date.now() / 1000), id = "msg_1") {
  const k = await crypto.subtle.importKey("raw", Uint8Array.from(atob(SECRET.slice(6)), (c) => c.charCodeAt(0)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`${id}.${at}.${body}`)))));
  return { "svix-id": id, "svix-timestamp": String(at), "svix-signature": `v1,AAAA v1,${sig}` };
}
const back = async (w: W, type: string, sendId: string, bounce?: unknown) => { const body = JSON.stringify({ type, data: { tags: { send: sendId }, ...(bounce ? { bounce } : {}) } }); return w.t.fetch("/blast/events", { method: "POST", body, headers: await signed(body) }); };

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }); vi.setSystemTime(new Date().setUTCHours(12, 0, 0, 0)); env(true); }); // noon: sending moves the clock on a few minutes, and just before midnight UTC the day's limit started again (seen Dec 22)
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("MT4: a paused business, and a new one", () => {
  const pause = (w: W) => w.t.run((ctx) => ctx.db.insert("businessPauses", { businessId: w.A, at: 1, by: "a@b.example", reason: "Not paid" }));
  test("pausing stops an email that's going out, and it carries on only when the owner says; unsubscribing works meanwhile", async () => {
    const w = await world(), { inbox } = service();
    await add(w, people(3));
    const id = await blast(w);
    await send(w, id, 3);
    const p = await pause(w);
    await run(w);
    expect(inbox).toEqual([]);
    expect(await row(w, id)).toMatchObject({ status: "stopped", note: expect.stringMatching(/paused/) });
    const key = (await contact(w, "p0@list.example")).key;
    expect((await w.t.fetch(`/blast/stop?k=${key}`, { method: "POST" })).status).toBe(200);
    expect((await contact(w, "p0@list.example")).status).toBe("off");
    await expect(w.heston.mutation(api.mktThreads.carryOn, { blastId: id })).rejects.toThrow(/paused/);
    await w.t.run((ctx) => ctx.db.patch(p, { endedAt: 2 }));
    await run(w);
    expect((await row(w, id)).status).toBe("stopped");
    await w.heston.mutation(api.mktThreads.carryOn, { blastId: id });
    await run(w);
    expect((await row(w, id)).status).toBe("sent");
  });
  test("on starting limits, each person counts as one of the day's 50 emails", async () => {
    const w = await world();
    service();
    await w.t.run((ctx) => ctx.db.patch(w.A, { newLimits: true }));
    await add(w, people(51));
    const id = await blast(w);
    await expect(send(w, id, 51)).rejects.toThrow(/50 emails a day/);
    const c = await contact(w, "p0@list.example");
    await w.heston.mutation(api.mktPeople.stop, { contactId: c._id });
    await send(w, id, 50);
    expect(await w.heston.query(api.limits.mine, {})).toMatchObject({ used: { emails: 50 } });
    await run(w);
    expect((await row(w, id)).status).toBe("sent");
    const again = await blast(w);
    await expect(send(w, again, 50)).rejects.toThrow(/0 left today/);
    await expect(w.heston.action(api.mktThreads.test, { blastId: again })).rejects.toThrow(/0 left today/); // a test is an email too
  });
  test("new businesses have one day's ceiling between them for blasts, given back when one stops", async () => {
    const w = await world();
    service();
    await w.t.run((ctx) => ctx.db.patch(w.A, { newLimits: true }));
    await add(w, people(20));
    const day = Math.floor(Date.now() / 86_400_000), all = () => w.t.run(async (ctx) => (await ctx.db.query("rateLimits").collect()).find((r) => r.key === allBlastsKey(day)));
    await w.t.run((ctx) => ctx.db.insert("rateLimits", { key: allBlastsKey(day), count: ALL_BLASTS_A_DAY - 19, hour: 0 }));
    const id = await blast(w);
    await expect(send(w, id, 20)).rejects.toThrow(/all the email blasts/);
    await w.t.run(async (ctx) => { await ctx.db.patch((await ctx.db.query("rateLimits").collect()).find((r) => r.key === allBlastsKey(day))!._id, { count: 5 }); });
    await send(w, id, 20);
    expect((await all())!.count).toBe(25);
    await w.t.run((ctx) => ctx.db.patch(w.A, { newLimits: undefined })); // limits lifted while it's going: what it took still goes back
    await w.heston.mutation(api.mktThreads.stop, { blastId: id });
    expect((await all())!.count).toBe(5);
  });
});

describe("Threads", () => {
  test("TH1 people are added with how they asked, and nobody can be turned back on", async () => {
    expect(readPeople('Name,Email\nMaya Brooks <Maya@List.example>\nsam@x.co, Sam Lee\nOrtiz, Ana,ana@x.co\nJo\tjo@x.co\t(918) 555-0100\na@x.co; b@x.co\nmaya@list.example\nnot an address\nbad@x')).toEqual({
      people: [{ email: "maya@list.example", name: "Maya Brooks" }, { email: "sam@x.co", name: "Sam Lee" }, { email: "ana@x.co", name: "Ortiz Ana" }, { email: "jo@x.co", name: "Jo" }, { email: "a@x.co", name: "" }, { email: "b@x.co", name: "" }], bad: ["not an address", "bad@x"] });
    for (const bad of ["a@b", "a b@x.co", "a@x.co,b@x.co", "é@x.co", "a..b@x.co", ".a@x.co", "a@-x.co", "a@x.co\nbcc:z@z.co", "<a@x.co>"]) expect(okEmail(bad)).toBe(false);
    const w = await world();
    await expect(add(w, people(1), { sure: false })).rejects.toThrow(/asked to hear/);
    await expect(add(w, people(1), { how: "  " })).rejects.toThrow(/asked to hear/);
    expect(await add(w, [...people(2), { email: "nope", name: "" }], { tags: ["#News"] })).toEqual({ added: 2, already: 0, off: 0, bad: 1 });
    expect(await add(w, people(1), { tags: ["Promo"] })).toEqual({ added: 0, already: 1, off: 0, bad: 0 });
    let got = await w.heston.query(api.mktPeople.list, {});
    expect(got).toMatchObject({ on: 2, off: 0, tags: [{ name: "News", count: 2 }, { name: "Promo", count: 1 }] });
    expect(JSON.stringify(got)).not.toMatch(/"key"/);
    expect(await w.heston.query(api.mktPeople.reach, { tags: ["promo"] })).toBe(1);
    expect((await w.heston.query(api.mktPeople.list, { text: "person 1" })).people).toHaveLength(1);
    const c = await contact(w, "p0@list.example");
    await w.heston.mutation(api.mktPeople.stop, { contactId: c._id });
    await w.heston.mutation(api.mktPeople.remove, { contactId: c._id });
    // Added again: still off, and still off after that.
    expect(await add(w, people(1))).toEqual({ added: 0, already: 0, off: 1, bad: 0 });
    expect(await w.heston.query(api.mktPeople.reach, { tags: [] })).toBe(1);
    // Someone removed (who hadn't said stop) can be added again, with a new yes.
    const d = await contact(w, "p1@list.example");
    await w.heston.mutation(api.mktPeople.remove, { contactId: d._id });
    expect(await contact(w, "p1@list.example")).toMatchObject({ removedAt: expect.any(Number), key: d.key });
    expect((await contact(w, "p1@list.example")).name).toBeUndefined();
    expect(await add(w, [people(2)[1]!])).toMatchObject({ added: 1 });
    got = await w.heston.query(api.mktPeople.list, { show: "off" });
    expect(got.people).toEqual([]);
    // Client records can be picked from, but only by someone with Clients.
    await w.t.run(async (ctx) => { await ctx.db.insert("clientPeople", { businessId: w.A, clientId: w.harbor, email: "Lena@List.example", name: "Lena", role: "contact", createdAt: 0 }); });
    expect((await w.heston.query(api.mktPeople.fromClients, {})).map((x: { email: string }) => x.email)).toContain("lena@list.example");
    await expect((await teamUser(w)).query(api.mktPeople.fromClients, {})).rejects.toThrow(/Not allowed/);
  });

  test("TH2 the email: safe words, first name, address and unsubscribe", async () => {
    expect([fill("Hi {first name}!", "Maya Brooks"), fill("Hi {First_Name}", null), fill("Hi {first name}", "$& <b>")]).toEqual(["Hi Maya!", "Hi there", "Hi $&"]);
    const out = letterBody(doc({ type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "<script>x</script>" }] }, p("Our site", [{ type: "link", attrs: { href: "https://x.co/?a=1&b=\"2" } }, { type: "bold" }]), p("bad", [{ type: "link", attrs: { href: "javascript:alert(1)" } }]),
      { type: "orderedList", attrs: { start: 3 }, content: [{ type: "listItem", content: [p("three")] }, { type: "listItem", content: [p("four")] }] }, { type: "noteImage", attrs: { fileId: "f", alt: 'A "still"' } }, { type: "noteImage", attrs: { fileId: "gone" } }), { accent: "#FF0000", pictures: { f: "https://pics.example/1" } });
    expect(out.html).toContain("&lt;script&gt;"); expect(out.html).not.toMatch(/<script|javascript:|gone/);
    expect(out.html).toContain('href="https://x.co/?a=1&amp;b=&quot;2"'); expect(out.html).toContain('alt="A &quot;still&quot;"');
    expect(out.text).toContain("3. three\n4. four"); expect(out.text).toContain("Our site (https://x.co/");
    const w = await world(), s = service();
    await add(w, [{ email: "maya@list.example", name: "Maya Brooks" }]);
    const id = await blast(w, { subject: "{first name}, spring news", button: { label: "", url: "x.co/spring" } });
    expect(await w.heston.query(api.mktThreads.preview, { blastId: id })).toMatchObject({ subject: "Heston, spring news", heavy: false, from: "Northline <hello@news.example.com>" });
    await send(w, id, 1); await run(w);
    const c = await contact(w, "maya@list.example"), m = s.inbox[0]!, stop = `https://site.example/blast/stop?k=${c.key}&s=${(await sends(w))[0]!._id}`;
    expect(s.asked[0]).toMatchObject({ url: "https://api.resend.com/emails/batch", auth: "Bearer re_blast" });
    expect(m).toMatchObject({ to: ["maya@list.example"], subject: "Maya, spring news", from: "Northline <hello@news.example.com>", headers: { "List-Unsubscribe": `<${stop}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } });
    for (const x of [m.html, m.text]) { expect(x).toContain("Hi Maya, come see."); expect(x).toContain("1 Main St, Tulsa, OK 74103"); expect(x).toContain("marketing email"); expect(x).toContain("https://x.co/spring"); }
    expect(m.html).toContain(stop.replace("&", "&amp;")); expect(m.text).toContain(stop);
  });

  test("TH3 Send: the owner's, what they were looking at, its own account, a day's limit", async () => {
    const w = await world(), s = service();
    await add(w, people(3));
    const id = await blast(w), mia = await teamUser(w);
    await expect(mia.mutation(api.mktThreads.send, { blastId: id, rev: 2, count: 3 })).rejects.toThrow(/Not allowed/);
    await expect(send(w, id, 2)).rejects.toThrow(/would now go to 3 people/);
    await expect(send(w, id, 3, 1)).rejects.toThrow(/changed somewhere else/);
    for (const off of ["BLAST_RESEND_API_KEY", "BLAST_FROM_DOMAIN", "BLAST_WEBHOOK_SECRET"]) { vi.stubEnv(off, ""); await expect(send(w, id, 3)).rejects.toThrow(/isn't set up/); env(true); }
    for (const [k, x] of [["BLAST_RESEND_API_KEY", "re_main"], ["BLAST_RESEND_API_KEY", "re_main\n"], ["BLAST_FROM_DOMAIN", "wranglerportal.com"]] as const) { vi.stubEnv(k, x); await expect(send(w, id, 3)).rejects.toThrow(/isn't set up/); env(true); } // never the portal's own key or domain
    await w.t.run(async (ctx) => { await ctx.db.patch(w.A, { address: undefined }); });
    await expect(send(w, id, 3)).rejects.toThrow(/postal address/);
    await w.t.run(async (ctx) => { await ctx.db.patch(w.A, { address: "1 Main St" }); });
    const empty = await blast(w, { body: doc({ type: "paragraph" }), preview: "" }); await expect(send(w, empty, 3)).rejects.toThrow(/no words/);
    const nobody = await blast(w, { tags: ["Nobody"] }); await expect(send(w, nobody, 0)).rejects.toThrow(/Nobody on your list/);
    expect(s.asked).toEqual([]);
    // A test goes to the person asking, and nobody else.
    expect(await mia.action(api.mktThreads.test, { blastId: id })).toEqual({ to: "mia@x.example" });
    expect(s.inbox.map((m) => [m.to, m.subject])).toEqual([[["mia@x.example"], "Test: Spring news"]]);
    await send(w, id, 3);
    await expect(send(w, id, 3)).rejects.toThrow(/already sent/);
    await expect(w.heston.mutation(api.mktThreads.save, { blastId: id, rev: 2, subject: "New", preview: "", body: doc(p("x")), button: null, tags: [] })).rejects.toThrow(/Copy it/);
    await expect(w.heston.mutation(api.mktThreads.remove, { blastId: id })).rejects.toThrow(/record of who got it/);
    await expect(send(w, await blast(w), 3)).rejects.toThrow(/still going out/);
    await run(w);
    await w.t.run(async (ctx) => { const r = (await ctx.db.query("rateLimits").collect()).find((x) => x.key.startsWith("blast:"))!; expect(r.count).toBe(3); await ctx.db.patch(r._id, { count: 1998 }); });
    await expect(send(w, await blast(w), 3)).rejects.toThrow(/2,000 people a day/);
    const copy = await w.heston.mutation(api.mktThreads.create, { copyOf: id });
    expect(await w.heston.query(api.mktThreads.get, { blastId: copy })).toMatchObject({ status: "draft", subject: "Spring news", counts: { sent: 0 } });
  });

  test("TH4 groups of 100: each person once, whoever left is skipped, a lost answer never sends twice", async () => {
    const w = await world();
    await add(w, people(230));
    const s = service((_r, n) => (n === 2 ? { status: 200, lose: true } : null)), id = await blast(w);
    await send(w, id, 230);
    // The first group goes; then someone in the last group unsubscribes, and someone new says yes.
    await step(w, id);
    await w.t.mutation(internal.mktPeople.choose, { key: (await contact(w, "p229@list.example")).key, on: false });
    vi.advanceTimersByTime(5); await add(w, [{ email: "late@list.example", name: "" }]);
    await run(w);
    const to = s.inbox.map((m) => m.to[0]);
    expect(to).toHaveLength(229); expect(new Set(to).size).toBe(229);
    expect(to).not.toContain("p229@list.example"); expect(to).not.toContain("late@list.example");
    expect(await row(w, id)).toMatchObject({ status: "sent", counts: { sent: 229, failed: 0 } });
    expect((await sends(w)).filter((x) => x.state !== "sent").map((x) => [x.email, x.state])).toEqual([["p229@list.example", "skipped"]]);
    expect(s.asked.every((r) => r.mails.length <= 100)).toBe(true);
  });

  test("TH4b stopped and carried on; a try nobody answered for a day isn't tried again", async () => {
    const w = await world();
    await add(w, people(150));
    const s = service((_r, n) => (n === 1 ? { status: 500 } : null)), id = await blast(w), mia = await teamUser(w);
    await send(w, id, 150);
    await step(w, id);
    await mia.mutation(api.mktThreads.stop, { blastId: id });
    await run(w);
    expect(s.inbox).toHaveLength(0); expect((await row(w, id)).status).toBe("stopped");
    await expect(mia.mutation(api.mktThreads.carryOn, { blastId: id })).rejects.toThrow(/Not allowed/);
    await w.t.run(async (ctx) => { const x = (await ctx.db.get(id as Id<"mktBlasts">))!; await ctx.db.patch(x._id, { pending: { ...x.pending!, at: x.pending!.at - 21 * 3_600_000 } }); });
    await w.heston.mutation(api.mktThreads.carryOn, { blastId: id }); await run(w);
    expect(s.inbox).toHaveLength(50); // the first 100 may have arrived before; nobody gets it twice
    expect(await row(w, id)).toMatchObject({ status: "sent", counts: { sent: 50, failed: 100 } });
  });

  test("TH5 one bad address goes alone; a used-up plan stops it and carries on later", async () => {
    const w = await world();
    await add(w, people(5));
    let full = true;
    const s = service((r) => (r.mails.some((m) => m.to[0] === "p2@list.example") ? { status: 422, body: { name: "validation_error", message: "Invalid `to` field" } } : r.mails[0]!.to[0] === "p4@list.example" && full ? { status: 429, body: { name: "daily_quota_exceeded" } } : null));
    const id = await blast(w);
    await send(w, id, 5); await run(w);
    expect(await row(w, id)).toMatchObject({ status: "stopped", note: expect.stringMatching(/limit for now is used up/), counts: { sent: 3, failed: 1 } });
    full = false;
    await w.t.run(async (ctx) => { const x = (await ctx.db.get(id as Id<"mktBlasts">))!; await ctx.db.patch(x._id, { pending: { ...x.pending!, at: x.pending!.at - 25 * 3_600_000 } }); });
    await w.heston.mutation(api.mktThreads.carryOn, { blastId: id }); await run(w);
    expect(await row(w, id)).toMatchObject({ status: "sent", counts: { sent: 4, failed: 1 } });
    expect(s.inbox.map((m) => m.to[0]).sort()).toEqual(["p0@list.example", "p1@list.example", "p3@list.example", "p4@list.example"]);
    // A refused key stops at once and says so.
    service(() => ({ status: 403, body: { name: "invalid_from_address" } }));
    const two = await blast(w); await send(w, two, 5); await run(w);
    expect(await row(w, two)).toMatchObject({ status: "stopped", note: expect.stringMatching(/refused the sending address/) });
  });

  test("TH6 the unsubscribe link asks first, does it, and can be undone by them", async () => {
    const w = await world(); service();
    await add(w, people(1));
    const id = await blast(w); await send(w, id, 1); await run(w);
    const c = await contact(w, "p0@list.example"), s = (await sends(w))[0]!, at = `/blast/stop?k=${c.key}&s=${s._id}`;
    const status = async () => (await contact(w, "p0@list.example")).status;
    const ask = await w.t.fetch(at, { method: "GET" });
    expect(await ask.text()).toContain("Stop emails from Northline?"); expect(await status()).toBe("on"); // a mail scanner opening it changes nothing
    expect((await w.t.fetch(at, { method: "POST", body: "List-Unsubscribe=One-Click" })).status).toBe(200);
    await w.t.fetch(at, { method: "POST" });
    expect(await status()).toBe("off"); expect((await row(w, id)).counts.off).toBe(1);
    expect(await (await w.t.fetch(`${at}&undo=1`, { method: "POST" })).text()).toContain("back on the list"); expect(await status()).toBe("on");
    await w.t.run(async (ctx) => { await ctx.db.patch(c._id, { status: "bounced" }); });
    await w.t.fetch(`${at}&undo=1`, { method: "POST" }); expect(await status()).toBe("bounced");
    for (const bad of ["/blast/stop", "/blast/stop?k=nope", `/blast/stop?k=${"x".repeat(80)}`]) expect((await w.t.fetch(bad, { method: "POST" })).status).toBe(404);
  });

  test("TH7 what came back counts only when it's signed, and a bad list stops itself", async () => {
    const w = await world(); service();
    await add(w, people(160));
    const id = await blast(w); await send(w, id, 160);
    await step(w, id);
    const all = await sends(w), body = JSON.stringify({ type: "email.bounced", data: { tags: { send: all[0]!._id } } });
    for (const h of [{}, { ...(await signed(body)), "svix-signature": "v1,AAAA" }, await signed(`${body} `), await signed(body, Math.floor(Date.now() / 1000) - 600)]) expect((await w.t.fetch("/blast/events", { method: "POST", body, headers: h })).status).toBe(401);
    expect(await signedOk({ id: "a", at: "1", sig: "v1,x" }, "", "")).toBe(false);
    expect((await row(w, id)).counts.bounced).toBe(0);
    await back(w, "email.bounced", all[0]!._id, { type: "Transient" });
    expect((await contact(w, all[0]!.email)).status).toBe("on");
    for (let i = 0; i < 2; i++) await back(w, "email.bounced", all[0]!._id, { type: "Permanent" });
    await back(w, "email.complained", all[1]!._id);
    expect([(await contact(w, all[0]!.email)).status, (await contact(w, all[1]!.email)).status]).toEqual(["bounced", "complained"]);
    expect(await row(w, id)).toMatchObject({ status: "sending", counts: { bounced: 1, complained: 1 } });
    for (let i = 2; i < 6; i++) await back(w, "email.bounced", all[i]!._id, { type: "Permanent" });
    expect(await row(w, id)).toMatchObject({ status: "stopped", halted: true, counts: { bounced: 5 } });
    await run(w);
    expect((await row(w, id)).counts.sent).toBe(100);
    await expect(w.heston.mutation(api.mktThreads.carryOn, { blastId: id })).rejects.toThrow(/Clean the list/);
    expect((await back(w, "email.bounced", "not-an-id")).status).toBe(200);
  });

  test("TH8 the preview emails only the addresses it may; another business reaches nothing", async () => {
    const w = await world(), s = service();
    vi.stubEnv("EMAIL_ONLY_TO", "p1@list.example");
    await add(w, people(3));
    const id = await blast(w); await send(w, id, 3); await run(w);
    expect(s.inbox.map((m) => m.to[0])).toEqual(["p1@list.example"]);
    const c = await contact(w, "p0@list.example"), other = w.boss;
    expect(await other.query(api.mktThreads.list, {})).toMatchObject({ blasts: [] });
    expect(await other.query(api.mktPeople.list, {})).toMatchObject({ people: [], on: 0 });
    for (const q of ["get", "preview"]) expect(await other.query(api.mktThreads[q]!, { blastId: id })).toBeNull();
    for (const [f, a] of [[api.mktPeople.stop, { contactId: c._id }], [api.mktPeople.set, { contactId: c._id, name: "x" }], [api.mktPeople.remove, { contactId: c._id }], [api.mktThreads.create, { copyOf: id }], [api.mktThreads.stop, { blastId: id }]] as const) await expect(other.mutation(f, a)).rejects.toThrow(/isn't/);
    // The same address on both lists: stopping one business's emails leaves the other's alone.
    await other.mutation(api.mktPeople.add, { people: [{ email: "p0@list.example", name: "" }], how: "Asked", sure: true });
    await w.t.mutation(internal.mktPeople.choose, { key: c.key, on: false });
    expect(await other.query(api.mktPeople.reach, { tags: [] })).toBe(1);
  });

  test("TH9 who gets it is fixed at Send, the first group goes ahead, and a bad list can't be carried on by hand", async () => {
    const w = await world(), s = service();
    await add(w, people(250)); await add(w, people(150), { tags: ["VIP"] });
    const id = await blast(w, { tags: ["VIP"] }), other = await blast(w);
    await send(w, id, 150); await step(w, id);
    expect(s.inbox).toHaveLength(100); expect((await w.heston.query(api.mktThreads.get, { blastId: id }))!.nextAt).toBeGreaterThan(Date.now() + 9 * 60_000);
    await w.heston.mutation(api.mktThreads.stop, { blastId: id });
    await add(w, people(250), { tags: ["VIP"] }); // 100 more get the tag after Send
    await w.heston.mutation(api.mktThreads.carryOn, { blastId: id });
    await expect(send(w, other, 250)).rejects.toThrow(/still going out/);
    await run(w);
    expect(s.inbox).toHaveLength(150); expect(await row(w, id)).toMatchObject({ status: "sent", counts: { total: 150, sent: 150 } });
    // Stopped by hand, then the bounces arrive: it can't carry on.
    vi.advanceTimersByTime(86_400_000);
    await send(w, other, 250); await step(w, other); await w.heston.mutation(api.mktThreads.stop, { blastId: other });
    for (const x of (await sends(w)).filter((x) => x.blastId === other && x.state === "sent").slice(0, 6)) await back(w, "email.bounced", x._id);
    expect(await row(w, other)).toMatchObject({ status: "stopped", halted: true });
    await expect(w.heston.mutation(api.mktThreads.carryOn, { blastId: other })).rejects.toThrow(/Clean the list/);
    // A copy of it is for the people who didn't get it, unless they're put back.
    const copy = await w.heston.mutation(api.mktThreads.create, { copyOf: other });
    expect(await w.heston.query(api.mktPeople.reach, { tags: [], blastId: copy })).toBe(150);
    const again = await w.heston.mutation(api.mktThreads.create, { copyOf: copy, subject: "Mine", body: doc(p("mine")) });
    expect(await w.heston.query(api.mktThreads.get, { blastId: again })).toMatchObject({ subject: "Mine", leaveOut: true });
    await w.heston.mutation(api.mktThreads.save, { blastId: again, rev: 1, subject: "Mine", preview: "", body: doc(p("mine")), button: null, tags: [], everyone: true });
    expect(await w.heston.query(api.mktPeople.reach, { tags: [], blastId: again })).toBe(244);
    await expect(send(w, copy, 244, 1)).rejects.toThrow(/would now go to 150/);
    s.inbox.length = 0; await send(w, copy, 150, 1); await run(w);
    expect(s.inbox).toHaveLength(150); expect(s.inbox.map((m) => m.to[0])).not.toContain("p50@list.example");
  });

  test("TH9b it never says sent when it wasn't: a used key, a refused sender, a refusal after a lost answer", async () => {
    const w = await world();
    await add(w, people(3));
    // A key used before without a lost answer isn't proof that anything arrived.
    service(() => ({ status: 409, body: { name: "invalid_idempotent_request" } }));
    const a = await blast(w); await send(w, a, 3); await run(w);
    expect(await row(w, a)).toMatchObject({ status: "stopped", counts: { sent: 0, failed: 0 } });
    // The next Send of the same draft on another copy of the portal has its own keys.
    const first = (await row(w, a)).once; let s = service();
    await w.heston.mutation(api.mktThreads.carryOn, { blastId: a }); await run(w);
    expect((await row(w, a)).once).not.toBe(first); expect(s.inbox).toHaveLength(3);
    // Something wrong with every one of them: they stay unsent, and all get it once it's fixed.
    for (const body of [{ name: "invalid_from_address" }, { name: "validation_error", message: "Invalid `reply_to` field." }, { name: "validation_error", message: "Something else" }]) {
      s = service(() => ({ status: 422, body }));
      const b = await blast(w); await send(w, b, 3); await run(w);
      expect(await row(w, b)).toMatchObject({ status: "stopped", counts: { sent: 0, failed: 0 } });
      s = service(); await w.heston.mutation(api.mktThreads.carryOn, { blastId: b }); await run(w);
      expect(s.inbox).toHaveLength(3); expect(await row(w, b)).toMatchObject({ status: "sent", counts: { sent: 3 } });
    }
    // The first try arrived but its answer was lost; the second is refused. Nobody gets another.
    s = service((_r, n) => (n === 1 ? { status: 200, lose: true } : { status: 400 }));
    const c = await blast(w); await send(w, c, 3); await run(w);
    expect(s.inbox).toHaveLength(3); expect(await row(w, c)).toMatchObject({ status: "sent", counts: { sent: 0, failed: 3 } });
  });

  const twice = (inbox: Mail[]) => inbox.length - new Set(inbox.map((m) => m.to[0])).size;
  const used = (w: W) => w.t.run(async (ctx) => (await ctx.db.query("rateLimits").collect()).find((r) => r.key.startsWith("blast:"))!.count);
  test("TH10 nobody gets an email and its copy: copied while it's going out, and carried on after", async () => {
    const w = await world(), s = service();
    await add(w, people(150));
    const id = await blast(w); await send(w, id, 150); await step(w, id);
    const copy = await w.heston.mutation(api.mktThreads.create, { copyOf: id }); // still going out
    await w.heston.mutation(api.mktThreads.stop, { blastId: id });
    expect(await used(w)).toBe(100); // the 50 who didn't get it don't count towards today
    expect(await w.heston.query(api.mktPeople.reach, { tags: [], blastId: copy })).toBe(50);
    await send(w, copy, 50, 1); await run(w);
    expect([s.inbox.length, twice(s.inbox), await used(w)]).toEqual([150, 0, 150]);
    expect(await row(w, id)).toMatchObject({ status: "stopped", counts: { total: 100, sent: 100 }, note: expect.stringMatching(/copy/) });
    await w.heston.mutation(api.mktThreads.carryOn, { blastId: id }); await run(w);
    expect([s.inbox.length, twice(s.inbox), (await row(w, id)).status]).toEqual([150, 0, "sent"]);
    // Everyone put back on the copy: the first one still can't reach the rest as well.
    s.inbox.length = 0;
    const b = await blast(w); await send(w, b, 150); await step(w, b); await w.heston.mutation(api.mktThreads.stop, { blastId: b });
    const all = await w.heston.mutation(api.mktThreads.create, { copyOf: b });
    await w.heston.mutation(api.mktThreads.save, { blastId: all, rev: 1, subject: "Fixed", preview: "", body: doc(p("fixed")), button: null, tags: [], everyone: true });
    await send(w, all, 150); await run(w); await w.heston.mutation(api.mktThreads.carryOn, { blastId: b }); await run(w);
    expect(s.inbox).toHaveLength(250); expect(s.inbox.filter((m) => m.to[0] === "p149@list.example")).toHaveLength(1);
  });

  test("TH10b a copy leaves out a group that may have arrived", async () => {
    const w = await world(), s = service(() => ({ status: 200, lose: true }));
    await add(w, people(5));
    const id = await blast(w); await send(w, id, 5); await run(w);
    expect(await row(w, id)).toMatchObject({ status: "stopped", counts: { sent: 0 } }); expect(s.inbox).toHaveLength(5);
    const copy = await w.heston.mutation(api.mktThreads.create, { copyOf: id });
    expect(await w.heston.query(api.mktPeople.reach, { tags: [], blastId: copy })).toBe(0);
    await add(w, people(6)); await send(w, copy, 1, 1);
    expect(await row(w, id)).toMatchObject({ counts: { total: 5 } }); // still its own to ask about
    await w.heston.mutation(api.mktThreads.stop, { blastId: copy });
    const t = service(); await w.heston.mutation(api.mktThreads.carryOn, { blastId: copy }); await run(w);
    expect(t.inbox.map((m) => m.to[0])).toEqual(["p5@list.example"]);
  });

  test("TH10c a long email's first group is watched too, and ten bad addresses at the front hold up nobody", async () => {
    const w = await world(); let s = service();
    await add(w, people(90));
    const long = await blast(w, { body: doc(...Array.from({ length: 220 }, (_, i) => p(`${i} ${"word ".repeat(20)}`))) });
    const html = (await w.heston.query(api.mktThreads.preview, { blastId: long })).html.length;
    expect(html).toBeGreaterThan(41_000);
    await send(w, long, 90); await patch(w, long, () => ({ groups: 2 }));
    await w.t.run(async (ctx) => { for (const [i, x] of (await ctx.db.query("mktBlastSends").collect()).entries()) await ctx.db.patch(x._id, { batch: i < 45 ? 1 : 2 }); }); // as groups of 45
    await step(w, long);
    expect(s.inbox).toHaveLength(45);
    for (const x of (await sends(w)).filter((x) => x.state === "sent").slice(0, 3)) await back(w, "email.bounced", x._id);
    await run(w);
    expect(s.inbox).toHaveLength(45); expect(await row(w, long)).toMatchObject({ status: "stopped", halted: true });
    // The first ten are refused every time: it stops once, then carrying on starts with the others.
    let bad: string[] = [];
    s = service((r) => (r.mails.some((m) => bad.includes(m.to[0]!)) ? { status: 422, body: { name: "validation_error", message: "Not an address" } } : null));
    const id = await blast(w); await send(w, id, 87);
    bad = (await sends(w)).filter((x) => x.blastId === id).slice(0, 10).map((x) => x.email);
    for (let i = 0; i < 100 && (await row(w, id)).status === "sending"; i++) await vi.advanceTimersByTimeAsync(300); // slowly: one by one gives up after two minutes
    expect(await row(w, id)).toMatchObject({ status: "stopped", counts: { sent: 0, failed: 0 } });
    expect((await sends(w)).filter((x) => x.blastId === id && x.state === "queued" && x.error === "Not an address")).toHaveLength(10);
    await w.heston.mutation(api.mktThreads.carryOn, { blastId: id }); await run(w);
    expect(await row(w, id)).toMatchObject({ status: "sent", counts: { sent: 77, failed: 10 } }); expect(s.inbox).toHaveLength(77);
  });

  test("TH9c a send that went quiet starts again, an old step does nothing, and the next day counts afresh", async () => {
    const w = await world(), s = service();
    await add(w, people(2));
    const id = await blast(w); await send(w, id, 2);
    await w.t.run(async (ctx) => { for (const j of await ctx.db.system.query("_scheduled_functions").collect()) if (j.name.includes("step")) await ctx.scheduler.cancel(j._id); });
    await run(w);
    expect(s.inbox).toHaveLength(2); expect((await row(w, id)).status).toBe("sent");
    const b = await blast(w); await send(w, b, 2); const old = (await row(w, b)).beat;
    await w.heston.mutation(api.mktThreads.stop, { blastId: b }); await w.heston.mutation(api.mktThreads.carryOn, { blastId: b });
    await w.t.action(internal.mktThreads.step, { asBusiness: w.A, blastId: b, beat: old } as never); expect(s.inbox).toHaveLength(2);
    await w.heston.mutation(api.mktThreads.stop, { blastId: b });
    // Tomorrow, with the day nearly used up, the rest doesn't fit; the law's postal address is checked again too.
    vi.advanceTimersByTime(86_400_000);
    await w.t.run(async (ctx) => { const day = Math.floor(Date.now() / 86_400_000); await ctx.db.insert("rateLimits", { key: `blast:${w.A}:d${day}`, count: 1999, hour: day * 24 }); });
    await expect(w.heston.mutation(api.mktThreads.carryOn, { blastId: b })).rejects.toThrow(/2,000 people a day/);
    await w.t.run(async (ctx) => { await ctx.db.patch(w.A, { address: undefined }); });
    await expect(w.heston.mutation(api.mktThreads.carryOn, { blastId: b })).rejects.toThrow(/postal address/);
    // One lost answer on a group that was only ever told no is tried again, however long ago that was.
    await w.t.run(async (ctx) => { await ctx.db.patch(w.A, { address: "1 Main St" }); for (const r of await ctx.db.query("rateLimits").collect()) await ctx.db.delete(r._id); });
    await patch(w, b, () => ({ pending: { n: 1, at: Date.now() - 25 * 3_600_000, tries: 1, open: false } }));
    const t = service((_r, n) => (n === 1 ? { status: 503 } : null));
    await w.heston.mutation(api.mktThreads.carryOn, { blastId: b }); await run(w);
    expect(t.inbox).toHaveLength(2); expect(await row(w, b)).toMatchObject({ status: "sent", counts: { sent: 2, failed: 0 } });
  });
});
