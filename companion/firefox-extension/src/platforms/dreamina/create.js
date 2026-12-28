/* 新建任务模块 · Dreamina（Seedance 2.6 Flash / Seedance 2.0 Fast 双模型：极简左栏 + 统一右侧制作批次，0~10/9 参考图 + 可选音频 / TTS） */
(() => {
  'use strict';
  const { $, el, toast } = Tk;
  const DB = window.BAMFlowDB;
  const meta = () => window.BAMDreaminaMeta || window.BAMPlatforms?.dreamina?.meta;

  const STORAGE_KEY = 'dmCreateV1', TTS_STORE_KEY = 'dmTtsV1';
  const MAX_IMG_BYTES = 30 * 1048576, MAX_AUDIO_BYTES = 15 * 1048576;
  const ASPECTS = ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9'];
  const ALL_RESOLUTIONS = ['720p', '480p', '1080p', '2k', '4k'];
  const DEFAULT_MODEL = 'seedance_26_flash';
  const MODEL_OPTIONS = [
    { id: 'seedance_26_flash', label: 'Seedance 2.6 Flash' },
    { id: 'seedance_20_fast', label: 'Seedance 2.0 Fast' }
  ];
  const FALLBACK_SPECS = {
    seedance_26_flash: { id: 'seedance_26_flash', shortName: 'Seedance 2.6 Flash', resolutions: ['720p', '1080p'], minDuration: 4, maxDuration: 30, maxImages: 10, maxPromptLength: 15000 },
    seedance_20_fast: { id: 'seedance_20_fast', shortName: 'Seedance 2.0 Fast', resolutions: ALL_RESOLUTIONS, minDuration: 4, maxDuration: 15, maxImages: 9, maxPromptLength: 5000 }
  };

  const uid = p => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  const isIme = e => !!(e && (e.isComposing || e.keyCode === 229));
  const byName = (a, b) => Tk.natural(a.name || '', b.name || '');
  const normModel = v => {
    const m = meta();
    if (m?.normalizeModel) {
      try { return m.normalizeModel(v); } catch (_) { return m.DEFAULT_MODEL || DEFAULT_MODEL; }
    }
    return v === 'seedance_20_fast' ? 'seedance_20_fast' : DEFAULT_MODEL;
  };
  const specOf = modelId => {
    const id = normModel(modelId);
    const m = meta();
    if (m?.getModelSpec) return m.getModelSpec(id);
    return FALLBACK_SPECS[id] || FALLBACK_SPECS[DEFAULT_MODEL];
  };
  const clampDur = (v, fb = 5, modelId = DEFAULT_MODEL) => {
    const sp = specOf(modelId);
    const minD = Number(sp.minDuration || 4), maxD = Number(sp.maxDuration || 15);
    return Number.isFinite(Number(v)) ? Math.max(minD, Math.min(maxD, Math.round(Number(v)))) : Math.max(minD, Math.min(maxD, fb));
  };
  const normAspect = v => (ASPECTS.includes(v) ? v : '9:16');
  const normRes = (v, modelId = DEFAULT_MODEL) => {
    const sp = specOf(modelId);
    const allowed = Array.isArray(sp.resolutions) && sp.resolutions.length ? sp.resolutions : ALL_RESOLUTIONS;
    return allowed.includes(v) ? v : (sp.defaultResolution || '720p');
  };
  const blank = (modelId = DEFAULT_MODEL) => {
    const mid = normModel(modelId);
    return { name: '', model: mid, unlimited: false, resolution: '720p', aspect: '9:16', duration: 5, copies: 1, opt: false, prompt: '', images: [], audio: null };
  };

  function normDraft(raw) {
    const mid = normModel(raw?.model);
    const sp = specOf(mid);
    const d = Object.assign(blank(mid), raw || {});
    d.model = mid;
    d.unlimited = false;
    d.resolution = normRes(d.resolution, mid);
    d.aspect = normAspect(d.aspect);
    d.duration = clampDur(d.duration, 5, mid);
    d.copies = 1;
    d.opt = false;
    d.images = Array.isArray(d.images) ? d.images.slice(0, Number(sp.maxImages || 10)) : [];
    return d;
  }

  let S = null, editing = null, submitting = false, dragSrc = null, dragFrom = null;
  let audioUrlCache = { id: '', url: '' };
  const clearAudioUrlCache = () => {
    if (audioUrlCache.url) { try { URL.revokeObjectURL(audioUrlCache.url); } catch (_) {} }
    audioUrlCache = { id: '', url: '' };
  };
  window.addEventListener?.('unload', clearAudioUrlCache);
  const clone = o => JSON.parse(JSON.stringify(o));
  const load = () => {
    const raw = Tk.store.get(STORAGE_KEY, null);
    const batch = Array.isArray(raw?.batch)
      ? raw.batch.filter(Boolean).map(b => ({ id: String(b.id || uid('dmb_')), draft: normDraft(b.draft || b) }))
      : [];
    return { draft: normDraft(raw?.draft || raw), batch };
  };
  const save = () => { if (S) Tk.store.set(STORAGE_KEY, S); };
  const draft = () => (S.draft = normDraft(S.draft));
  const idsOf = d => (!d ? [] : [...(d.images || []), d.audio].filter(Boolean).map(x => x.id));
  async function dropUnused(ids) {
    const keep = new Set([
      ...idsOf(S?.draft),
      ...((S?.batch || []).flatMap(b => idsOf(b?.draft)))
    ]);
    for (const id of ids || []) if (id && !keep.has(id)) try { await DB.deleteImage(id); } catch (_) {}
  }
  async function bindThumb(im, id) {
    try { const u = await Tk.thumb(id); if (u) im.src = u; } catch (_) {}
  }
  async function bindAudioSrc(player, audioId) {
    if (audioUrlCache.id === audioId && audioUrlCache.url) { player.src = audioUrlCache.url; return; }
    clearAudioUrlCache();
    try {
      const rec = await DB.getImage(audioId);
      if (!rec?.blob || S?.draft?.audio?.id !== audioId) return;
      const url = URL.createObjectURL(rec.blob);
      audioUrlCache = { id: audioId, url };
      player.src = url;
    } catch (_) {}
  }

  function injectCss() {
    if ($('dm-create-css')) return;
    const st = el('style');
    st.id = 'dm-create-css';
    st.textContent = `
      #dreamina-create .create-grid{margin-top:0}
      #dreamina-create.dragging .rh-tile:not(.lift){border-color:var(--accent-line)}
      .dm-unlim{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 10px;border:1px solid var(--line);border-radius:8px;background:var(--card);font-size:12.5px;cursor:pointer;user-select:none;white-space:nowrap}
      .dm-unlim input{width:auto;margin:0;cursor:pointer}
    `;
    document.head.append(st);
  }

  function filePick(accept, multiple, onPick) {
    const p = el('input');
    p.type = 'file'; p.accept = accept; p.multiple = !!multiple; p.hidden = true;
    p.onchange = () => { if (p.files?.length) onPick(p.files); p.value = ''; };
    return p;
  }

  function wireDrop(node, onDrop) {
    node.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); node.classList.add('over'); });
    node.addEventListener('dragleave', () => node.classList.remove('over'));
    node.addEventListener('drop', e => { e.preventDefault(); e.stopPropagation(); node.classList.remove('over'); onDrop(e); });
  }

  function isAllowedAudio(f) {
    if (!f) return false;
    const n = String(f.name || '').toLowerCase(), t = String(f.type || '').toLowerCase();
    return /\.(mp3|wav)$/i.test(n) || ['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/wave'].includes(t);
  }

  async function measureAudioDur(file) {
    const url = URL.createObjectURL(file);
    let dur = 0;
    try {
      dur = await new Promise(res => {
        const au = new Audio(); let done = false;
        const fin = v => { if (!done) { done = true; res(Number.isFinite(v) && v > 0 ? v : 0); } };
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
        const dec = await ctx.decodeAudioData((await file.arrayBuffer()).slice(0));
        if (dec && Number.isFinite(dec.duration)) return dec.duration;
      } catch (_) {} finally { try { await ctx.close?.(); } catch (_) {} }
    }
    return 0;
  }

  async function putImage(f) {
    const id = uid('dm_img_'), type = f.type || 'image/png';
    await DB.putImage({ id, name: f.name, nameRaw: f.name, type, blob: f, createdAt: Date.now() });
    return { id, name: f.name, type };
  }

  async function putAudio(f, dur) {
    const id = uid('dm_aud_'), name = f.name || 'audio.wav';
    const type = f.type || (/\.wav$/i.test(name) ? 'audio/wav' : 'audio/mpeg');
    await DB.putImage({ id, name, nameRaw: name, type, duration: dur, blob: f, createdAt: Date.now() });
    return { id, name, type, dur };
  }

  async function fillImages(list, files, from) {
    const { ok: imgs, bad } = await Tk.prepImages(files);
    imgs.sort(byName);
    Tk.imgFail(bad);
    if (!imgs.length) { if (!bad.length) toast('请放入有效图片（JPG / PNG / WEBP）', true); return; }
    const maxImgs = Number(specOf(draft().model).maxImages || 10);
    const first = (list.findIndex(x => !x) + 1 || list.length + 1) - 1;
    let i = from == null ? first : from;
    if (from != null && !list[from] && first < from) i = first;
    const old = [];
    for (const f of imgs) {
      if (f.size > MAX_IMG_BYTES) { toast(`${f.name} 超过 30MB 上限`, true); continue; }
      if (i >= maxImgs) { toast(`最多 ${maxImgs} 张参考图`, true); break; }
      if (list[i]) old.push(list[i].id);
      list[i++] = await putImage(f);
    }
    for (let k = 0; k < list.length; k++) if (list[k] === undefined) list[k] = null;
    save(); render(); void dropUnused(old);
  }

  async function setAudio(d, file) {
    if (!isAllowedAudio(file)) return toast('仅支持 MP3 / WAV 音频', true);
    if (file.size > MAX_AUDIO_BYTES) return toast('音频超过 15MB 上限', true);
    const dur = await measureAudioDur(file), old = d.audio;
    clearAudioUrlCache();
    d.audio = await putAudio(file, dur > 0 ? +dur.toFixed(2) : 0);
    if (dur > 0) d.duration = clampDur(Math.ceil(dur), d.duration || 5, d.model);
    save(); render();
    if (old) void dropUnused([old.id]);
  }

  function moveTo(list, i) {
    if (!dragSrc) return false;
    const { list: L, i: a } = dragSrc;
    dragSrc = null;
    if (L === list && a === i) return true;
    [list[i], L[a]] = [L[a] || null, list[i] || null];
    for (let k = 0; k < list.length; k++) if (list[k] === undefined) list[k] = null;
    save(); render(); return true;
  }

  function tile(list, i) {
    const v = list[i], box = el('div', 'rh-tile' + (v ? ' has' : ''));
    box.title = v ? v.name : '';
    const pick = filePick('image/png,image/jpeg,image/webp', true, files => { void fillImages(list, files, i); });
    if (v) {
      const im = el('img'); im.alt = v.name; im.draggable = false;
      void bindThumb(im, v.id);
      box.append(im);
    } else box.append(el('span', 'rh-add', '+'));
    box.append(el('span', 'rh-tag', `图 ${i + 1}`));
    box.onclick = () => pick.click();
    box.draggable = !!v;
    box.addEventListener('dragstart', e => {
      dragSrc = { list, i };
      e.dataTransfer.setData('text/x-dm-tile', '1'); e.dataTransfer.effectAllowed = 'move';
      box.classList.add('lift'); $('dreamina-create')?.classList.add('dragging');
    });
    box.addEventListener('dragend', () => {
      box.classList.remove('lift'); $('dreamina-create')?.classList.remove('dragging');
      setTimeout(() => { dragSrc = null; }, 0);
    });
    wireDrop(box, e => { if (!moveTo(list, i) && e.dataTransfer?.files?.length) void fillImages(list, e.dataTransfer.files, i); });
    if (v) box.append(Tk.btn('✕', e => { e.stopPropagation(); list[i] = null; save(); render(); void dropUnused([v.id]); }, 'rh-x', '移除'));
    box.append(pick);
    return box;
  }

  function segStrip(list, modelId) {
    const maxImgs = Number(specOf(modelId).maxImages || 10);
    const filled = list.reduce((n, x, k) => (x ? k + 1 : n), 0), n = Math.min(maxImgs, Math.max(3, filled));
    const row = el('div', 'rh-grid3');
    for (let i = 0; i < n; i++) row.append(tile(list, i));
    if (filled >= n && n < maxImgs) {
      const more = el('button', 'rh-more-tile', '+'); more.type = 'button'; more.title = '再加参考图';
      const pick = filePick('image/png,image/jpeg,image/webp', true, files => { void fillImages(list, files, n); });
      more.onclick = () => pick.click();
      wireDrop(more, e => { if (!moveTo(list, n) && e.dataTransfer?.files?.length) void fillImages(list, e.dataTransfer.files, n); });
      row.append(more, pick);
    }
    return row;
  }

  const pauseDmAudio = () => { $('dreamina-create')?.querySelectorAll('audio').forEach(a => { try { a.pause(); } catch (_) {} }); };
  if (Tk.onClosePopovers) Tk.onClosePopovers(pauseDmAudio);

  function openTtsModal(d) {
    const T = window.BAMTts; if (!T) return;
    const last = Tk.store.get(TTS_STORE_KEY, {}) || {}, mask = el('div', 'ask-mask'), box = el('div', 'rh-tts');
    let busy = false, resultBlob = null, resultUrl = '', au = null;
    const close = () => {
      if (busy) return;
      if (au) { try { au.pause(); au.removeAttribute('src'); } catch (_) {} }
      if (resultUrl) URL.revokeObjectURL(resultUrl);
      mask.remove(); document.removeEventListener('keydown', onEsc, true);
    };
    const onEsc = e => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
    const head = el('div', 'rh-tts-head'); head.append(el('b', '', '文字配音'), Tk.btn('✕', close, 'rh-tts-x', '关闭（Esc）'));
    const lang = el('select'), voice = el('select'), vDesc = el('div', 'rh-tts-desc');
    for (const l of T.LANGUAGES) lang.append(Object.assign(el('option', '', l.name), { value: l.id }));
    lang.value = T.LANGUAGES.some(l => l.id === last.language) ? last.language : 'vi';
    for (const [id, g, desc] of T.VOICES) voice.append(Object.assign(el('option', '', `${g} · ${desc}（${id}）`), { value: id }));
    voice.value = T.VOICES.some(v => v[0] === last.voice) ? last.voice : 'Erinome';
    const mkField = (lbl, ctl, side) => {
      const f = el('div', 'rh-tts-f'), h = el('div', 'rh-tts-fh');
      h.append(el('span', '', lbl)); if (side) h.append(side); f.append(h, ctl); return f;
    };
    const pick = el('div', 'rh-tts-pick'), vf = mkField('音色', voice); vf.append(vDesc); pick.append(mkField('语言', lang), vf);
    const text = el('textarea', 'rh-tts-text'), style = el('textarea', 'rh-tts-style'), count = el('span', 'rh-tts-count');
    text.rows = 6; text.maxLength = 50000; text.spellcheck = false; text.placeholder = '输入需要配音的文字'; text.value = last.text || '';
    style.rows = 3; style.maxLength = 2500; style.spellcheck = false; style.placeholder = '风格提示（选填）'; style.value = last.style || '';
    const clr = Tk.btn('清空', () => { text.value = ''; sync(); text.focus(); }, 'rh-tts-link');
    const side = el('span', 'rh-tts-side'); side.append(count, clr);
    const remember = () => Tk.store.set(TTS_STORE_KEY, { language: lang.value, voice: voice.value, text: text.value, style: style.value });
    const sync = () => { count.textContent = text.value.length ? `${text.value.length} 字` : ''; clr.hidden = !text.value; remember(); };
    const syncDesc = () => { vDesc.textContent = T.DETAILS?.[voice.value] || ''; };
    lang.onchange = voice.onchange = () => { syncDesc(); remember(); };
    text.oninput = style.oninput = sync; syncDesc(); sync();

    const out = el('div', 'rh-tts-out'); out.hidden = true;
    const foot = el('div', 'rh-tts-foot'), useBtn = Tk.btn('使用这段音频', async () => {
      if (!resultBlob) return;
      const file = new File([resultBlob], `TTS-${voice.value}-${Date.now()}.wav`, { type: 'audio/wav' });
      close(); await setAudio(d, file);
    }, 'primary');
    useBtn.hidden = true;
    const genBtn = Tk.btn('生成配音', async () => {
      if (!text.value.trim()) { toast('请填写要朗读的文字', true); text.focus(); return; }
      busy = true; genBtn.disabled = useBtn.disabled = true; genBtn.textContent = '生成中…'; box.classList.add('busy');
      try {
        const r = await browser.runtime.sendMessage({ type: 'bam.gemini', op: 'tts', text: text.value, style: style.value, language: lang.value, voice: voice.value });
        if (!r?.ok || !r.data) throw Error(r?.error || 'TTS 生成失败');
        if (au) { try { au.pause(); au.removeAttribute('src'); } catch (_) {} }
        if (resultUrl) URL.revokeObjectURL(resultUrl);
        resultBlob = r.data; resultUrl = URL.createObjectURL(resultBlob);
        au = new Audio(resultUrl); au.controls = true; au.style.width = '100%';
        out.replaceChildren(au); out.hidden = false;
      } catch (e) { toast(e.message || String(e), true); }
      finally {
        busy = false; genBtn.disabled = useBtn.disabled = false; box.classList.remove('busy');
        genBtn.textContent = resultBlob ? '重新生成' : '生成配音'; genBtn.className = resultBlob ? '' : 'primary'; useBtn.hidden = !resultBlob;
      }
    }, 'primary');
    foot.append(el('span', 'grow'), genBtn, useBtn);
    const body = el('div', 'rh-tts-body'); body.append(pick, mkField('台词', text, side), mkField('风格', style), out);
    box.append(head, body, foot); mask.append(box);
    mask.addEventListener('click', e => { if (e.target === mask) close(); });
    document.addEventListener('keydown', onEsc, true); document.body.append(mask); text.focus();
  }

  function audioBox(d) {
    const box = el('div', 'rh-audio' + (d.audio ? ' has' : ''));
    const pick = filePick('.mp3,.wav,audio/mpeg,audio/wav,audio/x-wav', false, files => { void setAudio(d, files[0]); });
    wireDrop(box, e => { if (e.dataTransfer?.files?.[0]) void setAudio(d, e.dataTransfer.files[0]); });
    if (d.audio) {
      const player = el('audio'); player.preload = 'none';
      void bindAudioSrc(player, d.audio.id);
      const play = Tk.btn('▶', async () => {
        if (player.paused) { pauseDmAudio(); try { await player.play(); } catch (_) {} }
        else player.pause();
      }, 'rh-play', '试听');
      player.onplay = () => { play.textContent = '❚❚'; };
      player.onpause = player.onended = () => { play.textContent = '▶'; };
      const dur = Number(d.audio.dur || 0), info = el('div', 'rh-ainfo');
      info.append(el('b', '', d.audio.name || '音频'), el('small', 'muted', dur ? `${dur.toFixed(1)} 秒` : ''));
      const ops = el('div', 'rh-aops');
      ops.append(
        Tk.btn('更换', () => pick.click(), 'sm'),
        Tk.btn('移除', () => { const old = d.audio; d.audio = null; clearAudioUrlCache(); save(); render(); if (old) void dropUnused([old.id]); }, 'sm danger')
      );
      box.append(play, info, ops, player);
    } else {
      clearAudioUrlCache();
      const add = el('div', 'rh-aempty');
      add.append(el('span', 'rh-note-ico', '♪'), el('span', '', '放入音频（选填）'));
      add.onclick = () => pick.click();
      box.append(add);
      if (window.BAMTts) box.append(Tk.btn('文字配音', () => openTtsModal(d), 'sm'));
    }
    box.append(pick);
    return box;
  }

  function stepper(obj, key, min, max, unit) {
    const box = el('div', 'rh-step'), v = el('input');
    v.type = 'number'; v.min = String(min); v.max = String(max); v.step = '1'; v.value = String(obj[key]);
    const set = n => { obj[key] = Number.isFinite(Number(n)) ? Math.max(min, Math.min(max, Math.round(Number(n)))) : min; v.value = String(obj[key]); save(); };
    v.onchange = () => set(v.value);
    box.append(Tk.btn('−', () => set(obj[key] - 1)), v);
    if (unit) box.append(el('span', 'muted', unit));
    box.append(Tk.btn('+', () => set(obj[key] + 1)));
    return box;
  }

  const pf = (lbl, ctl) => { const f = el('div', 'rh-pf'); f.append(el('span', 'muted', lbl), ctl); return f; };
  function clearDraft() { const old = idsOf(draft()); clearAudioUrlCache(); S.draft = blank(); save(); render(); void dropUnused(old); }

  function headRow(d) {
    const sp = specOf(d.model);
    const allowedRes = Array.isArray(sp.resolutions) && sp.resolutions.length ? sp.resolutions : ALL_RESOLUTIONS;
    const minD = Number(sp.minDuration || 4), maxD = Number(sp.maxDuration || 15);
    const row = el('div', 'rh-head');
    const name = el('input', 'rh-name');
    name.id = 'dm-task-name'; name.type = 'text'; name.maxLength = 80; name.placeholder = '任务名称（选填）'; name.value = d.name || '';
    name.onkeydown = e => { if (isIme(e)) return; };
    name.oninput = () => { d.name = name.value; save(); };

    const ps = el('div', 'rh-hparams');
    const modelSel = el('select', 'rh-asel'); modelSel.id = 'dm-model';
    for (const opt of MODEL_OPTIONS) modelSel.append(Object.assign(el('option', '', opt.label), { value: opt.id }));
    modelSel.value = normModel(d.model);
    modelSel.onchange = () => {
      const nextModel = normModel(modelSel.value);
      const nextSpec = specOf(nextModel);
      const oldImgs = (d.images || []).slice(Number(nextSpec.maxImages || 10)).filter(Boolean).map(x => x.id);
      d.model = nextModel;
      d.resolution = normRes(d.resolution, nextModel);
      d.duration = clampDur(d.duration, 5, nextModel);
      d.images = (d.images || []).slice(0, Number(nextSpec.maxImages || 10));
      save(); render();
      if (oldImgs.length) void dropUnused(oldImgs);
    };
    ps.append(pf('模型', modelSel));

    const resSel = el('select', 'rh-asel'); resSel.id = 'dm-resolution';
    for (const r of allowedRes) resSel.append(Object.assign(el('option', '', r), { value: r }));
    resSel.value = normRes(d.resolution, d.model);
    resSel.onchange = () => { d.resolution = normRes(resSel.value, d.model); save(); };
    ps.append(pf('分辨率', resSel));

    d.duration = clampDur(d.duration, 5, d.model);
    ps.append(pf('时长', stepper(d, 'duration', minD, maxD, '秒')));
    const aspSel = el('select', 'rh-asel'); aspSel.id = 'dm-aspect';
    for (const a of ASPECTS) aspSel.append(Object.assign(el('option', '', a), { value: a }));
    aspSel.value = normAspect(d.aspect);
    aspSel.onchange = () => { d.aspect = normAspect(aspSel.value); save(); };
    ps.append(pf('比例', aspSel), Tk.btn('清空', clearDraft, 'ghost sm'));
    row.append(name, ps);
    return row;
  }

  function promptBox(d) {
    const sp = specOf(d.model);
    const wrap = el('div', 'rh-pwrap'), ta = el('textarea', 'rh-prompt'), count = el('span', 'rh-pcount');
    ta.id = 'dm-prompt'; ta.maxLength = Number(sp.maxPromptLength || 15000); ta.placeholder = '生成词'; ta.value = d.prompt || '';
    const mark = () => { const len = ta.value.length; wrap.classList.toggle('has', len > 0); count.textContent = len ? `${len} 字` : ''; };
    const clr = Tk.btn('清空', () => { d.prompt = ''; ta.value = ''; save(); mark(); ta.focus(); }, 'rh-pclear', '清空生成词');
    ta.onkeydown = e => { if (isIme(e)) return; };
    ta.oninput = () => { d.prompt = ta.value; save(); mark(); };
    const bar = el('div', 'rh-pbar'); bar.append(count, el('span', 'grow'), clr);
    wrap.append(ta, bar); mark();
    return wrap;
  }

  function buildSubmitItem(rawDraft, idx) {
    const d = normDraft(rawDraft), m = meta(), sp = specOf(d.model), dur = Number(d.duration);
    const minD = Number(sp.minDuration || 4), maxD = Number(sp.maxDuration || 15);
    const maxImgs = Number(sp.maxImages || 10);
    if (!Number.isInteger(dur) || dur < minD || dur > maxD) throw Error(`时长须为 ${minD}~${maxD} 秒整数`);
    const imgs = (d.images || []).filter(Boolean).slice(0, maxImgs), rawPrompt = String(d.prompt || '').trim();
    if (!rawPrompt) throw Error('请填写生成词');
    const maxLen = Number(sp.maxPromptLength || 5000);
    if (rawPrompt.length > maxLen) throw Error(`生成词超出 ${maxLen} 字上限`);
    const unlimited = false, resolution = normRes(d.resolution, d.model);
    const aspect = normAspect(d.aspect), duration = clampDur(d.duration, 5, d.model);
    const taskName = String(d.name || '').trim() || `DM_${String(idx + 1).padStart(2, '0')}`;
    const prompt = m?.normalizePromptMentions ? m.normalizePromptMentions(rawPrompt, d.model) : rawPrompt;
    return {
      name: taskName, productName: taskName, model: d.model, unlimited, resolution, aspect, aspectRatio: aspect,
      duration, durationSec: duration, copies: 1, opt: false, prompt,
      imageIds: imgs.map(x => x.id), imageId: imgs[0]?.id || '', images: imgs.map(x => ({ id: x.id, name: x.name })),
      imageName: imgs.length ? (imgs.length === 1 ? imgs[0].name : `${imgs.length}张图`) + (d.audio ? '+音频' : '') : (d.audio ? `音频(${d.audio.name})` : '文生视频'),
      ...(d.audio ? { audioId: d.audio.id, audioImageId: d.audio.id, audioName: d.audio.name, audioDuration: Number(d.audio.dur || 0) } : {})
    };
  }

  function addToBatch() {
    const d = normDraft(draft());
    try { buildSubmitItem(d, S.batch.length); } catch (e) { return toast(e.message || String(e), true); }
    if (editing) {
      const idx = S.batch.findIndex(b => b.id === editing);
      if (idx >= 0) S.batch[idx].draft = clone(d);
      editing = null;
      const keep = Tk.store.get('dmKeepDraft', null);
      S.draft = normDraft(keep || blank(d.model));
      Tk.store.set('dmKeepDraft', null);
      clearAudioUrlCache();
      save(); render();
      return toast('已保存修改');
    }
    S.batch.push({ id: uid('dmb_'), draft: clone(d) });
    S.draft = normDraft({ ...blank(d.model), unlimited: d.unlimited, resolution: d.resolution, aspect: d.aspect, duration: d.duration });
    clearAudioUrlCache();
    save(); render();
    toast(`已加入制作批次（共 ${S.batch.length} 个）`);
  }

  function startEdit(b) {
    if (!b) return;
    if (!editing) Tk.store.set('dmKeepDraft', S.draft || null);
    editing = b.id;
    clearAudioUrlCache();
    S.draft = normDraft(clone(b.draft));
    save(); render();
  }

  function cancelEdit() {
    if (!editing) return;
    editing = null;
    clearAudioUrlCache();
    S.draft = normDraft(Tk.store.get('dmKeepDraft', null) || blank());
    Tk.store.set('dmKeepDraft', null);
    save(); render();
  }

  async function submitItems(entries, fromBatch) {
    if (submitting || !entries?.length) return;
    const items = [];
    for (let i = 0; i < entries.length; i++) {
      try {
        items.push(buildSubmitItem(entries[i].draft || entries[i], i));
      } catch (e) {
        return toast(entries.length > 1 ? `第 ${i + 1} 条：${e.message || e}` : (e.message || String(e)), true);
      }
    }
    submitting = true; render();
    try {
      const first = items[0];
      const msg = {
        type: 'bam.dreamina', op: 'add', platform: 'dreamina', model: first.model,
        batchName: `DM_${Tk.defaultBatch()}`,
        settings: { model: first.model, unlimited: first.unlimited, resolution: first.resolution, aspect: first.aspect, duration: first.duration, copies: 1, opt: false },
        items
      };
      const r = Tk.sendBg ? await Tk.sendBg(msg) : await browser.runtime.sendMessage(msg);
      if (!r?.ok) throw Error(r?.error || '提交 Dreamina 任务失败');
      if (fromBatch) {
        const submittedIds = new Set(entries.map(e => e.id).filter(Boolean));
        S.batch = S.batch.filter(b => !submittedIds.has(b.id));
        if (editing && submittedIds.has(editing)) cancelEdit();
      } else {
        draft().name = '';
      }
      save();
      toast(items.length > 1 ? `已提交 ${items.length} 个 Dreamina 任务` : '已提交 Dreamina 任务');
      await Tk.refresh(); if (Tk.expandBatch) Tk.expandBatch(); Tk.showTab('queue');
    } catch (err) {
      toast('提交失败：' + (err.message || String(err)), true);
    } finally { submitting = false; render(); }
  }

  async function submitCurrent() {
    await submitItems([{ draft: draft() }], false);
  }

  function composer() {
    const d = draft(), card = el('div', 'card rh-comp'), body = el('div', 'rh-cbody'), pair = el('div', 'rh-seg-b rh-multi'), foot = el('div', 'rh-foot');
    pair.append(segStrip(d.images, d.model), promptBox(d));
    body.append(pair, audioBox(d));
    if (editing) {
      foot.append(el('span', 'grow'), Tk.btn('取消', cancelEdit), Tk.btn('保存修改', addToBatch, 'primary'));
    } else {
      foot.append(
        el('span', 'grow'),
        Tk.btn('加入批次', addToBatch),
        Tk.btn(submitting ? '提交中…' : '立即生成', () => { void submitCurrent(); }, 'primary')
      );
    }
    if (submitting) for (const b of foot.querySelectorAll('button')) b.disabled = true;
    card.append(headRow(d), body, foot);
    return card;
  }

  function renderBatch() {
    const box = $('dm-side');
    if (!box) return;
    box.replaceChildren();
    const head = el('div', 'rh-bh');
    head.append(el('h2', '', '制作批次'), el('span', 'rh-count', String(S.batch.length)));
    box.append(head);
    if (!S.batch.length) box.append(el('p', 'muted small rh-empty', '还没有待生成的任务'));

    const list = el('div', 'rh-blist');
    S.batch.forEach((b, i) => {
      const d = b.draft;
      const it = el('div', 'rh-item' + (editing === b.id ? ' editing' : ''));
      const imgs = (d.images || []).filter(Boolean);
      const previewText = String(d.prompt || '').trim().replace(/\s+/g, ' ');
      const sp = specOf(d.model);
      it.title = `${sp.shortName || d.model} · ${clampDur(d.duration, 5, d.model)}秒 · ${normAspect(d.aspect)} · ${normRes(d.resolution, d.model)}` + (previewText ? `\n${previewText.slice(0, 120)}` : '');
      it.draggable = true;
      it.addEventListener('dragstart', e => {
        dragFrom = i;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/x-rh-item', String(i));
      });
      it.addEventListener('dragover', e => {
        if (dragFrom != null) { e.preventDefault(); e.stopPropagation(); it.classList.add('over'); }
      });
      it.addEventListener('dragleave', () => it.classList.remove('over'));
      it.addEventListener('drop', e => {
        if (dragFrom == null) return;
        e.preventDefault(); e.stopPropagation();
        const [x] = S.batch.splice(dragFrom, 1);
        S.batch.splice(i, 0, x);
        dragFrom = null;
        save(); renderBatch();
      });
      it.addEventListener('dragend', () => { dragFrom = null; });

      const ops = el('div', 'rh-iops');
      ops.append(
        Tk.btn('编辑', () => startEdit(b), 'link'),
        Tk.btn('复制', () => {
          S.batch.splice(i + 1, 0, { id: uid('dmb_'), draft: normDraft(clone(d)) });
          save(); renderBatch();
        }, 'link'),
        Tk.btn('删除', () => {
          S.batch.splice(i, 1);
          if (editing === b.id) cancelEdit();
          save(); render(); void dropUnused(idsOf(d));
        }, 'link danger')
      );

      const ts = el('div', 'rh-ithumbs');
      imgs.slice(0, 3).forEach(t => {
        const im = el('img');
        void bindThumb(im, t.id);
        ts.append(im);
      });
      if (!imgs.length) ts.append(el('span', 'rh-ithumb-a', d.audio ? '♪' : '文'));
      if (imgs.length > 3) ts.append(el('span', 'rh-more', `+${imgs.length - 3}`));

      const displayName = String(d.name || '').trim() || previewText.slice(0, 20) || `任务 ${String(i + 1).padStart(2, '0')}`;
      it.append(ts, el('b', 'rh-iname', displayName), ops);
      list.append(it);
    });
    box.append(list);

    const sub = Tk.btn(S.batch.length ? `全部提交 ${S.batch.length} 个` : '全部提交', () => { void submitItems(clone(S.batch), true); }, 'primary wide');
    sub.disabled = submitting || !S.batch.length;
    const clr = Tk.btn('清空批次', async () => {
      if (!(await Tk.ask(`清空制作批次里的 ${S.batch.length} 个任务？`, '清空', true))) return;
      const ids = S.batch.flatMap(b => idsOf(b.draft));
      S.batch = [];
      if (editing) cancelEdit();
      save(); render(); void dropUnused(ids);
    }, 'wide');
    clr.disabled = !S.batch.length;
    box.append(sub, clr);
  }

  function render() {
    const box = $('dreamina-create'); if (!box) return;
    pauseDmAudio(); S = S || load();
    const grid2 = el('div', 'create-grid'), main = el('div', 'col-main');
    main.append(composer());
    const side = el('aside', 'col-side card rh-side');
    side.id = 'dm-side';
    grid2.append(main, side);
    box.replaceChildren(grid2);
    renderBatch();
  }

  function extractPasteImages(dt) {
    if (!dt) return [];
    const direct = [...(dt.files || [])].filter(Tk.maybeImg);
    return direct.length ? direct : [...(dt.items || [])].map(i => (i?.kind === 'file' ? i.getAsFile?.() : null)).filter(f => f && Tk.maybeImg(f));
  }

  function init() {
    injectCss();
    const box = $('dreamina-create');
    if (!box || box.dataset.ready) return;
    box.dataset.ready = '1';
    const comp = () => box.querySelector('.rh-comp');
    box.addEventListener('dragover', e => { if (e.dataTransfer?.types?.includes?.('Files')) { e.preventDefault(); e.stopPropagation(); comp()?.classList.add('filedrag'); } });
    box.addEventListener('dragleave', e => { if (!box.contains(e.relatedTarget)) comp()?.classList.remove('filedrag'); });
    box.addEventListener('drop', () => comp()?.classList.remove('filedrag'), true);
    box.addEventListener('drop', e => {
      if (dragSrc) { dragSrc = null; return; }
      const files = [...(e.dataTransfer?.files || [])]; if (!files.length) return;
      e.preventDefault(); e.stopPropagation();
      const d = draft(), aud = files.find(isAllowedAudio), imgs = files.filter(f => !isAllowedAudio(f) && Tk.maybeImg(f));
      if (aud) void setAudio(d, aud);
      if (imgs.length) void fillImages(d.images, imgs, null);
    });
    box.addEventListener('paste', e => {
      const files = extractPasteImages(e.clipboardData); if (!files.length) return;
      e.preventDefault(); e.stopPropagation(); void fillImages(draft().images, files, null);
    });
    document.addEventListener('paste', e => {
      if (Tk.tab !== 'create' || box.hidden || document.querySelector('.ask-mask')) return;
      if (e.target && box.contains(e.target)) return;
      const files = extractPasteImages(e.clipboardData); if (!files.length) return;
      e.preventDefault(); e.stopPropagation(); void fillImages(draft().images, files, null);
    });
  }

  Tk.renderDmCreate = () => { init(); render(); };
  Tk.refreshDmSide = () => { if (S) renderBatch(); };

  Tk.redoDmTask = async t => {
    if (!t || !t.id) return;
    init(); S = S || load();
    let payload = null;
    try {
      const msg = { type: 'bam.dreamina', op: 'redo', id: t.id };
      const r = Tk.sendBg ? await Tk.sendBg(msg) : await browser.runtime.sendMessage(msg);
      if (r?.ok && r.data) payload = r.data;
    } catch (_) {}

    const redoModel = normModel(payload?.model || t.model || t.draft?.model);
    const redoSpec = specOf(redoModel);
    const d = blank(redoModel);
    d.name = payload?.productName || t.productName || t.name || '';
    d.prompt = payload?.prompt ?? t.originalPrompt ?? t.prompt ?? '';
    d.unlimited = false;
    d.resolution = normRes(payload?.resolution || t.resolution || t.draft?.resolution, redoModel);
    d.aspect = normAspect(payload?.aspect || t.aspect || t.draft?.aspect);
    d.duration = clampDur(payload?.durationSec ?? payload?.duration ?? t.durationSec ?? t.duration ?? t.draft?.duration, 5, redoModel);

    const imgs = [];
    const srcImgs = Array.isArray(payload?.assets)
      ? payload.assets
      : (Array.isArray(t.imageIds) && t.imageIds.length ? t.imageIds : (t.imageId ? [t.imageId] : []));
    for (let i = 0; i < Math.min(Number(redoSpec.maxImages || 10), srcImgs.length); i++) {
      let rec = srcImgs[i];
      if (typeof rec === 'string') { try { rec = await DB.getImage(rec); } catch (_) { rec = null; } }
      if (rec?.blob) imgs.push(await putImage(new File([rec.blob], rec.name || `Image${imgs.length + 1}.png`, { type: rec.type || rec.blob.type || 'image/png' })));
    }
    d.images = imgs;

    let aRec = payload?.audio?.blob ? payload.audio : null;
    if (!aRec && (t.audioImageId || t.audioId)) {
      try { aRec = await DB.getImage(t.audioImageId || t.audioId); } catch (_) { aRec = null; }
    }
    if (aRec?.blob) {
      const af = new File([aRec.blob], aRec.name || 'audio.wav', { type: aRec.type || aRec.blob.type || 'audio/wav' });
      d.audio = await putAudio(af, Number(aRec.duration || t.audioDuration || 0) || await measureAudioDur(af));
    }

    const oldIds = idsOf(S.draft);
    clearAudioUrlCache();
    S.draft = normDraft(d); save();
    Tk.store.set('createPlat', 'dreamina'); Tk.showTab('create'); Tk.showDreaminaCreate?.(); render();
    void dropUnused(oldIds); toast('已载入到 Dreamina 新建任务');
  };

  function hasUnsavedDraft() {
    if (!S) S = load();
    const d = S.draft;
    return !!((S.batch && S.batch.length) || (d && (String(d.name || '').trim() || String(d.prompt || '').trim() || (d.images || []).some(Boolean) || d.audio)));
  }

  Tk.createModules = Tk.createModules || {};
  Tk.createModules.dreamina = { render: Tk.renderDmCreate, refreshSide: Tk.refreshDmSide, redo: Tk.redoDmTask, hasUnsavedDraft };
})();
