# Security policy

## Reporting a vulnerability

Please **do not open a public issue** for security problems.
Use GitHub's private report: **Security → Report a vulnerability** on
https://github.com/golsaysea/new-muse/security/advisories/new

We aim to acknowledge within 3 days and to ship a fix or mitigation for
confirmed high/critical issues as fast as possible, then credit the reporter
(unless you prefer otherwise).

## Supported versions

Only the current release published on https://golsaysea.github.io/new-muse/#download
receives fixes.

## Continuous checks

Every push, pull request and a weekly scheduled run execute the `Audit`
workflow: full test suite and type check, dependency vulnerability audit,
secret scanning over the whole history, and a live check of the public
website and API endpoints. A failed weekly run opens an issue automatically.

## Update integrity

Auto-update checking is off by default (`updateCheck: false`) for maximum privacy. When enabled, the app reads `https://golsaysea.github.io/new-muse/releases/latest.json` (a public static file, no personal data or telemetry sent) and only downloads
installers over HTTPS from that site. Before anything runs, the app checks the installer's size and SHA-256 against
that file and deletes any mismatch. The same SHA-256 is listed on the download page and in `CHANGELOG.md`, so you can
verify a manual download too:

```powershell
Get-FileHash .\muse4ai-setup-win-x64.exe -Algorithm SHA256
```

```sh
sha256sum muse4ai-linux-x64.tar.gz   # the experimental Linux build
```

## What stays on your computer

Employee profiles, tasks, backups, the library, API keys and the request log are files on your disk. Muse4AI has no
account of its own and sends no telemetry; the only request to its website is the version check above. Every agent
gets its own key or connection with one of three permissions (`read`, `generate`, `staff`), and a key that only
assigns tasks sees just the tasks it assigned. Give `staff` only to tools you trust as yourself.
