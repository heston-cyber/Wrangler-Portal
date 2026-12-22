// Screenshot harness only: Marketing › Planner with made-up posts, moved along by the same rules as the server.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { addDays, local } from "../convex/lib/gcal";
import { checklistOf, momentFor, problemsOf, whyNot } from "../convex/lib/posts";

const flag = (k: string) => new URLSearchParams(location.search).get(k);
const pic = (a: string, b: string, w = 540, h = 960) => "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#g)"/><circle cx="${w * 0.7}" cy="${h * 0.3}" r="${w * 0.16}" fill="#fff" opacity=".35"/><path d="M0 ${h} L${w * 0.35} ${h * 0.55} L${w * 0.75} ${h} Z" fill="#000" opacity=".25"/></svg>`);
const P1 = pic("#7a8f86", "#2f3b38"), P2 = pic("#c9a27a", "#5a3d2b"), P3 = pic("#8aa3c1", "#26364d", 1280, 720), P4 = pic("#d9c7a3", "#7c6a4a"), P5 = pic("#a86f6f", "#3b2226", 1280, 720);
const day = (n: number) => addDays(local(Date.now()).date, n), H = 3600e3;
const clients = [{ _id: "c1", name: "Harbor Coffee" }, { _id: "c2", name: "Grace Church" }];
let n = 0;
const vid = (name: string, thumb: string, seconds: number, more: any = {}) => ({ id: `m${++n}`, source: "review", kind: "video", name, version: 3, seconds, size: 8e7, gone: false, newer: null, thumb, hasThumb: true, url: "/mock/video.mp4", ...more });
const photo = (name: string, thumb: string) => ({ ...vid(name, thumb, 0), source: "upload", kind: "photo", seconds: null, version: null, url: thumb });
const caption = "Every cup starts before the sun does. ☀️\n\nWe spent a morning with the crew at Harbor Coffee to see how the first pour of the day comes together.\n\nFull film on our site. #harborcoffee #behindthescenes #coffee";
const ig = (format: string) => ({ platform: "instagram", format }), tt = { platform: "tiktok", format: "video" }, yt = (format: string) => ({ platform: "youtube", format });
const post = (id: string, title: string, status: string, ago: number, more: any = {}) => ({ _id: id, title, status, places: [], day: null, time: null, by: "Heston Hill", updatedAt: Date.now() - ago, createdAt: Date.now() - ago - 40 * H, postedAt: null, mediaList: [], cover: null, words: { caption: "" }, rev: 1, client: null, approvedBy: null, approvedAt: null, results: [], sends: [], stamp: 1, changed: false, log: [{ at: Date.now() - ago - 40 * H, by: "Heston Hill", text: "made this post" }], ...more });
const ok = { approvedBy: "Heston Hill", approvedAt: Date.now() - 20 * H };
let posts: any[] = [
  post("po1", "Gear tour: what's in the van", "idea", 30 * H, { words: { caption: "", notes: "Quick cuts. Start with the lens case." } }),
  post("po2", "Client story: Grace Church", "idea", 50 * H, { client: clients[1], places: [ig("reel")] }),
  post("po3", "Three lights, one room", "drafting", 5 * H, { mediaList: [vid("Lighting demo", P3, 42)], places: [yt("video")], day: day(5), words: { caption: "Three lights, one room.", youtube: { kids: false } } }),
  post("po4", "Holiday hours", "drafting", 9 * H, { mediaList: [photo("hours-1.jpg", P4), photo("hours-2.jpg", P2), photo("hours-3.jpg", P1)], places: [ig("carousel")], day: day(2), words: { caption: "We're closed the 24th to the 26th." } }),
  post("po5", "Harbor Coffee teaser", "review", 2 * H, { client: clients[0], mediaList: [vid("Harbor Coffee teaser", P1, 24, { newer: 4 })], cover: { mediaId: "m5", at: 4, url: P1 }, places: [ig("reel"), tt, yt("short")], day: day(1), time: "10:00", words: { caption, notes: "Tag the roaster. Maya wants to see it first.", youtube: { kids: false } } }),
  post("po6", "Founders Story: part one", "approved", 12 * H, { mediaList: [vid("Founders Story p1", P2, 58)], places: [ig("reel"), yt("short")], words: { caption: "It started in a garage.", youtube: { kids: false } }, ...ok }),
  post("po7", "Morning pour, up close", "scheduled", 22 * H, { client: clients[0], mediaList: [vid("Morning pour", P4, 15)], places: [ig("reel"), tt], day: day(3), time: "09:00", words: { caption: "Slow it down." }, ...ok }),
  post("po8", "Year in review", "scheduled", 26 * H, { mediaList: [vid("Year in review", P5, 90)], places: [yt("video")], day: day(0), time: "00:05", words: { caption: "What a year.", youtube: { kids: false } }, ...ok }),
  post("po10", "Behind the lens, day two", "scheduled", 3 * H, { mediaList: [vid("Behind the lens", P2, 34)], places: [ig("reel"), yt("short")], day: day(0), time: "09:00", words: { caption: "Day two.", youtube: { title: "Behind the lens, day two", kids: false } }, sends: [{ platform: "instagram", state: "failed", text: "Instagram takes reels up to 1920 pixels wide. This one is 3840.", at: Date.now() - 2 * H }], results: [{ platform: "youtube", at: Date.now() - 2 * H, by: null, auto: true, url: "https://www.youtube.com/watch?v=abcdefghijk" }], ...ok }), // MK4
  post("po11", "Harbor Coffee, 15 seconds", "scheduled", 4 * H, { client: clients[0], mediaList: [vid("Harbor Coffee 15s", P1, 15)], places: [ig("reel"), tt], day: day(0), time: "10:00", words: { caption, youtube: {} }, sends: [{ platform: "tiktok", state: "reminder", text: "", at: Date.now() - H }], results: [{ platform: "instagram", at: Date.now() - H, by: null, auto: true, url: "https://www.instagram.com/reel/xyz/" }], ...ok }),
  post("po12", "Studio tour", "scheduled", 6 * H, { mediaList: [vid("Studio tour", P5, 61)], places: [yt("video")], day: day(0), time: "11:00", words: { caption: "Come on in.", youtube: { kids: false } }, sends: [{ platform: "youtube", state: "sending", at: Date.now() - 60e3 }], ...ok }),
  post("po9", "Drone over the lake", "posted", 70 * H, { mediaList: [vid("Lake drone", P3, 31)], places: [ig("reel"), tt], day: day(-3), time: "11:00", postedAt: Date.now() - 70 * H, words: { caption: "Golden hour from 200 feet." }, results: [{ platform: "instagram", at: Date.now() - 70 * H, by: "Heston Hill", url: "https://www.instagram.com/reel/abc/" }, { platform: "tiktok", at: Date.now() - 70 * H, by: "Heston Hill" }], ...ok }),
];
let approvalOff = false;
// ?social=none | trouble: nothing connected yet, or Instagram's sign-in ended
const acct = (platform: string, more: any) => ({ platform, appId: null, hasSecret: false, redirect: `https://app.wranglerportal.com/connect/${platform}`, connected: false, name: null, kind: null, connectedAt: null, connectedBy: null, trouble: null, scheduled: 0, ...more });
const hooks = { deauthorize: "https://sample.convex.site/social/instagram/deauthorize?k=sample", deletion: "https://sample.convex.site/social/instagram/delete?k=sample" };
let accounts: any[] = flag("social") === "none" ? [acct("instagram", {}), acct("youtube", {})] : [
  acct("instagram", { appId: "1234567890", hasSecret: true, connected: true, name: "@wranglerproductions", kind: "business account", connectedAt: Date.now() - 480 * H, connectedBy: "Heston Hill", scheduled: 1, ...hooks, ...(flag("social") === "trouble" ? { trouble: { text: "Instagram ended the sign-in.", at: Date.now() - 3 * H } } : {}) }),
  acct("youtube", { appId: "0000-sample.apps.googleusercontent.com", hasSecret: true, connected: true, name: "Wrangler Productions", kind: "channel", connectedAt: Date.now() - 480 * H, connectedBy: "Heston Hill", scheduled: 2 }),
];
const on = (platform: string) => accounts.some((a) => a.platform === platform && a.connected && !a.trouble);
export const socialQuery = (name: string) => (name === "social:accounts" ? accounts : null);
export async function socialAction(name: string, a: any): Promise<any> {
  await new Promise((r) => setTimeout(r, 400));
  const put = (x: any) => { accounts = accounts.map((y) => (y.platform === a.platform ? { ...y, ...x } : y)); };
  switch (name) {
    case "social:saveKeys": if (a.secret === "wrong") return { ok: false, field: "secret", text: "That isn't an app secret. It's 32 letters and numbers." }; put({ appId: a.appId, hasSecret: true, ...(a.platform === "instagram" ? hooks : {}) }); return { ok: true };
    case "social:authUrl": put({ connected: true, trouble: null, name: a.platform === "instagram" ? "@wranglerproductions" : "Wrangler Productions", kind: a.platform === "instagram" ? "business account" : "channel", connectedAt: Date.now() }); return `/settings/social?connected=${a.platform}`;
    case "social:finish": throw new Error("That sign-in link is too old. Press Sign in again.");
    case "social:disconnect": put({ connected: false, trouble: null, name: null, kind: null, connectedAt: null, ...(a.keys ? { appId: null, hasSecret: false } : {}) }); return null;
    case "publish:saveLink": return { url: "/mock/video.mp4", name: "sample.mp4", attachment: true };
  }
  return null;
}
const owner = () => flag("asteam") === null;
const shape = (p: any) => ({ ...p, media: p.mediaList });
const full = (p: any) => { const c = checklistOf(shape(p), p.words, approvalOff); return { ...p, at: momentFor(p.day, p.time), media: p.mediaList.length, notes: !!p.words.notes, kind: p.mediaList[0]?.kind ?? null, seconds: p.mediaList.length === 1 ? p.mediaList[0].seconds : null, thumb: p.cover?.url ?? p.mediaList[0]?.thumb ?? null, checks: { done: c.filter((x) => x.done).length, of: c.length }, changed: flag("changed") !== null && p.status === "review", problem: null, posted: p.results.map((r: any) => r.platform), how: p.places.map((x: any) => ({ platform: x.platform, why: x.platform === "tiktok" ? "TikTok doesn't let apps post for you." : on(x.platform) ? null : `${x.platform === "youtube" ? "YouTube" : "Instagram"} isn't connected.` })), owner: owner(), approvalOff, canClient: true, canReview: true, canDropbox: true }; };
const videos = [["Harbor Coffee teaser", P1, 24, 1080, 1920], ["Harbor Coffee film", P3, 132, 1920, 1080], ["Morning pour", P4, 15, 1080, 1920], ["Founders Story p1", P2, 58, 1080, 1920], ["Year in review", P5, 90, 1920, 1080], ["Lake drone", P3, 31, 1920, 1080]].map(([title, thumb, seconds, width, height], i) => ({ versionId: `ver${i}`, title, number: (i % 3) + 1, project: "26201 Harbor Coffee Launch", width, height, seconds, thumb }));

export function postsQuery(name: string, a: any): any {
  switch (name) {
    case "posts:list": return { posts: flag("noposts") !== null ? [] : posts.filter((p) => !a.month || p.status !== "posted" || local(p.postedAt).date.startsWith(a.month)).map(full), more: false, owner: owner(), approvalOff };
    case "posts:range": { const on = (p: any) => (p.status === "posted" ? local(p.postedAt).date : p.day), rows = flag("noposts") !== null ? [] : posts.map(full); // Marketing › Calendar (MK3)
      return { posts: rows.filter((p) => on(p) && on(p) >= a.from && on(p) <= a.to), waiting: rows.filter((p) => p.status === "approved" && !p.day), more: false, moreWaiting: false, owner: owner(), approvalOff }; }
    case "posts:get": { const p = posts.find((x) => x._id === a.postId); return p ? full(p) : null; }
    case "posts:sources": return { review: true, dropbox: true, projects: [{ _id: "p1", name: "26201 Harbor Coffee Launch", clientId: "c1", dropbox: true }, { _id: "p2", name: "26118 Founders Story", clientId: null, dropbox: false }] };
    case "posts:reviewVideos": return videos.filter((v) => String(v.title).toLowerCase().includes(String(a.text ?? "").toLowerCase()));
  }
  return undefined;
}
export function postsMutation(name: string, a: any): any {
  const p = posts.find((x) => x._id === a.postId);
  const put = (f: any, log?: string) => { posts = posts.map((x) => (x._id === a.postId ? { ...x, ...f, updatedAt: Date.now(), log: log ? [...x.log, { at: Date.now(), by: "Heston Hill", text: log }] : x.log } : x)); };
  switch (name) {
    case "publish:tryAgain": put({ sends: p.sends.map((s: any) => (s.platform === a.platform ? { platform: a.platform, state: "sending", at: Date.now() } : s)) }, "tried again"); return { sending: true, why: null };
    case "publish:remindLater": put({ sends: p.sends.filter((s: any) => s.state !== "reminder"), }, "asked to be reminded in an hour"); return { at: Date.now() + H };
    case "posts:create": { const id = `po${Date.now()}`; posts = [...posts, post(id, a.title ?? "", a.status ?? "idea", 0, { day: a.day ?? null, time: a.time ?? null, words: { caption: "", notes: a.notes } })]; return id; }
    case "posts:saveWords": { if (p.rev !== a.rev) return { rev: p.rev, stamp: p.stamp, conflict: true, back: null }; const { postId: _p, rev: _r, ...words } = a; put({ words, rev: p.rev + 1, stamp: p.stamp + 1 }, "edited the words"); return { rev: p.rev + 1, stamp: p.stamp + 1, conflict: false, back: null }; }
    case "posts:teammate": put({ words: { ...p.words, caption: "Dana's caption." }, rev: p.rev + 1 }); return null;
    case "posts:update": put({ ...(a.title === undefined ? {} : { title: a.title }), ...(a.where ? { stamp: p.stamp + 1, places: a.where.format === null ? p.places.filter((x: any) => x.platform !== a.where.platform) : [...p.places.filter((x: any) => x.platform !== a.where.platform), a.where] } : {}), ...(a.day === undefined ? {} : { day: a.day }), ...(a.time === undefined ? {} : { time: a.time }), ...(a.clientId === undefined ? {} : { client: clients.find((c) => c._id === a.clientId) ?? null }) }); if (p.status === "scheduled" && (a.day === null || a.time === null)) put({ status: "approved" }); return { status: p.status, back: null };
    case "posts:schedule": { const no = whyNot({ status: p.status, at: momentFor(a.day, a.time) }, "scheduled", problemsOf(shape(p), p.words), { owner: owner(), approvalOff, now: Date.now() }); if (no) throw new Error(no); put({ day: a.day, time: a.time, status: "scheduled" }, "scheduled it"); return { status: "scheduled" }; }
    case "posts:setStatus": { const no = whyNot({ status: p.status, at: momentFor(p.day, p.time) }, a.status, problemsOf(shape(p), p.words), { owner: owner(), approvalOff, now: Date.now() }); if (no) throw new Error(no); if (a.status === "approved" && a.seen !== p.stamp) throw new Error("It changed since you opened it. Look at it again, then approve it."); put({ status: a.status, ...(a.status === "approved" || a.status === "scheduled" ? ok : { approvedAt: null, approvedBy: null }) }, `moved it to ${a.status}`); return { status: a.status }; }
    case "posts:markPosted": { const results = [...p.results, ...a.places.map((x: any) => ({ platform: x.platform, at: Date.now(), by: "Heston Hill", url: x.url }))], all = p.places.every((x: any) => results.some((r) => r.platform === x.platform)); put({ results, sends: p.sends.filter((s: any) => !results.some((r) => r.platform === s.platform)), ...(all ? { status: "posted", postedAt: Date.now() } : {}) }); return { status: all ? "posted" : p.status }; }
    case "posts:unmarkPosted": put({ results: [], status: "approved", postedAt: null }); return null;
    case "posts:duplicate": { const id = `po${Date.now()}`; posts = [...posts, { ...p, _id: id, title: `${p.title} (copy)`, status: "drafting", day: null, time: null, results: [], approvedAt: null, approvedBy: null, postedAt: null }]; return id; }
    case "posts:remove": posts = posts.filter((x) => x._id !== a.postId); return null;
    case "posts:setApproval": approvalOff = a.skip; return { waiting: 0 };
    case "posts:addMedia": { const add = a.items.map((x: any) => { const v = videos.find((y) => y.versionId === x.versionId); return v ? vid(String(v.title), String(v.thumb), Number(v.seconds)) : photo(String(x.path).split("/").pop()!, P4); }); put({ mediaList: [...p.mediaList, ...add] }, `added ${add.length} files`); return { added: add.map((m: any) => m.id), back: null }; }
    case "posts:arrangeMedia": { const left = p.mediaList.filter((m: any) => !a.remove?.includes(m.id)), first = (a.ids ?? []).map((id: string) => left.find((m: any) => m.id === id)); put({ stamp: p.stamp + 1, mediaList: [...first, ...left.filter((m: any) => !first.includes(m))], ...(p.cover && a.remove?.includes(p.cover.mediaId) ? { cover: null } : {}) }); } return { back: null };
    case "posts:setCover": put({ cover: a.cover && { ...a.cover, url: p.mediaList.find((m: any) => m.id === a.cover.mediaId)?.thumb } }); return { back: null };
    case "posts:useNewest": put({ mediaList: p.mediaList.map((m: any) => (m.id === a.mediaId ? { ...m, version: m.newer, newer: null } : m)) }); return { back: null };
    case "posts:attachUrl": return "/mock/upload";
  }
  return null;
}
export function postsAction(name: string): any {
  if (name === "projects:dropboxFiles") return ["patio.jpg", "Harbor teaser 9x16.mp4", "team.png", "notes.pdf"].map((f, i) => ({ path: `/apps/wrangler review/harbor/${f.toLowerCase()}`, name: f, size: 3e6 * (i + 1) * 9 }));
  if (name === "posts:dropboxThumbs") return [{ path: "/apps/wrangler review/harbor/patio.jpg", image: P4 }, { path: "/apps/wrangler review/harbor/team.png", image: P2 }];
  if (name === "posts:fileUrl") return "/mock/video.mp4";
  return undefined;
}
