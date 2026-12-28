/* 账号池模块 · Muses（视频 / 生图双子页，不做自动登录、不设单号并发，同时运行数直接使用右上角主设置，共用容器与登录态，冷却各自独立实时计算） */
(() => {
  'use strict';
  const { $, el, X, toast } = Tk;
  const MUSES_URL = 'https://muse.ai/';
  const GROUP_NAME = 'Muses';

  const msSend = async (op, p = {}) => {
    const msg = { type: 'bam.muses', op, ...p };
    const r = Tk.sendBg ? await Tk.sendBg(msg) : await browser.runtime.sendMessage(msg);
    if (!r?.ok) throw Error(r?.error || X.noBackend);
    return r.data;
  };

  let msMode = 'video'; // 'video' | 'image'
  let msFilter = 'all';
  let msStatsSig = '';
  const msRowCache = new Map();

  const SUB_TABS = [
    ['all', '全部'],
    ['ready', '可用'],
    ['unchecked', '未检测'],
    ['working', '进行中'],
    ['cooldown', '冷却中'],
    ['signedOut', '未登录'],
    ['unusable', '不能用'],
    ['off', '已停用']
  ];

  function patchMusesAccounts(ids, mutator) {
    const idSet = new Set(ids);
    const patches = [];
    const lists = [];
    if (Array.isArray(Tk.data?.muses?.accounts)) lists.push(Tk.data.muses.accounts);
    if (Array.isArray(Tk.data?.musesAccounts) && Tk.data.musesAccounts !== Tk.data?.muses?.accounts) {
      lists.push(Tk.data.musesAccounts);
    }
    for (const list of lists) {
      for (const a of list) {
        if (!a || !idSet.has(a.id)) continue;
        const snap = {
          enabled: a.enabled,
          status: a.status,
          cooldownUntil: a.cooldownUntil,
          quotaReason: a.quotaReason,
          quotaResetConfidence: a.quotaResetConfidence,
          quotaResetAt: a.quotaResetAt,
          quotaRecoverEstimatedAt: a.quotaRecoverEstimatedAt,
          lastError: a.lastError,
          videoQuota: a.videoQuota ? { ...a.videoQuota } : a.videoQuota,
          imageQuota: a.imageQuota ? { ...a.imageQuota } : a.imageQuota
        };
        mutator(a);
        msRowCache.delete(a.id);
        patches.push(() => { Object.assign(a, snap); msRowCache.delete(a.id); });
      }
    }
    return () => { for (let i = patches.length - 1; i >= 0; i--) patches[i](); };
  }

  const videoCooldownUntil = a => Math.max(Number(a?.videoQuota?.cooldownUntil || 0), Number(a?.cooldownUntil || 0));
  const imageCooldownUntil = a => Number(a?.imageQuota?.cooldownUntil || 0);

  const clearMusesCooldownFields = (a, scope = msMode) => {
    const sc = (scope === 'video' || scope === 'image') ? scope : 'all';
    if (sc !== 'image') {
      a.cooldownUntil = 0;
      a.quotaReason = '';
      a.quotaResetConfidence = '';
      a.quotaResetAt = 0;
      a.quotaRecoverEstimatedAt = 0;
      if (a.videoQuota && typeof a.videoQuota === 'object') {
        a.videoQuota = { ...a.videoQuota, status: 'ready', cooldownUntil: 0, quotaResetAt: 0, quotaReason: '' };
      }
      if (a.status === 'cooldown' || sc === 'all') a.status = 'ready';
    }
    if (sc !== 'video') {
      if (a.imageQuota && typeof a.imageQuota === 'object') {
        a.imageQuota = { ...a.imageQuota, status: 'ready', cooldownUntil: 0, quotaResetAt: 0, quotaReason: '' };
      }
      if (a.status === 'cooldown' && videoCooldownUntil(a) <= Date.now()) a.status = 'ready';
    }
    a.lastError = '';
  };

  const isBusy = a => !!(a && (a.busy || a.status === 'busy' || a.status === 'generating' || a.status === 'running'));
  const isChecking = (a, cMeta = null) => !!(a && !isBusy(a) && (a.checking || a.leaseKind === 'check' || cMeta?.leaseKind === 'check'));
  const isVideoCooldown = a => !!(a && videoCooldownUntil(a) > Date.now());
  const isImageCooldown = a => !!(a && imageCooldownUntil(a) > Date.now());
  const isModeCooldown = (a, mode = msMode) => (mode === 'image' ? isImageCooldown(a) : isVideoCooldown(a));
  const isRegionBlocked = a => !!(a && (a.status === 'region_blocked' || a.quotaReason === 'region_unavailable'));
  const isSignedOutAccount = a => {
    if (!a) return false;
    const iq = a.imageQuota && typeof a.imageQuota === 'object' ? a.imageQuota : null;
    return !!(
      a.status === 'auth_required'
      || a.status === 'captcha_required'
      || iq?.status === 'auth_required'
      || iq?.status === 'captcha_required'
    );
  };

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
    return td;
  }

  function msBucket(a, mode = msMode) {
    if (isBusy(a)) return 'working';
    if (a.enabled === false) return 'off';
    if (isSignedOutAccount(a)) return 'signedOut';
    if (mode === 'video' && isRegionBlocked(a)) return 'unusable';
    if (isModeCooldown(a, mode)) return 'cooldown';
    if (a.status === 'ready' || a.status === 'cooldown' || (mode === 'image' && isRegionBlocked(a))) return 'ready';
    return 'unchecked';
  }

  function fmtRecoverTime(ts) {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return '';
    const d = new Date(n);
    const p = v => String(v).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function videoStatusMeta(a, cMeta = null) {
    if (isBusy(a)) return ['生成中', 'wait'];
    if (isChecking(a, cMeta)) return ['检测中…', 'wait'];
    if (a.enabled === false) return ['已停用', ''];
    if (isRegionBlocked(a)) return ['地区不可用', 'bad'];
    if (isSignedOutAccount(a)) return ['未登录', 'bad'];
    const cdUntil = videoCooldownUntil(a);
    if (cdUntil > Date.now()) {
      const now = Date.now();
      if (a.quotaReason === 'weekly_quota_exhausted') {
        if (a.quotaResetConfidence === 'server_exact' && Number(a.quotaResetAt) > now) {
          return [`周额度用完 · ${fmtRecoverTime(a.quotaResetAt)}`, 'bad'];
        }
        const estAt = Number(a.quotaRecoverEstimatedAt || cdUntil);
        if (a.quotaResetConfidence === 'rolling_7d_local' && estAt > now) {
          return [`周额度用完 · ${fmtRecoverTime(estAt)}`, 'bad'];
        }
        return [`周额度用完 · ${fmtRecoverTime(cdUntil)}`, 'bad'];
      }
      return [`冷却 · ${fmtRecoverTime(cdUntil)}`, 'wait'];
    }
    if (a.status === 'ready' || a.status === 'cooldown') return ['可用', 'ok'];
    return ['未检测', ''];
  }

  function imageStatusMeta(a, cMeta = null) {
    if (isBusy(a)) return ['生成中', 'wait'];
    if (isChecking(a, cMeta)) return ['检测中…', 'wait'];
    if (a.enabled === false) return ['已停用', ''];
    if (isSignedOutAccount(a)) return ['未登录', 'bad'];
    const cdUntil = imageCooldownUntil(a);
    if (cdUntil > Date.now()) {
      const iq = a && a.imageQuota && typeof a.imageQuota === 'object' ? a.imageQuota : null;
      const until = Math.max(Number(iq?.quotaResetAt || 0), cdUntil);
      return [`冷却 · ${fmtRecoverTime(until)}`, 'wait'];
    }
    if (a.status === 'ready' || a.status === 'cooldown' || isRegionBlocked(a)) return ['可用', 'ok'];
    return ['未检测', ''];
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

  async function openMusesWeb(accountId) {
    try {
      try {
        await msSend('openAccount', { id: accountId, accountId });
      } catch (_) {
        await Tk.engine('batch.open', { ids: [accountId], url: MUSES_URL, interval: 0 });
        await new Promise(r => setTimeout(r, 150));
        try { await Tk.engine('account.view', { id: accountId }); } catch (_) {}
      }
      await Tk.refresh();
    } catch (e) {
      toast(e.message || String(e), true);
    }
  }

  function buildContainerMap() {
    const map = new Map();
    for (const c of (Array.isArray(Tk.data?.allContainers) ? Tk.data.allContainers : [])) {
      if (c && c.id) map.set(c.id, c);
    }
    return map;
  }

  async function createMusesAccount() {
    try {
      let snap = await Tk.engine('snapshot');
      let grp = (snap?.groups || []).find(g => String(g.name || '').trim().toLowerCase() === 'muses');
      if (!grp) {
        await Tk.engine('group.create', { name: GROUP_NAME });
        snap = await Tk.engine('snapshot');
        grp = (snap?.groups || []).find(g => String(g.name || '').trim().toLowerCase() === 'muses');
      }
      if (!grp) throw Error('创建 Muses 分组失败');
      const res = await Tk.engine('account.batchCreate', { groupId: grp.id, count: 1, prefix: 'Muses-' });
      const newId = res?.ids?.[0];
      if (newId) {
        try { await Tk.engine('account.linkPlatform', { ids: [newId], platformId: 'muses' }); } catch (_) {}
      }
      await Tk.refresh();
      if (newId) {
        await openMusesWeb(newId);
        toast('已新建 Muse 账号并打开 muse.ai，请手动登录');
      } else {
        toast('已新建 Muse 账号');
      }
    } catch (e) {
      toast(e.message || String(e), true);
    }
  }

  function switchMode(S, nextMode) {
    const m = nextMode === 'image' ? 'image' : 'video';
    if (msMode === m) return;
    msMode = m;
    msFilter = 'all';
    msStatsSig = '';
    msRowCache.clear();
    if (S && typeof S.render === 'function') S.render();
    else renderMuses();
  }

  function renderMuses() {
    const S = Tk.acctShared;
    if (!S || S.getPlatId() !== 'muses') return;

    const isImgMode = msMode === 'image';
    S.setHeader({
      title: 'Muse',
      subTabs: [
        { id: 'video', label: '视频', active: !isImgMode, onClick: () => switchMode(S, 'video') },
        { id: 'image', label: '生图', active: isImgMode, onClick: () => switchMode(S, 'image') }
      ],
      help: isImgMode
        ? 'Muse 生图账号池：与视频共用容器与登录态，生图冷却独立计算；点击「打开」手动登录 muse.ai。'
        : 'Muse 视频账号池：与生图共用容器与登录态，视频冷却独立计算；点击「打开」手动登录 muse.ai。'
    });

    const m = Tk.data.muses || {};
    const cMap = buildContainerMap();
    const hasContainerList = Array.isArray(Tk.data?.allContainers);
    const rawList = Array.isArray(m.accounts)
      ? m.accounts
      : (Array.isArray(Tk.data.musesAccounts) ? Tk.data.musesAccounts : []);
    const filteredMuses = rawList
      .filter(a => {
        if (!a || !a.id) return false;
        if (!hasContainerList) return true;
        const c = cMap.get(a.id);
        return !c || !Array.isArray(c.platforms) || c.platforms.includes('muses');
      });
    const allAccs = S.sortNewestFirst
      ? S.sortNewestFirst(filteredMuses)
      : filteredMuses.sort((a, b) => Tk.natural(a.name || a.label || a.id, b.name || b.label || b.id));
    const linkedIds = allAccs.map(a => a.id);

    const cnt = { all: allAccs.length, enabled: 0, ready: 0, unchecked: 0, working: 0, cooldown: 0, signedOut: 0, unusable: 0, off: 0 };
    for (const a of allAccs) {
      if (a.enabled !== false) cnt.enabled++;
      cnt[msBucket(a, msMode)]++;
    }
    if (msFilter !== 'all' && !cnt[msFilter]) msFilter = 'all';

    const nextStatsSig = `${msMode}|${msFilter}|${cnt.all}|${cnt.ready}|${cnt.unchecked}|${cnt.working}|${cnt.cooldown}|${cnt.signedOut}|${cnt.unusable}|${cnt.off}`;
    const nav = $('acct-stats');
    if (msStatsSig !== nextStatsSig || (nav && !nav.firstChild)) {
      msStatsSig = nextStatsSig;
      if (nav) {
        nav.replaceChildren();
        for (const [k, label] of SUB_TABS) {
          if (k !== 'all' && !cnt[k]) continue;
          nav.append(Tk.btn(`${label} ${cnt[k]}`, () => { msFilter = k; S.render(); }, msFilter === k ? 'on' : ''));
        }
      }
    }

    const accs = allAccs.filter(a => (msFilter === 'all' ? true : msBucket(a, msMode) === msFilter));
    const accsVisible = accs.filter(a => {
      const baseAcct = Tk.data.accounts && Tk.data.accounts[a.id];
      const cMeta = cMap.get(a.id);
      const name = a.name || a.label || baseAcct?.name || cMeta?.name || a.id;
      const mail = a.email || baseAcct?.email || cMeta?.email || '';
      return S.hit(name, mail);
    });
    const { pageItems, isLargePool } = typeof S.paginate === 'function'
      ? S.paginate(`muses:${msMode}`, msFilter, accs, accsVisible, { nav })
      : { pageItems: accs, isLargePool: false };

    const totalEl = $('credit-total');
    if (totalEl) {
      totalEl.textContent = allAccs.length
        ? `已选 ${cnt.enabled} · ${isImgMode ? '生图可用' : '视频可用'} ${cnt.ready}`
        : '';
    }

    const scopeLabel = isImgMode ? '生图' : '视频';
    const msActSig = `${msMode}|${msFilter}|${accsVisible.map(a => a.id).join(',')}|${linkedIds.join(',')}`;
    S.renderActions(msActSig, actWrap => {
      if (msFilter === 'cooldown' && accsVisible.length) {
        const clearAllBtn = Tk.btn('全部解除冷却', async () => {
          const targetIds = accsVisible.map(item => item.id);
          const scope = msMode;
          const rollback = patchMusesAccounts(targetIds, item => clearMusesCooldownFields(item, scope));
          toast(`已解除 ${targetIds.length} 个 Muse 账号${scopeLabel}冷却`);
          S.render();
          try {
            await msSend('clearCooldown', { ids: targetIds, scope });
          } catch (e) {
            rollback();
            S.render();
            toast(e.message || String(e), true);
          }
        }, 'sm', `清除当前列表所有账号的${scopeLabel}冷却状态`);
        actWrap.append(clearAllBtn);
      } else if (msFilter === 'off' && accsVisible.length) {
        const restoreAllBtn = Tk.btn('全部恢复', async () => {
          const targetIds = accsVisible.map(a => a.id);
          const rollback = patchMusesAccounts(targetIds, a => { a.enabled = true; });
          toast(`已恢复 ${targetIds.length} 个 Muse 账号参与轮询`);
          S.render();
          try {
            await msSend('enableAccounts', { ids: targetIds, enabled: true });
          } catch (e) {
            rollback();
            S.render();
            toast(e.message || String(e), true);
          }
        }, 'sm', '恢复当前列表所有未勾选账号参与轮询');
        actWrap.append(restoreAllBtn);
      }
      actWrap.append(
        Tk.btn('＋ 新建账号', createMusesAccount, 'primary sm', '新建 Muse 账号并打开 muse.ai')
      );
      if (typeof S.openLinkContainersDialog === 'function') {
        actWrap.append(Tk.btn('＋ 关联已有容器', () => S.openLinkContainersDialog('muses', { googleOnly: false, linkedIds }), 'sm', '从已有容器关联到 Muse'));
      }
    });

    const table = $('account-table');
    const head = table.tHead;
    const body = table.tBodies[0];
    const tableKind = `muses:${msMode}`;
    if (table.dataset.kind !== tableKind) {
      table.dataset.kind = tableKind;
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
      allCb.id = 'muses-all';
      allCb.title = '全选 / 取消全选参与队列轮询';
      allCb.setAttribute('aria-label', '全选参与 Muse 轮询');
      const chkTh = S.checkTh(allCb, '参与');
      chkTh.style.width = '68px';
      hr.append(chkTh);
      for (const [h, w] of [['账号', 'clamp(230px,30%,360px)'], ['最近使用', '104px'], ['状态', ''], ['操作', '260px']]) {
        const th = el('th', '', h);
        th.scope = 'col';
        if (w) th.style.width = w;
        hr.append(th);
      }
      head.append(hr);
    }

    const allCb = head.querySelector('#muses-all');
    if (allCb) {
      allCb.checked = accsVisible.length > 0 && enabledCount === accsVisible.length;
      allCb.indeterminate = enabledCount > 0 && enabledCount < accsVisible.length;
      allCb.onchange = async () => {
        const nextEn = allCb.checked;
        const targetIds = accsVisible.map(a => a.id);
        const rollback = patchMusesAccounts(targetIds, a => { a.enabled = nextEn; });
        S.render();
        try {
          await msSend('enableAccounts', { ids: targetIds, enabled: nextEn });
        } catch (e) {
          rollback();
          S.render();
          toast(e.message || String(e), true);
        }
      };
    }

    const liveIds = new Set(accs.map(a => a.id));
    for (const id of msRowCache.keys()) if (!liveIds.has(id)) msRowCache.delete(id);
    S.pruneRowCache?.(msRowCache, pageItems, isLargePool, a => a.id);

    if (!accs.length) {
      msRowCache.clear();
      const tr = el('tr', 'acct-empty-row');
      const td = el('td', 'muted');
      td.colSpan = 5;
      td.style.cssText = 'text-align:center;padding:24px';
      if (allAccs.length) {
        td.textContent = '无匹配账号';
      } else {
        const btnRow = el('div', 'row center wrap');
        btnRow.style.cssText = 'justify-content:center;gap:8px;margin-top:10px';
        btnRow.append(Tk.btn('＋ 新建账号', createMusesAccount, 'primary sm'));
        if (typeof S.openLinkContainersDialog === 'function') {
          btnRow.append(Tk.btn('＋ 关联已有容器', () => S.openLinkContainersDialog('muses', { googleOnly: false, linkedIds }), 'sm'));
        }
        td.append(el('div', '', '暂无 Muse 账号'), btnRow);
      }
      tr.append(td);
      body.replaceChildren(tr);
      return;
    }

    if (isLargePool && !pageItems.length) {
      const tr = el('tr', 'acct-search-empty-row');
      const td = el('td', 'muted', '无匹配账号');
      td.colSpan = 5;
      td.style.cssText = 'text-align:center;padding:24px';
      tr.append(td);
      body.replaceChildren(tr);
      return;
    }

    const rows = [];
    for (const a of pageItems) {
      const baseAcct = Tk.data.accounts && Tk.data.accounts[a.id];
      const cMeta = cMap.get(a.id);
      const name = a.name || a.label || baseAcct?.name || cMeta?.name || a.id;
      const email = a.email || baseAcct?.email || cMeta?.email || '';
      const mail = email ? `（${email}）` : '';
      const busy = isBusy(a);
      const checking = isChecking(a, cMeta);
      const [statusText, statusCls] = isImgMode ? imageStatusMeta(a, cMeta) : videoStatusMeta(a, cMeta);
      const recent = fmtRecent(a.lastUsedAt);
      const modeCdUntil = isImgMode ? imageCooldownUntil(a) : videoCooldownUntil(a);
      const modeCooling = modeCdUntil > Date.now();
      const cdRem = modeCooling ? Math.max(1, Math.ceil((modeCdUntil - Date.now()) / 60000)) : 0;
      const iq = a.imageQuota && typeof a.imageQuota === 'object' ? a.imageQuota : null;
      const statusTitle = [
        statusText,
        cdRem ? `${scopeLabel}剩余冷却约 ${cdRem} 分钟` : '',
        isImgMode ? (iq?.quotaReason || '') : (a.lastError || '')
      ].filter(Boolean).join(' · ');

      const sig = [
        msMode, msFilter,
        name, mail, a.enabled !== false ? 1 : 0,
        a.status || '', busy ? 1 : 0, checking ? 1 : 0,
        a.lastUsedAt || 0, modeCdUntil,
        a.quotaReason || '', a.quotaResetConfidence || '', a.quotaResetAt || 0, a.quotaRecoverEstimatedAt || 0,
        iq?.status || '', iq?.cooldownUntil || 0, iq?.quotaReason || '', iq?.quotaResetAt || 0,
        a.lastError || '',
        statusText, statusCls
      ].join('|');

      let hit = msRowCache.get(a.id);
      if (!hit || hit.sig !== sig) {
        const tr = el('tr');

        const td0 = el('td');
        const cb = el('input');
        cb.type = 'checkbox';
        cb.checked = a.enabled !== false;
        cb.title = '勾选后参与 Muse 任务队列轮询';
        cb.setAttribute('aria-label', '参与轮询：' + name);
        cb.onchange = async () => {
          const nextEn = cb.checked;
          const rollback = patchMusesAccounts([a.id], item => { item.enabled = nextEn; });
          toast(nextEn ? `已启用：${name}` : `已停用：${name}`);
          S.render();
          try {
            await msSend('enableAccount', { id: a.id, accountId: a.id, enabled: nextEn });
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

        const recentTd = S.fixCell(el('td', 'muted num', recent));
        recentTd.title = a.lastUsedAt ? new Date(a.lastUsedAt).toLocaleString('zh-CN', { hour12: false }) : '尚未使用';
        tr.append(recentTd);

        const statusTd = S.fixCell(el('td', 'acct-status ' + statusCls, statusText));
        if (msFilter === 'all' && !busy && !checking && modeCooling) {
          statusTd.classList.add('is-jump');
          statusTd.title = '点击切至「冷却中」解除冷却';
          statusTd.onclick = ev => {
            ev.stopPropagation();
            msFilter = 'cooldown';
            S.render();
          };
        } else {
          statusTd.title = statusTitle;
        }
        tr.append(statusTd);

        const openBtn = busy
          ? {
              label: '查看',
              title: '切换到正在运行的标签页',
              onClick: async () => {
                try {
                  await msSend('show', { id: a.id, accountId: a.id });
                } catch (_) {
                  await openMusesWeb(a.id);
                }
              }
            }
          : {
              label: '打开',
              title: '在该账号容器打开 muse.ai 网页',
              onClick: () => openMusesWeb(a.id)
            };

        const checkBtn = {
          label: checking ? '检测中…' : '检测',
          title: '检查该容器的 muse.ai 登录态',
          disabled: busy || checking,
          onClick: async ev => {
            const btn = ev?.currentTarget;
            if (btn) { btn.disabled = true; btn.textContent = '检测中…'; }
            try {
              await msSend('checkAccounts', { ids: [a.id], id: a.id });
              toast(`已检查「${name}」登录状态`);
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
          disabled: busy,
          title: '仅移出当前平台，保留容器与其他平台数据',
          onClick: async () => {
            if (typeof S.unlinkAccount === 'function') return S.unlinkAccount('muses', a.id, name);
            await Tk.engine('account.unlinkPlatform', { ids: [a.id], platformId: 'muses' });
            await Tk.refresh();
          }
        };

        const isSignedOut = isSignedOutAccount(a);

        const disableBtn = {
          label: '停用',
          cls: 'muted',
          disabled: busy || a.enabled === false,
          title: a.enabled === false ? '已停用，可在「已停用」子视图恢复' : '停用该账号并停止参与轮询',
          onClick: async () => {
            const rollback = patchMusesAccounts([a.id], item => { item.enabled = false; });
            toast(`已停用「${name}」`);
            S.render();
            try {
              await msSend('enableAccount', { id: a.id, accountId: a.id, enabled: false });
            } catch (e) {
              rollback();
              S.render();
              toast(e.message || String(e), true);
            }
          }
        };

        const clearCdBtn = {
          label: '解除冷却',
          cls: 'hi',
          title: `清除该账号的${scopeLabel}冷却状态`,
          onClick: async () => {
            const scope = msMode;
            const rollback = patchMusesAccounts([a.id], item => clearMusesCooldownFields(item, scope));
            toast(`已解除「${name}」${scopeLabel}冷却`);
            S.render();
            try {
              await msSend('clearCooldown', { id: a.id, accountId: a.id, scope });
            } catch (e) {
              rollback();
              S.render();
              toast(e.message || String(e), true);
            }
          }
        };

        let primary;
        if (msFilter === 'off') {
          primary = [
            openBtn,
            {
              label: '恢复',
              cls: 'hi',
              title: '恢复该账号可用并参与 Muse 队列轮询',
              onClick: async () => {
                const rollback = patchMusesAccounts([a.id], item => { item.enabled = true; });
                toast(`已恢复「${name}」可用`);
                S.render();
                try {
                  await msSend('enableAccount', { id: a.id, accountId: a.id, enabled: true });
                } catch (e) {
                  rollback();
                  S.render();
                  toast(e.message || String(e), true);
                }
              }
            },
            unlinkBtn
          ];
        } else if (isSignedOut && !busy) {
          primary = [
            {
              label: '手动登录',
              cls: 'hi',
              title: '在该账号容器打开 muse.ai 网页进行手动登录',
              onClick: () => openMusesWeb(a.id)
            },
            checkBtn,
            disableBtn,
            unlinkBtn
          ];
        } else if (msFilter === 'cooldown' || (modeCooling && !busy)) {
          primary = [
            openBtn,
            clearCdBtn,
            checkBtn,
            unlinkBtn
          ];
        } else {
          primary = [
            openBtn,
            checkBtn,
            disableBtn,
            unlinkBtn
          ];
        }

        const opsTd = renderActionCell(S, { primary, menu: [] });
        tr.append(opsTd);

        if (hit && hit.el.parentNode === body) body.replaceChild(tr, hit.el);
        hit = { sig, el: tr, checkbox: cb };
        msRowCache.set(a.id, hit);
      }

      if (hit.checkbox) hit.checkbox.checked = a.enabled !== false;
      if (typeof S.setSearchText === 'function') S.setSearchText(hit.el, name, email, a.id);
      else hit.el.dataset.searchText = [name, email, a.id].filter(Boolean).join(' ').toLowerCase();
      hit.el.hidden = isLargePool ? false : !S.hit(name, mail);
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

  Tk.acctModules = Tk.acctModules || {};
  Tk.acctModules.muses = {
    render: renderMuses,
    setMode: m => switchMode(Tk.acctShared, m),
    getMode: () => msMode,
    onEnter: () => { msFilter = 'all'; msStatsSig = ''; },
    evict: id => msRowCache.delete(id),
    clearCache: () => { msRowCache.clear(); msStatsSig = ''; }
  };
})();
