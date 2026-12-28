/* Google Vids (https://docs.google.com/videos)：任务页与后台调度共用的平台元数据。
 * 2026-12 实测锁死规格：
 * - 分辨率固定 720p（前端隐藏分辨率选择器，后台强制归一为 720p）
 * - 生成数量固定 1 条（x1，前端隐藏数量选择器，后台强制归一为 1）
 * - 模型固定内置 Omni（前端隐藏模型选择器）
 * - 画面比例支持 16:9 横屏 与 9:16 竖屏
 * - 视频时长支持 3~15 秒全部 13 档（文生 / 图生均开放 3~15 秒，不对图生设 10 秒上限）
 * - 额度：实测按秒计费，默认每月 250 秒（MONTHLY_SECONDS = 250，limitMode = 'seconds'，以 Google quotaSummary RPC 实时返回为准），剩余不足 3 秒视为配额耗尽；保留 MONTHLY_CLIPS = 6 兼容字段。 */
(root => {
  'use strict';
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => `${a + i}秒`);
  const MAX_REFS = 7; // Create 模式素材参考图上限
  const MONTHLY_CLIPS = 6; // 历史兼容字段（旧版按条统计）
  const MONTHLY_SECONDS = 250; // Google Vids 实测月度 AI 视频配额默认 250 秒（按服务端实时返回动态同步）
  const MIN_DURATION = 3;
  const MAX_DURATION = 15;
  const LOCKED_RESOLUTION = '720p';
  const LOCKED_COUNT = 1;
  const LOCKED_MODEL = 'Omni 1.2 Flash';
  const DURATIONS = range(MIN_DURATION, MAX_DURATION);

  function resolveModel(raw, { strict = false } = {}) {
    const s = String(raw ?? '').trim();
    if (!s) return strict ? null : LOCKED_MODEL;
    const k = s.toLowerCase().replace(/[\s_-]+/g, '');
    if (/^omni(1\.1|1\.2|2\.1)?(flash)?$/.test(k) || k === '1.1' || k === '1.2' || k === '2.1' || k === 'omni') {
      return LOCKED_MODEL;
    }
    return strict ? null : LOCKED_MODEL;
  }

  const parseSec = v => {
    const n = parseInt(String(v ?? '').replace(/[^\d]/g, ''), 10);
    return Number.isFinite(n) && n > 0 ? Math.max(MIN_DURATION, Math.min(MAX_DURATION, n)) : 8;
  };

  // 模式归一：2~7 张图必须走「创建（素材/构成要素）」模式；单图默认图生（添加动画），无图走文生（创建）。
  function resolveMode(raw, imageCount) {
    const n = Number(imageCount) || 0;
    if (n >= 2) return 'create';
    const s = String(raw ?? '').trim().toLowerCase();
    if (/添加动画|图生|animate|image/.test(s)) return 'animate';
    if (/文生|创建|create|text/.test(s)) return 'create';
    return n === 1 ? 'animate' : 'create';
  }
  const modeLabel = m => m === 'animate' ? '图生视频' : m === 'create' ? '文生视频' : '自动';

  // 每号默认按秒计费（默认 250 秒/月，检测时自动同步服务端真实上限与剩余秒数）；保留 limitClips 兼容旧测试/UI
  function defaultLimit() {
    return { limitClips: MONTHLY_CLIPS, limitSeconds: MONTHLY_SECONDS, limitMode: 'seconds' };
  }
  const monthKey = (now = Date.now()) => {
    const d = new Date(now);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  };

  const vids = {
    id: 'vids',
    name: 'Vids',
    ready: true,
    creditsHelp: '勾选参与轮询的账号（与 Flow 共用 Google 容器和登录态，勾选互不影响）。Google Vids 实时配额按秒计费（默认约 250 秒/月，剩余不足 3 秒自动标记配额耗尽并切号），支持 ~1 秒纯接口极速批量检测。固定 720p、单次生成 1 条、内置 Omni 模型。',
    hosts: ['https://docs.google.com/*'],
    maxReferenceImages: MAX_REFS,
    MONTHLY_CLIPS,
    MONTHLY_SECONDS,
    MIN_DURATION,
    MAX_DURATION,
    LOCKED_RESOLUTION,
    LOCKED_COUNT,
    LOCKED_MODEL,
    durations: DURATIONS,
    resolveModel,
    resolveMode,
    modeLabel,
    parseSec,
    defaultLimit,
    monthKey,
    fields: [
      { key: 'mode', label: '生成方式', type: 'select', options: ['auto', 'create', 'animate'], labels: { auto: '自动', create: '文生视频', animate: '图生视频' }, default: 'auto' },
      { key: 'aspect', label: '画面比例', type: 'select', options: ['9:16', '16:9'], labels: { '9:16': '9:16 竖屏', '16:9': '16:9 横屏' }, default: '9:16', perSegment: true },
      { key: 'duration', label: '视频时长', type: 'select', options: DURATIONS, default: '8秒', perSegment: true }
    ],
    // 严格锁死：model 固定内置 Omni，resolution 固定 720p，count 固定 1，duration 在文生/图生模式均开放 3~15 秒。
    normalize(s) {
      const out = { ...(s || {}) };
      out.model = LOCKED_MODEL;
      out.mode = resolveMode(out.mode, out.imageCount);
      out.aspect = out.aspect === '16:9' ? '16:9' : '9:16';
      out.resolution = LOCKED_RESOLUTION;
      out.count = LOCKED_COUNT;
      out.duration = `${parseSec(out.duration)}秒`;
      return out;
    },
    validateParams({ prompt, mode, imageCount } = {}) {
      const n = Number(imageCount) || 0;
      if (!String(prompt ?? '').trim()) return { ok: false, error: '提示词必填（Vids 文生/图生都要写提示词）' };
      const m = resolveMode(mode, n);
      if (m === 'animate' && n < 1) return { ok: false, error: '图生视频必须有图（请加图片，或把生成方式改成文生视频/自动）' };
      if (n > MAX_REFS) return { ok: false, error: `参考图最多 ${MAX_REFS} 张（当前 ${n} 张），请删减` };
      return { ok: true, mode: m };
    },
    submitModes: [{ id: 'manual', label: 'modeManual' }, { id: 'table', label: 'modeTable' }],
    fixed: {
      model: LOCKED_MODEL,
      resolution: LOCKED_RESOLUTION,
      count: LOCKED_COUNT
    },
    cost(s) {
      return parseSec(s?.duration ?? s?.durationSec); // 按秒计费（3~15 秒）
    }
  };
  const reg = root.BAMPlatforms = root.BAMPlatforms || {};
  reg.vids = vids;
})(typeof window !== 'undefined' ? window : globalThis);
