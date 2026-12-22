// @vitest-environment jsdom
// Channels, phase 2 (Dec 22): the Messages page. What each side is shown is decided by the server (channels.test.ts);
// this is what the page does with it.
//   CP1  names and mentions: who "@…" means, a name two people share, an email address, the longest name
//   CP2  a shared cut or delivery opens where the person looking can see it
//   CP3  times count calendar days; files over the limits are refused
//   CP4  the list: its sections and what each side can start; earlier conversations only for whoever sees clients
//   CP5  opening a channel reads it, only while the tab is in front and on its newest messages
//   CP6  writing: Enter sends once with its mentions, Shift+Enter doesn't, a refusal keeps the words, a draft stays
//   CP10 sending with files: what's added meanwhile stays, another channel in between neither loses nor repeats it, and a
//        reply from an older page goes to the newest
//   CP7  an archived channel, one they can't open, and an earlier conversation's old link
//   CP8  info: only who was added can be taken out, after asking
//   CP9  everyone on the team opens Messages; crew's calls name the business
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
type Answer = unknown | ((args: Record<string, unknown>) => unknown);
const S = vi.hoisted(() => ({ answers: {} as Record<string, unknown>, asked: [] as [string, unknown][], calls: [] as [string, Record<string, unknown>][], saves: {} as Record<string, unknown> }));
vi.mock("convex/react", () => ({
  useQuery: (f: never, args: Record<string, unknown> | "skip") => {
    if (args === "skip") return undefined;
    const n = getFunctionName(f).replace(":", "."), a = S.answers[n] as Answer;
    S.asked.push([n, args]);
    return typeof a === "function" ? a(args) : a;
  },
  useMutation: (f: never) => async (args: Record<string, unknown>) => { const n = getFunctionName(f).replace(":", "."); S.calls.push([n, args]); const r = S.saves[n]; if (r instanceof Error) throw r; return r ?? null; },
}));

import { ChannelsPage } from "../src/modules/messages/Channels";
import { ClientMessages, OwnerMessages } from "../src/modules/messages/Messages";
import { addFiles, listTime, mentionDone, mentionPieces, mentionTyped, mentionedIn, mentionName, nameList, openPath, type Person } from "../src/modules/messages/lib";
import { canOpen } from "../src/lib/teamAccess";
import { PERMS, SUGGESTED, type Perms } from "../convex/lib/perms";

const P = (id: string, name: string, role: string): Person => ({ id, name, role });
const maya = P("m", "Maya Brooks", "Client"), alex = P("a", "Alex Moreno", "Editor"), boss = P("h", "Heston Hill", "Owner"), sam = P("s", "Sam Ortiz", "Crew");
const row = (o: object) => ({ _id: "c1", kind: "project", title: "Spring spot", sub: "Harbor Coffee", projectId: "p1", archived: false, lastAt: Date.now(), lastText: "Got them", lastName: "Maya Brooks", lastMine: false, unread: 0, mention: false, alerts: "mentions", ...o });
const msg = (seq: number, by: Person, text: string, o: object = {}) => ({ _id: `m${seq}`, seq, mine: by.id === "h", by, text, at: Date.now() - 1000, files: [], link: null, mentions: [], mentionsMe: false, ...o });
const channel = (o: object = {}) => ({ _id: "c1", kind: "project", title: "Spring spot", sub: "Harbor Coffee", projectId: "p1", me: "h", canWrite: true, shut: null, alerts: "mentions", readSeq: 0, seq: 2, messages: [msg(1, maya, "Hello"), msg(2, alex, "@Heston it's up", { mentions: ["h"], mentionsMe: true })], more: false, newer: false, seenBy: [], seenAt: null, ...o });
const info = (o: object = {}) => ({ _id: "c1", kind: "project", title: "Spring spot", sub: "Harbor Coffee", projectId: "p1", archived: false, alerts: "mentions", files: 0, people: [{ ...boss, me: true }, { ...alex, me: false }, { ...maya, me: false }, { ...sam, me: false }], canEdit: false, canAdd: true, canLeave: false, ...o });

let host: HTMLElement, root: Root, seen = "visible", size = { view: 500, all: 500 };
// jsdom lays nothing out: the messages are this tall, in a window this tall (0: hidden).
Object.defineProperty(HTMLElement.prototype, "clientHeight", { get() { return size.view; }, configurable: true });
Object.defineProperty(HTMLElement.prototype, "scrollHeight", { get() { return size.all; }, configurable: true });
Object.defineProperty(document, "visibilityState", { get: () => seen, configurable: true });
beforeEach(() => {
  seen = "visible"; size = { view: 500, all: 500 }; host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  Object.assign(S, { asked: [], calls: [], saves: {}, answers: { "users.me": { role: "owner" }, "channels.list": { me: boss, channels: [row({})], canMake: true }, "channels.get": channel(), "channels.info": info(), "channels.people": { people: [alex, sam], projects: [], business: false }, "messages.threads": [], "messages.mine": { threads: [], projects: [] } } });
  window.history.replaceState(null, "", "/messages"); window.scrollTo = () => {};
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ""; });
const draw = (el: React.ReactNode) => act(async () => { root.render(el); });
const go = (to: string) => act(async () => { window.history.replaceState(null, "", to); window.dispatchEvent(new Event("wr:navigate")); });
const heads = () => [...host.querySelectorAll(".ch-side .ch-label")].map((x) => x.textContent?.trim());
const saves = (n: string) => S.calls.filter(([x]) => x === n).map(([, a]) => a);
const box = () => host.querySelector("textarea")!;
const type = (text: string) => act(async () => { const b = box(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(b, text); b.setSelectionRange(text.length, text.length); b.dispatchEvent(new Event("input", { bubbles: true })); });
const key = (k: string, o: KeyboardEventInit = {}) => act(async () => { box().dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...o })); });
const press = (name: string) => act(async () => { const b = [...document.querySelectorAll<HTMLElement>("button, a")].find((x) => x.getAttribute("aria-label") === name || x.textContent?.trim() === name); expect(b, name).toBeTruthy(); b!.click(); });

describe("names, links, times and files", () => {
  it("CP1 who a mention means", () => {
    const people = [maya, alex, boss, sam, P("m2", "Maya Stone", "Crew")];
    expect(mentionedIn("@Alex and @heston, see alex@x.example", people)).toEqual(["a", "h"]);
    expect(mentionedIn("@Maya ready?", people)).toEqual([]); // two Mayas: neither
    expect(mentionedIn("@Maya Stone ready?", people)).toEqual(["m2"]);
    expect(mentionedIn("@Alexander", people)).toEqual([]);
    expect(mentionedIn("https://www.youtube.com/@heston and tiktok.com/@alex/video/1 and https://x.example/?u=@sam", people)).toEqual([]); // addresses
    expect(mentionDone("alex ", people)).toBe(true); expect(mentionDone("al", people)).toBe(false); expect(mentionDone("maya ", people)).toBe(false);
    expect(mentionName(maya, people)).toBe("Maya Brooks"); expect(mentionName(alex, people)).toBe("Alex");
    expect(mentionPieces("Hi @Alex!", people)).toEqual([{ text: "Hi " }, { text: "@Alex", id: "a" }, { text: "!" }]);
    expect(mentionTyped("Hi @al", 6)).toEqual({ from: 3, typed: "al" }); expect(mentionTyped("me@al", 5)).toBeNull();
    expect(nameList(["Maya Brooks", "Alex Moreno"])).toBe("Maya and Alex"); expect(nameList(["A B", "C D", "E F", "G H"])).toBe("A, C and 2 others");
  });
  it("CP2 where a shared link opens", () => {
    expect(openPath("/v/abc", "owner", "p1")).toBe("/v/abc");
    expect(openPath("/v/abc", "client", "p1")).toBe("/projects/p1?tab=videos"); expect(openPath("/v/abc", "vendor", "p1")).toBe("/vendor/review");
    expect(openPath("/delivery/p1", "client", "p1")).toBe("/delivery"); expect(openPath("/delivery/p1", "vendor", "p1")).toBeNull(); expect(openPath("/finances", "client", "p1")).toBeNull();
  });
  it("CP3 calendar days, and file limits", () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 22, 9, 0));
    try { expect(listTime(new Date(2026, 11, 20, 20, 0).getTime())).toBe("Sun"); expect(listTime(new Date(2026, 11, 21, 23, 59).getTime())).toBe("Yesterday"); } finally { vi.useRealTimers(); }
    const f = (size: number) => ({ name: "a.mov", size } as File);
    expect(addFiles([], [f(26 * 1024 * 1024)])).toMatchObject({ files: [], error: expect.stringContaining("over 25 MB") });
    expect(addFiles(Array.from({ length: 10 }, () => f(1)), [f(1)]).error).toMatch(/Up to 10/);
  });
});

describe("the list", () => {
  const old = [{ _id: "t1", kind: "lead", title: "Tom Silva", sub: "Lead", lastAt: 1, lastText: "Hi", unread: true, picture: null }, { _id: "t2", kind: "project", title: "Old job", sub: "Harbor", lastAt: 1, lastText: "Ok", unread: false, picture: null }];
  it("CP4 the owner: every section, leads and earlier conversations", async () => {
    S.answers["messages.threads"] = old;
    await draw(<OwnerMessages />);
    expect(heads()).toEqual(["Projects", "Team channels", "Direct messages", "Leads", "Earlier conversations"]);
    expect(host.querySelector(".ch-row b")?.textContent).toBe("Harbor Coffee · Spring spot");
    expect(host.querySelector(".ch-row small")?.textContent).toBe("Maya: Got them");
    expect(host.querySelector('a[href="/messages?thread=t1"]')).toBeTruthy();
  });
  it("CP4 a team member without Clients never asks for leads or client conversations, and can't make a channel unless told", async () => {
    S.answers["users.me"] = { role: "team", team: { role: "editor", perms: { ...SUGGESTED.editor, clients: false } } };
    S.answers["channels.list"] = { me: alex, channels: [row({ kind: "team", title: "Editors", sub: "", mention: true, unread: 3, lastMine: true })], canMake: false };
    await draw(<OwnerMessages />);
    expect(heads()).toEqual(["Projects", "Team channels", "Direct messages"]);
    expect(host.querySelector('[aria-label="New channel"]')).toBeNull();
    expect(S.asked.some(([n]) => n === "messages.threads")).toBe(false);
    expect(host.querySelector(".ch-row .wp-badge")?.textContent).toBe("@"); expect(host.querySelector(".ch-row small")?.textContent).toBe("You: Got them");
  });
  it("CP4 a client: no team section, one conversation with the business, projects with no channel yet", async () => {
    S.answers["business.brand"] = [{ name: "North Films" }];
    S.answers["channels.list"] = { me: maya, channels: [], canMake: false };
    S.answers["channels.people"] = { people: [], projects: [{ _id: "p2", name: "Autumn" }], business: true };
    S.saves["channels.openDirect"] = "c9";
    await draw(<ClientMessages />);
    expect(heads()).toEqual(["Projects", "Direct messages"]);
    await press("New message");
    expect(saves("channels.openDirect")).toEqual([{}]); expect(location.search).toBe("?channel=c9");
  });
  it("CP4 search: channels by name, earlier conversations by their messages too", async () => {
    S.answers["channels.list"] = { me: boss, channels: Array.from({ length: 9 }, (_, i) => row({ _id: `c${i}`, title: `Job ${i}` })), canMake: true };
    S.answers["messages.threads"] = (a: { q?: string }) => (a.q ? [old[0]] : old);
    await draw(<OwnerMessages />);
    const find = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(find, "job 4"); find.dispatchEvent(new Event("input", { bubbles: true })); });
    expect([...host.querySelectorAll(".ch-row b")].map((x) => x.textContent)).toEqual(["Harbor Coffee · Job 4", "Tom Silva"]);
  });
  it("CP4 muted: no count, a mark instead", async () => {
    S.answers["channels.list"] = { me: boss, channels: [row({ unread: 5, alerts: "none" })], canMake: true };
    await draw(<OwnerMessages />);
    expect(host.querySelector(".ch-row .wp-badge")).toBeNull(); expect(host.querySelector('.ch-row [aria-label="Muted"]')).toBeTruthy();
  });
});

describe("a conversation", () => {
  it("CP5 reads it when it's looked at", async () => {
    seen = "hidden"; window.history.replaceState(null, "", "/messages?channel=c1");
    await draw(<OwnerMessages />);
    expect(saves("channels.read")).toEqual([]);
    seen = "visible"; await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(saves("channels.read")).toEqual([{ channelId: "c1", seq: 2 }]);
    expect(host.querySelector(".ch-at")?.textContent).toBe("@Heston");
  });
  it("CP5 not while it's scrolled up, nor hidden under the info; then there's a way down", async () => {
    window.history.replaceState(null, "", "/messages?channel=c1"); size = { view: 0, all: 0 };
    await draw(<OwnerMessages />);
    expect(saves("channels.read")).toEqual([]);
    size = { view: 500, all: 2000 };
    const scroll = (to: number) => act(async () => { const b = host.querySelector(".ch-scroll")!; b.scrollTop = to; b.dispatchEvent(new Event("scroll")); });
    await scroll(100); expect(saves("channels.read")).toEqual([]);
    await press("New messages"); expect(saves("channels.read")).toEqual([{ channelId: "c1", seq: 2 }]);
  });
  it("CP5 the info opens at the same place in an older page", async () => {
    window.history.replaceState(null, "", "/messages?channel=c1&at=1&panel=info"); await draw(<OwnerMessages />);
    for (const n of ["Channel info", "Close"]) expect(host.querySelector(`[aria-label="${n}"][href]`)?.getAttribute("href")).toBe("/messages?channel=c1&at=1");
  });
  it("CP5 an older page isn't the newest: nothing is read, and there's a way to the latest", async () => {
    S.answers["channels.get"] = channel({ newer: true, seq: 90 }); window.history.replaceState(null, "", "/messages?channel=c1&at=1");
    await draw(<OwnerMessages />);
    expect(saves("channels.read")).toEqual([]); expect(host.querySelector(".ch-latest")?.getAttribute("href")).toBe("/messages?channel=c1");
  });
  it("CP6 Enter picks a name, then sends once with who it mentions", async () => {
    S.saves["channels.post"] = { error: null, seq: 3 }; window.history.replaceState(null, "", "/messages?channel=c1");
    await draw(<OwnerMessages />);
    await type("Thanks @al"); expect(host.querySelectorAll('[role="option"]')).toHaveLength(1);
    await key("Enter"); expect(box().value).toBe("Thanks @Alex ");
    await type("Thanks @Alex all set"); await key("Enter", { shiftKey: true }); expect(saves("channels.post")).toEqual([]);
    await key("Enter");
    expect(saves("channels.post")).toEqual([{ channelId: "c1", text: "Thanks @Alex all set", mentions: ["a"] }]); expect(box().value).toBe("");
    await key("Enter"); expect(saves("channels.post")).toHaveLength(1); // nothing to send
  });
  it("CP6 a refusal keeps the words, and another channel doesn't lose them or get them", async () => {
    S.answers["channels.get"] = (a: { channelId: string }) => channel({ _id: a.channelId }); S.saves["channels.post"] = { error: "Slow down a little.", seq: null };
    window.history.replaceState(null, "", "/messages?channel=c1"); await draw(<OwnerMessages />);
    await type("Half a thought"); await key("Enter");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Slow down a little."); expect(box().value).toBe("Half a thought");
    await go("/messages?channel=c2"); expect(box().value).toBe("");
    await go("/messages?channel=c1"); expect(box().value).toBe("Half a thought");
    await type("");
  });
  it("CP10 files: what's added while one goes up stays, and coming back shows it's still going", async () => {
    S.answers["channels.get"] = (a: { channelId: string }) => channel({ _id: a.channelId }); S.saves["channels.uploadUrl"] = "https://up.example"; S.saves["channels.post"] = { error: null, seq: 3 };
    let done!: (ok: boolean) => void; const fetched = vi.fn(() => new Promise((r) => { done = (ok) => r({ ok, json: async () => ({ storageId: "f1" }) }); })); vi.stubGlobal("fetch", fetched);
    const file = (name: string) => new File(["x"], name, { type: "image/png" });
    const attach = (f: File) => act(async () => { const i = host.querySelector<HTMLInputElement>('input[type="file"]')!; Object.defineProperty(i, "files", { value: [f], configurable: true }); i.dispatchEvent(new Event("change", { bubbles: true })); });
    const waiting = () => [...host.querySelectorAll(".ch-pending .ch-file")].map((x) => x.textContent?.trim());
    try {
      window.history.replaceState(null, "", "/messages?channel=c1"); await draw(<OwnerMessages />);
      await type("Here is the still"); await attach(file("one.png")); await key("Enter"); await attach(file("two.png")); await type("Here is the still, and");
      await go("/messages?channel=c2"); expect(box().value).toBe(""); await go("/messages?channel=c1");
      await key("Enter"); expect(fetched).toHaveBeenCalledTimes(1); // it's still going up: nothing is sent twice
      await go("/messages?channel=c2"); await act(async () => { done(true); await new Promise((r) => setTimeout(r)); });
      expect(saves("channels.post")).toEqual([{ channelId: "c1", text: "Here is the still", files: [{ storageId: "f1", name: "one.png" }] }]);
      expect(location.search).toBe("?channel=c2"); // finishing doesn't pull them back
      await go("/messages?channel=c1"); expect(waiting()).toEqual(["two.png · 1 KB"]); expect(box().value).toBe(", and");
      await key("Enter"); await go("/messages?channel=c2"); await act(async () => { done(false); await new Promise((r) => setTimeout(r)); });
      await go("/messages?channel=c1"); expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/didn't upload/); expect(waiting()).toEqual(["two.png · 1 KB"]);
      await type(""); await press("Remove two.png");
    } finally { vi.unstubAllGlobals(); }
  });
  it("CP10 a reply from an older page goes to the newest; a mention waits until it's known who is here", async () => {
    S.answers["channels.get"] = channel({ newer: true, seq: 90 }); S.answers["channels.info"] = undefined; S.saves["channels.post"] = { error: null, seq: 91 };
    window.history.replaceState(null, "", "/messages?channel=c1&at=1"); await draw(<OwnerMessages />);
    await type("Yes @Alex "); await key("Enter"); expect(saves("channels.post")).toEqual([]);
    S.answers["channels.info"] = info(); await draw(<OwnerMessages key="again" />);
    await key("Enter"); expect(saves("channels.post")).toEqual([{ channelId: "c1", text: "Yes @Alex ", mentions: ["a"] }]); expect(location.search).toBe("?channel=c1");
  });
  it("CP7 archived: read only; not theirs: says so; an old link still opens", async () => {
    S.answers["channels.get"] = channel({ canWrite: false, shut: "archived" }); window.history.replaceState(null, "", "/messages?channel=c1");
    await draw(<OwnerMessages />);
    expect(host.querySelector("textarea")).toBeNull(); expect(host.textContent).toContain("This project is archived. You can read and download, but not send.");
    S.answers["channels.get"] = null; S.answers["channels.info"] = null; await go("/messages?channel=c2"); expect(host.textContent).toContain("This conversation isn't here.");
    S.answers["messages.thread"] = { _id: "t1", kind: "lead", title: "Tom Silva", sub: "Lead", dealId: "d1", projectId: null, linkOff: false, people: 0, messages: [{ _id: "x", side: "lead", mine: false, name: "Tom", text: "From before", createdAt: 1, files: [], call: null }], more: false, readBy: null };
    HTMLElement.prototype.scrollIntoView ??= () => {};
    await go("/messages?thread=t1"); expect(host.textContent).toContain("From before"); expect(host.querySelector(".ch-old .msg-input")).toBeTruthy();
  });
});

it("CP8 info: a project's team and client can't be taken out, crew can, after asking", async () => {
  window.history.replaceState(null, "", "/messages?channel=c1&panel=info"); await draw(<OwnerMessages />);
  expect([...host.querySelectorAll(".ch-members [aria-label^='More for']")].map((x) => x.getAttribute("aria-label"))).toEqual(["More for Alex Moreno", "More for Sam Ortiz"]); // Maya: nothing to do
  await press("More for Alex Moreno"); expect(document.querySelector(".menu")?.textContent).not.toContain("Remove"); await press("More for Alex Moreno");
  await press("More for Sam Ortiz"); await press("Remove from channel"); expect(saves("channels.removePerson")).toEqual([]);
  await press("Remove"); expect(saves("channels.removePerson")).toEqual([{ channelId: "c1", person: "s" }]);
});

it("CP9 everyone on the team opens Messages; crew ask as one business's", async () => {
  const none = Object.fromEntries(PERMS.map((p) => [p, false])) as Perms;
  for (const role of ["editor", "bookkeeper", "producer"]) expect(canOpen("/messages", none, true, role)).toBe(true);
  expect(canOpen("/sent", none, true, "producer")).toBe(false); expect(canOpen("/clients", none, true, "editor")).toBe(false);
  S.answers["channels.list"] = { me: sam, channels: [], canMake: false };
  await draw(<ChannelsPage side="vendor" businessId={"biz1" as never} business="North Films" />);
  expect(S.asked.filter(([n]) => n === "channels.list").every(([, a]) => (a as { businessId?: string }).businessId === "biz1")).toBe(true);
  expect(heads()).toEqual(["Direct messages"]); expect(S.asked.some(([n]) => n.startsWith("messages."))).toBe(false);
  S.answers["channels.people"] = { people: [], projects: [], business: false };
  await press("New message"); // crew never write to a client, so clients aren't mentioned (preview check, Dec 22)
  expect(document.body.textContent).toContain("Only the two of you see it."); expect(document.body.textContent).not.toContain("A message to a client");
});
