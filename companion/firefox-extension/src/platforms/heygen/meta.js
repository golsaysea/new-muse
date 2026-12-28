/* HeyGen (https://app.heygen.com/) platform metadata & parameter helpers. */
(root => {
  'use strict';

  const PLATFORM_ID = 'heygen';
  const PLATFORM_NAME = 'HeyGen';
  const GROUP_NAME = 'HeyGen';
  const WEB_URL = 'https://app.heygen.com/';
  const VALID_RATIOS = ['9:16', '16:9'];
  const DEFAULT_ASPECT = '9:16';
  const DEFAULT_MODE = 'standard';
  const DEFAULT_EXPRESSIVE_MOTION = true;
  const MAX_AUDIO_SEC = 60;
  const MAX_AUDIO_SEC_TOLERANCE = 60.05;
  const MONTHLY_QUOTA = 3;

  function normalizeAspect(raw, fallback = DEFAULT_ASPECT) {
    const s = String(raw ?? '').trim().replace(/：/g, ':');
    if (!s) return VALID_RATIOS.includes(fallback) ? fallback : DEFAULT_ASPECT;
    const low = s.toLowerCase();
    if (s === '竖屏' || s === '竖版' || low === 'portrait' || low === 'vertical' || low === 'p') return '9:16';
    if (s === '横屏' || s === '横版' || low === 'landscape' || low === 'horizontal' || low === 'l') return '16:9';
    return VALID_RATIOS.includes(s) ? s : (VALID_RATIOS.includes(fallback) ? fallback : DEFAULT_ASPECT);
  }

  function normalizeMode() {
    return DEFAULT_MODE;
  }

  function normalizeExpressiveMotion(v, fallback = DEFAULT_EXPRESSIVE_MOTION) {
    if (v === undefined || v === null) return Boolean(fallback);
    if (typeof v === 'boolean') return v;
    const s = String(v).trim().toLowerCase();
    if (s === 'false' || s === '0' || s === 'no' || s === 'off') return false;
    if (s === 'true' || s === '1' || s === 'yes' || s === 'on') return true;
    return Boolean(fallback);
  }

  function isAudioDurationValid(sec) {
    const n = Number(sec);
    return Number.isFinite(n) && n > 0 && n <= MAX_AUDIO_SEC_TOLERANCE;
  }

  const heygen = {
    id: PLATFORM_ID,
    name: PLATFORM_NAME,
    label: PLATFORM_NAME,
    ready: true,
    groupName: GROUP_NAME,
    webUrl: WEB_URL,
    validRatios: [...VALID_RATIOS],
    aspectRatios: [...VALID_RATIOS],
    defaultAspect: DEFAULT_ASPECT,
    defaultRatio: DEFAULT_ASPECT,
    defaultMode: DEFAULT_MODE,
    defaultExpressiveMotion: DEFAULT_EXPRESSIVE_MOTION,
    maxAudioSec: MAX_AUDIO_SEC,
    monthlyQuota: MONTHLY_QUOTA,
    fields: [],
    fixed: { mode: DEFAULT_MODE },
    normalizeAspect,
    normalizeRatio: normalizeAspect,
    normalizeMode,
    normalizeExpressiveMotion,
    isAudioDurationValid,
    cost() { return null; }
  };

  root.BAMHeyGenMeta = heygen;

  const reg = root.BAMPlatforms = root.BAMPlatforms || {};
  reg.heygen = heygen;
})(typeof globalThis !== 'undefined' ? globalThis : window);
