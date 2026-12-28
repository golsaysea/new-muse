/* 账号池模块 · Google Flow（免费 / 付费双子页切换、统一操作菜单与 0 点通道探测） */
(() => {
  'use strict';
  const { $, el, X, call, toast } = Tk;
  const MIN_COST = 7;
  const FLOW_URL = 'https://flow.google.com/';
  const FLOW_PAID_GROUP = 'Flow付费';
  const PAID_CONC_OPTIONS = [1, 2, 3, 4, 5];

  const rowCache = new Map();
  const paidRowCache = new Map();
  const freeLoggingIn = new Map();
  const paidLoggingIn = new Map();
  let statFilter = 'all';
  let paidFilter = 'all';
  let paidNavSig = '';
  let paidTimer = null;

  function isPendingFreeLogin(id, a, lsRunning = false) {
    const t0 = freeLoggingIn.get(id);
    if (!t0) return false;
    if (a?.status === 'ok' || a?.status === 'noAccess') {
      freeLoggingIn.delete(id);
      return false;
    }
    if (!a?.busy && !lsRunning && Date.now() - t0 > 2500) {
      freeLoggingIn.delete(id);
      return false;
    }
    return true;
  }

  function isPendingPaidLogin(id, a) {
    const t0 = paidLoggingIn.get(id);
    if (!t0) return false;
    if (a?.status === 'ok' || a?.status === 'noLowerPriority') {
      paidLoggingIn.delete(id);
      return false;
    }
    if (!a?.busy && Date.now() - t0 > 60000) {
      paidLoggingIn.delete(id);
      return false;
    }
    return true;
  }

  const flowAcctSub = () => (Tk.store.get('flowAcctSub', 'free') === 'paid' ? 'paid' : 'free');
  const platOf = a => a.platform || 'flow';
  const isMusesGroup = a => /^muses$/i.test(String(a?.groupName || '').trim());
  const isHeyGenGroup = a => /^heygen$/i.test(String(a?.groupName || '').trim());
  const isFlowPaidGroup = a => /^flow\s*(?:付费|付費|paid)$/i.test(String(a?.groupName || '').trim());
  const containerMapOf = () => {
    const map = new Map();
    const list = Array.isArray(Tk.data?.allContainers) ? Tk.data.allContainers : [];
    for (const c of list) if (c && c.id) map.set(c.id, c);
    return map;
  };
  const isFlowVisible = (id, a, cMap = null) => {
    if (!a || platOf(a) !== 'flow') return false;
    const allCont = Array.isArray(Tk.data?.allContainers) ? Tk.data.allContainers : null;
    if (allCont || Tk.data?.platformRegistry || Array.isArray(a.platforms)) {
      const c = cMap ? cMap.get(id) : allCont?.find(x => x && x.id === id);
      if (c && Array.isArray(c.platforms)) return c.platforms.includes('flow');
      if (Array.isArray(a.platforms)) return a.platforms.includes('flow');
      return true;
    }
    return !isMusesGroup(a) && !isHeyGenGroup(a) && !isFlowPaidGroup(a);
  };
  const allFlowEntries = () => {
    const cMap = containerMapOf();
    return Object.entries(Tk.data.accounts || {}).filter(([id, a]) => isFlowVisible(id, a, cMap));
  };
  const mine = () => allFlowEntries().filter(([, a]) => Tk.acctShared.hit(a.name, a.email));
  const openLinkBtn = (S, platId, getLinkedIds) => {
    if (!S || typeof S.openLinkContainersDialog !== 'function') return null;
    return Tk.btn('＋ 关联已有容器', () => S.openLinkContainersDialog(platId, { googleOnly: true, linkedIds: getLinkedIds() }), 'sm', '从已有 Google 容器关联到当前平台');
  };
  const unlinkMenuItem = (S, platId, id, name) => ({
    label: '移出',
    danger: true,
    title: '仅移出当前平台，保留容器与其他平台数据',
    onClick: async () => {
      if (S && typeof S.unlinkAccount === 'function') {
        await S.unlinkAccount(platId, id, name);
        return;
      }
      try {
        await Tk.engine('account.unlinkPlatform', { ids: [id], platformId: platId });
        toast(`已将「${name}」移出（容器与其他平台数据保留）`);
        await Tk.refresh();
      } catch (e) {
        toast(e?.message || String(e), true);
      }
    }
  });

  const fpCall = async (op, p = {}) => {
    const msg = { type: 'bam.flowPaid', op, ...p };
    const r = Tk.sendBg ? await Tk.sendBg(msg) : await browser.runtime.sendMessage(msg);
    if (!r?.ok) throw Error(r?.error || X.noBackend);
    return r.data;
  };

  if (typeof browser !== 'undefined' && browser.runtime?.onMessage?.addListener) {
    browser.runtime.onMessage.addListener((m, sender) => {
      if (sender && sender.tab) return;
      if (m?.event === 'bam.flowPaid.changed'
        && Tk.acctShared?.getPlatId?.() === 'flow'
        && flowAcctSub() === 'paid') {
        clearTimeout(paidTimer);
        paidTimer = setTimeout(async () => {
          try {
            const st = await fpCall('state');
            if (st && typeof st === 'object') {
              Tk.data.flowPaid = st;
              if (Array.isArray(st.accounts)) Tk.data.flowPaidAccounts = st.accounts;
            }
          } catch (_) {}
          if (Tk.acctShared?.getPlatId?.() === 'flow' && flowAcctSub() === 'paid') {
            Tk.acctShared.render();
          }
        }, 250);
      }
    });
  }

  function patchFreeAccounts(ids, mutator) {
    const accts = Tk.data?.accounts || {};
    const patches = [];
    for (const id of ids) {
      const a = accts[id];
      if (!a) continue;
      const snap = { enabled: a.enabled, status: a.status, note: a.note };
      mutator(a, id);
      rowCache.delete(id);
      patches.push(() => {
        a.enabled = snap.enabled;
        a.status = snap.status;
        a.note = snap.note;
        rowCache.delete(id);
      });
    }
    return () => { for (let i = patches.length - 1; i >= 0; i--) patches[i](); };
  }

  function patchPaidAccounts(st, ids, mutator) {
    const idSet = new Set(ids);
    const patches = [];
    const lists = [];
    if (Array.isArray(st?.accounts)) lists.push(st.accounts);
    else if (st?.accounts && typeof st.accounts === 'object') {
      for (const id of ids) {
        const a = st.accounts[id];
        if (a) {
          const snap = { enabled: a.enabled, status: a.status, concurrency: a.concurrency, note: a.note };
          mutator(a, id);
          paidRowCache.delete(id);
          patches.push(() => { Object.assign(a, snap); paidRowCache.delete(id); });
        }
      }
    }
    if (Array.isArray(Tk.data?.flowPaidAccounts) && Tk.data.flowPaidAccounts !== st?.accounts) {
      lists.push(Tk.data.flowPaidAccounts);
    }
    for (const list of lists) {
      for (const a of list) {
        if (a && idSet.has(a.id)) {
          const snap = { enabled: a.enabled, status: a.status, concurrency: a.concurrency, note: a.note };
          mutator(a, a.id);
          paidRowCache.delete(a.id);
          patches.push(() => { Object.assign(a, snap); paidRowCache.delete(a.id); });
        }
      }
    }
    return () => { for (let i = patches.length - 1; i >= 0; i--) patches[i](); };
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

  function hideLegacySubbar() {
    const bar = $('flow-acct-subbar');
    if (bar) bar.hidden = true;
  }

  function switchSub(S, next) {
    if (flowAcctSub() === next) return;
    Tk.store.set('flowAcctSub', next);
    statFilter = 'all';
    paidFilter = 'all';
    paidNavSig = '';
    rowCache.clear();
    paidRowCache.clear();
    freeLoggingIn.clear();
    paidLoggingIn.clear();
    S.resetPagination?.();
    const nav = $('acct-stats');
    if (nav) { delete nav.dataset.sig; nav.replaceChildren(); }
    const act = $('acct-login-actions');
    if (act) { delete act.dataset.sig; act.replaceChildren(); }
    const t = $('account-table');
    if (t) {
      delete t.dataset.kind;
      const wrap = t.closest?.('.table-wrap');
      if (wrap) wrap.scrollTop = 0;
      if (t.tHead) { t.tHead.replaceChildren(); delete t.tHead.dataset.sig; }
      if (t.tBodies[0]) t.tBodies[0].replaceChildren();
    }
    S.render();
  }

  function bucket(a) {
    if (a.busy) return 'working';
    if (!a.enabled) return 'off';
    if (a.status === 'noAccess') return 'unusable';
    if (a.status === 'loginFailed') return 'loginFailed';
    if (a.status === 'signedOut' || a.status === 'attention') return 'signedOut';
    if (a.status === 'unusual') return 'paused';
    if (a.status !== 'ok') return 'unchecked';
    if (Tk.credit(a) < MIN_COST) return 'noCredits';
    return 'ready';
  }
  Tk.accountBucket = bucket;

  function stats(list = mine().map(([, a]) => a)) {
    const c = { all: 0, ready: 0, unchecked: 0, working: 0, noCredits: 0, paused: 0, signedOut: 0, loginFailed: 0, unusable: 0, off: 0 };
    for (const a of list) { c.all++; c[bucket(a)]++; }
    return c;
  }
  Tk.accountReady = () => stats(allFlowEntries().map(([, a]) => a)).ready;

  function shortReason(a) {
    const n = String(a.note || '');
    if (a.status === 'noAccess') {
      if (/手动/.test(n)) return '不能用·手动标记';
      if (/安全码/.test(n)) return '不能用·要手机安全码';
      if (/没有 2FA|没有身份验证器/.test(n)) return '不能用·没有2FA';
      if (/密码|密碼/.test(n)) return '不能用·密码错';
      if (/扫码|手机|電話|电话/.test(n)) return '不能用·要手机验证';
      if (/邮箱/.test(n)) return '不能用·邮箱无效';
      if (/无权|權|权限/.test(n)) return '不能用·无权访问';
      if (/2FA|验证码/.test(n)) return '不能用·2FA错';
      return X.acctNoAccess;
    }
    if (/超时|长时间/.test(n)) return '登录失败·超时';
    if (/点数/.test(n)) return '登录失败·没读到点数';
    if (/人机|recaptcha|验证码/i.test(n)) return '登录失败·人机验证';
    return X.acctLoginFailed;
  }

  function statusText(a) {
    const n = String(a.note || '');
    if (a.busy) return [X.acctBusy, 'ok'];
    if (!a.enabled) return ['已停用', ''];
    if (a.status === 'signedOut') return [X.acctSignedOut, 'bad'];
    if (a.status === 'noAccess' || a.status === 'loginFailed') return [shortReason(a), 'bad'];
    if (a.status === 'unusual') return [/没进入 Flow 项目/.test(n) ? '暂停·没进项目' : '暂停·异常活动', 'wait'];
    if (a.status === 'attention') {
      const why = /使用权|使用權|权利/.test(n) ? '图片使用权' : /塑造|创意工具|隐私|隱私/.test(n) ? '隐私弹窗' : /Google/.test(n) ? 'Google验证' : n.slice(0, 8);
      return [why ? `需手动处理·${why}` : '需手动处理', 'bad'];
    }
    if (a.credits != null && a.credits < MIN_COST) return [a.nextRefreshAt ? `点数用完·${Tk.hhmm(a.nextRefreshAt)} 回满` : '点数用完', 'wait'];
    if (a.status === 'ok') return [/^上次未提交：/.test(n) ? '可用·上次跳过' : X.acctOk, 'ok'];
    if (a.note) return ['需留意', 'wait'];
    return [X.acctUnchecked, ''];
  }

  async function triggerFreeLogin(S, ids, { isRelogin = false } = {}) {
    const accts = Tk.data?.accounts || {};
    const lsRunning = !!Tk.data?.loginState?.running;
    const targets = ids.filter(id => {
      const a = accts[id];
      return a && !a.busy && !isPendingFreeLogin(id, a, lsRunning);
    });
    if (!targets.length) return;

    const withCreds = [];
    const noCreds = [];
    for (const id of targets) {
      const a = accts[id];
      const hasCreds = !!(a?.hasCreds || (a?.email && a?.password));
      if (hasCreds) withCreds.push(id);
      else noCreds.push(id);
    }

    if (targets.length === 1 && !withCreds.length) {
      const id = targets[0];
      const a = accts[id];
      const name = a?.name || id;
      toast(`「${name}」未保存密码，已打开登录页`);
      try { await call('open', { id }); } catch (e) { toast(e.message, true); }
      return;
    }

    if (withCreds.length) {
      const rollback = isRelogin
        ? patchFreeAccounts(withCreds, acc => {
            acc.loginCooldownUntil = 0;
            acc.loginFailedAt = 0;
            acc.note = '正在重新登录…';
          })
        : () => {};
      for (const id of withCreds) {
        freeLoggingIn.set(id, Date.now());
        rowCache.delete(id);
      }
      S.render();

      if (Tk.ensureVaultUnlocked && !(await Tk.ensureVaultUnlocked())) {
        for (const id of withCreds) {
          freeLoggingIn.delete(id);
          rowCache.delete(id);
        }
        rollback();
        S.render();
        return;
      }

      try {
        const res = await call('loginAccounts', { ids: withCreds });
        if (withCreds.length === 1 && res && res.queued === 0) {
          const id = withCreds[0];
          freeLoggingIn.delete(id);
          rowCache.delete(id);
          rollback();
          S.render();
          toast(`「${accts[id]?.name || id}」未保存密码，已打开登录页`);
          await call('open', { id });
          return;
        }
        if (withCreds.length === 1) {
          const name = accts[withCreds[0]]?.name || withCreds[0];
          toast(isRelogin ? `已开始重新登录「${name}」` : (X.acctLoggingIn ? X.acctLoggingIn(name) : `已将「${name}」加入自动登录队列`));
        } else {
          const noCredTip = noCreds.length ? `（另有 ${noCreds.length} 个未保存密码需手动打开）` : '';
          toast(`${isRelogin ? '已开始重新登录' : '已启动批量登录'} ${withCreds.length} 个账号${noCredTip}`);
        }
        await Tk.refresh();
      } catch (e) {
        for (const id of withCreds) {
          freeLoggingIn.delete(id);
          rowCache.delete(id);
        }
        rollback();
        S.render();
        toast(e.message, true);
      }
    } else if (noCreds.length) {
      toast(`这 ${noCreds.length} 个账号未保存密码，已打开第 1 个登录页`);
      try { await call('open', { id: noCreds[0] }); } catch (e) { toast(e.message, true); }
    }
  }

  function renderFree(S) {
    const t = $('account-table');
    if (t.dataset.kind !== 'flow') {
      t.dataset.kind = 'flow';
      t.style.tableLayout = 'fixed';
      t.tHead.replaceChildren();
      delete t.tHead.dataset.sig;
      t.tBodies[0].replaceChildren();
      rowCache.clear();
    }
    const allUnfiltered = allFlowEntries();
    const linkedIds = allUnfiltered.map(([id]) => id);
    const c = stats(allUnfiltered.map(([, a]) => a)), nav = $('acct-stats');
    if (statFilter !== 'all' && !c[statFilter]) statFilter = 'all';
    const nextStatsSig = `free|${statFilter}|` + ['all', 'ready', 'unchecked', 'working', 'noCredits', 'paused', 'signedOut', 'loginFailed', 'unusable', 'off'].map(k => `${k}:${c[k] || 0}`).join(',');
    if (nav.dataset.sig !== nextStatsSig) {
      nav.dataset.sig = nextStatsSig;
      nav.replaceChildren();
      for (const [k, name] of [['all', '全部'], ['ready', '可用'], ['unchecked', '未检测'], ['working', '进行中'], ['noCredits', '额度用完'], ['paused', '冷却中'], ['signedOut', '未登录'], ['loginFailed', '登录失败'], ['unusable', '不能用'], ['off', '已停用']]) {
        if (k !== 'all' && !c[k]) continue;
        nav.append(Tk.btn(`${name} ${c[k]}`, () => { statFilter = k; S.render(); }, statFilter === k ? 'on' : ''));
      }
    }
    const head = t.tHead;
    const allMine = allUnfiltered;
    const filteredFree = allMine.filter(([, a]) => statFilter === 'all' || bucket(a) === statFilter);
    const list = S.sortNewestFirst
      ? S.sortNewestFirst(filteredFree, ([id, a]) => ({ id, name: a.name, createdAt: a.createdAt, containerNo: a.containerNo }))
      : filteredFree.sort(([, a], [, b]) => Tk.natural(a.name, b.name));
    const shown = list.filter(([, a]) => S.hit(a.name, a.email));
    const shownIds = shown.map(([id]) => id);
    const enabledShownCount = shown.filter(([, a]) => a.enabled).length;
    const { pageItems, isLargePool } = typeof S.paginate === 'function'
      ? S.paginate('flow:free', statFilter, list, shown, { nav })
      : { pageItems: list, isLargePool: false };
    if (!head.firstChild) {
      head.replaceChildren();
      const hr = el('tr');
      const all = el('input');
      all.type = 'checkbox';
      all.id = 'flow-all';
      all.title = '全选参与生成';
      all.setAttribute('aria-label', '全选参与 Flow 轮询');
      const th0 = S.checkTh ? S.checkTh(all, '参与') : (() => {
        const th = el('th');
        th.scope = 'col';
        th.append(all, document.createTextNode(' 参与'));
        return th;
      })();
      th0.style.width = '68px';
      hr.append(th0);
      for (const [h, w] of [['账号', 'clamp(230px,27%,340px)'], ['点数', '64px'], ['刷新', '76px'], ['状态', ''], ['操作', '300px']]) {
        const th = el('th', '', h);
        th.scope = 'col';
        if (w) th.style.width = w;
        hr.append(th);
      }
      head.append(hr);
    }
    {
      const all = head.querySelector('#flow-all');
      if (all) {
        all.checked = shown.length > 0 && enabledShownCount === shown.length;
        all.indeterminate = enabledShownCount > 0 && enabledShownCount < shown.length;
        all.onchange = async () => {
          const nextEn = all.checked;
          const rollback = patchFreeAccounts(shownIds, a => { a.enabled = nextEn; });
          S.render();
          try {
            await call('enableAccounts', { ids: shownIds, enabled: nextEn });
          } catch (e) {
            rollback();
            S.render();
            toast(e.message, true);
          }
        };
      }
    }
    const body = t.tBodies[0];
    const cMap = containerMapOf();
    for (const id of rowCache.keys()) {
      const acc = Tk.data.accounts && Tk.data.accounts[id];
      if (!acc || !isFlowVisible(id, acc, cMap)) rowCache.delete(id);
    }
    S.pruneRowCache?.(rowCache, pageItems, isLargePool, ([id]) => id);
    const ls = Tk.data.loginState || {};
    if (!list.length) {
      rowCache.clear();
      const tr = el('tr', 'acct-empty-row');
      const td = el('td', 'muted');
      td.colSpan = 6;
      td.style.cssText = 'text-align:center;padding:24px';
      if (allUnfiltered.length) {
        td.textContent = '无匹配的 Flow 账号';
      } else {
        const btnRow = el('div', 'row center wrap');
        btnRow.style.cssText = 'justify-content:center;gap:8px;margin-top:10px';
        btnRow.append(Tk.btn(X.acctImportBtn || '＋ 导入账号', S.openImportDialog, 'primary sm'));
        const linkBtn = openLinkBtn(S, 'flow', () => linkedIds);
        if (linkBtn) btnRow.append(linkBtn);
        td.append(el('div', '', '暂无 Flow 账号：可导入 Google 账号，或关联已有 Google 容器。'), btnRow);
      }
      tr.append(td);
      body.replaceChildren(tr);
    } else if (isLargePool && !pageItems.length) {
      const tr = el('tr', 'acct-search-empty-row');
      const td = el('td', 'muted', '无匹配账号');
      td.colSpan = 6;
      td.style.cssText = 'text-align:center;padding:24px';
      tr.append(td);
      body.replaceChildren(tr);
    } else {
    const rows = [];
    for (const [id, a] of pageItems) {
      const pendingLogin = isPendingFreeLogin(id, a, !!ls.running);
      const signature = JSON.stringify([a, !!a.hasCreds, Tk.credit(a), statFilter, pendingLogin]);
      let cached = rowCache.get(id);
      if (!cached || cached.signature !== signature) {
        const tr = el('tr');
        const cb = el('input'); cb.type = 'checkbox'; cb.checked = !!a.enabled;
        cb.setAttribute('aria-label', '参与轮询：' + (a.name || a.label || id));
        cb.onchange = async () => {
          const nextEn = cb.checked;
          const rollback = patchFreeAccounts([id], acc => { acc.enabled = nextEn; });
          S.render();
          try {
            await call('enableAccount', { id, enabled: nextEn });
          } catch (e) {
            rollback();
            S.render();
            toast(e.message, true);
          }
        };
        const td0 = el('td'); td0.append(cb); tr.append(td0);
        tr.append(S.nameCell(a.name, S.mailOf(a), a.name, v => S.renameAcct(id, v)));
        tr.append(el('td', 'num', String(Tk.credit(a))));
        tr.append(el('td', 'num', a.refreshAt || '—'));
        const [text, cls] = pendingLogin ? ['登录中…', 'ok'] : statusText(a);
        const bkt = bucket(a);
        const canJump = statFilter === 'all' && !pendingLogin && (cls === 'bad' || cls === 'wait') && ['paused', 'signedOut', 'loginFailed', 'unusable', 'noCredits'].includes(bkt);
        const stTd = S.fixCell(el('td', 'acct-status ' + cls + (canJump ? ' is-jump' : ''), text));
        const stTips = [a.note || '', canJump ? '点击切至对应异常分类处理' : ''].filter(Boolean);
        if (stTips.length) stTd.title = stTips.join(' · ');
        if (canJump) {
          stTd.onclick = ev => {
            ev.stopPropagation();
            statFilter = bkt;
            S.render();
          };
        }
        tr.append(stTd);

        const openItem = (a.busy && a.workerTabId != null)
          ? {
              label: X.view || '查看',
              title: X.viewTip,
              onClick: async () => {
                try { await call('show', { id }); } catch (e) { toast(e.message, true); }
              }
            }
          : {
              label: '打开',
              title: '手动启动该账号容器并打开 Flow 网页',
              onClick: async () => {
                try { await call('open', { id }); } catch (e) { toast(e.message, true); }
              }
            };

        const manualLoginItem = {
          label: '手动登录',
          title: '在前台打开该账号的 Flow 登录页手动登录',
          onClick: async () => {
            try { await call('open', { id }); } catch (e) { toast(e.message, true); }
          }
        };

        const checkLoginItem = {
          label: '检测',
          title: '仅检测该账号登录状态；若未登录且支持自动登录，自动触发单号登录',
          disabled: !!a.busy,
          onClick: async ev => {
            const btn = ev?.currentTarget;
            if (btn) btn.disabled = true;
            toast(`正在检测「${a.name}」登录状态…`);
            try {
              const res = await call('checkAccount', { id });
              if (res && (res.status === 'signedOut' || res.status === 'loginFailed')) {
                if (a.hasCreds || res.hasCreds) {
                  if (!Tk.ensureVaultUnlocked || (await Tk.ensureVaultUnlocked())) {
                    await call('loginAccounts', { ids: [id] });
                    toast(X.acctLoggingIn ? X.acctLoggingIn(a.name) : `「${a.name}」未登录，已自动触发单号登录`);
                  }
                } else {
                  toast(`「${a.name}」未登录（未保存密码，请手动打开登录）`, true);
                }
              } else if (res && res.status === 'ok') {
                toast(`「${a.name}」已登录（剩余 ${res.credits ?? Tk.credit(res)} 点）`);
              } else if (res && res.note) {
                toast(`「${a.name}」${res.note}`, res.status !== 'ok');
              }
            } catch (e) {
              toast(e.message, true);
            } finally {
              if (btn) btn.disabled = false;
            }
            await Tk.refresh();
          }
        };

        const checkQuotaItem = {
          label: '查额度',
          title: '仅单独检测该账号的真实剩余点数（不触发自动登录）',
          disabled: !!a.busy,
          onClick: async ev => {
            const btn = ev?.currentTarget;
            if (btn) btn.disabled = true;
            toast(X.readingCredits ? X.readingCredits(a.name) : `正在读取「${a.name}」点数…`);
            try {
              const res = await call('checkAccount', { id });
              if (res && res.credits != null) {
                toast(`「${a.name}」真实剩余 ${res.credits} 点`);
              } else if (res && res.status === 'signedOut') {
                toast(`「${a.name}」未登录，无法读取点数`, true);
              } else {
                toast(`「${a.name}」${res?.note || '已完成点数检测'}`, res?.status !== 'ok');
              }
            } catch (e) {
              toast(e.message, true);
            } finally {
              if (btn) btn.disabled = false;
            }
            await Tk.refresh();
          }
        };

        const opDisabled = !!a.busy || pendingLogin;
        const unlinkItem = { ...unlinkMenuItem(S, 'flow', id, a.name), disabled: opDisabled };
        const disableItem = {
          label: '停用',
          cls: 'muted',
          title: '取消勾选，暂停该账号参与 Flow 轮询',
          disabled: opDisabled,
          onClick: async () => {
            const rollback = patchFreeAccounts([id], acc => { acc.enabled = false; });
            toast(`已停用「${a.name}」`);
            S.render();
            try {
              await call('enableAccount', { id, enabled: false });
            } catch (e) {
              rollback();
              S.render();
              toast(e.message, true);
            }
          }
        };

        let primary = [];
        let menu = [];
        if (statFilter === 'paused') {
          primary = [
            openItem,
            {
              label: '解除暂停',
              cls: 'hi',
              title: '标记为已手动处理并重新核实账号状态',
              disabled: !!a.busy,
              onClick: async () => {
                const rollback = patchFreeAccounts([id], acc => { acc.status = 'ok'; acc.note = ''; });
                toast(`已提交恢复「${a.name}」`);
                S.render();
                try {
                  await call('resolved', { id });
                } catch (e) {
                  rollback();
                  S.render();
                  toast(e.message, true);
                }
              }
            },
            checkLoginItem
          ];
          menu = [unlinkItem];
        } else if (statFilter === 'unusable' || statFilter === 'off') {
          const fromUnusable = statFilter === 'unusable';
          primary = [
            openItem,
            {
              label: '恢复',
              cls: 'hi',
              title: fromUnusable ? (X.markUsableTip || '恢复该账号可用并参与轮询') : '重新启用该账号参与轮询',
              disabled: !!a.busy,
              onClick: async () => {
                const rollback = patchFreeAccounts([id], acc => {
                  if (fromUnusable) { acc.status = 'ok'; acc.note = ''; }
                  else { acc.enabled = true; }
                });
                toast(fromUnusable ? (X.markedUsable ? X.markedUsable(a.name) : `「${a.name}」已恢复可用`) : `已恢复「${a.name}」参与轮询`);
                S.render();
                try {
                  if (fromUnusable) await call('markUnusable', { id, value: false });
                  else await call('enableAccount', { id, enabled: true });
                } catch (e) {
                  rollback();
                  S.render();
                  toast(e.message, true);
                }
              }
            }
          ];
          menu = [unlinkItem];
        } else if (bkt === 'loginFailed' || statFilter === 'loginFailed') {
          primary = [
            {
              label: '重新登录',
              cls: 'hi',
              title: '清除失败/冷却标记并立即重新自动登录',
              disabled: opDisabled,
              onClick: () => triggerFreeLogin(S, [id], { isRelogin: true })
            },
            manualLoginItem,
            checkLoginItem
          ];
          menu = [disableItem, unlinkItem];
        } else if (bkt === 'signedOut' || bkt === 'unchecked' || statFilter === 'signedOut') {
          primary = [
            {
              label: '自动登录',
              cls: 'hi',
              title: '触发单号自动登录（未保存密码时将打开登录页）',
              disabled: opDisabled,
              onClick: () => triggerFreeLogin(S, [id], { isRelogin: false })
            },
            manualLoginItem,
            checkLoginItem
          ];
          menu = [disableItem, unlinkItem];
        } else {
          primary = [openItem, checkLoginItem, checkQuotaItem];
          menu = [disableItem, unlinkItem];
        }

        tr.append(renderActionCell(S, { primary, menu }));
        if (cached && cached.node.parentNode === body) body.replaceChild(tr, cached.node);
        cached = { signature, node: tr, checkbox: cb };
        rowCache.set(id, cached);
      }
      cached.checkbox.checked = !!a.enabled;
      if (typeof S.setSearchText === 'function') S.setSearchText(cached.node, a.name, a.email, id);
      else cached.node.dataset.searchText = [a.name, a.email, id].filter(Boolean).join(' ').toLowerCase();
      cached.node.hidden = isLargePool ? false : !S.hit(a.name, a.email);
      rows.push(cached.node);
    }
    if (typeof S.mountRows === 'function') {
      S.mountRows(body, rows, 6);
    } else {
      const frag = document.createDocumentFragment();
      for (const tr of rows) frag.append(tr);
      body.replaceChildren(frag);
    }
    }

    const on = allMine.map(([, a]) => a).filter(a => a.enabled);
    const usablePoints = on.reduce((sum, a) => (
      bucket(a) === 'ready' ? sum + Tk.credit(a) : sum
    ), 0);
    $('credit-total').textContent = `已选 ${on.length} · 可用 ${c.ready} · 剩余额度 ${usablePoints} 点`;
    const recIds = shown.filter(([, a]) => !a.busy && a.status === 'noAccess').map(([id]) => id);
    const freeActSig = `free|${statFilter}|${ls.running ? 1 : 0}|${ls.done || 0}/${ls.total || 0}|${recIds.length}|${shown.length}|${freeLoggingIn.size}|${linkedIds.join(',')}`;
    const buildFreeActions = actWrap => {
      const stopBtn = () => Tk.btn(X.acctStopLoginBtn(ls.done || 0, ls.total || 0), async () => {
        try { await call('stopLogin'); toast(X.acctLoginStopped); } catch (e) { toast(e.message, true); }
        await Tk.refresh();
      }, 'danger sm');
      if (statFilter === 'all') {
        actWrap.append(Tk.btn(X.acctImportBtn, S.openImportDialog, 'primary sm'));
        const linkBtn = openLinkBtn(S, 'flow', () => linkedIds);
        if (linkBtn) actWrap.append(linkBtn);
        if (ls.running) actWrap.append(stopBtn());
      } else if (statFilter === 'working') {
        if (ls.running) actWrap.append(stopBtn());
      } else if (statFilter === 'paused') {
        const pausedFree = shown.filter(([, a]) => !a.busy).map(([id]) => id);
        if (pausedFree.length) {
          actWrap.append(Tk.btn(`全部恢复 (${pausedFree.length})`, async () => {
            const rollback = patchFreeAccounts(pausedFree, acc => { acc.status = 'ok'; acc.note = ''; });
            toast(`已恢复 ${pausedFree.length} 个暂停账号`);
            S.render();
            try {
              for (const id of pausedFree) await call('resolved', { id });
            } catch (e) {
              rollback();
              S.render();
              toast(e.message, true);
            }
          }, 'primary sm'));
        }
        if (shown.length) {
          actWrap.append(Tk.btn(`清空此分类 (${shown.length})`, () => S.deleteAccounts(shown, true), 'danger sm'));
        }
      } else if (statFilter === 'signedOut' || statFilter === 'loginFailed') {
        if (ls.running) actWrap.append(stopBtn());
        if (shown.length) {
          actWrap.append(Tk.btn(`清空此分类 (${shown.length})`, () => S.deleteAccounts(shown, true), 'danger sm'));
        }
      } else if (statFilter === 'unusable') {
        if (ls.running) actWrap.append(stopBtn());
        if (recIds.length) {
          actWrap.append(Tk.btn(`全部恢复 (${recIds.length})`, async () => {
            const rollback = patchFreeAccounts(recIds, acc => { acc.status = 'ok'; acc.note = ''; });
            toast(`已恢复 ${recIds.length} 个账号`);
            S.render();
            try {
              for (const id of recIds) await call('markUnusable', { id, value: false });
            } catch (e) {
              rollback();
              S.render();
              toast(e.message, true);
            }
          }, 'primary sm'));
        }
        if (shown.length) {
          actWrap.append(Tk.btn(`清空此分类 (${shown.length})`, () => S.deleteAccounts(shown, true), 'danger sm'));
        }
      } else if (statFilter === 'off' && shownIds.length) {
        actWrap.append(
          Tk.btn(`全部恢复 (${shownIds.length})`, async () => {
            const rollback = patchFreeAccounts(shownIds, acc => { acc.enabled = true; });
            toast(`已恢复 ${shownIds.length} 个账号`);
            S.render();
            try {
              await call('enableAccounts', { ids: shownIds, enabled: true });
            } catch (e) {
              rollback();
              S.render();
              toast(e.message, true);
            }
          }, 'primary sm'),
          Tk.btn(`清空此分类 (${shown.length})`, () => S.deleteAccounts(shown, true), 'danger sm')
        );
      }
    };
    if (typeof S.renderActions === 'function') {
      S.renderActions(freeActSig, buildFreeActions);
    } else {
      const actWrap = S.ensureActionWrap();
      actWrap.replaceChildren();
      buildFreeActions(actWrap);
    }
  }

  /* ---- Flow 付费版子页（bam.flowPaid：Veo 3.1 - Lite [Lower Priority] 0 点通道） ---- */
  function isPaidLoginFailed(a) {
    return a?.status === 'loginFailed' || /登录失败|人机|超时/.test(String(a?.note || a?.error || ''));
  }

  function paidStatusMeta(a) {
    if (isPendingPaidLogin(a.id, a)) return ['登录中…', 'ok'];
    if (a.busy || Number(a.activeCount ?? a.runningCount ?? 0) > 0) return ['进行中', 'ok'];
    if (a.enabled === false) return ['已停用', ''];
    if (a.status === 'loginFailed') return ['登录失败', 'bad'];
    if (a.status === 'signedOut' || a.status === 'attention') return ['未登录', 'bad'];
    if (a.status === 'noLowerPriority' || a.status === 'no_lower_priority' || a.status === 'noAccess'
      || (a.signedIn && (a.hasLowerPriority === false || a.zeroCostConfirmed === false))) {
      return ['无0点通道', 'bad'];
    }
    if (a.status === 'ok' || a.status === 'ready' || (a.signedIn && a.hasLowerPriority && a.zeroCostConfirmed !== false)) {
      return ['0点可用', 'ok'];
    }
    return ['未检测', ''];
  }

  function paidBucket(a) {
    const [st] = paidStatusMeta(a);
    if (st === '已停用' || a.enabled === false) return 'off';
    if (st === '登录中…' || st === '未登录' || st === '登录失败') return 'signedOut';
    if (st === '无0点通道') return 'noLowerPriority';
    if (st === '0点可用' || st === '进行中') return 'ready';
    return 'unchecked';
  }

  async function triggerPaidLogin(S, st, targets, cMap = containerMapOf(), { isRelogin = false } = {}) {
    const list = targets.filter(a => a && !(a.busy || isPendingPaidLogin(a.id, a) || (Number(a.activeCount ?? a.runningCount ?? 0) > 0)));
    if (!list.length) return;
    const freeAccts = Tk.data?.accounts || {};
    const autoTargets = [];
    const noCredTargets = [];
    for (const a of list) {
      const baseAcct = freeAccts[a.id];
      const c = cMap.get(a.id);
      const hasCreds = !!(a.hasCreds || baseAcct?.hasCreds || (baseAcct?.email && baseAcct?.password));
      const hasCookie = !!(c?.hasGoogleCookie || baseAcct?.hasGoogleCookie);
      if (hasCreds || hasCookie) autoTargets.push({ acct: a, hasCreds });
      else noCredTargets.push(a);
    }

    if (list.length === 1 && !autoTargets.length) {
      const a = list[0];
      toast(`「${a.name || a.id}」未保存密码，已打开登录页`);
      await openPaidWeb(a.id);
      return;
    }

    if (autoTargets.length) {
      const autoIds = autoTargets.map(x => x.acct.id);
      const rollback = patchPaidAccounts(st, autoIds, acc => {
        acc.error = '';
        acc.note = '正在自动登录…';
        acc.loginCooldownUntil = 0;
      });
      for (const id of autoIds) {
        paidLoggingIn.set(id, Date.now());
        paidRowCache.delete(id);
      }
      S.render();

      if (autoTargets.some(x => x.hasCreds) && Tk.ensureVaultUnlocked && !(await Tk.ensureVaultUnlocked())) {
        for (const id of autoIds) {
          paidLoggingIn.delete(id);
          paidRowCache.delete(id);
        }
        rollback();
        S.render();
        return;
      }

      try {
        const res = await fpCall('loginAccounts', { ids: autoIds });
        const results = Array.isArray(res?.results) ? res.results : [];
        if (autoIds.length === 1) {
          const a = autoTargets[0].acct;
          const name = a.name || a.id;
          const first = results[0];
          if (first && !first.ok && /没有保存|缺少邮箱或密码|needCreds/i.test(String(first.error || ''))) {
            toast(`「${name}」未保存密码，已打开登录页`);
            await openPaidWeb(a.id);
          } else if (first && !first.ok) {
            toast(`「${name}」${first.error || '登录未完成'}`, true);
          } else if (first && first.ok) {
            toast(`「${name}」已登录，0点通道可用`);
          } else {
            toast(`「${name}」${isRelogin ? '重新登录完成' : '登录完成'}`);
          }
        } else {
          const okN = Number(res?.ok || 0);
          const failN = Number(res?.failed || 0);
          const noCredTip = noCredTargets.length ? `（另有 ${noCredTargets.length} 个未保存密码需手动打开）` : '';
          toast(`登录完成：成功 ${okN} 个${failN ? `，未成功 ${failN} 个` : ''}${noCredTip}`, okN === 0 && failN > 0);
        }
        try {
          const fresh = await fpCall('state');
          if (fresh && typeof fresh === 'object') {
            Tk.data.flowPaid = fresh;
            if (Array.isArray(fresh.accounts)) Tk.data.flowPaidAccounts = fresh.accounts;
          }
        } catch (_) {}
        await Tk.refresh().catch(() => {});
      } catch (e) {
        rollback();
        toast(e.message || String(e), true);
      } finally {
        for (const id of autoIds) {
          paidLoggingIn.delete(id);
          paidRowCache.delete(id);
        }
        S.render();
      }
    } else if (noCredTargets.length) {
      toast(`这 ${noCredTargets.length} 个账号未保存密码，已打开第 1 个登录页`);
      await openPaidWeb(noCredTargets[0].id);
    }
  }

  async function openPaidWeb(accountId) {
    try {
      await fpCall('open', { id: accountId }).catch(async () => {
        await Tk.engine('batch.open', { ids: [accountId], url: FLOW_URL, interval: 0 });
        await new Promise(r => setTimeout(r, 150));
        await Tk.engine('account.view', { id: accountId }).catch(() => {});
      });
    } catch (e) {
      toast(e.message || String(e), true);
    }
  }

  async function createPaidAccount() {
    try {
      let snap = await Tk.engine('snapshot');
      const matchGroup = g => /^flow\s*付费$|^flow\s*paid$/i.test(String(g?.name || '').trim());
      let grp = (snap?.groups || []).find(matchGroup);
      if (!grp) {
        await Tk.engine('group.create', { name: FLOW_PAID_GROUP });
        snap = await Tk.engine('snapshot');
        grp = (snap?.groups || []).find(matchGroup);
      }
      if (!grp) throw Error(`创建「${FLOW_PAID_GROUP}」分组失败`);
      const res = await Tk.engine('account.batchCreate', { groupId: grp.id, count: 1, prefix: 'Flow付费-' });
      const newId = res?.ids?.[0];
      if (newId) {
        await Tk.engine('account.linkPlatform', { ids: [newId], platformId: 'flow_paid' }).catch(() => {});
      }
      await Tk.refresh();
      if (newId) {
        await openPaidWeb(newId);
        toast('已新建付费账号并打开 Flow 网页，请登录后点击「检测登录」或「检测额度」验证 0 点通道');
      } else {
        toast('已新建 Flow 付费账号');
      }
      await Tk.acctShared.render();
    } catch (e) {
      toast(e.message || String(e), true);
    }
  }

  async function renderPaid(S) {
    const seq = S.getRenderSeq?.();
    let st = (Tk.data?.flowPaid && typeof Tk.data.flowPaid === 'object') ? Tk.data.flowPaid : null;
    if (!st) {
      try {
        st = await fpCall('state');
        if (st && typeof st === 'object') {
          Tk.data.flowPaid = st;
          if (Array.isArray(st.accounts)) Tk.data.flowPaidAccounts = st.accounts;
        }
      } catch (_) {
        st = { accounts: [], settings: { concurrency: 2 } };
      }
      if (S.isStale?.(seq) || S.getPlatId() !== 'flow' || flowAcctSub() !== 'paid') return;
    }

    const rawAccounts = Array.isArray(st?.accounts)
      ? st.accounts
      : Object.entries(st?.accounts || {}).map(([id, a]) => ({ id, ...(a || {}) }));

    const cMap = containerMapOf();
    const hasContainerList = Array.isArray(Tk.data?.allContainers);
    const mappedPaid = rawAccounts
      .filter(a => {
        if (!a || !a.id) return false;
        if (!hasContainerList) return true;
        const c = cMap.get(a.id);
        return !c || !Array.isArray(c.platforms) || c.platforms.includes('flow_paid');
      })
      .map(a => {
        const base = (Tk.data.accounts && Tk.data.accounts[a.id]) || cMap.get(a.id);
        return {
          ...a,
          name: a.name || a.label || base?.name || a.id,
          email: a.email || base?.email || ''
        };
      });
    const allPaid = S.sortNewestFirst
      ? S.sortNewestFirst(mappedPaid)
      : mappedPaid.sort((x, y) => Tk.natural(x.name, y.name));
    const paidLinkedIds = allPaid.map(a => a.id);

    const curConc = Math.max(1, Math.min(5, Number(st?.concurrency ?? st?.settings?.concurrency ?? allPaid[0]?.concurrency ?? 2) || 2));

    const matching = allPaid;
    const cnt = { all: matching.length, ready: 0, unchecked: 0, noLowerPriority: 0, signedOut: 0, off: 0 };
    for (const a of matching) cnt[paidBucket(a)]++;
    if (paidFilter !== 'all' && !cnt[paidFilter]) paidFilter = 'all';

    const nav = $('acct-stats');
    const nextNavSig = `paid|${paidFilter}|${cnt.all}|${cnt.ready}|${cnt.unchecked}|${cnt.noLowerPriority}|${cnt.signedOut}|${cnt.off}`;
    if (paidNavSig !== nextNavSig || !nav.firstChild) {
      paidNavSig = nextNavSig;
      nav.dataset.sig = nextNavSig;
      nav.replaceChildren();
      for (const [k, label] of [
        ['all', '全部'],
        ['ready', '0点可用'],
        ['unchecked', '未检测'],
        ['noLowerPriority', '无0点通道'],
        ['signedOut', '未登录'],
        ['off', '已停用']
      ]) {
        if (k !== 'all' && !cnt[k]) continue;
        nav.append(Tk.btn(`${label} ${cnt[k]}`, () => { paidFilter = k; S.render(); }, paidFilter === k ? 'on' : ''));
      }
    }

    const shown = matching.filter(a => paidFilter === 'all' || paidBucket(a) === paidFilter);
    const shownVisible = shown.filter(a => S.hit(a.name, a.email));
    const shownIds = shownVisible.map(a => a.id);
    const enabledShown = shownVisible.filter(a => a.enabled !== false).length;
    const { pageItems: paidPageItems, isLargePool: paidLarge } = typeof S.paginate === 'function'
      ? S.paginate('flow:paid', paidFilter, shown, shownVisible, { nav })
      : { pageItems: shown, isLargePool: false };

    const totalEl = $('credit-total');
    if (totalEl) {
      const enabledTotal = allPaid.filter(a => a.enabled !== false).length;
      const readyTotal = allPaid.filter(a => paidBucket(a) === 'ready').length;
      totalEl.textContent = allPaid.length
        ? `已选 ${enabledTotal} · 0点可用 ${readyTotal}`
        : '暂无 Flow付费 分组账号';
    }

    const shownNonBusyIds = shownVisible.filter(a => !(a.busy || isPendingPaidLogin(a.id, a) || (Number(a.activeCount ?? a.runningCount ?? 0) > 0))).map(a => a.id);
    const paidActSig = `paid|${paidFilter}|${curConc}|${allPaid.length}|${shownNonBusyIds.length}|${paidLoggingIn.size}|${paidLinkedIds.join(',')}`;
    const buildPaidActions = actWrap => {
      const concWrap = el('label', 'fp-conc-ctrl');
      concWrap.style.cssText = 'display:inline-flex;align-items:center;gap:6px;height:30px;margin:0;white-space:nowrap;font-size:12px;line-height:1';
      const concSel = el('select', 'sm');
      concSel.id = 'flow-paid-conc';
      concSel.style.cssText = 'height:30px;min-height:30px;padding:0 24px 0 10px;line-height:28px;margin:0;box-sizing:border-box;width:auto;min-width:54px';
      concSel.title = '单号同时生成数（1～5，默认 2）';
      for (const n of PAID_CONC_OPTIONS) {
        const opt = el('option', '', String(n));
        opt.value = String(n);
        concSel.append(opt);
      }
      concSel.value = String(curConc);
      concSel.onchange = async () => {
        const c = Math.max(1, Math.min(5, Number(concSel.value) || 2));
        const prevConc = st.concurrency;
        const prevSetConc = st.settings?.concurrency;
        st.concurrency = c;
        if (st.settings && typeof st.settings === 'object') st.settings.concurrency = c;
        const rollback = patchPaidAccounts(st, allPaid.map(a => a.id), acc => { acc.concurrency = c; });
        toast(`已将单号并发设为 ${c}`);
        delete actWrap.dataset.sig;
        S.render();
        try {
          await fpCall('setConcurrency', { concurrency: c, value: c, ids: allPaid.map(a => a.id) });
        } catch (e) {
          st.concurrency = prevConc;
          if (st.settings && typeof st.settings === 'object') st.settings.concurrency = prevSetConc;
          rollback();
          delete actWrap.dataset.sig;
          S.render();
          toast(e.message || String(e), true);
        }
      };
      const concLbl = el('span', 'muted', '单号并发');
      concLbl.style.cssText = 'line-height:1;display:inline-flex;align-items:center';
      concWrap.append(concLbl, concSel);
      actWrap.append(concWrap);

      if (paidFilter === 'noLowerPriority' && shownNonBusyIds.length) {
        actWrap.append(Tk.btn(`全部恢复 (${shownNonBusyIds.length})`, async () => {
          const rollback = patchPaidAccounts(st, shownNonBusyIds, acc => { acc.enabled = true; });
          S.render();
          try {
            await fpCall('enableAccounts', { ids: shownNonBusyIds, enabled: true });
            await fpCall('checkAccounts', { ids: shownNonBusyIds });
            toast(`已恢复并重新检测 ${shownNonBusyIds.length} 个账号`);
          } catch (e) {
            rollback();
            S.render();
            toast(e.message || String(e), true);
          }
        }, 'primary sm'));
      } else if (paidFilter === 'off' && shownNonBusyIds.length) {
        actWrap.append(Tk.btn(`全部恢复 (${shownNonBusyIds.length})`, async () => {
          const rollback = patchPaidAccounts(st, shownNonBusyIds, acc => { acc.enabled = true; });
          toast(`已恢复 ${shownNonBusyIds.length} 个账号`);
          S.render();
          try {
            await fpCall('enableAccounts', { ids: shownNonBusyIds, enabled: true });
          } catch (e) {
            rollback();
            S.render();
            toast(e.message || String(e), true);
          }
        }, 'primary sm'));
      }

      const newBtn = Tk.btn('＋ 新建账号', async () => {
        newBtn.disabled = true;
        try { await createPaidAccount(); } finally { newBtn.disabled = false; }
      }, 'primary sm', '在左侧栏「Flow付费」分组新建容器并打开 Flow 网页');
      actWrap.append(newBtn);

      const linkBtn = openLinkBtn(S, 'flow_paid', () => paidLinkedIds);
      if (linkBtn) actWrap.append(linkBtn);

      actWrap.append(Tk.btn(X.acctImportBtn || '导入账号', S.openImportDialog, 'sm'));
      if (paidLoggingIn.size > 0) {
        actWrap.append(Tk.btn(`登录中 (${paidLoggingIn.size}) · 停止`, async () => {
          try {
            await fpCall('stopLogin');
            paidLoggingIn.clear();
            paidRowCache.clear();
            toast('已停止 Flow 付费登录排队');
          } catch (e) {
            toast(e.message || String(e), true);
          }
          await Tk.refresh();
        }, 'danger sm'));
      }
    };
    if (typeof S.renderActions === 'function') {
      S.renderActions(paidActSig, buildPaidActions);
    } else {
      const actWrap = S.ensureActionWrap();
      actWrap.replaceChildren();
      buildPaidActions(actWrap);
    }

    const table = $('account-table');
    const head = table.tHead;
    const body = table.tBodies[0];
    if (table.dataset.kind !== 'flow-paid') {
      table.dataset.kind = 'flow-paid';
      table.style.tableLayout = 'fixed';
      head.replaceChildren();
      delete head.dataset.sig;
      body.replaceChildren();
      paidRowCache.clear();
    }

    if (!head.firstChild) {
      const hr = el('tr');
      const allCb = el('input');
      allCb.type = 'checkbox';
      allCb.id = 'flow-paid-all';
      allCb.title = '全选 / 取消全选参与 Flow 付费轮询';
      allCb.setAttribute('aria-label', '全选参与 Flow 付费轮询');
      const th0 = S.checkTh ? S.checkTh(allCb, '参与') : (() => {
        const th = el('th');
        th.scope = 'col';
        th.append(allCb, document.createTextNode(' 参与'));
        return th;
      })();
      th0.style.width = '68px';
      hr.append(th0);
      for (const [h, w] of [['账号', 'clamp(250px,30%,380px)'], ['并发运行', '84px'], ['状态', ''], ['操作', '300px']]) {
        const th = el('th', '', h);
        th.scope = 'col';
        if (w) th.style.width = w;
        hr.append(th);
      }
      head.append(hr);
    }

    const allCb = head.querySelector('#flow-paid-all');
    if (allCb) {
      allCb.checked = shownVisible.length > 0 && enabledShown === shownVisible.length;
      allCb.indeterminate = enabledShown > 0 && enabledShown < shownVisible.length;
      allCb.onchange = async () => {
        const nextEn = allCb.checked;
        const rollback = patchPaidAccounts(st, shownIds, acc => { acc.enabled = nextEn; });
        S.render();
        try {
          await fpCall('enableAccounts', { ids: shownIds, enabled: nextEn });
        } catch (e) {
          rollback();
          S.render();
          toast(e.message || String(e), true);
        }
      };
    }

    const liveIds = new Set(shown.map(a => a.id));
    for (const id of paidRowCache.keys()) if (!liveIds.has(id)) paidRowCache.delete(id);
    S.pruneRowCache?.(paidRowCache, paidPageItems, paidLarge, a => a.id);

    if (!shown.length) {
      paidRowCache.clear();
      const tr = el('tr', 'acct-empty-row');
      const td = el('td', 'muted');
      td.colSpan = 5;
      td.style.cssText = 'text-align:center;padding:24px';
      if (allPaid.length) {
        td.textContent = '无匹配的 Flow 付费账号';
      } else {
        const btnRow = el('div', 'row center wrap');
        btnRow.style.cssText = 'justify-content:center;gap:8px;margin-top:10px';
        btnRow.append(Tk.btn('＋ 新建账号', createPaidAccount, 'primary sm'));
        const linkBtn = openLinkBtn(S, 'flow_paid', () => paidLinkedIds);
        if (linkBtn) btnRow.append(linkBtn);
        td.append(el('div', '', '还没有 Flow 付费账号：可新建容器，或关联已有 Google 容器到 Flow 付费版。'), btnRow);
      }
      tr.append(td);
      body.replaceChildren(tr);
      return;
    }

    if (paidLarge && !paidPageItems.length) {
      const tr = el('tr', 'acct-search-empty-row');
      const td = el('td', 'muted', '无匹配账号');
      td.colSpan = 5;
      td.style.cssText = 'text-align:center;padding:24px';
      tr.append(td);
      body.replaceChildren(tr);
      return;
    }

    const rows = [];
    for (const a of paidPageItems) {
      const baseAcct = Tk.data.accounts && Tk.data.accounts[a.id];
      const name = a.name || a.id;
      const mail = S.mailOf(a);
      const active = Math.max(0, Number(a.activeCount ?? a.runningCount ?? (a.busy ? 1 : 0)) || 0);
      const busy = !!(a.busy || active > 0);
      const pendingLogin = isPendingPaidLogin(a.id, a);
      const hasTab = !!(a.hasTab || a.tabId != null || a.workerTabId != null);
      const [stText, stCls] = paidStatusMeta(a);
      const pBucket = paidBucket(a);

      const sig = JSON.stringify([
        name, mail, a.enabled !== false, active, curConc, busy, pendingLogin, hasTab,
        a.status || '', a.signedIn, a.hasLowerPriority, a.zeroCostConfirmed,
        a.lastProjectUrl || '', a.note || '', a.error || '', stText, stCls, paidFilter
      ]);

      let hit = paidRowCache.get(a.id);
      if (!hit || hit.sig !== sig) {
        const tr = el('tr');

        const td0 = el('td');
        const cb = el('input');
        cb.type = 'checkbox';
        cb.checked = a.enabled !== false;
        cb.title = '勾选后参与 Flow 付费 0 点通道轮询';
        cb.setAttribute('aria-label', '参与轮询：' + name);
        cb.onchange = async () => {
          const nextEn = cb.checked;
          const rollback = patchPaidAccounts(st, [a.id], acc => { acc.enabled = nextEn; });
          S.render();
          try {
            await fpCall('enableAccount', { id: a.id, enabled: nextEn });
          } catch (e) {
            rollback();
            S.render();
            toast(e.message || String(e), true);
          }
        };
        td0.append(cb);
        tr.append(td0);

        tr.append(S.nameCell(name, mail, name, v => S.renameAcct(a.id, v)));

        const runTd = S.fixCell(el('td', 'num' + (active > 0 ? ' ok' : ''), `${active} / ${curConc}`));
        runTd.title = `当前运行 ${active} 条 / 单号并发上限 ${curConc}`;
        tr.append(runTd);

        const jumpTarget = pBucket === 'off'
          ? (stText === '未登录' && cnt.signedOut ? 'signedOut' : (stText === '无0点通道' && cnt.noLowerPriority ? 'noLowerPriority' : 'off'))
          : pBucket;
        const canJump = paidFilter === 'all' && (stCls === 'bad' || stCls === 'wait') && ['signedOut', 'noLowerPriority', 'off'].includes(jumpTarget);
        const stTd = S.fixCell(el('td', 'acct-status ' + stCls + (canJump ? ' is-jump' : ''), stText));
        const stTip = [stText, a.note || a.error || '', a.lastProjectUrl ? `已缓存项目：${a.lastProjectUrl}` : '', canJump ? '点击切至对应异常分类处理' : ''].filter(Boolean).join(' · ');
        if (stTip) stTd.title = stTip;
        if (canJump) {
          stTd.onclick = ev => {
            ev.stopPropagation();
            paidFilter = jumpTarget;
            S.render();
          };
        }
        tr.append(stTd);

        const openItem = busy
          ? {
              label: '查看',
              title: '切换到正在运行的标签页',
              onClick: () => fpCall('show', { id: a.id }).catch(() => openPaidWeb(a.id))
            }
          : {
              label: '打开',
              title: '在该账号容器打开 Flow 网页',
              onClick: () => openPaidWeb(a.id)
            };

        const manualLoginItem = {
          label: '手动登录',
          title: '在前台打开该账号的 Flow 网页手动登录',
          onClick: () => openPaidWeb(a.id)
        };

        const checkLoginItem = {
          label: '检测',
          title: '仅检测这一条登录状态；若未登录则自动触发单号登录',
          disabled: busy,
          onClick: async ev => {
            const btn = ev?.currentTarget;
            if (btn) btn.disabled = true;
            toast(`正在检测「${name}」登录状态…`);
            try {
              const res = await fpCall('checkAccount', { id: a.id });
              if (res?.status === 'signedOut' || res?.signedIn === false) {
                if (!Tk.ensureVaultUnlocked || (await Tk.ensureVaultUnlocked())) {
                  await fpCall('loginAccounts', { ids: [a.id] });
                  toast(`「${name}」未登录，已自动触发单号登录`);
                }
              } else if (res?.status === 'ok') {
                toast(`「${name}」已登录，0点通道可用${res.credits != null ? `（点数 ${res.credits}）` : ''}`);
              } else {
                toast(`「${name}」${res?.note || '未确认 0 点通道'}`, true);
              }
              await Tk.refresh();
              S.render();
            } catch (e) {
              toast(e.message || String(e), true);
            } finally {
              if (btn) btn.disabled = false;
            }
          }
        };

        const checkQuotaItem = {
          label: '查额度',
          title: '仅单独检测该账号 0 点通道与真实点数（不触发自动登录）',
          disabled: busy,
          onClick: async ev => {
            const btn = ev?.currentTarget;
            if (btn) btn.disabled = true;
            toast(`正在检测「${name}」0点通道与点数…`);
            try {
              const res = await fpCall('checkAccount', { id: a.id });
              if (res?.status === 'signedOut' || res?.signedIn === false) {
                toast(`「${name}」未登录，无法探测 0 点通道`, true);
              } else if (res?.status === 'ok') {
                toast(`「${name}」0点通道可用${res.credits != null ? `（点数 ${res.credits}）` : ''}`);
              } else {
                toast(`「${name}」${res?.note || '无 0 点通道'}`, true);
              }
              await Tk.refresh();
              S.render();
            } catch (e) {
              toast(e.message || String(e), true);
            } finally {
              if (btn) btn.disabled = false;
            }
          }
        };

        const opDisabled = busy || pendingLogin;
        const unlinkItem = { ...unlinkMenuItem(S, 'flow_paid', a.id, name), disabled: opDisabled };
        const disableItem = {
          label: '停用',
          cls: 'muted',
          title: '取消勾选并暂停该账号参与 Flow 付费轮询',
          disabled: opDisabled,
          onClick: async () => {
            const rollback = patchPaidAccounts(st, [a.id], acc => { acc.enabled = false; });
            toast(`已停用「${name}」`);
            S.render();
            try {
              await fpCall('enableAccount', { id: a.id, enabled: false });
            } catch (e) {
              rollback();
              S.render();
              toast(e.message || String(e), true);
            }
          }
        };

        let primary = [];
        let menu = [];
        if (paidFilter === 'noLowerPriority') {
          primary = [
            openItem,
            {
              label: '解除暂停',
              cls: 'hi',
              title: '重新启用并探测该账号 0 点通道状态',
              disabled: busy,
              onClick: async ev => {
                const btn = ev?.currentTarget;
                if (btn) btn.disabled = true;
                try {
                  await fpCall('enableAccount', { id: a.id, enabled: true });
                  const res = await fpCall('checkAccount', { id: a.id });
                  if (res?.status === 'ok') toast(`「${name}」已恢复，0点通道可用`);
                  else toast(`「${name}」${res?.note || '已重新检测'}`, res?.status !== 'ok');
                  await Tk.refresh();
                  S.render();
                } catch (e) {
                  toast(e.message || String(e), true);
                } finally {
                  if (btn) btn.disabled = false;
                }
              }
            },
            checkLoginItem
          ];
          menu = [unlinkItem];
        } else if (paidFilter === 'off') {
          primary = [
            openItem,
            {
              label: '恢复',
              cls: 'hi',
              title: '恢复该账号参与 Flow 付费轮询',
              disabled: busy,
              onClick: async () => {
                const rollback = patchPaidAccounts(st, [a.id], acc => { acc.enabled = true; });
                toast(`「${name}」已恢复可用`);
                S.render();
                try {
                  await fpCall('enableAccount', { id: a.id, enabled: true });
                } catch (e) {
                  rollback();
                  S.render();
                  toast(e.message || String(e), true);
                }
              }
            }
          ];
          menu = [unlinkItem];
        } else if (isPaidLoginFailed(a)) {
          primary = [
            {
              label: '重新登录',
              cls: 'hi',
              title: '清除失败标记并立即重新自动登录',
              disabled: opDisabled,
              onClick: () => triggerPaidLogin(S, st, [a], cMap, { isRelogin: true })
            },
            manualLoginItem,
            checkLoginItem
          ];
          menu = [disableItem, unlinkItem];
        } else if (pBucket === 'signedOut' || pBucket === 'unchecked' || paidFilter === 'signedOut') {
          primary = [
            {
              label: '自动登录',
              cls: 'hi',
              title: '触发单号自动登录（未保存密码时将打开登录页）',
              disabled: opDisabled,
              onClick: () => triggerPaidLogin(S, st, [a], cMap, { isRelogin: false })
            },
            manualLoginItem,
            checkLoginItem
          ];
          menu = [disableItem, unlinkItem];
        } else {
          primary = [openItem, checkLoginItem, checkQuotaItem];
          menu = [disableItem, unlinkItem];
        }

        tr.append(renderActionCell(S, { primary, menu }));

        if (hit && hit.el.parentNode === body) body.replaceChild(tr, hit.el);
        hit = { sig, el: tr, checkbox: cb };
        paidRowCache.set(a.id, hit);
      }

      if (hit.checkbox) hit.checkbox.checked = a.enabled !== false;
      if (typeof S.setSearchText === 'function') S.setSearchText(hit.el, name, a.email || baseAcct?.email || '', a.id);
      else hit.el.dataset.searchText = [name, a.email || baseAcct?.email || '', a.id].filter(Boolean).join(' ').toLowerCase();
      hit.el.hidden = paidLarge ? false : !S.hit(name, a.email || baseAcct?.email || '');
      rows.push(hit.el);
    }

    if (typeof S.mountRows === 'function') {
      S.mountRows(body, rows, 5);
    } else {
      const frag = document.createDocumentFragment();
      for (const tr of rows) frag.append(tr);
      body.replaceChildren(frag);
    }
  }

  function render() {
    const S = Tk.acctShared;
    hideLegacySubbar();
    if (!S || S.getPlatId() !== 'flow') return;
    const cur = flowAcctSub();
    const help = cur === 'paid'
      ? '仅扫描左侧栏「Flow付费」分组容器，严格锁定 Veo 3.1 - Lite [Lower Priority]（0 个点数）无限循环生成。'
      : '勾选参与 Flow 免费池轮询的账号；点击「检测」同步检查登录态与实时点数。';
    S.setHeader?.({
      title: 'Flow',
      subTabs: [
        { id: 'free', label: '免费', active: cur === 'free', onClick: () => switchSub(S, 'free') },
        { id: 'paid', label: '付费', active: cur === 'paid', onClick: () => switchSub(S, 'paid') }
      ],
      help
    });
    if (cur === 'paid') return renderPaid(S);
    return renderFree(S);
  }

  Tk.acctModules = Tk.acctModules || {};
  Tk.acctModules.flow = {
    render,
    onEnter: () => { statFilter = 'all'; paidFilter = 'all'; paidNavSig = ''; hideLegacySubbar(); },
    evict: id => { rowCache.delete(id); paidRowCache.delete(id); freeLoggingIn.delete(id); paidLoggingIn.delete(id); },
    clearCache: () => {
      rowCache.clear();
      paidRowCache.clear();
      freeLoggingIn.clear();
      paidLoggingIn.clear();
      paidNavSig = '';
      if (Tk.acctShared?.getPlatId?.() !== 'flow') hideLegacySubbar();
    }
  };
})();
