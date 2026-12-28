/* 新建任务模块 · Muse 生图（单页极简风：0 张参考图自动为「文生图」，1~8 张自动切换「图片编辑」） */
(() => {
  'use strict';
  const { $, el, toast } = Tk, DB = window.BAMFlowDB;
  const STORAGE_KEY = 'musesImageCreate1';
  const MAX_IMAGES = 8;
  const ASPECTS = ['9:16', '16:9', '1:1', '3:4', '4:3', '自动'];
  const DEFAULT_ASPECT = '9:16';
  const uid = p => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  const clone = v => structuredClone(v);

  function normAspect(v) {
    if (window.BAMMusesImageMeta?.normalizeRatio) {
      return window.BAMMusesImageMeta.normalizeRatio(v, DEFAULT_ASPECT);
    }
    return ASPECTS.includes(v) ? v : DEFAULT_ASPECT;
  }
  function blank() {
    return { name: '', aspect: DEFAULT_ASPECT, images: [], prompt: '' };
  }
  function normDraft(raw) {
    const d = Object.assign(blank(), raw || {});
    d.name = String(d.name || '');
    d.aspect = normAspect(d.aspect);
    d.images = Array.isArray(d.images) ? d.images.slice(0, MAX_IMAGES) : [];
    d.prompt = String(d.prompt || '');
    return d;
  }

  let S = null, editing = null, submitting = false, dragSrc = null, dragFrom = null;

  function injectCss() {
    if ($('muses-image-create-css')) return;
    const st = el('style');
    st.id = 'muses-image-create-css';
    st.textContent = `
      #muses-image-create .create-grid{margin-top:0}
      #muses-image-create.dragging .rh-tile:not(.lift){border-color:var(--accent-line)}
      #muses-image-create .mi-ref-sec{display:flex;flex-direction:column;gap:8px;padding-top:10px;border-top:1px solid var(--line)}
      #muses-image-create .mi-ref-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px}
      #muses-image-create .mi-mode-badge{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;background:var(--soft2);color:var(--muted)}
      #muses-image-create .mi-mode-badge.edit{background:var(--accent-soft);color:var(--accent-fg,var(--accent))}
      #muses-image-create .mi-aspect-row{display:flex;align-items:center;flex-wrap:wrap;gap:6px;padding-top:10px;border-top:1px solid var(--line)}
      #muses-image-create .mi-aspect-lbl{font-size:12px;color:var(--muted);margin-right:4px}
      #muses-image-create .mi-pill{border:1px solid var(--line2);background:transparent;color:var(--text);border-radius:999px;padding:3px 10px;font-size:12px;line-height:1.4;cursor:pointer;transition:border-color .15s,background .15s,color .15s}
      #muses-image-create .mi-pill:hover:not(.on){background:var(--soft2)}
      #muses-image-create .mi-pill.on{border-color:var(--accent);background:var(--accent-soft);color:var(--accent-fg,var(--accent));font-weight:600}
    `;
    document.head.append(st);
  }

  const load = () => {
    const raw = Tk.store.get(STORAGE_KEY, null);
    if (raw && typeof raw === 'object') {
      return {
        draft: normDraft(raw.draft),
        batch: Array.isArray(raw.batch) ? raw.batch.map(b => ({ id: b.id || uid('mib_'), draft: normDraft(b.draft) })) : []
      };
    }
    return { draft: blank(), batch: [] };
  };
  const save = () => { if (S) Tk.store.set(STORAGE_KEY, S); };
  const draft = () => (S.draft = normDraft(S.draft));
  const send = async (op, payload = {}) => {
    const msg = { type: 'bam.musesImage', op, ...payload };
    const r = Tk.sendBg ? await Tk.sendBg(msg) : await browser.runtime.sendMessage(msg);
    if (!r?.ok) throw Error(r?.error || '后台没有响应');
    return r.data;
  };

  // ---- 参考图存储（BAMFlowDB IndexedDB，0~8 张） ----
  async function putFile(file) {
    const id = uid('mi_img_');
    await DB.putImage({ id, name: file.name, type: file.type || '', blob: file, createdAt: Date.now() });
    return { id, name: file.name, type: file.type || '', size: Number(file.size || 0) };
  }
  const idsOf = d => (d?.images || []).filter(Boolean).map(x => x.id);
  const inUse = () => new Set([S?.draft, ...(S?.batch || []).map(b => b.draft)].flatMap(idsOf));
  async function dropUnused(ids) {
    const keep = inUse();
    for (const id of ids || []) if (id && !keep.has(id)) await DB.deleteImage(id).catch(() => {});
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
      $('muses-image-create')?.classList.add('dragging');
    });
    box.addEventListener('dragend', () => {
      box.classList.remove('lift');
      $('muses-image-create')?.classList.remove('dragging');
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

  function refStrip(list, show = 3, max = MAX_IMAGES) {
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

  function headRow(d) {
    const row = el('div', 'rh-head');
    const name = el('input', 'rh-name');
    name.type = 'text'; name.maxLength = 80; name.placeholder = '任务名称（选填）';
    name.value = d.name;
    name.oninput = () => { d.name = name.value; save(); };

    const ps = el('div', 'rh-hparams');
    if (editing) {
      ps.append(el('span', 'rh-editing', '正在编辑批次里的任务'));
    } else {
      ps.append(Tk.btn('清空', clearDraft, 'ghost sm', '清空当前填写的内容'));
    }

    row.append(name, ps);
    return row;
  }

  function promptBox(holder) {
    const wrap = el('div', 'rh-pwrap');
    const ta = el('textarea', 'rh-prompt');
    ta.placeholder = '描述画面内容，或上传参考图后输入编辑指令';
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
    }, 'rh-pclear', '清空提示词');
    ta.oninput = () => { holder.prompt = ta.value; save(); mark(); };
    const bar = el('div', 'rh-pbar');
    bar.append(count, el('span', 'grow'), clr);
    wrap.append(ta, bar);
    mark();
    return wrap;
  }

  function refSection(d) {
    const imgs = (d.images || []).filter(Boolean);
    const isEdit = imgs.length > 0;
    const sec = el('div', 'mi-ref-sec');
    const head = el('div', 'mi-ref-head');
    const left = el('div', 'row');
    left.style.gap = '8px';
    left.append(
      el('span', 'muted', `参考图（可选，${imgs.length}/${MAX_IMAGES}）`),
      el('span', 'mi-mode-badge' + (isEdit ? ' edit' : ''), isEdit ? '图片编辑' : '文生图')
    );
    head.append(left);
    sec.append(head, refStrip(d.images, 3, MAX_IMAGES));
    return sec;
  }

  function aspectRow(d) {
    d.aspect = normAspect(d.aspect);
    const row = el('div', 'mi-aspect-row');
    row.append(el('span', 'mi-aspect-lbl', '比例'));
    for (const a of ASPECTS) {
      const b = el('button', 'mi-pill' + (d.aspect === a ? ' on' : ''), a);
      b.type = 'button';
      b.setAttribute('aria-pressed', d.aspect === a ? 'true' : 'false');
      b.onclick = () => {
        if (d.aspect === a) return;
        d.aspect = a;
        save();
        render();
      };
      row.append(b);
    }
    return row;
  }

  // ---- 校验与提交 ----
  function problems(d) {
    const out = [];
    const imgs = (d.images || []).filter(Boolean);
    if (imgs.length > MAX_IMAGES) out.push(`参考图最多 ${MAX_IMAGES} 张`);
    if (!String(d.prompt || '').trim()) out.push('提示词');
    return out;
  }

  function toSubmitItem(b, idx) {
    const d = normDraft(b?.draft || b);
    const imgs = (d.images || []).filter(Boolean).slice(0, MAX_IMAGES);
    const aspect = normAspect(d.aspect);
    const mode = imgs.length > 0 ? 'image_edit' : 'text_to_image';
    const taskName = String(d.name || '').trim() || `Muse生图_${String(idx + 1).padStart(2, '0')}`;
    const prompt = String(d.prompt || '').trim();
    return {
      name: taskName,
      productName: taskName,
      prompt,
      aspect,
      ratio: aspect,
      mode,
      images: imgs.map(x => ({ id: x.id, name: x.name, type: x.type || '' })),
      imageIds: imgs.map(x => x.id),
      imageId: imgs[0]?.id || '',
      imageName: imgs.length ? (imgs.length === 1 ? imgs[0].name : `${imgs.length}张图`) : '文生图'
    };
  }

  function addToBatch() {
    const d = draft(), p = problems(d);
    if (p.length) return toast('还缺：' + p.join('、'), true);
    const copy = normDraft(clone(d));
    copy.images = copy.images.filter(Boolean);
    if (editing) {
      const it = S.batch.find(b => b.id === editing);
      if (it) it.draft = copy;
      editing = null;
      S.draft = normDraft(Tk.store.get('musesImageKeepDraft', null) || blank());
      Tk.store.set('musesImageKeepDraft', null);
      toast('已保存修改');
    } else {
      S.batch.push({ id: uid('mib_'), draft: copy });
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
        Tk.store.set('musesImageImmediate', null);
      }
      save();

      const m = Tk.data.muses || {};
      const allAccs = Array.isArray(m.accounts) ? m.accounts : [];
      const enabledAccs = allAccs.filter(a => a.enabled !== false);
      if (allAccs.length && !enabledAccs.length) {
        toast(`已加入 ${items.length} 条 Muse 生图任务（请到「账号池 · Muse」勾选参与账号）`);
      } else {
        if (Tk.call && Tk.data.settings && !Tk.data.settings.running) {
          await Tk.call('setRunning', { running: true }).catch(() => {});
        }
        toast(`已提交 ${items.length} 条 Muse 生图任务`);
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
    let im = Tk.store.get('musesImageImmediate', null);
    if (!im || im.snapshot !== snapshot) im = { snapshot, item: { id: uid('mib_'), draft: clone(d) } };
    Tk.store.set('musesImageImmediate', im);
    return submitItems([im.item], false);
  }

  function clearDraft() {
    const ids = idsOf(draft());
    S.draft = blank();
    save(); render();
    if (!editing) void dropUnused(ids);
  }

  function startEdit(b) {
    if (!editing) Tk.store.set('musesImageKeepDraft', S.draft || null);
    editing = b.id;
    S.draft = normDraft(clone(b.draft));
    save(); render();
  }

  function cancelEdit() {
    editing = null;
    S.draft = normDraft(Tk.store.get('musesImageKeepDraft', null) || blank());
    Tk.store.set('musesImageKeepDraft', null);
    save(); render();
  }

  function composer() {
    const d = draft(), card = el('div', 'card rh-comp' + (editing ? ' editing' : ''));
    card.append(headRow(d));
    const body = el('div', 'rh-cbody');
    body.append(promptBox(d), refSection(d), aspectRow(d));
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
    const box = $('muses-image-side');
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
      const modeLbl = imgs.length > 0 ? '图片编辑' : '文生图';
      const previewText = String(d.prompt || '').trim().replace(/\s+/g, ' ');
      it.title = `${modeLbl} · ${normAspect(d.aspect)}` + (previewText ? `\n${previewText.slice(0, 120)}` : '');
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
          S.batch.splice(i + 1, 0, { id: uid('mib_'), draft: normDraft(clone(d)) });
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
    const box = $('muses-image-create');
    if (!box) return;
    injectCss();
    S = S || load();
    const grid2 = el('div', 'create-grid'), main = el('div', 'col-main');
    main.append(composer());
    const side = el('aside', 'col-side card rh-side');
    side.id = 'muses-image-side';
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
    const box = $('muses-image-create');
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
      const imgFiles = [...(e.dataTransfer?.files || [])].filter(Tk.maybeImg);
      if (imgFiles.length) void fillImages(draft().images, imgFiles, null, MAX_IMAGES);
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

  Tk.renderMusesImageCreate = full => {
    init();
    if (full || !$('muses-image-side')) return render();
  };

  Tk.showMusesImageCreate = () => {
    Tk.store.set('createPlat', 'muses');
    Tk.store.set('musesCreateSub', 'image');
    if (Tk.createShell?.renderPlatforms) Tk.createShell.renderPlatforms();
  };

  Tk.musesImageRedo = async t => {
    const r = await send('redo', { id: t.id }).catch(() => null);
    init();
    S = S || load();
    const d0 = r?.draft || r?.task || t || {};
    const cur = S.draft;
    const busy = cur && (idsOf(cur).length || String(cur.prompt || '').trim());
    if (editing) cancelEdit();
    if (busy && !(await Tk.ask('Muse 生图新建任务已有内容，换成这条任务的内容？', '替换'))) return;

    const d = blank();
    d.name = String(d0.name || d0.productName || t.productName || '').trim();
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

    const old = cur ? idsOf(cur) : [];
    S.draft = d;
    save();
    if (Tk.showMusesImageCreate) Tk.showMusesImageCreate();
    Tk.showTab('create');
    render();
    void dropUnused(old);
    toast('已放回新建任务，修改后点「提交生成」');
  };

  Tk.createModules = Tk.createModules || {};
  Tk.createModules.muses_image = { render: Tk.renderMusesImageCreate, redo: Tk.musesImageRedo };
})();
