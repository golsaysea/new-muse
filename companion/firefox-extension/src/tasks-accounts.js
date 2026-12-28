/* Account pool shell: platform switcher, search, config backup/restore, shared row helpers.
 * Per-platform implementations live in src/platforms/<platform>/accounts.js and register on Tk.acctModules. */
(() => {
  'use strict';
  const { $, el, X, call, toast } = Tk;
  Tk.acctModules = Tk.acctModules || {};

  let platId = Tk.store.get('acctPlat', 'flow');
  let query = '';
  let focusContainerId = '';
  let pendingFocusContainerId = '';
  let autoQueryFromFocus = false;
  let renaming = false;
  let wired = false;
  let msgWired = false;

  const PLAT_META = {
    flow: { id: 'flow', label: 'Flow', googleOnly: true },
    flow_paid: { id: 'flow_paid', label: 'Flow 付费', googleOnly: true },
    vids: { id: 'vids', label: 'Vids', googleOnly: true },
    dreamina: { id: 'dreamina', label: 'Dreamina', googleOnly: false },
    muses: { id: 'muses', label: 'Muse', googleOnly: false },
    heygen: { id: 'heygen', label: 'HeyGen', googleOnly: false },
    runninghub: { id: 'runninghub', label: 'RunningHub', googleOnly: false },
    colab: { id: 'colab', label: 'Colab', googleOnly: true },
    dola: { id: 'dola', label: 'Dola', googleOnly: false },
    higgsfield: { id: 'higgsfield', label: 'Higgsfield', googleOnly: false },
    gpt: { id: 'gpt', label: 'ChatGPT', googleOnly: false }
  };

  const PLAT_ICONS = {
    flow: 'icons/platforms/flow.png',
    flow_paid: 'icons/platforms/flow.png',
    vids: 'icons/platforms/vids.png',
    dreamina: 'icons/platforms/dreamina.png',
    muses: 'icons/platforms/muses.png',
    heygen: 'icons/platforms/heygen.png',
    runninghub: 'icons/platforms/runninghub.png',
    colab: 'icons/platforms/colab.png',
    gpt: 'icons/platforms/gpt.png'
  };

  function canonPlat(id) {
    const raw = String(id || '').trim().toLowerCase();
    if (raw === 'muse' || raw === 'muse_image' || raw === 'muses_image') return 'muses';
    if (raw === 'nanobanana') return 'flow';
    if (raw === 'flow-paid') return 'flow_paid';
    return raw;
  }

  function platLabel(id) {
    const cid = canonPlat(id);
    if (cid === 'all') return '全部容器';
    return PLAT_META[cid]?.label || Tk.plat?.(cid)?.name || String(id || '');
  }

  let renderSeq = 0;
  let dlgSeq = 0;

  function wireModalDialog({ mask, box, titleEl, isBusy, onClose }) {
    const prevFocus = (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement)
      ? document.activeElement
      : null;
    if (titleEl) {
      if (!titleEl.id) titleEl.id = `bam-acct-dlg-title-${++dlgSeq}`;
      box.setAttribute('aria-labelledby', titleEl.id);
    }
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.tabIndex = -1;
    const getFocusables = () => [...box.querySelectorAll(
      'button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])'
    )].filter(n => !n.hidden && !n.closest('[hidden]') && n.getClientRects().length > 0);
    const onKey = e => {
      if (e.isComposing || e.keyCode === 229) return;
      const masks = document.querySelectorAll('.ask-mask');
      if (masks.length && masks[masks.length - 1] !== mask) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!isBusy || !isBusy()) onClose();
        return;
      }
      if (e.key === 'Tab') {
        const list = getFocusables();
        if (!list.length) {
          e.preventDefault();
          box.focus();
          return;
        }
        const first = list[0];
        const last = list[list.length - 1];
        const active = document.activeElement;
        if (e.shiftKey) {
          if (active === first || !box.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last || !box.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    mask.addEventListener('click', e => {
      if (e.target === mask && (!isBusy || !isBusy())) onClose();
    });
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      mask.remove();
      if (prevFocus && prevFocus.isConnected) {
        try { prevFocus.focus({ preventScroll: true }); } catch (_) {}
      }
    };
  }

  const W_CHECK = '68px', W_NAME = '18%', W_STATE = '11%';
  const COLS = [['账号', W_NAME], ['积分', '11%'], ['状态', W_STATE], ['操作', '']];
  const int = n => Math.floor(Number(n) || 0);
  function hit(...xs) {
    if (platId === 'all' && focusContainerId && autoQueryFromFocus) {
      const idSet = new Set(getAllContainersList().map(c => c.id));
      if (xs.some(x => String(x || '') === focusContainerId)) return true;
      if (xs.some(x => idSet.has(String(x || '')))) return false;
    }
    return !query || xs.some(x => String(x || '').toLowerCase().includes(query));
  }
  const mailOf = a => (a && a.email ? `（${a.email}）` : '');
  const fixCell = td => { td.style.cssText = 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis'; return td; };

  function parseContainerNo(meta) {
    if (!meta || typeof meta !== 'object') return 0;
    const id = String(meta.id || meta.cookieStoreId || '');
    const m = /^firefox-container-(\d+)$/i.exec(id);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 0) return n;
    }
    const raw = meta.containerNo;
    if (raw !== undefined && raw !== null && raw !== '') {
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0) return n;
    }
    const m2 = /(\d+)$/.exec(id);
    if (m2) {
      const n = Number(m2[1]);
      if (Number.isFinite(n) && n > 0) return n;
    }
    return 0;
  }

  function compareNewestFirst(aMeta, bMeta) {
    const a = aMeta && typeof aMeta === 'object' ? aMeta : {};
    const b = bMeta && typeof bMeta === 'object' ? bMeta : {};
    const ca = Number(a.createdAt);
    const cb = Number(b.createdAt);
    const hasCa = Number.isFinite(ca) && ca > 0;
    const hasCb = Number.isFinite(cb) && cb > 0;
    if (hasCa && hasCb && ca !== cb) return cb - ca;
    const na = parseContainerNo(a);
    const nb = parseContainerNo(b);
    if (na !== nb) return nb - na;
    const nameA = String(a.name ?? a.label ?? a.id ?? '');
    const nameB = String(b.name ?? b.label ?? b.id ?? '');
    const cmpName = typeof Tk.natural === 'function'
      ? Tk.natural(nameA, nameB)
      : nameA.localeCompare(nameB, undefined, { numeric: true, sensitivity: 'base' });
    if (cmpName !== 0) return cmpName;
    return String(a.id ?? '').localeCompare(String(b.id ?? ''));
  }

  function sortNewestFirst(list, getMeta) {
    if (!Array.isArray(list)) return [];
    if (list.length <= 1) return [...list];
    const containerById = new Map();
    const allCont = Array.isArray(Tk.data?.allContainers) ? Tk.data.allContainers : [];
    for (const c of allCont) {
      if (c && c.id) containerById.set(c.id, c);
    }
    const extract = typeof getMeta === 'function'
      ? getMeta
      : item => (Array.isArray(item) && item.length >= 2 && typeof item[0] === 'string'
        ? { ...(item[1] && typeof item[1] === 'object' ? item[1] : {}), id: item[1]?.id || item[0] }
        : (item && typeof item === 'object' ? item : { id: String(item ?? ''), name: String(item ?? '') }));
    const enriched = list.map(item => {
      const raw = extract(item) || {};
      const id = String(raw.id || raw.cookieStoreId || '');
      const c = id ? containerById.get(id) : null;
      const rawCreated = Number(raw.createdAt);
      const cCreated = Number(c?.createdAt);
      const createdAt = (Number.isFinite(rawCreated) && rawCreated > 0)
        ? rawCreated
        : ((Number.isFinite(cCreated) && cCreated > 0) ? cCreated : 0);
      const containerNo = raw.containerNo || c?.containerNo || '';
      const name = String(raw.name ?? raw.label ?? c?.name ?? c?.label ?? id);
      return { item, meta: { id, name, createdAt, containerNo } };
    });
    enriched.sort((x, y) => compareNewestFirst(x.meta, y.meta));
    return enriched.map(x => x.item);
  }

  function checkTh(cb, labelText = '参与') {
    const th = document.createElement('th');
    th.scope = 'col';
    th.style.width = W_CHECK;
    const lbl = el('label', 'th-chk-wrap');
    if (cb) lbl.append(cb);
    lbl.append(el('span', '', labelText));
    th.append(lbl);
    return th;
  }

  function closeActionPopover() {}

  function opBtnClass(item) {
    if (item.danger) return 'acct-op del';
    const cls = String(item.cls || '').split(/\s+/).filter(Boolean);
    if (cls.some(c => c === 'hi' || c === 'primary' || c === 'ok')) return 'acct-op hi';
    if (cls.some(c => c === 'muted') || /^(标记不能用|重置额度|重置本月额度|停用|暂停)$/.test(String(item.label || ''))) {
      return 'acct-op muted';
    }
    return 'acct-op';
  }

  function actionCell({ primary = [], menu = [] } = {}) {
    const td = el('td', 'acct-ops-cell');
    const bar = el('div', 'acct-ops-bar');
    const seen = new Set();
    const items = [];
    for (const item of [...(Array.isArray(primary) ? primary : []), ...(Array.isArray(menu) ? menu : [])]) {
      if (!item || item.divider) continue;
      const key = String(item.label || '');
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      items.push(item);
    }
    items.forEach((item, idx) => {
      if (idx > 0) {
        const div = el('span', 'acct-op-div');
        div.setAttribute('aria-hidden', 'true');
        bar.append(div);
      }
      const b = el('button', opBtnClass(item), item.label || '');
      b.type = 'button';
      if (item.title) b.title = item.title;
      if (item.ariaLabel) b.setAttribute('aria-label', item.ariaLabel);
      if (item.disabled) b.disabled = true;
      b.onclick = ev => {
        ev.stopPropagation();
        if (!b.disabled && !item.disabled && typeof item.onClick === 'function') item.onClick(ev);
      };
      bar.append(b);
    });
    td.append(bar);
    return td;
  }

  function clearCaches() {
    for (const mod of Object.values(Tk.acctModules)) {
      if (mod && typeof mod.clearCache === 'function') mod.clearCache();
    }
  }

  function evictAll(id) {
    if (!id) return;
    for (const mod of Object.values(Tk.acctModules)) {
      if (mod && typeof mod.evict === 'function') mod.evict(id);
    }
  }

  function setSearchText(tr, ...parts) {
    if (!tr) return;
    tr.dataset.searchText = parts.filter(Boolean).join(' ').toLowerCase();
  }

  function syncSearchEmptyRow(body, visibleCount, colSpan = 6) {
    if (!body) return;
    let emptyRow = body.querySelector?.('.acct-search-empty-row') || null;
    const hasData = [...(body.rows || [])].some(r =>
      !r.classList?.contains('acct-empty-row')
      && !r.classList?.contains('acct-search-empty-row')
      && !r.classList?.contains('acct-virt-spacer')
    );
    if (hasData && visibleCount === 0) {
      if (!emptyRow) {
        emptyRow = el('tr', 'acct-search-empty-row');
        const td = el('td', 'muted');
        td.colSpan = Math.max(1, Number(colSpan) || 6);
        td.style.cssText = 'text-align:center;padding:24px';
        td.textContent = '无匹配账号';
        emptyRow.append(td);
        body.append(emptyRow);
      } else {
        const td = emptyRow.firstElementChild;
        if (td) td.colSpan = Math.max(1, Number(colSpan) || 6);
        if (emptyRow.parentNode === body && emptyRow !== body.lastElementChild) body.append(emptyRow);
      }
      emptyRow.hidden = false;
    } else if (emptyRow) {
      emptyRow.hidden = true;
    }
  }

  const ACCT_ROW_HEIGHT = 40;
  const ACCT_VIRT_THRESHOLD = 120;
  const ACCT_OVERSCAN = 12;
  const ACCT_MAX_MOUNTED = 60;
  const ACCT_CACHE_MAX = 240;
  let lastRenderedLargePool = false;
  const virtState = {
    key: '',
    platKey: '',
    total: 0,
    startIdx: 0,
    endIdx: 0,
    topPx: 0,
    botPx: 0,
    isLargePool: false,
    isVirtualized: false,
    renderSeq: -1
  };
  let virtScrollWiredWrap = null;
  let virtScrollRaf = 0;
  let virtResizeObserver = null;
  let virtSliceSeq = 0;

  function computeVirtWindow(total, tableWrap) {
    if (total <= ACCT_VIRT_THRESHOLD) {
      return { startIdx: 0, endIdx: total, topPx: 0, botPx: 0, isVirtualized: false };
    }
    const viewH = Math.max(240, Number(tableWrap?.clientHeight) || 600);
    const scrollTop = Math.max(0, Number(tableWrap?.scrollTop) || 0);
    const visCount = Math.min(48, Math.max(12, Math.ceil(viewH / ACCT_ROW_HEIGHT)));
    const overscan = Math.min(ACCT_OVERSCAN, Math.max(4, Math.floor((ACCT_MAX_MOUNTED - visCount) / 2)));
    const firstVis = Math.max(0, Math.min(total - 1, Math.floor(scrollTop / ACCT_ROW_HEIGHT)));
    let startIdx = Math.max(0, firstVis - overscan);
    let endIdx = Math.min(total, startIdx + visCount + overscan * 2);
    if (endIdx - startIdx > ACCT_MAX_MOUNTED) endIdx = startIdx + ACCT_MAX_MOUNTED;
    if (endIdx === total && endIdx - startIdx < Math.min(total, visCount + overscan)) {
      startIdx = Math.max(0, total - Math.min(total, visCount + overscan));
    }
    const topPx = startIdx * ACCT_ROW_HEIGHT;
    const botPx = Math.max(0, (total - endIdx) * ACCT_ROW_HEIGHT);
    return { startIdx, endIdx, topPx, botPx, isVirtualized: true };
  }

  function scheduleVirtScrollRender() {
    if (virtScrollRaf) return;
    const raf = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame
      : fn => setTimeout(fn, 0);
    virtScrollRaf = raf(() => {
      virtScrollRaf = 0;
      if (!virtState.isVirtualized || virtState.total <= ACCT_VIRT_THRESHOLD) return;
      const wrap = $('account-table')?.closest?.('.table-wrap');
      if (!wrap) return;
      const nextWin = computeVirtWindow(virtState.total, wrap);
      if (nextWin.startIdx !== virtState.startIdx || nextWin.endIdx !== virtState.endIdx) {
        render({ scrollOnly: true });
      }
    });
  }

  function ensureVirtScrollWired(tableWrap) {
    if (!tableWrap || virtScrollWiredWrap === tableWrap) return;
    if (virtScrollWiredWrap) {
      virtScrollWiredWrap.removeEventListener('scroll', scheduleVirtScrollRender);
      virtResizeObserver?.unobserve?.(virtScrollWiredWrap);
    }
    virtScrollWiredWrap = tableWrap;
    tableWrap.addEventListener('scroll', scheduleVirtScrollRender, { passive: true });
    if (typeof ResizeObserver === 'function') {
      if (!virtResizeObserver) {
        virtResizeObserver = new ResizeObserver(() => {
          scheduleVirtScrollRender();
        });
      }
      virtResizeObserver.observe(tableWrap);
    }
  }

  function makeAcctVirtSpacerRow(colSpan) {
    const tr = el('tr', 'acct-virt-spacer');
    tr.setAttribute('aria-hidden', 'true');
    const td = el('td');
    td.colSpan = Math.max(1, Number(colSpan) || 6);
    td.style.height = '0px';
    tr.append(td);
    return tr;
  }

  function mountRows(body, rows, colSpan = 6) {
    if (!body) return;
    if (virtState.renderSeq !== -1 && virtState.renderSeq !== renderSeq) return;
    const list = Array.isArray(rows) ? rows : [];
    const oldEmpty = body.querySelector?.('.acct-empty-row');
    if (oldEmpty) oldEmpty.remove();
    const searchEmpty = body.querySelector?.('.acct-search-empty-row');
    if (searchEmpty) searchEmpty.remove();

    const useVirt = virtState.isVirtualized && virtState.renderSeq === renderSeq && list.length > 0;
    let finalNodes = list;
    if (useVirt) {
      if (!body._virtTopSpacer) body._virtTopSpacer = makeAcctVirtSpacerRow(colSpan);
      if (!body._virtBotSpacer) body._virtBotSpacer = makeAcctVirtSpacerRow(colSpan);
      const topSp = body._virtTopSpacer;
      const botSp = body._virtBotSpacer;
      const span = Math.max(1, Number(colSpan) || 6);
      if (topSp.firstChild) {
        topSp.firstChild.colSpan = span;
        topSp.firstChild.style.height = `${virtState.topPx}px`;
      }
      topSp.hidden = virtState.topPx <= 0;
      if (botSp.firstChild) {
        botSp.firstChild.colSpan = span;
        botSp.firstChild.style.height = `${virtState.botPx}px`;
      }
      botSp.hidden = virtState.botPx <= 0;
      finalNodes = [topSp, ...list, botSp];
    } else {
      if (body._virtTopSpacer?.parentNode === body) body._virtTopSpacer.remove();
      if (body._virtBotSpacer?.parentNode === body) body._virtBotSpacer.remove();
    }

    if (!body.firstChild) {
      if (finalNodes.length) {
        if (typeof document.createDocumentFragment === 'function') {
          const frag = document.createDocumentFragment();
          for (const tr of finalNodes) frag.append(tr);
          body.append(frag);
        } else {
          body.append(...finalNodes);
        }
      }
    } else {
      let cursor = body.firstChild;
      for (let i = 0; i < finalNodes.length; i++) {
        const tr = finalNodes[i];
        if (tr === cursor) {
          cursor = cursor.nextSibling;
        } else if (!cursor) {
          if (typeof document.createDocumentFragment === 'function') {
            const frag = document.createDocumentFragment();
            for (let j = i; j < finalNodes.length; j++) frag.append(finalNodes[j]);
            body.append(frag);
          } else {
            body.append(...finalNodes.slice(i));
          }
          break;
        } else {
          body.insertBefore(tr, cursor);
        }
      }
      while (cursor) {
        const nxt = cursor.nextSibling;
        cursor.remove();
        cursor = nxt;
      }
    }
    let visibleCount = 0;
    for (const tr of list) if (!tr.hidden) visibleCount++;
    syncSearchEmptyRow(body, visibleCount, colSpan);
  }

  function paginate(platKey, filterKey, allFiltered, matchedVisible, { nav = $('acct-stats') } = {}) {
    const stalePager = nav?.querySelector?.('.all-pager');
    if (stalePager) stalePager.remove();

    const listAll = Array.isArray(allFiltered) ? allFiltered : [];
    const listVis = Array.isArray(matchedVisible) ? matchedVisible : listAll;
    const isLargePool = listAll.length > ACCT_VIRT_THRESHOLD || listVis.length > ACCT_VIRT_THRESHOLD;
    lastRenderedLargePool = isLargePool;

    const tableWrap = $('account-table')?.closest?.('.table-wrap') || null;
    ensureVirtScrollWired(tableWrap);

    const key = `${String(platKey || platId || 'default')}|${String(filterKey || '')}|${query}`;
    if (virtState.key !== key) {
      virtState.key = key;
      virtState.startIdx = 0;
      virtState.endIdx = 0;
      if (tableWrap) tableWrap.scrollTop = 0;
    }

    const total = listVis.length;
    const win = computeVirtWindow(total, tableWrap);
    virtState.platKey = String(platKey || platId || 'default');
    virtState.total = total;
    virtState.startIdx = win.startIdx;
    virtState.endIdx = win.endIdx;
    virtState.topPx = win.topPx;
    virtState.botPx = win.botPx;
    virtState.isLargePool = isLargePool;
    virtState.isVirtualized = win.isVirtualized;
    virtState.renderSeq = renderSeq;
    virtState.sliceSeq = ++virtSliceSeq;

    const pageItems = !isLargePool
      ? listAll
      : (win.isVirtualized ? listVis.slice(win.startIdx, win.endIdx) : listVis);

    if (win.isVirtualized && typeof Object.defineProperty === 'function') {
      Object.defineProperty(pageItems, '_virtSlice', {
        value: {
          sliceSeq: virtState.sliceSeq,
          renderSeq,
          startIdx: win.startIdx,
          endIdx: win.endIdx,
          topPx: win.topPx,
          botPx: win.botPx
        },
        configurable: true
      });
    }

    return {
      pageItems,
      startIdx: win.startIdx,
      endIdx: win.endIdx,
      total,
      topPx: win.topPx,
      botPx: win.botPx,
      pageIdx: 0,
      pageCount: 1,
      isLargePool,
      isVirtualized: win.isVirtualized,
      pageSize: ACCT_MAX_MOUNTED
    };
  }

  function resetPagination(platKey) {
    if (!platKey || virtState.platKey === String(platKey)) {
      virtState.key = '';
      virtState.total = 0;
      virtState.startIdx = 0;
      virtState.endIdx = 0;
      virtState.topPx = 0;
      virtState.botPx = 0;
      virtState.isLargePool = false;
      virtState.isVirtualized = false;
      virtState.renderSeq = -1;
    }
  }

  function pruneRowCache(cache, pageItems, isLargePool, getId, maxEntries = ACCT_CACHE_MAX) {
    if (!cache || !isLargePool || cache.size <= maxEntries) return;
    const keep = new Set();
    for (const item of pageItems) {
      const id = getId(item);
      if (id != null) keep.add(id);
    }
    for (const k of cache.keys()) {
      if (!keep.has(k)) cache.delete(k);
      if (cache.size <= maxEntries) break;
    }
  }

  function applySearchFilterInPlace() {
    const table = $('account-table');
    const tbody = table?.tBodies?.[0];
    if (!tbody) {
      render();
      return;
    }
    const dataRows = [...tbody.rows].filter(r =>
      !r.classList.contains('acct-empty-row')
      && !r.classList.contains('acct-search-empty-row')
      && !r.classList.contains('acct-virt-spacer')
    );
    if (!dataRows.length) {
      render();
      return;
    }
    let visibleCount = 0;
    for (const tr of dataRows) {
      const hay = String(tr.dataset.searchText != null ? tr.dataset.searchText : (tr.textContent || '')).toLowerCase();
      const matched = !query || hay.includes(query);
      tr.hidden = !matched;
      if (matched) visibleCount++;
    }
    const colSpan = Math.max(1, table?.tHead?.rows?.[0]?.cells?.length || 6);
    syncSearchEmptyRow(tbody, visibleCount, colSpan);
  }

  function getPlatArraysForPatch(pid) {
    const d = Tk.data || {};
    const out = [];
    if (pid === 'vids' && Array.isArray(d.vidsAccounts)) out.push(d.vidsAccounts);
    else if (pid === 'flow_paid') {
      if (Array.isArray(d.flowPaidAccounts)) out.push(d.flowPaidAccounts);
      if (Array.isArray(d.flowPaid?.accounts)) out.push(d.flowPaid.accounts);
    } else if (pid === 'muses') {
      if (Array.isArray(d.musesAccounts)) out.push(d.musesAccounts);
      if (Array.isArray(d.muses?.accounts)) out.push(d.muses.accounts);
    } else if (pid === 'heygen') {
      if (Array.isArray(d.heygenAccounts)) out.push(d.heygenAccounts);
      if (Array.isArray(d.heygen?.accounts)) out.push(d.heygen.accounts);
    } else if (pid === 'dreamina' && Array.isArray(d.dmAccounts)) out.push(d.dmAccounts);
    else if (pid === 'colab' && Array.isArray(d.colab?.accounts)) out.push(d.colab.accounts);
    else if (pid === 'dola' && Array.isArray(d.dolaAccounts)) out.push(d.dolaAccounts);
    else if (pid === 'higgsfield' && Array.isArray(d.hfAccounts)) out.push(d.hfAccounts);
    else if (pid === 'runninghub') {
      if (Array.isArray(d.rhAccounts)) out.push(d.rhAccounts);
    }
    return out;
  }

  function patchLocalAccountName(id, name) {
    const d = Tk.data || {};
    const patches = [];
    const acc = d.accounts && d.accounts[id];
    if (acc && typeof acc === 'object') {
      const prev = acc.name;
      acc.name = name;
      patches.push(() => { acc.name = prev; });
    }
    const allCont = Array.isArray(d.allContainers) ? d.allContainers : [];
    for (const c of allCont) {
      if (c && c.id === id) {
        const hadName = 'name' in c;
        const hadLabel = 'label' in c;
        const prevN = c.name;
        const prevL = c.label;
        c.name = name;
        if (hadLabel) c.label = name;
        patches.push(() => {
          if (hadName) c.name = prevN; else delete c.name;
          if (hadLabel) c.label = prevL;
        });
      }
    }
    const platLists = [
      d.vidsAccounts, d.flowPaidAccounts, d.flowPaid?.accounts,
      d.musesAccounts, d.muses?.accounts,
      d.heygenAccounts, d.heygen?.accounts,
      d.dmAccounts, d.colab?.accounts,
      Array.isArray(d.rhAccounts) ? d.rhAccounts : null,
      d.dolaAccounts, d.hfAccounts
    ];
    for (const list of platLists) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (item && item.id === id) {
          const prevN = item.name;
          const hadLabel = 'label' in item;
          const prevL = item.label;
          item.name = name;
          if (hadLabel) item.label = name;
          patches.push(() => {
            item.name = prevN;
            if (hadLabel) item.label = prevL;
          });
        }
      }
    }
    if (d.gptAccounts && d.gptAccounts[id]) {
      const ga = d.gptAccounts[id];
      const prevN = ga.name;
      ga.name = name;
      patches.push(() => { ga.name = prevN; });
    }
    if (d.rh?.accounts && d.rh.accounts[id]) {
      const ra = d.rh.accounts[id];
      const prevN = ra.name;
      ra.name = name;
      patches.push(() => { ra.name = prevN; });
    }
    evictAll(id);
    return () => {
      for (let i = patches.length - 1; i >= 0; i--) patches[i]();
      evictAll(id);
    };
  }

  function patchContainerPlatforms(ids, pid, add) {
    const d = Tk.data || {};
    const targetPid = canonPlat(pid);
    const patches = [];
    const cMap = new Map();
    if (Array.isArray(d.allContainers)) {
      for (const c of d.allContainers) if (c && c.id) cMap.set(c.id, c);
    }
    const platArrays = getPlatArraysForPatch(targetPid);
    for (const id of ids) {
      const c = cMap.get(id);
      if (c) {
        const had = Array.isArray(c.platforms);
        const prev = had ? [...c.platforms] : c.platforms;
        const next = had ? c.platforms.map(canonPlat).filter(Boolean) : [];
        if (add) {
          if (!next.includes(targetPid)) next.push(targetPid);
        } else {
          const idx = next.indexOf(targetPid);
          if (idx >= 0) next.splice(idx, 1);
        }
        c.platforms = next;
        patches.push(() => { c.platforms = prev; });
      }
      const acc = d.accounts && d.accounts[id];
      if (acc && typeof acc === 'object') {
        const had = Array.isArray(acc.platforms);
        const prev = had ? [...acc.platforms] : acc.platforms;
        if (had) {
          const next = acc.platforms.map(canonPlat).filter(Boolean);
          if (add) {
            if (!next.includes(targetPid)) next.push(targetPid);
          } else {
            const idx = next.indexOf(targetPid);
            if (idx >= 0) next.splice(idx, 1);
          }
          acc.platforms = next;
          patches.push(() => { acc.platforms = prev; });
        }
      }
      if (add) {
        const meta = c || acc || {};
        for (const arr of platArrays) {
          if (!arr.some(x => x && x.id === id)) {
            const stub = {
              id,
              name: meta.name || meta.label || id,
              email: meta.email || '',
              enabled: true
            };
            arr.push(stub);
            patches.push(() => {
              const i = arr.indexOf(stub);
              if (i >= 0) arr.splice(i, 1);
            });
          }
        }
      }
      evictAll(id);
    }
    return () => {
      for (let i = patches.length - 1; i >= 0; i--) patches[i]();
      for (const id of ids) evictAll(id);
    };
  }

  function nameCell(text, extra, current, save) {
    const td = el('td', 'nm-cell'), box = el('div', 'nm-box'), span = el('span', 'nm-text', text + (extra || ''));
    td.title = text + (extra || '');
    const pen = el('button', 'nm-edit', '✎'); pen.type = 'button'; pen.title = '重命名';
    const setPenLabel = n => pen.setAttribute('aria-label', `重命名 ${n || text}`);
    setPenLabel(current);
    const edit = e => {
      if (e) e.stopPropagation();
      renaming = true;
      const inp = el('input', 'nm-input'); inp.type = 'text'; inp.value = current; inp.maxLength = 60;
      inp.setAttribute('aria-label', `重命名账号 ${current || text}`);
      let done = false;
      const finish = async (ok, restoreFocus = false) => {
        if (done) return;
        done = true;
        inp.disabled = true;
        let saveTask = null;
        const prev = current;
        let nextName = current;
        try {
          const v = inp.value.trim();
          if (ok && v && v !== current) {
            nextName = v;
            current = v;
            saveTask = Promise.resolve(save(v));
            toast('已改名');
          }
          span.textContent = nextName + (extra || ''); td.title = nextName + (extra || '');
          setPenLabel(nextName);
          const keep = [...box.children].filter(ch => ch !== inp && ch !== span && ch !== pen);
          box.replaceChildren(span, pen, ...keep);
        } finally { renaming = false; }
        render();
        if (restoreFocus && pen.isConnected) {
          try { pen.focus({ preventScroll: true }); } catch (_) {}
        }
        if (saveTask) {
          try {
            await saveTask;
          } catch (err) {
            current = prev;
            span.textContent = prev + (extra || ''); td.title = prev + (extra || '');
            setPenLabel(prev);
            toast(err.message || String(err), true);
            render();
          }
        }
      };
      inp.onkeydown = ev => {
        if (ev.isComposing || ev.keyCode === 229) return;
        if (ev.key === 'Enter') { ev.preventDefault(); void finish(true, true); }
        else if (ev.key === 'Escape') { ev.preventDefault(); void finish(false, true); }
      };
      inp.onblur = () => { void finish(true, false); };
      box.replaceChildren(inp); inp.focus(); inp.select();
    };
    pen.onclick = edit; span.ondblclick = edit;
    box.append(span, pen); td.append(box);
    return td;
  }

  const renameAcct = async (id, v) => {
    const rollback = patchLocalAccountName(id, v);
    try {
      await Tk.engine('account.rename', { id, label: v });
    } catch (err) {
      rollback();
      throw err;
    }
  };

  function ensureActionWrap() {
    let actWrap = $('acct-login-actions');
    if (!actWrap) {
      actWrap = el('span', 'acct-act-wrap');
      actWrap.id = 'acct-login-actions';
      const head = $('acct-pane-head') || $('credit-total')?.parentElement;
      if (head) head.append(actWrap);
    }
    return actWrap;
  }

  function renderActions(sig, buildFn) {
    const actWrap = ensureActionWrap();
    const nextSig = String(sig ?? '');
    if (actWrap.dataset.sig === nextSig && actWrap.firstChild) return actWrap;
    actWrap.dataset.sig = nextSig;
    actWrap.replaceChildren();
    if (typeof buildFn === 'function') buildFn(actWrap);
    return actWrap;
  }

  function setHeader({ title = '', subTabs = null, help = '' } = {}) {
    const titleEl = $('acct-pane-title');
    if (titleEl && titleEl.textContent !== title) titleEl.textContent = title;
    const subEl = $('acct-pane-sub');
    if (subEl) {
      const hasSub = Array.isArray(subTabs) && subTabs.length > 0;
      subEl.hidden = !hasSub;
      if (hasSub) {
        const sig = subTabs.map(t => `${t.id}:${t.active ? 1 : 0}:${t.label}`).join('|');
        if (subEl.dataset.sig !== sig) {
          subEl.dataset.sig = sig;
          subEl.replaceChildren(...subTabs.map(t => {
            const b = el('button', t.active ? 'on' : '', t.label || '');
            b.type = 'button';
            b.setAttribute('aria-pressed', t.active ? 'true' : 'false');
            if (typeof t.onClick === 'function') b.onclick = t.onClick;
            return b;
          }));
        }
      } else if (subEl.dataset.sig) {
        delete subEl.dataset.sig;
        subEl.replaceChildren();
      }
    }
    const helpBtn = $('acct-help-btn');
    if (helpBtn) {
      helpBtn.hidden = !help;
      helpBtn.title = help || '';
      helpBtn.onclick = help ? () => toast(help) : null;
    }
    const helpEl = $('acct-help');
    if (helpEl) helpEl.hidden = true;
  }

  async function deleteAccounts(list, isClear, onDeleted) {
    // Never delete an account that is working, or whose task still has to fetch its video from that account's project.
    const KEEP = new Set(['running', 'resume', 'downloading']);
    const pending = new Set((Tk.data.tasks || []).filter(t => KEEP.has(t.status) && t.account).map(t => t.account));
    const kept = list.filter(([id, a]) => a && (a.busy || pending.has(id)));
    list = list.filter(([id, a]) => a && !a.busy && !pending.has(id));
    if (!list.length) return toast(kept.length ? `这 ${kept.length} 个账号正在工作或还有待下载的视频，先不能删` : '没有可删除的账号', true);
    const names = list.map(([, a]) => a.name);
    const shown = names.length > 6 ? names.slice(0, 6).join('、') + ` 等 ${names.length} 个` : names.join('、');
    const skip = kept.length ? `\n另有 ${kept.length} 个账号正在工作或还有待下载的视频，会跳过不删。` : '';
    const head = isClear ? `清空账号池：删除 ${names.length} 个账号（${shown}）？` : `删除 ${shown}？`;
    if (!await Tk.ask(`${head}容器和登录数据会一起删除，不能恢复。${skip}`, '删除', true)) return;
    try {
      const r = await Tk.engine('account.delete', { ids: list.map(([id]) => id), confirmed: true });
      const n = r && Array.isArray(r.deleted) ? r.deleted.length : list.length;
      const bad = r && Array.isArray(r.failures) ? r.failures.length : 0;
      clearCaches();
      if (typeof onDeleted === 'function') onDeleted(list.map(([id]) => id));
      toast(`已删除 ${n} 个账号` + (bad ? `，${bad} 个没删掉` : '') + (kept.length ? `，跳过 ${kept.length} 个` : ''), !!bad);
    } catch (e) { toast('删除失败：' + (e.message || e), true); }
    await Tk.refresh();
  }

  function getAllContainersList() {
    if (Array.isArray(Tk.data?.allContainers) && Tk.data.allContainers.length) {
      return Tk.data.allContainers.filter(c => c && c.id && c.recycled !== true);
    }
    const map = Tk.data?.accounts && typeof Tk.data.accounts === 'object' ? Tk.data.accounts : {};
    return Object.entries(map)
      .filter(([, a]) => a && a.recycled !== true)
      .map(([id, a]) => ({ ...a, id: a.id || id }));
  }

  function getSidebarGroupList(containers = getAllContainersList()) {
    if (Array.isArray(Tk.data?.sidebarGroups) && Tk.data.sidebarGroups.length) {
      return Tk.data.sidebarGroups
        .filter(g => g && g.id && g.name)
        .map(g => ({ id: String(g.id), name: String(g.name) }));
    }
    const seen = new Map();
    for (const c of containers) {
      const gid = String(c?.groupId || '_ungrouped');
      const gname = String(c?.groupName || (gid === '_ungrouped' ? '未分组' : gid)).trim() || '未分组';
      if (!seen.has(gid)) seen.set(gid, gname);
    }
    if (!seen.has('_ungrouped')) seen.set('_ungrouped', '未分组');
    return [...seen.entries()].map(([id, name]) => ({ id, name }));
  }

  function resolveAuthType(acct) {
    const raw = String(acct?.effectiveAuthType || acct?.authType || '').trim().toLowerCase();
    if (raw === 'google') return 'google';
    if (raw === 'third_party_email' || raw === 'email' || raw === 'email_pwd' || raw === 'email_otp') {
      return 'third_party_email';
    }
    const lt = String(acct?.loginType || '').trim().toLowerCase();
    if (lt === 'google') return 'google';
    if (lt === 'email_pwd' || lt === 'email' || lt === 'otp' || lt === 'email_otp') {
      return 'third_party_email';
    }
    const email = String(acct?.email || '').trim().toLowerCase();
    if (email && email.includes('@')) {
      const domain = email.split('@').pop();
      if (domain === 'gmail.com' || domain === 'googlemail.com') return 'google';
      if (/^(outlook|hotmail|live|icloud|me|yahoo|proton|protonmail|qq|163|126|foxmail|sina|sohu|yandex|mail|gmx|zoho)\./i.test(domain)) {
        return 'third_party_email';
      }
    }
    return 'unknown';
  }

  function typeBadge(acct, opts = {}) {
    if (opts?.interactive !== true) return null;
    const onToggle = typeof opts?.onToggle === 'function' ? opts.onToggle : null;
    const effRaw = String(acct?.effectiveAuthType || '').trim().toLowerCase();
    const isGoogle = effRaw === 'google' || (!effRaw && resolveAuthType(acct) === 'google');
    const meta = isGoogle
      ? { cls: 'google', text: 'Google', tip: 'Google 账号（支持全平台含 Flow / Vids / Colab）' }
      : { cls: 'email', text: '第三方', tip: '第三方账号（支持 Muse / HeyGen / ChatGPT / Dreamina 等非 Google 专属平台）' };
    const btn = el('button', `acct-type-pill is-interactive ${meta.cls}`, meta.text);
    btn.type = 'button';
    const nextAuth = isGoogle ? 'third_party_email' : 'google';
    btn.title = `${meta.tip} · 点击切换为${nextAuth === 'google' ? ' Google 账号' : '第三方账号'}`;
    btn.setAttribute('aria-label', `${meta.text}，点击切换账号类型`);
    btn.onclick = async ev => {
      ev.stopPropagation();
      if (onToggle) {
        await onToggle(nextAuth, acct, ev);
        return;
      }
      if (!acct?.id) return;
      btn.disabled = true;
      try {
        await Tk.engine('account.setAuthType', { ids: [acct.id], authType: nextAuth });
        toast(`已将「${acct.name || acct.label || acct.id}」设为${nextAuth === 'google' ? ' Google 账号' : '第三方账号'}`);
        clearCaches();
        await Tk.refresh();
      } catch (e) {
        toast(e.message || String(e), true);
      } finally {
        if (btn.isConnected) btn.disabled = false;
      }
    };
    return btn;
  }

  async function unlinkAccount(targetPlatId, id, name) {
    const pid = canonPlat(targetPlatId);
    const label = platLabel(pid);
    const fallbackName = name || Tk.data?.accounts?.[id]?.name || getAllContainersList().find(c => c.id === id)?.name || id;
    const rollback = patchContainerPlatforms([id], pid, false);
    toast(`已将「${fallbackName}」移出 ${label}（容器与其他平台数据保留）`);
    render();
    try {
      await Tk.engine('account.unlinkPlatform', { ids: [id], platformId: pid });
    } catch (e) {
      rollback();
      render();
      toast('移出失败：' + (e.message || e), true);
    }
  }

  async function openLinkContainersDialog(targetPlatId, opts = {}) {
    const pid = canonPlat(targetPlatId);
    const meta = PLAT_META[pid] || { id: pid, label: platLabel(pid), googleOnly: false };
    const googleOnly = opts?.googleOnly !== undefined ? Boolean(opts.googleOnly) : Boolean(meta.googleOnly);
    const hasExplicitLinked = Array.isArray(opts?.linkedIds);
    const linkedSet = new Set(hasExplicitLinked ? opts.linkedIds : []);
    const onConfirm = typeof opts?.onConfirm === 'function' ? opts.onConfirm : null;

    if (!Array.isArray(Tk.data?.allContainers) && typeof Tk.refresh === 'function') {
      await Tk.refresh().catch(() => {});
    }

    const mappedContainers = getAllContainersList().map(c => ({
      ...c,
      name: c.name || c.label || c.id,
      email: c.email || '',
      groupId: c.groupId || '_ungrouped',
      auth: resolveAuthType(c),
      alreadyLinked: hasExplicitLinked
        ? linkedSet.has(c.id)
        : (Array.isArray(c.platforms) && c.platforms.map(canonPlat).includes(pid))
    }));
    const containers = [
      ...sortNewestFirst(mappedContainers.filter(c => !c.alreadyLinked)),
      ...sortNewestFirst(mappedContainers.filter(c => c.alreadyLinked))
    ];

    const groups = getSidebarGroupList(containers);
    const groupNameById = new Map(groups.map(g => [g.id, g.name]));
    let hiddenThirdParty = 0;
    const eligible = [];
    for (const c of containers) {
      if (googleOnly && c.auth === 'third_party_email') {
        hiddenThirdParty++;
        continue;
      }
      eligible.push({
        ...c,
        groupName: c.groupName || groupNameById.get(c.groupId) || '未分组'
      });
    }

    const mask = el('div', 'ask-mask');
    const box = el('div', 'ask-box acct-link-box');
    const titleEl = el('h2', '', `关联已有容器到 ${meta.label}`);

    const filterRow = el('div', 'acct-link-filters');
    const searchInp = el('input');
    searchInp.type = 'search';
    searchInp.placeholder = '搜索容器名称或邮箱';
    searchInp.autocomplete = 'off';
    searchInp.spellcheck = false;

    const grpSel = el('select');
    grpSel.setAttribute('aria-label', '按侧边栏分组筛选');
    grpSel.append(Object.assign(el('option', '', '全部分组'), { value: '__all__' }));
    for (const g of groups) {
      grpSel.append(Object.assign(el('option', '', g.name), { value: g.id }));
    }

    const typeSel = el('select');
    typeSel.setAttribute('aria-label', '按账号类型筛选');
    typeSel.append(Object.assign(el('option', '', googleOnly ? '全部兼容类型' : '全部类型'), { value: '__all__' }));
    typeSel.append(Object.assign(el('option', '', 'Google'), { value: 'google' }));
    if (!googleOnly) typeSel.append(Object.assign(el('option', '', '第三方'), { value: 'third_party_email' }));

    filterRow.append(searchInp, grpSel, typeSel);

    const selBar = el('div', 'acct-link-bar');
    const selAllLbl = el('label', 'acct-link-selall');
    const selAllCb = el('input');
    selAllCb.type = 'checkbox';
    selAllLbl.append(selAllCb, el('span', '', '全选当前列表'));
    const countSpan = el('span', '', '已选 0 个');
    selBar.append(selAllLbl, countSpan);

    const listEl = el('div', 'acct-link-list');
    const noteEl = hiddenThirdParty > 0
      ? el('p', 'acct-link-note', `已自动隐藏 ${hiddenThirdParty} 个第三方邮箱容器（${meta.label} 仅支持 Google 账号）`)
      : null;

    const selected = new Set();
    let busy = false;
    let closed = false;
    let teardown = null;
    const close = () => {
      if (closed) return;
      closed = true;
      if (teardown) teardown();
      else mask.remove();
    };

    const row = el('div', 'ask-row');
    const cancelBtn = Tk.btn(X.cancel, () => { if (!busy) close(); });
    const confirmBtn = Tk.btn('确认关联', async () => {
      if (!selected.size || busy) return;
      const ids = [...selected];
      const eligibleIdSet = new Set(eligible.map(c => c.id));
      const optIds = ids.filter(id => eligibleIdSet.has(id));
      const rollback = patchContainerPlatforms(optIds, pid, true);
      close();
      render();
      toast(`已关联 ${optIds.length} 个容器到 ${meta.label}`);
      try {
        const res = await Tk.engine('account.linkPlatform', { ids, platformId: pid });
        const skippedN = Array.isArray(res?.skipped) ? res.skipped.length : (Number(res?.skipped) || 0);
        if (skippedN > 0) {
          const linkedN = Array.isArray(res?.linked)
            ? res.linked.length
            : (Number.isFinite(Number(res?.linked)) ? Number(res.linked) : Math.max(0, ids.length - skippedN));
          toast(`已关联 ${linkedN} 个容器到 ${meta.label}（跳过 ${skippedN} 个不兼容容器）`);
        }
        if (onConfirm) await onConfirm(ids, res);
      } catch (e) {
        rollback();
        render();
        toast('关联失败：' + (e.message || e), true);
      }
    }, 'primary');
    confirmBtn.disabled = true;
    row.append(cancelBtn, confirmBtn);

    function currentFiltered() {
      const q = searchInp.value.trim().toLowerCase();
      const gid = grpSel.value;
      const tf = typeSel.value;
      return eligible.filter(c => {
        if (gid !== '__all__' && c.groupId !== gid) return false;
        if (tf !== '__all__' && c.auth !== tf) return false;
        if (q && !c.name.toLowerCase().includes(q) && !c.email.toLowerCase().includes(q)) return false;
        return true;
      });
    }

    function syncCounts(visibleRows) {
      const selectable = visibleRows.filter(c => !c.alreadyLinked);
      let checkedVis = 0;
      for (const c of selectable) if (selected.has(c.id)) checkedVis++;
      selAllCb.disabled = selectable.length === 0;
      selAllCb.checked = selectable.length > 0 && checkedVis === selectable.length;
      selAllCb.indeterminate = checkedVis > 0 && checkedVis < selectable.length;
      countSpan.textContent = `已选 ${selected.size} 个`;
      confirmBtn.disabled = busy || selected.size === 0;
      if (!busy) confirmBtn.textContent = selected.size ? `确认关联 (${selected.size})` : '确认关联';
    }

    function renderList() {
      const visible = currentFiltered();
      listEl.replaceChildren();
      if (!visible.length) {
        const msg = eligible.length
          ? '没有匹配当前筛选条件的容器'
          : (hiddenThirdParty > 0 ? `暂无兼容的 Google 容器（已隐藏 ${hiddenThirdParty} 个第三方邮箱）` : '暂无可关联的容器');
        listEl.append(el('div', 'acct-link-empty', msg));
        syncCounts(visible);
        return;
      }
      const frag = document.createDocumentFragment();
      for (const c of visible) {
        const rowEl = el('div', 'acct-link-row' + (c.alreadyLinked ? ' is-linked' : (selected.has(c.id) ? ' is-selected' : '')));
        const cb = el('input');
        cb.type = 'checkbox';
        cb.checked = c.alreadyLinked || selected.has(c.id);
        cb.disabled = c.alreadyLinked;
        cb.setAttribute('aria-label', `选择容器 ${c.name}`);

        const main = el('div', 'acct-link-main');
        main.append(el('span', 'acct-link-name', c.name));
        if (c.email) main.append(el('span', 'acct-link-email', c.email));
        const grpBadge = el('span', 'acct-link-grp', c.groupName);
        const tBadge = typeBadge(c);
        rowEl.append(cb, main, grpBadge);
        if (tBadge) rowEl.append(tBadge);
        if (c.alreadyLinked) rowEl.append(el('span', 'acct-link-badge', '已关联'));

        const toggleRow = checked => {
          if (c.alreadyLinked || busy) return;
          if (checked) selected.add(c.id);
          else selected.delete(c.id);
          cb.checked = checked;
          rowEl.classList.toggle('is-selected', checked);
          syncCounts(visible);
        };
        cb.onchange = () => toggleRow(cb.checked);
        rowEl.onclick = ev => {
          if (c.alreadyLinked || busy || ev.target === cb) return;
          toggleRow(!selected.has(c.id));
        };
        frag.append(rowEl);
      }
      listEl.append(frag);
      syncCounts(visible);
    }

    selAllCb.onchange = () => {
      const visible = currentFiltered();
      for (const c of visible) {
        if (c.alreadyLinked) continue;
        if (selAllCb.checked) selected.add(c.id);
        else selected.delete(c.id);
      }
      renderList();
    };
    searchInp.oninput = renderList;
    grpSel.onchange = renderList;
    typeSel.onchange = renderList;

    box.append(titleEl, filterRow, selBar, listEl);
    if (noteEl) box.append(noteEl);
    box.append(row);
    mask.append(box);
    teardown = wireModalDialog({ mask, box, titleEl, isBusy: () => busy, onClose: close });
    document.body.append(mask);
    renderList();
    searchInp.focus();
  }

  async function openImportDialog(optsOrEvent = {}) {
    const opts = (optsOrEvent && typeof optsOrEvent === 'object' && !(optsOrEvent instanceof Event) && !('currentTarget' in optsOrEvent))
      ? optsOrEvent
      : {};
    if (Tk.ensureVaultUnlocked && !(await Tk.ensureVaultUnlocked())) return;
    let sidebarGroups = Array.isArray(Tk.data?.sidebarGroups) && Tk.data.sidebarGroups.length
      ? Tk.data.sidebarGroups.map(g => ({ id: String(g.id), name: String(g.name) }))
      : null;
    if (!sidebarGroups) {
      const snap = await Tk.engine('snapshot').catch(() => null);
      if (Array.isArray(snap?.groups) && snap.groups.length) {
        sidebarGroups = snap.groups.map(g => ({ id: String(g.id), name: String(g.name) }));
      } else {
        sidebarGroups = getSidebarGroupList();
      }
    }
    const mask = el('div', 'ask-mask'), box = el('div', 'ask-box'), row = el('div', 'ask-row');
    box.style.maxWidth = '560px';
    const title = el('h2', '', X.acctImportTitle);
    const cleanImportHelp = String(X.acctImportHelp || '').replace(/\s*\/\s*CSV/gi, '');
    const help = el('p', 'muted small', cleanImportHelp + '（统一加密存入 KeePass 密码库并自动一对一绑定容器）');
    const ta = el('textarea');
    ta.rows = 7; ta.spellcheck = false; ta.placeholder = X.acctImportPh;
    const pickFile = el('input'); pickFile.type = 'file'; pickFile.accept = '.kdbx,.xml,.txt,.json'; pickFile.hidden = true;
    let pendingKdbxFile = null;
    const promptKdbxCredentials = fileName => new Promise(resolve => {
      const kmask = el('div', 'ask-mask'), kbox = el('div', 'ask-box cfg-box'), krow = el('div', 'ask-row');
      const ktitle = el('h2', '', `读取外部 KeePass：${fileName}`);
      let ksettled = false;
      let kteardown = null;
      const kclose = v => {
        if (ksettled) return;
        ksettled = true;
        if (kteardown) kteardown();
        else kmask.remove();
        resolve(v);
      };
      const kpw = el('input'); kpw.type = 'password'; kpw.autocomplete = 'current-password'; kpw.placeholder = '输入该外部 .kdbx 文件密码（无密码可留空）';
      const pwLbl = el('label', 'field'); pwLbl.append(el('span', '', '外部 .kdbx 密码'), kpw);
      let keyBuf = null;
      const kfInput = el('input'); kfInput.type = 'file'; kfInput.accept = '.key,.keyx,*/*'; kfInput.hidden = true;
      const kfName = el('span', 'muted small cfg-file', '未选择密钥文件（可选）');
      kfInput.onchange = async () => {
        const kf = kfInput.files?.[0];
        kfInput.value = '';
        if (!kf) return;
        try {
          keyBuf = await kf.arrayBuffer();
          kfName.textContent = kf.name;
          kfName.classList.remove('muted');
        } catch (err) {
          toast('读取密钥文件失败：' + (err.message || err), true);
        }
      };
      const kfRow = el('div', 'row cfg-pick');
      kfRow.append(Tk.btn('选择密钥文件 (.key/.keyx)', () => kfInput.click(), 'sm'), kfName, kfInput);
      const kok = Tk.btn('解密并读取', () => kclose({ password: kpw.value, keyfileBuffer: keyBuf }), 'primary');
      kpw.addEventListener('keydown', e => { if (e.isComposing || e.keyCode === 229) return; if (e.key === 'Enter') { e.preventDefault(); kok.click(); } });
      krow.append(el('span', 'grow'), Tk.btn(X.cancel, () => kclose(null)), kok);
      kbox.append(ktitle, el('p', 'muted small', '完全在本机内存中解密合并入当前 KeePass 密码库，不会上传任何服务器。'), pwLbl, kfRow, krow);
      kmask.append(kbox);
      kteardown = wireModalDialog({ mask: kmask, box: kbox, titleEl: ktitle, isBusy: () => false, onClose: () => kclose(null) });
      document.body.append(kmask);
      kpw.focus();
    });
    const toB64 = u8 => {
      const CHUNK = 0x8000, parts = [];
      for (let i = 0; i < u8.length; i += CHUNK) parts.push(String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK)));
      return btoa(parts.join(''));
    };
    const loadImportFile = async f => {
      if (!f) return;
      const ext = f.name.toLowerCase().split('.').pop();
      if (ext === 'csv') {
        toast('已移除 CSV 格式，请使用 .kdbx、KeePass XML 或纯文本 (.txt) 格式', true);
        return;
      }
      try {
        const buf = await f.arrayBuffer();
        const bytes = new Uint8Array(buf);
        const isKdbx = ext === 'kdbx' || (bytes.length >= 8 && bytes[0] === 0x03 && bytes[1] === 0xd9 && bytes[2] === 0xa2 && bytes[3] === 0x9a);
        const KP = window.BAMKeePass;
        if (isKdbx) {
          const creds = await promptKdbxCredentials(f.name);
          if (!creds) return;
          pendingKdbxFile = {
            fileName: f.name,
            fileBase64: toB64(bytes),
            filePassword: creds.password || '',
            fileKeyfileBase64: creds.keyfileBuffer ? toB64(new Uint8Array(creds.keyfileBuffer)) : ''
          };
          if (KP) {
            toast('正在本机读取 KeePass 数据库…');
            const res = await KP.importKeePassFile({ fileName: f.name, buffer: bytes, password: creds.password, keyfileBuffer: creds.keyfileBuffer });
            ta.value = res.text || `[已载入 KeePass 文件：${f.name}]`;
            toast(`已从 ${f.name} 读取 ${res.total} 个条目`);
          } else {
            ta.value = `[已载入 KeePass 文件：${f.name}]`;
          }
          return;
        }
        pendingKdbxFile = null;
        if (KP && ext === 'xml') {
          const res = await KP.importKeePassFile({ fileName: f.name, buffer: bytes, password: '', keyfileBuffer: null });
          if (res.format !== 'plain' && res.total) {
            ta.value = res.text;
            toast(`已从 ${f.name} 解析 ${res.total} 个账号（含 2FA ${res.withOtp} 个）`);
            return;
          }
        }
        ta.value = new TextDecoder('utf-8').decode(bytes);
        toast(`已载入 ${f.name}`);
      } catch (e) {
        toast(`读取 ${f.name} 失败：` + (e.message || e), true);
      }
    };
    pickFile.onchange = () => {
      const f = pickFile.files?.[0];
      pickFile.value = '';
      if (f) void loadImportFile(f);
    };
    box.addEventListener('dragover', e => {
      if (e.dataTransfer?.types?.includes?.('Files')) e.preventDefault();
    });
    box.addEventListener('drop', e => {
      const f = e.dataTransfer?.files?.[0];
      if (!f) return;
      e.preventDefault();
      void loadImportFile(f);
    });
    ta.addEventListener('input', () => { pendingKdbxFile = null; });
    const fileRow = el('div', 'row'); fileRow.style.margin = '6px 0 8px';
    fileRow.append(Tk.btn('选择文件 / KeePass (.kdbx/.xml)', () => pickFile.click(), 'sm', '支持直接导入 KeePass .kdbx 数据库、KeePass XML、TXT 或 JSON 文件'), pickFile);
    const prefixField = el('label', 'field');
    prefixField.append(el('span', '', X.acctImportPrefix));
    const prefixInput = el('input');
    prefixInput.type = 'text'; prefixInput.placeholder = '账号';
    prefixField.append(prefixInput);

    const activePlat = opts.platformId || (platId === 'flow' && Tk.store.get('flowAcctSub', 'free') === 'paid' ? 'flow_paid' : platId);
    const canonActive = activePlat && activePlat !== 'all' ? canonPlat(activePlat) : '';
    const linkablePlat = Boolean(canonActive && PLAT_META[canonActive]);

    const inlineRow = el('div', 'acct-import-row');
    const grpField = el('label', 'field');
    grpField.append(el('span', '', '侧边栏分组'));
    const grpSel = el('select');
    const seenNames = new Set();
    const grpOpts = [];
    for (const g of sidebarGroups) {
      if (!g || !g.name || seenNames.has(g.name)) continue;
      seenNames.add(g.name);
      grpOpts.push({ value: g.id === '_ungrouped' ? '_ungrouped' : g.name, label: g.name });
    }
    if (!seenNames.has('未分组')) grpOpts.unshift({ value: '_ungrouped', label: '未分组' });
    if (!seenNames.has('Google')) grpOpts.push({ value: 'Google', label: 'Google' });
    for (const o of grpOpts) grpSel.append(Object.assign(el('option', '', o.label), { value: o.value }));
    const matchRe = canonActive === 'heygen' ? /^heygen$/i
      : canonActive === 'muses' ? /^muses?$/i
        : canonActive === 'dreamina' ? /^dreamina$/i
          : canonActive === 'colab' ? /^colab$/i
            : canonActive === 'flow_paid' ? /^flow\s*(?:付费|付費|paid)$/i
              : canonActive === 'higgsfield' ? /^higgsfield$/i
                : canonActive === 'dola' ? /^dola$/i
                  : null;
    const matchedOpt = (matchRe && grpOpts.find(o => matchRe.test(o.label)))
      || grpOpts.find(o => /^google$/i.test(o.label))
      || grpOpts[0];
    if (matchedOpt) grpSel.value = matchedOpt.value;
    grpField.append(grpSel);

    const authField = el('label', 'field');
    authField.append(el('span', '', '账号类型'));
    const authSel = el('select');
    for (const [val, text] of [['auto', '自动识别'], ['google', 'Google'], ['third_party_email', '第三方邮箱']]) {
      authSel.append(Object.assign(el('option', '', text), { value: val }));
    }
    authField.append(authSel);
    inlineRow.append(grpField, authField);

    const rh = activePlat === 'runninghub';
    const isDola = activePlat === 'dola';
    const isGpt = activePlat === 'gpt';
    const isHeyGen = canonActive === 'heygen';
    const isVids = canonActive === 'vids';
    const isFlowFree = canonActive === 'flow';
    const isFlowPaid = canonActive === 'flow_paid';
    const supportsImportAutoLogin = rh || isDola || isGpt || isHeyGen || isVids || isFlowFree || isFlowPaid;
    const autoWrap = el('label', 'row small');
    autoWrap.style.margin = '8px 0 14px';
    const autoCb = el('input'); autoCb.type = 'checkbox';
    autoCb.checked = supportsImportAutoLogin && !isHeyGen && !isVids;
    authSel.onchange = () => {
      if (authSel.value === 'third_party_email' && !rh && !isDola && !isGpt) autoCb.checked = false;
    };
    const autoLoginLabel = rh
      ? '导入后立即自动登录 RunningHub'
      : isDola
        ? '导入后立即自动登录 Dola'
        : isGpt
          ? '导入后立即自动登录 ChatGPT'
          : isHeyGen
            ? '导入后立即自动登录 HeyGen'
            : isVids
              ? '导入后立即自动登录 Google Vids'
              : isFlowPaid
                ? '导入后立即自动登录 Flow 付费并检测 0 点通道'
                : X.acctImportAutoLogin;
    autoWrap.append(autoCb, el('span', '', autoLoginLabel));
    if (!supportsImportAutoLogin) autoWrap.hidden = true;

    let impClosed = false;
    let impBusy = false;
    let impTeardown = null;
    const close = () => {
      if (impClosed) return;
      impClosed = true;
      if (impTeardown) impTeardown();
      else mask.remove();
    };
    const cancelBtn = Tk.btn(X.cancel, () => { if (!impBusy) close(); });
    const okBtn = Tk.btn(X.acctImportConfirm, async () => {
      const text = ta.value.replace(/[\u200B-\u200D\uFEFF\u2060]/g, '').trim();
      if (!pendingKdbxFile && !text) { toast(X.importEmpty, true); return; }
      impBusy = true;
      okBtn.disabled = true;
      cancelBtn.disabled = true;
      const chosenGroup = grpSel.value;
      const isUngrouped = chosenGroup === '_ungrouped';
      const chosenAuth = authSel.value;
      const delegateKeepassAutoLogin = autoCb.checked && (rh || isDola || isFlowFree);
      try {
        const kpRes = await browser.runtime.sendMessage({
          type: 'bam.keepass',
          op: 'batchImportText',
          fileName: pendingKdbxFile ? pendingKdbxFile.fileName : '',
          fileBase64: pendingKdbxFile ? pendingKdbxFile.fileBase64 : '',
          filePassword: pendingKdbxFile ? pendingKdbxFile.filePassword : '',
          fileKeyfileBase64: pendingKdbxFile ? pendingKdbxFile.fileKeyfileBase64 : '',
          text: pendingKdbxFile ? '' : text,
          prefix: prefixInput.value.replace(/[\u200B-\u200D\uFEFF\u2060]/g, '').trim() || '账号',
          autoCreateContainers: true,
          autoLogin: delegateKeepassAutoLogin,
          loginPlatform: rh ? 'runninghub' : isDola ? 'dola' : isGpt ? 'gpt' : 'flow',
          groupName: isUngrouped ? '默认分组' : (chosenGroup || 'Google'),
          syncGroup: !isUngrouped
        });
        if (!kpRes?.ok) throw Error(kpRes?.error || X.noBackend);
        const r = kpRes.data || {};
        const importedIds = Array.isArray(r.ids) ? r.ids.filter(Boolean) : [];
        let skippedLink = 0;
        let extraAutoLoginQueued = 0;
        let linkedIds = importedIds;
        if (importedIds.length) {
          if (chosenAuth !== 'auto') {
            await Tk.engine('account.setAuthType', { ids: importedIds, authType: chosenAuth }).catch(() => {});
          }
          if (linkablePlat) {
            const linkRes = await Tk.engine('account.linkPlatform', { ids: importedIds, platformId: canonActive }).catch(() => null);
            skippedLink = Array.isArray(linkRes?.skipped) ? linkRes.skipped.length : (Number(linkRes?.skipped) || 0);
            if (Array.isArray(linkRes?.linked) && linkRes.linked.length) linkedIds = linkRes.linked;
          }
          if (autoCb.checked && isFlowPaid) {
            const fpTargets = skippedLink > 0 ? linkedIds : importedIds;
            if (fpTargets.length) {
              await browser.runtime.sendMessage({ type: 'bam.flowPaid', op: 'loginAccounts', ids: fpTargets }).catch(() => {});
              extraAutoLoginQueued = fpTargets.length;
            }
          } else if (autoCb.checked && isHeyGen) {
            await browser.runtime.sendMessage({ type: 'bam.heygen', op: 'autoLogin', ids: importedIds }).catch(() => {});
            extraAutoLoginQueued = importedIds.length;
          } else if (autoCb.checked && isVids) {
            await browser.runtime.sendMessage({ type: 'bam.vids', op: 'loginAccounts', ids: importedIds }).catch(() => {});
            extraAutoLoginQueued = importedIds.length;
          } else if (autoCb.checked && isGpt) {
            await browser.runtime.sendMessage({ type: 'bam.gpt', op: 'loginAccounts', ids: importedIds }).catch(() => {});
            extraAutoLoginQueued = importedIds.length;
          }
        }
        const totalAutoQueued = Number(r.autoLoginQueued || 0) + extraAutoLoginQueued;
        toast(
          X.acctImportDone(r.createdContainers || r.added || 0, r.updated || 0) +
          (totalAutoQueued ? `，已启动自动登录 ${totalAutoQueued} 个` : '') +
          (skippedLink ? `（${skippedLink} 个第三方邮箱已放入全部容器，未加入 ${platLabel(canonActive)}）` : '')
        );
        impBusy = false;
        close();
        clearCaches();
        ensureExtraCount('gemini', true);
        ensureExtraCount('elevenlabs', true);
        await Tk.refresh();
      } catch (e) {
        impBusy = false;
        okBtn.disabled = false;
        cancelBtn.disabled = false;
        toast(e.message, true);
      }
    }, 'primary');
    prefixInput.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') { e.preventDefault(); if (!okBtn.disabled) okBtn.click(); }
    });
    ta.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (!okBtn.disabled) okBtn.click(); }
    });
    row.append(cancelBtn, okBtn);
    box.append(title, help, fileRow, ta, prefixField, inlineRow, autoWrap, row);
    mask.append(box);
    impTeardown = wireModalDialog({ mask, box, titleEl: title, isBusy: () => impBusy, onClose: close });
    document.body.append(mask);
    ta.focus();
  }

  function isPlainCkJson(text) {
    try {
      const d = JSON.parse(String(text || '').trim());
      return !!(d && d.type !== 'account-backup' && (Array.isArray(d) || Array.isArray(d.accounts) || Array.isArray(d.cookies)));
    } catch (_) { return false; }
  }

  function pwDialog({ title, help, confirm, okText, withFile, optionalPwOnPlainCk, run }) {
    const mask = el('div', 'ask-mask'), box = el('div', 'ask-box cfg-box'), row = el('div', 'ask-row');
    const titleEl = el('h2', '', title);
    let impClosed = false;
    let busy = false;
    let teardown = null;
    const close = () => {
      if (impClosed) return;
      impClosed = true;
      if (teardown) teardown();
      else mask.remove();
    };
    const field = (label, input) => { const f = el('label', 'field'); f.append(el('span', '', label), input); return f; };
    const pw = el('input'); pw.type = 'password'; pw.autocomplete = confirm ? 'new-password' : 'current-password'; pw.placeholder = '至少 6 位';
    const pw2 = el('input'); pw2.type = 'password'; pw2.autocomplete = 'new-password'; pw2.placeholder = '再输入一次';
    const pwField = field('密码', pw), pw2Field = confirm ? field('确认密码', pw2) : null;
    let fileText = '';
    const file = el('input'); file.type = 'file'; file.accept = '.json'; file.hidden = true;
    const fileName = el('span', 'muted small cfg-file', '还没有选择文件');
    const cancelBtn = Tk.btn(X.cancel, () => { if (!busy) close(); });
    const ok = Tk.btn(okText, async () => {
      if (withFile && !fileText) return toast('请先选择配置文件', true);
      const plainCk = optionalPwOnPlainCk && isPlainCkJson(fileText);
      if (!plainCk && pw.value.length < 6) return toast('密码至少 6 位', true);
      if (!plainCk && confirm && pw.value !== pw2.value) return toast('两次输入的密码不一样', true);
      busy = true;
      ok.disabled = true;
      cancelBtn.disabled = true;
      ok.textContent = '处理中…';
      try {
        await run(pw.value, fileText, plainCk);
        busy = false;
        close();
      } catch (e) {
        busy = false;
        toast(e.message || String(e), true);
        ok.disabled = false;
        cancelBtn.disabled = false;
        ok.textContent = okText;
      }
    }, 'primary');
    file.onchange = async () => {
      const f = file.files?.[0];
      file.value = '';
      if (!f) return;
      try {
        fileText = await f.text();
        fileName.textContent = f.name;
        fileName.title = f.name;
        fileName.classList.remove('muted');
        const hidePw = Boolean(optionalPwOnPlainCk && isPlainCkJson(fileText));
        if (optionalPwOnPlainCk) pwField.hidden = hidePw;
        (hidePw ? ok : pw).focus();
      } catch (e) {
        toast('读取配置文件失败：' + (e.message || e), true);
      }
    };
    const parts = [titleEl, el('p', 'muted small', help)];
    let pickBtn = null;
    if (withFile) {
      pickBtn = Tk.btn('选择文件', () => { if (!busy) file.click(); });
      const fr = el('div', 'row cfg-pick');
      fr.append(pickBtn, fileName);
      parts.push(fr, file);
    }
    parts.push(pwField); if (pw2Field) parts.push(pw2Field);
    for (const inp of [pw, pw2]) inp.addEventListener('keydown', e => { if (e.isComposing || e.keyCode === 229) return; if (e.key === 'Enter') { e.preventDefault(); if (!ok.disabled) ok.click(); } });
    row.append(el('span', 'grow'), cancelBtn, ok);
    box.append(...parts, row); mask.append(box);
    teardown = wireModalDialog({ mask, box, titleEl, isBusy: () => busy, onClose: close });
    document.body.append(mask);
    (pickBtn || pw).focus();
  }

  const backup = async msg => { const r = await (Tk.sendBg ? Tk.sendBg({ type: 'bam.backup', ...msg }) : browser.runtime.sendMessage({ type: 'bam.backup', ...msg })); if (!r?.ok) throw Error(r?.error || '后台没有响应'); return r.data; };
  async function exportDialog() {
    if (Tk.ensureVaultUnlocked && !(await Tk.ensureVaultUnlocked())) return;
    pwDialog({ title: '导出配置', help: '把全部账号（含登录状态 CK、密码、Gemini Key）导出成一个加密文件，换电脑后导入即可。没有密码打不开这个文件，请记好密码。', confirm: true, okText: '导出',
      run: async pw => { const r = await backup({ op: 'export', password: pw }); toast(`已导出 ${r.accounts} 个账号`); } });
  }
  async function importConfigDialog() {
    if (Tk.ensureVaultUnlocked && !(await Tk.ensureVaultUnlocked())) return;
    const activePlat = platId === 'flow' && Tk.store.get('flowAcctSub', 'free') === 'paid' ? 'flow_paid' : platId;
    const canonActive = activePlat && activePlat !== 'all' ? canonPlat(activePlat) : '';
    const linkablePlat = Boolean(canonActive && PLAT_META[canonActive]);
    pwDialog({ title: '导入配置', help: '支持导入加密配置文件或纯 CK JSON 文件。已有的账号仅按邮箱精准匹配并更新登录状态（邮箱不同的同名账号将独立保留容器），没有的会新建。', withFile: true, optionalPwOnPlainCk: true, okText: '导入',
      run: async (pw, text, plainCk) => {
        if (plainCk) {
          const r = await call('importCookies', { text, ...(canonActive ? { platformId: canonActive } : {}) });
          if (linkablePlat && Array.isArray(r?.ids) && r.ids.length) {
            await Tk.engine('account.linkPlatform', { ids: r.ids, platformId: canonActive }).catch(() => {});
          }
          clearCaches();
          const sk = Array.isArray(r.skipped) ? r.skipped.length : (r.skipped || 0);
          toast(`已导入 CK：新建 ${r.created || 0} 个，覆盖未登录 ${r.updated || 0} 个` + (sk ? `，跳过已登录 ${sk} 个` : ''));
        } else {
          const r = await backup({ op: 'import', password: pw, text });
          clearCaches();
          toast(
            `已导入：新建 ${r.created} 个，更新 ${r.matched} 个`
            + (r.gemini ? `，Gemini Key ${r.gemini} 个` : '')
            + (r.cookieFail ? `（${r.cookieFail} 条登录信息没写进去）` : '')
            + (r.credFail ? `（⚠️ ${r.credFail} 条凭据恢复失败）` : ''),
            !!r.credFail
          );
        }
        ensureExtraCount('gemini', true);
        ensureExtraCount('elevenlabs', true);
        await Tk.refresh();
      } });
  }

  function findContainerById(id) {
    if (!id) return null;
    const list = getAllContainersList();
    return list.find(c => c.id === id) || (Tk.data?.accounts && Tk.data.accounts[id]) || null;
  }

  function resolvePendingFocusContainer() {
    if (!pendingFocusContainerId) return;
    const c = findContainerById(pendingFocusContainerId);
    if (!c) return;
    focusContainerId = pendingFocusContainerId;
    pendingFocusContainerId = '';
    const term = String(c.name || c.label || c.email || c.id || '').trim();
    if (term) {
      query = term.toLowerCase();
      autoQueryFromFocus = true;
      const s = $('acct-search');
      if (s) s.value = term;
    }
    clearCaches();
  }

  function applyJumpToAccounts({ plat = '', containerId = '', showTab = true } = {}) {
    const targetPlat = plat || (containerId ? 'all' : platId);
    if (targetPlat && targetPlat !== platId) {
      platId = targetPlat;
      Tk.store.set('acctPlat', targetPlat);
    }
    if (containerId) {
      focusContainerId = containerId;
      pendingFocusContainerId = containerId;
      resolvePendingFocusContainer();
    }
    if (showTab && typeof Tk.showTab === 'function') {
      if (Tk.tab !== 'accounts') Tk.showTab('accounts');
      else render();
    } else if (Tk.tab === 'accounts') {
      render();
    }
  }

  function parseUrlJump() {
    try {
      const searchParams = new URLSearchParams(location.search || '');
      const rawHash = String(location.hash || '').replace(/^#/, '');
      let hashTab = '';
      let hashPlat = '';
      let hashContainer = '';
      const qIdx = rawHash.indexOf('?');
      const hashHead = qIdx >= 0 ? rawHash.slice(0, qIdx) : rawHash;
      const hashQuery = qIdx >= 0 ? rawHash.slice(qIdx + 1) : (rawHash.includes('=') ? rawHash : '');
      const hashParams = new URLSearchParams(hashQuery);
      if (hashHead && !hashHead.includes('=')) {
        const parts = hashHead.split('/').map(s => decodeURIComponent(s)).filter(Boolean);
        if (parts[0] === 'accounts' || parts[0] === 'all') {
          hashTab = 'accounts';
          if (parts[0] === 'all') {
            hashPlat = 'all';
            hashContainer = parts[1] || '';
          } else {
            hashPlat = parts[1] || '';
            hashContainer = parts[2] || '';
          }
        }
      }
      const tab = searchParams.get('tab') || hashParams.get('tab') || hashTab;
      const plat = searchParams.get('plat') || searchParams.get('platId') || hashParams.get('plat') || hashParams.get('platId') || hashPlat;
      const containerId = searchParams.get('container') || searchParams.get('containerId') || hashParams.get('container') || hashParams.get('containerId') || hashContainer;
      if (tab === 'accounts' || plat || containerId) {
        return { tab: tab || 'accounts', plat: plat || (containerId ? 'all' : ''), containerId: containerId || '' };
      }
    } catch (_) {}
    return null;
  }

  function initMessageListeners() {
    if (msgWired) return;
    msgWired = true;
    if (typeof browser !== 'undefined' && browser.runtime?.onMessage?.addListener) {
      browser.runtime.onMessage.addListener((m, sender) => {
        if (sender && sender.tab) return undefined;
        if (m?.event === 'bam.gemini.changed') ensureExtraCount('gemini', true);
        else if (m?.event === 'bam.elevenlabs.changed') ensureExtraCount('elevenlabs', true);
        else if (m?.event === 'bam.accounts.membership.changed') {
          void Tk.refresh?.();
        } else if (m?.event === 'bam.switchTab' && m.tab === 'accounts') {
          applyJumpToAccounts({
            plat: m.plat || (m.containerId ? 'all' : ''),
            containerId: m.containerId || '',
            showTab: true
          });
          if (m.containerId && !findContainerById(m.containerId)) {
            void Tk.refresh?.();
          }
        }
        return undefined;
      });
    }
    if (typeof browser !== 'undefined' && browser.storage?.local?.get) {
      void (async () => {
        try {
          const res = await browser.storage.local.get('bam_pending_tab');
          const p = res?.bam_pending_tab;
          if (p && p.tab === 'accounts' && Date.now() - (p.at || 0) < 15000) {
            applyJumpToAccounts({
              plat: p.plat || (p.containerId ? 'all' : ''),
              containerId: p.containerId || '',
              showTab: false
            });
            setTimeout(() => {
              void (async () => {
                try { await browser.storage.local.remove('bam_pending_tab'); } catch (_) {}
              })();
              if (Tk.tab !== 'accounts') Tk.showTab?.('accounts');
              else render();
            }, 95);
          }
        } catch (_) {}
      })();
    }
    const urlJump = parseUrlJump();
    if (urlJump && urlJump.tab === 'accounts') {
      applyJumpToAccounts({ plat: urlJump.plat, containerId: urlJump.containerId, showTab: false });
      setTimeout(() => { Tk.showTab?.('accounts'); }, 0);
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('hashchange', () => {
        const j = parseUrlJump();
        if (j && j.tab === 'accounts') {
          applyJumpToAccounts({ plat: j.plat, containerId: j.containerId, showTab: true });
        }
      });
    }
  }

  function wire() {
    initMessageListeners();
    if (wired) return; wired = true;
    const s = $('acct-search');
    let searchTimer = null;
    if (s) s.oninput = () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        searchTimer = null;
        query = s.value.trim().toLowerCase();
        focusContainerId = '';
        pendingFocusContainerId = '';
        autoQueryFromFocus = false;
        if (lastRenderedLargePool || (platId === 'all' && (Tk.data?.allContainers?.length || 0) > ACCT_VIRT_THRESHOLD)) {
          render();
        } else {
          applySearchFilterInPlace();
        }
      }, 80);
    };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', scheduleVirtScrollRender);
    }
    if ($('acct-export')) $('acct-export').onclick = exportDialog;
    if ($('acct-import')) $('acct-import').onclick = importConfigDialog;
  }

  let lastAuthDetectAt = 0;
  const AUTH_DETECT_COOLDOWN_MS = 30000;

  async function triggerAuthDetect() {
    try {
      await Tk.engine('account.detectAuthTypes', { staleOnly: true });
    } catch (_) {}
  }

  function maybeTriggerAuthDetect() {
    if (platId !== 'all') return;
    const list = Array.isArray(Tk.data?.allContainers) ? Tk.data.allContainers : null;
    if (!list || !list.length) return;
    const needsDetect = list.some(c => c && c.recycled !== true && c.effectiveAuthType === 'unknown' && c.hasGoogleCookie === undefined);
    if (!needsDetect) return;
    const now = Date.now();
    if (now - lastAuthDetectAt < AUTH_DETECT_COOLDOWN_MS) return;
    lastAuthDetectAt = now;
    if (typeof Tk.engine === 'function') void triggerAuthDetect();
  }

  function switchPlat(nextId, opts = {}) {
    closeActionPopover();
    document.querySelectorAll('.acct-plat-pop').forEach(p => p.remove());
    const prevMod = Tk.acctModules[platId];
    if (prevMod && typeof prevMod.onLeave === 'function') prevMod.onLeave();
    renaming = false;
    if (!opts.keepFocus) {
      focusContainerId = '';
      pendingFocusContainerId = '';
      if (autoQueryFromFocus) {
        autoQueryFromFocus = false;
        query = '';
        const s = $('acct-search');
        if (s) s.value = '';
      }
    }
    platId = nextId;
    lastRenderedLargePool = false;
    resetPagination();
    Tk.store.set('acctPlat', nextId);
    const stats = $('acct-stats');
    if (stats) { delete stats.dataset.sig; stats.replaceChildren(); }
    const act = $('acct-login-actions');
    if (act) { delete act.dataset.sig; act.replaceChildren(); }
    const sub = $('acct-pane-sub');
    if (sub) { delete sub.dataset.sig; sub.replaceChildren(); sub.hidden = true; }
    const flowSub = $('flow-acct-subbar');
    if (flowSub) flowSub.hidden = true;
    const rhSub = $('rh-acct-subbar');
    if (rhSub) rhSub.hidden = true;
    const t = $('account-table');
    if (t) {
      const wrap = t.closest?.('.table-wrap');
      if (wrap) wrap.scrollTop = 0;
      if (t.tHead) { t.tHead.replaceChildren(); delete t.tHead.dataset.sig; }
      if (t.tBodies[0]) t.tBodies[0].replaceChildren();
    }
    maybeTriggerAuthDetect();
    const mod = Tk.acctModules[nextId];
    if (mod && typeof mod.onEnter === 'function') mod.onEnter();
    render();
  }

  const extraCounts = { gemini: null, elevenlabs: null };
  const extraPending = { gemini: null, elevenlabs: null };
  const extraStale = { gemini: false, elevenlabs: false };

  function countCollection(v) {
    if (Array.isArray(v)) return v.length;
    if (v && typeof v === 'object') return Object.keys(v).length;
    return null;
  }

  function platCount(id) {
    const d = Tk.data || {};
    if (id === 'all') {
      if (Array.isArray(d.allContainers)) return d.allContainers.length;
      return d.accounts ? Object.keys(d.accounts).length : null;
    }
    if (id === 'flow') {
      if (!d.accounts) return null;
      const free = Object.values(d.accounts).filter(Boolean).length;
      const paid = Array.isArray(d.flowPaidAccounts) ? d.flowPaidAccounts.length : 0;
      return free + paid;
    }
    if (id === 'vids') return Array.isArray(d.vidsAccounts) ? d.vidsAccounts.length : (d.accounts ? 0 : null);
    if (id === 'dreamina') {
      if (Array.isArray(d.dmAccounts)) return d.dmAccounts.length;
      if (Array.isArray(d.dreamina?.accounts)) return d.dreamina.accounts.length;
      return d.accounts ? 0 : null;
    }
    if (id === 'muses') {
      if (Array.isArray(d.musesAccounts)) return d.musesAccounts.length;
      if (Array.isArray(d.muses?.accounts)) return d.muses.accounts.length;
      return d.accounts ? 0 : null;
    }
    if (id === 'heygen') {
      if (Array.isArray(d.heygenAccounts)) return d.heygenAccounts.length;
      if (Array.isArray(d.heygen?.accounts)) return d.heygen.accounts.length;
      return d.accounts ? 0 : null;
    }
    if (id === 'runninghub') {
      if (Array.isArray(d.rhAccounts)) return d.rhAccounts.length;
      if (Array.isArray(d.allContainers)) {
        return d.allContainers.filter(c => !Array.isArray(c.platforms) || c.platforms.includes('runninghub')).length;
      }
      return d.accounts ? Object.keys(d.accounts).length : null;
    }
    if (id === 'colab') return Array.isArray(d.colab?.accounts) ? d.colab.accounts.length : (d.accounts ? 0 : null);
    if (id === 'dola') return Array.isArray(d.dolaAccounts) ? d.dolaAccounts.length : (d.accounts ? 0 : null);
    if (id === 'higgsfield') return Array.isArray(d.hfAccounts) ? d.hfAccounts.length : (d.accounts ? 0 : null);
    if (id === 'gpt') return d.gptAccounts && typeof d.gptAccounts === 'object' ? Object.keys(d.gptAccounts).length : (d.accounts ? 0 : null);
    if (id === 'gemini') {
      const gk = countCollection(d.geminiKeys ?? d.gemini?.keys);
      if (gk !== null) return gk;
      return extraCounts.gemini;
    }
    if (id === 'elevenlabs') {
      const ek = countCollection(d.elevenlabsKeys ?? d.elevenlabs?.keys);
      if (ek !== null) return ek;
      return extraCounts.elevenlabs;
    }
    return null;
  }

  let platNavSig = '';

  function buildPlatGroups() {
    const rhOn = globalThis.BAM_FEATURES?.runninghub !== false || globalThis.BAM_FEATURES?.runninghubAccounts === true;
    const rhFreeOn = globalThis.BAM_FEATURES?.runninghubFree !== false;
    const dolaOn = globalThis.BAM_FEATURES?.dola !== false;
    const hfOn = globalThis.BAM_FEATURES?.higgsfield !== false;
    const dmOn = globalThis.BAM_FEATURES?.dreamina !== false;
    const items = [
      { id: 'all', label: '全部容器' },
      { id: 'flow', label: 'Flow' },
      { id: 'vids', label: 'Vids' },
      dmOn ? { id: 'dreamina', label: 'Dreamina' } : null,
      { id: 'muses', label: 'Muse' },
      { id: 'heygen', label: 'HeyGen' },
      rhOn ? { id: 'runninghub', label: 'RunningHub' } : null,
      { id: 'colab', label: 'Colab' },
      dolaOn ? { id: 'dola', label: 'Dola' } : null,
      hfOn ? { id: 'higgsfield', label: 'Higgsfield' } : null,
      { id: 'gpt', label: 'ChatGPT' },
      { id: 'gemini', label: 'Gemini' },
      { id: 'elevenlabs', label: 'ElevenLabs' }
    ].filter(Boolean);
    return { rhOn, rhFreeOn, dolaOn, hfOn, dmOn, items };
  }

  const PLAT_ICON_IDS = new Set([
    'flow', 'vids', 'dreamina', 'muses', 'heygen', 'runninghub',
    'colab', 'gpt', 'gemini', 'elevenlabs',
  ]);
  const PLAT_ICON_SQ = new Set(['flow', 'dreamina', 'runninghub', 'gpt', 'elevenlabs']);

  function allContainersIcon() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('class', 'plat-ico-all');
    svg.setAttribute('aria-hidden', 'true');
    for (const [x, y] of [[2, 2], [9, 2], [2, 9], [9, 9]]) {
      const r = document.createElementNS(ns, 'rect');
      r.setAttribute('x', String(x));
      r.setAttribute('y', String(y));
      r.setAttribute('width', '5');
      r.setAttribute('height', '5');
      r.setAttribute('rx', '1.2');
      r.setAttribute('fill', 'currentColor');
      svg.append(r);
    }
    return svg;
  }

  function renderRail(cfg = buildPlatGroups()) {
    const { rhOn, rhFreeOn, dolaOn, hfOn, dmOn, items } = cfg;
    const nextPlatSig = `${platId}|${rhOn ? 1 : 0}|${rhFreeOn ? 1 : 0}|${dolaOn ? 1 : 0}|${hfOn ? 1 : 0}|${dmOn ? 1 : 0}`;
    if (platNavSig === nextPlatSig) return;
    platNavSig = nextPlatSig;
    const pl = $('acct-platforms');
    if (!pl) return;
    pl.replaceChildren();
    const grp = el('div', 'rail-grp');
    items.forEach((it, idx) => {
      const b = el('button', 'rail-item' + (platId === it.id ? ' on' : ''));
      b.type = 'button';
      if (platId === it.id) b.setAttribute('aria-current', 'true');
      if (it.id === 'all') {
        b.append(allContainersIcon());
      } else if (PLAT_ICON_IDS.has(it.id)) {
        const img = el('img', 'plat-ico' + (PLAT_ICON_SQ.has(it.id) ? ' plat-ico-sq' : ''));
        img.src = `icons/platforms/${it.id}.png`;
        img.alt = '';
        b.append(img);
      }
      b.append(el('span', '', it.label));
      b.onclick = () => switchPlat(it.id);
      grp.append(b);
      if (idx === 0 && it.id === 'all') {
        const sep = el('div', 'rail-sep');
        sep.setAttribute('role', 'separator');
        grp.append(sep);
      }
    });
    pl.append(grp);
  }

  async function fetchOneExtraCount(id) {
    const msgType = id === 'gemini' ? 'bam.gemini' : 'bam.elevenlabs';
    let next = 0;
    try {
      const msg = { type: msgType, op: 'state' };
      const r = Tk.sendBg
        ? await Tk.sendBg(msg)
        : (typeof browser !== 'undefined' && browser.runtime?.sendMessage
          ? await browser.runtime.sendMessage(msg)
          : null);
      if (r?.ok && r.data) {
        const n = countCollection(r.data.keys ?? r.data);
        if (n !== null) next = n;
      }
    } catch (_) {
      next = 0;
    }
    if (extraCounts[id] !== next) {
      extraCounts[id] = next;
      renderRail();
    }
  }

  function ensureExtraCount(id, force = false) {
    if (id !== 'gemini' && id !== 'elevenlabs') return;
    const d = Tk.data || {};
    const direct = id === 'gemini'
      ? countCollection(d.geminiKeys ?? d.gemini?.keys)
      : countCollection(d.elevenlabsKeys ?? d.elevenlabs?.keys);
    if (direct !== null) return;
    if (!force && extraCounts[id] !== null) return;
    if (extraPending[id]) {
      if (force) extraStale[id] = true;
      return;
    }
    extraStale[id] = false;
    extraPending[id] = fetchOneExtraCount(id).finally(() => {
      extraPending[id] = null;
      if (extraStale[id]) {
        extraStale[id] = false;
        ensureExtraCount(id, true);
      }
    });
  }

  function render(opts = {}) {
    wire();
    if (renaming) return;
    const scrollOnly = Boolean(opts && opts.scrollOnly);
    renderSeq += 1;
    if (!scrollOnly) {
      resolvePendingFocusContainer();
      maybeTriggerAuthDetect();
    }
    const cfg = buildPlatGroups();
    const { rhOn, rhFreeOn, dolaOn, hfOn, dmOn } = cfg;
    if ((!rhOn && platId === 'runninghub') || (!dolaOn && platId === 'dola') || (!hfOn && platId === 'higgsfield') || (!dmOn && platId === 'dreamina') || platId === 'nanobanana') {
      platId = 'flow';
      Tk.store.set('acctPlat', 'flow');
    }
    if (platId !== 'runninghub' || !rhFreeOn) {
      const rhBar = $('rh-acct-subbar');
      if (rhBar) rhBar.hidden = true;
    }
    if (!scrollOnly) {
      renderRail(cfg);
      ensureExtraCount('gemini', platId === 'gemini');
      ensureExtraCount('elevenlabs', platId === 'elevenlabs');
    }

    const mod = Tk.acctModules[platId]
      || (platId === 'heygen' && typeof Tk.renderHeyGenAccounts === 'function' ? { render: Tk.renderHeyGenAccounts } : null)
      || Tk.acctModules.flow;
    const out = (mod && typeof mod.render === 'function') ? mod.render(renderSeq, opts) : undefined;
    if (platId !== 'runninghub' || !rhFreeOn) {
      const rhBar = $('rh-acct-subbar');
      if (rhBar) rhBar.hidden = true;
    }
    return out;
  }

  initMessageListeners();

  Tk.acctShared = {
    W_CHECK, W_NAME, W_STATE, COLS, PLAT_ICONS, int, hit, mailOf, fixCell, checkTh, actionCell, closeActionPopover,
    setHeader, renderActions, getRenderSeq: () => renderSeq, isStale: seq => seq != null && seq !== renderSeq,
    nameCell, renameAcct, ensureActionWrap, deleteAccounts, openImportDialog, clearCaches,
    mountRows, setSearchText, syncSearchEmptyRow, patchContainerPlatforms, patchLocalAccountName,
    paginate, resetPagination, pruneRowCache,
    ACCT_ROW_HEIGHT, ACCT_VIRT_THRESHOLD, ACCT_OVERSCAN, ACCT_MAX_MOUNTED, ACCT_CACHE_MAX,
    compareNewestFirst, sortNewestFirst,
    PLAT_META, canonPlat, platLabel, resolveAuthType, typeBadge, openLinkContainersDialog, unlinkAccount,
    wireModalDialog, getAllContainersList, getSidebarGroupList,
    getFocusContainerId: () => focusContainerId,
    clearFocusContainerId: () => { focusContainerId = ''; pendingFocusContainerId = ''; },
    getPlatId: () => platId,
    switchPlat,
    render
  };
  Tk.renderAccounts = render;
})();
