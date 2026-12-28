(function (root) {
  'use strict';

  const TASKS_KEY = 'bam_heygen_tasks_v1';
  const ACCOUNTS_KEY = 'bam_heygen_accounts_v1';
  const ACCOUNT_ARCHIVE_KEY = 'bam_heygen_account_meta_v1';
  const SETTINGS_KEY = 'bam_heygen_settings_v1';
  const REBUILD_PREFS_KEY = 'bam_rebuild_prefs';

  const DEFAULT_QUOTA_LIMIT = 3;
  const MAX_AUDIO_DURATION_SEC = 60.05;
  const MAX_FAILOVER_ACCOUNTS = 4;
  const PROBE_INTERVAL_MS = 24 * 3600 * 1000;
  const KEEPALIVE_TICK_MS = 30 * 60 * 1000;
  const KEEPALIVE_GAP_MS = 15 * 1000;
  const RELOGIN_COOLDOWN_MS = 6 * 3600 * 1000;
  const ACCOUNT_COOLDOWN_MS = 10 * 60 * 1000;
  const NETWORK_ERROR_COOLDOWN_MS = 2 * 60 * 1000;
  const BG_AUTO_RELOGIN_CAP = 1;
  const MAX_TASKS_STORED = 500;
  const SAVE_THROTTLE_MS = 500;
  const MIN_VALID_VIDEO_BYTES = 1024;
  const CLOUD_RETRY_BASE_MS = 15 * 1000;
  const CLOUD_RETRY_MAX_TRIES = 5;

  function toUint8Array(val) {
    if (!val) return null;
    if (val instanceof Uint8Array) return val;
    if (ArrayBuffer.isView(val)) return new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
    if (val instanceof ArrayBuffer) return new Uint8Array(val);
    return null;
  }

  function hasValidVideoHeader(u8) {
    if (!u8 || u8.byteLength < 12) return false;
    // MP4 / MOV ISO-BMFF boxes: ftyp, moov, mdat, free, wide, skip
    const box = String.fromCharCode(u8[4], u8[5], u8[6], u8[7]);
    if (box === 'ftyp' || box === 'moov' || box === 'mdat' || box === 'free' || box === 'wide' || box === 'skip') {
      return true;
    }
    // WebM / Matroska EBML header
    if (u8[0] === 0x1a && u8[1] === 0x45 && u8[2] === 0xdf && u8[3] === 0xa3) return true;
    // RIFF / AVI
    if (u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46) return true;
    // Ogg
    if (u8[0] === 0x4f && u8[1] === 0x67 && u8[2] === 0x67 && u8[3] === 0x53) return true;
    return false;
  }

  function assertValidVideoBytes(rawBytes) {
    const u8 = toUint8Array(rawBytes);
    if (!u8 || u8.byteLength === 0) {
      throw Object.assign(new Error('视频数据为空 (0 B)'), { code: 'invalid_media', retryable: false });
    }
    if (!hasValidVideoHeader(u8)) {
      throw Object.assign(new Error('视频文件头无效或已损坏'), { code: 'invalid_media', retryable: false });
    }
    if (u8.byteLength < MIN_VALID_VIDEO_BYTES) {
      throw Object.assign(new Error(`视频文件过小 (${u8.byteLength} B < ${MIN_VALID_VIDEO_BYTES} B)`), { code: 'invalid_media', retryable: false });
    }
    return u8;
  }

  function isEmptyMediaInput(input) {
    if (!input) return true;
    if (typeof input === 'string') {
      const s = input.trim();
      if (!s) return true;
      const m = s.match(/^data:[^;,]*;base64,(.*)$/i);
      if (m && !m[1].trim()) return true;
      return false;
    }
    if (typeof Blob !== 'undefined' && input instanceof Blob) return input.size === 0;
    if (ArrayBuffer.isView(input)) return input.byteLength === 0;
    if (input instanceof ArrayBuffer) return input.byteLength === 0;
    if (typeof input === 'object') {
      if (typeof input.size === 'number' && input.size === 0) return true;
      if (input.blob && typeof input.blob.size === 'number' && input.blob.size === 0) return true;
      if (input.bytes && input.bytes.byteLength === 0) return true;
      if (typeof input.dataUrl === 'string') return isEmptyMediaInput(input.dataUrl);
      if (typeof input.base64 === 'string' && !input.base64.trim()) return true;
    }
    return false;
  }

  function utcMonthKey(ts) {
    const d = new Date(ts);
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    return `${d.getUTCFullYear()}-${m}`;
  }

  function nextUtcMonthStart(ts) {
    const d = new Date(ts);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 0, 0, 0);
  }

  function sanitizeTaskForStorage(t) {
    const copy = Object.assign({}, t);
    delete copy.imageDataUrl;
    delete copy.imageBase64;
    delete copy.imageBlob;
    delete copy.audioDataUrl;
    delete copy.audioBase64;
    delete copy.audioBlob;
    return copy;
  }

  function createHeyGenTasks(apiOrDeps, maybeDeps) {
    let api = null;
    let opts = {};
    if (maybeDeps !== undefined) {
      api = apiOrDeps || null;
      opts = maybeDeps || {};
    } else if (
      apiOrDeps &&
      typeof apiOrDeps === 'object' &&
      (apiOrDeps.storage || apiOrDeps.tabs || apiOrDeps.runtime || apiOrDeps.contextualIdentities)
    ) {
      api = apiOrDeps;
      opts = {};
    } else {
      opts = apiOrDeps || {};
    }
    const browserApi = api || opts.api || (typeof browser !== 'undefined' ? browser : null);
    const heygenWeb = opts.heygenWeb || root.BAMHeyGenWeb;
    const db = opts.db || root.DB;
    const sharedPool = opts.sharedPool || root.BAMSharedPool;
    const cloudDeliver = opts.cloudDeliver || null;
    const log = typeof opts.log === 'function' ? opts.log : function () {};
    const now = typeof opts.now === 'function' ? opts.now : function () { return Date.now(); };
    const globalCap = typeof opts.globalCap === 'function' ? opts.globalCap : function () { return 4; };
    const getDefaultDeliveryMode = typeof opts.getDefaultDeliveryMode === 'function'
      ? opts.getDefaultDeliveryMode
      : function () { return 'local'; };
    const isDriveAutoUpload = typeof opts.isDriveAutoUpload === 'function'
      ? opts.isDriveAutoUpload
      : function () { return false; };

    let tasks = [];
    let accounts = [];
    const accountArchive = new Map();
    let settings = { running: true, keepAliveEnabled: true, keepAliveIntervalDays: 14 };

    const activeTasks = new Set();
    const generatingTasks = new Set();
    const activeAccounts = new Set();
    const cancelledTasks = new Set();
    const reloginQueue = [];
    const bgReloginQueue = [];
    const reloginActiveIds = new Set();
    const bgReloginActiveIds = new Set();
    const manualReloginIds = new Set();
    const checkingActiveIds = new Set();
    const cloudRetryMap = new Map(); // taskId -> { tries, nextAt }
    let reloginStopRequested = false;
    let keepAliveTimer = null;
    let pumpTimer = null;
    let cooldownTimer = null;
    let cloudRetryTimer = null;
    let saveTasksTimer = null;
    let saveTasksPendingPromise = null;
    let saveTasksPendingResolvers = [];
    let lastTasksSaveAt = 0;
    let prefsSyncTimer = null;
    let lastKeepAliveCallAt = 0;
    let initialized = false;
    let initPromise = null;
    let registeredWithScheduler = false;
    const bgAutoReloginCap = BG_AUTO_RELOGIN_CAP;

    const getScheduler = () => opts.globalScheduler || root.BAMGlobalScheduler || null;

    async function acquireSchedulerLease(req, acqOpts = {}) {
      const sched = getScheduler();
      if (!sched) return { ok: true, lease: null, sched: null };
      if (typeof sched.acquire === 'function') {
        const acq = await sched.acquire(req, acqOpts);
        if (!acq || !acq.ok) return { ok: false, reason: (acq && acq.reason) || 'busy', acq, sched };
        return { ok: true, lease: acq.lease || null, sched };
      }
      if (typeof sched.tryAcquire === 'function') {
        const acq = sched.tryAcquire(req);
        if (!acq || !acq.ok) return { ok: false, reason: (acq && acq.reason) || 'busy', acq, sched };
        return { ok: true, lease: acq.lease || null, sched };
      }
      return { ok: true, lease: null, sched };
    }

    function formatBusyReason(acq) {
      const reason = (acq && acq.reason) || 'container_busy';
      const holderPid = acq && acq.acq && acq.acq.holder && acq.acq.holder.platformId;
      if ((reason === 'container_busy' || reason === 'email_busy') && holderPid) {
        return `容器正在 ${holderPid} 运行中，请稍后`;
      }
      if (reason === 'container_busy' || reason === 'email_busy') {
        return '容器正在其他任务运行中，请稍后';
      }
      return reason;
    }

    function findActiveHolder(cid, emailKey = '') {
      const sched = getScheduler();
      if (!sched || typeof sched.getDiagnostics !== 'function') return null;
      try {
        const diag = sched.getDiagnostics();
        const list = Array.isArray(diag && diag.leases) ? diag.leases : [];
        return list.find(l => l && (
          (cid && l.containerId === cid)
          || (emailKey && l.emailKey && l.emailKey === emailKey)
        )) || null;
      } catch (_) {
        return null;
      }
    }

    function notifyChanged(scope = 'all') {
      try {
        browserApi?.runtime?.sendMessage?.({ event: 'bam.state.dirty', scope, platform: 'heygen' })?.catch?.(() => {});
        browserApi?.runtime?.sendMessage?.({ event: 'bam.heygen.changed', scope })?.catch?.(() => {});
      } catch (_) {}
    }

    function resolveEmailKey(acc) {
      const cid = acc && acc.id;
      if (!cid) return '';
      const coord = root.BAMContainerCoordinator;
      const known = coord && typeof coord.getKnownEmail === 'function' ? coord.getKnownEmail(cid) : '';
      return known || (acc && acc.email) || '';
    }

    const globalBusy = typeof opts.globalBusy === 'function'
      ? opts.globalBusy
      : function () {
          const sched = getScheduler();
          if (sched && typeof sched.getGlobalBusyCount === 'function') {
            return Number(sched.getGlobalBusyCount() || 0);
          }
          return generatingTasks.size;
        };

    root.BAMHeyGenActiveCount = 0;
    const coord = root.BAMContainerCoordinator || (typeof globalThis !== 'undefined' ? globalThis.BAMContainerCoordinator : null);
    coord?.registerProvider?.('heygen', () => ({
      busyIds: [...activeAccounts],
      emailsById: Object.fromEntries(
        accounts.filter(a => a && a.id && a.email).map(a => [a.id, a.email])
      )
    }));

    function syncActiveCount() {
      root.BAMHeyGenActiveCount = activeTasks.size;
    }

    function storageGet(keys) {
      if (browserApi && browserApi.storage && browserApi.storage.local) {
        return browserApi.storage.local.get(keys);
      }
      return Promise.resolve({});
    }

    function storageSet(obj) {
      if (browserApi && browserApi.storage && browserApi.storage.local) {
        return browserApi.storage.local.set(obj);
      }
      return Promise.resolve();
    }

    function pruneTasksIfNeeded() {
      if (tasks.length <= MAX_TASKS_STORED) return;
      const terminalSet = new Set(['done', 'completed', 'failed', 'cancelled']);
      const activeList = [];
      const terminalList = [];
      for (const t of tasks) {
        if (t && !terminalSet.has(t.status)) activeList.push(t);
        else if (t) terminalList.push(t);
      }
      const keepTerminal = Math.max(0, MAX_TASKS_STORED - activeList.length);
      const dropped = keepTerminal < terminalList.length
        ? terminalList.slice(0, terminalList.length - keepTerminal)
        : [];
      const keptTerminal = keepTerminal > 0 ? terminalList.slice(-keepTerminal) : [];
      tasks = [...activeList, ...keptTerminal];
      for (const old of dropped) {
        void removeTaskAssets(old).catch(function () {});
      }
    }

    async function flushSaveTasksNow() {
      if (saveTasksTimer) {
        clearTimeout(saveTasksTimer);
        saveTasksTimer = null;
      }
      pruneTasksIfNeeded();
      lastTasksSaveAt = Date.now();
      await storageSet({ [TASKS_KEY]: tasks.map(sanitizeTaskForStorage) });
      notifyChanged('tasks');
      const resolvers = saveTasksPendingResolvers.splice(0);
      saveTasksPendingPromise = null;
      for (const r of resolvers) {
        try { r(); } catch (_) {}
      }
    }

    async function saveTasks(saveOpts = null) {
      const throttled = Boolean(saveOpts && saveOpts.throttled);
      if (!throttled) {
        return flushSaveTasksNow();
      }
      const elapsed = Date.now() - lastTasksSaveAt;
      if (elapsed >= SAVE_THROTTLE_MS && !saveTasksTimer) {
        return flushSaveTasksNow();
      }
      if (!saveTasksPendingPromise) {
        saveTasksPendingPromise = new Promise(resolve => {
          saveTasksPendingResolvers.push(resolve);
        });
      }
      if (!saveTasksTimer) {
        const waitMs = Math.max(20, SAVE_THROTTLE_MS - Math.max(0, elapsed));
        saveTasksTimer = setTimeout(() => {
          saveTasksTimer = null;
          void flushSaveTasksNow().catch(function () {});
        }, waitMs);
        if (saveTasksTimer && typeof saveTasksTimer.unref === 'function') saveTasksTimer.unref();
      }
      return saveTasksPendingPromise;
    }

    function sanitizeAccountForStorage(a) {
      if (!a || typeof a !== 'object') return a;
      if (a.status !== 'busy') return Object.assign({}, a);
      const rem = typeof a.quotaRemaining === 'number' ? a.quotaRemaining : Math.max(0, Number(a.quotaLimit || DEFAULT_QUOTA_LIMIT) - Number(a.quotaUsed || 0));
      return Object.assign({}, a, { status: rem <= 0 ? 'quota_exhausted' : 'ready' });
    }

    async function saveAccounts() {
      const persisted = accounts.map(sanitizeAccountForStorage);
      for (const a of persisted) {
        if (a && a.id) accountArchive.set(a.id, Object.assign({}, a));
      }
      const archiveObj = {};
      for (const [id, rec] of accountArchive.entries()) {
        if (id && rec) archiveObj[id] = sanitizeAccountForStorage(rec);
      }
      await storageSet({
        [ACCOUNTS_KEY]: persisted,
        [ACCOUNT_ARCHIVE_KEY]: archiveObj
      });
      notifyChanged('accounts');
    }

    async function saveSettings() {
      await storageSet({ [SETTINGS_KEY]: settings });
      notifyChanged('all');
    }

    function makeAccountRecord(id, name, label, prev) {
      const t = now();
      const base = prev ? Object.assign({}, prev) : {};
      const qLim = typeof base.quotaLimit === 'number' ? base.quotaLimit : DEFAULT_QUOTA_LIMIT;
      const qUsed = typeof base.quotaUsed === 'number' ? base.quotaUsed : 0;
      const qRem = typeof base.quotaRemaining === 'number' ? base.quotaRemaining : Math.max(0, qLim - qUsed);
      const rawStatus = base.status || 'unknown';
      const healedStatus = (rawStatus === 'busy' && !activeAccounts.has(id))
        ? (qRem <= 0 ? 'quota_exhausted' : 'ready')
        : rawStatus;
      return {
        id,
        name: name || base.name || id,
        label: label || base.label || name || id,
        email: base.email || '',
        groupName: 'HeyGen',
        enabled: base.enabled !== false,
        status: healedStatus,
        quotaMonth: base.quotaMonth || utcMonthKey(t),
        quotaLimit: qLim,
        quotaUsed: qUsed,
        quotaRemaining: qRem,
        quotaResetAt: base.quotaResetAt || nextUtcMonthStart(t),
        nextProbeAt: base.nextProbeAt || 0,
        quotaSource: base.quotaSource || 'local',
        photoAvatarGroupId: base.photoAvatarGroupId || '',
        photoAvatarSlotsRemain: typeof base.photoAvatarSlotsRemain === 'number' ? base.photoAvatarSlotsRemain : 3,
        onboardingDone: !!base.onboardingDone,
        loginType: base.loginType || 'unknown',
        everLoggedIn: typeof base.everLoggedIn === 'boolean'
          ? base.everLoggedIn
          : Boolean(base.lastOkAt > 0 || rawStatus === 'ready' || rawStatus === 'quota_exhausted' || base.email),
        lastKeepAliveAt: base.lastKeepAliveAt || 0,
        reloginFailCount: base.reloginFailCount || 0,
        reloginCooldownUntil: base.reloginCooldownUntil || 0,
        cooldownUntil: base.cooldownUntil || 0,
        lastUsedAt: base.lastUsedAt || 0,
        lastOkAt: base.lastOkAt || 0,
        lastCheckedAt: base.lastCheckedAt || 0,
        lastError: base.lastError || '',
        failReason: base.failReason || base.lastError || ''
      };
    }

    function expireCooldownIfDue(acc, t) {
      if (acc && acc.status === 'cooldown' && (!acc.cooldownUntil || Number(acc.cooldownUntil) <= t)) {
        acc.status = (acc.quotaRemaining || 0) <= 0 ? 'quota_exhausted' : 'ready';
        acc.cooldownUntil = 0;
        return true;
      }
      return false;
    }

    function applyMonthlyReset(acc, t) {
      let changed = expireCooldownIfDue(acc, t);
      const curMonth = utcMonthKey(t);
      if (t >= (acc.quotaResetAt || 0) || acc.quotaMonth !== curMonth) {
        acc.quotaMonth = curMonth;
        acc.quotaUsed = 0;
        acc.quotaRemaining = acc.quotaLimit || DEFAULT_QUOTA_LIMIT;
        acc.quotaResetAt = nextUtcMonthStart(t);
        acc.nextProbeAt = 0;
        acc.quotaSource = 'local';
        if (acc.status === 'quota_exhausted' || acc.status === 'cooldown') {
          acc.status = 'ready';
          acc.cooldownUntil = 0;
        }
        changed = true;
      }
      return changed;
    }

    function sweepExpiredCooldowns() {
      const t = now();
      let recovered = false;
      for (const acc of accounts) {
        if (expireCooldownIfDue(acc, t)) recovered = true;
      }
      if (recovered) {
        saveAccounts().catch(function () {});
      }
      return recovered;
    }

    function getEarliestCooldownAt() {
      const t = now();
      let earliest = 0;
      for (const acc of accounts) {
        if (!acc || acc.enabled === false) continue;
        const cd = Number(acc.cooldownUntil || 0);
        if (cd > t && (!earliest || cd < earliest)) earliest = cd;
      }
      return earliest;
    }

    function hasPendingQueuedWork() {
      return tasks.some(t => t && t.status === 'queued' && !activeTasks.has(t.id));
    }

    function syncIdleTimers() {
      const hasQueued = hasPendingQueuedWork();
      const hasActive = activeTasks.size > 0
        || tasks.some(t => t && (t.status === 'running' || t.status === 'downloading'));

      // Always keep setInterval timers stopped when idle (zero background CPU spin)
      if (keepAliveTimer) {
        clearInterval(keepAliveTimer);
        keepAliveTimer = null;
      }

      if (!hasQueued || !settings.running) {
        if (cooldownTimer) {
          clearTimeout(cooldownTimer);
          cooldownTimer = null;
        }
        if (!hasActive && pumpTimer) {
          clearTimeout(pumpTimer);
          pumpTimer = null;
        }
        return;
      }

      const earliest = getEarliestCooldownAt();
      const t = now();
      if (earliest > t) {
        const delay = Math.max(50, Math.min(earliest - t + 20, 24 * 3600 * 1000));
        if (cooldownTimer) clearTimeout(cooldownTimer);
        cooldownTimer = setTimeout(function () {
          cooldownTimer = null;
          if (!initialized || !settings.running) return;
          sweepExpiredCooldowns();
          const sched = getScheduler();
          if (sched && typeof sched.requestPump === 'function' && registeredWithScheduler) {
            sched.requestPump('heygen:cooldown_expired');
          }
          pump();
        }, delay);
        if (cooldownTimer && typeof cooldownTimer.unref === 'function') cooldownTimer.unref();
      } else if (cooldownTimer) {
        clearTimeout(cooldownTimer);
        cooldownTimer = null;
      }
    }

    function scheduleCloudRetryWake() {
      if (cloudRetryTimer) {
        clearTimeout(cloudRetryTimer);
        cloudRetryTimer = null;
      }
      if (!cloudRetryMap.size) return;
      const t = now();
      let earliest = 0;
      for (const entry of cloudRetryMap.values()) {
        if (entry && (!earliest || entry.nextAt < earliest)) earliest = entry.nextAt;
      }
      const delay = Math.max(100, (earliest || t) - t);
      cloudRetryTimer = setTimeout(function () {
        cloudRetryTimer = null;
        void pumpCloudRetries().catch(function () {});
      }, delay);
      if (cloudRetryTimer && typeof cloudRetryTimer.unref === 'function') cloudRetryTimer.unref();
    }

    function enqueueCloudRetry(taskId) {
      if (!taskId || !cloudDeliver) return;
      const prev = cloudRetryMap.get(taskId);
      const tries = (prev ? prev.tries : 0) + 1;
      if (tries > CLOUD_RETRY_MAX_TRIES) {
        cloudRetryMap.delete(taskId);
        return;
      }
      cloudRetryMap.set(taskId, { tries, nextAt: now() + CLOUD_RETRY_BASE_MS * tries });
      scheduleCloudRetryWake();
    }

    async function invokeCloudDeliver(taskObj, videoUrl, extraOpts = {}) {
      if (!cloudDeliver) return null;
      if (typeof cloudDeliver === 'function') {
        if (/^https?:\/\//i.test(videoUrl) || extraOpts.bytes || extraOpts.localPath) {
          return await cloudDeliver(taskObj, videoUrl, extraOpts);
        }
        return null;
      }
      if (typeof cloudDeliver.deliver === 'function') {
        return await cloudDeliver.deliver({
          platform: 'heygen',
          task: taskObj,
          download: extraOpts.download || null,
          deliveryMode: taskObj.deliveryMode,
          driveAutoUpload: extraOpts.driveAutoUpload,
          localPath: extraOpts.localPath || taskObj.file || ''
        });
      }
      return null;
    }

    async function pumpCloudRetries() {
      if (!cloudRetryMap.size || !cloudDeliver) return;
      const tNow = now();
      for (const [taskId, info] of Array.from(cloudRetryMap.entries())) {
        if (!info || info.nextAt > tNow) continue;
        const task = findTask(taskId);
        if (!task || !task.cloudPending) {
          cloudRetryMap.delete(taskId);
          continue;
        }
        const videoUrl = String(task.videoUrl || task.outputUrl || '').trim();
        const filename = task.filename || buildLocalFilename(task);
        try {
          const cRes = await invokeCloudDeliver(
            Object.assign({}, task, { deliveryMode: task.deliveryMode || 'both', filename }),
            videoUrl,
            { mimeType: 'video/mp4', ext: '.mp4', filename, localPath: task.file || '' }
          );
          const driveUrl = String((cRes && (cRes.driveViewUrl || cRes.driveUrl || cRes.url)) || '');
          const cloudVideoUrl = String((cRes && (cRes.cloudVideoUrl || cRes.url)) || '');
          if (cRes && (cRes.handled || driveUrl || cloudVideoUrl) && !cRes.error) {
            if (cRes.driveViewUrl) task.driveViewUrl = String(cRes.driveViewUrl);
            if (cRes.driveDownloadUrl) task.driveDownloadUrl = String(cRes.driveDownloadUrl);
            if (cRes.driveFileId) task.driveFileId = String(cRes.driveFileId);
            if (driveUrl) task.driveUrl = driveUrl;
            if (cloudVideoUrl) task.cloudVideoUrl = cloudVideoUrl;
            task.cloudPending = false;
            task.cloudError = '';
            cloudRetryMap.delete(taskId);
            await saveTasks({ throttled: true });
          } else {
            enqueueCloudRetry(taskId);
          }
        } catch (err) {
          task.cloudError = String((err && err.message) || err);
          enqueueCloudRetry(taskId);
        }
      }
      scheduleCloudRetryWake();
    }

    function resolveGroupName(prefs, groupId, fallbackGroup) {
      if (groupId && Array.isArray(prefs && prefs.groups)) {
        const hit = prefs.groups.find(g => g && g.id === groupId);
        if (hit && hit.name) return String(hit.name);
      }
      if (groupId && prefs && prefs.groups && typeof prefs.groups === 'object' && !Array.isArray(prefs.groups)) {
        const hit = prefs.groups[groupId];
        if (hit && hit.name) return String(hit.name);
      }
      return String(fallbackGroup || '');
    }

    async function syncContainers() {
      const stored = await storageGet([REBUILD_PREFS_KEY]);
      const prefs = stored[REBUILD_PREFS_KEY] || {};
      const prefAccounts = prefs.accounts || {};
      let containers = [];
      if (browserApi && browserApi.contextualIdentities && browserApi.contextualIdentities.query) {
        try {
          containers = await browserApi.contextualIdentities.query({});
        } catch (err) {
          log('heygen syncContainers query failed:', err && err.message);
        }
      }
      const prevAccountsSnapshot = JSON.stringify(accounts.map(sanitizeAccountForStorage));
      let archiveDirty = false;
      const prevMap = new Map();
      const liveMap = new Map();
      for (const [id, rec] of accountArchive.entries()) prevMap.set(id, rec);
      for (const a of accounts) {
        if (a && a.id) {
          liveMap.set(a.id, a);
          prevMap.set(a.id, a);
          accountArchive.set(a.id, Object.assign({}, a));
        }
      }
      const upsertLiveAccount = (id, name, label) => {
        const existing = liveMap.get(id);
        if (existing) {
          Object.assign(existing, makeAccountRecord(id, name, label, existing));
          return existing;
        }
        return makeAccountRecord(id, name, label, prevMap.get(id));
      };
      const t = now();
      const next = [];
      if (containers.length > 0) {
        // Only permanently delete archived metadata when the Firefox container no longer exists.
        const existingIds = new Set(containers.map(c => c && (c.cookieStoreId || c.id)).filter(Boolean));
        for (const id of Array.from(accountArchive.keys())) {
          if (!existingIds.has(id)) {
            accountArchive.delete(id);
            archiveDirty = true;
          }
        }

        const registry = root.BAMPlatformRegistry;
        const knownEmails = (root.BAMContainerCoordinator && typeof root.BAMContainerCoordinator.getAllKnownEmails === 'function')
          ? root.BAMContainerCoordinator.getAllKnownEmails()
          : {};
        let eligibleContainers = null;
        if (registry && typeof registry.listEligibleContainers === 'function') {
          try {
            eligibleContainers = registry.listEligibleContainers('heygen', containers, prefs, knownEmails);
          } catch (err) {
            log('heygen listEligibleContainers failed, falling back:', err && err.message);
            eligibleContainers = null;
          }
        }

        if (Array.isArray(eligibleContainers)) {
          for (const ci of eligibleContainers) {
            const id = ci && (ci.cookieStoreId || ci.id);
            if (!id) continue;
            const p = prefAccounts[id] || {};
            if (p.recycled) continue;
            const rec = upsertLiveAccount(id, ci.name, p.label || ci.name);
            applyMonthlyReset(rec, t);
            next.push(rec);
          }
        } else {
          for (const ci of containers) {
            const id = ci.cookieStoreId;
            const p = prefAccounts[id] || {};
            if (p.recycled) continue;
            if (Array.isArray(p.platforms)) {
              if (!p.platforms.includes('heygen')) continue;
            } else {
              const groupName = resolveGroupName(prefs, p.groupId, p.group);
              if (!/^heygen$/i.test(groupName.trim()) && !/^heygen/i.test(String(ci.name || '').trim())) continue;
            }
            const rec = upsertLiveAccount(id, ci.name, p.label || ci.name);
            applyMonthlyReset(rec, t);
            next.push(rec);
          }
        }
      } else {
        for (const a of accounts) {
          if (prefAccounts[a.id] && prefAccounts[a.id].recycled) continue;
          applyMonthlyReset(a, t);
          next.push(a);
        }
      }
      accounts = next;
      const nextAccountsSnapshot = JSON.stringify(accounts.map(sanitizeAccountForStorage));
      const dirty = archiveDirty || nextAccountsSnapshot !== prevAccountsSnapshot;
      if (dirty) {
        await saveAccounts();
      }
      return accounts;
    }

    const onPrefsStorageChanged = function (changes, area) {
      if ((!area || area === 'local') && changes && changes[REBUILD_PREFS_KEY]) {
        if (prefsSyncTimer) clearTimeout(prefsSyncTimer);
        prefsSyncTimer = setTimeout(function () {
          prefsSyncTimer = null;
          syncContainers().then(function () {
            pump();
          }).catch(function () {});
        }, 120);
        if (prefsSyncTimer && typeof prefsSyncTimer.unref === 'function') prefsSyncTimer.unref();
      }
    };

    function registerWithGlobalScheduler() {
      const sched = getScheduler();
      if (!sched || registeredWithScheduler) return;
      if (typeof sched.registerPlatform === 'function') {
        sched.registerPlatform({
          id: 'heygen',
          priority: 1,
          costWeight: 3,
          isEnabled: () => initialized && settings.running !== false,
          hasPendingWork: () => hasPendingQueuedWork(),
          nextRetryAt: () => getEarliestCooldownAt(),
          pickCandidate: canUseContainer => {
            const nextTask = tasks.find(t => t.status === 'queued' && !activeTasks.has(t.id));
            if (!nextTask) return null;
            const tried = new Set(Array.isArray(nextTask.triedAccounts) ? nextTask.triedAccounts : []);
            const acc = selectEligibleAccount(tried, canUseContainer);
            if (!acc) return null;
            return {
              taskId: nextTask.id,
              containerId: acc.id,
              emailKey: resolveEmailKey(acc),
              payload: { task: nextTask, acc }
            };
          },
          execute: (candidate, lease) => executeTask(candidate.payload.task, {
            initialAcc: candidate.payload.acc,
            initialLease: lease
          }),
          onWake: () => { pump(); }
        });
        registeredWithScheduler = true;
      } else if (typeof sched.registerWake === 'function') {
        sched.registerWake('heygen', () => { pump(); });
      }
    }

    async function init() {
      if (initialized) return;
      if (initPromise) return initPromise;
      initPromise = (async () => {
        const data = await storageGet([TASKS_KEY, ACCOUNTS_KEY, ACCOUNT_ARCHIVE_KEY, SETTINGS_KEY]);
        // 3-Phase WAL Crash Recovery
        const rawTasks = Array.isArray(data[TASKS_KEY]) ? data[TASKS_KEY] : [];
        tasks = rawTasks.map(raw => {
          const t = Object.assign({}, raw);
          const isInFlight = t.status === 'running' || t.status === 'downloading' || t.status === 'submitting' || t.status === 'preparing';
          if (!isInFlight) return t;
          const mediaUrl = String(t.mediaUrl || t.outputUrl || t.videoUrl || '').trim();
          const remoteId = String(t.remoteId || t.videoId || '').trim();
          const submittedAt = Number(t.submittedAt || 0);
          if (mediaUrl) {
            t.videoUrl = mediaUrl;
            t.outputUrl = mediaUrl;
            t.status = 'downloading';
            t.stage = '重启后继续交付';
            t.error = '';
            return t;
          }
          if (remoteId) {
            t.videoId = remoteId;
            t.remoteId = remoteId;
            t.status = 'running';
            t.stage = '重启后自动续轮询';
            t.error = '';
            return t;
          }
          if (submittedAt > 0) {
            t.status = 'crash_uncertain';
            t.stage = '中断待确认';
            t.error = '上次提交期间意外中断，未收到远端任务 ID，为防重复扣费请确认后手动重试';
            return t;
          }
          t.status = 'queued';
          t.stage = '排队中';
          t.accountId = '';
          t.error = '';
          return t;
        });
        accounts = Array.isArray(data[ACCOUNTS_KEY]) ? data[ACCOUNTS_KEY].map(sanitizeAccountForStorage) : [];
        const rawArchive = data[ACCOUNT_ARCHIVE_KEY];
        if (rawArchive && typeof rawArchive === 'object') {
          for (const [id, rec] of Object.entries(rawArchive)) {
            if (id && rec) accountArchive.set(id, sanitizeAccountForStorage(rec));
          }
        }
        for (const a of accounts) {
          if (a && a.id && !accountArchive.has(a.id)) accountArchive.set(a.id, sanitizeAccountForStorage(a));
        }
        const savedSettings = data[SETTINGS_KEY] || {};
        settings = {
          running: savedSettings.running !== false,
          keepAliveEnabled: savedSettings.keepAliveEnabled !== false,
          keepAliveIntervalDays: Number(savedSettings.keepAliveIntervalDays) > 0
            ? Number(savedSettings.keepAliveIntervalDays)
            : 14
        };
        await syncContainers();
        await saveTasks();
        await saveSettings();
        initialized = true;
        registerWithGlobalScheduler();
        if (browserApi && browserApi.storage && browserApi.storage.onChanged && browserApi.storage.onChanged.addListener) {
          try {
            if (browserApi.storage.onChanged.removeListener) {
              browserApi.storage.onChanged.removeListener(onPrefsStorageChanged);
            }
            browserApi.storage.onChanged.addListener(onPrefsStorageChanged);
          } catch (_) {}
        }
        // Idle Zero-Timer Sleep: no persistent setInterval on init; resume recovered work cleanly
        resumeRecoveredTasks();
        pump();
        syncIdleTimers();
      })().finally(() => {
        initPromise = null;
      });
      return initPromise;
    }

    function findAccount(id) {
      return accounts.find(a => a.id === id) || null;
    }

    function findTask(id) {
      return tasks.find(t => t.id === id) || null;
    }

    async function getKeepassCred(acc) {
      const kp = root.__bamKeePassVaultInstance;
      const legacy = root.BAMKeePassVault;
      for (const vault of [kp, legacy]) {
        if (!vault) continue;
        if (typeof vault.isUnlocked === 'function' && !vault.isUnlocked()) return null;
        if (typeof vault.getCredentialForContainer === 'function') {
          try {
            const c = await vault.getCredentialForContainer(acc.id, 'heygen', acc.label || acc.name || '');
            if (c) return c;
          } catch (_) {}
        }
      }
      const vault = kp || legacy;
      if (!vault) return null;
      if (typeof vault.isUnlocked === 'function' && !vault.isUnlocked()) return null;
      if (typeof vault.getCredential === 'function') return await vault.getCredential(acc.id, acc.name);
      if (typeof vault.getEntry === 'function') return await vault.getEntry(acc.id, acc.name);
      if (typeof vault.findEntry === 'function') return await vault.findEntry({ id: acc.id, name: acc.name, service: 'heygen' });
      return null;
    }

    async function runOneRelogin(id, isBackground = false) {
      if (!id || reloginActiveIds.has(id)) return;
      if (isBackground && (!settings.running || reloginStopRequested || bgReloginActiveIds.size >= bgAutoReloginCap)) {
        return;
      }
      reloginActiveIds.add(id);
      if (isBackground) bgReloginActiveIds.add(id);
      const isManual = !isBackground && manualReloginIds.has(id);
      try {
        if (reloginStopRequested || (isBackground && !settings.running)) return;
        const acc = findAccount(id);
        if (!acc) return;
        if (isBackground && !acc.everLoggedIn) return;
        const t = now();
        if (acc.reloginCooldownUntil > t) return;
        if (acc.loginType === 'email_otp') {
          acc.status = 'auth_required';
          acc.lastError = '需收邮件验证码重登';
          acc.failReason = acc.lastError;
          await saveAccounts();
          return;
        }
        if ((acc.reloginFailCount || 0) >= 1) {
          acc.reloginCooldownUntil = t + RELOGIN_COOLDOWN_MS;
          acc.status = 'loginFailed';
          acc.lastError = acc.lastError || '自动登录失败，已移出可用池';
          acc.failReason = acc.lastError;
          await saveAccounts();
          return;
        }
        let cred = await getKeepassCred(acc);
        if (reloginStopRequested || (isBackground && !settings.running)) return;
        if (!cred) {
          const lt = String(acc.loginType || 'unknown').trim().toLowerCase();
          if (lt === 'google' || lt === 'unknown' || !lt) {
            cred = { loginType: 'google', email: resolveEmailKey(acc), allowNoCreds: true };
          } else {
            acc.status = 'auth_required';
            acc.lastError = 'KeePass未解锁或无凭据';
            acc.failReason = acc.lastError;
            await saveAccounts();
            return;
          }
        }
        const acq = await acquireSchedulerLease({
          platformId: 'heygen',
          containerId: acc.id,
          emailKey: resolveEmailKey(acc),
          taskId: `heygen_login_${acc.id}`,
          kind: 'login'
        }, { shouldStop: () => reloginStopRequested || (isBackground && !settings.running) || (!isManual && !settings.running) });
        if (!acq.ok) {
          if (acq.reason === 'container_busy' || acq.reason === 'email_busy') {
            const target = findAccount(id) || acc;
            target.lastError = formatBusyReason(acq);
            await saveAccounts();
          }
          return;
        }
        if (reloginStopRequested || (isBackground && !settings.running)) {
          if (acq.lease && acq.sched && typeof acq.sched.release === 'function') {
            acq.sched.release(acq.lease.leaseId);
          }
          return;
        }
        const lease = acq.lease;
        const sched = acq.sched;
        let hb = null;
        if (lease && sched && typeof sched.renew === 'function') {
          hb = setInterval(function () { sched.renew(lease.leaseId); }, 45000);
          if (hb && typeof hb.unref === 'function') hb.unref();
        }
        try {
          const loginCallOpts = isBackground
            ? { background: true, allowManualVerification: false, noPopup: true, noTabFallback: true }
            : undefined;
          const res = loginCallOpts
            ? await heygenWeb.autoLoginHeyGen(acc.id, cred, loginCallOpts)
            : await heygenWeb.autoLoginHeyGen(acc.id, cred);
          const target = findAccount(id) || acc;
          target.lastCheckedAt = now();
          if (res && res.loginType === 'email_otp') {
            target.loginType = 'email_otp';
            target.status = 'auth_required';
            target.lastError = '需收邮件验证码重登';
            target.failReason = target.lastError;
            log('warn', `HeyGen autoLogin otp_required [${target.name || target.id}]`);
          } else if (res && res.ok) {
            target.everLoggedIn = true;
            target.reloginFailCount = 0;
            target.reloginCooldownUntil = 0;
            if (res.email) target.email = res.email;
            if (res.loginType) target.loginType = res.loginType;
            if (typeof res.onboardingDone === 'boolean') target.onboardingDone = res.onboardingDone;
            if (typeof res.photoAvatarSlotsRemain === 'number') target.photoAvatarSlotsRemain = res.photoAvatarSlotsRemain;
            const rawRem = typeof res.quotaRemaining === 'number'
              ? res.quotaRemaining
              : (typeof res.remain === 'number' ? res.remain : null);
            const rawLim = typeof res.quotaLimit === 'number'
              ? res.quotaLimit
              : (typeof res.limit === 'number' ? res.limit : null);
            if (rawLim !== null && rawLim > 0) target.quotaLimit = rawLim;
            if (rawRem !== null) {
              target.quotaRemaining = Math.max(0, rawRem);
              target.quotaUsed = typeof res.quotaUsed === 'number'
                ? Math.max(0, res.quotaUsed)
                : Math.max(0, (target.quotaLimit || DEFAULT_QUOTA_LIMIT) - target.quotaRemaining);
              target.quotaSource = 'api';
            }
            if (res.quotaResetAt) target.quotaResetAt = res.quotaResetAt;
            if (res.isExhausted || (rawRem !== null && rawRem <= 0) || res.status === 'quota_exhausted') {
              target.status = 'quota_exhausted';
              target.nextProbeAt = now() + PROBE_INTERVAL_MS;
            } else {
              target.status = res.status || 'ready';
              target.nextProbeAt = 0;
            }
            target.lastOkAt = now();
            target.lastError = '';
            target.failReason = '';
            log('info', `HeyGen autoLogin ok [${target.name || target.id}]: email=${target.email || '-'} quota=${target.quotaRemaining}/${target.quotaLimit} status=${target.status}`);
          } else if (res && res.unusable) {
            target.status = 'noAccess';
            target.lastError = res.error || res.code || '账号不可用';
            target.failReason = target.lastError;
            log('warn', `HeyGen autoLogin unusable [${target.name || target.id}]: code=${res.code || '-'} error=${target.lastError}`);
          } else if (res && res.manual) {
            target.status = 'loginFailed';
            target.lastError = res.error || res.code || '需人工验证';
            target.failReason = target.lastError;
            log('warn', `HeyGen autoLogin manual [${target.name || target.id}]: code=${res.code || '-'} error=${target.lastError}`);
          } else {
            target.reloginFailCount = (target.reloginFailCount || 0) + 1;
            if (target.reloginFailCount >= 2) {
              target.reloginCooldownUntil = now() + RELOGIN_COOLDOWN_MS;
            }
            target.status = 'loginFailed';
            target.lastError = (res && (res.error || res.code)) || '自动重登失败';
            target.failReason = target.lastError;
            log('warn', `HeyGen autoLogin failed [${target.name || target.id}]: code=${(res && res.code) || '-'} error=${target.lastError}`);
          }
        } catch (err) {
          const target = findAccount(id) || acc;
          target.reloginFailCount = (target.reloginFailCount || 0) + 1;
          if (target.reloginFailCount >= 2) {
            target.reloginCooldownUntil = now() + RELOGIN_COOLDOWN_MS;
          }
          target.status = 'loginFailed';
          target.lastError = (err && err.message) || '自动重登异常';
          target.failReason = target.lastError;
          log('warn', `HeyGen autoLogin exception [${target.name || target.id}]: ${target.lastError}`);
        } finally {
          if (hb) clearInterval(hb);
          if (lease && sched && typeof sched.release === 'function') {
            sched.release(lease.leaseId);
          }
        }
        await saveAccounts();
      } finally {
        reloginActiveIds.delete(id);
        bgReloginActiveIds.delete(id);
        manualReloginIds.delete(id);
        notifyChanged('accounts');
        if (bgReloginQueue.length > 0 && settings.running && !reloginStopRequested) {
          processReloginQueue();
        }
      }
    }

    function processReloginQueue() {
      while (reloginQueue.length > 0) {
        if (reloginStopRequested) {
          reloginQueue.length = 0;
          break;
        }
        const id = reloginQueue.shift();
        if (!id || reloginActiveIds.has(id)) continue;
        void runOneRelogin(id, false).catch(function () {});
      }
      while (bgReloginQueue.length > 0 && bgReloginActiveIds.size < bgAutoReloginCap) {
        if (reloginStopRequested || !settings.running) {
          bgReloginQueue.length = 0;
          break;
        }
        const id = bgReloginQueue.shift();
        if (!id || reloginActiveIds.has(id)) continue;
        void runOneRelogin(id, true).catch(function () {});
      }
    }

    function enqueueRelogin(ids, reloginOpts = null) {
      const isBackground = Boolean(reloginOpts && reloginOpts.background);
      if (isBackground && (!settings.running || reloginStopRequested)) return;
      const list = Array.isArray(ids) ? ids : [ids];
      for (const id of list) {
        if (!id || reloginActiveIds.has(id)) continue;
        if (isBackground) {
          const acc = findAccount(id);
          if (!acc || !acc.everLoggedIn || acc.loginType === 'email_otp' || (acc.reloginFailCount || 0) >= 1) continue;
          if (!bgReloginQueue.includes(id) && !reloginQueue.includes(id)) bgReloginQueue.push(id);
        } else {
          if (!reloginQueue.includes(id)) reloginQueue.push(id);
        }
      }
      processReloginQueue();
    }

    async function checkAccount(id, checkOpts = null) {
      const acc = findAccount(id);
      if (!acc) return { ok: false, error: 'account_not_found' };
      const isBgCheck = Boolean(checkOpts && checkOpts.background);
      if (isBgCheck && !settings.running) {
        return { ok: false, error: 'paused', account: acc };
      }
      const t = now();
      applyMonthlyReset(acc, t);
      const acq = await acquireSchedulerLease({
        platformId: 'heygen',
        containerId: acc.id,
        emailKey: resolveEmailKey(acc),
        taskId: `heygen_chk_${acc.id}`,
        kind: 'check'
      }, isBgCheck ? { shouldStop: () => !settings.running } : {});
      if (!acq.ok) {
        return { ok: false, error: formatBusyReason(acq), account: acc };
      }
      const lease = acq.lease;
      const sched = acq.sched;
      let hb = null;
      if (lease && sched && typeof sched.renew === 'function') {
        hb = setInterval(function () { sched.renew(lease.leaseId); }, 45000);
        if (hb && typeof hb.unref === 'function') hb.unref();
      }
      let out = null;
      checkingActiveIds.add(acc.id);
      try {
        const res = await heygenWeb.checkHeyGenAccount(acc.id, { noTabFallback: true });
        const target = findAccount(id) || acc;
        target.lastCheckedAt = now();
        if (res?.email) target.email = res.email;
        if (res && res.loginType) target.loginType = res.loginType;
        if (res && typeof res.onboardingDone === 'boolean') target.onboardingDone = res.onboardingDone;
        if (res && res.photoAvatarGroupId) target.photoAvatarGroupId = res.photoAvatarGroupId;
        if (res && typeof res.photoAvatarSlotsRemain === 'number') target.photoAvatarSlotsRemain = res.photoAvatarSlotsRemain;

        if (res && res.transient) {
          target.lastError = res.error || '网络超时或服务繁忙';
          target.failReason = target.lastError;
          await saveAccounts();
          out = { ok: false, transient: true, error: target.lastError, account: target };
        } else if (res && (res.status === 'auth_required' || res.status === 'signedOut' || res.authRequired)) {
          target.status = 'auth_required';
          target.lastError = res.error || 'auth_required';
          target.failReason = target.lastError;
          await saveAccounts();
          out = { ok: false, account: target };
        } else {
          const rawRem = typeof res?.quotaRemaining === 'number'
            ? res.quotaRemaining
            : (typeof res?.remain === 'number' ? res.remain : null);
          const rawLim = typeof res?.quotaLimit === 'number'
            ? res.quotaLimit
            : (typeof res?.limit === 'number' ? res.limit : null);

          if (res && rawRem !== null) {
            target.everLoggedIn = true;
            target.quotaLimit = (rawLim !== null && rawLim > 0) ? rawLim : (target.quotaLimit || DEFAULT_QUOTA_LIMIT);
            target.quotaRemaining = Math.max(0, rawRem);
            target.quotaUsed = typeof res.quotaUsed === 'number'
              ? Math.max(0, res.quotaUsed)
              : Math.max(0, target.quotaLimit - target.quotaRemaining);
            if (res.quotaResetAt) target.quotaResetAt = res.quotaResetAt;
            if (res.quotaMonth) target.quotaMonth = res.quotaMonth;
            target.quotaSource = res.quotaSource || 'api';
            if (target.quotaRemaining <= 0 || res.isExhausted) {
              target.quotaRemaining = 0;
              target.status = 'quota_exhausted';
              target.nextProbeAt = now() + PROBE_INTERVAL_MS;
              target.lastError = '';
              target.failReason = '';
            } else {
              target.status = 'ready';
              target.nextProbeAt = 0;
              target.lastOkAt = now();
              target.lastError = '';
              target.failReason = '';
            }
          } else if (res && res.ok) {
            target.everLoggedIn = true;
            target.status = target.quotaRemaining <= 0 ? 'quota_exhausted' : 'ready';
            target.lastOkAt = now();
            target.lastError = '';
            target.failReason = '';
          } else {
            target.lastError = (res && res.error) || 'check_failed';
            target.failReason = target.lastError;
          }
          await saveAccounts();
          out = { ok: !!(res && res.ok), account: target };
        }
      } catch (err) {
        const target = findAccount(id) || acc;
        target.lastCheckedAt = now();
        target.lastError = (err && err.message) || 'check_error';
        target.failReason = target.lastError;
        await saveAccounts();
        out = { ok: false, error: target.lastError, account: target };
      } finally {
        if (hb) clearInterval(hb);
        checkingActiveIds.delete(acc.id);
        if (lease && sched && typeof sched.release === 'function') {
          sched.release(lease.leaseId);
        }
      }
      return out;
    }

    async function pumpKeepAlive() {
      if (!settings.running) return { ran: false, reason: 'paused' };
      if (!settings.keepAliveEnabled) return { ran: false, reason: 'disabled' };
      if (globalBusy() !== 0 || activeTasks.size !== 0) return { ran: false, reason: 'busy' };
      const t = now();
      if (t - lastKeepAliveCallAt < KEEPALIVE_GAP_MS) return { ran: false, reason: 'gap' };
      const intervalMs = (settings.keepAliveIntervalDays || 14) * 86400000;

      const probeDue = accounts.find(a =>
        a.enabled !== false &&
        a.status === 'quota_exhausted' &&
        a.nextProbeAt > 0 &&
        t >= a.nextProbeAt
      );
      if (probeDue) {
        lastKeepAliveCallAt = t;
        await checkAccount(probeDue.id, { background: true });
        return { ran: true, mode: 'probe', id: probeDue.id };
      }

      const candidate = accounts.find(a => {
        if (a.enabled === false || a.status !== 'quota_exhausted') return false;
        const lastActive = Math.max(a.lastUsedAt || 0, a.lastOkAt || 0, a.lastKeepAliveAt || 0);
        return (t - lastActive) >= intervalMs;
      });
      if (!candidate) return { ran: false, reason: 'none_due' };

      const acq = await acquireSchedulerLease({
        platformId: 'heygen',
        containerId: candidate.id,
        emailKey: resolveEmailKey(candidate),
        taskId: `heygen_ka_${candidate.id}`,
        kind: 'keepalive'
      }, { shouldStop: () => !settings.running });
      if (!acq.ok) {
        return { ran: false, reason: acq.reason || 'busy' };
      }
      if (!settings.running) {
        if (acq.lease && acq.sched && typeof acq.sched.release === 'function') {
          acq.sched.release(acq.lease.leaseId);
        }
        return { ran: false, reason: 'paused' };
      }
      const lease = acq.lease;
      const sched = acq.sched;
      let hb = null;
      if (lease && sched && typeof sched.renew === 'function') {
        hb = setInterval(function () { sched.renew(lease.leaseId); }, 45000);
        if (hb && typeof hb.unref === 'function') hb.unref();
      }

      lastKeepAliveCallAt = t;
      let out = null;
      try {
        const res = await heygenWeb.keepAliveHeyGenSession(candidate.id, { noTabFallback: true });
        const target = findAccount(candidate.id) || candidate;
        target.lastKeepAliveAt = now();
        if (res && (res.status === 'auth_required' || res.status === 'signedOut' || res.authRequired)) {
          target.status = 'auth_required';
          target.lastError = res.error || 'auth_required';
          target.failReason = target.lastError;
          await saveAccounts();
        } else {
          if (res && res.ok) {
            target.everLoggedIn = true;
            target.lastError = '';
            target.failReason = '';
          }
          await saveAccounts();
        }
        out = { ran: true, mode: 'keepalive', id: candidate.id, ok: !!(res && res.ok) };
      } catch (err) {
        const target = findAccount(candidate.id) || candidate;
        target.lastKeepAliveAt = now();
        target.lastError = (err && err.message) || 'keepalive_error';
        target.failReason = target.lastError;
        await saveAccounts();
        out = { ran: true, mode: 'keepalive', id: candidate.id, ok: false };
      } finally {
        if (hb) clearInterval(hb);
        if (lease && sched && typeof sched.release === 'function') {
          sched.release(lease.leaseId);
        }
      }
      return out;
    }

    function selectEligibleAccount(triedIds, canUseContainer) {
      const t = now();
      const sched = getScheduler();
      const pool = [];
      let mutated = false;
      for (const acc of accounts) {
        if (applyMonthlyReset(acc, t)) mutated = true;
        if (acc.enabled === false) continue;
        if (activeAccounts.has(acc.id)) continue;
        if (triedIds && triedIds.has(acc.id)) continue;
        if (acc.status !== 'ready') continue;
        if ((acc.cooldownUntil || 0) > t) continue;
        if ((acc.quotaRemaining || 0) <= 0) continue;
        const email = resolveEmailKey(acc);
        if (typeof canUseContainer === 'function' && !canUseContainer(acc.id, email)) continue;
        if (sched && typeof sched.isContainerBusy === 'function' && sched.isContainerBusy(acc.id, email)) continue;
        pool.push(acc);
      }
      if (mutated) {
        saveAccounts().catch(function () {});
      }
      pool.sort((a, b) => {
        const ra = a.status === 'ready' ? 0 : 1;
        const rb = b.status === 'ready' ? 0 : 1;
        if (ra !== rb) return ra - rb;
        return (
          (a.lastUsedAt || 0) - (b.lastUsedAt || 0) ||
          (b.quotaRemaining || 0) - (a.quotaRemaining || 0)
        );
      });
      return pool[0] || null;
    }

    function hasUntriedViableAccount(triedIds) {
      const t = now();
      for (const acc of accounts) {
        if (!acc || acc.enabled === false) continue;
        if (triedIds && triedIds.has(acc.id)) continue;
        if ((acc.quotaRemaining || 0) <= 0) continue;
        if (acc.status === 'ready' || acc.status === 'busy' || acc.status === 'cooldown') {
          if (acc.status === 'cooldown' && (!acc.cooldownUntil || acc.cooldownUntil <= t)) return true;
          return true;
        }
      }
      return false;
    }

    function sanitizePathSeg(val, fallback = 'default') {
      const s = String(val || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\.+$/g, '').trim();
      return (s || fallback).slice(0, 80);
    }

    function buildLocalFilename(task) {
      const batchSeg = sanitizePathSeg(task.batchName, '默认批次');
      const nameSeg = sanitizePathSeg(task.productName || task.title || task.name || task.id, task.id || 'video');
      return `HeyGen/${batchSeg}/${nameSeg}.mp4`;
    }

    async function downloadLocalVideo(task, videoUrl, bytes) {
      if (!browserApi || !browserApi.downloads || typeof browserApi.downloads.download !== 'function') {
        return '';
      }
      const validBytes = bytes !== undefined && bytes !== null ? assertValidVideoBytes(bytes) : null;
      const filename = task.filename || buildLocalFilename(task);
      const maxAttempts = 3; // initial + 2 retries
      let lastErr = null;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (attempt > 0) {
          await new Promise(r => setTimeout(r, 1500));
        }
        const rawUrl = String(videoUrl || '').trim();
        const canMakeBlob = Boolean(validBytes && typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function');
        if (!canMakeBlob && !rawUrl) {
          lastErr = new Error('缺少视频下载链接');
          break;
        }
        try {
          const runAttempt = async () => {
            let blobUrl = '';
            // Single network fetch: reuse already-downloaded bytes via Blob URL before falling back to rawUrl
            const dlUrl = canMakeBlob
              ? (blobUrl = URL.createObjectURL(new Blob([validBytes], { type: 'video/mp4' })))
              : rawUrl;
            try {
              const dlId = await browserApi.downloads.download({
                url: dlUrl,
                filename,
                conflictAction: 'uniquify',
                saveAs: false
              });
              if (dlId == null || typeof browserApi.downloads.search !== 'function') {
                return filename;
              }
              const deadline = Date.now() + 300000;
              while (Date.now() < deadline) {
                const items = await browserApi.downloads.search({ id: dlId }).catch(() => []);
                const d = Array.isArray(items) ? items[0] : null;
                if (d && d.state === 'complete') {
                  if (typeof d.fileSize === 'number' && d.fileSize >= 0 && d.fileSize < MIN_VALID_VIDEO_BYTES) {
                    throw Object.assign(new Error(`本地下载文件为空或损坏 (${d.fileSize} B < ${MIN_VALID_VIDEO_BYTES} B)`), {
                      code: 'invalid_media',
                      retryable: false
                    });
                  }
                  return String(d.filename || filename);
                }
                if (d && d.state === 'interrupted') {
                  throw new Error(`本地下载中断: ${d.error || 'interrupted'}`);
                }
                await new Promise(r => setTimeout(r, 400));
              }
              throw new Error('本地下载超时 (300s)');
            } finally {
              if (blobUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
                try { URL.revokeObjectURL(blobUrl); } catch (_) {}
              }
            }
          };
          const completed = (root.BAMDownloadGate && typeof root.BAMDownloadGate.run === 'function')
            ? await root.BAMDownloadGate.run(runAttempt)
            : await runAttempt();
          if (completed) return completed;
        } catch (err) {
          lastErr = err;
          if (err && err.code === 'invalid_media') throw err;
          log('warn', `HeyGen local download attempt ${attempt + 1}/${maxAttempts} failed [${task.id}]: ${err && err.message || err}`);
        }
      }
      throw Object.assign(new Error(`本地下载失败: ${(lastErr && lastErr.message) || 'unknown'}`), {
        code: 'local_download_failed',
        retryable: false
      });
    }

    async function deliverVideo(task, dlRes) {
      const defaultMode = String(getDefaultDeliveryMode() || '').trim();
      const mode = task.deliveryMode || defaultMode || (task.remoteOwned ? 'cloud' : 'local');
      const uploadDrive = task.driveAutoUpload != null ? task.driveAutoUpload : isDriveAutoUpload();
      const wantCloud = mode === 'cloud' || mode === 'both' || uploadDrive;
      const videoUrl = String(task.videoUrl || task.outputUrl || (dlRes && dlRes.videoUrl) || '').trim();
      const filename = task.filename || buildLocalFilename(task);
      const segNo = Number(task.segNo || task.segIndex || 1);
      task.filename = filename;
      task.segNo = segNo;

      // 0ms reject 0 B / invalid media headers whenever bytes are present
      let validBytes = null;
      if (dlRes && dlRes.bytes !== undefined && dlRes.bytes !== null) {
        validBytes = assertValidVideoBytes(dlRes.bytes);
      }

      const hasDownloadsApi = Boolean(browserApi && browserApi.downloads && typeof browserApi.downloads.download === 'function');
      let localPath = String((dlRes && dlRes.localPath) || '').trim();
      let driveUrl = '';
      let driveViewUrl = '';
      let driveDownloadUrl = '';
      let driveFileId = '';
      let cloudVideoUrl = '';
      let cloudPending = false;
      let cloudError = '';

      // Dual-save & local mode: ALWAYS save locally first (>= 1024 B) BEFORE cloudDeliver
      const needLocal = mode !== 'cloud' && !localPath && hasDownloadsApi;
      if (needLocal) {
        localPath = await downloadLocalVideo(task, videoUrl, validBytes);
        if (!localPath) {
          throw Object.assign(new Error('本地下载未返回有效文件路径'), { code: 'local_download_failed', retryable: false });
        }
      }

      // Set task.file / filename / segNo BEFORE cloudDeliver so Drive/Muse naming is always accurate
      if (localPath) {
        task.file = localPath;
        task.filePath = localPath;
        task.localFile = localPath;
        task.outputPath = localPath;
      } else if (!task.file) {
        task.file = filename;
      }

      let cRes = null;
      if (wantCloud && cloudDeliver) {
        try {
          cRes = await invokeCloudDeliver(
            Object.assign({}, task, { deliveryMode: mode, filename, segNo, file: localPath || filename }),
            videoUrl,
            {
              mimeType: 'video/mp4',
              ext: '.mp4',
              filename,
              skipLocal: mode === 'cloud',
              localPath,
              bytes: validBytes || undefined,
              download: dlRes,
              driveAutoUpload: uploadDrive
            }
          );
        } catch (err) {
          cloudError = String((err && err.message) || err || 'cloud_delivery_failed');
          log('warn', `HeyGen cloudDeliver failed [${task.id}]: ${cloudError}`);
        }
      }

      if (cRes && typeof cRes === 'object') {
        if (cRes.driveViewUrl) driveViewUrl = String(cRes.driveViewUrl);
        if (cRes.driveDownloadUrl) driveDownloadUrl = String(cRes.driveDownloadUrl);
        if (cRes.driveFileId) driveFileId = String(cRes.driveFileId);
        driveUrl = String(cRes.driveViewUrl || cRes.driveUrl || cRes.url || '');
        if (cRes.cloudVideoUrl || cRes.url) cloudVideoUrl = String(cRes.cloudVideoUrl || cRes.url);
        if (cRes.error && !cloudError) cloudError = String(cRes.error);
        if (!localPath && cRes.localPath) localPath = String(cRes.localPath);
      }

      if (mode === 'cloud') {
        if (!cloudVideoUrl && !driveViewUrl && !driveUrl) {
          task.file = '';
          throw Object.assign(new Error(cloudError || '云端直传失败（未返回 cloudVideoUrl 或 driveViewUrl）'), {
            code: 'cloud_delivery_failed',
            retryable: false
          });
        }
        // Clear placeholder file in cloud-only mode
        if (!localPath) task.file = '';
      } else {
        if (wantCloud && cloudDeliver && !cloudVideoUrl && !driveViewUrl && !driveUrl) {
          // Local succeeded in 'both' mode -> queue background cloud retry instead of losing data
          cloudPending = true;
          task.cloudPending = true;
          task.cloudError = cloudError || '云端回传失败，已加入后台补传队列';
          enqueueCloudRetry(task.id);
        } else {
          task.cloudPending = false;
          task.cloudError = '';
        }
      }

      // Hard gate: NEVER mark done with completely empty outputs
      if (!localPath && !cloudVideoUrl && !driveViewUrl && !driveUrl) {
        throw Object.assign(new Error('视频交付失败（本地与云端均无有效输出）'), {
          code: 'delivery_empty_output',
          retryable: false
        });
      }

      return {
        ok: true,
        mode,
        localPath,
        driveUrl,
        driveViewUrl,
        driveDownloadUrl,
        driveFileId,
        cloudVideoUrl,
        cloudPending,
        cloudError
      };
    }

    async function resumeDeliveryTask(task) {
      if (!task || activeTasks.has(task.id) || cancelledTasks.has(task.id)) return;
      const videoUrl = String(task.videoUrl || task.outputUrl || task.mediaUrl || '').trim();
      if (!videoUrl) return;
      activeTasks.add(task.id);
      syncActiveCount();
      try {
        const deliv = await deliverVideo(task, { ok: true, videoUrl });
        const localPath = (deliv && deliv.localPath) || '';
        task.status = 'done';
        task.stage = '已完成';
        task.completedAt = now();
        task.updatedAt = task.completedAt;
        task.file = localPath;
        task.filePath = localPath;
        task.localFile = localPath;
        task.outputPath = localPath;
        task.driveUrl = (deliv && (deliv.driveViewUrl || deliv.driveUrl)) || '';
        if (deliv && deliv.driveViewUrl) task.driveViewUrl = deliv.driveViewUrl;
        if (deliv && deliv.driveDownloadUrl) task.driveDownloadUrl = deliv.driveDownloadUrl;
        if (deliv && deliv.driveFileId) task.driveFileId = deliv.driveFileId;
        task.cloudVideoUrl = (deliv && (deliv.cloudVideoUrl || deliv.url)) || '';
        task.error = '';
        task.errorCode = '';
        await saveTasks();
      } catch (err) {
        if (!cancelledTasks.has(task.id)) {
          task.status = 'failed';
          task.error = (err && err.message) || 'delivery_failed';
          task.stage = '';
          task.updatedAt = now();
          await saveTasks();
        }
      } finally {
        activeTasks.delete(task.id);
        cancelledTasks.delete(task.id);
        syncActiveCount();
        syncIdleTimers();
      }
    }

    async function resumePollingTask(task) {
      if (!task || activeTasks.has(task.id) || cancelledTasks.has(task.id)) return;
      const remoteId = String(task.videoId || task.remoteId || '').trim();
      const accId = task.accountId || (accounts[0] && accounts[0].id) || '';
      if (!remoteId || !accId || !heygenWeb || typeof heygenWeb.pollHeyGenVideo !== 'function') return;
      activeTasks.add(task.id);
      syncActiveCount();
      try {
        const pollRes = await heygenWeb.pollHeyGenVideo(accId, remoteId, {
          isCancelled: () => cancelledTasks.has(task.id)
        });
        if (cancelledTasks.has(task.id)) {
          task.status = 'cancelled';
          await saveTasks();
          return;
        }
        if (!pollRes || !pollRes.ok) {
          throw Object.assign(new Error((pollRes && pollRes.error) || 'poll_failed'), { res: pollRes });
        }
        task.videoUrl = pollRes.videoUrl || (pollRes.item && (pollRes.item.video_url || pollRes.item.url)) || task.videoUrl || '';
        task.outputUrl = task.videoUrl;
        let dlRes = { ok: true, videoUrl: task.videoUrl };
        if (!task.videoUrl && typeof heygenWeb.downloadHeyGenVideo === 'function') {
          dlRes = await heygenWeb.downloadHeyGenVideo(accId, {
            videoId: remoteId,
            videoUrl: task.videoUrl,
            taskId: task.id,
            filename: task.filename
          });
          if (!dlRes || !dlRes.ok) {
            throw Object.assign(new Error((dlRes && dlRes.error) || 'download_failed'), { res: dlRes });
          }
        }
        task.status = 'downloading';
        task.stage = '下载中…';
        await saveTasks();
        const deliv = await deliverVideo(task, dlRes);
        const localPath = (deliv && deliv.localPath) || (dlRes && dlRes.localPath) || '';
        task.status = 'done';
        task.stage = '已完成';
        task.completedAt = now();
        task.updatedAt = task.completedAt;
        task.file = localPath;
        task.filePath = localPath;
        task.localFile = localPath;
        task.outputPath = localPath;
        task.driveUrl = (deliv && (deliv.driveViewUrl || deliv.driveUrl)) || '';
        if (deliv && deliv.driveViewUrl) task.driveViewUrl = deliv.driveViewUrl;
        if (deliv && deliv.driveDownloadUrl) task.driveDownloadUrl = deliv.driveDownloadUrl;
        if (deliv && deliv.driveFileId) task.driveFileId = deliv.driveFileId;
        task.cloudVideoUrl = (deliv && (deliv.cloudVideoUrl || deliv.url)) || '';
        task.error = '';
        task.errorCode = '';
        await saveTasks();
      } catch (err) {
        if (!cancelledTasks.has(task.id)) {
          task.status = 'failed';
          task.error = (err && err.message) || 'resume_poll_failed';
          task.stage = '';
          task.updatedAt = now();
          await saveTasks();
        }
      } finally {
        activeTasks.delete(task.id);
        cancelledTasks.delete(task.id);
        syncActiveCount();
        syncIdleTimers();
      }
    }

    function resumeRecoveredTasks() {
      for (const t of tasks) {
        if (!t || activeTasks.has(t.id) || cancelledTasks.has(t.id)) continue;
        if (t.status === 'downloading' && (t.videoUrl || t.outputUrl || t.mediaUrl)) {
          void resumeDeliveryTask(t).catch(function () {});
        } else if (t.status === 'running' && (t.videoId || t.remoteId)) {
          void resumePollingTask(t).catch(function () {});
        }
      }
    }

    async function executeTask(task, initial = null) {
      const sched = getScheduler();
      let acc = initial && initial.initialAcc ? initial.initialAcc : null;
      let lease = initial && initial.initialLease ? initial.initialLease : null;
      activeTasks.add(task.id);
      generatingTasks.add(task.id);
      syncActiveCount();
      if (!Array.isArray(task.triedAccounts)) task.triedAccounts = [];
      let hb = null;
      let leaseReleased = false;
      let accountReleased = false;
      let needReloginAccId = '';
      const releaseGenerationLease = () => {
        if (hb) {
          clearInterval(hb);
          hb = null;
        }
        generatingTasks.delete(task.id);
        if (!leaseReleased) {
          leaseReleased = true;
          if (lease && sched && typeof sched.release === 'function') {
            const lid = lease.leaseId;
            lease = null;
            sched.release(lid);
          } else {
            lease = null;
          }
        }
      };
      try {
        if (cancelledTasks.has(task.id)) {
          task.status = 'cancelled';
          await saveTasks();
          return;
        }
        if (!settings.running) {
          task.status = 'queued';
          task.stage = '已暂停';
          await saveTasks();
          return;
        }
        if (Number(task.audioDurationSec) > MAX_AUDIO_DURATION_SEC) {
          task.status = 'failed';
          task.error = `音频时长(${task.audioDurationSec}s)超过${MAX_AUDIO_DURATION_SEC}s硬上限`;
          await saveTasks();
          return;
        }
        const imgData = task.imageKey && db ? await db.getImage(task.imageKey) : null;
        const audData = task.audioKey && db ? await db.getImage(task.audioKey) : null;
        if (!imgData || !audData || isEmptyMediaInput(imgData) || isEmptyMediaInput(audData)) {
          task.status = 'failed';
          task.error = '缺少图片或音频素材（或文件为空 0 B）';
          await saveTasks();
          return;
        }

        if (cancelledTasks.has(task.id)) {
          task.status = 'cancelled';
          await saveTasks();
          return;
        }
        if (!settings.running) {
          task.status = 'queued';
          task.stage = '已暂停';
          await saveTasks();
          return;
        }

        if (!acc) {
          const triedSet = new Set(task.triedAccounts);
          acc = selectEligibleAccount(triedSet);
          if (!acc) {
            if (task.triedAccounts.length >= MAX_FAILOVER_ACCOUNTS) {
              task.status = 'failed';
              task.error = '无可用HeyGen账号';
            } else {
              task.status = 'queued';
            }
            await saveTasks();
            return;
          }
          const acq = await acquireSchedulerLease({
            platformId: 'heygen',
            containerId: acc.id,
            emailKey: resolveEmailKey(acc),
            taskId: task.id,
            kind: 'task'
          }, { shouldStop: () => !settings.running || cancelledTasks.has(task.id) });
          if (!acq.ok) {
            task.status = cancelledTasks.has(task.id) ? 'cancelled' : 'queued';
            await saveTasks();
            return;
          }
          lease = acq.lease;
        }

        if (cancelledTasks.has(task.id) || !settings.running) {
          task.status = cancelledTasks.has(task.id) ? 'cancelled' : 'queued';
          await saveTasks();
          return;
        }

        if (lease && sched && typeof sched.renew === 'function') {
          hb = setInterval(function () { sched.renew(lease.leaseId); }, 45000);
          if (hb && typeof hb.unref === 'function') hb.unref();
        }

        const wasReady = acc.status === 'ready';
        if (!task.triedAccounts.includes(acc.id)) task.triedAccounts.push(acc.id);
        activeAccounts.add(acc.id);
        acc.status = 'busy';
        acc.lastUsedAt = now();
        task.status = 'running';
        task.startedAt = task.startedAt || now();
        // Phase 1 WAL: persist submittedAt BEFORE network submit so crash without videoId becomes crash_uncertain
        task.submittedAt = now();
        task.updatedAt = task.submittedAt;
        task.error = '';
        task.accountId = acc.id;
        task.accountName = acc.name || acc.label || acc.id;
        task.account = task.accountName;
        await saveAccounts();
        await saveTasks();

        try {
          const imagePayload = (imgData && typeof imgData === 'object' && !(typeof Blob !== 'undefined' && imgData instanceof Blob) && !ArrayBuffer.isView(imgData))
            ? imgData
            : { dataUrl: typeof imgData === 'string' ? imgData : '', blob: (typeof Blob !== 'undefined' && imgData instanceof Blob) ? imgData : undefined, bytes: ArrayBuffer.isView(imgData) ? imgData : undefined, name: 'portrait.png', mime: 'image/png' };
          const audioPayload = (audData && typeof audData === 'object' && !(typeof Blob !== 'undefined' && audData instanceof Blob) && !ArrayBuffer.isView(audData))
            ? Object.assign({ durationSec: task.audioDurationSec }, audData)
            : { dataUrl: typeof audData === 'string' ? audData : '', blob: (typeof Blob !== 'undefined' && audData instanceof Blob) ? audData : undefined, bytes: ArrayBuffer.isView(audData) ? audData : undefined, name: 'audio.mp3', mime: 'audio/mpeg', durationSec: task.audioDurationSec };

          const jobRes = await heygenWeb.runHeyGenVideoJob({
            cookieStoreId: acc.id,
            label: acc.name || acc.label || acc.id,
            image: imagePayload,
            audio: audioPayload,
            aspect: task.aspect || '9:16',
            mode: task.mode || 'standard',
            resolution: task.resolution || '720p',
            model: task.model || '',
            expressiveMotion: task.expressiveMotion !== false,
            title: task.title || task.name || task.id,
            existingGroupId: acc.photoAvatarGroupId || '',
            noTabFallback: true,
            onTabOpen: tabId => {
              if (tabId != null && lease && sched && typeof sched.attachTab === 'function') {
                sched.attachTab(lease.leaseId, tabId, { releaseOnClose: false });
              }
            },
            onProgress: info => {
              if (info && info.detail) {
                task.stage = String(info.detail);
                task.updatedAt = now();
                void saveTasks({ throttled: true }).catch(function () {});
              }
            },
            isCancelled: () => cancelledTasks.has(task.id)
          });
          if (!jobRes || !jobRes.ok) {
            throw Object.assign(new Error((jobRes && jobRes.error) || 'submit_failed'), { res: jobRes });
          }
          if (jobRes.tabId != null && lease && sched && typeof sched.attachTab === 'function') {
            sched.attachTab(lease.leaseId, jobRes.tabId, { releaseOnClose: false });
          }
          const newGroupId = jobRes.groupId || jobRes.photoAvatarGroupId || '';
          if (newGroupId) {
            const t0 = findAccount(acc.id) || acc;
            t0.photoAvatarGroupId = newGroupId;
          }
          task.videoId = jobRes.videoId || '';
          if (task.videoId) task.remoteId = task.videoId;
          if (jobRes.videoUrl) {
            task.videoUrl = jobRes.videoUrl;
            task.outputUrl = jobRes.videoUrl;
          }
          await saveTasks();

          let dlRes = null;
          if (jobRes.videoUrl || jobRes.bytes || jobRes.localPath) {
            // Pure REST already returned signed videoUrl (or localPath/bytes): skip 90MB RAM double-download
            dlRes = jobRes;
          } else {
            const pollRes = await heygenWeb.pollHeyGenVideo(acc.id, task.videoId, {
              isCancelled: () => cancelledTasks.has(task.id)
            });
            if (!pollRes || !pollRes.ok) {
              throw Object.assign(new Error((pollRes && pollRes.error) || 'poll_failed'), { res: pollRes });
            }
            task.videoUrl = pollRes.videoUrl || (pollRes.item && (pollRes.item.video_url || pollRes.item.url)) || task.videoUrl || '';
            task.outputUrl = task.videoUrl;

            dlRes = await heygenWeb.downloadHeyGenVideo(acc.id, {
              videoId: task.videoId,
              videoUrl: task.videoUrl,
              taskId: task.id,
              filename: task.filename
            });
            if (!dlRes || !dlRes.ok) {
              throw Object.assign(new Error((dlRes && dlRes.error) || 'download_failed'), { res: dlRes });
            }
          }

          // Post-generation quota update & early release of account + scheduler lease BEFORE local/cloud delivery
          const target = findAccount(acc.id) || acc;
          target.everLoggedIn = true;
          if (jobRes.quota && typeof jobRes.quota.quotaRemaining === 'number') {
            target.quotaLimit = jobRes.quota.quotaLimit || target.quotaLimit || DEFAULT_QUOTA_LIMIT;
            target.quotaRemaining = Math.max(0, jobRes.quota.quotaRemaining);
            target.quotaUsed = typeof jobRes.quota.quotaUsed === 'number'
              ? Math.max(0, jobRes.quota.quotaUsed)
              : Math.max(0, target.quotaLimit - target.quotaRemaining);
            if (jobRes.quota.quotaResetAt) target.quotaResetAt = jobRes.quota.quotaResetAt;
            target.quotaSource = 'api';
          } else {
            target.quotaUsed = (target.quotaUsed || 0) + 1;
            target.quotaRemaining = Math.max(0, (target.quotaLimit || DEFAULT_QUOTA_LIMIT) - target.quotaUsed);
          }
          target.lastOkAt = now();
          target.lastError = '';
          target.failReason = '';
          target.status = target.quotaRemaining <= 0 ? 'quota_exhausted' : 'ready';
          if (target.quotaRemaining <= 0) target.nextProbeAt = now() + PROBE_INTERVAL_MS;
          activeAccounts.delete(acc.id);
          accountReleased = true;
          await saveAccounts();
          releaseGenerationLease();
          if (settings.running) {
            try { if (sched && typeof sched.requestPump === 'function') sched.requestPump('heygen:gen_done'); } catch (_) {}
            if (!sched || !registeredWithScheduler) pump();
          }

          task.status = 'downloading';
          task.stage = '下载中…';
          task.updatedAt = now();
          await saveTasks();

          const deliv = await deliverVideo(task, dlRes);

          const localPath = (deliv && deliv.localPath) || (dlRes && dlRes.localPath) || '';
          task.status = 'done';
          task.stage = '已完成';
          task.completedAt = now();
          task.updatedAt = task.completedAt;
          task.file = localPath;
          task.filePath = localPath;
          task.localFile = localPath;
          task.outputPath = localPath;
          task.driveUrl = (deliv && (deliv.driveViewUrl || deliv.driveUrl)) || '';
          if (deliv && deliv.driveViewUrl) task.driveViewUrl = deliv.driveViewUrl;
          if (deliv && deliv.driveDownloadUrl) task.driveDownloadUrl = deliv.driveDownloadUrl;
          if (deliv && deliv.driveFileId) task.driveFileId = deliv.driveFileId;
          task.cloudVideoUrl = (deliv && (deliv.cloudVideoUrl || deliv.url)) || '';
          task.error = '';
          task.errorCode = '';
          await saveTasks();
          return;
        } catch (err) {
          const res = err && err.res;
          const errCode = (err && err.code) || (res && res.code) || '';
          const msg = (err && err.message) || 'unknown_error';
          let retryableTask = true;
          const hgPolicyDiag = (root.BAMPolicyGuard && typeof root.BAMPolicyGuard.diagnosePolicyBlock === 'function')
            ? root.BAMPolicyGuard.diagnosePolicyBlock({
                platform: 'heygen',
                code: errCode,
                error: msg,
                errorCode: errCode,
                policy: Boolean((err && err.policy) || (res && res.policy)),
                explicitPolicy: Boolean((err && err.policy) || (res && res.policy)),
                rawReason: msg,
                hasRefImages: true,
                hasAudio: Boolean(task.audioId || task.audioUrl || task.script)
              })
            : (((err && err.policy) || (res && res.policy))
                ? {
                    isPolicyBlock: true,
                    policyKind: 'prompt_safety',
                    badgeLabel: '敏感内容审核拦截',
                    accountPenalty: false,
                    allowAccountFailover: false,
                    pointsCharged: false,
                    canRetryDropImages: false,
                    remediationHint: '触发 HeyGen 内容安全审核拦截（未伤账号、不扣配额）。请修改人物底图或台词/音频后重试。'
                  }
                : { isPolicyBlock: false });

          if (accountReleased) {
            retryableTask = false;
          } else if (hgPolicyDiag && hgPolicyDiag.isPolicyBlock) {
            const target = findAccount(acc.id) || acc;
            target.status = (target.quotaRemaining || 0) <= 0 ? 'quota_exhausted' : 'ready';
            target.lastError = '';
            target.failReason = '';
            retryableTask = false;
            await saveAccounts();
          } else {
            const target = findAccount(acc.id) || acc;
            if (errCode === 'local_download_failed' || errCode === 'cloud_delivery_failed' || errCode === 'invalid_media' || errCode === 'delivery_empty_output') {
              target.status = (target.quotaRemaining || 0) <= 0 ? 'quota_exhausted' : 'ready';
              target.lastError = '';
              target.failReason = '';
              retryableTask = false;
            } else if (errCode === 'network_error' || (err && err.transient)) {
              target.status = 'cooldown';
              target.cooldownUntil = now() + NETWORK_ERROR_COOLDOWN_MS;
              target.lastError = msg;
              target.failReason = msg;
            } else if (errCode === 'auth_required' || (res && (res.status === 'auth_required' || res.status === 'signedOut' || res.authRequired))) {
              target.status = 'auth_required';
              target.lastError = msg;
              target.failReason = msg;
              // Zero unsolicited auto-login & popup storms: only queue capped background relogin when running & previously logged in
              if (wasReady && target.everLoggedIn && settings.running && !reloginStopRequested && (target.reloginFailCount || 0) < 1 && target.loginType !== 'email_otp') {
                needReloginAccId = target.id;
              }
            } else if (errCode === 'quota_exhausted' || (res && (res.status === 'quota_exhausted' || res.quotaExhausted || heygenWeb.HEYGEN_PAYWALL_RE?.test(msg)))) {
              target.quotaRemaining = 0;
              target.quotaUsed = target.quotaLimit || DEFAULT_QUOTA_LIMIT;
              target.status = 'quota_exhausted';
              target.nextProbeAt = now() + PROBE_INTERVAL_MS;
              target.lastError = msg;
              target.failReason = msg;
            } else if (errCode === 'rest_submit_failed' || (err && err.retryable === false)) {
              target.status = (target.quotaRemaining || 0) <= 0 ? 'quota_exhausted' : 'ready';
              target.lastError = msg;
              target.failReason = msg;
              retryableTask = false;
            } else {
              target.status = 'cooldown';
              target.cooldownUntil = now() + ACCOUNT_COOLDOWN_MS;
              target.lastError = msg;
              target.failReason = msg;
            }
            await saveAccounts();
          }

          if (cancelledTasks.has(task.id)) {
            task.status = 'cancelled';
            task.error = '';
          } else if (hgPolicyDiag && hgPolicyDiag.isPolicyBlock) {
            task.status = 'failed';
            task.policy = true;
            task.policyBlocked = true;
            task.policyKind = hgPolicyDiag.policyKind;
            task.policyBadge = hgPolicyDiag.badgeLabel;
            task.remediationHint = hgPolicyDiag.remediationHint;
            task.pointsCharged = false;
            task.retryableByAi = false;
            task.stage = `失败（${hgPolicyDiag.badgeLabel}）`;
            task.error = msg;
            if (errCode) task.errorCode = errCode;
          } else if (retryableTask && task.triedAccounts.length < MAX_FAILOVER_ACCOUNTS) {
            const triedSet = new Set(task.triedAccounts);
            const nextEligible = selectEligibleAccount(triedSet);
            const hasViable = nextEligible || hasUntriedViableAccount(triedSet);
            if (hasViable) {
              // Clean pre-submit failover: clear submittedAt so retried task does not falsely trigger crash_uncertain
              task.submittedAt = 0;
              task.status = 'queued';
              task.stage = !settings.running ? '已暂停' : (nextEligible ? '等待切换账号重试' : '排队中（等待冷却或空闲账号）');
              task.error = '';
            } else {
              task.status = 'failed';
              task.error = msg;
            }
          } else {
            task.status = 'failed';
            task.error = msg;
            if (errCode) task.errorCode = errCode;
          }
          task.updatedAt = now();
          await saveTasks();
        }
      } finally {
        releaseGenerationLease();
        if (acc && !accountReleased) {
          accountReleased = true;
          activeAccounts.delete(acc.id);
          const target = findAccount(acc.id) || acc;
          if (target && target.status === 'busy') {
            target.status = (target.quotaRemaining || 0) <= 0 ? 'quota_exhausted' : 'ready';
            void saveAccounts().catch(function () {});
          }
        }
        activeTasks.delete(task.id);
        cancelledTasks.delete(task.id);
        syncActiveCount();
        if (needReloginAccId && settings.running && !reloginStopRequested) {
          enqueueRelogin([needReloginAccId], { background: true });
        }
        if (settings.running) {
          try { if (sharedPool && typeof sharedPool.wakeAll === 'function') sharedPool.wakeAll(); } catch (_) {}
          try { if (sched && typeof sched.requestPump === 'function') sched.requestPump('heygen:done'); } catch (_) {}
          pump();
        }
        syncIdleTimers();
      }
    }

    function pump() {
      if (!initialized) return;
      if (!settings.running) {
        syncIdleTimers();
        return;
      }
      sweepExpiredCooldowns();
      if (pumpTimer) {
        clearTimeout(pumpTimer);
        pumpTimer = null;
      }
      const sched = getScheduler();
      if (sched && typeof sched.requestPump === 'function' && registeredWithScheduler) {
        sched.requestPump('heygen:pump');
        syncIdleTimers();
        return;
      }
      while (globalBusy() < globalCap()) {
        if (!settings.running) break;
        const nextTask = tasks.find(t => t.status === 'queued' && !activeTasks.has(t.id));
        if (!nextTask) break;
        const triedSet = new Set(Array.isArray(nextTask.triedAccounts) ? nextTask.triedAccounts : []);
        const acc = selectEligibleAccount(triedSet);
        if (!acc) break;
        if (sched && typeof sched.tryAcquire === 'function') {
          const acq = sched.tryAcquire({
            platformId: 'heygen',
            containerId: acc.id,
            emailKey: resolveEmailKey(acc),
            taskId: nextTask.id,
            kind: 'task'
          });
          if (!acq || !acq.ok) {
            if (acq && acq.reason === 'stagger_gate') {
              pumpTimer = setTimeout(pump, Math.max(80, Number(acq.retryAfterMs || 1000) + 50));
              if (pumpTimer && typeof pumpTimer.unref === 'function') pumpTimer.unref();
            }
            break;
          }
          executeTask(nextTask, { initialAcc: acc, initialLease: acq.lease }).catch(function () {});
          continue;
        }
        executeTask(nextTask).catch(function () {});
      }
      syncIdleTimers();
    }

    root.BAMHeyGenPump = pump;

    async function getState() {
      await init();
      sweepExpiredCooldowns();
      const stats = { total: tasks.length, queued: 0, running: 0, done: 0, failed: 0, crashUncertain: 0 };
      for (const t of tasks) {
        if (t.status === 'queued') stats.queued++;
        else if (t.status === 'running' || t.status === 'downloading') stats.running++;
        else if (t.status === 'done') stats.done++;
        else if (t.status === 'crash_uncertain') stats.crashUncertain++;
        else if (t.status === 'failed') stats.failed++;
      }
      return {
        running: !!settings.running,
        settings: Object.assign({}, settings),
        accounts: accounts.slice(),
        tasks: tasks.map(sanitizeTaskForStorage),
        stats,
        activeCount: activeTasks.size,
        loggingInIds: Array.from(new Set([...reloginActiveIds, ...reloginQueue, ...bgReloginQueue])),
        checkingIds: Array.from(checkingActiveIds)
      };
    }

    function validateTaskItemInput(p, batchMeta = {}, idx = 0) {
      const item = p || {};
      const audioDurationSec = Number(item.audioDurationSec || item.durationSec || 0);
      if (audioDurationSec > MAX_AUDIO_DURATION_SEC) {
        return { ok: false, error: `音频时长(${audioDurationSec}s)超过${MAX_AUDIO_DURATION_SEC}s硬上限` };
      }
      const imgInput = item.imageBlob || item.imageDataUrl || item.imageBase64 || null;
      const audInput = item.audioBlob || item.audioDataUrl || item.audioBase64 || null;
      const imageKey = item.imageKey || item.imageId || '';
      const audioKey = item.audioKey || item.audioId || '';
      if (imgInput && isEmptyMediaInput(imgInput)) {
        return { ok: false, error: '图片素材为空 (0 B)' };
      }
      if (audInput && isEmptyMediaInput(audInput)) {
        return { ok: false, error: '音频素材为空 (0 B)' };
      }
      if ((!imgInput && !imageKey) || (!audInput && !audioKey)) {
        return { ok: false, error: '缺少图片或音频素材' };
      }
      return {
        ok: true,
        item,
        batchMeta,
        idx,
        audioDurationSec,
        imgInput,
        audInput,
        imageKey,
        audioKey
      };
    }

    async function materializeValidatedTask(v) {
      const p = v.item;
      const batchMeta = v.batchMeta || {};
      const id = p.id || `heygen_${now()}_${Math.random().toString(36).slice(2, 7)}`;
      let imageKey = v.imageKey;
      let audioKey = v.audioKey;
      const writtenKeys = [];
      try {
        if (v.imgInput && db && typeof db.putImage === 'function') {
          imageKey = `hg_img_${id}`;
          await db.putImage(imageKey, v.imgInput);
          writtenKeys.push(imageKey);
        }
        if (v.audInput && db && typeof db.putImage === 'function') {
          audioKey = `hg_aud_${id}`;
          await db.putImage(audioKey, v.audInput);
          writtenKeys.push(audioKey);
        }
      } catch (err) {
        for (const k of writtenKeys) {
          if (db && typeof db.deleteImage === 'function') {
            await db.deleteImage(k).catch(function () {});
          }
        }
        throw err;
      }
      const expr = p.expressiveMotion != null ? Boolean(p.expressiveMotion) : (p.expressive != null ? Boolean(p.expressive) : true);
      const segNo = Number(p.segNo || p.segIndex || batchMeta.segNo || (v.idx + 1) || 1);
      const task = {
        id,
        platform: 'heygen',
        batchId: p.batchId || batchMeta.batchId || `heygen_b_${now()}`,
        batchName: p.batchName || batchMeta.batchName || p.title || p.name || 'HeyGen',
        productId: p.productId || id,
        productName: p.productName || batchMeta.productName || p.title || p.name || 'HeyGen',
        segNo,
        title: p.title || p.name || id,
        filename: p.filename || `${id}.mp4`,
        aspect: p.aspect || '9:16',
        mode: 'standard',
        resolution: String(p.resolution || batchMeta.resolution || '').trim() || '720p',
        model: String(p.model || batchMeta.model || '').trim(),
        imageKey,
        imageId: imageKey,
        audioKey,
        audioId: audioKey,
        audioDurationSec: v.audioDurationSec,
        expressive: expr,
        expressiveMotion: expr,
        deliveryMode: p.deliveryMode || batchMeta.deliveryMode || getDefaultDeliveryMode(),
        driveAutoUpload: p.driveAutoUpload != null ? !!p.driveAutoUpload : isDriveAutoUpload(),
        remoteOwned: !!(p.remoteOwned || batchMeta.remoteOwned),
        status: 'queued',
        stage: '排队中',
        accountId: '',
        videoId: '',
        remoteId: '',
        videoUrl: '',
        outputUrl: '',
        outputPath: '',
        driveUrl: '',
        error: '',
        submittedAt: 0,
        createdAt: now(),
        updatedAt: now(),
        completedAt: 0
      };
      return { task, writtenKeys };
    }

    async function addTask(payload) {
      const p = payload || {};
      const list = Array.isArray(p.items) ? p.items : (Array.isArray(p.segments) ? p.segments : null);
      if (list) {
        if (!list.length) return { ok: false, error: '缺少提交任务项' };
        const batchId = p.batchId || `heygen_b_${now()}_${Math.random().toString(36).slice(2, 6)}`;
        const batchMeta = {
          batchId,
          batchName: p.batchName || p.name || 'HeyGen',
          productId: p.productId || batchId,
          productName: p.productName || p.batchName || p.name || 'HeyGen',
          resolution: String(p.resolution || '').trim(),
          model: String(p.model || '').trim(),
          deliveryMode: p.deliveryMode || getDefaultDeliveryMode(),
          remoteOwned: !!p.remoteOwned
        };
        // Full batch pre-validation before any DB write or tasks mutation (zero partial batch leak)
        const validated = [];
        for (let i = 0; i < list.length; i++) {
          const v = validateTaskItemInput(list[i] || {}, batchMeta, i);
          if (!v.ok) return { ok: false, error: v.error };
          validated.push(v);
        }
        const materialized = [];
        try {
          for (const v of validated) {
            materialized.push(await materializeValidatedTask(v));
          }
        } catch (err) {
          for (const m of materialized) {
            for (const k of m.writtenKeys) {
              if (db && typeof db.deleteImage === 'function') await db.deleteImage(k).catch(function () {});
            }
          }
          return { ok: false, error: (err && err.message) || '素材写入失败' };
        }
        const created = [];
        for (const m of materialized) {
          tasks.push(m.task);
          created.push(sanitizeTaskForStorage(m.task));
        }
        await saveTasks();
        pump();
        return {
          ok: true,
          batchId,
          addedCount: created.length,
          taskIds: created.map(t => t.id),
          tasks: created,
          task: created[0]
        };
      }
      const v = validateTaskItemInput(p, {}, 0);
      if (!v.ok) return { ok: false, error: v.error };
      const { task } = await materializeValidatedTask(v);
      tasks.push(task);
      await saveTasks();
      pump();
      return { ok: true, task: sanitizeTaskForStorage(task), taskIds: [task.id], addedCount: 1, batchId: task.batchId };
    }

    async function removeTaskAssets(task) {
      if (!db || typeof db.deleteImage !== 'function') return;
      if (task.imageKey) await db.deleteImage(task.imageKey).catch(function () {});
      if (task.audioKey) await db.deleteImage(task.audioKey).catch(function () {});
    }

    async function dispatch(opOrMsg, payload) {
      await init();
      const isMsgObj = opOrMsg && typeof opOrMsg === 'object';
      const op = isMsgObj ? String(opOrMsg.op || '').trim() : String(opOrMsg || '').trim();
      const p = isMsgObj ? opOrMsg : (payload || {});
      const aid = p.id || p.accountId || '';
      switch (op) {
        case 'state': {
          const st = await getState();
          return Object.assign({ ok: true, state: st }, st);
        }
        case 'add':
          return addTask(p);
        case 'check':
          return checkAccount(aid);
        case 'checkAccounts': {
          const ids = Array.isArray(p.ids) && p.ids.length
            ? p.ids
            : (aid ? [aid] : accounts.map(a => a.id));
          const results = [];
          const checkedAccounts = [];
          for (const tid of ids) {
            const r = await checkAccount(tid);
            results.push(r);
            if (r && r.account) checkedAccounts.push(r.account);
          }
          return { ok: true, results, accounts: checkedAccounts };
        }
        case 'checkAll': {
          const results = [];
          for (const acc of accounts) results.push(await checkAccount(acc.id));
          return { ok: true, results };
        }
        case 'openAccount':
          return heygenWeb.openHeyGenAccountTab(aid);
        case 'closeAccount':
          return heygenWeb.closeHeyGenAccountTab(aid);
        case 'enable':
        case 'disable':
        case 'enableAccount':
        case 'enableAccounts': {
          const targetIds = Array.isArray(p.ids) && p.ids.length ? p.ids : (aid ? [aid] : []);
          if (!targetIds.length) return { ok: false, error: 'account_not_found' };
          const en = op === 'disable' ? false : (op === 'enable' ? true : p.enabled !== false);
          let lastAcc = null;
          for (const tid of targetIds) {
            const acc = findAccount(tid);
            if (acc) {
              acc.enabled = en;
              lastAcc = acc;
            }
          }
          if (!lastAcc) return { ok: false, error: 'account_not_found' };
          await saveAccounts();
          if (en) pump();
          return { ok: true, account: lastAcc };
        }
        case 'markUnusable': {
          const acc = findAccount(aid);
          if (!acc) return { ok: false, error: 'account_not_found' };
          if (p.value === false) {
            acc.status = acc.quotaRemaining > 0 ? 'ready' : 'quota_exhausted';
            acc.lastError = '';
            acc.failReason = '';
            acc.reloginFailCount = 0;
            acc.reloginCooldownUntil = 0;
          } else {
            acc.status = 'noAccess';
            acc.lastError = String(p.note || '手动标记不能用');
            acc.failReason = acc.lastError;
          }
          await saveAccounts();
          if (p.value === false) pump();
          return { ok: true, account: acc };
        }
        case 'clearCooldown': {
          const acc = findAccount(aid);
          if (!acc) return { ok: false, error: 'account_not_found' };
          acc.cooldownUntil = 0;
          acc.reloginCooldownUntil = 0;
          acc.reloginFailCount = 0;
          acc.lastError = '';
          acc.failReason = '';
          if (acc.status === 'cooldown' || acc.status === 'noAccess') {
            acc.status = acc.quotaRemaining > 0 ? 'ready' : 'quota_exhausted';
          }
          await saveAccounts();
          pump();
          return { ok: true, account: acc };
        }
        case 'resetQuota': {
          const acc = findAccount(aid);
          if (!acc) return { ok: false, error: 'account_not_found' };
          const t = now();
          acc.quotaMonth = utcMonthKey(t);
          acc.quotaUsed = 0;
          acc.quotaRemaining = acc.quotaLimit || DEFAULT_QUOTA_LIMIT;
          acc.quotaResetAt = nextUtcMonthStart(t);
          acc.nextProbeAt = 0;
          acc.quotaSource = 'local';
          acc.lastError = '';
          acc.failReason = '';
          if (acc.status === 'quota_exhausted') acc.status = 'ready';
          await saveAccounts();
          pump();
          return { ok: true, account: acc };
        }
        case 'keepAlive':
          return heygenWeb.keepAliveHeyGenSession(aid);
        case 'stopLogin': {
          reloginStopRequested = true;
          reloginQueue.length = 0;
          bgReloginQueue.length = 0;
          manualReloginIds.clear();
          notifyChanged('accounts');
          return { ok: true };
        }
        case 'autoLogin': {
          reloginStopRequested = false;
          const explicitIds = Array.isArray(p.ids) && p.ids.length ? p.ids : (aid ? [aid] : []);
          const ids = explicitIds.length
            ? explicitIds
            : accounts.filter(a => a.status === 'auth_required' || a.status === 'signedOut' || a.status === 'loginFailed').map(a => a.id);
          if (explicitIds.length === 1) {
            const singleAcc = findAccount(explicitIds[0]);
            if (singleAcc) {
              const holder = findActiveHolder(singleAcc.id, resolveEmailKey(singleAcc));
              if (holder && holder.platformId) {
                return { ok: false, error: `容器正在 ${holder.platformId} 运行中，请稍后` };
              }
            }
          }
          for (const tid of ids) {
            if (tid) {
              manualReloginIds.add(tid);
              if (!reloginActiveIds.has(tid) && !reloginQueue.includes(tid)) reloginQueue.push(tid);
            }
          }
          if (explicitIds.length || p.clearFailed) {
            for (const tid of ids) {
              const acc = findAccount(tid);
              if (acc) {
                acc.cooldownUntil = 0;
                acc.reloginFailCount = 0;
                acc.reloginCooldownUntil = 0;
                if (p.clearFailed) {
                  acc.lastError = '';
                  acc.failReason = '';
                }
              }
            }
            await saveAccounts();
          }
          processReloginQueue();
          notifyChanged('accounts');
          return { ok: true };
        }
        case 'setKeepAlive': {
          const en = typeof p.enabled === 'boolean' ? p.enabled : p.keepAliveEnabled;
          const days = Number(p.intervalDays || p.keepAliveIntervalDays);
          if (typeof en === 'boolean') settings.keepAliveEnabled = en;
          if (days > 0) settings.keepAliveIntervalDays = days;
          await saveSettings();
          return { ok: true, settings };
        }
        case 'dropImagesAndRetry':
          return { ok: false, error: 'HeyGen 数字人任务必须保留人物底图，无法去图重投' };
        case 'retry':
        case 'confirmRetry': {
          const t = findTask(p.id);
          if (!t) return { ok: false, error: 'task_not_found' };
          t.policy = false;
          t.policyBlocked = false;
          t.policyKind = '';
          t.policyBadge = '';
          t.remediationHint = '';
          t.status = 'queued';
          t.stage = '排队中';
          t.submittedAt = 0;
          t.error = '';
          t.errorCode = '';
          t.cloudPending = false;
          t.cloudError = '';
          await saveTasks();
          pump();
          return { ok: true, task: sanitizeTaskForStorage(t) };
        }
        case 'cancel': {
          const t = findTask(p.id);
          if (!t) return { ok: false, error: 'task_not_found' };
          if (activeTasks.has(t.id)) {
            cancelledTasks.add(t.id);
            try { getScheduler()?.wakeWaiters?.('cancel'); } catch (_) {}
          } else {
            t.status = 'cancelled';
            await saveTasks();
            syncIdleTimers();
          }
          return { ok: true };
        }
        case 'remove':
        case 'delete': {
          const tid = p.id || p.taskId || '';
          const idx = tasks.findIndex(t => t.id === tid);
          if (idx === -1) return { ok: false, error: 'task_not_found' };
          if (activeTasks.has(tid)) return { ok: false, error: 'task_running' };
          const [removed] = tasks.splice(idx, 1);
          cloudRetryMap.delete(tid);
          await removeTaskAssets(removed);
          await saveTasks();
          syncIdleTimers();
          return { ok: true };
        }
        case 'redownload': {
          const t = findTask(p.id);
          if (!t || (!t.videoUrl && !t.videoId)) return { ok: false, error: 'no_video_to_redownload' };
          let dlRes = null;
          if (t.videoUrl && browserApi && browserApi.downloads && typeof browserApi.downloads.download === 'function') {
            dlRes = { ok: true, videoUrl: t.videoUrl };
          } else {
            dlRes = await heygenWeb.downloadHeyGenVideo(t.accountId || (accounts[0] && accounts[0].id), {
              videoId: t.videoId,
              videoUrl: t.videoUrl,
              taskId: t.id,
              filename: t.filename
            });
            if (!dlRes || !dlRes.ok) return { ok: false, error: (dlRes && dlRes.error) || 'redownload_failed' };
          }
          const deliv = await deliverVideo(t, dlRes);
          const localPath = (deliv && deliv.localPath) || dlRes.localPath || t.outputPath || '';
          t.file = localPath;
          t.filePath = localPath;
          t.localFile = localPath;
          t.outputPath = localPath;
          t.stage = '已完成';
          t.driveUrl = (deliv && (deliv.driveViewUrl || deliv.driveUrl)) || t.driveUrl;
          if (deliv && deliv.driveViewUrl) t.driveViewUrl = deliv.driveViewUrl;
          if (deliv && deliv.driveFileId) t.driveFileId = deliv.driveFileId;
          t.cloudVideoUrl = (deliv && (deliv.cloudVideoUrl || deliv.url)) || t.cloudVideoUrl || '';
          await saveTasks();
          return { ok: true, task: sanitizeTaskForStorage(t) };
        }
        case 'redo': {
          const tid = p.id || p.of || '';
          const t = findTask(tid);
          if (!t) return { ok: false, error: 'task_not_found' };
          t.policy = false;
          t.policyBlocked = false;
          t.policyKind = '';
          t.policyBadge = '';
          t.remediationHint = '';
          t.status = 'queued';
          t.stage = '排队中';
          t.triedAccounts = [];
          t.startedAt = 0;
          t.submittedAt = 0;
          t.videoId = '';
          t.remoteId = '';
          t.videoUrl = '';
          t.outputUrl = '';
          t.outputPath = '';
          t.file = '';
          t.filePath = '';
          t.localFile = '';
          t.cloudPending = false;
          t.cloudError = '';
          t.error = '';
          await saveTasks();
          pump();
          return { ok: true, task: sanitizeTaskForStorage(t) };
        }
        case 'clearDone': {
          const keep = [];
          for (const t of tasks) {
            if (t.status === 'done') {
              cloudRetryMap.delete(t.id);
              await removeTaskAssets(t);
            } else keep.push(t);
          }
          tasks = keep;
          await saveTasks();
          syncIdleTimers();
          return { ok: true };
        }
        case 'clearAll': {
          for (const t of tasks) {
            if (!activeTasks.has(t.id)) {
              cloudRetryMap.delete(t.id);
              await removeTaskAssets(t);
            }
          }
          tasks = tasks.filter(t => activeTasks.has(t.id));
          await saveTasks();
          syncIdleTimers();
          return { ok: true };
        }
        case 'setRunning':
          settings.running = !!p.running;
          if (!settings.running) {
            bgReloginQueue.length = 0;
            if (pumpTimer) {
              clearTimeout(pumpTimer);
              pumpTimer = null;
            }
            if (cooldownTimer) {
              clearTimeout(cooldownTimer);
              cooldownTimer = null;
            }
            if (keepAliveTimer) {
              clearInterval(keepAliveTimer);
              keepAliveTimer = null;
            }
            try {
              const s = getScheduler();
              if (s && typeof s.notifyPause === 'function') s.notifyPause();
              else if (s && typeof s.wakeWaiters === 'function') s.wakeWaiters('pause');
            } catch (_) {}
          }
          await saveSettings();
          if (settings.running) pump();
          else syncIdleTimers();
          return { ok: true, settings };
        default:
          return { ok: false, error: `unknown_op:${op}` };
      }
    }

    function disconnect() {
      if (keepAliveTimer) { clearInterval(keepAliveTimer); keepAliveTimer = null; }
      if (pumpTimer) { clearTimeout(pumpTimer); pumpTimer = null; }
      if (cooldownTimer) { clearTimeout(cooldownTimer); cooldownTimer = null; }
      if (cloudRetryTimer) { clearTimeout(cloudRetryTimer); cloudRetryTimer = null; }
      if (saveTasksTimer) { clearTimeout(saveTasksTimer); saveTasksTimer = null; }
      if (prefsSyncTimer) { clearTimeout(prefsSyncTimer); prefsSyncTimer = null; }
      try {
        if (browserApi && browserApi.storage && browserApi.storage.onChanged && browserApi.storage.onChanged.removeListener) {
          browserApi.storage.onChanged.removeListener(onPrefsStorageChanged);
        }
      } catch (_) {}
    }

    return {
      init,
      connect: () => init().catch(function () {}),
      disconnect,
      activeCount: () => activeTasks.size,
      pump,
      pumpKeepAlive,
      enqueueRelogin,
      syncContainers,
      syncAccounts: syncContainers,
      getState,
      dispatch
    };
  }

  root.BAMHeyGenTasks = { createHeyGenTasks };
})(typeof globalThis === 'object' ? globalThis : this);
