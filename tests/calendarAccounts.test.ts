import { heldBack } from "../convex/lib/gcal";
// C-058 (Dec 19): the calendars manager. More Google accounts and Apple (iCloud) calendars beside the main Google
// account, with a fake Google and a fake Apple CalDAV server. MC-T1..MC-T8 (read-back plan, approved Dec 19).
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import { world } from "./payHarness";
import { todayCentral } from "../convex/lib/bookings";
import { SUGGESTED } from "../convex/lib/perms";
import { buildIcs, escapeText, eventsOf } from "../convex/lib/ics";
import { open, seal } from "../convex/lib/secretBox";
import { appleUrl } from "../convex/lib/caldav";
import { parseXml, textOf, one } from "../convex/lib/xml";

const api = anyApi;
const PW = "abcd-efgh-ijkl-mnop";
const APPLE_ID = "heston@icloud.example";
beforeAll(() => {
  process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
  process.env.SITE_URL = "https://app.wranglerportal.com";
  process.env.CONVEX_SITE_URL = "https://stoic-marlin-221.convex.site";
  process.env.RESEND_API_KEY = "re_test";
  process.env.EMAIL_ONLY_TO = "";
  process.env.CALENDAR_SECRET_KEY = "test-calendar-secret-key-0123456789abcdef";
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); delete process.env.GOOGLE_CLIENT_ID; delete process.env.GOOGLE_CLIENT_SECRET; });
type W = Awaited<ReturnType<typeof world>>;
const day = (n: number) => { const d = new Date(`${todayCentral()}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const ymd = (s: string) => s.replace(/-/g, "");
const MAIN = "wrangler@group.calendar.google.com";
const SECOND = "second@gmail.example";
const ICG = "hestonh@icg.example";
const HOME = "https://p07-caldav.icloud.com/123/calendars/";
const APPLE_CAL = `${HOME}home/`;
const icsOf = (uid: string, title: string, d: string, extra = "") => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTAMP:20261201T000000Z\r\nSUMMARY:${title}\r\nDTSTART;TZID=America/Chicago:${ymd(d)}T090000\r\nDTEND;TZID=America/Chicago:${ymd(d)}T100000\r\n${extra}END:VEVENT\r\nEND:VCALENDAR\r\n`;

/** Google (the main account and a second one, told apart by their tokens) and Apple's CalDAV server. */
function fake() {
  const f = {
    calls: [] as Array<{ method: string; url: string; body: any; headers: Record<string, string> }>,
    google: { main: new Map<string, any>(), second: new Map<string, any>() } as Record<"main" | "second", Map<string, any>>,
    apple: new Map<string, { ics: string; etag: string; v: number }>(), appleRemoved: new Map<string, number>(), v: 1, n: 0,
    applePassword: PW as string | null, forbidPut: false,
    challenge: "", // PKCE: the fingerprint Google holds for the code it gave out
    icg: null as null | string, // C-083: how a work calendar is shared with both Google accounts (Google's accessRole), or not at all
  };
  const xml = (body: string, status = 207) => new Response(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/">${body}</d:multistatus>`, { status });
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? "GET";
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, x]) => [k.toLowerCase(), x]));
    const ok = (j: unknown, status = 200) => new Response(JSON.stringify(j), { status });
    const raw = typeof init?.body === "string" ? init.body : init?.body ? String(init.body) : "";
    const body = raw.startsWith("{") ? JSON.parse(raw) : raw;
    f.calls.push({ method, url, body, headers });
    if (url === "https://api.resend.com/emails") return ok({ id: "em" });
    if (url.startsWith("https://oauth2.googleapis.com/revoke")) return ok({});
    if (url === "https://oauth2.googleapis.com/token") {
      const p = new URLSearchParams(raw);
      // As Google does it (PKCE): a code asked for with a fingerprint only works with the secret behind it.
      if (p.get("code") && f.challenge) {
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(p.get("code_verifier") ?? "")));
        if (btoa(String.fromCharCode(...hash)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") !== f.challenge) return ok({ error: "invalid_grant", error_description: "Invalid code verifier." }, 400);
      }
      const second = p.get("code") === "c2" || p.get("refresh_token") === "grt2";
      const email = second ? SECOND : "heston@wranglerproductions.com";
      return ok({ access_token: `${second ? "g2" : "g1"}at-${++f.n}`, expires_in: 3600, refresh_token: second ? "grt2" : "grt", id_token: `x.${btoa(JSON.stringify({ email })).replace(/=+$/, "")}.y` });
    }
    if (url.includes("googleapis.com/calendar")) {
      const who = /Bearer g2/.test(headers.authorization ?? "") ? "second" : "main";
      const store = f.google[who];
      if (url.includes("/users/me/calendarList")) return ok({ items: [...(f.icg ? [{ id: ICG, summary: "ICG", accessRole: f.icg }] : []), ...(who === "main" ? [{ id: MAIN, summary: "Wrangler", primary: true, accessRole: "owner" }] : [{ id: SECOND, summary: "Personal", primary: true, accessRole: "owner" }, { id: "holidays@x", summary: "Holidays", accessRole: "reader" }])] });
      const m = /calendars\/([^/?]+)\/events(?:\/([^?]+))?(?:\?(.*))?$/.exec(url);
      if (m) {
        const id = m[2] ? decodeURIComponent(m[2]) : null;
        const q = new URLSearchParams(m[3] ?? "");
        if (method === "GET" && !id) return ok({ items: [...store.values()].filter((e) => e.cal === decodeURIComponent(m[1]) && (q.get("syncToken") || e.status !== "cancelled")), nextSyncToken: `t${f.n++}` });
        if (method === "POST") { const e = { ...body, cal: decodeURIComponent(m[1]), status: "confirmed", updated: new Date(Date.now() + f.n++).toISOString() }; store.set(e.id, e); return ok(e); }
        if (method === "PATCH") { const cur = store.get(id!); if (!cur) return ok({}, 404); const e = { ...cur, ...body, updated: new Date(Date.now() + 1000 + f.n++).toISOString() }; store.set(id!, e); return ok(e); }
        if (method === "DELETE") { const cur = store.get(id!); if (cur) store.set(id!, { ...cur, status: "cancelled" }); return new Response(null, { status: 204 }); }
      }
      return ok({}, 404);
    }
    // Apple
    if (/^https:\/\/([\w-]+\.)?icloud\.com\//.test(url)) {
      const auth = headers.authorization ?? "";
      if (!f.applePassword || auth !== `Basic ${btoa(`${APPLE_ID}:${f.applePassword}`)}`) return new Response("", { status: 401 });
      const path = new URL(url).toString();
      if (method === "PROPFIND" && url === "https://caldav.icloud.com/") return xml(`<d:response><d:href>/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>/123/principal/</d:href></d:current-user-principal></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`);
      if (method === "PROPFIND" && url === "https://caldav.icloud.com/123/principal/") return xml(`<d:response><d:href>/123/principal/</d:href><d:propstat><d:prop><c:calendar-home-set><d:href>${HOME}</d:href></c:calendar-home-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`);
      if (method === "PROPFIND" && path === HOME) return xml(
        `<d:response><d:href>/123/calendars/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>` +
        `<d:response><d:href>/123/calendars/home/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Home</d:displayname><a:calendar-color>#34AADCFF</a:calendar-color><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set><d:current-user-privilege-set><d:privilege><d:read/></d:privilege><d:privilege><d:write/></d:privilege></d:current-user-privilege-set><d:sync-token>v${f.v}</d:sync-token></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>` +
        `<d:response><d:href>/123/calendars/tasks/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Reminders</d:displayname><c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`);
      if (method === "PROPFIND" && path === APPLE_CAL) return xml(`<d:response><d:href>/123/calendars/home/</d:href><d:propstat><d:prop><d:sync-token>v${f.v}</d:sync-token></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`);
      const obj = (href: string, o: { ics: string; etag: string }) => `<d:response><d:href>${new URL(href).pathname}</d:href><d:propstat><d:prop><d:getetag>${o.etag}</d:getetag><c:calendar-data>${esc(o.ics)}</c:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
      if (method === "REPORT" && path === APPLE_CAL) {
        if (raw.includes("calendar-query")) return xml([...f.apple].map(([h, o]) => obj(h, o)).join(""));
        if (raw.includes("sync-collection")) {
          const since = Number(/<d:sync-token>v(\d+)<\/d:sync-token>/.exec(raw)?.[1] ?? 0);
          const changed = [...f.apple].filter(([, o]) => o.v > since).map(([h, o]) => `<d:response><d:href>${new URL(h).pathname}</d:href><d:propstat><d:prop><d:getetag>${o.etag}</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`);
          const removed = [...f.appleRemoved].filter(([, v]) => v > since).map(([h]) => `<d:response><d:href>${new URL(h).pathname}</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`);
          return xml(changed.join("") + removed.join("") + `<d:sync-token>v${f.v}</d:sync-token>`);
        }
        if (raw.includes("calendar-multiget")) {
          const want = [...raw.matchAll(/<d:href>([^<]+)<\/d:href>/g)].map((m) => new URL(m[1], HOME).toString());
          return xml(want.filter((h) => f.apple.has(h)).map((h) => obj(h, f.apple.get(h)!)).join(""));
        }
      }
      if (method === "PUT") {
        if (f.forbidPut) return new Response("", { status: 403 }); // a calendar Apple keeps read-only
        const cur = f.apple.get(path);
        if (headers["if-none-match"] === "*" && cur) return new Response("", { status: 412 });
        if (headers["if-match"] && (!cur || cur.etag !== headers["if-match"])) return new Response("", { status: 412 });
        f.v++;
        const etag = `"e${f.v}"`;
        f.apple.set(path, { ics: raw, etag, v: f.v });
        return new Response(null, { status: cur ? 204 : 201, headers: { etag } });
      }
      if (method === "DELETE") {
        const cur = f.apple.get(path);
        if (headers["if-match"] && cur && cur.etag !== headers["if-match"]) return new Response("", { status: 412 });
        f.apple.delete(path); f.v++; f.appleRemoved.set(path, f.v);
        return new Response(null, { status: 204 });
      }
      if (method === "GET") { const cur = f.apple.get(path); return cur ? new Response(cur.ics, { status: 200, headers: { etag: cur.etag } }) : new Response("", { status: 404 }); }
      return new Response("", { status: 400 });
    }
    return new Response("{}", { status: 500 });
  }));
  /** An event made on the iPhone (or changed there). */
  const appleSet = (uid: string, ics: string) => { f.v++; const h = `${APPLE_CAL}${uid}.ics`; f.apple.set(h, { ics, etag: `"e${f.v}"`, v: f.v }); return h; };
  const appleDrop = (uid: string) => { const h = `${APPLE_CAL}${uid}.ics`; f.apple.delete(h); f.v++; f.appleRemoved.set(h, f.v); };
  return Object.assign(f, { appleSet, appleDrop });
}
const settle = async (w: W) => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] }); await w.t.finishAllScheduledFunctions(vi.runAllTimers); vi.useRealTimers(); };

async function withTeam(w: W) {
  const sub = await w.t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email: "pat@team.example", name: "Pat", role: "team", emailVerificationTime: 0 });
    await ctx.db.insert("memberships", { businessId: w.A, email: "pat@team.example", userId: u, role: "team", teamRole: "producer", perms: { ...SUGGESTED.producer }, createdAt: 0 });
    return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`;
  });
  return w.t.withIdentity({ subject: sub });
}
async function mainGoogle(w: W) {
  process.env.GOOGLE_CLIENT_ID = "gid"; process.env.GOOGLE_CLIENT_SECRET = "gsecret";
  const url = new URL(await w.heston.action(api.calendar.authUrl, {}));
  await w.heston.action(api.calendar.finish, { code: "c1", state: url.searchParams.get("state")! });
  await w.heston.mutation(api.calendar.save, { calendarId: MAIN, calendarName: "Wrangler", inviteVendors: false, inviteClient: false });
  await settle(w);
}
async function secondGoogle(w: W, who = w.heston) {
  process.env.GOOGLE_CLIENT_ID = "gid"; process.env.GOOGLE_CLIENT_SECRET = "gsecret";
  const url = new URL(await who.action(api.calendarAccounts.addGoogle, {}));
  expect(url.searchParams.get("prompt")).toContain("select_account");
  const r = await w.t.fetch(`/calendar/callback?code=c2&state=${url.searchParams.get("state")}`, { method: "GET" });
  const back = new URL(r.headers.get("location")!);
  const out = await who.action(api.calendar.finish, { code: back.searchParams.get("gcode")!, state: back.searchParams.get("gstate")! });
  await settle(w);
  return out;
}
async function apple(w: W, who = w.heston) {
  const r = await who.action(api.calendarAccounts.addApple, { appleId: APPLE_ID, appPassword: PW });
  await settle(w);
  return r;
}
const list = (who: any) => who.query(api.calendarAccounts.list, {}) as Promise<any>;
const range = (who: any) => who.query(api.calendarSync.range, { from: day(-2), to: day(20) }) as Promise<any>;
const pullAll = async (w: W) => { await w.t.action(anyApi.calendarAccounts.pullAll as any, {}); await settle(w); };
const rows = (w: W) => w.t.run(async (ctx) => await ctx.db.query("calendarEvents").collect()) as Promise<any[]>;

describe("C-058 calendars manager", () => {
  test("MC-T1 two Google accounts and Apple connect; their calendars list once each, in one list; the password stays locked", async () => {
    const w = await world();
    const f = fake();
    await mainGoogle(w);
    expect(await secondGoogle(w)).toEqual({ email: SECOND });
    f.appleSet("e1", icsOf("e1", "Dentist", day(2)));
    expect(await apple(w)).toMatchObject({ calendars: 1 });
    const l = await list(w.heston);
    expect(l.main.email).toBe("heston@wranglerproductions.com");
    expect(l.accounts.map((a: any) => [a.provider, a.email, a.team, a.mine])).toEqual([["google", SECOND, false, true], ["apple", APPLE_ID, false, true]]);
    const g = l.accounts[0], ap = l.accounts[1];
    expect(g.calendars.map((c: any) => [c.name, c.on, c.writable])).toEqual([["Personal", true, true], ["Holidays", false, false]]);
    expect(ap.calendars.map((c: any) => [c.name, c.on])).toEqual([["Home", true]]); // Reminders (tasks only) isn't a calendar here
    expect(new Set([...g.calendars, ...ap.calendars].map((c: any) => c.color)).size).toBe(3); // each its own colour
    // Apple's event came in.
    const ev = (await range(w.heston)).events.find((e: any) => e.title === "Dentist");
    expect(ev).toMatchObject({ date: day(2), start: "09:00", end: "10:00", calendarId: ap.calendars[0].id });
    // Adding the same Google account again keeps one row (a reconnect).
    await secondGoogle(w);
    expect((await list(w.heston)).accounts).toHaveLength(2);
    // The main account can't be added as an extra.
    const url = new URL(await w.heston.action(api.calendarAccounts.addGoogle, {}));
    await expect(w.heston.action(api.calendar.finish, { code: "c1", state: url.searchParams.get("state")! })).rejects.toThrow(/already the main Google account/);
    // The password: sealed on its row, never in any answer.
    const row = await w.t.run(async (ctx) => (await ctx.db.query("calendarAccounts").collect()).find((a) => a.provider === "apple")!) as any;
    expect(row.sealed).toMatch(/^v1\./);
    expect(row.sealed).not.toContain(PW);
    expect(await open(row.sealed, row._id)).toBe(PW);
    expect(await open(row.sealed, g.id)).toBeNull(); // bound to its own row
    const everything = JSON.stringify([await list(w.heston), await range(w.heston)]);
    expect(everything).not.toContain(PW);
    expect(everything).not.toContain("v1.");
    expect(everything).not.toContain("grt2");
  });

  test("MC-T2 hiding a calendar hides its events and stops its sync; colour and name stick; showing it again reads it again", async () => {
    const w = await world();
    const f = fake();
    f.appleSet("e1", icsOf("e1", "Dentist", day(2)));
    await apple(w);
    const cal = (await list(w.heston)).accounts[0].calendars[0];
    await w.heston.mutation(api.calendarAccounts.setCalendar, { calendarId: cal.id, color: 5, name: "Family" });
    let c = (await list(w.heston)).accounts[0].calendars[0];
    expect([c.color, c.name]).toEqual([5, "Family"]);
    await expect(w.heston.mutation(api.calendarAccounts.setCalendar, { calendarId: cal.id, color: 9 })).rejects.toThrow(/colours/);
    await w.heston.mutation(api.calendarAccounts.setCalendar, { calendarId: cal.id, on: false });
    await settle(w);
    expect((await range(w.heston)).events).toHaveLength(0);
    expect((await rows(w)).filter((r) => r.accountId)).toHaveLength(0);
    const before = f.calls.length;
    await pullAll(w);
    expect(f.calls.slice(before).some((x) => x.method === "REPORT")).toBe(false); // not read while hidden
    await w.heston.mutation(api.calendarAccounts.setCalendar, { calendarId: cal.id, on: true });
    await settle(w);
    c = (await list(w.heston)).accounts[0].calendars[0];
    expect([c.on, c.color, c.name]).toEqual([true, 5, "Family"]);
    expect((await range(w.heston)).events.map((e: any) => e.title)).toEqual(["Dentist"]);
  });

  test("C-174 (Dec 23): a part of WP shows a hidden calendar to the person who connected it, never to a teammate", async () => {
    const w = await world();
    const f = fake();
    const pat = await withTeam(w);
    await mainGoogle(w);
    f.appleSet("e1", icsOf("e1", "Dentist", day(2)));
    await apple(w);
    const acct = (await list(w.heston)).accounts[0], id = acct.calendars[0].id;
    await w.heston.mutation(api.calendarAccounts.setShare, { accountId: acct.id, team: true });
    const part = async (who: any, also: string[]) => (await who.query(api.calendarSync.range, { from: day(-2), to: day(20), also })).events.map((e: any) => e.title);
    await w.heston.mutation(api.calendarAccounts.setCalendar, { calendarId: id, on: false });
    await settle(w);
    await w.heston.mutation(api.calendarSync.readForPart, { calendarId: id });
    await settle(w);
    expect(await part(w.heston, [id])).toEqual(["Dentist"]);
    expect((await range(w.heston)).events).toEqual([]);
    expect((await list(w.heston)).accounts[0].calendars[0].on).toBe(false);
    // Its events are kept now, and a teammate still can't get at them.
    expect(await part(pat, [id])).toEqual([]);
    await expect(pat.mutation(api.calendarSync.readForPart, { calendarId: id })).rejects.toThrow(/Only the person who connected/);
    await w.heston.mutation(api.calendarAccounts.setShare, { accountId: acct.id, team: false });
    expect(await part(pat, [id])).toEqual([]);
    await expect(pat.mutation(api.calendarSync.readForPart, { calendarId: id })).rejects.toThrow(/isn't here/);
    // The main account's: one the owner hid stays hidden from the team too, except the one shoots go on.
    await w.heston.mutation(api.calendarSync.setShown, { calendarId: MAIN, on: false });
    f.google.main.set("m1", { id: "m1", cal: MAIN, summary: "Rental", status: "confirmed", updated: new Date().toISOString(), start: { date: day(3) }, end: { date: day(4) } });
    await w.heston.action(api.calendarSync.syncNow, {}); await settle(w);
    expect([(await range(pat)).events.length, await part(pat, [MAIN])]).toEqual([0, ["Rental"]]);
    await w.t.run(async (ctx: any) => { const c = await ctx.db.query("calendars").first(); await ctx.db.patch(c._id, { calendarId: "other@x" }); });
    expect(await part(pat, [MAIN])).toEqual([]);
    await expect(pat.mutation(api.calendarSync.readForPart, { calendarId: MAIN })).rejects.toThrow(/hidden on the main calendar/);
    // Hiding or removing it for good clears what was kept.
    await w.heston.mutation(api.calendarAccounts.setRemoved, { calendarId: id, removed: true });
    await settle(w);
    expect((await rows(w)).filter((r) => r.accountId)).toHaveLength(0);
  });

  test("MC-T3 events made, changed and deleted on each kind of account reach it; changes made there come back", async () => {
    const w = await world();
    const f = fake();
    await mainGoogle(w);
    await secondGoogle(w);
    f.appleSet("e1", icsOf("e1", "Dentist", day(2)));
    await apple(w);
    const l = await list(w.heston);
    const gCal = l.accounts[0].calendars[0].id, aCal = l.accounts[1].calendars[0].id;
    // Google (second account)
    const gid = await w.heston.mutation(api.calendarSync.create, { calendarId: gCal, title: "Gym", date: day(4), endDate: day(4), start: "07:00", end: "08:00", guests: [], conference: "meet", reminders: [10] });
    await settle(w);
    const gEv = [...f.google.second.values()].find((e) => e.summary === "Gym");
    expect(gEv).toMatchObject({ cal: SECOND, start: { dateTime: `${day(4)}T07:00:00` }, reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 10 }] } });
    expect(gEv.conferenceData?.createRequest).toBeTruthy();
    expect([...f.google.main.values()].some((e) => e.summary === "Gym")).toBe(false); // not on the main account
    expect((await w.t.run(async (ctx) => ctx.db.get(gid as never)) as any).pending).toBeUndefined();
    // Apple: made here
    const aid = await w.heston.mutation(api.calendarSync.create, { calendarId: aCal, title: "Pick up kids", date: day(5), endDate: day(5), start: "15:00", end: "15:30", guests: [], description: "Bring snacks", reminders: [15], busy: false });
    await settle(w);
    const aRow = await w.t.run(async (ctx) => ctx.db.get(aid as never)) as any;
    expect(aRow.pending).toBeUndefined();
    expect(aRow.href).toMatch(/^https:\/\/p07-caldav\.icloud\.com\/123\/calendars\/home\/.+\.ics$/);
    const put = f.apple.get(aRow.href)!;
    expect(put.ics).toContain("SUMMARY:Pick up kids");
    expect(put.ics).toContain(`DTSTART;TZID=America/Chicago:${ymd(day(5))}T150000`);
    expect(put.ics).toContain("TRANSP:TRANSPARENT");
    expect(put.ics).toContain("TRIGGER:-PT15M");
    expect(f.calls.find((x) => x.method === "PUT")!.headers["if-none-match"]).toBe("*");
    // Apple: changed here (sent with its ETag)
    await w.heston.mutation(api.calendarSync.update, { eventId: aid, title: "Pick up kids", date: day(5), endDate: day(5), start: "16:00", end: "16:30", guests: [], notify: false });
    await settle(w);
    const lastPut = f.calls.filter((x) => x.method === "PUT").at(-1)!;
    expect(lastPut.headers["if-match"]).toBe(put.etag);
    expect(f.apple.get(aRow.href)!.ics).toContain("T160000");
    // Changed on the iPhone: comes back with the next pull
    f.appleSet("e1", icsOf("e1", "Dentist (moved)", day(3)));
    await pullAll(w);
    expect((await range(w.heston)).events.find((e: any) => e.title.startsWith("Dentist"))).toMatchObject({ title: "Dentist (moved)", date: day(3) });
    // Changed on the iPhone while the portal's edit was on its way (412): Apple's copy is read, the portal's edit wins.
    const dentist = (await range(w.heston)).events.find((e: any) => e.title.startsWith("Dentist"));
    await w.t.run(async (ctx) => { await ctx.db.patch(dentist._id, { etag: '"old"' }); });
    await w.heston.mutation(api.calendarSync.update, { eventId: dentist._id, title: "Dentist", date: day(3), endDate: day(3), start: "11:00", end: "12:00", guests: [], notify: false });
    await settle(w);
    expect(f.apple.get(`${APPLE_CAL}e1.ics`)!.ics).toContain("T110000");
    expect((await w.t.run(async (ctx) => ctx.db.get(dentist._id as never)) as any).pending).toBeUndefined();
    // Deleted on the iPhone
    f.appleDrop("e1");
    await pullAll(w);
    expect((await range(w.heston)).events.some((e: any) => e.title.startsWith("Dentist"))).toBe(false);
    // Deleted here
    await w.heston.mutation(api.calendarSync.remove, { eventId: aid });
    await settle(w);
    expect(f.apple.has(aRow.href)).toBe(false);
    expect(await w.t.run(async (ctx) => ctx.db.get(aid as never))).toBeNull();
    await w.heston.mutation(api.calendarSync.remove, { eventId: gid });
    await settle(w);
    expect([...f.google.second.values()].find((e) => e.summary === "Gym").status).toBe("cancelled");
    // A repeating Apple event: each occurrence shown, none changeable here.
    f.appleSet("r1", icsOf("r1", "Standup", day(1), `RRULE:FREQ=WEEKLY;COUNT=3\r\n`));
    await pullAll(w);
    const ups = (await range(w.heston)).events.filter((e: any) => e.title === "Standup");
    expect(ups.map((e: any) => e.date)).toEqual([day(1), day(8), day(15)]);
    expect(ups.every((e: any) => e.readOnly && e.recurring)).toBe(true);
    await expect(w.heston.mutation(api.calendarSync.remove, { eventId: ups[0]._id })).rejects.toThrow(/can't change this event here/);
    // v1 limits
    await expect(w.heston.mutation(api.calendarSync.create, { calendarId: aCal, title: "x", date: day(6), endDate: day(6), guests: [], conference: "meet" })).rejects.toThrow(/Meet is for Google/);
    await expect(w.heston.mutation(api.calendarSync.create, { calendarId: aCal, title: "x", date: day(6), endDate: day(6), guests: ["a@b.example"] })).rejects.toThrow(/Guests can be invited from Google/);
    await expect(w.heston.mutation(api.calendarSync.create, { calendarId: l.accounts[0].calendars[1].id, title: "x", date: day(6), endDate: day(6), guests: [] })).rejects.toThrow(/can't add events to that calendar/); // Holidays: view only
  });

  test("MC-T4 a broken account shows Reconnect, and the others keep syncing", async () => {
    const w = await world();
    const f = fake();
    await mainGoogle(w);
    await secondGoogle(w);
    await apple(w);
    f.applePassword = null; // the app-specific password was deleted at Apple
    f.google.second.set("x1", { id: "x1", cal: SECOND, summary: "Lunch", start: { dateTime: `${day(2)}T12:00:00-06:00` }, end: { dateTime: `${day(2)}T13:00:00-06:00` }, updated: new Date().toISOString(), status: "confirmed" });
    await pullAll(w);
    const l = await list(w.heston);
    expect(l.accounts.find((a: any) => a.provider === "apple").disconnected).toBe(true);
    expect(l.accounts.find((a: any) => a.provider === "google").disconnected).toBe(false);
    expect((await range(w.heston)).events.map((e: any) => e.title)).toContain("Lunch");
    const aCal = l.accounts.find((a: any) => a.provider === "apple").calendars[0].id;
    await expect(w.heston.mutation(api.calendarSync.create, { calendarId: aCal, title: "x", date: day(6), endDate: day(6), guests: [] })).rejects.toThrow(/disconnected/);
    // Adding Apple again with a new password reconnects the same account.
    f.applePassword = "wxyz-wxyz-wxyz-wxyz";
    await w.heston.action(api.calendarAccounts.addApple, { appleId: APPLE_ID, appPassword: "wxyz-wxyz-wxyz-wxyz" });
    await settle(w);
    const after = await list(w.heston);
    expect(after.accounts).toHaveLength(2);
    expect(after.accounts.find((a: any) => a.provider === "apple").disconnected).toBe(false);
  });

  test("MC-T5 an account only its adder sees stays theirs: not the team's, not clients', not another business's", async () => {
    const w = await world();
    const f = fake();
    const pat = await withTeam(w);
    f.appleSet("e1", icsOf("e1", "Therapy", day(2)));
    await apple(w); // Heston's own
    const mine = (await list(w.heston)).accounts[0];
    const hidden = (await range(w.heston)).events.find((e: any) => e.title === "Therapy");
    expect(hidden).toBeTruthy();
    // Pat (team) sees neither the account nor its events, and can't touch them.
    expect((await list(pat)).accounts).toEqual([]);
    expect((await range(pat)).events).toEqual([]);
    await expect(pat.mutation(api.calendarAccounts.setCalendar, { calendarId: mine.calendars[0].id, on: false })).rejects.toThrow(/isn't here/);
    await expect(pat.mutation(api.calendarAccounts.setShare, { accountId: mine.id, team: true })).rejects.toThrow(/isn't here/);
    await expect(pat.action(api.calendarAccounts.remove, { accountId: mine.id })).rejects.toThrow(/isn't here/);
    await expect(pat.mutation(api.calendarSync.update, { eventId: hidden._id, title: "x", date: day(2), endDate: day(2), guests: [], notify: false })).rejects.toThrow(/isn't here/);
    await expect(pat.mutation(api.calendarSync.remove, { eventId: hidden._id })).rejects.toThrow(/isn't here/);
    await expect(pat.mutation(api.calendarSync.create, { calendarId: mine.calendars[0].id, title: "x", date: day(3), endDate: day(3), guests: [] })).rejects.toThrow(/isn't here/);
    // Clients and another business's owner: nothing at all.
    await expect(w.maya.query(api.calendarAccounts.list, {})).rejects.toThrow();
    expect((await list(w.boss)).accounts).toEqual([]);
    await expect(w.boss.mutation(api.calendarAccounts.setCalendar, { calendarId: mine.calendars[0].id, on: false })).rejects.toThrow(/isn't here/);
    await expect(w.boss.mutation(api.calendarSync.remove, { eventId: hidden._id })).rejects.toThrow();
    await expect(w.boss.action(api.calendarAccounts.remove, { accountId: mine.id })).rejects.toThrow(/isn't here/);
    // Shown to the team: Pat sees it; only Heston may change who sees it.
    await w.heston.mutation(api.calendarAccounts.setShare, { accountId: mine.id, team: true });
    expect((await list(pat)).accounts.map((a: any) => [a.email, a.mine])).toEqual([[APPLE_ID, false]]);
    expect((await range(pat)).events.map((e: any) => e.title)).toEqual(["Therapy"]);
    await expect(pat.mutation(api.calendarAccounts.setShare, { accountId: mine.id, team: false })).rejects.toThrow(/Only the person who added/);
    await expect(pat.action(api.calendarAccounts.remove, { accountId: mine.id })).rejects.toThrow(/Only the person who added/);
    // Pat's own account: Heston (the owner) doesn't see it until Pat shares it.
    process.env.GOOGLE_CLIENT_ID = "gid"; process.env.GOOGLE_CLIENT_SECRET = "gsecret";
    await secondGoogle(w, pat);
    expect((await list(w.heston)).accounts.map((a: any) => a.email)).toEqual([APPLE_ID]);
    const patsOwn = (await list(pat)).accounts.find((a: any) => a.email === SECOND);
    await pat.mutation(api.calendarAccounts.setShare, { accountId: patsOwn.id, team: true });
    // ...and once it's the team's, the owner may remove it (someone may have left it behind).
    await w.heston.action(api.calendarAccounts.remove, { accountId: patsOwn.id });
    await settle(w);
    expect((await list(pat)).accounts.map((a: any) => a.email)).toEqual([APPLE_ID]);
    expect((await rows(w)).filter((r) => r.calendarId.includes(patsOwn.id))).toHaveLength(0);
  });

  test("MC-T6 the Apple password: a wrong one isn't saved, an Apple Account password is refused before asking Apple, removing deletes it", async () => {
    const w = await world();
    const f = fake();
    await expect(w.heston.action(api.calendarAccounts.addApple, { appleId: APPLE_ID, appPassword: "aaaa-bbbb-cccc-dddd" })).rejects.toThrow(/didn't accept/);
    expect(await w.t.run(async (ctx) => (await ctx.db.query("calendarAccounts").collect()).length)).toBe(0);
    const before = f.calls.length;
    await expect(w.heston.action(api.calendarAccounts.addApple, { appleId: APPLE_ID, appPassword: "MyRealPassw0rd!" })).rejects.toThrow(/app-specific password/);
    expect(f.calls.length).toBe(before); // Apple wasn't asked
    // Errors never carry it.
    const err = await w.heston.action(api.calendarAccounts.addApple, { appleId: APPLE_ID, appPassword: "aaaa-bbbb-cccc-dddd" }).catch((e: Error) => e.message);
    expect(String(err)).not.toContain("aaaa-bbbb");
    // Only Apple's own servers: an answer pointing elsewhere is refused.
    expect(() => appleUrl("https://evil.example/123/", "https://caldav.icloud.com/")).toThrow();
    expect(() => appleUrl("http://p01-caldav.icloud.com/x", "https://caldav.icloud.com/")).toThrow();
    expect(appleUrl("/123/principal/", "https://caldav.icloud.com/")).toBe("https://caldav.icloud.com/123/principal/");
    // Ten tries an hour.
    for (let i = 0; i < 8; i++) await w.heston.action(api.calendarAccounts.addApple, { appleId: APPLE_ID, appPassword: "aaaa-bbbb-cccc-dddd" }).catch(() => null);
    await expect(w.heston.action(api.calendarAccounts.addApple, { appleId: APPLE_ID, appPassword: PW })).rejects.toThrow(/Too many tries/);
    // Removing: the row (and the sealed password) goes, and its events.
    await w.t.run(async (ctx) => { for (const r of await ctx.db.query("oauthStates").collect()) await ctx.db.delete(r._id); });
    f.appleSet("e1", icsOf("e1", "Dentist", day(2)));
    await apple(w);
    const a = (await list(w.heston)).accounts[0];
    expect((await rows(w)).length).toBe(1);
    await w.heston.action(api.calendarAccounts.remove, { accountId: a.id });
    await settle(w);
    expect(await w.t.run(async (ctx) => (await ctx.db.query("calendarAccounts").collect()).length)).toBe(0);
    expect((await rows(w)).length).toBe(0);
    // Deleting a person's account deletes the calendar accounts they added.
    await apple(w);
    const sealedBox = await seal("x", "row-a");
    expect(await open(sealedBox, "row-b")).toBeNull();
  });

  test("MC-T7 the main account works as before; Zoom stays on the main account's events", async () => {
    const w = await world();
    const f = fake();
    await mainGoogle(w);
    await apple(w);
    const id = await w.heston.mutation(api.calendarSync.create, { title: "Shoot prep", date: day(3), endDate: day(3), start: "09:00", end: "10:00", guests: [] });
    await settle(w);
    expect([...f.google.main.values()].some((e) => e.summary === "Shoot prep")).toBe(true);
    expect(f.calls.some((x) => x.method === "PUT")).toBe(false); // nothing went to Apple
    const aCal = (await list(w.heston)).accounts[0].calendars[0].id;
    await expect(w.heston.mutation(api.calendarSync.create, { calendarId: aCal, title: "x", date: day(6), endDate: day(6), guests: [], conference: "zoom" })).rejects.toThrow(/Zoom/);
    // Disconnecting the main account leaves the added accounts' events alone.
    f.appleSet("e1", icsOf("e1", "Dentist", day(2)));
    await pullAll(w);
    await w.heston.action(api.calendar.disconnect, {});
    await settle(w);
    expect((await rows(w)).map((r) => r.title)).toEqual(["Dentist"]);
    expect((await range(w.heston)).events.map((e: any) => e.title)).toEqual(["Dentist"]);
    expect(id).toBeTruthy();
  });

  test("MC-T8 iCalendar: repeats, exceptions, changed occurrences, zones and what the portal writes", () => {
    const ics = `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:s1\r\nSUMMARY:Class\r\nDTSTART;TZID=America/New_York:20270104T100000\r\nDTEND;TZID=America/New_York:20270104T110000\r\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20270120T235959Z\r\nEXDATE;TZID=America/New_York:20270106T100000\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:s1\r\nRECURRENCE-ID;TZID=America/New_York:20270111T100000\r\nSUMMARY:Class (room 2)\r\nDTSTART;TZID=America/New_York:20270111T120000\r\nDTEND;TZID=America/New_York:20270111T130000\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
    const evs = eventsOf(ics, "2027-01-01", "2027-02-01");
    expect(evs.map((e) => [e.span.date, e.span.start, e.title])).toEqual([
      ["2027-01-04", "09:00", "Class"], ["2027-01-11", "11:00", "Class (room 2)"], ["2027-01-13", "09:00", "Class"], ["2027-01-18", "09:00", "Class"], ["2027-01-20", "09:00", "Class"],
    ]);
    expect(evs.every((e) => e.recurring)).toBe(true);
    const allDay = eventsOf(`BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a\r\nSUMMARY:Trip\\, NYC\r\nDTSTART;VALUE=DATE:20270301\r\nDTEND;VALUE=DATE:20270304\r\nCLASS:PRIVATE\r\nBEGIN:VALARM\r\nTRIGGER:-P1D\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR`, "2027-01-01", "2027-12-31")[0];
    expect(allDay).toMatchObject({ title: "Trip, NYC", span: { date: "2027-03-01", endDate: "2027-03-03" }, visibility: "private", reminders: [1440], recurring: false });
    const out = buildIcs({ uid: "u1", title: "Long, title; with stuff \\ and a very long line that needs folding because it goes past seventy-five octets", span: { date: "2027-05-01", endDate: "2027-05-01", start: "09:30", end: "10:00" }, reminders: [5] }, Date.UTC(2027, 0, 1));
    expect(out.split("\r\n").every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true);
    const back = eventsOf(out, "2027-01-01", "2027-12-31")[0];
    expect(back).toMatchObject({ uid: "u1", span: { date: "2027-05-01", start: "09:30", end: "10:00" }, reminders: [5] });
    expect(back.title).toBe("Long, title; with stuff \\ and a very long line that needs folding because it goes past seventy-five octets");
    // XML: prefixes vary by server; entities and CDATA read as text.
    const doc = parseXml(`<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>/a&amp;b</D:href><x:calendar-data xmlns:x="c"><![CDATA[BEGIN:X]]></x:calendar-data></D:response></D:multistatus>`);
    expect(textOf(one(doc, "href"))).toBe("/a&b");
    expect(textOf(one(doc, "calendar-data"))).toBe("BEGIN:X");
  });
  test("a calendar the owner hid on the main account is the owner's to show: a teammate can't, and doesn't see it listed; one a teammate hid, the team can show again", async () => {
    const w = await world();
    const f = fake(); f.icg = "owner"; // a second calendar on the main account
    const pat = await withTeam(w);
    await mainGoogle(w);
    const shown = async () => w.t.run(async (ctx: any) => (await ctx.db.query("calendars").first()).list.find((y: any) => y.id === ICG).on);
    const set = (who: any, on: boolean, calendarId = ICG) => who.mutation(api.calendarSync.setShown, { calendarId, on });
    const listed = async (who: any) => [(await who.query(api.calendarSync.range, { from: day(-2), to: day(20) })).conn.calendars, ((await list(who)).main as any).calendars].map((l: any[]) => l.some((c) => c.id === ICG));
    // Hidden (here since it was first read): the owner sees it on both lists, Pat on neither, and Pat has no way to show it.
    expect([await listed(w.heston), await listed(pat)]).toEqual([[true, true], [false, false]]);
    await expect(set(pat, true)).rejects.toThrow(/Only the owner can show/);
    await expect(set(pat, false)).rejects.toThrow(/Only the owner can show/); // nor leave a mark on it
    await expect(set(pat, true)).rejects.toThrow(/Only the owner can show/);
    await expect(pat.mutation(api.calendarSync.create, { title: "In", date: day(2), endDate: day(2), guests: [], calendarId: ICG })).rejects.toThrow(/Only the owner can show/);
    expect(await shown()).toBe(false);
    // Shown by the owner, the team sees it. A teammate who hides it can show it again.
    await set(w.heston, true); await settle(w);
    expect(await listed(pat)).toEqual([true, true]);
    await set(pat, false); await settle(w);
    expect([await shown(), await listed(pat)]).toEqual([false, [true, true]]);
    await set(pat, true); await settle(w);
    expect(await shown()).toBe(true);
    // The owner's own hiding ends that, also of one a teammate had already hidden.
    await set(pat, false); await settle(w);
    await set(w.heston, false); await settle(w);
    await expect(set(pat, true)).rejects.toThrow(/Only the owner can show/);
    await set(w.heston, true); await set(w.heston, false); await settle(w);
    expect(await listed(pat)).toEqual([false, false]);
    // The one shoots go on is everyone's to show and hide, as before.
    await set(w.heston, false, MAIN); await set(pat, true, MAIN); await settle(w);
    expect((await pat.query(api.calendarSync.range, { from: day(-2), to: day(20) })).conn.calendars.find((c: any) => c.id === MAIN).on).toBe(true);
    // Pat hides that one, and the owner moves shoots elsewhere: it's the owner's to show from then on.
    await set(w.heston, false, MAIN); await set(pat, true, MAIN); await set(pat, false, MAIN); await settle(w);
    await w.heston.mutation(api.calendar.save, { calendarId: ICG, calendarName: "ICG", inviteVendors: false, inviteClient: false }); await settle(w);
    await expect(set(pat, true, MAIN)).rejects.toThrow(/Only the owner can show/);
  });

  test("C-174 (review) an event made in a part of WP doesn't show the hidden calendar to the team; what's hidden can't be changed or exported", async () => {
    const w = await world();
    const f = fake();
    const pat = await withTeam(w);
    await mainGoogle(w);
    // A second calendar on the main account, hidden: the owner shows it in Tasks and makes an event there.
    await w.t.run(async (ctx: any) => { const c = await ctx.db.query("calendars").first(); await ctx.db.patch(c._id, { list: [...c.list, { id: "personal@x", name: "Personal", color: 3, on: false, writable: true, primary: false }] }); });
    const make = (who: any, x = {}) => who.mutation(api.calendarSync.create, { title: "Doctor", date: day(2), endDate: day(2), guests: [], calendarId: "personal@x", ...x });
    const titles = async (who: any, also: string[] = []) => (await who.query(api.calendarSync.range, { from: day(-2), to: day(20), also })).events.map((e: any) => e.title);
    const shown = async () => w.t.run(async (ctx: any) => { const x = (await ctx.db.query("calendars").first()).list.find((y: any) => y.id === "personal@x"); return [x.on, !!x.parts]; });
    await expect(make(pat, { part: true })).rejects.toThrow(/hidden on the main calendar/);
    const id = await make(w.heston, { part: true });
    expect(await shown()).toEqual([false, true]);
    expect([await titles(w.heston, ["personal@x"]), await titles(w.heston), await titles(pat), await titles(pat, ["personal@x"])]).toEqual([["Doctor"], [], [], []]);
    // Its event is kept while the part shows it, and to a teammate it isn't there, even by its id.
    await expect(pat.mutation(api.calendarSync.move, { eventId: id, date: day(3), endDate: day(3), notify: false })).rejects.toThrow(/isn't here/);
    await expect(pat.mutation(api.calendarSync.remove, { eventId: id })).rejects.toThrow(/isn't here/);
    await expect(pat.mutation(api.calendarSync.readForPart, { calendarId: "personal@x" })).rejects.toThrow(/hidden on the main calendar/);
    await pat.mutation(api.calendarSync.readForPart, { calendarId: "personal@x", on: false }); // nor can they stop it for the owner
    expect(await shown()).toEqual([false, true]);
    await w.heston.mutation(api.calendarSync.move, { eventId: id, date: day(3), endDate: day(3), notify: false });
    // Made on the main calendar, it shows there, as before.
    await make(w.heston);
    expect((await shown())[0]).toBe(true);

    // Pat's own account, shown to the team, with its calendar hidden and on only in a part: Pat's alone, so not in the business's export.
    f.appleSet("e1", icsOf("e1", "Therapy", day(2)));
    await apple(w, pat);
    const acct = (await list(pat)).accounts[0], cal = acct.calendars[0].id;
    await pat.mutation(api.calendarAccounts.setShare, { accountId: acct.id, team: true });
    const exported = async () => ((await w.t.query(anyApi.yourData.exportPage as any, { asBusiness: w.A, table: "calendarEvents", cursor: null }) as any).docs as any[]).map((e) => e.title).filter((x) => x === "Therapy");
    expect(await exported()).toEqual(["Therapy"]);
    await pat.mutation(api.calendarAccounts.setCalendar, { calendarId: cal, on: false }); await settle(w);
    await pat.mutation(api.calendarSync.readForPart, { calendarId: cal }); await settle(w);
    expect([(await titles(pat, [cal])).includes("Therapy"), await exported()]).toEqual([true, []]);
    const kept = await w.t.run(async (ctx: any) => (await ctx.db.query("calendarEvents").collect()).find((e: any) => e.title === "Therapy")._id);
    await expect(w.heston.mutation(api.calendarSync.move, { eventId: kept, date: day(3), endDate: day(3), notify: false })).rejects.toThrow(/Only the person who connected it/);
    // Off in the last part too: nothing of it is kept.
    await pat.mutation(api.calendarSync.readForPart, { calendarId: cal, on: false }); await settle(w);
    expect(await titles(pat, [cal])).not.toContain("Therapy");
  });

  test("MC-T9 (review) a private account stays out of the data export; a removed team member's accounts go; deleting an account takes them too", async () => {
    const w = await world();
    const f = fake();
    const pat = await withTeam(w);
    f.appleSet("e1", icsOf("e1", "Therapy", day(2)));
    await apple(w, pat);
    expect((await rows(w)).length).toBe(1);
    const page = async (table: string) => (await w.t.query(anyApi.yourData.exportPage as any, { asBusiness: w.A, table, cursor: null }) as any).docs as any[];
    expect(await page("calendarAccounts")).toEqual([]);
    expect(await page("calendarEvents")).toEqual([]);
    // Once Pat shows it to the team, it's the business's: in the export, without the locked password or Apple's address.
    const acct = (await list(pat)).accounts[0];
    await pat.mutation(api.calendarAccounts.setShare, { accountId: acct.id, team: true });
    const out = await page("calendarAccounts");
    expect(out).toHaveLength(1);
    for (const k of ["sealed", "home", "pullRun", "pullingSince", "refreshToken", "accessToken"]) expect(out[0], k).not.toHaveProperty(k);
    expect(JSON.stringify(out)).not.toContain("v1.");
    expect((await page("calendarEvents")).map((e) => e.title)).toEqual(["Therapy"]);
    // Activity says who connected and shared it.
    const log = await w.t.run(async (ctx) => (await ctx.db.query("auditLog").collect()).map((r) => r.text));
    expect(log.some((t) => /connected an Apple calendar account/.test(t))).toBe(true);
    expect(log.filter((t) => /connected/.test(t)).join(" ")).not.toContain(APPLE_ID); // not named while it was private
    expect(log.some((t) => /showed the calendar account .* to the team/.test(t))).toBe(true);
    // Pat is taken off the team: the account and its events go, and nothing pulls it any more.
    const m = await w.t.run(async (ctx) => (await ctx.db.query("memberships").collect()).find((x) => x.email === "pat@team.example")!._id);
    await w.heston.mutation(api.team.remove, { membershipId: m });
    await settle(w);
    expect(await w.t.run(async (ctx) => (await ctx.db.query("calendarAccounts").collect()).length)).toBe(0);
    expect((await rows(w)).length).toBe(0);
    // An account whose adder left (a row left behind) is skipped by the sync.
    await apple(w);
    await w.t.run(async (ctx) => { const a = (await ctx.db.query("calendarAccounts").collect())[0]; await ctx.db.patch(a._id, { addedBy: (await ctx.db.query("users").collect()).find((u) => u.email === "pat@team.example")!._id }); });
    expect(await w.t.query(anyApi.calendarAccounts.due as any, {})).toEqual([]);
  });

  test("MC-T10 (review) a calendar shown to the team is theirs to see, not to change", async () => {
    const w = await world();
    const f = fake();
    const pat = await withTeam(w);
    f.appleSet("e1", icsOf("e1", "Dentist", day(2)));
    await apple(w);
    const acct = (await list(w.heston)).accounts[0];
    await w.heston.mutation(api.calendarAccounts.setShare, { accountId: acct.id, team: true });
    const seen = (await list(pat)).accounts[0];
    expect(seen.calendars.map((c: any) => c.writable)).toEqual([false]);
    const ev = (await range(pat)).events.find((e: any) => e.title === "Dentist");
    await expect(pat.mutation(api.calendarSync.create, { calendarId: seen.calendars[0].id, title: "x", date: day(3), endDate: day(3), guests: [] })).rejects.toThrow(/Only the person who connected it/);
    await expect(pat.mutation(api.calendarSync.update, { eventId: ev._id, title: "x", date: day(2), endDate: day(2), guests: [], notify: false })).rejects.toThrow(/Only the person who connected it/);
    await expect(pat.mutation(api.calendarSync.remove, { eventId: ev._id })).rejects.toThrow(/Only the person who connected it/);
    await expect(pat.mutation(api.calendarAccounts.setCalendar, { calendarId: seen.calendars[0].id, on: false })).rejects.toThrow(/Only the person who connected/);
    expect((await list(w.heston)).accounts[0].calendars.map((c: any) => [c.on, c.writable])).toEqual([[true, true]]);
    // An invitation on Apple (it has guests) stays read-only here, so its organizer and guests aren't dropped.
    f.appleSet("inv", icsOf("inv", "Board call", day(4), "ORGANIZER:mailto:boss@x.example\r\nATTENDEE:mailto:heston@icloud.example\r\n"));
    await pullAll(w);
    expect((await range(w.heston)).events.find((e: any) => e.title === "Board call").readOnly).toBe(true);
  });

  test("MC-T11 (review) Apple saying no to one change doesn't disconnect the account", async () => {
    const w = await world();
    const f = fake();
    await apple(w);
    const cal = (await list(w.heston)).accounts[0].calendars[0].id;
    f.forbidPut = true;
    const id = await w.heston.mutation(api.calendarSync.create, { calendarId: cal, title: "Gym", date: day(3), endDate: day(3), start: "07:00", end: "08:00", guests: [] });
    await settle(w);
    expect((await list(w.heston)).accounts[0].disconnected).toBe(false);
    expect(await w.t.run(async (ctx) => ctx.db.get(id as never))).toBeNull(); // a new event Apple refused isn't kept
    expect((await list(w.heston)).accounts[0].calendars[0].writable).toBe(false); // and the calendar shows as view only
    // Hosts: only Apple's calendar servers on the normal port.
    expect(() => appleUrl("https://evil.icloud.com/x", "https://caldav.icloud.com/")).toThrow();
    expect(() => appleUrl("https://p07-caldav.icloud.com:8443/x", "https://caldav.icloud.com/")).toThrow();
    expect(appleUrl("https://p123-caldav.icloud.com/x", "https://caldav.icloud.com/")).toBe("https://p123-caldav.icloud.com/x");
  });

  test("MC-T12 (review) hostile iCalendar: big repeat rules finish fast, huge UIDs are skipped, a lone CR can't start a line", () => {
    const many = (x: string, n: number) => Array.from({ length: n }, () => x).join(",");
    const rule = `RRULE:FREQ=YEARLY;BYMONTH=${many("1", 400)};BYDAY=${many("53MO", 400)};BYMONTHDAY=${many("15", 400)}\r\n`;
    const t0 = Date.now();
    eventsOf(icsOf("h1", "Hostile", "2027-01-01", rule), "2027-01-01", "2027-12-31");
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(eventsOf(icsOf("x".repeat(400), "Big UID", "2027-01-05"), "2027-01-01", "2027-02-01")).toEqual([]);
    // A daily series started long ago still shows this month.
    const old = eventsOf(icsOf("d1", "Meds", "2020-01-01", "RRULE:FREQ=DAILY\r\n"), "2027-01-10", "2027-01-12");
    expect(old.map((e) => e.span.date)).toEqual(["2027-01-10", "2027-01-11", "2027-01-12"]);
    // Only changed occurrences (no series): at most 500 come back; thousands of EXDATEs are cut short.
    const two = (n: number) => String(n).padStart(2, "0");
    const ov = (k: number) => `BEGIN:VEVENT\r\nUID:o1\r\nRECURRENCE-ID:2027${two(1 + (k % 12))}${two(1 + (k % 28))}T${two(k % 24)}0000\r\nDTSTART:20270105T0900${two(k % 60)}\r\nDTEND:20270105T1000${two(k % 60)}\r\nSUMMARY:O${k}\r\nEND:VEVENT\r\n`;
    const t1 = Date.now();
    const ovs = eventsOf(`BEGIN:VCALENDAR\r\n${Array.from({ length: 5000 }, (_, k) => ov(k)).join("")}END:VCALENDAR\r\n`, "2027-01-01", "2027-02-01");
    expect(ovs.length).toBeLessThanOrEqual(500);
    const exd = `EXDATE:${Array.from({ length: 50000 }, (_, k) => `2027${two(1 + (k % 12))}${two(1 + (k % 28))}T090000`).join(",")}\r\n`;
    eventsOf(icsOf("x1", "Ex", "2027-01-01", `RRULE:FREQ=DAILY\r\n${exd}`), "2027-01-01", "2027-02-01");
    expect(Date.now() - t1).toBeLessThan(3000);
    // An invitation whose guests aren't plain emails still counts as an invitation.
    expect(eventsOf(icsOf("i1", "Inv", "2027-01-05", "ORGANIZER:mailto:a@b.example\r\nATTENDEE:urn:uuid:1234\r\n"), "2027-01-01", "2027-02-01")[0].invited).toBe(true);
    expect(escapeText("Office\rATTENDEE:mailto:x@y.example")).not.toMatch(/\r/);
    expect(escapeText("one\r\ntwo")).toBe("one\\ntwo");
    const out = buildIcs({ uid: "u1", title: "T", location: "Office\rATTENDEE;RSVP=TRUE:mailto:someone@example.com", span: { date: "2027-01-05", endDate: "2027-01-05", start: "09:00", end: "10:00" } } as any);
    expect(out.split("\r\n").some((l) => l.startsWith("ATTENDEE"))).toBe(false);
    expect(out.replace(/\r\n/g, "")).not.toMatch(/\r/);
  });
});

// C-082 (Dec 21): "Add Google account" in the iPhone app comes back to the app, not to a browser that may not be signed in.
describe("C-082 Google sign-in started in the app", () => {
  const start = async (w: W, who: any, args: any = {}) => {
    process.env.GOOGLE_CLIENT_ID = "gid"; process.env.GOOGLE_CLIENT_SECRET = "gsecret";
    return new URL(await who.action(api.calendarAccounts.addGoogle, args));
  };
  const back = async (w: W, q: string) => (await w.t.fetch(`/calendar/callback?${q}`, { method: "GET" })).headers.get("location")!;
  /** The Mac app's page: where its button (and its script) goes, and the page itself. */
  const macBack = async (w: W, q: string) => {
    const r = await w.t.fetch(`/calendar/callback?${q}`, { method: "GET" });
    const html = await r.text();
    return { r, html, to: /<a id="open" href="([^"]+)"/.exec(html)![1].replace(/&amp;/g, "&") };
  };

  test("AG-T1 the app gets Google's answer at its own address and finishes it; the website's way is unchanged", async () => {
    const w = await world();
    fake();
    await mainGoogle(w);
    for (const app of ["wranglerportal", "wranglerportal-practice"]) {
      const url = await start(w, w.heston, { app });
      expect(Object.fromEntries(url.searchParams)).toMatchObject({ client_id: "gid", response_type: "code", redirect_uri: "https://stoic-marlin-221.convex.site/calendar/callback", prompt: "consent select_account", access_type: "offline" });
      expect(url.searchParams.get("scope")).toBe("openid email https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events");
      expect(url.search).not.toContain("+"); // spaces go as %20
      const to = new URL(await back(w, `code=c2&state=${url.searchParams.get("state")}`));
      expect(to.protocol).toBe(`${app}:`);
      expect(to.host).toBe("calendar-added");
      expect(await w.heston.action(api.calendar.finish, { code: to.searchParams.get("gcode")!, state: to.searchParams.get("gstate")! })).toEqual({ email: SECOND });
      await settle(w);
    }
    expect((await list(w.heston)).accounts).toHaveLength(1);
    const web = await start(w, w.heston);
    expect(await back(w, `code=c2&state=${web.searchParams.get("state")}`)).toMatch(/^https:\/\/app\.wranglerportal\.com\/settings\/calendar\?gcode=c2&gstate=/);
  });

  test("AG-T2 cancelling at Google goes back to the app too; only the app's own addresses are taken; a made-up state goes to the website", async () => {
    const w = await world();
    fake();
    await mainGoogle(w);
    const url = await start(w, w.heston, { app: "wranglerportal" });
    expect(await back(w, `error=access_denied&state=${url.searchParams.get("state")}`)).toBe("wranglerportal://calendar-added?calendar=error&reason=access_denied");
    await expect(start(w, w.heston, { app: "evil" })).rejects.toThrow();
    expect(await back(w, "code=c2&state=made-up")).toMatch(/^https:\/\/app\.wranglerportal\.com\/settings\/calendar/);
    await w.t.run(async (ctx) => { await ctx.db.insert("oauthStates", { state: "odd", userId: "x", kind: "calendarAdd", app: "evil", createdAt: Date.now() }); });
    expect(await back(w, "code=c2&state=odd")).toMatch(/^https:\/\/app\.wranglerportal\.com\//);
  });

  test("AG-T3 only the person who started it can finish it, and only once", async () => {
    const w = await world();
    fake();
    await mainGoogle(w);
    const pat = await withTeam(w);
    const s1 = (await start(w, w.heston, { app: "wranglerportal" })).searchParams.get("state")!;
    await expect(pat.action(api.calendar.finish, { code: "c2", state: s1 })).rejects.toThrow(/started by someone else/);
    const s2 = (await start(w, pat, { app: "wranglerportal" })).searchParams.get("state")!;
    expect(await pat.action(api.calendar.finish, { code: "c2", state: s2 })).toEqual({ email: SECOND });
    await expect(pat.action(api.calendar.finish, { code: "c2", state: s2 })).rejects.toThrow();
    await settle(w);
    expect((await list(w.heston)).accounts).toHaveLength(0); // Pat's own
  });

  test("AG-T4 a code caught by another app can't be finished with someone else's own sign-in; the secret never leaves the server", async () => {
    const w = await world();
    const f = fake();
    await mainGoogle(w);
    const pat = await withTeam(w);
    const his = await start(w, w.heston, { app: "wranglerportal" });
    expect(his.searchParams.get("code_challenge_method")).toBe("S256");
    f.challenge = his.searchParams.get("code_challenge")!; // Google ties the code "c2" to Heston's sign-in
    expect(f.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const verifier = await w.t.run(async (ctx) => (await ctx.db.query("oauthStates").withIndex("by_state", (q) => q.eq("state", his.searchParams.get("state")!)).unique())!.verifier!);
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(his.href).not.toContain(verifier);
    expect(await back(w, `code=c2&state=${his.searchParams.get("state")}`)).not.toContain(verifier);
    const pats = (await start(w, pat, { app: "wranglerportal" })).searchParams.get("state")!;
    await expect(pat.action(api.calendar.finish, { code: "c2", state: pats })).rejects.toThrow(/Invalid code verifier/);
    expect((await list(pat)).accounts).toHaveLength(0);
    expect(await w.heston.action(api.calendar.finish, { code: "c2", state: his.searchParams.get("state")! })).toEqual({ email: SECOND });
    await settle(w);
  });
  test("AG-T6 the Mac app gets Google's answer at its own addresses, for an added account and for the main calendar", async () => {
    const w = await world();
    const f = fake();
    await mainGoogle(w);
    for (const app of ["wranglerportal-mac", "wranglerportal-mac-preview"]) {
      const add = await start(w, w.heston, { app });
      const to = new URL((await macBack(w, `code=c2&state=${add.searchParams.get("state")}`)).to);
      expect(to.href).toBe(`${app}://calendar-added?gcode=c2&gstate=${add.searchParams.get("state")}`);
      expect(await w.heston.action(api.calendar.finish, { code: "c2", state: to.searchParams.get("gstate")! })).toEqual({ email: SECOND });
      const main = new URL(await w.heston.action(api.calendar.authUrl, { app }));
      expect(main.origin + main.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth"); // how the Mac app knows it
      expect(main.searchParams.get("state")).toMatch(/^[A-Za-z0-9_-]{16,80}$/);
      expect((await macBack(w, `error=access_denied&state=${main.searchParams.get("state")}`)).to).toBe(`${app}://calendar-added?calendar=error&reason=access_denied`);
      expect((await macBack(w, `code=c1&state=${main.searchParams.get("state")}`)).to).toBe(`${app}://calendar-added?gcode=c1&gstate=${main.searchParams.get("state")}`);
      f.challenge = main.searchParams.get("code_challenge")!; // Google ties the code to this sign-in's secret
      const other = new URL(await w.heston.action(api.calendar.authUrl, { app })).searchParams.get("state")!;
      await expect(w.boss.action(api.calendar.finish, { code: "c1", state: other })).rejects.toThrow(/someone else/); // another business's owner
      expect(await w.heston.action(api.calendar.finish, { code: "c1", state: main.searchParams.get("state")! })).toEqual({ email: "heston@wranglerproductions.com" });
      f.challenge = undefined;
      await settle(w);
    }
    await expect(w.heston.action(api.calendar.authUrl, { app: "evil" })).rejects.toThrow();
    const web = new URL(await w.heston.action(api.calendar.authUrl, {}));
    expect(await back(w, `code=c1&state=${web.searchParams.get("state")}`)).toMatch(/^https:\/\/app\.wranglerportal\.com\/settings\/calendar\?gcode=c1&gstate=/);
  });

  test("AG-T7 (Dec 22) the Mac app's tab says it can be closed, opens the app itself with a button as the way back, and gives nothing away", async () => {
    const w = await world();
    fake();
    await mainGoogle(w);
    for (const [app, name] of [["wranglerportal-mac", "WP"], ["wranglerportal-mac-preview", "WP Preview"]]) {
      const state = (await start(w, w.heston, { app })).searchParams.get("state");
      const ok = await macBack(w, `code=${encodeURIComponent('4/"><script>x</script>')}&state=${state}`);
      expect(ok.r.status).toBe(200);
      expect(ok.html).toContain(`${name} finishes adding your calendar once it opens. Then you can close this tab.`);
      expect(ok.html).toContain(`>Open ${name}</a>`);
      expect(ok.html).not.toContain("<script>x"); // whatever is in the answer stays text
      expect(new URL(ok.to).searchParams.get("gcode")).toBe('4/"><script>x</script>');
      const h = (k: string) => ok.r.headers.get(k);
      expect([h("cache-control"), h("referrer-policy"), h("x-frame-options")]).toEqual(["no-store", "no-referrer", "DENY"]);
      const nonce = /script-src 'nonce-([\w-]{20,})'/.exec(h("content-security-policy")!)![1];
      expect(h("content-security-policy")).toContain("default-src 'none'");
      expect(ok.html).toContain(`<script nonce="${nonce}">history.replaceState(null,"",location.pathname);addEventListener("load",function(){location.href=document.getElementById("open").href});</script>`);
      expect(ok.html).not.toMatch(/https?:\/\//); // nothing from anywhere else
      expect((await macBack(w, `error=access_denied&state=${state}`)).html).toMatch(/Nothing was connected.*cancelled/s);
      expect((await macBack(w, `error=server_error&state=${state}`)).html).toMatch(/Google couldn't finish the sign-in/);
    }
    // The iPhone's sign-in sheet still gets the direct redirect.
    const phone = (await start(w, w.heston, { app: "wranglerportal" })).searchParams.get("state");
    expect(await back(w, `code=c1&state=${phone}`)).toMatch(/^wranglerportal:\/\/calendar-added\?gcode=c1/);
  });

  test("AG-T5 the main calendar's sign-in carries the secret too", async () => {
    const w = await world();
    const f = fake();
    process.env.GOOGLE_CLIENT_ID = "gid"; process.env.GOOGLE_CLIENT_SECRET = "gsecret";
    const url = new URL(await w.heston.action(api.calendar.authUrl, {}));
    f.challenge = url.searchParams.get("code_challenge")!;
    expect(f.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await w.heston.action(api.calendar.finish, { code: "c1", state: url.searchParams.get("state")! })).toEqual({ email: "heston@wranglerproductions.com" });
    await settle(w);
  });
});

// C-083 (Dec 21): a calendar shared as busy times only. Google sends no titles or details.
describe("C-083 busy-only calendars", () => {
  const busy = (id: string, h: string, x: any = {}) => ({ id, cal: ICG, status: "confirmed", updated: "2026-12-01T00:00:00Z", visibility: "private", start: { dateTime: `${day(1)}T${h}:00:00-06:00` }, end: { dateTime: `${day(1)}T${h}:30:00-06:00` }, ...x });
  const seen = async (w: W) => (await range(w.heston)).events.filter((e: any) => e.date === day(1)).map((e: any) => [e.title, e.detailsHidden, e.readOnly, e.location]);

  test("BO-T1 on the main account: events say Busy, the calendar says so; once details are shared the real titles come in", async () => {
    const w = await world();
    const f = fake();
    f.icg = "freeBusyReader";
    f.google.main.set("b1", busy("b1", "14"));
    f.google.main.set("m1", { ...busy("m1", "09"), cal: MAIN, visibility: undefined }); // his own untitled event isn't "Busy"
    await mainGoogle(w);
    await w.heston.mutation(api.calendarSync.setShown, { calendarId: ICG, on: true });
    await settle(w);
    expect((await seen(w)).sort()).toEqual([["(No title)", false, false, null], ["Busy", true, true, null]]);
    const cals = async () => Object.fromEntries((await list(w.heston)).main.calendars.map((c: any) => [c.name, c.busyOnly]));
    expect(await cals()).toEqual({ ICG: true, Wrangler: false });
    expect((await range(w.heston)).conn.calendars.find((c: any) => c.id === ICG)).toMatchObject({ busyOnly: true, writable: false });
    // ICG shares everything: nothing about the event itself changed in Google, and its title still arrives.
    f.icg = "reader";
    f.google.main.set("b1", busy("b1", "14", { summary: "Edit review", location: "Room 2", visibility: undefined }));
    await w.t.action(anyApi.calendarSync.pullAll as any, {}); await settle(w);
    expect(await cals()).toEqual({ ICG: false, Wrangler: false });
    expect(await seen(w)).toContainEqual(["Edit review", false, true, "Room 2"]);
  });

  test("BO-T2 the same on an added account; someone else's private event on a full calendar is Busy too", async () => {
    const w = await world();
    const f = fake();
    await mainGoogle(w);
    f.icg = "freeBusyReader";
    f.google.second.set("b1", busy("b1", "14"));
    await secondGoogle(w);
    const icg = async () => (await list(w.heston)).accounts[0].calendars.find((c: any) => c.name === "ICG");
    expect(await icg()).toMatchObject({ busyOnly: true, on: false });
    await w.heston.mutation(api.calendarAccounts.setCalendar, { calendarId: (await icg()).id, on: true });
    await settle(w);
    expect(await seen(w)).toEqual([["Busy", true, true, null]]);
    f.icg = "reader";
    f.google.second.set("b1", busy("b1", "14", { summary: "Edit review", visibility: undefined }));
    f.google.second.set("b2", busy("b2", "16"));
    await pullAll(w);
    expect(await icg()).toMatchObject({ busyOnly: false });
    expect((await seen(w)).sort()).toEqual([["Busy", true, true, null], ["Edit review", false, true, null]]);
  });

  test("BO-T3 a calendar cut back to busy times only: the old details stop showing and are deleted (main and added)", async () => {
    const w = await world();
    const f = fake();
    f.icg = "reader";
    const full = { summary: "Edit review", location: "Room 2", description: "Bring the drive", attendees: [{ email: "guest@icgadv.example" }], visibility: undefined };
    f.google.main.set("b1", busy("b1", "14", full));
    f.google.second.set("b1", busy("b1", "15", full));
    await mainGoogle(w);
    await secondGoogle(w);
    await w.heston.mutation(api.calendarSync.setShown, { calendarId: ICG, on: true });
    const extra = (await list(w.heston)).accounts[0].calendars.find((c: any) => c.name === "ICG");
    await w.heston.mutation(api.calendarAccounts.setCalendar, { calendarId: extra.id, on: true });
    await settle(w);
    const evs = async () => (await range(w.heston)).events.filter((e: any) => e.date === day(1));
    expect((await evs()).map((e: any) => [e.title, e.location, e.description, e.guestEmails])).toEqual([1, 2].map(() => ["Edit review", "Room 2", "Bring the drive", ["guest@icgadv.example"]]));
    // ICG goes back to free/busy: the events themselves didn't change in Google.
    f.icg = "freeBusyReader";
    f.google.main.set("b1", busy("b1", "14"));
    f.google.second.set("b1", busy("b1", "15"));
    await w.t.action(anyApi.calendarSync.pullAll as any, {}); await settle(w);
    await pullAll(w);
    expect((await evs()).map((e: any) => [e.title, e.detailsHidden, e.location, e.description, e.guestEmails, e.guests, e.conference])).toEqual([1, 2].map(() => ["Busy", true, null, null, [], [], null]));
    const rows = await w.t.run(async (ctx) => (await ctx.db.query("calendarEvents").collect()).filter((r) => r.googleId === "b1"));
    expect(rows).toHaveLength(2);
    for (const r of rows) { expect(r).toMatchObject({ title: "(No title)", guests: [] }); expect(r.location).toBeUndefined(); expect(r.description).toBeUndefined(); }
  });
  test("BO-T4 a private event with no title but with guests or a place isn't called Busy", async () => {
    expect(heldBack({ title: "(No title)", readOnly: true, visibility: "private", guests: [] }, false)).toBe(true);
    for (const x of [{ guests: [{ email: "a@b.example" }] }, { location: "Room 2" }, { description: "Notes" }]) expect(heldBack({ title: "(No title)", readOnly: true, visibility: "private", ...x }, false)).toBe(false);
    expect(heldBack({ title: "Edit review", location: "Room 2" }, true)).toBe(true); // busy-only: never shown, whatever is saved
  });

  // Dec 22 review (M1): one changed iCloud event used to read every row of its calendar in one step.
  test("a changed iCloud event's old rows go a page at a time; the rest, and an edit on its way, stay", async () => {
    const w = await world();
    const accountId = await w.t.run(async (ctx) => {
      const u = (await ctx.db.query("users").collect())[0]!;
      const id = await ctx.db.insert("calendarAccounts", { businessId: w.A, provider: "apple", email: "a@icloud.com", addedBy: u._id, team: false, list: [{ id: "cal", name: "Home", color: 1, on: true, writable: true }], connectedAt: 1 } as never);
      for (let n = 0; n < 250; n++) await ctx.db.insert("calendarEvents", { businessId: w.A, kind: "google", accountId: id, calendarId: `acct:${id}:cal`, googleId: `k${String(n).padStart(3, "0")}`, title: `E${n}`, date: "2027-01-01", endDate: "2027-01-01", guests: [], gUpdated: 1, createdAt: 1, syncedAt: 1, href: n % 50 === 0 ? "changed.ics" : `other${n}.ics`, ...(n === 200 ? { pending: "update", pendingAt: 1 } : {}) } as never);
      return id;
    });
    let cursor: string | null = null, steps = 0;
    for (let done = false; !done; steps++) { const r: { cursor: string; done: boolean } = await w.t.mutation(anyApi.calendarAccounts!.dropHrefs!, { asBusiness: w.A, accountId, calendar: "cal", hrefs: ["changed.ics"], keepKeys: ["k050"], cursor } as never); cursor = r.cursor; done = r.done; }
    expect(steps).toBeGreaterThan(1);
    const left = await w.t.run(async (ctx) => (await ctx.db.query("calendarEvents").collect()).filter((r) => r.accountId === accountId));
    expect(left.length).toBe(247); // 0, 100 and 150 went; 50 is written again and 200 is on its way
    expect(left.filter((r) => r.href === "changed.ics").map((r) => r.googleId).sort()).toEqual(["k050", "k200"]);
  });
});

// Dec 22 (Heston: "I can't remove calendars. I should be able to remove them"): one calendar off WP, and back.
describe("RC remove one calendar", () => {
  test("RC1 an added account's calendar: gone from every list and view, its events deleted, not read again, still gone after a sync; put back, it's shown again as it was", async () => {
    const w = await world();
    const f = fake();
    await mainGoogle(w);
    await secondGoogle(w);
    f.google.second.set("g1", { id: "g1", cal: SECOND, status: "confirmed", summary: "Gym", start: { date: day(2) }, end: { date: day(3) }, updated: new Date().toISOString() });
    await pullAll(w);
    const cal = (await list(w.heston)).accounts[0].calendars.find((c: any) => c.on);
    await w.heston.mutation(api.calendarAccounts.setCalendar, { calendarId: cal.id, color: 6, name: "Mine" });
    expect((await range(w.heston)).events.map((e: any) => e.title)).toContain("Gym");
    await w.heston.mutation(api.calendarAccounts.setRemoved, { calendarId: cal.id, removed: true });
    await settle(w);
    for (let i = 0; i < 2; i++) {
      const l = await list(w.heston), r = await range(w.heston);
      expect(l.accounts[0].calendars.some((c: any) => c.id === cal.id)).toBe(false);
      expect(r.extra[0].calendars.some((c: any) => c.id === cal.id)).toBe(false);
      expect(l.removed).toEqual([{ id: cal.id, name: "Mine", account: SECOND }]);
      expect(r.events.some((e: any) => e.title === "Gym")).toBe(false);
      expect((await rows(w)).some((x) => x.calendarId === cal.id)).toBe(false);
      await pullAll(w); // the list comes from Google again: it stays removed
    }
    expect(f.google.second.has("g1")).toBe(true); // nothing changed in Google
    await expect(w.heston.mutation(api.calendarAccounts.setCalendar, { calendarId: cal.id, on: true })).rejects.toThrow(/isn't here/);
    await expect(w.heston.mutation(api.calendarSync.create, { calendarId: cal.id, title: "x", date: day(3), endDate: day(3), guests: [] })).rejects.toThrow(/can't add/);
    await w.heston.mutation(api.calendarAccounts.setRemoved, { calendarId: cal.id, removed: false });
    await settle(w);
    const l = await list(w.heston);
    expect(l.removed).toEqual([]);
    expect(l.accounts[0].calendars.find((c: any) => c.id === cal.id)).toMatchObject({ on: true, color: 6, name: "Mine" });
    expect((await range(w.heston)).events.map((e: any) => e.title)).toContain("Gym");
  });

  test("RC2 the main account's: the same, except the one shoots go on, which can't be removed; picking a removed one for shoots puts it back", async () => {
    const w = await world();
    const f = fake();
    f.icg = "reader";
    f.google.main.set("i1", { id: "i1", cal: ICG, status: "confirmed", summary: "Edit review", start: { date: day(2) }, end: { date: day(3) }, updated: new Date().toISOString() });
    await mainGoogle(w);
    await w.heston.mutation(api.calendarSync.setShown, { calendarId: ICG, on: true });
    await settle(w);
    expect((await range(w.heston)).events.map((e: any) => e.title)).toContain("Edit review");
    await expect(w.heston.mutation(api.calendarAccounts.setRemoved, { calendarId: MAIN, removed: true })).rejects.toThrow(/Shoots go on this calendar/);
    await w.heston.mutation(api.calendarAccounts.setRemoved, { calendarId: ICG, removed: true });
    await settle(w);
    await w.t.action(anyApi.calendarSync.pullAll as any, {}); await settle(w);
    const l = await list(w.heston), r = await range(w.heston);
    expect(l.main.mine).toBe(true);
    expect([...l.main.calendars, ...r.conn.calendars].some((c: any) => c.id === ICG)).toBe(false);
    expect(l.removed).toEqual([{ id: ICG, name: "ICG", account: l.main.email }]);
    expect(r.events.some((e: any) => e.title === "Edit review")).toBe(false);
    expect((await rows(w)).some((x) => x.calendarId === ICG)).toBe(false);
    await expect(w.heston.mutation(api.calendarSync.setShown, { calendarId: ICG, on: true })).rejects.toThrow(/isn't on your Google/);
    await expect(w.heston.mutation(api.calendarSync.create, { calendarId: ICG, title: "x", date: day(3), endDate: day(3), guests: [] })).rejects.toThrow(/can't add/);
    await w.heston.mutation(api.calendarAccounts.setRemoved, { calendarId: ICG, removed: false });
    await settle(w);
    expect((await range(w.heston)).events.map((e: any) => e.title)).toContain("Edit review");
    await w.heston.mutation(api.calendarAccounts.setRemoved, { calendarId: ICG, removed: true });
    await w.heston.mutation(api.calendar.save, { calendarId: ICG, calendarName: "ICG", inviteVendors: false, inviteClient: false });
    await settle(w);
    expect((await list(w.heston)).main.calendars.find((c: any) => c.id === ICG)).toMatchObject({ on: true, picked: true });
  });

  test("RC3 whose it is: a team member can't remove the owner's (main or shared), and never sees what was removed; another business can't reach any of it", async () => {
    const w = await world();
    fake().icg = "reader";
    const pat = await withTeam(w);
    await mainGoogle(w);
    await secondGoogle(w);
    const acct = (await list(w.heston)).accounts[0];
    await w.heston.mutation(api.calendarAccounts.setShare, { accountId: acct.id, team: true });
    const id = acct.calendars[0].id;
    await expect(pat.mutation(api.calendarAccounts.setRemoved, { calendarId: id, removed: true })).rejects.toThrow(/Only the person who connected/);
    await expect(pat.mutation(api.calendarAccounts.setRemoved, { calendarId: ICG, removed: true })).rejects.toThrow(/Only the owner/);
    for (const c of [id, ICG]) await expect(w.boss.mutation(api.calendarAccounts.setRemoved, { calendarId: c, removed: true })).rejects.toThrow(/isn't here/);
    for (const c of [id, ICG]) await w.heston.mutation(api.calendarAccounts.setRemoved, { calendarId: c, removed: true });
    const seen = await list(pat);
    expect([seen.main.mine, seen.removed]).toEqual([false, []]);
    expect(JSON.stringify(seen)).not.toContain(ICG);
    for (const c of [id, ICG]) await expect(pat.mutation(api.calendarAccounts.setRemoved, { calendarId: c, removed: false })).rejects.toThrow(/Only the/);
    expect((await list(w.boss)).removed).toEqual([]);
    expect((await list(w.heston)).removed.map((r: any) => r.id).sort()).toEqual([id, ICG].sort());
  });

  test("RC4 (review) removed, or removed and put back, while it's being read: nothing is left behind, and nothing is missing after", async () => {
    const w = await world();
    const f = fake();
    f.icg = "reader";
    const ev = (id: string, cal: string, summary: string) => ({ id, cal, status: "confirmed", summary, start: { date: day(2) }, end: { date: day(3) }, updated: new Date().toISOString() });
    f.google.main.set("i1", ev("i1", ICG, "Edit review"));
    f.google.second.set("g1", ev("g1", SECOND, "Gym"));
    await mainGoogle(w);
    await w.heston.mutation(api.calendarSync.setShown, { calendarId: ICG, on: true });
    await secondGoogle(w);
    const added = (await list(w.heston)).accounts[0].calendars.find((c: any) => c.on);
    const accountId = (await list(w.heston)).accounts[0].id;
    const set = (calendarId: string, removed: boolean) => w.heston.mutation(api.calendarAccounts.setRemoved, { calendarId, removed });
    const as = { asBusiness: w.A } as const;
    const titles = async () => (await range(w.heston)).events.map((e: any) => e.title).sort();
    const began = Date.now() - 1;
    // A read that began before: its page and its token arrive after the calendar was removed.
    await set(ICG, true); await set(added.id, true); await settle(w);
    const late = async () => {
      await w.t.mutation(anyApi.calendarSync.apply as any, { ...as, calendarId: ICG, items: [{ id: "i1", status: "confirmed", summary: "Edit review", start: { date: day(2) }, end: { date: day(3) }, updated: new Date().toISOString() }] });
      await w.t.mutation(anyApi.calendarSync.saveToken as any, { ...as, calendarId: ICG, syncToken: "late", began });
      await w.t.mutation(anyApi.calendarAccounts.saveToken as any, { ...as, accountId, calendarId: SECOND, syncToken: "late", began });
    };
    await late();
    expect((await rows(w)).filter((r) => [ICG, added.id].includes(r.calendarId))).toEqual([]);
    // Put back before that read ends: its token would mean "only changes from now on", with everything already deleted.
    await set(ICG, false); await set(added.id, false);
    await late();
    await settle(w); await w.t.action(anyApi.calendarSync.pullAll as any, {}); await settle(w); await pullAll(w);
    expect(await titles()).toEqual(["Edit review", "Gym"]);
  });

  test("RC5 (review) not while a change is still on its way, nor the calendar Booking calls checks; a removed one is off Booking calls' list, and stays removed when Google leaves it out for a while", async () => {
    const w = await world();
    const f = fake();
    f.icg = "owner";
    await mainGoogle(w);
    await w.heston.mutation(api.calendarSync.setShown, { calendarId: ICG, on: true });
    await settle(w);
    const id = await w.heston.mutation(api.calendarSync.create, { calendarId: MAIN, title: "x", date: day(3), endDate: day(3), guests: [] });
    await w.t.run(async (ctx) => { await ctx.db.patch(id as never, { calendarId: ICG } as never); });
    await expect(w.heston.mutation(api.calendarAccounts.setRemoved, { calendarId: ICG, removed: true })).rejects.toThrow(/still being saved/);
    await w.t.run(async (ctx) => { await ctx.db.delete(id as never); });
    const prefs = { lengthMin: 30, bufferMin: 0, aheadDays: 14, noticeHours: 12, hours: Array.from({ length: 7 }, () => ({ on: true, start: "09:00", end: "17:00" })) };
    await w.heston.mutation(api.calls.saveSettings, { ...prefs, calendarId: ICG });
    await expect(w.heston.mutation(api.calendarAccounts.setRemoved, { calendarId: ICG, removed: true })).rejects.toThrow(/Booking calls checks/);
    await w.heston.mutation(api.calls.saveSettings, { ...prefs, calendarId: MAIN });
    await w.heston.mutation(api.calendarAccounts.setRemoved, { calendarId: ICG, removed: true });
    expect((await w.heston.query(api.calls.settings, {}) as any).calendar.list.map((c: any) => c.id)).toEqual([MAIN]);
    await expect(w.heston.mutation(api.calls.saveSettings, { ...prefs, calendarId: ICG })).rejects.toThrow(/Pick one of your calendars/);
    for (const icg of ["", "owner"]) { f.icg = icg as never; await w.t.action(anyApi.calendarSync.pullAll as any, {}); await settle(w); expect((await list(w.heston)).removed.map((r: any) => r.id)).toEqual([ICG]); }
  });
});

describe("C-123 invites not answered yet, in added accounts", () => {
  const ask = (who: string, stat: string) => `ORGANIZER:mailto:boss@other.example\r\nATTENDEE;PARTSTAT=${stat}:mailto:${who}\r\n`;
  test("Apple: marked when this Apple ID hasn't answered, not when someone else hasn't", async () => {
    const w = await world();
    const f = fake();
    await mainGoogle(w);
    f.appleSet("e1", icsOf("e1", "School play", day(2), ask(APPLE_ID, "NEEDS-ACTION")));
    f.appleSet("e2", icsOf("e2", "Dentist", day(3), ask("sam@rivera.example", "NEEDS-ACTION")));
    await apple(w);
    const marks = async () => Object.fromEntries((await range(w.heston)).events.map((e: any) => [e.title, e.unanswered]));
    expect(await marks()).toEqual({ "School play": true, Dentist: false });
    f.appleSet("e1", icsOf("e1", "School play", day(2), ask(APPLE_ID, "ACCEPTED")));
    await pullAll(w);
    expect(await marks()).toEqual({ "School play": false, Dentist: false });
  });
  test("a second Google account: marked, and an account read before this is read again once", async () => {
    const w = await world();
    const f = fake();
    await mainGoogle(w);
    f.google.second.set("s1", { id: "s1", cal: SECOND, summary: "Table read", status: "confirmed", updated: new Date().toISOString(), start: { dateTime: `${day(2)}T09:00:00-06:00` }, end: { dateTime: `${day(2)}T10:00:00-06:00` }, attendees: [{ email: SECOND, self: true, responseStatus: "needsAction" }] });
    await secondGoogle(w);
    const mark = async () => (await range(w.heston)).events.find((e: any) => e.title === "Table read").unanswered;
    expect(await mark()).toBe(true);
    await w.t.run(async (ctx) => {
      for (const e of await ctx.db.query("calendarEvents").collect()) await ctx.db.patch(e._id, { unanswered: undefined });
      for (const a of await ctx.db.query("calendarAccounts").collect()) await ctx.db.patch(a._id, { list: a.list.map(({ answers: _, ...x }: any) => x) });
    });
    const n = f.calls.length;
    await pullAll(w);
    const reads = f.calls.slice(n).filter((c) => c.url.includes(`/calendars/${encodeURIComponent(SECOND)}/events`));
    expect(reads.map((c) => c.url.includes("syncToken="))).toEqual([false]);
    expect(await mark()).toBe(true);
  });
  // Dec 22, live: the one full read after C-123 ran out of time on both added accounts, and every pull after it.
  test("a big account whose full read broke off: nothing is dropped meanwhile, and the next pull finishes it by itself", async () => {
    const w = await world();
    const f = fake();
    await mainGoogle(w);
    const event = (i: number) => ({ id: `b${i}`, cal: SECOND, summary: `Big ${i}`, status: "confirmed", updated: "2026-12-01T00:00:00Z", description: "x".repeat(2000), start: { dateTime: `${day(i % 18)}T09:00:00-06:00` }, end: { dateTime: `${day(i % 18)}T10:00:00-06:00` }, attendees: [{ email: SECOND, self: true, responseStatus: i % 10 ? "accepted" : "needsAction" }] });
    for (let i = 0; i < 400; i++) f.google.second.set(`b${i}`, event(i));
    await secondGoogle(w);
    const mine = async () => (await rows(w)).filter((r) => r.googleId.startsWith("b"));
    expect(await mine()).toHaveLength(400);
    // As the live site was left: marked as read for invites, but with no sync token and no marks.
    await w.t.run(async (ctx) => {
      for (const e of await ctx.db.query("calendarEvents").collect()) await ctx.db.patch(e._id, { unanswered: undefined });
      for (const a of await ctx.db.query("calendarAccounts").collect()) await ctx.db.patch(a._id, { list: a.list.map(({ syncToken: _, ...x }: any) => x) });
    });
    f.google.second.delete("b7"); // gone from Google since
    // Google gives 250 events a page; the second page breaks off the first time.
    const real = globalThis.fetch;
    let broken = true;
    const reads: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: any, init?: any) => {
      const url = String(input?.url ?? input);
      if (!url.includes(`/calendars/${encodeURIComponent(SECOND)}/events?`) || url.includes("syncToken=")) return await real(input, init);
      const at = Number(new URL(url).searchParams.get("pageToken") ?? 0);
      reads.push(String(at));
      if (at && broken) return new Response("{}", { status: 500 });
      const all = [...f.google.second.values()];
      return new Response(JSON.stringify({ items: all.slice(at, at + 250), ...(at + 250 < all.length ? { nextPageToken: String(at + 250) } : { nextSyncToken: "after" }) }), { status: 200 });
    }));
    const acct = async () => (await w.t.run(async (ctx) => await ctx.db.query("calendarAccounts").collect()))[0] as any;
    await pullAll(w);
    expect(await mine()).toHaveLength(400); // not one dropped, the one gone from Google included, until a whole read says so
    expect((await acct()).lastError).toMatch(/Didn't sync/);
    expect((await acct()).list.find((c: any) => c.id === SECOND).syncToken).toBeUndefined();
    broken = false;
    await pullAll(w);
    expect(reads).toEqual(["0", "250", "0", "250"]);
    const after = await mine();
    expect(after).toHaveLength(399);
    expect(after.some((r) => r.googleId === "b7")).toBe(false);
    expect(after.filter((r) => r.unanswered)).toHaveLength(40);
    expect((await acct()).lastError).toBeUndefined();
    expect((await acct()).pullingSince).toBeUndefined();
    expect((await acct()).list.find((c: any) => c.id === SECOND).syncToken).toBe("after");
    await pullAll(w); // and from then on only what changed is read
    expect(reads).toHaveLength(4);
  });
});
