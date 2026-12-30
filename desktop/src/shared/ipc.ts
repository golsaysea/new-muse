import { z } from "zod";
import { REF_MAX_PER_JOB } from "./constants";

// IPC contract (spec §4.6). The main process validates every payload with these schemas; unknown commands are rejected (AC-SEC-02).

const id = z.string().min(1).max(100);
const kind = z.enum(["image", "video"]);
const mode = z.enum(["text", "reference"]);
const accountPref = z.string().min(1).max(100);
const site = z.enum(["muse", "vibes"]);
const chainPlan = z.object({ type: z.enum(["steps", "target"]), value: z.number().int().min(1).max(300) });
const rowSchema = z.object({
  line: z.number().int().min(0),
  prompt: z.string().max(20000),
  kind,
  mode,
  reference: z.string().max(1000).nullable(),
  repeat: z.number().int(),
  error: z.string().nullable(),
});
const batchSettings = z.object({ kind, mode, accountPref, repeat: z.number().int().min(1).max(4) });
// Build 4.0 — employees and their tasks. Main re-checks every rule (names, limits, scope); these only bound sizes.
const taskState = z.enum(["queued", "running", "waiting_account", "done", "failed", "cancelled"]);
const applyMode = z.enum(["merge", "clean"]);
const taskCode = z.string().min(1).max(20);
const profilePath = z.string().min(1).max(600);
/** 32 000 characters may take up to twice as many UTF-16 units: the shared validator counts characters (AC-TSK-01). */
const taskText = z.string().max(64_000);
const jobState = z.enum(["queued", "held", "preparing", "submitting", "submitted", "generating", "downloading", "download_retry", "retry_wait", "needs_review", "completed", "failed", "cancelled"]);

export const COMMANDS = {
  "app.snapshot": z.object({}),
  "app.ping": z.object({}),
  "app.markReady": z.object({ ms: z.number().min(0).max(600_000), scriptMs: z.number().min(0).max(600_000).optional(), snapMs: z.number().min(0).max(600_000).optional() }),
  "app.setRoute": z.object({ route: z.string().max(300) }),
  "app.dismissRecovered": z.object({}),
  "app.quit": z.object({ force: z.boolean().optional() }),
  "app.quitInfo": z.object({}),
  "app.trayExplained": z.object({}),
  /** A link inside a Hỏi đáp answer, opened after the user confirmed it (http/https only). */
  "app.openUrl": z.object({ url: z.string().min(1).max(2048) }),
  // Build 6.11 (v1.0.16) — Privacy-first in-app voice input (OS dictation + optional Whisper API + immediate mic revoke).
  "voice.status": z.object({}),
  "voice.startOsDictation": z.object({}),
  "voice.revokeMic": z.object({}),
  "voice.transcribeAudio": z.object({
    audioBase64: z.string().min(1).max(20_000_000),
    mimeType: z.string().min(1).max(80),
    accountId: z.string().max(100).nullable().optional(),
    language: z.enum(["zh", "en", "auto"]).optional(),
  }),
  "win.minimize": z.object({}),
  "win.maximize": z.object({}),
  "win.close": z.object({}),

  "job.create": z.object({
    kind,
    mode,
    prompt: z.string().max(20000),
    referenceIds: z.array(id).max(REF_MAX_PER_JOB),
    accountPref,
    repeat: z.number().int().min(1).max(4),
    clientRequestId: z.string().min(8).max(100),
    site: site.optional(),
  }),
  "job.cancel": z.object({ jobId: id }),
  "job.retry": z.object({ jobId: id }),
  "job.retryNow": z.object({ jobId: id }),
  "job.prioritize": z.object({ jobId: id }),
  "job.changeAccount": z.object({ jobId: id, accountPref }),
  "job.resolveReview": z.object({ jobId: id, resolution: z.enum(["import", "resend", "dismiss"]) }),
  "job.get": z.object({ jobId: id }),
  "job.query": z.object({
    states: z.array(jobState).optional(),
    chainId: z.string().max(100).optional(),
    batchId: z.string().max(100).nullable().optional(),
    accountId: z.string().max(100).optional(),
    kind: z.enum(["image", "video", "chat"]).optional(), // Build 2.0: the Hàng chờ “Hỏi đáp” filter
    search: z.string().max(500).optional(),
    standaloneOnly: z.boolean().optional(),
    cursor: z.number().nullable().optional(),
    limit: z.number().int().min(1).max(500).optional(),
    order: z.enum(["asc", "desc"]).optional(),
  }),
  "job.markFailedSeen": z.object({}),
  "job.stateCounts": z.object({ batchId: z.string().max(100).nullable().optional(), search: z.string().max(500).optional() }),

  "batch.parse": z.object({ text: z.string().max(5_000_000), fileName: z.string().max(300).optional(), baseDir: z.string().max(1000).optional(), defaults: z.object({ kind, mode, repeat: z.number().int().min(1).max(4) }) }),
  "batch.pickFile": z.object({}),
  "batch.saveDraft": z.object({ id: z.string().max(100).nullable().optional(), name: z.string().max(120), settings: batchSettings, rows: z.array(rowSchema).max(5000) }),
  "batch.start": z.object({ id }),
  "batch.pause": z.object({ id }),
  "batch.resume": z.object({ id }),
  "batch.cancelRemaining": z.object({ id }),
  "batch.retryFailed": z.object({ id }),
  "batch.delete": z.object({ id }),
  "batch.exportCsv": z.object({ id }),
  "batch.openFolder": z.object({ id }),
  "batch.fromAssets": z.object({ assetIds: z.array(id).min(1).max(1000) }),

  "reference.pick": z.object({}),
  "reference.addPath": z.object({ filePath: z.string().max(1000) }),
  "reference.addBytes": z.object({ data: z.string().max(40_000_000), name: z.string().max(300).optional() }),
  "reference.fromAsset": z.object({ assetId: id }),

  "account.add": z.object({ alias: z.string().max(100), avatar: z.number().int().min(0).max(7), proxyId: z.string().max(100).nullable().optional(), mediaWhenStaffed: z.boolean().optional() }),
  "account.bulkImport": z.object({
    text: z.string().min(1).max(100_000),
    createEmployees: z.boolean().optional(),
    assignDistinctProxies: z.boolean().optional(),
  }),
  "account.loginHints": z.object({}),
  "account.loginWebmails": z.object({}),
  "account.setLoginHint": z.object({ id, email: z.string().max(254).nullable() }),
  /** AC-ROT-03 — “Vẫn dùng để tạo ảnh/video” on an account's card. */
  "account.setMediaWhenStaffed": z.object({ id, on: z.boolean() }),
  "account.rename": z.object({ id, alias: z.string().max(100), avatar: z.number().int().min(0).max(7).optional() }),
  "account.remove": z.object({ id, force: z.boolean().optional() }),
  "account.pause": z.object({ id }),
  "account.resume": z.object({ id }),
  "account.setProxy": z.object({ id, proxyId: id.nullable(), force: z.boolean().optional() }),
  "account.cancelProxyChange": z.object({ id }),
  "account.openLogin": z.object({ id, site: site.optional() }),
  "account.cancelLogin": z.object({ id }),
  "account.skipLoginStep": z.object({ id }),
  "account.loginCheckNow": z.object({ id }),
  "account.loginState": z.object({ id }),
  "account.showWindow": z.object({ id, site: site.optional() }),
  "account.checkSession": z.object({ id }),
  "account.previewStart": z.object({ id }),
  "account.previewStop": z.object({ id }),
  "account.takeoverStart": z.object({ id, mode: z.enum(["afterCurrent", "now"]), site: site.optional() }),
  "account.takeoverEnd": z.object({ id }),
  "account.readQuota": z.object({ id }),
  "account.exitIp": z.object({ id }),
  "account.suggestProxy": z.object({}),
  // rev 6 (R39–R42): the account's Vibes side.
  "account.checkVibes": z.object({ id }),
  "account.setVibesEnabled": z.object({ id, enabled: z.boolean() }),
  "account.acceptVibesIdentity": z.object({ id }),
  // Build 2.0 R86/R92/R98 — Cách chạy of the account and the read-only “Thử HTTP ngay”.
  "account.setExecution": z.object({ id, mode: z.enum(["auto", "http", "ui"]), maxConcurrent: z.number().int().min(1).max(20), uiMaxConcurrent: z.number().int().min(1).max(5) }),
  "account.probeHttp": z.object({ id }),
  "bridge.checkNow": z.object({}),

  // Build 2.0 R81–R85 — Hỏi đáp: prompt verbatim, up to 10 attachments, optional conversation handle to continue.
  "chat.create": z.object({
    prompt: z.string().max(32_000),
    referenceIds: z.array(id).max(10),
    accountPref,
    clientRequestId: z.string().min(8).max(100),
    conversationId: z.string().min(1).max(100).nullable().optional(),
  }),
  "chat.pickAttachment": z.object({}),
  "chat.attachPath": z.object({ filePath: z.string().max(1000) }),
  "chat.attachBytes": z.object({ data: z.string().max(40_000_000), name: z.string().max(300) }),
  "chat.conversation": z.object({ conversationId: z.string().min(1).max(100) }),
  "chat.readText": z.object({ assetId: id }),

  // rev 6 (F16, R45–R47): Kéo dài video. The main process re-validates everything (the UI is not a boundary).
  "extend.start": z.object({ assetId: id, mode: z.enum(["auto", "directive"]), directive: z.string().max(5000).nullable().optional(), plan: chainPlan, clientRequestId: z.string().min(8).max(100) }),
  "chain.get": z.object({ id }),
  "chain.list": z.object({}),
  "chain.cancel": z.object({ id }),
  "chain.continue": z.object({ id }),

  "proxy.import": z.object({ text: z.string().max(1_000_000) }),
  "proxy.pickFile": z.object({}),
  "proxy.test": z.object({ id }),
  "proxy.testMany": z.object({ ids: z.array(id).min(1).max(1000) }),
  "proxy.testAll": z.object({}),
  "proxy.remove": z.object({ id }),
  "proxy.removeMany": z.object({ ids: z.array(id).min(1).max(1000) }),
  "proxy.unassign": z.object({ id }),

  "library.query": z.object({
    kind: kind.optional(),
    collapseChains: z.boolean().optional(),
    batchId: z.string().max(100).optional(),
    accountAlias: z.string().max(100).optional(),
    favorite: z.boolean().optional(),
    search: z.string().max(500).optional(),
    fromDate: z.number().optional(),
    toDate: z.number().optional(),
    cursor: z.number().nullable().optional(),
    limit: z.number().int().min(1).max(500).optional(),
  }),
  "library.facets": z.object({}),
  "library.reveal": z.object({ assetId: id }),
  "library.open": z.object({ assetId: id }),
  "library.copyFile": z.object({ assetId: id }),
  "library.trash": z.object({ assetIds: z.array(id).min(1).max(1000) }),
  "library.favorite": z.object({ assetId: id, value: z.boolean() }),
  "library.rescan": z.object({}),
  "library.get": z.object({ assetId: id }),

  "settings.set": z.object({
    key: z.enum(["perAccountConcurrency", "globalConcurrency", "preSubmitRetries", "notifications", "launchAtLogin", "displayMode", "themeMode", "onboardingStep", "riskAccepted", "lastRoute", "closeToTrayExplained", "extendMaxSteps", "bridgeHttpEnabled", "concurrencyUiPages", "language", "updateCheck", "allowSystemNetwork"]),
    value: z.union([z.number(), z.boolean(), z.string().max(300)]),
  }),
  "settings.pickLibraryDir": z.object({}),
  "settings.openDataDir": z.object({}),
  "diagnostics.export": z.object({}),
  "engine.clearUiChanged": z.object({ site: z.enum(["muse", "vibes"]).optional() }),

  // Build 3.3 — update check / download / install and rollback (AC-UPD, AC-RBK). Main re-checks everything.
  "update.status": z.object({}),
  "update.check": z.object({}),
  "update.download": z.object({}),
  "update.cancel": z.object({}),
  "update.install": z.object({ force: z.boolean().optional() }),
  "update.rollback": z.object({ force: z.boolean().optional() }),
  "update.dismissJustUpdated": z.object({}),
  "update.openPage": z.object({}),

  // Agent API (spec §4.8, F12). Keys are shown once in the api.createKey result and never again.
  "api.status": z.object({}),
  "api.setEnabled": z.object({ enabled: z.boolean() }),
  "api.setPort": z.object({ port: z.number().int().min(1024).max(65535) }),
  "api.setAccess": z.object({ access: z.enum(["local", "lan", "cloudflare_quick", "cloudflare_named"]), confirmInternet: z.boolean().optional() }),
  "api.setNamedTunnel": z.object({ hostname: z.string().min(1).max(253), token: z.string().max(4096).nullable().optional() }),
  "api.clearTunnelToken": z.object({}),
  "api.retryTunnel": z.object({}),
  // R34–R36 — domain pointing at this machine (an extra way in next to the tunnel).
  "api.setDomain": z.object({ enabled: z.boolean(), host: z.string().max(300).optional(), proxy: z.enum(["managed", "external"]).optional(), confirmInternet: z.boolean().optional() }),
  "api.domainRetry": z.object({}),
  "api.domainCheck": z.object({}),
  "api.createKey": z.object({ name: z.string().min(1).max(80), scope: z.enum(["generate", "read", "staff"]) }),
  "api.revokeKey": z.object({ id: z.string().min(1).max(40) }),
  "api.revokeClient": z.object({ id: z.string().min(1).max(64) }),
  "api.dismissConsent": z.object({ id: z.string().min(1).max(64) }),
  "api.requestLog": z.object({ limit: z.number().int().min(1).max(200).optional() }),
  "api.openDocs": z.object({}),
  // Build 3.0 R3-SKILL.5/6 — the New-muse Agent Skill: where it would go, install (Replace only when asked), save as ZIP.
  "skill.info": z.object({}),
  "skill.install": z.object({ replace: z.boolean() }),
  "skill.saveZip": z.object({}),

  // Build 4.0 — Nhân viên Muse (screens S1–S6): the same services REST, MCP and the command line use.
  "employee.detail": z.object({ id }),
  "employee.create": z.object({ name: z.string().max(200), description: z.string().max(2000).optional(), avatar: z.number().int().min(0).max(7).optional(), accountId: id.nullable().optional() }),
  "employee.importZip": z.object({ name: z.string().max(200).optional() }),
  "employee.update": z.object({ id, name: z.string().max(200).optional(), handle: z.string().max(100).optional(), description: z.string().max(2000).optional(), avatar: z.number().int().min(0).max(7).optional(), swapMode: applyMode.optional(), autoSwap: z.boolean().optional() }),
  "employee.remove": z.object({ id, confirmName: z.string().max(200) }),
  "employee.forceRemove": z.object({ id }),
  "employee.detach": z.object({ id }),
  "employee.forceDetach": z.object({ id }),
  "employee.sync": z.object({ id }),
  "employee.readFile": z.object({ id, path: profilePath }),
  "employee.writeFile": z.object({ id, path: profilePath, text: z.string().max(4_500_000), baseSha256: z.string().regex(/^[0-9a-f]{64}$/).nullable().optional() }),
  "employee.restore": z.object({ id, snapshotId: id }),
  "employee.exportZip": z.object({ id, snapshotId: id.nullable().optional() }),
  "employee.previewSwap": z.object({ id, toAccountId: id, mode: applyMode.optional() }),
  "employee.swap": z.object({ id, toAccountId: id, mode: applyMode.optional(), confirmAlias: z.string().max(200).optional() }),
  "employee.retrySwap": z.object({ swapId: id }),
  "employee.undoSwap": z.object({ swapId: id }),
  "task.list": z.object({ employee: z.string().max(200).optional(), states: z.array(taskState).max(6).optional(), before: taskCode.optional(), code: z.string().max(20).optional(), limit: z.number().int().min(1).max(200).optional() }),
  "task.detail": z.object({ code: taskCode }),
  "task.assign": z.object({ autonomous: z.boolean().optional(), employee: z.string().min(1).max(200), prompt: taskText, title: z.string().max(400).optional(), referenceIds: z.array(id).max(10).optional(), clientRequestId: z.string().min(8).max(100) }),
  "task.reply": z.object({ code: taskCode, message: taskText, referenceIds: z.array(id).max(10).optional() }),
  "task.rerun": z.object({ code: taskCode }),
  "task.cancel": z.object({ code: taskCode }),
  "task.remove": z.object({ code: taskCode }),
  // Build 5.0 — Nhóm nhân viên & giao tiếp / học tập theo nhóm (groups & sessions).
  "group.create": z.object({ name: z.string().max(120), description: z.string().max(2000).optional(), leaderId: id.nullable().optional(), memberIds: z.array(id).max(200).optional(), sharedNotes: z.string().max(40_000).optional() }),
  "group.update": z.object({ id, name: z.string().max(120).optional(), description: z.string().max(2000).optional(), leaderId: id.nullable().optional(), memberIds: z.array(id).max(200).optional(), sharedNotes: z.string().max(40_000).optional() }),
  "group.remove": z.object({ id }),
  "group.syncLearning": z.object({ id, notes: z.string().max(40_000).optional() }),
  "group.syncSessionMemory": z.object({ sessionId: id, groupId: id.optional() }),
  "group.sessionList": z.object({ groupId: id.optional() }),
  "group.sessionDetail": z.object({ id }),
  "group.sessionCreate": z.object({ title: z.string().max(240).optional(), scope: z.enum(["group", "cross"]), mode: z.enum(["study", "task", "chat"]), crossMode: z.enum(["leaders", "all"]).optional(), groupIds: z.array(id).min(1).max(30), primaryGroupId: id.nullable().optional(), goal: z.string().max(16_000), maxRounds: z.number().int().min(1).max(24).optional(), startNow: z.boolean().optional(), initialAction: z.enum(["leader", "all"]).optional(), referenceIds: z.array(id).max(10).optional() }),
  "group.sessionStart": z.object({ id, maxRounds: z.number().int().min(1).max(24).optional(), targetEmployeeId: id.nullable().optional() }),
  "group.sessionPause": z.object({ id, cancelActive: z.boolean().optional() }),
  "group.sessionPost": z.object({
    id,
    content: z.string().max(40_000),
    action: z.enum(["note", "leader", "employee", "all", "relay"]).optional(),
    targetEmployeeId: id.nullable().optional(),
    relayRounds: z.number().int().min(2).max(8).optional(),
    autonomous: z.boolean().optional(),
    referenceIds: z.array(id).max(10).optional(),
  }),
  "group.approvePending": z.object({ groupId: id, replyText: z.string().max(1_000).optional() }),
  "group.sessionRemove": z.object({ id }),
  // Build 5.2 — Cloudflare Client Portal orders & delivery workflow.
  "portal.getConfig": z.object({}),
  "portal.saveConfig": z.object({
    enabled: z.boolean().optional(),
    baseUrl: z.string().max(300).optional(),
    token: z.string().max(500).nullable().optional(),
    pollSeconds: z.number().int().min(10).max(300).optional(),
    autoDispatch: z.boolean().optional(),
    autoDeliver: z.boolean().optional(),
    studioName: z.string().max(80).optional(),
    serviceRoutes: z.record(z.string(), z.string().max(120)).optional(),
  }),
  "portal.testConnection": z.object({ baseUrl: z.string().max(300).optional(), token: z.string().max(500).optional() }),
  "portal.syncNow": z.object({}),
  "portal.orderList": z.object({}),
  "portal.orderDetail": z.object({ id }),
  "portal.dispatch": z.object({
    id,
    groupId: id,
    mode: z.enum(["task", "study", "chat"]).optional(),
    crossMode: z.enum(["leaders", "all"]).optional(),
    maxRounds: z.number().int().min(1).max(24).optional(),
  }),
  "portal.reply": z.object({ id, content: z.string().max(16_000) }),
  "portal.deliver": z.object({ id, deliveryText: z.string().max(24_000) }),
  "portal.removeOrder": z.object({ id }),
  // Build 6.0 — Fusion-style Node-Graph Workflow Canvas.
  "workflow.get": z.object({ graphId: id.optional() }),
  "workflow.listGraphs": z.object({}),
  "workflow.createGraph": z.object({ name: z.string().min(1).max(120), description: z.string().max(1200).optional() }),
  "workflow.duplicateGraph": z.object({ graphId: id, name: z.string().max(120).optional() }),
  "workflow.deleteGraph": z.object({ graphId: id }),
  "workflow.globalTemplates": z.object({}),
  "workflow.cleanupBroken": z.object({ graphId: id.optional(), removeBrokenAccountNodes: z.boolean().optional() }),
  "workflow.approveNodePending": z.object({ graphId: id.optional(), nodeId: id, reviewerNote: z.string().max(4_000).optional() }),
  "workflow.updateGraph": z.object({
    graphId: id.optional(),
    name: z.string().max(120).optional(),
    description: z.string().max(1200).optional(),
    paused: z.boolean().optional(),
    viewport: z.object({ x: z.number().optional(), y: z.number().optional(), zoom: z.number().min(0.2).max(2.5).optional() }).optional(),
  }),
  "workflow.createNode": z.object({
    graphId: id.optional(),
    kind: z.enum(["employee", "group", "input", "output", "asset", "router", "tool", "idea", "table", "board", "doc"]),
    title: z.string().max(120).optional(),
    refId: id.nullable().optional(),
    parentNodeId: id.nullable().optional(),
    x: z.number(),
    y: z.number(),
    w: z.number().min(120).max(1200).optional(),
    h: z.number().min(72).max(1000).optional(),
    config: z.record(z.string(), z.unknown()).optional(),
  }),
  "workflow.updateNode": z.object({
    id,
    title: z.string().max(120).optional(),
    refId: id.nullable().optional(),
    parentNodeId: id.nullable().optional(),
    x: z.number().optional(),
    y: z.number().optional(),
    w: z.number().min(120).max(1200).optional(),
    h: z.number().min(72).max(1000).optional(),
    config: z.record(z.string(), z.unknown()).optional(),
  }),
  "workflow.moveNodes": z.object({
    graphId: id.optional(),
    moves: z
      .array(
        z.object({
          id,
          x: z.number(),
          y: z.number(),
          w: z.number().min(120).max(1200).optional(),
          h: z.number().min(72).max(1000).optional(),
          parentNodeId: id.nullable().optional(),
        }),
      )
      .max(200),
  }),
  "workflow.deleteNodes": z.object({ graphId: id.optional(), ids: z.array(id).min(1).max(200) }),
  "workflow.groupNodes": z.object({
    graphId: id.optional(),
    nodeIds: z.array(id).min(1).max(100),
    name: z.string().max(120),
    description: z.string().max(2000).optional(),
    leaderEmployeeId: id.nullable().optional(),
  }),
  "workflow.createEdge": z.object({
    graphId: id.optional(),
    fromNodeId: id,
    fromPort: z.enum(["in", "out", "asset", "asset_out"]).optional(),
    toNodeId: id,
    toPort: z.enum(["in", "out", "asset", "asset_out"]).optional(),
    kind: z.enum(["flow", "feedback", "asset"]).optional(),
    label: z.string().max(100).optional(),
    triggerMode: z.enum(["approval", "manual", "auto"]).optional(),
    conditionKeyword: z.string().max(160).optional(),
    promptTemplate: z.string().max(10_000).optional(),
    maxLoops: z.number().int().min(1).max(20).optional(),
    cooldownSec: z.number().int().min(0).max(86_400).optional(),
    enabled: z.boolean().optional(),
  }),
  "workflow.updateEdge": z.object({
    id,
    kind: z.enum(["flow", "feedback", "asset"]).optional(),
    label: z.string().max(100).optional(),
    triggerMode: z.enum(["approval", "manual", "auto"]).optional(),
    conditionKeyword: z.string().max(160).optional(),
    promptTemplate: z.string().max(10_000).optional(),
    maxLoops: z.number().int().min(1).max(20).optional(),
    cooldownSec: z.number().int().min(0).max(86_400).optional(),
    enabled: z.boolean().optional(),
  }),
  "workflow.deleteEdge": z.object({ id }),
  "workflow.spawnIdeaBranches": z.object({
    graphId: id.optional(),
    parentNodeId: id.nullable().optional(),
    mode: z.enum(["child", "sibling"]).optional(),
    items: z
      .array(
        z.object({
          title: z.string().min(1).max(120),
          note: z.string().max(2_000).optional(),
          ideaColor: z.enum(["amber", "sky", "violet", "emerald", "rose", "slate"]).optional(),
          ideaStage: z.enum(["spark", "hook", "script", "review", "ready"]).optional(),
        }),
      )
      .min(1)
      .max(8),
  }),
  "workflow.applyPreset": z.object({
    graphId: id.optional(),
    preset: z.enum(["sync_team", "video_loop", "studio_pipeline", "christian_studio", "brainstorm_starter"]),
  }),
  "workflow.pickDir": z.object({}),
  "workflow.setNodeSecret": z.object({ id, secret: z.string().max(4096).nullable() }),
  "workflow.syncAsset": z.object({ nodeId: id }),
  "workflow.runList": z.object({ graphId: id.optional() }),
  "workflow.runDetail": z.object({ runId: id }),
  "workflow.runStart": z.object({
    graphId: id.optional(),
    entryNodeId: id.nullable().optional(),
    inputText: z.string().max(32_000),
    title: z.string().max(160).optional(),
  }),
  "workflow.runCancel": z.object({ runId: id }),
  "workflow.stepRetry": z.object({ stepId: id }),
  "workflow.approvalList": z.object({ graphId: id.optional() }),
  "workflow.approvalApprove": z.object({
    approvalId: id,
    edgeId: id.nullable().optional(),
    editedText: z.string().max(40_000).optional(),
    reviewerNote: z.string().max(4_000).optional(),
  }),
  "workflow.approvalReject": z.object({ approvalId: id, reviewerNote: z.string().max(4_000).optional() }),
  "workflow.approvalAttachFile": z.object({ approvalId: id }),
  "workflow.auditList": z.object({ limit: z.number().int().min(1).max(200).optional() }),
  "workflow.browserDetect": z.object({ extraPorts: z.array(z.number().int().min(1024).max(65535)).max(12).optional() }),
  "workflow.openToolBrowser": z.object({
    nodeId: id.optional(),
    graphId: id.optional(),
    url: z.string().max(500).optional(),
    mode: z.enum(["builtin_session", "local_browser_cdp"]).optional(),
    browserId: z.string().max(60).optional(),
    browserExePath: z.string().max(1_000).optional(),
    cdpPort: z.number().int().min(1024).max(65535).optional(),
    promptToCopy: z.string().max(40_000).optional(),
  }),
  "workflow.inspectToolBrowser": z.object({
    graphId: id.optional(),
    nodeId: id,
  }),
  "workflow.inspectGraphBrowsers": z.object({
    graphId: id.optional(),
  }),
  "workflow.executeToolBridge": z.object({
    graphId: id.optional(),
    nodeId: id,
    action: z.enum(["open", "fill_prompt", "inspect"]),
    url: z.string().max(500).optional(),
    text: z.string().max(20_000).optional(),
  }),
  "workflow.listToolWatchFiles": z.object({
    graphId: id.optional(),
    nodeId: id,
    limit: z.number().int().min(1).max(24).optional(),
  }),
  "workflow.pickBrowserExe": z.object({}),
  // Build 6.9 (v1.0.14) — Visual Mind-Map Media Ingest, External Mind-Map Import/Export & Multimodal Muse Bridge
  "workflow.ingestUrlImage": z.object({ url: z.string().min(8).max(1_000) }),
  "workflow.pickImagePack": z.object({ mode: z.enum(["files", "folder"]).optional() }),
  "workflow.importMindMap": z.object({
    graphId: id.optional(),
    mode: z.enum(["file", "text"]).optional(),
    text: z.string().max(500_000).optional(),
    asNewProject: z.boolean().optional(),
    startX: z.number().optional(),
    startY: z.number().optional(),
  }),
  "workflow.exportMindMap": z.object({
    graphId: id.optional(),
    format: z.enum(["md", "opml", "json"]).optional(),
  }),
  "workflow.exportPack": z.object({
    graphId: id.optional(),
    nodeIds: z.array(id).max(300).optional(),
    packName: z.string().max(120).optional(),
  }),
  "workflow.importPack": z.object({
    graphId: id.optional(),
    mode: z.enum(["pack", "folder"]).optional(),
    asNewProject: z.boolean().optional(),
    startX: z.number().optional(),
    startY: z.number().optional(),
  }),
  "workflow.exportTableCsv": z.object({
    graphId: id.optional(),
    nodeId: id,
  }),
  "workflow.exportDoc": z.object({
    graphId: id.optional(),
    nodeId: id,
    format: z.enum(["md", "html", "doc"]).optional(),
  }),
  "workflow.spawnSpokenOutline": z.object({
    graphId: id.optional(),
    parentNodeId: id.nullable().optional(),
    text: z.string().min(1).max(20_000),
    stickyMode: z.boolean().optional(),
    ideaColor: z.enum(["amber", "sky", "violet", "emerald", "rose", "slate"]).optional(),
    startX: z.number().optional(),
    startY: z.number().optional(),
  }),
  // Build 6.8 (v1.0.12) — Multi-platform External Account Pool & Jobs (ChatGPT, Flow/Google, Arena AI, Hedra, Canva, Social/Web)
  "extAccount.list": z.object({ platform: z.enum(["chatgpt", "google_flow", "arena_ai", "hedra", "canva", "social"]).optional() }),
  "extAccount.create": z.object({
    platform: z.enum(["chatgpt", "google_flow", "arena_ai", "hedra", "canva", "social"]),
    alias: z.string().min(1).max(100),
    avatar: z.number().int().min(0).max(7).optional(),
    transport: z.enum(["browser", "api", "cdp"]).optional(),
    webUrl: z.string().max(500).optional(),
    apiBaseUrl: z.string().max(500).optional(),
    model: z.string().max(120).optional(),
    proxyId: id.nullable().optional(),
    cdpPort: z.number().int().min(1024).max(65535).optional(),
    watchDir: z.string().max(1_000).optional(),
    note: z.string().max(600).optional(),
    apiKey: z.string().max(4096).nullable().optional(),
  }),
  "extAccount.update": z.object({
    id,
    alias: z.string().min(1).max(100).optional(),
    avatar: z.number().int().min(0).max(7).optional(),
    transport: z.enum(["browser", "api", "cdp"]).optional(),
    webUrl: z.string().max(500).optional(),
    apiBaseUrl: z.string().max(500).optional(),
    model: z.string().max(120).optional(),
    proxyId: id.nullable().optional(),
    cdpPort: z.number().int().min(1024).max(65535).optional(),
    watchDir: z.string().max(1_000).optional(),
    note: z.string().max(600).optional(),
    state: z.enum(["new", "ready", "paused"]).optional(),
  }),
  "extAccount.setSecret": z.object({ id, secret: z.string().max(4096).nullable() }),
  "extAccount.remove": z.object({ id }),
  "extAccount.openBrowser": z.object({ id, promptToCopy: z.string().max(32_000).optional() }),
  "extJob.list": z.object({ limit: z.number().int().min(1).max(200).optional() }),
  "extJob.create": z.object({
    platform: z.enum(["chatgpt", "google_flow", "arena_ai", "hedra", "canva", "social"]),
    accountPref: z.string().max(120).optional(),
    kind: z.enum(["image", "video", "chat"]).optional(),
    prompt: z.string().min(1).max(32_000),
    aspectRatio: z.enum(["9:16", "16:9", "1:1", "4:5"]).optional(),
    batchName: z.string().max(120).nullable().optional(),
  }),
  "extJob.startBatch": z.object({
    name: z.string().max(120).optional(),
    platform: z.enum(["chatgpt", "google_flow", "arena_ai", "hedra", "canva", "social"]),
    accountPref: z.string().max(120).optional(),
    kind: z.enum(["image", "video", "chat"]).optional(),
    aspectRatio: z.enum(["9:16", "16:9", "1:1", "4:5"]).optional(),
    prompts: z.array(z.string().min(1).max(32_000)).min(1).max(500),
  }),
  "extJob.reopenBrowser": z.object({ id }),
  "extJob.complete": z.object({
    id,
    captureWatchFiles: z.boolean().optional(),
    note: z.string().max(4_000).optional(),
  }),
  "extJob.completePickFile": z.object({ id }),
  "extJob.cancel": z.object({ id }),
  "extJob.retry": z.object({ id }),
  "extJob.delete": z.object({ id }),
  "extJob.revealFile": z.object({ filePath: z.string().min(1).max(1_000) }),
  "extJob.openFile": z.object({ filePath: z.string().min(1).max(1_000) }),
  // Build 6.13 (v1.0.18) — Firefox Multi-Account Manager local bridge (127.0.0.1:19774)
  "firefox.getConfig": z.object({}),
  "firefox.saveConfig": z.object({
    enabled: z.boolean().optional(),
    url: z.string().max(300).optional(),
    token: z.string().max(4096).nullable().optional(),
  }),
  "firefox.status": z.object({}),
  "firefox.submit": z.object({
    platform: z.enum(["flow", "nanobanana", "gpt", "colab", "muses", "vids"]),
    batchName: z.string().max(120).optional(),
    prompts: z.array(z.string().min(1).max(32_000)).min(1).max(200),
    referenceIds: z.array(id).max(10).optional(),
    params: z
      .object({
        model: z.string().max(80).optional(),
        aspect: z.enum(["9:16", "16:9", "1:1", "4:5"]).optional(),
        footage: z.enum(["帧", "素材"]).optional(),
        duration: z.enum(["5秒", "8秒"]).optional(),
        resolution: z.enum(["720p", "360p"]).optional(),
        copies: z.number().int().min(1).max(4).optional(),
      })
      .optional(),
  }),
  "firefox.listTasks": z.object({ limit: z.number().int().min(1).max(100).optional() }),
  "firefox.taskAction": z.object({
    action: z.enum(["pause", "resume", "cancel", "retry"]),
    taskId: z.string().max(120).optional(),
    platform: z.string().max(40).optional(),
  }),
  // Build 6.13 (v1.0.18) — Native Auto-Approver & Domain Firewall
  "approver.get": z.object({}),
  "approver.save": z.object({ patch: z.record(z.string(), z.unknown()) }),
  "approver.updateDomain": z.object({
    listType: z.enum(["whitelist", "blacklist"]),
    domain: z.string().min(1).max(253),
    action: z.enum(["add", "remove"]),
  }),
  "approver.resetBlacklist": z.object({}),
  "approver.ackAlert": z.object({}),
  "approver.clearLogs": z.object({}),
  // Build 6.14 (v1.0.19) — KeePass pure-memory unlock & click-to-fill, Cookie burn-after-reading sync,
  // New-muse <-> Firefox -y bidirectional account/cookie/permission interop & Idle Window Hibernation.
  "keepass.status": z.object({}),
  "keepass.pickFile": z.object({ kind: z.enum(["kdbx", "keyfile"]).optional() }),
  "keepass.unlock": z.object({
    filePath: z.string().min(1).max(1_000),
    password: z.string().max(500),
    keyFilePath: z.string().max(1_000).nullable().optional(),
    autoLockMinutes: z.number().int().min(1).max(120).optional(),
  }),
  "keepass.lock": z.object({}),
  "keepass.setAutoLock": z.object({ minutes: z.number().int().min(1).max(120) }),
  "keepass.list": z.object({ query: z.string().max(200).optional() }),
  "keepass.matchForAccount": z.object({
    targetKind: z.enum(["muse", "external"]),
    accountId: id,
    fallbackUrl: z.string().max(1_000).optional(),
  }),
  "keepass.fillAccount": z.object({
    targetKind: z.enum(["muse", "external"]),
    accountId: id,
    entryId: z.string().min(1).max(200),
  }),
  "keepass.copyTotp": z.object({ entryId: z.string().min(1).max(200) }),
  "cookies.import": z.object({
    targetKind: z.enum(["muse", "external"]),
    accountId: id,
    rawText: z.string().max(2_000_000).optional(),
    platformOrDomains: z.string().max(400).optional(),
    fromClipboard: z.boolean().optional(),
  }),
  "cookies.export": z.object({
    targetKind: z.enum(["muse", "external"]),
    accountId: id,
    platformOrDomains: z.string().max(400).optional(),
    copyToClipboard: z.boolean().optional(),
  }),
  "cookies.exportBackup": z.object({
    password: z.string().min(6).max(200),
    includeCookies: z.boolean().optional(),
  }),
  "cookies.importBackup": z.object({
    password: z.string().min(1).max(200),
    includeCookies: z.boolean().optional(),
  }),
  "firefox.importAccounts": z.object({
    includeCookies: z.boolean().optional(),
    platform: z.string().max(60).optional(),
  }),
  "firefox.pushAccounts": z.object({
    includeCookies: z.boolean().optional(),
    accountIds: z.array(id).max(200).optional(),
  }),
  "firefox.getPermissions": z.object({}),
  "firefox.savePermissions": z.object({ patch: z.record(z.string(), z.unknown()) }),
  "accounts.windowStats": z.object({}),
  "accounts.hibernateIdle": z.object({ includeToolWindows: z.boolean().optional() }),
  "accounts.setIdleMinutes": z.object({ minutes: z.number().int().min(0).max(120) }),
  "__test.freeze": z.object({ ms: z.number().int().min(1).max(30000) }),
  /**
   * Build 4.0 E2E: the next `times` calls of one command answer late and/or with an error, so the screens' slow and
   * failed states can be reached. Without `times` it only reads; the answer is how often the command was called since
   * it was last set.
   */
  "__test.ipc": z.object({ cmd: z.string().min(1).max(64), times: z.number().int().min(0).max(100).optional(), delayMs: z.number().int().min(0).max(60_000).optional(), fail: z.string().min(1).max(200).optional() }),
  "__test.script": z.object({ accountId: id, steps: z.array(z.record(z.string(), z.unknown())).max(20) }),
  "__test.metrics": z.object({}),
  "__test.trayQuit": z.object({}),
  "__test.navigate": z.object({ route: z.string().max(200) }),
  "__test.activateToast": z.object({ route: z.string().max(200), fromThisRun: z.boolean() }),
  "__test.setCaps": z.object({ accountId: id, caps: z.record(z.string(), z.boolean()) }),
  "__test.seed": z.object({ jobs: z.number().int().min(0).max(5000), assets: z.number().int().min(0).max(20000) }),
  "__test.setVerified": z.object({ caps: z.record(z.string(), z.boolean()) }),
  // Build 6.16 (v1.0.22) — Local Unpacked Chrome Extension Manager for Built-in Browser Windows (Muse / Canva / External)
  "extensions.list": z.object({}),
  "extensions.pickAndAdd": z.object({ scope: z.enum(["all", "muse", "canva", "external"]).optional() }),
  "extensions.addDir": z.object({ dirPath: z.string().min(1).max(1_000), scope: z.enum(["all", "muse", "canva", "external"]).optional() }),
  "extensions.update": z.object({ id, enabled: z.boolean().optional(), scope: z.enum(["all", "muse", "canva", "external"]).optional() }),
  "extensions.remove": z.object({ id }),
  "extensions.openUi": z.object({ id, page: z.enum(["popup", "options"]).optional() }),

  // Build 6.18 (v1.0.24) — Life Helper: Eye-Care Timer, Full-Screen Running Cat Saver, Warm Filter & Safe Scheduled Shutdown
  "wellness.status": z.object({}),
  "wellness.updateConfig": z.object({
    eyeEnabled: z.boolean().optional(),
    workMinutes: z.number().int().min(5).max(120).optional(),
    breakSeconds: z.number().int().min(15).max(900).optional(),
    warnBeforeSec: z.number().int().min(0).max(120).optional(),
    catTheme: z.enum(["orange_meadow", "white_starry", "tuxedo_cloud"]).optional(),
    strictHoldExit: z.boolean().optional(),
    multiDisplay: z.boolean().optional(),
    warmFilter: z.enum(["off", "mild", "medium", "strong"]).optional(),
  }),
  "wellness.pauseEye": z.object({}),
  "wellness.resumeEye": z.object({}),
  "wellness.resetEye": z.object({}),
  "wellness.triggerBreakNow": z.object({ previewOnly: z.boolean().optional() }),
  "wellness.snoozeBreak": z.object({ minutes: z.number().int().min(1).max(30).optional() }),
  "wellness.skipBreak": z.object({}),
  "wellness.scheduleShutdown": z.object({
    action: z.enum(["shutdown", "sleep", "lock"]),
    mode: z.enum(["countdown", "clock"]),
    minutes: z.number().int().min(1).max(720).optional(),
    clockTime: z.string().max(10).optional(),
    waitForJobs: z.boolean().optional(),
  }),
  "wellness.cancelShutdown": z.object({}),
  "wellness.delayShutdown": z.object({ minutes: z.number().int().min(5).max(180).optional() }),
  "wellness.previewShutdownWarning": z.object({ action: z.enum(["shutdown", "sleep", "lock"]).optional() }),

  "__test.quota": z.object({
    accountId: id,
    text: z.string().max(2000).nullable().optional(),
    delayMs: z.number().int().min(0).max(20000).optional(),
    /** Shift the stored snapshot back in time (stale state, R75), without touching the fake panel. */
    ageMs: z.number().int().min(0).max(30 * 86_400_000).optional(),
  }),
  "__test.gw": z.object({
    accountId: id,
    steps: z.array(z.record(z.string(), z.unknown())).max(40).optional(),
    completeMs: z.number().int().min(0).max(600_000).optional(),
    replyText: z.string().max(100_000).optional(),
    replyChoices: z.array(z.object({ options: z.array(z.string().min(1).max(2000)).min(1).max(20) })).max(20).optional(),
    /** Files the fake Muse returns with every answer on this account (E2E of chat outputs). */
    replyFiles: z.array(z.object({ name: z.string().min(1).max(200), mime: z.string().min(1).max(100), text: z.string().max(100_000) })).max(5).optional(),
  }),
  /** Build 4.0 E2E: put files into (or take them out of) the fake Muse home folder of an account; answers every path it holds. */
  "__test.museFs": z.object({
    accountId: id,
    files: z.array(z.object({ path: z.string().min(1).max(400), text: z.string().max(200_000) })).max(60).optional(),
    drop: z.array(z.string().min(1).max(400)).max(60).optional(),
    /** Paths whose text the answer should carry (read-back of what a change of account wrote). */
    read: z.array(z.string().min(1).max(400)).max(60).optional(),
    /** Answers the fake Muse gets wrong on purpose (a write that fails, a read with no reply), to reach “Thử lại”. */
    faults: z
      .array(
        z.object({
          route: z.enum(["list", "stat", "write", "delete", "read", "raw"]),
          path: z.string().min(1).max(400).optional(),
          status: z.number().int().min(100).max(599).nullable().optional(),
          lost: z.boolean().optional(),
          applied: z.boolean().optional(),
          times: z.number().int().min(1).max(50).optional(),
          skip: z.number().int().min(0).max(50).optional(),
        }),
      )
      .max(10)
      .optional(),
  }),
  "__test.vibes": z.object({ accountId: id, steps: z.array(z.record(z.string(), z.unknown())).max(20).optional(), me: z.array(z.unknown()).max(10).optional() }),
  /** Build 3.2 E2E: show the account's real Muse window (the takeover path) on a page, hide it, read or close its extra pages. */
  "__test.extra": z.object({ accountId: id, op: z.enum(["open", "state", "hide", "close"]), url: z.string().max(500).optional(), keepTabs: z.boolean().optional() }),
} as const;

export type CommandName = keyof typeof COMMANDS;
export type CommandInput<K extends CommandName> = z.infer<(typeof COMMANDS)[K]>;

export const SETTINGS_VALIDATORS: Record<string, z.ZodTypeAny> = {
  /** Build 1.0 key kept for old clients; the per-account cap now lives on each account (R98). */
  perAccountConcurrency: z.number().int().min(1).max(20),
  /** Build 2.0 R99 — app total over both paths. */
  globalConcurrency: z.number().int().min(1).max(100),
  concurrencyUiPages: z.number().int().min(1).max(8),
  bridgeHttpEnabled: z.boolean(),
  preSubmitRetries: z.number().int().min(0).max(2),
  notifications: z.boolean(),
  launchAtLogin: z.boolean(),
  displayMode: z.enum(["auto", "full", "light", "solid"]),
  themeMode: z.enum(["system", "light", "dark"]),
  onboardingStep: z.number().int().min(0).max(4),
  riskAccepted: z.boolean(),
  lastRoute: z.string().max(300),
  closeToTrayExplained: z.boolean(),
  extendMaxSteps: z.number().int().min(1).max(60),
  language: z.enum(["zh", "en"]),
  updateCheck: z.boolean(),
  allowSystemNetwork: z.boolean(),
};

export type CommandResult = { ok: true; data: unknown } | { ok: false; error: string; code?: string };

export interface EventBatchItem {
  type: string;
  payload: unknown;
  rev: number;
}
