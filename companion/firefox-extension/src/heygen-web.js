/* HeyGen (https://app.heygen.com/) Free-Account Web Engine (3 Monthly Videos)
 *
 * Scope & Compliance:
 * - 100% focused on Free accounts (3 monthly videos); zero paid/OAuth v3 code.
 * - Operates strictly inside the user's logged-in Firefox container session.
 * - Rejects missing portrait image or audio immediately (never uses stock avatars or TTS).
 * - Enforces <= 60.05s audio duration, pre-flight quota check, and pure REST upload/submit/poll.
 */
(root => {
  'use strict';

  const HEYGEN_APP_ORIGIN = 'https://app.heygen.com';
  const HEYGEN_API_ORIGIN = 'https://api2.heygen.com';
  const HEYGEN_HOME_URL = 'https://app.heygen.com/home';
  const HEYGEN_LOGIN_URL = 'https://app.heygen.com/login';
  const HEYGEN_GOOGLE_OAUTH_START_URL = 'https://api2.heygen.com/v1/pacific/google/oauth_start?origin=https%3A%2F%2Fauth.heygen.com&redirect=%2Fhome';
  const HEYGEN_STUDIO_URL = 'https://app.heygen.com/apps/studio';
  const HEYGEN_PROJECTS_URL = 'https://app.heygen.com/projects';
  const HEYGEN_AVATAR_HUB_URL = 'https://app.heygen.com/avatars/create/avatar-hub';
  const AUTO_POOL_GROUP_NAME = 'BAM_AutoPool';
  const MAX_AUDIO_DURATION_SEC = 60.05;
  const POLL_TIMEOUT_MS = 15 * 60 * 1000;

  // ---- Exported Trilingual Regexes (zh-CN | zh-TW | en) ----
  const HEYGEN_PAYWALL_RE = /(?:本月的免费视频已用完|本月的免費影片已用完|本月的免費視頻已用完|本月免费视频额度已用完|本月免費影片額度已用完|免费视频已用完|免費影片已用完|used\s+all\s+(?:of\s+)?your\s+free\s+videos|free\s+videos?\s+(?:used\s+up|exhausted|limit\s+reached)|monthly\s+free\s+video\s+limit|upgrade\s+to\s+(?:create|generate)\s+more\s+videos)/i;
  const HEYGEN_MODE_STANDARD_RE = /(?:^|[\s(（【\[])(?:标准|標準|标准版|標準版|standard)(?:$|[\s)）】\]])/i;
  const HEYGEN_EXPRESSIVE_RE = /(?:更富表现力的动作|更富表現力的動作|更有表现力的动作|更有表現力的動作|更富表现力动作|more\s+expressive\s+motion|expressive\s+motion)/i;

  // ---- Internal Trilingual UI & Navigation Regexes ----
  const HEYGEN_APP_URL_RE = /^https:\/\/app\.heygen\.com(\/|$)/i;
  const HEYGEN_DOMAIN_URL_RE = /^https:\/\/([a-z0-9-]+\.)?heygen\.(com|ai)(\/|$)/i;
  const HEYGEN_AUTH_URL_RE = /(?:\/login\b|\/signin\b|\/sign-in\b|\/auth\b|accounts\.google\.com|auth\.heygen\.com)/i;
  const HEYGEN_ONBOARDING_URL_RE = /\/onboarding(?:\/|\?|$)/i;
  const HEYGEN_CAPTCHA_RE = /(?:verify\s+you\s+are\s+human|captcha|turnstile|人机验证|人機驗證|驗證你是人類|验证你是人类)/i;
  const HEYGEN_OTP_RE = /(?:verification\s+code|enter\s+(?:the\s+)?6[- ]?digit|one[- ]?time\s+(?:code|passcode)|check\s+your\s+email.*code|邮箱验证码|郵箱驗證碼|验证码|驗證碼|6\s*位(?:数)?(?:验证|驗證)码)/i;
  const HEYGEN_LOGGED_IN_URL_RE = /^https:\/\/app\.heygen\.com\/(?!login\b|signin\b|sign-in\b|auth\b)/i;

  const HEYGEN_LOCALE_KEYS = [
    'i18nextLng',
    'heygen_lang',
    'heygen_locale',
    'locale',
    'language',
    'NEXT_LOCALE'
  ];

  // ---- Pure Helpers (exported for unit testing) ----
  function nextUtcMonthStartMs(ts = Date.now()) {
    const n = Number(ts);
    const d = new Date(Number.isFinite(n) ? n : Date.now());
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 0, 0, 0);
  }

  function unwrapApiData(res) {
    if (!res || typeof res !== 'object') return {};
    if (res.data && typeof res.data === 'object' && !Array.isArray(res.data)) {
      return res.data;
    }
    return res;
  }

  function toFiniteNumber(val) {
    if (val === null || val === undefined || val === '') return NaN;
    const n = Number(val);
    return Number.isFinite(n) ? n : NaN;
  }

  function computeHeyGenQuota(inputs = {}, nowMs = Date.now()) {
    const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    const account = unwrapApiData(inputs.account);
    const limits = unwrapApiData(inputs.limits);
    const monthlyCount = unwrapApiData(inputs.monthlyCount);
    const subscription = unwrapApiData(inputs.subscription);
    const reset = unwrapApiData(inputs.reset);

    const rawRemain = toFiniteNumber(limits.remain);
    const quotaRemaining = Number.isFinite(rawRemain) ? Math.max(0, rawRemain) : 0;

    const rawLimit = toFiniteNumber(monthlyCount.limit);
    const quotaLimit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 3;

    const rawCount = toFiniteNumber(monthlyCount.count);
    const quotaUsed = Number.isFinite(rawCount)
      ? Math.max(0, rawCount)
      : Math.max(0, quotaLimit - quotaRemaining);

    const isExhausted = Boolean(limits.is_hit_monthly_limit || quotaRemaining <= 0);

    const rawResetTs = toFiniteNumber(reset.reset_ts);
    const resetMs = Number.isFinite(rawResetTs) && rawResetTs > 0
      ? (rawResetTs > 1e12 ? rawResetTs : rawResetTs * 1000)
      : 0;
    const quotaResetAt = resetMs > now ? resetMs : nextUtcMonthStartMs(now);

    let photoAvatarSlotsRemain = null;
    const entitlements = Array.isArray(subscription.entitlements) ? subscription.entitlements : [];
    const slotEnt = entitlements.find(e => e && e.name === 'photo_avatar_slots');
    if (slotEnt) {
      const candidates = [slotEnt.remain, slotEnt.remaining, slotEnt.available];
      for (const c of candidates) {
        const n = toFiniteNumber(c);
        if (Number.isFinite(n)) {
          photoAvatarSlotsRemain = Math.max(0, n);
          break;
        }
      }
      if (photoAvatarSlotsRemain === null) {
        const lim = toFiniteNumber(slotEnt.limit ?? slotEnt.quota);
        const used = toFiniteNumber(slotEnt.used);
        if (Number.isFinite(lim) && Number.isFinite(used)) {
          photoAvatarSlotsRemain = Math.max(0, lim - used);
        } else {
          const val = toFiniteNumber(slotEnt.value);
          if (Number.isFinite(val)) photoAvatarSlotsRemain = Math.max(0, val);
        }
      }
    }

    const surveys = account.user?.viewed_onboarding_surveys;
    const needsOnboarding = Boolean(Array.isArray(surveys) && surveys.length === 0);
    const quotaMonth = new Date(now).toISOString().slice(0, 7);

    return {
      quotaRemaining,
      quotaLimit,
      quotaUsed,
      isExhausted,
      quotaResetAt,
      quotaMonth,
      photoAvatarSlotsRemain,
      needsOnboarding,
      quotaSource: 'api'
    };
  }

  function resolveHeyGenApiUrl(url) {
    const s = String(url || '').trim();
    if (!s) return HEYGEN_API_ORIGIN;
    if (/^https?:\/\//i.test(s)) return s;
    return `${HEYGEN_API_ORIGIN}${s.startsWith('/') ? '' : '/'}${s}`;
  }

  function pollIntervalForElapsedMs(elapsedMs) {
    if (elapsedMs < 60 * 1000) return 6000;
    if (elapsedMs < 5 * 60 * 1000) return 10000;
    return 15000;
  }

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
  }

  // ---- Page-compartment Locale Unifier & Visibility Shield (Zero DeadObject) ----
  const LOCALE_AND_VIS_SHIELD_CODE = `(() => {
    try {
      const keys = ${JSON.stringify(HEYGEN_LOCALE_KEYS)};
      try {
        for (const k of keys) {
          const cur = window.localStorage && window.localStorage.getItem(k);
          if (!cur || !/^zh(?:-cn)?$/i.test(String(cur).trim())) {
            window.localStorage.setItem(k, 'zh-CN');
          }
        }
      } catch (_) {}
      try {
        if (!/(?:^|;\\s*)NEXT_LOCALE=zh-CN(?:;|$)/i.test(document.cookie || '')) {
          document.cookie = 'NEXT_LOCALE=zh-CN; path=/; domain=.heygen.com; SameSite=Lax';
        }
      } catch (_) {}
      const w = (typeof window.wrappedJSObject === 'object' && window.wrappedJSObject) ? window.wrappedJSObject : null;
      if (w && w.Object && w.String && w.Boolean && w.Function) {
        const DocProto = w.Document && w.Document.prototype;
        if (DocProto) {
          const dVis = new w.Object();
          dVis.configurable = true;
          dVis.enumerable = true;
          dVis.get = w.String.bind(null, 'visible');
          w.Object.defineProperty(DocProto, 'visibilityState', dVis);

          const dHid = new w.Object();
          dHid.configurable = true;
          dHid.enumerable = true;
          dHid.get = w.Boolean.bind(null, false);
          w.Object.defineProperty(DocProto, 'hidden', dHid);
        }
        if (!w.__bamHgVisListener && w.Event && w.Event.prototype && w.Event.prototype.stopImmediatePropagation) {
          const stopEvt = w.Function.prototype.call.bind(w.Event.prototype.stopImmediatePropagation);
          w.document.addEventListener('visibilitychange', stopEvt, true);
          w.__bamHgVisListener = true;
        }
      }
      return true;
    } catch (_) {
      return false;
    }
  })();`;

  function createHeyGenWeb(api, deps = {}) {
    const log = (lvl, msg, extra) => {
      try { deps.log?.(lvl, 'HeyGen | ' + msg, extra); } catch (_) {}
    };

    const activeWorkerTabs = new Set();
    const pendingTempTabByContainer = new Map();
    let contentScriptRegPromise = null;
    let reqSeq = 0;

    function ensureContentScript() {
      if (contentScriptRegPromise) return contentScriptRegPromise;
      if (api?.contentScripts?.register) {
        contentScriptRegPromise = api.contentScripts.register({
          matches: ['https://app.heygen.com/*', 'https://auth.heygen.com/*'],
          runAt: 'document_start',
          allFrames: false,
          js: [{ code: LOCALE_AND_VIS_SHIELD_CODE }]
        }).catch(() => null);
      } else {
        contentScriptRegPromise = Promise.resolve(null);
      }
      return contentScriptRegPromise;
    }
    void ensureContentScript();

    let heygenBridgeSecret = '';
    async function setHeyGenTabActive(tabId, active, ttlMs = 180000) {
      if (!tabId) return false;
      try {
        if (root.BAMFlowLogin?.setTabActiveState) {
          return !!(await root.BAMFlowLogin.setTabActiveState(api, tabId, active, ttlMs).catch(() => false));
        }
        const aiBase = root.BAM_AI_ORIGIN || root.BAMBuildChannel?.aiBase || 'http://127.0.0.1:19774';
        const extOrig = api?.runtime?.getURL ? String(api.runtime.getURL('')).replace(/\/+$/, '') : '';
        if (typeof fetch !== 'function' || !extOrig) return false;
        if (!heygenBridgeSecret) {
          const br = await fetch(`${aiBase}/internal/bootstrap?ext=${encodeURIComponent(extOrig)}`, {
            method: 'GET',
            headers: { 'X-BAM-Ext': '1' }
          }).catch(() => null);
          const bj = br ? await br.json().catch(() => null) : null;
          if (bj?.ok && bj.bridgeSecret) heygenBridgeSecret = bj.bridgeSecret;
        }
        const headers = { 'Content-Type': 'application/json', 'X-BAM-Ext': '1' };
        if (heygenBridgeSecret) headers['X-BAM-Bridge'] = heygenBridgeSecret;
        const r = await fetch(`${aiBase}/internal/tab-active-state?ext=${encodeURIComponent(extOrig)}`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ tabId, active: !!active, ...(active && ttlMs > 0 ? { ttlMs } : {}) })
        }).catch(() => null);
        return !!r?.ok;
      } catch (_) {}
      return false;
    }

    async function withHeyGenTabActiveGuard(tabId, fn) {
      if (tabId == null) return await fn();
      const g = root.BAMTabActiveGuard;
      if (g && typeof g.withTabActiveGuard === 'function') {
        return await g.withTabActiveGuard(tabId, fn, { api, ttlMs: 180000, renewMs: 60000 });
      }
      if (root.BAMFlowLogin?.withTabActiveGuard) {
        return await root.BAMFlowLogin.withTabActiveGuard(api, tabId, fn);
      }
      let held = false;
      let renewTimer = null;
      try {
        held = await setHeyGenTabActive(tabId, true, 180000);
        if (held) {
          renewTimer = setInterval(() => {
            setHeyGenTabActive(tabId, true, 180000).catch(() => {});
          }, 60000);
          if (renewTimer && typeof renewTimer.unref === 'function') renewTimer.unref();
        }
        return await fn();
      } finally {
        if (renewTimer) { clearInterval(renewTimer); renewTimer = null; }
        if (held) {
          held = false;
          await setHeyGenTabActive(tabId, false, 0).catch(() => {});
        }
      }
    }

    async function execTab(tabId, code, timeoutMs = 20000) {
      if (!api?.tabs?.executeScript) return null;
      let timer = null;
      const run = (async () => {
        const res = await api.tabs.executeScript(tabId, { code, frameId: 0 });
        return Array.isArray(res) ? res[0] : res;
      })();
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(Error(`executeScript timeout (${timeoutMs}ms)`), { code: 'exec_timeout' })), timeoutMs);
        if (timer && typeof timer.unref === 'function') timer.unref();
      });
      try {
        return await Promise.race([run, timeout]);
      } finally {
        if (timer) clearTimeout(timer);
        run.catch(() => {});
      }
    }

    async function findExistingHeyGenTab(cookieStoreId) {
      if (!api?.tabs?.query) return null;
      const tabs = await api.tabs.query({ cookieStoreId }).catch(() => []);
      return tabs.find(t => t && !t.discarded && HEYGEN_APP_URL_RE.test(String(t.url || '')))
        || tabs.find(t => t && !t.discarded && HEYGEN_DOMAIN_URL_RE.test(String(t.url || '')))
        || null;
    }

    async function waitForTabComplete(tabId, timeoutMs = 30000, isCancelled = null) {
      const deadline = Date.now() + Math.max(2000, timeoutMs);
      while (Date.now() < deadline) {
        if (typeof isCancelled === 'function' && isCancelled()) {
          throw Object.assign(Error('任务已取消'), { code: 'cancelled', retryable: false });
        }
        const t = await api.tabs.get(tabId).catch(() => null);
        if (!t) throw Object.assign(Error('HeyGen 标签页被关闭'), { code: 'tab_closed', retryable: true });
        if (t.status === 'complete' && !/^about:blank$/i.test(String(t.url || ''))) {
          return t;
        }
        await sleep(300);
      }
      return await api.tabs.get(tabId).catch(() => null);
    }

    async function unifyHeyGenLanguage(tabId) {
      if (!tabId) return false;
      try {
        return Boolean(await execTab(tabId, LOCALE_AND_VIS_SHIELD_CODE, 8000));
      } catch (_) {
        return false;
      }
    }

    // ---- 1) Container Cookie Fetch Helper ----
    async function fetchInsideTab(tabId, fullUrl, opts = {}) {
      const method = String(opts.method || 'GET').toUpperCase();
      const headers = Object.assign({ Accept: 'application/json, text/plain, */*' }, opts.headers || {});
      const hasBody = opts.body !== undefined && opts.body !== null;
      let bodyStr = null;
      if (hasBody) {
        if (typeof opts.body === 'string') {
          bodyStr = opts.body;
        } else {
          bodyStr = JSON.stringify(opts.body);
          if (!Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) {
            headers['Content-Type'] = 'application/json';
          }
        }
      }
      const responseType = opts.responseType || 'json';
      const timeoutMs = Number(opts.timeoutMs) || 25000;
      const payloadJson = JSON.stringify({ url: fullUrl, method, headers, body: bodyStr, responseType, timeoutMs });

      const code = `(async () => {
        const cfg = ${payloadJson};
        const W = (typeof window.wrappedJSObject === 'object' && window.wrappedJSObject) ? window.wrappedJSObject : null;
        const AC = (W && typeof W.AbortController === 'function') ? W.AbortController : (typeof AbortController === 'function' ? AbortController : null);
        const ctrl = AC ? new AC() : null;
        const abortTimer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, Math.max(1000, Number(cfg.timeoutMs) || 25000)) : null;
        try {
          const init = {
            method: cfg.method,
            headers: cfg.headers,
            credentials: 'include'
          };
          if (cfg.body !== null) init.body = cfg.body;
          if (ctrl && ctrl.signal) init.signal = ctrl.signal;
          let res;
          if (W && typeof cloneInto === 'function' && typeof W.fetch === 'function') {
            res = await W.fetch(cfg.url, cloneInto(init, W));
          } else {
            res = await fetch(cfg.url, init);
          }
          const contentType = String(res.headers && res.headers.get ? (res.headers.get('content-type') || '') : '');
          if (cfg.responseType === 'bytes' || cfg.responseType === 'base64') {
            const buf = await res.arrayBuffer();
            const u8 = new Uint8Array(buf);
            let bin = '';
            const chunk = 0x8000;
            for (let i = 0; i < u8.length; i += chunk) {
              bin += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
            }
            return { ok: res.ok, status: res.status, contentType, base64: btoa(bin), sizeBytes: u8.byteLength };
          }
          const text = await res.text().catch(() => '');
          let json = null;
          try { json = text ? JSON.parse(text) : null; } catch (_) {}
          return { ok: res.ok, status: res.status, contentType, text, json };
        } catch (err) {
          return { ok: false, status: 0, error: String(err && err.message || err) };
        } finally {
          if (abortTimer) clearTimeout(abortTimer);
        }
      })();`;

      const out = await execTab(tabId, code, Number(opts.timeoutMs) || 25000);
      if (!out) return { ok: false, status: 0, error: 'tab_fetch_empty', json: null, text: '' };
      return decorateFetchResult(out, responseType);
    }

    async function fetchViaContainerCookies(cookieStoreId, fullUrl, opts = {}) {
      if (typeof fetch !== 'function' || !api?.cookies?.getAll || !api?.webRequest?.onBeforeSendHeaders) {
        return null;
      }
      const cookies = await api.cookies.getAll({ storeId: cookieStoreId, url: fullUrl }).catch(() => null);
      if (!Array.isArray(cookies) || cookies.length === 0) return null;

      const cookieHeader = cookies.map(c => `${c.name}=${c.value}`).join('; ');
      const token = `hg_${Date.now()}_${++reqSeq}_${Math.random().toString(36).slice(2, 8)}`;
      const method = String(opts.method || 'GET').toUpperCase();
      const headers = Object.assign({
        Accept: 'application/json, text/plain, */*',
        'X-BAM-HG-Token': token
      }, opts.headers || {});
      let body;
      if (opts.body !== undefined && opts.body !== null) {
        if (typeof opts.body === 'string') {
          body = opts.body;
        } else {
          body = JSON.stringify(opts.body);
          if (!Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) {
            headers['Content-Type'] = 'application/json';
          }
        }
      }

      const listener = details => {
        const hdrs = Array.isArray(details.requestHeaders) ? details.requestHeaders : [];
        const match = hdrs.some(h => h && h.name && h.name.toLowerCase() === 'x-bam-hg-token' && h.value === token);
        if (!match) return {};
        const filtered = hdrs.filter(h => {
          const ln = String(h?.name || '').toLowerCase();
          return ln !== 'x-bam-hg-token' && ln !== 'cookie' && ln !== 'origin' && ln !== 'referer';
        });
        filtered.push({ name: 'Cookie', value: cookieHeader });
        filtered.push({ name: 'Origin', value: HEYGEN_APP_ORIGIN });
        filtered.push({ name: 'Referer', value: `${HEYGEN_APP_ORIGIN}/` });
        return { requestHeaders: filtered };
      };

      const filterUrls = [fullUrl.split('#')[0]];
      api.webRequest.onBeforeSendHeaders.addListener(
        listener,
        { urls: filterUrls },
        ['blocking', 'requestHeaders']
      );

      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const timeoutMs = Number(opts.timeoutMs) || 20000;
      const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
      try {
        const res = await fetch(fullUrl, {
          method,
          headers,
          body,
          credentials: 'omit',
          ...(controller ? { signal: controller.signal } : {})
        });
        const contentType = String(res.headers?.get?.('content-type') || '');
        const responseType = opts.responseType || 'json';
        if (responseType === 'bytes' || responseType === 'base64') {
          const buf = await res.arrayBuffer();
          const bytes = new Uint8Array(buf);
          return decorateFetchResult({ ok: res.ok, status: res.status, contentType, bytes, sizeBytes: bytes.byteLength }, responseType);
        }
        const text = await res.text().catch(() => '');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch (_) {}
        return decorateFetchResult({ ok: res.ok, status: res.status, contentType, text, json }, responseType);
      } catch (err) {
        return { ok: false, status: 0, error: String(err && err.message || err), json: null, text: '' };
      } finally {
        if (timer) clearTimeout(timer);
        try { api.webRequest.onBeforeSendHeaders.removeListener(listener); } catch (_) {}
      }
    }

    function decorateFetchResult(res, responseType) {
      const out = { ...res };
      if ((responseType === 'bytes') && !out.bytes && typeof out.base64 === 'string') {
        const bin = atob(out.base64);
        const u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        out.bytes = u8;
        out.sizeBytes = u8.byteLength;
      }
      const code = Number(out.json?.code);
      const msg = String(out.json?.message || out.json?.msg || out.error || '');
      out.authRequired = Boolean(
        out.status === 401
        || out.status === 403
        || code === 401
        || code === 40100
        || /unauth|not.?logged.?in|invalid.?token|login.?required/i.test(msg)
      );
      return out;
    }

    async function hasHeyGenSessionCookies(cookieStoreId) {
      if (!cookieStoreId) return false;
      if (!api?.cookies?.getAll) return null;
      const cookies = await api.cookies.getAll({ storeId: cookieStoreId, domain: 'heygen.com' }).catch(() => null);
      if (!Array.isArray(cookies)) return null;
      return cookies.some(c => c && String(c.value || '').trim().length > 0);
    }

    async function acquireSharedTempTab(cookieStoreId) {
      let entry = pendingTempTabByContainer.get(cookieStoreId);
      if (entry) {
        entry.refCount += 1;
        return entry;
      }
      entry = {
        refCount: 1,
        tab: null,
        authRedirected: false,
        promise: null
      };
      entry.promise = (async () => {
        await ensureContentScript();
        const tab = await api.tabs.create({ url: HEYGEN_PROJECTS_URL, cookieStoreId, active: false });
        entry.tab = tab;
        activeWorkerTabs.add(tab.id);
        await api.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
        const loaded = await waitForTabComplete(tab.id, 25000);
        if (loaded && HEYGEN_AUTH_URL_RE.test(String(loaded.url || ''))) {
          entry.authRedirected = true;
        }
        return entry;
      })();
      pendingTempTabByContainer.set(cookieStoreId, entry);
      return entry;
    }

    async function releaseSharedTempTab(cookieStoreId, entry, keepTab = false) {
      if (!entry) return;
      entry.refCount -= 1;
      if (entry.refCount > 0) return;
      if (pendingTempTabByContainer.get(cookieStoreId) === entry) {
        pendingTempTabByContainer.delete(cookieStoreId);
      }
      if (entry.tab && !keepTab) {
        activeWorkerTabs.delete(entry.tab.id);
        await api.tabs.remove(entry.tab.id).catch(() => {});
      }
    }

    async function heygenFetch(cookieStoreId, url, opts = {}) {
      const fullUrl = resolveHeyGenApiUrl(url);
      if (!cookieStoreId) {
        return { ok: false, status: 0, error: 'missing_cookieStoreId', authRequired: false, json: null, text: '' };
      }

      // 1) Explicit tabId or already-open container tab on app.heygen.com
      if (opts.tabId) {
        const tabRes = await fetchInsideTab(opts.tabId, fullUrl, opts).catch(() => null);
        if (tabRes && tabRes.status > 0) return tabRes;
      }

      const existingTab = !opts.preferCookieFetch ? await findExistingHeyGenTab(cookieStoreId) : null;
      if (existingTab && HEYGEN_APP_URL_RE.test(String(existingTab.url || ''))) {
        const tabRes = await fetchInsideTab(existingTab.id, fullUrl, opts).catch(() => null);
        if (tabRes && tabRes.status > 0) return tabRes;
      }

      // 2) Fast container-cookie background fetch (zero tab overhead, ~150-300ms)
      if (!opts.forceTab) {
        const cookieRes = await fetchViaContainerCookies(cookieStoreId, fullUrl, opts).catch(() => null);
        if (cookieRes && cookieRes.status > 0 && !cookieRes.authRequired) {
          return cookieRes;
        }
        if (cookieRes && (cookieRes.authRequired || opts.noTabFallback)) {
          return cookieRes;
        }
        if (opts.noTabFallback && cookieRes === null) {
          return { ok: false, status: 401, authRequired: true, error: 'no_heygen_cookies', json: null, text: '' };
        }
      }

      if (opts.noTabFallback) {
        return { ok: false, status: 401, authRequired: true, error: 'no_heygen_cookies', json: null, text: '' };
      }

      // 3) Fallback: single-flight temporary background container tab (at most 1 per cookieStoreId)
      if (!api?.tabs?.create) {
        return { ok: false, status: 0, error: 'no_transport_available', authRequired: false, json: null, text: '' };
      }
      let entry = null;
      try {
        entry = await acquireSharedTempTab(cookieStoreId);
        await entry.promise;
        if (entry.authRedirected || !entry.tab) {
          return { ok: false, status: 401, authRequired: true, error: 'redirected_to_login', json: null, text: '' };
        }
        return await fetchInsideTab(entry.tab.id, fullUrl, opts);
      } finally {
        await releaseSharedTempTab(cookieStoreId, entry, Boolean(opts.keepTab));
      }
    }

    // ---- 2) Dual-Endpoint Quota & Account Check (Zero-Tab Default + Sequential Probe) ----
    async function checkHeyGenAccount(cookieStoreId, opts = {}) {
      if (!cookieStoreId) {
        return { ok: false, loggedIn: false, status: 'auth_required', authRequired: true, error: '缺少账号容器 ID' };
      }
      const noTabFallback = opts.allowTabFallback ? false : true;
      const fetchOpts = {
        tabId: opts.tabId || null,
        timeoutMs: opts.timeoutMs || 15000,
        noTabFallback
      };

      // Fast zero-tab, zero-network guard when no explicit tabId is provided
      if (!fetchOpts.tabId) {
        const hasCookies = await hasHeyGenSessionCookies(cookieStoreId);
        if (hasCookies === false) {
          return {
            ok: false,
            loggedIn: false,
            status: 'auth_required',
            authRequired: true,
            error: 'HeyGen 未登录（无会话 Cookie）'
          };
        }
      }

      // Sequential probe: call account.get FIRST; stop immediately if unauthenticated
      const accountRes = await heygenFetch(cookieStoreId, '/v1/pacific/account.get?include_ff=true', fetchOpts);
      const accountData = unwrapApiData(accountRes?.json);
      const hasUser = Boolean(accountData && (accountData.user?.id || accountData.user?.email || accountData.user_id || accountData.email));

      if (accountRes?.authRequired) {
        return {
          ok: false,
          loggedIn: false,
          status: 'auth_required',
          authRequired: true,
          error: accountRes.error || 'HeyGen 未登录或会话已失效'
        };
      }
      if (!accountRes || (!accountRes.ok && !hasUser)) {
        const stCode = Number(accountRes?.status || 0);
        if (stCode === 0 || stCode >= 500 || /timeout|abort|network|failed to fetch/i.test(String(accountRes?.error || ''))) {
          return {
            ok: false,
            transient: true,
            code: 'network_error',
            status: stCode,
            error: (accountRes && accountRes.error) || 'HeyGen 网络超时或服务繁忙'
          };
        }
        return {
          ok: false,
          loggedIn: false,
          status: 'auth_required',
          authRequired: true,
          error: (accountRes && accountRes.error) || 'HeyGen 未登录或会话已失效'
        };
      }

      // Authenticated -> fetch remaining 4 endpoints in parallel with noTabFallback
      const [limitsRes, countRes, subRes, resetRes] = await Promise.all([
        heygenFetch(cookieStoreId, '/v1/avatar/video_generate/limits', fetchOpts),
        heygenFetch(cookieStoreId, '/v1/video_history/monthly_priority_video_count', fetchOpts),
        heygenFetch(cookieStoreId, '/v1/payment/subscription', fetchOpts),
        heygenFetch(cookieStoreId, '/v1/avatar_group/reset.get', fetchOpts).catch(() => ({ ok: false, status: 0, json: null }))
      ]);

      const quota = computeHeyGenQuota({
        account: accountRes.json,
        limits: limitsRes.json,
        monthlyCount: countRes.json,
        subscription: subRes.json,
        reset: resetRes?.json || null
      });

      const email = String(accountData.user?.email || accountData.email || '');
      const userId = String(accountData.user?.id || accountData.user_id || '');
      const username = String(accountData.user?.username || accountData.user?.name || '');

      return {
        ok: true,
        loggedIn: true,
        status: quota.isExhausted ? 'quota_exhausted' : 'ready',
        email,
        userId,
        username,
        ...quota,
        onboardingDone: !quota.needsOnboarding,
        raw: {
          account: accountRes.json,
          limits: limitsRes.json,
          monthlyCount: countRes.json,
          subscription: subRes.json,
          reset: resetRes?.json || null
        }
      };
    }

    // ---- 4) Auto-Skip Onboarding ----
    async function autoSkipHeyGenOnboarding(tabId, opts = {}) {
      if (!tabId || !api?.tabs?.get) return { ok: false, skipped: false };
      const maxSteps = Number(opts.maxSteps) || 18;
      for (let step = 0; step < maxSteps; step++) {
        const tab = await api.tabs.get(tabId).catch(() => null);
        if (!tab) return { ok: false, skipped: false, error: 'tab_closed' };
        const url = String(tab.url || '');
        if (!HEYGEN_ONBOARDING_URL_RE.test(url)) {
          return { ok: true, skipped: step > 0, url };
        }
        await unifyHeyGenLanguage(tabId);
        const res = await execTab(tabId, `(() => {
          try {
            const vis = el => {
              if (!el) return false;
              const cs = getComputedStyle(el);
              if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0;
            };
            const textOf = el => String(el.innerText || el.textContent || el.getAttribute?.('aria-label') || '').replace(/\\s+/g, ' ').trim();
            const clickEl = el => {
              try { el.scrollIntoView({ block: 'center' }); } catch (_) {}
              el.click();
              return true;
            };
            const clickables = [...document.querySelectorAll('button, [role="button"], a')].filter(el => !el.disabled && vis(el));

            // Step 3: Skip button if visible
            const skipBtn = clickables.find(el => /^(跳过|跳過|skip|skip for now|maybe later|暂不|暫不)$/i.test(textOf(el)) || /\\bskip\\b|跳过|跳過/i.test(textOf(el)));
            if (skipBtn) {
              clickEl(skipBtn);
              return { action: 'skip', text: textOf(skipBtn) };
            }

            // Step 1: Free plan ($0 / Free)
            const freeBtn = clickables.find(el => /(?:\\$0|\\bfree\\b|免费版|免費版|继续免费|免費繼續|start\\s+for\\s+free|continue\\s+(?:with\\s+)?free)/i.test(textOf(el)));
            if (freeBtn) {
              clickEl(freeBtn);
              return { action: 'free', text: textOf(freeBtn) };
            }
            const freeCard = [...document.querySelectorAll('[class*="card"], [class*="plan"], section, div')].find(el => {
              if (!vis(el)) return false;
              const t = textOf(el);
              return t.length < 180 && /\\$0|\\bfree\\b|免费/i.test(t) && el.querySelector('button, [role="button"]');
            });
            if (freeCard) {
              const b = freeCard.querySelector('button, [role="button"]');
              if (b && !b.disabled && vis(b)) {
                clickEl(b);
                return { action: 'free_card', text: textOf(b) };
              }
            }

            // Step 2: Select first survey option & submit
            const radio = [...document.querySelectorAll('[role="radio"], input[type="radio"], [role="option"], [data-testid*="option"], [class*="option"]')].find(el => vis(el));
            if (radio) {
              clickEl(radio);
            }
            const submitBtn = clickables.find(el => /(?:提交|继续|繼續|下一步|完成|开始使用|開始使用|submit|continue|next|finish|get\\s+started)/i.test(textOf(el)));
            if (submitBtn) {
              clickEl(submitBtn);
              return { action: 'survey_submit', text: textOf(submitBtn) };
            }

            return { action: 'none' };
          } catch (err) {
            return { action: 'error', error: String(err && err.message || err) };
          }
        })()`, 10000).catch(() => null);

        log('info', `onboarding step=${step} action=${res?.action || 'none'}`);
        await sleep(900);
      }

      // Fallback: navigate directly to /apps/studio
      await api.tabs.update(tabId, { url: HEYGEN_STUDIO_URL }).catch(() => {});
      const finalTab = await waitForTabComplete(tabId, 20000).catch(() => null);
      return { ok: true, skipped: true, url: String(finalTab?.url || HEYGEN_STUDIO_URL) };
    }

    // ---- Shared DOM Action Helpers inside Container Tab ----
    async function domClickByRegex(tabId, regexSrc, flags = 'i', opts = {}) {
      const cfg = JSON.stringify({
        regexSrc,
        flags,
        selector: opts.selector || 'button, [role="button"], [role="tab"], [role="menuitem"], [role="option"], a',
        exactFirst: opts.exactFirst !== false,
        excludeRegexSrc: opts.excludeRegexSrc || ''
      });
      return await execTab(tabId, `(() => {
        try {
          const cfg = ${cfg};
          const re = new RegExp(cfg.regexSrc, cfg.flags);
          const exRe = cfg.excludeRegexSrc ? new RegExp(cfg.excludeRegexSrc, 'i') : null;
          const vis = el => {
            if (!el) return false;
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          };
          const textOf = el => String(el.innerText || el.textContent || el.getAttribute?.('aria-label') || el.getAttribute?.('title') || '').replace(/\\s+/g, ' ').trim();
          const all = [...document.querySelectorAll(cfg.selector)].filter(el => !el.disabled && el.getAttribute?.('aria-disabled') !== 'true' && vis(el));
          const matched = all.filter(el => {
            const t = textOf(el);
            if (!t || !re.test(t)) return false;
            if (exRe && exRe.test(t)) return false;
            return true;
          });
          if (!matched.length) return { clicked: false };
          matched.sort((a, b) => textOf(a).length - textOf(b).length);
          const target = matched[0];
          try { target.scrollIntoView({ block: 'center' }); } catch (_) {}
          target.focus?.();
          target.click();
          return { clicked: true, text: textOf(target) };
        } catch (err) {
          return { clicked: false, error: String(err && err.message || err) };
        }
      })()`, 10000);
    }

    async function domWaitAndClick(tabId, regexSrc, timeoutMs = 15000, opts = {}, isCancelled = null) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (typeof isCancelled === 'function' && isCancelled()) {
          throw Object.assign(Error('任务已取消'), { code: 'cancelled', retryable: false });
        }
        const res = await domClickByRegex(tabId, regexSrc, opts.flags || 'i', opts).catch(() => null);
        if (res?.clicked) return res;
        await sleep(450);
      }
      log('warn', `domWaitAndClick timeout (${timeoutMs}ms) tab=${tabId} re=${String(regexSrc || '').slice(0, 60)}`);
      return { clicked: false };
    }

    async function domUploadFile(tabId, fileObj, acceptKind = 'image', timeoutMs = 15000, isCancelled = null) {
      const deadline = Date.now() + timeoutMs;
      const cfg = JSON.stringify({
        dataUrl: String(fileObj.dataUrl || ''),
        name: String(fileObj.name || (acceptKind === 'audio' ? 'audio.mp3' : 'portrait.png')),
        mime: String(fileObj.mime || (acceptKind === 'audio' ? 'audio/mpeg' : 'image/png')),
        acceptKind
      });

      while (Date.now() < deadline) {
        if (typeof isCancelled === 'function' && isCancelled()) {
          throw Object.assign(Error('任务已取消'), { code: 'cancelled', retryable: false });
        }
        const res = await execTab(tabId, `(() => {
          try {
            const cfg = ${cfg};
            const inputs = [...document.querySelectorAll('input[type="file"]')];
            if (!inputs.length) return { uploaded: false, reason: 'no_file_input' };
            const pick = inputs.find(inp => {
              const acc = String(inp.getAttribute('accept') || '').toLowerCase();
              if (cfg.acceptKind === 'audio') return /audio|mp3|wav|m4a|ogg/.test(acc);
              return /image|png|jpg|jpeg|webp/.test(acc);
            }) || inputs[inputs.length - 1];

            const parts = cfg.dataUrl.split(',');
            const header = parts[0] || '';
            const b64 = parts[1] || '';
            const m = header.match(/data:([^;]+);base64/i);
            const mime = cfg.mime || (m ? m[1] : 'application/octet-stream');
            const bin = atob(b64);

            const W = (typeof window.wrappedJSObject === 'object' && window.wrappedJSObject) ? window.wrappedJSObject : window;
            const U8Ctor = W.Uint8Array || Uint8Array;
            const u8 = new U8Ctor(bin.length);
            for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
            const FileCtor = W.File || File;
            const DTCtor = W.DataTransfer || DataTransfer;
            const fileParts = (typeof cloneInto === 'function' && W !== window) ? cloneInto([u8], W) : [u8];
            const fileOpts = (typeof cloneInto === 'function' && W !== window) ? cloneInto({ type: mime }, W) : { type: mime };
            const file = new FileCtor(fileParts, cfg.name, fileOpts);
            const dt = new DTCtor();
            dt.items.add(file);

            const target = pick.wrappedJSObject || pick;
            target.files = dt.files;
            target.dispatchEvent(new (W.Event || Event)('input', { bubbles: true }));
            target.dispatchEvent(new (W.Event || Event)('change', { bubbles: true }));
            return { uploaded: true, accept: pick.getAttribute('accept') || '', sizeBytes: bin.length };
          } catch (err) {
            return { uploaded: false, error: String(err && err.message || err) };
          }
        })()`, 20000).catch(err => ({ uploaded: false, error: String(err?.message || err) }));

        if (res?.uploaded) return res;
        await sleep(500);
      }
      throw Object.assign(Error(`未找到 ${acceptKind} 文件上传控件`), { code: 'upload_input_missing', retryable: true });
    }

    async function domFillTextInput(tabId, value, opts = {}) {
      const cfg = JSON.stringify({
        value: String(value || ''),
        placeholderRe: opts.placeholderRe || '',
        selector: opts.selector || '[role="dialog"] input[type="text"], [role="dialog"] input:not([type]), input[type="text"], input:not([type])'
      });
        const res = await execTab(tabId, `(() => {
        try {
          const cfg = ${cfg};
          const phRe = cfg.placeholderRe ? new RegExp(cfg.placeholderRe, 'i') : null;
          const vis = el => {
            if (!el) return false;
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden') return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          };
          const list = [...document.querySelectorAll(cfg.selector)].filter(el => !el.disabled && !el.readOnly && vis(el));
          const el = (phRe ? list.find(i => phRe.test(String(i.placeholder || i.getAttribute('aria-label') || ''))) : null) || list[0];
          if (!el) return { filled: false };
          const W = (typeof window.wrappedJSObject === 'object' && window.wrappedJSObject) ? window.wrappedJSObject : window;
          const target = el.wrappedJSObject || el;
          const proto = W.HTMLInputElement && W.HTMLInputElement.prototype;
          const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          target.focus();
          if (setter) setter.call(target, cfg.value);
          else target.value = cfg.value;
          target.dispatchEvent(new (W.Event || Event)('input', { bubbles: true }));
          target.dispatchEvent(new (W.Event || Event)('change', { bubbles: true }));
          return { filled: true, value: cfg.value };
        } catch (err) {
          return { filled: false, error: String(err && err.message || err) };
        }
      })()`, 8000);
      if (!res?.filled) {
        log('warn', `domFillTextInput failed tab=${tabId} sel=${String(opts.selector || '').slice(0, 50)} err=${res?.error || 'not_found'}`);
      }
      return res;
    }

    async function inspectPageState(tabId) {
      return await execTab(tabId, `(() => {
        try {
          const href = String(location.href || '');
          const text = String(document.body?.innerText || '').replace(/\\s+/g, ' ').trim();
          const dialogText = [...document.querySelectorAll('[role="dialog"], [aria-modal="true"], [class*="modal"]')]
            .map(el => String(el.innerText || '').replace(/\\s+/g, ' ').trim())
            .filter(Boolean)
            .join(' | ');
          const isTurnstileVisible = el => {
            if (!el) return false;
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0' || Number(cs.opacity) === 0) return false;
            const r = el.getBoundingClientRect();
            return r.width > 20 && r.height > 20;
          };
          const hasTurnstile = [...document.querySelectorAll('[id*="cf-turnstile"], iframe[src*="challenges.cloudflare.com"], .cf-turnstile')].some(isTurnstileVisible);
          return {
            url: href,
            textSample: text.slice(0, 1200),
            dialogText: dialogText.slice(0, 1200),
            paywallHit: ${HEYGEN_PAYWALL_RE.toString()}.test(dialogText || text),
            captchaHit: hasTurnstile || ${HEYGEN_CAPTCHA_RE.toString()}.test(text),
            authHit: ${HEYGEN_AUTH_URL_RE.toString()}.test(href),
            onboardingHit: ${HEYGEN_ONBOARDING_URL_RE.toString()}.test(href)
          };
        } catch (err) {
          return { error: String(err && err.message || err) };
        }
      })()`, 8000).catch(() => null);
    }

    // ---- Avatar Group & Look API Helpers ----
    function extractLookList(json) {
      const d = unwrapApiData(json);
      const arr = Array.isArray(d) ? d
        : Array.isArray(d.avatar_looks) ? d.avatar_looks
        : Array.isArray(d.avatar_list) ? d.avatar_list
        : Array.isArray(d.looks) ? d.looks
        : Array.isArray(d.items) ? d.items
        : Array.isArray(d.list) ? d.list
        : [];
      return arr.map(item => {
        const inner = (item && item.look && typeof item.look === 'object') ? item.look : item;
        return {
          id: String(inner?.id || inner?.look_id || inner?.avatar_id || inner?.character_id || '').trim(),
          name: String(inner?.name || item?.name || '').trim(),
          status: String(inner?.status || item?.status || '').toLowerCase(),
          isPrimary: Boolean(inner?.is_primary || inner?.is_default || item?.is_primary || item?.is_default),
          createdTs: Number(inner?.created_ts || inner?.created_at || item?.created_ts || item?.created_at || 0),
          raw: item
        };
      }).filter(x => x.id);
    }

    async function listGroupLooks(cookieStoreId, groupId, tabId = null) {
      if (!groupId) return [];
      const res = await heygenFetch(
        cookieStoreId,
        `/v2/avatar_group/look.list?group_id=${encodeURIComponent(groupId)}`,
        { tabId, timeoutMs: 15000 }
      ).catch(() => null);
      if (!res || !res.ok) return [];
      return extractLookList(res.json);
    }

    async function findAutoPoolGroup(cookieStoreId, tabId = null) {
      const endpoints = [
        '/v2/avatar_group.private.list?limit=50&page=1&display_type=LIST&look_limit=10',
        '/v1/avatar_group.private.list',
        '/v2/avatar_group/list?include_public=false',
        '/v1/avatar_group/list?include_public=false'
      ];
      for (const ep of endpoints) {
        const res = await heygenFetch(cookieStoreId, ep, { tabId, timeoutMs: 12000 }).catch(() => null);
        if (!res || !res.ok || !res.json) continue;
        const d = unwrapApiData(res.json);
        const rawList = Array.isArray(d) ? d
          : Array.isArray(d.avatar_groups_with_looks) ? d.avatar_groups_with_looks
          : Array.isArray(d.avatar_group_list) ? d.avatar_group_list
          : Array.isArray(d.groups) ? d.groups
          : Array.isArray(d.items) ? d.items
          : Array.isArray(d.list) ? d.list
          : [];
        const list = rawList.map(entry => (entry && entry.avatar_group && typeof entry.avatar_group === 'object') ? entry.avatar_group : entry);
        const hit = list.find(g => String(g?.name || '').trim() === AUTO_POOL_GROUP_NAME)
          || list.find(g => /BAM_AutoPool/i.test(String(g?.name || '')));
        if (hit) {
          const gid = String(hit.id || hit.group_id || hit.avatar_group_id || '').trim();
          if (gid) return gid;
        }
      }
      return '';
    }

    function decodeDataUrlToBytes(dataUrl) {
      const parts = String(dataUrl || '').split(',');
      const b64 = parts.length > 1 ? parts[1] : parts[0];
      const bin = atob(b64);
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      return u8;
    }

    async function fetchWithTimeout(url, fetchInit = {}, timeoutMs = 90000) {
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), Math.max(1000, Number(timeoutMs) || 90000)) : null;
      if (timer && typeof timer.unref === 'function') timer.unref();
      try {
        return await fetch(url, {
          ...fetchInit,
          ...(controller ? { signal: controller.signal } : {})
        });
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    function buildS3PutHeaders(uploadUrl, mime, extraHeaders = null) {
      const headers = {};
      if (extraHeaders && typeof extraHeaders === 'object') {
        for (const [k, v] of Object.entries(extraHeaders)) {
          if (!k || /^content-length$/i.test(k)) continue;
          if (v !== undefined && v !== null) headers[k] = String(v);
        }
      }
      if (!Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = mime || 'application/octet-stream';
      }
      try {
        const signedHeaders = String(new URL(uploadUrl).searchParams.get('X-Amz-SignedHeaders') || '').toLowerCase();
        if (signedHeaders.includes('x-amz-server-side-encryption') && !Object.keys(headers).some(k => k.toLowerCase() === 'x-amz-server-side-encryption')) {
          headers['x-amz-server-side-encryption'] = 'AES256';
        }
      } catch (_) {}
      return headers;
    }

    async function retryOnStillChecking(fn, checkCancel = null, maxMs = 20000) {
      const backoffs = [500, 1000, 2000];
      const deadline = Date.now() + maxMs;
      let attempt = 0;
      let lastRes = null;
      while (true) {
        if (typeof checkCancel === 'function') checkCancel();
        lastRes = await fn().catch(() => null);
        const isStillChecking = Boolean(
          lastRes && (
            lastRes.json?.code === 10000215
            || lastRes.json?.error?.code === 10000215
            || /STILL_CHECKING/i.test(String(lastRes.text || lastRes.json?.message || ''))
          )
        );
        if (!isStillChecking) return lastRes;
        const waitMs = backoffs[Math.min(attempt, backoffs.length - 1)];
        if (Date.now() + waitMs > deadline) {
          log('warn', `retryOnStillChecking timeout after ${attempt + 1} attempts`);
          return lastRes;
        }
        attempt += 1;
        log('info', `STILL_CHECKING (10000215), retrying in ${waitMs}ms (attempt ${attempt})`);
        await sleep(waitMs);
      }
    }

    // ---- Pure REST Video Generation Helpers (Zero Studio DOM) ----
    async function uploadAudioRest(cookieStoreId, audio, { checkCancel = null, onProgress = null } = {}) {
      onProgress?.({ stage: 'upload_audio', detail: '通过 REST API 上传音频…' });
      const bytes = decodeDataUrlToBytes(audio.dataUrl);
      const mime = audio.mime || 'audio/mpeg';
      const name = audio.name || 'audio.mp3';
      let assetId = '';

      // Path A: V2 Staged (/v2/uploads -> PUT -> /v2/assets)
      const v2Up = await heygenFetch(cookieStoreId, '/v2/uploads', {
        method: 'POST',
        body: { content_type: mime, size_bytes: bytes.byteLength, purpose: 'asset_library.audio' },
        timeoutMs: 20000,
        noTabFallback: true
      }).catch(() => null);
      const v2UpCode = Number(v2Up?.json?.code || v2Up?.json?.error?.code || 0);
      const v2UpData = unwrapApiData(v2Up?.json);
      const v2UploadId = String(v2UpData?.upload_id || '').trim();
      const v2UploadUrl = String(v2UpData?.upload_url || '').trim();
      log('info', `audio /v2/uploads status=${v2Up?.status || 0} ok=${Boolean(v2Up?.ok)} code=${v2UpCode || 0} hasId=${Boolean(v2UploadId)}`);

      if (v2Up?.ok && v2UpCode !== 10000214 && v2UploadId && v2UploadUrl) {
        if (typeof checkCancel === 'function') checkCancel();
        const putHeaders = buildS3PutHeaders(v2UploadUrl, mime, v2UpData?.headers);
        const putRes = await fetchWithTimeout(v2UploadUrl, {
          method: 'PUT',
          headers: putHeaders,
          body: bytes,
          credentials: 'omit'
        }, 90000).catch(err => ({ ok: false, status: 0, error: String(err && err.message || err) }));

        if (putRes && putRes.ok) {
          if (typeof checkCancel === 'function') checkCancel();
          const assetRes = await heygenFetch(cookieStoreId, '/v2/assets', {
            method: 'POST',
            body: { upload_id: v2UploadId, file_type: 'audio', name, audio_source: 'voice_recording' },
            timeoutMs: 20000,
            noTabFallback: true
          }).catch(() => null);
          const assetData = unwrapApiData(assetRes?.json);
          log('info', `audio /v2/assets status=${assetRes?.status || 0} ok=${Boolean(assetRes?.ok)} id=${assetData?.id || '-'}`);
          if (assetRes?.ok && assetData?.id) {
            assetId = String(assetData.id).trim();
          }
        } else {
          const errTxt = typeof putRes?.text === 'function' ? await putRes.text().catch(() => '') : '';
          log('warn', `audio V2 S3 PUT failed status=${putRes?.status || 0} body=${String(errTxt || '').slice(0, 200)}`);
        }
      }

      // Path B: V1 Legacy fallback (/v1/file/url.get -> PUT -> /v1/file.upload)
      if (!assetId) {
        if (typeof checkCancel === 'function') checkCancel();
        const baseName = name.replace(/\.[^.]+$/, '') || 'audio';
        const urlRes = await heygenFetch(
          cookieStoreId,
          `/v1/file/url.get?file_type=audio&filename=${encodeURIComponent(baseName)}&content_type=${encodeURIComponent(mime)}`,
          { timeoutMs: 20000, noTabFallback: true }
        ).catch(() => null);
        const urlData = unwrapApiData(urlRes?.json);
        const fileId = String(urlData?.id || '').trim();
        const putUrl = String(urlData?.url || urlData?.upload_url || '').trim();
        log('info', `audio /v1/file/url.get status=${urlRes?.status || 0} ok=${Boolean(urlRes?.ok)} hasId=${Boolean(fileId)}`);

        if (!urlRes?.ok || !fileId || !putUrl) {
          throw Object.assign(Error(`上传音频获取链接失败 (status=${urlRes?.status || 0})`), {
            code: urlRes?.authRequired ? 'auth_required' : 'audio_upload_failed',
            retryable: Boolean(urlRes?.authRequired)
          });
        }

        const putRes = await fetchWithTimeout(putUrl, {
          method: 'PUT',
          headers: buildS3PutHeaders(putUrl, mime),
          body: bytes,
          credentials: 'omit'
        }, 90000).catch(err => ({ ok: false, status: 0, error: String(err && err.message || err) }));

        if (!putRes || !putRes.ok) {
          const errTxt = typeof putRes?.text === 'function' ? await putRes.text().catch(() => '') : '';
          log('warn', `audio V1 S3 PUT failed status=${putRes?.status || 0} body=${String(errTxt || '').slice(0, 200)}`);
          throw Object.assign(Error(`上传音频至 S3 失败 (status=${putRes?.status || 0})`), {
            code: 'audio_put_failed',
            retryable: true
          });
        }

        if (typeof checkCancel === 'function') checkCancel();
        const upRes = await heygenFetch(cookieStoreId, '/v1/file.upload', {
          method: 'POST',
          body: { name, id: fileId, file_type: 'audio', content_type: mime, filename: name },
          timeoutMs: 20000,
          noTabFallback: true
        }).catch(() => null);
        const upData = unwrapApiData(upRes?.json);
        log('info', `audio /v1/file.upload status=${upRes?.status || 0} ok=${Boolean(upRes?.ok)} id=${upData?.id || fileId}`);
        if (!upRes?.ok) {
          throw Object.assign(Error(`注册音频文件失败 (status=${upRes?.status || 0})`), {
            code: 'audio_register_failed',
            retryable: true
          });
        }
        assetId = String(upData?.id || fileId).trim();
      }

      // Poll transcode via GET /v1/asset.get?id=... every 1s up to 45s
      const pollDeadline = Date.now() + 45000;
      let audioUrl = '';
      let duration = Number(audio.durationSec || 0);
      while (Date.now() < pollDeadline) {
        if (typeof checkCancel === 'function') checkCancel();
        const getRes = await heygenFetch(
          cookieStoreId,
          `/v1/asset.get?id=${encodeURIComponent(assetId)}`,
          { timeoutMs: 15000, noTabFallback: true }
        ).catch(() => null);
        const d = unwrapApiData(getRes?.json);
        const mp3Url = String(d?.file_meta?.meta?.audios?.mp3 || d?.url || d?.file_url || '').trim();
        if (mp3Url) {
          audioUrl = mp3Url;
          const dDur = Number(d?.file_meta?.duration || d?.duration || 0);
          if (Number.isFinite(dDur) && dDur > 0) duration = dDur;
          break;
        }
        await sleep(1000);
      }

      if (!audioUrl) {
        throw Object.assign(Error(`音频转码超时 (assetId=${assetId})`), {
          code: 'audio_transcode_timeout',
          retryable: true
        });
      }
      log('info', `uploadAudioRest done assetId=${assetId} duration=${duration} hasUrl=true`);
      return { assetId, audioUrl, duration };
    }

    async function uploadPhotoForVideoRest(cookieStoreId, image, { checkCancel = null, onProgress = null } = {}) {
      onProgress?.({ stage: 'upload_photo', detail: '通过 REST API 上传人像图…' });
      const bytes = decodeDataUrlToBytes(image.dataUrl);
      const mime = image.mime || 'image/jpeg';

      // Primary: GET /v1/avatar/video_generate/get_upload_photo_url -> S3 PUT
      const urlRes = await heygenFetch(cookieStoreId, '/v1/avatar/video_generate/get_upload_photo_url', {
        timeoutMs: 20000,
        noTabFallback: true
      }).catch(() => null);
      const d = unwrapApiData(urlRes?.json);
      const uploadUrl = String(d?.upload_url || '').trim();
      const s3Key = String(d?.s3_key || '').trim();
      const s3Url = String(d?.s3_url || '').trim();
      log('info', `photo get_upload_photo_url status=${urlRes?.status || 0} ok=${Boolean(urlRes?.ok)} hasUrl=${Boolean(uploadUrl)} hasKey=${Boolean(s3Key)}`);

      if (urlRes?.ok && uploadUrl && (s3Key || s3Url)) {
        if (typeof checkCancel === 'function') checkCancel();
        const putRes = await fetchWithTimeout(uploadUrl, {
          method: 'PUT',
          headers: buildS3PutHeaders(uploadUrl, mime),
          body: bytes,
          credentials: 'omit'
        }, 90000).catch(err => ({ ok: false, status: 0, error: String(err && err.message || err) }));

        if (putRes && putRes.ok) {
          return {
            ...(s3Key ? { photo_s3_key: s3Key } : {}),
            ...(s3Url ? { photo_s3_url: s3Url } : {})
          };
        }
        const errTxt = typeof putRes?.text === 'function' ? await putRes.text().catch(() => '') : '';
        log('warn', `photo video_generate S3 PUT failed status=${putRes?.status || 0} body=${String(errTxt || '').slice(0, 200)}`);
      }

      // Fallback: POST /v2/uploads { purpose: 'avatar_iv.photo' } -> S3 PUT -> { photo_upload_id }
      if (typeof checkCancel === 'function') checkCancel();
      const v2Res = await heygenFetch(cookieStoreId, '/v2/uploads', {
        method: 'POST',
        body: { content_type: mime, size_bytes: bytes.byteLength, purpose: 'avatar_iv.photo' },
        timeoutMs: 20000,
        noTabFallback: true
      }).catch(() => null);
      const v2d = unwrapApiData(v2Res?.json);
      const v2Id = String(v2d?.upload_id || '').trim();
      const v2Url = String(v2d?.upload_url || '').trim();
      log('info', `photo /v2/uploads fallback status=${v2Res?.status || 0} ok=${Boolean(v2Res?.ok)} hasId=${Boolean(v2Id)}`);

      if (!v2Res?.ok || !v2Id || !v2Url) {
        throw Object.assign(Error(`上传人像图获取链接失败 (status=${v2Res?.status || urlRes?.status || 0})`), {
          code: (urlRes?.authRequired || v2Res?.authRequired) ? 'auth_required' : 'photo_upload_failed',
          retryable: Boolean(urlRes?.authRequired || v2Res?.authRequired)
        });
      }

      const putRes2 = await fetchWithTimeout(v2Url, {
        method: 'PUT',
        headers: buildS3PutHeaders(v2Url, mime, v2d?.headers),
        body: bytes,
        credentials: 'omit'
      }, 90000).catch(err => ({ ok: false, status: 0, error: String(err && err.message || err) }));

      if (!putRes2 || !putRes2.ok) {
        const errTxt = typeof putRes2?.text === 'function' ? await putRes2.text().catch(() => '') : '';
        log('warn', `photo V2 S3 PUT failed status=${putRes2?.status || 0} body=${String(errTxt || '').slice(0, 200)}`);
        throw Object.assign(Error(`上传人像图至 S3 失败 (status=${putRes2?.status || 0})`), {
          code: 'photo_put_failed',
          retryable: true
        });
      }
      return { photo_upload_id: v2Id };
    }

    async function submitAvatarVideoRest(cookieStoreId, {
      photoRef,
      audioUrl,
      duration,
      title,
      aspect = '9:16',
      resolution = '720p',
      expressiveMotion = true,
      model = '',
      beforeVideoIds = null,
      checkCancel = null
    } = {}) {
      const resolvedModel = String(model || '').trim() || (expressiveMotion !== false ? 'tokyo_v2_1_pde' : 'tokyo_v2_2');
      const body = {
        ...(photoRef || {}),
        video_title: title || `BAM_${Date.now()}`,
        video_orientation: aspect === '16:9' ? 'landscape' : 'portrait',
        fit: 'cover',
        duration: Number(duration) || 10,
        audio_voice_setting: { audio_url: audioUrl },
        keep_original_prompt: false,
        model: resolvedModel,
        prompt: '',
        resolution: resolution || '720p'
      };

      const res = await retryOnStillChecking(
        () => heygenFetch(cookieStoreId, '/v1/avatar/video_generate/submit', {
          method: 'POST',
          body,
          timeoutMs: 30000,
          noTabFallback: true
        }),
        checkCancel,
        20000
      );

      const rawBody = String(res?.text || JSON.stringify(res?.json || '')).slice(0, 300);
      log('info', `avatar/video_generate/submit model=${resolvedModel} status=${res?.status || 0} ok=${Boolean(res?.ok)} body=${rawBody}`);

      if (res?.authRequired) {
        throw Object.assign(Error('HeyGen 会话已失效，提交视频失败'), {
          code: 'auth_required',
          retryable: true,
          accountId: cookieStoreId
        });
      }

      const apiCode = Number(res?.json?.code || res?.json?.error?.code || 0);
      const errMsg = String(res?.json?.message || res?.json?.msg || res?.json?.error?.message || res?.error || rawBody || '');
      const isQuotaErr = Boolean(
        Number(res?.status) === 402
        || HEYGEN_PAYWALL_RE.test(errMsg)
        || /usageCapReached|limit_reached|monthly.*limit|quota|insufficient/i.test(errMsg)
        || (apiCode >= 400000 && apiCode < 410000 && /limit|quota|credit|cap|free/i.test(errMsg))
      );
      if (isQuotaErr) {
        throw Object.assign(Error(`HeyGen 额度已用完 (${errMsg.slice(0, 120)})`), {
          code: 'quota_exhausted',
          retryable: true,
          accountId: cookieStoreId
        });
      }

      if (!res || !res.ok || (apiCode && apiCode !== 100 && apiCode !== 200 && apiCode !== 0)) {
        const st = Number(res?.status || 0);
        const transientSubmit = st === 0 || st === 429 || st >= 500 || /timeout|aborted|network|fetch/i.test(errMsg);
        throw Object.assign(Error(`HeyGen REST 提交失败 (status=${st}, code=${apiCode || 0}): ${errMsg.slice(0, 180)}`), {
          code: 'rest_submit_failed',
          retryable: transientSubmit,
          status: st,
          accountId: cookieStoreId
        });
      }

      const d = unwrapApiData(res.json);
      let videoId = String(d?.video_id || d?.id || d?.item_id || '').trim();

      if (!videoId && beforeVideoIds instanceof Set) {
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
          if (typeof checkCancel === 'function') checkCancel();
          await sleep(1500);
          const afterList = await listProjectItems(cookieStoreId).catch(() => ({ items: [] }));
          const fresh = (afterList.items || []).find(it => {
            const id = String(it?.id || it?.item_id || it?.video_id || '').trim();
            return id && !beforeVideoIds.has(id);
          });
          if (fresh) {
            videoId = String(fresh.id || fresh.item_id || fresh.video_id).trim();
            break;
          }
        }
      }

      if (!videoId) {
        throw Object.assign(Error(`HeyGen REST 提交返回成功但未获取到 video_id: ${rawBody}`), {
          code: 'missing_video_id',
          retryable: false,
          accountId: cookieStoreId
        });
      }

      return { ok: true, videoId, raw: res.json };
    }

    async function tryRestPhotoAvatarUpload({ cookieStoreId, tabId, image, groupId, beforeIds, oldNonPrimaryLookIds, onProgress, checkCancel }) {
      onProgress?.({ stage: 'upload_photo', detail: '通过 HeyGen REST API 直传新照片造型…' });
      const createUrl = `/v1/avatar_group/photo/temp.create?num_photos=1${groupId ? `&avatar_group_id=${encodeURIComponent(groupId)}` : ''}`;
      const createRes = await heygenFetch(cookieStoreId, createUrl, { tabId, timeoutMs: 20000 }).catch(() => null);
      const createData = unwrapApiData(createRes?.json);
      const createKeys = createData && typeof createData === 'object' ? Object.keys(createData).slice(0, 12).join(',') : '';
      log('info', `photo/temp.create status=${createRes?.status || 0} ok=${Boolean(createRes?.ok)} keys=[${createKeys}]`);
      if (!createRes || !createRes.ok || !createRes.json) {
        return null;
      }

      const firstItem = Array.isArray(createData) ? createData[0]
        : Array.isArray(createData?.list) ? createData.list[0]
        : Array.isArray(createData?.photars) ? createData.photars[0]
        : Array.isArray(createData?.items) ? createData.items[0]
        : Array.isArray(createData?.photos) ? createData.photos[0]
        : Array.isArray(createRes.json?.data) ? createRes.json.data[0]
        : null;

      const tempId = String(
        (Array.isArray(createData?.temporary_user_photar_ids) && createData.temporary_user_photar_ids[0])
        || createData?.temporary_user_photar_id
        || createData?.id
        || firstItem?.temporary_user_photar_id
        || firstItem?.id
        || ''
      ).trim();
      const uploadUrl = String(
        (Array.isArray(createData?.upload_urls) && createData.upload_urls[0])
        || createData?.upload_url
        || createData?.signed_url
        || createData?.put_url
        || createData?.url
        || firstItem?.upload_url
        || firstItem?.signed_url
        || firstItem?.put_url
        || firstItem?.url
        || ''
      ).trim();
      const s3Url = String(
        (Array.isArray(createData?.s3_urls) && createData.s3_urls[0])
        || createData?.s3_url
        || ''
      ).trim();
      const s3Key = String(
        (Array.isArray(createData?.keys) && createData.keys[0])
        || createData?.key
        || ''
      ).trim();

      if (!tempId || !uploadUrl) {
        log('warn', `photo/temp.create missing tempId or uploadUrl: tempId=${tempId || '-'} hasUrl=${Boolean(uploadUrl)}`);
        return null;
      }

      checkCancel();
      const bytes = decodeDataUrlToBytes(image.dataUrl);
      const putHeaders = buildS3PutHeaders(uploadUrl, image.mime || 'image/jpeg');
      const putRes = await fetchWithTimeout(uploadUrl, {
        method: 'PUT',
        headers: putHeaders,
        body: bytes,
        credentials: 'omit'
      }, 90000).catch(err => ({ ok: false, status: 0, error: String(err && err.message || err) }));

      if (!putRes || !putRes.ok) {
        const putErrBody = typeof putRes?.text === 'function' ? await putRes.text().catch(() => '') : '';
        log('warn', `photo S3 PUT failed status=${putRes?.status || 0} err=${putRes?.error || ''} body=${String(putErrBody || '').slice(0, 200)}`);
        return null;
      }

      const callPhotarUpload = () => heygenFetch(cookieStoreId, '/v1/pacific/photar.upload', {
        method: 'POST',
        tabId,
        timeoutMs: 25000,
        body: {
          temporary_user_photar_id: tempId,
          name: AUTO_POOL_GROUP_NAME,
          file_size: bytes.byteLength,
          mime_type: image.mime || 'image/jpeg',
          file_name: image.name || 'portrait.jpg',
          consent_follows: false,
          ...(s3Url ? { s3_url: s3Url } : {}),
          ...(s3Key ? { key: s3Key } : {}),
          ...(groupId ? { group_id: groupId } : {})
        }
      });

      const convertUrl = `/v1/avatar_group/photo/temp.convert?parent_temporary_user_photar_id=${encodeURIComponent(tempId)}&name=${encodeURIComponent(AUTO_POOL_GROUP_NAME)}&skip_validation=true${groupId ? `&group_id=${encodeURIComponent(groupId)}` : ''}`;
      const callTempConvert = () => heygenFetch(cookieStoreId, convertUrl, { tabId, timeoutMs: 25000 });

      checkCancel();
      let convRes = null;
      if (!groupId) {
        // Creating NEW BAM_AutoPool group + first look: POST /v1/pacific/photar.upload FIRST
        convRes = await retryOnStillChecking(callPhotarUpload, checkCancel);
        log('info', `pacific/photar.upload (new group) status=${convRes?.status || 0} ok=${Boolean(convRes?.ok)} body=${String(convRes?.text || JSON.stringify(convRes?.json || '')).slice(0, 300)}`);
        if (!convRes || !convRes.ok) {
          convRes = await retryOnStillChecking(callTempConvert, checkCancel);
          log('info', `photo/temp.convert fallback status=${convRes?.status || 0} ok=${Boolean(convRes?.ok)} body=${String(convRes?.text || JSON.stringify(convRes?.json || '')).slice(0, 300)}`);
        }
      } else {
        // Adding new look to EXISTING BAM_AutoPool group: GET /v1/avatar_group/photo/temp.convert FIRST
        convRes = await retryOnStillChecking(callTempConvert, checkCancel);
        log('info', `photo/temp.convert (existing group) status=${convRes?.status || 0} ok=${Boolean(convRes?.ok)} body=${String(convRes?.text || JSON.stringify(convRes?.json || '')).slice(0, 300)}`);
        if (!convRes || !convRes.ok) {
          convRes = await retryOnStillChecking(callPhotarUpload, checkCancel);
          log('info', `pacific/photar.upload fallback status=${convRes?.status || 0} ok=${Boolean(convRes?.ok)} body=${String(convRes?.text || JSON.stringify(convRes?.json || '')).slice(0, 300)}`);
        }
      }

      if (!convRes || !convRes.ok) {
        return null;
      }

      const convData = unwrapApiData(convRes.json);
      let resolvedGroupId = String(
        convData?.group_id
        || convData?.avatar_group_id
        || convData?.avatar_group?.id
        || groupId
        || ''
      ).trim();
      let resolvedLookId = String(
        convData?.look_id
        || convData?.avatar_id
        || convData?.id
        || convData?.look?.id
        || (Array.isArray(convData?.avatar_looks) && (convData.avatar_looks[0]?.look?.id || convData.avatar_looks[0]?.id))
        || (Array.isArray(convData?.looks) && (convData.looks[0]?.look?.id || convData.looks[0]?.id))
        || ''
      ).trim();

      // If async creation, poll findAutoPoolGroup + listGroupLooks up to 60s
      if (!resolvedGroupId || !resolvedLookId) {
        const deadline = Date.now() + 60000;
        while (Date.now() < deadline) {
          checkCancel();
          if (!resolvedGroupId) {
            resolvedGroupId = await findAutoPoolGroup(cookieStoreId, tabId);
          }
          if (resolvedGroupId) {
            const looks = await listGroupLooks(cookieStoreId, resolvedGroupId, tabId);
            const fresh = looks.find(l => !beforeIds.has(l.id)) || (!beforeIds.size ? looks[0] : null);
            if (fresh && fresh.id) {
              resolvedLookId = fresh.id;
              break;
            }
          }
          await sleep(2500);
        }
      }

      if (!resolvedGroupId || !resolvedLookId) {
        log('warn', `REST photo upload incomplete: groupId=${resolvedGroupId || '-'} lookId=${resolvedLookId || '-'}`);
        return null;
      }

      log('info', `REST photo upload succeeded: groupId=${resolvedGroupId} lookId=${resolvedLookId}`);
      return { groupId: resolvedGroupId, lookId: resolvedLookId, oldNonPrimaryLookIds, via: 'rest' };
    }

    async function ensureFreshPhotoLook({ cookieStoreId, tabId, image, existingGroupId, onProgress, isCancelled }) {
      const checkCancel = () => {
        if (typeof isCancelled === 'function' && isCancelled()) {
          throw Object.assign(Error('任务已取消'), { code: 'cancelled', retryable: false });
        }
      };

      let groupId = String(existingGroupId || '').trim();
      let beforeLooks = [];

      if (!groupId) {
        groupId = await findAutoPoolGroup(cookieStoreId, tabId);
        if (groupId) {
          log('info', `ensureFreshPhotoLook reused existing ${AUTO_POOL_GROUP_NAME} groupId=${groupId}`);
        }
      }

      if (groupId) {
        beforeLooks = await listGroupLooks(cookieStoreId, groupId, tabId);
      }

      const beforeIds = new Set(beforeLooks.map(l => l.id));
      const oldNonPrimaryLookIds = beforeLooks
        .filter((l, idx) => !l.isPrimary && idx > 0)
        .map(l => l.id);

      // Primary path: Direct 3-Step REST API (temp.create -> S3 PUT -> temp.convert), zero wizard DOM clicks
      const restRes = await tryRestPhotoAvatarUpload({
        cookieStoreId,
        tabId,
        image,
        groupId,
        beforeIds,
        oldNonPrimaryLookIds,
        onProgress,
        checkCancel
      });
      if (restRes) return restRes;

      log('warn', 'ensureFreshPhotoLook REST path unavailable, falling back to DOM wizard');

      if (!groupId) {
        // Branch A (fallback): Create single BAM_AutoPool Photo Avatar Group via DOM wizard
        onProgress?.({ stage: 'upload_photo', detail: '创建 BAM_AutoPool 人像组并上传新照片…' });
        await api.tabs.update(tabId, { url: HEYGEN_AVATAR_HUB_URL }).catch(() => {});
        await waitForTabComplete(tabId, 30000, isCancelled);
        await unifyHeyGenLanguage(tabId);
        await sleep(900);

        const st0 = await inspectPageState(tabId);
        if (st0?.authHit) throw Object.assign(Error('HeyGen 未登录'), { code: 'auth_required', retryable: true });
        if (st0?.onboardingHit) {
          await autoSkipHeyGenOnboarding(tabId);
          await api.tabs.update(tabId, { url: HEYGEN_AVATAR_HUB_URL }).catch(() => {});
          await waitForTabComplete(tabId, 30000, isCancelled);
          await unifyHeyGenLanguage(tabId);
        }

        // Click 新角色|New -> 开始使用|Get started -> 上传照片|Upload photo|Photo Avatar (best-effort)
        await domWaitAndClick(tabId, '(?:新角色|新建角色|创建新角色|create\\s+new|new\\s+avatar|new\\s+character|^new$)', 8000, {}, isCancelled);
        await sleep(500);
        await domWaitAndClick(tabId, '(?:开始使用|開始使用|立即开始|立即開始|get\\s+started|start\\s+creating)', 6000, {}, isCancelled);
        await sleep(500);
        await domWaitAndClick(tabId, '(?:上传照片|上傳照片|上传图片|上傳圖片|upload\\s+photo|photo\\s+avatar)', 5000, {}, isCancelled);
        await sleep(400);

        checkCancel();
        await domUploadFile(tabId, image, 'image', 15000, isCancelled);
        await sleep(1400);

        // Fill group name BAM_AutoPool if input is visible
        await domFillTextInput(tabId, AUTO_POOL_GROUP_NAME, {
          placeholderRe: '(?:name|名称|名稱|角色|avatar|title)'
        });
        await sleep(400);

        // Click 创建造型|仍要继续|Create look|Continue anyway (handle possible 2-step confirmation)
        for (let attempt = 0; attempt < 3; attempt++) {
          const clicked = await domWaitAndClick(
            tabId,
            '(?:创建造型|創建造型|仍要继续|仍要繼續|create\\s+look|continue\\s+anyway)',
            attempt === 0 ? 12000 : 4000,
            {},
            isCancelled
          );
          if (!clicked.clicked) break;
          await sleep(1200);
        }

        // Pick first default voice if voice selection step appears, then finish
        await execTab(tabId, `(() => {
          try {
            const voiceItem = document.querySelector('[data-testid*="voice"], [class*="voice-item"], [class*="voiceCard"], [role="option"]');
            if (voiceItem) voiceItem.click();
          } catch (_) {}
        })()`, 5000).catch(() => {});
        await sleep(500);
        await domWaitAndClick(tabId, '(?:完成|保存|下一步|确认|確認|finish|done|save|continue|next)', 6000, {}, isCancelled);

        // Capture group_id & look_id
        const deadline = Date.now() + 90000;
        let capturedLookId = '';
        while (Date.now() < deadline) {
          checkCancel();
          const curTab = await api.tabs.get(tabId).catch(() => null);
          const urlMatch = String(curTab?.url || '').match(/\/avatar\/my-avatars\/([a-zA-Z0-9_-]+)/i);
          if (urlMatch && urlMatch[1]) {
            groupId = urlMatch[1];
          }
          if (!groupId) {
            groupId = await findAutoPoolGroup(cookieStoreId, tabId);
          }
          if (groupId) {
            const looks = await listGroupLooks(cookieStoreId, groupId, tabId);
            const newest = looks.find(l => !beforeIds.has(l.id)) || looks[0];
            if (newest && newest.id) {
              capturedLookId = newest.id;
              break;
            }
          }
          await sleep(2500);
        }

        if (!groupId || !capturedLookId) {
          throw Object.assign(Error('创建 BAM_AutoPool 人像造型超时，未获取到 group_id / look_id'), {
            code: 'avatar_create_timeout',
            retryable: true
          });
        }
        return { groupId, lookId: capturedLookId, oldNonPrimaryLookIds };
      }

      // Branch B: existingGroupId exists -> add fresh look to existing BAM_AutoPool
      onProgress?.({ stage: 'upload_photo', detail: '向 BAM_AutoPool 上传新照片造型…' });
      const groupUrl = `${HEYGEN_APP_ORIGIN}/avatar/my-avatars/${encodeURIComponent(groupId)}`;
      await api.tabs.update(tabId, { url: groupUrl }).catch(() => {});
      await waitForTabComplete(tabId, 30000, isCancelled);
      await unifyHeyGenLanguage(tabId);
      await sleep(900);

      const st0 = await inspectPageState(tabId);
      if (st0?.authHit) throw Object.assign(Error('HeyGen 未登录'), { code: 'auth_required', retryable: true });
      if (st0?.onboardingHit) {
        await autoSkipHeyGenOnboarding(tabId);
        await api.tabs.update(tabId, { url: groupUrl }).catch(() => {});
        await waitForTabComplete(tabId, 30000, isCancelled);
        await unifyHeyGenLanguage(tabId);
      }

      await domWaitAndClick(tabId, '(?:\\+?\\s*新造型|\\+?\\s*new\\s+look|add\\s+look|添加造型)', 12000, {}, isCancelled);
      await sleep(600);
      await domWaitAndClick(tabId, '(?:上传照片|上傳照片|上传图片|上傳圖片|upload\\s+photo|upload\\s+image)', 6000, {}, isCancelled);
      await sleep(400);

      checkCancel();
      await domUploadFile(tabId, image, 'image', 15000, isCancelled);
      await sleep(1400);

      for (let attempt = 0; attempt < 3; attempt++) {
        const clicked = await domWaitAndClick(
          tabId,
          '(?:创建造型|創建造型|仍要继续|仍要繼續|create\\s+look|continue\\s+anyway)',
          attempt === 0 ? 12000 : 4000,
          {},
          isCancelled
        );
        if (!clicked.clicked) break;
        await sleep(1200);
      }

      // Wait for new look_id via GET /v2/avatar_group/look.list
      const deadline = Date.now() + 90000;
      let newLookId = '';
      while (Date.now() < deadline) {
        checkCancel();
        const looks = await listGroupLooks(cookieStoreId, groupId, tabId);
        const fresh = looks.find(l => !beforeIds.has(l.id));
        if (fresh && fresh.id) {
          newLookId = fresh.id;
          break;
        }
        await sleep(2500);
      }

      if (!newLookId) {
        throw Object.assign(Error('等待新照片造型 look_id 超时'), {
          code: 'look_upload_timeout',
          retryable: true
        });
      }
      return { groupId, lookId: newLookId, oldNonPrimaryLookIds };
    }

    async function listProjectItems(cookieStoreId, tabId = null) {
      const res = await heygenFetch(
        cookieStoreId,
        '/v2/project/items?limit=20&sort_key=updated_ts&sort_order=desc&is_trash=false&resource_types=generated_asset',
        { tabId, timeoutMs: 15000, noTabFallback: true }
      );
      if (!res.ok) return { ok: false, authRequired: res.authRequired, items: [] };
      const d = unwrapApiData(res.json);
      const items = Array.isArray(d) ? d
        : Array.isArray(d.items) ? d.items
        : Array.isArray(d.list) ? d.list
        : Array.isArray(d.data) ? d.data
        : [];
      return { ok: true, authRequired: false, items };
    }

    // ---- Background API Poll (progressive backoff: 6s -> 10s -> 15s, timeout 15m) ----
    async function pollHeyGenVideo(cookieStoreId, videoId, opts = {}) {
      const startAt = Date.now();
      const timeoutMs = Number(opts.timeoutMs) || POLL_TIMEOUT_MS;
      const onProgress = opts.onProgress;
      const isCancelled = opts.isCancelled;

      while (Date.now() - startAt < timeoutMs) {
        if (typeof isCancelled === 'function' && isCancelled()) {
          throw Object.assign(Error('任务已取消'), { code: 'cancelled', retryable: false });
        }
        const elapsedMs = Date.now() - startAt;
        const listRes = await listProjectItems(cookieStoreId).catch(() => ({ ok: false, items: [] }));
        if (listRes.authRequired) {
          throw Object.assign(Error('HeyGen 会话在轮询期间失效'), { code: 'auth_required', retryable: true });
        }
        const item = listRes.items.find(it => {
          const id = String(it?.id || it?.item_id || it?.video_id || '').trim();
          return id === String(videoId);
        });
        if (item) {
          const st = String(item.status || '').toLowerCase();
          onProgress?.({
            stage: 'polling',
            status: st,
            progress: item.progress ?? null,
            elapsedMs,
            videoId
          });
          if (st === 'completed' || st === 'done' || st === 'success') {
            return { ok: true, item, videoId };
          }
          if (st === 'failed' || st === 'error' || st === 'rejected') {
            throw Object.assign(
              Error(String(item.error || item.fail_reason || item.message || 'HeyGen 视频生成失败')),
              { code: 'video_failed', retryable: false, videoId }
            );
          }
        }
        const waitMs = pollIntervalForElapsedMs(elapsedMs);
        await sleep(waitMs);
      }

      throw Object.assign(Error('HeyGen 视频轮询超时（15 分钟）'), {
        code: 'video_timeout',
        retryable: true,
        videoId
      });
    }

    async function downloadHeyGenVideo(cookieStoreId, videoUrlOrOpts, opts = {}) {
      const url = typeof videoUrlOrOpts === 'string'
        ? videoUrlOrOpts.trim()
        : String(videoUrlOrOpts?.videoUrl || videoUrlOrOpts?.url || '').trim();
      if (!url) throw Object.assign(Error('缺少视频下载链接'), { code: 'missing_video_url', retryable: false });

      // 1) Try direct fetch first (signed CDN/S3 URLs) with AbortController timeout
      if (typeof fetch === 'function') {
        try {
          const res = await fetchWithTimeout(url, { method: 'GET', credentials: 'omit' }, opts.timeoutMs || 120000);
          if (res.ok) {
            const buf = await res.arrayBuffer();
            const bytes = new Uint8Array(buf);
            if (bytes.byteLength >= 1024) {
              return { ok: true, bytes, sizeBytes: bytes.byteLength, contentType: res.headers?.get?.('content-type') || 'video/mp4' };
            }
          }
        } catch (_) {}
      }

      // 2) Fallback: container-scoped fetch
      const cRes = await heygenFetch(cookieStoreId, url, {
        responseType: 'bytes',
        timeoutMs: opts.timeoutMs || 60000
      });
      if (cRes.ok && cRes.bytes && cRes.bytes.byteLength >= 1024) {
        return { ok: true, bytes: cRes.bytes, sizeBytes: cRes.bytes.byteLength, contentType: cRes.contentType || 'video/mp4' };
      }
      throw Object.assign(Error('下载 HeyGen 成片 MP4 失败'), {
        code: 'download_failed',
        retryable: false,
        status: cRes.status || 0
      });
    }

    async function normalizeMediaInput(raw, kind = 'image', extra = {}) {
      const defaultMime = kind === 'audio' ? 'audio/mpeg' : 'image/png';
      const defaultName = kind === 'audio' ? 'audio.mp3' : 'portrait.png';
      if (!raw) return null;
      if (typeof raw === 'string') {
        const s = raw.trim();
        if (!s) return null;
        const dataUrl = /^data:/i.test(s) ? s : `data:${defaultMime};base64,${s}`;
        const m = dataUrl.match(/^data:([^;]+);base64,/i);
        return {
          dataUrl,
          mime: m ? m[1] : defaultMime,
          name: extra.name || defaultName,
          ...(extra.durationSec != null ? { durationSec: extra.durationSec } : {})
        };
      }
      if (typeof Blob !== 'undefined' && raw instanceof Blob) {
        const buf = await raw.arrayBuffer();
        const u8 = new Uint8Array(buf);
        let bin = '';
        for (let i = 0; i < u8.length; i += 0x8000) {
          bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        }
        const mime = raw.type || defaultMime;
        return {
          dataUrl: `data:${mime};base64,${btoa(bin)}`,
          mime,
          name: raw.name || extra.name || defaultName,
          ...(extra.durationSec != null ? { durationSec: extra.durationSec } : {})
        };
      }
      if (raw instanceof Uint8Array || ArrayBuffer.isView(raw)) {
        const u8 = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
        let bin = '';
        for (let i = 0; i < u8.length; i += 0x8000) {
          bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        }
        return {
          dataUrl: `data:${defaultMime};base64,${btoa(bin)}`,
          mime: defaultMime,
          name: extra.name || defaultName,
          ...(extra.durationSec != null ? { durationSec: extra.durationSec } : {})
        };
      }
      if (typeof raw === 'object') {
        const mime = raw.mime || raw.mimeType || raw.type || defaultMime;
        const name = raw.name || raw.filename || extra.name || defaultName;
        const durationSec = raw.durationSec ?? extra.durationSec;
        if (typeof raw.dataUrl === 'string' && raw.dataUrl.trim()) {
          return { ...raw, dataUrl: raw.dataUrl.trim(), mime, name, ...(durationSec != null ? { durationSec } : {}) };
        }
        if (typeof raw.base64 === 'string' && raw.base64.trim()) {
          const b64 = raw.base64.trim();
          const dataUrl = /^data:/i.test(b64) ? b64 : `data:${mime};base64,${b64}`;
          return { ...raw, dataUrl, mime, name, ...(durationSec != null ? { durationSec } : {}) };
        }
        if (raw.blob && typeof Blob !== 'undefined' && raw.blob instanceof Blob) {
          return normalizeMediaInput(raw.blob, kind, { name, durationSec });
        }
        if (raw.bytes && (raw.bytes instanceof Uint8Array || ArrayBuffer.isView(raw.bytes))) {
          const res = await normalizeMediaInput(raw.bytes, kind, { name, durationSec });
          return res ? { ...raw, ...res, mime } : null;
        }
      }
      return null;
    }

    // ---- 5) Full Video Generation Flow ----
    async function runHeyGenVideoJob(cookieStoreIdOrPayload = {}, maybeOpts = null) {
      let payload = {};
      if (typeof cookieStoreIdOrPayload === 'string') {
        const o = maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {};
        const t = o.task && typeof o.task === 'object' ? o.task : {};
        payload = {
          cookieStoreId: cookieStoreIdOrPayload,
          label: o.label || '',
          image: o.image || o.imageData,
          audio: o.audio || o.audioData,
          aspect: o.aspect || t.aspect || '9:16',
          mode: o.mode || t.mode || 'standard',
          resolution: o.resolution || t.resolution || '720p',
          model: o.model || t.model || '',
          expressiveMotion: o.expressiveMotion != null ? o.expressiveMotion : (t.expressiveMotion !== false),
          title: o.title || t.title || t.name || t.id || '',
          existingGroupId: o.existingGroupId || o.photoAvatarGroupId || '',
          onProgress: o.onProgress || null,
          isCancelled: o.isCancelled || null
        };
      } else {
        payload = cookieStoreIdOrPayload && typeof cookieStoreIdOrPayload === 'object' ? cookieStoreIdOrPayload : {};
      }

      const {
        cookieStoreId,
        label = '',
        aspect = '9:16',
        resolution = '720p',
        model = '',
        expressiveMotion = true,
        title = '',
        existingGroupId = '',
        onProgress = null,
        isCancelled = null
      } = payload;

      const image = await normalizeMediaInput(payload.image || payload.imageData, 'image');
      const audio = await normalizeMediaInput(payload.audio || payload.audioData, 'audio');

      const checkCancel = () => {
        if (typeof isCancelled === 'function' && isCancelled()) {
          throw Object.assign(Error('任务已取消'), { code: 'cancelled', retryable: false });
        }
      };

      // Strict input validation (NEVER use stock avatars or TTS; <= 60.05s audio)
      if (!cookieStoreId) {
        throw Object.assign(Error('缺少 HeyGen 容器账号'), { code: 'missing_account', retryable: false });
      }
      if (!image?.dataUrl) {
        throw Object.assign(Error('缺少人像图（严禁使用默认数字人）'), { code: 'missing_image', retryable: false });
      }
      if (!audio?.dataUrl) {
        throw Object.assign(Error('缺少音频文件（严禁使用默认配音）'), { code: 'missing_audio', retryable: false });
      }
      const durSec = toFiniteNumber(audio.durationSec);
      if (Number.isFinite(durSec) && durSec > MAX_AUDIO_DURATION_SEC) {
        throw Object.assign(Error(`音频时长 ${durSec.toFixed(1)}s 超过 60 秒上限`), {
          code: 'audio_too_long',
          retryable: false
        });
      }

      // Pre-flight 300ms quota check BEFORE uploading anything
      onProgress?.({ stage: 'preflight_quota', detail: `检查账号 ${label || cookieStoreId} 免费额度…` });
      const preQuota = await checkHeyGenAccount(cookieStoreId, { timeoutMs: 12000 });
      checkCancel();
      if (preQuota.transient) {
        throw Object.assign(Error(preQuota.error || 'HeyGen 网络超时或服务繁忙'), {
          code: 'network_error',
          transient: true,
          retryable: true,
          accountId: cookieStoreId
        });
      }
      if (preQuota.authRequired || !preQuota.loggedIn) {
        throw Object.assign(Error('HeyGen 账号未登录或登录已过期'), {
          code: 'auth_required',
          retryable: true,
          accountId: cookieStoreId
        });
      }
      if (preQuota.isExhausted) {
        throw Object.assign(Error('HeyGen 本月 3 次免费额度已用完'), {
          code: 'quota_exhausted',
          retryable: true,
          quotaResetAt: preQuota.quotaResetAt,
          quota: preQuota,
          accountId: cookieStoreId
        });
      }

      // Snapshot recent project items before submission so we can reliably identify new video_id
      const beforeItemsRes = await listProjectItems(cookieStoreId).catch(() => ({ items: [] }));
      const beforeVideoIds = new Set(
        (beforeItemsRes.items || []).map(it => String(it?.id || it?.item_id || it?.video_id || '').trim()).filter(Boolean)
      );

      const groupId = String(existingGroupId || '').trim();
      const lookId = '';
      let videoId = '';

      // Auto-skip onboarding ONLY if preQuota.needsOnboarding (short temp tab, confirmed app.heygen.com URL before inject)
      if (preQuota.needsOnboarding && api?.tabs?.create) {
        let obTab = null;
        try {
          await ensureContentScript();
          obTab = await api.tabs.create({ url: HEYGEN_HOME_URL, cookieStoreId, active: false });
          activeWorkerTabs.add(obTab.id);
          await api.sessions?.setTabValue?.(obTab.id, 'bamWorker', '1')?.catch?.(() => {});
          await api.tabs.hide?.([obTab.id])?.catch?.(() => {});
          const obLoaded = await waitForTabComplete(obTab.id, 25000, isCancelled);
          if (obLoaded && HEYGEN_APP_URL_RE.test(String(obLoaded.url || ''))) {
            await withHeyGenTabActiveGuard(obTab.id, () => autoSkipHeyGenOnboarding(obTab.id));
          }
        } finally {
          if (obTab) {
            activeWorkerTabs.delete(obTab.id);
            await api.tabs.remove(obTab.id).catch(() => {});
          }
        }
      }

      // PURE REST PATH (zero Studio /create-v4/draft tab, zero DOM clicks, zero BAM_AutoPool group)
      checkCancel();
      const [audioRes, photoRef] = await Promise.all([
        uploadAudioRest(cookieStoreId, audio, { checkCancel, onProgress }),
        uploadPhotoForVideoRest(cookieStoreId, image, { checkCancel, onProgress })
      ]);
      checkCancel();

      onProgress?.({ stage: 'submit', detail: '通过 HeyGen REST API 提交视频生成任务…' });
      const submitRes = await submitAvatarVideoRest(cookieStoreId, {
        photoRef,
        audioUrl: audioRes.audioUrl,
        duration: audioRes.duration || audio.durationSec || 10,
        title: String(title || `BAM_${Date.now()}`).slice(0, 80),
        aspect,
        resolution: String(resolution || '').trim() || '720p',
        expressiveMotion,
        model,
        beforeVideoIds,
        checkCancel
      });
      videoId = submitRes.videoId;

      // Step G: Background API Poll (zero tabs open!)
      onProgress?.({ stage: 'polling', detail: `后台轮询成片 (${videoId})…`, videoId });
      const pollRes = await pollHeyGenVideo(cookieStoreId, videoId, { onProgress, isCancelled });

      // Fetch signed public CDN video URL (streamed directly by heygen-tasks without buffering 90MB in RAM)
      onProgress?.({ stage: 'downloading', detail: '获取成片直链并下载 MP4…', videoId });
      const shareRes = await heygenFetch(
        cookieStoreId,
        `/v1/pacific/collaboration/video.share?item_id=${encodeURIComponent(videoId)}`,
        { timeoutMs: 20000, noTabFallback: true }
      );
      const shareData = unwrapApiData(shareRes.json);
      const videoUrl = String(
        shareData.video_url
        || shareData.download_url
        || shareData.url
        || pollRes.item?.video_url
        || pollRes.item?.url
        || ''
      ).trim();
      log(videoUrl ? 'info' : 'warn', `video.share videoId=${videoId} status=${shareRes?.status || 0} ok=${Boolean(shareRes?.ok)} hasUrl=${Boolean(videoUrl)}`);

      if (!videoUrl) {
        throw Object.assign(Error('视频已完成但未获取到 video_url'), {
          code: 'missing_video_url',
          retryable: false,
          videoId
        });
      }

      // Refresh quota best-effort (skip 90MB RAM pre-download; heygen-tasks streams directly to local disk + cloudDeliver in parallel)
      const postQuota = await checkHeyGenAccount(cookieStoreId, { timeoutMs: 10000, noTabFallback: true }).catch(() => null);
      const quota = postQuota?.ok ? {
        quotaRemaining: postQuota.quotaRemaining,
        quotaLimit: postQuota.quotaLimit,
        quotaUsed: postQuota.quotaUsed,
        isExhausted: postQuota.isExhausted,
        quotaResetAt: postQuota.quotaResetAt,
        quotaMonth: postQuota.quotaMonth,
        photoAvatarSlotsRemain: postQuota.photoAvatarSlotsRemain,
        needsOnboarding: postQuota.needsOnboarding,
        quotaSource: 'api'
      } : {
        ...preQuota,
        quotaRemaining: Math.max(0, (preQuota.quotaRemaining || 1) - 1),
        quotaUsed: Math.min(preQuota.quotaLimit || 3, (preQuota.quotaUsed || 0) + 1),
        isExhausted: Math.max(0, (preQuota.quotaRemaining || 1) - 1) <= 0
      };

      return {
        ok: true,
        via: 'rest',
        videoId,
        videoUrl,
        groupId,
        lookId,
        quota
      };
    }

    // ---- 6) 14-Day Zero-Interference Session Keepalive ----
    async function keepAliveHeyGenSession(cookieStoreId, opts = {}) {
      if (!cookieStoreId) {
        return { ok: false, code: 'missing_account', error: '缺少账号容器 ID' };
      }
      if (!api?.tabs?.query || !api?.tabs?.create) {
        return { ok: false, code: 'no_tabs_api', error: 'tabs API 不可用' };
      }

      // Zero-interference guard: if user already has a visible/active app.heygen.com tab, DO NOT touch it
      const existingTabs = await api.tabs.query({ cookieStoreId }).catch(() => []);
      const visibleAppTab = existingTabs.find(t =>
        t && HEYGEN_APP_URL_RE.test(String(t.url || '')) && (!t.hidden || t.active)
      );
      if (visibleAppTab) {
        return { ok: true, skippedVisibleTab: true, tabId: visibleAppTab.id };
      }

      const timeoutMs = Math.max(3000, Number(opts.timeoutMs) || 12000);
      let tab = null;
      try {
        await ensureContentScript();
        tab = await api.tabs.create({ url: HEYGEN_HOME_URL, cookieStoreId, active: false });
        activeWorkerTabs.add(tab.id);
        await api.sessions?.setTabValue?.(tab.id, 'bamWorker', '1')?.catch?.(() => {});
        await api.tabs.hide?.([tab.id])?.catch?.(() => {});
        await api.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});

        return await withHeyGenTabActiveGuard(tab.id, async () => {
        const deadline = Date.now() + timeoutMs;
        let lastUrl = '';
        let verified = false;
        while (Date.now() < deadline) {
          const cur = await api.tabs.get(tab.id).catch(() => null);
          if (!cur) return { ok: false, code: 'tab_closed' };
          lastUrl = String(cur.url || '');
          if (HEYGEN_AUTH_URL_RE.test(lastUrl)) {
            return { ok: false, code: 'auth_required', url: lastUrl };
          }
          if (cur.status === 'complete' && HEYGEN_LOGGED_IN_URL_RE.test(lastUrl)) {
            const st = await inspectPageState(tab.id);
            if (st?.captchaHit) {
              return { ok: false, code: 'captcha_required', url: lastUrl };
            }
            if (st?.authHit) {
              return { ok: false, code: 'auth_required', url: lastUrl };
            }
            const acctRes = await heygenFetch(cookieStoreId, '/v1/pacific/account.get?include_ff=true', {
              tabId: tab.id,
              timeoutMs: 8000,
              noTabFallback: true
            });
            if (acctRes.status === 401 || acctRes.authRequired) {
              return { ok: false, code: 'auth_required', status: acctRes.status };
            }
            if (acctRes.ok && acctRes.status === 200) {
              verified = true;
              break;
            }
          }
          await sleep(450);
        }

        if (!verified) {
          if (HEYGEN_AUTH_URL_RE.test(lastUrl)) {
            return { ok: false, code: 'auth_required', url: lastUrl };
          }
          return { ok: false, code: 'keepalive_timeout', url: lastUrl };
        }

        // Pause 1.5s for refresh token / cookie persistence
        await sleep(1500);
        return { ok: true, refreshedAt: Date.now(), url: lastUrl };
        });
      } catch (err) {
        return { ok: false, code: 'keepalive_error', error: String(err && err.message || err) };
      } finally {
        if (tab) {
          activeWorkerTabs.delete(tab.id);
          await api.tabs.remove(tab.id).catch(() => {});
        }
      }
    }

    // ---- 7) 3-Branch Auto-Relogin (Same-Tab PKCE Google OAuth + Zero Plaintext Password Caching) ----
    function detectHeyGenAuthUrlIssue(rawUrl) {
      const urlStr = String(rawUrl || '');
      if (!urlStr) return null;
      let parsed = null;
      try { parsed = new URL(urlStr); } catch (_) {}
      const sp = parsed ? parsed.searchParams : null;
      const apiErrCode = String(sp?.get('api_error_code') || '').trim();
      const errParam = String(sp?.get('error') || sp?.get('error_code') || sp?.get('reason') || '').trim().toLowerCase();
      const hasLinkToken = Boolean(sp?.get('link_token') || /[?&#]link_token=/i.test(urlStr));
      const hasNeedMfa = Boolean(
        sp?.get('need_mfa') === '1'
        || sp?.get('need_mfa') === 'true'
        || /[?&#]need_mfa=(?:1|true)\b/i.test(urlStr)
        || /\/mfa(?:\/|\?|$)/i.test(parsed?.pathname || '')
      );

      // Hard unusable errors (never retryable)
      if (/sign_in_method_not_allowed/i.test(urlStr) || errParam === 'sign_in_method_not_allowed') {
        return {
          kind: 'unusable',
          code: 'sign_in_method_not_allowed',
          error: 'HeyGen 该账号不允许使用 Google 登录 (sign_in_method_not_allowed)'
        };
      }
      if (/account_deactivated/i.test(urlStr) || errParam === 'account_deactivated') {
        return {
          kind: 'unusable',
          code: 'account_deactivated',
          error: 'HeyGen 账号已停用 (account_deactivated)'
        };
      }
      if (/account_(?:suspended|disabled|banned)/i.test(urlStr)) {
        const m = urlStr.match(/account_(?:suspended|disabled|banned)/i);
        const code = (m ? m[0] : 'account_disabled').toLowerCase();
        return {
          kind: 'unusable',
          code,
          error: `HeyGen 账号不可用 (${code})`
        };
      }

      // Manual verification gates (NEVER bypass; keep tab open for human)
      if (apiErrCode === '401083' || /[?&#]api_error_code=401083\b/i.test(urlStr)) {
        return {
          kind: 'manual',
          code: 'api_error_code_401083',
          label: 'HeyGen 需要验证邮箱绑定 (401083)，请手动完成'
        };
      }
      if (hasLinkToken) {
        return {
          kind: 'manual',
          code: 'link_token_required',
          label: 'HeyGen 需要确认邮箱绑定 (link_token)，请手动完成'
        };
      }
      if (hasNeedMfa) {
        return {
          kind: 'manual',
          code: 'need_mfa',
          label: 'HeyGen 需要多因素验证 (MFA)，请手动完成'
        };
      }
      return null;
    }

    async function inspectHeyGenAuthGate(tabId) {
      return await execTab(tabId, `(() => {
        try {
          const href = String(location.href || '');
          const text = String(document.body?.innerText || '').replace(/\\s+/g, ' ').trim();
          const isTurnstileVisible = el => {
            if (!el) return false;
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0' || Number(cs.opacity) === 0) return false;
            const r = el.getBoundingClientRect();
            return r.width > 20 && r.height > 20;
          };
          const hasTurnstile = [...document.querySelectorAll('[id*="cf-turnstile"], iframe[src*="challenges.cloudflare.com"], .cf-turnstile')].some(isTurnstileVisible);
          const captchaHit = hasTurnstile || ${HEYGEN_CAPTCHA_RE.toString()}.test(text);
          const hasOtpInput = Boolean(document.querySelector('input[autocomplete="one-time-code"], input[name*="otp" i], input[name*="mfa" i]'))
            || document.querySelectorAll('input[maxlength="1"]').length >= 6;
          const mfaHit = /(?:two[- ]?factor|multi[- ]?factor|authenticator\\s+app|need_mfa|二步验证|双因素验证|多因素验证)/i.test(text);
          const hardUnusable = /(?:sign_in_method_not_allowed|sign[- ]?in\\s+method\\s+(?:is\\s+)?not\\s+allowed)/i.test(text)
            ? 'sign_in_method_not_allowed'
            : (/(?:account_deactivated|account\\s+(?:has\\s+been\\s+)?deactivated)/i.test(text)
              ? 'account_deactivated'
              : (/(?:account\\s+(?:has\\s+been\\s+)?(?:suspended|banned|disabled))/i.test(text) ? 'account_suspended' : ''));
          let callbackSearch = '';
          try {
            const hs = window.history && window.history.state;
            if (hs && typeof hs.hgCallbackSearch === 'string') callbackSearch = hs.hgCallbackSearch;
          } catch (_) {}
          return {
            url: href,
            callbackSearch,
            hasTurnstile,
            captchaHit,
            hasOtpInput,
            mfaHit,
            hardUnusable,
            textSample: text.slice(0, 500)
          };
        } catch (err) {
          return { error: String(err && err.message || err) };
        }
      })()`, 8000).catch(() => null);
    }

    function parseHeyGenCallbackParams(rawUrl, callbackSearch = '') {
      const merged = new URLSearchParams();
      try {
        const u = new URL(String(rawUrl || ''));
        for (const [k, v] of u.searchParams.entries()) merged.set(k, v);
      } catch (_) {}
      if (callbackSearch && typeof callbackSearch === 'string') {
        try {
          const cs = new URLSearchParams(callbackSearch.startsWith('?') ? callbackSearch.slice(1) : callbackSearch);
          for (const [k, v] of cs.entries()) {
            if (!merged.has(k) || !merged.get(k)) merged.set(k, v);
          }
        } catch (_) {}
      }
      return {
        login: String(merged.get('login') || '').trim().toLowerCase(),
        success: String(merged.get('success') || '').trim().toLowerCase(),
        isNew: String(merged.get('is_new') || '').trim().toLowerCase(),
        errorCode: String(merged.get('error_code') || '').trim().toLowerCase(),
        errorStage: String(merged.get('error_stage') || '').trim().toLowerCase(),
        apiErrorCode: String(merged.get('api_error_code') || '').trim(),
        error: String(merged.get('error') || '').trim(),
        linkToken: String(merged.get('link_token') || '').trim(),
        needMfa: String(merged.get('need_mfa') || '').trim().toLowerCase()
      };
    }

    const TRANSIENT_OAUTH_ERROR_RE = /^(?:nonce_missing|nonce_mismatch|invalid_state|state_already_used)$/i;
    const UNUSABLE_OAUTH_ERROR_RE = /^(?:sign_in_method_not_allowed|account_deactivated|account_suspended|account_disabled|account_banned)$/i;

    async function autoLoginHeyGen(cookieStoreId, cred = {}, opts = {}) {
      if (!cookieStoreId) {
        return { ok: false, code: 'missing_account', error: '缺少账号容器 ID' };
      }
      const email = String(cred?.email || '').trim();
      const password = String(cred?.password || '');
      const totpSecret = String(cred?.totpSecret || cred?.twoFactorCode || '').trim();
      const rawLoginType = String(cred?.loginType || '').trim().toLowerCase();

      // Branch 3: explicit email_otp (or explicit email_pwd with no password) -> stop immediately
      if (rawLoginType === 'email_otp' || (rawLoginType === 'email_pwd' && !password)) {
        return { ok: false, code: 'otp_required', loginType: 'email_otp' };
      }

      const isGoogle = rawLoginType === 'google'
        || rawLoginType === 'unknown'
        || (!rawLoginType && (/@gmail\.com$/i.test(email) || !password));
      const loginType = isGoogle ? 'google' : 'email_pwd';

      if (!api?.tabs?.create) {
        return { ok: false, code: 'no_tabs_api', error: 'tabs API 不可用' };
      }

      let tab = null;
      let keepTabOpen = false;

      const handoffToManual = async (code, label, lt = loginType) => {
        keepTabOpen = true;
        if (tab) {
          await root.BAMFlowLogin?.showManualVerification?.(api, tab.id, { label }).catch(() => {});
        }
        return { ok: false, manual: true, code, loginType: lt, error: label, tabId: tab?.id || null };
      };

      try {
        await ensureContentScript();

        // Branch 1: Same-tab PKCE Google OAuth via official oauth_start (zero GSI iframe, zero popup)
        if (isGoogle) {
          tab = await api.tabs.create({ url: HEYGEN_GOOGLE_OAUTH_START_URL, cookieStoreId, active: false });
          activeWorkerTabs.add(tab.id);
          await api.sessions?.setTabValue?.(tab.id, 'bamWorker', '1')?.catch?.(() => {});
          await api.tabs.hide?.([tab.id])?.catch?.(() => {});
          await api.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
          return await withHeyGenTabActiveGuard(tab.id, async () => {

          const onStep = msg => {
            log('info', `autoLogin(google): ${msg}`);
            try { opts?.onStep?.(msg); } catch (_) {}
          };
          const googleCred = { email, password, twoFactorCode: totpSecret, totpSecret };
          const doneWhen = url => {
            const s = String(url || '');
            return HEYGEN_LOGGED_IN_URL_RE.test(s)
              || /^https:\/\/api2\.heygen\.com\/v1\/pacific\/google\/oauth_callback\b/i.test(s)
              || /^https:\/\/auth\.heygen\.com\//i.test(s);
          };

          const safeUrl = s => String(s || '').split(/[?#]/)[0].slice(0, 160);
          let delegated = false;
          let transientRetries = 0;
          let lastLoggedUrl = '';
          const totalDeadline = Date.now() + 90000;
          while (Date.now() < totalDeadline) {
            const cur = await api.tabs.get(tab.id).catch(() => null);
            if (!cur) return { ok: false, code: 'tab_closed', loginType: 'google', error: 'HeyGen 登录标签页被关闭' };
            const u = String(cur.url || '');
            if (u && u !== lastLoggedUrl) {
              lastLoggedUrl = u;
              log('info', `autoLogin(google) nav [${cookieStoreId}]: ${safeUrl(u)}`);
            }

            // Check URL-level hard errors & manual verification gates first
            const urlIssue = detectHeyGenAuthUrlIssue(u);
            if (urlIssue?.kind === 'unusable') {
              log('warn', `autoLogin(google) unusable URL [${cookieStoreId}]: code=${urlIssue.code} url=${safeUrl(u)}`);
              return { ok: false, unusable: true, code: urlIssue.code, loginType: 'google', error: urlIssue.error };
            }
            if (urlIssue?.kind === 'manual') {
              log('warn', `autoLogin(google) manual gate URL [${cookieStoreId}]: code=${urlIssue.code} url=${safeUrl(u)}`);
              return await handoffToManual(urlIssue.code, urlIssue.label, 'google');
            }

            // Delegate accounts.google.com to BAMFlowLogin.runFlowLogin with leaseHeld: true & allowNoCreds: true
            if (/^https:\/\/accounts\.google\.com\//i.test(u)) {
              if (delegated) {
                return await handoffToManual('google_reprompt', 'Google 需要重新验证或选择账号，请手动完成', 'google');
              }
              if (typeof root.BAMFlowLogin?.runFlowLogin !== 'function') {
                return await handoffToManual('google_login_required', 'Google 登录模块不可用，请手动登录', 'google');
              }
              delegated = true;
              const loginRes = await root.BAMFlowLogin.runFlowLogin(
                api,
                tab.id,
                googleCred,
                onStep,
                {
                  allowNoCreds: true,
                  leaseHeld: true,
                  doneWhen,
                  fallbackHomeUrl: HEYGEN_GOOGLE_OAUTH_START_URL,
                  platform: 'heygen',
                  containerId: cookieStoreId
                }
              ).catch(err => ({ ok: false, error: String(err && err.message || err) }));

              if (loginRes?.unusable) {
                log('warn', `autoLogin(google) google unusable [${cookieStoreId}]: ${loginRes.unusable}`);
                return {
                  ok: false,
                  unusable: true,
                  code: 'google_account_unusable',
                  loginType: 'google',
                  error: String(loginRes.unusable)
                };
              }
              if (loginRes?.manual) {
                const label = typeof loginRes.manual === 'string' ? loginRes.manual : 'Google 登录需要人工验证，请手动完成';
                log('warn', `autoLogin(google) google manual [${cookieStoreId}]: ${label}`);
                return await handoffToManual(loginRes.needCreds ? 'need_creds' : 'google_manual_required', label, 'google');
              }
              if (!loginRes?.ok) {
                const afterTab = await api.tabs.get(tab.id).catch(() => null);
                const afterUrl = String(afterTab?.url || '');
                if (!doneWhen(afterUrl)) {
                  log('warn', `autoLogin(google) google failed [${cookieStoreId}]: code=${loginRes?.code || 'google_login_failed'} error=${loginRes?.error || ''} url=${safeUrl(afterUrl)}`);
                  return {
                    ok: false,
                    code: loginRes?.code || 'google_login_failed',
                    loginType: 'google',
                    error: loginRes?.error || 'Google 自动登录未完成'
                  };
                }
              }
              await sleep(400);
              continue;
            }

            // Follow oauth_callback -> auth.heygen.com/callback -> app.heygen.com/*
            if (/^https:\/\/api2\.heygen\.com\/v1\/pacific\/google\/oauth_(?:start|callback)\b/i.test(u)) {
              if (cur.status === 'complete') {
                const bodyText = await execTab(tab.id, `String(document.body?.innerText || '')`, 5000).catch(() => '');
                if (/400140|Daily\s+rate\s+limit\s+exceeded/i.test(String(bodyText || ''))) {
                  log('warn', `autoLogin(google) IP rate limited (400140) [${cookieStoreId}] on ${safeUrl(u)}`);
                  return {
                    ok: false,
                    code: 'ip_rate_limited',
                    loginType: 'google',
                    error: '当前代理 IP 触发 HeyGen 登录日限流 (400140)，请切换代理节点后重试'
                  };
                }
              }
              await sleep(400);
              continue;
            }

            if (/^https:\/\/auth\.heygen\.com\//i.test(u)) {
              const isCallbackPath = /^https:\/\/auth\.heygen\.com\/callback\b/i.test(u);
              const gate = (cur.status === 'complete' || isCallbackPath)
                ? await inspectHeyGenAuthGate(tab.id)
                : null;

              if (isCallbackPath) {
                const cb = parseHeyGenCallbackParams(u, gate?.callbackSearch || '');
                log('info', `autoLogin(google) callback [${cookieStoreId}]: login=${cb.login || '-'} is_new=${cb.isNew || '-'} error_code=${cb.errorCode || '-'} stage=${cb.errorStage || '-'} api_err=${cb.apiErrorCode || '-'} err=${cb.error || '-'}`);

                if (cb.apiErrorCode === '401083') {
                  return await handoffToManual('api_error_code_401083', 'HeyGen 需要验证邮箱绑定 (401083)，请手动完成', 'google');
                }
                if (cb.linkToken) {
                  return await handoffToManual('link_token_required', 'HeyGen 需要确认邮箱绑定 (link_token)，请手动完成', 'google');
                }
                if (cb.needMfa === '1' || cb.needMfa === 'true') {
                  return await handoffToManual('need_mfa', 'HeyGen 需要多因素验证 (MFA)，请手动完成', 'google');
                }
                if (cb.login === 'false' || cb.errorCode) {
                  if (TRANSIENT_OAUTH_ERROR_RE.test(cb.errorCode) && transientRetries < 1) {
                    transientRetries += 1;
                    delegated = false;
                    log('warn', `autoLogin(google) transient callback error [${cookieStoreId}]: ${cb.errorCode}, retrying oauth_start (${transientRetries}/1)`);
                    await api.tabs.update(tab.id, { url: HEYGEN_GOOGLE_OAUTH_START_URL }).catch(() => {});
                    await sleep(600);
                    continue;
                  }
                  if (UNUSABLE_OAUTH_ERROR_RE.test(cb.errorCode)) {
                    log('warn', `autoLogin(google) unusable callback [${cookieStoreId}]: ${cb.errorCode}`);
                    return {
                      ok: false,
                      unusable: true,
                      code: cb.errorCode,
                      loginType: 'google',
                      error: cb.error || `HeyGen 账号不可用 (${cb.errorCode})`
                    };
                  }
                  const errCode = cb.errorCode || cb.apiErrorCode || 'oauth_callback_failed';
                  const errMsg = cb.error || `HeyGen 回调失败 (${errCode}${cb.errorStage ? '/' + cb.errorStage : ''})`;
                  log('warn', `autoLogin(google) callback failed [${cookieStoreId}]: code=${errCode} error=${errMsg}`);
                  return {
                    ok: false,
                    code: errCode,
                    loginType: 'google',
                    error: errMsg
                  };
                }
              }

              if (cur.status === 'complete' && gate) {
                if (gate.hardUnusable) {
                  log('warn', `autoLogin(google) hardUnusable DOM [${cookieStoreId}]: ${gate.hardUnusable}`);
                  return {
                    ok: false,
                    unusable: true,
                    code: gate.hardUnusable,
                    loginType: 'google',
                    error: `HeyGen 账号不可用 (${gate.hardUnusable})`
                  };
                }
                if (gate.captchaHit || gate.hasTurnstile) {
                  log('warn', `autoLogin(google) visible Turnstile/captcha [${cookieStoreId}] on ${safeUrl(u)}`);
                  return await handoffToManual('captcha_required', 'HeyGen 遇到人机验证 (Turnstile)，请手动完成', 'google');
                }
                if (gate.mfaHit || gate.hasOtpInput) {
                  log('warn', `autoLogin(google) MFA/OTP gate [${cookieStoreId}] on ${safeUrl(u)}`);
                  return await handoffToManual('need_mfa', 'HeyGen 需要验证码/MFA，请手动完成', 'google');
                }
              }
              await sleep(500);
              continue;
            }

            // Landed on app.heygen.com/*
            if (HEYGEN_LOGGED_IN_URL_RE.test(u)) {
              if (HEYGEN_ONBOARDING_URL_RE.test(u)) {
                log('info', `autoLogin(google) onboarding detected [${cookieStoreId}], auto-skipping`);
                await waitForTabComplete(tab.id, 15000).catch(() => null);
                await autoSkipHeyGenOnboarding(tab.id).catch(() => null);
              }
              // Verify session using pure container-cookie check (NO tabId) so mid-load/redirect fetchInsideTab never fails
              let verified = null;
              for (let attempt = 0; attempt < 5; attempt++) {
                if (attempt > 0) await sleep(1500);
                else await sleep(600);
                verified = await checkHeyGenAccount(cookieStoreId, { noTabFallback: true }).catch(() => null);
                if (verified?.ok) break;
              }
              if (verified?.ok) {
                log('info', `autoLogin(google) verified [${cookieStoreId}]: email=${verified.email || '-'} quota=${verified.quotaRemaining}/${verified.quotaLimit}`);
                return {
                  ok: true,
                  loginType: 'google',
                  status: verified.status || (verified.isExhausted ? 'quota_exhausted' : 'ready'),
                  email: verified.email || email || '',
                  quotaRemaining: verified.quotaRemaining,
                  quotaLimit: verified.quotaLimit,
                  quotaUsed: verified.quotaUsed,
                  quotaResetAt: verified.quotaResetAt,
                  isExhausted: verified.isExhausted,
                  onboardingDone: verified.onboardingDone,
                  photoAvatarSlotsRemain: verified.photoAvatarSlotsRemain
                };
              }
              log('warn', `autoLogin(google) session_verify_failed [${cookieStoreId}]: error=${verified?.error || 'unknown'} url=${safeUrl(u)}`);
              return {
                ok: false,
                code: 'session_verify_failed',
                loginType: 'google',
                error: verified?.error || 'HeyGen 会话校验失败'
              };
            }

            if (cur.status === 'complete' && HEYGEN_DOMAIN_URL_RE.test(u)) {
              const gate = await inspectHeyGenAuthGate(tab.id);
              if (gate?.captchaHit || gate?.hasTurnstile) {
                return await handoffToManual('captcha_required', 'HeyGen 遇到人机验证 (Turnstile)，请手动完成', 'google');
              }
            }
            await sleep(500);
          }

          log('warn', `autoLogin(google) timeout [${cookieStoreId}]: lastUrl=${safeUrl(lastLoggedUrl)}`);
          return { ok: false, code: 'google_login_timeout', loginType: 'google', error: 'HeyGen Google 自动登录超时' };
          });
        }

        // Branch 2: Non-Google email + password login
        if (!email || !password) {
          return { ok: false, code: 'otp_required', loginType: 'email_otp' };
        }

        tab = await api.tabs.create({ url: HEYGEN_LOGIN_URL, cookieStoreId, active: false });
        activeWorkerTabs.add(tab.id);
        await api.sessions?.setTabValue?.(tab.id, 'bamWorker', '1')?.catch?.(() => {});
        await api.tabs.hide?.([tab.id])?.catch?.(() => {});
        await api.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
        return await withHeyGenTabActiveGuard(tab.id, async () => {

        const loaded = await waitForTabComplete(tab.id, 20000);
        await sleep(800);
        const curUrl0 = String(loaded?.url || '');
        if (HEYGEN_LOGGED_IN_URL_RE.test(curUrl0)) {
          if (HEYGEN_ONBOARDING_URL_RE.test(curUrl0)) {
            await autoSkipHeyGenOnboarding(tab.id).catch(() => null);
          }
          await sleep(800);
          const verified = await checkHeyGenAccount(cookieStoreId, { tabId: tab.id, noTabFallback: true }).catch(() => null);
          return {
            ok: true,
            loginType: 'email_pwd',
            alreadyLoggedIn: true,
            email: verified?.email || email,
            quotaRemaining: verified?.quotaRemaining,
            quotaLimit: verified?.quotaLimit,
            status: verified?.status || 'ready'
          };
        }

        const st0 = await inspectHeyGenAuthGate(tab.id);
        if (st0?.captchaHit || st0?.hasTurnstile) {
          return await handoffToManual('captcha_required', 'HeyGen 遇到人机验证 (Turnstile)，请手动完成', 'email_pwd');
        }

        await domFillTextInput(tab.id, email, {
          selector: 'input[type="email"], input[name*="email" i], input[autocomplete="email"], input[type="text"]'
        });
        await sleep(300);

        // Check if password input is already visible; if not, click Continue/Next first (2-step login)
        const hasPwdNow = await execTab(tab.id, `(() => {
          const p = document.querySelector('input[type="password"]');
          if (!p) return false;
          const r = p.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })()`, 5000).catch(() => false);

        if (!hasPwdNow) {
          await domWaitAndClick(tab.id, '(?:continue|next|继续|繼續|下一步|sign\\s+in|log\\s+in|登录|登入)', 6000);
          await sleep(1000);
        }

        // Check immediately if HeyGen switched to 6-digit email OTP or Turnstile
        const otpCheck1 = await execTab(tab.id, `(() => {
          const txt = String(document.body?.innerText || '');
          const hasTurnstile = Boolean(document.querySelector('[id*="cf-turnstile"], iframe[src*="challenges.cloudflare.com"], .cf-turnstile'));
          const hasOtpInput = Boolean(document.querySelector('input[autocomplete="one-time-code"], input[name*="otp" i], input[name*="code" i]'))
            || document.querySelectorAll('input[maxlength="1"]').length >= 6;
          return {
            otp: hasOtpInput || ${HEYGEN_OTP_RE.toString()}.test(txt),
            captcha: hasTurnstile || ${HEYGEN_CAPTCHA_RE.toString()}.test(txt)
          };
        })()`, 6000).catch(() => null);
        if (otpCheck1?.captcha) {
          return await handoffToManual('captcha_required', 'HeyGen 遇到人机验证 (Turnstile)，请手动完成', 'email_pwd');
        }
        if (otpCheck1?.otp) return { ok: false, code: 'otp_required', loginType: 'email_otp' };

        await domFillTextInput(tab.id, password, {
          selector: 'input[type="password"]'
        });
        await sleep(300);
        await domWaitAndClick(tab.id, '(?:sign\\s+in|log\\s+in|continue|submit|登录|登入|提交)', 8000);

        const loginDeadline = Date.now() + 15000;
        while (Date.now() < loginDeadline) {
          await sleep(600);
          const cur = await api.tabs.get(tab.id).catch(() => null);
          if (!cur) return { ok: false, code: 'tab_closed', loginType: 'email_pwd' };
          const u = String(cur.url || '');
          const urlIssue = detectHeyGenAuthUrlIssue(u);
          if (urlIssue?.kind === 'unusable') {
            return { ok: false, unusable: true, code: urlIssue.code, loginType: 'email_pwd', error: urlIssue.error };
          }
          if (urlIssue?.kind === 'manual') {
            return await handoffToManual(urlIssue.code, urlIssue.label, 'email_pwd');
          }
          if (HEYGEN_LOGGED_IN_URL_RE.test(u)) {
            if (HEYGEN_ONBOARDING_URL_RE.test(u)) {
              await autoSkipHeyGenOnboarding(tab.id).catch(() => null);
            }
            await sleep(800);
            const verified = await checkHeyGenAccount(cookieStoreId, { tabId: tab.id, noTabFallback: true }).catch(() => null);
            return {
              ok: true,
              loginType: 'email_pwd',
              email: verified?.email || email,
              quotaRemaining: verified?.quotaRemaining,
              quotaLimit: verified?.quotaLimit,
              status: verified?.status || 'ready'
            };
          }
          const chk = await execTab(tab.id, `(() => {
            const txt = String(document.body?.innerText || '');
            const hasTurnstile = Boolean(document.querySelector('[id*="cf-turnstile"], iframe[src*="challenges.cloudflare.com"], .cf-turnstile'));
            const hasOtpInput = Boolean(document.querySelector('input[autocomplete="one-time-code"], input[name*="otp" i]'))
              || document.querySelectorAll('input[maxlength="1"]').length >= 6;
            return {
              otp: hasOtpInput || ${HEYGEN_OTP_RE.toString()}.test(txt),
              captcha: hasTurnstile || ${HEYGEN_CAPTCHA_RE.toString()}.test(txt)
            };
          })()`, 6000).catch(() => null);
          if (chk?.captcha) {
            return await handoffToManual('captcha_required', 'HeyGen 遇到人机验证 (Turnstile)，请手动完成', 'email_pwd');
          }
          if (chk?.otp) return { ok: false, code: 'otp_required', loginType: 'email_otp' };
        }

        return { ok: false, code: 'auth_required', loginType: 'email_pwd' };
        });
      } catch (err) {
        return { ok: false, code: 'auto_login_error', loginType, error: String(err && err.message || err) };
      } finally {
        if (tab) {
          activeWorkerTabs.delete(tab.id);
          if (!keepTabOpen) {
            await api.tabs.remove(tab.id).catch(() => {});
          }
        }
      }
    }

    async function openHeyGenAccountTab(cookieStoreId, url = HEYGEN_HOME_URL) {
      if (!cookieStoreId || !api?.tabs?.create) return null;
      const existing = await findExistingHeyGenTab(cookieStoreId);
      if (existing) {
        await api.tabs.update(existing.id, { active: true }).catch(() => {});
        if (existing.windowId != null && api.windows?.update) {
          await api.windows.update(existing.windowId, { focused: true }).catch(() => {});
        }
        return existing;
      }
      return await api.tabs.create({ url, cookieStoreId, active: true });
    }

    async function closeHeyGenAccountTab(cookieStoreId) {
      if (!cookieStoreId || !api?.tabs?.query) return { closed: 0 };
      const tabs = await api.tabs.query({ cookieStoreId }).catch(() => []);
      const targets = tabs.filter(t => HEYGEN_DOMAIN_URL_RE.test(String(t.url || '')));
      let closed = 0;
      for (const t of targets) {
        activeWorkerTabs.delete(t.id);
        await api.tabs.remove(t.id).catch(() => {});
        closed += 1;
      }
      return { closed };
    }

    return {
      hasHeyGenSessionCookies,
      heygenFetch,
      checkHeyGenAccount,
      extractLookList,
      findAutoPoolGroup,
      ensureFreshPhotoLook,
      uploadAudioRest,
      uploadPhotoForVideoRest,
      submitAvatarVideoRest,
      unifyHeyGenLanguage,
      autoSkipHeyGenOnboarding,
      runHeyGenVideoJob,
      pollHeyGenVideo,
      downloadHeyGenVideo,
      keepAliveHeyGenSession,
      autoLoginHeyGen,
      openHeyGenAccountTab,
      closeHeyGenAccountTab,
      computeHeyGenQuota,
      nextUtcMonthStartMs,
      HEYGEN_GOOGLE_OAUTH_START_URL,
      HEYGEN_PAYWALL_RE,
      HEYGEN_MODE_STANDARD_RE,
      HEYGEN_EXPRESSIVE_RE,
      isBusyTab: tabId => activeWorkerTabs.has(tabId)
    };
  }

  root.BAMHeyGenWeb = {
    createHeyGenWeb,
    computeHeyGenQuota,
    nextUtcMonthStartMs,
    HEYGEN_GOOGLE_OAUTH_START_URL,
    HEYGEN_PAYWALL_RE,
    HEYGEN_MODE_STANDARD_RE,
    HEYGEN_EXPRESSIVE_RE
  };
})(typeof globalThis === 'object' ? globalThis : this);
