# Backups (Wrangler Portal D19)

## What runs
- **Every Sunday at 3:43 am (Oklahoma City),** `.github/workflows/backup.yml` exports the live database (every table, plus Convex file storage).
- The export is **encrypted with AES-256**, using a passphrase only Heston holds. It was replaced on **Dec 16, 2026** (every older copy re-locked, see below); Heston keeps it in his password manager and on paper. GitHub's secret `BACKUP_PASSPHRASE` holds the same value.
- It's uploaded to a **private Bunny storage zone** as `convex/prod/YYYY-MM-DD.zip.enc`, and the upload is checked by size.
- **Second home (Hardening H1, Dec 15):** the same encrypted file goes to **Dropbox**, into an app folder only the backups can see (Dropbox › Apps › Wrangler Portal Backups › `convex/prod/`), checked by size and by Dropbox's own fingerprint. The Bunny copy stays whatever happens there, and **nothing is cleared from either home until both hold the new copy.**
- **Every morning** a freshness check (GitHub › Actions › **Backup freshness check**) fails, and GitHub emails Heston, if either home has no copy, the newest copy in either is more than 8 days old, or the two homes' newest copies aren't the same file.
- **Deploy also takes one** just before every live deploy, and one can be run by hand (below). Copies are named by day, so a second one on the same day replaces that day's.
- The newest **12 copies** are kept in each home, counted as files, not weeks. With go-lives most days that reaches back only two to four weeks; in a quiet stretch (weekly copies only) about three months. Old copies are removed only when a new copy uploads, so if the backups stop running, nothing is removed either.
- **What's not in the export:** code (that's in Git), environment variables (keep them in the password manager) and scheduled jobs that haven't run yet.
- **Videos and stills are already on Bunny** and aren't part of this export.
- Convex's own dashboard backups still work as before: two at a time on the Starter plan, kept 7 days.

## Running one by hand
GitHub › Actions › **Weekly backup to Bunny** › Run workflow. Choose `dev` (practice) or `prod` (live). Run it from `main`: since Dec 26, 2026 the keys work only there, for practice copies too. For practice copies only, **keep** can be set lower to test the clean-up; live always keeps 12. Also for practice copies only, **session_test** sends the Dropbox copy in 1 MiB pieces, the way a copy over 140 MB goes, so that path is proven long before a live copy is that large; and **fault_test** uses a wrong Dropbox token for that one run, to prove a refused sign-in fails the run with the Bunny copy in place and nothing cleared.

## Setting up Dropbox (once)
1. dropbox.com/developers/apps › **Create app** › Scoped access › **App folder** › name it `Wrangler Portal Backups`.
2. Its **Permissions** tab: tick `files.metadata.read`, `files.content.read`, `files.content.write` › Submit. Nothing else.
3. Its **Settings** tab: copy the **App key**. The app secret isn't needed anywhere.
4. On the Mac: `bash scripts/backup/dropbox-connect.sh` (nothing to install; the App key is built in, and the token goes to the clipboard without being shown). Approve in the browser and paste the code back. With Node there is also `node scripts/backup/dropbox-connect.mjs`, which asks for the App key and prints the token.
5. In GitHub › Settings › Secrets and variables › Actions: the App key as the **variable** `DROPBOX_APP_KEY`, and the refresh token (on the clipboard after the helper; printed by the Node script) as the **secret** `DROPBOX_REFRESH_TOKEN`. If the Node script printed it, clear the terminal.
6. Until `DROPBOX_APP_KEY` is set, backups go to Bunny only, with a warning. Once it's set, a copy that doesn't reach Dropbox fails the run.
7. To cut Dropbox off at once: dropbox.com › Settings › Connected apps › remove **Wrangler Portal Backups**.

## Restoring
1. Download the copy from either home: the Bunny storage zone (Bunny dashboard › Storage › the zone › File manager), or Dropbox (Apps › Wrangler Portal Backups › `convex/prod/`, which also syncs to the Mac if Dropbox is installed there). Both hold the same file.
2. Decrypt it:
   ```
   openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 -in 2026-11-01.zip.enc -out backup.zip
   ```
   It asks for the passphrase. `-md sha256` matches the backups (it is OpenSSL's default; macOS's own `openssl` may not
   assume it). Then `unzip -t backup.zip` should end with "No errors detected".
3. **Practise first, on the drill backend, not on dev.** Dev is the preview's backend: a restore there replaces the preview's data. The restore drill (below) does the practice run safely; for a one-off by hand, import into the drill backend with its own key (`CONVEX_DEPLOY_KEY=<drill key> npx convex import backup.zip`) and empty it afterwards.
4. **Live: only on Heston's OK, and after a fresh Convex dashboard backup.** Run the same command with `--prod`.
   - `--replace-all` **replaces every table's data.** That's what a restore is.
   - Files in `_storage` are uploaded too.
5. **Accounts deleted since the copy was taken come back with it** (Delete my account, Dec 17). Before a live restore,
   save the login ids of the deletions since the copy's date (they stay on each finished deletion; no name or email):
   ```
   npx convex data accountDeletions --prod --limit 10000 --format jsonl > deletions.jsonl
   ```
   After the restore, delete them again (it skips any that aren't in the restored copy):
   ```
   npx convex run --prod accountDeletion:replay '{"userIds": ["<userId>", "..."]}'
   ```
   Use the `userId` of every line whose `at` is after the copy was taken.
6. **Old sign-ins and old two-step sign-in state come back with it too** (Dec 22): a replaced authenticator, used recovery
   codes and signed-in devices. After a live restore, empty these tables in the Convex dashboard: `authSessions`,
   `authRefreshTokens`, `stepDoors`, `secondSteps`. Everyone signs in again. Then anyone who changed or reset their
   second step since the copy was taken makes new recovery codes (or is reset again).

## The restore drill (Hardening H2, Dec 15)
Once a month (the 1st, early morning; from Dropbox in odd months and Bunny in even ones), and whenever it's run by hand
(GitHub › Actions › **Restore drill** › Run workflow, pick the home), the newest live copy is restored onto a backend that
exists only for this, then exported again and compared: **every table's record count and every stored file must match
the backup**. Tables with the same count but different records are named as a warning (`RESTORE_DRILL_STRICT_CONTENT` = `1`
as a repo variable makes that a failure too, once the first drills show none). The run's summary page records how long
decrypting, restoring and exporting took. The drill backend is then emptied and checked empty.

**It can't reach live or the preview.** Of the Convex keys it asks only for the drill backend's, runs only from `main`, refuses a
key for live or for any deployment in `CONVEX_PROTECTED_DEPLOYMENTS`, needs the deployment to carry `RESTORE_DRILL_OK`
set to its own name, and stops before restoring if the backend holds any data. Only a backend the run found empty is
emptied afterwards. Deploy refuses to ship if live ever carries `RESTORE_DRILL_OK`.

**Setting it up (once):**
1. Convex dashboard › Create project › `wrangler-restore-drill`. Deploy no code to it: with no code, nothing scheduled can run on the restored data.
2. Pick one deployment of that project for the drill: its production deployment, or its development one if the project has no production deployment yet. On it: Settings › Environment variables › add `RESTORE_DRILL_OK` = that deployment's name (the first part of its address, `<name>.convex.cloud`).
3. Settings › generate a deploy key **for that same deployment**. GitHub › Settings › Secrets and variables › Actions: secret `CONVEX_DRILL_DEPLOY_KEY` = the key; variable `CONVEX_DRILL_DEPLOYMENT` = the deployment's name; variable `CONVEX_PROTECTED_DEPLOYMENTS` = the preview's dev deployment name (comma-separated if more).
4. Run it by hand once from each home. Record the result below.

**If it fails:** the run's summary says which check failed (names and counts only). "Already holds data" means a past drill
didn't finish: clear the drill backend by hand (Data: clear each table; Files: select all, delete) and run it again.

**While it runs** the drill backend holds a full live copy, including vendors' W-9s, reachable only through Heston's Convex
login. It's emptied at the end of the run.

**Last drill:** Dec 16, 2026 · Dropbox (run 49851488558) and Bunny (run 49852481526) · 145 tables · 4,338 records · 65 stored files · fetch 2 s, decrypt 1 s, restore 50 s, compare 4 s, empty 7 s.

## Changing the passphrase: re-lock every copy (Dec 16, 2026)
Nobody held a copy of the first `BACKUP_PASSPHRASE`, so Heston chose a new one he keeps, with every old copy re-locked
(`.github/workflows/backup-relock.yml`, run by hand from `main`; the work is in `scripts/backup/relock.sh`).
1. Heston makes a new passphrase in his password manager (32+ random characters), saves it, and adds it in GitHub as a
   new secret `BACKUP_PASSPHRASE_NEW` (Settings › Environments › `production-checks`, where `BACKUP_PASSPHRASE` is). `BACKUP_PASSPHRASE` stays as it is.
2. Run **Re-lock backups with the new passphrase** with *dry run* ticked. It lists every copy in both homes as
   "would re-lock" or "already new", replaces nothing, and uploads one proof copy (the newest practice copy, locked
   with the new passphrase) to Dropbox › Apps › Wrangler Portal Backups › convex › relock-proof.
3. Heston downloads the proof and opens it on his Mac with his saved passphrase (the openssl line under Restoring, then
   `unzip -t`). This proves what he saved is what GitHub holds.
4. Run it again with *dry run* off and *I opened the proof copy* ticked. It first checks the proof copy is still in
   Dropbox and opens with the new passphrase (so the secret can't have changed since step 3); without that it replaces
   nothing. Each copy is then re-locked, uploaded over the same name one home at a time, downloaded again, compared
   byte for byte and opened with the new passphrase. If that check fails, the original is put back and the run fails.
   A copy that opens with neither passphrase is left as it is and fails the run. Rerunning is safe: copies already
   re-locked are skipped. At the end, with nothing failed, the proof folder is removed.
5. Straight away, with nothing merged to `main` and no backup run in between (either would make a copy with the old passphrase; the weekly one starts Sundays 3:43 am): Heston
   pastes the new passphrase into `BACKUP_PASSPHRASE` (Update) and deletes `BACKUP_PASSPHRASE_NEW`.
6. Run it once more with *dry run* ticked: with no `BACKUP_PASSPHRASE_NEW` it only checks that every copy opens with
   `BACKUP_PASSPHRASE` ("opens"). Then a Restore drill from Dropbox.

**Done Dec 16, 2026:** dry run 49862990175 (16 copies), real run 49873015841, Heston swapped `BACKUP_PASSPHRASE` and
deleted `BACKUP_PASSPHRASE_NEW`; check run 49883995774: all 16 copies in both homes open with `BACKUP_PASSPHRASE`.

## After restoring a live copy onto dev: clear the W-9s (required)
A live backup holds vendors' real W-9s (tax forms with names, addresses and tax ID numbers). Restored onto dev, they would show on the preview, which is less protected than live. So, every time a live copy goes onto dev, before anyone opens the preview:
1. **Once only:** in the Convex dashboard, open the **development** deployment › Settings › Environment variables and add `W9_STRIP_OK` with that deployment's own name as the value (the first part of its address, `<name>.convex.cloud`). **Never add it to live:** Deploy refuses to ship while live has it.
2. GitHub › Actions › **Convex dev (practice runs)** › Run workflow. Pick the branch that's on the preview (so dev keeps the preview's backend; picking `main` puts live's code on dev). Set `fn` = `migrations:stripW9s`; the workflow fills in the deployment's name.
3. The run first passes the tests and deploys that branch's backend to dev, then clears every vendor's W-9, plus W-9 files no vendor points at any more (for example ones a business deletion was holding). It prints both counts.
4. **If the run fails** (for example the restored data doesn't fit the branch's backend), the W-9s are still on dev: don't open the preview until a run succeeds.
5. The script refuses to run unless both the name it's given and `W9_STRIP_OK` match the deployment it's on, so it can't clear live's W-9s.
6. Delete the decrypted `backup.zip` from step 2 of Restoring once the import is done.

## How long a W-9 stays after it's deleted
**On live:**
- A vendor uploading a new W-9 removes the old one at once.
- A business that deletes its data: nothing goes for the 60-day wait (it can still cancel), then its vendors' W-9 files are kept **30 more days** with its safety-net export, then deleted.
- There's no button for a business to remove a vendor's W-9 on its own; archiving a vendor keeps it.

**In copies, after it's gone from live:**
- **Weekly and pre-deploy backups (Bunny and Dropbox, `convex/prod/`):** until the last copy taken before it went is pruned: as above, two to four weeks when go-lives are frequent, up to about three months in a quiet stretch, and longer if backups stop running.
- **Dev backups (Bunny and Dropbox, `convex/dev/`):** taken only by hand, so they're pruned only when another dev backup runs. A dev copy taken while dev held a live restore keeps its W-9s until then.
- **Dropbox's own deleted-files history:** Dropbox keeps deleted files restorable for 30 days or more, depending on the plan, so a pruned copy can be recovered there for that long. Removing a W-9 sooner means also deleting the copy permanently in Dropbox (Deleted files › Permanently delete).
- **The Mac, if Dropbox syncs there:** follows Dropbox (removed when Dropbox removes it).
- **The drill backend:** only during a drill run (minutes), then emptied. If a run can't empty it, the next drill refuses to start until it's cleared by hand.
- **The dev deployment itself:** after a live restore, until `migrations:stripW9s` runs (above).
- **Convex's own dashboard backups:** up to 7 days.
- **`convex export` copies kept in Dropbox before data changes (CLAUDE.md rule 7):** not covered by any pruning here. Whether they include stored files and how long they're kept is Heston's to decide.

**A deleted portal account (Delete my account):** gone from live at once; in the copies above for the same time (two to
four weeks, up to about three months, longer if backups stop). A restore brings it back unless step 5 of Restoring is done.

**If someone asks for their W-9 to be gone sooner:**
1. Make sure it's gone from live first (they upload a replacement, or the business's deletion has finished).
2. Run a fresh backup of live by hand and check it uploaded.
3. Only then delete the older copies that still hold it, from **both homes**: the Bunny storage zone and Dropbox (`convex/prod/` and `convex/dev/`), then permanently delete them from Dropbox's deleted files. Never delete every copy: the fresh one from step 2 is your restore point.
