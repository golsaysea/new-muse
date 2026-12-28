/* Google Vids 任务引擎（后台）：队列调度 + 多账号轮询 + 月度秒数配额账本 + 1秒纯接口配额检测 + 三级免密自动登录。
 * 账号复用现有 Google 容器池（与 Flow 共用容器和登录态），启用开关与月度额度账本独立：
 * - Google Vids 实测按秒计费，默认每号每月 250 秒（MONTHLY_SECONDS = 250，limitMode = 'seconds'，以服务端 quotaSummary RPC 返回为准），剩余不足 3 秒自动标记配额耗尽；保留 usedClips/limitClips 兼容字段；
 * - 规格经 BAMPlatforms.vids 严格归一：720p 锁死、单次 1 条、内置 Omni、16:9 / 9:16、3~15 秒全 13 档（图生不设 10 秒上限）；
 * - 持久化走现有 BAMFlowDB KV（vidsTasksMap / vidsAccountsMap / vidsSettings）；
 * - 支持 ~1 秒纯接口配额检测（优先 checkAccountFast，失败无缝回退标签页探测）与 Google 三级免密优先登录（loginAccounts）。 */
(function (root) {
  'use strict';

  const VIDS_URL = 'https://docs.google.com/videos';
  const VIDS_CREATE_URL = 'https://docs.google.com/videos/create';
  const MONTHLY_CLIPS = 6;
  const MONTHLY_SECONDS = 250;
  const MIN_DURATION = 3;
  const MAX_DURATION = 15;
  const LOCKED_RESOLUTION = '720p';
  const LOCKED_COUNT = 1;
  const LOCKED_MODEL = 'Omni 1.2 Flash';
  const MAX_REFS = 7;

  const TASKS_KV_KEY = 'vidsTasksMap';
  const ACCOUNTS_KV_KEY = 'vidsAccountsMap';
  const SETTINGS_KV_KEY = 'vidsSettings';

  const ACTIVE = new Set(['running', 'downloading']);
  const MAX_PREP_ATTEMPTS = 3; // 未点生成前失败：自动换号重试上限
  const MAX_ASPECT_RETRIES = 2; // 比例不符（aspect_mismatch）：不伪退款，换新文档/账号有界自动纠偏重跑上限
  const MAX_GEN_RETRIES = 1; // 生成报错（出了点问题/接口错误）：原地重试仍失败后，退回本地预扣并最多受控换号重跑 1 次
  const MAX_BATCH_TASKS = 500;
  const MAX_TOTAL_TASKS = 5000;
  const MAX_PROMPT_CHARS = 20000;
  const MAX_LIMIT = 100000;

  const meta = () => root.BAMPlatforms?.vids || null;
  function fallbackEmailKey(rawEmail) {
    const s = String(rawEmail || '').trim().toLowerCase();
    const at = s.indexOf('@');
    if (at <= 0 || at !== s.lastIndexOf('@')) return '';
    let u = s.slice(0, at).trim();
    let d = s.slice(at + 1).trim();
    if (!u || !d || d.includes(' ')) return '';
    if (d === 'googlemail.com') d = 'gmail.com';
    u = u.split('+')[0];
    if (d === 'gmail.com') u = u.replace(/\./g, '');
    return u ? `${u}@${d}` : '';
  }
  const emailKey = raw => (typeof root.BAMModel?.emailKey === 'function'
    ? root.BAMModel.emailKey(raw)
    : fallbackEmailKey(raw));
  const finiteNum = (v, d = 0) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
  };
  const monthKeyOf = (now = Date.now()) => {
    const m = meta();
    if (m && typeof m.monthKey === 'function') return m.monthKey(now);
    const d = new Date(now);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  };
  const defaultLimitOf = (now = Date.now()) => {
    const m = meta();
    if (m && typeof m.defaultLimit === 'function') return m.defaultLimit(now);
    return { limitClips: MONTHLY_CLIPS, limitSeconds: MONTHLY_SECONDS, limitMode: 'seconds' };
  };
  const parseSec = v => {
    const m = meta();
    if (m && typeof m.parseSec === 'function') return m.parseSec(v);
    const n = parseInt(String(v ?? '').replace(/[^\d]/g, ''), 10);
    return Number.isFinite(n) && n > 0 ? Math.max(MIN_DURATION, Math.min(MAX_DURATION, n)) : 8;
  };
  const resolveMode = (raw, imageCount) => {
    const n = Number(imageCount) || 0;
    if (n >= 2) return 'create';
    const m = meta();
    if (m && typeof m.resolveMode === 'function') return m.resolveMode(raw, n);
    const s = String(raw ?? '').trim().toLowerCase();
    if (/添加动画|图生|animate|image/.test(s)) return 'animate';
    if (/文生|创建|create|text/.test(s)) return 'create';
    return n === 1 ? 'animate' : 'create';
  };
  function normalizeParams(raw = {}) {
    const m = meta();
    const imageCount = Number(raw.imageCount) || 0;
    const rawDuration = raw.duration ?? raw.durationSec;
    if (m && typeof m.normalize === 'function') {
      const n = m.normalize({
        mode: raw.mode,
        aspect: raw.aspect,
        duration: rawDuration,
        resolution: raw.resolution,
        count: raw.count,
        model: raw.model,
        imageCount
      });
      const sec = parseSec(n.duration);
      return {
        model: n.model || LOCKED_MODEL,
        mode: resolveMode(n.mode, imageCount),
        aspect: n.aspect === '16:9' ? '16:9' : '9:16',
        resolution: LOCKED_RESOLUTION,
        count: LOCKED_COUNT,
        duration: `${sec}秒`,
        durationSec: sec
      };
    }
    const sec = parseSec(rawDuration);
    return {
      model: LOCKED_MODEL,
      mode: resolveMode(raw.mode, imageCount),
      aspect: raw.aspect === '16:9' ? '16:9' : '9:16',
      resolution: LOCKED_RESOLUTION,
      count: LOCKED_COUNT,
      duration: `${sec}秒`,
      durationSec: sec
    };
  }
  function validateParams({ prompt, mode, imageCount } = {}) {
    const m = meta();
    if (m && typeof m.validateParams === 'function') {
      return m.validateParams({ prompt, mode, imageCount });
    }
    const n = Number(imageCount) || 0;
    if (!String(prompt ?? '').trim()) return { ok: false, error: '提示词必填（Vids 文生/图生都要写提示词）' };
    const resolved = resolveMode(mode, n);
    if (resolved === 'animate' && n < 1) return { ok: false, error: '图生视频必须有图（请加图片，或把生成方式改成文生视频/自动）' };
    if (n > MAX_REFS) return { ok: false, error: `参考图最多 ${MAX_REFS} 张（当前 ${n} 张），请删减` };
    return { ok: true, mode: resolved };
  }

  // ---- 纯逻辑（可离线测）----
  function rollMonth(a, now = Date.now()) {
    const key = monthKeyOf(now);
    if (a.month !== key) {
      a.month = key;
      a.usedClips = 0;
      a.usedSeconds = 0;
      a.quotaExhausted = false;
      a.remainingSeconds = null;
      a.resetAt = null;
      a.serverQuotaText = '';
      a.via = '';
      if (!a.limitCustom) {
        const def = defaultLimitOf(now);
        a.limitMode = def.limitMode || 'seconds';
        a.limitSeconds = def.limitSeconds || MONTHLY_SECONDS;
        a.limitClips = def.limitClips || MONTHLY_CLIPS;
      }
      if (a.state === 'quota') {
        a.state = 'healthy';
        a.note = '';
        a.error = '';
      }
    }
    if (!a.limitCustom) {
      const def = defaultLimitOf(now);
      if (a.limitMode !== 'seconds') a.limitMode = def.limitMode || 'seconds';
      if (!(Number(a.limitSeconds) > 0)) a.limitSeconds = def.limitSeconds || MONTHLY_SECONDS;
      if (!(Number(a.limitClips) > 0)) a.limitClips = def.limitClips || MONTHLY_CLIPS;
    }
    return a;
  }

  function remaining(a) {
    if (!a || a.quotaExhausted === true || a.state === 'quota') {
      return { clips: 0, seconds: 0 };
    }
    const clampNonNeg = (v, fallback = 0) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? Math.min(n, MAX_LIMIT) : fallback;
    };
    const limitClips = clampNonNeg(a.limitClips, MONTHLY_CLIPS);
    const usedClips = clampNonNeg(a.usedClips, 0);
    const limitSeconds = clampNonNeg(a.limitSeconds, MONTHLY_SECONDS);
    const usedSeconds = clampNonNeg(a.usedSeconds, 0);
    const hasServerRem = a.remainingSeconds != null && a.remainingSeconds !== '' && Number.isFinite(Number(a.remainingSeconds));
    return {
      clips: Math.max(0, Math.floor(limitClips) - Math.floor(usedClips)),
      seconds: hasServerRem
        ? Math.max(0, Math.floor(Number(a.remainingSeconds)))
        : Math.max(0, Math.floor(limitSeconds) - Math.floor(usedSeconds))
    };
  }

  function canAfford(a, sec = 8) {
    if (!a || a.quotaExhausted === true || a.state === 'quota') return false;
    const needSec = Math.max(MIN_DURATION, Number(sec) || MIN_DURATION);
    if (a.remainingSeconds != null && a.remainingSeconds !== '' && Number.isFinite(Number(a.remainingSeconds))) {
      return Math.floor(Number(a.remainingSeconds)) >= needSec;
    }
    const r = remaining(a);
    return a.limitMode === 'seconds' ? r.seconds >= needSec : r.clips >= 1;
  }

  const ACCOUNT_COOLDOWN_MS = 5 * 60 * 1000;

  function assertValidMediaBlob(raw, label = '媒体文件') {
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

  function maybeRecoverResetAt(a) {
    if (!a) return false;
    let changed = false;
    const nowMs = Date.now();
    if (a.cooldownUntil && nowMs >= Number(a.cooldownUntil)) {
      a.cooldownUntil = 0;
      if (a.state === 'cooldown') {
        a.state = 'healthy';
        a.note = '';
        a.error = '';
      }
      changed = true;
    }
    if (a.resetAt) {
      const ts = Number(a.resetAt);
      if (Number.isFinite(ts) && ts > 0) {
        const resetMs = ts < 1e12 ? ts * 1000 : ts;
        if (nowMs >= resetMs && (a.quotaExhausted === true || a.state === 'quota')) {
          a.quotaExhausted = false;
          a.state = 'healthy';
          a.usedSeconds = 0;
          a.remainingSeconds = null;
          a.resetAt = null;
          a.note = '';
          a.error = '';
          changed = true;
        }
      }
    }
    return changed;
  }

  function isHealthyForTask(entry, task) {
    if (!entry || entry.dupOf) return false;
    const a = entry.ledger;
    if (!a || a.enabled === false) return false;
    maybeRecoverResetAt(a);
    if (a.cooldownUntil && Date.now() < Number(a.cooldownUntil)) return false;
    if (a.state && a.state !== 'healthy') return false;
    if (a.quotaExhausted === true || a.signedIn === false) return false;
    if (['signedOut', 'noAccess', 'loginFailed', 'attention', 'unusual'].includes(entry.flowStatus)) return false;
    const needSec = Math.max(MIN_DURATION, Number(task?.durationSec) || MIN_DURATION);
    if (a.remainingSeconds != null && a.remainingSeconds !== '' && Number.isFinite(Number(a.remainingSeconds))) {
      return Math.floor(Number(a.remainingSeconds)) >= needSec;
    }
    return canAfford(a, needSec);
  }

  // entry: 合并后的账号视图 {id, enabled, busy, flowBusy, flowStatus, dupOf, ledger}
  function eligible(entry, task) {
    if (!isHealthyForTask(entry, task)) return false;
    if (entry.busy || entry.flowBusy) return false; // 同容器不与 Flow / 其他平台并发
    return true;
  }

  function pickFrom(list, task, sharedPool = null) {
    const tried = new Set(task.triedAccounts || []);
    const ok = list.filter(e => {
      if (!eligible(e, task)) return false;
      const knownMail = e.email || e.ledger?.email || '';
      if (root.BAMGlobalScheduler?.isContainerBusy?.(e.id, knownMail)) return false;
      if (root.BAMContainerCoordinator?.isBusyElsewhere?.(e.id, knownMail, 'vids')) return false;
      if (sharedPool && typeof sharedPool.isBusy === 'function') {
        try { if (sharedPool.isBusy(e.id)) return false; } catch (_) {}
      }
      return true;
    });
    const fresh = ok.filter(e => !tried.has(e.id));
    const pool = fresh.length ? fresh : ok;
    // Verified signed-in / ready accounts strictly prioritized over unchecked unknown accounts
    const rank = e => (e.ledger?.signedIn === true || e.ledger?.everLoggedIn === true || e.flowStatus === 'ok') ? 0 : 1;
    pool.sort((x, y) => (rank(x) - rank(y)) || ((x.ledger.lastUsedAt || 0) - (y.ledger.lastUsedAt || 0)));
    return pool[0] || null;
  }

  // 把新建页的 products / redo 摊平成任务条目（redo 沿用原任务的批次/产品/片段，版本号 +1）
  function flattenProducts(msg, existing = []) {
    const items = [];
    const products = Array.isArray(msg.products) ? msg.products : [];
    products.forEach((p, pi) => {
      const segs = Array.isArray(p.segments) ? p.segments : [];
      segs.forEach((g, si) => {
        items.push({
          productIndex: pi,
          productName: p.name || `任务${pi + 1}`,
          segIndex: si + 1,
          segCount: segs.length,
          version: 1,
          name: g.name || '',
          imageId: g.imageId || null,
          imageIds: Array.isArray(g.imageIds) ? g.imageIds.filter(Boolean) : [g.imageId].filter(Boolean),
          imageName: g.imageName || '',
          prompt: g.prompt || '',
          duration: g.duration ?? g.durationSec,
          aspect: g.aspect,
          resolution: g.resolution,
          count: g.count,
          mode: g.mode || msg.settings?.mode,
          deliveryMode: g.deliveryMode || p.deliveryMode || msg.deliveryMode || '',
          uploadToDrive: g.uploadToDrive ?? p.uploadToDrive ?? msg.uploadToDrive,
          driveFolder: g.driveFolder || p.driveFolder || msg.driveFolder || '',
          autoSendToReview: g.autoSendToReview ?? p.autoSendToReview ?? msg.autoSendToReview,
          remoteOwned: g.remoteOwned ?? p.remoteOwned ?? msg.remoteOwned ?? msg.remote
        });
      });
    });
    for (const r of msg.redo || []) {
      const orig = existing.find(t => t.id === r.of);
      items.push({
        redoOf: r.of || '',
        batchId: orig?.batchId,
        batchName: orig?.batchName,
        productId: orig?.productId,
        productIndex: orig ? (orig.productNo || 1) - 1 : products.length,
        productName: orig?.productName || r.productName || '重做任务',
        segIndex: orig?.segIndex || 1,
        segCount: orig?.segCount || 1,
        version: (orig?.version || 1) + 1,
        name: r.name || '',
        imageId: r.imageId || orig?.imageId || null,
        imageIds: Array.isArray(r.imageIds) && r.imageIds.length
          ? r.imageIds.filter(Boolean)
          : (orig?.imageIds || [r.imageId].filter(Boolean)),
        imageName: r.imageName || orig?.imageName || '',
        prompt: r.prompt || orig?.prompt || '',
        duration: r.duration ?? r.durationSec ?? orig?.duration,
        aspect: r.aspect || orig?.aspect,
        resolution: r.resolution || orig?.resolution,
        count: r.count || orig?.count,
        mode: r.mode || orig?.mode || msg.settings?.mode,
        deliveryMode: r.deliveryMode || orig?.deliveryMode || msg.deliveryMode || '',
        uploadToDrive: r.uploadToDrive ?? orig?.uploadToDrive ?? msg.uploadToDrive,
        driveFolder: r.driveFolder || orig?.driveFolder || msg.driveFolder || '',
        autoSendToReview: r.autoSendToReview ?? orig?.autoSendToReview ?? msg.autoSendToReview,
        remoteOwned: r.remoteOwned ?? orig?.remoteOwned ?? msg.remoteOwned ?? msg.remote
      });
    }
    return items;
  }

  function createVidsTasks(first = {}, second = null) {
    const opts = (second && typeof second === 'object')
      ? { ...second, api: second.api || first }
      : (first && typeof first === 'object' ? first : {});
    const api = opts.api || root.browser || null;
    const db = opts.db || root.BAMFlowDB;
    const flowTasks = opts.flowTasks || null;
    const rawLog = opts.log || null;
    const injectedRunner = opts.runner || null;
    const cloudDeliver = hasCloudDeliver(opts.cloudDeliver) ? opts.cloudDeliver : null;

    const runner = injectedRunner || (root.BAMVidsRunner ? root.BAMVidsRunner.createVidsRunner(api) : null);
    if (runner && typeof runner.connect === 'function') runner.connect();

    let tasks = [];
    let ledger = {}; // cookieStoreId -> 账本记录
    let settings = { running: true, visibleTab: false };
    let loaded = false, loadPromise = null, pumping = false, pollTimer = null, cooldownTimer = null, needsIdleSweep = false;
    let paceTimer = null;
    let unregPlatform = null;
    let unregWake = null;
    let checkStopRequested = false;
    async function acquireSchedulerLease(req, opts = {}) {
      const sched = root.BAMGlobalScheduler;
      if (!sched) return { ok: true, lease: null };
      if (typeof sched.acquire === 'function') return sched.acquire(req, opts);
      if (typeof sched.tryAcquire === 'function') return sched.tryAcquire(req);
      return { ok: true, lease: null };
    }
    let tasksFlushPromise = null, tasksFlushDirty = false;
    let ledgerFlushPromise = null, ledgerFlushDirty = false;
    const busyAccounts = new Set();
    const runningIds = new Set();
    const cancelReq = new Set(), pauseReq = new Set(), removedIds = new Set();
    const refreshTimers = new Set();

    const log = (lvl, msg) => {
      if (typeof rawLog === 'function') {
        try { rawLog(lvl, `[Google Vids] ${msg}`); } catch (_) {}
      }
    };
    function notify(scope = 'all') {
      try { api?.runtime?.sendMessage({ event: 'bam.vids.changed' }).catch(() => {}); } catch (_) {}
      try { api?.runtime?.sendMessage({ event: 'bam.state.dirty', scope, platform: 'vids' }).catch(() => {}); } catch (_) {}
    }

    // 单飞合并写入 KV，防多任务并发更新时后发先至覆盖最新快照
    async function persistTasksMap() {
      if (!db || typeof db.set !== 'function') return;
      tasksFlushDirty = true;
      if (tasksFlushPromise) return tasksFlushPromise;
      tasksFlushPromise = (async () => {
        while (tasksFlushDirty) {
          tasksFlushDirty = false;
          const map = {};
          for (const t of tasks) {
            if (t && t.id && !removedIds.has(t.id)) map[t.id] = { ...t };
          }
          await db.set(TASKS_KV_KEY, map).catch(err => { globalThis.__bamSwallow?.('vids-tasks:persistTasksMap', err); });
        }
      })().finally(() => { tasksFlushPromise = null; });
      return tasksFlushPromise;
    }

    async function persistAccountsMap() {
      if (!db || typeof db.set !== 'function') return;
      ledgerFlushDirty = true;
      if (ledgerFlushPromise) return ledgerFlushPromise;
      ledgerFlushPromise = (async () => {
        while (ledgerFlushDirty) {
          ledgerFlushDirty = false;
          const map = {};
          for (const [id, rec] of Object.entries(ledger)) {
            if (id && rec) {
              const { busy: _b, ...rest } = rec;
              if (rest.status === 'busy') delete rest.status;
              map[id] = rest;
            }
          }
          await db.set(ACCOUNTS_KV_KEY, map).catch(err => { globalThis.__bamSwallow?.('vids-tasks:persistAccountsMap', err); });
        }
      })().finally(() => { ledgerFlushPromise = null; });
      return ledgerFlushPromise;
    }

    async function saveTask(t) {
      if (!t || !t.id || removedIds.has(t.id)) return;
      t.updatedAt = Date.now();
      await persistTasksMap();
      notify();
    }
    async function saveLedger() {
      await persistAccountsMap();
      notify();
    }
    async function saveSettings() {
      if (!db || typeof db.set !== 'function') return;
      await db.set(SETTINGS_KV_KEY, settings).catch(err => { globalThis.__bamSwallow?.('vids-tasks:saveSettings', err); });
    }

    function ensureLedger(id, now = Date.now()) {
      if (!ledger[id]) {
        ledger[id] = {
          id,
          month: '',
          usedClips: 0,
          usedSeconds: 0,
          ...defaultLimitOf(now),
          limitCustom: false,
          enabled: true,
          state: 'healthy',
          signedIn: undefined,
          quotaExhausted: false,
          remainingSeconds: null,
          resetAt: null,
          serverQuotaText: '',
          via: '',
          checkedAt: 0,
          note: '',
          error: '',
          lastUsedAt: 0
        };
      }
      return rollMonth(ledger[id], now);
    }

    async function load() {
      if (loaded) return;
      if (loadPromise) return loadPromise;
      loadPromise = (async () => {
        const [savedTasksRaw, savedAccountsRaw, savedSettings] = await Promise.all([
          db && typeof db.get === 'function' ? db.get(TASKS_KV_KEY).catch(err => { globalThis.__bamSwallow?.('vids-tasks:loadTasks', err); return null; }) : Promise.resolve(null),
          db && typeof db.get === 'function' ? db.get(ACCOUNTS_KV_KEY).catch(err => { globalThis.__bamSwallow?.('vids-tasks:loadAccounts', err); return null; }) : Promise.resolve(null),
          db && typeof db.get === 'function' ? db.get(SETTINGS_KV_KEY).catch(err => { globalThis.__bamSwallow?.('vids-tasks:loadSettings', err); return null; }) : Promise.resolve(null)
        ]);
        const savedTasks = Array.isArray(savedTasksRaw)
          ? savedTasksRaw
          : (savedTasksRaw && typeof savedTasksRaw === 'object' ? Object.values(savedTasksRaw) : []);
        const seen = new Set();
        tasks = savedTasks
          .filter(t => t && t.id && !seen.has(t.id) && seen.add(t.id))
          .slice(0, MAX_TOTAL_TASKS);

        const savedAccounts = Array.isArray(savedAccountsRaw)
          ? savedAccountsRaw
          : (savedAccountsRaw && typeof savedAccountsRaw === 'object'
            ? Object.entries(savedAccountsRaw).map(([id, rec]) => (rec && typeof rec === 'object' ? { id, ...rec } : null))
            : []);
        let ledgerHealed = false;
        for (const a of savedAccounts) {
          if (!a || !a.id) continue;
          if (a.status === 'busy' || a.busy === true) ledgerHealed = true;
          for (const k of ['usedClips', 'usedSeconds', 'limitClips', 'limitSeconds']) {
            a[k] = Math.min(MAX_LIMIT, Math.max(0, finiteNum(a[k])));
          }
          a.checkedAt = Math.max(0, finiteNum(a.checkedAt, 0));
          if (a.remainingSeconds != null && a.remainingSeconds !== '') {
            const rs = Number(a.remainingSeconds);
            a.remainingSeconds = Number.isFinite(rs) && rs >= 0 ? Math.floor(rs) : null;
          } else {
            a.remainingSeconds = null;
          }
          if (a.resetAt != null && a.resetAt !== '') {
            const rt = Number(a.resetAt);
            a.resetAt = Number.isFinite(rt) && rt > 0 ? Math.floor(rt) : null;
          } else {
            a.resetAt = null;
          }
          a.quotaExhausted = !!a.quotaExhausted || a.state === 'quota' || (a.remainingSeconds != null && a.remainingSeconds < MIN_DURATION);
          a.serverQuotaText = String(a.serverQuotaText || '');
          a.via = String(a.via || '');
          a.everLoggedIn = Boolean(a.everLoggedIn || a.signedIn === true);
          delete a.busy;
          if (a.status === 'busy') delete a.status;
          ledger[a.id] = rollMonth(a);
        }

        if (savedSettings && typeof savedSettings === 'object') {
          settings = { ...settings, ...savedSettings };
        }

        // 3-Phase WAL Crash Recovery:
        // Phase 3 (mediaUrl): direct download/cloud upload (0 re-submit)
        // Phase 2a (remoteId): auto-resume polling (0 re-submit)
        // Phase 2b (submittedAt > 0 || clicked without remoteId): crash_uncertain (中断待确认), NEVER silently re-submit!
        // Phase 1 (!submittedAt && !clicked): safely return to queued
        let modified = false;
        for (const t of tasks) {
          if (!ACTIVE.has(t.status)) continue;
          const mediaUrl = String(t.mediaUrl || t.videoUrl || '').trim();
          const hasMediaUrl = /^https:\/\//i.test(mediaUrl);
          if (hasMediaUrl) {
            t.status = 'resume';
            t.resumePhase = 'download';
            t.mediaUrl = mediaUrl;
            t.stage = '重启后继续下载/回传（0 重投）';
          } else if (t.remoteId) {
            t.status = 'resume';
            t.resumePhase = 'poll';
            t.stage = '重启后继续轮询（0 重投）';
          } else if (t.submittedAt > 0 || t.clicked) {
            t.status = 'crash_uncertain';
            t.uncertain = true;
            t.stage = '中断待确认';
            t.error = '程序在生成期间重启，这条已经点过生成、额度已扣，不会自动重跑；请核对后点击「重试」';
          } else {
            t.status = 'queued';
            t.stage = '排队中';
            t.account = '';
            t.accountName = '';
          }
          modified = true;
        }
        if (modified) await persistTasksMap();
        if (ledgerHealed) await persistAccountsMap();
        loaded = true;
        // Idle Zero-Timer Sleep: event-driven startup, NO permanent 4.5s setInterval when idle!
        pump().catch(err => { globalThis.__bamSwallow?.('vids-tasks:initPump', err); });
      })().finally(() => { if (!loaded) loadPromise = null; });
      return loadPromise;
    }

    function stopPollTimer() {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    }

    function ensurePollTimer() {
      if (pollTimer) return;
      pollTimer = setInterval(() => { pump().catch(err => { globalThis.__bamSwallow?.('vids-tasks:pollPump', err); }); }, 4500);
      pollTimer?.unref?.();
    }

    function clearCooldownTimer() {
      if (cooldownTimer) { clearTimeout(cooldownTimer); cooldownTimer = null; }
    }

    function earliestCooldownOrResetMs() {
      const nowMs = Date.now();
      let soonest = 0;
      for (const a of Object.values(ledger)) {
        if (!a || a.enabled === false) continue;
        if (a.cooldownUntil && Number(a.cooldownUntil) > nowMs) {
          if (!soonest || Number(a.cooldownUntil) < soonest) soonest = Number(a.cooldownUntil);
        }
        if (a.resetAt && (a.quotaExhausted === true || a.state === 'quota')) {
          const ts = Number(a.resetAt);
          if (Number.isFinite(ts) && ts > 0) {
            const resetMs = ts < 1e12 ? ts * 1000 : ts;
            if (resetMs > nowMs && (!soonest || resetMs < soonest)) soonest = resetMs;
          }
        }
      }
      return soonest;
    }

    function scheduleCooldownWake(targetMs) {
      clearCooldownTimer();
      if (!targetMs || settings.running === false) return;
      const delay = Math.max(100, targetMs - Date.now() + 100);
      cooldownTimer = setTimeout(() => {
        cooldownTimer = null;
        pump().catch(err => { globalThis.__bamSwallow?.('vids-tasks:cooldownPump', err); });
      }, delay);
      cooldownTimer?.unref?.();
    }

    function disconnect() {
      stopPollTimer();
      clearCooldownTimer();
      clearPaceTimer();
      for (const tm of refreshTimers) clearTimeout(tm);
      refreshTimers.clear();
      if (prefsSyncTimer) { clearTimeout(prefsSyncTimer); prefsSyncTimer = null; }
      try { api?.storage?.onChanged?.removeListener?.(onPrefsStorageChanged); } catch (_) {}
      try { unregPlatform?.(); } catch (_) {}
      unregPlatform = null;
      try { unregWake?.(); } catch (_) {}
      unregWake = null;
      root.BAMContainerCoordinator?.unregisterProvider?.('vids');
    }

    let prefsSyncTimer = null;
    const onPrefsStorageChanged = (changes, area) => {
      if ((!area || area === 'local') && changes && changes.bam_rebuild_prefs) {
        if (prefsSyncTimer) clearTimeout(prefsSyncTimer);
        prefsSyncTimer = setTimeout(() => {
          prefsSyncTimer = null;
          notify('accounts');
          if (loaded && settings.running !== false) {
            pump().catch(err => { globalThis.__bamSwallow?.('vids-tasks:prefsChangedPump', err); });
          }
        }, 120);
        prefsSyncTimer?.unref?.();
      }
    };
    try {
      if (api?.storage?.onChanged?.addListener) {
        api.storage.onChanged.removeListener?.(onPrefsStorageChanged);
        api.storage.onChanged.addListener(onPrefsStorageChanged);
      }
    } catch (_) {}

    function activeCount() { return runningIds.size; }
    function busyAccountIds() { return [...busyAccounts]; }
    root.BAMVidsActiveCount = activeCount;
    root.BAMVidsBusyAccounts = () => busyAccounts;
    root.BAMContainerCoordinator?.registerProvider?.('vids', () => ({
      busyIds: busyAccounts,
      emailsById: Object.fromEntries(
        Object.entries(ledger)
          .filter(([, a]) => a && a.email)
          .map(([id, a]) => [id, a.email])
      )
    }));

    async function flowAccounts() {
      if (flowTasks?.sharedPool?.getAccounts) {
        try {
          if (typeof flowTasks.sharedPool.ready === 'function') await flowTasks.sharedPool.ready().catch(err => { globalThis.__bamSwallow?.('vids-tasks:sharedPoolReady', err); });
          const live = flowTasks.sharedPool.getAccounts();
          if (live && typeof live === 'object') return live;
        } catch (err) { globalThis.__bamSwallow?.('vids-tasks:flowAccounts', err); }
      }
      const saved = db && typeof db.get === 'function' ? await db.get('accounts').catch(err => { globalThis.__bamSwallow?.('vids-tasks:flowAccountsDb', err); return null; }) : null;
      return saved && typeof saved === 'object' ? saved : {};
    }

    async function syncFlowSignedIn(id, email) {
      const cleanEmail = String(email || '').trim();
      if (!flowTasks?.sharedPool?.getAccounts) {
        if (cleanEmail && typeof flowTasks?.dispatch === 'function') {
          await Promise.resolve(flowTasks.dispatch({ op: 'setEmail', id, email: cleanEmail })).catch(() => {});
        }
        return;
      }
      try {
        const live = flowTasks.sharedPool.getAccounts();
        const fa = live && live[id];
        if (!fa) return;
        let changed = false;
        if (cleanEmail && !fa.email) {
          if (typeof flowTasks.dispatch === 'function') {
            await Promise.resolve(flowTasks.dispatch({ op: 'setEmail', id, email: cleanEmail })).catch(() => {});
          }
          if (!fa.email) {
            fa.email = cleanEmail;
            changed = true;
          }
        }
        if (['signedOut', 'loginFailed'].includes(fa.status)) {
          fa.status = 'unknown';
          fa.note = '';
          changed = true;
        }
        if (changed && typeof flowTasks.sharedPool.saveAccounts === 'function') {
          await flowTasks.sharedPool.saveAccounts().catch(err => { globalThis.__bamSwallow?.('vids-tasks:syncFlowSave', err); });
        }
      } catch (err) { globalThis.__bamSwallow?.('vids-tasks:syncFlowSignedIn', err); }
    }

    async function listAccounts() {
      await load();
      const fa = await flowAccounts();
      const rawContainers = api?.contextualIdentities?.query
        ? await api.contextualIdentities.query({}).catch(() => null)
        : null;
      const containers = Array.isArray(rawContainers) ? rawContainers : [];
      const allLiveContainerIds = Array.isArray(rawContainers)
        ? new Set(rawContainers.map(c => c?.cookieStoreId).filter(Boolean))
        : null;
      const liveContainerIds = containers.length ? new Set(containers.map(c => c.cookieStoreId).filter(Boolean)) : null;
      let prefs = {};
      try {
        const stored = api?.storage?.local?.get ? await api.storage.local.get('bam_rebuild_prefs').catch(() => ({})) : {};
        prefs = stored?.bam_rebuild_prefs && typeof stored.bam_rebuild_prefs === 'object' ? stored.bam_rebuild_prefs : {};
      } catch (err) { globalThis.__bamSwallow?.('vids-tasks:listAccountsPrefs', err); }

      const knownEmailMap = root.BAMContainerCoordinator?.getAllKnownEmails?.() || {};
      let eligibleIds = null;
      const excludedIds = new Set();
      if (typeof root.BAMPlatformRegistry?.listEligibleContainers === 'function' && containers.length > 0) {
        const eligibleContainers = root.BAMPlatformRegistry.listEligibleContainers('vids', containers, prefs, knownEmailMap);
        eligibleIds = new Set(eligibleContainers.map(c => c.cookieStoreId).filter(Boolean));
      } else {
        // Fallback when BAMPlatformRegistry is absent in isolated unit tests
        try {
          const groups = Array.isArray(prefs.groups) ? prefs.groups : [];
          const excludedGroupIds = new Set(
            groups
              .filter(g => /^(muses?|muse\s+\S+|dreamina|flow付费|flow\s*paid)$/i.test(String(g?.name || '').trim()))
              .map(g => g.id)
          );
          const pAccts = prefs.accounts && typeof prefs.accounts === 'object' ? prefs.accounts : {};
          for (const [cid, metaObj] of Object.entries(pAccts)) {
            if (metaObj?.recycled || (metaObj?.groupId && excludedGroupIds.has(metaObj.groupId))) {
              excludedIds.add(cid);
            }
          }
        } catch (err) { globalThis.__bamSwallow?.('vids-tasks:listAccountsFallbackPrefs', err); }
      }

      // Only purge ledger metadata when the Firefox container itself no longer exists (never on platform unlink)
      let dirty = false;
      if (allLiveContainerIds && (containers.length > 0 || Object.keys(fa).length === 0)) {
        for (const lid of Object.keys(ledger)) {
          if (!allLiveContainerIds.has(lid)) {
            delete ledger[lid];
            dirty = true;
          }
        }
      }

      const ids = new Set([
        ...Object.keys(fa),
        ...containers.map(c => c.cookieStoreId).filter(Boolean),
        ...Object.keys(ledger)
      ]);
      const containerById = new Map((containers || []).map(x => [x.cookieStoreId, x]));
      const flowBusy = new Set(
        flowTasks && typeof flowTasks.busyAccountIds === 'function' ? flowTasks.busyAccountIds() : []
      );
      const out = [];
      for (const id of ids) {
        if (eligibleIds) {
          if (!eligibleIds.has(id)) continue;
        } else {
          if (excludedIds.has(id)) continue;
          if (liveContainerIds && !liveContainerIds.has(id)) continue;
        }
        const before = ledger[id] ? JSON.stringify(ledger[id]) : '';
        const a = ensureLedger(id);
        if (JSON.stringify(a) !== before) dirty = true;
        const f = fa[id] || {};
        const c = containerById.get(id);
        const r = remaining(a);
        const knownEmail = a.email || f.email || knownEmailMap[id] || '';
        let isFlowBusy = flowBusy.has(id) || !!f.busy;
        if (!isFlowBusy && flowTasks?.sharedPool?.isBusy) {
          try { isFlowBusy = !!flowTasks.sharedPool.isBusy(id); } catch (err) { globalThis.__bamSwallow?.('vids-tasks:isBusy', err); }
        }
        if (!isFlowBusy && (root.BAMGlobalScheduler?.isContainerBusyForTask || flowTasks?.sharedPool?.isContainerBusy)) {
          try {
            isFlowBusy = root.BAMGlobalScheduler?.isContainerBusyForTask
              ? Boolean(root.BAMGlobalScheduler.isContainerBusyForTask(id, knownEmail))
              : !!flowTasks.sharedPool?.isContainerBusy?.(id, knownEmail);
          } catch (err) { globalThis.__bamSwallow?.('vids-tasks:isContainerBusy', err); }
        }
        // 若 Vids 刚验证已登录（比 Flow 更近），避免旧的 Flow signedOut 覆盖 Vids 账号状态
        let effFlowStatus = f.status || 'unknown';
        if (a.signedIn === true && a.state !== 'signedOut' && a.checkedAt
          && (!f.checkedAt || a.checkedAt >= f.checkedAt)
          && ['signedOut', 'loginFailed'].includes(effFlowStatus)) {
          effFlowStatus = 'unknown';
        }
        const hasRemSec = a.remainingSeconds != null && a.remainingSeconds !== '' && Number.isFinite(Number(a.remainingSeconds));
        const remSeconds = hasRemSec ? Math.max(0, Math.floor(Number(a.remainingSeconds))) : null;
        const quotaExhausted = a.quotaExhausted === true || a.state === 'quota' || (remSeconds != null && remSeconds < MIN_DURATION);
        const signedIn = a.state === 'signedOut' ? false : a.signedIn;
        out.push({
          id,
          cookieStoreId: id,
          name: f.name || c?.name || id,
          email: knownEmail,
          enabled: a.enabled !== false,
          busy: busyAccounts.has(id),
          flowBusy: isFlowBusy,
          flowStatus: effFlowStatus,
          state: a.state || 'healthy',
          signedIn,
          quotaExhausted,
          serverQuotaText: a.serverQuotaText || '',
          resetAt: a.resetAt || null,
          via: a.via || '',
          checkedAt: a.checkedAt || 0,
          status: busyAccounts.has(id) ? 'working'
            : a.state === 'unusable' ? 'bad'
            : a.state === 'signedOut' ? 'failed'
            : quotaExhausted ? 'quota'
            : 'ok',
          month: a.month,
          usedClips: a.usedClips,
          usedSeconds: a.usedSeconds,
          limitClips: a.limitClips,
          limitSeconds: a.limitSeconds,
          limitMode: a.limitMode,
          limitCustom: !!a.limitCustom,
          remainingClips: r.clips,
          remainingSeconds: remSeconds,
          lastUsedAt: a.lastUsedAt || 0,
          note: a.note || '',
          error: a.error || '',
          ledger: a
        });
      }
      // 只按归一化非空邮箱排重（严禁按容器名称误杀同名异邮容器：邮箱不同哪怕名称相同 100% 全部保留可用！）
      const byEmailKey = new Map();
      for (const entry of out) {
        const ek = emailKey(entry.email);
        if (!ek) continue;
        let grp = byEmailKey.get(ek);
        if (!grp) { grp = []; byEmailKey.set(ek, grp); }
        grp.push(entry);
      }
      for (const grp of byEmailKey.values()) {
        if (grp.length < 2) continue;
        grp.sort((x, y) => {
          const xHealth = (!x.quotaExhausted && x.state === 'healthy' && x.enabled !== false) ? 2
            : (!x.quotaExhausted && x.state === 'healthy') ? 1 : 0;
          const yHealth = (!y.quotaExhausted && y.state === 'healthy' && y.enabled !== false) ? 2
            : (!y.quotaExhausted && y.state === 'healthy') ? 1 : 0;
          if (yHealth !== xHealth) return yHealth - xHealth;
          const xRem = x.remainingSeconds != null ? Number(x.remainingSeconds) : -1;
          const yRem = y.remainingSeconds != null ? Number(y.remainingSeconds) : -1;
          if (yRem !== xRem) return yRem - xRem;
          const xSign = x.signedIn === true ? 2 : (x.signedIn === false ? 0 : 1);
          const ySign = y.signedIn === true ? 2 : (y.signedIn === false ? 0 : 1);
          if (ySign !== xSign) return ySign - xSign;
          const nameCmp = String(x.name).localeCompare(String(y.name), 'zh-CN', { numeric: true });
          if (nameCmp !== 0) return nameCmp;
          return String(x.id).localeCompare(String(y.id), 'zh-CN', { numeric: true });
        });
        const primary = grp[0];
        for (let i = 1; i < grp.length; i++) {
          const dup = grp[i];
          dup.dupOf = primary.name;
          dup.note = '邮箱与 ' + primary.name + ' 重复（自动防重跳过）';
        }
      }
      out.sort((x, y) => String(x.name).localeCompare(String(y.name), 'zh-CN', { numeric: true }));
      if (dirty) await saveLedger();
      return out;
    }

    const publicAccount = e => {
      const { ledger: _l, ...rest } = e;
      return rest;
    };

    function clearPaceTimer() {
      if (paceTimer) {
        clearTimeout(paceTimer);
        paceTimer = null;
      }
    }

    function liveConcurrency() {
      const conc = (flowTasks?.sharedPool?.getSettings && Number(flowTasks.sharedPool.getSettings()?.concurrency))
        || (flowTasks?.sharedPool?.getConcurrency && Number(flowTasks.sharedPool.getConcurrency()))
        || (flowTasks && typeof flowTasks.concurrency === 'function' ? Number(flowTasks.concurrency()) : 10)
        || 10;
      return Math.max(1, Math.min(20, Math.round(conc)));
    }

    function schedulePacedPump(waitMs) {
      if (paceTimer) return;
      paceTimer = setTimeout(() => {
        paceTimer = null;
        pump().catch(err => { globalThis.__bamSwallow?.('vids-tasks:pacedPump', err); });
      }, Math.max(20, waitMs));
      paceTimer?.unref?.();
    }

    const bypassGlobalLaunchGate = opts.startGapMinMs === 0 && opts.startGapMaxMs === 0;
    let localNextLaunchAt = 0;
    const rollLocalLaunchGapMs = () => {
      if (bypassGlobalLaunchGate) return 0;
      const minG = Number(opts.startGapMinMs);
      const maxG = Number(opts.startGapMaxMs);
      if (Number.isFinite(minG) && Number.isFinite(maxG) && maxG >= minG && maxG > 0) {
        return minG + Math.floor(Math.random() * (maxG - minG + 1));
      }
      return 0;
    };
    function availableSlots() {
      const sp = flowTasks?.sharedPool;
      const cap = typeof sp?.cap === 'function' ? Number(sp.cap()) : liveConcurrency();
      const rawGlobalBusy = typeof sp?.globalBusyCount === 'function'
        ? Number(sp.globalBusyCount())
        : 0;
      const globalBusy = Number.isFinite(rawGlobalBusy) ? Math.max(0, rawGlobalBusy) : 0;
      return Math.max(0, cap - Math.max(activeCount(), globalBusy));
    }

    async function resumeDirectDownload(t) {
      runningIds.add(t.id);
      try {
        const filename = t.filename || await filenameOf(t);
        t.filename = filename;
        if (!t.file) t.file = filename;
        const directUrl = String(t.mediaUrl || t.videoUrl || '').trim();
        let defaultDeliveryMode = '';
        try {
          if (typeof opts.getDefaultDeliveryMode === 'function') {
            defaultDeliveryMode = String(opts.getDefaultDeliveryMode() || '').trim();
          }
        } catch (_) {}
        const effDeliveryMode = t.deliveryMode || defaultDeliveryMode || (t.remoteOwned ? 'cloud' : 'local');
        const wantCloud = Boolean(cloudDeliver && (
          effDeliveryMode === 'cloud' || effDeliveryMode === 'both' || t.uploadToDrive || t.autoSendToReview || t.remoteOwned
        ));
        let cloudRes = null;
        if (wantCloud && /^https:\/\//i.test(directUrl)) {
          cloudRes = await invokeCloudDeliver(cloudDeliver, {
            ...t,
            platform: 'vids',
            filename,
            file: t.file || filename,
            deliveryMode: effDeliveryMode
          }, directUrl, { mimeType: 'video/mp4' }).catch(() => null);
        }
        let localFile = '';
        if (!(cloudRes && cloudRes.handled && cloudRes.skipLocalDownload) && /^https:\/\//i.test(directUrl) && typeof api?.downloads?.download === 'function') {
          const dlId = await api.downloads.download({
            url: directUrl,
            filename,
            ...(t.account ? { cookieStoreId: t.account } : {}),
            conflictAction: 'uniquify',
            saveAs: false
          });
          localFile = filename;
          t.downloadId = dlId;
        }
        const cloudUrl = cloudRes?.cloudVideoUrl || t.cloudVideoUrl || '';
        const driveView = cloudRes?.driveViewUrl || t.driveViewUrl || '';
        if (localFile || cloudUrl || driveView || cloudRes?.handled) {
          Object.assign(t, {
            status: 'done',
            stage: '完成（重启续传）',
            file: localFile,
            cloudOnly: Boolean(!localFile && (cloudUrl || driveView || cloudRes?.handled)),
            cloudVideoUrl: cloudUrl,
            driveViewUrl: driveView,
            doneAt: Date.now(),
            error: ''
          });
          await saveTask(t);
          return;
        }
        Object.assign(t, {
          status: 'crash_uncertain',
          uncertain: true,
          stage: '中断待确认',
          error: '重启后续传未拿到有效输出，未自动重投；请核对后点击「重试」'
        });
        await saveTask(t);
      } catch (e) {
        Object.assign(t, {
          status: 'crash_uncertain',
          uncertain: true,
          stage: '中断待确认',
          error: `重启续传失败（未自动重投）：${e?.message || e}`
        });
        await saveTask(t);
      } finally {
        runningIds.delete(t.id);
        pump().catch(() => {});
      }
    }

    async function pump() {
      await load();
      if (pumping) return;
      if (settings.running === false) {
        stopPollTimer();
        clearCooldownTimer();
        return;
      }
      pumping = true;
      try {
        // Recover any expired cooldowns / resetAt before selecting accounts
        let ledgerRecovered = false;
        for (const a of Object.values(ledger)) {
          if (maybeRecoverResetAt(a)) ledgerRecovered = true;
        }
        if (ledgerRecovered) await saveLedger();

        // Phase 3 WAL: resume direct downloads first (0 re-submit)
        const resumable = tasks
          .filter(t => t.status === 'resume' && t.resumePhase === 'download' && !runningIds.has(t.id))
          .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
        for (const rt of resumable) {
          if (settings.running === false) break;
          resumeDirectDownload(rt).catch(() => {});
        }

        const queued = tasks
          .filter(t => t.status === 'queued' && !runningIds.has(t.id))
          .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
        if (runningIds.size > 0 || queued.length > 0 || resumable.length > 0) {
          needsIdleSweep = true;
        } else {
          // Idle Zero-Timer Sleep: clear all intervals and cooldown timers!
          stopPollTimer();
          clearCooldownTimer();
          clearPaceTimer();
          if (needsIdleSweep && busyAccounts.size === 0) {
            needsIdleSweep = false;
            if (typeof runner?.closeAllTabs === 'function') {
              await Promise.resolve(runner.closeAllTabs()).catch(() => {});
            }
            await Promise.resolve(
              (flowTasks?.sweepMarkedTabs || flowTasks?.sharedPool?.sweepMarkedTabs)?.(true)
            ).catch(() => {});
          }
          return;
        }
        if (!queued.length) {
          clearPaceTimer();
          if (runningIds.size > 0) ensurePollTimer();
          else stopPollTimer();
          return;
        }
        let slots = availableSlots();
        if (slots <= 0) {
          if (runningIds.size > 0) ensurePollTimer();
          return;
        }
        const list = await listAccounts();
        if (settings.running === false) return;
        const sp = flowTasks?.sharedPool;
        let stageDirty = false;
        for (const t of queued) {
          if (settings.running === false) break;
          if (slots <= 0) break;
          if (sp?.globalBusyCount && sp?.cap && sp.globalBusyCount() >= sp.cap()) break;
          let picked = null;
          let lr = null;
          let stopAll = false;
          // Preserve FIFO: if container_busy/email_busy on picked account, mark it busy for this pass and try next eligible account for the SAME task!
          for (let tries = 0; tries < list.length; tries++) {
            const cand = pickFrom(list, t, sp);
            if (!cand) break;
            const knownMail = cand.email || cand.ledger?.email || root.BAMContainerCoordinator?.getKnownEmail?.(cand.id) || '';
            if (typeof root.BAMGlobalScheduler?.tryAcquire === 'function') {
              const acq = root.BAMGlobalScheduler.tryAcquire({
                platformId: 'vids',
                containerId: cand.id,
                emailKey: knownMail,
                taskId: t.id,
                kind: 'task',
                bypassStagger: bypassGlobalLaunchGate
              });
              if (acq && !acq.ok) {
                if (acq.reason === 'container_busy' || acq.reason === 'email_busy') {
                  cand.busy = true;
                  continue;
                }
                if (acq.retryAfterMs > 0) schedulePacedPump(acq.retryAfterMs + 80);
                stopAll = true;
                break;
              }
              picked = cand;
              lr = acq;
              break;
            } else {
              const nowMs = Date.now();
              if (!bypassGlobalLaunchGate && localNextLaunchAt > nowMs) {
                schedulePacedPump(localNextLaunchAt - nowMs + 5);
                stopAll = true;
                break;
              }
              const gap = rollLocalLaunchGapMs();
              if (gap > 0) localNextLaunchAt = nowMs + gap;
              picked = cand;
              lr = null;
              break;
            }
          }
          if (stopAll) break;
          if (!picked) {
            const waitMsg = '排队中（等待可用账号或本月额度恢复）';
            if (t.stage !== waitMsg) { t.stage = waitMsg; t.updatedAt = Date.now(); stageDirty = true; }
            continue;
          }
          slots--;
          picked.busy = true; // 本轮内占住，防止同一账号被重复选中
          if (picked.ledger) picked.ledger.lastUsedAt = Date.now();
          runTask(t, picked, lr).catch(e => log('error', `任务执行未捕获错误：${e.message || e}`));
        }
        if (stageDirty) {
          await persistTasksMap();
          notify();
        }
        if (runningIds.size > 0) {
          ensurePollTimer();
        } else {
          stopPollTimer();
          const soonest = earliestCooldownOrResetMs();
          if (soonest > Date.now()) scheduleCooldownWake(soonest);
          else clearCooldownTimer();
        }
      } finally { pumping = false; }
    }

    async function imagePayloads(t) {
      const out = [];
      for (const id of t.imageIds || []) {
        const rec = db && typeof db.getImage === 'function' ? await db.getImage(id).catch(() => null) : null;
        if (!rec) throw Error(`找不到参考图缓存（${id}）`);
        if (rec.base64) {
          assertValidMediaBlob(rec.base64, '参考图');
          out.push({ name: rec.name || 'image.png', type: rec.type || 'image/png', base64: rec.base64 });
          continue;
        }
        if (!rec.blob) throw Error(`参考图缓存损坏（${id}）`);
        assertValidMediaBlob(rec.blob, '参考图');
        const buf = await rec.blob.arrayBuffer();
        const u8 = new Uint8Array(buf);
        assertValidMediaBlob(u8, '参考图');
        let bin = '';
        for (let i = 0; i < u8.byteLength; i += 0x8000) {
          bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        }
        out.push({ name: rec.name || 'image.png', type: rec.type || rec.blob.type || 'image/png', base64: btoa(bin) });
      }
      return out;
    }

    async function filenameOf(t) {
      const s = (db && typeof db.get === 'function' ? await db.get('settings').catch(() => null) : null) || {};
      const plan = root.BAMFlowPlan;
      if (plan?.taskFilename) {
        const vf = String(s.videoFolder || '').trim();
        const raw = plan.taskFilename(t, vf, s.folderMode);
        return (!vf || vf === 'FlowVideos') ? raw.replace(/^FlowVideos\//, '') : raw;
      }
      const safe = x => String(x || '未命名').replace(/[\\/:*?"<>|]+/g, '_');
      return `${safe(t.batchName)}/${safe(t.segmentName || t.productName)}.mp4`;
    }

    async function charge(t, acctId) {
      if (t.charged) return;
      t.charged = true;
      const a = ensureLedger(acctId);
      const dur = Math.min(60, Math.max(0, finiteNum(t.durationSec, 8)));
      a.usedClips = finiteNum(a.usedClips) + 1;
      a.usedSeconds = finiteNum(a.usedSeconds) + dur;
      if (a.remainingSeconds != null && a.remainingSeconds !== '' && Number.isFinite(Number(a.remainingSeconds))) {
        a.remainingSeconds = Math.max(0, Math.floor(Number(a.remainingSeconds)) - dur);
        if (a.remainingSeconds < MIN_DURATION) {
          a.quotaExhausted = true;
          a.state = 'quota';
        }
        a.serverQuotaText = a.limitSeconds > 0
          ? `剩余 ${a.remainingSeconds} / ${a.limitSeconds} 秒`
          : `剩余 ${a.remainingSeconds} 秒`;
      }
      a.lastUsedAt = Date.now();
      await saveLedger();
    }

    async function refund(t, acctId) {
      if (!t.charged) return;
      t.charged = false;
      const a = ensureLedger(acctId);
      const dur = Math.min(60, Math.max(0, finiteNum(t.durationSec, 8)));
      a.usedClips = Math.max(0, finiteNum(a.usedClips) - 1);
      a.usedSeconds = Math.max(0, finiteNum(a.usedSeconds) - dur);
      if (a.remainingSeconds != null && a.remainingSeconds !== '' && Number.isFinite(Number(a.remainingSeconds))) {
        const cap = a.limitSeconds > 0 ? a.limitSeconds : MONTHLY_SECONDS;
        a.remainingSeconds = Math.min(cap, Math.floor(Number(a.remainingSeconds)) + dur);
        if (a.remainingSeconds >= MIN_DURATION && a.quotaExhausted) {
          a.quotaExhausted = false;
          if (a.state === 'quota') {
            a.state = 'healthy';
            a.note = '';
            a.error = '';
          }
        }
        a.serverQuotaText = a.limitSeconds > 0
          ? `剩余 ${a.remainingSeconds} / ${a.limitSeconds} 秒`
          : `剩余 ${a.remainingSeconds} 秒`;
      }
      await saveLedger();
    }

    // 完成后或失败/uncertain 超时后延迟异步刷新服务端真实配额（默认 1500ms，避开 Google 记账 1 秒滞后）
    function refreshQuotaAfterTask(acctId, delayMs = 1500) {
      const cid = String(acctId || '').trim();
      if (!cid || !runner || typeof runner.checkAccountFast !== 'function') {
        return Promise.resolve(null);
      }
      const waitMs = Math.max(0, Number.isFinite(Number(delayMs)) ? Number(delayMs) : 1500);
      return new Promise(resolve => {
        let timer = null;
        const exec = () => {
          if (timer != null) refreshTimers.delete(timer);
          Promise.resolve(runner.checkAccountFast(cid)).then(async fresh => {
            if (!fresh || fresh.ok !== true || fresh.signedIn === false) {
              resolve(fresh || null);
              return;
            }
            const a = ensureLedger(cid);
            if (fresh.remainingSeconds != null && Number.isFinite(Number(fresh.remainingSeconds))) {
              a.remainingSeconds = Math.max(0, Math.floor(Number(fresh.remainingSeconds)));
            }
            if (fresh.limitSeconds != null && Number(fresh.limitSeconds) > 0 && !a.limitCustom) {
              a.limitSeconds = Math.floor(Number(fresh.limitSeconds));
            }
            if (fresh.usedSeconds != null && Number.isFinite(Number(fresh.usedSeconds))) {
              a.usedSeconds = Math.max(0, Math.floor(Number(fresh.usedSeconds)));
            }
            if (fresh.resetAt != null && Number(fresh.resetAt) > 0) {
              a.resetAt = Math.floor(Number(fresh.resetAt));
            }
            a.quotaExhausted = fresh.quotaExhausted === true || (a.remainingSeconds != null && a.remainingSeconds < MIN_DURATION);
            if (a.quotaExhausted) {
              a.state = 'quota';
            } else if (a.state === 'quota') {
              a.state = 'healthy';
            }
            if (fresh.serverQuotaText) a.serverQuotaText = String(fresh.serverQuotaText).trim();
            if (fresh.via) a.via = String(fresh.via);
            a.checkedAt = Date.now();
            await saveLedger();
            resolve(fresh);
          }).catch(err => {
            globalThis.__bamSwallow?.('vids-tasks:refreshQuotaAfterTask', err);
            resolve(null);
          });
        };
        if (waitMs <= 0) {
          exec();
          return;
        }
        timer = setTimeout(exec, waitMs);
        timer?.unref?.();
        refreshTimers.add(timer);
      });
    }

    async function requeueOnOtherAccount(t, acctId, { retryKey, maxRetries, stage, buildLog }) {
      const nextRetry = (t[retryKey] || 0) + 1;
      if (nextRetry > maxRetries) return false;
      t[retryKey] = nextRetry;
      t.triedAccounts = [...new Set([...(t.triedAccounts || []), acctId])];
      const list = await listAccounts();
      const others = list.filter(e => e.id !== acctId);
      const hasOtherHealthy = others.some(e => isHealthyForTask(e, t));
      if (!hasOtherHealthy) return false;
      Object.assign(t, {
        status: 'queued',
        account: '',
        accountName: '',
        clicked: false,
        charged: false,
        uncertain: false,
        stage
      });
      log('warn', buildLog(nextRetry, maxRetries));
      await saveTask(t);
      return true;
    }

    async function runTask(t, picked, leaseInfo = null) {
      const leaseId = leaseInfo?.lease?.leaseId || '';
      const acctId = picked.id;
      let leaseHb = null;
      try {
        leaseHb = leaseId && root.BAMGlobalScheduler?.renew
          ? setInterval(() => { try { root.BAMGlobalScheduler.renew(leaseId); } catch (_) {} }, 45_000)
          : null;
        leaseHb?.unref?.();
        needsIdleSweep = true;
        busyAccounts.add(acctId);
        runningIds.add(t.id);
        cancelReq.delete(t.id);
        pauseReq.delete(t.id);
        const led = ensureLedger(acctId);
        led.lastUsedAt = Date.now();
        Object.assign(t, {
          status: 'running',
          stage: '准备中',
          account: acctId,
          accountName: picked.name,
          startedAt: Date.now(),
          error: '',
          attempts: (t.attempts || 0) + 1
        });
        await saveTask(t);
        log('info', `开始任务「${t.productName} 片段${t.segIndex}」账号 ${picked.name}（${t.mode === 'animate' ? '图生' : '文生'} ${t.duration} ${t.aspect} ${t.resolution}）`);
        const execFn = runner && (typeof runner.run === 'function' ? runner.run : (typeof runner.runTask === 'function' ? runner.runTask : null));
        if (!execFn) throw Error('Vids 执行器未初始化');
        const images = await imagePayloads(t);
        const filename = await filenameOf(t);
        // Always set deterministic task.filename / task.file BEFORE cloudDeliver so GDrive never saves as ${task.id}.mp4
        t.filename = filename;
        if (!t.file) t.file = filename;
        let defaultDeliveryMode = '';
        try {
          if (typeof opts.getDefaultDeliveryMode === 'function') {
            defaultDeliveryMode = String(opts.getDefaultDeliveryMode() || '').trim();
          } else if (typeof opts.museBridge?.getDefaultDeliveryMode === 'function') {
            defaultDeliveryMode = String(opts.museBridge.getDefaultDeliveryMode() || '').trim();
          } else if (db && typeof db.get === 'function') {
            const mbCfg = await db.get('museBridgeConfig').catch(() => null);
            if (mbCfg && typeof mbCfg.defaultDeliveryMode === 'string') {
              defaultDeliveryMode = mbCfg.defaultDeliveryMode.trim();
            }
          }
        } catch (_) {}
        const effDeliveryMode = t.deliveryMode
          || defaultDeliveryMode
          || (t.remoteOwned ? 'cloud' : 'local');
        const wantCloud = Boolean(cloudDeliver && (
          effDeliveryMode === 'cloud' ||
          effDeliveryMode === 'both' ||
          t.uploadToDrive ||
          t.autoSendToReview ||
          t.remoteOwned
        ));
        const cloudTask = {
          ...t,
          platform: 'vids',
          filename,
          file: t.file || filename,
          ...(effDeliveryMode ? { deliveryMode: effDeliveryMode } : {})
        };
        let cloudHandledInRunner = false;
        let lastCloudRes = null;
        const cloudHook = wantCloud
          ? async (url, extra) => {
              const cr = await invokeCloudDeliver(cloudDeliver, cloudTask, url, extra);
              if (cr && typeof cr === 'object') {
                lastCloudRes = cr;
                if (cr.ok || cr.handled || cr.cloudVideoUrl || cr.driveViewUrl) {
                  cloudHandledInRunner = true;
                  if (cr.cloudVideoUrl) t.cloudVideoUrl = cr.cloudVideoUrl;
                  if (cr.driveViewUrl) t.driveViewUrl = cr.driveViewUrl;
                }
              }
              return cr;
            }
          : null;
        let result = await execFn({
          task: t,
          cookieStoreId: acctId,
          filename,
          images,
          visible: !!settings.visibleTab,
          needBase64: wantCloud,
          cloudDeliver: cloudHook,
          hooks: {
            onTab: tabId => {
              if (leaseId && tabId != null) {
                root.BAMGlobalScheduler?.attachTab?.(leaseId, tabId, { releaseOnClose: false });
              }
            },
            onStage: s => {
              t.stage = s;
              if (/提交|点击生成|生成中/.test(String(s || '')) && !t.submittedAt) {
                t.submittedAt = Date.now();
              }
              t.status = /下载|导出/.test(s) ? 'downloading' : 'running';
              saveTask(t).catch(err => { globalThis.__bamSwallow?.('vids-tasks:onStageSave', err); });
            },
            onClicked: ({ uncertain }) => {
              t.clicked = true;
              t.submittedAt = t.submittedAt || Date.now();
              if (uncertain) t.uncertain = true;
              charge(t, acctId).catch(err => { globalThis.__bamSwallow?.('vids-tasks:onClickedCharge', err); });
              saveTask(t).catch(err => { globalThis.__bamSwallow?.('vids-tasks:onClickedSave', err); });
            },
            shouldStop: () => cancelReq.has(t.id) ? 'cancel' : pauseReq.has(t.id) ? 'pause' : null,
            log: (lvl, msg) => log(lvl, msg)
          }
        });
        const wasPause = pauseReq.has(t.id);
        cancelReq.delete(t.id);
        pauseReq.delete(t.id);

        if (result?.ok) {
          const localFile = String(result.file || '').trim();
          const localBytes = Number(result.bytes || 0);
          if (!result.cloudOnly && result.bytes !== undefined && localBytes <= 0) {
            Object.assign(t, {
              status: 'failed',
              stage: '交付校验失败',
              error: '下载的视频大小为 0 B，拒绝标记完成',
              doneAt: Date.now()
            });
            await saveTask(t);
            return;
          }
          Object.assign(t, {
            file: localFile,
            cloudOnly: !!result.cloudOnly,
            cloudVideoUrl: result.cloudVideoUrl || lastCloudRes?.cloudVideoUrl || t.cloudVideoUrl || '',
            driveViewUrl: result.driveViewUrl || lastCloudRes?.driveViewUrl || t.driveViewUrl || '',
            videoUrl: result.videoUrl || t.videoUrl || '',
            mediaUrl: result.videoUrl || t.mediaUrl || '',
            downloadId: result.downloadId ?? null,
            bytes: localBytes,
            docUrl: result.docUrl || t.docUrl || '',
            error: ''
          });
          // Prevent duplicate/triple upload when runner already delivered to GDrive/Muse
          if (wantCloud && !cloudHandledInRunner && !t.cloudOnly && !(t.driveViewUrl || t.cloudVideoUrl) && (result.videoUrl || result.base64Data)) {
            t.stage = '云端投递中';
            try {
              const cr = await invokeCloudDeliver(cloudDeliver, { ...cloudTask, file: t.file || filename }, result.videoUrl || '', {
                base64Data: result.base64Data || '',
                mimeType: 'video/mp4'
              });
              if (cr && typeof cr === 'object') lastCloudRes = cr;
              if (cr?.cloudVideoUrl) t.cloudVideoUrl = cr.cloudVideoUrl;
              if (cr?.driveViewUrl) t.driveViewUrl = cr.driveViewUrl;
              if (cr?.ok || cr?.handled || cr?.cloudVideoUrl || cr?.driveViewUrl) cloudHandledInRunner = true;
            } catch (cloudErr) {
              t.cloudError = String(cloudErr?.message || cloudErr);
              log('warn', `Vids 云端投递失败（${t.productName} 片段${t.segIndex}）：${t.cloudError}`);
            }
          }
          const cloudSucceeded = Boolean(cloudHandledInRunner || t.cloudVideoUrl || t.driveViewUrl || t.cloudOnly);
          if (effDeliveryMode === 'cloud' && cloudDeliver && !cloudSucceeded) {
            Object.assign(t, {
              status: 'failed',
              stage: '云端投递失败',
              error: t.cloudError || '仅云端模式下云端上传失败，未标记完成',
              doneAt: Date.now()
            });
            await saveTask(t);
            return;
          }
          if (!t.cloudOnly && !localFile && !cloudSucceeded) {
            Object.assign(t, {
              status: 'failed',
              stage: '交付失败',
              error: '本地与云端均未产生有效输出，未标记完成',
              doneAt: Date.now()
            });
            await saveTask(t);
            return;
          }
          Object.assign(t, {
            status: 'done',
            stage: '完成',
            doneAt: Date.now()
          });
          log('info', `完成「${t.productName} 片段${t.segIndex}」→ ${t.cloudOnly ? ('云端直达 ' + (t.cloudVideoUrl || '')) : (t.file || '')}${!t.cloudOnly && t.cloudVideoUrl ? (' · 云端 ' + t.cloudVideoUrl) : ''}`);
          await saveTask(t);
          // 成功后延迟 1500ms 异步对账服务端真实剩余秒数（避开服务端记账 1 秒滞后）
          void refreshQuotaAfterTask(acctId, 1500);
          return;
        }

        const vidsHasRefImages = Boolean(t.imageId || (Array.isArray(t.imageIds) && t.imageIds.length) || (Array.isArray(t.images) && t.images.length) || (Array.isArray(t.refImages) && t.refImages.length));
        const vidsPolicyDiag = root.BAMPolicyGuard?.diagnosePolicyBlock
          ? root.BAMPolicyGuard.diagnosePolicyBlock({
              platform: 'vids',
              code: result?.code || '',
              error: result?.error || '',
              errorCode: result?.errorCode || '',
              policyCode: result?.policyCode || '',
              errorClass: result?.errorClass || '',
              policy: result?.policy === true || result?.code === 'blocked',
              explicitPolicy: result?.policy === true || result?.code === 'blocked',
              rawReason: result?.error || '',
              hasRefImages: vidsHasRefImages
            })
          : (result?.code === 'blocked' || result?.policy === true
              ? {
                  isPolicyBlock: true,
                  policyKind: 'prompt_safety',
                  badgeLabel: '敏感内容审核拦截',
                  accountPenalty: false,
                  allowAccountFailover: false,
                  pointsCharged: false,
                  canRetryDropImages: false,
                  remediationHint: '触发 Google Vids 内容安全审核拦截（未伤账号、不扣配额）。请点击「改词重投」或「去图重投」后再试。'
                }
              : { isPolicyBlock: false });

        if (vidsPolicyDiag?.isPolicyBlock) {
          await refund(t, acctId);
          Object.assign(t, {
            status: 'failed',
            stage: `失败（${vidsPolicyDiag.badgeLabel}）`,
            policy: true,
            policyBlocked: true,
            policyKind: vidsPolicyDiag.policyKind,
            policyBadge: vidsPolicyDiag.badgeLabel,
            remediationHint: vidsPolicyDiag.remediationHint,
            pointsCharged: false,
            retryableByAi: false,
            error: result?.error || vidsPolicyDiag.badgeLabel,
            uncertain: false,
            doneAt: Date.now()
          });
          log('warn', `政策拦截（未伤账号）「${t.productName} 片段${t.segIndex}」— ${vidsPolicyDiag.badgeLabel}：${t.error}`);
          await saveTask(t);
          return;
        }

        // 确认未提交或确认失败（额度/审核/生成失败）退回扣账；uncertain/超时/导出失败/aspect_mismatch 不退（生成已发生并实际消耗服务端配额）
        if ((result?.clicked === false && !result?.uncertain) || ['quota', 'blocked', 'failed', 'gen_failed'].includes(result?.code)) {
          if (result?.clicked === false && !result?.uncertain) {
            t.clicked = false;
            t.submittedAt = 0;
          }
          await refund(t, acctId);
        }
        if (result?.code === 'quota' || result?.quotaExhausted === true) {
          const a = ensureLedger(acctId);
          a.state = 'quota';
          a.quotaExhausted = true;
          a.remainingSeconds = 0;
          if (result.serverQuotaText) a.serverQuotaText = String(result.serverQuotaText).trim();
          a.checkedAt = Date.now();
          a.note = a.serverQuotaText ? `Google Vids 配额已用完（${a.serverQuotaText}）` : 'Vids 页面提示本月额度已用完';
          a.error = a.note;
          await saveLedger();
        }
        if (result?.code === 'login') {
          const a = ensureLedger(acctId);
          a.state = 'signedOut';
          a.signedIn = false;
          a.checkedAt = Date.now();
          a.note = '未登录 Google Vids';
          a.error = a.note;
          await saveLedger();
        }
        if (result?.code === 'unusable' || result?.noAccess) {
          const a = ensureLedger(acctId);
          a.state = 'unusable';
          a.enabled = false;
          a.checkedAt = Date.now();
          a.note = result.error || '当前账号无权访问 Google Vids';
          a.error = a.note;
          await saveLedger();
        }
        if (result?.code === 'prepare' && !result?.clicked) {
          const a = ensureLedger(acctId);
          a.cooldownUntil = Date.now() + ACCOUNT_COOLDOWN_MS;
          a.note = result.error || '准备阶段临时失败，自动冷却 5 分钟';
          await saveLedger();
          scheduleCooldownWake(a.cooldownUntil);
        }
        if (result?.docUrl) t.docUrl = result.docUrl;
        if (result?.detail) {
          const d = result.detail;
          t.detail = {
            url: String(d.url || '').slice(0, 120),
            title: String(d.title || '').slice(0, 60),
            buttons: Array.isArray(d.buttons) ? d.buttons.slice(0, 30).map(x => String(x).slice(0, 40)) : [],
            inputs: Array.isArray(d.inputs) ? d.inputs.slice(0, 12).map(x => String(x).slice(0, 60)) : []
          };
        }
        const btns = result?.detail && Array.isArray(result.detail.buttons) ? result.detail.buttons.slice(0, 20) : [];
        if (btns.length && result.error && !result.error.includes('页面按钮')) {
          result = { ...result, error: `${result.error}（页面按钮：${btns.join('、')}）` };
        }
        if (result?.code === 'cancelled' && wasPause && !result.clicked) {
          Object.assign(t, { status: 'paused', stage: '已暂停', error: '' });
          await saveTask(t);
          return;
        }
        // 比例不符（aspect_mismatch）：服务端已扣费故不伪退款（异步同步该账号真实配额），换新文档/账号有界自动纠偏重跑（上限 MAX_ASPECT_RETRIES）
        if (result?.code === 'aspect_mismatch' && !result?.uncertain && !t.uncertain) {
          void refreshQuotaAfterTask(acctId, 1500);
          if (await requeueOnOtherAccount(t, acctId, {
            retryKey: 'aspectRetries',
            maxRetries: MAX_ASPECT_RETRIES,
            stage: '比例纠偏自动重跑（换新文档/账号）',
            buildLog: (n, max) => `任务「${t.productName}」生成比例不符（第 ${n}/${max} 次纠偏），已切新文档/账号自动重跑：${result.error || ''}`
          })) return;
        }
        // 生成报错（出了点问题/接口错误）：原地重试仍失败后，退回本地预扣并同步真实配额，最多受控换号重跑 MAX_GEN_RETRIES 次
        if (result?.code === 'gen_failed' && !result?.uncertain && !t.uncertain) {
          void refreshQuotaAfterTask(acctId, 1500);
          if (await requeueOnOtherAccount(t, acctId, {
            retryKey: 'genRetries',
            maxRetries: MAX_GEN_RETRIES,
            stage: '生成报错（出了点问题），自动换号重跑（1/1）',
            buildLog: (n, max) => `任务「${t.productName}」生成报错（第 ${n}/${max} 次换号重跑），已切换账号自动重跑：${result.error || ''}`
          })) return;
        }
        // 未点生成前因准备失败/未登录/0配额/无权限失败：只要存在其他健康账号（即使暂时忙碌）即退回排队等待切号；uncertain 绝不自动重新提交（防重复扣秒数）
        if (!result?.clicked && !result?.uncertain && !t.uncertain && ['prepare', 'login', 'quota', 'unusable'].includes(result?.code) && t.attempts < MAX_PREP_ATTEMPTS) {
          t.triedAccounts = [...new Set([...(t.triedAccounts || []), acctId])];
          const list = await listAccounts();
          const hasOtherHealthy = list.some(e => e.id !== acctId && isHealthyForTask(e, t));
          if (hasOtherHealthy) {
            Object.assign(t, {
              status: 'queued',
              account: '',
              accountName: '',
              clicked: false,
              charged: false,
              uncertain: false,
              stage: `自动重试（第 ${t.attempts + 1} 次，换账号）：${result.error || result.code}`
            });
            log('warn', `任务「${t.productName}」未提交失败（${result.code}），自动切号重试：${result.error || ''}`);
            await saveTask(t);
            return;
          }
        }
        Object.assign(t, {
          status: 'failed',
          stage: '失败',
          error: result?.error || '失败',
          uncertain: !!result?.uncertain || t.uncertain || false,
          doneAt: Date.now()
        });
        log('error', `失败「${t.productName} 片段${t.segIndex}」：${t.error}`);
        await saveTask(t);
        // 失败或 uncertain 超时后同样延迟 1500ms 异步与服务端对账
        void refreshQuotaAfterTask(acctId, 1500);
      } catch (e) {
        const isUncertain = !!(e?.uncertain || e?.maybeClicked || t.uncertain || t.clicked);
        Object.assign(t, { status: 'failed', stage: '失败', error: e.message || String(e), uncertain: isUncertain, doneAt: Date.now() });
        await saveTask(t).catch(err => { globalThis.__bamSwallow?.('vids-tasks:runTaskCatchSave', err); });
        void refreshQuotaAfterTask(acctId, 1500);
      } finally {
        busyAccounts.delete(acctId);
        runningIds.delete(t.id);
        if (leaseHb) clearInterval(leaseHb);
        if (leaseId) {
          try { root.BAMGlobalScheduler?.release?.(leaseId); } catch (_) {}
        }
        flowTasks?.sharedPool?.wakeAll?.();
        try { root.BAMGlobalScheduler?.requestPump?.('vids:done'); } catch (_) {}
        pump().catch(err => { globalThis.__bamSwallow?.('vids-tasks:runTaskFinallyPump', err); });
      }
    }

    async function runWithPool(items, concurrency, workerFn) {
      const cap = Math.max(1, Math.min(concurrency, items.length || 1));
      const results = new Array(items.length);
      let cursor = 0;
      const workers = Array.from({ length: cap }, async () => {
        while (cursor < items.length) {
          const idx = cursor++;
          results[idx] = await workerFn(items[idx], idx);
        }
      });
      await Promise.all(workers);
      return results;
    }

    // ---- 实时登录态与服务端配额检测 ----
    async function checkAccountInner(id, { holdBusy = true } = {}) {
      await load();
      const cid = String(id || '').trim();
      if (!cid) throw Error('缺少账号容器 ID');
      if (!runner || typeof runner.checkAccount !== 'function') {
        throw Error('Vids 执行器未初始化或不支持账号检测');
      }
      const a = ensureLedger(cid);
      let lr = null;
      if (holdBusy && (root.BAMGlobalScheduler?.acquire || root.BAMGlobalScheduler?.tryAcquire)) {
        const knownMail = a.email || root.BAMContainerCoordinator?.getKnownEmail?.(cid) || '';
        lr = await acquireSchedulerLease({
          platformId: 'vids',
          containerId: cid,
          emailKey: knownMail,
          taskId: 'vids_check:' + cid,
          kind: 'check'
        }, { timeoutMs: 120000, shouldStop: () => checkStopRequested });
        if (lr && !lr.ok) {
          if (lr.reason === 'aborted' || lr.reason === 'cancelled' || checkStopRequested) {
            return { ok: false, skipped: true, cancelled: true, id: cid, error: '已停止检测' };
          }
          return { ok: false, skipped: true, busy: true, id: cid, error: '该账号正在其他平台执行任务，暂无法检测' };
        }
      }
      const leaseId = lr?.lease?.leaseId || '';
      let leaseHb = null;
      let acquiredBusy = false;
      try {
        if (holdBusy) {
          if (busyAccounts.has(cid)) {
            return { ok: false, skipped: true, busy: true, id: cid, error: '该账号正在执行任务，暂无法检测' };
          }
          busyAccounts.add(cid);
          acquiredBusy = true;
        }
        leaseHb = leaseId && root.BAMGlobalScheduler?.renew
          ? setInterval(() => { try { root.BAMGlobalScheduler.renew(leaseId); } catch (_) {} }, 45_000)
          : null;
        leaseHb?.unref?.();
        a.note = '正在检测登录态与配额…';
        notify();
        const res = await runner.checkAccount(cid);
        const now = Date.now();
        if (!res || res.ok === false) {
          a.checkedAt = now;
          a.note = res?.error || '检测失败';
          a.error = a.note;
          await saveLedger();
          return { ok: false, id: cid, state: a.state, error: a.error, checkedAt: a.checkedAt };
        }

        const signedIn = res.state === 'signedOut' ? false : res.signedIn !== false;
        const noAccess = res.noAccess === true || res.state === 'unusable';
        const hasRemSec = res.remainingSeconds != null && res.remainingSeconds !== '' && Number.isFinite(Number(res.remainingSeconds));
        const remainingSeconds = hasRemSec ? Math.max(0, Math.floor(Number(res.remainingSeconds))) : null;
        const hasLimSec = res.limitSeconds != null && res.limitSeconds !== '' && Number.isFinite(Number(res.limitSeconds)) && Number(res.limitSeconds) > 0;
        const limitSeconds = hasLimSec ? Math.min(MAX_LIMIT, Math.floor(Number(res.limitSeconds))) : null;
        const hasUsedSec = res.usedSeconds != null && res.usedSeconds !== '' && Number.isFinite(Number(res.usedSeconds)) && Number(res.usedSeconds) >= 0;
        const usedSeconds = hasUsedSec ? Math.min(MAX_LIMIT, Math.floor(Number(res.usedSeconds))) : null;
        const hasResetAt = res.resetAt != null && res.resetAt !== '' && Number.isFinite(Number(res.resetAt)) && Number(res.resetAt) > 0;
        const resetAt = hasResetAt ? Math.floor(Number(res.resetAt)) : null;
        const serverQuotaText = String(res.serverQuotaText || '').trim();
        const via = String(res.via || '').trim();
        const quotaExhausted = signedIn && !noAccess && (
          res.quotaExhausted === true
          || res.state === 'quota'
          || (remainingSeconds != null && remainingSeconds < MIN_DURATION)
        );
        const state = !signedIn
          ? 'signedOut'
          : noAccess
            ? 'unusable'
            : quotaExhausted
              ? 'quota'
              : 'healthy';

        a.state = state;
        a.signedIn = signedIn;
        if (signedIn) a.everLoggedIn = true;
        a.quotaExhausted = quotaExhausted;
        a.remainingSeconds = remainingSeconds;
        if (limitSeconds != null && !a.limitCustom) a.limitSeconds = limitSeconds;
        if (usedSeconds != null) a.usedSeconds = usedSeconds;
        if (resetAt != null) a.resetAt = resetAt;
        a.serverQuotaText = serverQuotaText;
        if (via) a.via = via;
        a.checkedAt = now;
        if (res.email) a.email = String(res.email).trim();

        if (state === 'signedOut') {
          a.note = res.error || '未登录 Google Vids';
          a.error = a.note;
        } else if (state === 'unusable') {
          a.enabled = false;
          a.note = res.error || '当前账号无权访问 Google Vids';
          a.error = a.note;
        } else if (state === 'quota') {
          a.note = serverQuotaText ? `Google Vids 配额不足（${serverQuotaText}）` : 'Google Vids 本月配额已用完';
          a.error = a.note;
        } else {
          a.note = serverQuotaText ? `已检测：${serverQuotaText}` : '';
          a.error = '';
          await syncFlowSignedIn(cid, a.email || '');
        }

        await saveLedger();
        const fbNote = res.fastFallbackReason ? ` [fallback: ${res.fastFallbackReason}]` : '';
        log('info', `检测账号 ${cid}：state=${state}${via ? ` (${via})` : ''}${fbNote}${serverQuotaText ? ` · ${serverQuotaText}` : ''}`);
        return {
          ok: true,
          id: cid,
          state: a.state,
          signedIn: a.signedIn,
          quotaExhausted: a.quotaExhausted,
          remainingSeconds: a.remainingSeconds,
          limitSeconds: a.limitSeconds,
          usedSeconds: a.usedSeconds,
          resetAt: a.resetAt,
          serverQuotaText: a.serverQuotaText,
          via: a.via,
          ...(res.fastFallbackReason ? { fastFallbackReason: String(res.fastFallbackReason) } : {}),
          checkedAt: a.checkedAt,
          error: a.error
        };
      } catch (e) {
        a.checkedAt = Date.now();
        a.note = `检测异常：${e.message || e}`;
        a.error = a.note;
        await saveLedger().catch(err => { globalThis.__bamSwallow?.('vids-tasks:checkAccountCatchSave', err); });
        return { ok: false, id: cid, state: a.state, error: a.error, checkedAt: a.checkedAt };
      } finally {
        if (leaseHb) clearInterval(leaseHb);
        if (leaseId) {
          try { root.BAMGlobalScheduler?.release?.(leaseId); } catch (_) {}
          try { root.BAMGlobalScheduler?.requestPump?.('vids:checkDone'); } catch (_) {}
        }
        if (acquiredBusy) {
          busyAccounts.delete(cid);
          notify();
          pump().catch(err => { globalThis.__bamSwallow?.('vids-tasks:checkAccountFinallyPump', err); });
        }
      }
    }

    async function checkAccount(id) {
      return checkAccountInner(id, { holdBusy: true });
    }

    async function checkAccounts(ids) {
      await load();
      checkStopRequested = false;
      let targets = Array.isArray(ids) ? [...new Set(ids.map(x => String(x || '').trim()).filter(Boolean))] : [];
      if (!targets.length) {
        const list = await listAccounts();
        targets = list.filter(a => !a.busy && !a.dupOf).map(a => a.id);
      }
      const checkCap = Math.max(1, Math.min(3, Number(flowTasks?.sharedPool?.getSettings?.()?.checkConcurrency) || 3));
      const results = await runWithPool(targets, checkCap, cid => {
        if (checkStopRequested) return Promise.resolve({ ok: false, id: cid, cancelled: true, error: '已停止检测' });
        return checkAccount(cid).catch(e => ({ ok: false, id: cid, error: e.message || String(e) }));
      });
      return {
        total: targets.length,
        checked: results.filter(r => r.ok).length,
        healthy: results.filter(r => r.ok && r.state === 'healthy').length,
        quota: results.filter(r => r.ok && r.state === 'quota').length,
        signedOut: results.filter(r => r.ok && r.state === 'signedOut').length,
        unusable: results.filter(r => r.ok && r.state === 'unusable').length,
        failed: results.filter(r => !r.ok).length,
        results
      };
    }

    // ---- Google 三级免密优先自动登录（L1 直达复用 -> L2 选号/授权 -> L3 KeePass/Vault 完整登录），成功后立即检测实时配额 ----
    async function resolveAccountCreds(id) {
      const fa = await flowAccounts();
      const base = fa[id] || {};
      if (flowTasks?.sharedPool?.getSecretsForAccount) {
        try {
          const s = await flowTasks.sharedPool.getSecretsForAccount(id);
          if (s && (s.email || s.password || s.twoFactorCode)) {
            return {
              email: String(s.email || base.email || '').trim(),
              password: String(s.password || ''),
              twoFactorCode: String(s.twoFactorCode || '').trim()
            };
          }
        } catch (err) { globalThis.__bamSwallow?.('vids-tasks:resolveCredsSharedPool', err); }
      }
      const kp = root.__bamKeePassVaultInstance;
      if (kp && typeof kp.getForContainer === 'function') {
        try {
          const fromKp = await kp.getForContainer(id, base.name);
          if (fromKp && (fromKp.email || fromKp.password || fromKp.twoFactorCode)) {
            return {
              email: String(fromKp.email || base.email || '').trim(),
              password: String(fromKp.password || ''),
              twoFactorCode: String(fromKp.twoFactorCode || '').trim()
            };
          }
        } catch (err) { globalThis.__bamSwallow?.('vids-tasks:resolveCredsKeePass', err); }
      }
      const V = root.BAMVault;
      let password = String(base.password || '');
      let twoFactorCode = String(base.twoFactorCode || '');
      if (V && typeof V.dec === 'function') {
        try { password = await V.dec(password); } catch (err) { globalThis.__bamSwallow?.('vids-tasks:resolveCredsDecPwd', err); password = ''; }
        try { twoFactorCode = await V.dec(twoFactorCode); } catch (err) { globalThis.__bamSwallow?.('vids-tasks:resolveCredsDec2fa', err); twoFactorCode = ''; }
      }
      return {
        email: String(base.email || '').trim(),
        password: String(password || ''),
        twoFactorCode: String(twoFactorCode || '').trim()
      };
    }

    async function hostWindowId() {
      if (!api?.windows) return undefined;
      const w = await api.windows.getLastFocused?.({ windowTypes: ['normal'] }).catch(() => null);
      if (w && w.type === 'normal' && !w.incognito) return w.id;
      const all = await api.windows.getAll?.({ windowTypes: ['normal'] }).catch(() => []) || [];
      return all.find(x => !x.incognito)?.id;
    }

    let loginStopRequested = false;
    const BG_AUTO_RELOGIN_CAP = 1;

    async function loginOneAccount(id, { background = false } = {}) {
      const cid = String(id || '').trim();
      if (loginStopRequested || (background && settings.running === false)) {
        return { ok: false, id: cid, cancelled: true, error: '已停止登录' };
      }
      if (!cid) return { ok: false, id: cid, error: '缺少账号容器 ID' };
      const flowLogin = root.BAMFlowLogin;
      if (!flowLogin || typeof flowLogin.runFlowLogin !== 'function') {
        throw Error('Google 自动登录模块未初始化');
      }
      if (busyAccounts.has(cid)) {
        return { ok: false, id: cid, skipped: true, error: '账号正忙' };
      }
      const a = ensureLedger(cid);
      const knownMail = a.email || root.BAMContainerCoordinator?.getKnownEmail?.(cid) || '';
      let lr = null;
      if (root.BAMGlobalScheduler?.acquire || root.BAMGlobalScheduler?.tryAcquire) {
        lr = await acquireSchedulerLease({
          platformId: 'vids',
          containerId: cid,
          emailKey: knownMail,
          taskId: 'vids_login:' + cid,
          kind: 'login'
        }, { timeoutMs: 120000, shouldStop: () => loginStopRequested || (background && settings.running === false) });
        if (lr && !lr.ok) {
          if (lr.reason === 'aborted' || lr.reason === 'cancelled' || loginStopRequested) {
            return { ok: false, id: cid, cancelled: true, error: '已停止登录' };
          }
          if (lr.reason === 'container_busy' || lr.reason === 'email_busy') {
            return { ok: false, id: cid, skipped: true, busy: true, error: '账号正忙（其他平台占用中）' };
          }
          return { ok: false, id: cid, skipped: true, busy: true, error: '全局调度忙，暂缓登录' };
        }
      }
      const leaseId = lr?.lease?.leaseId || '';
      let leaseHb = null;
      let acquiredBusy = false;
      let tempTabId = null;
      try {
        if (busyAccounts.has(cid)) {
          return { ok: false, id: cid, skipped: true, error: '账号正忙' };
        }
        busyAccounts.add(cid);
        acquiredBusy = true;
        leaseHb = leaseId && root.BAMGlobalScheduler?.renew
          ? setInterval(() => { try { root.BAMGlobalScheduler.renew(leaseId); } catch (_) {} }, 45_000)
          : null;
        leaseHb?.unref?.();
        a.note = '正在自动登录 Google Vids…';
        a.error = '';
        notify();
        const creds = await resolveAccountCreds(cid);
        const windowId = await hostWindowId();
        const visible = !!settings.visibleTab;
        const tab = await api.tabs.create({
          ...(windowId != null ? { windowId } : {}),
          url: VIDS_CREATE_URL,
          cookieStoreId: cid,
          active: visible
        });
        tempTabId = tab.id;
        if (leaseId && tempTabId != null) {
          root.BAMGlobalScheduler?.attachTab?.(leaseId, tempTabId, { releaseOnClose: false });
        }
        api.sessions?.setTabValue?.(tab.id, 'bamWorker', '1')?.catch?.(() => {});
        if (!visible && api.tabs.hide) await api.tabs.hide([tempTabId]).catch(() => {});
        Promise.resolve(api.tabs.update?.(tempTabId, { autoDiscardable: false })).catch(() => {});

        const loginRes = await flowLogin.runFlowLogin(
          api,
          tempTabId,
          creds,
          step => {
            if (step) {
              a.note = `自动登录：${step}`;
              notify();
            }
          },
          {
            targetUrl: VIDS_CREATE_URL,
            fallbackHomeUrl: VIDS_CREATE_URL,
            allowNoCreds: true,
            ...(lr?.ok ? { leaseHeld: true } : {})
          }
        );

        // 先关闭登录临时标签，避免与随后的 checkAccount 探测标签冲突
        if (tempTabId != null) {
          const closingId = tempTabId;
          tempTabId = null;
          await api.tabs.remove(closingId).catch(() => {});
        }

        if (loginRes?.ok) {
          if (loginRes.email) a.email = String(loginRes.email).trim();
          a.signedIn = true;
          a.everLoggedIn = true;
          a.error = '';
          if (a.state === 'signedOut') a.state = 'healthy';
          await syncFlowSignedIn(cid, a.email || creds.email || '');
          await saveLedger();
          log('info', `自动登录成功 ${cid}（${loginRes.tier || 'L1'}，${loginRes.reusedSession ? '免密复用' : '凭据登录'}），开始检测实时配额`);
          // 登录完成后立即探测实时 Google Vids 配额（沿用当前 busy 锁防被队列抢占）
          const checkRes = (runner && typeof runner.checkAccount === 'function')
            ? await checkAccountInner(cid, { holdBusy: false })
            : { ok: true, id: cid, state: a.state, signedIn: true };
          return {
            ok: true,
            id: cid,
            tier: loginRes.tier || '',
            reusedSession: !!loginRes.reusedSession,
            email: a.email || '',
            check: checkRes,
            state: a.state,
            quotaExhausted: !!a.quotaExhausted,
            remainingSeconds: a.remainingSeconds,
            serverQuotaText: a.serverQuotaText || ''
          };
        }

        if (loginRes?.unusable) {
          a.state = 'unusable';
          a.enabled = false;
          a.signedIn = false;
          a.note = String(loginRes.unusable);
          a.error = a.note;
          a.checkedAt = Date.now();
          await saveLedger();
          log('warn', `自动登录判定不能用 ${cid}：${a.note}`);
          return { ok: false, id: cid, state: 'unusable', unusable: a.note, error: a.note };
        }

        const errMsg = loginRes?.manual || loginRes?.error || 'Google Vids 自动登录未完成';
        a.state = 'signedOut';
        a.signedIn = false;
        a.note = String(errMsg);
        a.error = a.note;
        a.checkedAt = Date.now();
        await saveLedger();
        log('warn', `自动登录未完成 ${cid}：${a.note}`);
        return { ok: false, id: cid, state: 'signedOut', needCreds: !!loginRes?.needCreds, error: a.note };
      } catch (e) {
        const msg = e.message || String(e);
        a.note = `自动登录异常：${msg}`;
        a.error = a.note;
        await saveLedger().catch(err => { globalThis.__bamSwallow?.('vids-tasks:loginCatchSave', err); });
        log('error', `自动登录异常 ${cid}：${msg}`);
        return { ok: false, id: cid, state: a.state, error: msg };
      } finally {
        if (tempTabId != null) {
          await api?.tabs?.remove?.(tempTabId).catch(err => { globalThis.__bamSwallow?.('vids-tasks:loginCloseTempTab', err); });
        }
        if (acquiredBusy) busyAccounts.delete(cid);
        if (leaseHb) clearInterval(leaseHb);
        if (leaseId) {
          try { root.BAMGlobalScheduler?.release?.(leaseId); } catch (_) {}
          try { root.BAMGlobalScheduler?.requestPump?.('vids:loginDone'); } catch (_) {}
        }
        notify();
        pump().catch(err => { globalThis.__bamSwallow?.('vids-tasks:loginFinallyPump', err); });
      }
    }

    async function loginAccounts(ids, loginOpts = {}) {
      await load();
      loginStopRequested = false;
      const isBg = Boolean(loginOpts?.background);
      const flowLogin = root.BAMFlowLogin;
      if (!flowLogin || typeof flowLogin.runFlowLogin !== 'function') {
        throw Error('Google 自动登录模块未初始化');
      }
      let targets = Array.isArray(ids) ? [...new Set(ids.map(x => String(x || '').trim()).filter(Boolean))] : [];
      if (!targets.length) {
        const list = await listAccounts();
        targets = list.filter(a => !a.busy && !a.dupOf && a.state !== 'unusable').map(a => a.id);
      }
      const cap = isBg
        ? BG_AUTO_RELOGIN_CAP
        : Math.max(1, Math.min(BG_AUTO_RELOGIN_CAP, Number(flowTasks?.sharedPool?.getSettings?.()?.loginConcurrency) || 1));
      const results = await runWithPool(targets, cap, cid => {
        if (loginStopRequested || (isBg && settings.running === false)) {
          return Promise.resolve({ ok: false, id: cid, cancelled: true, error: '已停止登录' });
        }
        return loginOneAccount(cid, { background: isBg }).catch(e => ({ ok: false, id: cid, error: e.message || String(e) }));
      });
      return {
        total: targets.length,
        ok: results.filter(r => r.ok).length,
        unusable: results.filter(r => !r.ok && r.state === 'unusable').length,
        failed: results.filter(r => !r.ok).length,
        results
      };
    }

    // ---- 任务创建与队列管理 ----
    async function createTasks(input, createOpts = {}) {
      await load();
      const now = Date.now();
      const hasProductsOrRedo = input && !Array.isArray(input) && (
        (Array.isArray(input.products) && input.products.length > 0) ||
        (Array.isArray(input.redo) && input.redo.length > 0)
      );
      const isMsg = input && !Array.isArray(input) && (input.products || input.redo || input.items || input.tasks || input.prompt);
      const items = hasProductsOrRedo
        ? flattenProducts(input, tasks)
        : (Array.isArray(input)
          ? input
          : (Array.isArray(input?.items)
            ? input.items
            : (Array.isArray(input?.tasks)
              ? input.tasks
              : (input?.prompt ? [input] : []))));
      const msgObj = (input && !Array.isArray(input)) ? input : {};
      if (items.length > MAX_BATCH_TASKS) {
        throw Error(`单批最多 ${MAX_BATCH_TASKS} 条 Vids 任务（当前 ${items.length} 条），请分批提交`);
      }
      if (tasks.length + items.length > MAX_TOTAL_TASKS) {
        throw Error(`Vids 任务总量超过 ${MAX_TOTAL_TASKS} 条，请先清理已完成/失败任务`);
      }
      const batchName = (isMsg ? input.batchName : createOpts.batchName) || 'Vids批次';
      const batchId = createOpts.batchId || `vids_b_${now}`;
      const created = [];
      const seenIds = new Set(tasks.map(t => t.id));

      items.forEach((raw, i) => {
        if (String(raw.prompt || '').length > MAX_PROMPT_CHARS) {
          throw Error(`第 ${i + 1} 条：提示词超过 ${MAX_PROMPT_CHARS} 字符上限`);
        }
        const imageIds = [
          ...new Set(Array.isArray(raw.imageIds) ? raw.imageIds.filter(Boolean) : [raw.imageId].filter(Boolean))
        ].slice(0, MAX_REFS);
        const norm = normalizeParams({
          mode: raw.mode || createOpts.mode || input?.settings?.mode,
          aspect: raw.aspect || createOpts.aspect || input?.settings?.aspect,
          duration: raw.duration ?? raw.durationSec ?? createOpts.duration ?? input?.settings?.duration,
          resolution: LOCKED_RESOLUTION,
          count: LOCKED_COUNT,
          imageCount: imageIds.length
        });
        const v = validateParams({ prompt: raw.prompt, mode: norm.mode, imageCount: imageIds.length });
        if (!v.ok) throw Error(`第 ${i + 1} 条：${v.error}`);

        const productIndex = raw.productIndex ?? i;
        const productName = raw.productName || `任务${productIndex + 1}`;
        const segIndex = Math.min(9999, Math.max(1, Math.floor(finiteNum(raw.segIndex, 1)) || 1));
        const segCount = Math.min(9999, Math.max(1, Math.floor(finiteNum(raw.segCount, 1)) || 1));
        let taskId = raw.id || `vids_${now}_${i}_${Math.random().toString(36).slice(2, 7)}`;
        if (seenIds.has(taskId)) taskId = `vids_${now}_${i}_${Math.random().toString(36).slice(2, 9)}`;
        seenIds.add(taskId);

        created.push({
          id: taskId,
          platform: 'vids',
          batchId: raw.batchId || batchId,
          batchName: raw.batchName || batchName,
          productId: raw.productId || `vids_p_${now}_${productIndex}`,
          productName,
          productNo: productIndex + 1,
          segIndex,
          segNo: segIndex,
          segCount,
          copy: LOCKED_COUNT,
          count: LOCKED_COUNT,
          segmentName: raw.name || (segCount === 1 ? productName : `${productName}-${segIndex}`),
          version: Math.min(9999, Math.max(1, Math.floor(finiteNum(raw.version, 1)) || 1)),
          prompt: String(raw.prompt || '').trim().slice(0, MAX_PROMPT_CHARS),
          imageId: imageIds[0] || null,
          imageIds,
          imageName: raw.imageName || (imageIds.length ? `${imageIds.length}张参考图` : '文生视频'),
          model: norm.model,
          mode: norm.mode,
          duration: norm.duration,
          durationSec: norm.durationSec,
          aspect: norm.aspect,
          resolution: LOCKED_RESOLUTION,
          status: 'queued',
          stage: '排队中',
          account: '',
          accountName: '',
          createdAt: now + i,
          startedAt: 0,
          doneAt: 0,
          file: '',
          downloadId: null,
          error: '',
          uncertain: false,
          clicked: false,
          charged: false,
          attempts: 0,
          triedAccounts: [],
          docUrl: '',
          detail: null,
          cloudVideoUrl: '',
          deliveryMode: String(raw.deliveryMode || createOpts.deliveryMode || msgObj.deliveryMode || '').trim(),
          uploadToDrive: Boolean(raw.uploadToDrive ?? createOpts.uploadToDrive ?? msgObj.uploadToDrive),
          driveFolder: String(raw.driveFolder || createOpts.driveFolder || msgObj.driveFolder || '').trim(),
          autoSendToReview: Boolean(raw.autoSendToReview ?? createOpts.autoSendToReview ?? msgObj.autoSendToReview),
          remoteOwned: Boolean(raw.remoteOwned ?? createOpts.remoteOwned ?? msgObj.remoteOwned ?? msgObj.remote)
        });
      });

      if (created.length) {
        needsIdleSweep = true;
        for (const t of created) removedIds.delete(t.id);
        tasks.push(...created);
        await persistTasksMap();
        notify();
        pump().catch(() => {});
      }
      return created;
    }

    async function getState() {
      await load();
      const list = await listAccounts();
      const stats = {
        total: tasks.length,
        queued: tasks.filter(t => t.status === 'queued').length,
        running: tasks.filter(t => ACTIVE.has(t.status)).length,
        done: tasks.filter(t => t.status === 'done').length,
        failed: tasks.filter(t => t.status === 'failed').length,
        accountsEnabled: list.filter(e => e.enabled).length,
        accountsUsable: list.filter(e => eligible(e, { durationSec: MIN_DURATION })).length,
        remainingClips: list.filter(e => e.enabled).reduce((n, e) => n + e.remainingClips, 0),
        remainingSeconds: list.filter(e => e.enabled).reduce((n, e) => n + (e.remainingSeconds != null ? e.remainingSeconds : 0), 0),
        usedClips: list.reduce((n, e) => n + e.usedClips, 0),
        usedSeconds: list.reduce((n, e) => n + e.usedSeconds, 0)
      };
      return {
        tasks: tasks.slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)),
        running: settings.running !== false,
        accounts: list.map(publicAccount),
        settings: { visibleTab: !!settings.visibleTab },
        stats
      };
    }

    async function listTasks() {
      await load();
      return tasks.slice();
    }

    async function setRunning(val) {
      await load();
      settings.running = !!val;
      if (!settings.running) {
        loginStopRequested = true;
        checkStopRequested = true;
        stopPollTimer();
        clearCooldownTimer();
        clearPaceTimer();
        try { root.BAMGlobalScheduler?.notifyPause?.(); } catch (_) {}
      }
      await saveSettings();
      notify();
      if (settings.running) pump().catch(() => {});
      return settings;
    }

    const find = id => tasks.find(t => t.id === id);

    async function updateTask(id, patch = {}) {
      await load();
      const t = find(id);
      if (!t) throw Error('找不到该 Google Vids 任务');
      if (ACTIVE.has(t.status) || runningIds.has(t.id)) {
        throw Error('这条任务正在执行或下载中，不能修改');
      }
      const p = (patch && typeof patch.patch === 'object' && patch.patch)
        ? { ...patch, ...patch.patch }
        : (patch || {});

      let nextPrompt = t.prompt;
      if (p.prompt !== undefined) {
        nextPrompt = String(p.prompt ?? '').trim();
        if (!nextPrompt) throw Error('提示词不能为空（Vids 文生/图生都要写提示词）');
        if (nextPrompt.length > MAX_PROMPT_CHARS) {
          throw Error(`提示词超过 ${MAX_PROMPT_CHARS} 字符上限`);
        }
      }

      let nextDurationSec = finiteNum(t.durationSec, parseSec(t.duration));
      if (p.duration !== undefined || p.durationSec !== undefined) {
        const rawDur = p.duration !== undefined ? p.duration : p.durationSec;
        const durStr = String(rawDur ?? '').trim();
        const m = durStr.match(/^(\d+)\s*(?:秒|s|sec|secs|seconds?)?$/i);
        if (!m) {
          throw Error(`视频时长格式无效：${durStr || '(空)'}（Vids 仅支持 ${MIN_DURATION}~${MAX_DURATION} 秒）`);
        }
        const sec = Number(m[1]);
        if (!Number.isInteger(sec) || sec < MIN_DURATION || sec > MAX_DURATION) {
          throw Error(`Vids 视频时长仅支持 ${MIN_DURATION}~${MAX_DURATION} 秒（当前输入 ${sec} 秒）`);
        }
        nextDurationSec = sec;
      }

      let nextAspect = t.aspect === '16:9' ? '16:9' : '9:16';
      if (p.aspect !== undefined) {
        const asp = String(p.aspect ?? '').trim();
        if (asp !== '9:16' && asp !== '16:9') {
          throw Error(`Vids 画面比例仅支持 9:16 或 16:9（当前输入：${asp || '(空)'}）`);
        }
        nextAspect = asp;
      }

      if (p.dropImages === true) {
        t.imageId = '';
        t.imageIds = [];
        t.images = [];
        t.refImages = [];
        t.imageName = '';
        t.mode = 'text';
      }

      const imageCount = Array.isArray(t.imageIds) ? t.imageIds.length : (t.imageId ? 1 : 0);
      const v = validateParams({ prompt: nextPrompt, mode: t.mode, imageCount });
      if (!v.ok) throw Error(v.error);

      t.prompt = nextPrompt;
      t.durationSec = nextDurationSec;
      t.duration = `${nextDurationSec}秒`;
      t.aspect = nextAspect;

      const notice = (imageCount > 0 && nextDurationSec > 10)
        ? 'Vids 图生/多图模式开放 3~15 秒（已按 Vids 规则放行超过 10 秒时长）'
        : '';

      if (p.requeue === true || p.dropImages === true) {
        Object.assign(t, {
          status: 'queued',
          stage: p.dropImages === true ? '去图重投排队中' : '排队中',
          error: '',
          policy: false,
          policyBlocked: false,
          policyKind: '',
          policyBadge: '',
          remediationHint: '',
          clicked: false,
          submittedAt: 0,
          uncertain: false,
          charged: false,
          attempts: 0,
          triedAccounts: [],
          account: '',
          accountName: '',
          detail: null
        });
      }

      await saveTask(t);
      if (p.requeue === true || p.dropImages === true) {
        pump().catch(err => { globalThis.__bamSwallow?.('vids-tasks:updateTaskPump', err); });
      }
      return { ok: true, task: t, ...(notice ? { notice } : {}) };
    }

    async function dropImagesAndRetryTask(id) {
      await load();
      const t = find(id);
      if (!t) throw Error('找不到该 Google Vids 任务');
      if (ACTIVE.has(t.status)) throw Error('这条任务正在执行，不能去图重投');
      Object.assign(t, {
        imageId: '',
        imageIds: [],
        images: [],
        refImages: [],
        imageName: '',
        mode: 'text',
        status: 'queued',
        stage: '去图重投排队中',
        error: '',
        policy: false,
        policyBlocked: false,
        policyKind: '',
        policyBadge: '',
        remediationHint: '',
        clicked: false,
        submittedAt: 0,
        uncertain: false,
        resumePhase: '',
        charged: false,
        attempts: 0,
        triedAccounts: [],
        account: '',
        accountName: '',
        detail: null
      });
      await saveTask(t);
      pump().catch(() => {});
      return { ok: true, task: t };
    }

    async function retryTask(id, force = false) {
      await load();
      const t = find(id);
      if (!t) throw Error('找不到该 Google Vids 任务');
      if (ACTIVE.has(t.status)) throw Error('这条任务正在执行，不能重试');
      if (t.status !== 'crash_uncertain' && (t.clicked || t.uncertain) && !force) {
        throw Error('这条已经点过生成（额度已扣），重试会再次生成并扣额度；确认后请用强制重试');
      }
      Object.assign(t, {
        status: 'queued',
        stage: '排队中',
        error: '',
        policy: false,
        policyBlocked: false,
        policyKind: '',
        policyBadge: '',
        remediationHint: '',
        clicked: false,
        submittedAt: 0,
        uncertain: false,
        resumePhase: '',
        charged: false,
        attempts: 0,
        triedAccounts: [],
        account: '',
        accountName: '',
        detail: null
      });
      await saveTask(t);
      pump().catch(() => {});
      return t;
    }

    async function cancelTask(id) {
      await load();
      const t = find(id);
      if (!t) throw Error('找不到该 Google Vids 任务');
      if (ACTIVE.has(t.status)) {
        cancelReq.add(id);
        t.stage = '取消中…';
        await saveTask(t);
        return t;
      }
      if (['queued', 'paused'].includes(t.status)) {
        Object.assign(t, { status: 'failed', stage: '已取消', error: '已手动取消', doneAt: Date.now() });
        await saveTask(t);
      }
      return t;
    }

    async function pauseTask(id) {
      await load();
      const t = find(id);
      if (!t) throw Error('找不到该 Google Vids 任务');
      if (t.status === 'queued') {
        t.status = 'paused';
        t.stage = '已暂停';
        await saveTask(t);
        return 'paused';
      }
      if (ACTIVE.has(t.status) && !t.clicked) {
        pauseReq.add(id);
        return 'pending';
      }
      throw Error('只有排队中（或还没点生成）的 Vids 任务可以暂停');
    }

    async function unpauseTask(id) {
      await load();
      const t = find(id);
      if (!t) throw Error('找不到该 Google Vids 任务');
      if (t.status !== 'paused') throw Error('该任务未处于暂停状态');
      t.status = 'queued';
      t.stage = '排队中';
      await saveTask(t);
      pump().catch(() => {});
      return true;
    }

    async function cleanupImages(removed) {
      if (!db || typeof db.deleteImage !== 'function') return;
      const keep = new Set();
      for (const t of tasks) (t.imageIds || []).forEach(id => id && keep.add(id));
      try {
        const draftRaw = typeof localStorage !== 'undefined' ? localStorage.getItem('bam_vidsCreate1') : null;
        if (draftRaw) {
          for (const t of removed) {
            for (const id of t.imageIds || []) if (id && draftRaw.includes(id)) keep.add(id);
          }
        }
      } catch (err) { globalThis.__bamSwallow?.('vids-tasks:cleanupImagesDraft', err); }
      const cand = new Set();
      for (const t of removed) (t.imageIds || []).forEach(id => id && cand.add(id));
      await Promise.all([...cand].filter(id => !keep.has(id)).map(id => db.deleteImage(id).catch(err => { globalThis.__bamSwallow?.('vids-tasks:cleanupDeleteImage', err); })));
    }

    async function removeTask(id) {
      await load();
      const idx = tasks.findIndex(t => t.id === id);
      if (idx === -1) return false;
      const [t] = tasks.splice(idx, 1);
      removedIds.add(id);
      if (ACTIVE.has(t.status)) cancelReq.add(id);
      if (t.downloadId != null) api?.downloads?.cancel?.(t.downloadId).catch(() => {});
      await persistTasksMap();
      await cleanupImages([t]);
      notify();
      return true;
    }

    async function clearDone() {
      await load();
      const done = tasks.filter(t => t.status === 'done');
      tasks = tasks.filter(t => t.status !== 'done');
      done.forEach(t => removedIds.add(t.id));
      await persistTasksMap();
      await cleanupImages(done);
      notify();
      return done.length;
    }

    async function clearAll() {
      await load();
      clearPaceTimer();
      const all = tasks.slice();
      tasks = [];
      for (const t of all) {
        removedIds.add(t.id);
        if (ACTIVE.has(t.status)) cancelReq.add(t.id);
      }
      await persistTasksMap();
      await cleanupImages(all);
      notify();
      return all.length;
    }

    // ---- 账号控制 ----
    async function toggleAccount(id, enabled) {
      await load();
      const a = ensureLedger(id);
      a.enabled = !!enabled;
      await saveLedger();
      pump().catch(() => {});
      return a;
    }

    async function setAccountLimit(id, limit = {}) {
      await load();
      const a = ensureLedger(id);
      if (limit.limitMode === 'clips' || limit.limitMode === 'seconds') a.limitMode = limit.limitMode;
      const lim = v => {
        const n = Number(v);
        if (!Number.isFinite(n)) throw Error('额度上限必须是有限数字');
        return Math.min(MAX_LIMIT, Math.max(0, Math.floor(n)));
      };
      if (limit.limitClips != null) a.limitClips = lim(limit.limitClips);
      if (limit.limitSeconds != null) a.limitSeconds = lim(limit.limitSeconds);
      a.limitCustom = true;
      if (a.state === 'quota' && !a.quotaExhausted && canAfford(a, MIN_DURATION)) {
        a.state = 'healthy';
        a.note = '';
        a.error = '';
      }
      await saveLedger();
      pump().catch(() => {});
      return a;
    }

    async function resetAccountUsage(id) {
      await load();
      const a = ensureLedger(id);
      a.usedClips = 0;
      a.usedSeconds = 0;
      a.quotaExhausted = false;
      a.remainingSeconds = null;
      a.resetAt = null;
      a.serverQuotaText = '';
      a.via = '';
      if (a.state === 'quota') {
        a.state = 'healthy';
        a.note = '';
        a.error = '';
      }
      await saveLedger();
      pump().catch(() => {});
      return a;
    }

    async function markAccountUnusable(id, value = true, note = '', markOpts = {}) {
      await load();
      if (markOpts && markOpts.onlyExisting && !ledger[id]) return null;
      const a = ensureLedger(id);
      if (value) {
        if (markOpts && markOpts.auto && a.state === 'unusable') return a;
        a.state = 'unusable';
        a.enabled = false;
        a.note = String(note || '手动标记：不能用');
        a.error = a.note;
      } else {
        a.state = 'healthy';
        a.enabled = true;
        a.quotaExhausted = false;
        a.note = '';
        a.error = '';
      }
      await saveLedger();
      if (!value) pump().catch(() => {});
      return a;
    }

    async function openAccount(id, docUrl) {
      await load();
      let cid = String(id || '').trim();
      let targetDoc = docUrl || '';
      if (cid.startsWith('vids_')) {
        const t = find(cid);
        if (t) {
          cid = t.account || cid;
          if (!targetDoc && t.docUrl) targetDoc = t.docUrl;
        }
      }
      if (!cid) throw Error('缺少账号容器 ID');
      const openFn = runner && (typeof runner.showTab === 'function'
        ? runner.showTab
        : (typeof runner.openAccount === 'function' ? runner.openAccount : null));
      if (openFn) return openFn(cid, targetDoc);
      if (api?.tabs) {
        const tabs = await api.tabs.query({ cookieStoreId: cid }).catch(() => []);
        const hit = tabs.find(t => /^https:\/\/docs\.google\.com\/videos/.test(t.url || ''));
        if (hit) {
          if (api.tabs.show) await api.tabs.show([hit.id]).catch(() => {});
          await api.tabs.update(hit.id, { active: true }).catch(() => {});
          await api.windows?.update?.(hit.windowId, { focused: true }).catch(() => {});
          return hit.id;
        }
        const windowId = await hostWindowId();
        const created = await api.tabs.create({
          url: targetDoc || VIDS_URL,
          cookieStoreId: cid,
          active: true,
          ...(windowId != null ? { windowId } : {})
        });
        await api.windows?.update?.(created.windowId, { focused: true }).catch(() => {});
        return created.id;
      }
      throw Error('Vids 执行器未初始化');
    }

    async function closeAccount(id) {
      await load();
      const cid = String(id || '').trim();
      if (!cid) throw Error('缺少账号容器 ID');
      const closeFn = runner && (typeof runner.closeTab === 'function'
        ? runner.closeTab
        : (typeof runner.closeAccount === 'function' ? runner.closeAccount : null));
      if (closeFn) {
        await closeFn(cid);
        return { ok: true, id: cid };
      }
      if (api?.tabs?.query && api?.tabs?.remove) {
        const tabs = await api.tabs.query({ cookieStoreId: cid }).catch(() => []);
        const vidsTabs = tabs.filter(t => /^https:\/\/docs\.google\.com\/videos/.test(t.url || ''));
        if (vidsTabs.length) await api.tabs.remove(vidsTabs.map(t => t.id)).catch(() => {});
      }
      return { ok: true, id: cid };
    }

    async function setVisibleTab(val) {
      await load();
      settings.visibleTab = !!val;
      await saveSettings();
      notify();
      return settings;
    }

    // ---- 统一消息分发（覆盖 accounts.js / create.js / background.js 全部 op）----
    async function dispatch(msg = {}) {
      const op = String(msg?.op || '').trim();
      switch (op) {
        case 'state':
          return getState();
        case 'add': {
          const created = await createTasks(msg);
          return {
            added: created.length,
            batchId: created[0]?.batchId || '',
            taskIds: created.map(t => t.id),
            tasks: created
          };
        }
        case 'toggle':
        case 'enableAccount':
          return toggleAccount(msg.id, msg.enabled);
        case 'enableAccounts': {
          const ids = Array.isArray(msg.ids) ? msg.ids : [];
          for (const id of ids) {
            if (id) await toggleAccount(id, msg.enabled);
          }
          return { ok: true, count: ids.length };
        }
        case 'limit':
          return setAccountLimit(msg.id, msg.limit && typeof msg.limit === 'object' ? msg.limit : msg);
        case 'reset':
        case 'resetQuota':
          return resetAccountUsage(msg.id);
        case 'mark':
          return markAccountUnusable(msg.id, !!msg.value, msg.note, msg.opts);
        case 'open':
        case 'openAccount':
        case 'show':
          return openAccount(msg.account || msg.id, msg.docUrl || msg.url);
        case 'closeAccount':
          return closeAccount(msg.id);
        case 'checkAccount':
          return checkAccount(msg.id);
        case 'checkAccounts':
          return checkAccounts(msg.ids || (msg.id ? [msg.id] : []));
        case 'loginAccounts':
        case 'login':
          return loginAccounts(msg.ids || (msg.id ? [msg.id] : []));
        case 'stopLogin':
          loginStopRequested = true;
          checkStopRequested = true;
          try { root.BAMGlobalScheduler?.notifyPause?.(); } catch (_) {}
          notify();
          return { ok: true };
        case 'visible':
          return setVisibleTab(msg.value !== undefined ? msg.value : msg.visible);
        case 'pause':
          return pauseTask(msg.id);
        case 'unpause':
          return unpauseTask(msg.id);
        case 'updateTask':
          return updateTask(msg.id, msg);
        case 'dropImagesAndRetry':
          return dropImagesAndRetryTask(msg.id);
        case 'retry':
          return msg.dropImages === true ? dropImagesAndRetryTask(msg.id) : retryTask(msg.id, !!msg.force);
        case 'retryProduct': {
          await load();
          const pid = String(msg.productId || '');
          const list = tasks.filter(t => t.productId === pid && (t.status === 'failed' || t.status === 'crash_uncertain'));
          for (const t of list) await retryTask(t.id, !!msg.force || t.status === 'crash_uncertain').catch(() => {});
          return { retried: list.length };
        }
        case 'retryBatch': {
          await load();
          const bid = String(msg.batchId || '');
          const list = tasks.filter(t => t.batchId === bid && (t.status === 'failed' || t.status === 'crash_uncertain'));
          for (const t of list) await retryTask(t.id, !!msg.force || t.status === 'crash_uncertain').catch(() => {});
          return { retried: list.length };
        }
        case 'cancel':
          return cancelTask(msg.id);
        case 'remove':
        case 'delete':
          return removeTask(msg.id);
        case 'clearDone':
          return { deleted: await clearDone() };
        case 'clearAll':
          return { deleted: await clearAll() };
        case 'running':
        case 'setRunning':
          return setRunning(msg.running !== undefined ? msg.running : msg.value);
        default:
          throw Error(`未知的 Google Vids 操作：${op || '(空)'}`);
      }
    }

    if (typeof root.BAMGlobalScheduler?.registerPlatform === 'function') {
      unregPlatform = root.BAMGlobalScheduler.registerPlatform({
        id: 'vids',
        priority: 1,
        costWeight: 1,
        isEnabled: () => settings.running !== false,
        hasPendingWork: () => tasks.some(t => t && (t.status === 'queued' || t.status === 'resume')),
        nextRetryAt: () => earliestCooldownOrResetMs(),
        onWake: () => { void pump().catch(() => {}); }
      });
    }
    if (typeof root.BAMGlobalScheduler?.registerWake === 'function') {
      unregWake = root.BAMGlobalScheduler.registerWake('vids', () => { void pump().catch(() => {}); });
    } else if (flowTasks?.sharedPool?.registerWake) {
      unregWake = flowTasks.sharedPool.registerWake(() => { void pump().catch(() => {}); });
    }

    return {
      dispatch,
      load,
      disconnect,
      pump,
      getState,
      listTasks,
      listAccounts,
      createTasks,
      setRunning,
      activeCount,
      busyAccountIds,
      retryTask,
      updateTask,
      refreshQuotaAfterTask,
      cancelTask,
      pauseTask,
      unpauseTask,
      removeTask,
      clearDone,
      clearAll,
      toggleAccount,
      setAccountLimit,
      resetAccountUsage,
      markAccountUnusable,
      openAccount,
      closeAccount,
      checkAccount,
      checkAccounts,
      loginAccounts,
      setVisibleTab
    };
  }

  root.BAMVidsTasks = {
    createVidsTasks,
    _pure: {
      MONTHLY_CLIPS,
      emailKey,
      rollMonth,
      remaining,
      canAfford,
      eligible,
      pickFrom,
      flattenProducts,
      normalizeParams,
      validateParams
    }
  };
})(typeof globalThis === 'object' ? globalThis : this);
