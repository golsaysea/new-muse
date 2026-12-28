/* Run log (background). Every important step and every error is written to IndexedDB and, a few
 * seconds later, to Downloads/FlowDiagnose/log-<date>.txt, so a failed run can be looked at later:
 * WHEN, WHICH step, WHICH account/task, WHAT page, WHY. Errors are sorted into categories so the
 * most common cause shows up first. */
(function (root) {
'use strict';
const KEEP = 4000;
const POLICY_CAT = '🛡️ 内容政策拦截（未伤账号）';
// Step names (runner result.stage / task stage) in plain words.
const STEPS = { setup: '准备账号/进入项目', prepare: '准备（设置参数/上传素材/写生成词）', click: '点击生成', generate: '等待生成', download: '下载', done: '完成',
  check: '检查账号', project: '新建项目', resume: '继续/补下载', page: '控制台', background: '后台', account: '账号操作' };

const PLATFORMS = [
  'flow', 'flow_paid', 'vids', 'nanobanana', 'muses', 'muses_image',
  'gpt', 'dreamina', 'heygen', 'higgsfield', 'runninghub', 'colab',
  'gdrive', 'updater', 'system'
];
const PLATFORM_SET = new Set(PLATFORMS);
const PLATFORM_ALIASES = {
  muse: 'muses',
  muse_image: 'muses_image',
  'muses-image': 'muses_image',
  'muse-image': 'muses_image',
  'flow-paid': 'flow_paid',
  flowpaid: 'flow_paid',
  chatgpt: 'gpt',
  rh: 'runninghub',
  nb: 'nanobanana',
  'nano-banana': 'nanobanana',
  hf: 'higgsfield',
  dm: 'dreamina',
  drive: 'gdrive',
  update: 'updater'
};

// Error → category. First match wins; order matters.
const CATS = [
  [POLICY_CAT, /POLICY_BLOCKED|内容政策拦截|政策审核拦截|内容审核拦截|违反.{0,8}(?:政策|准则|规定|规范)|violat(?:es?|ing)\s+(?:our\s+)?(?:content\s+|usage\s+)?polic|content\s+(?:policy|moderation|violation)|safety\s+(?:filter|policy|check|guideline)|community\s+guidelines|minor_safety|portrait_likeness|copyright_ip|audio_policy|prompt_safety|未成年|儿童安全|真人肖像|名人肖像|版权限制|敏感词拦截/i],
  ['账号不可用（无权限/年龄/通知）', /无权访问|没有 Flow 的使用权限|年满|18\s*岁|重要通知|停用|不能用/],
  ['异常活动/被 Flow 拒绝', /异常活动|UNUSUAL|ABUSE|滥用|拒绝/],
  ['未登录/停在 Google 页面', /未登录|signedOut|停在 Google|accounts\.google/],
  ['没进入 Flow 项目', /没进入|无法进入|项目|createProject|新建项目/],
  ['点数不足', /点数不足|积分不足|credits/],
  ['Flow 弹窗挡住页面（需手动点一次）', /弹出了|塑造 AI|弹窗|使用权/],
  ['生成词写入失败', /生成词写入/],
  ['找不到页面元素（Flow 页面变了/没加载完）', /找不到|没找到|未找到|not found|选择器|按钮|输入框|菜单/],
  ['上传/选择首帧或素材失败', /首帧|素材|上传|帧|ingredient/],
  ['云端生成失败', /云端|生成失败|failed|FAILED/],
  ['下载失败', /下载|download|文件|file/i],
  ['超时/没有结果', /超时|分钟内|timeout|没有拿到|没有看到生成请求|结果未知/],
  ['图片丢失', /图片丢失/],
  ['脚本/程序错误', /TypeError|ReferenceError|SyntaxError|undefined|is not|脚本|Error:/],
  ['网络/连接', /network|NetworkError|连接|fetch|Failed to fetch|ECONN/i]
];
const classify = text => { const t = String(text || ''); for (const [name, re] of CATS) if (re.test(t)) return name; return '其他'; };
const pad = n => String(n).padStart(2, '0');
const stamp = d => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const MAX_REDACT_LEN = 16384;
const REDACTED_RECORDS = new WeakSet();

// 11 secret token classes + credentials scrubbers
const URL_RE = /https?:\/\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+/gi;
const OTPAUTH_RE = /\botpauth:\/\/[^\s"'<>]+/gi;
const PEM_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi;
const BASIC_AUTH_RE = /\bBasic\s+[A-Za-z0-9+/=]{12,}/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g;
const GOOGLE_KEY_RE = /\b(?:AIza[A-Za-z0-9_-]{25,60}|AQ\.[A-Za-z0-9_-]{20,120})\b/g;
const CLOUD_PAT_RE = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|AKIA[0-9A-Z]{16})\b/g;
const TOKEN_PREFIX_RE = /\b(?:fbrp_[A-Za-z0-9._-]{8,}|fbk_[A-Za-z0-9._-]{12,}|fb[mq]\.[A-Za-z0-9_-]+\.[A-Za-z0-9._-]{8,}|bam_sc_[A-Za-z0-9._-]{8,}|bam_[A-Za-z0-9_-]{16,}|sk[_-][A-Za-z0-9_-]{16,}|brg?_[A-Za-z0-9_-]{12,}|muse_[A-Za-z0-9_-]{12,}|ya29\.[A-Za-z0-9._-]+|1\/\/[A-Za-z0-9._-]+)\b/g;
const SECRET_KV_RE = /(["']?(?:password|passwd|twoFactorCode|otpSecret|totp|api[_-]?key|access[_-]?token|refresh[_-]?token|bridge[_-]?secret|muse[_-]?token|gas[_-]?secret|client[_-]?secret|publish[_-]?token|release[_-]?publish[_-]?token|secret|authorization|cookie|set-cookie)["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}\]]+)/gi;
const EMAIL_RE = /\b([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;
const WIN_HOME_BACK_RE = /([A-Za-z]:\\Users\\)[^\\/\s"'<>|]+/gi;
const WIN_HOME_FWD_RE = /([A-Za-z]:\/Users\/)[^\\/\s"'<>|]+/gi;
const MAC_HOME_RE = /(\/Users\/)[^\\/\s"'<>|]+/g;
const LINUX_HOME_RE = /(\/home\/)[^\\/\s"'<>|]+/g;

function normalizePlatform(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  if (PLATFORM_SET.has(s)) return s;
  if (PLATFORM_ALIASES[s]) return PLATFORM_ALIASES[s];
  return '';
}

function inferPlatform(src) {
  if (!src || typeof src !== 'object') return 'system';
  const direct = normalizePlatform(src.platform);
  if (direct) return direct;

  const taskStr = String(src.task || src.taskId || '').trim();
  const taskLow = taskStr.toLowerCase();
  if (taskLow) {
    if (taskLow.startsWith('fp_')) return 'flow_paid';
    if (taskLow.startsWith('vids_')) return 'vids';
    if (taskLow.startsWith('nb_')) return 'nanobanana';
    if (taskLow.startsWith('muses_img_') || taskLow.startsWith('muse_img_')) return 'muses_image';
    if (taskLow.startsWith('muses_') || taskLow.startsWith('muse_')) return 'muses';
    if (taskLow.startsWith('gpt_')) return 'gpt';
    if (taskLow.startsWith('dm_')) return 'dreamina';
    if (taskLow.startsWith('heygen_')) return 'heygen';
    if (taskLow.startsWith('hf_')) return 'higgsfield';
    if (taskLow.startsWith('rh-') || taskLow.startsWith('rh_')) return 'runninghub';
    if (taskLow.startsWith('cb-') || taskLow.startsWith('cb_')) return 'colab';
  }

  const whereAndExtra = `${src.where || ''} ${src.extra || ''} ${src.step || ''} ${src.url || ''}`.toLowerCase();
  if (/flow[-_]?paid/.test(whereAndExtra)) return 'flow_paid';
  if (/\bvids\b|vids[-_]task|docs\.google\.com\/videos/.test(whereAndExtra)) return 'vids';
  if (/nanobanana|nano[-_]?banana|\bnb[-_]task/.test(whereAndExtra)) return 'nanobanana';
  if (/muses?[-_]?image/.test(whereAndExtra)) return 'muses_image';
  if (/muses?[-_]|muse\.ai|muse[-_](?:web|team|knock|bridge|realtime)/.test(whereAndExtra)) return 'muses';
  if (/\bgpt\b|gpt[-_]|chatgpt|openai\.com/.test(whereAndExtra)) return 'gpt';
  if (/dreamina|capcut/.test(whereAndExtra)) return 'dreamina';
  if (/heygen/.test(whereAndExtra)) return 'heygen';
  if (/higgsfield/.test(whereAndExtra)) return 'higgsfield';
  if (/runninghub|rh[-_]task/.test(whereAndExtra)) return 'runninghub';
  if (/colab/.test(whereAndExtra)) return 'colab';
  if (/gdrive|google[-_]?drive/.test(whereAndExtra)) return 'gdrive';
  if (/updater|software[-_]?update|\/release\//.test(whereAndExtra)) return 'updater';
  if (/labs\.google|flow\.google|flow[-_]task|flow[-_]runner/.test(whereAndExtra)) return 'flow';

  const msgLow = String(src.msg || '').toLowerCase();
  if (/runninghub/.test(msgLow)) return 'runninghub';
  if (/colab/.test(msgLow)) return 'colab';
  if (/muses?\s*生图|muses_image/.test(msgLow)) return 'muses_image';
  if (/\bmuses?\b/.test(msgLow)) return 'muses';
  if (/heygen/.test(msgLow)) return 'heygen';
  if (/dreamina|seedance/.test(msgLow)) return 'dreamina';
  if (/chatgpt|\bgpt\b/.test(msgLow)) return 'gpt';
  if (/nano\s*banana/.test(msgLow)) return 'nanobanana';
  if (/google\s*vids/.test(msgLow)) return 'vids';
  if (/higgsfield/.test(msgLow)) return 'higgsfield';
  if (/热更新|热升级|软件更新|更新包/.test(msgLow)) return 'updater';
  if (/网盘|gdrive|google\s*drive/.test(msgLow)) return 'gdrive';
  if (/\bflow\b/.test(msgLow)) return 'flow';

  const stepLow = String(src.step || '').toLowerCase();
  if (['setup', 'prepare', 'click', 'generate', 'download', 'project', 'resume'].includes(stepLow)) return 'flow';

  return 'system';
}

function toBoundedString(v, maxLen = MAX_REDACT_LEN) {
  if (v == null || v === '') return '';
  let s;
  if (typeof v === 'string') {
    s = v;
  } else if (v instanceof Error) {
    s = v.stack || v.message || String(v);
  } else {
    try { s = JSON.stringify(v); } catch (_) { s = String(v); }
  }
  if (!s) return '';
  return s.length > maxLen ? s.slice(0, maxLen) + '…' : s;
}

const cut = (v, n) => {
  const s = toBoundedString(v, Number.isFinite(n) ? Math.max(n, MAX_REDACT_LEN) : MAX_REDACT_LEN);
  return s.length > n ? s.slice(0, n) + '…' : s;
};

// Redact before truncation, persistence and export (including legacy records).
function redact(v) {
  const raw = toBoundedString(v, MAX_REDACT_LEN);
  if (!raw) return '';
  return raw
    .replace(PEM_KEY_RE, '[REDACTED_PRIVATE_KEY]')
    .replace(URL_RE, s => {
      const trailM = /[),.;]+$/.exec(s);
      const core = trailM ? s.slice(0, -trailM[0].length) : s;
      const suffix = trailM ? trailM[0] : '';
      try {
        const u = new URL(core);
        return u.origin + u.pathname + (u.search || u.hash ? '?[REDACTED]' : '') + suffix;
      } catch (_) {
        return '[URL]' + suffix;
      }
    })
    .replace(OTPAUTH_RE, 'otpauth://[REDACTED]')
    .replace(BEARER_RE, 'Bearer [REDACTED]')
    .replace(BASIC_AUTH_RE, 'Basic [REDACTED]')
    .replace(JWT_RE, '[REDACTED]')
    .replace(GOOGLE_KEY_RE, '[REDACTED]')
    .replace(CLOUD_PAT_RE, '[REDACTED]')
    .replace(TOKEN_PREFIX_RE, '[REDACTED]')
    .replace(SECRET_KV_RE, '$1[REDACTED]');
}

function maskEmails(text) {
  const s = String(text || '');
  if (!s || !s.includes('@')) return s;
  return s.replace(EMAIL_RE, (_m, local, domain) => {
    if (local.length <= 1) return `***@${domain}`;
    if (local.length === 2) return `${local[0]}***@${domain}`;
    return `${local.slice(0, 2)}***${local.slice(-1)}@${domain}`;
  });
}

function scrubOsPaths(text) {
  const s = String(text || '');
  if (!s) return '';
  return s
    .replace(WIN_HOME_BACK_RE, '$1[USER]')
    .replace(WIN_HOME_FWD_RE, '$1[USER]')
    .replace(MAC_HOME_RE, '$1[USER]')
    .replace(LINUX_HOME_RE, '$1[USER]');
}

function sanitizeDiagnosticText(v, maxLen = 1200) {
  return cut(scrubOsPaths(maskEmails(redact(v))), maxLen);
}

function sanitizeDeep(val, depth = 0) {
  if (depth > 8 || val == null) return val;
  if (typeof val === 'string') return sanitizeDiagnosticText(val, 600);
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  if (Array.isArray(val)) return val.slice(0, 60).map(item => sanitizeDeep(item, depth + 1));
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (/^(?:password|passwd|secret|token|apikey|api_key|cookie|cookies|otp|totp|twofactor|email|rawemail|auth|authorization|key|privatekey)$/i.test(k)) {
        continue;
      }
      out[k] = sanitizeDeep(v, depth + 1);
    }
    return out;
  }
  return undefined;
}

function safeRecord(e) {
  if (!e || typeof e !== 'object') return {};
  if (REDACTED_RECORDS.has(e)) return e;
  const out = {};
  for (const [k, v] of Object.entries(e)) {
    if (k === 't' || k === 'n') {
      out[k] = v;
    } else if (typeof v === 'string' || (v && typeof v === 'object')) {
      out[k] = redact(v);
    } else {
      out[k] = v;
    }
  }
  if (!out.platform) out.platform = inferPlatform(out);
  REDACTED_RECORDS.add(out);
  return out;
}

// One readable line per entry.
function formatLine(e) {
  e = safeRecord(e);
  const d = new Date(e.t);
  const platTag = e.platform && e.platform !== 'system' ? `[${e.platform}] ` : '';
  return `${dayKey(d)} ${stamp(d)} [${({ error: '错误', warn: '警告', info: '信息' })[e.lvl] || e.lvl}] ${platTag}${STEPS[e.step] || e.step || ''}`
    + (e.acctName ? ` | 账号 ${e.acctName}` : '') + (e.task ? ` | 任务 ${e.task}` : '') + ` | ${e.msg}`
    + (e.code ? ` | 代码：${e.code}` : '')
    + (e.cat ? ` | 类别：${e.cat}` : '') + (e.url ? ` | 页面：${e.url}` : '') + (e.extra ? ` | ${e.extra}` : '');
}

// Counts by category / step / account / platform (errors and warnings only), most frequent first.
function summarize(list) {
  const byCat = {}, byStep = {}, byAcct = {}, byPlatform = {};
  for (const e of (list || [])) {
    if (!e || e.lvl === 'info') continue;
    const k = e.cat || classify(e.msg); byCat[k] = (byCat[k] || 0) + 1;
    const s = STEPS[e.step] || e.step || '其他'; byStep[s] = (byStep[s] || 0) + 1;
    const p = normalizePlatform(e.platform) || inferPlatform(e);
    byPlatform[p] = (byPlatform[p] || 0) + 1;
    if (e.acctName) byAcct[e.acctName] = (byAcct[e.acctName] || 0) + 1;
  }
  const top = o => Object.entries(o).sort((a, b) => b[1] - a[1]);
  return { byCat: top(byCat), byStep: top(byStep), byAcct: top(byAcct).slice(0, 10), byPlatform: top(byPlatform) };
}

function summarizeAccountsMap(accountsByPlatform) {
  const out = {};
  if (!accountsByPlatform || typeof accountsByPlatform !== 'object') return out;
  for (const [plat, raw] of Object.entries(accountsByPlatform)) {
    const pKey = normalizePlatform(plat) || String(plat || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 24);
    if (!pKey) continue;
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && typeof raw.total === 'number') {
      out[pKey] = {
        total: Math.max(0, Number(raw.total) || 0),
        enabled: Math.max(0, Number(raw.enabled) || 0),
        ready: Math.max(0, Number(raw.ready) || 0),
        busy: Math.max(0, Number(raw.busy) || 0),
        paused: Math.max(0, Number(raw.paused) || 0),
        signedOut: Math.max(0, Number(raw.signedOut) || 0),
        unusable: Math.max(0, Number(raw.unusable) || 0),
        noCredits: Math.max(0, Number(raw.noCredits) || 0)
      };
      continue;
    }
    const list = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? Object.values(raw) : []);
    const stat = { total: 0, enabled: 0, ready: 0, busy: 0, paused: 0, signedOut: 0, unusable: 0, noCredits: 0 };
    for (const a of list) {
      if (!a || typeof a !== 'object' || a.recycled === true) continue;
      stat.total++;
      if (a.enabled !== false) stat.enabled++;
      if (a.busy) stat.busy++;
      const st = String(a.status || '').toLowerCase();
      if (st === 'signedout' || st === 'loginfailed' || st === 'attention' || st === 'expired') stat.signedOut++;
      else if (st === 'noaccess' || st === 'unusable' || st === 'banned' || a.unusable) stat.unusable++;
      else if (st === 'unusual' || st === 'paused' || st === 'cooldown' || (a.cooldownUntil && a.cooldownUntil > Date.now())) stat.paused++;
      else if (st === 'nocredits' || (typeof a.credits === 'number' && a.credits <= 0)) stat.noCredits++;
      else if (a.enabled !== false) stat.ready++;
    }
    out[pKey] = stat;
  }
  return out;
}

function buildSanitizedDiagnosticReport(ctx = {}) {
  const c = (ctx && typeof ctx === 'object') ? ctx : {};
  const logs = Array.isArray(c.logs) ? c.logs : [];
  const tasks = Array.isArray(c.tasks) ? c.tasks : [];
  const sum = summarize(logs);

  let errorCount = 0;
  let warnCount = 0;
  let policyCount = 0;
  const issueLines = [];
  for (const item of logs) {
    if (!item || item.lvl === 'info') continue;
    const rec = safeRecord(item);
    const cat = rec.cat || classify(`${rec.msg || ''} ${rec.step || ''}`);
    if (rec.lvl === 'error') errorCount++;
    else warnCount++;
    if (cat === POLICY_CAT || rec.policy) policyCount++;
    issueLines.push(sanitizeDiagnosticText(formatLine({ ...rec, cat }), 500));
  }
  let recentIssues = issueLines.slice(-250);

  const failedStatuses = new Set(['failed', 'needs_review', 'unknown', 'crash_uncertain', 'policy_blocked']);
  const recentFailedTasks = tasks
    .filter(t => t && (failedStatuses.has(String(t.status || '').toLowerCase()) || t.policyBlocked || t.errorCode))
    .sort((a, b) => (Number(b.doneAt || b.updatedAt || b.createdAt || 0) - Number(a.doneAt || a.updatedAt || a.createdAt || 0)))
    .slice(0, 20)
    .map(t => ({
      id: sanitizeDiagnosticText(t.id || '', 64),
      platform: inferPlatform({ platform: t.platform, task: t.id }),
      status: sanitizeDiagnosticText(t.status || '', 32),
      stage: sanitizeDiagnosticText(t.stage || '', 48),
      errorCode: sanitizeDiagnosticText(t.errorCode || t.policyCode || '', 48),
      policyBlocked: Boolean(t.policyBlocked || t.policyCategory),
      error: sanitizeDiagnosticText(t.error || t.lastLog || t.note || '', 260),
      createdAt: Number(t.createdAt || 0) || 0,
      doneAt: Number(t.doneAt || t.completedAt || 0) || 0
    }));

  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    generatedAtMs: Date.now(),
    app: {
      name: '火狐多账户管理',
      version: sanitizeDiagnosticText(c.appVersion || c.version || '', 40),
      channel: sanitizeDiagnosticText(c.channel || '', 24),
      instanceMode: sanitizeDiagnosticText(c.instanceMode || '', 24)
    },
    env: {
      os: sanitizeDiagnosticText(c.os || '', 60),
      firefox: sanitizeDiagnosticText(c.firefox || '', 40),
      userAgent: sanitizeDiagnosticText(c.userAgent || '', 200),
      locale: sanitizeDiagnosticText(c.locale || '', 24)
    },
    note: sanitizeDiagnosticText(c.note || '', 1000),
    accountsSummary: summarizeAccountsMap(c.accountsByPlatform || c.accountsSummary || {}),
    scheduler: sanitizeDeep(c.scheduler || null),
    logSummary: {
      total: logs.length,
      errorCount,
      warnCount,
      policyCount,
      topCategory: sum.byCat[0]?.[0] || '',
      byCat: sum.byCat.slice(0, 20),
      byPlatform: sum.byPlatform.slice(0, 20),
      byStep: sum.byStep.slice(0, 15)
    },
    recentIssues,
    recentFailedTasks
  };

  // Ensure report stays well within 512 KB cloud limit
  const MAX_REPORT_BYTES = 480 * 1024;
  const byteLen = s => (typeof TextEncoder === 'function' ? new TextEncoder().encode(s).byteLength : s.length * 2);
  let serialized = JSON.stringify(report);
  while (byteLen(serialized) > MAX_REPORT_BYTES && report.recentIssues.length > 20) {
    report.recentIssues = report.recentIssues.slice(Math.ceil(report.recentIssues.length * 0.25));
    serialized = JSON.stringify(report);
  }
  return report;
}

function createLog(DB, api) {
  let pending = 0, timer = null, buffer = [], inFlightAdded = [];
  let cache = null, loadPromise = null, summaryCache = null;

  function appendCapped(arr, item) {
    arr.push(item);
    if (arr.length > KEEP) {
      const dropCount = arr.length - KEEP;
      for (let i = 0; i < dropCount; i++) {
        if (arr[i] && arr[i].lvl !== 'info') { summaryCache = null; break; }
      }
      arr.splice(0, dropCount);
    }
  }

  const loadOnce = async () => {
    if (cache) return cache;
    if (!loadPromise) {
      const preBuf = buffer.slice();
      buffer = [];
      inFlightAdded = [];
      loadPromise = (async () => {
        const l = DB && DB.allLogs ? await DB.allLogs().catch(() => []) : [];
        const dbList = (l || []).map(safeRecord);
        const tailStart = Math.max(0, dbList.length - (preBuf.length + inFlightAdded.length + 32));
        const isDupInTail = cand => {
          for (let i = tailStart; i < dbList.length; i++) {
            const x = dbList[i];
            if (x.t === cand.t && x.lvl === cand.lvl && x.step === cand.step && x.msg === cand.msg && x.acct === cand.acct && x.task === cand.task) {
              return true;
            }
          }
          return false;
        };
        const extras = [];
        for (const item of preBuf.concat(inFlightAdded, buffer)) {
          const safe = safeRecord(item);
          if (!extras.includes(safe) && !isDupInTail(safe)) extras.push(safe);
        }
        buffer = [];
        inFlightAdded = [];
        const merged = dbList.concat(extras).sort((a, b) => a.t - b.t);
        cache = merged.length > KEEP ? merged.slice(-KEEP) : merged;
        summaryCache = null;
        return cache;
      })().finally(() => { loadPromise = null; });
    }
    return loadPromise;
  };

  async function write(rec) {
    if (!DB || !DB.addLog) {
      if (!cache && !loadPromise) appendCapped(buffer, rec);
      return;
    }
    try {
      await DB.addLog(rec);
      if (++pending >= 200) {
        pending = 0;
        if (typeof DB.trimLogs === 'function') await DB.trimLogs(KEEP);
      }
    } catch (_) {
      if (!cache && !loadPromise) appendCapped(buffer, rec);
    }
  }

  // add({lvl:'info'|'warn'|'error', platform, step, code, policy, acct, acctName, task, msg, url, extra})
  function add(e) {
    const src = e || {};
    const rec = {
      t: Date.now(),
      lvl: redact(src.lvl || 'info') || 'info',
      platform: inferPlatform(src),
      step: redact(src.step || ''),
      acct: redact(src.acct || ''),
      acctName: redact(src.acctName || ''),
      task: redact(src.task || ''),
      msg: cut(redact(src.msg ?? ''), 400),
      url: cut(redact(src.url || ''), 160),
      extra: cut(redact(src.extra ?? ''), 600)
    };
    if (src.code) rec.code = cut(redact(src.code), 64);
    if (src.policy) rec.policy = cut(redact(src.policy), 64);
    if (rec.lvl !== 'info') {
      rec.cat = rec.policy ? POLICY_CAT : classify(rec.msg + ' ' + rec.step + (rec.code ? ' ' + rec.code : ''));
      summaryCache = null;
    }
    REDACTED_RECORDS.add(rec);
    if (cache) {
      appendCapped(cache, rec);
    } else if (loadPromise) {
      appendCapped(inFlightAdded, rec);
    }
    write(rec).then(() => scheduleExport());
    return rec;
  }

  const all = async () => (await loadOnce()).slice();
  const fastSummary = list => {
    if (!Array.isArray(list)) return summarize([]);
    const matchesCache = Boolean(
      cache
      && list.length === cache.length
      && (list.length === 0 || (list[0] === cache[0] && list[list.length - 1] === cache[cache.length - 1]))
    );
    if (matchesCache && summaryCache) return summaryCache;
    const computed = summarize(list);
    if (matchesCache) summaryCache = computed;
    return computed;
  };
  async function text() {
    const l = await all(), s = fastSummary(l);
    let errCnt = 0, warnCnt = 0;
    for (let i = 0; i < l.length; i++) {
      if (l[i].lvl === 'error') errCnt++;
      else if (l[i].lvl === 'warn') warnCnt++;
    }
    const head = ['===== 运行日志 =====', '导出时间：' + new Date().toLocaleString(), `共 ${l.length} 条，错误 ${errCnt}，警告 ${warnCnt}`,
      '', '--- 错误/警告 按类别 ---', ...s.byCat.map(([k, n]) => `${n}\t${k}`),
      '', '--- 按平台 ---', ...(s.byPlatform || []).map(([k, n]) => `${n}\t${k}`),
      '', '--- 按出错步骤 ---', ...s.byStep.map(([k, n]) => `${n}\t${k}`),
      '', '--- 出错最多的账号 ---', ...s.byAcct.map(([k, n]) => `${n}\t${k}`), '', '--- 明细（旧→新）---'];
    return head.concat(l.map(formatLine)).join('\n');
  }
  // Debounced: at most one file write every 6 s; one file per day (overwritten with the newest content).
  function scheduleExport() {
    if (root.BAM_AUTOLOG === false || timer || !api || !api.downloads) return; // 正式版不自动写日志文件，需要时在设置里手动导出
    timer = setTimeout(() => { timer = null; exportNow().catch(() => {}); }, 6000);
    timer?.unref?.();
  }
  async function exportNow() {
    const name = `FlowDiagnose/log-${dayKey(new Date())}.txt`;
    const url = URL.createObjectURL(new Blob([await text()], { type: 'text/plain;charset=utf-8' }));
    try { await api.downloads.download({ url, filename: name, conflictAction: 'overwrite', saveAs: false }); }
    finally {
      const revTimer = setTimeout(() => URL.revokeObjectURL(url), 60000);
      revTimer?.unref?.();
    }
    return name;
  }
  const clear = async () => {
    if (timer) { clearTimeout(timer); timer = null; }
    pending = 0;
    buffer = [];
    inFlightAdded = [];
    cache = [];
    summaryCache = null;
    if (DB && DB.clearLogs) await DB.clearLogs();
  };
  return { add, all, text, exportNow, clear, summarize: l => fastSummary(l) };
}
root.BAMFlowLog = {
  createLog,
  classify,
  formatLine,
  summarize,
  redact,
  maskEmails,
  scrubOsPaths,
  sanitizeDiagnosticText,
  inferPlatform,
  buildSanitizedDiagnosticReport,
  STEPS,
  CATS,
  PLATFORMS,
  POLICY_CAT
};
})(typeof globalThis === 'object' ? globalThis : this);
