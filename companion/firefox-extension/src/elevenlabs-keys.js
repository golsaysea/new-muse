/* ElevenLabs API Key Pool + Multilingual STS v2 Engine (Zero-Leak, Per-Key Concurrency=1)
 * Supports:
 * - Multi-key pool stored in browser.storage.local (import from healthy_keys.json or plain text)
 * - Real-time quota (/v1/user/subscription) + custom generated voice discovery (/v1/voices)
 * - Speech-to-Speech v2 (eleven_multilingual_sts_v2) with verified golden emotion parameters
 * - Automatic routing of custom Voice Design v3 voices to their owning Key
 */
(root => {
  'use strict';

  const STORE = 'bamElevenLabsKeys_v1';
  const ZW_RE = /[\u200B-\u200D\uFEFF\u2060]/g;
  const API_BASE = 'https://api.elevenlabs.io/v1';
  const SERVER_COOLDOWN_MS = 30 * 1000;
  const NETWORK_COOLDOWN_MS = 60 * 1000;
  const RATE_LIMIT_COOLDOWN_MS = 60 * 1000;

  function hasValidAudioHeader(u8) {
    if (!u8 || u8.byteLength < 4) return false;
    const b0 = u8[0], b1 = u8[1], b2 = u8[2], b3 = u8[3];
    // MP3 ID3 tag
    if (b0 === 0x49 && b1 === 0x44 && b2 === 0x33) return true;
    // MP3 frame sync (11 bits set)
    if (b0 === 0xff && (b1 & 0xe0) === 0xe0) return true;
    // RIFF / WAV
    if (b0 === 0x52 && b1 === 0x49 && b2 === 0x46 && b3 === 0x46) return true;
    // OGG
    if (b0 === 0x4f && b1 === 0x67 && b2 === 0x67 && b3 === 0x53) return true;
    // FLAC
    if (b0 === 0x66 && b1 === 0x4c && b2 === 0x61 && b3 === 0x43) return true;
    // WebM / EBML
    if (b0 === 0x1a && b1 === 0x45 && b2 === 0xdf && b3 === 0xa3) return true;
    // MP4 / M4A ftyp box
    if (u8.byteLength >= 8 && u8[4] === 0x66 && u8[5] === 0x74 && u8[6] === 0x79 && u8[7] === 0x70) return true;
    return false;
  }

  function assertValidAudioBytes(bytes, opts = {}) {
    const u8 = bytes instanceof Uint8Array
      ? bytes
      : (ArrayBuffer.isView(bytes) ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : (bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : null));
    if (!u8 || u8.byteLength === 0) {
      throw Object.assign(Error('ElevenLabs 返回空音频 (0 B)'), { code: 'invalid_audio', retryable: false });
    }
    const fmt = String(opts.outputFormat || '').trim().toLowerCase();
    if (!/^(pcm_|ulaw_|alaw_)/.test(fmt) && !hasValidAudioHeader(u8)) {
      throw Object.assign(Error('ElevenLabs 返回无效音频文件头'), { code: 'invalid_audio', retryable: false });
    }
    return u8;
  }

  const STS_DEFAULTS = Object.freeze({
    model_id: 'eleven_multilingual_sts_v2',
    remove_background_noise: true,
    seed: 1001,
    voice_settings: Object.freeze({
      stability: 0.25,
      similarity_boost: 0.68,
      style: 0.0,
      use_speaker_boost: true
    }),
    ffmpeg_eq: 'equalizer=f=3500:t=q:w=1.2:g=-2.5,equalizer=f=220:t=q:w=1.0:g=2.0,loudnorm=I=-14.0:TP=-1.5:LRA=9'
  });

  // Verified official Premade voices (100% available across all free ElevenLabs Keys for STS v2)
  const PREMADE_VOICES = Object.freeze([
    { voice_id: 'nPczCjzI2devNBz1zQrb', name: 'Brian', role: '神圣洪亮大天使', category: 'premade', aliases: ['brian', '大天使', '神圣洪亮大天使'] },
    { voice_id: 'JBFqnCBsd6RMkjVDRZzb', name: 'George', role: '圣洁史诗大天使 / 先知', category: 'premade', aliases: ['george', '圣洁史诗大天使', '史诗大天使'] },
    { voice_id: 'IKne3meq5aSn9XLyUdCD', name: 'Charlie', role: '年轻坚定男天使', category: 'premade', aliases: ['charlie', '年轻坚定男天使'] },
    { voice_id: 'TX3LPaxmHKxFdv7VOQHJ', name: 'Liam', role: '清澈年轻天使', category: 'premade', aliases: ['liam', '清澈年轻天使'] },
    { voice_id: 'bIHbv24MWmeRgasZH58o', name: 'Will', role: '温润慈悲年轻天使', category: 'premade', aliases: ['will', '温润慈悲年轻天使'] },
    { voice_id: 'pNInz6obpgDQGcFmaJgB', name: 'Adam', role: '灾难威严审判 / 战士', category: 'premade', aliases: ['adam', '灾难威严审判', '战士'] },
    { voice_id: 'SOYHLrjzK2X1ezoPC6cr', name: 'Harry', role: '威严战士', category: 'premade', aliases: ['harry', '威严战士'] },
    { voice_id: 'pFZP5JQG7iQjIQuC4Bku', name: 'Lily', role: '圣母玛利亚（哀恸/慈悲）', category: 'premade', aliases: ['lily', '圣母', '圣母玛利亚'] },
    { voice_id: 'EXAVITQu4vr4xnSDxMaL', name: 'Sarah', role: '圣母玛利亚（温柔）', category: 'premade', aliases: ['sarah', '温柔圣母'] },
    { voice_id: 'pqHfZKP75CvOlQylNhV4', name: 'Bill', role: '先知 / 摩西 / 老神父', category: 'premade', aliases: ['bill', '先知', '摩西', '老神父'] }
  ]);

  const MODEL_META = Object.freeze({
    eleven_v3: Object.freeze({ costMultiplier: 1.0, maxChars: 5000, canUseStyle: false, canUseSpeakerBoost: false, supportsAudioTags: true, supportsSts: false }),
    eleven_v4: Object.freeze({ costMultiplier: 1.0, maxChars: 100000, canUseStyle: false, canUseSpeakerBoost: false, supportsAudioTags: true, supportsSts: false }),
    eleven_v4_turbo: Object.freeze({ costMultiplier: 0.5, maxChars: 100000, canUseStyle: false, canUseSpeakerBoost: false, supportsAudioTags: true, supportsSts: false }),
    eleven_multilingual_v2: Object.freeze({ costMultiplier: 1.0, maxChars: 10000, canUseStyle: true, canUseSpeakerBoost: true, supportsAudioTags: false, supportsSts: false }),
    eleven_flash_v2_5: Object.freeze({ costMultiplier: 0.5, maxChars: 40000, canUseStyle: false, canUseSpeakerBoost: false, supportsAudioTags: false, supportsSts: false }),
    eleven_turbo_v2_5: Object.freeze({ costMultiplier: 0.5, maxChars: 40000, canUseStyle: false, canUseSpeakerBoost: false, supportsAudioTags: false, supportsSts: false }),
    eleven_multilingual_sts_v2: Object.freeze({ costMultiplier: 1.0, maxChars: 10000, canUseStyle: true, canUseSpeakerBoost: true, supportsAudioTags: false, supportsSts: true }),
    eleven_voice_changer_v2: Object.freeze({ costMultiplier: 1.0, maxChars: 10000, canUseStyle: false, canUseSpeakerBoost: false, supportsAudioTags: false, supportsSts: true })
  });

  const TTS_MODELS = Object.freeze([
    { id: 'eleven_v3', name: 'Eleven v3 (文字转音频默认)', costMultiplier: 1.0, maxChars: 5000 },
    { id: 'eleven_v4', name: 'Eleven v4 (129语种/支持越语高棉语)', costMultiplier: 1.0, maxChars: 100000 },
    { id: 'eleven_v4_turbo', name: 'Eleven v4 Turbo (0.5x 极速省额度)', costMultiplier: 0.5, maxChars: 100000 },
    { id: 'eleven_multilingual_v2', name: 'Multilingual v2 (多语种稳定)', costMultiplier: 1.0, maxChars: 10000 },
    { id: 'eleven_flash_v2_5', name: 'Flash v2.5 (0.5x 极速低消耗)', costMultiplier: 0.5, maxChars: 40000 },
    { id: 'eleven_turbo_v2_5', name: 'Turbo v2.5 (0.5x 均衡低延迟)', costMultiplier: 0.5, maxChars: 40000 }
  ]);
  const STS_MODELS = Object.freeze([
    { id: 'eleven_multilingual_sts_v2', name: 'Multilingual STS v2 (音频转音频默认)', costMultiplier: 1.0, maxChars: 10000 },
    { id: 'eleven_voice_changer_v2', name: 'Voice Changer v2 (实时变声)', costMultiplier: 1.0, maxChars: 10000 }
  ]);

  function resolveModelId(raw, mode = 'tts') {
    const s = String(raw || '').trim();
    const k = s.toLowerCase();
    if (mode === 'sts') {
      if (!s || k === 'v2' || k === 'sts_v2' || k === '2') return 'eleven_multilingual_sts_v2';
      if (['vc_v2', 'changer_v2', 'voice_changer_v2'].includes(k)) return 'eleven_voice_changer_v2';
      if (k === 'v4' || k === 'v4_turbo' || k === 'v4turbo' || k === 'v3' || k === '3' || k.startsWith('eleven_v4') || k === 'eleven_v3') {
        throw Error(`模型 ${s} 仅支持文字转语音（TTS），音频转音频（STS）请使用 eleven_multilingual_sts_v2 或 eleven_voice_changer_v2`);
      }
      return s;
    }
    if (!s || k === 'v3' || k === '3') return 'eleven_v3';
    if (k === 'v4' || k === '4') return 'eleven_v4';
    if (['v4_turbo', 'v4turbo', 'turbo_v4'].includes(k)) return 'eleven_v4_turbo';
    if (k === 'v2' || k === 'multilingual_v2' || k === '2') return 'eleven_multilingual_v2';
    if (k === 'flash') return 'eleven_flash_v2_5';
    if (k === 'turbo') return 'eleven_turbo_v2_5';
    return s;
  }

  /**
   * 扫描字符数组中的成对音频情绪标签 [tag]（内容长度 1..48、不含换行与嵌套 `[`），
   * 返回布尔掩码数组，将标签区间及紧随其后的单个空白字符标为 true（跳过）。
   * 未闭合的 `[` 绝不跳过后续正文。
   */
  function stripAudioTagMask(chars) {
    const n = Array.isArray(chars) ? chars.length : 0;
    const skip = new Array(n).fill(false);
    let i = 0;
    while (i < n) {
      if (String(chars[i] ?? '') === '[') {
        let closeIdx = -1;
        const maxJ = Math.min(n - 1, i + 49);
        for (let j = i + 1; j <= maxJ; j++) {
          const ch = String(chars[j] ?? '');
          if (ch === '\n' || ch === '\r' || ch === '[') break;
          if (ch === ']') {
            if (j > i + 1) closeIdx = j;
            break;
          }
        }
        if (closeIdx > i + 1) {
          for (let k = i; k <= closeIdx; k++) skip[k] = true;
          if (closeIdx + 1 < n && /^\s$/.test(String(chars[closeIdx + 1] ?? ''))) {
            skip[closeIdx + 1] = true;
            i = closeIdx + 2;
          } else {
            i = closeIdx + 1;
          }
          continue;
        }
      }
      i++;
    }
    return skip;
  }

  function msToSrtTime(ms) {
    const clamped = Math.max(0, Math.round(Number(ms) || 0));
    const h = Math.floor(clamped / 3600000);
    const m = Math.floor((clamped % 3600000) / 60000);
    const s = Math.floor((clamped % 60000) / 1000);
    const rem = clamped % 1000;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(rem).padStart(3, '0')}`;
  }

  function isMostlyCjk(text) {
    const s = String(text || '');
    const cjk = (s.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
    return cjk > 0 && cjk >= s.replace(/\s+/g, '').length * 0.35;
  }

  /**
   * 从 ElevenLabs 字符级 alignment 提取逐词时间戳数组（支持拉丁/越语空格分词及 CJK 逐字）。
   */
  function alignmentToWords(alignment, opts = {}) {
    const chars = Array.isArray(alignment?.characters) ? alignment.characters : [];
    const starts = Array.isArray(alignment?.character_start_times_seconds) ? alignment.character_start_times_seconds : [];
    const ends = Array.isArray(alignment?.character_end_times_seconds) ? alignment.character_end_times_seconds : [];
    const n = Math.min(chars.length, starts.length, ends.length);
    const stripTags = opts.stripAudioTags !== false;
    const skipMask = stripTags ? stripAudioTagMask(chars.slice(0, n)) : null;
    const words = [];
    let cur = '';
    let wStart = null;
    let wEnd = null;
    const pushCur = () => {
      const w = cur.trim();
      if (w && wStart != null) {
        const sMs = Math.round(wStart * 1000);
        const eMs = Math.max(sMs + 40, Math.round((wEnd ?? wStart) * 1000));
        words.push({ word: w, start: Number((sMs / 1000).toFixed(3)), end: Number((eMs / 1000).toFixed(3)), startMs: sMs, endMs: eMs });
      }
      cur = ''; wStart = null; wEnd = null;
    };
    for (let i = 0; i < n; i++) {
      if (skipMask && skipMask[i]) {
        pushCur();
        continue;
      }
      const ch = String(chars[i] ?? '');
      const st = Number(starts[i]) || 0;
      const en = Number(ends[i]) || st;
      if (/^\s$/.test(ch)) {
        pushCur();
        continue;
      }
      if (/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(ch)) {
        pushCur();
        const sMs = Math.round(st * 1000);
        const eMs = Math.max(sMs + 40, Math.round(en * 1000));
        words.push({ word: ch, start: Number((sMs / 1000).toFixed(3)), end: Number((eMs / 1000).toFixed(3)), startMs: sMs, endMs: eMs });
        continue;
      }
      if (wStart == null) wStart = st;
      cur += ch;
      wEnd = en;
    }
    pushCur();
    return words;
  }

  /**
   * 将 ElevenLabs /with-timestamps 返回的字符级 alignment 转为标准 UTF-8 SRT 字幕。
   * 支持 subtitleMode:
   * - 'word'（默认）：逐词时间码 SRT（越语/拉丁语每词一条、中文每字一条，毫秒级精度，适配竖屏/动效/VideoKit）
   * - 'char'：逐字/字符级时间码 SRT（每字符一条）
   * - 'sentence'：短行智能断句 SRT（默认竖屏短行 maxChars=18/中文10）
   */
  function alignmentToSrt(alignment, opts = {}) {
    const chars = Array.isArray(alignment?.characters) ? alignment.characters : [];
    const starts = Array.isArray(alignment?.character_start_times_seconds) ? alignment.character_start_times_seconds : [];
    const ends = Array.isArray(alignment?.character_end_times_seconds) ? alignment.character_end_times_seconds : [];
    const n = Math.min(chars.length, starts.length, ends.length);
    if (!n) return { srt: '', cues: [], words: [], durationSec: 0 };

    const stripTags = opts.stripAudioTags !== false;
    const skipMask = stripTags ? stripAudioTagMask(chars.slice(0, n)) : null;
    const words = alignmentToWords(alignment, { stripAudioTags: stripTags });
    const mode = String(opts.subtitleMode || 'word').toLowerCase();
    const seamless = Boolean(opts.seamless);
    const cues = [];

    if (mode === 'char' || mode === 'character') {
      for (let i = 0; i < n; i++) {
        if (skipMask && skipMask[i]) continue;
        const ch = String(chars[i] ?? '');
        if (!ch.trim()) continue;
        const startMs = Math.round((Number(starts[i]) || 0) * 1000);
        const endMs = Math.max(startMs + 40, Math.round((Number(ends[i]) || Number(starts[i]) || 0) * 1000));
        cues.push({ index: cues.length + 1, startMs, endMs, text: ch });
      }
    } else if (mode === 'word') {
      for (const w of words) {
        cues.push({ index: cues.length + 1, startMs: w.startMs, endMs: w.endMs, text: w.word });
      }
    } else {
      const fullText = skipMask ? chars.slice(0, n).filter((_, idx) => !skipMask[idx]).join('') : chars.slice(0, n).join('');
      const cjk = isMostlyCjk(fullText);
      const maxChars = Math.max(6, Number(opts.maxCharsPerCue) || (cjk ? 10 : 18));
      const maxDur = Math.max(1.2, Number(opts.maxDurationSec) || 3.5);
      const strongBreak = /[.!?。！？;；\n]/;
      const softBreak = /[,，、:：\-\u2014]/;

      let buf = [];
      const flush = (items) => {
        let a = 0, b = items.length - 1;
        while (a <= b && /^\s$/.test(items[a].ch)) a++;
        while (b >= a && /^\s$/.test(items[b].ch)) b--;
        if (a > b) return;
        const text = items.slice(a, b + 1).map(x => x.ch).join('').replace(/\s+/g, ' ').trim();
        if (!text) return;
        const startMs = Math.round(items[a].start * 1000);
        const endMs = Math.max(startMs + 120, Math.round(items[b].end * 1000));
        cues.push({ index: cues.length + 1, startMs, endMs, text });
      };

      for (let i = 0; i < n; i++) {
        if (skipMask && skipMask[i]) continue;
        const ch = String(chars[i] ?? '');
        const st = Number(starts[i]) || 0;
        const en = Number(ends[i]) || st;
        if (ch === '\r') continue;
        if (ch === '\n') {
          flush(buf);
          buf = [];
          continue;
        }
        buf.push({ ch, start: st, end: en });
        const curText = buf.map(x => x.ch).join('').trim();
        const curDur = buf.length ? (en - buf[0].start) : 0;

        if (strongBreak.test(ch) && curText.length >= 2) {
          flush(buf);
          buf = [];
          continue;
        }
        if (curText.length >= maxChars || curDur >= maxDur) {
          let splitAt = -1;
          for (let k = buf.length - 1; k >= Math.floor(buf.length * 0.45); k--) {
            if (softBreak.test(buf[k].ch)) { splitAt = k + 1; break; }
          }
          if (splitAt < 0 && !cjk) {
            for (let k = buf.length - 1; k >= Math.floor(buf.length * 0.45); k--) {
              if (buf[k].ch === ' ') { splitAt = k + 1; break; }
            }
          }
          if (splitAt > 0 && splitAt < buf.length) {
            flush(buf.slice(0, splitAt));
            buf = buf.slice(splitAt);
          } else {
            flush(buf);
            buf = [];
          }
        }
      }
      if (buf.length) flush(buf);
    }

    if (seamless && cues.length > 1) {
      for (let i = 0; i < cues.length - 1; i++) {
        const gap = cues[i + 1].startMs - cues[i].endMs;
        if (gap > 0 && gap <= 500) cues[i].endMs = cues[i + 1].startMs;
      }
    }

    const srt = cues.map((c, idx) => `${idx + 1}\n${msToSrtTime(c.startMs)} --> ${msToSrtTime(c.endMs)}\n${c.text}`).join('\n\n') + (cues.length ? '\n' : '');
    const durationSec = cues.length ? Number((cues[cues.length - 1].endMs / 1000).toFixed(3)) : Number((Number(ends[n - 1]) || 0).toFixed(3));
    return { srt, cues, words, durationSec };
  }

  function classifyApiError(status, errText) {
    const s = String(errText || '');
    if (/quota_exceeded|character_limit|insufficient_credits/i.test(s)) {
      return { category: 'quota', retryable: true, exhausted: true, message: '额度已耗尽' };
    }
    if (status === 401 || status === 403 || /invalid_api_key|detected_unusual_activity|unauthorized/i.test(s)) {
      return { category: 'auth', retryable: true, autoDisable: true, message: `鉴权/风控失效（HTTP ${status}）` };
    }
    if (status === 402 || /paid_plan|payment_required/i.test(s)) {
      return { category: 'paid_required', retryable: false, message: '该音色或模型需要付费账号权限（HTTP 402）' };
    }
    if (status === 429 || /too_many_concurrent|rate_limit/i.test(s)) {
      return { category: 'rate_limit', retryable: true, cooldownMs: RATE_LIMIT_COOLDOWN_MS, message: '触发 429 限流，冷却 1 分钟' };
    }
    if (/voice_not_found|voice_does_not_exist/i.test(s)) {
      return { category: 'voice_error', retryable: false, message: '目标音色不存在或未添加到该账号' };
    }
    if (status >= 500 || status === 408 || status === 0) {
      return { category: 'server', retryable: true, cooldownMs: SERVER_COOLDOWN_MS, message: `服务端临时异常（HTTP ${status}），短期冷却` };
    }
    return { category: 'other', retryable: false, message: `请求失败（HTTP ${status}）：${s.slice(0, 160)}` };
  }

  function sanitizeFilenamePart(text, fallback = 'audio') {
    const cleaned = String(text || '')
      .replace(/\[[^\]]+\]/g, '')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
      .replace(/\s+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 42);
    return cleaned || fallback;
  }

  function defaultBatchFolder(now = new Date()) {
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    return `ElevenLabs配音/${y}-${m}-${d}_${hh}${mm}`;
  }

  const maskKey = k => {
    const s = String(k || '').trim();
    if (!s) return '';
    return s.length > 14 ? `${s.slice(0, 7)}...${s.slice(-4)}` : '***';
  };

  const uid = () => 'el_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);

  function parseKeys(input) {
    const out = [];
    const seen = new Set();
    const pushOne = (key, meta = {}) => {
      const k = String(key || '').replace(ZW_RE, '').trim();
      if (!k || k.length < 16 || !/^(sk_|[A-Za-z0-9_-]{24,})/.test(k)) return;
      if (seen.has(k)) return;
      seen.add(k);
      out.push({
        key: k,
        label: String(meta.label || meta.name || meta.mask || maskKey(k)).replace(ZW_RE, '').trim(),
        tier: meta.tier ? String(meta.tier) : '',
        rem: Number.isFinite(Number(meta.rem)) ? Number(meta.rem) : null,
        limit: Number.isFinite(Number(meta.limit)) ? Number(meta.limit) : null,
        ivc: !!meta.ivc
      });
    };

    if (Array.isArray(input)) {
      for (const item of input) {
        if (typeof item === 'string') pushOne(item);
        else if (item && typeof item === 'object') pushOne(item.key || item.apiKey || item.api_key, item);
      }
      return out;
    }

    const raw = String(input || '').replace(ZW_RE, '').trim();
    if (!raw) return out;
    if (raw.startsWith('[') || raw.startsWith('{')) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parseKeys(parsed);
        if (parsed && Array.isArray(parsed.keys)) return parseKeys(parsed.keys);
        if (parsed && typeof parsed === 'object') {
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === 'string') pushOne(v, { label: k });
            else if (v && typeof v === 'object') pushOne(v.key || v.apiKey || v.api_key, { ...v, label: v.label || v.name || k });
          }
          return out;
        }
      } catch (_) {}
    }

    for (const line of raw.split(/\r?\n/)) {
      const s = line.trim();
      if (!s || s.startsWith('#')) continue;
      const m = s.match(/(sk_[A-Za-z0-9_-]{16,})/);
      if (m) {
        const label = s.replace(m[1], '').replace(/[:：,\t|]+/g, ' ').trim();
        pushOne(m[1], { label: label || maskKey(m[1]) });
      } else {
        const parts = s.split(/[\s,:\t]+/).filter(Boolean);
        const cand = parts.find(p => p.length >= 24 && /^[A-Za-z0-9_-]+$/.test(p));
        if (cand) {
          const label = parts.filter(p => p !== cand).join(' ').trim();
          pushOne(cand, { label: label || maskKey(cand) });
        }
      }
    }
    return out;
  }

  function createElevenLabs(api, deps = {}) {
    const fetchFn = deps.fetch || globalThis.fetch.bind(globalThis);
    const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
    let data = { keys: {} };
    const inFlight = new Set();
    let rrCursor = 0;
    let cooldownTimer = null;
    let vaultHooks = { isConfigured: () => false, isUnlocked: () => false, onMutate: null };
    const V = root.BAMVault || { ready: Promise.resolve(), enc: async v => v || '', dec: async v => v || '', isSealed: () => false, onRekey() {}, isLocked: () => false };
    const vaultKeyMap = new Map();
    V.onRekey(async t => {
      await loaded;
      for (const r of Object.values(data.keys || {})) {
        if (r && r.key) r.key = await t(r.key);
      }
      await save();
    });
    const canReadKeyRecord = (id, r) => vaultKeyMap.has(id) || (!!r?.key && !V.isLocked());
    const isKeyLocked = (id, r) => !canReadKeyRecord(id, r) && (V.isLocked() || Boolean(r?.inVault) || (vaultHooks.isConfigured() && !vaultHooks.isUnlocked()));
    const readKey = async (id, r) => {
      if (vaultKeyMap.has(id)) return vaultKeyMap.get(id);
      await V.ready;
      if (r?.key && !V.isLocked()) {
        const plain = await V.dec(r.key);
        if (plain) {
          vaultKeyMap.set(id, plain);
          return plain;
        }
      }
      if (V.isLocked()) throw Error('已锁定：请先在控制台输入主密码');
      if (r?.inVault) {
        if (!vaultHooks.isUnlocked()) throw Error('密码库已锁定且该 ElevenLabs Key 尚未同步到本地缓存：请先在控制台解锁密码库一次完成同步');
        throw Error('密码库中未找到对应的 ElevenLabs API Key');
      }
      return V.dec(r?.key);
    };

    function setKeyCooldown(rec, durationMs, noteText) {
      const until = now() + Math.max(1000, Number(durationMs) || SERVER_COOLDOWN_MS);
      rec.state = 'cooldown';
      rec.retryAt = until;
      rec.cooldownUntil = until;
      if (noteText) rec.note = noteText;
      scheduleCooldownRecovery();
    }

    function recoverExpiredCooldowns(persist = false) {
      const t = now();
      let changed = false;
      for (const r of Object.values(data.keys || {})) {
        if (!r || r.state !== 'cooldown') continue;
        const until = Math.max(Number(r.cooldownUntil || 0), Number(r.retryAt || 0));
        if (!until || until <= t) {
          r.state = (r.rem != null && Number(r.rem) <= 0)
            ? 'exhausted'
            : ((r.checkedAt > 0 || r.rem != null) ? 'ok' : 'unchecked');
          r.retryAt = 0;
          r.cooldownUntil = 0;
          if (/冷却|限流|临时异常|网络异常|超时/.test(String(r.note || ''))) r.note = '';
          changed = true;
        }
      }
      if (changed && persist) {
        void save();
        notify();
      }
      return changed;
    }

    function scheduleCooldownRecovery() {
      if (cooldownTimer) {
        clearTimeout(cooldownTimer);
        cooldownTimer = null;
      }
      const t = now();
      let earliest = 0;
      for (const r of Object.values(data.keys || {})) {
        if (!r || r.state !== 'cooldown') continue;
        const until = Math.max(Number(r.cooldownUntil || 0), Number(r.retryAt || 0));
        if (until > t && (!earliest || until < earliest)) earliest = until;
      }
      if (earliest > t) {
        const delay = Math.max(50, Math.min(earliest - t + 20, 24 * 3600 * 1000));
        cooldownTimer = setTimeout(() => {
          cooldownTimer = null;
          recoverExpiredCooldowns(true);
          scheduleCooldownRecovery();
        }, delay);
        cooldownTimer?.unref?.();
      }
    }

    function setVaultHooks(hooks = {}) {
      vaultHooks = { ...vaultHooks, ...hooks };
    }

    async function currentVaultItems() {
      const out = [];
      for (const r of Object.values(data.keys || {})) {
        if (!r) continue;
        const raw = vaultKeyMap.get(r.id) || (r.key && !V.isLocked() ? await V.dec(r.key).catch(() => '') : '');
        if (raw) {
          out.push({
            id: r.id,
            label: r.label || maskKey(raw),
            key: raw,
            enabled: r.enabled !== false
          });
        }
      }
      return out;
    }

    async function syncVaultIfUnlocked() {
      if (vaultHooks.isConfigured() && vaultHooks.isUnlocked()) {
        await vaultHooks.onMutate?.(await currentVaultItems());
      }
    }

    async function exportLegacyKeys() {
      await loaded;
      return currentVaultItems();
    }

    async function syncFromVault(items = []) {
      await loaded;
      await V.ready;
      const byId = new Map();
      const byKey = new Map();
      for (const r of Object.values(data.keys || {})) {
        if (!r) continue;
        byId.set(r.id, r);
        const curRaw = vaultKeyMap.get(r.id) || (r.key && !V.isLocked() ? await V.dec(r.key).catch(() => '') : '');
        if (curRaw) byKey.set(curRaw, r);
      }
      const next = {};
      vaultKeyMap.clear();
      const assignedIds = [];
      const canSealLocally = !V.isLocked();
      for (const it of (items || [])) {
        const rawKey = String(it?.key || '').replace(ZW_RE, '').trim();
        if (!rawKey) continue;
        const prev = (it.id && byId.get(it.id)) || byKey.get(rawKey) || null;
        const id = prev?.id || it.id || uid();
        if (it.uuid && id !== it.id) assignedIds.push({ uuid: it.uuid, id });
        const sealedKey = canSealLocally ? await V.enc(rawKey).catch(() => '') : '';
        vaultKeyMap.set(id, rawKey);
        next[id] = {
          id,
          label: String(it.label || prev?.label || maskKey(rawKey)).replace(ZW_RE, '').trim().slice(0, 60),
          ...(sealedKey ? { key: sealedKey } : {}),
          mask: maskKey(rawKey),
          enabled: it.enabled !== false,
          inVault: !sealedKey,
          vaultSynced: true,
          state: prev?.state || 'unchecked',
          tier: prev?.tier || 'free',
          rem: prev?.rem ?? null,
          limit: prev?.limit ?? null,
          ivc: !!prev?.ivc,
          voices: Array.isArray(prev?.voices) ? prev.voices : [],
          note: prev?.note || '',
          checkedAt: prev?.checkedAt || 0,
          retryAt: prev?.retryAt || 0,
          cooldownUntil: prev?.cooldownUntil || prev?.retryAt || 0
        };
      }
      data.keys = next;
      await save();
      notify();
      return { count: Object.keys(next).length, assignedIds };
    }

    function lockVault() {
      // Clear RAM cache of inVault keys; locally sealed keys remain governed by BAMVault state
      vaultKeyMap.clear();
      notify();
    }

    const migratePlaintextKeysIfUnlocked = async () => {
      if (!root.BAMVault || V.isLocked()) return;
      await V.ready;
      if (V.isLocked()) return;
      let migrated = false;
      for (const [id, r] of Object.entries(data.keys || {})) {
        if (!r || !r.key || V.isSealed(r.key)) continue;
        const plain = String(r.key).replace(ZW_RE, '').trim();
        if (!plain) continue;
        vaultKeyMap.set(id, plain);
        r.mask = r.mask || maskKey(plain);
        const sealed = await V.enc(plain).catch(() => r.key);
        if (sealed && sealed !== r.key) {
          r.key = sealed;
          migrated = true;
        }
      }
      if (migrated) await save();
    };

    const loaded = (async () => {
      try {
        const res = await api.storage.local.get(STORE);
        if (res && res[STORE] && typeof res[STORE] === 'object') {
          data = { keys: {}, ...res[STORE] };
          data.keys = data.keys || {};
          recoverExpiredCooldowns(false);
          scheduleCooldownRecovery();
          await migratePlaintextKeysIfUnlocked();
        }
      } catch (_) {}
    })();
    if (root.BAMVault && typeof V.ready?.then === 'function') {
      V.ready.then(() => loaded.then(() => migratePlaintextKeysIfUnlocked())).catch(() => {});
    }

    const save = () => api.storage.local.set({ [STORE]: data }).catch(() => {});
    let notifyTimer = null;
    const notify = () => {
      clearTimeout(notifyTimer);
      notifyTimer = setTimeout(() => {
        notifyTimer = null;
        api.runtime?.sendMessage?.({ event: 'bam.elevenlabs.changed' }).catch(() => {});
        api.runtime?.sendMessage?.({ event: 'bam.flow.changed' }).catch(() => {});
      }, 150);
      notifyTimer?.unref?.();
    };

    const publicRecord = r => {
      const safeMask = r.mask || (V.isSealed(r.key) ? '***' : maskKey(r.key));
      return {
        id: r.id,
        label: r.label || safeMask,
        mask: safeMask,
        enabled: r.enabled !== false,
        state: r.state || 'unchecked',
        tier: r.tier || 'free',
        rem: r.rem ?? null,
        limit: r.limit ?? null,
        ivc: !!r.ivc,
        voices: Array.isArray(r.voices) ? r.voices : [],
        note: r.note || '',
        checkedAt: r.checkedAt || 0,
        retryAt: r.retryAt || 0,
        cooldownUntil: Number(r.cooldownUntil || r.retryAt || 0)
      };
    };

    function publicState() {
      const recovered = recoverExpiredCooldowns(false);
      if (recovered) void save();
      const keys = {};
      let totalRem = 0;
      let okCount = 0;
      for (const [id, r] of Object.entries(data.keys)) {
        const pub = publicRecord(r);
        keys[id] = pub;
        if (pub.enabled && pub.state === 'ok') {
          okCount++;
          if (Number(pub.rem) > 0) totalRem += Number(pub.rem);
        }
      }
      return {
        keys,
        totalKeys: Object.keys(keys).length,
        okKeys: okCount,
        totalRem,
        estimatedMinutes: Math.round((totalRem / 1000) * 10) / 10,
        premadeVoices: PREMADE_VOICES,
        stsDefaults: STS_DEFAULTS
      };
    }

    async function checkOne(id) {
      await loaded;
      await V.ready;
      const r = data.keys[id];
      if (!r || isKeyLocked(id, r)) return null;
      let rawKey = '';
      try { rawKey = await readKey(id, r); } catch (_) { return null; }
      if (!rawKey) return null;
      r.state = 'checking';
      r.note = '';
      notify();

      try {
        const subRes = await fetchFn(`${API_BASE}/user/subscription`, {
          method: 'GET',
          headers: { 'xi-api-key': rawKey, Accept: 'application/json' }
        });
        if (subRes.status === 401 || subRes.status === 403) {
          r.state = 'bad';
          r.retryAt = 0;
          r.cooldownUntil = 0;
          r.note = `Key 无效或无权限（HTTP ${subRes.status}）`;
          r.checkedAt = now();
          await save(); notify();
          return publicRecord(r);
        }
        if (subRes.status === 429) {
          setKeyCooldown(r, 5 * 60000, '触发限流（HTTP 429），稍后自动恢复');
          r.checkedAt = now();
          await save(); notify();
          return publicRecord(r);
        }
        if (subRes.status >= 500 || subRes.status === 408 || subRes.status === 0) {
          setKeyCooldown(r, SERVER_COOLDOWN_MS, `服务端临时异常（HTTP ${subRes.status}），短期冷却`);
          r.checkedAt = now();
          await save(); notify();
          return publicRecord(r);
        }
        if (!subRes.ok) {
          const errTxt = await subRes.text().catch(() => '');
          if (/invalid_api_key|unauthorized|detected_unusual_activity/i.test(errTxt)) {
            r.state = 'bad';
            r.retryAt = 0;
            r.cooldownUntil = 0;
            r.note = `Key 无效或无权限（HTTP ${subRes.status}）`;
          } else {
            setKeyCooldown(r, SERVER_COOLDOWN_MS, `检测临时失败（HTTP ${subRes.status}），稍后重试`);
          }
          r.checkedAt = now();
          await save(); notify();
          return publicRecord(r);
        }
        const sub = await subRes.json();
        const limit = Number(sub.character_limit ?? 0);
        const used = Number(sub.character_count ?? 0);
        const rem = Math.max(0, limit - used);
        r.tier = String(sub.tier || 'free');
        r.limit = limit;
        r.rem = rem;
        r.ivc = !!sub.can_use_instant_voice_cloning;
        r.state = rem > 0 ? 'ok' : 'exhausted';
        r.note = rem > 0 ? '' : '本月字符额度已用完';
        r.retryAt = 0;
        r.cooldownUntil = 0;

        // Discover custom voices (Voice Design v3 'generated' & 'cloned' voices) owned by this Key
        try {
          const vRes = await fetchFn(`${API_BASE}/voices`, {
            method: 'GET',
            headers: { 'xi-api-key': rawKey, Accept: 'application/json' }
          });
          if (vRes.ok) {
            const vj = await vRes.json();
            const list = Array.isArray(vj?.voices) ? vj.voices : [];
            r.voices = list
              .filter(v => v && v.voice_id && ['generated', 'cloned'].includes(String(v.category || '').toLowerCase()))
              .map(v => ({
                voice_id: String(v.voice_id),
                name: String(v.name || v.voice_id),
                category: String(v.category || 'generated')
              }));
          }
        } catch (_) {}

        r.checkedAt = now();
        await save(); notify();
        return publicRecord(r);
      } catch (e) {
        setKeyCooldown(r, 2 * 60000, '网络/超时异常：' + String(e && e.message || e).slice(0, 80));
        r.checkedAt = now();
        await save(); notify();
        return publicRecord(r);
      }
    }

    async function checkMany(ids) {
      await loaded;
      const targets = Array.isArray(ids) && ids.length ? ids : Object.keys(data.keys);
      const results = [];
      // Run up to 3 checks concurrently to stay polite on ElevenLabs API
      for (let i = 0; i < targets.length; i += 3) {
        const chunk = targets.slice(i, i + 3);
        const batch = await Promise.all(chunk.map(id => checkOne(id)));
        results.push(...batch.filter(Boolean));
      }
      return results;
    }

    function listVoices() {
      const custom = [];
      for (const r of Object.values(data.keys)) {
        if (r.enabled === false) continue;
        for (const v of (r.voices || [])) {
          custom.push({
            voice_id: v.voice_id,
            name: v.name,
            category: v.category || 'generated',
            ownerKeyId: r.id,
            ownerLabel: r.label || r.mask,
            ownerMask: r.mask || (V.isSealed(r.key) ? '***' : maskKey(r.key)),
            ownerRem: r.rem ?? null
          });
        }
      }
      return {
        premade: PREMADE_VOICES,
        custom,
        stsDefaults: STS_DEFAULTS
      };
    }

    function resolveVoice(voiceInput) {
      const q = String(voiceInput || 'Brian').trim();
      const ql = q.toLowerCase();
      // 1. Check custom voices owned by enabled keys first (by voice_id or exact name)
      for (const r of Object.values(data.keys)) {
        if (r.enabled === false) continue;
        for (const v of (r.voices || [])) {
          if (v.voice_id === q || String(v.name || '').toLowerCase() === ql) {
            return { voice_id: v.voice_id, name: v.name, category: v.category || 'generated', ownerKeyId: r.id };
          }
        }
      }
      // 2. Check premade presets by voice_id, name, or alias
      const pre = PREMADE_VOICES.find(v =>
        v.voice_id === q ||
        v.name.toLowerCase() === ql ||
        (v.aliases || []).some(a => a.toLowerCase() === ql)
      );
      if (pre) return { voice_id: pre.voice_id, name: pre.name, category: 'premade', ownerKeyId: null };
      // 3. Direct raw voice_id passthrough (e.g. 20-char ElevenLabs voice ID)
      if (/^[A-Za-z0-9]{16,32}$/.test(q)) {
        return { voice_id: q, name: q, category: 'custom', ownerKeyId: null };
      }
      throw Error(`未找到 ElevenLabs 音色「${q}」，可先调用 bam_list_voices 查看可用官方音色与自捏音色`);
    }

    function pickCandidateKeys(ownerKeyId, excludeIds = new Set()) {
      const recovered = recoverExpiredCooldowns(false);
      if (recovered) void save();
      const t = now();
      const all = Object.values(data.keys).filter(r => {
        if (!r || !canReadKeyRecord(r.id, r) || r.enabled === false) return false;
        if (excludeIds.has(r.id)) return false;
        if (r.state === 'bad' || r.state === 'exhausted') return false;
        const until = Math.max(Number(r.cooldownUntil || 0), Number(r.retryAt || 0));
        if (r.state === 'cooldown' && until > t) return false;
        if (r.rem != null && Number(r.rem) <= 0) return false;
        return true;
      });
      if (ownerKeyId) {
        return all.filter(r => r.id === ownerKeyId);
      }
      // Sort: non-busy first, then highest remaining characters, with gentle round-robin tiebreak
      const sorted = all.sort((a, b) => {
        const ba = inFlight.has(a.id) ? 1 : 0, bb = inFlight.has(b.id) ? 1 : 0;
        if (ba !== bb) return ba - bb;
        const ra = a.rem != null ? Number(a.rem) : 999999;
        const rb = b.rem != null ? Number(b.rem) : 999999;
        if (ra !== rb) return rb - ra;
        return 0;
      });
      if (sorted.length > 1) {
        const shift = rrCursor % sorted.length;
        rrCursor++;
        const idle = sorted.filter(r => !inFlight.has(r.id));
        if (idle.length > 1) {
          const rotated = idle.slice(shift % idle.length).concat(idle.slice(0, shift % idle.length));
          const busy = sorted.filter(r => inFlight.has(r.id));
          return [...rotated, ...busy];
        }
      }
      return sorted;
    }

    async function convertSTS({ audioBlob, audioName = 'input.wav', voice = 'Brian', model_id, modelId, model, seed = STS_DEFAULTS.seed, stability, similarity_boost, style, use_speaker_boost, remove_background_noise }) {
      await loaded;
      if (!audioBlob || !audioBlob.size) throw Error('缺少待转换的音频数据');
      const vInfo = resolveVoice(voice);
      const voiceSettings = {
        stability: Number.isFinite(Number(stability)) ? Number(stability) : STS_DEFAULTS.voice_settings.stability,
        similarity_boost: Number.isFinite(Number(similarity_boost)) ? Number(similarity_boost) : STS_DEFAULTS.voice_settings.similarity_boost,
        style: Number.isFinite(Number(style)) ? Number(style) : STS_DEFAULTS.voice_settings.style,
        use_speaker_boost: use_speaker_boost !== undefined ? !!use_speaker_boost : STS_DEFAULTS.voice_settings.use_speaker_boost
      };
      const rmBg = remove_background_noise !== undefined ? !!remove_background_noise : STS_DEFAULTS.remove_background_noise;
      const useSeed = Number.isFinite(Number(seed)) ? Math.floor(Number(seed)) : STS_DEFAULTS.seed;
      const stsModelId = resolveModelId(model_id || modelId || model || 'v2', 'sts');

      const tried = new Set();
      let lastErr = '';
      for (let attempt = 0; attempt < 5; attempt++) {
        const cands = pickCandidateKeys(vInfo.ownerKeyId, tried);
        if (!cands.length) {
          throw Error(lastErr || (vInfo.ownerKeyId
            ? `自捏音色「${vInfo.name}」所属的 ElevenLabs Key 当前不可用或额度不足`
            : '没有可用的 ElevenLabs Key（请先在账号池 → ElevenLabs 添加或导入有效 Key）'));
        }
        const rec = cands[0];
        tried.add(rec.id);

        // Enforce strict per-key concurrency = 1 to avoid HTTP 429
        while (inFlight.has(rec.id)) {
          await new Promise(r => setTimeout(r, 200));
        }
        inFlight.add(rec.id);
        try {
          const fd = new FormData();
          fd.append('audio', audioBlob, audioName);
          fd.append('model_id', stsModelId);
          fd.append('remove_background_noise', rmBg ? 'true' : 'false');
          fd.append('seed', String(useSeed));
          fd.append('voice_settings', JSON.stringify(voiceSettings));

          const rawKey = await readKey(rec.id, rec);
          let res;
          try {
            res = await fetchFn(`${API_BASE}/speech-to-speech/${encodeURIComponent(vInfo.voice_id)}`, {
              method: 'POST',
              headers: {
                'xi-api-key': rawKey,
                Accept: 'audio/mpeg'
              },
              body: fd
            });
          } catch (netErr) {
            setKeyCooldown(rec, NETWORK_COOLDOWN_MS, '网络/超时异常，短期冷却');
            await save(); notify();
            lastErr = `Key ${rec.mask} 网络/超时异常（${String(netErr?.message || netErr).slice(0, 80)}），已短期冷却`;
            continue;
          }

          if (res.ok) {
            const outBlob = await res.blob();
            if (!outBlob || !outBlob.size) throw Error('ElevenLabs 返回空音频 (0 B)');
            const ab = typeof outBlob.arrayBuffer === 'function' ? await outBlob.arrayBuffer() : null;
            if (ab) assertValidAudioBytes(new Uint8Array(ab));
            rec.retryAt = 0;
            rec.cooldownUntil = 0;
            return {
              ok: true,
              blob: outBlob,
              mime: outBlob.type || 'audio/mpeg',
              voice: vInfo,
              keyId: rec.id,
              keyMask: rec.mask || maskKey(rawKey),
              model_id: stsModelId,
              seed: useSeed,
              voice_settings: voiceSettings
            };
          }

          const errText = await res.text().catch(() => '');
          const safeErr = errText.slice(0, 180);
          if (res.status === 401 || res.status === 403) {
            rec.state = 'bad';
            rec.retryAt = 0;
            rec.cooldownUntil = 0;
            rec.note = `鉴权失败（HTTP ${res.status}）`;
            await save(); notify();
            lastErr = `Key ${rec.mask} 鉴权失败（HTTP ${res.status}）`;
            continue;
          }
          if (res.status === 402) {
            throw Error(`音色「${vInfo.name}」需要付费权限（HTTP 402，免费 Key 仅支持 21 个官方 Premade 音色及账号内自捏 Voice Design v3 音色）`);
          }
          if (res.status === 429 || /quota_exceeded|character_limit/i.test(safeErr)) {
            if (/quota_exceeded|character_limit/i.test(safeErr)) {
              rec.state = 'exhausted';
              rec.rem = 0;
              rec.retryAt = 0;
              rec.cooldownUntil = 0;
              rec.note = '额度已耗尽';
            } else {
              setKeyCooldown(rec, RATE_LIMIT_COOLDOWN_MS, '触发 429 限流，冷却 1 分钟');
            }
            await save(); notify();
            lastErr = `Key ${rec.mask} 限流或额度耗尽（HTTP ${res.status}），已自动切换`;
            continue;
          }
          if (res.status >= 500 || res.status === 408 || res.status === 0) {
            setKeyCooldown(rec, SERVER_COOLDOWN_MS, `服务端临时异常（HTTP ${res.status}），短期冷却`);
            await save(); notify();
            lastErr = `Key ${rec.mask} 服务端临时异常（HTTP ${res.status}），已短期冷却并自动切换`;
            continue;
          }
          throw Error(`ElevenLabs STS 请求失败（HTTP ${res.status}）：${safeErr}`);
        } finally {
          inFlight.delete(rec.id);
        }
      }
      throw Error(lastErr || 'ElevenLabs STS 转换失败');
    }

    async function saveBlobToDownloads(blob, relPath) {
      if (!api?.downloads?.download || !blob) return '';
      const url = URL.createObjectURL(blob);
      try {
        const dlId = await api.downloads.download({
          url,
          filename: relPath.replace(/\\/g, '/').replace(/^\/+/, ''),
          conflictAction: 'uniquify',
          saveAs: false
        });
        // 等待落盘拿到真实绝对路径（最多 8 秒）
        for (let i = 0; i < 40; i++) {
          await new Promise(r => setTimeout(r, 200));
          const list = await api.downloads.search({ id: dlId }).catch(() => []);
          const item = list && list[0];
          if (item && (item.state === 'complete' || item.state === 'interrupted')) {
            return item.filename || relPath;
          }
        }
        return relPath;
      } finally {
        const revTimer = setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 15000);
        if (revTimer && typeof revTimer.unref === 'function') revTimer.unref();
      }
    }

    function base64ToUint8(b64) {
      const bin = atob(String(b64 || ''));
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }

    function uint8ToBase64(bytes) {
      let bin = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      return btoa(bin);
    }

    /**
     * 本地 Key 池轮询 TTS + 自动生成 .srt 字幕（模仿 videokit-Y 本地配音工作流）
     * 使用 ElevenLabs 原生 /with-timestamps 接口，一次请求同时返回音频与字符时间戳，零额外识别 Key。
     */
    async function synthesizeTTS(opts = {}) {
      await loaded;
      const text = String(opts.text || '').trim();
      if (!text) throw Error('请输入需要配音的文案');
      const vInfo = resolveVoice(opts.voice || opts.voice_id || 'Brian');
      const modelId = resolveModelId(opts.model_id || opts.modelId || opts.model || 'v3', 'tts');
      const meta = MODEL_META[modelId] || { costMultiplier: 1.0, maxChars: 10000, canUseStyle: true, canUseSpeakerBoost: true, supportsAudioTags: false, supportsSts: false };
      const costMultiplier = meta.costMultiplier || 1;
      const estimatedCredits = Math.max(1, Math.ceil(text.length * costMultiplier));
      const outputFormat = String(opts.output_format || opts.outputFormat || 'mp3_44100_128').trim() || 'mp3_44100_128';
      const generateSrt = opts.generateSrt !== false;
      const seamlessSrt = Boolean(opts.seamlessSrt);
      const saveLocal = opts.saveLocal !== false;

      const stability = opts.stability != null ? Number(opts.stability) : 0.5;
      const similarityBoost = opts.similarity_boost != null ? Number(opts.similarity_boost) : 0.75;
      const voiceSettings = {
        stability: Number.isFinite(stability) ? stability : 0.5,
        similarity_boost: Number.isFinite(similarityBoost) ? similarityBoost : 0.75
      };
      if (meta.canUseStyle) {
        const style = opts.style != null ? Number(opts.style) : 0.0;
        voiceSettings.style = Number.isFinite(style) ? style : 0.0;
      }
      if (meta.canUseSpeakerBoost) {
        voiceSettings.use_speaker_boost = opts.use_speaker_boost !== false;
      }

      const rawLangCode = String(opts.language_code ?? opts.languageCode ?? '').trim();
      const languageCode = (rawLangCode && rawLangCode.toLowerCase() !== 'auto' && /^[a-z]{2,3}(?:-[a-z0-9]{2,4})?$/i.test(rawLangCode))
        ? rawLangCode
        : '';

      const tried = new Set();
      let lastErr = '';
      const maxAttempts = Math.max(1, Math.min(8, Object.keys(data.keys).length || 1));

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const cands = pickCandidateKeys(vInfo.ownerKeyId, tried);
        const rec = cands.find(r => r.rem == null || r.rem >= estimatedCredits)
          || cands.find(r => r.rem == null || r.rem >= Math.min(estimatedCredits, 50))
          || cands[0] || null;
        if (!rec) break;
        tried.add(rec.id);
        while (inFlight.has(rec.id)) {
          await new Promise(r => setTimeout(r, 150));
        }
        inFlight.add(rec.id);
        try {
          const endpoint = generateSrt
            ? `${API_BASE}/text-to-speech/${encodeURIComponent(vInfo.voice_id)}/with-timestamps?output_format=${encodeURIComponent(outputFormat)}`
            : `${API_BASE}/text-to-speech/${encodeURIComponent(vInfo.voice_id)}?output_format=${encodeURIComponent(outputFormat)}`;
          const payload = { text, model_id: modelId, voice_settings: voiceSettings };
          if (languageCode) payload.language_code = languageCode;
          if (opts.seed != null && Number.isInteger(Number(opts.seed))) payload.seed = Number(opts.seed);

          const rawKey = await readKey(rec.id, rec);
          let res;
          try {
            res = await fetchFn(endpoint, {
              method: 'POST',
              headers: {
                'xi-api-key': rawKey,
                'Content-Type': 'application/json',
                Accept: generateSrt ? 'application/json' : 'audio/mpeg'
              },
              body: JSON.stringify(payload)
            });
          } catch (netErr) {
            setKeyCooldown(rec, NETWORK_COOLDOWN_MS, '网络/超时异常，短期冷却');
            await save(); notify();
            lastErr = `Key ${rec.mask} 网络/超时异常（${String(netErr?.message || netErr).slice(0, 80)}），已短期冷却并自动切换`;
            continue;
          }

          if (res.ok) {
            let audioBytes;
            let audioBase64 = '';
            let rawAlign = null;
            let srtInfo = { srt: '', cues: [], words: [], durationSec: 0 };

            if (generateSrt) {
              const json = await res.json();
              audioBase64 = String(json?.audio_base64 || '');
              if (!audioBase64) throw Error('ElevenLabs 未返回 audio_base64 (0 B)');
              audioBytes = assertValidAudioBytes(base64ToUint8(audioBase64), { outputFormat });
              rawAlign = json?.normalized_alignment || json?.alignment || null;
              if (rawAlign) {
                srtInfo = alignmentToSrt(rawAlign, {
                  subtitleMode: opts.subtitleMode || 'word',
                  maxCharsPerCue: opts.maxCharsPerCue,
                  maxDurationSec: opts.maxDurationSec,
                  seamless: seamlessSrt,
                  stripAudioTags: opts.stripAudioTags !== false
                });
              }
            } else {
              const ab = await res.arrayBuffer();
              audioBytes = assertValidAudioBytes(new Uint8Array(ab), { outputFormat });
              audioBase64 = uint8ToBase64(audioBytes);
            }

            if (typeof rec.rem === 'number') rec.rem = Math.max(0, rec.rem - estimatedCredits);
            rec.state = (typeof rec.rem === 'number' && rec.rem <= 0) ? 'exhausted' : 'ok';
            rec.retryAt = 0;
            rec.cooldownUntil = 0;
            rec.note = '';
            await save(); notify();

            const folder = String(opts.batchFolder || defaultBatchFolder()).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
            const idxPrefix = opts.index != null ? `${String(Number(opts.index) + 1).padStart(2, '0')}-` : '';
            const baseName = `${idxPrefix}${sanitizeFilenamePart(opts.filenamePrefix || text.split(/[\n.!?。！？]/)[0])}`;
            let savedAudioPath = '';
            let savedSrtPath = '';
            let savedTimestampsPath = '';

            if (saveLocal && api?.downloads?.download) {
              const mp3Blob = new Blob([audioBytes], { type: 'audio/mpeg' });
              savedAudioPath = await saveBlobToDownloads(mp3Blob, `${folder}/${baseName}.mp3`);
              if (generateSrt && srtInfo.srt) {
                const srtBlob = new Blob([srtInfo.srt], { type: 'text/plain;charset=utf-8' });
                savedSrtPath = await saveBlobToDownloads(srtBlob, `${folder}/${baseName}.srt`);
              }
              if (generateSrt && rawAlign && opts.saveTimestampsJson !== false) {
                const tsPayload = JSON.stringify({
                  text,
                  durationSec: srtInfo.durationSec,
                  words: srtInfo.words,
                  alignment: rawAlign
                }, null, 2);
                const tsBlob = new Blob([tsPayload], { type: 'application/json;charset=utf-8' });
                savedTimestampsPath = await saveBlobToDownloads(tsBlob, `${folder}/${baseName}_timestamps.json`);
              }
            }

            return {
              ok: true,
              voice: { voice_id: vInfo.voice_id, name: vInfo.name },
              model_id: modelId,
              costMultiplier,
              estimatedCredits,
              usedKeyMask: rec.mask || maskKey(rawKey),
              usedKeyId: rec.id,
              audioBase64,
              audioBytes: audioBytes.byteLength,
              subtitleMode: String(opts.subtitleMode || 'word'),
              srt: srtInfo.srt,
              cuesCount: srtInfo.cues.length,
              words: srtInfo.words,
              alignment: rawAlign,
              durationSec: srtInfo.durationSec,
              savedAudioPath,
              savedSrtPath,
              savedTimestampsPath
            };
          }

          const errTxt = await res.text().catch(() => '');
          const safeErr = errTxt.replace(/sk_[A-Za-z0-9_-]{8,}/g, 'sk_***').slice(0, 220);
          const cls = classifyApiError(res.status, safeErr);

          if (cls.exhausted) {
            rec.state = 'exhausted';
            rec.rem = 0;
            rec.retryAt = 0;
            rec.cooldownUntil = 0;
            rec.note = cls.message;
            await save(); notify();
          } else if (cls.autoDisable) {
            rec.state = 'bad';
            rec.enabled = false;
            rec.retryAt = 0;
            rec.cooldownUntil = 0;
            rec.note = cls.message;
            await save(); notify();
          } else if (cls.cooldownMs) {
            setKeyCooldown(rec, cls.cooldownMs, cls.message);
            await save(); notify();
          }

          if (!cls.retryable) throw Error(cls.message);
          lastErr = `Key ${rec.mask} ${cls.message}，已自动切换下一把 Key`;
        } finally {
          inFlight.delete(rec.id);
        }
      }
      throw Error(lastErr || '没有可用的 ElevenLabs Key（请先在账号池导入并检测有效 Key）');
    }

    async function synthesizeTTSBatch(opts = {}) {
      const items = Array.isArray(opts.items) ? opts.items : [];
      if (!items.length) throw Error('请提供至少一条配音文案');
      const batchFolder = String(opts.batchFolder || defaultBatchFolder());
      const results = [];
      let succeeded = 0;
      let failed = 0;
      for (let i = 0; i < items.length; i++) {
        const raw = typeof items[i] === 'string' ? { text: items[i] } : (items[i] || {});
        try {
          const r = await synthesizeTTS({
            ...opts,
            ...raw,
            index: i,
            batchFolder,
            // 批量返回时不回传超大 base64 防止 IPC 膨胀，单条或显式要求时才返回
            saveLocal: raw.saveLocal ?? opts.saveLocal ?? true
          });
          succeeded++;
          results.push({
            index: i,
            ok: true,
            textPreview: String(raw.text || '').slice(0, 50),
            usedKeyMask: r.usedKeyMask,
            audioBytes: r.audioBytes,
            cuesCount: r.cuesCount,
            durationSec: r.durationSec,
            savedAudioPath: r.savedAudioPath,
            savedSrtPath: r.savedSrtPath,
            srt: r.srt,
            audioBase64: items.length === 1 ? r.audioBase64 : undefined
          });
        } catch (e) {
          failed++;
          results.push({
            index: i,
            ok: false,
            textPreview: String(raw.text || '').slice(0, 50),
            error: String(e?.message || e)
          });
        }
      }
      return { ok: failed === 0, batchFolder, total: items.length, succeeded, failed, results };
    }

    async function dispatch(msg = {}) {
      await loaded;
      const op = String(msg.op || 'state');
      if (op === 'state') return publicState();
      if (op === 'voices') return { ...listVoices(), ttsModels: TTS_MODELS, stsModels: STS_MODELS };
      if (op === 'tts') return synthesizeTTS(msg);
      if (op === 'ttsBatch') return synthesizeTTSBatch(msg);
      if (op === 'import' || op === 'add') {
        await V.ready;
        if (V.isLocked()) throw Error('已锁定：请先在控制台输入主密码');
        const parsed = parseKeys(msg.keys !== undefined ? msg.keys : msg.text);
        if (!parsed.length) throw Error('未识别到有效的 ElevenLabs API Key（sk_...）');
        const existingVals = new Set();
        for (const [eid, er] of Object.entries(data.keys)) {
          const ek = await readKey(eid, er).catch(() => '');
          if (ek) existingVals.add(ek);
        }
        const useVault = vaultHooks.isConfigured() && vaultHooks.isUnlocked();
        let added = 0, dup = 0;
        const ids = [];
        for (const item of parsed) {
          if (existingVals.has(item.key)) { dup++; continue; }
          existingVals.add(item.key);
          const id = uid();
          vaultKeyMap.set(id, item.key);
          data.keys[id] = {
            id,
            label: item.label || maskKey(item.key),
            key: await V.enc(item.key),
            inVault: false,
            vaultSynced: useVault,
            mask: maskKey(item.key),
            enabled: true,
            state: item.rem != null ? (item.rem > 0 ? 'ok' : 'exhausted') : 'unchecked',
            tier: item.tier || 'free',
            rem: item.rem,
            limit: item.limit,
            ivc: item.ivc,
            voices: [],
            note: '',
            checkedAt: 0,
            retryAt: 0,
            cooldownUntil: 0
          };
          added++;
          ids.push(id);
        }
        await save(); notify();
        if (added > 0) await syncVaultIfUnlocked();
        return { added, dup, ids, totalKeys: Object.keys(data.keys).length };
      }
      if (op === 'test' || op === 'check') {
        const ids = Array.isArray(msg.ids) ? msg.ids : (msg.id ? [msg.id] : []);
        const results = await checkMany(ids);
        return { checked: results.length, results, ...publicState() };
      }
      if (op === 'enable' || op === 'disable') {
        const ids = Array.isArray(msg.ids) ? msg.ids : (msg.id ? [msg.id] : Object.keys(data.keys));
        const val = op === 'enable';
        let changed = 0;
        for (const id of ids) {
          if (data.keys[id]) { data.keys[id].enabled = val; changed++; }
        }
        await save(); notify();
        if (changed > 0) await syncVaultIfUnlocked();
        return { changed, ...publicState() };
      }
      if (op === 'rename') {
        const r = data.keys[msg.id];
        if (!r) throw Error('Key 不存在');
        const name = String(msg.name || msg.label || '').trim();
        if (name) { r.label = name.slice(0, 60); await save(); notify(); await syncVaultIfUnlocked(); }
        return publicRecord(r);
      }
      if (op === 'remove' || op === 'delete') {
        const ids = Array.isArray(msg.ids) ? msg.ids : (msg.id ? [msg.id] : []);
        let removed = 0;
        for (const id of ids) {
          if (data.keys[id]) { delete data.keys[id]; vaultKeyMap.delete(id); removed++; }
        }
        await save(); notify();
        if (removed > 0) await syncVaultIfUnlocked();
        return { removed, ...publicState() };
      }
      if (op === 'exportForLocalRunner') {
        await V.ready;
        recoverExpiredCooldowns(false);
        // Internal local-only helper (NEVER exposed on remote channel) returning enabled keys for Python FFmpeg/STS batch runner
        const out = [];
        for (const r of Object.values(data.keys)) {
          if (!r || !canReadKeyRecord(r.id, r) || r.enabled === false || r.state === 'bad' || r.state === 'exhausted') continue;
          const rawKey = await readKey(r.id, r).catch(() => '');
          if (!rawKey) continue;
          out.push({
            id: r.id,
            label: r.label,
            mask: r.mask || maskKey(rawKey),
            key: rawKey,
            rem: r.rem,
            tier: r.tier,
            voices: r.voices || []
          });
        }
        return out;
      }
      throw Error(`未知 ElevenLabs 操作：${op}`);
    }

    function disconnect() {
      if (cooldownTimer) { clearTimeout(cooldownTimer); cooldownTimer = null; }
      if (notifyTimer) { clearTimeout(notifyTimer); notifyTimer = null; }
    }

    return {
      dispatch,
      checkOne,
      checkMany,
      listVoices,
      resolveVoice,
      convertSTS,
      synthesizeTTS,
      synthesizeTTSBatch,
      setVaultHooks,
      exportLegacyKeys,
      syncFromVault,
      lockVault,
      ready: loaded,
      connect() {},
      disconnect
    };
  }

  root.BAMElevenLabs = {
    createElevenLabs,
    parseKeys,
    maskKey,
    stripAudioTagMask,
    alignmentToSrt,
    alignmentToWords,
    msToSrtTime,
    classifyApiError,
    resolveModelId,
    assertValidAudioBytes,
    hasValidAudioHeader,
    MODEL_META,
    PREMADE_VOICES,
    TTS_MODELS,
    STS_MODELS,
    STS_DEFAULTS
  };
})(globalThis);
