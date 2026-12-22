// MT1 (Heston, Dec 21; MT1-D1): the platform admin is its own login, listed in PLATFORM_ADMINS (comma-separated Convex
// env var). It belongs to no business: it opens the platform's own pages (businesses, demos, Site watch, deleted
// businesses' final exports) and nothing of any business's records. A business's owners are owners through their owner
// membership only, like everyone else's.
const list = (raw: string | undefined) => (raw ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);

export function platformAdmins(): string[] {
  return list(process.env.PLATFORM_ADMINS);
}

export function isPlatformAdmin(email: string | null | undefined): boolean {
  const e = (email ?? "").trim().toLowerCase();
  return !!e && platformAdmins().includes(e);
}

// The old owner list (an env var) is read only by the MT1 migration (migrations.ts mt1Wrangler), which gives each of its
// emails an owner membership in the business it owned. Nothing else reads it.
