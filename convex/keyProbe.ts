// Practice deployment only, never merged: how long the new password check takes on the real servers.
import { anyApi, internalActionGeneric as internalAction, internalMutationGeneric as internalMutation } from "convex/server";
import { passwordCrypto } from "./lib/passwordKey";

export const both = internalMutation({ args: {}, handler: async () => { const h = await passwordCrypto.hashSecret("a practice password"); return [await passwordCrypto.verifySecret("a practice password", h), await passwordCrypto.verifySecret("another", h)]; } });
export const selfTest = internalAction({ args: {}, handler: async (ctx) => {
  const out: string[] = [];
  for (let i = 0; i < 6; i++) { const at = Date.now(); let r: unknown; try { r = await ctx.runMutation(anyApi.keyProbe.both, {}); } catch (e) { r = String((e as Error).message).slice(0, 120); } out.push(`${Date.now() - at} ms for three keys: ${JSON.stringify(r)}`); }
  return { hashWasmInMutation: out };
} });
