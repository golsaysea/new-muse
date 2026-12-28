/* 账号池模块 · HeyGen（免费账号 3 条/月，Flow 对齐 9 档子菜单，单号登录 + 保留手动打开，不做批量自动登录） */
(() => {
  'use strict';
  const { $, el, X, toast } = Tk;
  const HEYGEN_URL = 'https://app.heygen.com/';
  const HEYGEN_LOGIN_URL = 'https://app.heygen.com/login';
  const GROUP_NAME = 'HeyGen';
  const DEFAULT_QUOTA_LIMIT = 3;

  const hgSend = async (op, p = {}) => {
    const msg = { type: 'bam.heygen', op, ...p };
    const r = Tk.sendBg ? await Tk.sendBg(msg) : await browser.runtime.sendMessage(msg);
    if (!r?.ok) throw Error(r?.error || X.noBackend);
    return r.data;
  };

  let hgFilter = 'all';
  let hgStatsSig = '';
  let hgTimer = null;
  let keepAliveBusy = false;
  const hgRowCache = new Map();
  const hgLoggingIds = new Map();
  const isHgNoCredsErr = msg => /未保存密码|没有密码|无凭据|noCreds|KeePass未解锁或无凭据|otp_required|需收邮件验证码/i.test(String(msg || ''));

  const SUB_TABS = [
    ['all', '全部'],
    ['ready', '可用'],
    ['unchecked', '未检测'],
    ['working', '进行中'],
    ['noCredits', '额度用完'],
    ['cooldown', '冷却中'],
    ['signedOut', '未登录'],
    ['loginFailed', '登录失败'],
    ['unusable', '不能用'],
    ['off', '已停用']
  ];

  function patchHeyGenAccounts(ids, mutator) {
    const idSet = new Set(ids);
    const patches = [];
    const lists = [];
    if (Array.isArray(Tk.data?.heygen?.accounts)) lists.push(Tk.data.heygen.accounts);
    if (Array.isArray(Tk.data?.heygenAccounts) && Tk.data.heygenAccounts !== Tk.data?.heygen?.accounts) {
      lists.push(Tk.data.heygenAccounts);
    }
    for (const list of lists) {
      for (const a of list) {
        if (!a || !idSet.has(a.id)) continue;
        const snap = {
          enabled: a.enabled,
          status: a.status,
          cooldownUntil: a.cooldownUntil,
          reloginCooldownUntil: a.reloginCooldownUntil,
          reloginFailCount: a.reloginFailCount,
          quotaRemaining: a.quotaRemaining,
          quotaUsed: a.quotaUsed,
          lastError: a.lastError,
          failReason: a.failReason
        };
        mutator(a);
        hgRowCache.delete(a.id);
        patches.push(() => { Object.assign(a, snap); hgRowCache.delete(a.id); });
      }
    }
    return () => { for (let i = patches.length - 1; i >= 0; i--) patches[i](); };
  }

  if (typeof browser !== 'undefined' && browser.runtime?.onMessage?.addListener) {
    browser.runtime.onMessage.addListener((m, sender) => {
      if (sender && sender.tab) return;
      if (m?.event === 'bam.heygen.changed' && Tk.acctShared?.getPlatId() === 'heygen') {
        clearTimeout(hgTimer);
        hgTimer = setTimeout(() => { void Tk.refresh(); }, 250);
      }
    });
  }

  function injectCss() {
    if ($('heygen-acct-css')) return;
    const st = el('style');
    st.id = 'heygen-acct-css';
    st.textContent = `
      .hg-qbadge{display:inline-flex;align-items:center;justify-content:center;min-width:38px;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600;line-height:1.3;font-variant-numeric:tabular-nums;background:var(--soft2);color:var(--text)}
      .hg-qbadge.ok{background:var(--ok-soft);color:var(--ok)}
      .hg-qbadge.warn{background:var(--warn-soft);color:var(--warn)}
      .hg-qbadge.bad{background:var(--bad-soft);color:var(--bad)}
      .hg-ka-toggle{display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:6px;border:1px solid var(--line);font-size:12px;cursor:pointer;user-select:none;color:var(--text);background:var(--soft)}
      .hg-ka-toggle input{margin:0;cursor:pointer}
    `;
    document.head.append(st);
  }

  const isBusy = a => !!(a && (a.busy || a.status === 'busy' || a.status === 'generating' || a.status === 'running'));
  const isUnusable = a => !!(a && a.status === 'noAccess');
  const isUnknown = a => !!(a && (!a.status || a.status === 'unknown'));
  const isCooldown = a => !!(a && Number(a.cooldownUntil || 0) > Date.now());
  const isLoginFailed = a => !!(a && (
    a.status === 'loginFailed'
    || a.status === 'captcha_required'
    || (a.status === 'auth_required' && (Number(a.reloginFailCount || 0) > 0 || Number(a.reloginCooldownUntil || 0) > Date.now()))
  ));
  const isSignedOut = a => !!(a && !isLoginFailed(a) && (
    a.status === 'signedOut'
    || a.status === 'auth_required'
    || a.status === 'attention'
  ));

  function loginTypeMeta(a) {
    const t = String(a?.loginType || '').trim().toLowerCase();
    if (t === 'google') return ['Google', 'google'];
    if (t === 'email_otp' || t === 'otp') return ['OTP', 'otp'];
    if (t === 'email_pwd' || t === 'email' || t === 'password') return ['邮箱', 'email'];
    return null;
  }

  function quotaInfo(a) {
    const limit = Number(a?.quotaLimit) > 0 ? Math.floor(Number(a.quotaLimit)) : DEFAULT_QUOTA_LIMIT;
    const rem = Number.isFinite(Number(a?.quotaRemaining))
      ? Math.max(0, Math.min(limit, Math.floor(Number(a.quotaRemaining))))
      : Math.max(0, limit - Math.max(0, Math.floor(Number(a?.quotaUsed || 0))));
    const exhausted = a?.status === 'quota_exhausted' || rem <= 0;
    return { limit, rem: exhausted ? 0 : rem, exhausted };
  }

  function hgBucket(a) {
    if (isBusy(a)) return 'working';
    if (a.enabled === false) return 'off';
    if (isUnusable(a)) return 'unusable';
    if (isLoginFailed(a)) return 'loginFailed';
    if (isSignedOut(a)) return 'signedOut';
    if (isCooldown(a)) return 'cooldown';
    if (isUnknown(a)) return 'unchecked';
    if (quotaInfo(a).exhausted) return 'noCredits';
    return 'ready';
  }

  function nextUtcMonthStartMs(ts = Date.now()) {
    const d = new Date(ts);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 0, 0, 0);
  }

  function fmtUtcReset(ts) {
    const n = Number(ts);
    const target = Number.isFinite(n) && n > 0 ? n : nextUtcMonthStartMs();
    const d = new Date(target);
    const p = v => String(v).padStart(2, '0');
    return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
  }

  function fmtRecoverTime(ts) {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return '';
    const d = new Date(n);
    const p = v => String(v).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function fmtRecent(ts) {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return '—';
    const d = new Date(n);
    const now = new Date();
    const p = v => String(v).padStart(2, '0');
    if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) {
      return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    }
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function shortReason(a) {
    const n = String(a?.failReason || a?.lastError || '');
    if (isUnusable(a)) {
      if (/sign_in_method_not_allowed|不允许.*google/i.test(n)) return '不能用·不支持Google';
      if (/deactivated|suspended|disabled|banned|停用|封禁/i.test(n)) return '不能用·账号已停用';
      if (/手动/.test(n)) return '不能用·手动标记';
      if (/安全码/.test(n)) return '不能用·要手机安全码';
      if (/没有 2FA|没有身份验证器/.test(n)) return '不能用·没有2FA';
      if (/密码|密碼/.test(n)) return '不能用·密码错';
      if (/扫码|手机|電話|电话/.test(n)) return '不能用·要手机验证';
      if (/邮箱/.test(n)) return '不能用·邮箱无效';
      if (/无权|權|权限/.test(n)) return '不能用·无权访问';
      if (/2FA|验证码/.test(n)) return '不能用·2FA错';
      return (X && X.acctNoAccess) || '不能用';
    }
    if (/400140|日限流|rate\s*limit/i.test(n)) return '登录失败·IP日限流';
    if (/turnstile|人机|recaptcha|captcha/i.test(n)) return '登录失败·人机验证';
    if (/401083|link_token|邮箱绑定/i.test(n)) return '登录失败·需邮箱验证';
    if (/mfa|多因素|二步验证/i.test(n)) return '登录失败·需MFA验证';
    if (/超时|timeout|长时间/i.test(n)) return '登录失败·超时';
    if (/验证码|otp/i.test(n)) return '登录失败·需验证码';
    if (/未保存密码|无凭据|KeePass/i.test(n)) return '登录失败·缺凭据';
    return (X && X.acctLoginFailed) || '登录失败';
  }

  function statusMeta(a) {
    if (isBusy(a)) return ['进行中', 'ok'];
    if (a.enabled === false) return ['已停用', ''];
    if (isUnusable(a) || isLoginFailed(a)) return [shortReason(a), 'bad'];
    if (isSignedOut(a)) return ['未登录', 'bad'];
    if (isCooldown(a)) {
      if (Number(a.cooldownUntil) > Date.now()) {
        return [`冷却中·${fmtRecoverTime(a.cooldownUntil)}`, 'wait'];
      }
      return ['冷却中', 'wait'];
    }
    const q = quotaInfo(a);
    if (q.exhausted) {
      const resetTs = Number(a.quotaResetAt) > Date.now() ? Number(a.quotaResetAt) : nextUtcMonthStartMs();
      return [`${fmtRecoverTime(resetTs)} 恢复`, 'wait'];
    }
    if (a.enabled === false) return ['已停用', ''];
    if (a.status === 'ready' || (a.status === 'cooldown' && Number(a.cooldownUntil || 0) <= Date.now())) {
      return [(X && X.acctOk) || '可用', 'ok'];
    }
    return ['未检测', ''];
  }

  function renderActionCell(S, spec) {
    if (S && typeof S.actionCell === 'function') return S.actionCell(spec);
    const td = el('td', 'acct-ops-cell');
    td.style.whiteSpace = 'nowrap';
    for (const item of (spec?.primary || [])) {
      if (!item) continue;
      const b = Tk.btn(item.label, item.onClick, item.cls || 'link', item.title || '');
      if (item.disabled) b.disabled = true;
      td.append(b);
    }
    for (const item of (spec?.menu || [])) {
      if (!item || item.divider) continue;
      const b = Tk.btn(item.label, item.onClick, item.danger ? 'link danger' : 'link', item.title || '');
      if (item.disabled) b.disabled = true;
      td.append(b);
    }
    return td;
  }

  async function setAccountsEnabled(ids, enabled) {
    const op = enabled ? 'enable' : 'disable';
    if (!ids.length) return;
    if (ids.length === 1) {
      await hgSend(op, { id: ids[0], accountId: ids[0], enabled });
      return;
    }
    try {
      await hgSend(op, { ids, enabled });
    } catch (_) {
      for (const id of ids) {
        await hgSend(op, { id, accountId: id, enabled });
      }
    }
  }

  async function openHeyGenWeb(accountId) {
    try {
      try {
        await hgSend('openAccount', { id: accountId, accountId });
      } catch (_) {
        await Tk.engine('batch.open', { ids: [accountId], url: HEYGEN_URL, interval: 0 });
        await new Promise(r => setTimeout(r, 150));
        try { await Tk.engine('account.view', { id: accountId }); } catch (_) {}
      }
      await Tk.refresh();
    } catch (e) {
      toast(e.message || String(e), true);
    }
  }

  async function openHeyGenManualLogin(accountId) {
    try {
      if (typeof Tk.engine === 'function') {
        await Tk.engine('batch.open', { ids: [accountId], url: HEYGEN_LOGIN_URL, interval: 0 });
        await new Promise(r => setTimeout(r, 150));
        try { await Tk.engine('account.view', { id: accountId }); } catch (_) {}
      } else {
        await hgSend('openAccount', { id: accountId, accountId, url: HEYGEN_LOGIN_URL });
      }
      await Tk.refresh();
    } catch (e) {
      toast(e.message || String(e), true);
    }
  }

  async function hgTriggerSingleLogin(a, { clearFailed = false } = {}) {
    if (!a || !a.id) return;
    const baseAcct = Tk.data.accounts && Tk.data.accounts[a.id];
    const name = a.name || a.label || baseAcct?.name || a.id;
    const lt = String(a.loginType || 'unknown').trim().toLowerCase();

    if (lt === 'email_otp') {
      toast(`「${name}」需收邮件验证码，已打开登录页`, true);
      await openHeyGenWeb(a.id);
      return;
    }

    const canGoogleNoCreds = lt === 'google' || lt === 'unknown' || lt === '';
    if (baseAcct?.hasCreds === false && !canGoogleNoCreds) {
      toast(`「${name}」未保存密码，已打开登录页`, true);
      await openHeyGenWeb(a.id);
      return;
    }

    const now = Date.now();
    hgLoggingIds.set(a.id, { at: now });
    hgRowCache.delete(a.id);

    const rollback = clearFailed
      ? patchHeyGenAccounts([a.id], item => {
          item.cooldownUntil = 0;
          item.reloginCooldownUntil = 0;
          item.reloginFailCount = 0;
          item.lastError = '';
          item.failReason = '';
        })
      : (() => {});
    Tk.acctShared?.render?.();

    const needsVault = !canGoogleNoCreds || baseAcct?.hasCreds === true;
    if (needsVault && Tk.ensureVaultUnlocked && !(await Tk.ensureVaultUnlocked())) {
      hgLoggingIds.delete(a.id);
      hgRowCache.delete(a.id);
      rollback();
      Tk.acctShared?.render?.();
      return;
    }

    try {
      await hgSend('autoLogin', { ids: [a.id], id: a.id, clearFailed: !!clearFailed });
      toast(clearFailed ? `已开始重新登录「${name}」` : `已开始登录「${name}」`);
      await Tk.refresh();
    } catch (e) {
      hgLoggingIds.delete(a.id);
      hgRowCache.delete(a.id);
      rollback();
      Tk.acctShared?.render?.();
      if (isHgNoCredsErr(e?.message)) {
        toast(`「${name}」未保存密码，已打开登录页`, true);
        await openHeyGenWeb(a.id);
      } else {
        toast(e.message || String(e), true);
      }
    }
  }

  function buildContainerMap() {
    const map = new Map();
    for (const c of (Array.isArray(Tk.data?.allContainers) ? Tk.data.allContainers : [])) {
      if (c && c.id) map.set(c.id, c);
    }
    return map;
  }

  function sortHeyGenAccounts(list, cMap, S) {
    const baseMap = Tk.data?.accounts || {};
    const getMeta = a => {
      const base = baseMap[a.id] || {};
      const cMeta = cMap.get(a.id) || {};
      return {
        id: a.id,
        name: a.name || a.label || base.name || cMeta.name || a.id,
        createdAt: Number(a.createdAt || base.createdAt || cMeta.createdAt || 0),
        containerNo: a.containerNo ?? base.containerNo ?? cMeta.containerNo ?? null
      };
    };
    if (S && typeof S.sortNewestFirst === 'function') {
      return S.sortNewestFirst(list, getMeta);
    }
    return list.slice().sort((a, b) => {
      const ma = getMeta(a);
      const mb = getMeta(b);
      if (mb.createdAt !== ma.createdAt) return mb.createdAt - ma.createdAt;
      const na = Number.isFinite(Number(ma.containerNo)) && ma.containerNo !== null ? Number(ma.containerNo) : -1;
      const nb = Number.isFinite(Number(mb.containerNo)) && mb.containerNo !== null ? Number(mb.containerNo) : -1;
      if (nb !== na) return nb - na;
      return Tk.natural(ma.name, mb.name);
    });
  }

  async function createHeyGenAccount() {
    try {
      let snap = await Tk.engine('snapshot');
      let grp = (snap?.groups || []).find(g => String(g.name || '').trim().toLowerCase() === 'heygen');
      if (!grp) {
        await Tk.engine('group.create', { name: GROUP_NAME });
        snap = await Tk.engine('snapshot');
        grp = (snap?.groups || []).find(g => String(g.name || '').trim().toLowerCase() === 'heygen');
      }
      if (!grp) throw Error('创建 HeyGen 分组失败');
      const res = await Tk.engine('account.batchCreate', { groupId: grp.id, count: 1, prefix: 'HeyGen-' });
      const newId = res?.ids?.[0];
      if (newId) {
        try { await Tk.engine('account.linkPlatform', { ids: [newId], platformId: 'heygen' }); } catch (_) {}
      }
      await Tk.refresh();
      if (newId) {
        await openHeyGenWeb(newId);
        toast('已新建 HeyGen 账号并打开 app.heygen.com');
      } else {
        toast('已新建 HeyGen 账号');
      }
    } catch (e) {
      toast(e.message || String(e), true);
    }
  }

  function renderHeyGen() {
    const S = Tk.acctShared;
    if (!S || S.getPlatId() !== 'heygen') return;
    injectCss();

    S.setHeader({ title: 'HeyGen', help: '免费账号每月 3 条额度（UTC 次月 1 日重置）。支持单号谷歌自动登录与手动打开登录。' });

    const h = Tk.data.heygen || {};
    const cMap = buildContainerMap();
    const hasContainerList = Array.isArray(Tk.data?.allContainers);
    const rawList = Array.isArray(h.accounts)
      ? h.accounts
      : (Array.isArray(Tk.data.heygenAccounts) ? Tk.data.heygenAccounts : []);
    const filteredRaw = rawList.filter(a => {
      if (!a || !a.id) return false;
      if (!hasContainerList) return true;
      const c = cMap.get(a.id);
      return !c || !Array.isArray(c.platforms) || c.platforms.includes('heygen');
    });
    const allAccs = sortHeyGenAccounts(filteredRaw, cMap, S);
    const linkedIds = allAccs.map(a => a.id);

    const cnt = {
      all: allAccs.length,
      ready: 0,
      unchecked: 0,
      working: 0,
      noCredits: 0,
      cooldown: 0,
      signedOut: 0,
      loginFailed: 0,
      unusable: 0,
      off: 0,
      enabled: 0,
      quotaSum: 0
    };
    for (const a of allAccs) {
      const bkt = hgBucket(a);
      if (a.enabled !== false) {
        cnt.enabled++;
        if (bkt === 'ready') cnt.quotaSum += quotaInfo(a).rem;
      }
      if (bkt in cnt) cnt[bkt]++;
    }
    if (hgFilter !== 'all' && !cnt[hgFilter]) hgFilter = 'all';

    const nextStatsSig = `hg|${hgFilter}|` + SUB_TABS.map(([k]) => `${k}:${cnt[k] || 0}`).join(',');
    const nav = $('acct-stats');
    if (hgStatsSig !== nextStatsSig || (nav && !nav.firstChild)) {
      hgStatsSig = nextStatsSig;
      if (nav) {
        nav.replaceChildren();
        for (const [k, label] of SUB_TABS) {
          if (k !== 'all' && !cnt[k]) continue;
          nav.append(Tk.btn(`${label} ${cnt[k]}`, () => { hgFilter = k; S.render(); }, hgFilter === k ? 'on' : ''));
        }
      }
    }

    const accs = allAccs.filter(a => (hgFilter === 'all' ? true : hgBucket(a) === hgFilter));
    const accsVisible = accs.filter(a => {
      const baseAcct = Tk.data.accounts && Tk.data.accounts[a.id];
      const cMeta = cMap.get(a.id);
      const name = a.name || a.label || baseAcct?.name || cMeta?.name || a.id;
      const mail = a.email || baseAcct?.email || cMeta?.email || '';
      return S.hit(name, mail);
    });
    const { pageItems, isLargePool } = typeof S.paginate === 'function'
      ? S.paginate('heygen', hgFilter, accs, accsVisible, { nav })
      : { pageItems: accs, isLargePool: false };

    const totalEl = $('credit-total');
    if (totalEl) {
      totalEl.textContent = allAccs.length ? `已选 ${cnt.enabled} · 可用 ${cnt.ready} · 剩余额度 ${cnt.quotaSum}` : '';
    }

    const keepAliveOn = h.settings?.keepAliveEnabled !== false;
    const serverLoggingCount = Array.isArray(h.loggingInIds)
      ? h.loggingInIds.length
      : (Array.isArray(Tk.data.heygenLoggingInIds) ? Tk.data.heygenLoggingInIds.length : 0);
    const loggingCount = Math.max(serverLoggingCount, hgLoggingIds.size);
    const eligibleReset = accsVisible.filter(a => isCooldown(a) || quotaInfo(a).exhausted);
    const eligibleSig = eligibleReset.map(a => `${a.id}:${isCooldown(a) ? 1 : 0}:${quotaInfo(a).exhausted ? 1 : 0}`).join(',');
    const actSig = `${hgFilter}|${accsVisible.map(a => a.id).join(',')}|${eligibleSig}|${allAccs.length}|${keepAliveOn ? 1 : 0}|${keepAliveBusy ? 1 : 0}|${linkedIds.join(',')}|${loggingCount}|${[...hgLoggingIds.keys()].sort().join(',')}`;

    S.renderActions(actSig, actWrap => {
      if (loggingCount > 0) {
        actWrap.append(Tk.btn(`登录中 (${loggingCount}) · 停止`, async () => {
          try {
            await hgSend('stopLogin');
            hgLoggingIds.clear();
            hgRowCache.clear();
            toast('已停止 HeyGen 登录排队');
          } catch (e) {
            toast(e.message || String(e), true);
          }
          await Tk.refresh();
        }, 'danger sm'));
      }
      if ((hgFilter === 'cooldown' || hgFilter === 'noCredits') && eligibleReset.length) {
        actWrap.append(Tk.btn('全部解除冷却', async () => {
          const targetIds = eligibleReset.map(item => item.id);
          const rollback = patchHeyGenAccounts(targetIds, item => {
            item.cooldownUntil = 0;
            item.quotaUsed = 0;
            item.quotaRemaining = Number(item.quotaLimit) > 0 ? Math.floor(Number(item.quotaLimit)) : DEFAULT_QUOTA_LIMIT;
            item.status = 'ready';
            item.lastError = '';
            item.failReason = '';
          });
          toast(`已解除 ${eligibleReset.length} 个 HeyGen 账号冷却/重置额度`);
          S.render();
          try {
            for (const item of eligibleReset) {
              if (isCooldown(item)) await hgSend('clearCooldown', { id: item.id, accountId: item.id });
              if (quotaInfo(item).exhausted) await hgSend('resetQuota', { id: item.id, accountId: item.id });
            }
          } catch (e) {
            rollback();
            S.render();
            toast(e.message || String(e), true);
          }
        }, 'sm', '清除冷却并重置当前列表可恢复账号的本月额度'));
      } else if (hgFilter === 'unusable' && accsVisible.length) {
        actWrap.append(Tk.btn(`全部恢复 (${accsVisible.length})`, async () => {
          const targetIds = accsVisible.map(a => a.id);
          const rollback = patchHeyGenAccounts(targetIds, item => {
            item.status = quotaInfo(item).exhausted ? 'quota_exhausted' : 'ready';
            item.lastError = '';
            item.failReason = '';
          });
          toast(`已恢复 ${targetIds.length} 个 HeyGen 账号`);
          S.render();
          try {
            for (const id of targetIds) await hgSend('markUnusable', { id, accountId: id, value: false });
          } catch (e) {
            rollback();
            S.render();
            toast(e.message || String(e), true);
          }
        }, 'sm', '恢复当前列表所有不可用账号'));
      } else if (hgFilter === 'off' && accsVisible.length) {
        actWrap.append(Tk.btn(`全部恢复 (${accsVisible.length})`, async () => {
          const targetIds = accsVisible.map(a => a.id);
          const rollback = patchHeyGenAccounts(targetIds, item => { item.enabled = true; });
          toast(`已恢复 ${targetIds.length} 个 HeyGen 账号参与轮询`);
          S.render();
          try {
            await setAccountsEnabled(targetIds, true);
          } catch (e) {
            rollback();
            S.render();
            toast(e.message || String(e), true);
          }
        }, 'sm', '恢复当前列表所有已停用账号参与轮询'));
      }

      const kaLbl = el('label', 'hg-ka-toggle');
      kaLbl.title = '每 14 天后台静默刷新 HeyGen 会话，减少登录过期';
      const kaCb = el('input');
      kaCb.type = 'checkbox';
      kaCb.checked = keepAliveOn;
      kaCb.disabled = keepAliveBusy;
      kaCb.onchange = async () => {
        const nextVal = kaCb.checked;
        if (!h.settings) h.settings = {};
        const prevVal = h.settings.keepAliveEnabled;
        h.settings.keepAliveEnabled = nextVal;
        toast(nextVal ? '已开启 HeyGen 14天保活' : '已关闭 HeyGen 14天保活');
        renderHeyGen();
        try {
          await hgSend('setKeepAlive', { enabled: nextVal, intervalDays: 14 });
        } catch (e) {
          h.settings.keepAliveEnabled = prevVal;
          renderHeyGen();
          toast(e.message || String(e), true);
        }
      };
      kaLbl.append(kaCb, el('span', '', '14天保活'));

      actWrap.append(
        kaLbl,
        Tk.btn((X && X.acctImportBtn) || '导入账号', S.openImportDialog, 'primary sm', '导入账号并自动关联到 HeyGen（自动建容器并保存密码库凭据，支持 Google 自动登录）')
      );
      if (typeof S.openLinkContainersDialog === 'function') {
        actWrap.append(Tk.btn('＋ 关联已有容器', () => S.openLinkContainersDialog('heygen', { googleOnly: false, linkedIds }), 'sm', '从已有容器关联到 HeyGen'));
      }
    });

    const table = $('account-table');
    const head = table.tHead;
    const body = table.tBodies[0];
    if (table.dataset.kind !== 'heygen') {
      table.dataset.kind = 'heygen';
      table.style.tableLayout = 'fixed';
      head.replaceChildren();
      body.replaceChildren();
    }

    const enabledCount = accsVisible.filter(a => a.enabled !== false).length;
    if (!head.firstChild) {
      head.replaceChildren();
      const hr = el('tr');
      const allCb = el('input');
      allCb.type = 'checkbox';
      allCb.id = 'heygen-all';
      allCb.title = '全选 / 取消全选参与队列轮询';
      allCb.setAttribute('aria-label', '全选参与 HeyGen 轮询');
      const chkTh = S.checkTh(allCb, '参与');
      chkTh.style.width = '68px';
      hr.append(chkTh);
      for (const [hText, w] of [['账号', 'clamp(210px,24%,320px)'], ['本月额度', '80px'], ['最近使用', '90px'], ['状态', ''], ['操作', '300px']]) {
        const th = el('th', '', hText);
        th.scope = 'col';
        if (w) th.style.width = w;
        hr.append(th);
      }
      head.append(hr);
    }

    const allCb = head.querySelector('#heygen-all');
    if (allCb) {
      allCb.checked = accsVisible.length > 0 && enabledCount === accsVisible.length;
      allCb.indeterminate = enabledCount > 0 && enabledCount < accsVisible.length;
      allCb.onchange = async () => {
        const nextEn = allCb.checked;
        const targetIds = accsVisible.map(a => a.id);
        const rollback = patchHeyGenAccounts(targetIds, item => { item.enabled = nextEn; });
        S.render();
        try {
          await setAccountsEnabled(targetIds, nextEn);
        } catch (e) {
          rollback();
          S.render();
          toast(e.message || String(e), true);
        }
      };
    }

    const liveIds = new Set(accs.map(a => a.id));
    for (const id of hgRowCache.keys()) if (!liveIds.has(id)) hgRowCache.delete(id);
    S.pruneRowCache?.(hgRowCache, pageItems, isLargePool, a => a.id);

    if (!accs.length) {
      hgRowCache.clear();
      const tr = el('tr', 'acct-empty-row');
      const td = el('td', 'muted');
      td.colSpan = 6;
      td.style.cssText = 'text-align:center;padding:24px';
      if (allAccs.length) {
        td.textContent = '无匹配账号';
      } else {
        const btnRow = el('div', 'row center wrap');
        btnRow.style.cssText = 'justify-content:center;gap:8px;margin-top:10px';
        btnRow.append(Tk.btn((X && X.acctImportBtn) || '导入账号', S.openImportDialog, 'primary sm'));
        if (typeof S.openLinkContainersDialog === 'function') {
          btnRow.append(Tk.btn('＋ 关联已有容器', () => S.openLinkContainersDialog('heygen', { googleOnly: false, linkedIds }), 'sm'));
        }
        td.append(el('div', '', '暂无 HeyGen 账号：可导入账号，或关联已有 Google 容器到 HeyGen。'), btnRow);
      }
      tr.append(td);
      body.replaceChildren(tr);
      return;
    }

    if (isLargePool && !pageItems.length) {
      const tr = el('tr', 'acct-search-empty-row');
      const td = el('td', 'muted', '无匹配账号');
      td.colSpan = 6;
      td.style.cssText = 'text-align:center;padding:24px';
      tr.append(td);
      body.replaceChildren(tr);
      return;
    }

    const serverLoggingSet = Array.isArray(h.loggingInIds) ? new Set(h.loggingInIds) : null;
    const rows = [];
    for (const a of pageItems) {
      const baseAcct = Tk.data.accounts && Tk.data.accounts[a.id];
      const cMeta = cMap.get(a.id);
      const name = a.name || a.label || baseAcct?.name || cMeta?.name || a.id;
      const email = a.email || baseAcct?.email || cMeta?.email || '';
      const mail = email ? `（${email}）` : '';
      const busy = isBusy(a);
      const logEntry = hgLoggingIds.get(a.id);
      const curErr = String(a.lastError || a.failReason || '');
      const serverInFlight = Boolean(serverLoggingSet && serverLoggingSet.has(a.id));
      if (logEntry) {
        const elapsed = Date.now() - logEntry.at;
        const done = !serverInFlight && (
          busy
          || a.status === 'ready'
          || a.status === 'noAccess'
          || a.status === 'quota_exhausted'
          || (serverLoggingSet !== null && elapsed > 2000)
          || elapsed > 120000
        );
        if (done) hgLoggingIds.delete(a.id);
      }
      const isLogging = !busy && (hgLoggingIds.has(a.id) || serverInFlight);
      const q = quotaInfo(a);
      const lt = loginTypeMeta(a);
      const bkt = hgBucket(a);
      const resetUtc = fmtUtcReset(a.quotaResetAt);
      const keepAliveText = Number(a.lastKeepAliveAt) > 0
        ? `上次保活：${fmtRecoverTime(a.lastKeepAliveAt)}`
        : '上次保活：尚未执行';
      const [rawStText, rawStCls] = statusMeta(a);
      const [stText, stCls] = isLogging ? ['登录中…', 'ok'] : [rawStText, rawStCls];
      const recent = fmtRecent(a.lastUsedAt);
      const qCls = q.exhausted ? 'bad' : (q.rem === 1 ? 'warn' : 'ok');
      const qTitle = q.exhausted
        ? `本月免费额度已用完（0/${q.limit}） · UTC 重置：${resetUtc}`
        : `本月剩余 ${q.rem}/${q.limit}（${a.quotaSource === 'api' ? 'API 实测' : '本地记录'}） · UTC 重置：${resetUtc}`;
      const stTitle = [stText, lt ? `登录方式：${lt[0]}` : '', keepAliveText, q.exhausted ? `UTC 重置：${resetUtc}` : '', curErr].filter(Boolean).join(' · ');

      const sig = [
        hgFilter,
        name, mail, a.enabled !== false ? 1 : 0,
        a.status || '', busy ? 1 : 0, isLogging ? 1 : 0,
        a.loginType || '', a.lastKeepAliveAt || 0,
        a.reloginFailCount || 0, a.reloginCooldownUntil || 0,
        q.rem, q.limit, qCls, a.quotaResetAt || 0, a.quotaSource || '',
        a.lastUsedAt || 0, a.cooldownUntil || 0, curErr,
        stText, stCls
      ].join('|');

      let hit = hgRowCache.get(a.id);
      if (!hit || hit.sig !== sig) {
        const tr = el('tr');
        tr.title = keepAliveText;

        const td0 = el('td');
        const cb = el('input');
        cb.type = 'checkbox';
        cb.checked = a.enabled !== false;
        cb.title = '勾选后参与 HeyGen 任务队列轮询';
        cb.setAttribute('aria-label', '参与轮询：' + name);
        cb.onchange = async () => {
          const nextEn = cb.checked;
          const rollback = patchHeyGenAccounts([a.id], item => { item.enabled = nextEn; });
          toast(nextEn ? `已启用：${name}` : `已停用：${name}`);
          S.render();
          try {
            await setAccountsEnabled([a.id], nextEn);
          } catch (e) {
            rollback();
            S.render();
            toast(e.message || String(e), true);
          }
        };
        td0.append(cb);
        tr.append(td0);

        const nameTd = S.nameCell(name, mail, name, v => S.renameAcct(a.id, v));
        tr.append(nameTd);

        const qTd = el('td');
        const qBadge = el('span', `hg-qbadge ${qCls}`, `${q.rem}/${q.limit}`);
        qBadge.title = qTitle;
        qTd.title = qTitle;
        qTd.append(qBadge);
        tr.append(qTd);

        const recentTd = S.fixCell(el('td', 'muted', recent));
        recentTd.title = a.lastUsedAt ? new Date(a.lastUsedAt).toLocaleString('zh-CN', { hour12: false }) : '尚未使用';
        tr.append(recentTd);

        const canJump = hgFilter === 'all' && !busy && !isLogging && (stCls === 'bad' || stCls === 'wait') && ['cooldown', 'signedOut', 'loginFailed', 'unusable', 'noCredits'].includes(bkt);
        const stTd = S.fixCell(el('td', 'acct-status ' + stCls + (canJump ? ' is-jump' : ''), stText));
        if (canJump) {
          stTd.title = [stTitle, '点击切至对应异常分类处理'].filter(Boolean).join(' · ');
          stTd.onclick = ev => {
            ev.stopPropagation();
            hgFilter = bkt;
            S.render();
          };
        } else {
          stTd.title = stTitle;
        }
        tr.append(stTd);

        const openBtn = busy
          ? {
              label: '查看',
              title: '切换到正在运行的标签页',
              onClick: () => openHeyGenWeb(a.id)
            }
          : {
              label: '打开',
              title: '手动打开该账号容器的 app.heygen.com 页面',
              onClick: () => openHeyGenWeb(a.id)
            };

        const manualLoginBtn = {
          label: '手动登录',
          title: '在前台打开该账号容器的 HeyGen 登录页（app.heygen.com/login）进行手动登录',
          disabled: busy,
          onClick: () => openHeyGenManualLogin(a.id)
        };

        const opDisabled = busy || isLogging;

        const singleLoginBtn = isLoginFailed(a)
          ? {
              label: isLogging ? '登录中…' : '重新登录',
              cls: 'hi',
              tone: 'hi',
              disabled: opDisabled,
              title: '清除失败/冷却标记并自动重新登录该 HeyGen 账号',
              onClick: () => hgTriggerSingleLogin(a, { clearFailed: true })
            }
          : {
              label: isLogging ? '登录中…' : '自动登录',
              cls: 'hi',
              tone: 'hi',
              disabled: opDisabled,
              title: '单号自动登录该 HeyGen 账号（支持 Google 容器免密直连）',
              onClick: () => hgTriggerSingleLogin(a)
            };

        const checkBtn = {
          label: '检测',
          title: '检测该容器的 HeyGen 登录态与本月剩余额度',
          disabled: opDisabled,
          onClick: async ev => {
            const btn = ev?.currentTarget;
            if (btn) { btn.disabled = true; btn.textContent = '检测中…'; }
            try {
              await hgSend('check', { id: a.id, accountId: a.id });
              toast(`已检测「${name}」登录与额度`);
              await Tk.refresh();
            } catch (e) {
              toast(e.message || String(e), true);
            } finally {
              if (btn) { btn.disabled = false; btn.textContent = '检测'; }
            }
          }
        };

        const unlinkBtn = {
          label: '移出',
          danger: true,
          disabled: opDisabled,
          title: '仅移出当前平台，保留容器与其他平台数据',
          onClick: async () => {
            if (typeof S.unlinkAccount === 'function') return S.unlinkAccount('heygen', a.id, name);
            await Tk.engine('account.unlinkPlatform', { ids: [a.id], platformId: 'heygen' });
            await Tk.refresh();
          }
        };

        const disableBtn = {
          label: '停用',
          cls: 'muted',
          disabled: opDisabled || a.enabled === false,
          title: a.enabled === false ? '已停用，可在「已停用」子视图恢复' : '停用该账号，暂停参与 HeyGen 轮询',
          onClick: async () => {
            const rollback = patchHeyGenAccounts([a.id], item => { item.enabled = false; });
            toast(`已停用「${name}」`);
            S.render();
            try {
              await setAccountsEnabled([a.id], false);
            } catch (e) {
              rollback();
              S.render();
              toast(e.message || String(e), true);
            }
          }
        };

        const resetCooldownBtn = {
          label: q.exhausted ? '重置额度' : '解除冷却',
          cls: 'hi',
          disabled: opDisabled,
          title: q.exhausted ? '重置该账号本月额度并恢复可用' : '解除该账号冷却状态',
          onClick: async () => {
            const wasCd = isCooldown(a);
            const wasEx = q.exhausted;
            const rollback = patchHeyGenAccounts([a.id], item => {
              item.cooldownUntil = 0;
              item.quotaUsed = 0;
              item.quotaRemaining = Number(item.quotaLimit) > 0 ? Math.floor(Number(item.quotaLimit)) : DEFAULT_QUOTA_LIMIT;
              item.status = 'ready';
              item.lastError = '';
              item.failReason = '';
            });
            toast(wasEx ? `已重置「${name}」本月额度并恢复可用` : `已解除「${name}」冷却`);
            S.render();
            try {
              if (wasCd) await hgSend('clearCooldown', { id: a.id, accountId: a.id });
              if (wasEx) await hgSend('resetQuota', { id: a.id, accountId: a.id });
              if (!wasCd && !wasEx) await hgSend('clearCooldown', { id: a.id, accountId: a.id });
            } catch (e) {
              rollback();
              S.render();
              toast(e.message || String(e), true);
            }
          }
        };

        let primary = [];
        let menu = [];
        if (hgFilter === 'ready') {
          primary = [openBtn, checkBtn];
          menu = [disableBtn, unlinkBtn];
        } else if (hgFilter === 'unchecked' || hgFilter === 'signedOut' || hgFilter === 'loginFailed') {
          primary = [singleLoginBtn, manualLoginBtn, checkBtn];
          menu = [disableBtn, unlinkBtn];
        } else if (hgFilter === 'cooldown' || hgFilter === 'noCredits') {
          primary = [openBtn, resetCooldownBtn, checkBtn];
          menu = [unlinkBtn];
        } else if (hgFilter === 'unusable') {
          primary = [
            openBtn,
            {
              label: '恢复',
              cls: 'hi',
              disabled: opDisabled,
              title: '恢复该账号可用并参与轮询',
              onClick: async () => {
                const rollback = patchHeyGenAccounts([a.id], item => {
                  item.status = quotaInfo(item).exhausted ? 'quota_exhausted' : 'ready';
                  item.lastError = '';
                  item.failReason = '';
                });
                toast(`「${name}」已恢复可用`);
                S.render();
                try {
                  await hgSend('markUnusable', { id: a.id, accountId: a.id, value: false });
                } catch (e) {
                  rollback();
                  S.render();
                  toast(e.message || String(e), true);
                }
              }
            }
          ];
          menu = [unlinkBtn];
        } else if (hgFilter === 'off') {
          primary = [
            openBtn,
            {
              label: '恢复',
              cls: 'hi',
              disabled: opDisabled,
              title: '重新启用该账号参与 HeyGen 轮询',
              onClick: async () => {
                const rollback = patchHeyGenAccounts([a.id], item => { item.enabled = true; });
                toast(`已恢复「${name}」参与轮询`);
                S.render();
                try {
                  await setAccountsEnabled([a.id], true);
                } catch (e) {
                  rollback();
                  S.render();
                  toast(e.message || String(e), true);
                }
              }
            }
          ];
          menu = [unlinkBtn];
        } else {
          if (a.status === 'ready' || busy) {
            primary = [openBtn, checkBtn];
          } else if (isUnknown(a) || isSignedOut(a) || isLoginFailed(a)) {
            primary = [singleLoginBtn, manualLoginBtn, checkBtn];
          } else {
            primary = [openBtn, checkBtn];
          }
          menu = [disableBtn, unlinkBtn];
        }

        const opsTd = renderActionCell(S, { primary, menu });
        tr.append(opsTd);

        if (hit && hit.el.parentNode === body) body.replaceChild(tr, hit.el);
        hit = { sig, el: tr, checkbox: cb };
        hgRowCache.set(a.id, hit);
      }

      if (hit.checkbox) hit.checkbox.checked = a.enabled !== false;
      if (typeof S.setSearchText === 'function') S.setSearchText(hit.el, name, email, a.id);
      else hit.el.dataset.searchText = [name, email, a.id].filter(Boolean).join(' ').toLowerCase();
      hit.el.hidden = isLargePool ? false : !S.hit(name, mail);
      rows.push(hit.el);
    }

    if (typeof S.mountRows === 'function') {
      S.mountRows(body, rows, 6);
    } else {
      const frag = document.createDocumentFragment();
      for (const tr of rows) frag.append(tr);
      body.replaceChildren(frag);
    }
  }

  Tk.renderHeyGenAccounts = renderHeyGen;
  Tk.acctModules = Tk.acctModules || {};
  Tk.acctModules.heygen = {
    render: renderHeyGen,
    onEnter: () => { hgFilter = 'all'; hgStatsSig = ''; hgLoggingIds.clear(); },
    evict: id => { hgRowCache.delete(id); hgLoggingIds.delete(id); },
    clearCache: () => { hgRowCache.clear(); hgLoggingIds.clear(); hgStatsSig = ''; }
  };
})();
