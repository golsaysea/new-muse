/* 账号池模块 · RunningHub（免费 / 积分双子页独立勾选、今日免费额度与积分刷新） */
(() => {
  'use strict';
  const { $, el, X, toast } = Tk;
  const RH_CONCURRENCY_OPTIONS = [1, 2, 3, 4, 5];
  const normRhConc = v => {
    const n = Number(v);
    if (n >= 5) return 5;
    return RH_CONCURRENCY_OPTIONS.includes(n) ? n : 1;
  };
  const RH_FREE_ON = globalThis.BAM_FEATURES?.runninghubFree !== false;
  const rhCall = async (op, p = {}) => { const r = await browser.runtime.sendMessage({ type: 'bam.rh', op, ...p }); if (!r?.ok) throw Error(r?.error || X.noBackend); return r.data; };
  const rhAcctSub = () => (!RH_FREE_ON ? 'credits' : (Tk.store.get('rhAcctSub', 'free') === 'credits' ? 'credits' : 'free'));
  let rhFilter = 'all', rhTimer = null;
  const rhRows = new Map();
  const rhLoggingIds = new Map();
  let rhNavSig = '', rhActSig = '';
  const rhSavedFree = new Set();
  const rhSavedCredits = new Set();
  let rhStateCache = null;
  let rhDailyCache = null;
  let rhDailyLoaded = false;

  const isRhLogged = r => !!(r && (r.status === 'ok' || r.loggedIn || r.points != null || (r.invite && r.invite.state === 'bound')));
  const isRhNoCredsErr = msg => /未保存密码|没有密码|无凭据|noCreds|KeePass未解锁或无凭据/i.test(String(msg || ''));

  function patchRhRecs(st, ids, mutator) {
    if (!st) return () => {};
    if (!st.accounts || typeof st.accounts !== 'object') st.accounts = {};
    const patches = [];
    for (const id of ids) {
      const had = id in st.accounts;
      const cur = st.accounts[id] || (st.accounts[id] = {});
      const snap = { ...cur };
      mutator(cur, id);
      rhRows.delete(id);
      patches.push(() => {
        if (!had) delete st.accounts[id];
        else st.accounts[id] = snap;
        rhRows.delete(id);
      });
    }
    return () => { for (let i = patches.length - 1; i >= 0; i--) patches[i](); };
  }

  function syncRhSelectedLists(st, channel, ids, want) {
    if (!st || typeof st !== 'object') return () => {};
    const key = channel === 'credits' ? 'selectedAccountsCredits' : 'selectedAccounts';
    const hasKey = channel === 'credits' ? 'hasSelectedCredits' : 'hasSelected';
    const prevList = Array.isArray(st[key]) ? [...st[key]] : null;
    const prevHas = st[hasKey];
    const baseSet = new Set(Array.isArray(st[key]) ? st[key] : [...(channel === 'credits' ? rhSavedCredits : rhSavedFree)]);
    for (const id of ids) {
      if (want) baseSet.add(id);
      else baseSet.delete(id);
    }
    st[hasKey] = true;
    st[key] = [...baseSet];
    return () => {
      st[hasKey] = prevHas;
      if (prevList) st[key] = prevList;
      else delete st[key];
    };
  }

  function hideAcctSubbar() {
    const bar = $('rh-acct-subbar');
    if (bar) bar.hidden = true;
  }

  function renderAcctSubbar(S) {
    if (!RH_FREE_ON) {
      hideAcctSubbar();
      return;
    }
    const tab = $('tab-accounts');
    if (!tab) return;
    let bar = $('rh-acct-subbar');
    if (!bar) {
      bar = el('div', 'card bar');
      bar.id = 'rh-acct-subbar';
      const firstCard = tab.querySelector(':scope > .card.bar');
      if (firstCard && firstCard.nextSibling) tab.insertBefore(bar, firstCard.nextSibling);
      else tab.prepend(bar);
    }
    bar.hidden = false;
    const cur = rhAcctSub();
    if (bar.dataset.sub === cur && bar.firstChild) return;
    bar.dataset.sub = cur;
    bar.replaceChildren();
    const chips = el('div', 'chips');
    chips.append(
      Tk.btn('免费', () => {
        if (rhAcctSub() === 'free') return;
        Tk.store.set('rhAcctSub', 'free');
        rhNavSig = ''; rhActSig = ''; rhRows.clear();
        S.render();
      }, cur === 'free' ? 'on' : ''),
      Tk.btn('积分', () => {
        if (rhAcctSub() === 'credits') return;
        Tk.store.set('rhAcctSub', 'credits');
        rhNavSig = ''; rhActSig = ''; rhRows.clear();
        S.render();
      }, cur === 'credits' ? 'on' : '')
    );
    bar.append(chips);
  }

  browser.runtime.onMessage.addListener((m, sender) => {
    if (sender && sender.tab) return;
    if (m?.event === 'bam.rh.changed' && Tk.acctShared && Tk.acctShared.getPlatId() === 'runninghub') {
      clearTimeout(rhTimer);
      rhTimer = setTimeout(async () => {
        try {
          const fresh = await rhCall('state');
          if (fresh && typeof fresh === 'object') {
            rhStateCache = fresh;
            if (Tk.data && typeof Tk.data === 'object') Tk.data.rh = fresh;
            const now = Date.now();
            for (const [lid, info] of [...rhLoggingIds.entries()]) {
              const cur = fresh.accounts?.[lid] || {};
              const curLogged = isRhLogged(cur);
              const done = cur.status === 'working' || cur.status === 'waiting' || curLogged
                || ((cur.status === 'failed' || cur.status === 'bad') && (now - info.at > 1500));
              if (done || (now - info.at > 120000)) {
                rhLoggingIds.delete(lid);
                rhRows.delete(lid);
              }
            }
          }
        } catch (_) {}
        try {
          rhDailyCache = (await window.BAMFlowDB?.get?.('rhDailyH3Used')) || rhDailyCache || {};
          rhDailyLoaded = true;
        } catch (_) {}
        if (Tk.acctShared && Tk.acctShared.getPlatId() === 'runninghub') Tk.acctShared.render();
      }, 300);
    }
  });

  const rhNextReset = () => Math.floor((Date.now() + 8 * 3600000) / 86400000) * 86400000 - 8 * 3600000 + 86400000;
  const rhBucket = (r, isEnabled, usedToday, isCredits, todayStart) => {
    if (r.status === 'working' || r.status === 'waiting') return 'working';
    if (!isEnabled) return 'off';
    if (r.status === 'bad' || r.status === 'failed') return 'issue';
    const logged = !!(r.status === 'ok' || r.loggedIn || r.points != null || (r.invite && r.invite.state === 'bound'));
    if (!logged) return 'issue';
    if (isCredits) {
      if (r.points != null && Number(r.points) <= 0 && !(Number(r.wallet) > 0) && (r.pointsAt || 0) >= todayStart) return 'noCredits';
      return 'ready';
    }
    return usedToday ? 'noCredits' : 'ready';
  };

  function rhReason(r) {
    const n = String(r.note || '');
    const pre = r.status === 'bad' ? '不能用' : '登录失败';
    if (/手动标记/.test(n)) return '不能用·手动标记';
    if (/密码|密碼/.test(n)) return pre + '·密码错';
    if (/2FA|验证码/.test(n)) return pre + '·2FA错';
    if (/手机|扫码|電話|电话|安全密钥|安全码/.test(n)) return pre + '·要手机验证';
    if (/邮箱/.test(n)) return pre + '·邮箱无效';
    if (/手动登录/.test(n)) return pre + '·需手动登录';
    if (/人机|recaptcha/i.test(n)) return pre + '·人机验证';
    if (/稍后重试/.test(n)) return '登录失败·网站无响应';
    if (/被关闭/.test(n)) return pre + '·网页被关闭';
    if (/signin\/oauth/.test(n)) return pre + '·停在Google选账号';
    if (/challenge\/(\w+)/.test(n)) return pre + '·停在Google验证页';
    if (/已停止/.test(n)) return '已停止';
    if (/超时|长时间/.test(n)) return pre + '·超时';
    if (/API|密钥|code|uc\//i.test(n)) return pre + '·网站出错';
    return pre;
  }

  async function rhLoginRun(ids, { clearFailed = false } = {}) {
    const targetIds = (Array.isArray(ids) ? ids : []).filter(Boolean);
    if (!targetIds.length) return toast('没有需要登录的账号');
    const st = (Tk.data?.rh && typeof Tk.data.rh === 'object') ? Tk.data.rh : rhStateCache;
    const now = Date.now();
    for (const id of targetIds) {
      rhLoggingIds.set(id, { at: now });
      rhRows.delete(id);
    }
    const undoRecs = clearFailed
      ? patchRhRecs(st, targetIds, rec => {
          if (rec.status === 'failed' || rec.status === 'bad') {
            rec.status = '';
            rec.note = '';
          }
        })
      : (() => {});
    Tk.acctShared?.render?.();
    if (Tk.ensureVaultUnlocked && !(await Tk.ensureVaultUnlocked())) {
      for (const id of targetIds) {
        rhLoggingIds.delete(id);
        rhRows.delete(id);
      }
      undoRecs();
      Tk.acctShared?.render?.();
      return;
    }
    try {
      if (clearFailed) {
        for (const id of targetIds) {
          await rhCall('resolved', { id }).catch(() => {});
        }
      }
      await rhCall('login', { ids: targetIds });
      toast(clearFailed ? `已开始重新登录：${targetIds.length} 个账号` : `已开始登录：${targetIds.length} 个账号`);
    } catch (e) {
      for (const id of targetIds) {
        rhLoggingIds.delete(id);
        rhRows.delete(id);
      }
      undoRecs();
      Tk.acctShared?.render?.();
      if (isRhNoCredsErr(e?.message) && targetIds.length === 1) {
        toast('未保存密码，已打开登录页', true);
        await rhCall('open', { id: targetIds[0] }).catch(() => {});
      } else {
        toast(e.message, true);
      }
    }
  }
  async function rhPointsRun(ids, msg) {
    if (!ids.length) return toast('没有可查积分的账号');
    if (Tk.ensureVaultUnlocked && !(await Tk.ensureVaultUnlocked())) return false;
    try {
      await rhCall('points', { ids });
      toast(msg || `已开始刷新积分：${ids.length} 个账号`);
      return true;
    } catch (e) {
      toast(e.message, true);
      return false;
    }
  }
  async function rhCheckLoginAndAuto(id, name, isUnusable) {
    if (Tk.ensureVaultUnlocked && !(await Tk.ensureVaultUnlocked())) return;
    if (isUnusable) await rhCall('mark', { id, value: false }).catch(() => {});
    const started = await rhPointsRun([id], `正在检测「${name}」登录状态…`);
    if (!started) return;
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 800));
      if (Tk.acctShared?.getPlatId?.() !== 'runninghub') return;
      let st2 = null;
      try { st2 = await rhCall('state'); } catch (_) { continue; }
      const cur = st2?.accounts?.[id] || {};
      if (cur.status === 'working' || cur.status === 'waiting') continue;
      if (/已手动停止/.test(String(cur.note || ''))) return;
      const curLogged = !!(cur.status === 'ok' || cur.loggedIn || cur.points != null || (cur.invite && cur.invite.state === 'bound'));
      if (!curLogged && cur.status !== 'bad') {
        await rhLoginRun([id]);
        toast(`「${name}」未登录，已自动触发单号登录`);
      } else if (curLogged) {
        toast(`「${name}」已登录${cur.points != null ? `（积分 ${Math.floor(Number(cur.points))}）` : ''}`);
      }
      return;
    }
  }
  const rhDo = (op, p, done) => async () => { try { await rhCall(op, p); if (done) toast(done); } catch (e) { toast(e.message, true); } };

  function buildContainerMap() {
    const map = new Map();
    for (const c of (Array.isArray(Tk.data?.allContainers) ? Tk.data.allContainers : [])) {
      if (c && c.id) map.set(c.id, c);
    }
    return map;
  }

  async function renderRH(seqArg) {
    const S = Tk.acctShared;
    const seq = seqArg ?? S.getRenderSeq?.();
    hideAcctSubbar();
    S.setHeader({ title: 'RunningHub', help: '仅保留积分通道，勾选参与 RunningHub 积分任务调度。' });
    const sub = rhAcctSub();
    const isCredits = sub === 'credits';
    const channel = isCredits ? 'credits' : 'free';
    let st = (Tk.data?.rh && typeof Tk.data.rh === 'object') ? Tk.data.rh : rhStateCache;
    if (!st) {
      st = { accounts: {}, running: [], waiting: [] };
      try {
        st = await rhCall('state');
        if (st && typeof st === 'object') {
          rhStateCache = st;
          if (Tk.data && typeof Tk.data === 'object') Tk.data.rh = st;
        }
      } catch (e) { toast(e.message, true); }
    } else {
      rhStateCache = st;
    }
    let dailyH3Used = (Tk.data?.rhDailyH3Used && typeof Tk.data.rhDailyH3Used === 'object')
      ? Tk.data.rhDailyH3Used
      : (rhDailyCache || {});
    if (!Tk.data?.rhDailyH3Used && !rhDailyLoaded) {
      rhDailyLoaded = true;
      try {
        dailyH3Used = (await window.BAMFlowDB?.get?.('rhDailyH3Used')) || {};
        rhDailyCache = dailyH3Used;
      } catch (_) {}
    }
    if (S.isStale?.(seq) || S.getPlatId() !== 'runninghub') { hideAcctSubbar(); return; }
    const todayStart = rhNextReset() - 86400000;
    const recs = st.accounts || {}, R = id => recs[id] || {};
    const cMap = buildContainerMap();
    const hasContainerList = Array.isArray(Tk.data?.allContainers);
    let baseEntries;
    if (Array.isArray(Tk.data?.rhAccounts)) {
      baseEntries = Tk.data.rhAccounts
        .filter(a => a && a.id)
        .filter(a => {
          if (!hasContainerList) return true;
          const c = cMap.get(a.id);
          return !c || !Array.isArray(c.platforms) || c.platforms.includes('runninghub');
        })
        .map(a => {
          const c = cMap.get(a.id);
          const fallback = Tk.data.accounts?.[a.id];
          return [a.id, { ...(c || {}), ...a, name: a.name || c?.name || fallback?.name || a.id, email: a.email || c?.email || fallback?.email || '' }];
        });
    } else if (Tk.data?.rhAccounts && typeof Tk.data.rhAccounts === 'object') {
      baseEntries = Object.entries(Tk.data.rhAccounts)
        .filter(([id, a]) => {
          if (!a) return false;
          if (!hasContainerList) return true;
          const c = cMap.get(id);
          return !c || !Array.isArray(c.platforms) || c.platforms.includes('runninghub');
        })
        .map(([id, a]) => {
          const c = cMap.get(id);
          const fallback = Tk.data.accounts?.[id];
          return [id, { ...(c || {}), ...a, id, name: a.name || c?.name || fallback?.name || id, email: a.email || c?.email || fallback?.email || '' }];
        });
    } else if (hasContainerList) {
      baseEntries = Tk.data.allContainers
        .filter(c => c && c.id && (!Array.isArray(c.platforms) || c.platforms.includes('runninghub')))
        .map(c => [c.id, { ...c, name: c.name || c.id, email: c.email || '' }]);
    } else {
      baseEntries = Object.entries(Tk.data.accounts || {});
    }
    const all = S.sortNewestFirst
      ? S.sortNewestFirst(baseEntries, ([id, a]) => ({ id, name: a.name, createdAt: a.createdAt, containerNo: a.containerNo }))
      : baseEntries.sort(([, a], [, b]) => Tk.natural(a.name, b.name));
    const allIdSet = new Set(all.map(([id]) => id));
    const linkedIds = all.map(([id]) => id);

    if (st.hasSelected) {
      rhSavedFree.clear();
      for (const id of (st.selectedAccounts || [])) {
        if (allIdSet.has(id)) rhSavedFree.add(id);
      }
    } else {
      rhSavedFree.clear();
      for (const [id] of all) {
        if (R(id).selected !== false) rhSavedFree.add(id);
      }
      if (all.length > 0) {
        void rhCall('selectAccounts', { ids: [...rhSavedFree], selected: true, channel: 'free' }).catch(() => {});
      }
    }

    if (st.hasSelectedCredits) {
      rhSavedCredits.clear();
      for (const id of (st.selectedAccountsCredits || [])) {
        if (allIdSet.has(id)) rhSavedCredits.add(id);
      }
    } else {
      rhSavedCredits.clear();
      for (const [id] of all) {
        const r = R(id);
        const selCred = r.selectedCredits !== undefined ? r.selectedCredits !== false : rhSavedFree.has(id);
        if (selCred) rhSavedCredits.add(id);
      }
    }

    const activeSaved = isCredits ? rhSavedCredits : rhSavedFree;
    for (const id of [...activeSaved]) if (!all.some(([x]) => x === id)) activeSaved.delete(id);
    const bucketOf = id => rhBucket(R(id), activeSaved.has(id), (dailyH3Used[id] || 0) >= todayStart, isCredits, todayStart);
    const allMatching = all;
    const allVisible = all.filter(([, a]) => S.hit(a.name, a.email));
    const cnt = { all: allMatching.length, ready: 0, working: 0, noCredits: 0, issue: 0, off: 0 };
    for (const [id] of allMatching) cnt[bucketOf(id)]++;
    if (rhFilter !== 'all' && !cnt[rhFilter]) rhFilter = 'all';
    const navSig = JSON.stringify([sub, cnt, rhFilter]);
    if (navSig !== rhNavSig || !$('acct-stats').firstChild) {
      rhNavSig = navSig;
      const nav = $('acct-stats'); nav.replaceChildren();
      for (const [k, name] of [
        ['all', '全部'],
        ['ready', '可用'],
        ['working', '进行中'],
        ['noCredits', '额度用完'],
        ['issue', '异常/未登录'],
        ['off', '已停用']
      ]) {
        if (k !== 'all' && !cnt[k]) continue;
        nav.append(Tk.btn(`${name} ${cnt[k]}`, () => { rhFilter = k; S.render(); }, rhFilter === k ? 'on' : ''));
      }
    }

    const list = allMatching.filter(([id]) => rhFilter === 'all' || bucketOf(id) === rhFilter);
    const listVisible = list.filter(([, a]) => S.hit(a.name, a.email));
    const { pageItems, isLargePool } = typeof S.paginate === 'function'
      ? S.paginate(`runninghub:${sub}`, rhFilter, list, listVisible, { nav: $('acct-stats') })
      : { pageItems: list, isLargePool: false };
    const table = $('account-table'), head = table.tHead, body = table.tBodies[0];
    const sel = true, showConc = isCredits;
    const kind = `rh-${sub}${showConc ? '-conc' : ''}`;
    if (table.dataset.kind !== kind) {
      table.dataset.kind = kind; table.style.tableLayout = 'fixed';
      head.replaceChildren(); const hr = el('tr');
      {
        const allCb = el('input'); allCb.type = 'checkbox'; allCb.id = 'rh-all';
        allCb.title = isCredits ? '全选参与 RunningHub 积分任务调度' : '全选参与 RunningHub 免费任务调度';
        allCb.setAttribute('aria-label', allCb.title);
        const chkTh = S.checkTh(allCb, '参与');
        chkTh.style.width = '68px';
        hr.append(chkTh);
      }
      const cols = showConc
        ? [['账号', 'clamp(230px,27%,340px)'], ['积分', '76px'], ['并发', '76px'], ['状态', ''], ['操作', '300px']]
        : [['账号', 'clamp(250px,30%,380px)'], ['积分', '76px'], ['状态', ''], ['操作', '300px']];
      for (const [h, w] of cols) {
        const th = el('th', '', h);
        th.scope = 'col';
        if (w) th.style.width = w;
        hr.append(th);
      }
      head.append(hr); body.replaceChildren();
    }
    {
      const a = $('rh-all');
      if (a) {
        const selCount = listVisible.filter(([id]) => activeSaved.has(id)).length;
        a.checked = listVisible.length > 0 && selCount === listVisible.length;
        a.indeterminate = selCount > 0 && selCount < listVisible.length;
        a.title = isCredits ? '全选 / 取消全选参与 RunningHub 积分任务调度' : '全选 / 取消全选参与 RunningHub 免费任务调度';
        a.onchange = async () => {
          const willSelect = a.checked;
          const prevSaved = new Set(activeSaved);
          const targetIds = listVisible.map(([id]) => id);
          for (const id of targetIds) {
            if (willSelect) activeSaved.add(id);
            else activeSaved.delete(id);
          }
          const undoList = syncRhSelectedLists(st, channel, targetIds, willSelect);
          const undoRecs = patchRhRecs(st, targetIds, rec => {
            if (isCredits) rec.selectedCredits = willSelect;
            else rec.selected = willSelect;
          });
          S.render();
          try {
            await rhCall('selectAccounts', { ids: targetIds, selected: willSelect, channel });
          } catch (e) {
            activeSaved.clear();
            for (const x of prevSaved) activeSaved.add(x);
            undoRecs();
            undoList();
            S.render();
            toast(e.message, true);
          }
        };
      }
    }

    const keep = new Set(list.map(([id]) => id));
    for (const id of rhRows.keys()) if (!keep.has(id)) rhRows.delete(id);
    S.pruneRowCache?.(rhRows, pageItems, isLargePool, ([id]) => id);
    const f = rhFilter;
    if (!list.length) {
      rhRows.clear();
      const tr = el('tr', 'acct-empty-row');
      const td = el('td', 'muted');
      td.colSpan = showConc ? 6 : 5;
      td.style.cssText = 'text-align:center;padding:24px';
      if (all.length) {
        td.textContent = '无匹配 RunningHub 账号';
      } else {
        const btnRow = el('div', 'row center wrap');
        btnRow.style.cssText = 'justify-content:center;gap:8px;margin-top:10px';
        btnRow.append(Tk.btn(X.acctImportBtn || '＋ 导入账号', S.openImportDialog, 'primary sm'));
        if (typeof S.openLinkContainersDialog === 'function') {
          btnRow.append(Tk.btn('＋ 关联已有容器', () => S.openLinkContainersDialog('runninghub', { googleOnly: false, linkedIds }), 'sm'));
        }
        td.append(el('div', '', '暂无 RunningHub 账号'), btnRow);
      }
      tr.append(td);
      body.replaceChildren(tr);
    } else if (isLargePool && !pageItems.length) {
      const tr = el('tr', 'acct-search-empty-row');
      const td = el('td', 'muted', '无匹配账号');
      td.colSpan = showConc ? 6 : 5;
      td.style.cssText = 'text-align:center;padding:24px';
      tr.append(td);
      body.replaceChildren(tr);
    } else {
      const rows = [];
      for (const [id, a] of pageItems) {
        const r = R(id), conc = normRhConc(r.concurrency), isEnabled = sel && activeSaved.has(id);
        const usedToday = (dailyH3Used[id] || 0) >= todayStart;
        const b = bucketOf(id);
        const logged = isRhLogged(r);
        if (b === 'working' || logged) rhLoggingIds.delete(id);
        const isLogging = b !== 'working' && !logged && rhLoggingIds.has(id);
        const cMeta = cMap.get(id);
        const email = a.email || cMeta?.email || '';
        const sig = JSON.stringify([sub, a.name, email, r.points, r.wallet, r.pointsAt, r.status, r.note, r.tabId != null, f, isEnabled, conc, usedToday, isLogging]);
        let row = rhRows.get(id);
        if (!row || row.sig !== sig) {
          const tr = el('tr');
          if (sel) {
            const cb = el('input'); cb.type = 'checkbox'; cb.checked = isEnabled;
            cb.title = isCredits ? '勾选后参与 RunningHub 积分任务（H3多参考 / H3数字人 / Inf数字人）派发' : '勾选后参与 RunningHub 免费任务（H3原生视频）派发';
            cb.setAttribute('aria-label', '参与轮询：' + (a.name || a.label || id));
            cb.onchange = async () => {
              const want = cb.checked;
              if (want) activeSaved.add(id);
              else activeSaved.delete(id);
              const undoList = syncRhSelectedLists(st, channel, [id], want);
              const undoRecs = patchRhRecs(st, [id], rec => {
                if (isCredits) rec.selectedCredits = want;
                else rec.selected = want;
              });
              S.render();
              try {
                await rhCall('selectAccount', { id, selected: want, channel });
              } catch (e) {
                if (want) activeSaved.delete(id);
                else activeSaved.add(id);
                undoRecs();
                undoList();
                S.render();
                toast(e.message, true);
              }
            };
            const td0 = el('td'); td0.append(cb); tr.append(td0);
          }
          const nameTd = S.nameCell(a.name, S.mailOf({ ...a, email }), a.name, v => S.renameAcct(id, v));
          tr.append(nameTd);
          if (isCredits) {
            const hasPts = r.points != null && Number.isFinite(Number(r.points));
            const ptsText = hasPts ? String(Math.floor(Number(r.points))) : '—';
            const pt = el('td', 'num', ptsText);
            const tipParts = [];
            if (hasPts) tipParts.push(`积分：${Math.floor(Number(r.points))}`);
            if (r.wallet != null && Number(r.wallet) > 0) tipParts.push(`钱包：${Number(r.wallet).toFixed(2)}`);
            if (r.pointsAt) tipParts.push(`更新于 ${Tk.hhmm(r.pointsAt)}`);
            if (tipParts.length) pt.title = tipParts.join(' · ');
            tr.append(pt);
          } else {
            const quotaText = logged ? (usedToday ? '0/1' : '1/1') : '—';
            const pt = el('td', 'num', quotaText);
            pt.title = logged ? (usedToday ? `今日免费额度已用，${Tk.hhmm(rhNextReset())} 刷新` : '今日原生 H3 免费额度可用（1/1）') : '';
            tr.append(pt);
          }
          if (showConc) {
            const tdC = el('td', 'td-select');
            const selEl = el('select');
            selEl.style.cssText = 'width:58px;max-width:100%;height:28px;padding:2px 6px;font-size:12.5px;box-sizing:border-box';
            for (const n of RH_CONCURRENCY_OPTIONS) {
              const opt = el('option', '', String(n));
              opt.value = String(n);
              selEl.append(opt);
            }
            selEl.value = String(conc);
            selEl.title = '设置该账号同时并发任务数（1～5，最高 5）';
            selEl.onchange = async () => {
              const v = Number(selEl.value);
              const undoRecs = patchRhRecs(st, [id], rec => { rec.concurrency = v; });
              toast(`已设置 ${a.name} 并发为 ${v}`);
              S.render();
              try {
                await rhCall('setConcurrency', { id, concurrency: v });
              } catch (e) {
                undoRecs();
                S.render();
                toast(e.message, true);
              }
            };
            tdC.append(selEl);
            tr.append(tdC);
          }
          const isBadOrFailed = r.status === 'bad' || r.status === 'failed';
          const [text, cls] = b === 'working'
            ? [r.status === 'waiting' ? '排队中' : (r.note || '工作中'), r.status === 'waiting' ? 'wait' : 'ok']
            : isLogging
              ? ['登录中…', 'wait']
              : isBadOrFailed
                ? [rhReason(r), 'bad']
                : b === 'off'
                  ? ['已停用', '']
                  : logged
                    ? (isCredits
                      ? (b === 'noCredits' ? ['今日无积分', 'wait'] : ['可用', 'ok'])
                      : (usedToday ? [`今日免费已用·${Tk.hhmm(rhNextReset())} 刷新`, 'wait'] : ['可用', 'ok']))
                    : ['未登录', 'bad'];
          const canJump = f !== 'issue' && b !== 'working' && (cls === 'bad' || cls === 'wait');
          const jumpTarget = b === 'noCredits' ? 'noCredits' : 'issue';
          const stTd = S.fixCell(el('td', 'acct-status ' + cls + (canJump ? ' is-jump' : ''), text));
          if (canJump) {
            stTd.title = (r.note ? `${r.note} · ` : '') + (jumpTarget === 'issue' ? '点击切至「异常/未登录」处理' : '点击切至「额度用完」查看');
            stTd.onclick = () => { rhFilter = jumpTarget; S.render(); };
          } else if (r.note) {
            stTd.title = r.note;
          }
          tr.append(stTd);

          const openBtn = (r.status === 'working' && r.tabId != null)
            ? { label: '查看', onClick: rhDo('show', { id }), title: '切换到正在运行的标签页' }
            : { label: '打开', onClick: rhDo('open', { id }), title: '手动启动该账号容器并打开 RunningHub 网页' };
          const manualLoginBtn = {
            label: '手动登录',
            title: '在该账号容器打开 RunningHub 网页进行手动登录',
            onClick: rhDo('open', { id })
          };
          const checkLoginBtn = {
            label: '检测',
            disabled: b === 'working',
            title: '仅检测这一条 RunningHub 登录状态；若未登录则自动触发单号登录',
            onClick: async () => {
              await rhCheckLoginAndAuto(id, a.name, r.status === 'bad');
            }
          };
          const checkQuotaBtn = {
            label: '查额度',
            disabled: b === 'working' || r.status === 'bad',
            title: r.status === 'bad' ? '该账号已标记不能用，请先恢复可用' : '仅单独检测该账号真实剩余积分（不触发自动登录）',
            onClick: async () => {
              await rhPointsRun([id], `正在单独检测「${a.name}」积分…`);
            }
          };
          const unlinkBtn = {
            label: '移出',
            danger: true,
            title: '仅移出当前平台，保留容器与其他平台数据',
            onClick: async () => {
              if (typeof S.unlinkAccount === 'function') return S.unlinkAccount('runninghub', id, a.name);
              await Tk.engine('account.unlinkPlatform', { ids: [id], platformId: 'runninghub' });
              await Tk.refresh();
            }
          };

          const disableBtn = {
            label: '停用',
            cls: 'muted',
            title: '停用该账号并停止参与轮询',
            onClick: async () => {
              activeSaved.delete(id);
              const undoList = syncRhSelectedLists(st, channel, [id], false);
              const undoRecs = patchRhRecs(st, [id], rec => {
                if (isCredits) rec.selectedCredits = false;
                else rec.selected = false;
              });
              toast(`已停用：${a.name}`);
              S.render();
              try {
                await rhCall('selectAccount', { id, selected: false, channel });
              } catch (e) {
                activeSaved.add(id);
                undoRecs();
                undoList();
                S.render();
                toast(e.message, true);
              }
            }
          };

          let primary = [openBtn];
          if (b !== 'working') {
            if (f === 'off') {
              primary.push(
                {
                  label: '恢复',
                  cls: 'hi',
                  title: '恢复该账号参与 RunningHub 调度',
                  onClick: async () => {
                    activeSaved.add(id);
                    const undoList = syncRhSelectedLists(st, channel, [id], true);
                    const undoRecs = patchRhRecs(st, [id], rec => {
                      if (isCredits) rec.selectedCredits = true;
                      else rec.selected = true;
                    });
                    toast(`${a.name} 已恢复可用`);
                    S.render();
                    try {
                      await rhCall('selectAccount', { id, selected: true, channel });
                    } catch (e) {
                      activeSaved.delete(id);
                      undoRecs();
                      undoList();
                      S.render();
                      toast(e.message, true);
                    }
                  }
                },
                unlinkBtn
              );
            } else if (r.status === 'failed') {
              primary = [
                {
                  label: isLogging ? '登录中…' : '重新登录',
                  cls: 'hi',
                  tone: 'hi',
                  disabled: isLogging,
                  title: '清除失败标记并重新自动登录 RunningHub',
                  onClick: () => rhLoginRun([id], { clearFailed: true })
                },
                manualLoginBtn,
                checkLoginBtn,
                disableBtn,
                unlinkBtn
              ];
            } else if (!logged && r.status !== 'bad') {
              primary = [
                {
                  label: isLogging ? '登录中…' : '自动登录',
                  cls: 'hi',
                  tone: 'hi',
                  disabled: isLogging,
                  title: '自动登录该 RunningHub 账号',
                  onClick: () => rhLoginRun([id])
                },
                manualLoginBtn,
                checkLoginBtn,
                disableBtn,
                unlinkBtn
              ];
            } else if (f === 'issue' && r.status === 'bad') {
              primary.push(
                {
                  label: '恢复',
                  cls: 'hi',
                  title: '恢复该账号异常/未登录标记并重新启用',
                  onClick: async () => {
                    const wasBad = r.status === 'bad';
                    const wasSel = activeSaved.has(id);
                    if (!wasSel) activeSaved.add(id);
                    const undoList = !wasSel ? syncRhSelectedLists(st, channel, [id], true) : (() => {});
                    const undoRecs = patchRhRecs(st, [id], rec => {
                      rec.status = (rec.loggedIn || rec.points != null) ? 'ok' : '';
                      rec.note = '';
                      if (isCredits) rec.selectedCredits = true;
                      else rec.selected = true;
                    });
                    toast(`${a.name} 已恢复可用`);
                    S.render();
                    try {
                      if (wasBad) await rhCall('mark', { id, value: false });
                      else await rhCall('resolved', { id });
                      if (!wasSel) await rhCall('selectAccount', { id, selected: true, channel });
                    } catch (e) {
                      if (!wasSel) activeSaved.delete(id);
                      undoRecs();
                      undoList();
                      S.render();
                      toast(e.message || String(e), true);
                    }
                  }
                },
                checkLoginBtn,
                unlinkBtn
              );
            } else {
              primary.push(
                checkLoginBtn,
                checkQuotaBtn,
                disableBtn,
                unlinkBtn
              );
            }
          } else {
            primary.push(checkLoginBtn, checkQuotaBtn);
          }
          tr.append(S.actionCell({ primary, menu: [] }));
          if (row && row.tr.parentNode === body) body.replaceChild(tr, row.tr);
          row = { tr, sig }; rhRows.set(id, row);
        }
        if (typeof S.setSearchText === 'function') S.setSearchText(row.tr, a.name, email, id);
        else row.tr.dataset.searchText = [a.name, email, id].filter(Boolean).join(' ').toLowerCase();
        row.tr.hidden = isLargePool ? false : !S.hit(a.name, email);
        rows.push(row.tr);
      }
      if (typeof S.mountRows === 'function') {
        S.mountRows(body, rows, showConc ? 6 : 5);
      } else {
        const frag = document.createDocumentFragment();
        for (const tr of rows) frag.append(tr);
        body.replaceChildren(frag);
      }
    }

    const savedIds = allVisible.filter(([id]) => {
      const r = R(id);
      return r.status !== 'bad' && (r.status === 'ok' || r.loggedIn || r.points != null || (r.invite && r.invite.state === 'bound'));
    }).map(([id]) => id);
    const isUsableRh = id => activeSaved.has(id) && bucketOf(id) === 'ready';
    const freeLeft = savedIds.filter(id => isUsableRh(id) && (dailyH3Used[id] || 0) < todayStart).length;
    let totalPoints = 0, totalWallet = 0;
    for (const id of savedIds) {
      if (!isUsableRh(id)) continue;
      const r = R(id);
      if (r.points != null && Number.isFinite(Number(r.points))) totalPoints += Math.floor(Number(r.points));
      if (r.wallet != null && Number.isFinite(Number(r.wallet)) && Number(r.wallet) > 0) totalWallet += Number(r.wallet);
    }
    if (isCredits) {
      const walletPart = totalWallet > 0 ? ` · 钱包 ${totalWallet.toFixed(2)}` : '';
      $('credit-total').textContent = `已选 ${activeSaved.size} · 可用 ${cnt.ready} · ${totalPoints} 积分${walletPart}`;
    } else {
      $('credit-total').textContent = `已选 ${activeSaved.size} · 可用 ${cnt.ready} · 今日免费 ${freeLeft} 条`;
    }
    const busyN = (st.running || []).length + (st.waiting || []).length;
    const issueUnsignedIds = f === 'issue'
      ? listVisible.filter(([id]) => bucketOf(id) !== 'working' && !isRhLogged(R(id)) && R(id).status !== 'bad' && R(id).status !== 'failed').map(([id]) => id)
      : [];
    const issueFailedIds = f === 'issue'
      ? listVisible.filter(([id]) => bucketOf(id) !== 'working' && R(id).status === 'failed').map(([id]) => id)
      : [];
    const issueBadIds = f === 'issue'
      ? listVisible.filter(([id]) => bucketOf(id) !== 'working' && R(id).status === 'bad').map(([id]) => id)
      : [];
    const actSig = JSON.stringify([sub, f, cnt, busyN, listVisible.length, [...activeSaved].sort(), freeLeft, totalPoints, linkedIds, issueUnsignedIds, issueFailedIds, issueBadIds, [...rhLoggingIds.keys()].sort()]);
    S.renderActions(actSig, actWrap => {

    const stopBtn = () => Tk.btn(`登录中 (${busyN}) · 停止`, async () => {
      try {
        await rhCall('stopLogin').catch(() => rhCall('stop'));
        rhLoggingIds.clear();
        rhRows.clear();
        toast('已停止 RunningHub 登录排队');
      } catch (e) {
        toast(e.message || String(e), true);
      }
      await Tk.refresh();
    }, 'danger sm');
    if (f === 'all') {
      actWrap.append(Tk.btn(X.acctImportBtn, S.openImportDialog, 'primary sm'));
      if (typeof S.openLinkContainersDialog === 'function') {
        actWrap.append(Tk.btn('＋ 关联已有容器', () => S.openLinkContainersDialog('runninghub', { googleOnly: false, linkedIds }), 'sm', '从已有容器关联到 RunningHub'));
      }
      if (busyN > 0) actWrap.append(stopBtn());
    } else if (f === 'working') {
      if (busyN > 0) actWrap.append(stopBtn());
    } else if (f === 'issue' && listVisible.length > 0) {
      if (busyN > 0) actWrap.append(stopBtn());
      if (issueBadIds.length > 0) {
        actWrap.append(Tk.btn(`全部恢复 (${issueBadIds.length})`, async () => {
          const toSelect = issueBadIds.filter(id => !activeSaved.has(id));
          for (const id of toSelect) activeSaved.add(id);
          const undoList = toSelect.length ? syncRhSelectedLists(st, channel, toSelect, true) : (() => {});
          const undoRecs = patchRhRecs(st, issueBadIds, rec => {
            rec.status = (rec.loggedIn || rec.points != null) ? 'ok' : '';
            rec.note = '';
            if (isCredits) rec.selectedCredits = true;
            else rec.selected = true;
          });
          toast(`已恢复 ${issueBadIds.length} 个账号`);
          S.render();
          try {
            for (const id of issueBadIds) {
              await rhCall('mark', { id, value: false });
            }
            if (toSelect.length) await rhCall('selectAccounts', { ids: toSelect, selected: true, channel });
          } catch (e) {
            for (const id of toSelect) activeSaved.delete(id);
            undoRecs();
            undoList();
            S.render();
            toast(e.message || String(e), true);
          }
        }, 'primary sm'));
      }
      actWrap.append(Tk.btn(`清空此分类 (${listVisible.length})`, () => S.deleteAccounts(listVisible, true), 'danger sm'));
    } else if (f === 'off' && listVisible.length > 0) {
      const offIds = listVisible.map(([id]) => id);
        actWrap.append(
          Tk.btn(`全部恢复 (${offIds.length})`, async () => {
            const prevSaved = new Set(activeSaved);
            for (const id of offIds) activeSaved.add(id);
            const undoList = syncRhSelectedLists(st, channel, offIds, true);
            const undoRecs = patchRhRecs(st, offIds, rec => {
              if (isCredits) rec.selectedCredits = true;
              else rec.selected = true;
            });
            toast(`已恢复 ${offIds.length} 个账号`);
            S.render();
            try {
              await rhCall('selectAccounts', { ids: offIds, selected: true, channel });
            } catch (e) {
              activeSaved.clear();
              for (const x of prevSaved) activeSaved.add(x);
              undoRecs();
              undoList();
              S.render();
              toast(e.message, true);
            }
          }, 'primary sm'),
          Tk.btn(`清空此分类 (${listVisible.length})`, () => S.deleteAccounts(listVisible, true), 'danger sm')
        );
      }
    });
  }

  Tk.acctModules = Tk.acctModules || {};
  Tk.acctModules.runninghub = {
    render: renderRH,
    onEnter: () => { rhFilter = 'all'; rhNavSig = ''; rhActSig = ''; rhLoggingIds.clear(); },
    evict: id => { rhRows.delete(id); rhLoggingIds.delete(id); rhSavedFree.delete(id); rhSavedCredits.delete(id); },
    clearCache: () => {
      rhRows.clear(); rhLoggingIds.clear(); rhNavSig = ''; rhActSig = '';
      if (Tk.acctShared?.getPlatId?.() !== 'runninghub') hideAcctSubbar();
    }
  };
})();
