## What changes for the user

<!-- One or two sentences: what someone using Muse4AI sees or can do differently. -->

## How it is tested

<!-- The test that fails without this change, plus any manual check — say whether on Windows, on Linux or on both. -->

## Checklist

- [ ] `npm test` and `npm run typecheck` pass in `desktop/`
- [ ] New Vietnamese UI text has an English entry (`desktop/src/shared/i18n/catalog/`)
- [ ] Rules live in `desktop/src/shared` with a unit test; Muse selectors stay in the one adapter module
- [ ] Generated files (`CHANGELOG.md`, guide screenshots, README pictures) were not edited by hand
- [ ] No keys, tokens, cookies, real accounts or personal data in code, tests, logs or screenshots
