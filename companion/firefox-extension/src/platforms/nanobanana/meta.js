/* Nano Banana (Google Flow Image Engine): standalone platform sharing the Flow Google account pool,
 * with its own dedicated polling & queue scheduler. Pure data + pure functions; shared by background and UI. */
(root => {
  'use strict';
  const MODELS = {
    'Nano Banana 3': { id: 'paper_volcano', label: '🍌 Nano Banana 3', maxRefs: 4 },
    'Nano Banana 2.1': { id: 'beluga_display', label: '🍌 Nano Banana 2.1', maxRefs: 4 },
    'Nano Banana 2 Lite': { id: 'harbor_seal', label: '🍌 Nano Banana 2 Lite', maxRefs: 4 }
  };
  const DEFAULT_MODEL = 'Nano Banana 3';
  const RESOLUTIONS = ['720', '2k'];
  const DEFAULT_RESOLUTION = '720';
  const ASPECTS = ['16:9', '4:3', '1:1', '3:4', '9:16'];
  const DEFAULT_ASPECT = '16:9';

  function resolveModel(raw, { strict = false } = {}) {
    const s = String(raw ?? '').trim().replace(/^🍌\s*/, '');
    if (!s) return strict ? null : DEFAULT_MODEL;
    if (Object.prototype.hasOwnProperty.call(MODELS, s)) return s;
    const k = s.toLowerCase().replace(/[\s_-]+/g, '');
    if (k === 'nanobanana3' || k === 'banana3' || k === 'nb3' || k === '3' || k === 'papervolcano' || k === 'nanobananapro' || k === 'bananapro' || k === 'nbpro' || k === 'pro') {
      return 'Nano Banana 3';
    }
    if (k === 'nanobanana2.1' || k === 'banana2.1' || k === 'nb2.1' || k === '2.1' || k === 'belugadisplay' || k === 'nanobanana') {
      return 'Nano Banana 2.1';
    }
    if (k === 'nanobanana2lite' || k === 'banana2lite' || k === 'bananalite' || k === 'nblite' || k === '2lite' || k === 'lite' || k === 'harborseal') {
      return 'Nano Banana 2 Lite';
    }
    return strict ? null : DEFAULT_MODEL;
  }

  function normalizeResolution(raw, { strict = false } = {}) {
    const s = String(raw ?? '').trim().toLowerCase();
    if (!s) return strict ? null : DEFAULT_RESOLUTION;
    if (s === '720' || s === '720p' || s === '1k' || s === 'original' || s === 'standard') return '720';
    if (s === '2k' || s === '2048' || s === '1440p') return '2k';
    return strict ? null : DEFAULT_RESOLUTION;
  }

  function normalizeRatio(raw, { strict = false } = {}) {
    const s = String(raw ?? '').trim();
    if (!s) return strict ? null : DEFAULT_ASPECT;
    if (ASPECTS.includes(s)) return s;
    const k = s.toLowerCase().replace(/\s+/g, '');
    if (k === '16:9' || k === 'landscape' || k === '横屏' || k === 'image_aspect_ratio_landscape') return '16:9';
    if (k === '4:3' || k === '横版' || k === 'image_aspect_ratio_landscape_four_three') return '4:3';
    if (k === '1:1' || k === 'square' || k === '方图' || k === '方形' || k === 'image_aspect_ratio_square') return '1:1';
    if (k === '3:4' || k === '竖版' || k === 'image_aspect_ratio_portrait_three_four') return '3:4';
    if (k === '9:16' || k === 'portrait' || k === '竖屏' || k === 'image_aspect_ratio_portrait') return '9:16';
    return strict ? null : DEFAULT_ASPECT;
  }

  const info = m => MODELS[resolveModel(m)] || MODELS[DEFAULT_MODEL];

  const nanobanana = {
    id: 'nanobanana',
    name: 'Nano Banana',
    ready: true,
    sharedAccountPool: 'flow',
    creditsHelp: 'Nano Banana 与 Flow 共用同一套 Google 账号池（账号勾选、登录状态与容器互通；720 分辨率生图消耗 0 点数，视频点数耗尽的正常账号仍可生图；轮询调度独立运行）。',
    hosts: ['https://labs.google/*', 'https://flow.google.com/*'],
    models: MODELS,
    defaultModel: DEFAULT_MODEL,
    resolutions: RESOLUTIONS,
    defaultResolution: DEFAULT_RESOLUTION,
    resolutionLabels: {
      '720': '720（标准原图 · 0点）',
      '2k': '2k（高清重塑）'
    },
    aspects: ASPECTS,
    defaultAspect: DEFAULT_ASPECT,
    aspectLabels: {
      '16:9': '16:9',
      '4:3': '4:3',
      '1:1': '1:1',
      '3:4': '3:4',
      '9:16': '9:16'
    },
    minImages: 0,
    maxImages: 4,
    resolveModel,
    normalizeResolution,
    normalizeRatio,
    fields: [
      { key: 'model', label: '模型', type: 'select', options: Object.keys(MODELS), default: DEFAULT_MODEL, perSegment: true },
      { key: 'copies', label: '出图量', type: 'select', options: [1, 2, 3, 4], suffix: ' 张', default: 1, perSegment: true },
      { key: 'resolution', label: '分辨率', type: 'select', options: RESOLUTIONS, labels: { '720': '720 · 0点', '2k': '2K 高清' }, default: DEFAULT_RESOLUTION, perSegment: true },
      { key: 'aspect', label: '比例', type: 'select', options: ASPECTS, default: DEFAULT_ASPECT, perSegment: true }
    ],
    optionsFor() {
      return null;
    },
    normalize(s) {
      const src = s || {};
      const model = resolveModel(src.model, { strict: true }) || DEFAULT_MODEL;
      const resolution = normalizeResolution(src.resolution, { strict: true }) || DEFAULT_RESOLUTION;
      const aspect = normalizeRatio(src.aspect || src.aspectRatio || src.ratio, { strict: true }) || DEFAULT_ASPECT;
      const copies = Math.min(4, Math.max(1, parseInt(src.copies || src.count, 10) || 1));
      return {
        ...src,
        mode: '图片',
        model,
        resolution,
        aspect,
        copies,
        count: `x${copies}`
      };
    },
    validateParams({ model, resolution, aspect, imageCount, copies, prompt } = {}) {
      if (model != null && String(model).trim() !== '' && !resolveModel(model, { strict: true })) {
        return { ok: false, error: `不支持的 Nano Banana 模型：${model}（可选：${Object.keys(MODELS).join(' / ')}）` };
      }
      if (resolution != null && String(resolution).trim() !== '' && !normalizeResolution(resolution, { strict: true })) {
        return { ok: false, error: `不支持的 Nano Banana 分辨率：${resolution}（仅支持 720 / 2k）` };
      }
      if (aspect != null && String(aspect).trim() !== '' && !normalizeRatio(aspect, { strict: true })) {
        return { ok: false, error: `不支持的 Nano Banana 比例：${aspect}（可选：${ASPECTS.join(' / ')}）` };
      }
      const n = Number(imageCount ?? 0);
      if (!Number.isFinite(n) || n < 0) return { ok: false, error: '参考图数量不能小于 0' };
      const m = info(model);
      const maxRefs = m.maxRefs || 4;
      if (n > maxRefs) {
        return { ok: false, error: `单任务最多支持 ${maxRefs} 张参考图（当前 ${n} 张）` };
      }
      if (copies != null) {
        const c = Number(copies);
        if (!Number.isInteger(c) || c < 1 || c > 4) {
          return { ok: false, error: '生成张数须在 1～4 之间' };
        }
      }
      if (prompt !== undefined && !String(prompt || '').trim() && n === 0) {
        return { ok: false, error: '文生图模式必须填写提示词（或添加参考图）' };
      }
      return { ok: true };
    },
    submitModes: [{ id: 'manual', label: 'modeManual' }, { id: 'table', label: 'modeTable' }],
    fixed: { mode: '图片', count: 'x1' },
    cost(settings) {
      const res = normalizeResolution(settings && settings.resolution);
      return res === '2k' ? null : 0;
    }
  };

  const reg = root.BAMPlatforms = root.BAMPlatforms || {};
  reg.nanobanana = nanobanana;
})(typeof window !== 'undefined' ? window : globalThis);
