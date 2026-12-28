/* Google Flow 付费版（flow_paid）：严格锁定 0 点通道 Veo 3.1 - Lite [Lower Priority]。
 * Pure data + pure functions; shared by the background scheduler and the task page. */
(root => {
  'use strict';

  const PLATFORM_ID = 'flow_paid';
  const GROUP_NAME = 'Flow付费';
  const LOCKED_MODEL = 'Veo 3.1 - Lite [Lower Priority]';
  const DEFAULT_COUNT = 'x1';
  const COUNT_OPTIONS = ['x1', 'x2', 'x3', 'x4'];
  const CONCURRENCY_OPTIONS = [1, 2, 3, 4, 5];
  const DEFAULT_CONCURRENCY = 2;
  const PROJECT_MODES = ['reuse', 'new'];
  const DEFAULT_PROJECT_MODE = 'reuse';
  const FOOTAGE_OPTIONS = ['帧', '素材'];
  const ASPECT_OPTIONS = ['9:16', '16:9'];
  const DURATION_OPTIONS = ['4秒', '6秒', '8秒'];
  const MAX_REFS = 3;

  function isFlowPaidGroupName(name) {
    return /^flow\s*(?:付费|付費|paid)$/i.test(String(name || '').trim());
  }

  function clampConcurrency(v, fallback = DEFAULT_CONCURRENCY) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(1, Math.min(5, Math.round(n)));
  }

  function normalizeCount(raw) {
    if (raw === undefined || raw === null || raw === '') return DEFAULT_COUNT;
    const s = String(raw).trim().toLowerCase();
    const m = s.match(/([1-4])/);
    if (!m) return DEFAULT_COUNT;
    return 'x' + m[1];
  }

  function normalizeAspect(raw) {
    const s = String(raw ?? '').trim();
    if (/16\s*[:：x×*]\s*9|横|landscape/i.test(s)) return '16:9';
    return '9:16';
  }

  function normalizeFootage(raw, imageCount = 0) {
    if ((Number(imageCount) || 0) >= 3) return '素材';
    const s = String(raw ?? '').trim();
    if (/素材|reference|ingredient/i.test(s)) return '素材';
    return '帧';
  }

  function normalizeDuration(raw, footage = '帧') {
    if (footage === '素材') return '8秒';
    const n = parseInt(String(raw ?? '').replace(/[^\d]/g, ''), 10);
    if (n === 4) return '4秒';
    if (n === 6) return '6秒';
    if (n === 8) return '8秒';
    if (Number.isFinite(n) && n > 0) {
      return DURATION_OPTIONS.reduce((a, b) => (Math.abs(parseInt(b, 10) - n) < Math.abs(parseInt(a, 10) - n) ? b : a));
    }
    return '8秒';
  }

  function normalizeProjectMode(raw) {
    return String(raw || '').trim().toLowerCase() === 'new' ? 'new' : DEFAULT_PROJECT_MODE;
  }

  function normalize(s) {
    const src = s && typeof s === 'object' ? s : {};
    const imageCount = Number(src.imageCount) || 0;
    const footage = normalizeFootage(src.footage, imageCount);
    const aspect = normalizeAspect(src.aspect);
    const duration = normalizeDuration(src.duration, footage);
    const count = normalizeCount(src.count);
    const projectMode = normalizeProjectMode(src.projectMode);
    return {
      ...src,
      mode: '视频',
      model: LOCKED_MODEL,
      requireZeroCost: true,
      resolution: '720p',
      footage,
      aspect,
      duration,
      count,
      projectMode
    };
  }

  function validateParams({ imageCount } = {}) {
    const n = Number(imageCount) || 0;
    if (n < 0) return { ok: false, error: '图片数量无效' };
    if (n > MAX_REFS) {
      return { ok: false, error: `${LOCKED_MODEL} 最多支持 ${MAX_REFS} 张参考图（当前 ${n} 张），请删减图片` };
    }
    return { ok: true };
  }

  const flowPaid = {
    id: PLATFORM_ID,
    name: 'Flow 付费',
    ready: true,
    GROUP_NAME,
    LOCKED_MODEL,
    DEFAULT_COUNT,
    COUNT_OPTIONS,
    CONCURRENCY_OPTIONS,
    DEFAULT_CONCURRENCY,
    PROJECT_MODES,
    DEFAULT_PROJECT_MODE,
    FOOTAGE_OPTIONS,
    ASPECT_OPTIONS,
    DURATION_OPTIONS,
    MAX_REFS,
    hosts: ['https://labs.google/*', 'https://flow.google.com/*'],
    creditsHelp: '仅使用侧边栏「Flow付费」分组内的容器。严格锁定 Veo 3.1 - Lite [Lower Priority] 0 点通道，五层防扣点护栏，单号并发 1~5，无限循环轮询。',
    fields: [
      { key: 'footage', label: '视频类型', type: 'select', options: FOOTAGE_OPTIONS, default: '帧', perSegment: true },
      { key: 'aspect', label: '比例', type: 'select', options: ASPECT_OPTIONS, labels: { '9:16': '竖屏 9:16', '16:9': '横屏 16:9' }, default: '9:16', perSegment: true },
      { key: 'duration', label: '时长', type: 'select', options: DURATION_OPTIONS, default: '8秒', perSegment: true },
      { key: 'count', label: '输出数量', type: 'select', options: COUNT_OPTIONS, default: DEFAULT_COUNT },
      { key: 'projectMode', label: '项目模式', type: 'select', options: PROJECT_MODES, labels: { reuse: '复用已有项目（默认）', new: '新建项目（自动命名）' }, default: DEFAULT_PROJECT_MODE }
    ],
    optionsFor(key, s) {
      if (key === 'duration') return (s && s.footage === '素材') ? ['8秒'] : DURATION_OPTIONS;
      if (key === 'count') return COUNT_OPTIONS;
      if (key === 'projectMode') return PROJECT_MODES;
      return null;
    },
    fixed: { mode: '视频', model: LOCKED_MODEL, resolution: '720p', requireZeroCost: true },
    isFlowPaidGroupName,
    clampConcurrency,
    normalizeCount,
    normalizeAspect,
    normalizeFootage,
    normalizeDuration,
    normalizeProjectMode,
    normalize,
    validateParams,
    cost: () => 0
  };

  const reg = root.BAMPlatforms = root.BAMPlatforms || {};
  Object.defineProperty(reg, 'flow_paid', {
    value: flowPaid,
    enumerable: false,
    configurable: true,
    writable: true
  });
  root.BAMFlowPaidMeta = flowPaid;
})(typeof window !== 'undefined' ? window : globalThis);
