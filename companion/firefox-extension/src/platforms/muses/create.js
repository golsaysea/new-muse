/* 新建任务模块 · Muses（Colab H3 极简双栏风：无生成词优化，0~8 张参考图存于 BAMFlowDB，4~30 秒，9:16/16:9） */
(() => {
  'use strict';
  const { $, el, toast } = Tk, DB = window.BAMFlowDB;
  const STORAGE_KEY = 'musesCreate1';
  const MIN_DUR = 4;
  const MAX_DUR = 30;
  const DEFAULT_DUR = 10;
  const MAX_IMAGES = 8;
  const MAX_AUDIOS = 3;
  const MAX_AUDIO_BYTES = 20 * 1048576;
  const AUDIO_EXT_RE = /\.(mp3|wav|m4a|ogg)$/i;
  const AUDIO_MIME_RE = /^audio\/(mpeg|mp3|wav|x-wav|wave|mp4|x-m4a|m4a|aac|ogg)$/i;
  const ASPECTS = ['9:16', '16:9'];
  const uid = p => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  const clone = v => structuredClone(v);
  const isAudioFile = f => !!(f && (AUDIO_MIME_RE.test(String(f.type || '')) || AUDIO_EXT_RE.test(String(f.name || ''))));
  function fmtBytes(n) {
    const b = Number(n || 0);
    if (!Number.isFinite(b) || b <= 0) return '';
    if (b < 1024) return `${b} B`;
    if (b < 1048576) return `${(b / 1024).toFixed(1)} KB`;
    return `${(b / 1048576).toFixed(1)} MB`;
  }

  function clampDur(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return DEFAULT_DUR;
    return Math.max(MIN_DUR, Math.min(MAX_DUR, Math.round(n)));
  }
  function normAspect(v) {
    return ASPECTS.includes(v) ? v : '9:16';
  }
  function blank() {
    return { name: '', duration: DEFAULT_DUR, aspect: '9:16', images: [], audios: [], prompt: '' };
  }
  function normDraft(raw) {
    const d = Object.assign(blank(), raw || {});
    d.name = String(d.name || '');
    d.duration = clampDur(d.duration);
    d.aspect = normAspect(d.aspect);
    d.images = Array.isArray(d.images) ? d.images.slice(0, MAX_IMAGES) : [];
    d.audios = Array.isArray(d.audios) ? d.audios.filter(Boolean).slice(0, MAX_AUDIOS) : [];
    d.prompt = String(d.prompt || '');
    return d;
  }

  let S = null, editing = null, submitting = false, dragSrc = null, dragFrom = null;

  function injectCss() {
    if ($('muses-create-css')) return;
    const st = el('style');
    st.id = 'muses-create-css';
    st.textContent = `
      #muses-create .create-grid{margin-top:0}
      #muses-create.dragging .rh-tile:not(.lift){border-color:var(--accent-line)}
      #muses-create .ms-audio-sec{display:flex;flex-direction:column;gap:8px;padding-top:10px;border-top:1px solid var(--line)}
      #muses-create .ms-audio-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px}
      #muses-create .ms-audio-drop{display:flex;align-items:center;justify-content:center;gap:6px;padding:9px 12px;border:1px dashed var(--line2);border-radius:8px;font-size:12px;color:var(--muted);cursor:pointer;transition:border-color .15s,background .15s,color .15s}
      #muses-create .ms-audio-drop:hover,#muses-create .ms-audio-drop.over{border-color:var(--accent);color:var(--text);background:var(--accent-soft)}
      #muses-create .ms-audio-drop.full{opacity:.55;cursor:default}
      #muses-create .ms-audio-chips{display:flex;flex-wrap:wrap;gap:6px}
      #muses-create .ms-audio-chip{display:inline-flex;align-items:center;gap:6px;max-width:100%;padding:4px 8px;border-radius:6px;background:var(--soft2);border:1px solid var(--line);font-size:12px}
      #muses-create .ms-audio-name{max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      #muses-create .ms-audio-size{color:var(--muted);font-size:11px;flex-shrink:0}
      #muses-create .ms-audio-rm{border:none;background:none;color:var(--muted);cursor:pointer;padding:0 2px;font-size:12px;line-height:1}
      #muses-create .ms-audio-rm:hover{color:var(--bad)}
    `;
    document.head.append(st);
  }

  const load = () => {
    const raw = Tk.store.get(STORAGE_KEY, null);
    if (raw && typeof raw === 'object') {
      return {
        draft: normDraft(raw.draft),
        batch: Array.isArray(raw.batch) ? raw.batch.map(b => ({ id: b.id || uid('msb_'), draft: normDraft(b.draft) })) : []
      };
    }
    return { draft: blank(), batch: [] };
  };
  const save = () => { if (S) Tk.store.set(STORAGE_KEY, S); };
  const draft = () => (S.draft = normDraft(S.draft));
  const send = async (op, payload = {}) => {
    const msg = { type: 'bam.muses', op, ...payload };
    const r = Tk.sendBg ? await Tk.sendBg(msg) : await browser.runtime.sendMessage(msg);
    if (!r?.ok) throw Error(r?.error || '后台没有响应');
    return r.data;
  };

  // ---- 参考图与参考音频（BAMFlowDB IndexedDB，0~8 张图 / 0~3 个音频） ----
  async function putFile(file) {
    const id = uid('ms_');
    await DB.putImage({ id, name: file.name, type: file.type || '', blob: file, createdAt: Date.now() });
    return { id, name: file.name, type: file.type || '', size: Number(file.size || 0) };
  }
  const idsOf = d => [
    ...(d?.images || []).filter(Boolean).map(x => x.id),
    ...(d?.audios || []).filter(Boolean).map(x => x.id)
  ];
  const inUse = () => new Set([S?.draft, ...(S?.batch || []).map(b => b.draft)].flatMap(idsOf));
  async function dropUnused(ids) {
    const keep = inUse();
    for (const id of ids || []) if (id && !keep.has(id)) await DB.deleteImage(id).catch(() => {});
  }

  async function fillAudios(list, files, max = MAX_AUDIOS) {
    const arr = [...(files || [])];
    if (!arr.length) return;
    const valid = [];
    let hasBadType = false;
    for (const f of arr) {
      if (!isAudioFile(f)) {
        hasBadType = true;
        continue;
      }
      if (Number(f.size || 0) > MAX_AUDIO_BYTES) {
        toast(`音频「${f.name}」超过 20MB 上限，已跳过`, true);
        continue;
      }
      valid.push(f);
    }
    if (hasBadType) toast('仅支持 MP3 / WAV / M4A / OGG 格式音频', true);
    if (!valid.length) return;
    valid.sort(byName);
    let added = 0;
    for (const f of valid) {
      if (list.length >= max) {
        toast(`最多 ${max} 个参考音频`, true);
        break;
      }
      list.push(await putFile(f));
      added++;
    }
    if (added > 0) {
      save();
      render();
    }
  }

  async function fillImages(list, files, from, max = MAX_IMAGES) {
    const { ok: imgs, bad } = await Tk.prepImages(files);
    imgs.sort(byName);
    Tk.imgFail(bad);
    if (!imgs.length) {
      if (!bad.length) toast('请放入图片（支持 JPG / PNG / WEBP / GIF / BMP / AVIF 等）', true);
      return;
    }
    const first = (list.findIndex(x => !x) + 1 || list.length + 1) - 1;
    let i = from == null ? first : from;
    if (from != null && !list[from] && first < from) i = first;
    const old = [];
    for (const f of imgs) {
      if (i >= max) { toast(`最多 ${max} 张参考图`, true); break; }
      if (list[i]) old.push(list[i].id);
      list[i] = await putFile(f);
      i++;
    }
    for (let k = 0; k < list.length; k++) if (list[k] === undefined) list[k] = null;
    save(); render(); void dropUnused(old);
  }

  function moveTo(list, i) {
    if (!dragSrc) return false;
    const { list: L, i: a } = dragSrc;
    dragSrc = null;
    if (L === list && a === i) return true;
    const tmp = list[i] || null;
    list[i] = L[a] || null;
    L[a] = tmp;
    for (const x of [L, list]) for (let k = 0; k < x.length; k++) if (x[k] === undefined) x[k] = null;
    save(); render(); return true;
  }

  async function loadThumb(im, id) {
    try {
      const u = await Tk.thumb(id);
      if (u) im.src = u;
    } catch (_) {}
  }

  function tile(list, i, max) {
    const v = list[i], box = el('div', 'rh-tile' + (v ? ' has' : ''));
    box.title = v ? v.name : '';
    const pick = el('input'); pick.type = 'file'; pick.accept = 'image/*'; pick.multiple = true; pick.hidden = true;
    pick.onchange = () => { void fillImages(list, pick.files, i, max); pick.value = ''; };
    if (v) {
      const im = el('img'); im.alt = v.name; im.draggable = false;
      void loadThumb(im, v.id);
      box.append(im);
    } else {
      box.append(el('span', 'rh-add', '+'));
    }
    box.append(el('span', 'rh-tag', `图 ${i + 1}`));
    box.onclick = () => pick.click();
    box.draggable = !!v;
    box.addEventListener('dragstart', e => {
      dragSrc = { list, i };
      e.dataTransfer.setData('text/x-rh-tile', '1');
      e.dataTransfer.effectAllowed = 'move';
      box.classList.add('lift');
      $('muses-create')?.classList.add('dragging');
    });
    box.addEventListener('dragend', () => {
      box.classList.remove('lift');
      $('muses-create')?.classList.remove('dragging');
      setTimeout(() => { dragSrc = null; }, 0);
    });
    box.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); box.classList.add('over'); });
    box.addEventListener('dragleave', () => box.classList.remove('over'));
    box.addEventListener('drop', e => {
      e.preventDefault(); e.stopPropagation(); box.classList.remove('over');
      if (moveTo(list, i)) return;
      if (e.dataTransfer.files.length) void fillImages(list, e.dataTransfer.files, i, max);
    });
    if (v) {
      const x = el('button', 'rh-x', '✕');
      x.type = 'button'; x.title = '移除';
      x.onclick = e => {
        e.stopPropagation();
        list[i] = null;
        save(); render(); void dropUnused([v.id]);
      };
      box.append(x);
    }
    box.append(pick);
    return box;
  }

  function segStrip(list, show = 3, max = MAX_IMAGES) {
    const filled = list.reduce((n, x, k) => (x ? k + 1 : n), 0);
    const n = Math.min(max, Math.max(show, filled));
    const row = el('div', 'rh-grid3');
    for (let i = 0; i < n; i++) row.append(tile(list, i, max));
    if (filled >= n && n < max) {
      const more = el('button', 'rh-more-tile', '+');
      more.type = 'button'; more.title = '再加参考图（最多 8 张）';
      const pick = el('input'); pick.type = 'file'; pick.accept = 'image/*'; pick.multiple = true; pick.hidden = true;
      pick.onchange = () => { void fillImages(list, pick.files, n, max); pick.value = ''; };
      more.onclick = () => pick.click();
      more.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); more.classList.add('over'); });
      more.addEventListener('dragleave', () => more.classList.remove('over'));
      more.addEventListener('drop', e => {
        e.preventDefault(); e.stopPropagation(); more.classList.remove('over');
        if (moveTo(list, n)) return;
        if (e.dataTransfer.files.length) void fillImages(list, e.dataTransfer.files, n, max);
      });
      row.append(more, pick);
    }
    return row;
  }

  function audioSection(d) {
    const list = Array.isArray(d.audios) ? d.audios : (d.audios = []);
    const sec = el('div', 'ms-audio-sec');
    const head = el('div', 'ms-audio-head');
    head.append(
      el('span', 'muted', '参考音频（可选，0~3 个，MP3 / WAV / M4A）'),
      el('span', 'muted', `${list.length}/${MAX_AUDIOS}`)
    );
    sec.append(head);

    const pick = el('input');
    pick.type = 'file';
    pick.accept = 'audio/*,.mp3,.wav,.m4a,.ogg';
    pick.multiple = true;
    pick.hidden = true;
    pick.onchange = () => { void fillAudios(list, pick.files, MAX_AUDIOS); pick.value = ''; };

    const full = list.length >= MAX_AUDIOS;
    const drop = el('div', 'ms-audio-drop' + (full ? ' full' : ''));
    drop.textContent = full ? `已上传 ${MAX_AUDIOS}/${MAX_AUDIOS} 个参考音频` : '+ 点击选择或拖拽音频文件到此处（每个 ≤ 20MB）';
    if (!full) {
      drop.onclick = () => pick.click();
      drop.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); drop.classList.add('over'); });
      drop.addEventListener('dragleave', () => drop.classList.remove('over'));
      drop.addEventListener('drop', e => {
        e.preventDefault(); e.stopPropagation(); drop.classList.remove('over');
        if (e.dataTransfer?.files?.length) void fillAudios(list, e.dataTransfer.files, MAX_AUDIOS);
      });
    }
    sec.append(drop, pick);

    if (list.length) {
      const chips = el('div', 'ms-audio-chips');
      list.forEach((aud, idx) => {
        const chip = el('div', 'ms-audio-chip');
        const nameEl = el('span', 'ms-audio-name', `♪ ${aud.name || `音频 ${idx + 1}`}`);
        nameEl.title = aud.name || `音频 ${idx + 1}`;
        chip.append(nameEl);
        const sz = fmtBytes(aud.size);
        if (sz) chip.append(el('span', 'ms-audio-size', sz));
        const rm = el('button', 'ms-audio-rm', '✕');
        rm.type = 'button';
        rm.title = '移除音频';
        rm.onclick = e => {
          e.stopPropagation();
          list.splice(idx, 1);
          save(); render(); void dropUnused([aud.id]);
        };
        chip.append(rm);
        chips.append(chip);
      });
      sec.append(chips);
    }
    return sec;
  }

  // ---- 参数与纯净生成词（绝对不做生成词优化） ----
  function promptBox(holder) {
    const wrap = el('div', 'rh-pwrap');
    const ta = el('textarea', 'rh-prompt');
    ta.placeholder = '生成词';
    ta.value = holder.prompt || '';
    const count = el('span', 'rh-pcount');
    const mark = () => {
      const n = ta.value.length;
      wrap.classList.toggle('has', n > 0);
      count.textContent = n ? `${n} 字` : '';
    };
    const clr = Tk.btn('清空', () => {
      holder.prompt = '';
      ta.value = '';
      save(); mark(); ta.focus();
    }, 'rh-pclear', '清空生成词');
    ta.oninput = () => { holder.prompt = ta.value; save(); mark(); };
    const bar = el('div', 'rh-pbar');
    bar.append(count, el('span', 'grow'), clr);
    wrap.append(ta, bar);
    mark();
    return wrap;
  }

  function stepper(obj, key, { min, max, step = 1, unit, onChange }) {
    const box = el('div', 'rh-step');
    const v = el('input');
    v.type = 'number'; v.min = min; v.max = max; v.step = step; v.value = obj[key];
    const set = n => {
      const raw = Number(n);
      const val = Number.isFinite(raw) ? Math.round(raw / step) * step : min;
      obj[key] = Math.max(min, Math.min(max, Math.round(val)));
      v.value = obj[key];
      save();
      if (onChange) onChange();
    };
    v.onchange = () => set(v.value);
    box.append(Tk.btn('−', () => set(obj[key] - step)), v);
    if (unit) box.append(el('span', 'muted', unit));
    box.append(Tk.btn('+', () => set(obj[key] + step)));
    return box;
  }

  const pf = (label, ctl) => { const f = el('div', 'rh-pf'); f.append(el('span', 'muted', label), ctl); return f; };

  function headRow(d) {
    const row = el('div', 'rh-head');
    const name = el('input', 'rh-name');
    name.type = 'text'; name.maxLength = 80; name.placeholder = '任务名称（选填）';
    name.value = d.name;
    name.oninput = () => { d.name = name.value; save(); };

    const ps = el('div', 'rh-hparams');
    d.duration = clampDur(d.duration);
    ps.append(pf('时长', stepper(d, 'duration', { min: MIN_DUR, max: MAX_DUR, step: 1, unit: '秒' })));

    d.aspect = normAspect(d.aspect);
    const sel = el('select', 'rh-asel');
    sel.title = '画面比例';
    for (const a of ASPECTS) sel.append(Object.assign(el('option', '', a), { value: a }));
    sel.value = d.aspect;
    sel.onchange = () => { d.aspect = normAspect(sel.value); save(); };
    ps.append(pf('比例', sel));

    if (editing) {
      ps.append(el('span', 'rh-editing', '正在编辑批次里的任务'));
    } else {
      ps.append(Tk.btn('清空', clearDraft, 'ghost sm', '清空当前填写的内容'));
    }

    row.append(name, ps);
    return row;
  }

  // ---- 校验与提交 ----
  function problems(d) {
    const out = [];
    const imgs = (d.images || []).filter(Boolean);
    if (imgs.length > MAX_IMAGES) out.push(`参考图最多 ${MAX_IMAGES} 张`);
    const auds = (d.audios || []).filter(Boolean);
    if (auds.length > MAX_AUDIOS) out.push(`参考音频最多 ${MAX_AUDIOS} 个`);
    const dur = Number(d.duration);
    if (!Number.isInteger(dur) || dur < MIN_DUR || dur > MAX_DUR) out.push(`时长须在 ${MIN_DUR}~${MAX_DUR} 秒`);
    if (!String(d.prompt || '').trim()) out.push('生成词');
    return out;
  }

  function toSubmitItem(b, idx) {
    const d = normDraft(b?.draft || b);
    const imgs = (d.images || []).filter(Boolean).slice(0, MAX_IMAGES);
    const auds = (d.audios || []).filter(Boolean).slice(0, MAX_AUDIOS);
    const dur = clampDur(d.duration);
    const aspect = normAspect(d.aspect);
    const taskName = String(d.name || '').trim() || `Muse_${String(idx + 1).padStart(2, '0')}`;
    const prompt = String(d.prompt || '').trim();
    return {
      name: taskName,
      productName: taskName,
      prompt,
      aspect,
      ratio: aspect,
      duration: dur,
      durationSec: dur,
      images: imgs.map(x => ({ id: x.id, name: x.name, type: x.type || '' })),
      imageIds: imgs.map(x => x.id),
      imageId: imgs[0]?.id || '',
      imageName: imgs.length ? (imgs.length === 1 ? imgs[0].name : `${imgs.length}张图`) : '文生视频',
      audios: auds.map(x => ({ id: x.id, name: x.name, type: x.type || '' })),
      audioIds: auds.map(x => x.id)
    };
  }

  function addToBatch() {
    const d = draft(), p = problems(d);
    if (p.length) return toast('还缺：' + p.join('、'), true);
    const copy = normDraft(clone(d));
    copy.images = copy.images.filter(Boolean);
    copy.audios = copy.audios.filter(Boolean).slice(0, MAX_AUDIOS);
    if (editing) {
      const it = S.batch.find(b => b.id === editing);
      if (it) it.draft = copy;
      editing = null;
      S.draft = normDraft(Tk.store.get('musesKeepDraft', null) || blank());
      Tk.store.set('musesKeepDraft', null);
      toast('已保存修改');
    } else {
      S.batch.push({ id: uid('msb_'), draft: copy });
      d.name = '';
      toast('已加入制作批次');
    }
    save(); render();
  }

  async function submitItems(batchList, isBatch) {
    if (submitting) return;
    for (const b of batchList) {
      const p = problems(b.draft || b);
      if (p.length) return toast('还缺：' + p.join('、'), true);
    }
    submitting = true;
    render();
    try {
      const items = batchList.map((b, idx) => toSubmitItem(b, idx));
      await send('add', { items });
      if (isBatch) {
        const sent = new Set(batchList.map(b => b.id));
        S.batch = S.batch.filter(b => !sent.has(b.id));
      } else {
        Tk.store.set('musesImmediate', null);
      }
      save();

      const m = Tk.data.muses || {};
      const allAccs = Array.isArray(m.accounts) ? m.accounts : [];
      const enabledAccs = allAccs.filter(a => a.enabled !== false);
      if (allAccs.length && !enabledAccs.length) {
        toast(`已加入 ${items.length} 条 Muse 任务（请到「账号池 · Muse」勾选参与账号）`);
      } else {
        if (Tk.call && Tk.data.settings && !Tk.data.settings.running) {
          await Tk.call('setRunning', { running: true }).catch(() => {});
        }
        toast(`已提交 ${items.length} 条 Muse 任务`);
      }

      await Tk.refresh();
      if (Tk.expandBatch) Tk.expandBatch();
      Tk.showTab('queue');
    } catch (e) {
      toast(e.message || String(e), true);
    } finally {
      submitting = false;
      render();
    }
  }

  function submitCurrent() {
    const d = draft();
    const p = problems(d);
    if (p.length) return toast('还缺：' + p.join('、'), true);
    const snapshot = JSON.stringify(d);
    let im = Tk.store.get('musesImmediate', null);
    if (!im || im.snapshot !== snapshot) im = { snapshot, item: { id: uid('msb_'), draft: clone(d) } };
    Tk.store.set('musesImmediate', im);
    return submitItems([im.item], false);
  }

  function clearDraft() {
    const ids = idsOf(draft());
    S.draft = blank();
    save(); render();
    if (!editing) void dropUnused(ids);
  }

  function startEdit(b) {
    if (!editing) Tk.store.set('musesKeepDraft', S.draft || null);
    editing = b.id;
    S.draft = normDraft(clone(b.draft));
    save(); render();
  }

  function cancelEdit() {
    editing = null;
    S.draft = normDraft(Tk.store.get('musesKeepDraft', null) || blank());
    Tk.store.set('musesKeepDraft', null);
    save(); render();
  }

  function composer() {
    const d = draft(), card = el('div', 'card rh-comp' + (editing ? ' editing' : ''));
    card.append(headRow(d));
    const body = el('div', 'rh-cbody');
    const pair = el('div', 'rh-seg-b rh-multi');
    pair.append(segStrip(d.images, 3, MAX_IMAGES), promptBox(d));
    body.append(pair, audioSection(d));
    card.append(body);

    const foot = el('div', 'rh-foot');
    if (editing) {
      foot.append(el('span', 'grow'), Tk.btn('取消', cancelEdit), Tk.btn('保存修改', addToBatch, 'primary'));
    } else {
      foot.append(
        el('span', 'grow'),
        Tk.btn('加入批次', addToBatch),
        Tk.btn(submitting ? '提交中…' : '立即生成', submitCurrent, 'primary')
      );
    }
    if (submitting) for (const b of foot.querySelectorAll('button')) b.disabled = true;
    card.append(foot);
    return card;
  }

  function renderBatch() {
    const box = $('muses-side');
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
      const auds = (d.audios || []).filter(Boolean);
      const previewText = String(d.prompt || '').trim().replace(/\s+/g, ' ');
      it.title = `${clampDur(d.duration)}秒 · ${normAspect(d.aspect)}` + (auds.length ? ` · ${auds.length}音频` : '') + (previewText ? `\n${previewText.slice(0, 120)}` : '');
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
          S.batch.splice(i + 1, 0, { id: uid('msb_'), draft: normDraft(clone(d)) });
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
        void loadThumb(im, t.id);
        ts.append(im);
      });
      if (!imgs.length) ts.append(el('span', 'rh-ithumb-a', '文'));
      if (imgs.length > 3) ts.append(el('span', 'rh-more', `+${imgs.length - 3}`));

      const displayName = String(d.name || '').trim() || previewText.slice(0, 20) || `任务 ${String(i + 1).padStart(2, '0')}`;
      it.append(ts, el('b', 'rh-iname', displayName), ops);
      list.append(it);
    });
    box.append(list);

    const sub = Tk.btn(S.batch.length ? `全部提交 ${S.batch.length} 个` : '全部提交', () => submitItems(clone(S.batch), true), 'primary wide');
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
    const box = $('muses-create');
    if (!box) return;
    injectCss();
    S = S || load();
    const grid2 = el('div', 'create-grid'), main = el('div', 'col-main');
    main.append(composer());
    const side = el('aside', 'col-side card rh-side');
    side.id = 'muses-side';
    grid2.append(main, side);
    box.replaceChildren(grid2);
    renderBatch();
  }

  function extractPasteImages(dt) {
    if (!dt) return [];
    const direct = [...(dt.files || [])].filter(Tk.maybeImg);
    if (direct.length) return direct;
    const out = [];
    for (const item of [...(dt.items || [])]) {
      if (item && item.kind === 'file') {
        const f = item.getAsFile?.();
        if (f && Tk.maybeImg(f)) out.push(f);
      }
    }
    return out;
  }

  function init() {
    const box = $('muses-create');
    if (!box || box.dataset.ready) return;
    box.dataset.ready = '1';
    box.tabIndex = -1;
    const comp = () => box.querySelector('.rh-comp');
    box.addEventListener('dragover', e => {
      e.preventDefault(); e.stopPropagation();
      if (e.dataTransfer.types.includes('Files')) comp()?.classList.add('filedrag');
    });
    box.addEventListener('dragleave', e => {
      if (!box.contains(e.relatedTarget)) comp()?.classList.remove('filedrag');
    });
    box.addEventListener('drop', () => comp()?.classList.remove('filedrag'), true);
    box.addEventListener('drop', e => {
      e.preventDefault(); e.stopPropagation();
      if (dragSrc) { dragSrc = null; return; }
      const allFiles = [...(e.dataTransfer?.files || [])];
      const imgFiles = allFiles.filter(Tk.maybeImg);
      const audFiles = allFiles.filter(isAudioFile);
      if (imgFiles.length) void fillImages(draft().images, imgFiles, null, MAX_IMAGES);
      if (audFiles.length) void fillAudios(draft().audios, audFiles, MAX_AUDIOS);
    });
    box.addEventListener('paste', e => {
      const files = extractPasteImages(e.clipboardData);
      if (!files.length) return;
      e.preventDefault(); e.stopPropagation();
      void fillImages(draft().images, files, null, MAX_IMAGES);
    });
    document.addEventListener('paste', e => {
      if (Tk.tab !== 'create' || box.hidden || document.querySelector('.ask-mask')) return;
      if (e.target && box.contains(e.target)) return;
      const files = extractPasteImages(e.clipboardData);
      if (!files.length) return;
      e.preventDefault(); e.stopPropagation();
      void fillImages(draft().images, files, null, MAX_IMAGES);
    });
  }

  Tk.renderMusesCreate = full => {
    init();
    if (full || !$('muses-side')) return render();
  };

  Tk.musesRedo = async t => {
    const r = await send('redo', { id: t.id }).catch(() => null);
    init();
    S = S || load();
    const d0 = r?.draft || r?.task || t || {};
    const cur = S.draft;
    const busy = cur && (idsOf(cur).length || String(cur.prompt || '').trim());
    if (editing) cancelEdit();
    if (busy && !(await Tk.ask('Muse 新建任务已有内容，换成这条任务的内容？', '替换'))) return;

    const d = blank();
    d.name = String(d0.name || d0.productName || t.productName || '').trim();
    d.duration = clampDur(d0.duration ?? d0.durationSec ?? t.durationSec ?? t.duration ?? t.settings?.duration);
    d.aspect = normAspect(d0.aspect || d0.ratio || t.aspect || t.ratio || t.settings?.aspect);
    d.prompt = r?.prompt != null ? String(r.prompt) : String(d0.prompt ?? t.prompt ?? '');
    d.images = [];

    if (Array.isArray(r?.assets) && r.assets.length) {
      for (const a of r.assets) {
        const slot = Number.isInteger(a.slot) ? a.slot : d.images.length;
        if (slot >= MAX_IMAGES) continue;
        if (a.blob) {
          d.images[slot] = await putFile(new File([a.blob], a.name || `图${slot + 1}.png`, { type: a.type || a.blob.type }));
        } else if (a.imageId || a.id) {
          d.images[slot] = { id: a.imageId || a.id, name: a.name || `图${slot + 1}.png`, type: a.type || '' };
        }
      }
    } else {
      const refObjs = Array.isArray(d0.images) && d0.images.length
        ? d0.images
        : (Array.isArray(t.images) ? t.images : []);
      if (refObjs.length) {
        for (const img of refObjs.slice(0, MAX_IMAGES)) {
          if (img && img.id) d.images.push({ id: img.id, name: img.name || '参考图', type: img.type || '' });
        }
      } else {
        const refIds = Array.isArray(d0.imageIds) && d0.imageIds.length
          ? d0.imageIds
          : (Array.isArray(t.imageIds) && t.imageIds.length ? t.imageIds : [t.imageId].filter(Boolean));
        refIds.slice(0, MAX_IMAGES).forEach((imgId, idx) => {
          d.images.push({ id: imgId, name: idx === 0 && t.imageName ? t.imageName : `图${idx + 1}`, type: '' });
        });
      }
    }
    for (let k = 0; k < d.images.length; k++) if (!d.images[k]) d.images[k] = null;

    d.audios = [];
    if (Array.isArray(r?.audioAssets) && r.audioAssets.length) {
      for (const a of r.audioAssets.slice(0, MAX_AUDIOS)) {
        if (a.blob) {
          d.audios.push(await putFile(new File([a.blob], a.name || `音频${d.audios.length + 1}.mp3`, { type: a.type || a.blob.type })));
        } else if (a.audioId || a.id) {
          d.audios.push({ id: a.audioId || a.id, name: a.name || `音频${d.audios.length + 1}.mp3`, type: a.type || '', size: Number(a.size || 0) });
        }
      }
    } else {
      const refAudObjs = Array.isArray(d0.audios) && d0.audios.length
        ? d0.audios
        : (Array.isArray(t.audios) ? t.audios : []);
      if (refAudObjs.length) {
        for (const aud of refAudObjs.slice(0, MAX_AUDIOS)) {
          if (aud && aud.id) d.audios.push({ id: aud.id, name: aud.name || '参考音频', type: aud.type || '', size: Number(aud.size || 0) });
        }
      } else {
        const refAudIds = Array.isArray(d0.audioIds) && d0.audioIds.length
          ? d0.audioIds
          : (Array.isArray(t.audioIds) ? t.audioIds : []);
        refAudIds.slice(0, MAX_AUDIOS).forEach((audId, idx) => {
          d.audios.push({ id: audId, name: `音频${idx + 1}`, type: '', size: 0 });
        });
      }
    }

    const old = cur ? idsOf(cur) : [];
    S.draft = d;
    save();
    if (Tk.showMusesCreate) Tk.showMusesCreate();
    Tk.showTab('create');
    render();
    void dropUnused(old);
    toast('已放回新建任务，修改后点「立即生成」');
  };

  Tk.createModules = Tk.createModules || {};
  Tk.createModules.muses = { render: Tk.renderMusesCreate, redo: Tk.musesRedo };
})();
