/* Pure data helpers shared by background and UI (no browser calls). */
(function (root) {
  'use strict';
  const UNGROUPED = '_ungrouped';
  const colors = ['blue', 'purple', 'turquoise', 'orange', 'green', 'pink', 'red', 'yellow'];
  const icons = ['circle', 'briefcase', 'cart', 'dollar', 'fingerprint', 'gift'];
  const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const id = () => `g_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
  const uid = () => `u_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const containerNoOf = cid => {
    const s = String(cid || '');
    const m = /^firefox-container-(\d+)$/i.exec(s) || /(\d+)$/.exec(s);
    return m ? m[1] : '';
  };
  const normalize = raw => {
    const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const seen = new Set();
    const groups = Array.isArray(data.groups)
      ? data.groups
          .filter(g => g && typeof g.id === 'string' && g.id.trim() && typeof g.name === 'string' && (g.id === UNGROUPED || g.name.trim()) && !seen.has(g.id) && seen.add(g.id))
          .map(g => ({ id: g.id, name: g.id === UNGROUPED ? '未分组' : g.name.trim() }))
      : [];
    if (!groups.some(g => g.id === UNGROUPED)) groups.unshift({ id: UNGROUPED, name: '未分组' });
    else groups.find(g => g.id === UNGROUPED).name = '未分组';
    const rawAccounts = data.accounts && typeof data.accounts === 'object' && !Array.isArray(data.accounts) ? data.accounts : {};
    const accounts = Object.fromEntries(
      Object.entries(rawAccounts)
        .filter(([k, v]) => k && !BAD_KEYS.has(k) && v && typeof v === 'object' && !Array.isArray(v))
        .map(([k, v]) => {
          const copy = { ...v };
          if ('vaultUid' in copy) {
            if (typeof copy.vaultUid === 'string' && copy.vaultUid.trim()) copy.vaultUid = copy.vaultUid.trim();
            else delete copy.vaultUid;
          }
          if ('authType' in copy) {
            if (copy.authType !== 'auto' && copy.authType !== 'google' && copy.authType !== 'third_party_email') {
              delete copy.authType;
            }
          }
          if ('hasGoogleCookie' in copy) {
            copy.hasGoogleCookie = !!copy.hasGoogleCookie;
          }
          if ('detectedAuthType' in copy) {
            if (copy.detectedAuthType !== 'google' && copy.detectedAuthType !== 'third_party_email' && copy.detectedAuthType !== 'unknown') {
              delete copy.detectedAuthType;
            }
          }
          if ('platforms' in copy) {
            if (Array.isArray(copy.platforms)) {
              const seenP = new Set();
              copy.platforms = copy.platforms
                .map(p => canonicalPlatform(p))
                .filter(p => p && !seenP.has(p) && seenP.add(p));
            } else {
              delete copy.platforms;
            }
          }
          if ('platformsMigratedV1' in copy) {
            copy.platformsMigratedV1 = !!copy.platformsMigratedV1;
          }
          return [k, copy];
        })
    );
    const validPresets = Array.isArray(data.urlPresets)
      ? data.urlPresets.filter(p => p && typeof p === 'object' && typeof p.id === 'string' && p.id && typeof p.name === 'string' && typeof p.url === 'string').map(p => ({ id: p.id, name: p.name, url: p.url }))
      : [];
    const urlPresets = validPresets.length ? validPresets : [{ id: 'default', name: '默认网址', url: 'https://flow.google.com/' }];
    return {
      groups,
      accounts,
      urlPresets,
      homeUrl: typeof data.homeUrl === 'string' ? data.homeUrl : '',
      homeUrlCleared1: !!data.homeUrlCleared1,
      platformsMigratedV1: !!data.platformsMigratedV1,
      interval: Number.isFinite(data.interval) ? Math.max(0, Math.min(5000, data.interval)) : 250
    };
  };
  function organize(containers, prefs) {
    const groups = prefs.groups;
    const knownGroups = new Set(groups.map(g => g.id));
    const items = containers.map((c, i) => {
      const meta = prefs.accounts[c.cookieStoreId] || {};
      return {
        id: c.cookieStoreId,
        containerNo: containerNoOf(c.cookieStoreId),
        vaultUid: typeof meta.vaultUid === 'string' && meta.vaultUid ? meta.vaultUid : '',
        name: c.name,
        label: typeof meta.label === 'string' && meta.label ? meta.label : c.name,
        color: c.color || 'blue',
        icon: c.icon || 'circle',
        groupId: knownGroups.has(meta.groupId) ? meta.groupId : UNGROUPED,
        order: Number.isFinite(meta.order) ? meta.order : 100000 + i
      };
    });
    const groupOrder = new Map(groups.map((g, i) => [g.id, i]));
    items.sort((a, b) => groupOrder.get(a.groupId) - groupOrder.get(b.groupId) || a.order - b.order || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    return { groups, items };
  }
  function rearrange(prefs, accountIds, groupId, beforeId, list) {
    const next = normalize(prefs);
    const uniqueIds = [...new Set(accountIds)];
    const selected = new Set(uniqueIds);
    const groupItems = list.filter(a => a.groupId === groupId && !selected.has(a.id)).map(a => a.id);
    const pos = beforeId ? groupItems.indexOf(beforeId) : -1;
    groupItems.splice(pos < 0 ? groupItems.length : pos, 0, ...uniqueIds);
    const targetGroup = (next.groups || []).find(g => g.id === groupId);
    const autoFlowPaid = Boolean(targetGroup && isFlowPaidGroupName(targetGroup.name));
    groupItems.forEach((x, i) => {
      const prev = next.accounts[x] || {};
      const updated = { ...prev, groupId, order: i };
      if (autoFlowPaid && selected.has(x)) {
        const effAuth = resolveAuthType(x, { prefs: next, email: prev.email, hasGoogleCookie: prev.hasGoogleCookie });
        if (isEligible(effAuth, 'flow_paid')) {
          const prevPlats = Array.isArray(prev.platforms)
            ? prev.platforms.map(p => canonicalPlatform(p)).filter(Boolean)
            : [];
          if (!prevPlats.includes('flow_paid')) {
            updated.platforms = [...prevPlats, 'flow_paid'];
          }
          updated.platformsMigratedV1 = true;
        }
      }
      next.accounts[x] = updated;
    });
    return next;
  }
  const FORBIDDEN_SCHEME_RE = /^(?:javascript|vbscript|data|blob|file|about|chrome|moz-extension|view-source|mailto|tel|ftp|ws|wss):/i;
  function safeUrl(text) {
    let s = String(text || '').trim();
    if (!s) throw new Error('请输入网址');
    if (FORBIDDEN_SCHEME_RE.test(s)) throw new Error('只能打开 http / https 网页');
    if (!/^https?:\/\//i.test(s)) {
      if (/^[a-z][a-z0-9+.-]*:(?!\d+(?:[/?#]|$))/i.test(s)) throw new Error('只能打开 http / https 网页');
      s = 'https://' + s;
    }
    const u = new URL(s);
    if (!['http:', 'https:'].includes(u.protocol) || !u.hostname) throw new Error('只能打开 http / https 网页');
    return u.href;
  }
  function emailKey(rawEmail) {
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
  function identityKey(username, scope = '') {
    const mk = emailKey(username);
    if (mk) return `mail:${mk}`;
    const userLower = String(username || '').trim().toLowerCase();
    if (!userLower) return '';
    const scopeLower = String(scope || '').trim().toLowerCase();
    return `acct:${scopeLower}:${userLower}`;
  }
  const containerCoordinator = (() => {
    const providers = new Map();
    const busyTabsByTabId = new Map();       // tabId (number) -> Set<owner>
    const busyContainersByCid = new Map();   // cookieStoreId (string) -> Set<owner>
    const EMAIL_CACHE_TTL_MS = 250;
    let emailCache = null;
    let emailCacheAt = 0;
    const invalidateEmailCache = () => {
      emailCache = null;
      emailCacheAt = 0;
    };
    const normalizeTabId = raw => {
      const n = Number(raw);
      return Number.isInteger(n) && n >= 0 ? n : null;
    };
    const readTabIds = rawTabIds => {
      const out = new Set();
      if (rawTabIds && typeof rawTabIds !== 'string' && typeof rawTabIds[Symbol.iterator] === 'function') {
        for (const x of rawTabIds) {
          const tid = normalizeTabId(x);
          if (tid !== null) out.add(tid);
        }
      }
      return out;
    };
    const readProvider = getterFn => {
      try {
        const snap = typeof getterFn === 'function' ? getterFn() : null;
        if (!snap || typeof snap !== 'object') return { busyIds: new Set(), busyTabIds: new Set(), emailsById: {} };
        const busyIds = new Set();
        const rawBusy = snap.busyIds;
        if (rawBusy && typeof rawBusy !== 'string' && typeof rawBusy[Symbol.iterator] === 'function') {
          for (const x of rawBusy) if (x) busyIds.add(String(x));
        }
        const busyTabIds = readTabIds(snap.busyTabIds || snap.tabIds);
        const emailsById = {};
        const rawEmails = snap.emailsById || snap.emailMap || snap.emails || null;
        if (rawEmails instanceof Map) {
          for (const [k, v] of rawEmails.entries()) {
            if (k && typeof v === 'string' && v.trim()) emailsById[String(k)] = v.trim();
          }
        } else if (rawEmails && typeof rawEmails === 'object') {
          for (const k in rawEmails) {
            if (!Object.prototype.hasOwnProperty.call(rawEmails, k)) continue;
            const v = rawEmails[k];
            if (k && typeof v === 'string' && v.trim()) emailsById[String(k)] = v.trim();
          }
        }
        return { busyIds, busyTabIds, emailsById };
      } catch (_) {
        return { busyIds: new Set(), busyTabIds: new Set(), emailsById: {} };
      }
    };
    const readProviderBusyLive = getterFn => {
      try {
        const snap = typeof getterFn === 'function' ? getterFn() : null;
        if (!snap || typeof snap !== 'object') return { busyIds: new Set(), busyTabIds: new Set(), rawEmails: null };
        const busyIds = new Set();
        const rawBusy = snap.busyIds;
        if (rawBusy && typeof rawBusy !== 'string' && typeof rawBusy[Symbol.iterator] === 'function') {
          for (const x of rawBusy) if (x) busyIds.add(String(x));
        }
        const busyTabIds = readTabIds(snap.busyTabIds || snap.tabIds);
        const rawEmails = snap.emailsById || snap.emailMap || snap.emails || null;
        return { busyIds, busyTabIds, rawEmails };
      } catch (_) {
        return { busyIds: new Set(), busyTabIds: new Set(), rawEmails: null };
      }
    };
    const lookupRawEmail = (rawEmails, cid) => {
      if (!rawEmails || !cid) return '';
      if (rawEmails instanceof Map) {
        const v = rawEmails.get(cid);
        return typeof v === 'string' ? v.trim() : '';
      }
      if (typeof rawEmails === 'object') {
        const v = rawEmails[cid];
        return typeof v === 'string' ? v.trim() : '';
      }
      return '';
    };
    const readAllEmailsCached = () => {
      const nowMs = Date.now();
      if (emailCache && nowMs >= emailCacheAt && (nowMs - emailCacheAt) < EMAIL_CACHE_TTL_MS) {
        return emailCache;
      }
      const allEmails = {};
      for (const fn of providers.values()) {
        const snap = readProvider(fn);
        for (const cid in snap.emailsById) {
          if (!Object.prototype.hasOwnProperty.call(snap.emailsById, cid)) continue;
          const em = snap.emailsById[cid];
          if (!allEmails[cid] && em) allEmails[cid] = em;
        }
      }
      emailCache = allEmails;
      emailCacheAt = nowMs;
      return allEmails;
    };
    return {
      registerProvider(platformId, getterFn) {
        const pid = String(platformId || '').trim();
        if (!pid || typeof getterFn !== 'function') return;
        providers.set(pid, getterFn);
        invalidateEmailCache();
      },
      unregisterProvider(platformId) {
        const pid = String(platformId || '').trim();
        if (pid) {
          providers.delete(pid);
          invalidateEmailCache();
        }
      },
      markTabBusy(tabId, owner = 'login') {
        const tid = normalizeTabId(tabId);
        const own = String(owner || 'login').trim() || 'login';
        if (tid === null) return false;
        let set = busyTabsByTabId.get(tid);
        if (!set) {
          set = new Set();
          busyTabsByTabId.set(tid, set);
        }
        set.add(own);
        return true;
      },
      unmarkTabBusy(tabId, owner = 'login') {
        const tid = normalizeTabId(tabId);
        if (tid === null) return false;
        const set = busyTabsByTabId.get(tid);
        if (!set) return false;
        if (!owner) {
          busyTabsByTabId.delete(tid);
          return true;
        }
        set.delete(String(owner).trim());
        if (set.size === 0) busyTabsByTabId.delete(tid);
        return true;
      },
      markContainerBusy(cookieStoreId, owner = 'login') {
        const cid = String(cookieStoreId || '').trim();
        const own = String(owner || 'login').trim() || 'login';
        if (!cid) return false;
        let set = busyContainersByCid.get(cid);
        if (!set) {
          set = new Set();
          busyContainersByCid.set(cid, set);
        }
        set.add(own);
        return true;
      },
      unmarkContainerBusy(cookieStoreId, owner = 'login') {
        const cid = String(cookieStoreId || '').trim();
        if (!cid) return false;
        const set = busyContainersByCid.get(cid);
        if (!set) return false;
        if (!owner) {
          busyContainersByCid.delete(cid);
          return true;
        }
        set.delete(String(owner).trim());
        if (set.size === 0) busyContainersByCid.delete(cid);
        return true;
      },
      clearOwnerBusy(owner) {
        const own = String(owner || '').trim();
        if (!own) return;
        for (const [tid, set] of busyTabsByTabId.entries()) {
          set.delete(own);
          if (set.size === 0) busyTabsByTabId.delete(tid);
        }
        for (const [cid, set] of busyContainersByCid.entries()) {
          set.delete(own);
          if (set.size === 0) busyContainersByCid.delete(cid);
        }
      },
      isTabBusy(tabId) {
        const tid = normalizeTabId(tabId);
        if (tid === null) return false;
        const direct = busyTabsByTabId.get(tid);
        if (direct && direct.size > 0) return true;
        for (const fn of providers.values()) {
          const snap = readProviderBusyLive(fn);
          if (snap.busyTabIds.has(tid)) return true;
        }
        return false;
      },
      isContainerBusyAny(cookieStoreId) {
        const cid = String(cookieStoreId || '').trim();
        if (!cid) return false;
        const direct = busyContainersByCid.get(cid);
        if (direct && direct.size > 0) return true;
        for (const fn of providers.values()) {
          const snap = readProviderBusyLive(fn);
          if (snap.busyIds.has(cid)) return true;
        }
        return false;
      },
      getBusyTabIds() {
        const out = new Set();
        for (const [tid, set] of busyTabsByTabId.entries()) {
          if (set && set.size > 0) out.add(tid);
        }
        for (const fn of providers.values()) {
          const snap = readProviderBusyLive(fn);
          for (const tid of snap.busyTabIds) out.add(tid);
        }
        return out;
      },
      getBusyContainerIds() {
        const out = new Set();
        for (const [cid, set] of busyContainersByCid.entries()) {
          if (set && set.size > 0) out.add(cid);
        }
        for (const fn of providers.values()) {
          const snap = readProviderBusyLive(fn);
          for (const cid of snap.busyIds) out.add(cid);
        }
        return out;
      },
      invalidateEmailCache,
      resetForTests() {
        providers.clear();
        busyTabsByTabId.clear();
        busyContainersByCid.clear();
        invalidateEmailCache();
      },
      getAllKnownEmails() {
        return readAllEmailsCached();
      },
      getKnownEmail(cookieStoreId) {
        const cid = String(cookieStoreId || '').trim();
        if (!cid) return '';
        return readAllEmailsCached()[cid] || '';
      },
      isBusyElsewhereLegacy(cookieStoreId, email = '', callerPlatform = '') {
        const cid = String(cookieStoreId || '').trim();
        const caller = String(callerPlatform || '').trim();
        if (cid) {
          const directOwners = busyContainersByCid.get(cid);
          if (directOwners && directOwners.size > 0) {
            for (const own of directOwners) {
              if (own !== caller) return true;
            }
          }
        }
        const snaps = [];
        let hasAnyBusy = busyContainersByCid.size > 0;
        for (const [pid, fn] of providers.entries()) {
          const snap = readProviderBusyLive(fn);
          if (snap.busyIds.size > 0) hasAnyBusy = true;
          if (cid && pid !== caller && snap.busyIds.has(cid)) return true;
          snaps.push([pid, snap]);
        }
        if (!hasAnyBusy) return false;
        const allEmails = readAllEmailsCached();
        let targetEmail = email;
        if (!targetEmail && cid) {
          targetEmail = allEmails[cid] || '';
          if (!targetEmail) {
            for (const [, snap] of snaps) {
              const liveEm = lookupRawEmail(snap.rawEmails, cid);
              if (liveEm) { targetEmail = liveEm; break; }
            }
          }
        }
        const targetEk = emailKey(targetEmail);
        if (!targetEk) return false;
        for (const [busyCid, owners] of busyContainersByCid.entries()) {
          if (!owners || owners.size === 0) continue;
          if (busyCid === cid && owners.size === 1 && owners.has(caller)) continue;
          const busyEmail = allEmails[busyCid] || '';
          if (busyEmail && emailKey(busyEmail) === targetEk) return true;
        }
        for (const [pid, snap] of snaps) {
          for (const busyCid of snap.busyIds) {
            if (pid === caller && busyCid === cid) continue;
            const busyEmail = lookupRawEmail(snap.rawEmails, busyCid) || allEmails[busyCid] || '';
            if (busyEmail && emailKey(busyEmail) === targetEk) return true;
          }
        }
        return false;
      },
      isBusyElsewhere(cookieStoreId, email = '', callerPlatform = '') {
        const gs = root.BAMGlobalScheduler;
        if (gs && typeof gs.isBusyElsewhere === 'function') {
          if (gs.isBusyElsewhere(cookieStoreId, email, callerPlatform)) return true;
        }
        return this.isBusyElsewhereLegacy(cookieStoreId, email, callerPlatform);
      }
    };
  })();

  const PLATFORMS = Object.freeze({
    flow:        Object.freeze({ id: 'flow',        label: 'Flow',        googleOnly: true,  canonical: 'flow' }),
    flow_paid:   Object.freeze({ id: 'flow_paid',   label: 'Flow 付费',   googleOnly: true,  canonical: 'flow_paid' }),
    vids:        Object.freeze({ id: 'vids',        label: 'Vids',        googleOnly: true,  canonical: 'vids' }),
    nanobanana:  Object.freeze({ id: 'nanobanana',  label: 'Nano Banana', googleOnly: true,  canonical: 'flow', sharedWith: 'flow' }),
    colab:       Object.freeze({ id: 'colab',       label: 'Colab',       googleOnly: true,  canonical: 'colab' }),
    heygen:      Object.freeze({ id: 'heygen',      label: 'HeyGen',      googleOnly: false, canonical: 'heygen' }),
    muses:       Object.freeze({ id: 'muses',       label: 'Muses',       googleOnly: false, canonical: 'muses' }),
    muses_image: Object.freeze({ id: 'muses_image', label: 'Muses 生图',  googleOnly: false, canonical: 'muses', sharedWith: 'muses' }),
    gpt:         Object.freeze({ id: 'gpt',         label: 'ChatGPT',     googleOnly: false, canonical: 'gpt' }),
    dreamina:    Object.freeze({ id: 'dreamina',    label: 'Dreamina',    googleOnly: false, canonical: 'dreamina' }),
    runninghub:  Object.freeze({ id: 'runninghub',  label: 'RunningHub',  googleOnly: false, canonical: 'runninghub' }),
    dola:        Object.freeze({ id: 'dola',        label: 'Dola',        googleOnly: false, canonical: 'dola' }),
    higgsfield:  Object.freeze({ id: 'higgsfield',  label: 'Higgsfield',  googleOnly: false, canonical: 'higgsfield' })
  });

  const PLATFORM_ALIASES = Object.freeze({
    muse: 'muses',
    muse_image: 'muses',
    'muse-image': 'muses',
    muses_image: 'muses',
    'muses-image': 'muses',
    nanobanana: 'flow',
    'nano-banana': 'flow',
    'flow-paid': 'flow_paid'
  });

  const GOOGLE_EMAIL_DOMAINS = new Set(['gmail.com', 'googlemail.com']);
  const THIRD_PARTY_EMAIL_DOMAINS = new Set([
    'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'icloud.com', 'me.com',
    'yahoo.com', 'yahoo.co.jp', 'ymail.com', 'proton.me', 'protonmail.com', 'pm.me',
    'qq.com', '163.com', '126.com', 'yeah.net', 'foxmail.com', 'sina.com', 'sohu.com',
    'yandex.com', 'yandex.ru', 'mail.ru', 'gmx.com', 'zoho.com', 'aol.com', 'fastmail.com'
  ]);

  function canonicalPlatform(platformId) {
    const raw = String(platformId || '').trim().toLowerCase();
    if (!raw) return '';
    if (Object.prototype.hasOwnProperty.call(PLATFORM_ALIASES, raw)) return PLATFORM_ALIASES[raw];
    if (Object.prototype.hasOwnProperty.call(PLATFORMS, raw)) return PLATFORMS[raw].canonical || raw;
    return raw;
  }

  function isGoogleOnly(platformId) {
    const raw = String(platformId || '').trim().toLowerCase();
    if (!raw) return false;
    if (Object.prototype.hasOwnProperty.call(PLATFORMS, raw)) return !!PLATFORMS[raw].googleOnly;
    const canon = canonicalPlatform(raw);
    if (Object.prototype.hasOwnProperty.call(PLATFORMS, canon)) return !!PLATFORMS[canon].googleOnly;
    return false;
  }

  function inferAuthTypeFromEmail(email) {
    const s = String(email || '').trim().toLowerCase();
    const at = s.lastIndexOf('@');
    if (at <= 0 || at === s.length - 1) return 'unknown';
    const domain = s.slice(at + 1).replace(/\.+$/, '');
    if (!domain || !domain.includes('.')) return 'unknown';
    if (GOOGLE_EMAIL_DOMAINS.has(domain)) return 'google';
    if (THIRD_PARTY_EMAIL_DOMAINS.has(domain)) return 'third_party_email';
    // Custom / Google Workspace enterprise domains stay 'unknown' (eligible for flow_paid, flow, vids, colab)
    return 'unknown';
  }

  function isCustomEnterpriseEmail(email) {
    const s = String(email || '').trim().toLowerCase();
    const at = s.lastIndexOf('@');
    if (at <= 0 || at === s.length - 1) return false;
    const domain = s.slice(at + 1).replace(/\.+$/, '');
    if (!domain || !domain.includes('.') || domain.startsWith('.') || /\s/.test(s)) return false;
    return !GOOGLE_EMAIL_DOMAINS.has(domain) && !THIRD_PARTY_EMAIL_DOMAINS.has(domain);
  }

  function resolveAuthType(cid, opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const meta = cid && o.prefs && o.prefs.accounts && o.prefs.accounts[cid] ? o.prefs.accounts[cid] : null;
    if (meta && (meta.authType === 'google' || meta.authType === 'third_party_email')) {
      return meta.authType;
    }
    if (o.hasGoogleCookie === true || (o.hasGoogleCookie === undefined && meta && meta.hasGoogleCookie === true)) {
      return 'google';
    }
    const email = String(o.email || (meta && meta.email) || '').trim();
    const inferred = inferAuthTypeFromEmail(email);
    if (inferred === 'google' || inferred === 'third_party_email') return inferred;
    if (meta && meta.detectedAuthType === 'google') {
      return 'google';
    }
    if (!email && meta && meta.detectedAuthType === 'third_party_email') {
      return 'third_party_email';
    }
    return 'unknown';
  }

  function hasStrongGoogleAuthCookieNames(validNames) {
    if (validNames.has('SID') && (
      validNames.has('SAPISID') || validNames.has('__Secure-1PSID') || validNames.has('__Secure-3PSID')
      || validNames.has('__Secure-1PAPISID') || validNames.has('__Secure-3PAPISID')
      || validNames.has('HSID') || validNames.has('SSID')
    )) return true;
    if (validNames.has('__Secure-1PSID') && (
      validNames.has('__Secure-3PSID') || validNames.has('SAPISID')
      || validNames.has('__Secure-1PAPISID') || validNames.has('__Secure-3PAPISID')
      || validNames.has('HSID') || validNames.has('SSID')
    )) return true;
    if (validNames.has('LSID') && (
      validNames.has('__Host-1PLSID') || validNames.has('__Host-3PLSID')
      || validNames.has('HSID') || validNames.has('SSID') || validNames.has('SAPISID')
      || validNames.has('__Secure-1PSID') || validNames.has('__Secure-3PSID')
    )) return true;
    return false;
  }

  function collectValidCookieNames(cookies, validNames, nowSec) {
    if (!Array.isArray(cookies)) return;
    for (const c of cookies) {
      if (!c || !c.name || !c.value) continue;
      if (typeof c.expirationDate === 'number' && Number.isFinite(c.expirationDate) && c.expirationDate <= nowSec) continue;
      validNames.add(c.name);
    }
  }

  async function detectGoogleCookie(cid, api) {
    const storeId = String(cid || '').trim();
    if (!storeId || !api || !api.cookies || typeof api.cookies.getAll !== 'function') return false;
    const safeGet = async q => {
      try {
        const list = await api.cookies.getAll(q);
        return Array.isArray(list) ? list : [];
      } catch (_) {
        return [];
      }
    };
    const nowSec = Date.now() / 1000;
    const validNames = new Set();
    const fastCookies = await safeGet({ storeId, domain: 'google.com' });
    collectValidCookieNames(fastCookies, validNames, nowSec);
    if (hasStrongGoogleAuthCookieNames(validNames)) return true;
    const [partCookies, fpdCookies] = await Promise.all([
      safeGet({ storeId, domain: 'google.com', partitionKey: {} }),
      safeGet({ storeId, domain: 'google.com', firstPartyDomain: null })
    ]);
    collectValidCookieNames(partCookies, validNames, nowSec);
    collectValidCookieNames(fpdCookies, validNames, nowSec);
    return hasStrongGoogleAuthCookieNames(validNames);
  }

  function isEligible(authType, platformId) {
    return !(isGoogleOnly(platformId) && authType === 'third_party_email');
  }

  function defaultPlatformsForNewAccount() {
    return [];
  }

  function isFlowPaidGroupName(name) {
    const s = String(name || '').trim();
    if (!s) return false;
    return /flow[\s_-]*(付费|paid)|(付费|paid)[\s_-]*flow/i.test(s);
  }

  function matchLegacyPlatformText(text) {
    const s = String(text || '').trim();
    if (!s) return null;
    if (/\bmuses?\b|muses/i.test(s)) return ['muses'];
    if (/\bheygen\b|heygen/i.test(s)) return ['heygen'];
    if (isFlowPaidGroupName(s)) return ['flow_paid'];
    if (/\bdreamina\b|dreamina|即梦/i.test(s)) return ['dreamina'];
    if (/\bcolab\b|colab/i.test(s)) return ['colab'];
    if (/\bhiggsfield\b|higgsfield/i.test(s)) return ['higgsfield'];
    return null;
  }

  function deriveLegacyPlatforms(groupName, containerName, authType) {
    const byGroup = matchLegacyPlatformText(groupName);
    if (byGroup) return byGroup;
    const byName = matchLegacyPlatformText(containerName);
    if (byName) return byName;
    return authType === 'third_party_email' ? ['gpt', 'runninghub'] : ['flow', 'vids', 'gpt', 'runninghub'];
  }

  function lookupKnownEmail(cid, meta, knownEmails) {
    if (knownEmails instanceof Map) {
      const v = knownEmails.get(cid);
      if (typeof v === 'string' && v.trim()) return v.trim();
    } else if (knownEmails && typeof knownEmails === 'object') {
      const v = knownEmails[cid];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return (meta && typeof meta.email === 'string' && meta.email.trim()) ? meta.email.trim() : '';
  }

  function migrateLegacyGroupsOnce(prefs, containers, knownEmails) {
    if (!prefs || typeof prefs !== 'object') return { changed: false };
    if (!prefs.accounts || typeof prefs.accounts !== 'object') prefs.accounts = {};
    const list = Array.isArray(containers) ? containers : [];
    const groupNameById = new Map();
    if (Array.isArray(prefs.groups)) {
      for (const g of prefs.groups) {
        if (g && typeof g.id === 'string') {
          groupNameById.set(g.id, g.id === UNGROUPED ? '' : String(g.name || ''));
        }
      }
    }
    const alreadyMigratedProfile = prefs.platformsMigratedV1 === true;
    let changed = false;
    for (const c of list) {
      const cid = c && (c.cookieStoreId || c.id);
      if (!cid || BAD_KEYS.has(cid)) continue;
      const meta = prefs.accounts[cid] || {};
      if (meta.platformsMigratedV1 === true) continue;
      const groupName = groupNameById.get(meta.groupId) || '';
      const email = lookupKnownEmail(cid, meta, knownEmails);
      const authType = resolveAuthType(cid, { prefs, email, hasGoogleCookie: meta.hasGoogleCookie });
      const rawPlatforms = Array.isArray(meta.platforms)
        ? meta.platforms
        : (alreadyMigratedProfile ? [] : deriveLegacyPlatforms(groupName, (c.name || meta.label || ''), authType));
      const seenP = new Set();
      const platforms = rawPlatforms
        .map(p => canonicalPlatform(p))
        .filter(p => p && !seenP.has(p) && seenP.add(p));
      prefs.accounts[cid] = { ...meta, platforms, platformsMigratedV1: true };
      changed = true;
    }
    if (!alreadyMigratedProfile && list.length > 0) {
      prefs.platformsMigratedV1 = true;
      changed = true;
    }
    return { changed };
  }

  function listEligibleContainers(platformId, containers, prefs, knownEmails) {
    const target = canonicalPlatform(platformId);
    if (!target || !Array.isArray(containers)) return [];
    const groupNameById = new Map();
    if (prefs && Array.isArray(prefs.groups)) {
      for (const g of prefs.groups) {
        if (g && typeof g.id === 'string') {
          groupNameById.set(g.id, g.id === UNGROUPED ? '' : String(g.name || ''));
        }
      }
    }
    const result = [];
    for (const c of containers) {
      const cid = c && (c.cookieStoreId || c.id);
      if (!cid || BAD_KEYS.has(cid)) continue;
      const meta = (prefs && prefs.accounts && prefs.accounts[cid]) || {};
      if (meta.recycled === true) continue;
      const email = lookupKnownEmail(cid, meta, knownEmails);
      const authType = resolveAuthType(cid, { prefs, email, hasGoogleCookie: meta.hasGoogleCookie });
      if (!isEligible(authType, platformId)) continue;
      let platforms;
      if (Array.isArray(meta.platforms)) {
        platforms = meta.platforms.map(p => canonicalPlatform(p));
      } else {
        const groupName = groupNameById.get(meta.groupId) || '';
        platforms = deriveLegacyPlatforms(groupName, (c.name || meta.label || ''), authType).map(p => canonicalPlatform(p));
      }
      if (platforms.includes(target)) result.push(c);
    }
    return result;
  }

  const platformRegistry = {
    PLATFORMS,
    canonicalPlatform,
    isGoogleOnly,
    isFlowPaidGroupName,
    isCustomEnterpriseEmail,
    inferAuthTypeFromEmail,
    resolveAuthType,
    detectGoogleCookie,
    isEligible,
    defaultPlatformsForNewAccount,
    deriveLegacyPlatforms,
    migrateLegacyGroupsOnce,
    listEligibleContainers
  };

  root.BAMModel = { UNGROUPED, colors, icons, id, uid, containerNoOf, normalize, organize, rearrange, safeUrl, emailKey, identityKey };
  root.BAMContainerCoordinator = containerCoordinator;
  root.BAMPlatformRegistry = platformRegistry;
  if (typeof module === 'object' && module && module.exports) {
    module.exports = {
      BAMModel: root.BAMModel,
      BAMContainerCoordinator: root.BAMContainerCoordinator,
      BAMPlatformRegistry: root.BAMPlatformRegistry
    };
  }
})(typeof globalThis === 'object' ? globalThis : this);
