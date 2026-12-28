/* 新建任务 · Nano Banana（精简卡片式生图工作台：默认 1 条生图任务，每条独立名称/模型/比例/分辨率/出图量/0~4 张参考图；底部增加任务；一键剪切板导入 JSON 与表格） */
(() => {
  'use strict';
  const { $, el, toast } = Tk;
  const DB = window.BAMFlowDB;
  const meta = () => window.BAMPlatforms?.nanobanana;

  const STORAGE_KEY = 'nbCreateV2';
  const IMG_RE = /\.(png|jpe?g|webp|gif|bmp|heic|heif|avif)$/i;
  const isImageFile = f => !!f && (/^image\//.test(f.type || '') || IMG_RE.test(f.name || ''));
  const safeName = s => String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\.+$/, '').trim().slice(0, 60);
  const clampCopies = v => Math.min(4, Math.max(1, parseInt(v, 10) || 1));

  function modelOptions() {
    return Object.keys(meta()?.models || { 'Nano Banana 2.1': {}, 'Nano Banana Pro': {}, 'Nano Banana 2 Lite': {} });
  }
  function aspectOptions() {
    return meta()?.aspects || ['16:9', '4:3', '1:1', '3:4', '9:16'];
  }
  function resolutionOptions() {
    return meta()?.resolutions || ['720', '2k'];
  }
  function resLabel(v) {
    return v === '2k' ? '2K' : '720 · 0点';
  }
  function shortModelLabel(m) {
    return String(m || '').replace(/^Nano Banana\s*/i, 'NB ') || m;
  }

  let S = null;
  let oneFileTarget = null;
  let submitting = false;

  function defaultBatchName() {
    return `NB-${Tk.defaultBatch ? Tk.defaultBatch() : new Date().toISOString().slice(0, 10).replace(/-/g, '')}`;
  }

  function nextAutoName(list = S?.items || []) {
    const used = new Set(list.map(x => String(x.name || '').trim()));
    for (let i = list.length + 1; i <= list.length + 999; i++) {
      const cand = `生图_${String(i).padStart(2, '0')}`;
      if (!used.has(cand)) return cand;
    }
    return `生图_${Date.now().toString(36).slice(-4)}`;
  }

  function newItem(extra = {}, listForName) {
    const m = meta();
    const model = m?.resolveModel ? m.resolveModel(extra.model) : (extra.model || 'Nano Banana 2.1');
    const aspect = m?.normalizeRatio ? m.normalizeRatio(extra.aspect) : (extra.aspect || '16:9');
    const resolution = m?.normalizeResolution ? m.normalizeResolution(extra.resolution) : (extra.resolution || '720');
    const copies = clampCopies(extra.copies ?? 1);
    const images = Array.isArray(extra.images) ? extra.images.filter(x => x && x.id).slice(0, 4) : [];
    const missingRefs = Array.isArray(extra.missingRefs) ? extra.missingRefs.filter(Boolean).slice(0, 4) : [];
    return {
      key: extra.key || Tk.newKey(),
      name: extra.name !== undefined ? String(extra.name) : nextAutoName(listForName),
      prompt: String(extra.prompt || ''),
      model,
      aspect,
      resolution,
      copies,
      images,
      missingRefs
    };
  }

  function ensureAtLeastOne(state) {
    if (!state.items.length) state.items.push(newItem({}, []));
    return state;
  }

  function loadState() {
    const raw = Tk.store.get(STORAGE_KEY, null);
    if (raw && typeof raw === 'object' && Array.isArray(raw.items)) {
      const items = raw.items.map(it => newItem(it, raw.items));
      return ensureAtLeastOne({
        batch: String(raw.batch || '').trim() || defaultBatchName(),
        items,
        lib: raw.lib && typeof raw.lib === 'object' ? { ...raw.lib } : {}
      });
    }
    return ensureAtLeastOne({ batch: defaultBatchName(), items: [], lib: {} });
  }

  function saveState() {
    if (!S) return;
    Tk.store.set(STORAGE_KEY, S);
  }

  // ---- Image storage & library matching ----
  async function putImageFile(file) {
    const id = 'nb_img_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    await DB.putImage({ id, name: file.name, nameRaw: file.name, type: file.type || 'image/png', blob: file, createdAt: Date.now() });
    if (S) {
      S.lib = S.lib || {};
      S.lib[file.name.toLowerCase()] = id;
      S.lib[Tk.stem(file.name).toLowerCase()] = id;
    }
    return { id, name: file.name };
  }

  async function storeEntries(entries) {
    if (Tk.prepImages) {
      const maybe = entries.filter(e => Tk.maybeImg(e.file));
      const skipped = entries.length - maybe.length;
      if (skipped) toast(`已跳过 ${skipped} 个非图片文件`, true);
      const out = [];
      const badAll = [];
      for (const e of maybe) {
        const { ok, bad } = await Tk.prepImages([e.file], { heic: true });
        if (bad.length) badAll.push(...bad);
        if (ok[0]) {
          const rec = await putImageFile(ok[0]);
          const rel = e.path ? e.path.replace(/[^/]+$/, ok[0].name) : ok[0].name;
          out.push({ ...rec, path: rel });
        }
      }
      if (badAll.length && Tk.imgFail) Tk.imgFail(badAll);
      return out;
    }
    const imgs = entries.filter(e => isImageFile(e.file));
    const skipped = entries.length - imgs.length;
    if (skipped) toast(`已跳过 ${skipped} 个非图片文件`, true);
    const out = [];
    for (const e of imgs) {
      const rec = await putImageFile(e.file);
      out.push({ ...rec, path: e.path || e.file.name });
    }
    return out;
  }

  function libFind(name) {
    if (!S || !S.lib) return null;
    const n = String(name || '').trim().toLowerCase();
    if (!n) return null;
    const st = Tk.stem(n);
    if (S.lib[n]) return S.lib[n];
    if (S.lib[st]) return S.lib[st];
    const hit = Object.entries(S.lib).find(([k]) => Tk.stem(k) === st);
    if (hit) return hit[1];
    if (/^\d+$/.test(st)) {
      const num = Number(st);
      const numHit = Object.entries(S.lib).find(([k]) => /^\d+$/.test(Tk.stem(k)) && Number(Tk.stem(k)) === num);
      if (numHit) return numHit[1];
    }
    return null;
  }

  function claimMissingRef(rec) {
    let hit = false;
    const recStem = Tk.stem(rec.name).toLowerCase();
    for (const it of S.items) {
      if (!it.missingRefs || !it.missingRefs.length) continue;
      const keep = [];
      for (const ref of it.missingRefs) {
        if (it.images.length < 4 && (ref.toLowerCase() === rec.name.toLowerCase() || Tk.stem(ref).toLowerCase() === recStem)) {
          it.images.push({ id: rec.id, name: rec.name });
          hit = true;
        } else {
          keep.push(ref);
        }
      }
      it.missingRefs = keep;
    }
    return hit;
  }

  function fillMissingFromLib() {
    for (const it of S.items) {
      if (!it.missingRefs || !it.missingRefs.length) continue;
      const keep = [];
      for (const ref of it.missingRefs) {
        const id = libFind(ref);
        if (id && it.images.length < 4) it.images.push({ id, name: ref });
        else keep.push(ref);
      }
      it.missingRefs = keep;
    }
  }

  async function walkEntry(entry, out) {
    if (entry.isFile) {
      await new Promise(r => entry.file(f => { out.push({ file: f, path: entry.fullPath.replace(/^\//, '') }); r(); }, r));
    } else if (entry.isDirectory) {
      const rd = entry.createReader();
      let all = [];
      for (;;) {
        const batch = await new Promise(r => rd.readEntries(r, () => r([])));
        if (!batch.length) break;
        all = all.concat(batch);
      }
      for (const child of all) await walkEntry(child, out);
    }
  }

  async function readDropEntries(dt) {
    const entries = [];
    const items = [...(dt.items || [])];
    const handles = items.map(x => x.webkitGetAsEntry && x.webkitGetAsEntry()).filter(Boolean);
    if (handles.length) {
      for (const h of handles) await walkEntry(h, entries);
      return entries;
    }
    for (const f of (dt.files || [])) entries.push({ file: f, path: f.webkitRelativePath || f.name });
    return entries;
  }

  function fromFileInput(fileList) {
    return [...(fileList || [])].map(f => ({ file: f, path: f.webkitRelativePath || f.name }));
  }

  function isBlankDefaultItem(it) {
    return !!it && !it.prompt.trim() && !it.images.length && !(it.missingRefs && it.missingRefs.length);
  }

  async function addImagesAsTasks(entries) {
    const stored = await storeEntries(entries);
    if (!stored.length) return;
    let claimedCount = 0;
    const rest = [];
    for (const rec of stored) {
      if (claimMissingRef(rec)) claimedCount++;
      else rest.push(rec);
    }
    if (claimedCount) toast(`已自动匹配 ${claimedCount} 张缺失参考图`);
    if (!rest.length) {
      saveState();
      render();
      return;
    }
    const solo = [];
    const groups = new Map();
    for (const x of rest) {
      const parts = x.path.split('/').filter(Boolean);
      if (parts.length >= 3) {
        const folder = parts[1];
        if (!groups.has(folder)) groups.set(folder, []);
        groups.get(folder).push(x);
      } else {
        solo.push(x);
      }
    }
    solo.sort((a, b) => Tk.natural(a.name, b.name));

    const toAdd = [];
    for (const x of solo) {
      toAdd.push({ name: safeName(Tk.stem(x.name)), images: [{ id: x.id, name: x.name }] });
    }
    const sortedGroups = [...groups.entries()].sort((a, b) => Tk.natural(a[0], b[0]));
    for (const [folder, list] of sortedGroups) {
      list.sort((a, b) => Tk.natural(a.name, b.name));
      toAdd.push({ name: safeName(folder), images: list.slice(0, 4).map(x => ({ id: x.id, name: x.name })) });
      if (list.length > 4) toast(`文件夹「${folder}」超过 4 张参考图，仅保留前 4 张`, true);
    }

    if (S.items.length === 1 && isBlankDefaultItem(S.items[0]) && toAdd.length) {
      const first = toAdd.shift();
      S.items[0].name = first.name || S.items[0].name;
      S.items[0].images = first.images;
    }
    for (const item of toAdd) {
      S.items.push(newItem({ name: item.name || nextAutoName(), images: item.images }));
    }
    fillMissingFromLib();
    saveState();
    render();
    toast(`已加入 ${solo.length + sortedGroups.length} 条生图任务`);
  }

  async function addImagesToItem(item, entries, replaceIdx = -1) {
    const stored = (await storeEntries(entries)).sort((a, b) => Tk.natural(a.name, b.name));
    if (!stored.length) return;
    if (replaceIdx >= 0 && replaceIdx < item.images.length && stored.length === 1) {
      item.images[replaceIdx] = { id: stored[0].id, name: stored[0].name };
    } else {
      let overflow = false;
      for (const rec of stored) {
        if (item.images.length >= 4) { overflow = true; break; }
        item.images.push({ id: rec.id, name: rec.name });
      }
      if (overflow) toast('单条任务最多 4 张参考图，超出部分已忽略', true);
    }
    saveState();
    render();
  }

  // ---- Inline parameter & JSON / Table parser ----
  function extractInlineParams(rawText) {
    let s = String(rawText || '').trim();
    let name = '';
    let model = '';
    let aspect = '';
    let resolution = '';
    let copies = 0;

    const leadBracket = s.match(/^【([^】]{1,40})】\s*(.+)$/s);
    if (leadBracket) {
      name = safeName(leadBracket[1]);
      s = leadBracket[2].trim();
    } else {
      const pipeSplit = s.match(/^([^|\n]{1,40})\s*\|\s*(.+)$/s);
      if (pipeSplit && !/https?:\/\//i.test(pipeSplit[1])) {
        name = safeName(pipeSplit[1]);
        s = pipeSplit[2].trim();
      }
    }

    const take = (re, fn) => { s = s.replace(re, (...m) => { fn(m); return ' '; }); };

    const AR = '(16\\s*[:：]\\s*9|4\\s*[:：]\\s*3|1\\s*[:：]\\s*1|3\\s*[:：]\\s*4|9\\s*[:：]\\s*16)';
    take(new RegExp(`(?:--ar|--aspect|比例|尺寸)\\s*[:：=]?\\s*${AR}`, 'gi'), m => { aspect = m[1].replace(/\s/g, '').replace(/：/g, ':'); });
    take(new RegExp(`[\\[【（(]\\s*${AR}\\s*[\\]】）)]`, 'g'), m => { aspect = aspect || m[1].replace(/\s/g, '').replace(/：/g, ':'); });

    take(/(?:--res(?:olution)?|分辨率|清晰度)\s*[:：=]?\s*(2k|720p?|1k)\b/gi, m => { resolution = m[1]; });
    take(/(?:^|\s)--(2k|720p?)\b/gi, m => { resolution = resolution || m[1]; });
    take(/[\[【（(]\s*(2k|720p?)\s*[\]】）)]/gi, m => { resolution = resolution || m[1]; });

    take(/(?:--model|--m|模型)\s*[:：=]?\s*(Nano\s*Banana\s*(?:2\.1|Pro|2\s*Lite)|nb\s*(?:2\.1|pro|lite)|2\.1|pro|2\s*lite|lite)\b/gi, m => { model = m[1]; });
    take(/(?:^|\s)--(pro|lite|2\.1)\b/gi, m => { model = model || m[1]; });
    take(/[\[【（(]\s*(Nano\s*Banana\s*(?:2\.1|Pro|2\s*Lite)|Pro|Lite|2\.1)\s*[\]】）)]/gi, m => { model = model || m[1]; });

    take(/(?:--copies|--count|--n|出图量|出图|张数|份数)\s*[:：=]?\s*([1-4])\s*张?/gi, m => { copies = Number(m[1]); });
    take(/[\[【（(]\s*(?:x\s*)?([1-4])\s*张?\s*[\]】）)]/gi, m => { copies = copies || Number(m[1]); });
    take(/(?:^|\s)[x×]([1-4])(?=\s|$)/gi, m => { copies = copies || Number(m[1]); });

    const m = meta();
    const normModel = model && m?.resolveModel ? (m.resolveModel(model, { strict: true }) || '') : '';
    const normAspect = aspect && m?.normalizeRatio ? (m.normalizeRatio(aspect, { strict: true }) || '') : aspect;
    const normRes = resolution && m?.normalizeResolution ? (m.normalizeResolution(resolution, { strict: true }) || '') : resolution;
    return {
      name,
      prompt: s.replace(/[ \t]{2,}/g, ' ').trim(),
      model: normModel,
      aspect: normAspect,
      resolution: normRes,
      copies: copies >= 1 && copies <= 4 ? copies : 0
    };
  }

  function splitPromptBlocks(text) {
    const t = String(text || '').replace(/\r\n?/g, '\n').trim();
    if (!t) return [];
    const blocks = /\n\s*\n/.test(t) ? t.split(/\n\s*\n+/) : t.split('\n');
    return blocks.map(b => b.replace(/^\s*(?:\d{1,3}[.、)）]|[-*•])\s+/, '').trim()).filter(Boolean);
  }

  function parseTableText(text) {
    const raw = String(text || '').replace(/\r\n?/g, '\n').trim();
    if (!raw) return [];
    const delim = raw.includes('\t') ? '\t' : ',';
    const rows = [];
    let row = [];
    let cell = '';
    let q = false;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (q) {
        if (ch === '"' && raw[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') q = false;
        else cell += ch;
      } else if (ch === '"' && !cell) {
        q = true;
      } else if (ch === delim) {
        row.push(cell.trim()); cell = '';
      } else if (ch === '\n') {
        row.push(cell.trim());
        if (row.some(Boolean)) rows.push(row);
        row = []; cell = '';
      } else {
        cell += ch;
      }
    }
    row.push(cell.trim());
    if (row.some(Boolean)) rows.push(row);
    return rows;
  }

  function nbColKey(header) {
    const h = String(header || '').trim().toLowerCase();
    if (/名称|任务名|标题|文件名|product|name|title/.test(h)) return 'name';
    if (/提示词|生成词|描述|prompt/.test(h)) return 'prompt';
    if (/模型|model/.test(h)) return 'model';
    if (/比例|尺寸|画幅|aspect|ratio/.test(h)) return 'aspect';
    if (/分辨率|清晰度|画质|resolution|quality|^res$/.test(h)) return 'resolution';
    if (/出图|张数|数量|份数|copies|count/.test(h)) return 'copies';
    if (/(?:图|参考图|素材|image|img|ref)\s*4/.test(h)) return 'ref4';
    if (/(?:图|参考图|素材|image|img|ref)\s*3/.test(h)) return 'ref3';
    if (/(?:图|参考图|素材|image|img|ref)\s*2/.test(h)) return 'ref2';
    if (/(?:图|参考图|素材|image|img|ref)\s*1/.test(h)) return 'ref1';
    if (/参考图|图片|image|ref|file/.test(h)) return 'refs';
    return null;
  }

  function parseJsonList(text) {
    try {
      const cleaned = String(text || '').trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i, '$1');
      const parsed = JSON.parse(cleaned);
      if (Array.isArray(parsed) && parsed.length && parsed.every(x => x && typeof x === 'object')) return parsed;
      if (parsed && typeof parsed === 'object') {
        const arr = parsed.tasks || parsed.items || parsed.rows || parsed.segments;
        if (Array.isArray(arr) && arr.length && arr.every(x => x && typeof x === 'object')) return arr;
      }
    } catch (_) {}
    return null;
  }

  function parseBatchInput(text) {
    const trimmed = String(text || '').trim();
    if (!trimmed) return { kind: 'empty', items: [] };
    const m = meta();
    const resolveM = v => (m?.resolveModel ? m.resolveModel(v, { strict: true }) : '') || '';
    const resolveA = v => (m?.normalizeRatio ? m.normalizeRatio(v, { strict: true }) : '') || '';
    const resolveR = v => (m?.normalizeResolution ? m.normalizeResolution(v, { strict: true }) : '') || '';
    const splitRefs = v => (Array.isArray(v) ? v : String(v || '').split(/\s*[|+;,；，]\s*/)).map(x => String(x || '').trim()).filter(Boolean).slice(0, 4);

    // 1. JSON array or { tasks / items / rows / segments }
    if (/^\s*(?:```(?:json)?\s*\n)?[\[{]/.test(trimmed)) {
      const arr = parseJsonList(trimmed);
      if (arr) {
        const items = arr.map((o, i) => ({
          name: safeName(o.name || o.title || o.productName || '') || `生图_${String(i + 1).padStart(2, '0')}`,
          prompt: String(o.prompt || o.text || '').trim(),
          model: resolveM(o.model) || (m?.defaultModel || 'Nano Banana 2.1'),
          aspect: resolveA(o.aspect || o.ratio || o.aspectRatio) || (m?.defaultAspect || '16:9'),
          resolution: resolveR(o.resolution || o.res) || (m?.defaultResolution || '720'),
          copies: clampCopies(o.copies ?? o.count ?? 1),
          refNames: splitRefs(o.images || o.refs || [o.image1, o.image2, o.image3, o.image4].filter(Boolean))
        }));
        return { kind: 'json', items };
      }
    }

    // 2. Multi-column TSV / CSV table
    const rows = parseTableText(trimmed);
    const hasTab = trimmed.includes('\t');
    const isMultiCol = rows.length >= 1 && (hasTab ? rows.some(r => r.length >= 2) : (rows.length >= 2 && rows[0].length >= 2 && rows[0].filter(c => nbColKey(c)).length >= 2));
    if (isMultiCol) {
      const headerMap = rows[0].map(nbColKey);
      const hasHeader = headerMap.filter(Boolean).length >= 2;
      const body = hasHeader ? rows.slice(1) : rows;
      const fallbackCols = rows[0].length === 2 ? ['name', 'prompt'] : ['name', 'prompt', 'model', 'aspect', 'resolution', 'copies', 'refs'];
      const cols = hasHeader ? headerMap : fallbackCols;
      const items = [];
      for (const r of body) {
        const obj = {};
        cols.forEach((k, idx) => { if (k && r[idx] != null) obj[k] = r[idx]; });
        const ex = obj.prompt ? extractInlineParams(obj.prompt) : { prompt: '', name: '', model: '', aspect: '', resolution: '', copies: 0 };
        const refNames = [
          ...splitRefs(obj.refs || ''),
          ...[obj.ref1, obj.ref2, obj.ref3, obj.ref4].filter(Boolean).map(x => String(x).trim())
        ].slice(0, 4);
        const prompt = ex.prompt || String(obj.prompt || '').trim();
        if (!prompt && !refNames.length) continue;
        items.push({
          name: safeName(obj.name || ex.name || ''),
          prompt,
          model: resolveM(obj.model) || ex.model || (m?.defaultModel || 'Nano Banana 2.1'),
          aspect: resolveA(obj.aspect) || ex.aspect || (m?.defaultAspect || '16:9'),
          resolution: resolveR(obj.resolution) || ex.resolution || (m?.defaultResolution || '720'),
          copies: clampCopies(obj.copies || ex.copies || 1),
          refNames
        });
      }
      if (items.length) return { kind: 'table', items };
    }

    // 3. Prompt lines / blank-line blocks
    const blocks = splitPromptBlocks(trimmed);
    const items = blocks.map(line => {
      const ex = extractInlineParams(line);
      return {
        name: ex.name,
        prompt: ex.prompt,
        model: ex.model || (m?.defaultModel || 'Nano Banana 2.1'),
        aspect: ex.aspect || (m?.defaultAspect || '16:9'),
        resolution: ex.resolution || (m?.defaultResolution || '720'),
        copies: ex.copies || 1,
        refNames: []
      };
    }).filter(x => x.prompt);
    return { kind: 'prompts', items };
  }

  function applyParsedItems(parsedList, { fillEmpty = true } = {}) {
    let filled = 0;
    let added = 0;
    let missing = 0;
    const queue = parsedList.slice();

    const attachRefs = (target, refNames) => {
      for (const rn of (refNames || []).slice(0, 4)) {
        const id = libFind(rn);
        if (id && target.images.length < 4) target.images.push({ id, name: rn });
        else if (rn) { target.missingRefs.push(rn); missing++; }
      }
    };

    if (fillEmpty) {
      for (const it of S.items) {
        if (!queue.length) break;
        if (!String(it.prompt || '').trim()) {
          const src = queue.shift();
          it.prompt = src.prompt;
          if (src.name && (!it.name.trim() || /^生图_\d+$/.test(it.name.trim()))) it.name = src.name;
          if (src.model) it.model = src.model;
          if (src.aspect) it.aspect = src.aspect;
          if (src.resolution) it.resolution = src.resolution;
          if (src.copies) it.copies = clampCopies(src.copies);
          attachRefs(it, src.refNames);
          filled++;
        }
      }
    }

    for (const src of queue) {
      const item = newItem({
        name: src.name || nextAutoName(),
        prompt: src.prompt,
        model: src.model,
        aspect: src.aspect,
        resolution: src.resolution,
        copies: src.copies
      });
      attachRefs(item, src.refNames);
      S.items.push(item);
      added++;
    }

    ensureAtLeastOne(S);
    saveState();
    render();
    return { filled, added, missing };
  }

  // ---- Clipboard import (one-click read + fallback paste modal) ----
  async function importFromClipboard() {
    let clipText = '';
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        clipText = await navigator.clipboard.readText();
      }
    } catch (_) {
      clipText = '';
    }
    if (clipText && clipText.trim()) {
      const parsed = parseBatchInput(clipText);
      if (parsed.items.length) {
        const r = applyParsedItems(parsed.items, { fillEmpty: true });
        const kindLabel = { json: 'JSON', table: '表格', prompts: '生成词' }[parsed.kind] || '内容';
        const parts = [];
        if (r.filled) parts.push(`填入 ${r.filled} 条`);
        if (r.added) parts.push(`新增 ${r.added} 条`);
        if (r.missing) parts.push(`${r.missing} 张参考图待匹配`);
        toast(`已从剪切板识别 ${kindLabel}：${parts.join('，')}`, !!r.missing);
        return;
      }
    }
    openPasteModal(clipText);
  }

  function openPasteModal(initialText = '') {
    const mask = el('div', 'ask-mask');
    const box = el('div', 'ask-box nb-modal');
    box.append(el('h2', '', '剪切板导入（JSON / 表格）'));

    const ta = el('textarea', 'nb-modal-ta');
    ta.rows = 10;
    ta.spellcheck = false;
    ta.value = initialText || '';
    ta.placeholder = '粘贴 JSON 数组或 Excel 表格（列：名称 / 提示词 / 模型 / 比例 / 分辨率 / 出图量 / 图1~图4）';

    const preview = el('div', 'nb-modal-preview');
    const refresh = () => {
      const parsed = parseBatchInput(ta.value);
      preview.replaceChildren();
      if (!parsed.items.length) {
        preview.append(el('div', 'muted small', '等待粘贴 JSON 或表格…'));
        return;
      }
      const kindName = { json: 'JSON', table: '表格', prompts: '文本' }[parsed.kind] || '文本';
      const totalImgs = parsed.items.reduce((acc, x) => acc + clampCopies(x.copies), 0);
      preview.append(el('div', 'nb-prev-stat', `识别为 ${kindName} · ${parsed.items.length} 条任务（${totalImgs} 张图）`));
      const ul = el('div', 'nb-prev-list');
      for (const it of parsed.items.slice(0, 5)) {
        const row = el('div', 'nb-prev-row');
        row.append(
          el('span', 'nb-prev-name', it.name || '(自动命名)'),
          el('span', 'nb-prev-tag', shortModelLabel(it.model)),
          el('span', 'nb-prev-tag', it.aspect),
          el('span', 'nb-prev-tag', it.resolution),
          el('span', 'nb-prev-tag', `${it.copies}张`),
          el('span', 'nb-prev-text muted', it.prompt.slice(0, 48))
        );
        ul.append(row);
      }
      if (parsed.items.length > 5) ul.append(el('div', 'muted small', `…共 ${parsed.items.length} 条`));
      preview.append(ul);
    };
    ta.oninput = refresh;

    const close = () => {
      mask.remove();
      document.removeEventListener('keydown', onKey, true);
    };
    const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
    const okBtn = Tk.btn('导入', () => {
      const parsed = parseBatchInput(ta.value);
      if (!parsed.items.length) { toast('未识别到有效 JSON 或表格数据', true); return; }
      const r = applyParsedItems(parsed.items, { fillEmpty: true });
      close();
      const parts = [];
      if (r.filled) parts.push(`填入 ${r.filled} 条`);
      if (r.added) parts.push(`新增 ${r.added} 条`);
      if (r.missing) parts.push(`${r.missing} 张参考图待匹配`);
      toast('已导入：' + parts.join('，'), !!r.missing);
    }, 'primary');

    const foot = el('div', 'ask-row');
    foot.append(Tk.btn('取消', close), okBtn);
    box.append(ta, preview, foot);
    mask.append(box);
    mask.addEventListener('click', e => { if (e.target === mask) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.append(mask);
    refresh();
    ta.focus();
  }

  // ---- Validation & Totals ----
  function computeStats() {
    const items = S ? S.items : [];
    const m = meta();
    let totalImages = 0;
    let freeImages = 0;
    let hdImages = 0;
    const problems = [];

    items.forEach((it, idx) => {
      const c = clampCopies(it.copies);
      totalImages += c;
      if (it.resolution === '2k') hdImages += c;
      else freeImages += c;

      const label = it.name.trim() || `第 ${idx + 1} 条`;
      if (!it.name.trim()) {
        problems.push({ key: it.key, field: 'name', text: `第 ${idx + 1} 条：请填写任务名称` });
      }
      if (it.missingRefs && it.missingRefs.length) {
        problems.push({ key: it.key, field: 'refs', text: `「${label}」缺少参考图：${it.missingRefs.join('、')}` });
      }
      if (m?.validateParams) {
        const v = m.validateParams({
          model: it.model,
          resolution: it.resolution,
          aspect: it.aspect,
          copies: c,
          imageCount: it.images.length,
          prompt: it.prompt
        });
        if (!v.ok) problems.push({ key: it.key, field: 'prompt', text: `「${label}」：${v.error}` });
      }
    });

    if (items.length && !String(S.batch || '').trim()) {
      problems.push({ key: 'batch', field: 'batch', text: '请填写批次名称' });
    }
    return { count: items.length, totalImages, freeImages, hdImages, problems };
  }

  // ---- Per-task controls ----
  function makeParamSelect(item, key, opts, labelMap, title) {
    const sel = el('select', `nb-sel nb-sel-${key}`);
    sel.title = title;
    sel.setAttribute('aria-label', title);
    for (const o of opts) {
      const text = labelMap ? (labelMap[o] || String(o)) : String(o);
      sel.append(Object.assign(el('option', '', text), { value: String(o) }));
    }
    sel.value = String(item[key]);
    sel.onchange = () => {
      item[key] = key === 'copies' ? clampCopies(sel.value) : sel.value;
      saveState();
      renderSummaryOnly();
    };
    return sel;
  }

  let dragTileSrc = null;

  function swapRefImages(srcItem, srcIdx, dstItem, dstIdx) {
    if (!srcItem || !dstItem) return false;
    if (srcItem === dstItem && srcIdx === dstIdx) return true;
    const srcImg = srcItem.images[srcIdx] || null;
    if (!srcImg) return false;
    const dstImg = dstItem.images[dstIdx] || null;
    if (dstImg) {
      dstItem.images[dstIdx] = srcImg;
      srcItem.images[srcIdx] = dstImg;
    } else if (srcItem === dstItem) {
      srcItem.images.splice(srcIdx, 1);
      srcItem.images.push(srcImg);
    } else if (dstItem.images.length < 4) {
      srcItem.images.splice(srcIdx, 1);
      dstItem.images.push(srcImg);
    } else {
      toast('单条任务最多 4 张参考图', true);
      return true;
    }
    saveState();
    render();
    return true;
  }

  function makeRefStrip(item) {
    const wrap = el('div', 'nb-refs');
    const filled = item.images.length;
    // 默认展示 1 张空位「图 1」；每填入 1 张自动增加下一个空位，最多 4 张
    const slotCount = Math.min(4, filled + 1);

    for (let idx = 0; idx < slotCount; idx++) {
      const img = item.images[idx] || null;
      const tile = el('div', 'nb-ref-tile' + (img ? ' has' : ''));
      tile.title = img ? img.name : `点击或拖入 图 ${idx + 1}`;

      if (img) {
        const im = el('img');
        im.alt = img.name;
        im.draggable = false;
        Tk.thumb(img.id).then(u => { if (u) im.src = u; });
        tile.append(im);
      } else {
        tile.append(el('span', 'nb-ref-plus', '+'));
      }
      tile.append(el('span', 'nb-ref-tag', `图 ${idx + 1}`));

      tile.onclick = () => {
        oneFileTarget = { item, replaceIdx: img ? idx : -1 };
        const inp = $('nb-one-input');
        if (inp) { inp.multiple = !img; inp.click(); }
      };

      tile.draggable = !!img;
      tile.addEventListener('dragstart', e => {
        if (!img) return;
        dragTileSrc = { item, idx };
        e.dataTransfer.setData('text/x-nb-tile', '1');
        e.dataTransfer.effectAllowed = 'move';
        tile.classList.add('lift');
      });
      tile.addEventListener('dragend', () => {
        tile.classList.remove('lift');
        setTimeout(() => { dragTileSrc = null; }, 0);
      });
      tile.addEventListener('dragover', e => {
        e.preventDefault();
        e.stopPropagation();
        tile.classList.add('over');
      });
      tile.addEventListener('dragleave', () => tile.classList.remove('over'));
      tile.addEventListener('drop', async e => {
        e.preventDefault();
        e.stopPropagation();
        tile.classList.remove('over');
        if (dragTileSrc) {
          const { item: si, idx: sIdx } = dragTileSrc;
          dragTileSrc = null;
          swapRefImages(si, sIdx, item, idx);
          return;
        }
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
          const entries = await readDropEntries(e.dataTransfer);
          if (entries.length) await addImagesToItem(item, entries, img ? idx : -1);
        }
      });

      if (img) {
        const rm = el('button', 'nb-ref-x', '✕');
        rm.type = 'button';
        rm.title = '移除';
        rm.onclick = e => {
          e.stopPropagation();
          item.images.splice(idx, 1);
          saveState();
          render();
        };
        tile.append(rm);
      }
      wrap.append(tile);
    }

    for (const missingName of (item.missingRefs || [])) {
      const chip = el('span', 'nb-ref-miss', `缺: ${missingName}`);
      chip.onclick = () => {
        item.missingRefs = item.missingRefs.filter(x => x !== missingName);
        saveState();
        render();
      };
      wrap.append(chip);
    }

    return wrap;
  }

  function bindCardDrop(node, item) {
    node.addEventListener('dragover', e => {
      if (e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files')) {
        e.preventDefault();
        e.stopPropagation();
        node.classList.add('over');
      }
    });
    node.addEventListener('dragleave', () => node.classList.remove('over'));
    node.addEventListener('drop', async e => {
      if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
      e.preventDefault();
      e.stopPropagation();
      node.classList.remove('over');
      const entries = await readDropEntries(e.dataTransfer);
      if (entries.length) await addImagesToItem(item, entries);
    });
  }

  // ---- Card list ----
  function renderCards(host) {
    const list = el('div', 'nb-cards');
    const models = modelOptions();
    const aspects = aspectOptions();
    const resOpts = resolutionOptions();
    const resLabels = { '720': resLabel('720'), '2k': resLabel('2k') };
    const copyLabels = { 1: '1 张', 2: '2 张', 3: '3 张', 4: '4 张' };

    S.items.forEach((it, idx) => {
      const card = el('article', 'nb-card');
      card.dataset.key = it.key;
      bindCardDrop(card, it);

      const hd = el('div', 'nb-card-hd');
      const num = el('span', 'nb-idx', `#${String(idx + 1).padStart(2, '0')}`);

      const nameIn = el('input', 'nb-name-in');
      nameIn.type = 'text';
      nameIn.value = it.name;
      nameIn.placeholder = '任务名称';
      nameIn.setAttribute('aria-label', `第 ${idx + 1} 条任务名称`);
      nameIn.oninput = () => { it.name = nameIn.value; saveState(); renderSummaryOnly(); };

      const params = el('div', 'nb-params');
      params.append(
        makeParamSelect(it, 'model', models, null, '模型'),
        makeParamSelect(it, 'aspect', aspects, null, '比例'),
        makeParamSelect(it, 'resolution', resOpts, resLabels, '分辨率'),
        makeParamSelect(it, 'copies', [1, 2, 3, 4], copyLabels, '出图量')
      );

      const acts = el('div', 'nb-card-acts');
      const dupBtn = Tk.btn('复制', () => {
        const copy = newItem({
          ...it,
          key: Tk.newKey(),
          name: safeName(`${it.name || '生图'}_副本`),
          images: it.images.map(x => ({ ...x })),
          missingRefs: [...(it.missingRefs || [])]
        });
        S.items.splice(idx + 1, 0, copy);
        saveState();
        render();
      }, 'ghost sm', '复制任务');
      const delBtn = Tk.btn('✕', () => {
        S.items.splice(idx, 1);
        ensureAtLeastOne(S);
        saveState();
        render();
      }, 'icon', '删除任务');
      acts.append(dupBtn, delBtn);

      hd.append(num, nameIn, params, acts);

      const bd = el('div', 'nb-card-bd');
      const refBox = el('div', 'nb-ref-col');
      refBox.append(makeRefStrip(it));

      const ta = el('textarea', 'nb-prompt-in');
      ta.rows = 3;
      ta.value = it.prompt;
      ta.placeholder = '输入提示词…';
      ta.oninput = () => { it.prompt = ta.value; saveState(); renderSummaryOnly(); };

      bd.append(refBox, ta);
      card.append(hd, bd);
      list.append(card);
    });

    host.append(list);
  }

  // ---- Summary sidebar ----
  function renderSummaryOnly() {
    const side = $('nb-summary');
    const countEl = $('nb-count');
    const st = computeStats();
    if (countEl) {
      countEl.textContent = `${st.count} 条任务 · 共 ${st.totalImages} 张图`;
    }
    if (!side) return;
    side.replaceChildren();

    side.append(el('h2', '', '提交汇总'));

    const batchField = el('label', 'field');
    batchField.append(el('span', '', '批次名称'));
    const batchIn = el('input');
    batchIn.type = 'text';
    batchIn.id = 'nb-batch-name';
    batchIn.value = S.batch;
    batchIn.placeholder = 'NB-20261129';
    batchIn.oninput = () => { S.batch = batchIn.value; saveState(); renderSummaryFooter(st); };
    batchField.append(batchIn);
    side.append(batchField);

    const metrics = el('div', 'nb-sum-grid');
    const addMetric = (k, v) => {
      const row = el('div', 'nb-sum-row');
      row.append(el('span', 'muted', k), el('strong', '', v));
      metrics.append(row);
    };
    addMetric('任务数', `${st.count} 条`);
    addMetric('出图总数', `${st.totalImages} 张`);
    if (st.freeImages) addMetric('720（0点）', `${st.freeImages} 张`);
    if (st.hdImages) addMetric('2K', `${st.hdImages} 张`);

    const accts = Object.values(Tk.data?.accounts || {});
    const usable = accts.filter(a => a && a.enabled && !['signedOut', 'unusual', 'attention', 'noAccess', 'loginFailed'].includes(a.status));
    addMetric('可用账号', `${usable.length} 个`);
    side.append(metrics);

    if (st.problems.length) {
      const pbox = el('div', 'nb-probs');
      pbox.append(el('div', 'nb-probs-hd', `待完善 (${st.problems.length})`));
      for (const p of st.problems.slice(0, 6)) {
        pbox.append(Tk.btn(p.text, () => focusProblem(p), 'nb-prob-item'));
      }
      if (st.problems.length > 6) pbox.append(el('div', 'muted small', `…还有 ${st.problems.length - 6} 项`));
      side.append(pbox);
    }

    const submitBtn = Tk.btn(
      submitting ? '提交中…' : `提交到队列（${st.totalImages} 张）`,
      submitAll,
      'primary wide'
    );
    submitBtn.id = 'nb-submit-btn';
    submitBtn.disabled = submitting || !st.count || st.problems.length > 0;
    side.append(submitBtn);

    const clearBtn = Tk.btn('清空重置', async () => {
      const ok = await Tk.ask('确定清空当前任务列表并重置为 1 条空白任务吗？', '清空', true);
      if (!ok) return;
      S.items = [newItem({}, [])];
      saveState();
      render();
    }, 'ghost wide danger');
    side.append(clearBtn);
  }

  function renderSummaryFooter(st) {
    const btn = $('nb-submit-btn');
    if (btn) btn.disabled = submitting || !st.count || computeStats().problems.length > 0;
  }

  function focusProblem(p) {
    if (p.key === 'batch') {
      const bi = $('nb-batch-name');
      if (bi) { bi.focus(); bi.select(); }
      return;
    }
    const node = document.querySelector(`#nanobanana-create [data-key="${p.key}"]`);
    if (!node) return;
    node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    node.classList.add('nb-flash');
    setTimeout(() => node.classList.remove('nb-flash'), 1200);
    const target = p.field === 'name' ? node.querySelector('input[type="text"]') : node.querySelector('textarea');
    if (target) target.focus();
  }

  // ---- Submit ----
  async function submitAll() {
    if (submitting) return;
    const st = computeStats();
    if (!st.count) return;
    if (st.problems.length) {
      toast(st.problems[0].text, true);
      focusProblem(st.problems[0]);
      return;
    }
    submitting = true;
    renderSummaryOnly();
    try {
      const products = S.items.map(it => ({
        name: safeName(it.name) || 'image',
        segments: [{
          name: safeName(it.name) || 'image',
          prompt: it.prompt.trim(),
          imageIds: it.images.map(x => x.id),
          imageName: it.images[0]?.name || '',
          model: it.model,
          aspect: it.aspect,
          resolution: it.resolution,
          copies: clampCopies(it.copies)
        }]
      }));
      const res = await Tk.sendBg({
        type: 'bam.nbTasks',
        op: 'add',
        batchName: safeName(S.batch) || defaultBatchName(),
        settings: {},
        products
      });
      if (res && res.ok === false) throw Error(res.error || '提交失败');
      if (!Tk.data?.nbRunning) {
        await Tk.sendBg({ type: 'bam.nbTasks', op: 'setRunning', running: true }).catch(() => {});
      }
      S.items = [newItem({}, [])];
      saveState();
      render();
      toast(`已提交 ${res?.added || st.totalImages} 张生图任务到队列`);
    } catch (e) {
      toast(`提交失败：${e.message || e}`, true);
    } finally {
      submitting = false;
      renderSummaryOnly();
    }
  }

  // ---- Root render ----
  function render() {
    const root = $('nanobanana-create');
    if (!root) return;
    if (!S) S = loadState();
    ensureAtLeastOne(S);
    root.replaceChildren();

    const grid = el('div', 'create-grid nb-grid');
    const main = el('div', 'col-main');

    // Hidden file inputs
    const pickImgsIn = el('input'); pickImgsIn.type = 'file'; pickImgsIn.accept = 'image/*'; pickImgsIn.multiple = true; pickImgsIn.hidden = true;
    pickImgsIn.onchange = () => { addImagesAsTasks(fromFileInput(pickImgsIn.files)).catch(e => toast(e.message, true)); pickImgsIn.value = ''; };

    const importFileIn = el('input'); importFileIn.type = 'file'; importFileIn.accept = '.json,.csv,.tsv,.txt'; importFileIn.hidden = true;
    importFileIn.onchange = async () => {
      const f = importFileIn.files[0]; importFileIn.value = '';
      if (!f) return;
      const text = await f.text();
      const parsed = parseBatchInput(text);
      if (!parsed.items.length) { toast('未识别到有效 JSON 或表格数据', true); return; }
      const r = applyParsedItems(parsed.items, { fillEmpty: true });
      const parts = [];
      if (r.filled) parts.push(`填入 ${r.filled} 条`);
      if (r.added) parts.push(`新增 ${r.added} 条`);
      if (r.missing) parts.push(`${r.missing} 张参考图待匹配`);
      toast('已导入：' + parts.join('，'), !!r.missing);
    };

    const oneIn = el('input'); oneIn.id = 'nb-one-input'; oneIn.type = 'file'; oneIn.accept = 'image/*'; oneIn.hidden = true;
    oneIn.onchange = () => {
      if (oneFileTarget) {
        addImagesToItem(oneFileTarget.item, fromFileInput(oneIn.files), oneFileTarget.replaceIdx).catch(e => toast(e.message, true));
        oneFileTarget = null;
      }
      oneIn.value = '';
    };

    // Compact top bar: title + count + clipboard import (JSON/Table) + file import + pick images
    const head = el('div', 'sec-h nb-head');
    head.append(el('h2', '', 'Nano Banana 生图'));
    const count = el('span', 'muted small');
    count.id = 'nb-count';
    head.append(count, el('span', 'grow'));

    const actions = el('div', 'row wrap nb-head-acts');
    actions.append(
      Tk.btn('📋 剪切板导入 (JSON / 表格)', () => importFromClipboard(), 'primary sm'),
      Tk.btn('导入文件', () => importFileIn.click(), 'sm'),
      Tk.btn('拖/选参考图建任务', () => pickImgsIn.click(), 'sm')
    );
    head.append(actions, pickImgsIn, importFileIn, oneIn);
    main.append(head);

    // Cards list
    renderCards(main);

    // Bottom add task bar
    const addBar = el('div', 'nb-add-bar');
    addBar.append(
      Tk.btn('＋ 增加生图任务', () => { S.items.push(newItem()); saveState(); render(); }, 'nb-add-btn')
    );
    main.append(addBar);

    const side = el('aside', 'col-side card');
    side.id = 'nb-summary';
    grid.append(main, side);
    root.append(grid);

    renderSummaryOnly();
  }

  // ---- Redo from queue ----
  function redoFromTask(t) {
    if (!t) return;
    if (!S) S = loadState();
    const imgIds = Array.isArray(t.imageIds) && t.imageIds.length
      ? t.imageIds.filter(Boolean)
      : [t.imageId, t.endImageId, t.image3Id, t.image4Id].filter(Boolean);
    const images = imgIds.slice(0, 4).map((id, i) => ({ id, name: i === 0 && t.imageName ? t.imageName : `参考图${i + 1}` }));
    const next = newItem({
      name: safeName(t.productName || t.segmentName || '重新生成'),
      prompt: t.prompt || '',
      model: t.settings?.model,
      aspect: t.settings?.aspect,
      resolution: t.settings?.resolution,
      copies: 1,
      images
    });
    if (S.items.length === 1 && isBlankDefaultItem(S.items[0])) S.items[0] = next;
    else S.items.unshift(next);
    saveState();
    if (Tk.showTab) Tk.showTab('create');
    if (Tk.showNbCreate) Tk.showNbCreate();
    else render();
    toast('已加入生图列表');
  }

  // Global paste (Ctrl+V) support for JSON / Table when Nano Banana tab is active
  document.addEventListener('paste', e => {
    const root = $('nanobanana-create');
    if (!root || root.hidden) return;
    if ($('tab-create')?.hidden) return;
    if (document.querySelector('.ask-mask')) return;
    const tag = (e.target && e.target.tagName) || '';
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag)) return;
    const text = e.clipboardData?.getData('text/plain') || '';
    if (!text.trim()) return;
    const parsed = parseBatchInput(text);
    if (!parsed.items.length) return;
    e.preventDefault();
    const r = applyParsedItems(parsed.items, { fillEmpty: true });
    const parts = [];
    if (r.filled) parts.push(`填入 ${r.filled} 条`);
    if (r.added) parts.push(`新增 ${r.added} 条`);
    toast(`已粘贴导入：${parts.join('，')}`);
  });

  Tk.renderNbCreate = () => render();
  Tk.refreshNbSummary = () => renderSummaryOnly();
  Tk.nbRedo = redoFromTask;
  Tk.nbCreateTest = { extractInlineParams, parseBatchInput, splitPromptBlocks, parseTableText };
  Tk.createModules = Tk.createModules || {};
  Tk.createModules.nanobanana = { render, refreshSummary: renderSummaryOnly, redoFromTask };
})();
