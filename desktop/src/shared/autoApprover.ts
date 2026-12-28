// Build 6.13 (v1.0.18) — Native Auto-Approver & Domain Firewall Engine (absorbed & hardened from Muse Auto Approver v0.6.2).
// Pure TypeScript: zero Node/Electron/DOM imports so main process, renderer UI, and Vitest share the exact same policy rules.

import type { MuseChoice } from "./museChoices";

export type ApprovalActionMode = "allow" | "manual" | "deny";
export type DomainPolicyMode = "ask" | "allow_whitelist_only" | "manual" | "deny";
export type RuleMatchType = "contains" | "regex" | "exact";

export type ApprovalAuditCategory =
  | "drive_basic"
  | "drive_danger"
  | "sheets_basic"
  | "sheets_danger"
  | "connectors"
  | "websites"
  | "smart"
  | "security_block"
  | "system_alert";

export interface SmartFollowupRule {
  id: string;
  enabled: boolean;
  matchType: RuleMatchType;
  keywords: string;
  reply: string;
  cooldownSec: number;
  note?: string;
}

export interface ApprovalAuditEntry {
  id: string;
  time: number;
  source: string;
  category: ApprovalAuditCategory;
  action: string;
  choice: string;
}

export interface AutoApproverConfig {
  /** Master switch — OFF by default until the user explicitly enables it. */
  enabled: boolean;
  driveBasicMode: ApprovalActionMode;
  driveDangerMode: ApprovalActionMode;
  sheetsBasicMode: ApprovalActionMode;
  sheetsDangerMode: ApprovalActionMode;
  connectorsMode: DomainPolicyMode;
  websitesMode: DomainPolicyMode;
  customAllowedOps: string[];
  customDangerOps: string[];
  autoReplyOnBlacklist: boolean;
  blacklistReplyText: string;
  blacklistStreakThreshold: number;
  blacklistStreakCount: number;
  blacklistAlertPending: boolean;
  blacklistAlertMessage: string;
  whitelist: string[];
  blacklist: string[];
  smartFollowup: boolean;
  smartRules: SmartFollowupRule[];
  smartMaxPerHour: number;
  smartGlobalCooldown: number;
  fallbackReplyEnabled: boolean;
  fallbackReplyText: string;
  fallbackCooldownSec: number;
  maxRepliesPerThread: number;
}

export const DEFAULT_APPROVER_BLACKLIST: readonly string[] = [
  "tiktok.com", "douyin.com", "bytedance.com", "capcut.com", "lemon8-app.com", "larksuite.com", "feishu.cn", "coze.com", "doubao.com", "jimeng.jianying.com",
  "wechat.com", "weixin.qq.com", "qq.com", "tencent.com", "tencentcloud.com", "hunyuan.tencent.com",
  "alibaba.com", "alibabagroup.com", "aliyun.com", "taobao.com", "tmall.com", "1688.com", "aliexpress.com", "dingtalk.com", "alipay.com", "qwen.ai", "tongyi.aliyun.com",
  "baidu.com", "bcebos.com", "yiyan.baidu.com",
  "xiaohongshu.com", "rednote.com", "bilibili.com", "hdslb.com", "weibo.com", "sina.com.cn",
  "jd.com", "pinduoduo.com", "temu.com", "shein.com", "huawei.com", "xiaomi.com", "mi.com",
  "163.com", "126.com", "netease.com", "zhihu.com", "douban.com", "kuaishou.com", "kwai.com", "klingai.com",
  "360.cn", "360.com", "uc.cn", "youku.com", "iqiyi.com", "ctrip.com", "trip.com", "didi.com", "didiglobal.com",
  "heygen.com", "hailuoai.com", "minimax.io", "talkie-ai.com", "vidu.studio", "vidu.com", "pixverse.ai",
  "skyreels.ai", "kunlun.com", "manus.im", "genspark.ai", "z.ai", "zhipuai.cn", "chatglm.cn",
  "deepseek.com", "kimi.ai", "moonshot.cn", "moonshot.ai", "baichuan-ai.com", "01.ai",
  "meshy.ai", "tripo3d.ai", "liblib.art", "shakker.ai", "tusiart.com", "tensor.art",
  "runninghub.ai", "gaoding.art", "gaoding.com", "aippt.cn", "aippt.com", "wps.cn", "wps.com", "wps.ai", "kingsoft.com",
  "*.cn", "*.com.cn", "*.net.cn", "*.org.cn", "*.gov.cn", "*.edu.cn",
];

export const DEFAULT_APPROVER_WHITELIST: readonly string[] = [
  "muse.ai",
  "openai.com",
  "chatgpt.com",
  "google.com",
  "docs.google.com",
  "drive.google.com",
  "sheets.googleapis.com",
  "labs.google",
  "colab.research.google.com",
];

/**
 * Compliant default follow-up rules (deliberately excludes unsafe password-autofill/safety-bypass prompts).
 */
export const DEFAULT_SMART_FOLLOWUP_RULES: readonly SmartFollowupRule[] = [
  {
    id: "r_batch",
    enabled: true,
    matchType: "regex",
    keywords: "是否继续|要不要继续|回复.*继续|确认后.*继续|等待.*继续|继续下一批|继续执行下一批",
    reply: "继续",
    cooldownSec: 20,
    note: "Batch continuation confirmation",
  },
  {
    id: "r_leader",
    enabled: true,
    matchType: "regex",
    keywords: "(组长|主管|负责人).*(让|要求|安排|指示).*(继续|接着做)|(组长|主管|负责人).*(已|已经).*(安排|确认).*继续",
    reply: "继续做，把任务做完。",
    cooldownSec: 30,
    note: "Leader directive continuation",
  },
  {
    id: "r_next_step",
    enabled: true,
    matchType: "regex",
    keywords: "是否进入下一步|确认开始下一步|ready for the next step|proceed to the next step",
    reply: "确认，请继续下一步。",
    cooldownSec: 25,
    note: "Proceed to next workflow step",
  },
];

export function defaultAutoApproverConfig(): AutoApproverConfig {
  return {
    enabled: false,
    driveBasicMode: "allow",
    driveDangerMode: "manual",
    sheetsBasicMode: "allow",
    sheetsDangerMode: "manual",
    connectorsMode: "ask",
    websitesMode: "ask",
    customAllowedOps: [],
    customDangerOps: [],
    autoReplyOnBlacklist: true,
    blacklistReplyText: "该网站或账号属于安全限制黑名单，请勿访问，换用其他合规来源继续任务。",
    blacklistStreakThreshold: 3,
    blacklistStreakCount: 0,
    blacklistAlertPending: false,
    blacklistAlertMessage: "",
    whitelist: [...DEFAULT_APPROVER_WHITELIST],
    blacklist: [...DEFAULT_APPROVER_BLACKLIST],
    smartFollowup: true,
    smartRules: DEFAULT_SMART_FOLLOWUP_RULES.map((r) => ({ ...r })),
    smartMaxPerHour: 15,
    smartGlobalCooldown: 15,
    fallbackReplyEnabled: false,
    fallbackReplyText: "继续",
    fallbackCooldownSec: 45,
    maxRepliesPerThread: 5,
  };
}

const norm = (s: string) => (s || "").replace(/\s+/g, " ").trim().toLowerCase();

export const HARD_DANGER_RE =
  /(payment|purchase|checkout|billing|transfer money|send email|send message|publish|public post|share publicly|delete account|permanently delete|wipe|付款|支付|购买|转账|发送邮件|发送消息|公开发布|公开分享|删除账号|永久删除|清空全部)/i;

const POSITIVE_OPTION_RE = /^(始终允许|always allow|allow all|允许|allow|approve|批准|同意|继续|continue|confirm|确认|创建|create|ok|yes|proceed)$/i;
const NEGATIVE_OPTION_RE = /^(拒绝|不创建|deny|don't create|do not create|cancel|取消|不允许|reject|block|no|stop)$/i;

const DOMAIN_ALIASES: ReadonlyArray<[RegExp, string]> = [
  [/tiktok|抖音|字节跳动|bytedance|capcut|剪映|飞书|lark|feishu|coze|扣子|豆包|doubao|即梦/i, "tiktok.com"],
  [/heygen/i, "heygen.com"],
  [/hailuo|海螺\s*ai|minimax|talkie/i, "hailuoai.com"],
  [/kling|可灵/i, "klingai.com"],
  [/vidu/i, "vidu.studio"],
  [/pixverse|爱诗科技/i, "pixverse.ai"],
  [/skyreels|昆仑万维/i, "skyreels.ai"],
  [/manus/i, "manus.im"],
  [/genspark/i, "genspark.ai"],
  [/z\.ai|智谱|chatglm/i, "z.ai"],
  [/deepseek|深度求索/i, "deepseek.com"],
  [/kimi|moonshot|月之暗面/i, "kimi.ai"],
  [/runninghub/i, "runninghub.ai"],
  [/wechat|微信|腾讯|tencent|混元/i, "wechat.com"],
  [/alibaba|阿里|淘宝|天猫|阿里云|钉钉|支付宝|通义|qwen/i, "alibaba.com"],
  [/baidu|百度|文心一言/i, "baidu.com"],
  [/xiaohongshu|小红书|rednote/i, "xiaohongshu.com"],
  [/bilibili|b站|哔哩哔哩/i, "bilibili.com"],
  [/weibo|微博/i, "weibo.com"],
  [/pinduoduo|拼多多|temu/i, "temu.com"],
  [/wps|金山办公/i, "wps.ai"],
  [/google drive|云端硬盘/i, "drive.google.com"],
  [/google sheets|google 表格/i, "docs.google.com"],
  [/openai|chatgpt/i, "openai.com"],
];

export function cleanDomainPattern(raw: string): string | null {
  const clean = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split("/")[0]!
    .split(":")[0]!;
  if (!clean || clean.length > 253 || !/^[a-z0-9*.-]+$/.test(clean)) return null;
  return clean;
}

export function domainMatchesPattern(host: string, pattern: string): boolean {
  const h = host.toLowerCase().trim();
  const p = pattern.toLowerCase().trim();
  if (!h || !p) return false;
  if (p.startsWith("*.")) {
    const suffix = p.slice(1);
    return h.endsWith(suffix) || h === p.slice(2);
  }
  return h === p || h.endsWith(`.${p}`);
}

export function extractTargetDomains(text: string): string[] {
  const targets = new Set<string>();
  const matches = text.match(/(?:https?:\/\/)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi) ?? [];
  for (const raw of matches) {
    const clean = raw.replace(/^https?:\/\//i, "").split("/")[0]!.split(":")[0]!.toLowerCase();
    if (clean && !/^\d+\.\d+\.\d+\.\d+$/.test(clean) && clean.includes(".")) {
      // Ignore common file extensions mistaken for domains.
      if (/\.(png|jpg|jpeg|webp|mp4|mp3|wav|pdf|txt|csv|json|zip|md|xmind|opml|mm)$/i.test(clean)) continue;
      targets.add(clean);
    }
  }
  for (const [re, dom] of DOMAIN_ALIASES) {
    if (re.test(text)) targets.add(dom);
  }
  return [...targets];
}

export function evaluateDomainSecurity(
  targets: readonly string[],
  whitelist: readonly string[],
  blacklist: readonly string[],
): { status: "blacklisted" | "whitelisted" | "unknown"; target: string; matchedRule: string } {
  for (const t of targets) {
    for (const b of blacklist) {
      if (domainMatchesPattern(t, b)) return { status: "blacklisted", target: t, matchedRule: b };
    }
  }
  if (targets.length === 0) return { status: "unknown", target: "", matchedRule: "" };
  for (const t of targets) {
    const ok = whitelist.some((w) => domainMatchesPattern(t, w));
    if (!ok) return { status: "unknown", target: t, matchedRule: "" };
  }
  return { status: "whitelisted", target: targets[0]!, matchedRule: "" };
}

export function classifyMuseApprovalAction(
  rawText: string,
  cfg: Pick<AutoApproverConfig, "customAllowedOps" | "customDangerOps">,
): { category: "hard_danger" | "custom_allowed" | "sheets_danger" | "sheets_basic" | "drive_danger" | "drive_basic" | "connectors" | "websites"; label: string } | null {
  const text = norm(rawText);
  if (!text) return null;

  // Hard danger ALWAYS takes precedence over custom allow rules.
  if (HARD_DANGER_RE.test(text) || cfg.customDangerOps.some((op) => op && text.includes(norm(op)))) {
    return { category: "hard_danger", label: "高风险敏感操作" };
  }

  for (const op of cfg.customAllowedOps) {
    if (op && text.includes(norm(op))) {
      return { category: "custom_allowed", label: op };
    }
  }

  if (/(spreadsheet|google sheets|sheet|工作表|电子表格|表格)/i.test(text)) {
    if (/(delete|remove|clear|wipe|overwrite|trash|permission|share|删除|清空|移除|覆盖|移至回收站|共享|权限|导出全部)/i.test(text)) {
      return { category: "sheets_danger", label: "Google Sheets 高危操作" };
    }
    if (/(batch update|update|edit|copy|paste|insert|format|read|get|view|create|append|rename|修改|复制|粘贴|更新|编辑|插入|格式|读取|访问|查看|创建|追加|重命名)/i.test(text)) {
      return { category: "sheets_basic", label: "Google Sheets 基础操作" };
    }
  }

  if (/(google drive|drive|云端硬盘|云盘)/i.test(text)) {
    if (/(delete|remove|trash|clear|wipe|permission|share|owner|删除|移除|移至回收站|清空|共享|权限|转移所有权)/i.test(text)) {
      return { category: "drive_danger", label: "Google Drive 高危操作" };
    }
    if (/(upload|download|move|create|folder|read|access|edit|modify|rename|copy|上传|下载|移动|创建|文件夹|读取|访问|修改|重命名|复制)/i.test(text)) {
      return { category: "drive_basic", label: "Google Drive 基础操作" };
    }
  }

  if (
    /(connect|connector|account|oauth|连接|账号|账户|授权|权限)/i.test(text) &&
    /(allow|approve|permission|access|授权|权限|连接|允许)/i.test(text)
  ) {
    return { category: "connectors", label: "第三方连接器" };
  }

  if (/(website|visit|open site|browse|fetch|网站访问|访问网站|浏览网页|打开网页|获取网页|[a-z0-9-]+\.(com|ai|org|net|io|cn|jp|de|uk|im|art|studio))/i.test(text)) {
    return { category: "websites", label: "外部网站访问" };
  }

  return null;
}

export function matchSmartFollowupRule(text: string, rules: readonly SmartFollowupRule[]): SmartFollowupRule | null {
  if (!text.trim() || HARD_DANGER_RE.test(text)) return null;
  for (const rule of rules) {
    if (!rule || !rule.enabled || !rule.keywords.trim() || !rule.reply.trim()) continue;
    const kw = rule.keywords.trim();
    let hit = false;
    if (rule.matchType === "exact") {
      hit = norm(text) === norm(kw);
    } else if (rule.matchType === "regex") {
      try {
        hit = new RegExp(kw, "i").test(text);
      } catch {
        hit = norm(text).includes(norm(kw));
      }
    } else {
      const parts = kw.split(/[|｜,，]/).map((x) => norm(x)).filter(Boolean);
      hit = parts.some((p) => norm(text).includes(p));
    }
    if (hit) return rule;
  }
  return null;
}

export function pickApprovalOption(choices: readonly MuseChoice[], want: "allow" | "deny"): string | null {
  const flat = choices.flatMap((c) => c.options).map((o) => o.trim()).filter(Boolean);
  if (flat.length === 0) return null;
  const re = want === "allow" ? POSITIVE_OPTION_RE : NEGATIVE_OPTION_RE;
  return flat.find((o) => re.test(o)) ?? null;
}

export function renderFollowupTemplate(replyTpl: string, nowMs: number): string {
  const d = new Date(nowMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  const dateStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const timeStr = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return replyTpl.replace(/\{date\}/gi, dateStr).replace(/\{time\}/gi, timeStr);
}

export function fnv1aHash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

export interface AutoApproverRuntimeState {
  threadReplyCounts: Map<string, number>;
  lastReplyAt: number;
  lastReplyFingerprint: string;
  ruleLastFired: Map<string, number>;
  recentReplyTimes: number[];
  lastFallbackAt: number;
}

export interface AutoApproveEvaluationResult {
  decision: "reply" | "manual" | "blocked_blacklist" | "paused_cap";
  replyText?: string;
  category: ApprovalAuditCategory;
  summary: string;
  choiceLabel: string;
  blacklistTarget?: string;
  blacklistRule?: string;
  resetStreak?: boolean;
}

/**
 * Evaluates a completed Muse employee turn (`text` + `choices`) against the user's Auto-Approver & Firewall rules.
 * Returns `null` when disabled or when no automated rule applies.
 */
export function evaluateMuseTurn(input: {
  cfg: AutoApproverConfig;
  runtime: AutoApproverRuntimeState;
  threadKey: string;
  text: string;
  choices: readonly MuseChoice[];
  now: number;
}): AutoApproveEvaluationResult | null {
  const { cfg, runtime, threadKey, text, choices, now } = input;
  if (!cfg.enabled) return null;

  const combined = [text, ...choices.flatMap((c) => c.options)].join(" ").trim();
  if (!combined) return null;

  const targets = extractTargetDomains(combined);
  const domSec = evaluateDomainSecurity(targets, cfg.whitelist, cfg.blacklist);

  // 1. Blacklist firewall ALWAYS runs first (even before action classification / follow-up).
  if (domSec.status === "blacklisted") {
    const denyOpt = pickApprovalOption(choices, "deny");
    const replyText = denyOpt ?? (cfg.autoReplyOnBlacklist && cfg.blacklistReplyText.trim() ? cfg.blacklistReplyText.trim() : undefined);
    return {
      decision: "blocked_blacklist",
      replyText,
      category: "security_block",
      summary: `[黑名单拦截:${domSec.target}] 匹配规则 ${domSec.matchedRule}`,
      choiceLabel: denyOpt ?? "拦截提示",
      blacklistTarget: domSec.target,
      blacklistRule: domSec.matchedRule,
    };
  }

  // 2. Option-widget approval decision (only when Muse explicitly presented choices).
  if (choices.length > 0) {
    const cls = classifyMuseApprovalAction(combined, cfg);
    if (cls) {
      if (cls.category === "hard_danger") {
        return {
          decision: "manual",
          category: "system_alert",
          summary: `检测到高危敏感操作，已交由人工确认`,
          choiceLabel: "人工确认",
        };
      }
      if (cls.category === "custom_allowed") {
        const allowOpt = pickApprovalOption(choices, "allow");
        if (allowOpt) {
          return {
            decision: "reply",
            replyText: allowOpt,
            category: "drive_basic",
            summary: `[自定义允许] ${cls.label}`,
            choiceLabel: allowOpt,
            resetStreak: true,
          };
        }
      }
      if (cls.category === "connectors" || cls.category === "websites") {
        const mode = cls.category === "connectors" ? cfg.connectorsMode : cfg.websitesMode;
        if (mode === "deny") {
          const denyOpt = pickApprovalOption(choices, "deny");
          if (denyOpt) {
            return {
              decision: "reply",
              replyText: denyOpt,
              category: cls.category,
              summary: `[策略拒绝] ${cls.label}`,
              choiceLabel: denyOpt,
            };
          }
        }
        if (domSec.status === "whitelisted" && (mode === "ask" || mode === "allow_whitelist_only")) {
          const allowOpt = pickApprovalOption(choices, "allow");
          if (allowOpt) {
            return {
              decision: "reply",
              replyText: allowOpt,
              category: cls.category,
              summary: `[白名单放行:${domSec.target}] ${cls.label}`,
              choiceLabel: allowOpt,
              resetStreak: true,
            };
          }
        }
        return null;
      }

      const modeMap: Record<string, ApprovalActionMode> = {
        drive_basic: cfg.driveBasicMode,
        drive_danger: cfg.driveDangerMode,
        sheets_basic: cfg.sheetsBasicMode,
        sheets_danger: cfg.sheetsDangerMode,
      };
      const mode = modeMap[cls.category] ?? "manual";
      if (mode === "allow") {
        const allowOpt = pickApprovalOption(choices, "allow");
        if (allowOpt) {
          return {
            decision: "reply",
            replyText: allowOpt,
            category: cls.category as ApprovalAuditCategory,
            summary: cls.label,
            choiceLabel: allowOpt,
            resetStreak: true,
          };
        }
      } else if (mode === "deny") {
        const denyOpt = pickApprovalOption(choices, "deny");
        if (denyOpt) {
          return {
            decision: "reply",
            replyText: denyOpt,
            category: cls.category as ApprovalAuditCategory,
            summary: `[自动拒绝] ${cls.label}`,
            choiceLabel: denyOpt,
          };
        }
      }
      return null;
    }
  }

  // 3. Smart Follow-up rules & optional fallback (strict anti-loop gates).
  if (!cfg.smartFollowup || HARD_DANGER_RE.test(text)) return null;

  const maxPerThread = Math.max(1, Number(cfg.maxRepliesPerThread) || 5);
  const curCount = runtime.threadReplyCounts.get(threadKey) ?? 0;
  if (curCount >= maxPerThread) {
    return {
      decision: "paused_cap",
      category: "system_alert",
      summary: `[单次对话上限暂停:${curCount}/${maxPerThread}] ${threadKey}`,
      choiceLabel: "自动暂停",
    };
  }

  let matched = matchSmartFollowupRule(text, cfg.smartRules);
  let isFallback = false;
  if (!matched && cfg.fallbackReplyEnabled && cfg.fallbackReplyText.trim()) {
    const fbMs = Math.max(10, Number(cfg.fallbackCooldownSec) || 45) * 1000;
    if (now - runtime.lastFallbackAt >= fbMs) {
      matched = {
        id: "r_fallback",
        enabled: true,
        matchType: "contains",
        keywords: "兜底默认回复",
        reply: cfg.fallbackReplyText,
        cooldownSec: cfg.fallbackCooldownSec,
      };
      isFallback = true;
    }
  }
  if (!matched) return null;

  const fp = fnv1aHash(`${text}::${matched.id}`);
  if (runtime.lastReplyFingerprint === fp && now - runtime.lastReplyAt < 30 * 60_000) return null;

  const globalCdMs = Math.max(3, Number(cfg.smartGlobalCooldown) || 15) * 1000;
  if (now - runtime.lastReplyAt < globalCdMs) return null;

  if (!isFallback) {
    const ruleCdMs = Math.max(3, Number(matched.cooldownSec) || 20) * 1000;
    const lastFired = runtime.ruleLastFired.get(matched.id) ?? 0;
    if (now - lastFired < ruleCdMs) return null;
  }

  const maxHour = Math.max(1, Number(cfg.smartMaxPerHour) || 15);
  const recent = runtime.recentReplyTimes.filter((ts) => now - ts < 3_600_000);
  if (recent.length >= maxHour) return null;

  const finalReply = renderFollowupTemplate(matched.reply, now);
  runtime.threadReplyCounts.set(threadKey, curCount + 1);
  runtime.lastReplyAt = now;
  runtime.lastReplyFingerprint = fp;
  runtime.ruleLastFired.set(matched.id, now);
  runtime.recentReplyTimes = [...recent, now];
  if (isFallback) runtime.lastFallbackAt = now;

  return {
    decision: "reply",
    replyText: finalReply,
    category: "smart",
    summary: isFallback
      ? `[兜底回复·第${curCount + 1}/${maxPerThread}次]`
      : `匹配规则[${matched.keywords.slice(0, 24)}]·第${curCount + 1}/${maxPerThread}次`,
    choiceLabel: finalReply,
    resetStreak: true,
  };
}

export function summarizeAuditToday(
  logs: readonly ApprovalAuditEntry[],
  nowMs: number,
): { todayBlock: number; todayAlert: number; todaySmart: number; todayAllow: number } {
  const now = new Date(nowMs);
  const y = now.getFullYear();
  const m = now.getMonth();
  const day = now.getDate();
  let todayBlock = 0;
  let todayAlert = 0;
  let todaySmart = 0;
  let todayAllow = 0;
  for (const e of logs) {
    const d = new Date(e.time);
    if (d.getFullYear() !== y || d.getMonth() !== m || d.getDate() !== day) continue;
    if (e.category === "security_block" || e.action.includes("拦截") || e.action.includes("拒绝")) todayBlock++;
    else if (e.category === "system_alert" || e.action.includes("告警") || e.action.includes("暂停")) todayAlert++;
    else if (e.category === "smart") todaySmart++;
    else todayAllow++;
  }
  return { todayBlock, todayAlert, todaySmart, todayAllow };
}
