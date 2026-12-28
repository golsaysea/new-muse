/* Muse Image (https://muse.ai/) platform metadata & parameter helpers.
 * Shares the Muse account pool with independent imageQuota tracking. */
(root => {
  'use strict';

  const PLATFORM_ID = 'muses_image';
  const PLATFORM_LABEL = 'Muse 生图';
  const GROUP_NAME = 'Muses';
  const WEB_URL = 'https://muse.ai/';
  const ASPECT_RATIOS = ['9:16', '16:9', '1:1', '3:4', '4:3', '自动'];
  const DEFAULT_ASPECT = '9:16';
  const MAX_REFERENCE_IMAGES = 8;

  function normalizeRatio(raw, fallback = DEFAULT_ASPECT) {
    const s = String(raw ?? '').trim().replace(/：/g, ':');
    const fb = ASPECT_RATIOS.includes(fallback) ? fallback : DEFAULT_ASPECT;
    if (!s) return fb;
    if (ASPECT_RATIOS.includes(s)) return s;
    const low = s.toLowerCase().replace(/\s+/g, '');
    if (low === 'auto' || s === '自动' || s === '自适应') return '自动';
    if (s === '竖屏' || low === 'portrait' || low === 'vertical') return '9:16';
    if (s === '横屏' || low === 'landscape' || low === 'horizontal') return '16:9';
    if (s === '方图' || s === '方形' || low === 'square') return '1:1';
    if (s === '竖版') return '3:4';
    if (s === '横版') return '4:3';
    return fb;
  }

  function resolveMode(imageCount) {
    return Number(imageCount) > 0 ? 'image_edit' : 'text_to_image';
  }

  const musesImage = {
    id: PLATFORM_ID,
    name: PLATFORM_LABEL,
    label: PLATFORM_LABEL,
    ready: true,
    sharedAccountPool: 'muses',
    groupName: GROUP_NAME,
    webUrl: WEB_URL,
    maxReferenceImages: MAX_REFERENCE_IMAGES,
    defaultAspect: DEFAULT_ASPECT,
    defaultRatio: DEFAULT_ASPECT,
    aspectRatios: [...ASPECT_RATIOS],
    validRatios: [...ASPECT_RATIOS],
    fields: [],
    fixed: {},
    normalizeRatio,
    resolveMode,
    cost() { return null; }
  };

  root.BAMMusesImageMeta = musesImage;

  const reg = root.BAMPlatforms = root.BAMPlatforms || {};
  reg.muses_image = musesImage;
})(typeof globalThis !== 'undefined' ? globalThis : window);
