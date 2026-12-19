// Dec 19, Heston's calendar round (C-041..C-048): the iPhone app's new event sheet.
//   CF1 Google Meet: an event made with conference "meet" asks Google for a Meet link (conferenceDataVersion=1) and keeps
//       the link Google made; taking it off sends no conference; the range shows it
//   CF2 Zoom is connected per business through Zoom's own sign-in: the sign-in code only works for the owner who started
//       it, within 15 minutes, once; no token ever leaves the backend; disconnect revokes and forgets it
//   CF3 a Zoom event: refused until Zoom is connected; the meeting is made on the business's Zoom account, its link goes
//       in the description, it moves with the event and is deleted with it
//   CF4 Zoom's refresh token changes every refresh: only one refresh runs at a time, the new token is kept; a refused
//       one marks Zoom disconnected (and an event's write says so)
//   CF5 the sheet's other settings reach Google: description, reminders, busy/free, visibility, repeat (labels or an
//       RRULE; a bad one is refused); read back from Google too
//   CF6 prefs "calendar": the calendar's own settings, checked; the calls are in the app contract
//   CF7 security review (Dec 19): M1 a refresh that loses the race neither disconnects nor writes an old token; L1 the
//       app's keys refused doesn't disconnect; M2 only zoom.us links count; M3 no Zoom on repeating events, a meeting
//       goes with its event deleted in Google, and is known again from the event; L5 Zoom down doesn't stop the Google
//       write; L6 a Zoom line on someone else's event is left alone; L7 two pushes make one meeting
// Google and Zoom are faked (fetch is stubbed). Nothing real is called.
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import { readFileSync } from "node:fs";
import { world } from "./payHarness";
import { todayCentral } from "../convex/lib/bookings";
import { ruleOf, withZoom, zoomIn } from "../convex/calendarSync";
import { calendarPrefsOk } from "../convex/lib/calendarPrefs";

const api = anyApi;
beforeAll(() => {
  process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
  process.env.SITE_URL = "https://app.wranglerportal.com";
  process.env.CONVEX_SITE_URL = "https://stoic-marlin-221.convex.site";
  process.env.RESEND_API_KEY = "re_test";
  process.env.EMAIL_ONLY_TO = "";
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); for (const k of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "ZOOM_CLIENT_ID", "ZOOM_CLIENT_SECRET"]) delete process.env[k]; });
type W = Awaited<ReturnType<typeof world>>;
const day = (n: number) => { const d = new Date(`${todayCentral()}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const CAL = "wrangler@group.calendar.google.com";

/** Google (one account, one calendar) and Zoom, as far as these calls go. */
function fake() {
  const f = {
    calls: [] as Array<{ method: string; url: string; body: any }>,
    events: new Map<string, any>(), meetings: new Map<string, any>(), n: 0, zn: 0,
    zoomRefresh: "zrt-1", zoomRefreshFails: false, zoomRevoked: [] as string[],
    writes: () => f.calls.filter((c) => c.method !== "GET" && c.url.includes("googleapis.com/calendar") && c.url.includes("/events")),
    zoomCalls: () => f.calls.filter((c) => c.url.startsWith("https://api.zoom.us/")),
  };
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? "GET";
    const ok = (j: unknown, status = 200) => new Response(JSON.stringify(j), { status });
    const body = typeof init?.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : init?.body ? String(init.body) : null;
    f.calls.push({ method, url, body });
    if (url === "https://api.resend.com/emails") return ok({ id: "em" });
    if (url === "https://oauth2.googleapis.com/token") return ok({ access_token: `gat-${++f.n}`, expires_in: 3600, refresh_token: "grt", id_token: `x.${btoa(JSON.stringify({ email: "heston@wranglerproductions.com" })).replace(/=+$/, "")}.y` });
    if (url.includes("/users/me/calendarList")) return ok({ items: [{ id: CAL, summary: "Wrangler", primary: true, accessRole: "owner" }] });
    const m = /googleapis\.com\/calendar\/v3\/calendars\/([^/?]+)\/events(?:\/([^?]+))?(?:\?(.*))?$/.exec(url);
    if (m) {
      const id = m[2] ? decodeURIComponent(m[2]) : null;
      const q = new URLSearchParams(m[3] ?? "");
      const conf = (e: any) => {
        if (q.get("conferenceDataVersion") !== "1") { delete e.conferenceData; return e; }
        if (e.conferenceData?.createRequest) { const link = `https://meet.google.com/abc-${++f.n}`; return { ...e, hangoutLink: link, conferenceData: { entryPoints: [{ entryPointType: "video", uri: link }] } }; }
        if (e.conferenceData === null) { const { hangoutLink: _h, conferenceData: _c, ...rest } = e; return rest; }
        return e;
      };
      if (method === "GET" && !id) return ok({ items: [...f.events.values()].filter((e) => q.get("syncToken") || e.status !== "cancelled"), nextSyncToken: `t${f.n}` }); // a sync-token read sends deletions too
      if (method === "POST") { const e = conf({ ...body, status: "confirmed", updated: new Date(Date.now() + f.n++).toISOString(), htmlLink: "https://calendar.google.com/x" }); f.events.set(e.id, e); return ok(e); }
      if (method === "PATCH") { const cur = f.events.get(id!); if (!cur) return ok({}, 404); const e = conf({ ...cur, ...body, updated: new Date(Date.now() + 1000 + f.n++).toISOString() }); f.events.set(id!, e); return ok(e); }
      if (method === "DELETE") { const cur = f.events.get(id!); if (cur) f.events.set(id!, { ...cur, status: "cancelled" }); return new Response(null, { status: 204 }); }
    }
    // Zoom
    if (url === "https://zoom.us/oauth/token") {
      const p = new URLSearchParams(String(body));
      if (String((init?.headers as Record<string, string>).authorization) !== `Basic ${btoa("zid:zsecret")}`) return ok({ reason: "Invalid client_id or client_secret", error: "invalid_client" }, 401);
      if (p.get("grant_type") === "refresh_token") {
        if (f.zoomRefreshFails || p.get("refresh_token") !== f.zoomRefresh) return ok({ reason: "Invalid Token!", error: "invalid_grant" }, 400);
        f.zoomRefresh = `zrt-${++f.zn + 1}`; // a new one every time; the old one stops working
        return ok({ access_token: `zat-${f.zn}`, refresh_token: f.zoomRefresh, expires_in: 3600 });
      }
      if (p.get("code") !== "zc1") return ok({ reason: "Invalid authorization code" }, 400);
      return ok({ access_token: "zat-0", refresh_token: f.zoomRefresh, expires_in: 3600 });
    }
    if (url.startsWith("https://zoom.us/oauth/revoke")) { expect(new URL(url).search).toBe(""); f.zoomRevoked.push(new URLSearchParams(String(body)).get("token")!); return ok({ status: "success" }); }
    if (url.startsWith("https://api.zoom.us/v2/")) {
      if (!/^Bearer zat-/.test(String((init?.headers as Record<string, string>).authorization))) return ok({ message: "Invalid access token." }, 401);
      if (url === "https://api.zoom.us/v2/users/me") return ok({ email: "heston@wranglerproductions.com" });
      if (url === "https://api.zoom.us/v2/users/me/meetings" && method === "POST") { const id = 8_100_000_000 + ++f.zn; const mt = { ...body, id, join_url: `https://us06web.zoom.us/j/${id}?pwd=x` }; f.meetings.set(String(id), mt); return ok(mt, 201); }
      const mm = /\/v2\/meetings\/(\d+)$/.exec(url);
      if (mm) {
        if (!f.meetings.has(mm[1])) return ok({ message: "Meeting does not exist" }, 404);
        if (method === "PATCH") { f.meetings.set(mm[1], { ...f.meetings.get(mm[1]), ...body }); return new Response(null, { status: 204 }); }
        if (method === "DELETE") { f.meetings.delete(mm[1]); return new Response(null, { status: 204 }); }
      }
    }
    return new Response("{}", { status: 500 });
  }));
  return f;
}
const settle = async (w: W) => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] }); await w.t.finishAllScheduledFunctions(vi.runAllTimers); vi.useRealTimers(); };
async function google(w: W) {
  process.env.GOOGLE_CLIENT_ID = "gid"; process.env.GOOGLE_CLIENT_SECRET = "gsecret";
  const url = new URL(await w.heston.action(api.calendar.authUrl, {}));
  await w.heston.action(api.calendar.finish, { code: "c1", state: url.searchParams.get("state")! });
  await w.heston.mutation(api.calendar.save, { calendarId: CAL, calendarName: "Wrangler", inviteVendors: false, inviteClient: false });
  await settle(w);
}
async function connectZoom(w: W) {
  process.env.ZOOM_CLIENT_ID = "zid"; process.env.ZOOM_CLIENT_SECRET = "zsecret";
  const url = new URL(await w.heston.action(api.zoom.authUrl, {}));
  expect(url.origin + url.pathname).toBe("https://zoom.us/oauth/authorize");
  const r = await w.t.fetch(`/zoom/callback?code=zc1&state=${url.searchParams.get("state")}`, { method: "GET" });
  const back = new URL(r.headers.get("location")!);
  expect(back.pathname).toBe("/settings/calendar");
  return await w.heston.action(api.zoom.finish, { code: back.searchParams.get("zcode")!, state: back.searchParams.get("zstate")! });
}
const ev = (over: Record<string, unknown> = {}) => ({ title: "Client call", date: day(3), endDate: day(3), start: "10:00", end: "10:30", guests: [], ...over });
const row = (w: W, id: string) => w.t.run(async (ctx) => ctx.db.get(id as never)) as Promise<any>;
const inRange = async (w: W, id: string) => ((await w.heston.query(api.calendarSync.range, { from: day(-1), to: day(10) })).events as any[]).find((e) => e._id === id);

describe("Calendar round: conferencing and the event sheet", () => {
  test("CF1 Google Meet: asked for, kept, shown, taken off", async () => {
    const w = await world();
    const f = fake();
    await google(w);
    const id = await w.heston.mutation(api.calendarSync.create, ev({ conference: "meet" }));
    await settle(w);
    const post = f.writes().find((c) => c.method === "POST")!;
    expect(new URL(post.url).searchParams.get("conferenceDataVersion")).toBe("1");
    expect(post.body.conferenceData.createRequest.conferenceSolutionKey).toEqual({ type: "hangoutsMeet" });
    const r = await row(w, id);
    expect(r.meet).toMatch(/^https:\/\/meet\.google\.com\//);
    expect(r.confDirty).toBeUndefined();
    expect((await inRange(w, id)).conference).toEqual({ kind: "meet", url: r.meet });
    // An edit that leaves conference out keeps it, and sends no conference.
    await w.heston.mutation(api.calendarSync.update, { eventId: id, ...ev({ title: "Client call 2" }), notify: false });
    await settle(w);
    const patch1 = f.writes().filter((c) => c.method === "PATCH").at(-1)!;
    expect(new URL(patch1.url).searchParams.get("conferenceDataVersion")).toBeNull();
    expect("conferenceData" in patch1.body).toBe(false);
    expect((await row(w, id)).meet).toBe(r.meet);
    // "none" takes it off.
    await w.heston.mutation(api.calendarSync.update, { eventId: id, ...ev({ conference: "none" }), notify: false });
    await settle(w);
    const patch2 = f.writes().filter((c) => c.method === "PATCH").at(-1)!;
    expect(new URL(patch2.url).searchParams.get("conferenceDataVersion")).toBe("1");
    expect(patch2.body.conferenceData).toBeNull();
    const after = await row(w, id);
    expect(after.conf).toBeUndefined();
    expect(after.meet).toBeUndefined();
    expect((await inRange(w, id)).conference).toBeNull();
  });

  test("CF2 connecting Zoom: only the owner who started it, once, in time; tokens stay in; disconnect revokes", async () => {
    const w = await world();
    const f = fake();
    process.env.ZOOM_CLIENT_ID = "zid"; process.env.ZOOM_CLIENT_SECRET = "zsecret";
    // Clients, guests and strangers can't start it.
    await expect(w.maya.action(api.zoom.authUrl, {})).rejects.toThrow();
    // Someone else can't finish a sign-in the owner started (the code in their hands connects nothing).
    const url = new URL(await w.heston.action(api.zoom.authUrl, {}));
    const state = url.searchParams.get("state")!;
    await expect(w.boss.action(api.zoom.finish, { code: "zc1", state })).rejects.toThrow(/expired or was started by someone else/);
    // ...and a used state doesn't work twice.
    await expect(w.heston.action(api.zoom.finish, { code: "zc1", state })).rejects.toThrow(/expired or was started by someone else/);
    // A Google state is no Zoom state.
    process.env.GOOGLE_CLIENT_ID = "gid"; process.env.GOOGLE_CLIENT_SECRET = "gsecret";
    const gstate = new URL(await w.heston.action(api.calendar.authUrl, {})).searchParams.get("state")!;
    await expect(w.heston.action(api.zoom.finish, { code: "zc1", state: gstate })).rejects.toThrow(/expired or was started by someone else/);
    // An old state (over 15 minutes) is refused.
    const old = new URL(await w.heston.action(api.zoom.authUrl, {})).searchParams.get("state")!;
    await w.t.run(async (ctx) => { const s = await ctx.db.query("oauthStates").withIndex("by_state", (q) => q.eq("state", old)).unique(); await ctx.db.patch(s!._id, { createdAt: Date.now() - 16 * 60_000 }); });
    await expect(w.heston.action(api.zoom.finish, { code: "zc1", state: old })).rejects.toThrow(/expired/);
    // Zoom saying no comes back to Settings as an error, and nothing is saved.
    const no = await w.t.fetch(`/zoom/callback?error=access_denied`, { method: "GET" });
    expect(new URL(no.headers.get("location")!).searchParams.get("zoom")).toBe("error");
    expect(await connectZoom(w)).toEqual({ email: "heston@wranglerproductions.com" });
    const s = await w.heston.query(api.zoom.settings, {});
    expect(s.connection).toMatchObject({ email: "heston@wranglerproductions.com", disconnected: false });
    expect(JSON.stringify(s)).not.toMatch(/zrt-|zat-|zsecret/);
    // Another business sees none of it.
    expect((await w.boss.query(api.zoom.settings, {})).connection).toBeNull();
    await w.heston.action(api.zoom.disconnect, {});
    expect(f.zoomRevoked).toEqual([f.zoomRefresh]);
    expect((await w.heston.query(api.zoom.settings, {})).connection).toBeNull();
    await w.t.run(async (ctx) => { expect(await ctx.db.query("zoomConnections").collect()).toEqual([]); });
  });

  test("CF3 a Zoom meeting: made on the business's account, linked in the invite, moved and deleted with the event", async () => {
    const w = await world();
    const f = fake();
    await google(w);
    await expect(w.heston.mutation(api.calendarSync.create, ev({ conference: "zoom" }))).rejects.toThrow(/Connect Zoom first/);
    await connectZoom(w);
    const id = await w.heston.mutation(api.calendarSync.create, ev({ conference: "zoom", description: "Agenda: the cut." }));
    await settle(w);
    const r = await row(w, id);
    expect(r.zoom.url).toMatch(/^https:\/\/us06web\.zoom\.us\/j\/\d+/);
    const meeting = f.meetings.get(r.zoom.id);
    expect(meeting).toMatchObject({ topic: "Client call", type: 2, start_time: `${day(3)}T10:00:00`, timezone: "America/Chicago", duration: 30 });
    const post = f.writes().find((c) => c.method === "POST")!;
    expect(post.body.description).toBe(`Agenda: the cut.\n\nJoin Zoom meeting: ${r.zoom.url}`);
    expect(post.body.conferenceData).toBeUndefined();
    expect((await inRange(w, id)).conference).toEqual({ kind: "zoom", url: r.zoom.url });
    // Moved: the meeting moves too; one meeting only.
    await w.heston.mutation(api.calendarSync.update, { eventId: id, ...ev({ start: "14:00", end: "15:00" }), notify: false });
    await settle(w);
    expect(f.meetings.get(r.zoom.id)).toMatchObject({ start_time: `${day(3)}T14:00:00`, duration: 60 });
    expect(f.meetings.size).toBe(1);
    // Taken off: the meeting is deleted and the link leaves the description.
    await w.heston.mutation(api.calendarSync.update, { eventId: id, ...ev({ conference: "none" }), notify: false });
    await settle(w);
    expect(f.meetings.size).toBe(0);
    expect(f.writes().filter((c) => c.method === "PATCH").at(-1)!.body.description).toBe("Agenda: the cut.");
    // Back on, then the event deleted: its meeting goes too.
    await w.heston.mutation(api.calendarSync.update, { eventId: id, ...ev({ conference: "zoom" }), notify: false });
    await settle(w);
    expect(f.meetings.size).toBe(1);
    await w.heston.mutation(api.calendarSync.remove, { eventId: id });
    await settle(w);
    expect(f.meetings.size).toBe(0);
    // Another business's owner can't put a Zoom meeting on an event with this business's Zoom (they have none).
    await expect(w.boss.mutation(api.calendarSync.create, ev({ conference: "zoom" }))).rejects.toThrow();
  });

  test("CF4 one refresh at a time, the new refresh token kept; a refused one disconnects Zoom", async () => {
    const w = await world();
    const f = fake();
    await google(w);
    await connectZoom(w);
    await w.t.run(async (ctx) => { const z = (await ctx.db.query("zoomConnections").first())!; await ctx.db.patch(z._id, { accessExpiresAt: 0 }); });
    // Two events at once: both need a token; only one refresh reaches Zoom.
    const a = await w.heston.mutation(api.calendarSync.create, ev({ conference: "zoom", title: "A" }));
    const b = await w.heston.mutation(api.calendarSync.create, ev({ conference: "zoom", title: "B" }));
    await settle(w);
    const refreshes = f.calls.filter((c) => c.url === "https://zoom.us/oauth/token" && String(c.body).includes("refresh_token"));
    expect(refreshes.length).toBe(1);
    await w.t.run(async (ctx) => { const z = (await ctx.db.query("zoomConnections").first())!; expect(z.refreshToken).toBe(f.zoomRefresh); expect(z.refreshingUntil).toBeUndefined(); });
    expect((await row(w, a)).zoom).toBeTruthy();
    expect((await row(w, b)).zoom).toBeTruthy();
    // Zoom stops letting the portal in.
    f.zoomRefreshFails = true;
    await w.t.run(async (ctx) => { const z = (await ctx.db.query("zoomConnections").first())!; await ctx.db.patch(z._id, { accessExpiresAt: 0 }); });
    const c = await w.heston.mutation(api.calendarSync.create, ev({ conference: "zoom", title: "C" }));
    await settle(w);
    expect((await row(w, c)).pushError).toMatch(/Zoom is disconnected/);
    expect((await w.heston.query(api.zoom.settings, {})).connection.disconnected).toBe(true);
    await expect(w.heston.mutation(api.calendarSync.create, ev({ conference: "zoom" }))).rejects.toThrow(/Zoom is disconnected/);
  });

  test("CF5 description, reminders, busy/free, visibility and repeat reach Google, and come back from it", async () => {
    const w = await world();
    const f = fake();
    await google(w);
    expect(ruleOf("Every weekday")).toBe("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR");
    expect(ruleOf("Does not repeat")).toBe("");
    expect(ruleOf("RRULE:FREQ=MONTHLY;INTERVAL=2;COUNT=6")).toBe("FREQ=MONTHLY;INTERVAL=2;COUNT=6");
    for (const bad of ["FREQ=SECONDLY", "FREQ=DAILY;X-EVIL=1", "Every fortnight", "FREQ=DAILY\nBEGIN:VEVENT"]) expect(() => ruleOf(bad), bad).toThrow();
    expect(withZoom("Notes\n\nJoin Zoom meeting: https://zoom.us/j/1", "https://zoom.us/j/2")).toBe("Notes\n\nJoin Zoom meeting: https://zoom.us/j/2");
    expect(zoomIn("Notes\n\nJoin Zoom meeting: https://us06web.zoom.us/j/9?pwd=x")).toBe("https://us06web.zoom.us/j/9?pwd=x");
    expect(zoomIn("Join Zoom meeting: https://evil.example/zoom.us/j/1")).toBeUndefined();
    const id = await w.heston.mutation(api.calendarSync.create, ev({ description: "Bring the drives.", reminders: [10, 1440], busy: false, visibility: "private" }));
    await settle(w);
    const post = f.writes().find((c) => c.method === "POST")!;
    expect(post.body).toMatchObject({ description: "Bring the drives.", reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 10 }, { method: "popup", minutes: 1440 }] }, transparency: "transparent", visibility: "private" });
    expect(post.body.recurrence).toBeUndefined();
    const shown = await inRange(w, id);
    expect(shown).toMatchObject({ description: "Bring the drives.", reminders: [10, 1440], busy: false, visibility: "private" });
    for (const bad of [{ reminders: [1, 2, 3, 4, 5, 6] }, { reminders: [-5] }, { reminders: [99999] }, { description: "x".repeat(8001) }, { repeat: "FREQ=HOURLY" }]) await expect(w.heston.mutation(api.calendarSync.create, ev(bad)), JSON.stringify(bad).slice(0, 40)).rejects.toThrow();
    // A repeating event: Google gets the rule; the series row makes way for its occurrences.
    const rep = await w.heston.mutation(api.calendarSync.create, ev({ title: "Standup", repeat: "Every weekday" }));
    await settle(w);
    const p2 = f.writes().filter((c) => c.method === "POST").at(-1)!;
    expect(p2.body.recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"]);
    expect(await row(w, rep)).toBeNull();
    // Made in Google: its description, Meet link, free time and reminders come in.
    f.events.set("gmade1", { id: "gmade1", status: "confirmed", summary: "Their call", start: { dateTime: `${day(2)}T09:00:00-06:00` }, end: { dateTime: `${day(2)}T09:30:00-06:00` }, updated: new Date(Date.now() + 120_000).toISOString(), description: "From Google", hangoutLink: "https://meet.google.com/xyz-abcd-efg", transparency: "transparent", reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 30 }] } });
    await w.heston.action(api.calendarSync.syncNow, {});
    await settle(w);
    const theirs = ((await w.heston.query(api.calendarSync.range, { from: day(-1), to: day(10) })).events as any[]).find((e) => e.title === "Their call");
    expect(theirs).toMatchObject({ description: "From Google", busy: false, reminders: [30], conference: { kind: "meet", url: "https://meet.google.com/xyz-abcd-efg" } });
  });

  test("CF6 prefs \"calendar\" is checked; the event calls are in the app contract", async () => {
    const good = { open: "last", weekStart: 1, weekNumbers: true, h24: false, duration: 30, speedy: true, zones: ["America/New_York", "Europe/London"], declined: false, calendar: CAL };
    expect(calendarPrefsOk(good)).toBe(true);
    expect(calendarPrefsOk({ open: "week" })).toBe(true);
    for (const bad of [null, [], "x", { theme: "dark" }, { open: "<b>" }, { weekStart: 3 }, { h24: "yes" }, { duration: 2 }, { duration: 30.5 }, { zones: ["Mars/Olympus Mons"] }, { zones: ["UTC", "UTC", "UTC", "UTC"] }, { calendar: "<script>" }])
      expect(calendarPrefsOk(bad), JSON.stringify(bad)).toBe(false);
    const w = await world();
    await w.heston.mutation(api.prefs.set, { key: "calendar", value: good });
    expect((await w.heston.query(api.prefs.mine, {})).calendar).toEqual(good);
    await expect(w.heston.mutation(api.prefs.set, { key: "calendar", value: { theme: "dark" } })).rejects.toThrow(/can't be saved/);
    await expect(w.maya.mutation(api.prefs.set, { key: "calendar", value: good })).rejects.toThrow();
    const src = readFileSync("tests/appContract.test.ts", "utf8");
    for (const fn of ["calendarSync:create", "calendarSync:update", "calendarSync:remove", "prefs:set"]) expect(src).toContain(`"${fn}"`);
  });

  test("CF7 the security review's points", async () => {
    const w = await world();
    const f = fake();
    await google(w);
    await connectZoom(w);
    const zrow = () => w.t.run(async (ctx) => (await ctx.db.query("zoomConnections").first())!) as Promise<any>;
    // M1: a job holding an old lease (another job refreshed meanwhile) can't save, and a refused old token isn't "gone".
    const z0 = await zrow();
    await w.t.run(async (ctx) => { await ctx.db.patch(z0._id, { accessExpiresAt: 0 }); });
    const asBiz = (fn: any, args: any) => w.t.mutation(fn, { ...args, asBusiness: w.A } as never);
    const c1 = await asBiz(anyApi.zoom.claimRefresh, {}) as any;
    expect(c1.lease).toBeTruthy();
    expect(await asBiz(anyApi.zoom.claimRefresh, {})).toEqual({ wait: true });
    await w.t.run(async (ctx) => { await ctx.db.patch(z0._id, { refreshToken: "zrt-newer", refreshLease: "someone-else" }); });
    expect(await asBiz(anyApi.zoom.saveTokens, { rowId: c1.rowId, lease: c1.lease, refreshToken: "zrt-old", accessToken: "zat-x", accessExpiresAt: 1 })).toBe(false);
    await w.t.run(async (ctx) => { await ctx.db.patch(z0._id, { refreshLease: c1.lease }); });
    expect(await asBiz(anyApi.zoom.refreshFailed, { rowId: c1.rowId, lease: c1.lease, used: c1.refreshToken, refused: true, error: "Invalid Token!" })).toBe("retry");
    expect((await zrow()).disconnectedAt).toBeUndefined();
    expect((await zrow()).refreshToken).toBe("zrt-newer");
    await w.t.run(async (ctx) => { await ctx.db.patch(z0._id, { refreshToken: f.zoomRefresh, refreshingUntil: undefined, refreshLease: undefined, accessExpiresAt: 0 }); });
    // L1: the app's keys refused (a wrong secret) leaves the connection as it was.
    process.env.ZOOM_CLIENT_SECRET = "wrong";
    const e1 = await w.heston.mutation(api.calendarSync.create, ev({ conference: "zoom", title: "Keys" }));
    await settle(w);
    expect((await zrow()).disconnectedAt).toBeUndefined();
    expect((await row(w, e1)).pushError).toMatch(/Zoom/);
    process.env.ZOOM_CLIENT_SECRET = "zsecret";
    // M2: only zoom.us itself.
    for (const bad of ["https://login-zoom.us/j/1", "https://evilzoom.us/j/1", "http://zoom.us/j/1", "https://zoom.us.evil.example/j/1"]) expect(zoomIn(`Join Zoom meeting: ${bad}`), bad).toBeUndefined();
    expect(zoomIn("Join Zoom meeting: https://us06web.zoom.us/j/9")).toBe("https://us06web.zoom.us/j/9");
    // M3: no Zoom on a repeating event.
    await expect(w.heston.mutation(api.calendarSync.create, ev({ conference: "zoom", repeat: "Every week" }))).rejects.toThrow(/repeating event can have Google Meet/);
    // L7: two pushes for one new event make one meeting.
    const before = f.meetings.size;
    const id = await w.heston.mutation(api.calendarSync.create, ev({ conference: "zoom", title: "Twice" }));
    await w.t.action(anyApi.calendarSync.push, { eventId: id, asBusiness: w.A } as never);
    await w.t.action(anyApi.calendarSync.push, { eventId: id, asBusiness: w.A } as never);
    await settle(w);
    expect(f.meetings.size).toBe(before + 1);
    const r = await row(w, id);
    const post = f.writes().filter((c) => c.method === "POST").at(-1)!;
    expect(post.body.extendedProperties.private.portalZoom).toBe(r.zoom.id);
    // M3: deleted in Google, its meeting goes too.
    f.events.set(r.googleId, { ...f.events.get(r.googleId), status: "cancelled", updated: new Date(Date.now() + 300_000).toISOString() });
    await w.heston.action(api.calendarSync.syncNow, {});
    await settle(w);
    expect(f.meetings.has(r.zoom.id)).toBe(false);
    // L6: a Zoom line on an event the portal doesn't keep Zoom for is left as it is when edited here.
    f.events.set("gz1", { id: "gz1", status: "confirmed", summary: "Their Zoom", start: { dateTime: `${day(2)}T09:00:00-06:00` }, end: { dateTime: `${day(2)}T09:30:00-06:00` }, updated: new Date(Date.now() + 400_000).toISOString(), description: "Join Zoom meeting: https://zoom.us/j/555" });
    await w.heston.action(api.calendarSync.syncNow, {});
    await settle(w);
    const theirs = ((await w.heston.query(api.calendarSync.range, { from: day(-1), to: day(10) })).events as any[]).find((e) => e.title === "Their Zoom");
    expect(theirs.conference).toEqual({ kind: "zoom", url: "https://zoom.us/j/555" });
    await w.heston.mutation(api.calendarSync.update, { eventId: theirs._id, ...ev({ title: "Their Zoom", date: day(2), endDate: day(2), start: "09:00", end: "09:30", reminders: [5] }), notify: false });
    await settle(w);
    expect(f.writes().filter((c) => c.method === "PATCH").at(-1)!.body.description).toBe("Join Zoom meeting: https://zoom.us/j/555");
    // L5: Zoom gone, a Zoom event still moves in Google, with the Zoom problem shown on it.
    const moving = await w.heston.mutation(api.calendarSync.create, ev({ conference: "zoom", title: "Mover" }));
    await settle(w);
    f.zoomRefreshFails = true;
    await w.t.run(async (ctx) => { await ctx.db.patch(z0._id, { accessExpiresAt: 0 }); });
    await w.heston.mutation(api.calendarSync.update, { eventId: moving, ...ev({ title: "Mover", start: "16:00", end: "16:30" }), notify: false });
    await settle(w);
    const mv = await row(w, moving);
    expect(f.events.get(mv.googleId).start.dateTime).toContain("T16:00");
    expect(mv.pushError).toMatch(/Zoom is disconnected/);
    expect(mv.pending).toBeUndefined();
  });
  test("CF8 (L11) Zoom's inside calls refuse to run without saying whose business", async () => {
    const w = await world();
    fake();
    await google(w);
    await connectZoom(w);
    const ev = await w.t.run(async (ctx) => (await ctx.db.query("calendarEvents").first())?._id ?? null);
    for (const [fn, args] of [
      [anyApi.zoom.getConnection, {}],
    ] as const) await expect(w.t.query(fn as any, args)).rejects.toThrow(/without a business|one business at a time/);
    for (const [fn, args] of [
      [anyApi.zoom.claimRefresh, {}],
      [anyApi.zoom.removeConnection, {}],
      [anyApi.zoom.markGone, { error: "x" }],
    ] as const) await expect(w.t.mutation(fn as any, args)).rejects.toThrow(/without a business|one business at a time/);
    if (ev) await expect(w.t.mutation(anyApi.calendarSync.setZoom as any, { id: ev })).rejects.toThrow(/without a business|one business at a time/);
    // The connection is still there and untouched.
    const z = await w.t.run(async (ctx) => (await ctx.db.query("zoomConnections").first())!) as any;
    expect(z.disconnectedAt).toBeUndefined();
  });
});
