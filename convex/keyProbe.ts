// Practice deployment only, never merged: is working out a password key inside a mutation what runs out of time?
import { Scrypt } from "lucia";
import { anyApi } from "convex/server";
import { internalActionGeneric as internalAction, internalMutationGeneric as internalMutation } from "convex/server";
import { storedForm } from "./lib/passwordKey";

export const oldKey = internalMutation({ args: {}, handler: async () => (await new Scrypt().hash("a practice password")).length });
export const newKeyInMutation = internalMutation({ args: {}, handler: async () => storedForm("a practice password", "ab".repeat(16)).length });
export const selfTest = internalAction({ args: {}, handler: async (ctx) => {
  const time = async (f: () => unknown) => { const at = Date.now(); let r = "ok"; try { await f(); } catch (e) { r = String((e as Error).message).slice(0, 120); } return `${Date.now() - at} ms: ${r}`; };
  const out: Record<string, string[]> = { oldInMutation: [], newInMutation: [], oldInAction: [], newInAction: [] };
  for (let i = 0; i < 4; i++) {
    out.oldInMutation.push(await time(() => ctx.runMutation(anyApi.keyProbe.oldKey, {})));
    out.newInMutation.push(await time(() => ctx.runMutation(anyApi.keyProbe.newKeyInMutation, {})));
    out.oldInAction.push(await time(() => new Scrypt().hash("a practice password")));
    out.newInAction.push(await time(() => storedForm("a practice password", "ab".repeat(16))));
  }
  return out;
} });
