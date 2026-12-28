/* 账号池模块 · Higgsfield（Happy Wan：支持分组新建容器去登录、手动已登录激活、实时登录/次数检查、单次用完自动停用与重置） */
(() => {
  'use strict';
  const { $, el, X, toast } = Tk;
  const HF_URL = 'https://higgsfield.ai/zh/ai/video?model=happy-wan';

  const hfSend = async (op, p = {}) => {
    const msg = { type: 'bam.higgsfield', op, ...p };
    const r = Tk.sendBg ? await Tk.sendBg(msg) : await browser.runtime.sendMessage(msg);
    if (!r?.ok) throw Error(r?.error || X.noBackend);
    return r.data;
  };

  let hfFilter = 'all';
  let hfStatsSig = '';
  let hfTimer = null;
  const hfRowCache = new Map();

  function patchHfAccounts(ids, mutator) {
    const idSet = new Set(ids);
    const list = Array.isArray(Tk.data?.hfAccounts) ? Tk.data.hfAccounts : [];
    const patches = [];
    for (const a of list) {
      if (!a || !idSet.has(a.id)) continue;
      const snap = {
        enabled: a.enabled,
        status: a.status,
        exhausted: a.exhausted,
        freeRemaining: a.freeRemaining,
        remaining: a.remaining,
        counter: a.counter,
        note: a.note,
        error: a.error
      };
      mutator(a);
      hfRowCache.delete(a.id);
      patches.push(() => { Object.assign(a, snap); hfRowCache.delete(a.id); });
    }
    return () => { for (let i = patches.length - 1; i >= 0; i--) patches[i](); };
  }

  if (typeof browser !== 'undefined' && browser.runtime?.onMessage?.addListener) {
    browser.runtime.onMessage.addListener((m, sender) => {
      if (sender && sender.tab) return;
      if (m?.event === 'bam.higgsfield.changed' && Tk.acctShared?.getPlatId() === 'higgsfield') {
        clearTimeout(hfTimer);
        hfTimer = setTimeout(() => { void Tk.refresh(); }, 250);
      }
    });
  }

  const isBusy = a => !!(a && (a.busy || a.status === 'busy' || a.status === 'generating' || a.status === 'running'));
  const isDisabled = a => !!(a && !isBusy(a) && a.enabled === false);
  const isBlocked = a => !!(a && !isDisabled(a) && a.status === 'blocked');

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
  const isExhausted = a => !!(a && !isDisabled(a) && !isBlocked(a) && (a.exhausted || a.status === 'exhausted' || a.freeRemaining === 0 || a.remaining === 0));
  const isReady = a => !!(a && a.enabled !== false && a.status === 'ready' && !isExhausted(a) && !isBlocked(a) && !a.busy);
  const isNotLoggedIn = a => !!(a && !isDisabled(a) && a.status === 'not_logged_in' && !isBusy(a) && !isExhausted(a) && !isBlocked(a));
  const isUnverified = a => !!(a && !isBusy(a) && !isExhausted(a) && !isBlocked(a) && !isReady(a) && !isNotLoggedIn(a) && a.enabled !== false);
  const remainingOf = a => {
    if (isExhausted(a)) return 0;
    const raw = a.freeRemaining ?? a.remaining ?? (a.counter != null ? Math.max(0, 1 - Number(a.counter)) : null);
    if (raw == null || !Number.isFinite(Number(raw))) return isReady(a) ? 1 : null;
    return Math.max(0, Math.floor(Number(raw)));
  };

  function matchFilter(a, f) {
    if (f === 'all') return true;
    if (f === 'ready') return isReady(a);
    if (f === 'busy') return isBusy(a);
    if (f === 'exhausted') return isExhausted(a) || isBlocked(a);
    if (f === 'not_logged_in') return isNotLoggedIn(a);
    if (f === 'unverified') return isUnverified(a);
    if (f === 'off') return a.enabled === false;
    return true;
  }

  async function ensureHfGroup() {
    let snap = await Tk.engine('snapshot');
    let grp = (snap?.groups || []).find(g => String(g.name || '').trim().toLowerCase() === 'higgsfield');
    if (!grp) {
      await Tk.engine('group.create', { name: 'Higgsfield' });
      snap = await Tk.engine('snapshot');
      grp = (snap?.groups || []).find(g => String(g.name || '').trim().toLowerCase() === 'higgsfield');
    }
    if (!grp) throw Error('创建 Higgsfield 分组失败');
    return grp;
  }

  async function openHfWeb(accountId) {
    try {
      try {
        await hfSend('open', { id: accountId });
      } catch (_) {
        await Tk.engine('batch.open', { ids: [accountId], url: HF_URL, interval: 0 });
        await new Promise(r => setTimeout(r, 150));
        try { await Tk.engine('account.view', { id: accountId }); } catch (__) {}
      }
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

  async function createHfAccount() {
    try {
      const grp = await ensureHfGroup();
      const res = await Tk.engine('account.batchCreate', { groupId: grp.id, count: 1, prefix: 'HF-' });
      const newId = res?.ids?.[0];
      if (newId) {
        try { await Tk.engine('account.linkPlatform', { ids: [newId], platformId: 'higgsfield' }); } catch (_) {}
      }
      await Tk.refresh();
      if (newId) {
        await Tk.engine('batch.open', { ids: [newId], url: HF_URL, interval: 0 });
        await new Promise(r => setTimeout(r, 150));
        try { await Tk.engine('account.view', { id: newId }); } catch (_) {}
        toast('已新建 Higgsfield 账号并打开 Happy Wan 页面，请手动登录后点击「已登录」');
      } else {
        toast('已新建 Higgsfield 账号');
      }
    } catch (e) {
      toast(e.message || String(e), true);
    }
  }

  async function createHfGroupOnly() {
    try {
      await ensureHfGroup();
      toast('已在左侧栏创建「Higgsfield」分组，也可在左侧容器栏把任意现有容器拖进该分组，原有容器页照常可用');
      await Tk.refresh();
    } catch (e) {
      toast(e.message || String(e), true);
    }
  }

  function statusMeta(a) {
    if (isBusy(a)) return ['生成中', 'wait'];
    if (a.enabled === false) return ['已停用', ''];
    if (isBlocked(a)) return ['已封禁', 'bad'];
    if (isExhausted(a)) return ['已用完', 'muted'];
    if (isReady(a)) return ['可用', 'ok'];
    if (isNotLoggedIn(a)) return ['未登录', 'bad'];
    return ['待确认', 'warn'];
  }

  function quotaText(a) {
    if (isBlocked(a)) return '已封禁 (0)';
    if (isExhausted(a)) return '已用完 (0)';
    const rem = remainingOf(a);
    if (rem != null && isReady(a)) return `剩余 ${rem} 次`;
    if (rem != null && rem > 0) return `剩余 ${rem} 次`;
    return '待检查';
  }

  function renderHF() {
    const S = Tk.acctShared;
    if (!S || S.getPlatId() !== 'higgsfield') return;

    const helpEl = $('acct-help');
    if (helpEl) {
      helpEl.textContent = 'Higgsfield（Happy Wan）不做自动登录：请点击「打开网页」手动登录后点「已登录」或「检查登录」。每个新号免费生成 1 次，用完后自动标为「已用完」并停止轮询。';
    }

    const cMap = buildContainerMap();
    const hasContainerList = Array.isArray(Tk.data?.allContainers);
    const rawList = Array.isArray(Tk.data.hfAccounts) ? Tk.data.hfAccounts : [];
    const filteredHf = rawList
      .filter(a => {
        if (!a || !a.id) return false;
        if (!hasContainerList) return true;
        const c = cMap.get(a.id);
        return !c || !Array.isArray(c.platforms) || c.platforms.includes('higgsfield');
      });
    const allAccs = S.sortNewestFirst
      ? S.sortNewestFirst(filteredHf)
      : filteredHf.sort((a, b) => Tk.natural(a.name || a.id, b.name || b.id));
    const linkedIds = allAccs.map(a => a.id);

    const cnt = {
      all: allAccs.length,
      ready: 0,
      busy: 0,
      exhausted: 0,
      not_logged_in: 0,
      unverified: 0,
      off: 0
    };
    for (const a of allAccs) {
      if (isReady(a)) cnt.ready++;
      if (isBusy(a)) cnt.busy++;
      if (isExhausted(a) || isBlocked(a)) cnt.exhausted++;
      if (isNotLoggedIn(a)) cnt.not_logged_in++;
      if (isUnverified(a)) cnt.unverified++;
      if (a.enabled === false) cnt.off++;
    }
    if (hfFilter !== 'all' && !cnt[hfFilter]) hfFilter = 'all';

    const nextStatsSig = `${hfFilter}|${cnt.all}|${cnt.ready}|${cnt.busy}|${cnt.exhausted}|${cnt.not_logged_in}|${cnt.unverified}|${cnt.off}`;
    if (hfStatsSig !== nextStatsSig) {
      hfStatsSig = nextStatsSig;
      const nav = $('acct-stats');
      if (nav) {
        nav.replaceChildren();
        const filters = [
          ['all', '全部'],
          ['ready', '可用'],
          ['busy', '进行中'],
          ['exhausted', '已用完/封禁'],
          ['not_logged_in', '未登录'],
          ['unverified', '待确认'],
          ['off', '已停用']
        ];
        for (const [k, label] of filters) {
          if (k !== 'all' && !cnt[k]) continue;
          nav.append(Tk.btn(`${label} ${cnt[k]}`, () => { hfFilter = k; S.render(); }, hfFilter === k ? 'on' : ''));
        }
      }
    }

    const accs = allAccs.filter(a => matchFilter(a, hfFilter));
    const accsVisible = accs.filter(a => {
      const baseAcct = Tk.data.accounts && Tk.data.accounts[a.id];
      const cMeta = cMap.get(a.id);
      const mail = a.email || baseAcct?.email || cMeta?.email || '';
      return S.hit(a.name || baseAcct?.name || cMeta?.name || a.id, mail);
    });
    const { pageItems, isLargePool } = typeof S.paginate === 'function'
      ? S.paginate('higgsfield', hfFilter, accs, accsVisible, { nav: $('acct-stats') })
      : { pageItems: accs, isLargePool: false };

    const readyCount = cnt.ready;
    const freeSum = allAccs.reduce((sum, a) => sum + (isReady(a) ? (remainingOf(a) ?? 1) : 0), 0);
    const exhaustedCount = cnt.exhausted;
    const runningSuffix = Tk.data.hfRunning ? ' · 任务执行中' : '';
    const totalEl = $('credit-total');
    if (totalEl) {
      totalEl.textContent = `可用 ${readyCount} 个（剩余额度 ${freeSum} 次） · 已用完 ${exhaustedCount} 个${runningSuffix}`;
    }

    const checkIds = accsVisible.filter(a => !isBusy(a)).map(a => a.id);
    const markIds = accsVisible.filter(a => !isExhausted(a) && !isBlocked(a) && !isBusy(a)).map(a => a.id);
    const resetIds = accsVisible.filter(a => (isExhausted(a) || isBlocked(a)) && !isBusy(a)).map(a => a.id);
    const offIds = accsVisible.filter(a => a.enabled === false).map(a => a.id);
    const hfActSig = JSON.stringify([hfFilter, checkIds, markIds, resetIds, offIds, linkedIds]);
    S.renderActions(hfActSig, actWrap => {
      if (hfFilter === 'off' && offIds.length) {
        actWrap.append(Tk.btn(`全部恢复 (${offIds.length})`, async () => {
          const rollback = patchHfAccounts(offIds, item => { item.enabled = true; });
          toast(`已恢复 ${offIds.length} 个账号`);
          S.render();
          try {
            await hfSend('enableAccounts', { ids: offIds, enabled: true });
          } catch (e) {
            rollback();
            S.render();
            toast(e.message || String(e), true);
          }
        }, 'primary sm'));
        return;
      }
      if (hfFilter === 'exhausted' && resetIds.length) {
        actWrap.append(Tk.btn(`全部重置 (${resetIds.length})`, async () => {
          if (!(await Tk.ask(`确认已在这些容器换登全新账号并重置 ${resetIds.length} 个账号状态？`, '全部重置', true))) return;
          const rollback = patchHfAccounts(resetIds, item => {
            item.exhausted = false;
            item.status = 'unverified';
            item.freeRemaining = 1;
            item.remaining = 1;
            item.counter = 0;
          });
          toast(`已重置 ${resetIds.length} 个账号状态`);
          S.render();
          try {
            await hfSend('resetExhausted', { ids: resetIds });
          } catch (e) {
            rollback();
            S.render();
            toast(e.message || String(e), true);
          }
        }, 'primary sm'));
        return;
      }
      actWrap.append(Tk.btn('＋ 新建账号', createHfAccount, 'primary sm', '在「Higgsfield」分组新建容器并打开 Happy Wan 登录页'));
      if (typeof S.openLinkContainersDialog === 'function') {
        actWrap.append(Tk.btn('＋ 关联已有容器', () => S.openLinkContainersDialog('higgsfield', { googleOnly: false, linkedIds }), 'sm', '从已有容器关联到 Higgsfield'));
      }
      const checkBtn = Tk.btn('批量检测', async () => {
        const ids = accsVisible.filter(a => !isBusy(a)).map(a => a.id);
        if (!ids.length) return toast('当前列表没有可检测的账号', true);
        checkBtn.disabled = true;
        try {
          await hfSend('checkAccounts', { ids });
          toast(`已开始检测 ${ids.length} 个 Higgsfield 账号`);
          await Tk.refresh();
        } catch (e) {
          toast(e.message || String(e), true);
        } finally {
          checkBtn.disabled = false;
        }
      }, 'sm', '批量检测当前列表账号的 Clerk 登录态与 free-gens/v2 次数');
      checkBtn.disabled = !checkIds.length;

      const markBtn = Tk.btn('批量标为已登录', async () => {
        const ids = accsVisible.filter(a => !isExhausted(a) && !isBlocked(a) && !isBusy(a)).map(a => a.id);
        if (!ids.length) return toast('当前列表没有可标为已登录的未用完账号', true);
        const rollback = patchHfAccounts(ids, item => { item.status = 'ready'; item.enabled = true; });
        toast(`已将 ${ids.length} 个账号标为已登录并启用轮询`);
        S.render();
        try {
          await hfSend('markLoggedIn', { ids });
        } catch (e) {
          rollback();
          S.render();
          toast(e.message || String(e), true);
        }
      }, 'sm', '将当前筛选下未用完的账号批量标为已登录并参与轮询');
      markBtn.disabled = !markIds.length;
      actWrap.append(checkBtn, markBtn);
    });

    const table = $('account-table');
    const head = table.tHead;
    const body = table.tBodies[0];
    if (table.dataset.kind !== 'hf') {
      table.dataset.kind = 'hf';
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
      allCb.id = 'hf-all';
      allCb.title = '全选 / 取消全选参与队列轮询';
      allCb.setAttribute('aria-label', '全选参与 Higgsfield 轮询');
      const th0 = typeof S.checkTh === 'function' ? S.checkTh(allCb, '参与') : (() => {
        const th = el('th');
        th.scope = 'col';
        const lbl = el('label', 'th-chk-wrap');
        lbl.append(allCb, el('span', '', '参与'));
        th.append(lbl);
        return th;
      })();
      th0.style.width = '68px';
      hr.append(th0);
      for (const [h, w] of [['账号', 'clamp(250px,30%,380px)'], ['免费次数', '104px'], ['状态', ''], ['操作', '260px']]) {
        const th = el('th', '', h);
        th.scope = 'col';
        if (w) th.style.width = w;
        hr.append(th);
      }
      head.append(hr);
    }

    const allCb = head.querySelector('#hf-all');
    if (allCb) {
      allCb.checked = accsVisible.length > 0 && enabledCount === accsVisible.length;
      allCb.indeterminate = enabledCount > 0 && enabledCount < accsVisible.length;
      allCb.onchange = async () => {
        const nextEn = allCb.checked;
        const targetIds = accsVisible.map(a => a.id);
        const rollback = patchHfAccounts(targetIds, item => { item.enabled = nextEn; });
        S.render();
        try {
          await hfSend('enableAccounts', { ids: targetIds, enabled: nextEn });
        } catch (e) {
          rollback();
          S.render();
          toast(e.message || String(e), true);
        }
      };
    }

    const liveIds = new Set(accs.map(a => a.id));
    for (const id of hfRowCache.keys()) if (!liveIds.has(id)) hfRowCache.delete(id);
    S.pruneRowCache?.(hfRowCache, pageItems, isLargePool, a => a.id);

    if (!accs.length) {
      hfRowCache.clear();
      const tr = el('tr', 'acct-empty-row');
      const td = el('td', 'muted');
      td.colSpan = 5;
      td.style.cssText = 'text-align:center;padding:24px';
      if (allAccs.length) {
        td.textContent = '当前筛选或搜索下没有匹配的 Higgsfield 账号';
      } else {
        const btnRow = el('div', 'row center wrap');
        btnRow.style.cssText = 'justify-content:center;gap:8px;margin-top:10px';
        btnRow.append(Tk.btn('＋ 新建 Higgsfield 账号并去登录', createHfAccount, 'primary sm'));
        if (typeof S.openLinkContainersDialog === 'function') {
          btnRow.append(Tk.btn('＋ 关联已有容器', () => S.openLinkContainersDialog('higgsfield', { googleOnly: false, linkedIds }), 'sm'));
        }
        btnRow.append(Tk.btn('仅创建「Higgsfield」分组', createHfGroupOnly, 'sm'));
        td.append(
          el('div', '', '还没有 Higgsfield 账号：可新建容器并去 Happy Wan 手动登录，或直接关联已有容器。'),
          btnRow
        );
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
      const name = a.name || baseAcct?.name || cMeta?.name || a.id;
      const email = a.email || baseAcct?.email || cMeta?.email || '';
      const mail = email ? `（${email}）` : '';
      const [stText, stCls] = statusMeta(a);
      const qText = quotaText(a);
      const exhausted = isExhausted(a);
      const busy = isBusy(a);
      const jumpTarget = hfFilter === 'all'
        ? (isNotLoggedIn(a) ? 'not_logged_in'
          : isUnverified(a) ? 'unverified'
            : (exhausted || isBlocked(a)) ? 'exhausted'
              : a.enabled === false ? 'off' : '')
        : '';
      const sig = [hfFilter, jumpTarget, name, mail, a.enabled !== false ? 1 : 0, a.status || '', exhausted ? 1 : 0, busy ? 1 : 0, qText, stText, stCls].join('|');

      let hit = hfRowCache.get(a.id);
      if (!hit || hit.sig !== sig) {
        const tr = el('tr');
        const td0 = el('td');
        const cb = el('input');
        cb.type = 'checkbox';
        cb.checked = a.enabled !== false;
        cb.title = '勾选后参与 Higgsfield Happy Wan 队列轮询';
        cb.setAttribute('aria-label', '参与轮询：' + name);
        cb.onchange = async () => {
          const nextEn = cb.checked;
          const rollback = patchHfAccounts([a.id], item => { item.enabled = nextEn; });
          toast(nextEn ? `已启用：${name}` : `已停用：${name}`);
          S.render();
          try {
            await hfSend('enableAccount', { id: a.id, enabled: nextEn });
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

        const qTd = S.fixCell(el('td', 'num hf-quota-cell' + (exhausted ? ' muted' : ''), qText));
        qTd.title = qText;
        tr.append(qTd);

        const stTd = S.fixCell(el('td', 'acct-status ' + stCls));
        const badge = el('span', 'hf-badge ' + stCls, stText);
        stTd.append(badge);
        if (jumpTarget) {
          stTd.classList.add('is-jump');
          stTd.title = `${a.note || a.error || stText} · 点击切至对应子视图处理`;
          stTd.onclick = ev => {
            ev.stopPropagation();
            hfFilter = jumpTarget;
            S.render();
          };
        } else {
          stTd.title = a.note || a.error || stText;
        }
        tr.append(stTd);

        const openBtn = busy
          ? {
              label: '查看',
              title: '切换到正在运行的标签页',
              onClick: async () => {
                try { await hfSend('show', { id: a.id }); } catch (_) { await openHfWeb(a.id); }
              }
            }
          : {
              label: '打开',
              title: '在该账号容器打开 Higgsfield Happy Wan 页面',
              onClick: () => openHfWeb(a.id)
            };
        const checkBtn = {
          label: '检测',
          title: '实时检查 Clerk 会话与 free-gens/v2 剩余次数',
          disabled: busy,
          onClick: async ev => {
            const btn = ev?.currentTarget;
            if (btn) btn.disabled = true;
            try {
              await hfSend('checkAccount', { id: a.id });
              toast(`已检查「${name}」登录状态与免费次数`);
              await Tk.refresh();
            } catch (e) {
              toast(e.message || String(e), true);
            } finally {
              if (btn) btn.disabled = false;
            }
          }
        };
        const markBtn = {
          label: '已登录',
          cls: 'hi',
          title: '人工登录完成后一键激活参与轮询',
          disabled: busy,
          onClick: async () => {
            const rollback = patchHfAccounts([a.id], item => { item.status = 'ready'; item.enabled = true; });
            toast(`已将「${name}」标为已登录并启用轮询`);
            S.render();
            try {
              await hfSend('markLoggedIn', { id: a.id });
            } catch (e) {
              rollback();
              S.render();
              toast(e.message || String(e), true);
            }
          }
        };
        const resetBtn = {
          label: '重置',
          cls: 'hi',
          title: '仅当容器内换登了全新账号时重置免费次数状态',
          disabled: busy,
          onClick: async () => {
            if (!(await Tk.ask('确认已在该容器换登全新账号并重置免费状态？', '重置状态', true))) return;
            const rollback = patchHfAccounts([a.id], item => {
              item.exhausted = false;
              item.status = 'unverified';
              item.freeRemaining = 1;
              item.remaining = 1;
              item.counter = 0;
            });
            toast(`已重置「${name}」状态，请检查登录或人工标为已登录`);
            S.render();
            try {
              await hfSend('resetExhausted', { id: a.id });
            } catch (e) {
              rollback();
              S.render();
              toast(e.message || String(e), true);
            }
          }
        };
        const toggleBtn = a.enabled === false
          ? {
              label: '恢复',
              cls: 'hi',
              title: '恢复该账号可用并参与轮询',
              onClick: async () => {
                const rollback = patchHfAccounts([a.id], item => { item.enabled = true; });
                toast(`已恢复：${name}`);
                S.render();
                try {
                  await hfSend('enableAccount', { id: a.id, enabled: true });
                } catch (e) {
                  rollback();
                  S.render();
                  toast(e.message || String(e), true);
                }
              }
            }
          : {
              label: '停用',
              cls: 'muted',
              title: '停用该账号并停止参与轮询',
              onClick: async () => {
                const rollback = patchHfAccounts([a.id], item => { item.enabled = false; });
                toast(`已停用：${name}`);
                S.render();
                try {
                  await hfSend('enableAccount', { id: a.id, enabled: false });
                } catch (e) {
                  rollback();
                  S.render();
                  toast(e.message || String(e), true);
                }
              }
            };
        const unlinkBtn = {
          label: '移出',
          danger: true,
          title: '仅移出当前平台，保留容器与其他平台数据',
          onClick: async () => {
            if (typeof S.unlinkAccount === 'function') return S.unlinkAccount('higgsfield', a.id, name);
            await Tk.engine('account.unlinkPlatform', { ids: [a.id], platformId: 'higgsfield' });
            await Tk.refresh();
          }
        };

        let primary;
        if (busy) {
          primary = [openBtn, checkBtn];
        } else if (hfFilter === 'off') {
          primary = [openBtn, toggleBtn, unlinkBtn];
        } else if (hfFilter === 'exhausted') {
          primary = [openBtn, resetBtn, checkBtn, unlinkBtn];
        } else if (hfFilter === 'not_logged_in') {
          const goLoginBtn = {
            label: '去登录',
            cls: 'hi',
            title: '在该账号容器打开 Higgsfield Happy Wan 页面进行手动登录',
            onClick: () => openHfWeb(a.id)
          };
          primary = [goLoginBtn, { ...markBtn, cls: '' }, checkBtn, unlinkBtn];
        } else if (hfFilter === 'unverified') {
          primary = [openBtn, markBtn, checkBtn, unlinkBtn];
        } else if (a.enabled === false) {
          primary = [openBtn, toggleBtn, unlinkBtn];
        } else if (exhausted || isBlocked(a) || isReady(a)) {
          primary = [openBtn, checkBtn, toggleBtn, unlinkBtn];
        } else {
          primary = [openBtn, markBtn, checkBtn, toggleBtn, unlinkBtn];
        }

        const opsTd = renderActionCell(S, { primary, menu: [] });

        tr.append(opsTd);
        if (hit && hit.el.parentNode === body) body.replaceChild(tr, hit.el);
        hit = { sig, el: tr, checkbox: cb };
        hfRowCache.set(a.id, hit);
      }
      if (hit.checkbox) hit.checkbox.checked = a.enabled !== false;
      if (typeof S.setSearchText === 'function') S.setSearchText(hit.el, name, email, a.id);
      else hit.el.dataset.searchText = [name, email, a.id].filter(Boolean).join(' ').toLowerCase();
      hit.el.hidden = isLargePool ? false : !S.hit(a.name || baseAcct?.name || cMeta?.name || a.id, email);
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
  Tk.acctModules.higgsfield = {
    render: renderHF,
    onEnter: () => { hfFilter = 'all'; hfStatsSig = ''; },
    evict: id => hfRowCache.delete(id),
    clearCache: () => { hfRowCache.clear(); hfStatsSig = ''; }
  };
})();
