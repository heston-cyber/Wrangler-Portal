#!/usr/bin/env node
// Hardening H1 (Dec 15): run ONCE on Heston's Mac to connect the backups to Dropbox. Never in CI, never in a chat.
//
//   node scripts/backup/dropbox-connect.mjs
//
// Before running: dropbox.com/developers/apps › Create app › Scoped access › App folder › name "Wrangler Portal
// Backups". On its Permissions tab tick files.metadata.read, files.content.read, files.content.write, then Submit.
// On its Settings tab, copy the App key (not the secret: this uses PKCE, so no app secret is needed anywhere).
//
// It prints a Dropbox link; you approve in the browser and paste the code back. It then prints a refresh token:
// paste it into GitHub › Settings › Secrets and variables › Actions › New repository secret DROPBOX_REFRESH_TOKEN,
// and the App key into the Variables tab as DROPBOX_APP_KEY. Then clear the terminal (Cmd-K).
import { createInterface } from "node:readline/promises";
import { webcrypto as crypto } from "node:crypto";
import { execFile } from "node:child_process";

const b64url = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const rl = createInterface({ input: process.stdin, output: process.stdout });

const key = (await rl.question("Dropbox App key: ")).trim();
if (!/^[a-z0-9]{8,32}$/i.test(key)) { console.error("That doesn't look like an App key."); process.exit(1); }

const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
const url = `https://www.dropbox.com/oauth2/authorize?${new URLSearchParams({
  client_id: key, response_type: "code", token_access_type: "offline",
  code_challenge: challenge, code_challenge_method: "S256",
})}`;
console.log(`\nOpen this link, sign in to Dropbox, press Allow, and copy the code it shows:\n\n${url}\n`);
if (process.platform === "darwin") execFile("open", [url], () => {});

const code = (await rl.question("Code from Dropbox: ")).trim();
rl.close();
const r = await fetch("https://api.dropbox.com/oauth2/token", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: key, code_verifier: verifier }),
});
const j = await r.json().catch(() => ({}));
if (!r.ok || !j.refresh_token) { console.error(`Dropbox refused (HTTP ${r.status}: ${j.error_description || j.error || "no detail"}). Start again.`); process.exit(1); }

// Prove it works and that it sees only its own folder.
const l = await fetch("https://api.dropboxapi.com/2/files/list_folder", {
  method: "POST",
  headers: { authorization: `Bearer ${j.access_token}`, "content-type": "application/json" },
  body: JSON.stringify({ path: "" }),
});
const lj = await l.json().catch(() => ({}));
if (!l.ok) { console.error(`Connected, but listing failed (HTTP ${l.status}). Check the Permissions tab, then start again.`); process.exit(1); }
console.log(`\nConnected. The app's folder holds: ${(lj.entries ?? []).map((e) => e.name).join(", ") || "nothing yet"}`);
console.log(`Scopes granted: ${j.scope ?? "(not reported)"}`);
console.log("\nPaste these into GitHub (Settings › Secrets and variables › Actions):");
console.log(`  Variables tab › DROPBOX_APP_KEY = ${key}`);
console.log(`  Secrets tab   › DROPBOX_REFRESH_TOKEN = ${j.refresh_token}`);
console.log("\nThen clear this window (Cmd-K). The token is not saved anywhere else.");
