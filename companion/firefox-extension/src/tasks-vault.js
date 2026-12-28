/* 控制台「密码库 (KeePass)」方案 1（左树右表 · KeePassXC 经典双栏视图）：
 * 1. 严格 1 容器 = 1 账号深度绑定（按容器号 #N 与持久 UID 自动认回），支持无容器账号单个/批量建容器（零自动登录）；
 * 2. 左侧多级文件夹树 + 右侧 100% 纯净账号表格（支持跨栏拖账号进分组、表内拖拽排序、文件夹拖拽排序/嵌套子组、双击/F2 改组名、点 × 弹窗确认删组）；
 * 3. 一键另存加密 .kdbx、支持安全卸载密码库（不删磁盘原文件）；
 * 4. 启动自动检测旧版存量密码库并弹窗一键迁移至 .kdbx，后台实时双向合并外部 KeePass / KeePassXC 修改。 */
(() => {
  'use strict';
  const { $, el, X, toast } = Tk;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const kp = async (op, payload = {}) => {
    const send = Tk.sendBg || (m => browser.runtime.sendMessage(m));
    const r = await send({ type: 'bam.keepass', op, ...payload });
    if (!r?.ok) throw Error(r?.error || X.noBackend);
    return r.data;
  };

  const RECYCLE_BIN_ID = '__recycle_bin__';
  const VT_ROW_HEIGHT = 40;
  const VT_MAX_MOUNTED = 56;
  const VT_VIRT_THRESHOLD = 50;
  let vaultState = null;
  let lastAppliedVaultRev = 0;
  let pendingBgOps = 0;
  let deferredChangedRev = 0;
  let searchQuery = '';
  let selectedGroupUuid = 'all';
  let editingGroupUuid = '';
  let isInlineEditing = false;
  let isDragging = false;
  let pendingRenderAfterBusy = false;
  let focusBindContainerId = '';
  let wiredDialogFallback = false;
  let wiredGlobalKeys = false;
  let checkedStartupMigration = false;
  let unlockedDom = null;
  let dragAbortController = null;
  let statusAnnounceTimer = null;
  let changedReloadTimer = null;
  let histClipTimer = null;
  const totpCopyTimers = new WeakMap();

  const selectedUuids = new Set();
  const revealedPasswords = new Map();
  const collapsedGroupUuids = new Set();
  let descendantsByGroupUuid = new Map();
  let subtreeCountByGroupUuid = new Map();
  let containerByIdMap = new Map();
  let recycledIdSetCache = new Set();

  function computeEntrySearchHay(entry, st = vaultState) {
    if (!entry) return '';
    const no = entry.containerNo || containerNoOf(entry.containerId) || entry.savedContainerNo || '';
    const bindKw = entry.entryKind === 'api'
      ? 'api'
      : (isEntryBound(entry, st) ? `#${no}` : `未建容器 ${no ? '#' + no : ''}`);
    return `${bindKw} ${entry.containerName || ''} ${entry.title || ''} ${entry.username || ''} ${entry.groupName || ''} ${entry.url || ''} ${entry.notes || ''}`.toLowerCase();
  }

  function computeRecycleSearchHay(e) {
    if (!e) return '';
    return `${e.title || ''} ${e.username || ''} ${e.prevGroupName || ''} ${e.prevContainer || ''} ${e.url || ''}`.toLowerCase();
  }

  function rebuildVaultIndices(st) {
    descendantsByGroupUuid = new Map();
    subtreeCountByGroupUuid = new Map();
    containerByIdMap = new Map();
    recycledIdSetCache = new Set();
    if (!st) return;

    for (const c of (st.containers || [])) {
      if (c && c.id) containerByIdMap.set(c.id, c);
    }
    for (const a of (st.recycledAccounts || [])) {
      if (a && a.id) recycledIdSetCache.add(a.id);
    }

    const groups = st.groups || [];
    const entries = st.entries || [];
    const childrenByParent = new Map();
    for (const g of groups) {
      if (!g || !g.uuid) continue;
      const pid = g.parentUuid || '';
      let list = childrenByParent.get(pid);
      if (!list) {
        list = [];
        childrenByParent.set(pid, list);
      }
      list.push(g);
    }

    const directCount = new Map();
    for (const e of entries) {
      if (!e) continue;
      e._searchHay = computeEntrySearchHay(e, st);
      if (e.groupUuid) {
        directCount.set(e.groupUuid, (directCount.get(e.groupUuid) || 0) + 1);
      }
    }
    for (const re of (st.recycleBin?.entries || [])) {
      if (re) re._searchHay = computeRecycleSearchHay(re);
    }

    const visiting = new Set();
    const visit = gid => {
      if (descendantsByGroupUuid.has(gid)) {
        return {
          desc: descendantsByGroupUuid.get(gid),
          cnt: subtreeCountByGroupUuid.get(gid) || 0
        };
      }
      if (visiting.has(gid)) return { desc: new Set([gid]), cnt: 0 };
      visiting.add(gid);
      const desc = new Set([gid]);
      let cnt = directCount.get(gid) || 0;
      for (const child of (childrenByParent.get(gid) || [])) {
        const sub = visit(child.uuid);
        for (const id of sub.desc) desc.add(id);
        cnt += sub.cnt;
      }
      visiting.delete(gid);
      descendantsByGroupUuid.set(gid, desc);
      subtreeCountByGroupUuid.set(gid, cnt);
      return { desc, cnt };
    };

    for (const g of groups) {
      if (g && g.uuid) visit(g.uuid);
    }
  }

  function applyVaultState(nextState, { isOptimistic = false, resetRev = false } = {}) {
    vaultState = nextState || null;
    if (resetRev) {
      lastAppliedVaultRev = typeof nextState?.rev === 'number' ? nextState.rev : 0;
    } else if (!isOptimistic && typeof nextState?.rev === 'number' && nextState.rev > lastAppliedVaultRev) {
      lastAppliedVaultRev = nextState.rev;
    }
    rebuildVaultIndices(vaultState);
    return vaultState;
  }

  function cloneVaultState(st) {
    if (!st) return null;
    return {
      ...st,
      groups: Array.isArray(st.groups) ? st.groups.map(g => ({ ...g })) : [],
      entries: Array.isArray(st.entries) ? st.entries.map(e => ({ ...e })) : [],
      containers: Array.isArray(st.containers) ? st.containers.map(c => ({ ...c })) : [],
      recycleBin: st.recycleBin
        ? {
            ...st.recycleBin,
            entries: Array.isArray(st.recycleBin.entries) ? st.recycleBin.entries.map(e => ({ ...e })) : []
          }
        : st.recycleBin
    };
  }

  function rollbackVaultState(prevState, { tempUuid = '' } = {}) {
    if (!prevState) return;
    if (tempUuid && unlockedDom?.rowByUuid?.has(tempUuid)) {
      const r = unlockedDom.rowByUuid.get(tempUuid);
      r?.tr?.remove();
      unlockedDom.rowByUuid.delete(tempUuid);
    }
    applyVaultState(prevState, { isOptimistic: true });
  }

  function syncBgStatusUi(label = '') {
    if (!unlockedDom) return;
    const { syncDot, syncStatusSpan } = unlockedDom;
    if (syncDot) {
      syncDot.style.background = pendingBgOps > 0 ? 'var(--warn, #d97706)' : '';
    }
    if (syncStatusSpan) {
      if (pendingBgOps > 0) {
        syncStatusSpan.textContent = label || '正在后台同步…';
        syncStatusSpan.hidden = false;
      } else {
        syncStatusSpan.textContent = '';
        syncStatusSpan.hidden = true;
      }
    }
  }

  function beginBgOp(label = '正在后台同步…') {
    pendingBgOps += 1;
    syncBgStatusUi(label);
  }

  function scheduleChangedReload() {
    clearTimeout(changedReloadTimer);
    changedReloadTimer = setTimeout(() => {
      changedReloadTimer = null;
      if (Tk.tab !== 'vault') return;
      if (pendingBgOps > 0) return;
      void loadAndRenderVault();
    }, 150);
  }

  function endBgOp() {
    pendingBgOps = Math.max(0, pendingBgOps - 1);
    syncBgStatusUi('');
    if (pendingBgOps === 0 && deferredChangedRev > lastAppliedVaultRev) {
      deferredChangedRev = 0;
      if (Tk.tab === 'vault') scheduleChangedReload();
    } else if (pendingBgOps === 0) {
      deferredChangedRev = 0;
    }
  }

  function clearUnlockedDom() {
    if (dragAbortController) {
      try { dragAbortController.abort(); } catch (_) {}
      dragAbortController = null;
    }
    if (unlockedDom?.searchTimer) {
      clearTimeout(unlockedDom.searchTimer);
      unlockedDom.searchTimer = null;
    }
    if (unlockedDom?.rowByUuid) {
      unlockedDom.rowByUuid.clear();
    }
    if (unlockedDom?.virt?.rowCache) {
      unlockedDom.virt.rowCache.clear();
    }
    revealedPasswords.clear();
    unlockedDom = null;
  }

  document.addEventListener('copy', () => {
    clearTimeout(histClipTimer);
    histClipTimer = null;
  });

  function schedulePageClipboardClear(secret) {
    if (!secret) return;
    clearTimeout(histClipTimer);
    histClipTimer = setTimeout(async () => {
      try {
        const cur = await navigator.clipboard.readText().catch(() => null);
        if (cur === null || cur === secret) {
          await navigator.clipboard.writeText('');
        }
      } catch (_) {}
    }, 20000);
  }

  function makeSvgFolder() {
    const s = document.createElementNS(SVG_NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z');
    s.append(p);
    return s;
  }

  function makeSvgChevron() {
    const s = document.createElementNS(SVG_NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('aria-hidden', 'true');
    const pl = document.createElementNS(SVG_NS, 'polyline');
    pl.setAttribute('points', '6 9 12 15 18 9');
    s.append(pl);
    return s;
  }

  function makeSvgGrip() {
    const s = document.createElementNS(SVG_NS, 'svg');
    s.setAttribute('viewBox', '0 0 16 16');
    s.setAttribute('aria-hidden', 'true');
    for (const [cx, cy] of [[5, 3.5], [11, 3.5], [5, 8], [11, 8], [5, 12.5], [11, 12.5]]) {
      const c = document.createElementNS(SVG_NS, 'circle');
      c.setAttribute('cx', String(cx));
      c.setAttribute('cy', String(cy));
      c.setAttribute('r', '1.35');
      s.append(c);
    }
    return s;
  }

  function makeSvgTotpClock(isCopied = false) {
    const s = document.createElementNS(SVG_NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('aria-hidden', 'true');
    const crown = document.createElementNS(SVG_NS, 'path');
    crown.setAttribute('d', 'M9.5 2.2h5M12 2.2v2.3M18.4 6.2l1.3-1.3');
    const dial = document.createElementNS(SVG_NS, 'circle');
    dial.setAttribute('cx', '12');
    dial.setAttribute('cy', '13.2');
    dial.setAttribute('r', '7.6');
    const hand = document.createElementNS(SVG_NS, 'path');
    hand.setAttribute('d', isCopied ? 'M8.8 13.3l2.1 2.2 4.4-4.5' : 'M12 9.2v4.1l2.6 1.8');
    s.append(crown, dial, hand);
    return s;
  }

  function genRandomPassword(len = 20) {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*_-+=';
    const rnd = new Uint32Array(len);
    crypto.getRandomValues(rnd);
    let out = '';
    for (let i = 0; i < len; i++) out += chars[rnd[i] % chars.length];
    return out;
  }

  async function fileToBase64(file) {
    const ab = await file.arrayBuffer();
    const u8 = new Uint8Array(ab);
    const CHUNK = 0x8000;
    const parts = [];
    for (let i = 0; i < u8.length; i += CHUNK) {
      parts.push(String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK)));
    }
    return btoa(parts.join(''));
  }

  function triggerBrowserDownload({ fileName, mime, text, base64 }) {
    let blob;
    if (base64) {
      const bin = atob(base64);
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      blob = new Blob([u8], { type: mime || 'application/octet-stream' });
    } else if (/xml/i.test(mime || '')) {
      blob = new Blob([String(text ?? '')], { type: mime });
    } else {
      blob = new Blob(['\uFEFF' + String(text ?? '')], { type: mime || 'text/plain;charset=utf-8' });
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 15000);
  }

  function announcePolite(message) {
    if (!unlockedDom?.liveStatus) return;
    clearTimeout(statusAnnounceTimer);
    unlockedDom.liveStatus.textContent = '';
    statusAnnounceTimer = setTimeout(() => {
      if (unlockedDom?.liveStatus) unlockedDom.liveStatus.textContent = message;
    }, 500);
  }

  // IME-safe Enter / Escape handler for single-line inline rename inputs (modern-web-guidance ime-safe-enter-submit)
  function wireImeSafeInlineInput(inp, onCommit, onCancel) {
    let settled = false;
    let lastCompEnd = null;
    inp.addEventListener('compositionend', ev => { lastCompEnd = ev.timeStamp; });
    inp.addEventListener('keydown', ev => {
      ev.stopPropagation();
      if (ev.key === 'Enter') {
        ev.preventDefault();
        if (ev.isComposing || ev.keyCode === 229) return;
        if (lastCompEnd !== null && Math.abs(ev.timeStamp - lastCompEnd) < 50) return;
        if (!settled) { settled = true; onCommit(inp.value.trim()); }
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        if (!settled) { settled = true; onCancel(); }
      }
    });
    inp.addEventListener('blur', () => {
      if (!settled) { settled = true; onCommit(inp.value.trim()); }
    });
  }

  // Native <dialog closedby="any"> helper with light-dismiss fallback (NO global close reset listener so returnValue stays intact)
  function ensureVaultDialog() {
    const dlg = $('vault-dialog');
    if (!dlg) return null;
    if (!wiredDialogFallback) {
      wiredDialogFallback = true;
      if (!('closedBy' in HTMLDialogElement.prototype)) {
        let pressedOutside = false;
        const isOutside = ev => {
          const r = dlg.getBoundingClientRect();
          return ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom;
        };
        dlg.addEventListener('pointerdown', ev => { pressedOutside = isOutside(ev); });
        dlg.addEventListener('pointerup', ev => { if (pressedOutside && isOutside(ev)) dlg.close(''); });
      }
    }
    return dlg;
  }

  function openModalDialog(titleText, buildBodyFn, badgeText = '') {
    const dlg = ensureVaultDialog();
    if (!dlg) return;
    if (dlg.open) dlg.close('');
    dlg.returnValue = '';
    dlg.replaceChildren();
    const head = el('div', 'vd-head');
    const headLeft = el('div', 'vd-head-left');
    const h2 = el('h2', 'vd-title', titleText);
    h2.id = 'vault-dialog-title';
    if (badgeText) headLeft.append(el('span', 'vt-cont-badge', badgeText));
    headLeft.append(h2);
    const closeBtn = el('button', 'vd-x', '✕');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', '关闭弹窗');
    closeBtn.addEventListener('click', () => dlg.close(''));
    head.append(headLeft, closeBtn);
    dlg.append(head);
    buildBodyFn(dlg, val => dlg.close(val || ''));
    dlg.showModal();
  }

  // Native <dialog> destructive confirmation (autofocuses safe Cancel button & reads returnValue before resetting)
  function confirmVaultDialog(titleText, messageText, okLabel = '确认删除', isDanger = true) {
    return new Promise(resolve => {
      const dlg = ensureVaultDialog();
      if (!dlg) { resolve(false); return; }
      if (dlg.open) dlg.close('');
      dlg.returnValue = '';
      dlg.replaceChildren();

      let done = false;
      const finish = val => {
        if (done) return;
        done = true;
        dlg.returnValue = '';
        if (dlg.open) dlg.close('');
        resolve(val);
      };

      const head = el('div', 'vd-head');
      const h2 = el('h2', 'vd-title', titleText);
      h2.id = 'vault-dialog-title';
      const closeBtn = el('button', 'vd-x', '✕');
      closeBtn.type = 'button';
      closeBtn.setAttribute('aria-label', '关闭弹窗');
      closeBtn.addEventListener('click', () => finish(false));
      head.append(h2, closeBtn);

      const form = el('form', 'vd-form');
      form.method = 'dialog';
      const msgP = el('p', 'muted', messageText);
      msgP.style.margin = '2px 0 8px';
      msgP.style.lineHeight = '1.6';

      const foot = el('div', 'ask-row');
      const cancelBtn = el('button', '', X.cancel || '取消');
      cancelBtn.type = 'button';
      cancelBtn.autofocus = true;
      cancelBtn.addEventListener('click', () => finish(false));

      const okBtn = el('button', isDanger ? 'primary danger-fill' : 'primary', okLabel);
      okBtn.type = 'button';
      okBtn.addEventListener('click', () => finish(true));

      foot.append(cancelBtn, okBtn);
      form.append(msgP, foot);
      dlg.append(head, form);

      dlg.addEventListener('close', () => {
        const confirmed = dlg.returnValue === 'confirm';
        dlg.returnValue = '';
        if (!done) {
          done = true;
          resolve(confirmed);
        }
      }, { once: true });

      dlg.showModal();
      cancelBtn.focus();
    });
  }

  function makeField(id, labelText, controlEl, hintText = '') {
    const wrap = el('div', 'vd-field');
    const lbl = el('label', 'vd-label', labelText);
    lbl.htmlFor = id;
    const focusTarget = ['INPUT', 'SELECT', 'TEXTAREA'].includes(controlEl.tagName)
      ? controlEl
      : (controlEl.querySelector?.('input, select, textarea') || controlEl);
    focusTarget.id = id;
    wrap.append(lbl, controlEl);
    if (hintText) {
      const hint = el('span', 'vd-hint', hintText);
      hint.id = id + '-hint';
      focusTarget.setAttribute('aria-describedby', hint.id);
      wrap.append(hint);
    }
    return wrap;
  }

  function configureIdentifierInput(inp, type = 'text', autocomplete = 'username') {
    inp.type = type;
    inp.autocomplete = autocomplete;
    inp.setAttribute('autocorrect', 'off');
    inp.setAttribute('autocapitalize', 'none');
    inp.spellcheck = false;
    return inp;
  }

  function descendantGroupSet(rootGid) {
    const cached = descendantsByGroupUuid.get(rootGid);
    if (cached) return cached;
    const set = new Set([rootGid]);
    const groups = vaultState?.groups || [];
    let added = true;
    while (added) {
      added = false;
      for (const g of groups) {
        if (g.parentUuid && set.has(g.parentUuid) && !set.has(g.uuid)) {
          set.add(g.uuid);
          added = true;
        }
      }
    }
    return set;
  }

  function buildGroupSelect(defaultGroupUuid = '') {
    const sel = el('select');
    sel.name = 'groupUuid';
    const groups = (vaultState?.groups || []).filter(g => !g.isRoot);
    const list = groups.length ? groups : (vaultState?.groups || []);
    for (const g of list) {
      const opt = el('option', '', `${'　'.repeat(g.depth || 0)}📁 ${g.name}`);
      opt.value = g.uuid;
      sel.append(opt);
    }
    const prefer = (defaultGroupUuid && defaultGroupUuid !== 'all') ? defaultGroupUuid : '';
    if (prefer && list.some(g => g.uuid === prefer)) {
      sel.value = prefer;
    } else if (list.length) {
      sel.value = list[0].uuid;
    }
    return sel;
  }

  function containerNoOf(idOrNo) {
    const raw = String(idOrNo || '').trim();
    if (!raw) return '';
    if (/^\d+$/.test(raw)) return raw;
    const m = raw.match(/firefox-container-(\d+)$/i) || raw.match(/(\d+)$/);
    return m ? m[1] : '';
  }

  function isEntryBound(item, st = vaultState) {
    if (!item || item.entryKind === 'api') return false;
    if (typeof item.containerBound === 'boolean') return item.containerBound;
    if (!item.containerId) return false;
    if (st === vaultState && containerByIdMap.size > 0) return containerByIdMap.has(item.containerId);
    const cs = st?.containers;
    return Array.isArray(cs) && cs.length > 0 ? cs.some(c => c.id === item.containerId) : Boolean(item.containerId);
  }

  function formatContDisplay(containerId, containerName, explicitNo = '', st = vaultState) {
    const cObj = containerId
      ? ((st === vaultState && containerByIdMap.size > 0)
        ? containerByIdMap.get(containerId)
        : (st?.containers || []).find(c => c.id === containerId))
      : null;
    const no = String(explicitNo || cObj?.containerNo || containerNoOf(containerId) || '').trim();
    const name = String(containerName || cObj?.label || cObj?.name || '').trim();
    if (no && name) return name.startsWith(`#${no}`) ? name : `#${no} · ${name}`;
    if (no) return `#${no}`;
    return name || '已绑定容器';
  }

  // ---- Direct Export (.kdbx only; CSV disabled) ----
  async function exportVaultDirect(format = 'kdbx') {
    if (String(format || '').toLowerCase() === 'csv') {
      toast('已停用 CSV 格式导出，请导出加密 .kdbx 文件', true);
      return;
    }
    try {
      const pick = await kp('pickFile', { mode: 'save', defaultName: vaultState?.fileName || '密码库.kdbx' });
      if (!pick.hostOffline) {
        if (pick.cancelled || !pick.path) return;
        const r = await kp('exportVault', { format: 'kdbx', savePath: pick.path });
        toast(`已导出：${r.path}`);
        return;
      }
      const res = await kp('exportVault', { format: 'kdbx' });
      triggerBrowserDownload(res);
      toast(`已导出 ${res.fileName}`);
    } catch (err) {
      toast(err.message || String(err), true);
    }
  }

  // ---- Unload Vault Helper (disconnects mount & memory without deleting disk .kdbx) ----
  async function confirmAndUnloadVault(onCancelReopen = null, onUnloaded = null) {
    const ok = await confirmVaultDialog(
      '卸载当前密码库？',
      '卸载只会断开当前软件对该密码库的挂载并清空内存缓存，绝不会删除您磁盘上的原 .kdbx 文件。\n卸载后将回到未加载初始页（不会自动重连）；后续手动重新加载该 .kdbx 文件时，会自动按容器号码精准认回原有容器。',
      '卸载密码库',
      true
    );
    if (!ok) {
      if (typeof onCancelReopen === 'function') onCancelReopen();
      return false;
    }
    try {
      revealedPasswords.clear();
      selectedUuids.clear();
      clearUnlockedDom();
      const res = await kp('unloadVault');
      applyVaultState(res, { resetRev: true });
      if (typeof onUnloaded === 'function') onUnloaded();
      renderVault();
      if (Tk.refresh) void Tk.refresh();
      toast('已卸载密码库（磁盘原 .kdbx 文件完好保留）');
      return true;
    } catch (err) {
      toast(err.message || String(err), true);
      return false;
    }
  }

  // ---- v1.6.1 Automatic Legacy Vault Upgrade Wizard Dialog (Single Unified Password) ----
  function openAutoMigrationDialog(st, onDone = null) {
    const legacyCnt = st?.legacyCount || 0;
    const legacyApiCnt = st?.legacyApiCount || 0;
    const legacyLocked = Boolean(st?.legacyVaultLocked);
    const summaryLabel = legacyApiCnt > 0
      ? `${legacyCnt} 个账号与 ${legacyApiCnt} 个 API 密钥`
      : `${legacyCnt} 个账号`;
    let settled = false;
    const finishDone = ok => {
      if (settled) return;
      settled = true;
      if (typeof onDone === 'function') onDone(Boolean(ok));
    };

    openModalDialog('旧密码库一键升级为 KeePass', (dlg, close) => {
      dlg.addEventListener('close', () => finishDone(false), { once: true });
      const form = el('form', 'vd-form');
      let mode = 'new'; // 'new' | 'merge'
      let chosenNewPath = '';
      let chosenNewLeaf = '密码库.kdbx';
      let pickedMergePath = '';
      let pickedMergeLeaf = '';
      let pickedMergeBase64 = '';

      const banner = el('div', 'vault-legacy-tip');
      banner.append(
        el('div', '', `检测到本地存有 ${summaryLabel}，现已将主密码与 KeePass (.kdbx) 合并为唯一密码库（全部账号、2FA 与 API 密钥统一存入 .kdbx，不再重复输入两个密码）。`)
      );
      form.append(banner);

      const modeFieldset = el('fieldset', 'vd-radio-fieldset');
      modeFieldset.append(el('legend', '', '升级方式'));
      const modeWrap = el('div', 'vd-form');
      modeWrap.style.marginTop = '6px';
      const cardNew = el('label', 'vd-mig-card');
      const rNew = el('input');
      rNew.type = 'radio';
      rNew.name = 'migMode';
      rNew.value = 'new';
      rNew.checked = true;
      const bNew = el('span', 'vd-mig-body');
      bNew.append(
        el('span', 'vd-mig-title', `直接生成新 .kdbx 并自动迁入全部 ${summaryLabel}（推荐）`),
        el('span', 'vd-mig-desc', '自动保留原有分组、1:1 容器绑定与全部 API 密钥，也可自选保存到同步目录')
      );
      cardNew.append(rNew, bNew);

      const cardMerge = el('label', 'vd-mig-card');
      const rMerge = el('input');
      rMerge.type = 'radio';
      rMerge.name = 'migMode';
      rMerge.value = 'merge';
      const bMerge = el('span', 'vd-mig-body');
      bMerge.append(
        el('span', 'vd-mig-title', '合入我电脑上已有的 .kdbx 文件'),
        el('span', 'vd-mig-desc', '选择现有 KeePass 文件解锁后，自动把账号与 API 密钥补齐进去')
      );
      cardMerge.append(rMerge, bMerge);
      modeWrap.append(cardNew, cardMerge);
      modeFieldset.append(modeWrap);
      form.append(modeFieldset);

      // New .kdbx fields — SINGLE password when legacyLocked is true!
      const newPane = el('div', 'vd-form');
      const newPathRow = el('div', 'row vd-file-row');
      const newPathTxt = el('span', 'muted small mono vd-path-txt', '默认保存：当前配置目录 / keepass / 密码库.kdbx');
      const changePathBtn = Tk.btn('更改保存位置…', async () => {
        try {
          const r = await kp('pickFile', { mode: 'save', defaultName: '密码库.kdbx' });
          if (!r.hostOffline && !r.cancelled && r.path) {
            chosenNewPath = r.path;
            chosenNewLeaf = r.leafName || '密码库.kdbx';
            newPathTxt.textContent = chosenNewPath;
            newPathTxt.classList.remove('muted');
          }
        } catch (e) { toast(e.message, true); }
      }, 'sm');
      newPathRow.append(newPathTxt, changePathBtn);

      const pw1 = configureIdentifierInput(el('input'), 'password', legacyLocked ? 'current-password' : 'new-password');
      pw1.name = 'masterPassword';
      pw1.required = true;
      pw1.placeholder = legacyLocked
        ? '输入您现有的主密码（直接沿用为 KeePass 唯一密码）'
        : '设置唯一主密码（KeePass / KeePassXC 打开此文件共用该密码）';

      const pw1Wrap = el('div', 'vd-inline-ctrl');
      const pw1Eye = Tk.btn('显示', () => {
        const show = pw1.type === 'password';
        pw1.type = show ? 'text' : 'password';
        pw1Eye.textContent = show ? '隐藏' : '显示';
        pw1Eye.setAttribute('aria-pressed', show ? 'true' : 'false');
      }, 'sm');
      pw1Eye.setAttribute('aria-pressed', 'false');
      pw1Wrap.append(pw1, pw1Eye);

      let pw2 = null;
      newPane.append(
        newPathRow,
        makeField(
          'vd-mig-pw1',
          legacyLocked ? '主密码 *' : '设置 KeePass 主密码 *',
          pw1Wrap,
          legacyLocked ? '直接沿用您现有的主密码作为 KeePass 唯一主密码，无需输入两个密码' : ''
        )
      );
      if (!legacyLocked) {
        pw2 = configureIdentifierInput(el('input'), 'password', 'new-password');
        pw2.name = 'confirmPassword';
        pw2.required = true;
        pw2.placeholder = '再次输入主密码确认';
        newPane.append(makeField('vd-mig-pw2', '确认主密码 *', pw2));
      }
      // Ensure label htmlFor points directly to pw1 input
      const pw1Lbl = newPane.querySelector('label[for="vd-mig-pw1"]');
      if (pw1Lbl) pw1.id = 'vd-mig-pw1';

      // Merge existing .kdbx fields
      const mergePane = el('div', 'vd-form');
      mergePane.hidden = true;
      const mergePathRow = el('div', 'row vd-file-row');
      const mergePathTxt = el('span', 'muted small mono vd-path-txt', '请选择电脑上已有的 .kdbx 文件');
      const pickMergeBtn = Tk.btn('选择 .kdbx 文件…', async () => {
        try {
          const r = await kp('pickFile', { mode: 'open' });
          if (r.hostOffline) {
            const inp = el('input'); inp.type = 'file'; inp.accept = '.kdbx';
            inp.onchange = async () => {
              const f = inp.files?.[0];
              if (f) {
                pickedMergeLeaf = f.name;
                pickedMergeBase64 = await fileToBase64(f);
                mergePathTxt.textContent = f.name;
                mergePathTxt.classList.remove('muted');
              }
            };
            inp.click();
          } else if (!r.cancelled && r.path) {
            pickedMergePath = r.path;
            pickedMergeLeaf = r.leafName || r.path.split(/[\\/]/).pop();
            mergePathTxt.textContent = pickedMergePath;
            mergePathTxt.classList.remove('muted');
          }
        } catch (e) { toast(e.message, true); }
      }, 'sm');
      mergePathRow.append(mergePathTxt, pickMergeBtn);

      const mergePw = configureIdentifierInput(el('input'), 'password', 'current-password');
      mergePw.name = 'mergePassword';
      mergePw.placeholder = '输入主密码';
      mergePane.append(mergePathRow, makeField('vd-mig-mpw', 'KeePass 主密码', mergePw));

      form.append(newPane, mergePane);

      const syncModeUi = () => {
        mode = rMerge.checked ? 'merge' : 'new';
        newPane.hidden = mode !== 'new';
        mergePane.hidden = mode !== 'merge';
        pw1.required = mode === 'new';
        if (pw2) pw2.required = mode === 'new';
        errEl.textContent = '';
      };
      rNew.addEventListener('change', syncModeUi);
      rMerge.addEventListener('change', syncModeUi);

      const errEl = el('p', 'vd-err');
      errEl.setAttribute('aria-live', 'polite');
      form.append(errEl);

      pw1.addEventListener('input', () => { errEl.textContent = ''; pw1.removeAttribute('aria-invalid'); });
      if (pw2) pw2.addEventListener('input', () => { errEl.textContent = ''; pw2.removeAttribute('aria-invalid'); });
      mergePw.addEventListener('input', () => { errEl.textContent = ''; mergePw.removeAttribute('aria-invalid'); });

      const foot = el('div', 'ask-row');
      const laterBtn = Tk.btn('稍后处理', () => {
        try { sessionStorage.setItem('bam_v161_mig_dismissed', '1'); } catch (_) {}
        finishDone(false);
        close();
      });
      const submitBtn = el('button', 'primary', '一键迁移并启用');
      submitBtn.type = 'submit';
      foot.append(laterBtn, submitBtn);
      form.append(foot);

      form.addEventListener('submit', async e => {
        e.preventDefault();
        errEl.textContent = '';

        if (mode === 'new') {
          if (!pw1.value) {
            errEl.textContent = legacyLocked ? '请输入主密码' : '请设置 KeePass 主密码';
            pw1.setAttribute('aria-invalid', 'true');
            pw1.focus();
            return;
          }
          if (pw2 && pw1.value !== pw2.value) {
            errEl.textContent = '两次输入的主密码不一致';
            pw2.setAttribute('aria-invalid', 'true');
            pw2.focus();
            return;
          }
          submitBtn.disabled = true;
          submitBtn.textContent = '正在加密合并…';
          try {
            const res = await kp('createVault', {
              path: chosenNewPath,
              fileName: chosenNewLeaf,
              password: pw1.value,
              migrateLegacy: true,
              legacyMasterPassword: pw1.value
            });
            applyVaultState(res, { resetRev: true });
            clearUnlockedDom();
            finishDone(true);
            close();
            toast(`已完成合并并启用 KeePass 密码库（共迁入 ${res.entries.length} 条记录）`);
            if (!onDone) Tk.showTab('vault');
            renderVault();
          } catch (err) {
            errEl.textContent = err.message || String(err);
            pw1.setAttribute('aria-invalid', 'true');
            submitBtn.disabled = false;
            submitBtn.textContent = '一键迁移并启用';
            pw1.focus();
          }
        } else {
          if (!pickedMergePath && !pickedMergeBase64) {
            errEl.textContent = '请先选择电脑上已有的 .kdbx 文件';
            pickMergeBtn.focus();
            return;
          }
          submitBtn.disabled = true;
          submitBtn.textContent = '正在解锁并合入…';
          try {
            const res = await kp('openVault', {
              path: pickedMergePath,
              fileName: pickedMergeLeaf,
              base64: pickedMergeBase64,
              password: mergePw.value,
              migrateLegacy: true,
              legacyMasterPassword: mergePw.value
            });
            applyVaultState(res, { resetRev: true });
            clearUnlockedDom();
            finishDone(true);
            close();
            toast(`已挂载 ${pickedMergeLeaf} 并自动合入全部存量账号与 API 密钥`);
            if (!onDone) Tk.showTab('vault');
            renderVault();
          } catch (err) {
            errEl.textContent = err.message || String(err);
            mergePw.setAttribute('aria-invalid', 'true');
            submitBtn.disabled = false;
            submitBtn.textContent = '一键迁移并启用';
            mergePw.focus();
          }
        }
      });

      dlg.append(form);
      setTimeout(() => pw1.focus(), 30);
    }, '统一密码库');
  }

  // ---- Create New .kdbx Dialog ----
  function openCreateVaultDialog(st, onDone = null) {
    if (((st?.legacyCount || 0) > 0 || (st?.legacyApiCount || 0) > 0 || st?.legacyVaultLocked) && !st?.configured) {
      openAutoMigrationDialog(st, onDone);
      return;
    }
    let settled = false;
    const finishDone = ok => {
      if (settled) return;
      settled = true;
      if (typeof onDone === 'function') onDone(Boolean(ok));
    };
    openModalDialog('新建 KeePass 密码库 (.kdbx)', (dlg, close) => {
      dlg.addEventListener('close', () => finishDone(false), { once: true });
      const form = el('form', 'vd-form');
      let chosenPath = '';
      let chosenLeaf = '密码库.kdbx';

      const pathBox = el('div', 'row vd-file-row');
      const pathText = el('span', 'muted small mono vd-path-txt', '默认保存到当前配置目录（也可点右侧选网盘目录，与 KeePassXC 实时互通）');
      const pickSaveBtn = Tk.btn('选择保存位置…', async () => {
        try {
          const r = await kp('pickFile', { mode: 'save', defaultName: '密码库.kdbx' });
          if (r.hostOffline) {
            toast('当前环境将保存在浏览器本地安全库中');
            return;
          }
          if (!r.cancelled && r.path) {
            chosenPath = r.path;
            chosenLeaf = r.leafName || '密码库.kdbx';
            pathText.textContent = chosenPath;
            pathText.classList.remove('muted');
          }
        } catch (e) { toast(e.message, true); }
      }, 'sm');
      pathBox.append(pathText, pickSaveBtn);
      form.append(pathBox);

      const pw1 = configureIdentifierInput(el('input'), 'password', 'new-password');
      pw1.name = 'masterPassword';
      pw1.placeholder = '设置唯一主密码（账号、2FA 与全部 API 密钥共用此密码）';
      pw1.required = true;

      const pw2 = configureIdentifierInput(el('input'), 'password', 'new-password');
      pw2.name = 'confirmPassword';
      pw2.placeholder = '再次输入主密码确认';
      pw2.required = true;

      form.append(
        makeField('vd-new-pw1', '主密码 *', pw1),
        makeField('vd-new-pw2', '确认主密码 *', pw2)
      );

      const errEl = el('p', 'vd-err');
      errEl.setAttribute('aria-live', 'polite');
      form.append(errEl);

      const foot = el('div', 'ask-row');
      const cancelBtn = Tk.btn('取消', () => { finishDone(false); close(); });
      const submitBtn = el('button', 'primary', '创建并解锁');
      submitBtn.type = 'submit';
      foot.append(cancelBtn, submitBtn);
      form.append(foot);

      pw1.addEventListener('input', () => { errEl.textContent = ''; pw1.removeAttribute('aria-invalid'); });
      pw2.addEventListener('input', () => { errEl.textContent = ''; pw2.removeAttribute('aria-invalid'); });

      form.addEventListener('submit', async e => {
        e.preventDefault();
        if (!pw1.value) { errEl.textContent = '请输入主密码'; pw1.setAttribute('aria-invalid', 'true'); pw1.focus(); return; }
        if (pw1.value !== pw2.value) { errEl.textContent = '两次输入的主密码不一致'; pw2.setAttribute('aria-invalid', 'true'); pw2.focus(); return; }
        submitBtn.disabled = true;
        submitBtn.textContent = '正在加密创建…';
        try {
          const res = await kp('createVault', {
            path: chosenPath,
            fileName: chosenLeaf,
            password: pw1.value,
            migrateLegacy: true
          });
          applyVaultState(res, { resetRev: true });
          clearUnlockedDom();
          selectedGroupUuid = 'all';
          finishDone(true);
          close();
          toast('已创建并解锁 KeePass 密码库');
          renderVault();
        } catch (err) {
          errEl.textContent = err.message || String(err);
          submitBtn.disabled = false;
          submitBtn.textContent = '创建并解锁';
        }
      });

      dlg.append(form);
      setTimeout(() => pw1.focus(), 30);
    });
  }

  // ---- Single-Password Quick Unlock Modal (replaces legacy dual-password prompt) ----
  function openQuickUnlockModal(st, onDone = null) {
    let settled = false;
    const finishDone = ok => {
      if (settled) return;
      settled = true;
      if (typeof onDone === 'function') onDone(Boolean(ok));
    };
    openModalDialog('解锁密码库', (dlg, close) => {
      dlg.addEventListener('close', () => finishDone(false), { once: true });
      const form = el('form', 'vd-form');
      form.append(
        el('p', 'muted small mono vd-path-txt', st?.kdbxPath || st?.fileName || '密码库.kdbx'),
        el('p', 'muted small', '解锁后即可自动登录全部账号、读取 2FA 动态码与使用全部 API 密钥。')
      );

      const pwWrap = el('div', 'vd-inline-ctrl');
      const pw = configureIdentifierInput(el('input'), 'password', 'current-password');
      pw.id = 'vd-quick-unlock-pw';
      pw.name = 'password';
      pw.placeholder = '输入主密码回车解锁';
      pw.required = true;
      const eyeBtn = Tk.btn('显示', () => {
        const show = pw.type === 'password';
        pw.type = show ? 'text' : 'password';
        eyeBtn.textContent = show ? '隐藏' : '显示';
        eyeBtn.setAttribute('aria-pressed', show ? 'true' : 'false');
      }, 'sm');
      eyeBtn.setAttribute('aria-pressed', 'false');
      pwWrap.append(pw, eyeBtn);

      const fieldWrap = el('div', 'vd-field');
      const lbl = el('label', 'vd-label', '主密码 *');
      lbl.htmlFor = 'vd-quick-unlock-pw';
      fieldWrap.append(lbl, pwWrap);
      form.append(fieldWrap);

      const errEl = el('p', 'vd-err');
      errEl.setAttribute('aria-live', 'polite');
      form.append(errEl);

      const foot = el('div', 'ask-row');
      const unloadBtn = Tk.btn('卸载密码库', () => {
        settled = true;
        close();
        void confirmAndUnloadVault(
          () => openQuickUnlockModal(vaultState || st, onDone),
          () => { if (typeof onDone === 'function') onDone(false); }
        );
      }, 'danger sm');
      const cancelBtn = Tk.btn('稍后解锁', () => {
        try { sessionStorage.setItem('bam_v161_unlock_dismissed', '1'); } catch (_) {}
        finishDone(false);
        close();
      });
      const unlockBtn = el('button', 'primary', '解锁');
      unlockBtn.type = 'submit';
      foot.append(unloadBtn, el('span', 'grow'), cancelBtn, unlockBtn);
      form.append(foot);

      pw.addEventListener('input', () => { errEl.textContent = ''; pw.removeAttribute('aria-invalid'); });
      form.addEventListener('submit', async e => {
        e.preventDefault();
        if (!pw.value) {
          errEl.textContent = '请输入主密码';
          pw.setAttribute('aria-invalid', 'true');
          pw.focus();
          return;
        }
        unlockBtn.disabled = true;
        unlockBtn.textContent = '解锁中…';
        try {
          const res = await kp('unlock', { password: pw.value });
          applyVaultState(res, { resetRev: true });
          finishDone(true);
          close();
          toast('密码库已解锁');
          renderVault();
          if (Tk.refresh) void Tk.refresh();
        } catch (err) {
          errEl.textContent = err.message || String(err);
          pw.setAttribute('aria-invalid', 'true');
          unlockBtn.disabled = false;
          unlockBtn.textContent = '解锁';
          pw.focus();
          pw.select();
        }
      });

      dlg.append(form);
      setTimeout(() => pw.focus(), 30);
    });
  }

  // ---- Pick & Open Existing .kdbx Dialog ----
  async function pickAndOpenExistingVault(st, onDone = null) {
    let settled = false;
    const finishDone = ok => {
      if (settled) return;
      settled = true;
      if (typeof onDone === 'function') onDone(Boolean(ok));
    };
    const fallbackInput = el('input');
    fallbackInput.type = 'file';
    fallbackInput.accept = '.kdbx';
    fallbackInput.hidden = true;

    let pickedPath = '';
    let pickedLeaf = '';
    let pickedBase64 = '';

    try {
      const r = await kp('pickFile', { mode: 'open' });
      if (r.hostOffline) {
        document.body.append(fallbackInput);
        const f = await new Promise(res => {
          fallbackInput.onchange = () => res(fallbackInput.files?.[0] || null);
          fallbackInput.oncancel = () => res(null);
          fallbackInput.click();
        });
        fallbackInput.remove();
        if (!f) { finishDone(false); return; }
        pickedLeaf = f.name;
        pickedBase64 = await fileToBase64(f);
      } else {
        if (r.cancelled || !r.path) { finishDone(false); return; }
        pickedPath = r.path;
        pickedLeaf = r.leafName || r.path.split(/[\\/]/).pop();
      }
    } catch (e) {
      toast(e.message, true);
      finishDone(false);
      return;
    }

    openModalDialog(`打开 KeePass：${pickedLeaf}`, (dlg, close) => {
      dlg.addEventListener('close', () => finishDone(false), { once: true });
      const form = el('form', 'vd-form');
      if (pickedPath) {
        form.append(el('p', 'muted small mono vd-path-txt', pickedPath));
      }
      const pw = configureIdentifierInput(el('input'), 'password', 'current-password');
      pw.name = 'password';
      pw.placeholder = '输入该 .kdbx 文件的主密码';
      form.append(makeField('vd-open-pw', 'KeePass 主密码', pw));

      let kfPath = '', kfBase64 = '', kfName = '';
      const det = el('details', 'vd-details');
      const sum = el('summary', '', '使用密钥文件 (.key / .keyx，可选)');
      const kfBody = el('div', 'row vd-kf-row');
      const kfTxt = el('span', 'muted small mono', '未选择密钥文件');
      const kfBtn = Tk.btn('选择密钥文件…', async () => {
        const r = await kp('pickFile', { mode: 'keyfile' }).catch(() => ({ hostOffline: true }));
        if (r.hostOffline) {
          const inp = el('input'); inp.type = 'file'; inp.accept = '.key,.keyx,*/*';
          inp.onchange = async () => {
            const f = inp.files?.[0];
            if (f) { kfName = f.name; kfBase64 = await fileToBase64(f); kfTxt.textContent = kfName; }
          };
          inp.click();
        } else if (!r.cancelled && r.path) {
          kfPath = r.path; kfName = r.leafName; kfTxt.textContent = kfName;
        }
      }, 'sm');
      kfBody.append(kfBtn, kfTxt);
      det.append(sum, kfBody);
      form.append(det);

      if ((st?.legacyCount || 0) > 0 || (st?.legacyApiCount || 0) > 0) {
        form.append(el('p', 'small vault-legacy-tip', '解锁后将自动把本地存量账号与 API 密钥合并入此密码库并清理旧副本。'));
      }

      const errEl = el('p', 'vd-err');
      errEl.setAttribute('aria-live', 'polite');
      form.append(errEl);

      const foot = el('div', 'ask-row');
      const submitBtn = el('button', 'primary', '解锁并挂载');
      submitBtn.type = 'submit';
      foot.append(Tk.btn('取消', () => { finishDone(false); close(); }), submitBtn);
      form.append(foot);

      pw.addEventListener('input', () => { errEl.textContent = ''; });
      form.addEventListener('submit', async e => {
        e.preventDefault();
        submitBtn.disabled = true;
        submitBtn.textContent = '正在解密…';
        try {
          const res = await kp('openVault', {
            path: pickedPath,
            fileName: pickedLeaf,
            base64: pickedBase64,
            password: pw.value,
            keyfilePath: kfPath,
            keyfileBase64: kfBase64,
            keyfileName: kfName,
            migrateLegacy: ((st?.legacyCount || 0) + (st?.legacyApiCount || 0)) > 0,
            legacyMasterPassword: pw.value
          });
          applyVaultState(res, { resetRev: true });
          clearUnlockedDom();
          selectedGroupUuid = 'all';
          finishDone(true);
          close();
          toast(`已挂载并解锁 ${pickedLeaf}（共 ${res.entries.length} 条记录，实时自动同步已开启）`);
          renderVault();
          if (Tk.refresh) void Tk.refresh();
        } catch (err) {
          errEl.textContent = err.message || String(err);
          submitBtn.disabled = false;
          submitBtn.textContent = '解锁并挂载';
          pw.select();
        }
      });

      dlg.append(form);
      setTimeout(() => pw.focus(), 30);
    });
  }

  // ---- Add / Edit Entry Dialog (1:1 Account Credential OR API Key in .kdbx) ----
  async function openEntryDialog(existingUuid = null, preferContainerId = '', defaultGroupUuid = '') {
    let detail = null;
    if (existingUuid) {
      try {
        const r = await kp('getEntrySecret', { uuid: existingUuid });
        detail = r.entry;
      } catch (e) { toast(e.message, true); return; }
    } else if (preferContainerId) {
      const boundEntry = (vaultState?.entries || []).find(e => e.entryKind !== 'api' && e.containerId === preferContainerId);
      if (boundEntry) {
        return openEntryDialog(boundEntry.uuid);
      }
    }

    const containers = vaultState?.containers || [];
    const preferCont = preferContainerId ? containers.find(c => c.id === preferContainerId) : null;
    const detailStateEntry = detail ? (vaultState?.entries || []).find(e => e.uuid === detail.uuid) : null;
    const detailBound = detail
      ? (detailStateEntry ? isEntryBound(detailStateEntry) : Boolean(detail.containerId && containers.some(c => c.id === detail.containerId)))
      : false;
    const boundCids = new Set(
      (vaultState?.entries || [])
        .filter(e => e.entryKind !== 'api' && (!detail || e.uuid !== detail.uuid) && isEntryBound(e))
        .map(e => e.containerId)
        .filter(Boolean)
    );
    const idleContainers = containers.filter(c => !boundCids.has(c.id));
    const fallbackGrp = defaultGroupUuid || (selectedGroupUuid !== 'all' ? selectedGroupUuid : '');
    const selectedGrpObj = (vaultState?.groups || []).find(g => g.uuid === fallbackGrp);
    const initialIsApi = detail
      ? detail.entryKind === 'api'
      : Boolean(!preferContainerId && selectedGrpObj && /^API(\s*密钥)?(\/|$)/i.test(selectedGrpObj.path || selectedGrpObj.name || ''));

    const computeBadgeForChoice = (isApi, bindVal) => {
      if (isApi) return 'API 密钥（不占浏览器容器）';
      if (bindVal === '__auto_create__') return '保存时自动新建独立容器';
      if (bindVal === '__none__') return '未建容器（暂不占用容器）';
      const cHit = containers.find(c => c.id === bindVal);
      if (cHit) return `容器：${formatContDisplay(cHit.id, cHit.label, cHit.containerNo)}`;
      if (detail?.containerName) return `容器：${formatContDisplay(detail.containerId, detail.containerName, detailStateEntry?.containerNo)}`;
      return '1:1 绑定容器';
    };

    const initialBindVal = initialIsApi
      ? '__none__'
      : detail
        ? (detailBound ? detail.containerId : (preferCont ? preferCont.id : '__none__'))
        : (preferCont ? preferCont.id : '__auto_create__');

    const headerBadge = computeBadgeForChoice(initialIsApi, initialBindVal);

    openModalDialog(detail ? (initialIsApi ? '编辑 API 密钥' : '编辑账号凭据') : '新建密码库条目', (dlg, close) => {
      const form = el('form', 'vd-form');
      const badgeEl = dlg.querySelector('.vt-cont-badge');

      // 2-option visible radio group per modern-web-guidance forms Selection Control Decision Matrix
      const kindFieldset = el('fieldset', 'vd-radio-fieldset');
      kindFieldset.append(el('legend', '', '条目类型'));
      const kindRow = el('div', 'vd-radio-row');
      const rKindAcct = el('input');
      rKindAcct.type = 'radio';
      rKindAcct.name = 'entryKind';
      rKindAcct.value = 'account';
      rKindAcct.checked = !initialIsApi;
      const lblKindAcct = el('label', 'vd-radio-opt');
      lblKindAcct.append(rKindAcct, el('span', '', '账号凭据（1:1 绑定容器）'));

      const rKindApi = el('input');
      rKindApi.type = 'radio';
      rKindApi.name = 'entryKind';
      rKindApi.value = 'api';
      rKindApi.checked = initialIsApi;
      const lblKindApi = el('label', 'vd-radio-opt');
      lblKindApi.append(rKindApi, el('span', '', 'API 密钥（Gemini / 云网关 / 自定义）'));
      kindRow.append(lblKindAcct, lblKindApi);
      kindFieldset.append(kindRow);
      if (!preferContainerId) form.append(kindFieldset);

      // 4-option visible radio group for API service
      const apiSvcFieldset = el('fieldset', 'vd-radio-fieldset');
      apiSvcFieldset.append(el('legend', '', 'API 服务用途'));
      const apiSvcRow = el('div', 'vd-radio-row');
      const curApiSvc = detail?.apiService || 'gemini';
      const apiRadios = [];
      for (const [val, txt] of [['gemini', 'Gemini API'], ['muse', '私人云网关'], ['gdrive', 'Google 网盘'], ['custom', '其他自定义 API']]) {
        const ri = el('input');
        ri.type = 'radio';
        ri.name = 'apiService';
        ri.value = val;
        ri.checked = curApiSvc === val;
        apiRadios.push(ri);
        const lb = el('label', 'vd-radio-opt');
        lb.append(ri, el('span', '', txt));
        apiSvcRow.append(lb);
      }
      apiSvcFieldset.append(apiSvcRow);
      form.append(apiSvcFieldset);

      // Container Binding Select for Account Entries (0 auto-login)
      const contSel = el('select');
      contSel.name = 'containerBind';
      const addContOpt = (val, txt) => {
        const o = el('option', '', txt);
        o.value = val;
        contSel.append(o);
      };
      if (detail && detailBound) {
        addContOpt(
          detail.containerId,
          `当前绑定：${formatContDisplay(detail.containerId, detail.containerName, detailStateEntry?.containerNo || detail.containerNo)}`
        );
        for (const c of idleContainers) {
          if (c.id !== detail.containerId) addContOpt(c.id, `空闲容器：${formatContDisplay(c.id, c.label, c.containerNo)}`);
        }
      } else {
        if (preferCont) {
          addContOpt(preferCont.id, `指定容器：${formatContDisplay(preferCont.id, preferCont.label, preferCont.containerNo)}`);
        }
        addContOpt('__auto_create__', '自动新建独立容器');
        const savedNo = detailStateEntry?.savedContainerNo || detail?.savedContainerNo || '';
        addContOpt('__none__', savedNo ? `暂不创建容器（原记录 #${savedNo}）` : '暂不创建容器');
        for (const c of idleContainers) {
          if (!preferCont || c.id !== preferCont.id) {
            addContOpt(c.id, `绑定空闲容器：${formatContDisplay(c.id, c.label, c.containerNo)}`);
          }
        }
      }
      if ([...contSel.options].some(o => o.value === initialBindVal)) contSel.value = initialBindVal;
      const contField = makeField(
        'vd-e-cont',
        '容器绑定',
        contSel,
        detail && detailBound ? '已 1:1 深度绑定容器号码（不会触发自动登录）' : '新建容器或绑定空闲容器均不会触发自动登录'
      );
      form.append(contField);

      const grid1 = el('div', 'vd-grid2');
      const grpSel = buildGroupSelect(detail ? detail.groupUuid : fallbackGrp);

      const titleInp = el('input');
      titleInp.type = 'text';
      titleInp.name = 'title';
      titleInp.placeholder = '如 Google 主号 / Gemini Key 1';
      titleInp.value = detail ? detail.title : '';

      grid1.append(
        makeField('vd-e-group', 'KeePass 分组', grpSel),
        makeField('vd-e-title', '标题 / 名称', titleInp)
      );
      form.append(grid1);

      const grid2 = el('div', 'vd-grid2');
      const userInp = configureIdentifierInput(el('input'), 'text', 'username');
      userInp.name = 'username';
      userInp.placeholder = '邮箱或登录用户名';
      userInp.value = detail ? detail.username : '';

      const urlInp = configureIdentifierInput(el('input'), 'text', 'url');
      urlInp.name = 'url';
      urlInp.placeholder = '如 accounts.google.com';
      urlInp.value = detail ? detail.url : '';

      const userField = makeField('vd-e-user', '账号 / 邮箱', userInp);
      const urlField = makeField('vd-e-url', '网址', urlInp);
      grid2.append(userField, urlField);
      form.append(grid2);

      const passWrap = el('div', 'vd-inline-ctrl');
      const passInp = configureIdentifierInput(el('input'), 'password', 'new-password');
      passInp.name = 'password';
      passInp.value = detail ? detail.password : '';
      const eyeBtn = Tk.btn('显示', () => {
        const show = passInp.type === 'password';
        passInp.type = show ? 'text' : 'password';
        eyeBtn.textContent = show ? '隐藏' : '显示';
        eyeBtn.setAttribute('aria-pressed', show ? 'true' : 'false');
      }, 'sm');
      eyeBtn.setAttribute('aria-pressed', 'false');
      const genBtn = Tk.btn('随机生成', () => {
        passInp.value = genRandomPassword(20);
        passInp.type = 'text';
        eyeBtn.textContent = '隐藏';
        eyeBtn.setAttribute('aria-pressed', 'true');
      }, 'sm');
      passWrap.append(passInp, eyeBtn, genBtn);
      const passField = makeField('vd-e-pass', '密码', passWrap);
      passInp.id = 'vd-e-pass';
      form.append(passField);

      const otpInp = configureIdentifierInput(el('input'), 'text', 'off');
      otpInp.name = 'otpSecret';
      otpInp.placeholder = '粘贴 Base32 密钥 或 otpauth://totp/... 链接（选填）';
      otpInp.value = detail ? detail.otpSecret : '';
      const otpField = makeField(
        'vd-e-otp',
        '二步验证密钥 (2FA / TOTP)',
        otpInp,
        detail?.otpSecret
          ? '✓ 已设置 TOTP 密钥（点击列表前方小钟表图标即可复制验证码）'
          : '同时写入 KeePass 2 与 KeePassXC 标准 TOTP 字段'
      );
      const otpHintEl = otpField.querySelector('.vd-hint');
      otpInp.addEventListener('input', async () => {
        const v = otpInp.value.trim();
        if (!v) { otpHintEl.textContent = '同时写入 KeePass 2 与 KeePassXC 标准 TOTP 字段'; return; }
        const p = await kp('previewTotp', { otpSecret: v }).catch(() => ({ valid: false }));
        otpHintEl.textContent = p.valid
          ? `✓ TOTP 密钥格式有效（当前验证码 ${p.totpCode || ''}，剩余 ${p.totpRemaining || 0}s）`
          : '密钥尚未满 16 位有效 Base32 字符';
      });
      form.append(otpField);

      const applyEntryKindUi = () => {
        const isApi = rKindApi.checked;
        apiSvcFieldset.hidden = !isApi;
        contField.hidden = isApi;
        otpField.hidden = isApi;
        genBtn.hidden = isApi;
        const passLbl = passField.querySelector('label');
        const userLbl = userField.querySelector('label');
        if (passLbl) passLbl.textContent = isApi ? 'API Key / 密钥 *' : '密码';
        if (userLbl) userLbl.textContent = isApi ? '标识 / 账号（选填）' : '账号 / 邮箱';
        userInp.placeholder = isApi ? '如 gemini-main（选填）' : '邮箱或登录用户名';
        passInp.placeholder = isApi ? '粘贴 API Key（如 AIza... / fbk_...）' : '';
        if (badgeEl) {
          badgeEl.textContent = computeBadgeForChoice(isApi, contSel.value);
        }
        if (isApi && !detail) {
          const apiGrp = (vaultState?.groups || []).find(g => g.name === 'API 密钥' || /^API 密钥(\/|$)/.test(g.path || ''));
          if (apiGrp && (!selectedGrpObj || !/^API 密钥/.test(selectedGrpObj.path || ''))) {
            grpSel.value = apiGrp.uuid;
          }
        }
      };
      rKindAcct.addEventListener('change', applyEntryKindUi);
      rKindApi.addEventListener('change', applyEntryKindUi);
      contSel.addEventListener('change', () => {
        if (badgeEl) badgeEl.textContent = computeBadgeForChoice(rKindApi.checked, contSel.value);
      });
      applyEntryKindUi();

      const notesInp = el('textarea');
      notesInp.rows = 2;
      notesInp.name = 'notes';
      notesInp.placeholder = '辅助邮箱、恢复码、订阅备注等…';
      notesInp.value = detail ? detail.notes : '';
      form.append(makeField('vd-e-notes', '备注', notesInp));

      // KeePass / KeePassXC Tags & Custom String Attributes (<details>)
      const cfRowsState = (detail?.customFields || []).map(cf => ({ ...cf }));
      const extraDet = el('details', 'vd-details');
      if (cfRowsState.length > 0 || detail?.tags) extraDet.open = true;
      extraDet.append(el('summary', '', `标签与扩展自定义字段${cfRowsState.length ? `（${cfRowsState.length} 项）` : ''}`));
      const extraBody = el('div', 'vd-cf-list');
      const tagsInp = el('input');
      tagsInp.type = 'text';
      tagsInp.placeholder = '多个标签用逗号分隔';
      tagsInp.value = detail?.tags || '';
      extraBody.append(makeField('vd-e-tags', '标签 (Tags)', tagsInp));

      const cfContainer = el('div', 'vd-cf-list');
      const renderCfRows = () => {
        cfContainer.replaceChildren();
        cfRowsState.forEach((item, idx) => {
          const r = el('div', 'vd-cf-row');
          const kInp = el('input');
          kInp.type = 'text';
          kInp.placeholder = '字段名';
          kInp.value = item.key || '';
          kInp.setAttribute('aria-label', '自定义字段名称');
          kInp.addEventListener('input', () => { item.key = kInp.value; });

          const vInp = el('input');
          vInp.type = item.protected ? 'password' : 'text';
          vInp.placeholder = '字段值';
          vInp.value = item.value || '';
          vInp.setAttribute('aria-label', '自定义字段值');
          vInp.addEventListener('input', () => { item.value = vInp.value; });

          const protBtn = Tk.btn(item.protected ? '加密' : '明文', () => {
            item.protected = !item.protected;
            renderCfRows();
          }, 'sm');
          protBtn.setAttribute('aria-pressed', item.protected ? 'true' : 'false');

          const rmBtn = Tk.btn('×', () => {
            cfRowsState.splice(idx, 1);
            renderCfRows();
          }, 'danger sm');
          rmBtn.setAttribute('aria-label', '移除该自定义字段');
          r.append(kInp, vInp, protBtn, rmBtn);
          cfContainer.append(r);
        });
      };
      renderCfRows();
      const addCfBtn = Tk.btn('＋ 添加自定义字段', () => {
        cfRowsState.push({ key: '', value: '', protected: false });
        renderCfRows();
      }, 'sm');
      extraBody.append(cfContainer, addCfBtn);
      extraDet.append(extraBody);
      form.append(extraDet);

      if (detail && Array.isArray(detail.history) && detail.history.length > 0) {
        const histDet = el('details', 'vd-details');
        histDet.append(el('summary', '', `历史旧密码记录（${detail.history.length} 条）`));
        const histList = el('div', 'vd-hist-list');
        detail.history.forEach(h => {
          const itemRow = el('div', 'vd-hist-row');
          const dt = h.modifiedAt ? new Date(h.modifiedAt).toLocaleString('zh-CN', { hour12: false }) : '历史版本';
          itemRow.append(
            el('span', 'muted small', dt),
            el('code', 'vd-hist-pw', h.password || '（空）'),
            Tk.btn('复制', async () => {
              const val = h.password || '';
              if (!val) return;
              await navigator.clipboard.writeText(val);
              schedulePageClipboardClear(val);
              toast('已复制该历史旧密码（20秒后自动清空剪贴板）');
            }, 'sm')
          );
          histList.append(itemRow);
        });
        histDet.append(histList);
        form.append(histDet);
      }

      const errEl = el('p', 'vd-err');
      errEl.setAttribute('aria-live', 'polite');
      form.append(errEl);

      const foot = el('div', 'ask-row');
      const saveBtn = el('button', 'primary', '保存到 .kdbx');
      saveBtn.type = 'submit';
      foot.append(Tk.btn('取消', () => close()), saveBtn);
      form.append(foot);

      userInp.addEventListener('input', () => { errEl.textContent = ''; userInp.removeAttribute('aria-invalid'); });
      passInp.addEventListener('input', () => { errEl.textContent = ''; passInp.removeAttribute('aria-invalid'); });
      titleInp.addEventListener('input', () => { errEl.textContent = ''; titleInp.removeAttribute('aria-invalid'); });

      form.addEventListener('submit', async e => {
        e.preventDefault();
        const isApi = rKindApi.checked;
        const chosenSvc = (apiRadios.find(r => r.checked)?.value) || 'gemini';
        if (isApi && !passInp.value.trim()) {
          errEl.textContent = '请填写 API Key / 密钥';
          passInp.setAttribute('aria-invalid', 'true');
          passInp.focus();
          return;
        }
        if (!isApi && !userInp.value.trim() && !titleInp.value.trim()) {
          errEl.textContent = '请至少填写账号或标题';
          userInp.setAttribute('aria-invalid', 'true');
          userInp.focus();
          return;
        }
        const chosenGrp = (vaultState?.groups || []).find(g => g.uuid === grpSel.value);
        const defaultTitle = isApi
          ? ({ gemini: 'Gemini API', muse: '私人云网关密钥', gdrive: 'Google 网盘密钥', custom: 'API 密钥' }[chosenSvc] || 'API 密钥')
          : (chosenGrp?.name || '账号');
        const bindChoice = isApi ? '__none__' : contSel.value;
        const createContainer = !isApi && bindChoice === '__auto_create__';
        const chosenContainerId = (!isApi && bindChoice !== '__auto_create__' && bindChoice !== '__none__') ? bindChoice : '';
        const entryPayload = {
          uuid: detail ? detail.uuid : undefined,
          ...(bindChoice === '__none__' && !isApi ? { containerId: '' } : {}),
          groupUuid: grpSel.value,
          groupName: chosenGrp ? chosenGrp.path : (isApi ? 'API 密钥' : '默认分组'),
          entryKind: isApi ? 'api' : 'account',
          apiService: isApi ? chosenSvc : '',
          apiId: detail?.apiId || '',
          apiEnabled: detail ? detail.apiEnabled !== false : true,
          title: titleInp.value.trim() || defaultTitle,
          url: urlInp.value.trim(),
          username: userInp.value.trim(),
          password: passInp.value,
          otpSecret: isApi ? '' : otpInp.value.trim(),
          notes: notesInp.value,
          tags: tagsInp.value.trim(),
          customFields: cfRowsState.filter(x => String(x.key || '').trim() !== '')
        };

        const prevState = cloneVaultState(vaultState);
        const baseRev = lastAppliedVaultRev;
        const prevRevealed = detail?.uuid && revealedPasswords.has(detail.uuid)
          ? revealedPasswords.get(detail.uuid)
          : undefined;
        const optUuid = detail ? detail.uuid : `__optimistic_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

        if (vaultState) {
          const nextState = cloneVaultState(vaultState);
          const contObj = chosenContainerId ? (nextState.containers || []).find(c => c.id === chosenContainerId) : null;
          const patchFields = {
            uuid: optUuid,
            groupUuid: entryPayload.groupUuid,
            groupName: entryPayload.groupName,
            entryKind: entryPayload.entryKind,
            apiService: entryPayload.apiService,
            apiId: entryPayload.apiId,
            apiEnabled: entryPayload.apiEnabled,
            title: entryPayload.title,
            url: entryPayload.url,
            username: entryPayload.username,
            notes: entryPayload.notes,
            tags: entryPayload.tags,
            hasPassword: Boolean(entryPayload.password),
            hasOtp: Boolean(entryPayload.otpSecret),
            containerId: (!isApi && chosenContainerId) ? chosenContainerId : '',
            containerName: (!isApi && contObj) ? (contObj.label || contObj.name || '') : '',
            containerNo: (!isApi && contObj) ? (contObj.containerNo || containerNoOf(chosenContainerId)) : '',
            containerBound: Boolean(!isApi && chosenContainerId),
            _optimistic: !detail
          };
          const idx = detail ? nextState.entries.findIndex(x => x.uuid === detail.uuid) : -1;
          if (idx >= 0) {
            nextState.entries[idx] = { ...nextState.entries[idx], ...patchFields, _optimistic: false };
          } else {
            nextState.entries.push(patchFields);
          }
          if (detail?.uuid) revealedPasswords.delete(detail.uuid);
          applyVaultState(nextState, { isOptimistic: true });
        }

        // Optimistic <16ms modal close + incremental render; persist in background
        close();
        renderVault();
        announcePolite('正在后台保存到 .kdbx');
        beginBgOp('正在保存到 .kdbx…');

        void (async () => {
          try {
            const res = await kp('upsertEntry', {
              createContainer,
              preferContainerId: chosenContainerId,
              autoLogin: false,
              entry: entryPayload
            });
            if (!detail && res.uuid && unlockedDom?.rowByUuid?.has(optUuid)) {
              const rowEntry = unlockedDom.rowByUuid.get(optUuid);
              unlockedDom.rowByUuid.delete(optUuid);
              unlockedDom.rowByUuid.set(res.uuid, rowEntry);
            }
            applyVaultState(res);
            if (res.uuid) revealedPasswords.delete(res.uuid);
            if (detail?.uuid) revealedPasswords.delete(detail.uuid);
            toast(res.mergedExternal ? '已合并外部修改并保存到 .kdbx' : '已保存到 .kdbx');
            announcePolite('已保存到 .kdbx');
            renderVault();
            if (Tk.refresh) void Tk.refresh();
          } catch (err) {
            if (lastAppliedVaultRev > baseRev) {
              await loadAndRenderVault();
            } else {
              rollbackVaultState(prevState, { tempUuid: detail ? '' : optUuid });
              if (prevRevealed !== undefined && detail?.uuid) revealedPasswords.set(detail.uuid, prevRevealed);
              renderVault();
            }
            toast('保存失败，已回滚：' + (err.message || String(err)), true);
            announcePolite('保存失败，已恢复原状态');
          } finally {
            endBgOp();
          }
        })();
      });

      dlg.append(form);
      setTimeout(() => (rKindApi.checked ? passInp : (detail ? passInp : userInp)).focus(), 30);
    }, headerBadge);
  }

  // ---- Batch Import Dialog (Lossless .kdbx / KeePass 2 .xml / .txt · Zero Auto-Login) ----
  function openBatchImportDialog(preloadedFile = null) {
    openModalDialog('导入到 KeePass (.kdbx)', (dlg, close) => {
      const form = el('form', 'vd-form');
      let pendingBinary = null;

      const fileRow = el('div', 'row vd-file-row');
      const fileStatus = el('span', 'muted small mono vd-path-txt', '支持 .kdbx / KeePass .xml / .txt（账号与 API Key 均可直接导入）');
      const fInput = el('input');
      fInput.type = 'file';
      fInput.accept = '.kdbx,.xml,.txt';
      fInput.hidden = true;

      const kdbxAuthWrap = el('div', 'vd-field');
      kdbxAuthWrap.hidden = true;
      const kdbxPwInp = configureIdentifierInput(el('input'), 'password', 'current-password');
      kdbxPwInp.placeholder = '输入该外部 .kdbx 文件的主密码（无密码可留空）';
      kdbxAuthWrap.append(makeField('vd-imp-kdbx-pw', '外部 .kdbx 主密码', kdbxPwInp));

      const ta = el('textarea');
      ta.rows = 5;
      ta.spellcheck = false;
      ta.placeholder = '每行一条：邮箱----密码----2FA密钥，或直接粘贴 AIza... Gemini API Key';
      const taField = makeField('vd-imp-ta', '账号 / API 密钥内容', ta);

      const grpSel = buildGroupSelect(selectedGroupUuid !== 'all' ? selectedGroupUuid : '');
      const grpField = makeField('vd-imp-grp', '默认存入分组（API 密钥自动归入「API 密钥」，文件自带分组按原分组还原）', grpSel);

      const autoCreateRow = el('label', 'vd-check-row');
      const autoCreateCb = el('input');
      autoCreateCb.type = 'checkbox';
      autoCreateCb.checked = false;
      autoCreateRow.append(autoCreateCb, el('span', '', '导入后同时为无容器账号创建独立容器（不触发自动登录）'));

      const loadSelectedFile = async file => {
        if (!file) return;
        const ext = file.name.toLowerCase().split('.').pop();
        if (ext === 'csv') {
          const msg = '已移除 CSV 格式，请使用 .kdbx、KeePass XML 或纯文本 (.txt) 格式';
          errEl.textContent = msg;
          toast(msg, true);
          return;
        }
        errEl.textContent = '';
        const b64 = await fileToBase64(file);
        const headBytes = new Uint8Array(await file.slice(0, 8).arrayBuffer());
        const isKdbx = ext === 'kdbx' || (
          headBytes.length >= 8 &&
          headBytes[0] === 0x03 && headBytes[1] === 0xd9 && headBytes[2] === 0xa2 && headBytes[3] === 0x9a
        );
        if (isKdbx || ext === 'xml') {
          pendingBinary = { fileName: file.name, base64: b64, isKdbx };
          fileStatus.textContent = `已选文件：${file.name}`;
          fileStatus.classList.remove('muted');
          kdbxAuthWrap.hidden = !isKdbx;
          taField.hidden = isKdbx;
          if (!isKdbx) ta.value = await file.text();
          else setTimeout(() => kdbxPwInp.focus(), 20);
        } else {
          pendingBinary = null;
          kdbxAuthWrap.hidden = true;
          taField.hidden = false;
          ta.value = await file.text();
          fileStatus.textContent = `已读取文本：${file.name}`;
          fileStatus.classList.remove('muted');
        }
      };

      fInput.onchange = () => {
        const f = fInput.files?.[0];
        fInput.value = '';
        if (f) void loadSelectedFile(f);
      };
      ta.addEventListener('input', () => {
        errEl.textContent = '';
        if (pendingBinary && !pendingBinary.isKdbx) pendingBinary = null;
      });

      fileRow.append(fileStatus, Tk.btn('选择文件…', () => fInput.click(), 'sm'), fInput);

      const errEl = el('p', 'vd-err');
      errEl.setAttribute('aria-live', 'polite');

      const foot = el('div', 'ask-row');
      const okBtn = el('button', 'primary', '导入并保存');
      okBtn.type = 'submit';
      foot.append(Tk.btn('取消', () => close()), okBtn);

      form.append(fileRow, kdbxAuthWrap, taField, grpField, autoCreateRow, errEl, foot);

      form.addEventListener('submit', async e => {
        e.preventDefault();
        if (!pendingBinary && !ta.value.trim()) {
          errEl.textContent = '请粘贴账号 / API 密钥内容或选择要导入的文件';
          ta.focus();
          return;
        }
        okBtn.disabled = true;
        okBtn.textContent = '正在导入…';
        errEl.textContent = '';
        try {
          const chosenGrp = (vaultState?.groups || []).find(g => g.uuid === grpSel.value);
          const res = await kp('batchImportText', {
            fileName: pendingBinary ? pendingBinary.fileName : '',
            fileBase64: pendingBinary ? pendingBinary.base64 : '',
            filePassword: kdbxPwInp.value,
            text: pendingBinary ? '' : ta.value,
            groupUuid: grpSel.value,
            groupName: chosenGrp ? chosenGrp.path : 'Google',
            autoCreateContainers: autoCreateCb.checked,
            autoLogin: false
          });
          applyVaultState(res);
          close();
          const unboundAfter = typeof res.unboundAccountCount === 'number'
            ? res.unboundAccountCount
            : (res.entries || []).filter(x => x.entryKind !== 'api' && !isEntryBound(x, res)).length;
          toast(
            `导入完成：新增 ${res.added || 0} 条` +
            (res.updated ? `，更新 ${res.updated} 条` : '') +
            (res.deduped ? `，邮箱排重 ${res.deduped} 条` : '') +
            (res.backfilled ? `（补全密码/2FA ${res.backfilled} 条）` : '') +
            (res.createdContainers ? `，已新建独立容器 ${res.createdContainers} 个` : (unboundAfter > 0 ? `（${unboundAfter} 条未建容器，可单个或批量建容器）` : ''))
          );
          renderVault();
          if (Tk.refresh) void Tk.refresh();
        } catch (err) {
          errEl.textContent = err.message || String(err);
          okBtn.disabled = false;
          okBtn.textContent = '导入并保存';
        }
      });

      dlg.append(form);
      if (preloadedFile) void loadSelectedFile(preloadedFile);
      else setTimeout(() => ta.focus(), 30);
    });
  }

  // ---- Move Selected Entries to Group Dialog ----
  function openMoveToGroupDialog(uuids) {
    openModalDialog(`移动所选的 ${uuids.length} 条账号到分组`, (dlg, close) => {
      const form = el('form', 'vd-form');
      const grpSel = buildGroupSelect('');
      form.append(makeField('vd-mv-grp', '目标 KeePass 分组', grpSel));
      const foot = el('div', 'ask-row');
      const okBtn = el('button', 'primary', '移动并保存');
      okBtn.type = 'submit';
      foot.append(Tk.btn('取消', () => close()), okBtn);
      form.append(foot);

      form.addEventListener('submit', async e => {
        e.preventDefault();
        okBtn.disabled = true;
        try {
          collapsedGroupUuids.delete(grpSel.value);
          const movedRes = await kp('moveEntries', { uuids, targetGroupUuid: grpSel.value });
          applyVaultState(movedRes);
          selectedUuids.clear();
          close();
          renderVault();
          toast('已移动到目标分组');
        } catch (err) {
          toast(err.message, true);
          okBtn.disabled = false;
        }
      });
      dlg.append(form);
    });
  }

  function matchesSearch(entry, qLower) {
    if (!qLower) return true;
    const hay = typeof entry._searchHay === 'string' ? entry._searchHay : computeEntrySearchHay(entry);
    return hay.includes(qLower);
  }

  function getVisibleEntriesForCurrentSelection(st) {
    const qLower = searchQuery.trim().toLowerCase();
    if (selectedGroupUuid === RECYCLE_BIN_ID) {
      return (st?.recycleBin?.entries || []).filter(e => {
        if (!qLower) return true;
        const hay = typeof e._searchHay === 'string' ? e._searchHay : computeRecycleSearchHay(e);
        return hay.includes(qLower);
      });
    }
    const activeSet = (selectedGroupUuid && selectedGroupUuid !== 'all')
      ? descendantGroupSet(selectedGroupUuid)
      : null;
    return (st?.entries || []).filter(e => {
      if (activeSet && !activeSet.has(e.groupUuid)) return false;
      return matchesSearch(e, qLower);
    });
  }

  // ---- One-Click Full Group & Order Alignment with Sidebar ----
  function openAlignGroupsDialog() {
    openModalDialog('对齐密码库与侧边栏分组', (dlg, close) => {
      const box = el('div', 'vd-form');
      box.append(el('div', 'vd-note', '请选择以哪一边的分组结构、排序和账号归属为准进行一次性全量对齐（之后两边拖拽、改名、排序会自动实时双向同步）：'));
      const errEl = el('div', 'vd-error');
      const acts = el('div', 'vd-actions');
      const btnFromSb = el('button', 'btn primary', '以侧边栏为准 → 同步到密码库');
      btnFromSb.type = 'button';
      const btnToSb = el('button', 'btn', '以密码库为准 → 同步到侧边栏');
      btnToSb.type = 'button';
      const cancelBtn = el('button', 'btn', '取消');
      cancelBtn.type = 'button';
      cancelBtn.addEventListener('click', close);
      acts.append(cancelBtn, btnToSb, btnFromSb);
      box.append(errEl, acts);

      const runAlign = async direction => {
        errEl.textContent = '';
        btnFromSb.disabled = true;
        btnToSb.disabled = true;
        try {
          const r = await kp('syncAllGroups', { direction });
          applyVaultState(r);
          close();
          if (direction === 'fromSidebar') {
            toast(`已按侧边栏对齐密码库（新建分组 ${r.createdGroups || 0} 个，移动账号 ${r.movedEntries || 0} 条）`);
          } else {
            toast(`已按密码库对齐侧边栏（对齐分组 ${r.groupsAligned || 0} 个，同步容器 ${r.containersAligned || 0} 个）`);
          }
          renderVault();
          if (Tk.refresh) void Tk.refresh();
        } catch (err) {
          errEl.textContent = err.message || String(err);
          btnFromSb.disabled = false;
          btnToSb.disabled = false;
        }
      };
      btnFromSb.addEventListener('click', () => void runAlign('fromSidebar'));
      btnToSb.addEventListener('click', () => void runAlign('toSidebar'));
      dlg.append(box);
    });
  }

  // ---- Create Top-Level or Child Group Helper ----
  async function createNewGroup(parentUuid = '') {
    try {
      if (parentUuid) collapsedGroupUuids.delete(parentUuid);
      const r = await kp('createGroup', {
        name: parentUuid ? '新子分组' : '新建分组',
        parentUuid,
        prepend: !parentUuid
      });
      applyVaultState(r);
      if (r.createdGroupUuid) {
        editingGroupUuid = r.createdGroupUuid;
        selectedGroupUuid = r.createdGroupUuid;
      }
      renderVault();
    } catch (err) {
      toast(err.message || String(err), true);
    }
  }

  // ---- Confirm & Delete Group Helper ----
  async function confirmAndDeleteGroup(grp) {
    if (!grp || grp.isRoot) return;
    editingGroupUuid = '';
    isInlineEditing = false;
    const subSet = descendantGroupSet(grp.uuid);
    const subGrpCount = Math.max(0, subSet.size - 1);
    const entryCnt = (vaultState?.entries || []).filter(e => subSet.has(e.groupUuid)).length;

    const ok = await confirmVaultDialog(
      `删除分组「${grp.name}」？`,
      `确定将分组「${grp.name}」${subGrpCount ? `（含 ${subGrpCount} 个子分组）` : ''}移入 KeePass 回收站？` +
      (entryCnt ? ` 组内 ${entryCnt} 条账号也会移入回收站。` : '（当前为空分组，可安全删除）'),
      '确认删除',
      true
    );
    if (!ok) {
      renderVault();
      return;
    }
    try {
      const delGrpRes = await kp('deleteGroup', { groupUuid: grp.uuid });
      applyVaultState(delGrpRes);
      for (const id of subSet) collapsedGroupUuids.delete(id);
      if (subSet.has(selectedGroupUuid)) selectedGroupUuid = 'all';
      renderVault();
      toast(`已删除分组「${grp.name}」`);
    } catch (err) {
      toast(err.message || String(err), true);
    }
  }

  // ---- Unified Cross-Pane Pointer & Keyboard Drag-and-Drop Engine ----
  // Supports:
  // 1) Dragging single or multi-checked account rows -> ANY folder in left folder tree
  // 2) Dragging account rows within right table to reorder (with layout midpoints + FLIP + moveBefore)
  // 3) Dragging folders in left folder tree to reorder siblings OR drop onto middle of folder to nest as sub-folder
  // 4) Keyboard Space/Enter grab + ArrowUp/ArrowDown move + Space/Enter drop + Escape cancel
  function installSplitDragAndDrop(splitDom, signal) {
    const { treeCard, treeList, tableWrap, tbody } = splitDom;
    let pendingCandidate = null; // For 6px mouse threshold drag when starting outside .vt-drag-handle
    let activeDrag = null;
    let kbGrab = null;
    let hoverExpandTimer = null;
    let hoverExpandUuid = '';

    const clearHoverExpand = () => {
      if (hoverExpandTimer) {
        clearTimeout(hoverExpandTimer);
        hoverExpandTimer = null;
      }
      hoverExpandUuid = '';
    };

    const clearDropVisuals = () => {
      for (const host of [treeList, tableWrap]) {
        host.removeAttribute('data-drop');
        host.style.removeProperty('--drop-x');
        host.style.removeProperty('--drop-y');
        host.style.removeProperty('--drop-w');
      }
      for (const n of treeList.querySelectorAll('.vt-drop-inside')) {
        n.classList.remove('vt-drop-inside');
        n.removeAttribute('data-drop-hint');
      }
    };

    const scheduleAutoExpandFolder = folderUuid => {
      if (!folderUuid || folderUuid === 'all' || !collapsedGroupUuids.has(folderUuid)) {
        clearHoverExpand();
        return;
      }
      if (hoverExpandUuid === folderUuid) return;
      clearHoverExpand();
      hoverExpandUuid = folderUuid;
      hoverExpandTimer = setTimeout(() => {
        if (!activeDrag || !collapsedGroupUuids.has(folderUuid)) return;
        collapsedGroupUuids.delete(folderUuid);
        renderFolderTree();
      }, 550);
    };

    const getVisibleTableRows = () => {
      const out = [];
      for (const r of tbody.children) {
        if (r.classList?.contains('vt-entry-row') && !r.hidden) out.push(r);
      }
      return out;
    };

    const prevVisibleRow = row => {
      let p = row?.previousElementSibling || null;
      while (p && (!p.classList?.contains('vt-entry-row') || p.hidden)) {
        p = p.previousElementSibling;
      }
      return p;
    };

    const nextVisibleRow = row => {
      let n = row?.nextElementSibling || null;
      while (n && (!n.classList?.contains('vt-entry-row') || n.hidden)) {
        n = n.nextElementSibling;
      }
      return n;
    };

    const computeDropSpec = (clientX, clientY) => {
      if (!activeDrag) return null;

      if (activeDrag.kind === 'entry') {
        // Check if pointer is over the Left Folder Tree first (cross-pane move into folder!)
        const treeRect = treeCard.getBoundingClientRect();
        if (
          clientX >= treeRect.left - 8 &&
          clientX <= treeRect.right + 10 &&
          clientY >= treeRect.top &&
          clientY <= treeRect.bottom
        ) {
          const folderNodes = [...treeList.querySelectorAll('.vt-tree-item[data-group-uuid]')];
          for (const fNode of folderNodes) {
            const gid = fNode.dataset.groupUuid;
            if (!gid || gid === 'all') continue;
            const r = fNode.getBoundingClientRect();
            if (clientY >= r.top && clientY <= r.bottom) {
              scheduleAutoExpandFolder(gid);
              return {
                mode: 'into-folder',
                targetFolderEl: fNode,
                targetGroupUuid: gid,
                beforeEntryUuid: '',
                hint: `移入 (${activeDrag.ids.length})`
              };
            }
          }
          clearHoverExpand();
          return null;
        }
        clearHoverExpand();

        // Otherwise check Right Table for intra-table vertical reorder (layout midpoints per modern-web-guidance)
        const tblRect = tableWrap.getBoundingClientRect();
        if (clientX < tblRect.left - 12 || clientX > tblRect.right + 16) return null;
        const movingSet = new Set(activeDrag.ids);
        const rows = getVisibleTableRows();
        const otherRows = rows.filter(r => !movingSet.has(r.dataset.entryUuid));
        if (!otherRows.length) return null;

        const clampedY = Math.max(tblRect.top + 32, Math.min(clientY, tblRect.bottom - 4));
        const pointerContentY = (clampedY - tblRect.top) + tableWrap.scrollTop;

        let beforeRow = null;
        for (const r of otherRows) {
          const midY = r.offsetTop + r.offsetHeight / 2;
          if (pointerContentY < midY) {
            beforeRow = r;
            break;
          }
        }

        // Skip no-op drop when landing back in its own slot
        if (activeDrag.ids.length === 1) {
          const curNext = nextVisibleRow(activeDrag.sourceEl);
          if ((beforeRow === null && curNext === null) || (beforeRow && beforeRow === curNext)) {
            return null;
          }
        }

        const refRow = beforeRow || otherRows[otherRows.length - 1];
        const refRect = refRow.getBoundingClientRect();
        const lineY = beforeRow ? refRect.top : refRect.bottom;
        const targetGroupUuid = beforeRow
          ? beforeRow.dataset.groupUuid
          : (selectedGroupUuid !== 'all' ? selectedGroupUuid : refRow.dataset.groupUuid);
        const beforeEntryUuid = (beforeRow && beforeRow.dataset.groupUuid === targetGroupUuid)
          ? beforeRow.dataset.entryUuid
          : '';

        return {
          mode: 'table-line',
          host: tableWrap,
          lineX: refRect.left,
          lineY,
          lineW: refRect.width,
          beforeRow,
          targetGroupUuid,
          beforeEntryUuid
        };
      }

      // Folder drag inside Left Folder Tree (reorder before/after sibling OR nest as child sub-folder)
      const treeRect = treeCard.getBoundingClientRect();
      if (clientX < treeRect.left - 24 || clientX > treeRect.right + 24) return null;
      const forbidden = descendantGroupSet(activeDrag.groupUuid);
      const folderNodes = [...treeList.querySelectorAll('.vt-tree-item[data-group-uuid]')];

      for (const fNode of folderNodes) {
        const gid = fNode.dataset.groupUuid;
        if (!gid || forbidden.has(gid) || fNode.dataset.isRoot === 'true') continue;
        const r = fNode.getBoundingClientRect();
        if (clientY < r.top || clientY > r.bottom) continue;

        if (gid === 'all') {
          // Dropping on "全部账号" moves a nested sub-folder back out to top-level root
          return {
            mode: 'into-folder',
            targetFolderEl: fNode,
            targetParentUuid: '',
            beforeGroupUuid: '',
            hint: '设为顶级分组'
          };
        }

        const rel = (clientY - r.top) / Math.max(1, r.height);
        if (rel < 0.28) {
          return {
            mode: 'tree-line',
            host: treeList,
            lineX: r.left + 6,
            lineY: r.top,
            lineW: r.width - 12,
            targetParentUuid: fNode.dataset.parentUuid || '',
            beforeGroupUuid: gid
          };
        }
        if (rel > 0.72) {
          const siblings = (vaultState?.groups || []).filter(g =>
            !g.isRoot &&
            (g.parentUuid || '') === (fNode.dataset.parentUuid || '') &&
            g.uuid !== activeDrag.groupUuid
          );
          const idx = siblings.findIndex(g => g.uuid === gid);
          const nextSib = idx >= 0 && siblings[idx + 1] ? siblings[idx + 1].uuid : '';
          return {
            mode: 'tree-line',
            host: treeList,
            lineX: r.left + 6,
            lineY: r.bottom,
            lineW: r.width - 12,
            targetParentUuid: fNode.dataset.parentUuid || '',
            beforeGroupUuid: nextSib
          };
        }
        scheduleAutoExpandFolder(gid);
        return {
          mode: 'into-folder',
          targetFolderEl: fNode,
          targetParentUuid: gid,
          beforeGroupUuid: '',
          hint: '设为子分组'
        };
      }
      clearHoverExpand();
      return null;
    };

    const paintDropSpec = spec => {
      clearDropVisuals();
      if (!spec) return;
      if (spec.mode === 'into-folder' && spec.targetFolderEl) {
        spec.targetFolderEl.classList.add('vt-drop-inside');
        spec.targetFolderEl.setAttribute('data-drop-hint', spec.hint || '移入');
      } else if (spec.host && spec.lineY !== undefined) {
        spec.host.setAttribute('data-drop', '1');
        spec.host.style.setProperty('--drop-x', `${Math.round(spec.lineX)}px`);
        spec.host.style.setProperty('--drop-y', `${Math.round(spec.lineY)}px`);
        spec.host.style.setProperty('--drop-w', `${Math.round(spec.lineW)}px`);
      }
    };

    let lastClientX = 0;
    let lastClientY = 0;

    const autoScrollLoop = () => {
      if (!activeDrag) return;
      for (const scroller of [tableWrap, treeCard]) {
        const rect = scroller.getBoundingClientRect();
        if (lastClientX < rect.left - 16 || lastClientX > rect.right + 16) continue;
        const zone = Math.min(40, rect.height / 3);
        let delta = 0;
        if (lastClientY >= rect.top - 24 && lastClientY < rect.top + zone) {
          delta = -Math.min(13, ((rect.top + zone) - lastClientY) * 0.28);
        } else if (lastClientY <= rect.bottom + 24 && lastClientY > rect.bottom - zone) {
          delta = Math.min(13, (lastClientY - (rect.bottom - zone)) * 0.28);
        }
        if (delta !== 0) {
          const prev = scroller.scrollTop;
          scroller.scrollTop += delta;
          if (scroller.scrollTop !== prev) {
            updateActiveDragPosition(lastClientX, lastClientY);
          }
        }
      }
      activeDrag.rafId = requestAnimationFrame(autoScrollLoop);
    };

    const updateActiveDragPosition = (clientX, clientY) => {
      if (!activeDrag) return;
      if (activeDrag.kind === 'entry') {
        const tblRect = tableWrap.getBoundingClientRect();
        const overTable = clientX >= tblRect.left - 8 && clientX <= tblRect.right + 12;
        if (overTable && activeDrag.ids.length === 1) {
          const scrollDiff = tableWrap.scrollTop - activeDrag.startScrollTop;
          const dy = (clientY - activeDrag.startY) + scrollDiff;
          activeDrag.sourceEl.classList.add('vt-is-dragging');
          activeDrag.sourceEl.style.translate = `0px ${Math.round(dy)}px`;
        } else {
          activeDrag.sourceEl.classList.remove('vt-is-dragging');
          activeDrag.sourceEl.style.removeProperty('translate');
        }
      } else if (activeDrag.kind === 'group') {
        const scrollDiff = treeCard.scrollTop - activeDrag.startScrollTop;
        const dy = (clientY - activeDrag.startY) + scrollDiff;
        activeDrag.sourceEl.classList.add('vt-is-dragging');
        activeDrag.sourceEl.style.translate = `0px ${Math.round(dy)}px`;
      }
      activeDrag.dropSpec = computeDropSpec(clientX, clientY);
      paintDropSpec(activeDrag.dropSpec);
    };

    const startActiveDrag = cand => {
      clearHoverExpand();
      isDragging = true;
      window.getSelection?.()?.removeAllRanges?.();
      activeDrag = {
        ...cand,
        startScrollTop: cand.kind === 'entry' ? tableWrap.scrollTop : treeCard.scrollTop,
        dropSpec: null,
        rafId: 0
      };
      try { cand.captureEl.setPointerCapture(cand.pointerId); } catch (_) {}
      document.documentElement.classList.add('vault-is-dragging');
      if (cand.kind === 'entry') {
        const idSet = new Set(cand.ids);
        for (const r of getVisibleTableRows()) {
          if (idSet.has(r.dataset.entryUuid)) r.classList.add('vt-drag-source');
        }
      } else {
        cand.sourceEl.classList.add('vt-is-dragging');
      }
      activeDrag.rafId = requestAnimationFrame(autoScrollLoop);
    };

    const cleanupPointerDrag = () => {
      clearHoverExpand();
      pendingCandidate = null;
      if (!activeDrag) return;
      if (activeDrag.rafId) cancelAnimationFrame(activeDrag.rafId);
      activeDrag.sourceEl.classList.remove('vt-is-dragging');
      activeDrag.sourceEl.style.removeProperty('translate');
      for (const r of tbody.querySelectorAll('.vt-drag-source')) r.classList.remove('vt-drag-source');
      document.documentElement.classList.remove('vault-is-dragging');
      clearDropVisuals();
      activeDrag = null;
      isDragging = false;
      if (pendingRenderAfterBusy) {
        pendingRenderAfterBusy = false;
        renderVault();
      }
    };

    const moveDomBefore = (parent, node, refNode) => {
      if (window.Element && 'moveBefore' in window.Element.prototype) parent.moveBefore(node, refNode);
      else if (refNode) refNode.before(node);
      else parent.append(node);
    };

    const commitDrop = async spec => {
      if (!spec || !activeDrag) return;
      const { kind, ids, groupUuid, sourceEl } = activeDrag;
      const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

      // Record rects before move for smooth FLIP reorder inside table
      let prevRects = null;
      if (kind === 'entry' && spec.mode === 'table-line' && !reduceMotion && ids.length === 1) {
        prevRects = new Map();
        const visRows = getVisibleTableRows();
        for (const r of visRows) {
          prevRects.set(r.dataset.entryUuid, r.getBoundingClientRect());
        }
        sourceEl.classList.remove('vt-is-dragging');
        sourceEl.style.removeProperty('translate');
        moveDomBefore(tbody, sourceEl, spec.beforeRow || null);
        for (const r of getVisibleTableRows()) {
          const oldR = prevRects.get(r.dataset.entryUuid);
          if (!oldR) continue;
          const newR = r.getBoundingClientRect();
          const dy = oldR.top - newR.top;
          if (Math.abs(dy) > 1) {
            r.animate([{ translate: `0px ${Math.round(dy)}px` }, { translate: '0px 0px' }], {
              duration: 160,
              easing: 'ease-out'
            });
          }
        }
      }

      cleanupPointerDrag();

      const prevState = cloneVaultState(vaultState);
      const baseRev = lastAppliedVaultRev;

      if (kind === 'entry') {
        const wasCollapsed = collapsedGroupUuids.has(spec.targetGroupUuid);
        collapsedGroupUuids.delete(spec.targetGroupUuid);

        if (vaultState) {
          const nextState = cloneVaultState(vaultState);
          const targetGrp = (nextState.groups || []).find(g => g.uuid === spec.targetGroupUuid);
          const movingSet = new Set(ids);
          const movingEntries = [];
          const remaining = [];
          for (const e of nextState.entries) {
            if (movingSet.has(e.uuid)) {
              movingEntries.push({
                ...e,
                groupUuid: spec.targetGroupUuid,
                groupName: targetGrp ? (targetGrp.path || targetGrp.name) : e.groupName
              });
            } else {
              remaining.push(e);
            }
          }
          if (spec.beforeEntryUuid) {
            const insIdx = remaining.findIndex(e => e.uuid === spec.beforeEntryUuid);
            if (insIdx >= 0) remaining.splice(insIdx, 0, ...movingEntries);
            else remaining.push(...movingEntries);
          } else {
            let lastInTarget = -1;
            for (let i = 0; i < remaining.length; i++) {
              if (remaining[i].groupUuid === spec.targetGroupUuid) lastInTarget = i;
            }
            if (lastInTarget >= 0) remaining.splice(lastInTarget + 1, 0, ...movingEntries);
            else remaining.push(...movingEntries);
          }
          nextState.entries = remaining;
          applyVaultState(nextState, { isOptimistic: true });
        }

        // Optimistic <16ms render
        renderVault({ treeMode: spec.mode === 'into-folder' ? 'full' : 'none' });
        const optGName = vaultState?.groups?.find(g => g.uuid === spec.targetGroupUuid)?.name || '目标分组';
        if (spec.mode === 'into-folder') {
          toast(`已将 ${ids.length} 个账号移入「${optGName}」`);
          announcePolite(`已将 ${ids.length} 个账号移入分组 ${optGName}`);
        } else {
          announcePolite('已更新账号排序');
        }
        beginBgOp('正在保存移动…');

        try {
          const res = await kp('moveEntries', {
            uuids: ids,
            targetGroupUuid: spec.targetGroupUuid,
            beforeEntryUuid: spec.beforeEntryUuid || ''
          });
          applyVaultState(res);
          renderVault({ treeMode: spec.mode === 'into-folder' ? 'full' : 'none' });
        } catch (err) {
          if (lastAppliedVaultRev > baseRev) {
            await loadAndRenderVault();
          } else {
            if (wasCollapsed) collapsedGroupUuids.add(spec.targetGroupUuid);
            rollbackVaultState(prevState);
            renderVault();
          }
          toast('移动失败，已回滚：' + (err.message || String(err)), true);
        } finally {
          endBgOp();
        }
      } else if (kind === 'group') {
        const wasCollapsed = spec.targetParentUuid ? collapsedGroupUuids.has(spec.targetParentUuid) : false;
        if (spec.targetParentUuid) collapsedGroupUuids.delete(spec.targetParentUuid);
        beginBgOp('正在保存分组顺序…');
        try {
          const res = await kp('moveGroup', {
            groupUuid,
            targetParentUuid: spec.targetParentUuid || '',
            beforeGroupUuid: spec.beforeGroupUuid || ''
          });
          applyVaultState(res);
          renderVault();
          const pName = spec.targetParentUuid
            ? vaultState.groups.find(g => g.uuid === spec.targetParentUuid)?.name
            : '';
          toast(pName ? `已设为「${pName}」的子分组` : '已更新分组层级与顺序');
          announcePolite('已更新分组层级与顺序');
        } catch (err) {
          if (lastAppliedVaultRev > baseRev) {
            await loadAndRenderVault();
          } else {
            if (wasCollapsed && spec.targetParentUuid) collapsedGroupUuids.add(spec.targetParentUuid);
            rollbackVaultState(prevState);
            renderVault();
          }
          toast(err.message || String(err), true);
        } finally {
          endBgOp();
        }
      }
    };

    // Start from Right Table (immediate on .vt-drag-handle, or 6px threshold on primary mouse row drag)
    tbody.addEventListener('pointerdown', ev => {
      if (ev.button !== 0 || activeDrag || isInlineEditing) return;
      const handle = ev.target.closest?.('.vt-drag-handle');
      if (!handle && ev.target.closest?.('button,input,a,select,textarea,.vt-pw-mask')) return;
      if (!handle && ev.pointerType !== 'mouse') return;
      const row = ev.target.closest?.('tr.vt-entry-row');
      if (!row) return;

      const uid = row.dataset.entryUuid;
      const ids = (selectedUuids.has(uid) && selectedUuids.size > 1) ? [...selectedUuids] : [uid];
      lastClientX = ev.clientX;
      lastClientY = ev.clientY;

      const cand = {
        pointerId: ev.pointerId,
        captureEl: handle || row,
        sourceEl: row,
        kind: 'entry',
        ids,
        groupUuid: '',
        startX: ev.clientX,
        startY: ev.clientY
      };
      if (handle) {
        ev.preventDefault();
        startActiveDrag(cand);
      } else {
        pendingCandidate = cand;
      }
    });

    // Start from Left Folder Tree (immediate on .vt-drag-handle, or 6px threshold on primary mouse folder drag)
    treeList.addEventListener('pointerdown', ev => {
      if (ev.button !== 0 || activeDrag || isInlineEditing) return;
      const handle = ev.target.closest?.('.vt-drag-handle');
      if (!handle && ev.target.closest?.('button,input')) return;
      if (!handle && ev.pointerType !== 'mouse') return;
      const item = ev.target.closest?.('.vt-tree-item[data-group-uuid]');
      if (!item) return;
      const gid = item.dataset.groupUuid;
      if (!gid || gid === 'all' || item.dataset.isRoot === 'true') return;

      lastClientX = ev.clientX;
      lastClientY = ev.clientY;
      const cand = {
        pointerId: ev.pointerId,
        captureEl: handle || item,
        sourceEl: item,
        kind: 'group',
        ids: [],
        groupUuid: gid,
        startX: ev.clientX,
        startY: ev.clientY
      };
      if (handle) {
        ev.preventDefault();
        startActiveDrag(cand);
      } else {
        pendingCandidate = cand;
      }
    });

    const docOpts = signal ? { signal } : undefined;
    document.addEventListener('pointermove', ev => {
      if (pendingCandidate && ev.pointerId === pendingCandidate.pointerId && !activeDrag) {
        const dist = Math.hypot(ev.clientX - pendingCandidate.startX, ev.clientY - pendingCandidate.startY);
        if (dist >= 6) {
          const c = pendingCandidate;
          pendingCandidate = null;
          startActiveDrag(c);
        }
      }
      if (!activeDrag || ev.pointerId !== activeDrag.pointerId) return;
      lastClientX = ev.clientX;
      lastClientY = ev.clientY;
      updateActiveDragPosition(ev.clientX, ev.clientY);
    }, docOpts);

    document.addEventListener('pointerup', ev => {
      if (pendingCandidate && ev.pointerId === pendingCandidate.pointerId) {
        pendingCandidate = null;
      }
      if (!activeDrag || ev.pointerId !== activeDrag.pointerId) return;
      const spec = activeDrag.dropSpec;
      if (spec) void commitDrop(spec);
      else cleanupPointerDrag();
    }, docOpts);

    document.addEventListener('pointercancel', ev => {
      if (pendingCandidate && ev.pointerId === pendingCandidate.pointerId) pendingCandidate = null;
      if (!activeDrag || ev.pointerId !== activeDrag.pointerId) return;
      cleanupPointerDrag();
    }, docOpts);

    document.addEventListener('keydown', ev => {
      if (ev.key === 'Escape' && activeDrag) {
        ev.preventDefault();
        cleanupPointerDrag();
        announcePolite('已取消拖拽移动');
      }
    }, docOpts);

    // Keyboard Grab–Move–Drop on account row .vt-drag-handle
    tbody.addEventListener('keydown', async ev => {
      const handle = ev.target.closest?.('.vt-drag-handle');
      if (!handle) return;
      const row = handle.closest('tr.vt-entry-row');
      if (!row) return;

      if (ev.key === ' ' || ev.key === 'Enter') {
        ev.preventDefault();
        if (!kbGrab) {
          kbGrab = {
            handle,
            row,
            entryUuid: row.dataset.entryUuid,
            origNext: row.nextElementSibling
          };
          handle.setAttribute('aria-pressed', 'true');
          announcePolite('已抓起账号行，按上下方向键调整顺序，按空格放下，按 Esc 取消');
        } else {
          const droppedRow = kbGrab.row;
          const uid = kbGrab.entryUuid;
          kbGrab.handle.setAttribute('aria-pressed', 'false');
          kbGrab = null;
          const next = nextVisibleRow(droppedRow);
          const targetGroupUuid = droppedRow.dataset.groupUuid;
          const beforeEntryUuid = (next && next.dataset.groupUuid === targetGroupUuid) ? next.dataset.entryUuid : '';
          const prevState = cloneVaultState(vaultState);
          const baseRev = lastAppliedVaultRev;

          if (vaultState) {
            const nextState = cloneVaultState(vaultState);
            const curIdx = nextState.entries.findIndex(e => e.uuid === uid);
            if (curIdx >= 0) {
              const [movedItem] = nextState.entries.splice(curIdx, 1);
              if (beforeEntryUuid) {
                const insIdx = nextState.entries.findIndex(e => e.uuid === beforeEntryUuid);
                if (insIdx >= 0) nextState.entries.splice(insIdx, 0, movedItem);
                else nextState.entries.push(movedItem);
              } else {
                let lastInTarget = -1;
                for (let i = 0; i < nextState.entries.length; i++) {
                  if (nextState.entries[i].groupUuid === targetGroupUuid) lastInTarget = i;
                }
                if (lastInTarget >= 0) nextState.entries.splice(lastInTarget + 1, 0, movedItem);
                else nextState.entries.push(movedItem);
              }
              applyVaultState(nextState, { isOptimistic: true });
            }
          }
          renderVault({ treeMode: 'none' });
          const restoredOpt = unlockedDom?.rowByUuid?.get(uid)?.refs?.dragBtn
            || tbody.querySelector(`tr[data-entry-uuid="${uid}"] .vt-drag-handle`);
          restoredOpt?.focus({ preventScroll: true });
          announcePolite('正在保存新排序…');
          beginBgOp('正在保存排序…');

          try {
            const res = await kp('moveEntries', { uuids: [uid], targetGroupUuid, beforeEntryUuid });
            applyVaultState(res);
            renderVault({ treeMode: 'none' });
            const restored = unlockedDom?.rowByUuid?.get(uid)?.refs?.dragBtn
              || tbody.querySelector(`tr[data-entry-uuid="${uid}"] .vt-drag-handle`);
            restored?.focus({ preventScroll: true });
            announcePolite('已保存新排序');
          } catch (err) {
            if (lastAppliedVaultRev > baseRev) {
              await loadAndRenderVault();
            } else {
              rollbackVaultState(prevState);
              renderVault({ treeMode: 'none' });
            }
            toast(err.message || String(err), true);
          } finally {
            endBgOp();
          }
        }
        return;
      }

      if (kbGrab && kbGrab.handle === handle) {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          moveDomBefore(tbody, kbGrab.row, kbGrab.origNext);
          handle.setAttribute('aria-pressed', 'false');
          handle.focus({ preventScroll: true });
          kbGrab = null;
          announcePolite('已取消排序');
        } else if (ev.key === 'ArrowUp') {
          const prev = prevVisibleRow(row);
          if (prev) {
            ev.preventDefault();
            moveDomBefore(tbody, row, prev);
            row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            handle.focus({ preventScroll: true });
          }
        } else if (ev.key === 'ArrowDown') {
          const next = nextVisibleRow(row);
          if (next) {
            ev.preventDefault();
            moveDomBefore(tbody, row, next.nextElementSibling);
            row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            handle.focus({ preventScroll: true });
          }
        }
      }
    });
  }

  // ---- Global F2 Shortcut & External File Drag-Import ----
  function ensureGlobalVaultShortcuts() {
    if (wiredGlobalKeys) return;
    wiredGlobalKeys = true;

    document.addEventListener('keydown', ev => {
      if (Tk.tab !== 'vault' || !vaultState?.unlocked) return;
      const dlg = $('vault-dialog');
      if (dlg?.open) return;
      if (ev.key === 'F2') {
        const treeItem = document.activeElement?.closest?.('.vt-tree-item[data-group-uuid]');
        const gid = treeItem?.dataset?.groupUuid || (selectedGroupUuid !== 'all' ? selectedGroupUuid : '');
        const grp = (vaultState?.groups || []).find(g => g.uuid === gid);
        if (grp && !grp.isRoot) {
          ev.preventDefault();
          editingGroupUuid = grp.uuid;
          renderFolderTree();
        }
      }
    });

    const tabEl = $('tab-vault');
    if (tabEl) {
      tabEl.addEventListener('dragover', ev => {
        if (!vaultState?.unlocked || !ev.dataTransfer?.types?.includes?.('Files')) return;
        ev.preventDefault();
        tabEl.classList.add('vault-file-over');
      });
      tabEl.addEventListener('dragleave', ev => {
        if (!tabEl.contains(ev.relatedTarget)) tabEl.classList.remove('vault-file-over');
      });
      tabEl.addEventListener('drop', ev => {
        tabEl.classList.remove('vault-file-over');
        if (!vaultState?.unlocked || !ev.dataTransfer?.files?.length) return;
        ev.preventDefault();
        const f = ev.dataTransfer.files[0];
        if (!f) return;
        if (f.name.toLowerCase().endsWith('.csv')) {
          toast('已移除 CSV 格式，请使用 .kdbx、KeePass XML 或纯文本 (.txt) 格式', true);
          return;
        }
        openBatchImportDialog(f);
      });
    }
  }

  function clearVaultSelection() {
    const prevPicked = [...selectedUuids];
    selectedUuids.clear();
    let clearedViaMap = 0;
    if (unlockedDom?.rowByUuid?.size) {
      for (const uid of prevPicked) {
        const rowEntry = unlockedDom.rowByUuid.get(uid);
        if (rowEntry?.refs?.cb) {
          rowEntry.refs.cb.checked = false;
          clearedViaMap++;
        }
      }
    }
    if (unlockedDom?.tbody && clearedViaMap < prevPicked.length) {
      for (const cb of unlockedDom.tbody.querySelectorAll('input[type="checkbox"]')) {
        if (cb.checked) cb.checked = false;
      }
    }
    syncCheckboxesAndActions(getVisibleEntriesForCurrentSelection(vaultState));
  }

  // ---- Render Top Toolbar Actions (Deduplicated · Single .kdbx Export · Batch Create Containers · Unload Vault) ----
  function renderToolbarActions() {
    if (!unlockedDom) return;
    const { actSpan, fileNameSpan, fileBadge } = unlockedDom;
    const nextFileName = vaultState?.fileName || '密码库.kdbx';
    if (fileNameSpan.textContent !== nextFileName) fileNameSpan.textContent = nextFileName;
    const nextFileTitle = (vaultState?.kdbxPath ? `${vaultState.kdbxPath}\n` : '') + '与桌面 KeePass / KeePassXC 实时双向同步';
    if (fileBadge.title !== nextFileTitle) fileBadge.title = nextFileTitle;

    const allEntries = vaultState?.entries || [];
    const picked = [...selectedUuids];
    const rbCount = (vaultState?.recycleBin?.entries || []).length;
    const unboundCount = typeof vaultState?.unboundAccountCount === 'number'
      ? vaultState.unboundAccountCount
      : allEntries.filter(e => e.entryKind !== 'api' && !isEntryBound(e)).length;
    const curGrp = selectedGroupUuid === 'all' || selectedGroupUuid === RECYCLE_BIN_ID
      ? null
      : (vaultState?.groups || []).find(g => g.uuid === selectedGroupUuid);
    const inApiFolder = Boolean(curGrp && /^API(\s*密钥)?(\/|$)/i.test(curGrp.path || curGrp.name || ''));

    const toolbarSig = `${selectedGroupUuid}|${inApiFolder ? 1 : 0}|${picked.join(',')}|${unboundCount}|${rbCount}|${nextFileName}`;
    if (unlockedDom.lastToolbarSig === toolbarSig) return;
    unlockedDom.lastToolbarSig = toolbarSig;

    actSpan.replaceChildren();
    const entryByUuid = new Map(allEntries.map(e => [e.uuid, e]));

    if (selectedGroupUuid === RECYCLE_BIN_ID) {
      if (picked.length > 0) {
        actSpan.append(
          el('span', 'muted small', `已选 ${picked.length} 条`),
          Tk.btn(`还原所选 (${picked.length})`, async () => {
            try {
              const res = await kp('restoreEntries', { uuids: picked });
              applyVaultState(res);
              selectedUuids.clear();
              renderVault();
              if (Tk.refresh) void Tk.refresh();
              const restoredConts = Array.isArray(res?.restoredContainers) ? res.restoredContainers.length : 0;
              toast(restoredConts > 0
                ? `已无损还原 ${res.restored ?? picked.length} 条账号及 ${restoredConts} 个绑定容器回原分组`
                : `已还原 ${res.restored ?? picked.length} 条账号回原分组（未绑定容器）`);
            } catch (e) { toast(e.message || String(e), true); }
          }, 'primary sm'),
          Tk.btn('取消选择', () => clearVaultSelection(), 'sm'),
          Tk.btn(`彻底删除 (${picked.length})`, async () => {
            const ok = await confirmVaultDialog(
              '彻底删除所选记录',
              `确定从回收站永久删除所选的 ${picked.length} 条记录？\n将同时彻底销毁绑定的 Firefox 容器及登录数据，不可恢复。`,
              '永久删除',
              true
            );
            if (!ok) return;
            try {
              const res = await kp('permanentDeleteEntries', { uuids: picked });
              applyVaultState(res);
              selectedUuids.clear();
              renderVault();
              if (Tk.refresh) void Tk.refresh();
              toast(`已彻底删除 ${res.deleted ?? picked.length} 条记录`);
            } catch (e) { toast(e.message || String(e), true); }
          }, 'danger sm')
        );
      }
      if (rbCount > 0) {
        actSpan.append(
          Tk.btn('清空回收站', async () => {
            const ok = await confirmVaultDialog(
              '清空密码库回收站',
              `确定永久删除回收站中的全部 ${rbCount} 条记录及子分组？\n将同时彻底销毁绑定的 Firefox 容器及登录数据，不可恢复。`,
              '清空回收站',
              true
            );
            if (!ok) return;
            try {
              const res = await kp('emptyRecycleBin', {});
              applyVaultState(res);
              selectedUuids.clear();
              renderVault();
              if (Tk.refresh) void Tk.refresh();
              toast(`已清空回收站（共永久删除 ${res.removed ?? rbCount} 条记录）`);
            } catch (e) { toast(e.message || String(e), true); }
          }, 'danger sm')
        );
      }
      return;
    }

    if (picked.length > 0) {
      const pickedUnbound = picked.filter(uid => {
        const e = entryByUuid.get(uid);
        return e && e.entryKind !== 'api' && !isEntryBound(e);
      });
      actSpan.append(el('span', 'muted small', `已选 ${picked.length} 条`));
      if (pickedUnbound.length > 0) {
        const mkSelBtn = Tk.btn(
          `为所选建容器 (${pickedUnbound.length})`,
          async () => {
            mkSelBtn.disabled = true;
            mkSelBtn.textContent = `正在创建 (${pickedUnbound.length})…`;
            try {
              const res = await kp('createContainersForEntries', { uuids: pickedUnbound, syncGroup: true });
              applyVaultState(res);
              renderVault();
              if (Tk.refresh) void Tk.refresh();
              toast(`已为所选账号创建并绑定 ${res.createdContainers ?? pickedUnbound.length} 个独立容器（未触发自动登录）`);
            } catch (e) {
              mkSelBtn.disabled = false;
              mkSelBtn.textContent = `为所选建容器 (${pickedUnbound.length})`;
              toast(e.message || String(e), true);
            }
          },
          'primary sm',
          '为所选未建容器的账号一键创建独立容器并同步分组（零自动登录）'
        );
        actSpan.append(mkSelBtn);
      }
      actSpan.append(
        Tk.btn('移动到分组…', () => openMoveToGroupDialog(picked), 'sm'),
        Tk.btn('取消选择', () => clearVaultSelection(), 'sm'),
        Tk.btn(`删除所选 (${picked.length})`, async () => {
          const pickedEntries = picked.map(u => allEntries.find(e => e.uuid === u)).filter(Boolean);
          const boundCount = pickedEntries.filter(e => e.entryKind !== 'api' && isEntryBound(e)).length;
          const confirmMsg = boundCount > 0
            ? `确定将所选的 ${picked.length} 条记录移入 KeePass 回收站？\n同时会隐藏其中 ${boundCount} 个已绑定的浏览器容器（容器与登录数据将在回收站保留，可随时无损还原；彻底删除时才会销毁）。`
            : `确定将所选的 ${picked.length} 条账号移入 KeePass 回收站？`;
          const ok = await confirmVaultDialog(
            '删除所选账号',
            confirmMsg,
            '确认删除',
            true
          );
          if (!ok) return;
          try {
            const res = await kp('deleteEntries', { uuids: picked });
            applyVaultState(res);
            selectedUuids.clear();
            renderVault();
            if (Tk.refresh) void Tk.refresh();
            const softConts = Array.isArray(res?.softDeletedContainers) ? res.softDeletedContainers.length : 0;
            const delConts = Array.isArray(res?.deletedContainers) ? res.deletedContainers.length : 0;
            const failConts = Array.isArray(res?.containerDeleteFailures) ? res.containerDeleteFailures.length : 0;
            if (failConts > 0) {
              toast(`已移入回收站 ${res.deleted ?? picked.length} 条，同步处理 ${delConts} 个容器（${failConts} 个容器失败）`, true);
            } else if (softConts > 0) {
              toast(`已移入回收站 ${res.deleted ?? picked.length} 条，${softConts} 个绑定容器已保留（可无损还原）`);
            } else if (delConts > 0) {
              toast(`已移入回收站 ${res.deleted ?? picked.length} 条，并同步删除 ${delConts} 个绑定容器`);
            } else {
              toast(`已移入回收站 ${res.deleted ?? picked.length} 条`);
            }
          } catch (e) { toast(e.message, true); }
        }, 'danger sm')
      );
      return;
    }

    if (unboundCount > 0) {
      const batchMkBtn = Tk.btn(
        `批量建容器 (${unboundCount})`,
        async () => {
          const ok = await confirmVaultDialog(
            `批量创建 ${unboundCount} 个独立容器`,
            `确定为当前密码库中全部 ${unboundCount} 条「未建容器」账号一键创建独立容器并同步分组吗？\n（仅建立 1:1 容器深度绑定，绝不打开网页，也不会触发自动登录）`,
            `立即创建 (${unboundCount})`,
            false
          );
          if (!ok) return;
          batchMkBtn.disabled = true;
          batchMkBtn.textContent = `正在创建 (${unboundCount})…`;
          try {
            const res = await kp('createContainersForEntries', { syncGroup: true });
            applyVaultState(res);
            renderVault();
            if (Tk.refresh) void Tk.refresh();
            toast(`已批量创建并深度绑定 ${res.createdContainers ?? unboundCount} 个容器（未触发自动登录）`);
          } catch (e) {
            batchMkBtn.disabled = false;
            batchMkBtn.textContent = `批量建容器 (${unboundCount})`;
            toast(e.message || String(e), true);
          }
        },
        'sm',
        '一键为全部无容器账号建立独立容器并同步分组（不触发自动登录）'
      );
      actSpan.append(batchMkBtn);
    }

    actSpan.append(
      Tk.btn('导入', () => openBatchImportDialog(), 'sm'),
      Tk.btn('导出 .kdbx', () => void exportVaultDirect('kdbx'), 'sm', '直接另存为标准加密 .kdbx 文件（与 KeePass / KeePassXC 互通）'),
      Tk.btn(
        inApiFolder ? '＋ 新建密钥' : '＋ 新建账号',
        () => openEntryDialog(null, '', selectedGroupUuid !== 'all' ? selectedGroupUuid : ''),
        'primary sm'
      ),
      el('span', 'vault-sep'),
      fileBadge,
      Tk.btn('卸载密码库', () => void confirmAndUnloadVault(), 'danger sm', '断开当前密码库挂载并回到初始页（不删除磁盘原 .kdbx 文件）')
    );
  }

  function updateTreeActiveHighlight() {
    if (!unlockedDom) return;
    const { treeList } = unlockedDom;
    for (const node of treeList.querySelectorAll('.vt-tree-item[data-group-uuid]')) {
      node.classList.toggle('is-active', node.dataset.groupUuid === selectedGroupUuid);
    }
  }

  // ---- Render Scheme 1 Left Folder Tree ----
  function renderFolderTree() {
    if (!unlockedDom || !vaultState?.unlocked) return;
    const { treeList } = unlockedDom;
    treeList.replaceChildren();

    const groups = vaultState.groups || [];
    const entries = vaultState.entries || [];

    if (selectedGroupUuid !== 'all' && selectedGroupUuid !== RECYCLE_BIN_ID && !groups.some(g => g.uuid === selectedGroupUuid)) {
      selectedGroupUuid = 'all';
    }

    // 1. "全部账号" Root Item
    const allRow = el('div', 'vt-tree-item' + (selectedGroupUuid === 'all' ? ' is-active' : ''));
    allRow.tabIndex = 0;
    allRow.dataset.groupUuid = 'all';
    const allIco = el('span', 'vt-tree-ico');
    allIco.append(makeSvgFolder());
    const allName = el('span', 'vt-tree-name', '全部账号');
    allName.title = '全部账号';
    const allCnt = el('span', 'vt-tree-cnt', String(entries.length));
    allRow.append(allIco, allName, allCnt);
    const selectAll = () => {
      if (selectedGroupUuid !== 'all') {
        selectedGroupUuid = 'all';
        renderUnlockedSplit({ treeMode: 'highlight' });
      }
    };
    allRow.addEventListener('click', selectAll);
    allRow.addEventListener('keydown', ev => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); selectAll(); }
    });
    treeList.append(allRow);

    // 2. Hierarchical Folders
    const childrenByParent = new Map();
    for (const g of groups) {
      const pid = g.parentUuid || '';
      if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
      childrenByParent.get(pid).push(g);
    }

    const walk = (parentUuid, depth) => {
      const kids = childrenByParent.get(parentUuid) || [];
      for (const g of kids) {
        const subKids = childrenByParent.get(g.uuid) || [];
        const subCount = subtreeCountByGroupUuid.get(g.uuid) || 0;
        const isFolded = collapsedGroupUuids.has(g.uuid);
        const isActive = selectedGroupUuid === g.uuid;

        const row = el(
          'div',
          'vt-tree-item' +
          (isActive ? ' is-active' : '') +
          (isFolded ? ' is-collapsed' : '')
        );
        row.tabIndex = 0;
        row.dataset.groupUuid = g.uuid;
        row.dataset.parentUuid = g.parentUuid || '';
        row.dataset.isRoot = g.isRoot ? 'true' : 'false';
        row.style.paddingInlineStart = `${6 + depth * 15}px`;

        if (!g.isRoot) {
          const dragBtn = el('button', 'vt-drag-handle');
          dragBtn.type = 'button';
          dragBtn.title = '按住拖动调整分组顺序，或拖到另一分组中部设为子分组';
          dragBtn.setAttribute('aria-label', `拖动分组 ${g.name}`);
          dragBtn.append(makeSvgGrip());
          dragBtn.addEventListener('focus', () => {
            let isKb = false;
            try { isKb = dragBtn.matches(':focus-visible'); } catch (_) { isKb = true; }
            row.classList.toggle('vt-kb-focus', isKb);
          });
          dragBtn.addEventListener('blur', () => {
            row.classList.remove('vt-kb-focus');
          });
          row.append(dragBtn);
        }

        const chevBtn = el('button', 'vt-tree-chev' + (subKids.length ? '' : ' is-leaf'));
        chevBtn.type = 'button';
        chevBtn.setAttribute('aria-label', `${isFolded ? '展开' : '收起'}子分组 ${g.name}`);
        chevBtn.setAttribute('aria-expanded', isFolded ? 'false' : 'true');
        chevBtn.append(makeSvgChevron());
        chevBtn.addEventListener('pointerdown', ev => ev.stopPropagation());
        chevBtn.addEventListener('click', ev => {
          ev.stopPropagation();
          if (collapsedGroupUuids.has(g.uuid)) collapsedGroupUuids.delete(g.uuid);
          else collapsedGroupUuids.add(g.uuid);
          renderFolderTree();
        });
        row.append(chevBtn);

        const ico = el('span', 'vt-tree-ico');
        ico.append(makeSvgFolder());
        row.append(ico);

        if (editingGroupUuid === g.uuid && !g.isRoot) {
          isInlineEditing = true;
          const inp = el('input', 'vt-tree-rename');
          inp.type = 'text';
          inp.value = g.name;
          inp.maxLength = 80;
          inp.setAttribute('aria-label', '分组名称');
          wireImeSafeInlineInput(
            inp,
            async nextName => {
              editingGroupUuid = '';
              isInlineEditing = false;
              const clean = nextName || g.name;
              if (clean && clean !== g.name) {
                try {
                  const res = await kp('renameGroup', { groupUuid: g.uuid, name: clean });
                  applyVaultState(res);
                  toast(`已重命名分组：${clean}`);
                } catch (err) { toast(err.message || String(err), true); }
              }
              renderUnlockedSplit();
            },
            () => {
              editingGroupUuid = '';
              isInlineEditing = false;
              renderUnlockedSplit();
            }
          );
          row.append(inp);
          setTimeout(() => {
            row.scrollIntoView({ block: 'nearest' });
            inp.focus();
            inp.select();
          }, 15);
        } else {
          const nameSpan = el('span', 'vt-tree-name', g.name);
          nameSpan.title = g.isRoot ? g.name : `${g.path}（单击筛选，双击或按 F2 改名，支持拖入账号）`;
          const cntSpan = el('span', 'vt-tree-cnt', String(subCount));
          row.append(nameSpan, cntSpan);

          row.addEventListener('click', ev => {
            if (ev.target.closest('button,input')) return;
            if (selectedGroupUuid !== g.uuid) {
              selectedGroupUuid = g.uuid;
              renderUnlockedSplit({ treeMode: 'highlight' });
            }
          });
          if (!g.isRoot) {
            row.addEventListener('dblclick', ev => {
              if (ev.target.closest('button,input')) return;
              ev.preventDefault();
              editingGroupUuid = g.uuid;
              renderFolderTree();
            });
          }
          row.addEventListener('keydown', ev => {
            if (ev.target !== row) return;
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault();
              if (selectedGroupUuid !== g.uuid) {
                selectedGroupUuid = g.uuid;
                renderUnlockedSplit({ treeMode: 'highlight' });
              }
            }
          });
        }

        // Inline Folder Actions: + (child sub-folder) & × (delete folder)
        // pointerdown + mousedown preventDefault ensures inline rename blur NEVER swallows button click!
        if (!g.isRoot) {
          const ops = el('span', 'vt-tree-ops');
          const addSubBtn = el('button', 'vt-tree-opbtn', '＋');
          addSubBtn.type = 'button';
          addSubBtn.title = `在「${g.name}」下新建子分组`;
          addSubBtn.setAttribute('aria-label', `在 ${g.name} 下新建子分组`);
          addSubBtn.addEventListener('pointerdown', ev => { ev.stopPropagation(); ev.preventDefault(); });
          addSubBtn.addEventListener('mousedown', ev => { ev.stopPropagation(); ev.preventDefault(); });
          addSubBtn.addEventListener('click', ev => {
            ev.stopPropagation();
            editingGroupUuid = '';
            isInlineEditing = false;
            void createNewGroup(g.uuid);
          });

          const delBtn = el('button', 'vt-tree-opbtn is-del', '×');
          delBtn.type = 'button';
          delBtn.title = `删除分组「${g.name}」`;
          delBtn.setAttribute('aria-label', `删除分组 ${g.name}`);
          delBtn.addEventListener('pointerdown', ev => { ev.stopPropagation(); ev.preventDefault(); });
          delBtn.addEventListener('mousedown', ev => { ev.stopPropagation(); ev.preventDefault(); });
          delBtn.addEventListener('click', ev => {
            ev.stopPropagation();
            void confirmAndDeleteGroup(g);
          });

          ops.append(addSubBtn, delBtn);
          row.append(ops);
        }

        treeList.append(row);
        if (subKids.length && !isFolded) {
          walk(g.uuid, depth + 1);
        }
      }
    };

    walk('', 0);

    // 3. Pinned KeePass Official Recycle Bin Item
    const rbCount = Number(vaultState?.recycleBinCount ?? (vaultState?.recycleBin?.entries || []).length ?? 0);
    const rbRow = el('div', 'vt-tree-item vt-tree-trash' + (selectedGroupUuid === RECYCLE_BIN_ID ? ' is-active' : ''));
    rbRow.tabIndex = 0;
    rbRow.dataset.groupUuid = RECYCLE_BIN_ID;
    rbRow.style.marginTop = '8px';
    rbRow.style.borderTop = '1px solid var(--line)';
    rbRow.style.paddingTop = '8px';
    const rbIco = el('span', 'vt-tree-ico');
    const NS = 'http://www.w3.org/2000/svg';
    const trashSvg = document.createElementNS(NS, 'svg');
    trashSvg.setAttribute('width', '14');
    trashSvg.setAttribute('height', '14');
    trashSvg.setAttribute('viewBox', '0 0 24 24');
    trashSvg.setAttribute('fill', 'none');
    trashSvg.setAttribute('stroke', 'currentColor');
    trashSvg.setAttribute('stroke-width', '2');
    trashSvg.setAttribute('stroke-linecap', 'round');
    trashSvg.setAttribute('stroke-linejoin', 'round');
    trashSvg.setAttribute('aria-hidden', 'true');
    const p1 = document.createElementNS(NS, 'polyline'); p1.setAttribute('points', '3 6 5 6 21 6');
    const p2 = document.createElementNS(NS, 'path'); p2.setAttribute('d', 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6');
    const p3 = document.createElementNS(NS, 'path'); p3.setAttribute('d', 'M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2');
    trashSvg.append(p1, p2, p3);
    rbIco.append(trashSvg);
    const rbName = el('span', 'vt-tree-name', '回收站');
    rbName.title = '回收站';
    const rbCnt = el('span', 'vt-tree-cnt', String(rbCount));
    rbRow.append(rbIco, rbName, rbCnt);
    const selectRecycle = () => {
      selectedGroupUuid = RECYCLE_BIN_ID;
      selectedUuids.clear();
      renderUnlockedSplit();
    };
    rbRow.addEventListener('click', selectRecycle);
    rbRow.addEventListener('keydown', ev => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); selectRecycle(); }
    });
    treeList.append(rbRow);
  }

  function formatDeletedAt(ms) {
    if (!ms || !Number.isFinite(ms)) return '—';
    const d = new Date(ms);
    const pad = n => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function buildRecycleRow(item, visibleEntries) {
    const tr = el('tr', 'vt-entry-row vt-recycle-row');
    tr.dataset.entryUuid = item.uuid;

    // 1. Checkbox
    const tdChk = el('td', 'vt-col-chk');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = selectedUuids.has(item.uuid);
    cb.setAttribute('aria-label', `选择 ${item.username || item.title}`);
    cb.addEventListener('change', () => {
      if (cb.checked) selectedUuids.add(item.uuid);
      else selectedUuids.delete(item.uuid);
      syncCheckboxesAndActions(getVisibleEntriesForCurrentSelection(vaultState));
    });
    tdChk.append(cb);

    // 2. Front TOTP icon column (matches thead .vt-col-totp 32px)
    const tdTotp = el('td', 'vt-col-totp');
    if (item.hasOtp || item.hasTotp) {
      const tIcon = el('span', 'vt-totp-static');
      tIcon.title = '已含二步验证 (2FA/TOTP)';
      tIcon.setAttribute('aria-label', '已含二步验证 (2FA/TOTP)');
      tIcon.append(makeSvgTotpClock(false));
      tdTotp.append(tIcon);
    } else {
      tdTotp.dataset.empty = '1';
    }

    // 3. Container status column (.vt-col-bind)
    const recycledIdSet = recycledIdSetCache;
    const containerPreserved = Boolean(
      (item.containerId && recycledIdSet.has(item.containerId))
      || (item.containerPreserved && recycledIdSet.size === 0)
    );

    const tdBind = el('td', 'vt-col-bind');
    const contBox = el('div', 'vt-cont-cell');
    if (containerPreserved) {
      const prevNo = containerNoOf(item.prevContainer) || containerNoOf(item.containerId);
      const badgeText = prevNo
        ? `#${prevNo} · 容器已保留`
        : (item.prevContainer ? `${item.prevContainer} · 已保留` : '容器已保留');
      const badge = el('span', 'pill on vt-recycle-preserved', badgeText);
      badge.title = `原容器 ${item.prevContainer || ''} · 绑定的 Firefox 容器及登录 Cookie 仍在后台保留，点击还原即可无损恢复`.trim();
      contBox.append(badge);
    } else if (item.prevContainer) {
      const uBadge = el('span', 'vt-unbound-badge', `原 ${item.prevContainer}`);
      uBadge.title = `原容器 ${item.prevContainer} · 后台未保留容器，点击还原仅恢复账号记录`;
      contBox.append(uBadge);
    } else {
      contBox.append(el('span', 'muted small', item.entryKind === 'api' ? 'API 密钥' : '未绑定'));
    }
    tdBind.append(contBox);

    // 4. Title + Original Group
    const tdTitle = el('td', 'vt-col-title');
    const titleText = item.title || '—';
    tdTitle.append(el('span', 'vt-title-txt', titleText));
    if (item.prevGroupName) {
      tdTitle.append(el('span', 'muted small', ` · 原组：${item.prevGroupName}`));
    }
    tdTitle.title = item.prevGroupName ? `${titleText} · 原分组：${item.prevGroupName}` : titleText;

    // 5. Username
    const tdUser = el('td', 'vt-col-user', item.username || '—');
    tdUser.title = item.username || '';

    // 6. Password mask
    const tdPass = el('td', 'vt-col-pass', item.hasPassword ? '••••••••' : '—');

    // 7. Deletion time / Notes
    const tdNote = el('td', 'vt-col-note muted');
    const delStr = formatDeletedAt(item.deletedAt);
    tdNote.textContent = `删除于 ${delStr}${item.notes ? ' · ' + item.notes : ''}`;
    tdNote.title = item.deletedAt
      ? `删除时间：${new Date(item.deletedAt).toLocaleString()}${item.notes ? '\n备注：' + item.notes : ''}`
      : (item.notes || '');

    // 8. Operations (.vt-ops-wrap)
    const tdOps = el('td', 'vt-col-ops');
    const opsBox = el('div', 'vt-ops-wrap');
    opsBox.append(
      Tk.btn('还原', async () => {
        try {
          const res = await kp('restoreEntries', { uuids: [item.uuid] });
          applyVaultState(res);
          selectedUuids.delete(item.uuid);
          renderVault();
          if (Tk.refresh) void Tk.refresh();
          const restoredConts = Array.isArray(res?.restoredContainers) ? res.restoredContainers.length : 0;
          toast(restoredConts > 0
            ? `已无损还原「${item.username || item.title}」及绑定容器（含登录数据）回原分组`
            : `已还原「${item.username || item.title}」回原分组（未绑定容器）`);
        } catch (e) { toast(e.message || String(e), true); }
      }, 'link vt-op-btn', containerPreserved ? '无损还原回原分组并恢复绑定的 Firefox 容器与登录状态' : '还原回原分组（不自动创建容器）'),
      Tk.btn('彻底删除', async () => {
        const ok = await confirmVaultDialog(
          '彻底删除记录',
          `确定从回收站永久删除「${item.username || item.title}」？\n将同时彻底销毁绑定的 Firefox 容器及登录数据，不可恢复。`,
          '永久删除',
          true
        );
        if (!ok) return;
        try {
          const res = await kp('permanentDeleteEntries', { uuids: [item.uuid] });
          applyVaultState(res);
          selectedUuids.delete(item.uuid);
          renderVault();
          if (Tk.refresh) void Tk.refresh();
          toast('已彻底删除');
        } catch (e) { toast(e.message || String(e), true); }
      }, 'link danger vt-op-btn', '从回收站永久删除并销毁绑定容器')
    );
    tdOps.append(opsBox);

    tr.append(tdChk, tdTotp, tdBind, tdTitle, tdUser, tdPass, tdNote, tdOps);
    return tr;
  }

  // ---- Build Single Account Row (Right Pure Table) ----
  function buildAccountRow(item, visibleEntries) {
    const tr = el('tr', 'vt-entry-row');
    tr.dataset.entryUuid = item.uuid;
    tr.dataset.groupUuid = item.groupUuid;

    // 1. Grip + Checkbox
    const tdChk = el('td', 'vt-col-chk');
    const chkWrap = el('span', 'vt-chk-wrap');
    const dragBtn = el('button', 'vt-drag-handle');
    dragBtn.type = 'button';
    dragBtn.title = '按住拖到左侧任意文件夹分组，或上下拖动排序（支持多选批量拖拽）';
    dragBtn.setAttribute('aria-label', `拖动账号 ${item.containerName || item.username || item.title}`);
    dragBtn.setAttribute('aria-pressed', 'false');
    dragBtn.append(makeSvgGrip());

    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = selectedUuids.has(item.uuid);
    cb.setAttribute('aria-label', `选择 ${item.containerName} ${item.username || item.title}`);
    cb.addEventListener('change', () => {
      if (cb.checked) selectedUuids.add(item.uuid);
      else selectedUuids.delete(item.uuid);
      syncCheckboxesAndActions(getVisibleEntriesForCurrentSelection(vaultState));
    });
    chkWrap.append(dragBtn, cb);
    tdChk.append(chkWrap);

    // 2. KeePassXC-style Front TOTP Stopwatch Icon Column (static icon, zero dynamic countdown)
    const tdTotp = el('td', 'vt-col-totp');
    if (item.hasOtp) {
      const tBtn = el('button', 'vt-totp-clock');
      tBtn.type = 'button';
      tBtn.dataset.uuid = item.uuid;
      const acctDesc = item.username || item.title || item.containerName || '该账号';
      tBtn.setAttribute('aria-label', `复制 ${acctDesc} 的二步验证码 (TOTP)`);
      tBtn.title = '二步验证 (TOTP) · 点击复制当前 6 位验证码';
      tBtn.append(makeSvgTotpClock(false));
      const doCopyTotp = async ev => {
        ev.stopPropagation();
        try {
          const r = await kp('copySecret', { uuid: item.uuid, field: 'totp' });
          clearTimeout(totpCopyTimers.get(tBtn));
          tBtn.setAttribute('data-copied', '');
          tBtn.replaceChildren(makeSvgTotpClock(true));
          totpCopyTimers.set(tBtn, setTimeout(() => {
            tBtn.removeAttribute('data-copied');
            tBtn.replaceChildren(makeSvgTotpClock(false));
          }, 1800));
          const remNote = r.remaining ? `有效剩余 ${r.remaining}s，` : '';
          const msg = r.waited
            ? `已取新一轮二步验证码并复制：${r.preview}（${remNote}20秒后自动清空）`
            : `已复制二步验证码：${r.preview}（${remNote}20秒后自动清空）`;
          announcePolite('已复制二步验证码');
          toast(msg);
        } catch (e) { toast(e.message, true); }
      };
      tBtn.addEventListener('click', doCopyTotp);
      tBtn.addEventListener('dblclick', ev => ev.stopPropagation());
      tdTotp.append(tBtn);
    } else {
      tdTotp.dataset.empty = '1';
    }

    // 3. Fixed 1:1 Container Cell (#N · Name + Rename, Unbound Badge + One-Click Create, OR API Key Badge)
    const tdBind = el('td', 'vt-col-bind');
    const contBox = el('div', 'vt-cont-cell');
    const isApiEntry = item.entryKind === 'api';
    if (isApiEntry) {
      const svcTag = ({ gemini: 'API · Gemini', muse: 'API · 云网关', gdrive: 'API · 网盘', custom: 'API' })[item.apiService] || 'API';
      const apiBadge = el('span', 'vt-cont-badge is-api', svcTag);
      apiBadge.title = 'API 密钥条目（统一加密存储在 KeePass .kdbx 中，不占用浏览器容器）';
      contBox.append(apiBadge);
    } else if (isEntryBound(item)) {
      const disp = formatContDisplay(item.containerId, item.containerName, item.containerNo);
      const contBadge = el('span', 'vt-cont-badge', disp);
      contBadge.title = `固定对应容器：${disp}（双击可改容器名）`;
      const pen = el('button', 'nm-edit', '✎');
      pen.type = 'button';
      pen.title = '重命名该容器';
      pen.setAttribute('aria-label', `重命名容器 ${item.containerName || disp}`);
      const startContRename = ev => {
        ev.stopPropagation();
        isInlineEditing = true;
        const inp = el('input', 'nm-input');
        inp.type = 'text';
        inp.value = item.containerName || '';
        inp.maxLength = 60;
        wireImeSafeInlineInput(
          inp,
          async nextVal => {
            isInlineEditing = false;
            pendingRenderAfterBusy = false;
            if (nextVal && nextVal !== item.containerName) {
              try {
                await Tk.engine('account.rename', { id: item.containerId, label: nextVal });
                const nextSt = await kp('state');
                // Ensure both 容器 and 标题 columns immediately reflect the synced name even if background onContainerRenamed is still persisting
                if (nextSt && Array.isArray(nextSt.containers)) {
                  const cHit = nextSt.containers.find(c => c.id === item.containerId);
                  if (cHit) {
                    cHit.label = nextVal;
                    cHit.name = nextVal;
                  }
                }
                if (nextSt && Array.isArray(nextSt.entries)) {
                  for (const entry of nextSt.entries) {
                    if (!entry || entry.entryKind === 'api' || entry.containerId !== item.containerId) continue;
                    entry.containerName = nextVal;
                    if (!entry.bamPlatform && !entry.bam_platform) {
                      entry.title = nextVal;
                    }
                  }
                }
                applyVaultState(nextSt);
                toast('已同步重命名容器与标题');
                if (Tk.refresh) void Tk.refresh();
              } catch (err) { toast(err.message || String(err), true); }
            }
            renderUnlockedSplit();
          },
          () => {
            isInlineEditing = false;
            pendingRenderAfterBusy = false;
            renderUnlockedSplit();
          }
        );
        contBox.replaceChildren(inp);
        inp.focus();
        inp.select();
      };
      pen.addEventListener('click', startContRename);
      contBadge.addEventListener('dblclick', startContRename);
      contBox.append(contBadge, pen);
    } else {
      const savedNo = String(item.savedContainerNo || item.containerNo || '').trim();
      const unboundBadge = el('span', 'vt-unbound-badge', '未建容器');
      unboundBadge.title = savedNo
        ? `当前尚未绑定存活容器（原记录容器号 #${savedNo}）`
        : '当前尚未创建或绑定浏览器容器';
      const mkBtn = el('button', 'vt-mk-cont', '＋ 建容器');
      mkBtn.type = 'button';
      mkBtn.title = '为该账号创建独立容器并深度绑定（不触发自动登录）';
      mkBtn.addEventListener('click', async ev => {
        ev.stopPropagation();
        mkBtn.disabled = true;
        mkBtn.textContent = '创建中…';
        try {
          applyVaultState(await kp('createContainersForEntries', { uuids: [item.uuid], syncGroup: true }));
          renderVault();
          if (Tk.refresh) void Tk.refresh();
          toast('已创建并深度绑定容器（未触发自动登录）');
        } catch (err) {
          mkBtn.disabled = false;
          mkBtn.textContent = '＋ 建容器';
          toast(err.message || String(err), true);
        }
      });
      contBox.append(unboundBadge, mkBtn);
    }
    tdBind.append(contBox);

    // 4. Title
    const tdTitle = el('td', 'vt-col-title');
    tdTitle.title = item.groupName ? `${item.title || ''}（分组：${item.groupName}）` : (item.title || '');
    tdTitle.append(el('span', 'vt-title-txt', item.title || '—'));

    // 5. Copyable Username
    const tdUser = el('td', 'vt-col-user');
    if (item.username) {
      const uBtn = el('button', 'vt-user-btn', item.username);
      uBtn.type = 'button';
      uBtn.title = '点击复制：' + item.username;
      uBtn.addEventListener('click', async () => {
        try {
          await kp('copySecret', { uuid: item.uuid, field: 'username' });
          toast('已复制：' + item.username);
        } catch (e) { toast(e.message, true); }
      });
      tdUser.append(uBtn);
    } else {
      tdUser.append(el('span', 'muted', '—'));
    }

    // 6. Password / API Key
    const tdPass = el('td', 'vt-col-pass');
    if (item.hasPassword) {
      const maskedDefault = (isApiEntry && item.secretMask) ? item.secretMask : '••••••••';
      const shownVal = revealedPasswords.get(item.uuid);
      const pwSpan = el('span', 'vt-pw-mask mono', shownVal || maskedDefault);
      if (shownVal) pwSpan.title = shownVal;
      const eye = Tk.btn('👁', async () => {
        unlockedDom?.virt?.rowCache?.delete(item.uuid);
        unlockedDom?.virt?.rowCache?.delete(`ac:${item.uuid}`);
        if (revealedPasswords.has(item.uuid)) {
          revealedPasswords.delete(item.uuid);
          pwSpan.textContent = maskedDefault;
          pwSpan.removeAttribute('title');
          eye.setAttribute('aria-pressed', 'false');
          return;
        }
        try {
          const det = await kp('getEntrySecret', { uuid: item.uuid });
          const rawPw = det.entry?.password || '';
          revealedPasswords.set(item.uuid, rawPw);
          pwSpan.textContent = rawPw;
          pwSpan.title = rawPw;
          eye.setAttribute('aria-pressed', 'true');
        } catch (e) { toast(e.message, true); }
      }, 'link sm');
      eye.setAttribute('aria-label', isApiEntry ? '显示或隐藏 API 密钥' : '显示或隐藏密码');
      eye.setAttribute('aria-pressed', shownVal ? 'true' : 'false');
      const cpBtn = Tk.btn('复制', async () => {
        try {
          await kp('copySecret', { uuid: item.uuid, field: 'password' });
          toast((isApiEntry ? '已复制 API 密钥' : '已复制密码') + '（20秒后自动清空剪贴板）');
        } catch (e) { toast(e.message, true); }
      }, 'link sm');
      const passBox = el('div', 'vt-pass-cell');
      passBox.append(pwSpan, eye, cpBtn);
      tdPass.append(passBox);
    } else {
      tdPass.append(el('span', 'muted', '—'));
    }

    // 6. Notes
    const tdNote = el('td', 'vt-col-note muted');
    tdNote.textContent = item.notes || '';
    tdNote.title = item.notes || '';

    // 7. Operations
    const tdOps = el('td', 'vt-col-ops');
    const opsBox = el('div', 'vt-ops-wrap');
    opsBox.append(
      Tk.btn('编辑', () => openEntryDialog(item.uuid), 'link vt-op-btn'),
      Tk.btn('删除', async () => {
        const bound = !isApiEntry && isEntryBound(item);
        const contDisp = bound ? formatContDisplay(item.containerId, item.containerName, item.containerNo) : '';
        const confirmMsg = bound
          ? `确定将「${item.username || item.title}」移入 KeePass 回收站？\n同时会隐藏其绑定的浏览器容器（${contDisp}），容器与登录数据将在回收站保留，可随时无损还原（彻底删除时才会销毁）。`
          : `确定将「${item.username || item.title}」移入 KeePass 回收站？`;
        const ok = await confirmVaultDialog(
          isApiEntry ? '删除 API 密钥' : '删除账号凭据',
          confirmMsg,
          '确认删除',
          true
        );
        if (!ok) return;
        try {
          const res = await kp('deleteEntries', { uuids: [item.uuid] });
          applyVaultState(res);
          selectedUuids.delete(item.uuid);
          renderVault();
          if (Tk.refresh) void Tk.refresh();
          const softConts = Array.isArray(res?.softDeletedContainers) ? res.softDeletedContainers.length : 0;
          const delConts = Array.isArray(res?.deletedContainers) ? res.deletedContainers.length : 0;
          const failConts = Array.isArray(res?.containerDeleteFailures) ? res.containerDeleteFailures.length : 0;
          if (failConts > 0) {
            toast(`已移入回收站，但绑定容器处理失败：${res.containerDeleteFailures[0]}`, true);
          } else if (softConts > 0) {
            toast('已移入回收站，绑定容器已保留（可无损还原）');
          } else if (delConts > 0) {
            toast('已移入回收站，并同步删除绑定容器');
          } else {
            toast('已移入回收站');
          }
        } catch (e) { toast(e.message, true); }
      }, 'link danger vt-op-btn')
    );
    tdOps.append(opsBox);

    tr.append(tdChk, tdTotp, tdBind, tdTitle, tdUser, tdPass, tdNote, tdOps);
    return tr;
  }

  function syncCheckboxesAndActions(visibleEntries) {
    if (!unlockedDom) return;
    const { allChk } = unlockedDom;
    const chosenInView = visibleEntries.filter(r => selectedUuids.has(r.uuid)).length;
    allChk.checked = visibleEntries.length > 0 && chosenInView === visibleEntries.length;
    allChk.indeterminate = chosenInView > 0 && chosenInView < visibleEntries.length;
    renderToolbarActions();
  }

  function computeVaultRowSig(item, inRecycleBin) {
    if (!item) return '';
    if (inRecycleBin) {
      return [
        'rb', item.uuid, item.title || '', item.username || '',
        item.hasPassword ? 1 : 0, (item.hasOtp || item.hasTotp) ? 1 : 0,
        item.containerId || '', item.prevContainer || '',
        item.containerPreserved ? 1 : 0, item.prevGroupName || '',
        item.deletedAt || 0, item.notes || '',
        recycledIdSetCache.has(item.containerId) ? 1 : 0
      ].join('|');
    }
    const bound = item.entryKind !== 'api' && isEntryBound(item);
    return [
      'ac', item.uuid, item.groupUuid || '', item.groupName || '',
      item.entryKind || '', item.apiService || '', item.secretMask || '',
      item.title || '', item.username || '', item.hasPassword ? 1 : 0,
      item.hasOtp ? 1 : 0, item.notes || '',
      item.containerId || '', item.containerNo || '', item.savedContainerNo || '',
      item.containerName || '', bound ? 1 : 0,
      bound ? formatContDisplay(item.containerId, item.containerName, item.containerNo) : '',
      revealedPasswords.get(item.uuid) || ''
    ].join('|');
  }

  function makeVirtSpacerRow() {
    const tr = el('tr', 'vt-virt-spacer');
    tr.setAttribute('aria-hidden', 'true');
    const td = el('td');
    td.colSpan = 8;
    tr.append(td);
    return tr;
  }

  function mountVirtualWindow({ force = false } = {}) {
    if (!unlockedDom) return;
    const { tbody, tableWrap, virt } = unlockedDom;
    if (!virt) return;
    const entries = virt.entries || [];
    const total = entries.length;
    const inRecycleBin = Boolean(virt.inRecycleBin);

    if (!total) {
      virt.startIdx = 0;
      virt.endIdx = 0;
      if (unlockedDom.rowByUuid) unlockedDom.rowByUuid.clear();
      const qLower = searchQuery.trim().toLowerCase();
      const curGrp = (selectedGroupUuid === 'all' || inRecycleBin)
        ? null
        : (vaultState?.groups || []).find(g => g.uuid === selectedGroupUuid);
      const emptyMsg = inRecycleBin
        ? (qLower ? '回收站中没有匹配的记录' : '回收站为空 · 删除的账号、分组或已删容器对应的密码会暂存于此，可随时还原或彻底清空')
        : (qLower
          ? '当前分组下没有匹配的账号'
          : (curGrp
            ? `分组「${curGrp.name}」暂无账号 · 可直接从其他分组把账号拖入左侧此文件夹，或点击右上角「＋ 新建账号」`
            : '密码库还是空的，点击右上角「＋ 新建账号」或「导入」添加。'));
      const tr = el('tr');
      const td = el('td', 'muted vt-empty', emptyMsg);
      td.colSpan = 8;
      tr.append(td);
      tbody.replaceChildren(tr);
      return;
    }

    let startIdx = 0;
    let endIdx = total;
    if (total > VT_VIRT_THRESHOLD) {
      const scrollTop = Math.max(0, Number(tableWrap.scrollTop) || 0);
      const viewH = Math.max(240, Number(tableWrap.clientHeight) || 600);
      const visCount = Math.min(40, Math.max(12, Math.ceil(viewH / VT_ROW_HEIGHT)));
      const overscan = Math.min(8, Math.floor((VT_MAX_MOUNTED - visCount) / 2));
      const firstVis = Math.max(0, Math.min(total - 1, Math.floor(scrollTop / VT_ROW_HEIGHT)));
      startIdx = Math.max(0, firstVis - overscan);
      endIdx = Math.min(total, startIdx + visCount + overscan * 2);
      if (endIdx - startIdx > VT_MAX_MOUNTED) endIdx = startIdx + VT_MAX_MOUNTED;
      if (endIdx === total && endIdx - startIdx < Math.min(total, visCount + overscan)) {
        startIdx = Math.max(0, total - Math.min(total, visCount + overscan));
      }
    }

    if (!force && startIdx === virt.startIdx && endIdx === virt.endIdx && tbody.children.length > 0) {
      return;
    }
    virt.startIdx = startIdx;
    virt.endIdx = endIdx;

    const topPx = startIdx * VT_ROW_HEIGHT;
    const botPx = Math.max(0, (total - endIdx) * VT_ROW_HEIGHT);

    if (virt.rowCache.size > 400) {
      const keep = new Set();
      for (let i = startIdx; i < endIdx; i++) keep.add(`${inRecycleBin ? 'rb' : 'ac'}:${entries[i].uuid}`);
      for (const k of virt.rowCache.keys()) {
        if (!keep.has(k)) virt.rowCache.delete(k);
        if (virt.rowCache.size <= 240) break;
      }
    }

    if (unlockedDom.rowByUuid) unlockedDom.rowByUuid.clear();
    const prevScroll = tableWrap.scrollTop;
    const frag = document.createDocumentFragment();

    for (let i = startIdx; i < endIdx; i++) {
      const item = entries[i];
      const cacheKey = `${inRecycleBin ? 'rb' : 'ac'}:${item.uuid}`;
      const sig = computeVaultRowSig(item, inRecycleBin);
      let cached = virt.rowCache.get(cacheKey);
      if (!cached || cached.sig !== sig) {
        const tr = inRecycleBin ? buildRecycleRow(item, entries) : buildAccountRow(item, entries);
        cached = {
          sig,
          tr,
          cb: tr.querySelector('input[type="checkbox"]'),
          dragBtn: tr.querySelector('.vt-drag-handle')
        };
        virt.rowCache.set(cacheKey, cached);
      }
      if (cached.cb) cached.cb.checked = selectedUuids.has(item.uuid);
      if (unlockedDom.rowByUuid) {
        unlockedDom.rowByUuid.set(item.uuid, {
          tr: cached.tr,
          refs: { cb: cached.cb, dragBtn: cached.dragBtn }
        });
      }
      frag.append(cached.tr);
    }

    if (total > VT_VIRT_THRESHOLD) {
      if (!virt.topSpacer) virt.topSpacer = makeVirtSpacerRow();
      if (!virt.botSpacer) virt.botSpacer = makeVirtSpacerRow();
      virt.topSpacer.firstChild.style.height = `${topPx}px`;
      virt.topSpacer.hidden = topPx <= 0;
      virt.botSpacer.firstChild.style.height = `${botPx}px`;
      virt.botSpacer.hidden = botPx <= 0;
      if (virt.topSpacer.parentElement === tbody && virt.botSpacer.parentElement === tbody) {
        let cur = virt.topSpacer.nextSibling;
        while (cur && cur !== virt.botSpacer) {
          const nxt = cur.nextSibling;
          cur.remove();
          cur = nxt;
        }
        tbody.insertBefore(frag, virt.botSpacer);
      } else {
        const fullFrag = document.createDocumentFragment();
        fullFrag.append(virt.topSpacer, frag, virt.botSpacer);
        tbody.replaceChildren(fullFrag);
      }
    } else {
      tbody.replaceChildren(frag);
    }

    if (tableWrap.scrollTop !== prevScroll) {
      void tableWrap.scrollHeight;
      tableWrap.scrollTop = prevScroll;
    }
  }

  // ---- Render Scheme 1 (Left Folder Tree + Right Pure Account Table) ----
  function renderUnlockedSplit(opts = null) {
    if (!unlockedDom || !vaultState?.unlocked) return;
    if (isDragging) {
      pendingRenderAfterBusy = true;
      return;
    }

    const treeMode = opts?.treeMode || 'full';
    const { tableWrap, treeCard, countSpan, folderNameSpan, folderCountPill, thNote, virt } = unlockedDom;
    const prevTreeScroll = treeCard.scrollTop;

    if (treeMode === 'full') {
      renderFolderTree();
      treeCard.scrollTop = prevTreeScroll;
    } else if (treeMode === 'highlight') {
      updateTreeActiveHighlight();
    }

    const qLower = searchQuery.trim().toLowerCase();
    const visibleEntries = getVisibleEntriesForCurrentSelection(vaultState);

    countSpan.textContent = qLower
      ? `匹配 ${visibleEntries.length} / ${vaultState.entries.length} 个`
      : `共 ${vaultState.entries.length} 个账号`;

    const inRecycleBin = selectedGroupUuid === RECYCLE_BIN_ID;
    const curGrp = (selectedGroupUuid === 'all' || inRecycleBin)
      ? null
      : (vaultState.groups || []).find(g => g.uuid === selectedGroupUuid);
    folderNameSpan.textContent = inRecycleBin ? '回收站' : (curGrp ? curGrp.path : '全部账号');
    folderCountPill.textContent = String(visibleEntries.length);
    if (thNote) thNote.textContent = inRecycleBin ? '删除时间 / 备注' : '备注';

    renderToolbarActions();

    const viewKey = `${selectedGroupUuid}|${qLower}`;
    const viewChanged = virt.lastViewKey !== viewKey;
    virt.lastViewKey = viewKey;
    const prevTableScroll = viewChanged ? 0 : tableWrap.scrollTop;
    if (viewChanged) tableWrap.scrollTop = 0;

    virt.entries = visibleEntries;
    virt.inRecycleBin = inRecycleBin;
    mountVirtualWindow({ force: true });

    if (!viewChanged && tableWrap.scrollTop !== prevTableScroll) {
      tableWrap.scrollTop = prevTableScroll;
      mountVirtualWindow();
    }
    syncCheckboxesAndActions(visibleEntries);
  }

  function ensureUnlockedShell(host) {
    if (unlockedDom && unlockedDom.wrapper.parentElement === host) {
      return unlockedDom;
    }
    clearUnlockedDom();

    const wrapper = el('div', '');
    wrapper.id = 'vault-unlocked-root';

    // Top Toolbar Card
    const topCard = el('div', 'card vault-topbar-card');
    const searchLandmark = document.createElement('search');
    searchLandmark.className = 'vault-toolbar';

    const sInput = configureIdentifierInput(el('input'), 'search', 'off');
    sInput.id = 'vault-search-input';
    sInput.value = searchQuery;
    sInput.placeholder = '搜索容器、账号、标题、备注…';
    sInput.setAttribute('aria-label', '搜索密码库');

    const scheduleSearchRender = () => {
      if (!unlockedDom) return;
      clearTimeout(unlockedDom.searchTimer);
      unlockedDom.searchTimer = setTimeout(() => {
        if (unlockedDom) unlockedDom.searchTimer = null;
        renderUnlockedSplit({ treeMode: 'none' });
      }, 120);
    };

    let isImeComposing = false;
    sInput.addEventListener('compositionstart', () => { isImeComposing = true; });
    sInput.addEventListener('compositionend', () => {
      isImeComposing = false;
      searchQuery = sInput.value;
      scheduleSearchRender();
    });
    sInput.addEventListener('input', () => {
      if (isImeComposing) return;
      searchQuery = sInput.value;
      scheduleSearchRender();
    });

    const countSpan = el('span', 'vault-count');
    const syncStatusSpan = el('span', 'muted small vault-sync-status');
    syncStatusSpan.hidden = true;
    const actSpan = el('span', 'acct-act-wrap');

    const fileBadge = el('span', 'mono vault-file-pill');
    const syncDot = el('span', 'vault-sync-dot');
    syncDot.setAttribute('aria-hidden', 'true');
    const fileNameSpan = el('span', '');
    fileBadge.append(syncDot, fileNameSpan);

    searchLandmark.append(sInput, countSpan, syncStatusSpan, el('span', 'grow'), actSpan);
    topCard.append(searchLandmark);

    const liveStatus = el('p', 'visually-hidden');
    liveStatus.id = 'vault-live-status';
    liveStatus.setAttribute('role', 'status');
    topCard.append(liveStatus);

    // Split View: Left Folder Tree + Right Pure Table
    const split = el('div', 'vault-split');

    const treeCard = el('aside', 'card vault-tree-card');
    treeCard.setAttribute('aria-label', 'KeePass 文件夹分组');
    const treeList = el('div', 'vault-tree-list');
    const addRootBtn = el('button', 'vt-tree-addroot', '＋ 新建分组');
    addRootBtn.type = 'button';
    addRootBtn.addEventListener('click', () => void createNewGroup(''));
    const alignBtn = el('button', 'vt-tree-addroot', '⇄ 对齐侧边栏分组');
    alignBtn.type = 'button';
    alignBtn.style.marginTop = '4px';
    alignBtn.addEventListener('click', () => openAlignGroupsDialog());
    treeCard.append(treeList, addRootBtn, alignBtn);

    const mainCard = el('div', 'card vault-main-card');
    const folderBar = el('div', 'vault-folder-bar');
    const folderTitle = el('div', 'vault-folder-title');
    const folderNameSpan = el('span', 'vault-folder-name', '全部账号');
    const folderCountPill = el('span', 'vault-folder-pill', '0');
    folderTitle.append(makeSvgFolder(), folderNameSpan, folderCountPill);
    const folderHint = el('span', 'vault-folder-hint', '按住账号行可直接拖入左侧任意文件夹 · 双击文件夹改名');
    folderBar.append(folderTitle, folderHint);

    const tableWrap = el('div', 'table-wrap vault-table-wrap');
    tableWrap.tabIndex = 0;
    tableWrap.setAttribute('role', 'region');
    tableWrap.setAttribute('aria-label', 'KeePass 账号列表');

    const tbl = el('table');
    tbl.id = 'vault-table';
    const thead = el('thead'), hr = el('tr');
    const allChk = el('input');
    allChk.type = 'checkbox';
    allChk.setAttribute('aria-label', '全选当前列表账号');
    const thChk = el('th', 'vt-col-chk');
    thChk.scope = 'col';
    thChk.append(allChk);

    const makeTh = (cls, txt) => {
      const th = el('th', cls, txt);
      th.scope = 'col';
      return th;
    };

    const thTotp = el('th', 'vt-col-totp');
    thTotp.scope = 'col';
    thTotp.title = '二步验证 (TOTP) · 已配置账号显示小钟表图标，点击即可复制 6 位验证码';
    const headClock = makeSvgTotpClock(false);
    headClock.classList.add('vt-totp-head-ico');
    thTotp.append(headClock, el('span', 'visually-hidden', '二步验证 (TOTP)'));

    const thNote = makeTh('vt-col-note', '备注');
    hr.append(
      thChk,
      thTotp,
      makeTh('vt-col-bind', '容器'),
      makeTh('vt-col-title', '标题'),
      makeTh('vt-col-user', '账号（点击复制）'),
      makeTh('vt-col-pass', '密码'),
      thNote,
      makeTh('vt-col-ops', '操作')
    );
    thead.append(hr);
    const tbody = el('tbody');
    tbl.append(thead, tbody);
    tableWrap.append(tbl);

    mainCard.append(folderBar, tableWrap);
    split.append(treeCard, mainCard);
    wrapper.append(topCard, split);

    allChk.addEventListener('change', () => {
      const rows = getVisibleEntriesForCurrentSelection(vaultState);
      if (allChk.checked) rows.forEach(r => selectedUuids.add(r.uuid));
      else rows.forEach(r => selectedUuids.delete(r.uuid));
      for (const r of tbody.querySelectorAll('tr.vt-entry-row')) {
        const rcb = r.querySelector('input[type="checkbox"]');
        if (rcb) rcb.checked = selectedUuids.has(r.dataset.entryUuid);
      }
      syncCheckboxesAndActions(rows);
    });

    unlockedDom = {
      wrapper,
      sInput,
      countSpan,
      syncStatusSpan,
      actSpan,
      fileBadge,
      syncDot,
      fileNameSpan,
      liveStatus,
      treeCard,
      treeList,
      folderNameSpan,
      folderCountPill,
      tableWrap,
      allChk,
      thNote,
      tbody,
      rowByUuid: new Map(),
      virt: {
        entries: [],
        inRecycleBin: false,
        startIdx: -1,
        endIdx: -1,
        topSpacer: null,
        botSpacer: null,
        rowCache: new Map(),
        lastViewKey: ''
      },
      searchTimer: null,
      lastToolbarSig: ''
    };

    tableWrap.addEventListener('scroll', () => {
      if (!unlockedDom || isDragging || isInlineEditing) return;
      mountVirtualWindow();
    }, { passive: true });

    dragAbortController = new AbortController();
    installSplitDragAndDrop(unlockedDom, dragAbortController.signal);
    host.replaceChildren(wrapper);
    return unlockedDom;
  }

  function renderVault(opts = null) {
    ensureGlobalVaultShortcuts();
    const host = $('vault-shell');
    if (!host) return;
    if (!vaultState) {
      clearUnlockedDom();
      host.replaceChildren(el('div', 'card', '正在读取密码库状态…'));
      return;
    }

    // 1. Unconfigured state
    if (!vaultState.configured) {
      clearUnlockedDom();
      const wrap = el('div', 'card vault-center-card');
      wrap.append(
        el('h2', '', 'KeePass 密码库（唯一主密码）'),
        el('p', 'muted small', '所有账号密码、二步验证动态码、全部 API 密钥（Gemini / 云网关 / 网盘）与容器一对一固定保存在标准 .kdbx 文件中，与桌面版 KeePass / KeePassXC 实时双向无损互通。')
      );
      const totalLegacy = (vaultState.legacyCount || 0) + (vaultState.legacyApiCount || 0);
      if (totalLegacy > 0 || vaultState.legacyVaultLocked) {
        wrap.append(el('p', 'small vault-legacy-tip', `检测到本地存有 ${vaultState.legacyCount || 0} 个账号与 ${vaultState.legacyApiCount || 0} 个 API 密钥，点击下方可一键合并为唯一 KeePass 密码库。`));
      }
      const actions = el('div', 'row wrap vault-center-actions');
      if (totalLegacy > 0 || vaultState.legacyVaultLocked) {
        actions.append(
          Tk.btn(`一键合并旧密码与 API (${totalLegacy || '已加密'})`, () => openAutoMigrationDialog(vaultState), 'primary'),
          Tk.btn('打开现有 .kdbx 文件', () => pickAndOpenExistingVault(vaultState))
        );
      } else {
        actions.append(
          Tk.btn('新建 .kdbx 密码库', () => openCreateVaultDialog(vaultState), 'primary'),
          Tk.btn('打开现有 .kdbx 文件', () => pickAndOpenExistingVault(vaultState))
        );
      }
      wrap.append(actions);
      host.replaceChildren(wrap);
      return;
    }

    // 2. Locked state
    if (!vaultState.unlocked) {
      clearUnlockedDom();
      const wrap = el('div', 'card vault-center-card');
      const form = el('form', 'vd-form');
      form.append(
        el('h2', '', '解锁 KeePass 密码库'),
        el('p', 'muted small mono vd-path-txt', vaultState.kdbxPath || vaultState.fileName || '本地密码库.kdbx')
      );
      const pw = configureIdentifierInput(el('input'), 'password', 'current-password');
      pw.placeholder = '输入主密码回车解锁';
      pw.required = true;
      form.append(makeField('vault-unlock-pw', 'KeePass 主密码', pw));

      const errEl = el('p', 'vd-err');
      errEl.setAttribute('aria-live', 'polite');
      form.append(errEl);

      const row = el('div', 'row wrap vault-center-actions');
      const unlockBtn = el('button', 'primary', '解锁');
      unlockBtn.type = 'submit';
      row.append(
        unlockBtn,
        Tk.btn('卸载密码库', () => void confirmAndUnloadVault(), 'danger')
      );
      form.append(row);

      pw.addEventListener('input', () => { errEl.textContent = ''; });
      form.addEventListener('submit', async e => {
        e.preventDefault();
        unlockBtn.disabled = true;
        unlockBtn.textContent = '解锁中…';
        try {
          const res = await kp('unlock', { password: pw.value });
          applyVaultState(res, { resetRev: true });
          toast('密码库已解锁');
          renderVault();
          if (focusBindContainerId) {
            const cid = focusBindContainerId;
            focusBindContainerId = '';
            void openEntryDialog(null, cid);
          }
        } catch (err) {
          errEl.textContent = err.message || String(err);
          unlockBtn.disabled = false;
          unlockBtn.textContent = '解锁';
          pw.select();
        }
      });

      wrap.append(form);
      host.replaceChildren(wrap);
      setTimeout(() => pw.focus(), 30);
      return;
    }

    // 3. Unlocked state (persistent shell so #vault-search-input NEVER loses focus or IME state)
    const validSet = new Set(vaultState.entries.map(e => e.uuid));
    for (const u of [...selectedUuids]) if (!validSet.has(u)) selectedUuids.delete(u);

    ensureUnlockedShell(host);
    if (!isInlineEditing && !isDragging) {
      renderUnlockedSplit(opts);
    } else {
      pendingRenderAfterBusy = true;
    }

    if (focusBindContainerId) {
      const cid = focusBindContainerId;
      focusBindContainerId = '';
      void openEntryDialog(null, cid);
    }
  }

  async function loadAndRenderVault() {
    try {
      applyVaultState(await kp('state'));
      renderVault();
    } catch (e) {
      toast('读取密码库失败：' + (e.message || e), true);
    }
  }

  // ---- Unified Single-Password Gate & Startup Auto-Migration / Unlock ----
  Tk.ensureVaultUnlocked = async () => {
    try {
      applyVaultState(await kp('state'));
    } catch (e) {
      toast('读取密码库失败：' + (e.message || e), true);
      return false;
    }
    if (vaultState?.unlocked) return true;
    return new Promise(resolve => {
      if (!vaultState?.configured) {
        if ((vaultState?.legacyCount || 0) > 0 || (vaultState?.legacyApiCount || 0) > 0 || vaultState?.legacyVaultLocked) {
          openAutoMigrationDialog(vaultState, ok => resolve(Boolean(ok)));
        } else {
          openCreateVaultDialog(vaultState, ok => resolve(Boolean(ok)));
        }
      } else {
        openQuickUnlockModal(vaultState, ok => resolve(Boolean(ok)));
      }
    });
  };

  async function checkStartupAutoMigration() {
    if (checkedStartupMigration) return;
    checkedStartupMigration = true;
    try {
      const st = await kp('state');
      applyVaultState(st);
      const dlg = $('vault-dialog');
      if (dlg?.open || document.querySelector('.ask-mask')) return;
      if (!st.configured && ((st.legacyCount || 0) > 0 || (st.legacyApiCount || 0) > 0 || st.legacyVaultLocked)) {
        try { if (sessionStorage.getItem('bam_v161_mig_dismissed') === '1') return; } catch (_) {}
        openAutoMigrationDialog(st);
      } else if (st.configured && !st.unlocked && Tk.tab !== 'vault') {
        try { if (sessionStorage.getItem('bam_v161_unlock_dismissed') === '1') return; } catch (_) {}
        openQuickUnlockModal(st);
      }
    } catch (_) {}
  }

  Tk.renderVault = loadAndRenderVault;
  Tk.openVaultForContainer = containerId => {
    focusBindContainerId = containerId || '';
    Tk.showTab('vault');
  };
  Tk.openVaultImportFromPool = async () => {
    if (!(await Tk.ensureVaultUnlocked())) return;
    Tk.showTab('vault');
    openBatchImportDialog();
  };

  let lastFocusCheckAt = 0;
  function checkExternalDiskOnFocus() {
    if (Tk.tab !== 'vault' || !vaultState?.unlocked || document.hidden) return;
    const now = Date.now();
    if (now - lastFocusCheckAt < 5000) return;
    lastFocusCheckAt = now;
    void kp('checkExternalChange').then(res => {
      if (res && res.changed && Tk.tab === 'vault') {
        applyVaultState(res);
        renderVault();
      }
    }).catch(() => {});
  }
  window.addEventListener('focus', checkExternalDiskOnFocus);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkExternalDiskOnFocus();
  });

  browser.runtime.onMessage.addListener((m, sender) => {
    if (sender && sender.tab) return;
    if (m?.event === 'bam.keepass.changed') {
      const rev = typeof m.rev === 'number' ? m.rev : (lastAppliedVaultRev + 1);
      if (rev <= lastAppliedVaultRev) return;
      if (pendingBgOps > 0) {
        if (rev > deferredChangedRev) deferredChangedRev = rev;
        return;
      }
      if (Tk.tab === 'vault') {
        scheduleChangedReload();
      }
    }
    if (m?.event === 'bam.switchTab' && m.tab) {
      if (m.containerId) focusBindContainerId = m.containerId;
      Tk.showTab(m.tab);
    }
  });

  browser.storage.local.get('bam_pending_tab').then(res => {
    const p = res?.bam_pending_tab;
    if (p && p.tab && Date.now() - (p.at || 0) < 15000) {
      browser.storage.local.remove('bam_pending_tab').catch(() => {});
      if (p.containerId) focusBindContainerId = p.containerId;
      setTimeout(() => Tk.showTab(p.tab), 80);
    }
  }).catch(() => {});

  setTimeout(() => { void checkStartupAutoMigration(); }, 420);
})();
