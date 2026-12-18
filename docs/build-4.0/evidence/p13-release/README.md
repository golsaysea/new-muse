# Build 4.0 — P13: release checks of 2.1.0-beta.1

Everything below was observed on the files that are offered for download. Raw logs of the real-Muse run are kept
privately (they name test files inside the two test accounts); this page is their summary.

## The files

Built by the public repository's workflow, run #46 (47722116095), branch `build-4.0`, commit `9003dd8664`
(= private revision `3c0824da`). Each file equals its own `.sha256` and GitHub's artifact digest.

| File | Bytes | SHA-256 |
|---|---|---|
| `Muse4AI-2.1.0-beta.1-Setup-win-x64.exe` | 174 920 148 | `939939A16E0E8AD03322727FF572160E31C17C6A0B6AF6B8B7A05BE22080C109` |
| `Muse4AI-2.1.0-beta.1-win-x64.zip` | 172 483 472 | `7C56E979A5DDFD507F1DB705A8863832393464063F1EEB1533FBED1CBFAFC0A5` |
| `Muse4AI-2.1.0-beta.1-linux-x64.tar.gz` | 137 998 343 | `c17e7a694efb2299443391b2f1b706979075985fc1efc907e8d4ab569641f863` |

The same workflow started the Linux archive in a bare Ubuntu root: as root 63/63 checks, as an ordinary user 69/69.
The EXE and the tar.gz on the website's file store were downloaded back from `https://muse4ai.andrewbabo.com`:
same size, same SHA-256 (07/12/2026 01:26 UTC).

## Automated checks on the released source

- Desktop: `npx vitest run` 80 files passed / 3 skipped, 1 228 tests passed / 6 skipped; `tsc --noEmit` 0 lines — at
  `3c0824da` (07/12 00:07 UTC) and again at `f9e74615`, the revision with the release entry (01:47 UTC, `unit-f9e74615.txt`).
- Website: `bunx vitest run` 7 files, 62 tests passed at `f9e74615` (release list, changelog, `/releases/latest.json`,
  llms.txt, Linux archive entry).
- Built app end to end with the stand-in for Muse: 477 checks, all passed — `../p11-e2e/README.md`.

## Windows: install over a real 2.0.0-beta.35, then real Muse (two test accounts)

Machine: the project's Windows test server. The Setup EXE was run over the standard install, the way a user updates.

- First install of 2.1.0-beta.1 (06/12 09:26 UTC, an earlier build of the same store code): the real version-7 store
  was upgraded to version 8, the app made its own backup `before-v8-from-v7-…sqlite` first, accounts, queue and
  library were kept, beta.35 stayed on disk for the installer's rollback. The store and migration files did not
  change between that build and the released one.
- Released build (run #46) installed 07/12 00:36 UTC over it: installer exit 0 after 32 s, health ok, store version 8.
  Before each install the data folder was copied aside and the copy's store hash compared with the source.

Real-Muse run `m4-r46`, 07/12 00:37–01:22 UTC, through the app's REST API with a key that holds the staff permission
(granted on the consent page in a real Chromium, where the staff box is separate and unticked by default):

| Step | What was observed |
|---|---|
| First backup after ~7 idle hours | account A 53.8 s (30 files), account B 17.0 s (25 files); no file of either profile changed |
| Create an employee from account A | 201 in 19 s; 30 files, hash by hash the account's own; first backup “Nhận từ tài khoản”; nothing was written to Muse |
| Profile bytes | 10 files written (Vietnamese + emoji, CRLF, empty, all 256 byte values, a file 3 folders deep, IDENTITY, SOUL) and read back: every hash equal, listed and raw |
| Task + follow-up | task done in 11.8 s with the identity code; follow-up answered in the same conversation |
| Export | ZIP 229 503 B, 39 entries, every file's hash equal, no account name in the manifest; the signed link was opened without a key |
| Switch A → B, “Load on top” | 190 s; 33 written, 0 deleted, 3 matched, 6 of the target's own files kept (both planted ones among them); files outside the profile untouched; SOUL is the employee's |
| Ask on B | identity code answered from B; the old task's follow-up ran on B in a new conversation, and the answer is marked as such |
| Switch back B → A | 90 s (a first try was refused with `employee_busy` while the app's own backup ran — correct) |
| Switch A → B, “Clean, then load” | 96 s; 16 written, 2 deleted (exactly the two planted files), 26 matched; nothing of the target's own left in the profile's scope; outside untouched |
| Switch history | read over the API: mode, from → to, reason, files written / deleted / matched, result |
| Several tasks at once, account limit 10 | 5 → 5 done; 10 → 10 done; 20 → 20 done, never more than 10 running, the rest queued and started in the order given; no answer in the wrong task |
| Several tasks at once, account limit 20 | 20 given within 1.5 s → 20 running at once, 20 done in 31 s, none mixed. 40 given within 2 s → 8 refused by the API's own rate limit (429, retryable), 32 accepted: 20 running, 12 queued, 32 done |
| Put back | both accounts restored from the backups taken before the run and read back: identical to before (A 30 files, B 25); the run's employee deleted; the account limit returned to 10 |

Measured maximum: one employee ran 20 tasks at the same time on one Muse account — the highest value the app allows
for an account. Nothing above 20 was tried.

What this run does not show: two employees on two accounts under load at the same time (covered by automated tests
only), accounts other than the two test accounts, and Linux against the real Muse.

## The published website (AC-REL-03)

Published 07/12/2026 02:05 UTC; everything below was read from `https://muse4ai.andrewbabo.com` afterwards (02:05–02:09 UTC).

- `/releases/latest.json` announces 2.1.0-beta.1, 174 920 148 bytes, SHA-256 `939939A1…2080C109`. The file at the
  address it gives was downloaded: HTTP 200, same size, same SHA-256 — it is run #46's Setup EXE.
- The Linux archive linked on the download page was downloaded: 137 998 343 bytes, SHA-256 `c17e7a69…9641f863` — run #46's.
- In a real browser on the published site: the six new guide articles (`employees`, `tasks-and-codes`,
  `switch-account`, `cli`, `install-linux`, `employee-api`) open in English and in Vietnamese with their titles, each
  has its Markdown copy, and all are in the guide index, the sitemap and llms.txt — 12 of 12 pages
  (`live-guides-20261207.txt`). The download page in both languages at 1280 and 390 px shows the Linux block with its
  “Experimental” badge, size, SHA-256 and guide link, and does not scroll sideways; the changelog shows 2.1.0-beta.1
  (`live-download-20261207.txt`).

Run it again: `BASE=https://muse4ai.andrewbabo.com python3 web-check/live_guides_check.py` and
`BASE=https://muse4ai.andrewbabo.com python3 web-check/dl_linux_check.py` (Python 3 with Playwright's Chromium).

## Real images and videos on the installed release (after publishing)

Run `m4-ep2`, 07/12/2026 02:54–03:17 UTC, on the same Windows install (2.1.0-beta.1, run #46's Setup EXE), through the
REST API with an OAuth credential (read, generate, staff) and the two test accounts, called A and B here.

- Two reference pictures uploaded (`POST /v1/references`, JPEG 1248×704): 201 each, and the SHA-256 the app states
  equals the file that was sent.
- Images: 7 of 7 succeeded, 2048×1152 WebP, 39–62 s each. Six were made from the two uploaded references
  (`reference_ids`), one from another job's image (`reference_asset_id`). The six were queued within 10 s and ran at
  the same time, three on each account.
- Videos from those images (`reference_asset_id`): 9 of 9 succeeded, 1248×704 H.264 at 24 fps, 10.0 s, each with its
  own sound track (AAC, mono, 24 kHz), 50–90 s each. Six were queued within 10 s and ran at the same time, three on
  each account.
- Every output was fetched through its signed link, with no key: HTTP 200, the right content type, the byte count and
  the SHA-256 the job states — 16 of 16.
- `GET /v1/assets/{id}/content` gave the same file with the token and 401 without it.
- Read back afterwards: all 16 jobs `succeeded`, 0 unfinished jobs for the key. The last job on each account
  succeeded (B 03:08, A 03:10); the accounts' own state was not read again after that.
- The credential was then revoked (`POST /oauth/revoke`, 03:17 UTC): the same access token answered 401 and a refresh
  answered 400 `invalid_grant`. The credential file was deleted.

Nine videos for seven scenes: the first video of scene 5 put five framed pictures on the wall where the prompt asked
for three. That is the model reading a prompt loosely, not an app error; two more were made with a stricter prompt
and the second is the one used.

The clips were cut into “Muse4AI Friends, episode 2 — The Little Backpack” (65.4 s, 1248×704, 31 211 016 bytes,
SHA-256 `799cec30…`, kept in the owner's files, not in this repository). Picture and sound are only what Muse made;
the title, the cross-fades, the closing line and the levelling of loudness were added with ffmpeg. Measured on the
finished file: −14.6 LUFS integrated, true peak −1.5 dBTP, sound from 0 to 63.4 s (the last 2 s under the closing line
are silent), and a speech-to-text pass over the sound found no words. The sound was checked by measurement only;
nobody has listened to it yet.

Still on the test machine: these 16 jobs with their files in the app's library, the 2 reference files, and the
approved app entry of this run, now without a live token. The API has no route that deletes them.

Files: `ep2/jobs.json` (every job), `ep2/cut-report.json` (how the film was cut and levelled), `ep2/sheet.jpg`
(14 frames of the film).

## Found during release testing and fixed before this build

- Accounts paused themselves with “3 errors in 15 minutes” when Muse reported a usable machine as `UNKNOWN`.
- A first backup after a long idle time could take over 100 s because the first connection waited out its time.
- A hidden Muse page that failed to load while the app started was never replaced, so that account stayed
  disconnected until the app was restarted.

Each has a unit test that fails under the old behaviour; the cold-start numbers above are from the fixed build.
