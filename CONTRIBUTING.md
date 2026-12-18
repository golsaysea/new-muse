# Contributing to New-muse

Thanks for helping. New-muse is a desktop app (MIT; Windows, plus an experimental Linux build) that turns each of your
own signed-in Muse accounts into a named AI employee and lets AI agents brief them over MCP, REST or the `new-muse`
command line. Bug reports, translations, guide fixes and code are all welcome.

> Tiếng Việt: bạn cứ viết issue hoặc PR bằng tiếng Việt — người duy trì đọc được cả hai thứ tiếng.

## Before you start

- **Security problems:** never open a public issue. Follow [SECURITY.md](SECURITY.md).
- **Never paste secrets.** API keys (`msk_…`), OAuth tokens, cookies, proxy passwords, e-mail addresses or phone
  numbers do not belong in issues, logs, screenshots or test fixtures. The diagnostics ZIP from
  *Settings › Diagnostics* already leaves prompts, answers and Muse IDs out — still read it before you attach it.
- New-muse is an independent, non-commercial research project and is not affiliated with Meta. Test only with Muse
  accounts that are yours, and do not send real messages from accounts you do not own.

## Repository layout

| Folder | What it is |
| --- | --- |
| `desktop/` | The Electron app — its own package (`package.json`, lockfile, tests). Read `desktop/AGENTS.md` first. |
| `content/` | The guide, agent list, use cases and release notes, shared by the app and the website. Edit content here only. |
| `agent-kit/` | The New-muse Agent Skill (Markdown) that agents install. |
| `docs/` | Build documents. In each `docs/build-<version>/`, `spec.md` is the only source of rules and AC-IDs. |
| `docs/assets/2.0/` | The pictures the README uses, with an index of every file, its size and its source. |

## Develop

Node.js 24 is used in CI. The app has no native modules, so it builds and tests on Linux, macOS or Windows.

```sh
cd desktop
npm ci
npm test            # vitest, 1,243 tests, plain Node (no Electron needed)
npm run typecheck   # tsc --noEmit
npm start           # build first: npm run build
npm run package:win   # Windows ZIP (works from Linux); package:setup adds the EXE (needs Inno Setup)
npm run package:linux # Linux x64 tar.gz (experimental)
```

## Rules the tests enforce

- **Every rule has a test.** Domain rules (scheduler, state machines, parsers, validators) are pure TypeScript in
  `desktop/src/shared` with no Electron imports, so they are unit-tested in plain Node.
- **Bilingual UI.** Source strings are Vietnamese; every one needs an English entry in
  `desktop/src/shared/i18n/catalog/` (`test/i18n-catalog.test.ts` lists missing keys).
- **One place per concern.** Muse selectors, URLs and prompt templates live in one adapter module; the product name
  lives only in `desktop/src/shared/brand.ts`.
- **Generated files.** `CHANGELOG.md` is written from the release list in `content/site.ts`
  (`desktop/test/changelog.test.ts` compares the two); guide screenshots, sample media, share images and the README
  pictures come from generators kept with the website, outside this repository. Do not edit them by hand — change
  the source in `content/`, or open an issue and the maintainer regenerates them.

## Pull requests

1. Keep a PR to one change, with a test that fails without it.
2. Run `npm test` and `npm run typecheck` in `desktop/`.
3. Describe what a user sees differently, and say whether you checked it on Windows, on Linux or on both.
   Screenshots must not show real accounts, keys or personal data.
4. The `Audit` workflow (tests, type check, dependency audit, secret scan, live endpoint checks) must be green.

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE) and that you follow the
[Code of Conduct](CODE_OF_CONDUCT.md).
