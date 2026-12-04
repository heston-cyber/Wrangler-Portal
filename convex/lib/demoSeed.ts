// D212/D215 (Dec 4): the made-up sample business, Juniper & Ash Films. Every name here is invented (never a client's);
// the people and companies are the design file's sample names plus new made-up ones. Each demo link gets its own copy:
// its logins' email addresses carry the link's tag, so two copies never share a login.
import type { MutationCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";

export type Person = { email: string; name: string };
export type DemoPeople = { owner: Person; client: Person; vendor: Person };
/** Files made for this copy (its own contract PDFs) and the shared sample cuts (by address, never copied). */
export type SampleFiles = Record<string, Id<"_storage">>;
/** The shared sample cuts (Tears of Steel, CC BY, Blender Foundation): played by address, never copied or deleted. */
export type SampleCut = { key: string; url: string; frames: number; fpsNum: number; fpsDen: number; width: number; height: number; bytes: number };

export function demoPeople(tag: string): DemoPeople {
  return {
    owner: { name: "Casey Morgan", email: `casey+${tag}@juniperandash.example` },
    client: { name: "Maya Brooks", email: `maya+${tag}@harborcoffee.example` },
    vendor: { name: "Jordan Ellis", email: `jordan+${tag}@ellisfilm.example` },
  };
}

/** The sample itself, written straight into the new copy (every row carries the copy's businessId). */
export async function seedSample(
  ctx: MutationCtx, businessId: Id<"businesses">, people: DemoPeople,
  users: { owner: Id<"users">; client: Id<"users">; vendor: Id<"users"> }, files: SampleFiles, now: number, cuts: SampleCut[] = [],
) {
  const db = ctx.db;
  const day = 86_400_000;
  const B = { businessId };
  // Clients and their people. Maya (the client login) signs for Harbor Coffee.
  const harbor = await db.insert("clients", { ...B, name: "Harbor Coffee", createdAt: now - 60 * day });
  const northline = await db.insert("clients", { ...B, name: "Northline Outfitters", createdAt: now - 40 * day });
  const fern = await db.insert("clients", { ...B, name: "Fern & Field", createdAt: now - 20 * day });
  await db.insert("clientPeople", { ...B, clientId: harbor, email: people.client.email, name: people.client.name, role: "signer", title: "Marketing lead", createdAt: now - 60 * day });
  await db.insert("clientPeople", { ...B, clientId: harbor, email: "dan@harborcoffee.example", name: "Dan Okafor", role: "contact", title: "Owner", createdAt: now - 60 * day });
  await db.insert("clientPeople", { ...B, clientId: northline, email: "priya@northline.example", name: "Priya Shah", role: "signer", title: "Brand director", createdAt: now - 40 * day });
  await db.insert("clientPeople", { ...B, clientId: fern, email: "leo@fernandfield.example", name: "Leo Park", role: "signer", createdAt: now - 20 * day });
  await db.insert("invites", { ...B, email: people.client.email, name: people.client.name, createdAt: now - 59 * day, acceptedAt: now - 58 * day, userId: users.client });
  // The vendor login (Jordan) and a second vendor.
  await db.insert("vendors", {
    ...B, name: people.vendor.name, email: people.vendor.email, roles: ["Shooter", "Editor"],
    rates: [{ role: "Shooter", unit: "day", cents: 85_000 }, { role: "Editor", unit: "hour", cents: 7_500 }], basedIn: "Austin, TX",
    invitedAt: now - 30 * day, joinedAt: now - 29 * day, createdAt: now - 30 * day, updatedAt: now - 29 * day,
  });
  await db.insert("vendors", {
    ...B, name: "Riley Chen", email: "riley@chenaerial.example", roles: ["Drone pilot"], rates: [{ role: "Drone pilot", unit: "day", cents: 65_000 }],
    basedIn: "San Antonio, TX", createdAt: now - 25 * day, updatedAt: now - 25 * day,
  });
  // Projects at different stages.
  const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
  const launch = await db.insert("projects", { ...B, name: "Harbor Coffee · Spring launch", jobNumber: "26014", client: "Harbor Coffee", clientId: harbor, stage: "polish", nextStep: "Client notes on v2", keyDates: [{ label: "Final delivery", date: iso(now + 12 * day) }], createdAt: now - 45 * day, updatedAt: now - 2 * day });
  const trail = await db.insert("projects", { ...B, name: "Northline · Trail series", jobNumber: "26019", client: "Northline Outfitters", clientId: northline, stage: "production", nextStep: "Shoot day 2", keyDates: [{ label: "Shoot", date: iso(now + 6 * day) }], createdAt: now - 30 * day, updatedAt: now - 5 * day });
  await db.insert("projects", { ...B, name: "Fern & Field · Lookbook", jobNumber: "26022", client: "Fern & Field", clientId: fern, stage: "discovery", nextStep: "Send the quote", createdAt: now - 10 * day, updatedAt: now - day });

  // Cuts (the shared sample film, played by address) with notes from Maya and replies from Casey.
  const cut = cuts[0];
  if (cut) {
    const ver = (videoId: Id<"videos">, number: number, title: string, at: number) => db.insert("versions", {
      ...B, videoId, number, status: "ready", bunnyGuid: "", source: "file", fileUrl: cut.url, fileName: `${title}_v${number}.mp4`, fileSize: cut.bytes,
      fpsNum: cut.fpsNum, fpsDen: cut.fpsDen, frameCount: cut.frames, frameCountFrom: "file", width: cut.width, height: cut.height,
      lengthSeconds: Math.round((cut.frames * cut.fpsDen) / cut.fpsNum), startTimecode: "01:00:00:00", createdAt: at, readyAt: at, uploaderName: people.owner.name,
    });
    const hero = await db.insert("videos", { ...B, projectId: launch, title: "Spring launch · Hero film", number: 1, shortTitle: "SpringHero", createdAt: now - 20 * day, updatedAt: now - 2 * day });
    await ver(hero, 1, "00001_SpringHero", now - 9 * day);
    const v2 = await ver(hero, 2, "00001_SpringHero", now - 2 * day);
    const f = (sec: number) => Math.round((sec * cut.fpsNum) / cut.fpsDen);
    const note = (kind: "frame" | "range" | "general", text: string, inS: number | null, outS: number | null, done = false, author = people.client.name, ago = day) =>
      db.insert("notes", { ...B, versionId: v2, videoId: hero, kind, text, ...(inS !== null ? { inFrame: f(inS) } : {}), ...(outS !== null ? { outFrame: f(outS) } : {}), status: done ? "done" : "open", authorName: author, createdAt: now - ago, updatedAt: now - ago });
    const n1 = await note("frame", "Can we hold on this shot a beat longer? It's my favorite moment.", 12, null);
    await note("range", "The music feels a little loud under the voiceover here.", 24, 31);
    await note("frame", "Love this. Keep it.", 40, null, true);
    await note("general", "Overall this is so close. Just the two notes above and we're there!", null, null);
    await db.insert("replies", { ...B, noteId: n1, text: "Good call. I'll give it another second in v3.", authorName: people.owner.name, createdAt: now - day / 2 });
    const teaser = await db.insert("videos", { ...B, projectId: launch, title: "Spring launch · 15s social", number: 2, shortTitle: "SpringSocial", createdAt: now - 12 * day, updatedAt: now - 4 * day });
    await ver(teaser, 1, "00002_SpringSocial", now - 4 * day);
    const trailer = await db.insert("videos", { ...B, projectId: trail, title: "Trail series · Episode 1 rough cut", number: 3, shortTitle: "TrailEp1", createdAt: now - 6 * day, updatedAt: now - 6 * day });
    await ver(trailer, 1, "00003_TrailEp1", now - 6 * day);
    await db.insert("counters", { ...B, key: "videoNumber", value: 3 });
  }

  // Money: Stripe "connected" (the demo answers for it, lib/demoStripe.ts); a paid deposit, an open final invoice for
  // Maya to pay, one overdue at Northline, a draft for Fern & Field; a quote waiting to be sent.
  await db.patch(businessId, { stripe: { accountId: "acct_demo", status: "connected", chargesEnabled: true, payoutsEnabled: true, detailsSubmitted: true, displayName: "Juniper & Ash Films", bankLast4: "6789", livemode: false, methods: ["card", "us_bank_account", "link"], startedAt: now - 60 * day, connectedAt: now - 60 * day, checkedAt: now } });
  const tok = () => Math.random().toString(36).slice(2, 14) + Math.random().toString(36).slice(2, 14);
  const inv = async (o: { clientId: Id<"clients">; projectId?: Id<"projects">; kind: "deposit" | "final" | "other"; title: string; n?: number; bill: Person & { company: string }; lines: Array<[string, number, number]>; due: number; status: "draft" | "open" | "paid"; sent?: number }) => {
    const total = o.lines.reduce((t, [, q, c]) => t + q * c, 0);
    const paid = o.status === "paid" ? total : 0;
    const number = o.n ? `JNPRSH-${String(o.n).padStart(4, "0")}` : undefined;
    const history = [{ kind: "created", at: (o.sent ?? now) - day, by: people.owner.name }, ...(o.sent ? [{ kind: "sent", at: o.sent, by: people.owner.name, detail: o.bill.email }] : []), ...(o.status === "paid" ? [{ kind: "paid", at: o.sent! + 3 * day, detail: "Paid in full" }] : [])];
    return db.insert("invoices", {
      ...B, clientId: o.clientId, ...(o.projectId ? { projectId: o.projectId } : {}), kind: o.kind, title: o.title, ...(number ? { number } : {}),
      billTo: { name: o.bill.name, email: o.bill.email, company: o.bill.company },
      lines: o.lines.map(([description, qty, unitCents], i) => ({ id: `l${i}`, description, qty, unitCents })), dueDate: iso(o.due), status: o.status,
      totalCents: total, amountPaidCents: paid, amountRemainingCents: total - paid,
      ...(o.status !== "draft" ? { payToken: tok(), issuedAt: o.sent, sentAt: o.sent, stripe: { accountId: "acct_demo", invoiceId: `in_demo_${tok()}`, customerId: `cus_demo_${tok()}`, number, livemode: false } } : {}),
      ...(o.status === "paid" ? { paidAt: o.sent! + 3 * day, payments: [{ id: `pi_demo_${tok()}`, at: o.sent! + 3 * day, method: "Visa •••• 4242", cents: total, status: "paid" }] } : {}),
      history, createdAt: (o.sent ?? now) - day, updatedAt: o.sent ?? now,
    });
  };
  const maya = { ...people.client, company: "Harbor Coffee" };
  await inv({ clientId: harbor, projectId: launch, kind: "deposit", title: "Deposit · Spring launch", n: 17, bill: maya, lines: [["Deposit: 50% of the Spring launch", 1, 450_000]], due: now - 30 * day, status: "paid", sent: now - 40 * day });
  await inv({ clientId: harbor, projectId: launch, kind: "final", title: "Final invoice · Spring launch", n: 19, bill: maya, lines: [["Hero film and 15s social, final payment", 1, 450_000], ["Extra revision round", 1, 35_000]], due: now + 10 * day, status: "open", sent: now - day });
  await inv({ clientId: northline, projectId: trail, kind: "deposit", title: "Deposit · Trail series", n: 18, bill: { name: "Priya Shah", email: "priya@northline.example", company: "Northline Outfitters" }, lines: [["Deposit: 50% of the Trail series", 1, 600_000]], due: now - 3 * day, status: "open", sent: now - 20 * day });
  await inv({ clientId: fern, kind: "other", title: "Lookbook · scouting day", bill: { name: "Leo Park", email: "leo@fernandfield.example", company: "Fern & Field" }, lines: [["Location scouting", 1, 60_000]], due: now + 21 * day, status: "draft" });
  await db.patch(businessId, { quoteSeq: 4 });
  await db.insert("quotes", {
    ...B, clientId: fern, number: "JNPRSH-Q-0004", seq: 4, status: "draft", title: "Fern & Field · Spring lookbook", deposit: { kind: "percent", value: 50 },
    lines: [{ id: "q0", description: "Shoot day (two-person crew)", qty: 2, unitCents: 220_000 }, { id: "q1", description: "Edit: 60s lookbook film and 3 cutdowns", qty: 1, unitCents: 280_000 }],
    contact: { name: "Leo Park", email: "leo@fernandfield.example", company: "Fern & Field" }, validUntil: iso(now + 30 * day), totalCents: 720_000, history: [{ kind: "created", at: now - day, by: people.owner.name }], createdAt: now - day, updatedAt: now - day,
  });

  // Crew: Jordan offered a shoot day on the Trail series (waiting on Jordan) and booked on Spring launch's edit.
  const jordanId = (await db.query("vendors").withIndex("by_email", (q) => q.eq("email", people.vendor.email)).collect()).find((x) => x.businessId === businessId)!._id;
  await db.insert("vendorBookings", { ...B, vendorId: jordanId, projectId: trail, role: "Shooter", start: iso(now + 6 * day), end: iso(now + 7 * day), rate: { cents: 85_000, unit: "day" }, status: "offered", note: "Two days on the trail, run and gun. Call 6:30 AM.", offeredAt: now - day, createdAt: now - day, updatedAt: now - day });
  await db.insert("vendorBookings", { ...B, vendorId: jordanId, projectId: launch, role: "Editor", start: iso(now - 14 * day), end: iso(now - 7 * day), rate: { cents: 7_500, unit: "hour" }, status: "accepted", offeredAt: now - 16 * day, answeredAt: now - 15 * day, createdAt: now - 16 * day, updatedAt: now - 15 * day });
  await db.insert("shoots", { ...B, projectId: trail, date: iso(now + 6 * day), call: "6:30 AM", location: "Barton Creek Greenbelt, Austin, TX", prepare: ["Trail shoes", "Water", "The Northline jacket in green"], crew: [{ name: people.owner.name, role: "Director", owner: true }, { name: people.vendor.name, role: "Shooter", vendorId: jordanId }], status: "scheduled", history: [{ at: now - 2 * day, text: "Scheduled" }], createdAt: now - 2 * day, updatedAt: now - 2 * day });

  // A note to Harbor Coffee in Maya's Inbox.
  const noteId = await db.insert("inboxNotes", { ...B, clientId: harbor, title: "v2 of the hero film is up", text: "Hi Maya, v2 is ready with your notes from last week. Have a look when you can.", status: "sent", draftedBy: "owner", sentAt: now - 2 * day, createdAt: now - 2 * day, updatedAt: now - 2 * day });
  await db.insert("inboxItems", { ...B, email: people.client.email, kind: "note", title: "v2 of the hero film is up", text: "Hi Maya, v2 is ready with your notes from last week.", source: { module: "inbox", id: String(noteId) }, key: `note:${noteId}:${people.client.email}`, createdAt: now - 2 * day });
  void files;
}
