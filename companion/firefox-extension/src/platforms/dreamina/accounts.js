/* 账号池模块 · Dreamina（零自动登录、单号并发 1~5 设置、快速建号、单号检测与防风控操作栏） */
(() => {
  'use strict';
  const { $, el, X, toast } = Tk;
  const DM_URL = 'https://dreamina.capcut.com/ai-tool/home';
  const GROUP_NAME = 'Dreamina';

  const dmSend = async (op, p = {}) => {
    const msg = { type: 'bam.dreamina', op, ...p };
    const r = Tk.sendBg ? await Tk.sendBg(msg) : await browser.runtime.sendMessage(msg);
    if (!r?.ok) throw Error(r?.error || X.noBackend);
    return r.data;
  };

  let dmFilter = 'all';
  let dmStatsSig = '';
  let dmTimer = null;
  const dmRowCache = new Map();

  function patchDmAccounts(ids, mutator) {
    const idSet = new Set(ids);
    const list = Array.isArray(Tk.data?.dmAccounts) ? Tk.data.dmAccounts : [];
    const patches = [];
    for (const a of list) {
      if (!a || !idSet.has(a.id)) continue;
      const snap = { enabled: a.enabled, status: a.status, concurrency: a.concurrency, note: a.note, error: a.error };
      mutator(a);
      dmRowCache.delete(a.id);
      patches.push(() => { Object.assign(a, snap); dmRowCache.delete(a.id); });
    }
    return () => { for (let i = patches.length - 1; i >= 0; i--) patches[i](); };
  }

  if (typeof browser !== 'undefined' && browser.runtime?.onMessage?.addListener) {
    browser.runtime.onMessage.addListener((m, sender) => {
      if (sender && sender.tab) return;
      if (m?.event === 'bam.dreamina.changed' && Tk.acctShared?.getPlatId() === 'dreamina') {
        clearTimeout(dmTimer);
        dmTimer = setTimeout(() => { void Tk.refresh(); }, 250);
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
  const isNotLoggedIn = a => !!(a && !isDisabled(a) && a.status === 'not_logged_in' && !isBusy(a) && !isBlocked(a));
  const isNoCredits = a => !!(
    a && !isDisabled(a) && !isBusy(a) && !isBlocked(a) && !isNotLoggedIn(a)
    && (
      a.status === 'exhausted'
      || a.status === 'no_credits'
      || a.status === 'no_quota'
      || (a.totalCredits != null && Number(a.totalCredits) <= 0)
    )
  );
  const isReady = a => !!(
    a && a.enabled !== false && !isBusy(a) && !isBlocked(a) && !isNotLoggedIn(a) && !isNoCredits(a)
    && (a.status === 'ready' || a.status === 'credits_only' || a.loggedIn)
  );
  const isUnverified = a => !!(
    a && a.enabled !== false && !isBusy(a) && !isBlocked(a) && !isNotLoggedIn(a) && !isNoCredits(a) && !isReady(a)
  );
  const isIssue = a => !!(a && !isDisabled(a) && !isBusy(a) && (isBlocked(a) || isNotLoggedIn(a) || isUnverified(a)));

  function matchFilter(a, f) {
    if (f === 'all') return true;
    if (f === 'ready') return isReady(a);
    if (f === 'busy') return isBusy(a);
    if (f === 'no_credits') return isNoCredits(a);
    if (f === 'issue') return isIssue(a);
    if (f === 'off') return a.enabled === false;
    return true;
  }

  async function ensureDmGroup() {
    let snap = await Tk.engine('snapshot');
    let grp = (snap?.groups || []).find(g => String(g.name || '').trim().toLowerCase() === 'dreamina');
    if (!grp) {
      await Tk.engine('group.create', { name: GROUP_NAME });
      snap = await Tk.engine('snapshot');
      grp = (snap?.groups || []).find(g => String(g.name || '').trim().toLowerCase() === 'dreamina');
    }
    if (!grp) throw Error('创建 Dreamina 分组失败');
    return grp;
  }

  async function openDmWeb(accountId) {
    try {
      await dmSend('open', { id: accountId }).catch(async () => {
        await Tk.engine('batch.open', { ids: [accountId], url: DM_URL, interval: 0 });
        await new Promise(r => setTimeout(r, 150));
        await Tk.engine('account.view', { id: accountId }).catch(() => {});
      });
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

  async function createDmAccounts() {
    try {
      const grp = await ensureDmGroup();
      const res = await Tk.engine('account.batchCreate', { groupId: grp.id, count: 1, prefix: 'DM-' });
      const ids = Array.isArray(res?.ids) ? res.ids.filter(Boolean) : [];
      if (ids.length) {
        await Tk.engine('account.linkPlatform', { ids, platformId: 'dreamina' }).catch(() => {});
      }
      await Tk.refresh();
      if (ids.length) {
        await Tk.engine('batch.open', { ids, url: DM_URL, interval: 0 });
        await new Promise(r => setTimeout(r, 150));
        await Tk.engine('account.view', { id: ids[0] }).catch(() => {});
        toast('已新建 Dreamina 账号并打开网页');
      } else {
        toast('已新建 Dreamina 账号');
      }
    } catch (e) {
      toast(e.message || String(e), true);
    }
  }

  function unlimitedMeta(a) {
    if (a?.totalCredits != null && Number(a.totalCredits) > 0) return ['积分模式', 'ok'];
    if (a?.totalCredits != null && Number(a.totalCredits) <= 0) return ['积分不足', 'muted'];
    return ['积分模式', 'muted'];
  }

  function statusMeta(a) {
    if (isBusy(a)) {
      const ac = Number(a.activeCount || 1);
      const cap = Math.max(1, Math.min(5, Number(a.concurrency || 1)));
      return [cap > 1 ? `进行中 ${ac}/${cap}` : '进行中', 'wait'];
    }
    if (a.enabled === false) return ['已停用', ''];
    if (isBlocked(a)) return ['已封禁', 'bad'];
    if (isNotLoggedIn(a)) return ['未登录', 'bad'];
    if (isNoCredits(a)) return ['额度用完', 'muted'];
    if (isReady(a)) return ['可用', 'ok'];
    return ['未检测', 'warn'];
  }

  function renderDreamina() {
    const S = Tk.acctShared;
    if (!S || S.getPlatId() !== 'dreamina') return;

    S.setHeader({ title: 'Dreamina', help: '勾选参与 Dreamina 任务调度，支持实时检测登录状态与权益积分。' });

    const cMap = buildContainerMap();
    const hasContainerList = Array.isArray(Tk.data?.allContainers);
    const rawList = Array.isArray(Tk.data.dmAccounts) ? Tk.data.dmAccounts : [];
    const filteredDm = rawList
      .filter(a => {
        if (!a || !a.id) return false;
        if (!hasContainerList) return true;
        const c = cMap.get(a.id);
        return !c || !Array.isArray(c.platforms) || c.platforms.includes('dreamina');
      });
    const allAccs = S.sortNewestFirst
      ? S.sortNewestFirst(filteredDm)
      : filteredDm.sort((a, b) => Tk.natural(a.name || a.id, b.name || b.id));
    const linkedIds = allAccs.map(a => a.id);

    const cnt = {
      all: allAccs.length,
      ready: 0,
      busy: 0,
      no_credits: 0,
      issue: 0,
      off: 0
    };
    for (const a of allAccs) {
      if (isReady(a)) cnt.ready++;
      if (isBusy(a)) cnt.busy++;
      if (isNoCredits(a)) cnt.no_credits++;
      if (isIssue(a)) cnt.issue++;
      if (a.enabled === false) cnt.off++;
    }
    if (dmFilter !== 'all' && !cnt[dmFilter]) dmFilter = 'all';

    const nextStatsSig = `${dmFilter}|${cnt.all}|${cnt.ready}|${cnt.busy}|${cnt.no_credits}|${cnt.issue}|${cnt.off}`;
    const nav = $('acct-stats');
    if (dmStatsSig !== nextStatsSig || (nav && !nav.firstChild)) {
      dmStatsSig = nextStatsSig;
      if (nav) {
        nav.replaceChildren();
        const filters = [
          ['all', '全部'],
          ['ready', '可用'],
          ['busy', '进行中'],
          ['no_credits', '额度用完'],
          ['issue', '异常/封禁/未登录'],
          ['off', '已停用']
        ];
        for (const [k, label] of filters) {
          if (k !== 'all' && !cnt[k]) continue;
          nav.append(Tk.btn(`${label} ${cnt[k]}`, () => { dmFilter = k; S.render(); }, dmFilter === k ? 'on' : ''));
        }
      }
    }

    const accs = allAccs.filter(a => matchFilter(a, dmFilter));
    const accsVisible = accs.filter(a => {
      const baseAcct = Tk.data.accounts && Tk.data.accounts[a.id];
      const cMeta = cMap.get(a.id);
      const mail = a.email || baseAcct?.email || cMeta?.email || '';
      const screen = a.screenName || '';
      return S.hit(a.name || baseAcct?.name || cMeta?.name || a.id, mail, screen);
    });
    const { pageItems, isLargePool } = typeof S.paginate === 'function'
      ? S.paginate('dreamina', dmFilter, accs, accsVisible, { nav })
      : { pageItems: accs, isLargePool: false };

    const enabledTotal = allAccs.filter(a => a.enabled !== false).length;
    const readyCredits = allAccs.reduce((sum, a) => {
      if (!isReady(a)) return sum;
      const n = Number(a.totalCredits);
      return sum + (Number.isFinite(n) && n > 0 ? n : 0);
    }, 0);
    const totalEl = $('credit-total');
    if (totalEl) {
      totalEl.textContent = allAccs.length
        ? `已选 ${enabledTotal} · 可用 ${cnt.ready} · 剩余额度 ${readyCredits} 积分`
        : '';
    }

    const batchConc = String(Math.max(1, Math.min(5, Number(allAccs[0]?.concurrency || 1))));
    const shownIds = accsVisible.map(a => a.id);
    const dmLoggingCount = allAccs.filter(a => a && (a.loggingIn || a.status === 'logging_in' || a.status === 'loggingIn')).length;
    const dmActSig = `${dmFilter}|${allAccs.length > 0 ? 1 : 0}|${batchConc}|${dmLoggingCount}|${shownIds.join(',')}|${linkedIds.join(',')}`;
    S.renderActions(dmActSig, actWrap => {
      if (allAccs.length > 0) {
        const concWrap = el('label', 'dm-conc-ctrl');
        concWrap.style.cssText = 'display:inline-flex;align-items:center;gap:6px;height:30px;margin:0;white-space:nowrap;font-size:12px;line-height:1';
        const concLbl = el('span', 'muted', '单号并发');
        concLbl.style.cssText = 'line-height:1;display:inline-flex;align-items:center';
        const concSel = el('select', 'sm');
        concSel.id = 'dm-batch-conc';
        concSel.style.cssText = 'height:30px;min-height:30px;padding:0 24px 0 10px;line-height:28px;margin:0;box-sizing:border-box;width:auto;min-width:54px';
        concSel.title = '一键设置全部 Dreamina 账号并发数（1~5）';
        for (const n of [1, 2, 3, 4, 5]) {
          const opt = el('option', '', String(n));
          opt.value = String(n);
          concSel.append(opt);
        }
        concSel.value = batchConc;
        concSel.onchange = async () => {
          const c = Math.max(1, Math.min(5, Number(concSel.value) || 1));
          const allIds = allAccs.map(a => a.id);
          const rollback = patchDmAccounts(allIds, a => { a.concurrency = c; });
          toast(`已将 ${allAccs.length} 个 Dreamina 账号并发设为 ${c}`);
          S.render();
          try {
            await dmSend('setConcurrency', { ids: allIds, concurrency: c });
          } catch (e) {
            rollback();
            S.render();
            toast(e.message || String(e), true);
          }
        };
        concWrap.append(concLbl, concSel);
        actWrap.append(concWrap);
      }

      if (dmFilter === 'issue') {
        const resetIds = accsVisible.filter(a => !isBusy(a)).map(a => a.id);
        if (resetIds.length) {
          actWrap.append(Tk.btn(`全部重置 (${resetIds.length})`, async () => {
            const rollback = patchDmAccounts(resetIds, a => { a.status = 'ready'; a.note = ''; a.error = ''; });
            toast(`已重置 ${resetIds.length} 个账号状态`);
            S.render();
            try {
              await dmSend('resetAccount', { ids: resetIds });
            } catch (e) {
              rollback();
              S.render();
              toast(e.message || String(e), true);
            }
          }, 'primary sm'));
        }
      } else if (dmFilter === 'off') {
        const offIds = accsVisible.filter(a => !isBusy(a)).map(a => a.id);
        if (offIds.length) {
          actWrap.append(Tk.btn(`全部恢复 (${offIds.length})`, async () => {
            const rollback = patchDmAccounts(offIds, a => { a.enabled = true; });
            toast(`已恢复 ${offIds.length} 个账号`);
            S.render();
            try {
              await dmSend('enableAccounts', { ids: offIds, enabled: true });
            } catch (e) {
              rollback();
              S.render();
              toast(e.message || String(e), true);
            }
          }, 'primary sm'));
        }
      }

      const createBtn = Tk.btn('＋ 新建账号', async () => {
        createBtn.disabled = true;
        try {
          await createDmAccounts();
        } finally {
          createBtn.disabled = false;
        }
      }, dmFilter === 'all' ? 'primary sm' : 'sm', '新建 Dreamina 账号并打开网页');
      actWrap.append(createBtn);
      if (typeof S.openLinkContainersDialog === 'function') {
        actWrap.append(Tk.btn('＋ 关联已有容器', () => S.openLinkContainersDialog('dreamina', { googleOnly: false, linkedIds }), 'sm', '从已有容器关联到 Dreamina'));
      }
      if (dmLoggingCount > 0) {
        actWrap.append(Tk.btn(`登录中 (${dmLoggingCount}) · 停止`, async () => {
          try {
            await dmSend('stopLogin');
            dmRowCache.clear();
            toast('已停止 Dreamina 登录排队');
          } catch (e) {
            toast(e.message || String(e), true);
          }
          await Tk.refresh();
        }, 'danger sm'));
      }
    });

    const table = $('account-table');
    const head = table.tHead;
    const body = table.tBodies[0];
    if (table.dataset.kind !== 'dm') {
      table.dataset.kind = 'dm';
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
      allCb.id = 'dm-all';
      allCb.title = '全选 / 取消全选参与队列轮询';
      allCb.setAttribute('aria-label', '全选参与 Dreamina 轮询');
      const chkTh = S.checkTh(allCb, '参与');
      chkTh.style.width = '68px';
      hr.append(chkTh);
      for (const [h, w] of [
        ['账号', 'clamp(230px,27%,340px)'],
        ['积分', '76px'],
        ['并发', '80px'],
        ['状态', ''],
        ['操作', '280px']
      ]) {
        const th = el('th', '', h);
        th.scope = 'col';
        if (w) th.style.width = w;
        hr.append(th);
      }
      head.append(hr);
    }

    const allCb = head.querySelector('#dm-all');
    if (allCb) {
      allCb.checked = accsVisible.length > 0 && enabledCount === accsVisible.length;
      allCb.indeterminate = enabledCount > 0 && enabledCount < accsVisible.length;
      allCb.onchange = async () => {
        const nextEn = allCb.checked;
        const targetIds = accsVisible.map(a => a.id);
        const rollback = patchDmAccounts(targetIds, a => { a.enabled = nextEn; });
        S.render();
        try {
          await dmSend('enableAccounts', { ids: targetIds, enabled: nextEn });
        } catch (e) {
          rollback();
          S.render();
          toast(e.message || String(e), true);
        }
      };
    }

    const liveIds = new Set(accs.map(a => a.id));
    for (const id of dmRowCache.keys()) if (!liveIds.has(id)) dmRowCache.delete(id);
    S.pruneRowCache?.(dmRowCache, pageItems, isLargePool, a => a.id);

    if (!accs.length) {
      dmRowCache.clear();
      const tr = el('tr', 'acct-empty-row');
      const td = el('td', 'muted');
      td.colSpan = 6;
      td.style.cssText = 'text-align:center;padding:24px';
      if (allAccs.length) {
        td.textContent = '无匹配账号';
      } else {
        const btnRow = el('div', 'row center wrap');
        btnRow.style.cssText = 'justify-content:center;gap:8px;margin-top:10px';
        btnRow.append(Tk.btn('＋ 新建账号', () => createDmAccounts(), 'primary sm'));
        if (typeof S.openLinkContainersDialog === 'function') {
          btnRow.append(Tk.btn('＋ 关联已有容器', () => S.openLinkContainersDialog('dreamina', { googleOnly: false, linkedIds }), 'sm'));
        }
        td.append(el('div', '', '暂无 Dreamina 账号'), btnRow);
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

    const rows = [];
    for (const a of pageItems) {
      const baseAcct = Tk.data.accounts && Tk.data.accounts[a.id];
      const cMeta = cMap.get(a.id);
      const name = a.name || baseAcct?.name || cMeta?.name || a.id;
      const email = a.email || baseAcct?.email || cMeta?.email || '';
      const authSig = cMeta?.effectiveAuthType || cMeta?.authType || a.effectiveAuthType || a.authType || '';
      const screenName = a.screenName || '';
      const extraParts = [];
      if (screenName && screenName !== name) extraParts.push(screenName);
      if (email && email !== screenName) extraParts.push(email);
      const extra = extraParts.length ? `（${extraParts.join(' · ')}）` : '';

      const [unlimText, unlimCls] = unlimitedMeta(a);
      const creditText = a.totalCredits != null ? String(a.totalCredits) : '—';
      const [stText, stCls] = statusMeta(a);
      const busy = isBusy(a);

      const concVal = Math.max(1, Math.min(5, Number(a.concurrency || 1)));
      const sig = [
        dmFilter, name, extra, a.enabled !== false ? 1 : 0, concVal,
        a.hasUnlimited === true ? '1' : a.hasUnlimited === false ? '0' : '?',
        creditText, a.status || '', busy ? 1 : 0,
        unlimText, unlimCls, stText, stCls,
        a.vipLevel || '', a.note || '', a.error || ''
      ].join('|');

      let hit = dmRowCache.get(a.id);
      if (!hit || hit.sig !== sig) {
        const tr = el('tr');

        const td0 = el('td');
        const cb = el('input');
        cb.type = 'checkbox';
        cb.checked = a.enabled !== false;
        cb.title = '勾选后参与 Dreamina 队列轮询';
        cb.setAttribute('aria-label', '参与轮询：' + name);
        cb.onchange = async () => {
          const nextEn = cb.checked;
          const rollback = patchDmAccounts([a.id], item => { item.enabled = nextEn; });
          toast(nextEn ? `已启用：${name}` : `已停用：${name}`);
          S.render();
          try {
            await dmSend('enableAccount', { id: a.id, enabled: nextEn });
          } catch (e) {
            rollback();
            S.render();
            toast(e.message || String(e), true);
          }
        };
        td0.append(cb);
        tr.append(td0);

        const nameTd = S.nameCell(name, extra, name, v => S.renameAcct(a.id, v));
        tr.append(nameTd);

        const equityText = a.hasUnlimited === true
          ? (a.totalCredits != null ? `无限 · ${a.totalCredits} 积分` : '无限')
          : (a.totalCredits != null ? `${a.totalCredits} 积分` : '未检测');
        const equityCls = a.hasUnlimited === true ? 'ok' : (a.totalCredits != null ? 'num' : 'muted');
        const equityTd = S.fixCell(el('td', equityCls, equityText));
        equityTd.title = [unlimText, a.vipLevel ? `等级：${a.vipLevel}` : '', a.totalCredits != null ? `当前积分：${a.totalCredits}` : ''].filter(Boolean).join(' · ');
        tr.append(equityTd);

        const concTd = el('td', 'td-select');
        const rowConcSel = el('select', 'sm');
        rowConcSel.style.cssText = 'width:58px;max-width:100%;height:28px;min-height:28px;padding:0 6px;box-sizing:border-box';
        rowConcSel.title = `调整「${name}」单号并发数（1~5）`;
        rowConcSel.setAttribute('aria-label', `单号并发：${name}`);
        for (const n of [1, 2, 3, 4, 5]) {
          const opt = el('option', '', String(n));
          opt.value = String(n);
          rowConcSel.append(opt);
        }
        rowConcSel.value = String(concVal);
        rowConcSel.onchange = async () => {
          const c = Math.max(1, Math.min(5, Number(rowConcSel.value) || 1));
          const rollback = patchDmAccounts([a.id], item => { item.concurrency = c; });
          toast(`已将「${name}」并发设为 ${c}`);
          S.render();
          try {
            await dmSend('setConcurrency', { id: a.id, ids: [a.id], concurrency: c });
          } catch (e) {
            rollback();
            S.render();
            toast(e.message || String(e), true);
          }
        };
        concTd.append(rowConcSel);
        tr.append(concTd);

        const canJump = dmFilter !== 'issue' && !busy && (stCls === 'bad' || stCls === 'warn');
        const stTd = S.fixCell(el('td', 'hf-status-cell'));
        if (canJump) {
          stTd.classList.add('acct-status', 'is-jump');
          stTd.onclick = () => { dmFilter = 'issue'; S.render(); };
        }
        stTd.append(el('span', 'hf-badge ' + stCls, stText));
        const baseStTip = a.note || a.error || stText;
        stTd.title = canJump ? `${baseStTip} · 点击切至「异常/封禁/未登录」处理` : baseStTip;
        tr.append(stTd);

        const openBtn = busy
          ? {
              label: '查看',
              title: '切换到正在运行的标签页',
              onClick: async () => {
                try {
                  await dmSend('show', { id: a.id });
                } catch (_) {
                  await openDmWeb(a.id);
                }
              }
            }
          : {
              label: '打开',
              title: '在该账号容器打开 Dreamina 网页',
              onClick: () => openDmWeb(a.id)
            };
        const checkLoginBtn = {
          label: '检测',
          title: '单号检查 Dreamina 登录状态',
          disabled: busy,
          onClick: async ev => {
            const btn = ev?.currentTarget;
            if (btn) { btn.disabled = true; btn.textContent = '检测中…'; }
            try {
              const res = await dmSend('checkAccount', { id: a.id });
              const acc = res?.account || {};
              toast(acc.loggedIn ? `「${name}」已登录 · 积分 ${acc.totalCredits ?? 0}` : `「${name}」未登录 Dreamina`, !acc.loggedIn);
              await Tk.refresh();
            } catch (e) {
              toast(e.message || String(e), true);
            } finally {
              if (btn) { btn.disabled = false; btn.textContent = '检测'; }
            }
          }
        };
        const checkQuotaBtn = {
          label: '查额度',
          title: '单号实时读取 Dreamina 权益积分',
          disabled: busy,
          onClick: async ev => {
            const btn = ev?.currentTarget;
            if (btn) { btn.disabled = true; btn.textContent = '检测中…'; }
            try {
              const res = await dmSend('checkAccount', { id: a.id });
              const acc = res?.account || {};
              toast(acc.loggedIn ? `「${name}」当前积分：${acc.totalCredits ?? 0}` : `「${name}」未登录，无法读取积分`, !acc.loggedIn);
              await Tk.refresh();
            } catch (e) {
              toast(e.message || String(e), true);
            } finally {
              if (btn) { btn.disabled = false; btn.textContent = '查额度'; }
            }
          }
        };
        const unlinkBtn = {
          label: '移出',
          danger: true,
          title: '仅移出当前平台，保留容器与其他平台数据',
          onClick: async () => {
            if (typeof S.unlinkAccount === 'function') return S.unlinkAccount('dreamina', a.id, name);
            await Tk.engine('account.unlinkPlatform', { ids: [a.id], platformId: 'dreamina' });
            await Tk.refresh();
          }
        };

        const manualLoginBtn = {
          label: '手动登录',
          cls: 'hi',
          title: '在该账号容器打开 Dreamina 网页进行手动登录',
          onClick: () => openDmWeb(a.id)
        };
        const disableBtn = {
          label: '停用',
          cls: 'muted',
          title: '停用该账号并停止参与轮询',
          onClick: async () => {
            const rollback = patchDmAccounts([a.id], item => { item.enabled = false; });
            toast(`已停用「${name}」`);
            S.render();
            try {
              await dmSend('enableAccount', { id: a.id, enabled: false });
            } catch (e) {
              rollback();
              S.render();
              toast(e.message || String(e), true);
            }
          }
        };

        let primary;
        if (!busy) {
          if (dmFilter === 'off') {
            primary = [
              openBtn,
              {
                label: '恢复',
                cls: 'hi',
                title: '恢复该账号可用并参与 Dreamina 队列轮询',
                onClick: async () => {
                  const rollback = patchDmAccounts([a.id], item => { item.enabled = true; });
                  toast(`已恢复「${name}」可用`);
                  S.render();
                  try {
                    await dmSend('enableAccount', { id: a.id, enabled: true });
                  } catch (e) {
                    rollback();
                    S.render();
                    toast(e.message || String(e), true);
                  }
                }
              },
              unlinkBtn
            ];
          } else if (isNotLoggedIn(a) || isUnverified(a)) {
            primary = [manualLoginBtn, checkLoginBtn, disableBtn, unlinkBtn];
          } else if (dmFilter === 'issue') {
            primary = [
              openBtn,
              {
                label: '重置状态',
                cls: 'hi',
                title: '重置该账号异常/封禁/未登录状态',
                onClick: async () => {
                  const rollback = patchDmAccounts([a.id], item => { item.status = 'ready'; item.note = ''; item.error = ''; });
                  toast(`已重置「${name}」状态`);
                  S.render();
                  try {
                    await dmSend('resetAccount', { id: a.id });
                  } catch (e) {
                    rollback();
                    S.render();
                    toast(e.message || String(e), true);
                  }
                }
              },
              checkLoginBtn,
              unlinkBtn
            ];
          } else {
            primary = [
              openBtn,
              checkLoginBtn,
              checkQuotaBtn,
              disableBtn,
              unlinkBtn
            ];
          }
        } else {
          primary = [openBtn, checkLoginBtn, checkQuotaBtn];
        }
        const opsTd = renderActionCell(S, { primary, menu: [] });

        tr.append(opsTd);
        if (hit && hit.el.parentNode === body) body.replaceChild(tr, hit.el);
        hit = { sig, el: tr, checkbox: cb };
        dmRowCache.set(a.id, hit);
      }
      if (hit.checkbox) hit.checkbox.checked = a.enabled !== false;
      const searchMail = email || '';
      if (typeof S.setSearchText === 'function') S.setSearchText(hit.el, name, searchMail, screenName, a.id);
      else hit.el.dataset.searchText = [name, searchMail, screenName, a.id].filter(Boolean).join(' ').toLowerCase();
      hit.el.hidden = isLargePool ? false : !S.hit(name, searchMail, screenName);
      rows.push(hit.el);
    }
    if (typeof S.mountRows === 'function') {
      S.mountRows(body, rows, 6);
    } else if (typeof document.createDocumentFragment === 'function') {
      const frag = document.createDocumentFragment();
      for (const tr of rows) frag.append(tr);
      body.replaceChildren(frag);
    } else {
      body.replaceChildren(...rows);
    }
  }

  Tk.acctModules = Tk.acctModules || {};
  Tk.acctModules.dreamina = {
    render: renderDreamina,
    onEnter: () => { dmFilter = 'all'; dmStatsSig = ''; },
    evict: id => dmRowCache.delete(id),
    clearCache: () => { dmRowCache.clear(); dmStatsSig = ''; }
  };
})();
