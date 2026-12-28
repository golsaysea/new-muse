/* Higgsfield (https://higgsfield.ai) platform metadata, Happy Wan model specification,
 * dimension lookup, and prompt reference token serializer.
 * Phase 1: strictly restricted to Happy Wan (happy_wan) model. */
(root => {
  'use strict';

  const PLATFORM_ID = 'higgsfield';
  const GROUP_NAME = 'Higgsfield';
  const WEB_URL = 'https://higgsfield.ai/zh/ai/video?model=happy-wan';

  const ASPECT_LIST = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
  const ASPECT_RATIOS = {
    '21:9': 21 / 9,
    '16:9': 16 / 9,
    '4:3': 4 / 3,
    '1:1': 1,
    '3:4': 3 / 4,
    '9:16': 9 / 16
  };

  const MODELS = {
    happy_wan: {
      id: 'happy_wan',
      name: 'Happy Wan',
      resolutions: ['720p', '480p'],
      defaultResolution: '720p',
      minDuration: 2,
      maxDuration: 45,
      defaultDuration: 10,
      aspects: ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9', 'auto'],
      defaultAspect: '9:16',
      modes: ['references', 'keyframes'],
      defaultMode: 'references',
      maxImages: 10,
      maxAudios: 1,
      maxImageBytes: 30 * 1048576,
      maxAudioBytes: 15 * 1048576,
      minAudioDuration: 2,
      maxAudioDuration: 45,
      minImageSide: 240,
      maxImageSide: 8000,
      minImageRatio: 0.125,
      maxImageRatio: 8,
      maxPromptLength: 20000
    }
  };

  const DIMENSIONS = {
    '480p': {
      '21:9': [992, 432],
      '16:9': [854, 480],
      '4:3': [752, 560],
      '1:1': [640, 640],
      '3:4': [560, 752],
      '9:16': [480, 854]
    },
    '720p': {
      '21:9': [1470, 630],
      '16:9': [1280, 720],
      '4:3': [1112, 834],
      '1:1': [960, 960],
      '3:4': [834, 1112],
      '9:16': [720, 1280]
    }
  };

  function normalizeModel(m) {
    const raw = String(m ?? '').trim();
    if (!raw) return 'happy_wan';
    const key = raw.toLowerCase().replace(/[\s_-]+/g, '');
    if (key === 'happywan') return 'happy_wan';
    throw Error('当前 Higgsfield 仅开放 Happy Wan (happy_wan) 模型');
  }

  function normalizeAspect(raw) {
    const s = String(raw ?? '').trim().replace(/：/g, ':');
    if (!s) return '9:16';
    const low = s.toLowerCase();
    if (low === 'auto' || s === '自动' || s === '自動') return 'auto';
    if (s === '竖屏' || s === '竖版' || low === 'portrait' || low === 'vertical') return '9:16';
    if (s === '横屏' || s === '横版' || low === 'landscape' || low === 'horizontal') return '16:9';
    if (s === '方图' || s === '方形' || low === 'square') return '1:1';
    if (ASPECT_LIST.includes(s)) return s;
    throw Error(`不支持的 Higgsfield 画面比例：${raw}（可选：9:16、16:9、1:1、4:3、3:4、21:9、auto）`);
  }

  function resolveDimensions(resolution = '720p', aspect = '9:16', sourceSize = null) {
    const rawRes = String(resolution ?? '720p').trim().toLowerCase();
    const res = rawRes || '720p';
    if (res !== '720p' && res !== '480p') {
      throw Error('Higgsfield 免费额度仅支持 720p 与 480p 分辨率');
    }
    const normAspect = normalizeAspect(aspect);
    let matchedAspect = normAspect;
    if (normAspect === 'auto') {
      const w = Number(sourceSize?.width);
      const h = Number(sourceSize?.height);
      if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
        const ratio = w / h;
        let best = '9:16';
        let bestDiff = Infinity;
        for (const candidate of ASPECT_LIST) {
          const diff = Math.abs(ratio - ASPECT_RATIOS[candidate]);
          if (diff < bestDiff) {
            bestDiff = diff;
            best = candidate;
          }
        }
        matchedAspect = best;
      } else {
        matchedAspect = '9:16';
      }
    }
    const pair = DIMENSIONS[res][matchedAspect];
    return {
      resolution: res,
      aspect: matchedAspect,
      width: pair[0],
      height: pair[1]
    };
  }

  function normalizePromptTokens(prompt, imageCount = 10, hasAudio = true) {
    let text = String(prompt ?? '');
    if (!text) return '';
    const maxSlot = Math.min(10, Math.max(10, Number(imageCount) || 0));
    const replaceImg = (full, numStr) => {
      const n = Number(numStr);
      if (Number.isInteger(n) && n >= 1 && n <= maxSlot) {
        return `<<<image_${n}>>>`;
      }
      return full;
    };
    text = text
      .replace(/@(?:图片|图)\s*(\d+)/g, replaceImg)
      .replace(/@(?:Image|Picture)\s*(\d+)/gi, replaceImg)
      .replace(/<(?:Picture|Image)\s*(\d+)>/gi, replaceImg)
      .replace(/【(?:图片|图)\s*(\d+)】/g, replaceImg)
      .replace(/\[(?:图片|图)\s*(\d+)\]/g, replaceImg);

    if (hasAudio !== false) {
      const replaceAudio = (full, numStr) => {
        const n = Number(numStr);
        return n === 1 ? '<<<audio_1>>>' : full;
      };
      text = text
        .replace(/@音频\s*(\d+)/g, replaceAudio)
        .replace(/@Audio\s*(\d+)/gi, replaceAudio)
        .replace(/<Audio\s*(\d+)>/gi, replaceAudio)
        .replace(/【音频\s*(\d+)】/g, replaceAudio)
        .replace(/\[音频\s*(\d+)\]/g, replaceAudio);
    }
    return text;
  }

  const meta = {
    PLATFORM_ID,
    GROUP_NAME,
    WEB_URL,
    MODELS,
    DIMENSIONS,
    normalizeModel,
    normalizeAspect,
    resolveDimensions,
    normalizePromptTokens
  };

  root.BAMHiggsfieldMeta = meta;

  const platformEntry = {
    id: PLATFORM_ID,
    name: 'Higgsfield',
    ready: true,
    groupName: GROUP_NAME,
    webUrl: WEB_URL,
    creditsHelp: 'Higgsfield（Happy Wan）：每号免费 1 次（720p/480p，最长 45 秒），生成完成 1 次即自动标记「已用完」退出轮询；不做自动登录，请在侧栏「Higgsfield」容器分组中人工登录后点击「已登录」或「检查登录」。',
    hosts: [
      'https://higgsfield.ai/*',
      'https://*.higgsfield.ai/*',
      'https://*.cloudfront.net/*'
    ],
    models: MODELS,
    dimensions: DIMENSIONS,
    normalizeModel,
    normalizeAspect,
    resolveDimensions,
    normalizePromptTokens,
    fields: [
      { key: 'model', label: '模型', type: 'select', options: ['happy_wan'], labels: { happy_wan: 'Happy Wan' }, default: 'happy_wan' },
      { key: 'mode', label: '模式', type: 'select', options: ['references', 'keyframes'], labels: { references: '全能参考（0~10图 + 0~1音频）', keyframes: '首尾帧' }, default: 'references' },
      { key: 'resolution', label: '分辨率', type: 'select', options: ['720p', '480p'], default: '720p' },
      { key: 'aspect', label: '画面比例', type: 'select', options: MODELS.happy_wan.aspects, default: '9:16' },
      { key: 'duration', label: '视频时长', type: 'number', min: 2, max: 45, default: 10 }
    ],
    submitModes: [{ id: 'manual', label: 'modeManual' }, { id: 'table', label: 'modeTable' }],
    fixed: { count: 'x1' },
    cost() {
      return 1;
    }
  };

  if (root.BAM_FEATURES?.higgsfield !== false) {
    const reg = root.BAMPlatforms = root.BAMPlatforms || {};
    reg.higgsfield = platformEntry;
    if (typeof root.BAMPlatformRegistry?.register === 'function') {
      root.BAMPlatformRegistry.register(platformEntry);
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
