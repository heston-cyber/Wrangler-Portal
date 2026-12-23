"use node";
// Q2 (Heston, Nov 17): Face ID or the phone's passcode hands the phone back (a passkey on the owner's device). Adding one
// needs the owner signed in and not handed over; unlocking needs this sign-in's own lock (handBack.ts). The checks run
// here (Node) with @simplewebauthn/server; every read and write goes through handBack.ts with the caller's sign-in.
import { placeArg } from "./lib/functions";
import { quietly } from "./lib/signInLog";
import { action as rawAction } from "./_generated/server";
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";
import { isoBase64URL, isoUint8Array } from "@simplewebauthn/server/helpers";
import { SITE } from "./lib/site";

// About the person's login, not a business (MT4 review): someone whose device is in a paused business still signs in with
// their passkey. So these are plain actions, and the page's place is taken and not used.
const placed = <A extends Record<string, unknown>>(args: A) => ({ ...args, ...placeArg });

/** Where the portal runs (SITE_URL: the live site, or the preview's own) and local development only. The passkey
 *  belongs to the site's parent domain, so one works on the live site and the preview alike. */
function site(origin: string) {
  // Review L6: local development's addresses only where it's switched on; the passkey's domain can be set (RP_ID).
  const ok = [new URL(SITE()).origin, ...(process.env.PASSKEY_LOCALHOST === "1" ? ["http://localhost:5173", "http://localhost:5199"] : [])];
  if (!ok.includes(origin)) throw new ConvexError("Passkeys work on the portal's own address.");
  const host = new URL(origin).hostname;
  return { origin, rpID: host === "localhost" ? "localhost" : process.env.RP_ID || host.split(".").slice(-2).join(".") };
}
type Key = { id: string; publicKey: string; counter: number; transports?: string[] };
/** The answer a device gave to a challenge, checked against the person's keys: which key, and its new counter. Else null. */
async function checked(keys: Key[], response: any, challenge: string, at: { origin: string; rpID: string }) {
  const key = keys.find((k) => k.id === response?.id);
  if (!key) return null;
  try {
    const out = await verifyAuthenticationResponse({
      response, expectedChallenge: challenge, expectedOrigin: at.origin, expectedRPID: at.rpID, requireUserVerification: true,
      credential: { id: key.id, publicKey: isoBase64URL.toBuffer(key.publicKey), counter: key.counter, transports: key.transports },
    });
    return out.verified ? { id: key.id, counter: out.authenticationInfo.newCounter } : null;
  } catch { return null; }
}
/** The kinds of key a new passkey may use (EdDSA, ES256, RS256), as they were before version 14: its own default also
 *  offers post-quantum keys wherever the server can check them, and a later server that can't would refuse them. */
const ALGORITHMS = [-8, -7, -257];

export const registerOptions = rawAction({
  args: placed({ origin: v.string(), step: v.optional(v.boolean()) }), // step: it's to be a second step, not only to hand a phone back
  handler: async (ctx, a) => {
    const forStep = a.step ? { step: true } : {};
    const me = await ctx.runQuery(internal.handBack.forRegister, forStep); // who's asking first, then where from
    const { rpID } = site(a.origin);
    const opts = await generateRegistrationOptions({
      rpName: "Wrangler Portal", rpID, userID: isoUint8Array.fromUTF8String(me.userId), userName: me.email, userDisplayName: me.name,
      attestationType: "none", supportedAlgorithmIDs: ALGORITHMS,
      excludeCredentials: me.have.map((k) => ({ id: k.id, transports: k.transports })),
      authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "preferred", userVerification: "required" },
    });
    await ctx.runMutation(internal.handBack.saveChallenge, { value: opts.challenge, ...forStep });
    return opts;
  },
});

export const register = rawAction({
  args: placed({ origin: v.string(), response: v.any(), device: v.string() }),
  handler: async (ctx, a) => {
    const challenge = await ctx.runMutation(internal.handBack.takeChallenge, {});
    const { origin, rpID } = site(a.origin);
    if (!challenge) throw new ConvexError("That took too long. Try again.");
    let out;
    try { out = await verifyRegistrationResponse({ response: a.response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true, supportedAlgorithmIDs: ALGORITHMS }); }
    catch { throw new ConvexError("That passkey didn't check out. Try again."); }
    if (!out.verified || !out.registrationInfo) throw new ConvexError("That passkey didn't check out. Try again.");
    const { credential } = out.registrationInfo;
    await ctx.runMutation(internal.handBack.addPasskey, {
      id: credential.id, publicKey: isoBase64URL.fromBuffer(credential.publicKey), counter: credential.counter,
      ...(Array.isArray(a.response?.response?.transports) ? { transports: (a.response.response.transports as unknown[]).filter((x): x is string => typeof x === "string") } : {}),
      device: String(a.device ?? "This device"),
    });
    return { ok: true as const };
  },
});

export const unlockOptions = rawAction({
  args: placed({ origin: v.string() }),
  handler: async (ctx, a) => {
    const keys = await ctx.runQuery(internal.handBack.lockKeys, {});
    const { rpID } = site(a.origin);
    if (!keys.length) throw new ConvexError("No passkey yet: use your PIN.");
    const opts = await generateAuthenticationOptions({ rpID, userVerification: "required", allowCredentials: keys.map((k) => ({ id: k.id, transports: k.transports })) });
    await ctx.runMutation(internal.handBack.lockChallenge, { value: opts.challenge });
    return opts;
  },
});

/** A second step with a passkey (secondStep.ts): the challenge, then the answer. */
export const stepOptions = rawAction({
  args: placed({ origin: v.string() }),
  handler: async (ctx, a) => {
    const keys = await ctx.runQuery(internal.secondStep.keys, {});
    const { rpID } = site(a.origin);
    if (!keys.length) throw new ConvexError("Face ID isn't set up for this yet.");
    const opts = await generateAuthenticationOptions({ rpID, userVerification: "required", allowCredentials: keys.map((k) => ({ id: k.id, transports: k.transports })) });
    await ctx.runMutation(internal.secondStep.saveChallenge, { value: opts.challenge });
    return opts;
  },
});
export const step = rawAction({
  args: placed({ origin: v.string(), response: v.any() }),
  handler: async (ctx, a): Promise<{ ok: boolean }> => {
    const keys = await ctx.runQuery(internal.secondStep.keys, {}), challenge = await ctx.runMutation(internal.secondStep.takeChallenge, {});
    const at = site(a.origin);
    if (!challenge) throw new ConvexError("That took too long. Try again.");
    const ok = await checked(keys, a.response, challenge, at);
    if (ok) await ctx.runMutation(internal.secondStep.byPasskey, ok);
    else await quietly("a wrong passkey", () => ctx.runMutation(internal.signInLog.wrongPasskey, {}));
    return { ok: !!ok };
  },
});

export const unlock = rawAction({
  args: placed({ origin: v.string(), response: v.any() }),
  handler: async (ctx, a): Promise<{ ok: boolean }> => {
    const keys = await ctx.runQuery(internal.handBack.lockKeys, {});
    const { origin, rpID } = site(a.origin);
    const challenge = await ctx.runMutation(internal.handBack.takeLockChallenge, {});
    if (!challenge) throw new ConvexError("That took too long. Try again.");
    const ok = await checked(keys, a.response, challenge, { origin, rpID });
    if (ok) await ctx.runMutation(internal.handBack.unlockedByPasskey, ok);
    return { ok: !!ok };
  },
});
