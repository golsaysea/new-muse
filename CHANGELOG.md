# Changelog

All notable changes to New-muse, newest first. Downloads and notes:
[golsaysea.github.io/new-muse/#download](https://golsaysea.github.io/new-muse/#download).

<!-- Generated from content/site.ts (RELEASES) by `bun scripts/changelog.ts`. Edit the release notes there, not here. -->

## 1.0.25 — 2026-12-30

- Fix Day / Night / Follow-System theme switching by adding themeMode to the settings.set IPC schema allowlist (and fix live 1-second sidebar cat eye-care countdown push in the renderer event bus); redesign Mind-Map Studio to default to a 100% Full-Screen Node Canvas with a draggable mobile-style Floating Bubble on the right edge that pops open and collapses a Floating Workspace Overlay Panel (keeping the full-screen canvas intact underneath); remove the redundant Classic Tree and standalone List View layout modes while merging the Groups & Sessions directory directly inside the floating chat drawer; and add an interactive Game-Style Collapsible Minimap in the bottom-right canvas corner with color-coded node blocks, live camera viewport frame, click-and-drag instant navigation, 1-click Fit All, and Show/Hide persistence.

## 1.0.24 — 2026-12-30

- Add a cozy Life Helper hub (Ctrl+9) with cute cat & moon-star icons and a live sidebar mini-cat capsule: includes an Eye-Care Break Timer (20m/5m, 40m/5m, 20-20-20, and custom rhythms) with 30s gentle heads-up, multi-display Full-Screen Running Cat Eye-Care Screensaver (3 animated kitten themes: Meadow Orange Cat, Starry Night White Cat, and Cloudberry Tuxedo Cat, optional 2s hold-to-skip strict guard, 5m snooze, and 1-click safe preview), a 4-level Warm Low-Blue-Light desktop filter, and a Safe Scheduled Shutdown / Sleep / Lock Assistant (countdown or 24h clock time, optional Wait-for-Active-AI-Jobs guard, and an unmissable 60-second Sleepy Cat Warning Window with 1-click Cancel or +15m Delay backed by OS-native shutdown /a abort).

## 1.0.23 — 2026-12-30

- Add Day / Night / Follow-System appearance switching (sidebar footer quick switcher + Settings → General) with an eye-friendly deep charcoal night palette and live Windows titlebar overlay & nativeTheme sync; replace all app, taskbar, tray, website, and Inno Setup installer welcome & progress icons with a cute Moon & Stars glass-jelly M icon backed by a Windows-standard multi-resolution hybrid icon.ico (32-bit DIB frames for 16–128px + 256px PNG, fixing taskbar fallback to the default Electron icon); add Mind-Map Voice Dictation (Voice Note), colorful sticky-note cards, automatic L1/L2/L3 hierarchy depth badges & 1-click Auto Tree layout; add Google Docs-style full document nodes (+ Google Doc) and upgraded Google Sheets-style full modal spreadsheet editors (+ Google Sheet) with cloud link launch & export; and add complete project rename, multi-format export (.nmpack.zip / .md / .json), and import-as-new-project controls.

## 1.0.22 — 2026-12-30

- Upgrade Mind-Map Studio groups with drag-in auto-join & docking, 1-click Expand/Fold large full-size Employee cards neatly arranged beneath the group inside a soft department tray (with individual right-click control on every card), drag-out free positioning while preserving group membership badges, and 1-click Dock recall; add Canva as a dedicated persistent-session platform across Accounts, Cookie Burn-Sync, and Mind-Map browser components; and add a Local Unpacked Chrome Extension Manager under Settings → Browser Extensions supporting MV2/MV3 extensions across Muse, Canva, ChatGPT, and Flow windows with a native Extensions top menu bar to open Popup and Options UIs directly inside each session.

## 1.0.21 — 2026-12-29

- Add PureRef-style drill-down Visual Moodboard nodes (+ Board) in Mind-Map Studio: the outer AI Mind Map displays a live collage preview card wired to AI employees and groups; double-clicking or clicking Open Board enters an infinite PureRef canvas (dark/charcoal/light backgrounds, drag-and-drop or Ctrl+V multi-image ingest, aspect-locked resize, high-res lightbox, sticky idea notes, grouping sections, 1-click Auto-Pack masonry layout, and .nmpack.zip export); includes a collapsible In-Board AI Discussion Drawer to share the entire board or marquee-selected images & notes directly with Muse employees or AI groups and pin AI replies back as sticky notes, with 1-click return to the main AI Mind Map; plus fixes right-click Muse avatar direct chat IPC routing.

## 1.0.20 — 2026-12-29

- Reorder the main sidebar to place Automation Workbench first and rename the second hub to Mind-Map Studio; add global right-click AI avatar context menus (direct floating chat on the current screen + in-place browser control window with a bottom-right release bar, eliminating unwanted redirects to Accounts); overhaul Accounts with 2nd-level status sub-filters and 3 local view modes (compact collapsible cards by default showing name, active status, assignment, proxy and daily count with 1-click Expand Details, plus compact List and full Expanded preview); and add native editable Table nodes (with Excel/Google Sheets Ctrl+V paste, CSV export, and Markdown dispatch to Muse AI) plus PureRef-style standalone .nmpack.zip inspiration packs & image-folder import on the Mind-Map canvas.

## 1.0.19 — 2026-12-28

- Add pure in-memory KeePass (.kdbx 3.1/4.x & XML) offline unlock with exact-HTTPS-domain manual click-to-fill and 2FA TOTP copy; add single-domain Cookie JSON / Netscape burn-after-reading import & export (overwriting and clearing the clipboard immediately) plus PBKDF2+AES-GCM encrypted backups compatible with Firefox; add idle account window auto-hibernation & 1-click RAM reclaim across Muse and external browser windows; bundle an independently maintained companion Firefox Multi-Account Extension -Y (v1.15.0-y, English workflow default) with per-container Cookie login, Permission Manager & account protection locks, and live bidirectional New-muse <-> Firefox account/cookie/permission interop; and launch an upgraded bilingual Promo landing page and dedicated Online Help Center (help.html).

## 1.0.18 — 2026-12-28

- Merge Pro Creation Mode directly into the Studio Composer & Batch Editor (platform-adaptive model selector, Google Flow first/last frame vs 1–4 multi-reference slots with 1-click frame swap, aspect ratio, duration, resolution, and Colab H3 multi/mv modes); add a local loopback Firefox Multi-Account Manager Bridge (127.0.0.1:19774 with OS-Vault Bearer Token) enabling both Studio/Batches and free Muse AI employees (via 1-click dispatch buttons in direct & group chats) to drive low-RAM multi-container video generation; and add a hardened Native Auto-Approver & Domain Firewall (hard-locked manual confirmation on payments/deletes/publishing, editable domain whitelist/blacklist with consecutive-block alerts, compliant anti-loop smart follow-ups, and a 4-card daily audit log).

## 1.0.17 — 2026-12-28

- Streamline navigation into 2 core hubs with sleek top secondary tab bars — Workspace (Mind Map | Account Setup) and Automation Workbench (Create & Ask | Queue | Batch | Library) — while keeping full backwards compatibility for all routes and Ctrl+1..8 shortcuts; and unify Multi-Platform accounts (ChatGPT, Google Flow, Arena AI, Hedra, Social/Web) across the entire Automation Workbench with rich Markdown + TTS chat replies, unified Queue counts/filtering, unified Library media gallery with 1-click open/reveal, and a combined multi-platform sidebar account roster.

## 1.0.16 — 2026-12-28

- Add privacy-first voice input and local AI speech playback across all 4 in-app chat surfaces (Studio Composer & Answers, Mind-Map Direct Employee Chat, Group Multi-Employee Chat, and Task Detail Replies): click the Voice button for free OS native dictation (Win+H, supporting mixed Chinese & English) or optional in-app Whisper API transcription using your saved External Account API key — always asking explicit confirmation before enabling the microphone and revoking/releasing it immediately on stop; plus offline 1-click Speak buttons and an opt-in Auto-Speak toggle (off by default) on AI replies.

## 1.0.15 — 2026-12-27

- Enable privacy-first voice chat in interactive Muse takeover and external AI browser windows with mandatory per-opening confirmation: microphone access is OFF by default, pops an explicit confirmation dialog (defaulting to Deny) on every window session, shows a live active-mic title badge, immediately revokes access and reloads active streams to release OS mic hardware on close/hide/navigation, keeps background automation windows and camera/location/screen/USB strictly blocked, preserves disable_non_proxied_udp on dedicated proxies, and adds macOS NSMicrophoneUsageDescription.

## 1.0.14 — 2026-12-27

- Turn the built-in Mind Map into a free visual canvas + multimodal Muse bridge: Ctrl+V paste or drag-and-drop screenshots, Google Sheets tables (with inline images), Pinterest image packs/folders, and public inspiration URLs straight onto visual Idea cards with thumbnail collages; import & export complete mind maps (.xmind with embedded images, FreeMind .mm, OPML, Markdown, JSON); and wire real multi-image attachments (referenceIds) through Employee Tasks, Group Sessions, and the 1-click Send-to-Muse dialog so Muse AI employees receive both your mind-map thoughts and all reference images together.

## 1.0.13 — 2026-12-27

- Overhaul Mind-Map right-click menus with viewport clamping, scroll wheel support, and compact 2-level submenus (eliminating clipping and duplicate items); fix right-click Muse login & auto-bind with a global lease-safe retry queue that persists across navigation and filters unhealthy proxies; show 100% of Muse pool accounts (removing the 4-item limit and adding 1-click login-and-bind for pending accounts); add account binding controls across Mind-Map Inspector, Master Library, and Accounts cards, plus two-way sync between Mind-Map browser mounting and the Multi-Platform External Account Pool.

## 1.0.12 — 2026-12-26

- Add Multi-Platform Account Pool in Accounts (separate tabs for Muse, ChatGPT, Flow / Google, Arena AI, Hedra, and Social / Custom Web) with per-account isolated persistent cookie browsers, dedicated proxies, and OS-Vault API keys; share accounts across Mind-Map browser nodes, Studio Composer, and Batch Queue with both automatic API batch rotation and assisted browser queues (auto-fill prompt + one-click download capture + auto-advance).

## 1.0.11 — 2026-12-26

- Add 1-click direct Muse account creation, login & auto-bind right from any employee node on the Mind Map (including an inline Sign In button on unbound employees and instant binding of existing ready accounts); add dedicated ChatGPT and Google Flow login-browser presets with 1-click employee mounting and optional per-component proxy binding.

## 1.0.10 — 2026-12-26

- Add Native Mind-Map Browser Component Nodes (Custom Web Browser for any URL, Google Flow, Hedra, Facebook/Meta Business, YouTube Studio) with isolated per-slot persistent login sessions, bottom-to-top mounting onto Muse Employees & Groups, and a two-way local browser bridge: automatically shares desensitized URLs and visible page summaries with Muse (zero passwords/cookies ever leave your PC), renders approval cards for Muse-proposed browser actions with safe non-password prompt auto-fill, and lets users capture live page state & recent downloads right back into chat.

## 1.0.9 — 2026-12-26

- Add Local Mind-Map Brainstorming (Idea cards with color tags, stages, double-click creation, Tab child / Enter sibling keyboard branching, subtree collapse) connected bidirectionally with live 1-on-1 AI Chat and Group Relay (send full branch context to AI and extract AI replies straight back onto the canvas); add one-click 8-Group US/CA/AU/NZ Christian Short-Form Studio blueprint (3 mid-office hubs + 5 specialized content teams + English Hook/SOP/Pinned-Prayer CTA assets + sequel loop); simplify desktop UI and Windows installer strictly to Simplified Chinese and English.

## 1.0.8 — 2026-12-23

- Add 12 Antigravity MCP workflow/browser tools with local Chrome/Edge/Brave detection & CDP bridge + persistent tool login windows; add Bulk Custom-Domain Email Import with a Safe-Batch Guided Login Queue (auto email prefill, cooldowns, zero password storage); add Multi-Project Mind-Map Switcher, Global Master Library with broken-account force-detach/force-delete & orphan node cleanup, canvas-node Muse browser takeover, 1-click individual & group-wide approvals, and Active Multi-Round Group Relay Chat.

## 1.0.7 — 2026-12-23

- Add Fusion-style Mind-Map Workflow Canvas (now the default Employees view), External AI Tool/Model Provider nodes (Arena AI, ChatGPT/OpenAI API, Google Flow, Google Colab GPU bridge with 35-line FastAPI snippet, FFmpeg compose) with OS-Vault encrypted API keys, one-click Team Asset sync (Skills, Docs, Prompts, Reference Folders), and a live Workflow Execution Engine with built-in MP4 QA Review & Rework Gate.

## 1.0.6 — 2026-12-19

- Enable System / Local Proxy & VPN mode (allowSystemNetwork) by default in Settings > Proxy while keeping dedicated healthy proxies prioritized when available.

## 1.0.5 — 2026-12-19

- Add Cloudflare 24/7 Client Portal & Advanced Mind-Map Workflow: self-deploy a custom-domain client intake & renewal web portal on Cloudflare Workers + D1 with one-click Worker code export, collect client contacts and compressed reference images, auto/manually dispatch orders to AI groups on the Mind Map (including live member group-switching & message previews), and review before publishing back to clients.

## 1.0.4 — 2026-12-19

- Add Mind-Map Group Builder & Multi-Member Group Chat: organize groups, leaders, and unassigned staff visually on an interactive mind map with cross-group linking, open group chat rooms with @all broadcast, @mention autocomplete, non-blocking shared notes, and one-click chat-to-memory sync.

## 1.0.3 — 2026-12-19

- Add Employee Groups, Team Leaders & Cross-Group Collaboration: organize AI employees into teams, assign a Team Leader to facilitate bounded learning or task sessions with @mentions and turn caps, host cross-group meetings, and sync takeaways directly into every member's memory profile.

## 1.0.2 — 2026-12-19

- Support Simplified Chinese Muse Usage panel labels and additional quota units ("使用情况", "免费版", "周限额重置时间", "额外的使用额度", "从不过期", "剩余 X 万/亿个词元"), keeping accounts active when weekly free quota hits 100% while additional credits remain.

## 1.0.1 — 2026-12-19

- Add opt-in System Network / VPN mode (allowSystemNetwork) for multi-account workflows behind system-wide VPNs like Surfshark, and enable automatic GitHub Releases update checks with SHA-256 verification.

## 1.0.0 — 2026-12-18

- New-muse Holiday Edition: standalone MIT-licensed derivative rebranded with a Christmas winter theme, zero telemetry, default-off update checks, and local security hardening.
