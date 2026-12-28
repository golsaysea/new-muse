/* Dreamina (https://dreamina.capcut.com/ai-tool/home) platform metadata,
 * Seedance 2.6 Flash & Seedance 2.0 Fast specifications, parameter normalizers, and prompt mention serializer. */
(root => {
  'use strict';

  const PLATFORM_ID = 'dreamina';
  const GROUP_NAME = 'Dreamina';
  const WEB_URL = 'https://dreamina.capcut.com/ai-tool/home';

  const CONCURRENCY_OPTIONS = [1, 2, 3, 4, 5];
  const COPIES_OPTIONS = [1, 2, 3, 4, 5];
  const ASPECT_LIST = ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9'];
  const RESOLUTIONS = ['720p', '480p', '1080p', '2k', '4k'];
  const DEFAULT_MODEL = 'seedance_26_flash';

  const MODELS = {
    seedance_26_flash: {
      id: 'seedance_26_flash',
      name: 'Dreamina Seedance 2.6 Flash',
      shortName: 'Seedance 2.6 Flash',
      modelReqKey: 'dreamina_seedance_46_flash',
      mode: 'omni_reference',
      aspects: ASPECT_LIST,
      defaultAspect: '9:16',
      resolutions: ['720p', '1080p'],
      defaultResolution: '720p',
      unlimitedDefault: false,
      minDuration: 4,
      maxDuration: 30,
      defaultDuration: 5,
      minCopies: 1,
      maxCopies: 5,
      defaultCopies: 1,
      maxImages: 10,
      maxAudios: 5,
      maxVideos: 5,
      maxTotalReferences: 50,
      maxImageBytes: 30 * 1048576,
      maxAudioBytes: 15 * 1048576,
      maxVideoBytes: 50 * 1048576,
      maxPromptLength: 15000
    },
    seedance_20_fast: {
      id: 'seedance_20_fast',
      name: 'Dreamina Seedance 2.0 Fast',
      shortName: 'Seedance 2.0 Fast',
      modelReqKey: 'dreamina_seedance_40',
      mode: 'omni_reference',
      aspects: ASPECT_LIST,
      defaultAspect: '9:16',
      resolutions: RESOLUTIONS,
      defaultResolution: '720p',
      unlimitedDefault: false,
      minDuration: 4,
      maxDuration: 15,
      defaultDuration: 5,
      minCopies: 1,
      maxCopies: 5,
      defaultCopies: 1,
      maxImages: 9,
      maxAudios: 1,
      maxVideos: 3,
      maxTotalReferences: 10,
      maxImageBytes: 30 * 1048576,
      maxAudioBytes: 15 * 1048576,
      maxVideoBytes: 50 * 1048576,
      maxPromptLength: 5000
    }
  };

  function normalizeModel(m) {
    const raw = String(m ?? '').trim();
    if (!raw) return DEFAULT_MODEL;
    const key = raw.toLowerCase().replace(/[\s_-]+/g, '');
    if (
      key === 'seedance26flash'
      || key === 'seedance2.6flash'
      || key === '26flash'
      || key === '2.6flash'
      || key === 'dreaminaseedance26flash'
      || key === 'dreaminaseedance2.6flash'
      || key === 'dreaminaseedance46flash'
    ) {
      return 'seedance_26_flash';
    }
    if (
      key === 'seedance20fast'
      || key === 'seedance2.0fast'
      || key === '20fast'
      || key === '2.0fast'
      || key === 'dreaminaseedance20fast'
      || key === 'dreaminaseedance2.0fast'
      || key === 'dreaminaseedance40'
    ) {
      return 'seedance_20_fast';
    }
    throw Error('当前 Dreamina 仅开放 Seedance 2.6 Flash (seedance_26_flash) 与 Seedance 2.0 Fast (seedance_20_fast) 模型');
  }

  function getModelSpec(modelId) {
    try {
      const id = normalizeModel(modelId);
      return MODELS[id] || MODELS[DEFAULT_MODEL];
    } catch (_) {
      return MODELS[DEFAULT_MODEL];
    }
  }

  function normalizeAspect(raw) {
    const s = String(raw ?? '').trim().replace(/：/g, ':');
    if (!s) return '9:16';
    const low = s.toLowerCase();
    if (s === '竖屏' || s === '竖版' || low === 'portrait') return '9:16';
    if (s === '横屏' || s === '横版' || low === 'landscape') return '16:9';
    if (s === '方形' || low === 'square') return '1:1';
    if (ASPECT_LIST.includes(s)) return s;
    throw Error(`不支持的 Dreamina 画面比例：${raw}（可选：${ASPECT_LIST.join('、')}）`);
  }

  function normalizeResolution(raw, unlimited = false, modelId = DEFAULT_MODEL) {
    const spec = getModelSpec(modelId);
    const allowed = Array.isArray(spec.resolutions) && spec.resolutions.length ? spec.resolutions : RESOLUTIONS;
    if (unlimited === true) return '720p';
    let s = String(raw ?? '').trim().toLowerCase();
    if (!s) return spec.defaultResolution || '720p';
    if (s === '480') s = '480p';
    else if (s === '720') s = '720p';
    else if (s === '1080') s = '1080p';
    if (allowed.includes(s)) return s;
    throw Error(`不支持的 ${spec.name} 分辨率：${raw}（可选：${allowed.join('、')}）`);
  }

  function clampInt(v, min, max, fallback) {
    if (v === undefined || v === null || v === '') return fallback;
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.round(n)));
  }

  function clampDuration(v, fallback = 5, modelId = DEFAULT_MODEL) {
    const spec = getModelSpec(modelId);
    const minD = Number(spec.minDuration || 4);
    const maxD = Number(spec.maxDuration || 15);
    const defD = clampInt(fallback, minD, maxD, Number(spec.defaultDuration || 5));
    if (v === undefined || v === null || v === '') return defD;
    const s = typeof v === 'string' ? v.trim().replace(/秒|s(?:ec(?:onds?)?)?$/i, '') : v;
    const n = Number(s);
    if (!Number.isFinite(n)) return defD;
    return Math.max(minD, Math.min(maxD, Math.round(n)));
  }

  function parseDurationStrict(v, modelId = DEFAULT_MODEL) {
    if (v === undefined || v === null || v === '') return null;
    const spec = getModelSpec(modelId);
    const minD = Number(spec.minDuration || 4);
    const maxD = Number(spec.maxDuration || 15);
    const s = String(v).trim();
    if (!s) return null;
    const m = /^(\d+(?:\.\d+)?)\s*(?:秒|s|sec|seconds?)?$/i.exec(s);
    if (!m) {
      throw Error(`${spec.name} 视频时长格式无效：${v}（需为 ${minD}~${maxD} 之间的整数秒）`);
    }
    const n = Number(m[1]);
    if (!Number.isInteger(n) || n < minD || n > maxD) {
      throw Error(`${spec.name} 视频时长必须在 ${minD}~${maxD} 秒之间（整数）`);
    }
    return n;
  }

  function clampCopies(v, fallback = 1) {
    return clampInt(v, 1, 5, clampInt(fallback, 1, 5, 1));
  }

  function clampConcurrency(v, fallback = 1) {
    return clampInt(v, 1, 5, clampInt(fallback, 1, 5, 1));
  }

  function normalizePromptMentions(prompt, modelId = DEFAULT_MODEL) {
    let text = String(prompt ?? '');
    if (!text) return '';
    const spec = getModelSpec(modelId);
    const maxImg = Number(spec.maxImages || 10);
    const maxAud = Number(spec.maxAudios || 5);
    const maxVid = Number(spec.maxVideos || 5);
    const replaceImg = (full, numStr) => {
      const n = Number(numStr);
      return Number.isInteger(n) && n >= 1 && n <= maxImg ? `@Image${n}` : full;
    };
    const replaceAud = (full, numStr) => {
      const n = Number(numStr);
      return Number.isInteger(n) && n >= 1 && n <= maxAud ? `@Audio${n}` : full;
    };
    const replaceVid = (full, numStr) => {
      const n = Number(numStr);
      return Number.isInteger(n) && n >= 1 && n <= maxVid ? `@Video${n}` : full;
    };
    text = text
      .replace(/@(?:图片|图)\s*(\d+)/g, replaceImg)
      .replace(/@(?:Image|Picture)\s*(\d+)/gi, replaceImg)
      .replace(/<(?:Picture|Image)\s*(\d+)>/gi, replaceImg)
      .replace(/【(?:图片|图)\s*(\d+)】/g, replaceImg)
      .replace(/\[(?:图片|图)\s*(\d+)\]/g, replaceImg)
      .replace(/@音频\s*(\d+)/g, replaceAud)
      .replace(/@Audio\s*(\d+)/gi, replaceAud)
      .replace(/<Audio\s*(\d+)>/gi, replaceAud)
      .replace(/【音频\s*(\d+)】/g, replaceAud)
      .replace(/\[音频\s*(\d+)\]/g, replaceAud)
      .replace(/@视频\s*(\d+)/g, replaceVid)
      .replace(/@Video\s*(\d+)/gi, replaceVid)
      .replace(/<Video\s*(\d+)>/gi, replaceVid)
      .replace(/【视频\s*(\d+)】/g, replaceVid)
      .replace(/\[视频\s*(\d+)\]/g, replaceVid);
    return text;
  }

  const meta = {
    PLATFORM_ID,
    GROUP_NAME,
    WEB_URL,
    CONCURRENCY_OPTIONS,
    COPIES_OPTIONS,
    ASPECT_LIST,
    RESOLUTIONS,
    DEFAULT_MODEL,
    MODELS,
    getModelSpec,
    normalizeModel,
    normalizeAspect,
    normalizeResolution,
    clampDuration,
    parseDurationStrict,
    clampCopies,
    clampConcurrency,
    normalizePromptMentions
  };

  root.BAMDreaminaMeta = meta;

  const reg = root.BAMPlatforms = root.BAMPlatforms || {};
  reg.dreamina = {
    id: PLATFORM_ID,
    name: GROUP_NAME,
    ready: true,
    fields: [],
    fixed: {},
    cost: () => 0,
    meta
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
