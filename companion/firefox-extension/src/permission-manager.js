/* 火狐多账户管理-Y · 权限管理、域名防火墙与本机互操作安全策略模块
 * 设计原则（与 New-muse 桌面端保持统一安全标准）：
 * 1. 自动审批默认关闭（OFF），高危动作（付款、删除、公开发布、修改权限）硬锁死人工确认，不可绕过。
 * 2. 本机接口 Cookie 同步默认关闭（allowCookieSync: false），必须由用户主动开启。
 * 3. 支持「主号容器保护锁」：受保护容器拒绝任何外部自动修改、删除或 Cookie 覆写。
 * 4. 所有敏感操作均记录脱敏审计日志（绝不记录密码或 Cookie 明文）。
 */
(function (root) {
  'use strict';

  const STORAGE_POLICY_KEY = 'bam_y_permission_policy_v1';
  const STORAGE_AUDIT_KEY = 'bam_y_permission_audit_v1';
  const MAX_AUDIT_ENTRIES = 200;

  const HARD_DANGER_PATTERNS = [
    /\b(pay|payment|checkout|purchase|subscribe|billing|charge|transfer|withdraw)\b/i,
    /\b(delete|remove|destroy|purge|drop|terminate|revoke)\b/i,
    /\b(publish|post\s+publicly|share\s+public|change\s+password|2fa|security\s+settings)\b/i,
    /(付款|支付|扣费|订阅|转账|删除|彻底删除|清空|公开发布|修改密码|安全设置|授权登录)/i
  ];

  const DEFAULT_DOMAIN_WHITELIST = [
    'muse.ai',
    'metaaivm.com',
    'labs.google',
    'flow.google.com',
    'google.com',
    'docs.google.com',
    'drive.google.com',
    'colab.research.google.com',
    'chatgpt.com',
    'openai.com',
    'arena.ai',
    'runninghub.ai',
    'dreamina.capcut.com',
    'heygen.com'
  ];

  function defaultPolicy() {
    return {
      version: 1,
      variant: 'y',
      defaultLanguage: 'en',
      // 本机 New-muse / MCP 互操作权限控制
      allowListAccounts: true,
      allowImportAccounts: true,
      allowCookieSync: false, // 默认关闭：必须手动开启才允许本机接口读写容器 Cookies
      allowDispatchTasks: true,
      autoClearClipboardAfterCookieOp: true,
      protectedContainers: [],
      // 自动审批与域名防火墙（与 New-muse 保持同级安全红线）
      autoApproveEnabled: false, // 默认关闭
      hardDangerLocked: true, // 始终锁定不可关闭
      sheetsPolicy: 'allow_list', // 'allow_list' | 'manual' | 'allow_all'
      drivePolicy: 'manual', // 'allow_list' | 'manual'
      connectorsPolicy: 'manual', // 'allow_list' | 'manual'
      domainMode: 'whitelist_only', // 'whitelist_only' | 'blacklist_only' | 'mixed'
      domainWhitelist: [...DEFAULT_DOMAIN_WHITELIST],
      domainBlacklist: []
    };
  }

  function normalizeDomain(raw) {
    let s = String(raw || '').trim().toLowerCase();
    if (!s) return '';
    if (s.includes('://')) {
      try { s = new URL(s).hostname.toLowerCase(); } catch (_) { return ''; }
    } else {
      s = s.split('/')[0].split(':')[0];
    }
    s = s.replace(/^\*+\./, '').replace(/^\.+/, '').replace(/\.+$/, '');
    if (!s || s.length > 253 || s.includes('..')) return '';
    if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(s)) return '';
    return s;
  }

  function cleanDomainList(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const item of list) {
      const d = normalizeDomain(item);
      if (d && !seen.has(d)) {
        seen.add(d);
        out.push(d);
      }
    }
    return out;
  }

  function domainMatches(host, pattern) {
    const h = normalizeDomain(host);
    const p = normalizeDomain(pattern);
    if (!h || !p) return false;
    return h === p || h.endsWith('.' + p);
  }

  function sanitizePolicy(raw, base = defaultPolicy()) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const validSheets = new Set(['allow_list', 'manual', 'allow_all']);
    const validManualOrList = new Set(['allow_list', 'manual']);
    const validDomainModes = new Set(['whitelist_only', 'blacklist_only', 'mixed']);
    const protectedSet = new Set();
    for (const id of Array.isArray(src.protectedContainers) ? src.protectedContainers : base.protectedContainers) {
      const s = String(id || '').trim();
      if (s && s.length <= 128) protectedSet.add(s);
    }
    return {
      version: 1,
      variant: 'y',
      defaultLanguage: src.defaultLanguage === 'zh' ? 'zh' : 'en',
      allowListAccounts: src.allowListAccounts !== undefined ? Boolean(src.allowListAccounts) : base.allowListAccounts,
      allowImportAccounts: src.allowImportAccounts !== undefined ? Boolean(src.allowImportAccounts) : base.allowImportAccounts,
      allowCookieSync: src.allowCookieSync !== undefined ? Boolean(src.allowCookieSync) : base.allowCookieSync,
      allowDispatchTasks: src.allowDispatchTasks !== undefined ? Boolean(src.allowDispatchTasks) : base.allowDispatchTasks,
      autoClearClipboardAfterCookieOp: src.autoClearClipboardAfterCookieOp !== undefined
        ? Boolean(src.autoClearClipboardAfterCookieOp)
        : base.autoClearClipboardAfterCookieOp,
      protectedContainers: [...protectedSet],
      autoApproveEnabled: src.autoApproveEnabled !== undefined ? Boolean(src.autoApproveEnabled) : base.autoApproveEnabled,
      hardDangerLocked: true, // 硬锁死：永不允许关闭高危人工审核
      sheetsPolicy: validSheets.has(src.sheetsPolicy) ? src.sheetsPolicy : base.sheetsPolicy,
      drivePolicy: validManualOrList.has(src.drivePolicy) ? src.drivePolicy : base.drivePolicy,
      connectorsPolicy: validManualOrList.has(src.connectorsPolicy) ? src.connectorsPolicy : base.connectorsPolicy,
      domainMode: validDomainModes.has(src.domainMode) ? src.domainMode : base.domainMode,
      domainWhitelist: src.domainWhitelist !== undefined ? cleanDomainList(src.domainWhitelist) : [...base.domainWhitelist],
      domainBlacklist: src.domainBlacklist !== undefined ? cleanDomainList(src.domainBlacklist) : [...base.domainBlacklist]
    };
  }

  function isHardDangerAction(text) {
    const s = String(text || '').trim();
    if (!s) return false;
    return HARD_DANGER_PATTERNS.some(re => re.test(s));
  }

  function evaluateDomain(policy, urlOrHost) {
    const host = normalizeDomain(urlOrHost);
    if (!host) return { allowed: false, reason: 'invalid_domain', host: '' };
    const p = sanitizePolicy(policy);
    if (p.domainBlacklist.some(rule => domainMatches(host, rule))) {
      return { allowed: false, reason: 'blacklisted', host };
    }
    if (p.domainMode === 'blacklist_only') {
      return { allowed: true, reason: 'not_blacklisted', host };
    }
    if (p.domainWhitelist.some(rule => domainMatches(host, rule))) {
      return { allowed: true, reason: 'whitelisted', host };
    }
    return { allowed: false, reason: 'not_in_whitelist', host };
  }

  function evaluateApprovalRequest(policy, req = {}) {
    const p = sanitizePolicy(policy);
    const summary = String(req.action || req.text || req.title || '').trim();
    if (isHardDangerAction(summary)) {
      return { decision: 'manual', reason: 'hard_danger_locked', host: normalizeDomain(req.url || req.host || '') };
    }
    if (!p.autoApproveEnabled) {
      return { decision: 'manual', reason: 'master_off', host: normalizeDomain(req.url || req.host || '') };
    }
    const targetUrl = String(req.url || req.host || '').trim();
    if (targetUrl) {
      const dom = evaluateDomain(p, targetUrl);
      if (!dom.allowed) {
        return { decision: 'block', reason: dom.reason, host: dom.host };
      }
    }
    const kind = String(req.kind || 'website').toLowerCase();
    if (kind === 'sheets') {
      if (p.sheetsPolicy === 'manual') return { decision: 'manual', reason: 'sheets_manual', host: normalizeDomain(targetUrl) };
      return { decision: 'approve', reason: 'sheets_policy', host: normalizeDomain(targetUrl) };
    }
    if (kind === 'drive') {
      if (p.drivePolicy === 'manual') return { decision: 'manual', reason: 'drive_manual', host: normalizeDomain(targetUrl) };
      return { decision: 'approve', reason: 'drive_policy', host: normalizeDomain(targetUrl) };
    }
    if (kind === 'connector') {
      if (p.connectorsPolicy === 'manual') return { decision: 'manual', reason: 'connector_manual', host: normalizeDomain(targetUrl) };
      return { decision: 'approve', reason: 'connector_policy', host: normalizeDomain(targetUrl) };
    }
    return { decision: 'approve', reason: 'domain_allowed', host: normalizeDomain(targetUrl) };
  }

  function checkInteropAccess(policy, capability, containerId = '') {
    const p = sanitizePolicy(policy);
    const cid = String(containerId || '').trim();
    const isProtected = cid && p.protectedContainers.includes(cid);

    if (capability === 'list_accounts') {
      return p.allowListAccounts
        ? { allowed: true, reason: 'ok' }
        : { allowed: false, reason: '已关闭「允许本机读取账号清单」权限，请在火狐插件「设置 → 权限管理」开启' };
    }
    if (capability === 'import_accounts') {
      if (!p.allowImportAccounts) {
        return { allowed: false, reason: '已关闭「允许本机推送/新建账号」权限，请在火狐插件「设置 → 权限管理」开启' };
      }
      if (isProtected) {
        return { allowed: false, reason: '该容器已开启主号保护锁，拒绝外部自动修改' };
      }
      return { allowed: true, reason: 'ok' };
    }
    if (capability === 'cookie_sync') {
      if (!p.allowCookieSync) {
        return { allowed: false, reason: '出于安全保护，本机接口 Cookie 同步默认关闭；请先在火狐插件「设置 → 权限管理」手动开启' };
      }
      if (isProtected) {
        return { allowed: false, reason: '该容器已开启主号保护锁，拒绝外部读取或覆写 Cookie' };
      }
      return { allowed: true, reason: 'ok' };
    }
    if (capability === 'dispatch_tasks') {
      if (!p.allowDispatchTasks) {
        return { allowed: false, reason: '已关闭「允许外部派发任务」权限，请在火狐插件「设置 → 权限管理」开启' };
      }
      if (isProtected) {
        return { allowed: false, reason: '该容器已开启主号保护锁，拒绝外部任务调度' };
      }
      return { allowed: true, reason: 'ok' };
    }
    return { allowed: false, reason: '未知的权限能力项' };
  }

  function createPermissionManager(api) {
    let cachedPolicy = null;
    let cachedAudit = null;

    async function loadPolicy() {
      if (cachedPolicy) return cachedPolicy;
      try {
        const stored = await api.storage.local.get(STORAGE_POLICY_KEY);
        cachedPolicy = sanitizePolicy(stored?.[STORAGE_POLICY_KEY], defaultPolicy());
      } catch (_) {
        cachedPolicy = defaultPolicy();
      }
      return cachedPolicy;
    }

    async function savePolicy(patch = {}) {
      const current = await loadPolicy();
      const merged = sanitizePolicy({ ...current, ...(patch && typeof patch === 'object' ? patch : {}) }, current);
      cachedPolicy = merged;
      try {
        await api.storage.local.set({ [STORAGE_POLICY_KEY]: merged });
      } catch (_) {}
      await appendAudit({
        actor: 'user',
        action: 'policy.update',
        outcome: 'allowed',
        detail: `autoApprove=${merged.autoApproveEnabled}, cookieSync=${merged.allowCookieSync}, protected=${merged.protectedContainers.length}`
      });
      try { api.runtime?.sendMessage?.({ event: 'bam.y.permissions.changed', policy: merged })?.catch?.(() => {}); } catch (_) {}
      return merged;
    }

    async function loadAudit() {
      if (cachedAudit) return cachedAudit;
      try {
        const stored = await api.storage.local.get(STORAGE_AUDIT_KEY);
        cachedAudit = Array.isArray(stored?.[STORAGE_AUDIT_KEY]) ? stored[STORAGE_AUDIT_KEY].slice(-MAX_AUDIT_ENTRIES) : [];
      } catch (_) {
        cachedAudit = [];
      }
      return cachedAudit;
    }

    async function appendAudit(entry = {}) {
      const list = await loadAudit();
      const row = {
        at: Date.now(),
        actor: String(entry.actor || 'local').slice(0, 40),
        action: String(entry.action || 'unknown').slice(0, 64),
        outcome: entry.outcome === 'blocked' ? 'blocked' : 'allowed',
        containerId: String(entry.containerId || '').slice(0, 80),
        detail: String(entry.detail || '').slice(0, 240)
      };
      list.push(row);
      if (list.length > MAX_AUDIT_ENTRIES) list.splice(0, list.length - MAX_AUDIT_ENTRIES);
      cachedAudit = list;
      try {
        await api.storage.local.set({ [STORAGE_AUDIT_KEY]: list });
      } catch (_) {}
      return row;
    }

    async function clearAudit() {
      cachedAudit = [];
      try {
        await api.storage.local.set({ [STORAGE_AUDIT_KEY]: [] });
      } catch (_) {}
      return { ok: true, count: 0 };
    }

    async function toggleProtectedContainer(containerId, forceState) {
      const cid = String(containerId || '').trim();
      if (!cid) throw Error('缺少容器 ID');
      const cur = await loadPolicy();
      const set = new Set(cur.protectedContainers);
      const next = forceState !== undefined ? Boolean(forceState) : !set.has(cid);
      if (next) set.add(cid);
      else set.delete(cid);
      const saved = await savePolicy({ protectedContainers: [...set] });
      await appendAudit({
        actor: 'user',
        action: next ? 'container.protect' : 'container.unprotect',
        outcome: 'allowed',
        containerId: cid,
        detail: next ? '已开启主号保护锁' : '已解除主号保护锁'
      });
      return { ok: true, protected: next, policy: saved };
    }

    async function checkInterop(capability, containerId = '', actor = 'new-muse') {
      const p = await loadPolicy();
      const res = checkInteropAccess(p, capability, containerId);
      if (!res.allowed) {
        await appendAudit({
          actor,
          action: `interop.${capability}`,
          outcome: 'blocked',
          containerId,
          detail: res.reason
        });
      }
      return res;
    }

    async function dispatch(msg = {}) {
      const op = String(msg.op || 'get');
      if (op === 'get' || op === 'state') {
        const [policy, audit] = await Promise.all([loadPolicy(), loadAudit()]);
        return { ok: true, policy, auditCount: audit.length, recentAudit: audit.slice(-40).reverse() };
      }
      if (op === 'save' || op === 'update') {
        const policy = await savePolicy(msg.policy || msg.patch || msg);
        return { ok: true, policy };
      }
      if (op === 'toggleProtect') {
        return toggleProtectedContainer(msg.containerId, msg.protected);
      }
      if (op === 'evaluateDomain') {
        const policy = await loadPolicy();
        return { ok: true, ...evaluateDomain(policy, msg.url || msg.host || '') };
      }
      if (op === 'evaluateApproval') {
        const policy = await loadPolicy();
        return { ok: true, ...evaluateApprovalRequest(policy, msg.request || msg) };
      }
      if (op === 'audit') {
        const audit = await loadAudit();
        const lim = Math.max(1, Math.min(200, Number(msg.limit || 80)));
        return { ok: true, entries: audit.slice(-lim).reverse() };
      }
      if (op === 'clearAudit') {
        return clearAudit();
      }
      throw Error(`未知权限管理指令: ${op}`);
    }

    return {
      getPolicy: loadPolicy,
      savePolicy,
      toggleProtectedContainer,
      checkInterop,
      appendAudit,
      getAudit: loadAudit,
      clearAudit,
      evaluateDomain: async (u) => evaluateDomain(await loadPolicy(), u),
      evaluateApproval: async (r) => evaluateApprovalRequest(await loadPolicy(), r),
      dispatch
    };
  }

  const exported = {
    STORAGE_POLICY_KEY,
    STORAGE_AUDIT_KEY,
    DEFAULT_DOMAIN_WHITELIST,
    defaultPolicy,
    normalizeDomain,
    domainMatches,
    sanitizePolicy,
    isHardDangerAction,
    evaluateDomain,
    evaluateApprovalRequest,
    checkInteropAccess,
    createPermissionManager
  };

  root.BAMYPermissions = exported;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
