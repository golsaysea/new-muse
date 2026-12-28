/* Google Flow 付费版任务引擎（后台）：
 * - 仅扫描左侧栏「Flow付费 / Flow Paid」分组内的容器；
 * - 严格锁定 Veo 3.1 - Lite [Lower Priority]（requireZeroCost: true, 720p, 默认 x1）；
 * - 单号并发 1~5（默认 2），无限循环调度（完成后不扣减额度、不枯竭）；
 * - 支持项目模式：reuse（默认复用 lastProjectUrl）或 new（新建并 renameProject）；
 * - 持久化走 BAMFlowDB KV：flowPaidTasksMap / flowPaidAccounts / flowPaidSettings。 */
(function (root) {
  'use strict';

  const DB = root.BAMFlowDB;
  const UI_LANG = 'zh-CN';
  const FLOW_URL = 'https://flow.google.com/';
  const withLang = u => {
    try {
      const x = new URL(u);
      x.searchParams.set('hl', UI_LANG);
      return x.href;
    } catch (_) {
      return u;
    }
  };
  const hasLang = u => new RegExp('[?&]hl=' + UI_LANG + '(&|$)').test(u || '');
  const FLOW_HOME = withLang(FLOW_URL);

  const TASKS_KV_KEY = 'flowPaidTasksMap';
  const ACCOUNTS_KV_KEY = 'flowPaidAccounts';
  const SETTINGS_KV_KEY = 'flowPaidSettings';

  const LOCKED_MODEL = 'Veo 3.1 - Lite [Lower Priority]';
  const DEFAULT_CONCURRENCY = 2;
  const MAX_BATCH_TASKS = 500;
  const MAX_TOTAL_TASKS = 5000;
  const MAX_PROMPT_CHARS = 20000;
  const MAX_REFS = 3;
  const MAX_PREP_ATTEMPTS = 6;
  const MAX_PROJECT_HISTORY = 15;

  const meta = () => root.BAMFlowPaidMeta || root.BAMPlatforms?.flow_paid || null;
  const isFlowPaidGroupName = name => {
    const m = meta();
    if (m && typeof m.isFlowPaidGroupName === 'function') return m.isFlowPaidGroupName(name);
    return /^flow\s*(?:付费|付費|paid)$/i.test(String(name || '').trim());
  };
  const clampConcurrency = (v, fallback = DEFAULT_CONCURRENCY) => {
    const m = meta();
    if (m && typeof m.clampConcurrency === 'function') return m.clampConcurrency(v, fallback);
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(1, Math.min(5, Math.round(n)));
  };
  const pad2 = n => String(n).padStart(2, '0');
  const formatProjectTimestamp = (ts = Date.now()) => {
    const d = new Date(ts);
    return `${pad2(d.getMonth() + 1)}${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}`;
  };
  const isFlowUrl = u => /^https:\/\/(flow\.google\.com|labs\.google)/i.test(String(u || ''));
  const isGoogleAuthUrl = u => {
    try {
      const h = new URL(u).host.toLowerCase();
      return h === 'accounts.google.com' || h.endsWith('.accounts.google.com');
    } catch (_) {
      return false;
    }
  };
  const isInjectableUrl = u => /^https:\/\/(flow\.google\.com|labs\.google)/i.test(String(u || ''));
  const isHostPermErr = msg => /Missing host permission|No matching window|Extension manifest|Cannot access contents of url|frame was removed|Receiving end does not exist/i.test(String(msg || ''));
  const cleanProjectUrl = u => String(u || '').split('?')[0].replace(/\/edit\/.*$/, '');
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  function emailKey(rawEmail) {
    if (root.BAMModel && typeof root.BAMModel.emailKey === 'function') {
      return root.BAMModel.emailKey(rawEmail);
    }
    const s = String(rawEmail || '').trim().toLowerCase();
    const at = s.indexOf('@');
    if (at <= 0 || at !== s.lastIndexOf('@')) return '';
    let u = s.slice(0, at);
    let d = s.slice(at + 1);
    if (!u || !d || d.includes(' ')) return '';
    if (d === 'googlemail.com') d = 'gmail.com';
    u = u.split('+')[0];
    if (d === 'gmail.com') u = u.replace(/\./g, '');
    return u ? `${u}@${d}` : '';
  }
  const within = (p, ms, what) => {
    let timer = null;
    return Promise.race([
      p,
      new Promise((_, rej) => {
        timer = setTimeout(() => rej(Error(`${what}：超过 ${Math.round(ms / 1000)} 秒没有响应`)), ms);
        if (timer && typeof timer.unref === 'function') timer.unref();
      })
    ]).finally(() => { if (timer) clearTimeout(timer); });
  };

  function normalizeTaskSettings(raw = {}, imageCount = 0) {
    const m = meta();
    const base = {
      ...(raw || {}),
      imageCount,
      mode: '视频',
      model: LOCKED_MODEL,
      requireZeroCost: true,
      resolution: '720p'
    };
    const norm = m && typeof m.normalize === 'function' ? m.normalize(base) : base;
    const countRaw = String(norm.count || raw.count || 'x1').trim().toLowerCase();
    const cm = countRaw.match(/([1-4])/);
    const count = cm ? 'x' + cm[1] : 'x1';
    const aspect = /16\s*[:：x×*]\s*9|横|landscape/i.test(String(norm.aspect || '')) ? '16:9' : '9:16';
    const footage = (Number(imageCount) || 0) >= 3 || /素材|reference|ingredient/i.test(String(norm.footage || '')) ? '素材' : '帧';
    const dNum = parseInt(String(norm.duration || '8').replace(/[^\d]/g, ''), 10);
    const duration = footage === '素材' ? '8秒' : (dNum === 4 ? '4秒' : dNum === 6 ? '6秒' : '8秒');
    const projectMode = String(norm.projectMode || raw.projectMode || '').trim().toLowerCase() === 'new' ? 'new' : 'reuse';
    return {
      ...norm,
      mode: '视频',
      model: LOCKED_MODEL,
      requireZeroCost: true,
      resolution: '720p',
      footage,
      aspect,
      duration,
      count,
      projectMode
    };
  }

  function assertValidMediaBlob(raw, label = '媒体文件') {
    if (raw == null) throw Error(`${label}为空（0 B）`);
    if (typeof raw === 'string') {
      const s = raw.trim();
      if (!s) throw Error(`${label}内容为空（0 B）`);
      let head = '';
      try {
        head = atob(s.slice(0, 64));
      } catch (_) {
        throw Error(`${label} Base64 编码损坏`);
      }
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

  function invokeCloudDeliver(deliverer, taskObj, url, extra = {}) {
    if (typeof deliverer === 'function') return deliverer(taskObj, url, extra);
    if (deliverer && typeof deliverer.deliverRemoteUrl === 'function') {
      return deliverer.deliverRemoteUrl(taskObj, url, extra);
    }
    return Promise.resolve(null);
  }

  function hasCloudDeliver(deliverer) {
    return typeof deliverer === 'function' || Boolean(deliverer && typeof deliverer.deliverRemoteUrl === 'function');
  }

  function createFlowPaidTasks(api, runner, deps = {}) {
    const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
    const db = deps.db || deps.DB || DB;
    const cloudDeliver = hasCloudDeliver(deps.cloudDeliver) ? deps.cloudDeliver : null;
    const log = (lvl, msg) => {
      try {
        if (typeof deps.log === 'function') deps.log(lvl, `[Flow付费] ${msg}`);
      } catch (_) {}
    };
    const appendTaskLog = (task, text, lvl = 'info', { toFlowLog = true } = {}) => {
      const line = String(text || '').trim();
      if (!line || !task) return;
      const existing = Array.isArray(task.logs)
        ? task.logs
        : (Array.isArray(task.log) ? task.log : []);
      const isPollHeartbeat = /^(?:等待视频出现|生成中(?:\s|$))/.test(line);
      const lastEntry = existing.length ? String(existing[existing.length - 1] || '') : '';
      const lastBody = lastEntry.replace(/^\d{2}:\d{2}:\d{2}\s+/, '');
      if (isPollHeartbeat && /^(?:等待视频出现|生成中(?:\s|$))/.test(lastBody)) {
        return;
      }
      const stamped = `${new Date(now()).toTimeString().slice(0, 8)} ${line}`;
      const next = [...existing, stamped].slice(-40);
      task.logs = next;
      task.log = next;
      if (toFlowLog && !isPollHeartbeat) {
        const label = task.segmentName || task.productName || task.id;
        log(lvl, `${label} — ${line}`);
      }
    };
    const workerTabs = root.BAMFlowWorkerTabs = root.BAMFlowWorkerTabs || new Set();

    let accounts = {};
    let recycledIds = new Set();
    let hasSyncedContainers = false;
    let linkedAccountIds = new Set();
    const isLinkedAccount = id => !hasSyncedContainers || linkedAccountIds.has(id);
    let settings = { running: true, concurrency: DEFAULT_CONCURRENCY, projectMode: 'reuse' };
    let tasksMap = {};

    const MAX_BATCH_PROJECT_CACHE = 200;
    const batchProjectCache = new Map(); // `${accountId}:${batchId}` -> { url, title }
    const batchProjectPending = new Map(); // `${accountId}:${batchId}` -> Promise<{ url, title }>
    const activeJobs = new Map(); // taskId -> { accountId, tabId }
    const accountActiveCount = new Map(); // accountId -> count
    const accountTabs = new Map(); // accountId -> Set<tabId>
    const busyTabs = new Set(); // tabId currently running check/login/job
    const pauseReq = new Set();
    const cancelReq = new Set();
    const removeReq = new Set();

    let loadPromise = null;
    let syncPromise = null;
    let syncAgain = false;
    let syncTimer = null;
    let notifyTimer = null;
    let cooldownTimer = null;
    let unregPlatform = null;
    let unregWake = null;
    let ticking = false;
    let tickAgain = false;
    let connected = false;
    let rrCursor = 0;

    function setBatchProjectCacheEntry(key, val) {
      if (batchProjectCache.has(key)) batchProjectCache.delete(key);
      batchProjectCache.set(key, val);
      while (batchProjectCache.size > MAX_BATCH_PROJECT_CACHE) {
        const firstKey = batchProjectCache.keys().next().value;
        batchProjectCache.delete(firstKey);
      }
    }

    function registerCoordinator() {
      root.BAMContainerCoordinator?.registerProvider?.('flow_paid', () => ({
        busyIds: [...accountActiveCount.entries()].filter(([, n]) => n > 0).map(([id]) => id),
        emailsById: Object.fromEntries(
          Object.entries(accounts)
            .filter(([id, a]) => a && !recycledIds.has(id) && isLinkedAccount(id) && a.email)
            .map(([id, a]) => [id, a.email])
        )
      }));
      root.BAMFlowPaidBusyTab = tid => busyTabs.has(tid);
      root.BAMFlowPaidBusyAccounts = () => [...accountActiveCount.entries()].filter(([, n]) => n > 0).map(([id]) => id);
    }
    registerCoordinator();

    function getDuplicateEmailSiblings() {
      const byMail = new Map();
      for (const a of Object.values(accounts)) {
        if (!a || recycledIds.has(a.id) || !isLinkedAccount(a.id)) continue;
        const rawMail = a.email || root.BAMContainerCoordinator?.getKnownEmail?.(a.id) || '';
        const ek = emailKey(rawMail);
        if (!ek) continue;
        let arr = byMail.get(ek);
        if (!arr) { arr = []; byMail.set(ek, arr); }
        arr.push(a);
      }
      const dupOfMap = new Map();
      const statusRank = s => (s === 'ok' || s === 'ready') ? 0 : (s === 'unknown' || !s ? 1 : 2);
      const numOf = a => {
        const m = String(a?.name || a?.id || '').match(/\d+/);
        return m ? parseInt(m[0], 10) : 999999;
      };
      for (const arr of byMail.values()) {
        if (arr.length < 2) continue;
        arr.sort((x, y) => {
          const xe = x.enabled === false ? 1 : 0;
          const ye = y.enabled === false ? 1 : 0;
          if (xe !== ye) return xe - ye;
          const xs = statusRank(x.status);
          const ys = statusRank(y.status);
          if (xs !== ys) return xs - ys;
          const xa = (accountActiveCount.get(x.id) || 0) > 0 ? 0 : 1;
          const ya = (accountActiveCount.get(y.id) || 0) > 0 ? 0 : 1;
          if (xa !== ya) return xa - ya;
          const xz = (x.zeroCostConfirmed || x.zeroCreditConfirmed) ? 0 : 1;
          const yz = (y.zeroCostConfirmed || y.zeroCreditConfirmed) ? 0 : 1;
          if (xz !== yz) return xz - yz;
          const xn = numOf(x);
          const yn = numOf(y);
          if (xn !== yn) return xn - yn;
          return String(x.id).localeCompare(String(y.id));
        });
        const primary = arr[0];
        for (let i = 1; i < arr.length; i++) {
          dupOfMap.set(arr[i].id, primary);
        }
      }
      return dupOfMap;
    }

    function notify() {
      clearTimeout(notifyTimer);
      notifyTimer = setTimeout(() => {
        if (api?.runtime?.sendMessage) {
          api.runtime.sendMessage({ event: 'bam.flowPaid.changed' }).catch(() => {});
        }
      }, 150);
    }

    async function saveAccounts() {
      if (!db || typeof db.set !== 'function') return;
      const clean = {};
      for (const [id, a] of Object.entries(accounts)) {
        if (!a) continue;
        const {
          busy: _b, activeCount: _ac, runningCount: _rc, hasTab: _ht,
          workerTabId: _wt, password: _pw, twoFactorCode: _tf, ...rest
        } = a;
        if (rest.status === 'busy') {
          rest.status = rest.everLoggedIn ? 'ok' : 'unknown';
        }
        clean[id] = rest;
      }
      await db.set(ACCOUNTS_KV_KEY, clean).catch(() => {});
    }

    async function saveSettings() {
      if (!db || typeof db.set !== 'function') return;
      await db.set(SETTINGS_KV_KEY, {
        running: !!settings.running,
        concurrency: clampConcurrency(settings.concurrency, DEFAULT_CONCURRENCY),
        projectMode: settings.projectMode === 'new' ? 'new' : 'reuse'
      }).catch(() => {});
    }

    async function saveTasks() {
      if (!db || typeof db.set !== 'function') return;
      await db.set(TASKS_KV_KEY, tasksMap).catch(() => {});
    }

    function recordAccountProject(a, url, title = '') {
      if (!a) return false;
      const cleanUrl = cleanProjectUrl(url);
      if (!runner.FLOW_PROJECT.test(cleanUrl)) return false;
      const ts = now();
      const cleanTitle = String(title || '').trim();
      const hist = Array.isArray(a.projectHistory) ? a.projectHistory : [];
      const existing = hist.find(it => it && cleanProjectUrl(it.url) === cleanUrl) || null;
      const resolvedTitle = cleanTitle
        || String(existing?.title || (cleanProjectUrl(a.lastProjectUrl) === cleanUrl ? a.lastProjectTitle : '') || '').trim();
      const entry = {
        url: cleanUrl,
        title: resolvedTitle,
        createdAt: Number(existing?.createdAt) || ts,
        lastUsedAt: ts
      };
      const nextHist = [
        entry,
        ...hist.filter(it => it && cleanProjectUrl(it.url) !== cleanUrl)
      ].slice(0, MAX_PROJECT_HISTORY);
      a.lastProjectUrl = cleanUrl;
      a.lastProjectTitle = resolvedTitle;
      a.projectHistory = nextHist;
      return true;
    }

    async function load() {
      if (loadPromise) return loadPromise;
      loadPromise = (async () => {
        if (db && typeof db.get === 'function') {
          const [savedAcc, savedSet, savedTasks] = await Promise.all([
            db.get(ACCOUNTS_KV_KEY).catch(() => null),
            db.get(SETTINGS_KV_KEY).catch(() => null),
            db.get(TASKS_KV_KEY).catch(() => null)
          ]);
          if (savedAcc && typeof savedAcc === 'object' && !Array.isArray(savedAcc)) {
            accounts = {};
            let accMigrated = false;
            for (const [id, a] of Object.entries(savedAcc)) {
              if (!a || typeof a !== 'object') continue;
              const seenUrls = new Set();
              const hist = [];
              if (Array.isArray(a.projectHistory)) {
                for (const it of a.projectHistory) {
                  if (!it || typeof it !== 'object') continue;
                  const u = cleanProjectUrl(it.url);
                  if (!runner.FLOW_PROJECT.test(u) || seenUrls.has(u)) continue;
                  seenUrls.add(u);
                  const ts = Number(it.lastUsedAt) || Number(it.createdAt) || now();
                  hist.push({
                    url: u,
                    title: String(it.title || '').trim(),
                    createdAt: Number(it.createdAt) || ts,
                    lastUsedAt: ts
                  });
                  if (hist.length >= MAX_PROJECT_HISTORY) break;
                }
              }
              const lastUrl = runner.FLOW_PROJECT.test(cleanProjectUrl(a.lastProjectUrl))
                ? cleanProjectUrl(a.lastProjectUrl)
                : '';
              let lastTitle = String(a.lastProjectTitle || '').trim();
              if (lastUrl && !hist.length) {
                const ts = Number(a.lastUsedAt) || Number(a.checkedAt) || now();
                hist.push({ url: lastUrl, title: lastTitle, createdAt: ts, lastUsedAt: ts });
                accMigrated = true;
              } else if (lastUrl && !lastTitle) {
                const match = hist.find(it => it.url === lastUrl);
                if (match?.title) lastTitle = match.title;
              }
              if (a.status === 'busy' || a.busy === true) accMigrated = true;
              accounts[id] = {
                ...a,
                id,
                status: a.status === 'busy' ? (a.everLoggedIn ? 'ok' : 'unknown') : (a.status || 'unknown'),
                everLoggedIn: Boolean(a.everLoggedIn || a.signedIn === true || a.status === 'ok'),
                lastProjectUrl: lastUrl,
                lastProjectTitle: lastTitle,
                projectHistory: hist,
                busy: false,
                activeCount: 0,
                concurrency: clampConcurrency(a.concurrency, DEFAULT_CONCURRENCY)
              };
            }
            if (accMigrated) await saveAccounts();
          }
          if (savedSet && typeof savedSet === 'object') {
            settings = {
              running: savedSet.running !== undefined ? !!savedSet.running : true,
              concurrency: clampConcurrency(savedSet.concurrency, DEFAULT_CONCURRENCY),
              projectMode: savedSet.projectMode === 'new' ? 'new' : 'reuse'
            };
          }
          if (savedTasks && typeof savedTasks === 'object' && !Array.isArray(savedTasks)) {
            tasksMap = { ...savedTasks };
            let repaired = false;
            const needFileBackfill = [];
            const sortedVals = Object.values(tasksMap).filter(Boolean).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
            sortedVals.forEach((t, i) => {
              if (t.status === 'running' || t.status === 'downloading') {
                const mediaUrl = String(t.mediaUrl || t.videoUrl || t.url || '').trim();
                const hasMediaUrl = /^https:\/\//i.test(mediaUrl);
                const hasRemoteHandle = Boolean(
                  (t.remoteId || t.mediaId || (Array.isArray(t.genIds) && t.genIds.length)) &&
                  (t.accountId || t.account)
                );
                if (hasMediaUrl) {
                  // Phase 3 WAL: mediaUrl already captured -> resume direct download/cloud upload (0 re-submit)
                  t.status = 'resume';
                  t.resumePhase = 'download';
                  t.mediaUrl = mediaUrl;
                  t.stage = '重启后继续下载/回传（0 重投）';
                } else if (hasRemoteHandle) {
                  // Phase 2a WAL: deterministic remote/media ID exists -> auto-resume polling/redownload (0 re-submit)
                  t.status = 'resume';
                  t.resumePhase = 'poll';
                  t.stage = '重启后自动续拉结果（0 重投）';
                } else if (t.submittedAt > 0 || t.clicked) {
                  // Phase 2b WAL: already clicked generate without deterministic remoteId -> NEVER silently re-submit!
                  t.status = 'crash_uncertain';
                  t.uncertain = true;
                  t.stage = '中断待确认';
                  t.error = '程序在已提交/生成阶段中断且未拿到远端编号，为防重复扣费已挂起；请核对后点击「重试」';
                } else {
                  // Phase 1 WAL: not yet submitted -> safely return to queued
                  t.status = 'queued';
                  t.stage = '等待重试（重启恢复）';
                }
                t.updatedAt = now();
                repaired = true;
              }
              if (!t.productId && t.batchId) {
                t.productId = t.batchId;
                repaired = true;
              }
              if (!t.segNo) {
                const m = String(t.segmentName || t.productName || '').match(/(\d+)$/);
                t.segNo = m ? Number(m[1]) : (t.segIndex || i + 1);
                t.imageNo = t.imageNo || t.segNo;
                t.copy = t.copy || 1;
                t.version = t.version || 1;
                t.seq = t.seq || i + 1;
                repaired = true;
              }
              if (t.status === 'done' && !t.file && !t.filePath && t.downloadId == null) {
                needFileBackfill.push(t);
              }
            });
            if (needFileBackfill.length && api?.downloads?.search) {
              const allDl = await api.downloads.search({ state: 'complete', limit: 200 }).catch(() => []);
              for (const t of needFileBackfill) {
                const seg = String(t.segmentName || t.productName || t.id).trim();
                const batch = String(t.batchName || '').trim();
                const norm = p => String(p || '').replace(/\\/g, '/').toLowerCase();
                const wantFull = batch ? norm(`${batch}/${seg}.mp4`) : '';
                const wantTail = norm(`/${seg}.mp4`);
                const hit = (allDl || []).find(d => {
                  const f = norm(d?.filename);
                  if (!f || d?.exists === false) return false;
                  if (wantFull) return f.endsWith(wantFull);
                  if (!f.endsWith(wantTail)) return false;
                  const taskTs = Number(t.doneAt || t.startedAt || 0);
                  const dlTs = typeof d?.startTime === 'number'
                    ? d.startTime
                    : (d?.startTime ? Date.parse(d.startTime) : NaN);
                  return taskTs > 0 && Number.isFinite(dlTs) && Math.abs(dlTs - taskTs) <= 10 * 60 * 1000;
                });
                if (hit && hit.filename) {
                  t.file = hit.filename;
                  t.filePath = hit.filename;
                  t.downloadId = hit.id ?? null;
                  if (hit.fileSize) t.bytes = hit.fileSize;
                  if (!t.doneAt && t.finishedAt) { t.doneAt = t.finishedAt; t.completedAt = t.finishedAt; }
                  repaired = true;
                }
              }
            }
            if (repaired) await saveTasks();
          }
        }
        registerCoordinator();
        await syncAccounts();
      })();
      return loadPromise;
    }

    async function syncAccounts() {
      syncAgain = true;
      if (syncPromise) return syncPromise;
      syncPromise = (async () => {
        do {
          syncAgain = false;
          const hasCiQuery = typeof api?.contextualIdentities?.query === 'function';
          const [csRaw, stored] = await Promise.all([
            hasCiQuery ? api.contextualIdentities.query({}).catch(() => null) : Promise.resolve(null),
            api?.storage?.local?.get ? api.storage.local.get('bam_rebuild_prefs').catch(() => ({})) : Promise.resolve({})
          ]);
          const cs = Array.isArray(csRaw) ? csRaw : [];
          const prefs = stored?.bam_rebuild_prefs && typeof stored.bam_rebuild_prefs === 'object' ? stored.bam_rebuild_prefs : {};
          const groupNamesById = new Map(
            (Array.isArray(prefs.groups) ? prefs.groups : [])
              .filter(g => g && g.id)
              .map(g => [g.id, String(g.name || '').trim()])
          );
          const prefsAccounts = prefs.accounts && typeof prefs.accounts === 'object' ? prefs.accounts : {};
          const nextRecycled = new Set();
          for (const [aid, metaObj] of Object.entries(prefsAccounts)) {
            if (metaObj && metaObj.recycled === true) nextRecycled.add(aid);
          }
          recycledIds = nextRecycled;
          const groupNameOf = c => groupNamesById.get(prefsAccounts[c?.cookieStoreId]?.groupId) || String(c?.groupName || '').trim();

          const allLiveContainerIds = new Set(cs.filter(c => c && c.cookieStoreId).map(c => c.cookieStoreId));
          const paidContainers = typeof root.BAMPlatformRegistry?.listEligibleContainers === 'function'
            ? root.BAMPlatformRegistry.listEligibleContainers('flow_paid', cs, prefs, root.BAMContainerCoordinator?.getAllKnownEmails?.() || {})
            : cs.filter(c => c && c.cookieStoreId && !recycledIds.has(c.cookieStoreId) && isFlowPaidGroupName(groupNameOf(c)));
          if (Array.isArray(csRaw)) {
            hasSyncedContainers = true;
            linkedAccountIds = new Set(paidContainers.map(c => c.cookieStoreId).filter(Boolean));
          }
          let changed = false;

          for (const c of paidContainers) {
            const id = c.cookieStoreId;
            const gName = groupNameOf(c);
            const existing = accounts[id];
            if (!existing) {
              accounts[id] = {
                id,
                name: c.name || id,
                groupName: gName,
                enabled: true,
                status: 'unknown',
                signedIn: null,
                hasLowerPriority: null,
                zeroCostConfirmed: null,
                zeroCreditConfirmed: null,
                credits: null,
                email: '',
                lastProjectUrl: '',
                lastProjectTitle: '',
                projectHistory: [],
                concurrency: clampConcurrency(settings.concurrency, DEFAULT_CONCURRENCY),
                busy: false,
                activeCount: 0,
                note: '',
                error: '',
                checkedAt: 0,
                lastUsedAt: 0
              };
              changed = true;
            } else {
              if (existing.name !== (c.name || id)) { existing.name = c.name || id; changed = true; }
              if (existing.groupName !== gName) { existing.groupName = gName; changed = true; }
              if (existing.enabled === undefined) { existing.enabled = true; changed = true; }
              if (!existing.status) { existing.status = 'unknown'; changed = true; }
              if (existing.lastProjectTitle === undefined) { existing.lastProjectTitle = ''; changed = true; }
              if (!Array.isArray(existing.projectHistory)) { existing.projectHistory = []; changed = true; }
              if (!existing.concurrency) { existing.concurrency = clampConcurrency(settings.concurrency, DEFAULT_CONCURRENCY); changed = true; }
            }
          }

          for (const id of Object.keys(accounts)) {
            if (Array.isArray(csRaw) && !allLiveContainerIds.has(id)) {
              delete accounts[id];
              accountActiveCount.delete(id);
              accountTabs.delete(id);
              changed = true;
            }
          }
          if (changed) {
            await saveAccounts();
            notify();
          }
        } while (syncAgain);
      })().finally(() => { syncPromise = null; });
      return syncPromise;
    }

    function scheduleAccountSync() {
      if (syncTimer !== null) return;
      syncTimer = setTimeout(() => {
        syncTimer = null;
        Promise.resolve(load()).then(syncAccounts).then(notify).catch(() => {});
      }, 80);
    }

    async function hostWindow() {
      if (!api?.windows?.getAll) return undefined;
      const all = await api.windows.getAll({ windowTypes: ['normal'] }).catch(() => []);
      return all.find(x => !x.incognito && x.focused)?.id || all.find(x => !x.incognito)?.id;
    }

    async function waitLoaded(tabId, ms = 30000) {
      if (!api?.tabs?.get) return null;
      const start = Date.now();
      while (Date.now() - start < ms) {
        const t = await api.tabs.get(tabId).catch(() => null);
        if (!t) return null;
        if (t.status === 'complete' && t.url && t.url !== 'about:blank') return t;
        await sleep(300);
      }
      return api.tabs.get(tabId).catch(() => null);
    }

    async function navigateTab(tabId, url, settleMs = 1500) {
      await api.tabs.update(tabId, { url }).catch(() => null);
      await sleep(250);
      const t = await waitLoaded(tabId, 30000);
      if (settleMs > 0) await sleep(settleMs);
      const fresh = await api.tabs.get(tabId).catch(() => null);
      return fresh || t;
    }

    function registerAccountTab(accountId, tabId) {
      if (tabId == null) return;
      let set = accountTabs.get(accountId);
      if (!set) { set = new Set(); accountTabs.set(accountId, set); }
      set.add(tabId);
      workerTabs.add(tabId);
    }

    function unregisterAccountTab(accountId, tabId) {
      const set = accountTabs.get(accountId);
      if (set) {
        set.delete(tabId);
        if (!set.size) accountTabs.delete(accountId);
      }
      workerTabs.delete(tabId);
      busyTabs.delete(tabId);
    }

    async function acquireTab(accountId, targetUrl = FLOW_HOME) {
      const set = accountTabs.get(accountId);
      if (set && set.size && api?.tabs?.get) {
        for (const tid of [...set]) {
          if (busyTabs.has(tid) || runner?.busy?.(tid)) continue;
          // Reserve synchronously BEFORE await so concurrent acquireTab calls on the same account never grab the same tab.
          busyTabs.add(tid);
          const t = await api.tabs.get(tid).catch(() => null);
          if (!t || t.cookieStoreId !== accountId) {
            busyTabs.delete(tid);
            unregisterAccountTab(accountId, tid);
            continue;
          }
          if (t.hidden && api?.tabs?.show) {
            await api.tabs.show([tid]).catch(() => {});
          }
          if (targetUrl && !isInjectableUrl(t.url)) {
            await navigateTab(tid, targetUrl, 1200);
          }
          const refreshed = await api.tabs.get(tid).catch(() => t);
          if (!refreshed || refreshed.cookieStoreId !== accountId) {
            busyTabs.delete(tid);
            unregisterAccountTab(accountId, tid);
            continue;
          }
          return refreshed;
        }
      }
      const windowId = await hostWindow();
      const tab = await api.tabs.create({
        windowId,
        url: targetUrl || FLOW_HOME,
        cookieStoreId: accountId,
        active: false
      });
      registerAccountTab(accountId, tab.id);
      busyTabs.add(tab.id);
      if (api?.sessions?.setTabValue) {
        api.sessions.setTabValue(tab.id, 'bamWorker', '1').catch(() => {});
      }
      // Keep Flow Paid worker tabs visible (active: false only, never tabs.hide) so users can inspect concurrent tabs directly
      // and Firefox does not aggressively throttle hidden tabs.
      Promise.resolve(api?.tabs?.update?.(tab.id, { autoDiscardable: false })).catch(() => {});
      const loadedTab = await waitLoaded(tab.id, 35000);
      if (!loadedTab) {
        unregisterAccountTab(accountId, tab.id);
        throw Error('工作标签被关闭');
      }
      await sleep(1800);
      return loadedTab;
    }

    function releaseTabUse(tabId) {
      if (tabId != null) busyTabs.delete(tabId);
    }

    async function closeAccountTabs(accountId) {
      const set = accountTabs.get(accountId);
      const ids = set ? [...set] : [];
      if (api?.tabs?.query) {
        const queried = await api.tabs.query({ cookieStoreId: accountId }).catch(() => []);
        for (const t of queried || []) {
          if (t && t.id != null && !ids.includes(t.id) && isFlowUrl(t.url)) ids.push(t.id);
        }
      }
      for (const tid of ids) {
        unregisterAccountTab(accountId, tid);
        await api?.tabs?.remove?.(tid).catch(() => {});
      }
      return ids.length;
    }

    async function createAndEnterProject(accountId, tab, title = '', onTabReplaced = null) {
      const a = accounts[accountId];
      let curTab = tab;
      let replacedTab = null;
      try {
        if (!curTab || !isFlowUrl(curTab.url) || runner.FLOW_PROJECT.test(curTab.url || '')) {
          curTab = await navigateTab(curTab.id, FLOW_HOME, 1500) || curTab;
        }
        let r = await runner.inject(curTab.id, 'createProject').catch(e => ({ ok: false, error: String(e?.message || e) }));
        if (!r?.ok && isHostPermErr(r?.error)) {
          await navigateTab(curTab.id, FLOW_HOME, 2000);
          r = await runner.inject(curTab.id, 'createProject').catch(e => ({ ok: false, error: String(e?.message || e) }));
        }
        if (!r?.ok && /首页上没有“新建项目”按钮|无法打开|页面助手未加载/i.test(String(r?.error || ''))) {
          // Stale/wedged hidden tab fallback: close it and retry once on a fresh tab.
          const oldTid = curTab?.id;
          if (oldTid != null) {
            releaseTabUse(oldTid);
            unregisterAccountTab(accountId, oldTid);
            await api?.tabs?.remove?.(oldTid).catch(() => {});
          }
          curTab = await acquireTab(accountId, FLOW_HOME);
          replacedTab = curTab;
          if (typeof onTabReplaced === 'function') {
            try { onTabReplaced(curTab); } catch (_) {}
          }
          await sleep(2500);
          r = await runner.inject(curTab.id, 'createProject').catch(e => ({ ok: false, error: String(e?.message || e) }));
        }
        if (!r?.ok) throw Error(r?.error || '无法创建 Flow 项目');
        // Wait for SPA route transition into /project/<uuid> (up to 15s) instead of a fixed 2.2s sleep.
        const waitEnd = Date.now() + 15000;
        while (Date.now() < waitEnd) {
          await sleep(800);
          curTab = (await api.tabs.get(curTab.id).catch(() => curTab)) || curTab;
          if (runner.FLOW_PROJECT.test(curTab.url || '')) break;
        }
        if (!hasLang(curTab.url)) {
          curTab = (await navigateTab(curTab.id, withLang(curTab.url), 1500)) || curTab;
        }
        const projUrl = cleanProjectUrl(curTab.url);
        let verifiedTitle = String(title || '').trim();
        if (verifiedTitle && runner.FLOW_PROJECT.test(projUrl)) {
          let renamed = null;
          for (let attempt = 0; attempt <= 3; attempt++) {
            if (attempt > 0) await sleep(1200);
            renamed = await runner.inject(curTab.id, 'renameProject', { title: verifiedTitle }).catch(() => null);
            if (renamed?.ok) break;
          }
          verifiedTitle = String(renamed?.actualTitle || renamed?.title || verifiedTitle).trim();
        }
        if (a && runner.FLOW_PROJECT.test(projUrl)) {
          recordAccountProject(a, projUrl, verifiedTitle);
          await saveAccounts();
        }
        if (curTab && typeof curTab === 'object') {
          curTab._projectUrl = projUrl;
          curTab._projectTitle = verifiedTitle;
        }
        return curTab;
      } catch (err) {
        if (replacedTab && replacedTab.id != null && typeof onTabReplaced !== 'function') {
          releaseTabUse(replacedTab.id);
        }
        throw err;
      }
    }

    async function ensureProjectForTask(accountId, tab, task, onTabReplaced = null) {
      const a = accounts[accountId];
      const projectMode = task?.settings?.projectMode === 'new' ? 'new' : 'reuse';
      if (projectMode === 'new') {
        const batchKey = `${accountId}:${task?.batchId || task?.batchName || task?.id || 'default'}`;
        // 1. Reuse the project already created for this batch (prevents 10 tasks creating 10 projects).
        const cached = batchProjectCache.get(batchKey);
        const cachedUrl = typeof cached === 'string' ? cached : cached?.url;
        const cachedTitle = typeof cached === 'string' ? '' : String(cached?.title || '').trim();
        if (cachedUrl && runner.FLOW_PROJECT.test(cachedUrl)) {
          if (cleanProjectUrl(tab.url) !== cachedUrl || /\/edit\//.test(tab.url || '') || !hasLang(tab.url)) {
            tab = (await navigateTab(tab.id, withLang(cachedUrl), 1800)) || tab;
          }
          if (runner.FLOW_PROJECT.test(tab.url || '') && !/\/404(?:\?|$)/i.test(tab.url || '')) {
            if (task) {
              task.projectUrl = cachedUrl;
              task.projectTitle = cachedTitle || a?.lastProjectTitle || '';
              task.projectCreated = false;
              await saveTasks();
            }
            return tab;
          }
          batchProjectCache.delete(batchKey);
        }
        // 2. If a sibling task in the same batch is currently creating the project, wait and reuse it!
        const inflight = batchProjectPending.get(batchKey);
        if (inflight) {
          const shared = await inflight.catch(() => null);
          const sharedUrl = typeof shared === 'string' ? shared : shared?.url;
          const sharedTitle = typeof shared === 'string' ? '' : String(shared?.title || '').trim();
          if (sharedUrl && runner.FLOW_PROJECT.test(sharedUrl)) {
            tab = (await navigateTab(tab.id, withLang(sharedUrl), 1800)) || tab;
            if (runner.FLOW_PROJECT.test(tab.url || '') && !/\/404(?:\?|$)/i.test(tab.url || '')) {
              if (task) {
                task.projectUrl = sharedUrl;
                task.projectTitle = sharedTitle || a?.lastProjectTitle || '';
                task.projectCreated = false;
                await saveTasks();
              }
              return tab;
            }
          }
        }
        // 3. Create exactly ONE new project for this batch (named by explicit projectName or batchName).
        const title = String(task.projectName || task.batchName || `Flow付费_${formatProjectTimestamp(now())}`).trim();
        const createPromise = (async () => {
          const nextTab = await createAndEnterProject(accountId, tab, title, onTabReplaced);
          const pUrl = cleanProjectUrl(nextTab?._projectUrl || nextTab?.url || '');
          const pTitle = String(nextTab?._projectTitle || title || '').trim();
          if (runner.FLOW_PROJECT.test(pUrl)) {
            setBatchProjectCacheEntry(batchKey, { url: pUrl, title: pTitle });
          }
          return { nextTab, pUrl, pTitle };
        })();
        batchProjectPending.set(batchKey, createPromise.then(x => ({ url: x.pUrl, title: x.pTitle })));
        try {
          const { nextTab, pUrl, pTitle } = await createPromise;
          if (task) {
            task.projectUrl = pUrl;
            task.projectTitle = pTitle;
            task.projectCreated = runner.FLOW_PROJECT.test(pUrl);
            await saveTasks();
          }
          return nextTab;
        } finally {
          batchProjectPending.delete(batchKey);
        }
      }
      // reuse mode: prefer explicit task.projectUrl if valid, otherwise reuse a.lastProjectUrl
      const targetUrl = cleanProjectUrl(task?.projectUrl || '');
      if (targetUrl && runner.FLOW_PROJECT.test(targetUrl)) {
        if (cleanProjectUrl(tab.url) !== targetUrl || /\/edit\//.test(tab.url || '') || !hasLang(tab.url)) {
          tab = (await navigateTab(tab.id, withLang(targetUrl), 2000)) || tab;
        }
        if (runner.FLOW_PROJECT.test(tab.url || '') && !/\/404(?:\?|$)/i.test(tab.url || '')) {
          const resolvedUrl = cleanProjectUrl(tab.url);
          if (a) {
            recordAccountProject(a, resolvedUrl, task.projectTitle || '');
            await saveAccounts();
          }
          if (task) {
            task.projectUrl = resolvedUrl;
            task.projectTitle = String(task.projectTitle || a?.lastProjectTitle || '').trim();
            await saveTasks();
          }
          return tab;
        }
      }
      if (a?.lastProjectUrl && runner.FLOW_PROJECT.test(a.lastProjectUrl)) {
        if (cleanProjectUrl(tab.url) !== a.lastProjectUrl || /\/edit\//.test(tab.url || '') || !hasLang(tab.url)) {
          tab = (await navigateTab(tab.id, withLang(a.lastProjectUrl), 2000)) || tab;
        }
        if (runner.FLOW_PROJECT.test(tab.url || '') && !/\/404(?:\?|$)/i.test(tab.url || '')) {
          const resolvedUrl = cleanProjectUrl(tab.url);
          recordAccountProject(a, resolvedUrl, a.lastProjectTitle || '');
          await saveAccounts();
          if (task) {
            task.projectUrl = resolvedUrl;
            task.projectTitle = String(a.lastProjectTitle || '').trim();
            await saveTasks();
          }
          return tab;
        }
        a.lastProjectUrl = '';
        a.lastProjectTitle = '';
        await saveAccounts();
      }
      if (runner.FLOW_PROJECT.test(tab.url || '') && !/\/404(?:\?|$)/i.test(tab.url || '')) {
        const projUrl = cleanProjectUrl(tab.url);
        if (a) {
          recordAccountProject(a, projUrl, '');
          await saveAccounts();
        }
        if (/\/edit\//.test(tab.url || '') || !hasLang(tab.url)) {
          tab = (await navigateTab(tab.id, withLang(projUrl), 2000)) || tab;
        }
        if (task) {
          task.projectUrl = projUrl;
          task.projectTitle = String(a?.lastProjectTitle || '').trim();
          await saveTasks();
        }
        return tab;
      }
      const nextTab = await createAndEnterProject(accountId, tab, '', onTabReplaced);
      if (task) {
        const pUrl = cleanProjectUrl(nextTab?._projectUrl || nextTab?.url || '');
        task.projectUrl = pUrl;
        task.projectTitle = String(nextTab?._projectTitle || a?.lastProjectTitle || '').trim();
        task.projectCreated = runner.FLOW_PROJECT.test(pUrl);
        await saveTasks();
      }
      return nextTab;
    }

    async function withSecrets(a, id) {
      const kp = root.__bamKeePassVaultInstance;
      if (kp && typeof kp.getForContainer === 'function') {
        const fromKp = await kp.getForContainer(id, a?.email || '').catch(() => null);
        if (fromKp && (fromKp.email || fromKp.password || fromKp.twoFactorCode)) {
          return {
            ...a,
            email: fromKp.email || a?.email || '',
            password: fromKp.password || '',
            twoFactorCode: fromKp.twoFactorCode || ''
          };
        }
      }
      return { ...(a || {}), id };
    }

    async function acquireSchedulerLease(req, opts = {}) {
      const sched = root.BAMGlobalScheduler;
      if (!sched) return { ok: true, lease: null };
      if (typeof sched.acquire === 'function') return sched.acquire(req, opts);
      if (typeof sched.tryAcquire === 'function') return sched.tryAcquire(req);
      return { ok: true, lease: null };
    }

    let checkStopRequested = false;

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

    async function checkAccountInner(id, { holdLease = true } = {}) {
      await load();
      const cid = String(id || '').trim();
      if (recycledIds.has(cid)) throw Error('Flow 付费账号已在回收站');
      const a = accounts[cid];
      if (!a || !isLinkedAccount(cid)) throw Error('Flow 付费账号不存在（仅支持已关联「Flow 付费」平台的容器）');

      const knownMail = a.email || root.BAMContainerCoordinator?.getKnownEmail?.(cid) || '';
      let lr = null;
      if (holdLease && (root.BAMGlobalScheduler?.acquire || root.BAMGlobalScheduler?.tryAcquire)) {
        lr = await acquireSchedulerLease({
          platformId: 'flow_paid',
          containerId: cid,
          emailKey: knownMail,
          taskId: 'flow_paid_check:' + cid,
          kind: 'check'
        }, { timeoutMs: 120000, shouldStop: () => checkStopRequested });
        if (lr && !lr.ok) {
          if (lr.reason === 'aborted' || lr.reason === 'cancelled' || checkStopRequested) {
            return { ok: false, id: cid, cancelled: true, status: a.status, error: '已停止检测' };
          }
          return { ok: false, id: cid, busy: true, status: a.status, error: '容器正在其他平台运行，暂无法检测' };
        }
      }
      const leaseId = lr?.lease?.leaseId || '';
      let leaseHb = null;
      let tab = null;
      try {
        leaseHb = leaseId && root.BAMGlobalScheduler?.renew
          ? setInterval(() => { try { root.BAMGlobalScheduler.renew(leaseId); } catch (_) {} }, 45_000)
          : null;
        leaseHb?.unref?.();
        a.busy = true;
        notify();
        tab = await within(acquireTab(cid, FLOW_HOME), 60000, '打开账号标签');
        if (leaseId && tab?.id != null) {
          root.BAMGlobalScheduler?.attachTab?.(leaseId, tab.id, { releaseOnClose: false });
        }
        tab = (await navigateTab(tab.id, FLOW_HOME, 1500)) || tab;

        if (isGoogleAuthUrl(tab.url)) {
          Object.assign(a, {
            status: 'signedOut',
            signedIn: false,
            hasLowerPriority: false,
            zeroCostConfirmed: false,
            zeroCreditConfirmed: false,
            note: '未登录 Google 账号',
            error: '未登录',
            checkedAt: now()
          });
          await saveAccounts();
          notify();
          return { ...a };
        }

        let r = await within(runner.inject(tab.id, 'probePaid'), 45000, '探测 0 点通道')
          .catch(e => ({ ok: false, error: String(e?.message || e) }));

        if (r?.signedIn && r?.needsProject) {
          if (a.lastProjectUrl && runner.FLOW_PROJECT.test(a.lastProjectUrl)) {
            tab = (await navigateTab(tab.id, withLang(a.lastProjectUrl), 2000)) || tab;
          } else if (r.firstProjectUrl && runner.FLOW_PROJECT.test(r.firstProjectUrl)) {
            tab = (await navigateTab(tab.id, withLang(r.firstProjectUrl), 2000)) || tab;
          } else {
            tab = await createAndEnterProject(cid, tab, '', nt => {
              tab = nt;
              if (leaseId && nt?.id != null) root.BAMGlobalScheduler?.attachTab?.(leaseId, nt.id, { releaseOnClose: false });
            });
          }
          if (runner.FLOW_PROJECT.test(tab.url || '')) {
            recordAccountProject(a, tab.url, '');
            r = await within(runner.inject(tab.id, 'probePaid'), 45000, '探测项目页 0 点通道')
              .catch(e => ({ ok: false, error: String(e?.message || e) }));
          }
        }

        if (r?.kind === 'signedOut' || r?.signedIn === false) {
          Object.assign(a, {
            status: 'signedOut',
            signedIn: false,
            hasLowerPriority: false,
            zeroCostConfirmed: false,
            zeroCreditConfirmed: false,
            note: '未登录 Flow',
            error: r?.error || '未登录',
            checkedAt: now()
          });
        } else if (r?.ok && r?.hasLowerPriority && r?.zeroCostConfirmed) {
          Object.assign(a, {
            status: 'ok',
            signedIn: true,
            everLoggedIn: true,
            hasLowerPriority: true,
            zeroCostConfirmed: true,
            zeroCreditConfirmed: true,
            credits: r.credits ?? a.credits ?? null,
            email: r.email || a.email || '',
            note: 'Veo 3.1 - Lite [Lower Priority] 0 点通道可用',
            error: '',
            checkedAt: now()
          });
        } else {
          const optHint = Array.isArray(r?.options) && r.options.length ? `（模型列表：${r.options.slice(0, 8).join(' / ')}）` : '';
          Object.assign(a, {
            status: 'noLowerPriority',
            signedIn: r?.signedIn !== false,
            ...(r?.signedIn !== false ? { everLoggedIn: true } : {}),
            hasLowerPriority: !!r?.hasLowerPriority,
            zeroCostConfirmed: false,
            zeroCreditConfirmed: false,
            credits: r?.credits ?? a.credits ?? null,
            email: r?.email || a.email || '',
            note: (r?.error || (r?.hasLowerPriority ? '未确认 0 点消耗，已禁止提交' : '无 Veo 3.1 - Lite [Lower Priority] 0 点通道')) + optHint,
            error: r?.error || '',
            checkedAt: now()
          });
        }
        const probedProjUrl = a.lastProjectUrl || (runner.FLOW_PROJECT.test(tab.url || '') ? cleanProjectUrl(tab.url) : '');
        if (r?.projectTitle && probedProjUrl) {
          recordAccountProject(a, probedProjUrl, r.projectTitle);
        }
        await saveAccounts();
        notify();
        return { ...a };
      } finally {
        if (tab) releaseTabUse(tab.id);
        a.busy = false;
        if (leaseHb) clearInterval(leaseHb);
        if (leaseId) {
          try { root.BAMGlobalScheduler?.release?.(leaseId); } catch (_) {}
          try { root.BAMGlobalScheduler?.requestPump?.('flow_paid:checkDone'); } catch (_) {}
        }
        notify();
      }
    }

    async function checkAccount(id) {
      return checkAccountInner(id, { holdLease: true });
    }

    async function checkAccounts(ids) {
      await load();
      checkStopRequested = false;
      let targets = Array.isArray(ids) ? [...new Set(ids.map(x => String(x || '').trim()).filter(Boolean))] : [];
      if (!targets.length) {
        targets = Object.values(accounts).filter(a => a && !recycledIds.has(a.id) && isLinkedAccount(a.id) && !a.busy).map(a => a.id);
      }
      const checkCap = Math.max(1, Math.min(3, Number(deps.flowTasks?.sharedPool?.getSettings?.()?.checkConcurrency) || 3));
      const results = await runWithPool(targets, checkCap, cid => {
        if (checkStopRequested) return Promise.resolve({ id: cid, cancelled: true, error: '已停止检测' });
        return checkAccount(cid).catch(e => ({ id: cid, status: 'error', error: String(e?.message || e) }));
      });
      return { total: targets.length, results };
    }

    let loginStopRequested = false;
    const BG_AUTO_RELOGIN_CAP = 1;

    async function loginOneAccount(cid, { background = false } = {}) {
      if (loginStopRequested || (background && !settings.running)) {
        return { ok: false, id: cid, cancelled: true, error: '已停止登录' };
      }
      if (recycledIds.has(cid)) throw Error('Flow 付费账号已在回收站');
      const a = accounts[cid];
      if (!a || !isLinkedAccount(cid)) throw Error('Flow 付费账号不存在');
      const flowLogin = root.BAMFlowLogin;
      if (!flowLogin || typeof flowLogin.runFlowLogin !== 'function') {
        throw Error('Google 自动登录模块未初始化');
      }
      const knownMail = a.email || root.BAMContainerCoordinator?.getKnownEmail?.(cid) || '';
      let lr = null;
      if (root.BAMGlobalScheduler?.acquire || root.BAMGlobalScheduler?.tryAcquire) {
        lr = await acquireSchedulerLease({
          platformId: 'flow_paid',
          containerId: cid,
          emailKey: knownMail,
          taskId: 'flow_paid_login:' + cid,
          kind: 'login'
        }, { timeoutMs: 120000, shouldStop: () => loginStopRequested || (background && !settings.running) });
        if (lr && !lr.ok) {
          if (lr.reason === 'aborted' || lr.reason === 'cancelled' || loginStopRequested) {
            return { ok: false, id: cid, cancelled: true, error: '已停止登录' };
          }
          if (lr.reason === 'container_busy' || lr.reason === 'email_busy') {
            return { ok: false, id: cid, skipped: true, busy: true, error: '容器正在其他平台运行，暂缓登录' };
          }
          return { ok: false, id: cid, skipped: true, busy: true, error: '全局调度忙，暂缓登录' };
        }
      }
      const leaseId = lr?.lease?.leaseId || '';
      let leaseHb = null;
      let tab = null;
      try {
        leaseHb = leaseId && root.BAMGlobalScheduler?.renew
          ? setInterval(() => { try { root.BAMGlobalScheduler.renew(leaseId); } catch (_) {} }, 45_000)
          : null;
        leaseHb?.unref?.();
        a.busy = true;
        a.note = '正在执行 Google L1/L2/L3 免密登录…';
        notify();
        tab = await within(acquireTab(cid, FLOW_HOME), 60000, '打开登录标签');
        if (leaseId && tab?.id != null) {
          root.BAMGlobalScheduler?.attachTab?.(leaseId, tab.id, { releaseOnClose: false });
        }
        const creds = await withSecrets(a, cid);
        const out = await flowLogin.runFlowLogin(
          api,
          tab.id,
          creds,
          step => { a.note = `自动登录：${step}`; notify(); },
          { targetUrl: FLOW_HOME, allowNoCreds: true, ...(lr?.ok ? { leaseHeld: true } : {}) }
        ).catch(e => ({ ok: false, error: String(e?.message || e) }));

        if (out && out.unusable) {
          Object.assign(a, {
            status: 'noLowerPriority',
            signedIn: false,
            hasLowerPriority: false,
            zeroCostConfirmed: false,
            zeroCreditConfirmed: false,
            note: out.unusable,
            error: out.unusable,
            checkedAt: now()
          });
          await saveAccounts();
          notify();
          return { ok: false, id: cid, error: out.unusable };
        }
        if (out && out.ok) {
          a.everLoggedIn = true;
        }
        releaseTabUse(tab.id);
        tab = null;
        a.busy = false;
        const checked = await checkAccountInner(cid, { holdLease: false });
        return { ok: checked.status === 'ok', id: cid, account: checked };
      } finally {
        if (tab) releaseTabUse(tab.id);
        a.busy = false;
        if (leaseHb) clearInterval(leaseHb);
        if (leaseId) {
          try { root.BAMGlobalScheduler?.release?.(leaseId); } catch (_) {}
          try { root.BAMGlobalScheduler?.requestPump?.('flow_paid:loginDone'); } catch (_) {}
        }
        notify();
      }
    }

    async function loginAccounts(ids, opts = {}) {
      await load();
      loginStopRequested = false;
      const isBg = Boolean(opts?.background);
      let targets = Array.isArray(ids) ? [...new Set(ids.map(x => String(x || '').trim()).filter(Boolean))] : [];
      if (!targets.length) {
        targets = Object.values(accounts).filter(a => a && !recycledIds.has(a.id) && isLinkedAccount(a.id) && !a.busy).map(a => a.id);
      }
      const cap = isBg
        ? BG_AUTO_RELOGIN_CAP
        : Math.max(1, Math.min(BG_AUTO_RELOGIN_CAP, Number(deps.flowTasks?.sharedPool?.getSettings?.()?.loginConcurrency) || 1));
      const results = await runWithPool(targets, cap, cid => {
        if (loginStopRequested || (isBg && !settings.running)) {
          return Promise.resolve({ ok: false, id: cid, cancelled: true, error: '已停止登录' });
        }
        return loginOneAccount(cid, { background: isBg }).catch(e => ({ ok: false, id: cid, error: String(e?.message || e) }));
      });
      return {
        total: targets.length,
        ok: results.filter(r => r.ok).length,
        failed: results.filter(r => !r.ok).length,
        results
      };
    }

    const ACCOUNT_COOLDOWN_MS = 10 * 60 * 1000;
function diagnoseFlowPaidPolicy(resOrErr, task) {
  const hasRefImages = Boolean(
    task && (task.imageId || (Array.isArray(task.imageIds) && task.imageIds.length) || (Array.isArray(task.images) && task.images.length) || (Array.isArray(task.refImages) && task.refImages.length) || task.firstFrame || task.lastFrame)
  );
  const input = {
    platform: 'flow_paid',
    error: resOrErr?.error || resOrErr?.message || '',
    code: resOrErr?.code || '',
    errorCode: resOrErr?.errorCode || '',
    failureCode: resOrErr?.failureCode || '',
    policyCode: resOrErr?.policyCode || '',
    errorCategory: resOrErr?.errorCategory || '',
    errorClass: resOrErr?.errorClass || '',
    policy: resOrErr?.policy === true,
    explicitPolicy: resOrErr?.explicitPolicy === true || resOrErr?.errorClass === 'policy',
    rawReason: resOrErr?.rawReason || resOrErr?.diag || resOrErr?.error || resOrErr?.message || '',
    hasRefImages
  };
  if (root.BAMPolicyGuard?.diagnosePolicyBlock) {
    return root.BAMPolicyGuard.diagnosePolicyBlock(input);
  }
  if (input.policy || input.explicitPolicy) {
    return {
      isPolicyBlock: true,
      policyKind: 'prompt_safety',
      badgeLabel: '敏感内容审核拦截',
      accountPenalty: false,
      allowAccountFailover: false,
      pointsCharged: false,
      canRetryDropImages: false,
      remediationHint: '触发平台内容安全审核拦截（未伤账号、不扣配额）。请点击「改词重投」或更换参考图后再试。'
    };
  }
  return { isPolicyBlock: false };
}
function clearFlowPaidPolicyFields(t) {
  if (!t) return;
  t.policy = false;
  t.policyBlocked = false;
  t.policyKind = '';
  t.policyBadge = '';
  t.remediationHint = '';
}
function stripFlowPaidRefImages(t) {
  if (!t) return;
  t.imageId = '';
  t.imageIds = [];
  t.images = [];
  t.refImages = [];
  t.firstFrame = null;
  t.lastFrame = null;
  t.imageName = '';
  t.settings = normalizeTaskSettings({ ...(t.settings || {}), footage: '帧' }, 0);
}
    function clearCooldownTimer() {
      if (cooldownTimer) {
        clearTimeout(cooldownTimer);
        cooldownTimer = null;
      }
    }
    function scheduleCooldownWake(targetMs) {
      clearCooldownTimer();
      if (!targetMs || !settings.running) return;
      const hasPending = Object.values(tasksMap).some(t => t && (t.status === 'queued' || t.status === 'resume'));
      if (!hasPending) return;
      const delay = Math.max(100, targetMs - now() + 100);
      cooldownTimer = setTimeout(() => {
        cooldownTimer = null;
        tick().catch(() => {});
      }, delay);
      cooldownTimer?.unref?.();
    }
    function recoverExpiredCooldowns() {
      const t = now();
      let soonest = 0;
      let recovered = false;
      for (const a of Object.values(accounts)) {
        if (!a || !a.cooldownUntil) continue;
        if (t >= a.cooldownUntil) {
          a.cooldownUntil = 0;
          if (a.status === 'cooldown' || a.status === 'unusual') {
            a.status = a.everLoggedIn || a.zeroCostConfirmed ? 'ok' : 'unknown';
            a.note = '';
          }
          recovered = true;
        } else if (!soonest || a.cooldownUntil < soonest) {
          soonest = a.cooldownUntil;
        }
      }
      if (recovered) {
        saveAccounts().catch(() => {});
        notify();
      }
      if (soonest > t) scheduleCooldownWake(soonest);
      else clearCooldownTimer();
      return soonest;
    }

    function hasUntriedHealthyAccount(excludeIds = []) {
      const excluded = new Set(excludeIds);
      const dupMap = getDuplicateEmailSiblings();
      const t = now();
      return Object.values(accounts).some(a => {
        if (!a || recycledIds.has(a.id) || !isLinkedAccount(a.id) || a.enabled === false || excluded.has(a.id)) return false;
        if (a.status === 'signedOut' || a.status === 'noLowerPriority' || a.status === 'noAccess' || a.status === 'unusable') return false;
        if (a.cooldownUntil && t < a.cooldownUntil) return false;
        if (dupMap.has(a.id)) return false;
        return true;
      });
    }

    function pickEligibleAccount(excludeIds = []) {
      const excluded = new Set(excludeIds);
      const dupMap = getDuplicateEmailSiblings();
      const t = now();
      const list = Object.values(accounts).filter(a => {
        if (!a || recycledIds.has(a.id) || !isLinkedAccount(a.id) || a.enabled === false || a.busy || excluded.has(a.id)) return false;
        if (a.status === 'signedOut' || a.status === 'noLowerPriority' || a.status === 'noAccess' || a.status === 'unusable') return false;
        if (a.cooldownUntil && t < a.cooldownUntil) return false;
        if (dupMap.has(a.id)) return false;
        const knownMail = a.email || root.BAMContainerCoordinator?.getKnownEmail?.(a.id) || '';
        const sched = root.BAMGlobalScheduler;
        if (sched) {
          if (typeof sched.isBusyElsewhere === 'function') {
            if (sched.isBusyElsewhere(a.id, knownMail, 'flow_paid')) return false;
          } else if (typeof sched.isContainerBusy === 'function') {
            if (sched.isContainerBusy(a.id, knownMail, { excludeSamePlatformTask: 'flow_paid' })) return false;
          }
        }
        if (root.BAMContainerCoordinator?.isBusyElsewhere?.(a.id, knownMail, 'flow_paid')) return false;
        if (deps.flowTasks?.sharedPool?.isBusy?.(a.id)) return false;
        const cap = clampConcurrency(a.concurrency, settings.concurrency);
        const cur = accountActiveCount.get(a.id) || 0;
        return cur < cap;
      });
      if (!list.length) return null;
      const rank = x => (x.status === 'ok' || x.status === 'ready') ? 0 : 1;
      list.sort((x, y) => {
        const rx = rank(x), ry = rank(y);
        if (rx !== ry) return rx - ry;
        const xc = accountActiveCount.get(x.id) || 0;
        const yc = accountActiveCount.get(y.id) || 0;
        if (xc !== yc) return xc - yc;
        const lu = (x.lastUsedAt || 0) - (y.lastUsedAt || 0);
        if (lu !== 0) return lu;
        return String(x.id).localeCompare(String(y.id));
      });
      const best = list[0];
      const bestRank = rank(best);
      const bestActive = accountActiveCount.get(best.id) || 0;
      const bestLastUsed = best.lastUsedAt || 0;
      const tied = list.filter(x =>
        rank(x) === bestRank &&
        (accountActiveCount.get(x.id) || 0) === bestActive &&
        (x.lastUsedAt || 0) === bestLastUsed
      );
      if (tied.length > 1) {
        const idx = rrCursor % tied.length;
        rrCursor = (rrCursor + 1) % 1000000;
        return tied[idx];
      }
      return best;
    }

    function blobToBase64(blob) {
      return new Promise((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result || '').split(',')[1] || '');
        r.onerror = () => rej(r.error || Error('读取图片失败'));
        r.readAsDataURL(blob);
      });
    }

    async function loadTaskImages(task) {
      const ids = Array.isArray(task.imageIds) && task.imageIds.length
        ? task.imageIds
        : [task.imageId, task.endImageId, ...(task.extraImageIds || [])].filter(Boolean);
      const out = [];
      const baseStem = String(task.segmentName || task.productName || task.id || 'img')
        .replace(/[\\/:*?"<>|\s]+/g, '_')
        .slice(0, 32) || 'img';
      for (let idx = 0; idx < Math.min(ids.length, MAX_REFS); idx++) {
        const imgId = ids[idx];
        if (!db || typeof db.getImage !== 'function') break;
        const im = await db.getImage(imgId).catch(() => null);
        if (!im) throw Error(`图${idx + 1}图片丢失（ID: ${imgId}）`);
        let base64 = typeof im.base64 === 'string' && im.base64 ? im.base64 : '';
        if (!base64 && im.blob) {
          assertValidMediaBlob(im.blob, `图${idx + 1}`);
          base64 = await blobToBase64(im.blob);
        }
        assertValidMediaBlob(base64, `图${idx + 1}`);
        const rawName = String(im.name || `img_${idx + 1}.png`);
        const ext = (rawName.match(/\.[^.]+$/) || ['.png'])[0];
        const upNonce = Math.random().toString(36).slice(2, 6);
        const suffix = `-s${idx + 1}-${String(task.id || '').slice(-6)}-${upNonce}`;
        out.push({
          name: `${baseStem}${suffix}${ext}`,
          type: im.type || im.blob?.type || 'image/png',
          base64
        });
      }
      return out;
    }

    function isZeroCostGuardError(result) {
      const code = String(result?.detail?.code || result?.code || '').trim();
      const err = String(result?.error || '');
      return code === 'no_lower_priority'
        || code === 'zero_cost_guard_abort'
        || /no_lower_priority|zero_cost_guard_abort/i.test(err);
    }

    async function runTaskOnAccount(task, a, leaseInfo = null) {
      const leaseId = leaseInfo?.lease?.leaseId || '';
      const cid = a.id;
      let leaseHb = null;
      let tab = null;
      let slotAcquired = false;
      let slotReleased = false;
      const releaseSlot = () => {
        if (!slotAcquired || slotReleased) return;
        slotReleased = true;
        const cur = Math.max(0, (accountActiveCount.get(cid) || 1) - 1);
        accountActiveCount.set(cid, cur);
        a.activeCount = cur;
        activeJobs.delete(task.id);
      };

      try {
        leaseHb = leaseId && root.BAMGlobalScheduler?.renew
          ? setInterval(() => { try { root.BAMGlobalScheduler.renew(leaseId); } catch (_) {} }, 45_000)
          : null;
        leaseHb?.unref?.();
        const prevCount = accountActiveCount.get(cid) || 0;
        accountActiveCount.set(cid, prevCount + 1);
        a.activeCount = prevCount + 1;
        a.lastUsedAt = now();
        activeJobs.set(task.id, { accountId: cid, tabId: null });
        slotAcquired = true;

        task.status = 'running';
        task.accountId = cid;
        task.accountName = a.name || cid;
        task.stage = '准备中';
        task.error = '';
        task.startedAt = task.startedAt || now();
        task.updatedAt = now();
        await saveTasks();
        notify();
        log('info', `开始生成：${task.segmentName || task.productName || task.id}（账号 ${a.name || cid}）`);

        tab = await within(acquireTab(cid, FLOW_HOME), 60000, '打开工作标签');
        if (leaseId && tab?.id != null) {
          root.BAMGlobalScheduler?.attachTab?.(leaseId, tab.id, { releaseOnClose: false });
        }
        const jobRef = activeJobs.get(task.id);
        if (jobRef) jobRef.tabId = tab.id;

        if (isGoogleAuthUrl(tab.url)) {
          Object.assign(a, {
            status: 'signedOut',
            signedIn: false,
            hasLowerPriority: false,
            zeroCostConfirmed: false,
            zeroCreditConfirmed: false,
            note: '未登录 Google 账号'
          });
          await saveAccounts();
          task.status = 'queued';
          task.submittedAt = 0;
          task.stage = '账号未登录，切换下一个账号';
          task.attempts = (task.attempts || 0) + 1;
          task.triedAccounts = [...new Set([...(task.triedAccounts || []), cid])];
          await saveTasks();
          return;
        }

        tab = await ensureProjectForTask(cid, tab, task, nt => {
          tab = nt;
          const jr = activeJobs.get(task.id);
          if (jr && nt?.id != null) jr.tabId = nt.id;
          if (leaseId && nt?.id != null) root.BAMGlobalScheduler?.attachTab?.(leaseId, nt.id, { releaseOnClose: false });
        });
        if (leaseId && tab?.id != null) {
          root.BAMGlobalScheduler?.attachTab?.(leaseId, tab.id, { releaseOnClose: false });
        }
        const images = await loadTaskImages(task);
        const taskSettings = normalizeTaskSettings(task.settings, images.length);
        const filename = `${task.batchName || 'Flow付费'}/${task.segmentName || task.id}.mp4`;
        // Always set deterministic task.filename / task.file BEFORE cloudDeliver so GDrive never saves as ${task.id}.mp4
        task.filename = filename;
        if (!task.file) task.file = filename;
        const effDeliveryMode = task.deliveryMode
          || (typeof deps.getDefaultDeliveryMode === 'function' ? deps.getDefaultDeliveryMode() : '')
          || (task.remoteOwned ? 'cloud' : 'local');
        const wantCloud = hasCloudDeliver(cloudDeliver)
          && Boolean(effDeliveryMode === 'cloud' || effDeliveryMode === 'both' || task.remoteOwned || task.uploadToDrive || task.autoSendToReview);
        let lastCloudRes = null;
        const cloudHook = wantCloud
          ? async (url, extra = {}) => {
              const cr = await invokeCloudDeliver(cloudDeliver, {
                ...task,
                deliveryMode: effDeliveryMode,
                platform: 'flow_paid',
                filename,
                file: task.file || filename
              }, url, extra);
              if (cr && typeof cr === 'object') lastCloudRes = cr;
              return cr;
            }
          : null;

        // WAL Phase 1 -> Phase 2 fence: persist submittedAt BEFORE generation click fires
        let walSubmitted = false;
        const persistSubmitFence = () => {
          if (walSubmitted) return;
          walSubmitted = true;
          task.submittedAt = task.submittedAt || now();
          task.updatedAt = now();
          saveTasks().catch(() => {});
        };

        const result = await runner.runJob({
          tabId: tab.id,
          cookieStoreId: cid,
          settings: taskSettings,
          prompt: task.prompt,
          image: images[0] || null,
          endImage: images[1] || null,
          extraImages: images.slice(2),
          images,
          maxCost: 0,
          cost: 0,
          filename,
          cloudDeliver: cloudHook,
          onDownloadReady: info => {
            if (info?.mediaId) {
              task.mediaId = info.mediaId;
              task.remoteId = task.remoteId || info.mediaId;
            }
            if (info?.url && /^https:\/\//i.test(info.url)) {
              task.mediaUrl = info.url;
              task.videoUrl = info.url;
            }
            task.status = 'downloading';
            task.updatedAt = now();
            saveTasks().catch(() => {});
            notify();
          },
          stop: () => pauseReq.has(task.id) || cancelReq.has(task.id) || removeReq.has(task.id),
          abort: () => cancelReq.has(task.id) || removeReq.has(task.id)
        }, (text, patch = {}) => {
          if (/^准备完成|^已点击生成|^提交中/.test(String(text || '')) || patch.stage === '生成中' || patch.clicked) {
            persistSubmitFence();
          }
          if (patch.stage === '生成中' || patch.clicked) {
            task.clicked = true;
          }
          if (patch.mediaId) {
            task.mediaId = patch.mediaId;
            task.remoteId = task.remoteId || patch.mediaId;
          }
          if (Array.isArray(patch.genIds) && patch.genIds.length) {
            task.genIds = patch.genIds;
            task.remoteId = task.remoteId || patch.genIds[0];
          }
          if (patch.stage === '下载中') task.status = 'downloading';
          if (text) {
            const evtLvl = /未命中|未生效|未触发|失败|拒绝|异常|丢失/.test(String(text)) ? 'warn' : 'info';
            appendTaskLog(task, text, evtLvl);
          }
          task.stage = text || patch.stage || task.stage;
          task.updatedAt = now();
          if (patch.mediaId || patch.genIds || patch.clicked || /受信任点击|点击后的请求|已点击生成|Flow 已接收|页面出现生成进度/.test(String(text || ''))) {
            saveTasks().catch(() => {});
          }
          notify();
        });

        if (removeReq.has(task.id)) {
          delete tasksMap[task.id];
          removeReq.delete(task.id);
          await saveTasks();
          return;
        }
        if (cancelReq.has(task.id)) {
          cancelReq.delete(task.id);
          task.status = 'cancelled';
          task.stage = '已取消';
          task.updatedAt = now();
          await saveTasks();
          log('info', `已取消：${task.segmentName || task.productName || task.id}`);
          return;
        }
        if (pauseReq.has(task.id) || result?.paused) {
          pauseReq.delete(task.id);
          if (!result?.clicked) task.submittedAt = 0;
          task.status = 'paused';
          task.stage = '已暂停';
          task.updatedAt = now();
          await saveTasks();
          return;
        }

        if (result?.ok) {
          const localFile = String(result.file || '').trim();
          const localBytes = Number(result.bytes || 0);
          if (!result.cloudOnly && localFile && result.bytes !== undefined && localBytes <= 0) {
            task.status = 'failed';
            task.stage = '交付校验失败';
            task.error = '下载的视频文件大小为 0 B，拒绝标记完成';
            task.updatedAt = now();
            await saveTasks();
            return;
          }
          if (wantCloud && !result.cloudVideoUrl && !lastCloudRes && result.url && /^https:\/\//i.test(result.url)) {
            await cloudHook(result.url).catch(ce => {
              task.cloudError = String(ce?.message || ce || '云端回传失败');
              return null;
            });
          }
          const cloudUrl = result.cloudVideoUrl || lastCloudRes?.cloudVideoUrl || task.cloudVideoUrl || '';
          const driveView = result.driveViewUrl || lastCloudRes?.driveViewUrl || task.driveViewUrl || '';
          const cloudSucceeded = Boolean(cloudUrl || driveView || lastCloudRes?.handled || lastCloudRes?.ok);
          if (effDeliveryMode === 'cloud' && !cloudSucceeded) {
            task.status = 'failed';
            task.stage = '云端投递失败';
            task.error = task.cloudError || lastCloudRes?.error || '仅云端模式下云端上传失败，未标记完成';
            task.updatedAt = now();
            await saveTasks();
            return;
          }
          if (!result.cloudOnly && !localFile && !cloudSucceeded) {
            task.status = 'failed';
            task.stage = '交付失败';
            task.error = '本地与云端均未产生有效输出，未标记完成';
            task.updatedAt = now();
            await saveTasks();
            return;
          }
          const doneTs = now();
          Object.assign(a, {
            status: 'ok',
            signedIn: true,
            everLoggedIn: true,
            hasLowerPriority: true,
            zeroCostConfirmed: true,
            zeroCreditConfirmed: true,
            error: ''
          });
          await saveAccounts();
          task.status = 'done';
          task.stage = '已完成（0点）';
          task.cost = 0;
          task.file = localFile;
          task.filePath = localFile;
          task.bytes = localBytes;
          task.url = result.url || '';
          task.videoUrl = result.url || task.videoUrl || '';
          task.mediaUrl = result.url || task.mediaUrl || '';
          task.cloudVideoUrl = cloudUrl;
          task.driveViewUrl = driveView;
          task.driveDownloadUrl = result.driveDownloadUrl || lastCloudRes?.driveDownloadUrl || task.driveDownloadUrl || '';
          if (lastCloudRes?.error && !task.cloudError) task.cloudError = String(lastCloudRes.error);
          task.cloudOnly = !!result.cloudOnly;
          task.mediaId = result.mediaId || task.mediaId || '';
          task.remoteId = task.remoteId || task.mediaId || '';
          task.downloadId = result.downloadId ?? null;
          task.doneAt = doneTs;
          task.completedAt = doneTs;
          task.finishedAt = doneTs;
          task.updatedAt = doneTs;
          await saveTasks();
          log('info', `已完成：${task.segmentName || task.productName || task.id}${task.cloudVideoUrl ? ' → 已回传云端链接' : ''}${task.file ? ' → 本地已保存' : ''}`);
          return;
        }

        if (isZeroCostGuardError(result)) {
          Object.assign(a, {
            status: 'noLowerPriority',
            hasLowerPriority: false,
            zeroCostConfirmed: false,
            zeroCreditConfirmed: false,
            note: result.error || '0 点护栏拦截：无 Lower Priority 0 点通道',
            error: result.error || ''
          });
          await saveAccounts();
          if (!result.clicked && (task.attempts || 0) < MAX_PREP_ATTEMPTS) {
            task.status = 'queued';
            task.submittedAt = 0;
            task.attempts = (task.attempts || 0) + 1;
            task.triedAccounts = [...new Set([...(task.triedAccounts || []), cid])];
            task.stage = '0点护栏拦截，轮换至下一个付费账号';
            task.error = '';
          } else {
            task.status = 'failed';
            task.stage = '0点护栏拦截';
            task.error = result.error || '0点护栏拦截';
            log('error', `失败：${task.segmentName || task.productName || task.id} — ${task.error}`);
          }
          task.updatedAt = now();
          await saveTasks();
          return;
        }

        if (result?.project404) {
          a.lastProjectUrl = '';
          a.lastProjectTitle = '';
          await saveAccounts();
        }

        const policyDiag = diagnoseFlowPaidPolicy(result, task);
        if (policyDiag?.isPolicyBlock) {
          if (a.status === 'busy') a.status = 'ok';
          task.status = 'failed';
          task.policy = true;
          task.policyBlocked = true;
          task.policyKind = policyDiag.policyKind;
          task.policyBadge = policyDiag.badgeLabel;
          task.remediationHint = policyDiag.remediationHint;
          task.pointsCharged = false;
          task.retryableByAi = false;
          task.stage = `失败（${policyDiag.badgeLabel}）`;
          task.error = result?.error || policyDiag.badgeLabel;
          task.submittedAt = 0;
          task.clicked = !!result?.clicked;
          appendTaskLog(task, `内容政策拦截（未伤账号）：${task.error}`, 'warn', { toFlowLog: false });
          task.updatedAt = now();
          await saveTasks();
          log('warn', `政策拦截（未伤账号）：${task.segmentName || task.productName || task.id} — ${policyDiag.badgeLabel}：${task.error}`);
          return;
        }

        const isUnusual = Boolean(result?.unusual || result?.errorClass === 'unusual');
        if (isUnusual || result?.quota || result?.errorClass === 'quota') {
          if (isUnusual) {
            a.lastProjectUrl = '';
            a.lastProjectTitle = '';
          }
          a.status = 'cooldown';
          a.cooldownUntil = now() + ACCOUNT_COOLDOWN_MS;
          a.note = result?.quota || result?.errorClass === 'quota'
            ? '触发配额/限流，自动冷却 10 分钟'
            : '触发异常/限流，自动冷却 10 分钟';
          await saveAccounts();
          scheduleCooldownWake(a.cooldownUntil);
        }

        if ((!result?.clicked || isUnusual) && (task.attempts || 0) < MAX_PREP_ATTEMPTS) {
          task.status = 'queued';
          task.submittedAt = 0;
          task.clicked = false;
          task.attempts = (task.attempts || 0) + 1;
          task.triedAccounts = [...new Set([...(task.triedAccounts || []), cid])];
          if (isUnusual) {
            task.unusualAccounts = [...new Set([...(task.unusualAccounts || []), cid])];
          }
          task.stage = isUnusual
            ? `异常活动换号重试（${task.attempts}/${MAX_PREP_ATTEMPTS}）`
            : result?.clickFailed
              ? `受信任点击未生效，换号重试（${task.attempts}/${MAX_PREP_ATTEMPTS}）`
              : `准备失败自动重试（${task.attempts}/${MAX_PREP_ATTEMPTS}）`;
          task.error = result?.error || '';
          appendTaskLog(task, `重试(${task.attempts}/${MAX_PREP_ATTEMPTS})：${task.error || task.stage}`, 'warn');
          task.updatedAt = now();
          await saveTasks();
          return;
        }

        if (!result?.clicked) {
          task.submittedAt = 0;
          task.clicked = false;
        }
        task.status = 'failed';
        task.stage = '失败';
        task.error = result?.error || '生成失败';
        appendTaskLog(task, `最终失败：${task.error}`, 'error', { toFlowLog: false });
        task.updatedAt = now();
        await saveTasks();
        log('error', `失败：${task.segmentName || task.productName || task.id} — ${task.error}`);
      } catch (e) {
        const errMsg = String(e?.message || e);
        const catchPolicyDiag = diagnoseFlowPaidPolicy(e, task);
        if (catchPolicyDiag?.isPolicyBlock) {
          if (a.status === 'busy') a.status = 'ok';
          task.status = 'failed';
          task.policy = true;
          task.policyBlocked = true;
          task.policyKind = catchPolicyDiag.policyKind;
          task.policyBadge = catchPolicyDiag.badgeLabel;
          task.remediationHint = catchPolicyDiag.remediationHint;
          task.pointsCharged = false;
          task.retryableByAi = false;
          task.stage = `失败（${catchPolicyDiag.badgeLabel}）`;
          task.error = errMsg;
          task.submittedAt = 0;
          task.updatedAt = now();
          await saveTasks();
          log('warn', `政策拦截（未伤账号）：${task.segmentName || task.productName || task.id} — ${catchPolicyDiag.badgeLabel}：${errMsg}`);
          return;
        }
        const isTransientTabErr = /这个标签已有任务在运行|busy|工作标签被关闭/i.test(errMsg);
        if (!task.clicked && (task.attempts || 0) < MAX_PREP_ATTEMPTS) {
          task.status = 'queued';
          task.submittedAt = 0;
          task.attempts = (task.attempts || 0) + 1;
          if (!isTransientTabErr) {
            task.triedAccounts = [...new Set([...(task.triedAccounts || []), cid])];
          }
          task.stage = `异常自动重试（${task.attempts}/${MAX_PREP_ATTEMPTS}）`;
          task.error = errMsg;
        } else {
          task.status = 'failed';
          task.stage = '失败';
          task.error = errMsg;
          log('error', `失败：${task.segmentName || task.productName || task.id} — ${task.error}`);
        }
        task.updatedAt = now();
        await saveTasks();
      } finally {
        if (tab) releaseTabUse(tab.id);
        releaseSlot();
        if (leaseHb) clearInterval(leaseHb);
        if (leaseId) {
          try { root.BAMGlobalScheduler?.release?.(leaseId); } catch (_) {}
        }
        notify();
        try { deps.flowTasks?.sharedPool?.wakeAll?.(); } catch (_) {}
        try { root.BAMGlobalScheduler?.requestPump?.('flow_paid:done'); } catch (_) {}
        tick().catch(() => {});
      }
    }

    async function resumeTaskOnAccount(task, a, leaseInfo = null) {
      const leaseId = leaseInfo?.lease?.leaseId || '';
      const cid = a.id;
      let leaseHb = null;
      let tab = null;
      let slotAcquired = false;
      let slotReleased = false;
      const releaseSlot = () => {
        if (!slotAcquired || slotReleased) return;
        slotReleased = true;
        const cur = Math.max(0, (accountActiveCount.get(cid) || 1) - 1);
        accountActiveCount.set(cid, cur);
        a.activeCount = cur;
        activeJobs.delete(task.id);
      };
      try {
        leaseHb = leaseId && root.BAMGlobalScheduler?.renew
          ? setInterval(() => { try { root.BAMGlobalScheduler.renew(leaseId); } catch (_) {} }, 45_000)
          : null;
        leaseHb?.unref?.();
        const prevCount = accountActiveCount.get(cid) || 0;
        accountActiveCount.set(cid, prevCount + 1);
        a.activeCount = prevCount + 1;
        activeJobs.set(task.id, { accountId: cid, tabId: null });
        slotAcquired = true;

        const filename = task.filename || `${task.batchName || 'Flow付费'}/${task.segmentName || task.id}.mp4`;
        task.filename = filename;
        if (!task.file) task.file = filename;
        const effDeliveryMode = task.deliveryMode
          || (typeof deps.getDefaultDeliveryMode === 'function' ? deps.getDefaultDeliveryMode() : '')
          || (task.remoteOwned ? 'cloud' : 'local');
        const wantCloud = hasCloudDeliver(cloudDeliver)
          && Boolean(effDeliveryMode === 'cloud' || effDeliveryMode === 'both' || task.remoteOwned || task.uploadToDrive || task.autoSendToReview);
        const cloudHook = wantCloud
          ? (url, extra = {}) => invokeCloudDeliver(cloudDeliver, {
              ...task,
              deliveryMode: effDeliveryMode,
              platform: 'flow_paid',
              filename,
              file: task.file || filename
            }, url, extra)
          : null;

        // Phase 3 WAL: direct mediaUrl download / cloud upload without re-generating
        const directUrl = String(task.mediaUrl || task.videoUrl || '').trim();
        if (task.resumePhase === 'download' && /^https:\/\//i.test(directUrl)) {
          let cloudRes = null;
          if (wantCloud && cloudHook) {
            cloudRes = await cloudHook(directUrl).catch(e => ({ ok: false, error: String(e?.message || e) }));
          }
          let localFile = '';
          if (!(cloudRes && cloudRes.handled && cloudRes.skipLocalDownload)) {
            if (typeof api?.downloads?.download === 'function') {
              const dlId = await api.downloads.download({
                url: directUrl,
                filename,
                cookieStoreId: cid,
                conflictAction: 'uniquify',
                saveAs: false
              });
              localFile = filename;
              task.downloadId = dlId;
            }
          }
          const cloudUrl = cloudRes?.cloudVideoUrl || task.cloudVideoUrl || '';
          const driveView = cloudRes?.driveViewUrl || task.driveViewUrl || '';
          if (localFile || cloudUrl || driveView || cloudRes?.handled) {
            const doneTs = now();
            task.status = 'done';
            task.stage = '已完成（重启续传）';
            task.file = localFile;
            task.filePath = localFile;
            task.cloudVideoUrl = cloudUrl;
            task.driveViewUrl = driveView;
            task.cloudOnly = Boolean(!localFile && (cloudUrl || driveView || cloudRes?.handled));
            task.doneAt = doneTs;
            task.completedAt = doneTs;
            task.finishedAt = doneTs;
            task.updatedAt = doneTs;
            await saveTasks();
            return;
          }
        }

        // Phase 2a WAL: resume polling/redownload via remoteId/mediaId without re-submitting
        const mediaIds = [...new Set([task.mediaId, task.remoteId, ...(Array.isArray(task.genIds) ? task.genIds : [])].filter(Boolean))];
        if (mediaIds.length && typeof runner?.redownload === 'function') {
          tab = await within(acquireTab(cid, task.projectUrl || a.lastProjectUrl || FLOW_HOME), 60000, '打开续传标签');
          if (leaseId && tab?.id != null) {
            root.BAMGlobalScheduler?.attachTab?.(leaseId, tab.id, { releaseOnClose: false });
          }
          const dl = await runner.redownload({
            tabId: tab.id,
            cookieStoreId: cid,
            mediaIds,
            filename,
            resolution: '720p',
            cloudDeliver: cloudHook
          });
          if (dl?.ok) {
            const doneTs = now();
            task.status = 'done';
            task.stage = '已完成（重启续拉）';
            task.file = dl.file || '';
            task.filePath = dl.file || '';
            task.cloudOnly = !!dl.cloudOnly;
            task.cloudVideoUrl = dl.cloudVideoUrl || task.cloudVideoUrl || '';
            task.videoUrl = dl.url || task.videoUrl || '';
            task.mediaUrl = dl.url || task.mediaUrl || '';
            task.doneAt = doneTs;
            task.completedAt = doneTs;
            task.finishedAt = doneTs;
            task.updatedAt = doneTs;
            await saveTasks();
            return;
          }
        }
        task.status = 'crash_uncertain';
        task.uncertain = true;
        task.stage = '中断待确认';
        task.error = '重启后续拉未拿到成片，为防重复扣费已挂起；请核对后点击「重试」';
        task.updatedAt = now();
        await saveTasks();
      } catch (e) {
        task.status = 'crash_uncertain';
        task.uncertain = true;
        task.stage = '中断待确认';
        task.error = `重启续拉异常（未自动重投）：${String(e?.message || e)}`;
        task.updatedAt = now();
        await saveTasks();
      } finally {
        if (tab) releaseTabUse(tab.id);
        releaseSlot();
        if (leaseHb) clearInterval(leaseHb);
        if (leaseId) {
          try { root.BAMGlobalScheduler?.release?.(leaseId); } catch (_) {}
        }
        notify();
        try { root.BAMGlobalScheduler?.requestPump?.('flow_paid:resumeDone'); } catch (_) {}
        tick().catch(() => {});
      }
    }

    const getSharedPool = () => deps.sharedPool || deps.flowTasks?.sharedPool || null;
    const bypassGlobalLaunchGate = deps.startGapMinMs === 0 && deps.startGapMaxMs === 0;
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

    async function tick() {
      if (ticking) { tickAgain = true; return; }
      ticking = true;
      try {
        do {
          tickAgain = false;
          await load();
          const soonestCooldown = recoverExpiredCooldowns();
          const sp = getSharedPool();
          const schedCap = typeof root.BAMGlobalScheduler?.getDiagnostics === 'function'
            ? Number(root.BAMGlobalScheduler.getDiagnostics().cap)
            : 0;
          const sumAccountCaps = Object.values(accounts).reduce((n, a) => n + clampConcurrency(a?.concurrency, settings.concurrency), 0);
          const globalCap = sp?.cap
            ? Number(sp.cap())
            : (schedCap > 0 ? schedCap : Math.max(1, sumAccountCaps));
          const getGlobalBusy = () => (sp?.globalBusyCount ? Number(sp.globalBusyCount()) : activeJobs.size);

          // Phase 2a / Phase 3 WAL resume tasks (0 re-submit, runs even when paused if account is available)
          const resumable = Object.values(tasksMap)
            .filter(t => t && t.status === 'resume' && !activeJobs.has(t.id))
            .sort((x, y) => (x.createdAt || 0) - (y.createdAt || 0));
          for (const rt of resumable) {
            if (getGlobalBusy() >= globalCap) break;
            const cid = rt.accountId || rt.account || '';
            const acc = cid ? accounts[cid] : null;
            if (!acc || acc.busy) continue;
            const accCap = clampConcurrency(acc.concurrency, settings.concurrency);
            if ((accountActiveCount.get(acc.id) || 0) >= accCap) continue;
            const knownMail = acc.email || root.BAMContainerCoordinator?.getKnownEmail?.(acc.id) || '';
            const lr = root.BAMGlobalScheduler?.tryAcquire?.({
              platformId: 'flow_paid',
              containerId: acc.id,
              emailKey: knownMail,
              taskId: rt.id,
              kind: 'task',
              maxContainerConcurrency: accCap,
              bypassStagger: true
            });
            if (lr && !lr.ok) {
              if (lr.reason === 'global_cap') break;
              continue;
            }
            resumeTaskOnAccount(rt, acc, lr).catch(() => {});
          }

          if (!settings.running) break;
          const queued = Object.values(tasksMap)
            .filter(t => t && t.status === 'queued' && !activeJobs.has(t.id))
            .sort((x, y) => (x.createdAt || 0) - (y.createdAt || 0));
          for (const task of queued) {
            if (!settings.running) break;
            if (getGlobalBusy() >= globalCap) break;
            let acc = pickEligibleAccount(task.triedAccounts || []);
            if (!acc && Array.isArray(task.triedAccounts) && task.triedAccounts.length && !hasUntriedHealthyAccount(task.triedAccounts)) {
              // Only reset triedAccounts when no untried healthy account exists (do not wipe when untried accounts are merely busy).
              const retryAcc = pickEligibleAccount([]);
              if (retryAcc) {
                task.triedAccounts = [];
                acc = retryAcc;
              }
            }
            if (!acc) {
              if (soonestCooldown > now()) scheduleCooldownWake(soonestCooldown);
              continue;
            }
            const accCap = clampConcurrency(acc.concurrency, settings.concurrency);
            const knownMail = acc.email || root.BAMContainerCoordinator?.getKnownEmail?.(acc.id) || '';
            const lr = root.BAMGlobalScheduler?.tryAcquire?.({
              platformId: 'flow_paid',
              containerId: acc.id,
              emailKey: knownMail,
              taskId: task.id,
              kind: 'task',
              maxContainerConcurrency: accCap,
              bypassStagger: bypassGlobalLaunchGate
            });
            if (lr && !lr.ok) {
              if (lr.reason === 'container_busy' || lr.reason === 'email_busy') continue;
              if (lr.retryAfterMs > 0) scheduleTickWakeup(lr.retryAfterMs + 80);
              break;
            }
            runTaskOnAccount(task, acc, lr).catch(() => {});
          }
        } while (tickAgain);
      } finally {
        ticking = false;
      }
    }

    function listTasks() {
      return Object.values(tasksMap)
        .filter(Boolean)
        .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    }

    function activeCount() {
      return activeJobs.size;
    }

    function listAccounts() {
      const dupMap = getDuplicateEmailSiblings();
      return Object.values(accounts)
        .filter(a => a && !recycledIds.has(a.id) && isLinkedAccount(a.id))
        .map(a => {
          const primary = dupMap.get(a.id);
          const primaryLabel = primary ? (primary.name || primary.id) : '';
          const dupNote = primaryLabel ? `邮箱与 ${primaryLabel} 重复（自动防重跳过）` : '';
          return {
            ...a,
            ...(primaryLabel ? { dupOf: primaryLabel, note: a.note || dupNote } : {}),
            activeCount: accountActiveCount.get(a.id) || 0,
            runningCount: accountActiveCount.get(a.id) || 0,
            hasTab: (accountTabs.get(a.id)?.size || 0) > 0,
            concurrency: clampConcurrency(a.concurrency, settings.concurrency)
          };
        });
    }

    async function getState() {
      await load();
      return {
        platform: 'flow_paid',
        running: !!settings.running,
        concurrency: clampConcurrency(settings.concurrency, DEFAULT_CONCURRENCY),
        projectMode: settings.projectMode === 'new' ? 'new' : 'reuse',
        settings: { ...settings },
        accounts: listAccounts(),
        tasks: listTasks(),
        activeCount: activeCount()
      };
    }

    async function createTasks(input = {}) {
      await load();
      const ts = now();
      const rawItems = Array.isArray(input)
        ? input
        : (Array.isArray(input.tasks)
          ? input.tasks
          : (Array.isArray(input.products)
            ? input.products
            : (Array.isArray(input.items) ? input.items : [input])));
      const flat = [];
      for (let i = 0; i < rawItems.length; i++) {
        const it = rawItems[i];
        if (!it || typeof it !== 'object') continue;
        if (Array.isArray(it.segments) && it.segments.length) {
          it.segments.forEach((seg, si) => {
            flat.push({
              ...it,
              ...(seg || {}),
              productName: it.productName || it.name || `任务${i + 1}`,
              segIndex: si + 1,
              segCount: it.segments.length
            });
          });
        } else {
          flat.push(it);
        }
      }
      if (!flat.length) throw Error('没有可创建的 Flow 付费任务');
      if (flat.length > MAX_BATCH_TASKS) throw Error(`单批最多 ${MAX_BATCH_TASKS} 条任务`);
      if (Object.keys(tasksMap).length + flat.length > MAX_TOTAL_TASKS) {
        throw Error(`任务总量超过 ${MAX_TOTAL_TASKS} 条，请先清理已完成任务`);
      }

      const batchName = String(input.batchName || `Flow付费_${formatProjectTimestamp(ts)}`).trim();
      const batchId = input.batchId || `fp_b_${ts}`;
      const created = [];

      flat.forEach((raw, idx) => {
        const prompt = String(raw.prompt || '').trim().slice(0, MAX_PROMPT_CHARS);
        const imageIds = [
          ...new Set([
            ...(Array.isArray(raw.imageIds) ? raw.imageIds : []),
            raw.imageId,
            raw.endImageId,
            ...(Array.isArray(raw.extraImageIds) ? raw.extraImageIds : [])
          ].filter(Boolean))
        ].slice(0, MAX_REFS);
        const taskSettings = normalizeTaskSettings({
          ...(input.settings || {}),
          ...(raw.settings || {}),
          footage: raw.footage ?? raw.settings?.footage ?? input.settings?.footage,
          aspect: raw.aspect ?? raw.settings?.aspect ?? input.settings?.aspect,
          duration: raw.duration ?? raw.settings?.duration ?? input.settings?.duration,
          count: raw.count ?? raw.settings?.count ?? input.settings?.count,
          projectMode: raw.projectMode ?? raw.settings?.projectMode ?? input.projectMode ?? input.settings?.projectMode ?? settings.projectMode
        }, imageIds.length);

        const id = raw.id && !tasksMap[raw.id]
          ? String(raw.id)
          : `fp_${ts}_${idx}_${Math.random().toString(36).slice(2, 7)}`;
        const productName = raw.productName || raw.name || `任务${idx + 1}`;
        const segIndex = Number(raw.segIndex) || 1;
        const segCount = Number(raw.segCount) || 1;
        const rawProjectUrl = cleanProjectUrl(raw.projectUrl || input.projectUrl || '');
        const projectUrl = runner.FLOW_PROJECT.test(rawProjectUrl) ? rawProjectUrl : '';
        const projectTitle = String(raw.projectTitle || input.projectTitle || '').trim();
        const task = {
          id,
          platform: 'flow_paid',
          batchId: raw.batchId || batchId,
          batchName: raw.batchName || batchName,
          productId: raw.productId || batchId,
          projectName: raw.projectName || input.projectName || '',
          projectUrl,
          projectTitle,
          productName,
          segmentName: raw.segmentName || (segCount > 1 ? `${productName}-${segIndex}` : productName),
          segIndex,
          segCount,
          segNo: Number(raw.segNo) || (segCount > 1 ? segIndex : idx + 1),
          imageNo: Number(raw.imageNo) || idx + 1,
          copy: Number(raw.copy) || 1,
          version: Number(raw.version) || 1,
          seq: idx + 1,
          prompt,
          imageId: imageIds[0] || null,
          imageIds,
          settings: taskSettings,
          status: 'queued',
          stage: '排队中',
          attempts: 0,
          triedAccounts: [],
          cost: 0,
          remoteOwned: Boolean(raw.remoteOwned ?? raw.remote ?? input.remoteOwned ?? input.remote),
          deliveryMode: String(raw.deliveryMode || input.deliveryMode || ''),
          uploadToDrive: raw.uploadToDrive !== undefined ? Boolean(raw.uploadToDrive) : (input.uploadToDrive !== undefined ? Boolean(input.uploadToDrive) : undefined),
          driveFolder: String(raw.driveFolder || input.driveFolder || ''),
          autoSendToReview: Boolean(raw.autoSendToReview ?? input.autoSendToReview),
          originAccountId: String(raw.originAccountId || input.originAccountId || ''),
          cloudVideoUrl: '',
          cloudOnly: false,
          driveViewUrl: '',
          driveDownloadUrl: '',
          file: '',
          filePath: '',
          error: '',
          createdAt: ts + idx,
          updatedAt: ts
        };
        tasksMap[id] = task;
        created.push(task);
      });

      await saveTasks();
      notify();
      if (input.start === true && !settings.running) {
        settings.running = true;
        await saveSettings();
      }
      if (settings.running && input.start !== false) {
        tick().catch(() => {});
      }
      return created;
    }

    async function dispatch(msg = {}) {
      await load();
      const op = String(msg?.op || '').trim();
      switch (op) {
        case 'state':
          registerCoordinator();
        await syncAccounts();
          return getState();

        case 'syncAccounts':
          registerCoordinator();
        await syncAccounts();
          notify();
          return getState();

        case 'add':
          return createTasks(msg);

        case 'enableAccount': {
          const a = accounts[msg.id];
          if (!a || !isLinkedAccount(msg.id)) throw Error('账号不存在');
          a.enabled = msg.enabled !== false;
          await saveAccounts();
          notify();
          if (a.enabled && settings.running) tick().catch(() => {});
          return { ...a };
        }

        case 'enableAccounts': {
          const ids = Array.isArray(msg.ids) ? msg.ids : Object.keys(accounts).filter(isLinkedAccount);
          const enabled = msg.enabled !== false;
          for (const id of ids) {
            if (accounts[id] && isLinkedAccount(id)) accounts[id].enabled = enabled;
          }
          await saveAccounts();
          notify();
          if (enabled && settings.running) tick().catch(() => {});
          return { ok: true, count: ids.length };
        }

        case 'setConcurrency': {
          const c = clampConcurrency(msg.concurrency ?? msg.value, DEFAULT_CONCURRENCY);
          settings.concurrency = c;
          const ids = Array.isArray(msg.ids) && msg.ids.length ? msg.ids : Object.keys(accounts).filter(isLinkedAccount);
          for (const id of ids) {
            if (accounts[id]) accounts[id].concurrency = c;
          }
          await Promise.all([saveSettings(), saveAccounts()]);
          notify();
          if (settings.running) tick().catch(() => {});
          return { concurrency: c };
        }

        case 'checkAccount':
          return checkAccount(msg.id);

        case 'checkAccounts':
          return checkAccounts(msg.ids);

        case 'open': {
          const cid = String(msg.id || '').trim();
          if (!accounts[cid] || !isLinkedAccount(cid)) throw Error('账号不存在');
          const windowId = await hostWindow();
          const tab = await api.tabs.create({
            windowId,
            url: withLang(accounts[cid].lastProjectUrl || FLOW_HOME),
            cookieStoreId: cid,
            active: true
          });
          registerAccountTab(cid, tab.id);
          notify();
          return { ok: true, tabId: tab.id };
        }

        case 'closeAccount': {
          const closed = await closeAccountTabs(String(msg.id || '').trim());
          notify();
          return { ok: true, closed };
        }

        case 'loginAccounts':
          return loginAccounts(msg.ids);

        case 'stopLogin':
          loginStopRequested = true;
          checkStopRequested = true;
          try { root.BAMGlobalScheduler?.notifyPause?.(); } catch (_) {}
          notify();
          return { ok: true };

        case 'clearProjectCache': {
          const a = accounts[msg.id];
          if (!a) throw Error('账号不存在');
          a.lastProjectUrl = '';
          a.lastProjectTitle = '';
          await saveAccounts();
          notify();
          return { ok: true };
        }

        case 'setProject': {
          const cid = String(msg.id || '').trim();
          if (recycledIds.has(cid)) throw Error('Flow 付费账号已在回收站');
          const a = accounts[cid];
          if (!a) throw Error('账号不存在');
          const cleanUrl = cleanProjectUrl(msg.projectUrl || '');
          if (!runner.FLOW_PROJECT.test(cleanUrl)) throw Error('无效的 Flow 项目 URL');
          recordAccountProject(a, cleanUrl, msg.projectTitle || '');
          await saveAccounts();
          notify();
          return {
            ok: true,
            id: cid,
            lastProjectUrl: a.lastProjectUrl,
            lastProjectTitle: a.lastProjectTitle,
            projectHistory: a.projectHistory
          };
        }

        case 'newProject': {
          const cid = String(msg.id || '').trim();
          if (recycledIds.has(cid)) throw Error('Flow 付费账号已在回收站');
          const a = accounts[cid];
          if (!a) throw Error('账号不存在');
          const knownMail = a.email || root.BAMContainerCoordinator?.getKnownEmail?.(cid) || '';
          let lr = null;
          if (root.BAMGlobalScheduler?.acquire || root.BAMGlobalScheduler?.tryAcquire) {
            lr = await acquireSchedulerLease({
              platformId: 'flow_paid',
              containerId: cid,
              emailKey: knownMail,
              taskId: 'flow_paid_new_project:' + cid,
              kind: 'check'
            }, { timeoutMs: 30000 });
            if (lr && !lr.ok) {
              throw Error('该账号容器正在其他平台运行，请稍后再新建项目');
            }
          }
          const leaseId = lr?.lease?.leaseId || '';
          const title = String(msg.projectName || msg.title || `Flow付费_${formatProjectTimestamp(now())}`).trim();
          let leaseHb = null;
          let tab = null;
          try {
            leaseHb = leaseId && root.BAMGlobalScheduler?.renew
              ? setInterval(() => { try { root.BAMGlobalScheduler.renew(leaseId); } catch (_) {} }, 45_000)
              : null;
            leaseHb?.unref?.();
            tab = await within(acquireTab(cid, FLOW_HOME), 60000, '打开工作标签');
            if (leaseId && tab?.id != null) {
              root.BAMGlobalScheduler?.attachTab?.(leaseId, tab.id, { releaseOnClose: false });
            }
            if (isGoogleAuthUrl(tab.url)) throw Error('账号未登录 Google');
            tab = await createAndEnterProject(cid, tab, title, nt => {
              tab = nt;
              if (leaseId && nt?.id != null) root.BAMGlobalScheduler?.attachTab?.(leaseId, nt.id, { releaseOnClose: false });
            });
            const projectUrl = cleanProjectUrl(tab?._projectUrl || tab?.url || a.lastProjectUrl || '');
            const projectTitle = String(tab?._projectTitle || a.lastProjectTitle || title || '').trim();
            notify();
            return {
              ok: true,
              id: cid,
              projectUrl,
              projectTitle,
              projectHistory: a.projectHistory
            };
          } finally {
            if (tab) releaseTabUse(tab.id);
            if (leaseHb) clearInterval(leaseHb);
            if (leaseId) {
              try { root.BAMGlobalScheduler?.release?.(leaseId); } catch (_) {}
              try { root.BAMGlobalScheduler?.requestPump?.('flow_paid:newProjectDone'); } catch (_) {}
            }
          }
        }

        case 'setRunning':
        case 'running': {
          settings.running = Boolean(msg.running ?? msg.value);
          if (!settings.running) {
            loginStopRequested = true;
            checkStopRequested = true;
            if (tickWakeTimer) { clearTimeout(tickWakeTimer); tickWakeTimer = null; }
            clearCooldownTimer();
            try { root.BAMGlobalScheduler?.notifyPause?.(); } catch (_) {}
          }
          await saveSettings();
          notify();
          if (settings.running) tick().catch(() => {});
          return { running: settings.running };
        }

        case 'pause': {
          const ids = Array.isArray(msg.ids) ? msg.ids : (msg.id ? [msg.id] : []);
          if (!ids.length) {
            settings.running = false;
            loginStopRequested = true;
            checkStopRequested = true;
            if (tickWakeTimer) { clearTimeout(tickWakeTimer); tickWakeTimer = null; }
            clearCooldownTimer();
            try { root.BAMGlobalScheduler?.notifyPause?.(); } catch (_) {}
            await saveSettings();
          } else {
            for (const id of ids) {
              const t = tasksMap[id];
              if (!t) continue;
              if (t.status === 'running' || t.status === 'downloading') pauseReq.add(id);
              else if (t.status === 'queued') { t.status = 'paused'; t.stage = '已暂停'; t.updatedAt = now(); }
            }
            await saveTasks();
          }
          notify();
          return { ok: true };
        }

        case 'unpause': {
          const ids = Array.isArray(msg.ids) ? msg.ids : (msg.id ? [msg.id] : []);
          if (!ids.length) {
            for (const t of Object.values(tasksMap)) {
              if (t && t.status === 'paused') { t.status = 'queued'; t.stage = '排队中'; t.updatedAt = now(); }
            }
          } else {
            for (const id of ids) {
              pauseReq.delete(id);
              const t = tasksMap[id];
              if (t && t.status === 'paused') { t.status = 'queued'; t.stage = '排队中'; t.updatedAt = now(); }
            }
          }
          settings.running = true;
          await Promise.all([saveTasks(), saveSettings()]);
          notify();
          tick().catch(() => {});
          return { ok: true };
        }

        case 'retry': {
          const ids = Array.isArray(msg.ids) ? msg.ids : (msg.id ? [msg.id] : []);
          for (const id of ids) {
            const t = tasksMap[id];
            if (!t || t.status === 'running' || t.status === 'downloading') continue;
            if (msg.dropImages === true) stripFlowPaidRefImages(t);
            clearFlowPaidPolicyFields(t);
            t.status = 'queued';
            t.stage = msg.dropImages === true ? '去图重投排队中' : '排队重试';
            t.error = '';
            t.attempts = 0;
            t.submittedAt = 0;
            t.clicked = false;
            t.uncertain = false;
            t.resumePhase = '';
            t.triedAccounts = [];
            t.updatedAt = now();
          }
          await saveTasks();
          notify();
          if (settings.running) tick().catch(() => {});
          return { ok: true };
        }

        case 'dropImagesAndRetry': {
          const t = tasksMap[msg.id];
          if (!t) throw Error('找不到该 Flow 付费任务');
          if (t.status === 'running' || t.status === 'downloading' || activeJobs.has(t.id)) {
            throw Error('任务正在执行或下载中，无法去图重投');
          }
          stripFlowPaidRefImages(t);
          clearFlowPaidPolicyFields(t);
          pauseReq.delete(t.id);
          cancelReq.delete(t.id);
          t.status = 'queued';
          t.stage = '去图重投排队中';
          t.error = '';
          t.attempts = 0;
          t.submittedAt = 0;
          t.clicked = false;
          t.uncertain = false;
          t.resumePhase = '';
          t.triedAccounts = [];
          t.updatedAt = now();
          await saveTasks();
          notify();
          if (settings.running) tick().catch(() => {});
          return { ok: true, task: { ...t } };
        }

        case 'updateTask': {
          const t = tasksMap[msg.id];
          if (!t) throw Error('找不到该 Flow 付费任务');
          if (t.status === 'running' || t.status === 'downloading' || activeJobs.has(t.id)) {
            throw Error('任务正在执行或下载中，无法编辑');
          }
          if (t.status === 'done' || t.status === 'completed') {
            throw Error('已完成任务不能直接编辑，请重新创建');
          }
          if (msg.dropImages === true) stripFlowPaidRefImages(t);
          let nextPrompt = t.prompt;
          if (msg.prompt !== undefined) {
            const p = String(msg.prompt ?? '').trim();
            if (!p) throw Error('提示词不能为空');
            if (p.length > MAX_PROMPT_CHARS) {
              throw Error(`提示词长度不能超过 ${MAX_PROMPT_CHARS} 字符（当前 ${p.length} 字符）`);
            }
            nextPrompt = p;
          }
          const imgCount = Array.isArray(t.imageIds) ? t.imageIds.length : (t.imageId ? 1 : 0);
          const curSettings = { ...(t.settings || {}) };
          const footage = imgCount >= 3 ? '素材' : (curSettings.footage || '帧');
          const allowedDurs = footage === '素材' ? ['8秒'] : ['4秒', '6秒', '8秒'];
          if (msg.duration !== undefined && msg.duration !== null && String(msg.duration).trim() !== '') {
            const mDur = /^\s*(\d+)\s*(?:秒|s|sec|seconds?)?\s*$/i.exec(String(msg.duration));
            if (!mDur) throw Error(`时长格式无效：${msg.duration}`);
            const normDur = `${parseInt(mDur[1], 10)}秒`;
            if (!allowedDurs.includes(normDur)) {
              throw Error(
                footage === '素材'
                  ? `Flow 付费版「素材」模式仅支持 8秒（不支持 ${normDur}）`
                  : `Flow 付费版不支持时长 ${normDur}（可选：${allowedDurs.join('、')}）`
              );
            }
            curSettings.duration = normDur;
          }
          if (msg.aspect !== undefined && msg.aspect !== null && String(msg.aspect).trim() !== '') {
            const rawAspect = String(msg.aspect).trim().replace(/：/g, ':');
            if (/^(?:9\s*[:x×*]\s*16|竖屏(?:\s*9:16)?|portrait)$/i.test(rawAspect)) curSettings.aspect = '9:16';
            else if (/^(?:16\s*[:x×*]\s*9|横屏(?:\s*16:9)?|landscape)$/i.test(rawAspect)) curSettings.aspect = '16:9';
            else throw Error(`Flow 付费版不支持画幅 ${msg.aspect}（可选：9:16、16:9）`);
          }
          t.prompt = nextPrompt;
          t.settings = normalizeTaskSettings(curSettings, imgCount);
          const requeueable = ['failed', 'error', 'stopped', 'canceled', 'cancelled', 'paused', 'crash_uncertain'].includes(t.status);
          if (msg.requeue === true && (requeueable || t.status === 'queued')) {
            pauseReq.delete(t.id);
            cancelReq.delete(t.id);
            clearFlowPaidPolicyFields(t);
            if (requeueable) {
              t.status = 'queued';
              t.stage = msg.dropImages === true ? '去图重投排队中' : '排队重试';
              t.attempts = 0;
              t.submittedAt = 0;
              t.clicked = false;
              t.uncertain = false;
              t.resumePhase = '';
              t.triedAccounts = [];
            }
            t.error = '';
          }
          t.updatedAt = now();
          await saveTasks();
          notify();
          if (msg.requeue === true && settings.running) tick().catch(() => {});
          return { ok: true, task: { ...t } };
        }

        case 'cancel': {
          const ids = Array.isArray(msg.ids) ? msg.ids : (msg.id ? [msg.id] : []);
          for (const id of ids) {
            const t = tasksMap[id];
            if (!t) continue;
            // NEVER overwrite done/completed tasks to cancelled
            if (t.status === 'done' || t.status === 'completed') continue;
            if (t.status === 'running' || t.status === 'downloading') cancelReq.add(id);
            else { t.status = 'cancelled'; t.stage = '已取消'; t.updatedAt = now(); }
          }
          await saveTasks();
          notify();
          return { ok: true };
        }

        case 'cancelBatch': {
          const batchId = String(msg.batchId || msg.productId || msg.id || '').trim();
          let cancelled = 0;
          for (const t of Object.values(tasksMap)) {
            if (!t || (t.batchId !== batchId && t.productId !== batchId)) continue;
            if (t.status === 'done' || t.status === 'completed') continue;
            if (t.status === 'running' || t.status === 'downloading') {
              cancelReq.add(t.id);
              cancelled++;
            } else if (t.status !== 'cancelled') {
              t.status = 'cancelled';
              t.stage = '已取消';
              t.updatedAt = now();
              cancelled++;
            }
          }
          await saveTasks();
          notify();
          return { ok: true, cancelled };
        }

        case 'remove': {
          const ids = Array.isArray(msg.ids) ? msg.ids : (msg.id ? [msg.id] : []);
          let deleted = 0;
          for (const id of ids) {
            const t = tasksMap[id];
            if (!t) continue;
            if (t.status === 'running' || t.status === 'downloading') removeReq.add(id);
            else { delete tasksMap[id]; deleted++; }
          }
          await saveTasks();
          notify();
          return { ok: true, deleted };
        }

        case 'retryBatch':
        case 'retryProduct': {
          const batchId = String(msg.batchId || msg.productId || msg.id || '').trim();
          let count = 0;
          for (const t of Object.values(tasksMap)) {
            if (!t || (t.batchId !== batchId && t.productId !== batchId)) continue;
            if (t.status === 'running' || t.status === 'downloading' || t.status === 'done' || t.status === 'completed') continue;
            clearFlowPaidPolicyFields(t);
            t.status = 'queued';
            t.stage = '排队重试';
            t.error = '';
            t.attempts = 0;
            t.submittedAt = 0;
            t.clicked = false;
            t.uncertain = false;
            t.resumePhase = '';
            t.triedAccounts = [];
            t.updatedAt = now();
            count++;
          }
          await saveTasks();
          notify();
          if (settings.running && count > 0) tick().catch(() => {});
          return { ok: true, retried: count };
        }

        case 'clearDone': {
          let deleted = 0;
          for (const [id, t] of Object.entries(tasksMap)) {
            if (!t) continue;
            if (t.status === 'done' || t.status === 'failed' || t.status === 'cancelled' || t.status === 'canceled') {
              delete tasksMap[id];
              deleted++;
            }
          }
          await saveTasks();
          notify();
          return { ok: true, deleted };
        }

        case 'clearAll': {
          let deleted = 0;
          for (const [id, t] of Object.entries(tasksMap)) {
            if (!t) continue;
            if (t.status === 'running' || t.status === 'downloading') {
              if (msg.force) {
                removeReq.add(id);
                cancelReq.add(id);
              }
              continue;
            }
            delete tasksMap[id];
            deleted++;
          }
          await saveTasks();
          notify();
          return { ok: true, deleted };
        }

        default:
          throw Error(`未知 flowPaid 操作：${op}`);
      }
    }

    function earliestCooldownMs() {
      const t = now();
      let soonest = 0;
      for (const a of Object.values(accounts)) {
        if (a && a.cooldownUntil && a.cooldownUntil > t && (!soonest || a.cooldownUntil < soonest)) {
          soonest = a.cooldownUntil;
        }
      }
      return soonest;
    }

    function connect() {
      if (connected) return;
      connected = true;
      if (typeof root.BAMGlobalScheduler?.registerPlatform === 'function') {
        unregPlatform = root.BAMGlobalScheduler.registerPlatform({
          id: 'flow_paid',
          priority: 1,
          costWeight: 1,
          isEnabled: () => !!settings.running,
          hasPendingWork: () => Object.values(tasksMap).some(t => t && (t.status === 'queued' || t.status === 'resume')),
          nextRetryAt: () => earliestCooldownMs(),
          onWake: () => { tick().catch(() => {}); }
        });
      }
      if (typeof root.BAMGlobalScheduler?.registerWake === 'function') {
        unregWake = root.BAMGlobalScheduler.registerWake('flow_paid', () => { tick().catch(() => {}); });
      } else {
        const sp = getSharedPool();
        sp?.registerWake?.(() => { tick().catch(() => {}); });
      }
      load().then(() => {
        if (settings.running) tick().catch(() => {});
      }).catch(() => {});

      if (api?.contextualIdentities) {
        api.contextualIdentities.onCreated?.addListener?.(scheduleAccountSync);
        api.contextualIdentities.onRemoved?.addListener?.(scheduleAccountSync);
        api.contextualIdentities.onUpdated?.addListener?.(scheduleAccountSync);
      }
      if (api?.storage?.onChanged?.addListener) {
        api.storage.onChanged.addListener((changes, area) => {
          if ((!area || area === 'local') && changes && changes.bam_rebuild_prefs) {
            scheduleAccountSync();
          }
        });
      }
      if (api?.tabs?.onRemoved?.addListener) {
        api.tabs.onRemoved.addListener(tabId => {
          for (const [aid, set] of accountTabs.entries()) {
            if (set.has(tabId)) unregisterAccountTab(aid, tabId);
          }
        });
      }
    }

    function disconnect() {
      connected = false;
      if (tickWakeTimer) { clearTimeout(tickWakeTimer); tickWakeTimer = null; }
      clearCooldownTimer();
      if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
      if (notifyTimer) { clearTimeout(notifyTimer); notifyTimer = null; }
      try { unregPlatform?.(); } catch (_) {}
      unregPlatform = null;
      try { unregWake?.(); } catch (_) {}
      unregWake = null;
      root.BAMContainerCoordinator?.unregisterProvider?.('flow_paid');
    }

    return {
      connect,
      disconnect,
      dispatch,
      load,
      getState,
      listTasks,
      activeCount,
      createTasks
    };
  }

  root.BAMFlowPaidTasks = { createFlowPaidTasks };
})(typeof globalThis === 'object' ? globalThis : this);
