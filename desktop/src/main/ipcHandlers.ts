import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { COMMANDS, SETTINGS_VALIDATORS, type CommandName, type CommandResult } from "../shared/ipc";
import { redact } from "../shared/redact";
import { suggestProxy } from "../shared/proxyShare";
import { isValidLoginEmail } from "../shared/accountBulk";
import { publicJob } from "../shared/jobMachine";
import { canOpenFile, safeHttpUrl } from "../shared/chat";
import type { Settings, Site } from "../shared/types";
import { CommandError, type Coordinator } from "./coordinator";
import type { Services } from "./services";
import type { ApiController } from "./api/controller";
import { canWriteDir } from "./paths";
import { seedDataset } from "./testSeed";
import { SKILL_SOURCES, SKILL_ZIP_NAME, skillZip } from "@content/skill";
import { installSkill, SkillInstallError, skillTargetInfo } from "./skillInstall";
import { UpdateError, type Updater } from "./updater";
import { StaffIpc } from "./employee/ipc";
import type { Staff } from "./employee/wire";
import { PortalIpc } from "./portal/ipc";
import type { PortalService } from "./portal/service";
import { WorkflowIpc } from "./workflow/ipc";
import type { BrowserBridge } from "./workflow/browserBridge";
import type { WorkflowEngine } from "./workflow/engine";
import type { WorkflowService } from "./workflow/service";
import type { ExternalAccountService } from "./externalAccounts";
import type { ExternalAccountState, ExternalAspectRatio, ExternalJobKind, ExternalPlatform, ExternalTransport } from "../shared/externalAccounts";
import type { VoiceService } from "./voiceService";
import type { FirefoxBridgeService } from "./firefoxBridge";
import type { AutoApproverService } from "./autoApprover";
import type { AutoApproverConfig } from "../shared/autoApprover";
import type { FirefoxInteropPermissionPolicy, FirefoxPlatform, ProCreationParams } from "../shared/firefoxBridge";
import type { KeePassService } from "./keepassService";
import type { CookieSyncService } from "./cookieSyncService";
import type { BrowserExtensionService } from "./browserExtensionService";
import type { WellnessService } from "./wellnessService";
import type { ExtensionScope } from "../shared/browserExtensions";
import type { PowerAction, ShutdownMode, WellnessConfig } from "../shared/wellness";
import type { AccountWindowStats } from "../shared/idleHibernation";
import type { InteropAccountRecord } from "../shared/cookieSync";
import { EXTERNAL_PLATFORM_META, VALID_EXTERNAL_PLATFORMS, type ExternalPlatform as ExtPlat } from "../shared/externalAccounts";
import type { WebContents } from "electron";

// Command dispatcher: schema-validated input → coordinator/services (AC-SEC-02). Unknown commands are rejected.

export interface ShellOps {
  minimize(): void;
  toggleMaximize(): void;
  closeWindow(): void;
  quit(force: boolean): { needsConfirm: boolean; running: number };
  quitInfo(): { running: number };
  openFileDialog(kind: "batch" | "image" | "proxy" | "chat" | "employee" | "kdbx" | "keyfile" | "backup"): Promise<string | null>;
  pickFilesDialog?(kind: "mindmap" | "images" | "pack"): Promise<string[]>;
  pickExecutable?(): Promise<string | null>;
  saveFileDialog(defaultName: string, ext: "csv" | "zip" | "md" | "opml" | "json" | "html" | "doc"): Promise<string | null>;
  copyText?(text: string): void;
  accountWebContents?(targetKind: "muse" | "external", accountId: string): WebContents | null;
  accountPartition?(targetKind: "muse" | "external", accountId: string): string | null;
  windowStats?(): AccountWindowStats;
  hibernateIdle?(includeToolWindows?: boolean): { hibernated: number; stats: AccountWindowStats };
  setIdleMinutes?(minutes: number): AccountWindowStats;
  pickDirectory(): Promise<string | null>;
  openPath(p: string): Promise<string>;
  showItemInFolder(p: string): void;
  copyFile(p: string, mime: string): void;
  setLoginItem(on: boolean): void;
  dataDir(): string;
  previewStart(id: string): void;
  showAccountWindow(id: string, site?: "muse" | "vibes"): void;
  previewStop(id: string): void;
  testScript?(accountId: string, steps: Record<string, unknown>[]): void;
  /** Test mode: script the fake Vibes of one account (errors, session answers). */
  testVibes?(accountId: string, steps: Record<string, unknown>[] | undefined, me: unknown[] | undefined): void;
  /** Test mode: what the fake Usage panel shows (`null` = default, `"fail"` = the read fails). */
  testQuota?(accountId: string, text: string | null, delayMs?: number): void;
  testGw?(accountId: string, steps: Record<string, unknown>[] | undefined, opts?: { completeMs?: number; replyText?: string; replyChoices?: import("../shared/museChoices").MuseChoice[]; replyFiles?: { name: string; mime: string; text: string }[] }): void;
  /** Test mode: seed or remove files in an account's fake Muse home folder; returns its file paths. */
  testMuseFs?(accountId: string, files?: { path: string; text: string }[], drop?: string[], read?: string[], faults?: Record<string, unknown>[]): { paths: string[]; texts: Record<string, string | null> };
  /** Same function the tray menu "Thoát" calls (AC-APP-03 E2E). */
  trayQuit?(): void;
  /** Same function a notification click calls: show the window and open a route. */
  showRoute?(route: string): void;
  /** Same function a Windows toast activation calls, for a toast of this run or of an older run (AC-VIB-10). */
  activateToast?(route: string, fromThisRun: boolean): void;
  metrics?(): unknown;
  /** Test mode (Build 3.2): the account's real Muse window and its popups/tabs — same functions takeover and sign-in use. */
  testExtra?(accountId: string, op: "open" | "state" | "hide" | "close", arg: { url?: string; keepTabs?: boolean }): Promise<unknown>;
  flushEvents?(): void;
  /** Opens an http(s) URL in the default browser (only URLs built by the main process). */
  openUrl?(url: string): Promise<void>;
  /** The user's home folder (Claude Code skills live under it); test mode may point it at a scratch folder. */
  homeDir?(): string;
}

export class IpcDispatcher {
  private readyLogged = false;
  constructor(
    private coord: Coordinator,
    private svc: Services,
    private sh: ShellOps,
    private opts: {
      testMode: boolean;
      log: (level: "info" | "warn" | "error", scope: string, msg: string, data?: Record<string, unknown>) => void;
      api?: ApiController;
      /** Main-process start-up phases (ms since process start), logged with the first frame. */
      startupPhases?: () => Record<string, number>;
      /** Called once when the renderer reports its first frame. */
      onFirstFrame?: () => void;
      /** Build 3.3 — update check/download/install and rollback. */
      updater?: Updater;
      /** Build 4.0 — employees and their tasks (the same services the agent API uses). */
      staff?: Staff | null;
      /** Build 5.2 — Cloudflare Client Portal integration. */
      portal?: PortalService | null;
      /** Build 6.0 — Fusion-style node-graph workflow canvas. */
      workflow?: WorkflowService | null;
      /** Build 6.2 — Live workflow runner, approvals & rework loops. */
      workflowEngine?: WorkflowEngine | null;
      /** Build 6.16 (v1.0.22) — Local unpacked Chrome extension loader for built-in browser sessions. */
      browserExtensions?: BrowserExtensionService | null;
      /** Build 6.18 (v1.0.24) — Eye-care break timer, running cat saver & safe scheduled shutdown. */
      wellness?: WellnessService | null;
      /** Build 6.3 — Local browser detector, CDP bridge & persistent tool web sessions. */
      browsers?: BrowserBridge | null;
      /** Build 6.8 — Multi-platform external account pool (ChatGPT, Flow/Google, Arena AI, Hedra, Social/Web). */
      externalAccounts?: ExternalAccountService | null;
      /** Build 6.11 — Privacy-first in-app voice input & Whisper transcription. */
      voice?: VoiceService | null;
      /** Build 6.13 — Local loopback bridge to Firefox Multi-Account Manager. */
      firefoxBridge?: FirefoxBridgeService | null;
      /** Build 6.13 — Native Auto-Approver & Domain Firewall. */
      autoApprover?: AutoApproverService | null;
      /** Build 6.14 — Pure in-memory KeePass (.kdbx) unlock & click-to-fill. */
      keepass?: KeePassService | null;
      /** Build 6.14 — Burn-after-reading Cookie sync & Firefox-compatible encrypted account backup. */
      cookieSync?: CookieSyncService | null;
      /** Optional fetch implementation for safe public URL image previews on Mind-Map cards. */
      fetchImpl?: typeof fetch;
    },
  ) {
    this.staffIpc = opts.staff ? new StaffIpc(opts.staff, sh) : null;
    this.portalIpc = new PortalIpc(opts.portal);
    this.workflowIpc = new WorkflowIpc(opts.workflow, opts.workflowEngine, sh, opts.browsers, svc, opts.fetchImpl);
  }
  private readonly staffIpc: StaffIpc | null;
  private readonly portalIpc: PortalIpc;
  private readonly workflowIpc: WorkflowIpc;
  /** `__test.ipc`: per command, how many more calls answer late or with an error, and how often it was called. */
  private readonly testIpc = new Map<string, { left: number; delayMs: number; fail: string | null; hits: number }>();

  private home(): string {
    return this.sh.homeDir?.() ?? os.homedir();
  }

  private mustUpdater(): Updater {
    if (!this.opts.updater) throw new CommandError("Kiểm tra bản mới chưa sẵn sàng", "unavailable");
    return this.opts.updater;
  }

  private mustApi(): ApiController {
    if (!this.opts.api) throw new CommandError("API cho agent chưa sẵn sàng", "unavailable");
    return this.opts.api;
  }

  private mustExtAccounts(): ExternalAccountService {
    if (!this.opts.externalAccounts) throw new CommandError("Kho tài khoản đa nền tảng chưa sẵn sàng", "unavailable");
    return this.opts.externalAccounts;
  }

  async dispatch(name: string, raw: unknown): Promise<CommandResult> {
    // AC-SEC-02: refuse, log a warning (command name only — never the payload), and never run anything.
    const shown = String(name).replace(/[^\w.-]/g, "?").slice(0, 64);
    if (!Object.prototype.hasOwnProperty.call(COMMANDS, name) || (name.startsWith("__test.") && !this.opts.testMode)) {
      this.opts.log("warn", "ipc", "rejected unknown command", { name: shown });
      return { ok: false, error: "Lệnh không hợp lệ", code: "unknown_command" };
    }
    const schema = COMMANDS[name as CommandName];
    const parsed = schema.safeParse(raw ?? {});
    if (!parsed.success) {
      this.opts.log("warn", "ipc", "rejected invalid input", { name: shown, issues: parsed.error.issues.length });
      return { ok: false, error: "Dữ liệu gửi lên không hợp lệ", code: "invalid_input" };
    }
    if (this.opts.testMode && !name.startsWith("__test.")) {
      const f = this.testIpc.get(name);
      if (f) {
        f.hits++;
        if (f.left > 0) {
          f.left--;
          if (f.delayMs) await new Promise((r) => setTimeout(r, f.delayMs));
          if (f.fail) return { ok: false, error: f.fail, code: "internal" };
        }
      }
    }
    try {
      const data = await this.run(name as CommandName, parsed.data as Record<string, never>);
      return { ok: true, data: data ?? null };
    } catch (e) {
      if (e instanceof CommandError) return { ok: false, error: e.message, code: e.code };
      this.opts.log("error", "ipc", "command failed", { name, error: redact(e) });
      return { ok: false, error: "Có lỗi không mong muốn, anh thử lại giúp em", code: "internal" };
    }
  }

  /** Updater refusals carry a Vietnamese message the UI translates, like CommandError. */
  private async updateCall<T>(fn: () => T | Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof UpdateError) throw new CommandError(e.message, e.code);
      throw e;
    }
  }

  private async run(name: CommandName, i: Record<string, never>): Promise<unknown> {
    const c = this.coord;
    const s = this.svc;
    const a = i as unknown as Record<string, unknown> & { id: string; jobId: string; assetId: string };
    if (StaffIpc.handles(name)) {
      if (!this.staffIpc) throw new CommandError("Nhân viên chưa sẵn sàng", "unavailable");
      return this.staffIpc.run(name, a);
    }
    if (PortalIpc.handles(name)) {
      return this.portalIpc.run(name, a);
    }
    if (WorkflowIpc.handles(name)) {
      return this.workflowIpc.run(name, a);
    }
    switch (name) {
      case "app.snapshot":
        return {
          ...c.snapshot(),
          ...(this.opts.api ? { api: this.opts.api.status() } : {}),
          ...(this.opts.updater ? { update: this.opts.updater.status() } : {}),
          // Read after the coordinator's part, so its `rev` is never older than an employee in the list.
          employees: this.opts.staff?.employees.list() ?? [],
          groups: this.opts.staff?.groups?.listGroups() ?? [],
          groupSessions: this.opts.staff?.groups?.listSessions() ?? [],
          portalConfig: this.opts.portal?.getConfig(),
          portalOrders: this.opts.portal?.listOrders() ?? [],
          workflowGraph: this.opts.workflow?.getGraph(),
          externalAccounts: this.opts.externalAccounts?.listAccounts() ?? [],
          externalJobs: this.opts.externalAccounts?.listJobs(80) ?? [],
        };
      case "app.ping":
        return { t: Date.now() };
      case "app.markReady": {
        // §5 start-up budget: process start → first interactive frame, written to the local log only.
        const processMs = Math.round(process.uptime() * 1000);
        const first = !this.readyLogged;
        this.readyLogged = true;
        // Renderer phases (ms since the renderer's own time origin): bundle running, snapshot back, first frame.
        const rendererPhases = a.scriptMs !== undefined && a.snapMs !== undefined ? { script: Math.round(Number(a.scriptMs)), snapshot: Math.round(Number(a.snapMs)), frame: Math.round(Number(a.ms)) } : undefined;
        this.opts.log("info", "app", first ? "startup" : "renderer reload", {
          processMs,
          rendererMs: Math.round(Number(a.ms)),
          ...(first && this.opts.startupPhases ? { phases: this.opts.startupPhases() } : {}),
          ...(rendererPhases ? { rendererPhases } : {}),
        });
        if (first) this.opts.onFirstFrame?.();
        return { processMs, first };
      }
      case "app.setRoute":
        c.setSetting("lastRoute", String(a.route));
        return null;
      case "app.dismissRecovered":
        c.dismissRecovered();
        return null;
      case "app.quit":
        return this.sh.quit(!!a.force);
      case "app.quitInfo":
        return this.sh.quitInfo();
      case "app.trayExplained":
        c.setSetting("closeToTrayExplained", true);
        return null;
      case "app.openUrl": {
        const url = String(a.url);
        if (!safeHttpUrl(url)) throw new CommandError("Chỉ mở được liên kết http hoặc https", "validation");
        await this.sh.openUrl?.(url);
        return null;
      }
      case "win.minimize":
        return this.sh.minimize();
      case "win.maximize":
        return this.sh.toggleMaximize();
      case "win.close":
        return this.sh.closeWindow();

      // ---------- jobs
      case "job.create": {
        const ids = await c.createJobs(i as never);
        // §5: the new card must show ≤ 100 ms after Send, so skip the 100 ms event coalescing for this one.
        this.sh.flushEvents?.();
        return ids;
      }
      case "job.cancel":
        return c.cancelJob(a.jobId);
      case "job.retry":
        return c.retryJob(a.jobId);
      case "job.retryNow":
        return c.retryNow(a.jobId);
      case "job.prioritize":
        return c.prioritize(a.jobId);
      case "job.changeAccount":
        return c.changeAccount(a.jobId, String(a.accountPref));
      case "job.resolveReview":
        return c.resolveReview(a.jobId, a.resolution as "import" | "resend" | "dismiss");
      case "job.get":
        return c.jobDetail(a.jobId);
      case "job.query": {
        const page = c.repo.queryJobs(i as never);
        const assets = c.repo.assetsForJobs(page.items.map((j) => j.id));
        // R96: rows pass through publicJob so main-only ids (Muse conversation, reconcile baseline) never reach the renderer.
        return { ...page, items: page.items.map((j) => ({ ...publicJob(j), assets: assets.get(j.id) ?? [] })) };
      }
      case "job.stateCounts":
        return c.repo.stateCounts((a.batchId as string | null | undefined) ?? undefined, a.search as string | undefined);
      case "job.markFailedSeen":
        c.markFailedSeen();
        return null;

      // ---------- batches
      case "batch.parse":
        return s.parseBatch(String(a.text), a.defaults as never, a.fileName as string | undefined, a.baseDir as string | undefined);
      case "batch.pickFile": {
        const f = await this.sh.openFileDialog("batch");
        if (!f) return null;
        const st = fs.statSync(f);
        if (st.size > 5 * 1024 * 1024) throw new CommandError("Tệp lớn hơn 5 MB");
        const text = fs.readFileSync(f, "utf8");
        return { text, fileName: path.basename(f), baseDir: path.dirname(f) };
      }
      case "batch.saveDraft":
        return c.saveDraft(i as never);
      case "batch.start":
        return s.startBatch(a.id);
      case "batch.pause":
        return c.pauseBatch(a.id);
      case "batch.resume":
        return c.resumeBatch(a.id);
      case "batch.cancelRemaining":
        return c.cancelRemaining(a.id);
      case "batch.retryFailed":
        return c.retryFailed(a.id);
      case "batch.delete":
        c.deleteDraft(a.id);
        return null;
      case "batch.exportCsv": {
        const { name: bn, csv } = s.batchCsv(a.id);
        const f = await this.sh.saveFileDialog(`${bn}.csv`, "csv");
        if (!f) return null;
        fs.writeFileSync(f, csv, "utf8");
        return { path: f };
      }
      case "batch.openFolder":
        await this.sh.openPath(s.batchFolder(a.id));
        return null;
      case "batch.fromAssets":
        return s.batchFromAssets(a.assetIds as string[]);

      // ---------- references
      case "reference.pick": {
        const f = await this.sh.openFileDialog("image");
        return f ? s.addReferencePath(f) : null;
      }
      case "reference.addPath":
        return s.addReferencePath(String(a.filePath));
      case "reference.addBytes": {
        const m = /^data:([^;]+);base64,(.*)$/s.exec(String(a.data));
        const bytes = Buffer.from(m ? m[2] : String(a.data), "base64");
        return s.addReferenceBytes(bytes, (a.name as string) || "Ảnh dán");
      }
      case "reference.fromAsset":
        return s.referenceFromAsset(a.assetId);

      // ---------- accounts
      case "account.add":
        return c.addAccount(i as never);
      case "account.bulkImport": {
        const text = String(a.text ?? "");
        const createEmployees = !!a.createEmployees;
        const assignDistinctProxies = a.assignDistinctProxies !== false;
        const staffEmployees = createEmployees && this.opts.staff ? this.opts.staff.employees : null;
        return c.bulkImportAccounts({
          text,
          assignDistinctProxies,
          createEmployee: staffEmployees
            ? (alias, email) => staffEmployees.create({ name: alias, description: email ? `Muse (${email})` : "" }).id
            : undefined,
        });
      }
      case "account.loginHints":
        return c.loginEmailHints();
      case "account.loginWebmails":
        return c.loginWebmailUrls();
      case "account.setLoginHint": {
        const rawEmail = a.email == null ? "" : String(a.email).trim();
        if (rawEmail && !isValidLoginEmail(rawEmail)) {
          throw new CommandError("Địa chỉ email không hợp lệ", "validation");
        }
        return c.setLoginEmailHint(a.id, rawEmail || null);
      }
      case "account.rename":
        return c.renameAccount(a.id, String(a.alias), a.avatar as number | undefined);
      case "account.remove":
        return c.removeAccount(a.id, !!a.force);
      case "account.setMediaWhenStaffed":
        return c.setMediaWhenStaffed(a.id, !!a.on);
      case "account.pause":
        return c.pauseAccount(a.id);
      case "account.resume":
        return c.resumeAccount(a.id);
      case "account.setProxy":
        return c.setAccountProxy(a.id, a.proxyId == null ? null : String(a.proxyId), !!a.force);
      case "account.cancelProxyChange":
        c.cancelProxyChange(a.id);
        return null;
      case "account.openLogin":
        return c.openLogin(a.id, a.site as "muse" | "vibes" | undefined);
      case "account.cancelLogin":
        c.cancelLogin(a.id);
        return null;
      case "account.skipLoginStep":
        c.skipLoginStep(a.id);
        return null;
      case "account.loginCheckNow":
        c.loginCheckNow(a.id);
        return null;
      case "account.loginState":
        return c.loginState(a.id);
      case "account.showWindow":
        if (a.site === "vibes" && !c.supportsVibes()) throw new CommandError("Vibes đã được bỏ khỏi New-muse", "unavailable");
        this.sh.showAccountWindow(a.id, a.site as "muse" | "vibes" | undefined);
        return null;
      case "account.checkSession":
        return c.checkSession(a.id);
      case "account.previewStart":
        this.sh.previewStart(a.id);
        return null;
      case "account.previewStop":
        this.sh.previewStop(a.id);
        return null;
      case "account.takeoverStart":
        return c.takeoverStart(a.id, a.mode as "afterCurrent" | "now", (a.site as "muse" | "vibes" | undefined) ?? "muse");
      case "account.takeoverEnd":
        return c.takeoverEnd(a.id);
      case "account.readQuota":
        return c.readQuota(a.id);
      case "account.exitIp":
        return c.exitIp(a.id);
      case "account.suggestProxy": {
        const free = suggestProxy(c.repo.listProxies(), c.repo.listAccounts());
        return { proxyId: free?.id ?? null };
      }

      case "account.checkVibes":
        return c.checkVibes(a.id);
      case "account.setVibesEnabled":
        return c.setVibesEnabled(a.id, !!a.enabled);
      case "account.acceptVibesIdentity":
        return c.acceptVibesIdentity(a.id);
      case "account.setExecution":
        return c.setExecution(a.id, { mode: a.mode as "auto" | "http" | "ui", maxConcurrent: Number(a.maxConcurrent), uiMaxConcurrent: Number(a.uiMaxConcurrent) });
      case "account.probeHttp":
        return c.probeHttp(a.id);
      case "bridge.checkNow":
        return c.bridgeCheckNow();

      // ---------- Hỏi đáp (Build 2.0)
      case "chat.create": {
        const id = c.createChatJob(i as never);
        this.sh.flushEvents?.();
        return c.jobDetail(id);
      }
      case "chat.pickAttachment": {
        const f = await this.sh.openFileDialog("chat");
        return f ? s.addChatAttachmentPath(f) : null;
      }
      case "chat.attachPath":
        return s.addChatAttachmentPath(String(a.filePath));
      case "chat.attachBytes": {
        const m = /^data:([^;]+);base64,(.*)$/s.exec(String(a.data));
        return s.addChatAttachmentBytes(Buffer.from(m ? m[2] : String(a.data), "base64"), String(a.name));
      }
      case "chat.conversation":
        return c.conversationView(String(a.conversationId));
      case "chat.readText":
        return s.readChatText(a.assetId);

      // ---------- Kéo dài (F16)
      case "extend.start": {
        const r = c.startExtend(i as never);
        this.sh.flushEvents?.();
        return r;
      }
      case "chain.get":
        return c.chainDetail(a.id);
      case "chain.list":
        return c.listChains();
      case "chain.cancel":
        return c.cancelChain(a.id);
      case "chain.continue":
        return c.continueChain(a.id);

      // ---------- proxies
      case "proxy.import":
        return c.importProxies(String(a.text));
      case "proxy.pickFile": {
        const f = await this.sh.openFileDialog("proxy");
        if (!f) return null;
        if (fs.statSync(f).size > 1024 * 1024) throw new CommandError("Tệp lớn hơn 1 MB");
        return c.importProxies(fs.readFileSync(f, "utf8"));
      }
      case "proxy.test":
        await c.testProxy(a.id);
        return c.repo.getProxy(a.id);
      case "proxy.testMany":
        return c.testProxies(a.ids as string[]);
      case "proxy.testAll":
        return c.testAllProxies();
      case "proxy.remove":
        c.removeProxy(a.id);
        return null;
      case "proxy.removeMany":
        return c.removeProxies(a.ids as string[]);
      case "proxy.unassign":
        c.unassignProxy(a.id);
        return null;

      // ---------- library
      case "library.query":
        return c.repo.queryAssets(i as never);
      case "library.facets":
        return c.repo.libraryFacets();
      case "library.reveal":
        this.sh.showItemInFolder(s.mustAssetFile(a.assetId).path);
        return null;
      case "library.open": {
        const file = s.mustAssetFile(a.assetId);
        // R84 — a chat output that Windows could run or script is never opened from the app, only shown in its folder.
        if (file.kind === "file" && !canOpenFile(file.filename ?? path.basename(file.path))) throw new CommandError("Loại tệp này có thể chạy chương trình nên app không mở — bấm “Mở thư mục” để xem", "unsupported_file");
        const err = await this.sh.openPath(file.path);
        if (err) throw new CommandError("Windows không mở được tệp này");
        return null;
      }
      case "library.copyFile": {
        const asset = s.mustAssetFile(a.assetId);
        this.sh.copyFile(asset.path, asset.mime);
        return null;
      }
      case "library.trash":
        return s.trash(a.assetIds as string[]);
      case "library.favorite":
        return s.favorite(a.assetId, !!a.value);
      case "library.rescan":
        return s.rescan();
      case "library.get":
        return c.repo.getAsset(a.assetId);

      // ---------- settings
      case "settings.set": {
        const key = String(a.key) as keyof Settings;
        const v = SETTINGS_VALIDATORS[key]?.safeParse(a.value);
        if (!v?.success) throw new CommandError("Giá trị cài đặt không hợp lệ");
        if (key === "launchAtLogin") this.sh.setLoginItem(!!v.data);
        if (key === "concurrencyUiPages" && Number(v.data) > c.settings().globalConcurrency) throw new CommandError("Số trang giao diện không được lớn hơn tổng việc cùng lúc");
        return c.setSetting(key, v.data as never);
      }
      case "settings.pickLibraryDir": {
        const dir = await this.sh.pickDirectory();
        if (!dir) return null;
        if (!canWriteDir(dir)) throw new CommandError("Không ghi được vào thư mục này — chọn thư mục khác", "not_writable");
        return c.setSetting("libraryDir", dir);
      }
      case "settings.openDataDir":
        await this.sh.openPath(this.sh.dataDir());
        return null;
      case "diagnostics.export": {
        const zip = s.diagnosticsZip();
        const d = new Date();
        const f = await this.sh.saveFileDialog(`New-muse-chan-doan-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}.zip`, "zip");
        if (!f) return null;
        fs.writeFileSync(f, zip);
        return { path: f, bytes: zip.length };
      }
      case "engine.clearUiChanged":
        c.clearUiChanged(undefined, a.site as Site | undefined);
        return null;

      // ---------- agent API (§4.8)
      case "api.status":
        return this.mustApi().status();
      case "api.setEnabled":
        return this.mustApi().setEnabled(!!a.enabled);
      case "api.setPort":
        return this.mustApi().setPort(Number(a.port));
      case "api.setAccess":
        return this.mustApi().setAccess(a.access as never, !!a.confirmInternet);
      case "api.setNamedTunnel":
        return this.mustApi().setNamedTunnel({ hostname: String(a.hostname), token: (a.token as string | null | undefined) ?? undefined });
      case "api.clearTunnelToken":
        return this.mustApi().clearTunnelToken();
      case "api.retryTunnel":
        return this.mustApi().retryTunnel();
      case "api.setDomain":
        return this.mustApi().setDomain({
          enabled: !!a.enabled,
          host: a.host === undefined ? undefined : String(a.host),
          proxy: a.proxy as "managed" | "external" | undefined,
          confirmInternet: !!a.confirmInternet,
        });
      case "api.domainRetry":
        return this.mustApi().domainRetry();
      case "api.domainCheck":
        return this.mustApi().domainCheck();
      case "api.createKey":
        return this.mustApi().createKey(String(a.name), a.scope as never);
      case "api.revokeKey":
        return this.mustApi().revokeKey(String(a.id));
      case "api.revokeClient":
        return this.mustApi().revokeClient(String(a.id));
      case "api.dismissConsent":
        return this.mustApi().dismissConsent(String(a.id));
      case "api.requestLog":
        return this.mustApi().requestLog(a.limit === undefined ? 50 : Number(a.limit));
      // ---------- Build 3.3 updates (AC-UPD, AC-RBK)
      case "update.status":
        return this.mustUpdater().status();
      case "update.check":
        return this.mustUpdater().check();
      case "update.download":
        return this.updateCall(() => this.mustUpdater().download());
      case "update.cancel":
        return this.mustUpdater().cancelDownload();
      case "update.install":
        return this.updateCall(() => this.mustUpdater().install(!!a.force));
      case "update.rollback":
        return this.updateCall(() => this.mustUpdater().rollback(!!a.force));
      case "update.dismissJustUpdated":
        return this.mustUpdater().dismissJustUpdated();
      case "update.openPage": {
        const page = this.mustUpdater().status().latest?.page;
        if (!page || !safeHttpUrl(page)) throw new CommandError("Chưa có trang tải về — hãy kiểm tra bản mới trước", "no_page");
        await this.sh.openUrl?.(page);
        return null;
      }

      case "api.openDocs": {
        const st = this.mustApi().status();
        if (!st.localUrl) throw new CommandError("API đang tắt");
        await this.sh.openUrl?.(`${st.localUrl}/v1/openapi.json`);
        return null;
      }

      // ---------- Agent Skill (Build 3.0 R3-SKILL.5/6)
      case "skill.info":
        return skillTargetInfo(this.home());
      case "skill.install": {
        const enc = new TextEncoder();
        const files = Object.entries(SKILL_SOURCES).map(([name, text]) => ({ name, data: enc.encode(text) }));
        try {
          return installSkill(this.home(), files, { replace: a.replace === true });
        } catch (e) {
          if (e instanceof SkillInstallError) throw new CommandError(e.message, e.code === "exists" ? "conflict" : e.code === "unsafe_path" ? "validation" : "io");
          throw e;
        }
      }
      case "skill.saveZip": {
        const f = await this.sh.saveFileDialog(SKILL_ZIP_NAME, "zip");
        if (!f) return null;
        const zip = skillZip();
        fs.writeFileSync(f, zip);
        return { path: f, bytes: zip.length };
      }

      // ---------- Build 6.8 — Multi-Platform External Account Pool & Jobs
      case "extAccount.list":
        return this.mustExtAccounts().listAccounts(a.platform as ExternalPlatform | undefined);
      case "extAccount.create":
        return this.mustExtAccounts().createAccount({
          platform: a.platform as ExternalPlatform,
          alias: String(a.alias),
          avatar: a.avatar as number | undefined,
          transport: a.transport as ExternalTransport | undefined,
          webUrl: a.webUrl as string | undefined,
          apiBaseUrl: a.apiBaseUrl as string | undefined,
          model: a.model as string | undefined,
          proxyId: (a.proxyId as string | null | undefined) ?? null,
          cdpPort: a.cdpPort as number | undefined,
          watchDir: a.watchDir as string | undefined,
          note: a.note as string | undefined,
          apiKey: (a.apiKey as string | null | undefined) ?? null,
        });
      case "extAccount.update":
        return this.mustExtAccounts().updateAccount(String(a.id), {
          alias: a.alias as string | undefined,
          avatar: a.avatar as number | undefined,
          transport: a.transport as ExternalTransport | undefined,
          webUrl: a.webUrl as string | undefined,
          apiBaseUrl: a.apiBaseUrl as string | undefined,
          model: a.model as string | undefined,
          proxyId: a.proxyId as string | null | undefined,
          cdpPort: a.cdpPort as number | undefined,
          watchDir: a.watchDir as string | undefined,
          note: a.note as string | undefined,
          state: a.state as ExternalAccountState | undefined,
        });
      case "extAccount.setSecret":
        return this.mustExtAccounts().setSecret(String(a.id), (a.secret as string | null | undefined) ?? null);
      case "extAccount.remove":
        return this.mustExtAccounts().removeAccount(String(a.id));
      case "extAccount.openBrowser":
        return this.mustExtAccounts().openAccountBrowser(String(a.id), a.promptToCopy as string | undefined);
      case "extJob.list":
        return this.mustExtAccounts().listJobs(typeof a.limit === "number" ? a.limit : 80);
      case "extJob.create":
        return this.mustExtAccounts().submitJob({
          platform: a.platform as ExternalPlatform,
          accountPref: a.accountPref as string | undefined,
          kind: a.kind as ExternalJobKind | undefined,
          prompt: String(a.prompt),
          aspectRatio: a.aspectRatio as ExternalAspectRatio | undefined,
          batchName: (a.batchName as string | null | undefined) ?? null,
        });
      case "extJob.startBatch":
        return this.mustExtAccounts().submitBatch({
          name: String(a.name ?? ""),
          platform: a.platform as ExternalPlatform,
          accountPref: a.accountPref as string | undefined,
          kind: a.kind as ExternalJobKind | undefined,
          aspectRatio: a.aspectRatio as ExternalAspectRatio | undefined,
          prompts: Array.isArray(a.prompts) ? (a.prompts as string[]) : [],
        });
      case "extJob.reopenBrowser":
        return this.mustExtAccounts().reopenJobBrowser(String(a.id));
      case "extJob.complete":
        return this.mustExtAccounts().completeBrowserJob(String(a.id), {
          captureWatchFiles: !!a.captureWatchFiles,
          note: a.note as string | undefined,
        });
      case "extJob.completePickFile": {
        const picked = await this.sh.openFileDialog("chat");
        if (!picked) return null;
        return this.mustExtAccounts().completeBrowserJob(String(a.id), { filePath: picked });
      }
      case "extJob.cancel":
        return this.mustExtAccounts().cancelJob(String(a.id));
      case "extJob.retry":
        return this.mustExtAccounts().retryJob(String(a.id));
      case "extJob.delete":
        return this.mustExtAccounts().deleteJob(String(a.id));
      case "extJob.revealFile": {
        const p = String(a.filePath);
        if (!fs.existsSync(p)) throw new CommandError("Không tìm thấy tệp trên máy", "not_found");
        this.sh.showItemInFolder(p);
        return null;
      }
      case "extJob.openFile": {
        const p = String(a.filePath);
        if (!fs.existsSync(p)) throw new CommandError("Không tìm thấy tệp trên máy", "not_found");
        if (!canOpenFile(path.basename(p))) {
          this.sh.showItemInFolder(p);
          return null;
        }
        await this.sh.openPath(p);
        return null;
      }

      // ---------- Build 6.11 — In-app voice input & Whisper transcription
      case "voice.status":
        return this.opts.voice
          ? this.opts.voice.status()
          : { platform: process.platform, osDictationSupported: false, osDictationShortcut: "Win + H", whisperAccounts: [] };
      case "voice.startOsDictation":
        if (!this.opts.voice) throw new CommandError("Chức năng giọng nói chưa sẵn sàng", "unavailable");
        return this.opts.voice.startOsDictation();
      case "voice.revokeMic":
        return this.opts.voice ? this.opts.voice.revokeMainWindowMic() : { revoked: false };
      case "voice.transcribeAudio":
        if (!this.opts.voice) throw new CommandError("Chức năng giọng nói chưa sẵn sàng", "unavailable");
        return this.opts.voice.transcribeAudio({
          audioBase64: String(a.audioBase64 ?? ""),
          mimeType: String(a.mimeType ?? ""),
          accountId: (a.accountId as string | null | undefined) ?? null,
          language: a.language as "zh" | "en" | "auto" | undefined,
        });

      // ---------- Build 6.13 — Firefox Local Engine Bridge
      case "firefox.getConfig":
        if (!this.opts.firefoxBridge) throw new CommandError("Cầu nối Firefox chưa sẵn sàng", "unavailable");
        return this.opts.firefoxBridge.getConfig();
      case "firefox.saveConfig":
        if (!this.opts.firefoxBridge) throw new CommandError("Cầu nối Firefox chưa sẵn sàng", "unavailable");
        return this.opts.firefoxBridge.saveConfig({
          enabled: a.enabled as boolean | undefined,
          url: a.url as string | undefined,
          token: a.token as string | null | undefined,
        });
      case "firefox.status":
        if (!this.opts.firefoxBridge) throw new CommandError("Cầu nối Firefox chưa sẵn sàng", "unavailable");
        return this.opts.firefoxBridge.status();
      case "firefox.submit":
        if (!this.opts.firefoxBridge) throw new CommandError("Cầu nối Firefox chưa sẵn sàng", "unavailable");
        return this.opts.firefoxBridge.submit({
          platform: a.platform as FirefoxPlatform,
          batchName: a.batchName as string | undefined,
          prompts: Array.isArray(a.prompts) ? (a.prompts as string[]) : [],
          referenceIds: Array.isArray(a.referenceIds) ? (a.referenceIds as string[]) : undefined,
          params: a.params as Partial<ProCreationParams> | undefined,
        });
      case "firefox.listTasks":
        if (!this.opts.firefoxBridge) throw new CommandError("Cầu nối Firefox chưa sẵn sàng", "unavailable");
        return this.opts.firefoxBridge.listTasks(typeof a.limit === "number" ? a.limit : 30);
      case "firefox.taskAction":
        if (!this.opts.firefoxBridge) throw new CommandError("Cầu nối Firefox chưa sẵn sàng", "unavailable");
        return this.opts.firefoxBridge.taskAction({
          action: a.action as "pause" | "resume" | "cancel" | "retry",
          taskId: a.taskId as string | undefined,
          platform: a.platform as string | undefined,
        });

      // ---------- Build 6.13 — Native Auto-Approver & Domain Firewall
      case "approver.get":
        if (!this.opts.autoApprover) throw new CommandError("Bộ tự động phê duyệt chưa sẵn sàng", "unavailable");
        return this.opts.autoApprover.snapshot();
      case "approver.save":
        if (!this.opts.autoApprover) throw new CommandError("Bộ tự động phê duyệt chưa sẵn sàng", "unavailable");
        return this.opts.autoApprover.saveConfig((a.patch ?? {}) as Partial<AutoApproverConfig>);
      case "approver.updateDomain":
        if (!this.opts.autoApprover) throw new CommandError("Bộ tự động phê duyệt chưa sẵn sàng", "unavailable");
        return this.opts.autoApprover.updateDomainList(
          a.listType as "whitelist" | "blacklist",
          String(a.domain ?? ""),
          a.action as "add" | "remove",
        );
      case "approver.resetBlacklist":
        if (!this.opts.autoApprover) throw new CommandError("Bộ tự động phê duyệt chưa sẵn sàng", "unavailable");
        return this.opts.autoApprover.resetBlacklist();
      case "approver.ackAlert":
        if (!this.opts.autoApprover) throw new CommandError("Bộ tự động phê duyệt chưa sẵn sàng", "unavailable");
        return this.opts.autoApprover.ackAlert();
      case "approver.clearLogs":
        if (!this.opts.autoApprover) throw new CommandError("Bộ tự động phê duyệt chưa sẵn sàng", "unavailable");
        return this.opts.autoApprover.clearLogs();

      // ---------- Build 6.14 (v1.0.19) — KeePass pure-memory unlock & click-to-fill
      case "keepass.status":
        if (!this.opts.keepass) throw new CommandError("KeePass vault is unavailable", "unavailable");
        return this.opts.keepass.status();
      case "keepass.pickFile": {
        const kind = a.kind === "keyfile" ? "keyfile" : "kdbx";
        return this.sh.openFileDialog(kind);
      }
      case "keepass.unlock":
        if (!this.opts.keepass) throw new CommandError("KeePass vault is unavailable", "unavailable");
        return this.opts.keepass.unlockFromFile({
          filePath: String(a.filePath ?? ""),
          password: String(a.password ?? ""),
          keyFilePath: (a.keyFilePath as string | null | undefined) ?? null,
          autoLockMinutes: typeof a.autoLockMinutes === "number" ? a.autoLockMinutes : undefined,
        });
      case "keepass.lock":
        if (!this.opts.keepass) throw new CommandError("KeePass vault is unavailable", "unavailable");
        return this.opts.keepass.lock();
      case "keepass.setAutoLock":
        if (!this.opts.keepass) throw new CommandError("KeePass vault is unavailable", "unavailable");
        return this.opts.keepass.setAutoLockMinutes(Number(a.minutes ?? 15));
      case "keepass.list":
        if (!this.opts.keepass) throw new CommandError("KeePass vault is unavailable", "unavailable");
        return this.opts.keepass.listEntries(typeof a.query === "string" ? a.query : undefined);
      case "keepass.matchForAccount": {
        if (!this.opts.keepass) throw new CommandError("KeePass vault is unavailable", "unavailable");
        const targetKind = a.targetKind === "external" ? "external" : "muse";
        const accId = String(a.accountId ?? "");
        const wc = this.sh.accountWebContents?.(targetKind, accId) ?? null;
        let url = wc && !wc.isDestroyed() ? wc.getURL() : "";
        if (!url) {
          if (targetKind === "muse") url = "https://muse.ai/";
          else {
            const ext = this.opts.externalAccounts?.getAccount(accId);
            url = ext?.webUrl || String(a.fallbackUrl || "");
          }
        }
        return {
          url,
          windowOpen: Boolean(wc && !wc.isDestroyed()),
          matches: this.opts.keepass.matchForUrl(url),
        };
      }
      case "keepass.fillAccount": {
        if (!this.opts.keepass) throw new CommandError("KeePass vault is unavailable", "unavailable");
        const targetKind = a.targetKind === "external" ? "external" : "muse";
        const accId = String(a.accountId ?? "");
        const wc = this.sh.accountWebContents?.(targetKind, accId) ?? null;
        if (!wc || wc.isDestroyed()) {
          throw new CommandError("请先打开该账号的浏览器登录窗口，再点击 KeePass 填表", "validation");
        }
        return this.opts.keepass.fillIntoWebContents(String(a.entryId ?? ""), wc);
      }
      case "keepass.copyTotp":
        if (!this.opts.keepass) throw new CommandError("KeePass vault is unavailable", "unavailable");
        return this.opts.keepass.copyTotp(String(a.entryId ?? ""));

      // ---------- Build 6.14 (v1.0.19) — Cookie burn-after-reading sync & encrypted Firefox-compatible backup
      case "cookies.import": {
        if (!this.opts.cookieSync) throw new CommandError("Cookie 同步服务未就绪", "unavailable");
        const targetKind = a.targetKind === "external" ? "external" : "muse";
        const accId = String(a.accountId ?? "");
        const partition = this.sh.accountPartition?.(targetKind, accId);
        if (!partition) throw new CommandError("找不到目标账号会话分区", "not_found");
        return this.opts.cookieSync.importToPartition(partition, String(a.rawText ?? ""), {
          platformOrDomains: typeof a.platformOrDomains === "string" ? a.platformOrDomains : targetKind === "muse" ? "muse" : undefined,
          fromClipboard: Boolean(a.fromClipboard),
        });
      }
      case "cookies.export": {
        if (!this.opts.cookieSync) throw new CommandError("Cookie 同步服务未就绪", "unavailable");
        const targetKind = a.targetKind === "external" ? "external" : "muse";
        const accId = String(a.accountId ?? "");
        const partition = this.sh.accountPartition?.(targetKind, accId);
        if (!partition) throw new CommandError("找不到目标账号会话分区", "not_found");
        const exported = await this.opts.cookieSync.exportFromPartition(partition, {
          platformOrDomains: typeof a.platformOrDomains === "string" ? a.platformOrDomains : targetKind === "muse" ? "muse" : undefined,
        });
        if (a.copyToClipboard && exported.cookies.length > 0) {
          this.sh.copyText?.(JSON.stringify(exported.cookies, null, 2));
        }
        return exported;
      }
      case "cookies.exportBackup": {
        if (!this.opts.cookieSync) throw new CommandError("Cookie 同步服务未就绪", "unavailable");
        const includeCookies = Boolean(a.includeCookies);
        const savePath = await this.sh.saveFileDialog(`New-muse-Firefox-Backup-${new Date().toISOString().slice(0, 10)}.json`, "json");
        if (!savePath) return { canceled: true };
        const accountsOut: Array<{
          name: string;
          group?: string;
          email?: string;
          platforms?: string[];
          flow?: { email?: string; note?: string };
          cookies?: import("../shared/cookieSync").StandardCookie[];
        }> = [];
        let cookieCount = 0;
        for (const mAcc of c.repo.listAccounts()) {
          const email = c.repo.getLoginEmailHint(mAcc.id) || "";
          const ck = includeCookies
            ? (await this.opts.cookieSync.exportFromPartition(`persist:acc-${mAcc.id}`, { platformOrDomains: "muse" })).cookies
            : [];
          cookieCount += ck.length;
          accountsOut.push({
            name: mAcc.alias,
            group: "Muse",
            email,
            platforms: ["muse"],
            flow: email ? { email } : undefined,
            cookies: ck,
          });
        }
        for (const ext of this.opts.externalAccounts?.listAccounts() ?? []) {
          const part = this.sh.accountPartition?.("external", ext.id);
          const ck =
            includeCookies && part
              ? (await this.opts.cookieSync.exportFromPartition(part, { platformOrDomains: ext.platform })).cookies
              : [];
          cookieCount += ck.length;
          accountsOut.push({
            name: ext.alias,
            group: EXTERNAL_PLATFORM_META[ext.platform]?.label || ext.platform,
            platforms: [ext.platform],
            cookies: ck,
          });
        }
        const env = await this.opts.cookieSync.sealEncryptedBackup(
          {
            v: 1,
            at: Date.now(),
            groups: [...new Set(accountsOut.map((x) => x.group).filter((g): g is string => Boolean(g)))],
            accounts: accountsOut,
          },
          String(a.password ?? ""),
        );
        fs.writeFileSync(savePath, JSON.stringify(env, null, 2), "utf8");
        return { canceled: false, path: savePath, accounts: accountsOut.length, cookies: cookieCount };
      }
      case "cookies.importBackup": {
        if (!this.opts.cookieSync) throw new CommandError("Cookie 同步服务未就绪", "unavailable");
        const filePath = await this.sh.openFileDialog("backup");
        if (!filePath) return { canceled: true };
        const raw = fs.readFileSync(filePath, "utf8");
        const body = await this.opts.cookieSync.openEncryptedBackup(raw, String(a.password ?? ""));
        const includeCookies = Boolean(a.includeCookies);
        const existingExt = this.opts.externalAccounts?.listAccounts() ?? [];
        let created = 0;
        let matched = 0;
        let cookiesImported = 0;
        for (const item of body.accounts ?? []) {
          const name = String(item?.name || "").trim();
          if (!name) continue;
          const rawPlat = String(item.platforms?.[0] || "").toLowerCase();
          const plat: ExtPlat = VALID_EXTERNAL_PLATFORMS.has(rawPlat as ExtPlat)
            ? (rawPlat as ExtPlat)
            : rawPlat === "gpt"
              ? "chatgpt"
              : rawPlat === "arena"
                ? "arena_ai"
                : rawPlat === "flow" || rawPlat === "nanobanana" || rawPlat === "colab"
                  ? "google_flow"
                  : "social";
          const found = existingExt.find((e) => e.alias.toLowerCase() === name.toLowerCase());
          let targetId = found?.id ?? "";
          if (found) {
            matched++;
          } else if (this.opts.externalAccounts) {
            const added = this.opts.externalAccounts.createAccount({
              platform: plat,
              alias: name,
              transport: "browser",
              note: item.group ? `Imported from backup (${item.group})` : "Imported from encrypted backup",
            });
            targetId = added.id;
            existingExt.push(added);
            created++;
          }
          if (includeCookies && targetId && Array.isArray(item.cookies) && item.cookies.length > 0) {
            const part = this.sh.accountPartition?.("external", targetId);
            if (part) {
              const res = await this.opts.cookieSync.importToPartition(part, JSON.stringify(item.cookies), {
                platformOrDomains: "all",
                fromClipboard: false,
              });
              cookiesImported += res.imported;
            }
          }
        }
        return { canceled: false, created, matched, cookiesImported };
      }

      // ---------- Build 6.14 (v1.0.19) — New-muse <-> Firefox -y Bidirectional Account / Cookie / Permission Sync
      case "firefox.importAccounts": {
        if (!this.opts.firefoxBridge) throw new CommandError("Cầu nối Firefox chưa sẵn sàng", "unavailable");
        const includeCookies = Boolean(a.includeCookies);
        const remote = await this.opts.firefoxBridge.fetchInteropAccounts({
          includeCookies,
          platform: typeof a.platform === "string" ? a.platform : undefined,
        });
        const existingExt = this.opts.externalAccounts?.listAccounts() ?? [];
        let created = 0;
        let matched = 0;
        let cookiesImported = 0;
        for (const item of remote.accounts) {
          const name = String(item.name || "").trim();
          if (!name) continue;
          const firstPlat = String(item.platforms?.[0] || item.platform || "").toLowerCase();
          const mappedPlat: ExtPlat = VALID_EXTERNAL_PLATFORMS.has(firstPlat as ExtPlat)
            ? (firstPlat as ExtPlat)
            : firstPlat === "gpt"
              ? "chatgpt"
              : firstPlat === "nanobanana" || firstPlat === "flow" || firstPlat === "colab"
                ? "google_flow"
                : firstPlat === "arena"
                  ? "arena_ai"
                  : "google_flow";
          const found = existingExt.find((e) => e.alias.toLowerCase() === name.toLowerCase());
          let targetId = found?.id ?? "";
          if (found) {
            matched++;
          } else if (this.opts.externalAccounts) {
            const added = this.opts.externalAccounts.createAccount({
              platform: mappedPlat,
              alias: name,
              transport: "browser",
              note: item.group ? `Synced from Firefox-Y (${item.group})` : "Synced from Firefox-Y",
            });
            targetId = added.id;
            existingExt.push(added);
            created++;
          }
          if (includeCookies && this.opts.cookieSync && targetId && Array.isArray(item.cookies) && item.cookies.length > 0) {
            const part = this.sh.accountPartition?.("external", targetId);
            if (part) {
              const res = await this.opts.cookieSync.importToPartition(part, JSON.stringify(item.cookies), {
                platformOrDomains: "all",
                fromClipboard: false,
              });
              cookiesImported += res.imported;
            }
          }
        }
        return {
          ok: true,
          variant: remote.variant,
          totalRemote: remote.accounts.length,
          created,
          matched,
          cookiesImported,
        };
      }
      case "firefox.pushAccounts": {
        if (!this.opts.firefoxBridge) throw new CommandError("Cầu nối Firefox chưa sẵn sàng", "unavailable");
        const includeCookies = Boolean(a.includeCookies);
        const filterIds = Array.isArray(a.accountIds) && a.accountIds.length > 0 ? new Set(a.accountIds.map(String)) : null;
        const payloadAccounts: InteropAccountRecord[] = [];
        for (const mAcc of c.repo.listAccounts()) {
          if (filterIds && !filterIds.has(mAcc.id)) continue;
          const email = c.repo.getLoginEmailHint(mAcc.id) || "";
          const ck =
            includeCookies && this.opts.cookieSync
              ? (await this.opts.cookieSync.exportFromPartition(`persist:acc-${mAcc.id}`, { platformOrDomains: "muse" })).cookies
              : undefined;
          payloadAccounts.push({
            name: mAcc.alias,
            group: "New-muse",
            email,
            platform: "muse",
            platforms: ["muse"],
            ...(ck && ck.length ? { cookies: ck } : {}),
          });
        }
        for (const ext of this.opts.externalAccounts?.listAccounts() ?? []) {
          if (filterIds && !filterIds.has(ext.id)) continue;
          const part = this.sh.accountPartition?.("external", ext.id);
          const ck =
            includeCookies && this.opts.cookieSync && part
              ? (await this.opts.cookieSync.exportFromPartition(part, { platformOrDomains: ext.platform })).cookies
              : undefined;
          payloadAccounts.push({
            name: ext.alias,
            group: EXTERNAL_PLATFORM_META[ext.platform]?.label || ext.platform,
            platform: ext.platform,
            platforms: [ext.platform],
            ...(ck && ck.length ? { cookies: ck } : {}),
          });
        }
        if (payloadAccounts.length === 0) {
          throw new CommandError("没有可推送到火狐的账号", "validation");
        }
        return this.opts.firefoxBridge.pushInteropAccounts({
          accounts: payloadAccounts,
          syncCookies: includeCookies,
        });
      }
      case "firefox.getPermissions":
        if (!this.opts.firefoxBridge) throw new CommandError("Cầu nối Firefox chưa sẵn sàng", "unavailable");
        return this.opts.firefoxBridge.getPermissions();
      case "firefox.savePermissions":
        if (!this.opts.firefoxBridge) throw new CommandError("Cầu nối Firefox chưa sẵn sàng", "unavailable");
        return this.opts.firefoxBridge.savePermissions((a.patch ?? {}) as Partial<FirefoxInteropPermissionPolicy>);

      // ---------- Build 6.14 (v1.0.19) — Idle Account Window Hibernation
      case "accounts.windowStats":
        return (
          this.sh.windowStats?.() ?? {
            museOpen: 0,
            toolOpen: 0,
            totalOpen: 0,
            idleMinutes: 10,
            hibernatedCount: 0,
          }
        );
      case "accounts.hibernateIdle":
        return (
          this.sh.hibernateIdle?.(a.includeToolWindows !== false) ?? {
            hibernated: 0,
            stats: { museOpen: 0, toolOpen: 0, totalOpen: 0, idleMinutes: 10, hibernatedCount: 0 },
          }
        );
      case "accounts.setIdleMinutes":
        return (
          this.sh.setIdleMinutes?.(Number(a.minutes ?? 10)) ?? {
            museOpen: 0,
            toolOpen: 0,
            totalOpen: 0,
            idleMinutes: Number(a.minutes ?? 10),
            hibernatedCount: 0,
          }
        );

      // ---------- Build 6.16 (v1.0.22) — Local Unpacked Chrome Extension Manager
      case "extensions.list":
        return this.opts.browserExtensions?.list() ?? [];
      case "extensions.pickAndAdd": {
        if (!this.opts.browserExtensions) throw new CommandError("浏览器插件管理器尚未就绪", "unavailable");
        const dirPath = await this.sh.pickDirectory();
        if (!dirPath) return { canceled: true };
        const ext = await this.opts.browserExtensions.addDir(dirPath, a.scope as ExtensionScope | undefined);
        return { canceled: false, extension: ext };
      }
      case "extensions.addDir": {
        if (!this.opts.browserExtensions) throw new CommandError("浏览器插件管理器尚未就绪", "unavailable");
        return this.opts.browserExtensions.addDir(String(a.dirPath), a.scope as ExtensionScope | undefined);
      }
      case "extensions.update": {
        if (!this.opts.browserExtensions) throw new CommandError("浏览器插件管理器尚未就绪", "unavailable");
        return this.opts.browserExtensions.update(String(a.id), {
          enabled: typeof a.enabled === "boolean" ? a.enabled : undefined,
          scope: a.scope as ExtensionScope | undefined,
        });
      }
      case "extensions.remove": {
        if (!this.opts.browserExtensions) throw new CommandError("浏览器插件管理器尚未就绪", "unavailable");
        await this.opts.browserExtensions.remove(String(a.id));
        return { ok: true };
      }
      case "extensions.openUi": {
        if (!this.opts.browserExtensions) throw new CommandError("浏览器插件管理器尚未就绪", "unavailable");
        return this.opts.browserExtensions.openUiForRecord(String(a.id), a.page === "options" ? "options" : "popup");
      }

      // Build 6.18 (v1.0.24) — Life Helper: Eye-Care Timer, Running Cat Saver & Scheduled Shutdown
      case "wellness.status": {
        if (!this.opts.wellness) throw new CommandError("生活小助手尚未就绪", "unavailable");
        return this.opts.wellness.status();
      }
      case "wellness.updateConfig": {
        if (!this.opts.wellness) throw new CommandError("生活小助手尚未就绪", "unavailable");
        return this.opts.wellness.updateConfig(a as Partial<WellnessConfig>);
      }
      case "wellness.pauseEye": {
        if (!this.opts.wellness) throw new CommandError("生活小助手尚未就绪", "unavailable");
        return this.opts.wellness.pauseEye();
      }
      case "wellness.resumeEye": {
        if (!this.opts.wellness) throw new CommandError("生活小助手尚未就绪", "unavailable");
        return this.opts.wellness.resumeEye();
      }
      case "wellness.resetEye": {
        if (!this.opts.wellness) throw new CommandError("生活小助手尚未就绪", "unavailable");
        return this.opts.wellness.resetEye();
      }
      case "wellness.triggerBreakNow": {
        if (!this.opts.wellness) throw new CommandError("生活小助手尚未就绪", "unavailable");
        return this.opts.wellness.triggerBreakNow(Boolean(a.previewOnly));
      }
      case "wellness.snoozeBreak": {
        if (!this.opts.wellness) throw new CommandError("生活小助手尚未就绪", "unavailable");
        return this.opts.wellness.snoozeBreak(typeof a.minutes === "number" ? a.minutes : 5);
      }
      case "wellness.skipBreak": {
        if (!this.opts.wellness) throw new CommandError("生活小助手尚未就绪", "unavailable");
        return this.opts.wellness.skipBreak();
      }
      case "wellness.scheduleShutdown": {
        if (!this.opts.wellness) throw new CommandError("生活小助手尚未就绪", "unavailable");
        return this.opts.wellness.scheduleShutdown({
          action: a.action as PowerAction,
          mode: a.mode as ShutdownMode,
          minutes: typeof a.minutes === "number" ? a.minutes : undefined,
          clockTime: typeof a.clockTime === "string" ? a.clockTime : undefined,
          waitForJobs: Boolean(a.waitForJobs),
        });
      }
      case "wellness.cancelShutdown": {
        if (!this.opts.wellness) throw new CommandError("生活小助手尚未就绪", "unavailable");
        return this.opts.wellness.cancelShutdown();
      }
      case "wellness.delayShutdown": {
        if (!this.opts.wellness) throw new CommandError("生活小助手尚未就绪", "unavailable");
        return this.opts.wellness.delayShutdown(typeof a.minutes === "number" ? a.minutes : 15);
      }
      case "wellness.previewShutdownWarning": {
        if (!this.opts.wellness) throw new CommandError("生活小助手尚未就绪", "unavailable");
        return this.opts.wellness.previewShutdownWarning((a.action as PowerAction) ?? "shutdown");
      }

      // ---------- test-only
      case "__test.freeze": {
        const until = Date.now() + Number(a.ms);
        while (Date.now() < until) {
          /* deliberately block the main process (heartbeat test) */
        }
        return null;
      }
      case "__test.ipc": {
        const cmd = String(a.cmd);
        const hits = this.testIpc.get(cmd)?.hits ?? 0;
        if (typeof a.times === "number") this.testIpc.set(cmd, { left: a.times, delayMs: Number(a.delayMs ?? 0), fail: (a.fail as string | undefined) ?? null, hits: 0 });
        return { hits };
      }
      case "__test.script":
        this.sh.testScript?.(String(a.accountId), a.steps as Record<string, unknown>[]);
        return null;
      case "__test.navigate":
        this.sh.showRoute?.(String(a.route));
        return null;
      case "__test.activateToast":
        this.sh.activateToast?.(String(a.route), !!a.fromThisRun);
        return null;
      case "__test.trayQuit":
        this.sh.trayQuit?.();
        return null;
      case "__test.setCaps":
        return c.testSetCapabilities(String(a.accountId), a.caps as Record<string, boolean>);
      case "__test.metrics":
        return this.sh.metrics?.() ?? null;
      case "__test.setVerified":
        return c.testSetVerified(a.caps as Record<string, boolean>);
      case "__test.gw":
        this.sh.testGw?.(String(a.accountId), a.steps as Record<string, unknown>[] | undefined, { completeMs: a.completeMs as number | undefined, replyText: a.replyText as string | undefined, replyChoices: a.replyChoices as import("../shared/museChoices").MuseChoice[] | undefined, replyFiles: a.replyFiles as { name: string; mime: string; text: string }[] | undefined });
        return null;
      case "__test.museFs":
        return this.sh.testMuseFs?.(String(a.accountId), a.files as { path: string; text: string }[] | undefined, a.drop as string[] | undefined, a.read as string[] | undefined, a.faults as Record<string, unknown>[] | undefined) ?? null;
      case "__test.vibes":
        this.sh.testVibes?.(String(a.accountId), a.steps as Record<string, unknown>[] | undefined, a.me as unknown[] | undefined);
        return null;
      case "__test.quota":
        if (a.text !== undefined) this.sh.testQuota?.(String(a.accountId), (a.text as string | null) ?? null, a.delayMs as number | undefined);
        if (typeof a.ageMs === "number") c.ageQuotaForTest(String(a.accountId), a.ageMs);
        return null;
      case "__test.extra":
        return (await this.sh.testExtra?.(String(a.accountId), a.op as "open" | "state" | "hide" | "close", { url: a.url as string | undefined, keepTabs: a.keepTabs as boolean | undefined })) ?? null;
      case "__test.seed":
        return seedDataset(c.repo, c.settings().libraryDir, { jobs: Number(a.jobs), assets: Number(a.assets) });
    }
    throw new CommandError("Lệnh không hợp lệ", "unknown_command");
  }
}
