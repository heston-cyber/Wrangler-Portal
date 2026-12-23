// Screenshot harness only: sample pictures (C-153). Drawn here, no real stills.
const hue = (i: number) => (i * 47) % 360;
// A real picture file, as the site gets: the recipe pages hand it to the graphics chip, which takes no SVG.
const art = (i: number) => {
  const c = document.createElement("canvas"), x = c.getContext("2d")!; c.width = 1600; c.height = 900;
  const g = x.createLinearGradient(0, 0, 0, 900); g.addColorStop(0, `hsl(${hue(i)} 40% 62%)`); g.addColorStop(1, `hsl(${hue(i) + 30} 35% 22%)`);
  x.fillStyle = g; x.fillRect(0, 0, 1600, 900);
  x.fillStyle = "#fff8"; x.beginPath(); x.arc(300 + ((i * 137) % 1000), 220 + ((i * 61) % 240), 90, 0, 7); x.fill();
  x.fillStyle = "#0006"; x.beginPath(); for (const [a, b] of [[0, 640 - ((i * 31) % 120)], [520, 470], [900, 610], [1600, 430 + ((i * 23) % 140)], [1600, 900], [0, 900]]) x.lineTo(a!, b!); x.fill();
  return c.toDataURL("image/jpeg", 0.8);
};
const tools = ["viewfinder", "meter", "sun", "upload"] as const;
const facts = [["35 mm on Super 35", "f/2.8, 1/48, ISO 800", "Look: Homestead"], ["f/4.0 at ISO 800", "5,600 K, tint +3"], ["Sun at 5:42 PM", "Golden hour 6:51 to 7:29 PM"], []];
const names = ["Lobby wide", "Window key", "Counter close", "Roof at golden hour", "Hallway push", "Kitchen two shot", "Door reveal", "Street plate", "Stairs up", "Office light"];
const drawn = new Map<number, string>(), pic = (i: number) => { if (!drawn.has(i)) drawn.set(i, art(i)); return drawn.get(i)!; };
const all = Array.from({ length: 26 }, (_, i) => ({ _id: `pic${i}`, name: names[i % names.length]!, tool: tools[i % 4]!, facts: facts[i % 4]!, at: 1_766_400_000_000 - i * 3_600_000, w: 1600, h: 900, get url() { return pic(i); }, get thumb() { return pic(i); }, folderId: i % 3 === 0 ? "pf1" : i % 5 === 0 ? "pf2" : null, by: i % 4 === 1 ? "Kai" : "Heston", mine: i % 4 !== 1 }));
const folders = [["pf1", "Harbor scout"], ["pf2", "Looks to try"], ["pf3", "Rooftop"]].map(([_id, name]) => { const p = all.filter((x) => x.folderId === _id); return { _id: _id!, name: name!, count: p.length, cover: p[0]?.thumb ?? null, key: null, links: _id === "pf1" ? 2 : 0 }; });
const kinds = [["project", "Projects"], ["shoot", "Shoots"], ["task", "Board items and tasks"], ["canvas", "Canvases and mood boards"], ["client", "Clients"], ["place", "Locations"], ["note", "Notes"]].map(([kind, label]) => ({ kind, label }));
const items = [["project", "p1", "Harbor Coffee Launch", null], ["shoot", "s1", "Harbor Coffee Launch · Dec 29, 2026", "412 Main St"], ["shoot", "s2", "Bakery open · Jan 8, 2027", "The bakery"], ["canvas", "c1", "Harbor mood board", "Mood board"], ["task", "t1", "Scout the roof", "Harbor Coffee Launch"], ["client", "k1", "Harbor Coffee", null]].map(([kind, id, title, sub]) => ({ kind, id, title, sub, path: "/production/shoots" }));
export function picturesQuery(name: string, a: { folderId?: string; clientId?: string; projectId?: string; unfiled?: boolean; loose?: boolean; kind?: string; q?: string; id?: string }) {
  switch (name) {
    case "pictures:folders": return folders;
    case "pictures:groups": return { clients: [{ _id: "k1", name: "Harbor Coffee", cover: pic(4), projects: [{ _id: "p1", name: "Harbor Coffee Launch", cover: pic(8) }] }, { _id: "k2", name: "Northline", cover: pic(12), projects: [] }], projects: [{ _id: "p9", name: "Spec reel", cover: pic(16) }] };
    case "pictures:library": return { folder: folders.find((f) => f._id === a.folderId) ?? null, pictures: all.filter((p) => (a.folderId ? p.folderId === a.folderId : a.clientId || a.projectId ? Number(p._id.slice(3)) % 4 === 0 : a.loose ? !p.folderId && Number(p._id.slice(3)) % 4 !== 0 : a.unfiled ? !p.folderId : true)), next: null, group: a.clientId ? { kind: "client", _id: a.clientId, name: "Harbor Coffee" } : a.projectId ? { kind: "project", _id: a.projectId, name: "Harbor Coffee Launch" } : null };
    case "pictureLinks:targets": return { kinds, items: items.filter((i) => (!a.kind || i.kind === a.kind) && (!a.q || String(i.title).toLowerCase().includes(a.q.toLowerCase()))) };
    case "pictureLinks:of": return a.folderId === "pf1" || a.id === "pic0" ? [{ kind: "shoot", itemId: "s1", title: "Harbor Coffee Launch · Dec 29, 2026", path: "/production/shoots/s1", folder: !!a.id }, { kind: "project", itemId: "p1", title: "Harbor Coffee Launch", path: "/projects/p1", folder: false }] : [];
    case "pictureLinks:on": return { title: "Harbor Coffee Launch", folders: [{ ...folders[0], pictures: all.filter((p) => p.folderId === "pf1").slice(0, 12) }], pictures: all.filter((p) => !p.folderId).slice(0, 3) };
    default: return null;
  }
}
