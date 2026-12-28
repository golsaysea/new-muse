/* 账号池模块 · Dola */
(() => {
  'use strict';
  const { $, el, X, toast } = Tk;
  const dolaCall = async (op, p = {}) => { const r = await browser.runtime.sendMessage({ type: 'bam.dola', op, ...p }); if (!r?.ok) throw Error(r?.error || X.noBackend); return r.data; };
  let dolaFilter = 'all';
  const dolaSaved = new Set();
  const dolaRows = new Map();
  const dolaLoggingIds = new Map();
  let dolaNavSig = '', dolaActSig = '';
  let dolaList = [];
  const isDolaNoCredsErr = msg => /未保存密码|没有密码|无凭据|noCreds|KeePass未解锁或无凭据/i.test(String(msg || ''));

  function patchDolaAccounts(ids, mutator) {
    const idSet = new Set(ids);
    const list = Array.isArray(Tk.data?.dolaAccounts) ? Tk.data.dolaAccounts : [];
    const patches = [];
    for (const r of list) {
      if (!r || !idSet.has(r.id)) continue;
      const snap = { enabled: r.enabled, state: r.state, status: r.status, cooldownUntil: r.cooldownUntil, note: r.note, error: r.error };
      mutator(r);
      dolaRows.delete(r.id);
      patches.push(() => { Object.assign(r, snap); dolaRows.delete(r.id); });
    }
    return () => { for (let i = patches.length - 1; i >= 0; i--) patches[i](); };
  }

  const dolaNextReset = () => {
    const d = new Date();
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0, 0);
  };
  const isDolaCooldown = r => !!(r && r.state === 'cooldown' && Number(r.cooldownUntil) > Date.now());
  const dolaBucket = r =>
    r.status === 'working' || r.status === 'waiting' ? 'working'
    : r.enabled === false ? 'off'
    : r.status === 'bad' ? 'unusable'
    : (r.status === 'failed' || isDolaCooldown(r)) ? 'failed'
    : (r.status === 'ok' || r.loggedIn) ? 'saved'
    : 'none';

  function dolaReason(r) {
    const n = String(r.note || r.error || '');
    const pre = r.status === 'bad' ? '不能用' : '登录失败';
    if (/手动标记/.test(n)) return '不能用·手动标记';
    if (/地区受限|region/i.test(n)) return pre + '·地区受限';
    if (/滑动|图文验证码|710022004|captcha/i.test(n)) return pre + '·需手动验证';
    if (/密码|密碼/.test(n)) return pre + '·密码错';
    if (/2FA|身份验证器/.test(n)) return pre + '·2FA错';
    if (/手机|扫码|電話|电话|安全密钥|安全码/.test(n)) return pre + '·要手机验证';
    if (/邮箱/.test(n)) return pre + '·邮箱无效';
    if (/手动登录/.test(n)) return pre + '·需手动登录';
    if (/人机|recaptcha/i.test(n)) return pre + '·人机验证';
    if (/稍后重试|响应失败/.test(n)) return '登录失败·网站无响应';
    if (/被关闭/.test(n)) return pre + '·网页被关闭';
    if (/signin\/oauth/.test(n)) return pre + '·停在Google选账号';
    if (/challenge\/(\w+)/.test(n)) return pre + '·停在Google验证页';
    if (/已停止/.test(n)) return '已停止';
    if (/超时|长时间/.test(n)) return pre + '·超时';
    return pre;
  }

  async function dolaLoginRun(ids, { clearFailed = false } = {}) {
    const targetIds = (Array.isArray(ids) ? ids : []).filter(Boolean);
    if (!targetIds.length) return toast('没有需要登录的账号');
    const now = Date.now();
    for (const id of targetIds) {
      dolaLoggingIds.set(id, { at: now });
      dolaRows.delete(id);
    }
    const rollback = clearFailed
      ? patchDolaAccounts(targetIds, r => {
          r.state = 'expired';
          if (r.status === 'failed') r.status = 'none';
          r.cooldownUntil = 0;
          r.note = '';
          r.error = '';
        })
      : (() => {});
    Tk.acctShared?.render?.();
    if (Tk.ensureVaultUnlocked && !(await Tk.ensureVaultUnlocked())) {
      for (const id of targetIds) {
        dolaLoggingIds.delete(id);
        dolaRows.delete(id);
      }
      rollback();
      Tk.acctShared?.render?.();
      return;
    }
    try {
      if (clearFailed) {
        for (const id of targetIds) {
          await dolaCall('resolved', { id }).catch(() => {});
        }
      }
      await dolaCall('login', { ids: targetIds });
      toast(clearFailed ? `已开始重新登录：${targetIds.length} 个账号` : `已开始登录：${targetIds.length} 个账号`);
      await Tk.refresh();
    } catch (e) {
      for (const id of targetIds) {
        dolaLoggingIds.delete(id);
        dolaRows.delete(id);
      }
      rollback();
      Tk.acctShared?.render?.();
      if (isDolaNoCredsErr(e?.message) && targetIds.length === 1) {
        toast('未保存密码，已打开登录页', true);
        await dolaCall('open', { id: targetIds[0] }).catch(() => {});
      } else {
        toast(e.message, true);
      }
    }
  }
  const dolaDo = (op, p, done) => async () => {
    try { await dolaCall(op, p); if (done) toast(done); await Tk.refresh(); } catch (e) { toast(e.message, true); }
  };

  function buildContainerMap() {
    const map = new Map();
    for (const c of (Array.isArray(Tk.data?.allContainers) ? Tk.data.allContainers : [])) {
      if (c && c.id) map.set(c.id, c);
    }
    return map;
  }

  function buildToolbarActions({ f, all, shown, baseMap, selectedSet, R, cnt, busyN, actWrap, openImportDialog, openLinkContainersDialog, deleteAccounts }) {
    const visible = Array.isArray(shown) ? shown : all;
    const ids = k => all.filter(([id]) => dolaBucket(R(id)) === k);
    const picked = [...selectedSet].filter(id => baseMap.has(id) && dolaBucket(R(id)) !== 'working');
    if (picked.length) {
      const pk = k => picked.filter(id => dolaBucket(R(id)) === k);
      const get = [...pk('none'), ...pk('failed')];
      if (get.length) actWrap.append(Tk.btn(`自动登录（${get.length}）`, () => dolaLoginRun(get), 'primary sm'));
      const pts = f === 'saved' ? pk('saved') : [];
      if (pts.length) actWrap.append(Tk.btn(`刷新积分（${pts.length}）`, dolaDo('points', { ids: pts }, `已开始：${pts.length} 个账号`), 'sm'));
      actWrap.append(Tk.btn(`删除所选（${picked.length}）`, () => deleteAccounts(picked.map(id => [id, baseMap.get(id)])), 'danger sm'));
      return;
    }
    if (f === 'all') {
      actWrap.append(Tk.btn(X.acctImportBtn, openImportDialog, 'primary sm'));
      if (typeof openLinkContainersDialog === 'function') {
        actWrap.append(Tk.btn('＋ 关联已有容器', openLinkContainersDialog, 'sm', '从已有容器关联到 Dola'));
      }
      const pendingIds = visible.filter(([id]) => {
        const b = dolaBucket(R(id));
        return b === 'none' || (b === 'failed' && !isDolaCooldown(R(id)));
      }).map(([id]) => id);
      if (pendingIds.length) {
        actWrap.append(Tk.btn(`全部自动登录 (${pendingIds.length})`, () => dolaLoginRun(pendingIds), 'sm'));
      }
      const checkIds = visible.filter(([id]) => dolaBucket(R(id)) !== 'working').map(([id]) => id);
      const checkBtn = Tk.btn('批量检测', async () => {
        if (!checkIds.length) return toast('当前列表没有可检测的账号', true);
        checkBtn.disabled = true;
        toast(`正在批量检测 ${checkIds.length} 个 Dola 账号…`);
        try {
          const res = await dolaCall('checkAccounts', { ids: checkIds });
          toast(`检测完成：已登录 ${res?.loggedIn || 0} 个 · 未登录 ${res?.signedOut || 0} 个`);
        } catch (e) {
          toast(e.message || String(e), true);
        } finally {
          checkBtn.disabled = false;
        }
        await Tk.refresh();
      }, 'sm', '批量检测当前列表账号的 Dola 登录状态与积分');
      checkBtn.disabled = !checkIds.length;
      actWrap.append(checkBtn);
    }
    if (f === 'saved') {
      const pts = ids('saved').map(([id]) => id);
      if (pts.length) actWrap.append(Tk.btn(`批量检测 (${pts.length})`, async () => {
        toast(`正在批量检测 ${pts.length} 个 Dola 账号…`);
        try {
          const res = await dolaCall('checkAccounts', { ids: pts });
          toast(`检测完成：已登录 ${res?.loggedIn || 0} 个 · 未登录 ${res?.signedOut || 0} 个`);
        } catch (e) {
          toast(e.message || String(e), true);
        }
        await Tk.refresh();
      }, 'sm'));
    }
    if (f === 'none' && cnt.none > 0) {
      const noneIds = ids('none').map(([id]) => id);
      actWrap.append(Tk.btn(`批量登录 (${noneIds.length})`, () => dolaLoginRun(noneIds), 'primary sm'));
      actWrap.append(Tk.btn(`清空未登录（${cnt.none}）`, () => deleteAccounts(ids('none')), 'danger sm'));
    }
    if (f === 'working' && busyN > 0) {
      actWrap.append(Tk.btn(`停止（${busyN}）`, dolaDo('stop', {}, '已停止'), 'danger sm'));
    }
    if (f === 'failed' && cnt.failed > 0) {
      const failedList = ids('failed');
      const reloginIds = failedList.map(([id]) => id);
      const cdIds = failedList.filter(([id]) => isDolaCooldown(R(id))).map(([id]) => id);
      if (reloginIds.length) {
        actWrap.append(Tk.btn(`全部重新登录·重试 (${reloginIds.length})`, () => dolaLoginRun(reloginIds, { clearFailed: true }), 'primary sm'));
      }
      if (cdIds.length) {
        actWrap.append(Tk.btn(`全部解除冷却（${cdIds.length}）`, async () => {
          const rollback = patchDolaAccounts(cdIds, r => {
            r.state = 'ready';
            if (r.status === 'failed') r.status = 'ok';
            r.cooldownUntil = 0;
            r.note = '';
            r.error = '';
          });
          toast(`已解除冷却 ${cdIds.length} 个账号`);
          Tk.acctShared?.render?.();
          try {
            for (const id of cdIds) await dolaCall('resolved', { id });
          } catch (e) {
            rollback();
            Tk.acctShared?.render?.();
            toast(e.message || String(e), true);
          }
        }, reloginIds.length ? 'sm' : 'primary sm'));
      }
      actWrap.append(Tk.btn(`清空失败（${cnt.failed}）`, () => deleteAccounts(failedList), 'danger sm'));
    }
    if (f === 'unusable' && cnt.unusable > 0) {
      actWrap.append(Tk.btn(`全部恢复（${cnt.unusable}）`, async () => {
        const list = ids('unusable');
        const targetIds = list.map(([id]) => id);
        const rollback = patchDolaAccounts(targetIds, r => {
          r.status = r.loggedIn ? 'ok' : 'none';
          r.state = 'ready';
          r.note = '';
          r.error = '';
        });
        toast(`已恢复 ${list.length} 个账号`);
        Tk.acctShared?.render?.();
        try {
          for (const [id] of list) await dolaCall('mark', { id, value: false });
        } catch (e) {
          rollback();
          Tk.acctShared?.render?.();
          toast(e.message || String(e), true);
        }
      }, 'primary sm'));
      actWrap.append(Tk.btn(`清空不能用（${cnt.unusable}）`, () => deleteAccounts(ids('unusable')), 'danger sm'));
    }
    if (f === 'off' && (cnt.off || 0) > 0) {
      const offList = ids('off');
      actWrap.append(Tk.btn(`全部恢复（${offList.length}）`, async () => {
        const targetIds = offList.map(([id]) => id);
        const rollback = patchDolaAccounts(targetIds, r => { r.enabled = true; });
        toast(`已恢复 ${offList.length} 个账号`);
        Tk.acctShared?.render?.();
        try {
          await dolaCall('enableAccounts', { ids: targetIds, enabled: true }).catch(async () => {
            for (const id of targetIds) await dolaCall('enableAccount', { id, enabled: true });
          });
        } catch (e) {
          rollback();
          Tk.acctShared?.render?.();
          toast(e.message || String(e), true);
        }
      }, 'primary sm'));
      actWrap.append(Tk.btn(`清空已停用（${offList.length}）`, () => deleteAccounts(offList), 'danger sm'));
    }
  }

  async function renderDola() {
    const S = Tk.acctShared;
    if (S.getPlatId() !== 'dola') return;
    const rawList = Array.isArray(Tk.data.dolaAccounts) ? Tk.data.dolaAccounts : [];
    const recs = {};
    for (const item of rawList) if (item && item.id) recs[item.id] = item;
    const R = id => recs[id] || {};
    const cMap = buildContainerMap();
    const baseMap = new Map();
    if (Array.isArray(Tk.data?.allContainers)) {
      for (const c of Tk.data.allContainers) {
        if (!c || !c.id) continue;
        if (Array.isArray(c.platforms) && !c.platforms.includes('dola')) continue;
        baseMap.set(c.id, { ...c, id: c.id, name: c.name || c.id, email: c.email || '' });
      }
      for (const item of rawList) {
        if (!item || !item.id) continue;
        const c = cMap.get(item.id);
        if (c) {
          if (Array.isArray(c.platforms) && !c.platforms.includes('dola')) continue;
          if (!baseMap.has(item.id)) baseMap.set(item.id, { ...c, id: item.id, name: item.name || c.name || item.id, email: item.email || c.email || '' });
        }
      }
    } else {
      for (const [id, a] of Object.entries(Tk.data.accounts || {})) {
        baseMap.set(id, { id, name: a.name || id, email: a.email || '' });
      }
      for (const item of rawList) {
        if (item && item.id && !baseMap.has(item.id)) {
          baseMap.set(item.id, { id: item.id, name: item.name || item.id, email: item.email || '' });
        }
      }
    }
    const dolaEntries = [...baseMap.entries()];
    const all = S.sortNewestFirst
      ? S.sortNewestFirst(dolaEntries, ([id, a]) => ({ id, name: a.name, createdAt: a.createdAt, containerNo: a.containerNo }))
      : dolaEntries.sort(([, a], [, b]) => Tk.natural(a.name, b.name));
    const linkedIds = all.map(([id]) => id);
    for (const id of [...dolaSaved]) if (!baseMap.has(id)) dolaSaved.delete(id);

    const cnt = { all: all.length, saved: 0, none: 0, working: 0, failed: 0, unusable: 0, off: 0 };
    for (const [id] of all) cnt[dolaBucket(R(id))]++;
    if (dolaFilter !== 'all' && !cnt[dolaFilter]) dolaFilter = 'all';
    const navSig = JSON.stringify([cnt, dolaFilter]);
    if (navSig !== dolaNavSig || !$('acct-stats').firstChild) {
      dolaNavSig = navSig;
      const nav = $('acct-stats'); nav.replaceChildren();
      for (const [k, name] of [['all', '全部'], ['saved', '已登录'], ['none', '未登录'], ['working', '进行中'], ['failed', '冷却/异常'], ['unusable', '不能用'], ['off', '已停用']]) {
        if (k !== 'all' && !cnt[k]) continue;
        nav.append(Tk.btn(`${name} ${cnt[k]}`, () => { dolaFilter = k; S.render(); }, dolaFilter === k ? 'on' : ''));
      }
    }

    const list = all.filter(([id]) => dolaFilter === 'all' || dolaBucket(R(id)) === dolaFilter);
    const listVisible = list.filter(([, a]) => S.hit(a.name, a.email));
    dolaList = listVisible;
    const { pageItems, isLargePool } = typeof S.paginate === 'function'
      ? S.paginate('dola', dolaFilter, list, listVisible, { nav: $('acct-stats') })
      : { pageItems: list, isLargePool: false };
    const table = $('account-table'), head = table.tHead, body = table.tBodies[0];
    const sel = true, kind = 'dola';
    for (const id of [...dolaSaved]) if (!list.some(([x]) => x === id)) dolaSaved.delete(id);
    if (table.dataset.kind !== kind) {
      table.dataset.kind = kind; table.style.tableLayout = 'fixed';
      head.replaceChildren(); const hr = el('tr');
      {
        const allCb = el('input'); allCb.type = 'checkbox'; allCb.id = 'dola-all'; allCb.title = '全选';
        allCb.setAttribute('aria-label', '全选参与 Dola 轮询');
        allCb.onchange = () => { dolaSaved.clear(); if (allCb.checked) for (const [id] of dolaList) dolaSaved.add(id); S.render(); };
        const chkTh = typeof S.checkTh === 'function' ? S.checkTh(allCb, '参与') : (() => {
          const th = el('th'); th.scope = 'col';
          th.append(allCb, document.createTextNode(' 参与'));
          return th;
        })();
        chkTh.style.width = '68px';
        hr.append(chkTh);
      }
      for (const [h, w] of [['账号', 'clamp(250px,30%,380px)'], ['积分', '76px'], ['状态', ''], ['操作', '256px']]) {
        const th = el('th', '', h); th.scope = 'col'; if (w) th.style.width = w; hr.append(th);
      }
      head.append(hr); body.replaceChildren();
    }
    {
      const a = $('dola-all');
      if (a) {
        const selVis = listVisible.filter(([id]) => dolaSaved.has(id)).length;
        a.checked = listVisible.length > 0 && selVis === listVisible.length;
        a.indeterminate = selVis > 0 && selVis < listVisible.length;
      }
    }

    const keep = new Set(list.map(([id]) => id));
    for (const id of dolaRows.keys()) if (!keep.has(id)) dolaRows.delete(id);
    S.pruneRowCache?.(dolaRows, pageItems, isLargePool, ([id]) => id);
    const f = dolaFilter;
    if (!list.length) {
      dolaRows.clear();
      const tr = el('tr', 'acct-empty-row');
      const td = el('td', 'muted');
      td.colSpan = 5;
      td.style.cssText = 'text-align:center;padding:24px';
      if (all.length) {
        td.textContent = '无匹配 Dola 账号';
      } else {
        const btnRow = el('div', 'row center wrap');
        btnRow.style.cssText = 'justify-content:center;gap:8px;margin-top:10px';
        btnRow.append(Tk.btn(X.acctImportBtn || '＋ 导入账号', S.openImportDialog, 'primary sm'));
        if (typeof S.openLinkContainersDialog === 'function') {
          btnRow.append(Tk.btn('＋ 关联已有容器', () => S.openLinkContainersDialog('dola', { googleOnly: false, linkedIds }), 'sm'));
        }
        td.append(el('div', '', '暂无 Dola 账号'), btnRow);
      }
      tr.append(td);
      body.replaceChildren(tr);
    } else if (isLargePool && !pageItems.length) {
      const tr = el('tr', 'acct-search-empty-row');
      const td = el('td', 'muted', '无匹配账号');
      td.colSpan = 5;
      td.style.cssText = 'text-align:center;padding:24px';
      tr.append(td);
      body.replaceChildren(tr);
    } else {
      const rows = [];
      for (const [id, a] of pageItems) {
        const r = R(id), b = dolaBucket(r), cooldown = isDolaCooldown(r);
        if (b === 'working' || b === 'saved') {
          dolaLoggingIds.delete(id);
        } else {
          const logEntry = dolaLoggingIds.get(id);
          if (logEntry && (Date.now() - logEntry.at > 120000)) dolaLoggingIds.delete(id);
        }
        const isLogging = b !== 'working' && b !== 'saved' && dolaLoggingIds.has(id);
        const cMeta = cMap.get(id);
        const email = a.email || cMeta?.email || r.email || '';
        const [text, cls] = b === 'working'
          ? [r.status === 'waiting' ? '排队中' : (r.note && !/排队/.test(r.note) ? r.note : '登录中…'), r.status === 'waiting' ? 'wait' : 'ok']
          : isLogging
            ? ['登录中…', 'wait']
            : b === 'off'
              ? ['已停用', '']
              : b === 'unusable' || (b === 'failed' && !cooldown)
                ? [dolaReason(r), 'bad']
                : cooldown
                  ? [`冷却·${Tk.hhmm(r.cooldownUntil)} 恢复`, 'wait']
                  : b === 'saved'
                    ? (r.points != null && Number(r.points) < 2
                      ? [`积分用完·${Tk.hhmm(r.resetAt || dolaNextReset())} 刷新`, 'wait']
                      : ['可用', 'ok'])
                    : ['未登录', ''];
        const jumpTarget = f === 'all'
          ? (b === 'failed' ? 'failed' : b === 'unusable' ? 'unusable' : b === 'off' ? 'off' : b === 'working' && cls === 'wait' ? 'working' : '')
          : '';
        const sig = JSON.stringify([a.name, email, r.enabled !== false, r.points, r.credits, r.pointsAt, r.status, r.state, r.cooldownUntil, r.note, r.error, r.tabId != null, r.busy, f, jumpTarget, text, cls, sel && dolaSaved.has(id), isLogging]);
        let row = dolaRows.get(id);
        if (!row || row.sig !== sig) {
          const tr = el('tr');
          if (sel) {
            const cb = el('input'); cb.type = 'checkbox'; cb.checked = dolaSaved.has(id);
            cb.onchange = () => { cb.checked ? dolaSaved.add(id) : dolaSaved.delete(id); S.render(); };
            const td0 = el('td'); td0.append(cb); tr.append(td0);
          }
          const nameTd = S.nameCell(a.name, S.mailOf({ ...a, email }), a.name, v => S.renameAcct(id, v));
          tr.append(nameTd);
          {
            const ptText = r.points != null ? String(S.int(r.points)) : '—';
            const pt = el('td', 'num', ptText);
            const srcLabel = r.quotaSource === 'upstream_chain_receipt' ? '上游回执' : r.quotaSource === 'local_deduction' ? '本地扣减' : '每日初始';
            const ptTips = ['每日 4 积分（北京时间 08:00 刷新）', `来源：${srcLabel}`];
            if (r.pointsAt) ptTips.push('更新于 ' + new Date(r.pointsAt).toLocaleString());
            pt.title = ptTips.join(' · ');
            tr.append(pt);
          }
          const stTd = S.fixCell(el('td', 'acct-status ' + cls, text));
          if (jumpTarget) {
            stTd.classList.add('is-jump');
            stTd.title = `${text} · 点击切至对应子视图处理`;
            stTd.onclick = ev => {
              ev.stopPropagation();
              dolaFilter = jumpTarget;
              S.render();
            };
          } else if (r.note || r.error) {
            stTd.title = r.note || r.error;
          }
          tr.append(stTd);

          const openBtn = (r.status === 'working' && (r.tabId != null || r.busy))
            ? { label: '查看', onClick: dolaDo('show', { id }), title: '切换到正在运行的标签页' }
            : { label: '打开', onClick: dolaDo('open', { id }), title: '手动启动该账号容器并打开 Dola 网页' };
          const checkBtn = {
            label: '检测',
            disabled: b === 'working',
            title: '检测 Dola 登录状态并刷新积分',
            onClick: async () => {
              toast(`正在检测 ${a.name}…`);
              try {
                const res = await dolaCall('checkAccount', { id });
                if (res?.busy) {
                  toast(`${a.name} 正在工作中，稍后再测`);
                } else if (res?.loggedIn || res?.healthy) {
                  toast(`${a.name}：已登录${res.credits != null ? ` · 积分 ${res.credits}` : ''}`);
                } else {
                  toast(`${a.name}：${res?.error || '未登录'}`, true);
                }
                await Tk.refresh();
              } catch (e) {
                toast(e.message || String(e), true);
              }
            }
          };
          const unlinkBtn = {
            label: '移出',
            danger: true,
            title: '仅移出当前平台，保留容器与其他平台数据',
            onClick: async () => {
              if (typeof S.unlinkAccount === 'function') return S.unlinkAccount('dola', id, a.name);
              await Tk.engine('account.unlinkPlatform', { ids: [id], platformId: 'dola' });
              await Tk.refresh();
            }
          };
          const restoreBtn = {
            label: '恢复',
            cls: 'hi',
            title: '恢复该账号可用',
            onClick: async () => {
              const wasUnusable = b === 'unusable';
              const rollback = patchDolaAccounts([id], rec => {
                if (wasUnusable) {
                  rec.status = rec.loggedIn ? 'ok' : 'none';
                  rec.state = 'ready';
                  rec.note = '';
                  rec.error = '';
                } else {
                  rec.enabled = true;
                }
              });
              toast(`${a.name} 已恢复`);
              S.render();
              try {
                if (wasUnusable) await dolaCall('mark', { id, value: false });
                else await dolaCall('enableAccount', { id, enabled: true });
              } catch (e) {
                rollback();
                S.render();
                toast(e.message || String(e), true);
              }
            }
          };
          const disableBtn = {
            label: '停用',
            cls: 'muted',
            title: '停用该账号并停止参与轮询',
            onClick: async () => {
              const rollback = patchDolaAccounts([id], rec => { rec.enabled = false; });
              toast(`${a.name} 已停用`);
              S.render();
              try {
                await dolaCall('enableAccount', { id, enabled: false });
              } catch (e) {
                rollback();
                S.render();
                toast(e.message || String(e), true);
              }
            }
          };
          const clearCooldownBtn = {
            label: '解除冷却',
            cls: 'hi',
            title: '清除冷却/异常状态并恢复可用',
            onClick: async () => {
              const rollback = patchDolaAccounts([id], rec => {
                rec.state = 'ready';
                if (rec.status === 'failed') rec.status = 'ok';
                rec.cooldownUntil = 0;
                rec.note = '';
                rec.error = '';
              });
              toast(`${a.name} 已解除冷却`);
              S.render();
              try {
                await dolaCall('resolved', { id });
              } catch (e) {
                rollback();
                S.render();
                toast(e.message || String(e), true);
              }
            }
          };

          let primary;
          if (b === 'working') {
            primary = [openBtn, checkBtn];
          } else if (f === 'off' || f === 'unusable') {
            primary = [openBtn, restoreBtn, unlinkBtn];
          } else if (f === 'failed') {
            primary = [
              openBtn,
              {
                label: isLogging ? '登录中…' : '重新登录',
                cls: 'hi',
                tone: 'hi',
                disabled: isLogging,
                title: '清除失败/冷却标记并重新自动登录该 Dola 账号',
                onClick: () => dolaLoginRun([id], { clearFailed: true })
              },
              disableBtn,
              unlinkBtn
            ];
          } else if (f === 'none') {
            primary = [
              openBtn,
              {
                label: isLogging ? '登录中…' : '登录',
                cls: 'hi',
                tone: 'hi',
                disabled: isLogging,
                title: '自动登录该 Dola 账号',
                onClick: () => dolaLoginRun([id])
              },
              disableBtn,
              unlinkBtn
            ];
          } else {
            primary = [openBtn, checkBtn, (b === 'off' || b === 'unusable') ? restoreBtn : disableBtn, unlinkBtn];
          }
          tr.append(S.actionCell({ primary, menu: [] }));
          if (row && row.tr.parentNode === body) body.replaceChild(tr, row.tr);
          row = { tr, sig }; dolaRows.set(id, row);
        }
        if (typeof S.setSearchText === 'function') S.setSearchText(row.tr, a.name, email, id);
        else row.tr.dataset.searchText = [a.name, email, id].filter(Boolean).join(' ').toLowerCase();
        row.tr.hidden = isLargePool ? false : !S.hit(a.name, a.email);
        rows.push(row.tr);
      }
      if (typeof S.mountRows === 'function') {
        S.mountRows(body, rows, 5);
      } else {
        const frag = document.createDocumentFragment();
        for (const tr of rows) frag.append(tr);
        body.replaceChildren(frag);
      }
    }

    const ptSum = all.reduce((n, [id]) => {
      const rec = R(id);
      return dolaBucket(rec) === 'saved' ? n + S.int(rec.points) : n;
    }, 0);
    $('credit-total').textContent = `已登录 ${cnt.saved} 个 · 剩余额度 ${ptSum} 积分`;
    const busyN = (Tk.data.dolaLoginRunning || []).length + (Tk.data.dolaLoginWaiting || []).length;
    const actSig = JSON.stringify([f, cnt, busyN, [...dolaSaved], ptSum, linkedIds, listVisible.length, [...dolaLoggingIds.keys()].sort()]);
    dolaActSig = actSig;
    const renderAct = actWrap => buildToolbarActions({
      f, all, shown: listVisible, baseMap, selectedSet: dolaSaved, R, cnt, busyN, actWrap,
      openImportDialog: S.openImportDialog,
      openLinkContainersDialog: typeof S.openLinkContainersDialog === 'function'
        ? () => S.openLinkContainersDialog('dola', { googleOnly: false, linkedIds })
        : null,
      deleteAccounts: S.deleteAccounts
    });
    if (typeof S.renderActions === 'function') {
      S.renderActions(actSig, renderAct);
    } else {
      const actWrap = S.ensureActionWrap();
      actWrap.replaceChildren();
      renderAct(actWrap);
    }
  }

  Tk.acctModules = Tk.acctModules || {};
  Tk.acctModules.dola = {
    render: renderDola,
    buildToolbarActions,
    dolaBucket,
    onEnter: () => { dolaFilter = 'all'; dolaNavSig = ''; dolaLoggingIds.clear(); },
    evict: id => { dolaRows.delete(id); dolaLoggingIds.delete(id); },
    clearCache: () => { dolaRows.clear(); dolaLoggingIds.clear(); dolaNavSig = ''; dolaActSig = ''; }
  };
})();
