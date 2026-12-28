/* Frame.io V4-grade Review Workbench Controller (strictly CSP-safe) */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  };
  const svgIcon = (pathDs, cls = 'wb-svg') => {
    const NS = 'http://www.w3.org/2000/svg';
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('aria-hidden', 'true');
    if (cls) s.setAttribute('class', cls);
    for (const d of pathDs) {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', d);
      s.append(p);
    }
    return s;
  };
  const makeEmptyState = (iconPaths, title, sub) => {
    const wrap = el('div', 'wb-empty-state');
    const ic = el('div', 'wb-empty-icon');
    ic.append(svgIcon(iconPaths, ''));
    wrap.append(ic, el('div', 'wb-empty-title', title), el('div', 'wb-empty-sub', sub));
    return wrap;
  };
  const callWb = async (op, payload = {}) => {
    const res = await browser.runtime.sendMessage({ type: 'bam.workbench', op, ...payload });
    if (res && res.ok === false) throw new Error(res.error || '审片台后台操作失败');
    return (res && res.data !== undefined) ? res.data : res;
  };
  const PD = () => globalThis.WBPlayerDraw || {};
  const FPS = 30;
  const STAGES = { review: '待审核', needs_fix: '待返修', approved: '已审核' };
  const SPEEDS = [0.5, 1, 1.5, 2];

  const S = {
    data: null,
    view: 'cards',
    batchId: 'all',
    sidebarDateFilter: 'all',
    stageFilter: 'all',
    activeQueue: [],
    slotId: '',
    verIdx: 0,
    comparing: false,
    drawVis: true,
    drawBarAutoOpened: false,
    sendingChat: false,
    rangeStart: null,
    rangeEnd: null,
    loopRange: false,
    speedIdx: 1,
    activeAccountId: '',
    manualAccountPinned: false,
    issuedScopedTokens: {},
    pendingImgs: [],
    inspTab: 'comments',
    commentFilter: 'all',
    commentAttrFilter: 'all',
    commentSort: 'timecode',
    commentSearch: '',
    board: null,
    cfgDraft: null,
    selectedWgIdx: 0,
    tokenBindingSet: new Set(),
    groupBindingBusy: false,
    expandedReceipts: {},
    streams: {},
    bindTimestamp: true,
    chatOpen: (() => {
      try {
        const v = localStorage.getItem('wb_chat_open');
        if (v === '0') return false;
        if (v === '1') return true;
      } catch (_) {}
      return true;
    })(),
    chatPrefSaved: (() => {
      try { return localStorage.getItem('wb_chat_open') !== null; } catch (_) { return false; }
    })(),
  };

  const renderSigs = { sidebar: '', cards: '', filmstrip: '', inspector: '', chat: '' };
  const preloadedRangeUrls = new Set();
  const PRELOAD_RANGE_MAX = 120;
  function preloadRangeUrl(url) {
    if (!url || preloadedRangeUrls.has(url)) return;
    if (preloadedRangeUrls.size >= PRELOAD_RANGE_MAX) {
      const oldest = preloadedRangeUrls.values().next().value;
      if (oldest) preloadedRangeUrls.delete(oldest);
    }
    preloadedRangeUrls.add(url);
    try { fetch(url, { headers: { Range: 'bytes=0-524287' } }).catch(() => {}); } catch (_) {}
  }

  /* LRU 8 Video Blob Cache + Single-Concurrency Bandwidth-Exclusive Prefetch */
  const VIDEO_BLOB_MAX = 8;
  const videoBlobCache = new Map();
  let prefetchAbortCtrl = null;
  let posterAbortCtrl = null;
  let prefetchQueue = [];
  let prefetchRunning = false;
  let theaterCanplayTimer = null;
  let mainVideoBuffering = false;
  let activeMainCloudUrl = '';
  let loadMediaGen = 0;

  function storeMemoryBlob(url, blob) {
    if (!url || !blob || !blob.size) return '';
    if (videoBlobCache.has(url)) return getCachedBlobUrl(url);
    const blobUrl = URL.createObjectURL(blob);
    if (videoBlobCache.size >= VIDEO_BLOB_MAX) {
      const oldestKey = videoBlobCache.keys().next().value;
      const oldestVal = videoBlobCache.get(oldestKey);
      videoBlobCache.delete(oldestKey);
      if (oldestVal) { try { URL.revokeObjectURL(oldestVal); } catch (_) {} }
    }
    videoBlobCache.set(url, blobUrl);
    return blobUrl;
  }

  const VideoDiskCache = {
    NAME: 'bam_wb_video_cache_v1',
    LRU_KEY: 'bam_wb_video_lru_v1',
    purgeLegacy() {
      try {
        if (typeof caches !== 'undefined' && typeof caches.delete === 'function') {
          caches.delete(this.NAME).catch(() => {});
        }
      } catch (_) {}
      try { localStorage.removeItem(this.LRU_KEY); } catch (_) {}
    },
    async getBlobUrl() { return ''; },
    async putBlob() {}
  };
  VideoDiskCache.purgeLegacy();

  function getCachedBlobUrl(url) {
    if (!url || !videoBlobCache.has(url)) return '';
    const blobUrl = videoBlobCache.get(url);
    videoBlobCache.delete(url);
    videoBlobCache.set(url, blobUrl);
    return blobUrl;
  }

  function abortAllPrefetch() {
    if (theaterCanplayTimer) { clearTimeout(theaterCanplayTimer); theaterCanplayTimer = null; }
    prefetchQueue = [];
    if (prefetchAbortCtrl) {
      try { prefetchAbortCtrl.abort(); } catch (_) {}
      prefetchAbortCtrl = null;
    }
    if (posterAbortCtrl) {
      try { posterAbortCtrl.abort(); } catch (_) {}
      posterAbortCtrl = null;
    }
  }

  // Full-MP4 fetch().blob() prefetch removed (bam_storage_slim_v1): playback uses <video preload="metadata"> HTTP Range streaming.
  function pumpPrefetchQueue() { prefetchQueue = []; prefetchRunning = false; }
  function enqueuePrefetch() {}

  window.addEventListener('beforeunload', () => {
    abortAllPrefetch();
    for (const u of videoBlobCache.values()) { try { URL.revokeObjectURL(u); } catch (_) {} }
    videoBlobCache.clear();
  });

  /* IndexedDB Persistent MediaThumbDB (4x4 Sprite + Poster, single-key on-demand read, 60-entry RAM LRU) */
  const THUMB_DB_NAME = 'bam_wb_media_v1';
  const THUMB_STORE = 'thumbs';
  const THUMB_MAX = 200;
  const THUMB_MEM_MAX = 60;
  const thumbMemCache = new Map();
  let thumbDbPromise = null;

  const MediaThumbDB = {
    open() {
      if (thumbDbPromise) return thumbDbPromise;
      if (typeof indexedDB === 'undefined') return Promise.resolve(null);
      thumbDbPromise = new Promise(resolve => {
        try {
          const req = indexedDB.open(THUMB_DB_NAME, 1);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(THUMB_STORE)) {
              const st = db.createObjectStore(THUMB_STORE, { keyPath: 'key' });
              st.createIndex('updatedAt', 'updatedAt', { unique: false });
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
        } catch (_) { resolve(null); }
      });
      return thumbDbPromise;
    },
    _touchMem(key, rec) {
      if (!key || !rec) return;
      if (thumbMemCache.has(key)) thumbMemCache.delete(key);
      thumbMemCache.set(key, rec);
      while (thumbMemCache.size > THUMB_MEM_MAX) {
        const oldK = thumbMemCache.keys().next().value;
        thumbMemCache.delete(oldK);
      }
    },
    get(key) {
      if (!key || !thumbMemCache.has(key)) return null;
      const rec = thumbMemCache.get(key);
      thumbMemCache.delete(key);
      thumbMemCache.set(key, rec);
      return rec;
    },
    async getAsync(key) {
      if (!key) return null;
      const mem = this.get(key);
      if (mem) return mem;
      const db = await this.open();
      if (!db) return null;
      return new Promise(resolve => {
        try {
          const tx = db.transaction(THUMB_STORE, 'readonly');
          const req = tx.objectStore(THUMB_STORE).get(key);
          req.onsuccess = () => {
            const rec = req.result || null;
            if (rec && rec.key) this._touchMem(rec.key, rec);
            resolve(rec);
          };
          req.onerror = () => resolve(null);
        } catch (_) { resolve(null); }
      });
    },
    async put(rec) {
      if (!rec || !rec.key) return;
      const item = { ...rec, updatedAt: Date.now() };
      this._touchMem(item.key, item);
      const db = await this.open();
      if (!db) return;
      try {
        const tx = db.transaction(THUMB_STORE, 'readwrite');
        const st = tx.objectStore(THUMB_STORE);
        st.put(item);
        const cntReq = st.count();
        cntReq.onsuccess = () => {
          if (cntReq.result > THUMB_MAX) {
            const idx = st.index('updatedAt');
            let toDel = cntReq.result - THUMB_MAX;
            idx.openCursor().onsuccess = e => {
              const cur = e.target.result;
              if (cur && toDel > 0) {
                cur.delete();
                toDel--;
                cur.continue();
              }
            };
          }
        };
      } catch (_) {}
    },
    async init() {
      // Lazy single-key reads via getAsync(key): never bulk getAll() into RAM at startup.
      await this.open();
    }
  };

  /* 3-way local / 1-way remote offscreen poster + 4x4 sprite extractor (HTTP Range streaming, 60-entry poster LRU) */
  const POSTER_CONCURRENCY = 3;
  const REMOTE_POSTER_CONCURRENCY = 1;
  const POSTER_MEM_MAX = 60;
  const posterMemCache = new Map();
  const posterQueue = [];
  let posterActiveCount = 0;
  let remotePosterActiveCount = 0;

  function touchPosterMem(key, val) {
    if (!key || !val) return;
    if (posterMemCache.has(key)) posterMemCache.delete(key);
    posterMemCache.set(key, val);
    while (posterMemCache.size > POSTER_MEM_MAX) {
      const oldestKey = posterMemCache.keys().next().value;
      posterMemCache.delete(oldestKey);
    }
  }

  function getCachedPoster(key) {
    if (!key) return '';
    const dbRec = MediaThumbDB.get(key);
    if (dbRec && dbRec.poster) return dbRec.poster;
    if (posterMemCache.has(key)) {
      const val = posterMemCache.get(key);
      posterMemCache.delete(key);
      posterMemCache.set(key, val);
      return val;
    }
    try {
      const v = sessionStorage.getItem('wb_poster_' + key) || '';
      if (v) touchPosterMem(key, v);
      return v;
    } catch (_) { return ''; }
  }

  function setCachedPoster(key, dataUrl) {
    if (!key || !dataUrl) return;
    touchPosterMem(key, dataUrl);
    try { sessionStorage.setItem('wb_poster_' + key, dataUrl); } catch (_) {}
  }

  function prewarmFirstCardVideo() {
    // Disabled full-MP4 prewarm (bam_storage_slim_v1): cards stream via <video preload="metadata"> HTTP Range.
  }

  function isRemoteMediaUrl(u) {
    return /^https?:\/\//i.test(String(u || '')) && !/^https?:\/\/127\.0\.0\.1[:/]/i.test(String(u || ''));
  }

  async function resolvePosterVideoSrc(url) {
    // Stream directly via <video preload="metadata"> HTTP Range without full-file fetch().blob() download.
    return url || '';
  }

  function runPosterWorker() {
    if (!posterQueue.length || posterActiveCount >= POSTER_CONCURRENCY) return false;
    const idx = posterQueue.findIndex(j => !isRemoteMediaUrl(j.url) || remotePosterActiveCount < REMOTE_POSTER_CONCURRENCY);
    if (idx < 0) return false;
    const [job] = posterQueue.splice(idx, 1);
    const isRemote = isRemoteMediaUrl(job.url);
    posterActiveCount++;
    if (isRemote) remotePosterActiveCount++;
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.preload = 'metadata';
    v.crossOrigin = 'anonymous';
    const canvas = document.createElement('canvas');
    canvas.width = 360;
    canvas.height = 640;
    let settled = false;
    let phase = 'poster';
    let posterDataUrl = '';
    let spriteIdx = 0;
    let spriteCanvas = null;
    let spriteCtx = null;
    let cellW = 135;
    let cellH = 240;
    let vidDur = 0;
    let vidW = 360;
    let vidH = 640;

    let timer = null;
    const finish = (dataUrl, spriteUrl) => {
      if (settled) return;
      settled = true;
      v.onloadedmetadata = null;
      v.onseeked = null;
      v.onerror = null;
      if (timer) clearTimeout(timer);
      try { v.removeAttribute('src'); v.load(); } catch (_) {}
      if (!dataUrl && job.retriesLeft > 0) {
        job.retriesLeft--;
        posterQueue.push(job);
      }
      if (spriteUrl) {
        for (const scb of job.spriteCbs) {
          try { scb({ spriteUrl, duration: vidDur, spriteCols: 4, spriteRows: 4 }); } catch (_) {}
        }
      }
      posterActiveCount = Math.max(0, posterActiveCount - 1);
      if (isRemote) remotePosterActiveCount = Math.max(0, remotePosterActiveCount - 1);
      if (!posterQueue.length && posterActiveCount === 0) {
        prewarmFirstCardVideo();
      } else {
        setTimeout(pumpPosterQueue, 12);
      }
    };

    v.onerror = () => finish(posterDataUrl, '');
    v.onloadedmetadata = () => {
      vidDur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 1;
      vidW = v.videoWidth || 360;
      vidH = v.videoHeight || 640;
      const target = vidDur > 0.8 ? 0.5 : Math.max(0.05, vidDur * 0.1);
      try { v.currentTime = Math.min(target, Math.max(0.05, vidDur - 0.05)); } catch (_) { finish('', ''); }
    };

    v.onseeked = () => {
      if (phase === 'poster') {
        try {
          const cw = 360, ch = vidW > vidH ? Math.max(180, Math.round(360 * vidH / vidW)) : 640;
          canvas.width = cw;
          canvas.height = ch;
          canvas.getContext('2d').drawImage(v, 0, 0, cw, ch);
          posterDataUrl = canvas.toDataURL('image/jpeg', 0.82);
        } catch (_) {
          finish('', '');
          return;
        }
        setCachedPoster(job.key, posterDataUrl);
        MediaThumbDB.put({ key: job.key, poster: posterDataUrl, sprite: '', duration: vidDur, w: vidW, h: vidH });
        for (const cb of job.cbs) { try { cb(posterDataUrl); } catch (_) {} }

        if (S.view === 'cards' && !mainVideoBuffering && !job.skipSprite && vidDur > 0.2) {
          phase = 'sprite';
          const isLand = vidW > vidH;
          cellW = isLand ? 240 : 135;
          cellH = isLand ? 135 : 240;
          spriteCanvas = document.createElement('canvas');
          spriteCanvas.width = cellW * 4;
          spriteCanvas.height = cellH * 4;
          spriteCtx = spriteCanvas.getContext('2d');
          spriteIdx = 0;
          try {
            v.currentTime = Math.min(vidDur - 0.04, ((spriteIdx + 0.5) / 16) * vidDur);
          } catch (_) {
            finish(posterDataUrl, '');
          }
        } else {
          finish(posterDataUrl, '');
        }
        return;
      }

      if (phase === 'sprite') {
        if (S.view !== 'cards' || mainVideoBuffering) {
          finish(posterDataUrl, '');
          return;
        }
        try {
          const col = spriteIdx % 4, row = Math.floor(spriteIdx / 4);
          spriteCtx.drawImage(v, col * cellW, row * cellH, cellW, cellH);
          spriteIdx++;
          if (spriteIdx < 16) {
            v.currentTime = Math.min(vidDur - 0.04, ((spriteIdx + 0.5) / 16) * vidDur);
          } else {
            const spriteUrl = spriteCanvas.toDataURL('image/webp', 0.68);
            MediaThumbDB.put({ key: job.key, poster: posterDataUrl, sprite: spriteUrl, duration: vidDur, w: vidW, h: vidH });
            finish(posterDataUrl, spriteUrl);
          }
        } catch (_) {
          finish(posterDataUrl, '');
        }
      }
    };
    resolvePosterVideoSrc(job.url).then(srcUrl => {
      if (settled) return;
      if (!srcUrl) { finish('', ''); return; }
      timer = setTimeout(() => {
        if (posterDataUrl) finish(posterDataUrl, '');
        else finish('', '');
      }, 12000);
      try { v.src = srcUrl; v.load(); } catch (_) { finish('', ''); }
    });
    return true;
  }

  function pumpPosterQueue() {
    while (posterQueue.length && posterActiveCount < POSTER_CONCURRENCY) {
      if (!runPosterWorker()) break;
    }
  }

  function enqueuePosterExtract(key, url, onReady, onSpriteReady, skipSprite = false) {
    if (!key || !url) return;
    const startOrDeliver = (dbRec) => {
      const hit = (dbRec && dbRec.poster) || getCachedPoster(key);
      if (hit) {
        if (onReady) onReady(hit);
        if (dbRec && dbRec.sprite) {
          if (onSpriteReady) onSpriteReady({ spriteUrl: dbRec.sprite, duration: dbRec.duration || 0, spriteCols: 4, spriteRows: 4 });
          return;
        }
        if (skipSprite) return;
      }
      const existing = posterQueue.find(j => j.key === key);
      if (existing) {
        if (onReady) existing.cbs.push(onReady);
        if (onSpriteReady) existing.spriteCbs.push(onSpriteReady);
        return;
      }
      posterQueue.push({
        key,
        url,
        cbs: onReady ? [onReady] : [],
        spriteCbs: onSpriteReady ? [onSpriteReady] : [],
        retriesLeft: 1,
        skipSprite: Boolean(skipSprite),
      });
      pumpPosterQueue();
    };
    const memRec = MediaThumbDB.get(key);
    if (memRec) {
      startOrDeliver(memRec);
      return;
    }
    MediaThumbDB.getAsync(key).then(startOrDeliver).catch(() => startOrDeliver(null));
  }

  function resolveSlotGroupLeaderId(slot) {
    const cfg = (S.data && S.data.config) || {};
    const wgs = Array.isArray(cfg.workGroups) ? cfg.workGroups : [];
    if (slot) {
      const gKey = slot.originGroupId || slot.originGroupName || '';
      const matched = wgs.find(g => (gKey && (g.id === gKey || g.name === gKey))
        || (slot.originAccountId && (g.leaderId === slot.originAccountId || (Array.isArray(g.memberIds) && g.memberIds.includes(slot.originAccountId)))));
      if (matched && matched.leaderId) return matched.leaderId;
    }
    const firstWithLeader = wgs.find(g => g && g.leaderId);
    if (firstWithLeader) return firstWithLeader.leaderId;
    return cfg.leaderId || '';
  }

  function resolveLineageAccount() {
    if (S.manualAccountPinned && S.activeAccountId) return S.activeAccountId;
    const slot = S.view === 'theater' ? curSlot() : null;
    if (slot && slot.originAccountId) return slot.originAccountId;
    const grpLeader = resolveSlotGroupLeaderId(slot);
    if (grpLeader) return grpLeader;
    const roles = getTeamRoles();
    return (roles[0] && roles[0].id) || '';
  }

  function syncChatDrawerUi() {
    document.body.dataset.chatOpen = S.chatOpen ? '1' : '0';
    if (!S.chatOpen && S.view === 'theater' && $('stageCol')) $('stageCol').style.flex = '';
    const btn = $('toggleChatDrawerBtn');
    if (btn) btn.setAttribute('aria-pressed', String(Boolean(S.chatOpen)));
    const badge = $('drawerBadge');
    if (badge) {
      const q = (S.data && Array.isArray(S.data.revisionQueue)) ? S.data.revisionQueue : [];
      const activeQ = q.filter(x => x && ['queued', 'uploading', 'dispatching', 'running'].includes(String(x.status || '').toLowerCase())).length;
      const unreadMap = (S.data && S.data.unread) || {};
      const unreadCnt = Object.values(unreadMap).filter(Boolean).length;
      const total = activeQ + unreadCnt;
      badge.textContent = String(total);
      badge.classList.toggle('hidden', total <= 0);
    }
  }

  const chatImgRefCache = new Map();
  function hydrateChatImgElement(im, rawImg) {
    const ref = rawImg && typeof rawImg === 'object' ? String(rawImg.idbRef || '').trim() : '';
    if (!ref) return;
    if (chatImgRefCache.has(ref)) {
      const cached = chatImgRefCache.get(ref);
      im.src = cached;
      im.onclick = () => openLightbox(cached);
      return;
    }
    callWb('getChatImage', { idbRef: ref }).then(res => {
      const dataUrl = String(res?.dataUrl || '').trim();
      if (!dataUrl) return;
      if (chatImgRefCache.has(ref)) chatImgRefCache.delete(ref);
      chatImgRefCache.set(ref, dataUrl);
      while (chatImgRefCache.size > 60) {
        const oldK = chatImgRefCache.keys().next().value;
        chatImgRefCache.delete(oldK);
      }
      im.src = dataUrl;
      im.onclick = () => openLightbox(dataUrl);
    }).catch(() => {});
  }

  function resolveImgSrc(img) {
    if (!img) return '';
    if (typeof img === 'string') return img.trim();
    if (img.idbRef && chatImgRefCache.has(img.idbRef)) return chatImgRefCache.get(img.idbRef);
    return String(img.dataUrl || img.url || img.previewDataUrl || '').trim();
  }

  function openLightbox(rawImg) {
    const src = resolveImgSrc(rawImg);
    if (!src) return;
    const im = $('lightboxImg'), dlg = $('lightboxDialog');
    if (!im || !dlg) return;
    im.src = src;
    try { if (!dlg.open) dlg.showModal(); } catch (_) { dlg.setAttribute('open', ''); }
  }

  function hasBoundToken(accountId) {
    const ts = S.data && S.data.tokenStatus && S.data.tokenStatus[accountId];
    return Boolean(ts && (ts.status === 'verified' || ts.status === 'bound' || ts.status === 'tunnel' || ts.verified || ts.bound || ts.tunnelConnected));
  }

  function getTokenStatusMeta(accountId) {
    if (!accountId) return { state: 'unbound', text: '⚪ 未绑', cls: '', bound: false, tunnel: false };
    if (S.tokenBindingSet && S.tokenBindingSet.has(accountId)) {
      return { state: 'loading', text: '⏳ 采集中…', cls: 'is-loading', bound: false, tunnel: false };
    }
    const ts = (S.data && S.data.tokenStatus && S.data.tokenStatus[accountId]) || null;
    if (!ts) return { state: 'unbound', text: '⚪ 未绑', cls: '', bound: false, tunnel: false };
    const masked = ts.maskedToken ? ` (${ts.maskedToken})` : '';
    if (ts.tunnelConnected || ts.tunnel === 'connected' || ts.via === 'noise_tunnel' || ts.status === 'tunnel') {
      return { state: 'tunnel', text: `⚡ 官方隧道${masked}`, cls: 'on is-tunnel', bound: true, tunnel: true };
    }
    if (ts.status === 'verified' || ts.status === 'bound' || ts.verified || ts.bound) {
      return { state: 'bound', text: `🟢 已绑${masked}`, cls: 'on', bound: true, tunnel: false };
    }
    if (ts.status === 'need_login' || ts.needLogin) {
      return { state: 'need_login', text: '🔴 未登录', cls: 'is-err', bound: false, tunnel: false };
    }
    if (ts.status === 'error' || ts.error) {
      return { state: 'error', text: `🔴 ${ts.error || '获取失败'}`, cls: 'is-err', bound: false, tunnel: false };
    }
    return { state: 'unbound', text: '⚪ 未绑', cls: '', bound: false, tunnel: false };
  }

  function getScopedTokenInfo(accountId, g = null) {
    if (!accountId) return null;
    const scopedMap = (S.data && (S.data.scopedTokens || S.data.gatewayTokens || (S.data.config && S.data.config.scopedTokens))) || null;
    const rec = scopedMap && scopedMap[accountId];
    if (rec && (rec.jti || rec.token || rec.maskedToken || rec.bound || rec.active)) {
      return rec;
    }
    const ts = S.data && S.data.tokenStatus && S.data.tokenStatus[accountId];
    if (ts && (ts.scopedGatewayToken || ts.scopedToken || ts.gatewayJti || ts.scopedBound)) {
      return {
        jti: ts.gatewayJti || ts.scopedJti || '',
        maskedToken: ts.scopedMaskedToken || ts.scopedGatewayToken || '',
        groupId: ts.scopedGroupId || (g && g.id) || '',
        role: ts.scopedRole || '',
        active: true
      };
    }
    if (g && g.scopedTokens && g.scopedTokens[accountId]) {
      return g.scopedTokens[accountId];
    }
    return null;
  }

  async function acquireAccountTokens(rawIds, opts = {}) {
    const ids = [...new Set((Array.isArray(rawIds) ? rawIds : [rawIds]).map(x => String(x || '').trim()).filter(Boolean))];
    if (!ids.length) {
      toast('请先选择要获取 Token 的账号', true);
      return null;
    }
    for (const id of ids) S.tokenBindingSet.add(id);
    if (opts.isGroup) S.groupBindingBusy = true;
    renderLeaderTokenBadge();
    renderWgMemberPicker();
    renderWorkGroupEditorControls();
    const prog = opts.showProgress ? $('oneClickSetupResult') : null;
    if (prog) {
      prog.classList.remove('hidden', 'is-err');
      prog.replaceChildren(el('div', 'wb-token-progress-head', `正在为「${opts.groupName || '当前分组'}」采集 ${ids.length} 个账号 Token…`));
    }
    try {
      const res = await callWb('autoBindTokens', { accountIds: ids, onlyExplicit: true });
      if (S.data && res && res.tokenStatus && typeof res.tokenStatus === 'object') {
        S.data.tokenStatus = { ...(S.data.tokenStatus || {}), ...res.tokenStatus };
      }
      await refreshState();
      const results = Array.isArray(res && res.results) ? res.results : [];
      if (ids.length === 1) {
        const singleId = ids[0];
        const r0 = results.find(r => r && (r.accountId === singleId || r.id === singleId)) || results[0] || null;
        const meta = getTokenStatusMeta(singleId);
        const label = opts.label || acctName(singleId);
        if (meta.bound || (r0 && (r0.ok || r0.bound || r0.verified))) {
          toast(`${label}：${meta.bound ? meta.text : `🟢 已绑${r0.maskedToken ? ` (${r0.maskedToken})` : ''}`}`);
        } else {
          toast(`${label}：${meta.state === 'need_login' ? '🔴 未登录 Muse' : (r0 && (r0.error || r0.message)) || meta.text}`, true);
        }
      } else {
        const okCnt = results.filter(r => r && (r.ok || r.bound || r.verified)).length;
        const summary = `「${opts.groupName || '本组'}」Token 获取完成：${okCnt}/${results.length || ids.length}`;
        if ($('cfgSaveStatus')) $('cfgSaveStatus').textContent = summary;
        if (prog) {
          prog.classList.remove('hidden', 'is-err');
          prog.replaceChildren(el('div', 'wb-token-progress-head', summary));
          if (results.length) {
            const listEl = el('div', 'wb-token-progress-list');
            for (const r of results) {
              const name = acctName(r.accountId || r.id || '');
              const ok = Boolean(r.ok || r.bound || r.verified);
              const detail = ok
                ? `🟢 ${r.maskedToken || '已绑'}`
                : (r.status === 'need_login' || r.needLogin ? '🔴 未登录' : `⚠️ ${r.error || r.message || '获取失败'}`);
              listEl.append(el('span', '', `${name}: ${detail}`));
            }
            prog.append(listEl);
          }
        }
        toast(summary, okCnt === 0 && ids.length > 0);
      }
      return res;
    } catch (e) {
      const msg = e?.message || '获取 Token 失败';
      if (prog) {
        prog.classList.remove('hidden');
        prog.classList.add('is-err');
        prog.replaceChildren(el('div', 'wb-token-progress-head', `获取 Token 失败：${msg}`));
      }
      toast(msg, true);
      return null;
    } finally {
      for (const id of ids) S.tokenBindingSet.delete(id);
      if (opts.isGroup) S.groupBindingBusy = false;
      renderLeaderTokenBadge();
      renderWgMemberPicker();
      renderWorkGroupEditorControls();
    }
  }

  async function copyMcpText(text) {
    const val = String(text || '').trim();
    if (!val) return false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(val);
        return true;
      }
    } catch (_) {}
    return false;
  }

  function formatMcpCredentialCopy(res) {
    const token = String(res?.token || '').trim();
    const mcpUrl = String(res?.mcpUrl || '').trim();
    if (mcpUrl && token) return `MCP URL: ${mcpUrl}\nToken: ${token}`;
    return token || mcpUrl;
  }

  async function issueAndCopyScopedToken(accountId, g = null, roleHint = '') {
    if (!accountId) return null;
    const label = acctName(accountId);
    const cached = S.issuedScopedTokens && S.issuedScopedTokens[accountId];
    if (cached && cached.token && getScopedTokenInfo(accountId, g)) {
      const copied = await copyMcpText(formatMcpCredentialCopy(cached));
      toast(copied
        ? `已复制「${label}」MCP 凭证 (${cached.maskedToken || '已签发'})`
        : `「${label}」MCP 凭证：${cached.maskedToken || cached.token}`);
      return cached;
    }
    try {
      const res = await callWb('issueScopedToken', {
        accountId,
        groupId: (g && g.id) || '',
        role: roleHint || ((g && g.leaderId === accountId) ? 'leader' : 'member'),
        label
      });
      if (!res || !res.token) throw new Error(res?.error || '签发 MCP 凭证失败');
      if (!S.issuedScopedTokens) S.issuedScopedTokens = {};
      S.issuedScopedTokens[accountId] = {
        token: res.token,
        mcpUrl: res.mcpUrl || '',
        maskedToken: res.maskedToken || ''
      };
      if (S.data && res.scopedTokens) S.data.scopedTokens = res.scopedTokens;
      await refreshState();
      renderLeaderTokenBadge();
      renderWgMemberPicker();
      renderWorkGroupEditorControls();
      const copied = await copyMcpText(formatMcpCredentialCopy(res));
      toast(copied
        ? `已签发并复制「${label}」MCP 凭证 (${res.maskedToken || '已绑定'})`
        : `已签发「${label}」MCP 凭证 (${res.maskedToken || '已绑定'})`);
      return res;
    } catch (e) {
      toast(e?.message || '签发 MCP 凭证失败', true);
      return null;
    }
  }

  async function issueGroupAllScopedTokens(g) {
    if (!g) return null;
    const ids = [...new Set([g.leaderId, ...(g.memberIds || [])].map(x => String(x || '').trim()).filter(Boolean))];
    if (!ids.length) {
      toast('当前分组尚未选择组长或组员', true);
      return null;
    }
    S.groupBindingBusy = true;
    renderWorkGroupEditorControls();
    const prog = $('oneClickSetupResult');
    if (prog) {
      prog.classList.remove('hidden', 'is-err');
      prog.replaceChildren(el('div', 'wb-token-progress-head', `正在为「${g.name || '当前分组'}」签发 ${ids.length} 个专属 MCP 凭证…`));
    }
    try {
      const res = await callWb('issueGroupScopedTokens', {
        groupId: g.id || '',
        leaderId: g.leaderId || '',
        accountIds: ids
      });
      const results = Array.isArray(res?.results) ? res.results : [];
      if (!S.issuedScopedTokens) S.issuedScopedTokens = {};
      const copyLines = [];
      for (const r of results) {
        if (r && r.ok && r.token && r.accountId) {
          S.issuedScopedTokens[r.accountId] = {
            token: r.token,
            mcpUrl: r.mcpUrl || res?.mcpUrl || '',
            maskedToken: r.maskedToken || ''
          };
          copyLines.push(`${r.label || acctName(r.accountId)} (${r.role === 'leader' ? '组长' : '组员'})\n${formatMcpCredentialCopy(r)}`);
        }
      }
      if (S.data && res?.scopedTokens) S.data.scopedTokens = res.scopedTokens;
      await refreshState();
      const okCnt = results.filter(r => r && r.ok).length;
      const summary = `「${g.name || '本组'}」全员 MCP 凭证签发完成：${okCnt}/${ids.length}`;
      if ($('cfgSaveStatus')) $('cfgSaveStatus').textContent = summary;
      if (prog) {
        prog.classList.remove('hidden', 'is-err');
        prog.replaceChildren(el('div', 'wb-token-progress-head', summary));
        if (results.length) {
          const listEl = el('div', 'wb-token-progress-list');
          for (const r of results) {
            const name = r.label || acctName(r.accountId || '');
            const detail = r.ok ? `🔑 ${r.maskedToken || '已签发'}` : `⚠️ ${r.error || '签发失败'}`;
            listEl.append(el('span', '', `${name}: ${detail}`));
          }
          prog.append(listEl);
        }
      }
      if (copyLines.length) await copyMcpText(copyLines.join('\n\n'));
      toast(copyLines.length ? `${summary}（已复制全部凭证）` : summary, okCnt === 0);
      return res;
    } catch (e) {
      const msg = e?.message || '全员签发 MCP 凭证失败';
      if (prog) {
        prog.classList.remove('hidden');
        prog.classList.add('is-err');
        prog.replaceChildren(el('div', 'wb-token-progress-head', `全员签发失败：${msg}`));
      }
      toast(msg, true);
      return null;
    } finally {
      S.groupBindingBusy = false;
      renderLeaderTokenBadge();
      renderWgMemberPicker();
      renderWorkGroupEditorControls();
    }
  }

  async function revokeOrRotateScopedToken(accountId, g = null) {
    if (!accountId) return;
    const info = getScopedTokenInfo(accountId, g);
    const label = acctName(accountId);
    const ok = await wbConfirm({
      title: '吊销并轮换作用域 Token',
      message: `确定立即吊销「${label}」的火云网关作用域 Token 并轮换新凭证？\n旧 Token 将立刻失效，不会影响其他账号。`,
      okText: '确认吊销/轮换',
      danger: true
    });
    if (!ok) return;
    try {
      await callWb('revokeScopedToken', {
        accountId,
        groupId: (g && g.id) || (info && info.groupId) || '',
        jti: (info && info.jti) || '',
        rotate: true
      });
      await refreshState();
      renderLeaderTokenBadge();
      renderWgMemberPicker();
      toast(`已吊销并轮换「${label}」的作用域 Token`);
    } catch (e) {
      toast(e?.message || '吊销/轮换作用域 Token 失败', true);
    }
  }

  function syncTimestampUi() {
    const pill = $('commentTimePill'), clearBtn = $('clearTimestampBtn'), tog = $('toggleTimestampBtn');
    const on = S.bindTimestamp !== false;
    if (pill) {
      pill.classList.toggle('is-off', !on);
      if (!on) pill.textContent = '无时间戳';
      else pill.textContent = fmtTime(($('theaterVideo') && $('theaterVideo').currentTime) || 0);
    }
    if (clearBtn) clearBtn.classList.toggle('hidden', !on);
    if (tog) {
      tog.classList.toggle('active', on);
      tog.setAttribute('aria-pressed', String(on));
    }
  }

  let toastTimer = null;
  function toast(msg, bad) {
    const t = $('wbToast');
    if (!t) return;
    t.textContent = String(msg || '');
    t.className = 'wb-toast' + (bad ? ' bad' : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
  }

  function allBatches() { return (S.data && S.data.batches) || []; }
  function allAccounts() { return (S.data && S.data.accounts) || []; }
  function acctName(id) {
    const a = allAccounts().find(x => x.id === id);
    return a ? (a.label || a.name || a.id) : (id || '未分配');
  }
  function slotStage(slot) {
    const f = S.data && S.data.fields && S.data.fields[slot.id];
    return (f && f.stage) || slot.stage || 'review';
  }
  function getBatchSlots() {
    const bs = allBatches();
    if (S.batchId === 'all') return bs.flatMap(b => b.slots || []);
    const b = bs.find(x => x.id === S.batchId);
    return (b && b.slots) || [];
  }
  function getFilteredSlots() {
    const list = getBatchSlots();
    return S.stageFilter === 'all' ? list : list.filter(s => slotStage(s) === S.stageFilter);
  }
  function findSlot(id) {
    for (const b of allBatches()) {
      const hit = (b.slots || []).find(s => s.id === id);
      if (hit) return hit;
    }
    return null;
  }
  function curSlot() { return findSlot(S.slotId); }
  function curVersion(slot) {
    if (!slot || !slot.versions || !slot.versions.length) return null;
    const i = Math.max(0, Math.min(S.verIdx, slot.versions.length - 1));
    return slot.versions[i];
  }
  function fmtTime(sec) {
    return PD().formatSMPTE ? PD().formatSMPTE(sec || 0, FPS) : '00:00:00:00';
  }

  function setTheaterDrawerOpen(open) {
    document.body.dataset.drawer = open ? 'open' : 'closed';
    $('toggleLeftBtn')?.setAttribute('aria-pressed', String(Boolean(open)));
    const scrim = $('drawerScrim');
    if (scrim) scrim.classList.toggle('hidden', !open || S.view !== 'theater');
  }

  function switchBatch(batchId) {
    S.batchId = batchId || 'all';
    if (S.view === 'theater') {
      const queue = getFilteredSlots().map(s => s.id);
      S.activeQueue = queue;
      if (queue.length) {
        S.slotId = queue[0];
        S.manualAccountPinned = false;
        const slot = curSlot();
        S.verIdx = slot && slot.versions ? Math.max(0, slot.versions.length - 1) : 0;
        S.rangeStart = null;
        S.rangeEnd = null;
        S.comparing = false;
        if (S.board) { S.board.clear(); syncDrawUndoUi(); }
        setTheaterDrawerOpen(false);
        renderAll();
        loadTheaterMedia();
        return;
      }
      S.slotId = '';
      setTheaterDrawerOpen(false);
    }
    renderAll();
  }

  function openTheater(slotId) {
    S.activeQueue = getFilteredSlots().map(s => s.id);
    if (slotId && !S.activeQueue.includes(slotId)) S.activeQueue.unshift(slotId);
    S.slotId = slotId || S.activeQueue[0] || '';
    S.view = 'theater';
    S.manualAccountPinned = false;
    document.body.dataset.drawer = 'closed';
    const defCollapse = !(S.data && S.data.config && S.data.config.defaultCollapseDrawer === false);
    if (!S.chatPrefSaved && defCollapse) S.chatOpen = false;
    S.comparing = false;
    S.rangeStart = null;
    S.rangeEnd = null;
    S.loopRange = false;
    const slot = curSlot();
    S.autoPlayNext = Boolean(slot && slot.stageType === 'raw');
    S.verIdx = slot && slot.versions ? Math.max(0, slot.versions.length - 1) : 0;
    renderAll();
    loadTheaterMedia({ autoPlay: true });
  }

  function openRawBatchPlayback(batchId, rawIds) {
    if (!rawIds || !rawIds.length) return;
    S.activeQueue = rawIds.slice();
    S.slotId = rawIds[0];
    S.view = 'theater';
    S.manualAccountPinned = false;
    document.body.dataset.drawer = 'closed';
    const defCollapse = !(S.data && S.data.config && S.data.config.defaultCollapseDrawer === false);
    if (!S.chatPrefSaved && defCollapse) S.chatOpen = false;
    S.comparing = false;
    S.rangeStart = null;
    S.rangeEnd = null;
    S.loopRange = false;
    S.autoPlayNext = true;
    const slot = curSlot();
    S.verIdx = slot && slot.versions ? Math.max(0, slot.versions.length - 1) : 0;
    renderAll();
    loadTheaterMedia();
    const vid = $('theaterVideo');
    if (vid) vid.play().catch(() => {});
  }

  function stepQueue(delta) {
    if (!S.activeQueue.length) return;
    const idx = S.activeQueue.indexOf(S.slotId);
    const next = idx < 0 ? 0 : (idx + delta + S.activeQueue.length) % S.activeQueue.length;
    S.slotId = S.activeQueue[next];
    S.manualAccountPinned = false;
    const slot = curSlot();
    S.verIdx = slot && slot.versions ? Math.max(0, slot.versions.length - 1) : 0;
    S.rangeStart = null;
    S.rangeEnd = null;
    S.comparing = false;
    if (S.board) { S.board.clear(); syncDrawUndoUi(); }
    renderAll();
    loadTheaterMedia({ autoPlay: true });
  }

  function batchDateKey(b) {
    if (b && (b.date || b.batchDate)) return String(b.date || b.batchDate).slice(0, 10);
    const raw = String((b && (b.name || b.id)) || '');
    const m1 = raw.match(/(\d{4})[-_/](\d{2})[-_/](\d{2})/);
    if (m1) return `${m1[1]}-${m1[2]}-${m1[3]}`;
    const m2 = raw.match(/(20\d{2})(\d{2})(\d{2})/);
    if (m2) return `${m2[1]}-${m2[2]}-${m2[3]}`;
    const ts = (b && (b.createdAt || b.updatedAt)) || (b && b.slots && b.slots[0] && (b.slots[0].createdAt || b.slots[0].uploadedAt));
    if (ts) {
      const d = new Date(ts);
      if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
    }
    return '未分组';
  }

  function wbConfirm({ title = '确认操作', message = '', okText = '确定', danger = true } = {}) {
    const dlg = $('wbConfirmDialog');
    const titleEl = $('wbConfirmTitle');
    const msgEl = $('wbConfirmMsg');
    const okBtn = $('wbConfirmOkBtn');
    const cancelBtn = $('wbConfirmCancelBtn');
    const closeBtn = $('wbConfirmCloseBtn');
    if (!dlg || !okBtn || !cancelBtn) return Promise.resolve(false);

    if (titleEl) titleEl.textContent = title;
    if (msgEl) msgEl.textContent = message;
    okBtn.textContent = okText;
    okBtn.classList.toggle('wb-btn-danger', !!danger);
    okBtn.classList.toggle('wb-btn-primary', !danger);

    return new Promise(resolve => {
      let settled = false;
      const cleanup = () => {
        okBtn.removeEventListener('click', onOk);
        cancelBtn.removeEventListener('click', onCancel);
        closeBtn?.removeEventListener('click', onCancel);
        dlg.removeEventListener('click', onBackdrop);
        dlg.removeEventListener('cancel', onNativeCancel);
        dlg.removeEventListener('close', onClose);
      };
      const finish = (result) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (dlg.open) dlg.close();
        resolve(result);
      };
      const onOk = () => finish(true);
      const onCancel = () => finish(false);
      const onBackdrop = (e) => { if (e.target === dlg) finish(false); };
      const onNativeCancel = (e) => { e.preventDefault(); finish(false); };
      const onClose = () => finish(false);

      okBtn.addEventListener('click', onOk);
      cancelBtn.addEventListener('click', onCancel);
      closeBtn?.addEventListener('click', onCancel);
      dlg.addEventListener('click', onBackdrop);
      dlg.addEventListener('cancel', onNativeCancel);
      dlg.addEventListener('close', onClose);

      if (typeof dlg.showModal === 'function') {
        if (!dlg.open) dlg.showModal();
      } else {
        dlg.setAttribute('open', '');
      }
      (danger ? cancelBtn : okBtn).focus();
    });
  }

  async function cleanupBatch(b) {
    if (!b || !b.id) return;
    const label = b.name || b.id;
    const ok = await wbConfirm({
      title: '删除批次',
      message: `确定删除批次「${label}」的全部审片视频与批注吗？（仅清理审片台记录，不影响控制台任务）`,
      okText: '确认删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await callWb('cleanupReviewItems', { mode: 'batch', batch: b.id });
      if (S.batchId === b.id) S.batchId = 'all';
      toast(`已删除批次「${label}」`);
      await refreshState(true);
    } catch (e) {
      toast(e.message || '删除批次失败', true);
    }
  }

  async function cleanupSlot(slot) {
    if (!slot || !slot.id) return;
    const label = slot.title || slot.name || slot.id;
    const ok = await wbConfirm({
      title: '删除视频',
      message: `确定从审片台删除视频「${label}」吗？（仅清理审片台记录，不影响控制台任务）`,
      okText: '确认删除',
      danger: true,
    });
    if (!ok) return;
    try {
      const wasCurrent = S.slotId === slot.id;
      const curIdx = S.activeQueue.indexOf(slot.id);
      await callWb('cleanupReviewItems', { mode: 'slots', slotIds: [slot.id] });
      if (wasCurrent) {
        S.activeQueue = S.activeQueue.filter(id => id !== slot.id);
        S.slotId = S.activeQueue[Math.min(curIdx, S.activeQueue.length - 1)] || '';
      }
      toast(`已删除「${label}」`);
      await refreshState(true);
      if (wasCurrent && S.view === 'theater') loadTheaterMedia();
    } catch (e) {
      toast(e.message || '删除视频失败', true);
    }
  }

  async function cleanupApproved() {
    const ok = await wbConfirm({
      title: '清理已审核视频',
      message: '确定清理全部「已审核」视频吗？（仅清理审片台记录，不影响控制台任务）',
      okText: '确认清理',
      danger: false,
    });
    if (!ok) return;
    try {
      await callWb('cleanupReviewItems', { mode: 'approved' });
      toast('已清理全部已审核视频');
      await refreshState(true);
      if (S.view === 'theater' && S.slotId && !findSlot(S.slotId)) {
        S.slotId = S.activeQueue[0] || '';
        loadTheaterMedia();
      }
    } catch (e) {
      toast(e.message || '清理失败', true);
    }
  }

  async function cleanupAllReviewItems() {
    const ok = await wbConfirm({
      title: '一键清空审片台',
      message: '确定一键清空审片台中的全部视频记录吗？（仅清空审片台列表与云端缓存索引，不会删除电脑本地已下载的视频文件）',
      okText: '确认清空',
      danger: true,
    });
    if (!ok) return;
    try {
      await callWb('cleanupReviewItems', { mode: 'all', confirm: true });
      S.batchId = 'all';
      S.slotId = '';
      S.activeQueue = [];
      toast('已清空审片台全部条目');
      await refreshState(true);
      if (S.view === 'theater') loadTheaterMedia();
    } catch (e) {
      toast(e.message || '清空失败', true);
    }
  }

  function renderSidebar() {
    const batches = allBatches();
    const sideSig = `${S.batchId}|${S.sidebarDateFilter}|` + batches.map(b => `${b.id}:${b.name}:${(b.slots || []).map(s => `${s.id}:${slotStage(s)}`).join(',')}`).join('|');
    if (sideSig === renderSigs.sidebar) return;
    renderSigs.sidebar = sideSig;
    const df = $('sidebarDateFilter');
    if (df) {
      const counts = new Map();
      for (const b of batches) {
        const dk = batchDateKey(b);
        counts.set(dk, (counts.get(dk) || 0) + 1);
      }
      const keys = [...counts.keys()].sort((a, b) => (a === '未分组' ? 1 : b === '未分组' ? -1 : b.localeCompare(a)));
      if (S.sidebarDateFilter !== 'all' && !counts.has(S.sidebarDateFilter)) {
        S.sidebarDateFilter = 'all';
      }
      df.replaceChildren();
      const allOpt = el('option', '', `全部任务 (${batches.length} 个批次)`);
      allOpt.value = 'all';
      df.append(allOpt);
      for (const dk of keys) {
        const opt = el('option', '', `${dk} (${counts.get(dk)} 个任务)`);
        opt.value = dk;
        df.append(opt);
      }
      df.value = S.sidebarDateFilter;
    }

    const bl = $('batchList');
    if (!bl) return;
    bl.replaceChildren();
    const makeCard = (id, title, slots, batchObj) => {
      const list = Array.isArray(slots) ? slots : [];
      const total = list.length;
      const approved = list.filter(s => slotStage(s) === 'approved').length;
      const pending = Math.max(0, total - approved);
      const pct = total ? Math.round((approved / total) * 100) : 0;

      const card = el('div', 'wb-batch-card' + (S.batchId === id ? ' active' : ''));
      card.setAttribute('role', 'button');
      card.tabIndex = 0;

      const head = el('div', 'wb-batch-card-head');
      head.append(el('span', 'wb-batch-name', title));
      if (batchObj) {
        const del = el('button', 'wb-batch-del-btn', '🗑');
        del.type = 'button';
        del.title = '删除整批';
        del.setAttribute('aria-label', `删除批次 ${title}`);
        del.addEventListener('click', e => {
          e.stopPropagation();
          cleanupBatch(batchObj);
        });
        head.append(del);
      }

      const bar = el('div', 'wb-batch-progress');
      const fill = el('div', 'wb-batch-progress-fill');
      fill.style.width = `${pct}%`;
      bar.append(fill);

      const foot = el('div', 'wb-batch-card-foot');
      foot.append(el('span', '', `${total} 条`), el('span', '', `待审 ${pending} · 已审 ${approved}`));

      card.append(head, bar, foot);
      card.addEventListener('click', () => {
        if (window.getSelection && String(window.getSelection()).trim()) return;
        switchBatch(id);
      });
      card.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          switchBatch(id);
        }
      });
      return card;
    };

    const allSlots = batches.reduce((acc, b) => acc.concat(b.slots || []), []);
    bl.append(makeCard('all', '全部批次', allSlots, null));
    const visibleBatches = S.sidebarDateFilter === 'all'
      ? batches
      : batches.filter(b => batchDateKey(b) === S.sidebarDateFilter);
    for (const b of visibleBatches) {
      bl.append(makeCard(b.id, b.name || b.id, b.slots || [], b));
    }
  }

  function renderCards() {
    const list = getFilteredSlots();
    const base = getBatchSlots();
    const cardsSig = `${S.batchId}|${S.stageFilter}|` + base.map(s => `${s.id}:${slotStage(s)}`).join(',') + '|' + list.map(s => `${s.id}:${slotStage(s)}:${s.versions ? s.versions.length : 0}:${((S.data && S.data.comments && S.data.comments[s.id]) || []).filter(c => !c.resolved).length}`).join(',');
    if (cardsSig === renderSigs.cards) return;
    renderSigs.cards = cardsSig;
    const sf = $('stageFilters');
    if (sf) {
      sf.replaceChildren();
      const counts = { all: base.length, review: 0, needs_fix: 0, approved: 0 };
      for (const s of base) counts[slotStage(s)] = (counts[slotStage(s)] || 0) + 1;
      for (const [k, label] of [['all', '全部'], ['review', '待审核'], ['needs_fix', '待返修'], ['approved', '已审核']]) {
        const b = el('button', 'wb-filter-btn' + (S.stageFilter === k ? ' active' : ''), `${label} (${counts[k] || 0})`);
        b.type = 'button';
        b.addEventListener('click', () => { S.stageFilter = k; renderCards(); });
        sf.append(b);
      }
    }
    const grid = $('cardGrid');
    if (!grid) return;
    grid.replaceChildren();
    if ($('assetCountLabel')) $('assetCountLabel').textContent = `${list.length} 个资产`;
    if ($('batchApproveBtn')) $('batchApproveBtn').classList.toggle('hidden', !list.length);
    if (!list.length) {
      grid.append(makeEmptyState(
        ['M2 7a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z', 'M10 9l5 3-5 3z'],
        '尚无云端成片',
        '组员合成视频直传火云后会自动出现在这里，也可点击右上角「刷新云端成片」。'
      ));
      return;
    }
    const rawList = list.filter(s => (s.stageType || (s.versions && s.versions[s.versions.length - 1]?.stageType)) === 'raw');
    const finalList = list.filter(s => !rawList.includes(s));

    const appendCard = (slot) => {
      const latest = (slot.versions && slot.versions[slot.versions.length - 1]) || {};
      const st = slotStage(slot);
      const stageType = slot.stageType || latest.stageType || 'final';
      const isRaw = stageType === 'raw';
      const plat = slot.platform || latest.platform || '';
      const hasLocal = Boolean(latest.localPath || slot.localPath);
      const card = el('article', 'wb-card');
      const poster = el('div', 'wb-card-poster');
      const img = el('img', 'wb-card-img');
      img.alt = '';
      img.onload = () => {
        img.classList.add('is-loaded');
        img.classList.toggle('is-landscape', Boolean(img.naturalWidth && img.naturalHeight && img.naturalWidth > img.naturalHeight));
      };
      const { primary: mediaPrimary, fallback: mediaFallback } = resolveMediaUrls(slot, latest);
      const posterKey = `${slot.id}_v${slot.versions ? slot.versions.length : 1}`;
      const dbRec = MediaThumbDB.get(posterKey);
      const initPoster = latest.posterUrl || (dbRec && dbRec.poster) || getCachedPoster(posterKey);
      const initSprite = latest.spriteUrl || (dbRec && dbRec.sprite) || '';
      const initDur = latest.duration || (dbRec && dbRec.duration) || 0;
      if (initPoster) {
        img.src = initPoster;
        img.classList.add('is-loaded');
      }
      poster.append(img);
      poster.append(el('div', 'wb-hover-scrub'), el('div', 'wb-hover-time', '00:00:00:00'));

      const cCnt = ((S.data && S.data.comments && S.data.comments[slot.id]) || []).filter(c => !c.resolved).length;
      const stPill = el('span', 'wb-card-status-pill');
      const stTxt = st === 'approved' ? '已通过' : (cCnt ? `${cCnt}条待改` : (STAGES[st] || '待审核'));
      stPill.append(el('span', `wb-status-dot stage-${st}`), el('span', '', stTxt));
      poster.append(stPill);
      poster.append(el('span', 'wb-ver-pill', `v${slot.versions ? slot.versions.length : 1}`));
      if (isRaw) poster.append(el('span', 'wb-stage-tag is-raw', plat ? `未剪辑生片 · ${plat}` : '未剪辑生片'));
      if (latest.expired) poster.append(el('span', 'wb-expired-pill', '3天云缓存已释放'));
      let scrubHandle = null;
      if (PD().attachHoverScrub && !latest.expired) {
        const cloudSrc = mediaFallback || (mediaPrimary && !mediaPrimary.startsWith('http://127.0.0.1') ? mediaPrimary : '');
        scrubHandle = PD().attachHoverScrub(poster, {
          spriteUrl: initSprite,
          spriteCols: latest.spriteUrl ? 5 : 4,
          spriteRows: latest.spriteUrl ? 5 : 4,
          videoUrl: mediaPrimary || mediaFallback || '',
          resolveVideoUrl: () => (cloudSrc && getCachedBlobUrl(cloudSrc)) || mediaPrimary || mediaFallback || '',
          duration: initDur,
          fps: FPS,
        });
      }
      if (!latest.expired && (mediaPrimary || mediaFallback) && (!initPoster || !initSprite)) {
        enqueuePosterExtract(
          posterKey,
          mediaPrimary || mediaFallback,
          initPoster ? null : dataUrl => { img.src = dataUrl; },
          (scrubHandle && !initSprite) ? patch => scrubHandle.update(patch) : null,
          Boolean(initSprite)
        );
      }
      poster.addEventListener('click', () => openTheater(slot.id));
      const foot = el('div', 'wb-card-overlay-foot');
      foot.append(el('div', 'wb-card-overlay-title', slot.title || slot.name || slot.id));
      poster.append(foot);
      const delBtn = el('button', 'wb-card-del-btn', '🗑');
      delBtn.type = 'button';
      delBtn.title = '删除此视频';
      delBtn.setAttribute('aria-label', `删除视频 ${slot.title || slot.name || slot.id}`);
      delBtn.addEventListener('click', e => {
        e.stopPropagation();
        cleanupSlot(slot);
      });
      poster.append(delBtn);
      card.append(poster);
      grid.append(card);
    };

    if (rawList.length) {
      const byBatch = new Map();
      for (const s of rawList) {
        const b = s.batchId || '默认批次';
        if (!byBatch.has(b)) byBatch.set(b, []);
        byBatch.get(b).push(s);
      }
      for (const [bName, items] of byBatch.entries()) {
        items.sort((a, b) => String(a.slotKey || a.id).localeCompare(String(b.slotKey || b.id), undefined, { numeric: true }));
        const hdr = el('div', 'wb-raw-group-head');
        hdr.append(el('strong', '', `未剪辑生片 · ${bName}（${items.length} 条）`));
        const playAllBtn = el('button', 'wb-btn-xs wb-btn-primary', '▶ 连播初审');
        playAllBtn.type = 'button';
        playAllBtn.addEventListener('click', () => openRawBatchPlayback(bName, items.map(x => x.id)));
        hdr.append(playAllBtn);
        grid.append(hdr);
        for (const s of items) appendCard(s);
      }
    }
    for (const s of finalList) appendCard(s);
  }

  function resolveMediaUrls(slot, v) {
    if (!v) return { primary: '', fallback: '' };
    const cloudUrl = v.cloudVideoUrl || v.videoUrl || v.url || '';
    const lp = v.localPath || (slot && slot.localPath) || '';
    if (lp) {
      const port = (S.data && S.data.helperPort) || 19773;
      const extOrigin = (typeof browser !== 'undefined' && browser.runtime && browser.runtime.getURL)
        ? browser.runtime.getURL('').replace(/\/+$/, '')
        : location.origin;
      const localUrl = `http://127.0.0.1:${port}/video?path=${encodeURIComponent(lp)}&ext=${encodeURIComponent(extOrigin)}`;
      return { primary: localUrl, fallback: cloudUrl };
    }
    return { primary: cloudUrl, fallback: '' };
  }

  function syncVideoAspect(vid) {
    const frame = $('mainPlayerWrap');
    if (!frame || !vid) return;
    const vw = vid.videoWidth || 0, vh = vid.videoHeight || 0;
    const isLand = vw > 0 && vh > 0 && vw > vh;
    frame.classList.toggle('is-landscape', isLand);
    document.body.dataset.landscape = isLand ? '1' : '0';
    frame.style.aspectRatio = isLand ? `${vw} / ${vh}` : '9 / 16';
    if (S.board) S.board.resize();
  }

  function scheduleAdjacentPrefetch(curSlotObj, excludeUrl) {
    const curIdx = S.activeQueue.indexOf(curSlotObj && curSlotObj.id);
    if (curIdx < 0) return;
    const urls = [];
    for (const offset of [1, 2, -1]) {
      const adj = findSlot(S.activeQueue[curIdx + offset]);
      const av = adj && adj.versions && adj.versions[adj.versions.length - 1];
      const aUrl = av && !av.expired && (av.cloudVideoUrl || av.videoUrl || av.url);
      if (aUrl && aUrl !== excludeUrl) {
        preloadRangeUrl(aUrl);
        urls.push(aUrl);
      }
    }
    enqueuePrefetch(urls);
  }

  function syncLoopbackCors(mediaEl, u) {
    if (!mediaEl) return;
    if (/^http:\/\/(?:127\.0\.0\.1|localhost):\d+\//i.test(String(u || ''))) mediaEl.crossOrigin = 'anonymous';
    else mediaEl.removeAttribute('crossOrigin');
  }

  function loadTheaterMedia(opts = {}) {
    const slot = curSlot(), v = curVersion(slot), vid = $('theaterVideo'), emp = $('playerEmpty');
    if (!vid) return;
    const gen = ++loadMediaGen;
    abortAllPrefetch();
    const { primary, fallback } = resolveMediaUrls(slot, v);
    if (!v || (v.expired && !primary) || (!primary && !fallback)) {
      mainVideoBuffering = false;
      activeMainCloudUrl = '';
      vid.oncanplay = null;
      vid.removeAttribute('src'); vid.load();
      syncVideoAspect(vid);
      if (emp) {
        emp.hidden = false;
        emp.classList.remove('hidden');
        const txtSpan = emp.querySelector('span:last-child');
        if (txtSpan) txtSpan.textContent = v && v.expired ? '3天云缓存已释放' : '暂无可播放成片';
      }
      return;
    }
    if (emp) { emp.hidden = true; emp.classList.add('hidden'); }
    const cloudSrc = fallback || (!primary.startsWith('http://127.0.0.1') ? primary : '');
    const blobHit = cloudSrc ? getCachedBlobUrl(cloudSrc) : '';
    const applySource = (targetUrl, isLocalBlob) => {
      if (gen !== loadMediaGen) return;
      activeMainCloudUrl = isLocalBlob ? '' : cloudSrc;
      mainVideoBuffering = !isLocalBlob;
      let pendingAutoPlay = Boolean(opts && opts.autoPlay);
      vid.onloadedmetadata = () => syncVideoAspect(vid);
      vid.oncanplay = () => {
        mainVideoBuffering = false;
        if (pendingAutoPlay) {
          pendingAutoPlay = false;
          vid.play().catch(() => {});
        }
        if (theaterCanplayTimer) clearTimeout(theaterCanplayTimer);
        theaterCanplayTimer = setTimeout(() => scheduleAdjacentPrefetch(slot, activeMainCloudUrl), 400);
      };
      vid.onerror = fallback && targetUrl !== fallback ? () => {
        vid.onerror = null;
        syncLoopbackCors(vid, fallback);
        vid.src = fallback;
        vid.load();
        vid.play().catch(() => {});
      } : () => { mainVideoBuffering = false; };
      if (vid.src !== targetUrl) { syncLoopbackCors(vid, targetUrl); vid.src = targetUrl; vid.load(); }
      if (opts && opts.autoPlay) vid.play().catch(() => {});
      if (isLocalBlob) {
        if (theaterCanplayTimer) clearTimeout(theaterCanplayTimer);
        theaterCanplayTimer = setTimeout(() => scheduleAdjacentPrefetch(slot, ''), 400);
      }
    };
    vid.preload = 'metadata';
    if (blobHit) {
      applySource(blobHit, true);
    } else {
      applySource(primary || fallback, false);
    }
    vid.playbackRate = SPEEDS[S.speedIdx] || 1;
    vid.loop = Boolean(S.loopRange && S.rangeStart == null);
    const leftWrap = $('compareLeftWrap'), leftVid = $('compareVideoLeft');
    if (leftWrap && leftVid) {
      const canCmp = S.comparing && slot.versions.length > 1;
      leftWrap.hidden = !canCmp;
      if (canCmp) {
        const prevIdx = S.verIdx > 0 ? S.verIdx - 1 : 0;
        const lv = slot.versions[prevIdx];
        const lurl = lv && (lv.cloudVideoUrl || lv.videoUrl || lv.url);
        if (lurl && leftVid.src !== lurl) { syncLoopbackCors(leftVid, lurl); leftVid.src = lurl; leftVid.load(); }
      }
    }
    if (S.board) S.board.resize();
  }

  function renderTheater() {
    const slot = curSlot();
    const strip = $('filmstrip');
    const stripSig = `${S.slotId}|` + S.activeQueue.map(id => {
      const s = findSlot(id);
      return `${id}:${s ? (s.versions ? s.versions.length : 0) : 0}:${s ? (s.title || s.name || '') : ''}`;
    }).join(',');
    if (strip && stripSig !== renderSigs.filmstrip) {
      renderSigs.filmstrip = stripSig;
      strip.replaceChildren();
      S.activeQueue.forEach((id, qIdx) => {
        const s = findSlot(id);
        if (!s) return;
        const latest = (s.versions && s.versions[s.versions.length - 1]) || {};
        const item = el('button', 'wb-film-item' + (id === S.slotId ? ' active' : ''));
        item.type = 'button';
        item.title = s.title || s.name || s.id;
        const im = el('img', 'wb-film-img');
        im.alt = s.title || s.name || s.id;
        const posterKey = `${s.id}_v${s.versions ? s.versions.length : 1}`;
        const pSrc = latest.posterUrl || getCachedPoster(posterKey);
        if (pSrc) {
          im.src = pSrc;
        } else if (!latest.expired) {
          const { primary, fallback } = resolveMediaUrls(s, latest);
          if (primary || fallback) enqueuePosterExtract(posterKey, primary || fallback, dataUrl => { im.src = dataUrl; }, null, true);
        }
        item.append(im, el('span', 'wb-film-idx', String(qIdx + 1).padStart(2, '0')));
        item.append(el('span', 'wb-film-lbl', s.title || s.name || s.id));
        item.addEventListener('click', () => {
          S.slotId = id;
          S.manualAccountPinned = false;
          S.verIdx = s.versions ? Math.max(0, s.versions.length - 1) : 0;
          if (S.board) { S.board.clear(); syncDrawUndoUi(); }
          renderAll(); loadTheaterMedia({ autoPlay: true });
        });
        strip.append(item);
      });
    }
    const vers = (slot && slot.versions) || [];
    const hasMultiVer = vers.length >= 2;
    const vs = $('versionStrip');
    if (vs) {
      vs.replaceChildren();
      vs.classList.toggle('hidden', !hasMultiVer);
      if (hasMultiVer) {
        vers.forEach((v, idx) => {
          const b = el('button', 'wb-ver-btn' + (idx === S.verIdx ? ' active' : ''), `v${idx + 1}`);
          b.type = 'button';
          b.addEventListener('click', () => { S.verIdx = idx; renderTheater(); loadTheaterMedia(); });
          vs.append(b);
        });
      }
    }
    if ($('compareToggleBtn')) {
      $('compareToggleBtn').classList.toggle('hidden', !hasMultiVer);
      $('compareToggleBtn').classList.toggle('active', S.comparing);
    }
    const sbBtn = $('theaterStageBadgeBtn');
    if (sbBtn && slot) {
      const st = slotStage(slot);
      sbBtn.className = `wb-stage-badge-btn stage-${st}`;
      sbBtn.textContent = STAGES[st] || st;
    }
    if ($('loopRangeBtn')) {
      $('loopRangeBtn').classList.toggle('active', S.loopRange);
      $('loopRangeBtn').setAttribute('aria-checked', String(Boolean(S.loopRange)));
    }
    if ($('autoPlayNextBtn')) {
      $('autoPlayNextBtn').classList.toggle('active', Boolean(S.autoPlayNext));
      $('autoPlayNextBtn').setAttribute('aria-checked', String(Boolean(S.autoPlayNext)));
    }
    renderTimelineMarkers();
  }

  function renderTimelineMarkers() {
    const dots = $('tlCommentDots'), vid = $('theaterVideo');
    if (!dots) return;
    dots.replaceChildren();
    const dur = (vid && vid.duration) || 0;
    const list = (S.slotId && S.data && S.data.comments && S.data.comments[S.slotId]) || [];
    if (dur > 0) {
      for (const c of list) {
        const d = el('button', 'wb-tl-dot' + (c.resolved ? ' resolved' : ''));
        d.type = 'button';
        d.style.left = `${Math.max(0, Math.min(100, (c.timeSec / dur) * 100))}%`;
        d.title = `${c.frameCode || fmtTime(c.timeSec)} ${c.text || ''}`;
        d.addEventListener('click', e => { e.stopPropagation(); seekToComment(c); });
        dots.append(d);
      }
    }
    const bar = $('tlRangeBar');
    if (bar) {
      const hasRange = S.rangeStart != null && S.rangeEnd != null && dur > 0;
      bar.hidden = !hasRange;
      if (hasRange) {
        const a = Math.min(S.rangeStart, S.rangeEnd), b = Math.max(S.rangeStart, S.rangeEnd);
        bar.style.left = `${(a / dur) * 100}%`;
        bar.style.width = `${Math.max(1, ((b - a) / dur) * 100)}%`;
      }
    }
  }

  function setDrawBarOpen(open, isAuto = false) {
    const bar = $('drawBar');
    const norm = $('composerNormalBar');
    const btn = $('toggleDrawBarBtn');
    if (bar) bar.classList.toggle('hidden', !open);
    if (norm) norm.classList.toggle('hidden', Boolean(open));
    S.drawBarAutoOpened = open ? Boolean(isAuto) : false;
    btn?.classList.toggle('active', Boolean(open));
    btn?.setAttribute('aria-pressed', String(Boolean(open)));
  }

  function syncDrawUndoUi() {
    const cnt = S.board ? S.board.getShapes().length : 0;
    const has = cnt > 0;
    $('stageDrawQuickBar')?.classList.toggle('hidden', !has);
    $('composerDrawBadge')?.classList.toggle('hidden', !has);
    if ($('composerDrawCount')) $('composerDrawCount').textContent = `${cnt}处`;
    const drawBar = $('drawBar');
    if (drawBar) {
      if (has && drawBar.classList.contains('hidden')) {
        setDrawBarOpen(true, true);
      } else if (!has && S.drawBarAutoOpened && !drawBar.classList.contains('hidden')) {
        setDrawBarOpen(false, false);
      }
    }
  }

  function seekToComment(c) {
    const vid = $('theaterVideo');
    if (vid && typeof c.timeSec === 'number') { vid.pause(); vid.currentTime = c.timeSec; }
    if (S.board) { S.board.setShapes(Array.isArray(c.shapes) ? c.shapes : []); syncDrawUndoUi(); }
    if (S.bindTimestamp !== false && $('commentTimePill') && (c.frameCode || typeof c.timeSec === 'number')) {
      $('commentTimePill').textContent = c.frameCode || fmtTime(c.timeSec || 0);
    }
  }

  function fmtRelativeAge(ts) {
    const t = typeof ts === 'number' ? ts : (ts ? Date.parse(ts) : 0);
    if (!t || Number.isNaN(t)) return '刚刚';
    const diff = Math.max(0, Math.floor((Date.now() - t) / 1000));
    if (diff < 60) return '刚刚';
    if (diff < 3600) return `${Math.floor(diff / 60)}分钟前`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}小时前`;
    return `${Math.floor(diff / 86400)}天前`;
  }

  function renderInspector() {
    const cl = $('commentList');
    const raw = (S.slotId && S.data && S.data.comments && S.data.comments[S.slotId]) || [];
    const unresolvedCount = raw.filter(c => !c.resolved).length;
    const origBtn = $('pushToOriginBtn'), leadBtn = $('pushToLeaderBtn');
    const slot = curSlot();
    const originName = slot && slot.originAccountId ? acctName(slot.originAccountId) : '';
    if (origBtn) {
      const lbl = origBtn.querySelector('span') || origBtn;
      lbl.textContent = originName
        ? (unresolvedCount ? `发给 ${originName} 修改 (${unresolvedCount})` : `发给 ${originName} 修改`)
        : (unresolvedCount ? `发给原制作修改 (${unresolvedCount})` : '发给原制作修改');
    }
    if (leadBtn) {
      const grpLeaderId = resolveSlotGroupLeaderId(slot);
      const hasLeader = Boolean(grpLeaderId);
      leadBtn.classList.toggle('hidden', !hasLeader);
      const lbl = leadBtn.querySelector('span') || leadBtn;
      lbl.textContent = unresolvedCount ? `转交组长重派 (${unresolvedCount})` : '转交组长重派';
    }

    const filterCounts = { all: raw.length, pending: 0, ai_done_pending_review: 0, blocked: 0, confirmed: 0 };
    for (const c of raw) {
      const st = c.resolved ? 'confirmed' : (c.aiStatus || 'pending');
      if (filterCounts[st] !== undefined) filterCounts[st]++;
    }
    document.querySelectorAll('[data-cfcount]').forEach(sp => {
      const k = sp.dataset.cfcount;
      sp.textContent = String(filterCounts[k] || 0);
    });
    const filterNames = {
      all: '所有批注',
      pending: '待修改',
      ai_done_pending_review: 'AI 已改好 · 待复审',
      blocked: '卡住待确认',
      confirmed: '已确认通过',
    };
    if ($('commentFilterLabel')) $('commentFilterLabel').textContent = filterNames[S.commentFilter] || '所有批注';

    const q = (S.commentSearch || '').trim().toLowerCase();
    const list = raw.filter(c => {
      const st = c.resolved ? 'confirmed' : (c.aiStatus || 'pending');
      if (S.commentFilter === 'open' || S.commentFilter === 'unresolved') {
        if (c.resolved) return false;
      } else if (S.commentFilter !== 'all' && st !== S.commentFilter) {
        return false;
      }
      if (S.commentAttrFilter === 'shapes' && !(Array.isArray(c.shapes) && c.shapes.length > 0)) return false;
      if (S.commentAttrFilter === 'unresolved' && c.resolved) return false;
      if (S.commentAttrFilter === 'timestamp' && !(c.timeSec != null || Boolean(c.frameCode || c.timecode))) return false;
      if (q) {
        const hay = `${c.text || ''} ${c.frameCode || ''} ${c.timecode || ''} ${c.aiNote || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (S.commentSort === 'oldest') return (a.createdAt || 0) - (b.createdAt || 0);
      if (S.commentSort === 'newest') return (b.createdAt || 0) - (a.createdAt || 0);
      if (S.commentSort === 'confirmed') {
        if (Boolean(a.resolved) !== Boolean(b.resolved)) return a.resolved ? -1 : 1;
        return (b.createdAt || 0) - (a.createdAt || 0);
      }
      const ta = typeof a.timeSec === 'number' ? a.timeSec : 1e9;
      const tb = typeof b.timeSec === 'number' ? b.timeSec : 1e9;
      if (ta !== tb) return ta - tb;
      return (a.createdAt || 0) - (b.createdAt || 0);
    });

    if ($('commentCountBadge')) $('commentCountBadge').textContent = String(list.length);
    syncTimestampUi();
    const inspSig = `${S.slotId}|${S.commentFilter}|${S.commentAttrFilter}|${S.commentSort}|${S.commentSearch}|${slot ? slotStage(slot) : ''}|${originName}|`
      + list.map(c => `${c.id}:${c.resolved}:${c.aiStatus}:${c.sentAt || 0}:${c.text}:${(c.replies || []).length}`).join('|');
    if (inspSig === renderSigs.inspector) return;
    renderSigs.inspector = inspSig;
    if (cl) {
      cl.replaceChildren();
      if (!list.length) {
        cl.append(makeEmptyState(
          ['M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z'],
          '尚无批注',
          '拖动画面即可直接框选标注（自动带 ①②③ 坐标），或在下方输入批注。'
        ));
      }
      const stLabels = {
        pending: '待发送',
        in_progress: '已发给 Muse',
        ai_done_pending_review: '待复审',
        confirmed: '已通过',
        blocked: '卡住'
      };
      list.forEach((c, cIdx) => {
        const item = el('div', 'wb-comment-card' + (c.resolved ? ' resolved' : ''));
        const head = el('div', 'wb-comment-head');
        const headLeft = el('div', 'wb-comment-head-left');
        headLeft.append(el('span', 'wb-comment-num', `#${cIdx + 1}`), el('span', 'wb-comment-age', fmtRelativeAge(c.createdAt)));
        const headRight = el('div', 'wb-comment-head-right');
        const aiSt = c.resolved ? 'confirmed' : (c.aiStatus === 'blocked' || c.aiStatus === 'ai_done_pending_review' ? c.aiStatus : ((c.sentAt || c.aiStatus === 'in_progress') ? 'in_progress' : 'pending'));
        const stPill = el('span', `wb-comment-st is-${aiSt}`);
        stPill.append(el('span', 'wb-st-dot'), el('span', '', stLabels[aiSt] || '待发送'));
        headRight.append(stPill);
        if ((c.round || 1) > 1) headRight.append(el('span', 'wb-comment-round', `第${c.round}轮`));
        head.append(headLeft, headRight);

        const hasTc = c.timeSec != null || Boolean(c.frameCode || c.timecode);
        const tc = !hasTc
          ? '全局'
          : (c.endSec != null ? `${c.frameCode || c.timecode || fmtTime(c.timeSec)} - ${fmtTime(c.endSec)}` : (c.frameCode || c.timecode || fmtTime(c.timeSec)));
        const bodyRow = el('div', 'wb-comment-body-row');
        bodyRow.append(el('span', 'wb-comment-tc' + (hasTc ? '' : ' is-global'), tc));
        bodyRow.append(el('span', 'wb-comment-text', c.text || ''));
        item.append(head, bodyRow);

        if (c.aiNote) {
          const who = c.aiExecutor ? `[${c.aiExecutor}] ` : '';
          item.append(el('div', 'wb-comment-ai-note', `${who}${c.aiNote}`));
        }

        const footRow = el('div', 'wb-comment-foot-row');
        const thumbSrc = resolveImgSrc(c.previewDataUrl || (Array.isArray(c.images) && c.images[0]));
        if (thumbSrc) {
          const im = el('img', 'wb-comment-thumb');
          im.src = thumbSrc;
          im.alt = tc;
          im.title = '点击查看高清大图';
          im.addEventListener('click', e => {
            e.stopPropagation();
            openLightbox(thumbSrc);
          });
          footRow.append(im);
        }

        const footAct = el('div', 'wb-comment-foot-actions');
        const isDone = aiSt === 'confirmed' || c.resolved;
        const okBtn = el('button', 'wb-comment-circle-btn' + (isDone ? ' is-done' : ''), '✓');
        okBtn.type = 'button';
        okBtn.title = isDone ? '撤销通过（重开再改）' : '确认通过';
        okBtn.addEventListener('click', async e => {
          e.stopPropagation();
          await callWb(isDone ? 'reopenComment' : 'confirmComment', { slotId: S.slotId, commentId: c.id });
          refreshState();
        });

        const delBtn = el('button', 'wb-comment-circle-btn wb-comment-del-btn', '🗑');
        delBtn.type = 'button';
        delBtn.title = '删除批注';
        delBtn.setAttribute('aria-label', '删除批注');
        delBtn.addEventListener('click', async e => {
          e.stopPropagation();
          await callWb('deleteComment', { slotId: S.slotId, commentId: c.id });
          refreshState();
        });
        if (c.sentAt && !isDone) {
          const resendBtn = el('button', 'wb-comment-circle-btn', '↻');
          resendBtn.type = 'button';
          resendBtn.title = '重发此条给 Muse';
          resendBtn.setAttribute('aria-label', '重发此条给 Muse');
          resendBtn.addEventListener('click', async e => {
            e.stopPropagation();
            await pushCommentsToMuse('origin', [c]);
          });
          footAct.append(resendBtn);
        }
        footAct.append(okBtn, delBtn);
        footRow.append(footAct);
        item.append(footRow);

        item.addEventListener('click', () => seekToComment(c));
        cl.append(item);
      });
    }
  }

  function getTeamRoles() {
    const cfg = (S.data && S.data.config) || {};
    const out = [];
    const seen = new Set();
    const pushRole = (id, role, alias, groupTag) => {
      const k = String(id || '').trim();
      if (!k || seen.has(k)) return;
      seen.add(k);
      out.push({
        id: k,
        role,
        alias: String(alias || '').trim() || acctName(k),
        groupTag: String(groupTag || '').trim()
      });
    };
    if (cfg.leaderId) pushRole(cfg.leaderId, 'leader', '', '');
    if (cfg.backupLeaderId) pushRole(cfg.backupLeaderId, 'backup', '', '');
    const memList = Array.isArray(cfg.members) ? cfg.members : [];
    for (const m of memList) {
      if (m && m.id) pushRole(m.id, 'member', m.alias, m.groupTag);
    }
    for (const id of (Array.isArray(cfg.memberIds) ? cfg.memberIds : [])) {
      pushRole(id, 'member', '', '');
    }
    return out;
  }

  const mentionState = { open: false, items: [], idx: 0, start: 0, end: 0 };

  function autoResizeChatInput(ta) {
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(110, Math.max(44, ta.scrollHeight))}px`;
  }

  function closeMentionPopup() {
    mentionState.open = false;
    mentionState.items = [];
    const pop = $('mentionPopup');
    if (pop) { pop.classList.add('hidden'); pop.replaceChildren(); }
  }

  function applyMentionItem(item) {
    const inp = $('chatInput');
    if (!inp || !item) return closeMentionPopup();
    const v = inp.value;
    const before = v.slice(0, mentionState.start);
    const after = v.slice(mentionState.end);
    const ins = `@${item.alias} `;
    inp.value = before + ins + after;
    const pos = before.length + ins.length;
    try { inp.setSelectionRange(pos, pos); } catch (_) {}
    autoResizeChatInput(inp);
    inp.focus();
    closeMentionPopup();
  }

  function renderMentionPopup() {
    const pop = $('mentionPopup');
    if (!pop) return;
    if (!mentionState.open || !mentionState.items.length) {
      pop.classList.add('hidden');
      pop.replaceChildren();
      return;
    }
    pop.classList.remove('hidden');
    pop.replaceChildren();
    mentionState.items.forEach((item, i) => {
      const btn = el('button', 'wb-mention-item' + (i === mentionState.idx ? ' active' : ''));
      btn.type = 'button';
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', String(i === mentionState.idx));
      btn.append(el('span', 'wb-mention-name', `@${item.alias}`));
      const roleLabel = item.role === 'leader' ? '★ 组长' : item.role === 'backup' ? '副组长' : '组员';
      btn.append(el('span', 'wb-mention-role' + (item.role === 'leader' ? ' is-leader' : ''), roleLabel));
      btn.addEventListener('mousedown', e => { e.preventDefault(); applyMentionItem(item); });
      pop.append(btn);
    });
    pop.querySelector('.wb-mention-item.active')?.scrollIntoView({ block: 'nearest' });
  }

  function updateMentionFromInput() {
    const inp = $('chatInput');
    if (!inp) return closeMentionPopup();
    const pos = typeof inp.selectionStart === 'number' ? inp.selectionStart : inp.value.length;
    const before = inp.value.slice(0, pos);
    const m = /(?:^|[\s\n])@([^\s@]*)$/.exec(before);
    if (!m) return closeMentionPopup();
    const q = (m[1] || '').toLowerCase();
    const atOffset = before.lastIndexOf('@');
    const roles = getTeamRoles().filter(r => !q || r.alias.toLowerCase().includes(q) || r.groupTag.toLowerCase().includes(q));
    if (!roles.length) return closeMentionPopup();
    mentionState.open = true;
    mentionState.items = roles;
    mentionState.idx = 0;
    mentionState.start = atOffset;
    mentionState.end = pos;
    renderMentionPopup();
  }

  function renderRolePicker(roles) {
    const lbl = $('rolePickerLabel'), dot = $('rolePickerDot'), menu = $('rolePickerMenu');
    const cur = roles.find(r => r.id === S.activeAccountId) || roles[0] || null;
    if (lbl) {
      if (!cur) {
        lbl.textContent = 'AI 助手 · 未配置角色';
      } else {
        const prefix = cur.role === 'leader' ? '★ 组长' : (cur.role === 'backup' ? '副组长' : 'AI 助手');
        lbl.textContent = `${prefix} · ${cur.alias}`;
      }
    }
    if (dot) dot.classList.toggle('on', Boolean(cur && hasBoundToken(cur.id)));
    if (!menu) return;
    menu.replaceChildren();
    if (!roles.length) {
      menu.append(el('div', 'wb-muted', '尚未配置团队角色，请点右上角「设置」'));
      return;
    }
    const cfg = (S.data && S.data.config) || {};
    const wgs = Array.isArray(cfg.workGroups) ? cfg.workGroups : [];
    const unread = (S.data && S.data.unread) || {};
    const byGroup = new Map();
    const usedIds = new Set();
    for (const g of wgs) {
      const gName = g.name || g.id || '工作分组';
      const items = [];
      if (g.leaderId) {
        items.push({ id: g.leaderId, alias: acctName(g.leaderId), role: 'leader' });
        usedIds.add(g.leaderId);
      }
      for (const mid of (g.memberIds || [])) {
        if (!mid || mid === g.leaderId) continue;
        items.push({ id: mid, alias: acctName(mid), role: 'member' });
        usedIds.add(mid);
      }
      if (items.length) byGroup.set(gName, items);
    }
    if (!wgs.length) {
      const acctMap = new Map(allAccounts().map(a => [a.id, a]));
      for (const r of roles) {
        if (usedIds.has(r.id)) continue;
        const acct = acctMap.get(r.id);
        const grp = r.groupTag || (acct && acct.groupName) || '未分组';
        if (!byGroup.has(grp)) byGroup.set(grp, []);
        byGroup.get(grp).push(r);
      }
    }
    if (!byGroup.size) {
      menu.append(el('div', 'wb-muted', '尚未在工作分组中配置账号，请点右上角「设置」'));
      return;
    }
    for (const [grpName, items] of byGroup.entries()) {
      menu.append(el('div', 'wb-role-pick-group', grpName));
      for (const r of items) {
        const btn = el('button', 'wb-role-pick-item' + (r.id === S.activeAccountId ? ' active' : ''));
        btn.type = 'button';
        btn.setAttribute('role', 'option');
        btn.setAttribute('aria-selected', String(r.id === S.activeAccountId));
        const left = el('span', 'wb-role-pick-left');
        const td = el('span', 'wb-tok-dot' + (hasBoundToken(r.id) ? ' on' : ''));
        const tag = r.role === 'leader' ? '★ ' : (r.role === 'backup' ? '备 ' : '');
        left.append(td, el('span', '', `${tag}${r.alias}`));
        btn.append(left);
        if (unread[r.id]) btn.append(el('span', 'wb-tok-badge', '未读'));
        btn.addEventListener('click', () => {
          S.activeAccountId = r.id;
          S.manualAccountPinned = true;
          menu.classList.add('hidden');
          $('rolePickerBtn')?.setAttribute('aria-expanded', 'false');
          renderChat();
        });
        menu.append(btn);
      }
    }
  }

  async function copyTextToClipboard(text, okMsg = '已复制到剪贴板') {
    const val = String(text || '');
    if (!val) return false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(val);
      } else {
        throw new Error('no_clipboard_api');
      }
      toast(okMsg);
      return true;
    } catch (_) {
      let ta = null;
      try {
        ta = document.createElement('textarea');
        ta.value = val;
        ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        toast(okMsg);
        return true;
      } catch (err) {
        toast(`复制失败：${err?.message || '无剪贴板权限'}`, true);
        return false;
      } finally {
        if (ta && ta.parentNode) ta.parentNode.removeChild(ta);
      }
    }
  }

  const SIGNED_MEDIA_URL_RE = /https?:\/\/[^\s"'<>)]+\/api\/v1\/(?:review|assets)\/media\/[^\s"'<>)]+/g;

  function renderBubbleTextWithPills(container, text) {
    const raw = String(text || '');
    container.replaceChildren();
    if (!raw) return;
    SIGNED_MEDIA_URL_RE.lastIndex = 0;
    let last = 0;
    let m;
    while ((m = SIGNED_MEDIA_URL_RE.exec(raw)) !== null) {
      if (m.index > last) {
        container.append(document.createTextNode(raw.slice(last, m.index)));
      }
      const url = m[0];
      const isVideo = /\/review\/media\/|\.(?:mp4|webm|mov)(?:\?|$)/i.test(url);
      const a = el('a', 'wb-url-pill', isVideo ? '🎬 视频链接 ↗' : '📎 附件链接 ↗');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.title = url;
      container.append(a);
      last = m.index + url.length;
    }
    if (last < raw.length) {
      container.append(document.createTextNode(raw.slice(last)));
    }
  }

  function updateScrollBottomBtn(stream) {
    const btn = $('scrollChatBottomBtn');
    if (!btn || !stream) return;
    const nearBottom = (stream.scrollHeight - stream.scrollTop - stream.clientHeight) < 72;
    btn.classList.toggle('hidden', nearBottom || stream.scrollHeight <= stream.clientHeight + 8);
  }

  async function resendChatText(text) {
    const val = String(text || '').trim();
    if (!val || S.sendingChat) return;
    if (!S.activeAccountId) return toast('请先在顶部选择对话角色', true);
    S.sendingChat = true;
    S.forceScrollChatBottom = true;
    try {
      await callWb('send', { accountId: S.activeAccountId, text: val, images: [] });
      await refreshState();
      toast('已重发消息');
    } catch (e) {
      toast(e?.message || '重发失败', true);
      await refreshState();
    } finally {
      S.sendingChat = false;
    }
  }

  function renderChat() {
    const roles = getTeamRoles();
    const roleIds = roles.map(r => r.id);
    const resolved = resolveLineageAccount();
    if (resolved && (!S.manualAccountPinned || !roleIds.includes(S.activeAccountId))) {
      S.activeAccountId = resolved;
    } else if ((!S.activeAccountId || !roleIds.includes(S.activeAccountId)) && roleIds.length) {
      S.activeAccountId = roleIds[0];
    }
    renderRolePicker(roles);
    syncChatDrawerUi();
    const tsCur = (S.data && S.data.tabState && S.data.tabState[S.activeAccountId]) || {};
    const liveStream = S.streams[S.activeAccountId] || '';
    const isBusy = Boolean(tsCur.generating || liveStream);
    $('stopMuseGenBtn')?.classList.toggle('hidden', !isBusy);
    $('museBusyStatus')?.classList.toggle('hidden', !isBusy);
    const banner = $('alertBanner');
    if (banner) {
      banner.hidden = !tsCur.needLogin;
      if (tsCur.needLogin) banner.textContent = `${acctName(S.activeAccountId)} 需要登录 Muse，请点击「看原窗」完成登录`;
    }
    const stream = $('chatStream');
    if (!stream) return;
    const prevAcct = renderSigs.chatAcct || '';
    const acctSwitched = prevAcct !== S.activeAccountId;
    const wasNearBottom = acctSwitched || ((stream.scrollHeight - stream.scrollTop - stream.clientHeight) < 72);
    const msgs = (S.data && S.data.threads && S.data.threads[S.activeAccountId]) || [];
    const lastMsg = msgs[msgs.length - 1];
    const histSig = `${S.activeAccountId}|${tsCur.needLogin ? 1 : 0}|${tsCur.connector ? 1 : 0}|${msgs.length}|${lastMsg ? `${lastMsg.id || ''}:${lastMsg.text || ''}:${lastMsg.status || ''}` : ''}`;
    const histChanged = histSig !== renderSigs.chat;
    const prevStream = renderSigs.chatStream || '';
    const streamChanged = liveStream !== prevStream;
    renderSigs.chatAcct = S.activeAccountId;
    renderSigs.chatStream = liveStream;
    if (histChanged) {
      const prevBottomOffset = stream.scrollHeight - stream.scrollTop;
      renderSigs.chat = histSig;
      stream.replaceChildren();
      if (!msgs.length && !liveStream) {
      const wc = el('div', 'wb-welcome-card');
      wc.append(
        el('div', 'wb-welcome-title', 'Muse 协作助手'),
        el('div', 'wb-welcome-sub', '直接给当前组长 / 组员发送任务，或输入 @ 提及指定成员派单。')
      );
      const qp = el('div', 'wb-quick-prompts');
      const presets = [
        ['拆解当前批次任务', '请按分组职责与规则，拆解并指派当前批次的任务与返修项：'],
        ['汇总组员进度', '请汇总目前各组员的执行与交付进度，列出尚未完成的条目编号。'],
        ['复核标注返修单', '请复核本批次已收到的结构化返修单与标注坐标，确认所有修改均已落实并回传。']
      ];
      for (const [label, promptText] of presets) {
        const qb = el('button', 'wb-quick-prompt-btn', label);
        qb.type = 'button';
        qb.addEventListener('click', () => {
          const inp = $('chatInput');
          if (inp) { inp.value = promptText; autoResizeChatInput(inp); inp.focus(); }
        });
        qp.append(qb);
      }
      wc.append(qp);
      stream.append(wc);
    }
    for (const m of msgs) {
      const roleCls = m.role === 'user' ? 'user' : (m.role === 'error' ? 'error' : 'assistant');
      const bub = el('div', `wb-bubble ${roleCls}`);
      const txtEl = el('div', 'wb-bubble-text');
      renderBubbleTextWithPills(txtEl, m.text || '');
      bub.append(txtEl);
      if (m.images && m.images.length) {
        const row = el('div', 'wb-bubble-imgs');
        for (const rawImg of m.images) {
          const src = resolveImgSrc(rawImg);
          const hasRef = Boolean(rawImg && typeof rawImg === 'object' && rawImg.idbRef);
          if (!src && !hasRef) continue;
          const im = el('img', 'wb-bubble-img');
          if (src) im.src = src;
          im.alt = (rawImg && rawImg.name) || '附件缩略图';
          im.title = '点击查看高清大图';
          if (src) im.addEventListener('click', () => openLightbox(src));
          if (!src && hasRef) hydrateChatImgElement(im, rawImg);
          row.append(im);
        }
        if (row.childElementCount) bub.append(row);
      }
      if (m.options && m.options.length) {
        const opts = el('div', 'wb-opt-row');
        for (const opt of m.options) {
          const ob = el('button', 'wb-opt-btn', opt);
          ob.type = 'button';
          ob.addEventListener('click', async () => {
            await callWb('clickOption', { accountId: S.activeAccountId, optionText: opt });
            toast(`已点击选项：${opt}`);
          });
          opts.append(ob);
        }
        bub.append(opts);
      }
      if (m.connector) {
        const cc = el('div', 'wb-conn-card');
        cc.append(el('div', 'wb-conn-title', '⚠️ Google 云端硬盘连接器需授权'));
        const jb = el('button', 'wb-conn-btn', '🔒 前往原窗一键连接 ↗');
        jb.type = 'button';
        jb.addEventListener('click', () => callWb('jumpAndConnect', { accountId: S.activeAccountId }));
        cc.append(jb);
        bub.append(cc);
      }
      if (m.text) {
        const acts = el('div', 'wb-bubble-actions');
        const copyBtn = el('button', 'wb-bubble-act-btn', '复制');
        copyBtn.type = 'button';
        copyBtn.addEventListener('click', () => copyTextToClipboard(m.text));
        acts.append(copyBtn);
        if (m.role === 'user') {
          const resendBtn = el('button', 'wb-bubble-act-btn', '重发');
          resendBtn.type = 'button';
          resendBtn.addEventListener('click', () => resendChatText(m.text));
          acts.append(resendBtn);
        }
        bub.append(acts);
      }
      stream.append(bub);
    }
    if (tsCur.connector && !msgs.some(m => m.connector)) {
      const cc = el('div', 'wb-conn-card');
      cc.append(el('div', 'wb-conn-title', '⚠️ Google 云端硬盘需要连接'));
      const jb = el('button', 'wb-conn-btn', '🔒 前往原窗一键连接 ↗');
      jb.type = 'button';
      jb.addEventListener('click', () => callWb('jumpAndConnect', { accountId: S.activeAccountId }));
      cc.append(jb);
      stream.append(cc);
    }
    stream.dataset.prevBottomOffset = String(prevBottomOffset);
    }
    if (histChanged || streamChanged) {
      let sb = stream.querySelector('.wb-bubble.streaming');
      if (liveStream) {
        if (!sb) {
          sb = el('div', 'wb-bubble assistant streaming');
          sb.append(el('div', 'wb-bubble-text', liveStream));
          stream.append(sb);
        } else {
          const txtEl = sb.querySelector('.wb-bubble-text');
          if (txtEl) txtEl.textContent = liveStream;
          else sb.textContent = liveStream;
        }
      } else if (sb) {
        sb.remove();
      }
    }
    const shouldScroll = (histChanged || streamChanged || acctSwitched || S.forceScrollChatBottom)
      && (acctSwitched || S.forceScrollChatBottom || wasNearBottom)
      && !window.getSelection?.().toString();
    if (shouldScroll) {
      stream.scrollTop = stream.scrollHeight;
    } else if (histChanged && stream.dataset.prevBottomOffset !== undefined) {
      const prevOff = Number(stream.dataset.prevBottomOffset);
      if (Number.isFinite(prevOff)) stream.scrollTop = Math.max(0, stream.scrollHeight - prevOff);
    }
    delete stream.dataset.prevBottomOffset;
    updateScrollBottomBtn(stream);
    S.forceScrollChatBottom = false;
  }

  function renderAll() {
    const isT = S.view === 'theater';
    document.body.dataset.view = isT ? 'theater' : 'cards';
    if ($('cardsView')) { $('cardsView').hidden = isT; $('cardsView').classList.toggle('hidden', isT); }
    if ($('theaterView')) { $('theaterView').hidden = !isT; $('theaterView').classList.toggle('hidden', !isT); }
    if ($('viewCardsBtn')) { $('viewCardsBtn').classList.toggle('active', !isT); $('viewCardsBtn').setAttribute('aria-pressed', String(!isT)); }
    if ($('viewTheaterBtn')) { $('viewTheaterBtn').classList.toggle('active', isT); $('viewTheaterBtn').setAttribute('aria-pressed', String(isT)); }
    if ($('queueStageFilter')) $('queueStageFilter').value = S.stageFilter || 'all';
    const idx = S.activeQueue.indexOf(S.slotId);
    const qText = $('queueCounter')?.querySelector('.wb-q-text') || $('queueCounter');
    if (qText) qText.textContent = isT && S.activeQueue.length ? `${idx + 1} / ${S.activeQueue.length}` : `0 / ${getFilteredSlots().length}`;
    const slot = curSlot();
    const batchLabel = S.batchId === 'all' ? '全部批次' : S.batchId;
    if ($('crumbText')) $('crumbText').textContent = slot ? `${slot.batchId || batchLabel} / ${slot.title || slot.name || slot.id}` : batchLabel;
    renderSidebar();
    if (isT) {
      if ($('filmstrip')) $('filmstrip').classList.toggle('hidden', S.activeQueue.length <= 1);
      renderTheater();
      renderInspector();
    } else {
      renderCards();
    }
    const lockBanner = $('cloudLockBanner');
    if (lockBanner) {
      const locked = Boolean(S.data && S.data.cloudSync && S.data.cloudSync.authLocked);
      lockBanner.classList.toggle('hidden', !locked);
    }
    syncChatDrawerUi();
    renderChat();
  }

  async function refreshState(force = false) {
    try {
      const res = await callWb('state');
      if (res && res.ok !== false) {
        S.data = res.state || res;
        renderAll();
        if ($('settingsDialog')?.open) {
          renderLeaderTokenBadge();
          renderWgMemberPicker();
          renderWorkGroupEditorControls();
        }
        if (force === true) toast('已刷新任务批次');
      }
    } catch (e) { toast(e.message || '同步失败', true); }
  }

  async function saveComment() {
    if (!S.slotId) return toast('请先选择交付条目', true);
    const input = $('commentInput'), vid = $('theaterVideo');
    const text = (input && input.value.trim()) || '';
    const shapes = (S.board && S.board.getShapes()) || [];
    if (!text && !shapes.length) return toast('请输入批注或绘制标注', true);
    const useTs = S.bindTimestamp !== false;
    const rawSec = (vid && vid.currentTime) || 0;
    const timeSec = useTs ? rawSec : null;
    const frameCode = useTs ? fmtTime(rawSec) : '';
    let previewDataUrl = '', legendLines = [], annotations = [];
    if (vid && PD().exportDualForAI && shapes.length) {
      const exp = PD().exportDualForAI(vid, shapes, frameCode || '全局') || {};
      previewDataUrl = exp.dataUrl || exp.previewDataUrl || '';
      legendLines = exp.legendLines || [];
      annotations = exp.annotations || [];
    } else if (shapes.length && PD().buildAnnotations) {
      annotations = PD().buildAnnotations(shapes);
    }
    await callWb('addComment', {
      slotId: S.slotId,
      timeSec,
      endSec: useTs ? S.rangeEnd : null,
      frameCode,
      timecode: frameCode,
      text,
      shapes,
      annotations,
      previewDataUrl,
      legendLines,
    });
    if (input) {
      input.value = '';
      input.style.height = '';
    }
    S.rangeStart = null; S.rangeEnd = null;
    if (S.board) { S.board.clear(); syncDrawUndoUi(); }
    toast('已记录批注');
    refreshState();
    return true;
  }

  function buildRevisionTextPayload(slot, list) {
    const fields = (S.data && S.data.fields && S.data.fields[slot.id]) || {};
    const vCur = curVersion(slot);
    const batch = slot.batchId || S.batchId || '默认批次';
    const slotKey = slot.slotKey || slot.id;
    const version = (vCur && vCur.versionLabel) || 'v1';
    const lines = [
      `【四维修改单】${slot.title || slot.name || slotKey}`,
      `批次：${batch} | 槽位：${slotKey} | 版本：${version}`
    ];
    if (fields.prompt) lines.push(`原说明：${fields.prompt}`);
    const images = [];
    const annotations = [];
    list.forEach((c, i) => {
      const hasTc = c.timeSec != null || Boolean(c.frameCode || c.timecode);
      const tc = !hasTc ? '全局' : (c.endSec != null ? `${c.frameCode || c.timecode} ~ ${fmtTime(c.endSec)}` : (c.frameCode || c.timecode));
      lines.push(`${i + 1}. [${tc}] ${c.text || '见标注图'}`);
      const cAnns = Array.isArray(c.annotations) && c.annotations.length
        ? c.annotations
        : (Array.isArray(c.shapes) && c.shapes.length && PD().buildAnnotations ? PD().buildAnnotations(c.shapes) : []);
      if (cAnns.length) {
        lines.push('   坐标：' + cAnns.map(a => `${a.badge || `(${a.index})`} [${a.colorLabel || a.color}${a.tool}] x:${a.xPct}%,y:${a.yPct}%,w:${a.wPct}%,h:${a.hPct}%`).join(' | '));
      } else if (c.legendLines && c.legendLines.length) {
        lines.push('   ' + c.legendLines.join(' | '));
      }
      const src = resolveImgSrc(c.previewDataUrl);
      if (src) images.push({ name: `rev_${i + 1}.png`, dataUrl: src });
      for (const a of cAnns) {
        annotations.push({
          ...a,
          commentIndex: i + 1,
          timeSec: hasTc ? (c.timeSec ?? null) : null,
          endSec: hasTc ? (c.endSec ?? null) : null,
          timecode: hasTc ? tc : ''
        });
      }
    });
    return { batch, slotKey, version, tableText: lines.join('\n'), images, annotations };
  }

  async function copyRevisionToClipboard() {
    const slot = curSlot();
    if (!slot) return toast('请先选择交付条目', true);
    const allComments = (S.data && S.data.comments && S.data.comments[slot.id]) || [];
    const pending = allComments.filter(c => !c.resolved);
    const list = pending.length ? pending : allComments;
    if (!list.length) return toast('当前条目暂无可复制的批注', true);
    const { tableText } = buildRevisionTextPayload(slot, list);
    await copyTextToClipboard(tableText, '已复制四维修改单，可直接发给任意 AI');
  }

  async function pushCommentsToMuse(routeMode = 'origin', explicitList = null) {
    const slot = curSlot();
    if (!slot) return toast('请先选择交付条目', true);
    const allUnresolved = ((S.data && S.data.comments && S.data.comments[slot.id]) || []).filter(c => !c.resolved);
    if (!allUnresolved.length) return toast('当前条目没有未解决批注', true);
    const list = Array.isArray(explicitList) ? explicitList : allUnresolved.filter(c => !c.sentAt);
    if (!list.length) return toast('当前未解决批注均已发给 Muse，新增批注后再发或点单条重发');
    const grpLeaderId = resolveSlotGroupLeaderId(slot);
    const mode = routeMode === 'leader' ? 'leader' : 'origin';
    const targetId = mode === 'leader'
      ? (grpLeaderId || S.activeAccountId)
      : (slot.originAccountId || S.activeAccountId || grpLeaderId);
    if (!targetId) return toast('当前条目未绑定原制作且未选对话对象，可直接点「📋 复制修改单」发给任意 AI', true);
    const { batch, slotKey, version, tableText, images, annotations } = buildRevisionTextPayload(slot, list);
    try {
      const res = await callWb('sendRevision', {
        slotId: slot.id,
        accountId: targetId,
        routeMode: mode,
        originAccountId: slot.originAccountId || '',
        originGroupId: slot.originGroupId || '',
        originGroupName: slot.originGroupName || '',
        batch,
        slot: slotKey,
        version,
        comments: list,
        annotations,
        images,
        tableText
      });
      if (S.board) { S.board.clear(); syncDrawUndoUi(); }
      S.rangeStart = null; S.rangeEnd = null;
      const nowTs = Date.now();
      for (const c of list) { if (c && !c.sentAt) c.sentAt = nowTs; }
      const finalTargetId = (res && res.targetAccountId) || targetId;
      if (finalTargetId && S.activeAccountId !== finalTargetId) {
        S.activeAccountId = finalTargetId;
        S.manualAccountPinned = true;
      }
      S.forceScrollChatBottom = true;
      if (!S.chatOpen) {
        S.chatOpen = true;
        S.chatPrefSaved = true;
        try { localStorage.setItem('wb_chat_open', '1'); } catch (_) {}
        syncChatDrawerUi();
      }
      const targetTxt = (res && res.targetLabel) || acctName(finalTargetId);
      if (res && res.queued) {
        toast(`已入队异步派发 -> ${targetTxt}（可继续审下一条）`);
      } else {
        toast(`已${mode === 'leader' ? '转交组长' : '直达'} ${targetTxt}（${list.length} 条返修 / ${annotations.length} 处坐标）`);
      }
    } catch (e) {
      toast(e?.message || '发送返修失败', true);
    }
    refreshState();
  }

  function renderLeaderTokenBadge() {
    const b = $('wgLeaderTokenBadge');
    const g = activeWorkGroup();
    const lid = ($('wgLeaderSelect')?.value) || (g && g.leaderId) || '';
    const meta = getTokenStatusMeta(lid);
    if (b) {
      b.className = 'wb-tok-badge' + (meta.cls ? ` ${meta.cls}` : '');
      b.textContent = meta.text;
    }
    const bindBtn = $('wgLeaderBindBtn');
    if (bindBtn) {
      const busy = Boolean(lid && S.tokenBindingSet.has(lid));
      bindBtn.disabled = !g || !lid || busy;
      bindBtn.textContent = busy ? '采集中…' : (meta.bound ? '刷新 Token' : '获取 Token');
    }
  }

  function renderWorkGroupSecurityRow() {
    const g = activeWorkGroup();
    if (!g) return;
    g.securityMode = g.securityMode === 'scoped_transfer' ? 'scoped_transfer' : 'token_only';
  }

  function renderWorkGroupEditorControls() {
    const g = activeWorkGroup();
    const bindGroupBtn = $('wgBindGroupTokensBtn');
    if (bindGroupBtn) {
      bindGroupBtn.disabled = !g || S.groupBindingBusy;
      bindGroupBtn.textContent = S.groupBindingBusy ? '采集中…' : '⚡ 本组获取 Token';
    }
  }

  function ensureDraftWorkGroups() {
    if (!S.cfgDraft) S.cfgDraft = {};
    if (!Array.isArray(S.cfgDraft.workGroups)) S.cfgDraft.workGroups = [];
    for (const g of S.cfgDraft.workGroups) {
      if (g && typeof g === 'object') {
        g.securityMode = g.securityMode === 'scoped_transfer' ? 'scoped_transfer' : 'token_only';
      }
    }
    if (!(S.cfgDraft._memberSet instanceof Set)) {
      const ids = Array.isArray(S.cfgDraft.members) && S.cfgDraft.members.length
        ? S.cfgDraft.members.map(m => m.id)
        : (Array.isArray(S.cfgDraft.memberIds) ? S.cfgDraft.memberIds : []);
      S.cfgDraft._memberSet = new Set(ids);
    }
    if (S.selectedWgIdx < 0 || S.selectedWgIdx >= S.cfgDraft.workGroups.length) S.selectedWgIdx = 0;
    return S.cfgDraft.workGroups;
  }

  function activeWorkGroup() {
    const groups = ensureDraftWorkGroups();
    return groups.length ? (groups[S.selectedWgIdx] || groups[0]) : null;
  }

  function renderWorkGroupsList() {
    const listEl = $('cfgWorkGroupList');
    if (!listEl) return;
    listEl.replaceChildren();
    const groups = ensureDraftWorkGroups();
    if (!groups.length) {
      listEl.append(el('div', 'wb-muted', '未建分组（单组长 / 选组员模式，可选点「+ 新建分组」）'));
      return;
    }
    groups.forEach((g, idx) => {
      const isAct = idx === S.selectedWgIdx;
      const btn = el('button', 'wb-group-item' + (isAct ? ' active' : ''));
      btn.type = 'button';
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', String(isAct));
      const top = el('div', 'wb-group-item-top');
      top.append(el('span', '', g.name || '未命名分组'));
      const meta = el('div', 'wb-group-item-meta');
      meta.append(
        el('span', '', `${(g.memberIds || []).length} 人`),
        el('span', '', '⚡ 隧道+MCP')
      );
      btn.append(top, meta);
      btn.addEventListener('click', () => {
        S.selectedWgIdx = idx;
        renderWorkGroupsList();
        renderWorkGroupEditor();
      });
      listEl.append(btn);
    });
  }

  function renderWorkGroupSkillBox() {
    const g = activeWorkGroup();
    const ta = $('wgSkillText');
    const meta = $('wgSkillMeta');
    const imp = $('wgSkillImportBtn');
    const clr = $('wgSkillClearBtn');
    const noGroup = !g;
    if (ta) { ta.value = g ? String(g.rulesMarkdown || '') : ''; ta.disabled = noGroup; }
    if (imp) imp.disabled = noGroup;
    if (clr) clr.disabled = noGroup || !String(g?.rulesMarkdown || '').trim();
    if (meta) {
      const txt = g ? String(g.rulesMarkdown || '') : '';
      if (!g || !txt.trim()) {
        meta.textContent = '未配置';
      } else {
        const fname = g.rulesFileName ? `${g.rulesFileName} · ` : '';
        meta.textContent = `${fname}${txt.length} 字`;
      }
    }
  }

  function renderWorkGroupEditor() {
    const g = activeWorkGroup();
    const noGroup = !g;
    if ($('wgNameInput')) { $('wgNameInput').value = g ? (g.name || '') : '未建分组（直选组员模式）'; $('wgNameInput').disabled = noGroup; }
    if ($('wgLeaderSelect')) { $('wgLeaderSelect').value = g ? (g.leaderId || '') : ''; $('wgLeaderSelect').disabled = noGroup; }
    if ($('deleteWorkGroupBtn')) $('deleteWorkGroupBtn').disabled = noGroup;
    renderWorkGroupEditorControls();
    renderWorkGroupSecurityRow();
    renderWorkGroupSkillBox();
    renderLeaderTokenBadge();
    renderWgMemberPicker();
  }

  function renderWgMemberPicker() {
    const mp = $('wgMemberPickerList');
    if (!mp) return;
    mp.replaceChildren();
    const g = activeWorkGroup();
    const checkedSet = g
      ? new Set(Array.isArray(g.memberIds) ? g.memberIds : [])
      : (S.cfgDraft && S.cfgDraft._memberSet instanceof Set ? S.cfgDraft._memberSet : new Set());
    const grp = $('cfgGroupFilter')?.value || '';
    const q = ($('cfgAcctSearch')?.value || '').trim().toLowerCase();
    const list = allAccounts().filter(a => {
      if (grp && (a.groupName || '未分组') !== grp) return false;
      if (q && !String(a.label || a.name || a.id).toLowerCase().includes(q)) return false;
      return true;
    });
    if (!list.length) {
      mp.append(el('div', 'wb-muted', '暂无匹配的容器账号'));
      return;
    }
    for (const a of list) {
      const lbl = el('label', 'wb-check-row');
      const left = el('span', 'wb-check-row-left');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.value = a.id;
      cb.checked = checkedSet.has(a.id);
      cb.addEventListener('change', () => {
        if (cb.checked) checkedSet.add(a.id);
        else checkedSet.delete(a.id);
        if (g) {
          g.memberIds = [...checkedSet];
          renderWorkGroupsList();
        } else if (S.cfgDraft) {
          S.cfgDraft._memberSet = checkedSet;
        }
      });
      left.append(cb, el('span', '', a.label || a.name || a.id));

      const ctrl = el('span', 'wb-member-tok-ctrl');
      const meta = getTokenStatusMeta(a.id);
      if (meta.state === 'loading') {
        const dot = el('span', 'wb-tok-dot is-loading');
        dot.title = meta.text;
        const btn = el('button', 'wb-tok-mini-btn is-loading', '采集中…');
        btn.type = 'button';
        btn.disabled = true;
        btn.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); });
        ctrl.append(dot, btn);
      } else if (meta.bound) {
        const dot = el('span', 'wb-tok-dot on');
        dot.title = meta.text;
        const btn = el('button', 'wb-tok-mini-btn is-bound', '刷新');
        btn.type = 'button';
        btn.title = `${meta.text} · 点击刷新 Token`;
        btn.addEventListener('click', async e => {
          e.preventDefault();
          e.stopPropagation();
          await acquireAccountTokens([a.id], { label: a.label || a.name || a.id });
        });
        ctrl.append(dot, btn);
      } else {
        if (meta.state === 'need_login' || meta.state === 'error') {
          const dot = el('span', 'wb-tok-dot is-err');
          dot.title = meta.text;
          ctrl.append(dot);
        }
        const btn = el('button', 'wb-tok-mini-btn' + (meta.state === 'need_login' || meta.state === 'error' ? ' is-err' : ''), '获取');
        btn.type = 'button';
        btn.title = meta.state === 'need_login' ? '未登录 Muse · 点击重新获取' : '获取该账号官方 SDK Token';
        btn.addEventListener('click', async e => {
          e.preventDefault();
          e.stopPropagation();
          await acquireAccountTokens([a.id], { label: a.label || a.name || a.id });
        });
        ctrl.append(btn);
      }

      lbl.append(left, ctrl);
      mp.append(lbl);
    }
  }

  async function openSettings() {
    const dlg = $('settingsDialog');
    if (!dlg) return;
    if (!S.data) await refreshState();
    const cfg = (S.data && S.data.config) || {};
    S.cfgDraft = JSON.parse(JSON.stringify(cfg));
    S.selectedWgIdx = 0;
    ensureDraftWorkGroups();
    const fillSel = (id, val, emptyText = '-- 未选择 --') => {
      const sel = $(id); if (!sel) return;
      sel.replaceChildren(el('option', '', emptyText));
      sel.options[0].value = '';
      for (const a of allAccounts()) {
        const o = el('option', '', a.label || a.name || a.id);
        o.value = a.id;
        sel.append(o);
      }
      sel.value = val || '';
    };
    fillSel('wgLeaderSelect', activeWorkGroup()?.leaderId || '', '-- 未选择（可选） --');
    if ($('cfgSaveStatus')) $('cfgSaveStatus').textContent = '';
    const prog = $('oneClickSetupResult');
    if (prog) { prog.replaceChildren(); prog.classList.add('hidden'); prog.classList.remove('is-err'); }

    const grpSel = $('cfgGroupFilter');
    if (grpSel) {
      const groups = [...new Set(allAccounts().map(a => a.groupName || '未分组'))];
      grpSel.replaceChildren(el('option', '', '全部分组'));
      grpSel.options[0].value = '';
      for (const g of groups) { const o = el('option', '', g); o.value = g; grpSel.append(o); }
      grpSel.value = '';
    }
    if ($('cfgAcctSearch')) $('cfgAcctSearch').value = '';
    renderLeaderTokenBadge();
    renderWorkGroupsList();
    renderWorkGroupEditor();
    try {
      if (!dlg.open) dlg.showModal();
    } catch (_) {
      dlg.setAttribute('open', '');
    }
  }

  function bindEvents() {
    $('toggleLeftBtn')?.addEventListener('click', () => {
      if (S.view === 'theater') {
        setTheaterDrawerOpen(document.body.dataset.drawer !== 'open');
      } else {
        $('wbSidebar').hidden = !$('wbSidebar').hidden;
        $('toggleLeftBtn')?.setAttribute('aria-pressed', String(!$('wbSidebar').hidden));
      }
    });
    $('closeDrawerBtn')?.addEventListener('click', () => {
      if (S.view === 'theater') {
        setTheaterDrawerOpen(false);
      } else {
        $('wbSidebar').hidden = true;
        $('toggleLeftBtn')?.setAttribute('aria-pressed', 'false');
      }
    });
    $('sidebarRefreshBtn')?.addEventListener('click', () => refreshState(true));
    $('sidebarDateFilter')?.addEventListener('change', e => {
      S.sidebarDateFilter = e.target.value || 'all';
      renderSidebar();
    });
    $('cleanApprovedBtn')?.addEventListener('click', cleanupApproved);
    $('cleanAllReviewBtn')?.addEventListener('click', cleanupAllReviewItems);
    $('drawerScrim')?.addEventListener('click', () => setTheaterDrawerOpen(false));
    $('cloudLockRefreshBtn')?.addEventListener('click', () => refreshState());
    $('toggleChatDrawerBtn')?.addEventListener('click', () => {
      S.chatOpen = !S.chatOpen;
      S.chatPrefSaved = true;
      try { localStorage.setItem('wb_chat_open', S.chatOpen ? '1' : '0'); } catch (_) {}
      syncChatDrawerUi();
    });
    $('rolePickerBtn')?.addEventListener('click', e => {
      e.stopPropagation();
      const menu = $('rolePickerMenu');
      if (!menu) return;
      const hidden = menu.classList.toggle('hidden');
      $('rolePickerBtn')?.setAttribute('aria-expanded', String(!hidden));
    });
    document.addEventListener('click', e => {
      const menu = $('rolePickerMenu'), btn = $('rolePickerBtn');
      if (menu && !menu.classList.contains('hidden') && !menu.contains(e.target) && !btn?.contains(e.target)) {
        menu.classList.add('hidden');
        btn?.setAttribute('aria-expanded', 'false');
      }
    });
    $('openSettingsBtn')?.addEventListener('click', () => openSettings());
    $('cfgGroupFilter')?.addEventListener('change', renderWgMemberPicker);
    $('cfgAcctSearch')?.addEventListener('input', renderWgMemberPicker);
    $('wgNameInput')?.addEventListener('input', e => { const g = activeWorkGroup(); if (g) { g.name = e.target.value; renderWorkGroupsList(); } });
    $('wgLeaderSelect')?.addEventListener('change', e => {
      const g = activeWorkGroup();
      if (g) g.leaderId = e.target.value;
      renderLeaderTokenBadge();
    });
    $('wgLeaderBindBtn')?.addEventListener('click', async () => {
      const g = activeWorkGroup();
      const lid = ($('wgLeaderSelect')?.value) || (g && g.leaderId) || '';
      if (!lid) return toast('请先选择本组组长', true);
      await acquireAccountTokens([lid], { label: acctName(lid) });
    });
    $('wgBindGroupTokensBtn')?.addEventListener('click', async () => {
      const g = activeWorkGroup();
      if (!g) return;
      const ids = [...new Set([g.leaderId, ...(g.memberIds || [])].map(x => String(x || '').trim()).filter(Boolean))];
      if (!ids.length) return toast('当前分组尚未选择组长或组员', true);
      await acquireAccountTokens(ids, { isGroup: true, groupName: g.name || '当前分组', showProgress: true });
      if (g.id) void callWb('issueGroupScopedTokens', { groupId: g.id }).catch(() => {});
    });
    $('addWorkGroupBtn')?.addEventListener('click', () => {
      const groups = ensureDraftWorkGroups();
      groups.push({
        id: `wg_${Date.now().toString(36)}`,
        name: `新工作组 ${groups.length + 1}`,
        leaderId: '',
        memberIds: [],
        securityMode: 'token_only',
        driveSources: [],
        rulesFileName: '',
        rulesMarkdown: ''
      });
      S.selectedWgIdx = groups.length - 1;
      renderWorkGroupsList();
      renderWorkGroupEditor();
    });
    $('deleteWorkGroupBtn')?.addEventListener('click', () => {
      const groups = ensureDraftWorkGroups();
      if (!groups.length) return;
      groups.splice(S.selectedWgIdx, 1);
      S.selectedWgIdx = Math.max(0, S.selectedWgIdx - 1);
      renderWorkGroupsList();
      renderWorkGroupEditor();
    });
    $('importSidebarGroupsBtn')?.addEventListener('click', async () => {
      try {
        const res = await callWb('importSidebarGroups');
        if (res && Array.isArray(res.workGroups) && res.workGroups.length) {
          S.cfgDraft.workGroups = JSON.parse(JSON.stringify(res.workGroups));
          S.selectedWgIdx = 0;
          renderWorkGroupsList();
          renderWorkGroupEditor();
          toast(`已从侧边栏导入 ${res.workGroups.length} 个分组`);
        } else {
          toast('侧边栏暂无可导入分组', true);
        }
      } catch (e) {
        toast(e?.message || '导入分组失败', true);
      }
    });
    $('wgSkillText')?.addEventListener('input', e => {
      const g = activeWorkGroup();
      if (!g) return;
      g.rulesMarkdown = e.target.value;
      const meta = $('wgSkillMeta');
      const clr = $('wgSkillClearBtn');
      const hasTxt = Boolean(g.rulesMarkdown.trim());
      if (clr) clr.disabled = !hasTxt;
      if (meta) meta.textContent = hasTxt ? `${g.rulesFileName ? `${g.rulesFileName} · ` : ''}${g.rulesMarkdown.length} 字` : '未配置';
    });
    $('wgSkillImportBtn')?.addEventListener('click', () => $('wgSkillFileInput')?.click());
    $('wgSkillFileInput')?.addEventListener('change', e => {
      const g = activeWorkGroup();
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!g || !f) return;
      const rd = new FileReader();
      rd.onload = () => {
        g.rulesMarkdown = String(rd.result || '');
        g.rulesFileName = f.name || 'skill.md';
        renderWorkGroupSkillBox();
        toast(`已导入 ${g.rulesFileName}（点保存配置生效）`);
      };
      rd.readAsText(f, 'utf-8');
    });
    $('wgSkillClearBtn')?.addEventListener('click', () => {
      const g = activeWorkGroup();
      if (!g) return;
      g.rulesMarkdown = '';
      g.rulesFileName = '';
      renderWorkGroupSkillBox();
    });
    $('viewCardsBtn')?.addEventListener('click', () => { S.view = 'cards'; S.manualAccountPinned = false; setTheaterDrawerOpen(false); renderAll(); });
    $('viewTheaterBtn')?.addEventListener('click', () => openTheater(S.slotId));
    $('stagePrevBtn')?.addEventListener('click', () => stepQueue(-1));
    $('stageNextBtn')?.addEventListener('click', () => stepQueue(1));
    $('batchApproveBtn')?.addEventListener('click', async () => {
      for (const s of getFilteredSlots()) await callWb('setReviewStage', { slotId: s.id, stage: 'approved' });
      toast('已批量标记通过'); refreshState();
    });

    const vid = $('theaterVideo'), canvas = $('drawCanvas');
    const togglePlayPause = () => {
      if (!vid) return;
      if (vid.paused) vid.play().catch(() => {});
      else vid.pause();
    };
    const syncMuteSvg = () => {
      const mb = $('muteBtn');
      if (!mb || !vid) return;
      mb.classList.toggle('active', vid.muted);
      mb.setAttribute('aria-pressed', String(Boolean(vid.muted)));
      const paths = vid.muted
        ? ['M11 5L6 9H2v6h4l5 4V5z', 'M22 9l-6 6', 'M16 9l6 6']
        : ['M11 5L6 9H2v6h4l5 4V5z', 'M15.54 8.46a5 5 0 0 1 0 7.07', 'M19.07 4.93a10 10 0 0 1 0 14.14'];
      mb.replaceChildren(svgIcon(paths));
    };
    try {
      const savedVol = Number(localStorage.getItem('wb_player_vol'));
      if (vid && Number.isFinite(savedVol) && savedVol >= 0 && savedVol <= 1) {
        vid.volume = savedVol;
        if ($('volSlider')) $('volSlider').value = String(savedVol);
      }
    } catch (_) {}
    if (vid && canvas && PD().createDrawingBoard) {
      S.board = PD().createDrawingBoard(canvas, vid, {
        onChange: () => {
          if (!vid.paused) vid.pause();
          if (S.bindTimestamp !== false && $('commentTimePill')) $('commentTimePill').textContent = fmtTime(vid.currentTime);
          syncDrawUndoUi();
        },
        onStageClick: togglePlayPause,
        onDrawStart: () => {
          if (vid && !vid.paused) vid.pause();
        }
      });
    }
    if (vid && $('compareVideoLeft') && PD().bindSyncedCompare) {
      PD().bindSyncedCompare($('compareVideoLeft'), vid, () => S.comparing);
    }
    $('toggleDrawBarBtn')?.addEventListener('click', () => {
      const bar = $('drawBar');
      if (!bar) return;
      setDrawBarOpen(bar.classList.contains('hidden'), false);
    });
    $('drawBackBtn')?.addEventListener('click', () => setDrawBarOpen(false, false));
    $('drawBar')?.addEventListener('click', e => {
      const btn = e.target.closest('button'); if (!btn || !S.board) return;
      if (btn.dataset.tool) {
        S.board.setTool(btn.dataset.tool);
        $('drawBar').querySelectorAll('[data-tool]').forEach(x => {
          x.classList.toggle('active', x === btn);
          x.setAttribute('aria-pressed', String(x === btn));
        });
      } else if (btn.dataset.color) {
        S.board.setColor(btn.dataset.color);
        $('drawBar').querySelectorAll('[data-color]').forEach(x => {
          x.classList.toggle('active', x === btn);
          x.setAttribute('aria-pressed', String(x === btn));
        });
      }
    });
    $('undoDrawBtn')?.addEventListener('click', () => { if (S.board) { S.board.undo(); syncDrawUndoUi(); } });
    $('clearDrawBtn')?.addEventListener('click', () => { if (S.board) { S.board.clear(); syncDrawUndoUi(); } });
    $('stageUndoBtn')?.addEventListener('click', () => { if (S.board) { S.board.undo(); syncDrawUndoUi(); } });
    $('stageClearDrawBtn')?.addEventListener('click', () => { if (S.board) { S.board.clear(); syncDrawUndoUi(); } });
    $('compareToggleBtn')?.addEventListener('click', () => { S.comparing = !S.comparing; renderTheater(); loadTheaterMedia(); });
    $('queueStageFilter')?.addEventListener('change', e => {
      S.stageFilter = e.target.value || 'all';
      if (S.view === 'theater') {
        S.activeQueue = getFilteredSlots().map(s => s.id);
        if (!S.activeQueue.includes(S.slotId)) {
          S.slotId = S.activeQueue[0] || '';
          S.manualAccountPinned = false;
          const slot = curSlot();
          S.verIdx = slot && slot.versions ? Math.max(0, slot.versions.length - 1) : 0;
          if (S.board) { S.board.clear(); syncDrawUndoUi(); }
          renderAll();
          loadTheaterMedia();
          return;
        }
      }
      renderAll();
    });
    $('theaterStageBadgeBtn')?.addEventListener('click', async () => {
      const slot = curSlot();
      if (!slot) return;
      const order = ['review', 'needs_fix', 'approved'];
      const cur = slotStage(slot);
      const next = order[(order.indexOf(cur) + 1) % order.length];
      await callWb('setReviewStage', { slotId: slot.id, stage: next });
      toast(`已切换状态为「${STAGES[next] || next}」`);
      refreshState();
    });
    $('captureFrameToChatBtn')?.addEventListener('click', () => {
      if (!vid || vid.readyState < 2) return toast('请先加载可播放画面', true);
      const vw = vid.videoWidth || 720, vh = vid.videoHeight || 1280;
      const scale = Math.min(1, 720 / Math.max(vw, vh));
      const cw = Math.max(1, Math.round(vw * scale)), ch = Math.max(1, Math.round(vh * scale));
      const tmp = document.createElement('canvas');
      tmp.width = cw; tmp.height = ch;
      let dataUrl = '';
      try {
        const ctx = tmp.getContext('2d');
        ctx.drawImage(vid, 0, 0, cw, ch);
        const dCanvas = $('drawCanvas');
        if (dCanvas && S.board && S.board.getShapes().length) {
          try { ctx.drawImage(dCanvas, 0, 0, cw, ch); } catch (_) {}
        }
        dataUrl = tmp.toDataURL('image/jpeg', 0.88);
      } catch (err) {
        return toast((err && err.name === 'SecurityError')
          ? '当前视频源存在跨域限制，暂无法直接截帧（请改用本地视频或已缓存视频）'
          : (err?.message || '截帧失败，请稍后重试'), true);
      }
      if (!dataUrl) return toast('截帧失败，请稍后重试', true);
      S.pendingImgs.push(dataUrl);
      renderPendingImgs();
      if (!S.chatOpen) {
        S.chatOpen = true;
        S.chatPrefSaved = true;
        try { localStorage.setItem('wb_chat_open', '1'); } catch (_) {}
        syncChatDrawerUi();
      }
      $('pendingImgs')?.scrollIntoView?.({ block: 'nearest' });
      $('chatInput')?.focus();
      toast('已截取当前画面进入对话');
    });
    $('theaterApproveNextBtn')?.addEventListener('click', async () => {
      if (!S.slotId) return;
      const curId = S.slotId;
      await callWb('setReviewStage', { slotId: curId, stage: 'approved' });
      if (S.stageFilter === 'review') {
        const idx = S.activeQueue.indexOf(curId);
        S.activeQueue = S.activeQueue.filter(id => id !== curId);
        S.slotId = S.activeQueue[Math.min(idx, S.activeQueue.length - 1)] || '';
        await refreshState();
        loadTheaterMedia({ autoPlay: true });
      } else {
        await refreshState();
        stepQueue(1);
      }
    });

    $('playBtn')?.addEventListener('click', togglePlayPause);
    const bindHoldFrame = (btn, dir) => {
      if (!btn) return;
      let holdDelay = null, holdTimer = null, didHold = false;
      const stop = () => { clearTimeout(holdDelay); clearInterval(holdTimer); holdDelay = null; holdTimer = null; };
      btn.addEventListener('pointerdown', e => {
        if (e.button !== 0 || !vid || !PD().stepFrame) return;
        didHold = false;
        PD().stepFrame(vid, dir, FPS);
        holdDelay = setTimeout(() => {
          didHold = true;
          holdTimer = setInterval(() => { PD().stepFrame(vid, dir, FPS); }, 80);
        }, 280);
      });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => btn.addEventListener(ev, stop));
      btn.addEventListener('click', e => { if (didHold) { e.preventDefault(); didHold = false; } });
    };
    bindHoldFrame($('prevFrameBtn'), -1);
    bindHoldFrame($('nextFrameBtn'), 1);
    $('speedBtn')?.addEventListener('click', () => {
      S.speedIdx = (S.speedIdx + 1) % SPEEDS.length;
      if (vid) vid.playbackRate = SPEEDS[S.speedIdx];
      $('speedBtn').textContent = `${SPEEDS[S.speedIdx]}x`;
    });
    $('muteBtn')?.addEventListener('click', () => {
      if (!vid) return;
      vid.muted = !vid.muted;
      syncMuteSvg();
    });
    $('volSlider')?.addEventListener('input', e => {
      if (!vid) return;
      const v = Math.max(0, Math.min(1, Number(e.target.value)));
      vid.volume = v;
      if (v > 0 && vid.muted) vid.muted = false;
      syncMuteSvg();
      try { localStorage.setItem('wb_player_vol', String(v)); } catch (_) {}
    });
    $('setRangeBtn')?.addEventListener('click', () => {
      if (!vid) return;
      if (S.rangeStart == null) { S.rangeStart = vid.currentTime; toast(`区间起点 ${fmtTime(S.rangeStart)}`); }
      else { S.rangeEnd = vid.currentTime; toast(`区间终点 ${fmtTime(S.rangeEnd)}`); renderTimelineMarkers(); }
    });
    $('morePlayOptsBtn')?.addEventListener('click', e => {
      e.stopPropagation();
      const menu = $('morePlayOptsMenu');
      if (!menu) return;
      const hidden = menu.classList.toggle('hidden');
      $('morePlayOptsBtn')?.setAttribute('aria-expanded', String(!hidden));
    });
    document.addEventListener('click', e => {
      const menu = $('morePlayOptsMenu'), btn = $('morePlayOptsBtn');
      if (menu && !menu.classList.contains('hidden') && !menu.contains(e.target) && !btn?.contains(e.target)) {
        menu.classList.add('hidden');
        btn?.setAttribute('aria-expanded', 'false');
      }
    });
    $('loopRangeBtn')?.addEventListener('click', () => {
      S.loopRange = !S.loopRange;
      if (vid) vid.loop = Boolean(S.loopRange && S.rangeStart == null);
      $('loopRangeBtn')?.classList.toggle('active', S.loopRange);
      $('loopRangeBtn')?.setAttribute('aria-checked', String(S.loopRange));
    });
    $('autoPlayNextBtn')?.addEventListener('click', () => {
      S.autoPlayNext = !S.autoPlayNext;
      $('autoPlayNextBtn')?.classList.toggle('active', S.autoPlayNext);
      $('autoPlayNextBtn')?.setAttribute('aria-checked', String(S.autoPlayNext));
    });
    $('deleteCurrentSlotBtn')?.addEventListener('click', () => {
      $('morePlayOptsMenu')?.classList.add('hidden');
      $('morePlayOptsBtn')?.setAttribute('aria-expanded', 'false');
      const slot = findSlot(S.slotId);
      if (slot) cleanupSlot(slot);
    });
    vid?.addEventListener('ended', () => {
      if (S.autoPlayNext && !S.loopRange && S.view === 'theater' && S.activeQueue.length > 1) {
        stepQueue(1);
        vid.play().catch(() => {});
      }
    });
    vid?.addEventListener('timeupdate', () => {
      if ($('smpteReadout')) $('smpteReadout').textContent = fmtTime(vid.currentTime);
      if (S.bindTimestamp !== false && $('commentTimePill')) $('commentTimePill').textContent = fmtTime(vid.currentTime);
      if ($('tlFill') && vid.duration) $('tlFill').style.width = `${(vid.currentTime / vid.duration) * 100}%`;
      if (S.loopRange && S.rangeStart != null && S.rangeEnd != null && vid.currentTime >= Math.max(S.rangeStart, S.rangeEnd)) {
        vid.currentTime = Math.min(S.rangeStart, S.rangeEnd);
      }
    });
    const track = $('timelineTrack'), hoverTip = $('timelineHoverTip');
    if (track) {
      let scrubbing = false, wasPlaying = false, rafId = 0, lastClientX = 0;
      const seekAtClientX = (cx) => {
        if (!vid || !vid.duration) return;
        const r = track.getBoundingClientRect();
        const pct = Math.max(0, Math.min(1, (cx - r.left) / (r.width || 1)));
        const t = pct * vid.duration;
        vid.currentTime = t;
        if ($('tlFill')) $('tlFill').style.width = `${pct * 100}%`;
        if ($('smpteReadout')) $('smpteReadout').textContent = fmtTime(t);
        if (hoverTip) {
          hoverTip.textContent = fmtTime(t);
          hoverTip.style.left = `${pct * 100}%`;
          hoverTip.classList.remove('hidden');
        }
      };
      track.addEventListener('pointerdown', e => {
        if (e.button !== 0 || !vid || !vid.duration) return;
        scrubbing = true;
        wasPlaying = !vid.paused;
        if (wasPlaying) vid.pause();
        track.classList.add('is-scrubbing');
        try { track.setPointerCapture(e.pointerId); } catch (_) {}
        lastClientX = e.clientX;
        seekAtClientX(lastClientX);
      });
      track.addEventListener('pointermove', e => {
        if (!vid || !vid.duration) return;
        lastClientX = e.clientX;
        if (scrubbing) {
          if (!rafId) {
            rafId = requestAnimationFrame(() => { rafId = 0; seekAtClientX(lastClientX); });
          }
        } else if (hoverTip) {
          const r = track.getBoundingClientRect();
          const pct = Math.max(0, Math.min(1, (lastClientX - r.left) / (r.width || 1)));
          hoverTip.textContent = fmtTime(pct * vid.duration);
          hoverTip.style.left = `${pct * 100}%`;
          hoverTip.classList.remove('hidden');
        }
      });
      const endScrub = e => {
        if (!scrubbing) return;
        scrubbing = false;
        track.classList.remove('is-scrubbing');
        try { track.releasePointerCapture(e.pointerId); } catch (_) {}
        if (wasPlaying && vid) vid.play().catch(() => {});
      };
      track.addEventListener('pointerup', endScrub);
      track.addEventListener('pointercancel', endScrub);
      track.addEventListener('pointerleave', () => { if (!scrubbing && hoverTip) hoverTip.classList.add('hidden'); });
    }

    $('toggleTimestampBtn')?.addEventListener('click', () => { S.bindTimestamp = !S.bindTimestamp; syncTimestampUi(); });
    $('clearTimestampBtn')?.addEventListener('click', () => { S.bindTimestamp = false; syncTimestampUi(); });
    $('commentTimePill')?.addEventListener('click', () => {
      if (S.bindTimestamp === false) {
        S.bindTimestamp = true;
        syncTimestampUi();
      }
    });
    const inspMenus = [
      ['commentFilterBtn', 'commentFilterMenu'],
      ['commentAttrFilterBtn', 'commentAttrMenu'],
      ['commentSortBtn', 'commentSortMenu'],
      ['commentMoreBtn', 'commentMoreMenu'],
    ];
    const closeInspMenus = (exceptId = '') => {
      for (const [bId, mId] of inspMenus) {
        if (mId === exceptId) continue;
        $(mId)?.classList.add('hidden');
        $(bId)?.setAttribute('aria-expanded', 'false');
      }
      document.querySelectorAll('.wb-card-ctx-menu').forEach(m => m.classList.add('hidden'));
    };
    for (const [bId, mId] of inspMenus) {
      $(bId)?.addEventListener('click', e => {
        e.stopPropagation();
        const menu = $(mId);
        if (!menu) return;
        const willOpen = menu.classList.contains('hidden');
        closeInspMenus();
        menu.classList.toggle('hidden', !willOpen);
        $(bId)?.setAttribute('aria-expanded', String(willOpen));
      });
    }
    document.addEventListener('click', e => {
      if (!e.target.closest('.wb-insp-drop-wrap') && !e.target.closest('.wb-comment-foot-actions')) {
        closeInspMenus();
      }
    });
    $('commentFilterMenu')?.addEventListener('click', e => {
      const item = e.target.closest('[data-cfilter]');
      if (!item) return;
      S.commentFilter = item.dataset.cfilter || 'all';
      $('commentFilterMenu').querySelectorAll('[data-cfilter]').forEach(x => x.classList.toggle('active', x === item));
      closeInspMenus();
      renderInspector();
    });
    $('commentAttrMenu')?.addEventListener('click', e => {
      const item = e.target.closest('[data-cattr]');
      if (!item) return;
      S.commentAttrFilter = item.dataset.cattr || 'all';
      $('commentAttrMenu').querySelectorAll('[data-cattr]').forEach(x => x.setAttribute('aria-checked', String(x === item)));
      $('commentAttrFilterBtn')?.classList.toggle('has-dot', S.commentAttrFilter !== 'all');
      closeInspMenus();
      renderInspector();
    });
    $('commentSortMenu')?.addEventListener('click', e => {
      const item = e.target.closest('[data-csort]');
      if (!item) return;
      S.commentSort = item.dataset.csort || 'timecode';
      $('commentSortMenu').querySelectorAll('[data-csort]').forEach(x => x.setAttribute('aria-checked', String(x === item)));
      closeInspMenus();
      renderInspector();
    });
    $('commentSearchBtn')?.addEventListener('click', () => {
      const bar = $('commentSearchBar');
      if (!bar) return;
      const open = bar.classList.toggle('hidden') === false;
      $('commentSearchBtn')?.setAttribute('aria-pressed', String(open));
      if (open) $('commentSearchInput')?.focus();
      else {
        S.commentSearch = '';
        if ($('commentSearchInput')) $('commentSearchInput').value = '';
        renderInspector();
      }
    });
    $('commentSearchInput')?.addEventListener('input', e => {
      S.commentSearch = e.target.value || '';
      renderInspector();
    });
    $('commentSearchCancelBtn')?.addEventListener('click', () => {
      $('commentSearchBar')?.classList.add('hidden');
      $('commentSearchBtn')?.setAttribute('aria-pressed', 'false');
      S.commentSearch = '';
      if ($('commentSearchInput')) $('commentSearchInput').value = '';
      renderInspector();
    });
    $('confirmAllCommentsBtn')?.addEventListener('click', async () => {
      closeInspMenus();
      if (!S.slotId) return;
      const raw = (S.data && S.data.comments && S.data.comments[S.slotId]) || [];
      const todo = raw.filter(c => !c.resolved);
      if (!todo.length) return toast('当前没有待确认的批注');
      for (const c of todo) await callWb('confirmComment', { slotId: S.slotId, commentId: c.id });
      toast(`已确认通过 ${todo.length} 条批注`);
      refreshState();
    });
    $('saveCommentBtn')?.addEventListener('click', saveComment);
    $('pushToMuseBtn')?.addEventListener('click', async () => {
      const input = $('commentInput');
      const hasText = Boolean(input && input.value.trim());
      const hasShapes = Boolean(S.board && S.board.getShapes().length);
      if (hasText || hasShapes) {
        const ok = await saveComment();
        if (!ok) return;
      }
      await pushCommentsToMuse('origin');
    });
    $('commentInput')?.addEventListener('input', e => {
      const ta = e.target;
      ta.style.height = 'auto';
      ta.style.height = `${Math.min(110, ta.scrollHeight)}px`;
    });
    $('commentInput')?.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveComment(); }
    });
    $('pushToOriginBtn')?.addEventListener('click', () => { closeInspMenus(); pushCommentsToMuse('origin'); });
    $('pushToLeaderBtn')?.addEventListener('click', () => { closeInspMenus(); pushCommentsToMuse('leader'); });
    $('copyRevisionBtn')?.addEventListener('click', () => { closeInspMenus(); copyRevisionToClipboard(); });

    $('fullscreenBtn')?.addEventListener('click', () => {
      const stage = $('playerStage');
      if (!stage) return;
      if (document.fullscreenElement) document.exitFullscreen?.().catch?.(() => {});
      else stage.requestFullscreen?.().catch?.(() => {});
    });
    $('focusOrigTabBtn')?.addEventListener('click', () => S.activeAccountId && callWb('focusTab', { accountId: S.activeAccountId }));
    $('resetGroupSessionBtn')?.addEventListener('click', async () => {
      if (!S.activeAccountId) return;
      const wgs = (S.data && S.data.config && Array.isArray(S.data.config.workGroups)) ? S.data.config.workGroups : [];
      const wg = wgs.find(g => g && (g.leaderId === S.activeAccountId || (Array.isArray(g.memberIds) && g.memberIds.includes(S.activeAccountId))));
      try {
        await callWb('resetGroupSession', { accountId: S.activeAccountId, groupId: wg ? wg.id : '' });
        toast(wg ? `已为「${wg.name || wg.id}」开启新会话` : '已开启新会话');
        await refreshState();
      } catch (e) {
        toast(e?.message || '新开会话失败', true);
      }
    });
    $('clearThreadBtn')?.addEventListener('click', async () => { if (!S.activeAccountId) return; await callWb('clearThread', { accountId: S.activeAccountId }); refreshState(); });
    $('chatStream')?.addEventListener('scroll', e => updateScrollBottomBtn(e.target));
    $('scrollChatBottomBtn')?.addEventListener('click', () => {
      const st = $('chatStream');
      if (st) { st.scrollTop = st.scrollHeight; updateScrollBottomBtn(st); }
    });
    $('pickImgBtn')?.addEventListener('click', () => $('imgFileInput')?.click());
    $('imgFileInput')?.addEventListener('change', e => {
      for (const f of e.target.files || []) {
        const rd = new FileReader();
        rd.onload = () => { S.pendingImgs.push(String(rd.result || '')); renderPendingImgs(); };
        rd.readAsDataURL(f);
      }
      e.target.value = '';
    });
    $('stopMuseGenBtn')?.addEventListener('click', async () => {
      if (!S.activeAccountId) return;
      try {
        await callWb('stopGeneration', { accountId: S.activeAccountId });
        S.streams[S.activeAccountId] = '';
        renderChat();
        refreshState();
        toast('已打断当前生成');
      } catch (e) { toast(e?.message || '停止失败', true); }
    });
    $('sendChatBtn')?.addEventListener('click', sendChat);
    $('chatInput')?.addEventListener('paste', e => {
      const items = (e.clipboardData && e.clipboardData.items) || [];
      let hasImg = false;
      for (const it of items) {
        if (it && it.type && it.type.startsWith('image/')) {
          const f = it.getAsFile();
          if (!f) continue;
          hasImg = true;
          const rd = new FileReader();
          rd.onload = () => {
            if (rd.result) {
              S.pendingImgs.push(String(rd.result));
              renderPendingImgs();
            }
          };
          rd.readAsDataURL(f);
        }
      }
      if (hasImg) e.preventDefault();
    });
    $('chatInput')?.addEventListener('input', e => {
      autoResizeChatInput(e.target);
      updateMentionFromInput();
    });
    $('chatInput')?.addEventListener('blur', () => setTimeout(closeMentionPopup, 120));
    $('chatInput')?.addEventListener('keydown', e => {
      if (mentionState.open && mentionState.items.length) {
        if (e.key === 'ArrowDown') { e.preventDefault(); mentionState.idx = (mentionState.idx + 1) % mentionState.items.length; renderMentionPopup(); return; }
        if (e.key === 'ArrowUp') { e.preventDefault(); mentionState.idx = (mentionState.idx - 1 + mentionState.items.length) % mentionState.items.length; renderMentionPopup(); return; }
        if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); applyMentionItem(mentionState.items[mentionState.idx]); return; }
        if (e.key === 'Escape') { e.preventDefault(); closeMentionPopup(); return; }
      }
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); }
    });

    $('saveSettingsBtn')?.addEventListener('click', async () => {
      try {
        const workGroups = ensureDraftWorkGroups();
        const acctMap = new Map(allAccounts().map(a => [a.id, a]));
        const directIds = S.cfgDraft && S.cfgDraft._memberSet instanceof Set ? [...S.cfgDraft._memberSet] : [];
        const selectedIds = workGroups.length
          ? [...new Set(workGroups.flatMap(g => g.memberIds || []).filter(Boolean))]
          : [...new Set(directIds.filter(Boolean))];
        const members = selectedIds.map(id => {
          const acct = acctMap.get(id);
          return {
            id,
            alias: (acct && (acct.label || acct.name)) || id,
            groupTag: (acct && acct.groupName) || '',
          };
        });
        const draftCopy = { ...(S.cfgDraft || {}) };
        delete draftCopy._memberSet;
        const firstLeader = (workGroups.find(g => g && g.leaderId) || {}).leaderId || draftCopy.leaderId || '';
        const config = {
          ...draftCopy,
          leaderId: firstLeader,
          autoDispatchLeader: true,
          autoApprove: draftCopy.autoApprove !== false,
          defaultCollapseDrawer: draftCopy.defaultCollapseDrawer !== false,
          enableShortcuts: draftCopy.enableShortcuts !== false,
          dispatchStaggerMs: 0,
          workGroups,
          members,
        };
        await callWb('saveConfig', { config });
        try { await callWb('saveWorkGroups', { workGroups }); } catch (_) {}
        // Silent background auto-provisioning of v2 scoped credentials for all groups (zero manual buttons)
        void (async () => {
          for (const g of workGroups) {
            if (!g || !g.id) continue;
            try { await callWb('issueGroupScopedTokens', { groupId: g.id }); } catch (_) {}
          }
        })();
        $('settingsDialog')?.close();
        toast('设置与分组已保存（已自动同步凭证）');
        refreshState();
      } catch (e) {
        toast(e.message || '保存设置失败', true);
      }
    });
    $('cancelSettingsBtn')?.addEventListener('click', () => $('settingsDialog')?.close());
    $('closeSettingsBtn')?.addEventListener('click', () => $('settingsDialog')?.close());
    $('settingsDialog')?.addEventListener('click', e => { if (e.target === $('settingsDialog')) $('settingsDialog').close(); });
    $('closeLightboxBtn')?.addEventListener('click', () => $('lightboxDialog')?.close());
    $('lightboxDialog')?.addEventListener('click', e => { if (e.target === $('lightboxDialog')) $('lightboxDialog').close(); });

    const COL_W_KEY = 'bam_wb_col_widths_v1';
    const applyColWidths = (w) => {
      const st = $('stageCol'), ins = $('inspectorCol'), ch = $('chatCol');
      const allowStageLock = S.view === 'theater' && S.chatOpen !== false;
      const vw = Math.max(800, window.innerWidth || 1280);
      const minChat = S.chatOpen !== false ? 280 : 0;
      let nextStage = (allowStageLock && w && w.stage) ? Number(w.stage) : 0;
      let nextInsp = (w && w.insp) ? Number(w.insp) : 0;
      if (nextStage || nextInsp) {
        const maxCombined = Math.max(520, vw - minChat - 40);
        if (nextStage && nextInsp && nextStage + nextInsp > maxCombined) {
          nextInsp = Math.max(240, Math.min(nextInsp, maxCombined - 420));
          nextStage = Math.max(420, maxCombined - nextInsp);
        } else if (nextInsp > maxCombined) {
          nextInsp = Math.max(240, maxCombined);
        }
      }
      if (st) st.style.flex = nextStage ? `0 0 ${nextStage}px` : '';
      if (ins) ins.style.flex = nextInsp ? `0 0 ${nextInsp}px` : '';
      if (ch) ch.style.flex = '';
    };
    window.addEventListener('resize', () => applyColWidths(colWidths));
    let colWidths = {};
    try { colWidths = JSON.parse(localStorage.getItem(COL_W_KEY) || '{}') || {}; } catch (_) { colWidths = {}; }
    if (colWidths && colWidths.chat) {
      delete colWidths.chat;
      try { localStorage.setItem(COL_W_KEY, JSON.stringify(colWidths)); } catch (_) {}
    }
    if (colWidths && (colWidths.stage || colWidths.insp)) applyColWidths(colWidths);
    $('toggleChatDrawerBtn')?.addEventListener('click', () => applyColWidths(colWidths));
    const bindColResizer = (handleId, mode) => {
      const h = $(handleId);
      if (!h) return;
      h.addEventListener('dblclick', () => {
        colWidths = {};
        try { localStorage.removeItem(COL_W_KEY); } catch (_) {}
        applyColWidths(null);
        if (S.board) S.board.resize();
        toast('已恢复默认 9:16 最佳栏宽');
      });
      let active = false, startX = 0, wLeft = 0, wRight = 0;
      const leftEl = mode === 'stage_insp' ? $('stageCol') : $('inspectorCol');
      const rightEl = mode === 'stage_insp' ? $('inspectorCol') : $('chatCol');
      h.addEventListener('pointerdown', e => {
        if (e.button !== 0 || !leftEl || !rightEl) return;
        active = true;
        startX = e.clientX;
        wLeft = leftEl.getBoundingClientRect().width;
        wRight = rightEl.getBoundingClientRect().width;
        document.body.classList.add('wb-resizing');
        h.classList.add('is-resizing');
        try { h.setPointerCapture(e.pointerId); } catch (_) {}
      });
      h.addEventListener('pointermove', e => {
        if (!active) return;
        const dx = e.clientX - startX;
        if (mode === 'stage_insp') {
          const nextStage = Math.max(420, Math.round(wLeft + dx));
          const realDx = nextStage - wLeft;
          const nextInsp = Math.max(240, Math.min(560, Math.round(wRight - realDx)));
          colWidths.stage = nextStage;
          colWidths.insp = nextInsp;
        } else {
          const nextInsp = Math.max(240, Math.min(560, Math.round(wLeft + dx)));
          colWidths.insp = nextInsp;
          delete colWidths.chat;
        }
        applyColWidths(colWidths);
        if (S.board) S.board.resize();
      });
      const finish = e => {
        if (!active) return;
        active = false;
        document.body.classList.remove('wb-resizing');
        h.classList.remove('is-resizing');
        try { h.releasePointerCapture(e.pointerId); } catch (_) {}
        try { localStorage.setItem(COL_W_KEY, JSON.stringify(colWidths)); } catch (_) {}
      };
      h.addEventListener('pointerup', finish);
      h.addEventListener('pointercancel', finish);
      window.addEventListener('blur', finish);
    };
    bindColResizer('resizerStageInsp', 'stage_insp');
    bindColResizer('resizerInspChat', 'insp_chat');

    document.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        const actEl = document.activeElement;
        const inInput = actEl && /INPUT|TEXTAREA|SELECT/.test(actEl.tagName);
        const emptyCommentInput = actEl && actEl.id === 'commentInput' && !actEl.value;
        if ((!inInput || emptyCommentInput) && S.board && S.board.getShapes().length) {
          e.preventDefault();
          S.board.undo();
          syncDrawUndoUi();
          return;
        }
      }
      if (S.view === 'theater' && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'Backspace' || e.key === 'Delete')) {
        const actEl = document.activeElement;
        const inInput = actEl && /INPUT|TEXTAREA|SELECT/.test(actEl.tagName);
        const emptyCommentInput = actEl && actEl.id === 'commentInput' && !actEl.value;
        if ((!inInput || emptyCommentInput) && S.board && S.board.getShapes().length > 0) {
          e.preventDefault();
          S.board.undo();
          syncDrawUndoUi();
          return;
        }
      }
      if (e.key === 'Escape' && !document.querySelector('dialog[open]') && S.board && S.board.getShapes().length) {
        e.preventDefault();
        S.board.clear();
        syncDrawUndoUi();
        return;
      }
      if (S.data?.config?.enableShortcuts === false) return;
      if (/INPUT|TEXTAREA|SELECT/.test((document.activeElement && document.activeElement.tagName) || '')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'r' || e.key === 'R') { e.preventDefault(); $('toggleChatDrawerBtn')?.click(); return; }
      if (S.view !== 'theater') return;
      if (e.key === ' ') { e.preventDefault(); if (vid) { if (vid.paused) vid.play(); else vid.pause(); } }
      else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (e.shiftKey && vid) vid.currentTime = Math.max(0, (vid.currentTime || 0) - 1);
        else if (vid && PD().stepFrame) PD().stepFrame(vid, -1, FPS);
      }
      else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (e.shiftKey && vid) vid.currentTime = Math.min(vid.duration || 1e9, (vid.currentTime || 0) + 1);
        else if (vid && PD().stepFrame) PD().stepFrame(vid, 1, FPS);
      }
      else if (e.key === 'a' || e.key === 'A') { e.preventDefault(); stepQueue(-1); }
      else if (e.key === 'd' || e.key === 'D') { e.preventDefault(); stepQueue(1); }
      else if (e.key === 'g' || e.key === 'G') { e.preventDefault(); $('theaterApproveNextBtn')?.click(); }
      else if (e.key === 'm' || e.key === 'M') { e.preventDefault(); $('muteBtn')?.click(); }
      else if (e.key === 't' || e.key === 'T') { e.preventDefault(); S.bindTimestamp = !S.bindTimestamp; syncTimestampUi(); }
      else if (e.key === '[') { if (vid) { S.rangeStart = vid.currentTime; toast(`区间起点 ${fmtTime(S.rangeStart)}`); } }
      else if (e.key === ']') { if (vid) { S.rangeEnd = vid.currentTime; toast(`区间终点 ${fmtTime(S.rangeEnd)}`); renderTimelineMarkers(); } }
      else if (e.key === ',') { e.preventDefault(); PD().stepFrame && PD().stepFrame(vid, -1, FPS); }
      else if (e.key === '.') { e.preventDefault(); PD().stepFrame && PD().stepFrame(vid, 1, FPS); }
      else if (e.key === 'j' || e.key === 'J') { S.speedIdx = Math.max(0, S.speedIdx - 1); if (vid) vid.playbackRate = SPEEDS[S.speedIdx]; }
      else if (e.key === 'k' || e.key === 'K') { if (vid) vid.pause(); }
      else if (e.key === 'l' || e.key === 'L') { S.speedIdx = Math.min(SPEEDS.length - 1, S.speedIdx + 1); if (vid) { vid.playbackRate = SPEEDS[S.speedIdx]; vid.play(); } }
    });
  }

  function renderPendingImgs() {
    const box = $('pendingImgs'); if (!box) return;
    box.replaceChildren();
    box.classList.toggle('hidden', !S.pendingImgs.length);
    S.pendingImgs.forEach((src, i) => {
      const wrap = el('div', 'wb-pend-item');
      const im = el('img', 'wb-pend-img');
      im.onload = () => {
        im.classList.toggle('is-landscape', Boolean(im.naturalWidth && im.naturalHeight && im.naturalWidth > im.naturalHeight));
      };
      im.src = src; im.alt = '待发图片';
      const rm = el('button', 'wb-pend-rm', '×');
      rm.type = 'button'; rm.title = '移除图片'; rm.setAttribute('aria-label', '移除图片');
      rm.addEventListener('click', () => { S.pendingImgs.splice(i, 1); renderPendingImgs(); });
      wrap.append(im, rm); box.append(wrap);
    });
  }

  async function sendChat() {
    if (S.sendingChat) return;
    const inp = $('chatInput');
    const btn = $('sendChatBtn');
    const draftText = (inp && inp.value.trim()) || '';
    const draftImgs = S.pendingImgs.slice();
    if (!draftText && !draftImgs.length) return;
    if (!S.activeAccountId) return toast('请先在顶部选择对话角色（或在右上角设置中配置组长/组员）', true);
    const tsCur = (S.data && S.data.tabState && S.data.tabState[S.activeAccountId]) || {};
    if (tsCur.generating || S.streams[S.activeAccountId]) {
      toast('Muse 正在收尾上一轮，消息已排队（点「⏹ 停止」可立即打断插话）');
    }
    S.sendingChat = true;
    S.forceScrollChatBottom = true;
    if (btn) btn.disabled = true;
    if (inp) { inp.value = ''; inp.style.height = ''; }
    S.pendingImgs = [];
    renderPendingImgs();
    try {
      await callWb('send', { accountId: S.activeAccountId, text: draftText, images: draftImgs });
      await refreshState();
    } catch (e) {
      const msg = String(e?.message || '');
      const likelySubmitted = Boolean(e?.submitted) || /超时|timeout/i.test(msg);
      if (!likelySubmitted) {
        if (inp && !inp.value) inp.value = draftText;
        if (!S.pendingImgs.length && draftImgs.length) {
          S.pendingImgs = draftImgs;
          renderPendingImgs();
        }
      }
      toast(e?.message || '发送失败，请点「看原窗」检查 Muse 页面', true);
      await refreshState();
    } finally {
      S.sendingChat = false;
      if (btn) btn.disabled = false;
    }
  }

  bindEvents();
  MediaThumbDB.init();
  refreshState();
  browser.runtime.onMessage.addListener((m, sender) => {
    if (sender?.tab) return;
    if (!m) return;
    if (m.event === 'bam.workbench.stream' && m.accountId) {
      S.streams[m.accountId] = m.generating ? (m.text || '正在输入…') : '';
      if (m.accountId === S.activeAccountId) renderChat();
      return;
    }
    if (m.event === 'bam.workbench.changed' || m.event === 'bam.muse.changed') {
      refreshState();
      if (m.reason === 'review_uploaded') {
        toast(`收到新视频：${m.title || m.slot || m.batch || '新成片'}`);
      }
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshState();
  });
})();
