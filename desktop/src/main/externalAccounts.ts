import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  EXTERNAL_PLATFORM_META,
  pickPoolAccount,
  platformToToolProvider,
  VALID_EXTERNAL_PLATFORMS,
  VALID_EXTERNAL_STATES,
  VALID_EXTERNAL_TRANSPORTS,
  type ExternalAccount,
  type ExternalAccountState,
  type ExternalAspectRatio,
  type ExternalJob,
  type ExternalJobFile,
  type ExternalJobKind,
  type ExternalJobState,
  type ExternalPlatform,
  type ExternalTransport,
} from "../shared/externalAccounts";
import { clampCdpPort, cleanMultiLine, cleanSingleLine, safeExternalHttpUrl, type WorkflowNode } from "../shared/workflow";
import { CommandError } from "./commandError";
import type { Repo } from "./repo";
import type { Vault } from "./vault";
import type { BrowserBridge } from "./workflow/browserBridge";
import { classifyFileKind, runToolNode } from "./workflow/toolRunner";
import { listWhisperCapableAccounts } from "../shared/voice";

const EXT_SECRET_PREFIX = "ext_acc_secret_";

export function externalSecretKey(accountId: string): string {
  return `${EXT_SECRET_PREFIX}${accountId}`;
}

export interface ExternalAccountHost {
  now(): number;
  emit(type: string, payload: unknown): void;
  outputRoot(): string;
  makePreviewUrl(filePath: string): string;
  fetchImpl?: typeof fetch;
  browsers?: BrowserBridge | null;
  log?(level: "info" | "warn" | "error", scope: string, msg: string, data?: Record<string, unknown>): void;
}

type Row = Record<string, unknown>;
const S = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
const SN = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : String(v));

function todayStamp(now: number): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function parseFiles(raw: unknown): ExternalJobFile[] {
  if (typeof raw !== "string" || !raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ExternalJobFile[]) : [];
  } catch {
    return [];
  }
}

export class ExternalAccountService {
  /** Tracks baseline modified timestamp when a browser-assisted job was handed to the user's browser window. */
  private readonly browserBaselines = new Map<string, number>();
  private pumpingApi = false;

  constructor(
    private readonly repo: Repo,
    private readonly vault: Vault | null,
    private readonly host: ExternalAccountHost,
  ) {}

  private get db() {
    return this.repo.db;
  }

  private now(): number {
    return this.host.now();
  }

  private hasSecret(id: string): boolean {
    if (!this.vault) return false;
    try {
      return Boolean(this.vault.get(externalSecretKey(id)));
    } catch {
      return false;
    }
  }

  private readSecret(id: string): string | null {
    if (!this.vault) return null;
    try {
      return this.vault.get(externalSecretKey(id));
    } catch {
      return null;
    }
  }

  private mapAccount(r: Row): ExternalAccount {
    const id = S(r.id);
    const platform = (VALID_EXTERNAL_PLATFORMS.has(S(r.platform) as ExternalPlatform) ? S(r.platform) : "chatgpt") as ExternalPlatform;
    const meta = EXTERNAL_PLATFORM_META[platform];
    const today = todayStamp(this.now());
    const storedDay = S(r.today_date);
    return {
      id,
      platform,
      alias: S(r.alias),
      avatar: Number(r.avatar ?? 0),
      transport: (VALID_EXTERNAL_TRANSPORTS.has(S(r.transport) as ExternalTransport) ? S(r.transport) : meta.defaultTransport) as ExternalTransport,
      webUrl: S(r.web_url) || meta.defaultWebUrl,
      apiBaseUrl: S(r.api_base_url),
      model: S(r.model) || meta.defaultModel,
      proxyId: SN(r.proxy_id),
      cdpPort: clampCdpPort(Number(r.cdp_port ?? 9222)),
      sessionSlot: S(r.session_slot) || `ext_${id}`,
      watchDir: S(r.watch_dir),
      note: S(r.note),
      state: (VALID_EXTERNAL_STATES.has(S(r.state) as ExternalAccountState) ? S(r.state) : "new") as ExternalAccountState,
      todayCount: storedDay === today ? Number(r.today_count ?? 0) : 0,
      lastUsedAt: r.last_used_at === null || r.last_used_at === undefined ? null : Number(r.last_used_at),
      hasSecret: this.hasSecret(id),
      createdAt: Number(r.created_at ?? 0),
      updatedAt: Number(r.updated_at ?? 0),
      rev: Number(r.rev ?? 1),
    };
  }

  private mapJob(r: Row): ExternalJob {
    const platform = (VALID_EXTERNAL_PLATFORMS.has(S(r.platform) as ExternalPlatform) ? S(r.platform) : "chatgpt") as ExternalPlatform;
    const ar = S(r.aspect_ratio);
    const aspectRatio: ExternalAspectRatio = ar === "16:9" || ar === "1:1" || ar === "4:5" ? ar : "9:16";
    const kind = S(r.kind) === "video" ? "video" : S(r.kind) === "chat" ? "chat" : "image";
    const state = (S(r.state) || "queued") as ExternalJobState;
    return {
      id: S(r.id),
      batchName: SN(r.batch_name),
      platform,
      accountPref: S(r.account_pref) || "auto",
      accountId: SN(r.account_id),
      accountAlias: SN(r.account_alias),
      kind,
      prompt: S(r.prompt),
      aspectRatio,
      state,
      outputText: S(r.output_text),
      files: parseFiles(r.files_json),
      error: SN(r.error),
      createdAt: Number(r.created_at ?? 0),
      updatedAt: Number(r.updated_at ?? 0),
      completedAt: r.completed_at === null || r.completed_at === undefined ? null : Number(r.completed_at),
      rev: Number(r.rev ?? 1),
    };
  }

  private toVirtualToolNode(acc: ExternalAccount, jobKind?: ExternalJobKind, aspectRatio: ExternalAspectRatio = "9:16"): WorkflowNode {
    const provider = platformToToolProvider(acc.platform, acc.transport);
    const toolMode =
      jobKind === "video"
        ? "video"
        : jobKind === "chat"
          ? "text"
          : jobKind === "image"
            ? "image"
            : acc.platform === "google_flow" || acc.platform === "hedra" || acc.platform === "canva"
              ? "video"
              : acc.platform === "social"
                ? "compose"
                : "image";
    return {
      id: acc.id,
      graphId: "ext_pool",
      kind: "tool",
      title: acc.alias,
      refId: null,
      parentNodeId: null,
      x: 0,
      y: 0,
      w: 240,
      h: 120,
      config: {
        provider,
        toolMode,
        baseUrl: acc.apiBaseUrl,
        model: acc.model,
        aspectRatio,
        browserMode: acc.transport === "api" ? "api" : acc.transport === "cdp" ? "local_browser_cdp" : "builtin_session",
        cdpPort: acc.cdpPort,
        toolWebUrl: acc.webUrl,
        accountLabel: acc.alias,
        sessionSlot: acc.sessionSlot,
        proxyId: acc.proxyId,
        watchDir: acc.watchDir,
        note: acc.note,
        hasSecret: acc.hasSecret,
      },
      createdAt: acc.createdAt,
      updatedAt: acc.updatedAt,
      rev: acc.rev,
    };
  }

  // ---------------------------------------------------------------- Accounts CRUD

  listAccounts(platform?: ExternalPlatform): ExternalAccount[] {
    const rows = platform
      ? (this.db.prepare("SELECT * FROM external_accounts WHERE platform=? ORDER BY created_at ASC").all(platform) as Row[])
      : (this.db.prepare("SELECT * FROM external_accounts ORDER BY created_at ASC").all() as Row[]);
    return rows.map((r) => this.mapAccount(r));
  }

  getAccount(id: string): ExternalAccount | null {
    const r = this.db.prepare("SELECT * FROM external_accounts WHERE id=?").get(id) as Row | undefined;
    return r ? this.mapAccount(r) : null;
  }

  createAccount(input: {
    platform: ExternalPlatform;
    alias: string;
    avatar?: number;
    transport?: ExternalTransport;
    webUrl?: string;
    apiBaseUrl?: string;
    model?: string;
    proxyId?: string | null;
    cdpPort?: number;
    watchDir?: string;
    note?: string;
    apiKey?: string | null;
  }): ExternalAccount {
    if (!VALID_EXTERNAL_PLATFORMS.has(input.platform)) {
      throw new CommandError("Nền tảng tài khoản không hợp lệ", "validation");
    }
    const alias = cleanSingleLine(input.alias, 80);
    if (!alias) throw new CommandError("Nhập tên gợi nhớ cho tài khoản", "validation");
    const meta = EXTERNAL_PLATFORM_META[input.platform];
    const transport: ExternalTransport =
      input.transport && VALID_EXTERNAL_TRANSPORTS.has(input.transport) ? input.transport : meta.defaultTransport;
    const rawWeb = cleanSingleLine(input.webUrl ?? meta.defaultWebUrl, 500) || meta.defaultWebUrl;
    const safeWeb = safeExternalHttpUrl(rawWeb);
    if (transport !== "api" && !safeWeb) {
      throw new CommandError("URL trang web không hợp lệ (chỉ chấp nhận https:// hoặc localhost)", "validation");
    }
    const rawApi = cleanSingleLine(input.apiBaseUrl ?? meta.defaultApiBaseUrl, 500);
    if (rawApi && !safeExternalHttpUrl(rawApi)) {
      throw new CommandError("Địa chỉ API không hợp lệ (chỉ chấp nhận https:// hoặc localhost)", "validation");
    }

    const id = `ea_${randomUUID().slice(0, 8)}`;
    const now = this.now();
    const rev = this.repo.nextRev();
    const avatar = typeof input.avatar === "number" && Number.isInteger(input.avatar) ? Math.max(0, Math.min(7, input.avatar)) : Math.floor(Math.random() * 8);
    const sessionSlot = `ext_${id}`;
    const hasInitialKey = typeof input.apiKey === "string" && input.apiKey.trim().length > 0;
    const initState: ExternalAccountState = transport === "api" && (hasInitialKey || Boolean(rawApi)) ? "ready" : "new";

    this.db
      .prepare(
        `INSERT INTO external_accounts(
          id, platform, alias, avatar, transport, web_url, api_base_url, model,
          proxy_id, cdp_port, session_slot, watch_dir, note, state,
          today_count, today_date, last_used_at, created_at, updated_at, rev
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        input.platform,
        alias,
        avatar,
        transport,
        safeWeb || meta.defaultWebUrl,
        rawApi,
        cleanSingleLine(input.model ?? meta.defaultModel, 120) || meta.defaultModel,
        input.proxyId ? cleanSingleLine(input.proxyId, 100) : null,
        clampCdpPort(input.cdpPort ?? 9222),
        sessionSlot,
        cleanSingleLine(input.watchDir ?? "", 1_000),
        cleanMultiLine(input.note ?? "", 600),
        initState,
        0,
        todayStamp(now),
        null,
        now,
        now,
        rev,
      );

    if (hasInitialKey && this.vault) {
      this.vault.set(externalSecretKey(id), input.apiKey!.trim());
    }

    const created = this.getAccount(id)!;
    this.host.emit("external.account", created);
    return created;
  }

  updateAccount(
    id: string,
    patch: Partial<{
      alias: string;
      avatar: number;
      transport: ExternalTransport;
      webUrl: string;
      apiBaseUrl: string;
      model: string;
      proxyId: string | null;
      cdpPort: number;
      watchDir: string;
      note: string;
      state: ExternalAccountState;
    }>,
  ): ExternalAccount {
    const cur = this.getAccount(id);
    if (!cur) throw new CommandError("Không tìm thấy tài khoản ngoài này", "not_found");

    const alias = patch.alias !== undefined ? cleanSingleLine(patch.alias, 80) : cur.alias;
    if (!alias) throw new CommandError("Nhập tên gợi nhớ cho tài khoản", "validation");
    const transport = patch.transport && VALID_EXTERNAL_TRANSPORTS.has(patch.transport) ? patch.transport : cur.transport;
    const nextWeb = patch.webUrl !== undefined ? cleanSingleLine(patch.webUrl, 500) : cur.webUrl;
    const safeWeb = nextWeb ? safeExternalHttpUrl(nextWeb) : cur.webUrl;
    if (nextWeb && !safeWeb) {
      throw new CommandError("URL trang web không hợp lệ (chỉ chấp nhận https:// hoặc localhost)", "validation");
    }
    const nextApi = patch.apiBaseUrl !== undefined ? cleanSingleLine(patch.apiBaseUrl, 500) : cur.apiBaseUrl;
    if (nextApi && !safeExternalHttpUrl(nextApi)) {
      throw new CommandError("Địa chỉ API không hợp lệ (chỉ chấp nhận https:// hoặc localhost)", "validation");
    }
    const nextState = patch.state && VALID_EXTERNAL_STATES.has(patch.state) ? patch.state : cur.state;
    const now = this.now();
    const rev = this.repo.nextRev();

    this.db
      .prepare(
        `UPDATE external_accounts
         SET alias=?, avatar=?, transport=?, web_url=?, api_base_url=?, model=?,
             proxy_id=?, cdp_port=?, watch_dir=?, note=?, state=?, updated_at=?, rev=?
         WHERE id=?`,
      )
      .run(
        alias,
        patch.avatar !== undefined ? Math.max(0, Math.min(7, Math.round(patch.avatar))) : cur.avatar,
        transport,
        safeWeb || cur.webUrl,
        nextApi,
        patch.model !== undefined ? cleanSingleLine(patch.model, 120) : cur.model,
        patch.proxyId !== undefined ? (patch.proxyId ? cleanSingleLine(patch.proxyId, 100) : null) : cur.proxyId,
        patch.cdpPort !== undefined ? clampCdpPort(patch.cdpPort) : cur.cdpPort,
        patch.watchDir !== undefined ? cleanSingleLine(patch.watchDir, 1_000) : cur.watchDir,
        patch.note !== undefined ? cleanMultiLine(patch.note, 600) : cur.note,
        nextState,
        now,
        rev,
        id,
      );
    const updated = this.getAccount(id)!;
    this.host.emit("external.account", updated);
    return updated;
  }

  setSecret(id: string, secret: string | null): ExternalAccount {
    const cur = this.getAccount(id);
    if (!cur) throw new CommandError("Không tìm thấy tài khoản ngoài này", "not_found");
    if (!this.vault) throw new CommandError("Kho khoá bảo mật chưa sẵn sàng", "unavailable");
    const clean = secret?.trim() ?? "";
    if (clean) this.vault.set(externalSecretKey(id), clean);
    else this.vault.delete(externalSecretKey(id));
    const rev = this.repo.nextRev();
    const nextState: ExternalAccountState = clean && cur.transport === "api" && cur.state === "new" ? "ready" : cur.state;
    this.db.prepare("UPDATE external_accounts SET state=?, updated_at=?, rev=? WHERE id=?").run(nextState, this.now(), rev, id);
    const updated = this.getAccount(id)!;
    this.host.emit("external.account", updated);
    return updated;
  }

  removeAccount(id: string): { deleted: boolean } {
    const cur = this.getAccount(id);
    if (!cur) return { deleted: false };
    try {
      this.vault?.delete(externalSecretKey(id));
    } catch {
      /* ignore */
    }
    this.db.prepare("DELETE FROM external_accounts WHERE id=?").run(id);
    this.host.emit("external.account.deleted", { id });
    return { deleted: true };
  }

  async openAccountBrowser(id: string, promptToCopy?: string): Promise<{ url: string; mode: "builtin_session" | "local_browser_cdp" }> {
    const acc = this.getAccount(id);
    if (!acc) throw new CommandError("Không tìm thấy tài khoản ngoài này", "not_found");
    if (!this.host.browsers) throw new CommandError("Cầu nối trình duyệt chưa sẵn sàng", "unavailable");
    const mode = acc.transport === "cdp" ? "local_browser_cdp" : "builtin_session";
    const res = await this.host.browsers.openToolBrowser({
      slotId: acc.sessionSlot,
      title: `${EXTERNAL_PLATFORM_META[acc.platform].shortLabel} — ${acc.alias}`,
      url: acc.webUrl,
      mode,
      cdpPort: acc.cdpPort,
      proxyId: acc.proxyId,
      promptToCopy,
    });
    return { url: res.url, mode: res.mode };
  }

  private bumpAccountUsage(accountId: string): void {
    const cur = this.getAccount(accountId);
    if (!cur) return;
    const now = this.now();
    const today = todayStamp(now);
    const nextCount = cur.todayCount + 1;
    const rev = this.repo.nextRev();
    this.db
      .prepare("UPDATE external_accounts SET today_count=?, today_date=?, last_used_at=?, updated_at=?, rev=? WHERE id=?")
      .run(nextCount, today, now, now, rev, accountId);
    const updated = this.getAccount(accountId);
    if (updated) this.host.emit("external.account", updated);
  }

  // ---------------------------------------------------------------- Multi-Platform Jobs & Batches

  listJobs(limit = 80): ExternalJob[] {
    const cap = Math.max(1, Math.min(200, limit));
    const rows = this.db.prepare("SELECT * FROM external_jobs ORDER BY created_at DESC LIMIT ?").all(cap) as Row[];
    return rows.map((r) => this.mapJob(r));
  }

  getJob(id: string): ExternalJob | null {
    const r = this.db.prepare("SELECT * FROM external_jobs WHERE id=?").get(id) as Row | undefined;
    return r ? this.mapJob(r) : null;
  }

  private updateJob(
    id: string,
    patch: Partial<{
      accountId: string | null;
      accountAlias: string | null;
      state: ExternalJobState;
      outputText: string;
      files: ExternalJobFile[];
      error: string | null;
      completedAt: number | null;
    }>,
  ): ExternalJob | null {
    const cur = this.getJob(id);
    if (!cur) return null;
    const now = this.now();
    const rev = this.repo.nextRev();
    this.db
      .prepare(
        `UPDATE external_jobs
         SET account_id=?, account_alias=?, state=?, output_text=?, files_json=?, error=?, updated_at=?, completed_at=?, rev=?
         WHERE id=?`,
      )
      .run(
        patch.accountId !== undefined ? patch.accountId : cur.accountId,
        patch.accountAlias !== undefined ? patch.accountAlias : cur.accountAlias,
        patch.state ?? cur.state,
        patch.outputText !== undefined ? patch.outputText : cur.outputText,
        JSON.stringify(patch.files !== undefined ? patch.files : cur.files),
        patch.error !== undefined ? patch.error : cur.error,
        now,
        patch.completedAt !== undefined ? patch.completedAt : cur.completedAt,
        rev,
        id,
      );
    const updated = this.getJob(id);
    if (updated) this.host.emit("external.job", updated);
    return updated;
  }

  private insertJob(input: {
    batchName: string | null;
    platform: ExternalPlatform;
    accountPref: string;
    kind: ExternalJobKind;
    prompt: string;
    aspectRatio: ExternalAspectRatio;
  }): ExternalJob {
    const id = `ej_${randomUUID().slice(0, 8)}`;
    const now = this.now();
    const rev = this.repo.nextRev();
    this.db
      .prepare(
        `INSERT INTO external_jobs(
          id, batch_name, platform, account_pref, account_id, account_alias,
          kind, prompt, aspect_ratio, state, output_text, files_json, error,
          created_at, updated_at, completed_at, rev
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        input.batchName,
        input.platform,
        input.accountPref || "auto",
        null,
        null,
        input.kind,
        input.prompt,
        input.aspectRatio,
        "queued",
        "",
        "[]",
        null,
        now,
        now,
        null,
        rev,
      );
    const job = this.getJob(id)!;
    this.host.emit("external.job", job);
    return job;
  }

  async submitJob(input: {
    platform: ExternalPlatform;
    accountPref?: string;
    kind?: ExternalJobKind;
    prompt: string;
    aspectRatio?: ExternalAspectRatio;
    batchName?: string | null;
  }): Promise<ExternalJob> {
    if (!VALID_EXTERNAL_PLATFORMS.has(input.platform)) {
      throw new CommandError("Nền tảng không hợp lệ", "validation");
    }
    const prompt = cleanMultiLine(input.prompt, 32_000).trim();
    if (!prompt) throw new CommandError("Nhập mô tả trước khi gửi", "validation");
    const acc = pickPoolAccount(this.listAccounts(input.platform), input.platform, input.accountPref ?? "auto");
    if (!acc) {
      throw new CommandError("Chưa có tài khoản hoạt động nào cho nền tảng này — hãy thêm tài khoản trước", "not_found");
    }
    const job = this.insertJob({
      batchName: input.batchName ? cleanSingleLine(input.batchName, 120) : null,
      platform: input.platform,
      accountPref: input.accountPref || "auto",
      kind: input.kind ?? EXTERNAL_PLATFORM_META[input.platform].defaultJobKind,
      prompt,
      aspectRatio: input.aspectRatio ?? "9:16",
    });
    await this.dispatchNext();
    return this.getJob(job.id)!;
  }

  async submitBatch(input: {
    name: string;
    platform: ExternalPlatform;
    accountPref?: string;
    kind?: ExternalJobKind;
    aspectRatio?: ExternalAspectRatio;
    prompts: string[];
  }): Promise<{ batchName: string; jobs: ExternalJob[] }> {
    if (!VALID_EXTERNAL_PLATFORMS.has(input.platform)) {
      throw new CommandError("Nền tảng không hợp lệ", "validation");
    }
    const cleanPrompts = input.prompts.map((p) => cleanMultiLine(p, 32_000).trim()).filter(Boolean).slice(0, 500);
    if (cleanPrompts.length === 0) {
      throw new CommandError("Danh sách prompt đang trống", "validation");
    }
    const acc = pickPoolAccount(this.listAccounts(input.platform), input.platform, input.accountPref ?? "auto");
    if (!acc) {
      throw new CommandError("Chưa có tài khoản hoạt động nào cho nền tảng này — hãy thêm tài khoản trước", "not_found");
    }
    const batchName = cleanSingleLine(input.name, 120) || `${EXTERNAL_PLATFORM_META[input.platform].shortLabel} #${new Date(this.now()).toLocaleTimeString()}`;
    const kind = input.kind ?? EXTERNAL_PLATFORM_META[input.platform].defaultJobKind;
    const created = cleanPrompts.map((prompt) =>
      this.insertJob({
        batchName,
        platform: input.platform,
        accountPref: input.accountPref || "auto",
        kind,
        prompt,
        aspectRatio: input.aspectRatio ?? "9:16",
      }),
    );
    await this.dispatchNext();
    return { batchName, jobs: created.map((j) => this.getJob(j.id) ?? j) };
  }

  /** Drives queued external jobs: runs API jobs automatically, and launches one assisted browser job at a time per user focus. */
  async dispatchNext(): Promise<void> {
    if (this.pumpingApi) return;
    this.pumpingApi = true;
    try {
      const queued = (this.db.prepare("SELECT * FROM external_jobs WHERE state='queued' ORDER BY created_at ASC").all() as Row[]).map((r) =>
        this.mapJob(r),
      );
      const hasActiveBrowser = Boolean(
        this.db.prepare("SELECT id FROM external_jobs WHERE state='waiting_browser' LIMIT 1").get(),
      );
      let browserOpenedNow = hasActiveBrowser;

      for (const job of queued) {
        const acc = pickPoolAccount(this.listAccounts(job.platform), job.platform, job.accountPref);
        if (!acc) {
          this.updateJob(job.id, {
            state: "failed",
            error: "Không còn tài khoản sẵn sàng cho nền tảng này",
            completedAt: this.now(),
          });
          continue;
        }
        if (acc.transport === "api") {
          await this.runApiJob(job, acc);
        } else if (!browserOpenedNow) {
          browserOpenedNow = true;
          await this.openAssistedBrowserJob(job, acc);
        }
      }
    } finally {
      this.pumpingApi = false;
    }
  }

  private outputDirFor(platform: ExternalPlatform): string {
    const dir = path.join(this.host.outputRoot(), "external-outputs", platform);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  private async runApiJob(job: ExternalJob, acc: ExternalAccount): Promise<void> {
    this.updateJob(job.id, { state: "running", accountId: acc.id, accountAlias: acc.alias, error: null });
    this.bumpAccountUsage(acc.id);
    const virtualNode = this.toVirtualToolNode(acc, job.kind, job.aspectRatio);
    const res = await runToolNode(
      virtualNode,
      job.prompt,
      [],
      this.readSecret(acc.id),
      this.outputDirFor(job.platform),
      {
        fetchImpl: this.host.fetchImpl ?? globalThis.fetch,
        makePreviewUrl: (p) => this.host.makePreviewUrl(p),
        now: () => this.now(),
      },
    );
    if (res.status === "done") {
      this.updateJob(job.id, {
        state: "completed",
        outputText: res.outputText,
        files: res.files.map((f) => ({ path: f.path, name: f.name, kind: f.kind, previewUrl: f.previewUrl ?? null })),
        completedAt: this.now(),
      });
    } else if (res.status === "needs_manual") {
      this.updateJob(job.id, {
        state: "failed",
        error: res.message,
        completedAt: this.now(),
      });
    } else {
      this.updateJob(job.id, {
        state: "failed",
        error: res.error,
        completedAt: this.now(),
      });
    }
  }

  private async openAssistedBrowserJob(job: ExternalJob, acc: ExternalAccount): Promise<void> {
    this.bumpAccountUsage(acc.id);
    this.browserBaselines.set(job.id, this.now() - 1_500);
    const virtualNode = this.toVirtualToolNode(acc, job.kind, job.aspectRatio);
    let note = "Đã mở trình duyệt thành phần — hãy kiểm tra prompt đã điền và bấm tạo trên trang.";
    if (this.host.browsers) {
      try {
        const res = await this.host.browsers.executeToolBridgeAction(virtualNode, {
          action: "fill_prompt",
          text: job.prompt,
        });
        note = res.message;
      } catch (err) {
        note = err instanceof Error ? err.message : String(err);
      }
    }
    this.updateJob(job.id, {
      state: "waiting_browser",
      accountId: acc.id,
      accountAlias: acc.alias,
      outputText: note,
      error: null,
    });
  }

  async reopenJobBrowser(jobId: string): Promise<ExternalJob> {
    const job = this.getJob(jobId);
    if (!job) throw new CommandError("Không tìm thấy lượt tạo này", "not_found");
    const acc =
      (job.accountId ? this.getAccount(job.accountId) : null) ??
      pickPoolAccount(this.listAccounts(job.platform), job.platform, job.accountPref);
    if (!acc) throw new CommandError("Không tìm thấy tài khoản tương ứng", "not_found");
    if (this.host.browsers) {
      const virtualNode = this.toVirtualToolNode(acc, job.kind, job.aspectRatio);
      await this.host.browsers.executeToolBridgeAction(virtualNode, {
        action: "fill_prompt",
        text: job.prompt,
      });
    }
    return this.getJob(jobId)!;
  }

  /**
   * Completes a `waiting_browser` job by either:
   * - importing an explicitly picked `filePath`, OR
   * - auto-capturing newly modified media files from the account's watch/Downloads folder, OR
   * - capturing the current sanitized browser page summary.
   * Then automatically launches the NEXT queued browser job!
   */
  async completeBrowserJob(
    jobId: string,
    opts: { captureWatchFiles?: boolean; filePath?: string; note?: string } = {},
  ): Promise<ExternalJob> {
    const job = this.getJob(jobId);
    if (!job) throw new CommandError("Không tìm thấy lượt tạo này", "not_found");
    const acc = job.accountId ? this.getAccount(job.accountId) : null;
    const outDir = this.outputDirFor(job.platform);
    const collected: ExternalJobFile[] = [...job.files];

    const importFile = (srcPath: string) => {
      if (!fs.existsSync(srcPath) || !fs.statSync(srcPath).isFile()) return;
      const safeName = `${this.now()}_${path.basename(srcPath).replace(/[^a-zA-Z0-9._-]+/g, "_")}`;
      const dest = path.join(outDir, safeName);
      if (path.resolve(srcPath) !== path.resolve(dest)) fs.copyFileSync(srcPath, dest);
      collected.push({
        path: dest,
        name: path.basename(dest),
        kind: classifyFileKind(dest),
        previewUrl: this.host.makePreviewUrl(dest),
      });
    };

    if (opts.filePath) {
      importFile(opts.filePath);
    } else if (opts.captureWatchFiles && acc && this.host.browsers) {
      const since = this.browserBaselines.get(job.id) ?? job.createdAt;
      const virtualNode = this.toVirtualToolNode(acc, job.kind, job.aspectRatio);
      const recent = this.host.browsers.listRecentWatchFiles(virtualNode, 6);
      const fresh = recent.filter((f) => f.modifiedAt >= since);
      const chosen = fresh.length > 0 ? fresh.slice(0, 3) : recent.slice(0, 1);
      for (const f of chosen) importFile(f.path);
    }

    let summary = (opts.note ?? "").trim();
    if (!summary && acc && this.host.browsers) {
      const snap = await this.host.browsers.inspectToolSession(this.toVirtualToolNode(acc, job.kind, job.aspectRatio)).catch(() => null);
      if (snap?.pageTitle || snap?.textExcerpt) {
        summary = [snap.pageTitle, snap.textExcerpt].filter(Boolean).join("\n\n").slice(0, 1200);
      }
    }
    if (!summary && collected.length > 0) {
      summary = collected.map((f) => f.name).join(", ");
    }

    this.browserBaselines.delete(job.id);
    const done = this.updateJob(job.id, {
      state: "completed",
      outputText: summary || job.outputText,
      files: collected,
      completedAt: this.now(),
    })!;
    // Mark account ready once user has completed at least one browser turn!
    if (acc && acc.state === "new") {
      this.updateAccount(acc.id, { state: "ready" });
    }
    await this.dispatchNext();
    return done;
  }

  async cancelJob(jobId: string): Promise<ExternalJob> {
    const job = this.getJob(jobId);
    if (!job) throw new CommandError("Không tìm thấy lượt tạo này", "not_found");
    this.browserBaselines.delete(jobId);
    const updated = this.updateJob(jobId, { state: "cancelled", completedAt: this.now() })!;
    await this.dispatchNext();
    return updated;
  }

  async retryJob(jobId: string): Promise<ExternalJob> {
    const job = this.getJob(jobId);
    if (!job) throw new CommandError("Không tìm thấy lượt tạo này", "not_found");
    this.updateJob(jobId, { state: "queued", error: null, completedAt: null });
    await this.dispatchNext();
    return this.getJob(jobId)!;
  }

  deleteJob(jobId: string): { deleted: boolean } {
    this.browserBaselines.delete(jobId);
    this.db.prepare("DELETE FROM external_jobs WHERE id=?").run(jobId);
    this.host.emit("external.job.deleted", { id: jobId });
    return { deleted: true };
  }

  /** Build 6.11 — returns non-secret summaries of API accounts usable for Whisper transcription. */
  listVoiceApiAccounts(): ExternalAccount[] {
    return listWhisperCapableAccounts(this.listAccounts());
  }

  /** Build 6.11 — reads vault-stored API key in main process ONLY for audio transcription (never sent to renderer). */
  getVoiceApiConfig(accountId?: string | null): { id: string; alias: string; apiBaseUrl: string; apiKey: string } | null {
    const candidates = this.listVoiceApiAccounts();
    const picked = accountId ? candidates.find((a) => a.id === accountId) : candidates[0];
    if (!picked) return null;
    const key = this.readSecret(picked.id);
    if (!key) return null;
    return { id: picked.id, alias: picked.alias, apiBaseUrl: picked.apiBaseUrl, apiKey: key };
  }
}
