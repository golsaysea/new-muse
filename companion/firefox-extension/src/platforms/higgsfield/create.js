/* 新建任务模块 · Higgsfield（Happy Wan：支持单条/批量表格双视图、全能参考 0~10图+0~1音频、首尾帧、内置 Gemini TTS 配音、H3/Wan 优化与队列一键重做） */
(() => {
  'use strict';
  const { $, el, toast } = Tk;
  const DB = window.BAMFlowDB;
  const meta = () => window.BAMHiggsfieldMeta || window.BAMPlatforms?.higgsfield;

  const STORAGE_KEY = 'hfCreateV1';
  const MAX_IMAGES = 10;
  const MAX_IMG_BYTES = 30 * 1048576;
  const MIN_IMG_SIDE = 240;
  const MAX_IMG_SIDE = 8000;
  const MAX_IMG_RATIO = 8;
  const MAX_AUDIO_BYTES = 15 * 1048576;
  const MIN_AUDIO_SEC = 2.0;
  const MAX_AUDIO_SEC = 45.0;
  const MIN_DUR = 2;
  const MAX_DUR = 45;
  const PRESET_DURS = [5, 8, 10, 15, 30, 45];
  const ASPECTS = [
    ['9:16', '9:16（竖屏）'],
    ['16:9', '16:9（横屏）'],
    ['1:1', '1:1'],
    ['4:3', '4:3'],
    ['3:4', '3:4'],
    ['21:9', '21:9'],
    ['auto', 'auto（自动）']
  ];
  const RESOLUTIONS = [
    ['720p', '720p（免费额度支持 · 推荐）'],
    ['480p', '480p（免费额度支持）']
  ];

  const uid = p => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  const clone = v => structuredClone(v);
  const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true, sensitivity: 'base' });
  const isIme = e => !!(e && (e.isComposing || e.keyCode === 229));

  function clampDur(v, fallback = 10) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(MIN_DUR, Math.min(MAX_DUR, Math.round(n)));
  }

  function isAllowedAudioFile(file) {
    if (!file) return false;
    const name = String(file.name || '').toLowerCase();
    const type = String(file.type || '').toLowerCase();
    if (/\.(mp3|wav)$/i.test(name)) return true;
    return ['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/wave'].includes(type);
  }

  async function measureImage(blob) {
    if (typeof createImageBitmap === 'function') {
      let bmp = null;
      try {
        bmp = await createImageBitmap(blob);
        if (bmp && bmp.width > 0 && bmp.height > 0) return { width: bmp.width, height: bmp.height };
      } catch (_) {
        // Fallback to HTMLImageElement below
      } finally {
        try { bmp?.close?.(); } catch (_) {}
      }
    }
    const url = URL.createObjectURL(blob);
    try {
      return await new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve({ width: im.naturalWidth || 0, height: im.naturalHeight || 0 });
        im.onerror = () => reject(Error('无法读取图片像素尺寸'));
        im.src = url;
      });
    } finally {
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 2000);
    }
  }

  async function validateImageFile(file) {
    if (!file) return { ok: false, reason: '文件为空' };
    if (file.size > MAX_IMG_BYTES) {
      return { ok: false, reason: `${file.name} 超过 30MB 上限（当前 ${(file.size / 1048576).toFixed(1)}MB）` };
    }
    let dim;
    try {
      dim = await measureImage(file);
    } catch (_) {
      return { ok: false, reason: `${file.name} 无法解码像素尺寸` };
    }
    const w = dim.width || 0, h = dim.height || 0;
    if (!w || !h) return { ok: false, reason: `${file.name} 尺寸无效` };
    if (w < MIN_IMG_SIDE || h < MIN_IMG_SIDE || w > MAX_IMG_SIDE || h > MAX_IMG_SIDE) {
      return { ok: false, reason: `${file.name} 尺寸 ${w}×${h}px 超出 240~8000px 限制` };
    }
    const ratio = Math.max(w / h, h / w);
    if (ratio > MAX_IMG_RATIO) {
      return { ok: false, reason: `${file.name} 比例 ${w}×${h} 超出 1:8~8:1 限制` };
    }
    return { ok: true, width: w, height: h };
  }

  async function measureAudioDuration(file) {
    const url = URL.createObjectURL(file);
    let dur = 0;
    try {
      dur = await new Promise(resolve => {
        const au = new Audio();
        let done = false;
        const fin = v => { if (done) return; done = true; resolve(Number.isFinite(v) && v > 0 ? v : 0); };
        const t = setTimeout(() => fin(0), 4000);
        au.preload = 'metadata';
        au.onloadedmetadata = () => { clearTimeout(t); fin(au.duration); };
        au.onerror = () => { clearTimeout(t); fin(0); };
        au.src = url;
      });
    } finally {
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 2000);
    }
    if (dur > 0) return dur;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (typeof AC === 'function') {
      const ctx = new AC();
      try {
        const buf = await file.arrayBuffer();
        const decoded = await ctx.decodeAudioData(buf.slice(0));
        if (decoded && Number.isFinite(decoded.duration)) return decoded.duration;
      } catch (_) {
        // Ignore decode fallback error
      } finally {
        try { await ctx.close?.(); } catch (_) {}
      }
    }
    return 0;
  }

  async function validateAudioFile(file) {
    if (!isAllowedAudioFile(file)) {
      return { ok: false, reason: `${file?.name || '文件'} 格式不支持，仅支持 MP3 / WAV` };
    }
    if (file.size > MAX_AUDIO_BYTES) {
      return { ok: false, reason: `${file.name} 超过 15MB 上限（当前 ${(file.size / 1048576).toFixed(1)}MB）` };
    }
    const dur = await measureAudioDuration(file);
    if (!dur || !Number.isFinite(dur)) {
      return { ok: false, reason: `${file.name} 无法读取音频时长` };
    }
    if (dur < MIN_AUDIO_SEC || dur > MAX_AUDIO_SEC) {
      return { ok: false, reason: `${file.name} 时长 ${dur.toFixed(1)} 秒，必须在 2~45 秒之间` };
    }
    return { ok: true, duration: +dur.toFixed(2) };
  }

  function blankDraft(mode = 'references') {
    return {
      name: '',
      model: 'happy_wan',
      mode: mode === 'keyframes' ? 'keyframes' : 'references',
      resolution: '720p',
      aspect: mode === 'keyframes' ? 'auto' : '9:16',
      duration: 10,
      generateAudio: true,
      opt: true,
      prompt: '',
      images: [],
      audio: null,
      startImage: null,
      endImage: null
    };
  }

  function blankRow(defaults = {}) {
    return {
      id: uid('hfr_'),
      name: '',
      mode: defaults.mode === 'keyframes' ? 'keyframes' : 'references',
      resolution: defaults.resolution === '480p' ? '480p' : '720p',
      aspect: defaults.aspect || '9:16',
      duration: clampDur(defaults.duration, 10),
      generateAudio: defaults.generateAudio !== false,
      opt: defaults.opt !== false,
      prompt: '',
      images: [],
      audio: null,
      startImage: null,
      endImage: null
    };
  }

  let S = null;
  let editing = null;
  let submitting = false;
  let ttsGenerating = false;
  let ttsOpen = false;
  let ttsState = null;
  let errors = { duration: '', images: '', audio: '', keyframes: '', prompt: '', tts: '' };
  let dragImgSrc = null;
  let dragBatchFrom = null;

  function load() {
    const raw = Tk.store.get(STORAGE_KEY, null);
    if (raw && typeof raw === 'object') {
      const view = raw.view === 'batch' ? 'batch' : 'single';
      const mode = raw.mode === 'keyframes' ? 'keyframes' : 'references';
      const drafts = raw.drafts && typeof raw.drafts === 'object' ? raw.drafts : {};
      for (const m of ['references', 'keyframes']) {
        drafts[m] = Object.assign(blankDraft(m), drafts[m] || {});
        drafts[m].mode = m;
        if (m === 'keyframes') drafts[m].aspect = 'auto';
      }
      const bulk = Object.assign({ resolution: '720p', aspect: '9:16', duration: 10, generateAudio: true, opt: true }, raw.bulk || {});
      const rows = Array.isArray(raw.rows) && raw.rows.length
        ? raw.rows.map(r => Object.assign(blankRow(bulk), r))
        : [blankRow(bulk)];
      const batch = Array.isArray(raw.batch) ? raw.batch : [];
      return { view, mode, drafts, bulk, rows, batch };
    }
    return {
      view: 'single',
      mode: 'references',
      drafts: { references: blankDraft('references'), keyframes: blankDraft('keyframes') },
      bulk: { resolution: '720p', aspect: '9:16', duration: 10, generateAudio: true, opt: true },
      rows: [blankRow()],
      batch: []
    };
  }

  const save = () => { if (S) Tk.store.set(STORAGE_KEY, S); };
  const draft = () => {
    const m = S.mode === 'keyframes' ? 'keyframes' : 'references';
    S.drafts[m] = Object.assign(blankDraft(m), S.drafts[m] || {});
    S.drafts[m].mode = m;
    S.drafts[m].model = 'happy_wan';
    if (m === 'keyframes') S.drafts[m].aspect = 'auto';
    return S.drafts[m];
  };

  function idsOfDraft(d) {
    if (!d) return [];
    return [...(d.images || []), d.audio, d.startImage, d.endImage].filter(Boolean).map(x => x.id);
  }
  function inUseIds() {
    const all = [
      ...Object.values(S?.drafts || {}),
      ...(S?.rows || []),
      ...(S?.batch || []).map(b => b.draft)
    ];
    return new Set(all.flatMap(idsOfDraft));
  }
  async function dropUnused(ids) {
    const keep = inUseIds();
    for (const id of ids || []) {
      if (id && !keep.has(id)) await DB.deleteImage(id).catch(() => {});
    }
  }

  async function storeImageBlob(file, dim) {
    const id = uid('hf_img_');
    await DB.putImage({
      id,
      name: file.name,
      nameRaw: file.name,
      type: file.type || 'image/png',
      width: dim.width,
      height: dim.height,
      blob: file,
      createdAt: Date.now()
    });
    return { id, name: file.name, type: file.type || 'image/png', width: dim.width, height: dim.height };
  }

  async function storeAudioBlob(file, dur) {
    const id = uid('hf_aud_');
    const name = file.name || 'audio.wav';
    const type = file.type || (/\.wav$/i.test(name) ? 'audio/wav' : 'audio/mpeg');
    await DB.putImage({
      id,
      name,
      nameRaw: name,
      type,
      duration: dur,
      blob: file,
      createdAt: Date.now()
    });
    return { id, name, type, dur };
  }

  async function addImagesToHolder(holder, files, insertAt = null, max = MAX_IMAGES) {
    const { ok: prepped, bad } = await Tk.prepImages(files);
    prepped.sort(byName);
    if (bad.length) Tk.imgFail(bad);
    if (!prepped.length) {
      if (!bad.length) toast('请放入有效图片（JPG / PNG / WEBP）', true);
      return;
    }
    const list = holder.images = Array.isArray(holder.images) ? holder.images.filter(Boolean) : [];
    const oldIds = [];
    const rejected = [];
    let truncated = false;
    let idx = insertAt == null ? list.length : Math.min(insertAt, list.length);

    for (const f of prepped) {
      if (insertAt == null && list.length >= max) {
        truncated = true;
        break;
      }
      if (insertAt != null && idx >= max) {
        truncated = true;
        break;
      }
      const v = await validateImageFile(f);
      if (!v.ok) {
        rejected.push(v.reason);
        continue;
      }
      const rec = await storeImageBlob(f, v);
      if (insertAt != null && idx < list.length) {
        if (list[idx]) oldIds.push(list[idx].id);
        list[idx] = rec;
        idx++;
      } else {
        if (list.length >= max) { truncated = true; break; }
        list.push(rec);
        idx = list.length;
      }
    }
    if (truncated) toast(`最多支持 ${max} 张图片，已自动截断超出部分`, true);
    if (rejected.length) {
      errors.images = rejected[0];
      toast(rejected[0], true);
    } else {
      errors.images = '';
    }
    save();
    render();
    void dropUnused(oldIds);
  }

  async function setKeyframeImage(holder, slotKey, file) {
    const { ok: prepped, bad } = await Tk.prepImages([file]);
    if (bad.length) Tk.imgFail(bad);
    if (!prepped.length) return;
    const v = await validateImageFile(prepped[0]);
    if (!v.ok) {
      errors.keyframes = v.reason;
      toast(v.reason, true);
      render();
      return;
    }
    const old = holder[slotKey];
    holder[slotKey] = await storeImageBlob(prepped[0], v);
    errors.keyframes = '';
    save();
    render();
    if (old) void dropUnused([old.id]);
  }

  async function setAudioForHolder(holder, file) {
    const v = await validateAudioFile(file);
    if (!v.ok) {
      errors.audio = v.reason;
      toast(v.reason, true);
      render();
      return false;
    }
    const old = holder.audio;
    holder.audio = await storeAudioBlob(file, v.duration);
    errors.audio = '';
    save();
    render();
    if (old) void dropUnused([old.id]);
    return true;
  }

  function insertTokenIntoPrompt(holder, token, taEl) {
    const cur = String(holder.prompt || '');
    if (taEl && typeof taEl.selectionStart === 'number') {
      const start = taEl.selectionStart;
      const end = taEl.selectionEnd ?? start;
      const prefix = start > 0 && !/\s$/.test(cur.slice(0, start)) ? ' ' : '';
      const suffix = end < cur.length && !/^\s/.test(cur.slice(end)) ? ' ' : '';
      const next = cur.slice(0, start) + prefix + token + suffix + cur.slice(end);
      holder.prompt = next;
      taEl.value = next;
      const pos = start + prefix.length + token.length + suffix.length;
      taEl.focus();
      try { taEl.setSelectionRange(pos, pos); } catch (_) {}
    } else {
      holder.prompt = cur ? (/\s$/.test(cur) ? cur + token : `${cur} ${token}`) : token;
      if (taEl) { taEl.value = holder.prompt; taEl.focus(); }
    }
    errors.prompt = '';
    if (taEl) {
      taEl.removeAttribute('aria-invalid');
      const errEl = $('hf-prompt-err');
      if (errEl) errEl.textContent = '';
    }
    save();
    toast(`已插入 ${token}`);
  }

  function validateHolder(d, labelPrefix = '') {
    const errs = {};
    const m = meta();
    const dur = Number(d.duration);
    if (!Number.isInteger(dur) || dur < MIN_DUR || dur > MAX_DUR) {
      errs.duration = `${labelPrefix}视频时长须为 ${MIN_DUR}~${MAX_DUR} 秒整数`;
    }
    const imgs = (d.images || []).filter(Boolean);
    if (d.mode === 'keyframes') {
      if (!d.startImage && !d.endImage) {
        errs.keyframes = `${labelPrefix}首尾帧模式至少需上传首帧或尾帧其中 1 张图片`;
      }
    } else {
      if (imgs.length > MAX_IMAGES) {
        errs.images = `${labelPrefix}参考图超出 ${MAX_IMAGES} 张上限`;
      }
      if (!String(d.prompt || '').trim() && imgs.length === 0) {
        errs.prompt = `${labelPrefix}请填写提示词或添加参考图片`;
      }
    }
    if (m?.MODELS?.happy_wan && String(d.prompt || '').length > m.MODELS.happy_wan.maxPromptLength) {
      errs.prompt = `${labelPrefix}提示词超出 ${m.MODELS.happy_wan.maxPromptLength} 字符上限`;
    }
    return errs;
  }

  function formatItemForSubmit(d, idx, isBatchRow = false) {
    const mode = d.mode === 'keyframes' ? 'keyframes' : 'references';
    const durSec = clampDur(d.duration, 10);
    const imgs = mode === 'keyframes' ? [] : (d.images || []).filter(Boolean).slice(0, MAX_IMAGES);
    const taskName = String(d.name || '').trim() || `HF_${String(idx + 1).padStart(2, '0')}`;
    const aspect = mode === 'keyframes' ? 'auto' : (d.aspect || '9:16');
    const resolution = d.resolution === '480p' ? '480p' : '720p';
    const base = {
      name: taskName,
      productName: taskName,
      model: 'happy_wan',
      mode,
      resolution,
      aspect,
      aspectRatio: aspect,
      duration: durSec,
      durationSec: durSec,
      generateAudio: d.generateAudio !== false,
      opt: d.opt !== false,
      prompt: String(d.prompt || '').trim()
    };
    if (mode === 'keyframes') {
      base.startImageId = d.startImage?.id || '';
      base.endImageId = d.endImage?.id || '';
      base.imageIds = [d.startImage?.id, d.endImage?.id].filter(Boolean);
      base.imageId = base.imageIds[0] || '';
      base.imageName = d.startImage && d.endImage ? '首尾帧' : (d.startImage ? `首帧(${d.startImage.name})` : `尾帧(${d.endImage?.name || ''})`);
      base.audioImageId = '';
    } else {
      base.imageIds = imgs.map(x => x.id);
      base.imageId = base.imageIds[0] || '';
      base.audioImageId = d.audio?.id || '';
      base.audioDuration = d.audio?.dur || 0;
      base.imageName = imgs.length
        ? (imgs.length === 1 ? imgs[0].name : `${imgs.length}张图`) + (d.audio ? '+音频' : '')
        : (d.audio ? `音频(${d.audio.name})` : (isBatchRow ? '文生视频' : '文生视频'));
    }
    return base;
  }

  async function submitDraftList(draftList, afterSuccess) {
    if (submitting) return;
    for (let i = 0; i < draftList.length; i++) {
      const d = draftList[i];
      const prefix = draftList.length > 1 ? `第 ${i + 1} 条：` : '';
      const eMap = validateHolder(d, prefix);
      const firstErr = Object.values(eMap).find(Boolean);
      if (firstErr) {
        if (draftList.length === 1) {
          errors = { ...errors, ...eMap };
          render();
        }
        toast(firstErr, true);
        return;
      }
    }

    submitting = true;
    render();
    try {
      const first = draftList[0];
      const batchName = `HF_${Tk.defaultBatch()}`;
      const items = draftList.map((d, idx) => formatItemForSubmit(d, idx, draftList.length > 1));
      const msg = {
        type: 'bam.flowTasks',
        op: 'add',
        platform: 'higgsfield',
        model: 'happy_wan',
        batchName,
        settings: {
          model: 'happy_wan',
          mode: first.mode,
          resolution: first.resolution || '720p',
          aspect: first.mode === 'keyframes' ? 'auto' : (first.aspect || '9:16'),
          duration: clampDur(first.duration, 10),
          generateAudio: first.generateAudio !== false,
          opt: first.opt !== false
        },
        items
      };
      const r = Tk.sendBg ? await Tk.sendBg(msg) : await browser.runtime.sendMessage(msg);
      if (!r?.ok) throw Error(r?.error || '提交 Higgsfield 任务失败');
      if (typeof afterSuccess === 'function') afterSuccess();
      save();
      toast(`已提交 ${r.data?.added || items.length} 条 Higgsfield Happy Wan 任务`);
      await Tk.refresh();
      if (Tk.expandBatch) Tk.expandBatch();
      Tk.showTab('queue');
    } catch (err) {
      toast('提交失败：' + (err.message || String(err)), true);
    } finally {
      submitting = false;
      render();
    }
  }

  function addToBatch() {
    const d = draft();
    const eMap = validateHolder(d);
    const firstErr = Object.values(eMap).find(Boolean);
    if (firstErr) {
      errors = { ...errors, ...eMap };
      render();
      toast(firstErr, true);
      return;
    }
    const copy = clone(d);
    copy.duration = clampDur(copy.duration, 10);
    if (editing) {
      const it = S.batch.find(b => b.id === editing);
      if (it) { it.mode = S.mode; it.draft = copy; }
      editing = null;
      S.drafts[S.mode] = Tk.store.get('hfKeep_' + S.mode, null) || blankDraft(S.mode);
      Tk.store.set('hfKeep_' + S.mode, null);
      toast('已保存修改');
    } else {
      S.batch.push({ id: uid('hfb_'), mode: S.mode, draft: copy });
      d.name = '';
      toast('已加入制作批次');
    }
    errors = { duration: '', images: '', audio: '', keyframes: '', prompt: '', tts: '' };
    save();
    render();
  }

  function startEdit(b) {
    const m = b.mode === 'keyframes' ? 'keyframes' : 'references';
    if (!editing) Tk.store.set('hfKeep_' + m, S.drafts[m] || null);
    editing = b.id;
    S.mode = m;
    S.view = 'single';
    S.drafts[m] = Object.assign(blankDraft(m), clone(b.draft));
    errors = { duration: '', images: '', audio: '', keyframes: '', prompt: '', tts: '' };
    save();
    render();
  }

  function cancelEdit() {
    editing = null;
    S.drafts[S.mode] = Tk.store.get('hfKeep_' + S.mode, null) || blankDraft(S.mode);
    Tk.store.set('hfKeep_' + S.mode, null);
    errors = { duration: '', images: '', audio: '', keyframes: '', prompt: '', tts: '' };
    save();
    render();
  }

  function clearCurrentDraft() {
    const oldIds = idsOfDraft(draft());
    S.drafts[S.mode] = blankDraft(S.mode);
    errors = { duration: '', images: '', audio: '', keyframes: '', prompt: '', tts: '' };
    save();
    render();
    if (!editing) void dropUnused(oldIds);
  }

  const pauseHfAudio = () => {
    const box = $('higgsfield-create');
    if (box) box.querySelectorAll('audio').forEach(a => { try { a.pause(); } catch (_) {} });
  };
  if (Tk.onClosePopovers) Tk.onClosePopovers(pauseHfAudio);

  function buildImageGrid(d, promptTaRef) {
    const sec = el('div', 'hf-sec');
    const hdr = el('div', 'hf-sec-head');
    const imgs = (d.images = Array.isArray(d.images) ? d.images.filter(Boolean) : []);
    hdr.append(
      el('span', 'hf-sec-title', '参考图片'),
      el('span', 'hf-limit-hint muted small', '最多 10 张图片（单张 ≤30MB，240~8000px，比例 1:8~8:1）'),
      el('span', 'grow'),
      el('span', 'hf-count-pill', `${imgs.length} / ${MAX_IMAGES}`)
    );
    sec.append(hdr);

    const errBox = el('div', 'hf-field-err', errors.images || '');
    errBox.id = 'hf-img-err';
    errBox.setAttribute('role', 'alert');
    errBox.hidden = !errors.images;
    sec.append(errBox);

    const grid = el('div', 'hf-img-grid');
    imgs.forEach((imgRec, i) => {
      const card = el('div', 'hf-img-card');
      card.draggable = true;
      card.title = `${imgRec.name}${imgRec.width ? ` (${imgRec.width}×${imgRec.height}px)` : ''}`;

      const thumbWrap = el('div', 'hf-img-thumb');
      const im = el('img');
      im.alt = `图片 ${i + 1}：${imgRec.name}`;
      im.draggable = false;
      Tk.thumb(imgRec.id).then(u => { if (u) im.src = u; });
      const tag = el('span', 'rh-tag', `图片 ${i + 1}`);
      const rmBtn = Tk.btn('✕', e => {
        e.stopPropagation();
        const [removed] = imgs.splice(i, 1);
        errors.images = '';
        save();
        render();
        if (removed) void dropUnused([removed.id]);
      }, 'rh-x', `移除图片 ${i + 1}`);
      rmBtn.setAttribute('aria-label', `移除图片 ${i + 1}`);
      thumbWrap.append(im, tag, rmBtn);

      const insBtn = Tk.btn(`插入 @图片 ${i + 1}`, () => {
        insertTokenIntoPrompt(d, `@图片 ${i + 1}`, promptTaRef());
      }, 'sm hf-ins-btn', `在提示词光标处插入 @图片 ${i + 1}`);

      card.addEventListener('dragstart', e => {
        dragImgSrc = i;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/x-hf-img', String(i));
        card.classList.add('lift');
      });
      card.addEventListener('dragend', () => {
        card.classList.remove('lift');
        dragImgSrc = null;
      });
      card.addEventListener('dragover', e => {
        if (dragImgSrc != null || e.dataTransfer?.types?.includes?.('Files')) {
          e.preventDefault();
          e.stopPropagation();
          card.classList.add('over');
        }
      });
      card.addEventListener('dragleave', () => card.classList.remove('over'));
      card.addEventListener('drop', e => {
        e.preventDefault();
        e.stopPropagation();
        card.classList.remove('over');
        if (dragImgSrc != null) {
          const from = dragImgSrc;
          dragImgSrc = null;
          if (from !== i && from >= 0 && from < imgs.length) {
            const [moved] = imgs.splice(from, 1);
            imgs.splice(i, 0, moved);
            save();
            render();
          }
          return;
        }
        if (e.dataTransfer?.files?.length) {
          void addImagesToHolder(d, e.dataTransfer.files, i, MAX_IMAGES);
        }
      });

      card.append(thumbWrap, insBtn);
      grid.append(card);
    });

    if (imgs.length < MAX_IMAGES) {
      const addTile = el('button', 'hf-img-add');
      addTile.type = 'button';
      addTile.setAttribute('aria-describedby', 'hf-img-err');
      addTile.append(el('span', 'hf-add-plus', '+'), el('span', 'small muted', imgs.length ? '添加图片' : '选择 / 拖入图片'));
      const pick = el('input');
      pick.type = 'file';
      pick.accept = 'image/png,image/jpeg,image/webp,image/gif,image/bmp';
      pick.multiple = true;
      pick.hidden = true;
      pick.onchange = () => {
        if (pick.files?.length) void addImagesToHolder(d, pick.files, null, MAX_IMAGES);
        pick.value = '';
      };
      addTile.onclick = () => pick.click();
      addTile.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); addTile.classList.add('over'); });
      addTile.addEventListener('dragleave', () => addTile.classList.remove('over'));
      addTile.addEventListener('drop', e => {
        e.preventDefault();
        e.stopPropagation();
        addTile.classList.remove('over');
        if (e.dataTransfer?.files?.length) void addImagesToHolder(d, e.dataTransfer.files, null, MAX_IMAGES);
      });
      sec.append(pick);
      grid.append(addTile);
    }

    sec.append(grid);
    return sec;
  }

  function buildAudioSection(d, promptTaRef) {
    const sec = el('div', 'hf-sec');
    const hdr = el('div', 'hf-sec-head');
    hdr.append(
      el('span', 'hf-sec-title', '参考音频（可选）'),
      el('span', 'hf-limit-hint muted small', '最多 1 个音频（MP3/WAV，2~45秒，≤15MB）')
    );
    sec.append(hdr);

    const errBox = el('div', 'hf-field-err', errors.audio || '');
    errBox.id = 'hf-audio-err';
    errBox.setAttribute('role', 'alert');
    errBox.hidden = !errors.audio;
    sec.append(errBox);

    const box = el('div', 'rh-audio' + (d.audio ? ' has' : ''));
    const pick = el('input');
    pick.type = 'file';
    pick.accept = '.mp3,.wav,audio/mpeg,audio/wav,audio/x-wav';
    pick.hidden = true;
    pick.onchange = () => {
      if (pick.files?.[0]) void setAudioForHolder(d, pick.files[0]);
      pick.value = '';
    };
    box.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); box.classList.add('over'); });
    box.addEventListener('dragleave', () => box.classList.remove('over'));
    box.addEventListener('drop', e => {
      e.preventDefault();
      e.stopPropagation();
      box.classList.remove('over');
      if (e.dataTransfer?.files?.[0]) void setAudioForHolder(d, e.dataTransfer.files[0]);
    });

    if (d.audio) {
      const player = el('audio');
      player.preload = 'none';
      Tk.thumb(d.audio.id).then(async u => {
        if (u) { player.src = u; return; }
        const rec = await DB.getImage(d.audio.id).catch(() => null);
        if (rec?.blob) player.src = URL.createObjectURL(rec.blob);
      });
      const playBtn = Tk.btn('▶', () => {
        if (player.paused) {
          pauseHfAudio();
          player.play().catch(() => {});
        } else {
          player.pause();
        }
      }, 'rh-play', '试听参考音频');
      playBtn.setAttribute('aria-label', '试听参考音频');
      player.onplay = () => { playBtn.textContent = '❚❚'; };
      player.onpause = player.onended = () => { playBtn.textContent = '▶'; };

      const info = el('div', 'rh-ainfo');
      const durNum = Number(d.audio.dur || 0);
      info.append(
        el('b', '', d.audio.name || '参考音频'),
        el('small', 'muted hf-num', durNum ? `${durNum.toFixed(1)} 秒` : '已就绪')
      );

      const ops = el('div', 'rh-aops');
      ops.append(
        Tk.btn('插入 @音频 1', () => insertTokenIntoPrompt(d, '@音频 1', promptTaRef()), 'sm hf-ins-btn', '在提示词中插入 @音频 1'),
        Tk.btn('视频时长跟随音频秒数', () => {
          const secVal = clampDur(Math.ceil(durNum || d.duration || 10), 10);
          d.duration = secVal;
          errors.duration = '';
          save();
          render();
          toast(`已将视频时长设为 ${secVal} 秒`);
        }, 'sm', '按当前音频秒数自动设置视频时长（2~45秒）'),
        Tk.btn('更换', () => pick.click(), 'sm'),
        Tk.btn('移除', () => {
          const old = d.audio;
          d.audio = null;
          errors.audio = '';
          save();
          render();
          if (old) void dropUnused([old.id]);
        }, 'sm danger')
      );
      box.append(playBtn, info, ops, player);
    } else {
      const emptyBtn = Tk.btn('', () => pick.click(), 'hf-audio-pick');
      emptyBtn.setAttribute('aria-describedby', 'hf-audio-err');
      emptyBtn.append(el('span', 'rh-note-ico', '♪'), el('span', '', '点击或拖入 MP3 / WAV 参考音频（2~45秒，≤15MB）'));
      box.append(emptyBtn);
    }
    box.append(pick);
    sec.append(box);

    // Built-in Gemini TTS collapsible panel (mutually exclusive with uploaded audio)
    const T = window.BAMTts || window.BAMTtsData;
    const savedTts = Tk.store.get('hfTts1', null) || {};
    if (!ttsState) {
      ttsState = {
        language: savedTts.language || 'vi',
        voice: savedTts.voice || 'Kore',
        style: savedTts.style || '',
        text: savedTts.text || ''
      };
    }
    const details = el('details', 'hf-tts-box');
    details.open = ttsOpen;
    details.ontoggle = () => { ttsOpen = details.open; };
    const summary = el('summary', 'hf-tts-summary', '内置 TTS 配音（可选 · 与上传音频二选一）');
    details.append(summary);

    const ttsBody = el('div', 'hf-tts-body');
    ttsBody.append(el('p', 'muted small', '使用内置 Gemini TTS 生成 WAV 语音并自动设为当前任务的参考音频（若已有上传音频将被替换）。'));

    const row1 = el('div', 'hf-tts-row');
    const langSel = el('select');
    langSel.id = 'hf-tts-lang';
    const langs = T?.LANGUAGES || [{ id: 'vi', name: '越南语' }, { id: 'en', name: '英语' }];
    for (const l of langs) langSel.append(Object.assign(el('option', '', l.name), { value: l.id }));
    langSel.value = langs.some(l => l.id === ttsState.language) ? ttsState.language : langs[0].id;
    ttsState.language = langSel.value;
    langSel.onchange = () => { ttsState.language = langSel.value; Tk.store.set('hfTts1', ttsState); };
    const langField = el('div', 'hf-field');
    const langLbl = el('label', 'hf-lbl', '语种');
    langLbl.htmlFor = 'hf-tts-lang';
    langField.append(langLbl, langSel);

    const voiceSel = el('select');
    voiceSel.id = 'hf-tts-voice';
    const voices = T?.VOICES || [['Kore', '女声', '坚定'], ['Erinome', '女声', '清晰']];
    for (const [id, g, desc] of voices) {
      voiceSel.append(Object.assign(el('option', '', `${g} · ${desc}（${id}）`), { value: id }));
    }
    voiceSel.value = voices.some(v => v[0] === ttsState.voice) ? ttsState.voice : voices[0][0];
    ttsState.voice = voiceSel.value;
    voiceSel.onchange = () => { ttsState.voice = voiceSel.value; Tk.store.set('hfTts1', ttsState); };
    const voiceField = el('div', 'hf-field');
    const voiceLbl = el('label', 'hf-lbl', '音色');
    voiceLbl.htmlFor = 'hf-tts-voice';
    voiceField.append(voiceLbl, voiceSel);

    const styleInp = el('input');
    styleInp.id = 'hf-tts-style';
    styleInp.type = 'text';
    styleInp.maxLength = 2500;
    styleInp.value = ttsState.style || '';
    styleInp.placeholder = '例如：温暖自然、语速适中';
    styleInp.onkeydown = e => { if (isIme(e)) return; };
    styleInp.oninput = () => { ttsState.style = styleInp.value; Tk.store.set('hfTts1', ttsState); };
    const styleField = el('div', 'hf-field');
    const styleLbl = el('label', 'hf-lbl', '风格提示（选填）');
    styleLbl.htmlFor = 'hf-tts-style';
    styleField.append(styleLbl, styleInp);

    row1.append(langField, voiceField, styleField);

    const textField = el('div', 'hf-field');
    const textLbl = el('label', 'hf-lbl', '台词文本（生成 2~45 秒语音，≤15MB）');
    textLbl.htmlFor = 'hf-tts-text';
    const ttsTa = el('textarea');
    ttsTa.id = 'hf-tts-text';
    ttsTa.rows = 3;
    ttsTa.maxLength = 50000;
    ttsTa.value = ttsState.text || '';
    ttsTa.placeholder = '输入需要配音的台词文本';
    const ttsErrEl = el('div', 'hf-field-err', errors.tts || '');
    ttsErrEl.id = 'hf-tts-err';
    ttsErrEl.setAttribute('role', 'alert');
    ttsErrEl.hidden = !errors.tts;
    if (errors.tts) ttsTa.setAttribute('aria-invalid', 'true');
    ttsTa.setAttribute('aria-describedby', 'hf-tts-err');
    ttsTa.onkeydown = e => { if (isIme(e)) return; };
    ttsTa.oninput = () => {
      ttsState.text = ttsTa.value;
      Tk.store.set('hfTts1', ttsState);
      if (errors.tts) {
        errors.tts = '';
        ttsTa.removeAttribute('aria-invalid');
        ttsErrEl.textContent = '';
        ttsErrEl.hidden = true;
      }
    };
    textField.append(textLbl, ttsTa, ttsErrEl);

    const ttsFoot = el('div', 'row wrap');
    const genBtn = Tk.btn(ttsGenerating ? '正在合成配音…' : '生成配音并设为参考音频', async () => {
      if (!String(ttsTa.value || '').trim()) {
        errors.tts = '请先填写配音台词文本';
        ttsTa.setAttribute('aria-invalid', 'true');
        ttsErrEl.textContent = errors.tts;
        ttsErrEl.hidden = false;
        ttsTa.focus();
        return;
      }
      ttsGenerating = true;
      render();
      try {
        const res = await browser.runtime.sendMessage({
          type: 'bam.gemini',
          op: 'tts',
          text: ttsTa.value,
          style: styleInp.value,
          language: langSel.value,
          voice: voiceSel.value
        });
        if (!res?.ok || !res.data) throw Error(res?.error || 'TTS 生成失败');
        const stamp = new Date();
        const pad = n => String(n).padStart(2, '0');
        const fname = `TTS-${voiceSel.value}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}.wav`;
        const wavFile = new File([res.data], fname, { type: 'audio/wav' });
        const applied = await setAudioForHolder(d, wavFile);
        if (applied) toast('已生成 TTS 配音并设为当前参考音频');
      } catch (e) {
        errors.tts = e.message || String(e);
        toast(errors.tts, true);
      } finally {
        ttsGenerating = false;
        render();
      }
    }, 'sm primary');
    genBtn.disabled = ttsGenerating;
    ttsFoot.append(genBtn);

    ttsBody.append(row1, textField, ttsFoot);
    details.append(ttsBody);
    sec.append(details);

    return sec;
  }

  function buildKeyframesSection(d, promptTaRef) {
    const sec = el('div', 'hf-sec');
    const hdr = el('div', 'hf-sec-head');
    hdr.append(
      el('span', 'hf-sec-title', '首尾帧图片'),
      el('span', 'hf-limit-hint muted small', '至少传 1 张（单张 ≤30MB，240~8000px，比例 1:8~8:1；画面比例自动锁定 auto）')
    );
    sec.append(hdr);

    const errBox = el('div', 'hf-field-err', errors.keyframes || '');
    errBox.id = 'hf-kf-err';
    errBox.setAttribute('role', 'alert');
    errBox.hidden = !errors.keyframes;
    sec.append(errBox);

    const row = el('div', 'hf-kf-row');
    const slots = [
      ['startImage', '首帧（图片 1）', '@图片 1'],
      ['endImage', '尾帧（图片 2）', '@图片 2']
    ];
    for (const [key, label, token] of slots) {
      const v = d[key];
      const slotWrap = el('div', 'hf-kf-slot');
      const slotLbl = el('span', 'hf-lbl', label);
      const box = el('div', 'rh-tile hf-kf-tile' + (v ? ' has' : ''));
      box.tabIndex = 0;
      box.setAttribute('role', 'button');
      box.setAttribute('aria-label', label);
      const pick = el('input');
      pick.type = 'file';
      pick.accept = 'image/png,image/jpeg,image/webp,image/gif,image/bmp';
      pick.hidden = true;
      pick.onchange = () => {
        if (pick.files?.[0]) void setKeyframeImage(d, key, pick.files[0]);
        pick.value = '';
      };
      if (v) {
        const im = el('img');
        im.alt = label + '：' + v.name;
        im.draggable = false;
        Tk.thumb(v.id).then(u => { if (u) im.src = u; });
        const rm = Tk.btn('✕', e => {
          e.stopPropagation();
          d[key] = null;
          errors.keyframes = '';
          save();
          render();
          void dropUnused([v.id]);
        }, 'rh-x', `移除${label}`);
        rm.setAttribute('aria-label', `移除${label}`);
        box.append(im, el('span', 'rh-tag', v.name), rm);
      } else {
        box.append(el('span', 'rh-add', '+'), el('span', 'rh-tag', `点击或拖入${label}`));
      }
      box.onclick = () => pick.click();
      box.onkeydown = e => {
        if (isIme(e)) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          pick.click();
        }
      };
      box.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); box.classList.add('over'); });
      box.addEventListener('dragleave', () => box.classList.remove('over'));
      box.addEventListener('drop', e => {
        e.preventDefault();
        e.stopPropagation();
        box.classList.remove('over');
        if (e.dataTransfer?.files?.[0]) void setKeyframeImage(d, key, e.dataTransfer.files[0]);
      });

      slotWrap.append(slotLbl, box, pick);
      if (v) {
        slotWrap.append(Tk.btn(`插入 ${token}`, () => insertTokenIntoPrompt(d, token, promptTaRef()), 'sm hf-ins-btn'));
      }
      row.append(slotWrap);
    }
    sec.append(row);
    return sec;
  }

  function renderSingleComposer(card) {
    const d = draft();
    let promptTa = null;

    // Generation mode switcher (references vs keyframes)
    const modeBar = el('div', 'hf-mode-bar');
    modeBar.append(
      el('span', 'hf-lbl', '生成模式'),
      Tk.btn('全能参考（0~10图 + 0~1音频）', () => {
        if (S.mode !== 'references') {
          S.mode = 'references';
          errors = { duration: '', images: '', audio: '', keyframes: '', prompt: '', tts: '' };
          save();
          render();
        }
      }, S.mode === 'references' ? 'on sm' : 'sm'),
      Tk.btn('首尾帧', () => {
        if (S.mode !== 'keyframes') {
          S.mode = 'keyframes';
          errors = { duration: '', images: '', audio: '', keyframes: '', prompt: '', tts: '' };
          save();
          render();
        }
      }, S.mode === 'keyframes' ? 'on sm' : 'sm')
    );
    card.append(modeBar);

    const body = el('div', 'rh-cbody');

    // Top form fields: Task Name, Resolution, Aspect Ratio
    const topGrid = el('div', 'hf-form-grid');

    const nameField = el('div', 'hf-field hf-field-name');
    const nameLbl = el('label', 'hf-lbl', '任务名称（选填）');
    nameLbl.htmlFor = 'hf-task-name';
    const nameInp = el('input');
    nameInp.id = 'hf-task-name';
    nameInp.type = 'text';
    nameInp.maxLength = 80;
    nameInp.value = d.name || '';
    nameInp.placeholder = '例如：产品开箱片段 01';
    nameInp.onkeydown = e => { if (isIme(e)) return; };
    nameInp.oninput = () => { d.name = nameInp.value; save(); };
    nameField.append(nameLbl, nameInp);

    const resField = el('div', 'hf-field');
    const resLbl = el('label', 'hf-lbl', '分辨率');
    resLbl.htmlFor = 'hf-resolution';
    const resSel = el('select');
    resSel.id = 'hf-resolution';
    for (const [v, lbl] of RESOLUTIONS) resSel.append(Object.assign(el('option', '', lbl), { value: v }));
    resSel.value = d.resolution === '480p' ? '480p' : '720p';
    resSel.onchange = () => { d.resolution = resSel.value; save(); };
    resField.append(resLbl, resSel);

    const aspectField = el('div', 'hf-field');
    const aspectLbl = el('label', 'hf-lbl', '画面比例');
    aspectLbl.htmlFor = 'hf-aspect';
    const aspectSel = el('select');
    aspectSel.id = 'hf-aspect';
    if (d.mode === 'keyframes') {
      aspectSel.append(Object.assign(el('option', '', '自动匹配帧比例 (auto)'), { value: 'auto' }));
      aspectSel.value = 'auto';
      aspectSel.disabled = true;
    } else {
      for (const [v, lbl] of ASPECTS) aspectSel.append(Object.assign(el('option', '', lbl), { value: v }));
      aspectSel.value = ASPECTS.some(([v]) => v === d.aspect) ? d.aspect : '9:16';
      aspectSel.onchange = () => { d.aspect = aspectSel.value; save(); };
    }
    aspectField.append(aspectLbl, aspectSel);
    topGrid.append(nameField, resField, aspectField);
    body.append(topGrid);

    // Duration quick presets + exact integer input + switches
    const durRow = el('div', 'hf-dur-row');
    const durLbl = el('label', 'hf-lbl', '视频时长（2~45 秒整数）');
    durLbl.htmlFor = 'hf-duration-input';
    const durControls = el('div', 'hf-dur-controls');
    const pills = el('div', 'chips hf-dur-pills');
    const durInp = el('input');
    durInp.id = 'hf-duration-input';
    durInp.type = 'number';
    durInp.min = String(MIN_DUR);
    durInp.max = String(MAX_DUR);
    durInp.step = '1';
    durInp.className = 'hf-dur-num hf-num';
    durInp.value = String(d.duration ?? 10);
    durInp.setAttribute('aria-describedby', 'hf-dur-hint hf-dur-err');

    const durErrEl = el('div', 'hf-field-err', errors.duration || '');
    durErrEl.id = 'hf-dur-err';
    durErrEl.setAttribute('role', 'alert');
    durErrEl.hidden = !errors.duration;
    if (errors.duration) durInp.setAttribute('aria-invalid', 'true');

    const syncDurPills = val => {
      for (const b of pills.querySelectorAll('button')) {
        b.classList.toggle('on', Number(b.dataset.sec) === Number(val));
      }
    };
    for (const sec of PRESET_DURS) {
      const pb = Tk.btn(`${sec}秒`, () => {
        d.duration = sec;
        durInp.value = String(sec);
        errors.duration = '';
        durInp.removeAttribute('aria-invalid');
        durErrEl.textContent = '';
        durErrEl.hidden = true;
        syncDurPills(sec);
        save();
      }, Number(d.duration) === sec ? 'on sm' : 'sm');
      pb.dataset.sec = String(sec);
      pills.append(pb);
    }

    const handleDurInput = commit => {
      const raw = String(durInp.value || '').trim();
      const num = Number(raw);
      if (!raw || !Number.isInteger(num) || num < MIN_DUR || num > MAX_DUR) {
        errors.duration = `请输入 ${MIN_DUR}~${MAX_DUR} 之间的整数秒数`;
        durInp.setAttribute('aria-invalid', 'true');
        durErrEl.textContent = errors.duration;
        durErrEl.hidden = false;
        if (commit) {
          d.duration = num;
          save();
        }
        return;
      }
      errors.duration = '';
      durInp.removeAttribute('aria-invalid');
      durErrEl.textContent = '';
      durErrEl.hidden = true;
      d.duration = num;
      syncDurPills(num);
      save();
    };
    durInp.oninput = () => handleDurInput(false);
    durInp.onchange = () => handleDurInput(true);

    const durUnit = el('span', 'muted small', '秒（支持 2~45 秒）');
    durUnit.id = 'hf-dur-hint';
    durControls.append(pills, durInp, durUnit);
    durRow.append(durLbl, durControls, durErrEl);
    body.append(durRow);

    // Switches row: generateAudio + opt
    const swRow = el('div', 'hf-switches');
    const audioSwLbl = el('label', 'hf-check');
    const audioCb = el('input');
    audioCb.type = 'checkbox';
    audioCb.checked = d.generateAudio !== false;
    audioCb.onchange = () => { d.generateAudio = audioCb.checked; save(); };
    audioSwLbl.append(audioCb, el('span', '', '生成原生环境/口播音频'));

    const optSwLbl = el('label', 'hf-check');
    const optCb = el('input');
    optCb.type = 'checkbox';
    optCb.checked = d.opt !== false;
    optCb.onchange = () => { d.opt = optCb.checked; save(); };
    optSwLbl.append(optCb, el('span', '', '启用内置 H3/Wan 导演生成词优化（自动绑定 @图片 / @音频）'));
    swRow.append(audioSwLbl, optSwLbl);
    body.append(swRow);

    // Media section
    if (d.mode === 'keyframes') {
      body.append(buildKeyframesSection(d, () => promptTa));
    } else {
      body.append(buildImageGrid(d, () => promptTa));
      body.append(buildAudioSection(d, () => promptTa));
    }

    // Prompt section
    const pSec = el('div', 'hf-sec');
    const pHead = el('div', 'hf-sec-head');
    const pLbl = el('label', 'hf-sec-title', '视频提示词 / 生成词');
    pLbl.htmlFor = 'hf-prompt';
    pHead.append(pLbl);
    const pHint = el('span', 'hf-limit-hint muted small', '可用 @图片 1、@音频 1 绑定素材（未填或关闭优化时自动保留/转换标签）');
    pHint.id = 'hf-prompt-hint';
    pHead.append(pHint);
    pSec.append(pHead);

    const pWrap = el('div', 'rh-pwrap');
    promptTa = el('textarea', 'rh-prompt');
    promptTa.id = 'hf-prompt';
    promptTa.rows = 4;
    promptTa.value = d.prompt || '';
    promptTa.placeholder = '描述镜头运动、人物动作、神态、光影与语音台词（可点击上方图片/音频快捷插入 @图片 N / @音频 1）';
    promptTa.setAttribute('aria-describedby', 'hf-prompt-hint hf-prompt-err');
    if (errors.prompt) promptTa.setAttribute('aria-invalid', 'true');

    const pErrEl = el('div', 'hf-field-err', errors.prompt || '');
    pErrEl.id = 'hf-prompt-err';
    pErrEl.setAttribute('role', 'alert');
    pErrEl.hidden = !errors.prompt;

    const pCount = el('span', 'rh-pcount hf-num');
    const pClr = Tk.btn('清空', () => {
      d.prompt = '';
      promptTa.value = '';
      errors.prompt = '';
      promptTa.removeAttribute('aria-invalid');
      pErrEl.textContent = '';
      pErrEl.hidden = true;
      save();
      syncPromptBar();
      promptTa.focus();
    }, 'rh-pclear', '清空提示词');

    const syncPromptBar = () => {
      const len = promptTa.value.length;
      pWrap.classList.toggle('has', len > 0);
      pCount.textContent = len ? `${len} 字` : '';
    };

    promptTa.onkeydown = e => { if (isIme(e)) return; };
    promptTa.oninput = () => {
      d.prompt = promptTa.value;
      if (errors.prompt) {
        errors.prompt = '';
        promptTa.removeAttribute('aria-invalid');
        pErrEl.textContent = '';
        pErrEl.hidden = true;
      }
      save();
      syncPromptBar();
    };

    const pBar = el('div', 'rh-pbar');
    pBar.append(pCount, el('span', 'grow'), pClr);
    pWrap.append(promptTa, pBar);
    syncPromptBar();
    pSec.append(pWrap, pErrEl);
    body.append(pSec);

    card.append(body);

    const foot = el('div', 'rh-foot');
    foot.append(el('span', 'grow'));
    if (editing) {
      foot.append(Tk.btn('取消', cancelEdit), Tk.btn('保存修改', addToBatch, 'primary'));
    } else {
      foot.append(
        Tk.btn('加入批次', addToBatch),
        Tk.btn(submitting ? '提交中…' : '立即生成', () => submitDraftList([clone(draft())], () => { draft().name = ''; }), 'primary')
      );
    }
    if (submitting) for (const b of foot.querySelectorAll('button')) b.disabled = true;
    card.append(foot);
  }

  function renderBatchTableComposer(card) {
    const bulk = S.bulk;
    const body = el('div', 'rh-cbody');

    const bulkBar = el('div', 'hf-bulk-bar');
    const resField = el('div', 'hf-field');
    const resLbl = el('label', 'hf-lbl', '统一分辨率');
    resLbl.htmlFor = 'hf-bulk-res';
    const resSel = el('select');
    resSel.id = 'hf-bulk-res';
    for (const [v, lbl] of RESOLUTIONS) resSel.append(Object.assign(el('option', '', lbl), { value: v }));
    resSel.value = bulk.resolution === '480p' ? '480p' : '720p';
    resSel.onchange = () => {
      bulk.resolution = resSel.value;
      for (const r of S.rows) r.resolution = bulk.resolution;
      save();
      toast(`已将全部行分辨率设为 ${bulk.resolution}`);
    };
    resField.append(resLbl, resSel);

    const aspField = el('div', 'hf-field');
    const aspLbl = el('label', 'hf-lbl', '统一画面比例');
    aspLbl.htmlFor = 'hf-bulk-aspect';
    const aspSel = el('select');
    aspSel.id = 'hf-bulk-aspect';
    for (const [v, lbl] of ASPECTS) aspSel.append(Object.assign(el('option', '', lbl), { value: v }));
    aspSel.value = ASPECTS.some(([v]) => v === bulk.aspect) ? bulk.aspect : '9:16';
    aspSel.onchange = () => {
      bulk.aspect = aspSel.value;
      for (const r of S.rows) if (r.mode !== 'keyframes') r.aspect = bulk.aspect;
      save();
      toast(`已将全能参考行比例设为 ${bulk.aspect}`);
    };
    aspField.append(aspLbl, aspSel);

    const durField = el('div', 'hf-field');
    const durLbl = el('label', 'hf-lbl', '默认时长（2~45秒）');
    durLbl.htmlFor = 'hf-bulk-dur';
    const durInp = el('input');
    durInp.id = 'hf-bulk-dur';
    durInp.type = 'number';
    durInp.min = String(MIN_DUR);
    durInp.max = String(MAX_DUR);
    durInp.step = '1';
    durInp.className = 'hf-num';
    durInp.value = String(clampDur(bulk.duration, 10));
    durInp.onchange = () => {
      bulk.duration = clampDur(durInp.value, 10);
      durInp.value = String(bulk.duration);
      save();
    };
    durField.append(durLbl, durInp);

    const swWrap = el('div', 'hf-bulk-switches');
    const gaLbl = el('label', 'hf-check');
    const gaCb = el('input');
    gaCb.type = 'checkbox';
    gaCb.checked = bulk.generateAudio !== false;
    gaCb.onchange = () => {
      bulk.generateAudio = gaCb.checked;
      for (const r of S.rows) r.generateAudio = bulk.generateAudio;
      save();
    };
    gaLbl.append(gaCb, el('span', '', '原生音频'));

    const optLbl = el('label', 'hf-check');
    const optCb = el('input');
    optCb.type = 'checkbox';
    optCb.checked = bulk.opt !== false;
    optCb.onchange = () => {
      bulk.opt = optCb.checked;
      for (const r of S.rows) r.opt = bulk.opt;
      save();
    };
    optLbl.append(optCb, el('span', '', 'H3/Wan 优化'));

    const applyDurBtn = Tk.btn('应用默认时长到全部行', () => {
      const sec = clampDur(durInp.value, 10);
      bulk.duration = sec;
      for (const r of S.rows) {
        r.duration = sec;
        r.resolution = bulk.resolution;
        if (r.mode !== 'keyframes') r.aspect = bulk.aspect;
        r.generateAudio = bulk.generateAudio;
        r.opt = bulk.opt;
      }
      save();
      render();
      toast(`已同步全部 ${S.rows.length} 行参数`);
    }, 'sm');

    swWrap.append(gaLbl, optLbl, applyDurBtn);
    bulkBar.append(resField, aspField, durField, swWrap);
    body.append(bulkBar);

    body.append(el('p', 'muted small hf-limit-hint', '限制提示：每行最多 10 张图片（单张 ≤30MB，240~8000px）+ 最多 1 个音频（MP3/WAV，2~45秒，≤15MB），时长 2~45 秒整数。'));

    const wrap = el('div', 'table-wrap hf-batch-wrap');
    const tbl = el('table', 'hf-batch-table');
    const thead = el('thead');
    const hr = el('tr');
    for (const [title, w] of [
      ['#', '38px'],
      ['任务名称', '130px'],
      ['参考图 (0~10)', '185px'],
      ['参考音频 (0~1)', '160px'],
      ['时长 (2~45s)', '92px'],
      ['生成词', ''],
      ['操作', '96px']
    ]) {
      const th = el('th', '', title);
      th.scope = 'col';
      if (w) th.style.width = w;
      hr.append(th);
    }
    thead.append(hr);

    const tbody = el('tbody');
    S.rows.forEach((r, idx) => {
      const tr = el('tr');

      const tdNo = el('td', 'hf-num muted', String(idx + 1));
      tr.append(tdNo);

      const tdName = el('td');
      const nInp = el('input');
      nInp.type = 'text';
      nInp.maxLength = 80;
      nInp.value = r.name || '';
      nInp.placeholder = `任务 ${idx + 1}`;
      nInp.setAttribute('aria-label', `第 ${idx + 1} 行任务名称`);
      nInp.onkeydown = e => { if (isIme(e)) return; };
      nInp.oninput = () => { r.name = nInp.value; save(); };
      tdName.append(nInp);
      tr.append(tdName);

      // Images cell (0~10)
      const tdImgs = el('td');
      const imgStrip = el('div', 'hf-row-imgs');
      const imgs = (r.images = Array.isArray(r.images) ? r.images.filter(Boolean) : []);
      imgs.slice(0, 4).forEach((imRec, k) => {
        const chip = el('span', 'hf-row-thumb');
        const im = el('img');
        im.alt = `图${k + 1}`;
        Tk.thumb(imRec.id).then(u => { if (u) im.src = u; });
        const rm = Tk.btn('✕', () => {
          imgs.splice(k, 1);
          save();
          render();
          void dropUnused([imRec.id]);
        }, 'hf-row-x', '移除图片');
        rm.setAttribute('aria-label', '移除图片');
        chip.append(im, rm);
        imgStrip.append(chip);
      });
      if (imgs.length > 4) imgStrip.append(el('span', 'muted small hf-num', `+${imgs.length - 4}`));
      const pickImg = el('input');
      pickImg.type = 'file';
      pickImg.accept = 'image/png,image/jpeg,image/webp,image/gif,image/bmp';
      pickImg.multiple = true;
      pickImg.hidden = true;
      pickImg.onchange = () => {
        if (pickImg.files?.length) void addImagesToHolder(r, pickImg.files, null, MAX_IMAGES);
        pickImg.value = '';
      };
      if (imgs.length < MAX_IMAGES) {
        imgStrip.append(Tk.btn(imgs.length ? `+图(${imgs.length})` : '+选图', () => pickImg.click(), 'sm'));
      }
      tdImgs.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); tdImgs.classList.add('over'); });
      tdImgs.addEventListener('dragleave', () => tdImgs.classList.remove('over'));
      tdImgs.addEventListener('drop', e => {
        e.preventDefault();
        e.stopPropagation();
        tdImgs.classList.remove('over');
        if (e.dataTransfer?.files?.length) void addImagesToHolder(r, e.dataTransfer.files, null, MAX_IMAGES);
      });
      tdImgs.append(imgStrip, pickImg);
      tr.append(tdImgs);

      // Audio cell (0~1)
      const tdAud = el('td');
      const pickAud = el('input');
      pickAud.type = 'file';
      pickAud.accept = '.mp3,.wav,audio/mpeg,audio/wav,audio/x-wav';
      pickAud.hidden = true;
      pickAud.onchange = () => {
        if (pickAud.files?.[0]) void setAudioForHolder(r, pickAud.files[0]);
        pickAud.value = '';
      };
      if (r.audio) {
        const aWrap = el('div', 'hf-row-aud');
        const info = el('span', 'small hf-row-aud-name', `${r.audio.name} (${Number(r.audio.dur || 0).toFixed(1)}s)`);
        info.title = r.audio.name;
        const rmAud = Tk.btn('✕', () => {
          const old = r.audio;
          r.audio = null;
          save();
          render();
          if (old) void dropUnused([old.id]);
        }, 'sm danger', '移除音频');
        rmAud.setAttribute('aria-label', '移除音频');
        aWrap.append(info, rmAud);
        tdAud.append(aWrap);
      } else {
        tdAud.append(Tk.btn('+选音频', () => pickAud.click(), 'sm', '选择 2~45 秒 MP3/WAV（≤15MB）'));
      }
      tdAud.append(pickAud);
      tr.append(tdAud);

      // Duration cell
      const tdDur = el('td');
      const dInp = el('input');
      dInp.type = 'number';
      dInp.min = String(MIN_DUR);
      dInp.max = String(MAX_DUR);
      dInp.step = '1';
      dInp.className = 'hf-num';
      dInp.value = String(r.duration ?? 10);
      dInp.setAttribute('aria-label', `第 ${idx + 1} 行视频时长`);
      dInp.oninput = () => {
        const n = Number(dInp.value);
        if (!Number.isInteger(n) || n < MIN_DUR || n > MAX_DUR) {
          dInp.setAttribute('aria-invalid', 'true');
        } else {
          dInp.removeAttribute('aria-invalid');
          r.duration = n;
          save();
        }
      };
      dInp.onchange = () => {
        r.duration = clampDur(dInp.value, 10);
        dInp.value = String(r.duration);
        dInp.removeAttribute('aria-invalid');
        save();
      };
      tdDur.append(dInp);
      tr.append(tdDur);

      // Prompt cell
      const tdPrompt = el('td');
      const pTa = el('textarea');
      pTa.rows = 2;
      pTa.value = r.prompt || '';
      pTa.placeholder = '提示词（可用 @图片 1 / @音频 1）';
      pTa.setAttribute('aria-label', `第 ${idx + 1} 行生成词`);
      pTa.onkeydown = e => { if (isIme(e)) return; };
      pTa.oninput = () => { r.prompt = pTa.value; save(); };
      tdPrompt.append(pTa);
      tr.append(tdPrompt);

      // Actions cell
      const tdOps = el('td', 'hf-row-ops');
      tdOps.append(
        Tk.btn('复制', () => {
          const copy = clone(r);
          copy.id = uid('hfr_');
          S.rows.splice(idx + 1, 0, copy);
          save();
          render();
        }, 'link'),
        Tk.btn('删', () => {
          const rmIds = idsOfDraft(r);
          S.rows.splice(idx, 1);
          if (!S.rows.length) S.rows.push(blankRow(bulk));
          save();
          render();
          void dropUnused(rmIds);
        }, 'link danger')
      );
      tr.append(tdOps);
      tbody.append(tr);
    });

    tbl.append(thead, tbody);
    wrap.append(tbl);
    body.append(wrap);
    card.append(body);

    const foot = el('div', 'rh-foot');
    foot.append(
      Tk.btn('＋ 新增一行', () => {
        S.rows.push(blankRow(bulk));
        save();
        render();
      }),
      Tk.btn('清空表格', async () => {
        if (!(await Tk.ask(`清空当前批量表格里的 ${S.rows.length} 行？`, '清空', true))) return;
        const oldIds = S.rows.flatMap(idsOfDraft);
        S.rows = [blankRow(bulk)];
        save();
        render();
        void dropUnused(oldIds);
      }),
      el('span', 'grow'),
      Tk.btn('全部加入批次', () => {
        for (let i = 0; i < S.rows.length; i++) {
          const eMap = validateHolder(S.rows[i], `第 ${i + 1} 行：`);
          const firstErr = Object.values(eMap).find(Boolean);
          if (firstErr) return toast(firstErr, true);
        }
        for (const r of S.rows) {
          S.batch.push({ id: uid('hfb_'), mode: r.mode || 'references', draft: clone(r) });
        }
        toast(`已将 ${S.rows.length} 条任务加入制作批次`);
        save();
        render();
      }),
      Tk.btn(submitting ? '提交中…' : `立即提交 ${S.rows.length} 条`, () => {
        void submitDraftList(clone(S.rows), () => {
          const oldIds = S.rows.flatMap(idsOfDraft);
          S.rows = [blankRow(bulk)];
          void dropUnused(oldIds);
        });
      }, 'primary')
    );
    if (submitting) for (const b of foot.querySelectorAll('button')) b.disabled = true;
    card.append(foot);
  }

  function composer() {
    const card = el('div', 'card rh-comp hf-comp' + (editing ? ' editing' : ''));
    const tabs = el('div', 'rh-tabs');
    tabs.append(
      Tk.btn('单条创建', () => {
        if (editing) return toast('请先保存或取消当前编辑', true);
        if (S.view !== 'single') { S.view = 'single'; save(); render(); }
      }, S.view === 'single' ? 'on' : ''),
      Tk.btn('批量表格创建', () => {
        if (editing) return toast('请先保存或取消当前编辑', true);
        if (S.view !== 'batch') { S.view = 'batch'; save(); render(); }
      }, S.view === 'batch' ? 'on' : '')
    );

    const modelWrap = el('div', 'hf-model-wrap');
    const modelLbl = el('label', 'hf-lbl', '生成模型');
    modelLbl.htmlFor = 'hf-model-sel';
    const modelSel = el('select', 'hf-model-sel');
    modelSel.id = 'hf-model-sel';
    modelSel.append(Object.assign(el('option', '', 'Happy Wan (happy_wan)'), { value: 'happy_wan' }));
    modelSel.value = 'happy_wan';
    const modelHint = el('span', 'muted small hf-model-note', '每号免费 1 次 · 720p/480p · 最长 45 秒有声视频');
    modelWrap.append(modelLbl, modelSel, modelHint);
    tabs.append(modelWrap, el('span', 'grow'));

    if (editing) {
      tabs.append(el('span', 'rh-editing', '正在编辑批次里的任务'));
    } else if (S.view === 'single') {
      tabs.append(Tk.btn('清空', clearCurrentDraft, 'ghost sm', '清空当前单条草稿'));
    }
    card.append(tabs);

    if (S.view === 'batch') renderBatchTableComposer(card);
    else renderSingleComposer(card);

    return card;
  }

  function renderSide() {
    const box = $('hf-side');
    if (!box) return;
    box.replaceChildren();

    // Account pool overview card section
    const accts = Array.isArray(Tk.data.hfAccounts) ? Tk.data.hfAccounts : [];
    const stats = Tk.data.hfStats || {};
    const readyN = Number.isFinite(Number(stats.ready))
      ? Number(stats.ready)
      : accts.filter(a => a.status === 'ready' && !a.exhausted && a.enabled !== false).length;
    const rawFree = stats.freeRemainingTotal ?? stats.freeRemaining;
    const freeN = Number.isFinite(Number(rawFree)) ? Number(rawFree) : readyN;
    const exhN = Number.isFinite(Number(stats.exhausted))
      ? Number(stats.exhausted)
      : accts.filter(a => a.exhausted || a.status === 'exhausted').length;
    const notLoggedN = Number.isFinite(Number(stats.notLoggedIn))
      ? Number(stats.notLoggedIn)
      : accts.filter(a => a.status === 'not_logged_in').length;

    const poolCard = el('div', 'hf-pool-box');
    const poolHd = el('div', 'hf-pool-hd');
    poolHd.append(
      el('b', '', 'Higgsfield 账号池'),
      Tk.btn('管理账号', () => {
        Tk.store.set('acctPlat', 'higgsfield');
        Tk.showTab('accounts');
      }, 'link sm')
    );
    const poolStat = el('div', 'small muted hf-num', `可用 ${readyN} 个（剩余 ${freeN} 次） · 已用完 ${exhN} 个 · 未登录 ${notLoggedN} 个`);
    poolCard.append(poolHd, poolStat);
    if (!readyN) {
      poolCard.append(el('div', 'hf-pool-warn small', '当前暂无可用已登录账号：可先提交排队，或到「账号池 · Higgsfield」登录后点「已登录」'));
    }
    box.append(poolCard);

    // Batch queue section
    const head = el('div', 'rh-bh');
    head.append(el('h2', '', '制作批次'), el('span', 'rh-count hf-num', String(S.batch.length)));
    box.append(head);
    if (!S.batch.length) box.append(el('p', 'muted small rh-empty', '还没有待提交的批次任务'));

    const list = el('div', 'rh-blist');
    S.batch.forEach((b, i) => {
      const d = b.draft || {};
      const it = el('div', 'rh-item' + (editing === b.id ? ' editing' : ''));
      const dur = clampDur(d.duration, 10);
      const res = d.resolution === '480p' ? '480p' : '720p';
      it.title = `${b.mode === 'keyframes' ? '首尾帧' : '全能参考'} · ${res} · ${dur}秒\n${d.prompt || ''}`;
      it.draggable = true;
      it.addEventListener('dragstart', e => { dragBatchFrom = i; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/x-hf-batch', String(i)); });
      it.addEventListener('dragover', e => { if (dragBatchFrom != null) { e.preventDefault(); e.stopPropagation(); it.classList.add('over'); } });
      it.addEventListener('dragleave', () => it.classList.remove('over'));
      it.addEventListener('drop', e => {
        if (dragBatchFrom == null) return;
        e.preventDefault();
        e.stopPropagation();
        const [moved] = S.batch.splice(dragBatchFrom, 1);
        S.batch.splice(i, 0, moved);
        dragBatchFrom = null;
        save();
        renderSide();
      });
      it.addEventListener('dragend', () => { dragBatchFrom = null; });

      const ops = el('div', 'rh-iops');
      ops.append(
        Tk.btn('编辑', () => startEdit(b), 'link'),
        Tk.btn('复制', () => { S.batch.splice(i + 1, 0, { id: uid('hfb_'), mode: b.mode, draft: clone(d) }); save(); renderSide(); }, 'link'),
        Tk.btn('删除', () => {
          S.batch.splice(i, 1);
          if (editing === b.id) cancelEdit();
          save();
          render();
          void dropUnused(idsOfDraft(d));
        }, 'link danger')
      );

      const ts = el('div', 'rh-ithumbs');
      const imgs = b.mode === 'keyframes'
        ? [d.startImage, d.endImage].filter(Boolean)
        : (d.images || []).filter(Boolean);
      imgs.slice(0, 3).forEach(t => { const im = el('img'); im.alt = ''; Tk.thumb(t.id).then(u => { if (u) im.src = u; }); ts.append(im); });
      if (!imgs.length) ts.append(el('span', 'rh-ithumb-a', d.audio ? '♪' : '文'));
      if (imgs.length > 3) ts.append(el('span', 'rh-more', `+${imgs.length - 3}`));

      const titleText = (d.name || '').trim() || `任务 ${String(i + 1).padStart(2, '0')}`;
      it.append(ts, el('b', 'rh-iname', `${titleText} (${res}·${dur}s)`), ops);
      list.append(it);
    });
    box.append(list);

    const sub = Tk.btn(S.batch.length ? `全部提交 ${S.batch.length} 个` : '全部提交', () => {
      void submitDraftList(S.batch.map(b => clone(b.draft)), () => {
        S.batch = [];
        if (editing) cancelEdit();
      });
    }, 'primary wide');
    sub.disabled = submitting || !S.batch.length;

    const clr = Tk.btn('清空批次', async () => {
      if (!(await Tk.ask(`清空制作批次里的 ${S.batch.length} 个 Higgsfield 任务？`, '清空', true))) return;
      const oldIds = S.batch.flatMap(b => idsOfDraft(b.draft));
      S.batch = [];
      if (editing) cancelEdit();
      save();
      render();
      void dropUnused(oldIds);
    }, 'wide');
    clr.disabled = !S.batch.length;
    box.append(sub, clr);
  }

  function render() {
    const box = $('higgsfield-create');
    if (!box) return;
    pauseHfAudio();
    S = S || load();
    const grid = el('div', 'create-grid');
    const main = el('div', 'col-main');
    main.append(composer());
    const side = el('aside', 'col-side card rh-side');
    side.id = 'hf-side';
    grid.append(main, side);
    box.replaceChildren(grid);
    renderSide();
  }

  function init() {
    const box = $('higgsfield-create');
    if (!box || box.dataset.ready) return;
    box.dataset.ready = '1';
    box.addEventListener('dragover', e => {
      if (e.dataTransfer?.types?.includes?.('Files')) {
        e.preventDefault();
        e.stopPropagation();
        box.querySelector('.rh-comp')?.classList.add('filedrag');
      }
    });
    box.addEventListener('dragleave', e => {
      if (!box.contains(e.relatedTarget)) box.querySelector('.rh-comp')?.classList.remove('filedrag');
    });
    box.addEventListener('drop', () => box.querySelector('.rh-comp')?.classList.remove('filedrag'), true);
    box.addEventListener('drop', e => {
      if (dragImgSrc != null || dragBatchFrom != null) return;
      const files = [...(e.dataTransfer?.files || [])];
      if (!files.length || S?.view === 'batch') return;
      e.preventDefault();
      e.stopPropagation();
      const d = draft();
      const aud = files.find(isAllowedAudioFile);
      if (aud && d.mode === 'references') void setAudioForHolder(d, aud);
      const imgs = files.filter(f => !isAllowedAudioFile(f) && Tk.maybeImg(f));
      if (imgs.length) {
        if (d.mode === 'keyframes') {
          void setKeyframeImage(d, !d.startImage ? 'startImage' : 'endImage', imgs[0]);
        } else {
          void addImagesToHolder(d, imgs, null, MAX_IMAGES);
        }
      }
    });
    box.addEventListener('paste', e => {
      if (S?.view === 'batch') return;
      const files = [...((e.clipboardData && e.clipboardData.files) || [])].filter(Tk.maybeImg);
      if (!files.length) return;
      e.preventDefault();
      e.stopPropagation();
      const d = draft();
      if (d.mode === 'keyframes') {
        void setKeyframeImage(d, !d.startImage ? 'startImage' : 'endImage', files[0]);
      } else {
        void addImagesToHolder(d, files, null, MAX_IMAGES);
      }
    });
  }

  Tk.renderHfCreate = () => { init(); render(); };
  Tk.refreshHfSide = () => {
    const side = $('hf-side');
    if (!S || !side) return;
    if (side.contains(document.activeElement)) return;
    renderSide();
  };

  Tk.hfRedo = async t => {
    if (!t || !t.id) return;
    init();
    S = S || load();
    if (editing) cancelEdit();

    let payload = null;
    try {
      const r = Tk.sendBg
        ? await Tk.sendBg({ type: 'bam.higgsfield', op: 'redo', id: t.id })
        : await browser.runtime.sendMessage({ type: 'bam.higgsfield', op: 'redo', id: t.id });
      if (r?.ok && r.data) payload = r.data;
    } catch (_) {
      payload = null;
    }

    const mode = (payload?.mode || t.mode || t.draft?.mode) === 'keyframes' ? 'keyframes' : 'references';
    const d = blankDraft(mode);
    d.name = payload?.productName || t.productName || '';
    d.prompt = payload?.prompt ?? t.originalPrompt ?? t.prompt ?? '';
    d.resolution = (payload?.resolution || t.resolution || t.draft?.resolution) === '480p' ? '480p' : '720p';
    d.aspect = mode === 'keyframes' ? 'auto' : (payload?.aspect || t.aspect || t.draft?.aspect || '9:16');
    d.duration = clampDur(payload?.durationSec ?? t.durationSec ?? t.draft?.duration, 10);
    d.generateAudio = (payload?.generateAudio ?? t.draft?.generateAudio) !== false;
    d.opt = (payload?.opt ?? t.draft?.opt) !== false;

    const loadedImages = [];
    if (payload && Array.isArray(payload.assets)) {
      for (const a of payload.assets) {
        if (!a?.blob) continue;
        const f = new File([a.blob], a.name || `图片${(a.slot ?? 0) + 1}.png`, { type: a.type || a.blob.type || 'image/png' });
        const dim = await measureImage(f).catch(() => ({ width: 0, height: 0 }));
        loadedImages.push(await storeImageBlob(f, dim));
      }
    } else {
      const ids = Array.isArray(t.imageIds) && t.imageIds.length ? t.imageIds : (t.imageId ? [t.imageId] : []);
      for (let i = 0; i < Math.min(MAX_IMAGES, ids.length); i++) {
        const rec = await DB.getImage(ids[i]).catch(() => null);
        if (rec?.blob) {
          const f = new File([rec.blob], rec.name || `图片${i + 1}.png`, { type: rec.type || rec.blob.type || 'image/png' });
          const dim = await measureImage(f).catch(() => ({ width: rec.width || 0, height: rec.height || 0 }));
          loadedImages.push(await storeImageBlob(f, dim));
        }
      }
    }

    if (mode === 'keyframes') {
      d.startImage = loadedImages[0] || null;
      d.endImage = loadedImages[1] || null;
    } else {
      d.images = loadedImages.slice(0, MAX_IMAGES);
      const aObj = payload?.audio;
      if (aObj?.blob) {
        const af = new File([aObj.blob], aObj.name || 'audio.wav', { type: aObj.type || aObj.blob.type || 'audio/wav' });
        const dur = Number(aObj.duration || 0) || await measureAudioDuration(af);
        d.audio = await storeAudioBlob(af, dur);
      } else if (t.audioImageId) {
        const arec = await DB.getImage(t.audioImageId).catch(() => null);
        if (arec?.blob) {
          const af = new File([arec.blob], arec.name || 'audio.wav', { type: arec.type || arec.blob.type || 'audio/wav' });
          const dur = Number(arec.duration || t.audioDuration || 0) || await measureAudioDuration(af);
          d.audio = await storeAudioBlob(af, dur);
        }
      }
    }

    const oldIds = idsOfDraft(S.drafts[mode]);
    S.view = 'single';
    S.mode = mode;
    S.drafts[mode] = d;
    errors = { duration: '', images: '', audio: '', keyframes: '', prompt: '', tts: '' };
    save();
    Tk.store.set('createPlat', 'higgsfield');
    Tk.showTab('create');
    if (Tk.showHfCreate) Tk.showHfCreate();
    render();
    void dropUnused(oldIds);
    toast('已载入到 Higgsfield 新建任务，修改后可点「立即生成」');
  };

  Tk.createModules = Tk.createModules || {};
  Tk.createModules.higgsfield = {
    render: Tk.renderHfCreate,
    refreshSide: Tk.refreshHfSide,
    redo: Tk.hfRedo
  };
})();
