/* Unified Global Scheduler & Atomic Container/Email Lease Coordinator (BAMGlobalScheduler)
 * + Reference-Counted Background Tab Active Guard (BAMTabActiveGuard).
 * UMD/IIFE compatible with Firefox MV2 background scripts and Node require() unit tests.
 */
(function (root, factory) {
  'use strict';
  const api = factory(root);
  root.BAMGlobalScheduler = api.defaultScheduler;
  root.createGlobalScheduler = api.createGlobalScheduler;
  root.BAMTabActiveGuard = api.defaultTabActiveGuard;
  root.createTabActiveGuard = api.createTabActiveGuard;
  if (typeof module === 'object' && module && module.exports) {
    api.defaultScheduler.createGlobalScheduler = api.createGlobalScheduler;
    api.defaultScheduler.BAMGlobalScheduler = api.defaultScheduler;
    api.defaultScheduler.BAMTabActiveGuard = api.defaultTabActiveGuard;
    api.defaultScheduler.createTabActiveGuard = api.createTabActiveGuard;
    api.defaultScheduler.withTabActiveGuard = api.defaultTabActiveGuard.withTabActiveGuard;
    module.exports = api.defaultScheduler;
  }
})(typeof globalThis === 'object' ? globalThis : this, function (root) {
  'use strict';

  const DEFAULT_TTLS = Object.freeze({
    task: 600_000,
    login: 300_000,
    keepalive: 120_000,
    check: 90_000,
    poll: 90_000
  });
  const VALID_KINDS = new Set(['task', 'login', 'check', 'poll', 'keepalive']);
  const DEFAULT_TASK_CAP = 10;
  const DEFAULT_LOGIN_CAP = 3;
  const DEFAULT_CHECK_CAP = 4;
  const DEFAULT_LOGIN_GAP_MS = 3_000;
  const DEFAULT_CHECK_GAP_MS = 1_000;
  const DEFAULT_ACQUIRE_TIMEOUT_MS = 120_000;
  const DEFAULT_HEARTBEAT_INTERVAL_MS = 45_000;
  const WATCHDOG_INTERVAL_MS = 15_000;
  const AGING_THRESHOLD_MS = 120_000;
  const MAX_DRR_ROUNDS = 64;
  const WAKE_DEBOUNCE_MS = 12;
  const MAX_CONTAINER_CONCURRENCY_CAP = 5;

  const DEFAULT_GUARD_TTL_MS = 180_000;
  const DEFAULT_GUARD_RENEW_MS = 60_000;

  function fallbackEmailKey(rawEmail) {
    const s = String(rawEmail || '').trim().toLowerCase();
    if (!s || /\s/.test(s)) return '';
    const parts = s.split('@');
    if (parts.length !== 2) return '';
    let [local, domain] = parts;
    if (!local || !domain || !domain.includes('.') || domain.startsWith('.') || domain.endsWith('.')) return '';
    if (domain === 'googlemail.com') domain = 'gmail.com';
    const plusIdx = local.indexOf('+');
    if (plusIdx >= 0) local = local.slice(0, plusIdx);
    if (domain === 'gmail.com') local = local.replace(/\./g, '');
    if (!local) return '';
    return `${local}@${domain}`;
  }

  function normalizeEmailKey(rawEmail) {
    if (root && root.BAMModel && typeof root.BAMModel.emailKey === 'function') {
      return root.BAMModel.emailKey(rawEmail);
    }
    return fallbackEmailKey(rawEmail);
  }

  function defaultRollLaunchGapMs(cap) {
    const c = Math.max(1, Number(cap) || 5);
    const [minMs, maxMs] = c <= 5 ? [2500, 5000] : c <= 10 ? [1600, 3200] : [1000, 2200];
    return minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
  }

  function isValidTabId(tabId) {
    return typeof tabId === 'number' && Number.isInteger(tabId) && tabId >= 0;
  }

  function unrefTimer(handle) {
    if (handle && typeof handle.unref === 'function') {
      try { handle.unref(); } catch (_) {}
    }
    return handle;
  }

  function clampMaxContainerConcurrency(val) {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 1) return 1;
    return Math.min(MAX_CONTAINER_CONCURRENCY_CAP, Math.floor(n));
  }

  function makeKindCounts() {
    return { task: 0, login: 0, check: 0, poll: 0, keepalive: 0, total: 0 };
  }

  function pickDominantKind(kc) {
    if (!kc || kc.total <= 0) return '';
    if (kc.task > 0) return 'task';
    if (kc.login > 0) return 'login';
    if (kc.check > 0) return 'check';
    if (kc.keepalive > 0) return 'keepalive';
    if (kc.poll > 0) return 'poll';
    return '';
  }

  // ── Reference-Counted Background Tab Active Guard (BAMTabActiveGuard) ────────
  function createTabActiveGuard(defaultOpts = {}) {
    const activeTabs = new Map(); // tabId -> { tabId, count, ttlMs, renewMs, aiBase, api, fetchImpl, timer }
    const secretCache = new Map(); // aiBase -> bridgeSecret

    function resolveAiBase(opts) {
      return String((opts && opts.aiBase) || defaultOpts.aiBase || root.BAM_AI_ORIGIN || 'http://127.0.0.1:19774').replace(/\/+$/, '');
    }

    function resolveFetch(opts) {
      if (opts && typeof opts.fetchImpl === 'function') return opts.fetchImpl;
      if (typeof defaultOpts.fetchImpl === 'function') return defaultOpts.fetchImpl;
      return typeof root.fetch === 'function' ? root.fetch : (typeof fetch === 'function' ? fetch : null);
    }

    function resolveExtOrigin(opts) {
      const api = (opts && opts.api) || defaultOpts.api || root.browser || null;
      try {
        const u = api && api.runtime && typeof api.runtime.getURL === 'function'
          ? String(api.runtime.getURL('') || '').replace(/\/+$/, '')
          : '';
        if (u) return u;
      } catch (_) {}
      if (opts && opts.extOrigin) return String(opts.extOrigin).replace(/\/+$/, '');
      if (defaultOpts.extOrigin) return String(defaultOpts.extOrigin).replace(/\/+$/, '');
      return '';
    }

    async function ensureBridgeSecret(aiBase, extOrig, fetchFn, forceRefresh = false) {
      if (!forceRefresh && secretCache.has(aiBase)) return secretCache.get(aiBase);
      if (typeof fetchFn !== 'function' || !extOrig) return '';
      try {
        const r = await fetchFn(`${aiBase}/internal/bootstrap?ext=${encodeURIComponent(extOrig)}`, {
          method: 'GET',
          headers: { 'X-BAM-Ext': '1', 'X-BAM-Local': '1' }
        });
        const j = r && typeof r.json === 'function' ? await r.json().catch(() => ({})) : {};
        if (j && j.ok && j.bridgeSecret) {
          secretCache.set(aiBase, String(j.bridgeSecret));
          return String(j.bridgeSecret);
        }
      } catch (_) {}
      return '';
    }

    async function postTabActiveState(tabId, active, ttlMs, opts, retried = false) {
      const fetchFn = resolveFetch(opts);
      const extOrig = resolveExtOrigin(opts);
      const aiBase = resolveAiBase(opts);
      if (typeof fetchFn !== 'function' || !extOrig || !isValidTabId(tabId)) {
        return { unavailable: true };
      }
      try {
        const secret = await ensureBridgeSecret(aiBase, extOrig, fetchFn, retried);
        const headers = {
          'Content-Type': 'application/json',
          'X-BAM-Ext': '1',
          'X-BAM-Local': '1'
        };
        if (secret) headers['X-BAM-Bridge'] = secret;
        const body = { tabId, active: Boolean(active) };
        if (active && Number.isFinite(ttlMs) && ttlMs > 0) body.ttlMs = Math.round(ttlMs);
        const r = await fetchFn(`${aiBase}/internal/tab-active-state?ext=${encodeURIComponent(extOrig)}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body)
        });
        if (!retried && r && (r.status === 401 || r.status === 403) && secretCache.has(aiBase)) {
          secretCache.delete(aiBase);
          return postTabActiveState(tabId, active, ttlMs, opts, true);
        }
        const j = r && typeof r.json === 'function' ? await r.json().catch(() => ({})) : {};
        if (!r || !r.ok || (j && j.ok === false)) {
          return { ok: false, status: r ? r.status : 0, error: (j && j.error) || `HTTP ${r ? r.status : 0}` };
        }
        return { ok: true, ...j };
      } catch (e) {
        return { unavailable: true, error: String((e && e.message) || e) };
      }
    }

    function clearEntryTimer(entry) {
      if (entry && entry.timer !== null) {
        clearInterval(entry.timer);
        entry.timer = null;
      }
    }

    async function acquire(tabId, opts = {}) {
      const tid = Number(tabId);
      if (!isValidTabId(tid) || tid <= 0) {
        return async () => {};
      }
      const ttlMs = (Number.isFinite(Number(opts.ttlMs)) && Number(opts.ttlMs) >= 5_000)
        ? Math.min(300_000, Math.round(Number(opts.ttlMs)))
        : DEFAULT_GUARD_TTL_MS;
      const rawRenew = Number(opts.renewMs);
      const renewMs = (Number.isFinite(rawRenew) && rawRenew > 0)
        ? Math.max(10, Math.min(Math.floor(ttlMs / 2), Math.round(rawRenew)))
        : Math.min(DEFAULT_GUARD_RENEW_MS, Math.floor(ttlMs / 2));

      let entry = activeTabs.get(tid);
      if (entry) {
        entry.count += 1;
        if (ttlMs > entry.ttlMs) {
          entry.ttlMs = ttlMs;
          await postTabActiveState(tid, true, entry.ttlMs, entry.opts).catch(() => {});
        }
      } else {
        entry = {
          tabId: tid,
          count: 1,
          ttlMs,
          renewMs,
          opts: { ...opts },
          timer: null
        };
        activeTabs.set(tid, entry);
        await postTabActiveState(tid, true, entry.ttlMs, entry.opts).catch(() => {});
        if (activeTabs.get(tid) === entry && entry.count > 0) {
          entry.timer = unrefTimer(setInterval(() => {
            const cur = activeTabs.get(tid);
            if (!cur || cur !== entry || cur.count <= 0) {
              clearEntryTimer(entry);
              return;
            }
            void postTabActiveState(tid, true, cur.ttlMs, cur.opts).catch(() => {});
          }, entry.renewMs));
        }
      }

      let released = false;
      return async function releaseGuard() {
        if (released) return;
        released = true;
        const cur = activeTabs.get(tid);
        if (!cur) return;
        cur.count = Math.max(0, cur.count - 1);
        if (cur.count === 0) {
          clearEntryTimer(cur);
          activeTabs.delete(tid);
          await postTabActiveState(tid, false, 0, cur.opts).catch(() => {});
        }
      };
    }

    async function withTabActiveGuard(tabId, fn, opts = {}) {
      if (typeof fn !== 'function') return undefined;
      const tid = Number(tabId);
      if (!isValidTabId(tid) || tid <= 0) {
        return await fn();
      }
      const releaseGuard = await acquire(tid, opts);
      try {
        return await fn();
      } finally {
        await releaseGuard();
      }
    }

    function isActive(tabId) {
      const tid = Number(tabId);
      if (!isValidTabId(tid)) return false;
      const entry = activeTabs.get(tid);
      return Boolean(entry && entry.count > 0);
    }

    function getRefCount(tabId) {
      const tid = Number(tabId);
      if (!isValidTabId(tid)) return 0;
      const entry = activeTabs.get(tid);
      return entry ? entry.count : 0;
    }

    function getActiveTabIds() {
      const out = [];
      for (const [tid, entry] of activeTabs.entries()) {
        if (entry && entry.count > 0) out.push(tid);
      }
      return out;
    }

    function releaseAllForTab(tabId) {
      const tid = Number(tabId);
      if (!isValidTabId(tid)) return false;
      const cur = activeTabs.get(tid);
      if (!cur) return false;
      cur.count = 0;
      clearEntryTimer(cur);
      activeTabs.delete(tid);
      return true;
    }

    function reset() {
      for (const entry of activeTabs.values()) clearEntryTimer(entry);
      activeTabs.clear();
      secretCache.clear();
    }

    return {
      DEFAULT_TTL_MS: DEFAULT_GUARD_TTL_MS,
      DEFAULT_RENEW_MS: DEFAULT_GUARD_RENEW_MS,
      acquire,
      withTabActiveGuard,
      isActive,
      getRefCount,
      getActiveTabIds,
      releaseAllForTab,
      reset
    };
  }

  const defaultTabActiveGuard = createTabActiveGuard();

  function createGlobalScheduler(initialOpts = {}) {
    // ── Configuration ──────────────────────────────────────────────────────────
    let cfgNow = () => Date.now();
    let cfgGetCap = () => DEFAULT_TASK_CAP;
    let cfgGetLoginCap = () => DEFAULT_LOGIN_CAP;
    let cfgGetCheckCap = () => DEFAULT_CHECK_CAP;
    let cfgIsBreakerOpen = () => false;
    let cfgIsBypassStagger = () => false;
    let cfgRollLaunchGapMs = defaultRollLaunchGapMs;
    let cfgRollLoginGapMs = () => DEFAULT_LOGIN_GAP_MS;
    let cfgRollCheckGapMs = () => DEFAULT_CHECK_GAP_MS;
    let cfgGetEmailForContainer = null;
    let cfgLog = () => {};
    let cfgBrowserApi = (root && root.browser) || null;
    const tabActiveGuard = initialOpts.tabActiveGuard || defaultTabActiveGuard;

    // ── Lease State & O(1) Multi-Slot Indexes ──────────────────────────────────
    const leases = new Map();                 // leaseId -> lease
    const byContainer = new Map();            // containerId -> Set<leaseId>
    const byEmail = new Map();                // emailKey -> Set<leaseId>
    const byPlatform = new Map();             // platformId -> Set<leaseId>
    const byTab = new Map();                  // tabId -> Set<leaseId>

    // O(1) derived indexes for <20ms (3k) / <70ms (10k) projection & mutex checks
    const activeKindByCid = new Map();        // containerId -> { task, login, check, poll, keepalive, total }
    const activeKindByEmail = new Map();      // emailKey -> { task, login, check, poll, keepalive, total }
    const activePlatformByCid = new Map();    // containerId -> Map<platformId, count>
    const activePlatformByEmail = new Map();  // emailKey -> Map<platformId, count>
    const activeCounts = { task: 0, login: 0, check: 0, poll: 0, keepalive: 0 };

    let minExpiresAt = Infinity;
    let epoch = 0;
    let leaseSeq = 0;

    // ── Separate GCRA Stagger State (burst = 1) ────────────────────────────────
    let taskNextLaunchAt = 0;
    let loginNextLaunchAt = 0;
    let checkNextLaunchAt = 0;
    let lastLaunchAt = 0;
    let lastLaunchGapMs = 0;
    let lastLaunchPlatform = '';

    // ── Event-Driven Acquire Waiter Queues & Heartbeats ────────────────────────
    const waitersByKind = {
      task: [],
      login: [],
      check: [],
      poll: [],
      keepalive: []
    };
    const containerWaiters = [];
    const staggerWaiters = new Set();
    const activeHeartbeats = new Set();

    // ── Fair Cross-Platform Pump State (DRR + Aging) ───────────────────────────
    const platforms = new Map();    // platformId -> adapterState
    let rrCursor = 0;
    let pumpScheduled = false;
    let pumping = false;
    let pumpAgain = false;
    let rearmTimer = null;

    // ── Legacy Compatibility Bridge State ──────────────────────────────────────
    const busyCounters = new Map();   // id -> fn
    const wakeListeners = new Map();  // id -> fn
    const wakeKeyByFn = new Map();    // fn -> id (deduplication for anonymous listeners)
    let wakeSeq = 0;
    let wakeTimer = null;
    let fairWakeCursor = 0;

    // ── Watchdog & Browser Tab Listener State ──────────────────────────────────
    let watchdogTimer = null;
    let attachedTabsOnRemoved = null;
    let destroyed = false;

    // ── Observability Counters ─────────────────────────────────────────────────
    const counters = {
      acquired: 0,
      released: 0,
      releasedOnTabClose: 0,
      expiredZombies: 0,
      pumps: 0,
      rejected: {
        invalid_platform: 0,
        invalid_kind: 0,
        breaker_open: 0,
        not_idle_for_keepalive: 0,
        global_cap: 0,
        stagger_gate: 0,
        login_cap: 0,
        login_stagger_gate: 0,
        check_cap: 0,
        check_stagger_gate: 0,
        container_busy: 0,
        email_busy: 0
      }
    };

    // ── Internal Helpers ───────────────────────────────────────────────────────
    function getNow() {
      try {
        const t = Number(cfgNow());
        return Number.isFinite(t) ? t : Date.now();
      } catch (_) {
        return Date.now();
      }
    }

    function getCap() {
      try {
        const c = Number(cfgGetCap());
        return Number.isFinite(c) ? c : DEFAULT_TASK_CAP;
      } catch (_) {
        return DEFAULT_TASK_CAP;
      }
    }

    function getLoginCap() {
      try {
        const c = Number(cfgGetLoginCap());
        return Number.isFinite(c) ? c : DEFAULT_LOGIN_CAP;
      } catch (_) {
        return DEFAULT_LOGIN_CAP;
      }
    }

    function getCheckCap() {
      try {
        const c = Number(cfgGetCheckCap());
        return Number.isFinite(c) ? c : DEFAULT_CHECK_CAP;
      } catch (_) {
        return DEFAULT_CHECK_CAP;
      }
    }

    function rollLoginGapMs(cap) {
      try {
        const g = Number(cfgRollLoginGapMs(cap));
        return Number.isFinite(g) && g >= 0 ? g : DEFAULT_LOGIN_GAP_MS;
      } catch (_) {
        return DEFAULT_LOGIN_GAP_MS;
      }
    }

    function rollCheckGapMs(cap) {
      try {
        const g = Number(cfgRollCheckGapMs(cap));
        return Number.isFinite(g) && g >= 0 ? g : DEFAULT_CHECK_GAP_MS;
      } catch (_) {
        return DEFAULT_CHECK_GAP_MS;
      }
    }

    function isBreakerOpen() {
      try { return Boolean(cfgIsBreakerOpen()); } catch (_) { return false; }
    }

    function isBypassStagger() {
      try { return Boolean(cfgIsBypassStagger()); } catch (_) { return false; }
    }

    function safeLog(event, detail) {
      try { cfgLog(event, detail); } catch (_) {}
    }

    function resolveEmailForContainer(cid) {
      if (!cid) return '';
      if (typeof cfgGetEmailForContainer === 'function') {
        try {
          const em = cfgGetEmailForContainer(cid);
          if (em) return String(em);
        } catch (_) {}
        if (cfgGetEmailForContainer.__includesCoordinator) return '';
      }
      if (root && root.BAMContainerCoordinator && typeof root.BAMContainerCoordinator.getKnownEmail === 'function') {
        try {
          const em = root.BAMContainerCoordinator.getKnownEmail(cid);
          if (em) return String(em);
        } catch (_) {}
      }
      return '';
    }

    function checkLegacyBusyElsewhere(cid, ek, pid) {
      const coord = root && root.BAMContainerCoordinator;
      if (coord && typeof coord.isBusyElsewhereLegacy === 'function') {
        try {
          return Boolean(coord.isBusyElsewhereLegacy(cid, ek, pid));
        } catch (_) {
          return false;
        }
      }
      return false;
    }

    function getLegacyBusyCount() {
      if (busyCounters.size === 0) return 0;
      let total = 0;
      for (const fn of busyCounters.values()) {
        try {
          const n = Number(fn());
          if (Number.isFinite(n) && n > 0) total += n;
        } catch (_) {}
      }
      return total;
    }

    function getActiveLeaseCounts() {
      return {
        task: activeCounts.task,
        login: activeCounts.login,
        check: activeCounts.check,
        poll: activeCounts.poll,
        keepalive: activeCounts.keepalive,
        taskAndLogin: activeCounts.task + activeCounts.login
      };
    }

    function getActiveTaskCount(opts) {
      if (leases.size > 0) sweepExpired();
      const base = activeCounts.task;
      if (opts && opts.includeLegacy) return base + getLegacyBusyCount();
      return base;
    }

    function getGlobalBusyCount() {
      if (leases.size > 0) sweepExpired();
      return activeCounts.task + getLegacyBusyCount();
    }

    function recomputeMinExpiresAt() {
      let min = Infinity;
      for (const lease of leases.values()) {
        if (lease.expiresAt < min) min = lease.expiresAt;
      }
      minExpiresAt = min;
    }

    function incKindIndex(map, key, kind) {
      let kc = map.get(key);
      if (!kc) {
        kc = makeKindCounts();
        map.set(key, kc);
      }
      kc[kind] += 1;
      kc.total += 1;
    }

    function decKindIndex(map, key, kind) {
      const kc = map.get(key);
      if (!kc) return;
      kc[kind] = Math.max(0, kc[kind] - 1);
      kc.total = Math.max(0, kc.total - 1);
      if (kc.total <= 0) map.delete(key);
    }

    function incPlatformIndex(map, key, pid) {
      let pm = map.get(key);
      if (!pm) {
        pm = new Map();
        map.set(key, pm);
      }
      pm.set(pid, (pm.get(pid) || 0) + 1);
    }

    function decPlatformIndex(map, key, pid) {
      const pm = map.get(key);
      if (!pm) return;
      const next = (pm.get(pid) || 0) - 1;
      if (next <= 0) pm.delete(pid);
      else pm.set(pid, next);
      if (pm.size === 0) map.delete(key);
    }

    function addLeaseToIndexes(lease) {
      const { leaseId, platformId, containerId, emailKey, kind, tabId } = lease;
      leases.set(leaseId, lease);
      activeCounts[kind] += 1;
      if (lease.expiresAt < minExpiresAt) minExpiresAt = lease.expiresAt;

      if (containerId) {
        let cSet = byContainer.get(containerId);
        if (!cSet) {
          cSet = new Set();
          byContainer.set(containerId, cSet);
        }
        cSet.add(leaseId);
        incKindIndex(activeKindByCid, containerId, kind);
        incPlatformIndex(activePlatformByCid, containerId, platformId);
      }

      if (emailKey) {
        let eSet = byEmail.get(emailKey);
        if (!eSet) {
          eSet = new Set();
          byEmail.set(emailKey, eSet);
        }
        eSet.add(leaseId);
        incKindIndex(activeKindByEmail, emailKey, kind);
        incPlatformIndex(activePlatformByEmail, emailKey, platformId);
      }

      let pSet = byPlatform.get(platformId);
      if (!pSet) {
        pSet = new Set();
        byPlatform.set(platformId, pSet);
      }
      pSet.add(leaseId);

      if (tabId !== null) {
        let tSet = byTab.get(tabId);
        if (!tSet) {
          tSet = new Set();
          byTab.set(tabId, tSet);
        }
        tSet.add(leaseId);
      }
    }

    function stopWatchdogIfIdle() {
      if (leases.size === 0 && watchdogTimer) {
        clearInterval(watchdogTimer);
        watchdogTimer = null;
      }
    }

    function removeLeaseFromIndexes(lease) {
      if (!leases.has(lease.leaseId)) return;
      leases.delete(lease.leaseId);
      activeCounts[lease.kind] = Math.max(0, activeCounts[lease.kind] - 1);

      if (lease.containerId) {
        const cSet = byContainer.get(lease.containerId);
        if (cSet) {
          cSet.delete(lease.leaseId);
          if (cSet.size === 0) byContainer.delete(lease.containerId);
        }
        decKindIndex(activeKindByCid, lease.containerId, lease.kind);
        decPlatformIndex(activePlatformByCid, lease.containerId, lease.platformId);
      }

      if (lease.emailKey) {
        const eSet = byEmail.get(lease.emailKey);
        if (eSet) {
          eSet.delete(lease.leaseId);
          if (eSet.size === 0) byEmail.delete(lease.emailKey);
        }
        decKindIndex(activeKindByEmail, lease.emailKey, lease.kind);
        decPlatformIndex(activePlatformByEmail, lease.emailKey, lease.platformId);
      }

      const pSet = byPlatform.get(lease.platformId);
      if (pSet) {
        pSet.delete(lease.leaseId);
        if (pSet.size === 0) byPlatform.delete(lease.platformId);
      }

      if (lease.tabId !== null) {
        const tSet = byTab.get(lease.tabId);
        if (tSet) {
          tSet.delete(lease.leaseId);
          if (tSet.size === 0) byTab.delete(lease.tabId);
        }
      }

      if (leases.size === 0) {
        minExpiresAt = Infinity;
        stopWatchdogIfIdle();
      } else if (lease.expiresAt <= minExpiresAt) {
        recomputeMinExpiresAt();
      }
    }

    function findBlockingHolder(idSet, pid, cidForEmailCheck) {
      if (!idSet || idSet.size === 0) return null;
      let first = null;
      for (const lid of idSet) {
        const l = leases.get(lid);
        if (!l) continue;
        if (!first) first = l;
        if (l.kind !== 'task' || l.platformId !== pid || (cidForEmailCheck && l.containerId && l.containerId !== cidForEmailCheck)) {
          return l;
        }
      }
      return first;
    }

    function notifyWaitersForKind(kind, count = 1, why = 'slot') {
      const queue = waitersByKind[kind];
      if (!queue || queue.length === 0) return;
      const n = Math.min(count, queue.length);
      const toWake = queue.splice(0, n);
      for (const w of toWake) {
        w.wake(why);
      }
    }

    function notifyContainerWaiters(cid, ek, why = 'container') {
      if (containerWaiters.length === 0) return;
      const matched = [];
      for (let i = containerWaiters.length - 1; i >= 0; i -= 1) {
        const w = containerWaiters[i];
        if ((!cid && !ek) || (cid && w.containerId === cid) || (ek && w.emailKey === ek)) {
          containerWaiters.splice(i, 1);
          matched.push(w);
        }
      }
      matched.reverse();
      for (const w of matched) w.wake(why);
    }

    function notifyOnLeaseFreed(lease) {
      if (!lease) return;
      notifyWaitersForKind(lease.kind, 1, 'slot');
      notifyContainerWaiters(lease.containerId, lease.emailKey, 'container');
      if (waitersByKind.keepalive.length > 0) {
        if (activeCounts.task === 0 && activeCounts.login === 0 && activeCounts.check === 0 && activeCounts.keepalive === 0 && getLegacyBusyCount() === 0) {
          notifyWaitersForKind('keepalive', 1, 'slot');
        }
      }
    }

    function notifyAllWaiters(why = 'configure') {
      for (const kind of Object.keys(waitersByKind)) {
        const q = waitersByKind[kind];
        if (q.length > 0) {
          const all = q.splice(0, q.length);
          for (const w of all) w.wake(why);
        }
      }
      if (containerWaiters.length > 0) {
        const allC = containerWaiters.splice(0, containerWaiters.length);
        for (const w of allC) w.wake(why);
      }
      if (staggerWaiters.size > 0) {
        const allS = Array.from(staggerWaiters);
        staggerWaiters.clear();
        for (const w of allS) w.wake(why);
      }
    }

    function wakeWaiters(why = 'pause') {
      notifyAllWaiters(String(why || 'pause'));
    }

    function notifyPause(opts = {}) {
      const reason = opts && opts.abortAll ? 'abort_all' : 'pause';
      notifyAllWaiters(reason);
    }

    function summarizeLease(lease) {
      if (!lease) return null;
      return {
        leaseId: lease.leaseId,
        epoch: lease.epoch,
        platformId: lease.platformId,
        containerId: lease.containerId,
        emailKey: lease.emailKey,
        taskId: lease.taskId,
        kind: lease.kind,
        maxContainerConcurrency: lease.maxContainerConcurrency,
        acquiredAt: lease.acquiredAt,
        lastRenewedAt: lease.lastRenewedAt,
        ttlMs: lease.ttlMs,
        expiresAt: lease.expiresAt,
        tabId: lease.tabId,
        releaseOnTabClose: lease.releaseOnTabClose,
        meta: lease.meta
      };
    }

    function ensureWatchdog() {
      if (destroyed || watchdogTimer || leases.size === 0) return;
      watchdogTimer = unrefTimer(setInterval(() => {
        try {
          sweepExpired();
          stopWatchdogIfIdle();
        } catch (_) {}
      }, WATCHDOG_INTERVAL_MS));
    }

    function dispatchFairWake(reason) {
      if (wakeListeners.size === 0) {
        requestPump(reason);
      } else {
        wakeAll();
      }
    }

    // ── Single browser.tabs.onRemoved Listener ─────────────────────────────────
    function handleTabRemoved(tabId) {
      if (!isValidTabId(tabId)) return;
      try { tabActiveGuard.releaseAllForTab(tabId); } catch (_) {}
      const set = byTab.get(tabId);
      if (!set || set.size === 0) return;
      const ids = Array.from(set);
      const freedLeases = [];
      for (const leaseId of ids) {
        const lease = leases.get(leaseId);
        if (!lease) {
          set.delete(leaseId);
          continue;
        }
        if (lease.releaseOnTabClose) {
          lease.released = true;
          removeLeaseFromIndexes(lease);
          counters.released += 1;
          counters.releasedOnTabClose += 1;
          freedLeases.push(lease);
          safeLog('lease_released_tab_closed', { leaseId, platformId: lease.platformId, containerId: lease.containerId, tabId });
        } else {
          lease.tabId = null;
          set.delete(leaseId);
        }
      }
      if (set.size === 0) byTab.delete(tabId);
      if (freedLeases.length > 0) {
        for (const l of freedLeases) notifyOnLeaseFreed(l);
        dispatchFairWake('tab_closed');
      }
    }

    function syncTabListener() {
      const targetOnRemoved = cfgBrowserApi && cfgBrowserApi.tabs && cfgBrowserApi.tabs.onRemoved ? cfgBrowserApi.tabs.onRemoved : null;
      if (attachedTabsOnRemoved === targetOnRemoved) return;
      if (attachedTabsOnRemoved && typeof attachedTabsOnRemoved.removeListener === 'function') {
        try { attachedTabsOnRemoved.removeListener(handleTabRemoved); } catch (_) {}
      }
      attachedTabsOnRemoved = null;
      if (targetOnRemoved && typeof targetOnRemoved.addListener === 'function') {
        try {
          targetOnRemoved.addListener(handleTabRemoved);
          attachedTabsOnRemoved = targetOnRemoved;
        } catch (_) {}
      }
    }

    // ── 1. Configuration ───────────────────────────────────────────────────────
    function configure(opts = {}) {
      if (!opts || typeof opts !== 'object') return scheduler;
      if (typeof opts.now === 'function') cfgNow = opts.now;
      if (typeof opts.getCap === 'function') cfgGetCap = opts.getCap;
      if (typeof opts.getLoginCap === 'function') cfgGetLoginCap = opts.getLoginCap;
      if (typeof opts.getCheckCap === 'function') cfgGetCheckCap = opts.getCheckCap;
      if (typeof opts.isBreakerOpen === 'function') cfgIsBreakerOpen = opts.isBreakerOpen;
      if (typeof opts.isBypassStagger === 'function') cfgIsBypassStagger = opts.isBypassStagger;
      if (typeof opts.rollLaunchGapMs === 'function') cfgRollLaunchGapMs = opts.rollLaunchGapMs;
      if (typeof opts.rollLoginGapMs === 'function') cfgRollLoginGapMs = opts.rollLoginGapMs;
      if (typeof opts.rollCheckGapMs === 'function') cfgRollCheckGapMs = opts.rollCheckGapMs;
      if ('getEmailForContainer' in opts) {
        cfgGetEmailForContainer = typeof opts.getEmailForContainer === 'function' ? opts.getEmailForContainer : null;
      }
      if (typeof opts.log === 'function') cfgLog = opts.log;
      if ('browserApi' in opts) {
        cfgBrowserApi = opts.browserApi || null;
        syncTabListener();
      }
      notifyAllWaiters('configure');
      return scheduler;
    }

    // ── 3. Watchdog Sweep (O(1) fast-path when nothing expired) ────────────────
    function sweepExpired(nowOverride) {
      if (leases.size === 0) return 0;
      const now = Number.isFinite(nowOverride) ? nowOverride : getNow();
      if (now < minExpiresAt) return 0;

      const expired = [];
      for (const lease of leases.values()) {
        if (now >= lease.expiresAt) {
          expired.push(lease);
        }
      }
      if (expired.length === 0) {
        recomputeMinExpiresAt();
        return 0;
      }

      for (const lease of expired) {
        lease.released = true;
        removeLeaseFromIndexes(lease);
        counters.expiredZombies += 1;
        safeLog('lease_expired', { leaseId: lease.leaseId, platformId: lease.platformId, containerId: lease.containerId, kind: lease.kind });
        if (typeof lease.onExpire === 'function') {
          try { lease.onExpire(lease); } catch (_) {}
        }
      }
      for (const lease of expired) {
        notifyOnLeaseFreed(lease);
      }
      dispatchFairWake('expire');
      return expired.length;
    }

    // ── 2. 100% Synchronous Zero-TOCTOU Atomic Lease ───────────────────────────
    function tryAcquire(req = {}) {
      const now = getNow();
      sweepExpired(now);

      const pid = String(req.platformId || '').trim();
      const kind = req.kind === undefined || req.kind === null ? 'task' : String(req.kind);
      const cid = String(req.containerId || '').trim();
      const bypassStagger = Boolean(req.bypassStagger);
      const maxContainerConcurrency = clampMaxContainerConcurrency(req.maxContainerConcurrency);

      // (a) Valid platformId / kind
      if (!pid) {
        counters.rejected.invalid_platform += 1;
        return { ok: false, reason: 'invalid_platform', retryAfterMs: 0, holder: null };
      }
      if (!VALID_KINDS.has(kind)) {
        counters.rejected.invalid_kind += 1;
        return { ok: false, reason: 'invalid_kind', retryAfterMs: 0, holder: null };
      }

      // (b) Breaker check for task
      if (kind === 'task' && isBreakerOpen()) {
        counters.rejected.breaker_open += 1;
        return { ok: false, reason: 'breaker_open', retryAfterMs: 0, holder: null };
      }

      const legacyBusy = getLegacyBusyCount();

      // (c) Keepalive requires completely idle system (including check === 0)
      if (kind === 'keepalive') {
        if (activeCounts.task !== 0 || activeCounts.login !== 0 || activeCounts.check !== 0 || legacyBusy !== 0 || activeCounts.keepalive !== 0) {
          counters.rejected.not_idle_for_keepalive += 1;
          return { ok: false, reason: 'not_idle_for_keepalive', retryAfterMs: 0, holder: null };
        }
      }

      // (d) Separate concurrency caps by kind (poll bypasses cap)
      const cap = getCap();
      const loginCap = getLoginCap();
      const checkCap = getCheckCap();
      if (kind === 'task') {
        if (activeCounts.task + legacyBusy >= cap) {
          counters.rejected.global_cap += 1;
          return { ok: false, reason: 'global_cap', retryAfterMs: 0, holder: null };
        }
      } else if (kind === 'login') {
        if (activeCounts.login >= loginCap) {
          counters.rejected.login_cap += 1;
          return { ok: false, reason: 'login_cap', retryAfterMs: 0, holder: null };
        }
      } else if (kind === 'check') {
        if (activeCounts.check >= checkCap) {
          counters.rejected.check_cap += 1;
          return { ok: false, reason: 'check_cap', retryAfterMs: 0, holder: null };
        }
      }

      // (e) Separate GCRA stagger gates (burst = 1; poll & keepalive exempt)
      const staggerBypassed = bypassStagger || isBypassStagger();
      if (!staggerBypassed) {
        if (kind === 'task' && now < taskNextLaunchAt) {
          counters.rejected.stagger_gate += 1;
          return { ok: false, reason: 'stagger_gate', retryAfterMs: Math.max(1, taskNextLaunchAt - now), holder: null };
        }
        if (kind === 'login' && now < loginNextLaunchAt) {
          counters.rejected.login_stagger_gate += 1;
          return { ok: false, reason: 'login_stagger_gate', retryAfterMs: Math.max(1, loginNextLaunchAt - now), holder: null };
        }
        if (kind === 'check' && now < checkNextLaunchAt) {
          counters.rejected.check_stagger_gate += 1;
          return { ok: false, reason: 'check_stagger_gate', retryAfterMs: Math.max(1, checkNextLaunchAt - now), holder: null };
        }
      }

      // (f) Container & Email mutex with same-platform task multi-slot support (1..5)
      const ek = normalizeEmailKey(req.emailKey || req.email || '') || (cid ? normalizeEmailKey(resolveEmailForContainer(cid)) : '');

      if (cid && byContainer.has(cid)) {
        const cSet = byContainer.get(cid);
        const cKind = activeKindByCid.get(cid);
        const cPlat = activePlatformByCid.get(cid);
        const canShareContainer = (
          kind === 'task'
          && maxContainerConcurrency > 1
          && cKind && cKind.total === cKind.task
          && cPlat && cPlat.size === 1 && cPlat.has(pid)
          && cKind.total < maxContainerConcurrency
        );
        if (!canShareContainer) {
          const holder = findBlockingHolder(cSet, pid, '');
          counters.rejected.container_busy += 1;
          return { ok: false, reason: 'container_busy', retryAfterMs: 0, holder: summarizeLease(holder) };
        }
      }

      if (ek && byEmail.has(ek)) {
        const eSet = byEmail.get(ek);
        const eKind = activeKindByEmail.get(ek);
        const ePlat = activePlatformByEmail.get(ek);
        let allSameContainer = Boolean(cid);
        if (allSameContainer) {
          for (const lid of eSet) {
            const l = leases.get(lid);
            if (!l || l.containerId !== cid) {
              allSameContainer = false;
              break;
            }
          }
        }
        const canShareEmail = (
          kind === 'task'
          && maxContainerConcurrency > 1
          && allSameContainer
          && eKind && eKind.total === eKind.task
          && ePlat && ePlat.size === 1 && ePlat.has(pid)
          && eKind.total < maxContainerConcurrency
        );
        if (!canShareEmail) {
          const holder = findBlockingHolder(eSet, pid, cid);
          counters.rejected.email_busy += 1;
          return { ok: false, reason: 'email_busy', retryAfterMs: 0, holder: summarizeLease(holder) };
        }
      }

      if (checkLegacyBusyElsewhere(cid, ek, pid)) {
        counters.rejected.container_busy += 1;
        return { ok: false, reason: 'container_busy', retryAfterMs: 0, holder: { source: 'legacy', containerId: cid, emailKey: ek } };
      }

      // ── Commit Lease Synchronously ───────────────────────────────────────────
      epoch += 1;
      leaseSeq += 1;
      const leaseId = `lease_${epoch}_${leaseSeq}`;
      const ttlMs = (Number.isFinite(req.ttlMs) && req.ttlMs > 0) ? Number(req.ttlMs) : DEFAULT_TTLS[kind];
      const validTabId = isValidTabId(req.tabId) ? Number(req.tabId) : null;

      const lease = {
        leaseId,
        epoch,
        platformId: pid,
        containerId: cid,
        emailKey: ek,
        taskId: req.taskId !== undefined && req.taskId !== null ? String(req.taskId) : '',
        kind,
        maxContainerConcurrency,
        acquiredAt: now,
        lastRenewedAt: now,
        ttlMs,
        expiresAt: now + ttlMs,
        tabId: validTabId,
        releaseOnTabClose: Boolean(req.releaseOnTabClose),
        onExpire: typeof req.onExpire === 'function' ? req.onExpire : null,
        meta: req.meta !== undefined ? req.meta : null,
        released: false
      };

      addLeaseToIndexes(lease);

      // Advance per-kind GCRA stagger gate synchronously when not bypassed
      if (!staggerBypassed) {
        if (kind === 'task') {
          const gap = Math.max(0, Number(cfgRollLaunchGapMs(cap)) || 0);
          taskNextLaunchAt = Math.max(taskNextLaunchAt, now) + gap;
          lastLaunchAt = now;
          lastLaunchGapMs = gap;
          lastLaunchPlatform = pid;
        } else if (kind === 'login') {
          const gap = rollLoginGapMs(loginCap);
          loginNextLaunchAt = Math.max(loginNextLaunchAt, now) + gap;
        } else if (kind === 'check') {
          const gap = rollCheckGapMs(checkCap);
          checkNextLaunchAt = Math.max(checkNextLaunchAt, now) + gap;
        }
      }

      counters.acquired += 1;
      ensureWatchdog();
      return { ok: true, lease };
    }

    // ── 2b. Event-Driven Async acquire() (0ms Instant Wake/Abort, Zero Polling) ─
    function waitOnQueue(queue, waitMs, opts = {}) {
      const isSet = Boolean(opts.isSet);
      const signal = opts.signal || null;
      return new Promise(resolve => {
        if (destroyed) {
          resolve('destroyed');
          return;
        }
        if (signal && signal.aborted) {
          resolve('aborted');
          return;
        }
        let settled = false;
        let timer = null;
        const onAbort = () => waiter.wake('aborted');
        const waiter = {
          containerId: opts.containerId || '',
          emailKey: opts.emailKey || '',
          wake(why = 'woken') {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(why);
          }
        };
        function cleanup() {
          if (timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
          if (signal && typeof signal.removeEventListener === 'function') {
            try { signal.removeEventListener('abort', onAbort); } catch (_) {}
          }
          if (queue) {
            if (isSet) {
              queue.delete(waiter);
            } else {
              const idx = queue.indexOf(waiter);
              if (idx >= 0) queue.splice(idx, 1);
            }
          }
        }
        if (signal && typeof signal.addEventListener === 'function') {
          try { signal.addEventListener('abort', onAbort, { once: true }); } catch (_) {}
        }
        if (queue) {
          if (isSet) queue.add(waiter);
          else queue.push(waiter);
        }
        if (Number.isFinite(waitMs) && waitMs >= 0) {
          timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve('timer');
          }, Math.max(1, Math.ceil(waitMs)));
        }
      });
    }

    async function acquire(req = {}, waitOpts = {}) {
      const timeoutMs = (Number.isFinite(waitOpts.timeoutMs) && waitOpts.timeoutMs >= 0)
        ? Number(waitOpts.timeoutMs)
        : DEFAULT_ACQUIRE_TIMEOUT_MS;
      const shouldStop = typeof waitOpts.shouldStop === 'function' ? waitOpts.shouldStop : null;
      const signal = waitOpts.signal || null;
      const waitForContainer = Boolean(waitOpts.waitForContainer);
      const abortOnPause = Boolean(waitOpts.abortOnPause);

      const kind = req.kind === undefined || req.kind === null ? 'task' : String(req.kind);
      const cid = String(req.containerId || '').trim();
      const ek = normalizeEmailKey(req.emailKey || req.email || '') || (cid ? normalizeEmailKey(resolveEmailForContainer(cid)) : '');
      const deadline = Date.now() + timeoutMs;

      let wokenBySlot = false;
      let acquired = false;
      try {
        while (true) {
          if (destroyed) {
            return { ok: false, reason: 'destroyed', retryAfterMs: 0, holder: null };
          }
          if ((signal && signal.aborted) || (shouldStop && safeEval(shouldStop, false))) {
            return { ok: false, reason: 'aborted', retryAfterMs: 0, holder: null };
          }

          const res = tryAcquire(req);
          if (res.ok) {
            acquired = true;
            return res;
          }

          const reason = res.reason;
          const isCapWait = reason === 'global_cap' || reason === 'login_cap' || reason === 'check_cap';
          const isStaggerWait = reason === 'stagger_gate' || reason === 'login_stagger_gate' || reason === 'check_stagger_gate';
          const isContainerWait = waitForContainer && (reason === 'container_busy' || reason === 'email_busy');

          if (!isCapWait && !isStaggerWait && !isContainerWait) {
            return res;
          }

          const remaining = deadline - Date.now();
          if (remaining <= 0) {
            return { ok: false, reason: 'timeout', lastReason: reason, retryAfterMs: res.retryAfterMs || 0, holder: res.holder || null };
          }

          let why;
          if (isStaggerWait) {
            const targetWait = Math.min(Math.max(1, Number(res.retryAfterMs) || 1), remaining);
            why = await waitOnQueue(staggerWaiters, targetWait, { isSet: true, signal });
          } else if (isCapWait) {
            const q = waitersByKind[kind];
            wokenBySlot = false;
            why = await waitOnQueue(q, remaining, { signal });
            if (why === 'slot') wokenBySlot = true;
          } else {
            why = await waitOnQueue(containerWaiters, remaining, { containerId: cid, emailKey: ek, signal });
          }

          if (why === 'destroyed' || destroyed) {
            return { ok: false, reason: 'destroyed', retryAfterMs: 0, holder: null };
          }
          if (why === 'aborted' || why === 'abort_all' || (signal && signal.aborted) || (shouldStop && safeEval(shouldStop, false))) {
            return { ok: false, reason: 'aborted', retryAfterMs: 0, holder: null };
          }
          if (why === 'pause' && abortOnPause) {
            return { ok: false, reason: 'aborted', retryAfterMs: 0, holder: null };
          }
          if (Date.now() >= deadline && !isStaggerWait) {
            if (why === 'slot' || why === 'container' || why === 'configure') {
              const lastTry = tryAcquire(req);
              if (lastTry.ok) {
                acquired = true;
                return lastTry;
              }
            }
            return { ok: false, reason: 'timeout', lastReason: reason, retryAfterMs: res.retryAfterMs || 0, holder: res.holder || null };
          }
        }
      } finally {
        if (wokenBySlot && !acquired && !destroyed && waitersByKind[kind] && waitersByKind[kind].length > 0) {
          notifyWaitersForKind(kind, 1, 'slot');
        }
      }
    }

    function startHeartbeat(leaseId, intervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS) {
      const ms = (Number.isFinite(intervalMs) && intervalMs > 0)
        ? Math.max(10, Math.floor(intervalMs))
        : DEFAULT_HEARTBEAT_INTERVAL_MS;
      let stopped = false;
      let timer = null;
      const stop = () => {
        if (stopped) return;
        stopped = true;
        if (timer !== null) {
          clearInterval(timer);
          timer = null;
        }
        activeHeartbeats.delete(stop);
      };
      if (!leaseId || destroyed) return stop;
      activeHeartbeats.add(stop);
      timer = unrefTimer(setInterval(() => {
        if (stopped || destroyed) {
          stop();
          return;
        }
        if (!renew(leaseId)) {
          stop();
        }
      }, ms));
      return stop;
    }

    // ── 3. Lifecycle APIs ──────────────────────────────────────────────────────
    function renew(leaseId, extraTtlMs) {
      const now = getNow();
      const lease = leases.get(leaseId);
      if (!lease || lease.released) return false;
      if (now >= lease.expiresAt) {
        sweepExpired(now);
        return false;
      }
      const oldExpiresAt = lease.expiresAt;
      const ttl = (Number.isFinite(extraTtlMs) && extraTtlMs > 0) ? Number(extraTtlMs) : lease.ttlMs;
      lease.lastRenewedAt = now;
      lease.expiresAt = now + ttl;
      if (lease.expiresAt < minExpiresAt) {
        minExpiresAt = lease.expiresAt;
      } else if (oldExpiresAt <= minExpiresAt) {
        recomputeMinExpiresAt();
      }
      return true;
    }

    function release(leaseId) {
      const lease = leases.get(leaseId);
      if (!lease) return false;
      lease.released = true;
      removeLeaseFromIndexes(lease);
      counters.released += 1;
      notifyOnLeaseFreed(lease);
      dispatchFairWake('release');
      return true;
    }

    function attachTab(leaseId, tabId, opts = {}) {
      const lease = leases.get(leaseId);
      if (!lease || lease.released) return false;
      if (lease.tabId !== null) {
        const oldSet = byTab.get(lease.tabId);
        if (oldSet) {
          oldSet.delete(leaseId);
          if (oldSet.size === 0) byTab.delete(lease.tabId);
        }
      }
      if (isValidTabId(tabId)) {
        const tid = Number(tabId);
        lease.tabId = tid;
        let tSet = byTab.get(tid);
        if (!tSet) {
          tSet = new Set();
          byTab.set(tid, tSet);
        }
        tSet.add(leaseId);
      } else {
        lease.tabId = null;
      }
      if (opts && typeof opts === 'object') {
        if ('releaseOnClose' in opts) lease.releaseOnTabClose = Boolean(opts.releaseOnClose);
        else if ('releaseOnTabClose' in opts) lease.releaseOnTabClose = Boolean(opts.releaseOnTabClose);
      }
      return true;
    }

    function isLeaseValid(leaseId, expectedEpoch) {
      const now = getNow();
      const lease = leases.get(leaseId);
      if (!lease || lease.released) return false;
      if (now >= lease.expiresAt) {
        sweepExpired(now);
        return false;
      }
      if (expectedEpoch !== undefined && expectedEpoch !== null && lease.epoch !== expectedEpoch) {
        return false;
      }
      return true;
    }

    // ── O(1) Container / Email Occupancy Queries ───────────────────────────────
    function getContainerTaskCount(cid, email = '', platformId = '') {
      if (leases.size === 0) return 0;
      sweepExpired();
      const id = String(cid || '').trim();
      const pid = String(platformId || '').trim();
      let count = 0;
      if (id && byContainer.has(id)) {
        if (!pid) {
          const kc = activeKindByCid.get(id);
          count = kc ? kc.task : 0;
        } else {
          const cSet = byContainer.get(id);
          for (const lid of cSet) {
            const l = leases.get(lid);
            if (l && !l.released && l.kind === 'task' && l.platformId === pid) count += 1;
          }
        }
        if (count > 0) return count;
      }
      if (byEmail.size === 0) return 0;
      const ek = normalizeEmailKey(email) || (id ? normalizeEmailKey(resolveEmailForContainer(id)) : '');
      if (ek && byEmail.has(ek)) {
        if (!pid) {
          const ekc = activeKindByEmail.get(ek);
          return ekc ? ekc.task : 0;
        }
        const eSet = byEmail.get(ek);
        for (const lid of eSet) {
          const l = leases.get(lid);
          if (l && !l.released && l.kind === 'task' && l.platformId === pid) count += 1;
        }
      }
      return count;
    }

    function isBusyElsewhere(cid, email = '', callerPlatform = '') {
      if (leases.size === 0) return false;
      sweepExpired();
      const id = String(cid || '').trim();
      const caller = String(callerPlatform || '').trim();

      if (id && byContainer.has(id)) {
        const kc = activeKindByCid.get(id);
        const pm = activePlatformByCid.get(id);
        // Any non-task lease (login/check/keepalive/poll) is strictly exclusive even on same platform
        if (!kc || kc.total !== kc.task) return true;
        // Any different platform occupancy is strictly exclusive
        if (!caller || !pm || pm.size > 1 || (pm.size === 1 && !pm.has(caller))) return true;
      }

      if (byEmail.size === 0) return false;
      const ek = normalizeEmailKey(email) || (id ? normalizeEmailKey(resolveEmailForContainer(id)) : '');
      if (ek && byEmail.has(ek)) {
        const ekc = activeKindByEmail.get(ek);
        const epm = activePlatformByEmail.get(ek);
        if (!ekc || ekc.total !== ekc.task) return true;
        if (!caller || !epm || epm.size > 1 || (epm.size === 1 && !epm.has(caller))) return true;
        if (id) {
          const eSet = byEmail.get(ek);
          for (const lid of eSet) {
            const l = leases.get(lid);
            if (l && l.containerId && l.containerId !== id) return true;
          }
        }
      }
      return false;
    }

    function isContainerBusy(cid, email = '', opts = null) {
      if (leases.size === 0) return false;
      sweepExpired();
      if (opts && typeof opts === 'object' && opts.excludeSamePlatformTask) {
        const plat = String(opts.excludeSamePlatformTask || '').trim();
        if (isBusyElsewhere(cid, email, plat)) return true;
        if (opts.maxContainerConcurrency != null) {
          const limit = clampMaxContainerConcurrency(opts.maxContainerConcurrency);
          if (getContainerTaskCount(cid, email, plat) >= limit) return true;
        }
        return false;
      }
      const id = String(cid || '').trim();
      if (id && byContainer.has(id)) return true;
      if (byEmail.size === 0) return false;
      const ek = normalizeEmailKey(email) || (id ? normalizeEmailKey(resolveEmailForContainer(id)) : '');
      if (ek && byEmail.has(ek)) return true;
      return false;
    }

    function getContainerLeaseKind(cid, email = '') {
      if (leases.size === 0) return '';
      sweepExpired();
      const id = String(cid || '').trim();
      if (id) {
        const kc = activeKindByCid.get(id);
        if (kc && kc.total > 0) return pickDominantKind(kc);
      }
      if (byEmail.size === 0) return '';
      const ek = normalizeEmailKey(email) || (id ? normalizeEmailKey(resolveEmailForContainer(id)) : '');
      if (ek) {
        const ekc = activeKindByEmail.get(ek);
        if (ekc && ekc.total > 0) return pickDominantKind(ekc);
      }
      return '';
    }

    function isContainerBusyForTask(cid, email = '') {
      if (leases.size === 0) return false;
      sweepExpired();
      const id = String(cid || '').trim();
      if (id) {
        const kc = activeKindByCid.get(id);
        if (kc && kc.task > 0) return true;
      }
      if (byEmail.size === 0) return false;
      const ek = normalizeEmailKey(email) || (id ? normalizeEmailKey(resolveEmailForContainer(id)) : '');
      if (ek) {
        const ekc = activeKindByEmail.get(ek);
        if (ekc && ekc.task > 0) return true;
      }
      return false;
    }

    function isProtectedTab(tabId) {
      if (!isValidTabId(tabId)) return false;
      if (leases.size > 0) sweepExpired();
      const set = byTab.get(Number(tabId));
      return Boolean(set && set.size > 0);
    }

    // ── 4. Fair Cross-Platform Pump Coordinator (DRR + Aging + Work-Conserving) ─
    function registerPlatform(adapter) {
      if (!adapter || typeof adapter !== 'object') throw new Error('Adapter object required');
      const id = String(adapter.id || '').trim();
      if (!id) throw new Error('Adapter id required');
      const state = {
        id,
        priority: Math.max(0.1, Number(adapter.priority) || 1),
        costWeight: Math.max(0.1, Number(adapter.costWeight) || 1),
        isEnabled: typeof adapter.isEnabled === 'function' ? adapter.isEnabled : () => true,
        hasPendingWork: typeof adapter.hasPendingWork === 'function' ? adapter.hasPendingWork : () => false,
        nextRetryAt: typeof adapter.nextRetryAt === 'function' ? adapter.nextRetryAt : () => 0,
        pickCandidate: typeof adapter.pickCandidate === 'function' ? adapter.pickCandidate : null,
        execute: typeof adapter.execute === 'function' ? adapter.execute : null,
        onWake: typeof adapter.onWake === 'function' ? adapter.onWake : null,
        deficit: 0,
        pendingSince: 0,
        launchedCount: 0,
        lastLaunchedAt: 0
      };
      platforms.set(id, state);
      return () => unregisterPlatform(id);
    }

    function unregisterPlatform(id) {
      const key = String(id || '').trim();
      if (!key) return false;
      return platforms.delete(key);
    }

    function clearRearmTimer() {
      if (rearmTimer) {
        clearTimeout(rearmTimer);
        rearmTimer = null;
      }
    }

    function scheduleRearm(delayMs) {
      if (destroyed) return;
      if (!Number.isFinite(delayMs) || delayMs <= 0) return;
      clearRearmTimer();
      const wait = Math.max(10, Math.ceil(delayMs));
      rearmTimer = unrefTimer(setTimeout(() => {
        rearmTimer = null;
        dispatchFairWake('rearm_timer');
      }, wait));
    }

    function safeEval(fn, fallback) {
      try { return fn(); } catch (_) { return fallback; }
    }

    function tryLaunchForPlatform(p, now) {
      if (!p.pickCandidate || !p.execute) {
        if (p.onWake) {
          safeEval(() => p.onWake('pump'), undefined);
        }
        return { outcome: 'skipped' };
      }

      const canUseContainer = (cid, email = '', maxCC = 1) => {
        if (maxCC > 1) {
          if (isContainerBusy(cid, email, { excludeSamePlatformTask: p.id, maxContainerConcurrency: maxCC })) return false;
        } else if (isContainerBusy(cid, email)) {
          return false;
        }
        const ek = normalizeEmailKey(email) || (cid ? normalizeEmailKey(resolveEmailForContainer(cid)) : '');
        if (checkLegacyBusyElsewhere(cid, ek, p.id)) return false;
        return true;
      };

      const candidate = safeEval(() => p.pickCandidate(canUseContainer), null);
      if (!candidate || typeof candidate !== 'object') {
        return { outcome: 'skipped' };
      }

      const acq = tryAcquire({
        platformId: p.id,
        containerId: candidate.containerId,
        emailKey: candidate.emailKey || candidate.email,
        taskId: candidate.taskId,
        kind: candidate.kind || 'task',
        maxContainerConcurrency: candidate.maxContainerConcurrency,
        ttlMs: candidate.ttlMs,
        bypassStagger: candidate.bypassStagger,
        tabId: candidate.tabId,
        releaseOnTabClose: candidate.releaseOnTabClose,
        onExpire: candidate.onExpire,
        meta: candidate.meta
      });

      if (!acq.ok) {
        if (acq.reason === 'global_cap' || acq.reason === 'stagger_gate' || acq.reason === 'breaker_open') {
          return { outcome: 'stop', reason: acq.reason, retryAfterMs: acq.retryAfterMs || 0 };
        }
        return { outcome: 'skipped', reason: acq.reason };
      }

      p.deficit = Math.max(0, p.deficit - p.costWeight);
      p.launchedCount += 1;
      p.lastLaunchedAt = now;
      p.pendingSince = 0;

      const lease = acq.lease;
      try {
        const ret = p.execute(candidate, lease);
        Promise.resolve(ret)
          .catch(err => {
            safeLog('execute_error', { platformId: p.id, taskId: lease.taskId, error: String((err && err.message) || err) });
          })
          .finally(() => {
            release(lease.leaseId);
          });
      } catch (err) {
        safeLog('execute_sync_error', { platformId: p.id, taskId: lease.taskId, error: String((err && err.message) || err) });
        release(lease.leaseId);
      }

      return { outcome: 'launched', lease };
    }

    function pumpNow(reason = 'manual') {
      if (destroyed) return 0;
      if (pumping) {
        pumpAgain = true;
        return 0;
      }
      pumping = true;
      let launchedTotal = 0;

      try {
        counters.pumps += 1;
        const now = getNow();
        sweepExpired(now);

        const allPlatforms = Array.from(platforms.values());
        const enabledPlatforms = [];
        for (const p of allPlatforms) {
          const enabled = Boolean(safeEval(() => p.isEnabled(), false));
          if (!enabled) {
            p.pendingSince = 0;
            p.deficit = 0;
            continue;
          }
          enabledPlatforms.push(p);
          const pending = Boolean(safeEval(() => p.hasPendingWork(), false));
          if (pending) {
            if (!p.pendingSince) p.pendingSince = now;
          } else {
            p.pendingSince = 0;
            p.deficit = 0;
          }
        }

        const breakerOpen = isBreakerOpen();
        const skipped = new Set();

        if (!breakerOpen && enabledPlatforms.length > 0) {
          let stopped = false;

          for (let round = 0; round < MAX_DRR_ROUNDS && !stopped; round += 1) {
            const cap = getCap();
            if (getGlobalBusyCount() >= cap) break;
            if (!canLaunchNow()) break;

            const activeList = [];
            for (const p of enabledPlatforms) {
              if (skipped.has(p.id)) continue;
              const pending = Boolean(safeEval(() => p.hasPendingWork(), false));
              if (pending) {
                if (!p.pendingSince) p.pendingSince = now;
                activeList.push(p);
              } else {
                p.pendingSince = 0;
                p.deficit = 0;
              }
            }
            if (activeList.length === 0) break;

            // 1. Aging promotion: any platform waiting >= 120s goes first
            let agedPlatform = null;
            for (const p of activeList) {
              if (p.pendingSince && (now - p.pendingSince >= AGING_THRESHOLD_MS)) {
                if (!agedPlatform || p.pendingSince < agedPlatform.pendingSince) {
                  agedPlatform = p;
                }
              }
            }
            if (agedPlatform) {
              agedPlatform.deficit = Math.max(agedPlatform.deficit, agedPlatform.costWeight);
              const res = tryLaunchForPlatform(agedPlatform, getNow());
              if (res.outcome === 'launched') {
                launchedTotal += 1;
                continue;
              } else if (res.outcome === 'stop') {
                stopped = true;
                break;
              } else {
                skipped.add(agedPlatform.id);
                continue;
              }
            }

            // 2. DRR step across enabledPlatforms starting at persistent rrCursor
            const len = enabledPlatforms.length;
            let progressed = false;
            for (let step = 0; step < len; step += 1) {
              const idx = (rrCursor + step) % len;
              const p = enabledPlatforms[idx];
              if (skipped.has(p.id)) continue;
              const pending = Boolean(safeEval(() => p.hasPendingWork(), false));
              if (!pending) {
                p.pendingSince = 0;
                p.deficit = 0;
                continue;
              }
              if (!p.pendingSince) p.pendingSince = now;

              p.deficit += p.priority;
              if (p.deficit < p.costWeight) {
                progressed = true;
                continue;
              }

              const res = tryLaunchForPlatform(p, getNow());
              rrCursor = (idx + 1) % len;
              if (res.outcome === 'launched') {
                launchedTotal += 1;
                progressed = true;
                if (getGlobalBusyCount() >= getCap() || !canLaunchNow()) {
                  stopped = true;
                }
                break;
              } else if (res.outcome === 'stop') {
                stopped = true;
                break;
              } else {
                skipped.add(p.id);
                progressed = true;
              }
            }

            if (!progressed) break;
          }
        }

        // 3. Self-rearm single timer to Math.min(msUntilNextLaunch, nearestRetryAt)
        const afterNow = getNow();
        let nextDelay = Infinity;

        let anyPendingUnblocked = false;
        for (const p of enabledPlatforms) {
          if (!skipped.has(p.id) && safeEval(() => p.hasPendingWork(), false)) {
            anyPendingUnblocked = true;
          }
          const retryAt = Number(safeEval(() => p.nextRetryAt(), 0));
          if (Number.isFinite(retryAt) && retryAt > afterNow) {
            nextDelay = Math.min(nextDelay, retryAt - afterNow);
          }
        }

        if (anyPendingUnblocked && !isBreakerOpen() && getGlobalBusyCount() < getCap()) {
          const staggerWait = msUntilNextLaunch();
          if (staggerWait > 0) {
            nextDelay = Math.min(nextDelay, staggerWait);
          }
        }

        if (Number.isFinite(nextDelay) && nextDelay < Infinity) {
          scheduleRearm(nextDelay);
        } else {
          clearRearmTimer();
        }
      } finally {
        pumping = false;
        if (pumpAgain) {
          pumpAgain = false;
          requestPump('reentrant');
        }
      }

      return launchedTotal;
    }

    function requestPump(reason = 'request') {
      if (destroyed) return;
      if (pumpScheduled) return;
      pumpScheduled = true;
      Promise.resolve().then(() => {
        pumpScheduled = false;
        if (!destroyed) pumpNow(reason);
      });
    }

    // ── 5. Legacy Compatibility Bridge (Deduplicated & Fair Wake) ──────────────
    function registerBusyCounter(id, fn) {
      if (!id || typeof fn !== 'function') return () => {};
      const key = String(id);
      busyCounters.set(key, fn);
      return () => {
        if (busyCounters.get(key) === fn) busyCounters.delete(key);
      };
    }

    function registerWake(idOrFn, maybeFn) {
      let key;
      let fn;
      if (typeof idOrFn === 'function' && maybeFn === undefined) {
        fn = idOrFn;
        // Deduplicate identical anonymous callback references
        const existingKey = wakeKeyByFn.get(fn);
        if (existingKey && wakeListeners.get(existingKey) === fn) {
          return () => {
            if (wakeListeners.get(existingKey) === fn) {
              wakeListeners.delete(existingKey);
              wakeKeyByFn.delete(fn);
            }
          };
        }
        wakeSeq += 1;
        key = `_wake_${wakeSeq}`;
      } else {
        key = String(idOrFn || '').trim();
        fn = maybeFn;
      }
      if (!key || typeof fn !== 'function') return () => {};
      const prevFn = wakeListeners.get(key);
      if (prevFn && wakeKeyByFn.get(prevFn) === key) {
        wakeKeyByFn.delete(prevFn);
      }
      wakeListeners.set(key, fn);
      wakeKeyByFn.set(fn, key);
      return () => {
        if (wakeListeners.get(key) === fn) {
          wakeListeners.delete(key);
          if (wakeKeyByFn.get(fn) === key) wakeKeyByFn.delete(fn);
        }
      };
    }

    function wakeAll() {
      if (destroyed) return;
      if (wakeListeners.size === 0) {
        requestPump('wake');
        return;
      }
      if (wakeTimer) return;
      wakeTimer = unrefTimer(setTimeout(() => {
        wakeTimer = null;
        if (destroyed) return;
        const list = [];
        if (platforms.size > 0) {
          list.push(() => {
            pumpNow('wake');
            for (const p of platforms.values()) {
              // Avoid double-waking platforms that also registered a wakeListener under the same id
              if (p.onWake && !wakeListeners.has(p.id) && safeEval(() => p.isEnabled(), false)) {
                try { p.onWake('wake'); } catch (_) {}
              }
            }
          });
        }
        for (const fn of wakeListeners.values()) {
          list.push(fn);
        }
        if (list.length === 0) return;
        const start = fairWakeCursor % list.length;
        fairWakeCursor = (fairWakeCursor + 1) % list.length;
        for (let i = 0; i < list.length; i += 1) {
          try { list[(start + i) % list.length](); } catch (_) {}
        }
      }, WAKE_DEBOUNCE_MS));
    }

    function canLaunchNow() {
      if (isBypassStagger()) return true;
      return getNow() >= taskNextLaunchAt;
    }

    function msUntilNextLaunch() {
      if (isBypassStagger()) return 0;
      return Math.max(0, taskNextLaunchAt - getNow());
    }

    function markLaunched(platformId = '') {
      const now = getNow();
      if (!isBypassStagger()) {
        const gap = Math.max(0, Number(cfgRollLaunchGapMs(getCap())) || 0);
        taskNextLaunchAt = Math.max(taskNextLaunchAt, now) + gap;
        lastLaunchGapMs = gap;
      } else {
        lastLaunchGapMs = 0;
      }
      lastLaunchAt = now;
      lastLaunchPlatform = String(platformId || '');
    }

    // ── Diagnostics & Reset ────────────────────────────────────────────────────
    function getDiagnostics() {
      const now = getNow();
      sweepExpired(now);
      const counts = getActiveLeaseCounts();
      const legacyBusy = getLegacyBusyCount();

      const platformDiag = {};
      for (const [pid, p] of platforms.entries()) {
        const activeSet = byPlatform.get(pid);
        platformDiag[pid] = {
          registered: true,
          activeCount: activeSet ? activeSet.size : 0,
          priority: p.priority,
          costWeight: p.costWeight,
          deficit: p.deficit,
          pendingSince: p.pendingSince,
          launchedCount: p.launchedCount,
          lastLaunchedAt: p.lastLaunchedAt
        };
      }
      for (const [pid, set] of byPlatform.entries()) {
        if (!platformDiag[pid]) {
          platformDiag[pid] = {
            registered: false,
            activeCount: set.size,
            priority: null,
            costWeight: null,
            deficit: 0,
            pendingSince: 0,
            launchedCount: 0,
            lastLaunchedAt: 0
          };
        }
      }

      const containerDiag = {};
      for (const [cid, set] of byContainer.entries()) {
        containerDiag[cid] = set.size === 1 ? set.values().next().value : Array.from(set);
      }

      const emailDiag = {};
      for (const [ek, set] of byEmail.entries()) {
        emailDiag[ek] = set.size === 1 ? set.values().next().value : Array.from(set);
      }

      return {
        now,
        cap: getCap(),
        globalBusyCount: counts.task + legacyBusy,
        activeLeaseCount: leases.size,
        activeTaskCount: counts.task,
        activeTaskAndLoginCount: counts.taskAndLogin,
        activePollCount: counts.poll,
        activeKeepaliveCount: counts.keepalive,
        loginActive: counts.login,
        loginCap: getLoginCap(),
        loginNextLaunchAt,
        checkActive: counts.check,
        checkCap: getCheckCap(),
        checkNextLaunchAt,
        legacyBusyCount: legacyBusy,
        breakerOpen: isBreakerOpen(),
        epoch,
        stagger: {
          bypassed: isBypassStagger(),
          nextLaunchAt: taskNextLaunchAt,
          taskNextLaunchAt,
          loginNextLaunchAt,
          checkNextLaunchAt,
          msUntilNextLaunch: msUntilNextLaunch(),
          lastLaunchAt,
          lastLaunchGapMs,
          lastLaunchPlatform
        },
        waiters: {
          task: waitersByKind.task.length,
          login: waitersByKind.login.length,
          check: waitersByKind.check.length,
          keepalive: waitersByKind.keepalive.length,
          container: containerWaiters.length,
          stagger: staggerWaiters.size
        },
        wakeListenerCount: wakeListeners.size,
        leases: Array.from(leases.values()).map(summarizeLease),
        byPlatform: platformDiag,
        byContainer: containerDiag,
        byEmail: emailDiag,
        counters: {
          acquired: counters.acquired,
          released: counters.released,
          releasedOnTabClose: counters.releasedOnTabClose,
          expiredZombies: counters.expiredZombies,
          pumps: counters.pumps,
          rejected: { ...counters.rejected }
        }
      };
    }

    function destroy() {
      destroyed = true;
      notifyAllWaiters('destroyed');
      for (const stopHb of Array.from(activeHeartbeats)) {
        try { stopHb(); } catch (_) {}
      }
      activeHeartbeats.clear();
      if (watchdogTimer) {
        clearInterval(watchdogTimer);
        watchdogTimer = null;
      }
      clearRearmTimer();
      if (wakeTimer) {
        clearTimeout(wakeTimer);
        wakeTimer = null;
      }
      if (attachedTabsOnRemoved && typeof attachedTabsOnRemoved.removeListener === 'function') {
        try { attachedTabsOnRemoved.removeListener(handleTabRemoved); } catch (_) {}
      }
      attachedTabsOnRemoved = null;
      leases.clear();
      byContainer.clear();
      byEmail.clear();
      byPlatform.clear();
      byTab.clear();
      activeKindByCid.clear();
      activeKindByEmail.clear();
      activePlatformByCid.clear();
      activePlatformByEmail.clear();
      activeCounts.task = 0;
      activeCounts.login = 0;
      activeCounts.check = 0;
      activeCounts.poll = 0;
      activeCounts.keepalive = 0;
      minExpiresAt = Infinity;
      platforms.clear();
      busyCounters.clear();
      wakeListeners.clear();
      wakeKeyByFn.clear();
      fairWakeCursor = 0;
    }

    const scheduler = {
      DEFAULT_TTLS,
      AGING_THRESHOLD_MS,
      WATCHDOG_INTERVAL_MS,
      configure,
      tryAcquire,
      acquire,
      wakeWaiters,
      notifyPause,
      startHeartbeat,
      renew,
      release,
      attachTab,
      isLeaseValid,
      isContainerBusy,
      getContainerLeaseKind,
      isContainerBusyForTask,
      getContainerTaskCount,
      isBusyElsewhere,
      isProtectedTab,
      sweepExpired,
      registerPlatform,
      unregisterPlatform,
      requestPump,
      pumpNow,
      registerBusyCounter,
      registerWake,
      wakeAll,
      canLaunchNow,
      msUntilNextLaunch,
      markLaunched,
      getActiveTaskCount,
      getGlobalBusyCount,
      getDiagnostics,
      withTabActiveGuard: tabActiveGuard.withTabActiveGuard,
      tabActiveGuard,
      destroy
    };

    configure(initialOpts);
    syncTabListener();

    return scheduler;
  }

  const defaultScheduler = createGlobalScheduler({ tabActiveGuard: defaultTabActiveGuard });
  return {
    createGlobalScheduler,
    defaultScheduler,
    createTabActiveGuard,
    defaultTabActiveGuard
  };
});
