/* 新建任务 · ChatGPT 生图（独立平台模块：文生图 / 参考生图 0~10 张参考图、比例、出图量 1~4、单条立即生成与右侧制作批次） */
(() => {
  'use strict';
  const { $, el, toast } = Tk;
  const DB = window.BAMFlowDB;
  const meta = () => window.BAMPlatforms?.gpt;
  const gptCall = async (op, p = {}) => {
    const r = await browser.runtime.sendMessage({ type: 'bam.gpt', op, ...p });
    if (!r?.ok) throw Error(r?.error || 'ChatGPT 后台未响应');
    return r.data;
  };

  const MODULES = [
    { id: 'text', name: '文生图', images: null },
    { id: 'ref', name: '参考生图', images: { min: 0, max: 10 } }
  ];
  const ASPECTS = ['自动', '1:1', '2:3', '3:2', '9:16', '16:9'];
  const mod = id => MODULES.find(m => m.id === id) || MODULES[0];
  const uid = p => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  const clone = v => structuredClone(v);
  const clampCopies = () => 1;

  function blank(id) {
    const m = mod(id);
    const d = {
      name: '',
      aspect: '自动',
      copies: 1,
      prompt: ''
    };
    if (m.images) d.images = [];
    return d;
  }

  let S = null, editing = null;
  const load = () => {
    const s = Tk.store.get('gptCreate1', null);
    return s && s.drafts ? s : { module: 'text', drafts: {}, batch: [] };
  };
  const save = () => Tk.store.set('gptCreate1', S);
  const draft = () => {
    const d = (S.drafts[S.module] = S.drafts[S.module] || blank(S.module));
    d.copies = clampCopies(d.copies);
    if (!ASPECTS.includes(d.aspect)) d.aspect = '自动';
    return d;
  };

  async function putFile(file) {
    const id = uid('gpt_img_');
    await DB.putImage({ id, name: file.name, nameRaw: file.name, type: file.type || 'image/png', blob: file, createdAt: Date.now() });
    return { id, name: file.name, type: file.type || 'image/png' };
  }
  const idsOf = d => (d.images || []).filter(Boolean).map(x => x.id);
  const inUse = () => new Set([...Object.values(S.drafts), ...S.batch.map(b => b.draft)].flatMap(idsOf));
  async function dropUnused(ids) {
    const keep = inUse();
    for (const id of ids) if (id && !keep.has(id)) await DB.deleteImage(id).catch(() => {});
  }

  async function fillImages(list, files, from, max, free = true) {
    const { ok: imgs, bad } = await Tk.prepImages(files, { heic: true });
    imgs.sort(byName);
    Tk.imgFail(bad);
    if (!imgs.length) {
      if (!bad.length) toast('请放入图片（支持 JPG / PNG / WEBP / GIF / BMP / AVIF 等）', true);
      return;
    }
    const first = (list.findIndex(x => !x) + 1 || list.length + 1) - 1;
    let i = from == null ? first : from;
    if (free && from != null && !list[from] && first < from) i = first;
    const old = [];
    for (const f of imgs) {
      if (i >= max) { toast(`ChatGPT 单任务最多支持 ${max} 张参考图`, true); break; }
      if (list[i]) old.push(list[i].id);
      list[i] = await putFile(f);
      i++;
    }
    for (let k = 0; k < list.length; k++) if (list[k] === undefined) list[k] = null;
    save(); render(); dropUnused(old);
  }

  let dragSrc = null;
  function moveTo(list, i) {
    if (!dragSrc) return false;
    const { list: L, i: a } = dragSrc;
    dragSrc = null;
    if (L === list && a === i) return true;
    const tmp = list[i] || null;
    list[i] = L[a] || null;
    L[a] = tmp;
    for (const x of [L, list]) for (let k = 0; k < x.length; k++) if (x[k] === undefined) x[k] = null;
    save(); render();
    return true;
  }

  function tile(list, i, label, max, free = true) {
    const v = list[i];
    const box = el('div', 'rh-tile' + (v ? ' has' : ''));
    box.title = v ? v.name : '';
    const pick = el('input');
    pick.type = 'file'; pick.accept = 'image/*'; pick.multiple = true; pick.hidden = true;
    pick.onchange = () => { fillImages(list, pick.files, i, max, free); pick.value = ''; };
    if (v) {
      const im = el('img'); im.alt = v.name; im.draggable = false;
      Tk.thumb(v.id).then(u => { if (u) im.src = u; });
      box.append(im);
    } else {
      box.append(el('span', 'rh-add', '+'));
    }
    box.append(el('span', 'rh-tag', label));
    box.onclick = () => pick.click();
    box.draggable = !!v;
    box.addEventListener('dragstart', e => {
      dragSrc = { list, i };
      e.dataTransfer.setData('text/x-gpt-tile', '1');
      e.dataTransfer.effectAllowed = 'move';
      box.classList.add('lift');
      document.getElementById('gpt-create')?.classList.add('dragging');
    });
    box.addEventListener('dragend', () => {
      box.classList.remove('lift');
      document.getElementById('gpt-create')?.classList.remove('dragging');
      setTimeout(() => { dragSrc = null; }, 0);
    });
    box.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); box.classList.add('over'); });
    box.addEventListener('dragleave', () => box.classList.remove('over'));
    box.addEventListener('drop', e => {
      e.preventDefault(); e.stopPropagation(); box.classList.remove('over');
      if (moveTo(list, i)) return;
      if (e.dataTransfer.files.length) fillImages(list, e.dataTransfer.files, i, max, free);
    });
    if (v) {
      const x = el('button', 'rh-x', '✕');
      x.type = 'button'; x.title = '移除';
      x.onclick = e => { e.stopPropagation(); list[i] = null; save(); render(); dropUnused([v.id]); };
      box.append(x);
    }
    box.append(pick);
    return box;
  }

  function segStrip(list, show, max) {
    const filled = list.reduce((n, x, k) => (x ? k + 1 : n), 0);
    const n = Math.min(max, Math.max(show, filled));
    const row = el('div', 'rh-grid3');
    for (let i = 0; i < n; i++) row.append(tile(list, i, `图 ${i + 1}`, max));
    if (filled >= n && n < max) {
      const more = el('button', 'rh-more-tile', '+');
      more.type = 'button'; more.title = '再加图片（最多 10 张）';
      const pick = el('input'); pick.type = 'file'; pick.accept = 'image/*'; pick.multiple = true; pick.hidden = true;
      pick.onchange = () => { fillImages(list, pick.files, n, max, true); pick.value = ''; };
      more.onclick = () => pick.click();
      more.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); more.classList.add('over'); });
      more.addEventListener('dragleave', () => more.classList.remove('over'));
      more.addEventListener('drop', e => {
        e.preventDefault(); e.stopPropagation(); more.classList.remove('over');
        if (moveTo(list, n)) return;
        if (e.dataTransfer.files.length) fillImages(list, e.dataTransfer.files, n, max, true);
      });
      row.append(more, pick);
    }
    return row;
  }

  function promptBox(holder, ph) {
    const wrap = el('div', 'rh-pwrap');
    const ta = el('textarea', 'rh-prompt');
    ta.placeholder = ph;
    ta.value = holder.prompt || '';
    const count = el('span', 'rh-pcount');
    const clr = Tk.btn('清空', () => { holder.prompt = ''; ta.value = ''; save(); mark(); ta.focus(); }, 'rh-pclear', '清空生成词');
    const mark = () => {
      const n = ta.value.length;
      wrap.classList.toggle('has', n > 0);
      count.textContent = n ? `${n} 字` : '';
    };
    ta.oninput = () => { holder.prompt = ta.value; save(); mark(); };
    const bar = el('div', 'rh-pbar');
    bar.append(count, el('span', 'grow'), clr);
    wrap.append(ta, bar);
    mark();
    return wrap;
  }

  const pf = (label, ctl) => { const f = el('div', 'rh-pf'); f.append(el('span', 'muted', label), ctl); return f; };

  function headRow(m, d) {
    const row = el('div', 'rh-head');
    const name = el('input', 'rh-name');
    name.type = 'text'; name.maxLength = 80;
    name.placeholder = '任务名称（选填）';
    name.value = d.name || '';
    name.oninput = () => { d.name = name.value; save(); };

    const ps = el('div', 'rh-hparams');
    const aSel = el('select', 'rh-asel');
    aSel.title = '画面比例';
    for (const val of ASPECTS) aSel.append(Object.assign(el('option', '', val), { value: val }));
    aSel.value = ASPECTS.includes(d.aspect) ? d.aspect : '自动';
    aSel.onchange = () => { d.aspect = aSel.value; save(); };
    ps.append(pf('比例', aSel));

    row.append(name, ps);
    return row;
  }

  function problems(m, d) {
    const out = [];
    const imgs = (d.images || []).filter(Boolean);
    if (imgs.length > 10) out.push('参考图片超出 10 张上限');
    if (!String(d.prompt || '').trim() && (m.id === 'text' || imgs.length === 0)) out.push('提示词');
    const gm = meta();
    if (gm && gm.validateParams) {
      const v = gm.validateParams({
        mode: m.id === 'text' ? '文生图' : '参考生图',
        aspect: d.aspect,
        copies: clampCopies(d.copies),
        imageCount: m.id === 'text' ? 0 : imgs.length,
        prompt: d.prompt
      });
      if (!v.ok) out.push(v.error);
    }
    return out;
  }

  function addToBatch() {
    const m = mod(S.module), d = draft(), p = problems(m, d);
    if (p.length) return toast('请检查：' + p.join('；'), true);
    const copy = clone(d);
    if (editing) {
      const it = S.batch.find(b => b.id === editing);
      if (it) { it.module = S.module; it.draft = copy; }
      editing = null;
      S.drafts[S.module] = Tk.store.get('gptKeep_' + S.module, null) || blank(S.module);
      Tk.store.set('gptKeep_' + S.module, null);
      toast('已保存修改');
    } else {
      S.batch.push({ id: uid('gb_'), module: S.module, draft: copy });
      d.name = '';
      toast('已加入制作批次');
    }
    save(); render();
  }

  let submitting = false;
  async function submitItems(items, fromBatch) {
    if (submitting) return;
    for (const b of items) {
      const p = problems(mod(b.module), b.draft);
      if (p.length) return toast('请检查：' + p.join('；'), true);
    }
    submitting = true; render();
    try {
      const batchName = `ChatGPT_${Tk.defaultBatch()}`;
      const products = items.map((b, idx) => {
        const d = b.draft;
        const imgs = b.module === 'text' ? [] : (d.images || []).filter(Boolean);
        const taskName = (d.name || '').trim() || `ChatGPT_${String(idx + 1).padStart(2, '0')}`;
        return {
          name: taskName,
          segments: [{
            name: taskName,
            imageId: imgs[0]?.id || null,
            imageIds: imgs.map(x => x.id),
            imageName: imgs.length ? (imgs.length === 1 ? imgs[0].name : `${imgs.length}张参考图`) : '文生图',
            prompt: String(d.prompt || '').trim(),
            aspect: d.aspect || '自动',
            copies: clampCopies(d.copies),
            settings: {
              mode: imgs.length ? '参考生图' : '文生图',
              aspect: d.aspect || '自动',
              copies: clampCopies(d.copies)
            }
          }]
        };
      });
      const r = await gptCall('add', {
        platform: 'gpt',
        batchName,
        settings: {
          aspect: items[0]?.draft?.aspect || '自动',
          copies: clampCopies(items[0]?.draft?.copies)
        },
        products
      });
      await gptCall('setRunning', { running: true }).catch(() => {});
      if (fromBatch) {
        const sent = new Set(items.map(b => b.id));
        S.batch = S.batch.filter(b => !sent.has(b.id));
      } else {
        draft().name = '';
      }
      save();
      toast(`已提交 ${r.added || items.length} 条 ChatGPT 任务并开始执行`);
      await Tk.refresh();
      Tk.expandBatch();
      Tk.showTab('queue');
    } catch (e) {
      toast('提交失败：' + (e.message || String(e)), true);
    } finally {
      submitting = false; render();
    }
  }

  function submitCurrent() {
    const item = { id: uid('gb_'), module: S.module, draft: clone(draft()) };
    return submitItems([item], false);
  }

  function clearDraft() {
    const ids = idsOf(draft());
    S.drafts[S.module] = blank(S.module);
    if (!editing) { save(); render(); dropUnused(ids); return; }
    save(); render();
  }

  function startEdit(b) {
    if (!editing) Tk.store.set('gptKeep_' + b.module, S.drafts[b.module] || null);
    editing = b.id; S.module = b.module; S.drafts[b.module] = clone(b.draft);
    save(); render();
  }

  function cancelEdit() {
    editing = null;
    S.drafts[S.module] = Tk.store.get('gptKeep_' + S.module, null) || blank(S.module);
    Tk.store.set('gptKeep_' + S.module, null);
    save(); render();
  }

  function composer() {
    const m = mod(S.module), d = draft();
    const card = el('div', 'card rh-comp' + (editing ? ' editing' : ''));
    const tabs = el('div', 'rh-tabs');
    for (const x of MODULES) {
      const b = Tk.btn(x.name, () => {
        if (editing) return toast('请先保存或取消当前编辑', true);
        if (S.module !== x.id) { S.module = x.id; save(); render(); }
      }, S.module === x.id ? 'on' : '');
      tabs.append(b);
    }
    tabs.append(el('span', 'grow'));
    if (editing) tabs.append(el('span', 'rh-editing', '正在编辑批次里的任务'));
    else tabs.append(Tk.btn('清空', clearDraft, 'ghost sm', '清空当前填写的内容'));
    card.append(tabs, headRow(m, d));

    const body = el('div', 'rh-cbody');
    const ta = promptBox(d, m.id === 'ref' ? '描述你想基于参考图生成的画面（支持拖拽或粘贴最多 10 张参考图）' : '描述你想让 ChatGPT 生成的图片画面…');
    if (m.images) {
      const pair = el('div', 'rh-seg-b rh-multi');
      pair.append(segStrip(d.images, 3, m.images.max));
      pair.append(ta);
      body.append(pair);
    } else {
      body.append(ta);
    }
    card.append(body);

    const foot = el('div', 'rh-foot');
    foot.append(el('span', 'grow'));
    if (editing) foot.append(Tk.btn('取消', cancelEdit), Tk.btn('保存修改', addToBatch, 'primary'));
    else foot.append(Tk.btn('加入批次', addToBatch), Tk.btn(submitting ? '提交中…' : '立即生成', submitCurrent, 'primary'));
    if (submitting) for (const b of foot.querySelectorAll('button')) b.disabled = true;
    card.append(foot);
    return card;
  }

  const thumbs = b => (b.module === 'text' ? [] : (b.draft.images || []).filter(Boolean));
  let dragFrom = null;
  function renderBatch() {
    const box = $('gpt-side'); if (!box) return;
    box.replaceChildren();
    const head = el('div', 'rh-bh');
    head.append(el('h2', '', '制作批次'), el('span', 'rh-count', String(S.batch.length)));
    box.append(head);
    if (!S.batch.length) box.append(el('p', 'muted small rh-empty', '还没有待生成的任务'));
    const list = el('div', 'rh-blist');
    S.batch.forEach((b, i) => {
      const d = b.draft, it = el('div', 'rh-item' + (editing === b.id ? ' editing' : ''));
      const ratioStr = d.aspect || '自动';
      it.title = `${mod(b.module).name} · ${ratioStr}\n${d.prompt || ''}`;
      it.draggable = true;
      it.addEventListener('dragstart', e => { dragFrom = i; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/x-gpt-item', String(i)); });
      it.addEventListener('dragover', e => { if (dragFrom != null) { e.preventDefault(); e.stopPropagation(); it.classList.add('over'); } });
      it.addEventListener('dragleave', () => it.classList.remove('over'));
      it.addEventListener('drop', e => {
        if (dragFrom == null) return;
        e.preventDefault(); e.stopPropagation();
        const [x] = S.batch.splice(dragFrom, 1);
        S.batch.splice(i, 0, x);
        dragFrom = null; save(); renderBatch();
      });
      it.addEventListener('dragend', () => { dragFrom = null; });

      const ops = el('div', 'rh-iops');
      ops.append(
        Tk.btn('编辑', () => startEdit(b), 'link'),
        Tk.btn('复制', () => { S.batch.splice(i + 1, 0, { id: uid('gb_'), module: b.module, draft: clone(d) }); save(); renderBatch(); }, 'link'),
        Tk.btn('删除', () => { S.batch.splice(i, 1); if (editing === b.id) cancelEdit(); save(); render(); dropUnused(idsOf(d)); }, 'link danger')
      );
      const ts = el('div', 'rh-ithumbs'), tl = thumbs(b);
      tl.slice(0, 3).forEach(t => { const im = el('img'); Tk.thumb(t.id).then(u => { if (u) im.src = u; }); ts.append(im); });
      if (!tl.length) ts.append(el('span', 'rh-ithumb-a', '文'));
      if (tl.length > 3) ts.append(el('span', 'rh-more', `+${tl.length - 3}`));
      const titleText = (d.name || '').trim() || `任务 ${String(i + 1).padStart(2, '0')}`;
      const nameNode = el('b', 'rh-iname', `${titleText} (${ratioStr})`);
      it.append(ts, nameNode, ops);
      list.append(it);
    });
    box.append(list);
    const sub = Tk.btn(S.batch.length ? `全部提交 ${S.batch.length} 个` : '全部提交', () => submitItems(clone(S.batch), true), 'primary wide');
    sub.disabled = submitting || !S.batch.length;
    box.append(sub);
    const clr = Tk.btn('清空批次', async () => {
      if (!(await Tk.ask(`清空制作批次里的 ${S.batch.length} 个 ChatGPT 任务？`, '清空', true))) return;
      const ids = S.batch.flatMap(b => idsOf(b.draft));
      S.batch = [];
      if (editing) cancelEdit();
      save(); render(); dropUnused(ids);
    }, 'wide');
    clr.disabled = !S.batch.length;
    box.append(clr);
  }

  function render() {
    const box = $('gpt-create'); if (!box) return;
    S = S || load();
    if (!MODULES.some(m => m.id === S.module)) S.module = 'text';
    const grid = el('div', 'create-grid'), main = el('div', 'col-main');
    main.append(composer());
    const side = el('aside', 'col-side card rh-side'); side.id = 'gpt-side';
    grid.append(main, side);
    box.replaceChildren(grid);
    renderBatch();
  }

  function init() {
    const box = $('gpt-create'); if (!box || box.dataset.ready) return; box.dataset.ready = '1';
    const comp = () => box.querySelector('.rh-comp');
    box.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); if (e.dataTransfer.types.includes('Files')) comp()?.classList.add('filedrag'); });
    box.addEventListener('dragleave', e => { if (!box.contains(e.relatedTarget)) comp()?.classList.remove('filedrag'); });
    box.addEventListener('drop', () => comp()?.classList.remove('filedrag'), true);
    box.addEventListener('drop', e => {
      e.preventDefault(); e.stopPropagation();
      if (dragSrc) { dragSrc = null; return; }
      const files = [...e.dataTransfer.files].filter(Tk.maybeImg); if (!files.length) return;
      const m = mod(S.module);
      if (!m.images) { S.module = 'ref'; save(); }
      const m2 = mod(S.module), d2 = draft();
      fillImages(d2.images, files, null, m2.images.max);
    });
    box.addEventListener('paste', e => {
      e.stopPropagation();
      const files = [...((e.clipboardData && e.clipboardData.files) || [])].filter(Tk.maybeImg); if (!files.length) return;
      const m = mod(S.module);
      if (!m.images) { S.module = 'ref'; save(); }
      const m2 = mod(S.module);
      e.preventDefault();
      fillImages(draft().images, files, null, m2.images.max);
    });
  }

  Tk.renderGptCreate = () => { init(); render(); };
  Tk.refreshGptSide = () => {
    const side = $('gpt-side'); if (!S || !side) return;
    if (side.contains(document.activeElement)) return;
    renderBatch();
  };

  Tk.gptRedo = async t => {
    init(); S = S || load();
    const refIds = Array.isArray(t.imageIds) && t.imageIds.length ? t.imageIds.filter(Boolean) : (t.imageId ? [t.imageId] : []);
    const targetMod = refIds.length === 0 ? 'text' : 'ref';
    if (editing) cancelEdit();
    const d = blank(targetMod);
    d.name = t.productName || '';
    d.prompt = t.prompt || '';
    const rawAspect = t.settings?.aspect || t.aspect || '自动';
    d.aspect = ASPECTS.includes(rawAspect) ? rawAspect : '自动';
    d.copies = clampCopies(t.copies || t.settings?.copies || 1);
    if (refIds.length) {
      d.images = [];
      for (let i = 0; i < Math.min(10, refIds.length); i++) {
        const rec = await DB.getImage(refIds[i]).catch(() => null);
        if (rec && rec.blob) {
          d.images[i] = await putFile(new File([rec.blob], rec.name || `参考图${i + 1}.png`, { type: rec.type || rec.blob.type || 'image/png' }));
        }
      }
    }
    S.module = targetMod;
    S.drafts[targetMod] = d;
    save();
    Tk.store.set('createPlat', 'gpt');
    Tk.showTab('create');
    if (Tk.showGptCreate) Tk.showGptCreate();
    render();
    toast('已载入到 ChatGPT，修改后可点「立即生成」或「加入批次」');
  };

  Tk.createModules = Tk.createModules || {};
  Tk.createModules.gpt = { render: Tk.renderGptCreate, refreshSide: Tk.refreshGptSide, redo: Tk.gptRedo };
})();
