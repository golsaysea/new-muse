<div align="center">

# New-muse · Holiday Edition

### Local-first Muse AI workforce & agent bridge — isolated on your machine.

New-muse is a free, open-source, security-hardened desktop app (Holiday Edition, MIT) that turns each of your Muse accounts into a named AI employee with its own identity, memory and skills — and lets Claude, ChatGPT, Cursor or any MCP or REST agent brief and manage them.

[**Promo Site**](https://golsaysea.github.io/new-muse) ·
[**Download**](https://golsaysea.github.io/new-muse/#download) ·
[**Help Center**](https://golsaysea.github.io/new-muse/help.html) ·
[**For agents**](https://golsaysea.github.io/new-muse/#connect) ·
[Changelog](CHANGELOG.md) ·
[Tiếng Việt](docs/README-vi.md)

![license MIT](https://img.shields.io/badge/license-MIT-1B6B4B?style=flat-square)
![version 1.0.25 · Holiday Edition](https://img.shields.io/badge/version-1.0.25%20%C2%B7%20Holiday%20Edition-B4232C?style=flat-square)
![Windows 10 / 11](https://img.shields.io/badge/Windows-10%20%2F%2011-1B6B4B?style=flat-square)
![macOS arm64 + x64](https://img.shields.io/badge/macOS-arm64%20%2B%20x64-1B6B4B?style=flat-square)
![Linux x64 experimental](https://img.shields.io/badge/Linux%20x64-experimental-5F5A52?style=flat-square)

</div>

> New-muse is an independent open-source derivative of [Muse4AI](https://github.com/andrew-babo/muse4ai) (MIT), not affiliated with Meta or Muse. It runs locally on your own computer with zero telemetry and automatic GitHub Releases update checks verified by SHA-256. Following Muse's terms is your responsibility.

**1.0.25 + Firefox Companion -Y (`v1.15.0-y`):** Fixed Day/Night/System theme switching & live 1s cat eye-care countdown; **100% Full-Screen Mind-Map Canvas** by default with a draggable mobile-style **Floating Bubble** that pops open & collapses the Floating Workspace Panel (with merged Groups & Sessions directory), plus a collapsible **Game-Style Minimap** with click-and-drag radar navigation; alongside Cozy Life Helper (`Ctrl+9` Running Cat eye-care screensaver & Safe Scheduled Shutdown), Moon & Stars icons, Mind-Map Voice Notes & Google Docs/Sheets editors, Canva + Local Chrome Extension Manager, PureRef Moodboards, KeePass RAM autofill, and Firefox `-Y` bidirectional sync. Build from source in `desktop/`, or download installers & Firefox `-Y` under [GitHub Releases](https://github.com/golsaysea/new-muse/releases).

## One task, start to finish

You brief an employee by name, in plain words. The work becomes a task with a code such as `V-0012`; the employee answers with its own identity, memory and skills, and the answer and its files are saved with the task on your computer.

## Quick start

1. **Install.** Windows 10 / 11: run the installer or build from `desktop/` (unsigned builds show SmartScreen: **More info → Run anyway**). macOS (Apple Silicon & Intel): drag `New-muse.app` from the `.dmg` into **Applications** (unsigned builds: Control-click → **Open**, or `xattr -cr /Applications/New-muse.app`). Linux x64 (experimental): extract `.tar.gz` — see [our website guide](https://golsaysea.github.io/new-muse/#guide). Verify SHA-256 checksums before running.
2. **Add a Muse account.** Open **Accounts → Add account** and sign in to Muse in its isolated browser partition inside the window.
3. **Create an employee.** Open **Employees → Create employee**, pick that account and a handle such as `@scriptwriter`.
4. **Connect your agent.** Open **Settings → API & agent**. Point an MCP agent at the address below and approve it with the 6-digit pairing code shown in New-muse, or create a scoped API key (`msk_…`).

```json
{
  "mcpServers": {
    "new-muse": {
      "url": "http://127.0.0.1:47821/mcp"
    }
  }
}
```

5. **Assign the first task.**

```bash
# from a terminal or a script
new-muse login
new-muse assign scriptwriter "Write three opening lines for the launch video" --request-id launch-01 --wait
```

```text
# or in plain words, to an agent connected over MCP
Ask @scriptwriter for three opening lines for the launch video, wait for the answer, then show it to me with the task code.
```

## How it fits together

```text
  You ──▶ your agent (Claude · ChatGPT · Cursor · Codex · n8n · a script)
                 │   MCP · REST · CLI          asks in plain words
                 ▼
        ┌─────────────────────────────┐   profiles, tasks, backups, library,
        │  New-muse on your computer  │   keys and history stay on your disk
        └─────────────────────────────┘
           │            │            │      one employee ↔ one of your Muse accounts
     @scriptwriter   @designer   @researcher
           └────────────┴────────────┘
                 ▼
               Muse  (does the thinking, under each account's own limit)
```

Nothing is relayed through any author server, there is no cloud account, and auto-update checks default to off. New-muse talks to Muse directly from your computer using per-account isolated browser partitions and proxies, and stores local state in `%APPDATA%\New-muse` (Windows), `~/Library/Application Support/New-muse` (macOS), or `~/.config/New-muse` (Linux).

## Build it yourself

```bash
cd desktop            # Node.js 24, no native modules
npm ci --ignore-scripts
npm test
npm run build && npm start
npm run package:win   # Windows ZIP + installer inputs
npm run package:mac   # macOS Apple Silicon arm64 + Intel x64 DMGs (on macOS)
npm run package:linux # Linux x64 tar.gz (experimental)
```

## Christmas Website (GitHub Pages)

The `website/` folder contains our standalone Christmas-themed site (`index.html`, `styles.css`, `app.js`) with zero external assets or tracking, deployed automatically by `.github/workflows/pages.yml`.

## Community & Security

Bugs and ideas: [open an issue](https://github.com/golsaysea/new-muse/issues/new/choose). Security reports, privately: [SECURITY.md](SECURITY.md) · [CONTRIBUTING.md](CONTRIBUTING.md) · [Code of Conduct](CODE_OF_CONDUCT.md).

## License & Attribution

[MIT](LICENSE) © 2026 New-muse Contributors. Derived from [Muse4AI](https://github.com/andrew-babo/muse4ai) (MIT © 2026 Andrew Babo). Third-party notices: `desktop/LICENSES/`. “Meta” and “Muse” are trademarks of their owners.
