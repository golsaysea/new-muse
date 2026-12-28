/* 新建任务 · Google Vids（独立平台模块，容器 #vids-create）。
 * 规格锁死：固定 720p · 单次生成 1 条 · 月限 6 条（无模型/分辨率/数量选择器）。
 * 仅提供：生成方式（自动 / 文生视频 / 图生视频）、画面比例（9:16 竖屏 / 16:9 横屏）、
 * 视频时长（3秒~15秒全部 13 档，文生/图生均开放）、参考图（0~7 张）、提示词。
 * 支持拖入图片/文件夹、粘贴图片或 Excel 表格、新建空任务（纯文生），提交走 bam.vids op='add'。 */
(() => {
  'use strict';
  const { $, el, X, toast } = Tk;
  const DB = window.BAMFlowDB;
  const meta = () => window.BAMPlatforms?.vids;
  const MAX_REFS = 7;
  const MONTHLY_CLIPS = 6;
  const FALLBACK_DURATIONS = Array.from({ length: 13 }, (_, i) => `${i + 3}秒`);
  const LIM = {
    tableChars: 20 * 1000 * 1000,
    rows: 5000,
    cols: 64,
    cell: 20000,
    dropFiles: 5000,
    images: (Tk.IMG_LIMITS && Tk.IMG_LIMITS.count) || 1000
  };
  const uid = p => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

  const maxRefs = () => meta()?.maxReferenceImages || MAX_REFS;
  const durationsList = () => (Array.isArray(meta()?.durations) && meta().durations.length ? meta().durations : FALLBACK_DURATIONS);
  const parseSec = v => {
    if (meta()?.parseSec) return meta().parseSec(v);
    const n = parseInt(String(v ?? '').replace(/[^\d]/g, ''), 10);
    return Number.isFinite(n) && n > 0 ? Math.max(3, Math.min(15, n)) : 8;
  };
  const resolveMode = (raw, n) => {
    if (meta()?.resolveMode) return meta().resolveMode(raw, n);
    const s = String(raw ?? '').trim().toLowerCase();
    if (/添加动画|图生|animate|image/.test(s)) return 'animate';
    if (/文生|创建|create|text/.test(s)) return 'create';
    return (Number(n) || 0) > 0 ? 'animate' : 'create';
  };
  const modeLabel = m => (meta()?.modeLabel ? meta().modeLabel(m) : (m === 'animate' ? '图生视频' : m === 'create' ? '文生视频' : '自动'));

  const sendVids = async (op, payload = {}) => {
    const msg = { type: 'bam.vids', op, ...payload };
    const r = Tk.sendBg ? await Tk.sendBg(msg) : await browser.runtime.sendMessage(msg);
    if (!r?.ok) throw Error(r?.error || X.noBackend);
    return r.data;
  };

  const newSeg = (extra = {}) => ({
    key: Tk.newKey(),
    images: [],
    imageName: '',
    prompt: '',
    duration: '8秒',
    aspect: '9:16',
    ...extra
  });
  const newProduct = (name = '', segments = [newSeg()]) => ({ key: Tk.newKey(), name, segments });

  let S = null;
  const load = () => {
    const s = Tk.store.get('vidsCreate1', null);
    if (s && Array.isArray(s.products)) {
      return { batchName: Tk.defaultBatch(), mode: 'auto', redo: [], lib: {}, sigs: {}, ...s };
    }
    return { batchName: Tk.defaultBatch(), mode: 'auto', products: [], redo: [], lib: {}, sigs: {} };
  };
  const save = () => Tk.store.set('vidsCreate1', S);
  const allSegs = () => [...S.products.flatMap(p => p.segments), ...S.redo];
  const effMode = g => resolveMode(S.mode, (g.images || []).length);
  const normSeg = g => {
    const raw = {
      mode: S.mode,
      aspect: g.aspect,
      duration: g.duration,
      imageCount: (g.images || []).length
    };
    if (meta()?.normalize) return meta().normalize(raw);
    return {
      model: 'Omni 1.2 Flash',
      mode: resolveMode(raw.mode, raw.imageCount),
      aspect: raw.aspect === '16:9' ? '16:9' : '9:16',
      resolution: '720p',
      count: 1,
      duration: `${parseSec(raw.duration)}秒`
    };
  };

  // ---- 图片存储（与 Flow / Dola 同一图片库 BAMFlowDB）----
  async function putFile(file) {
    const sig = `${file.name}|${file.size}|${file.lastModified}`;
    let id = S.sigs[sig];
    if (!id || !(await DB.getImage(id).catch(() => null))) {
      id = uid('vids_img_');
      await DB.putImage({ id, name: file.name, nameRaw: file.name, type: file.type || 'image/png', blob: file, createdAt: Date.now() });
      S.sigs[sig] = id;
    }
    S.lib[file.name.toLowerCase()] = id;
    return { id, name: file.name };
  }
  async function storeFiles(entries) {
    const out = [];
    const maybeCount = entries.filter(e => Tk.maybeImg(e.file)).length;
    if (maybeCount > LIM.images) toast(`单次最多导入 ${LIM.images} 张图片，超出 ${maybeCount - LIM.images} 张已忽略`, true);
    let seen = 0;
    for (const e of entries) {
      if (Tk.maybeImg(e.file) && ++seen > LIM.images) continue;
      if (!Tk.maybeImg(e.file)) continue;
      const { ok, bad } = await Tk.prepImages([e.file]);
      Tk.imgFail(bad);
      if (!ok.length) continue;
      const rec = await putFile(ok[0]);
      out.push({ ...rec, path: e.path ? e.path.replace(/[^/]+$/, ok[0].name) : ok[0].name });
    }
    return out;
  }
  const libFind = name => {
    const n = String(name || '').trim().toLowerCase();
    if (!n) return null;
    return S.lib[n] || S.lib[Tk.stem(n)] || Object.entries(S.lib).find(([k]) => Tk.stem(k) === Tk.stem(n))?.[1] || null;
  };
  function claimMissing(rec) {
    for (const g of allSegs()) {
      if (!(g.images || []).length && g.imageName
        && Tk.stem(g.imageName).toLowerCase() === Tk.stem(rec.name).toLowerCase()) {
        g.images = [{ id: rec.id, name: rec.name }];
        g.imageName = '';
        return true;
      }
    }
    return false;
  }
  async function addAsProducts(entries) {
    const list = await storeFiles(entries);
    if (!list.length) return;
    const rest = list.filter(x => !claimMissing(x));
    const solo = [], groups = new Map();
    for (const x of rest) {
      const parts = String(x.path || x.name).split('/').filter(Boolean);
      if (parts.length >= 3) {
        const k = parts[1];
        (groups.get(k) || groups.set(k, []).get(k)).push(x);
      } else {
        solo.push(x);
      }
    }
    for (const x of solo) S.products.push(newProduct(Tk.stem(x.name), [newSeg({ images: [{ id: x.id, name: x.name }] })]));
    for (const [name, items] of groups) {
      items.sort((a, b) => Tk.natural(a.name, b.name));
      S.products.push(newProduct(name, items.map(x => newSeg({ images: [{ id: x.id, name: x.name }] }))));
    }
    save();
    render();
    toast(`已加入 ${solo.length + groups.size} 个任务（${list.length} 张图）`);
  }
  async function addToSeg(g, entries, replaceIdx = null) {
    const list = await storeFiles(entries);
    if (!list.length) return;
    const cap = maxRefs();
    g.images = g.images || [];
    for (const rec of list) {
      if (replaceIdx != null && g.images[replaceIdx]) {
        g.images[replaceIdx] = { id: rec.id, name: rec.name };
        replaceIdx = null;
      } else if (g.images.length < cap) {
        g.images.push({ id: rec.id, name: rec.name });
      } else {
        toast(`单片段最多 ${cap} 张参考图`, true);
        break;
      }
    }
    if (g.images.length) g.imageName = '';
    save();
    render();
  }

  // ---- Excel / CSV 表格粘贴 ----
  function parseTable(text) {
    text = String(text || '').replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '');
    const first = text.split('\n').find(l => l.trim()) || '';
    const delim = first.includes('\t') ? '\t' : ',';
    const rows = [];
    let row = [], cell = '', q = false, limitHit = '', capped = false;
    const addCh = ch => {
      if (cell.length < LIM.cell) cell += ch;
      else limitHit = limitHit || `单元格超过 ${LIM.cell} 字符，已截断`;
    };
    const pushCell = () => {
      if (row.length < LIM.cols) row.push(cell);
      else limitHit = limitHit || `列数超过 ${LIM.cols} 列，超出列已忽略`;
      cell = '';
    };
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') {
          if (text[i + 1] === '"') { addCh('"'); i++; } else q = false;
        } else addCh(ch);
      } else if (ch === '"' && cell === '') q = true;
      else if (ch === delim) pushCell();
      else if (ch === '\n') {
        pushCell();
        rows.push(row);
        row = [];
        if (rows.length >= LIM.rows) {
          limitHit = limitHit || `行数超过 ${LIM.rows} 行，超出部分已忽略`;
          capped = true;
          break;
        }
      } else addCh(ch);
    }
    if (!capped && (cell !== '' || row.length)) { pushCell(); rows.push(row); }
    const out = rows.filter(r => r.some(c => c.trim() !== ''));
    if (limitHit) out.limitHit = limitHit;
    return out;
  }
  const colKey = h => {
    h = String(h).trim().toLowerCase();
    if (/尺寸|比例|横竖|aspect|ratio/.test(h)) return 'aspect';
    if (/模式|生成方式|mode/.test(h)) return 'mode';
    if (/成品|任务|product/.test(h)) return 'name';
    if (/图|image|file/.test(h)) return 'image';
    if (/提示|prompt/.test(h)) return 'prompt';
    if (/时长|duration|秒/.test(h)) return 'duration';
    if (/段|seg|clip/.test(h)) return 'seg';
    return null;
  };
  function importTable(text) {
    if (String(text || '').length > LIM.tableChars) {
      return toast(`导入内容过大（约 ${(text.length / 1000000).toFixed(1)}MB 文本，上限 20MB），请拆分后再导入`, true);
    }
    const rows = parseTable(text);
    if (!rows.length) return toast('没有可导入的内容', true);
    let map = ['name', 'image', 'prompt', 'duration'];
    const head = rows[0].map(colKey);
    let data = rows;
    if (head.filter(Boolean).length >= 2) { map = head; data = rows.slice(1); }
    const byName = new Map(), order = [], cap = maxRefs();
    let last = '', segCount = 0, missing = 0;
    for (const cells of data) {
      const r = {};
      map.forEach((k, i) => { if (k) r[k] = (cells[i] ?? '').trim(); });
      if (!r.image && !r.prompt && !r.name) continue;
      const pname = r.name || last || Tk.stem(r.image || '') || `任务${order.length + 1}`;
      last = pname;
      let p = byName.get(pname);
      if (!p) { byName.set(pname, p = { name: pname, segs: [] }); order.push(p); }
      const imgNames = String(r.image || '').split(/\s*[|+;,；，]\s*/).map(x => x.trim()).filter(Boolean).slice(0, cap);
      const images = [];
      for (const nm of imgNames) {
        const id = libFind(nm);
        if (id) images.push({ id, name: nm }); else missing++;
      }
      p.segs.push(newSeg({
        images,
        imageName: images.length ? '' : (imgNames[0] || ''),
        prompt: r.prompt || '',
        duration: r.duration ? `${parseSec(r.duration)}秒` : '8秒',
        aspect: /16\s*[:：x×]\s*9|横/.test(r.aspect || '') ? '16:9' : '9:16'
      }));
      segCount++;
    }
    for (const p of order) S.products.push(newProduct(p.name, p.segs));
    save();
    render();
    toast(
      `已导入 ${order.length} 个任务、${segCount} 个片段`
      + (missing ? `；${missing} 张图片还没拖进来（拖入后会自动补上）` : '')
      + (rows.limitHit ? `；${rows.limitHit}` : ''),
      !!rows.limitHit
    );
  }

  // ---- 校验与右侧汇总 ----
  function problems() {
    const out = [];
    const cap = maxRefs();
    if (!String(S.batchName || '').trim()) out.push('批次名称不能为空');
    S.products.forEach((p, pi) => {
      p.segments.forEach((g, si) => {
        const label = `「${p.name || `任务${pi + 1}`}」第 ${si + 1} 个片段`;
        if (!String(g.prompt || '').trim()) out.push(`${label}没有提示词`);
        if (effMode(g) === 'animate' && !(g.images || []).length) {
          out.push(g.imageName ? `${label}的图片还没拖进来（${g.imageName}）` : `${label}是图生视频但没有图片`);
        }
        if ((g.images || []).length > cap) out.push(`${label}参考图超过 ${cap} 张`);
      });
    });
    S.redo.forEach((g, i) => {
      if (!String(g.prompt || '').trim()) out.push(`重新生成第 ${i + 1} 条没有提示词`);
      if (effMode(g) === 'animate' && !(g.images || []).length) out.push(`重新生成第 ${i + 1} 条是图生视频但没有图片`);
      if ((g.images || []).length > cap) out.push(`重新生成第 ${i + 1} 条参考图超过 ${cap} 张`);
    });
    return out;
  }
  function totals() {
    const segs = allSegs();
    return {
      products: S.products.length + (S.redo.length ? 1 : 0),
      segs: segs.length,
      seconds: segs.reduce((n, g) => n + parseSec(normSeg(g).duration), 0)
    };
  }
  function acctRemainingClips(a) {
    if (a?.quotaExhausted === true || a?.state === 'quota') return 0;
    const raw = Number(a?.remainingClips);
    if (Number.isFinite(raw)) return Math.max(0, Math.floor(raw));
    const lim = Number.isFinite(Number(a?.limitClips)) && Number(a.limitClips) > 0 ? Math.floor(Number(a.limitClips)) : MONTHLY_CLIPS;
    const used = Number.isFinite(Number(a?.usedClips)) && Number(a.usedClips) >= 0 ? Math.floor(Number(a.usedClips)) : 0;
    return Math.max(0, lim - used);
  }
  function renderSide() {
    const box = $('vids-side');
    if (!box) return;
    const t = totals(), probs = problems();
    box.replaceChildren();
    box.append(el('h2', '', X.summaryTitle));
    const dl = el('dl', 'sum');
    for (const [k, v] of [
      [X.sumProducts, t.products],
      [X.sumSegs, t.segs],
      [X.sumVideos, `${t.segs} 条`],
      ['预计总时长', `${t.seconds} 秒`]
    ]) {
      dl.append(el('dt', '', k), el('dd', '', String(v)));
    }
    box.append(dl);

    const accts = (Tk.data.vidsAccounts || []).filter(a =>
      a.enabled !== false && !a.busy
      && a.state !== 'unusable' && a.status !== 'bad'
      && a.state !== 'signedOut' && a.signedIn !== false
      && !['signedOut', 'loginFailed'].includes(a.flowStatus)
      && a.state !== 'quota' && a.quotaExhausted !== true
    );
    const remClips = accts.reduce((n, a) => n + acctRemainingClips(a), 0);
    box.append(el('p', 'small muted', `可用账号 ${accts.length} 个，本月剩余约 ${remClips} 条（每号月限 ${MONTHLY_CLIPS} 条）`));
    if (!accts.length) {
      box.append(el('p', 'small warn', '现在没有可用账号（可以先提交，等有账号时自动开始；账号在「账号池 → Vids」勾选）。'));
    } else if (t.segs > remClips) {
      box.append(el('p', 'small warn', '本月条数不够：超出的部分会排队，等下月额度恢复或增加账号后继续。'));
    }
    if (probs.length) {
      const ul = el('ul', 'problems');
      for (const p of probs.slice(0, 8)) ul.append(el('li', 'small', p));
      if (probs.length > 8) ul.append(el('li', 'muted small', `…还有 ${probs.length - 8} 个问题`));
      box.append(ul);
    }
    const sub = Tk.btn(X.submit, submit, 'primary wide');
    sub.disabled = !t.segs || submitting;
    box.append(sub);
    box.append(Tk.btn(X.clearAll, clearAll, 'wide'));
  }
  Tk.refreshVidsSide = () => { if (S && $('vids-side')) renderSide(); };

  let submitting = false;
  async function submit() {
    if (submitting) return;
    const probs = problems();
    if (!allSegs().length) return toast(X.nothingToSubmit, true);
    if (probs.length) { renderSide(); return toast('请先补全：' + probs[0], true); }
    submitting = true;
    renderSide();
    try {
      const segOut = g => {
        const n = normSeg(g);
        const durSec = parseSec(n.duration);
        return {
          name: g.name || '',
          imageId: g.images?.[0]?.id || null,
          imageIds: (g.images || []).map(x => x.id),
          imageName: g.images?.length ? (g.images.length === 1 ? g.images[0].name : `${g.images.length}张参考图`) : '文生视频',
          prompt: String(g.prompt || '').trim(),
          duration: `${durSec}秒`,
          durationSec: durSec,
          aspect: n.aspect,
          resolution: '720p',
          count: 1,
          mode: n.mode
        };
      };
      const r = await sendVids('add', {
        platform: 'vids',
        batchName: String(S.batchName || '').trim(),
        settings: { mode: S.mode, resolution: '720p', count: 1 },
        products: S.products.map(p => ({ name: p.name, segments: p.segments.map(segOut) })),
        redo: S.redo.map(g => ({ of: g.of, productName: g.productName, ...segOut(g) }))
      });
      const added = Array.isArray(r) ? r.length : (r?.added ?? r?.tasks?.length ?? allSegs().length);
      const used = new Set(allSegs().flatMap(g => (g.images || []).map(x => x.id)));
      S.products = [];
      S.redo = [];
      S.batchName = Tk.defaultBatch();
      for (const [sig, id] of Object.entries(S.sigs)) {
        if (!used.has(id)) { DB.deleteImage(id).catch(() => {}); delete S.sigs[sig]; }
      }
      for (const [name, id] of Object.entries(S.lib)) {
        if (!used.has(id)) delete S.lib[name];
      }
      save();
      render();
      toast(`已加入 ${added} 条 Vids 任务` + (Tk.data.settings?.running ? '' : X.startHint));
      await Tk.refresh();
      if (Tk.expandBatch) Tk.expandBatch();
      Tk.showTab('queue');
    } catch (e) {
      toast(X.submitFailed(e.message || String(e)), true);
    } finally {
      submitting = false;
      if ($('vids-side')) renderSide();
    }
  }
  async function clearAll() {
    if (!allSegs().length) return;
    if (!(await Tk.ask(X.confirmClear, X.clearAll, true))) return;
    const inQueue = new Set((Tk.data.tasks || []).flatMap(t => t.imageIds || [t.imageId]).filter(Boolean));
    for (const id of Object.values(S.sigs)) if (!inQueue.has(id)) DB.deleteImage(id).catch(() => {});
    S.products = [];
    S.redo = [];
    S.lib = {};
    S.sigs = {};
    save();
    render();
  }

  // ---- 片段行（仅保留：参考图 0~7、提示词、画面比例、视频时长 3~15 秒全部 13 档）----
  function segRow(p, pi, g, si, isRedo) {
    const cap = maxRefs();
    const row = el('div', 'seg');
    row.dataset.key = g.key;

    const ta = el('textarea');
    ta.rows = 2;
    ta.placeholder = '这个片段的提示词（文生写画面+动作+对白；图生写动作描述）';
    ta.value = g.prompt || '';
    ta.oninput = () => { g.prompt = ta.value; save(); renderSide(); };

    const pics = el('div', 'sthumbs');
    (g.images || []).forEach((img, idx) => {
      const th = el('div', 'task-thumb');
      th.title = `${img.name}（点击换图）`;
      const im = el('img');
      im.alt = img.name;
      Tk.thumb(img.id).then(u => { if (u) im.src = u; });
      th.append(im);
      const x = el('button', 'task-thumb-x', '✕');
      x.type = 'button';
      x.title = '移除这张图';
      x.onclick = e => { e.stopPropagation(); g.images.splice(idx, 1); save(); render(); };
      th.append(x);
      th.onclick = () => pickImages(files => addToSeg(g, files, idx));
      pics.append(th);
    });
    if ((g.images || []).length < cap) {
      const add = el('div', 'task-thumb empty');
      add.title = g.images?.length ? `添加参考图（${g.images.length}/${cap}）` : '添加参考图（0~7 张；不加即为文生视频）';
      add.append(el('span', '', g.images?.length ? `+${g.images.length}` : '文/图'));
      add.onclick = () => pickImages(files => addToSeg(g, files));
      pics.append(add);
    }
    if (!(g.images || []).length && g.imageName) {
      pics.append(el('span', 'muted small', `等图：${g.imageName}`));
    }

    const sset = el('div', 'sset');
    const durVal = `${parseSec(g.duration)}秒`;
    g.duration = durVal;
    g.aspect = g.aspect === '16:9' ? '16:9' : '9:16';
    const mkSel = (value, options, labels, onchange, title) => {
      const s = el('select', 'sdur');
      s.title = title;
      for (const o of options) s.append(Object.assign(el('option', '', labels?.[o] || o), { value: o }));
      s.value = value;
      s.onchange = () => { onchange(s.value); save(); render(); };
      return s;
    };
    sset.append(
      mkSel(g.aspect, ['9:16', '16:9'], { '9:16': '9:16 竖屏', '16:9': '16:9 横屏' }, v => { g.aspect = v; }, '画面比例'),
      mkSel(g.duration, durationsList(), null, v => { g.duration = v; }, '视频时长（3～15 秒）'),
      el('span', 'muted small', modeLabel(effMode(g)))
    );

    const ops = el('div', 'sops');
    if (!isRedo) {
      ops.append(
        Tk.btn(X.copy, () => { p.segments.splice(si + 1, 0, { ...structuredClone(g), key: Tk.newKey() }); save(); render(); }, 'sm'),
        Tk.btn('✕', async () => {
          if (p.segments.length === 1) {
            if (!(await Tk.ask(X.confirmDelLastSeg, X.del, true))) return;
            S.products.splice(pi, 1);
          } else {
            p.segments.splice(si, 1);
          }
          save();
          render();
        }, 'sm danger', X.del)
      );
    } else {
      ops.append(Tk.btn('✕', () => { S.redo.splice(si, 1); save(); render(); }, 'sm danger', X.del));
    }
    row.append(el('span', 'sno', isRedo ? '重做' : `片段${si + 1}`), pics, ta, sset, ops);
    return row;
  }

  function pickImages(handler, folder = false) {
    const inp = el('input');
    inp.type = 'file';
    inp.hidden = true;
    inp.accept = 'image/png,image/jpeg,image/webp,image/gif,image/heic,image/heif';
    if (folder) inp.webkitdirectory = true; else inp.multiple = true;
    inp.onchange = () => {
      const picked = [...inp.files];
      if (picked.length > LIM.dropFiles) toast(`文件太多：单次最多扫描 ${LIM.dropFiles} 个文件，超出 ${picked.length - LIM.dropFiles} 个已忽略`, true);
      const files = picked.slice(0, LIM.dropFiles).map(f => ({ file: f, path: f.webkitRelativePath || f.name }));
      inp.remove();
      if (files.length) handler(files);
    };
    document.body.append(inp);
    inp.click();
  }
  async function filesFromDrop(dt) {
    const out = [];
    let truncated = false;
    const walk = async (entry, prefix, depth = 0) => {
      if (!entry) return;
      if (out.length >= LIM.dropFiles) { truncated = true; return; }
      if (entry.isFile) {
        const f = await new Promise(r => entry.file(r, () => r(null)));
        if (f) {
          if (out.length < LIM.dropFiles) out.push({ file: f, path: prefix + f.name });
          else truncated = true;
        }
      } else if (entry.isDirectory) {
        if (depth >= 32) { truncated = true; return; }
        const rd = entry.createReader();
        for (;;) {
          const batch = await new Promise(r => rd.readEntries(r, () => r([])));
          if (!batch.length) break;
          for (const e of batch) {
            if (out.length >= LIM.dropFiles) { truncated = true; break; }
            await walk(e, prefix + entry.name + '/', depth + 1);
          }
          if (truncated && out.length >= LIM.dropFiles) break;
        }
      }
    };
    const items = [...(dt.items || [])];
    const entries = items.map(it => it.webkitGetAsEntry && it.webkitGetAsEntry()).filter(Boolean);
    if (entries.length) {
      for (const e of entries) {
        if (out.length >= LIM.dropFiles) { truncated = true; break; }
        await walk(e, '');
      }
    } else {
      const files = [...(dt.files || [])];
      if (files.length > LIM.dropFiles) truncated = true;
      for (const f of files.slice(0, LIM.dropFiles)) out.push({ file: f, path: f.name });
    }
    if (truncated) toast(`文件太多：单次最多扫描 ${LIM.dropFiles} 个文件，超出部分已忽略`, true);
    return out;
  }

  function render() {
    const box = $('vids-create');
    if (!box) return;
    S = S || load();
    const grid = el('div', 'create-grid'), main = el('div', 'col-main');

    const head = el('div', 'sec-h');
    const specPill = el('span', 'pill', '固定 720p · 单次生成 1 条 · 月限 6 条');
    specPill.title = 'Vids 固定输出 720p、单次生成 1 条视频，每号每月 6 条额度';
    head.append(el('h2', '', X.contentTitle), specPill, el('span', 'grow'));

    const fields = el('div');
    fields.style.display = 'flex';
    fields.style.gap = '8px 14px';
    fields.style.flexWrap = 'wrap';
    fields.style.alignItems = 'center';

    const modeLab = el('label', 'field batch-field');
    modeLab.append(el('span', '', '生成方式'));
    const modeSel = el('select');
    for (const [v, label] of [['auto', '自动'], ['create', '文生视频'], ['animate', '图生视频']]) {
      modeSel.append(Object.assign(el('option', '', label), { value: v }));
    }
    modeSel.value = S.mode || 'auto';
    modeSel.title = '自动：有图走图生视频（添加动画），无图走文生视频（创建）';
    modeSel.onchange = () => { S.mode = modeSel.value; save(); render(); };
    modeLab.append(modeSel);

    const batchLab = el('label', 'field batch-field');
    batchLab.append(el('span', '', X.batchName));
    batchLab.title = '也是下载文件夹的名字';
    const batchInp = el('input');
    batchInp.type = 'text';
    batchInp.value = S.batchName || '';
    batchInp.oninput = () => { S.batchName = batchInp.value; save(); renderSide(); };
    batchLab.append(batchInp);

    fields.append(modeLab, batchLab);
    head.append(fields);
    main.append(head);

    const drop = el('div', 'drop');
    drop.append(el('div', 'drop-t', '拖入图片或文件夹，或直接粘贴 Excel 表格（Ctrl+V）'));
    const btnRow = el('div', 'row center wrap');
    btnRow.append(
      Tk.btn(X.pickImages, () => pickImages(addAsProducts)),
      Tk.btn(X.pickFolder, () => pickImages(addAsProducts, true)),
      Tk.btn(X.newProduct, () => { S.products.push(newProduct(`任务${S.products.length + 1}`)); save(); render(); })
    );
    drop.append(btnRow);
    main.append(drop);

    if (S.redo.length) {
      const card = el('div', 'pcard redo');
      const ph = el('div', 'phead');
      ph.append(el('span', 'pno', '↻'), el('b', '', X.redoTitle), el('span', 'gm', X.redoHelp));
      card.append(ph);
      S.redo.forEach((g, i) => card.append(segRow(null, 0, g, i, true)));
      main.append(card);
    }

    S.products.forEach((p, pi) => {
      const card = el('div', 'pcard');
      const ph = el('div', 'phead');
      const name = el('input', 'pname');
      name.type = 'text';
      name.value = p.name || '';
      name.placeholder = `任务${pi + 1}`;
      name.oninput = () => { p.name = name.value; save(); };
      ph.append(
        el('span', 'pno', String(pi + 1).padStart(3, '0')),
        name,
        el('span', 'gm', `${p.segments.length} 个片段 · ${p.segments.reduce((n, g) => n + parseSec(normSeg(g).duration), 0)} 秒`),
        el('span', 'grow'),
        Tk.btn(X.copy, () => {
          S.products.splice(pi + 1, 0, {
            key: Tk.newKey(),
            name: p.name,
            segments: p.segments.map(g => ({ ...structuredClone(g), key: Tk.newKey() }))
          });
          save();
          render();
        }, 'sm'),
        Tk.btn(X.del, async () => {
          if (await Tk.ask(`删除任务「${p.name || `任务${pi + 1}`}」和它的所有片段？`, X.del, true)) {
            S.products.splice(pi, 1);
            save();
            render();
          }
        }, 'sm danger')
      );
      card.append(ph);
      p.segments.forEach((g, si) => card.append(segRow(p, pi, g, si, false)));
      const foot = el('div', 'pfoot');
      foot.append(Tk.btn(X.addSeg, () => {
        const last = p.segments[p.segments.length - 1];
        p.segments.push(newSeg(last?.images?.length ? { images: structuredClone(last.images) } : {}));
        save();
        render();
      }, 'sm'));
      card.append(foot);
      main.append(card);
    });

    const side = el('aside', 'col-side card');
    side.id = 'vids-side';
    grid.append(main, side);
    box.replaceChildren(grid);
    renderSide();
  }

  function init() {
    const box = $('vids-create');
    if (!box || box.dataset.ready) return;
    box.dataset.ready = '1';
    S = S || load();
    box.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); });
    box.addEventListener('drop', async e => {
      e.preventDefault();
      e.stopPropagation();
      const entries = await filesFromDrop(e.dataTransfer);
      if (entries.length) addAsProducts(entries);
    });
    box.addEventListener('paste', e => {
      const cd = e.clipboardData;
      if (!cd) return;
      const files = [...(cd.files || [])].filter(Tk.maybeImg);
      if (files.length) {
        e.preventDefault();
        e.stopPropagation();
        addAsProducts(files.map(f => ({ file: f, path: f.name })));
        return;
      }
      const text = cd.getData('text/plain') || '';
      if (text.length > LIM.tableChars) {
        e.preventDefault();
        e.stopPropagation();
        toast('粘贴内容过大（超过 20MB 上限），请拆分后再导入', true);
        return;
      }
      const inBox = /^(TEXTAREA|INPUT|SELECT)$/.test(e.target?.tagName || '');
      if (inBox && !(text.includes('\t') && text.trim().split(/\r?\n/).length > 1)) return;
      if (!text.trim() || (!text.includes('\t') && text.trim().split(/\r?\n/).length < 2)) return;
      e.preventDefault();
      e.stopPropagation();
      importTable(text);
    });
  }

  Tk.renderVidsCreate = () => { init(); render(); };
  Tk.vidsRedo = async t => {
    init();
    S = S || load();
    if (S.redo.some(g => g.of === t.id)) {
      Tk.showTab('create');
      toast(X.redoExists, true);
      return;
    }
    const images = [];
    for (const id of t.imageIds || [t.imageId].filter(Boolean)) {
      const rec = await DB.getImage(id).catch(() => null);
      if (rec?.blob) {
        images.push(await putFile(new File([rec.blob], rec.name || '参考图.png', { type: rec.type || rec.blob.type || 'image/png' })));
      }
    }
    S.redo.push({
      ...newSeg({
        images,
        prompt: t.prompt || '',
        duration: `${parseSec(t.duration || t.durationSec)}秒`,
        aspect: t.aspect === '16:9' ? '16:9' : '9:16'
      }),
      of: t.id,
      productName: t.productName || ''
    });
    if (t.mode) S.mode = t.mode === 'animate' ? 'animate' : t.mode === 'create' ? 'create' : S.mode;
    save();
    Tk.store.set('createPlat', 'vids');
    Tk.showTab('create');
    if (Tk.showVidsCreate) Tk.showVidsCreate(); else render();
    toast('已载入到 Vids 新建任务，修改后点右侧「提交到任务队列」');
  };

  Tk.createModules = Tk.createModules || {};
  Tk.createModules.vids = {
    render: Tk.renderVidsCreate,
    refreshSide: Tk.refreshVidsSide,
    redo: Tk.vidsRedo,
    hasUnsavedDraft: () => !!(S && allSegs().length > 0)
  };
})();
