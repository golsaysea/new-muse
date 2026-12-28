/* 火狐多账户管理-Y · 单容器 Cookie 免密导入/导出 & New-muse 双向账号配置互导引擎
 * 支持：
 * 1. 标准 Cookie JSON 数组（Cookie-Editor / EditThisCookie / New-muse / Firefox cookies.getAll）
 * 2. 包装对象 { cookies: [...] }
 * 3. Netscape cookies.txt 格式
 * 4. 严格目标 HTTPS 域名过滤、安全路径校验、__Host-/__Secure- 前缀兼容
 * 5. 与 New-muse 桌面端的双向账号配置与单容器 Cookie 互通（严格受 BAMYPermissions 权限控制）
 */
(function (root) {
  'use strict';

  const VALID_SAME_SITE = new Set(['no_restriction', 'lax', 'strict', 'unspecified']);
  const VALID_COLORS = new Set(['blue', 'turquoise', 'green', 'yellow', 'orange', 'red', 'pink', 'purple', 'toolbar']);
  const VALID_ICONS = new Set(['fingerprint', 'briefcase', 'dollar', 'cart', 'circle', 'gift', 'vacation', 'food', 'fruit', 'pet', 'tree', 'chill', 'fence']);

  const PLATFORM_DOMAIN_PRESETS = {
    all: [],
    muse: ['muse.ai', 'metaaivm.com', 'meta.com'],
    flow: ['labs.google', 'flow.google.com', 'google.com', 'googleapis.com', 'googleusercontent.com'],
    chatgpt: ['chatgpt.com', 'openai.com', 'oaistatic.com', 'oaiusercontent.com'],
    colab: ['colab.research.google.com', 'google.com', 'googleapis.com', 'googleusercontent.com'],
    arena: ['arena.ai', 'lmarena.ai'],
    runninghub: ['runninghub.ai', 'runninghub.cn'],
    dreamina: ['dreamina.capcut.com', 'capcut.com', 'capcutapi.com', 'capcutapi.us'],
    heygen: ['heygen.com', 'heygen.ai']
  };

  const PLATFORM_LAUNCH_URLS = {
    muse: 'https://muse.ai/',
    flow: 'https://labs.google/fx/tools/flow',
    chatgpt: 'https://chatgpt.com/',
    colab: 'https://colab.research.google.com/',
    arena: 'https://arena.ai/',
    runninghub: 'https://www.runninghub.ai/',
    dreamina: 'https://dreamina.capcut.com/',
    heygen: 'https://app.heygen.com/'
  };

  function isValidCookieHost(host) {
    const clean = String(host || '').trim().toLowerCase().replace(/^\.+/, '');
    if (!clean || clean.length > 253 || clean.includes('..') || !clean.includes('.')) return false;
    return clean.split('.').every(lbl => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(lbl));
  }

  function isValidCookiePath(cpath) {
    const p = String(cpath || '/');
    if (!p.startsWith('/') || p.startsWith('//')) return false;
    if (/[\x00-\x1f\x7f\s\\?#;]/.test(p)) return false;
    if (/(?:^|\/)\.\.(?:\/|$)/.test(p)) return false;
    return true;
  }

  function normalizeSameSite(raw) {
    const s = String(raw || '').trim().toLowerCase();
    if (!s || s === 'unspecified' || s === 'null' || s === 'undefined') return 'unspecified';
    if (s === 'none' || s === 'no_restriction') return 'no_restriction';
    if (s === 'strict') return 'strict';
    if (s === 'lax') return 'lax';
    return 'unspecified';
  }

  function hostMatchesAny(cookieDomain, allowDomains) {
    if (!Array.isArray(allowDomains) || !allowDomains.length) return true;
    const host = String(cookieDomain || '').trim().toLowerCase().replace(/^\.+/, '').replace(/\.+$/, '');
    if (!host) return false;
    for (const raw of allowDomains) {
      const base = String(raw || '').trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].replace(/^\*+\./, '').replace(/^\.+/, '').replace(/\.+$/, '');
      if (!base) continue;
      if (host === base || host.endsWith('.' + base)) return true;
    }
    return false;
  }

  function parseNetscapeCookies(text) {
    const out = [];
    const lines = String(text || '').split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      let httpOnly = false;
      let body = line;
      if (body.startsWith('#HttpOnly_')) {
        httpOnly = true;
        body = body.slice('#HttpOnly_'.length);
      } else if (body.startsWith('#')) {
        continue;
      }
      const cols = body.split('\t');
      if (cols.length < 7) continue;
      const [domain, includeSubdomains, cpath, secureFlag, expiryStr, name, ...valParts] = cols;
      const value = valParts.join('\t');
      const exp = Number(expiryStr);
      out.push({
        domain: String(domain || '').trim(),
        hostOnly: String(includeSubdomains || '').toUpperCase() !== 'TRUE',
        path: String(cpath || '/').trim() || '/',
        secure: String(secureFlag || '').toUpperCase() === 'TRUE',
        httpOnly,
        session: !Number.isFinite(exp) || exp <= 0,
        expirationDate: Number.isFinite(exp) && exp > 0 ? exp : undefined,
        name: String(name || ''),
        value: String(value ?? ''),
        sameSite: 'unspecified'
      });
    }
    return out;
  }

  function parseCookieInput(rawText) {
    const text = String(rawText || '').trim();
    if (!text) return [];
    if (text.startsWith('[') || text.startsWith('{')) {
      try {
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)) return parsed;
        if (parsed && Array.isArray(parsed.cookies)) return parsed.cookies;
        if (parsed && parsed.account && Array.isArray(parsed.account.cookies)) return parsed.account.cookies;
      } catch (e) {
        throw Error(`Cookie JSON 解析失败: ${e?.message || e}`);
      }
    }
    const netscape = parseNetscapeCookies(text);
    if (netscape.length > 0) return netscape;
    throw Error('未能识别 Cookie 格式：请粘贴标准 Cookie JSON 数组或 Netscape cookies.txt 内容');
  }

  function buildBrowserCookiePayload(ck, storeId, nowSec = Date.now() / 1000) {
    if (!ck || typeof ck !== 'object') return { ok: false, reason: 'invalid_object' };
    const name = String(ck.name || '').trim();
    if (!name || /[\x00-\x1f\x7f;=\r\n]/.test(name)) return { ok: false, reason: 'invalid_name' };
    const value = ck.value === undefined || ck.value === null ? '' : String(ck.value);
    if (/[\x00-\x1f\x7f\r\n]/.test(value)) return { ok: false, reason: 'invalid_value' };

    const rawDomain = String(ck.domain || '').trim();
    const cleanHost = rawDomain.replace(/^\.+/, '').toLowerCase();
    if (!isValidCookieHost(cleanHost)) return { ok: false, reason: 'invalid_domain' };

    const cpath = isValidCookiePath(ck.path) ? String(ck.path || '/') : '/';
    const sameSite = normalizeSameSite(ck.sameSite);
    const isHostPrefix = name.startsWith('__Host-');
    const isSecurePrefix = name.startsWith('__Secure-');
    const secure = Boolean(ck.secure) || sameSite === 'no_restriction' || isHostPrefix || isSecurePrefix;
    const hostOnly = isHostPrefix ? true : (ck.hostOnly === true || (!rawDomain.startsWith('.') && ck.hostOnly !== false));

    const exp = ck.expirationDate !== undefined ? Number(ck.expirationDate) : (ck.expires !== undefined ? Number(ck.expires) : NaN);
    if (!ck.session && Number.isFinite(exp) && exp > 0 && exp < nowSec) {
      return { ok: false, reason: 'expired' };
    }

    const details = {
      url: `https://${cleanHost}${cpath}`,
      storeId: String(storeId),
      name,
      value,
      path: isHostPrefix ? '/' : cpath,
      secure,
      httpOnly: Boolean(ck.httpOnly)
    };
    if (VALID_SAME_SITE.has(sameSite) && sameSite !== 'unspecified') {
      details.sameSite = sameSite;
    }
    if (!hostOnly) {
      details.domain = rawDomain.startsWith('.') ? rawDomain.toLowerCase() : `.${cleanHost}`;
    }
    if (!ck.session && Number.isFinite(exp) && exp > nowSec) {
      details.expirationDate = Math.floor(exp);
    }
    if (typeof ck.firstPartyDomain === 'string') {
      details.firstPartyDomain = ck.firstPartyDomain;
    }
    if (ck.partitionKey && typeof ck.partitionKey === 'object') {
      details.partitionKey = ck.partitionKey;
    }
    return { ok: true, host: cleanHost, details };
  }

  function resolveDomainFilters(platformOrDomains) {
    if (Array.isArray(platformOrDomains)) {
      return platformOrDomains.map(s => String(s || '').trim()).filter(Boolean);
    }
    const raw = String(platformOrDomains || '').trim();
    if (!raw || raw.toLowerCase() === 'all') return [];
    const preset = PLATFORM_DOMAIN_PRESETS[raw.toLowerCase()];
    if (preset) return [...preset];
    return raw.split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);
  }

  function createCookieInterop(api, deps = {}) {
    const { engine, permissions, flowTasks } = deps;

    async function getPrefs() {
      try {
        const res = await api.storage.local.get('bam_rebuild_prefs');
        return res?.bam_rebuild_prefs || { groups: [], accounts: {} };
      } catch (_) {
        return { groups: [], accounts: {} };
      }
    }

    async function savePrefs(nextPrefs) {
      await api.storage.local.set({ bam_rebuild_prefs: nextPrefs });
    }

    async function importCookiesToContainer(storeId, rawText, opts = {}) {
      const cid = String(storeId || '').trim();
      if (!cid) throw Error('缺少目标容器 ID');
      const actor = String(opts.actor || 'user');
      if (actor !== 'user' && permissions) {
        const perm = await permissions.checkInterop('cookie_sync', cid, actor);
        if (!perm.allowed) throw Error(perm.reason);
      }

      const parsed = Array.isArray(rawText) ? rawText : parseCookieInput(rawText);
      const allowDomains = resolveDomainFilters(opts.domains ?? opts.platform ?? '');
      const nowSec = Date.now() / 1000;

      let imported = 0;
      let skipped = 0;
      let failed = 0;
      const domains = new Set();
      const errors = [];

      for (const ck of parsed) {
        const built = buildBrowserCookiePayload(ck, cid, nowSec);
        if (!built.ok) {
          if (built.reason === 'expired') skipped++;
          else failed++;
          continue;
        }
        if (allowDomains.length > 0 && !hostMatchesAny(built.host, allowDomains)) {
          skipped++;
          continue;
        }
        try {
          await api.cookies.set(built.details);
          imported++;
          domains.add(built.host);
        } catch (err) {
          failed++;
          if (errors.length < 5) errors.push(`${built.host}/${built.details.name}: ${err?.message || err}`);
        }
      }

      if (permissions) {
        await permissions.appendAudit({
          actor,
          action: 'cookies.import',
          outcome: 'allowed',
          containerId: cid,
          detail: `imported=${imported}, skipped=${skipped}, failed=${failed}, domains=${[...domains].slice(0, 6).join(',')}`
        });
      }

      return {
        ok: true,
        containerId: cid,
        total: parsed.length,
        imported,
        skipped,
        failed,
        domains: [...domains].sort(),
        errors
      };
    }

    async function exportContainerCookies(storeId, opts = {}) {
      const cid = String(storeId || '').trim();
      if (!cid) throw Error('缺少目标容器 ID');
      const actor = String(opts.actor || 'user');
      if (actor !== 'user' && permissions) {
        const perm = await permissions.checkInterop('cookie_sync', cid, actor);
        if (!perm.allowed) throw Error(perm.reason);
      }

      const allowDomains = resolveDomainFilters(opts.domains ?? opts.platform ?? '');
      const seen = new Set();
      const out = [];
      const domainSet = new Set();

      const addList = list => {
        for (const c of list || []) {
          if (!c || !c.name || !c.domain) continue;
          const cleanHost = String(c.domain).replace(/^\.+/, '').toLowerCase();
          if (allowDomains.length > 0 && !hostMatchesAny(cleanHost, allowDomains)) continue;
          const key = `${c.domain}|${c.path}|${c.name}|${JSON.stringify(c.partitionKey || null)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          domainSet.add(cleanHost);
          out.push({
            name: c.name,
            value: c.value,
            domain: c.domain,
            hostOnly: Boolean(c.hostOnly),
            path: c.path || '/',
            secure: Boolean(c.secure),
            httpOnly: Boolean(c.httpOnly),
            sameSite: c.sameSite || 'unspecified',
            session: Boolean(c.session),
            ...(c.expirationDate ? { expirationDate: c.expirationDate } : {})
          });
        }
      };

      addList(await api.cookies.getAll({ storeId: cid }).catch(() => []));
      addList(await api.cookies.getAll({ storeId: cid, firstPartyDomain: null }).catch(() => []));
      addList(await api.cookies.getAll({ storeId: cid, partitionKey: {} }).catch(() => []));

      if (permissions) {
        await permissions.appendAudit({
          actor,
          action: 'cookies.export',
          outcome: 'allowed',
          containerId: cid,
          detail: `count=${out.length}, domains=${[...domainSet].slice(0, 6).join(',')}`
        });
      }

      return {
        ok: true,
        containerId: cid,
        count: out.length,
        domains: [...domainSet].sort(),
        cookies: out
      };
    }

    async function listInteropAccounts(opts = {}) {
      const actor = String(opts.actor || 'new-muse');
      if (permissions) {
        const perm = await permissions.checkInterop('list_accounts', '', actor);
        if (!perm.allowed) throw Error(perm.reason);
      }
      const includeCookies = opts.includeCookies === true || opts.includeCookies === '1' || opts.includeCookies === 'true';
      const policy = permissions ? await permissions.getPolicy() : { allowCookieSync: false, protectedContainers: [] };
      if (includeCookies && !policy.allowCookieSync) {
        throw Error('出于安全保护，本机接口 Cookie 同步默认关闭；请先在火狐插件「设置 → 权限管理」手动开启');
      }

      const [containers, prefs, flowMap, tabs] = await Promise.all([
        api.contextualIdentities.query({}),
        getPrefs(),
        flowTasks ? flowTasks.dispatch({ op: 'backupAccounts' }).catch(() => ({})) : Promise.resolve({}),
        api.tabs.query({}).catch(() => [])
      ]);
      const groupNameById = new Map((prefs.groups || []).map(g => [g.id, String(g.name || '').trim()]));
      const runningIds = new Set((tabs || []).map(t => t?.cookieStoreId).filter(Boolean));
      const protectedSet = new Set(policy.protectedContainers || []);
      const accounts = [];

      for (const c of containers || []) {
        const cid = c.cookieStoreId;
        const meta = (prefs.accounts || {})[cid] || {};
        if (meta.recycled === true) continue;
        const flowInfo = (flowMap || {})[cid] || {};
        const gid = meta.groupId || meta.group || '';
        const isProtected = protectedSet.has(cid);
        const item = {
          id: cid,
          name: (typeof meta.label === 'string' && meta.label.trim()) || c.name,
          color: c.color,
          icon: c.icon,
          group: (gid && groupNameById.get(gid)) || '',
          email: String(flowInfo.email || meta.email || '').trim(),
          platforms: Array.isArray(meta.platforms) ? meta.platforms : [],
          running: runningIds.has(cid),
          protected: isProtected
        };
        if (includeCookies && !isProtected) {
          const exported = await exportContainerCookies(cid, {
            domains: opts.domains || opts.platform || '',
            actor
          });
          item.cookies = exported.cookies;
          item.cookieDomains = exported.domains;
        }
        accounts.push(item);
      }

      if (permissions) {
        await permissions.appendAudit({
          actor,
          action: 'interop.listAccounts',
          outcome: 'allowed',
          detail: `count=${accounts.length}, includeCookies=${includeCookies}`
        });
      }

      return {
        ok: true,
        variant: 'y',
        defaultLanguage: policy.defaultLanguage || 'en',
        allowCookieSync: Boolean(policy.allowCookieSync),
        count: accounts.length,
        accounts
      };
    }

    async function importInteropAccounts(payload = {}, opts = {}) {
      const actor = String(opts.actor || 'new-muse');
      if (permissions) {
        const perm = await permissions.checkInterop('import_accounts', '', actor);
        if (!perm.allowed) throw Error(perm.reason);
      }
      const list = Array.isArray(payload.accounts) ? payload.accounts : [];
      if (!list.length) throw Error('导入账号列表为空');

      const syncCookies = payload.syncCookies === true;
      const policy = permissions ? await permissions.getPolicy() : { allowCookieSync: false, protectedContainers: [] };
      if (syncCookies && !policy.allowCookieSync) {
        throw Error('出于安全保护，本机接口 Cookie 同步默认关闭；请先在火狐插件「设置 → 权限管理」手动开启');
      }
      const protectedSet = new Set(policy.protectedContainers || []);

      let prefs = await getPrefs();
      const existing = await api.contextualIdentities.query({});
      const byName = new Map();
      for (const c of existing || []) {
        const meta = (prefs.accounts || {})[c.cookieStoreId] || {};
        if (meta.recycled === true) continue;
        const label = ((typeof meta.label === 'string' && meta.label.trim()) || c.name || '').trim().toLowerCase();
        if (label && !byName.has(label)) byName.set(label, c.cookieStoreId);
      }

      // Create missing groups first
      const groupByName = new Map((prefs.groups || []).map(g => [String(g.name || '').trim(), g.id]));
      for (const raw of list) {
        const gName = String(raw?.group || '').trim();
        if (gName && gName !== '未分组' && !groupByName.has(gName) && engine) {
          await engine.dispatch({ type: 'group.create', name: gName }).catch(() => {});
        }
      }
      prefs = await getPrefs();
      const refreshedGroupByName = new Map((prefs.groups || []).map(g => [String(g.name || '').trim(), g.id]));
      prefs.accounts = prefs.accounts && typeof prefs.accounts === 'object' ? prefs.accounts : {};

      let created = 0;
      let matched = 0;
      let skippedProtected = 0;
      let cookiesImported = 0;
      const results = [];

      for (const raw of list) {
        if (!raw || typeof raw !== 'object') continue;
        const name = String(raw.name || raw.alias || '').trim().slice(0, 60) || 'New-muse Account';
        const key = name.toLowerCase();
        let cid = byName.get(key) || null;
        if (cid && protectedSet.has(cid)) {
          skippedProtected++;
          results.push({ name, id: cid, status: 'skipped_protected' });
          continue;
        }
        if (cid) {
          matched++;
        } else {
          const color = VALID_COLORS.has(raw.color) ? raw.color : 'blue';
          const icon = VALID_ICONS.has(raw.icon) ? raw.icon : 'circle';
          const createdContainer = await api.contextualIdentities.create({ name, color, icon });
          cid = createdContainer.cookieStoreId;
          byName.set(key, cid);
          created++;
        }

        const prevMeta = prefs.accounts[cid] && typeof prefs.accounts[cid] === 'object' ? prefs.accounts[cid] : {};
        const gName = String(raw.group || '').trim();
        const gid = gName ? refreshedGroupByName.get(gName) : undefined;
        const platforms = Array.isArray(raw.platforms)
          ? [...new Set([...(Array.isArray(prevMeta.platforms) ? prevMeta.platforms : []), ...raw.platforms.map(x => String(x || '').trim().toLowerCase()).filter(Boolean)])]
          : (raw.platform ? [...new Set([...(Array.isArray(prevMeta.platforms) ? prevMeta.platforms : []), String(raw.platform).trim().toLowerCase()])] : prevMeta.platforms);

        prefs.accounts[cid] = {
          ...prevMeta,
          label: name,
          ...(gid ? { groupId: gid } : {}),
          ...(raw.email ? { email: String(raw.email).trim() } : {}),
          ...(platforms ? { platforms } : {})
        };

        let importedCount = 0;
        if (syncCookies && Array.isArray(raw.cookies) && raw.cookies.length > 0) {
          const ckRes = await importCookiesToContainer(cid, raw.cookies, {
            domains: raw.cookieDomains || payload.domains || '',
            actor
          });
          importedCount = ckRes.imported;
          cookiesImported += importedCount;
        }
        results.push({ name, id: cid, status: 'ok', cookiesImported: importedCount });
      }

      await savePrefs(prefs);
      try { await engine?.dispatch?.({ type: 'refresh' }); } catch (_) {}

      if (permissions) {
        await permissions.appendAudit({
          actor,
          action: 'interop.importAccounts',
          outcome: 'allowed',
          detail: `created=${created}, matched=${matched}, skippedProtected=${skippedProtected}, cookiesImported=${cookiesImported}`
        });
      }

      return {
        ok: true,
        created,
        matched,
        skippedProtected,
        cookiesImported,
        results
      };
    }

    async function dispatch(msg = {}) {
      const op = String(msg.op || '');
      if (op === 'importToContainer') {
        return importCookiesToContainer(msg.containerId || msg.storeId, msg.rawText || msg.cookies, {
          platform: msg.platform,
          domains: msg.domains,
          actor: 'user'
        });
      }
      if (op === 'exportFromContainer') {
        return exportContainerCookies(msg.containerId || msg.storeId, {
          platform: msg.platform,
          domains: msg.domains,
          actor: 'user'
        });
      }
      if (op === 'openPlatformUrl') {
        const cid = String(msg.containerId || msg.storeId || '').trim();
        const rawUrl = String(msg.url || PLATFORM_LAUNCH_URLS[String(msg.platform || '').toLowerCase()] || '').trim();
        if (!cid || !/^https:\/\//i.test(rawUrl)) throw Error('无效的容器或 HTTPS 网址');
        const tab = await api.tabs.create({ cookieStoreId: cid, url: rawUrl, active: true });
        return { ok: true, tabId: tab?.id || null, url: rawUrl };
      }
      if (op === 'listInteropAccounts') {
        return listInteropAccounts({ ...msg, actor: 'user' });
      }
      if (op === 'importInteropAccounts') {
        return importInteropAccounts(msg, { actor: 'user' });
      }
      throw Error(`未知 Cookie 互导指令: ${op}`);
    }

    return {
      importCookiesToContainer,
      exportContainerCookies,
      listInteropAccounts,
      importInteropAccounts,
      dispatch
    };
  }

  const exported = {
    PLATFORM_DOMAIN_PRESETS,
    PLATFORM_LAUNCH_URLS,
    isValidCookieHost,
    isValidCookiePath,
    normalizeSameSite,
    hostMatchesAny,
    parseNetscapeCookies,
    parseCookieInput,
    buildBrowserCookiePayload,
    resolveDomainFilters,
    createCookieInterop
  };

  root.BAMYCookieInterop = exported;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
