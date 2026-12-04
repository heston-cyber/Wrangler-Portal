// D212/D216 (Dec 4): the demo deployment's shared sample files. Only on the demo deployment.
import { internalQuery } from "./_generated/server";
import type { Id } from "./_generated/dataModel";

/** Files every new copy gets its own copy of (none yet: contract PDFs are made per copy). */
export const list = internalQuery({
  args: {},
  handler: async () => [] as Array<{ key: string; id: Id<"_storage"> }>,
});
