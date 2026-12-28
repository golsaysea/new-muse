/* 账号池模块 · Colab（支持多选参与队列轮询、实时开机时长与点数、机器启动/查看/停机/地址/笔记本管理） */
(() => {
  'use strict';
  const { $, el, X, toast } = Tk;
  const RATE_G4 = 10 / 3600000; // 按 G4 每小时约 10 点估算
  const RATE_L4 = 2.0 / 3600000; // 按 L4 每小时约 2 点估算
  const GPU_MODES = [
    ['g4_auto_l4', 'G4 优先 (自动 L4)'],
    ['g4_only', '仅 G4'],
    ['l4_only', '仅 L4']
  ];
  const cbSend = async (op, p = {}) => { const r = await browser.runtime.sendMessage({ type: 'bam.colab', op, ...p }); if (!r?.ok) throw Error(r?.error || X.noBackend); return r.data; };
  let cbFilter = 'all', cbStatsSig = '', cbHeadSig = '';
  const cbRowCache = new Map();

  function patchColabAccounts(ids, mutator) {
    const idSet = new Set(ids);
    const list = Array.isArray(Tk.data?.colab?.accounts) ? Tk.data.colab.accounts : [];
    const patches = [];
    for (const a of list) {
      if (!a || !idSet.has(a.id)) continue;
      const snap = { enabled: a.enabled, loginStatus: a.loginStatus };
      mutator(a);
      cbRowCache.delete(a.id);
      patches.push(() => { Object.assign(a, snap); cbRowCache.delete(a.id); });
    }
    return () => { for (let i = patches.length - 1; i >= 0; i--) patches[i](); };
  }

  const clock = ms => {
    const s = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const fmtRun = (startedAt, tier = 'G4') => {
    const ms = Math.max(0, Date.now() - startedAt);
    const rate = tier === 'L4' ? RATE_L4 : RATE_G4;
    return `${clock(ms)} · ${(ms * rate).toFixed(1)} 点`;
  };

  // 按需每秒刷新账号池里正在开机的 Colab 时长与点数估算（页面隐藏、离开或无开机标签时自动停表）
  let cbClockTimer = null;
  function stopCbClockTimer() {
    if (cbClockTimer !== null) {
      clearInterval(cbClockTimer);
      cbClockTimer = null;
    }
  }
  function syncCbClockTimer() {
    const active = typeof document !== 'undefined'
      && !document.hidden
      && Tk.tab === 'accounts'
      && Tk.acctShared?.getPlatId?.() === 'colab'
      && Boolean(document.querySelector('#account-table td[data-cb-start]'));
    if (!active) {
      stopCbClockTimer();
      return;
    }
    if (cbClockTimer === null) {
      cbClockTimer = setInterval(() => {
        if (document.hidden || Tk.tab !== 'accounts' || Tk.acctShared?.getPlatId?.() !== 'colab') {
          stopCbClockTimer();
          return;
        }
        const cells = document.querySelectorAll('#account-table td[data-cb-start]');
        if (!cells.length) {
          stopCbClockTimer();
          return;
        }
        for (const td of cells) {
          td.textContent = fmtRun(Number(td.dataset.cbStart), td.dataset.cbTier || 'G4');
        }
      }, 1000);
      if (typeof cbClockTimer?.unref === 'function') cbClockTimer.unref();
    }
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', syncCbClockTimer);
  }

  const askAddr = async accountId => {
    let url = '';
    if (Tk.form) {
      const res = await Tk.form('填入 ComfyUI 地址', [{ label: 'ComfyUI 地址', type: 'text', placeholder: 'https://xxxx.trycloudflare.com' }], '连接', {
        check: x => (!x[0].trim() ? '请粘贴 ComfyUI 地址' : '')
      });
      url = res ? res[0].trim() : '';
    } else {
      url = (prompt('填入 ComfyUI 地址（https://xxxx.trycloudflare.com）') || '').trim();
    }
    if (!url) return;
    try { await cbSend('setBase', { url, accountId }); toast('已连接'); await Tk.refresh(); } catch (e) { toast(e.message, true); }
  };

  const askNotebook = async accountId => {
    const c = Tk.data.colab || {}, cur = (c.accounts || []).find(a => a.id === accountId)?.notebook || c.settings?.notebook || '';
    let notebook = '';
    if (Tk.form) {
      const res = await Tk.form('设置 Colab 笔记本', [{ label: '笔记本地址或 ID', type: 'text', value: cur, placeholder: 'https://colab.research.google.com/drive/...' }], '保存', {
        check: x => (!x[0].trim() ? '请填写笔记本地址或 ID' : '')
      });
      notebook = res ? res[0].trim() : '';
    } else {
      notebook = (prompt('笔记本地址或 ID', cur) || '').trim();
    }
    if (!notebook) return;
    try { await cbSend('setNotebook', { accountId, notebook }); toast('已保存'); await Tk.refresh(); } catch (e) { toast(e.message, true); }
  };

  async function stopColab(accountId) {
    if (Tk.colabStop) return Tk.colabStop(accountId);
    if (!(await Tk.ask('确定关机？生成中任务会失败，排队任务保留。', '关机', true))) return;
    try { await cbSend(accountId ? 'stopSession' : 'stopAllSessions', { accountId }); toast('已关机'); await Tk.refresh(); } catch (e) { toast(e.message, true); }
  }

  async function openColabWeb(accountId) {
    try {
      await Tk.engine('batch.open', { ids: [accountId], url: 'https://colab.research.google.com/', interval: 0 });
      await new Promise(r => setTimeout(r, 150));
      try { await Tk.engine('account.view', { id: accountId }); } catch (_) {}
    } catch (e) { toast(e.message || String(e), true); }
  }

  async function createColabAccount() {
    try {
      let snap = await Tk.engine('snapshot');
      let grp = (snap?.groups || []).find(g => String(g.name || '').trim().toLowerCase() === 'colab');
      if (!grp) {
        await Tk.engine('group.create', { name: 'Colab' });
        snap = await Tk.engine('snapshot');
        grp = (snap?.groups || []).find(g => String(g.name || '').trim().toLowerCase() === 'colab');
      }
      if (!grp) throw Error('创建 Colab 分组失败');
      const res = await Tk.engine('account.batchCreate', { groupId: grp.id, count: 1, prefix: 'Colab-' });
      const newId = res?.ids?.[0];
      if (newId) {
        try { await Tk.engine('account.linkPlatform', { ids: [newId], platformId: 'colab' }); } catch (_) {}
      }
      await Tk.refresh();
      if (newId) {
        await openColabWeb(newId);
        toast('已新建账号，请登录 Google');
      } else {
        toast('已新建账号');
      }
    } catch (e) { toast(e.message || String(e), true); }
  }

  function cbBucket(a, s) {
    if (s && s.state !== 'stopping') {
      if (s.state === 'error' || s.state === 'recovering') return 'error';
      return 'running';
    }
    if (a.enabled === false) return 'off';
    if (a.loginStatus === 'signedOut') return 'error';
    if (a.loginStatus !== 'ok') return 'unchecked';
    return 'idle';
  }

  function renderCB() {
    const S = Tk.acctShared;
    const c = Tk.data.colab || {}, sessions = c.sessions || [];
    const gpuMode = (c.settings?.gpuMode === 'g4_only' || c.settings?.gpuMode === 'l4_only') ? c.settings.gpuMode : 'g4_auto_l4';
    S.setHeader({ title: 'Colab', help: 'Colab 算力账号池（G4 / L4）' });
    const cMap = new Map();
    const hasContainerList = Array.isArray(Tk.data?.allContainers);
    for (const item of (hasContainerList ? Tk.data.allContainers : [])) {
      if (item && item.id) cMap.set(item.id, item);
    }
    const filteredCb = (c.accounts || []).filter(a => {
      if (!a || !a.id) return false;
      if (!hasContainerList) return true;
      const cMeta = cMap.get(a.id);
      return !cMeta || !Array.isArray(cMeta.platforms) || cMeta.platforms.includes('colab');
    });
    const allAccs = S.sortNewestFirst
      ? S.sortNewestFirst(filteredCb)
      : filteredCb;
    const linkedIds = allAccs.map(a => a.id);
    const sessionOf = id => sessions.find(x => x.accountId === id) || null;

    const cnt = { all: allAccs.length, enabled: 0, running: 0, idle: 0, unchecked: 0, error: 0, off: 0 };
    for (const a of allAccs) {
      const s = sessionOf(a.id);
      if (a.enabled !== false) cnt.enabled++;
      cnt[cbBucket(a, s)]++;
    }
    if (cbFilter !== 'all' && !cnt[cbFilter]) cbFilter = 'all';

    const nextStatsSig = `${cbFilter}|${cnt.all}|${cnt.idle}|${cnt.unchecked}|${cnt.running}|${cnt.error}|${cnt.off}`;
    if (cbStatsSig !== nextStatsSig) {
      cbStatsSig = nextStatsSig;
      const nav = $('acct-stats'); nav.replaceChildren();
      for (const [k, name] of [['all', '全部'], ['idle', '可用'], ['unchecked', '未检测'], ['running', '进行中'], ['error', '出错/异常'], ['off', '已停用']]) {
        if (k !== 'all' && !cnt[k]) continue;
        nav.append(Tk.btn(`${name} ${cnt[k]}`, () => { cbFilter = k; S.render(); }, cbFilter === k ? 'on' : ''));
      }
    }

    const accs = allAccs.filter(a => {
      const s = sessionOf(a.id);
      return cbFilter === 'all' ? true : cbFilter === 'enabled' ? a.enabled !== false : cbBucket(a, s) === cbFilter;
    });
    const accsVisible = accs.filter(a => S.hit(a.name, sessionOf(a.id)?.email));
    const { pageItems, isLargePool } = typeof S.paginate === 'function'
      ? S.paginate('colab', cbFilter, accs, accsVisible, { nav: $('acct-stats') })
      : { pageItems: accs, isLargePool: false };

    const table = $('account-table'), head = table.tHead, body = table.tBodies[0];
    if (table.dataset.kind !== 'cb') {
      table.dataset.kind = 'cb';
      table.style.tableLayout = 'fixed';
      head.replaceChildren();
      cbHeadSig = '';
      body.replaceChildren();
    }
    const enabledCount = accsVisible.filter(a => a.enabled !== false).length;
    if (!head.firstChild) {
      head.replaceChildren();
      const hr = el('tr');
      {
        const allCb = el('input'); allCb.type = 'checkbox'; allCb.id = 'cb-all'; allCb.title = '全选 / 取消全选参与队列轮询'; allCb.setAttribute('aria-label', '全选参与 Colab 轮询');
        const th0 = S.checkTh(allCb, '参与');
        th0.style.width = '68px';
        hr.append(th0);
      }
      for (const [h, w] of [['账号', 'clamp(250px,30%,380px)'], ['时长/点数', '116px'], ['状态', ''], ['操作', '260px']]) {
        const th = el('th', '', h); th.scope = 'col'; if (w) th.style.width = w; hr.append(th);
      }
      head.append(hr);
    }
    {
      const allCb = head.querySelector('#cb-all');
      if (allCb) {
        allCb.checked = accsVisible.length > 0 && enabledCount === accsVisible.length;
        allCb.indeterminate = enabledCount > 0 && enabledCount < accsVisible.length;
        allCb.onchange = async () => {
          const nextEn = allCb.checked;
          const targetIds = accsVisible.map(a => a.id);
          const rollback = patchColabAccounts(targetIds, a => { a.enabled = nextEn; });
          S.render();
          try {
            await cbSend('enableAccounts', { ids: targetIds, enabled: nextEn });
          } catch (e) {
            rollback();
            S.render();
            toast(e.message, true);
          }
        };
      }
    }

    const liveIds = new Set(accs.map(a => a.id));
    for (const id of cbRowCache.keys()) if (!liveIds.has(id)) cbRowCache.delete(id);
    S.pruneRowCache?.(cbRowCache, pageItems, isLargePool, a => a.id);

    if (!accs.length) {
      cbRowCache.clear();
      const tr = el('tr', 'acct-empty-row'), td = el('td', 'muted');
      td.colSpan = 5; td.style.cssText = 'text-align:center;padding:24px';
      if (allAccs.length) {
        td.textContent = '无匹配 Colab 账号';
      } else {
        const btnRow = el('div', 'row center wrap');
        btnRow.style.cssText = 'justify-content:center;gap:8px;margin-top:10px';
        btnRow.append(Tk.btn('＋ 新建账号', createColabAccount, 'primary sm'));
        if (typeof S.openLinkContainersDialog === 'function') {
          btnRow.append(Tk.btn('＋ 关联已有容器', () => S.openLinkContainersDialog('colab', { googleOnly: true, linkedIds }), 'sm'));
        }
        td.append(el('div', '', '暂无 Colab 账号'), btnRow);
      }
      tr.append(td); body.replaceChildren(tr);
    } else if (isLargePool && !pageItems.length) {
      const tr = el('tr', 'acct-search-empty-row');
      const td = el('td', 'muted', '无匹配账号');
      td.colSpan = 5;
      td.style.cssText = 'text-align:center;padding:24px';
      tr.append(td);
      body.replaceChildren(tr);
    } else {
      const rows = [];
      for (const a of pageItems) {
        const s = sessionOf(a.id);
        const baseAcct = Tk.data.accounts && Tk.data.accounts[a.id];
        const mail = s?.email ? `（${s.email}）` : (a.email ? `（${a.email}）` : S.mailOf(baseAcct));
        const tier = s ? (s.gpuTier || s.targetGpu || (s.engine === 'tela_l4' ? 'L4' : 'G4')) : '';
        const gpuBadge = !s ? '' : s.downgradedFromG4 ? '[G4→L4]' : tier === 'L4' ? '[L4·DMAD]' : '[G4]';
        const stBase = a.checking
          ? ['检测中…', 'wait']
          : !s
            ? (a.enabled === false
              ? ['已停用', '']
              : a.loginStatus === 'signedOut'
                ? ['未登录', 'bad']
                : a.loginStatus === 'ok'
                  ? ['已登录 · 未开机', 'ok']
                  : ['未开机', ''])
            : s.state === 'ready'
              ? [s.step || '运行中', 'ok']
              : s.state === 'error'
                ? [s.step || '出错', 'bad']
                : s.state === 'stopping'
                  ? ['正在停机', 'wait']
                  : [s.step || '部署中', 'wait'];
        const st = [gpuBadge ? `${gpuBadge} ${stBase[0]}` : stBase[0], stBase[1]];
        const jumpTarget = cbFilter === 'all'
          ? ((st[1] === 'bad' || s?.state === 'recovering') && cnt.error > 0
            ? 'error'
            : (st[1] === 'wait' && cnt.running > 0 ? 'running' : ''))
          : '';
        const sig = [cbFilter, jumpTarget, a.name, mail, a.enabled !== false ? 1 : 0, a.loginStatus || '', a.checking ? 1 : 0, s?.state || '', s?.step || '', s?.startedAt || 0, tier, s?.downgradedFromG4 ? 1 : 0, st[0], st[1]].join('|');
        let hit = cbRowCache.get(a.id);
        if (!hit || hit.sig !== sig) {
          const tr = el('tr');
          const td0 = el('td'), cb = el('input');
          cb.type = 'checkbox';
          cb.checked = a.enabled !== false;
          cb.title = '参与任务轮询';
          cb.setAttribute('aria-label', '参与轮询：' + (a.name || a.label || a.id));
          cb.onchange = async () => {
            const nextEn = cb.checked;
            const rollback = patchColabAccounts([a.id], item => { item.enabled = nextEn; });
            toast(nextEn ? `已启用：${a.name}` : `已停用：${a.name}`);
            S.render();
            try {
              await cbSend('enableAccount', { id: a.id, enabled: nextEn });
            } catch (e) {
              rollback();
              S.render();
              toast(e.message, true);
            }
          };
          td0.append(cb); tr.append(td0);
          tr.append(S.nameCell(a.name, mail, a.name, v => S.renameAcct(a.id, v)));

          const runTd = el('td', 'muted num', s?.startedAt ? fmtRun(s.startedAt, tier || 'G4') : '—');
          if (s?.startedAt) {
            runTd.dataset.cbStart = String(s.startedAt);
            runTd.dataset.cbTier = tier || 'G4';
          }
          tr.append(runTd);

          const stTd = S.fixCell(el('td', 'acct-status ' + st[1], st[0]));
          if (jumpTarget) {
            stTd.classList.add('is-jump');
            stTd.title = `${st[0]} · 点击切至「${jumpTarget === 'error' ? '出错/异常' : '进行中'}」处理`;
            stTd.onclick = ev => {
              ev.stopPropagation();
              cbFilter = jumpTarget;
              S.render();
            };
          } else {
            stTd.title = st[0];
          }
          tr.append(stTd);

          const checkBtnItem = {
            label: a.checking ? '检测中…' : '检测',
            disabled: !!a.checking,
            title: '静默检测该账号 Google / Colab 登录状态',
            onClick: async ev => {
              const btn = ev?.currentTarget;
              if (btn) { btn.disabled = true; btn.textContent = '检测中…'; }
              toast(`正在检测 ${a.name}…`);
              try {
                const res = await cbSend('checkAccount', { id: a.id, accountId: a.id });
                if (res?.busy) {
                  toast(`${a.name} 正在检测中…`);
                } else if (res?.loggedIn) {
                  toast(`${a.name}：已登录${res.email ? `（${res.email}）` : ''}`);
                } else {
                  toast(`${a.name}：未登录 Google / Colab`, true);
                }
                await Tk.refresh();
              } catch (e) {
                toast(e.message || String(e), true);
              } finally {
                if (btn && !a.checking) { btn.disabled = false; btn.textContent = '检测'; }
              }
            }
          };
          const addrBtnItem = {
            label: '地址',
            title: '填入 ComfyUI 地址',
            onClick: () => askAddr(a.id)
          };
          const unlinkBtnItem = {
            label: '移出',
            danger: true,
            title: '仅移出当前平台，保留容器与其他平台数据',
            onClick: async () => {
              if (typeof S.unlinkAccount === 'function') return S.unlinkAccount('colab', a.id, a.name);
              await Tk.engine('account.unlinkPlatform', { ids: [a.id], platformId: 'colab' });
              await Tk.refresh();
            }
          };
          const rebootBtnItem = {
            label: '重开',
            cls: 'hi',
            title: '重新开启 Colab 运行时',
            onClick: async () => {
              try { await cbSend('startSession', { accountId: a.id }); toast(`正在重新开机：${a.name}`); } catch (e) { toast(e.message, true); }
              await Tk.refresh();
            }
          };
          const enableBtnItem = a.enabled === false
            ? {
                label: '恢复',
                cls: 'hi',
                title: '恢复该账号可用并参与 Colab 队列轮询',
                onClick: async () => {
                  const rollback = patchColabAccounts([a.id], item => { item.enabled = true; });
                  toast(`已恢复：${a.name}`);
                  S.render();
                  try {
                    await cbSend('enableAccount', { id: a.id, enabled: true });
                  } catch (e) {
                    rollback();
                    S.render();
                    toast(e.message, true);
                  }
                }
              }
            : {
                label: '停用',
                cls: 'muted',
                title: '停用该账号并停止参与轮询',
                onClick: async () => {
                  const rollback = patchColabAccounts([a.id], item => { item.enabled = false; });
                  toast(`已停用：${a.name}`);
                  S.render();
                  try {
                    await cbSend('enableAccount', { id: a.id, enabled: false });
                  } catch (e) {
                    rollback();
                    S.render();
                    toast(e.message, true);
                  }
                }
              };

          let primary;
          if (cbFilter === 'off') {
            primary = [
              { label: '打开', title: '打开 Colab 网页', onClick: () => openColabWeb(a.id) },
              enableBtnItem,
              unlinkBtnItem
            ];
          } else if (!s && a.loginStatus === 'signedOut') {
            primary = [
              {
                label: '手动登录',
                cls: 'hi',
                title: '打开 Colab 网页手动登录 Google 账号',
                onClick: () => openColabWeb(a.id)
              },
              checkBtnItem,
              addrBtnItem,
              unlinkBtnItem
            ];
          } else if (cbFilter === 'error') {
            primary = [rebootBtnItem, checkBtnItem, addrBtnItem, unlinkBtnItem];
          } else {
            const firstItem = s
              ? {
                  label: '查看',
                  title: '查看 Colab 运行标签页',
                  onClick: async () => {
                    try { await cbSend('showColab', { accountId: a.id }); } catch (e) { toast(e.message, true); }
                  }
                }
              : {
                  label: '开机',
                  title: '启动该 Colab 账号运行时',
                  onClick: async () => {
                    try { await cbSend('startSession', { accountId: a.id }); toast(`已开始开机：${a.name}`); } catch (e) { toast(e.message, true); }
                    await Tk.refresh();
                  }
                };
            const fourthItem = (s && s.state !== 'stopping')
              ? { label: '关机', danger: true, title: '关闭当前运行时', onClick: () => stopColab(a.id) }
              : enableBtnItem;
            primary = [firstItem, checkBtnItem, addrBtnItem, fourthItem, unlinkBtnItem];
          }
          tr.append(S.actionCell({ primary, menu: [] }));
          if (hit && hit.el.parentNode === body) body.replaceChild(tr, hit.el);
          hit = { sig, el: tr, checkbox: cb };
          cbRowCache.set(a.id, hit);
        }
        if (hit.checkbox) hit.checkbox.checked = a.enabled !== false;
        if (typeof S.setSearchText === 'function') S.setSearchText(hit.el, a.name, s?.email || a.email || '', a.id);
        else hit.el.dataset.searchText = [a.name, s?.email || a.email || '', a.id].filter(Boolean).join(' ').toLowerCase();
        hit.el.hidden = isLargePool ? false : !S.hit(a.name, s?.email);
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

    const on = sessions.filter(x => x.state !== 'stopping').length;
    $('credit-total').textContent = `已选 ${cnt.enabled} · ${on} 台运行`;
    const actSig = JSON.stringify([cbFilter, gpuMode, on, linkedIds, accsVisible.map(a => [a.id, a.enabled !== false, !!a.checking, sessionOf(a.id)?.state || ''])]);
    S.renderActions(actSig, actWrap => {
    {
      const gWrap = el('label', 'cb-gpu-wrap');
      gWrap.style.cssText = 'display:inline-flex;align-items:center;gap:6px;font-size:12px;white-space:nowrap;flex:none;';
      const gLbl = el('span', 'muted', '显卡策略');
      gLbl.style.cssText = 'white-space:nowrap;flex:none;';
      gWrap.append(gLbl);
      const gSel = el('select', 'sm');
      gSel.id = 'cb-gpu-mode';
      gSel.style.cssText = 'width:auto;min-height:28px;height:28px;padding:2px 8px;font-size:12.5px;';
      gSel.setAttribute('aria-label', 'Colab 显卡策略');
      for (const [val, label] of GPU_MODES) gSel.append(Object.assign(el('option', '', label), { value: val }));
      gSel.value = gpuMode;
      gSel.onchange = async () => {
        const nextMode = gSel.value;
        if (!c.settings) c.settings = {};
        const prevMode = c.settings.gpuMode;
        c.settings.gpuMode = nextMode;
        toast('已切换 Colab 显卡策略');
        try {
          await cbSend('setGpuMode', { gpuMode: nextMode });
        } catch (e) {
          c.settings.gpuMode = prevMode;
          gSel.value = prevMode || 'g4_auto_l4';
          toast(e.message, true);
        }
      };
      gWrap.append(gSel);
      actWrap.append(gWrap);
    }
    if (cbFilter === 'all') {
      actWrap.append(Tk.btn('＋ 新建账号', createColabAccount, 'primary sm'));
      if (typeof S.openLinkContainersDialog === 'function') {
        actWrap.append(Tk.btn('＋ 关联已有容器', () => S.openLinkContainersDialog('colab', { googleOnly: true, linkedIds }), 'sm', '从已有 Google 容器关联到 Colab'));
      }
      if (on >= 1) actWrap.append(Tk.btn(on > 1 ? `全部关机 (${on})` : '关机', () => stopColab(''), 'danger sm'));
    } else if (cbFilter === 'idle') {
      const idleEnabled = accsVisible.filter(a => a.enabled !== false && !sessionOf(a.id));
      if (idleEnabled.length >= 1) {
        actWrap.append(Tk.btn(`全部开机 (${idleEnabled.length})`, async () => {
          if (idleEnabled.length > 1 && !(await Tk.ask(`同时开启 ${idleEnabled.length} 个 Colab 账号？`, '全部开机'))) return;
          for (const a of idleEnabled) {
            try { await cbSend('startSession', { accountId: a.id }); } catch (e) { toast(`${a.name}：${e.message}`, true); }
          }
          toast(`已开始开机 ${idleEnabled.length} 个账号`);
          await Tk.refresh();
        }, 'primary sm'));
      }
    } else if (cbFilter === 'running') {
      if (on >= 1) actWrap.append(Tk.btn(on > 1 ? `全部关机 (${on})` : '关机', () => stopColab(''), 'danger sm'));
    } else if (cbFilter === 'error') {
      if (accsVisible.length) {
        actWrap.append(Tk.btn(`全部重开 (${accsVisible.length})`, async () => {
          for (const a of accsVisible) {
            try { await cbSend('startSession', { accountId: a.id }); } catch (e) { toast(`${a.name}：${e.message}`, true); }
          }
          toast(`正在重新开机 ${accsVisible.length} 个异常账号`);
          await Tk.refresh();
        }, 'primary sm'));
      }
      if (on >= 1) actWrap.append(Tk.btn('关机', () => stopColab(''), 'danger sm'));
    } else if (cbFilter === 'off' && accsVisible.length) {
      actWrap.append(
        Tk.btn(`全部恢复 (${accsVisible.length})`, async () => {
          const targetIds = accsVisible.map(a => a.id);
          const rollback = patchColabAccounts(targetIds, item => { item.enabled = true; });
          toast(`已恢复 ${targetIds.length} 个账号`);
          S.render();
          try {
            await cbSend('enableAccounts', { ids: targetIds, enabled: true });
          } catch (e) {
            rollback();
            S.render();
            toast(e.message, true);
          }
        }, 'primary sm'),
        Tk.btn(`清空此分类 (${accsVisible.length})`, () => S.deleteAccounts(accsVisible.map(a => [a.id, (Tk.data.accounts && Tk.data.accounts[a.id]) || a]), true), 'danger sm')
      );
    }
    });
    syncCbClockTimer();
  }

  Tk.acctModules = Tk.acctModules || {};
  Tk.acctModules.colab = {
    render: renderCB,
    onEnter: () => { cbFilter = 'all'; cbStatsSig = ''; syncCbClockTimer(); },
    onLeave: () => { stopCbClockTimer(); },
    evict: id => cbRowCache.delete(id),
    clearCache: () => { cbRowCache.clear(); cbStatsSig = ''; cbHeadSig = ''; stopCbClockTimer(); }
  };
})();
