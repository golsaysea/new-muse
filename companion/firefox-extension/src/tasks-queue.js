/* Task queue tab: one group per finished product, task rows inside. Rows are cached, so a state refresh only rebuilds rows that changed. */
(() => {
  'use strict';
  const { $, el, X, call, toast } = Tk;
  const PAGE_STEP = 100;
  let filter = 'all', query = '', filterSig = '', qbarActSig = '', pageLimit = PAGE_STEP;
  const rowCache = new Map(); // task id -> { sig, el }
  const groupCardCache = new Map(); // group key -> { headSig, el, tbody }
  const DONE = t => t.status === 'done' || t.status === 'completed';
  const CANCELLED = t => t.status === 'cancelled' || t.status === 'canceled' || t.status === 'stopped';
  const CRASH_UNCERTAIN = t => t.status === 'crash_uncertain';
  const FAILED = t => ['failed', 'error', 'needs_review', 'unknown'].includes(t.status);
  const RUNNING = t => ['running', 'resume', 'downloading', 'preparing', 'submitting', 'accepted', 'generating', 'processing'].includes(t.status);
  const PAUSED = t => t.status === 'paused' || (t.status === 'running' && /^暂停中/.test(t.stage || ''));
  const isTaskUnfinished = t => Boolean(t && !DONE(t));
  Tk.isTaskUnfinished = isTaskUnfinished;
  const key = t => {
    if (DONE(t)) return 'done';
    if (CANCELLED(t)) return 'cancelled';
    if (t.status === 'error') return 'failed';
    if (['preparing', 'submitting', 'accepted', 'generating', 'processing'].includes(t.status)) return 'running';
    return t.status === 'resume' ? 'downloading' : t.status;
  };
  const isDmTask = t => !!t && (t.platform === 'dreamina' || String(t.id || '').startsWith('dm_'));
  const isMusesImageTask = t => !!t && (t.platform === 'muses_image' || String(t.id || '').startsWith('muses_img_'));
  const isMusesTask = t => !!t && !isMusesImageTask(t) && (t.platform === 'muses' || String(t.id || '').startsWith('muses_'));
  const isHeyGenTask = t => !!t && (t.platform === 'heygen' || String(t.id || '').startsWith('heygen_'));
  const isFlowPaidTask = t => !!t && (t.platform === 'flow_paid' || String(t.id || '').startsWith('fp_'));
  const isVidsTask = t => !!t && (t.platform === 'vids' || String(t.id || '').startsWith('vids_'));
  const platOf = t => (isDmTask(t) ? 'dreamina' : isMusesImageTask(t) ? 'muses_image' : isMusesTask(t) ? 'muses' : isHeyGenTask(t) ? 'heygen' : isFlowPaidTask(t) ? 'flow_paid' : isVidsTask(t) ? 'vids' : (t?.platform || 'flow'));
  const PLAT_LABEL = {
    flow: 'Flow',
    flow_paid: 'Flow付费',
    vids: 'Vids',
    runninghub: 'RunningHub',
    muses: 'Muse',
    muses_image: 'Muse 生图',
    heygen: 'HeyGen',
    dreamina: 'Dreamina',
    colab: 'Colab',
    dola: 'Dola',
    gpt: 'ChatGPT',
    higgsfield: 'Higgsfield',
    nanobanana: 'Nano Banana'
  };
  const platLabelOf = p => (PLAT_LABEL[p] || (Tk.plat(p)?.name || p || 'Flow'));
  const dmModelLabel = m => (m === 'seedance_20_fast' ? 'Seedance 2.0 Fast' : 'Seedance 2.6 Flash');
  const matchesSearch = t => {
    if (!query) return true;
    const p = platOf(t);
    return [t.productName, t.prompt, t.imageName, t.accountName, t.batchName, t.conversationId, isDmTask(t) ? `Dreamina ${dmModelLabel(t.model)} ${t.model || 'seedance_26_flash'}` : platLabelOf(p)].some(s => String(s || '').toLowerCase().includes(query));
  };
  const STATUS_ZH = {
    queued: '排队中',
    paused: '已暂停',
    preparing: '准备中',
    submitting: '提交中',
    accepted: '已受理',
    generating: '生成中',
    processing: '生成中',
    running: '生成中',
    downloading: '下载中',
    resume: '下载中',
    completed: '已完成',
    done: '已完成',
    failed: '失败',
    error: '失败',
    cancelled: '已停止',
    canceled: '已停止',
    stopped: '已停止',
    crash_uncertain: '中断待确认',
    needs_review: '需核实',
    unknown: '状态未知'
  };
  const REDUNDANT_STATUS_RE = /^(generating|processing|running|queued|submitting|preparing|accepted|downloading|done|completed|failed|error|paused|cancelled|canceled|生成中|排队中|下载中|准备中|提交中|已暂停|完成|已完成|失败|已停止|已取消)$/i;
  const normalizeReasonText = raw => {
    let s = String(raw || '').trim();
    if (!s || REDUNDANT_STATUS_RE.test(s)) return '';
    s = s
      .replace(/^(?:已手动取消|用户取消|手动取消|手动终止|任务已取消|已取消)$/, '已手动停止')
      .replace(/已手动取消|用户取消|手动终止/g, '已手动停止')
      .replace(/\bgenerating\b/gi, '生成中')
      .replace(/\bprocessing\b/gi, '处理中')
      .replace(/\bpreparing\b/gi, '准备中')
      .replace(/\bsubmitting\b/gi, '提交中')
      .replace(/\bdownloading\b/gi, '下载中');
    return REDUNDANT_STATUS_RE.test(s) ? '' : s;
  };
  const reasonOf = t => {
    const raw = (() => {
    if (CRASH_UNCERTAIN(t)) return t.error || t.note || t.stage || '程序意外中断，请核对是否已提交';
    if (t.platform === 'colab') return FAILED(t) || CANCELLED(t) ? (t.error || t.stage || '') : t.status === 'queued' && t.stageName !== '部署' ? (t.stage || '') : '';
    if (t.platform === 'dola') {
      const conv = t.conversationId ? ` [会话:${String(t.conversationId).slice(-6)}]` : '';
      if (FAILED(t) || CANCELLED(t)) return (t.error || t.note || '') + conv;
      return (t.note || '') + conv;
    }
    if (t.platform === 'gpt') {
      if (FAILED(t) || CANCELLED(t)) {
        const reply = t.assistantText ? ` [回执: ${String(t.assistantText).replace(/\s+/g, ' ').slice(0, 80)}]` : '';
        return (t.error || t.stage || '生成失败') + reply;
      }
      return DONE(t) ? (t.file || '').split(/[\\/]/).slice(-2).join('/') : (t.stage || (t.lastLog || '').replace(/^\d\d:\d\d:\d\d /, ''));
    }
    if (t.platform === 'higgsfield' || isDmTask(t)) {
      if (FAILED(t) || CANCELLED(t)) return t.error || t.stage || '生成失败';
      if (DONE(t)) return (t.file || '').split(/[\\/]/).slice(-2).join('/') || t.stage || '';
      return (t.stage || (t.lastLog || '').replace(/^\d\d:\d\d:\d\d /, ''));
    }
    if (isMusesImageTask(t)) {
      if (FAILED(t) || CANCELLED(t)) return t.error || t.note || t.stage || '生成失败';
      if (DONE(t)) return (t.file || '').split(/[\\/]/).slice(-2).join('/') || (t.imageUrl || t.cloudVideoUrl || t.outputUrl ? '云端直链就绪' : '') || t.stage || '';
      return t.stage || t.note || (t.lastLog || '').replace(/^\d\d:\d\d:\d\d /, '');
    }
    if (isMusesTask(t) || isHeyGenTask(t)) {
      if (FAILED(t) || CANCELLED(t)) return t.error || t.note || t.stage || '生成失败';
      if (DONE(t)) return (t.file || '').split(/[\\/]/).slice(-2).join('/') || (t.cloudVideoUrl || t.videoUrl ? '云端直链就绪' : '') || t.stage || '';
      return t.stage || t.note || (t.lastLog || '').replace(/^\d\d:\d\d:\d\d /, '');
    }
    if (FAILED(t) || CANCELLED(t)) return t.error || t.stage || '';
    if (DONE(t)) return (t.file || '').split(/[\\/]/).slice(-2).join('/') || (t.cloudVideoUrl || t.driveViewUrl ? '云端直链就绪' : '');
    return (t.lastLog || t.stage || '').replace(/^\d\d:\d\d:\d\d /, '');
    })();
    return normalizeReasonText(raw);
  };
  const byId = id => Tk.data.tasks.find(x => x.id === id);
  // Colab：各阶段用时（上传 / 排队 / 生成 / 下载，不在任务行显示部署中时长）
  const COLAB_STEPS = [['upload', '上传'], ['queue', '排队'], ['gen', '生成'], ['download', '下载']];
  const colabSteps = t => {
    const tm = t.times || {}, parts = COLAB_STEPS.filter(([k]) => tm[k] > 0).map(([k, n]) => `${n} ${fmtElapsed(tm[k])}`);
    if (t.status === 'done' && t.startedAt && t.doneAt) parts.push(`共 ${fmtElapsed(t.doneAt - t.startedAt)}`);
    return parts.join(' · ');
  };

  // 预览: play the downloaded file with the computer's own player. Shared single-flight index avoids N×2000 IPC storms on 100+ tasks.
  const dlIds = new Map(); // task id -> download id
  const norm = p => String(p || '').trim().replace(/\\/g, '/').toLowerCase();
  let dlIndexJob = null, dlIndexMap = null, dlIndexBySub2 = null, dlIndexAt = 0;
  async function ensureDlIndex() {
    if (dlIndexMap && Date.now() - dlIndexAt < 12000) return { byPath: dlIndexMap, bySub2: dlIndexBySub2 };
    if (!dlIndexJob) {
      dlIndexJob = browser.downloads.search({ orderBy: ['-startTime'], limit: 2000 }).catch(() => []).then(list => {
        const byPath = new Map(), bySub2 = new Map();
        for (const x of list) {
          if (x.state !== 'complete' || x.exists === false) continue;
          const p = norm(x.filename);
          if (!p) continue;
          if (!byPath.has(p)) byPath.set(p, x);
          const segs = p.split('/').filter(Boolean);
          if (segs.length >= 2) {
            const sub2 = segs.slice(-2).join('/');
            if (!bySub2.has(sub2)) bySub2.set(sub2, x);
            else {
              const prev = bySub2.get(sub2);
              if (prev && norm(prev.filename) !== p) bySub2.set(sub2, null);
            }
          }
        }
        dlIndexMap = byPath; dlIndexBySub2 = bySub2; dlIndexAt = Date.now();
        return { byPath, bySub2 };
      }).finally(() => { dlIndexJob = null; });
    }
    return dlIndexJob;
  }
  async function findDownload(t) {
    const savedPath = String(t.file || t.filePath || '').trim();
    if (t.downloadId != null) {
      const [d] = await browser.downloads.search({ id: t.downloadId }).catch(() => []);
      if (d?.filename && d.exists !== false && Tk.downloadMatchesTaskFile(d.filename, savedPath)) {
        return { id: t.downloadId };
      }
    }
    const want = norm(savedPath);
    if (!want) return null;
    const { byPath, bySub2 } = await ensureDlIndex();
    const exact = byPath.get(want);
    if (exact) return exact;
    if (want.includes('/')) {
      const segs = want.split('/').filter(Boolean);
      if (segs.length >= 2) {
        const hit = bySub2.get(segs.slice(-2).join('/'));
        if (hit) return hit;
      }
    }
    return null;
  }
  function lookAhead(t) {
    if (t.downloadId != null) dlIds.set(t.id, t.downloadId);
  }
  const resolveThumbIds = t => {
    if (!t || typeof t !== 'object') return [];
    const out = [];
    const push = v => {
      if (typeof v !== 'string') return;
      const s = v.trim();
      if (!s || /^https?:\/\//i.test(s) || /^data:/i.test(s) || out.includes(s)) return;
      out.push(s);
    };
    push(t.imageId);
    if (Array.isArray(t.imageIds)) t.imageIds.forEach(push);
    push(t.firstFrameId);
    push(t.startImageId);
    push(t.endImageId);
    push(t.image3Id);
    push(t.image4Id);
    if (Array.isArray(t.assets)) t.assets.forEach(a => { if (a) { push(a.imageId); push(a.id); } });
    return out;
  };
  const resolveThumbFallbackUrl = t => {
    const u = String(t?.thumbUrl || t?.imageUrl || (isMusesImageTask(t) ? (t?.outputUrl || t?.cloudVideoUrl || '') : '')).trim();
    return (/^https?:\/\//i.test(u) || /^data:image\//i.test(u)) ? u : '';
  };
  function makeThumbPlaceholder(title = '') {
    const ph = el('span', 'thumb-ph');
    ph.setAttribute('aria-hidden', 'true');
    if (title) ph.title = title;
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const rect = document.createElementNS(NS, 'rect');
    rect.setAttribute('x', '2');
    rect.setAttribute('y', '4');
    rect.setAttribute('width', '20');
    rect.setAttribute('height', '16');
    rect.setAttribute('rx', '2.5');
    const play = document.createElementNS(NS, 'polygon');
    play.setAttribute('points', '10,8.5 16,12 10,15.5');
    play.setAttribute('fill', 'currentColor');
    play.setAttribute('stroke', 'none');
    svg.append(rect, play);
    ph.append(svg);
    return ph;
  }
  function replaceThumbWithPlaceholder(im) {
    if (!im || !im.parentNode) return;
    if (thumbObserver) thumbObserver.unobserve(im);
    const ph = makeThumbPlaceholder(im.title || '');
    im.parentNode.replaceChild(ph, im);
  }
  async function loadThumbInto(im, ids, fallbackUrl = '') {
    for (const imgId of ids) {
      let u = '';
      try { u = await Tk.thumb(imgId); } catch (_) { u = ''; }
      if (u) {
        im.dataset.loaded = '1';
        im.dataset.activeImgId = imgId;
        im.onerror = () => {
          if (im.dataset.thumbRetried === '1') {
            replaceThumbWithPlaceholder(im);
            return;
          }
          im.dataset.thumbRetried = '1';
          delete im.dataset.loaded;
          Tk.evictThumbs?.([imgId]);
          loadThumbInto(im, ids, fallbackUrl);
        };
        im.src = u;
        return true;
      }
      Tk.evictThumbs?.([imgId]);
    }
    if (fallbackUrl) {
      im.dataset.loaded = '1';
      im.onerror = () => replaceThumbWithPlaceholder(im);
      im.src = fallbackUrl;
      return true;
    }
    replaceThumbWithPlaceholder(im);
    return false;
  }
  // Viewport-lazy thumbnail loader so 500+ off-screen rows do not decode images until scrolled near view.
  const thumbObserver = (typeof IntersectionObserver === 'function')
    ? new IntersectionObserver(entries => {
        for (const ent of entries) {
          if (!ent.isIntersecting) continue;
          const im = ent.target;
          thumbObserver.unobserve(im);
          if (!im.dataset.loaded) {
            const ids = (im.dataset.imgIds || '').split('\n').filter(Boolean);
            const fallbackUrl = im.dataset.fallbackUrl || '';
            if (ids.length || fallbackUrl) loadThumbInto(im, ids, fallbackUrl);
          }
        }
      }, { rootMargin: '320px 0px' })
    : null;
  function bindLazyThumb(im, ids, fallbackUrl = '') {
    const list = Array.isArray(ids) ? ids.filter(Boolean) : (ids ? [ids] : []);
    if (!list.length && !fallbackUrl) return;
    im.decoding = 'async';
    if (thumbObserver) {
      im.dataset.imgIds = list.join('\n');
      im.dataset.fallbackUrl = fallbackUrl;
      thumbObserver.observe(im);
    } else {
      loadThumbInto(im, list, fallbackUrl);
    }
  }
  const fmtElapsed = ms => {
    const sec = Math.max(0, Math.floor(ms / 1000)), m = Math.floor(sec / 60), s = sec % 60;
    return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };
  const pad2 = n => String(n).padStart(2, '0');
  const fmtTaskDateTime = ts => {
    const d = new Date(Number(ts));
    if (!Number.isFinite(d.getTime())) return '';
    return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  };
  const fmtTaskDateTimeFull = ts => {
    const d = new Date(Number(ts));
    if (!Number.isFinite(d.getTime())) return '';
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  };
  // 任务名称：列表里只显示名称，不显示生成词（生成词在预览的「生成参数」里看）
  const nameOf = t => String(t.productName || Tk.stem(t.imageName) || '').trim() || '未命名任务';
  const genMs = t => t.genMs || (t.doneAt && t.startedAt ? t.doneAt - t.startedAt : 0);
  const startOf = t => t.startedAt || t.attemptedAt || t.createdAt || 0;
  const totalTookMs = t => {
    const g = genMs(t);
    if (g > 0) return g;
    if (DONE(t)) {
      const end = Number(t.doneAt || t.completedAt || 0);
      const st = Number(startOf(t) || 0);
      if (end > 0 && st > 0 && end >= st) return end - st;
    }
    return 0;
  };
  const updateLiveTimers = () => {
    if (document.hidden || Tk.tab !== 'queue') return;
    const now = Date.now();
    for (const node of document.querySelectorAll('#queue .t-elapsed[data-start]')) {
      const st = Number(node.dataset.start);
      if (st > 0) node.textContent = ' · 已用 ' + fmtElapsed(now - st);
    }
    for (const node of document.querySelectorAll('#queue .t-live[data-start]')) {
      const st = Number(node.dataset.start);
      if (st > 0) node.textContent = `${node.dataset.label} ${fmtElapsed(now - st)}`;
    }
  };
  let liveTimerId = null;
  const syncLiveTimer = () => {
    if (document.hidden) {
      if (liveTimerId != null) { clearInterval(liveTimerId); liveTimerId = null; }
    } else if (liveTimerId == null) {
      liveTimerId = setInterval(updateLiveTimers, 1000);
      if (Tk.tab === 'queue') updateLiveTimers();
    }
  };
  syncLiveTimer();
  document.addEventListener('visibilitychange', syncLiveTimer);
  window.addEventListener('pagehide', () => {
    if (liveTimerId != null) { clearInterval(liveTimerId); liveTimerId = null; }
  });
  const isSafeHttpUrl = u => /^https?:\/\//i.test(String(u || '').trim());
  async function preview(t) {
    const savedPath = String(t.file || t.filePath || '').trim();
    let trustedDownloadId = null;
    if (t.downloadId != null) {
      const [d] = await browser.downloads.search({ id: t.downloadId }).catch(() => []);
      if (d?.filename && d.exists !== false && Tk.downloadMatchesTaskFile(d.filename, savedPath)) {
        trustedDownloadId = t.downloadId;
        try { await browser.downloads.open(t.downloadId); return; } catch (_) {}
      }
    }
    if (!savedPath) {
      const extUrl = isMusesImageTask(t)
        ? (t.imageUrl || t.outputUrl || t.cloudVideoUrl || t.driveViewUrl)
        : (t.cloudVideoUrl || t.driveViewUrl);
      if (extUrl && isSafeHttpUrl(extUrl)) { await browser.tabs.create({ url: extUrl, active: true }); return; }
      if (t.outputUrl || t.imageUrl || t.platform !== 'runninghub') { Tk.preview(t); return; }
      throw Error('这条任务还没有下载的文件');
    }
    const id = dlIds.get(t.id);
    if (id != null) {
      if (id === t.downloadId && trustedDownloadId == null) {
        dlIds.delete(t.id);
      } else if (id !== t.downloadId) {
        const [d] = await browser.downloads.search({ id }).catch(() => []);
        if (d?.filename && d.exists !== false && Tk.downloadMatchesTaskFile(d.filename, savedPath)) {
          try { await browser.downloads.open(id); return; } catch (_) { /* below: show it in its folder */ }
        } else {
          dlIds.delete(t.id);
        }
      }
    }
    const d = await findDownload(t);
    if (d) {
      dlIds.set(t.id, d.id);
      try { await browser.downloads.open(d.id); return; } catch (_) {}
      await browser.downloads.show(d.id); toast('已在文件夹中选中这个视频，双击即可播放'); return;
    }
    Tk.preview(t);
  }
  // 位置：在资源管理器里打开视频所在文件夹，并选中这个文件。
  // 先交给浏览器自带的本机服务按路径找（和预览同一套查找：换过电脑、下载记录被清掉也能找到），找不到再用火狐下载记录。
  async function reveal(t) {
    const savedPath = String(t.file || t.filePath || '').trim();
    let path = '';
    let trustedDownloadId = null;
    if (t.downloadId != null) {
      const [d] = await browser.downloads.search({ id: t.downloadId }).catch(() => []);
      if (d && d.filename && d.exists !== false && Tk.downloadMatchesTaskFile(d.filename, savedPath)) {
        path = d.filename;
        trustedDownloadId = t.downloadId;
      }
    }
    if (!path) path = savedPath;
    if (path) {
      try {
        const helperBase = globalThis.BAM_HELPER_ORIGIN || 'http://127.0.0.1:19773';
        const extOrig = (typeof browser !== 'undefined' && browser.runtime?.getURL ? browser.runtime.getURL('') : location.origin).replace(/\/+$/, '');
        const r = await fetch(helperBase + '/reveal?path=' + encodeURIComponent(path) + '&ext=' + encodeURIComponent(extOrig), {
          method: 'POST',
          headers: { 'X-BAM-Local': '1' }
        });
        if (r.ok) return;
      } catch (_) { /* 本机服务没开（旧配置需要重启浏览器）：用下载记录 */ }
    }
    let id = trustedDownloadId;
    if (id == null) {
      const cachedId = dlIds.get(t.id);
      if (cachedId != null) {
        if (t.downloadId != null && cachedId === t.downloadId) {
          dlIds.delete(t.id);
        } else {
          const [d] = await browser.downloads.search({ id: cachedId }).catch(() => []);
          if (d?.filename && d.exists !== false && Tk.downloadMatchesTaskFile(d.filename, savedPath)) {
            id = cachedId;
          } else {
            dlIds.delete(t.id);
          }
        }
      }
    }
    if (id != null) { try { await browser.downloads.show(id); return; } catch (_) {} }
    const d = await findDownload(t);
    if (!d) {
      if (browser.downloads.showDefaultFolder) { await browser.downloads.showDefaultFolder(); return; }
      throw Error('找不到这个视频文件（可能已被移动或删除）');
    }
    dlIds.set(t.id, d.id); await browser.downloads.show(d.id);
  }
  const revealTip = '在资源管理器中打开视频所在的文件夹';
  const isPolicyBlocked = t => Boolean(
    t
    && FAILED(t)
    && (t.policy || t.policyBlocked || t.errorCategory === 'policy_violation' || t.errorClass === 'policy')
  );
  const hasTaskRefImages = t => Boolean(
    t
    && (resolveThumbIds(t).length > 0
      || (Array.isArray(t.images) && t.images.length > 0)
      || (Array.isArray(t.refImages) && t.refImages.length > 0)
      || t.firstFrame
      || t.lastFrame)
  );
  const canDropImagesRetry = t => Boolean(
    isPolicyBlocked(t)
    && hasTaskRefImages(t)
    && platOf(t) !== 'heygen'
    && platOf(t) !== 'colab'
  );
  function populateStateCell(tdS, t) {
    tdS.replaceChildren();
    const stText = STATUS_ZH[t.status] || X.status[t.status] || t.status;
    tdS.append(el('span', 'status ' + t.status, stText));
    if (isPolicyBlocked(t)) {
      const pBadge = el('span', 'btag policy-badge', '🛡️ ' + (t.policyBadge || '内容审核拦截') + ' · 未伤账号');
      pBadge.title = t.remediationHint || t.error || '内容触发平台安全审核，账号本身完全健康未受惩罚';
      pBadge.style.marginLeft = '6px';
      tdS.append(pBadge);
    }
    if (t.platform === 'colab') {
      if (t.stageAt > 0 && t.stageName && !['done', 'failed'].includes(t.status)) {
        const live = el('span', 'small t-live', `${t.stageName} ${fmtElapsed(Date.now() - t.stageAt)}`); live.dataset.start = String(t.stageAt); live.dataset.label = t.stageName; tdS.append(live);
      }
      const steps = colabSteps(t); if (steps) tdS.append(el('span', 'muted small t-steps', ' · ' + steps));
    }
    if (RUNNING(t) && startOf(t) > 0 && t.platform !== 'colab') {
      const elp = el('span', 'muted small t-elapsed', ' · 已用 ' + fmtElapsed(Date.now() - startOf(t)));
      elp.dataset.start = String(startOf(t));
      tdS.append(elp);
    }
    const took = totalTookMs(t);
    if (DONE(t) && took > 0) {
      tdS.append(el('span', 'muted small t-took', ' · 总耗时 ' + fmtElapsed(took)));
    }
    const ts = Number(t.doneAt || t.completedAt || t.createdAt || 0);
    if (ts > 0) {
      const dtEl = el('span', 'muted small t-datetime', ' · ' + fmtTaskDateTime(ts));
      dtEl.title = fmtTaskDateTimeFull(ts);
      tdS.append(dtEl);
    }
    const reason = reasonOf(t); if (reason) tdS.append(el('span', 'reason', ' · ' + reason));
    tdS.title = [
      isPolicyBlocked(t) ? (t.remediationHint || '内容触发平台安全审核，账号本身完全健康未受惩罚') : '',
      reason,
      t.assistantText ? `回执原文：${t.assistantText}` : '',
      t.platform === 'colab' ? colabSteps(t) : ''
    ].filter(Boolean).join('\n') || stText;
    const driveReady = !!(Tk.data.gdrive && (Tk.data.gdrive.configured || Tk.data.gdrive.localMirrorDir));
    const useDriveLabel = !!(driveReady || t.driveFileId);
    if (t.driveStatus === 'uploading' || t.driveStatus === 'pending') {
      tdS.append(el('span', 'muted small', useDriveLabel
        ? (t.driveStatus === 'uploading' ? ` · 传网盘 ${t.driveProgress || 0}%` : ' · 待传网盘')
        : (t.driveStatus === 'uploading' ? ` · 传云端 ${t.driveProgress || 0}%` : ' · 待传云端')));
    } else if (t.driveStatus === 'uploaded') {
      tdS.append(el('span', 'muted small', useDriveLabel
        ? (t.cloudOnly ? ' · 已云端直达（免存本机）' : ' · 已存网盘')
        : ' · 已同步云端'));
    } else if (t.driveStatus === 'failed') {
      const df = el('span', 'reason', (useDriveLabel ? ' · 网盘失败：' : ' · 云端失败：') + (t.driveError || '').slice(0, 48));
      df.title = t.driveError || '';
      tdS.append(df);
    }
  }
  const PLAT_BG_TYPE = {
    flow_paid: 'bam.flowPaid',
    vids: 'bam.vids',
    dreamina: 'bam.dreamina',
    muses_image: 'bam.musesImage',
    muses: 'bam.muses',
    heygen: 'bam.heygen',
    gpt: 'bam.gpt',
    nanobanana: 'bam.nbTasks',
    runninghub: 'bam.rhTasks',
    colab: 'bam.colab',
    higgsfield: 'bam.higgsfield'
  };
  async function platCall(t, op, payload = {}) {
    const p = platOf(t);
    const bgType = PLAT_BG_TYPE[p];
    if (bgType) {
      const r = await Tk.sendBg({ type: bgType, op, ...payload });
      if (r && r.ok === false) throw Error(r.error || X.noBackend);
      return r?.data !== undefined ? r.data : r;
    }
    return call(op, payload);
  }
  const EDITABLE_PLATFORMS = new Set([
    'flow', 'flow_paid', 'vids', 'dreamina',
    'gpt', 'nanobanana', 'muses', 'muses_image', 'runninghub', 'colab'
  ]);
  const EDITABLE_STATUSES = new Set(['queued', 'paused', 'failed', 'error', 'stopped', 'cancelled', 'canceled']);
  const isTaskEditable = t => Boolean(
    t
    && EDITABLE_PLATFORMS.has(platOf(t))
    && EDITABLE_STATUSES.has(t.status)
    && !/^(暂停中|删除中)/.test(t.stage || '')
  );
  function getTaskEditSpec(t) {
    const p = platOf(t);
    const s = t?.settings || {};
    const imgCount = resolveThumbIds(t).length;
    if (p === 'flow') {
      const flowMeta = window.BAMPlatforms?.flow;
      const rawModel = s.model || 'Omni 1.2 Flash';
      const model = flowMeta?.resolveModel ? (flowMeta.resolveModel(rawModel, { strict: true }) || rawModel) : rawModel;
      const footage = imgCount >= 3 ? '素材' : (s.footage || '帧');
      let durations = flowMeta?.optionsFor?.('duration', { model })
        || (model === 'Omni 1.1 Flash'
          ? ['4秒', '6秒', '8秒', '10秒']
          : (/^Veo/i.test(model) ? ['4秒', '6秒', '8秒'] : Array.from({ length: 13 }, (_, i) => `${i + 3}秒`)));
      if (/^Veo/i.test(model) && footage === '素材') durations = ['8秒'];
      return {
        platform: p,
        platLabel: platLabelOf(p),
        subLabel: `${model} · ${footage}`,
        durations,
        aspects: ['9:16', '16:9'],
        aspectLabels: { '9:16': '9:16 竖屏', '16:9': '16:9 横屏' },
        maxPromptLen: 20000,
        requirePrompt: true,
        curPrompt: String(t.prompt || ''),
        curDuration: String(s.duration || (t.durationSec ? `${t.durationSec}秒` : '8秒')),
        curAspect: String(s.aspect || t.aspect || '9:16')
      };
    }
    if (p === 'flow_paid') {
      const footage = imgCount >= 3 ? '素材' : (s.footage || '帧');
      const durations = footage === '素材' ? ['8秒'] : ['4秒', '6秒', '8秒'];
      return {
        platform: p,
        platLabel: platLabelOf(p),
        subLabel: `Veo 3.1 - Lite · ${footage}`,
        durations,
        aspects: ['9:16', '16:9'],
        aspectLabels: { '9:16': '9:16 竖屏', '16:9': '16:9 横屏' },
        maxPromptLen: 20000,
        requirePrompt: true,
        curPrompt: String(t.prompt || ''),
        curDuration: String(s.duration || '8秒'),
        curAspect: String(s.aspect || t.aspect || '9:16')
      };
    }
    if (p === 'vids') {
      const vidsMeta = window.BAMPlatforms?.vids;
      const durations = Array.isArray(vidsMeta?.durations) && vidsMeta.durations.length
        ? vidsMeta.durations
        : Array.from({ length: 13 }, (_, i) => `${i + 3}秒`);
      return {
        platform: p,
        platLabel: platLabelOf(p),
        subLabel: imgCount >= 1 ? '图生/素材模式' : '文生视频',
        durations,
        aspects: ['9:16', '16:9'],
        aspectLabels: { '9:16': '9:16 竖屏', '16:9': '16:9 横屏' },
        maxPromptLen: 20000,
        requirePrompt: true,
        curPrompt: String(t.prompt || ''),
        curDuration: String(s.duration || (t.durationSec ? `${t.durationSec}秒` : '8秒')),
        curAspect: String(s.aspect || t.aspect || '9:16')
      };
    }
    if (p === 'dreamina') {
      const dmMeta = window.BAMDreaminaMeta || window.BAMPlatforms?.dreamina?.meta;
      const modelId = t.model || dmMeta?.DEFAULT_MODEL || 'seedance_26_flash';
      const dmSpec = dmMeta?.getModelSpec
        ? dmMeta.getModelSpec(modelId)
        : (modelId === 'seedance_20_fast'
            ? { shortName: 'Seedance 2.0 Fast', minDuration: 4, maxDuration: 15, defaultDuration: 5, maxPromptLength: 5000, aspects: ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9'] }
            : { shortName: 'Seedance 2.6 Flash', minDuration: 4, maxDuration: 30, defaultDuration: 5, maxPromptLength: 15000, aspects: ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9'] });
      const minD = Number(dmSpec.minDuration || 4);
      const maxD = Number(dmSpec.maxDuration || 30);
      const durations = Array.from({ length: maxD - minD + 1 }, (_, i) => `${minD + i}秒`);
      const rawCurDur = t.durationSec ?? t.duration ?? s.duration ?? dmSpec.defaultDuration ?? 5;
      const curDurNum = parseInt(String(rawCurDur).replace(/[^\d]/g, ''), 10);
      const hasRefs = imgCount > 0 || (Array.isArray(t.videoIds) && t.videoIds.length > 0);
      const curPrompt = String(t.originalPrompt || t.prompt || '');
      return {
        platform: p,
        platLabel: platLabelOf(p),
        subLabel: dmSpec.shortName || dmModelLabel(modelId),
        durations,
        aspects: dmSpec.aspects || ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9'],
        aspectLabels: { '9:16': '9:16 竖屏', '16:9': '16:9 横屏', '1:1': '1:1 方形', '4:3': '4:3 横屏', '3:4': '3:4 竖屏', '21:9': '21:9 超宽' },
        maxPromptLen: Number(dmSpec.maxPromptLength || 5000),
        requirePrompt: !hasRefs || Boolean(curPrompt.trim()),
        curPrompt,
        curDuration: Number.isFinite(curDurNum) ? `${curDurNum}秒` : `${dmSpec.defaultDuration || 5}秒`,
        curAspect: String(t.aspect || s.aspect || '9:16')
      };
    }
    const subLabel = p === 'colab'
      ? (t.module === 'mv' ? 'MV 音频驱动' : t.module === 'inf' ? 'InfiniteTalk' : 'H3 多参考')
      : p === 'muses_image'
        ? (t.mode === 'image_edit' ? '图生图' : '文生图')
        : String(t.model || (imgCount > 0 ? '图生模式' : '纯文生模式'));
    return {
      platform: p,
      platLabel: platLabelOf(p),
      subLabel,
      durations: [],
      aspects: [],
      aspectLabels: {},
      maxPromptLen: 20000,
      requirePrompt: true,
      curPrompt: String(t.originalPrompt || t.prompt || ''),
      curDuration: '',
      curAspect: ''
    };
  }
  function openEditTaskModal(t) {
    if (!isTaskEditable(t)) {
      toast('当前状态或平台暂不支持编辑', true);
      return;
    }
    const spec = getTaskEditSpec(t);
    const hasDurations = Array.isArray(spec.durations) && spec.durations.length > 0;
    const hasAspects = Array.isArray(spec.aspects) && spec.aspects.length > 0;
    const mask = el('div', 'ask-mask');
    const box = el('div', 'ask-box');
    box.style.maxWidth = '540px';
    const title = el('h2', '', `${isPolicyBlocked(t) ? '改词重投' : '编辑任务'} · ${nameOf(t)}`);
    const meta = el('p', 'small muted', `${spec.platLabel}${spec.subLabel ? ' · ' + spec.subLabel : ''} · ${STATUS_ZH[t.status] || t.status}`);
    const policyHintEl = (isPolicyBlocked(t) && t.remediationHint)
      ? el('p', 'small muted', `🛡️ ${t.remediationHint}`)
      : null;

    const promptField = el('label', 'field');
    const promptHead = el('span');
    promptHead.style.display = 'flex';
    promptHead.style.justifyContent = 'space-between';
    promptHead.style.alignItems = 'center';
    const promptLbl = el('span', '', '提示词');
    const countLbl = el('span', 'muted');
    promptHead.append(promptLbl, countLbl);
    const ta = el('textarea');
    ta.rows = 5;
    ta.style.minHeight = '108px';
    ta.value = spec.curPrompt;
    ta.placeholder = spec.requirePrompt ? '请输入提示词' : '请输入提示词（当前任务带参考素材）';
    promptField.append(promptHead, ta);

    const paramRow = el('div');
    paramRow.style.display = 'grid';
    paramRow.style.gridTemplateColumns = `repeat(${hasDurations && hasAspects ? 2 : 1}, minmax(0, 1fr))`;
    paramRow.style.gap = '10px';
    paramRow.style.marginBottom = '12px';

    let durSel = null;
    if (hasDurations) {
      const durField = el('label', 'field');
      durField.style.marginBottom = '0';
      durField.append(el('span', '', '视频时长'));
      durSel = el('select');
      const durList = spec.durations.includes(spec.curDuration)
        ? spec.durations
        : [spec.curDuration, ...spec.durations];
      for (const d of durList) {
        const opt = el('option', '', spec.durations.includes(d) ? d : `${d}（超出当前允许范围）`);
        opt.value = d;
        durSel.append(opt);
      }
      durSel.value = spec.curDuration;
      durField.append(durSel);
      paramRow.append(durField);
    }

    let aspectSel = null;
    if (hasAspects) {
      const aspectField = el('label', 'field');
      aspectField.style.marginBottom = '0';
      aspectField.append(el('span', '', '画面比例'));
      aspectSel = el('select');
      const aspectList = spec.aspects.includes(spec.curAspect)
        ? spec.aspects
        : [spec.curAspect, ...spec.aspects];
      for (const a of aspectList) {
        const lbl = spec.aspectLabels?.[a] || (spec.aspects.includes(a) ? a : `${a}（不支持）`);
        const opt = el('option', '', lbl);
        opt.value = a;
        aspectSel.append(opt);
      }
      aspectSel.value = spec.curAspect;
      aspectField.append(aspectSel);
      paramRow.append(aspectField);
    }

    const errBox = el('p', 'small');
    errBox.style.color = 'var(--bad)';
    errBox.style.margin = '0 0 10px';
    errBox.hidden = true;
    const setErr = msg => {
      errBox.textContent = msg || '';
      errBox.hidden = !msg;
    };

    const syncCount = () => {
      const len = ta.value.trim().length;
      countLbl.textContent = `${len} / ${spec.maxPromptLen}`;
      countLbl.style.color = len > spec.maxPromptLen ? 'var(--bad)' : '';
    };
    syncCount();
    ta.addEventListener('input', () => { syncCount(); setErr(''); });
    durSel?.addEventListener('change', () => setErr(''));
    aspectSel?.addEventListener('change', () => setErr(''));

    const row = el('div', 'ask-row');
    let closed = false;
    let busy = false;
    const close = () => {
      if (closed) return;
      closed = true;
      Tk.closePopovers?.();
      document.removeEventListener('keydown', onKey, true);
      mask.remove();
    };
    const onKey = e => {
      if (e.isComposing || e.keyCode === 229) return;
      const masks = document.querySelectorAll('.ask-mask');
      if (masks.length && masks[masks.length - 1] !== mask) return;
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };

    const cancelBtn = Tk.btn('取消', () => { if (!busy) close(); });
    const saveBtn = Tk.btn('保存', () => submit(false));
    const requeueBtn = Tk.btn('保存并重新排队', () => submit(true), 'primary');

    async function submit(requeue) {
      if (busy) return;
      setErr('');
      const promptVal = ta.value.trim();
      if (spec.requirePrompt && !promptVal) {
        const msg = '提示词不能为空';
        setErr(msg);
        toast(msg, true);
        ta.focus();
        return;
      }
      if (promptVal.length > spec.maxPromptLen) {
        const msg = `提示词长度超出上限：最多 ${spec.maxPromptLen} 字符（当前 ${promptVal.length} 字符），请精简后再保存`;
        setErr(msg);
        toast(msg, true);
        ta.focus();
        return;
      }
      const payload = {
        id: t.id,
        prompt: promptVal,
        requeue: !!requeue
      };
      if (hasDurations && durSel) {
        const durVal = durSel.value;
        if (!spec.durations.includes(durVal)) {
          const msg = `${spec.platLabel} 当前仅支持时长：${spec.durations.join('、')}（不支持 ${durVal}）`;
          setErr(msg);
          toast(msg, true);
          return;
        }
        payload.duration = spec.platform === 'dreamina' ? parseInt(durVal, 10) : durVal;
        if (spec.platform === 'dreamina') {
          payload.durationSec = parseInt(durVal, 10);
        }
      }
      if (hasAspects && aspectSel) {
        const aspectVal = aspectSel.value;
        if (!spec.aspects.includes(aspectVal)) {
          const msg = `${spec.platLabel} 不支持画面比例 ${aspectVal}（可选：${spec.aspects.join('、')}）`;
          setErr(msg);
          toast(msg, true);
          return;
        }
        payload.aspect = aspectVal;
      }
      busy = true;
      cancelBtn.disabled = true;
      saveBtn.disabled = true;
      requeueBtn.disabled = true;
      try {
        if (spec.platform === 'colab') {
          await platCall(t, 'setPrompt', { id: t.id, prompt: promptVal, retry: !!requeue });
        } else {
          try {
            await platCall(t, 'updateTask', payload);
          } catch (err) {
            if (/未知|unknown|unsupported|不支持/i.test(String(err?.message || ''))) {
              await platCall(t, 'setPrompt', { id: t.id, prompt: promptVal, retry: !!requeue, requeue: !!requeue });
            } else {
              throw err;
            }
          }
        }
        close();
        toast(requeue ? '已保存并重新排队' : '已保存修改');
        await Tk.refresh();
      } catch (err) {
        const msg = err?.message || String(err || '保存失败');
        setErr(msg);
        toast(msg, true);
        busy = false;
        cancelBtn.disabled = false;
        saveBtn.disabled = false;
        requeueBtn.disabled = false;
      }
    }

    row.append(cancelBtn, saveBtn, requeueBtn);
    box.append(title, meta);
    if (policyHintEl) box.append(policyHintEl);
    box.append(promptField);
    if (hasDurations || hasAspects) box.append(paramRow);
    box.append(errBox, row);
    mask.append(box);
    mask.addEventListener('click', e => { if (e.target === mask && !busy) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.append(mask);
    ta.focus();
  }
  function openTaskPreview(t) {
    const p = platOf(t);
    const thumbIds = resolveThumbIds(t);
    const normTask = {
      ...t,
      platform: p,
      imageId: thumbIds[0] || t.imageId || '',
      ...(thumbIds.length ? { imageIds: thumbIds } : {}),
      ...(p === 'muses_image' ? { imageUrl: t.imageUrl || t.outputUrl || t.cloudVideoUrl || '' } : {})
    };
    if (typeof Tk.preview === 'function') {
      Tk.preview(normTask);
      return;
    }
    preview(normTask).catch(e => toast(e?.message || '预览失败', true));
  }
  const canViewTask = t => {
    const p = platOf(t);
    if (p === 'colab') return true;
    return !!(t.accountId || t.account || isSafeHttpUrl(t.driveViewUrl || t.cloudVideoUrl || t.videoUrl || t.imageUrl || t.outputUrl));
  };
  async function viewTask(t) {
    const p = platOf(t), acct = t.accountId || t.account;
    if (!acct && p !== 'colab') {
      const url = t.driveViewUrl || t.cloudVideoUrl || t.videoUrl || t.imageUrl || t.outputUrl;
      if (isSafeHttpUrl(url)) return browser.tabs.create({ url, active: true });
    }
    if (p === 'flow_paid') return platCall(t, 'open', { id: acct, taskId: t.id });
    if (p === 'vids') return platCall(t, 'show', { id: t.id, account: acct });
    if (p === 'heygen') {
      const r = await Tk.sendBg({ type: 'bam.heygen', op: 'openAccount', id: acct, accountId: acct });
      if (r && r.ok === false) throw Error(r.error || X.noBackend);
      return r;
    }
    if (p === 'muses' || p === 'muses_image') {
      const r = await Tk.sendBg({ type: 'bam.muses', op: 'openAccount', id: acct, accountId: acct });
      if (r && r.ok === false) throw Error(r.error || X.noBackend);
      return r;
    }
    if (p === 'gpt') return Tk.engine('gpt', { op: 'show', id: acct });
    if (p === 'dreamina' || p === 'dola') return call('show', { id: t.id, account: acct });
    if (p === 'flow') return call('show', { id: acct, taskId: t.id });
    return call('show', { id: t.id });
  }
  async function redoTask(t) {
    const p = platOf(t);
    if (p === 'vids' && Tk.vidsRedo) return Tk.vidsRedo(t);
    if (p === 'runninghub' && Tk.rhRedo) return Tk.rhRedo(t);
    if (p === 'muses' && Tk.musesRedo) return Tk.musesRedo(t);
    if (p === 'muses_image' && Tk.musesImageRedo) return Tk.musesImageRedo(t);
    if (p === 'heygen' && Tk.heygenRedo) return Tk.heygenRedo(t);
    if (p === 'dreamina' && Tk.redoDmTask) { Tk.showDreaminaCreate?.(); return Tk.redoDmTask(t); }
    if (p === 'colab' && Tk.colabRedo) return Tk.colabRedo(t);
    if (p === 'dola' && Tk.dolaRedo) return Tk.dolaRedo(t);
    if (p === 'gpt' && Tk.gptRedo) return Tk.gptRedo(t);
    if (p === 'higgsfield' && Tk.hfRedo) return Tk.hfRedo(t);
    if (p === 'nanobanana' && Tk.nbRedo) return Tk.nbRedo(t);
    return Tk.redoFrom(t);
  }
  async function pauseOrStopTask(t) {
    const p = platOf(t), id = t.id;
    if (t.status === 'queued') {
      if (p === 'dola' || p === 'muses' || p === 'muses_image' || p === 'heygen') {
        await platCall(t, 'cancel', { id });
        toast('已暂停');
      } else {
        const r = await platCall(t, 'pause', { id });
        toast(r === 'pending' ? '准备完成后会停下，不会提交' : '已暂停');
      }
      return;
    }
    if (p === 'flow' || p === 'flow_paid' || p === 'vids' || p === 'gpt') {
      const r = await platCall(t, 'pause', { id });
      toast(r === 'stopping' ? '正在停止；已提交的视频留在原项目里，点「继续」去找，不会重复扣点' : '已暂停');
      return;
    }
    await platCall(t, 'cancel', { id });
    toast('已暂停');
  }
  async function resumeTask(t) {
    await platCall(t, 'unpause', { id: t.id });
    toast('已继续');
  }
  async function retrySingleTask(t) {
    const p = platOf(t), id = t.id;
    if (CRASH_UNCERTAIN(t)) {
      if (!(await Tk.ask('该任务在程序中断前可能已经点击提交生成；请确认原平台未重复扣点后再重新排队提交？', '确认重试', true))) return;
      await platCall(t, 'retry', { id, force: true });
      return;
    }
    if (p === 'runninghub' && (t.uncertain || (!t.taskId && t.attemptedAt))) {
      if (!(await Tk.ask('请确认已在原账号网页核对过该任务未在生成中；确认重新排队提交吗？', '确认重提', true))) return;
      await platCall(t, 'retry', { id, force: true });
      return;
    }
    if (p === 'dola') {
      await platCall(t, 'retry', { id, force: false });
      return;
    }
    if (p === 'flow') {
      if (t.clicked && !(await Tk.ask(X.confirmRetryClicked))) return;
      await platCall(t, 'retry', { id, force: !!t.clicked });
      return;
    }
    await platCall(t, 'retry', { id });
  }
  async function removeSingleTask(t, e, confirmIdleRemove) {
    const p = platOf(t), id = t.id;
    if (RUNNING(t)) {
      const msg = p === 'flow' && t.clicked
        ? '删除这条正在生成的任务？\n已经提交的点数不会退回，视频会留在 Flow 原项目里。'
        : '停止并删除这条正在进行的任务？';
      if (!(await Tk.ask(msg, '删除', true))) return;
      const r = await stopAndRemove(t);
      toast(r === 'removing' ? '正在停止并删除…' : '已删除');
      return;
    }
    if (t.uncertain) {
      if (!(e && e.shiftKey) && !(await Tk.ask('该任务提交结果待核对，确认强制删除追踪记录吗？', '强制删除', true))) return;
    } else if (!(await confirmIdleRemove(e))) {
      return;
    }
    await platCall(t, 'remove', { id, force: !!t.uncertain });
  }
  function taskRow(t) {
    const driveReady = !!(Tk.data.gdrive && (Tk.data.gdrive.configured || Tk.data.gdrive.localMirrorDir));
    const stopStageFlag = /^(暂停中|删除中)/.test(t.stage || '') ? (t.stage || '').slice(0, 3) : '';
    const thumbIds = resolveThumbIds(t);
    const thumbFallback = resolveThumbFallbackUrl(t);
    const structSig = [
      platOf(t), t.status, stopStageFlag, t.uncertain ? 1 : 0, t.clicked ? 1 : 0,
      t.file, t.filePath, t.downloadId ?? '', t.videoUrl, t.imageUrl || '', t.outputUrl, t.batchName, t.imageName,
      !!t.conversationId, !!t.taskId, !!t.attemptedAt, !!t.mediaId, (t.genIds || []).length,
      /^生成失败/.test(t.error || '') ? 1 : 0, t.driveStatus || '', t.driveFileId || '',
      t.driveViewUrl || '', t.cloudVideoUrl || '', !!t.cloudOnly, driveReady ? 1 : 0,
      t.productId || '', t.segNo || 0, t.imageNo || 0, t.copy || 0, t.version || 0,
      nameOf(t), thumbIds.join(','), thumbFallback, t.accountId || t.account || '', !!t.assistantText, t.errorCode || '',
      t.unlimited === false ? 0 : 1, t.model || '', !!(t.prompt || t.optimizedPrompt),
      t.prompt || '', t.originalPrompt || '', t.promptEdited || 0,
      t.aspect || t.settings?.aspect || '', t.duration || t.durationSec || t.settings?.duration || '',
      isPolicyBlocked(t) ? 1 : 0, t.policyBadge || '', hasTaskRefImages(t) ? 1 : 0
    ].join('|');
    const sig = structSig + '||' + [t.stageAt, t.stageName, JSON.stringify(t.times || ''), t.stage, t.lastLog, t.accountName, t.error, t.assistantText, t.startedAt, t.doneAt, t.completedAt, t.createdAt, t.updatedAt, totalTookMs(t), t.driveProgress, t.driveError, t.remediationHint || ''].join('|');
    const hit = rowCache.get(t.id);
    if (hit && hit.sig === sig) {
      if (hit.img && hit.img.isConnected && !hit.img.getAttribute('src') && (thumbIds.length || thumbFallback)) {
        delete hit.img.dataset.loaded;
        bindLazyThumb(hit.img, thumbIds, thumbFallback);
      }
      return hit.el;
    }
    if (hit && hit.structSig === structSig && hit.tdAcct && hit.tdS) {
      hit.sig = sig;
      hit.tdAcct.textContent = t.accountName || '—';
      hit.tdAcct.title = t.accountName || '';
      populateStateCell(hit.tdS, t);
      if (hit.img && hit.img.isConnected && !hit.img.getAttribute('src') && (thumbIds.length || thumbFallback)) {
        delete hit.img.dataset.loaded;
        bindLazyThumb(hit.img, thumbIds, thumbFallback);
      }
      return hit.el;
    }
    dlIds.delete(t.id);
    if (hit && hit.img && thumbObserver) thumbObserver.unobserve(hit.img);
    const tr = el('tr');
    const segText = isMusesImageTask(t)
      ? `${t.mode === 'image_edit' ? '图生图' : '文生图'}·${t.aspect || '9:16'}`
      : (isHeyGenTask(t)
          ? `${t.audioDurationSec ? Math.round(t.audioDurationSec) + 's·' : ''}${t.aspect || '9:16'}`
          : (isMusesTask(t)
              ? `${t.durationSec || t.duration || 10}s·${t.aspect || '9:16'}`
              : (isFlowPaidTask(t)
                  ? `片段${t.segNo || t.segIndex || 1}`
                  : (t.productId ? X.segLabel(t.segNo || t.segIndex || 1, t.copy, t.version) : X.legacyLabel(t.imageNo || 1, t.copy, t.version)))));
    tr.append(el('td', 'tseg', segText));
    const tdImg = el('td', 'thumb');
    let im = null;
    if (thumbIds.length || thumbFallback) {
      im = el('img');
      im.alt = t.imageName || '';
      im.title = t.imageName || '';
      bindLazyThumb(im, thumbIds, thumbFallback);
      tdImg.append(im);
    } else {
      tdImg.append(makeThumbPlaceholder(t.imageName || ''));
    }
    tr.append(tdImg);
    const name = nameOf(t);
    const tdP = el('td', 'tname');
    const tnameWrap = el('div', 'tname-wrap');
    const tnameText = el('span', 'tname-text', name);
    tnameText.title = name;
    tnameWrap.append(tnameText);
    tdP.append(tnameWrap);
    tr.append(tdP);
    const tdAcct = el('td', 'tacct', t.accountName || '—'); tdAcct.title = t.accountName || ''; tr.append(tdAcct);
    const tdS = el('td', 'tstate');
    populateStateCell(tdS, t);
    tr.append(tdS);
    const ops = el('td', 'tops'), id = t.id;
    const act = (label, fn, cls = 'link', tip = '') => { const b = Tk.btn(label, async e => { b.disabled = true; try { await fn(e); await Tk.refresh(); } catch (err) { toast(err.message, true); } finally { b.disabled = false; } }, cls, tip); ops.append(b); };
    const confirmIdleRemove = async e => {
      if (e && e.shiftKey) return true;
      return Tk.ask(`确定删除任务「${name}」吗？（不会删除已下载到电脑的本地文件）`, '删除', true);
    };
    const idleRemoveTip = '删除记录（按住 Shift 点击可免确认直接删除）';
    const addCopyPromptOp = () => {
      const live = byId(id) || t;
      const optP = String(live.optimizedPrompt || t.optimizedPrompt || '').trim();
      const rawP = String(live.prompt || t.prompt || '').trim();
      const primary = optP || rawP;
      if (!primary) return;
      const previewTip = primary.replace(/\s+/g, ' ').slice(0, 120);
      const tip = optP && rawP && optP !== rawP
        ? `复制生成词（Shift+点击复制原始词）：${previewTip}`
        : `复制生成词：${previewTip}`;
      const makeCopySvg = () => {
        const NS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(NS, 'svg');
        svg.setAttribute('width', '14');
        svg.setAttribute('height', '14');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '2');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        svg.setAttribute('aria-hidden', 'true');
        const rect = document.createElementNS(NS, 'rect');
        rect.setAttribute('x', '9');
        rect.setAttribute('y', '9');
        rect.setAttribute('width', '13');
        rect.setAttribute('height', '13');
        rect.setAttribute('rx', '2');
        rect.setAttribute('ry', '2');
        const path = document.createElementNS(NS, 'path');
        path.setAttribute('d', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1');
        svg.append(rect, path);
        return svg;
      };
      const iconSvg = makeCopySvg();
      const b = Tk.btn('', async e => {
        const cur = byId(id) || t;
        const cOpt = String(cur.optimizedPrompt || '').trim();
        const cRaw = String(cur.prompt || '').trim();
        const text = (e && e.shiftKey && cRaw) ? cRaw : (cOpt || cRaw);
        if (!text) return;
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text);
          } else {
            const ta = el('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.append(ta);
            ta.select();
            try { document.execCommand('copy'); } finally { ta.remove(); }
          }
          b.classList.add('copied');
          b.textContent = '✓';
          setTimeout(() => {
            b.classList.remove('copied');
            b.textContent = '';
            b.append(iconSvg);
          }, 1400);
          toast(e && e.shiftKey && cOpt && cRaw && cOpt !== cRaw ? '已复制原始生成词' : '已复制生成词');
        } catch (err) {
          toast(err?.message || '复制失败', true);
        }
      }, 'link copy-prompt', tip);
      b.append(iconSvg);
      b.setAttribute('aria-label', '复制生成词');
      if (!tnameWrap.querySelector('.copy-prompt')) tnameWrap.append(b);
    };
    if (t.file) lookAhead(t);
    addCopyPromptOp();
    ops.append(Tk.btn(X.preview, () => { openTaskPreview(byId(id) || t); }, 'link', '预览任务详情与结果'));
    if (PAUSED(t)) {
      act('继续', () => resumeTask(byId(id) || t), 'link', '恢复排队执行');
    } else if (t.status === 'queued') {
      act('暂停', () => pauseOrStopTask(byId(id) || t), 'link', '暂停排队中的任务');
    } else if (RUNNING(t)) {
      if (canViewTask(t)) act('网页', () => viewTask(byId(id) || t), 'link', '打开该账号的平台网页');
      if (!/^(暂停中|删除中)/.test(t.stage || '')) act('暂停', () => pauseOrStopTask(byId(id) || t), 'link', '暂停或停止正在进行的任务');
    } else if (DONE(t)) {
      if (canViewTask(t)) act('网页', () => viewTask(byId(id) || t), 'link', '打开该账号的平台网页');
      act('重做', () => redoTask(byId(id) || t), 'link', '载入这条任务的素材和参数重新生成');
    } else if (FAILED(t) || CANCELLED(t) || CRASH_UNCERTAIN(t)) {
      if (canViewTask(t)) act('网页', () => viewTask(byId(id) || t), 'link', '打开该账号的平台网页');
      const curErr = `${t.errorCode || ''} ${t.error || ''}`;
      const isDlFail = /download_failed|download_timeout|视频下载中断|下载超时|NETWORK_FAILED/i.test(curErr);
      const canRedl = (isMusesTask(t) && isSafeHttpUrl(t.videoUrl || t.cloudVideoUrl))
        || (isHeyGenTask(t) && isSafeHttpUrl(t.videoUrl || t.cloudVideoUrl))
        || (isMusesImageTask(t) && isSafeHttpUrl(t.imageUrl || t.outputUrl || t.cloudVideoUrl))
        || (platOf(t) === 'flow' && !!(t.mediaId || (Array.isArray(t.mediaIds) && t.mediaIds.length)))
        || (isDlFail && isSafeHttpUrl(t.videoUrl || t.cloudVideoUrl || t.imageUrl || t.outputUrl));
      if (canRedl) {
        act('重新下载', async () => {
          try {
            await platCall(byId(id) || t, 'redownload', { id });
            toast('已开始重新下载成片（不重新生成）');
            await Tk.refresh();
          } catch (e) {
            toast(e?.message || String(e), true);
          }
        }, 'link', '直接重新下载已生成的视频，不重新生成、不扣额度');
      }
      if (CRASH_UNCERTAIN(t)) {
        act('确认重试', () => retrySingleTask(byId(id) || t), 'link', '程序意外中断前可能已提交生成，请核对后确认重试');
      } else {
        act(X.retry, () => retrySingleTask(byId(id) || t), 'link', '重新加入队列重试');
      }
    }
    if (isTaskEditable(t)) {
      act(isPolicyBlocked(t) ? '改词重投' : '编辑', () => openEditTaskModal(byId(id) || t), 'link', isPolicyBlocked(t) ? '修改提示词并重新排队（内容审核拦截建议改词）' : '编辑提示词、时长与画幅');
    }
    if (canDropImagesRetry(t)) {
      act('去图重投', async () => {
        const cur = byId(id) || t;
        try {
          await platCall(cur, 'dropImagesAndRetry', { id });
        } catch (err) {
          if (/未知|unknown|unsupported|不支持/i.test(String(err?.message || ''))) {
            await platCall(cur, 'updateTask', { id, dropImages: true, requeue: true });
          } else {
            throw err;
          }
        }
        toast('已剥离参考图并转为纯文生重新排队');
        await Tk.refresh();
      }, 'link', '剥离参考图并转为纯文生重新排队');
    }
    if (!/^删除中/.test(t.stage || '')) {
      act(X.remove, e => removeSingleTask(byId(id) || t, e, confirmIdleRemove), 'link danger', RUNNING(t) ? '停止并删除这条任务' : idleRemoveTip);
    }
    tr.append(ops);
    rowCache.set(t.id, { sig, structSig, el: tr, img: im, tdAcct, tdS });
    return tr;
  }

  function header(cls, title, meta, buttons) {
    const h = el('div', cls);
    h.append(el('span', 'gt', title), el('span', 'gm', meta), el('span', 'grow'), ...buttons.filter(Boolean));
    return h;
  }
  const canAutoRetry = t => t.platform !== 'runninghub' || (!t.uncertain && (!t.attemptedAt || t.taskId));
  async function retryTasks(list, groupProduct, { includeCrashUncertain = false } = {}) {
    const failed = list.filter(t => FAILED(t) || CANCELLED(t) || (includeCrashUncertain && CRASH_UNCERTAIN(t)));
    const eligible = failed.filter(canAutoRetry);
    const rhUnsafe = failed.filter(t => !canAutoRetry(t));
    if (!eligible.length) {
      if (rhUnsafe.length) toast('RunningHub 待核实任务请点击行内「重试」', true);
      return;
    }
    const spent = eligible.filter(t => (platOf(t) === 'flow' && t.clicked) || CRASH_UNCERTAIN(t)).length;
    if (spent && !(await Tk.ask(X.confirmRetrySpent(spent)))) return;
    if (!includeCrashUncertain && !query && groupProduct?.id && eligible.every(t => platOf(t) === 'flow' || platOf(t) === 'vids')) {
      const first = eligible[0];
      const r = await platCall(first, 'retryProduct', { productId: groupProduct.id });
      toast(X.retried(r?.retried ?? eligible.length));
      return;
    }
    let retried = 0;
    for (const t of eligible) {
      try {
        const p = platOf(t);
        const payload = CRASH_UNCERTAIN(t)
          ? { id: t.id, force: true }
          : p === 'dola'
            ? { id: t.id, force: false }
            : p === 'flow'
              ? { id: t.id, force: !!t.clicked }
              : { id: t.id };
        await platCall(t, 'retry', payload);
        retried++;
      } catch (_) {}
    }
    toast(rhUnsafe.length ? `${X.retried(retried)}（${rhUnsafe.length} 条 RunningHub 待核实需手动重试）` : X.retried(retried));
  }
  // Stop a working task and delete it: Flow stops by itself on 删除; other platforms are cancelled first.
  async function stopAndRemove(t) {
    const p = platOf(t);
    if (!RUNNING(t)) return platCall(t, 'remove', { id: t.id, force: !!t.uncertain });
    if (p === 'runninghub') {
      await platCall(t, 'cancel', { id: t.id }).catch(() => {});
      await platCall(t, 'remove', { id: t.id, force: true });
      return 'removed';
    }
    if (['dola', 'colab', 'higgsfield', 'dreamina', 'muses', 'muses_image', 'heygen', 'flow_paid', 'vids'].includes(p)) {
      await platCall(t, 'cancel', { id: t.id }).catch(() => {});
      for (let i = 0; i < 10; i++) {
        try { await platCall(t, 'remove', { id: t.id }); return 'removed'; } catch (_) { await new Promise(r => setTimeout(r, 600)); }
      }
      throw Error('任务还在停止中，稍后再删除');
    }
    return platCall(t, 'remove', { id: t.id, force: !!t.uncertain });
  }
  async function removeList(list, askMsg, doneMsg) {
    if (!list.length || !(await Tk.ask(askMsg, '清空', true))) return;
    let deleted = 0;
    for (const t of list) {
      try { await stopAndRemove(t); deleted++; } catch (_) {}
    }
    toast(doneMsg(deleted) + (deleted < list.length ? '，未删除 ' + (list.length - deleted) + ' 条' : ''), deleted < list.length);
    await Tk.refresh();
  }
  const retryBtn = (list, groupProduct) => {
    const failed = list.filter(t => FAILED(t) || CANCELLED(t));
    if (!failed.some(canAutoRetry)) return null;
    return Tk.btn(X.retryFailed, async () => {
      const current = groupProduct?.id
        ? Tk.data.tasks.filter(t => t.productId === groupProduct.id && matchesSearch(t))
        : list.filter(matchesSearch);
      try { await retryTasks(current, groupProduct); } catch (e) { toast(e.message, true); }
      await Tk.refresh();
    }, 'sm');
  };
  const crashRetryBtn = (list, groupProduct) => {
    const uncertain = list.filter(CRASH_UNCERTAIN);
    if (!uncertain.length) return null;
    return Tk.btn(`确认重试 (${uncertain.length})`, async () => {
      const current = (groupProduct?.id
        ? Tk.data.tasks.filter(t => t.productId === groupProduct.id && matchesSearch(t))
        : list.filter(matchesSearch)).filter(CRASH_UNCERTAIN);
      if (!current.length) return;
      try { await retryTasks(current, groupProduct, { includeCrashUncertain: true }); } catch (e) { toast(e.message, true); }
      await Tk.refresh();
    }, 'sm');
  };
  const deleteGroupBtn = (list, groupProduct) => {
    if (!list.length) return null;
    return Tk.btn('删除整批', async () => {
      const current = groupProduct?.id
        ? Tk.data.tasks.filter(t => t.productId === groupProduct.id && matchesSearch(t))
        : list.filter(matchesSearch);
      if (!current.length) return;
      const runCnt = current.filter(RUNNING).length;
      const titleText = groupProduct?.name || '该批次';
      const askMsg = runCnt > 0
        ? `「${titleText}」内仍有 ${runCnt} 条任务正在进行中，确定停止并删除整批共 ${current.length} 条任务记录吗？（已下载的视频文件会保留）`
        : `确定删除「${titleText}」整批共 ${current.length} 条任务记录吗？（已下载的视频文件会保留）`;
      if (!(await Tk.ask(askMsg, '删除整批', true))) return;
      let deleted = 0;
      for (const t of current) {
        try { await stopAndRemove(t); deleted++; } catch (_) {}
      }
      toast(`已删除 ${deleted} 条` + (deleted < current.length ? `，未删除 ${current.length - deleted} 条` : ''), deleted < current.length);
      await Tk.refresh();
    }, 'sm danger', '停止并删除当前批次全部任务记录');
  };
  const folderBtn = (localTask, cloudUrl) => {
    if (localTask) {
      return Tk.btn(X.openFolderShort, () => reveal(localTask).catch(e => {
        if (browser.downloads.showDefaultFolder) return browser.downloads.showDefaultFolder().catch(() => toast(e.message, true));
        toast(e.message, true);
      }), 'sm');
    }
    if (cloudUrl && isSafeHttpUrl(cloudUrl)) {
      return Tk.btn('打开云端', () => browser.tabs.create({ url: cloudUrl, active: true }), 'sm');
    }
    return null;
  };

  function render() {
    const live = new Set(Tk.data.tasks.map(t => t.id));
    const all = query ? Tk.data.tasks.filter(matchesSearch) : Tk.data.tasks;
    const tasks = filter === 'all' ? all : all.filter(t => key(t) === filter);
    for (const [id, hit] of rowCache) {
      if (!live.has(id)) {
        if (hit?.img && thumbObserver) thumbObserver.unobserve(hit.img);
        rowCache.delete(id);
        dlIds.delete(id);
      }
    }
    // filters (only rebuild when counts or active filter changed)
    const counts = { all: all.length };
    for (const t of all) counts[key(t)] = (counts[key(t)] || 0) + 1;
    const filterOrder = ['all', 'queued', 'paused', 'running', 'downloading', 'crash_uncertain', 'needs_review', 'unknown', 'failed', 'cancelled', 'done'];
    const visibleFilters = filterOrder.filter(k => k === 'all' || k === filter || counts[k]);
    const nextFilterSig = `${filter}|` + visibleFilters.map(k => `${k}:${counts[k] || 0}`).join(',');
    if (filterSig !== nextFilterSig) {
      filterSig = nextFilterSig;
      const nav = $('filters'); nav.replaceChildren();
      for (const k of visibleFilters) {
        const label = k === 'downloading' ? '下载中' : (k === 'crash_uncertain' ? '中断待确认' : (X.status[k] || X.stAll));
        const tip = k === 'downloading'
          ? '正在下载到本地或同步云端的任务'
          : (k === 'crash_uncertain' ? '程序意外中断前可能已点击生成，需人工确认后再重试' : '');
        nav.append(Tk.btn(`${label} ${counts[k] || 0}`, () => { filter = k; pageLimit = PAGE_STEP; render(); }, filter === k ? 'on' : '', tip));
      }
    }
    const actEl = $('qbar-actions');
    if (actEl) {
      const canQueuePause = t => t.platform !== 'dola' && !isMusesTask(t) && !isMusesImageTask(t) && !isHeyGenTask(t);
      const current = () => Tk.data.tasks.filter(t => (filter === 'all' || key(t) === filter) && matchesSearch(t));
      const queuedList = filter === 'queued' ? all.filter(t => key(t) === 'queued') : [];
      const pausableQueued = queuedList.filter(canQueuePause);
      const pausedList = filter === 'paused' ? all.filter(t => key(t) === 'paused') : [];
      const unpausablePaused = pausedList.filter(canQueuePause);
      const failList = (filter === 'failed' || filter === 'needs_review' || filter === 'unknown') ? all.filter(t => key(t) === filter) : [];
      const retryableCount = failList.filter(canAutoRetry).length;
      const cancelledList = filter === 'cancelled' ? all.filter(t => key(t) === 'cancelled') : [];
      const cancelledRetryableCount = cancelledList.filter(canAutoRetry).length;
      const uncertainList = filter === 'crash_uncertain' ? all.filter(t => key(t) === 'crash_uncertain') : [];
      const doneList = filter === 'done' ? all.filter(DONE) : [];
      const hasLocalDone = doneList.some(t => !t.cloudOnly && (t.file || t.filePath || t.downloadId != null));
      const workList = (filter === 'running' || filter === 'downloading') ? tasks : [];
      const workPausable = workList.filter(t => t.platform !== 'runninghub' && !['dola', 'colab', 'higgsfield', 'dreamina', 'muses', 'muses_image', 'heygen'].includes(platOf(t)) && !/^(暂停中|删除中)/.test(t.stage || ''));
      const workRemovable = workList.filter(t => !/^删除中/.test(t.stage || ''));
      const nextActSig = [filter, !!query, all.length, queuedList.length, pausableQueued.length, pausedList.length, unpausablePaused.length, failList.length, retryableCount, cancelledList.length, cancelledRetryableCount, uncertainList.length, doneList.length, hasLocalDone ? 1 : 0, workPausable.length, workRemovable.length].join('|');
      if (qbarActSig !== nextActSig) {
        qbarActSig = nextActSig;
        actEl.replaceChildren();
        if (filter === 'all' && query && all.length) {
          actEl.append(Tk.btn('清空搜索结果', () => {
            const cur = current();
            return removeList(cur, '停止并删除搜索匹配的 ' + cur.length + ' 条任务记录？已下载的文件会保留，已提交的任务可能已扣点。', X.clearTasksDone);
          }, 'danger'));
        } else if (filter === 'all' && all.length > 0) {
          actEl.append(Tk.btn(X.clearTasks, async () => {
            const cur = Tk.data.tasks;
            if (!cur.length) return;
            const runningCount = cur.filter(RUNNING).length;
            const askMsg = runningCount > 0
              ? `当前有 ${runningCount} 条任务正在进行中，确定停止并清空全部 ${cur.length} 条任务记录吗？（已下载的视频文件会保留）`
              : X.clearTasksAsk(cur.length);
            if (!(await Tk.ask(askMsg, X.clearTasks, true))) return;
            try { const r = await call('clearAll', { force: true }); toast(X.clearTasksDone(r.deleted || 0)); }
            catch (e) { toast(e.message, true); }
            await Tk.refresh();
          }, 'danger'));
        } else if (filter === 'queued') {
          if (pausableQueued.length > 0) {
            actEl.append(Tk.btn('全部暂停', async () => {
              const cur = current().filter(canQueuePause);
              let n = 0;
              for (const t of cur) { try { await platCall(t, 'pause', { id: t.id }); n++; } catch (_) {} }
              toast(`已暂停 ${n} 条`);
              await Tk.refresh();
            }));
          }
          if (queuedList.length > 0) {
            actEl.append(Tk.btn('清空排队', () => {
              const cur = current();
              return removeList(
                cur,
                `确定清空全部 ${cur.length} 条排队中的任务？\n未提交的任务将从队列移除。`,
                n => `已清空 ${n} 条排队任务`
              );
            }, 'danger'));
          }
        } else if (filter === 'paused') {
          if (unpausablePaused.length > 0) {
            actEl.append(Tk.btn('全部继续', async () => {
              const cur = current().filter(canQueuePause);
              let n = 0;
              for (const t of cur) { try { await platCall(t, 'unpause', { id: t.id }); n++; } catch (_) {} }
              toast(`已继续 ${n} 条`);
              await Tk.refresh();
            }, 'primary'));
          }
          if (pausedList.length > 0) {
            actEl.append(Tk.btn('清空已暂停', () => {
              const cur = current();
              return removeList(
                cur,
                `确定清空全部 ${cur.length} 条已暂停任务？`,
                n => `已清空 ${n} 条已暂停任务`
              );
            }, 'danger'));
          }
        } else if (filter === 'failed' || filter === 'needs_review' || filter === 'unknown') {
          if (retryableCount > 0) {
            actEl.append(Tk.btn('重试失败', async () => {
              try { await retryTasks(current()); } catch (e) { toast(e.message, true); }
              await Tk.refresh();
            }, 'primary'));
          }
          if (failList.length > 0) {
            actEl.append(Tk.btn(filter === 'failed' ? '清空失败' : '清空此分类', () => {
              const cur = current();
              return removeList(
                cur,
                `确定清空当前分类下 ${cur.length} 条任务记录？`,
                n => X.clearTasksDone(n)
              );
            }, 'danger'));
          }
        } else if (filter === 'cancelled') {
          if (cancelledRetryableCount > 0) {
            actEl.append(Tk.btn(`重试已取消 (${cancelledRetryableCount})`, async () => {
              try { await retryTasks(current()); } catch (e) { toast(e.message, true); }
              await Tk.refresh();
            }, 'primary'));
          }
          if (cancelledList.length > 0) {
            actEl.append(Tk.btn(`清空已取消 (${cancelledList.length})`, () => {
              const cur = current();
              return removeList(
                cur,
                `确定清空全部 ${cur.length} 条已取消任务记录？`,
                n => X.clearTasksDone(n)
              );
            }, 'danger'));
          }
        } else if (filter === 'crash_uncertain') {
          if (uncertainList.length > 0) {
            actEl.append(
              Tk.btn(`确认重试 (${uncertainList.length})`, async () => {
                try { await retryTasks(current(), null, { includeCrashUncertain: true }); } catch (e) { toast(e.message, true); }
                await Tk.refresh();
              }, 'primary'),
              Tk.btn(`清空待确认 (${uncertainList.length})`, () => {
                const cur = current();
                return removeList(
                  cur,
                  `确定清空全部 ${cur.length} 条中断待确认任务记录？`,
                  n => X.clearTasksDone(n)
                );
              }, 'danger')
            );
          }
        } else if (filter === 'done') {
          if (hasLocalDone) {
            actEl.append(Tk.btn(X.openFolderShort, () => browser.downloads.showDefaultFolder()));
          }
          if (doneList.length > 0) {
            actEl.append(Tk.btn(X.clearDone, async () => {
              if (query) {
                const cur = current();
                return removeList(cur, '清除搜索匹配的 ' + cur.length + ' 条已完成记录？', X.clearTasksDone);
              }
              try { const r = await call('clearDone'); toast(X.clearTasksDone(r.deleted || 0)); }
              catch (e) { toast(e.message, true); }
              await Tk.refresh();
            }, 'danger'));
          }
        } else if (filter === 'running' || filter === 'downloading') {
          if (workPausable.length > 0) {
            actEl.append(Tk.btn(`全部暂停（${workPausable.length}）`, async () => {
              const cur = current().filter(t => t.platform !== 'runninghub' && !['dola', 'colab', 'higgsfield', 'dreamina', 'muses', 'muses_image', 'heygen'].includes(platOf(t)) && !/^(暂停中|删除中)/.test(t.stage || ''));
              let n = 0;
              for (const t of cur) { try { await platCall(t, 'pause', { id: t.id }); n++; } catch (_) {} }
              toast(`已暂停 ${n} 条（已提交的视频留在原项目里，点「继续」去找，不会重复扣点）`);
              await Tk.refresh();
            }));
          }
          if (workRemovable.length > 0) {
            actEl.append(Tk.btn(`全部删除（${workRemovable.length}）`, async () => {
              const cur = current().filter(t => !/^删除中/.test(t.stage || ''));
              const spent = cur.filter(t => t.clicked).length;
              if (!(await Tk.ask(`停止并删除这 ${cur.length} 条正在进行的任务？` + (spent ? `\n其中 ${spent} 条已经提交，点数不会退回。` : ''), '全部删除', true))) return;
              let n = 0;
              for (const t of cur) { try { await stopAndRemove(t); n++; } catch (_) {} }
              toast(`已删除 ${n} 条` + (n < cur.length ? `，${cur.length - n} 条还在停止中` : ''));
              await Tk.refresh();
            }, 'danger'));
          }
        }
      }
    }
    // one group per finished product (a batch name is only a tag); newest first (by creation time across Flow & RunningHub)
    const fullByGroup = new Map();
    for (const t of all) {
      const gk = t.productId || `old:${t.batchName}|${t.imageNo}`;
      let arr = fullByGroup.get(gk);
      if (!arr) fullByGroup.set(gk, arr = []);
      arr.push(t);
    }
    const groups = new Map();
    for (const t of tasks) {
      const gk = t.productId || `old:${t.batchName}|${t.imageNo}`;
      let g = groups.get(gk); if (!g) groups.set(gk, g = { key: gk, id: t.productId || null, name: t.productName || t.imageStem || t.imageName || '', no: t.productNo || t.imageNo || 0, batch: t.batchName || '', platform: platOf(t), tasks: [], seq: 0, time: 0 });
      g.tasks.push(t); g.seq = Math.max(g.seq, t.seq || 0); g.time = Math.max(g.time, t.createdAt || 0);
    }
    const list = [...groups.values()].sort((x, y) => (y.time - x.time) || (y.seq - x.seq));
    const liveGroupKeys = new Set(list.map(g => g.key));
    for (const gk of groupCardCache.keys()) if (!liveGroupKeys.has(gk)) groupCardCache.delete(gk);

    const shownList = list.slice(0, pageLimit);
    const queueEl = $('queue');
    let cardCursor = queueEl.firstChild;
    // Dola 成功率统计不在界面上显示（用户要求），每条 Dola 任务完成 / 失败时写进运行日志（dola-tasks.js 的 logStats）。
    for (const g of shownList) {
      const full = fullByGroup.get(g.key) || g.tasks;
      const segs = new Set(full.map(t => t.segNo || 1)), segDone = new Set(full.filter(DONE).map(t => t.segNo || 1));
      const web = ['runninghub', 'colab', 'higgsfield', 'dreamina', 'muses', 'muses_image', 'heygen', 'vids'].includes(g.platform);
      const title = (g.id && !web ? String(g.no).padStart(3, '0') + ' ' : '') + (g.name || X.prodDefault(g.no || 1));
      const fc = full.filter(FAILED).length;
      const cc = full.filter(CANCELLED).length;
      const uc = full.filter(CRASH_UNCERTAIN).length;
      const rc = full.filter(RUNNING).length;
      const localTask = full.findLast(t => DONE(t) && !t.cloudOnly && (t.file || t.filePath || t.downloadId != null));
      const cloudTask = !localTask && full.find(t => DONE(t) && isSafeHttpUrl(t.driveViewUrl || t.cloudVideoUrl || (isMusesImageTask(t) ? (t.imageUrl || t.outputUrl) : '')));
      const cloudUrl = cloudTask?.driveViewUrl || cloudTask?.cloudVideoUrl || (cloudTask && isMusesImageTask(cloudTask) ? (cloudTask.imageUrl || cloudTask.outputUrl) : '');
      const headSig = [title, segDone.size, segs.size, full.length, g.platform, g.batch, fc, cc, uc, rc,
        full.some(t => (FAILED(t) || CANCELLED(t)) && canAutoRetry(t)), full.some(t => t.unlimited === false), localTask?.id, localTask?.file,
        localTask?.filePath, localTask?.downloadId, cloudUrl].join('|');

      let card = groupCardCache.get(g.key);
      if (!card) {
        const wrap = el('div', 'prod');
        const tb = el('tbody');
        const tbl = el('table', 'tt'); tbl.append(tb);
        const tw = el('div', 'tw'); tw.append(tbl);
        wrap.append(tw);
        card = { headSig: '', el: wrap, tbody: tb, headEl: null };
        groupCardCache.set(g.key, card);
      }
      if (card.headSig !== headSig) {
        card.headSig = headSig;
        const h = header('ph', title, g.id ? X.prodMeta(segDone.size, segs.size) : `${full.filter(DONE).length}/${full.length} 完成`, [retryBtn(full, g), crashRetryBtn(full, g), folderBtn(localTask, cloudUrl), deleteGroupBtn(full, g)]);
        const platLabel = platLabelOf(g.platform);
        const pt = el('span', 'btag plat', platLabel); pt.title = X.platform; h.insertBefore(pt, h.querySelector('.grow'));
        if (g.platform === 'dreamina') {
          const rep = full[0] || g.tasks[0] || {};
          const dmTag = el('span', 'btag', `积分模式 · ${dmModelLabel(rep.model)}`);
          dmTag.title = 'Dreamina 生成模式与模型';
          h.insertBefore(dmTag, h.querySelector('.grow'));
        }
        if (g.batch) { const tag = el('span', 'btag', g.batch); tag.title = X.batch; h.insertBefore(tag, h.querySelector('.grow')); }
        if (fc) h.insertBefore(el('span', 'gs failed', X.groupFailed(fc)), h.querySelector('.grow'));
        if (cc) h.insertBefore(el('span', 'gs cancelled', `${cc} 条已停止`), h.querySelector('.grow'));
        if (uc) h.insertBefore(el('span', 'gs uncertain', `${uc} 条中断待确认`), h.querySelector('.grow'));
        if (rc) h.insertBefore(el('span', 'gs running', X.groupRunning(rc)), h.querySelector('.grow'));
        if (card.headEl && card.headEl.parentNode === card.el) card.el.replaceChild(h, card.headEl);
        else card.el.prepend(h);
        card.headEl = h;
      }

      g.tasks.sort((x, y) => (x.segNo || 0) - (y.segNo || 0) || (x.copy || 0) - (y.copy || 0) || (x.version || 1) - (y.version || 1) || x.seq - y.seq);
      const tb = card.tbody;
      let rowCursor = tb.firstChild;
      for (const t of g.tasks) {
        const tr = taskRow(t);
        if (tr === rowCursor) rowCursor = rowCursor.nextSibling;
        else tb.insertBefore(tr, rowCursor);
      }
      while (rowCursor) { const nxt = rowCursor.nextSibling; rowCursor.remove(); rowCursor = nxt; }

      if (card.el === cardCursor) cardCursor = cardCursor.nextSibling;
      else queueEl.insertBefore(card.el, cardCursor);
    }
    while (cardCursor) { const nxt = cardCursor.nextSibling; cardCursor.remove(); cardCursor = nxt; }
    if (list.length > pageLimit) {
      const rest = list.length - pageLimit;
      const moreWrap = el('div', 'q-more');
      moreWrap.append(Tk.btn(`展开更多历史任务（剩余 ${rest} 组）`, () => { pageLimit += PAGE_STEP; render(); }));
      if (rest > PAGE_STEP) moreWrap.append(Tk.btn(`展开全部（共 ${list.length} 组）`, () => { pageLimit = list.length + PAGE_STEP; render(); }));
      queueEl.append(moreWrap);
    }
    $('empty-queue').hidden = tasks.length > 0;
    $('empty-queue').textContent = live.size ? X.noMatch : X.queueEmpty;
  }
  Tk.renderQueue = render;
  Tk.openWithPlayer = t => preview(t); // 预览窗口里的「系统播放器」
  // Expand (and show) the batch that was just submitted.
  Tk.expandBatch = () => { filter = 'all'; query = ''; pageLimit = PAGE_STEP; $('search').value = ''; };
  Tk.initQueue = () => {
    $('search').placeholder = X.searchPh;
    $('search').addEventListener('input', () => { query = $('search').value.trim().toLowerCase(); pageLimit = PAGE_STEP; render(); });
  };
})();
