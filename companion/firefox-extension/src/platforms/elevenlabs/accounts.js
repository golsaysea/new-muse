/* 账号池模块 · ElevenLabs API Key 池（STS v2 锁音用） */
(() => {
  'use strict';
  const { $, el, X, toast } = Tk;
  const elCall = async (op, p = {}) => {
    const r = await browser.runtime.sendMessage({ type: 'bam.elevenlabs', op, ...p });
    if (!r?.ok) throw Error(r?.error || X.noBackend);
    return r.data;
  };
  let elFilter = 'all', elTimer = null, elStatsSig = '';
  let elStateCache = null, elStateSig = '', elRevalidating = null, elNeedRevalidate = false, elMutSeq = 0;
  const elRowCache = new Map();

  const computeElStateSig = st => (st ? JSON.stringify({ keys: st.keys || {}, totalRem: st.totalRem || 0 }) : '');
  function computeElTotalRem(st) {
    let sum = 0;
    for (const r of Object.values(st?.keys || {})) {
      if (r && r.enabled && r.state === 'ok' && Number(r.rem) > 0) sum += Number(r.rem);
    }
    return sum;
  }
  const renderActionBar = (S, items) => (
    typeof S.actionBar === 'function' ? S.actionBar(items) : S.actionCell({ primary: items, menu: [] })
  );

  browser.runtime.onMessage.addListener((m, sender) => {
    if (sender && sender.tab) return;
    if (m?.event === 'bam.elevenlabs.changed' && Tk.acctShared && Tk.acctShared.getPlatId() === 'elevenlabs') {
      clearTimeout(elTimer);
      elTimer = setTimeout(() => { void revalidateEL(); }, 250);
    }
  });

  const elBucket = r => r.state === 'checking' ? 'working' : !r.enabled ? 'off' : r.state === 'ok' ? 'ok' : r.state === 'unchecked' ? 'unchecked' : 'bad';
  function elStatus(r) {
    if (r.state === 'checking') return ['检测中…', 'wait'];
    if (!r.enabled) return ['已停用', ''];
    if (r.state === 'ok') return ['可用', 'ok'];
    if (r.state === 'exhausted') return ['额度已用完', 'wait'];
    if (r.state === 'cooldown') return [r.retryAt > Date.now() ? `冷却·${Tk.hhmm(r.retryAt)}` : '冷却结束', 'wait'];
    if (r.state === 'unchecked') return ['待检测', ''];
    return [r.note ? r.note.slice(0, 18) : '异常', 'bad'];
  }

  async function elImport(text) {
    try {
      const r = await elCall('import', { text });
      toast(`已添加 ${r.added} 个 ElevenLabs Key` + (r.dup ? `，跳过 ${r.dup} 个重复` : ''));
      elMutSeq += 1;
      void revalidateEL();
      if (r.ids?.length) {
        void (async () => {
          try { await elCall('test', { ids: r.ids }); } catch (_) {}
        })();
      }
      return true;
    } catch (e) { toast(e.message, true); return false; }
  }

  function elImportDialog() {
    const mask = el('div', 'ask-mask'), box = el('div', 'ask-box'), row = el('div', 'ask-row');
    box.style.maxWidth = '540px';
    const ta = el('textarea');
    ta.rows = 7; ta.spellcheck = false;
    ta.placeholder = '每行一个 sk_... Key（前面可写备注名），或直接选择 healthy_keys.json 批量导入';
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
    file.onchange = async () => {
      const f = file.files[0]; file.value = '';
      if (f && await elImport(await f.text())) close();
    };
    const ok = Tk.btn('导入', async () => {
      if (!ta.value.trim()) return toast('请粘贴 ElevenLabs Key 或选择 JSON 文件', true);
      ok.disabled = true;
      if (await elImport(ta.value)) close();
      else ok.disabled = false;
    }, 'primary');
    row.append(Tk.btn('选择 JSON / TXT', () => file.click()), el('span', 'grow'), Tk.btn(X.cancel, close), ok);
    box.append(el('h2', '', '添加 ElevenLabs Key'), ta, file, row);
    mask.append(box);
    mask.addEventListener('click', e => { if (e.target === mask) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.append(mask);
    ta.focus();
  }

  function ensureElTableHead(S, table, head) {
    if (table.dataset.kind !== 'el') {
      table.dataset.kind = 'el';
      table.style.tableLayout = 'fixed';
      head.replaceChildren();
    }
    if (!head.firstChild) {
      const hr = el('tr');
      const a = el('input');
      a.type = 'checkbox';
      a.id = 'el-all';
      a.title = '全选参与轮询';
      a.setAttribute('aria-label', '全选参与 ElevenLabs Key 轮询');
      const chkTh = S.checkTh(a, '参与');
      chkTh.style.width = '68px';
      hr.append(chkTh);
      for (const [h, w] of [['名称', 'clamp(180px,24%,300px)'], ['Key', '168px'], ['剩余字符', '136px'], ['状态', ''], ['操作', '140px']]) {
        const th = el('th', '', h);
        th.scope = 'col';
        if (w) th.style.width = w;
        hr.append(th);
      }
      head.append(hr);
    }
  }

  async function setElEnabled(targets, want) {
    if (!targets.length || !elStateCache?.keys) return false;
    elMutSeq += 1;
    const ids = [];
    for (const [id] of targets) {
      ids.push(id);
      if (elStateCache.keys[id]) elStateCache.keys[id].enabled = want;
    }
    elStateCache.totalRem = computeElTotalRem(elStateCache);
    elStateSig = computeElStateSig(elStateCache);
    drawEL();
    try {
      await elCall(want ? 'enable' : 'disable', { ids });
      return true;
    } catch (e) {
      elMutSeq += 1;
      if (elStateCache?.keys) {
        for (const [id, prev] of targets) {
          if (elStateCache.keys[id]) elStateCache.keys[id].enabled = prev;
        }
        elStateCache.totalRem = computeElTotalRem(elStateCache);
        elStateSig = computeElStateSig(elStateCache);
      }
      drawEL();
      toast(e.message, true);
      return false;
    }
  }

  async function removeElIds(ids) {
    if (!ids.length || !elStateCache?.keys) return false;
    const snaps = [];
    elMutSeq += 1;
    for (const id of ids) {
      if (elStateCache.keys[id]) {
        snaps.push([id, { ...elStateCache.keys[id] }]);
        delete elStateCache.keys[id];
      }
      elRowCache.delete(id);
    }
    elStateCache.totalRem = computeElTotalRem(elStateCache);
    elStateSig = computeElStateSig(elStateCache);
    drawEL();
    toast(ids.length > 1 ? `已删除 ${ids.length} 个 Key` : '已删除');
    try {
      await elCall('remove', { ids });
      return true;
    } catch (e) {
      elMutSeq += 1;
      if (elStateCache?.keys) {
        for (const [id, snap] of snaps) elStateCache.keys[id] = snap;
        elStateCache.totalRem = computeElTotalRem(elStateCache);
        elStateSig = computeElStateSig(elStateCache);
      }
      for (const [id] of snaps) elRowCache.delete(id);
      drawEL();
      toast(e.message, true);
      return false;
    }
  }

  function drawELLoading() {
    const S = Tk.acctShared;
    if (S.getPlatId() !== 'elevenlabs') return;
    const table = $('account-table'), head = table.tHead, body = table.tBodies[0];
    ensureElTableHead(S, table, head);
    if (!body.firstChild) {
      const tr = el('tr', 'acct-empty-row'), td = el('td', 'muted', '正在加载 ElevenLabs Key…');
      td.colSpan = 6;
      td.style.cssText = 'text-align:center;padding:24px';
      tr.append(td);
      body.replaceChildren(tr);
    }
  }

  function drawEL() {
    const S = Tk.acctShared;
    if (S.getPlatId() !== 'elevenlabs') return;
    const st = elStateCache || { keys: {}, totalRem: 0, estimatedMinutes: 0 };
    const elEntries = Object.entries(st.keys || {});
    const allEntries = S.sortNewestFirst
      ? S.sortNewestFirst(elEntries, ([id, a]) => ({ id, name: a.label || a.mask || id, createdAt: Number(a.createdAt || a.addedAt) || 0 }))
      : elEntries.sort(([, a], [, b]) => Tk.natural(a.label, b.label));

    const cnt = { all: allEntries.length, ok: 0, working: 0, unchecked: 0, bad: 0, off: 0 };
    for (const [, r] of allEntries) cnt[elBucket(r)]++;
    if (elFilter !== 'all' && !cnt[elFilter]) elFilter = 'all';
    const nextStatsSig = `${elFilter}|${cnt.all}|${cnt.ok}|${cnt.working}|${cnt.unchecked}|${cnt.bad}|${cnt.off}`;
    if (elStatsSig !== nextStatsSig || !$('acct-stats').firstChild) {
      elStatsSig = nextStatsSig;
      const nav = $('acct-stats');
      nav.replaceChildren();
      for (const [k, name] of [['all', '全部'], ['ok', '可用'], ['working', '进行中'], ['unchecked', '未检测'], ['bad', '异常'], ['off', '已停用']]) {
        if (k !== 'all' && !cnt[k]) continue;
        nav.append(Tk.btn(`${name} ${cnt[k]}`, () => { elFilter = k; drawEL(); }, elFilter === k ? 'on' : ''));
      }
    }

    const voiceOf = r => (r.voices || []).map(v => v.name).filter(Boolean).join(' ');
    const list = allEntries.filter(([, r]) => elFilter === 'all' || elBucket(r) === elFilter);
    const shown = list.filter(([, r]) => S.hit(r.label, r.mask, voiceOf(r)));
    const { pageItems, isLargePool } = typeof S.paginate === 'function'
      ? S.paginate('elevenlabs', elFilter, list, shown, { nav: $('acct-stats') })
      : { pageItems: list, isLargePool: false };
    const table = $('account-table'), head = table.tHead, body = table.tBodies[0];
    ensureElTableHead(S, table, head);

    const enabledShown = shown.filter(([, r]) => !!r.enabled).length;
    const cbAll = head.querySelector('#el-all');
    if (cbAll) {
      cbAll.checked = shown.length > 0 && enabledShown === shown.length;
      cbAll.indeterminate = enabledShown > 0 && enabledShown < shown.length;
      cbAll.onchange = () => {
        const want = cbAll.checked;
        const targets = shown
          .filter(([, r]) => !!r.enabled !== want)
          .map(([id, r]) => [id, !!r.enabled]);
        void setElEnabled(targets, want);
      };
    }

    const liveIds = new Set(allEntries.map(([id]) => id));
    for (const id of elRowCache.keys()) if (!liveIds.has(id)) elRowCache.delete(id);
    S.pruneRowCache?.(elRowCache, pageItems, isLargePool, ([id]) => id);

    if (!list.length) {
      elRowCache.clear();
      const tr = el('tr', 'acct-empty-row'), td = el('td', 'muted', '还没有 ElevenLabs Key（点击右上角「＋ 添加 Key」支持批量粘贴或导入 healthy_keys.json）');
      td.colSpan = 6;
      td.style.cssText = 'text-align:center;padding:24px';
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
      for (const [id, r] of pageItems) {
        const remTxt = r.rem != null ? `${S.int(r.rem)}${r.limit ? ` / ${S.int(r.limit)}` : ''}` : '—';
        const [stText, stCls] = elStatus(r);
        const sig = JSON.stringify([r.label, r.mask, !!r.enabled, r.state, r.rem, r.limit, r.note, r.checkedAt || 0]);
        let row = elRowCache.get(id);
        if (!row || row.sig !== sig) {
          const tr = el('tr');
          const td0 = el('td');
          const cb = el('input');
          cb.type = 'checkbox';
          cb.checked = !!r.enabled;
          cb.title = '勾选后参与 ElevenLabs Key 轮询';
          cb.setAttribute('aria-label', '参与轮询：' + (r.label || r.mask || id));
          cb.onchange = () => { void setElEnabled([[id, !cb.checked]], cb.checked); };
          td0.append(cb);
          tr.append(td0);

          tr.append(S.nameCell(r.label || r.mask, '', r.label || r.mask, async name => {
            const prev = elStateCache?.keys?.[id]?.label;
            elMutSeq += 1;
            if (elStateCache?.keys?.[id]) {
              elStateCache.keys[id].label = name;
              elStateSig = computeElStateSig(elStateCache);
            }
            elRowCache.delete(id);
            try {
              await elCall('rename', { id, name });
            } catch (e) {
              elMutSeq += 1;
              if (elStateCache?.keys?.[id] && prev !== undefined) {
                elStateCache.keys[id].label = prev;
                elStateSig = computeElStateSig(elStateCache);
              }
              elRowCache.delete(id);
              throw e;
            }
          }));

          const tdKey = S.fixCell(el('td', 'mono muted', r.mask || '—'));
          tdKey.style.fontSize = '12px';
          tdKey.style.textAlign = 'left';
          tr.append(tdKey);

          const tdRem = S.fixCell(el('td', 'num', remTxt));
          tdRem.style.textAlign = 'left';
          tdRem.style.fontVariantNumeric = 'tabular-nums';
          if (r.checkedAt) tdRem.title = '检测于 ' + new Date(r.checkedAt).toLocaleString();
          tr.append(tdRem);

          const tdSt = S.fixCell(el('td', 'acct-status ' + stCls, stText));
          if (r.note) tdSt.title = r.note;
          tr.append(tdSt);

          const isChecking = r.state === 'checking';
          const items = [
            {
              label: isChecking ? '检测中…' : '检测额度',
              disabled: isChecking,
              title: isChecking ? '正在检测该 ElevenLabs Key 额度…' : '单条检测该 ElevenLabs Key 剩余字符额度',
              onClick: async () => {
                const prevState = r.state;
                elMutSeq += 1;
                if (elStateCache?.keys?.[id]) {
                  elStateCache.keys[id].state = 'checking';
                  elStateSig = computeElStateSig(elStateCache);
                  drawEL();
                }
                toast('已开始检测额度');
                try {
                  const res = await elCall('test', { ids: [id] });
                  if (res && res.keys) {
                    elMutSeq += 1;
                    elStateCache = {
                      keys: res.keys,
                      totalRem: res.totalRem ?? computeElTotalRem(res),
                      estimatedMinutes: res.estimatedMinutes ?? 0
                    };
                    elStateSig = computeElStateSig(elStateCache);
                    if (Tk.acctShared?.getPlatId() === 'elevenlabs') drawEL();
                  } else {
                    await revalidateEL();
                  }
                } catch (e) {
                  elMutSeq += 1;
                  if (elStateCache?.keys?.[id]) {
                    elStateCache.keys[id].state = prevState;
                    elStateSig = computeElStateSig(elStateCache);
                    drawEL();
                  }
                  toast(e.message, true);
                }
              }
            },
            {
              label: '删除',
              danger: true,
              title: '删除该 ElevenLabs Key',
              onClick: async () => {
                if (await Tk.ask(`删除 ${r.label || r.mask}？`, '删除', true)) {
                  await removeElIds([id]);
                }
              }
            }
          ];
          tr.append(renderActionBar(S, items));
          if (row && row.tr.parentNode === body) body.replaceChild(tr, row.tr);
          row = { tr, sig, checkbox: cb };
          elRowCache.set(id, row);
        }
        if (row.checkbox) row.checkbox.checked = !!r.enabled;
        const vTxt = voiceOf(r);
        if (typeof S.setSearchText === 'function') S.setSearchText(row.tr, r.label, r.mask, vTxt, id);
        else row.tr.dataset.searchText = [r.label, r.mask, vTxt, id].filter(Boolean).join(' ').toLowerCase();
        row.tr.hidden = isLargePool ? false : !S.hit(r.label, r.mask, vTxt);
        rows.push(row.tr);
      }
      if (typeof S.mountRows === 'function') {
        S.mountRows(body, rows, 6);
      } else {
        const frag = document.createDocumentFragment();
        for (const tr of rows) frag.append(tr);
        body.replaceChildren(frag);
      }
    }

    const enabledTotal = allEntries.filter(([, r]) => !!r.enabled).length;
    const totalRem = computeElTotalRem(st);
    $('credit-total').textContent = `已选 ${enabledTotal} · 可用 ${cnt.ok} · 剩余 ${S.int(totalRem)} 字符`;
    const actSig = `${elFilter}|${allEntries.length}|${shown.length}|${shown.map(([id]) => id).join(',')}`;
    S.renderActions(actSig, actWrap => {
      if (elFilter === 'all') {
        actWrap.append(Tk.btn('＋ 添加 Key', elImportDialog, 'primary sm'));
      } else if (elFilter === 'bad' && shown.length) {
        const badIds = shown.map(([id]) => id);
        actWrap.append(
          Tk.btn(`清空此分类 (${shown.length})`, async () => {
            if (await Tk.ask(`删除异常的 ${badIds.length} 个 Key？`, '清空', true)) await removeElIds(badIds);
          }, 'danger sm')
        );
      } else if (elFilter === 'off' && shown.length) {
        const offTargets = shown.map(([id, r]) => [id, !!r.enabled]);
        const offIds = offTargets.map(([id]) => id);
        actWrap.append(
          Tk.btn(`全部启用 (${shown.length})`, async () => {
            if (await setElEnabled(offTargets, true)) toast(`已启用 ${offIds.length} 个 Key`);
          }, 'primary sm'),
          Tk.btn(`清空此分类 (${shown.length})`, async () => {
            if (await Tk.ask(`删除未勾选的 ${offIds.length} 个 Key？`, '清空', true)) await removeElIds(offIds);
          }, 'danger sm')
        );
      }
    });
  }

  async function revalidateEL() {
    if (elRevalidating) {
      elNeedRevalidate = true;
      return elRevalidating;
    }
    elRevalidating = (async () => {
      try {
        do {
          elNeedRevalidate = false;
          const startMut = elMutSeq;
          const next = await elCall('state');
          if (startMut !== elMutSeq) {
            elNeedRevalidate = true;
            continue;
          }
          const nextSig = computeElStateSig(next);
          const changed = !elStateCache || nextSig !== elStateSig;
          elStateCache = next || { keys: {}, totalRem: 0, estimatedMinutes: 0 };
          elStateSig = computeElStateSig(elStateCache);
          if (changed && Tk.acctShared?.getPlatId() === 'elevenlabs') {
            drawEL();
          }
        } while (elNeedRevalidate);
      } catch (e) {
        if (!elStateCache && Tk.acctShared?.getPlatId() === 'elevenlabs') {
          toast(e.message, true);
        }
      } finally {
        elRevalidating = null;
      }
    })();
    return elRevalidating;
  }

  function renderEL(seq, opts = {}) {
    const S = Tk.acctShared;
    if (S.isStale?.(seq) || S.getPlatId() !== 'elevenlabs') return;
    S.setHeader({ title: 'ElevenLabs', help: 'ElevenLabs API Key 池（STS v2 锁音用）' });
    if (elStateCache) drawEL();
    else drawELLoading();
    if (!opts?.scrollOnly) void revalidateEL();
  }

  Tk.acctModules = Tk.acctModules || {};
  Tk.acctModules.elevenlabs = {
    render: renderEL,
    evict: id => { elRowCache.delete(id); },
    clearCache() { elRowCache.clear(); elStatsSig = ''; },
    onEnter() { elStatsSig = ''; }
  };
})();
