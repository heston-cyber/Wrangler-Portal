// D212/D215 (Dec 4): the made-up sample business, Juniper & Ash Films. Every name here is invented (never a client's);
// the people and companies are the design file's sample names plus new made-up ones. Each demo link gets its own copy:
// its logins' email addresses carry the link's tag, so two copies never share a login.
import type { MutationCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { eventHash, GENESIS, type EventInput } from "./wsAudit";
import { sha256Hex } from "./hash";
import { lockText, type LayoutBox } from "./wsLayout";
import { CONSENT_ID, centralDate } from "./wsSigning";
import { DEFAULT_STYLE, emptyFields, line, type Business, type Page } from "./wsBuilder";
import { briefingFields } from "./wsBriefing";
import { EDIT_BRIEF, type DemoBox } from "./demoDocs";

export type Person = { email: string; name: string };
export type DemoPeople = { owner: Person; client: Person; vendor: Person };
/** Files made for this copy (its own contract PDFs) and the shared sample cuts (by address, never copied). */
export type SampleFiles = Record<string, Id<"_storage">>;
/** The shared sample cuts (Tears of Steel, CC BY, Blender Foundation): played by address, never copied or deleted. */
/** What the copy's own files hold (lib/demoDocs.ts): hashes, sizes, pages and signature boxes, keyed like `files`. */
export type SampleDocs = Record<string, { sha: string; bytes: number; pages: Array<{ width: number; height: number; rotate: number }>; boxes: DemoBox[] }>;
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
  users: { owner: Id<"users">; client: Id<"users">; vendor: Id<"users"> }, files: SampleFiles, now: number, cuts: SampleCut[] = [], docs: SampleDocs = {},
): Promise<{ signedDocument: Id<"wsDocuments"> | null }> {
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
    // One review link shared with Maya (Harbor Coffee), so the client side of the demo has a cut to open: Review buttons in Home,
    // Review and the Inbox, and the welcome page's "Watch a cut and leave notes". Demo sample only; added Dec 16 with the demo-links fix.
    const shareToken = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
    const shareId = await db.insert("shares", {
      ...B, token: shareToken, kind: "project", clientId: harbor, projectId: launch, access: "comment", who: "invited", allVersions: true,
      downloads: false, emailNewVersions: false, createdAt: now - 2 * day, createdBy: users.owner,
    });
    await db.insert("shareMembers", { ...B, shareId, email: people.client.email.toLowerCase(), addedAt: now - 2 * day });
    await db.insert("inboxItems", {
      ...B, email: people.client.email, kind: "cut_ready", title: "Spring launch · Hero film v2 is ready for review", text: "Version 2 has your notes from last week.",
      link: `/s/${shareToken}/v/${hero}?version=2`, source: { module: "review", id: String(v2) }, key: `version:${v2}`, createdAt: now - 2 * day,
    });
    const teaser = await db.insert("videos", { ...B, projectId: launch, title: "Spring launch · 15s social", number: 2, shortTitle: "SpringSocial", createdAt: now - 12 * day, updatedAt: now - 4 * day });
    await ver(teaser, 1, "00002_SpringSocial", now - 4 * day);
    const trailer = await db.insert("videos", { ...B, projectId: trail, title: "Trail series · Episode 1 rough cut", number: 3, shortTitle: "TrailEp1", createdAt: now - 6 * day, updatedAt: now - 6 * day });
    await ver(trailer, 1, "00003_TrailEp1", now - 6 * day);
    await db.insert("counters", { ...B, key: "videoNumber", value: 3 });
  }

  // Money: Stripe "connected" (the demo answers for it, lib/demoStripe.ts); a paid deposit, an open final invoice for
  // Maya to pay, one overdue at Northline, a draft for Fern & Field; a quote waiting to be sent.
  await db.patch(businessId, { stripe: { accountId: `acct_demo_${String(businessId).slice(-12)}`, status: "connected", chargesEnabled: true, payoutsEnabled: true, detailsSubmitted: true, displayName: "Juniper & Ash Films", bankLast4: "6789", livemode: false, methods: ["card", "us_bank_account", "link"], startedAt: now - 60 * day, connectedAt: now - 60 * day, checkedAt: now } });
  const tok = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join(""); // review: crypto, not Math.random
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
      ...(o.status !== "draft" ? { payToken: tok(), issuedAt: o.sent, sentAt: o.sent, stripe: { accountId: `acct_demo_${String(businessId).slice(-12)}`, invoiceId: `in_demo_${tok()}`, customerId: `cus_demo_${tok()}`, number, livemode: false } } : {}),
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

  // ---------- Sign: the business's own details and Casey's signature, a signed agreement, a change order for Maya ----------
  const business: Business = { name: "Juniper & Ash Films", legalName: "Juniper & Ash Films LLC", contact: people.owner.name, title: "Founder", email: people.owner.email, phone: "", address: "Austin, TX" };
  await db.insert("wsProfile", { ...B, business, updatedAt: now - 60 * day });
  let signedDocument: Id<"wsDocuments"> | null = null;
  const have = (...k: string[]) => k.every((x) => files[x] && docs[x]);
  if (have("agreement", "changeOrder", "ownerSig", "ownerIni", "clientSig", "clientIni")) {
    const ownerSig = await db.insert("wsOwnerSignatures", {
      ...B, name: people.owner.name, title: "Founder", method: "drawn", signatureFileId: files.ownerSig, initialsFileId: files.ownerIni,
      signatureSha256: docs.ownerSig.sha, initialsSha256: docs.ownerIni.sha, adoptedAt: now - 58 * day,
    });
    await db.insert("counters", { ...B, key: "wsNumber", value: 13 });
    const ip = "203.0.113.24", ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
    // The audit trail, written with each event's own time (Sign's appendEvent stamps "now").
    const trail = async (documentId: Id<"wsDocuments">, evs: Array<EventInput & { at: number }>) => {
      let prev = GENESIS, seq = 0;
      for (const { at, ...e } of evs) {
        seq++;
        const hash = await eventHash(prev, { documentId, seq, at, ...e });
        await db.insert("wsEvents", { documentId, seq, at, ...e, prevHash: prev, hash });
        prev = hash;
      }
    };
    const tokenOf = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"[b % 62]).join("");
    const caseySigner = { key: "heston", name: people.owner.name, email: people.owner.email, title: "Founder", order: 1 };
    const mayaSigner = (order: number) => ({ key: "client", name: people.client.name, email: people.client.email, title: "Marketing lead", order });

    // WS-00011: the Spring launch agreement, signed by both (its stamped copy is made by Sign's finish step).
    {
      const sent = now - 44 * day, signed = now - 42 * day, title = "Harbor Coffee · Spring launch production agreement";
      const d = docs.agreement, signers = [caseySigner, mayaSigner(2)], boxes = d.boxes as LayoutBox[];
      const documentId = await db.insert("wsDocuments", { ...B, number: 11, title, status: "completed", currentVersion: 1, sentAt: sent, sentVersion: 1, completedAt: signed, createdAt: sent - day, updatedAt: signed });
      const lockHash = await sha256Hex(lockText({ documentNumber: 11, versionNumber: 1, title, fileSha256: d.sha, pages: d.pages, signers, boxes, signingOrder: "any", payment: null }));
      await db.insert("wsVersions", {
        ...B, documentId, number: 1, fileId: files.agreement, fileName: "Spring launch production agreement.pdf", fileSha256: d.sha, fileBytes: d.bytes, pages: d.pages, hasTextLayer: true,
        signers, boxes, signingOrder: "any", approvedAt: sent - 600_000, lockHash, ownerSignedAt: sent - 300_000, ownerSignatureId: ownerSig, createdAt: sent - day, updatedAt: sent,
      });
      await db.insert("wsSignings", {
        ...B, documentId, versionNumber: 1, signerKey: "client", name: people.client.name, email: people.client.email, title: "Marketing lead", order: 2, token: tokenOf(),
        status: "signed", sentAt: sent, lastEmailAt: sent, openedAt: signed - 900_000, verifiedAt: signed - 840_000, consentAt: signed - 800_000, consentVersion: CONSENT_ID, viewedPages: d.pages.map((_, i) => i),
        adopted: { name: people.client.name, title: "Marketing lead", method: "drawn", signatureFileId: files.clientSig, initialsFileId: files.clientIni, signatureSha256: docs.clientSig.sha, initialsSha256: docs.clientIni.sha, at: signed - 120_000 },
        initialed: [], signedAt: signed, signedDate: centralDate(signed), signIp: ip, signUserAgent: ua,
      });
      await trail(documentId, [
        { at: sent - day, kind: "created", actor: "heston", versionNumber: 1, detail: `Uploaded "Spring launch production agreement.pdf" (${d.pages.length} page${d.pages.length === 1 ? "" : "s"}), SHA-256 ${d.sha}` },
        { at: sent - 600_000, kind: "approved", actor: "heston", versionNumber: 1, detail: `Version 1 approved and locked. Lock hash ${lockHash}. ${boxes.length} boxes, 2 signers.` },
        { at: sent - 300_000, kind: "owner_signed", actor: "heston", versionNumber: 1, detail: `${people.owner.name} signed version 1 with their adopted signature.` },
        { at: sent, kind: "sent", actor: "heston", versionNumber: 1, email: people.client.email, detail: `Signing link emailed to ${people.client.name} (${people.client.email}).` },
        { at: signed - 900_000, kind: "opened", actor: "signer:client", versionNumber: 1, email: people.client.email, ip, userAgent: ua, detail: "Opened the signing link." },
        { at: signed - 880_000, kind: "code_sent", actor: "signer:client", versionNumber: 1, email: people.client.email, ip, userAgent: ua, detail: "A code was emailed to the signer." },
        { at: signed - 840_000, kind: "email_verified", actor: "signer:client", versionNumber: 1, email: people.client.email, ip, userAgent: ua, detail: "Entered the code sent to their email." },
        { at: signed - 800_000, kind: "consent_given", actor: "signer:client", versionNumber: 1, email: people.client.email, ip, userAgent: ua, detail: `Agreed to sign electronically (${CONSENT_ID}).` },
        { at: signed, kind: "signed", actor: "signer:client", versionNumber: 1, email: people.client.email, ip, userAgent: ua, detail: `Signed version 1 as "${people.client.name}" (drawn signature, 0 initials). Lock hash ${lockHash}. File SHA-256 ${d.sha}.` },
        { at: signed, kind: "all_signed", actor: "system", versionNumber: 1, detail: "Every signer has signed version 1." },
      ]);
      signedDocument = documentId;
    }

    // WS-00012: a change order out for Maya to sign ($250; a draft invoice is made when she does).
    {
      const sent = now - day, title = "Harbor Coffee · Change order 1: 6-second bumper";
      const d = docs.changeOrder, signers = [mayaSigner(1)], boxes = d.boxes as LayoutBox[], payment = { amountCents: 25_000, description: "Change order 1: 6-second bumper" };
      const documentId = await db.insert("wsDocuments", { ...B, number: 12, title, status: "sent", currentVersion: 1, sentAt: sent, sentVersion: 1, expiresAt: sent + 30 * day, createdAt: sent - 3_600_000, updatedAt: sent });
      const lockHash = await sha256Hex(lockText({ documentNumber: 12, versionNumber: 1, title, fileSha256: d.sha, pages: d.pages, signers, boxes, signingOrder: "any", payment }));
      await db.insert("wsVersions", {
        ...B, documentId, number: 1, fileId: files.changeOrder, fileName: "Change order 1.pdf", fileSha256: d.sha, fileBytes: d.bytes, pages: d.pages, hasTextLayer: true,
        signers, boxes, signingOrder: "any", payment, approvedAt: sent - 600_000, lockHash, createdAt: sent - 3_600_000, updatedAt: sent,
      });
      await db.insert("wsSignings", { ...B, documentId, versionNumber: 1, signerKey: "client", name: people.client.name, email: people.client.email, title: "Marketing lead", order: 1, token: tokenOf(), status: "sent", sentAt: sent, lastEmailAt: sent });
      await trail(documentId, [
        { at: sent - 3_600_000, kind: "created", actor: "heston", versionNumber: 1, detail: `Uploaded "Change order 1.pdf" (1 page), SHA-256 ${d.sha}` },
        { at: sent - 600_000, kind: "approved", actor: "heston", versionNumber: 1, detail: `Version 1 approved and locked. Lock hash ${lockHash}. ${boxes.length} boxes, 1 signer.` },
        { at: sent, kind: "sent", actor: "heston", versionNumber: 1, email: people.client.email, detail: `Signing link emailed to ${people.client.name} (${people.client.email}).` },
      ]);
    }
  }

  // ---------- Vendors: Jordan's edit brief (sent, not read yet), and Riley's invoice waiting for approval ----------
  const launchEdit = (await db.query("vendorBookings").withIndex("by_vendor", (q) => q.eq("vendorId", jordanId)).collect()).find((k) => k.projectId === launch);
  if (launchEdit && have("brief")) {
    const page: Page = { type: "doc", content: [line(EDIT_BRIEF.title, { size: "title" }), line(EDIT_BRIEF.subtitle, { size: "subtitle" }), ...EDIT_BRIEF.sections.flatMap(([h, t]) => [line(h, { size: "heading" }), line(t)])] };
    const sent = now - 15 * day;
    const fields = { ...emptyFields(business, new Date(sent)), ...briefingFields(undefined, { project: "Harbor Coffee · Spring launch", vendor: people.vendor.name, dates: `${launchEdit.start} to ${launchEdit.end}` }) };
    const buildId = await db.insert("wsBuilds", { ...B, title: EDIT_BRIEF.title, blocks: page, fields, signers: [], style: DEFAULT_STYLE, kind: "briefing", renderedAt: sent, createdAt: sent - day, updatedAt: sent });
    await db.insert("briefings", {
      ...B, buildId, projectId: launch, bookingId: launchEdit._id, starter: "edit", status: "sent", pdfId: files.brief, sentAt: sent,
      sentTo: { vendorId: jordanId, name: people.vendor.name, email: people.vendor.email }, shown: { title: EDIT_BRIEF.title, buildAt: sent },
      history: [{ kind: "created", at: sent - day, by: people.owner.name, detail: "Edit brief" }, { kind: "sent", at: sent, by: people.owner.name, detail: people.vendor.email }], createdAt: sent - day, updatedAt: sent,
    });
  }
  const rileyId = (await db.query("vendors").withIndex("by_email", (q) => q.eq("email", "riley@chenaerial.example")).collect()).find((x) => x.businessId === businessId)?._id;
  if (rileyId) {
    const shot = now - 18 * day;
    const bookingId = await db.insert("vendorBookings", { ...B, vendorId: rileyId, projectId: launch, role: "Drone pilot", start: iso(shot), end: iso(shot), rate: { cents: 65_000, unit: "day" }, location: "Harbor Coffee, South Congress, Austin, TX", status: "accepted", offeredAt: shot - 10 * day, answeredAt: shot - 9 * day, createdAt: shot - 10 * day, updatedAt: shot - 9 * day });
    await db.insert("vendorInvoices", {
      ...B, vendorId: rileyId, bookingId, projectId: launch, number: "CA-1042", mode: "hours", hours: [{ label: iso(shot), qty: 1 }], lines: [], rate: { cents: 65_000, unit: "day" }, totalCents: 65_000,
      note: "Thanks for having me out. Drone files are in the shared folder.", status: "sent", sentAt: now - 2 * day, history: [{ at: now - 2 * day, text: "Sent" }], createdAt: now - 2 * day, updatedAt: now - 2 * day,
    });
  }
  return { signedDocument };
}
