/* ChatGPT Image (gpt) independent task scheduler + Google-SSO login queue.
 * Shares Firefox container pool & KeePass/Vault credentials via sharedPool,
 * maintains daily 10-image soft quota ledger, balanced LRU selection,
 * 8-layer anti-risk protections, and non-image auto-receipt loop. */
(function (root) {
  'use strict';

  const GPT_ACCOUNTS_KEY = 'gptAccounts';
  const GPT_SETTINGS_KEY = 'gptSettings';
  const uid = () => 'gpt_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const cleanName = s => String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\.+$/, '').trim().slice(0, 60) || 'image';

  function createGptTasks(api, runner, sharedPool, opts = {}) {
    const DB = opts.db || root.BAMFlowDB;
    const rawCloudDeliver = opts.cloudDeliver || null;
    const invokeCloudDeliver = typeof rawCloudDeliver === 'function'
      ? rawCloudDeliver
      : (rawCloudDeliver && typeof rawCloudDeliver.deliverRemoteUrl === 'function'
        ? (t, u, ex) => rawCloudDeliver.deliverRemoteUrl(t, u, ex)
        : null);
    const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    const todayStr = () => new Date(now()).toDateString();

    const DEFAULT_DAILY_QUOTA = 4;
    const ACCOUNT_GAP = opts.accountGapMs ?? 60000;
    const LOGIN_COOLDOWN_MS = opts.loginCooldownMs ?? 120000;
    const BREAKER_WINDOW_MS = opts.breakerWindowMs ?? (5 * 60 * 1000);
    const BREAKER_THRESHOLD = opts.breakerThreshold ?? 2;
    const BREAKER_COOLDOWN_MS = opts.breakerCooldownMs ?? (5 * 60 * 1000);
    const SAME_IP_CAP = opts.sameIpCap ?? 0; // 0 = disabled by default, respect user's concurrency choice
    const BG_AUTO_RELOGIN_CAP = 1;
    const LOGIN_QUEUE_CONCURRENCY = Math.max(1, Math.min(3, Number(opts.loginConcurrency) || 3));
    const CHECK_QUEUE_CONCURRENCY = Math.max(1, Math.min(4, Number(opts.checkConcurrency) || 4));
    const IDLE_POLL_INTERVAL_MS = 4000;

    let accounts = {};
    let settings = {
      running: false,
      concurrency: 4,
      concurrencyCustomized: false,
      defaultDailyQuota: DEFAULT_DAILY_QUOTA,
      enableNudge: true
    };
    let queueCache = null;
    let queueDirty = true;
    const active = new Map(); // taskId -> accountId
    const workJobs = new Map();
    const pauseReq = new Set();
    const stopReq = new Set();
    const removeReq = new Set();
    let tickRunning = false;
    let tickRequested = false;
    let pollTimer = null;
    let wakeUnsub = null;
    let tabUpdateListener = null;

    async function acquireSchedulerLease(req, leaseOpts = {}) {
      const sched = root.BAMGlobalScheduler;
      if (!sched) return { ok: true, lease: null };
      if (typeof sched.acquire === 'function') return sched.acquire(req, leaseOpts);
      if (typeof sched.tryAcquire === 'function') return sched.tryAcquire(req);
      return { ok: true, lease: null };
    }
    function globalConcurrencyCap() {
      const sc = Number(sharedPool?.getSettings?.()?.concurrency);
      if (Number.isFinite(sc) && sc > 0) return sc;
      const c = Number(settings.concurrency);
      return Number.isFinite(c) && c > 0 ? c : 4;
    }
    function effectiveRunCap() {
      const poolCap = typeof sharedPool?.cap === 'function' ? Number(sharedPool.cap()) : NaN;
      const localCap = Number(settings.concurrency);
      if (settings.concurrencyCustomized && Number.isFinite(localCap) && localCap > 0) {
        if (Number.isFinite(poolCap) && poolCap > 0) return Math.min(poolCap, localCap);
        return localCap;
      }
      if (Number.isFinite(poolCap) && poolCap > 0) return poolCap;
      return globalConcurrencyCap();
    }
    function adaptiveGapBounds() {
      const c = globalConcurrencyCap();
      if (c <= 5) return [2500, 5000];
      if (c <= 10) return [1600, 3200];
      return [1000, 2200];
    }

    let unusualEvents = [];
    let breakerOpenUntil = 0;
    const isBreakerOpen = () => now() < breakerOpenUntil;

    const notify = (scope = 'accounts') => {
      try {
        api?.runtime?.sendMessage?.({ event: 'bam.state.dirty', scope, platform: 'gpt' }).catch?.(() => {});
      } catch (_) {}
    };
    const lg = (lvl, stage, a, t, summary, detail) => {
      try { sharedPool?.log?.(lvl, stage, a, t, summary, detail); } catch (_) {}
      try { opts.log?.(lvl, summary, { stage, acct: a?.id, task: t?.id, detail }); } catch (_) {}
    };
    const meta = () => root.BAMPlatforms?.gpt;
    const sleep = ms => new Promise(r => setTimeout(r, ms));

    function recordBreakerEvent(id, a, reason) {
      const t = now();
      if (!id) return;
      unusualEvents = unusualEvents.filter(ev => t - ev.at <= BREAKER_WINDOW_MS);
      unusualEvents.push({ id, at: t });
      const distinct = new Set(unusualEvents.map(ev => ev.id)).size;
      if (distinct >= BREAKER_THRESHOLD && t >= breakerOpenUntil) {
        breakerOpenUntil = t + BREAKER_COOLDOWN_MS;
        unusualEvents = [];
        const mins = Math.round(BREAKER_COOLDOWN_MS / 60000 * 10) / 10;
        lg('warn', 'gpt-breaker', a, null, `ChatGPT 批量风控熔断：5 分钟内 ${distinct} 个不同账号触发${reason || '异常/验证'}，自动冷却 ${mins} 分钟`);
      }
    }

    function ensureDayRollover(a) {
      const today = todayStr();
      if (a.dailyDay !== today) {
        a.dailyDay = today;
        a.dailyUsed = 0;
      }
      return a;
    }

    function effectiveQuota(a) {
      const q = Number(a?.dailyQuota);
      if (a?.dailyQuota != null && a?.dailyQuota !== '' && Number.isFinite(q) && q >= 0) return q;
      const def = Number(settings.defaultDailyQuota);
      return Number.isFinite(def) && def >= 0 ? def : DEFAULT_DAILY_QUOTA;
    }

    async function saveAccounts() {
      const sanitized = {};
      for (const [id, a] of Object.entries(accounts)) {
        if (!a || !id) continue;
        const persistedStatus = (a.status === 'busy' || a.status === 'loggingIn')
          ? (a.loggedIn ? 'ok' : 'unknown')
          : a.status;
        sanitized[id] = {
          ...a,
          status: persistedStatus,
          busy: false,
          loggingIn: false
        };
      }
      await DB.set(GPT_ACCOUNTS_KEY, sanitized);
    }

    async function saveSettings() {
      await DB.set(GPT_SETTINGS_KEY, settings);
    }

    let recycledIds = new Set();
    let hasSyncedContainers = false;
    let linkedIds = new Set();
    const isLinkedAccount = id => !hasSyncedContainers || linkedIds.has(id);

    async function refreshRecycledIds() {
      const next = new Set();
      let prefs = {};
      if (api?.storage?.local?.get) {
        try {
          const stored = await api.storage.local.get('bam_rebuild_prefs').catch(() => ({}));
          if (stored?.bam_rebuild_prefs && typeof stored.bam_rebuild_prefs === 'object') {
            prefs = stored.bam_rebuild_prefs;
          }
          const pAccts = prefs.accounts;
          if (pAccts && typeof pAccts === 'object') {
            for (const [cid, metaObj] of Object.entries(pAccts)) {
              if (metaObj?.recycled === true) next.add(cid);
            }
          }
        } catch (_) {}
      }
      recycledIds = next;
      return { recycled: recycledIds, prefs };
    }

    async function syncContainers(resetBusy = false) {
      const cs = await api?.contextualIdentities?.query?.({}).catch(() => null);
      if (!Array.isArray(cs)) return;
      const { prefs } = await refreshRecycledIds();
      const ids = new Set(cs.map(c => c.cookieStoreId).filter(Boolean));
      const knownEmails = root.BAMContainerCoordinator?.getAllKnownEmails?.() || {};
      const eligibleContainers = typeof root.BAMPlatformRegistry?.listEligibleContainers === 'function'
        ? root.BAMPlatformRegistry.listEligibleContainers('gpt', cs, prefs, knownEmails)
        : cs.filter(c => c && c.cookieStoreId && !recycledIds.has(c.cookieStoreId));
      const wasSynced = hasSyncedContainers;
      const prevLinked = linkedIds;
      hasSyncedContainers = true;
      linkedIds = new Set(eligibleContainers.map(c => c.cookieStoreId).filter(Boolean));
      let membershipChanged = !wasSynced || prevLinked.size !== linkedIds.size;
      if (!membershipChanged) {
        for (const lid of linkedIds) {
          if (!prevLinked.has(lid)) { membershipChanged = true; break; }
        }
      }
      let dirty = false;
      for (const c of eligibleContainers) {
        const id = c.cookieStoreId;
        if (!accounts[id]) {
          accounts[id] = {
            id,
            name: c.name || id,
            proxy: c.proxy || null,
            enabled: true,
            status: 'unknown',
            loggedIn: false,
            dailyQuota: null,
            dailyUsed: 0,
            dailyDay: todayStr(),
            cooldownUntil: 0,
            lastGptUsed: 0,
            loginCooldownUntil: 0,
            chatTurnCount: 0,
            chatUrl: '',
            error: '',
            note: '',
            busy: false
          };
          dirty = true;
        } else {
          const a = accounts[id];
          if (a.name !== c.name && c.name) { a.name = c.name; dirty = true; }
          if (c.proxy !== undefined && a.proxy !== c.proxy) { a.proxy = c.proxy; dirty = true; }
          if (resetBusy) {
            if (a.busy) { a.busy = false; dirty = true; }
            if (a.loggingIn) { a.loggingIn = false; dirty = true; }
            if (a.status === 'loggingIn' || a.status === 'busy') {
              a.status = (a.loggedIn || a.everLoggedIn) ? 'ok' : 'unknown';
              dirty = true;
            }
          }
          ensureDayRollover(a);
        }
      }
      if (resetBusy) {
        for (const id of Object.keys(accounts)) {
          if (ids.has(id) && !linkedIds.has(id) && accounts[id]) {
            if (accounts[id].busy) { accounts[id].busy = false; dirty = true; }
            if (accounts[id].loggingIn) { accounts[id].loggingIn = false; dirty = true; }
            if (accounts[id].status === 'loggingIn' || accounts[id].status === 'busy') {
              accounts[id].status = (accounts[id].loggedIn || accounts[id].everLoggedIn) ? 'ok' : 'unknown';
              dirty = true;
            }
          }
        }
      }
      for (const id of Object.keys(accounts)) {
        if (!ids.has(id)) { delete accounts[id]; dirty = true; }
      }
      if (typeof loginQueue !== 'undefined' && Array.isArray(loginQueue?.waiting)) {
        for (let i = loginQueue.waiting.length - 1; i >= 0; i--) {
          const wid = loginQueue.waiting[i];
          if (recycledIds.has(wid) || !isLinkedAccount(wid)) loginQueue.waiting.splice(i, 1);
        }
      }
      if (dirty) await saveAccounts();
      return Boolean(dirty || membershipChanged);
    }

    const loaded = (async () => {
      try {
        await sharedPool?.ready?.();
        const [savedAcc, savedSet, list] = await Promise.all([
          DB.get(GPT_ACCOUNTS_KEY),
          DB.get(GPT_SETTINGS_KEY),
          DB.allGptTasks ? DB.allGptTasks() : Promise.resolve([])
        ]);
        if (savedAcc && typeof savedAcc === 'object') accounts = savedAcc;
        if (savedSet && typeof savedSet === 'object') {
          settings = { ...settings, ...savedSet, running: false };
          if (savedSet.defaultDailyQuota === 10 && !savedSet.dailyQuotaCustomized) {
            settings.defaultDailyQuota = DEFAULT_DAILY_QUOTA;
          }
        }
        await syncContainers(true);
        const interrupted = [];
        for (const t of (list || [])) {
          if (!t || !['running', 'preparing', 'submitting', 'generating', 'downloading'].includes(t.status)) continue;
          const mediaUrl = String(t.imageUrl || t.mediaUrl || t.outputUrl || '').trim();
          const remoteId = String(t.remoteId || t.conversationId || '').trim();
          if (mediaUrl && /^https?:\/\//i.test(mediaUrl)) {
            t.status = 'queued';
            t.stage = '重启恢复：已有成图链接，待直连交付';
            t.resumeDeliveryUrl = mediaUrl;
            t.updatedAt = now();
            interrupted.push(t);
          } else if (remoteId) {
            t.status = 'queued';
            t.stage = '重启恢复：续接远端任务轮询';
            t.resumeRemoteId = remoteId;
            t.updatedAt = now();
            interrupted.push(t);
          } else if (Number(t.submittedAt || 0) > 0) {
            t.status = 'crash_uncertain';
            t.stage = '中断待确认（重启前已提交，请确认是否重试）';
            t.error = '重启前已提交但未记录远端任务 ID，为防重复扣费已停止自动重投，请确认后手动重试';
            t.account = null;
            t.accountId = '';
            t.accountName = '';
            t.updatedAt = now();
            interrupted.push(t);
          } else {
            t.status = 'queued';
            t.stage = '重启后自动重新排队';
            t.account = null;
            t.accountId = '';
            t.accountName = '';
            t.updatedAt = now();
            interrupted.push(t);
          }
        }
        if (interrupted.length && DB.putGptTasks) await DB.putGptTasks(interrupted);
        queueCache = list || [];
        queueDirty = false;
        // Close any leftover background ChatGPT generation tabs from previous sessions
        if (api?.tabs?.query && api?.tabs?.remove) {
          const orphanTabs = await api.tabs.query({ url: ['https://chatgpt.com/*', 'https://auth.openai.com/*'] }).catch(() => []);
          for (const tab of orphanTabs) {
            if (!String(tab?.cookieStoreId || '').startsWith('firefox-container-')) continue;
            await closeIdleWorkerTab(tab);
          }
        }
      } catch (e) {
        console.warn('ChatGPT 调度器初始化失败', e);
      }
    })();

    async function allTasks() {
      await loaded;
      if (!queueDirty && Array.isArray(queueCache)) return queueCache;
      queueCache = DB.allGptTasks ? await DB.allGptTasks() : [];
      queueDirty = false;
      return queueCache;
    }

    async function saveTask(task) {
      if (DB.putGptTask) await DB.putGptTask(task);
      queueDirty = true;
      notify('tasks');
      return task;
    }

    async function updateTask(task, patch, msg) {
      Object.assign(task, patch, { updatedAt: now() });
      if (msg) {
        task.lastLog = new Date(now()).toTimeString().slice(0, 8) + ' ' + msg;
        task.log = [...(task.log || []), task.lastLog].slice(-50);
      }
      await saveTask(task);
      return task;
    }

    function taskImages(task) {
      if (Array.isArray(task.imageIds) && task.imageIds.length) return task.imageIds.filter(Boolean).slice(0, 10);
      return [task.imageId, task.endImageId, task.image3Id, task.image4Id].filter(Boolean).slice(0, 10);
    }

    async function loadTaskAssets(task) {
      const ids = taskImages(task);
      const out = [];
      for (const id of ids) {
        const rec = await DB.getImage(id);
        if (!rec?.blob) throw Object.assign(Error('参考图片已丢失（请删掉重建）'), { stage: 'prepare', fatal: true });
        const buf = await rec.blob.arrayBuffer();
        const bytes = new Uint8Array(buf);
        if (bytes.byteLength === 0) {
          throw Object.assign(Error('参考图片为空文件（0 字节）'), { stage: 'prepare', fatal: true });
        }
        if (bytes.byteLength >= 12) {
          const head = String.fromCharCode(...bytes.subarray(0, 16)).trim().toLowerCase();
          if (head.startsWith('<!doctype') || head.startsWith('<html')) {
            throw Object.assign(Error('参考图片内容无效（HTML 错误页）'), { stage: 'prepare', fatal: true });
          }
        }
        const CHUNK = 0x8000;
        const parts = [];
        for (let i = 0; i < bytes.length; i += CHUNK) {
          parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK)));
        }
        out.push({
          id,
          name: rec.name || 'image.png',
          type: rec.type || rec.blob.type || 'image/png',
          base64: btoa(parts.join(''))
        });
      }
      return out;
    }

    function proxyKeyOf(a) {
      if (sharedPool?.proxyKey) return sharedPool.proxyKey(a);
      const p = a && a.proxy;
      return p ? String(p).trim().toLowerCase() : 'direct';
    }

    function busyForProxy(key) {
      let c = 0;
      for (const other of Object.values(accounts)) {
        if (other && other.busy && proxyKeyOf(other) === key) c++;
      }
      return c;
    }

    function canTakeAccount(id, a, task, nowMs) {
      if (!a || recycledIds.has(id) || !isLinkedAccount(id) || a.enabled === false || a.busy) return false;
      if (a.cooldownUntil && nowMs >= a.cooldownUntil) {
        if (a.status === 'unusual') {
          a.status = (a.loggedIn || a.everLoggedIn) ? 'ok' : 'unknown';
          if (/异常活动/.test(String(a.note || ''))) a.note = '';
        }
        a.cooldownUntil = 0;
        void saveAccounts().catch(() => {});
      }
      if (['bad', 'signedOut', 'unusual', 'attention', 'noAccess', 'loginFailed', 'disabled'].includes(a.status)) return false;
      if (!a.loggedIn && !['ok', 'loggedIn', 'healthy'].includes(a.status)) return false;
      const knownMail = a.email || root.BAMContainerCoordinator?.getKnownEmail?.(id) || '';
      if (root.BAMGlobalScheduler?.isContainerBusy?.(id, knownMail)) return false;
      if (root.BAMContainerCoordinator?.isBusyElsewhere?.(id, knownMail, 'gpt')) return false;
      if (sharedPool?.isContainerBusy?.(id)) return false;
      if (a.cooldownUntil && nowMs < a.cooldownUntil) return false;
      if (a.loginCooldownUntil && nowMs < a.loginCooldownUntil) return false;
      if (nowMs - (a.lastGptUsed || 0) < ACCOUNT_GAP) return false;
      if (SAME_IP_CAP > 0 && busyForProxy(proxyKeyOf(a)) >= SAME_IP_CAP) return false;
      ensureDayRollover(a);
      if ((a.dailyUsed || 0) >= effectiveQuota(a)) return false;
      if (task?.avoid && task.avoid.includes(id)) return false;
      return true;
    }

    async function closeIdleWorkerTab(tab) {
      if (tab?.id == null || tab.pinned || tab.active || !api.sessions?.getTabValue) return;
      if (!/^https:\/\/(chatgpt\.com|auth\.openai\.com)\//i.test(tab.url || '')) return;
      const mark = await api.sessions.getTabValue(tab.id, 'bamWorker').catch(() => null);
      if (mark !== '1') return;
      const fresh = api.tabs.get ? await api.tabs.get(tab.id).catch(() => null) : tab;
      if (!fresh || fresh.active || fresh.pinned || fresh.url !== tab.url) return;
      await api.tabs.remove(tab.id).catch(() => {});
    }

    async function cleanupContainerWorkerTabs(id, keepTabId = null) {
      if (!api?.tabs?.query || !api?.tabs?.remove) return;
      const cTabs = await api.tabs.query({ cookieStoreId: id }).catch(() => []);
      for (const tab of cTabs) {
        if (tab?.id !== keepTabId) await closeIdleWorkerTab(tab);
      }
    }

    function pickAccount(task) {
      const nowMs = now();
      const entries = Object.entries(accounts).filter(([id, a]) => canTakeAccount(id, a, task, nowMs));
      if (!entries.length) return null;
      entries.sort(([idA, a], [idB, b]) => {
        const usedDiff = (a.dailyUsed || 0) - (b.dailyUsed || 0);
        if (usedDiff !== 0) return usedDiff;
        const lruDiff = (a.lastGptUsed || 0) - (b.lastGptUsed || 0);
        if (lruDiff !== 0) return lruDiff;
        return String(idA).localeCompare(String(idB));
      });
      return entries[0][0];
    }

    // globalConcurrencyCap defined above with adaptiveGapBounds (decoupled from Flow's breakerRecoveryUntil)

    async function runOne(id, task, leaseInfo = null) {
      const leaseId = leaseInfo?.lease?.leaseId || '';
      const leaseHb = leaseId && root.BAMGlobalScheduler?.renew
        ? setInterval(() => { try { root.BAMGlobalScheduler.renew(leaseId); } catch (_) {} }, 45_000)
        : null;
      leaseHb?.unref?.();
      const a = accounts[id];
      if (!a) {
        if (leaseHb) clearInterval(leaseHb);
        if (leaseId) { try { root.BAMGlobalScheduler?.release?.(leaseId); } catch (_) {} }
        return;
      }
      a.busy = true;
      a.lastGptUsed = now();
      active.set(task.id, id);
      let result = { ok: false, error: '未执行' };
      try {
        await saveAccounts();
        notify();
        await updateTask(task, {
          status: 'running',
          stage: '准备打开 ChatGPT',
          account: id,
          accountId: id,
          accountName: a.name || id,
          startedAt: task.startedAt > 0 ? task.startedAt : now(),
          error: ''
        }, `${a.name || id} 接管 ChatGPT 任务`);

        const batchDir = cleanName(task.batchName || 'ChatGPT');
        const prodStem = cleanName(task.productName || task.imageStem || task.id);
        const segStem = task.segmentName ? cleanName(task.segmentName) : '';
        const segIdx = String(task.segNo || 1).padStart(2, '0');
        const fileStem = (segStem && segStem !== prodStem)
          ? `${segIdx}_${segStem}`
          : ((task.segNo || 1) > 1 ? `${prodStem}_${segIdx}` : prodStem);
        const filenameBase = `ChatGPT/${batchDir}/${fileStem}_${String(task.copy || 1).padStart(2, '0')}`;

        const filename = `${filenameBase}.png`;
        task.filename = filename;
        const inheritedMode = typeof opts.getDefaultDeliveryMode === 'function'
          ? String(opts.getDefaultDeliveryMode() || '').trim().toLowerCase()
          : '';
        const effDeliveryMode = String(task.deliveryMode || inheritedMode || (task.remoteOwned ? 'cloud' : 'local')).trim().toLowerCase() || 'local';
        const cloudHook = invokeCloudDeliver ? ((url, extra = {}) => {
          const resolvedFilename = extra?.filename || task.filename || filename;
          const resolvedFile = extra?.file || task.file || resolvedFilename;
          task.filename = resolvedFilename;
          if (extra?.file) task.file = extra.file;
          return invokeCloudDeliver({
            ...task,
            account: id,
            accountId: id,
            deliveryMode: effDeliveryMode,
            filename: resolvedFilename,
            file: resolvedFile
          }, url, extra);
        }) : null;

        if (task.resumeDeliveryUrl && /^https?:\/\//i.test(task.resumeDeliveryUrl)) {
          const rUrl = task.resumeDeliveryUrl;
          await updateTask(task, { status: 'downloading', stage: '重启恢复：直连交付已有成图' }, '重启恢复直连交付');
          if (effDeliveryMode === 'cloud') {
            if (!cloudHook) throw Object.assign(Error('云端交付未配置'), { fatal: true });
            const cr = await cloudHook(rUrl, { filename, file: filename, skipLocal: true });
            const cUrl = cr?.cloudVideoUrl || cr?.url || '';
            const dView = cr?.driveViewUrl || cr?.driveUrl || '';
            if (!cUrl && !dView && !(cr?.handled && cr?.skipLocalDownload)) {
              throw Object.assign(Error('重启恢复云端交付失败：' + (cr?.error || '未返回云端链接')), { fatal: true });
            }
            result = { ok: true, file: '', filename, cloudOnly: true, cloudVideoUrl: cUrl, driveViewUrl: dView, driveDownloadUrl: cr?.driveDownloadUrl || '', driveFileId: cr?.driveFileId || '', url: rUrl };
          } else {
            let localFile = '';
            if (api?.downloads?.download) {
              const dlId = await api.downloads.download({ url: rUrl, filename, cookieStoreId: id, conflictAction: 'uniquify', saveAs: false });
              for (let i = 0; i < 300; i++) {
                const [d] = await api.downloads.search({ id: dlId }).catch(() => []);
                if (d?.state === 'complete') {
                  if (d.fileSize !== undefined && Number(d.fileSize) < 1024) throw Error('恢复下载文件过小或为空');
                  localFile = d.filename || filename;
                  break;
                }
                if (d?.state === 'interrupted') throw Error('恢复下载中断：' + (d.error || ''));
                await sleep(300);
              }
            }
            if (!localFile) throw Error('重启恢复下载失败');
            task.file = localFile;
            let cr = null;
            let cloudError = '';
            if (cloudHook && effDeliveryMode === 'both') {
              cr = await cloudHook(rUrl, { filename, file: localFile, skipLocal: false }).catch(e => { cloudError = String(e?.message || e); return null; });
            }
            result = {
              ok: true,
              file: localFile,
              filename,
              cloudOnly: false,
              cloudVideoUrl: cr?.cloudVideoUrl || cr?.url || '',
              driveViewUrl: cr?.driveViewUrl || cr?.driveUrl || '',
              driveDownloadUrl: cr?.driveDownloadUrl || '',
              driveFileId: cr?.driveFileId || '',
              ...(cloudError ? { cloudError, cloudPendingRetry: true } : {}),
              url: rUrl
            };
          }
        } else {
          const images = await loadTaskAssets(task);
          const needNewChat = !task.resumeRemoteId; // Strictly 1 task = 1 fresh chat unless resuming existing remoteId
          const resumeChatUrl = task.resumeRemoteId ? `https://chatgpt.com/c/${task.resumeRemoteId}` : '';

          const norm = meta()?.normalize || (s => s);
          const taskSettings = norm({ ...(task.settings || {}), imageCount: images.length });

          result = await runner.runJob({
            cookieStoreId: id,
            tabId: a.tabId || null,
            chatUrl: needNewChat ? '' : (resumeChatUrl || a.chatUrl),
            newChat: needNewChat,
            settings: taskSettings,
            aspect: task.aspect || taskSettings?.aspect || '自动',
            prompt: task.prompt,
            images,
            filename,
            batchName: batchDir,
            fileStem,
            copy: task.copy || 1,
            deliveryMode: effDeliveryMode,
            enableNudge: settings.enableNudge !== false,
            cloudDeliver: cloudHook,
            onBeforeSubmit: async info => {
              await updateTask(task, {
                status: 'submitting',
                stage: '提交中',
                submittedAt: Number(info?.submittedAt || now()),
                account: id,
                accountId: id
              }, '已落盘提交前状态');
            },
            stop: () => pauseReq.has(task.id) || stopReq.has(task.id) || removeReq.has(task.id),
            abort: () => stopReq.has(task.id) || removeReq.has(task.id)
          }, (text, patch = {}) => {
            if (patch && patch.tabId != null) a.tabId = patch.tabId;
            const nextPatch = (text && /下载|保存/.test(String(text)) && !patch.status)
              ? Object.assign({}, patch, { status: 'downloading' })
              : patch;
            updateTask(task, nextPatch, text).catch(e => lg('warn', 'storage', a, task, '任务进度保存失败', e.message));
          });
        }

        if (result.tabId) a.tabId = result.tabId;
        if (result.chatUrl) a.chatUrl = result.chatUrl;
      } catch (e) {
        result = { ok: false, error: String(e && e.message || e), fatal: !!e?.fatal };
      }

      try {
        if (removeReq.has(task.id)) {
          if (DB.delGptTask) await DB.delGptTask(task.id);
          queueDirty = true;
          return;
        }
        if (stopReq.has(task.id)) {
          await updateTask(task, { status: 'failed', stage: '已手动停止', retryableByAi: false, error: '已手动停止' }, '已手动停止');
          return;
        }
        if (pauseReq.has(task.id)) {
          pauseReq.delete(task.id);
          await updateTask(task, { status: 'paused', startedAt: null, stage: '已暂停', account: null, accountId: '', accountName: '', error: '' }, '已暂停');
          return;
        }

        if (result.ok) {
          ensureDayRollover(a);
          a.dailyUsed = (a.dailyUsed || 0) + 1;
          a.chatTurnCount = 1;
          a.status = 'ok';
          a.loggedIn = true;
          a.everLoggedIn = true;
          a.autoReloginTried = false;
          a.error = '';
          a.note = '';
          await updateTask(task, {
            status: 'done',
            stage: '完成',
            doneAt: task.doneAt > 0 ? task.doneAt : now(),
            file: result.file || '',
            filename: result.filename || task.filename || '',
            cloudOnly: !!result.cloudOnly,
            cloudVideoUrl: result.cloudVideoUrl || '',
            driveViewUrl: result.driveViewUrl || '',
            driveDownloadUrl: result.driveDownloadUrl || '',
            driveFileId: result.driveFileId || '',
            cloudError: result.cloudError || '',
            cloudPendingRetry: !!result.cloudPendingRetry,
            imageUrl: result.imageUrl || result.url || null,
            outputUrl: result.imageUrl || result.url || '',
            resumeDeliveryUrl: '',
            resumeRemoteId: '',
            error: '',
            errorCode: ''
          }, result.cloudOnly ? '已云端直达' : ('已保存 ' + (result.file || '图片')));
          return;
        }

        // Auth / Cloudflare / Unusual -> cool or mark attention + record in global breaker
        if (result.attention || result.cloudflare) {
          a.status = 'attention';
          a.note = result.error || '需要人工验证（Cloudflare/人机验证）';
          a.error = a.note;
          recordBreakerEvent(id, a, result.cloudflare ? 'Cloudflare 验证' : '人工验证');
          await updateTask(task, {
            status: 'queued',
            startedAt: null,
            submittedAt: 0,
            remoteId: '',
            stage: `换账号重新排队：${a.name || id} 需验证`,
            avoid: [...new Set([...(task.avoid || []), id])],
            account: null,
            accountId: '',
            accountName: ''
          }, a.note + '，换号重试');
          return;
        }

        if (result.signedOut || result.notLoggedIn) {
          if (a.tabId != null && api?.tabs?.remove) {
            await api.tabs.remove(a.tabId).catch(() => {});
          }
          a.tabId = null;
          a.chatUrl = '';
          a.loggedIn = false;
          a.status = 'signedOut';
          a.note = 'ChatGPT 会话已过期或未登录（请手动登录）';
          await updateTask(task, {
            status: 'queued',
            startedAt: null,
            submittedAt: 0,
            remoteId: '',
            stage: `换账号重新排队：${a.name || id} 未登录`,
            avoid: [...new Set([...(task.avoid || []), id])],
            account: null,
            accountId: '',
            accountName: ''
          }, '账号未登录，已标记并换号重试（不自动弹出登录页）');
          return;
        }

        if (result.rateLimited || result.uploadLimited) {
          const sec = Number(result.cooldownSec) > 0 ? Number(result.cooldownSec) : 1800;
          a.cooldownUntil = now() + sec * 1000;
          if (sec >= 3600) {
            ensureDayRollover(a);
            a.dailyUsed = Math.max(a.dailyUsed || 0, effectiveQuota(a));
          }
          if (sec < 18 * 3600) {
            const unlockDt = new Date(a.cooldownUntil);
            const hhmm = `${String(unlockDt.getHours()).padStart(2, '0')}:${String(unlockDt.getMinutes()).padStart(2, '0')}`;
            a.note = `额度/限流，冷却至 ${hhmm}`;
          } else {
            a.note = `今日生图额度已用完，冷却 ${Math.round(sec / 3600)} 小时`;
          }
          await saveAccounts();
          await updateTask(task, {
            status: 'queued',
            startedAt: null,
            submittedAt: 0,
            remoteId: '',
            stage: `额度/限流切换账号：${a.name || id}`,
            avoid: [...new Set([...(task.avoid || []), id])],
            account: null,
            accountId: '',
            accountName: ''
          }, (result.error || a.note) + '，换号重试');
          return;
        }

        // Policy refusal decoupled from account unusual/risk: 0 account penalty, 0 breaker, 0 2nd-account failover!
        const hasRefImgs = Boolean(task.imageId || (Array.isArray(task.imageIds) && task.imageIds.length) || (Array.isArray(task.images) && task.images.length) || (Array.isArray(task.refImages) && task.refImages.length));
        const gptPolicyRaw = String(result.assistantText || result.error || '').trim();
        const gptPolicyDiag = (!result.unusual && !result.cloudflare)
          ? (root.BAMPolicyGuard?.diagnosePolicyBlock
              ? root.BAMPolicyGuard.diagnosePolicyBlock({
                  platform: 'gpt',
                  error: result.error || '',
                  errorCode: result.errorCode || '',
                  failureCode: result.failureCode || '',
                  errorClass: result.errorClass || '',
                  policy: Boolean(result.refused || result.policy),
                  explicitPolicy: Boolean(result.refused || result.policy),
                  rawReason: gptPolicyRaw,
                  hasRefImages: hasRefImgs
                })
              : (result.refused || result.policy
                  ? {
                      isPolicyBlock: true,
                      policyKind: /第三方|similar|copyright|trademark/i.test(gptPolicyRaw) ? 'copyright_ip' : 'prompt_safety',
                      badgeLabel: /第三方|similar|copyright|trademark/i.test(gptPolicyRaw) ? '版权/IP相似拦截' : '敏感内容审核拦截',
                      accountPenalty: false,
                      allowAccountFailover: false,
                      pointsCharged: false,
                      canRetryDropImages: Boolean(hasRefImgs && /第三方|similar|copyright|trademark/i.test(gptPolicyRaw)),
                      remediationHint: '触发 ChatGPT 内容安全审核拦截（未伤账号、不扣配额）。请点击「去图重投」或「改词重投」后再试。'
                    }
                  : { isPolicyBlock: false }))
          : { isPolicyBlock: false };

        if (gptPolicyDiag?.isPolicyBlock) {
          const rawReason = gptPolicyRaw || gptPolicyDiag.badgeLabel;
          const stopMsg = `${gptPolicyDiag.badgeLabel}（未伤账号，已直接止损不换号）：${rawReason.slice(0, 180)}`;
          await updateTask(task, {
            status: 'failed',
            stage: `失败（${gptPolicyDiag.badgeLabel}）`,
            policy: true,
            policyBlocked: true,
            policyKind: gptPolicyDiag.policyKind,
            policyBadge: gptPolicyDiag.badgeLabel,
            remediationHint: gptPolicyDiag.remediationHint,
            pointsCharged: false,
            retryableByAi: false,
            failureCode: 'content_refusal',
            errorCode: 'prompt_refused',
            assistantText: rawReason,
            account: null,
            accountId: '',
            accountName: '',
            error: stopMsg
          }, stopMsg);
          return;
        }

        if (result.unusual) {
          a.status = 'unusual';
          a.cooldownUntil = now() + 30 * 60000;
          a.note = result.error || '异常活动';
          recordBreakerEvent(id, a, '异常活动');
          const rawReason = String(result.assistantText || result.error || '异常活动').trim();
          const refusalAccounts = [...new Set([...(task.refusalAccounts || []), id])];
          if (refusalAccounts.length >= 2) {
            const stopMsg = `异常活动限制（已换 2 个账号核验止损）：${rawReason.slice(0, 180)}`;
            await updateTask(task, {
              status: 'failed',
              stage: '失败（风控止损）',
              policy: false,
              retryableByAi: false,
              failureCode: 'unusual_activity',
              errorCode: 'unusual',
              refusalAccounts,
              assistantText: rawReason,
              account: null,
              accountId: '',
              accountName: '',
              error: stopMsg
            }, stopMsg);
            return;
          }
          await updateTask(task, {
            status: 'queued',
            startedAt: null,
            submittedAt: 0,
            remoteId: '',
            stage: `异常活动，换号核验一次（${refusalAccounts.length}/2）`,
            refusalAccounts,
            avoid: [...new Set([...(task.avoid || []), id])],
            account: null,
            accountId: '',
            accountName: ''
          }, rawReason.slice(0, 120) + '，换账号核验一次');
          return;
        }

        if (result.nonImage || result.nonImageText || result.errorCode === 'non_image_reply') {
          if (result.nonImageText) {
            a.cooldownUntil = Math.max(a.cooldownUntil || 0, now() + 5 * 60000);
            a.note = a.note || '非图片文本回复，短暂冷却 5 分钟';
            await saveAccounts();
          }
          const retries = Number(task.nonImageRetries || 0);
          if (retries < 1) {
            await updateTask(task, {
              status: 'queued',
              startedAt: null,
              submittedAt: 0,
              remoteId: '',
              stage: '非图片回复，换账号重试一次',
              nonImageRetries: retries + 1,
              assistantText: result.assistantText || '',
              avoid: [...new Set([...(task.avoid || []), id])],
              account: null,
              accountId: '',
              accountName: ''
            }, 'ChatGPT 未出图，换账号重试');
            return;
          }
          const rawText = String(result.assistantText || '').trim();
          const errDetail = String(result.error || '').trim();
          await updateTask(task, {
            status: 'failed',
            stage: '失败（非图片回复）',
            retryableByAi: false,
            errorCode: 'non_image_reply',
            assistantText: rawText,
            error: 'ChatGPT 未生成图片（已追发并换号重试）：' + ((rawText || errDetail).slice(0, 140) || '无图片输出')
          }, '非图片回复，任务结束');
          return;
        }

        if (result.emptyStream) {
          a.cooldownUntil = Math.max(a.cooldownUntil || 0, now() + 15 * 60000);
          a.note = '响应流空包中断（冷却 15m）';
          const nextAttempts = (task.attempts || 0) + 1;
          lg('warn', 'gpt-task', a, task, `${a.name || id} 响应流空包中断（第 ${nextAttempts} 次）`);
          if (nextAttempts < 4) {
            await updateTask(task, {
              status: 'queued',
              startedAt: null,
              submittedAt: 0,
              remoteId: '',
              attempts: nextAttempts,
              avoid: [...new Set([...(task.avoid || []), id])],
              account: null,
              accountId: '',
              accountName: '',
              stage: '响应流空包中断，自动换号重试',
              error: String(result.error || '').trim()
            }, '响应流空包中断，换号重试');
            return;
          }
          await updateTask(task, {
            status: 'failed',
            stage: '失败',
            attempts: nextAttempts,
            error: String(result.error || '响应流空包中断（多次重试失败）').trim()
          }, result.error || '响应流空包中断');
          return;
        }

        if (result.fatal) {
          await updateTask(task, { status: 'failed', stage: '失败', error: result.error || '不可重试错误' }, result.error);
          return;
        }

        const attempts = (task.attempts || 0) + 1;
        const errMsg = String(result.error || '执行失败').trim();
        lg('warn', 'gpt-task', a, task, `${a.name || id} 执行失败（第 ${attempts} 次）：${errMsg}`);
        if (attempts < 4) {
          await updateTask(task, {
            status: 'queued',
            startedAt: null,
            submittedAt: 0,
            remoteId: '',
            stage: `自动重试（第 ${attempts + 1} 次）：${errMsg.slice(0, 60)}`,
            error: errMsg,
            attempts,
            avoid: [...new Set([...(task.avoid || []), id])],
            account: null,
            accountId: '',
            accountName: ''
          }, errMsg + '，换号重试');
        } else {
          await updateTask(task, { status: 'failed', stage: '失败', attempts, error: errMsg || '多次重试失败' }, errMsg);
        }
      } finally {
        const closeTabId = result?.tabId || a.tabId;
        const keepForHuman = !!(result?.attention || result?.cloudflare);
        if (keepForHuman && closeTabId != null) {
          await api.sessions?.removeTabValue?.(closeTabId, 'bamWorker').catch(() => {});
        }
        if (!keepForHuman) {
          if (closeTabId != null && api?.tabs?.remove) {
            await api.tabs.remove(closeTabId).catch(() => {});
          }
          await cleanupContainerWorkerTabs(id);
          a.tabId = null;
        }
        pauseReq.delete(task.id);
        stopReq.delete(task.id);
        removeReq.delete(task.id);
        workJobs.delete(task.id);
        active.delete(task.id);
        a.busy = false;
        a.loggingIn = false;
        if (a.status === 'loggingIn') a.status = a.loggedIn ? 'ok' : 'unknown';
        if (leaseHb) clearInterval(leaseHb);
        if (leaseId) {
          try { root.BAMGlobalScheduler?.release?.(leaseId); } catch (_) {}
        }
        await saveAccounts();
        notify();
        sharedPool?.wakeAll?.();
        try { root.BAMGlobalScheduler?.requestPump?.('gpt:done'); } catch (_) {}
        tick().catch(() => {});
      }
    }

    const bypassGlobalLaunchGate = opts.startGapMinMs === 0 && opts.startGapMaxMs === 0;
    let tickWakeTimer = null;
    function clearTickWakeup() {
      if (tickWakeTimer) {
        clearTimeout(tickWakeTimer);
        tickWakeTimer = null;
      }
    }
    function scheduleTickWakeup(delayMs) {
      if (!settings.running) {
        clearTickWakeup();
        return;
      }
      const wait = Math.max(200, Math.min(300000, Number(delayMs) || 3000));
      clearTickWakeup();
      tickWakeTimer = setTimeout(() => {
        tickWakeTimer = null;
        tick().catch(() => {});
      }, wait);
      if (tickWakeTimer && typeof tickWakeTimer.unref === 'function') tickWakeTimer.unref();
    }
    function syncIdleTimer(cachedList = null) {
      const hasLoginPending = loginQueue.running.size > 0 || loginQueue.waiting.length > 0;
      const list = Array.isArray(cachedList) ? cachedList : (Array.isArray(queueCache) ? queueCache : []);
      const hasQueued = settings.running && list.some(t => t && t.status === 'queued');
      const hasActive = active.size > 0 || workJobs.size > 0;
      if (!hasActive && !hasQueued && !hasLoginPending) {
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        if (!isBreakerOpen() || !settings.running) clearTickWakeup();
        return;
      }
      if (!settings.running && !hasLoginPending) {
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        clearTickWakeup();
        return;
      }
      if (settings.running && (hasActive || hasQueued) && !pollTimer) {
        pollTimer = setInterval(() => { tick().catch(() => {}); }, IDLE_POLL_INTERVAL_MS);
        pollTimer?.unref?.();
      }
    }

    async function tick() {
      if (tickRunning) { tickRequested = true; return; }
      tickRunning = true;
      try {
        do {
          tickRequested = false;
          await loaded;
          if (!settings.running) {
            syncIdleTimer();
            continue;
          }
          if (isBreakerOpen()) {
            const listB = await allTasks();
            const hasQueuedB = listB.some(t => t && t.status === 'queued');
            if (hasQueuedB) {
              scheduleTickWakeup(Math.max(2000, breakerOpenUntil - now() + 500));
            } else {
              syncIdleTimer(listB);
            }
            continue;
          }
          const list = await allTasks();
          const queued = list.filter(t => t && t.status === 'queued').sort((x, y) => (x.seq || 0) - (y.seq || 0));
          let pendingWaitMs = 0;
          for (const task of queued) {
            if (!settings.running || isBreakerOpen()) break;
            if (active.has(task.id) || workJobs.has(task.id)) continue;
            const busyTotal = sharedPool?.globalBusyCount ? sharedPool.globalBusyCount() : active.size;
            const capTotal = effectiveRunCap();
            if (busyTotal >= capTotal) break;
            const accId = pickAccount(task);
            if (!accId) {
              // Compute soonest cooldown/gap wakeup across logged-in / cooling unusual accounts so queued tasks never stall,
              // and fail cleanly if avoid has exhausted all eligible accounts.
              const nowMs = now();
              const avoidSet = new Set(Array.isArray(task?.avoid) ? task.avoid : []);
              let soonest = 0;
              let hasUntriedPotential = false;
              for (const [aid, a] of Object.entries(accounts)) {
                if (!a || recycledIds.has(aid) || !isLinkedAccount(aid) || a.enabled === false) continue;
                if (avoidSet.has(aid)) continue;
                if (a.status === 'bad') continue;
                const isCoolingUnusual = a.status === 'unusual' && a.cooldownUntil && nowMs < a.cooldownUntil;
                const isLogged = Boolean(a.loggedIn || ['ok', 'loggedIn', 'healthy'].includes(a.status));
                if (!isLogged && !isCoolingUnusual && !loginQueue.running.has(aid) && !loginQueue.waiting.includes(aid)) continue;
                if (['bad', 'signedOut', 'attention', 'noAccess', 'loginFailed', 'disabled'].includes(a.status) && !loginQueue.running.has(aid) && !loginQueue.waiting.includes(aid)) continue;
                ensureDayRollover(a);
                if (!isCoolingUnusual && (a.dailyUsed || 0) >= effectiveQuota(a)) continue;
                hasUntriedPotential = true;
                if (a.busy) continue;
                const waits = [
                  (a.loginCooldownUntil || 0) - nowMs,
                  (a.cooldownUntil || 0) - nowMs,
                  (a.lastGptUsed ? (a.lastGptUsed + ACCOUNT_GAP - nowMs) : 0)
                ].filter(w => w > 0);
                if (waits.length) {
                  const m = Math.max(...waits);
                  if (!soonest || m < soonest) soonest = m;
                }
              }
              if (avoidSet.size > 0 && !hasUntriedPotential) {
                await updateTask(task, {
                  status: 'failed',
                  stage: '失败',
                  account: null,
                  accountId: '',
                  accountName: '',
                  error: '所有可用 ChatGPT 账号均已尝试失败或满额，任务已止损'
                }, '无可用替代账号，任务止损');
                continue;
              }
              if (soonest > 0 && (!pendingWaitMs || soonest + 400 < pendingWaitMs)) pendingWaitMs = soonest + 400;
              continue;
            }
            const accObj = accounts[accId];
            const knownMail = accObj?.email || root.BAMContainerCoordinator?.getKnownEmail?.(accId) || '';
            const lr = root.BAMGlobalScheduler?.tryAcquire?.({
              platformId: 'gpt',
              containerId: accId,
              emailKey: knownMail,
              taskId: task.id,
              kind: 'task',
              bypassStagger: bypassGlobalLaunchGate
            });
            if (lr && !lr.ok) {
              if (lr.reason === 'container_busy' || lr.reason === 'email_busy') continue;
              const gateWait = Math.max(200, Number(lr.retryAfterMs) || 1000) + 80;
              if (!pendingWaitMs || gateWait < pendingWaitMs) pendingWaitMs = gateWait;
              break;
            }
            const job = runOne(accId, task, lr)
              .catch(e => lg('error', 'storage', accounts[accId], task, '任务状态保存失败', e.message))
              .finally(() => { if (workJobs.get(task.id) === job) workJobs.delete(task.id); });
            workJobs.set(task.id, job);
          }
          if (pendingWaitMs > 0) scheduleTickWakeup(pendingWaitMs);
          syncIdleTimer(list);
        } while (tickRequested);
      } finally {
        tickRunning = false;
      }
    }

    // ---- Independent Google-SSO Login Queue ----
    const loginQueue = { waiting: [], running: new Set(), bgRunning: new Set(), bgAutoReloginCap: BG_AUTO_RELOGIN_CAP, done: 0, total: 0, cancelled: false };

    async function getCredsForAccount(id, a) {
      let fallbackEmail = a?.email || '';
      if (!fallbackEmail && DB?.get) {
        const flowAccs = await DB.get('accounts').catch(() => null);
        if (flowAccs && flowAccs[id]?.email) fallbackEmail = flowAccs[id].email;
      }
      if (sharedPool?.getSecretsForAccount) {
        const s = await sharedPool.getSecretsForAccount(id).catch(() => null);
        if (s && (s.email || s.password || s.twoFactorCode)) {
          return { ...s, email: s.email || fallbackEmail };
        }
      }
      const kp = root.__bamKeePassVaultInstance;
      if (kp && typeof kp.getForContainer === 'function') {
        const c = await kp.getForContainer(id, a?.name).catch(() => null);
        if (c && (c.email || c.password || c.twoFactorCode)) {
          return {
            email: c.email || fallbackEmail,
            password: c.password || '',
            twoFactorCode: c.twoFactorCode || ''
          };
        }
      }
      return { email: fallbackEmail, password: a?.password || '', twoFactorCode: a?.twoFactorCode || '' };
    }

    function isVaultLocked() {
      const kp = root.__bamKeePassVaultInstance;
      if (kp && typeof kp.isConfigured === 'function' && kp.isConfigured()) {
        return !kp.isUnlocked?.();
      }
      return false;
    }

    async function loginOneAccount(id, loginOpts = {}) {
      const a = accounts[id];
      if (!a || a.busy) return;
      const isBg = !!loginOpts.background;
      if (isBg && (!settings.running || !a.everLoggedIn || loginQueue.bgRunning.size >= BG_AUTO_RELOGIN_CAP)) {
        return;
      }
      if (isVaultLocked()) {
        a.status = 'signedOut';
        a.note = '请先解锁主密码再自动登录';
        notify();
        return;
      }
      // Atomically reserve a.busy BEFORE awaiting scheduler lease to prevent TOCTOU double-entry
      a.busy = true;
      a.loggingIn = true;
      const prevStatus = a.status;
      if (isBg) loginQueue.bgRunning.add(id);
      let leaseId = '';
      let leaseHb = null;
      let tab = null;
      try {
        const knownMail = a.email || root.BAMContainerCoordinator?.getKnownEmail?.(id) || '';
        if (root.BAMGlobalScheduler?.acquire || root.BAMGlobalScheduler?.tryAcquire) {
          const lr = await acquireSchedulerLease({
            platformId: 'gpt',
            containerId: id,
            emailKey: knownMail,
            taskId: 'gpt_login:' + id,
            kind: 'login'
          }, {
            timeoutMs: 120000,
            shouldStop: () => loginQueue.cancelled || (isBg && !settings.running)
          });
          if (lr && !lr.ok) {
            if (lr.reason === 'aborted' || lr.reason === 'cancelled' || loginQueue.cancelled) return;
            a.note = (lr.reason === 'container_busy' || lr.reason === 'email_busy')
              ? '容器正在其他平台运行，稍后重试登录'
              : '全局调度忙，暂缓登录';
            notify();
            return;
          }
          leaseId = lr?.lease?.leaseId || '';
          leaseHb = leaseId && root.BAMGlobalScheduler?.renew
            ? setInterval(() => { try { root.BAMGlobalScheduler.renew(leaseId); } catch (_) {} }, 45_000)
            : null;
          leaseHb?.unref?.();
        }
        if (loginQueue.cancelled || (isBg && !settings.running)) return;

        a.status = 'loggingIn';
        a.note = '正在自动登录 ChatGPT…';
        notify();
        if (!root.BAMGptLogin?.runGptLogin) throw Error('ChatGPT 登录模块未加载');
        const creds = await getCredsForAccount(id, a);
        // Lock ChatGPT container locale to Simplified Chinese before opening tab (aligned with Flow ?hl=zh-CN)
        if (api?.cookies?.set) {
          await api.cookies.set({
            url: 'https://chatgpt.com/',
            name: 'oai-locale',
            value: 'zh-CN',
            path: '/',
            secure: true,
            storeId: id
          }).catch(() => {});
        }
        const wins = await api?.windows?.getAll?.({ populate: false }).catch(() => []);
        const windowId = wins?.[0]?.id;
        tab = await api.tabs.create({ windowId, url: 'https://chatgpt.com/', cookieStoreId: id, active: false });
        if (tab?.id != null) {
          a.loginTabId = tab.id;
          await api?.sessions?.setTabValue?.(tab.id, 'bamWorker', '1').catch(() => {});
          notify();
        }
        if (tab && !tab.hidden && !tab.active && api.tabs.hide) await api.tabs.hide([tab.id]).catch(() => {});
        const res = await root.BAMGptLogin.runGptLogin(api, tab.id, creds, step => {
          a.note = '自动登录中：' + step;
          notify();
        }, { shouldStop: () => loginQueue.cancelled || (isBg && !settings.running) });
        if (res && res.ok) {
          a.loggedIn = true;
          a.everLoggedIn = true;
          a.autoReloginTried = false;
          if (a.status === 'bad') a.enabled = true;
          a.status = 'ok';
          if (res.email) a.email = res.email;
          a.loginCooldownUntil = now() + LOGIN_COOLDOWN_MS;
          a.error = '';
          a.note = '登录成功（120s 冷静期）';
          lg('info', 'gpt-login', a, null, `${a.name || id} ChatGPT 自动登录成功${res.email ? `（${res.email}）` : ''}`);
        } else if (res && res.stopped) {
          a.status = a.loggedIn ? 'ok' : (prevStatus && prevStatus !== 'loggingIn' ? prevStatus : 'unknown');
          a.note = '已手动停止';
          a.error = '';
        } else if (res && res.unusable) {
          a.loggedIn = false;
          a.enabled = false;
          a.status = 'bad';
          a.error = res.reason || '不能用';
          a.note = a.error;
          lg('warn', 'gpt-login', a, null, `${a.name || id} 已自动标记不能用：${a.note}`);
        } else if (res && res.attention) {
          a.status = 'attention';
          a.note = res.reason || '需要人工处理';
          a.error = a.note;
          lg('warn', 'gpt-login', a, null, `${a.name || id} 需要人工验证：${a.note}`);
        } else {
          a.status = 'loginFailed';
          a.error = (res && (res.reason || res.error)) || '登录失败';
          a.note = a.error;
          lg('warn', 'gpt-login', a, null, `${a.name || id} 登录失败：${a.error}`);
        }
      } catch (e) {
        a.status = 'loginFailed';
        a.error = String(e && e.message || e);
        a.note = a.error;
      } finally {
        if (isBg) loginQueue.bgRunning.delete(id);
        if (a.status === 'attention' && tab?.id != null) {
          await api.sessions?.removeTabValue?.(tab.id, 'bamWorker').catch(() => {});
        }
        if (a.status !== 'attention') {
          if (tab?.id != null && api?.tabs?.remove) {
            await api.tabs.remove(tab.id).catch(() => {});
          }
          await cleanupContainerWorkerTabs(id);
          a.tabId = null;
        }
        a.loginTabId = null;
        a.busy = false;
        a.loggingIn = false;
        if (a.status === 'loggingIn') a.status = a.loggedIn ? 'ok' : (prevStatus && prevStatus !== 'loggingIn' ? prevStatus : 'unknown');
        if (leaseHb) clearInterval(leaseHb);
        if (leaseId) {
          try { root.BAMGlobalScheduler?.release?.(leaseId); } catch (_) {}
        }
        await saveAccounts();
        notify();
        sharedPool?.wakeAll?.();
        try { root.BAMGlobalScheduler?.requestPump?.('gpt:loginDone'); } catch (_) {}
        tick().catch(() => {});
      }
    }

    function pumpLoginQueue() {
      while (!loginQueue.cancelled && loginQueue.waiting.length > 0 && loginQueue.running.size < LOGIN_QUEUE_CONCURRENCY) {
        const id = loginQueue.waiting.shift();
        const a = accounts[id];
        if (!a || recycledIds.has(id) || a.busy) { loginQueue.done++; continue; }
        loginQueue.running.add(id);
        notify();
        Promise.resolve().then(() => {
          if (loginQueue.cancelled) return;
          return loginOneAccount(id);
        }).finally(() => {
          loginQueue.running.delete(id);
          loginQueue.done++;
          if (!loginQueue.running.size && !loginQueue.waiting.length) {
            loginQueue.total = 0; loginQueue.done = 0; loginQueue.cancelled = false;
          }
          notify();
          pumpLoginQueue();
        });
      }
      if (!loginQueue.running.size && !loginQueue.waiting.length) {
        loginQueue.total = 0; loginQueue.done = 0; loginQueue.cancelled = false;
      }
    }

    async function enqueueLogins(ids) {
      if (isVaultLocked()) {
        throw Error('请先解锁主密码后再启动自动登录（未解锁时无法读取密码与 2FA 密钥）');
      }
      await syncContainers();
      const targets = Array.isArray(ids) && ids.length
        ? ids.filter(id => accounts[id] && !recycledIds.has(id) && isLinkedAccount(id))
        : Object.entries(accounts).filter(([id, a]) => !recycledIds.has(id) && isLinkedAccount(id) && !a.loggedIn && !a.busy).map(([id]) => id);
      let added = 0;
      for (const id of targets) {
        if (!loginQueue.running.has(id) && !loginQueue.waiting.includes(id)) {
          loginQueue.waiting.push(id);
          added++;
        }
      }
      if (added) {
        loginQueue.cancelled = false;
        loginQueue.total += added;
        pumpLoginQueue();
      }
      return { queued: added, total: loginQueue.total };
    }

    async function createTasksFromAdd(msg = {}) {
      await loaded;
      const existing = await allTasks();
      let seq = existing.reduce((m, t) => Math.max(m, t.seq || 0), 0);
      const batchId = msg.batchId || ('gpt_b_' + uid().slice(4));
      const batchName = String(msg.batchName || '').trim() || 'ChatGPT';
      const normFn = meta()?.normalize || (s => s);
      const baseSettings = normFn(msg.settings || {});
      const inheritedMode = typeof opts.getDefaultDeliveryMode === 'function'
        ? String(opts.getDefaultDeliveryMode() || '').trim()
        : '';
      const created = [];

      const pushTask = (product, prodIndex, seg, segIndex, copyIdx, totalCopies) => {
        const imgIds = Array.isArray(seg.imageIds) && seg.imageIds.length
          ? seg.imageIds.filter(Boolean).slice(0, 10)
          : [seg.imageId, seg.endImageId, seg.image3Id, seg.image4Id].filter(Boolean).slice(0, 10);
        const tSettings = normFn({
          ...baseSettings,
          ...(seg.settings || {}),
          ...(seg.aspect ? { aspect: seg.aspect } : {}),
          imageCount: imgIds.length
        });
        const prompt = String(seg.prompt ?? msg.prompt ?? '').trim();
        const effDeliveryMode = String(
          seg.deliveryMode || product.deliveryMode || msg.deliveryMode || inheritedMode || (msg.remoteOwned ? 'cloud' : 'local')
        ).trim();
        created.push({
          id: uid(),
          platform: 'gpt',
          seq: ++seq,
          batchId,
          batchName,
          productId: product.id || ('gpt_p_' + batchId + '_' + prodIndex),
          productNo: product.no || (prodIndex + 1),
          productName: product.name || seg.name || `图片_${prodIndex + 1}`,
          segNo: segIndex + 1,
          segmentName: seg.name || `图${segIndex + 1}`,
          copy: copyIdx,
          copies: totalCopies,
          prompt,
          imageId: imgIds[0] || null,
          imageIds: imgIds,
          imageName: seg.imageName || (imgIds.length ? `${imgIds.length}张参考图` : '文生图'),
          settings: tSettings,
          remoteOwned: !!msg.remoteOwned,
          deliveryMode: effDeliveryMode,
          status: 'queued',
          stage: '排队中',
          createdAt: now(),
          updatedAt: now()
        });
      };

      const products = Array.isArray(msg.products) && msg.products.length
        ? msg.products
        : [{ name: msg.productName || 'ChatGPT', segments: Array.isArray(msg.segments) ? msg.segments : [{ prompt: msg.prompt || '', imageIds: msg.imageIds || [] }] }];

      products.forEach((p, pi) => {
        const segs = Array.isArray(p.segments) ? p.segments : [];
        segs.forEach((seg, si) => {
          pushTask(p, pi, seg, si, 1, 1);
        });
      });

      if (created.length && DB.putGptTasks) {
        await DB.putGptTasks(created);
        queueDirty = true;
        notify();
        tick().catch(() => {});
      }
      return { added: created.length, batchId, taskIds: created.map(t => t.id) };
    }

    async function checkAccount(id) {
      await loaded;
      await refreshRecycledIds();
      if (recycledIds.has(id)) throw Error('账号已移入回收站');
      if (!accounts[id]) await syncContainers();
      const a = accounts[id];
      if (!a || !isLinkedAccount(id)) throw Error('账号不存在');
      if (a.busy) return { ok: false, id, busy: true, loggedIn: !!a.loggedIn, status: a.status };
      // Atomically reserve a.busy BEFORE awaiting scheduler lease to prevent TOCTOU
      a.busy = true;
      const prevNote = a.note || '';
      let leaseId = '';
      let leaseHb = null;
      let tempTab = null;
      try {
        const knownMail = a.email || root.BAMContainerCoordinator?.getKnownEmail?.(id) || '';
        const lr = (root.BAMGlobalScheduler?.acquire || root.BAMGlobalScheduler?.tryAcquire)
          ? await acquireSchedulerLease({
              platformId: 'gpt',
              containerId: id,
              emailKey: knownMail,
              taskId: 'gpt_check:' + id,
              kind: 'check'
            }, { timeoutMs: 120000 })
          : null;
        if (lr && !lr.ok) {
          return {
            ok: false,
            id,
            busy: true,
            loggedIn: !!a.loggedIn,
            status: a.status,
            error: (lr.reason === 'aborted' || lr.reason === 'cancelled') ? '检测已取消' : '容器正在其他平台运行，跳过检测'
          };
        }
        leaseId = lr?.lease?.leaseId || '';
        leaseHb = leaseId && root.BAMGlobalScheduler?.renew
          ? setInterval(() => { try { root.BAMGlobalScheduler.renew(leaseId); } catch (_) {} }, 45_000)
          : null;
        leaseHb?.unref?.();
        a.note = '正在检测登录状态…';
        notify();
        const existing = api?.tabs?.query ? await api.tabs.query({ cookieStoreId: id, url: 'https://chatgpt.com/*' }).catch(() => []) : [];
        let targetTab = existing?.[0] || null;
        if (!targetTab) {
          const wins = await api?.windows?.getAll?.({ populate: false }).catch(() => []);
          const windowId = wins?.[0]?.id;
          tempTab = await api.tabs.create({ ...(windowId != null ? { windowId } : {}), url: 'https://chatgpt.com/', cookieStoreId: id, active: false });
          targetTab = tempTab;
          if (tempTab?.id != null) {
            await api?.sessions?.setTabValue?.(tempTab.id, 'bamWorker', '1').catch(() => {});
            if (api.tabs.hide) await api.tabs.hide([tempTab.id]).catch(() => {});
          }
        }
        let lastUrl = String(targetTab?.url || '');
        for (let i = 0; i < 20; i++) {
          const cur = await api.tabs.get(targetTab.id).catch(() => null);
          if (!cur) break;
          lastUrl = String(cur.url || '');
          if (/^https:\/\/(auth\.openai\.com|accounts\.google\.com)\//i.test(lastUrl) || /^https:\/\/chatgpt\.com\/auth\/login/i.test(lastUrl)) {
            break;
          }
          if (cur.status === 'complete' && /^https:\/\/chatgpt\.com\//i.test(lastUrl)) break;
          await sleep(600);
        }
        let result = null;
        if (/^https:\/\/(auth\.openai\.com|accounts\.google\.com)\//i.test(lastUrl) || /^https:\/\/chatgpt\.com\/auth\/login/i.test(lastUrl)) {
          result = { loggedIn: false, signedOut: true };
        } else {
          const [probe] = await api.tabs.executeScript(targetTab.id, {
            code: `(async () => {
              try {
                const href = String(location.href || '');
                if (/^https:\\/\\/(auth\\.openai\\.com|accounts\\.google\\.com)\\//i.test(href) || /\\/auth\\/login/i.test(href)) {
                  return { loggedIn: false, signedOut: true };
                }
                const F = (typeof content !== 'undefined' && content?.fetch) ? content.fetch.bind(content) : window.fetch.bind(window);
                let sessionChecked = false;
                try {
                  const r = await F('/api/auth/session', { credentials: 'include' });
                  if (r.ok) {
                    sessionChecked = true;
                    const j = JSON.parse(await r.text());
                    if (j && j.user && (j.user.email || j.user.id)) {
                      return { loggedIn: true, email: j.user.email || '' };
                    }
                    return { loggedIn: false, signedOut: true };
                  }
                } catch (_) {}
                const vis = el => {
                  if (!el) return false;
                  const rc = el.getBoundingClientRect();
                  const st = getComputedStyle(el);
                  return rc.width > 2 && rc.height > 2 && st.display !== 'none' && st.visibility !== 'hidden';
                };
                const hasProfile = !![...document.querySelectorAll('[data-testid="profile-button"], [data-testid="accounts-profile-button"]')].find(vis);
                if (hasProfile) return { loggedIn: true, email: '' };
                const loginBtn = [...document.querySelectorAll('button[data-testid="login-button"], a[href*="/auth/login"], button, a')].find(el => {
                  if (!vis(el)) return false;
                  if (el.matches('button[data-testid="login-button"], a[href*="/auth/login"]')) return true;
                  const txt = String(el.textContent || '').trim();
                  return /^(Log in|Sign in|登录|登入)$/i.test(txt);
                });
                if (loginBtn) return { loggedIn: false, signedOut: true };
                return sessionChecked ? { loggedIn: false, signedOut: true } : null;
              } catch (_) { return null; }
            })()`
          }).catch(() => [null]);
          result = probe;
        }
        if (result && result.loggedIn) {
          a.loggedIn = true;
          a.everLoggedIn = true;
          a.status = 'ok';
          if (result.email) a.email = result.email;
          a.error = '';
          a.note = '';
          return { ok: true, id, loggedIn: true, status: 'ok', email: a.email || '' };
        }
        if (result && result.signedOut) {
          a.loggedIn = false;
          if (a.status !== 'bad') a.status = 'signedOut';
          a.error = '';
          a.note = '未登录';
          return { ok: true, id, loggedIn: false, status: a.status };
        }
        a.note = prevNote;
        return { ok: false, id, loggedIn: !!a.loggedIn, status: a.status, error: '未能确认登录状态' };
      } finally {
        if (tempTab?.id != null && api?.tabs?.remove) {
          await api.tabs.remove(tempTab.id).catch(() => {});
        }
        a.busy = false;
        if (leaseHb) clearInterval(leaseHb);
        if (leaseId) {
          try { root.BAMGlobalScheduler?.release?.(leaseId); } catch (_) {}
          try { root.BAMGlobalScheduler?.requestPump?.('gpt:checkDone'); } catch (_) {}
        }
        await saveAccounts();
        notify();
      }
    }

    async function checkAccounts(ids) {
      await loaded;
      await syncContainers();
      const targets = Array.isArray(ids) && ids.length
        ? ids.filter(id => accounts[id] && !recycledIds.has(id) && isLinkedAccount(id))
        : Object.keys(accounts).filter(id => !recycledIds.has(id) && isLinkedAccount(id));
      const results = new Array(targets.length);
      let cursor = 0;
      const workerCount = Math.min(CHECK_QUEUE_CONCURRENCY, Math.max(1, targets.length));
      await Promise.all(Array.from({ length: workerCount }, async () => {
        while (cursor < targets.length) {
          const idx = cursor++;
          const curId = targets[idx];
          results[idx] = await checkAccount(curId).catch(e => ({ ok: false, id: curId, loggedIn: false, error: String(e && e.message || e) }));
        }
      }));
      const loggedIn = results.filter(r => r && r.loggedIn).length;
      const signedOut = results.filter(r => r && r.ok && !r.loggedIn).length;
      return { ok: true, total: targets.length, loggedIn, signedOut, results };
    }

    async function dispatch(msg = {}) {
      await loaded;
      switch (msg.op) {
        case 'state': {
          await refreshRecycledIds();
          const tasks = await allTasks();
          const viewAccounts = {};
          for (const [id, a] of Object.entries(accounts)) {
            if (recycledIds.has(id) || !isLinkedAccount(id)) continue;
            ensureDayRollover(a);
            viewAccounts[id] = {
              ...a,
              effectiveQuota: effectiveQuota(a),
              remainingQuota: Math.max(0, effectiveQuota(a) - (a.dailyUsed || 0))
            };
          }
          return {
            running: !!settings.running,
            settings: { ...settings },
            accounts: viewAccounts,
            tasks: tasks.slice().sort((a, b) => (a.seq || 0) - (b.seq || 0)),
            breaker: { open: isBreakerOpen(), openUntil: breakerOpenUntil },
            login: {
              running: loginQueue.running.size > 0 || loginQueue.waiting.length > 0,
              activeCount: loginQueue.running.size,
              waitingCount: loginQueue.waiting.length,
              done: loginQueue.done,
              total: loginQueue.total
            }
          };
        }
        case 'getSettings': {
          return { settings: { ...settings } };
        }
        case 'allTasks': return allTasks();
        case 'getAccounts': {
          await syncContainers();
          const out = {};
          for (const [id, a] of Object.entries(accounts)) {
            if (recycledIds.has(id) || !isLinkedAccount(id)) continue;
            ensureDayRollover(a);
            out[id] = { ...a, effectiveQuota: effectiveQuota(a) };
          }
          return out;
        }
        case 'add': return createTasksFromAdd(msg);
        case 'setRunning': {
          settings.running = !!msg.running;
          if (!settings.running) {
            loginQueue.waiting.length = 0;
            loginQueue.cancelled = true;
            clearTickWakeup();
            if (pollTimer) {
              clearInterval(pollTimer);
              pollTimer = null;
            }
          } else {
            loginQueue.cancelled = false;
          }
          await saveSettings();
          notify('all');
          if (settings.running) tick().catch(() => {});
          else syncIdleTimer();
          return { running: settings.running };
        }
        case 'setSettings': {
          for (const k of ['concurrency', 'defaultDailyQuota', 'enableNudge']) {
            if (msg[k] !== undefined) {
              settings[k] = msg[k];
              if (k === 'defaultDailyQuota') settings.dailyQuotaCustomized = true;
              if (k === 'concurrency') settings.concurrencyCustomized = true;
            }
            if (msg.settings && msg.settings[k] !== undefined) {
              settings[k] = msg.settings[k];
              if (k === 'defaultDailyQuota') settings.dailyQuotaCustomized = true;
              if (k === 'concurrency') settings.concurrencyCustomized = true;
            }
          }
          await saveSettings();
          notify();
          if (settings.running) tick().catch(() => {});
          return { ...settings };
        }
        case 'setAccountQuota': {
          const a = accounts[msg.id];
          if (!a) throw Error('账号不存在');
          a.dailyQuota = (msg.dailyQuota == null || msg.dailyQuota === '') ? null : Math.max(0, Number(msg.dailyQuota));
          await saveAccounts();
          notify();
          return { id: msg.id, dailyQuota: a.dailyQuota, effectiveQuota: effectiveQuota(a) };
        }
        case 'setAccountEnabled': {
          await refreshRecycledIds();
          if (recycledIds.has(msg.id)) throw Error('账号已移入回收站');
          if (!accounts[msg.id]) await syncContainers();
          const a = accounts[msg.id];
          if (!a || !isLinkedAccount(msg.id)) throw Error('账号不存在');
          a.enabled = !!msg.enabled;
          if (a.enabled && a.status === 'disabled') a.status = a.loggedIn ? 'ok' : 'unknown';
          await saveAccounts();
          notify();
          if (settings.running && a.enabled) tick().catch(() => {});
          return { id: msg.id, enabled: a.enabled };
        }
        case 'enableAccounts': {
          await syncContainers();
          const want = !!msg.enabled;
          const targetIds = Array.isArray(msg.ids) ? msg.ids : [];
          let updated = 0;
          for (const id of targetIds) {
            if (recycledIds.has(id) || !isLinkedAccount(id)) continue;
            const a = accounts[id];
            if (!a) continue;
            a.enabled = want;
            if (want && a.status === 'disabled') a.status = a.loggedIn ? 'ok' : 'unknown';
            updated++;
          }
          await saveAccounts();
          notify();
          if (settings.running && want) tick().catch(() => {});
          return { updated, enabled: want };
        }
        case 'resetAccount': {
          const a = accounts[msg.id];
          if (!a) throw Error('账号不存在');
          Object.assign(a, {
            enabled: true,
            status: a.loggedIn ? 'ok' : 'unknown',
            autoReloginTried: false,
            cooldownUntil: 0,
            loginCooldownUntil: 0,
            error: '',
            note: ''
          });
          await saveAccounts();
          notify();
          tick().catch(() => {});
          return { id: msg.id, status: a.status };
        }
        case 'mark': {
          const a = accounts[msg.id];
          if (!a) throw Error('账号不存在');
          if (msg.value) {
            Object.assign(a, { status: 'bad', enabled: false, note: '手动标记', error: '手动标记' });
          } else {
            Object.assign(a, { enabled: true, status: a.loggedIn ? 'ok' : 'unknown', note: '', error: '' });
          }
          await saveAccounts();
          notify();
          tick().catch(() => {});
          return { id: msg.id, status: a.status };
        }
        case 'show': {
          const a = accounts[msg.id];
          if (!a) throw Error('账号不存在');
          const targetTabId = a.loginTabId || a.tabId;
          if (targetTabId != null) {
            const t = await api.tabs.get(targetTabId).catch(() => null);
            if (t) {
              if (api.tabs.show) await api.tabs.show([t.id]).catch(() => {});
              await api.tabs.update(t.id, { active: true }).catch(() => {});
              if (t.windowId != null && api.windows?.update) await api.windows.update(t.windowId, { focused: true }).catch(() => {});
              return { tabId: t.id };
            }
          }
          const wins = await api?.windows?.getAll?.({ populate: false }).catch(() => []);
          const created = await api.tabs.create({ windowId: wins?.[0]?.id, url: a.chatUrl || 'https://chatgpt.com/', cookieStoreId: msg.id, active: true });
          return { tabId: created.id };
        }
        case 'loginAccounts': return enqueueLogins(msg.ids);
        case 'stopLogin': {
          loginQueue.waiting.length = 0;
          loginQueue.cancelled = true;
          notify();
          return { ok: true };
        }
        case 'checkAccount': return checkAccount(msg.id);
        case 'checkAccounts': return checkAccounts(msg.ids);
        case 'openAccount': {
          await refreshRecycledIds();
          if (recycledIds.has(msg.id)) throw Error('账号已移入回收站');
          const a = accounts[msg.id];
          if (!a || !isLinkedAccount(msg.id)) throw Error('账号不存在');
          if (api?.cookies?.set) {
            for (const cUrl of ['https://chatgpt.com/', 'https://auth.openai.com/']) {
              await api.cookies.set({ url: cUrl, name: 'oai-locale', value: 'zh-CN', path: '/', secure: true, storeId: msg.id }).catch(() => {});
            }
          }
          const wins = await api?.windows?.getAll?.({ populate: false }).catch(() => []);
          const t = await api.tabs.create({ windowId: wins?.[0]?.id, url: a.chatUrl || 'https://chatgpt.com/', cookieStoreId: msg.id, active: true });
          return { tabId: t.id };
        }
        case 'cancel': {
          const t = DB.getGptTask ? await DB.getGptTask(msg.id) : (await allTasks()).find(x => x.id === msg.id);
          if (!t) return true;
          if (active.has(t.id)) {
            stopReq.add(t.id);
          } else if (['queued', 'paused'].includes(t.status)) {
            await updateTask(t, { status: 'failed', stage: '已手动停止', retryableByAi: false, error: '已手动停止' }, '已手动停止');
          }
          return true;
        }
        case 'pause': {
          const t = DB.getGptTask ? await DB.getGptTask(msg.id) : (await allTasks()).find(x => x.id === msg.id);
          if (!t) return true;
          if (active.has(t.id)) {
            pauseReq.add(t.id);
          } else if (t.status === 'queued') {
            await updateTask(t, { status: 'paused', stage: '已暂停' }, '已暂停');
          }
          return true;
        }
        case 'unpause': {
          const t = DB.getGptTask ? await DB.getGptTask(msg.id) : (await allTasks()).find(x => x.id === msg.id);
          if (!t) return true;
          if (t.status === 'paused') {
            await updateTask(t, { status: 'queued', startedAt: null, stage: '恢复排队中' }, '恢复排队');
            if (settings.running) tick().catch(() => {});
          }
          return true;
        }
        case 'setPrompt':
        case 'updateTask': {
          const t = DB.getGptTask ? await DB.getGptTask(msg.id) : (await allTasks()).find(x => x.id === msg.id);
          if (!t) throw Error('任务不存在');
          if (active.has(t.id)) throw Error('任务正在执行，请先暂停再修改提示词');
          const patch = {};
          if (msg.prompt !== undefined) {
            const nextPrompt = String(msg.prompt ?? '').trim();
            if (!nextPrompt) throw Error('提示词不能为空');
            patch.prompt = nextPrompt;
          }
          if (msg.dropImages === true) {
            Object.assign(patch, { imageId: null, imageIds: [], images: [], refImages: [], imageName: '' });
          }
          const shouldRequeue = Boolean(msg.retry || msg.requeue || msg.dropImages === true);
          if (shouldRequeue) {
            Object.assign(patch, { status: 'queued', startedAt: null, submittedAt: 0, remoteId: '', resumeDeliveryUrl: '', resumeRemoteId: '', account: null, accountId: '', accountName: '', stage: msg.dropImages === true ? '去图重投排队中' : '改词重试排队中', policy: false, policyBlocked: false, policyKind: '', policyBadge: '', remediationHint: '', retryableByAi: true, failureCode: '', error: '', errorCode: '', assistantText: '', file: '', cloudVideoUrl: '', cloudOnly: false, cloudError: '', cloudPendingRetry: false, avoid: [], refusalAccounts: [], nonImageRetries: 0, attempts: 0 });
          }
          await updateTask(t, patch, shouldRequeue ? (msg.dropImages === true ? '已去图并重新排队' : '已修改提示词并重新排队') : '已修改提示词');
          if (shouldRequeue && settings.running) tick().catch(() => {});
          return true;
        }
        case 'dropImagesAndRetry': {
          const t = DB.getGptTask ? await DB.getGptTask(msg.id) : (await allTasks()).find(x => x.id === msg.id);
          if (!t) throw Error('任务不存在');
          if (active.has(t.id)) throw Error('任务正在执行，请先暂停再操作');
          await updateTask(t, {
            imageId: null, imageIds: [], images: [], refImages: [], imageName: '',
            status: 'queued', startedAt: null, submittedAt: 0, remoteId: '', resumeDeliveryUrl: '', resumeRemoteId: '',
            account: null, accountId: '', accountName: '', stage: '去图重投排队中',
            policy: false, policyBlocked: false, policyKind: '', policyBadge: '', remediationHint: '',
            retryableByAi: true, failureCode: '', error: '', errorCode: '', assistantText: '',
            file: '', cloudVideoUrl: '', cloudOnly: false, cloudError: '', cloudPendingRetry: false,
            avoid: [], refusalAccounts: [], nonImageRetries: 0, attempts: 0
          }, '已去图并重新排队');
          if (settings.running) tick().catch(() => {});
          return true;
        }
        case 'delete':
        case 'remove': {
          if (active.has(msg.id)) {
            removeReq.add(msg.id);
          } else if (DB.delGptTask) {
            await DB.delGptTask(msg.id);
            queueDirty = true;
            notify('tasks');
          }
          return true;
        }
        case 'retry': {
          const t = DB.getGptTask ? await DB.getGptTask(msg.id) : (await allTasks()).find(x => x.id === msg.id);
          if (!t) throw Error('任务不存在');
          if (active.has(t.id)) throw Error('任务正在执行，请勿重复提交');
          const imgPatch = msg.dropImages === true ? { imageId: null, imageIds: [], images: [], refImages: [], imageName: '' } : {};
          await updateTask(t, { ...imgPatch, status: 'queued', startedAt: null, submittedAt: 0, remoteId: '', resumeDeliveryUrl: '', resumeRemoteId: '', account: null, accountId: '', accountName: '', stage: msg.dropImages === true ? '去图重投排队中' : '手动重试排队中', policy: false, policyBlocked: false, policyKind: '', policyBadge: '', remediationHint: '', retryableByAi: true, failureCode: '', error: '', errorCode: '', assistantText: '', file: '', cloudVideoUrl: '', cloudOnly: false, cloudError: '', cloudPendingRetry: false, avoid: [], refusalAccounts: [], nonImageRetries: 0, attempts: 0 }, msg.dropImages === true ? '去图重投' : '手动重试');
          if (settings.running) tick().catch(() => {});
          return true;
        }
        case 'retryBatch':
        case 'retryProduct': {
          const key = msg.op === 'retryBatch' ? 'batchId' : 'productId';
          const val = msg[key];
          const list = (await allTasks()).filter(t => t && t[key] === val && (t.status === 'failed' || t.status === 'crash_uncertain'));
          for (const t of list) {
            await updateTask(t, { status: 'queued', startedAt: null, submittedAt: 0, remoteId: '', resumeDeliveryUrl: '', resumeRemoteId: '', account: null, accountId: '', accountName: '', stage: '批量重试排队中', policy: false, policyBlocked: false, policyKind: '', policyBadge: '', remediationHint: '', retryableByAi: true, failureCode: '', error: '', errorCode: '', assistantText: '', file: '', cloudVideoUrl: '', cloudOnly: false, cloudError: '', cloudPendingRetry: false, avoid: [], refusalAccounts: [], nonImageRetries: 0, attempts: 0 });
          }
          if (settings.running) tick().catch(() => {});
          return { retried: list.length };
        }
        case 'clearDone':
        case 'clearAll': {
          const ids = [];
          for (const t of await allTasks()) {
            if (!t || (msg.op === 'clearDone' && t.status !== 'done')) continue;
            if (active.has(t.id) || workJobs.has(t.id)) {
              if (msg.op === 'clearAll' && msg.force) {
                stopReq.add(t.id);
                removeReq.add(t.id);
              }
            } else ids.push(t.id);
          }
          if (!ids.length) return { deleted: 0 };
          try {
            if (DB.deleteGptTasks) await DB.deleteGptTasks(ids);
            else for (const id of ids) await DB.delGptTask(id);
            return { deleted: ids.length };
          } finally {
            queueDirty = true;
            notify('tasks');
          }
        }
        default:
          throw Error('未知操作: ' + msg.op);
      }
    }

    const passiveProbeInFlight = new Set();
    async function passiveSyncChatGptTab(tab) {
      if (!tab || !tab.id || !tab.cookieStoreId || !String(tab.cookieStoreId).startsWith('firefox-container-')) return;
      if (tab.status !== 'complete' || !/^https:\/\/chatgpt\.com\//i.test(tab.url || '')) return;
      await loaded;
      const id = tab.cookieStoreId;
      if (recycledIds.has(id) || !isLinkedAccount(id)) return;
      const a = accounts[id];
      if (!a || a.busy || passiveProbeInFlight.has(tab.id)) return;
      if (a.loggedIn && a.status === 'ok') return;
      passiveProbeInFlight.add(tab.id);
      try {
        const [sess] = await api.tabs.executeScript(tab.id, {
          code: `(async () => {
            try {
              const F = (typeof content !== 'undefined' && content?.fetch) ? content.fetch.bind(content) : window.fetch.bind(window);
              const r = await F('/api/auth/session', { credentials: 'include' });
              if (!r.ok) return null;
              const j = JSON.parse(await r.text());
              return (j && j.user && (j.user.email || j.user.id)) ? { email: j.user.email || '' } : null;
            } catch (_) { return null; }
          })()`
        }).catch(() => [null]);
        if (sess) {
          a.loggedIn = true;
          a.everLoggedIn = true;
          a.status = 'ok';
          if (sess.email) a.email = sess.email;
          a.error = '';
          a.note = '';
          if (root.BAMFlowLogin?.clearManualVerification) {
            await root.BAMFlowLogin.clearManualVerification(api, tab.id).catch(() => {});
          }
          await saveAccounts();
          notify();
          if (settings.running) tick().catch(() => {});
        }
      } finally {
        setTimeout(() => passiveProbeInFlight.delete(tab.id), 3000);
      }
    }

    let prefsSyncTimer = null;
    const onPrefsStorageChanged = (changes, area) => {
      if ((!area || area === 'local') && changes && changes.bam_rebuild_prefs) {
        if (prefsSyncTimer) clearTimeout(prefsSyncTimer);
        prefsSyncTimer = setTimeout(async () => {
          prefsSyncTimer = null;
          try {
            await loaded;
            const changed = await syncContainers();
            if (changed) notify('accounts');
          } catch (_) {}
        }, 120);
        prefsSyncTimer?.unref?.();
      }
    };

    function connect() {
      if (!wakeUnsub) {
        const res = sharedPool?.registerWake?.(() => { tick().catch(() => {}); });
        wakeUnsub = typeof res === 'function' ? res : () => {};
      }
      // Idle Zero-Timer Sleep: do NOT start an unconditional 4s setInterval when idle;
      // tick() + syncIdleTimer() arm timers only while active/queued tasks exist and clearInterval at 0.
      try {
        if (api?.storage?.onChanged?.addListener) {
          api.storage.onChanged.removeListener?.(onPrefsStorageChanged);
          api.storage.onChanged.addListener(onPrefsStorageChanged);
        }
      } catch (_) {}
      if (api?.tabs?.onUpdated) {
        if (!tabUpdateListener) {
          tabUpdateListener = (_tabId, changeInfo, tab) => {
            if (changeInfo.status === 'complete' && tab && /^https:\/\/chatgpt\.com\//i.test(tab.url || '')) {
              passiveSyncChatGptTab(tab).catch(() => {});
            }
          };
        }
        api.tabs.onUpdated.removeListener?.(tabUpdateListener);
        api.tabs.onUpdated.addListener(tabUpdateListener);
      }
      if (api?.tabs?.query) {
        Promise.resolve(api.tabs.query({ url: 'https://chatgpt.com/*' }))
          .then(tabs => { for (const t of (tabs || [])) passiveSyncChatGptTab(t).catch(() => {}); })
          .catch(() => {});
      }
      tick().catch(() => {});
    }

    function disconnect() {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      clearTickWakeup();
      if (prefsSyncTimer) { clearTimeout(prefsSyncTimer); prefsSyncTimer = null; }
      try { if (typeof wakeUnsub === 'function') wakeUnsub(); } catch (_) {}
      wakeUnsub = null;
      try { api?.storage?.onChanged?.removeListener?.(onPrefsStorageChanged); } catch (_) {}
      try { if (tabUpdateListener) api?.tabs?.onUpdated?.removeListener?.(tabUpdateListener); } catch (_) {}
      root.BAMContainerCoordinator?.unregisterProvider?.('gpt');
    }

    root.BAMGptActiveCount = () => active.size;
    root.BAMContainerCoordinator?.registerProvider?.('gpt', () => {
      const busySet = new Set();
      for (const cid of active.values()) if (cid) busySet.add(cid);
      for (const cid of loginQueue.running) if (cid) busySet.add(cid);
      const emailsById = {};
      for (const id in accounts) {
        if (!Object.prototype.hasOwnProperty.call(accounts, id)) continue;
        const a = accounts[id];
        if (!a) continue;
        if (a.busy || a.loggingIn) busySet.add(id);
        const em = a.email;
        if (typeof em === 'string' && em.trim() && !recycledIds.has(id)) {
          emailsById[id] = em;
        }
      }
      return {
        busyIds: busySet.size ? Array.from(busySet) : [],
        emailsById
      };
    });
    root.BAMGptBusyTab = tabId => {
      if (tabId == null) return false;
      if (runner && typeof runner.busy === 'function' && runner.busy(tabId)) return true;
      for (const [cid, a] of Object.entries(accounts)) {
        if (!a) continue;
        const isBusyAcct = a.busy || a.loggingIn || loginQueue.running.has(cid) || [...active.values()].includes(cid);
        if (isBusyAcct && (a.tabId === tabId || a.loginTabId === tabId)) return true;
      }
      return false;
    };
    root.BAMGptBusyAccounts = () => {
      const s = new Set();
      for (const cid of active.values()) s.add(cid);
      for (const cid of loginQueue.running) s.add(cid);
      for (const [cid, a] of Object.entries(accounts)) {
        if (a && (a.busy || a.loggingIn)) s.add(cid);
      }
      return s;
    };

    return {
      connect,
      disconnect,
      dispatch,
      checkAccount,
      checkAccounts,
      activeCount: () => active.size + loginQueue.running.size,
      bgAutoReloginCap: BG_AUTO_RELOGIN_CAP,
      isBreakerOpen,
      canTakeAccount,
      pickAccount,
      effectiveQuota,
      globalConcurrencyCap,
      adaptiveGapBounds
    };
  }

  root.BAMGptTasks = { createGptTasks };
})(typeof globalThis === 'object' ? globalThis : this);
