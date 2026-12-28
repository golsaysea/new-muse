/* Muses (https://muse.ai/) Video Task Queue & Normal Round-Robin Scheduler.
 * - Platform 'muses', task ID prefix 'muses_', storage.local keys:
 *   'bam_muses_tasks_v1' & 'bam_muses_accounts_v1'.
 * - Stores all 0..8 reference images as Blobs in BAMFlowDB (id: 'ms_img_...'),
 *   with ZERO Base64 dataUrl persisted in storage.local.
 * - Shares main global concurrency (deps.globalBusy / deps.globalCap) with zero
 *   separate platform concurrency, auto-failovers up to 4 accounts, waits 15s
 *   on no_available_account, closes idle Muses tabs after 10s, and supports
 *   shared local/cloud/both delivery with cookie-free MP4 ftyp verification. */
(root => {
  'use strict';

  const PLATFORM = 'muses';
  const TASK_PREFIX = 'muses_';
  const IMAGE_PREFIX = 'ms_img_';
  const AUDIO_PREFIX = 'ms_aud_';
  const TASKS_KEY = 'bam_muses_tasks_v1';
  const ACCOUNTS_KEY = 'bam_muses_accounts_v1';
  const SETTINGS_KEY = 'bam_muses_settings_v1';

  const MIN_DURATION = 4;
  const MAX_DURATION = 30;
  const DEFAULT_DURATION = 10;
  const DEFAULT_ASPECT = '9:16';
  const VALID_ASPECTS = new Set(['9:16', '16:9']);
  const MAX_IMAGES = 8;
  const MAX_AUDIOS = 3;
  const MAX_AUDIO_BYTES = 20 * 1048576;
  const MAX_FAILOVER_ACCOUNTS = 4;
  const MAX_VIDEO_TIMEOUT_FAILOVER = 2;
  const NO_ACCOUNT_WAIT_MS = 15000;
  const IDLE_TAB_CLOSE_MS = 10000;
  const IDLE_TAB_BUSY_RETRY_MS = 5000;
  const STARTUP_TAB_CLEANUP_MS = 3000;
  const ACCOUNT_COOLDOWN_MS = 60 * 60 * 1000;
  const DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000;
  const VERIFY_FILES_URL_TIMEOUT_MS = 20000;
  const VERIFY_FILES_URL_MAX_ATTEMPTS = 2;
  const DOWNLOAD_MAX_ATTEMPTS = 3;
  const DOWNLOAD_RETRY_DELAYS_MS = [2000, 4000];
  const MAX_TASKS_STORED = 500;
  const SAVE_TASKS_THROTTLE_MS = 500;
  const CHECK_ACCOUNTS_CONCURRENCY = 4;
  const MUSE_FILES_URL_RE = /^https:\/\/(?:[a-z0-9-]+\.)?muse\.ai\/(?:files|api\/[^/\s?#]+\/files)\/[A-Za-z0-9]/i;
  const MUSE_VIDEO_CDN_URL_RE = /^https:\/\/(?:(?:[a-z0-9-]+\.)*(?:cloudfront\.net|amazonaws\.com|r2\.dev|fbcdn\.net|metaaivm\.com)\/|[^\s"'`<>]+\.mp4(?:[?#]|$))/i;
  const MUSE_STATIC_ASSET_RE = /\.(?:png|jpe?g|webp|gif|svg|ico|css|js|mjs|woff2?|ttf|eot|map|json|html?|xml)(?:[?#]|$)/i;

  function isValidMusesRemoteVideoUrl(raw) {
    const u = String(raw || '').trim();
    if (!u || /\.\.\./.test(u) || MUSE_STATIC_ASSET_RE.test(u)) return false;
    if (MUSE_FILES_URL_RE.test(u)) return true;
    if (MUSE_VIDEO_CDN_URL_RE.test(u) && !/\/(?:_next\/static|static\/chunks|favicon)\//i.test(u)) return true;
    return false;
  }

  const ACTIVE_STATUSES = new Set(['preparing', 'submitting', 'running', 'generating', 'downloading']);
  const TERMINAL_STATUSES = new Set(['done', 'completed', 'failed', 'cancelled']);
  const FAILOVER_CODES = new Set(['rate_limited', 'weekly_quota_exhausted', 'service_overloaded', 'auth_required', 'captcha_required', 'region_unavailable', 'retryable']);

  function formatLocalDate(ts) {
    const d = new Date(Number(ts) || Date.now());
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  const uid = (prefix = TASK_PREFIX) => prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  const sleep = ms => new Promise(resolve => {
    const t = setTimeout(resolve, Math.max(0, ms));
    t?.unref?.();
  });

  function cleanSegment(raw, fallback = 'Muses') {
    let v = String(raw ?? '')
      .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
      .replace(/^[\s.]+|[\s.]+$/g, '')
      .slice(0, 60)
      .replace(/[\s.]+$/g, '');
    if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(v)) v = '_' + v;
    return v || fallback;
  }

  function normalizeAspect(raw, fallback = DEFAULT_ASPECT) {
    const s = String(raw ?? '').trim().replace(/：/g, ':');
    if (!s) return VALID_ASPECTS.has(fallback) ? fallback : DEFAULT_ASPECT;
    const low = s.toLowerCase();
    if (s === '竖屏' || s === '竖版' || low === 'portrait' || low === 'vertical') return '9:16';
    if (s === '横屏' || s === '横版' || low === 'landscape' || low === 'horizontal') return '16:9';
    if (VALID_ASPECTS.has(s)) return s;
    throw Error(`不支持的 Muses 画面比例：${raw}（仅支持 9:16 / 16:9）`);
  }

  function normalizeDuration(raw, fallback = DEFAULT_DURATION) {
    if (raw === undefined || raw === null || raw === '') return fallback;
    const s = String(raw).trim();
    if (!s) return fallback;
    const m = /^(\d+(?:\.\d+)?)\s*(?:秒|s(?:ec(?:onds?)?)?)?$/i.exec(s);
    if (!m) throw Error(`Muses 视频时长格式无效：${raw}（需为 ${MIN_DURATION}~${MAX_DURATION} 秒整数）`);
    const n = Math.round(Number(m[1]));
    if (!Number.isFinite(n) || n < MIN_DURATION || n > MAX_DURATION) {
      throw Error(`Muses 视频时长必须在 ${MIN_DURATION}~${MAX_DURATION} 秒之间（收到：${raw}）`);
    }
    return n;
  }

  function encodeBytesToBase64(u8) {
    const bytes = u8 instanceof Uint8Array ? u8 : new Uint8Array(u8 || []);
    if (typeof btoa !== 'function') {
      return typeof Buffer !== 'undefined' ? Buffer.from(bytes).toString('base64') : '';
    }
    const CHUNK = 0x8000;
    const parts = [];
    for (let i = 0; i < bytes.length; i += CHUNK) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK)));
    }
    return btoa(parts.join(''));
  }

  function decodeBase64ToBytes(b64) {
    if (typeof atob !== 'function') {
      return typeof Buffer !== 'undefined' ? new Uint8Array(Buffer.from(b64, 'base64')) : new Uint8Array(0);
    }
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function dataUrlToBlob(dataUrl, fallbackMime = 'image/png') {
    const raw = String(dataUrl || '').trim();
    const m = /^data:([^;,]+)?(?:;base64)?,(.*)$/is.exec(raw);
    if (!m) {
      const bytes = decodeBase64ToBytes(raw);
      return { blob: new Blob([bytes], { type: fallbackMime }), mime: fallbackMime };
    }
    const mime = (m[1] || fallbackMime || 'image/png').trim();
    const isBase64 = /;base64,/i.test(raw.slice(0, raw.indexOf(',') + 1));
    const body = m[2] || '';
    const bytes = isBase64
      ? decodeBase64ToBytes(body.replace(/\s+/g, ''))
      : new TextEncoder().encode(decodeURIComponent(body));
    return { blob: new Blob([bytes], { type: mime }), mime };
  }

  async function blobToDataUrl(blob, fallbackMime = 'image/png') {
    if (!blob) return '';
    const mime = blob.type || fallbackMime || 'image/png';
    if (typeof blob.arrayBuffer === 'function') {
      const u8 = new Uint8Array(await blob.arrayBuffer());
      return `data:${mime};base64,${encodeBytesToBase64(u8)}`;
    }
    if (blob instanceof Uint8Array) {
      return `data:${mime};base64,${encodeBytesToBase64(blob)}`;
    }
    if (blob instanceof ArrayBuffer) {
      return `data:${mime};base64,${encodeBytesToBase64(new Uint8Array(blob))}`;
    }
    if (typeof FileReader === 'function') {
      return await new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result || ''));
        fr.onerror = () => reject(fr.error || Error('读取图片 Blob 失败'));
        fr.readAsDataURL(blob);
      });
    }
    throw Error('当前运行环境不支持读取图片 Blob');
  }

  function hasMp4FtypBox(u8) {
    if (!u8 || u8.length < 8) return false;
    if (u8[4] === 0x66 && u8[5] === 0x74 && u8[6] === 0x79 && u8[7] === 0x70) return true;
    const limit = Math.min(u8.length - 4, 64);
    for (let i = 0; i <= limit; i++) {
      if (u8[i] === 0x66 && u8[i + 1] === 0x74 && u8[i + 2] === 0x79 && u8[i + 3] === 0x70) {
        return true;
      }
    }
    return false;
  }

  function sanitizeImageRef(img, idx = 0) {
    if (!img) return null;
    if (typeof img === 'string') {
      const id = img.trim();
      if (!id || /^data:/i.test(id) || /^https?:\/\//i.test(id)) return null;
      return { id, name: `图${idx + 1}`, type: '' };
    }
    const id = String(img.id || img.imageId || '').trim();
    if (!id) return null;
    return {
      id,
      name: String(img.name || `图${idx + 1}`).trim(),
      type: String(img.type || '').trim()
    };
  }

  function guessAudioMime(name = '') {
    const low = String(name || '').trim().toLowerCase();
    if (low.endsWith('.wav')) return 'audio/wav';
    if (low.endsWith('.m4a')) return 'audio/mp4';
    if (low.endsWith('.ogg')) return 'audio/ogg';
    return 'audio/mpeg';
  }

  function sanitizeAudioRef(aud, idx = 0) {
    if (!aud) return null;
    if (typeof aud === 'string') {
      const id = aud.trim();
      if (!id || /^data:/i.test(id) || /^https?:\/\//i.test(id)) return null;
      return { id, name: `音频${idx + 1}`, type: '' };
    }
    const id = String(aud.id || aud.audioId || '').trim();
    if (!id) return null;
    return {
      id,
      name: String(aud.name || `音频${idx + 1}`).trim(),
      type: String(aud.type || '').trim()
    };
  }

  function sanitizeTaskForStorage(t) {
    if (!t || typeof t !== 'object') return t;
    const copy = { ...t };
    delete copy.dataUrl;
    delete copy.data;
    delete copy.base64;
    delete copy.bytesBase64;
    delete copy.blob;
    const imgs = Array.isArray(copy.images)
      ? copy.images.map((im, i) => sanitizeImageRef(im, i)).filter(Boolean).slice(0, MAX_IMAGES)
      : [];
    copy.images = imgs;
    copy.imageIds = imgs.map(im => im.id);
    if (!copy.imageId && imgs[0]?.id) copy.imageId = imgs[0].id;
    const auds = Array.isArray(copy.audios)
      ? copy.audios.map((a, i) => sanitizeAudioRef(a, i)).filter(Boolean).slice(0, MAX_AUDIOS)
      : (Array.isArray(copy.audioIds)
        ? copy.audioIds.map((id, i) => sanitizeAudioRef(id, i)).filter(Boolean).slice(0, MAX_AUDIOS)
        : []);
    copy.audios = auds;
    copy.audioIds = auds.map(a => a.id);
    return copy;
  }

  function clonePublicTask(t) {
    const clean = sanitizeTaskForStorage(t);
    return {
      ...clean,
      images: (clean.images || []).map(im => ({ ...im })),
      imageIds: [...(clean.imageIds || [])],
      audios: (clean.audios || []).map(a => ({ ...a })),
      audioIds: [...(clean.audioIds || [])],
      triedAccounts: Array.isArray(clean.triedAccounts) ? [...clean.triedAccounts] : []
    };
  }

  function normalizeJobError(errOrRes) {
    const rawCode = String(errOrRes?.code || errOrRes?.errorCode || '').trim();
    const message = String(errOrRes?.error || errOrRes?.message || errOrRes || 'Muses 生成失败').trim();
    let code = rawCode;
    if (!code) {
      if (/no_available_account/i.test(message)) code = 'no_available_account';
      else if (/weekly.?quota|周额度/i.test(message)) code = 'weekly_quota_exhausted';
      else if (/service_overloaded|模型(?:现在)?过载|服务(?:仍)?繁忙|这次没生成出来|查看预定任务/i.test(message)) code = 'service_overloaded';
      else if (/rate.?limit|quota|usage\s+limit|too\s+many\s+requests|额度|上限|429/i.test(message)) code = 'rate_limited';
      else if (/region_unavailable|所在地区.*不可用|替代成片|not available in .*region/i.test(message)) code = 'region_unavailable';
      else if (/auth_required|login|登录/i.test(message)) code = 'auth_required';
      else if (/captcha/i.test(message)) code = 'captcha_required';
      else if (/policy|refusal|违规|内容安全|拒绝生成|没能生成|未能生成|安全检查|安全过滤|拦下|拦截|没有成片|按柔化版/i.test(message)) code = 'policy_refusal';
    }
    if (code === 'cooldown') code = 'rate_limited';
    if (code === 'login_required' || code === 'not_logged_in') code = 'auth_required';
    const retryable = Boolean(errOrRes?.retryable) || FAILOVER_CODES.has(code);
    return { code: code || 'failed', message, retryable };
  }

  function collectRawImageInputs(spec) {
    if (!spec || typeof spec !== 'object') return [];
    const out = [];
    if (Array.isArray(spec.images) && spec.images.length) {
      for (const x of spec.images) {
        if (x) out.push(x);
      }
    } else if (Array.isArray(spec.imageIds) && spec.imageIds.length) {
      for (const id of spec.imageIds) {
        if (id) out.push({ id: String(id) });
      }
    }
    if (!out.length) {
      for (const k of ['image', 'imageId', 'imageUrl', 'url', 'dataUrl', 'image1', 'image2', 'image3', 'image4', 'image5', 'image6', 'image7', 'image8']) {
        if (spec[k]) out.push(spec[k]);
      }
    }
    return out;
  }

  function collectRawAudioInputs(spec) {
    if (!spec || typeof spec !== 'object') return [];
    const out = [];
    if (Array.isArray(spec.audios) && spec.audios.length) {
      for (const x of spec.audios) {
        if (x) out.push(x);
      }
    } else if (Array.isArray(spec.audioIds) && spec.audioIds.length) {
      for (const id of spec.audioIds) {
        if (id) out.push({ id: String(id) });
      }
    }
    if (!out.length) {
      for (const k of ['audio', 'audioId', 'audioUrl', 'audio1', 'audio2', 'audio3']) {
        if (spec[k]) out.push(spec[k]);
      }
    }
    return out;
  }

  function createMusesTasks(api = {}, deps = {}) {
    const DB = deps.db || root.BAMFlowDB;
    const museWeb = deps.museWeb || (root.BAMMuseWeb ? root.BAMMuseWeb.createMuseWeb(api, deps) : null);
    const sharedPool = deps.sharedPool || null;
    const rawCloudDeliver = deps.cloudDeliver || null;
    const cloudDeliver = typeof rawCloudDeliver === 'function'
      ? rawCloudDeliver
      : (rawCloudDeliver && typeof rawCloudDeliver.deliverRemoteUrl === 'function'
        ? (t, u, ex) => rawCloudDeliver.deliverRemoteUrl(t, u, ex)
        : null);
    const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
    const sleepFn = typeof deps.sleep === 'function' ? deps.sleep : sleep;
    const verifyTimeoutMs = Number(deps.verifyTimeoutMs) > 0 ? Number(deps.verifyTimeoutMs) : VERIFY_FILES_URL_TIMEOUT_MS;
    const downloadRetryDelaysMs = Array.isArray(deps.downloadRetryDelaysMs) ? deps.downloadRetryDelaysMs : DOWNLOAD_RETRY_DELAYS_MS;
    const log = (lvl, msg, extra) => {
      try { deps.log?.(lvl, '[Muses] ' + msg, extra); } catch (_) {}
    };

    function normalizeQuotaBucket(raw, ts) {
      if (raw && typeof raw === 'object' && raw.status === 'ready' && !raw.cooldownUntil && !raw.quotaReason && raw.quotaResetAt == null) {
        return { status: 'ready', cooldownUntil: 0, quotaReason: '', quotaResetAt: null };
      }
      const cd = Number(raw?.cooldownUntil || 0) || 0;
      const cooling = cd > ts;
      const rawSt = String(raw?.status || '').trim();
      const status = cooling ? 'cooldown' : (rawSt === 'cooldown' ? 'ready' : (rawSt || 'ready'));
      return {
        status,
        cooldownUntil: cooling ? cd : 0,
        quotaReason: cooling ? String(raw?.quotaReason || '') : '',
        quotaResetAt: cooling && Number.isFinite(Number(raw?.quotaResetAt)) && Number(raw?.quotaResetAt) > 0
          ? Number(raw.quotaResetAt)
          : null
      };
    }

    function isSameQuotaBucket(a, b) {
      if (a === b) return true;
      if (!a || !b) return false;
      return a.status === b.status
        && a.cooldownUntil === b.cooldownUntil
        && a.quotaReason === b.quotaReason
        && a.quotaResetAt === b.quotaResetAt;
    }

    function isSameAccountRecord(prev, next) {
      if (!prev || !next) return false;
      return prev.id === next.id
        && prev.name === next.name
        && prev.label === next.label
        && prev.email === next.email
        && prev.groupName === next.groupName
        && prev.unlinked === next.unlinked
        && prev.enabled === next.enabled
        && prev.status === next.status
        && prev.busy === next.busy
        && prev.everLoggedIn === next.everLoggedIn
        && prev.hasTab === next.hasTab
        && prev.cooldownUntil === next.cooldownUntil
        && prev.quotaReason === next.quotaReason
        && prev.quotaResetAt === next.quotaResetAt
        && prev.quotaRecoverEstimatedAt === next.quotaRecoverEstimatedAt
        && prev.quotaResetConfidence === next.quotaResetConfidence
        && prev.recent7dVideoCount === next.recent7dVideoCount
        && prev.lastUsedAt === next.lastUsedAt
        && prev.lastOkAt === next.lastOkAt
        && prev.lastCheckedAt === next.lastCheckedAt
        && prev.lastError === next.lastError
        && isSameQuotaBucket(prev.videoQuota, next.videoQuota)
        && isSameQuotaBucket(prev.imageQuota, next.imageQuota);
    }

    const getScheduler = () => deps.globalScheduler || root.BAMGlobalScheduler || null;
    const bypassLaunchGate = deps.startGapMinMs === 0 && deps.startGapMaxMs === 0;

    function resolveEmailKey(acc, allKnownEmails = null) {
      const cid = String(acc?.id || '').trim();
      if (!cid) return '';
      if (allKnownEmails && typeof allKnownEmails === 'object') {
        return String(allKnownEmails[cid] || acc?.email || '').trim();
      }
      const coord = root.BAMContainerCoordinator;
      const known = coord && typeof coord.getKnownEmail === 'function' ? coord.getKnownEmail(cid) : '';
      return String(known || acc?.email || '').trim();
    }

    function isGlobalConcurrencyFull() {
      const sched = getScheduler();
      if (sched && typeof sched.getGlobalBusyCount === 'function' && typeof deps.globalCap === 'function') {
        return sched.getGlobalBusyCount() >= deps.globalCap();
      }
      if (typeof sharedPool?.globalBusyCount === 'function' && typeof sharedPool?.cap === 'function') {
        return sharedPool.globalBusyCount() >= sharedPool.cap();
      }
      return Boolean(deps.globalBusy && deps.globalCap && deps.globalBusy() >= deps.globalCap());
    }

    let tasks = [];
    let accounts = {};
    let settings = { running: true, seqCounter: 0 };
    let loaded = false;
    let loadPromise = null;
    let pumping = false;
    let pumpAgain = false;
    let pollTimer = null;
    let waitWakeTimer = null;
    let waitWakeAt = 0;
    let saveTasksTimer = null;
    let wakeUnsub = null;
    let wakeRegistered = false;

    const runningTaskIds = new Set();
    const downloadingTaskIds = new Set();
    const cancelledTaskIds = new Set();
    const removedTaskIds = new Set();
    const busyAccounts = new Set();
    const idleCloseTimers = new Map();

    const isTaskCancelled = t => !!(t && (removedTaskIds.has(t.id) || cancelledTaskIds.has(t.id)));

    function notify(scope = 'all') {
      try {
        if (api?.runtime?.sendMessage) {
          api.runtime.sendMessage({ event: 'bam.muses.changed' }).catch(() => {});
          api.runtime.sendMessage({ event: 'bam.state.dirty', scope, platform: 'muses' }).catch(() => {});
        }
      } catch (_) {}
    }

    async function storageGet(keys) {
      if (!api?.storage?.local?.get) return {};
      try {
        return (await api.storage.local.get(keys)) || {};
      } catch (_) {
        return {};
      }
    }

    async function storageSet(obj) {
      if (!api?.storage?.local?.set) return;
      await api.storage.local.set(obj);
    }

    function pruneExcessTasks() {
      if (tasks.length <= MAX_TASKS_STORED) return [];
      const activeOrKeep = [];
      const terminal = [];
      for (const t of tasks) {
        if (t && TERMINAL_STATUSES.has(t.status)) terminal.push(t);
        else activeOrKeep.push(t);
      }
      const maxTerminal = Math.max(0, MAX_TASKS_STORED - activeOrKeep.length);
      if (terminal.length <= maxTerminal) return [];
      const dropped = terminal.slice(0, terminal.length - maxTerminal);
      const keptTerminal = terminal.slice(terminal.length - maxTerminal);
      tasks = [...keptTerminal, ...activeOrKeep];
      return dropped;
    }

    async function saveTasks() {
      if (saveTasksTimer) {
        clearTimeout(saveTasksTimer);
        saveTasksTimer = null;
      }
      const dropped = pruneExcessTasks();
      const serialized = tasks.map(sanitizeTaskForStorage);
      await storageSet({ [TASKS_KEY]: serialized });
      if (dropped.length) {
        void cleanupTaskImages(dropped).catch(() => {});
      }
      notify();
    }

    function scheduleSaveTasks() {
      if (saveTasksTimer) return;
      saveTasksTimer = setTimeout(() => {
        saveTasksTimer = null;
        void saveTasks().catch(() => {});
      }, SAVE_TASKS_THROTTLE_MS);
      saveTasksTimer?.unref?.();
    }

    async function saveAccounts() {
      const clean = {};
      for (const [id, a] of Object.entries(accounts)) {
        if (!a || !id) continue;
        const hasAuthHistory = Boolean(a.everLoggedIn || a.loggedIn || Number(a.lastOkAt || 0) > 0 || Number(a.lastUsedAt || 0) > 0);
        const persistedStatus = a.status === 'busy'
          ? (a._prevStatus && a._prevStatus !== 'busy' ? a._prevStatus : (hasAuthHistory ? 'ready' : 'unknown'))
          : a.status;
        const copy = { ...a, id, status: persistedStatus, busy: false };
        if (a.everLoggedIn || Number(a.lastOkAt || 0) > 0 || persistedStatus === 'ready') {
          copy.everLoggedIn = true;
        }
        delete copy._prevStatus;
        clean[id] = copy;
      }
      await storageSet({ [ACCOUNTS_KEY]: clean });
      notify();
    }

    async function saveSettings() {
      await storageSet({ [SETTINGS_KEY]: { ...settings } });
    }

    function buildEnabledMap() {
      const map = {};
      for (const id in accounts) {
        const a = accounts[id];
        if (a && id) map[id] = a.enabled !== false;
      }
      return map;
    }

    function clearIdleCloseTimer(accountId) {
      const id = String(accountId || '').trim();
      if (!id) return;
      const tm = idleCloseTimers.get(id);
      if (tm) {
        clearTimeout(tm);
        idleCloseTimers.delete(id);
      }
    }

    async function closeAccountTabDirect(accountId) {
      const id = String(accountId || '').trim();
      if (!id) return { ok: false };
      if (typeof museWeb?.closeMusesAccountTab === 'function') {
        const res = await museWeb.closeMusesAccountTab(id);
        return res || { ok: true };
      }
      if (api?.tabs?.query && api?.tabs?.remove) {
        const tabs = await api.tabs.query({ cookieStoreId: id }).catch(() => []);
        const museTabs = (tabs || []).filter(t => /^https:\/\/([a-z0-9-]+\.)?muse\.ai\//i.test(String(t?.url || '')));
        if (museTabs.length) {
          await api.tabs.remove(museTabs.map(t => t.id)).catch(() => {});
        }
        return { ok: true, closed: museTabs.length };
      }
      return { ok: false };
    }

    function scheduleIdleTabClose(accountId, delayMs = IDLE_TAB_CLOSE_MS, retried = false) {
      const id = String(accountId || '').trim();
      if (!id) return;
      clearIdleCloseTimer(id);
      const waitMs = Number.isFinite(Number(delayMs)) ? Math.max(0, Number(delayMs)) : IDLE_TAB_CLOSE_MS;
      const tm = setTimeout(() => {
        idleCloseTimers.delete(id);
        if (busyAccounts.has(id)) return;
        const acc = accounts[id];
        if (acc?.busy) return;
        void (async () => {
          try {
            const res = await closeAccountTabDirect(id);
            if (res && res.busy) {
              if (!retried) {
                scheduleIdleTabClose(id, IDLE_TAB_BUSY_RETRY_MS, true);
              }
              return;
            }
            if (accounts[id]) {
              accounts[id].hasTab = false;
              await saveAccounts().catch(() => {});
            }
          } catch (_) {}
        })();
      }, waitMs);
      tm?.unref?.();
      idleCloseTimers.set(id, tm);
    }

    function scheduleStartupOrphanTabCleanup() {
      const tm = setTimeout(() => {
        void (async () => {
          try {
            const activeOrQueuedAccIds = new Set(busyAccounts);
            for (const t of tasks) {
              if (t && t.accountId && (ACTIVE_STATUSES.has(t.status) || t.status === 'queued')) {
                activeOrQueuedAccIds.add(t.accountId);
              }
            }
            const candidateIds = new Set();
            for (const [id, acc] of Object.entries(accounts)) {
              if (acc?.hasTab && !acc.busy && !activeOrQueuedAccIds.has(id)) {
                candidateIds.add(id);
              }
            }
            if (api?.tabs?.query) {
              const allTabs = await api.tabs.query({}).catch(() => []);
              for (const tab of (allTabs || [])) {
                const cid = String(tab?.cookieStoreId || '').trim();
                if (cid && accounts[cid] && !accounts[cid].busy && !activeOrQueuedAccIds.has(cid) && /^https:\/\/([a-z0-9-]+\.)?muse\.ai\//i.test(String(tab?.url || ''))) {
                  candidateIds.add(cid);
                }
              }
            }
            let dirty = false;
            for (const id of candidateIds) {
              if (busyAccounts.has(id) || accounts[id]?.busy) continue;
              const res = await closeAccountTabDirect(id).catch(() => null);
              if (res && res.busy) {
                scheduleIdleTabClose(id, IDLE_TAB_BUSY_RETRY_MS, true);
                continue;
              }
              if (accounts[id] && accounts[id].hasTab) {
                accounts[id].hasTab = false;
                dirty = true;
              }
            }
            if (dirty) await saveAccounts().catch(() => {});
          } catch (_) {}
        })();
      }, STARTUP_TAB_CLEANUP_MS);
      tm?.unref?.();
    }

    let recycledIds = new Set();
    let lastSyncDirty = false;
    async function refreshRecycledIds(sharedPrefs = null) {
      const next = new Set();
      let pAccts = null;
      if (sharedPrefs && typeof sharedPrefs === 'object') {
        pAccts = sharedPrefs.accounts;
      } else if (api?.storage?.local?.get) {
        try {
          const stored = await api.storage.local.get('bam_rebuild_prefs').catch(() => ({}));
          pAccts = stored?.bam_rebuild_prefs?.accounts || null;
        } catch (_) {}
      }
      if (pAccts && typeof pAccts === 'object') {
        for (const cid in pAccts) {
          if (pAccts[cid]?.recycled === true) next.add(cid);
        }
      }
      recycledIds = next;
      return recycledIds;
    }

    async function syncAccounts(opts = {}) {
      const sharedList = Array.isArray(opts?.sharedContainers)
        ? opts.sharedContainers
        : (Array.isArray(opts) ? opts : null);
      const sharedPrefs = opts && typeof opts === 'object' ? (opts.sharedPrefs || opts.prefs || null) : null;
      await refreshRecycledIds(sharedPrefs);
      let discovered = null;
      if (Array.isArray(sharedList)) {
        const allContainers = sharedList.filter(c => c && (c.cookieStoreId || c.id));
        let eligibleIds = null;
        const registry = root.BAMPlatformRegistry;
        if (registry && typeof registry.listEligibleContainers === 'function') {
          let prefs = sharedPrefs;
          if (!prefs) {
            const storedPrefs = await storageGet('bam_rebuild_prefs');
            prefs = storedPrefs?.bam_rebuild_prefs || {};
          }
          const knownEmails = root.BAMContainerCoordinator?.getAllKnownEmails?.() || {};
          const eligible = registry.listEligibleContainers(
            'muses',
            allContainers.map(a => ({ ...a, cookieStoreId: a.cookieStoreId || a.id })),
            prefs,
            knownEmails
          );
          if (Array.isArray(eligible)) {
            eligibleIds = new Set(eligible.map(c => c && (c.cookieStoreId || c.id)).filter(Boolean));
          }
        }
        discovered = allContainers
          .filter(c => {
            const cid = String(c.cookieStoreId || c.id || '').trim();
            if (!cid || recycledIds.has(cid)) return false;
            if (eligibleIds) return eligibleIds.has(cid);
            return Array.isArray(c.platforms)
              ? c.platforms.includes('muses')
              : /^muses$/i.test(String(c.groupName || '').trim());
          })
          .map(c => ({
            ...c,
            id: c.cookieStoreId || c.id,
            name: c.name || c.label || c.cookieStoreId || c.id,
            label: c.label || c.name || c.cookieStoreId || c.id
          }));
      } else if (typeof museWeb?.listMusesContainers === 'function') {
        const res = await museWeb.listMusesContainers(buildEnabledMap()).catch(() => null);
        if (Array.isArray(res)) discovered = res;
        else if (res && Array.isArray(res.accounts)) discovered = res.accounts;
      } else if (typeof museWeb?.listAllContainers === 'function') {
        const res = await museWeb.listAllContainers().catch(() => null);
        if (res && Array.isArray(res.accounts)) {
          const registry = root.BAMPlatformRegistry;
          if (registry && typeof registry.listEligibleContainers === 'function') {
            const storedPrefs = await storageGet('bam_rebuild_prefs');
            const prefs = storedPrefs?.bam_rebuild_prefs || {};
            const knownEmails = root.BAMContainerCoordinator?.getAllKnownEmails?.() || {};
            const eligible = registry.listEligibleContainers(
              'muses',
              res.accounts.map(a => ({ ...a, cookieStoreId: a.cookieStoreId || a.id })),
              prefs,
              knownEmails
            );
            if (Array.isArray(eligible)) {
              const eligibleIds = new Set(eligible.map(c => c && (c.cookieStoreId || c.id)).filter(Boolean));
              discovered = res.accounts.filter(a => a && eligibleIds.has(a.id));
            }
          }
          if (!Array.isArray(discovered)) {
            discovered = res.accounts.filter(a => (
              Array.isArray(a?.platforms)
                ? a.platforms.includes('muses')
                : /^muses$/i.test(String(a?.groupName || '').trim())
            ));
          }
        }
      }
      if (!Array.isArray(discovered)) {
        if (opts?.skipReturn) return null;
        const out = [];
        for (const id in accounts) {
          const a = accounts[id];
          if (a && !recycledIds.has(a.id)) out.push(a);
        }
        return out;
      }

      const seen = new Set();
      let dirty = false;
      const ts = now();

      for (let i = 0; i < discovered.length; i++) {
        const c = discovered[i];
        const rawId = c && c.id;
        if (!rawId) continue;
        const id = typeof rawId === 'string' ? rawId.trim() : String(rawId).trim();
        if (!id || recycledIds.has(id)) continue;
        seen.add(id);
        const prev = accounts[id];
        const prevCd = prev ? (Number(prev.cooldownUntil) || 0) : 0;
        const cCd = Number(c.cooldownUntil) || 0;
        const cooldownUntil = cCd > prevCd ? cCd : prevCd;
        const preferContainerQuota = cCd >= prevCd && cCd > ts;
        const prevLastOk = prev ? (Number(prev.lastOkAt) || 0) : 0;
        const cLastOk = Number(c.lastOkAt) || 0;
        const prevLastUsed = prev ? (Number(prev.lastUsedAt) || 0) : 0;
        const cLastUsed = Number(c.lastUsedAt) || 0;
        const everLoggedIn = Boolean(
          prev?.everLoggedIn || prev?.loggedIn || c.everLoggedIn || c.loggedIn
          || prevLastOk > 0 || cLastOk > 0
          || prev?.status === 'ready' || c.status === 'ready'
        );
        const hasAuthRecovery = Boolean(everLoggedIn || prevLastUsed > 0 || cLastUsed > 0);
        let status = typeof c.status === 'string' ? c.status : String(c.status || prev?.status || 'unknown');
        if (status === 'unknown' && (prev?.status === 'ready' || everLoggedIn)) {
          status = 'ready';
        }
        const cooling = cooldownUntil > ts;
        if (status === 'cooldown' && cooldownUntil > 0 && ts >= cooldownUntil) {
          status = hasAuthRecovery ? 'ready' : 'unknown';
        } else if (cooling && status !== 'busy' && status !== 'auth_required' && status !== 'captcha_required' && status !== 'region_blocked') {
          status = 'cooldown';
        }
        const isCoolingStatus = status === 'cooldown';
        const isBusyId = busyAccounts.has(id);
        const finalStatus = isBusyId ? 'busy' : (status === 'busy' && !isBusyId ? (hasAuthRecovery ? 'ready' : 'unknown') : status);
        const finalBusy = isBusyId || !!c.busy;
        const finalEnabled = prev ? prev.enabled !== false : (c.enabled !== false);
        const finalName = c.name || c.label || prev?.name || id;
        const finalLabel = c.label || c.name || prev?.label || id;
        const finalEmail = c.email || prev?.email || '';
        const finalGroupName = c.groupName || prev?.groupName || 'Muses';
        const finalHasTab = c.hasTab !== undefined ? !!c.hasTab : !!prev?.hasTab;
        const finalCooldownUntil = isCoolingStatus ? cooldownUntil : 0;
        const finalLastUsed = cLastUsed > prevLastUsed ? cLastUsed : prevLastUsed;
        const finalLastOk = cLastOk > prevLastOk ? cLastOk : prevLastOk;
        const finalLastChecked = Number(prev?.lastCheckedAt || c.lastCheckedAt || 0);
        const finalLastError = isCoolingStatus || finalStatus === 'auth_required' || finalStatus === 'captcha_required' || finalStatus === 'region_blocked'
          ? String(c.lastError || prev?.lastError || '')
          : String(c.lastError || '');
        const finalRecent7d = preferContainerQuota
          ? Number(c.recent7dVideoCount ?? prev?.recent7dVideoCount ?? 0)
          : Math.max(Number(c.recent7dVideoCount || 0), Number(prev?.recent7dVideoCount || 0));

        // Fast steady-state path: when non-cooling & prev matches all scalar + ready quota fields, skip allocating new objects
        if (
          prev
          && !isCoolingStatus
          && prev.id === id
          && prev.name === finalName
          && prev.label === finalLabel
          && prev.email === finalEmail
          && prev.groupName === finalGroupName
          && prev.unlinked === false
          && prev.enabled === finalEnabled
          && prev.status === finalStatus
          && prev.busy === finalBusy
          && prev.everLoggedIn === everLoggedIn
          && prev.hasTab === finalHasTab
          && prev.cooldownUntil === 0
          && prev.quotaReason === ''
          && prev.quotaResetAt === null
          && prev.quotaRecoverEstimatedAt === null
          && prev.quotaResetConfidence === ''
          && prev.recent7dVideoCount === finalRecent7d
          && prev.lastUsedAt === finalLastUsed
          && prev.lastOkAt === finalLastOk
          && prev.lastCheckedAt === finalLastChecked
          && prev.lastError === finalLastError
          && prev.videoQuota?.status === 'ready' && !prev.videoQuota.cooldownUntil && !prev.videoQuota.quotaReason && prev.videoQuota.quotaResetAt === null
          && (!c.videoQuota || (c.videoQuota.status === 'ready' && !c.videoQuota.cooldownUntil && !c.videoQuota.quotaReason && c.videoQuota.quotaResetAt == null))
          && prev.imageQuota?.status === 'ready' && !prev.imageQuota.cooldownUntil && !prev.imageQuota.quotaReason && prev.imageQuota.quotaResetAt === null
          && (!c.imageQuota || (c.imageQuota.status === 'ready' && !c.imageQuota.cooldownUntil && !c.imageQuota.quotaReason && c.imageQuota.quotaResetAt == null))
        ) {
          continue;
        }

        const quotaReason = isCoolingStatus
          ? String((preferContainerQuota ? (c.quotaReason || prev?.quotaReason) : (prev?.quotaReason || c.quotaReason)) || 'rate_limited')
          : '';
        const quotaResetAt = isCoolingStatus
          ? (preferContainerQuota
            ? (c.quotaResetAt !== undefined ? c.quotaResetAt : (prev?.quotaResetAt ?? null))
            : (prev?.quotaResetAt !== undefined ? prev.quotaResetAt : (c.quotaResetAt ?? null)))
          : null;
        const quotaRecoverEstimatedAt = isCoolingStatus
          ? (preferContainerQuota
            ? (c.quotaRecoverEstimatedAt !== undefined ? c.quotaRecoverEstimatedAt : (prev?.quotaRecoverEstimatedAt ?? null))
            : (prev?.quotaRecoverEstimatedAt !== undefined ? prev.quotaRecoverEstimatedAt : (c.quotaRecoverEstimatedAt ?? null)))
          : null;
        const quotaResetConfidence = isCoolingStatus
          ? String((preferContainerQuota ? (c.quotaResetConfidence || prev?.quotaResetConfidence) : (prev?.quotaResetConfidence || c.quotaResetConfidence)) || '')
          : '';
        const videoQuota = normalizeQuotaBucket(isCoolingStatus ? {
          status: 'cooldown',
          cooldownUntil,
          quotaReason,
          quotaResetAt
        } : (c.videoQuota || prev?.videoQuota), ts);
        const imageQuota = normalizeQuotaBucket(c.imageQuota || prev?.imageQuota, ts);
        const nextRec = {
          id,
          name: finalName,
          label: finalLabel,
          email: finalEmail,
          groupName: finalGroupName,
          unlinked: false,
          enabled: finalEnabled,
          status: finalStatus,
          busy: finalBusy,
          everLoggedIn,
          hasTab: finalHasTab,
          cooldownUntil: finalCooldownUntil,
          quotaReason,
          quotaResetAt,
          quotaRecoverEstimatedAt,
          quotaResetConfidence,
          videoQuota,
          imageQuota,
          recent7dVideoCount: finalRecent7d,
          lastUsedAt: finalLastUsed,
          lastOkAt: finalLastOk,
          lastCheckedAt: finalLastChecked,
          lastError: finalLastError
        };
        if (!prev || !isSameAccountRecord(prev, nextRec)) {
          accounts[id] = nextRec;
          dirty = true;
        }
      }

      let hasMissing = false;
      for (const id in accounts) {
        if (!seen.has(id)) {
          hasMissing = true;
          break;
        }
      }
      if (hasMissing) {
        let existingContainerIds = null;
        if (Array.isArray(sharedList)) {
          existingContainerIds = new Set();
          for (let i = 0; i < sharedList.length; i++) {
            const ci = sharedList[i];
            const cid = ci && (ci.cookieStoreId || ci.id);
            if (cid) existingContainerIds.add(cid);
          }
        } else if (api?.contextualIdentities?.query) {
          try {
            const allCis = await api.contextualIdentities.query({});
            if (Array.isArray(allCis)) {
              existingContainerIds = new Set();
              for (let i = 0; i < allCis.length; i++) {
                const ci = allCis[i];
                const cid = ci && (ci.cookieStoreId || ci.id);
                if (cid) existingContainerIds.add(cid);
              }
            }
          } catch (_) {}
        }

        for (const id of Object.keys(accounts)) {
          if (!seen.has(id)) {
            if (existingContainerIds && !existingContainerIds.has(id) && !recycledIds.has(id)) {
              // Container permanently deleted from Firefox -> clean up metadata
              delete accounts[id];
              dirty = true;
            } else if (accounts[id] && !accounts[id].unlinked) {
              // Unlinked from Muses (container still exists) -> preserve historical quota/cooldown metadata!
              accounts[id].unlinked = true;
              accounts[id].busy = false;
              dirty = true;
            }
          }
        }
      }

      lastSyncDirty = dirty;
      if (dirty) await saveAccounts().catch(() => {});
      if (opts?.skipReturn) return null;
      const out = [];
      for (const id in accounts) {
        const a = accounts[id];
        if (a && !a.unlinked && !recycledIds.has(a.id)) out.push(a);
      }
      return out;
    }

    function listAccountsView() {
      const ts = now();
      const sched = getScheduler();
      const allKnownEmails = root.BAMContainerCoordinator?.getAllKnownEmails?.() || {};
      const hasTaskBusyFn = typeof sched?.isContainerBusyForTask === 'function';
      const hasLegacyBusyFn = !hasTaskBusyFn && typeof sched?.isContainerBusy === 'function';
      const hasLeaseKindFn = typeof sched?.getContainerLeaseKind === 'function';
      const out = [];
      for (const id in accounts) {
        const a = accounts[id];
        if (!a || a.unlinked || recycledIds.has(a.id)) continue;
        const cdUntil = Number(a.cooldownUntil || 0);
        const cooling = cdUntil > ts;
        const emailKey = allKnownEmails[a.id] || a.email || '';
        const globallyBusy = hasTaskBusyFn
          ? Boolean(sched.isContainerBusyForTask(a.id, emailKey))
          : (hasLegacyBusyFn ? Boolean(sched.isContainerBusy(a.id, emailKey)) : false);
        const leaseKind = hasLeaseKindFn ? (sched.getContainerLeaseKind(a.id, emailKey) || '') : '';
        const isBusyNow = busyAccounts.has(a.id) || globallyBusy;
        const hasAuthHistory = Boolean(a.everLoggedIn || a.loggedIn || Number(a.lastOkAt || 0) > 0 || Number(a.lastUsedAt || 0) > 0);
        const status = (a.status === 'cooldown' && !cooling)
          ? (hasAuthHistory ? 'ready' : 'unknown')
          : (isBusyNow ? 'busy' : (cooling && a.status !== 'auth_required' && a.status !== 'captcha_required' && a.status !== 'region_blocked' ? 'cooldown' : (a.status || 'unknown')));
        const isCooling = status === 'cooldown' || cooling;
        const vq = a.videoQuota;
        const videoQuota = (!isCooling && vq && vq.status === 'ready' && !vq.cooldownUntil && !vq.quotaReason && vq.quotaResetAt === null)
          ? { status: 'ready', cooldownUntil: 0, quotaReason: '', quotaResetAt: null }
          : normalizeQuotaBucket(isCooling ? {
              status: 'cooldown',
              cooldownUntil: cdUntil,
              quotaReason: String(a.quotaReason || ''),
              quotaResetAt: a.quotaResetAt ?? null
            } : vq, ts);
        const iq = a.imageQuota;
        const imageQuota = (iq && iq.status === 'ready' && !iq.cooldownUntil && !iq.quotaReason && iq.quotaResetAt === null)
          ? { status: 'ready', cooldownUntil: 0, quotaReason: '', quotaResetAt: null }
          : normalizeQuotaBucket(iq, ts);
        out.push({
          id: a.id,
          name: a.name,
          label: a.label,
          email: a.email,
          groupName: a.groupName,
          unlinked: a.unlinked,
          enabled: a.enabled,
          status,
          busy: isBusyNow || status === 'busy',
          checking: leaseKind === 'check',
          loggingIn: leaseKind === 'login',
          leaseKind,
          everLoggedIn: a.everLoggedIn,
          hasTab: a.hasTab,
          cooldownUntil: isCooling ? cdUntil : 0,
          quotaReason: isCooling ? String(a.quotaReason || '') : '',
          quotaResetAt: isCooling ? (a.quotaResetAt ?? null) : null,
          quotaRecoverEstimatedAt: isCooling ? (a.quotaRecoverEstimatedAt ?? null) : null,
          quotaResetConfidence: isCooling ? String(a.quotaResetConfidence || '') : '',
          videoQuota,
          imageQuota,
          recent7dVideoCount: Number(a.recent7dVideoCount || 0),
          lastUsedAt: a.lastUsedAt,
          lastOkAt: a.lastOkAt,
          lastCheckedAt: a.lastCheckedAt,
          lastError: a.lastError
        });
      }
      return out;
    }

    function computeStats(accsOverride = null) {
      const accs = Array.isArray(accsOverride) ? accsOverride : listAccountsView();
      const total = tasks.length;
      let done = 0;
      let failed = 0;
      let queued = 0;
      let running = 0;
      for (let i = 0; i < tasks.length; i++) {
        const st = tasks[i]?.status;
        if (st === 'done' || st === 'completed') done++;
        else if (st === 'failed') failed++;
        else if (st === 'queued') queued++;
        else if (ACTIVE_STATUSES.has(st)) running++;
      }
      let enabledAccounts = 0;
      let readyAccounts = 0;
      let busyCount = 0;
      for (let i = 0; i < accs.length; i++) {
        const a = accs[i];
        if (a.enabled !== false) {
          enabledAccounts++;
          if (a.status === 'ready' || a.status === 'unknown') readyAccounts++;
        }
        if (a.busy) busyCount++;
      }
      return {
        total,
        queued,
        running,
        done,
        failed,
        totalAccounts: accs.length,
        enabledAccounts,
        readyAccounts,
        busyAccounts: busyCount
      };
    }

    async function load() {
      if (loaded) return;
      if (loadPromise) return loadPromise;
      loadPromise = (async () => {
        const stored = await storageGet([TASKS_KEY, ACCOUNTS_KEY, SETTINGS_KEY]);
        const rawTasks = stored[TASKS_KEY];
        if (Array.isArray(rawTasks)) {
          tasks = rawTasks.map(sanitizeTaskForStorage);
        } else if (rawTasks && Array.isArray(rawTasks.tasks)) {
          tasks = rawTasks.tasks.map(sanitizeTaskForStorage);
        } else {
          tasks = [];
        }

        const rawAccs = stored[ACCOUNTS_KEY];
        let healedAccounts = false;
        if (rawAccs && typeof rawAccs === 'object' && !Array.isArray(rawAccs)) {
          accounts = {};
          const loadTs = now();
          for (const [id, a] of Object.entries(rawAccs)) {
            if (a && id) {
              const rec = { ...a, id, busy: false };
              const hasAuth = Boolean(rec.loggedIn || rec.everLoggedIn || Number(rec.lastOkAt || 0) > 0 || Number(rec.lastUsedAt || 0) > 0);
              if (Number(rec.lastOkAt || 0) > 0 || rec.status === 'ready') {
                rec.everLoggedIn = true;
              }
              if (a.busy === true || a.status === 'busy') {
                if (rec.status === 'busy') rec.status = hasAuth ? 'ready' : 'unknown';
                healedAccounts = true;
              }
              if (rec.status === 'cooldown' && Number(rec.cooldownUntil || 0) > 0 && loadTs >= Number(rec.cooldownUntil || 0)) {
                rec.status = hasAuth ? 'ready' : 'unknown';
                rec.cooldownUntil = 0;
                rec.quotaReason = '';
                rec.quotaResetAt = null;
                rec.quotaRecoverEstimatedAt = null;
                rec.quotaResetConfidence = '';
                rec.lastError = '';
                healedAccounts = true;
              }
              if (rec.status === 'unknown' && (rec.everLoggedIn || Number(rec.lastOkAt || 0) > 0) && !rec.lastError) {
                rec.status = 'ready';
                rec.everLoggedIn = true;
                healedAccounts = true;
              }
              accounts[id] = rec;
            }
          }
        }
        if (healedAccounts) await saveAccounts().catch(() => {});

        const rawSet = stored[SETTINGS_KEY];
        if (rawSet && typeof rawSet === 'object') {
          settings = { ...settings, ...rawSet };
        }
        let maxSeq = Number(settings.seqCounter || 0);
        let modified = false;
        for (const t of tasks) {
          if (Number(t.seq) > maxSeq) maxSeq = Number(t.seq);
          if (ACTIVE_STATUSES.has(t.status)) {
            const mediaUrl = String(t.videoUrl || t.mediaUrl || t.outputUrl || '').trim();
            const remoteId = String(t.remoteId || t.threadId || t.conversationId || '').trim();
            if (mediaUrl && /^https?:\/\//i.test(mediaUrl)) {
              t.status = 'queued';
              t.stage = '重启恢复：已有成片链接，待直连交付';
              t.note = t.stage;
              t.resumeDeliveryUrl = mediaUrl;
              t.waitUntil = 0;
              t.updatedAt = now();
              modified = true;
            } else if (remoteId) {
              t.status = 'queued';
              t.stage = '重启恢复：续接远端任务轮询';
              t.note = t.stage;
              t.resumeRemoteId = remoteId;
              t.waitUntil = 0;
              t.updatedAt = now();
              modified = true;
            } else if (Number(t.submittedAt || 0) > 0) {
              t.status = 'crash_uncertain';
              t.stage = '中断待确认（重启前已提交，请确认是否重试）';
              t.note = t.stage;
              t.error = '重启前已提交但未记录远端任务 ID，为防重复扣费已停止自动重投，请确认后手动重试';
              t.accountId = '';
              t.accountName = '';
              t.accountLabel = '';
              t.waitUntil = 0;
              t.updatedAt = now();
              modified = true;
            } else {
              t.status = 'queued';
              t.stage = '重启后自动重新排队';
              t.note = t.stage;
              t.accountId = '';
              t.accountName = '';
              t.accountLabel = '';
              t.waitUntil = 0;
              t.updatedAt = now();
              modified = true;
            }
          }
        }
        settings.seqCounter = maxSeq;
        if (modified) {
          await storageSet({ [TASKS_KEY]: tasks.map(sanitizeTaskForStorage) }).catch(() => {});
        }
        await syncAccounts().catch(() => {});
        loaded = true;
        scheduleStartupOrphanTabCleanup();
      })().finally(() => {
        if (!loaded) loadPromise = null;
      });
      return loadPromise;
    }

    function activeCount() {
      let activeInList = 0;
      for (const t of tasks) {
        if (ACTIVE_STATUSES.has(t.status)) activeInList++;
      }
      return Math.max(activeInList, runningTaskIds.size, downloadingTaskIds.size, busyAccounts.size);
    }

    function isAccountEligible(acc, excludeSet, ts) {
      if (!acc || !acc.id) return false;
      if (acc.unlinked || recycledIds.has(acc.id)) return false;
      if (acc.enabled === false) return false;
      if (excludeSet.has(acc.id)) return false;
      if (acc.busy || acc.status === 'busy') return false;
      const sched = getScheduler();
      if (sched && typeof sched.isContainerBusy === 'function' && sched.isContainerBusy(acc.id, resolveEmailKey(acc))) return false;
      if (acc.status === 'auth_required' || acc.status === 'captcha_required' || acc.status === 'region_blocked') return false;
      if (acc.status === 'cooldown' && Number(acc.cooldownUntil || 0) > ts) return false;
      if (Number(acc.cooldownUntil || 0) > ts) return false;
      return true;
    }

    async function pickNextAccount(task, extraExclude = null) {
      const ts = now();
      const excludeSet = new Set([
        ...busyAccounts,
        ...(Array.isArray(task.triedAccounts) ? task.triedAccounts : []),
        ...(extraExclude ? [...extraExclude] : [])
      ]);

      if (typeof museWeb?.pickNextMusesAccount === 'function') {
        const picked = await museWeb.pickNextMusesAccount({
          excludeIds: [...excludeSet],
          triedAccounts: Array.isArray(task.triedAccounts) ? [...task.triedAccounts] : [],
          enabledMap: buildEnabledMap(),
          now: ts
        }).catch(() => null);
        if (picked && picked.id && isAccountEligible(accounts[picked.id] || picked, excludeSet, ts)) {
          return accounts[picked.id] || picked;
        }
      }

      const candidates = Object.values(accounts)
        .filter(a => isAccountEligible(a, excludeSet, ts))
        .sort((a, b) => (
          ((a.status === 'ready' ? 0 : 1) - (b.status === 'ready' ? 0 : 1))
          || (Number(a.lastUsedAt || 0) - Number(b.lastUsedAt || 0))
          || String(a.name || a.label || a.id).localeCompare(String(b.name || b.label || b.id), undefined, { numeric: true, sensitivity: 'base' })
        ));
      return candidates[0] || null;
    }

    async function persistImageToDb(rawImg, idx) {
      if (!rawImg) return null;
      if (typeof rawImg === 'string') {
        const s = rawImg.trim();
        if (!s) return null;
        if (!/^data:/i.test(s) && !/^https?:\/\//i.test(s)) {
          return { id: s, name: `图${idx + 1}.png`, type: '' };
        }
        return await storeInlineOrUrlImage({ dataUrl: /^data:/i.test(s) ? s : '', imageUrl: /^https?:\/\//i.test(s) ? s : '' }, idx);
      }

      if (typeof rawImg === 'object') {
        const existingId = String(rawImg.id || rawImg.imageId || '').trim();
        const hasInline = Boolean(rawImg.blob || rawImg.dataUrl || rawImg.data || rawImg.imageUrl || rawImg.url);
        if (existingId && !hasInline) {
          return {
            id: existingId,
            name: String(rawImg.name || `图${idx + 1}.png`).trim(),
            type: String(rawImg.type || '').trim()
          };
        }
        return await storeInlineOrUrlImage(rawImg, idx);
      }
      return null;
    }

    async function storeInlineOrUrlImage(rawImg, idx) {
      if (!DB || typeof DB.putImage !== 'function') {
        throw Error('图片数据库 BAMFlowDB 未就绪');
      }
      const name = String(rawImg.name || `图${idx + 1}.png`).trim();
      let blob = rawImg.blob || null;
      let mime = String(rawImg.type || blob?.type || 'image/png').trim();

      if (!blob && (rawImg.dataUrl || rawImg.data)) {
        const parsed = dataUrlToBlob(rawImg.dataUrl || rawImg.data, mime);
        blob = parsed.blob;
        mime = parsed.mime;
      } else if (!blob && (rawImg.imageUrl || rawImg.url)) {
        const u = String(rawImg.imageUrl || rawImg.url).trim();
        const resp = await fetch(u);
        if (!resp.ok) throw Error(`参考图 ${idx + 1} 下载失败 (HTTP ${resp.status})`);
        blob = await resp.blob();
        mime = blob.type || mime || 'image/png';
      }

      if (!blob) throw Error(`参考图 ${idx + 1} 格式无效`);
      if (Number(blob.size || 0) === 0) throw Error(`参考图 ${idx + 1} 为空文件（0 字节）`);
      const id = uid(IMAGE_PREFIX);
      await DB.putImage({ id, name, type: mime, blob, createdAt: now() });
      return { id, name, type: mime };
    }

    async function persistAudioToDb(rawAud, idx) {
      if (!rawAud) return null;
      if (typeof rawAud === 'string') {
        const s = rawAud.trim();
        if (!s) return null;
        if (!/^data:/i.test(s) && !/^https?:\/\//i.test(s)) {
          return { id: s, name: `音频${idx + 1}.mp3`, type: '' };
        }
        return await storeInlineOrUrlAudio({ dataUrl: /^data:/i.test(s) ? s : '', audioUrl: /^https?:\/\//i.test(s) ? s : '' }, idx);
      }

      if (typeof rawAud === 'object') {
        const existingId = String(rawAud.id || rawAud.audioId || '').trim();
        const hasInline = Boolean(rawAud.blob || rawAud.dataUrl || rawAud.data || rawAud.audioUrl || rawAud.url);
        if (existingId && !hasInline) {
          return {
            id: existingId,
            name: String(rawAud.name || `音频${idx + 1}.mp3`).trim(),
            type: String(rawAud.type || '').trim()
          };
        }
        return await storeInlineOrUrlAudio(rawAud, idx);
      }
      return null;
    }

    async function storeInlineOrUrlAudio(rawAud, idx) {
      if (!DB || typeof DB.putImage !== 'function') {
        throw Error('媒体数据库 BAMFlowDB 未就绪');
      }
      const name = String(rawAud.name || `音频${idx + 1}.mp3`).trim();
      let blob = rawAud.blob || null;
      let mime = String(rawAud.type || blob?.type || guessAudioMime(name)).trim();

      if (!blob && (rawAud.dataUrl || rawAud.data)) {
        const parsed = dataUrlToBlob(rawAud.dataUrl || rawAud.data, mime);
        blob = parsed.blob;
        mime = parsed.mime || mime;
      } else if (!blob && (rawAud.audioUrl || rawAud.url)) {
        const u = String(rawAud.audioUrl || rawAud.url).trim();
        const resp = await fetch(u);
        if (!resp.ok) throw Error(`参考音频 ${idx + 1} 下载失败 (HTTP ${resp.status})`);
        blob = await resp.blob();
        mime = blob.type || mime || guessAudioMime(name);
      }

      if (!blob) throw Error(`参考音频 ${idx + 1} 格式无效`);
      if (Number(blob.size || 0) === 0) throw Error(`参考音频 ${idx + 1} 为空文件（0 字节）`);
      if (Number(blob.size || 0) > MAX_AUDIO_BYTES) {
        throw Error(`参考音频 ${idx + 1} (${name}) 超过 20MB 上限`);
      }
      const id = uid(AUDIO_PREFIX);
      await DB.putImage({ id, name, type: mime, blob, createdAt: now() });
      return { id, name, type: mime };
    }

    // Hard rule: NEVER downscale dimensions or apply lossy compression to user reference images!
    // Standard web formats (PNG / JPEG / WebP / GIF) keep 100% original raw bytes & pixels untouched.
    // Only non-standard exotic formats (e.g. BMP / TIFF / HEIC) are converted losslessly to 1:1 original-size PNG.
    async function normalizeUnsupportedFormatLossless(blob, origMime = 'image/png', origName = 'image.png') {
      const cleanMime = String(origMime || blob?.type || 'image/png').trim().toLowerCase();
      if (!blob || /^image\/(png|jpe?g|webp|gif)$/i.test(cleanMime)) {
        return { blob, mime: origMime || 'image/png', name: origName };
      }
      if (typeof createImageBitmap !== 'function' || typeof document === 'undefined' || typeof document.createElement !== 'function') {
        return { blob, mime: origMime || 'image/png', name: origName };
      }
      try {
        const bmp = await createImageBitmap(blob);
        const w = bmp.width || 0;
        const h = bmp.height || 0;
        if (!w || !h) {
          bmp.close?.();
          return { blob, mime: origMime || 'image/png', name: origName };
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          bmp.close?.();
          return { blob, mime: origMime || 'image/png', name: origName };
        }
        ctx.drawImage(bmp, 0, 0, w, h);
        bmp.close?.();
        const pngBlob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        if (pngBlob && pngBlob.size > 0) {
          const baseName = String(origName || 'image').replace(/\.[^.]+$/, '') || 'image';
          return { blob: pngBlob, mime: 'image/png', name: `${baseName}.png` };
        }
      } catch (_) {}
      return { blob, mime: origMime || 'image/png', name: origName };
    }

    async function hydrateTaskImages(task) {
      const refs = Array.isArray(task.images) && task.images.length
        ? task.images
        : (Array.isArray(task.imageIds) ? task.imageIds.map((id, i) => ({ id, name: `图${i + 1}.png`, type: '' })) : []);
      if (!refs.length) return [];
      if (!DB || typeof DB.getImage !== 'function') {
        throw Error('图片数据库 BAMFlowDB 不可用，无法加载参考图');
      }
      const hydrated = [];
      for (let i = 0; i < refs.length; i++) {
        const ref = refs[i];
        const imgId = typeof ref === 'string' ? ref : ref?.id;
        if (!imgId) continue;
        const rec = await DB.getImage(imgId).catch(() => null);
        if (!rec?.blob) {
          throw Object.assign(Error(`参考图 ${i + 1} (${ref?.name || imgId}) 已丢失，请重新创建任务`), {
            code: 'missing_image',
            retryable: false
          });
        }
        const rawMime = rec.type || ref?.type || rec.blob.type || 'image/png';
        const rawName = rec.name || ref?.name || `image_${i + 1}.png`;
        const norm = await normalizeUnsupportedFormatLossless(rec.blob, rawMime, rawName);
        const dataUrl = await blobToDataUrl(norm.blob, norm.mime);
        hydrated.push({
          id: imgId,
          name: norm.name,
          type: norm.mime,
          mime: norm.mime,
          dataUrl
        });
      }
      return hydrated;
    }

    async function hydrateTaskAudios(task) {
      const refs = Array.isArray(task.audios) && task.audios.length
        ? task.audios
        : (Array.isArray(task.audioIds) ? task.audioIds.map((id, i) => ({ id, name: `音频${i + 1}.mp3`, type: '' })) : []);
      if (!refs.length) return [];
      if (!DB || typeof DB.getImage !== 'function') {
        throw Error('媒体数据库 BAMFlowDB 不可用，无法加载参考音频');
      }
      const hydrated = [];
      for (let i = 0; i < Math.min(refs.length, MAX_AUDIOS); i++) {
        const ref = refs[i];
        const audId = typeof ref === 'string' ? ref : ref?.id;
        if (!audId) continue;
        const rec = await DB.getImage(audId).catch(() => null);
        if (!rec?.blob) {
          throw Object.assign(Error(`参考音频 ${i + 1} (${ref?.name || audId}) 已丢失，请重新创建任务`), {
            code: 'missing_audio',
            retryable: false
          });
        }
        if (Number(rec.blob.size || 0) > MAX_AUDIO_BYTES) {
          throw Object.assign(Error(`参考音频 ${i + 1} (${rec.name || ref?.name || audId}) 超过 20MB 上限`), {
            code: 'audio_too_large',
            retryable: false
          });
        }
        const rawName = rec.name || ref?.name || `audio_${i + 1}.mp3`;
        const rawMime = rec.type || ref?.type || rec.blob.type || guessAudioMime(rawName);
        const dataUrl = await blobToDataUrl(rec.blob, rawMime);
        hydrated.push({
          id: audId,
          name: rawName,
          type: rawMime,
          mime: rawMime,
          dataUrl
        });
      }
      return hydrated;
    }

    async function cleanupTaskImages(removedList) {
      if (!DB?.deleteImage || !Array.isArray(removedList) || !removedList.length) return;
      const keep = new Set();
      for (const rem of tasks) {
        if (rem?.imageId) keep.add(rem.imageId);
        if (Array.isArray(rem?.imageIds)) rem.imageIds.forEach(id => id && keep.add(id));
        if (Array.isArray(rem?.images)) rem.images.forEach(im => im?.id && keep.add(im.id));
        if (Array.isArray(rem?.audioIds)) rem.audioIds.forEach(id => id && keep.add(id));
        if (Array.isArray(rem?.audios)) rem.audios.forEach(a => a?.id && keep.add(a.id));
      }
      const cand = new Set();
      for (const t of removedList) {
        if (t?.imageId) cand.add(t.imageId);
        if (Array.isArray(t?.imageIds)) t.imageIds.forEach(id => id && cand.add(id));
        if (Array.isArray(t?.images)) t.images.forEach(im => im?.id && cand.add(im.id));
        if (Array.isArray(t?.audioIds)) t.audioIds.forEach(id => id && cand.add(id));
        if (Array.isArray(t?.audios)) t.audios.forEach(a => a?.id && cand.add(a.id));
      }
      await Promise.all([...cand].filter(id => !keep.has(id)).map(id => DB.deleteImage(id).catch(() => {})));
    }

    function buildLocalFilename(task) {
      const yyyyMmDd = formatLocalDate(now());
      const safeBatch = cleanSegment(task.batchName || 'Muses', 'Muses');
      const seq = String(task.seq || task.segNo || task.segIndex || 1).padStart(2, '0');
      const safeName = cleanSegment(task.name || task.productName || task.id, 'video');
      return `FlowVideos/${yyyyMmDd}/${safeBatch}/${seq}_${safeName}_muses.mp4`;
    }

    async function waitForDownloadComplete(dlId, task) {
      if (typeof api?.downloads?.search !== 'function') return '';
      const deadline = now() + DOWNLOAD_TIMEOUT_MS;
      while (now() < deadline) {
        if (isTaskCancelled(task)) return '';
        const list = await api.downloads.search({ id: dlId }).catch(() => []);
        const d = Array.isArray(list) ? list[0] : list;
        if (d?.state === 'complete' && d.exists !== false) {
          if (d.fileSize !== undefined && Number(d.fileSize) < 1024) {
            throw Object.assign(Error(`下载视频文件过小或为空（${d.fileSize} 字节）`), { code: 'download_failed', retryable: false });
          }
          return String(d.filename || '');
        }
        if (d?.state === 'interrupted') {
          throw Object.assign(Error('视频下载中断' + (d.error ? '：' + d.error : '')), { code: 'download_failed', retryable: true });
        }
        await sleep(350);
      }
      throw Object.assign(Error('视频下载超时'), { code: 'download_timeout', retryable: true });
    }

    function isTransientDownloadError(err) {
      if (!err) return false;
      const code = String(err.code || err.errorCode || '').trim();
      const msg = String(err.message || err.error || err || '').trim();
      if (code === 'download_failed' || code === 'download_timeout') return true;
      return /(?:download_failed|download_timeout|CRASH|NETWORK_FAILED|NETWORK_TIMEOUT|NETWORK_DISCONNECTED|SERVER_FAILED)/i.test(`${code} ${msg}`);
    }

    async function verifyFilesUrlMp4(filesUrl) {
      if (!filesUrl || !/^https:\/\//i.test(filesUrl)) {
        throw Object.assign(Error('无效的 Muses 云端视频地址'), { code: 'media_invalid', retryable: true });
      }
      const isValidMuseFilesUrl = isValidMusesRemoteVideoUrl(filesUrl);

      for (let attempt = 1; attempt <= VERIFY_FILES_URL_MAX_ATTEMPTS; attempt++) {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        let timedOut = false;
        let timer = null;
        const timeoutPromise = new Promise((_resolve, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            try { controller?.abort(); } catch (_) {}
            reject(Object.assign(Error(`Muses 视频直链校验超时 (${verifyTimeoutMs}ms)`), {
              name: 'AbortError',
              code: 'verify_timeout'
            }));
          }, verifyTimeoutMs);
          timer?.unref?.();
        });

        try {
          const fetchAndCheck = async () => {
            const fetchOpts = {
              headers: { Range: 'bytes=0-65535' },
              credentials: 'omit'
            };
            if (controller?.signal) fetchOpts.signal = controller.signal;
            const resp = await fetch(filesUrl, fetchOpts);
            if (!resp || (resp.status !== 200 && resp.status !== 206)) {
              throw Object.assign(Error(`Muses 视频直链不可达 (HTTP ${resp?.status || 'ERR'}): ${String(filesUrl).slice(0, 88)}`), {
                code: 'media_invalid',
                httpStatus: Number(resp?.status || 0),
                retryable: true
              });
            }
            const bytes = new Uint8Array(await resp.arrayBuffer());
            if (bytes.byteLength === 0) {
              throw Object.assign(Error('Muses 视频直链为空文件（0 字节）'), {
                code: 'media_invalid',
                nonMp4: true,
                retryable: false
              });
            }
            if (!hasMp4FtypBox(bytes)) {
              throw Object.assign(Error('Muses 视频直链校验失败（未检测到 MP4 ftyp 文件盒）'), {
                code: 'media_invalid',
                nonMp4: true,
                retryable: true
              });
            }
            return true;
          };

          return await Promise.race([fetchAndCheck(), timeoutPromise]);
        } catch (err) {
          const errMsg = String(err?.message || err || '');
          const isTimeoutOrAbort = timedOut
            || err?.name === 'AbortError'
            || err?.name === 'TimeoutError'
            || err?.code === 'verify_timeout'
            || /abort|timed?\s*out|超时/i.test(errMsg);
          const httpStatus = Number(err?.httpStatus || 0);
          const isDeterministicInvalid = Boolean(err?.nonMp4)
            || (httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 && httpStatus !== 429);

          if (attempt < VERIFY_FILES_URL_MAX_ATTEMPTS && !isDeterministicInvalid) {
            log('warn', `Muses 视频直链 Range 校验第 ${attempt}/${VERIFY_FILES_URL_MAX_ATTEMPTS} 次异常 (${errMsg})，准备重试: ${String(filesUrl).slice(0, 88)}`);
            continue;
          }
          if (isTimeoutOrAbort && isValidMuseFilesUrl) {
            log('warn', `Muses 视频直链 Range 校验超时/中断（已尝试 ${attempt} 次），URL 格式合法，放行进入下载: ${String(filesUrl).slice(0, 88)}`);
            return true;
          }
          if (err?.code === 'media_invalid') throw err;
          throw Object.assign(Error(`Muses 视频直链校验失败: ${errMsg}`), {
            code: 'media_invalid',
            retryable: true
          });
        } finally {
          if (timer) clearTimeout(timer);
        }
      }
      return true;
    }

    async function downloadFromFilesUrl(task, filesUrl, filename) {
      if (!api?.downloads?.download) {
        throw Error('浏览器下载接口不可用');
      }
      const runDownload = async () => {
        const dlId = await api.downloads.download({
          url: filesUrl,
          filename,
          conflictAction: 'uniquify',
          saveAs: false
        });
        task.downloadId = dlId;
        await saveTasks();
        const finalPath = await waitForDownloadComplete(dlId, task);
        return finalPath || filename;
      };
      return (root.BAMDownloadGate && typeof root.BAMDownloadGate.run === 'function')
        ? await root.BAMDownloadGate.run(runDownload)
        : await runDownload();
    }

    async function downloadFromBase64Data(task, base64Data, mimeType, filename) {
      if (!api?.downloads?.download) {
        throw Error('浏览器下载接口不可用');
      }
      if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        throw Error('当前环境不支持 URL.createObjectURL 本地保存');
      }
      const { blob } = dataUrlToBlob(base64Data, mimeType || 'video/mp4');
      const objUrl = URL.createObjectURL(blob);
      try {
        return await downloadFromFilesUrl(task, objUrl, filename);
      } finally {
        const revokeTimer = setTimeout(() => {
          try { URL.revokeObjectURL(objUrl); } catch (_) {}
        }, 15000);
        if (revokeTimer && typeof revokeTimer.unref === 'function') revokeTimer.unref();
      }
    }

    async function salvageBlobVideoFromTab(tabId, blobUrl) {
      if (typeof museWeb?.salvageMusesBlobVideoInTab === 'function') {
        return await museWeb.salvageMusesBlobVideoInTab(tabId, blobUrl);
      }
      const url = String(blobUrl || '').trim();
      if (tabId == null || !url || !/^(?:blob:|https:\/\/)/i.test(url) || typeof api?.tabs?.executeScript !== 'function') {
        return { ok: false, error: 'salvage_unavailable', unavailable: true };
      }
      const code = `(async () => {
        try {
          const targetUrl = ${JSON.stringify(url)};
          const fetchOpts = /^https:\\/\\//i.test(targetUrl) ? { credentials: 'include' } : undefined;
          const resp = await fetch(targetUrl, fetchOpts);
          if (!resp || !resp.ok) return { ok: false, error: 'HTTP ' + (resp ? resp.status : 'fetch_failed') };
          const blob = await resp.blob();
          const buf = await blob.arrayBuffer();
          const u8 = new Uint8Array(buf);
          if (!(u8.length > 10240)) return { ok: false, error: 'blob_too_small (' + u8.length + ')' };
          if (u8.length > 64 * 1024 * 1024) return { ok: false, error: 'blob_too_large (' + u8.length + ')' };
          const parts = [];
          for (let i = 0; i < u8.length; i += 32768) {
            parts.push(String.fromCharCode.apply(null, u8.subarray(i, i + 32768)));
          }
          const rawMime = String(blob.type || resp.headers?.get?.('content-type') || '').split(';')[0].trim().toLowerCase();
          return {
            ok: true,
            base64Data: btoa(parts.join('')),
            mimeType: /^video\\//i.test(rawMime) ? rawMime : 'video/mp4',
            bytes: u8.length
          };
        } catch (err) {
          return { ok: false, error: String((err && err.message) || err) };
        }
      })()`;
      try {
        const execRes = await api.tabs.executeScript(tabId, { code, frameId: 0 });
        const res = Array.isArray(execRes) ? execRes[0] : execRes;
        if (res && res.ok && typeof res.base64Data === 'string' && res.base64Data.length > 0) {
          return {
            ok: true,
            base64Data: res.base64Data,
            mimeType: String(res.mimeType || 'video/mp4').trim() || 'video/mp4',
            bytes: Number(res.bytes || 0)
          };
        }
        return { ok: false, error: res?.error || 'salvage_failed' };
      } catch (err) {
        return { ok: false, error: String(err?.message || err) };
      }
    }

    async function downloadFromBlobUrl(task, blobUrl, tabId, filename, onSalvaged) {
      if (tabId == null && task.accountId && api?.tabs?.query) {
        const tabs = await api.tabs.query({ cookieStoreId: task.accountId }).catch(() => []);
        const hit = (tabs || []).find(t => /^https:\/\/([a-z0-9-]+\.)?muse\.ai\//i.test(String(t?.url || '')));
        if (hit) tabId = hit.id;
      }
      if (tabId == null) {
        throw Object.assign(Error('找不到对应的 Muse 标签页以保存本地视频'), { code: 'retryable', retryable: true });
      }

      // Prefer in-tab blob salvage -> downloadFromBase64Data (api.downloads.download) so subfolder paths are preserved
      const canUseDownloadsApi = Boolean(
        api?.downloads?.download
        && typeof URL !== 'undefined'
        && typeof URL.createObjectURL === 'function'
        && (typeof museWeb?.salvageMusesBlobVideoInTab === 'function' || typeof api?.tabs?.executeScript === 'function')
      );
      if (canUseDownloadsApi) {
        const salvaged = await salvageBlobVideoFromTab(tabId, blobUrl);
        if (salvaged?.ok && salvaged.base64Data) {
          if (typeof onSalvaged === 'function') {
            try { onSalvaged(salvaged); } catch (_) {}
          }
          return await downloadFromBase64Data(task, salvaged.base64Data, salvaged.mimeType || 'video/mp4', filename);
        }
        if (!salvaged?.unavailable && salvaged?.error !== 'salvage_unavailable') {
          throw Object.assign(Error(`抢救页面 Blob 视频失败：${salvaged?.error || 'salvage_failed'}`), {
            code: 'download_failed',
            retryable: true
          });
        }
      }

      if (!api?.tabs?.sendMessage) {
        throw Error('浏览器 tabs.sendMessage 接口不可用');
      }

      const runLegacyBlobSave = async () => {
        let listener = null;
        let capturedResolve = null;
        let capturedReject = null;
        let settled = false;

        const createdPromise = new Promise((resolve, reject) => {
          capturedResolve = resolve;
          capturedReject = reject;
        });

        const onCreatedApi = api?.downloads?.onCreated;
        const leafName = filename.split('/').pop() || '';
        if (onCreatedApi?.addListener) {
          listener = item => {
            if (!item || settled) return;
            const itemUrl = String(item.url || '');
            const itemFile = String(item.filename || '');
            if (itemUrl === blobUrl || (leafName && itemFile.endsWith(leafName))) {
              settled = true;
              capturedResolve(item);
            }
          };
          onCreatedApi.addListener(listener);
        }

        const timeoutTimer = setTimeout(() => {
          if (!settled) {
            settled = true;
            capturedReject(Object.assign(Error('等待浏览器创建 Blob 下载任务超时'), { code: 'download_timeout', retryable: true }));
          }
        }, 30000);
        timeoutTimer?.unref?.();

        try {
          const res = await api.tabs.sendMessage(tabId, {
            type: 'bam.museContent.saveBlobVideo',
            blobUrl,
            filename
          });
          if (res && res.ok === false) {
            throw Object.assign(Error(res.error || '触发页面保存 Blob 视频失败'), { code: 'download_failed', retryable: true });
          }

          if (!onCreatedApi?.addListener) {
            return res?.filename || filename;
          }
          const dlItem = await createdPromise;
          if (dlItem?.id != null) {
            task.downloadId = dlItem.id;
            await saveTasks();
            const finalPath = await waitForDownloadComplete(dlItem.id, task);
            return finalPath || dlItem.filename || filename;
          }
          return dlItem?.filename || filename;
        } finally {
          clearTimeout(timeoutTimer);
          if (listener && onCreatedApi?.removeListener) {
            try { onCreatedApi.removeListener(listener); } catch (_) {}
          }
        }
      };

      return (root.BAMDownloadGate && typeof root.BAMDownloadGate.run === 'function')
        ? await root.BAMDownloadGate.run(runLegacyBlobSave)
        : await runLegacyBlobSave();
    }

    async function deliverTaskResult(task, jobRes) {
      downloadingTaskIds.add(task.id);
      try {
        const effMode = task.deliveryMode
          || (typeof deps.getDefaultDeliveryMode === 'function' ? deps.getDefaultDeliveryMode() : '')
          || (task.remoteOwned ? 'cloud' : 'local');
        const cloudTask = task.deliveryMode === effMode ? task : { ...task, deliveryMode: effMode };
        const rawFilesUrl = String(
          jobRes?.filesUrl
          || jobRes?.cloudVideoUrl
          || (isValidMusesRemoteVideoUrl(jobRes?.videoUrl) ? jobRes.videoUrl : '')
          || ''
        ).trim();
        const blobUrl = String(
          jobRes?.blobUrl
          || (/^blob:/i.test(String(jobRes?.videoUrl || '')) ? jobRes.videoUrl : '')
          || ''
        ).trim();
        const base64Data = typeof jobRes?.base64Data === 'string' ? jobRes.base64Data.trim() : '';
        const mimeType = String(jobRes?.mimeType || 'video/mp4').trim() || 'video/mp4';
        const tabId = jobRes?.tabId ?? null;

        task.status = 'downloading';
        task.stage = '校验并交付视频…';
        task.note = task.stage;
        if (rawFilesUrl) {
          task.videoUrl = rawFilesUrl;
        }
        await saveTasks();

        const filename = buildLocalFilename(task);
        task.filename = filename;
        cloudTask.filename = filename;

        if (effMode === 'cloud') {
          if (!rawFilesUrl && !base64Data) {
            throw Object.assign(Error('未获取到 Muses 云端直链 (https://muse.ai/files/...)'), {
              code: 'retryable',
              retryable: true
            });
          }
          cloudTask.file = filename;
          if (rawFilesUrl) {
            await verifyFilesUrlMp4(rawFilesUrl);
            task.videoUrl = rawFilesUrl;
            task.outputUrl = rawFilesUrl;
            if (cloudDeliver) {
              let cloudErr = '';
              try {
                const cr = await cloudDeliver(cloudTask, rawFilesUrl, { skipLocal: true, filename });
                if (cr?.cloudVideoUrl || cr?.url) task.cloudVideoUrl = cr.cloudVideoUrl || cr.url;
                if (cr?.driveViewUrl || cr?.driveUrl) task.driveViewUrl = cr.driveViewUrl || cr.driveUrl;
                if (cr?.driveDownloadUrl) task.driveDownloadUrl = cr.driveDownloadUrl;
                if (cr?.driveFileId) task.driveFileId = cr.driveFileId;
                if (cr && cr.error) cloudErr = String(cr.error);
              } catch (ce) {
                cloudErr = String(ce?.message || ce || '云端回传失败');
              }
              if (cloudErr || (!task.cloudVideoUrl && !task.driveViewUrl)) {
                task.cloudError = cloudErr || '云端交付未返回可用链接';
                throw Object.assign(Error(`云端直传失败：${task.cloudError}`), {
                  code: 'cloud_delivery_failed',
                  retryable: false
                });
              }
              task.cloudError = '';
            } else {
              task.cloudVideoUrl = rawFilesUrl;
            }
          } else if (cloudDeliver) {
            let cloudErr = '';
            try {
              const cr = await cloudDeliver(cloudTask, '', { skipLocal: true, base64Data, mimeType, filename });
              if (cr?.cloudVideoUrl || cr?.url) task.cloudVideoUrl = cr.cloudVideoUrl || cr.url;
              if (cr?.driveViewUrl || cr?.driveUrl) task.driveViewUrl = cr.driveViewUrl || cr.driveUrl;
              if (cr?.driveDownloadUrl) task.driveDownloadUrl = cr.driveDownloadUrl;
              if (cr?.driveFileId) task.driveFileId = cr.driveFileId;
              if (cr && cr.error) cloudErr = String(cr.error);
            } catch (ce) {
              cloudErr = String(ce?.message || ce || '云端回传失败');
            }
            task.videoUrl = task.cloudVideoUrl || task.driveDownloadUrl || task.driveViewUrl || '';
            if (cloudErr || !task.videoUrl) {
              task.cloudError = cloudErr || '未返回云端直链';
              throw Object.assign(Error(`抢救视频云端回传失败：${task.cloudError}`), {
                code: 'cloud_delivery_failed',
                retryable: false
              });
            }
            task.cloudError = '';
          } else {
            const salvagedLocal = await downloadFromBase64Data(task, base64Data, mimeType, filename);
            task.file = salvagedLocal || filename;
            task.filePath = task.file;
            task.cloudOnly = false;
            task.status = 'done';
            task.stage = '';
            task.note = '已完成（抢救视频本地落盘）';
            task.doneAt = now();
            task.completedAt = task.doneAt;
            await saveTasks();
            return;
          }
          task.cloudOnly = true;
          task.file = '';
          task.status = 'done';
          task.stage = '';
          task.note = '云端直链就绪';
          task.doneAt = now();
          task.completedAt = task.doneAt;
          await saveTasks();
          return;
        }

        if (effMode === 'both' && !rawFilesUrl && !blobUrl && !base64Data) {
          throw Object.assign(Error('未获取到 Muses 云端直链 (https://muse.ai/files/...)'), {
            code: 'retryable',
            retryable: true
          });
        }

        if (isTaskCancelled(task)) return;

        let localPath = '';
        const wantCloud = Boolean(
          cloudDeliver && (
            effMode === 'both'
            || task.uploadToDrive
            || deps.isDriveAutoUpload?.()
            || task.autoSendToReview
            || task.remoteOwned
          )
        );

        if (rawFilesUrl) {
          if (effMode === 'both' || wantCloud) {
            await verifyFilesUrlMp4(rawFilesUrl);
            task.videoUrl = rawFilesUrl;
            task.outputUrl = rawFilesUrl;
            if (!task.cloudVideoUrl) task.cloudVideoUrl = rawFilesUrl;
          }
          const runLocalFilesDownload = async () => {
            let pathOut = '';
            for (let dlAttempt = 1; dlAttempt <= DOWNLOAD_MAX_ATTEMPTS; dlAttempt++) {
              if (isTaskCancelled(task)) return '';
              try {
                pathOut = await downloadFromFilesUrl(task, rawFilesUrl, filename);
                break;
              } catch (dlErr) {
                if (isTaskCancelled(task)) return '';
                const isTransient = isTransientDownloadError(dlErr);
                if (dlAttempt < DOWNLOAD_MAX_ATTEMPTS && isTransient) {
                  const rawDelay = downloadRetryDelaysMs[dlAttempt - 1];
                  const backoffMs = Number.isFinite(Number(rawDelay)) && Number(rawDelay) >= 0
                    ? Number(rawDelay)
                    : (dlAttempt === 1 ? 2000 : 4000);
                  log('warn', `任务 ${task.name || task.id} 下载失败 (${dlErr?.code || 'ERR'}: ${dlErr?.message || dlErr})，${backoffMs}ms 后原地重试 (${dlAttempt}/${DOWNLOAD_MAX_ATTEMPTS})`);
                  task.stage = `下载中断，正在重试下载 (${dlAttempt}/${DOWNLOAD_MAX_ATTEMPTS - 1})…`;
                  task.note = task.stage;
                  await saveTasks();
                  await sleepFn(backoffMs);
                  if (isTaskCancelled(task)) return '';
                  continue;
                }
                if (isTransient) {
                  throw Object.assign(Error(dlErr?.message || String(dlErr)), {
                    code: dlErr?.code || 'download_failed',
                    retryable: false
                  });
                }
                throw dlErr;
              }
            }
            return pathOut;
          };

          // Local-first delivery: complete local download & set task.file / filename BEFORE cloudDeliver!
          localPath = await runLocalFilesDownload();
          if (isTaskCancelled(task)) return;
          if (!localPath) {
            throw Object.assign(Error('本地视频落盘失败'), { code: 'download_failed', retryable: false });
          }
          task.file = localPath;
          task.filePath = localPath;
          task.filename = filename;
          task.videoUrl = task.videoUrl || rawFilesUrl;
          task.outputUrl = task.outputUrl || rawFilesUrl;

          if (wantCloud) {
            const nextCloudTask = { ...task, deliveryMode: effMode, filename, file: task.file };
            let cloudErr = '';
            try {
              const cr = await cloudDeliver(nextCloudTask, rawFilesUrl, { skipLocal: false, filename });
              if (cr?.cloudVideoUrl || cr?.url) task.cloudVideoUrl = cr.cloudVideoUrl || cr.url;
              if (cr?.driveViewUrl || cr?.driveUrl) task.driveViewUrl = cr.driveViewUrl || cr.driveUrl;
              if (cr?.driveDownloadUrl) task.driveDownloadUrl = cr.driveDownloadUrl;
              if (cr?.driveFileId) task.driveFileId = cr.driveFileId;
              if (cr && cr.error) cloudErr = String(cr.error);
            } catch (ce) {
              cloudErr = String(ce?.message || ce || '云端回传失败');
            }
            if (cloudErr) {
              task.cloudError = cloudErr;
              task.cloudPendingRetry = true;
              log('warn', `任务 ${task.name || task.id} 云端双存回传失败（已保留本地文件并记入后台补传）：${cloudErr}`);
            } else {
              task.cloudError = '';
              task.cloudPendingRetry = false;
            }
          }
        } else if (base64Data || blobUrl) {
          let resolvedBase64 = base64Data;
          let resolvedMime = mimeType;
          const runLocalSalvagedDownload = async () => {
            if (resolvedBase64 && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
              try {
                return await downloadFromBase64Data(task, resolvedBase64, resolvedMime, filename);
              } catch (b64Err) {
                if (!blobUrl) throw b64Err;
              }
            }
            if (blobUrl) {
              return await downloadFromBlobUrl(task, blobUrl, tabId, filename, salvaged => {
                if (salvaged?.base64Data) {
                  resolvedBase64 = salvaged.base64Data;
                  resolvedMime = salvaged.mimeType || resolvedMime;
                }
              });
            }
            throw Object.assign(Error('无法将抢救的 Base64 视频写入本地'), { code: 'download_failed', retryable: false });
          };
          localPath = await runLocalSalvagedDownload();
          if (isTaskCancelled(task)) return;
          if (!localPath) {
            throw Object.assign(Error('本地抢救视频落盘失败'), { code: 'download_failed', retryable: false });
          }
          task.file = localPath;
          task.filePath = localPath;
          task.filename = filename;

          if (wantCloud && resolvedBase64) {
            const nextCloudTask = { ...task, deliveryMode: effMode, filename, file: task.file };
            let cloudErr = '';
            try {
              const cr = await cloudDeliver(nextCloudTask, '', { skipLocal: false, base64Data: resolvedBase64, mimeType: resolvedMime, filename });
              if (cr?.cloudVideoUrl || cr?.url) task.cloudVideoUrl = cr.cloudVideoUrl || cr.url;
              if (cr?.driveViewUrl || cr?.driveUrl) task.driveViewUrl = cr.driveViewUrl || cr.driveUrl;
              if (cr?.driveDownloadUrl) task.driveDownloadUrl = cr.driveDownloadUrl;
              if (cr?.driveFileId) task.driveFileId = cr.driveFileId;
              if (!task.videoUrl && (task.cloudVideoUrl || task.driveDownloadUrl || task.driveViewUrl)) {
                task.videoUrl = task.cloudVideoUrl || task.driveDownloadUrl || task.driveViewUrl;
              }
              if (cr && cr.error) cloudErr = String(cr.error);
            } catch (ce) {
              cloudErr = String(ce?.message || ce || '云端回传失败');
            }
            if (cloudErr) {
              task.cloudError = cloudErr;
              task.cloudPendingRetry = true;
            } else {
              task.cloudError = '';
              task.cloudPendingRetry = false;
            }
          }
        } else {
          throw Object.assign(Error('Muses 任务完成但未返回可用的视频地址'), { code: 'retryable', retryable: true });
        }

        if (isTaskCancelled(task)) return;
        task.file = localPath || filename;
        task.filePath = task.file;
        task.resumeDeliveryUrl = '';
        task.resumeRemoteId = '';
        task.cloudOnly = false;
        task.status = 'done';
        task.stage = '';
        task.note = '已完成';
        task.doneAt = now();
        task.completedAt = task.doneAt;
        await saveTasks();
      } finally {
        downloadingTaskIds.delete(task.id);
      }
    }

    function applyAccountOutcome(accountId, code, message, errObj = null) {
      const acc = accounts[accountId];
      if (!acc) return;
      const ts = now();
      if (code === 'rate_limited' || code === 'weekly_quota_exhausted') {
        const errCd = Number(errObj?.cooldownUntil || 0);
        const fallbackMs = code === 'weekly_quota_exhausted' ? (24 * 60 * 60 * 1000) : ACCOUNT_COOLDOWN_MS;
        acc.status = 'cooldown';
        acc.cooldownUntil = errCd > ts ? errCd : (ts + fallbackMs);
        acc.quotaReason = String(errObj?.quotaReason || code);
        acc.quotaResetAt = errObj?.quotaResetAt != null ? Number(errObj.quotaResetAt) : (code === 'weekly_quota_exhausted' ? (acc.quotaResetAt ?? null) : null);
        acc.quotaRecoverEstimatedAt = errObj?.quotaRecoverEstimatedAt != null
          ? Number(errObj.quotaRecoverEstimatedAt)
          : (code === 'weekly_quota_exhausted' ? acc.cooldownUntil : null);
        acc.quotaResetConfidence = String(errObj?.quotaResetConfidence || (code === 'weekly_quota_exhausted' ? 'daily_probe_24h' : ''));
        if (errObj?.recent7dVideoCount != null) {
          acc.recent7dVideoCount = Number(errObj.recent7dVideoCount) || 0;
        }
        acc.lastError = message;
      } else if (code === 'service_overloaded') {
        const errCd = Number(errObj?.cooldownUntil || 0);
        acc.status = 'cooldown';
        acc.cooldownUntil = errCd > ts ? errCd : (ts + 3 * 60000);
        acc.lastError = message;
      } else if (code === 'region_unavailable') {
        acc.status = 'region_blocked';
        acc.quotaReason = 'region_unavailable';
        acc.cooldownUntil = 0;
        acc.lastError = message || '该账号所在地区不支持 Muse Video（已自动标记停用）';
      } else if (code === 'auth_required') {
        acc.status = 'auth_required';
        acc.lastError = message;
      } else if (code === 'captcha_required') {
        acc.status = 'captcha_required';
        acc.lastError = message;
      }
    }

    async function handleTaskFailure(task, accountId, errOrRes) {
      if (isTaskCancelled(task) || removedTaskIds.has(task.id)) return;
      const { code, message, retryable } = normalizeJobError(errOrRes);
      if (code === 'no_available_account') {
        task.status = 'queued';
        task.accountId = '';
        task.accountName = '';
        task.accountLabel = '';
        task.waitUntil = now() + NO_ACCOUNT_WAIT_MS;
        task.stage = '暂无可用 Muses 账号，15 秒后自动重试';
        task.note = task.stage;
        await saveTasks();
        scheduleWaitWakeup(task.waitUntil);
        return;
      }

      const musesHasRefs = Boolean(task.imageId || (Array.isArray(task.imageIds) && task.imageIds.length) || (Array.isArray(task.images) && task.images.length) || (Array.isArray(task.refImages) && task.refImages.length) || task.firstFrame || task.lastFrame);
      const musesPolicyDiag = root.BAMPolicyGuard?.diagnosePolicyBlock
        ? root.BAMPolicyGuard.diagnosePolicyBlock({
            platform: 'muses',
            code,
            error: message,
            errorCode: code,
            explicitPolicy: code === 'policy_refusal' || errOrRes?.policy === true,
            policy: code === 'policy_refusal' || errOrRes?.policy === true,
            rawReason: message,
            hasRefImages: musesHasRefs
          })
        : (code === 'policy_refusal' || errOrRes?.policy === true
            ? {
                isPolicyBlock: true,
                policyKind: 'prompt_safety',
                badgeLabel: '敏感内容审核拦截',
                accountPenalty: false,
                allowAccountFailover: false,
                pointsCharged: false,
                canRetryDropImages: false,
                remediationHint: '触发 Muse 内容安全审核拦截（未伤账号、不扣配额）。请点击「改词重投」或「去图重投」后再试。'
              }
            : { isPolicyBlock: false });

      if (musesPolicyDiag?.isPolicyBlock) {
        log('warn', `任务 ${task.name || task.id} 政策拦截（未伤账号，${musesPolicyDiag.badgeLabel}）: ${message}`);
        task.status = 'failed';
        task.policy = true;
        task.policyBlocked = true;
        task.policyKind = musesPolicyDiag.policyKind;
        task.policyBadge = musesPolicyDiag.badgeLabel;
        task.remediationHint = musesPolicyDiag.remediationHint;
        task.pointsCharged = false;
        task.retryableByAi = false;
        task.error = message;
        task.errorCode = 'policy_refusal';
        task.stage = `失败（${musesPolicyDiag.badgeLabel}）`;
        task.note = task.error;
        await saveTasks();
        return;
      }

      applyAccountOutcome(accountId, code, message, errOrRes);
      await saveAccounts();

      const tried = Array.isArray(task.triedAccounts) ? [...task.triedAccounts] : [];
      if (accountId && !tried.includes(accountId)) tried.push(accountId);
      task.triedAccounts = tried;

      const tsNow = now();
      const triedSet = new Set(tried);
      const knownAccs = Object.values(accounts).filter(a => a && a.id && !a.unlinked && !recycledIds.has(a.id));
      const hasUntriedCandidate = knownAccs.length === 0
        || knownAccs.some(a => (
          a.enabled !== false && !triedSet.has(a.id)
          && a.status !== 'auth_required' && a.status !== 'captcha_required' && a.status !== 'region_blocked'
          && !(a.status === 'cooldown' && Number(a.cooldownUntil || 0) > tsNow)
          && !(Number(a.cooldownUntil || 0) > tsNow)
        ));

      if (code === 'service_overloaded') {
        const ovRetries = Number(task.overloadRetries || 0);
        if (ovRetries < 1 && hasUntriedCandidate) {
          task.overloadRetries = ovRetries + 1;
          log('warn', `任务 ${task.name || task.id} 在账号 ${accountId || '-'} 遇到视频模型过载/服务繁忙，自动切换下一账号重试 (1/1)`);
          task.status = 'queued';
          task.accountId = '';
          task.accountName = '';
          task.accountLabel = '';
          task.submittedAt = 0;
          task.remoteId = '';
          task.resumeDeliveryUrl = '';
          task.resumeRemoteId = '';
          task.waitUntil = 0;
          task.error = message;
          task.errorCode = code;
          task.stage = `视频模型过载/繁忙，自动换号重试 (1/1)：${message.slice(0, 60)}`;
          task.note = task.stage;
          await saveTasks();
          return;
        }
        log('error', `任务 ${task.name || task.id} 最终失败 (${code}): 已自动换号重试 1 次仍过载/繁忙`);
        task.status = 'failed';
        task.error = ovRetries >= 1
          ? `Muses 视频模型过载/服务繁忙（已自动换号重试 1 次仍不可用）：${message}`
          : message;
        task.errorCode = code;
        task.stage = '';
        task.note = task.error;
        await saveTasks();
        return;
      }

      const maxFailover = code === 'video_timeout'
        ? Math.min(MAX_VIDEO_TIMEOUT_FAILOVER, MAX_FAILOVER_ACCOUNTS)
        : MAX_FAILOVER_ACCOUNTS;
      if (retryable && tried.length < maxFailover && hasUntriedCandidate) {
        log('warn', `任务 ${task.name || task.id} 在账号 ${accountId || '-'} 失败 (${code}: ${message})，自动切换下一账号 (${tried.length}/${maxFailover})`);
        task.status = 'queued';
        task.accountId = '';
        task.accountName = '';
        task.accountLabel = '';
        task.submittedAt = 0;
        task.remoteId = '';
        task.resumeDeliveryUrl = '';
        task.resumeRemoteId = '';
        task.waitUntil = 0;
        task.error = message;
        task.errorCode = code;
        task.stage = `账号异常 (${code})，自动切换下一账号 (${tried.length}/${maxFailover})：${message.slice(0, 60)}`;
        task.note = task.stage;
        await saveTasks();
        return;
      }

      log('error', `任务 ${task.name || task.id} 最终失败 (${code}): ${message}`);
      task.status = 'failed';
      task.error = retryable && tried.length > 1
        ? `已尝试 ${tried.length} 个 Muses 账号仍失败：${message}`
        : message;
      task.errorCode = code;
      task.stage = '';
      task.note = task.error;
      await saveTasks();
    }

    async function runTask(task, acc, lease = null, prevAccStatus = '') {
      const accountId = acc.id;
      const sched = getScheduler();
      let hb = null;
      if (lease && sched && typeof sched.renew === 'function') {
        hb = setInterval(() => { sched.renew(lease.leaseId); }, 45000);
        hb?.unref?.();
      }
      let jobSucceeded = false;
      try {
        if (isTaskCancelled(task)) return;

        // Phase 3 WAL crash recovery: direct delivery if we already have mediaUrl (0 re-submit)
        if (task.resumeDeliveryUrl && /^https?:\/\//i.test(task.resumeDeliveryUrl)) {
          await deliverTaskResult(task, { ok: true, filesUrl: task.resumeDeliveryUrl });
          jobSucceeded = true;
          return;
        }

        const hydratedImages = await hydrateTaskImages(task);
        if (isTaskCancelled(task)) return;

        const hydratedAudios = await hydrateTaskAudios(task);
        if (isTaskCancelled(task)) return;

        task.status = 'submitting';
        task.startedAt = task.startedAt || now();
        task.submittedAt = now();
        task.stage = '正在提交…';
        task.note = task.stage;
        await saveTasks();

        const effMode = task.deliveryMode
          || (typeof deps.getDefaultDeliveryMode === 'function' ? deps.getDefaultDeliveryMode() : '')
          || (task.remoteOwned ? 'cloud' : 'local');
        if (typeof museWeb?.runMusesVideoJob !== 'function') {
          throw Object.assign(Error('Muses 网页执行器未就绪 (runMusesVideoJob)'), { code: 'driver_unavailable', retryable: false });
        }

        const jobRes = await museWeb.runMusesVideoJob({
          accountId,
          cookieStoreId: accountId,
          leaseId: lease?.leaseId || null,
          label: acc.label || acc.name || accountId,
          taskId: task.id,
          resumeRemoteId: task.resumeRemoteId || '',
          prompt: task.prompt,
          duration: task.duration,
          durationSec: task.duration,
          aspect: task.aspect,
          ratio: task.aspect,
          images: hydratedImages,
          audios: hydratedAudios,
          deliveryMode: effMode,
          allowBlobFallback: effMode === 'both',
          isCancelled: () => isTaskCancelled(task),
          onProgress: msg => {
            if (!msg || isTaskCancelled(task)) return;
            const rawTxt = typeof msg === 'string' ? msg : (msg.stage || msg.note || '');
            let metaUpdated = false;
            if (typeof msg === 'object') {
              if ((msg.stage === 'submitting' || msg.stage === 'generating') && accounts[accountId]) {
                accounts[accountId].everLoggedIn = true;
                accounts[accountId].lastOkAt = accounts[accountId].lastOkAt || now();
              }
              const nextRemoteId = String(msg.remoteId || msg.threadId || msg.conversationId || '').trim();
              if (nextRemoteId && nextRemoteId !== task.remoteId) {
                task.remoteId = nextRemoteId;
                metaUpdated = true;
              }
              const nextConvUrl = String(msg.conversationUrl || msg.threadUrl || '').trim();
              if (nextConvUrl && nextConvUrl !== task.conversationUrl) {
                task.conversationUrl = nextConvUrl;
                metaUpdated = true;
              }
            }
            const stageMap = {
              preparing: '正在准备素材…',
              submitting: '正在提交…',
              generating: '正在生成视频…',
              downloading: '正在下载视频…'
            };
            const txt = stageMap[rawTxt] || rawTxt;
            if (txt && txt !== task.stage) {
              task.stage = txt;
              task.note = txt;
              metaUpdated = true;
            }
            if (metaUpdated) scheduleSaveTasks();
          }
        });

        if (isTaskCancelled(task)) return;
        const jobConvUrl = String(jobRes?.conversationUrl || jobRes?.threadUrl || '').trim();
        if (jobConvUrl) {
          task.conversationUrl = jobConvUrl;
        }
        const jobRemoteId = String(jobRes?.remoteId || jobRes?.threadId || jobRes?.conversationId || '').trim();
        if (jobRemoteId) {
          task.remoteId = jobRemoteId;
        }
        if (!jobRes || jobRes.ok === false) {
          await handleTaskFailure(task, accountId, jobRes || { code: 'failed', error: 'Muses 生成失败' });
          return;
        }
        jobSucceeded = true;

        if (accounts[accountId]) {
          accounts[accountId].status = 'ready';
          accounts[accountId].everLoggedIn = true;
          accounts[accountId].lastOkAt = now();
          accounts[accountId].cooldownUntil = 0;
          accounts[accountId].quotaReason = '';
          accounts[accountId].quotaResetAt = null;
          accounts[accountId].quotaRecoverEstimatedAt = null;
          accounts[accountId].quotaResetConfidence = '';
          if (jobRes?.recent7dVideoCount != null) {
            accounts[accountId].recent7dVideoCount = Number(jobRes.recent7dVideoCount) || 0;
          }
          accounts[accountId].lastError = '';
          accounts[accountId].hasTab = true;
          await saveAccounts();
        }

        await deliverTaskResult(task, jobRes);
      } catch (err) {
        await handleTaskFailure(task, accountId, err);
      } finally {
        if (hb) clearInterval(hb);
        if (lease && sched && typeof sched.release === 'function') {
          sched.release(lease.leaseId);
        }
        runningTaskIds.delete(task.id);
        busyAccounts.delete(accountId);
        if (accounts[accountId]) {
          accounts[accountId].busy = false;
          const hasAuthHistory = Boolean(accounts[accountId].everLoggedIn || accounts[accountId].loggedIn || Number(accounts[accountId].lastOkAt || 0) > 0 || Number(accounts[accountId].lastUsedAt || 0) > 0);
          const fallbackStatus = prevAccStatus && prevAccStatus !== 'busy'
            ? prevAccStatus
            : (accounts[accountId]._prevStatus && accounts[accountId]._prevStatus !== 'busy'
              ? accounts[accountId]._prevStatus
              : (hasAuthHistory ? 'ready' : 'unknown'));
          delete accounts[accountId]._prevStatus;
          if (accounts[accountId].status === 'busy') {
            accounts[accountId].status = jobSucceeded ? 'ready' : fallbackStatus;
          }
          await saveAccounts().catch(() => {});
        }
        scheduleIdleTabClose(accountId);
        sharedPool?.wakeAll?.();
        sched?.requestPump?.('muses:done');
        void pump().catch(() => {});
      }
    }

    function clearWaitWakeup() {
      if (waitWakeTimer) {
        clearTimeout(waitWakeTimer);
        waitWakeTimer = null;
        waitWakeAt = 0;
      }
    }

    function syncIdleSleep() {
      const hasWork = runningTaskIds.size > 0
        || downloadingTaskIds.size > 0
        || tasks.some(t => t && (t.status === 'queued' || ACTIVE_STATUSES.has(t.status)));
      if (!hasWork || settings.running === false) {
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        if (!hasWork || settings.running === false) {
          clearWaitWakeup();
        }
      }
    }

    function scheduleWaitWakeup(targetAt) {
      if (settings.running === false) {
        clearWaitWakeup();
        return;
      }
      const ts = now();
      const delay = Math.max(200, Number(targetAt) - ts);
      if (waitWakeTimer && waitWakeAt <= targetAt + 100) return;
      clearWaitWakeup();
      waitWakeAt = targetAt;
      waitWakeTimer = setTimeout(() => {
        waitWakeTimer = null;
        waitWakeAt = 0;
        void pump().catch(() => {});
      }, delay);
      waitWakeTimer?.unref?.();
    }

    async function pump() {
      await load();
      if (pumping) {
        pumpAgain = true;
        return;
      }
      pumping = true;
      try {
        if (settings.running === false) {
          syncIdleSleep();
          return;
        }
        const hasQueued = tasks.some(t => t.status === 'queued' && !runningTaskIds.has(t.id) && !downloadingTaskIds.has(t.id) && !isTaskCancelled(t));
        if (!hasQueued) {
          syncIdleSleep();
          return;
        }
        if (isGlobalConcurrencyFull()) return;

        await syncAccounts().catch(() => {});
        if (settings.running === false) {
          syncIdleSleep();
          return;
        }

        const queued = tasks
          .filter(t => t.status === 'queued' && !runningTaskIds.has(t.id) && !downloadingTaskIds.has(t.id) && !isTaskCancelled(t))
          .sort((a, b) => ((a.seq || 0) - (b.seq || 0)) || ((a.createdAt || 0) - (b.createdAt || 0)));

        if (!queued.length) {
          syncIdleSleep();
          return;
        }

        let dirty = false;
        let accDirty = false;
        const ts = now();

        const sched = getScheduler();
        for (const task of queued) {
          if (settings.running === false) break;
          if (isGlobalConcurrencyFull()) break;
          if (task.waitUntil && Number(task.waitUntil) > ts) {
            scheduleWaitWakeup(Number(task.waitUntil));
            continue;
          }

          let acc = null;
          let lease = null;
          let gateBlocked = false;
          const skipBusyInTick = new Set();
          while (true) {
            const cand = await pickNextAccount(task, skipBusyInTick);
            if (settings.running === false) { gateBlocked = true; break; }
            if (!cand) break;
            if (sched && typeof sched.tryAcquire === 'function') {
              const acq = sched.tryAcquire({
                platformId: 'muses',
                containerId: cand.id,
                emailKey: resolveEmailKey(cand),
                taskId: task.id,
                kind: 'task',
                bypassStagger: bypassLaunchGate
              });
              if (!acq || !acq.ok) {
                const reason = acq && acq.reason;
                if (reason === 'container_busy' || reason === 'email_busy') {
                  skipBusyInTick.add(cand.id);
                  continue;
                }
                if (reason === 'stagger_gate') {
                  scheduleWaitWakeup(now() + Math.max(80, Number(acq.retryAfterMs || 500) + 50));
                }
                gateBlocked = true;
                break;
              }
              lease = acq.lease;
            }
            acc = cand;
            break;
          }
          if (gateBlocked) break;
          if (!acc) {
            // Check earliest expiring cooldown across untried enabled accounts (excluding unlinked/recycled/hard-blocked)
            const triedSet = new Set(Array.isArray(task.triedAccounts) ? task.triedAccounts : []);
            const knownAccs = Object.values(accounts).filter(a => a && a.id && !a.unlinked && !recycledIds.has(a.id));
            let earliestCooldown = 0;
            let hasPotential = knownAccs.length === 0;
            for (const a of knownAccs) {
              if (a.enabled === false || triedSet.has(a.id)) continue;
              if (a.status === 'auth_required' || a.status === 'captcha_required' || a.status === 'region_blocked') continue;
              hasPotential = true;
              const cd = Number(a.cooldownUntil || 0);
              if (cd > ts && (!earliestCooldown || cd < earliestCooldown)) {
                earliestCooldown = cd;
              }
            }
            if (triedSet.size > 0 && !hasPotential) {
              task.status = 'failed';
              task.stage = '';
              task.error = task.error || '无可用 Muses 账号（全部已尝试或不可用）';
              task.errorCode = task.errorCode || 'no_available_account';
              task.note = task.error;
              task.updatedAt = now();
              dirty = true;
              continue;
            }
            const nextWait = earliestCooldown > ts ? Math.min(earliestCooldown, ts + NO_ACCOUNT_WAIT_MS) : (ts + NO_ACCOUNT_WAIT_MS);
            if (!task.waitUntil || Number(task.waitUntil) <= ts) {
              task.waitUntil = nextWait;
              task.stage = '暂无可用 Muses 账号，15 秒后自动重试';
              task.note = task.stage;
              dirty = true;
            }
            scheduleWaitWakeup(Number(task.waitUntil));
            continue;
          }

          let prevStatus = 'unknown';
          try {
            clearIdleCloseTimer(acc.id);
            busyAccounts.add(acc.id);
            runningTaskIds.add(task.id);

            if (!accounts[acc.id]) {
              accounts[acc.id] = { id: acc.id, name: acc.name || acc.id, label: acc.label || acc.name || acc.id, groupName: 'Muses', status: acc.status || 'unknown', enabled: true };
            }
            const hasAuthHistory = Boolean(accounts[acc.id].everLoggedIn || accounts[acc.id].loggedIn || Number(accounts[acc.id].lastOkAt || 0) > 0 || Number(accounts[acc.id].lastUsedAt || 0) > 0);
            prevStatus = accounts[acc.id].status && accounts[acc.id].status !== 'busy'
              ? accounts[acc.id].status
              : (hasAuthHistory ? 'ready' : 'unknown');
            accounts[acc.id]._prevStatus = prevStatus;
            accounts[acc.id].busy = true;
            accounts[acc.id].status = 'busy';
            accounts[acc.id].lastUsedAt = now();
            accDirty = true;

            task.accountId = acc.id;
            task.accountName = acc.name || acc.label || acc.id;
            task.accountLabel = acc.label || acc.name || acc.id;
            task.status = 'preparing';
            task.waitUntil = 0;
            task.error = '';
            task.errorCode = '';
            task.startedAt = task.startedAt || now();
            task.stage = '准备素材…';
            task.note = task.stage;
            dirty = true;

            void runTask(task, accounts[acc.id], lease, prevStatus);
          } catch (launchErr) {
            runningTaskIds.delete(task.id);
            busyAccounts.delete(acc.id);
            if (accounts[acc.id]) {
              accounts[acc.id].busy = false;
              if (accounts[acc.id].status === 'busy') accounts[acc.id].status = prevStatus;
              delete accounts[acc.id]._prevStatus;
            }
            if (lease && sched && typeof sched.release === 'function') {
              try { sched.release(lease.leaseId); } catch (_) {}
            }
            log('error', `启动任务 ${task.id} 异常，已释放租约：${launchErr?.message || launchErr}`);
          }
        }

        if (accDirty) await saveAccounts().catch(() => {});
        if (dirty) await saveTasks().catch(() => {});
      } finally {
        pumping = false;
        if (pumpAgain) {
          pumpAgain = false;
          void pump().catch(() => {});
        } else {
          syncIdleSleep();
        }
      }
    }

    async function buildTaskFromSpec(spec, batchMeta, idx, ts) {
      const prompt = String(spec.prompt || batchMeta.prompt || '').trim();
      if (!prompt) throw Error(`第 ${idx + 1} 条 Muses 任务缺少生成词 prompt`);
      const aspect = normalizeAspect(spec.aspect ?? spec.ratio, batchMeta.aspect);
      const duration = normalizeDuration(spec.durationSec ?? spec.duration, batchMeta.duration);
      const rawImgs = collectRawImageInputs(spec);
      if (rawImgs.length > MAX_IMAGES) {
        throw Error(`第 ${idx + 1} 条 Muses 任务参考图超过 ${MAX_IMAGES} 张上限`);
      }

      const rawAuds = collectRawAudioInputs(spec);
      if (rawAuds.length > MAX_AUDIOS) {
        throw Error(`第 ${idx + 1} 条 Muses 任务参考音频超过 ${MAX_AUDIOS} 个上限`);
      }

      const persistedImages = [];
      for (let i = 0; i < rawImgs.length; i++) {
        const stored = await persistImageToDb(rawImgs[i], i);
        if (stored) persistedImages.push(stored);
      }

      const persistedAudios = [];
      for (let i = 0; i < rawAuds.length; i++) {
        const stored = await persistAudioToDb(rawAuds[i], i);
        if (stored) persistedAudios.push(stored);
      }

      settings.seqCounter = Number(settings.seqCounter || 0) + 1;
      const seq = settings.seqCounter;
      const taskName = String(spec.name || spec.productName || `${batchMeta.batchName}_${seq}`).trim();

      return sanitizeTaskForStorage({
        id: uid(TASK_PREFIX),
        platform: PLATFORM,
        seq,
        batchId: spec.batchId || batchMeta.batchId,
        batchName: spec.batchName || batchMeta.batchName,
        productId: spec.productId || null,
        productName: String(spec.productName || taskName).trim(),
        name: taskName,
        segNo: Number(spec.segNo || spec.segIndex || 1),
        segIndex: Number(spec.segIndex || spec.segNo || 1),
        version: Number(spec.version || 1),
        prompt,
        aspect,
        ratio: aspect,
        duration,
        durationSec: duration,
        images: persistedImages,
        imageIds: persistedImages.map(x => x.id),
        imageId: persistedImages[0]?.id || '',
        imageName: persistedImages.length
          ? (persistedImages.length === 1 ? persistedImages[0].name : `${persistedImages.length}张图`)
          : '文生视频',
        audios: persistedAudios,
        audioIds: persistedAudios.map(x => x.id),
        status: 'queued',
        stage: '排队中',
        note: '排队中',
        error: '',
        errorCode: '',
        accountId: '',
        accountName: '',
        accountLabel: '',
        videoUrl: '',
        cloudVideoUrl: '',
        file: '',
        triedAccounts: [],
        waitUntil: 0,
        deliveryMode: spec.deliveryMode || batchMeta.deliveryMode || '',
        uploadToDrive: Boolean(spec.uploadToDrive ?? batchMeta.uploadToDrive),
        ...(spec.driveFolder || batchMeta.driveFolder ? { driveFolder: String(spec.driveFolder || batchMeta.driveFolder).trim() } : {}),
        autoSendToReview: Boolean(spec.autoSendToReview ?? batchMeta.autoSendToReview),
        remoteOwned: Boolean(spec.remoteOwned ?? batchMeta.remoteOwned),
        createdAt: ts + idx,
        updatedAt: ts + idx
      });
    }

    async function addTasks(msg = {}) {
      await load();
      const ts = now();
      const batchId = msg.batchId || `muses_b_${ts}`;
      const batchMeta = {
        batchId,
        batchName: String(msg.batchName || msg.settings?.batchName || 'Muses').trim() || 'Muses',
        aspect: normalizeAspect(msg.aspect ?? msg.ratio ?? msg.settings?.aspect, DEFAULT_ASPECT),
        duration: normalizeDuration(msg.durationSec ?? msg.duration ?? msg.settings?.duration, DEFAULT_DURATION),
        prompt: String(msg.prompt || '').trim(),
        deliveryMode: msg.deliveryMode || '',
        uploadToDrive: Boolean(msg.uploadToDrive),
        driveFolder: String(msg.driveFolder || '').trim(),
        autoSendToReview: Boolean(msg.autoSendToReview),
        remoteOwned: Boolean(msg.remoteOwned ?? msg.remote)
      };

      const rawSpecs = [];
      if (Array.isArray(msg.items) && msg.items.length) {
        for (const it of msg.items) if (it && typeof it === 'object') rawSpecs.push(it);
      } else if (Array.isArray(msg.products) && msg.products.length) {
        msg.products.forEach((p, pi) => {
          if (!p || typeof p !== 'object') return;
          const pid = `muses_p_${ts}_${pi}`;
          const pname = String(p.name || `任务${pi + 1}`).trim();
          const segs = Array.isArray(p.segments) && p.segments.length ? p.segments : [p];
          segs.forEach((s, si) => {
            rawSpecs.push({
              ...s,
              productId: pid,
              productName: s.name || pname,
              segNo: si + 1,
              segIndex: si + 1
            });
          });
        });
      } else if (Array.isArray(msg.segments) && msg.segments.length) {
        msg.segments.forEach((s, si) => rawSpecs.push({ ...s, segNo: si + 1, segIndex: si + 1 }));
      } else if (msg.prompt) {
        rawSpecs.push({ ...msg });
      }

      if (!rawSpecs.length) throw Error('Muses 任务列表不能为空');

      const created = [];
      for (let i = 0; i < rawSpecs.length; i++) {
        const t = await buildTaskFromSpec(rawSpecs[i], batchMeta, i, ts);
        created.push(t);
      }

      for (const t of created) {
        cancelledTaskIds.delete(t.id);
        removedTaskIds.delete(t.id);
      }
      tasks.push(...created);
      await saveSettings().catch(() => {});
      await saveTasks();
      void pump().catch(() => {});

      return {
        ok: true,
        added: created.length,
        batchId,
        taskIds: created.map(t => t.id),
        tasks: created.map(clonePublicTask)
      };
    }

    async function createTasks(input) {
      if (Array.isArray(input)) return addTasks({ items: input });
      return addTasks(input || {});
    }

    async function getState(opts = {}) {
      await load();
      if (opts && opts.tasksOnly) {
        return {
          running: settings.running !== false,
          tasks: tasks.map(clonePublicTask)
        };
      }
      await syncAccounts({ ...opts, skipReturn: true }).catch(() => {});
      const accs = listAccountsView();
      return {
        running: settings.running !== false,
        tasks: tasks.map(clonePublicTask),
        accounts: accs,
        stats: computeStats(accs)
      };
    }

    async function openAccountTab(rawId, label = '') {
      let cid = String(rawId || '').trim();
      if (cid.startsWith(TASK_PREFIX)) {
        const hit = tasks.find(x => x.id === cid);
        cid = hit?.accountId || '';
      }
      if (!cid) throw Error('找不到对应的 Muses 账号容器');
      await refreshRecycledIds();
      if (recycledIds.has(cid)) throw Error('该 Muses 账号容器已移入回收站');
      clearIdleCloseTimer(cid);
      const acc = accounts[cid];
      const useLabel = label || acc?.label || acc?.name || cid;
      let tabId = null;
      if (typeof museWeb?.openMusesAccountTab === 'function') {
        const r = await museWeb.openMusesAccountTab(cid, useLabel);
        tabId = typeof r === 'object' ? (r?.tabId ?? r?.id ?? null) : r;
      } else if (typeof museWeb?.ensureAccountTab === 'function') {
        const t = await museWeb.ensureAccountTab(cid, useLabel);
        tabId = t?.id ?? t ?? null;
      } else if (api?.tabs?.create) {
        const t = await api.tabs.create({ url: 'https://muse.ai/', cookieStoreId: cid, active: true });
        tabId = t?.id ?? null;
      }
      if (accounts[cid]) {
        accounts[cid].hasTab = true;
        await saveAccounts().catch(() => {});
      }
      return tabId;
    }

    async function dispatch(msg = {}) {
      await load();
      const op = String(msg.op || '').trim();

      if (op === 'state') {
        return getState();
      }

      if (op === 'setRunning') {
        settings.running = !!msg.running;
        if (!settings.running) {
          syncIdleSleep();
        }
        await saveSettings().catch(() => {});
        notify();
        if (settings.running) void pump().catch(() => {});
        return { ok: true, running: settings.running };
      }

      if (op === 'add') {
        return addTasks(msg);
      }

      if (op === 'enableAccount' || op === 'enableAccounts') {
        await syncAccounts().catch(() => {});
        const ids = Array.isArray(msg.ids) && msg.ids.length
          ? msg.ids.map(x => String(x || '').trim()).filter(Boolean)
          : (msg.id || msg.accountId ? [String(msg.id || msg.accountId).trim()] : Object.keys(accounts));
        const enabled = msg.enabled !== false;
        for (const id of ids) {
          if (accounts[id]) accounts[id].enabled = enabled;
        }
        await saveAccounts();
        if (enabled) void pump().catch(() => {});
        return { ok: true, accounts: listAccountsView() };
      }

      if (op === 'clearCooldown') {
        await syncAccounts().catch(() => {});
        const rawScope = String(msg.scope || '').trim().toLowerCase();
        const scope = (rawScope === 'video' || rawScope === 'image') ? rawScope : 'all';
        const ids = Array.isArray(msg.ids) && msg.ids.length
          ? msg.ids.map(x => String(x || '').trim()).filter(Boolean)
          : (msg.id || msg.accountId ? [String(msg.id || msg.accountId).trim()] : Object.keys(accounts));
        const cleared = [];
        const tsNow = now();
        for (const id of ids) {
          try { await museWeb?.clearMusesAccountCooldown?.(id, { scope }); } catch (_) {}
          if (accounts[id]) {
            if (scope !== 'image') {
              accounts[id].cooldownUntil = 0;
              accounts[id].quotaReason = '';
              accounts[id].quotaResetAt = null;
              accounts[id].quotaRecoverEstimatedAt = null;
              accounts[id].quotaResetConfidence = '';
              accounts[id].videoQuota = normalizeQuotaBucket(null, tsNow);
              if (accounts[id].status === 'cooldown' || scope === 'all') {
                accounts[id].status = busyAccounts.has(id) ? 'busy' : 'ready';
              }
            }
            if (scope !== 'video') {
              accounts[id].imageQuota = normalizeQuotaBucket(null, tsNow);
              const stillVideoCooling = Math.max(
                Number(accounts[id].cooldownUntil || 0),
                Number(accounts[id].videoQuota?.cooldownUntil || 0)
              ) > tsNow;
              if (accounts[id].status === 'cooldown' && !stillVideoCooling) {
                accounts[id].status = busyAccounts.has(id) ? 'busy' : 'ready';
              }
            }
            accounts[id].lastError = '';
            cleared.push(id);
          }
        }
        await saveAccounts();
        void pump().catch(() => {});
        return { ok: true, scope, cleared, accounts: listAccountsView() };
      }

      if (op === 'openAccount' || op === 'open' || op === 'show') {
        const tabId = await openAccountTab(msg.accountId || msg.id || msg.account, msg.label || '');
        return { ok: true, tabId };
      }

      if (op === 'closeAccount' || op === 'close') {
        const cid = String(msg.accountId || msg.id || '').trim();
        if (!cid) throw Error('请提供要关闭的 Muses 账号 ID');
        clearIdleCloseTimer(cid);
        await closeAccountTabDirect(cid);
        if (accounts[cid]) {
          accounts[cid].hasTab = false;
          await saveAccounts().catch(() => {});
        }
        return { ok: true, id: cid };
      }

      if (op === 'checkAccounts' || op === 'checkAccount') {
        await syncAccounts().catch(() => {});
        const allIds = Object.keys(accounts);
        const ids = (Array.isArray(msg.ids) && msg.ids.length
          ? msg.ids
          : (msg.id || msg.accountId ? [msg.id || msg.accountId] : allIds))
          .map(x => String(x || '').trim())
          .filter(id => accounts[id]);

        const results = [];
        let readyCount = 0;
        let completedSinceNotify = 0;
        let lastNotifyAt = now();
        const sched = getScheduler();
        let checkCursor = 0;
        const workerCount = Math.min(CHECK_ACCOUNTS_CONCURRENCY, Math.max(1, ids.length));
        await Promise.all(Array.from({ length: workerCount }, async () => {
          while (checkCursor < ids.length) {
            const id = ids[checkCursor++];
            const acc = accounts[id];
            if (!acc || acc.unlinked) continue;
            let chkLease = null;
            let chkLeaseHb = null;
            if (sched && (typeof sched.acquire === 'function' || typeof sched.tryAcquire === 'function')) {
              const req = {
                platformId: 'muses',
                containerId: id,
                emailKey: resolveEmailKey(acc),
                taskId: `muses_chk_${id}`,
                kind: 'check'
              };
              const acq = typeof sched.acquire === 'function'
                ? await sched.acquire(req)
                : sched.tryAcquire(req);
              if (!acq || !acq.ok) {
                results.push({ ...acc, error: (acq && acq.reason) || 'container_busy' });
                continue;
              }
              chkLease = acq.lease;
              if (chkLease?.leaseId && typeof sched.renew === 'function') {
                chkLeaseHb = setInterval(() => {
                  try { sched.renew(chkLease.leaseId); } catch (_) {}
                }, 45_000);
                chkLeaseHb?.unref?.();
              }
            }
            try {
              const chk = typeof museWeb?.checkMusesAccountLogin === 'function'
                ? await museWeb.checkMusesAccountLogin(id, acc.label || acc.name || id)
                : { ok: true, status: 'ready' };
              const checkedNow = now();
              const nextStatus = String(chk?.status || (chk?.loggedIn === false ? 'auth_required' : (chk?.ok !== false ? 'ready' : 'auth_required')));
              const loginConfirmed = nextStatus === 'ready' || (chk?.loggedIn === true && nextStatus !== 'region_blocked');
              const videoCdUntil = Math.max(
                Number(acc.cooldownUntil || 0),
                Number(acc.videoQuota?.cooldownUntil || 0)
              );
              const activeVideoCooldown = videoCdUntil > checkedNow;
              if (chk?.email) acc.email = chk.email;
              acc.lastCheckedAt = checkedNow;
              if (loginConfirmed) {
                acc.everLoggedIn = true;
                acc.lastError = '';
                if (activeVideoCooldown) {
                  acc.status = busyAccounts.has(id) ? 'busy' : 'cooldown';
                  acc.cooldownUntil = videoCdUntil;
                } else {
                  acc.status = busyAccounts.has(id) ? 'busy' : 'ready';
                  acc.cooldownUntil = 0;
                  acc.quotaReason = '';
                  acc.quotaResetAt = null;
                  acc.quotaRecoverEstimatedAt = null;
                  acc.quotaResetConfidence = '';
                  if (acc.videoQuota && Number(acc.videoQuota.cooldownUntil || 0) <= checkedNow) {
                    acc.videoQuota = normalizeQuotaBucket(null, checkedNow);
                  }
                  readyCount++;
                }
                if (acc.imageQuota && Number(acc.imageQuota.cooldownUntil || 0) <= checkedNow) {
                  acc.imageQuota = normalizeQuotaBucket(null, checkedNow);
                }
              } else {
                acc.status = busyAccounts.has(id) ? 'busy' : nextStatus;
                acc.lastError = String(chk?.error || chk?.lastError || '');
              }
              results.push({ ...acc });
            } catch (err) {
              acc.lastCheckedAt = now();
              acc.lastError = String(err?.message || err);
              results.push({ ...acc, error: acc.lastError });
            } finally {
              if (chkLeaseHb) clearInterval(chkLeaseHb);
              if (chkLease && sched && typeof sched.release === 'function') {
                sched.release(chkLease.leaseId);
              }
              completedSinceNotify++;
              if (ids.length > 1 && (completedSinceNotify >= 3 || (now() - lastNotifyAt) >= 400)) {
                completedSinceNotify = 0;
                lastNotifyAt = now();
                notify('accounts');
              }
            }
          }
        }));
        await saveAccounts();
        if (readyCount > 0) void pump().catch(() => {});
        return { ok: true, results, accounts: listAccountsView() };
      }

      if (op === 'clearDone') {
        const targets = tasks.filter(t => t.status === 'done' || t.status === 'completed');
        if (!targets.length) return { ok: true, deleted: 0 };
        const delSet = new Set(targets.map(t => t.id));
        for (const id of delSet) removedTaskIds.add(id);
        tasks = tasks.filter(t => !delSet.has(t.id));
        await cleanupTaskImages(targets);
        await saveTasks();
        return { ok: true, deleted: delSet.size };
      }

      if (op === 'clearAll') {
        if (!msg.force) {
          const busy = tasks.filter(t => ACTIVE_STATUSES.has(t.status));
          if (busy.length) throw Error(`有 ${busy.length} 条 Muses 任务正在执行，请先取消或使用 force=true 清空`);
        }
        const targets = tasks.slice();
        if (!targets.length) return { ok: true, deleted: 0 };
        for (const t of targets) {
          cancelledTaskIds.add(t.id);
          removedTaskIds.add(t.id);
          if (t.downloadId != null) void api?.downloads?.cancel?.(t.downloadId).catch?.(() => {});
          if (t.accountId) busyAccounts.delete(t.accountId);
          runningTaskIds.delete(t.id);
          downloadingTaskIds.delete(t.id);
        }
        tasks = [];
        await cleanupTaskImages(targets);
        await saveTasks();
        return { ok: true, deleted: targets.length };
      }

      if (op === 'retryProduct' || op === 'retryBatch') {
        const pid = String(msg.productId || msg.batchId || '').trim();
        const matched = tasks.filter(t => (t.productId === pid || t.batchId === pid || t.id === pid) && ['failed', 'needs_review', 'unknown', 'crash_uncertain'].includes(t.status));
        for (const t of matched) {
          await dispatch({ op: 'retry', id: t.id, force: !!msg.force });
        }
        return { ok: true, retried: matched.length };
      }

      const targetId = String(msg.id || msg.of || '').trim();
      const task = tasks.find(t => t.id === targetId);
      if (!task) throw Error('找不到该 Muses 任务');

      if (op === 'redownload') {
        const directUrl = String(task.videoUrl || task.cloudVideoUrl || '').trim();
        if (!/^https?:\/\//i.test(directUrl)) {
          throw Error('该任务没有可重新下载的成片链接，请点重试重新生成');
        }
        if (ACTIVE_STATUSES.has(task.status) || downloadingTaskIds.has(task.id)) {
          throw Error('任务正在处理或下载中');
        }
        cancelledTaskIds.delete(task.id);
        downloadingTaskIds.add(task.id);
        task.status = 'downloading';
        task.error = '';
        task.errorCode = '';
        task.stage = '重新下载成片…';
        task.note = task.stage;
        task.updatedAt = now();
        await saveTasks();
        (async () => {
          try {
            const filename = buildLocalFilename(task);
            const localPath = await downloadFromFilesUrl(task, directUrl, filename);
            if (isTaskCancelled(task)) return;
            task.file = localPath || filename;
            task.filePath = task.file;
            task.cloudOnly = false;
            task.status = 'done';
            task.stage = '';
            task.note = '已完成';
            task.doneAt = now();
            task.completedAt = task.doneAt;
            task.updatedAt = task.doneAt;
            await saveTasks();
          } catch (dlErr) {
            if (!isTaskCancelled(task)) {
              task.status = 'failed';
              task.error = String(dlErr?.message || dlErr);
              task.errorCode = String(dlErr?.code || 'download_failed');
              task.stage = '';
              task.note = task.error;
              task.updatedAt = now();
              await saveTasks();
            }
          } finally {
            downloadingTaskIds.delete(task.id);
          }
        })();
        return { ok: true, id: task.id, redownload: true };
      }

      if (op === 'dropImagesAndRetry') {
        if (ACTIVE_STATUSES.has(task.status) || runningTaskIds.has(task.id) || downloadingTaskIds.has(task.id)) {
          throw Error('任务正在执行中，无法去图重投');
        }
        cancelledTaskIds.delete(task.id);
        task.imageId = '';
        task.imageIds = [];
        task.images = [];
        task.refImages = [];
        task.firstFrame = null;
        task.lastFrame = null;
        task.imageName = '';
        task.policy = false;
        task.policyBlocked = false;
        task.policyKind = '';
        task.policyBadge = '';
        task.remediationHint = '';
        task.status = 'queued';
        task.error = '';
        task.errorCode = '';
        task.cloudError = '';
        task.cloudPendingRetry = false;
        task.submittedAt = 0;
        task.remoteId = '';
        task.resumeDeliveryUrl = '';
        task.resumeRemoteId = '';
        task.stage = '去图重投排队中';
        task.note = '去图重投排队中';
        task.accountId = '';
        task.accountName = '';
        task.accountLabel = '';
        task.triedAccounts = [];
        task.waitUntil = 0;
        task.updatedAt = now();
        await saveTasks();
        void pump().catch(() => {});
        return { ok: true, id: task.id };
      }

      if (op === 'setPrompt' || op === 'updateTask') {
        if (ACTIVE_STATUSES.has(task.status) || runningTaskIds.has(task.id) || downloadingTaskIds.has(task.id)) {
          throw Error('任务正在执行中，无法编辑');
        }
        if (msg.prompt !== undefined) {
          const nextPrompt = String(msg.prompt || '').trim();
          if (!nextPrompt) throw Error('提示词不能为空');
          task.prompt = nextPrompt;
          task.originalPrompt = nextPrompt;
          task.promptEdited = (task.promptEdited || 0) + 1;
        }
        if (msg.dropImages === true) {
          task.imageId = '';
          task.imageIds = [];
          task.images = [];
          task.refImages = [];
          task.firstFrame = null;
          task.lastFrame = null;
          task.imageName = '';
        }
        const shouldRequeue = Boolean(msg.retry || msg.requeue || msg.dropImages === true);
        if (shouldRequeue) {
          cancelledTaskIds.delete(task.id);
          task.policy = false;
          task.policyBlocked = false;
          task.policyKind = '';
          task.policyBadge = '';
          task.remediationHint = '';
          task.status = 'queued';
          task.error = '';
          task.errorCode = '';
          task.cloudError = '';
          task.cloudPendingRetry = false;
          task.submittedAt = 0;
          task.remoteId = '';
          task.resumeDeliveryUrl = '';
          task.resumeRemoteId = '';
          task.stage = msg.dropImages === true ? '去图重投排队中' : '排队中';
          task.note = task.stage;
          task.accountId = '';
          task.accountName = '';
          task.accountLabel = '';
          task.triedAccounts = [];
          task.waitUntil = 0;
        }
        task.updatedAt = now();
        await saveTasks();
        if (shouldRequeue) void pump().catch(() => {});
        return { ok: true, id: task.id };
      }

      if (op === 'retry') {
        if (ACTIVE_STATUSES.has(task.status) && !msg.force) {
          throw Error('任务正在执行中，无法重试');
        }
        if (msg.dropImages === true) {
          return dispatch({ op: 'dropImagesAndRetry', id: task.id });
        }
        // 已生成出片但下载中断/超时的任务：非强制重做时直接原地重新下载，不重新生成、不扣额度！
        const hasGeneratedUrl = /^https?:\/\//i.test(String(task.videoUrl || task.cloudVideoUrl || '').trim());
        const isDlErr = task.errorCode === 'download_failed' || task.errorCode === 'download_timeout'
          || /视频下载中断|下载超时|NETWORK_FAILED|download_failed/i.test(String(task.error || ''));
        if (!msg.force && hasGeneratedUrl && isDlErr) {
          return dispatch({ op: 'redownload', id: task.id });
        }
        cancelledTaskIds.delete(task.id);
        task.policy = false;
        task.policyBlocked = false;
        task.policyKind = '';
        task.policyBadge = '';
        task.remediationHint = '';
        task.status = 'queued';
        task.error = '';
        task.errorCode = '';
        task.cloudError = '';
        task.cloudPendingRetry = false;
        task.submittedAt = 0;
        task.remoteId = '';
        task.resumeDeliveryUrl = '';
        task.resumeRemoteId = '';
        task.stage = '排队中';
        task.note = '排队中';
        task.accountId = '';
        task.accountName = '';
        task.accountLabel = '';
        task.triedAccounts = [];
        task.waitUntil = 0;
        task.updatedAt = now();
        await saveTasks();
        void pump().catch(() => {});
        return { ok: true, id: task.id };
      }

      if (op === 'cancel') {
        if (TERMINAL_STATUSES.has(task.status)) return { ok: true, id: task.id, skipped: true };
        cancelledTaskIds.add(task.id);
        if (task.downloadId != null) void api?.downloads?.cancel?.(task.downloadId).catch?.(() => {});
        const isActiveInFlight = runningTaskIds.has(task.id) || downloadingTaskIds.has(task.id);
        if (task.accountId) {
          void museWeb?.stopAccountGeneration?.(task.accountId).catch?.(() => {});
        }
        task.status = 'failed';
        task.error = '已取消';
        task.errorCode = 'cancelled';
        task.stage = '';
        task.note = '已取消';
        task.updatedAt = now();
        if (!isActiveInFlight) {
          if (task.accountId) {
            busyAccounts.delete(task.accountId);
            if (accounts[task.accountId]) {
              accounts[task.accountId].busy = false;
              if (accounts[task.accountId].status === 'busy') {
                const prev = accounts[task.accountId]._prevStatus;
                const hasAuthHistory = Boolean(accounts[task.accountId].everLoggedIn || accounts[task.accountId].loggedIn || Number(accounts[task.accountId].lastOkAt || 0) > 0 || Number(accounts[task.accountId].lastUsedAt || 0) > 0);
                accounts[task.accountId].status = (prev && prev !== 'busy') ? prev : (hasAuthHistory ? 'ready' : 'unknown');
              }
              delete accounts[task.accountId]._prevStatus;
            }
            scheduleIdleTabClose(task.accountId);
          }
          await saveAccounts().catch(() => {});
        }
        await saveTasks();
        if (!isActiveInFlight) void pump().catch(() => {});
        return { ok: true, id: task.id };
      }

      if (op === 'remove' || op === 'delete') {
        if (ACTIVE_STATUSES.has(task.status) || runningTaskIds.has(task.id)) {
          if (!msg.force) throw Error('任务正在处理，不能删除');
          cancelledTaskIds.add(task.id);
          if (task.downloadId != null) void api?.downloads?.cancel?.(task.downloadId).catch?.(() => {});
          if (!runningTaskIds.has(task.id)) {
            if (task.accountId) busyAccounts.delete(task.accountId);
            downloadingTaskIds.delete(task.id);
          }
        }
        removedTaskIds.add(task.id);
        tasks = tasks.filter(t => t.id !== task.id);
        await cleanupTaskImages([task]);
        await saveTasks();
        return { ok: true, id: task.id, deleted: 1 };
      }

      if (op === 'redo') {
        const nextPrompt = msg.prompt != null ? String(msg.prompt).trim() : '';
        if (nextPrompt || msg.create === true || msg.submit === true) {
          const ts = now();
          const newTask = await buildTaskFromSpec({
            batchId: task.batchId,
            batchName: task.batchName,
            productId: task.productId,
            productName: task.productName,
            name: task.name,
            segNo: task.segNo,
            segIndex: task.segIndex,
            version: (Number(task.version || 1) + 1),
            prompt: nextPrompt || task.prompt,
            aspect: msg.aspect || task.aspect,
            durationSec: msg.durationSec ?? msg.duration ?? task.duration,
            images: Array.isArray(msg.images) && msg.images.length ? msg.images : task.images,
            audios: Array.isArray(msg.audios) && msg.audios.length ? msg.audios : task.audios,
            deliveryMode: msg.deliveryMode || task.deliveryMode,
            uploadToDrive: msg.uploadToDrive ?? task.uploadToDrive,
            driveFolder: msg.driveFolder || task.driveFolder,
            autoSendToReview: msg.autoSendToReview ?? task.autoSendToReview,
            remoteOwned: msg.remoteOwned ?? task.remoteOwned
          }, {
            batchId: task.batchId || `muses_b_${ts}`,
            batchName: task.batchName || 'Muses',
            aspect: task.aspect || DEFAULT_ASPECT,
            duration: task.duration || DEFAULT_DURATION,
            prompt: task.prompt
          }, 0, ts);
          tasks.push(newTask);
          await saveSettings().catch(() => {});
          await saveTasks();
          void pump().catch(() => {});
          return { ok: true, added: 1, taskIds: [newTask.id], task: clonePublicTask(newTask) };
        }

        const assets = [];
        const imgs = Array.isArray(task.images) ? task.images : [];
        for (let i = 0; i < imgs.length; i++) {
          const imgId = imgs[i]?.id || task.imageIds?.[i];
          if (!imgId || !DB?.getImage) continue;
          const r = await DB.getImage(imgId).catch(() => null);
          if (r?.blob) {
            assets.push({
              slot: i,
              imageId: imgId,
              name: r.name || imgs[i]?.name || `图${i + 1}.png`,
              type: r.type || r.blob.type || imgs[i]?.type || '',
              blob: r.blob
            });
          }
        }
        const audioAssets = [];
        const auds = Array.isArray(task.audios) ? task.audios : [];
        for (let i = 0; i < auds.length; i++) {
          const audId = auds[i]?.id || task.audioIds?.[i];
          if (!audId || !DB?.getImage) continue;
          const r = await DB.getImage(audId).catch(() => null);
          if (r?.blob) {
            audioAssets.push({
              slot: i,
              audioId: audId,
              name: r.name || auds[i]?.name || `音频${i + 1}.mp3`,
              type: r.type || r.blob.type || auds[i]?.type || '',
              size: Number(r.blob.size || 0),
              blob: r.blob
            });
          }
        }
        return {
          ok: true,
          platform: PLATFORM,
          task: clonePublicTask(task),
          draft: {
            name: task.name || task.productName || '',
            productName: task.productName || task.name || '',
            duration: task.duration || DEFAULT_DURATION,
            aspect: task.aspect || DEFAULT_ASPECT,
            prompt: task.prompt || '',
            images: imgs.map(im => ({ ...im })),
            audios: auds.map(a => ({ ...a }))
          },
          prompt: task.prompt || '',
          assets,
          audioAssets
        };
      }

      throw Error('未知的 Muses 任务操作：' + op);
    }

    let prefsSyncTimer = null;
    const onPrefsStorageChanged = (changes, area) => {
      if ((!area || area === 'local') && changes && changes.bam_rebuild_prefs) {
        if (prefsSyncTimer) clearTimeout(prefsSyncTimer);
        prefsSyncTimer = setTimeout(async () => {
          prefsSyncTimer = null;
          try {
            await load();
            await syncAccounts();
            if (lastSyncDirty) notify('accounts');
          } catch (_) {}
        }, 120);
        prefsSyncTimer?.unref?.();
      }
    };

    function registerCoordinator() {
      const coord = root.BAMContainerCoordinator || (typeof globalThis !== 'undefined' ? globalThis.BAMContainerCoordinator : null);
      coord?.registerProvider?.('muses', () => {
        const emailsById = {};
        for (const id in accounts) {
          const em = accounts[id]?.email;
          if (em) emailsById[id] = em;
        }
        return {
          busyIds: [...busyAccounts],
          emailsById
        };
      });
    }

    function connect() {
      registerCoordinator();
      const sched = getScheduler();
      if (!wakeRegistered && sched && typeof sched.registerWake === 'function') {
        const unsub = sched.registerWake('muses', () => { void pump().catch(() => {}); });
        wakeUnsub = typeof unsub === 'function' ? unsub : null;
        wakeRegistered = true;
      }
      // Idle Zero-Timer Sleep: no unconditional 5s setInterval when idle;
      // pump() uses one-shot setTimeout (scheduleWaitWakeup) for earliest cooldown/wait expiry.
      try {
        if (api?.storage?.onChanged?.addListener) {
          api.storage.onChanged.removeListener?.(onPrefsStorageChanged);
          api.storage.onChanged.addListener(onPrefsStorageChanged);
        }
      } catch (_) {}
      void pump().catch(() => {});
    }

    function disconnect() {
      const coord = root.BAMContainerCoordinator || (typeof globalThis !== 'undefined' ? globalThis.BAMContainerCoordinator : null);
      coord?.unregisterProvider?.('muses');
      const sched = getScheduler();
      if (wakeRegistered) {
        try {
          if (typeof wakeUnsub === 'function') wakeUnsub();
          else sched?.unregisterWake?.('muses');
        } catch (_) {}
        wakeUnsub = null;
        wakeRegistered = false;
      }
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (saveTasksTimer) {
        clearTimeout(saveTasksTimer);
        saveTasksTimer = null;
      }
      if (prefsSyncTimer) {
        clearTimeout(prefsSyncTimer);
        prefsSyncTimer = null;
      }
      try { api?.storage?.onChanged?.removeListener?.(onPrefsStorageChanged); } catch (_) {}
      clearWaitWakeup();
      for (const tm of idleCloseTimers.values()) clearTimeout(tm);
      idleCloseTimers.clear();
    }

    registerCoordinator();

    return {
      ready: load,
      dispatch,
      getState,
      createTasks,
      activeCount,
      pump,
      connect,
      disconnect
    };
  }

  root.BAMMusesTasks = { createMusesTasks };
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
