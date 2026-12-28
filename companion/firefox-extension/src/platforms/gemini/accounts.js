/* 账号池模块 · Gemini API Key 池 */
(() => {
  'use strict';
  const { $, el, X, toast } = Tk;
  const gmCall = async (op, p = {}) => {
    const r = await browser.runtime.sendMessage({ type: 'bam.gemini', op, ...p });
    if (!r?.ok) throw Error(r?.error || X.noBackend);
    return r.data;
  };
  let gmFilter = 'all', gmTimer = null, gmStatsSig = '', gmActSig = '';
  let gmStateCache = null, gmStateSig = '', gmRevalidating = null, gmNeedRevalidate = false, gmMutSeq = 0;
  const gmRowCache = new Map();

  const computeGmStateSig = st => (st ? JSON.stringify(st.keys || {}) : '');
  const renderActionBar = (S, items) => (
    typeof S.actionBar === 'function' ? S.actionBar(items) : S.actionCell({ primary: items, menu: [] })
  );

  browser.runtime.onMessage.addListener((m, sender) => {
    if (sender && sender.tab) return;
    if (m?.event === 'bam.gemini.changed' && Tk.acctShared && Tk.acctShared.getPlatId() === 'gemini') {
      clearTimeout(gmTimer);
      gmTimer = setTimeout(() => { void revalidateGM(); }, 250);
    }
  });

  const gmBucket = r => r.state === 'checking' ? 'working' : !r.enabled ? 'off' : r.state === 'ok' ? 'ok' : r.state === 'unchecked' ? 'unchecked' : 'bad';
  function gmStatus(r) {
    if (r.state === 'checking') return ['检测中…', 'wait'];
    if (!r.enabled) return ['已停用', ''];
    if (r.state === 'ok') return ['可用', 'ok'];
    if (r.state === 'cooldown') return [r.retryAt > Date.now() ? `冷却·${Tk.hhmm(r.retryAt)} 自动重检` : '自动重检中…', 'wait'];
    if (r.state === 'unchecked') return ['待自动检测', ''];
    const n = String(r.note || '');
    if (/无效|过期/.test(n)) return ['Key 无效', 'bad'];
    if (/权限/.test(n)) return [r.retryAt > Date.now() ? `受限·${Tk.hhmm(r.retryAt)} 重检` : '没有权限', 'bad'];
    if (/连不上|超时/.test(n)) return [r.retryAt > Date.now() ? `网络异常·${Tk.hhmm(r.retryAt)} 重检` : '连不上 Google', 'wait'];
    return [r.retryAt > Date.now() ? `异常·${Tk.hhmm(r.retryAt)} 重检` : '出错', 'bad'];
  }

  async function gmImport(text) {
    try {
      const r = await gmCall('import', { text });
      toast(`已添加 ${r.added} 个 Key` + (r.dup ? `，${r.dup} 个已存在` : ''));
      gmMutSeq += 1;
      void revalidateGM();
      if (r.ids.length) {
        void (async () => {
          try { await gmCall('test', { ids: r.ids }); } catch (_) {}
        })();
      }
      return true;
    } catch (e) { toast(e.message, true); return false; }
  }

  function gmImportDialog() {
    const mask = el('div', 'ask-mask'), box = el('div', 'ask-box'), row = el('div', 'ask-row');
    box.style.maxWidth = '520px';
    const ta = el('textarea'); ta.rows = 6; ta.spellcheck = false; ta.placeholder = '每行一个 Key，前面可以写名称';
    const file = el('input'); file.type = 'file'; file.accept = '.json,.txt'; file.hidden = true;
    let closed = false;
    const onKey = e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') { e.preventDefault(); close(); }
    };
    const close = () => {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey, true);
      mask.remove();
    };
    file.onchange = async () => { const f = file.files[0]; file.value = ''; if (f && await gmImport(await f.text())) close(); };
    const ok = Tk.btn('添加', async () => { if (!ta.value.trim()) return toast('请粘贴 Key', true); ok.disabled = true; if (await gmImport(ta.value)) close(); else ok.disabled = false; }, 'primary');
    row.append(Tk.btn('选择文件', () => file.click()), el('span', 'grow'), Tk.btn(X.cancel, close), ok);
    box.append(el('h2', '', '添加 Gemini Key'), ta, file, row);
    mask.append(box); mask.addEventListener('click', e => { if (e.target === mask) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.append(mask); ta.focus();
  }

  function ensureGmTableHead(S, table, head) {
    if (table.dataset.kind !== 'gm') {
      table.dataset.kind = 'gm';
      table.style.tableLayout = 'fixed';
      head.replaceChildren();
      gmActSig = '';
    }
    if (!head.firstChild) {
      const hr = el('tr');
      const a = el('input');
      a.type = 'checkbox';
      a.id = 'gm-all';
      a.title = '全选参与轮询';
      a.setAttribute('aria-label', '全选参与 Gemini Key 轮询');
      const chkTh = S.checkTh(a, '参与');
      chkTh.style.width = '68px';
      hr.append(chkTh);
      for (const [h, w] of [['名称', 'clamp(180px,24%,300px)'], ['Key', '180px'], ['状态', ''], ['操作', '124px']]) {
        const th = el('th', '', h);
        th.scope = 'col';
        if (w) th.style.width = w;
        hr.append(th);
      }
      head.append(hr);
    }
  }

  async function toggleGmIds(targets, want) {
    if (!targets.length || !gmStateCache?.keys) return;
    gmMutSeq += 1;
    for (const [id] of targets) {
      if (gmStateCache.keys[id]) gmStateCache.keys[id].enabled = want;
    }
    gmStateSig = computeGmStateSig(gmStateCache);
    drawGM();
    for (let i = 0; i < targets.length; i++) {
      const [id] = targets[i];
      try {
        await gmCall('toggle', { id, enabled: want });
      } catch (e) {
        gmMutSeq += 1;
        for (let j = i; j < targets.length; j++) {
          const [rid, prev] = targets[j];
          if (gmStateCache?.keys?.[rid]) gmStateCache.keys[rid].enabled = prev;
        }
        gmStateSig = computeGmStateSig(gmStateCache);
        drawGM();
        toast(e.message, true);
        return false;
      }
    }
    return true;
  }

  async function removeGmIds(ids) {
    if (!ids.length || !gmStateCache?.keys) return false;
    const snaps = [];
    gmMutSeq += 1;
    for (const id of ids) {
      if (gmStateCache.keys[id]) {
        snaps.push([id, { ...gmStateCache.keys[id] }]);
        delete gmStateCache.keys[id];
      }
      gmRowCache.delete(id);
    }
    gmStateSig = computeGmStateSig(gmStateCache);
    drawGM();
    toast(ids.length > 1 ? `已删除 ${ids.length} 个 Key` : '已删除');
    try {
      await gmCall('remove', { ids });
      return true;
    } catch (e) {
      gmMutSeq += 1;
      if (gmStateCache?.keys) {
        for (const [id, snap] of snaps) gmStateCache.keys[id] = snap;
        gmStateSig = computeGmStateSig(gmStateCache);
      }
      for (const [id] of snaps) gmRowCache.delete(id);
      drawGM();
      toast(e.message, true);
      return false;
    }
  }

  function drawGMLoading() {
    const S = Tk.acctShared;
    if (S.getPlatId() !== 'gemini') return;
    const table = $('account-table'), head = table.tHead, body = table.tBodies[0];
    ensureGmTableHead(S, table, head);
    if (!body.firstChild) {
      const tr = el('tr', 'acct-empty-row'), td = el('td', 'muted', '正在加载 Gemini Key…');
      td.colSpan = 5;
      td.style.cssText = 'text-align:center;padding:24px';
      tr.append(td);
      body.replaceChildren(tr);
    }
  }

  function drawGM() {
    const S = Tk.acctShared;
    if (S.getPlatId() !== 'gemini') return;
    const st = gmStateCache || { keys: {} };
    const gmEntries = Object.entries(st.keys || {});
    const allEntries = S.sortNewestFirst
      ? S.sortNewestFirst(gmEntries, ([id, a]) => ({ id, name: a.label || a.mask || id, createdAt: Number(a.createdAt || a.addedAt) || 0 }))
      : gmEntries.sort(([, a], [, b]) => Tk.natural(a.label, b.label));

    const cnt = { all: allEntries.length, ok: 0, working: 0, unchecked: 0, bad: 0, off: 0 };
    for (const [, r] of allEntries) cnt[gmBucket(r)]++;
    if (gmFilter !== 'all' && !cnt[gmFilter]) gmFilter = 'all';
    const nextStatsSig = `${gmFilter}|${cnt.all}|${cnt.ok}|${cnt.working}|${cnt.unchecked}|${cnt.bad}|${cnt.off}`;
    if (gmStatsSig !== nextStatsSig || !$('acct-stats').firstChild) {
      gmStatsSig = nextStatsSig;
      const nav = $('acct-stats');
      nav.replaceChildren();
      for (const [k, name] of [['all', '全部'], ['ok', '可用'], ['working', '进行中'], ['unchecked', '未检测'], ['bad', '异常'], ['off', '已停用']]) {
        if (k !== 'all' && !cnt[k]) continue;
        nav.append(Tk.btn(`${name} ${cnt[k]}`, () => { gmFilter = k; drawGM(); }, gmFilter === k ? 'on' : ''));
      }
    }

    const list = allEntries.filter(([, r]) => gmFilter === 'all' || gmBucket(r) === gmFilter);
    const shown = list.filter(([, r]) => S.hit(r.label, r.mask));
    const { pageItems, isLargePool } = typeof S.paginate === 'function'
      ? S.paginate('gemini', gmFilter, list, shown, { nav: $('acct-stats') })
      : { pageItems: list, isLargePool: false };
    const table = $('account-table'), head = table.tHead, body = table.tBodies[0];
    ensureGmTableHead(S, table, head);

    const enabledShown = shown.filter(([, r]) => !!r.enabled).length;
    const cbAll = head.querySelector('#gm-all');
    if (cbAll) {
      cbAll.checked = shown.length > 0 && enabledShown === shown.length;
      cbAll.indeterminate = enabledShown > 0 && enabledShown < shown.length;
      cbAll.onchange = () => {
        const want = cbAll.checked;
        const targets = shown
          .filter(([, r]) => !!r.enabled !== want)
          .map(([id, r]) => [id, !!r.enabled]);
        void toggleGmIds(targets, want);
      };
    }

    const liveIds = new Set(allEntries.map(([id]) => id));
    for (const id of gmRowCache.keys()) if (!liveIds.has(id)) gmRowCache.delete(id);
    S.pruneRowCache?.(gmRowCache, pageItems, isLargePool, ([id]) => id);

    if (!list.length) {
      gmRowCache.clear();
      const tr = el('tr', 'acct-empty-row'), td = el('td', 'muted', '还没有 Gemini Key');
      td.colSpan = 5;
      td.style.cssText = 'text-align:center;padding:24px';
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
      for (const [id, r] of pageItems) {
        const [text, cls] = gmStatus(r);
        const sig = [r.label, r.mask, r.enabled ? 1 : 0, r.state, text, cls, r.note || '', r.checkedAt || 0].join('|');
        let hit = gmRowCache.get(id);
        if (!hit || hit.sig !== sig) {
          const tr = el('tr');
          const td0 = el('td'), cb = el('input');
          cb.type = 'checkbox';
          cb.checked = !!r.enabled;
          cb.title = '勾选后参与 Gemini Key 轮询';
          cb.setAttribute('aria-label', '参与轮询：' + (r.label || r.mask || id));
          cb.onchange = () => { void toggleGmIds([[id, !cb.checked]], cb.checked); };
          td0.append(cb);
          tr.append(td0);

          tr.append(S.nameCell(r.label, '', r.label, async v => {
            const prev = gmStateCache?.keys?.[id]?.label;
            gmMutSeq += 1;
            if (gmStateCache?.keys?.[id]) {
              gmStateCache.keys[id].label = v;
              gmStateSig = computeGmStateSig(gmStateCache);
            }
            gmRowCache.delete(id);
            try {
              await gmCall('rename', { id, label: v });
            } catch (e) {
              gmMutSeq += 1;
              if (gmStateCache?.keys?.[id] && prev !== undefined) {
                gmStateCache.keys[id].label = prev;
                gmStateSig = computeGmStateSig(gmStateCache);
              }
              gmRowCache.delete(id);
              throw e;
            }
          }));

          const k = S.fixCell(el('td', 'mono muted', r.mask || '—'));
          k.style.fontSize = '12px';
          k.style.textAlign = 'left';
          tr.append(k);

          const stTd = S.fixCell(el('td', 'acct-status ' + cls, text));
          stTd.title = [r.note, r.checkedAt ? '检测于 ' + new Date(r.checkedAt).toLocaleString() : ''].filter(Boolean).join(' · ');
          tr.append(stTd);

          const isChecking = r.state === 'checking';
          const items = [
            {
              label: isChecking ? '检测中…' : '检测',
              disabled: isChecking,
              title: isChecking ? '正在检测该 Gemini Key…' : '单条检测该 Gemini Key 可用性',
              onClick: async () => {
                const prevState = r.state;
                gmMutSeq += 1;
                if (gmStateCache?.keys?.[id]) {
                  gmStateCache.keys[id].state = 'checking';
                  gmStateSig = computeGmStateSig(gmStateCache);
                  drawGM();
                }
                try {
                  await gmCall('test', { ids: [id] });
                  await revalidateGM();
                } catch (e) {
                  gmMutSeq += 1;
                  if (gmStateCache?.keys?.[id]) {
                    gmStateCache.keys[id].state = prevState;
                    gmStateSig = computeGmStateSig(gmStateCache);
                    drawGM();
                  }
                  toast(e.message, true);
                }
              }
            },
            {
              label: '删除',
              danger: true,
              title: '删除该 Gemini Key',
              onClick: async () => {
                if (await Tk.ask(`删除 ${r.label}？`, '删除', true)) {
                  await removeGmIds([id]);
                }
              }
            }
          ];
          tr.append(renderActionBar(S, items));
          if (hit && hit.el.parentNode === body) body.replaceChild(tr, hit.el);
          hit = { sig, el: tr, checkbox: cb };
          gmRowCache.set(id, hit);
        }
        if (hit.checkbox) hit.checkbox.checked = !!r.enabled;
        if (typeof S.setSearchText === 'function') S.setSearchText(hit.el, r.label, r.mask, id);
        else hit.el.dataset.searchText = [r.label, r.mask, id].filter(Boolean).join(' ').toLowerCase();
        hit.el.hidden = isLargePool ? false : !S.hit(r.label, r.mask);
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

    const enabledTotal = allEntries.filter(([, r]) => !!r.enabled).length;
    $('credit-total').textContent = `已选 ${enabledTotal} · 可用 ${cnt.ok} / ${cnt.all} 个`;
    const actSig = `${gmFilter}|${allEntries.length}|${shown.length}|${shown.map(([id]) => id).join(',')}`;
    S.renderActions(actSig, actWrap => {
      if (gmFilter === 'all') {
        actWrap.append(Tk.btn('＋ 添加 Key', gmImportDialog, 'primary sm'));
      } else if (gmFilter === 'bad' && shown.length) {
        const badIds = shown.map(([id]) => id);
        actWrap.append(
          Tk.btn(`清空此分类 (${shown.length})`, async () => {
            if (await Tk.ask(`删除异常的 ${badIds.length} 个 Key？`, '清空', true)) await removeGmIds(badIds);
          }, 'danger sm')
        );
      } else if (gmFilter === 'off' && shown.length) {
        const offTargets = shown.map(([id, r]) => [id, !!r.enabled]);
        const offIds = offTargets.map(([id]) => id);
        actWrap.append(
          Tk.btn(`全部启用 (${shown.length})`, async () => {
            if (await toggleGmIds(offTargets, true)) toast(`已启用 ${offIds.length} 个 Key`);
          }, 'primary sm'),
          Tk.btn(`清空此分类 (${shown.length})`, async () => {
            if (await Tk.ask(`删除未勾选的 ${offIds.length} 个 Key？`, '清空', true)) await removeGmIds(offIds);
          }, 'danger sm')
        );
      }
    });
  }

  async function revalidateGM() {
    if (gmRevalidating) {
      gmNeedRevalidate = true;
      return gmRevalidating;
    }
    gmRevalidating = (async () => {
      try {
        do {
          gmNeedRevalidate = false;
          const startMut = gmMutSeq;
          const next = await gmCall('state');
          if (startMut !== gmMutSeq) {
            gmNeedRevalidate = true;
            continue;
          }
          const nextSig = computeGmStateSig(next);
          const changed = !gmStateCache || nextSig !== gmStateSig;
          gmStateCache = next || { keys: {} };
          gmStateSig = computeGmStateSig(gmStateCache);
          if (changed && Tk.acctShared?.getPlatId() === 'gemini') {
            drawGM();
          }
        } while (gmNeedRevalidate);
      } catch (e) {
        if (!gmStateCache && Tk.acctShared?.getPlatId() === 'gemini') {
          toast(e.message, true);
        }
      } finally {
        gmRevalidating = null;
      }
    })();
    return gmRevalidating;
  }

  function renderGM(seq, opts = {}) {
    const S = Tk.acctShared;
    if (S.isStale?.(seq) || S.getPlatId() !== 'gemini') return;
    S.setHeader({ title: 'Gemini', help: 'Gemini API Key 池' });
    if (gmStateCache) drawGM();
    else drawGMLoading();
    if (!opts?.scrollOnly) void revalidateGM();
  }

  Tk.acctModules = Tk.acctModules || {};
  Tk.acctModules.gemini = {
    render: renderGM,
    onEnter: () => { gmFilter = 'all'; gmStatsSig = ''; gmActSig = ''; },
    evict: id => { gmRowCache.delete(id); },
    clearCache: () => { gmRowCache.clear(); gmStatsSig = ''; gmActSig = ''; }
  };
})();
