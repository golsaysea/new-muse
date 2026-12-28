/* 新建任务模块 · Google Flow（分镜卡片/表格双视图、重做、图文/CSV/JSON/Omni 批量导入、汇总与提交） */
(() => {
  'use strict';
  const { $, el, X, call, toast } = Tk;
  const IMG = /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i;
  const isImage = f => /^image\//.test(f.type) || IMG.test(f.name);
  let D = Tk.draft.blank(), ready = false, problems = [], oneTarget = null;
  const PAID_LOCK_TEXT = '🔒 Veo 3.1 - Lite [Lower Priority] · 0 点数死锁';
  const PAID_LOCK_CHIP_TEXT = '🔒 Veo 3.1 - Lite [Lower Priority] · 0 点';
  const PAID_FALLBACK = {
    id: 'flow_paid',
    name: 'Flow 付费',
    LOCKED_MODEL: 'Veo 3.1 - Lite [Lower Priority]',
    DEFAULT_COUNT: 'x1',
    COUNT_OPTIONS: ['x1', 'x2', 'x3', 'x4'],
    PROJECT_MODES: ['reuse', 'new'],
    DEFAULT_PROJECT_MODE: 'reuse',
    FOOTAGE_OPTIONS: ['帧', '素材'],
    ASPECT_OPTIONS: ['9:16', '16:9'],
    DURATION_OPTIONS: ['4秒', '6秒', '8秒'],
    MAX_REFS: 3,
    fields: [
      { key: 'footage', label: '视频类型', type: 'select', options: ['帧', '素材'], default: '帧', perSegment: true },
      { key: 'aspect', label: '比例', type: 'select', options: ['9:16', '16:9'], labels: { '9:16': '竖屏 9:16', '16:9': '横屏 16:9' }, default: '9:16', perSegment: true },
      { key: 'duration', label: '时长', type: 'select', options: ['4秒', '6秒', '8秒'], default: '8秒', perSegment: true },
      { key: 'count', label: '输出数量', type: 'select', options: ['x1', 'x2', 'x3', 'x4'], default: 'x1' },
      { key: 'projectMode', label: '项目策略', type: 'select', options: ['reuse', 'new'], labels: { reuse: '复用已有项目（默认）', new: '本次新建项目（提交后自动切回复用）' }, default: 'reuse' }
    ],
    fixed: { mode: '视频', model: 'Veo 3.1 - Lite [Lower Priority]', resolution: '720p', requireZeroCost: true },
    optionsFor(key, s) {
      if (key === 'duration') return (s && s.footage === '素材') ? ['8秒'] : ['4秒', '6秒', '8秒'];
      if (key === 'count') return ['x1', 'x2', 'x3', 'x4'];
      if (key === 'projectMode') return ['reuse', 'new'];
      return null;
    },
    normalizeCount(raw) {
      const m = String(raw ?? '').trim().toLowerCase().match(/([1-4])/);
      return m ? 'x' + m[1] : 'x1';
    },
    normalizeAspect(raw) {
      return /16\s*[:：x×*]\s*9|横|landscape/i.test(String(raw ?? '').trim()) ? '16:9' : '9:16';
    },
    normalizeFootage(raw, imageCount = 0) {
      if ((Number(imageCount) || 0) >= 3) return '素材';
      return /素材|reference|ingredient/i.test(String(raw ?? '').trim()) ? '素材' : '帧';
    },
    normalizeDuration(raw, footage = '帧') {
      if (footage === '素材') return '8秒';
      const n = parseInt(String(raw ?? '').replace(/[^\d]/g, ''), 10);
      if (n === 4) return '4秒';
      if (n === 6) return '6秒';
      if (n === 8) return '8秒';
      if (Number.isFinite(n) && n > 0) {
        return ['4秒', '6秒', '8秒'].reduce((a, b) => (Math.abs(parseInt(b, 10) - n) < Math.abs(parseInt(a, 10) - n) ? b : a));
      }
      return '8秒';
    },
    normalizeProjectMode(raw) {
      return String(raw || '').trim().toLowerCase() === 'new' ? 'new' : 'reuse';
    },
    normalize(s) {
      const src = s && typeof s === 'object' ? s : {};
      const footage = this.normalizeFootage(src.footage, src.imageCount);
      const aspect = this.normalizeAspect(src.aspect);
      const duration = this.normalizeDuration(src.duration, footage);
      const count = this.normalizeCount(src.count);
      const projectMode = this.normalizeProjectMode(src.projectMode);
      return { ...src, mode: '视频', model: 'Veo 3.1 - Lite [Lower Priority]', requireZeroCost: true, resolution: '720p', footage, aspect, duration, count, projectMode };
    },
    validateParams({ imageCount } = {}) {
      const n = Number(imageCount) || 0;
      if (n < 0) return { ok: false, error: '图片数量无效' };
      if (n > 3) return { ok: false, error: `Veo 3.1 - Lite [Lower Priority] 最多支持 3 张参考图（当前 ${n} 张），请删减图片` };
      return { ok: true };
    },
    cost: () => 0
  };
  const paidMeta = () => window.BAMPlatforms?.flow_paid || window.BAMFlowPaidMeta || PAID_FALLBACK;
  const flowCreateTier = () => (Tk.store.get('flowCreateTier', 'free') === 'paid' ? 'paid' : 'free');
  const isFlowPaid = () => D.platform === 'flow' && flowCreateTier() === 'paid';
  const ensurePaidSettings = () => {
    if (!D.paidSettings || typeof D.paidSettings !== 'object') D.paidSettings = {};
    return D.paidSettings;
  };
  const fpCall = async (op, p = {}) => {
    const msg = { type: 'bam.flowPaid', op, ...p };
    const r = Tk.sendBg ? await Tk.sendBg(msg) : await browser.runtime.sendMessage(msg);
    if (!r?.ok) throw Error(r?.error || X.noBackend);
    return r.data;
  };
  let paidStateCache = null, paidStateTs = 0, paidStatePending = false, paidAccountsSig = '';
  const normalizePaidAccounts = raw => (
    Array.isArray(raw)
      ? raw
      : (raw && typeof raw === 'object' ? Object.entries(raw).map(([id, a]) => ({ id, ...(a || {}) })) : [])
  );
  const shortProjectId = url => {
    const m = /\/project\/([^/?#]+)/i.exec(String(url || ''));
    const id = m ? m[1] : String(url || '').trim();
    return id.length > 8 ? id.slice(0, 8) : id;
  };
  const accountProjectHistory = acc => {
    const out = [], seen = new Set();
    if (Array.isArray(acc?.projectHistory)) {
      for (const item of acc.projectHistory) {
        const url = String(item?.url || '').trim();
        if (!url || seen.has(url)) continue;
        seen.add(url);
        out.push({ url, title: String(item?.title || '').trim() });
      }
    }
    const lastUrl = String(acc?.lastProjectUrl || '').trim();
    if (lastUrl && !seen.has(lastUrl)) {
      seen.add(lastUrl);
      out.unshift({ url: lastUrl, title: String(acc?.lastProjectTitle || '').trim() });
    }
    return out;
  };
  const calcPaidAccountsSig = list => list.map(a => {
    const hist = accountProjectHistory(a).map(h => `${h.url}|${h.title}`).join(',');
    return `${a.id || ''}:${a.enabled !== false ? 1 : 0}:${a.lastProjectUrl || ''}:${hist}`;
  }).join(';');
  function getPaidAccountsList(triggerFetch = false) {
    if (Array.isArray(Tk.data.flowPaidAccounts)) return Tk.data.flowPaidAccounts;
    if (paidStateCache && paidStateCache.accounts) {
      const list = normalizePaidAccounts(paidStateCache.accounts);
      Tk.data.flowPaidAccounts = list;
      return list;
    }
    if (triggerFetch) refreshPaidState(false);
    return [];
  }
  function refreshPaidState(force = false) {
    if (!isFlowPaid() || paidStatePending) return;
    if (!force && paidStateCache && (Date.now() - paidStateTs < 4000)) return;
    paidStatePending = true;
    fpCall('state').then(st => {
      paidStateCache = st || null;
      paidStateTs = Date.now();
      const list = normalizePaidAccounts(st?.accounts);
      Tk.data.flowPaidAccounts = list;
      const nextSig = calcPaidAccountsSig(list);
      const changed = nextSig !== paidAccountsSig;
      paidAccountsSig = nextSig;
      if (changed && ready && isFlowPaid()) {
        const bf = $('batch-fields');
        const active = document.activeElement;
        const typingInBatch = bf && active && bf.contains(active) && active.tagName === 'INPUT';
        if (!typingInBatch) renderBatchFields();
      }
    }).catch(() => {}).finally(() => {
      paidStatePending = false;
      if (ready && isFlowPaid()) renderSummary();
    });
  }
  if (typeof browser !== 'undefined' && browser.runtime?.onMessage?.addListener) {
    browser.runtime.onMessage.addListener((m, sender) => {
      if (sender?.tab) return;
      if ((m?.event === 'bam.flowPaid.changed' || m?.event === 'bam.flow.changed') && ready && isFlowPaid()) {
        refreshPaidState(true);
      }
      if ((m?.event === 'bam.vids.changed' || m?.event === 'bam.flow.changed') && ready && isVidsP()) {
        renderSummary();
      }
    });
  }
  const VIDS_LOCK_CHIP_TEXT = '🔒 Omni · 720p · x1';
  const VIDS_MIN_SEC = 3;
  const VIDS_MAX_SEC = 15;
  const isVidsP = () => D.platform === 'vids';
  const vidsCall = async (op, p = {}) => {
    const msg = { type: 'bam.vids', op, ...p };
    const r = Tk.sendBg ? await Tk.sendBg(msg) : await browser.runtime.sendMessage(msg);
    if (!r?.ok) throw Error(r?.error || X.noBackend);
    return r.data;
  };
  const vidsMeta = () => window.BAMPlatforms?.vids || Tk.plat('vids');
  const vidsResolveMode = (raw, imageCount = 0) => {
    const m = vidsMeta();
    if (m && typeof m.resolveMode === 'function') return m.resolveMode(raw, imageCount);
    const n = Number(imageCount) || 0;
    if (n >= 2) return 'create';
    const s = String(raw ?? '').trim().toLowerCase();
    if (/添加动画|图生|animate|image/.test(s)) return 'animate';
    if (/文生|创建|create|text/.test(s)) return 'create';
    return n === 1 ? 'animate' : 'create';
  };
  const vidsParseSec = v => {
    const m = vidsMeta();
    if (m && typeof m.parseSec === 'function') return m.parseSec(v);
    const n = parseInt(String(v ?? '').replace(/[^\d]/g, ''), 10);
    return Number.isFinite(n) && n > 0 ? Math.max(VIDS_MIN_SEC, Math.min(VIDS_MAX_SEC, n)) : 8;
  };
  const clampVidsDuration = raw => {
    const s = String(raw ?? '').trim();
    if (!s) return { value: '8秒', changed: false };
    const n = parseInt(s.replace(/[^\d-]/g, ''), 10);
    if (!Number.isFinite(n)) return { value: '8秒', changed: false };
    const clamped = Math.max(VIDS_MIN_SEC, Math.min(VIDS_MAX_SEC, n));
    return {
      value: `${clamped}秒`,
      changed: n !== clamped,
      from: `${n}秒`,
      to: `${clamped}秒`
    };
  };
  const adjustVidsAspect = raw => {
    const s = String(raw ?? '').trim();
    if (!s) return { value: '9:16', changed: false };
    const norm = s.replace(/[：x×*]/g, ':').replace(/\s+/g, '').toLowerCase();
    if (norm === '9:16' || /^(?:竖|竖屏|竖版|portrait)$/.test(norm)) return { value: '9:16', changed: false };
    if (norm === '16:9' || /^(?:横|横屏|横版|landscape)$/.test(norm)) return { value: '16:9', changed: false };
    let target = '9:16';
    if (/^(?:3:4|2:3|4:5|9:21)/.test(norm) || /竖|portrait/.test(norm)) target = '9:16';
    else if (/^(?:1:1|4:3|3:2|21:9)/.test(norm) || /横|landscape|square/.test(norm)) target = '16:9';
    else {
      const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(norm);
      if (m) {
        const w = Number(m[1]), h = Number(m[2]);
        if (w > 0 && h > 0) target = w >= h ? '16:9' : '9:16';
      }
    }
    return { value: target, changed: norm !== target, from: s, to: target };
  };
  const normalizeVidsAspect = raw => adjustVidsAspect(raw).value;
  const vidsBatchMode = () => {
    const m = String(D.settings?.vidsMode || 'auto').trim();
    return (m === 'create' || m === 'animate') ? m : 'auto';
  };
  const vidsSegMode = g => {
    const m = String(g?.vidsMode || vidsBatchMode() || 'auto').trim();
    return (m === 'create' || m === 'animate') ? m : 'auto';
  };
  const vidsRemainingSec = a => {
    if (!a || a.quotaExhausted === true || a.state === 'quota') return null;
    if (a.remainingSeconds != null && a.remainingSeconds !== '' && Number.isFinite(Number(a.remainingSeconds))) {
      return Math.max(0, Math.floor(Number(a.remainingSeconds)));
    }
    return null;
  };
  const vidsFallbackSec = a => {
    if (!a || a.quotaExhausted === true || a.state === 'quota') return 0;
    const real = vidsRemainingSec(a);
    if (real !== null) return real;
    const lim = Number.isFinite(Number(a.limitSeconds)) && Number(a.limitSeconds) > 0 ? Math.floor(Number(a.limitSeconds)) : 250;
    const used = Number.isFinite(Number(a.usedSeconds)) && Number(a.usedSeconds) >= 0 ? Math.floor(Number(a.usedSeconds)) : 0;
    return Math.max(0, lim - used);
  };
  const vidsPoolStats = () => {
    const all = Array.isArray(Tk.data.vidsAccounts) ? Tk.data.vidsAccounts : [];
    const usable = all.filter(a =>
      a && a.enabled !== false && !a.busy
      && a.state !== 'unusable' && a.status !== 'bad'
      && a.state !== 'signedOut' && a.signedIn !== false
      && !['signedOut', 'loginFailed', 'noAccess', 'attention', 'unusual'].includes(a.flowStatus)
      && a.state !== 'quota' && a.quotaExhausted !== true
      && (vidsRemainingSec(a) === null || vidsRemainingSec(a) >= VIDS_MIN_SEC)
    );
    const checked = usable.filter(a => vidsRemainingSec(a) !== null);
    const realRemSec = checked.reduce((n, a) => n + vidsRemainingSec(a), 0);
    const fallbackRemSec = usable.reduce((n, a) => n + vidsFallbackSec(a), 0);
    return { total: all.length, usableCount: usable.length, checkedCount: checked.length, realRemSec, fallbackRemSec };
  };

  const plat = () => (isFlowPaid() ? paidMeta() : (Tk.plat(D.platform) || Tk.plat('flow')));
  const isNbP = () => D.platform === 'nanobanana';
  const persist = () => { if (ready) Tk.draft.save(D); };
  const isOtherCreatePlat = () => !!(Tk.createShell && ((!Tk.createShell.isFlow() && !Tk.createShell.isVids()) || Tk.createShell.isNb()));

  const newSeg = (extra = {}) => ({
    key: Tk.newKey(),
    imageId: null,
    imageName: '',
    prompt: '',
    duration: defaults().duration,
    footage: defaults().footage || '帧',
    ...(isVidsP() ? { vidsMode: vidsBatchMode() } : {}),
    aspect: defaults().aspect,
    resolution: defaults().resolution || '720p',
    ...extra
  });
  const optsOf = (f, s = defaults()) => (plat().optionsFor && plat().optionsFor(f.key, s)) || f.options;

  function syncFlowToVids() {
    const aspectChanges = new Set(), durChanges = new Set();
    if (D.settings?.aspect) {
      const ar = adjustVidsAspect(D.settings.aspect);
      if (ar.changed) aspectChanges.add(`${ar.from}→${ar.to}`);
      D.settings.aspect = ar.value;
    }
    if (D.settings?.duration) {
      const dr = clampVidsDuration(D.settings.duration);
      if (dr.changed) durChanges.add(`${dr.from}→${dr.to}`);
      D.settings.duration = dr.value;
    }
    if (!D.settings) D.settings = {};
    if (!['auto', 'create', 'animate'].includes(D.settings.vidsMode)) D.settings.vidsMode = 'auto';
    const fitOne = g => {
      const ar = adjustVidsAspect(g.aspect || D.settings.aspect || '9:16');
      if (ar.changed) aspectChanges.add(`${ar.from}→${ar.to}`);
      g.aspect = ar.value;
      const dr = clampVidsDuration(g.duration || D.settings.duration || '8秒');
      if (dr.changed) durChanges.add(`${dr.from}→${dr.to}`);
      g.duration = dr.value;
      if (!['auto', 'create', 'animate'].includes(g.vidsMode)) {
        g.vidsMode = g.footage === '素材' ? 'create' : 'auto';
      } else if (g.footage === '素材' && g.vidsMode === 'auto') {
        g.vidsMode = 'create';
      }
    };
    for (const p of D.products) p.segments.forEach(fitOne);
    (D.redo || []).forEach(fitOne);
    const notes = [];
    if (aspectChanges.size) notes.push(`比例自动矫正：${[...aspectChanges].slice(0, 4).join('、')}`);
    if (durChanges.size) notes.push(`时长已夹紧至 3~15 秒：${[...durChanges].slice(0, 4).join('、')}`);
    return notes;
  }

  function syncVidsToFlow() {
    const syncOne = g => {
      const cnt = flowFilledCount(g);
      if (cnt >= 3 || hasSlotAny(g, 2) || hasSlotAny(g, 3)) {
        g.footage = '素材';
      } else if (g.vidsMode === 'create' && cnt === 1) {
        g.footage = '素材';
      } else if (g.vidsMode === 'animate') {
        g.footage = '帧';
      } else if (!g.footage) {
        g.footage = '帧';
      }
    };
    for (const p of D.products) p.segments.forEach(syncOne);
    (D.redo || []).forEach(syncOne);
  }

  function fitSegments() {
    if (!plat().normalize) return;
    const s = defaults();
    if (isVidsP()) {
      const fitVids = g => {
        g.aspect = normalizeVidsAspect(g.aspect || s.aspect);
        g.duration = clampVidsDuration(g.duration || s.duration).value;
        g.resolution = '720p';
      };
      for (const p of D.products) p.segments.forEach(fitVids);
      (D.redo || []).forEach(fitVids);
      return;
    }
    if (isFlowPaid()) {
      const pm = paidMeta();
      const fitPaid = g => {
        syncFlowMode(g);
        const norm = pm.normalize({ ...s, footage: g.footage || s.footage, aspect: g.aspect || s.aspect, duration: g.duration || s.duration, imageCount: flowFilledCount(g) });
        g.footage = norm.footage;
        g.aspect = norm.aspect;
        g.duration = norm.duration;
      };
      for (const p of D.products) p.segments.forEach(fitPaid);
      (D.redo || []).forEach(fitPaid);
      return;
    }
    const durField = plat().fields.find(x => x.key === 'duration');
    const okDurs = durField ? optsOf(durField, s) : null;
    const resField = plat().fields.find(x => x.key === 'resolution');
    const okRes = resField ? optsOf(resField, s) : null;
    if (okRes && D.settings.resolution && !okRes.includes(D.settings.resolution)) {
      D.settings.resolution = plat().normalize({ ...s, resolution: D.settings.resolution }).resolution;
    }
    const fit = g => {
      if (okDurs && g.duration && !okDurs.includes(g.duration)) g.duration = plat().normalize({ ...s, duration: g.duration }).duration;
      if (okRes && g.resolution && !okRes.includes(g.resolution)) g.resolution = plat().normalize({ ...s, resolution: g.resolution }).resolution;
    };
    for (const p of D.products) p.segments.forEach(fit);
    (D.redo || []).forEach(fit);
  }

  const lockOne = (sel, opts) => { if (opts.length === 1) { sel.disabled = true; sel.value = String(opts[0]); sel.title += '（这个模型固定 ' + opts[0] + '）'; } };

  const FLOW_SLOTS = [
    { idKey: 'imageId', nameKey: 'imageName', label: '图1' },
    { idKey: 'endImageId', nameKey: 'endImageName', label: '图2' },
    { idKey: 'image3Id', nameKey: 'image3Name', label: '图3' },
    { idKey: 'image4Id', nameKey: 'image4Name', label: '图4' },
    { idKey: 'image5Id', nameKey: 'image5Name', label: '图5' },
    { idKey: 'image6Id', nameKey: 'image6Name', label: '图6' },
    { idKey: 'image7Id', nameKey: 'image7Name', label: '图7' }
  ];
  const slotOf = idx => FLOW_SLOTS[idx] || FLOW_SLOTS[0];
  const hasSlotAny = (g, idx) => { const s = slotOf(idx); return !!(g && (g[s.idKey] || String(g[s.nameKey] || '').trim())); };
  const flowFilledCount = g => FLOW_SLOTS.slice(0, maxFlowSlots()).filter(s => g && g[s.idKey]).length;
  const flowNeedsRefMode = g => hasSlotAny(g, 2) || hasSlotAny(g, 3);
  const maxFlowSlots = () => (isVidsP() ? 7 : (isFlowPaid() ? (paidMeta().MAX_REFS || 3) : 4));
  const segVisibleSlots = g => {
    const cap = maxFlowSlots();
    let highest = 1;
    for (let i = cap - 1; i >= 2; i--) {
      if (hasSlotAny(g, i)) { highest = i; break; }
    }
    return Math.min(cap, Math.max(2, Number(g && g.slotCount) || 2, highest + 1));
  };
  function syncFlowMode(g) {
    if (D.platform !== 'dola' && !isNbP() && !isVidsP() && flowNeedsRefMode(g)) g.footage = '素材';
  }
  function clearFlowSlot(g, idx) {
    if (idx <= 0) return;
    // Shift slots idx+1..last down if removing slot >= 2 so 图3~图7 stay contiguous without empty holes
    if (idx >= 2) {
      const last = FLOW_SLOTS.length - 1;
      for (let k = idx; k < last; k++) {
        const cur = slotOf(k), nxt = slotOf(k + 1);
        g[cur.idKey] = g[nxt.idKey] || null;
        g[cur.nameKey] = g[nxt.nameKey] || '';
      }
      const tail = slotOf(last);
      g[tail.idKey] = null; g[tail.nameKey] = '';
      let highest = 1;
      for (let k = last; k >= 2; k--) {
        if (hasSlotAny(g, k)) { highest = k; break; }
      }
      g.slotCount = Math.max(2, highest + 1);
    } else {
      const s = slotOf(idx);
      g[s.idKey] = null; g[s.nameKey] = '';
    }
    syncFlowMode(g);
  }

  function segSettings(g) {
    syncFlowMode(g);
    const box = el('div', 'sset');
    if (isVidsP()) {
      const imgCount = flowFilledCount(g);
      const autoEff = vidsResolveMode('auto', imgCount);
      const modeSel = el('select', 'sdur');
      modeSel.title = '生成方式（0 图或 2~7 图走 create，1 图默认走图生 animate）';
      const modeOpts = [
        ['auto', imgCount >= 2 ? '自动 (多图)' : (autoEff === 'animate' ? '自动 (图生)' : '自动 (文生)')],
        ['create', imgCount >= 2 ? '多图生成' : '文生视频'],
        ['animate', '图生视频']
      ];
      for (const [val, txt] of modeOpts) {
        const opt = Object.assign(el('option', '', txt), { value: val });
        if (val === 'animate' && imgCount >= 2) opt.disabled = true;
        modeSel.append(opt);
      }
      let curMode = vidsSegMode(g);
      if (imgCount >= 2 && curMode === 'animate') curMode = 'auto';
      modeSel.value = curMode;
      modeSel.onchange = () => {
        g.vidsMode = modeSel.value;
        if (g.vidsMode === 'create' && imgCount === 1) g.footage = '素材';
        else if (g.vidsMode === 'animate' || g.vidsMode === 'auto') g.footage = '帧';
        afterChange();
      };
      box.append(modeSel);

      const arSel = el('select', 'sdur');
      arSel.title = '画面比例';
      for (const [val, txt] of [['9:16', '竖屏 9:16'], ['16:9', '横屏 16:9']]) {
        arSel.append(Object.assign(el('option', '', txt), { value: val }));
      }
      arSel.value = normalizeVidsAspect(g.aspect || defaults().aspect);
      arSel.onchange = () => { g.aspect = arSel.value; afterChange(); };
      box.append(arSel);

      const durField = plat().fields.find(x => x.key === 'duration');
      const durOpts = (durField && optsOf(durField, defaults())) || Array.from({ length: 13 }, (_, i) => `${i + 3}秒`);
      const durSel = el('select', 'sdur');
      durSel.title = '视频时长（3～15 秒全 13 档）';
      for (const o of durOpts) durSel.append(Object.assign(el('option', '', o), { value: o }));
      const curDur = clampVidsDuration(g.duration || defaults().duration).value;
      durSel.value = durOpts.includes(curDur) ? curDur : '8秒';
      durSel.onchange = () => { g.duration = durSel.value; afterChange(); };
      box.append(durSel);
      return box;
    }
    const lockRef = D.platform !== 'dola' && !isNbP() && flowNeedsRefMode(g);
    const paid = isFlowPaid();
    const keys = isNbP() ? ['aspect', 'resolution'] : (paid ? ['footage', 'aspect', 'duration'] : ['duration', 'footage']);
    for (const key of keys) {
      const f = plat().fields.find(x => x.key === key); if (!f) continue;
      const s = el('select', 'sdur'); s.title = key === 'footage' && lockRef ? (paid ? '3 张图片需使用「素材」模式' : '3～4 张图片需使用「素材」模式') : f.label;
      const opts = optsOf(f, paid ? { ...defaults(), footage: g.footage || defaults().footage } : defaults());
      for (const o of opts) {
        const opt = Object.assign(el('option', '', (f.labels && f.labels[o]) || o), { value: o });
        if (key === 'footage' && lockRef && o === '帧') opt.disabled = true;
        s.append(opt);
      }
      const curVal = g[key] || f.default;
      s.value = opts.includes(curVal) ? curVal : String(opts[0]);
      s.onchange = () => {
        g[key] = s.value;
        syncFlowMode(g);
        if (paid && g.footage === '素材') g.duration = '8秒';
        afterChange();
      };
      lockOne(s, opts);
      box.append(s);
    }
    return box;
  }

  const newProduct = (name = '', segs = [newSeg()]) => ({ key: Tk.newKey(), name, open: true, segments: segs });
  const defaults = () => {
    const src = isFlowPaid() ? ensurePaidSettings() : D.settings;
    const s = {};
    for (const f of plat().fields) {
      const raw = (isVidsP() && f.key === 'mode') ? src.vidsMode : src[f.key];
      s[f.key] = raw ?? f.default;
    }
    if (isVidsP()) {
      const vm = vidsMeta();
      s.model = vm?.LOCKED_MODEL || 'Omni 1.2 Flash';
      s.resolution = vm?.LOCKED_RESOLUTION || '720p';
      s.count = vm?.LOCKED_COUNT || 1;
      s.mode = vidsBatchMode();
      s.aspect = normalizeVidsAspect(s.aspect || '9:16');
      s.duration = clampVidsDuration(s.duration || '8秒').value;
      return s;
    }
    if (isFlowPaid()) {
      const pm = paidMeta();
      s.model = pm.LOCKED_MODEL;
      s.resolution = '720p';
      s.requireZeroCost = true;
      s.footage = pm.normalizeFootage ? pm.normalizeFootage(s.footage, 0) : (s.footage === '素材' ? '素材' : '帧');
      s.aspect = pm.normalizeAspect ? pm.normalizeAspect(s.aspect) : (s.aspect === '16:9' ? '16:9' : '9:16');
      s.duration = pm.normalizeDuration ? pm.normalizeDuration(s.duration, s.footage) : (s.footage === '素材' ? '8秒' : (s.duration || '8秒'));
      s.count = pm.normalizeCount ? pm.normalizeCount(s.count) : (s.count || 'x1');
      s.projectMode = pm.normalizeProjectMode ? pm.normalizeProjectMode(s.projectMode) : (s.projectMode === 'new' ? 'new' : 'reuse');
      s.projectName = String(src.projectName || '');
      s.projectUrl = String(src.projectUrl || '');
      s.projectTitle = String(src.projectTitle || '');
    }
    return s;
  };
  const copiesOf = () => {
    if (isVidsP()) return 1;
    if (isFlowPaid()) {
      const m = String(defaults().count || 'x1').match(/([1-4])/);
      return m ? Number(m[1]) : 1;
    }
    return Math.max(1, parseInt(defaults().copies, 10) || 1);
  };

  function segRefIds(g) {
    if (D.platform === 'dola' && Array.isArray(g.imageIds) && g.imageIds.length) return g.imageIds.filter(Boolean);
    return FLOW_SLOTS.slice(0, maxFlowSlots()).map(s => g[s.idKey]).filter(Boolean);
  }

  function totals() {
    const f = plat(), s = defaults(), copies = copiesOf(), isDola = D.platform === 'dola', vids = isVidsP();
    const slotIndices = Array.from({ length: maxFlowSlots() }, (_, i) => i);
    const t = { products: D.products.length, segs: 0, videos: 0, points: 0, unknown: false, problems: [] };
    D.products.forEach((p, pi) => p.segments.forEach((g, si) => {
      syncFlowMode(g);
      t.segs++; t.videos += copies;
      const pLabel = p.name || X.prodDefault(pi + 1);
      const c = f.cost({ ...s, duration: g.duration || s.duration, resolution: g.resolution || s.resolution }); if (c == null) t.unknown = true; else t.points += c * copies;
      if (isNbP()) {
        const missingNamedIdx = slotIndices.find(idx => { const sl = slotOf(idx); return g[sl.nameKey] && !g[sl.idKey]; });
        if (missingNamedIdx !== undefined) {
          const sl = slotOf(missingNamedIdx);
          t.problems.push({ key: g.key, text: `「${pLabel}」第 ${si + 1} 条：${sl.label}「${g[sl.nameKey]}」还没有对应的图片` });
        } else if (f.validateParams) {
          const v = f.validateParams({ model: s.model, resolution: g.resolution || s.resolution, aspect: g.aspect || s.aspect, imageCount: flowFilledCount(g), prompt: g.prompt });
          if (!v.ok) t.problems.push({ key: g.key, text: `「${pLabel}」第 ${si + 1} 条：${v.error}` });
        }
      } else if (vids) {
        const missingNamedIdx = slotIndices.find(idx => { const sl = slotOf(idx); return g[sl.nameKey] && !g[sl.idKey]; });
        const filled = flowFilledCount(g);
        if (!g.prompt.trim()) t.problems.push({ key: g.key, text: X.probNoPrompt(pLabel, si + 1) });
        else if (missingNamedIdx !== undefined) {
          const sl = slotOf(missingNamedIdx);
          const fn = missingNamedIdx === 0
            ? X.probNoImage(pLabel, si + 1) + `（${g.imageName}）`
            : (X.probSlotMissing ? X.probSlotMissing(pLabel, si + 1, missingNamedIdx + 1, g[sl.nameKey]) : X.probEndMissing(pLabel, si + 1, g[sl.nameKey]));
          t.problems.push({ key: g.key, text: fn });
        } else if (f.validateParams) {
          const v = f.validateParams({ prompt: g.prompt, mode: vidsSegMode(g), imageCount: filled });
          if (!v.ok) t.problems.push({ key: g.key, text: `「${pLabel}」第 ${si + 1} 个片段：${v.error}` });
        }
      } else if (isDola) {
        const refs = segRefIds(g);
        if (!g.imageId && g.imageName) t.problems.push({ key: g.key, text: X.probNoImage(pLabel, si + 1) + `（${g.imageName}）` });
        else if (!g.prompt.trim()) t.problems.push({ key: g.key, text: X.probNoPrompt(pLabel, si + 1) });
        else if (f.validateParams) {
          const v = f.validateParams({ model: s.model, duration: g.duration || s.duration, aspect: g.aspect || s.aspect, imageCount: refs.length });
          if (!v.ok) t.problems.push({ key: g.key, text: `「${pLabel}」第 ${si + 1} 个片段：${v.error}` });
        }
      } else {
        const missingNamedIdx = slotIndices.find(idx => { const sl = slotOf(idx); return g[sl.nameKey] && !g[sl.idKey]; });
        const filled = flowFilledCount(g);
        if (!g.prompt.trim()) t.problems.push({ key: g.key, text: X.probNoPrompt(pLabel, si + 1) });
        else if (missingNamedIdx !== undefined) {
          const sl = slotOf(missingNamedIdx);
          const fn = missingNamedIdx === 0
            ? X.probNoImage(pLabel, si + 1) + `（${g.imageName}）`
            : (X.probSlotMissing ? X.probSlotMissing(pLabel, si + 1, missingNamedIdx + 1, g[sl.nameKey]) : X.probEndMissing(pLabel, si + 1, g[sl.nameKey]));
          t.problems.push({ key: g.key, text: fn });
        } else if (f.validateParams) {
          const v = f.validateParams({ model: s.model, footage: g.footage || s.footage, imageCount: filled });
          if (!v.ok) t.problems.push({ key: g.key, text: `「${pLabel}」第 ${si + 1} 个片段：${v.error}` });
        }
      }
    }));
    (D.redo || []).forEach(r => {
      syncFlowMode(r);
      const name = X.redoCard(r.productName, r.segNo);
      t.segs++; t.videos++; t.redo = (t.redo || 0) + 1;
      const c = f.cost({ ...s, duration: r.duration || s.duration, resolution: r.resolution || s.resolution }); if (c == null) t.unknown = true; else t.points += c;
      if (isNbP()) {
        if (!r.prompt.trim() && !r.imageId) t.problems.push({ key: r.key, text: X.probRedoNoPrompt(name) });
      } else if (!r.prompt.trim()) t.problems.push({ key: r.key, text: X.probRedoNoPrompt(name) });
      else if (vids && f.validateParams) {
        const v = f.validateParams({ prompt: r.prompt, mode: vidsSegMode(r), imageCount: flowFilledCount(r) });
        if (!v.ok) t.problems.push({ key: r.key, text: `重新生成「${name}」：${v.error}` });
      } else if (!isDola && f.validateParams) {
        const v = f.validateParams({ model: s.model, footage: r.footage || s.footage, imageCount: flowFilledCount(r) });
        if (!v.ok) t.problems.push({ key: r.key, text: `重新生成「${name}」：${v.error}` });
      }
    });
    if (D.products.length && !D.batch.trim()) t.problems.push({ key: 'batch', text: X.probNoBatch });
    return t;
  }

  const prodPoints = p => { const s = defaults(), c = copiesOf(); let n = 0; for (const g of p.segments) n += (plat().cost({ ...s, duration: g.duration || s.duration, resolution: g.resolution || s.resolution }) ?? 0) * c; return n; };

  async function storeFiles(entries) {
    if (Tk.prepImages) {
      const maybe = entries.filter(e => Tk.maybeImg(e.file)), skipped = entries.length - maybe.length;
      if (skipped) toast(X.notImages(skipped), true);
      const out = [], badAll = [];
      for (const e of maybe) {
        const { ok, bad } = await Tk.prepImages([e.file]);
        if (bad.length) badAll.push(...bad);
        if (ok[0]) {
          const f = ok[0];
          const r = await Tk.draft.addImage(D, f);
          const rel = e.path ? e.path.replace(/[^/]+$/, f.name) : f.name;
          out.push({ ...r, path: rel });
        }
      }
      if (badAll.length && Tk.imgFail) Tk.imgFail(badAll);
      return out;
    }
    const imgs = entries.filter(e => isImage(e.file)), skipped = entries.length - imgs.length;
    if (skipped) toast(X.notImages(skipped), true);
    const out = [];
    for (const e of imgs) { const r = await Tk.draft.addImage(D, e.file); out.push({ ...r, path: e.path || e.file.name }); }
    return out;
  }

  function groupProducts(list) {
    const solo = [], groups = new Map();
    for (const x of list) { const parts = x.path.split('/').filter(Boolean); if (parts.length >= 3) { const k = parts[1]; (groups.get(k) || groups.set(k, []).get(k)).push(x); } else solo.push(x); }
    const prods = [...solo.map(x => ({ name: Tk.stem(x.name), items: [x] })), ...[...groups].map(([name, items]) => ({ name, items }))];
    for (const p of prods) p.items.sort((a, b) => Tk.natural(a.name, b.name));
    return prods.sort((a, b) => Tk.natural(a.name, b.name));
  }

  async function addAsProducts(entries) {
    let list = await storeFiles(entries); if (!list.length) return;
    const claimed = list.filter(x => claimMissing(x));
    list = list.filter(x => !claimed.includes(x));
    if (claimed.length) toast(X.filledRows(claimed.length));
    if (!list.length) { afterChange(); return; }
    const prods = groupProducts(list);
    for (const p of prods) D.products.push(newProduct(Tk.draft.safeName(p.name), p.items.map(x => newSeg({ imageId: x.id, imageName: x.name }))));
    fillMissing(); afterChange(); toast(X.addedProducts(prods.length, list.length));
  }

  async function appendSegments(prod, entries) {
    const list = (await storeFiles(entries)).sort((a, b) => Tk.natural(a.name, b.name)); if (!list.length) return;
    for (const x of list) { const free = prod.segments.find(g => !g.imageId && !g.prompt.trim() && !g.imageName); if (free && prod.segments.length === 1) Object.assign(free, { imageId: x.id, imageName: x.name }); else prod.segments.push(newSeg({ imageId: x.id, imageName: x.name })); }
    fillMissing(); afterChange(); toast(X.addedSegments(list.length));
  }

  async function replaceImage(seg, entries) {
    if (seg && seg.addMulti && D.platform === 'dola') {
      const list = await storeFiles(entries); if (!list.length) return;
      const g = seg.seg;
      const cur = segRefIds(g);
      for (const x of list) {
        if (cur.length >= 10) { toast('Dola 单片段最多支持 10 张参考图', true); break; }
        cur.push(x.id);
        if (!g.imageId) { g.imageId = x.id; g.imageName = x.name; }
      }
      g.imageIds = cur;
      afterChange();
      return;
    }
    if (seg && seg.addFlowExtra) {
      const list = (await storeFiles(entries)).sort((a, b) => Tk.natural(a.name, b.name));
      if (!list.length) return;
      const g = seg.seg;
      const cap = maxFlowSlots();
      const maxMsg = isVidsP() ? `Vids 单片段最多支持 ${cap} 张参考图` : (isFlowPaid() ? `Veo 3.1 - Lite [Lower Priority] 单片段最多支持 ${cap} 张参考图` : 'Flow 单片段最多支持 4 张图片');
      let startIdx = FLOW_SLOTS.slice(0, cap).findIndex(s => !g[s.idKey]);
      if (startIdx < 0) { toast(maxMsg, true); return; }
      let placed = 0;
      for (const x of list) {
        while (startIdx < cap && g[FLOW_SLOTS[startIdx].idKey]) startIdx++;
        if (startIdx >= cap) { toast(maxMsg + '，超出部分已忽略', true); break; }
        const sl = FLOW_SLOTS[startIdx++];
        g[sl.idKey] = x.id; g[sl.nameKey] = x.name; placed++;
      }
      if (placed) {
        g.slotCount = Math.max(segVisibleSlots(g), startIdx);
        syncFlowMode(g);
        if (isFlowPaid() && g.footage === '素材') g.duration = '8秒';
        afterChange();
      }
      return;
    }
    const list = (await storeFiles(entries)).sort((a, b) => Tk.natural(a.name, b.name));
    if (!list.length) return;
    const g = (seg && seg.seg) || seg;
    const baseIdx = seg && typeof seg.slotIdx === 'number' ? seg.slotIdx : (seg && seg.end ? 1 : 0);
    if (list.length > 1 && D.platform !== 'dola') {
      const cap = maxFlowSlots();
      const overMsg = isVidsP() ? `Vids 单片段最多支持 ${cap} 张参考图，超出部分已忽略` : (isFlowPaid() ? `Veo 3.1 - Lite [Lower Priority] 单片段最多支持 ${cap} 张参考图，超出部分已忽略` : 'Flow 单片段最多支持 4 张图片，超出部分已忽略');
      for (let i = 0; i < list.length; i++) {
        const idx = baseIdx + i;
        if (idx >= cap) { toast(overMsg, true); break; }
        const sl = slotOf(idx);
        g[sl.idKey] = list[i].id; g[sl.nameKey] = list[i].name;
      }
      g.slotCount = Math.max(segVisibleSlots(g), Math.min(cap, baseIdx + list.length));
      syncFlowMode(g);
      if (isFlowPaid() && g.footage === '素材') g.duration = '8秒';
      afterChange();
      return;
    }
    const [x] = list;
    const sl = slotOf(baseIdx);
    g[sl.idKey] = x.id; g[sl.nameKey] = x.name;
    if (baseIdx === 0 && Array.isArray(g.imageIds) && g.imageIds.length) g.imageIds[0] = x.id;
    g.slotCount = Math.max(segVisibleSlots(g), baseIdx + 1);
    syncFlowMode(g);
    afterChange();
  }

  function claimMissing(x) {
    let hit = false;
    const same = n => Tk.stem(n).toLowerCase() === Tk.stem(x.name).toLowerCase();
    for (const p of D.products) for (const g of p.segments) {
      for (const sl of FLOW_SLOTS) {
        if (!g[sl.idKey] && g[sl.nameKey] && same(g[sl.nameKey])) { g[sl.idKey] = x.id; hit = true; }
      }
      if (hit) syncFlowMode(g);
    }
    return hit;
  }

  function fillMissing() {
    for (const p of D.products) for (const g of p.segments) {
      for (const sl of FLOW_SLOTS) {
        if (!g[sl.idKey] && g[sl.nameKey]) { const id = libFind(g[sl.nameKey]); if (id) g[sl.idKey] = id; }
      }
      syncFlowMode(g);
    }
  }

  const libFind = name => {
    const n = String(name).trim().toLowerCase(); if (!n) return null;
    const hit = D.lib[n] || D.lib[Tk.stem(n)] || Object.entries(D.lib).find(([k]) => Tk.stem(k) === Tk.stem(n))?.[1];
    if (hit) return hit;
    const num = /^\d+$/.test(Tk.stem(n)) ? Number(Tk.stem(n)) : null;
    return num == null ? null : Object.entries(D.lib).find(([k]) => /^\d+$/.test(Tk.stem(k)) && Number(Tk.stem(k)) === num)?.[1] || null;
  };

  async function walk(entry, out) {
    if (entry.isFile) await new Promise(r => entry.file(f => { out.push({ file: f, path: entry.fullPath.replace(/^\//, '') }); r(); }, r));
    else if (entry.isDirectory) {
      const rd = entry.createReader(); let all = [];
      for (;;) { const b = await new Promise(r => rd.readEntries(r, () => r([]))); if (!b.length) break; all = all.concat(b); }
      for (const c of all) await walk(c, out);
    }
  }

  async function filesFromDrop(dt) {
    const entries = [], loose = [];
    for (const it of [...(dt.items || [])]) { const en = it.webkitGetAsEntry && it.webkitGetAsEntry(); if (en) entries.push(en); else { const f = it.getAsFile && it.getAsFile(); if (f) loose.push({ file: f, path: f.name }); } }
    const out = [...loose];
    for (const en of entries) await walk(en, out);
    return out.length ? out : [...(dt.files || [])].map(f => ({ file: f, path: f.name }));
  }

  const fromInput = files => [...files].map(f => ({ file: f, path: f.webkitRelativePath || f.name }));
  function dropZone(node, handler) {
    node.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); node.classList.add('over'); });
    node.addEventListener('dragleave', e => { if (!node.contains(e.relatedTarget)) node.classList.remove('over'); });
    node.addEventListener('drop', async e => { e.preventDefault(); e.stopPropagation(); node.classList.remove('over'); try { handler(await filesFromDrop(e.dataTransfer)); } catch (err) { toast(err.message, true); } });
  }

  let slotPopEl = null, activeSlotPop = null, activePromptClose = null;
  function closeFlowPopovers() {
    if (activePromptClose) activePromptClose();
    if (activeSlotPop) closeSlotPop(true);
  }
  if (Tk.onClosePopovers) Tk.onClosePopovers(closeFlowPopovers);

  function afterChange(opts) {
    if (!D.products.length) D.tableSlots = 2;
    renderProducts(); renderRedo(); renderSummary();
    if (opts && opts.immediate) Tk.draft.saveNow(D);
    else persist();
  }
  const tableView = () => Tk.store.get('createView', 'card') === 'table';

  function renderProducts() {
    if (activePromptClose) activePromptClose();
    if (activeSlotPop) { activeSlotPop = null; if (slotPopEl) slotPopEl.hidden = true; }
    const box = $('products'); box.replaceChildren();
    const segs = D.products.reduce((n, p) => n + p.segments.length, 0);
    $('create-count').textContent = segs ? (isNbP() ? `${D.products.length} 组 · ${segs} 条生图` : `${D.products.length} 个任务 · ${segs} 个片段`) : '';
    $('drop').classList.toggle('compact', segs > 0);
    if (tableView()) return renderTable(box);
    D.products.forEach((p, pi) => {
      const card = el('div', 'pcard'); card.dataset.key = p.key;
      const head = el('div', 'phead');
      const fold = Tk.btn(p.open ? '▾' : '▸', () => { p.open = !p.open; afterChange(); }, 'fold');
      const name = el('input'); name.type = 'text'; name.value = p.name; name.placeholder = X.prodDefault(pi + 1); name.className = 'pname';
      name.oninput = () => { p.name = name.value; persist(); renderSummary(); };
      const meta = el('span', 'gm', isVidsP()
        ? `${p.segments.length} 个片段 · ${prodPoints(p)} 秒`
        : X.prodSummary(p.segments.length, prodPoints(p)));
      head.append(fold, el('span', 'pno', String(pi + 1).padStart(2, '0')), name, meta, el('span', 'grow'),
        Tk.btn(X.copy, () => { D.products.splice(pi + 1, 0, { ...structuredClone(p), key: Tk.newKey(), segments: p.segments.map(g => ({ ...structuredClone(g), key: Tk.newKey() })) }); afterChange(); }, 'sm'),
        Tk.btn(X.del, async () => { if (await Tk.ask(X.confirmDelProduct(p.name || X.prodDefault(pi + 1)), X.del, true)) { D.products.splice(pi, 1); afterChange(); } }, 'sm danger'));
      card.append(head);
      if (p.open) {
        p.segments.forEach((g, si) => card.append(segRow(p, pi, g, si)));
        const foot = el('div', 'pfoot');
        foot.append(Tk.btn(X.addSeg, () => { const last = p.segments[p.segments.length - 1]; p.segments.push(newSeg(last && last.imageId ? { imageId: last.imageId, imageName: last.imageName } : {})); afterChange(); }, 'sm'));
        card.append(foot);
      }
      dropZone(card, entries => appendSegments(p, entries));
      box.append(card);
    });
  }

  function applySlotNameValue(g, idx, rawVal) {
    const sl = slotOf(idx), key = sl.nameKey, v = String(rawVal || '').trim();
    const curStem = Tk.stem(g[key] || '');
    if (v === curStem || v === (g[key] || '')) return false;
    if (!v) {
      if (idx === 0) { g.imageId = null; g.imageName = ''; syncFlowMode(g); }
      else clearFlowSlot(g, idx);
      return true;
    }
    g[key] = v;
    g[sl.idKey] = libFind(v) || null;
    syncFlowMode(g);
    return true;
  }

  function closeSlotPop(commit = true) {
    if (!activeSlotPop) return;
    const cur = activeSlotPop;
    activeSlotPop = null;
    if (slotPopEl) slotPopEl.hidden = true;
    if (commit && slotPopEl) {
      const inp = slotPopEl.querySelector('input');
      if (inp && applySlotNameValue(cur.seg, cur.idx, inp.value)) afterChange();
    }
  }

  function ensureSlotPop() {
    if (slotPopEl) return slotPopEl;
    const pop = el('div', 'flow-slot-pop'); pop.hidden = true;
    const head = el('div', 'fsp-head');
    const title = el('span', 'fsp-title');
    const hint = el('span', 'fsp-hint', 'Tab 下一格 · Enter 确定');
    head.append(title, hint);
    const body = el('div', 'fsp-body');
    const inp = el('input', 'fsp-input'); inp.type = 'text'; inp.spellcheck = false; inp.autocomplete = 'off';
    inp.placeholder = '输入图片名或编号，如 01';
    const pickBtn = el('button', 'fsp-btn', '选文件'); pickBtn.type = 'button';
    const clearBtn = el('button', 'fsp-btn danger', '清空'); clearBtn.type = 'button';
    body.append(inp, pickBtn, clearBtn);
    pop.append(head, body);
    pop.addEventListener('mousedown', e => e.stopPropagation());
    pop.addEventListener('click', e => e.stopPropagation());

    pickBtn.onclick = () => {
      if (!activeSlotPop) return;
      const { seg, idx } = activeSlotPop;
      closeSlotPop(false);
      oneTarget = { seg, slotIdx: idx };
      $('one-input').multiple = true;
      $('one-input').click();
    };
    clearBtn.onclick = () => {
      if (!activeSlotPop) return;
      const { seg, idx } = activeSlotPop;
      activeSlotPop = null;
      pop.hidden = true;
      if (idx === 0) { seg.imageId = null; seg.imageName = ''; syncFlowMode(seg); }
      else clearFlowSlot(seg, idx);
      afterChange();
    };
    inp.onkeydown = e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        closeSlotPop(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeSlotPop(false);
      } else if (e.key === 'Tab') {
        e.preventDefault();
        if (!activeSlotPop) return;
        const { rowNo, idx } = activeSlotPop;
        closeSlotPop(true);
        const allSegs = D.products.flatMap(p => p.segments);
        const cols = maxTableSlots();
        if (!allSegs.length) return;
        let nr = rowNo, ns = idx + (e.shiftKey ? -1 : 1);
        if (ns >= cols) { ns = 0; nr = (rowNo + 1) % allSegs.length; }
        if (ns < 0) { nr = (rowNo - 1 + allSegs.length) % allSegs.length; ns = cols - 1; }
        const nextAnchor = document.querySelector(`table.tg tr.task-row[data-row="${nr}"] .task-thumb[data-slot="${ns}"]`);
        if (nextAnchor) openSlotPop(nextAnchor, allSegs[nr], ns, nr);
      }
    };
    document.addEventListener('mousedown', e => {
      if (slotPopEl && !slotPopEl.hidden && !slotPopEl.contains(e.target)) closeSlotPop(true);
    });
    window.addEventListener('resize', () => { if (activeSlotPop) closeSlotPop(true); });
    window.addEventListener('scroll', () => {
      if (!activeSlotPop || !slotPopEl || slotPopEl.hidden) return;
      if (!activeSlotPop.anchor || !activeSlotPop.anchor.isConnected) { closeSlotPop(true); return; }
      positionSlotPop(activeSlotPop.anchor, slotPopEl);
    }, true);
    document.body.append(pop);
    slotPopEl = pop;
    return pop;
  }

  function mainBounds() {
    const m = document.querySelector('main');
    if (!m) return { top: 0, bottom: window.innerHeight };
    const r = m.getBoundingClientRect();
    return { top: Math.max(0, r.top), bottom: Math.min(window.innerHeight, r.bottom) };
  }

  function positionSlotPop(anchor, pop) {
    const rect = anchor.getBoundingClientRect(), mb = mainBounds();
    if (rect.bottom <= mb.top + 2 || rect.top >= mb.bottom - 2) {
      closeSlotPop(true);
      return;
    }
    const minTop = Math.max(8, Math.round(mb.top + 4));
    const pw = pop.offsetWidth || 280, ph = pop.offsetHeight || 76;
    const left = Math.min(window.innerWidth - pw - 10, Math.max(8, rect.left));
    const top = (rect.bottom + ph + 12 > window.innerHeight && rect.top - ph - 6 >= minTop)
      ? (rect.top - ph - 6)
      : Math.max(minTop, Math.min(rect.bottom + 6, window.innerHeight - ph - 8));
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  function openSlotPop(anchor, g, idx, rowNo) {
    if (activeSlotPop && activeSlotPop.seg === g && activeSlotPop.idx === idx) {
      closeSlotPop(true);
      return;
    }
    closeSlotPop(true);
    const pop = ensureSlotPop();
    const sl = slotOf(idx), hasAny = !!(g[sl.idKey] || g[sl.nameKey]);
    activeSlotPop = { anchor, seg: g, idx, rowNo };
    pop.querySelector('.fsp-title').textContent = `行 ${rowNo + 1} · ${sl.label} 名称 / 编号`;
    const inp = pop.querySelector('.fsp-input');
    inp.value = Tk.stem(g[sl.nameKey] || '');
    const clearBtn = pop.querySelector('.fsp-btn.danger');
    clearBtn.hidden = !hasAny;
    pop.hidden = false;
    positionSlotPop(anchor, pop);
    setTimeout(() => { inp.focus(); inp.select(); }, 0);
  }

  function tableThumb(g, slotIdx = 0, allowEmptyClose = false, rowNo = -1) {
    const idx = typeof slotIdx === 'number' ? slotIdx : (slotIdx ? 1 : 0);
    const sl = slotOf(idx), id = g[sl.idKey], name = g[sl.nameKey], stem = Tk.stem(name || '');
    const inTable = rowNo >= 0;
    const th = el('div', 'task-thumb' + (id ? ' has-img' : ' empty') + (stem ? ' has-name' : ''));
    th.dataset.slot = String(idx);
    th.title = id
      ? `${sl.label}：${name}${inTable ? '（点击改名或换图）' : ''}`
      : (inTable ? `点击填${sl.label}名称或选图片（支持拖入图片）` : (X.pickSlot ? X.pickSlot(idx + 1) : sl.label));
    if (id) {
      const im = el('img'); im.alt = name || ''; Tk.thumb(id).then(u => { if (u) im.src = u; }); th.append(im);
    } else {
      th.append(el('span', 'slot-tag', stem ? '!' : sl.label));
    }
    if (inTable && stem) {
      th.append(el('span', 'slot-cap', stem));
    }
    th.onclick = e => {
      if (inTable) {
        e.stopPropagation();
        openSlotPop(th, g, idx, rowNo);
      } else {
        oneTarget = { seg: g, slotIdx: idx };
        $('one-input').multiple = true;
        $('one-input').click();
      }
    };
    dropZone(th, entries => replaceImage({ seg: g, slotIdx: idx }, entries));
    if (idx > 0 && (id || name || (allowEmptyClose && idx >= 2))) {
      const x = el('button', 'task-thumb-x', '✕');
      x.title = id || name ? `移除${sl.label}` : `收起${sl.label}`;
      x.onclick = e => { e.stopPropagation(); closeSlotPop(false); clearFlowSlot(g, idx); afterChange(); };
      th.append(x);
    }
    return th;
  }

  function tableFrame(g, slotIdx = 0, allowEmptyClose = false, rowNo = -1) {
    const idx = typeof slotIdx === 'number' ? slotIdx : (slotIdx ? 1 : 0);
    const sl = slotOf(idx), has = g[sl.idKey], val = Tk.stem(g[sl.nameKey] || '');
    const box = el('div', 'task-frame-box' + (has ? ' has-img' : '') + (val ? ' has-name' : ''));
    box.append(tableThumb(g, idx, allowEmptyClose, rowNo));
    return box;
  }

  function tableSelect(g, key) {
    const f = plat().fields.find(x => x.key === key); if (!f) return el('span', 'muted', '—');
    syncFlowMode(g);
    if (isVidsP()) {
      const sel = el('select', 'task-select');
      if (key === 'mode') {
        const imgCount = flowFilledCount(g);
        const autoEff = vidsResolveMode('auto', imgCount);
        sel.title = '生成方式（0 图或 2~7 图走 create，1 图默认图生 animate）';
        const modeOpts = [
          ['auto', imgCount >= 2 ? '自动(多)' : (autoEff === 'animate' ? '自动(图)' : '自动(文)')],
          ['create', imgCount >= 2 ? '多图' : '文生'],
          ['animate', '图生']
        ];
        for (const [val, txt] of modeOpts) {
          const opt = Object.assign(el('option', '', txt), { value: val });
          if (val === 'animate' && imgCount >= 2) opt.disabled = true;
          sel.append(opt);
        }
        let curMode = vidsSegMode(g);
        if (imgCount >= 2 && curMode === 'animate') curMode = 'auto';
        sel.value = curMode;
        sel.onchange = () => {
          g.vidsMode = sel.value;
          if (g.vidsMode === 'create' && imgCount === 1) g.footage = '素材';
          else if (g.vidsMode === 'animate' || g.vidsMode === 'auto') g.footage = '帧';
          afterChange();
        };
        return sel;
      }
      if (key === 'aspect') {
        sel.title = '画面比例';
        for (const [val, txt] of [['9:16', '竖屏 9:16'], ['16:9', '横屏 16:9']]) {
          sel.append(Object.assign(el('option', '', txt), { value: val }));
        }
        sel.value = normalizeVidsAspect(g.aspect || defaults().aspect);
        sel.onchange = () => { g.aspect = sel.value; afterChange(); };
        return sel;
      }
      if (key === 'duration') {
        sel.title = '视频时长（3～15 秒）';
        const opts = optsOf(f, defaults());
        for (const o of opts) sel.append(Object.assign(el('option', '', String(o)), { value: String(o) }));
        const curDur = clampVidsDuration(g.duration || defaults().duration).value;
        sel.value = opts.includes(curDur) ? curDur : '8秒';
        sel.onchange = () => { g.duration = sel.value; afterChange(); };
        return sel;
      }
    }
    const paid = isFlowPaid();
    const lockRef = key === 'footage' && D.platform !== 'dola' && !isNbP() && flowNeedsRefMode(g);
    const sel = el('select', 'task-select'); sel.title = lockRef ? (paid ? '3 张图片需使用「素材」模式' : '3～4 张图片需使用「素材」模式') : f.label;
    const opts = optsOf(f, paid ? { ...defaults(), footage: g.footage || defaults().footage } : defaults());
    for (const o of opts) {
      const opt = Object.assign(el('option', '', (f.labels && f.labels[o]) || String(o)), { value: String(o) });
      if (lockRef && o === '帧') opt.disabled = true;
      sel.append(opt);
    }
    const curVal = g[key] || f.default || defaults()[key];
    sel.value = opts.includes(curVal) ? curVal : String(opts[0]);
    sel.onchange = () => {
      g[key] = sel.value;
      syncFlowMode(g);
      if (paid && g.footage === '素材') g.duration = '8秒';
      afterChange();
    };
    lockOne(sel, opts);
    return sel;
  }

  function maxTableSlots() {
    const cap = maxFlowSlots();
    let m = Math.max(2, Math.min(cap, Number(D.tableSlots) || 2));
    for (const p of D.products) for (const g of p.segments) {
      for (let i = 2; i < cap; i++) {
        if (hasSlotAny(g, i)) m = Math.max(m, i + 1);
      }
      if ((g.slotCount || 2) > m) m = Math.max(m, Math.min(cap, g.slotCount));
    }
    return m;
  }

  function renderTable(box) {
    if (!D.products.length) return;
    const colsCount = maxTableSlots();
    const slotCap = maxFlowSlots();
    const canCollapseCol = idx => idx >= 2 && !D.products.some(p => p.segments.some(g => hasSlotAny(g, idx)));
    const wrap = el('div', 'task-table-wrap tg-wrap'), table = el('table', `task-grid tg tg-cols-${colsCount}`), hr = el('tr');
    hr.append(el('th', 'tg-c0', '#'));
    for (let idx = 0; idx < colsCount; idx++) {
      const th = el('th', 'tg-cfr');
      const head = el('div', 'tg-head-slot');
      head.append(el('span', '', FLOW_SLOTS[idx].label));
      if (idx === colsCount - 1 && colsCount < slotCap) {
        const addBtn = el('button', 'tg-slot-toggle', '+');
        addBtn.type = 'button';
        addBtn.title = isVidsP()
          ? `展开${FLOW_SLOTS[colsCount].label}列（最多支持 ${slotCap} 张参考图）`
          : (isFlowPaid()
            ? `展开${FLOW_SLOTS[colsCount].label}列（最多支持 ${slotCap} 张图，3 张自动使用素材模式）`
            : `展开${FLOW_SLOTS[colsCount].label}列（最多支持 4 张图，3～4 张自动使用素材模式）`);
        addBtn.onclick = () => { D.tableSlots = colsCount + 1; afterChange(); };
        head.append(addBtn);
      }
      if (idx === colsCount - 1 && colsCount > 2 && canCollapseCol(idx)) {
        const foldBtn = el('button', 'tg-slot-toggle fold-col', '−');
        foldBtn.type = 'button';
        foldBtn.title = `收起空白${FLOW_SLOTS[idx].label}列`;
        foldBtn.onclick = () => {
          D.tableSlots = colsCount - 1;
          for (const p of D.products) for (const g of p.segments) if ((g.slotCount || 2) > D.tableSlots && !hasSlotAny(g, D.tableSlots)) g.slotCount = D.tableSlots;
          afterChange();
        };
        head.append(foldBtn);
      }
      th.append(head);
      hr.append(th);
    }
    const selCols = isNbP()
      ? [['aspect', '比例'], ['resolution', '分辨率']]
      : (isVidsP()
        ? [['mode', '生成方式'], ['aspect', '比例'], ['duration', '时长']]
        : (isFlowPaid()
          ? [['footage', '视频类型'], ['aspect', '画面比例'], ['duration', '视频时长']]
          : [['footage', '模式'], ['aspect', '尺寸'], ['resolution', '分辨率'], ['duration', '时长']]));
    for (const [c, h] of [['tg-cseg', isNbP() ? '名称' : '片段名称'], ['tg-cprompt', '提示词'], ...selCols.map(([k2, h2]) => [`tg-csel tg-col-${k2}`, h2]), ['tg-cact', '']]) hr.append(el('th', c, h));
    const thead = el('thead'); thead.append(hr); table.append(thead);
    const tbody = el('tbody'); let n = 0;
    D.products.forEach((p, pi) => p.segments.forEach((g, si) => {
      syncFlowMode(g);
      const rowIdx = n;
      const tr = el('tr', 'task-row'); tr.dataset.key = g.key; tr.dataset.row = String(rowIdx);
      const name = el('input', 'task-seg-name'); name.type = 'text'; name.value = g.name || (p.segments.length > 1 ? `${p.name}-${si + 1}` : p.name) || '';
      name.placeholder = X.prodDefault(pi + 1); name.title = '片段名称，也是下载的视频文件名';
      name.oninput = () => { g.name = name.value.trim(); if (p.segments.length === 1) p.name = g.name; persist(); renderSummary(); };
      const ta = el('textarea', 'task-prompt'); ta.value = g.prompt; ta.placeholder = X.segPrompt; ta.spellcheck = false;
      const pv = el('div', 'tg-pv' + (g.prompt ? '' : ' empty')), pvt = el('span', 'tg-pvt', g.prompt || X.segPrompt); pv.append(pvt); pv.title = g.prompt || '';
      const promptBox = el('div', 'tg-prompt'); promptBox.append(pv, ta);
      // In-place expanding editor: overlays directly at the cell's own coordinates (single box, never two boxes),
      // while mounted on <body> during focus so table overflow never clips it.
      const closeTa = () => {
        if (activePromptClose === closeTa) activePromptClose = null;
        window.removeEventListener('scroll', onMove, true); window.removeEventListener('resize', onMove);
        ta.classList.remove('tg-prompt-pop'); ta.style.left = ta.style.top = ta.style.width = '';
        if (promptBox.isConnected) promptBox.append(ta); else ta.remove();
        promptBox.classList.remove('open'); pvt.textContent = g.prompt || X.segPrompt; pv.title = g.prompt || ''; pv.classList.toggle('empty', !g.prompt);
      };
      const placeTa = () => {
        if (!promptBox.isConnected) { closeTa(); return false; }
        const r = promptBox.getBoundingClientRect(), mb = mainBounds();
        if (r.bottom <= mb.top + 2 || r.top >= mb.bottom - 2) { ta.blur(); closeTa(); return false; }
        const minTop = Math.max(8, Math.round(mb.top + 2));
        const w = Math.max(r.width, 280), h = ta.offsetHeight || 132;
        const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
        const top = Math.max(minTop, Math.min(r.top, window.innerHeight - h - 8));
        ta.style.left = Math.round(left) + 'px'; ta.style.top = Math.round(top) + 'px'; ta.style.width = Math.round(w) + 'px';
        return true;
      };
      const onMove = () => { if (ta.isConnected && ta.parentNode === document.body) placeTa(); };
      pv.onclick = () => {
        if (activePromptClose && activePromptClose !== closeTa) activePromptClose();
        if (activeSlotPop) closeSlotPop(true);
        activePromptClose = closeTa;
        promptBox.classList.add('open'); ta.classList.add('tg-prompt-pop'); document.body.append(ta);
        if (!placeTa()) return;
        window.addEventListener('scroll', onMove, true); window.addEventListener('resize', onMove);
        ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
      };
      ta.onblur = closeTa;
      ta.oninput = () => { g.prompt = ta.value; persist(); renderSummary(); }; ta.onkeydown = e => { if (e.isComposing || e.keyCode === 229) return; if (e.ctrlKey && e.key === 'Enter') submit(); if (e.key === 'Escape') ta.blur(); };
      const ops = el('div', 'tg-ops');
      ops.append(Tk.btn(X.del, async () => {
        if (p.segments.length === 1) { if (!(await Tk.ask(X.confirmDelLastSeg, X.del, true))) return; D.products.splice(pi, 1); } else p.segments.splice(si, 1);
        afterChange();
      }, 'link danger'));
      const cell = (cls, child) => { const td = el('td', cls); td.append(child); return td; };
      tr.append(el('td', 'tg-no', String(++n)));
      for (let idx = 0; idx < colsCount; idx++) tr.append(cell('tg-edit tg-frame', tableFrame(g, idx, false, rowIdx)));
      tr.append(cell('tg-edit tg-segcell', name), cell('tg-edit tg-text', promptBox));
      for (const [k] of selCols) tr.append(cell(`tg-edit tg-col-${k}`, tableSelect(g, k)));
      tr.append(cell('tg-act', ops));
      dropZone(tr, entries => appendSegments(p, entries)); tbody.append(tr);
    }));
    table.append(tbody); wrap.append(table); box.append(wrap);
  }

  Tk.rerenderCreate = () => { if (ready) renderAll(); };

  function renderFlowThumbs(g, pics) {
    const count = segVisibleSlots(g);
    const cap = maxFlowSlots();
    pics.classList.toggle('slots-3', count === 3);
    pics.classList.toggle('slots-4', count >= 4);
    for (let idx = 0; idx < count; idx++) pics.append(tableFrame(g, idx, true));
    if (count < cap) {
      const addBtn = el('button', 'flow-slot-add', '+');
      addBtn.type = 'button';
      addBtn.title = isVidsP()
        ? `添加${FLOW_SLOTS[count].label}（最多 ${cap} 张，0 图文生、1 图图生、2~7 张多图生成）`
        : (isFlowPaid()
          ? `添加${FLOW_SLOTS[count].label}（最多 ${cap} 张，3 张自动使用素材模式）`
          : `添加${FLOW_SLOTS[count].label}${count === 2 ? ' / 图4' : ''}（最多 4 张，3～4 张自动使用素材模式）`);
      addBtn.onclick = () => {
        if (g.imageId && g.endImageId) {
          oneTarget = { seg: g, addFlowExtra: true };
          $('one-input').multiple = true;
          $('one-input').click();
        } else {
          g.slotCount = count + 1;
          afterChange();
        }
      };
      dropZone(addBtn, entries => replaceImage({ seg: g, addFlowExtra: true }, entries));
      pics.append(addBtn);
    }
  }

  function renderRedo() {
    const box = $('redo'); box.replaceChildren();
    if (!(D.redo || []).length) return;
    const head = el('div', 'sec-h'); head.append(el('h2', '', X.redoTitle)); box.append(head, el('p', 'muted small', X.redoHelp));
    for (const r of D.redo) {
      const card = el('div', 'pcard redo'); card.dataset.key = r.key;
      const h = el('div', 'phead');
      h.append(el('span', 'btag', X.redoTitle), el('span', 'gt', X.redoCard(r.productName, r.segNo)), el('span', 'gm', X.redoSave(redoVersion(r), r.fileHint || '')), el('span', 'grow'),
        Tk.btn(X.redoCancel, () => { D.redo = D.redo.filter(x => x !== r); afterChange(); }, 'sm danger'));
      card.append(h);
      const row = el('div', 'seg'); row.dataset.key = r.key;
      const pics = el('div', 'sthumbs');
      renderFlowThumbs(r, pics);
      const ta = el('textarea'); ta.rows = 3; ta.placeholder = X.segPrompt; ta.value = r.prompt;
      ta.oninput = () => { r.prompt = ta.value; persist(); renderSummary(); };
      row.append(el('span', 'sno', ''), pics, ta, segSettings(r)); card.append(row);
      box.append(card);
    }
  }

  function redoVersion(r) {
    const t0 = (Tk.data.tasks || []).find(x => x.id === r.of);
    const mine = (D.redo || []).filter(x => x.of === r.of);
    return (t0 ? window.BAMFlowPlan.nextVersion(Tk.data.tasks, t0) : 2) + mine.indexOf(r);
  }

  Tk.redoFrom = async t => {
    if (!ready) return;
    const wantPaid = t && t.platform === 'flow_paid';
    const wantVids = t && t.platform === 'vids';
    const wantPlat = wantVids ? 'vids' : (t && t.platform === 'nanobanana' ? 'nanobanana' : 'flow');
    Tk.store.set('createPlat', wantPlat);
    if (wantPlat === 'flow') Tk.store.set('flowCreateTier', wantPaid ? 'paid' : 'free');
    if (D.platform !== wantPlat) await switchPlatform(wantPlat);
    if (Tk.createShell?.renderPlatforms) Tk.createShell.renderPlatforms();
    if ((D.redo || []).some(r => r.of === t.id)) { Tk.showTab('create'); toast(X.redoExists, true); return; }
    const name = t.productName || t.imageStem || t.imageName || '';
    const folder = window.BAMFlowPlan.taskFilename({ ...t, version: 1 }, Tk.data.settings.videoFolder, Tk.data.settings.folderMode).split('/').slice(0, -1).join('/');
    const isEmptyDraft = !D.products.length && !(D.redo || []).length;
    const resolvedTaskModel = (!wantVids && t.settings && t.settings.model)
      ? (plat().resolveModel ? plat().resolveModel(t.settings.model, { strict: true }) : t.settings.model)
      : null;
    let syncedModel = false;
    if (isEmptyDraft && resolvedTaskModel && D.settings.model !== resolvedTaskModel) {
      D.settings.model = resolvedTaskModel;
      syncedModel = true;
    }
    const taskIds = Array.isArray(t.imageIds) && t.imageIds.length ? t.imageIds.filter(Boolean) : [t.imageId, t.endImageId, t.image3Id, t.image4Id].filter(Boolean);
    const slotFields = {};
    FLOW_SLOTS.forEach((sl, idx) => {
      const legacyId = idx === 0 ? t.imageId : idx === 1 ? t.endImageId : idx === 2 ? t.image3Id : idx === 3 ? t.image4Id : null;
      const legacyName = idx === 0 ? t.imageName : idx === 1 ? t.endImageName : idx === 2 ? t.image3Name : idx === 3 ? t.image4Name : '';
      slotFields[sl.idKey] = (wantVids ? taskIds[idx] : (legacyId || taskIds[idx])) || null;
      slotFields[sl.nameKey] = legacyName || (slotFields[sl.idKey] ? `图${idx + 1}` : '');
    });
    D.redo = D.redo || [];
    D.redo.push({
      key: Tk.newKey(), of: t.id, productName: name, segNo: t.productId ? t.segNo : 0,
      ...slotFields,
      slotCount: Math.max(2, Math.min(maxFlowSlots(), taskIds.length || 2)),
      prompt: t.prompt || '',
      duration: (t.settings || {}).duration || t.duration || (t.durationSec ? `${t.durationSec}秒` : '') || defaults().duration,
      footage: (t.settings || {}).footage || defaults().footage || '帧',
      ...(wantVids ? { vidsMode: t.mode || 'auto' } : {}),
      aspect: (t.settings || {}).aspect || t.aspect || defaults().aspect,
      resolution: (t.settings || {}).resolution || t.resolution || defaults().resolution || '720p',
      fileHint: folder
    });
    fitSegments();
    if (isEmptyDraft) renderBatchFields();
    afterChange(syncedModel ? { immediate: true } : undefined);
    Tk.showTab('create');
    const curModel = defaults().model;
    const modelNote = (!wantVids && !isEmptyDraft && resolvedTaskModel && resolvedTaskModel !== curModel) ? `（当前批次模型为 ${curModel}）` : '';
    toast(X.redoAdded + modelNote);
    const redoKey = D.redo[D.redo.length - 1].key;
    setTimeout(() => jump(redoKey), 50);
  };

  function segRow(p, pi, g, si) {
    const row = el('div', 'seg'); row.dataset.key = g.key;
    const ta = el('textarea'); ta.rows = 2; ta.placeholder = X.segPrompt; ta.value = g.prompt;
    ta.oninput = () => { g.prompt = ta.value; persist(); renderSummary(); }; ta.onkeydown = e => { if (e.isComposing || e.keyCode === 229) return; if (e.ctrlKey && e.key === 'Enter') submit(); };
    const ops = el('div', 'sops');
    ops.append(Tk.btn(X.copy, () => { p.segments.splice(si + 1, 0, { ...g, key: Tk.newKey(), name: '' }); afterChange(); }, 'sm'),
      Tk.btn('✕', async () => {
        if (p.segments.length === 1) { if (!(await Tk.ask(X.confirmDelLastSeg, X.del, true))) return; D.products.splice(pi, 1); } else p.segments.splice(si, 1);
        afterChange();
      }, 'sm danger', X.del));
    const pics = el('div', 'sthumbs');
    if (D.platform === 'dola') {
      const refs = segRefIds(g);
      refs.forEach((id, idx) => {
        const mth = el('div', 'task-thumb'); mth.title = `参考图 ${idx + 1}（点击✕移除）`;
        const im = el('img'); Tk.thumb(id).then(u => { if (u) im.src = u; }); mth.append(im);
        const x = el('button', 'task-thumb-x', '✕'); x.title = '移除这张参考图';
        x.onclick = e => {
          e.stopPropagation();
          const next = refs.filter((_, i) => i !== idx);
          g.imageIds = next;
          g.imageId = next[0] || null;
          if (!next.length) g.imageName = '';
          afterChange();
        };
        mth.append(x);
        pics.append(mth);
      });
      if (refs.length < 10) {
        const addTh = el('div', 'task-thumb empty');
        addTh.title = refs.length ? `添加参考图 (${refs.length}/10，可多选或拖入)` : '可选：添加参考图 (0/10，不选则为文生视频)';
        addTh.append(el('span', '', refs.length ? `+${refs.length}` : '文/图'));
        addTh.onclick = () => { oneTarget = { seg: g, addMulti: true }; $('one-input').multiple = true; $('one-input').click(); };
        dropZone(addTh, entries => replaceImage({ seg: g, addMulti: true }, entries));
        pics.append(addTh);
      }
    } else {
      renderFlowThumbs(g, pics);
    }
    const snoLabel = g.name || (isNbP() ? `第 ${si + 1} 条` : X.segNo(si + 1));
    const snoEl = el('span', 'sno', snoLabel); snoEl.title = snoLabel;
    row.append(snoEl, pics, ta, segSettings(g), ops);
    return row;
  }

  function switchFlowTier(next) {
    const val = next === 'paid' ? 'paid' : 'free';
    if (flowCreateTier() === val) return;
    closeFlowPopovers();
    Tk.store.set('flowCreateTier', val);
    if (Tk.createShell?.renderFlowSubbar) Tk.createShell.renderFlowSubbar();
    renderAll();
  }

  function renderFlowCreateSubbar() {
    const oldBar = $('flow-create-subbar');
    if (oldBar) oldBar.remove();
    const secH = document.querySelector('#tab-create > .create-grid > .col-main > .sec-h');
    const existingPaid = $('flow-paid-lock-badge');
    const existingVids = $('vids-lock-badge');
    if (!isFlowPaid() && existingPaid) existingPaid.remove();
    if (!isVidsP() && existingVids) existingVids.remove();
    if (!secH) return;
    let badge = null;
    if (isFlowPaid()) {
      badge = existingPaid;
      if (!badge) {
        badge = el('span', 'pill on fp-lock-chip', PAID_LOCK_CHIP_TEXT);
        badge.id = 'flow-paid-lock-badge';
        badge.title = 'Flow 付费版严格锁定 Veo 3.1 - Lite [Lower Priority] 0 点通道，已隐藏其他模型防止误扣点';
      } else if (badge.textContent !== PAID_LOCK_CHIP_TEXT) {
        badge.textContent = PAID_LOCK_CHIP_TEXT;
      }
    } else if (isVidsP()) {
      badge = existingVids;
      if (!badge) {
        badge = el('span', 'pill on fp-lock-chip', VIDS_LOCK_CHIP_TEXT);
        badge.id = 'vids-lock-badge';
        badge.title = 'Vids 固定内置 Omni 模型 · 720p · 单次输出 1 条（月度按秒计费，3~15 秒全开放）';
      } else if (badge.textContent !== VIDS_LOCK_CHIP_TEXT) {
        badge.textContent = VIDS_LOCK_CHIP_TEXT;
      }
    }
    if (!badge) return;
    const countEl = $('create-count');
    if (countEl && countEl.parentNode === secH) {
      if (countEl.nextElementSibling !== badge) countEl.insertAdjacentElement('afterend', badge);
    } else if (badge.parentNode !== secH) {
      secH.append(badge);
    }
  }

  function renderPaidBatchFields(box) {
    const pm = paidMeta();
    const ps = ensurePaidSettings();
    const s = defaults();
    box.classList.add('fp-batch-grid');
    const row1 = el('div', 'fp-row');
    const row2 = el('div', 'fp-row');

    const makeSelect = (targetRow, id, label, options, labelsMap, curVal, onChange, extraCls = '') => {
      const lab = el('label', 'field batch-field batch-opt' + (extraCls ? ' ' + extraCls : ''));
      lab.append(el('span', '', label));
      const sel = el('select');
      sel.id = id;
      for (const o of options) {
        sel.append(Object.assign(el('option', '', (labelsMap && labelsMap[o]) || String(o)), { value: String(o) }));
      }
      sel.value = options.includes(curVal) ? String(curVal) : String(options[0]);
      sel.onchange = () => onChange(sel.value);
      lockOne(sel, options);
      lab.append(sel);
      targetRow.append(lab);
      return sel;
    };

    makeSelect(row1, 'batch-flow-paid-footage', '视频类型', pm.FOOTAGE_OPTIONS || ['帧', '素材'], null, s.footage, val => {
      const nextFootage = val === '素材' ? '素材' : '帧';
      ps.footage = nextFootage;
      if (nextFootage === '素材') ps.duration = '8秒';
      for (const p of D.products) p.segments.forEach(g => {
        g.footage = flowNeedsRefMode(g) ? '素材' : nextFootage;
        if (g.footage === '素材') g.duration = '8秒';
      });
      (D.redo || []).forEach(r => {
        r.footage = flowNeedsRefMode(r) ? '素材' : nextFootage;
        if (r.footage === '素材') r.duration = '8秒';
      });
      renderBatchFields();
      afterChange({ immediate: true });
    });

    makeSelect(row1, 'batch-flow-paid-aspect', '画面比例', pm.ASPECT_OPTIONS || ['9:16', '16:9'], { '9:16': '竖屏 9:16', '16:9': '横屏 16:9' }, s.aspect, val => {
      const nextAspect = val === '16:9' ? '16:9' : '9:16';
      ps.aspect = nextAspect;
      for (const p of D.products) p.segments.forEach(g => { g.aspect = nextAspect; });
      (D.redo || []).forEach(r => { r.aspect = nextAspect; });
      afterChange({ immediate: true });
    });

    const durOpts = (pm.optionsFor && pm.optionsFor('duration', s)) || (s.footage === '素材' ? ['8秒'] : (pm.DURATION_OPTIONS || ['4秒', '6秒', '8秒']));
    makeSelect(row1, 'batch-flow-paid-duration', '视频时长', durOpts, null, s.duration, val => {
      ps.duration = val;
      for (const p of D.products) p.segments.forEach(g => {
        if ((g.footage || s.footage) !== '素材') g.duration = val;
      });
      (D.redo || []).forEach(r => {
        if ((r.footage || s.footage) !== '素材') r.duration = val;
      });
      afterChange({ immediate: true });
    });

    makeSelect(row1, 'batch-flow-paid-count', '输出数量', pm.COUNT_OPTIONS || ['x1', 'x2', 'x3', 'x4'], null, s.count || pm.DEFAULT_COUNT || 'x1', val => {
      ps.count = pm.normalizeCount ? pm.normalizeCount(val) : val;
      afterChange({ immediate: true });
    });

    makeSelect(
      row2,
      'batch-flow-paid-project-mode',
      '项目策略',
      pm.PROJECT_MODES || ['reuse', 'new'],
      { reuse: '复用已有项目（默认）', new: '本次新建项目（提交后自动切回复用）' },
      s.projectMode || pm.DEFAULT_PROJECT_MODE || 'reuse',
      val => {
        ps.projectMode = val === 'new' ? 'new' : 'reuse';
        renderBatchFields();
        afterChange({ immediate: true });
      }
    );

    if (s.projectMode === 'new') {
      const pLab = el('label', 'field batch-field batch-opt fp-proj-slot');
      pLab.append(el('span', '', '新项目名称'));
      pLab.title = '留空默认使用批次名称，提交后自动切回复用模式';
      const pInp = el('input');
      pInp.type = 'text';
      pInp.id = 'batch-flow-paid-project-name';
      pInp.value = s.projectName || '';
      pInp.placeholder = '留空默认使用批次名称';
      pInp.oninput = () => { ps.projectName = pInp.value; persist(); renderSummary(); };
      pLab.append(pInp);
      row2.append(pLab);
    } else {
      const pLab = el('label', 'field batch-field batch-opt fp-proj-slot');
      pLab.append(el('span', '', '目标项目'));
      const pSel = el('select');
      pSel.id = 'batch-flow-paid-project-select';
      const accts = getPaidAccountsList(true);
      const enabled = accts.filter(a => a && a.enabled !== false);
      if (enabled.length >= 2) {
        pSel.append(Object.assign(el('option', '', `各号自动复用各自当前项目（${enabled.length} 个付费号）`), { value: '' }));
        pSel.value = '';
        pSel.title = '多个付费号同时启用时，各号自动复用各自最近项目，避免跨号错用项目链接';
      } else if (enabled.length === 1) {
        const acc = enabled[0];
        const hist = accountProjectHistory(acc);
        if (hist.length > 0) {
          for (const item of hist) {
            const label = `${item.title || '未命名项目'}（${shortProjectId(item.url)}）`;
            pSel.append(Object.assign(el('option', '', label), { value: item.url }));
          }
          const lastUrl = String(acc.lastProjectUrl || '').trim();
          const curUrl = (ps.projectUrl && hist.some(h => h.url === ps.projectUrl))
            ? ps.projectUrl
            : ((lastUrl && hist.some(h => h.url === lastUrl)) ? lastUrl : hist[0].url);
          pSel.value = curUrl;
          pSel.onchange = () => {
            const chosen = hist.find(h => h.url === pSel.value) || null;
            ps.projectUrl = chosen ? chosen.url : '';
            ps.projectTitle = chosen ? chosen.title : '';
            persist();
            renderSummary();
            if (chosen && acc.id) {
              fpCall('setProject', { id: acc.id, projectUrl: chosen.url, projectTitle: chosen.title }).catch(() => {});
            }
          };
        } else {
          pSel.append(Object.assign(el('option', '', '首次自动新建项目'), { value: '' }));
          pSel.value = '';
        }
      } else {
        pSel.append(Object.assign(el('option', '', '首次自动新建项目'), { value: '' }));
        pSel.value = '';
      }
      pLab.append(pSel);
      row2.append(pLab);
    }

    const lab = el('label', 'field batch-field fp-batch-name'); lab.append(el('span', '', X.batchName)); lab.title = '也是下载文件夹的名字';
    const inp = el('input'); inp.type = 'text'; inp.id = 'batch'; inp.value = D.batch; inp.oninput = () => { D.batch = inp.value; persist(); renderSummary(); };
    lab.append(inp); row2.append(lab);
    box.append(row1, row2);
  }

  function renderBatchFields() {
    const box = $('batch-fields');
    if (!box) return;
    box.replaceChildren();
    if (isFlowPaid()) {
      renderPaidBatchFields(box);
      return;
    }
    box.classList.remove('fp-batch-grid');
    const s = defaults();
    for (const f of plat().fields.filter(f => !f.perSegment && (f.key !== 'model' || (f.options && f.options.length > 1)) && (!f.showIf || f.showIf(s)))) {
      const lab = el('label', 'field batch-field batch-opt'); lab.append(el('span', '', f.label));
      const sel = el('select');
      for (const o of optsOf(f, s)) {
        const txt = (f.labels && f.labels[o]) || (f.suffix ? o + f.suffix : String(o));
        sel.append(Object.assign(el('option', '', txt), { value: String(o) }));
      }
      sel.value = String(s[f.key]);
      sel.onchange = () => {
        const val = typeof f.options[0] === 'number' ? Number(sel.value) : sel.value;
        if (isVidsP() && f.key === 'mode') {
          D.settings.vidsMode = val;
          for (const p of D.products) p.segments.forEach(g => {
            g.vidsMode = val;
            if (val === 'create' && flowFilledCount(g) === 1) g.footage = '素材';
            else if (val === 'animate' || val === 'auto') g.footage = '帧';
          });
          (D.redo || []).forEach(r => { r.vidsMode = val; });
          afterChange({ immediate: true });
          return;
        }
        D.settings[f.key] = val;
        if (f.key === 'model') {
          fitSegments();
          renderBatchFields();
          afterChange({ immediate: true });
          return;
        }
        afterChange();
      };
      lab.append(sel); box.append(lab);
    }
    if ((Tk.isTableView ? Tk.isTableView() : tableView()) && !isNbP() && (D.platform === 'flow' || isVidsP())) {
      const aspectLab = el('label', 'field batch-field batch-opt');
      aspectLab.append(el('span', '', '版式'));
      const aspectSel = el('select');
      aspectSel.id = 'batch-flow-aspect';
      for (const [val, txt] of [['9:16', '竖版 9:16'], ['16:9', '横版 16:9']]) {
        aspectSel.append(Object.assign(el('option', '', txt), { value: val }));
      }
      aspectSel.value = s.aspect === '16:9' ? '16:9' : '9:16';
      aspectSel.onchange = () => {
        const nextAspect = aspectSel.value === '16:9' ? '16:9' : '9:16';
        D.settings.aspect = nextAspect;
        for (const p of D.products) p.segments.forEach(g => { g.aspect = nextAspect; });
        (D.redo || []).forEach(r => { r.aspect = nextAspect; });
        afterChange({ immediate: true });
      };
      aspectLab.append(aspectSel);
      box.append(aspectLab);

      const resField = isVidsP() ? null : plat().fields.find(x => x.key === 'resolution');
      if (resField) {
        const resOpts = optsOf(resField, s);
        const resLab = el('label', 'field batch-field batch-opt');
        resLab.append(el('span', '', '分辨率'));
        const resSel = el('select');
        resSel.id = 'batch-flow-resolution';
        for (const o of resOpts) {
          resSel.append(Object.assign(el('option', '', (resField.labels && resField.labels[o]) || String(o)), { value: String(o) }));
        }
        const curRes = resOpts.includes(s.resolution) ? s.resolution : resOpts[0];
        resSel.value = String(curRes || '720p');
        resSel.onchange = () => {
          const nextRes = resSel.value;
          D.settings.resolution = nextRes;
          for (const p of D.products) p.segments.forEach(g => { g.resolution = nextRes; });
          (D.redo || []).forEach(r => { r.resolution = nextRes; });
          afterChange({ immediate: true });
        };
        lockOne(resSel, resOpts);
        resLab.append(resSel);
        box.append(resLab);
      }
    }
    const lab = el('label', 'field batch-field'); lab.append(el('span', '', X.batchName)); lab.title = '也是下载文件夹的名字';
    const inp = el('input'); inp.type = 'text'; inp.id = 'batch'; inp.value = D.batch; inp.oninput = () => { D.batch = inp.value; persist(); renderSummary(); };
    lab.append(inp); box.append(lab);
  }

  function paidAccountStats() {
    const st = paidStateCache || Tk.data.flowPaid || null;
    let list = [];
    if (st && st.accounts) {
      list = Array.isArray(st.accounts)
        ? st.accounts
        : Object.entries(st.accounts).map(([id, a]) => ({ id, ...(a || {}) }));
    } else if (Array.isArray(Tk.data.flowPaidAccounts)) {
      list = Tk.data.flowPaidAccounts;
    } else {
      const isPaidGrp = a => /^flow\s*(?:付费|付費|paid)$/i.test(String(a?.groupName || '').trim());
      list = Object.entries(Tk.data.accounts || {})
        .filter(([, a]) => a && isPaidGrp(a))
        .map(([id, a]) => ({ id, ...a }));
    }
    const enabled = list.filter(a => a && a.enabled !== false);
    const readyCount = enabled.filter(a => a.status === 'ok' || a.status === 'ready' || (a.signedIn && a.hasLowerPriority && a.zeroCostConfirmed !== false)).length;
    const conc = Math.max(1, Math.min(5, Number(st?.concurrency ?? st?.settings?.concurrency ?? list[0]?.concurrency ?? 2) || 2));
    return { total: list.length, enabled: enabled.length, ready: readyCount, concurrency: conc };
  }

  function renderSummary() {
    const t = totals(); problems = t.problems;
    const box = $('summary'); if (!box) return;
    box.replaceChildren();
    box.append(el('h2', '', X.summaryTitle));
    const paid = isFlowPaid();
    const vids = isVidsP();
    const s = defaults();
    const rows = isNbP()
      ? [['生图组数', t.products], ['生图条数', t.segs - (t.redo || 0)], ...(t.redo ? [[X.sumRedo, t.redo]] : []), ['预计出图张数', t.videos], ['预计消耗点数', t.unknown ? '720 免费 · 2K 以账号实际为准' : '0（720 免费）']]
      : (vids
        ? [[X.sumProducts, t.products], ['总片段数', t.segs], ...(t.redo ? [[X.sumRedo, t.redo]] : []), ['预估总消耗秒数', `${t.points} 秒`]]
        : (paid
          ? [[X.sumProducts, t.products], [X.sumSegs, t.segs - (t.redo || 0)], ...(t.redo ? [[X.sumRedo, t.redo]] : []), [X.sumVideos, `${t.videos}（${s.count || 'x1'}）`], [X.sumPoints, '0（0 点数死锁）']]
          : [[X.sumProducts, t.products], [X.sumSegs, t.segs - (t.redo || 0)], ...(t.redo ? [[X.sumRedo, t.redo]] : []), [X.sumVideos, t.videos], [X.sumPoints, t.unknown ? X.pointsUnknown(t.points) : t.points]]));
    const dl = el('dl', 'sum'); for (const [k, v] of rows) { dl.append(el('dt', '', k), el('dd', '', String(v))); } box.append(dl);
    if (vids) {
      const vp = vidsPoolStats();
      box.append(el('p', 'small muted', `${VIDS_LOCK_CHIP_TEXT}（按秒计费，3~15 秒/条）`));
      if (vp.usableCount > 0 && vp.checkedCount === vp.usableCount) {
        box.append(el('p', 'small muted', `Vids 账号池：可用 ${vp.usableCount} 个 · 总剩余 ${vp.realRemSec} 秒`));
      } else if (vp.usableCount > 0 && vp.checkedCount > 0) {
        box.append(el('p', 'small muted', `Vids 账号池：可用 ${vp.usableCount} 个 · 已测剩余 ${vp.realRemSec} 秒（另有 ${vp.usableCount - vp.checkedCount} 个待检测）`));
      } else if (vp.usableCount > 0) {
        box.append(el('p', 'small muted', `Vids 账号池：可用 ${vp.usableCount} 个 · 剩余待检测（约 ${vp.fallbackRemSec} 秒）`));
      } else {
        box.append(el('p', 'small muted', 'Vids 账号池：可用 0 个 · 总剩余 0 秒'));
        box.append(el('p', 'small warn', '现在没有可用账号（可以先提交，等有账号时自动开始；账号在「账号池 → Vids」勾选）。'));
      }
      const availCompare = vp.checkedCount === vp.usableCount ? vp.realRemSec : vp.fallbackRemSec;
      if (vp.usableCount > 0 && t.points > availCompare) {
        box.append(el('p', 'small warn', '本月秒数不够：超出的部分会排队，等下月额度恢复或增加账号后继续。'));
      }
    } else if (paid) {
      refreshPaidState(false);
      const ps = paidAccountStats();
      const paidAccts = getPaidAccountsList(false);
      const enabledAccts = paidAccts.filter(a => a && a.enabled !== false);
      let projSummary = '';
      if (s.projectMode === 'new') {
        const targetName = String(s.projectName || '').trim() || String(D.batch || '').trim() || '自动命名';
        projSummary = `目标项目：本次新建「${targetName}」（提交后自动切回复用）`;
      } else if (enabledAccts.length >= 2) {
        projSummary = `目标项目：各号自动复用各自当前项目（${enabledAccts.length} 个付费号）`;
      } else if (enabledAccts.length === 1) {
        const acc = enabledAccts[0];
        const hist = accountProjectHistory(acc);
        const lastUrl = String(acc.lastProjectUrl || '').trim();
        const target = (s.projectUrl && hist.find(h => h.url === s.projectUrl))
          || (lastUrl && hist.find(h => h.url === lastUrl))
          || hist[0]
          || null;
        projSummary = target
          ? `目标项目：复用「${target.title || shortProjectId(target.url)}」`
          : '目标项目：首次自动新建项目';
      } else {
        projSummary = '目标项目：复用已有项目（默认）';
      }
      box.append(el('p', 'small muted', PAID_LOCK_TEXT));
      box.append(el('p', 'small muted', projSummary));
      if (ps.total > 0) {
        box.append(el('p', 'small muted', `Flow付费账号池：共 ${ps.total} 个 · 已勾选 ${ps.enabled} 个 · 0 点可用 ${ps.ready} 个（单号并发 ${ps.concurrency}，无限循环）`));
      } else {
        box.append(el('p', 'small warn', '尚未检测到「Flow付费」分组账号，请先在「账号池 → Flow → 付费」新建或检测 0 点通道账号。'));
      }
    } else {
      const accts = D.platform === 'dola'
        ? (Tk.data.dolaAccounts || []).filter(a => a.enabled && a.state === 'healthy' && !a.busy && Number(a.credits || 0) >= 2)
        : Object.values(Tk.data.accounts || {}).filter(Tk.accountUsable);
      const credits = D.platform === 'dola'
        ? accts.reduce((n, a) => n + Number(a.credits || 0), 0)
        : accts.reduce((n, a) => n + Tk.credit(a), 0);
      if (isNbP()) {
        box.append(el('p', 'small muted', `共用 Flow 账号池：当前可用 ${accts.length} 个账号（点数用完的账号也能出 720 图）。Nano Banana 独立轮询，不占用视频队列。`));
        box.append(el('p', 'small muted', Tk.data.nbRunning ? 'Nano Banana 轮询：运行中' : 'Nano Banana 轮询：未启动（提交后自动启动）'));
      } else {
        const av = el('p', 'small muted', X.sumAccounts(accts.length, credits)); box.append(av);
        if (t.points > credits && accts.length) box.append(el('p', 'small warn', X.sumOver));
      }
      if (!accts.length) box.append(el('p', 'small warn', X.sumNoAccount));
    }
    if (problems.length) {
      const ul = el('ul', 'problems');
      for (const p of problems.slice(0, 8)) { const li = el('li'); li.append(Tk.btn(p.text, () => jump(p.key), 'link')); ul.append(li); }
      if (problems.length > 8) ul.append(el('li', 'muted small', X.moreProblems(problems.length - 8)));
      box.append(ul);
    }
    const sub = Tk.btn(paid ? '提交 Flow 付费任务' : (vids ? '提交 Vids 任务' : X.submit), submit, 'primary wide'); sub.disabled = !t.segs || sending; box.append(sub);
    box.append(Tk.btn(X.clearAll, clearAll, 'wide'));
  }

  function jump(key) {
    const node = key === 'batch' ? $('batch') : document.querySelector(`.seg[data-key="${key}"], .task-row[data-key="${key}"]`);
    if (!node && !D.products.some(p => p.segments.some(g => g.key === key))) return;
    if (!node) { const p = D.products.find(p => p.segments.some(g => g.key === key)); if (p) { p.open = true; renderProducts(); return jump(key); } return; }
    node.scrollIntoView({ block: 'center', behavior: 'smooth' }); node.classList.add('flash'); setTimeout(() => node.classList.remove('flash'), 1800);
    if (key === 'batch') node.focus();
  }

  let sending = false;
  async function submit() {
    if (sending) return;
    closeFlowPopovers();
    const t = totals(); if (!t.segs) return toast(X.nothingToSubmit, true);
    if (t.problems.length) { renderSummary(); jump(t.problems[0].key); return toast(X.fixProblems(t.problems.length), true); }
    sending = true;
    try {
      const s = defaults(), f = plat(), paid = isFlowPaid(), vids = isVidsP();
      let r, redo, paidWasNewProject = false;
      if (vids) {
        const vm = vidsMeta();
        const segOut = g => {
          const refs = segRefIds(g).slice(0, 7);
          const modeRaw = vidsSegMode(g);
          const norm = vm && typeof vm.normalize === 'function'
            ? vm.normalize({ mode: modeRaw, aspect: g.aspect || s.aspect, duration: g.duration || s.duration, imageCount: refs.length })
            : {
                model: 'Omni 1.2 Flash',
                mode: vidsResolveMode(modeRaw, refs.length),
                aspect: normalizeVidsAspect(g.aspect || s.aspect),
                resolution: '720p',
                count: 1,
                duration: clampVidsDuration(g.duration || s.duration).value
              };
          const durSec = vidsParseSec(norm.duration);
          const refNames = FLOW_SLOTS.slice(0, 7).map(sl => g[sl.nameKey]).filter(Boolean);
          return {
            name: g.name || '',
            imageId: refs[0] || null,
            imageIds: refs,
            imageName: refs.length ? (refs.length === 1 ? (refNames[0] || g.imageName || '参考图') : `${refs.length}张参考图`) : '文生视频',
            prompt: String(g.prompt || '').trim(),
            duration: `${durSec}秒`,
            durationSec: durSec,
            aspect: norm.aspect,
            resolution: '720p',
            count: 1,
            mode: norm.mode
          };
        };
        const products = D.products.map(p => ({ name: p.name, segments: p.segments.map(segOut) }));
        redo = (D.redo || []).map(x => ({ of: x.of, productName: x.productName, ...segOut(x) }));
        r = await vidsCall('add', {
          platform: 'vids',
          batchName: D.batch.trim(),
          settings: { mode: vidsBatchMode(), resolution: '720p', count: 1 },
          products,
          redo
        });
      } else if (paid) {
        const pm = paidMeta();
        const projectMode = s.projectMode === 'new' ? 'new' : 'reuse';
        paidWasNewProject = projectMode === 'new';
        const projectName = projectMode === 'new' ? String(s.projectName || '').trim() : '';
        const enabledPaid = getPaidAccountsList(false).filter(a => a && a.enabled !== false);
        const projectUrl = (projectMode === 'reuse' && enabledPaid.length <= 1) ? String(s.projectUrl || '').trim() : '';
        const projectTitle = projectUrl ? String(s.projectTitle || '').trim() : '';
        const projectExtra = {
          ...(projectName ? { projectName } : {}),
          ...(projectUrl ? { projectUrl, ...(projectTitle ? { projectTitle } : {}) } : {})
        };
        const count = pm.normalizeCount ? pm.normalizeCount(s.count) : (s.count || 'x1');
        const paidSettings = {
          mode: '视频',
          model: pm.LOCKED_MODEL,
          requireZeroCost: true,
          resolution: '720p',
          footage: s.footage === '素材' ? '素材' : '帧',
          aspect: s.aspect === '16:9' ? '16:9' : '9:16',
          duration: pm.normalizeDuration ? pm.normalizeDuration(s.duration, s.footage) : (s.footage === '素材' ? '8秒' : (s.duration || '8秒')),
          count,
          projectMode,
          ...projectExtra
        };
        const products = D.products.map(p => ({ name: p.name, segments: p.segments.map(g => {
          syncFlowMode(g);
          const refs = segRefIds(g).slice(0, pm.MAX_REFS || 3);
          const segFootage = pm.normalizeFootage ? pm.normalizeFootage(g.footage || paidSettings.footage, refs.length) : (refs.length >= 3 || (g.footage || paidSettings.footage) === '素材' ? '素材' : '帧');
          const segAspect = pm.normalizeAspect ? pm.normalizeAspect(g.aspect || paidSettings.aspect) : ((g.aspect || paidSettings.aspect) === '16:9' ? '16:9' : '9:16');
          const segDuration = pm.normalizeDuration ? pm.normalizeDuration(g.duration || paidSettings.duration, segFootage) : (segFootage === '素材' ? '8秒' : (g.duration || paidSettings.duration || '8秒'));
          return {
            name: g.name || '', imageId: g.imageId, imageIds: refs, imageName: g.imageName,
            endImageId: g.endImageId || null, endImageName: g.endImageName || '',
            image3Id: g.image3Id || null, image3Name: g.image3Name || '',
            image4Id: null, image4Name: '',
            prompt: g.prompt.trim(),
            model: pm.LOCKED_MODEL,
            requireZeroCost: true,
            duration: segDuration,
            footage: segFootage,
            aspect: segAspect,
            resolution: '720p',
            count,
            projectMode,
            ...projectExtra
          };
        }) }));
        redo = (D.redo || []).map(x => {
          syncFlowMode(x);
          const refs = segRefIds(x).slice(0, pm.MAX_REFS || 3);
          const segFootage = pm.normalizeFootage ? pm.normalizeFootage(x.footage || paidSettings.footage, refs.length) : (refs.length >= 3 || (x.footage || paidSettings.footage) === '素材' ? '素材' : '帧');
          const segAspect = pm.normalizeAspect ? pm.normalizeAspect(x.aspect || paidSettings.aspect) : ((x.aspect || paidSettings.aspect) === '16:9' ? '16:9' : '9:16');
          const segDuration = pm.normalizeDuration ? pm.normalizeDuration(x.duration || paidSettings.duration, segFootage) : (segFootage === '素材' ? '8秒' : (x.duration || paidSettings.duration || '8秒'));
          return {
            of: x.of, imageId: x.imageId, imageIds: refs, imageName: x.imageName,
            endImageId: x.endImageId || null, endImageName: x.endImageName || '',
            image3Id: x.image3Id || null, image3Name: x.image3Name || '',
            image4Id: null, image4Name: '',
            prompt: x.prompt.trim(),
            model: pm.LOCKED_MODEL,
            requireZeroCost: true,
            duration: segDuration,
            footage: segFootage,
            aspect: segAspect,
            resolution: '720p',
            count,
            projectMode,
            ...projectExtra
          };
        });
        const globalPaused = Tk.data?.settings?.running === false;
        r = await fpCall('add', {
          platform: 'flow_paid',
          batchName: D.batch.trim(),
          projectMode,
          ...projectExtra,
          start: !globalPaused,
          settings: paidSettings,
          products,
          redo
        });
        if (!globalPaused && paidState && !paidState.running) {
          await fpCall('setRunning', { running: true }).catch(() => {});
        }
      } else {
        const products = D.products.map(p => ({ name: p.name, segments: p.segments.map(g => {
          syncFlowMode(g);
          return {
            name: g.name || '', imageId: g.imageId, imageIds: segRefIds(g), imageName: g.imageName,
            endImageId: g.endImageId || null, endImageName: g.endImageName || '',
            image3Id: g.image3Id || null, image3Name: g.image3Name || '',
            image4Id: g.image4Id || null, image4Name: g.image4Name || '',
            prompt: g.prompt.trim(), duration: g.duration || s.duration, footage: g.footage || s.footage, aspect: g.aspect || s.aspect, resolution: g.resolution || s.resolution || '720p'
          };
        }) }));
        redo = (D.redo || []).map(x => {
          syncFlowMode(x);
          return {
            of: x.of, imageId: x.imageId, imageIds: segRefIds(x), imageName: x.imageName,
            endImageId: x.endImageId || null, endImageName: x.endImageName || '',
            image3Id: x.image3Id || null, image3Name: x.image3Name || '',
            image4Id: x.image4Id || null, image4Name: x.image4Name || '',
            prompt: x.prompt.trim(), model: s.model, duration: x.duration, footage: x.footage, aspect: x.aspect, resolution: x.resolution || s.resolution || '720p'
          };
        });
        r = await call('add', { platform: D.platform, batchName: D.batch.trim(), settings: { ...f.fixed, ...s }, products, redo });
        if (isNbP() && !Tk.data.nbRunning) await Tk.sendBg({ type: 'bam.nbTasks', op: 'setRunning', running: true }).catch(() => {});
      }
      const used = new Set([
        ...D.products.flatMap(p => p.segments.flatMap(g => [...FLOW_SLOTS.map(sl => g[sl.idKey]), ...(g.imageIds || [])])),
        ...redo.flatMap(x => [...FLOW_SLOTS.map(sl => x[sl.idKey]), ...(x.imageIds || [])])
      ].filter(Boolean));
      D.products = []; D.redo = []; D.tableSlots = 2; D.batch = Tk.defaultBatch(); await Tk.draft.gc(D, used, new Set());
      if (paid && paidWasNewProject) {
        const psReset = ensurePaidSettings();
        psReset.projectMode = 'reuse';
        psReset.projectName = '';
        psReset.projectUrl = '';
        psReset.projectTitle = '';
      }
      await Tk.draft.saveNow(D);
      const addedCount = Number(r?.added ?? r?.count ?? (Array.isArray(r?.taskIds) ? r.taskIds.length : t.segs)) || t.segs;
      const globalPausedNow = Tk.data?.settings?.running === false;
      const paidPauseSuffix = paid && globalPausedNow ? (X.startHint || '（当前全局队列已暂停，请点击顶部「开始任务」启动）') : '';
      toast(paid && paidWasNewProject
        ? ('已提交，下次默认复用新建项目' + paidPauseSuffix)
        : X.submitted(addedCount) + (paid ? paidPauseSuffix : (vids || Tk.data.settings.running || isNbP() ? '' : X.startHint)));
      if (paid) refreshPaidState(true);
      if (r && r.batchId) Tk.expandBatch(r.batchId);
      renderAll(); await Tk.refresh(); Tk.showTab('queue');
    } catch (e) { toast(X.submitFailed(e.message), true); } finally { sending = false; renderSummary(); }
  }

  async function clearAll() {
    closeFlowPopovers();
    if ((D.products.length || D.redo.length) && !(await Tk.ask(X.confirmClear, X.clearAll, true))) return;
    D.products = []; D.redo = []; D.tableSlots = 2; await Tk.draft.gc(D, new Set()); renderAll(); persist();
  }

  function parseTable(text) {
    text = text.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '');
    const first = text.split('\n').find(l => l.trim()) || '', delim = first.includes('\t') ? '\t' : ',';
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
      else if (ch === '"' && cell === '') q = true;
      else if (ch === delim) { row.push(cell); cell = ''; }
      else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows.filter(r => r.some(c => c.trim() !== ''));
  }

  const colKey = h => {
    h = String(h).trim().toLowerCase();
    if (/分辨率|清晰度|画质|resolution|quality|^res$/.test(h)) return 'resolution';
    if (/尺寸|比例|横竖|aspect|ratio/.test(h)) return 'aspect';
    if (/(?:图|素材|image|img|ref)\s*7|seventh/.test(h)) return 'image7';
    if (/(?:图|素材|image|img|ref)\s*6|sixth/.test(h)) return 'image6';
    if (/(?:图|素材|image|img|ref)\s*5|fifth/.test(h)) return 'image5';
    if (/(?:图|素材|image|img|ref)\s*4|fourth/.test(h)) return 'image4';
    if (/(?:图|素材|image|img|ref)\s*3|third/.test(h)) return 'image3';
    if (/(?:图|素材|image|img|ref)\s*2|尾帧|\bend\b|\blast\b/.test(h)) return 'endImage';
    if (/(?:图|素材|image|img|ref)\s*1|首帧|\bfirst\b|\bstart\b/.test(h)) return 'image';
    if (/素材\/帧|^素材$|生成方式|模式|mode/.test(h)) return 'footage';
    if (/段|seg|clip/.test(h)) return 'seg';
    if (/成品|任务|名称|标题|product|^name$/.test(h)) return 'name';
    if (/图|image|file/.test(h)) return 'image';
    if (/提示|prompt/.test(h)) return 'prompt';
    if (/时长|duration|秒/.test(h)) return 'duration';
    if (/份|cop/.test(h)) return 'copies';
    return null;
  };
  const GEN_COLS = ['image', 'endImage', 'seg', 'prompt', 'footage', 'duration'];
  const GEN_COLS_4 = ['image', 'endImage', 'image3', 'image4', 'seg', 'prompt', 'footage', 'duration'];
  const isGenerator = rows => rows.length && rows.every(r => r.length >= 4 && /^\d+\s*-\s*\d+$/.test(String(r[2]).trim()));
  const isGenerator4 = rows => rows.length && rows.every(r => r.length >= 6 && /^\d+\s*-\s*\d+$/.test(String(r[4]).trim()));
  const normAspect = v => { v = String(v || '').trim(); return /16\s*[:：x×*]\s*9|横/i.test(v) ? '16:9' : /9\s*[:：x×*]\s*16|竖/i.test(v) ? '9:16' : ''; };
  const normFootage = v => { v = String(v || '').trim(); return /素材|reference|ingredient/i.test(v) ? '素材' : /帧|frame/i.test(v) ? '帧' : ''; };
  const normVidsImportedMode = v => {
    const s = String(v || '').trim().toLowerCase();
    if (!s) return { vidsMode: vidsBatchMode(), footage: '帧' };
    if (/添加动画|图生|animate|image/.test(s)) return { vidsMode: 'animate', footage: '帧' };
    if (/文生|创建|create|text|素材|reference|ingredient/.test(s)) return { vidsMode: 'create', footage: '素材' };
    if (/自动|auto/.test(s)) return { vidsMode: 'auto', footage: '帧' };
    if (/帧|frame/.test(s)) return { vidsMode: 'auto', footage: '帧' };
    return { vidsMode: vidsBatchMode(), footage: '帧' };
  };
  const normResolution = v => { v = String(v || '').trim().toLowerCase(); return /\b360p?\b/.test(v) ? '360p' : /\b720p?\b/.test(v) ? '720p' : ''; };
  const splitMultiImgs = s => String(s || '').split(/\s*[|+;,；，]\s*/).map(x => x.trim()).filter(Boolean);

  // 生成词里内联的参数（Nano Banana / Vids）：--ar 3:4 / 比例:3:4 / [3:4] / --2k / 分辨率:2k / [720] / --dur 10s
  function extractInlineParams(text) {
    let s = String(text || '');
    let aspect = '', resolution = '', duration = '', aspectNote = '', durNote = '';
    const AR = '(16\\s*[:：]\\s*9|4\\s*[:：]\\s*3|1\\s*[:：]\\s*1|3\\s*[:：]\\s*4|9\\s*[:：]\\s*16)';
    const take = (re, fn) => { s = s.replace(re, (...m) => { fn(m); return ' '; }); };
    take(new RegExp(`(?:--ar|--aspect|比例|尺寸)\\s*[:：=]?\\s*${AR}`, 'gi'), m => { aspect = m[1].replace(/\s/g, '').replace(/：/g, ':'); });
    take(new RegExp(`[\\[【（(]\\s*${AR}\\s*[\\]】）)]`, 'g'), m => { aspect = aspect || m[1].replace(/\s/g, '').replace(/：/g, ':'); });
    take(/(?:--res(?:olution)?|分辨率|清晰度)\s*[:：=]?\s*(2k|720p?|1k)\b/gi, m => { resolution = m[1]; });
    take(/(?:^|\s)--(2k|720p?)\b/gi, m => { resolution = resolution || m[1]; });
    take(/[[【（(]\s*(2k|720p?)\s*[\]】）)]/gi, m => { resolution = resolution || m[1]; });
    if (isVidsP()) {
      take(/(?:--dur(?:ation)?|时长)\s*[:：=]?\s*(\d{1,3})\s*(?:s|sec|秒)?\b/gi, m => { duration = m[1]; });
      take(/[[【（(]\s*(\d{1,3})\s*(?:s|秒)\s*[\]】）)]/gi, m => { duration = duration || m[1]; });
    }
    aspect = aspect.replace(/：/g, ':');
    let nAspect = '';
    if (aspect) {
      if (isVidsP()) {
        const ar = adjustVidsAspect(aspect);
        nAspect = ar.value;
        if (ar.changed) aspectNote = `${ar.from}→${ar.to}`;
      } else if (plat().normalizeRatio) {
        nAspect = plat().normalizeRatio(aspect, { strict: true }) || '';
      } else {
        nAspect = aspect;
      }
    }
    let nDur = '';
    if (duration && isVidsP()) {
      const dr = clampVidsDuration(duration);
      nDur = dr.value;
      if (dr.changed) durNote = `${dr.from}→${dr.to}`;
    }
    const nRes = resolution && plat().normalizeResolution ? (plat().normalizeResolution(resolution, { strict: true }) || '') : resolution;
    return { prompt: s.replace(/[ \t]{2,}/g, ' ').trim(), aspect: nAspect, resolution: nRes, duration: nDur, aspectNote, durNote };
  }

  // 「批量识别粘贴」：一个框粘贴任何东西——表格（带表头/Excel 复制）、JSON、或一行一条 / 空行分隔的生成词。
  function splitPromptBlocks(text) {
    const t = String(text || '').replace(/\r\n?/g, '\n').trim();
    if (!t) return [];
    const blocks = /\n\s*\n/.test(t) ? t.split(/\n\s*\n+/) : t.split('\n');
    return blocks.map(b => b.replace(/^\s*(?:\d{1,3}[.、:：)）]|[-*•])\s+/, '').trim()).filter(Boolean);
  }

  function batchPromptsImport(list, { fillEmpty = true } = {}) {
    let filled = 0, added = 0;
    const queue = list.slice();
    const parseInline = isNbP() || isVidsP();
    const aspectChanges = new Set(), durChanges = new Set();
    if (fillEmpty) {
      for (const p of D.products) for (const g of p.segments) {
        if (!queue.length) break;
        if (!String(g.prompt || '').trim()) {
          const ex = parseInline ? extractInlineParams(queue.shift()) : { prompt: queue.shift() };
          g.prompt = ex.prompt;
          if (ex.aspect) g.aspect = ex.aspect;
          if (ex.resolution) g.resolution = ex.resolution;
          if (ex.duration) g.duration = ex.duration;
          if (ex.aspectNote) aspectChanges.add(ex.aspectNote);
          if (ex.durNote) durChanges.add(ex.durNote);
          filled++;
        }
      }
    }
    if (queue.length && (isNbP() || isVidsP())) {
      const base = D.products.length;
      queue.forEach((line, i) => {
        const ex = extractInlineParams(line);
        if (ex.aspectNote) aspectChanges.add(ex.aspectNote);
        if (ex.durNote) durChanges.add(ex.durNote);
        const title = isNbP() ? `图片_${String(base + i + 1).padStart(2, '0')}` : X.prodDefault(base + i + 1);
        D.products.push(newProduct(title, [newSeg({
          prompt: ex.prompt,
          ...(ex.aspect ? { aspect: ex.aspect } : {}),
          ...(ex.resolution ? { resolution: ex.resolution } : {}),
          ...(ex.duration ? { duration: ex.duration } : {})
        })]));
        added++;
      });
      queue.length = 0;
    }
    const adjustNotes = [];
    if (aspectChanges.size) adjustNotes.push(`比例自动矫正：${[...aspectChanges].slice(0, 4).join('、')}`);
    if (durChanges.size) adjustNotes.push(`时长已夹紧至 3~15 秒：${[...durChanges].slice(0, 4).join('、')}`);
    afterChange();
    return { filled, added, left: queue.length, adjustNotes };
  }

  function openBatchRecognize() {
    closeFlowPopovers();
    const nb = isNbP(), vids = isVidsP();
    const mask = el('div', 'ask-mask'), box = el('div', 'ask-box');
    box.style.maxWidth = '720px'; box.style.width = 'min(720px, 94vw)';
    box.append(el('h2', '', vids ? '批量识别粘贴 · Google Vids' : (nb ? '批量识别粘贴 · Nano Banana' : '批量识别粘贴 · Google Flow')));
    const help = el('div', 'muted small');
    help.style.lineHeight = '1.7';
    const lines = nb
      ? [
        '① 一行一条生成词（多行生成词用空行隔开），每条自动建一张生图任务；已有空白条目会优先按顺序填入。',
        '② 每条可内联参数：比例 --ar 3:4 或 [9:16]；分辨率 --2k / [720]。不写则用每条默认值。',
        '③ 也可直接粘贴 Excel/表格（首行表头：名称 / 提示词 / 图1~图4 / 比例 / 分辨率），图片按文件名或编号自动匹配已导入图片。'
      ]
      : (vids
        ? [
          '① 一行一条生成词（多行生成词用空行隔开），已有空白片段优先填入；无空位时自动新建纯文生片段。',
          '② 每条可内联参数：比例 --ar 9:16 / [16:9]（3:4/1:1/4:3 自动矫正）；时长 --dur 10s / [12秒]（3~15 秒，超限自动夹紧）。',
          '③ 也可直接粘贴 Excel/表格或 JSON（与「导入表格文件」格式相同），自动识别图1~图7、提示词、生成方式、比例、时长。'
        ]
        : [
          '① 一行一条生成词（多行生成词用空行隔开），按顺序填入下方还没有生成词的片段。',
          '② 也可粘贴 Excel/表格或 JSON（与「导入表格文件」格式相同），自动识别图1~图4、提示词、模式、尺寸、时长。'
        ]);
    for (const l of lines) help.append(el('div', '', l));
    const ta = el('textarea'); ta.id = 'import-text'; ta.rows = 12; ta.spellcheck = false;
    ta.style.width = '100%'; ta.style.marginTop = '10px'; ta.style.fontFamily = 'inherit';
    ta.placeholder = nb
      ? '例：\n一只橘猫坐在窗台上，晨光 --ar 3:4\n极简产品海报，白底 [1:1] --2k\n夜晚的东京街头，霓虹灯'
      : (vids
        ? '例：\n清晨海边日出，航拍慢推 --ar 16:9 --dur 10s\n一只橘猫伸懒腰，柔和阳光 [9:16] [6秒]'
        : '例：\n镜头缓慢推进，人物回头微笑\n雨夜街道，镜头跟拍奔跑的少年');
    const stat = el('div', 'muted small'); stat.style.marginTop = '6px';
    const fillWrap = el('label', 'inline small');
    const fillCk = el('input'); fillCk.type = 'checkbox'; fillCk.checked = true;
    fillWrap.append(fillCk, document.createTextNode(' 优先填入已有的空白条目'));
    const detect = () => {
      const text = ta.value;
      if (!text.trim()) return { kind: 'empty' };
      try { if (window.BAMOmniImport.parse(text)) return { kind: 'omni' }; } catch (_) {}
      if (/^\s*\[/.test(text) && jsonRows(text)) return { kind: 'json' };
      const rows = parseTable(text);
      const multiCol = text.includes('\t') && rows.some(r => r.filter(c => String(c).trim()).length >= 2);
      if (multiCol) return { kind: 'table', n: rows.length };
      return { kind: 'prompts', list: splitPromptBlocks(text) };
    };
    const refresh = () => {
      const d = detect();
      stat.textContent = d.kind === 'empty' ? '等待粘贴…'
        : d.kind === 'omni' ? '识别为：Omni 图文分镜数据'
        : d.kind === 'json' ? '识别为：JSON 任务列表'
        : d.kind === 'table' ? `识别为：表格（${d.n} 行，含表头时自动对齐列）`
        : `识别为：${d.list.length} 条生成词`;
    };
    ta.oninput = refresh;
    const close = () => { mask.remove(); document.removeEventListener('keydown', onKey, true); };
    const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
    const ok = Tk.btn('识别并加入', () => {
      const d = detect();
      if (d.kind === 'empty') return toast('请先粘贴内容', true);
      if (d.kind === 'omni' || d.kind === 'json' || d.kind === 'table') { close(); runImport(ta.value); return; }
      const r = batchPromptsImport(d.list, { fillEmpty: fillCk.checked });
      close();
      const parts = [];
      if (r.filled) parts.push(`填入 ${r.filled} 条`);
      if (r.added) parts.push(`新建 ${r.added} 条`);
      if (r.left) parts.push(`还有 ${r.left} 条没有空位（Flow 需先放入图片建好片段）`);
      if (r.adjustNotes && r.adjustNotes.length) parts.push(r.adjustNotes.join('；'));
      toast(parts.length ? '已识别：' + parts.join('，') : '没有可填入的空白条目', !!r.left || !parts.length);
    }, 'primary');
    const row = el('div', 'ask-row'); row.append(fillWrap, el('span', 'grow'), Tk.btn(X.cancel, close), ok);
    box.append(help, ta, stat, row);
    mask.append(box);
    mask.addEventListener('click', e => { if (e.target === mask) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.append(mask);
    refresh();
    ta.focus();
  }

  function jsonRows(text) {
    let list; try { list = JSON.parse(text); } catch (_) { return null; }
    if (!Array.isArray(list)) return null;
    return list.filter(o => o && typeof o === 'object').map(o => {
      const clip = String(o.download_path || o.seg || '').split(/[\\/]/).pop() || '';
      const arr = Array.isArray(o.images) ? o.images.map(x => String(x || '').trim()).filter(Boolean) : [];
      return {
        name: o.name || o.product || '',
        image: arr[0] || o.image1 || o.image_name || o.image || '',
        endImage: arr[1] || o.image2 || o.end_image_name || o.endImage || '',
        image3: arr[2] || o.image3 || o.image3_name || '',
        image4: arr[3] || o.image4 || o.image4_name || '',
        image5: arr[4] || o.image5 || o.image5_name || '',
        image6: arr[5] || o.image6 || o.image6_name || '',
        image7: arr[6] || o.image7 || o.image7_name || '',
        prompt: o.prompt || '',
        footage: o.mode || o.footage || '',
        aspect: o.aspect || o.ratio || '',
        resolution: o.resolution || o.res || '',
        duration: o.duration || o.durationSec || '',
        seg: clip
      };
    });
  }

  function importRows(rows, objects) {
    const vids = isVidsP();
    const cols = isNbP() ? ['name', 'prompt', 'image', 'aspect', 'resolution'] : ['name', 'seg', 'image', 'prompt', 'duration', 'copies'];
    let map = cols;
    if (objects) { map = null; }
    else if (!isNbP() && isGenerator4(rows)) map = GEN_COLS_4;
    else if (!isNbP() && isGenerator(rows)) map = GEN_COLS;
    else { const head = rows[0].map(colKey); if (head.filter(Boolean).length >= 2) { map = head; rows = rows.slice(1); } }
    if (isNbP() && map === cols && rows.every(r => r.filter(c => String(c).trim()).length <= 1)) map = ['prompt'];
    const aspectChanges = new Set(), durChanges = new Set();
    const nbAspect = v => (plat().normalizeRatio ? plat().normalizeRatio(String(v || '').replace(/[：x×*]/g, ':'), { strict: true }) : '') || '';
    const nbRes = v => (plat().normalizeResolution ? plat().normalizeResolution(v, { strict: true }) : '') || '';
    const vidsAspect = v => {
      const s = String(v || '').trim();
      if (!s) return '';
      const ar = adjustVidsAspect(s);
      if (ar.changed) aspectChanges.add(`${ar.from}→${ar.to}`);
      return ar.value;
    };
    const aspectOf = v => isNbP() ? nbAspect(v) : (vids ? vidsAspect(v) : normAspect(v));
    const resOf = v => isNbP() ? nbRes(v) : normResolution(v);
    const f = plat().fields.find(x => x.key === 'duration'), durs = f ? optsOf(f) : [];
    const normDur = v => {
      if (vids) {
        const s = String(v ?? '').trim();
        if (!s || !/\d/.test(s)) return '';
        const dr = clampVidsDuration(s);
        if (dr.changed) durChanges.add(`${dr.from}→${dr.to}`);
        return dr.value;
      }
      const n = parseInt(String(v).replace(/[^\d]/g, ''), 10);
      const d = n ? n + '秒' : '';
      return durs.includes(d) ? d : '';
    };
    const byName = new Map(), order = []; let last = '';
    const cap = maxFlowSlots();
    rows.forEach((cells, idx) => {
      const r = {}; if (map) map.forEach((k, i) => { if (k) r[k] = (cells[i] ?? '').trim(); }); else Object.assign(r, cells);
      if (!r.image && !r.prompt && !r.name) return;
      if ((isNbP() || vids) && r.prompt) {
        const ex = extractInlineParams(r.prompt);
        r.prompt = ex.prompt;
        if (ex.aspect && !r.aspect) r.aspect = ex.aspect;
        if (ex.resolution && !r.resolution) r.resolution = ex.resolution;
        if (ex.duration && !r.duration) r.duration = ex.duration;
        if (ex.aspectNote) aspectChanges.add(ex.aspectNote);
        if (ex.durNote) durChanges.add(ex.durNote);
      }
      // Support single-cell multi-image shorthand (e.g. "01.png | 02.png | 03.png | ...") when extra slots are empty
      if (r.image && !r.endImage && !r.image3 && !r.image4 && !r.image5 && !r.image6 && !r.image7 && /[|+;,；，]/.test(r.image)) {
        const parts = splitMultiImgs(r.image).slice(0, cap);
        if (parts.length > 1) {
          [r.image, r.endImage, r.image3, r.image4, r.image5, r.image6, r.image7] = [
            parts[0] || '', parts[1] || '', parts[2] || '', parts[3] || '',
            parts[4] || '', parts[5] || '', parts[6] || ''
          ];
        }
      }
      const m = /^(\d+)\s*-\s*(\d+)$/.exec(String(r.seg || '').trim());
      if (m) { r.segName = String(r.seg).replace(/\s+/g, ''); r.name = r.name || String(m[1]).padStart(2, '0'); r.seg = m[2]; }
      const pname = r.name || (isNbP() ? '' : last) || Tk.stem(r.image || '') || (isNbP() ? `图片_${String(order.length + 1).padStart(2, '0')}` : X.prodDefault(order.length + 1)); last = pname;
      let p = byName.get(pname); if (!p) { byName.set(pname, p = { name: pname, segs: [] }); order.push(p); }
      const vm = vids ? normVidsImportedMode(r.footage) : null;
      p.segs.push({
        name: r.segName || '', n: parseInt(r.seg, 10) || null, idx,
        image: r.image || '', endImage: r.endImage || '', image3: r.image3 || '', image4: r.image4 || '',
        image5: r.image5 || '', image6: r.image6 || '', image7: r.image7 || '',
        prompt: r.prompt || '',
        duration: normDur(r.duration),
        footage: vids ? vm.footage : normFootage(r.footage),
        ...(vids ? { vidsMode: vm.vidsMode } : {}),
        aspect: aspectOf(r.aspect),
        resolution: resOf(r.resolution),
        copies: r.copies
      });
    });
    let segCount = 0, missing = 0;
    for (const p of order) {
      p.segs.sort((a, b) => (a.n ?? 1e9) - (b.n ?? 1e9) || a.idx - b.idx);
      const segs = p.segs.map(s => {
        const names = [s.image, s.endImage, s.image3, s.image4, s.image5, s.image6, s.image7].slice(0, cap);
        const ids = names.map(nm => nm ? libFind(nm) : null);
        if (names.some((nm, i) => nm && !ids[i])) missing++;
        segCount++;
        const has3 = !!(s.image3 || s.image4);
        let maxSlot = 2;
        for (let k = names.length - 1; k >= 2; k--) { if (names[k]) { maxSlot = k + 1; break; } }
        return newSeg({
          ...(s.name ? { name: s.name } : {}),
          imageId: ids[0] || null, imageName: names[0] || '',
          endImageId: ids[1] || null, endImageName: names[1] || '',
          image3Id: ids[2] || null, image3Name: names[2] || '',
          image4Id: ids[3] || null, image4Name: names[3] || '',
          image5Id: ids[4] || null, image5Name: names[4] || '',
          image6Id: ids[5] || null, image6Name: names[5] || '',
          image7Id: ids[6] || null, image7Name: names[6] || '',
          slotCount: maxSlot,
          prompt: s.prompt,
          duration: s.duration || defaults().duration,
          footage: isNbP() ? undefined : (vids ? s.footage : (has3 ? '素材' : (s.footage || defaults().footage))),
          ...(vids ? { vidsMode: s.vidsMode } : {}),
          aspect: s.aspect || defaults().aspect,
          resolution: vids ? '720p' : (s.resolution || defaults().resolution || '720p')
        });
      });
      D.products.push(newProduct(Tk.draft.safeName(p.name), segs));
    }
    const adjustNotes = [];
    if (aspectChanges.size) adjustNotes.push(`比例自动矫正：${[...aspectChanges].slice(0, 4).join('、')}`);
    if (durChanges.size) adjustNotes.push(`时长已夹紧至 3~15 秒：${[...durChanges].slice(0, 4).join('、')}`);
    afterChange();
    return { products: order.length, segs: segCount, missing, adjustNotes };
  }

  async function htmlImport(html) {
    const doc = new window.DOMParser().parseFromString(html, 'text/html');
    const cellText = c => ((c && (c.querySelector('pre') || c)).textContent || '').replace(/\u00a0/g, ' ').trim();
    const ext = src => { const m = /^data:image\/(\w+)/i.exec(src); return m ? (m[1] === 'jpeg' ? 'jpg' : m[1].toLowerCase()) : 'png'; };
    const nameOf = (c, im) => {
      const alt = im && (im.getAttribute('alt') || '').trim();
      return alt && /\.\w{2,4}$/.test(alt) ? alt : (cellText(c).split(/\s+/)[0] || '');
    };
    const pics = new Map(), rows = [], SEG = /^\d+\s*-\s*\d+$/;
    let anon = 0;
    for (const tr of doc.querySelectorAll('tr')) {
      const cells = [...tr.children], si = cells.findIndex(c => SEG.test(cellText(c)));
      if (si < 1) continue;
      const before = cells.slice(0, si), after = cells.slice(si + 1);
      const pic = (c, extra) => {
        const im = [c, ...(extra || [])].map(x => x && x.querySelector('img')).find(Boolean);
        let name = nameOf(c, im);
        if (im && !name) name = 'pic' + (++anon);
        if (im && name) { if (!/\.\w{2,4}$/.test(name)) name += '.' + ext(im.src); if (!pics.has(name.toLowerCase())) pics.set(name.toLowerCase(), { name, src: im.src }); }
        return name;
      };
      const p1 = pic(before[0], after.filter(c => c.querySelector('img')));
      const p2 = before[1] ? pic(before[1]) : '';
      const p3 = before[2] ? pic(before[2]) : '';
      const p4 = before[3] ? pic(before[3]) : '';
      const texts = after.filter(c => !c.querySelector('img')).map(cellText);
      const footage = texts.find(t => /素材|帧|reference|frame/i.test(t) && t.length < 12) || '';
      const secs = texts.find(t => /^\d{1,2}$/.test(t)) || '';
      const promptTxt = texts[0] === footage || texts[0] === secs ? '' : (texts[0] || '');
      if (p3 || p4) rows.push([p1, p2, p3, p4, cellText(cells[si]), promptTxt, footage, secs]);
      else rows.push([p1, p2, cellText(cells[si]), promptTxt, footage, secs]);
    }
    if (!rows.length) return toast(X.importEmpty, true);
    for (const { name, src } of pics.values()) {
      if (!/^(data:image\/|blob:)/i.test(src)) continue;
      try {
        const blob = await (await fetch(src)).blob();
        await Tk.draft.addImage(D, new File([blob], name, { type: blob.type || 'image/png', lastModified: 0 }));
      } catch (_) {}
    }
    const r = importRows(rows.map(x => x.slice()));
    const note = r.adjustNotes && r.adjustNotes.length ? `；${r.adjustNotes.join('；')}` : '';
    toast(X.importDone(r.products, r.segs, r.missing) + note, !!r.missing);
  }

  const hasPicTable = h => !!h && /<img\b/i.test(h) && /<tr\b/i.test(h);
  let omniBusy = false;
  async function importOmni(bundle) {
    if (omniBusy) throw Error('正在导入，请稍候');
    if (isOtherCreatePlat()) throw Error('请在 Flow 新建任务中导入');
    if (isNbP()) throw Error('Omni 图文分镜数据是视频格式，请切换到 Google Flow 后导入');
    omniBusy = true;
    const panel = $('tab-create'); panel.inert = true;
    const before = JSON.stringify(D);
    try {
      toast('已识别图文数据，正在校验…');
      const vids = isVidsP();
      const next = JSON.parse(before), assets = new Map(), images = [];
      const bundleRawModel = bundle.model || (bundle.meta && bundle.meta.model) || '';
      if (!isFlowPaid() && !vids && String(bundleRawModel).trim() && plat().resolveModel) {
        const resolvedBundleModel = plat().resolveModel(bundleRawModel, { strict: true });
        if (!resolvedBundleModel) throw Error(`不支持的 Flow 模型：${bundleRawModel}`);
        next.settings = { ...(next.settings || {}), model: resolvedBundleModel };
      }
      const durationField = plat().fields.find(f => f.key === 'duration');
      const durations = durationField ? optsOf(durationField, { ...defaults(), ...(next.settings || {}) }) : [];
      const aspectChanges = new Set(), durChanges = new Set();
      if (!vids) {
        for (const [i, row] of bundle.rows.entries()) if (!durations.includes(row.seconds + '秒')) throw Error(`第 ${i + 1} 行：当前模型不支持 ${row.seconds} 秒`);
      }
      const keys = [...new Set(bundle.rows.flatMap(r => [r.firstFrame, r.lastFrame, r.image3, r.image4].filter(Boolean)))];
      for (const key of keys) {
        if (bundle.local) {
          const match = new Set(Object.entries(D.lib || {}).filter(([name]) => name === key.toLowerCase() || name.replace(/\.[^.]+$/, '') === key.toLowerCase()).map(([, id]) => id));
          if (match.size !== 1) throw Error(`图片 ${key} 未找到或有重名，请先导入对应图片`);
          const id = [...match][0], image = await window.BAMFlowDB.getImage(id);
          if (!image) throw Error(`图片 ${key} 已失效，请重新导入`);
          assets.set(key, { id, name: image.name });
        } else {
          const blob = await window.BAMOmniImport.decode(bundle.images[key]);
          const id = 'img_' + crypto.randomUUID(), name = key + '.' + ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[blob.type]);
          images.push({ id, name, type: blob.type, blob, createdAt: Date.now() });
          assets.set(key, { id, name });
          next.lib[name.toLowerCase()] = id;
        }
      }
      let product = null, prefix = null;
      for (const row of bundle.rows) {
        const group = row.shot.split('-')[0];
        if (group !== prefix) { product = newProduct(group.padStart(2, '0'), []); next.products.push(product); prefix = group; }
        const first = assets.get(row.firstFrame), last = assets.get(row.lastFrame), im3 = assets.get(row.image3), im4 = assets.get(row.image4);
        const has3 = !!(im3 || im4);
        let segDur = row.seconds + '秒';
        let segAspect = normAspect(row.aspect) || defaults().aspect;
        if (vids) {
          const dr = clampVidsDuration(row.seconds);
          segDur = dr.value;
          if (dr.changed) durChanges.add(`${dr.from}→${dr.to}`);
          if (row.aspect) {
            const ar = adjustVidsAspect(row.aspect);
            segAspect = ar.value;
            if (ar.changed) aspectChanges.add(`${ar.from}→${ar.to}`);
          }
        }
        const vm = vids ? normVidsImportedMode(has3 ? '素材' : (row.asset || '')) : null;
        product.segments.push(newSeg({
          name: row.shot,
          imageId: first.id, imageName: first.name,
          endImageId: last?.id || null, endImageName: last?.name || '',
          image3Id: im3?.id || null, image3Name: im3?.name || '',
          image4Id: im4?.id || null, image4Name: im4?.name || '',
          slotCount: im4 ? 4 : im3 ? 3 : 2,
          prompt: row.prompt, duration: segDur,
          footage: vids ? vm.footage : (has3 ? '素材' : (row.asset || defaults().footage)),
          ...(vids ? { vidsMode: vm.vidsMode } : {}),
          aspect: segAspect,
          resolution: vids ? '720p' : (normResolution(row.resolution) || defaults().resolution || '720p')
        }));
      }
      if (JSON.stringify(D) !== before) throw Error('导入期间草稿已变动，请重试');
      toast('校验完成，正在保存…');
      Tk.draft.cancelPendingSave();
      await window.BAMFlowDB.commitOmniDraft(next, images);
      D = next; fitSegments(); renderAll();
      const adjustParts = [];
      if (aspectChanges.size) adjustParts.push(`比例矫正：${[...aspectChanges].slice(0, 4).join('、')}`);
      if (durChanges.size) adjustParts.push(`时长夹紧：${[...durChanges].slice(0, 4).join('、')}`);
      toast(`导入成功：${assets.size} 张图片、${bundle.rows.length} 个片段；尚未提交生成` + (adjustParts.length ? `（${adjustParts.join('；')}）` : ''));
    } finally { panel.inert = false; omniBusy = false; }
  }

  function runImport(text) {
    try { const b = window.BAMOmniImport.parse(text); if (b) { importOmni(b).catch(e => toast(e.message, true)); return; } } catch (e) { toast(e.message, true); return; }
    const objs = /^\s*\[/.test(text) ? jsonRows(text) : null;
    const rows = objs || parseTable(text); if (!rows.length) return toast(X.importEmpty, true);
    const r = importRows(rows, !!objs);
    const note = r.adjustNotes && r.adjustNotes.length ? `；${r.adjustNotes.join('；')}` : '';
    toast(X.importDone(r.products, r.segs, r.missing) + note, !!r.missing);
  }

  let lastRenderedTier = null;
  function renderAll() {
    const curTier = flowCreateTier();
    if (ready && lastRenderedTier !== curTier) {
      lastRenderedTier = curTier;
      fitSegments();
      if (isFlowPaid()) refreshPaidState(true);
    } else if (lastRenderedTier === null) {
      lastRenderedTier = curTier;
    }
    renderFlowCreateSubbar();
    renderBatchFields();
    renderProducts();
    renderRedo();
    renderSummary();
    renderCreateChrome();
  }

  // 顶部入口文案按平台切换（同一套批量工作台：Flow 免费/付费视频 / Vids / Nano Banana 生图）
  function renderCreateChrome() {
    const nb = isNbP();
    const paid = isFlowPaid();
    const vids = isVidsP();
    const ph = $('paste-hint');
    if (ph) ph.textContent = nb
      ? '拖入参考图（可选，0~4 张/条，不放图即文生图），或点「批量识别粘贴」一次粘贴多条生成词 / Excel 表格'
      : (vids
        ? '拖入图片或文件夹（0~7 张/片段：0 图文生、1 图图生、2~7 张多图生成），也可粘贴表格或点「批量识别粘贴」'
        : (paid
          ? '拖入图片或文件夹（0~3 张/片段，支持首尾帧或 3 张素材参考），也可粘贴表格或点「批量识别粘贴」'
          : X.importPh));
    const np = $('new-product'); if (np) np.textContent = nb ? '＋ 新建空白生图' : X.newProduct;
    const pi = $('pick-images'); if (pi) pi.textContent = nb ? '选择参考图' : X.pickImages;
    const bp = $('batch-paste'); if (bp) bp.textContent = '📋 批量识别粘贴';
  }

  let switching = null;
  async function switchPlatform(id) {
    if (D.platform === id) return;
    if (switching) await switching;
    if (D.platform === id) return;
    switching = (async () => {
      closeFlowPopovers();
      const prev = D.platform;
      if ((prev === 'flow' || prev === 'vids') && (id === 'flow' || id === 'vids')) {
        D.platform = id;
        const adjustNotes = id === 'vids' ? syncFlowToVids() : (syncVidsToFlow(), []);
        fitSegments();
        renderAll();
        persist();
        if (adjustNotes.length) toast(adjustNotes.join('；'));
        return;
      }
      await Tk.draft.saveNow(D);
      const next = await Tk.draft.load(id);
      next.platform = id;
      if (!next.batch) next.batch = id === 'nanobanana' ? `NB-${Tk.defaultBatch()}` : Tk.defaultBatch();
      D = next;
      normalizeLoaded();
      const adjustNotes = id === 'vids' ? syncFlowToVids() : [];
      fitSegments();
      renderAll();
      if (adjustNotes.length) toast(adjustNotes.join('；'));
    })();
    try { await switching; } finally { switching = null; }
  }

  function normalizeLoaded() {
    D.products = D.products.map(p => ({ open: true, ...p, segments: (p.segments.length ? p.segments : [newSeg()]).map(g => ({ prompt: '', imageName: '', ...g, duration: g.duration || defaults().duration, footage: g.footage || defaults().footage || '帧', aspect: g.aspect || defaults().aspect, resolution: g.resolution || defaults().resolution || '720p' })) }));
    {
      const live = new Set([...D.products.flatMap(p => p.segments.flatMap(g => FLOW_SLOTS.map(sl => g[sl.idKey]))), ...(D.redo || []).flatMap(r => FLOW_SLOTS.map(sl => r[sl.idKey]))]);
      for (const [n, id] of Object.entries(D.lib || {})) if (!live.has(id)) delete D.lib[n];
    }
    {
      const mf = plat().fields.find(x => x.key === 'model');
      if (mf && D.settings && D.settings.model && !mf.options.includes(D.settings.model)) delete D.settings.model;
    }
    const anySlot3Plus = D.products.some(p => p.segments.some(g => FLOW_SLOTS.slice(2).some((_, idx) => hasSlotAny(g, idx + 2))));
    if (!anySlot3Plus) {
      D.tableSlots = 2;
      for (const p of D.products) for (const g of p.segments) if ((g.slotCount || 2) > 2) g.slotCount = 2;
    }
  }

  async function init() {
    $('pick-images').textContent = X.pickImages; $('pick-folder').textContent = X.pickFolder; $('new-product').textContent = X.newProduct;
    $('import-file').textContent = X.importFile; $('paste-hint').textContent = X.importPh;
    D = await Tk.draft.load('flow'); if (!D.batch) D.batch = Tk.defaultBatch();
    const initPlat = Tk.createShell?.isVids?.() ? 'vids' : 'flow';
    D.platform = initPlat;
    normalizeLoaded();
    if (initPlat === 'vids') syncFlowToVids();
    fitSegments(); ready = true; renderAll();
    if ($('batch-paste')) $('batch-paste').onclick = openBatchRecognize;

    $('pick-images').onclick = () => $('images-input').click();
    $('pick-folder').onclick = () => $('folder-input').click();
    $('new-product').onclick = () => { if (!D.products.length) D.tableSlots = 2; D.products.push(newProduct(X.prodDefault(D.products.length + 1))); afterChange(); };
    $('images-input').onchange = e => { addAsProducts(fromInput(e.target.files)).catch(x => toast(x.message, true)); e.target.value = ''; };
    $('folder-input').onchange = e => { addAsProducts(fromInput(e.target.files)).catch(x => toast(x.message, true)); e.target.value = ''; };
    $('one-input').onchange = e => { if (oneTarget) replaceImage(oneTarget, fromInput(e.target.files)).catch(x => toast(x.message, true)); oneTarget = null; $('one-input').multiple = false; e.target.value = ''; };
    $('drop').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('images-input').click(); } };
    dropZone($('drop'), entries => addAsProducts(entries));
    dropZone($('tab-create'), entries => { if (!isOtherCreatePlat()) addAsProducts(entries); });

    $('tab-create').addEventListener('paste', e => {
      const cd = e.clipboardData; if (!cd || isOtherCreatePlat()) return;
      if (omniBusy) { e.preventDefault(); return; }
      const html = cd.getData('text/html'), text = cd.getData('text/plain') || '';
      try { const b = window.BAMOmniImport.parse(text); if (b) { e.preventDefault(); importOmni(b).catch(x => toast(x.message, true)); return; } } catch (x) { e.preventDefault(); toast(x.message, true); return; }
      const targetEl = e.target || {};
      const inBox = /^(TEXTAREA|INPUT|SELECT)$/.test(targetEl.tagName || '');
      if (inBox && targetEl.id !== 'import-text') return;
      const rows = text.trim().split(/\r?\n/).length;
      if (hasPicTable(html)) { e.preventDefault(); htmlImport(html).catch(x => toast(x.message, true)); return; }
      if (inBox && !(text.includes('\t') && rows > 1)) return;
      if (!inBox && !text.trim()) return;
      if (!inBox && !text.includes('\t') && rows < 2 && !/^\s*\[/.test(text)) return;
      e.preventDefault(); runImport(text);
    });

    $('import-file').onclick = () => $('import-file-input').click();
    $('import-file-input').onchange = async e => {
      const f = e.target.files[0]; e.target.value = '';
      if (f) {
        if (f.size > 64 * 1024 * 1024) { toast('导入文件超过 64 MB 上限', true); return; }
        const t = await f.text();
        if (/\.html?$/i.test(f.name) || hasPicTable(t)) htmlImport(t).catch(x => toast(x.message, true));
        else runImport(t);
      }
    };
  }

  Tk.createTest = { importOmni, htmlImport, parseTable, importRows, jsonRows, isGenerator, groupProducts, extractInlineParams, splitPromptBlocks, batchPromptsImport, get draft() { return D; } };
  Tk.openBatchRecognize = openBatchRecognize;
  Tk.createModules = Tk.createModules || {};
  Tk.createModules.flow = {
    init,
    renderAll,
    renderSummary,
    redo: t => Tk.redoFrom(t),
    getPlatform: () => D.platform,
    setPlatform: id => switchPlatform(id === 'nanobanana' ? 'nanobanana' : (id === 'vids' ? 'vids' : 'flow')),
    getTier: () => flowCreateTier(),
    setTier: next => switchFlowTier(next)
  };
})();
