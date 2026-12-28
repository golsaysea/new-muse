/* Flow batch tasks: queue + multi-account rotation (background).
 * Rules:
 *  - one task at a time per account, in a hidden background tab that is closed as soon
 *    as the task's video is downloaded (frees memory);
 *  - credit ledger: accounts are not opened just to look at credits. Each account starts
 *    at DAILY_CREDITS, the real cost is deducted per submission, and it resets at the
 *    account's own daily refresh time. The real value is re-read whenever the account is
 *    opened for a task anyway;
 *  - account choice is "best fit": the account whose remaining credits cover the task with
 *    the least left over, so accounts get used up fully;
 *  - a task is retried (possibly on another account) only if it failed BEFORE the click;
 *    after a click it is never submitted again automatically. */
(function (root) {
'use strict';
const DB = root.BAMFlowDB;
const NOLOG = { add() {}, all: async () => [], text: async () => '', exportNow: async () => '', clear: async () => {}, summarize: () => ({}) };
// Every Flow page is opened with ?hl=zh-CN: whatever the account's own language (Japanese,
// English, Vietnamese…), Flow then shows the same Chinese UI, so page checks work for all users.
const UI_LANG = 'zh-CN';
const withLang = u => { try { const x = new URL(u); x.searchParams.set('hl', UI_LANG); return x.href; } catch (_) { return u; } };
const hasLang = u => new RegExp('[?&]hl=' + UI_LANG + '(&|$)').test(u || '');
const FLOW_HOME = withLang('https://flow.google.com/');
const MAX_PREP_ATTEMPTS = 8; // unsubmitted failures retry automatically, each time on another account
const MAX_FREE_REQUEUES = 4; // cap on free/setup requeues so workerTab/checkAccount errors never infinite-loop
const MAX_REGENS = 1; // submitted but failed in the cloud / outcome unknown: generate again once
const BG_AUTO_RELOGIN_CAP = 1; // background auto-relogin strict 1-slot cap

function assertValidMediaBlob(raw, label = '图片文件') {
  if (raw == null) throw Error(`${label}为空（0 B）`);
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (!s) throw Error(`${label}内容为空（0 B）`);
    let head = '';
    try { head = atob(s.slice(0, 64)); } catch (_) { throw Error(`${label} Base64 编码损坏`); }
    if (!head.length) throw Error(`${label}内容为空（0 B）`);
    if (/^\s*(?:<!doctype\s+html|<html[\s>]|<head[\s>]|\{\s*"(?:error|message|code)")/i.test(head)) {
      throw Error(`${label}文件头无效（疑似错误页面/JSON）`);
    }
    return;
  }
  const u8 = raw instanceof Uint8Array ? raw : (raw?.byteLength != null ? new Uint8Array(raw) : null);
  if (u8) {
    if (u8.byteLength === 0) throw Error(`${label}大小为 0 B`);
    let head = '';
    for (let i = 0; i < Math.min(48, u8.byteLength); i++) head += String.fromCharCode(u8[i]);
    if (/^\s*(?:<!doctype\s+html|<html[\s>]|<head[\s>]|\{\s*"(?:error|message|code)")/i.test(head)) {
      throw Error(`${label}文件头无效（疑似错误页面/JSON）`);
    }
    return;
  }
  if (typeof raw.size === 'number' && raw.size <= 0) {
    throw Error(`${label}大小为 0 B`);
  }
}

function hasCloudDeliver(deliverer) {
  return typeof deliverer === 'function' || Boolean(deliverer && typeof deliverer.deliverRemoteUrl === 'function');
}

function invokeCloudDeliver(deliverer, taskObj, url, extra = {}) {
  if (typeof deliverer === 'function') return deliverer(taskObj, url, extra);
  if (deliverer && typeof deliverer.deliverRemoteUrl === 'function') {
    return deliverer.deliverRemoteUrl(taskObj, url, extra);
  }
  return Promise.resolve(null);
}
// Pages that mean the account cannot use Flow at all (no access / Google account notice).
const UNUSABLE = /没有 Flow 的使用权限|无权访问 Flow|必须年满\s*18|必須年滿\s*18|年满\s*18|滿\s*18|18\s*歳以上|18\s*才以上|(must|need to) be (at least )?18|18 (years|or older)|アクセス権をお持ちでない|アカウントに関する重要な通知|(?:账号|帐号).{0,6}重要通知|帳戶.{0,6}重要通知|帐户.{0,6}重要通知|important (notice|information).{0,20}account|account.{0,20}(disabled|suspended)|(?:账号|帐号)已停用|帳戶已停用|アカウントが(無効|停止)/i;
const RIGHTS_NOTE = 'Flow 弹出“此图片的使用权”窗口：点“去处理”，在窗口里点一次“我同意”，再点“已处理”';
const ONBOARD_NOTE = 'Flow 弹出“体验并参与塑造 AI 创意工具”窗口：点“去处理”，在窗口里点一次“下一步”，再点“已处理”';
const UNUSABLE_NOTE = '不能用（没有 Flow 权限 / 年龄限制 / Google 账号有通知），已取消勾选';
const DAILY_CREDITS = 50, CONCURRENCY_CHOICES = [2, 4, 6, 8, 10, 15, 20], MAX_CONCURRENCY = 20, DEFAULT_CONCURRENCY = 10;
const DEFAULT_LOGIN_CONCURRENCY = 3, DEFAULT_LOGIN_START_DELAY_MS = 3000;
const DEFAULT_CHECK_CONCURRENCY = 4, DEFAULT_CHECK_START_DELAY_MS = 1000;
const clampInt = (v, min, max, def) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
};
// The user picks one of these; stored values > 20 are clamped to 20, and any other number snaps to the nearest choice.
const snapConcurrency = v => { const raw = Number(v); const n = Math.min(MAX_CONCURRENCY, Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_CONCURRENCY); return CONCURRENCY_CHOICES.reduce((b, c) => (Math.abs(c - n) < Math.abs(b - n) ? c : b), CONCURRENCY_CHOICES[0]); };
// Flow prices (credits) seen in the settings panel; fixed-price models cannot be overwritten by stale DB entries.
const BUILTIN_COSTS = {
  'Omni 1.2 Flash|360p|3秒': 3, 'Omni 1.2 Flash|360p|4秒': 4, 'Omni 1.2 Flash|360p|5秒': 5, 'Omni 1.2 Flash|360p|6秒': 6,
  'Omni 1.2 Flash|360p|7秒': 7, 'Omni 1.2 Flash|360p|8秒': 8, 'Omni 1.2 Flash|360p|9秒': 9, 'Omni 1.2 Flash|360p|10秒': 10,
  'Omni 1.2 Flash|720p|3秒': 9, 'Omni 1.2 Flash|720p|4秒': 12, 'Omni 1.2 Flash|720p|5秒': 15, 'Omni 1.2 Flash|720p|6秒': 18,
  'Omni 1.2 Flash|720p|7秒': 21, 'Omni 1.2 Flash|720p|8秒': 24, 'Omni 1.2 Flash|720p|9秒': 27, 'Omni 1.2 Flash|720p|10秒': 30,
  'Omni 1.1 Flash|360p|4秒': 4, 'Omni 1.1 Flash|360p|6秒': 5, 'Omni 1.1 Flash|360p|8秒': 6, 'Omni 1.1 Flash|360p|10秒': 7,
  'Omni 1.1 Flash|720p|4秒': 7, 'Omni 1.1 Flash|720p|6秒': 10, 'Omni 1.1 Flash|720p|8秒': 12, 'Omni 1.1 Flash|720p|10秒': 15,
  'Veo 3.1 - Lite|720p|4秒': 5, 'Veo 3.1 - Lite|720p|6秒': 5, 'Veo 3.1 - Lite|720p|8秒': 10
};
function isSaneFlowCost(settingsOrKey, val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0 || num > 60) return false;
  let s = settingsOrKey;
  if (typeof settingsOrKey === 'string') {
    const [model, resolution, duration] = settingsOrKey.split('|');
    s = { model, resolution, duration };
  }
  const base = root.BAMPlatforms?.flow?.cost ? root.BAMPlatforms.flow.cost(s || {}) : null;
  if (base != null && Math.abs(num - base) > 6) return false;
  return true;
}
// Tabs hidden by the task system; the sidebar may show them when the user views the account.
const workerTabs = root.BAMFlowWorkerTabs = root.BAMFlowWorkerTabs || new Set();
function createFlowTasks(api, runner, deps = {}) {
  let accounts = {}, settings = {
    running: false,
    concurrency: DEFAULT_CONCURRENCY,
    loginConcurrency: DEFAULT_LOGIN_CONCURRENCY,
    loginStartDelayMs: DEFAULT_LOGIN_START_DELAY_MS,
    checkConcurrency: DEFAULT_CHECK_CONCURRENCY,
    checkStartDelayMs: DEFAULT_CHECK_START_DELAY_MS
  }, costs = { ...BUILTIN_COSTS };
  const getSchedulerSettings = () => ({
    loginConcurrency: clampInt(settings.loginConcurrency, 1, 20, DEFAULT_LOGIN_CONCURRENCY),
    loginStartDelayMs: clampInt(settings.loginStartDelayMs, 0, 60000, DEFAULT_LOGIN_START_DELAY_MS),
    checkConcurrency: clampInt(settings.checkConcurrency, 1, 20, DEFAULT_CHECK_CONCURRENCY),
    checkStartDelayMs: clampInt(settings.checkStartDelayMs, 0, 60000, DEFAULT_CHECK_START_DELAY_MS)
  });
  async function acquireSchedulerLease(req, opts = {}) {
    const sched = root.BAMGlobalScheduler;
    if (!sched) return { ok: true, lease: null };
    if (typeof sched.acquire === 'function') return sched.acquire(req, opts);
    if (typeof sched.tryAcquire === 'function') return sched.tryAcquire(req);
    return { ok: true, lease: null };
  }
  let recycledIds = new Set();
  const isRecycled = id => Boolean(id && recycledIds.has(id));
  const active = new Map(); // taskId -> cookieStoreId
  const activeAccountOps = new Set(); // containerIds busy with checkAccount / redownload / previewUrl / resolved
  const downloadingTasks = new Set(); // tasks downloading in background after freeing worker slot
  const resolveDeliveryMode = m => (m === 'local' || m === 'cloud' || m === 'both')
    ? m
    : (typeof deps.getDefaultDeliveryMode === 'function' ? deps.getDefaultDeliveryMode() : 'local');
  const pauseReq = new Set(); // running tasks to stop before their click (暂停 while preparing)
  // 暂停 / 删除 asked for a task that is already working (submitted, generating, downloading or looking for its video):
  // the worker sees it at its next check and stops. workJobs = tasks that have a worker running right now.
  const stopReq = new Set(), removeReq = new Set(), workJobs = new Set(), deletedIds = new Set();
  let loaded = null, ticking = false, exportTimer = null, notifyTimer = null, exportedSig = '';
  let tickInterval = null, cooldownTimer = null, checkStopRequested = false, doneSinceTrim = 0, hadFlowBusySinceBoot = false;
  let unregPlatform = null, unregWake = null;
  // Connection speed, chosen by the person (header: 网速 快/中/慢). It scales every wait:
  // 快 ×0.8, 中 ×1 (a normal page loads in ~5 s: the waits the program was built around), 慢 ×2 (the longest; nothing waits more than twice as long).
  const NET = { fast: 0.8, mid: 1, slow: 2 };
  const speed = { factor: 1 };
  const sleep = ms => new Promise(r => setTimeout(r, ms * speed.factor));
  // A step that never answers (a tab that never finishes loading, a page script that hangs) must not freeze a task forever.
  const within = (p, ms, what) => {
    let timer = null;
    return Promise.race([
      p,
      new Promise((_, rej) => {
        timer = setTimeout(() => rej(Error(what + '：超过 ' + Math.round(ms * speed.factor / 1000) + ' 秒没有响应')), ms * speed.factor);
        if (timer && typeof timer.unref === 'function') timer.unref();
      })
    ]).finally(() => { if (timer) clearTimeout(timer); });
  };
  function applyNetwork() { speed.factor = NET[settings.network] || 1; if (runner.flags) runner.flags.speed = speed.factor; }
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const LOG = root.BAMFlowLog ? root.BAMFlowLog.createLog(DB, api) : NOLOG;
  const taskName = t => t ? `${t.batchName || ''}/${t.productName || t.imageName || ''}${t.segNo ? ' 片段' + t.segNo : ''}${t.copy > 1 ? ' 第' + t.copy + '个' : ''}${t.version > 1 ? ' v' + t.version : ''}` : '';
  // lg(level, step, account, task, message, extra): one line in the persistent run log.
  const lg = (lvl, step, a, t, msg, extra) => { try { LOG.add({ lvl, step, acct: a && a.id, acctName: a && a.name, task: taskName(t), msg, url: a && a.lastUrl, extra }); } catch (_) {} };
  const costKey = s => {
    const n = root.BAMPlatforms?.flow?.normalize ? root.BAMPlatforms.flow.normalize(s || {}) : (s || {});
    return `${n.model || 'Omni 1.2 Flash'}|${n.resolution || '720p'}|${n.duration || '8秒'}`;
  };
  const estCost = s => {
    const n = root.BAMPlatforms?.flow?.normalize ? root.BAMPlatforms.flow.normalize(s || {}) : (s || {});
    const ck = costKey(n);
    if (ck in BUILTIN_COSTS) return BUILTIN_COSTS[ck];
    const cached = costs[ck];
    if (cached != null && isSaneFlowCost(n, cached)) return cached;
    return root.BAMPlatforms?.flow?.cost(n) ?? null;
  };
  const dailyCredits = () => Math.max(DAILY_CREDITS, Number(settings.dailyCredits) || DAILY_CREDITS); // set in 设置 → 任务
  const fileOf = t => {
    const vf = String(settings.videoFolder || '').trim();
    const raw = root.BAMFlowPlan.taskFilename(t, vf, settings.folderMode);
    return (!vf || vf === 'FlowVideos') ? raw.replace(/^FlowVideos\//, '') : raw;
  };
  const datedFileOf = t => {
    const d = new Date(now());
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const vf = String(settings.videoFolder || '').trim() || 'FlowVideos';
    return root.BAMFlowPlan.taskFilename(t, `${vf}/${day}`, settings.folderMode);
  };

  async function load() {
    const [savedAccounts, savedSettings, savedCosts] = await Promise.all([DB.get('accounts'), DB.get('settings'), DB.get('costs')]);
    accounts = savedAccounts || {};
    settings = {
      ...settings,
      ...(savedSettings || {}),
      network: 'mid',
      autoOnboard: true,
      loginConcurrency: DEFAULT_LOGIN_CONCURRENCY,
      loginStartDelayMs: DEFAULT_LOGIN_START_DELAY_MS,
      checkConcurrency: DEFAULT_CHECK_CONCURRENCY,
      checkStartDelayMs: DEFAULT_CHECK_START_DELAY_MS
    };
    if (runner.flags) runner.flags.autoOnb = !!settings.autoOnboard;
    applyNetwork();
    if (!settings.concurrencyV2) { settings.concurrency = DEFAULT_CONCURRENCY; settings.concurrencyV2 = true; await DB.set('settings', settings); }
    if (!CONCURRENCY_CHOICES.includes(settings.concurrency)) { settings.concurrency = snapConcurrency(settings.concurrency); await DB.set('settings', settings); }
    const cleanSavedCosts = Object.fromEntries(
      Object.entries(savedCosts || {}).filter(([k, v]) => !(k in BUILTIN_COSTS) && isSaneFlowCost(k, v))
    );
    if (savedCosts && Object.keys(savedCosts).length !== Object.keys(cleanSavedCosts).length) {
      await DB.set('costs', cleanSavedCosts);
    }
    costs = { ...cleanSavedCosts, ...BUILTIN_COSTS };
    // Tasks interrupted by a restart. Generation runs in Google's cloud and continues while
    // Firefox is closed, so submitted tasks RESUME (wait for their own video, then download);
    // tasks not yet submitted simply go back to the queue.
    // Repair: tasks that an earlier run generated AGAIN on another account only because the first
    // submission's request was not recognised ("点击后没有看到生成请求"). The first video is usually
    // finished in the first account's project: point the task back there (found from the run log).
    const firstTryOf = new Map();
    if (typeof DB.allLogs === 'function') {
      try {
        const nameToId = new Map(Object.entries(accounts).map(([id, a]) => [a.name, id]));
        const logs = (await DB.allLogs()).sort((x, y) => x.t - y.t);
        const lastProject = new Map();
        for (const x of logs) {
          if (x.step === 'project' && /^已新建项目/.test(x.msg || '') && x.url) lastProject.set(x.acctName, String(x.url).split('?')[0]);
          if (/^本次失败：点击后没有看到生成请求/.test(x.msg || '') && x.task && !firstTryOf.has(x.task) && nameToId.has(x.acctName) && lastProject.has(x.acctName))
            firstTryOf.set(x.task, { account: nameToId.get(x.acctName), accountName: x.acctName, projectUrl: lastProject.get(x.acctName) });
        }
      } catch (e) { console.warn('repair scan', e); }
    }
    for (const t of await DB.allTasks()) {
      const first = firstTryOf.get(`${t.batchName}/${t.productName} 片段${t.segNo || 1}`);
      if (first && !t.file && !t.firstTryRepaired && !t.clicked && ['queued', 'running'].includes(t.status)
          && (t.log || []).some(l => /已提交但失败，自动换账号重新生成：点击后没有看到生成请求/.test(String(l)))) {
        Object.assign(t, { status: 'resume', clicked: true, mediaId: null, genIds: null, ...first, error: '', unknown: false, resumeErrors: 0, scanTries: 0,
          resumeGaveUp: false, resumeAfter: 0, firstTryRepaired: true, stage: '继续：到第一次提交的项目里查找视频' });
        (t.log = t.log || []).push(new Date().toTimeString().slice(0, 8) + ' 第一次提交的视频可能已生成，回到 ' + first.accountName + ' 的项目查找');
        await DB.putTask(t);
        continue;
      }
      // Repair: submitted tasks that an earlier run put back in the queue only because their video ID
      // was missing ("没有生成记录…重新排队") — they were already submitted (credits spent). Back to resume,
      // on the account and project they were submitted in, unless they have been submitted again since.
      const log = t.log || [];
      const rq = log.map(String).reduce((k, l, i) => /没有生成记录（可能被 Flow 拒绝），重新排队/.test(l) ? i : k, -1);
      const sub = (t.submissionHistory || []).at(-1);
      if (rq >= 0 && !t.clicked && !t.file && t.projectUrl && sub && sub.account && accounts[sub.account]
          && ['queued', 'running'].includes(t.status) && !log.slice(rq + 1).some(l => /已点击生成/.test(String(l)))) {
        Object.assign(t, { status: 'resume', clicked: true, account: sub.account, accountName: sub.accountName || '', projectUrl: sub.projectUrl || t.projectUrl,
          stage: '继续：在原项目里查找这条任务的视频', error: '', resumeErrors: 0, resumeAfter: 0 });
        (t.log = log).push(new Date().toTimeString().slice(0, 8) + ' 已提交过的任务改回补下载（不重新生成）');
        await DB.putTask(t);
        continue;
      }
      // Item 9: never automatically resurrect failed tasks on software restart (only interrupted running/downloading/resume).
      // A Flow refusal ("生成失败：…违反…政策" etc.) wrongly turned into "待补下载" by an earlier start: back to failed.
      if (t.status === 'resume' && !t.file) {
        const lg2 = (t.log || []).map(String), lastFail = lg2.reduce((k, l, i) => / 生成失败：/.test(l) ? i : k, -1), lastClick = lg2.reduce((k, l, i) => /已点击生成/.test(l) ? i : k, -1);
        if (lastFail > lastClick && lastClick >= 0) {
          Object.assign(t, { status: 'failed', stage: '失败', resumeGaveUp: true, error: lg2[lastFail].replace(/^\S+ /, '') });
          await DB.putTask(t); continue;
        }
      }
      if (t.status === 'running' || t.status === 'downloading' || t.status === 'resume') {
        const mediaUrl = String(t.mediaUrl || t.videoUrl || '').trim();
        const hasMediaUrl = /^https:\/\//i.test(mediaUrl);
        const hasResumeHandle = Boolean(
          t.remoteId || t.mediaId || (Array.isArray(t.genIds) && t.genIds.length) || (t.projectUrl && t.account)
        );
        if (hasMediaUrl) {
          // Phase 3 WAL: mediaUrl already known -> direct download/cloud upload (0 re-submit)
          Object.assign(t, { status: 'resume', resumePhase: 'download', mediaUrl, stage: '重启后继续下载/回传（0 重投）', error: '' });
        } else if ((t.clicked || t.submittedAt > 0) && hasResumeHandle) {
          // Phase 2a WAL: deterministic project/media handle -> auto-resume polling (0 re-submit)
          Object.assign(t, { status: 'resume', stage: '重启后继续：等待云端生成完成再下载', error: '' });
        } else if (t.submittedAt > 0) {
          // Phase 2b WAL: already clicked generate without deterministic resume handle -> NEVER silently re-submit!
          Object.assign(t, {
            status: 'crash_uncertain',
            uncertain: true,
            stage: '中断待确认',
            error: '程序在提交/生成阶段中断且未拿到远端视频编号，为防止重复扣费已挂起；请核对后点击「重试」'
          });
        } else if (t.clicked) {
          Object.assign(t, { status: 'resume', stage: '重启后继续：等待云端生成完成再下载', error: '' });
        } else {
          // Phase 1 WAL: not yet submitted -> safely return to queued
          Object.assign(t, { status: 'queued', stage: '重启后重新排队' });
        }
        await DB.putTask(t);
      }
    }
    let accountsHealedOnBoot = false;
    for (const a of Object.values(accounts)) {
      if (a.busy === true || a.status === 'busy') accountsHealedOnBoot = true;
      a.busy = false;
      a.ownTab = false;
      a.workerTabId = null;
      if (a.status === 'busy') a.status = a.everLoggedIn ? 'ok' : 'unknown';
      if (a.status === 'ok' || a.verified) a.everLoggedIn = true;
      // Accounts misclassified as noAccess on the signed-out marketing page (/about): reset to signedOut.
      if (a.status === 'noAccess' && /flow\.google\.com\/about/i.test(a.note || '')) {
        Object.assign(a, { status: 'signedOut', enabled: true, note: '未登录 Flow' });
        continue;
      }
      // Recover accounts transiently paused due to createProject navigation failure.
      if (a.status === 'unusual' && /^这次没进入 Flow 项目/.test(a.note || '')) {
        Object.assign(a, { status: 'ok', note: '', unusualUntil: null, failStreak: 0 });
      }
      // Accounts already marked "needs attention" because of such a page: unusable.
      // (The one-time "re-check old noAccess marks" migration was removed: it reset every newly marked unusable account
      // on each reload, so the same bad accounts were logged in again and again.)
      if (a.status === 'attention' && UNUSABLE.test(a.note || '')) Object.assign(a, { status: 'noAccess', enabled: false, note: UNUSABLE_NOTE });
      else if (a.status === 'unknown' && a.note === '重新检查中') a.note = '';
      // Older versions parked accounts as "needs manual handling" for good: let them try again.
      else if (a.status === 'attention') Object.assign(a, { status: 'unknown', note: '' });
      if (/Missing host permission/i.test(a.note || '')) a.note = '';
    }
    if (accountsHealedOnBoot) await saveAccounts().catch(() => {});
  }
  const saveAccounts = () => {
    const clean = {};
    for (const [id, a] of Object.entries(accounts)) {
      if (!a) continue;
      const rest = { ...a, busy: false, ownTab: false, workerTabId: null };
      if (rest.status === 'busy') rest.status = rest.everLoggedIn ? 'ok' : 'unknown';
      clean[id] = rest;
    }
    return DB.set('accounts', clean);
  };
  // Passwords and 2FA keys come from BAMKeePassVault (.kdbx) first, with legacy BAMVault fallback.
  const V = root.BAMVault || { ready: Promise.resolve(), enc: async v => v || '', dec: async v => v || '', isSealed: () => false, onRekey() {}, isLocked: () => false }; // tests run without the vault
  const kpVault = () => root.__bamKeePassVaultInstance || null;
  const isVaultLocked = () => {
    const kp = kpVault();
    return (kp && kp.isConfigured?.()) ? !kp.isUnlocked?.() : V.isLocked();
  };
  const hasAccountCreds = (id, a) => Boolean((a && a.email && a.password) || kpVault()?.hasBoundContainer?.(id, a?.name));
  const withSecrets = async (a, id = null) => {
    const kp = id && kpVault();
    if (kp && typeof kp.getForContainer === 'function') {
      const fromKp = await kp.getForContainer(id, a?.name).catch(() => null);
      if (fromKp && (fromKp.email || fromKp.password)) {
        return {
          ...a,
          email: fromKp.email || a?.email || '',
          password: fromKp.password || '',
          twoFactorCode: fromKp.twoFactorCode || ''
        };
      }
    }
    return { ...a, password: await V.dec(a.password), twoFactorCode: await V.dec(a.twoFactorCode) };
  };
  async function sealSecrets() {
    await V.ready;
    let n = 0;
    for (const a of Object.values(accounts)) for (const f of ['password', 'twoFactorCode']) if (a && a[f] && !V.isSealed(a[f])) { a[f] = await V.enc(a[f]); n++; }
    if (n) { await saveAccounts(); lg('info', 'background', null, null, `已加密保存 ${n} 项密码/2FA`); }
  }
  V.onRekey(async t => { for (const a of Object.values(accounts)) for (const f of ['password', 'twoFactorCode']) if (a && a[f]) a[f] = await t(a[f]); await saveAccounts(); });
  function notify() {
    clearTimeout(notifyTimer);
    notifyTimer = setTimeout(() => api.runtime.sendMessage({ event: 'bam.flow.changed' }).catch(() => {}), 200);
    clearTimeout(exportTimer); exportTimer = setTimeout(exportSummary, 4000);
  }
  // A readable summary for troubleshooting: Downloads/FlowDiagnose/flow-tasks-latest.json
  async function exportSummary() {
    if (root.BAM_AUTOLOG === false || !api.downloads || !api.downloads.download) return; // 正式版不自动写
    const tasks = (await DB.allTasks()).sort((a, b) => a.seq - b.seq).slice(-200)
      .map(({ id, seq, batchName, imageName, copy, status, stage, accountName, cost, clicked, mediaId, file, error, attempts, log }) =>
        ({ id, seq, batchName, imageName, copy, status, stage, accountName, cost, clicked, mediaId, file, error, attempts, log: (log || []).slice(-12) }));
    const safeAccounts = Object.fromEntries(Object.entries(accounts)
      .filter(([k, a]) => isVisibleFlowAccount(k, a))
      .map(([k, a]) => {
        const { password, twoFactorCode, ...rest } = a || {};
        return [k, { ...rest, hasCreds: hasAccountCreds(k, a) }];
      }));
    const data = { at: new Date().toISOString(), settings, costs, accounts: safeAccounts, tasks };
    const text = JSON.stringify(data, null, 1), sig = text.replace(/"at": "[^"]+"/, '');
    if (sig === exportedSig) return; exportedSig = sig;
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    api.downloads.download({ url, filename: 'FlowDiagnose/flow-tasks-latest.json', conflictAction: 'overwrite', saveAs: false })
      .catch(() => { exportedSig = ''; }).finally(() => setTimeout(() => URL.revokeObjectURL(url), 60000));
  }
  async function update(task, patch, line) {
    if (deletedIds.has(task.id)) return; // deleted by the person: a late progress event must not write it back
    const ts = now();
    const extra = { updatedAt: ts };
    if (patch && patch.status === 'done') {
      const doneTs = patch.doneAt ?? patch.completedAt ?? ts;
      extra.doneAt = doneTs;
      extra.completedAt = doneTs;
    }
    Object.assign(task, patch, extra);
    if (line) {
      task.log = [...(task.log || []), `${new Date().toTimeString().slice(0, 8)} ${line}`].slice(-40);
      const bad = patch.status === 'failed' ? 'error' : (patch.error || /重试|重新|换账号|未提交|失败|拒绝|出错|丢失/.test(line) ? 'warn' : 'info');
      const a = task.account ? { id: task.account, name: task.accountName } : null;
      lg(bad, ({ running: 'setup', downloading: 'download', resume: 'resume', queued: 'setup', failed: task.clicked ? 'generate' : 'setup', done: 'done' })[task.status] || '', a, task, line, bad === 'info' ? '' : `阶段：${task.stage || ''}`);
    }
    await DB.putTask(task); notify();
  }

  // ---- Accounts ----
  const isMusesGroupName = name => /^muses$/i.test(String(name || '').trim());
  const isFlowPaidGroupName = name => /^flow\s*(?:付费|付費|paid)$/i.test(String(name || '').trim());
  const isFlowPaidGroup = acct => isFlowPaidGroupName(typeof acct === 'string' ? acct : acct?.groupName);
  const isHeyGenGroupName = n => /^heygen$/i.test(String(n || '').trim());
  const getAccountEmail = cid => accounts[cid]?.email || root.BAMContainerCoordinator?.getKnownEmail?.(cid) || '';
  getAccountEmail.__includesCoordinator = true;
  let eligibleFlowIds = null;
  const isVisibleFlowAccount = (id, a) => {
    if (!a || isRecycled(id)) return false;
    if (eligibleFlowIds instanceof Set) return eligibleFlowIds.has(id);
    return !isMusesGroupName(a.groupName) && !isFlowPaidGroup(a) && !isHeyGenGroupName(a.groupName);
  };
  function visibleAccountsMap() {
    const out = {};
    for (const [id, a] of Object.entries(accounts)) {
      if (isVisibleFlowAccount(id, a)) out[id] = a;
    }
    return out;
  }
  // Coalesce container events and serialize snapshots; an older query must never
  // delete an account created by a newer query. Keep worker account objects alive.
  let syncJob = null, syncAgain = false, accountsNeedSave = true, syncTimer = null, containerVersion = 0;
  function syncAccounts() {
    syncAgain = true;
    if (syncJob) return syncJob;
    syncJob = (async () => {
      let anyChanged = false;
      do {
        syncAgain = false;
        const version = containerVersion;
        const [cs, stored] = await Promise.all([
          api.contextualIdentities.query({}),
          api.storage?.local?.get ? api.storage.local.get('bam_rebuild_prefs').catch(() => ({})) : Promise.resolve({})
        ]);
        if (version !== containerVersion) { syncAgain = true; continue; }
        const prefs = stored?.bam_rebuild_prefs && typeof stored.bam_rebuild_prefs === 'object' ? stored.bam_rebuild_prefs : {};
        const groupNamesById = new Map(
          (Array.isArray(prefs.groups) ? prefs.groups : [])
            .filter(g => g && g.id)
            .map(g => [g.id, String(g.name || '').trim()])
        );
        const prefsAccounts = prefs.accounts && typeof prefs.accounts === 'object' ? prefs.accounts : {};
        const nextRecycled = new Set();
        for (const [aid, meta] of Object.entries(prefsAccounts)) {
          if (meta && meta.recycled === true) nextRecycled.add(aid);
        }
        let recycledChanged = recycledIds.size !== nextRecycled.size;
        if (!recycledChanged) {
          for (const rid of nextRecycled) {
            if (!recycledIds.has(rid)) { recycledChanged = true; break; }
          }
        }
        recycledIds = nextRecycled;
        if (recycledIds.size && loginQueue.waiting.length) {
          const beforeLen = loginQueue.waiting.length;
          loginQueue.waiting = loginQueue.waiting.filter(wid => !recycledIds.has(wid));
          const removedCount = beforeLen - loginQueue.waiting.length;
          if (removedCount > 0) {
            loginQueue.total = Math.max(loginQueue.done + loginQueue.running.size, loginQueue.total - removedCount);
            if (!loginQueue.running.size && !loginQueue.waiting.length) {
              loginQueue.total = 0; loginQueue.done = 0; loginQueue.cancelled = false;
            }
          }
        }
        const groupNameOf = c => groupNamesById.get(prefsAccounts[c?.cookieStoreId]?.groupId) || String(c?.groupName || '').trim();
        const allLiveIds = new Set(cs.map(c => c.cookieStoreId));
        const registry = root.BAMPlatformRegistry;
        const prevEligibleFlowIds = eligibleFlowIds;
        let flowCs;
        if (registry && typeof registry.listEligibleContainers === 'function') {
          const knownEmails = {
            ...(root.BAMContainerCoordinator?.getAllKnownEmails?.() || {}),
            ...getEmailMap()
          };
          flowCs = registry.listEligibleContainers('flow', cs, prefs, knownEmails) || [];
          eligibleFlowIds = new Set(flowCs.map(c => c.cookieStoreId));
        } else {
          flowCs = cs.filter(c => {
            const gn = groupNameOf(c);
            return !isMusesGroupName(gn) && !isFlowPaidGroupName(gn) && !isHeyGenGroupName(gn);
          });
          eligibleFlowIds = null;
        }
        let membershipChanged = false;
        if (eligibleFlowIds !== prevEligibleFlowIds) {
          if (!prevEligibleFlowIds || !eligibleFlowIds) membershipChanged = true;
          else if (prevEligibleFlowIds.size !== eligibleFlowIds.size) membershipChanged = true;
          else {
            for (const eid of eligibleFlowIds) {
              if (!prevEligibleFlowIds.has(eid)) { membershipChanged = true; break; }
            }
          }
        }
        for (const c of flowCs) {
          if (recycledIds.has(c.cookieStoreId)) continue;
          const gName = groupNameOf(c);
          const a = accounts[c.cookieStoreId];
          if (!a) {
            accounts[c.cookieStoreId] = { enabled: true, credits: null, status: 'unknown', name: c.name, ...(gName ? { groupName: gName } : {}), ...(c.proxy !== undefined ? { proxy: c.proxy } : {}) };
            accountsNeedSave = true;
          } else {
            for (const [key, value] of Object.entries({ enabled: true, credits: null, status: 'unknown' })) {
              if (!(key in a)) { a[key] = value; accountsNeedSave = true; }
            }
            if (a.name !== c.name) { a.name = c.name; accountsNeedSave = true; }
            if ((a.groupName || '') !== gName) {
              if (gName) a.groupName = gName;
              else delete a.groupName;
              accountsNeedSave = true;
            }
            if (c.proxy !== undefined && a.proxy !== c.proxy) { a.proxy = c.proxy; accountsNeedSave = true; }
          }
        }
        // Keep metadata fresh for preserved accounts that are still live containers even if unlinked from Flow.
        for (const c of cs) {
          const a = accounts[c.cookieStoreId];
          if (!a || recycledIds.has(c.cookieStoreId)) continue;
          const gName = groupNameOf(c);
          if (a.name !== c.name) { a.name = c.name; accountsNeedSave = true; }
          if ((a.groupName || '') !== gName) {
            if (gName) a.groupName = gName;
            else delete a.groupName;
            accountsNeedSave = true;
          }
          if (c.proxy !== undefined && a.proxy !== c.proxy) { a.proxy = c.proxy; accountsNeedSave = true; }
        }
        // Non-destructive cleanup: only delete metadata when the Firefox container no longer exists.
        for (const id of Object.keys(accounts)) {
          if (!allLiveIds.has(id) && !recycledIds.has(id)) { delete accounts[id]; accountsNeedSave = true; }
        }
        if (accountsNeedSave) {
          await saveAccounts();
          accountsNeedSave = false;
          anyChanged = true;
        }
        if (recycledChanged || membershipChanged) anyChanged = true;
        if (recycledChanged) notify();
      } while (syncAgain);
      return anyChanged;
    })().finally(() => { syncJob = null; });
    return syncJob;
  }
  function scheduleAccountSync() {
    containerVersion++;
    if (syncTimer !== null) return;
    syncTimer = setTimeout(async () => {
      syncTimer = null;
      try {
        await loaded;
        const changed = await syncAccounts();
        if (changed) notify();
      } catch (e) {
        lg('error', 'account', null, null, '账号同步失败：' + (e.message || e));
      }
    }, 80);
  }
  function nextRefresh(hhmm) {
    if (!/^\d{1,2}:\d{2}$/.test(hhmm || '')) return now() + 60 * 60000;
    const [h, m] = hhmm.split(':').map(Number), d = new Date(); d.setHours(h, m + 2, 0, 0);
    if (d.getTime() <= now()) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  // Credit ledger: refill at the account's daily refresh time; unknown accounts count as full.
  function ledger(a) {
    const raw = a.credits;
    const num = Number(raw);
    if (raw == null || raw === '' || !Number.isFinite(num)) return dailyCredits();
    if (a.refreshAt && a.nextRefreshAt && now() >= a.nextRefreshAt) {
      a.credits = dailyCredits(); a.verified = false; a.nextRefreshAt = nextRefresh(a.refreshAt);
      return a.credits;
    }
    return num;
  }
  // Track top-level navigation / error pages (about:neterror still reports browser.currentURI in tab.url and status==='complete',
  // while tabs.executeScript throws "Missing host permission for the tab" because the WindowGlobal is about:neterror).
  const navState = new Map();
  if (api.webNavigation) {
    api.webNavigation.onBeforeNavigate?.addListener(d => { if (d && d.frameId === 0) navState.set(d.tabId, { loading: true, error: '', at: now() }); });
    api.webNavigation.onCommitted?.addListener(d => { if (d && d.frameId === 0) navState.set(d.tabId, { loading: false, error: '', url: d.url || '', at: now() }); });
    api.webNavigation.onCompleted?.addListener(d => { if (d && d.frameId === 0) navState.set(d.tabId, { loading: false, error: '', url: d.url || '', at: now() }); });
    api.webNavigation.onErrorOccurred?.addListener(d => {
      if (d && d.frameId === 0 && !/NS_BINDING_ABORTED|ERR_ABORTED/i.test(String(d.error || ''))) {
        navState.set(d.tabId, { loading: false, error: String(d.error || 'load_error'), url: d.url || '', at: now() });
      }
    });
  }
  const isTabInjectableUrl = u => /^https:\/\//i.test(String(u || ''));
  const isErrorPageTitle = title => /^(打开页面出错|页面载入出错|安全连接失败|代理服务器拒绝连接|连接超时|Problem loading page|Unable to connect|Server Not Found|Secure Connection Failed|Warning: Potential Security Risk)/i.test(String(title || '').trim());
  const isHostPermErr = e => /missing host permission|host permission for the tab|about:blank|no matching message handler|actor .* destroyed|frame not found|message manager disconnected/i.test(String(e && e.message || e || ''));
  const humanizeTabErr = msg => isHostPermErr(msg) ? '页面未加载就绪（网络或代理连接中断）' : String(msg || '');
  const hasNavError = tab => {
    if (!tab || tab.discarded || isErrorPageTitle(tab.title)) return true;
    const ns = navState.get(tab.id);
    return !!(ns && ns.error);
  };
  const waitLoaded = async (tabId, opts = {}) => {
    const t0 = now(), end = t0 + 60000 * speed.factor;
    if (opts.afterNavigate) {
      // tabs.update resolves before Firefox flips tab.status from 'complete' to 'loading'; wait briefly so we don't return on the old document.
      for (let i = 0; i < 6 && now() - t0 < 1500; i++) {
        await new Promise(r => setTimeout(r, 200));
        const cur = await api.tabs.get(tabId).catch(() => null);
        if (!cur) return null;
        const ns = navState.get(tabId);
        if (cur.status === 'loading' || (ns && ns.error && ns.at >= t0)) break;
        if (opts.expectUrl && cur.url === opts.expectUrl && (!opts.prevUrl || opts.prevUrl !== opts.expectUrl)) break;
      }
    }
    for (let polls = 0; polls < 120 && now() < end; polls++) {
      const t = await api.tabs.get(tabId).catch(() => null); if (!t) return null;
      const ns = navState.get(tabId);
      if (ns && ns.error && ns.at >= t0 - 200 && t.status === 'complete') return t;
      if (t.status === 'complete' && isTabInjectableUrl(t.url)) return t;
      await new Promise(r => setTimeout(r, 500));
    }
    return api.tabs.get(tabId).catch(() => null);
  };
  async function navigateTab(tabId, url, settleMs = 1500) {
    const prev = await api.tabs.get(tabId).catch(() => null);
    navState.delete(tabId);
    await api.tabs.update(tabId, { url });
    const t = await waitLoaded(tabId, { afterNavigate: true, expectUrl: url, prevUrl: prev && prev.url });
    if (t && settleMs > 0) await sleep(settleMs);
    return t;
  }
  async function recreateWorkerTab(id, home = true) {
    const a = accounts[id];
    if (a) await release(a).catch(() => {});
    return workerTab(id, home);
  }

  // A hidden background tab of this account in the user's window: no new windows,
  // nothing visible. (Timers in background tabs run normally with the launcher's
  // dom.min_background_timeout_value* settings.)
  async function hostWindow() {
    const w = await api.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
    if (w && w.type === 'normal' && !w.incognito) return w.id;
    const all = await api.windows.getAll({ windowTypes: ['normal'] });
    return all.find(x => !x.incognito)?.id;
  }
  async function workerTab(id, home = false) {
    const a = accounts[id];
    let tab = a.workerTabId != null ? await api.tabs.get(a.workerTabId).catch(() => null) : null;
    if (tab && (tab.cookieStoreId !== id || !/^https:\/\/(flow\.google\.com|labs\.google)/.test(tab.url || ''))) {
      // The old worker tab went somewhere else (e.g. a Google account page): close it, do not leave it behind when a new one opens.
      if (a.ownTab) await api.tabs.remove(tab.id).catch(() => {});
      workerTabs.delete(tab.id);
      tab = null;
    }
    if (!tab) {
      const windowId = await hostWindow();
      const [opener] = await api.tabs.query({ windowId, active: true });
      tab = await api.tabs.create({ windowId, url: home ? FLOW_HOME : withLang(a.projectUrl || FLOW_HOME), cookieStoreId: id, active: false, ...(opener ? { openerTabId: opener.id } : {}) });
      a.ownTab = true; // opened by us: removed again when the queue is idle
      // Register in workerTabs & workerTabId synchronously BEFORE marking bamWorker so no concurrent sweep can close it!
      a.workerTabId = tab.id;
      workerTabs.add(tab.id);
      if (api.sessions && api.sessions.setTabValue) api.sessions.setTabValue(tab.id, 'bamWorker', '1').catch(() => {}); // the mark survives a restart
    } else {
      a.workerTabId = tab.id;
      workerTabs.add(tab.id);
    }
    if (a.ownTab && !tab.hidden && !tab.active) await api.tabs.hide([tab.id]).catch(() => {});
    Promise.resolve(api.tabs.update?.(tab.id, { autoDiscardable: false })).catch(() => {});
    await saveAccounts();
    const createdId = tab.id;
    tab = await waitLoaded(createdId);
    if (!tab) {
      workerTabs.delete(createdId);
      if (a.workerTabId === createdId) { a.workerTabId = null; a.ownTab = false; }
      throw Error('工作标签被关闭');
    }
    await sleep(2500);
    return tab;
  }
  async function checkAccount(id, tab, opts = {}) {
    if (isRecycled(id)) return { tab, result: { ok: false, recycled: true, error: '账号已在回收站' } };
    const a = accounts[id];
    if (!a) return { tab, result: { ok: false, error: '账号不存在' } };
    let checkLease = null;
    let checkHb = null;
    const leaseAlreadyHeld = Boolean(opts.leaseHeld || [...active.values()].includes(id));
    if (!leaseAlreadyHeld && (typeof root.BAMGlobalScheduler?.acquire === 'function' || typeof root.BAMGlobalScheduler?.tryAcquire === 'function')) {
      const acq = await acquireSchedulerLease({
        platformId: 'flow',
        containerId: id,
        emailKey: getAccountEmail(id),
        taskId: `flow_check_${id}`,
        kind: 'check',
        tabId: tab?.id ?? null
      }, { timeoutMs: 120000, shouldStop: () => checkStopRequested });
      if (!acq || !acq.ok) {
        return { tab, result: { ok: false, busy: true, error: (acq?.reason === 'aborted' || checkStopRequested) ? '已停止检查' : '账号容器正被其他平台占用' } };
      }
      checkLease = acq.lease || null;
      if (checkLease) {
        checkHb = setInterval(() => {
          root.BAMGlobalScheduler?.renew?.(checkLease.leaseId);
        }, 45000);
        if (checkHb && typeof checkHb.unref === 'function') checkHb.unref();
      }
    }
    try {
    tab = tab || await workerTab(id);
    if (checkLease && tab?.id != null) {
      root.BAMGlobalScheduler?.attachTab?.(checkLease.leaseId, tab.id, { releaseOnClose: false });
    }
    // Sent away from Flow to a Google account page: sign-in page → signed out; any other account
    // page (notices, verification, age…) → unusable. Judged from the address, in any language.
    const hostOf = u => { try { return new URL(u).host; } catch (_) { return ''; } };
    const onGoogle = u => /(^|\.)(accounts|myaccount|gds)\.google\.com$/.test(hostOf(u));
    const inspectOnce = async () => {
      // Google sends a tab through several account addresses on the way (cookie checks, OAuth). Let it settle first.
      if (onGoogle(tab.url)) for (let i = 0; i < 10; i++) { await sleep(1000); tab = await api.tabs.get(tab.id).catch(() => tab); if (!onGoogle(tab.url)) break; }
      if (onGoogle(tab.url)) {
        // Still on a Google account page: a sign-in page → signed out; anything else needs a person (it is NOT proof that the account is unusable).
        // Do NOT invoke inline BAMFlowLogin.runFlowLogin inside checkAccount() — login must go through the global login queue / manual action.
        const path = (() => { try { const u = new URL(tab.url); return u.pathname.slice(0, 60); } catch (_) { return ''; } })();
        const res = /uplevelingstep\/|speedbump\/idvreenable|challenge\/(kpe|iap|ipe|ipp)|disabled|deniedsigninrejected/i.test(tab.url) ? { kind: 'noAccess' }
          : /ServiceLogin|signin|identifier|AccountChooser/i.test(tab.url) ? { kind: 'signedOut' } : { kind: 'stuck', path };
        return { early: false, result: res };
      }
      if (!isTabInjectableUrl(tab.url) || hasNavError(tab)) {
        return { early: false, result: { ok: false, hostPerm: true, error: 'Missing host permission for the tab' } };
      }
      const res = await runner.inject(tab.id, 'credits').catch(e => ({ ok: false, error: String(e.message || e) }));
      return { early: false, result: res };
    };
    let stepOut = await inspectOnce();
    if (stepOut.early) return { tab, result: stepOut.result };
    let r = stepOut.result;
    // Recover wedged / about:neterror / about:blank hidden tabs right here so credits are read and freshProject gets a live Flow tab.
    if (!r.ok && (r.hostPerm || isHostPermErr(r.error))) {
      const reloaded = await navigateTab(tab.id, FLOW_HOME, 1500).catch(() => null);
      if (reloaded) {
        tab = reloaded;
        stepOut = await inspectOnce();
        if (stepOut.early) return { tab, result: stepOut.result };
        r = stepOut.result;
      }
      if (!r.ok && (r.hostPerm || isHostPermErr(r.error)) && a && a.ownTab !== false) {
        const fresh = await recreateWorkerTab(id, true).catch(() => null);
        if (fresh) {
          tab = fresh;
          if (checkLease && tab?.id != null) {
            root.BAMGlobalScheduler?.attachTab?.(checkLease.leaseId, tab.id, { releaseOnClose: false });
          }
          stepOut = await inspectOnce();
          if (stepOut.early) return { tab, result: stepOut.result };
          r = stepOut.result;
        }
      }
    }
    a.checkedAt = now(); a.lastKind = r.kind; a.lastUrl = (tab.url || '').slice(0, 120);
    if (r.kind === 'signedOut') Object.assign(a, { status: 'signedOut', note: '未登录 Flow' });
    else if (r.kind === 'stuck') Object.assign(a, { status: 'attention', note: `停在 Google 账号页面（${r.path}），请打开这个账号看看是否需要验证或登录` });
    else if (r.kind === 'noAccess') Object.assign(a, { status: 'noAccess', enabled: false, note: UNUSABLE_NOTE + `（页面：${(a.lastUrl || '').replace(/^https?:\/\//, '').slice(0, 60)}）` });
    else if (r.kind === 'onboarding') Object.assign(a, { status: 'attention', note: ONBOARD_NOTE });
    else if (r.kind === 'unusual') restUnusual(a, '页面提示异常活动', id);
    else if (r.ok && r.credits != null) {
      const newEmail = r.email && emailKey(r.email) !== emailKey(a.email);
      Object.assign(a, { status: 'ok', everLoggedIn: true, credits: r.credits, verified: true, refreshAt: r.refreshAt || a.refreshAt, email: r.email || a.email, note: '' });
      if (newEmail) setTimeout(() => dedupeAccounts().catch(() => {}), 0);
      a.nextRefreshAt = r.nextRefreshAt || (a.refreshAt ? nextRefresh(a.refreshAt) : a.nextRefreshAt);
    }
    else if (r.kind === 'home' || r.kind === 'project') {
      const newEmail = r.email && emailKey(r.email) !== emailKey(a.email);
      Object.assign(a, { status: 'ok', everLoggedIn: true, credits: a.credits ?? null, verified: a.credits != null ? !!a.verified : false, email: r.email || a.email, note: a.credits == null ? '已进入 Flow（待读取点数）' : '' });
      if (newEmail) setTimeout(() => dedupeAccounts().catch(() => {}), 0);
    }
    else {
      if (isHostPermErr(r.error) && tab) tab._bamNeedsReload = true;
      Object.assign(a, { status: a.status === 'ok' ? 'ok' : 'unknown', note: humanizeTabErr(r.error) || '未读到点数' });
    }
    await saveAccounts(); notify();
    lg(a.status === 'ok' ? 'info' : (a.status === 'unknown' ? 'warn' : 'error'), 'check', { id, name: a.name, lastUrl: a.lastUrl }, null,
      `检查结果：${a.status}${a.credits != null ? '，点数 ' + a.credits : ''}${a.note ? '，' + a.note : ''}`, r.error ? '读取错误：' + r.error : `页面类型：${r.kind || ''}`);
    return { tab, result: r };
    } finally {
      if (checkHb) clearInterval(checkHb);
      if (checkLease) root.BAMGlobalScheduler?.release?.(checkLease.leaseId);
    }
  }
  async function ensureProject(id, tab) {
    const a = accounts[id];
    if (runner.FLOW_PROJECT.test(tab.url || '')) {
      a.projectUrl = tab.url.split('?')[0].replace(/\/edit\/.*$/, ''); await saveAccounts();
      // A video page (/edit/<id>) is not the submission page, and a page in another language is
      // reopened in the fixed UI language: go (back) to the project itself.
      if (/\/edit\//.test(tab.url) || !hasLang(tab.url)) tab = (await navigateTab(tab.id, withLang(a.projectUrl), 2500)) || tab;
      return tab;
    }
    if (a.projectUrl) {
      tab = (await navigateTab(tab.id, withLang(a.projectUrl), 2500)) || tab;
      if (runner.FLOW_PROJECT.test(tab.url || '')) return tab;
    }
    let r = await runner.inject(tab.id, 'createProject').catch(e => ({ ok: false, error: String(e.message || e) }));
    if (!r?.ok && isHostPermErr(r?.error) && a && a.ownTab !== false) {
      tab = await recreateWorkerTab(id, true);
      r = await runner.inject(tab.id, 'createProject').catch(e => ({ ok: false, error: String(e.message || e) }));
    }
    if (!r?.ok) throw Error(humanizeTabErr(r?.error) || '无法进入 Flow 项目');
    await sleep(3000); tab = await api.tabs.get(tab.id);
    a.projectUrl = tab.url.split('?')[0].replace(/\/edit\/.*$/, ''); await saveAccounts();
    return tab;
  }
  // Every task gets its own new, empty project: its asset list and video grid then hold only this
  // task's image and video, so selecting the first frame is quick and cannot pick another image.
  // If a new project cannot be made, the account's previous project is used as before.
  async function freshProject(id, tab, task = null) {
    const a = accounts[id];
    let why = '', lastWasHostPerm = Boolean(tab && tab._bamNeedsReload);
    // Every task gets its own new project. Two normal tries (+1 clean worker-tab recreation if the tab's BrowsingContext
    // hit about:neterror / Missing host permission); the account's old project is NOT reused.
    for (let n = 1; n <= 3; n++) {
      try {
        if (n === 3 && lastWasHostPerm) {
          lg('info', 'project', { id, name: a.name, lastUrl: tab && tab.url }, null, '工作标签页未就绪，重建干净工作标签页后重试新建项目');
          tab = await recreateWorkerTab(id, true);
        } else if (!tab || runner.FLOW_PROJECT.test(tab.url || '') || !hasLang(tab.url) || !isTabInjectableUrl(tab.url) || hasNavError(tab) || lastWasHostPerm || n > 1) {
          tab = tab ? await navigateTab(tab.id, FLOW_HOME, 1500) : await workerTab(id, true);
          if (!tab) tab = await recreateWorkerTab(id, true);
        }
        lastWasHostPerm = false;
        const r = await runner.inject(tab.id, 'createProject');
        if (r?.noAccess) throw Error(r.error);
        if (r?.ok) {
          await sleep(2000); tab = await api.tabs.get(tab.id);
          if (tab && runner.FLOW_PROJECT.test(tab.url || '')) {
            a.projectUrl = tab.url.split('?')[0].replace(/\/edit\/.*$/, '');
            a.projectDay = new Date(now()).toDateString();
            a.projectUseCount = 1;
            a.projectBatchId = task?.batchId || '';
            if (/Missing host permission|页面未加载就绪/i.test(a.note || '')) a.note = '';
            await saveAccounts();
            if (!hasLang(tab.url)) tab = (await navigateTab(tab.id, withLang(a.projectUrl), 2000)) || tab;
            lg('info', 'project', { id, name: a.name, lastUrl: tab.url }, null, '已新建项目 ' + a.projectUrl.split('/').pop().slice(0, 8));
            return tab;
          }
          why = '点了新建项目但没有进入项目页';
        } else {
          why = (r && r.error) || '新建项目没有返回结果';
          if (isHostPermErr(why)) lastWasHostPerm = true;
        }
        if (r && r.kind === 'onboarding') throw Object.assign(Error('Flow 弹出“体验并参与塑造 AI 创意工具”窗口'), { onboarding: true });
      } catch (e) {
        if (UNUSABLE.test(String(e.message)) || e.onboarding) throw e;
        why = String(e.message || e);
        if (isHostPermErr(why)) lastWasHostPerm = true;
      }
      lg('warn', 'project', { id, name: a.name, lastUrl: tab && tab.url }, null, `新建项目失败（第 ${n} 次）：${humanizeTabErr(why)}`);
      if (n === 2 && !lastWasHostPerm) break;
    }
    throw Error('无法新建项目：' + humanizeTabErr(why));
  }
  const PROJECT_REUSE_LIMIT = deps.projectReuseLimit ?? 5;
  const PROJECT_VERIFY_DELAY_MS = deps.projectVerifyDelayMs ?? 1200;
  const isValidProjectUrl = u => !!(u && (runner.FLOW_PROJECT ? runner.FLOW_PROJECT.test(u) : /^https:\/\/.*\/project\//i.test(u)));
  const isProject404Url = u => /\/404(?:\?|$)/i.test(String(u || ''));
  const canReuseProject = (a, task = null) => {
    if (!a || !isValidProjectUrl(a.projectUrl)) return false;
    const today = new Date(now()).toDateString();
    if (a.projectDay !== today) return false;
    // Never reuse a dirty project created by an older unrelated batch or legacy pre-1.8.1 session.
    if (task?.batchId && a.projectBatchId !== '' && a.projectBatchId !== task.batchId) return false;
    return (a.projectUseCount || 0) < PROJECT_REUSE_LIMIT;
  };
  async function reuseOrFreshProject(id, tab, task = null) {
    const a = accounts[id];
    if (canReuseProject(a, task)) {
      try {
        if (!tab || !isValidProjectUrl(tab.url) || !String(tab.url || '').startsWith(a.projectUrl) || /\/edit\//.test(tab.url || '') || !hasLang(tab.url) || hasNavError(tab)) {
          tab = tab ? await navigateTab(tab.id, withLang(a.projectUrl), 2000) : await workerTab(id, true);
          if (!tab) tab = await recreateWorkerTab(id, true);
          if (tab && PROJECT_VERIFY_DELAY_MS > 0) {
            await sleep(PROJECT_VERIFY_DELAY_MS);
            tab = (await api.tabs.get(tab.id).catch(() => null)) || tab;
          }
        }
        if (tab && !isProject404Url(tab.url) && isValidProjectUrl(tab.url) && !/\/edit\//.test(tab.url || '') && !hasNavError(tab)) {
          a.projectUseCount = (a.projectUseCount || 0) + 1;
          if (task?.batchId && !a.projectBatchId) a.projectBatchId = task.batchId;
          await saveAccounts();
          lg('info', 'project', { id, name: a.name, lastUrl: tab.url }, null, `复用当日项目（第 ${a.projectUseCount}/${PROJECT_REUSE_LIMIT} 次） ` + a.projectUrl.split('/').pop().slice(0, 8));
          return { tab, reused: true };
        }
      } catch (_) {}
      a.projectUrl = null;
      a.projectUseCount = 0;
      a.projectDay = null;
      a.projectBatchId = null;
      await saveAccounts();
      lg('warn', 'project', { id, name: a.name, lastUrl: tab && tab.url }, null, isProject404Url(tab && tab.url) ? '复用项目页 404（找不到项目），清理并回退新建项目' : '复用项目失败，回退新建项目');
    }
    tab = await freshProject(id, tab, task);
    return { tab, reused: false };
  }
  // "Unusual activity": pause the account 30 minutes (always 30, nothing accumulates), then it is
  // a normal account again. The task goes to the next account right away.
  const UNUSUAL_PAUSE = 30 * 60 * 1000;
  // Pacing (from the logs: an account's 1st video is almost never refused; submitting again within 3 minutes was refused
  // 56% of the time, 7+ videos 57%; more than 20 submissions a minute overall 65%):
  const ACCOUNT_GAP = 45 * 1000, ACCOUNT_PER_HOUR = 30;
  const recentSubmits = a => (a.submits || []).filter(x => now() - x < 3600000);
  const paced = a => (!a.lastSubmitAt || now() - a.lastSubmitAt >= ACCOUNT_GAP) && recentSubmits(a).length < ACCOUNT_PER_HOUR;

  const SAME_IP_CAP = deps.sameIpCap ?? Infinity;
  function proxyKey(a) {
    const p = a && a.proxy;
    if (!p) return 'direct';
    if (typeof p === 'string') {
      const s = p.trim();
      if (!s || /^(direct|none)$/i.test(s)) return 'direct';
      try {
        if (s.includes('://')) {
          const u = new URL(s);
          if (u.host) return u.host.toLowerCase();
        }
      } catch (_) {}
      return s.toLowerCase();
    }
    if (typeof p === 'object') {
      const host = String(p.host || p.hostname || p.server || p.ip || '').trim();
      const port = p.port ? ':' + String(p.port).trim() : '';
      const raw = (host + port) || String(p.url || '').trim();
      if (!raw || /^(direct|none)$/i.test(raw)) return 'direct';
      return raw.toLowerCase();
    }
    return 'direct';
  }
  function busyCountForProxy(key) {
    let count = 0;
    for (const other of Object.values(accounts)) {
      if (other && other.busy && proxyKey(other) === key) count++;
    }
    return count;
  }
  function underSameIpCap(a) {
    if (!Number.isFinite(SAME_IP_CAP)) return true;
    return busyCountForProxy(proxyKey(a)) < SAME_IP_CAP;
  }

  const BREAKER_WINDOW_MS = deps.breakerWindowMs ?? (5 * 60 * 1000);
  const BREAKER_THRESHOLD = deps.breakerThreshold ?? 2;
  const BREAKER_COOLDOWN_MS = deps.breakerCooldownMs ?? (4 * 60 * 1000);
  const BREAKER_RECOVERY_MS = deps.breakerRecoveryMs ?? (10 * 60 * 1000);
  const effectiveRecoveryCap = () => deps.breakerRecoveryCap ?? Math.max(3, Math.ceil((Number(settings.concurrency) || DEFAULT_CONCURRENCY) * 0.5));
  let unusualEvents = [];
  let breakerOpenUntil = 0;
  let breakerRecoveryUntil = 0;
  const isBreakerOpen = () => now() < breakerOpenUntil;
  function recordUnusualForBreaker(a, accountId) {
    const t = now();
    const id = accountId || (a && a.id) || Object.keys(accounts).find(k => accounts[k] === a) || '';
    if (!id) return;
    unusualEvents = unusualEvents.filter(ev => t - ev.at <= BREAKER_WINDOW_MS);
    unusualEvents.push({ id, at: t });
    const distinctCount = new Set(unusualEvents.map(ev => ev.id)).size;
    if (distinctCount >= BREAKER_THRESHOLD && t >= breakerOpenUntil) {
      breakerOpenUntil = t + BREAKER_COOLDOWN_MS;
      breakerRecoveryUntil = breakerOpenUntil + BREAKER_RECOVERY_MS;
      unusualEvents = [];
      const mins = Math.round(BREAKER_COOLDOWN_MS / 60000 * 10) / 10;
      lg('warn', 'risk-breaker', a ? { id, name: a.name, lastUrl: a.lastUrl } : null, null,
        `批量风控熔断：5 分钟内 ${distinctCount} 个不同账号触发异常活动，自动冷却 ${mins} 分钟并降并发，建议检查/切换出口 IP`);
    }
  }
  // Refused again soon after a rest: rest longer (30 min → 2 h → 6 h within the same day).
  function restUnusual(a, why, accountId) {
    const today = new Date().toDateString();
    if (a.unusualDay !== today) { a.unusualDay = today; a.unusualCount = 0; }
    a.unusualCount = (a.unusualCount || 0) + 1;
    const pause = [UNUSUAL_PAUSE, 2 * 3600000, 6 * 3600000][Math.min(2, a.unusualCount - 1)];
    const len = pause >= 3600000 ? pause / 3600000 + ' 小时' : pause / 60000 + ' 分钟';
    Object.assign(a, { status: 'unusual', unusualUntil: now() + pause, note: `${why}，暂停 ${len}（${new Date(now() + pause).toTimeString().slice(0, 5)} 恢复）` });
    recordUnusualForBreaker(a, accountId);
  }
  function eligible(a, need, id = null) {
    if (!a || (id ? !isVisibleFlowAccount(id, a) : (isMusesGroupName(a.groupName) || isFlowPaidGroup(a) || isHeyGenGroupName(a.groupName)))) return false;
    // Rest over (or an old flag without a time): try the account again.
    // Pauses longer than 30 minutes (from older versions) count as over too.
    let recovered = false;
    if (a.status === 'unusual' && (!a.unusualUntil || now() > a.unusualUntil || a.unusualUntil - now() > 6 * 3600000)) {
      Object.assign(a, { status: a.everLoggedIn ? 'ok' : 'unknown', unusualUntil: null, note: '' });
      recovered = true;
    }
    // "Needs handling" waits for a person, but not forever: look again after 30 minutes (it may have been fixed).
    if (a.status === 'attention' && a.checkedAt && now() - a.checkedAt > UNUSUAL_PAUSE) {
      Object.assign(a, { status: 'unknown', note: '' });
      recovered = true;
    }
    if (recovered) saveAccounts().catch(() => {});
    if (!a.enabled || a.busy || ['signedOut', 'unusual', 'attention', 'noAccess', 'loginFailed'].includes(a.status)) return false;
    if (a.loginCooldownUntil && now() < a.loginCooldownUntil) return false;
    if (!underSameIpCap(a)) return false;
    if (!paced(a)) return false; // rested between videos (see ACCOUNT_GAP)
    return need == null || ledger(a) >= need;
  }
  // Round robin: one task per account, then the next account (the one used longest ago).
  // `avoid`: accounts this task already failed on — used only if no other account is free.
  function pickAccount(need, avoid = []) {
    const rank = a => (a.status === 'ok' ? 0 : 1);
    const gptBusy = root.BAMGptBusyAccounts ? root.BAMGptBusyAccounts() : null;
    const isBusyElsewhere = id => (
      Boolean(root.BAMGlobalScheduler?.isContainerBusy?.(id, getAccountEmail(id))) ||
      !!(gptBusy && (typeof gptBusy.has === 'function' ? gptBusy.has(id) : Array.isArray(gptBusy) && gptBusy.includes(id))) ||
      Boolean(root.BAMContainerCoordinator?.isBusyElsewhere?.(id, accounts[id]?.email, 'flow'))
    );
    const list = Object.entries(accounts).filter(([id, a]) => !isRecycled(id) && eligible(a, need, id) && !isBusyElsewhere(id))
      .sort(([, x], [, y]) => (rank(x) - rank(y)) || ((x.lastUsed || 0) - (y.lastUsed || 0)));
    return list.find(([id]) => !avoid.includes(id)) || list[0] || null;
  }
  // Continue a submitted task: find ITS video (by ID) in the account's project, wait while it is
  // still generating in the cloud, then download it. Never takes another video instead.
  // 暂停 / 删除 requested while a worker runs this task: stop now. Returns true when handled.
  async function honourStop(task, patch = {}) {
    if (removeReq.has(task.id)) {
      removeReq.delete(task.id); stopReq.delete(task.id); pauseReq.delete(task.id);
      await deleteTaskRecord(task.id);
      lg('info', 'setup', null, task, '已按要求停止并删除这条任务');
      return true;
    }
    if (stopReq.has(task.id)) {
      stopReq.delete(task.id); pauseReq.delete(task.id);
      const submitted = !!(patch.clicked ?? task.clicked);
      await update(task, { status: 'paused', ...patch, error: '',
        stage: submitted ? '已暂停（已提交，点「继续」会到原项目找视频，不会重复扣点）' : '已暂停' },
        submitted ? '已暂停（已提交的视频留在原项目里）' : '已暂停（未提交，没扣点数）');
      return true;
    }
    return false;
  }
  async function resumeWork(task, lease = null) {
    const id = task.account, a = accounts[id];
    let activeLease = lease;
    if (!activeLease && typeof root.BAMGlobalScheduler?.tryAcquire === 'function') {
      const acq = root.BAMGlobalScheduler.tryAcquire({
        platformId: 'flow',
        containerId: id,
        emailKey: getAccountEmail(id),
        taskId: task.id,
        kind: 'task',
        bypassStagger: true
      });
      if (!acq || !acq.ok) return;
      activeLease = acq.lease;
    }
    let leaseHb = null;
    const ids = [task.mediaId, task.remoteId, ...(task.genIds || [])].filter(Boolean);
    const filename = task.filename || fileOf(task);
    try {
      leaseHb = activeLease ? setInterval(() => {
        root.BAMGlobalScheduler?.renew?.(activeLease.leaseId);
      }, 45000) : null;
      if (leaseHb && typeof leaseHb.unref === 'function') leaseHb.unref();
      a.busy = true; a.lastUsed = now(); active.set(task.id, id); workJobs.add(task.id);
      task.filename = filename;
      if (!task.file) task.file = filename;
      const effDeliveryMode = resolveDeliveryMode(task.deliveryMode);
      const wantCloud = hasCloudDeliver(deps.cloudDeliver) && Boolean(
        effDeliveryMode === 'cloud' || effDeliveryMode === 'both' || task.remoteOwned || task.uploadToDrive || task.autoSendToReview
      );
      const cloudHook = wantCloud
        ? ((url, extra) => invokeCloudDeliver(deps.cloudDeliver, { ...task, deliveryMode: effDeliveryMode, platform: 'flow', filename, file: task.file || filename }, url, extra))
        : null;

      // Phase 3 WAL: mediaUrl already captured -> direct download / cloud upload without re-generating!
      const directUrl = String(task.mediaUrl || task.videoUrl || '').trim();
      if (task.resumePhase === 'download' && /^https:\/\//i.test(directUrl)) {
        await update(task, { startedAt: task.startedAt || now(), stage: '重启后直接下载/回传视频' }, '重启后直接续传（0 重投）');
        let cloudRes = null;
        if (cloudHook) {
          cloudRes = await cloudHook(directUrl, { mimeType: 'video/mp4' }).catch(() => null);
        }
        let localFile = '';
        if (!(cloudRes && cloudRes.handled && cloudRes.skipLocalDownload) && typeof api?.downloads?.download === 'function') {
          await api.downloads.download({
            url: directUrl,
            filename,
            cookieStoreId: id,
            conflictAction: 'uniquify',
            saveAs: false
          });
          localFile = filename;
        }
        const cloudUrl = cloudRes?.cloudVideoUrl || task.cloudVideoUrl || '';
        const driveView = cloudRes?.driveViewUrl || task.driveViewUrl || '';
        if (localFile || cloudUrl || driveView || cloudRes?.handled) {
          await update(task, {
            status: 'done',
            stage: '完成',
            file: localFile,
            cloudOnly: Boolean(!localFile && (cloudUrl || driveView || cloudRes?.handled)),
            cloudVideoUrl: cloudUrl,
            driveViewUrl: driveView,
            videoUrl: directUrl,
            mediaUrl: directUrl,
            error: '',
            unknown: false
          }, localFile ? ('重启续传已下载 ' + localFile) : '重启续传已云端直达');
          return;
        }
      }

      await update(task, { startedAt: task.startedAt || now(), stage: '继续：打开账号查找视频' }, '重启后继续这条已提交的任务');
      // workerTab itself gives up waiting for "complete" after 60 s and uses the tab as it is; leave it room to do so.
      let tab = await within(workerTab(id), 90000, '打开账号标签');
      if (activeLease && tab?.id != null) {
        root.BAMGlobalScheduler?.attachTab?.(activeLease.leaseId, tab.id, { releaseOnClose: false });
      }
      // Open the project the task was submitted in (the video page lives under it).
      if (task.projectUrl && !(tab.url || '').startsWith(task.projectUrl)) { tab = (await within(navigateTab(tab.id, withLang(task.projectUrl), 2000), 90000, '打开原项目')) || tab; }
      else tab = await within(ensureProject(id, tab), 120000, '进入项目');
      lg('info', 'resume', a, task, '已打开项目页，开始查找视频', (tab && tab.url || '').slice(0, 120));
      // The video is normally already finished in the cloud: open its own page and download.
      // Still generating → keep checking every 5 s. Not found / cloud failure / keeps erroring
      // → give up on it and submit the task again (once), instead of waiting.
      const regen = async why => {
        if ((task.regens || 0) >= 1) { await update(task, { status: 'failed', stage: '失败', resumeGaveUp: true, error: why + '（已重新生成过一次，不再重试）' }, why); return; }
        await update(task, { status: 'queued', stage: '重新生成：' + why, regens: (task.regens || 0) + 1, attempts: 0, clicked: false, mediaId: null, genIds: null, projectUrl: null,
          error: '', unknown: false, account: null, accountName: '' }, '找不到原视频，重新生成：' + why);
      };
      // No video ID: Flow never accepted it (e.g. refused for unusual activity) — nothing was
      // generated, so simply queue it again; this does not count as a regeneration.
      // No video ID but the task was submitted into a known project: the video may well be there
      // (the ID was just not captured). Read the project's videos; adopt the one new video. Never
      // regenerate from here: that would spend the credits a second time.
      if (!ids.length && task.projectUrl) {
        const base = new Set([...(task.baselineMediaIds || []), task.sourceMediaId].filter(Boolean));
        const pv = await within(runner.projectVideos(tab.id, [...base]), 180000, '读取原项目里的视频');
        if (pv.error) throw Error('读取原项目视频：' + pv.error);
        const fresh = pv.ids.filter(x => !base.has(x));
        lg('info', 'resume', a, task, `原项目里查了 ${pv.candidates} 个编号：已完成视频 ${pv.ids.length} 个（提交前没有的 ${fresh.length} 个），生成中图块 ${pv.pending} 个`, fresh.join(',').slice(0, 300));
        task.projectScanV2 = true; task.projectScanCandidates = pv.candidates;
        // Few IDs = the project page had not loaded its videos yet: look again later instead of concluding.
        if (!fresh.length && pv.candidates < 60 && (task.scanTries || 0) < 6) {
          await update(task, { status: 'resume', stage: `原项目还没加载完（只读到 ${pv.candidates} 个编号），1 分钟后再查 ${(task.scanTries || 0) + 1}/6`, scanTries: (task.scanTries || 0) + 1, resumeAfter: now() + 60000 });
          return;
        }
        if (fresh.length === 1) {
          ids.push(fresh[0]);
          await update(task, { mediaId: fresh[0], genIds: [fresh[0]], stage: '已在原项目找到视频，开始下载' }, '在原项目里找到这条任务的视频 ' + fresh[0].slice(0, 8));
        } else if (!fresh.length && (pv.pending || pv.pendingIds.length)) {
          await update(task, { status: 'resume', stage: '原项目里的视频还在生成中，1 分钟后再查', resumeAfter: now() + 60000 });
          return;
        } else {
          const why = fresh.length ? `原项目里有 ${fresh.length} 个新视频，无法确定是哪一个，请到项目里核对`
            : pv.failures.length ? '云端生成失败：' + pv.failures.at(-1)
            : '原项目里没有找到视频（可能被 Flow 拒绝或还没加载出来），请打开项目核对后再决定是否重新生成';
          await update(task, { status: 'failed', stage: '失败', resumeGaveUp: true, error: why }, why);
          return;
        }
      }
      if (!ids.length) { await update(task, { status: 'queued', stage: '没有生成记录，重新排队', clicked: false, genIds: null, error: '', unknown: false, account: null, accountName: '' }, '没有生成记录（可能被 Flow 拒绝），重新排队'); return; }
      const wantRes = (task.settings && task.settings.resolution) || '720p';
      const end = now() + 20 * 60000; let last = null, polls = 0, misses = 0, lastWhat = '';
      while (now() < end) {
        if (await honourStop(task)) return;
        // Reload the video page about once a minute while it is still generating.
        last = await within(runner.redownload({ tabId: tab.id, cookieStoreId: id, mediaIds: ids, filename, reload: polls++ > 0 && polls % 12 === 0, resolution: wantRes, cloudDeliver: cloudHook }), 120000, '查找并下载视频')
          .catch(e => ({ ok: false, error: String(e.message || e) }));
        { // one log line per change of outcome (not per poll)
          const what = last.ok ? '已下载' : last.pending ? '云端还在生成' : last.failed ? '云端生成失败：' + last.failed : '没取到视频：' + (last.error || '失败');
          if (what !== lastWhat) { lastWhat = what; lg(last.ok ? 'info' : 'warn', 'resume', a, task, '查找视频：' + what, last.menu ? JSON.stringify({ ...last.menu, b64: undefined }).slice(0, 400) : ''); }
        }
        if (last.ok) {
          await update(task, { status: 'done', stage: '完成', file: last.file || '', cloudOnly: !!last.cloudOnly, cloudVideoUrl: last.cloudVideoUrl || '', videoUrl: last.url || null, error: '', unknown: false }, last.cloudOnly ? '已云端直达网盘/云端 AI' : ('已下载 ' + last.file));
          return;
        }
        if (last.failed) {
          if (last.errorClass === 'policy' || last.explicitPolicy || /违反.{0,20}政策|内容政策|知名人士|policy|public figure|prominent (people|person)|celebrit/i.test(String(last.failed))) {
            const policyDetail = [last.policyCode, last.diag].filter(Boolean).join(' | ');
            const detailSuffix = policyDetail ? ` [${policyDetail.slice(0, 120)}]` : '';
            const err = '内容被 Flow 拒绝（政策），不会自动重试，请换图或改生成词：' + String(last.failed).slice(0, 120) + detailSuffix;
            await update(task, { status: 'failed', stage: '失败（内容政策）', resumeGaveUp: true, policy: true, errorClass: 'policy', error: err }, '内容被 Flow 政策拒绝，不自动重试');
            return;
          }
          await regen('云端生成失败：' + last.failed);
          return;
        }
        if (last.pending) { misses = 0; await update(task, { status: 'resume', stage: '云端仍在生成中，5 秒后再查' }); await sleep(5000); continue; }
        if (++misses >= 3) {
          // Before generating again: is the video in the project at all? Flow removes a video it refused
          // (e.g. a prompt it judged against its policy). Fully loaded project, nothing generating, not there
          // -> it was refused: stop and let a person change the prompt (generating again would be refused too).
          const pv = await within(runner.projectVideos(tab.id, task.baselineMediaIds || []), 180000, '读取原项目里的视频').catch(e => ({ error: String(e.message || e) }));
          if (!pv.error && pv.candidates >= 60 && !pv.pending && !(pv.pendingIds || []).length && !ids.some(x => pv.ids.includes(x))) {
            const why = '原项目里没有这条视频，多半被 Flow 拒绝了（例如提示词被判违规），请复制提示词修改后再重试';
            await update(task, { status: 'failed', stage: '失败', resumeGaveUp: true, error: why }, why);
            return;
          }
          const hit = !pv.error && ids.find(x => pv.ids.includes(x));
          let saveErr = /FILE_FAILED|FILE_|下载中断/.test(last.error || '') ? last.error : '';
          if (hit && pv.signed && pv.signed[hit]) {
            const dl = await runner.redownload({ tabId: tab.id, cookieStoreId: id, mediaIds: [hit], filename, resolution: wantRes, cloudDeliver: cloudHook }).catch(e => ({ ok: false, error: String(e.message || e) }));
            if (dl.ok) { await update(task, { status: 'done', stage: '完成', mediaId: hit, file: dl.file || '', cloudOnly: !!dl.cloudOnly, cloudVideoUrl: dl.cloudVideoUrl || '', videoUrl: dl.url || null, error: '', unknown: false }, dl.cloudOnly ? '已云端直达网盘/云端 AI' : ('已下载 ' + dl.file)); return; }
            saveErr = dl.error || saveErr || '下载失败';
          }
          // The video exists (or only saving the file failed): generating again would spend points for nothing.
          if (hit || saveErr) {
            const why = `视频已生成，但没能保存到电脑：${saveErr || last.error || '下载失败'}（不会重新生成；请检查下载文件夹权限后点“重新下载”）`;
            await update(task, { status: 'failed', stage: '失败', resumeGaveUp: true, mediaId: hit || task.mediaId, error: why }, why);
            return;
          }
          await regen(last.error || '打不开这条视频'); return;
        }
        await update(task, { status: 'resume', stage: `没取到视频（${last.error}），5 秒后再试 ${misses}/3` });
        await sleep(5000);
      }
      await regen('20 分钟内一直显示生成中');
    } catch (e) {
      if (await honourStop(task)) return;
      lg('error', 'resume', a, task, '继续任务出错：' + (e.message || e), String(e && e.stack || '').split('\n').slice(0, 3).join(' < '));
      const n = (task.resumeErrors || 0) + 1;
      if (n <= 3) await update(task, { status: 'resume', stage: `查找视频出错（${e.message || e}），稍后重试 ${n}/3`, resumeErrors: n });
      else await update(task, { status: 'failed', stage: '失败', resumeGaveUp: true, error: '继续任务出错：' + (e.message || e) });
    } finally {
      if (removeReq.has(task.id)) await deleteTaskRecord(task.id).catch(() => {});
      workJobs.delete(task.id); stopReq.delete(task.id); removeReq.delete(task.id); pauseReq.delete(task.id);
      await release(a).catch(() => {}); a.busy = false; active.delete(task.id); await saveAccounts().catch(() => {});
      if (leaseHb) clearInterval(leaseHb);
      if (activeLease) { root.BAMGlobalScheduler?.release?.(activeLease.leaseId); activeLease = null; }
      notify();
      wakeAllSchedulers();
    }
  }
  // Close the account's hidden tab right after its task: frees memory for many accounts.
  async function release(a) {
    if (a.workerTabId != null) {
      // 用户正在看这个标签（切到这个账号手动操作）：不关，只是不再当作插件的工作标签。
      const t = await api.tabs.get(a.workerTabId).catch(() => null);
      if (t && t.active) await unmark(t.id);
      else await api.tabs.remove(a.workerTabId).catch(() => {});
      workerTabs.delete(a.workerTabId);
    }
    a.ownTab = false; a.workerTabId = null;
  }
  // 插件开的工作标签被用户切到前台（手动接着用）后，就算用户的网页了：去掉 bamWorker 标记，以后的自动清理不会再关它。
  // 账号正在跑任务时不去标记，任务结束 release() 时如果用户还在看也不会关。
  async function unmark(tabId) {
    if (api.sessions && api.sessions.removeTabValue) await api.sessions.removeTabValue(tabId, 'bamWorker').catch(() => {});
    workerTabs.delete(tabId);
  }
  if (api.tabs && api.tabs.onActivated) api.tabs.onActivated.addListener(async ({ tabId }) => {
    try {
      if (!api.sessions || !api.sessions.getTabValue) return;
      if (!(await api.sessions.getTabValue(tabId, 'bamWorker').catch(() => null))) return;
      const owner = Object.values(accounts).find(a => a.workerTabId === tabId);
      if (owner && owner.busy) return;
      if (root.BAMRhBusyTab && root.BAMRhBusyTab(tabId)) return;
      await unmark(tabId);
      if (owner) { owner.ownTab = false; owner.workerTabId = null; saveAccounts().catch(() => {}); }
    } catch (_) {}
  });

  if (api.tabs && api.tabs.onRemoved && api.tabs.onRemoved.addListener) {
    api.tabs.onRemoved.addListener(tabId => { workerTabs.delete(tabId); navState.delete(tabId); });
  }

  // ---- Running one task on one account ----
  async function work(task, id, lease = null) {
    const a = accounts[id];
    let activeLease = lease;
    if (!activeLease && typeof root.BAMGlobalScheduler?.tryAcquire === 'function') {
      const acq = root.BAMGlobalScheduler.tryAcquire({
        platformId: 'flow',
        containerId: id,
        emailKey: getAccountEmail(id),
        taskId: task.id,
        kind: 'task',
        bypassStagger: isGlobalLaunchGateBypassed()
      });
      if (!acq || !acq.ok) return;
      activeLease = acq.lease;
    }
    let leaseHb = null;
    let result = null, slotReleased = false, creditsApplied = false, projectReused = false;
    try {
      leaseHb = activeLease ? setInterval(() => {
        root.BAMGlobalScheduler?.renew?.(activeLease.leaseId);
      }, 45000) : null;
      if (leaseHb && typeof leaseHb.unref === 'function') leaseHb.unref();
      a.busy = true; a.lastUsed = now(); active.set(task.id, id); workJobs.add(task.id);
      await update(task, { status: 'running', startedAt: task.clicked ? (task.startedAt || now()) : now(), stage: '打开账号工作窗口', account: id, accountName: a.name }, `分配给 ${a.name}`);
      const rawImgIds = [task.imageId, task.endImageId, task.image3Id, task.image4Id].filter(Boolean).slice(0, 4);
      const normFn = root.BAMPlatforms?.flow?.normalize || (x => x);
      const taskSettings = normFn({ ...(task.settings || {}), ...(rawImgIds.length >= 3 ? { footage: '素材' } : {}), imageCount: rawImgIds.length || 1 });
      if (/^Omni\s*1\.1\b|^abra$/i.test(String(taskSettings.model || '').trim())) {
        taskSettings.model = 'Omni 1.2 Flash';
        lg('info', 'model', a, task, 'Omni 1.1 Flash 已在 Flow 官方下线，自动平滑切换为 Omni 1.2 Flash');
      }
      try {
        let tab;
        try {
          tab = await within(workerTab(id, true), 60000, '打开账号标签');
          if (activeLease && tab?.id != null) {
            root.BAMGlobalScheduler?.attachTab?.(activeLease.leaseId, tab.id, { releaseOnClose: false });
          }
          // The account is open anyway: read the real credits and correct the ledger.
          ({ tab } = await within(checkAccount(id, tab), 75000, '检查账号状态'));
          if (activeLease && tab?.id != null) {
            root.BAMGlobalScheduler?.attachTab?.(activeLease.leaseId, tab.id, { releaseOnClose: false });
          }
        } catch (e) {
          throw Object.assign(e, { requeue: true, free: true });
        }
        if (['unusual', 'signedOut', 'noAccess', 'attention'].includes(a.status)) throw Object.assign(Error(a.note), { requeue: true, free: true });
        const need = estCost(taskSettings);
        if (a.credits != null && need != null && a.credits < need) {
          throw Object.assign(Error(`点数不足（实际 ${a.credits} < ${need}），换账号`), { requeue: true, free: true });
        }
        try { const prep = await within(reuseOrFreshProject(id, tab, task), 120000, '打开并准备 Flow 项目'); tab = prep.tab; projectReused = prep.reused; a.failStreak = 0; }
        catch (e) {
          // e.g. a Google account notice page: needs a person once; skip this account until then.
          if (e.onboarding) Object.assign(a, { status: 'attention', note: ONBOARD_NOTE, checkedAt: now() + 365 * 86400000 });
          else if (UNUSABLE.test(String(e.message))) Object.assign(a, { status: 'noAccess', enabled: false, note: UNUSABLE_NOTE });
          // Not clearly unusable: don't mark the account as failed. Skip it for 30 minutes, then it is
          // a normal account again (a page that was only slow to load works next time).
          // A page that was only slow must not take the account out for long: 3 → 10 → 30 minutes for repeated failures.
          else {
            a.failStreak = (a.failStreak || 0) + 1;
            const mins = a.failStreak === 1 ? 3 : a.failStreak === 2 ? 10 : 30;
            Object.assign(a, { status: 'unusual', unusualUntil: now() + mins * 60000, note: `这次没进入 Flow 项目（第 ${a.failStreak} 次），暂停 ${mins} 分钟（${new Date(now() + mins * 60000).toTimeString().slice(0, 5)} 恢复）` });
          }
          await saveAccounts();
          lg('error', 'project', { id, name: a.name, lastUrl: (tab && tab.url) || a.lastUrl }, task, '进入 Flow 项目失败：' + (e.message || e), `账号状态变为：${a.status}`);
          throw Object.assign(e, { requeue: true, free: true });
        }
        const toBase64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
        const images = [];
        for (let idx = 0; idx < rawImgIds.length; idx++) {
          const im = await DB.getImage(rawImgIds[idx]);
          if (!im) throw Error(`图${idx + 1}图片丢失`);
          assertValidMediaBlob(im.blob, `图${idx + 1}`);
          const b64 = await toBase64(im.blob);
          assertValidMediaBlob(b64, `图${idx + 1}`);
          const ext = (im.name.match(/\.[^.]+$/) || ['.png'])[0];
          const upNonce = Math.random().toString(36).slice(2, 6);
          const suffix = `-s${idx + 1}-${task.id.slice(-6)}-${upNonce}`;
          images.push({ name: `${task.imageStem}${suffix}${ext}`, type: im.type, base64: b64 });
        }
        const filename = fileOf(task);
        // Always set deterministic filename & task.file BEFORE cloudDeliver so GDrive never saves as ${task.id}.mp4
        task.filename = filename;
        if (!task.file) task.file = filename;
        const effDeliveryMode = resolveDeliveryMode(task.deliveryMode);
        const wantCloud = hasCloudDeliver(deps.cloudDeliver) && Boolean(
          effDeliveryMode === 'cloud' || effDeliveryMode === 'both' || task.remoteOwned || task.uploadToDrive || task.autoSendToReview
        );
        let lastCloudRes = null;
        const cloudHook = wantCloud
          ? (async (url, extra) => {
              const cr = await invokeCloudDeliver(deps.cloudDeliver, { ...task, deliveryMode: effDeliveryMode, platform: 'flow', filename, file: task.file || filename }, url, extra);
              if (cr && typeof cr === 'object') lastCloudRes = cr;
              return cr;
            })
          : null;
        const recordCost = async val => {
          const ck = costKey(taskSettings);
          if (!(ck in BUILTIN_COSTS) && isSaneFlowCost(taskSettings, val)) { costs[ck] = Number(val); await DB.set('costs', costs); }
        };
        const releaseSlotOnDownload = async (dlInfo = {}) => {
          const { cost: dlCost, mediaId: dlMediaId, url: dlUrl } = dlInfo || {};
          if (dlMediaId) { task.mediaId = dlMediaId; task.remoteId = task.remoteId || dlMediaId; }
          if (dlUrl && /^https:\/\//i.test(dlUrl)) { task.mediaUrl = dlUrl; task.videoUrl = dlUrl; }
          if (slotReleased) return;
          slotReleased = true;
          await recordCost(dlCost);
          if (dlCost != null && !creditsApplied) { creditsApplied = true; a.credits = Math.max(0, ledger(a) - dlCost); }
          downloadingTasks.add(task.id);
          await release(a).catch(() => {});
          a.busy = false;
          active.delete(task.id);
          await saveAccounts().catch(() => {});
          if (leaseHb) { clearInterval(leaseHb); leaseHb = null; }
          if (activeLease) { root.BAMGlobalScheduler?.release?.(activeLease.leaseId); activeLease = null; }
          notify();
          wakeAllSchedulers();
        };
        const exactModelCost = taskSettings.model === 'Omni 1.1 Flash' || /^Veo/i.test(taskSettings.model || '');
        const strictMaxCost = need ? (/^Veo/i.test(taskSettings.model || '') ? Math.max(need, 10) : (exactModelCost ? need : need + 4)) : 0;
        result = await runner.runJob({ tabId: tab.id, cookieStoreId: id, settings: taskSettings, prompt: task.prompt,
          image: images[0] || null, endImage: images[1] || null, extraImages: images.slice(2), images, maxCost: strictMaxCost, cost: need, filename, cloudDeliver: cloudHook, onDownloadReady: releaseSlotOnDownload, stop: () => pauseReq.has(task.id) || stopReq.has(task.id) || removeReq.has(task.id), abort: () => stopReq.has(task.id) || removeReq.has(task.id) },
          (text, patch = {}) => {
            if (patch.stage === '下载中') patch.status = 'downloading';
            else if (patch.stage === '生成中' && task.status === 'downloading' && !slotReleased) patch.status = 'running';
            if ((/^准备完成|^已点击生成|^提交中/.test(String(text || '')) || patch.stage === '生成中' || patch.clicked) && !task.submittedAt) {
              patch.submittedAt = now();
            }
            if (patch.stage === '生成中' && !task.clicked) { patch.clicked = true; patch.projectUrl = a.projectUrl; a.lastSubmitAt = now(); a.submits = [...recentSubmits(a), now()]; saveAccounts(); }
            if (patch.mediaId && !task.remoteId) patch.remoteId = patch.mediaId;
            update(task, patch, text);
          });
        if (result && lastCloudRes) {
          if (!result.cloudVideoUrl && lastCloudRes.cloudVideoUrl) result.cloudVideoUrl = lastCloudRes.cloudVideoUrl;
          if (!result.driveViewUrl && lastCloudRes.driveViewUrl) result.driveViewUrl = lastCloudRes.driveViewUrl;
          if (lastCloudRes.handled || lastCloudRes.ok) result._cloudDelivered = true;
          if (lastCloudRes.error) result._cloudError = lastCloudRes.error;
        }
        if (result) result._effDeliveryMode = effDeliveryMode;
      } catch (e) {
        result = { clicked: false, ok: false, stage: e.requeue ? 'setup' : (e.stage || 'setup'), error: String(e && e.message || e), requeue: e.requeue, free: e.free, stack: e && e.requeue ? '' : String(e && e.stack || '').split('\n').slice(0, 3).join(' < ') };
      }
      if ((projectReused && !result.ok) || result.project404) {
        a.projectUrl = null;
        a.projectUseCount = 0;
        a.projectDay = null;
        a.projectBatchId = null;
        await saveAccounts();
      }
      // The "shape AI tools" window covers the page: this account needs a person once. Skip it (no retry loop) and hand the task on.
      if (result.needsHuman) { Object.assign(a, { status: 'attention', note: result.human === 'rights' ? RIGHTS_NOTE : ONBOARD_NOTE, checkedAt: now() + 365 * 86400000 }); result.requeue = true; result.free = true; await saveAccounts(); }
      else if (!result.ok && !result.clicked && !result.unusual && result.error && a.status === 'ok') { a.note = '上次未提交：' + humanizeTabErr(result.error); }
      else if (result.clicked && /^(上次未提交：|Missing host permission|页面未加载就绪)/i.test(a.note || '')) { a.note = ''; }
      // Not submitted and not a known page problem: record what the page looked like (address, windows on top, buttons), so the real cause can be read from the log.
      let snap = null;
      if (!result.ok && !result.clicked && !result.needsHuman && a.workerTabId != null && !isHostPermErr(result.error) && !/页面未加载就绪/.test(result.error || '')) snap = await runner.inject(a.workerTabId, 'snapshot').catch(() => null);
      if (!result.ok) lg(result.unusual ? 'warn' : 'error', result.stage || 'setup', snap && snap.url ? { ...a, lastUrl: snap.url } : a, task, '本次失败：' + (result.error || '未知'),
        `已点击生成：${result.clicked ? '是' : '否'}${snap ? '；页面：' + JSON.stringify(snap).slice(0, 500) : ''}${result.detail ? '；详情：' + JSON.stringify(result.detail).slice(0, 400) : ''}${result.stack ? '；' + result.stack : ''}`);
      if (!creditsApplied && result.clicked && result.cost > 0) {
        const ck = costKey(taskSettings);
        if (!(ck in BUILTIN_COSTS) && isSaneFlowCost(taskSettings, result.cost)) { costs[ck] = Number(result.cost); await DB.set('costs', costs); }
      }
      if (!creditsApplied && result.clicked && !result.rejected && !result.refunded && result.cost != null) {
        creditsApplied = true;
        a.credits = Math.max(0, ledger(a) - result.cost);
        if (slotReleased) await saveAccounts();
      }
      const keptGenIds = result.genIds || task.genIds || null;
      // 暂停 / 删除 by the person while it was working (also after it was submitted).
      if (removeReq.has(task.id) || stopReq.has(task.id)) {
        const submitted = !!result.clicked || !!task.clicked;
        const keep = submitted
          ? { clicked: true, account: id, accountName: a.name, projectUrl: task.projectUrl || a.projectUrl || null, mediaId: result.mediaId || task.mediaId || null, genIds: keptGenIds, cost: result.cost ?? task.cost }
          : { clicked: false, startedAt: null, account: null, accountName: '' };
        if (await honourStop(task, keep)) return;
      }
      // Paused by the person (before it was submitted): keep it out of the queue until 继续.
      if (pauseReq.has(task.id) && !result.clicked) {
        pauseReq.delete(task.id);
        await update(task, { status: 'paused', submittedAt: 0, startedAt: null, stage: '已暂停', account: null, accountName: '', error: '' }, '已暂停（未提交，没扣点数）');
        return;
      }
      const errClass = result.errorClass || '';
      const hasRefImages = Boolean(
        rawImgIds.length > 0 ||
        (Array.isArray(task.imageIds) && task.imageIds.length > 0) ||
        (Array.isArray(task.images) && task.images.length > 0) ||
        task.firstFrame ||
        task.lastFrame
      );
      const diagnoseFlowPolicy = (res, explicitFlag = false) => {
        const input = {
          platform: 'flow',
          code: res?.code || '',
          errorCode: res?.errorCode || '',
          failureCode: res?.failureCode || '',
          policyCode: res?.policyCode || '',
          errorCategory: res?.errorCategory || '',
          errorClass: res?.errorClass || '',
          policy: res?.policy === true,
          explicitPolicy: explicitFlag || res?.explicitPolicy === true || res?.errorClass === 'policy',
          error: res?.error || '',
          rawReason: [res?.diag, res?.rawReason, res?.error].filter(Boolean).join(' '),
          hasRefImages
        };
        if (root.BAMPolicyGuard?.diagnosePolicyBlock) {
          const diag = root.BAMPolicyGuard.diagnosePolicyBlock(input);
          if (diag && diag.isPolicyBlock) return diag;
        }
        if (explicitFlag || input.explicitPolicy || input.policy) {
          return {
            isPolicyBlock: true,
            policyKind: 'prompt_safety',
            badgeLabel: '敏感内容审核拦截',
            accountPenalty: false,
            allowAccountFailover: false,
            pointsCharged: false,
            canRetryDropImages: false,
            remediationHint: '触发平台敏感内容安全审核拦截（未伤账号、不扣配额）。请点击「改词重投」，软化暴力、敏感或受限词汇后再试。'
          };
        }
        return { isPolicyBlock: false };
      };
      // Structured policy rejection: mark clear policy error with policyCode/diag; NEVER retry on another account and NEVER increment risk breaker.
      if (!result.ok && errClass === 'policy') {
        const diag = diagnoseFlowPolicy(result, true);
        const policyDetail = [result.policyCode, result.diag].filter(Boolean).join(' | ');
        const cleanReason = String(result.error || '').replace(/^生成失败：\s*/, '').replace(/\s*(refresh|undo|delete_forever).*$/, '').slice(0, 180);
        const detailSuffix = policyDetail && !cleanReason.includes(policyDetail.slice(0, 32)) ? ` [${policyDetail.slice(0, 140)}]` : '';
        const errMsg = `内容被 Flow 拒绝（政策），不会自动重试，请换图或改生成词：${cleanReason}${detailSuffix}`;
        await update(task, {
          status: 'failed',
          stage: result.abortedMidGen ? '失败（云端拦截撤回）' : '失败（内容政策）',
          clicked: !!result.clicked,
          mediaId: result.mediaId || null,
          genIds: keptGenIds,
          cost: (result.refunded || result.rejected) ? 0 : result.cost,
          policy: true,
          policyBlocked: true,
          policyKind: diag.policyKind,
          policyBadge: diag.badgeLabel,
          remediationHint: diag.remediationHint,
          canRetryDropImages: !!diag.canRetryDropImages,
          pointsCharged: false,
          retryableByAi: false,
          errorClass: 'policy',
          error: errMsg
        }, '内容被 Flow 政策拦截，不自动重试：' + (policyDetail || cleanReason));
        return;
      }
      // Flow refused this account ("unusual activity"): rest the account, give the task to another one.
      if (errClass === 'unusual' || result.unusual) {
        restUnusual(a, 'Flow 拒绝生成（异常活动）', id);
        const unusualAccounts = [...new Set([...(task.unusualAccounts || []), id])];
        if (unusualAccounts.length >= 2) {
          const stopMsg = '连续 2 个不同账号触发异常/拒单，疑似提示词触发风控，已止损暂停以保护其余账号';
          await update(task, { status: 'failed', stage: '失败（风控止损）', clicked: false, mediaId: null, genIds: null, account: null, accountName: '', unusualAccounts, errorClass: 'unusual', error: stopMsg }, stopMsg);
          return;
        }
        await update(task, { status: 'queued', startedAt: null, stage: '换账号重新排队：' + a.name + ' 被 Flow 拒绝（异常活动）', clicked: false, mediaId: null, genIds: null, account: null, accountName: '', unusualAccounts, avoid: [...new Set([...(task.avoid || []), id])] }, result.error + '，换账号');
        return;
      }
      // Structured quota / insufficient credits: mark account depleted and rotate task to next account (never increment risk breaker).
      if (!result.ok && (errClass === 'quota' || result.quota)) {
        Object.assign(a, { credits: 0, verified: true, note: '点数不足（Flow 返回配额/点数耗尽）' });
        await saveAccounts();
        const nextAttempts = (task.attempts || 0) + 1;
        if (nextAttempts < (settings.maxAttempts || MAX_PREP_ATTEMPTS)) {
          await update(task, {
            status: 'queued',
            startedAt: null,
            stage: '换账号重新排队：' + a.name + ' 点数/配额不足',
            clicked: false,
            attempts: nextAttempts,
            mediaId: null,
            genIds: null,
            url: null,
            unknown: false,
            cost: 0,
            error: '',
            avoid: [...new Set([...(task.avoid || []), id])],
            account: null,
            accountName: ''
          }, `${a.name} 点数/配额不足，换账号重试：${result.error || 'RESOURCE_EXHAUSTED'}`);
        } else {
          await update(task, {
            status: 'failed',
            stage: '失败（点数/配额不足）',
            clicked: false,
            mediaId: null,
            genIds: null,
            cost: 0,
            errorClass: 'quota',
            error: '多个账号点数/配额不足：' + (result.error || 'RESOURCE_EXHAUSTED')
          }, '多次因点数/配额不足失败：' + (result.error || 'RESOURCE_EXHAUSTED'));
        }
        return;
      }
      const freeRetries = (task.freeRetries || 0) + (result.free && !result.clicked ? 1 : 0);
      const attempts = (task.attempts || 0) + (result.clicked ? 0 : 1);
      // Flow 按内容政策明确拒绝（如知名人士/RAI/POLICY）：换账号重试也一样会被拒且容易触发异常活动，不自动重试。
      // 但若仅是生成中途进度图块消失且 as29s 未返回明确政策拦截码（result.abortedMidGen && !result.policy），
      // 先允许自动换号重试 1 次（防止 Omni 1.2 Flash 16% 空窗期或单号偶发撤回误杀），第 2 次仍消失再停止。
      const explicitPolicyErr = /违反.{0,24}(?:政策|准则|条款|规定|安全)|内容政策|安全策略|安全准则|知名人士|POLICY_VIOLATION|RAI_(?:FILTER|BLOCKED)|SAFETY_REASON|UNSAFE_GENERATION|public figure|prominent (people|person)|celebrit/i.test(result.error || '');
      const unconfirmedAbortedMidGen = Boolean(result.clicked && !result.ok && result.abortedMidGen && !result.policy && !explicitPolicyErr);
      if (unconfirmedAbortedMidGen && (task.abortedRetries || 0) < 1) {
        await update(task, {
          status: 'queued',
          startedAt: null,
          stage: '生成中途图块消失（无明确政策码），自动换号重试 1 次',
          clicked: false,
          abortedRetries: (task.abortedRetries || 0) + 1,
          mediaId: null,
          genIds: null,
          url: null,
          unknown: false,
          cost: 0,
          error: '',
          avoid: [...new Set([...(task.avoid || []), id])],
          account: null,
          accountName: ''
        }, `进度图块消失且无明确政策拦截码，自动换号重试 1 次：${result.diag || result.error || ''}`);
        return;
      }
      const prePolicyDiag = (!result.ok && !result.abortedMidGen) ? diagnoseFlowPolicy(result, false) : { isPolicyBlock: false };
      const policy = !result.ok && (
        (result.clicked && (result.policy || result.abortedMidGen || explicitPolicyErr)) ||
        result.policy ||
        explicitPolicyErr ||
        prePolicyDiag.isPolicyBlock
      );
      if (policy) {
        const diag = prePolicyDiag.isPolicyBlock ? prePolicyDiag : diagnoseFlowPolicy(result, true);
        const cleanReason = String(result.error || '').replace(/^生成失败：\s*/, '').replace(/\s*(refresh|undo|delete_forever).*$/, '').slice(0, 180);
        const stageText = result.abortedMidGen ? '失败（云端拦截撤回）' : '失败';
        const errMsg = result.abortedMidGen
          ? `${cleanReason}（已确认或重试后仍被撤回，请调整提示词或参考图）`
          : `内容被 Flow 拒绝（政策），不会自动重试，请换图或改生成词：${cleanReason}`;
        await update(task, {
          status: 'failed',
          stage: stageText,
          clicked: !!result.clicked,
          mediaId: result.mediaId || null,
          genIds: keptGenIds,
          cost: (result.refunded || result.rejected || !result.clicked) ? 0 : result.cost,
          policy: true,
          policyBlocked: true,
          policyKind: diag.policyKind,
          policyBadge: diag.badgeLabel,
          remediationHint: diag.remediationHint,
          canRetryDropImages: !!diag.canRetryDropImages,
          pointsCharged: false,
          retryableByAi: false,
          errorClass: 'policy',
          error: errMsg
        }, '内容被 Flow 政策/云端安全策略拦截，不自动重试');
      }
      else if (result.rejected) {
        const isRateOrTransient = /429|RESOURCE_EXHAUSTED|RATE_LIMIT|TOO_MANY_REQUESTS|500|502|503|504|INTERNAL|UNAVAILABLE|频繁|限流|配额|quota/i.test(result.error || '');
        if (isRateOrTransient) {
          a.lastSubmitAt = now() + 60000;
          await saveAccounts();
        }
        const nextAttempts = (task.attempts || 0) + 1;
        if (isRateOrTransient && nextAttempts < (settings.maxAttempts || MAX_PREP_ATTEMPTS)) {
          await update(task, { status: 'queued', startedAt: null, stage: '被限流拒绝，换账号重试：' + result.error, clicked: false, attempts: nextAttempts,
            genIds: null, url: null, unknown: false, error: '', avoid: [...new Set([...(task.avoid || []), id])], account: null, accountName: '' }, '生成请求被限流拒绝（未扣点数），换账号重试：' + result.error);
        } else {
          await update(task, { status: 'failed', stage: '失败', clicked: false, mediaId: null, genIds: null, cost: 0, error: result.error }, '生成请求被 Flow 拒绝（未扣点数）：' + result.error);
        }
      }
      else if (result.ok) {
        const localFile = String(result.file || '').trim();
        const cloudUrl = result.cloudVideoUrl || '';
        const driveView = result.driveViewUrl || '';
        const cloudSucceeded = Boolean(cloudUrl || driveView || result._cloudDelivered || result.cloudOnly);
        if (!result.cloudOnly && result.bytes !== undefined && Number(result.bytes) <= 0) {
          await update(task, { status: 'failed', stage: '交付校验失败', clicked: true, error: '下载的视频大小为 0 B，拒绝标记完成' }, '下载视频 0 B');
        } else if (result._effDeliveryMode === 'cloud' && hasCloudDeliver(deps.cloudDeliver) && !cloudSucceeded) {
          await update(task, { status: 'failed', stage: '云端投递失败', clicked: true, error: result._cloudError || '仅云端模式下云端上传失败，未标记完成' }, '云端投递失败');
        } else if (!result.cloudOnly && !localFile && !cloudSucceeded) {
          await update(task, { status: 'failed', stage: '交付失败', clicked: true, error: '本地与云端均未产生有效输出，未标记完成' }, '交付失败');
        } else {
          await update(task, {
            status: 'done',
            stage: '完成',
            clicked: true,
            mediaId: result.mediaId || task.mediaId || null,
            remoteId: result.mediaId || task.remoteId || task.mediaId || null,
            file: localFile,
            cloudOnly: !!result.cloudOnly,
            cloudVideoUrl: cloudUrl,
            driveViewUrl: driveView,
            videoUrl: result.url || null,
            mediaUrl: result.url || task.mediaUrl || null,
            cost: result.cost,
            error: ''
          }, result.cloudOnly ? '已云端直达网盘/云端 AI' : ('已下载 ' + localFile));
          if (++doneSinceTrim >= 25) {
            doneSinceTrim = 0;
            autoTrimDoneTasks().catch(() => {});
          }
        }
      }
      // Submitted and its video is known but the download did not finish: keep trying to download it.
      else if (result.clicked && result.mediaId) await update(task, { status: 'resume', stage: '下载未完成，自动重试下载', clicked: true, mediaId: result.mediaId, genIds: keptGenIds, cost: result.cost }, '下载未完成，自动重试：' + result.error);
      // Submitted, no video ID, and Flow did not show a failure (e.g. the generate request was not
      // recognised): the video is very likely in this project. Look for it there (resume) instead of
      // generating again on another account, which spends the credits a second time.
      else if (result.clicked && !result.mediaId && !/^生成失败/.test(result.error || '')) {
        const pUrl = task.projectUrl || a.projectUrl || null;
        await update(task, { status: 'resume', stage: '已提交，没拿到视频编号：到原项目里查找', clicked: true, genIds: keptGenIds, cost: result.cost, account: id, accountName: a.name, projectUrl: pUrl,
          error: '', unknown: false, resumeErrors: 0, scanTries: 0, resumeGaveUp: false, resumeAfter: now() + 30000,
          submissionHistory: [...(task.submissionHistory || []), { account: id, accountName: a.name, projectUrl: pUrl, submittedAt: now() }] }, '已提交但没拿到视频编号，改为到原项目里查找（不重新生成）：' + result.error);
      }
      // Submitted and Flow showed a failure: generate again automatically, once.
      else if (result.clicked && (task.regens || 0) < MAX_REGENS && !result.mediaId) await update(task, { status: 'queued', stage: '自动重试：' + result.error, clicked: false, regens: (task.regens || 0) + 1,
        genIds: null, url: null, unknown: false, error: '', avoid: [...new Set([...(task.avoid || []), id])], account: null, accountName: '' }, '已提交但失败，自动换账号重新生成：' + result.error);
      else if (result.clicked) await update(task, { status: 'failed', stage: '失败', clicked: true, mediaId: result.mediaId || null, genIds: keptGenIds, url: result.url || null, cost: result.cost, unknown: !!result.unknown, error: result.error }, result.error);
      // Discontinued model fast-fail: menu opened with explicit model list and requested model is missing -> do not loop across accounts.
      else if (!result.clicked && /模型\s+(.+?)[：:]\s*未能选中.*菜单里有[：:]\s*([^）)]+)/.test(result.error || '') && !/没打开|未打开/.test(result.error || '')) {
        await update(task, {
          status: 'failed',
          stage: '失败（模型已下线）',
          failureCode: 'unsupported_param',
          policy: true,
          attempts,
          error: 'Google Flow 线上菜单已下架该模型，请改用 Omni 1.2 Flash 或 Veo 3.1 - Lite：' + result.error
        }, result.error);
      }
      // Not submitted (nothing spent): retry automatically on another account, bounded by maxAttempts & MAX_FREE_REQUEUES.
      else if (attempts < (settings.maxAttempts || MAX_PREP_ATTEMPTS) && (!result.free || freeRetries <= MAX_FREE_REQUEUES)) {
        await update(task, {
          status: 'queued',
          startedAt: null,
          submittedAt: 0,
          stage: `自动重试（第 ${attempts + 1} 次）：` + result.error,
          attempts,
          freeRetries,
          avoid: [...new Set([...(task.avoid || []), id])],
          account: null,
          accountName: ''
        }, '未提交，自动换账号重试：' + result.error);
      }
      else await update(task, { status: 'failed', stage: '失败', attempts, freeRetries, error: '多次准备失败（未提交、未扣点数）：' + result.error }, result.error);
    } finally {
      if (removeReq.has(task.id)) await deleteTaskRecord(task.id).catch(() => {});
      pauseReq.delete(task.id);
      stopReq.delete(task.id);
      removeReq.delete(task.id);
      workJobs.delete(task.id);
      downloadingTasks.delete(task.id);
      if (!slotReleased) {
        await release(a).catch(() => {});
        a.busy = false;
        active.delete(task.id);
        await saveAccounts().catch(() => {});
        notify();
      }
      if (leaseHb) { clearInterval(leaseHb); leaseHb = null; }
      if (activeLease) { root.BAMGlobalScheduler?.release?.(activeLease.leaseId); activeLease = null; }
      wakeAllSchedulers();
    }
  }

  // Remove the hidden account tabs we opened once nothing is queued or running.
  // Worker tabs we opened but lost track of (a restart, a replaced tab): they carry the "bamWorker" mark.
  // Strictly protect any live workerTab, busy container, active task, login queue, flow-runner job, or RunningHub worker!
  function isProtectedWorkerTab(t) {
    if (!t || t.pinned || t.active || !t.cookieStoreId) return true;
    if (root.BAMGlobalScheduler?.isProtectedTab?.(t.id)) return true;
    const cid = t.cookieStoreId;
    if (root.BAMGlobalScheduler?.isContainerBusy?.(cid, getAccountEmail(cid))) return true;
    const a = accounts[cid];
    if (!a) return true;
    if (workerTabs.has(t.id) || a.busy || a.workerTabId === t.id) return true;
    for (const other of Object.values(accounts)) {
      if (other && other.workerTabId === t.id) return true;
    }
    if (loginQueue.running.has(cid)) return true;
    for (const busyCid of active.values()) if (busyCid === cid) return true;
    if (runner && typeof runner.busy === 'function' && runner.busy(t.id)) return true;
    if (root.BAMNbBusyTab && root.BAMNbBusyTab(t.id)) return true;
    if (root.BAMNbBusyAccounts && root.BAMNbBusyAccounts().includes(cid)) return true;
    if (root.BAMRhBusyTab && root.BAMRhBusyTab(t.id)) return true;
    if (root.BAMRhBusyAccounts && root.BAMRhBusyAccounts().includes(cid)) return true;
    if (root.BAMRhWorkingAccounts && root.BAMRhWorkingAccounts().includes(cid)) return true;
    if (root.BAMGptBusyTab && root.BAMGptBusyTab(t.id)) return true;
    if (root.BAMGptBusyAccounts) {
      const gptBusy = root.BAMGptBusyAccounts();
      if (gptBusy && (typeof gptBusy.has === 'function' ? gptBusy.has(cid) : Array.isArray(gptBusy) && gptBusy.includes(cid))) return true;
    }
    if (root.BAMDreaminaBusyTab && root.BAMDreaminaBusyTab(t.id)) return true;
    if (root.BAMDreaminaBusyAccounts) {
      const dmBusy = root.BAMDreaminaBusyAccounts();
      if (dmBusy && (typeof dmBusy.has === 'function' ? dmBusy.has(cid) : Array.isArray(dmBusy) && dmBusy.includes(cid))) return true;
    }
    if (root.BAMFlowPaidBusyTab && root.BAMFlowPaidBusyTab(t.id)) return true;
    if (root.BAMFlowPaidBusyAccounts && root.BAMFlowPaidBusyAccounts().includes(cid)) return true;
    if (root.BAMVidsBusyAccounts) {
      const vidsBusy = root.BAMVidsBusyAccounts();
      if (vidsBusy && (typeof vidsBusy.has === 'function' ? vidsBusy.has(cid) : Array.isArray(vidsBusy) && vidsBusy.includes(cid))) return true;
    }
    return false;
  }
  let lastSweep = 0;
  async function sweepMarkedTabs(force = false) {
    if (!force && now() - lastSweep < 15000) return;
    lastSweep = now();
    const tabs = await api.tabs.query({}).catch(() => []);
    let n = 0;
    for (const t of tabs) {
      if (isProtectedWorkerTab(t)) continue;
      const marked = api.sessions && api.sessions.getTabValue ? await api.sessions.getTabValue(t.id, 'bamWorker').catch(() => null) : null;
      if (!marked) continue;
      // Re-check live protection state AFTER async getTabValue / tabs.get to eliminate TOCTOU race with concurrent workerTab()!
      const fresh = api.tabs.get ? await api.tabs.get(t.id).catch(() => t) : t;
      if (!fresh || isProtectedWorkerTab(fresh)) continue;
      // 只关插件自己开的闲置标签（带 bamWorker 标记）。用户自己在账号里打开的网页与正在工作的标签一律不动。
      await api.tabs.remove(t.id).catch(() => {});
      workerTabs.delete(t.id);
      n++;
    }
    if (n) lg('info', 'background', null, null, `已关闭 ${n} 个已完成或闲置的后台账号标签`);
  }
  // Everything finished: close EVERY tab the task system opened, including accounts that need a person
  // ("去处理" opens the account again). The "image rights" window only shows up during an upload, so a closed tab cannot
  // show it any more: such an account goes back to normal; if the window comes again it is caught again (nothing is spent).
  async function closeIdleTabs() {
    let n = 0;
    for (const a of Object.values(accounts)) {
      if (a.busy || !a.ownTab || a.workerTabId == null) continue;
      await api.tabs.remove(a.workerTabId).catch(() => {});
      workerTabs.delete(a.workerTabId); a.ownTab = false; a.workerTabId = null; n++;
      if (a.status === 'attention' && a.note === RIGHTS_NOTE) Object.assign(a, { status: 'unknown', note: '', checkedAt: 0 });
    }
    await saveAccounts();
    if (n) lg('info', 'background', null, null, `任务全部结束，已关闭 ${n} 个账号标签页`);
  }
  // Queued tasks but no account to give them to: say WHY (throttled), so "nothing happens" is never a mystery.
  let lastIdle = 0;
  function idleReport(n, need) {
    if (now() - lastIdle < 120000) return; lastIdle = now();
    const why = {};
    for (const [id, a] of Object.entries(accounts)) {
      if (!isVisibleFlowAccount(id, a)) continue;
      const k = !a.enabled ? '未勾选' : a.busy ? '正在执行任务' : !paced(a) && a.status === 'ok' ? '两次生成之间休息' : a.status === 'signedOut' ? '未登录' : a.status === 'loginFailed' ? '登录失败' : a.status === 'attention' ? '需要处理' : a.status === 'noAccess' ? '不能用'
        : a.status === 'unusual' ? '暂停中' : (need != null && ledger(a) < need) ? '点数不足' : '可用';
      (why[k] = why[k] || []).push(a.name);
    }
    lg('warn', 'setup', null, null, `${n} 个任务排队中，但没有账号可接：` + Object.entries(why).map(([k, v]) => `${k} ${v.length}`).join('，'),
      Object.entries(why).filter(([k]) => ['需要处理', '暂停中', '未登录'].includes(k)).map(([k, v]) => `${k}：${v.slice(0, 8).join('、')}`).join('；'));
  }
  // Many Flow pages loading at once slow each other down on a weak connection: the slower the line, the fewer accounts start together.
  const cap = () => {
    const base = settings.network === 'slow' ? Math.max(2, Math.ceil(settings.concurrency * 0.6)) : settings.concurrency;
    const t = now();
    if (t < breakerOpenUntil) return 0;
    if (t < breakerRecoveryUntil) return Math.min(base, effectiveRecoveryCap());
    return base;
  };
  // Thin compatibility delegates to the single global scheduler (BAMGlobalScheduler).
  const registerBusyCounter = () => () => {};
  const globalBusyCount = () => {
    if (typeof root.BAMGlobalScheduler?.getGlobalBusyCount === 'function') {
      return root.BAMGlobalScheduler.getGlobalBusyCount();
    }
    return active.size + downloadingTasks.size;
  };
  const isGlobalLaunchGateBypassed = () => deps.startGapMinMs === 0 && deps.startGapMaxMs === 0;
  let localNextLaunchAt = 0;
  const rollLocalLaunchGapMs = () => {
    if (isGlobalLaunchGateBypassed()) return 0;
    const minOverride = Number(deps.startGapMinMs);
    const maxOverride = Number(deps.startGapMaxMs);
    if (Number.isFinite(minOverride) && Number.isFinite(maxOverride) && maxOverride >= minOverride) {
      return minOverride + Math.floor(Math.random() * (maxOverride - minOverride + 1));
    }
    const c = Math.max(1, Number(cap()) || 5);
    const [minMs, maxMs] = c <= 5 ? [2500, 5000] : c <= 10 ? [1600, 3200] : [1000, 2200];
    return minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
  };
  const canLaunchNow = () => {
    if (typeof root.BAMGlobalScheduler?.canLaunchNow === 'function') {
      return root.BAMGlobalScheduler.canLaunchNow();
    }
    if (isGlobalLaunchGateBypassed()) return true;
    return now() >= localNextLaunchAt;
  };
  const msUntilNextLaunch = () => {
    if (typeof root.BAMGlobalScheduler?.msUntilNextLaunch === 'function') {
      return root.BAMGlobalScheduler.msUntilNextLaunch();
    }
    if (isGlobalLaunchGateBypassed()) return 0;
    return Math.max(0, localNextLaunchAt - now());
  };
  const markLaunched = (platform = '') => {
    if (typeof root.BAMGlobalScheduler?.markLaunched === 'function') {
      root.BAMGlobalScheduler.markLaunched(platform);
      return;
    }
    if (!isGlobalLaunchGateBypassed()) {
      const t = now();
      localNextLaunchAt = Math.max(localNextLaunchAt, t) + rollLocalLaunchGapMs();
    }
  };
  let wakeListenerSeq = 0;
  function registerWake(fn) {
    if (typeof fn !== 'function') return () => {};
    const wid = 'shared_wake_' + (++wakeListenerSeq);
    const unreg = root.BAMGlobalScheduler?.registerWake?.(wid, fn);
    return typeof unreg === 'function' ? unreg : () => {};
  }
  let wakeTimer = null;
  function wakeAllSchedulers() {
    if (typeof root.BAMGlobalScheduler?.wakeAll === 'function') {
      root.BAMGlobalScheduler.wakeAll();
      return;
    }
    if (wakeTimer) return;
    wakeTimer = setTimeout(() => {
      wakeTimer = null;
      tick().catch(() => {});
    }, 150);
    if (wakeTimer && typeof wakeTimer.unref === 'function') wakeTimer.unref();
  }
  let tickAgain = false;
  let tickWakeTimer = null;
  function scheduleTickWakeup(delayMs) {
    const wait = Math.max(200, Math.min(30000, Number(delayMs) || 1000));
    if (tickWakeTimer) clearTimeout(tickWakeTimer);
    tickWakeTimer = setTimeout(() => {
      tickWakeTimer = null;
      tick().catch(() => {});
    }, wait);
    if (tickWakeTimer && typeof tickWakeTimer.unref === 'function') tickWakeTimer.unref();
  }
  const readAllTasksFast = () => (DB.allTasksView ? DB.allTasksView() : DB.allTasks());
  const slimViewCache = new WeakMap();
  function slimFlowTaskView(rawT) {
    if (!rawT || typeof rawT !== 'object') return rawT;
    let cached = slimViewCache.get(rawT);
    if (!cached) {
      const { log, ...t } = rawT;
      cached = { ...t, lastLog: (log || []).at(-1) || '' };
      slimViewCache.set(rawT, cached);
    }
    return cached;
  }

  function stopTickInterval() {
    if (tickInterval) { clearInterval(tickInterval); tickInterval = null; }
  }
  function ensureTickInterval() {
    if (tickInterval) return;
    tickInterval = setInterval(() => { tick().catch(() => {}); }, 4000);
    tickInterval?.unref?.();
  }
  function clearCooldownTimer() {
    if (cooldownTimer) { clearTimeout(cooldownTimer); cooldownTimer = null; }
  }
  function earliestCooldownMs(allTasks = []) {
    const t = now();
    let soonest = 0;
    const consider = ts => {
      if (ts && ts > t && (!soonest || ts < soonest)) soonest = ts;
    };
    if (breakerOpenUntil > t) consider(breakerOpenUntil);
    for (const [id, a] of Object.entries(accounts)) {
      if (!a || !a.enabled || !isVisibleFlowAccount(id, a)) continue;
      if (a.status === 'unusual' && a.unusualUntil && a.unusualUntil > t && a.unusualUntil - t <= 6 * 3600000) consider(a.unusualUntil);
      if (a.loginCooldownUntil && a.loginCooldownUntil > t) consider(a.loginCooldownUntil);
      if (a.lastSubmitAt && a.lastSubmitAt + ACCOUNT_GAP > t) consider(a.lastSubmitAt + ACCOUNT_GAP);
    }
    for (const tk of allTasks || []) {
      if (tk && tk.status === 'resume' && tk.resumeAfter && tk.resumeAfter > t) consider(tk.resumeAfter);
    }
    return soonest;
  }
  function scheduleCooldownWake(targetMs) {
    clearCooldownTimer();
    if (!targetMs) return;
    const delay = Math.max(100, targetMs - now() + 100);
    cooldownTimer = setTimeout(() => {
      cooldownTimer = null;
      tick().catch(() => {});
    }, delay);
    cooldownTimer?.unref?.();
  }

  async function tick() {
    if (ticking) { tickAgain = true; return; }
    ticking = true;
    try {
      await loaded;
      const all = await readAllTasksFast();
      const loginBusy = loginQueue.running.size > 0 || loginQueue.waiting.length > 0;
      const nbBusy = Boolean(root.BAMNbHasActiveOrQueued && root.BAMNbHasActiveOrQueued());
      if (active.size || loginBusy || downloadingTasks.size) hadFlowBusySinceBoot = true;
      if (hadFlowBusySinceBoot && !active.size && !loginBusy && !downloadingTasks.size && !nbBusy && !activeAccountOps.size) {
        hadFlowBusySinceBoot = false;
        let freedOrphans = 0;
        for (const [aid, acc] of Object.entries(accounts)) {
          const em = getAccountEmail(aid);
          if (acc && acc.busy && !loginQueue.running.has(aid) && !activeAccountOps.has(aid) &&
              !root.BAMGlobalScheduler?.isContainerBusy?.(aid, em) &&
              !root.BAMContainerCoordinator?.isBusyElsewhere?.(aid, em, 'flow')) {
            acc.busy = false;
            freedOrphans++;
          }
        }
        if (freedOrphans > 0) {
          lg('warn', 'background', null, null, `已自动释放 ${freedOrphans} 个残留忙锁账号`);
          await saveAccounts().catch(() => {});
          notify();
        }
      }
      const hasResume = all.some(t => t && t.status === 'resume');
      const hasQueued = all.some(t => t && t.status === 'queued');
      const idle = !active.size && !downloadingTasks.size && !loginBusy && !nbBusy && !hasQueued && !hasResume;
      if (idle && Object.values(accounts).some(a => a.ownTab && a.workerTabId != null)) await closeIdleTabs();
      if (idle) await sweepMarkedTabs();
      // Submitted tasks continue even when the queue is paused: their credits are already spent.
      for (const rawT of all.filter(x => x.status === 'resume' && !active.has(x.id))) {
        const resumeCap = isBreakerOpen() ? settings.concurrency : Math.max(1, cap());
        if (globalBusyCount() >= resumeCap) break;
        if (isRecycled(rawT.account)) continue;
        const a = accounts[rawT.account];
        if (!a) {
          const orphanT = (await DB.getTask(rawT.id)) || { ...rawT };
          if (deletedIds.has(orphanT.id) || orphanT.status !== 'resume') continue;
          await update(orphanT, { status: 'failed', stage: '失败：原账号容器已被删除', error: '原提交账号容器已被删除，无法回到原项目找回视频' }, '原账号容器已被删除，任务结束');
          continue;
        }
        if (a.busy || (rawT.resumeAfter && now() < rawT.resumeAfter)) continue;
        const t = await DB.getTask(rawT.id);
        // TOCTOU guard after async DB.getTask: re-check live status, deletion, active, pause
        if (!t || deletedIds.has(t.id) || t.status !== 'resume' || active.has(t.id) || workJobs.has(t.id) || pauseReq.has(t.id) || a.busy) continue;
        let resumeLease = null;
        if (typeof root.BAMGlobalScheduler?.tryAcquire === 'function') {
          const acq = root.BAMGlobalScheduler.tryAcquire({
            platformId: 'flow',
            containerId: rawT.account,
            emailKey: getAccountEmail(rawT.account),
            taskId: t.id,
            kind: 'task',
            bypassStagger: true
          });
          if (!acq || !acq.ok) {
            if (acq?.reason === 'global_cap') break;
            continue;
          }
          resumeLease = acq.lease;
        }
        resumeWork(t, resumeLease).catch(e => lg('error', 'resume', null, t, '继续任务未捕获错误：' + (e.message || e)));
        await sleep(500);
      }
      if (settings.running && !isBreakerOpen()) {
        const queued = all.filter(t => t.status === 'queued' && !active.has(t.id) && !downloadingTasks.has(t.id)).sort((a, b) => a.seq - b.seq);
        const noPickSeen = new Set();
        for (const rawTask of queued) {
          if (!settings.running || isBreakerOpen()) break;
          if (globalBusyCount() >= cap()) break;
          const need = estCost(rawTask.settings);
          if (!canLaunchNow()) {
            scheduleTickWakeup(msUntilNextLaunch() + 80);
            break;
          }
          const avoidList = rawTask.avoid || [];
          const missKey = `${need ?? ''}|${avoidList.join(',')}`;
          if (noPickSeen.has(missKey)) continue;
          const pick = pickAccount(need, avoidList);
          if (!pick) { noPickSeen.add(missKey); idleReport(queued.length, need); continue; }
          const task = await DB.getTask(rawTask.id);
          // TOCTOU guard after async DB.getTask: re-check running, status, deletion, active, pause
          if (!settings.running || isBreakerOpen() || globalBusyCount() >= cap()) break;
          if (!task || deletedIds.has(task.id) || task.status !== 'queued' || active.has(task.id) || workJobs.has(task.id) || pauseReq.has(task.id)) continue;
          if (isRecycled(pick[0]) || accounts[pick[0]]?.busy) continue;
          let taskLease = null;
          if (typeof root.BAMGlobalScheduler?.tryAcquire === 'function') {
            const acq = root.BAMGlobalScheduler.tryAcquire({
              platformId: 'flow',
              containerId: pick[0],
              emailKey: getAccountEmail(pick[0]),
              taskId: task.id,
              kind: 'task',
              bypassStagger: isGlobalLaunchGateBypassed()
            });
            if (!acq || !acq.ok) {
              if (acq?.reason === 'stagger_gate' && acq.retryAfterMs > 0) {
                scheduleTickWakeup(acq.retryAfterMs + 80);
                break;
              }
              if (acq?.reason === 'global_cap' || acq?.reason === 'breaker_open') break;
              continue;
            }
            taskLease = acq.lease;
          } else {
            markLaunched('flow');
          }
          work(task, pick[0], taskLease).catch(e => lg('error', 'background', accounts[pick[0]], task, '执行任务未捕获错误：' + (e.message || e), String(e && e.stack || '').split('\n').slice(0, 3).join(' < ')));
          await sleep(500);
        }
      }
      // Idle Zero-Timer Sleep: clear 4s interval when no active jobs; use single setTimeout only if tasks await cooldown expiry!
      const stillActive = active.size > 0 || downloadingTasks.size > 0 || loginQueue.running.size > 0;
      if (stillActive) {
        ensureTickInterval();
      } else {
        stopTickInterval();
        const needsCooldownWake = (settings.running && hasQueued) || hasResume;
        if (needsCooldownWake) {
          const soonest = earliestCooldownMs(all);
          if (soonest > now()) scheduleCooldownWake(soonest);
          else clearCooldownTimer();
        } else {
          clearCooldownTimer();
        }
      }
    } finally {
      ticking = false;
      if (tickAgain) { tickAgain = false; Promise.resolve().then(() => tick().catch(() => {})); }
    }
  }

  // ---- Messages from the task page ----
  async function collectProtectedFlowImageIds(remainingFlowTasks) {
    const keep = new Set();
    const add = v => { if (typeof v === 'string' && v) keep.add(v); };
    for (const x of (remainingFlowTasks || [])) {
      if (!x) continue;
      add(x.imageId); add(x.endImageId); add(x.image3Id); add(x.image4Id);
      if (Array.isArray(x.imageIds)) x.imageIds.forEach(add);
    }
    const [draftFlow, longTasks, rhAll, colabAll, dolaAll, nbAll, draftNb] = await Promise.all([
      DB.get ? DB.get('draft').catch(() => null) : null,
      DB.get ? DB.get('bamLongTasks').catch(() => null) : null,
      DB.allRhTasks ? DB.allRhTasks().catch(() => []) : [],
      DB.allColabTasks ? DB.allColabTasks().catch(() => []) : [],
      DB.allDolaTasks ? DB.allDolaTasks().catch(() => []) : [],
      DB.allNbTasks ? DB.allNbTasks().catch(() => []) : [],
      DB.get ? DB.get('draft_nanobanana').catch(() => null) : null
    ]);
    for (const draft of [draftFlow, draftNb]) if (draft && typeof draft === 'object') {
      if (draft.lib && typeof draft.lib === 'object') Object.values(draft.lib).forEach(add);
      if (draft.sigs && typeof draft.sigs === 'object') Object.values(draft.sigs).forEach(add);
      for (const p of (draft.products || [])) {
        for (const s of (p?.segments || p?.segs || [])) {
          if (s) { add(s.imageId); add(s.endImageId); add(s.image3Id); add(s.image4Id); }
        }
      }
      const redoList = Array.isArray(draft.redo) ? draft.redo : (draft.redo && typeof draft.redo === 'object' ? Object.values(draft.redo) : []);
      for (const s of redoList) {
        if (s) { add(s.imageId); add(s.endImageId); add(s.image3Id); add(s.image4Id); }
      }
    }
    for (const j of (longTasks?.jobs || [])) {
      for (const chunk of (j?.pendingChunks || j?.pendingBatches || [])) {
        const items = Array.isArray(chunk) ? chunk : (chunk?.items || []);
        for (const it of items) {
          if (it) { add(it.imageId); if (Array.isArray(it.imageIds)) it.imageIds.forEach(add); }
        }
      }
    }
    for (const list of [rhAll, colabAll, dolaAll, nbAll]) {
      for (const ot of (list || [])) {
        if (!ot) continue;
        add(ot.imageId);
        if (Array.isArray(ot.imageIds)) ot.imageIds.forEach(add);
        if (Array.isArray(ot.assets)) ot.assets.forEach(a => a && add(a.imageId));
      }
    }
    return keep;
  }

  // Delete one task record and the images only it used.
  async function deleteTaskRecord(taskId) {
    const t = await DB.getTask(taskId); if (!t) return;
    deletedIds.add(t.id); setTimeout(() => deletedIds.delete(t.id), 10 * 60000);
    await DB.deleteTask(t.id);
    await DB.deleteImage('video:' + t.id).catch(() => {});
    const rest = await DB.allTasks();
    const usedIds = await collectProtectedFlowImageIds(rest);
    for (const imgId of [t.imageId, t.endImageId, t.image3Id, t.image4Id].filter(Boolean)) {
      if (!usedIds.has(imgId)) await DB.deleteImage(imgId).catch(() => {});
    }
    notify();
  }
  // Why queued tasks cannot start: counts per reason and when the first account comes back.
  function availability(tasks) {
    const queued = tasks.filter(t => t.status === 'queued');
    const need = Math.min(...queued.map(t => estCost(t.settings) || 7), Infinity);
    const entries = Object.entries(accounts).filter(([id, a]) => isVisibleFlowAccount(id, a));
    const enabled = entries.filter(([, a]) => a.enabled);
    let maxHealthyCredits = 0;
    let healthyCount = 0;
    for (const [, a] of enabled) {
      if (!['signedOut', 'unusual', 'attention', 'noAccess', 'loginFailed'].includes(a.status)) {
        healthyCount++;
        const c = ledger(a);
        if (c > maxHealthyCredits) maxHealthyCredits = c;
      }
    }
    const maxCap = Math.max(dailyCredits(), maxHealthyCredits);
    const overAccountCap = Boolean(isFinite(need) && healthyCount > 0 && need > maxCap);
    const out = { queued: queued.length, need: isFinite(need) ? need : null, maxCap, maxHealthyCredits, healthyCount, overAccountCap, enabled: enabled.length,
      ready: enabled.filter(([id, a]) => eligible(a, isFinite(need) ? need : null, id)).length, working: enabled.filter(([, a]) => a.busy).length,
      noCredits: 0, paused: 0, resting: 0, signedOut: 0, unusable: entries.filter(([, a]) => a.status === 'noAccess').length, nextAt: null };
    const times = [];
    for (const [, a] of enabled) {
      if (a.busy) continue;
      if (a.status === 'unusual') { out.paused++; if (a.unusualUntil) times.push(a.unusualUntil); }
      else if (a.status === 'signedOut' || a.status === 'attention' || a.status === 'loginFailed') out.signedOut++;
      else if (isFinite(need) && ledger(a) < need) { out.noCredits++; if (!overAccountCap && a.nextRefreshAt) times.push(a.nextRefreshAt); }
      else if (!paced(a)) { out.resting++; const r = recentSubmits(a); times.push(Math.max((a.lastSubmitAt || 0) + ACCOUNT_GAP, r.length >= ACCOUNT_PER_HOUR ? Math.min(...r) + 3600000 : 0)); }
    }
    out.nextAt = times.length ? Math.min(...times) : null;
    return out;
  }
  // ---- Auto-login addon (import accounts + auto-create containers + Google/Flow login queue) ----
  const loginQueue = { waiting: [], running: new Set(), done: 0, total: 0, cancelled: false, background: false };
  const LOGIN_SAME_IP_CAP = deps.loginSameIpCap ?? Infinity;
  const LOGIN_COOLDOWN_MS = deps.loginCooldownMs ?? 120000;
  function runningLoginsForProxy(key) {
    let count = 0;
    for (const rid of loginQueue.running) {
      const ra = accounts[rid];
      if (ra && proxyKey(ra) === key) count++;
    }
    return count;
  }

  async function loginOneAccount(id, lease = null) {
    if (isRecycled(id)) {
      if (lease) root.BAMGlobalScheduler?.release?.(lease.leaseId);
      return;
    }
    const a = accounts[id];
    if (!a || a.busy) {
      if (lease) root.BAMGlobalScheduler?.release?.(lease.leaseId);
      return;
    }
    let activeLease = lease;
    const leaseHb = activeLease ? setInterval(() => {
      root.BAMGlobalScheduler?.renew?.(activeLease.leaseId);
    }, 45000) : null;
    if (leaseHb && typeof leaseHb.unref === 'function') leaseHb.unref();
    const wasUnusable = a.status === 'noAccess';
    a.busy = true; a.note = '正在自动登录 Flow…'; notify();
    let tab = null;
    const ownedTabs = new Set();
    try {
      if (!root.BAMFlowLogin) throw Error('自动登录模块未加载');
      // Never two background tabs for one account: close this account's leftover worker/login tabs first.
      for (const t of await api.tabs.query({ cookieStoreId: id }).catch(() => [])) {
        if (t.pinned || t.active || workerTabs.has(t.id)) continue;
        if (api.sessions && api.sessions.getTabValue && await api.sessions.getTabValue(t.id, 'bamWorker').catch(() => null)) await api.tabs.remove(t.id).catch(() => {});
      }
      const windowId = await hostWindow();
      const [opener] = await api.tabs.query({ windowId, active: true }).catch(() => []);
      tab = await api.tabs.create({ windowId, url: FLOW_HOME, cookieStoreId: id, active: false, ...(opener ? { openerTabId: opener.id } : {}) });
      if (tab?.id != null) {
        ownedTabs.add(tab.id);
        if (activeLease) root.BAMGlobalScheduler?.attachTab?.(activeLease.leaseId, tab.id, { releaseOnClose: false });
      }
      a.ownTab = true; a.workerTabId = tab.id; workerTabs.add(tab.id);
      if (api.sessions && api.sessions.setTabValue) api.sessions.setTabValue(tab.id, 'bamWorker', '1').catch(() => {});
      if (!tab.hidden && !tab.active) await api.tabs.hide([tab.id]).catch(() => {});
      Promise.resolve(api.tabs.update?.(tab.id, { autoDiscardable: false })).catch(() => {});
      await saveAccounts();
      tab = await waitLoaded(tab.id);
      if (!tab) throw Error('登录标签页被关闭');
      if (tab.id != null) ownedTabs.add(tab.id);
      await sleep(1500);
      // Google often just answers slowly or a hidden page freezes once: a failed round that is not a clear 不能用 is retried
      // automatically (fresh page) up to 2 more times, so the person does not have to press 重新登录 by hand.
      const creds = await withSecrets(a, id);
      let res = null;
      for (let round = 1; round <= 3; round++) {
        try {
          res = await root.BAMFlowLogin.runFlowLogin(api, tab.id, creds, step => {
            a.note = (round > 1 ? `自动登录中（第 ${round} 次）：` : '自动登录中：') + step; notify();
          }, { allowNoCreds: true, leaseHeld: !!activeLease, platform: 'flow', containerId: id });
        } catch (e) {
          const m = String(e && e.message || e);
          if (/登录标签页被关闭|2FA 密钥|缺少邮箱或密码/.test(m)) throw e;
          res = { ok: false, manual: m };
        }
        const retryable = res && !res.ok && !res.unusable && !res.needCreds && res.manual && !/recaptcha|人机|没有保存|缺少邮箱或密码/.test(res.manual);
        if (!retryable || round === 3) break;
        lg('info', 'login', { id, name: a.name }, null, `第 ${round} 次没登录上（${String(res.manual).slice(0, 80)}），自动重新登录`);
        a.note = `自动重新登录（第 ${round + 1} 次）…`; notify();
        tab = await navigateTab(tab.id, FLOW_HOME, 2500).catch(() => null);
        if (!tab) throw Error('登录标签页被关闭');
        if (tab.id != null) ownedTabs.add(tab.id);
      }
      if (res && res.ok) {
        // Only count login as succeeded once real credits are read from Flow (retry up to 3 times, handling onboarding dialogs automatically).
        for (let attempt = 1; attempt <= 3; attempt++) {
          await sleep(2200);
          ({ tab } = await checkAccount(id, tab, { leaseHeld: true }));
          if (tab?.id != null) ownedTabs.add(tab.id);
          if (a.status === 'ok' && a.credits != null) break;
          if (a.status === 'noAccess') break;
          tab = (await navigateTab(tab.id, FLOW_HOME, 0).catch(() => null)) || tab;
          if (tab?.id != null) ownedTabs.add(tab.id);
        }
        if (a.status === 'ok') {
          a.everLoggedIn = true;
          if (wasUnusable) a.enabled = true; // 不能用的账号重新登录成功：恢复参与生成
          if (LOGIN_COOLDOWN_MS > 0) a.loginCooldownUntil = now() + LOGIN_COOLDOWN_MS;
          lg('info', 'login', { id, name: a.name }, null, `Flow 自动登录完成${a.credits != null ? '，已读取点数：' + a.credits : ''}`);
        } else if (a.status !== 'noAccess') {
          Object.assign(a, { status: 'loginFailed', note: '登录失败：进入 Flow 但没读到点数' + (a.note ? '（' + a.note + '）' : ''), loginFailedAt: now() });
          lg('warn', 'login', { id, name: a.name }, null, '标记为登录失败（不再自动重登）：' + a.note);
        }
      } else if (res && res.unusable) {
        Object.assign(a, { status: 'noAccess', enabled: false, note: res.unusable });
        lg('error', 'login', { id, name: a.name }, null, '账号不能用，已自动停用：' + res.unusable);
      } else if (res && res.manual) {
        Object.assign(a, { status: 'loginFailed', note: '登录失败：' + res.manual, loginFailedAt: now() });
        lg('warn', 'login', { id, name: a.name }, null, '标记为登录失败（不再自动重登）：' + res.manual);
      }
    } catch (e) {
      const msg = String(e && e.message || e);
      Object.assign(a, { status: 'loginFailed', note: /登录标签页被关闭/.test(msg) ? '登录中断：登录网页被关闭' : '登录失败：' + msg, loginFailedAt: now() });
      lg('error', 'login', { id, name: a.name }, null, '标记为登录失败（不再自动重登）：' + msg);
    } finally {
      if (a.status === 'ok') {
        try {
          const curTab = tab?.id != null ? await api.tabs.get(tab.id).catch(() => null) : null;
          const windowId = curTab?.windowId || tab?.windowId || await hostWindow();
          const cTabs = await api.tabs.query({ cookieStoreId: id }).catch(() => []);
          const byId = new Map(cTabs.map(ct => [ct.id, ct]));
          const markedWorkerTabs = new Set(ownedTabs);
          for (const ct of cTabs) {
            if (ct.pinned) continue;
            // A personal Flow project or Google settings tab is not an auxiliary login window.
            const googleTab = /^https:\/\/((?:accounts|myaccount|gds|flow)\.google\.com|labs\.google)\//i.test(ct.url || '');
            const loginPopup = /^https:\/\/(?:accounts\.google\.com\/(?:signin\/oauth|oauth\/popup)|flow\.google\.com\/popup)(?:[/?#]|$)/i.test(ct.url || '');
            if (!ct.active && googleTab && (ownedTabs.has(ct.openerTabId) || loginPopup)) {
              markedWorkerTabs.add(ct.id);
              continue;
            }
            if (api.sessions && api.sessions.getTabValue && await api.sessions.getTabValue(ct.id, 'bamWorker').catch(() => null)) {
              markedWorkerTabs.add(ct.id);
            }
          }
          const wasActive = (curTab && curTab.active) || cTabs.some(ct => ct.active && markedWorkerTabs.has(ct.id));
          if (wasActive) {
            const pinnedTabs = await api.tabs.query({ windowId, pinned: true }).catch(() => []);
            const consoleTab = pinnedTabs.find(t => /\/tasks\.html(\b|#|\?|$)/.test(t.url || '')) || pinnedTabs[0];
            if (consoleTab) await api.tabs.update(consoleTab.id, { active: true }).catch(() => {});
          }
          for (const tid of markedWorkerTabs) {
            const t = (await api.tabs.get(tid).catch(() => null)) || byId.get(tid) || (tab?.id === tid ? tab : null);
            if (t && !t.pinned) await api.tabs.remove(tid).catch(() => {});
            workerTabs.delete(tid);
          }
        } catch (_) {}
        for (const tid of ownedTabs) workerTabs.delete(tid);
        workerTabs.delete(tab?.id);
        a.ownTab = false; a.workerTabId = null;
      } else {
        await release(a).catch(() => {});
        for (const tid of ownedTabs) if (tid !== a.workerTabId) workerTabs.delete(tid);
      }
      if (leaseHb) clearInterval(leaseHb);
      if (activeLease) { root.BAMGlobalScheduler?.release?.(activeLease.leaseId); activeLease = null; }
      a.busy = false;
      await saveAccounts(); notify(); wakeAllSchedulers();
    }
  }

  let loginPumpWorkers = 0;
  function finishLoginQueueIfIdle() {
    if (!loginQueue.running.size && !loginQueue.waiting.length && loginPumpWorkers === 0) {
      loginQueue.total = 0; loginQueue.done = 0; loginQueue.cancelled = false;
      sweepMarkedTabs(true).catch(() => {});
      notify();
    }
  }
  function pumpLoginQueue() {
    if (loginQueue.cancelled || (loginQueue.background && !settings.running)) {
      finishLoginQueueIfIdle();
      return;
    }
    const maxWorkers = loginQueue.background
      ? BG_AUTO_RELOGIN_CAP
      : Math.max(1, getSchedulerSettings().loginConcurrency);
    while (!loginQueue.cancelled && !(loginQueue.background && !settings.running) && loginPumpWorkers < maxWorkers && loginQueue.waiting.length > 0) {
      loginPumpWorkers++;
      (async () => {
        const skippedBusyThisPass = new Set();
        try {
          while (!loginQueue.cancelled && loginQueue.waiting.length > 0) {
            let pickedId = null;
            const deferred = [];
            while (loginQueue.waiting.length > 0) {
              const wid = loginQueue.waiting.shift();
              const wa = accounts[wid];
              if (!wa || isRecycled(wid) || wa.busy || !hasAccountCreds(wid, wa)) {
                loginQueue.done++;
                continue;
              }
              if (skippedBusyThisPass.has(wid) ||
                  sharedPool.isContainerBusy(wid, getAccountEmail(wid)) ||
                  (Number.isFinite(LOGIN_SAME_IP_CAP) && runningLoginsForProxy(proxyKey(wa)) >= LOGIN_SAME_IP_CAP)) {
                deferred.push(wid);
                continue;
              }
              pickedId = wid;
              break;
            }
            if (deferred.length) loginQueue.waiting.push(...deferred);
            if (!pickedId) break;

            const id = pickedId;
            loginQueue.running.add(id);
            notify();
            let loginLease = null;
            try {
              const acq = await acquireSchedulerLease({
                platformId: 'flow',
                containerId: id,
                emailKey: getAccountEmail(id),
                taskId: `flow_login_${id}`,
                kind: 'login'
              }, {
                timeoutMs: 120000,
                shouldStop: () => loginQueue.cancelled || isRecycled(id)
              });
              if (!acq || !acq.ok) {
                loginQueue.running.delete(id);
                if (acq?.reason === 'container_busy' || acq?.reason === 'email_busy') {
                  skippedBusyThisPass.add(id);
                  if (!loginQueue.cancelled && !isRecycled(id)) loginQueue.waiting.push(id);
                  notify();
                  continue;
                }
                if (acq?.reason === 'aborted' || acq?.reason === 'cancelled' || loginQueue.cancelled) {
                  notify();
                  break;
                }
                if (!loginQueue.cancelled && !isRecycled(id)) loginQueue.waiting.unshift(id);
                notify();
                break;
              }
              loginLease = acq.lease || null;
              // Transfer lease ownership to loginOneAccount (single release in loginOneAccount's finally).
              const handedLease = loginLease;
              loginLease = null;
              await loginOneAccount(id, handedLease);
              skippedBusyThisPass.clear();
              loginQueue.done++;
            } catch (_) {
              if (loginLease) {
                root.BAMGlobalScheduler?.release?.(loginLease.leaseId);
                loginLease = null;
              }
              loginQueue.done++;
            } finally {
              loginQueue.running.delete(id);
              notify();
            }
          }
        } finally {
          loginPumpWorkers = Math.max(0, loginPumpWorkers - 1);
          finishLoginQueueIfIdle();
          if (!loginQueue.cancelled && loginQueue.waiting.length > 0 && loginPumpWorkers === 0) {
            // Re-check if any non-busy items remain after a worker exits
            const hasReady = loginQueue.waiting.some(wid => {
              const wa = accounts[wid];
              return wa && !isRecycled(wid) && !wa.busy && hasAccountCreds(wid, wa) && !sharedPool.isContainerBusy(wid, getAccountEmail(wid));
            });
            if (hasReady) pumpLoginQueue();
          }
        }
      })().catch(() => {});
    }
    finishLoginQueueIfIdle();
  }

  function enqueueLogins(ids, loginOpts = {}) {
    if (isVaultLocked()) throw Error('已锁定：请先在控制台输入主密码解锁密码库');
    const isBg = Boolean(loginOpts && loginOpts.background);
    if (isBg && !settings.running) return { queued: 0, total: loginQueue.total };
    const targetIds = Array.isArray(ids) && ids.length
      ? ids.filter(id => accounts[id] && !isRecycled(id) && hasAccountCreds(id, accounts[id]) && !accounts[id].busy)
      : Object.entries(accounts).filter(([id, a]) => isVisibleFlowAccount(id, a) && ['unknown', 'signedOut'].includes(a.status) && hasAccountCreds(id, a) && !a.busy).map(([id]) => id);
    const added = [];
    for (const id of targetIds) {
      if (!loginQueue.running.has(id) && !loginQueue.waiting.includes(id)) {
        loginQueue.waiting.push(id);
        added.push(id);
      }
    }
    if (added.length) {
      loginQueue.cancelled = false;
      loginQueue.background = isBg;
      loginQueue.total += added.length;
      pumpLoginQueue();
    }
    return { queued: added.length, total: loginQueue.total };
  }

  // One Gmail address written differently (upper/lower case, dots, +tag, googlemail.com) is the same account.
  const emailKey = e => {
    if (root.BAMModel?.emailKey) return root.BAMModel.emailKey(e);
    const s = String(e || '').trim().toLowerCase();
    const at = s.indexOf('@');
    if (at <= 0 || at !== s.lastIndexOf('@')) return '';
    let u = s.slice(0, at);
    let d = s.slice(at + 1);
    if (!u || !d || /\s/.test(d)) return '';
    if (d === 'googlemail.com') d = 'gmail.com';
    u = u.split('+')[0];
    if (d === 'gmail.com') u = u.replace(/\./g, '');
    return u ? `${u}@${d}` : '';
  };
  // Several accounts with the same email: keep the best one (可用 > has points > has password > smallest name),
  // the others become 不能用（邮箱与 X 重复）and do not take part. Nothing is deleted.
  async function loadLiveRecycledPrefs() {
    let liveRecycled = new Set(recycledIds);
    let prefsAccounts = {};
    if (api.storage?.local?.get) {
      const stored = await api.storage.local.get('bam_rebuild_prefs').catch(() => null);
      const pa = stored?.bam_rebuild_prefs?.accounts;
      if (pa && typeof pa === 'object') {
        prefsAccounts = pa;
        liveRecycled = new Set();
        for (const [aid, meta] of Object.entries(pa)) {
          if (meta && meta.recycled === true) liveRecycled.add(aid);
        }
        recycledIds = new Set(liveRecycled);
      }
    }
    return { liveRecycled, prefsAccounts };
  }

  async function reviveRecycledContainer(cid, liveRecycled) {
    if (!cid) return;
    if (root.__bamEngine?.dispatch) {
      await root.__bamEngine.dispatch({ type: 'account.restore', ids: [cid] }).catch(() => {});
    }
    if (api.storage?.local?.get && api.storage?.local?.set) {
      const stored = await api.storage.local.get('bam_rebuild_prefs').catch(() => null);
      const prefs = stored?.bam_rebuild_prefs && typeof stored.bam_rebuild_prefs === 'object' ? stored.bam_rebuild_prefs : null;
      const meta = prefs?.accounts?.[cid];
      if (meta && meta.recycled === true) {
        prefs.accounts[cid] = { ...meta, recycled: false };
        await api.storage.local.set({ bam_rebuild_prefs: prefs }).catch(() => {});
      }
    }
    recycledIds.delete(cid);
    if (liveRecycled) liveRecycled.delete(cid);
  }

  async function dedupeAccounts() {
    const cs = await api.contextualIdentities.query({}).catch(() => null);
    if (!cs) return 0;
    const { liveRecycled } = await loadLiveRecycledPrefs();
    const live = new Set(cs.map(c => c.cookieStoreId)), byKey = new Map();
    for (const [id, a] of Object.entries(accounts)) {
      if (liveRecycled.has(id)) continue;
      const k = live.has(id) && a && emailKey(a.email);
      if (!k) continue;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push([id, a]);
    }
    const score = ([id, a]) => (a.dupOf ? 0 : 8) + (a.status === 'ok' ? 4 : 0) + (a.credits != null ? 2 : 0) + (hasAccountCreds(id, a) ? 1 : 0);
    let n = 0;
    for (const list of byKey.values()) {
      if (list.length < 2) continue;
      list.sort((x, y) => score(y) - score(x) || String(x[1].name || '').localeCompare(String(y[1].name || ''), undefined, { numeric: true }));
      const [, keep] = list[0];
      if (keep.dupOf) { delete keep.dupOf; if (/邮箱与 .* 重复/.test(keep.note || '')) Object.assign(keep, { status: 'unknown', enabled: true, note: '' }); }
      for (const [, a] of list.slice(1)) {
        if (a.busy || (a.dupOf === keep.name && a.status === 'noAccess')) continue;
        if (!keep.password && a.password) Object.assign(keep, { password: a.password, twoFactorCode: keep.twoFactorCode || a.twoFactorCode || '' });
        Object.assign(a, { status: 'noAccess', enabled: false, note: '不能用（邮箱与 ' + keep.name + ' 重复）', dupOf: keep.name });
        n++;
      }
    }
    if (n) { await saveAccounts(); lg('warn', 'login', null, null, `邮箱排重：${n} 个账号与其他账号邮箱相同，已标为不能用（不删除）`); notify(); }
    return n;
  }

  async function importAccountsAndContainers(msg) {
    if (!root.BAMFlowLogin) throw Error('自动登录模块未加载');
    if (isVaultLocked()) throw Error('已锁定：请先在控制台输入主密码解锁密码库');
    const { liveRecycled, prefsAccounts } = await loadLiveRecycledPrefs();
    const kp = kpVault();
    if (kp && kp.isUnlocked?.()) {
      const r = await kp.dispatch({
        op: 'batchImportText',
        text: msg.text || '',
        prefix: msg.prefix || '账号',
        autoLogin: !!msg.autoLogin,
        loginPlatform: msg.loginPlatform || 'flow',
        groupName: msg.groupName || 'Google'
      });
      return {
        created: r.createdContainers || r.added || 0,
        updated: r.updated || 0,
        duplicates: 0,
        ids: r.ids || []
      };
    }
    const items = root.BAMFlowLogin.parseAccountLines(msg.text || '');
    if (!items.length) throw Error('未解析到有效账号（格式：邮箱----密码----2FA密钥）');
    const prefix = String(msg.prefix || '').trim();
    const cs = await api.contextualIdentities.query({});
    const csById = new Map(cs.map(c => [c.cookieStoreId, c]));
    const usedNames = new Set(cs.filter(c => !liveRecycled.has(c.cookieStoreId)).map(c => c.name));
    const liveIds = new Set(cs.map(c => c.cookieStoreId));
    const activeEmailToId = new Map();
    const recycledEmailToId = new Map();
    for (const id of liveIds) {
      const a = accounts[id];
      const known = a?.email || root.BAMContainerCoordinator?.getKnownEmail?.(id) || prefsAccounts?.[id]?.email || '';
      const k = emailKey(known);
      if (!k) continue;
      if (liveRecycled.has(id)) {
        if (!recycledEmailToId.has(k)) recycledEmailToId.set(k, id);
      } else {
        if (!activeEmailToId.has(k)) activeEmailToId.set(k, id);
      }
    }
    const colors = (root.BAMModel && root.BAMModel.colors) || ['blue', 'purple', 'turquoise', 'orange', 'green', 'pink', 'red', 'yellow'];
    const createdIds = [], updatedIds = [], seenKeys = new Set();
    let seqNum = 1, skipped = 0;

    for (let i = 0; i < items.length; i++) {
      const { email, password, twoFactorCode } = items[i];
      const key = emailKey(email);
      if (seenKeys.has(key)) { skipped++; continue; } // same email twice in the pasted text: the first line wins
      seenKeys.add(key);
      if (activeEmailToId.has(key)) { skipped++; continue; } // preserve existing active credentials and status
      if (recycledEmailToId.has(key)) {
        const recycledCid = recycledEmailToId.get(key);
        await reviveRecycledContainer(recycledCid, liveRecycled);
        const containerObj = csById.get(recycledCid);
        const prev = accounts[recycledCid] || {};
        accounts[recycledCid] = {
          ...prev,
          name: prev.name || containerObj?.name || '账号',
          email,
          password: await V.enc(password),
          twoFactorCode: await V.enc(twoFactorCode || ''),
          enabled: true,
          status: 'signedOut',
          note: '已从回收站恢复并更新凭证，待自动登录'
        };
        delete accounts[recycledCid].dupOf;
        recycledEmailToId.delete(key);
        activeEmailToId.set(key, recycledCid);
        updatedIds.push(recycledCid);
        continue;
      }
      let name;
      if (prefix) {
        do { name = `${prefix}${seqNum++}`; } while (usedNames.has(name));
      } else {
        const base = email.split('@')[0].slice(0, 20) || '账号';
        name = base;
        let s = 2;
        while (usedNames.has(name)) name = `${base}-${s++}`;
      }
      usedNames.add(name);
      const c = await api.contextualIdentities.create({ name, color: colors[(cs.length + i) % colors.length], icon: 'circle' });
      const cid = c.cookieStoreId;
      accounts[cid] = {
        name,
        email,
        password: await V.enc(password),
        twoFactorCode: await V.enc(twoFactorCode || ''),
        enabled: true,
        credits: null,
        status: 'signedOut',
        note: '已导入，待自动登录'
      };
      createdIds.push(cid);
    }

    await saveAccounts();
    const duplicates = skipped + await dedupeAccounts();
    const allIds = [...createdIds, ...updatedIds].filter(id => accounts[id] && !accounts[id].dupOf);
    if (msg.autoLogin && allIds.length) {
      enqueueLogins(allIds);
    }
    notify();
    lg('info', 'login', null, null, `导入账号完成：新建容器 ${createdIds.length} 个，更新 ${updatedIds.length} 个，重复 ${duplicates} 个`);
    return { created: createdIds.length, updated: updatedIds.length, duplicates, ids: allIds };
  }

  // ---- CK (cookie) export / import per account container ----
  // Every cookie of the account's own container (Google / Flow / RunningHub logins live there).
  async function containerCookies(storeId) {
    try { return await api.cookies.getAll({ storeId, firstPartyDomain: null }); }
    catch (_) { return api.cookies.getAll({ storeId }); }
  }
  const ckPlain = c => ({ domain: c.domain, name: c.name, value: c.value, path: c.path, secure: !!c.secure, httpOnly: !!c.httpOnly,
    sameSite: c.sameSite, hostOnly: !!c.hostOnly, session: !!c.session, ...(c.expirationDate ? { expirationDate: c.expirationDate } : {}) });
  async function exportCookies(msg) {
    await loaded;
    const ids = (msg.ids || []).filter(id => accounts[id] && !isRecycled(id));
    if (!ids.length) throw Error('没有选中的账号');
    const out = [], empty = [];
    for (const id of ids) {
      const a = accounts[id];
      const cookies = (await containerCookies(id)).map(ckPlain);
      if (!cookies.length) { empty.push(a.name); continue; }
      out.push({ name: a.name, email: a.email || '', cookies });
    }
    lg('info', 'login', null, null, `导出 CK：${out.length} 个账号` + (empty.length ? `，${empty.length} 个没有登录数据（跳过）` : ''));
    return { format: 'bam-ck', version: 1, exportedAt: new Date().toISOString(), accounts: out, empty };
  }
  // Accepts our own file ({format:'bam-ck', accounts:[{name,email,cookies}]}), or a bare list of such entries.
  function parseCkFile(text) {
    let data; try { data = JSON.parse(String(text || '').replace(/^﻿/, '')); } catch (_) { throw Error('CK 文件不是有效的 JSON'); }
    const list = Array.isArray(data) ? data : Array.isArray(data && data.accounts) ? data.accounts : null;
    if (!list || !list.length) throw Error('CK 文件里没有账号');
    if (list.every(x => x && typeof x.name === 'string' && 'value' in x && !Array.isArray(x.cookies))) throw Error('这是单个账号的 Cookie 列表，里面没有账号名/邮箱，不知道导给哪个账号；请用本软件导出的 CK 文件');
    return list.filter(x => x && Array.isArray(x.cookies) && x.cookies.length && (x.email || x.name));
  }
  async function setCookie(storeId, c) {
    if (!c || typeof c !== 'object') return false;
    const rawDomain = String(c.domain || '').trim();
    const host = rawDomain.replace(/^\./, '');
    if (!host || !/^[a-z0-9.-]{1,253}$/i.test(host) || host.includes('..') || host.startsWith('.')) return false;
    const name = String(c.name || '');
    if (!name || /[\x00-\x20\x7f;=]/.test(name)) return false;
    const path = String(c.path || '/');
    if (!path.startsWith('/') || /[\x00-\x1f\x7f]/.test(path)) return false;
    const isHostPrefix = /^__Host-/.test(name);
    const isSecurePrefix = /^__Secure-/.test(name);
    if (isHostPrefix && path !== '/') return false;
    const secure = Boolean(c.secure || isHostPrefix || isSecurePrefix);
    const d = {
      url: `${secure ? 'https' : 'http'}://${host}${path}`,
      name,
      value: String(c.value ?? ''),
      path,
      secure,
      httpOnly: !!c.httpOnly,
      storeId
    };
    if (!c.hostOnly && !isHostPrefix) d.domain = rawDomain.startsWith('.') ? `.${host}` : host;
    if (['no_restriction', 'lax', 'strict'].includes(c.sameSite)) d.sameSite = c.sameSite;
    if (!c.session && c.expirationDate) d.expirationDate = c.expirationDate;
    try { await api.cookies.set({ ...d, firstPartyDomain: '' }); return true; }
    catch (_) { try { await api.cookies.set(d); return true; } catch (e) { return false; } }
  }
  // Signed in to Google = an unexpired SID-family cookie on google.com (Flow signs in through it).
  const AUTH_CK = ['SID', '__Secure-1PSID', '__Secure-3PSID'];
  const PLATFORM_AUTH_COOKIE_RULES = [
    { platformId: 'flow', domainRe: /(^|\.)google\.com$/i, isAuth: c => AUTH_CK.includes(c.name) },
    { platformId: 'gpt', domainRe: /(^|\.)(chatgpt\.com|openai\.com)$/i, isAuth: c => /session|token|auth|access|puid|sid|did/i.test(c.name) },
    { platformId: 'muses', domainRe: /(^|\.)muse\.ai$/i, isAuth: c => /hatch_sess|hatch_one_tap|hatch_native_auth|session|token|auth|access|sid|user|uid|jwt|muse|login/i.test(c.name) },
    { platformId: 'dreamina', domainRe: /(^|\.)(capcut\.com|capcutapi\.com)$/i, isAuth: c => /session|token|auth|access|sid|uid|passport|ttwid|odin|sso/i.test(c.name) },
    { platformId: 'heygen', domainRe: /(^|\.)(heygen\.com|heygen\.ai)$/i, isAuth: c => /session|token|auth|access|sid|uid|jwt|heygen/i.test(c.name) },
    { platformId: 'runninghub', domainRe: /(^|\.)(runninghub\.ai|runninghub\.cn)$/i, isAuth: c => /session|token|auth|access|sid|uid|jwt|rh[-_]?access/i.test(c.name) }
  ];
  function isUnexpiredCookie(c, nowSec = Date.now() / 1000) {
    return Boolean(c && c.name && String(c.value || '') && (c.session || !c.expirationDate || c.expirationDate > nowSec));
  }
  function isGoogleOnlyPlatform(pid) {
    if (!pid) return false;
    if (root.BAMPlatformRegistry?.isGoogleOnly) return !!root.BAMPlatformRegistry.isGoogleOnly(pid);
    return ['flow', 'flow_paid', 'vids', 'nanobanana', 'colab'].includes(String(pid).toLowerCase());
  }
  function detectCookiePlatforms(list) {
    const t = Date.now() / 1000;
    const found = new Set();
    for (const c of list || []) {
      if (!isUnexpiredCookie(c, t)) continue;
      const dom = String(c.domain || '').trim().toLowerCase().replace(/^\./, '');
      if (!dom) continue;
      for (const rule of PLATFORM_AUTH_COOKIE_RULES) {
        if (rule.domainRe.test(dom) && rule.isAuth(c)) found.add(rule.platformId);
      }
    }
    return [...found];
  }
  function googleSignedIn(list) {
    const t = Date.now() / 1000;
    return (list || []).some(c => c && AUTH_CK.includes(c.name) && String(c.value || '') && /(^|\.)google\.com$/.test(String(c.domain || '').replace(/^\./, ''))
      && isUnexpiredCookie(c, t));
  }
  // States in which this software found the account not signed in (whatever cookies it still holds).
  const SIGNED_OUT = ['signedOut', 'loginFailed', 'attention'];
  async function importCookies(msg) {
    await loaded;
    const items = parseCkFile(msg.text);
    if (!items.length) throw Error('CK 文件里没有可导入的账号');
    const { liveRecycled, prefsAccounts } = await loadLiveRecycledPrefs();
    const rawPlat = String(msg.platformId || '').trim();
    const canonReqRaw = rawPlat ? (root.BAMPlatformRegistry?.canonicalPlatform ? root.BAMPlatformRegistry.canonicalPlatform(rawPlat) : rawPlat.toLowerCase()) : '';
    const canonRequested = canonReqRaw === 'all' ? '' : canonReqRaw;
    const cs = await api.contextualIdentities.query({});
    const csById = new Map(cs.map(c => [c.cookieStoreId, c]));
    const live = new Set(cs.map(c => c.cookieStoreId));
    const usedNames = new Set(cs.filter(c => !liveRecycled.has(c.cookieStoreId)).map(c => c.name));
    const colors = (root.BAMModel && root.BAMModel.colors) || ['blue', 'purple', 'turquoise', 'orange', 'green', 'pink', 'red', 'yellow'];
    const known = (id, a) => a?.email || root.BAMContainerCoordinator?.getKnownEmail?.(id) || prefsAccounts?.[id]?.email || '';
    const findId = it => {
      const ek = it.email ? emailKey(it.email) : '';
      const mine = Object.entries(accounts).filter(([id]) => live.has(id) && !liveRecycled.has(id));
      return (
        (ek && mine.find(([id, a]) => { const k = known(id, a); return k && emailKey(k) === ek; })) ||
        mine.find(([id, a]) => a.name === it.name && (!ek || !known(id, a) || emailKey(known(id, a)) === ek)) ||
        []
      )[0];
    };
    let created = 0, updated = 0; const busy = [], failed = [], ids = [], skipped = [], ckOut = [];
    const idsByPlatform = new Map();
    const tNow = Date.now() / 1000;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const detectedPlatforms = detectCookiePlatforms(it.cookies);
      const hasNonGoogleImportable = Boolean(canonRequested && !isGoogleOnlyPlatform(canonRequested)
        && (it.cookies || []).some(c => isUnexpiredCookie(c, tNow)));
      if (!detectedPlatforms.length && !hasNonGoogleImportable) { ckOut.push(it.name || it.email); continue; }
      const targetPlatforms = new Set();
      for (const dp of detectedPlatforms) {
        if (dp === 'flow' && canonRequested && isGoogleOnlyPlatform(canonRequested)) targetPlatforms.add(canonRequested);
        else targetPlatforms.add(dp);
      }
      if (canonRequested) targetPlatforms.add(canonRequested);
      const hasGoogleTarget = detectedPlatforms.includes('flow') || isGoogleOnlyPlatform(canonRequested);

      let id = findId(it);
      let wasRevived = false;
      if (!id && it.email) {
        const ek = emailKey(it.email);
        const recycledCid = ek ? [...liveRecycled].find(rid => live.has(rid) && emailKey(known(rid, accounts[rid])) === ek) : null;
        if (recycledCid) {
          id = recycledCid;
          wasRevived = true;
          await reviveRecycledContainer(id, liveRecycled);
          if (!accounts[id]) {
            const cObj = csById.get(id);
            accounts[id] = { name: cObj?.name || it.name || '账号', email: it.email || '', enabled: true, credits: null, status: 'unknown', note: '已从回收站恢复并导入 CK' };
          }
        }
      }
      if (id && accounts[id].busy) { busy.push(accounts[id].name); continue; }
      // An account that is already signed in to Google keeps its own login; only a signed-out one takes the file's.
      if (id && !wasRevived && hasGoogleTarget && googleSignedIn(await containerCookies(id)) && !SIGNED_OUT.includes(accounts[id].status)) { skipped.push(accounts[id].name); continue; }
      if (!id) {
        const base = String(it.name || (it.email || '').split('@')[0] || '账号').slice(0, 30);
        let name = base, k = 2; while (usedNames.has(name)) name = `${base}-${k++}`; usedNames.add(name);
        const c = await api.contextualIdentities.create({ name, color: colors[(cs.length + i) % colors.length], icon: 'circle' });
        id = c.cookieStoreId; live.add(id);
        accounts[id] = { name, email: it.email || '', enabled: true, credits: null, status: 'unknown', note: '已导入 CK，待检查' };
        created++;
      } else {
        updated++;
        if (!accounts[id].email && it.email) accounts[id].email = it.email;
        // Marked unusable only because it had no login: the new login gets a fresh chance.
        if (accounts[id].status === 'noAccess') Object.assign(accounts[id], { enabled: true, unusualUntil: null });
        if (hasGoogleTarget || accounts[id].status !== 'ok') {
          Object.assign(accounts[id], { status: 'unknown', note: '已导入 CK，待检查' });
        }
      }
      // Replace the container's login: for Google imports replace all; for non-Google-only imports only replace overlapping domains.
      const importHosts = new Set((it.cookies || []).map(c => String(c?.domain || '').trim().toLowerCase().replace(/^\./, '')).filter(Boolean));
      for (const c of await containerCookies(id)) {
        const cHost = String(c?.domain || '').trim().toLowerCase().replace(/^\./, '');
        if (!hasGoogleTarget && cHost && ![...importHosts].some(h => cHost === h || cHost.endsWith('.' + h) || h.endsWith('.' + cHost))) continue;
        const url = `${c.secure ? 'https' : 'http'}://${c.domain.replace(/^\./, '')}${c.path}`;
        await api.cookies.remove({ url, name: c.name, storeId: id, ...(c.firstPartyDomain !== undefined ? { firstPartyDomain: c.firstPartyDomain } : {}) }).catch(() => {});
      }
      let ok = 0; for (const c of it.cookies) if (await setCookie(id, c)) ok++;
      if (!ok) failed.push(accounts[id].name);
      ids.push(id);
      for (const pid of targetPlatforms) {
        if (!idsByPlatform.has(pid)) idsByPlatform.set(pid, []);
        idsByPlatform.get(pid).push(id);
      }
    }
    await saveAccounts();
    if (ids.length && root.__bamEngine?.dispatch) {
      for (const [platformId, platIds] of idsByPlatform.entries()) {
        await root.__bamEngine.dispatch({ type: 'account.linkPlatform', ids: platIds, platformId }).catch(() => {});
      }
    }
    notify();
    lg('info', 'login', null, null, `导入 CK：新建 ${created} 个，覆盖未登录的 ${updated} 个` + (skipped.length ? `，${skipped.length} 个已登录跳过` : '')
      + (ckOut.length ? `，${ckOut.length} 个 CK 本身没登录跳过` : '') + (busy.length ? `，${busy.length} 个正在工作已跳过` : '') + (failed.length ? `，${failed.length} 个写入失败` : ''));
    return { created, updated, skipped, ckOut, busy, failed, ids };
  }

  async function state() {
    await loaded;
    const rawTasks = await readAllTasksFast();
    const tasks = rawTasks.slice().sort((a, b) => a.seq - b.seq).map(slimFlowTaskView);
    const viewAccounts = {};
    for (const [id, a] of Object.entries(accounts)) {
      if (!isVisibleFlowAccount(id, a)) continue;
      ledger(a);
      const { password, twoFactorCode, ...rest } = a;
      viewAccounts[id] = {
        ...rest,
        hasCreds: hasAccountCreds(id, a),
        has2FA: Boolean(twoFactorCode || kpVault()?.hasOtpForContainer?.(id, a?.name))
      };
    }
    const loginState = {
      running: loginQueue.running.size > 0 || loginQueue.waiting.length > 0,
      activeCount: loginQueue.running.size,
      waitingCount: loginQueue.waiting.length,
      done: loginQueue.done,
      total: loginQueue.total
    };
    return { settings, schedulerSettings: getSchedulerSettings(), accounts: viewAccounts, costs, tasks, active: active.size, dailyCredits: dailyCredits(), maxConcurrency: MAX_CONCURRENCY, concurrencyChoices: CONCURRENCY_CHOICES, availability: availability(tasks), loginState,
      breaker: { open: isBreakerOpen(), openUntil: breakerOpenUntil, recoveryUntil: breakerRecoveryUntil, inRecovery: !isBreakerOpen() && now() < breakerRecoveryUntil },
      // every account page working right now: tasks + Flow sign-in + other platforms (RunningHub)
      runningTotal: globalBusyCount() };
  }
  async function addTasks(msg) {
    await loaded;
    let seq = ((await DB.get('seq')) || 0), tasks;
    const newId = k => `${k}_${now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    if (msg.products || msg.redo) {
      tasks = msg.products && msg.products.length ? root.BAMFlowPlan.expandProducts(msg, { startSeq: seq, now: now(), newId }) : [];
      seq = tasks.reduce((m, t) => Math.max(m, t.seq), seq);
      if (msg.redo && msg.redo.length) tasks = tasks.concat(root.BAMFlowPlan.expandRedo(msg, await DB.allTasks(), { startSeq: seq, now: now(), newId }));
    } else { // old format: a flat list of images (each one is a product with one segment)
      const { items, batchName, settings: s } = msg;
      tasks = (items || []).map((it, idx) => ({
        id: newId('t'),
        seq: ++seq,
        batchName,
        ...(it.productId ? { productId: it.productId } : {}),
        segNo: it.segNo || 1,
        imageId: it.imageId,
        imageName: it.imageName,
        imageStem: it.imageStem,
        imageNo: it.imageNo || (idx + 1),
        copy: it.copy || 1,
        prompt: it.prompt,
        settings: s,
        status: 'queued',
        stage: '排队中',
        attempts: 0,
        clicked: false,
        remoteOwned: !!msg.remoteOwned,
        createdAt: now(),
        updatedAt: now(),
        log: []
      }));
    }
    seq = tasks.reduce((m, t) => Math.max(m, t.seq), seq);
    const defaultDeliveryMode = resolveDeliveryMode(msg.deliveryMode);
    for (const t of tasks) {
      if (msg.deliveryMode || !t.deliveryMode) t.deliveryMode = defaultDeliveryMode;
    }
    await DB.putTasks(tasks); await DB.set('seq', seq); notify(); tick();
    return { added: tasks.length, batchId: tasks[0]?.batchId || null, taskIds: tasks.map(t => t.id) };
  }
  async function dispatch(msg) {
    await loaded;
    switch (msg.op) {
      case 'state': return state();
      case 'runInfo': return { running: !!settings.running, total: globalBusyCount() };
      case 'logs': { const l = await LOG.all(); return { list: l.slice(-1500), total: l.length, summary: LOG.summarize(l) }; }
      case 'logText': return LOG.text();
      case 'exportLog': return LOG.exportNow();
      case 'clearLogs': await LOG.clear(); return true;
      case 'log': lg(msg.lvl === 'warn' || msg.lvl === 'info' ? msg.lvl : 'error', 'page', null, null, String(msg.msg || '').slice(0, 700), String(msg.where || '')); return true;
      case 'add': return addTasks(msg);
      case 'setNetwork': settings.network = ['fast', 'mid', 'slow'].includes(msg.value) ? msg.value : 'mid'; applyNetwork(); await DB.set('settings', settings); notify(); lg('info', 'background', null, null, '网速设置：' + ({ fast: '快', mid: '中', slow: '慢' })[settings.network] + `（等待时间 ×${speed.factor}）`); return settings;
      case 'setAutoOnboard': settings.autoOnboard = !!msg.value; if (runner.flags) runner.flags.autoOnb = settings.autoOnboard;
        if (settings.autoOnboard) for (const [id, a] of Object.entries(accounts)) if (!isRecycled(id) && a.status === 'attention' && (a.note === ONBOARD_NOTE || a.note === RIGHTS_NOTE)) Object.assign(a, { status: 'unknown', note: '', checkedAt: 0 });
        await DB.set('settings', settings); await saveAccounts(); notify(); tick(); lg('info', 'account', null, null, '自动处理 Flow 弹窗（塑造 AI 创意工具 / 图片使用权）：' + (settings.autoOnboard ? '开' : '关')); return settings;
      case 'setRunning': {
        settings.running = !!msg.running;
        if (!settings.running) {
          // Instant <100ms pause: immediately halt login queue, check queue, timers & wake waiting acquires
          loginQueue.waiting.length = 0;
          loginQueue.cancelled = true;
          checkStopRequested = true;
          stopTickInterval();
          clearCooldownTimer();
          if (tickWakeTimer) { clearTimeout(tickWakeTimer); tickWakeTimer = null; }
          try { root.BAMGlobalScheduler?.notifyPause?.(); } catch (_) {}
        } else {
          checkStopRequested = false;
        }
        await DB.set('settings', settings);
        notify();
        if (settings.running) tick();
        return settings;
      }
      case 'clearBreaker': {
        breakerOpenUntil = 0;
        breakerRecoveryUntil = 0;
        unusualEvents = [];
        lg('info', 'risk-breaker', null, null, '已手动解除批量风控熔断冷却，立即恢复派单');
        notify();
        tick();
        return { ok: true };
      }
      case 'setDownloadDir': {
        // Any folder on the computer. An add-on cannot change Firefox's download folder: write it to
        // <current download folder>/FlowBrowser/download-dir.json; the browser's config layer applies it at the next start.
        const dir = String(msg.value || '').trim(); if (!dir) throw Error('没有选择文件夹');
        if (msg.applied) { // the bundled browser already switched its download folder: just remember it for display
          settings.downloadDir = dir; await DB.set('settings', settings); notify();
          lg('info', 'background', null, null, '保存文件夹改为：' + dir); return settings;
        }
        const url = URL.createObjectURL(new Blob([JSON.stringify({ dir })], { type: 'application/json' }));
        try {
          const id = await api.downloads.download({ url, filename: 'FlowBrowser/download-dir.json', conflictAction: 'overwrite', saveAs: false });
          for (let i = 0; i < 50; i++) { const [d] = await api.downloads.search({ id }); if (d && d.state !== 'in_progress') break; await new Promise(r => setTimeout(r, 100)); }
          await api.downloads.erase({ id }).catch(() => {});
        } finally { setTimeout(() => URL.revokeObjectURL(url), 10000); }
        settings.downloadDir = dir; await DB.set('settings', settings); notify();
        lg('info', 'background', null, null, '下载文件夹改为：' + dir + '（重启浏览器后生效）'); return settings;
      }
      case 'setTaskOptions': {
        if (msg.dailyCredits != null) settings.dailyCredits = Math.max(1, Math.min(1000, parseInt(msg.dailyCredits, 10) || DAILY_CREDITS));
        if (msg.maxAttempts != null) settings.maxAttempts = Math.max(1, Math.min(20, parseInt(msg.maxAttempts, 10) || MAX_PREP_ATTEMPTS));
        await DB.set('settings', settings); notify(); tick(); return settings;
      }
      case 'setFolderMode': settings.folderMode = msg.value === 'task' ? 'task' : 'batch'; await DB.set('settings', settings); notify(); lg('info', 'background', null, null, '视频文件夹：' + (settings.folderMode === 'task' ? '每个任务一个文件夹' : '每批一个文件夹')); return settings;
      case 'setRhFolder': settings.rhFolder = root.BAMFlowPlan.folderOf(msg.value || 'RunningHub'); await DB.set('settings', settings); notify(); lg('info', 'background', null, null, 'RunningHub 视频文件夹：' + settings.rhFolder); return settings;
      case 'setVideoFolder': settings.videoFolder = root.BAMFlowPlan.folderOf(msg.value); await DB.set('settings', settings); notify(); lg('info', 'background', null, null, '视频保存文件夹：下载/' + settings.videoFolder); return settings;
      case 'setConcurrency': settings.concurrency = snapConcurrency(msg.value); await DB.set('settings', settings); root.BAMGlobalScheduler?.configure?.({ getCap: () => cap() }); notify(); tick(); pumpLoginQueue(); return settings;
      case 'setSchedulerSettings': {
        if (msg.loginConcurrency != null) settings.loginConcurrency = clampInt(msg.loginConcurrency, 1, 20, DEFAULT_LOGIN_CONCURRENCY);
        if (msg.loginStartDelayMs != null) settings.loginStartDelayMs = clampInt(msg.loginStartDelayMs, 0, 60000, DEFAULT_LOGIN_START_DELAY_MS);
        if (msg.checkConcurrency != null) settings.checkConcurrency = clampInt(msg.checkConcurrency, 1, 20, DEFAULT_CHECK_CONCURRENCY);
        if (msg.checkStartDelayMs != null) settings.checkStartDelayMs = clampInt(msg.checkStartDelayMs, 0, 60000, DEFAULT_CHECK_START_DELAY_MS);
        await DB.set('settings', settings);
        root.BAMGlobalScheduler?.configure?.({
          getLoginCap: () => getSchedulerSettings().loginConcurrency,
          rollLoginGapMs: () => getSchedulerSettings().loginStartDelayMs,
          getCheckCap: () => getSchedulerSettings().checkConcurrency,
          rollCheckGapMs: () => getSchedulerSettings().checkStartDelayMs
        });
        notify();
        tick();
        pumpLoginQueue();
        return getSchedulerSettings();
      }
      case 'syncAccounts': await syncAccounts(); notify(); return visibleAccountsMap();
      // Another platform found this account's e-mail (e.g. RunningHub): fill it in when it is still unknown.
      case 'setEmail': { const a = accounts[msg.id]; if (a && !a.email && /@/.test(msg.email || '')) { a.email = String(msg.email).trim(); await saveAccounts(); notify(); setTimeout(() => dedupeAccounts().catch(() => {}), 0); } return true; }
      case 'syncVaultAccounts': {
        await syncAccounts();
        let changed = false;
        for (const it of msg.items || []) {
          if (!it || !it.id) continue;
          const a = accounts[it.id];
          if (!a) continue;
          if (it.email && /@/.test(it.email) && a.email !== it.email) {
            a.email = String(it.email).trim();
            changed = true;
          }
          if (it.hasCreds && (it.isNewImport || (a.status === 'unknown' && a.credits == null && !a.verified))) {
            a.status = 'signedOut';
            a.note = '已导入，待自动登录';
            changed = true;
          }
        }
        if (changed) await saveAccounts();
        await dedupeAccounts().catch(() => {});
        notify();
        return true;
      }
      case 'enableAccounts': { for (const id of msg.ids || []) { if (isRecycled(id)) continue; const a = accounts[id]; if (!a) continue; a.enabled = !!msg.enabled; if (msg.enabled && a.status !== 'ok' && !['noAccess', 'loginFailed', 'unusual'].includes(a.status)) { a.status = 'unknown'; a.note = ''; } } await saveAccounts(); notify(); tick(); return true; }
      case 'enableAccount': if (!isRecycled(msg.id) && accounts[msg.id]) { accounts[msg.id].enabled = !!msg.enabled; if (msg.enabled && accounts[msg.id].status !== 'ok') { accounts[msg.id].status = 'unknown'; accounts[msg.id].note = ''; } await saveAccounts(); notify(); tick(); } return true;
      case 'show': {
        // Let the user look at an account's (hidden) worker tab; if the tab was already closed, open Flow for this account.
        const a = accounts[msg.id];
        if (!a) throw Error('账号不存在');
        let tab = a.workerTabId != null ? await api.tabs.get(a.workerTabId).catch(() => null) : null;
        if (!tab) {
          a.workerTabId = null; a.ownTab = false; await saveAccounts(); notify();
          const task = msg.taskId ? await DB.getTask(msg.taskId).catch(() => null) : null; // a task's 查看: open the project it was submitted in
          tab = await api.tabs.create({ windowId: await hostWindow(), url: withLang((task && task.projectUrl) || a.projectUrl || FLOW_HOME), cookieStoreId: msg.id, active: true });
        } else if (tab.hidden) {
          await api.tabs.show([tab.id]).catch(() => {});
        }
        await api.tabs.update(tab.id, { active: true }); await api.windows.update(tab.windowId, { focused: true }).catch(() => {});
        return true;
      }
      case 'open': {
        const a = accounts[msg.id]; if (!a) throw Error('账号不存在');
        const tabs = await api.tabs.query({ cookieStoreId: msg.id }).catch(() => []);
        let tab = tabs.find(t => t.id !== a.workerTabId && /^https:\/\/(flow\.google\.com|labs\.google)\//i.test(t.url || ''));
        if (tab) {
          if (tab.hidden) await api.tabs.show([tab.id]).catch(() => {});
        } else {
          tab = await api.tabs.create({ windowId: await hostWindow(), url: withLang(a.projectUrl || FLOW_HOME), cookieStoreId: msg.id, active: true });
        }
        await api.tabs.update(tab.id, { active: true });
        await api.windows.update(tab.windowId, { focused: true }).catch(() => {});
        return true;
      }
      case 'openFix': {
        // Open this account's Flow page in a normal visible tab so the user can handle the notice.
        const a = accounts[msg.id]; if (!a) throw Error('账号不存在');
        let tab = a.workerTabId != null ? await api.tabs.get(a.workerTabId).catch(() => null) : null;
        if (tab) {
          if (tab.hidden) await api.tabs.show([tab.id]).catch(() => {});
          if (!a.busy) { await unmark(tab.id); a.ownTab = false; a.workerTabId = null; await saveAccounts(); }
        } else {
          tab = await api.tabs.create({ windowId: await hostWindow(), url: FLOW_HOME, cookieStoreId: msg.id, active: true });
        }
        await api.tabs.update(tab.id, { active: true }); await api.windows.update(tab.windowId, { focused: true }).catch(() => {});
        return true;
      }
      case 'markUnusable': {
        // The person decided (or captured Google verification wall): this account can't be used (or can be again).
        const a = accounts[msg.id];
        if (!a) { if (msg.auto) return null; throw Error('账号不存在'); }
        if (a.busy) { if (msg.auto) return a; throw Error('账号正在执行任务'); }
        if (msg.auto && a.status === 'noAccess') return a;
        if (msg.auto && (a.status === 'ok' || /continue=https?:\/\/mail\.google\.com/i.test(String(msg.url || '')))) return a;
        const noteText = String(msg.note || '手动标记：不能用');
        if (msg.value) Object.assign(a, { status: 'noAccess', enabled: false, note: noteText, unusualUntil: null });
        else Object.assign(a, { status: 'unknown', enabled: true, note: '', unusualUntil: null });
        await saveAccounts(); notify(); tick();
        if (msg.auto) lg('warn', 'login', { id: msg.id, name: a.name, lastUrl: msg.url || a.lastUrl || '' }, null, `抓包自动标记不能用：${noteText}`);
        return a;
      }
      case 'resolved': {
        // The user handled the notice: immediately re-check Flow page if open, or mark unknown for next task.
        const a = accounts[msg.id]; if (!a) throw Error('账号不存在');
        Object.assign(a, { status: 'unknown', note: '已手动处理，正在核实登录状态…', unusualUntil: null });
        await saveAccounts(); notify();
        Promise.resolve().then(async () => {
          const tabs = await api.tabs.query({ cookieStoreId: msg.id }).catch(() => []);
          const flowTab = tabs.find(t => /^https:\/\/(flow\.google\.com|labs\.google\/fx)/.test(t.url || '') && !/\/about(\/|\?|$)/i.test(t.url || ''));
          if (flowTab && !a.busy) {
            a.busy = true; activeAccountOps.add(msg.id); notify();
            try { await checkAccount(msg.id, flowTab); } finally { activeAccountOps.delete(msg.id); a.busy = false; await saveAccounts(); notify(); tick(); }
          } else {
            a.note = '已手动处理，下次任务时核实';
            await saveAccounts(); notify(); tick();
          }
        }).catch(() => {});
        return a;
      }
      case 'checkAccount': {
        if (isRecycled(msg.id)) throw Error('账号已在回收站');
        const a = accounts[msg.id]; if (!a) throw Error('账号不存在'); if (a.busy) throw Error('账号正在执行任务');
        a.busy = true; activeAccountOps.add(msg.id); try { await checkAccount(msg.id); } finally { activeAccountOps.delete(msg.id); await release(a).catch(() => {}); a.busy = false; await saveAccounts(); notify(); tick(); }
        return a;
      }
      case 'importAccounts': return importAccountsAndContainers(msg);
      // 账号配置备份：只给后台的备份模块用（导出时解密，导入时重新加密或写入密码库）
      case 'backupAccounts': {
        if (isVaultLocked()) throw Error('已锁定：请先在控制台输入主密码解锁密码库');
        const out = {};
        for (const [id, a] of Object.entries(accounts)) {
          const sec = await withSecrets(a, id).catch(() => ({ email: a.email || '', password: '', twoFactorCode: '' }));
          out[id] = { email: sec.email || a.email || '', password: sec.password || '', twoFactorCode: sec.twoFactorCode || '', enabled: a.enabled !== false };
        }
        return out;
      }
      case 'restoreAccount': {
        if (isVaultLocked()) throw Error('已锁定：请先在控制台输入主密码解锁密码库');
        await syncAccounts();
        const a = accounts[msg.id]; if (!a) throw Error('账号不存在');
        if (msg.email) a.email = String(msg.email);
        const kp = kpVault();
        if (kp && kp.isUnlocked?.() && (msg.email || msg.password || msg.twoFactorCode)) {
          await kp.dispatch({
            op: 'upsertEntry',
            preferContainerId: msg.id,
            entry: {
              groupName: 'Google',
              title: a.name || String(msg.email || '账号'),
              username: String(msg.email || a.email || ''),
              password: String(msg.password || ''),
              otpSecret: String(msg.twoFactorCode || '')
            }
          });
        } else {
          if (msg.password) a.password = await V.enc(String(msg.password));
          if (msg.twoFactorCode) a.twoFactorCode = await V.enc(String(msg.twoFactorCode));
        }
        if (msg.enabled === false) a.enabled = false;
        Object.assign(a, { status: 'unknown', note: '已从备份导入' });
        await saveAccounts(); notify(); return true;
      }
      case 'exportCookies': return exportCookies(msg);
      case 'importCookies': return importCookies(msg);
      case 'loginAccounts': return enqueueLogins(msg.ids);
      case 'stopLogin': {
        loginQueue.waiting.length = 0; loginQueue.cancelled = true;
        checkStopRequested = true;
        try { root.BAMGlobalScheduler?.notifyPause?.(); } catch (_) {}
        notify(); return true;
      }
      case 'cancel': {
        const ct = await DB.getTask(msg.id); if (!ct) return true;
        if (['done', 'failed', 'paused'].includes(ct.status)) return ct.status;
        if (ct.status === 'queued') { await update(ct, { status: 'paused', stage: '已取消' }, '已取消'); return 'paused'; }
        if (workJobs.has(ct.id)) {
          if (!ct.clicked) { pauseReq.add(ct.id); await update(ct, { stage: '取消中：准备完成后停下（不会提交）' }, '请求取消'); return 'pending'; }
          stopReq.add(ct.id); await update(ct, { stage: '取消中：正在停止（已提交的视频留在原项目里）' }, '请求取消（已提交）'); return 'stopping';
        }
        if (['running', 'downloading', 'resume'].includes(ct.status)) {
          await update(ct, { status: 'paused', error: '', stage: ct.clicked ? '已暂停（已提交，点「继续」会到原项目找视频，不会重复扣点）' : '已取消' }, '已取消');
          return 'paused';
        }
        return ct.status;
      }
      case 'pause': {
        const t = await DB.getTask(msg.id); if (!t) throw Error('任务不存在');
        if (t.status === 'paused') return 'paused';
        if (t.status === 'queued') { await update(t, { status: 'paused', stage: '已暂停' }, '已暂停'); return 'paused'; }
        if (workJobs.has(t.id)) {
          if (!t.clicked) { pauseReq.add(t.id); await update(t, { stage: '暂停中：准备完成后停下（不会提交）' }, '请求暂停'); return 'pending'; }
          stopReq.add(t.id); await update(t, { stage: '暂停中：正在停止（已提交的视频留在原项目里）' }, '请求暂停（已提交）'); return 'stopping';
        }
        // Submitted and waiting for its turn to look for the video (no worker right now): pause directly.
        if (['running', 'downloading', 'resume'].includes(t.status)) {
          await update(t, { status: 'paused', error: '', stage: t.clicked ? '已暂停（已提交，点「继续」会到原项目找视频，不会重复扣点）' : '已暂停' }, '已暂停');
          return 'paused';
        }
        throw Error('这个状态的任务不能暂停');
      }
      case 'unpause': {
        const t = await DB.getTask(msg.id); if (!t) throw Error('任务不存在');
        if (pauseReq.delete(t.id) | stopReq.delete(t.id)) { await update(t, { stage: '继续执行' }, '取消暂停'); return true; }
        if (t.status !== 'paused') throw Error('这条任务没有暂停');
        // Already submitted: never generate again (that spends points twice); look for its video in the original project.
        if (t.clicked && t.account && accounts[t.account]) {
          await update(t, { status: 'resume', stage: '继续：到原项目里查找视频', error: '', unknown: false, resumeErrors: 0, scanTries: 0, resumeGaveUp: false, resumeAfter: now() }, '继续（到原项目找视频，不重新生成）');
          tick(); return true;
        }
        await update(t, { status: 'queued', startedAt: null, stage: '继续排队', attempts: 0, clicked: false, account: null, accountName: '' }, '继续排队'); tick(); return true;
      }
      case 'setPrompt': {
        const t = await DB.getTask(msg.id);
        if (!t || !['failed', 'queued'].includes(t.status)) throw Error('只能修改失败或排队中的任务的提示词');
        const p = String(msg.prompt || '');
        if (!p.trim()) throw Error('提示词不能为空');
        await update(t, { prompt: p, promptEdited: (t.promptEdited || 0) + 1 }, '已修改提示词'); return true;
      }
      case 'dropImagesAndRetry': {
        const t = await DB.getTask(msg.id);
        if (!t) throw Error('任务不存在');
        if (workJobs.has(t.id) || active.has(t.id) || ['running', 'downloading', 'resume', 'preparing', 'submitting', 'accepted', 'generating', 'processing'].includes(t.status)) {
          throw Error('任务正在执行或下载中，无法去图重投');
        }
        const nextSettings = { ...(t.settings || {}) };
        if (nextSettings.footage === '素材') nextSettings.footage = '帧';
        delete nextSettings.imageCount;
        const clearedPolicy = root.BAMPolicyGuard?.clearPolicyFields
          ? root.BAMPolicyGuard.clearPolicyFields({})
          : { policy: false, policyBlocked: false, policyKind: '', policyBadge: '', remediationHint: '' };
        await update(t, {
          imageId: null,
          endImageId: null,
          image3Id: null,
          image4Id: null,
          imageIds: [],
          images: [],
          firstFrame: null,
          lastFrame: null,
          imageName: '',
          settings: nextSettings,
          ...clearedPolicy,
          canRetryDropImages: false,
          errorClass: '',
          error: '',
          clicked: false,
          submittedAt: 0,
          mediaId: null,
          genIds: null,
          attempts: 0,
          freeRetries: 0,
          abortedRetries: 0,
          uncertain: false,
          resumePhase: '',
          unknown: false,
          avoid: [],
          startedAt: null,
          account: null,
          accountName: '',
          status: 'queued',
          stage: '已去图重排'
        }, '已去图重排');
        tick();
        return { ok: true, task: slimFlowTaskView(t) };
      }
      case 'updateTask': {
        const t = await DB.getTask(msg.id);
        if (!t) throw Error('任务不存在');
        if (workJobs.has(t.id) || active.has(t.id) || ['running', 'downloading', 'resume', 'preparing', 'submitting', 'accepted', 'generating', 'processing'].includes(t.status)) {
          throw Error('任务正在执行或下载中，无法编辑');
        }
        if (t.status === 'done' || t.status === 'completed') {
          throw Error('已完成任务不能直接编辑，请使用「重新生成」');
        }
        const nextSettings = { ...(t.settings || {}) };
        const dropPatch = msg.dropImages === true
          ? {
              imageId: null,
              endImageId: null,
              image3Id: null,
              image4Id: null,
              imageIds: [],
              images: [],
              firstFrame: null,
              lastFrame: null,
              imageName: ''
            }
          : null;
        if (dropPatch) {
          if (nextSettings.footage === '素材') nextSettings.footage = '帧';
          delete nextSettings.imageCount;
        }
        let nextPrompt = t.prompt;
        if (msg.prompt !== undefined) {
          const p = String(msg.prompt ?? '').trim();
          if (!p) throw Error('提示词不能为空');
          if (p.length > 20000) throw Error(`提示词长度不能超过 20000 字符（当前 ${p.length} 字符）`);
          nextPrompt = p;
        }
        const flowMeta = root.BAMPlatforms?.flow;
        const rawModel = nextSettings.model || 'Omni 1.2 Flash';
        const resolvedModel = flowMeta?.resolveModel ? (flowMeta.resolveModel(rawModel, { strict: true }) || rawModel) : rawModel;
        const imgCount = dropPatch ? 0 : [t.imageId, t.endImageId, t.image3Id, t.image4Id].filter(Boolean).length;
        const footage = imgCount >= 3 ? '素材' : (nextSettings.footage || '帧');
        if (msg.duration !== undefined && msg.duration !== null && String(msg.duration).trim() !== '') {
          const mDur = /^\s*(\d+)\s*(?:秒|s|sec|seconds?)?\s*$/i.exec(String(msg.duration));
          if (!mDur) throw Error(`时长格式无效：${msg.duration}`);
          const normDur = `${parseInt(mDur[1], 10)}秒`;
          let allowedDurs = flowMeta?.optionsFor?.('duration', { model: resolvedModel })
            || (resolvedModel === 'Omni 1.1 Flash'
              ? ['4秒', '6秒', '8秒', '10秒']
              : (/^Veo/i.test(resolvedModel) ? ['4秒', '6秒', '8秒'] : Array.from({ length: 13 }, (_, i) => `${i + 3}秒`)));
          if (/^Veo/i.test(resolvedModel) && footage === '素材') allowedDurs = ['8秒'];
          if (!allowedDurs.includes(normDur)) {
            throw Error(`当前模型（${resolvedModel}）不支持时长 ${normDur}（可选：${allowedDurs.join('、')}）`);
          }
          nextSettings.duration = normDur;
        }
        if (msg.aspect !== undefined && msg.aspect !== null && String(msg.aspect).trim() !== '') {
          const rawAspect = String(msg.aspect).trim().replace(/：/g, ':');
          if (/^(?:9\s*[:x×*]\s*16|竖屏(?:\s*9:16)?|portrait)$/i.test(rawAspect)) nextSettings.aspect = '9:16';
          else if (/^(?:16\s*[:x×*]\s*9|横屏(?:\s*16:9)?|landscape)$/i.test(rawAspect)) nextSettings.aspect = '16:9';
          else throw Error(`Flow 不支持画幅 ${msg.aspect}（可选：9:16、16:9）`);
        }
        const patch = {
          ...(dropPatch || {}),
          settings: nextSettings,
          ...(msg.prompt !== undefined ? { prompt: nextPrompt, promptEdited: (t.promptEdited || 0) + 1 } : {})
        };
        const requeueable = ['failed', 'error', 'stopped', 'cancelled', 'canceled', 'paused', 'needs_review', 'unknown', 'crash_uncertain'].includes(t.status);
        if (msg.requeue === true && (requeueable || t.status === 'queued')) {
          const clearedPolicy = root.BAMPolicyGuard?.clearPolicyFields
            ? root.BAMPolicyGuard.clearPolicyFields({})
            : { policy: false, policyBlocked: false, policyKind: '', policyBadge: '', remediationHint: '' };
          Object.assign(patch, clearedPolicy, {
            canRetryDropImages: false,
            errorClass: '',
            status: 'queued',
            startedAt: null,
            stage: msg.dropImages === true ? '已去图重排' : (requeueable ? '手动重新排队' : '排队中'),
            attempts: 0,
            freeRetries: 0,
            abortedRetries: 0,
            clicked: false,
            submittedAt: 0,
            mediaId: null,
            genIds: null,
            uncertain: false,
            resumePhase: '',
            error: '',
            unknown: false,
            avoid: [],
            account: null,
            accountName: ''
          });
          await update(t, patch, msg.dropImages === true ? '已去图重排' : '已编辑参数并重新排队');
          tick();
        } else {
          await update(t, patch, msg.dropImages === true ? '已去图更新参数' : '已编辑任务参数');
        }
        return { ok: true, task: slimFlowTaskView(t) };
      }
      case 'retry': {
        const t = await DB.getTask(msg.id); if (!t || (t.status !== 'failed' && t.status !== 'crash_uncertain')) throw Error('只能重试失败或中断待确认的任务');
        if (t.status !== 'crash_uncertain' && t.clicked && !msg.force) throw Error('这条任务已经点过生成，重试会再次扣点数');
        await update(t, { status: 'queued', startedAt: null, stage: '手动重新排队', attempts: 0, freeRetries: 0, clicked: false, submittedAt: 0, uncertain: false, resumePhase: '', error: '', unknown: false, account: null, accountName: '' }, '手动重新排队'); tick(); return true;
      }
      case 'retryProduct': case 'retryBatch': {
        // Re-queue the failed / crash_uncertain tasks of one product / one batch (same rules as retrying one by one).
        const hit = t => (t.status === 'failed' || t.status === 'crash_uncertain') && (msg.op === 'retryProduct' ? t.productId === msg.productId : (t.batchId || null) === (msg.batchId || null));
        let n = 0;
        for (const t of await DB.allTasks()) if (hit(t)) {
          await update(t, { status: 'queued', startedAt: null, stage: '手动重新排队', attempts: 0, freeRetries: 0, clicked: false, submittedAt: 0, uncertain: false, resumePhase: '', error: '', unknown: false, account: null, accountName: '' }, '手动重新排队'); n++;
        }
        tick(); return { retried: n };
      }
      case 'openFolder': {
        // Show a downloaded file of this product / batch in the system file manager.
        const want = (await DB.allTasks()).filter(t => t.status === 'done' && t.file && (msg.productId ? t.productId === msg.productId : t.batchId === msg.batchId));
        if (!want.length) throw Error('这里还没有已下载的文件');
        const targetFile = want[want.length - 1].file;
        let [d] = await api.downloads.search({ filename: targetFile }).catch(() => []);
        if (!d) {
          const allDl = await api.downloads.search({ limit: 500 }).catch(() => []);
          const norm = String(targetFile).replace(/\//g, '\\').toLowerCase();
          d = allDl.find(x => String(x.filename || '').replace(/\//g, '\\').toLowerCase() === norm);
        }
        if (d) { await api.downloads.show(d.id); return true; }
        // Download history cleared: Firefox forbids tabs.create('file:///...'), so open the default download folder instead.
        if (api.downloads.showDefaultFolder) { await api.downloads.showDefaultFolder(); return true; }
        throw Error('下载记录已清空，文件位于：' + targetFile.replace(/[\\/][^\\/]*$/, ''));
      }
      case 'redownload': {
        const t = await DB.getTask(msg.id); const ids = t ? [t.mediaId, t.remoteId, ...(t.genIds || [])].filter(Boolean) : [];
        if (!ids.length) throw Error('这条任务没有视频编号');
        const a = accounts[t.account]; if (!a) throw Error('账号不存在');
        if (a.busy) throw Error('该账号正在执行任务，请稍后');
        const email = getAccountEmail(t.account);
        let pollLease = null;
        if (typeof root.BAMGlobalScheduler?.tryAcquire === 'function') {
          const acq = root.BAMGlobalScheduler.tryAcquire({
            platformId: 'flow',
            containerId: t.account,
            emailKey: email,
            taskId: `flow_redownload_${t.id}`,
            kind: 'poll'
          });
          if (acq && !acq.ok) {
            const plat = acq.holder?.platformId ? `（${acq.holder.platformId}）` : '';
            throw Error(`该账号容器正在其他平台${plat}运行，请稍后再试`);
          }
          pollLease = acq?.lease || null;
        } else if (root.BAMGlobalScheduler?.isContainerBusy?.(t.account, email)) {
          throw Error('该账号容器正在其他平台运行，请稍后再试');
        }
        a.busy = true; activeAccountOps.add(t.account); let tab;
        try {
          tab = await ensureProject(t.account, await workerTab(t.account));
          if (pollLease && tab?.id != null) {
            root.BAMGlobalScheduler?.attachTab?.(pollLease.leaseId, tab.id, { releaseOnClose: false });
          }
          const filename = fileOf(t);
          t.filename = filename;
          if (!t.file) t.file = filename;
          const effDeliveryMode = resolveDeliveryMode(t.deliveryMode);
          const cloudHook = (effDeliveryMode === 'cloud' || effDeliveryMode === 'both') && hasCloudDeliver(deps.cloudDeliver)
            ? ((url, extra) => invokeCloudDeliver(deps.cloudDeliver, { ...t, deliveryMode: effDeliveryMode, platform: 'flow', filename, file: t.file || filename }, url, extra))
            : null;
          const r = await runner.redownload({ tabId: tab.id, cookieStoreId: t.account, mediaIds: ids, filename, resolution: (t.settings && t.settings.resolution) || '720p', cloudDeliver: cloudHook });
          if (r.ok) await update(t, { status: 'done', stage: '完成', file: r.file || '', cloudOnly: !!r.cloudOnly, cloudVideoUrl: r.cloudVideoUrl || t.cloudVideoUrl || '', videoUrl: r.url || null, mediaUrl: r.url || t.mediaUrl || null, error: '' }, '重新下载成功'); else throw Error(r.error);
          return r;
        } finally {
          activeAccountOps.delete(t.account);
          await release(a).catch(() => {});
          a.busy = false;
          await saveAccounts().catch(() => {});
          if (pollLease) root.BAMGlobalScheduler?.release?.(pollLease.leaseId);
        }
      }
      case 'previewUrl': {
        // Address to stream a finished video in the console (the player reads only what it shows: little memory).
        const t = await DB.getTask(msg.id); if (!t) throw Error('任务不存在');
        const valid = u => { const e = Number((String(u || '').match(/[?&]Expires=(\d+)/) || [])[1]); return !!u && (!e || e * 1000 > now() + 120000); };
        if (valid(t.videoUrl)) return t.videoUrl;
        const ids = [t.mediaId, t.remoteId, ...(t.genIds || [])].filter(Boolean);
        const a = accounts[t.account];
        if (!ids.length || !a) throw Error('这条视频没有在线地址');
        if (a.busy) throw Error('这个账号正在执行任务，稍后再预览');
        const email = getAccountEmail(t.account);
        let pollLease = null;
        if (typeof root.BAMGlobalScheduler?.tryAcquire === 'function') {
          const acq = root.BAMGlobalScheduler.tryAcquire({
            platformId: 'flow',
            containerId: t.account,
            emailKey: email,
            taskId: `flow_preview_${t.id}`,
            kind: 'poll'
          });
          if (acq && !acq.ok) {
            const plat = acq.holder?.platformId ? `（${acq.holder.platformId}）` : '';
            throw Error(`这个账号容器正在其他平台${plat}运行，稍后再预览`);
          }
          pollLease = acq?.lease || null;
        } else if (root.BAMGlobalScheduler?.isContainerBusy?.(t.account, email)) {
          throw Error('这个账号容器正在其他平台运行，稍后再预览');
        }
        a.busy = true; activeAccountOps.add(t.account);
        try {
          let tab = await within(workerTab(t.account), 60000, '打开账号标签');
          if (pollLease && tab?.id != null) {
            root.BAMGlobalScheduler?.attachTab?.(pollLease.leaseId, tab.id, { releaseOnClose: false });
          }
          if (t.projectUrl && !(tab.url || '').startsWith(t.projectUrl)) { tab = (await within(navigateTab(tab.id, withLang(t.projectUrl), 1500), 60000, '打开原项目')) || tab; }
          const url = await runner.videoUrl(tab.id, ids);
          if (!url) throw Error('暂时取不到这条视频的在线地址');
          await update(t, { videoUrl: url }); return url;
        } finally {
          activeAccountOps.delete(t.account);
          await release(a).catch(() => {});
          a.busy = false;
          await saveAccounts().catch(() => {});
          if (pollLease) root.BAMGlobalScheduler?.release?.(pollLease.leaseId);
          notify();
        }
      }
      case 'remove': {
        const t = await DB.getTask(msg.id); if (!t) return true;
        // Working right now: ask the worker to stop, it deletes the task itself (otherwise it would write the task back).
        if (workJobs.has(t.id)) { removeReq.add(t.id); stopReq.add(t.id); pauseReq.add(t.id); await update(t, { stage: '删除中：正在停止…' }, '请求删除'); return 'removing'; }
        if (active.has(t.id) && !msg.force) throw Error('任务正在执行，不能删除');
        active.delete(t.id);
        await deleteTaskRecord(t.id);
        return true;
      }
      case 'clearDone': {
        const all = await readAllTasksFast();
        const toDeleteNow = all.filter(t => t.status === 'done' && !workJobs.has(t.id) && !active.has(t.id));
        if (!toDeleteNow.length) return { deleted: 0 };
        await batchPurgeTaskRecords(toDeleteNow, all);
        notify();
        return { deleted: toDeleteNow.length };
      }
      case 'clearAll': {
        // Delete every task record (downloaded videos and the run log stay). Not while tasks are running unless force is true.
        const all = await readAllTasksFast();
        if (!msg.force) {
          const busy = all.filter(t => active.has(t.id));
          if (busy.length) throw Error(`有 ${busy.length} 条任务正在执行，请等它们完成或暂停后再清空`);
        }
        const toDeleteNow = [];
        for (const t of all) {
          if (msg.force && (workJobs.has(t.id) || active.has(t.id))) {
            removeReq.add(t.id);
            stopReq.add(t.id);
            pauseReq.add(t.id);
            if (workJobs.has(t.id)) {
              const copy = (await DB.getTask(t.id)) || { ...t };
              await update(copy, { stage: '删除中：正在停止…' }, '请求清空删除').catch(() => {});
            } else {
              active.delete(t.id);
              toDeleteNow.push(t);
            }
          } else {
            toDeleteNow.push(t);
          }
        }
        if (toDeleteNow.length) await batchPurgeTaskRecords(toDeleteNow, all);
        notify(); tick(); return { deleted: all.length };
      }
      default: throw Error('未知操作');
    }
  }
  const AUTO_KEEP_DONE = 500;
  async function batchPurgeTaskRecords(toDeleteList, allSnapshot = null) {
    if (!toDeleteList || !toDeleteList.length) return 0;
    const all = allSnapshot || await readAllTasksFast();
    const delSet = new Set(toDeleteList.map(t => t.id));
    for (const id of delSet) {
      deletedIds.add(id);
      const tm = setTimeout(() => deletedIds.delete(id), 10 * 60000);
      tm?.unref?.();
    }
    const remaining = all.filter(t => t && !delSet.has(t.id));
    const keepImgs = await collectProtectedFlowImageIds(remaining);
    const delImgs = [];
    for (const t of toDeleteList) {
      delImgs.push('video:' + t.id);
      for (const imgId of [t.imageId, t.endImageId, t.image3Id, t.image4Id]) {
        if (imgId && !keepImgs.has(imgId)) delImgs.push(imgId);
      }
    }
    const ids = [...delSet];
    if (DB.deleteTasks) await DB.deleteTasks(ids);
    else for (const id of ids) await DB.deleteTask(id);
    if (delImgs.length) {
      if (DB.deleteImages) await DB.deleteImages(delImgs).catch(() => {});
      else for (const imgId of [...new Set(delImgs)]) await DB.deleteImage(imgId).catch(() => {});
    }
    return ids.length;
  }
  // Automatic rolling retention for users who never clear completed history (keeps newest 500 done records; local .mp4 files stay untouched).
  async function autoTrimDoneTasks() {
    const all = await readAllTasksFast();
    const done = all.filter(t => t.status === 'done' && !workJobs.has(t.id) && !active.has(t.id));
    if (done.length <= AUTO_KEEP_DONE) return 0;
    done.sort((a, b) => ((b.doneAt || b.updatedAt || b.createdAt || 0) - (a.doneAt || a.updatedAt || a.createdAt || 0)) || ((b.seq || 0) - (a.seq || 0)));
    const nowTs = now();
    const hardCapOverflow = done.length > 1200 ? done.slice(800) : [];
    const agedOverflow = done.slice(AUTO_KEEP_DONE).filter(t => {
      const ts = t.doneAt || t.updatedAt || t.createdAt || 0;
      return !ts || (nowTs - ts) > 15 * 60000;
    });
    const toPurge = agedOverflow.length >= hardCapOverflow.length ? agedOverflow : hardCapOverflow;
    if (!toPurge.length) return 0;
    const n = await batchPurgeTaskRecords(toPurge, all);
    if (n > 0) {
      lg('info', 'background', null, null, `自动归档清理了 ${n} 条较早的已完成记录（本地已下载视频完好保留）`);
      notify();
    }
    return n;
  }
  // 1) A "done" task whose file is not really a video (old check) is reopened and its file deleted.
  // 2) Submitted tasks without a video file are re-downloaded through the account's tab.
  async function recoverDownloads() {
    await autoTrimDoneTasks().catch(() => {});
    const all = await readAllTasksFast();
    const cutoff = now() - 24 * 3600000;
    const recentDone = all
      .filter(t => t.status === 'done' && t.file && (!(t.doneAt || t.updatedAt) || (t.doneAt || t.updatedAt) >= cutoff))
      .slice(-150);
    const byFile = {};
    for (const t of recentDone) (byFile[t.file] = byFile[t.file] || []).push(t);
    for (const group of Object.values(byFile)) if (group.length > 1) for (const t of group) {
      const copy = (await DB.getTask(t.id)) || { ...t };
      await update(copy, { status: 'resume', stage: '继续：之前误记了别的账号的视频，重新下载自己的视频', file: null, error: '' }, '检测到与其他任务共用同一个文件，重新下载');
    }
    if (!recentDone.length || !api.downloads?.search) return;
    const normPath = p => String(p || '').replace(/\\/g, '/').toLowerCase();
    let dlByFile = null;
    try {
      const bulk = await api.downloads.search({ orderBy: ['-startTime'], limit: 500 });
      if (Array.isArray(bulk) && bulk.length) {
        dlByFile = new Map();
        for (const item of bulk) {
          const k = normPath(item?.filename);
          if (k && !dlByFile.has(k)) dlByFile.set(k, item);
        }
      }
    } catch (_) {}
    for (const rawT of recentDone) {
      if (rawT.status !== 'done' || !rawT.file) continue;
      let d = dlByFile ? dlByFile.get(normPath(rawT.file)) : null;
      if (!d && !dlByFile && recentDone.length <= 20) {
        [d] = await api.downloads.search({ filename: rawT.file }).catch(() => []);
      }
      if (d && d.mime && !/^video\//i.test(d.mime) && !/octet-stream/i.test(d.mime)) {
        await api.downloads.removeFile(d.id).catch(() => {}); await api.downloads.erase({ id: d.id }).catch(() => {});
        const copy = (await DB.getTask(rawT.id)) || { ...rawT };
        await update(copy, { status: 'resume', stage: '继续：之前下载到的不是视频，已删除，重新下载', file: null, error: '' }, '检测到错误文件（' + d.mime + '），已删除');
      }
    }
  }
  function connect() {
    loaded = load().then(syncAccounts).catch(e => lg('error', 'background', null, null, '启动加载失败：' + (e.message || e)));
    lg('info', 'background', null, null, '后台已启动');
    if (typeof root.addEventListener === 'function') {
      root.addEventListener('error', ev => lg('error', 'background', null, null, '后台脚本错误：' + ev.message, `${String(ev.filename || '').split('/').pop()}:${ev.lineno}`));
      root.addEventListener('unhandledrejection', ev => lg('error', 'background', null, null, '后台未处理的错误：' + ((ev.reason && ev.reason.message) || ev.reason), String(ev.reason && ev.reason.stack || '').split('\n').slice(0, 3).join(' < ')));
    }
    loaded.then(() => {
      sealSecrets().catch(e => lg('error', 'background', null, null, '加密保存密码失败：' + (e.message || e)));
      setTimeout(() => recoverDownloads().catch(() => {}), 4000);
      // Old failure notes from earlier versions: password problems → 不能用, other login failures → 登录失败 (no automatic re-login).
      const interruptedLogins = [];
      for (const [id, a] of Object.entries(accounts)) {
        if (isRecycled(id)) continue;
        // 2026-11-06: older versions marked empty/race password submissions ("输入密码" / hl reload) as 密码错误; reset once so they can log in.
        if (a && a.status === 'noAccess' && !a.pwdRecheck2 && /^不能用（密码(错误|不正确)或(密码)?已变更）$/.test(String(a.note || '')) && a.email && a.password) {
          Object.assign(a, { status: 'signedOut', enabled: true, note: '未登录 Flow', pwdRecheck2: true });
          continue;
        }
        if (!a || a.status === 'noAccess') continue;
        const note = String(a.note || '');
        // Only very old notes (before 登录失败 existed) are converted here. Current-version 登录失败 notes are left alone:
        // e.g. "没有看到密码错误提示" or "2FA 验证页长时间没有反应" are NOT proof that the account is dead.
        if (a.status !== 'loginFailed' && !/^登录失败：/.test(note) && /密码错误|密碼|密码不正确|密码验证超时|多次提交密码|邮箱无效|2FA/i.test(note) && !/没有看到密码错误/.test(note)) {
          Object.assign(a, { status: 'noAccess', enabled: false, note: '不能用（密码错误或已变更）' });
        } else if (/^(登录失败：)?(正在自动登录|自动登录中)/.test(note)) {
          // Login was only interrupted by a reload (not a real failure): back to 未登录 so it is tried again.
          Object.assign(a, { status: 'signedOut', note: '未登录 Flow' });
          if (a.email && a.password) interruptedLogins.push(id);
        } else if (a.status !== 'ok' && a.status !== 'loginFailed' && /^(自动登录失败|自动登录转人工|未读到 Flow 点数)/.test(note)) {
          Object.assign(a, { status: 'loginFailed', note: '登录失败：' + note.replace(/^自动登录(失败|转人工处理)?[：:]?/, ''), loginFailedAt: now() });
        }
      }
      saveAccounts().catch(() => {});
      setTimeout(() => dedupeAccounts().catch(() => {}), 3000);
      // Startup cleanup: sweep leftover bamWorker tabs from before the reload while strictly preserving
      // any workerTabs / busy accounts / active tasks that started during the first 1.5s!
      setTimeout(async () => {
        await sweepMarkedTabs(true).catch(() => {});
        if (interruptedLogins.length && settings.running) { await V.ready; enqueueLogins(interruptedLogins, { background: true }); }
      }, 1500);
      tick().catch(() => {});
    });
    // Idle Zero-Timer Sleep: no permanent 4s tick or 10min trim setIntervals!
    for (const ev of ['onCreated', 'onRemoved', 'onUpdated']) api.contextualIdentities[ev].addListener(scheduleAccountSync);
    if (api.storage && api.storage.onChanged && api.storage.onChanged.addListener) {
      api.storage.onChanged.addListener((changes, area) => {
        if ((!area || area === 'local') && changes && changes.bam_rebuild_prefs) scheduleAccountSync();
      });
    }
    if (api.tabs && api.tabs.onUpdated) {
      const autoCheckTimers = new Map();
      api.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
        if (!loaded || workerTabs.has(tabId) || changeInfo.status !== 'complete' || !tab || !tab.cookieStoreId) return;
        const cid = tab.cookieStoreId;
        if (isRecycled(cid)) return;
        const a = accounts[cid];
        if (!a || a.busy || !['signedOut', 'loginFailed', 'attention', 'unknown'].includes(a.status)) return;
        const u = String(tab.url || '');
        if (!/^https:\/\/(flow\.google\.com|labs\.google\/fx)\//i.test(u) || /\/about(\/|\?|$)/i.test(u)) return;
        if (autoCheckTimers.has(cid)) clearTimeout(autoCheckTimers.get(cid));
        autoCheckTimers.set(cid, setTimeout(async () => {
          autoCheckTimers.delete(cid);
          await loaded;
          if (workerTabs.has(tabId) || isRecycled(cid)) return;
          const curA = accounts[cid];
          if (!curA || curA.busy || !['signedOut', 'loginFailed', 'attention', 'unknown'].includes(curA.status)) return;
          const curT = await api.tabs.get(tabId).catch(() => null);
          if (!curT || workerTabs.has(tabId) || !/^https:\/\/(flow\.google\.com|labs\.google\/fx)\//i.test(curT.url || '') || /\/about(\/|\?|$)/i.test(curT.url || '')) return;
          curA.busy = true; activeAccountOps.add(cid); notify();
          try { await checkAccount(cid, curT); } catch (_) {}
          finally { activeAccountOps.delete(cid); curA.busy = false; await saveAccounts().catch(() => {}); notify(); tick(); }
        }, 1800));
      });
    }
  }
  // Saved sign-in data of one account (for other platforms that also sign in with Google, e.g. RunningHub / Dola).
  const accountInfo = async id => {
    let a = accounts[id];
    if (!a) { await syncAccounts().catch(() => {}); a = accounts[id]; }
    if (!a) {
      const kp = kpVault();
      if (kp && typeof kp.getForContainer === 'function') return kp.getForContainer(id, '');
      return null;
    }
    return withSecrets({ name: a.name, email: a.email || '', password: a.password || '', twoFactorCode: a.twoFactorCode || '' }, id);
  };
  const exportLegacyCreds = async () => {
    await loaded;
    if (V.dispatch) {
      const vs = await V.dispatch({ op: 'state' }).catch(() => null);
      if (vs?.locked) return [];
    } else if (V.isLocked()) {
      return [];
    }
    const out = [];
    for (const [id, a] of Object.entries(accounts)) {
      if (!a || (!a.email && !a.password)) continue;
      out.push({
        id,
        name: a.name || '',
        email: a.email || '',
        password: a.password ? await V.dec(a.password).catch(() => '') : '',
        twoFactorCode: a.twoFactorCode ? await V.dec(a.twoFactorCode).catch(() => '') : ''
      });
    }
    return out.filter(x => x.email || x.password);
  };
  const getLegacyCredSummary = async () => {
    await loaded;
    let count = 0, withPassword = 0;
    for (const a of Object.values(accounts)) {
      if (!a || (!a.email && !a.password)) continue;
      count++;
      if (a.password || a.twoFactorCode) withPassword++;
    }
    const vs = V.dispatch ? await V.dispatch({ op: 'state' }).catch(() => null) : null;
    return {
      count,
      withPassword,
      legacyVaultLocked: Boolean(vs?.locked),
      legacyVaultMode: vs?.mode || 'auto'
    };
  };
  const clearLegacyCreds = async () => {
    await loaded;
    let cleared = 0;
    for (const a of Object.values(accounts)) {
      if (!a) continue;
      if (a.password || a.twoFactorCode) {
        delete a.password;
        delete a.twoFactorCode;
        cleared++;
      }
    }
    if (cleared) await saveAccounts();
    return cleared;
  };
  const getEmailMap = () => {
    const m = {};
    for (const [id, a] of Object.entries(accounts)) {
      if (a && !isRecycled(id) && a.email) m[id] = a.email;
    }
    return m;
  };
  const sharedPool = {
    ready: () => Promise.resolve(loaded),
    getAccounts: () => visibleAccountsMap(),
    getSecretsForAccount: id => withSecrets(accounts[id] || {}, id),
    saveAccounts,
    getSettings: () => settings,
    ledger,
    registerBusyCounter,
    globalBusyCount,
    cap,
    registerWake,
    wakeAll: wakeAllSchedulers,
    canLaunchNow,
    msUntilNextLaunch,
    markLaunched,
    isBreakerOpen,
    getBreakerState: () => ({ open: isBreakerOpen(), openUntil: breakerOpenUntil, recoveryUntil: breakerRecoveryUntil, inRecovery: !isBreakerOpen() && now() < breakerRecoveryUntil, effectiveCap: cap() }),
    canStartNow: canLaunchNow,
    markStarted: () => markLaunched('flow'),
    proxyKey,
    underSameIpCap,
    isLoginCooling: a => !!(a && a.loginCooldownUntil && now() < a.loginCooldownUntil),
    isBusy: id => Boolean(accounts[id]?.busy),
    isContainerBusy: (id, email = '') => {
      if (!id) return false;
      const ek = email || getAccountEmail(id);
      if (typeof root.BAMGlobalScheduler?.isContainerBusy === 'function') {
        if (root.BAMGlobalScheduler.isContainerBusy(id, ek)) return true;
      }
      const a = accounts[id];
      if (a && a.busy) return true;
      if (loginQueue.running.has(id)) return true;
      for (const busyCid of active.values()) if (busyCid === id) return true;
      if (root.BAMNbBusyAccounts && root.BAMNbBusyAccounts().includes(id)) return true;
      if (root.BAMRhBusyAccounts && root.BAMRhBusyAccounts().includes(id)) return true;
      if (root.BAMRhWorkingAccounts && root.BAMRhWorkingAccounts().includes(id)) return true;
      if (root.BAMColabActiveAccounts && root.BAMColabActiveAccounts().includes(id)) return true;
      if (root.BAMGptBusyAccounts) {
        const gptBusy = root.BAMGptBusyAccounts();
        if (gptBusy && (typeof gptBusy.has === 'function' ? gptBusy.has(id) : Array.isArray(gptBusy) && gptBusy.includes(id))) return true;
      }
      return false;
    },
    resetProject: async id => {
      const a = accounts[id];
      if (!a) return;
      a.projectUrl = null;
      a.projectUseCount = 0;
      a.projectDay = null;
      a.projectBatchId = null;
      await saveAccounts();
    },
    notify,
    log: lg,
    humanizeTabErr,
    isHostPermErr,
    hasQueuedVideoTasks: async () => {
      const all = await readAllTasksFast();
      return all.some(t => t && (t.status === 'queued' || t.status === 'resume'));
    },
    prepareProjectTab: async (id, task) => {
      if (isRecycled(id)) throw Object.assign(Error('账号已在回收站'), { requeue: true, free: true });
      const a = accounts[id];
      if (!a) throw Object.assign(Error('账号容器不存在'), { requeue: true, free: true });
      let tab;
      try {
        tab = await within(workerTab(id, true), 60000, '打开账号标签');
        ({ tab } = await within(checkAccount(id, tab, { leaseHeld: true }), 75000, '检查账号状态'));
      } catch (e) {
        throw Object.assign(e, { requeue: true, free: true });
      }
      if (a.loginCooldownUntil && now() < a.loginCooldownUntil) {
        throw Object.assign(Error('账号刚完成登录，冷却中'), { requeue: true, free: true });
      }
      if (['unusual', 'signedOut', 'noAccess', 'attention'].includes(a.status)) {
        throw Object.assign(Error(a.note || '账号状态不可用'), { requeue: true, free: true });
      }
      let reused = false;
      try {
        const prep = await within(reuseOrFreshProject(id, tab, task), 120000, '打开并准备 Flow 项目');
        tab = prep.tab;
        reused = prep.reused;
        a.failStreak = 0;
      } catch (e) {
        if (e.onboarding) Object.assign(a, { status: 'attention', note: ONBOARD_NOTE, checkedAt: now() + 365 * 86400000 });
        else if (UNUSABLE.test(String(e.message))) Object.assign(a, { status: 'noAccess', enabled: false, note: UNUSABLE_NOTE });
        else {
          a.failStreak = (a.failStreak || 0) + 1;
          const mins = a.failStreak === 1 ? 3 : a.failStreak === 2 ? 10 : 30;
          Object.assign(a, { status: 'unusual', unusualUntil: now() + mins * 60000, note: `这次没进入 Flow 项目（第 ${a.failStreak} 次），暂停 ${mins} 分钟（${new Date(now() + mins * 60000).toTimeString().slice(0, 5)} 恢复）` });
        }
        await saveAccounts();
        lg('error', 'project', { id, name: a.name, lastUrl: (tab && tab.url) || a.lastUrl }, task, '进入 Flow 项目失败：' + (e.message || e), `账号状态变为：${a.status}`);
        throw Object.assign(e, { requeue: true, free: true });
      }
      return { tab, account: a, reused };
    },
    openExistingProjectTab: async (id, projectUrl) => {
      if (isRecycled(id)) throw Error('账号已在回收站');
      let tab = await within(workerTab(id), 60000, '打开账号标签');
      if (projectUrl && !(tab.url || '').startsWith(projectUrl)) {
        tab = (await within(navigateTab(tab.id, withLang(projectUrl), 1500), 60000, '打开原项目')) || tab;
      } else {
        tab = await ensureProject(id, tab);
      }
      return tab;
    },
    releaseAccount: async id => {
      const a = accounts[id];
      if (!a) return;
      await release(a).catch(() => {});
      a.busy = false;
      await saveAccounts();
      notify();
      wakeAllSchedulers();
    },
    restUnusual: (id, why) => {
      const a = accounts[id];
      if (a) restUnusual(a, why || 'Flow 拒绝生成（异常活动）', id);
    },
    markHumanNeeded: async (id, human) => {
      const a = accounts[id];
      if (!a) return;
      Object.assign(a, { status: 'attention', note: human === 'rights' ? RIGHTS_NOTE : ONBOARD_NOTE, checkedAt: now() + 365 * 86400000 });
      await saveAccounts();
      notify();
    },
    showProjectTab: async (id, projectUrl) => {
      const a = accounts[id];
      if (!a) throw Error('账号不存在');
      const url = withLang(projectUrl || a.projectUrl || FLOW_HOME);
      const windowId = await hostWindow();
      const containerTabs = await api.tabs.query({ cookieStoreId: id }).catch(() => []);
      const existing = containerTabs.find(t => !t.pinned && /^https:\/\/(flow\.google\.com|labs\.google(\/|$)|[^/]+\.labs\.google(\/|$))/i.test(String(t.url || '')));
      if (existing) {
        if (existing.hidden) await api.tabs.show([existing.id]).catch(() => {});
        await unmark(existing.id);
        if (a.workerTabId === existing.id && !a.busy) { a.ownTab = false; a.workerTabId = null; await saveAccounts(); }
        await api.tabs.update(existing.id, { active: true, ...(projectUrl ? { url } : {}) });
        if (existing.windowId) await api.windows.update(existing.windowId, { focused: true }).catch(() => {});
        return existing.id;
      }
      const created = await api.tabs.create({ windowId, url, cookieStoreId: id, active: true });
      return created.id;
    },
    sweepMarkedTabs: force => sweepMarkedTabs(force),
    closeIdleTabs: () => closeIdleTabs(),
    hasBusyAccounts: () => Object.values(accounts).some(a => a && a.busy)
      || active.size > 0
      || downloadingTasks.size > 0
      || loginQueue.running.size > 0
      || loginQueue.waiting.length > 0
  };
  function disconnect() {
    stopTickInterval();
    clearCooldownTimer();
    if (tickWakeTimer) { clearTimeout(tickWakeTimer); tickWakeTimer = null; }
    if (wakeTimer) { clearTimeout(wakeTimer); wakeTimer = null; }
    if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
    if (notifyTimer) { clearTimeout(notifyTimer); notifyTimer = null; }
    if (exportTimer) { clearTimeout(exportTimer); exportTimer = null; }
    try { unregPlatform?.(); } catch (_) {}
    unregPlatform = null;
    try { unregWake?.(); } catch (_) {}
    unregWake = null;
    root.BAMContainerCoordinator?.unregisterProvider?.('flow');
  }
  root.BAMGlobalScheduler?.configure?.({
    now,
    getCap: () => cap(),
    getLoginCap: () => getSchedulerSettings().loginConcurrency,
    ...(deps.startGapMinMs != null || deps.startGapMaxMs != null ? { rollLaunchGapMs: () => rollLocalLaunchGapMs() } : {}),
    rollLoginGapMs: () => getSchedulerSettings().loginStartDelayMs,
    getCheckCap: () => getSchedulerSettings().checkConcurrency,
    rollCheckGapMs: () => getSchedulerSettings().checkStartDelayMs,
    isBreakerOpen: () => isBreakerOpen(),
    isBypassStagger: () => isGlobalLaunchGateBypassed(),
    getEmailForContainer: getAccountEmail,
    log: (lvl, msg, extra) => lg(lvl || 'info', 'scheduler', null, null, String(msg || ''), extra || ''),
    browserApi: api
  });
  if (typeof root.BAMGlobalScheduler?.registerPlatform === 'function') {
    unregPlatform = root.BAMGlobalScheduler.registerPlatform({
      id: 'flow',
      priority: 1,
      costWeight: 1,
      isEnabled: () => !!settings.running,
      hasPendingWork: () => active.size > 0 || downloadingTasks.size > 0,
      nextRetryAt: () => earliestCooldownMs(),
      onWake: () => {
        tick().catch(() => {});
        if (loginQueue.waiting.length && !(loginQueue.background && !settings.running)) pumpLoginQueue();
      }
    });
  }
  unregWake = root.BAMGlobalScheduler?.registerWake?.('flow', () => {
    tick().catch(() => {});
    if (loginQueue.waiting.length && !(loginQueue.background && !settings.running)) pumpLoginQueue();
  }) || null;
  root.BAMSharedPool = sharedPool;
  root.BAMContainerCoordinator?.registerProvider?.('flow', () => ({
    busyIds: [...new Set([...Object.entries(accounts).filter(([, a]) => a?.busy).map(([id]) => id), ...loginQueue.running])],
    emailsById: getEmailMap()
  }));
  // Pure Flow active generation task count (no duplicate counting of loginQueue / RunningHub / NanoBanana)
  const activeCount = () => active.size;
  return { connect, dispatch, disconnect, accountInfo, exportLegacyCreds, getLegacyCredSummary, clearLegacyCreds, getEmailMap, concurrency: () => getSchedulerSettings().loginConcurrency, activeCount, sharedPool, datedFileOf, sweepMarkedTabs, closeIdleTabs };
}
root.BAMFlowTasks = { createFlowTasks };
})(typeof globalThis === 'object' ? globalThis : this);
