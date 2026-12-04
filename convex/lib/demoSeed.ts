// D212/D215 (Dec 4): the made-up sample business, Juniper & Ash Films. Every name here is invented (never a client's);
// the people and companies are the design file's sample names plus new made-up ones. Each demo link gets its own copy:
// its logins' email addresses carry the link's tag, so two copies never share a login.
import type { MutationCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";

export type Person = { email: string; name: string };
export type DemoPeople = { owner: Person; client: Person; vendor: Person };
/** Files made for this copy (its own contract PDFs) and the shared sample cuts (by address, never copied). */
export type SampleFiles = Record<string, Id<"_storage">>;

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
  users: { owner: Id<"users">; client: Id<"users">; vendor: Id<"users"> }, files: SampleFiles, now: number,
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
  await db.insert("projects", { ...B, name: "Harbor Coffee · Spring launch", jobNumber: "26014", client: "Harbor Coffee", clientId: harbor, stage: "polish", createdAt: now - 45 * day, updatedAt: now - 2 * day });
  await db.insert("projects", { ...B, name: "Northline · Trail series", jobNumber: "26019", client: "Northline Outfitters", clientId: northline, stage: "production", createdAt: now - 30 * day, updatedAt: now - 5 * day });
  await db.insert("projects", { ...B, name: "Fern & Field · Lookbook", jobNumber: "26022", client: "Fern & Field", clientId: fern, stage: "discovery", createdAt: now - 10 * day, updatedAt: now - day });
  void files;
}
