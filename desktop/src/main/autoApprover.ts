import { randomUUID } from "node:crypto";
import {
  cleanDomainPattern,
  DEFAULT_APPROVER_BLACKLIST,
  defaultAutoApproverConfig,
  evaluateMuseTurn,
  summarizeAuditToday,
  type ApprovalAuditCategory,
  type ApprovalAuditEntry,
  type AutoApproverConfig,
  type AutoApproverRuntimeState,
} from "../shared/autoApprover";
import type { MuseChoice } from "../shared/museChoices";
import type { Repo } from "./repo";

const META_CFG_KEY = "auto_approver_config_v1";
const META_LOGS_KEY = "auto_approver_logs_v1";
const MAX_AUDIT_LOGS = 400;

export interface AutoApproverHost {
  now(): number;
  emit(type: string, payload: unknown): void;
  notify?(n: { kind: "info"; title: string; body: string; route: string }): void;
  log?(level: "info" | "warn" | "error", scope: string, msg: string, data?: Record<string, unknown>): void;
}

export interface AutoApproverSnapshot {
  config: AutoApproverConfig;
  logs: ApprovalAuditEntry[];
  today: { todayBlock: number; todayAlert: number; todaySmart: number; todayAllow: number };
}

/**
 * Build 6.13 (v1.0.18) — Main-process Native Auto-Approver & Domain Firewall service.
 * Persists user rules and audit logs in SQLite `meta` (zero plaintext credentials),
 * evaluates background Muse employee turns directly inside `TaskService.finish()`,
 * and enforces hard-danger human confirmation + blacklist streak alerts.
 */
export class AutoApproverService {
  private cfg: AutoApproverConfig;
  private logs: ApprovalAuditEntry[];
  private runtime: AutoApproverRuntimeState = {
    threadReplyCounts: new Map(),
    lastReplyAt: 0,
    lastReplyFingerprint: "",
    ruleLastFired: new Map(),
    recentReplyTimes: [],
    lastFallbackAt: 0,
  };

  constructor(
    private readonly repo: Repo,
    private readonly host: AutoApproverHost,
  ) {
    this.cfg = this.loadConfig();
    this.logs = this.loadLogs();
  }

  private loadConfig(): AutoApproverConfig {
    const base = defaultAutoApproverConfig();
    const raw = this.repo.getMeta(META_CFG_KEY);
    if (!raw) return base;
    try {
      const parsed = JSON.parse(raw) as Partial<AutoApproverConfig>;
      return {
        ...base,
        ...parsed,
        whitelist: Array.isArray(parsed.whitelist) ? parsed.whitelist : base.whitelist,
        blacklist: Array.isArray(parsed.blacklist) ? parsed.blacklist : base.blacklist,
        customAllowedOps: Array.isArray(parsed.customAllowedOps) ? parsed.customAllowedOps : base.customAllowedOps,
        customDangerOps: Array.isArray(parsed.customDangerOps) ? parsed.customDangerOps : base.customDangerOps,
        smartRules: Array.isArray(parsed.smartRules) ? parsed.smartRules : base.smartRules,
      };
    } catch {
      return base;
    }
  }

  private loadLogs(): ApprovalAuditEntry[] {
    const raw = this.repo.getMeta(META_LOGS_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as ApprovalAuditEntry[]).slice(0, MAX_AUDIT_LOGS) : [];
    } catch {
      return [];
    }
  }

  private persistConfig(): void {
    this.repo.setMeta(META_CFG_KEY, JSON.stringify(this.cfg));
    this.host.emit("approver.updated", this.snapshot());
  }

  private persistLogs(): void {
    this.repo.setMeta(META_LOGS_KEY, JSON.stringify(this.logs.slice(0, MAX_AUDIT_LOGS)));
    this.host.emit("approver.updated", this.snapshot());
  }

  private appendLog(source: string, category: ApprovalAuditCategory, action: string, choice: string): void {
    const entry: ApprovalAuditEntry = {
      id: `ap_${randomUUID().slice(0, 8)}`,
      time: this.host.now(),
      source: source.slice(0, 80),
      category,
      action: action.slice(0, 220),
      choice: choice.slice(0, 120),
    };
    this.logs = [entry, ...this.logs].slice(0, MAX_AUDIT_LOGS);
    this.persistLogs();
  }

  snapshot(): AutoApproverSnapshot {
    return {
      config: { ...this.cfg },
      logs: this.logs.slice(0, 120),
      today: summarizeAuditToday(this.logs, this.host.now()),
    };
  }

  saveConfig(patch: Partial<AutoApproverConfig>): AutoApproverSnapshot {
    const next: AutoApproverConfig = {
      ...this.cfg,
      ...patch,
      blacklistStreakThreshold: Math.max(1, Math.min(20, Number(patch.blacklistStreakThreshold ?? this.cfg.blacklistStreakThreshold) || 3)),
      smartMaxPerHour: Math.max(1, Math.min(120, Number(patch.smartMaxPerHour ?? this.cfg.smartMaxPerHour) || 15)),
      smartGlobalCooldown: Math.max(3, Math.min(600, Number(patch.smartGlobalCooldown ?? this.cfg.smartGlobalCooldown) || 15)),
      fallbackCooldownSec: Math.max(10, Math.min(600, Number(patch.fallbackCooldownSec ?? this.cfg.fallbackCooldownSec) || 45)),
      maxRepliesPerThread: Math.max(1, Math.min(30, Number(patch.maxRepliesPerThread ?? this.cfg.maxRepliesPerThread) || 5)),
    };
    if (Array.isArray(patch.whitelist)) {
      next.whitelist = [...new Set(patch.whitelist.map(cleanDomainPattern).filter((x): x is string => Boolean(x)))];
    }
    if (Array.isArray(patch.blacklist)) {
      next.blacklist = [...new Set(patch.blacklist.map(cleanDomainPattern).filter((x): x is string => Boolean(x)))];
    }
    this.cfg = next;
    this.persistConfig();
    return this.snapshot();
  }

  updateDomainList(listType: "whitelist" | "blacklist", domain: string, action: "add" | "remove"): AutoApproverSnapshot {
    const clean = cleanDomainPattern(domain);
    if (!clean) return this.snapshot();
    let wl = [...this.cfg.whitelist];
    let bl = [...this.cfg.blacklist];
    if (action === "add") {
      if (listType === "whitelist") {
        if (!wl.includes(clean)) wl.unshift(clean);
        bl = bl.filter((x) => x !== clean);
      } else {
        if (!bl.includes(clean)) bl.unshift(clean);
        wl = wl.filter((x) => x !== clean);
      }
    } else {
      if (listType === "whitelist") wl = wl.filter((x) => x !== clean);
      else bl = bl.filter((x) => x !== clean);
    }
    this.cfg = { ...this.cfg, whitelist: wl, blacklist: bl };
    this.persistConfig();
    return this.snapshot();
  }

  resetBlacklist(): AutoApproverSnapshot {
    this.cfg = { ...this.cfg, blacklist: [...DEFAULT_APPROVER_BLACKLIST] };
    this.persistConfig();
    return this.snapshot();
  }

  ackAlert(): AutoApproverSnapshot {
    this.cfg = { ...this.cfg, blacklistStreakCount: 0, blacklistAlertPending: false, blacklistAlertMessage: "" };
    this.persistConfig();
    return this.snapshot();
  }

  clearLogs(): AutoApproverSnapshot {
    this.logs = [];
    this.persistLogs();
    return this.snapshot();
  }

  /**
   * Hook called from `TaskService.finish()` after a Muse employee completes a turn.
   * Returns a string reply to auto-send into the SAME conversation, or `null` for manual review.
   */
  evaluateEmployeeTurn(input: {
    taskCode: string;
    employeeName: string;
    text: string;
    choices: readonly MuseChoice[];
    sameConversation: boolean;
  }): string | null {
    if (!this.cfg.enabled || !input.sameConversation) return null;
    const res = evaluateMuseTurn({
      cfg: this.cfg,
      runtime: this.runtime,
      threadKey: input.taskCode,
      text: input.text,
      choices: input.choices,
      now: this.host.now(),
    });
    if (!res) return null;

    if (res.decision === "blocked_blacklist") {
      const nextStreak = (this.cfg.blacklistStreakCount || 0) + 1;
      const reached = nextStreak >= this.cfg.blacklistStreakThreshold;
      const alertMsg = `${input.employeeName} (${input.taskCode}): 连续拦截黑名单 ${nextStreak} 次（${res.blacklistTarget || "受限域名"}）`;
      this.cfg = {
        ...this.cfg,
        blacklistStreakCount: nextStreak,
        blacklistAlertPending: reached || this.cfg.blacklistAlertPending,
        blacklistAlertMessage: reached ? alertMsg : this.cfg.blacklistAlertMessage,
      };
      this.persistConfig();
      this.appendLog(`${input.employeeName} · ${input.taskCode}`, "security_block", res.summary, res.choiceLabel);
      if (reached) {
        this.appendLog(`${input.employeeName} · ${input.taskCode}`, "system_alert", `[连续拦截告警:${nextStreak}/${this.cfg.blacklistStreakThreshold}] ${res.blacklistTarget ?? ""}`, "高危告警");
        this.host.notify?.({
          kind: "info",
          title: "黑名单连续拦截告警",
          body: alertMsg,
          route: "/settings/approver",
        });
      }
      return res.replyText ?? null;
    }

    if (res.decision === "paused_cap" || res.decision === "manual") {
      this.appendLog(`${input.employeeName} · ${input.taskCode}`, res.category, res.summary, res.choiceLabel);
      return null;
    }

    if (res.decision === "reply" && res.replyText) {
      if (res.resetStreak && (this.cfg.blacklistStreakCount > 0 || this.cfg.blacklistAlertPending)) {
        this.cfg = { ...this.cfg, blacklistStreakCount: 0, blacklistAlertPending: false };
        this.persistConfig();
      }
      this.appendLog(`${input.employeeName} · ${input.taskCode}`, res.category, res.summary, res.choiceLabel);
      this.host.log?.("info", "approver", "auto-replied employee turn", { code: input.taskCode, category: res.category });
      return res.replyText;
    }

    return null;
  }
}
