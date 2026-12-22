// Screenshot harness only: WP Notes (M1) with made-up notes. Saves behave like the server: a stale version is a conflict.
/* eslint-disable @typescript-eslint/no-explicit-any */
const HOUR = 3600e3;
const p = (text: string, marks?: any[]) => ({ type: "paragraph", ...(text ? { content: [{ type: "text", text, ...(marks ? { marks } : {}) }] } : {}) });
const check = (text: string, checked: boolean, taskId?: string, inside: any[] = []) => ({ type: "taskItem", attrs: { checked, ...(taskId ? { taskId } : {}) }, content: [p(text), ...inside] });
const picture = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="480"><rect width="900" height="480" fill="#7c8a80"/><circle cx="640" cy="180" r="90" fill="#e8dcc0"/><path d="M0 400 L260 210 L480 400 Z" fill="#4d5a52"/></svg>');
const doc = (content: any[]) => JSON.stringify({ type: "doc", content });
const clients = [{ _id: "c1", name: "Harbor Coffee" }, { _id: "c2", name: "Grace Church" }, { _id: "c3", name: "Northwind" }];
const projects = [{ _id: "p1", name: "26201 Harbor Coffee Launch" }, { _id: "p2", name: "26118 Founders Story" }];
const base = { private: true, pinned: false, folder: null as string | null, tags: [] as string[], mine: true, by: "Heston", files: 0, client: null as any, project: null as any, rev: 1, fileList: [] as any[], tasks: [] as any[], editedBy: null as string | null, canMakeTask: true, canClient: true, canProject: true, canDelete: true };
const row = (id: string, title: string, snippet: string, ago: number, body: any[], more: Partial<typeof base> = {}) => ({ ...base, _id: id, title, snippet, updatedAt: Date.now() - ago, createdAt: Date.now() - ago - HOUR, body: doc(body), ...more });
let notes = [
  row("wn1", "Harbor Coffee launch: ideas from the scout", "The back patio gets the best light until ten.", 0.4 * HOUR, [
    p("The back patio gets the best light until ten. Owner is happy for us to move the tables."),
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Before the shoot" }] },
    { type: "taskList", content: [check("Ask Maya about parking for the grip truck", false, "tk1"), check("Send the shot list for the pour-over scene, with the lens choices written next to every setup", false, undefined, [{ type: "taskList", content: [check("Two macro setups", true)] }]), check("Book the drone", true)] },
    { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "Look" }] },
    { type: "bulletList", content: ["Warm, low sun", "Handheld inside, tripod outside"].map((t) => ({ type: "listItem", content: [p(t)] })) },
    { type: "paragraph", content: [{ type: "text", text: "Reference: " }, { type: "text", text: "the scout album", marks: [{ type: "link", attrs: { href: "https://example.com/album" } }] }] },
    { type: "noteImage", attrs: { fileId: "pic1", alt: "The patio" } },
    { type: "blockquote", content: [p("“We want it to feel like the first cup of the day.”")] },
    p(""),
  ], { pinned: true, private: false, client: clients[0], project: projects[0], folder: "Scouts", tags: ["coffee", "launch"], files: 1, tasks: [{ _id: "tk1", title: "Ask Maya about parking for the grip truck", done: false }],
    fileList: [{ id: "pic1", name: "patio.jpg", size: 204800, type: "image/jpeg", inline: true, by: "Heston", at: Date.now(), url: picture }, { id: "f1", name: "Location agreement.pdf", size: 382000, type: "application/pdf", inline: false, by: "Heston", at: Date.now(), url: "/mock/sign-sample.pdf" }] }),
  row("wn2", "Questions for the lawyer", "Ask about the music licence on the gala film.", 2 * HOUR, [p("Ask about the music licence on the gala film.")], { tags: ["business"] }),
  row("wn3", "Founders Story interview prompts", "What did the first week look like?", 26 * HOUR, [p("What did the first week look like?")], { private: false, mine: false, by: "Dana Lee", canDelete: true, project: projects[1], folder: "Interviews" }),
  row("wn4", "", "", 50 * HOUR, [p("")], {}),
  row("wn5", "Gear to rent for the winter shoots and everything that needs a service first", "Two 600s, a haze machine and the long slider.", 400 * HOUR, [p("Two 600s, a haze machine and the long slider.")], { folder: "Gear" }),
];
const strip = ({ body: _b, rev: _r, fileList: _f, tasks: _t, createdAt: _c, editedBy: _e, canMakeTask: _m, canClient: _x, canProject: _y, canDelete: _d, ...n }: any) => n;
const words = (x: any): string => (x?.text ?? "") + (x?.content ?? []).map(words).join(" ");
const none = () => new URLSearchParams(location.search).has("nonotes");
export function notesQuery(name: string, args: any): any {
  const sorted = [...notes].sort((a, b) => b.updatedAt - a.updatedAt);
  switch (name) {
    case "workNotes:list": return { notes: none() ? [] : sorted.map(strip), more: false };
    case "workNotes:search": return sorted.filter((n) => `${n.title} ${words(JSON.parse(n.body))}`.toLowerCase().includes(String(args.text).toLowerCase())).map(strip);
    case "workNotes:linked": return sorted.filter((n) => (args.projectId ? n.project?._id === args.projectId : n.client?._id === args.clientId)).map(strip);
    case "workNotes:get": return notes.find((n) => n._id === args.noteId) ?? null;
    case "workNotes:choices": return { clients, projects };
  }
  return undefined;
}
export function notesMutation(name: string, a: any): any {
  const put = (id: string, f: (n: any) => any) => { notes = notes.map((n) => (n._id === id ? { ...n, ...f(n) } : n)); };
  switch (name) {
    case "workNotes:create": { const id = `wn${Date.now()}`; notes = [...notes, row(id, a.title ?? "", a.body ? words(JSON.parse(a.body)).trim() : "", 0, a.body ? JSON.parse(a.body).content : [p("")], { folder: a.folder ?? null, client: clients.find((c) => c._id === a.clientId) ?? null, project: projects.find((c) => c._id === a.projectId) ?? null })]; return id; }
    case "workNotes:save": { if (/TOO LONG/.test(a.body)) throw new Error("That note is too long. Split it into two."); const n = notes.find((x) => x._id === a.noteId)!; if (n.rev !== a.rev) return { rev: n.rev, conflict: true }; put(a.noteId, () => ({ title: a.title, body: a.body, snippet: words(JSON.parse(a.body)).trim().slice(0, 140), rev: n.rev + 1, updatedAt: Date.now() })); return { rev: n.rev + 1, conflict: false }; }
    // Stands in for a teammate's save (the harness calls it by hand).
    case "workNotes:teammate": put(a.noteId, (n) => ({ body: doc([p("Dana's version.")]), rev: n.rev + 1, editedBy: "Dana Lee", updatedAt: Date.now() })); return null;
    case "workNotes:update": put(a.noteId, () => ({ ...(a.pinned === undefined ? {} : { pinned: a.pinned }), ...(a.private === undefined ? {} : { private: a.private }), ...(a.folder === undefined ? {} : { folder: a.folder }), ...(a.tags ? { tags: a.tags } : {}), ...(a.clientId === undefined ? {} : { client: clients.find((c) => c._id === a.clientId) ?? null }), ...(a.projectId === undefined ? {} : { project: projects.find((c) => c._id === a.projectId) ?? null }) })); return null;
    case "workNotes:remove": notes = notes.filter((n) => n._id !== a.noteId); return null;
    case "workNotes:makeTask": { const id = `tk${Date.now()}`; put(a.noteId, (n) => ({ tasks: [...n.tasks, { _id: id, title: a.text, done: false }] })); return id; }
    case "workNotes:attachUrl": return "/mock/upload";
    case "workNotes:attach": { const id = `up${Date.now()}`; put(a.noteId, (n) => ({ fileList: [...n.fileList, { id, name: a.name, size: 2048, type: "image/png", inline: a.inline, by: "Heston", at: Date.now(), url: picture }] })); return { id, url: picture }; }
    case "workNotes:detach": put(a.noteId, (n) => ({ fileList: n.fileList.filter((f: any) => f.id !== a.fileId) })); return null;
  }
  return null;
}
/** The project and client pages, just enough of them to see their Notes. */
export function homesQuery(name: string, args: any): any {
  if (name === "projects:page") { const x = projects.find((q) => q._id === args.projectId); return x ? { _id: x._id, name: x.name, jobNumber: null, label: x.name, client: { ...clients[0], watermarkOff: false }, stage: "discovery", nextStep: null, description: null, notes: [], keyDates: [{ label: "Shoot", date: new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10), time: "08:00", before: [60] }, { label: "First cut", date: new Date(Date.now() + 19 * 86400000).toISOString().slice(0, 10), time: null, before: [] }], doneAt: null, doneBy: null, rounds: { included: 2, off: false, from: "business", project: null, client: null, business: 2, businessOff: false }, videos: [], documents: [], people: [], delivery: { open: false, expiresAt: null, files: [] }, dropbox: false } : null; }
  if (name === "projectItems:forProject") return { tasks: { rows: [], done: 0 }, creativeDocs: [], proposals: [], quotes: [], estimates: [], invoices: null, shoots: null, shotLists: [], forms: { briefs: [], fileRequests: [] }, todoLists: [], canvases: [] };
  if (name === "clients:page") { const c = clients.find((q) => q._id === args.clientId); return c ? { client: { ...c, picture: null, about: [] }, billing: { name: null, email: null, address: null, phone: null }, settings: { rounds: null, watermarkOff: false, businessRounds: 2, businessRoundsOff: false }, people: [], projects: [], shares: [], shared: [], documents: [], inbox: { items: 0, unread: 0 } } : null; }
  return undefined;
}
