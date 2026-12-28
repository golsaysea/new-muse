import fs from "node:fs";
import {
  buildFirefoxBatchPayload,
  DEFAULT_FIREFOX_BRIDGE_URL,
  FIREFOX_PLATFORM_META,
  normalizeLoopbackBridgeUrl,
  type FirefoxBridgeConfig,
  type FirefoxBridgeStatus,
  type FirefoxInteropPermissionPolicy,
  type FirefoxPlatform,
  type FirefoxSubmitSegmentInput,
  type FirefoxTaskSummary,
  type ProCreationParams,
} from "../shared/firefoxBridge";
import type { InteropAccountRecord } from "../shared/cookieSync";
import { CommandError } from "./commandError";
import type { Repo } from "./repo";
import type { Vault } from "./vault";

const META_URL_KEY = "firefox_bridge_url";
const META_ENABLED_KEY = "firefox_bridge_enabled";
const VAULT_TOKEN_KEY = "firefox_bridge_token";
const MAX_REF_FILE_BYTES = 15 * 1024 * 1024;

export interface FirefoxBridgeHost {
  fetchImpl: typeof fetch;
  log?(level: "info" | "warn" | "error", scope: string, msg: string, data?: Record<string, unknown>): void;
}

/**
 * Build 6.13 (v1.0.18) — Local loopback bridge to Firefox Multi-Account Manager (`127.0.0.1:19774`).
 * Enables both Studio Pro Creation and free Muse AI employees to dispatch low-RAM multi-container
 * video/image jobs into Firefox and pull live task status back into New-muse.
 */
export class FirefoxBridgeService {
  constructor(
    private readonly repo: Repo,
    private readonly vault: Vault | null,
    private readonly host: FirefoxBridgeHost,
  ) {}

  getConfig(): FirefoxBridgeConfig {
    const enabled = this.repo.getMeta(META_ENABLED_KEY) === "1";
    const rawUrl = this.repo.getMeta(META_URL_KEY) || DEFAULT_FIREFOX_BRIDGE_URL;
    let url = DEFAULT_FIREFOX_BRIDGE_URL;
    try {
      url = normalizeLoopbackBridgeUrl(rawUrl);
    } catch {
      url = DEFAULT_FIREFOX_BRIDGE_URL;
    }
    return { enabled, url, hasToken: Boolean(this.readToken()) };
  }

  private readToken(): string {
    if (!this.vault) return "";
    try {
      return (this.vault.get(VAULT_TOKEN_KEY) ?? "").trim();
    } catch {
      return "";
    }
  }

  saveConfig(input: { enabled?: boolean; url?: string; token?: string | null }): FirefoxBridgeConfig {
    if (typeof input.enabled === "boolean") {
      this.repo.setMeta(META_ENABLED_KEY, input.enabled ? "1" : "0");
    }
    if (typeof input.url === "string") {
      let clean: string;
      try {
        clean = normalizeLoopbackBridgeUrl(input.url);
      } catch (e) {
        throw new CommandError((e as Error).message, "validation");
      }
      this.repo.setMeta(META_URL_KEY, clean);
    }
    if (input.token !== undefined && this.vault) {
      const trimmed = (input.token ?? "").trim();
      if (trimmed) this.vault.set(VAULT_TOKEN_KEY, trimmed);
      else this.vault.delete(VAULT_TOKEN_KEY);
    }
    return this.getConfig();
  }

  private async requestJson(
    method: "GET" | "POST",
    routePath: string,
    body?: Record<string, unknown>,
    timeoutMs = 15_000,
  ): Promise<Record<string, unknown>> {
    const cfg = this.getConfig();
    const token = this.readToken();
    const headers: Record<string, string> = { Accept: "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body) headers["Content-Type"] = "application/json";

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const resp = await this.host.fetchImpl(`${cfg.url}${routePath}`, {
        method,
        headers,
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: ac.signal,
      });
      const raw = await resp.text();
      let parsed: Record<string, unknown> = {};
      try {
        const j = JSON.parse(raw);
        if (j && typeof j === "object") parsed = j as Record<string, unknown>;
      } catch {
        parsed = { raw };
      }
      if (!resp.ok) {
        const errMsg = typeof parsed.error === "string" ? parsed.error : `HTTP ${resp.status}`;
        throw new CommandError(errMsg, resp.status === 401 || resp.status === 403 ? "auth_failed" : "upstream_error");
      }
      return parsed;
    } catch (e) {
      if (e instanceof CommandError) throw e;
      throw new CommandError("Không kết nối được cầu nối Firefox (127.0.0.1:19774) — hãy mở trình duyệt Firefox đa tài khoản trước", "unreachable");
    } finally {
      clearTimeout(timer);
    }
  }

  async status(): Promise<FirefoxBridgeStatus> {
    const cfg = this.getConfig();
    try {
      const data = await this.requestJson("GET", "/api/v1/status", undefined, 3_500);
      const result = (data.result && typeof data.result === "object" ? data.result : data) as Record<string, unknown>;
      const version = typeof result.version === "string" ? result.version : typeof data.version === "string" ? data.version : null;
      const variant = typeof result.variant === "string" ? result.variant : null;
      const defaultLanguage = typeof result.defaultLanguage === "string" ? result.defaultLanguage : null;
      const interopReady = Boolean(result.interopReady);
      const running = Number(result.running ?? result.active ?? result.runningCount ?? 0) || 0;
      const queued = Number(result.queued ?? result.pending ?? result.queuedCount ?? 0) || 0;
      const tag = variant ? `${version ?? ""}-${variant}` : (version ?? "");
      return {
        enabled: cfg.enabled,
        connected: true,
        url: cfg.url,
        hasToken: cfg.hasToken,
        version,
        variant,
        defaultLanguage,
        interopReady,
        activeTasks: running + queued,
        summary: tag ? `Firefox Multi-Account v${tag}` : "Firefox Bridge OK",
        error: null,
      };
    } catch (e) {
      return {
        enabled: cfg.enabled,
        connected: false,
        url: cfg.url,
        hasToken: cfg.hasToken,
        version: null,
        variant: null,
        defaultLanguage: null,
        interopReady: false,
        activeTasks: 0,
        summary: "",
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  private refIdsToDataUrls(refIds: readonly string[], maxRefs: number): string[] {
    const out: string[] = [];
    for (const id of refIds.slice(0, maxRefs)) {
      const ref = this.repo.getRef(id);
      if (!ref || !ref.path || !fs.existsSync(ref.path)) continue;
      try {
        const st = fs.statSync(ref.path);
        if (!st.isFile() || st.size <= 0 || st.size > MAX_REF_FILE_BYTES) continue;
        const buf = fs.readFileSync(ref.path);
        const mime = ref.mime || "image/png";
        out.push(`data:${mime};base64,${buf.toString("base64")}`);
      } catch {
        /* skip unreadable file */
      }
    }
    return out;
  }

  async submit(input: {
    platform: FirefoxPlatform;
    batchName?: string;
    params?: Partial<ProCreationParams>;
    prompts: readonly string[];
    referenceIds?: readonly string[];
  }): Promise<{ ok: boolean; batchId: string | null; taskIds: string[]; platform: FirefoxPlatform; count: number }> {
    const meta = FIREFOX_PLATFORM_META[input.platform];
    if (!meta) throw new CommandError("Nền tảng Firefox không hợp lệ", "validation");
    const cleanPrompts = input.prompts.map((p) => p.trim()).filter(Boolean).slice(0, 200);
    if (cleanPrompts.length === 0) throw new CommandError("Nhập mô tả trước khi gửi", "validation");

    const refDataUrls = input.referenceIds?.length ? this.refIdsToDataUrls(input.referenceIds, meta.maxRefs) : [];
    const segments: FirefoxSubmitSegmentInput[] = cleanPrompts.map((prompt) => ({
      prompt,
      images: refDataUrls,
    }));
    const payload = buildFirefoxBatchPayload({
      platform: input.platform,
      batchName: (input.batchName ?? "").trim() || `New-muse_${meta.shortLabel}`,
      params: input.params ?? {},
      segments,
    });

    const res = await this.requestJson("POST", "/api/v1/batches", payload, 60_000);
    const body = (res.result && typeof res.result === "object" ? res.result : res) as Record<string, unknown>;
    const batchId = typeof body.batchId === "string" ? body.batchId : null;
    const taskIds = Array.isArray(body.taskIds) ? body.taskIds.map(String) : [];
    this.host.log?.("info", "firefox", "submitted batch", { platform: input.platform, count: cleanPrompts.length, batchId });
    return { ok: true, batchId, taskIds, platform: input.platform, count: cleanPrompts.length };
  }

  async listTasks(limit = 30): Promise<FirefoxTaskSummary[]> {
    const res = await this.requestJson("GET", `/api/v1/tasks?limit=${Math.max(1, Math.min(100, limit))}`, undefined, 8_000);
    const body = (res.result && typeof res.result === "object" ? res.result : res) as Record<string, unknown>;
    const rawList = Array.isArray(body.tasks) ? body.tasks : Array.isArray(res.tasks) ? res.tasks : [];
    return rawList.slice(0, limit).map((item) => {
      const r = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
      return {
        id: String(r.id ?? ""),
        platform: String(r.platform ?? "flow"),
        batchName: String(r.batchName ?? r.batch ?? ""),
        prompt: String(r.prompt ?? ""),
        status: String(r.status ?? r.state ?? "queued"),
        account: String(r.account ?? r.accountAlias ?? r.container ?? ""),
        createdAt: Number(r.createdAt ?? Date.now()) || Date.now(),
        error: typeof r.error === "string" ? r.error : null,
        outputUrl: typeof r.outputUrl === "string" ? r.outputUrl : typeof r.downloadUrl === "string" ? r.downloadUrl : null,
      };
    });
  }

  async taskAction(input: { action: "pause" | "resume" | "cancel" | "retry"; taskId?: string; platform?: string }): Promise<Record<string, unknown>> {
    return this.requestJson("POST", "/api/v1/tasks/action", input, 15_000);
  }

  async fetchInteropAccounts(opts?: { includeCookies?: boolean; platform?: string; domains?: string }): Promise<{
    variant: string;
    defaultLanguage: string;
    allowCookieSync: boolean;
    accounts: InteropAccountRecord[];
  }> {
    const qs = new URLSearchParams();
    if (opts?.includeCookies) qs.set("includeCookies", "1");
    if (opts?.platform) qs.set("platform", opts.platform);
    if (opts?.domains) qs.set("domains", opts.domains);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    const res = await this.requestJson("GET", `/api/v1/interop/accounts${suffix}`, undefined, 20_000);
    const body = (res.result && typeof res.result === "object" ? res.result : res) as Record<string, unknown>;
    return {
      variant: typeof body.variant === "string" ? body.variant : "y",
      defaultLanguage: typeof body.defaultLanguage === "string" ? body.defaultLanguage : "en",
      allowCookieSync: Boolean(body.allowCookieSync),
      accounts: Array.isArray(body.accounts) ? (body.accounts as InteropAccountRecord[]) : [],
    };
  }

  async pushInteropAccounts(payload: {
    accounts: InteropAccountRecord[];
    syncCookies?: boolean;
    domains?: string;
  }): Promise<{ created: number; matched: number; skippedProtected: number; cookiesImported: number }> {
    const res = await this.requestJson("POST", "/api/v1/interop/import-accounts", payload, 30_000);
    const body = (res.result && typeof res.result === "object" ? res.result : res) as Record<string, unknown>;
    return {
      created: Number(body.created || 0),
      matched: Number(body.matched || 0),
      skippedProtected: Number(body.skippedProtected || 0),
      cookiesImported: Number(body.cookiesImported || 0),
    };
  }

  async getPermissions(): Promise<{ policy: FirefoxInteropPermissionPolicy; auditCount: number }> {
    const res = await this.requestJson("GET", "/api/v1/interop/permissions", undefined, 8_000);
    const body = (res.result && typeof res.result === "object" ? res.result : res) as Record<string, unknown>;
    return {
      policy: body.policy as FirefoxInteropPermissionPolicy,
      auditCount: Number(body.auditCount || 0),
    };
  }

  async savePermissions(patch: Partial<FirefoxInteropPermissionPolicy>): Promise<{ policy: FirefoxInteropPermissionPolicy }> {
    const res = await this.requestJson("POST", "/api/v1/interop/permissions", { op: "save", patch }, 10_000);
    const body = (res.result && typeof res.result === "object" ? res.result : res) as Record<string, unknown>;
    return { policy: body.policy as FirefoxInteropPermissionPolicy };
  }
}
