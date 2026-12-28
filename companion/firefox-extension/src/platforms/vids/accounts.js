/* 账号池模块 · Google Vids（服务器实时秒数配额 默认250秒/月 + 1秒极速RPC检测 + Google 三级免密优先自动登录） */
(() => {
  'use strict';
  const { $, el, X, toast } = Tk;
  const VIDS_URL = 'https://docs.google.com/videos';
  const DEFAULT_LIMIT_SECONDS = 250;
  const MIN_VIDEO_SECONDS = 3;

  const vidsCall = async (op, p = {}) => {
    const msg = { type: 'bam.vids', op, ...p };
    const r = Tk.sendBg ? await Tk.sendBg(msg) : await browser.runtime.sendMessage(msg);
    if (!r?.ok) throw Error(r?.error || X.noBackend);
    return r.data;
  };

  let filter = 'all';
  let navSig = '';
  const rowCache = new Map();
  const vidsLoggingIn = new Map();

  function isPendingVidsLogin(id, a) {
    const t0 = vidsLoggingIn.get(id);
    if (!t0) return false;
    if (a?.state === 'unusable' || a?.status === 'bad') {
      vidsLoggingIn.delete(id);
      return false;
    }
    if (!a?.busy && Date.now() - t0 > 60000) {
      vidsLoggingIn.delete(id);
      return false;
    }
    return true;
  }

  function isLoginFailedRow(a) {
    return a?.flowStatus === 'loginFailed'
      || a?.status === 'loginFailed'
      || /登录失败|自动登录未完成|自动登录异常|人机|超时/.test(String(a?.note || a?.error || ''));
  }

  function patchVidsAccounts(ids, mutator) {
    const idSet = new Set(ids);
    const list = Array.isArray(Tk.data?.vidsAccounts) ? Tk.data.vidsAccounts : [];
    const patches = [];
    for (const a of list) {
      if (!a || !idSet.has(a.id)) continue;
      const snap = {
        enabled: a.enabled,
        state: a.state,
        status: a.status,
        quotaExhausted: a.quotaExhausted,
        usedSeconds: a.usedSeconds,
        remainingSeconds: a.remainingSeconds
      };
      mutator(a);
      rowCache.delete(a.id);
      patches.push(() => { Object.assign(a, snap); rowCache.delete(a.id); });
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

  const limitSecOf = a => {
    const n = Number(a?.limitSeconds);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_LIMIT_SECONDS;
  };
  const remainingSecOf = a => {
    if (a?.remainingSeconds === null || a?.remainingSeconds === undefined || a?.remainingSeconds === '') return null;
    const n = Number(a.remainingSeconds);
    return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : null;
  };
  const usedSecOf = a => {
    const n = Number(a?.usedSeconds);
    if (Number.isFinite(n) && n >= 0) return Math.floor(n);
    const rem = remainingSecOf(a);
    if (rem !== null) return Math.max(0, limitSecOf(a) - rem);
    return 0;
  };
  const isQuotaExhausted = a => {
    if (a?.quotaExhausted === true || a?.state === 'quota') return true;
    const rem = remainingSecOf(a);
    return rem !== null && rem < MIN_VIDEO_SECONDS;
  };
  function formatResetDate(resetAt) {
    const ts = Number(resetAt);
    if (!Number.isFinite(ts) || ts <= 0) return '';
    const ms = ts < 1e12 ? ts * 1000 : ts;
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function bucket(a) {
    if (isPendingVidsLogin(a.id, a)) return isLoginFailedRow(a) ? 'loginFailed' : 'signedOut';
    if (a.busy) return 'working';
    if (a.enabled === false) return 'off';
    if (a.state === 'unusable' || a.status === 'bad') return 'unusable';
    if (a.state === 'signedOut' || a.signedIn === false || ['signedOut', 'loginFailed'].includes(a.flowStatus)) {
      return isLoginFailedRow(a) ? 'loginFailed' : 'signedOut';
    }
    if (isQuotaExhausted(a)) return 'quota';
    const isVerifiedReady = a.state === 'ready' || a.status === 'ok' || a.status === 'ready' || a.signedIn === true;
    if (!isVerifiedReady) return 'unchecked';
    return 'ready';
  }

  function statusText(a) {
    if (isPendingVidsLogin(a.id, a)) return ['登录中…', 'ok'];
    if (a.busy) return ['进行中', 'ok'];
    if (a.enabled === false) return ['已停用', ''];
    if (a.state === 'unusable' || a.status === 'bad') return ['不能用', 'bad'];
    if (a.state === 'signedOut' || a.signedIn === false || ['signedOut', 'loginFailed'].includes(a.flowStatus)) {
      return [isLoginFailedRow(a) ? '登录失败' : '未登录', 'bad'];
    }
    if (isQuotaExhausted(a)) return ['额度用完', 'wait'];
    const isVerifiedReady = a.state === 'ready' || a.status === 'ok' || a.status === 'ready' || a.signedIn === true;
    if (!isVerifiedReady) return ['未检测', ''];
    return ['可用', 'ok'];
  }

  async function openVidsWeb(accountId) {
    try {
      await vidsCall('open', { id: accountId, url: VIDS_URL }).catch(async () => {
        await Tk.engine('batch.open', { ids: [accountId], url: VIDS_URL, interval: 0 });
        await new Promise(r => setTimeout(r, 150));
        await Tk.engine('account.view', { id: accountId }).catch(() => {});
      });
    } catch (e) {
      toast(e.message || String(e), true);
    }
  }

  async function setEnabledBatch(ids, enabled) {
    try {
      await vidsCall('enableAccounts', { ids, enabled });
    } catch (_) {
      for (const id of ids) {
        await vidsCall('toggle', { id, enabled });
      }
    }
  }

  async function triggerVidsLogin(S, targets, cMap, flowAccts, { isRelogin = false } = {}) {
    const list = targets.filter(a => a && !a.busy && !isPendingVidsLogin(a.id, a));
    if (!list.length) return;
    const autoTargets = [];
    const noCredTargets = [];
    for (const a of list) {
      const baseAcct = flowAccts[a.id];
      const c = cMap.get(a.id);
      const hasCreds = !!(a.hasCreds || baseAcct?.hasCreds || (baseAcct?.email && baseAcct?.password));
      const hasCookie = !!(c?.hasGoogleCookie || baseAcct?.hasGoogleCookie);
      if (hasCreds || hasCookie) autoTargets.push({ acct: a, hasCreds });
      else noCredTargets.push(a);
    }

    if (list.length === 1 && !autoTargets.length) {
      const a = list[0];
      toast(`「${a.name}」未保存密码，已打开登录页`);
      await openVidsWeb(a.id);
      return;
    }

    if (autoTargets.length) {
      const autoIds = autoTargets.map(x => x.acct.id);
      const rollback = patchVidsAccounts(autoIds, item => {
        item.error = '';
        item.note = '正在自动登录…';
      });
      for (const id of autoIds) {
        vidsLoggingIn.set(id, Date.now());
        rowCache.delete(id);
      }
      S.render();

      if (autoTargets.some(x => x.hasCreds) && Tk.ensureVaultUnlocked && !(await Tk.ensureVaultUnlocked())) {
        for (const id of autoIds) {
          vidsLoggingIn.delete(id);
          rowCache.delete(id);
        }
        rollback();
        S.render();
        return;
      }

      try {
        const res = await vidsCall('loginAccounts', { ids: autoIds });
        const results = Array.isArray(res?.results) ? res.results : [];
        if (autoIds.length === 1) {
          const a = autoTargets[0].acct;
          const first = results[0];
          if (first && first.needCreds) {
            toast(`「${a.name}」未保存密码，已打开登录页`);
            await openVidsWeb(a.id);
          } else if (first && !first.ok) {
            toast(`「${a.name}」${first.error || '登录未完成'}`, true);
          } else if (first && first.ok) {
            toast(`「${a.name}」已登录${first.remainingSeconds != null ? `，剩余 ${first.remainingSeconds} 秒` : ''}`);
          } else {
            toast(`「${a.name}」${isRelogin ? '重新登录完成' : '登录完成'}`);
          }
        } else {
          const okN = Number(res?.ok || 0);
          const failN = Number(res?.failed || 0);
          const noCredTip = noCredTargets.length ? `（另有 ${noCredTargets.length} 个未保存密码需手动打开）` : '';
          toast(`登录完成：成功 ${okN} 个${failN ? `，未成功 ${failN} 个` : ''}${noCredTip}`, okN === 0 && failN > 0);
        }
        try {
          const st = await vidsCall('state');
          if (Array.isArray(st?.accounts) && Tk.data) Tk.data.vidsAccounts = st.accounts;
          else if (st?.accounts && typeof st.accounts === 'object' && Tk.data) {
            Tk.data.vidsAccounts = Object.entries(st.accounts).map(([id, a]) => ({ id, ...(a || {}) }));
          }
        } catch (_) {}
        await Tk.refresh().catch(() => {});
      } catch (e) {
        rollback();
        toast(e.message || String(e), true);
      } finally {
        for (const id of autoIds) {
          vidsLoggingIn.delete(id);
          rowCache.delete(id);
        }
        S.render();
      }
    } else if (noCredTargets.length) {
      toast(`这 ${noCredTargets.length} 个账号未保存密码，已打开第 1 个登录页`);
      await openVidsWeb(noCredTargets[0].id);
    }
  }

  async function render() {
    const S = Tk.acctShared;
    if (!S || S.getPlatId() !== 'vids') return;

    const seq = S.getRenderSeq?.();
    let rawList = Array.isArray(Tk.data?.vidsAccounts) ? Tk.data.vidsAccounts : null;
    if (!rawList) {
      try {
        const st = await vidsCall('state');
        if (Array.isArray(st?.accounts)) rawList = st.accounts;
        else if (st?.accounts && typeof st.accounts === 'object') {
          rawList = Object.entries(st.accounts).map(([id, a]) => ({ id, ...(a || {}) }));
        } else {
          rawList = [];
        }
        if (Tk.data && typeof Tk.data === 'object') Tk.data.vidsAccounts = rawList;
      } catch (_) {
        rawList = [];
      }
      if (S.isStale?.(seq) || S.getPlatId() !== 'vids') return;
    }

    S.setHeader?.({
      title: 'Vids',
      help: window.BAMPlatforms?.vids?.creditsHelp
        || 'Vids 与 Flow 共用 Google 容器：固定 720p、单次 1 条，按服务器实时秒数计费（默认每月 250 秒，不足 3 秒视为耗尽），支持单号 1 秒极速 RPC 检测配额。'
    });

    const cList = Array.isArray(Tk.data?.allContainers) ? Tk.data.allContainers : [];
    const cMap = new Map();
    for (const c of cList) if (c && c.id) cMap.set(c.id, c);
    const hasContainerList = Array.isArray(Tk.data?.allContainers);
    const flowAccts = Tk.data.accounts || {};
    const mappedVids = (rawList || [])
      .filter(a => {
        if (!a || !a.id) return false;
        if (!hasContainerList) return true;
        const c = cMap.get(a.id);
        return !c || !Array.isArray(c.platforms) || c.platforms.includes('vids');
      })
      .map(a => {
        const base = flowAccts[a.id] || cMap.get(a.id);
        return {
          ...a,
          name: a.name || a.label || base?.name || a.id,
          email: a.email || base?.email || ''
        };
      });
    const allList = S.sortNewestFirst
      ? S.sortNewestFirst(mappedVids)
      : mappedVids.sort((x, y) => Tk.natural(x.name, y.name));
    const linkedIds = allList.map(a => a.id);

    const list = allList;
    const cnt = { all: list.length, ready: 0, unchecked: 0, working: 0, quota: 0, signedOut: 0, loginFailed: 0, unusable: 0, off: 0 };
    for (const a of list) cnt[bucket(a)]++;
    if (filter !== 'all' && !cnt[filter]) filter = 'all';

    const nextNavSig = `vids|${filter}|` + Object.entries(cnt).map(([k, v]) => `${k}:${v}`).join(',');
    const nav = $('acct-stats');
    if (navSig !== nextNavSig || (nav && !nav.firstChild)) {
      navSig = nextNavSig;
      if (nav) {
        nav.dataset.sig = nextNavSig;
        nav.replaceChildren();
        for (const [k, name] of [
          ['all', '全部'],
          ['ready', '可用'],
          ['unchecked', '未检测'],
          ['working', '进行中'],
          ['quota', '额度用完'],
          ['signedOut', '未登录'],
          ['loginFailed', '登录失败'],
          ['unusable', '不能用'],
          ['off', '已停用']
        ]) {
          if (k !== 'all' && !cnt[k]) continue;
          nav.append(Tk.btn(`${name} ${cnt[k]}`, () => { filter = k; S.render(); }, filter === k ? 'on' : ''));
        }
      }
    }

    const shown = list.filter(a => filter === 'all' || bucket(a) === filter);
    const shownVisible = shown.filter(a => S.hit(a.name, a.email));
    const shownIds = shownVisible.map(a => a.id);
    const enabledShown = shownVisible.filter(a => a.enabled !== false).length;
    const { pageItems, isLargePool } = typeof S.paginate === 'function'
      ? S.paginate('vids', filter, shown, shownVisible, { nav })
      : { pageItems: shown, isLargePool: false };

    const totalEl = $('credit-total');
    if (totalEl) {
      const on = allList.filter(a => a.enabled !== false);
      const checkedOn = on.filter(a => bucket(a) === 'ready' && remainingSecOf(a) !== null);
      const remSecTotal = checkedOn.reduce((sum, a) => sum + remainingSecOf(a), 0);
      totalEl.textContent = allList.length
        ? (checkedOn.length
            ? `已选 ${on.length} · 可用 ${cnt.ready} · 剩余额度 ${remSecTotal} 秒`
            : `已选 ${on.length} · 可用 ${cnt.ready} · 待检测配额`)
        : '暂无 Vids 账号';
    }

    const shownNonBusyIds = shownVisible.filter(a => !a.busy && !isPendingVidsLogin(a.id, a)).map(a => a.id);
    const nextActSig = `vids|${filter}|${shownIds.length}|${shownNonBusyIds.length}|${vidsLoggingIn.size}|${linkedIds.join(',')}`;
    S.renderActions(nextActSig, actWrap => {
      if (filter === 'quota' && shownNonBusyIds.length) {
        actWrap.append(Tk.btn(`全部重置额度 (${shownNonBusyIds.length})`, async () => {
          const rollback = patchVidsAccounts(shownNonBusyIds, a => {
            a.quotaExhausted = false;
            a.usedSeconds = 0;
            a.remainingSeconds = limitSecOf(a);
            a.state = 'ready';
            a.status = 'ok';
          });
          toast(`已重置 ${shownNonBusyIds.length} 个账号额度`);
          S.render();
          try {
            for (const id of shownNonBusyIds) {
              await vidsCall('resetQuota', { id });
            }
          } catch (e) {
            rollback();
            S.render();
            toast(e.message || String(e), true);
          }
        }, 'primary sm'));
      } else if (filter === 'unusable' && shownNonBusyIds.length) {
        actWrap.append(Tk.btn(`全部恢复 (${shownNonBusyIds.length})`, async () => {
          const rollback = patchVidsAccounts(shownNonBusyIds, a => {
            a.state = 'ready';
            a.status = 'ok';
          });
          toast(`已恢复 ${shownNonBusyIds.length} 个账号`);
          S.render();
          try {
            for (const id of shownNonBusyIds) {
              await vidsCall('mark', { id, value: false });
            }
          } catch (e) {
            rollback();
            S.render();
            toast(e.message || String(e), true);
          }
        }, 'primary sm'));
      } else if (filter === 'off' && shownNonBusyIds.length) {
        actWrap.append(Tk.btn(`全部恢复 (${shownNonBusyIds.length})`, async () => {
          const rollback = patchVidsAccounts(shownNonBusyIds, a => { a.enabled = true; });
          toast(`已恢复 ${shownNonBusyIds.length} 个账号`);
          S.render();
          try {
            await setEnabledBatch(shownNonBusyIds, true);
          } catch (e) {
            rollback();
            S.render();
            toast(e.message || String(e), true);
          }
        }, 'primary sm'));
      }
      actWrap.append(Tk.btn(X.acctImportBtn || '导入账号', S.openImportDialog, 'primary sm'));
      if (typeof S.openLinkContainersDialog === 'function') {
        actWrap.append(Tk.btn('＋ 关联已有容器', () => S.openLinkContainersDialog('vids', { googleOnly: true, linkedIds }), 'sm', '从已有 Google 容器关联到 Vids'));
      }
      const vidsLoggingCount = vidsLoggingIn.size;
      if (vidsLoggingCount > 0) {
        actWrap.append(Tk.btn(`登录中 (${vidsLoggingCount}) · 停止`, async () => {
          try {
            await vidsCall('stopLogin');
            vidsLoggingIn.clear();
            rowCache.clear();
            toast('已停止 Vids 登录排队');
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
    if (table.dataset.kind !== 'vids') {
      table.dataset.kind = 'vids';
      table.style.tableLayout = 'fixed';
      head.replaceChildren();
      delete head.dataset.sig;
      body.replaceChildren();
      rowCache.clear();
    }

    if (!head.firstChild) {
      const hr = el('tr');
      const allCb = el('input');
      allCb.type = 'checkbox';
      allCb.id = 'vids-all';
      allCb.title = '全选参与 Vids 轮询';
      allCb.setAttribute('aria-label', '全选参与 Vids 轮询');
      const th0 = S.checkTh(allCb, '参与');
      th0.style.width = '68px';
      hr.append(th0);
      for (const [h, w] of [['账号', 'clamp(250px,30%,380px)'], ['剩余额度', '140px'], ['状态', ''], ['操作', '300px']]) {
        const th = el('th', '', h);
        th.scope = 'col';
        if (w) th.style.width = w;
        hr.append(th);
      }
      head.append(hr);
    }

    const allCb = head.querySelector('#vids-all');
    if (allCb) {
      allCb.checked = shownVisible.length > 0 && enabledShown === shownVisible.length;
      allCb.indeterminate = enabledShown > 0 && enabledShown < shownVisible.length;
      allCb.onchange = async () => {
        const nextEn = allCb.checked;
        const rollback = patchVidsAccounts(shownIds, a => { a.enabled = nextEn; });
        toast(nextEn ? `已启用 ${shownIds.length} 个账号` : `已停用 ${shownIds.length} 个账号`);
        S.render();
        try {
          await setEnabledBatch(shownIds, nextEn);
        } catch (e) {
          rollback();
          S.render();
          toast(e.message || String(e), true);
        }
      };
    }

    const liveIds = new Set(shown.map(a => a.id));
    for (const id of rowCache.keys()) if (!liveIds.has(id)) rowCache.delete(id);
    S.pruneRowCache?.(rowCache, pageItems, isLargePool, a => a.id);

    if (!shown.length) {
      rowCache.clear();
      const tr = el('tr', 'acct-empty-row');
      const td = el('td', 'muted');
      td.colSpan = 5;
      td.style.cssText = 'text-align:center;padding:24px';
      if (allList.length) {
        td.textContent = '没有符合条件的 Vids 账号';
      } else {
        const btnRow = el('div', 'row center wrap');
        btnRow.style.cssText = 'justify-content:center;gap:8px;margin-top:10px';
        btnRow.append(Tk.btn(X.acctImportBtn || '导入账号', S.openImportDialog, 'primary sm'));
        if (typeof S.openLinkContainersDialog === 'function') {
          btnRow.append(Tk.btn('＋ 关联已有容器', () => S.openLinkContainersDialog('vids', { googleOnly: true, linkedIds }), 'sm'));
        }
        td.append(el('div', '', '还没有 Vids 账号：可导入 Google 账号，或关联已有 Google 容器到 Vids。'), btnRow);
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
      const remSec = remainingSecOf(a);
      const limitSec = limitSecOf(a);
      const usedSec = usedSecOf(a);
      const exhausted = isQuotaExhausted(a);
      const resetDate = formatResetDate(a.resetAt);
      const bkt = bucket(a);
      const pendingLogin = isPendingVidsLogin(a.id, a);
      const [stText, stCls] = statusText(a);
      const busy = !!a.busy;
      const serverQuotaText = String(a.serverQuotaText || '').trim();

      const sig = JSON.stringify([
        a.name, a.email, a.enabled !== false, remSec, limitSec, usedSec,
        a.resetAt || 0, a.via || '', a.month || '', a.state || '', a.status || '',
        a.flowStatus || '', a.signedIn, exhausted, serverQuotaText,
        a.note || '', a.error || '', busy, pendingLogin, stText, stCls, filter
      ]);

      let hit = rowCache.get(a.id);
      if (!hit || hit.sig !== sig) {
        const tr = el('tr');

        const td0 = el('td');
        const cb = el('input');
        cb.type = 'checkbox';
        cb.checked = a.enabled !== false;
        cb.title = '勾选后该账号参与 Vids 轮询（不影响 Flow 的勾选）';
        cb.setAttribute('aria-label', '参与轮询：' + a.name);
        cb.onchange = async () => {
          const nextEn = cb.checked;
          const rollback = patchVidsAccounts([a.id], item => { item.enabled = nextEn; });
          S.render();
          try {
            await vidsCall('toggle', { id: a.id, enabled: nextEn }).catch(() => vidsCall('enableAccount', { id: a.id, enabled: nextEn }));
          } catch (e) {
            rollback();
            S.render();
            toast(e.message || String(e), true);
          }
        };
        td0.append(cb);
        tr.append(td0);

        tr.append(S.nameCell(a.name, S.mailOf(a), a.name, v => S.renameAcct(a.id, v)));

        let quotaText = '未检测';
        let quotaCls = 'num muted';
        if (remSec !== null) {
          if (exhausted) {
            quotaText = `配额不足 (${remSec}秒)`;
            quotaCls = 'num bad';
          } else {
            quotaText = `剩余 ${remSec} / ${limitSec} 秒`;
            quotaCls = 'num';
          }
        } else if (exhausted) {
          quotaText = '配额不足';
          quotaCls = 'num bad';
        }
        const quotaTd = S.fixCell(el('td', quotaCls, quotaText));
        quotaTd.style.whiteSpace = 'nowrap';
        const quotaTips = [];
        if (remSec !== null) {
          quotaTips.push(`已用 ${usedSec} 秒 / 共 ${limitSec} 秒`);
          if (resetDate) quotaTips.push(`重置日期 ${resetDate}`);
          if (serverQuotaText) quotaTips.push(serverQuotaText);
          if (a.via) quotaTips.push(`检测方式 ${a.via}`);
        } else {
          quotaTips.push('尚未检测服务器实时秒数配额，点击「检测登录」或「检测额度」可 1 秒极速获取');
          if (serverQuotaText) quotaTips.push(serverQuotaText);
        }
        quotaTd.title = quotaTips.join(' · ');
        tr.append(quotaTd);

        const canJump = filter === 'all' && (stCls === 'bad' || stCls === 'wait') && ['quota', 'signedOut', 'loginFailed', 'unusable'].includes(bkt);
        const stTd = S.fixCell(el('td', 'acct-status ' + stCls + (canJump ? ' is-jump' : ''), stText));
        stTd.style.whiteSpace = 'nowrap';
        const stTips = [stText, serverQuotaText ? `配额：${serverQuotaText}` : '', a.note || a.error || '', canJump ? '点击切至对应异常分类处理' : ''].filter(Boolean);
        if (stTips.length) stTd.title = stTips.join(' · ');
        if (canJump) {
          stTd.onclick = ev => {
            ev.stopPropagation();
            filter = bkt;
            S.render();
          };
        }
        tr.append(stTd);

        const openItem = busy
          ? {
              label: '查看',
              title: '切换到正在运行的标签页',
              onClick: () => vidsCall('show', { id: a.id }).catch(() => openVidsWeb(a.id))
            }
          : {
              label: '打开',
              title: '在该账号容器打开 Vids（https://docs.google.com/videos）',
              onClick: () => openVidsWeb(a.id)
            };

        const manualLoginItem = {
          label: '手动登录',
          title: '在前台打开该账号的 Vids 网页手动登录',
          onClick: () => openVidsWeb(a.id)
        };

        const checkLoginItem = {
          label: '检测',
          title: '检测这一条 Vids 登录状态；若未登录自动触发单号自动登录',
          disabled: busy,
          onClick: async ev => {
            const btn = ev?.currentTarget;
            if (btn) btn.disabled = true;
            toast(`正在检测「${a.name}」登录状态…`);
            try {
              const res = await vidsCall('checkAccount', { id: a.id });
              if (res?.state === 'signedOut' || res?.signedIn === false) {
                if (!Tk.ensureVaultUnlocked || (await Tk.ensureVaultUnlocked())) {
                  await vidsCall('loginAccounts', { ids: [a.id] });
                  toast(`「${a.name}」未登录，已自动触发单号自动登录`);
                }
              } else if (res?.ok) {
                if (res.state === 'unusable') toast(`「${a.name}」无权访问 Google Vids`, true);
                else if (res.remainingSeconds != null) toast(`「${a.name}」已登录，剩余 ${res.remainingSeconds} 秒`);
                else toast(`「${a.name}」已登录`);
              } else {
                toast(res?.error || `「${a.name}」检测失败`, true);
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
          title: '仅单独检测该账号真实剩余秒数配额（不触发自动登录）',
          disabled: busy,
          onClick: async ev => {
            const btn = ev?.currentTarget;
            if (btn) btn.disabled = true;
            toast(`正在检测「${a.name}」真实秒数配额…`);
            try {
              const res = await vidsCall('checkAccount', { id: a.id });
              if (res?.state === 'signedOut' || res?.signedIn === false) {
                toast(`「${a.name}」未登录，无法读取秒数配额`, true);
              } else if (res?.ok) {
                if (res.remainingSeconds != null) {
                  toast(`「${a.name}」剩余 ${res.remainingSeconds} 秒${res.serverQuotaText ? `（${res.serverQuotaText}）` : ''}`, !!res.quotaExhausted);
                } else {
                  toast(`「${a.name}」${res.serverQuotaText || '已更新配额'}`);
                }
              } else {
                toast(res?.error || `「${a.name}」检测额度失败`, true);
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
        const unlinkItem = {
          label: '移出',
          danger: true,
          disabled: opDisabled,
          title: '仅移出当前平台，保留容器与其他平台数据',
          onClick: async () => {
            if (typeof S.unlinkAccount === 'function') return S.unlinkAccount('vids', a.id, a.name);
            await Tk.engine('account.unlinkPlatform', { ids: [a.id], platformId: 'vids' });
            await Tk.refresh();
          }
        };
        const disableItem = {
          label: '停用',
          cls: 'muted',
          disabled: opDisabled,
          title: '停用该账号并停止参与 Vids 轮询',
          onClick: async () => {
            const rollback = patchVidsAccounts([a.id], item => { item.enabled = false; });
            toast(`已停用「${a.name}」`);
            S.render();
            try {
              await setEnabledBatch([a.id], false);
            } catch (e) {
              rollback();
              S.render();
              toast(e.message || String(e), true);
            }
          }
        };

        let primary = [];
        let menu = [];
        if (filter === 'quota') {
          primary = [
            openItem,
            {
              label: '重置额度',
              cls: 'hi',
              disabled: busy,
              title: '重置该账号的本地配额记录并恢复参与轮询',
              onClick: async () => {
                const rollback = patchVidsAccounts([a.id], item => {
                  item.quotaExhausted = false;
                  item.usedSeconds = 0;
                  item.remainingSeconds = limitSecOf(item);
                  item.state = 'ready';
                  item.status = 'ok';
                });
                toast(`「${a.name}」额度已重置`);
                S.render();
                try {
                  await vidsCall('resetQuota', { id: a.id });
                } catch (e) {
                  rollback();
                  S.render();
                  toast(e.message || String(e), true);
                }
              }
            },
            checkLoginItem
          ];
          menu = [unlinkItem];
        } else if (filter === 'unusable' || filter === 'off') {
          const fromUnusable = filter === 'unusable';
          primary = [
            openItem,
            {
              label: '恢复',
              cls: 'hi',
              disabled: busy,
              title: '恢复该账号参与 Vids 轮询',
              onClick: async () => {
                const rollback = patchVidsAccounts([a.id], item => {
                  if (fromUnusable) { item.state = 'ready'; item.status = 'ok'; }
                  else { item.enabled = true; }
                });
                toast(`「${a.name}」已恢复可用`);
                S.render();
                try {
                  if (fromUnusable) await vidsCall('mark', { id: a.id, value: false });
                  else await setEnabledBatch([a.id], true);
                } catch (e) {
                  rollback();
                  S.render();
                  toast(e.message || String(e), true);
                }
              }
            }
          ];
          menu = [unlinkItem];
        } else if (bkt === 'loginFailed' || filter === 'loginFailed') {
          primary = [
            {
              label: '重新登录',
              cls: 'hi',
              disabled: opDisabled,
              title: '清除失败标记并立即重新自动登录',
              onClick: () => triggerVidsLogin(S, [a], cMap, flowAccts, { isRelogin: true })
            },
            manualLoginItem,
            checkLoginItem
          ];
          menu = [disableItem, unlinkItem];
        } else if (bkt === 'signedOut' || bkt === 'unchecked' || filter === 'signedOut') {
          primary = [
            {
              label: '自动登录',
              cls: 'hi',
              disabled: opDisabled,
              title: '触发单号自动登录（未保存密码时将打开登录页）',
              onClick: () => triggerVidsLogin(S, [a], cMap, flowAccts, { isRelogin: false })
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
        rowCache.set(a.id, hit);
      }

      if (hit.checkbox) hit.checkbox.checked = a.enabled !== false;
      if (typeof S.setSearchText === 'function') S.setSearchText(hit.el, a.name, a.email, a.id);
      else hit.el.dataset.searchText = [a.name, a.email, a.id].filter(Boolean).join(' ').toLowerCase();
      hit.el.hidden = isLargePool ? false : !S.hit(a.name, a.email);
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
  Tk.acctModules.vids = {
    render,
    onEnter: () => { filter = 'all'; navSig = ''; },
    evict: id => { rowCache.delete(id); vidsLoggingIn.delete(id); },
    clearCache: () => { rowCache.clear(); vidsLoggingIn.clear(); navSig = ''; }
  };
})();
