# Build 4.0 — P11: the built app end to end (fake Muse)

What ran: the packaged app's own main process and renderer, started from the build, against the local stand-in for
Muse (scripts in `desktop/e2e/`), through the window, REST and MCP (official MCP SDK). No real Muse account is involved here;
the real-Muse run is summarised in `../p13-release/README.md`.

Revision: `3c0824da` (the release candidate; the desktop package did not change after it). 07/12/2026 00:13–00:22 UTC.

| Suite | Checks | Result | File |
|---|---|---|---|
| api-docs (agent skill examples, guide tables: MCP, REST) | 30 | 30 passed | `api-docs.json` |
| api-main (REST + MCP: employees, tasks, scopes, OAuth consent, CLI, the A–Z chain twice) | 180 | 180 passed | `api-main.json` |
| api-accounts (a task stays on its employee's account; account removed, employee detached) | 29 | 29 passed | `api-accounts.json` |
| ui (Employees screens, swap dialog, task board, notifications, both languages) | 174 | 174 passed | `ui.json` |
| guide (in-app Guide + website guide, EN and VI) | 64 | 64 passed | `guide.json` |

Checks per acceptance criterion (the id is the first word of each check's text):
API-01 35 · API-02 12 · API-03 6 · API-04 14 · API-05 1 · API-06 27 · API-07 1 · API-08 57 · DOC-01 64 · DOC-02 26 ·
EMP-06 5 · ROT-03 5 · SWP-08 4 · SWP-11 7 · TSK-03 13 · TSK-04 16 · TSK-06 3 · TSK-07 1 · TSK-08 2 · TSK-11 6 ·
TSK-12 4 · UI-01 8 · UI-02 18 · UI-03 23 · UI-04 7 · UI-05 21 · UI-06 3 · UI-07 16 — all passed.

Run it again (Linux with Python 3 + Playwright's Chromium and an X display such as Xvfb; from `desktop/` after
`npm ci && npm run build`; each suite writes `results.json` into `$WORK`):

```
WORK=/tmp/e2e/api-docs     PHASES=docs-mcp,docs-rest,docs-guide python3 e2e/staff_api_e2e.py
WORK=/tmp/e2e/api-main     PHASES=main                          python3 e2e/staff_api_e2e.py
WORK=/tmp/e2e/api-accounts PHASES=accounts                      python3 e2e/staff_api_e2e.py
WORK=/tmp/e2e/ui           OUT=/tmp/e2e/img-ui                  python3 e2e/employees_ui_e2e.py
WORK=/tmp/e2e/guide        OUT=/tmp/e2e/img-guide               python3 e2e/staff_guide_e2e.py
```

`final-status.txt` is the runner's own one-line result per suite with the revision and the time.
