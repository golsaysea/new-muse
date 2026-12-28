/* 账号配置备份（导出 / 导入），在后台运行。
 * 内容：全部账号（容器名称、颜色、分组）、每个账号的登录 Cookie（Google / Flow / RunningHub）、Flow 登录邮箱密码和 2FA、
 *       RunningHub 邀请码、Gemini Key。（RunningHub API Key 已停用，不导出。）
 * 文件一律加密：用导出时设的密码（PBKDF2-SHA256 31 万次）派生 AES-256-GCM 密钥；没有密码打不开，改动一个字节也打不开。
 * 导入：按邮箱（没有邮箱按名称）对上已有账号，对不上就新建容器；Cookie 写回对应容器；已有的 Key 不重复添加。 */
(root => {
  'use strict';
  const ITER = 310000;
  const MIN_ITER = 100000;
  const MAX_ITER = 2000000;
  const VALID_COLORS = new Set(['blue', 'turquoise', 'green', 'yellow', 'orange', 'red', 'pink', 'purple', 'toolbar']);
  const VALID_ICONS = new Set(['fingerprint', 'briefcase', 'dollar', 'cart', 'circle', 'gift', 'vacation', 'food', 'fruit', 'pet', 'tree', 'chill', 'fence']);
  const VALID_SAME_SITE = new Set(['no_restriction', 'lax', 'strict', 'unspecified']);
  const te = new TextEncoder(), td = new TextDecoder();
  const b64 = u8 => {
    let s = '';
    for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode(...u8.subarray(i, i + 32768));
    return btoa(s);
  };
  const unb64 = s => {
    const bin = atob(String(s || ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };
  async function keyFrom(password, salt, iter = ITER) {
    const pwBytes = te.encode(String(password || ''));
    try {
      const base = await crypto.subtle.importKey('raw', pwBytes, 'PBKDF2', false, ['deriveKey']);
      return await crypto.subtle.deriveKey(
        { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter },
        base,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
      );
    } finally {
      pwBytes.fill(0);
    }
  }
  async function seal(obj, password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plainBytes = te.encode(JSON.stringify(obj));
    try {
      const data = new Uint8Array(
        await crypto.subtle.encrypt({ name: 'AES-GCM', iv, tagLength: 128 }, await keyFrom(password, salt, ITER), plainBytes)
      );
      return { app: '火狐多账户管理', type: 'account-backup', v: 1, kdf: 'PBKDF2-SHA256', iter: ITER, salt: b64(salt), iv: b64(iv), data: b64(data) };
    } finally {
      plainBytes.fill(0);
    }
  }
  async function open(text, password) {
    let f;
    try { f = JSON.parse(text); } catch (_) { throw Error('不是账号配置文件'); }
    if (!f || f.type !== 'account-backup' || typeof f.salt !== 'string' || typeof f.iv !== 'string' || typeof f.data !== 'string') {
      throw Error('不是账号配置文件');
    }
    if (f.v !== undefined && f.v !== 1) throw Error('不支持的账号配置文件版本');
    if (f.kdf !== undefined && f.kdf !== 'PBKDF2-SHA256') throw Error('不是账号配置文件');
    const iter = f.iter === undefined ? ITER : Number(f.iter);
    if (!Number.isInteger(iter) || iter < MIN_ITER || iter > MAX_ITER) throw Error('不是账号配置文件');
    let salt, iv, cipher;
    try {
      salt = unb64(f.salt);
      iv = unb64(f.iv);
      cipher = unb64(f.data);
    } catch (_) {
      throw Error('不是账号配置文件');
    }
    if (salt.length !== 16 || iv.length !== 12 || cipher.length < 18) throw Error('不是账号配置文件');
    let plainBytes = null;
    try {
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, tagLength: 128 }, await keyFrom(password, salt, iter), cipher);
      plainBytes = new Uint8Array(plain);
      return JSON.parse(td.decode(plainBytes));
    } catch (_) {
      throw Error('密码不对，或者文件已损坏');
    } finally {
      if (plainBytes) plainBytes.fill(0);
    }
  }

  function isValidCookieHost(host) {
    if (!host || host.length > 253 || host.includes('..')) return false;
    const labels = host.split('.');
    return labels.every(lbl => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(lbl));
  }
  function isValidCookiePath(cpath) {
    if (!cpath || !cpath.startsWith('/') || cpath.startsWith('//')) return false;
    if (/[\x00-\x1f\x7f\s\\?#;]/.test(cpath)) return false;
    if (/(?:^|\/)\.\.(?:\/|$)/.test(cpath)) return false;
    return true;
  }

  const COOKIE_KEYS = ['name', 'value', 'domain', 'hostOnly', 'path', 'secure', 'httpOnly', 'sameSite', 'session', 'expirationDate', 'firstPartyDomain', 'partitionKey'];
  const BACKUP_COOKIE_DOMAIN_WHITELIST = [
    'google.com',
    'google',
    'labs.google',
    'flow.google.com',
    'googleapis.com',
    'googleusercontent.com',
    'gstatic.com',
    'gmail.com',
    'youtube.com',
    'runninghub.ai',
    'runninghub.cn',
    'chatgpt.com',
    'openai.com',
    'oaistatic.com',
    'oaiusercontent.com',
    'dreamina.capcut.com',
    'capcut.com',
    'capcutapi.com',
    'capcutapi.us',
    'muse.ai',
    'metaaivm.com',
    'meta.com',
    'heygen.com',
    'heygen.ai',
    'elevenlabs.io',
    'dola.com',
    'higgsfield.ai',
    'cloudflare.com'
  ];
  function isAllowedBackupCookieDomain(domain) {
    const host = String(domain || '').trim().toLowerCase().replace(/^\.+/, '').replace(/\.+$/, '');
    if (!host) return false;
    for (const base of BACKUP_COOKIE_DOMAIN_WHITELIST) {
      if (host === base || host.endsWith('.' + base)) return true;
    }
    if (/^(?:[a-z0-9-]+\.)*google\.(?:com?\.)?[a-z]{2}$/.test(host)) return true;
    return false;
  }

  function createBackup(api, { engine, flowTasks, runningHub, gemini }) {
    async function prefs() { return ((await api.storage.local.get('bam_rebuild_prefs')).bam_rebuild_prefs) || { groups: [], accounts: {} }; }
    async function cookiesOf(storeId) {
      const seen = new Set(), out = [];
      const add = list => {
        for (const c of list || []) {
          if (!isAllowedBackupCookieDomain(c?.domain)) continue;
          const k = [c.domain, c.path, c.name, JSON.stringify(c.partitionKey || null)].join('|');
          if (seen.has(k)) continue;
          seen.add(k);
          const o = {};
          for (const x of COOKIE_KEYS) if (c[x] !== undefined) o[x] = c[x];
          out.push(o);
        }
      };
      add(await api.cookies.getAll({ storeId }).catch(() => []));
      add(await api.cookies.getAll({ storeId, firstPartyDomain: null }).catch(() => []));
      add(await api.cookies.getAll({ storeId, partitionKey: {} }).catch(() => []));
      return out;
    }
    async function exportAll(password) {
      if (String(password || '').length < 6) throw Error('密码至少 6 位');
      if (root.BAMVault?.isLocked?.() || (root.__bamKeePassVaultInstance?.isConfigured?.() && !root.__bamKeePassVaultInstance?.isUnlocked?.())) {
        throw Error('密码库处于锁定状态，请先解锁密码库后再导出配置');
      }
      const [cs, p, flow, rhState, gem] = await Promise.all([
        api.contextualIdentities.query({}),
        prefs(),
        flowTasks.dispatch({ op: 'backupAccounts' }),
        runningHub.dispatch({ op: 'state' }),
        gemini.dispatch({ op: 'export' })
      ]);
      const groupName = new Map((p.groups || []).map(g => [g.id, String(g.name || '').trim()]));
      const accounts = [];
      let cookieN = 0;
      for (const c of cs) {
        const id = c.cookieStoreId, meta = (p.accounts || {})[id] || {}, f = (flow || {})[id] || {};
        const cookies = await cookiesOf(id);
        cookieN += cookies.length;
        const gid = meta.groupId || meta.group;
        const cleanAuthType = (meta.authType === 'auto' || meta.authType === 'google' || meta.authType === 'third_party_email')
          ? meta.authType
          : undefined;
        const cleanPlatforms = Array.isArray(meta.platforms)
          ? [...new Set(meta.platforms.map(x => {
              const s = String(x || '').trim().toLowerCase();
              return s && root.BAMPlatformRegistry?.canonicalPlatform ? root.BAMPlatformRegistry.canonicalPlatform(s) : s;
            }).filter(Boolean))]
          : undefined;
        accounts.push({
          name: (typeof meta.label === 'string' && meta.label.trim()) || c.name,
          color: c.color,
          icon: c.icon,
          group: (gid && groupName.get(gid)) || '',
          vaultUid: typeof meta.vaultUid === 'string' ? meta.vaultUid : '',
          ...(cleanAuthType !== undefined ? { authType: cleanAuthType } : {}),
          ...(cleanPlatforms !== undefined ? { platforms: cleanPlatforms } : {}),
          order: Number.isFinite(meta.order) ? meta.order : undefined,
          flow: f,
          cookies
        });
      }
      const body = {
        v: 1,
        at: Date.now(),
        groups: (p.groups || []).map(g => String(g.name || '').trim()).filter(Boolean),
        urlPresets: Array.isArray(p.urlPresets) ? p.urlPresets : undefined,
        homeUrl: typeof p.homeUrl === 'string' ? p.homeUrl : undefined,
        interval: Number.isFinite(p.interval) ? p.interval : undefined,
        accounts,
        gemini: gem || [],
        rhInvite: (rhState && rhState.inviteCode) || ''
      };
      const file = await seal(body, password);
      const blob = new Blob([JSON.stringify(file)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const d = new Date(), pad = n => String(n).padStart(2, '0');
      const name = `火狐多账户管理-账号配置-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.json`;
      let started = false;
      try {
        await api.downloads.download({ url, filename: name, saveAs: true, conflictAction: 'uniquify' });
        started = true;
      } finally {
        if (started) setTimeout(() => URL.revokeObjectURL(url), 120000);
        else URL.revokeObjectURL(url);
      }
      return { accounts: accounts.length, cookies: cookieN, gemini: (gem || []).length };
    }
    async function importAll(text, password) {
      const b = await open(text, password);
      if (!b || !Array.isArray(b.accounts)) throw Error('文件里没有账号');
      const hasSecretCreds = b.accounts.some(a => a?.flow && (a.flow.password || a.flow.twoFactorCode))
        || (Array.isArray(b.gemini) && b.gemini.length > 0);
      if (hasSecretCreds && (root.BAMVault?.isLocked?.() || (root.__bamKeePassVaultInstance?.isConfigured?.() && !root.__bamKeePassVaultInstance?.isUnlocked?.()))) {
        throw Error('密码库处于锁定状态，请先解锁密码库后再导入配置，以免丢失账号密码与 API Key');
      }
      // 分组：按名称对上，没有就建
      let p = await prefs();
      for (const g of b.groups || []) {
        const gName = typeof g === 'string' ? g.trim() : '';
        if (gName && gName !== '未分组' && !(p.groups || []).some(x => String(x.name || '').trim() === gName)) {
          await engine.dispatch({ type: 'group.create', name: gName }).catch(() => {});
        }
      }
      p = await prefs();
      const groupId = new Map((p.groups || []).map(g => [String(g.name || '').trim(), g.id]));
      const acctMeta = p.accounts && typeof p.accounts === 'object' ? p.accounts : {};
      const recycledIds = new Set(
        Object.entries(acctMeta).filter(([, m]) => m && m.recycled === true).map(([cid]) => cid)
      );
      const cs = await api.contextualIdentities.query({});
      const validIds = new Set(cs.map(c => c.cookieStoreId));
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
      const flowNow = await flowTasks.dispatch({ op: 'backupAccounts' }).catch(() => ({}));
      const byEmailActive = new Map();
      const byEmailRecycled = new Map();
      const emailOfCid = new Map();
      const recordKnownEmail = (id, raw) => {
        if (!validIds.has(id) || typeof raw !== 'string' || !raw.trim()) return;
        const k = emailKey(raw);
        if (!k) return;
        if (!emailOfCid.has(id)) emailOfCid.set(id, k);
        if (recycledIds.has(id)) {
          if (!byEmailRecycled.has(k)) byEmailRecycled.set(k, id);
        } else if (!byEmailActive.has(k)) {
          byEmailActive.set(k, id);
        }
      };
      for (const [id, a] of Object.entries(flowNow || {})) {
        if (a && typeof a.email === 'string') recordKnownEmail(id, a.email);
      }
      const knownEmails = root.BAMContainerCoordinator?.getAllKnownEmails?.();
      if (knownEmails) {
        const entries = knownEmails instanceof Map ? knownEmails.entries() : Object.entries(knownEmails);
        for (const [id, raw] of entries) recordKnownEmail(id, raw);
      }
      for (const [id, m] of Object.entries(acctMeta)) {
        if (m && typeof m.email === 'string') recordKnownEmail(id, m.email);
      }
      const byName = new Map();
      for (const c of cs) {
        if (recycledIds.has(c.cookieStoreId)) continue;
        if (!byName.has(c.name)) byName.set(c.name, []);
        byName.get(c.name).push(c.cookieStoreId);
      }
      const claimedIds = new Set();
      const unrecycledIds = new Set();
      const pendingAccountMeta = new Map();
      let created = 0, matched = 0, cookieN = 0, cookieFail = 0, credFail = 0;
      for (const a of b.accounts) {
        if (!a || typeof a !== 'object') continue;
        const ek = emailKey((a.flow && a.flow.email) || a.email || '');
        const acctName = String(a.name || '').trim().slice(0, 60) || '账号';
        const activeEmailId = ek ? byEmailActive.get(ek) : null;
        const recycledEmailId = (!activeEmailId && ek) ? byEmailRecycled.get(ek) : null;
        let nameId = null;
        const nameCandidates = byName.get(acctName);
        if (nameCandidates) {
          nameId = nameCandidates.find(cid => !recycledIds.has(cid) && !claimedIds.has(cid) && !(ek && emailOfCid.get(cid) && emailOfCid.get(cid) !== ek)) || null;
        }
        let id = (activeEmailId && !claimedIds.has(activeEmailId) ? activeEmailId : null);
        if (!id && recycledEmailId && !claimedIds.has(recycledEmailId)) {
          await engine.dispatch({ type: 'account.restore', ids: [recycledEmailId] }).catch(() => {});
          recycledIds.delete(recycledEmailId);
          unrecycledIds.add(recycledEmailId);
          byEmailRecycled.delete(ek);
          byEmailActive.set(ek, recycledEmailId);
          if (!byName.has(acctName)) byName.set(acctName, []);
          byName.get(acctName).push(recycledEmailId);
          id = recycledEmailId;
        }
        if (!id) id = nameId;
        if (id) {
          matched++;
        } else {
          const color = VALID_COLORS.has(a.color) ? a.color : 'blue';
          const icon = VALID_ICONS.has(a.icon) ? a.icon : 'circle';
          const c = await api.contextualIdentities.create({ name: acctName, color, icon });
          id = c.cookieStoreId;
          if (!byName.has(c.name)) byName.set(c.name, []);
          byName.get(c.name).push(id);
          created++;
        }
        if (ek) {
          emailOfCid.set(id, ek);
          byEmailActive.set(ek, id);
        }
        claimedIds.add(id);
        for (const ck of Array.isArray(a.cookies) ? a.cookies : []) {
          if (!ck || typeof ck !== 'object') { cookieFail++; continue; }
          if (!ck.session && ck.expirationDate && ck.expirationDate * 1000 < Date.now()) continue;
          const ckName = typeof ck.name === 'string' ? ck.name : '';
          if (!ckName || /[\x00-\x20\x7f;=]/.test(ckName)) { cookieFail++; continue; }
          const rawDomain = String(ck.domain || '').trim();
          const host = rawDomain.replace(/^\./, '');
          const cpath = String(ck.path || '/');
          if (!isValidCookieHost(host) || !isValidCookiePath(cpath)) { cookieFail++; continue; }
          const isHostPrefix = ckName.startsWith('__Host-');
          const isSecurePrefix = isHostPrefix || ckName.startsWith('__Secure-');
          if (isHostPrefix && cpath !== '/') { cookieFail++; continue; }
          const secure = isSecurePrefix ? true : !!ck.secure;
          const urlStr = `${secure ? 'https' : 'http'}://${host}${cpath}`;
          let parsed;
          try { parsed = new URL(urlStr); } catch (_) { cookieFail++; continue; }
          if (parsed.hostname.toLowerCase() !== host.toLowerCase()) { cookieFail++; continue; }
          const o = {
            url: urlStr,
            name: ckName,
            value: String(ck.value ?? ''),
            path: cpath,
            secure,
            httpOnly: !!ck.httpOnly,
            storeId: id
          };
          if (!ck.hostOnly && !isHostPrefix) o.domain = rawDomain.startsWith('.') ? '.' + host : host;
          if (ck.sameSite && VALID_SAME_SITE.has(ck.sameSite)) o.sameSite = ck.sameSite;
          if (!ck.session && Number.isFinite(ck.expirationDate)) o.expirationDate = ck.expirationDate;
          if (typeof ck.firstPartyDomain === 'string' && ck.firstPartyDomain) o.firstPartyDomain = ck.firstPartyDomain;
          if (ck.partitionKey && typeof ck.partitionKey === 'object') o.partitionKey = ck.partitionKey;
          try {
            await api.cookies.set(o);
            cookieN++;
          } catch (_) {
            if (o.partitionKey !== undefined || o.firstPartyDomain !== undefined) {
              const fallback = { ...o };
              delete fallback.partitionKey;
              delete fallback.firstPartyDomain;
              try { await api.cookies.set(fallback); cookieN++; continue; } catch (__) {}
            }
            cookieFail++;
          }
        }
        const f = a.flow && typeof a.flow === 'object' ? a.flow : {};
        if (f.email || f.password || f.twoFactorCode || f.enabled !== undefined) {
          try { await flowTasks.dispatch({ op: 'restoreAccount', id, ...f }); } catch (_) { credFail++; }
        }
        const gName = typeof a.group === 'string' ? a.group.trim() : '';
        const g = gName && groupId.get(gName);
        if (g) await engine.dispatch({ type: 'account.move', ids: [id], groupId: g }).catch(() => {});
        const rawAuth = typeof a.authType === 'string' ? a.authType.trim() : '';
        const hasAuthType = rawAuth === 'auto' || rawAuth === 'google' || rawAuth === 'third_party_email';
        const hasPlatforms = Array.isArray(a.platforms);
        const cleanPlatforms = hasPlatforms
          ? [...new Set(a.platforms.map(x => {
              const s = String(x || '').trim().toLowerCase();
              return s && root.BAMPlatformRegistry?.canonicalPlatform ? root.BAMPlatformRegistry.canonicalPlatform(s) : s;
            }).filter(Boolean))]
          : null;
        const cleanVaultUid = typeof a.vaultUid === 'string' ? a.vaultUid.trim() : '';
        let engineHandledAuth = false;
        let engineHandledPlat = false;
        if (hasAuthType) {
          const authRes = await engine.dispatch({ type: 'account.setAuthType', ids: [id], authType: rawAuth }).catch(() => null);
          engineHandledAuth = Boolean(authRes && authRes.ok === true && Array.isArray(authRes.updated) && authRes.updated.includes(id));
        }
        if (hasPlatforms) {
          const platRes = await engine.dispatch({ type: 'account.setPlatforms', ids: [id], platforms: cleanPlatforms }).catch(() => null);
          engineHandledPlat = Boolean(platRes && platRes.ok === true && Array.isArray(platRes.updated) && platRes.updated.includes(id));
        }
        if ((hasAuthType && !engineHandledAuth) || (hasPlatforms && !engineHandledPlat) || cleanVaultUid) {
          const patch = {};
          if (hasAuthType && !engineHandledAuth) patch.authType = rawAuth;
          if (hasPlatforms && !engineHandledPlat) {
            patch.platforms = cleanPlatforms;
            patch.platformsMigratedV1 = true;
          }
          if (cleanVaultUid) patch.vaultUid = cleanVaultUid;
          pendingAccountMeta.set(id, patch);
        }
      }
      if ((pendingAccountMeta.size > 0 || unrecycledIds.size > 0) && typeof api.storage?.local?.set === 'function') {
        const curPrefs = await prefs().catch(() => ({ groups: [], accounts: {} }));
        if (!curPrefs.accounts || typeof curPrefs.accounts !== 'object') curPrefs.accounts = {};
        for (const cid of unrecycledIds) {
          if (curPrefs.accounts[cid] && curPrefs.accounts[cid].recycled === true) {
            const nextMeta = { ...curPrefs.accounts[cid], recycled: false };
            delete nextMeta.recycledAt;
            delete nextMeta.prevGroupId;
            curPrefs.accounts[cid] = nextMeta;
          }
        }
        for (const [cid, patch] of pendingAccountMeta.entries()) {
          const cur = curPrefs.accounts[cid] && typeof curPrefs.accounts[cid] === 'object' ? curPrefs.accounts[cid] : {};
          const nextMeta = { ...cur, ...patch };
          const effAuth = nextMeta.authType;
          if (patch.platforms && effAuth === 'third_party_email' && root.BAMPlatformRegistry?.isEligible) {
            nextMeta.platforms = patch.platforms.filter(pid => root.BAMPlatformRegistry.isEligible('third_party_email', pid));
          }
          curPrefs.accounts[cid] = nextMeta;
        }
        await api.storage.local.set({ bam_rebuild_prefs: curPrefs }).catch(() => {});
      }
      if (b.homeUrl !== undefined || b.interval !== undefined) {
        const setPatch = {};
        if (typeof b.homeUrl === 'string') setPatch.homeUrl = b.homeUrl;
        if (Number.isFinite(b.interval)) setPatch.interval = b.interval;
        if (Object.keys(setPatch).length) await engine.dispatch({ type: 'settings.save', settings: setPatch }).catch(() => {});
      }
      let gem = { added: 0, dup: 0 };
      if (Array.isArray(b.gemini) && b.gemini.length) {
        try { gem = await gemini.dispatch({ op: 'importList', list: b.gemini }) || gem; } catch (_) { credFail++; }
      }
      if (b.rhInvite) {
        const st = await runningHub.dispatch({ op: 'state' }).catch(() => null);
        if (st && !st.inviteCode) await runningHub.dispatch({ op: 'setInvite', inviteCode: b.rhInvite }).catch(() => {});
      }
      return { created, matched, cookies: cookieN, cookieFail, credFail, gemini: gem.added || 0 };
    }
    return { dispatch: msg => msg?.op === 'export' ? exportAll(msg.password) : msg?.op === 'import' ? importAll(msg.text, msg.password) : Promise.reject(Error('未知操作')) };
  }
  root.BAMBackup = { createBackup, seal, open };
})(typeof globalThis !== 'undefined' ? globalThis : this);
