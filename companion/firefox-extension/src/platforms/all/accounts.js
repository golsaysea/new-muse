/* 账号池模块 · 全部容器（跨平台统一总览：筛选/批量关联移出平台/Google与第三方邮箱切换/行内平台管理） */
(() => {
  'use strict';
  const { $, el, X, toast } = Tk;

  const DEFAULT_PLAT_ORDER = [
    'flow', 'flow_paid', 'vids', 'dreamina', 'muses',
    'heygen', 'runninghub', 'colab', 'dola', 'higgsfield', 'gpt'
  ];

  const DEFAULT_PLAT_META = {
    flow: { label: 'Flow', googleOnly: true },
    flow_paid: { label: 'Flow 付费', googleOnly: true },
    vids: { label: 'Vids', googleOnly: true },
    dreamina: { label: 'Dreamina', googleOnly: false },
    muses: { label: 'Muse', googleOnly: false },
    heygen: { label: 'HeyGen', googleOnly: false },
    runninghub: { label: 'RunningHub', googleOnly: false },
    colab: { label: 'Colab', googleOnly: true },
    dola: { label: 'Dola', googleOnly: false },
    higgsfield: { label: 'Higgsfield', googleOnly: false },
    gpt: { label: 'ChatGPT', googleOnly: false }
  };

  const THIRD_PARTY_DOMAINS = new Set([
    'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
    'icloud.com', 'me.com', 'mac.com',
    'yahoo.com', 'yahoo.co.jp', 'ymail.com',
    'proton.me', 'protonmail.com', 'pm.me',
    'qq.com', 'foxmail.com', '163.com', '126.com', 'yeah.net',
    'sina.com', 'sohu.com', 'yandex.com', 'yandex.ru', 'mail.ru',
    'gmx.com', 'zoho.com', 'aol.com', 'fastmail.com'
  ]);

  const PLAT_ICON_SRC = {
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

  const PLAT_MONO = {
    dola: 'Do',
    higgsfield: 'HF'
  };

  const NON_POOL_PLATS = new Set(['all', 'gemini', 'elevenlabs', 'nanobanana', 'muses_image', 'muse_image', 'muse']);

  let typeFilter = 'all';
  let groupFilter = 'all';
  let latestBatchSelected = [];
  let creating = false;
  let mutating = false;
  const selectedIds = new Set();
  const rowCache = new Map();
  let activePop = null; // { kind, key, popEl, anchorEl, cleanup }

  function injectCss() {
    if ($('all-acct-css')) return;
    const st = el('style');
    st.id = 'all-acct-css';
    st.textContent = `
      #account-table[data-kind="all"] tbody tr{height:40px}
      #account-table[data-kind="all"] tbody td{height:40px;padding-top:0;padding-bottom:0;vertical-align:middle;white-space:nowrap;overflow:hidden}
      #account-table[data-kind="all"] th:first-child,#account-table[data-kind="all"] td:first-child{padding-left:6px;padding-right:4px}
      #account-table[data-kind="all"] th:first-child .th-chk-wrap{gap:4px}
      #account-table[data-kind="all"] th:last-child,#account-table[data-kind="all"] td.acct-ops-cell{padding-left:4px;padding-right:8px}
      .all-nm-wrap{display:flex;align-items:center;gap:6px;min-width:0}
      .all-nm-wrap>.nm-box{flex:1 1 auto;min-width:0}
      .all-nm-wrap>:not(.nm-box){flex:none}
      .all-grp-sel{width:auto!important;min-width:96px;max-width:160px;height:26px;min-height:26px;padding:1px 8px;font-size:12px;margin-left:4px;flex:none}
      .all-pop-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:2px 4px 6px;border-bottom:1px solid var(--line);margin-bottom:2px;font-size:12px;font-weight:600;color:var(--text)}
      .all-pop-sub{font-size:11px;font-weight:500;color:var(--muted)}
      .all-pop-list{display:flex;flex-direction:column;gap:2px;max-height:280px;overflow-y:auto}
      .all-pop-row{display:flex;align-items:center;gap:7px;width:100%;padding:5px 8px;border-radius:6px;font-size:12.5px;color:var(--text);cursor:pointer;user-select:none;text-align:left;border:0;background:transparent}
      .all-pop-row:hover:not(.disabled):not(:disabled){background:var(--soft2)}
      .all-pop-row.disabled,.all-pop-row:disabled{opacity:.48;cursor:not-allowed}
      .all-pop-row input[type=checkbox]{margin:0;flex:none;cursor:pointer}
      .all-pop-row.disabled input[type=checkbox]{cursor:not-allowed}
      .all-pop-ico{position:relative;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;flex:none;border-radius:4px}
      .all-pop-ico img{width:16px;height:16px;display:block;object-fit:contain;border-radius:3px}
      .all-pop-ico.is-paid::after{content:'';position:absolute;top:0;right:0;width:5px;height:5px;border-radius:50%;background:#f59e0b;box-shadow:0 0 0 1px var(--card)}
      .all-pop-lbl{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .all-pop-tag{font-size:11px;color:var(--muted);flex:none}
      .all-pop-foot{display:flex;align-items:center;justify-content:flex-end;gap:6px;padding-top:6px;margin-top:4px;border-top:1px solid var(--line)}
      .all-pop-foot button{padding:2px 8px;font-size:11.5px;min-height:24px}
      .all-plat-td{white-space:nowrap;overflow:hidden;vertical-align:middle}
      .acct-batch-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
      .acct-batch-bar .all-batch-cnt{font-size:12px;font-weight:600;color:var(--accent-fg,var(--accent));padding:0 4px;white-space:nowrap}
      .acct-type-pill{display:inline-flex;align-items:center;justify-content:center;gap:3px;flex:none;padding:1px 6px;border-radius:999px;font-size:10.5px;font-weight:500;line-height:1.35;border:1px solid var(--line);background:var(--soft2);color:var(--muted);white-space:nowrap;cursor:pointer;min-height:0}
      .acct-type-pill.google{background:color-mix(in srgb,var(--accent) 8%,transparent);border-color:color-mix(in srgb,var(--accent) 22%,transparent);color:var(--accent-fg,var(--accent))}
      .acct-type-pill.email{background:var(--soft2);border-color:var(--line);color:var(--muted)}
      .acct-type-pill:hover:not(:disabled){border-color:var(--accent);filter:brightness(.97)}
      .acct-plat-icons{display:inline-flex;flex-wrap:nowrap;align-items:center;gap:4px;max-width:100%;overflow:hidden;vertical-align:middle}
      .acct-plat-ico-btn{position:relative;display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;min-width:22px;min-height:22px;padding:0;border-radius:6px;border:1px solid var(--line);background:var(--soft);cursor:pointer;flex:none;transition:border-color .12s ease,background-color .12s ease}
      .acct-plat-ico-btn:hover{border-color:var(--accent);background:var(--accent-soft)}
      .acct-plat-ico-btn img{width:16px;height:16px;display:block;object-fit:contain;border-radius:3px}
      .acct-plat-ico-btn.is-paid::after{content:'';position:absolute;top:1px;right:1px;width:5px;height:5px;border-radius:50%;background:#f59e0b;box-shadow:0 0 0 1px var(--card)}
      .acct-plat-mono{font-size:10px;font-weight:700;line-height:1;letter-spacing:-.02em;color:var(--text);user-select:none}
      .acct-plat-more{display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:22px;min-height:22px;padding:0 5px;border-radius:6px;border:1px solid var(--line);background:var(--soft2);color:var(--muted);font-size:11px;font-weight:600;line-height:1;cursor:pointer;flex:none}
      .acct-plat-more:hover{border-color:var(--accent);color:var(--accent-fg,var(--accent));background:var(--accent-soft)}
      .acct-plat-add{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;min-width:22px;min-height:22px;padding:0;border-radius:6px;font-size:13px;font-weight:600;line-height:1;background:var(--soft);border:1px dashed var(--line2);color:var(--muted);cursor:pointer;flex:none}
      .acct-plat-add:hover{border-color:var(--accent);color:var(--accent-fg,var(--accent));background:var(--accent-soft)}
      .acct-plat-pop{position:fixed;z-index:1100;min-width:228px;max-width:290px;max-height:none;padding:8px;background:var(--card);color:var(--text);border:1px solid var(--line2);border-radius:10px;box-shadow:var(--shadow);overflow:hidden}
    `;
    document.head.prepend(st);
  }

  function canonicalPlat(id) {
    const raw = String(id || '').trim().toLowerCase();
    if (!raw) return '';
    if (raw === 'muse' || raw === 'muses_image' || raw === 'muse_image') return 'muses';
    if (raw === 'nanobanana') return 'flow';
    if (raw === 'flow-paid' || raw === 'flowpaid') return 'flow_paid';
    return raw;
  }

  function isPlatEnabled(pid) {
    const f = globalThis.BAM_FEATURES;
    if (!f) return true;
    if (pid === 'dola') return f.dola !== false;
    if (pid === 'higgsfield') return f.higgsfield !== false;
    if (pid === 'dreamina') return f.dreamina !== false;
    if (pid === 'runninghub') return f.runninghub !== false || f.runninghubAccounts === true;
    return true;
  }

  function getPlatMetaMap(S) {
    const out = {};
    for (const [k, v] of Object.entries(DEFAULT_PLAT_META)) out[k] = { ...v };
    if (S && S.PLAT_META && typeof S.PLAT_META === 'object') {
      for (const [k, v] of Object.entries(S.PLAT_META)) {
        if (!v || typeof v !== 'object') continue;
        out[k] = { ...(out[k] || {}), ...v };
      }
    }
    return out;
  }

  function getSelectablePlatforms(S) {
    const meta = getPlatMetaMap(S);
    const seen = new Set();
    const list = [];
    for (const pid of [...DEFAULT_PLAT_ORDER, ...Object.keys(meta)]) {
      if (seen.has(pid) || NON_POOL_PLATS.has(pid) || !meta[pid]) continue;
      seen.add(pid);
      if (!isPlatEnabled(pid)) continue;
      list.push({
        id: pid,
        label: String(meta[pid].label || pid),
        googleOnly: Boolean(meta[pid].googleOnly)
      });
    }
    return list;
  }

  function inferAuthTypeFromEmail(email) {
    const s = String(email || '').trim().toLowerCase();
    const at = s.lastIndexOf('@');
    if (at < 0) return 'unknown';
    const domain = s.slice(at + 1);
    if (!domain) return 'unknown';
    if (domain === 'gmail.com' || domain === 'googlemail.com') return 'google';
    if (THIRD_PARTY_DOMAINS.has(domain)) return 'third_party_email';
    return 'unknown';
  }

  function resolveEffectiveAuthType(c) {
    const eff = String(c?.effectiveAuthType || '').trim().toLowerCase();
    if (eff === 'google') return 'google';
    if (eff === 'third_party_email' || eff === 'email') return 'third_party_email';
    const explicit = String(c?.authType || '').trim().toLowerCase();
    if (explicit === 'google') return 'google';
    if (explicit === 'third_party_email' || explicit === 'email') return 'third_party_email';
    if (c?.hasGoogleCookie) return 'google';
    return inferAuthTypeFromEmail(c?.email) === 'google' ? 'google' : 'third_party_email';
  }

  function isGoogleAccount(c) {
    return c?.effectiveAuthType === 'google';
  }

  function normalizePlatforms(raw) {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    for (const p of raw) {
      const pid = canonicalPlat(p);
      if (!pid || pid === 'all' || seen.has(pid)) continue;
      seen.add(pid);
      out.push(pid);
    }
    return out;
  }

  function getSidebarGroups(containers) {
    const list = [];
    const seen = new Set();
    const rawGroups = Array.isArray(Tk.data?.sidebarGroups) ? Tk.data.sidebarGroups : [];
    for (const g of rawGroups) {
      if (!g || !g.id || seen.has(g.id)) continue;
      seen.add(g.id);
      list.push({ id: String(g.id), name: String(g.name || g.id) });
    }
    for (const c of containers) {
      if (!c.groupId || seen.has(c.groupId)) continue;
      seen.add(c.groupId);
      list.push({ id: c.groupId, name: c.groupName || (c.groupId === '_ungrouped' ? '未分组' : c.groupId) });
    }
    return list;
  }

  function readAllContainers() {
    const d = Tk.data || {};
    const flowAccts = d.accounts && typeof d.accounts === 'object' ? d.accounts : {};
    const rawList = Array.isArray(d.allContainers)
      ? d.allContainers
      : Object.values(flowAccts);
    const groupMap = new Map();
    if (Array.isArray(d.sidebarGroups)) {
      for (const g of d.sidebarGroups) {
        if (g && g.id) groupMap.set(String(g.id), String(g.name || g.id));
      }
    }
    const out = [];
    const seen = new Set();
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const id = String(item.id || item.cookieStoreId || '').trim();
      if (!id || seen.has(id) || item.recycled === true) continue;
      seen.add(id);
      const base = flowAccts[id] || {};
      const email = String(item.email || base.email || '').trim();
      const groupId = String(item.groupId || base.groupId || '_ungrouped').trim() || '_ungrouped';
      const groupName = String(
        item.groupName || base.groupName || groupMap.get(groupId) || (groupId === '_ungrouped' ? '未分组' : groupId)
      ).trim();
      const authType = String(item.authType || base.authType || 'auto').trim() || 'auto';
      const rawEff = (item.effectiveAuthType && item.effectiveAuthType !== 'unknown')
        ? item.effectiveAuthType
        : (base.effectiveAuthType && base.effectiveAuthType !== 'unknown' ? base.effectiveAuthType : '');
      const effectiveAuthType = resolveEffectiveAuthType({
        effectiveAuthType: rawEff,
        authType,
        email,
        hasGoogleCookie: Boolean(item.hasGoogleCookie || base.hasGoogleCookie)
      });
      const platforms = normalizePlatforms(item.platforms ?? base.platforms);
      out.push({
        id,
        containerNo: item.containerNo || base.containerNo || '',
        createdAt: Number(item.createdAt || base.createdAt) || 0,
        name: String(item.name || item.label || base.name || id),
        email,
        groupId,
        groupName,
        authType,
        effectiveAuthType,
        platforms,
        busy: Boolean(item.busy || base.busy),
        running: Boolean(item.running || base.running)
      });
    }
    return Tk.acctShared?.sortNewestFirst ? Tk.acctShared.sortNewestFirst(out) : out;
  }

  function countVal(val, fallback = 0) {
    if (Array.isArray(val)) return val.length;
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  }

  function closeActivePopover() {
    if (!activePop) return;
    const cur = activePop;
    activePop = null;
    try { cur.cleanup?.(); } catch (_) {}
    try { cur.popEl?.remove(); } catch (_) {}
  }

  if (typeof Tk.onClosePopovers === 'function') {
    Tk.onClosePopovers(closeActivePopover);
  }

  function positionPopover(popEl, anchorEl) {
    document.body.append(popEl);
    const rect = anchorEl.getBoundingClientRect();
    const pw = Math.max(220, popEl.offsetWidth || 236);
    const ph = Math.min(340, popEl.scrollHeight || popEl.offsetHeight || 260);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - pw - 8));
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    const top = (spaceBelow >= ph || spaceBelow >= rect.top)
      ? Math.min(rect.bottom + 4, window.innerHeight - ph - 8)
      : Math.max(8, rect.top - ph - 4);
    popEl.style.position = 'fixed';
    popEl.style.left = `${Math.round(left)}px`;
    popEl.style.top = `${Math.round(top)}px`;
    popEl.style.zIndex = '900';
  }

  function openPopover({ kind, key, anchorEl, build }) {
    if (activePop && activePop.kind === kind && activePop.key === key) {
      closeActivePopover();
      return;
    }
    closeActivePopover();
    const popEl = el('div', 'acct-plat-pop');
    popEl.setAttribute('role', 'dialog');
    popEl.dataset.popKind = kind;
    popEl.dataset.popKey = String(key || '');
    build(popEl);
    positionPopover(popEl, anchorEl);

    const tableWrap = $('account-table')?.closest?.('.table-wrap');
    const onPointerDown = e => {
      const target = e.target;
      if (popEl.contains(target)) return;
      if (anchorEl.isConnected && anchorEl.contains(target)) return;
      const rowTrigger = target?.closest?.('[data-pop-cid]');
      if (kind === 'row-plats' && rowTrigger && rowTrigger.dataset.popCid === String(key)) return;
      closeActivePopover();
    };
    const onKeyDown = e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeActivePopover();
      }
    };
    const onResize = () => closeActivePopover();
    const onWrapScroll = e => {
      if (tableWrap && e.target === tableWrap) closeActivePopover();
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);
    if (tableWrap) tableWrap.addEventListener('scroll', onWrapScroll, { passive: true });

    activePop = {
      kind,
      key,
      popEl,
      anchorEl,
      cleanup: () => {
        document.removeEventListener('pointerdown', onPointerDown, true);
        document.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('resize', onResize);
        if (tableWrap) tableWrap.removeEventListener('scroll', onWrapScroll);
      }
    };
  }

  function appendPlatGlyph(container, pid, label) {
    const src = PLAT_ICON_SRC[pid];
    if (src) {
      const img = el('img');
      img.src = src;
      img.alt = '';
      img.draggable = false;
      container.append(img);
    } else {
      const mono = PLAT_MONO[pid] || String(label || pid).slice(0, 2);
      container.append(el('span', 'acct-plat-mono', mono));
    }
  }

  function buildPopPlatIcon(pid, label) {
    const ico = el('span', 'all-pop-ico' + (pid === 'flow_paid' ? ' is-paid' : ''));
    ico.setAttribute('aria-hidden', 'true');
    appendPlatGlyph(ico, pid, label);
    return ico;
  }

  function buildTypeBadge(acct) {
    const isGoogle = isGoogleAccount(acct);
    const label = isGoogle ? 'Google' : '第三方';
    const cls = isGoogle ? 'google' : 'email';
    const btn = el('button', `acct-type-pill ${cls}`, label);
    btn.type = 'button';
    btn.title = isGoogle
      ? 'Google 账号（支持全平台）· 点击切换为第三方'
      : '第三方账号（非 Google 专属平台）· 点击切换为 Google';
    btn.setAttribute('aria-label', `${label}，点击切换账号类型`);
    btn.onclick = ev => {
      ev.stopPropagation();
      const next = isGoogle ? 'third_party_email' : 'google';
      void setAuthTypeForIds([acct.id], next);
    };
    return btn;
  }

  function patchAuthTypeLocal(ids, authType) {
    const idSet = new Set(ids);
    const patches = [];
    if (Array.isArray(Tk.data?.allContainers)) {
      for (const c of Tk.data.allContainers) {
        if (c && idSet.has(c.id)) {
          const prevA = c.authType;
          const prevE = c.effectiveAuthType;
          c.authType = authType;
          c.effectiveAuthType = authType;
          patches.push(() => { c.authType = prevA; c.effectiveAuthType = prevE; });
        }
      }
    }
    if (Tk.data?.accounts) {
      for (const id of ids) {
        const a = Tk.data.accounts[id];
        if (a && typeof a === 'object') {
          const prevA = a.authType;
          const prevE = a.effectiveAuthType;
          a.authType = authType;
          a.effectiveAuthType = authType;
          patches.push(() => { a.authType = prevA; a.effectiveAuthType = prevE; });
        }
      }
    }
    for (const id of ids) rowCache.delete(id);
    return () => {
      for (let i = patches.length - 1; i >= 0; i--) patches[i]();
      for (const id of ids) rowCache.delete(id);
    };
  }

  function patchSetPlatformsLocal(id, nextPlats) {
    const patches = [];
    if (Array.isArray(Tk.data?.allContainers)) {
      for (const c of Tk.data.allContainers) {
        if (c && c.id === id) {
          const prev = Array.isArray(c.platforms) ? [...c.platforms] : c.platforms;
          c.platforms = [...nextPlats];
          patches.push(() => { c.platforms = prev; });
        }
      }
    }
    const a = Tk.data?.accounts?.[id];
    if (a && typeof a === 'object') {
      const prev = Array.isArray(a.platforms) ? [...a.platforms] : a.platforms;
      a.platforms = [...nextPlats];
      patches.push(() => { a.platforms = prev; });
    }
    rowCache.delete(id);
    return () => {
      for (let i = patches.length - 1; i >= 0; i--) patches[i]();
      rowCache.delete(id);
    };
  }

  async function setAuthTypeForIds(ids, authType) {
    if (!ids.length || mutating) return;
    mutating = true;
    const rollback = patchAuthTypeLocal(ids, authType);
    if (activePop && activePop.kind === 'row-plats' && ids.includes(activePop.key)) {
      closeActivePopover();
    }
    const label = authType === 'google' ? 'Google' : '第三方';
    toast(ids.length === 1 ? `已设为 ${label}` : `已将 ${ids.length} 个容器设为 ${label}`);
    Tk.acctShared?.render?.();
    try {
      await Tk.engine('account.setAuthType', { ids, authType });
    } catch (e) {
      rollback();
      Tk.acctShared?.render?.();
      toast('设置账号类型失败：' + (e.message || String(e)), true);
    } finally {
      mutating = false;
    }
  }

  async function linkPlatformIds(ids, platformId, platLabel, thirdPartySkippedHint = 0) {
    if (!ids.length || mutating) return;
    mutating = true;
    const S = Tk.acctShared;
    const meta = getPlatMetaMap(S)[canonicalPlat(platformId)];
    const allMap = new Map(readAllContainers().map(c => [c.id, c]));
    const optIds = meta?.googleOnly ? ids.filter(id => isGoogleAccount(allMap.get(id))) : ids;
    const rollback = S?.patchContainerPlatforms ? S.patchContainerPlatforms(optIds, platformId, true) : (() => {});
    const optSkip = ids.length - optIds.length;
    if (optSkip > 0) {
      toast(`已关联 ${optIds.length} 个容器到 ${platLabel}，跳过 ${optSkip} 个第三方账号（需 Google 账号）`, optIds.length === 0);
    } else {
      toast(`已将 ${optIds.length} 个容器关联到 ${platLabel}`);
    }
    S?.render?.();
    try {
      await Tk.engine('account.linkPlatform', { ids, platformId });
    } catch (e) {
      rollback();
      S?.render?.();
      toast('关联平台失败：' + (e.message || String(e)), true);
    } finally {
      mutating = false;
    }
  }

  async function unlinkPlatformIds(ids, platformId, platLabel) {
    if (!ids.length || mutating) return;
    mutating = true;
    const S = Tk.acctShared;
    const rollback = S?.patchContainerPlatforms ? S.patchContainerPlatforms(ids, platformId, false) : (() => {});
    toast(`已将 ${ids.length} 个容器移出 ${platLabel}（容器与其他平台数据保留）`);
    S?.render?.();
    try {
      await Tk.engine('account.unlinkPlatform', { ids, platformId });
    } catch (e) {
      rollback();
      S?.render?.();
      toast('移出平台失败：' + (e.message || String(e)), true);
    } finally {
      mutating = false;
    }
  }

  async function createContainer() {
    if (creating) return;
    creating = true;
    try {
      const snap = await Tk.engine('snapshot');
      const groups = Array.isArray(snap?.groups) ? snap.groups : [];
      const targetGroup = (groupFilter !== 'all' && groups.some(g => g.id === groupFilter))
        ? groups.find(g => g.id === groupFilter)
        : (groups.find(g => g.id === '_ungrouped') || groups[0]);
      const groupId = targetGroup ? targetGroup.id : '_ungrouped';
      const res = await Tk.engine('account.batchCreate', { groupId, count: 1, prefix: '账号' });
      const newId = res?.ids?.[0];
      if (typeFilter !== 'all') typeFilter = 'all';
      await Tk.refresh();
      const createdName = newId && (Tk.data?.allContainers?.find(c => c.id === newId)?.name || Tk.data?.accounts?.[newId]?.name);
      const grpLabel = targetGroup?.name || '未分组';
      toast(createdName ? `已在「${grpLabel}」新建容器「${createdName}」` : `已在「${grpLabel}」新建容器`);
    } catch (e) {
      toast('新建容器失败：' + (e.message || String(e)), true);
    } finally {
      creating = false;
      Tk.acctShared?.render?.();
    }
  }

  async function openContainer(acct) {
    try {
      if (!acct.running) {
        await Tk.engine('account.start', { id: acct.id });
      }
      await Tk.engine('account.view', { id: acct.id });
      await Tk.refresh();
    } catch (e) {
      toast('打开容器失败：' + (e.message || String(e)), true);
    }
  }

  function openRowPlatPopover(anchorEl, acct, S) {
    const platforms = getSelectablePlatforms(S);
    const currentSet = new Set(acct.platforms);
    const isGoogle = isGoogleAccount(acct);
    const isThirdParty = !isGoogle;

    openPopover({
      kind: 'row-plats',
      key: acct.id,
      anchorEl,
      build: popEl => {
        const hd = el('div', 'all-pop-hd');
        hd.append(
          el('span', '', `关联平台 · ${acct.name}`),
          el('span', 'all-pop-sub', isGoogle ? 'Google' : '第三方')
        );
        const listEl = el('div', 'all-pop-list');
        const cbMap = new Map();

        for (const p of platforms) {
          const blocked = p.googleOnly && isThirdParty;
          const row = el('label', 'all-pop-row' + (blocked ? ' disabled' : ''));
          const cb = el('input');
          cb.type = 'checkbox';
          cb.checked = currentSet.has(p.id);
          cb.disabled = blocked;
          if (blocked) {
            row.title = '需 Google 账号';
            cb.title = '需 Google 账号';
          }
          cb.onchange = async () => {
            if (blocked) return;
            const want = cb.checked;
            if (want) currentSet.add(p.id);
            else currentSet.delete(p.id);
            const rollback = S?.patchContainerPlatforms
              ? S.patchContainerPlatforms([acct.id], p.id, want)
              : (() => {});
            rowCache.delete(acct.id);
            toast(want ? `已将「${acct.name}」关联到 ${p.label}` : `已将「${acct.name}」移出 ${p.label}`);
            S?.render?.();
            try {
              if (want) {
                const res = await Tk.engine('account.linkPlatform', { ids: [acct.id], platformId: p.id });
                const linkedN = countVal(res?.linked, 1);
                const skippedN = countVal(res?.skipped, 0);
                if (skippedN > 0 && linkedN === 0) {
                  rollback();
                  cb.checked = false;
                  currentSet.delete(p.id);
                  S?.render?.();
                  toast(`「${acct.name}」为第三方账号，无法关联 ${p.label}（需 Google 账号）`, true);
                }
              } else {
                await Tk.engine('account.unlinkPlatform', { ids: [acct.id], platformId: p.id });
              }
            } catch (e) {
              rollback();
              cb.checked = !want;
              if (want) currentSet.delete(p.id);
              else currentSet.add(p.id);
              S?.render?.();
              toast('更新平台关联失败：' + (e.message || String(e)), true);
            }
          };
          cbMap.set(p.id, { cb, blocked });
          row.append(cb, buildPopPlatIcon(p.id, p.label), el('span', 'all-pop-lbl', p.label));
          if (p.googleOnly) {
            row.append(el('span', 'all-pop-tag', blocked ? '需 Google' : 'Google'));
          }
          listEl.append(row);
        }

        const foot = el('div', 'all-pop-foot');
        const applySetPlatforms = async nextPlats => {
          const prevSet = new Set(currentSet);
          const rollback = patchSetPlatformsLocal(acct.id, nextPlats);
          currentSet.clear();
          for (const pid of nextPlats) currentSet.add(pid);
          for (const [pid, entry] of cbMap.entries()) {
            entry.cb.checked = currentSet.has(pid);
          }
          toast(nextPlats.length ? `已更新「${acct.name}」为 ${nextPlats.length} 个平台` : `已清空「${acct.name}」的平台关联`);
          S?.render?.();
          try {
            await Tk.engine('account.setPlatforms', { id: acct.id, ids: [acct.id], platforms: nextPlats });
          } catch (e) {
            rollback();
            currentSet.clear();
            for (const pid of prevSet) currentSet.add(pid);
            for (const [pid, entry] of cbMap.entries()) {
              entry.cb.checked = currentSet.has(pid);
            }
            S?.render?.();
            toast('更新平台失败：' + (e.message || String(e)), true);
          }
        };

        const compatibleIds = platforms.filter(p => !(p.googleOnly && isThirdParty)).map(p => p.id);
        foot.append(
          Tk.btn('全选兼容', () => applySetPlatforms(compatibleIds), 'sm', '关联全部符合当前账号类型的平台'),
          Tk.btn('清空', () => applySetPlatforms([]), 'sm', '清空该容器的所有平台关联'),
          el('span', 'grow'),
          Tk.btn('完成', closeActivePopover, 'primary sm')
        );
        popEl.append(hd, listEl, foot);
      }
    });
  }

  function openBatchLinkPopover(anchorEl, selectedList, S) {
    const platforms = getSelectablePlatforms(S);
    const ids = selectedList.map(a => a.id);
    const thirdPartyCount = selectedList.filter(a => !isGoogleAccount(a)).length;

    openPopover({
      kind: 'batch-link',
      key: ids.join(','),
      anchorEl,
      build: popEl => {
        const hd = el('div', 'all-pop-hd');
        hd.append(
          el('span', '', `批量关联平台（已选 ${selectedList.length} 个）`)
        );
        const listEl = el('div', 'all-pop-list');
        for (const p of platforms) {
          const skipCount = p.googleOnly ? thirdPartyCount : 0;
          const eligibleCount = selectedList.length - skipCount;
          const btn = el('button', 'all-pop-row');
          btn.type = 'button';
          btn.append(buildPopPlatIcon(p.id, p.label), el('span', 'all-pop-lbl', p.label));
          if (p.googleOnly && skipCount > 0) {
            btn.append(el('span', 'all-pop-tag', eligibleCount > 0 ? `跳过 ${skipCount} 第三方` : '需 Google 账号'));
            btn.title = eligibleCount > 0
              ? `将自动跳过 ${skipCount} 个第三方账号，仅关联 ${eligibleCount} 个可用容器`
              : '所选均为第三方账号，Google 专属平台将自动跳过';
          } else if (p.googleOnly) {
            btn.append(el('span', 'all-pop-tag', '仅 Google'));
          }
          btn.onclick = async () => {
            closeActivePopover();
            await linkPlatformIds(ids, p.id, p.label, skipCount);
          };
          listEl.append(btn);
        }
        popEl.append(hd, listEl);
      }
    });
  }

  function openBatchUnlinkPopover(anchorEl, selectedList, S) {
    const platforms = getSelectablePlatforms(S);
    const counts = new Map();
    for (const a of selectedList) {
      for (const pid of a.platforms) {
        counts.set(pid, (counts.get(pid) || 0) + 1);
      }
    }
    const metaMap = getPlatMetaMap(S);
    const linkedPlats = [];
    for (const p of platforms) {
      const n = counts.get(p.id) || 0;
      if (n > 0) linkedPlats.push({ id: p.id, label: p.label, count: n });
    }
    for (const [pid, n] of counts.entries()) {
      if (!linkedPlats.some(x => x.id === pid) && n > 0) {
        linkedPlats.push({ id: pid, label: metaMap[pid]?.label || pid, count: n });
      }
    }

    openPopover({
      kind: 'batch-unlink',
      key: selectedList.map(a => a.id).join(','),
      anchorEl,
      build: popEl => {
        const hd = el('div', 'all-pop-hd');
        hd.append(el('span', '', `批量移出平台（已选 ${selectedList.length} 个）`));
        const listEl = el('div', 'all-pop-list');
        if (!linkedPlats.length) {
          const empty = el('div', 'muted small', '所选容器暂未关联任何平台');
          empty.style.padding = '8px 10px';
          listEl.append(empty);
        } else {
          for (const p of linkedPlats) {
            const btn = el('button', 'all-pop-row');
            btn.type = 'button';
            btn.append(
              buildPopPlatIcon(p.id, p.label),
              el('span', 'all-pop-lbl', p.label),
              el('span', 'all-pop-tag', `${p.count} 个已关联`)
            );
            btn.onclick = async () => {
              closeActivePopover();
              const targetIds = selectedList.filter(a => a.platforms.includes(p.id)).map(a => a.id);
              await unlinkPlatformIds(targetIds, p.id, p.label);
            };
            listEl.append(btn);
          }
        }
        popEl.append(hd, listEl);
      }
    });
  }

  function renderFilterOrBatchBar({ S, nav, cnt, groups, shown }) {
    if (!nav) return;
    const selectedList = shown.filter(a => selectedIds.has(a.id));
    latestBatchSelected = selectedList;
    if (!selectedList.length && activePop && (activePop.kind === 'batch-link' || activePop.kind === 'batch-unlink')) {
      closeActivePopover();
    }
    if (selectedList.length > 0) {
      const sig = selectedList.length > 80
        ? `batch|${selectedList.length}|${selectedList[0].id}:${selectedList[selectedList.length - 1].id}`
        : `batch|${selectedList.length}|${selectedList.map(a => a.id + ':' + a.effectiveAuthType + ':' + a.platforms.join(',')).join(';')}`;
      if (nav.dataset.sig !== sig || !nav.firstChild) {
        nav.dataset.sig = sig;
        const bar = el('div', 'acct-batch-bar');
        const cntEl = el('span', 'all-batch-cnt', `已选 ${selectedList.length} 个`);
        const linkBtn = Tk.btn('批量关联平台 ▾', ev => {
          ev.stopPropagation();
          openBatchLinkPopover(ev.currentTarget, latestBatchSelected, S);
        }, 'primary sm', '批量将选中容器关联到指定平台（第三方账号自动跳过 Google 专属平台）');
        const unlinkBtn = Tk.btn('批量移出平台 ▾', ev => {
          ev.stopPropagation();
          openBatchUnlinkPopover(ev.currentTarget, latestBatchSelected, S);
        }, 'sm', '批量将选中容器从指定平台移出（保留容器与历史数据）');
        const setGoogleBtn = Tk.btn('设为 Google', () => setAuthTypeForIds(latestBatchSelected.map(a => a.id), 'google'), 'sm');
        const setEmailBtn = Tk.btn('设为第三方', () => setAuthTypeForIds(latestBatchSelected.map(a => a.id), 'third_party_email'), 'sm');
        const clearBtn = Tk.btn('取消选择', () => {
          closeActivePopover();
          selectedIds.clear();
          S.render();
        }, 'ghost sm');
        bar.append(cntEl, linkBtn, unlinkBtn, setGoogleBtn, setEmailBtn, clearBtn);
        nav.replaceChildren(bar);
      }
      return;
    }

    const groupSig = groups.map(g => `${g.id}:${g.name}`).join(';');
    const sig = `filter|${typeFilter}|${groupFilter}|${cnt.all}|${cnt.google}|${cnt.third_party_email}|${cnt.unlinked}|${groupSig}`;
    if (nav.dataset.sig !== sig || !nav.firstChild) {
      nav.dataset.sig = sig;
      nav.replaceChildren();
      for (const [k, label] of [
        ['all', '全部'],
        ['google', 'Google'],
        ['third_party_email', '第三方'],
        ['unlinked', '未关联']
      ]) {
        nav.append(Tk.btn(`${label} ${cnt[k]}`, () => {
          typeFilter = k;
          S.render();
        }, typeFilter === k ? 'on' : ''));
      }
      const grpSel = el('select', 'all-grp-sel');
      grpSel.id = 'all-group-filter';
      grpSel.setAttribute('aria-label', '按侧边栏分组筛选');
      grpSel.title = '按侧边栏分组筛选容器';
      const allOpt = el('option', '', '全部分组');
      allOpt.value = 'all';
      grpSel.append(allOpt);
      for (const g of groups) {
        const opt = el('option', '', g.name);
        opt.value = g.id;
        grpSel.append(opt);
      }
      grpSel.value = groupFilter;
      grpSel.onchange = () => {
        groupFilter = grpSel.value || 'all';
        S.render();
      };
      nav.append(grpSel);
    }
  }

  function clearCache() {
    closeActivePopover();
    rowCache.clear();
  }

  function render() {
    const S = Tk.acctShared;
    if (!S || S.getPlatId() !== 'all') return;
    injectCss();

    S.setHeader({
      title: '全部容器',
      help: '所有容器统一管理：拖拽侧边栏分组不影响平台关联，同一容器可关联多个平台（总调度自动串行互斥，绝不并行冲突）。'
    });

    const all = readAllContainers();
    const groups = getSidebarGroups(all);
    if (groupFilter !== 'all' && !groups.some(g => g.id === groupFilter)) {
      groupFilter = 'all';
    }

    const baseList = all.filter(a => groupFilter === 'all' || a.groupId === groupFilter);

    const cnt = { all: baseList.length, google: 0, third_party_email: 0, unlinked: 0 };
    for (const a of baseList) {
      if (isGoogleAccount(a)) cnt.google++;
      else cnt.third_party_email++;
      if (!Array.isArray(a.platforms) || a.platforms.length === 0) cnt.unlinked++;
    }

    const shown = baseList.filter(a => (
      typeFilter === 'all'
        ? true
        : (typeFilter === 'unlinked'
          ? (!Array.isArray(a.platforms) || a.platforms.length === 0)
          : (typeFilter === 'google' ? isGoogleAccount(a) : !isGoogleAccount(a)))
    ));
    const shownVisible = shown.filter(a => S.hit(a.name, a.email, a.id, a.groupName));
    const shownIds = shownVisible.map(a => a.id);
    const shownSet = new Set(shown.map(a => a.id));
    for (const id of [...selectedIds]) {
      if (!shownSet.has(id)) selectedIds.delete(id);
    }

    const { pageItems: renderList, isLargePool } = typeof S.paginate === 'function'
      ? S.paginate('all', `${typeFilter}|${groupFilter}`, shown, shownVisible, { nav: $('acct-stats') })
      : { pageItems: shown, isLargePool: false };

    let totalGoogle = 0;
    let totalThirdParty = 0;
    let totalRunning = 0;
    for (const a of all) {
      if (isGoogleAccount(a)) totalGoogle++;
      else totalThirdParty++;
      if (a.running) totalRunning++;
    }
    const totalEl = $('credit-total');
    if (totalEl) {
      totalEl.textContent = all.length
        ? `共 ${all.length} 个 · Google ${totalGoogle} · 第三方 ${totalThirdParty}` + (totalRunning ? ` · ${totalRunning} 运行` : '')
        : '';
    }

    const actSig = `all|${creating ? 1 : 0}|${groupFilter}`;
    S.renderActions(actSig, actWrap => {
      const createBtn = Tk.btn('＋ 新建容器', createContainer, 'primary sm', '在当前选中分组（或默认分组）新建容器');
      createBtn.disabled = creating;
      actWrap.append(
        createBtn,
        Tk.btn(X.acctImportBtn || '＋ 导入账号', () => S.openImportDialog?.(), 'sm', '批量导入账号并自动绑定容器')
      );
    });

    renderFilterOrBatchBar({ S, nav: $('acct-stats'), cnt, groups, shown });

    const table = $('account-table');
    if (!table) return;
    const head = table.tHead;
    const body = table.tBodies[0];
    if (table.dataset.kind !== 'all') {
      table.dataset.kind = 'all';
      table.style.tableLayout = 'fixed';
      if (head) {
        head.replaceChildren();
        delete head.dataset.sig;
      }
      if (body) body.replaceChildren();
      rowCache.clear();
    }

    if (head && !head.firstChild) {
      const hr = el('tr');
      const allCb = el('input');
      allCb.type = 'checkbox';
      allCb.id = 'all-containers-select';
      allCb.title = '全选 / 取消全选当前列表容器';
      allCb.setAttribute('aria-label', '全选当前容器');
      const th0 = typeof S.checkTh === 'function' ? S.checkTh(allCb, '选择') : (() => {
        const th = el('th');
        th.scope = 'col';
        th.append(allCb, document.createTextNode(' 选择'));
        return th;
      })();
      th0.style.width = '68px';
      hr.append(th0);
      for (const [hText, w] of [
        ['账号', 'clamp(230px,27%,340px)'],
        ['侧边栏分组', '120px'],
        ['已关联平台', ''],
        ['操作', '116px']
      ]) {
        const th = el('th', '', hText);
        th.scope = 'col';
        if (w) th.style.width = w;
        hr.append(th);
      }
      head.append(hr);
    }

    const allCb = head?.querySelector?.('#all-containers-select');
    if (allCb) {
      const checkedCount = shownIds.filter(id => selectedIds.has(id)).length;
      allCb.checked = shownIds.length > 0 && checkedCount === shownIds.length;
      allCb.indeterminate = checkedCount > 0 && checkedCount < shownIds.length;
      allCb.onchange = () => {
        if (allCb.checked) {
          for (const id of shownIds) selectedIds.add(id);
        } else {
          for (const id of shownIds) selectedIds.delete(id);
        }
        S.render();
      };
    }

    if (!body) return;
    for (const id of rowCache.keys()) {
      if (!shownSet.has(id)) rowCache.delete(id);
    }
    S.pruneRowCache?.(rowCache, renderList, isLargePool, a => a.id);

    if (!shown.length) {
      rowCache.clear();
      const tr = el('tr');
      const td = el('td', 'muted');
      td.colSpan = 5;
      td.style.cssText = 'text-align:center;padding:24px';
      if (all.length) {
        const btnRow = el('div', 'row center wrap');
        btnRow.style.cssText = 'justify-content:center;gap:8px;margin-top:10px';
        if (typeFilter !== 'all' || groupFilter !== 'all') {
          btnRow.append(Tk.btn('显示全部容器', () => {
            typeFilter = 'all';
            groupFilter = 'all';
            S.render();
          }, 'sm'));
        }
        td.append(el('div', '', '无匹配容器'), btnRow);
      } else {
        const btnRow = el('div', 'row center wrap');
        btnRow.style.cssText = 'justify-content:center;gap:8px;margin-top:10px';
        btnRow.append(
          Tk.btn('＋ 新建容器', createContainer, 'primary sm'),
          Tk.btn(X.acctImportBtn || '＋ 导入账号', () => S.openImportDialog?.(), 'sm')
        );
        td.append(el('div', '', '暂无容器：点击上方新建容器或导入账号'), btnRow);
      }
      tr.append(td);
      body.replaceChildren(tr);
      return;
    }

    if (isLargePool && !renderList.length) {
      const tr = el('tr', 'acct-search-empty-row');
      const td = el('td', 'muted', '无匹配账号');
      td.colSpan = 5;
      td.style.cssText = 'text-align:center;padding:24px';
      tr.append(td);
      body.replaceChildren(tr);
      return;
    }

    const metaMap = getPlatMetaMap(S);
    const rows = [];
    for (const a of renderList) {
      const checked = selectedIds.has(a.id);
      const sig = JSON.stringify([
        a.name, a.email, a.groupId, a.groupName,
        a.authType, a.effectiveAuthType, a.platforms,
        a.busy, a.running, checked
      ]);
      let cached = rowCache.get(a.id);
      if (!cached || cached.sig !== sig) {
        const tr = el('tr');
        tr.dataset.id = a.id;

        const tdChk = el('td');
        const cb = el('input');
        cb.type = 'checkbox';
        cb.checked = checked;
        cb.setAttribute('aria-label', '选择容器：' + a.name);
        cb.onchange = () => {
          if (cb.checked) selectedIds.add(a.id);
          else selectedIds.delete(a.id);
          S.render();
        };
        tdChk.append(cb);
        tr.append(tdChk);

        const nameTd = S.nameCell(a.name, S.mailOf(a), a.name, async v => {
          await S.renameAcct(a.id, v);
        });
        const innerBox = nameTd.firstElementChild;
        const nameWrap = el('div', 'all-nm-wrap');
        if (innerBox) nameWrap.append(innerBox);
        nameWrap.append(buildTypeBadge(a));
        nameTd.replaceChildren(nameWrap);
        tr.append(nameTd);

        const grpTd = S.fixCell(el('td', 'muted', a.groupName || '未分组'));
        grpTd.title = `侧边栏分组：${a.groupName || '未分组'}（拖拽侧边栏分组不影响平台关联）`;
        tr.append(grpTd);

        const platTd = el('td', 'all-plat-td');
        const iconsWrap = el('div', 'acct-plat-icons');
        const plats = a.platforms;
        if (!plats.length) {
          const noneEl = el('span', 'muted small', '未关联');
          noneEl.style.margin = '0';
          noneEl.style.flex = 'none';
          iconsWrap.append(noneEl);
        } else {
          const visiblePlats = plats.length <= 8 ? plats : plats.slice(0, 7);
          const hiddenPlats = plats.length <= 8 ? [] : plats.slice(7);
          for (const pid of visiblePlats) {
            const meta = metaMap[pid];
            const pLabel = meta?.label || pid;
            const icoBtn = el('button', 'acct-plat-ico-btn' + (pid === 'flow_paid' ? ' is-paid' : ''));
            icoBtn.type = 'button';
            icoBtn.dataset.plat = pid;
            icoBtn.dataset.popCid = a.id;
            icoBtn.title = pLabel;
            icoBtn.setAttribute('aria-label', `${pLabel} · 管理「${a.name}」关联平台`);
            appendPlatGlyph(icoBtn, pid, pLabel);
            icoBtn.onclick = ev => {
              ev.stopPropagation();
              openRowPlatPopover(ev.currentTarget, a, S);
            };
            iconsWrap.append(icoBtn);
          }
          if (hiddenPlats.length > 0) {
            const hiddenNames = hiddenPlats.map(pid => metaMap[pid]?.label || pid).join('、');
            const moreBtn = el('button', 'acct-plat-more', `+${hiddenPlats.length}`);
            moreBtn.type = 'button';
            moreBtn.dataset.popCid = a.id;
            moreBtn.title = `更多：${hiddenNames}`;
            moreBtn.setAttribute('aria-label', `更多关联平台（${hiddenNames}）`);
            moreBtn.onclick = ev => {
              ev.stopPropagation();
              openRowPlatPopover(ev.currentTarget, a, S);
            };
            iconsWrap.append(moreBtn);
          }
        }
        const addBtn = el('button', 'acct-plat-add', '+');
        addBtn.type = 'button';
        addBtn.dataset.cid = a.id;
        addBtn.dataset.popCid = a.id;
        addBtn.title = '管理关联平台';
        addBtn.setAttribute('aria-label', `管理「${a.name}」关联平台`);
        addBtn.onclick = ev => {
          ev.stopPropagation();
          openRowPlatPopover(ev.currentTarget, a, S);
        };
        iconsWrap.append(addBtn);
        platTd.append(iconsWrap);
        tr.append(platTd);

        const primary = [
          {
            label: '打开',
            title: a.busy
              ? '工作中 · 点击切换到该容器当前标签页'
              : (a.running ? '已启动 · 点击切换到该容器标签页' : '启动该容器并打开页面'),
            onClick: () => openContainer(a)
          }
        ];
        const menu = [
          {
            label: '删除容器',
            danger: true,
            disabled: !!a.busy,
            title: a.busy
              ? '该容器正在执行任务，暂不能删除'
              : '删除该容器及其登录数据（不可恢复）',
            onClick: () => S.deleteAccounts([[a.id, a]], false, removedIds => {
              for (const rid of (removedIds || [])) selectedIds.delete(rid);
            })
          }
        ];
        tr.append(S.actionCell({ primary, menu }));

        if (cached && cached.node.parentNode === body) body.replaceChild(tr, cached.node);
        cached = { sig, node: tr, checkbox: cb };
        rowCache.set(a.id, cached);
      }
      cached.checkbox.checked = checked;
      if (typeof S.setSearchText === 'function') S.setSearchText(cached.node, a.name, a.email, a.id, a.groupName);
      else cached.node.dataset.searchText = [a.name, a.email, a.id, a.groupName].filter(Boolean).join(' ').toLowerCase();
      cached.node.hidden = isLargePool ? false : !S.hit(a.name, a.email, a.id, a.groupName);
      rows.push(cached.node);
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
  Tk.acctModules.all = {
    render,
    onEnter: () => {
      closeActivePopover();
      typeFilter = 'all';
      groupFilter = 'all';
      selectedIds.clear();
    },
    onLeave: () => {
      closeActivePopover();
    },
    evict: id => rowCache.delete(id),
    clearCache
  };
})();
