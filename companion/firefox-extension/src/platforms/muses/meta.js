/* Muses (https://muse.ai/) platform metadata & parameter helpers. */
(root => {
  'use strict';

  const PLATFORM_ID = 'muses';
  const PLATFORM_NAME = 'Muse';
  const GROUP_NAME = 'Muses';
  const WEB_URL = 'https://muse.ai/';
  const VALID_RATIOS = ['9:16', '16:9'];
  const MIN_DURATION = 4;
  const MAX_DURATION = 30;
  const DEFAULT_DURATION = 10;
  const DEFAULT_RATIO = '9:16';
  const MAX_REFERENCE_IMAGES = 8;

  function clampDuration(v, fallback = DEFAULT_DURATION) {
    const raw = typeof v === 'string' ? v.trim().replace(/秒|s(?:ec(?:onds?)?)?$/i, '') : v;
    const n = Number(raw);
    if (!Number.isFinite(n)) return Math.max(MIN_DURATION, Math.min(MAX_DURATION, Math.round(Number(fallback) || DEFAULT_DURATION)));
    return Math.max(MIN_DURATION, Math.min(MAX_DURATION, Math.round(n)));
  }

  function normalizeRatio(raw, fallback = DEFAULT_RATIO) {
    const s = String(raw ?? '').trim().replace(/：/g, ':');
    if (!s) return VALID_RATIOS.includes(fallback) ? fallback : DEFAULT_RATIO;
    const low = s.toLowerCase();
    if (s === '竖屏' || s === '竖版' || low === 'portrait' || low === 'vertical') return '9:16';
    if (s === '横屏' || s === '横版' || low === 'landscape' || low === 'horizontal') return '16:9';
    return VALID_RATIOS.includes(s) ? s : (VALID_RATIOS.includes(fallback) ? fallback : DEFAULT_RATIO);
  }

  const muses = {
    id: PLATFORM_ID,
    name: PLATFORM_NAME,
    ready: true,
    groupName: GROUP_NAME,
    webUrl: WEB_URL,
    maxReferenceImages: MAX_REFERENCE_IMAGES,
    validRatios: [...VALID_RATIOS],
    durations: '4~30秒',
    minDuration: MIN_DURATION,
    maxDuration: MAX_DURATION,
    defaultDuration: DEFAULT_DURATION,
    defaultRatio: DEFAULT_RATIO,
    fields: [],
    fixed: {},
    clampDuration,
    normalizeRatio,
    cost() { return null; }
  };

  root.BAMMusesMeta = muses;

  const reg = root.BAMPlatforms = root.BAMPlatforms || {};
  reg.muses = muses;
})(typeof globalThis !== 'undefined' ? globalThis : window);
