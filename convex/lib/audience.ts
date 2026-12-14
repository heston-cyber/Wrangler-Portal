// Dec 14 (step 7 review M1): who gets to see a video is decided by the project it sits in (the client's people, and
// whoever that project was shared with). Moving a video between two projects keeps the same people only when both
// projects belong to one and the same client record. Two projects with no client are NOT "the same client" (each was
// shared with its own people), and neither is a project that only names a client without being linked to its record.
// Anything else changes who can see the cuts, so it waits for the owner's Confirm.
import type { Id } from "../_generated/dataModel";

type HasClient = { clientId?: Id<"clients"> } | null | undefined;
export const sameAudience = (a: HasClient, b: HasClient): boolean => !!a?.clientId && !!b?.clientId && a.clientId === b.clientId;
