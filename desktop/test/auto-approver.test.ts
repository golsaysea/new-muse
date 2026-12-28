import { describe, expect, it } from "vitest";
import {
  classifyMuseApprovalAction,
  cleanDomainPattern,
  defaultAutoApproverConfig,
  domainMatchesPattern,
  evaluateDomainSecurity,
  evaluateMuseTurn,
  extractTargetDomains,
  summarizeAuditToday,
  type AutoApproverRuntimeState,
} from "../src/shared/autoApprover";

function freshRuntime(): AutoApproverRuntimeState {
  return {
    threadReplyCounts: new Map(),
    lastReplyAt: 0,
    lastReplyFingerprint: "",
    ruleLastFired: new Map(),
    recentReplyTimes: [],
    lastFallbackAt: 0,
  };
}

describe("Build 6.13 — Native Auto-Approver & Domain Firewall", () => {
  it("stays disabled by default and NEVER auto-approves hard-danger actions (payment, delete, publish)", () => {
    const cfg = defaultAutoApproverConfig();
    expect(cfg.enabled).toBe(false);

    const enabledCfg = { ...cfg, enabled: true, customAllowedOps: ["checkout"] };
    // Even if someone mistakenly added "checkout" to customAllowedOps, hard-danger lock MUST win!
    expect(classifyMuseApprovalAction("Please approve checkout payment $50", enabledCfg)?.category).toBe("hard_danger");

    const res = evaluateMuseTurn({
      cfg: enabledCfg,
      runtime: freshRuntime(),
      threadKey: "V-0010",
      text: "Ready to publish public post and confirm payment?",
      choices: [{ options: ["Allow", "Deny"] }],
      now: 100_000,
    });
    expect(res?.decision).toBe("manual");
    expect(res?.replyText).toBeUndefined();
  });

  it("blocks blacklisted domains & aliases immediately and emits compliant redirect or Deny option", () => {
    const cfg = { ...defaultAutoApproverConfig(), enabled: true };
    expect(domainMatchesPattern("sub.example.cn", "*.cn")).toBe(true);
    expect(cleanDomainPattern("https://Docs.Google.com/spreadsheets/123")).toBe("docs.google.com");

    const targets = extractTargetDomains("Connect to https://www.tiktok.com/creator or deepseek");
    expect(targets).toContain("www.tiktok.com");
    expect(targets).toContain("deepseek.com");
    expect(evaluateDomainSecurity(targets, cfg.whitelist, cfg.blacklist).status).toBe("blacklisted");

    const blocked = evaluateMuseTurn({
      cfg,
      runtime: freshRuntime(),
      threadKey: "V-0011",
      text: "Allow accessing douyin.com to fetch references?",
      choices: [{ options: ["Allow", "Deny"] }],
      now: 200_000,
    });
    expect(blocked?.decision).toBe("blocked_blacklist");
    expect(blocked?.replyText).toBe("Deny");
  });

  it("auto-allows basic Google Sheets / Drive operations & whitelisted domains while locking dangerous ops", () => {
    const cfg = { ...defaultAutoApproverConfig(), enabled: true };
    const allowSheets = evaluateMuseTurn({
      cfg,
      runtime: freshRuntime(),
      threadKey: "V-0012",
      text: "Allow Google Sheets batch update on docs.google.com?",
      choices: [{ options: ["允许", "拒绝"] }],
      now: 300_000,
    });
    expect(allowSheets?.decision).toBe("reply");
    expect(allowSheets?.replyText).toBe("允许");

    const dangerDrive = evaluateMuseTurn({
      cfg,
      runtime: freshRuntime(),
      threadKey: "V-0013",
      text: "Allow Google Drive delete folder on drive.google.com?",
      choices: [{ options: ["允许", "拒绝"] }],
      now: 350_000,
    });
    expect(dangerDrive).toBeNull(); // driveDangerMode defaults to "manual"
  });

  it("runs compliant smart follow-up rules with per-thread cap, cooldown, dedup, and audit summary", () => {
    const cfg = { ...defaultAutoApproverConfig(), enabled: true, maxRepliesPerThread: 2, smartGlobalCooldown: 10 };
    const rt = freshRuntime();

    // First match succeeds
    const r1 = evaluateMuseTurn({
      cfg,
      runtime: rt,
      threadKey: "V-0020",
      text: "第一批 10 条脚本已写好，是否继续下一批？",
      choices: [],
      now: 100_000,
    });
    expect(r1?.decision).toBe("reply");
    expect(r1?.replyText).toBe("继续");

    // Same text within dedup window is ignored
    const rDup = evaluateMuseTurn({
      cfg,
      runtime: rt,
      threadKey: "V-0020",
      text: "第一批 10 条脚本已写好，是否继续下一批？",
      choices: [],
      now: 200_000,
    });
    expect(rDup).toBeNull();

    // Second distinct match succeeds after cooldown
    const r2 = evaluateMuseTurn({
      cfg,
      runtime: rt,
      threadKey: "V-0020",
      text: "第二批完成，确认开始下一步？",
      choices: [],
      now: 250_000,
    });
    expect(r2?.decision).toBe("reply");
    expect(r2?.replyText).toBe("确认，请继续下一步。");

    // Third match hits maxRepliesPerThread (2) and auto-pauses anti-loop
    const r3 = evaluateMuseTurn({
      cfg,
      runtime: rt,
      threadKey: "V-0020",
      text: "第三批完成，是否继续？",
      choices: [],
      now: 400_000,
    });
    expect(r3?.decision).toBe("paused_cap");

    const now = Date.now();
    const sum = summarizeAuditToday(
      [
        { id: "1", time: now, source: "A", category: "sheets_basic", action: "ok", choice: "Allow" },
        { id: "2", time: now, source: "A", category: "security_block", action: "黑名单拦截", choice: "Deny" },
        { id: "3", time: now, source: "A", category: "smart", action: "智能跟进", choice: "继续" },
        { id: "4", time: now, source: "A", category: "system_alert", action: "上限暂停", choice: "暂停" },
      ],
      now,
    );
    expect(sum).toEqual({ todayAllow: 1, todayBlock: 1, todaySmart: 1, todayAlert: 1 });
  });
});
