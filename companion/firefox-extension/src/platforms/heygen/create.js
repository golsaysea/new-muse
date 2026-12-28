/* 新建任务模块 · HeyGen（极简提交界面：人像图 + ≤60s音频 + 比例/标准版/表现力动作） */
(() => {
  'use strict';
  const { $, el, toast } = Tk, DB = window.BAMFlowDB;
  const STORAGE_KEY = 'heygenCreate1';
  const MAX_AUDIO_SEC = 60.05;
  const MAX_AUDIO_BYTES = 50 * 1048576;
  const AUDIO_EXT_RE = /\.(mp3|wav)$/i;
  const AUDIO_MIME_RE = /^audio\/(mpeg|mp3|wav|x-wav|wave)$/i;
  const ASPECTS = [
    { value: '9:16', label: '9:16 竖屏' },
    { value: '16:9', label: '16:9 横屏' }
  ];
  const uid = p => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  const clone = v => structuredClone(v);
  const isAudioFile = f => !!(f && (AUDIO_MIME_RE.test(String(f.type || '')) || AUDIO_EXT_RE.test(String(f.name || ''))));

  function normAspect(v) {
    return v === '16:9' ? '16:9' : '9:16';
  }
  function blank() {
    return {
      name: '',
      aspect: '9:16',
      mode: 'standard',
      expressiveMotion: true,
      image: null,
      audio: null
    };
  }
  function normDraft(raw) {
    const d = Object.assign(blank(), raw || {});
    d.name = String(d.name || '');
    d.aspect = normAspect(d.aspect);
    d.mode = 'standard';
    d.expressiveMotion = d.expressiveMotion !== false;
    d.image = d.image && d.image.id ? {
      id: d.image.id,
      name: String(d.image.name || '人像图'),
      type: String(d.image.type || '')
    } : null;
    d.audio = d.audio && d.audio.id ? {
      id: d.audio.id,
      name: String(d.audio.name || '音频'),
      type: String(d.audio.type || ''),
      size: Number(d.audio.size || 0),
      durationSec: Number(d.audio.durationSec || 0)
    } : null;
    return d;
  }

  let S = null, editing = null, submitting = false, dragFrom = null;

  function injectCss() {
    if ($('heygen-create-css')) return;
    const st = el('style');
    st.id = 'heygen-create-css';
    st.textContent = `
      #heygen-create .create-grid{margin-top:0}
      #heygen-create .hg-media-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}
      #heygen-create .hg-drop{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;min-height:168px;padding:12px;border:1.5px dashed var(--line2);border-radius:10px;background:var(--soft);cursor:pointer;overflow:hidden;transition:border-color .15s,background .15s}
      #heygen-create .hg-drop:hover,#heygen-create .hg-drop.over{border-color:var(--accent);background:var(--accent-soft)}
      #heygen-create .hg-drop.has{border-style:solid;border-color:var(--line)}
      #heygen-create .hg-drop-title{font-size:13px;font-weight:600;color:var(--text)}
      #heygen-create .hg-drop-sub{font-size:11px;color:var(--muted)}
      #heygen-create .hg-img-prev{max-width:100%;max-height:144px;object-fit:contain;border-radius:6px;display:block}
      #heygen-create .hg-aud-name{max-width:92%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;font-weight:500;text-align:center}
      #heygen-create .hg-dur-badge{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;background:var(--ok-soft);color:var(--ok)}
      #heygen-create .hg-clear-x{position:absolute;top:6px;right:6px;width:22px;height:22px;border:none;border-radius:50%;background:rgba(0,0,0,.55);color:#fff;font-size:13px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center}
      #heygen-create .hg-clear-x:hover{background:var(--bad)}
      #heygen-create .hg-params{display:flex;align-items:center;flex-wrap:wrap;gap:10px;padding-top:10px;border-top:1px solid var(--line)}
      #heygen-create .hg-pills{display:inline-flex;gap:2px;padding:2px;border-radius:999px;background:var(--soft2);border:1px solid var(--line)}
      #heygen-create .hg-pill{border:none;background:transparent;color:var(--muted);padding:3px 11px;border-radius:999px;font-size:12px;cursor:pointer;font-weight:500}
      #heygen-create .hg-pill:hover:not(.on){color:var(--text)}
      #heygen-create .hg-pill.on{background:var(--card);color:var(--accent-fg,var(--accent));font-weight:700;box-shadow:0 1px 2px rgba(0,0,0,.08)}
      #heygen-create .hg-mode-badge{display:inline-flex;align-items:center;padding:4px 10px;border-radius:6px;font-size:12px;font-weight:500;background:var(--soft2);color:var(--muted);user-select:none}
      #heygen-create .hg-toggle{display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;user-select:none;margin-left:auto}
      #heygen-create .hg-toggle input{margin:0;cursor:pointer}
      #heygen-create .hg-bmeta{font-size:11px;color:var(--muted);white-space:nowrap}
      @media (max-width: 680px){#heygen-create .hg-media-grid{grid-template-columns:1fr}}
    `;
    document.head.append(st);
  }

  const load = () => {
    const raw = Tk.store.get(STORAGE_KEY, null);
    if (raw && typeof raw === 'object') {
      return {
        draft: normDraft(raw.draft),
        batch: Array.isArray(raw.batch) ? raw.batch.map(b => ({ id: b.id || uid('hgb_'), draft: normDraft(b.draft) })) : []
      };
    }
    return { draft: blank(), batch: [] };
  };
  const save = () => { if (S) Tk.store.set(STORAGE_KEY, S); };
  const draft = () => (S.draft = normDraft(S.draft));

  const send = async (op, payload = {}) => {
    const msg = { type: 'bam.heygen', op, ...payload };
    const r = Tk.sendBg ? await Tk.sendBg(msg) : await browser.runtime.sendMessage(msg);
    if (!r?.ok) throw Error(r?.error || '后台没有响应');
    return r.data;
  };

  async function putMedia(prefix, file) {
    const id = uid(prefix);
    await DB.putImage({ id, name: file.name, type: file.type || '', blob: file, createdAt: Date.now() });
    return { id, name: file.name, type: file.type || '', size: Number(file.size || 0) };
  }

  const idsOf = d => [d?.image?.id, d?.audio?.id].filter(Boolean);
  const inUse = () => new Set([S?.draft, ...(S?.batch || []).map(b => b.draft)].flatMap(idsOf));
  async function dropUnused(ids) {
    const keep = inUse();
    for (const id of ids || []) if (id && !keep.has(id)) await DB.deleteImage(id).catch(() => {});
  }

  async function loadThumb(im, id) {
    try {
      const u = await Tk.thumb(id);
      if (u) im.src = u;
    } catch (_) {}
  }

  function readDurationViaAudioTag(file) {
    return new Promise(resolve => {
      const url = URL.createObjectURL(file);
      const audio = document.createElement('audio');
      audio.preload = 'metadata';
      let done = false;
      const finish = val => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        audio.onloadedmetadata = null;
        audio.onerror = null;
        audio.src = '';
        URL.revokeObjectURL(url);
        resolve(Number.isFinite(val) && val > 0 ? val : NaN);
      };
      const timer = setTimeout(() => finish(NaN), 4000);
      audio.onloadedmetadata = () => finish(audio.duration);
      audio.onerror = () => finish(NaN);
      audio.src = url;
    });
  }

  async function readDurationViaAudioContext(file) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return NaN;
    let ctx = null;
    try {
      const buf = await file.arrayBuffer();
      ctx = new Ctx();
      const decoded = await ctx.decodeAudioData(buf.slice(0));
      return Number.isFinite(decoded?.duration) && decoded.duration > 0 ? decoded.duration : NaN;
    } catch (_) {
      return NaN;
    } finally {
      if (ctx) await ctx.close().catch(() => {});
    }
  }

  async function readAudioDurationSec(file) {
    const d1 = await readDurationViaAudioTag(file);
    if (Number.isFinite(d1) && d1 > 0) return d1;
    return readDurationViaAudioContext(file);
  }

  async function setPortraitFile(files) {
    const { ok: imgs, bad } = await Tk.prepImages(files);
    Tk.imgFail(bad);
    if (!imgs.length) {
      if (!bad.length) toast('请选择有效图片', true);
      return;
    }
    const d = draft();
    const oldId = d.image?.id;
    d.image = await putMedia('hg_img_', imgs[0]);
    save();
    render();
    if (oldId) void dropUnused([oldId]);
  }

  async function setAudioFile(files) {
    const list = [...(files || [])];
    if (!list.length) return;
    const file = list.find(isAudioFile);
    if (!file) {
      toast('仅支持 MP3 / WAV 音频', true);
      return;
    }
    if (Number(file.size || 0) > MAX_AUDIO_BYTES) {
      toast('音频文件超过 50MB 上限', true);
      return;
    }
    const dur = await readAudioDurationSec(file);
    if (!Number.isFinite(dur) || dur <= 0) {
      toast('无法读取音频时长，请更换 MP3 / WAV 文件', true);
      return;
    }
    if (dur > MAX_AUDIO_SEC) {
      toast(`音频超过 60 秒上限（当前 ${dur.toFixed(1)}s）`, true);
      return;
    }
    const d = draft();
    const oldId = d.audio?.id;
    const stored = await putMedia('hg_aud_', file);
    stored.durationSec = Math.round(dur * 10) / 10;
    d.audio = stored;
    save();
    render();
    if (oldId) void dropUnused([oldId]);
  }

  function headRow(d) {
    const row = el('div', 'rh-head');
    const name = el('input', 'rh-name');
    name.type = 'text';
    name.maxLength = 80;
    name.placeholder = '任务名称（选填）';
    name.value = d.name;
    name.oninput = () => { d.name = name.value; save(); };

    const ps = el('div', 'rh-hparams');
    if (editing) {
      ps.append(el('span', 'rh-editing', '正在编辑批次任务'));
    } else {
      ps.append(Tk.btn('清空', clearDraft, 'ghost sm', '清空当前内容'));
    }
    row.append(name, ps);
    return row;
  }

  function portraitZone(d) {
    const box = el('div', 'hg-drop' + (d.image ? ' has' : ''));
    const pick = el('input');
    pick.type = 'file';
    pick.accept = 'image/*';
    pick.hidden = true;
    pick.onchange = () => { void setPortraitFile(pick.files); pick.value = ''; };

    if (d.image) {
      const im = el('img', 'hg-img-prev');
      im.alt = d.image.name;
      im.draggable = false;
      void loadThumb(im, d.image.id);
      box.append(im);
      const rm = el('button', 'hg-clear-x', '×');
      rm.type = 'button';
      rm.title = '移除人像图';
      rm.onclick = e => {
        e.stopPropagation();
        const oldId = d.image.id;
        d.image = null;
        save(); render(); void dropUnused([oldId]);
      };
      box.append(rm);
    } else {
      box.append(
        el('div', 'hg-drop-title', '人像图'),
        el('div', 'hg-drop-sub', '点击 / 拖拽 / 粘贴')
      );
    }

    box.onclick = () => pick.click();
    box.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); box.classList.add('over'); });
    box.addEventListener('dragleave', () => box.classList.remove('over'));
    box.addEventListener('drop', e => {
      e.preventDefault(); e.stopPropagation(); box.classList.remove('over');
      if (e.dataTransfer?.files?.length) void setPortraitFile(e.dataTransfer.files);
    });
    box.append(pick);
    return box;
  }

  function audioZone(d) {
    const box = el('div', 'hg-drop' + (d.audio ? ' has' : ''));
    const pick = el('input');
    pick.type = 'file';
    pick.accept = '.mp3,.wav,audio/mpeg,audio/wav';
    pick.hidden = true;
    pick.onchange = () => { void setAudioFile(pick.files); pick.value = ''; };

    if (d.audio) {
      const nameEl = el('div', 'hg-aud-name', d.audio.name);
      nameEl.title = d.audio.name;
      const durText = Number(d.audio.durationSec) > 0 ? `${Number(d.audio.durationSec).toFixed(1)}s` : '≤60s';
      box.append(nameEl, el('span', 'hg-dur-badge', durText));
      const rm = el('button', 'hg-clear-x', '×');
      rm.type = 'button';
      rm.title = '移除音频';
      rm.onclick = e => {
        e.stopPropagation();
        const oldId = d.audio.id;
        d.audio = null;
        save(); render(); void dropUnused([oldId]);
      };
      box.append(rm);
    } else {
      box.append(
        el('div', 'hg-drop-title', '音频（≤60s）'),
        el('div', 'hg-drop-sub', 'MP3 / WAV 点击或拖拽')
      );
    }

    box.onclick = () => pick.click();
    box.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); box.classList.add('over'); });
    box.addEventListener('dragleave', () => box.classList.remove('over'));
    box.addEventListener('drop', e => {
      e.preventDefault(); e.stopPropagation(); box.classList.remove('over');
      if (e.dataTransfer?.files?.length) void setAudioFile(e.dataTransfer.files);
    });
    box.append(pick);
    return box;
  }

  function paramRow(d) {
    const row = el('div', 'hg-params');

    const pills = el('div', 'hg-pills');
    for (const opt of ASPECTS) {
      const b = el('button', 'hg-pill' + (d.aspect === opt.value ? ' on' : ''), opt.label);
      b.type = 'button';
      b.onclick = () => {
        if (d.aspect === opt.value) return;
        d.aspect = opt.value;
        save();
        render();
      };
      pills.append(b);
    }
    row.append(pills);

    const modeBadge = el('span', 'hg-mode-badge', '标准版');
    modeBadge.title = '锁定标准版动作引擎';
    row.append(modeBadge);

    const toggleLbl = el('label', 'hg-toggle');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = d.expressiveMotion !== false;
    cb.onchange = () => {
      d.expressiveMotion = cb.checked;
      save();
    };
    toggleLbl.append(cb, el('span', '', '更富表现力动作'));
    row.append(toggleLbl);

    return row;
  }

  function problems(d) {
    const out = [];
    if (!d.image?.id) out.push('人像图');
    if (!d.audio?.id) out.push('音频');
    else if (Number(d.audio.durationSec) > MAX_AUDIO_SEC) {
      out.push(`音频超过 60 秒上限（当前 ${Number(d.audio.durationSec).toFixed(1)}s）`);
    }
    return out;
  }

  function toSubmitItem(b, idx) {
    const d = normDraft(b?.draft || b);
    const taskName = String(d.name || '').trim() || `HeyGen_${String(idx + 1).padStart(2, '0')}`;
    const aspect = normAspect(d.aspect);
    const dur = Number(d.audio?.durationSec || 0);
    return {
      name: taskName,
      productName: taskName,
      title: taskName,
      aspect,
      ratio: aspect,
      mode: 'standard',
      expressiveMotion: d.expressiveMotion !== false,
      imageId: d.image.id,
      imageName: d.image.name,
      image: { id: d.image.id, name: d.image.name, type: d.image.type || '' },
      audioId: d.audio.id,
      audioName: d.audio.name,
      audioDurationSec: dur,
      durationSec: dur,
      audio: {
        id: d.audio.id,
        name: d.audio.name,
        type: d.audio.type || '',
        size: Number(d.audio.size || 0),
        durationSec: dur
      }
    };
  }

  function addToBatch() {
    const d = draft();
    const p = problems(d);
    if (p.length) return toast('还缺：' + p.join('、'), true);
    const copy = normDraft(clone(d));
    if (editing) {
      const it = S.batch.find(b => b.id === editing);
      if (it) it.draft = copy;
      editing = null;
      S.draft = normDraft(Tk.store.get('heygenKeepDraft', null) || blank());
      Tk.store.set('heygenKeepDraft', null);
      toast('已保存修改');
    } else {
      S.batch.push({ id: uid('hgb_'), draft: copy });
      d.name = '';
      toast('已加入制作批次');
    }
    save();
    render();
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
        Tk.store.set('heygenImmediate', null);
      }
      save();

      const h = Tk.data.heygen || {};
      const allAccs = Array.isArray(h.accounts) ? h.accounts : [];
      const enabledAccs = allAccs.filter(a => a.enabled !== false);
      if (allAccs.length && !enabledAccs.length) {
        toast(`已加入 ${items.length} 条 HeyGen 任务（请到账号池勾选 HeyGen 账号）`);
      } else {
        if (Tk.call && Tk.data.settings && !Tk.data.settings.running) {
          await Tk.call('setRunning', { running: true }).catch(() => {});
        }
        toast(`已提交 ${items.length} 条 HeyGen 任务`);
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
    let im = Tk.store.get('heygenImmediate', null);
    if (!im || im.snapshot !== snapshot) im = { snapshot, item: { id: uid('hgb_'), draft: clone(d) } };
    Tk.store.set('heygenImmediate', im);
    return submitItems([im.item], false);
  }

  function clearDraft() {
    const ids = idsOf(draft());
    S.draft = blank();
    save();
    render();
    if (!editing) void dropUnused(ids);
  }

  function startEdit(b) {
    if (!editing) Tk.store.set('heygenKeepDraft', S.draft || null);
    editing = b.id;
    S.draft = normDraft(clone(b.draft));
    save();
    render();
  }

  function cancelEdit() {
    editing = null;
    S.draft = normDraft(Tk.store.get('heygenKeepDraft', null) || blank());
    Tk.store.set('heygenKeepDraft', null);
    save();
    render();
  }

  function composer() {
    const d = draft();
    const card = el('div', 'card rh-comp' + (editing ? ' editing' : ''));
    card.append(headRow(d));

    const body = el('div', 'rh-cbody');
    const media = el('div', 'hg-media-grid');
    media.append(portraitZone(d), audioZone(d));
    body.append(media, paramRow(d));
    card.append(body);

    const foot = el('div', 'rh-foot');
    if (editing) {
      foot.append(el('span', 'grow'), Tk.btn('取消', cancelEdit), Tk.btn('保存修改', addToBatch, 'primary'));
    } else {
      foot.append(
        el('span', 'grow'),
        Tk.btn('加入批次', addToBatch),
        Tk.btn(submitting ? '提交中…' : '提交生成', submitCurrent, 'primary')
      );
    }
    if (submitting) for (const b of foot.querySelectorAll('button')) b.disabled = true;
    card.append(foot);
    return card;
  }

  function renderBatch() {
    const box = $('heygen-side');
    if (!box) return;
    box.replaceChildren();
    const head = el('div', 'rh-bh');
    head.append(el('h2', '', '制作批次'), el('span', 'rh-count', String(S.batch.length)));
    box.append(head);
    if (!S.batch.length) box.append(el('p', 'muted small rh-empty', '暂无待提交任务'));

    const list = el('div', 'rh-blist');
    S.batch.forEach((b, i) => {
      const d = b.draft;
      const it = el('div', 'rh-item' + (editing === b.id ? ' editing' : ''));
      const durStr = Number(d.audio?.durationSec) > 0 ? `${Number(d.audio.durationSec).toFixed(1)}s` : '';
      it.title = `${normAspect(d.aspect)} · 标准版${d.expressiveMotion !== false ? ' · 表现力' : ''}${durStr ? ` · ${durStr}` : ''}`;
      it.draggable = true;
      it.addEventListener('dragstart', e => {
        dragFrom = i;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/x-hg-item', String(i));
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
        save();
        renderBatch();
      });
      it.addEventListener('dragend', () => { dragFrom = null; });

      const ops = el('div', 'rh-iops');
      ops.append(
        Tk.btn('编辑', () => startEdit(b), 'link'),
        Tk.btn('复制', () => {
          S.batch.splice(i + 1, 0, { id: uid('hgb_'), draft: normDraft(clone(d)) });
          save();
          renderBatch();
        }, 'link'),
        Tk.btn('删除', () => {
          S.batch.splice(i, 1);
          if (editing === b.id) cancelEdit();
          save();
          render();
          void dropUnused(idsOf(d));
        }, 'link danger')
      );

      const ts = el('div', 'rh-ithumbs');
      if (d.image?.id) {
        const im = el('img');
        void loadThumb(im, d.image.id);
        ts.append(im);
      } else {
        ts.append(el('span', 'rh-ithumb-a', '图'));
      }

      const displayName = String(d.name || '').trim() || d.audio?.name?.replace(/\.[^.]+$/, '') || `任务 ${String(i + 1).padStart(2, '0')}`;
      it.append(ts, el('b', 'rh-iname', displayName));
      if (durStr) it.append(el('span', 'hg-bmeta', durStr));
      it.append(ops);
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
      save();
      render();
      void dropUnused(ids);
    }, 'wide');
    clr.disabled = !S.batch.length;
    box.append(sub, clr);
  }

  function render() {
    const box = $('heygen-create');
    if (!box) return;
    injectCss();
    S = S || load();
    const grid2 = el('div', 'create-grid');
    const main = el('div', 'col-main');
    main.append(composer());
    const side = el('aside', 'col-side card rh-side');
    side.id = 'heygen-side';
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
    const box = $('heygen-create');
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
      const allFiles = [...(e.dataTransfer?.files || [])];
      const imgFiles = allFiles.filter(Tk.maybeImg);
      const audFiles = allFiles.filter(isAudioFile);
      if (imgFiles.length) void setPortraitFile(imgFiles);
      if (audFiles.length) void setAudioFile(audFiles);
    });
    box.addEventListener('paste', e => {
      const files = extractPasteImages(e.clipboardData);
      if (!files.length) return;
      e.preventDefault(); e.stopPropagation();
      void setPortraitFile(files);
    });
    document.addEventListener('paste', e => {
      if (Tk.tab !== 'create' || box.hidden || document.querySelector('.ask-mask')) return;
      if (e.target && box.contains(e.target)) return;
      const files = extractPasteImages(e.clipboardData);
      if (!files.length) return;
      e.preventDefault(); e.stopPropagation();
      void setPortraitFile(files);
    });
  }

  Tk.renderHeyGenCreate = full => {
    init();
    if (full || !$('heygen-side')) return render();
  };

  if (!Tk.showHeyGenCreate) {
    Tk.showHeyGenCreate = () => {
      Tk.store.set('createPlat', 'heygen');
      if (Tk.createShell?.renderPlatforms) Tk.createShell.renderPlatforms();
      else Tk.renderHeyGenCreate(true);
    };
  }

  Tk.heygenRedo = async t => {
    const r = await send('redo', { id: t.id }).catch(() => null);
    init();
    S = S || load();
    const d0 = r?.draft || r?.task || t || {};
    const cur = S.draft;
    const busy = cur && idsOf(cur).length > 0;
    if (editing) cancelEdit();
    if (busy && !(await Tk.ask('HeyGen 新建任务已有内容，替换为这条任务？', '替换'))) return;

    const d = blank();
    d.name = String(d0.name || d0.title || d0.productName || t.productName || '').trim();
    d.aspect = normAspect(d0.aspect || d0.ratio || t.aspect || t.ratio || t.settings?.aspect);
    d.mode = 'standard';
    d.expressiveMotion = (d0.expressiveMotion ?? t.expressiveMotion ?? t.settings?.expressiveMotion) !== false;

    if (r?.imageAsset?.blob) {
      d.image = await putMedia('hg_img_', new File([r.imageAsset.blob], r.imageAsset.name || '人像图.png', { type: r.imageAsset.type || r.imageAsset.blob.type }));
    } else if (r?.imageAsset?.id || r?.imageAsset?.imageId) {
      d.image = { id: r.imageAsset.id || r.imageAsset.imageId, name: r.imageAsset.name || '人像图', type: r.imageAsset.type || '' };
    } else if (d0.image?.id || d0.imageId || t.imageId) {
      d.image = {
        id: d0.image?.id || d0.imageId || t.imageId,
        name: d0.image?.name || d0.imageName || t.imageName || '人像图',
        type: d0.image?.type || ''
      };
    }

    if (r?.audioAsset?.blob) {
      const f = new File([r.audioAsset.blob], r.audioAsset.name || '音频.mp3', { type: r.audioAsset.type || r.audioAsset.blob.type });
      const stored = await putMedia('hg_aud_', f);
      stored.durationSec = Number(r.audioAsset.durationSec || d0.audioDurationSec || t.audioDurationSec || 0);
      d.audio = stored;
    } else if (r?.audioAsset?.id || r?.audioAsset?.audioId) {
      d.audio = {
        id: r.audioAsset.id || r.audioAsset.audioId,
        name: r.audioAsset.name || '音频',
        type: r.audioAsset.type || '',
        size: Number(r.audioAsset.size || 0),
        durationSec: Number(r.audioAsset.durationSec || d0.audioDurationSec || t.audioDurationSec || 0)
      };
    } else if (d0.audio?.id || d0.audioId || t.audioId) {
      d.audio = {
        id: d0.audio?.id || d0.audioId || t.audioId,
        name: d0.audio?.name || d0.audioName || t.audioName || '音频',
        type: d0.audio?.type || '',
        size: Number(d0.audio?.size || 0),
        durationSec: Number(d0.audio?.durationSec || d0.audioDurationSec || t.audioDurationSec || t.durationSec || 0)
      };
    }

    const old = cur ? idsOf(cur) : [];
    S.draft = d;
    save();
    if (Tk.showHeyGenCreate) Tk.showHeyGenCreate();
    Tk.showTab('create');
    render();
    void dropUnused(old);
    toast('已放回新建任务');
  };

  Tk.createModules = Tk.createModules || {};
  Tk.createModules.heygen = { render: Tk.renderHeyGenCreate, redo: Tk.heygenRedo };
})();
