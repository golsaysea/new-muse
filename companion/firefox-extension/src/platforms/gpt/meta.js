/* ChatGPT Image (gpt): standalone platform reusing Firefox containers & Google credentials,
 * with its own dedicated quota ledger, queue scheduler, and anti-risk controls. */
(root => {
  'use strict';

  const MODES = ['文生图', '参考生图'];
  const DEFAULT_MODE = '文生图';
  const ASPECTS = ['自动', '1:1', '2:3', '3:2', '9:16', '16:9'];
  const DEFAULT_ASPECT = '自动';
  const MAX_IMAGES = 10;

  function normalizeMode(raw, imageCount = 0, { strict = false } = {}) {
    const s = String(raw ?? '').trim();
    if (!s) return strict ? null : (Number(imageCount) > 0 ? '参考生图' : DEFAULT_MODE);
    if (MODES.includes(s)) return s;
    const k = s.toLowerCase().replace(/[\s_-]+/g, '');
    if (k === 'text' || k === 'txt2img' || k === 'texttoimage' || k === '文生图' || k === '纯文生图') return '文生图';
    if (k === 'ref' || k === 'img2img' || k === 'reference' || k === 'imagetoimage' || k === '参考生图' || k === '垫图') return '参考生图';
    return strict ? null : (Number(imageCount) > 0 ? '参考生图' : DEFAULT_MODE);
  }

  function normalizeAspect(raw, { strict = false } = {}) {
    const s = String(raw ?? '').trim();
    if (!s) return strict ? null : DEFAULT_ASPECT;
    if (ASPECTS.includes(s)) return s;
    const k = s.toLowerCase().replace(/\s+/g, '');
    if (k === 'auto' || k === 'default' || k === '默认' || k === '自动') return '自动';
    if (k === '1:1' || k === 'square' || k === '方图' || k === '方形') return '1:1';
    if (k === '2:3' || k === '竖版') return '2:3';
    if (k === '3:2' || k === '横版') return '3:2';
    if (k === '9:16' || k === 'portrait' || k === '竖屏') return '9:16';
    if (k === '16:9' || k === 'landscape' || k === '横屏') return '16:9';
    return strict ? null : DEFAULT_ASPECT;
  }

  const gpt = {
    id: 'gpt',
    name: 'ChatGPT',
    ready: true,
    sharedAccountPool: 'flow',
    creditsHelp: 'ChatGPT 复用容器与 Google 账密，独立维护登录态、每日额度（默认 10 张/号）与冷却时间。',
    hosts: [
      'https://chatgpt.com/*',
      'https://*.chatgpt.com/*',
      'https://auth.openai.com/*',
      'https://*.openai.com/*',
      'https://*.oaiusercontent.com/*'
    ],
    modes: MODES,
    defaultMode: DEFAULT_MODE,
    aspects: ASPECTS,
    defaultAspect: DEFAULT_ASPECT,
    aspectLabels: {
      '自动': '自动',
      '1:1': '1:1',
      '2:3': '2:3',
      '3:2': '3:2',
      '9:16': '9:16',
      '16:9': '16:9'
    },
    minImages: 0,
    maxImages: MAX_IMAGES,
    normalizeMode,
    normalizeAspect,
    fields: [
      { key: 'mode', label: '模式', type: 'select', options: MODES, default: DEFAULT_MODE, perSegment: true },
      { key: 'aspect', label: '比例', type: 'select', options: ASPECTS, default: DEFAULT_ASPECT, perSegment: true }
    ],
    optionsFor() {
      return null;
    },
    normalize(s) {
      const src = s || {};
      const imgCount = Number(src.imageCount ?? 0);
      const mode = normalizeMode(src.mode, imgCount, { strict: true }) || (imgCount > 0 ? '参考生图' : DEFAULT_MODE);
      const aspect = normalizeAspect(src.aspect || src.aspectRatio || src.ratio, { strict: true }) || DEFAULT_ASPECT;
      const copies = 1;
      return {
        ...src,
        mode,
        aspect,
        copies,
        count: `x${copies}`
      };
    },
    validateParams({ mode, aspect, imageCount, copies, prompt } = {}) {
      if (mode != null && String(mode).trim() !== '' && !normalizeMode(mode, imageCount, { strict: true })) {
        return { ok: false, error: `不支持的 ChatGPT 模式：${mode}（可选：${MODES.join(' / ')}）` };
      }
      if (aspect != null && String(aspect).trim() !== '' && !normalizeAspect(aspect, { strict: true })) {
        return { ok: false, error: `不支持的 ChatGPT 比例：${aspect}（可选：${ASPECTS.join(' / ')}）` };
      }
      const n = Number(imageCount ?? 0);
      if (!Number.isFinite(n) || n < 0) {
        return { ok: false, error: '参考图数量不能小于 0' };
      }
      if (n > MAX_IMAGES) {
        return { ok: false, error: `单任务最多支持 ${MAX_IMAGES} 张参考图（当前 ${n} 张）` };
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
    fixed: { count: 'x1' }
  };

  const reg = root.BAMPlatforms = root.BAMPlatforms || {};
  reg.gpt = gpt;
})(typeof window !== 'undefined' ? window : globalThis);
