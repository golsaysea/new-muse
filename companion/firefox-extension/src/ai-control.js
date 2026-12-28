/* 本地 AI 控制网关后台处理器（配合 127.0.0.1:19774 宿主桥接层，向本地 MCP Server / HTTP 脚本暴露全平台控制与 Google 网盘回传） */
(function (root) {
  'use strict';
  if (typeof require === 'function' && typeof module !== 'undefined') {
    try { require('./ai-modules/runninghub-submit.js'); } catch (_) {}
    try { require('./ai-modules/schema-docs.js'); } catch (_) {}
    try { require('./ai-modules/accounts-api.js'); } catch (_) {}
    try { require('./ai-modules/flow-nb-submit.js'); } catch (_) {}
    try { require('./ai-modules/colab-dola-submit.js'); } catch (_) {}
    try { require('./ai-modules/higgsfield-submit.js'); } catch (_) {}
    try { require('./ai-modules/dreamina-submit.js'); } catch (_) {}
    try { require('./ai-modules/tasks-logs-api.js'); } catch (_) {}
  }

  const HOST_BASE = root.BAM_AI_ORIGIN || 'http://127.0.0.1:19774';
  const REVIEW_API_ENABLED = false;

  const MCP_BLOCKED_TASK_ACTIONS = new Set([
    'setRunning',
    'setConcurrency',
    'setAutoSendToReview',
    'start',
    'stop',
    'clearDone',
    'clearAll'
  ]);

  const MCP_STRIP_MEDIA_KEYS = [
    'usedKeyId',
    'usedKeyMask',
    'keyMask',
    'ownerMask',
    'ownerKeyId',
    'ownerLabel',
    'savedAudioPath',
    'savedSrtPath',
    'savedTimestampsPath',
    'outputPath',
    'localPath'
  ];

  const SAFE_ERROR_MESSAGES = {
    gemini_quota_exhausted: '提示词优化额度暂时不足，请稍后重试',
    policy_violation: '内容或提示词未通过平台安全审核，请调整文案或参考图后重新提交',
    account_auth: '执行通道登录状态已过期，请联系本机管理员检查',
    quota_exhausted: '当前平台可用额度不足',
    runtime_disconnected: '后端执行服务连接中断，可尝试重试',
    transient_network: '网络或平台服务暂时超时，可尝试重试',
    crash_uncertain: '任务状态中断待确认，请勿重复提交，先核对结果',
    unknown: '任务执行失败，可尝试调整参数或重试'
  };

  function stripStrictKeys(val, keys = MCP_STRIP_MEDIA_KEYS) {
    if (!val || typeof val !== 'object') return val;
    if (Array.isArray(val)) return val.map(x => stripStrictKeys(x, keys));
    const out = { ...val };
    for (const k of keys) delete out[k];
    if (Array.isArray(out.items)) out.items = out.items.map(x => stripStrictKeys(x, keys));
    if (Array.isArray(out.files)) out.files = out.files.map(x => stripStrictKeys(x, keys));
    if (Array.isArray(out.results)) out.results = out.results.map(x => stripStrictKeys(x, keys));
    return out;
  }

  function stripAutoSendToReviewDeep(val) {
    if (!val || typeof val !== 'object') return val;
    if (Array.isArray(val)) return val.map(stripAutoSendToReviewDeep);
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (k === 'autoSendToReview') continue;
      out[k] = (v && typeof v === 'object') ? stripAutoSendToReviewDeep(v) : v;
    }
    return out;
  }

  function computeElevenLabsQuota(elState) {
    if (!elState || typeof elState !== 'object') return { elOkEnabled: 0, elTotalRem: 0 };
    if (elState.keys && typeof elState.keys === 'object') {
      let elOkEnabled = 0;
      let elTotalRem = 0;
      for (const k of Object.values(elState.keys)) {
        if (k && k.enabled !== false && k.state === 'ok') {
          elOkEnabled++;
          const r = Number(k.rem);
          if (Number.isFinite(r) && r > 0) elTotalRem += r;
        }
      }
      return { elOkEnabled, elTotalRem };
    }
    return {
      elOkEnabled: Math.max(0, Number(elState.okKeys || 0)),
      elTotalRem: Math.max(0, Number(elState.totalRem || 0))
    };
  }

  const sniffMedia = bytes => {
    const b = bytes;
    if (!b || b.length < 4) return null;
    if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) {
      return { kind: 'image', mime: 'image/png', ext: '.png', native: true };
    }
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
      return { kind: 'image', mime: 'image/jpeg', ext: '.jpg', native: true };
    }
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) {
      return { kind: 'image', mime: 'image/gif', ext: '.gif', native: true };
    }
    if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
      return { kind: 'image', mime: 'image/webp', ext: '.webp', native: true };
    }
    if (b[0] === 0x42 && b[1] === 0x4d) {
      return { kind: 'image', mime: 'image/bmp', ext: '.bmp', native: true };
    }
    if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x41 && b[10] === 0x56 && b[11] === 0x45) {
      return { kind: 'audio', mime: 'audio/wav', ext: '.wav', native: true };
    }
    if ((b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) {
      return { kind: 'audio', mime: 'audio/mpeg', ext: '.mp3', native: true };
    }
    if (b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53) {
      return { kind: 'audio', mime: 'audio/ogg', ext: '.ogg', native: true };
    }
    if (b[0] === 0x66 && b[1] === 0x4c && b[2] === 0x61 && b[3] === 0x43) {
      return { kind: 'audio', mime: 'audio/flac', ext: '.flac', native: true };
    }
    if (b.length >= 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
      const brand = String.fromCharCode(b[8], b[9], b[10], b[11]);
      if (/^(avif|avis)$/i.test(brand)) return { kind: 'image', mime: 'image/avif', ext: '.avif', native: false };
      if (/^(heic|heix|hevc|hevx|mif1|msf1)$/i.test(brand)) return { kind: 'image', mime: 'image/heic', ext: '.heic', native: false, heic: true };
      if (/^(M4A |M4B |mp42|isom)$/i.test(brand)) return { kind: 'audio', mime: 'audio/mp4', ext: '.m4a', native: true };
    }
    if ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0x00) || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0x00 && b[3] === 0x2a)) {
      return { kind: 'image', mime: 'image/tiff', ext: '.tiff', native: false };
    }
    if (b[0] === 0x00 && b[1] === 0x00 && (b[2] === 0x01 || b[2] === 0x02) && b[3] === 0x00) {
      return { kind: 'image', mime: 'image/x-icon', ext: '.ico', native: false };
    }
    return null;
  };

  async function convertImageBlobToPng(blob) {
    if (typeof document === 'undefined' || typeof Image === 'undefined') return blob;
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise((res, rej) => {
        const el = new Image();
        el.onload = () => res(el);
        el.onerror = () => rej(Error('图片解码失败'));
        el.src = url;
      });
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (!w || !h) throw Error('图片尺寸为 0');
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0);
      const png = await new Promise(res => canvas.toBlob(res, 'image/png'));
      if (!png) throw Error('导出 PNG 失败');
      return png;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function decodeBase64ToBytes(b64) {
    const clean = String(b64 || '').replace(/\s+/g, '');
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function encodeBytesToBase64(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const CHUNK = 0x8000;
    const parts = [];
    for (let i = 0; i < u8.length; i += CHUNK) {
      parts.push(String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK)));
    }
    return btoa(parts.join(''));
  }

  function parseWavDurationFromBytes(bytes) {
    if (!bytes || bytes.length < 44) return 0;
    const tag = o => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
    if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return 0;
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let byteRate = 0;
    let dataBytes = 0;
    for (let o = 12; o + 8 <= bytes.length;) {
      const id = tag(o);
      const sz = v.getUint32(o + 4, true);
      const end = o + 8 + sz;
      if (id === 'fmt ' && sz >= 16 && end <= bytes.length) {
        byteRate = v.getUint32(o + 8 + 8, true);
      } else if (id === 'data') {
        dataBytes = Math.min(sz, Math.max(0, bytes.length - (o + 8)));
        break;
      }
      if (end > bytes.length) break;
      o = end + (sz % 2);
    }
    return (byteRate > 0 && dataBytes > 0) ? +(dataBytes / byteRate).toFixed(2) : 0;
  }

  function normDurationLabel(val, defLabel = '8秒') {
    if (val == null || val === '') return defLabel;
    const s = String(val).trim();
    if (/^\d+\s*秒$/.test(s)) return s.replace(/\s+/g, '');
    const m = /^(\d+(?:\.\d+)?)\s*s?$/i.exec(s);
    if (m) return `${Math.round(Number(m[1]))}秒`;
    return s;
  }

  function extractGoogleDriveFileId(rawUrl) {
    const s = String(rawUrl || '').trim();
    if (!s) return '';
    const mProto = /^gdrive:\/\/([A-Za-z0-9_-]{10,})/i.exec(s);
    if (mProto) return mProto[1];
    if (!/^https?:\/\/([a-z0-9-]+\.)?google\.com\//i.test(s) && !/^https?:\/\/drive\.usercontent\.google\.com\//i.test(s)) return '';
    const mPath = /\/file\/d\/([A-Za-z0-9_-]{10,})/.exec(s);
    if (mPath) return mPath[1];
    try {
      const u = new URL(s);
      const idParam = u.searchParams.get('id');
      if (idParam && /^[A-Za-z0-9_-]{10,}$/.test(idParam)) return idParam;
    } catch (_) {}
    return '';
  }

  function resolveDeliveryMode(body = {}) {
    const raw = String(body.deliveryMode || '').trim().toLowerCase();
    if (['cloud', 'both', 'local'].includes(raw)) return raw;
    if (body.skipLocalDownload === true || body.cloudOnly === true) return 'cloud';
    return '';
  }

  function isPrivateOrLocalHost(hostname) {
    const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
    if (!h) return true;
    if (
      h === 'localhost'
      || h.endsWith('.localhost')
      || h.endsWith('.local')
      || h.endsWith('.internal')
      || h.endsWith('.lan')
      || h.endsWith('.home')
      || h.endsWith('.corp')
      || h.endsWith('.localdomain')
    ) return true;
    if (/^\d+$/.test(h) || /^0x[0-9a-f]+$/i.test(h)) return true;
    if (
      h === '::'
      || h === '::1'
      || /^(?:0+:){7}0+$/.test(h)
      || h === '0:0:0:0:0:0:0:1'
      || /^::ffff:/i.test(h)
      || /^(?:[0:]+:)?ffff:/i.test(h)
      || /^f[cd][0-9a-f]{0,2}:/i.test(h)
      || /^fe[89ab][0-9a-f]:/i.test(h)
    ) return true;
    const parts4 = h.split('.');
    if (parts4.length === 4 && parts4.every(p => /^(?:0[0-7]*|0x[0-9a-f]+|\d+)$/i.test(p))) {
      const nums = parts4.map(p => (/^0x/i.test(p) ? parseInt(p, 16) : /^0\d+$/.test(p) ? parseInt(p, 8) : parseInt(p, 10)));
      if (nums.some(n => !Number.isFinite(n) || n < 0 || n > 255)) return true;
      const [a, b] = nums;
      if (a === 0 || a === 10 || a === 127 || (a === 169 && b === 254)) return true;
      if (a === 192 && b === 168) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
      if (a === 198 && (b === 18 || b === 19)) return true;
      if (a >= 224) return true;
    }
    return false;
  }

  function assertSafeDriveFolder(folder, label = 'driveFolder') {
    if (folder == null || folder === '') return;
    const s = String(folder);
    if (/(?:^|[\\/])\.\.(?:[\\/]|$)|[\x00-\x1f]/.test(s)) {
      throw Error(`安全拦截：${label} 包含非法路径遍历或控制字符`);
    }
  }

  function assertSafeRemoteMediaRef(ref, label = 'media') {
    if (ref == null || ref === '') return;
    const src = typeof ref === 'string' ? ref.trim() : String(ref?.path || ref?.url || ref?.data || '').trim();
    if (!src) return;
    if (/^data:(image|audio|video)\//i.test(src)) return;
    if (/^gdrive:\/\/[A-Za-z0-9_-]{10,}$/i.test(src)) return;
    if (/^https:\/\//i.test(src)) {
      let u;
      try { u = new URL(src); } catch (_) { throw Error(`远程素材 URL 格式无效（${label}）`); }
      if (isPrivateOrLocalHost(u.hostname)) {
        throw Error(`安全拦截：远程控制禁止访问内网或本机地址（${u.hostname}）`);
      }
      return;
    }
    throw Error(`安全拦截：远程控制模式严禁读取本机磁盘文件路径（${label}），请仅传入公网 HTTPS 链接或 Google Drive 链接`);
  }

  function assertSafeRemoteBatchBody(body) {
    if (!body || typeof body !== 'object') return;

    function inspectTarget(target, prefix = '') {
      if (!target || typeof target !== 'object') return;
      const tag = p => (prefix ? `${prefix}.${p}` : p);
      assertSafeDriveFolder(target.driveFolder, tag('driveFolder'));
      for (const prop of [
        'audio', 'audioUrl', 'audioPath', 'audio1', 'audio2', 'audio3',
        'video', 'video1', 'video2', 'video3',
        'image', 'endImage',
        'firstImage', 'lastImage', 'startImage', 'stopImage',
        'image1', 'image2', 'image3', 'image4', 'image5', 'image6', 'image7', 'image8', 'image9'
      ]) {
        if (target[prop] !== undefined) {
          assertSafeRemoteMediaRef(target[prop], tag(prop));
        }
      }
      if (Array.isArray(target.images)) {
        target.images.forEach((x, i) => assertSafeRemoteMediaRef(x, tag(`images[${i}]`)));
      }
      if (Array.isArray(target.extraImages)) {
        target.extraImages.forEach((x, i) => assertSafeRemoteMediaRef(x, tag(`extraImages[${i}]`)));
      }
      if (Array.isArray(target.audios)) {
        target.audios.forEach((x, i) => assertSafeRemoteMediaRef(x, tag(`audios[${i}]`)));
      }
      if (Array.isArray(target.videos)) {
        target.videos.forEach((x, i) => assertSafeRemoteMediaRef(x, tag(`videos[${i}]`)));
      }
      for (const arrKey of ['segments', 'items', 'products']) {
        if (Array.isArray(target[arrKey])) {
          target[arrKey].forEach((child, idx) => {
            inspectTarget(child, tag(`${arrKey}[${idx}]`));
          });
        }
      }
      if (Array.isArray(target.batches)) {
        target.batches.forEach((b, idx) => inspectTarget(b, tag(`batches[${idx}]`)));
      }
      if (target.batchTemplate && typeof target.batchTemplate === 'object') {
        inspectTarget(target.batchTemplate, tag('batchTemplate'));
      }
    }

    inspectTarget(body, '');
  }

  function safeDecodeUri(s) {
    const raw = String(s || '');
    if (!raw) return '';
    try { return decodeURIComponent(raw); } catch (_) { return raw; }
  }

  function scrubRemoteText(s) {
    return String(s)
      .replace(/[A-Za-z]:\\[^\s"'<>|]+/g, '[本地路径已脱敏]')
      .replace(/(^|[\s"'=(])[A-Za-z]:\/(?![/])[^\s"'<>|]+/g, '$1[本地路径已脱敏]')
      .replace(/\\\\[^\s"'<>|]+/g, '[网络路径已脱敏]')
      .replace(/file:\/\/\/[^\s"'<>|]+/gi, '[本地路径已脱敏]')
      .replace(/moz-extension:\/\/[^\s"'<>|/]+/gi, '[扩展地址已脱敏]')
      .replace(/(\s|^|["'])\/(?:Users|home|private\/(?:var|tmp))\/[^\s"'<>|]+/g, '$1[本地路径已脱敏]')
      .replace(/\bfirefox-container-\d+\b/gi, '[容器已隐藏]')
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[账号已隐藏]')
      .replace(/https?:\/\/[a-z0-9-]+\.(?:trycloudflare\.com|gradio\.live|ngrok-free\.app)[^\s"'<>|]*/gi, '[隧道地址已隐藏]')
      .replace(/\botpauth:\/\/[^\s"'<>]+/gi, 'otpauth://[REDACTED]')
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED]')
      .replace(/\b(?:fbrp_[A-Za-z0-9._-]{8,}|fbk_[A-Za-z0-9._-]{12,}|bam_sc_[A-Za-z0-9._-]{8,}|(?:bam|br|brg|muse)_[0-9a-zA-Z_-]{12,}|ya29\.[A-Za-z0-9._-]+|1\/\/[A-Za-z0-9._-]+)\b/g, '[REDACTED]')
      .replace(/\bsk[_-][0-9a-zA-Z_-]{16,}\b/g, '[REDACTED]')
      .replace(/\bfb[mq]\.[A-Za-z0-9_-]+\.[A-Za-z0-9._-]{8,}\b/gi, '[REDACTED]')
      .replace(/\b(?:AIza[0-9A-Za-z_-]{25,60}|AQ\.[A-Za-z0-9_-]{20,120})\b/g, '[REDACTED]')
      .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[REDACTED]');
  }

  function classifyTaskFailure(t = {}) {
    const err = String(t.error || t.driveError || '').trim();
    const fc = String(t.failureCode || '').trim().toLowerCase();
    const low = err.toLowerCase();
    const clicked = !!t.clicked;
    if (t.errorCategory) {
      return {
        errorCategory: t.errorCategory,
        pointsCharged: t.pointsCharged !== undefined ? t.pointsCharged : (t.errorCategory === 'gemini_quota_exhausted' || t.errorCategory === 'policy_violation' ? false : clicked),
        retryableByAi: t.retryableByAi !== undefined ? t.retryableByAi : (t.errorCategory !== 'policy_violation')
      };
    }
    if (fc === 'gemini_quota_exhausted' || /gemini|429|resource_exhausted|rpm|rpd|配额耗尽|优化提示词失败/.test(low)) {
      return { errorCategory: 'gemini_quota_exhausted', pointsCharged: false, retryableByAi: true };
    }
    if (/policy|violat|unsafe|nsfw|sensitive|违规|敏感|审核|不合规|色情|暴力|政治|版权|copyright|blocked by|content filter|prohibited/.test(low) || fc === 'content_refusal' || fc === 'portrait_refusal') {
      return { errorCategory: 'policy_violation', pointsCharged: false, retryableByAi: false };
    }
    if (/登录|已过期|signedout|login|cookie|captcha|2fa|auth|unauthorized|401/.test(low) || fc === 'login_expired' || fc === 'captcha_required') {
      return { errorCategory: 'account_auth', pointsCharged: false, retryableByAi: true };
    }
    if (/额度不足|积分不足|credits|quota|exhausted|limit reached/.test(low) || fc === 'quota_insufficient') {
      return { errorCategory: 'quota_exhausted', pointsCharged: false, retryableByAi: true };
    }
    if (/运行时已断开|停机|comfyui|colab|找不到这个任务|disconnect|runtime/.test(low)) {
      return { errorCategory: 'runtime_disconnected', pointsCharged: clicked, retryableByAi: true };
    }
    if (/timeout|timed out|network|fetch|econn|reset|中断|502|503|504|超时|网络/.test(low) || fc === 'network_error' || fc === 'submit_timeout_unknown') {
      return { errorCategory: 'transient_network', pointsCharged: clicked, retryableByAi: true };
    }
    return { errorCategory: 'unknown', pointsCharged: clicked, retryableByAi: !clicked };
  }

  const RAW_CONTAINER_ID_RE = /^firefox-container-\d+$/i;

  function sanitizeTeamMemberForRemote(m) {
    if (!m || typeof m !== 'object') return m;
    const cleanAlias = String(
      (m.memberId && !RAW_CONTAINER_ID_RE.test(m.memberId) ? m.memberId : '') ||
      (m.alias && !RAW_CONTAINER_ID_RE.test(m.alias) ? m.alias : '') ||
      (m.label && !RAW_CONTAINER_ID_RE.test(m.label) ? m.label : '') ||
      (m.name && !RAW_CONTAINER_ID_RE.test(m.name) ? m.name : '') ||
      '成员'
    ).trim();
    const out = { ...m, memberId: cleanAlias };
    if (RAW_CONTAINER_ID_RE.test(String(out.id || ''))) {
      out.id = cleanAlias;
    }
    return out;
  }

  function sanitizeTeamDispatchEntryForRemote(d, containerToLabel) {
    if (!d || typeof d !== 'object') return d;
    const out = { ...d };
    const cleanTarget = String(
      (out.targetLabel && !RAW_CONTAINER_ID_RE.test(String(out.targetLabel)) ? out.targetLabel : '') ||
      (out.label && !RAW_CONTAINER_ID_RE.test(String(out.label)) ? out.label : '') ||
      containerToLabel.get(out.targetAccountId) ||
      containerToLabel.get(out.to) ||
      '已分配成员'
    ).trim();
    const cleanFrom = String(
      (out.fromLabel && !RAW_CONTAINER_ID_RE.test(String(out.fromLabel)) ? out.fromLabel : '') ||
      containerToLabel.get(out.from) ||
      containerToLabel.get(out.fromAgent) ||
      '发起成员'
    ).trim();
    if (RAW_CONTAINER_ID_RE.test(String(out.targetAccountId || ''))) {
      out.targetAccountId = cleanTarget;
    }
    if (RAW_CONTAINER_ID_RE.test(String(out.targetLabel || ''))) {
      out.targetLabel = cleanTarget;
    }
    if (RAW_CONTAINER_ID_RE.test(String(out.to || ''))) {
      out.to = cleanTarget;
    }
    if (RAW_CONTAINER_ID_RE.test(String(out.from || ''))) {
      out.from = cleanFrom;
    }
    if (RAW_CONTAINER_ID_RE.test(String(out.fromAgent || ''))) {
      out.fromAgent = cleanFrom;
    }
    if (RAW_CONTAINER_ID_RE.test(String(out.accountId || ''))) {
      out.accountId = cleanTarget;
    }
    if (RAW_CONTAINER_ID_RE.test(String(out.failoverFrom || ''))) {
      out.failoverFrom = String(out.failoverFromLabel || containerToLabel.get(out.failoverFrom) || '原目标成员').trim();
    }
    if (Array.isArray(out.results)) {
      out.results = out.results.map(r => sanitizeTeamDispatchEntryForRemote(r, containerToLabel));
    }
    return out;
  }

  function sanitizeTeamGroupForRemote(g, containerToLabel) {
    if (!g || typeof g !== 'object') return g;
    const ng = { ...g };
    if (Array.isArray(ng.members)) {
      ng.members = ng.members.map(m => {
        const sm = sanitizeTeamMemberForRemote(m);
        if (m?.id && sm?.memberId) containerToLabel.set(m.id, sm.memberId);
        return sm;
      });
    }
    if (ng.leader && typeof ng.leader === 'object') {
      const sl = sanitizeTeamMemberForRemote(ng.leader);
      if (ng.leader.id && sl?.memberId) containerToLabel.set(ng.leader.id, sl.memberId);
      ng.leader = sl;
    }
    if (Array.isArray(ng.execMembers)) {
      ng.execMembers = ng.execMembers.map(em => {
        if (typeof em === 'string') {
          return RAW_CONTAINER_ID_RE.test(em) ? (containerToLabel.get(em) || '成员') : em;
        }
        return sanitizeTeamMemberForRemote(em);
      });
    }
    return ng;
  }

  function sanitizeTeamPayloadForRemote(data) {
    if (!data || typeof data !== 'object') return data;
    const out = { ...data };
    const containerToLabel = new Map();
    if (Array.isArray(out.groups)) {
      out.groups = out.groups.map(g => sanitizeTeamGroupForRemote(g, containerToLabel));
    }
    if (out.myGroup && typeof out.myGroup === 'object') {
      out.myGroup = sanitizeTeamGroupForRemote(out.myGroup, containerToLabel);
    }
    if (Array.isArray(out.otherTeamGroups)) {
      out.otherTeamGroups = out.otherTeamGroups.map(g => sanitizeTeamGroupForRemote(g, containerToLabel));
    }
    if (out.myIdentity && typeof out.myIdentity === 'object') {
      const mi = { ...out.myIdentity };
      if (RAW_CONTAINER_ID_RE.test(String(mi.id || ''))) {
        mi.id = String(
          (mi.label && !RAW_CONTAINER_ID_RE.test(mi.label) ? mi.label : '') ||
          (mi.alias && !RAW_CONTAINER_ID_RE.test(mi.alias) ? mi.alias : '') ||
          containerToLabel.get(mi.id) ||
          '当前成员'
        ).trim();
      }
      out.myIdentity = mi;
    }
    if (RAW_CONTAINER_ID_RE.test(String(out.accountId || ''))) {
      out.accountId = String(out.groupName || out.rule?.groupName || '').trim();
    }
    if (Array.isArray(out.dispatches)) {
      out.dispatches = out.dispatches.map(d => sanitizeTeamDispatchEntryForRemote(d, containerToLabel));
    }
    if (
      RAW_CONTAINER_ID_RE.test(String(out.targetAccountId || '')) ||
      RAW_CONTAINER_ID_RE.test(String(out.targetLabel || '')) ||
      RAW_CONTAINER_ID_RE.test(String(out.to || '')) ||
      RAW_CONTAINER_ID_RE.test(String(out.from || '')) ||
      RAW_CONTAINER_ID_RE.test(String(out.fromAgent || '')) ||
      RAW_CONTAINER_ID_RE.test(String(out.accountId || '')) ||
      RAW_CONTAINER_ID_RE.test(String(out.failoverFrom || '')) ||
      Array.isArray(out.results)
    ) {
      Object.assign(out, sanitizeTeamDispatchEntryForRemote(out, containerToLabel));
    }
    return out;
  }

  function redactRemoteOutput(val) {
    if (typeof val === 'string') return scrubRemoteText(val);
    if (!val || typeof val !== 'object') return val;
    if (Array.isArray(val)) return val.map(redactRemoteOutput);
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (k === 'downloadDir') {
        out[k] = '[仅本机可见]';
      } else if (k === 'localFile' || k === 'relativeFile' || k === 'localMirrorDir' || k === 'mirrorPath' || k === 'mcpScriptPath') {
        out[k] = '';
      } else {
        out[k] = redactRemoteOutput(v);
      }
    }
    return out;
  }

  function createAiControl(api, deps = {}) {
    const DB = deps.db || root.BAMFlowDB;
    const { engine, flowTasks, flowPaidTasks, vidsTasks, nbTasks, colabTasks, dolaTasks, gptTasks, hfTasks, dmTasks, rhTasks, musesTasks, musesImageTasks, heygenTasks, runningHub, gemini, elevenLabs, gdrive, museBridge, museWeb, museTeam, yPermissions, yCookieInterop, museRealtimeBus, realtimeBus, openWorkbenchPage, longTasks, taskDispatch, dolaDispatch } = deps;
    function resolveEffectiveDeliveryMode(body, remoteFlag) {
      const explicit = resolveDeliveryMode(body);
      const hostDef = museBridge?.getDefaultDeliveryMode?.() || '';
      if (hostDef === 'both' && (!explicit || (remoteFlag && explicit === 'cloud'))) return 'both';
      return explicit || (remoteFlag ? (hostDef || 'cloud') : (hostDef === 'both' ? 'both' : ''));
    }
    const getRealtimeBus = () => (
      museRealtimeBus
      || realtimeBus
      || museTeam?.realtimeBus
      || (typeof museTeam?.getRealtimeBus === 'function' ? museTeam.getRealtimeBus() : null)
      || null
    );
    const markMcpCall = (kind, agentRef) => {
      if (!agentRef) return;
      const fnName = kind === 'start' ? 'markMcpCallStart' : 'markMcpCallEnd';
      try {
        if (typeof museTeam?.[fnName] === 'function') {
          museTeam[fnName](agentRef);
          return;
        }
        const bus = getRealtimeBus();
        if (typeof bus?.[fnName] === 'function') {
          bus[fnName](agentRef);
        }
      } catch (_) {}
    };
    const extractCallerAgent = (safeReq, query, body) => {
      const hdrs = (safeReq && safeReq.headers && typeof safeReq.headers === 'object') ? safeReq.headers : null;
      let hdrAgent = '';
      if (hdrs) {
        if (typeof hdrs.get === 'function') {
          hdrAgent = hdrs.get('x-bam-agent') || '';
        } else {
          hdrAgent = hdrs['x-bam-agent'] || hdrs['X-BAM-Agent'] || hdrs['X-Bam-Agent'] || '';
          if (!hdrAgent) {
            for (const [k, v] of Object.entries(hdrs)) {
              if (String(k).toLowerCase() === 'x-bam-agent' && v) {
                hdrAgent = v;
                break;
              }
            }
          }
        }
      }
      if (hdrAgent) hdrAgent = safeDecodeUri(hdrAgent);
      return String(hdrAgent || safeReq?.callerAgent || query?.callerAgent || query?.agent || query?.fromAgent || body?.fromAgent || '').trim();
    };
    const buildTeamDispatchReq = (body = {}, callerAgent = '') => {
      const startedAt = Date.now();
      const dispatchId = String(body?.dispatchId || '').trim() || `dp_${startedAt.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const fromAgent = String(body?.fromAgent || callerAgent || '').trim();
      const payload = {
        op: 'dispatchToGroup',
        ...body,
        dispatchId,
        ...(fromAgent ? { fromAgent } : {})
      };
      return { payload, dispatchId, fromAgent, startedAt };
    };
    const remoteTaskIds = new Set();
    const markRemoteTaskId = id => {
      if (!id) return;
      remoteTaskIds.add(id);
      if (remoteTaskIds.size > 5000) {
        const oldest = remoteTaskIds.values().next().value;
        if (oldest !== undefined) remoteTaskIds.delete(oldest);
      }
    };
    const remoteEventLogs = [];
    const isRemoteOwned = t => Boolean(t && (t.remoteOwned === true || remoteTaskIds.has(t.id)));
    const pushRemoteLog = (level, message, extra = {}) => {
      remoteEventLogs.push({
        ts: Date.now(),
        time: new Date().toISOString(),
        level: String(level || 'info'),
        message: scrubRemoteText(message),
        ...redactRemoteOutput(extra)
      });
      if (remoteEventLogs.length > 300) remoteEventLogs.splice(0, remoteEventLogs.length - 300);
    };
    const log = (lvl, msg) => {
      try { flowTasks.dispatch({ op: 'log', lvl, msg: 'AI控制 | ' + msg, where: 'ai-control' }); } catch (_) {}
    };
    const extOrig = () => {
      try { return String(api.runtime.getURL('') || '').replace(/\/+$/, ''); } catch (_) { return ''; }
    };

    let stopped = false;
    let bootInfo = null;
    let pollRunning = false;
    let pollAbort = null;
    let pollRetryTimer = null;
    let pollRetryWake = null;
    let unloadBound = false;

    function clearPollWait() {
      if (pollAbort) {
        try { pollAbort.abort(); } catch (_) {}
        pollAbort = null;
      }
      if (pollRetryTimer) {
        clearTimeout(pollRetryTimer);
        pollRetryTimer = null;
      }
      if (pollRetryWake) {
        const wake = pollRetryWake;
        pollRetryWake = null;
        wake();
      }
    }

    const onWindowUnload = () => {
      stopped = true;
      unloadBound = false;
      clearPollWait();
    };

    function bindWindowUnload() {
      if (!unloadBound && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('unload', onWindowUnload, { once: true });
        unloadBound = true;
      }
    }

    function createBoundedSignal(timeoutMs, parentSignal) {
      const ctl = new AbortController();
      const timer = setTimeout(() => {
        try { ctl.abort(new Error('timeout')); } catch (_) { try { ctl.abort(); } catch (__) {} }
      }, timeoutMs);
      if (typeof timer?.unref === 'function') timer.unref();
      const onParentAbort = () => {
        clearTimeout(timer);
        try { ctl.abort(parentSignal.reason || new Error('aborted')); } catch (_) { try { ctl.abort(); } catch (__) {} }
      };
      if (parentSignal) {
        if (parentSignal.aborted) onParentAbort();
        else parentSignal.addEventListener('abort', onParentAbort, { once: true });
      }
      return {
        signal: ctl.signal,
        cleanup() {
          clearTimeout(timer);
          if (parentSignal) {
            try { parentSignal.removeEventListener('abort', onParentAbort); } catch (_) {}
          }
        }
      };
    }

    bindWindowUnload();

    async function hostCall(path, method = 'GET', body = null, timeoutMs = 25000, parentSignal = null) {
      if (path !== '/internal/bootstrap' && !bootInfo?.bridgeSecret) {
        const b = await hostCall('/internal/bootstrap', 'GET', null, 5000, parentSignal).catch(() => null);
        if (b?.ok) bootInfo = b;
      }
      const sep = path.includes('?') ? '&' : '?';
      const url = `${HOST_BASE}${path}${sep}ext=${encodeURIComponent(extOrig())}`;
      const headers = { 'X-BAM-Ext': '1' };
      if (bootInfo?.bridgeSecret) headers['X-BAM-Bridge'] = bootInfo.bridgeSecret;
      if (body !== null) headers['Content-Type'] = 'application/json';
      const bounded = createBoundedSignal(timeoutMs, parentSignal);
      try {
        const r = await fetch(url, {
          method,
          headers,
          body: body !== null ? JSON.stringify(body) : undefined,
          signal: bounded.signal
        });
        const json = await r.json().catch(() => ({}));
        if (!r.ok && !json.error) throw Error(`AI 桥接 HTTP ${r.status}`);
        return json;
      } finally {
        bounded.cleanup();
      }
    }

    async function safeFetchMediaUrl(startUrl, timeoutMs = 60000, isRemote = false) {
      const startObj = new URL(startUrl);
      if (isRemote && (startObj.protocol !== 'https:' || isPrivateOrLocalHost(startObj.hostname))) {
        throw Error(`安全拦截：远程控制禁止访问内网、本机或非 HTTPS 地址（${startObj.hostname}）`);
      }
      const enforcePublicHttps = isRemote || (startObj.protocol === 'https:' && !isPrivateOrLocalHost(startObj.hostname));
      let current = startUrl;
      for (let hop = 0; hop <= 4; hop++) {
        const res = await fetch(current, {
          credentials: 'omit',
          redirect: 'manual',
          signal: AbortSignal.timeout(timeoutMs)
        });
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers?.get?.('location');
          if (!loc) return res;
          const nextObj = new URL(loc, current);
          if (enforcePublicHttps && (nextObj.protocol !== 'https:' || isPrivateOrLocalHost(nextObj.hostname))) {
            throw Error(`安全拦截：外部素材禁止重定向到内网或非 HTTPS 地址（${nextObj.hostname}）`);
          }
          current = nextObj.toString();
          continue;
        }
        return res;
      }
      throw Error('外部素材重定向次数过多');
    }

    const MAX_REMOTE_MEDIA_BYTES = 60 * 1024 * 1024;
    async function fetchMediaBlob(ref, expectedKind = 'image', opts = {}) {
      const isRemote = !!(opts && opts.remote);
      const src = typeof ref === 'string' ? ref.trim() : String(ref?.path || ref?.url || ref?.data || '').trim();
      if (!src) throw Error(expectedKind === 'audio' ? '音频路径不能为空' : (expectedKind === 'video' ? '视频路径不能为空' : '图片路径不能为空'));

      let rawBlob = null;
      let leafName = typeof ref === 'object' && ref?.name ? String(ref.name) : '';

      if (/^data:/i.test(src)) {
        if (isRemote && src.length > Math.ceil(MAX_REMOTE_MEDIA_BYTES * 1.4)) {
          throw Error('安全拦截：远程 Base64 素材大小超出 60MB 上限');
        }
        const m = /^data:([^;,]+)?(?:;base64)?,(.*)$/is.exec(src);
        if (!m) throw Error('Data URL 格式无效');
        const mime = m[1] || (expectedKind === 'audio' ? 'audio/wav' : (expectedKind === 'video' ? 'video/mp4' : 'image/png'));
        const bytes = src.includes(';base64,') ? decodeBase64ToBytes(m[2]) : new TextEncoder().encode(decodeURIComponent(m[2]));
        rawBlob = new Blob([bytes], { type: mime });
        if (!leafName) leafName = expectedKind === 'audio' ? 'audio.wav' : (expectedKind === 'video' ? 'video.mp4' : 'image.png');
      } else if (/^(https?:|gdrive:)\/\//i.test(src)) {
        if (isRemote && /^http:\/\//i.test(src)) {
          throw Error('安全拦截：远程控制仅允许 HTTPS 公网素材链接');
        }
        if (isRemote && /^https:\/\//i.test(src)) {
          let parsedUrl;
          try { parsedUrl = new URL(src); } catch (_) { throw Error('安全拦截：无效的远程素材链接'); }
          if (isPrivateOrLocalHost(parsedUrl.hostname)) {
            throw Error(`安全拦截：远程控制禁止访问内网或本机地址（${parsedUrl.hostname}）`);
          }
        }
        const gdriveId = extractGoogleDriveFileId(src);
        if (gdriveId) {
          if (gdrive?.downloadDriveInputFile) {
            const gdRes = await gdrive.downloadDriveInputFile(gdriveId).catch(() => null);
            if (gdRes?.blob?.size) {
              rawBlob = gdRes.blob;
              if (!leafName && gdRes.name) leafName = gdRes.name;
            }
          }
          if (!rawBlob) {
            const directCandidates = [
              `https://drive.usercontent.google.com/download?id=${encodeURIComponent(gdriveId)}&export=download&confirm=t`,
              `https://drive.google.com/uc?export=download&confirm=t&id=${encodeURIComponent(gdriveId)}`
            ];
            for (const cand of directCandidates) {
              const res = await safeFetchMediaUrl(cand, 60000, isRemote).catch(() => null);
              if (res && res.ok && !String(res.headers.get('content-type') || '').includes('text/html')) {
                rawBlob = await res.blob();
                break;
              }
            }
            if (!rawBlob) {
              throw Error(`无法直接拉取 Google Drive 素材（ID: ${gdriveId}），请将该网盘文件设为「任何知道链接的人可查看」或在设置中配置 Google 网盘连接`);
            }
          }
          if (!leafName) leafName = `${gdriveId}.${expectedKind === 'audio' ? 'wav' : (expectedKind === 'video' ? 'mp4' : 'png')}`;
        } else {
          const res = await safeFetchMediaUrl(src, 60000, isRemote);
          if (!res.ok) throw Error(`下载远程素材失败（HTTP ${res.status}）：${src.slice(0, 120)}`);
          rawBlob = await res.blob();
          if (!leafName) {
            const cleanUrl = src.split(/[?#]/)[0];
            leafName = safeDecodeUri(cleanUrl.split('/').pop() || '') || (expectedKind === 'audio' ? 'audio.wav' : (expectedKind === 'video' ? 'video.mp4' : 'image.png'));
          }
        }
      } else {
        if (isRemote) {
          throw Error('安全拦截：远程沙盒严禁访问 /internal/asset 读取本机磁盘文件');
        }
        if (!bootInfo?.bridgeSecret) {
          const b = await hostCall('/internal/bootstrap', 'GET', null, 5000).catch(() => null);
          if (b?.ok) bootInfo = b;
        }
        const url = `${HOST_BASE}/internal/asset?path=${encodeURIComponent(src)}&ext=${encodeURIComponent(extOrig())}`;
        const headers = { 'X-BAM-Ext': '1' };
        if (bootInfo?.bridgeSecret) headers['X-BAM-Bridge'] = bootInfo.bridgeSecret;
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
        if (!res.ok) {
          const j = await res.json().catch(() => ({}));
          throw Error(`读取本地素材失败（${src}）：${j.error || `HTTP ${res.status}`}`);
        }
        const hdrName = res.headers.get('x-asset-name');
        if (!leafName) {
          leafName = hdrName ? safeDecodeUri(hdrName) : (src.replace(/\\/g, '/').split('/').pop() || (expectedKind === 'audio' ? 'audio.wav' : (expectedKind === 'video' ? 'video.mp4' : 'image.png')));
        }
        rawBlob = await res.blob();
      }

      if (!rawBlob || !rawBlob.size) throw Error(`素材文件为空：${leafName || src}`);
      if (isRemote && rawBlob.size > MAX_REMOTE_MEDIA_BYTES) {
        throw Error('安全拦截：远程素材大小超出 60MB 安全上限');
      }
      const headBuf = new Uint8Array(await rawBlob.slice(0, 64).arrayBuffer());
      const info = sniffMedia(headBuf);

      if (expectedKind === 'image') {
        if (info?.heic) throw Error(`暂不支持直接读取 HEIC 苹果照片格式（${leafName}），请先转为 JPG 或 PNG`);
        let finalBlob = rawBlob;
        let mime = info?.mime || rawBlob.type || 'image/png';
        let ext = info?.ext || (leafName.match(/\.(png|jpe?g|webp|gif|bmp)$/i)?.[0]?.toLowerCase()) || '.png';
        if (info && !info.native) {
          finalBlob = await convertImageBlobToPng(rawBlob);
          mime = 'image/png';
          ext = '.png';
        } else if (finalBlob.type !== mime) {
          finalBlob = new Blob([finalBlob], { type: mime });
        }
        const stem = leafName.replace(/\.[^.]+$/, '') || 'image';
        const finalName = stem + ext;
        const id = `ai_img_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
        await DB.putImage({ id, name: finalName, type: mime, blob: finalBlob, createdAt: Date.now() });
        return { id, name: finalName, type: mime, size: finalBlob.size };
      }

      if (expectedKind === 'video') {
        const videoMime = (rawBlob.type && /^video\//i.test(rawBlob.type)) ? rawBlob.type : 'video/mp4';
        const videoExt = leafName.match(/\.(mp4|mov|webm|mkv)$/i)?.[0]?.toLowerCase() || '.mp4';
        const videoBlob = rawBlob.type === videoMime ? rawBlob : new Blob([rawBlob], { type: videoMime });
        const stem = leafName.replace(/\.[^.]+$/, '') || 'video';
        const finalVideoName = stem + videoExt;
        const id = `ai_vid_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
        await DB.putImage({ id, name: finalVideoName, type: videoMime, blob: videoBlob, createdAt: Date.now() });
        return { id, name: finalVideoName, type: videoMime, size: videoBlob.size, blob: videoBlob };
      }

      const audioMime = info?.kind === 'audio' ? info.mime : (rawBlob.type || 'audio/wav');
      const audioExt = info?.kind === 'audio' ? info.ext : (leafName.match(/\.(wav|mp3|m4a|aac|ogg|flac)$/i)?.[0]?.toLowerCase() || '.wav');
      const audioBlob = rawBlob.type === audioMime ? rawBlob : new Blob([rawBlob], { type: audioMime });
      const stem = leafName.replace(/\.[^.]+$/, '') || 'audio';
      const finalAudioName = stem + audioExt;
      const id = `ai_aud_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      await DB.putImage({ id, name: finalAudioName, type: audioMime, blob: audioBlob, createdAt: Date.now() });
      return { id, name: finalAudioName, type: audioMime, size: audioBlob.size, blob: audioBlob };
    }

    async function probeAudioDuration(blob) {
      if (blob && blob.size > 44 && blob.size <= 80 * 1024 * 1024) {
        try {
          const wavDur = parseWavDurationFromBytes(new Uint8Array(await blob.arrayBuffer()));
          if (wavDur > 0) return wavDur;
        } catch (_) {}
      }
      if (typeof Audio === 'undefined') return 0;
      const url = URL.createObjectURL(blob);
      try {
        const dur = await new Promise(resolve => {
          const a = new Audio();
          const timer = setTimeout(() => resolve(0), 6000);
          a.onloadedmetadata = () => { clearTimeout(timer); resolve(Number.isFinite(a.duration) ? a.duration : 0); };
          a.onerror = () => { clearTimeout(timer); resolve(0); };
          a.src = url;
        });
        return dur > 0 ? +dur.toFixed(2) : 0;
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    async function getMusesStateSafe() {
      if (!musesTasks) return null;
      if (typeof musesTasks.getState === 'function') {
        return Promise.resolve().then(() => musesTasks.getState()).catch(() => null);
      }
      if (typeof musesTasks.dispatch === 'function') {
        return Promise.resolve().then(() => musesTasks.dispatch({ op: 'state' })).catch(() => null);
      }
      return null;
    }

    async function getFlowPaidStateSafe() {
      if (!flowPaidTasks) return null;
      if (typeof flowPaidTasks.getState === 'function') {
        return Promise.resolve().then(() => flowPaidTasks.getState()).catch(() => null);
      }
      if (typeof flowPaidTasks.dispatch === 'function') {
        return Promise.resolve().then(() => flowPaidTasks.dispatch({ op: 'state' })).catch(() => null);
      }
      return null;
    }

    async function getVidsStateSafe() {
      if (!vidsTasks) return null;
      if (typeof vidsTasks.getState === 'function') {
        return Promise.resolve().then(() => vidsTasks.getState()).catch(() => null);
      }
      if (typeof vidsTasks.dispatch === 'function') {
        return Promise.resolve().then(() => vidsTasks.dispatch({ op: 'state' })).catch(() => null);
      }
      return null;
    }

    async function getHeyGenStateSafe() {
      if (!heygenTasks) return null;
      if (typeof heygenTasks.getState === 'function') {
        return Promise.resolve().then(() => heygenTasks.getState()).catch(() => null);
      }
      if (typeof heygenTasks.dispatch === 'function') {
        return Promise.resolve().then(() => heygenTasks.dispatch({ op: 'state' })).catch(() => null);
      }
      return null;
    }

    async function getMusesImageStateSafe() {
      if (!musesImageTasks) return null;
      if (typeof musesImageTasks.getState === 'function') {
        return Promise.resolve().then(() => musesImageTasks.getState()).catch(() => null);
      }
      if (typeof musesImageTasks.dispatch === 'function') {
        return Promise.resolve().then(() => musesImageTasks.dispatch({ op: 'state' })).catch(() => null);
      }
      return null;
    }

    async function listMergedTasks() {
      const [st, musesSt, flowPaidSt, vidsSt, heygenSt, musesImgSt] = await Promise.all([
        taskDispatch({ op: 'state' }),
        getMusesStateSafe(),
        getFlowPaidStateSafe(),
        getVidsStateSafe(),
        getHeyGenStateSafe(),
        getMusesImageStateSafe()
      ]);
      const baseList = Array.isArray(st?.tasks) ? st.tasks : [];
      const extraLists = [
        ...(Array.isArray(musesSt?.tasks) ? musesSt.tasks : []),
        ...(Array.isArray(flowPaidSt?.tasks) ? flowPaidSt.tasks : []),
        ...(Array.isArray(vidsSt?.tasks) ? vidsSt.tasks : []),
        ...(Array.isArray(heygenSt?.tasks) ? heygenSt.tasks : []),
        ...(Array.isArray(musesImgSt?.tasks) ? musesImgSt.tasks : [])
      ];
      let merged = baseList;
      if (extraLists.length) {
        const seen = new Set(baseList.map(t => t && t.id).filter(Boolean));
        const extra = [];
        for (const t of extraLists) {
          if (!t) continue;
          if (t.id) {
            if (seen.has(t.id)) continue;
            seen.add(t.id);
          }
          extra.push(t);
        }
        if (extra.length) merged = [...baseList, ...extra];
      }
      return gdrive ? gdrive.decorateTasks(merged) : merged;
    }

    function projectStrictMcpTask(t) {
      if (!t || typeof t !== 'object') return t;
      const status = t.status === 'completed' ? 'done' : (t.status === 'canceled' ? 'cancelled' : (t.status || 'queued'));
      const safeMediaParams = (t.mediaParams && typeof t.mediaParams === 'object') ? { ...t.mediaParams } : undefined;
      if (safeMediaParams) {
        delete safeMediaParams.accountId;
        delete safeMediaParams.accountName;
        delete safeMediaParams.accountLabel;
        delete safeMediaParams.localFile;
        delete safeMediaParams.file;
        delete safeMediaParams.filePath;
        delete safeMediaParams.outputPath;
        delete safeMediaParams.projectUrl;
        delete safeMediaParams.projectTitle;
      }
      const isFail = status === 'failed' || status === 'error' || status === 'crash_uncertain' || Boolean(t.errorCategory);
      const errCat = t.errorCategory || (status === 'crash_uncertain' ? 'crash_uncertain' : (isFail ? 'unknown' : undefined));
      const safeErrMsg = errCat ? (SAFE_ERROR_MESSAGES[errCat] || SAFE_ERROR_MESSAGES.unknown) : undefined;
      const retryable = status === 'crash_uncertain'
        ? false
        : (t.retryableByAi !== undefined ? Boolean(t.retryableByAi) : (errCat ? errCat !== 'policy_violation' : undefined));

      return {
        id: t.id || '',
        platform: t.platform || '',
        mediaType: t.mediaType || '',
        ...(safeMediaParams ? { mediaParams: safeMediaParams } : {}),
        ...(t.module !== undefined ? { module: t.module } : {}),
        ...(t.model !== undefined ? { model: t.model } : {}),
        ...(t.resolution !== undefined ? { resolution: t.resolution } : {}),
        ...(t.aspect !== undefined ? { aspect: t.aspect } : {}),
        ...(t.mode !== undefined ? { mode: t.mode } : {}),
        batchId: t.batchId ?? null,
        batchName: scrubRemoteText(t.batchName || ''),
        productId: t.productId ?? null,
        productName: scrubRemoteText(t.productName || ''),
        segNo: t.segNo ?? 1,
        copy: t.copy ?? 1,
        version: t.version ?? 1,
        status,
        ...(status === 'crash_uncertain' ? { statusLabel: '中断待确认', crashUncertain: true, needsConfirmation: true } : {}),
        prompt: scrubRemoteText(t.prompt || ''),
        ...(errCat ? { errorCategory: errCat } : {}),
        ...(safeErrMsg ? { errorMessage: safeErrMsg } : {}),
        ...(t.pointsCharged !== undefined ? { pointsCharged: Boolean(t.pointsCharged) } : {}),
        ...(retryable !== undefined ? { retryableByAi: retryable } : {}),
        createdAt: Number(t.createdAt || 0),
        updatedAt: Number(t.updatedAt || 0),
        startedAt: Number(t.startedAt || 0),
        doneAt: Number(t.doneAt || 0),
        durationMs: Number(t.durationMs || 0),
        formattedDoneAt: String(t.formattedDoneAt || ''),
        deliveryMode: String(t.deliveryMode || ''),
        cloudOnly: Boolean(t.cloudOnly),
        directCloud: Boolean(t.directCloud),
        cloudVideoUrl: String(t.cloudVideoUrl || ''),
        ...(t.videoUrl && !t.cloudVideoUrl ? { videoUrl: String(t.videoUrl) } : {}),
        ...(t.imageUrl ? { imageUrl: String(t.imageUrl) } : {}),
        ...(t.proxyVideoUrl ? { proxyVideoUrl: String(t.proxyVideoUrl) } : {}),
        hasVideoUrl: Boolean(t.hasVideoUrl || t.videoUrl || t.cloudVideoUrl),
        driveStatus: String(t.driveStatus || ''),
        driveProgress: Number(t.driveProgress || 0),
        driveViewUrl: String(t.driveViewUrl || ''),
        driveDownloadUrl: String(t.driveDownloadUrl || ''),
        driveFolderUrl: String(t.driveFolderUrl || '')
      };
    }

    async function formatTaskForAi(t, resolveLocal = true, resolvedCache = null, isMcpStrict = false) {
      const rawFile = t.file || t.filePath || '';
      let localFile = rawFile;
      let fileExists = false;
      if (rawFile && resolveLocal && !isMcpStrict) {
        const r = (resolvedCache && resolvedCache.has(rawFile))
          ? resolvedCache.get(rawFile)
          : await hostCall(`/internal/resolve-video?path=${encodeURIComponent(rawFile)}`, 'GET', null, 5000).catch(() => null);
        if (r && r.exists && r.path) {
          localFile = r.path;
          fileExists = true;
        }
      }
      const decorated = gdrive ? gdrive.decorateTask(t) : t;
      const statusNorm = decorated.status === 'completed' ? 'done' : decorated.status;
      const failMeta = (statusNorm === 'failed' || decorated.status === 'error' || decorated.error || decorated.errorCategory)
        ? classifyTaskFailure(decorated)
        : null;
      const rawPlat = String(decorated.platform || '').toLowerCase();
      const plat = (rawPlat === 'muse' ? 'muses' : (rawPlat === 'muse_image' ? 'muses_image' : rawPlat))
        || (String(decorated.id || '').startsWith('cb-') ? 'colab'
          : String(decorated.id || '').startsWith('dola_') ? 'dola'
            : String(decorated.id || '').startsWith('rh-') ? 'runninghub'
              : String(decorated.id || '').startsWith('nb_') ? 'nanobanana'
                : String(decorated.id || '').startsWith('gpt_') ? 'gpt'
                  : String(decorated.id || '').startsWith('hf_') ? 'higgsfield'
                    : String(decorated.id || '').startsWith('dm_') ? 'dreamina'
                      : String(decorated.id || '').startsWith('heygen_') ? 'heygen'
                        : String(decorated.id || '').startsWith('muses_img_') ? 'muses_image'
                          : String(decorated.id || '').startsWith('muses_') ? 'muses'
                            : String(decorated.id || '').startsWith('fp_') ? 'flow_paid'
                              : String(decorated.id || '').startsWith('vids_') ? 'vids'
                                : 'flow');
      const isMuses = plat === 'muses';
      const isMusesImage = plat === 'muses_image';
      const isHeyGen = plat === 'heygen';
      const isFlowPaid = plat === 'flow_paid';
      const isCrashUncertain = statusNorm === 'crash_uncertain';
      const mediaType = decorated.mediaType
        || ((plat === 'nanobanana' || plat === 'gpt' || plat === 'muses_image') ? 'image'
          : ((plat === 'gemini_tts' || plat === 'elevenlabs' || plat === 'tts') ? 'audio' : 'video'));
      const rawDurVal = decorated.durationSec ?? decorated.audioDurationSec ?? decorated.duration ?? decorated.settings?.duration;
      const parsedDurSec = typeof rawDurVal === 'number'
        ? (Number.isFinite(rawDurVal) && rawDurVal > 0 ? rawDurVal : undefined)
        : (() => {
            const m = /([0-9]+(?:\.[0-9]+)?)/.exec(String(rawDurVal || ''));
            return m ? Number(m[1]) : undefined;
          })();
      const mediaParams = {
        mediaType,
        platform: plat,
        module: decorated.module || decorated.settings?.module || '',
        mode: decorated.mode || decorated.settings?.mode || '',
        model: decorated.settings?.model || decorated.model || '',
        aspect: decorated.settings?.aspect || decorated.aspect || decorated.aspectRatio || '',
        resolution: decorated.settings?.resolution || decorated.resolution || '',
        ...(parsedDurSec !== undefined ? { durationSec: parsedDurSec } : {}),
        ...(decorated.fps || decorated.settings?.fps ? { fps: Number(decorated.fps || decorated.settings?.fps) } : {}),
        ...(decorated.voice || decorated.voiceId || decorated.settings?.voice ? { voice: decorated.voice || decorated.voiceId || decorated.settings?.voice } : {}),
        ...(decorated.speed !== undefined ? { speed: Number(decorated.speed) } : {}),
        ...(decorated.unlimited !== undefined || decorated.settings?.unlimited !== undefined
          ? { unlimited: Boolean(decorated.unlimited !== undefined ? decorated.unlimited : decorated.settings?.unlimited) }
          : {}),
        ...(isHeyGen ? { expressiveMotion: decorated.expressiveMotion !== undefined ? Boolean(decorated.expressiveMotion) : true } : {}),
        imageCount: Array.isArray(decorated.imageIds) ? decorated.imageIds.filter(Boolean).length : (decorated.imageId || decorated.startImageId ? 1 : 0),
        hasAudio: Boolean(decorated.audioId || decorated.audioAsset || decorated.audioUrl || decorated.audioDurationSec)
      };
      const startedAt = Number(decorated.startedAt || t.startedAt || 0);
      const doneAt = Number(decorated.doneAt || decorated.completedAt || t.doneAt || t.completedAt || 0);
      const genMs = Number(decorated.genMs || t.genMs || 0);
      const durationMs = (statusNorm === 'done' && doneAt >= startedAt && startedAt > 0)
        ? (doneAt - startedAt)
        : (genMs > 0 ? genMs : 0);
      let formattedDoneAt = '';
      if (doneAt > 0) {
        const d = new Date(doneAt);
        if (!Number.isNaN(d.getTime())) {
          const pad = n => String(n).padStart(2, '0');
          formattedDoneAt = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
        }
      }
      const out = {
        id: decorated.id,
        platform: plat,
        mediaType,
        mediaParams,
        module: decorated.module || undefined,
        model: decorated.settings?.model || decorated.model || undefined,
        unlimited: decorated.unlimited !== undefined ? !!decorated.unlimited : (decorated.settings?.unlimited !== undefined ? !!decorated.settings.unlimited : undefined),
        resolution: decorated.settings?.resolution || decorated.resolution || undefined,
        aspect: decorated.settings?.aspect || decorated.aspect || undefined,
        ...(isMuses ? {
          duration: decorated.durationSec ?? decorated.duration ?? decorated.settings?.duration ?? 10,
          videoUrl: decorated.videoUrl || decorated.cloudVideoUrl || '',
          file: rawFile || '',
          accountId: decorated.accountId || '',
          accountLabel: decorated.accountLabel || decorated.accountName || '',
          note: decorated.note || decorated.stage || ''
        } : {}),
        ...(isHeyGen ? {
          mode: decorated.mode || 'standard',
          expressiveMotion: decorated.expressiveMotion !== undefined ? Boolean(decorated.expressiveMotion) : true,
          ...(decorated.audioDurationSec !== undefined ? { audioDurationSec: decorated.audioDurationSec } : {}),
          videoUrl: decorated.videoUrl || decorated.cloudVideoUrl || '',
          file: rawFile || '',
          accountId: decorated.accountId || '',
          accountLabel: decorated.accountLabel || decorated.accountName || '',
          note: decorated.note || decorated.stage || ''
        } : {}),
        ...(isMusesImage ? {
          mode: decorated.mode || 'text_to_image',
          imageUrl: decorated.imageUrl || decorated.outputUrl || decorated.cloudVideoUrl || '',
          file: rawFile || '',
          accountId: decorated.accountId || '',
          accountLabel: decorated.accountLabel || decorated.accountName || '',
          note: decorated.note || decorated.stage || ''
        } : {}),
        ...(isFlowPaid ? {
          projectUrl: decorated.projectUrl || '',
          projectTitle: decorated.projectTitle || ''
        } : {}),
        batchId: decorated.batchId || decorated.productId || null,
        batchName: decorated.batchName || decorated.productName || '',
        productId: decorated.productId || null,
        productName: decorated.productName || '',
        segNo: decorated.segNo || decorated.segIndex || 1,
        copy: decorated.copy || 1,
        version: decorated.version || 1,
        status: statusNorm,
        ...(isCrashUncertain ? { statusLabel: '中断待确认', crashUncertain: true, needsConfirmation: true } : {}),
        rawStatus: decorated.status,
        stage: decorated.stage || decorated.note || (isCrashUncertain ? '中断待确认（重启前可能已提交，请核对后手动确认重试）' : ''),
        prompt: decorated.prompt || '',
        accountName: decorated.accountName || decorated.accountLabel || '',
        error: decorated.error || '',
        errorCode: decorated.errorCode || undefined,
        assistantText: decorated.assistantText || undefined,
        errorCategory: failMeta ? failMeta.errorCategory : (isCrashUncertain ? 'crash_uncertain' : undefined),
        pointsCharged: failMeta ? failMeta.pointsCharged : undefined,
        retryableByAi: isCrashUncertain ? false : (failMeta ? failMeta.retryableByAi : undefined),
        createdAt: decorated.createdAt || 0,
        updatedAt: decorated.updatedAt || 0,
        startedAt,
        doneAt,
        durationMs,
        formattedDoneAt,
        autoSendToReview: Boolean(decorated.autoSendToReview ?? t.autoSendToReview),
        localFile: localFile || '',
        relativeFile: rawFile || '',
        fileExists,
        deliveryMode: decorated.deliveryMode || 'local',
        cloudOnly: !!decorated.cloudOnly,
        directCloud: !!decorated.directCloud,
        cloudVideoUrl: decorated.cloudVideoUrl || '',
        hasVideoUrl: Boolean(decorated.videoUrl || decorated.outputUrl),
        driveStatus: decorated.driveStatus || '',
        driveProgress: decorated.driveProgress || 0,
        driveViewUrl: decorated.driveViewUrl || '',
        driveDownloadUrl: decorated.driveDownloadUrl || '',
        driveFolderUrl: decorated.driveFolderUrl || '',
        drivePath: decorated.drivePath || '',
        mirrorPath: decorated.mirrorPath || '',
        driveError: decorated.driveError || ''
      };
      return isMcpStrict ? projectStrictMcpTask(out) : out;
    }

    function buildVirtualAccountMap(st = {}, rhState = null, musesState = null, flowPaidState = null, vidsState = null, heygenState = null) {
      const flowIds = Object.entries(st.accounts || {})
        .filter(([, a]) => a && a.enabled !== false)
        .map(([id]) => id)
        .sort();
      const colabIds = (st.colab?.accounts || [])
        .filter(a => a && a.enabled)
        .map(a => a.id)
        .filter(Boolean)
        .sort();
      const dolaIds = (st.dolaAccounts || [])
        .filter(a => a && a.enabled !== false)
        .map(a => a.id)
        .filter(Boolean)
        .sort();
      const gptIds = Object.entries(st.gptAccounts || {})
        .filter(([, a]) => a && a.enabled !== false)
        .map(([id]) => id)
        .sort();
      const rhFreeOn = root.BAM_FEATURES?.runninghubFree !== false;
      const rhSel = new Set(rhFreeOn ? (rhState?.selectedAccounts || []) : (rhState?.selectedAccountsCredits || []));
      const rhHasSel = rhFreeOn ? (rhState?.hasSelected || rhSel.size > 0) : (rhState?.hasSelectedCredits || rhSel.size > 0);
      const isRhSel = (id, a) => rhHasSel
        ? rhSel.has(id)
        : (rhFreeOn ? a?.selected !== false : (a?.selectedCredits !== undefined ? a?.selectedCredits !== false : a?.selected !== false));
      const rhIds = Object.entries(rhState?.accounts || {})
        .filter(([id, a]) => a && isRhSel(id, a))
        .map(([id]) => id)
        .sort();
      const hfRaw = st.hfAccounts;
      const hfArr = Array.isArray(hfRaw) ? hfRaw.filter(Boolean) : Object.entries(hfRaw || {}).map(([id, a]) => ({ id, ...(a || {}) }));
      const hfIds = root.BAM_FEATURES?.higgsfield !== false
        ? [...new Set(hfArr.filter(a => a && a.enabled !== false && a.id).map(a => a.id))].sort()
        : [];
      const dmRaw = st.dmAccounts;
      const dmArr = Array.isArray(dmRaw) ? dmRaw.filter(Boolean) : Object.entries(dmRaw || {}).map(([id, a]) => ({ id, ...(a || {}) }));
      const dmIds = root.BAM_FEATURES?.dreamina !== false
        ? [...new Set(dmArr.filter(a => a && a.enabled !== false && a.id).map(a => a.id))].sort()
        : [];
      const musesRaw = musesState?.accounts ?? st.muses?.accounts ?? st.musesAccounts;
      const musesArr = Array.isArray(musesRaw) ? musesRaw.filter(Boolean) : Object.entries(musesRaw || {}).map(([id, a]) => ({ id, ...(a || {}) }));
      const musesIds = [...new Set(musesArr.filter(a => a && a.enabled !== false && a.id).map(a => a.id))].sort();
      const fpRaw = flowPaidState?.accounts ?? st.flowPaidAccounts ?? st.flowPaid?.accounts;
      const fpArr = Array.isArray(fpRaw) ? fpRaw.filter(Boolean) : Object.entries(fpRaw || {}).map(([id, a]) => ({ id, ...(a || {}) }));
      const fpIds = [...new Set(fpArr.filter(a => a && a.enabled !== false && a.id).map(a => a.id))].sort();
      const vidsRaw = vidsState?.accounts ?? st.vidsAccounts ?? st.vids?.accounts;
      const vidsArr = Array.isArray(vidsRaw) ? vidsRaw.filter(Boolean) : Object.entries(vidsRaw || {}).map(([id, a]) => ({ id, ...(a || {}) }));
      const vidsIds = [...new Set(vidsArr.filter(a => a && a.enabled !== false && a.id).map(a => a.id))].sort();
      const heygenRaw = heygenState?.accounts ?? st.heygen?.accounts ?? st.heygenAccounts;
      const heygenArr = Array.isArray(heygenRaw) ? heygenRaw.filter(Boolean) : Object.entries(heygenRaw || {}).map(([id, a]) => ({ id, ...(a || {}) }));
      const heygenIds = [...new Set(heygenArr.filter(a => a && a.enabled !== false && a.id).map(a => a.id))].sort();
      const v2r = Object.assign(Object.create(null), { flow: new Map(), flow_paid: new Map(), vids: new Map(), colab: new Map(), dola: new Map(), gpt: new Map(), runninghub: new Map(), higgsfield: new Map(), dreamina: new Map(), muses: new Map(), heygen: new Map() });
      const r2v = Object.assign(Object.create(null), { flow: new Map(), flow_paid: new Map(), vids: new Map(), colab: new Map(), dola: new Map(), gpt: new Map(), runninghub: new Map(), higgsfield: new Map(), dreamina: new Map(), muses: new Map(), heygen: new Map() });
      flowIds.forEach((id, i) => { const v = `flow_${i + 1}`; v2r.flow.set(v, id); r2v.flow.set(id, { vid: v, label: `Flow 账号 #${i + 1}` }); });
      fpIds.forEach((id, i) => { const v = `flow_paid_${i + 1}`; v2r.flow_paid.set(v, id); r2v.flow_paid.set(id, { vid: v, label: `Flow付费 账号 #${i + 1}` }); });
      vidsIds.forEach((id, i) => { const v = `vids_${i + 1}`; v2r.vids.set(v, id); r2v.vids.set(id, { vid: v, label: `Google Vids 账号 #${i + 1}` }); });
      colabIds.forEach((id, i) => { const v = `colab_${i + 1}`; v2r.colab.set(v, id); r2v.colab.set(id, { vid: v, label: `Colab 账号 #${i + 1}` }); });
      dolaIds.forEach((id, i) => { const v = `dola_${i + 1}`; v2r.dola.set(v, id); r2v.dola.set(id, { vid: v, label: `Dola 账号 #${i + 1}` }); });
      gptIds.forEach((id, i) => { const v = `gpt_${i + 1}`; v2r.gpt.set(v, id); r2v.gpt.set(id, { vid: v, label: `ChatGPT 账号 #${i + 1}` }); });
      rhIds.forEach((id, i) => { const v = `rh_${i + 1}`; v2r.runninghub.set(v, id); r2v.runninghub.set(id, { vid: v, label: `RunningHub 账号 #${i + 1}` }); });
      hfIds.forEach((id, i) => { const v = `hf_${i + 1}`; v2r.higgsfield.set(v, id); r2v.higgsfield.set(id, { vid: v, label: `Higgsfield 账号 #${i + 1}` }); });
      dmIds.forEach((id, i) => { const v = `dm_${i + 1}`; v2r.dreamina.set(v, id); r2v.dreamina.set(id, { vid: v, label: `Dreamina 账号 #${i + 1}` }); });
      musesIds.forEach((id, i) => { const v = `muses_${i + 1}`; v2r.muses.set(v, id); r2v.muses.set(id, { vid: v, label: `Muses 账号 #${i + 1}` }); });
      heygenIds.forEach((id, i) => { const v = `heygen_${i + 1}`; v2r.heygen.set(v, id); r2v.heygen.set(id, { vid: v, label: `HeyGen 账号 #${i + 1}` }); });
      return { v2r, r2v };
    }

    async function handleStatus(isRemote = false, isMcpStrict = isRemote) {
      const strictMode = Boolean(isMcpStrict || isRemote);
      const [st, rhState, musesState, flowPaidState, vidsState, heygenState, musesImageState, engSnap, driveCfg, museState, ltState, boot, elState] = await Promise.all([
        taskDispatch({ op: 'state' }),
        runningHub ? runningHub.dispatch({ op: 'state' }).catch(() => null) : Promise.resolve(null),
        getMusesStateSafe(),
        getFlowPaidStateSafe(),
        getVidsStateSafe(),
        getHeyGenStateSafe(),
        getMusesImageStateSafe(),
        (isRemote || strictMode) ? Promise.resolve(null) : engine.dispatch({ type: 'snapshot' }).catch(() => null),
        (isRemote || strictMode) ? Promise.resolve(null) : (gdrive ? gdrive.publicConfig() : Promise.resolve(null)),
        (museBridge && !strictMode) ? museBridge.dispatch({ op: 'state' }).catch(() => null) : Promise.resolve(null),
        (longTasks && !strictMode) ? longTasks.listJobs({ limit: 10 }, isRemote).catch(() => null) : Promise.resolve(null),
        (isRemote || strictMode || bootInfo?.ok) ? Promise.resolve(bootInfo) : hostCall('/internal/bootstrap').catch(() => null),
        (strictMode && elevenLabs) ? elevenLabs.dispatch({ op: 'state' }).catch(() => null) : Promise.resolve(null)
      ]);
      if (boot?.ok) bootInfo = boot;

      const nowMs = Date.now();
      const vmap = buildVirtualAccountMap(st, rhState, musesState, flowPaidState, vidsState, heygenState);
      const flowAccounts = Object.entries(st.accounts || {}).map(([id, a]) => ({ id, ...a }));
      const flowEnabled = flowAccounts.filter(a => a.enabled !== false);
      const flowHealthy = flowEnabled.filter(a => a.status === 'ok' || a.busy);
      const flowCredits = flowHealthy.reduce((sum, a) => sum + (Number.isFinite(a.credits) ? a.credits : (st.dailyCredits || 50)), 0);

      const colabAccs = st.colab?.accounts || [];
      const colabEnabled = colabAccs.filter(a => a.enabled);
      const dolaAccs = st.dolaAccounts || [];
      const dolaEnabled = dolaAccs.filter(a => a.enabled !== false);
      const gptAccs = Object.values(st.gptAccounts || {});
      const gptEnabled = gptAccs.filter(a => a && a.enabled !== false);
      const gptReady = gptEnabled.filter(a => a.loggedIn && !['attention', 'unusual', 'loginFailed', 'bad', 'disabled'].includes(a.status));
      const rhAccs = Object.entries(rhState?.accounts || {}).map(([id, a]) => ({ id, ...a }));
      const rhFreeOn = root.BAM_FEATURES?.runninghubFree !== false;
      const rhSel = new Set(rhFreeOn ? (rhState?.selectedAccounts || []) : (rhState?.selectedAccountsCredits || []));
      const rhHasSel = rhFreeOn ? (rhState?.hasSelected || rhSel.size > 0) : (rhState?.hasSelectedCredits || rhSel.size > 0);
      const isRhSel = a => rhHasSel
        ? rhSel.has(a.id)
        : (rhFreeOn ? a.selected !== false : (a.selectedCredits !== undefined ? a.selectedCredits !== false : a.selected !== false));
      const rhSelectedAccs = rhAccs.filter(isRhSel);
      const rhSelectedCount = rhSelectedAccs.length;
      const rhReadyAccs = rhSelectedAccs.filter(a => a.status === 'ok' || a.loggedIn);
      const rhReady = (isRemote ? rhReadyAccs : rhAccs.filter(a => a.status === 'ok' || a.loggedIn)).length;
      const rhEnabledPoints = rhReadyAccs.reduce((sum, a) => sum + (Number.isFinite(a.points) ? a.points : 0), 0);
      const rhPoints = isRemote ? rhEnabledPoints : rhAccs.filter(a => a.status === 'ok' || a.loggedIn).reduce((sum, a) => sum + (Number.isFinite(a.points) ? a.points : 0), 0);
      const hfAccs = Array.isArray(st.hfAccounts)
        ? st.hfAccounts
        : Object.entries(st.hfAccounts || {}).map(([id, a]) => ({ id, ...(a || {}) }));
      const hfEnabled = hfAccs.filter(a => a && a.enabled !== false);
      const hfExhausted = (isRemote ? hfEnabled : hfAccs).filter(a => a && (a.exhausted || a.status === 'exhausted'));
      const hfReady = hfEnabled.filter(a => !a.exhausted && a.status === 'ready');
      const hfFreeTotal = hfReady.reduce((sum, a) => sum + (Number.isFinite(Number(a.freeRemaining)) ? Number(a.freeRemaining) : 1), 0);
      let dmRaw = st.dmAccounts;
      let dmRunningFlag = st.dmRunning;
      if (root.BAM_FEATURES?.dreamina !== false && dmRaw === undefined && dmTasks) {
        const dmState = await dmTasks.dispatch({ op: 'state' }).catch(() => null);
        if (dmState) {
          dmRaw = dmState.accounts;
          if (dmRunningFlag === undefined) dmRunningFlag = dmState.running;
        }
      }
      const dmAccs = Array.isArray(dmRaw)
        ? dmRaw.filter(Boolean)
        : Object.entries(dmRaw || {}).map(([id, a]) => ({ id, ...(a || {}) }));
      const dmEnabled = dmAccs.filter(a => a && a.enabled !== false);
      const dmReady = dmEnabled.filter(a => a.status === 'ready');
      const dmUnlimitedReady = dmEnabled.filter(a => a.status === 'ready' && a.hasUnlimited !== false);
      const dmCreditsOnly = dmEnabled.filter(a => a.status === 'credits_only');
      const dmTotalCredits = (isRemote ? [...dmReady, ...dmCreditsOnly] : dmAccs.filter(a => a && (a.status === 'ready' || a.status === 'credits_only'))).reduce((sum, a) => sum + (Number.isFinite(Number(a?.totalCredits)) ? Number(a.totalCredits) : 0), 0);

      const musesRawAccs = musesState?.accounts ?? st.muses?.accounts ?? st.musesAccounts;
      const musesAccs = Array.isArray(musesRawAccs)
        ? musesRawAccs.filter(Boolean)
        : Object.entries(musesRawAccs || {}).map(([id, a]) => ({ id, ...(a || {}) }));
      const musesEnabled = musesAccs.filter(a => a && a.enabled !== false);
      const musesReady = musesEnabled.filter(a => {
        const vcd = Number(a.videoCooldownUntil || a.cooldownUntil || 0);
        const stOk = a.status === 'ready' || (a.status === 'cooldown' && vcd <= nowMs);
        return stOk && !(vcd > nowMs);
      });
      const musesBusy = (isRemote ? musesEnabled : musesAccs).filter(a => a && (a.busy || a.status === 'busy'));

      const fpRawAccs = flowPaidState?.accounts ?? st.flowPaidAccounts ?? st.flowPaid?.accounts;
      const fpAccs = Array.isArray(fpRawAccs)
        ? fpRawAccs.filter(Boolean)
        : Object.entries(fpRawAccs || {}).map(([id, a]) => ({ id, ...(a || {}) }));
      const fpEnabled = fpAccs.filter(a => a && a.enabled !== false);
      const fpReadyZero = fpEnabled.filter(a =>
        !['noAccess', 'loginFailed', 'signedOut', 'attention', 'bad', 'failed'].includes(a.status)
        && a.hasLowerPriority !== false
        && (a.zeroCreditConfirmed !== false)
      );
      const fpStateTasks = Array.isArray(flowPaidState?.tasks) ? flowPaidState.tasks : [];

      const vidsRawAccs = vidsState?.accounts ?? st.vidsAccounts ?? st.vids?.accounts;
      const vidsAccs = Array.isArray(vidsRawAccs)
        ? vidsRawAccs.filter(Boolean)
        : Object.entries(vidsRawAccs || {}).map(([id, a]) => ({ id, ...(a || {}) }));
      const vidsEnabled = vidsAccs.filter(a => a && a.enabled !== false);
      const vidsIsExhausted = a => {
        if (!a) return false;
        if (a.quotaExhausted === true || a.state === 'quota' || a.status === 'quota') return true;
        if (a.remainingSeconds !== undefined && a.remainingSeconds !== null && Number.isFinite(Number(a.remainingSeconds))) {
          return Number(a.remainingSeconds) < 3;
        }
        return false;
      };
      const vidsQuotaExhausted = (isRemote ? vidsEnabled : vidsAccs).filter(vidsIsExhausted);
      const vidsReady = vidsEnabled.filter(a =>
        a
        && !vidsIsExhausted(a)
        && (a.status === 'ok' || a.state === 'healthy' || a.busy)
      );
      const vidsTotalRemainingSeconds = vidsReady.reduce((sum, a) => {
        const r = (a && a.remainingSeconds !== undefined && a.remainingSeconds !== null && Number.isFinite(Number(a.remainingSeconds)))
          ? Math.max(0, Math.floor(Number(a.remainingSeconds)))
          : 0;
        return sum + r;
      }, 0);
      const vidsStateTasks = Array.isArray(vidsState?.tasks) ? vidsState.tasks : [];

      const heygenRawAccs = heygenState?.accounts ?? st.heygen?.accounts ?? st.heygenAccounts;
      const heygenAccs = Array.isArray(heygenRawAccs)
        ? heygenRawAccs.filter(Boolean)
        : Object.entries(heygenRawAccs || {}).map(([id, a]) => ({ id, ...(a || {}) }));
      const heygenEnabled = heygenAccs.filter(a => a && a.enabled !== false);
      const hgRemOf = a => (a.quotaRemaining !== undefined && a.quotaRemaining !== null && Number.isFinite(Number(a.quotaRemaining)))
        ? Math.max(0, Number(a.quotaRemaining))
        : Math.max(0, Number(a.quotaLimit ?? 3) - Number(a.quotaUsed ?? 0));
      const hgIsReady = a => {
        const cd = Number(a.cooldownUntil || 0);
        const stOk = a.status === 'ready' || (a.status === 'cooldown' && cd <= nowMs);
        return stOk && !(cd > nowMs) && hgRemOf(a) > 0;
      };
      const heygenReady = heygenEnabled.filter(hgIsReady);
      const heygenBusy = (isRemote ? heygenEnabled : heygenAccs).filter(a => a && (a.busy || a.status === 'busy'));
      const heygenTotalQuotaRemaining = heygenEnabled
        .filter(a => hgIsReady(a) || Boolean(a.busy || a.status === 'busy'))
        .reduce((sum, a) => sum + hgRemOf(a), 0);
      const heygenStateTasks = Array.isArray(heygenState?.tasks) ? heygenState.tasks : [];

      const musesImgRawAccs = musesImageState?.accounts ?? musesRawAccs;
      const musesImgAccs = Array.isArray(musesImgRawAccs)
        ? musesImgRawAccs.filter(Boolean)
        : Object.entries(musesImgRawAccs || {}).map(([id, a]) => ({ id, ...(a || {}) }));
      const musesImgEnabled = musesImgAccs.filter(a => a && a.enabled !== false);
      const musesImgReady = musesImgEnabled.filter(a => {
        const icd = Number(a.imageCooldownUntil || 0);
        const stOk = a.status === 'ready' || (a.status === 'cooldown' && icd <= nowMs);
        return stOk && !(icd > nowMs);
      });
      const musesImgStateTasks = Array.isArray(musesImageState?.tasks) ? musesImageState.tasks : [];

      const baseRawTasks = Array.isArray(st.tasks) ? st.tasks : [];
      const musesStateTasks = Array.isArray(musesState?.tasks) ? musesState.tasks : [];
      const extraStateTasks = [...musesStateTasks, ...fpStateTasks, ...vidsStateTasks, ...heygenStateTasks, ...musesImgStateTasks];
      let mergedRawTasks = baseRawTasks;
      if (extraStateTasks.length) {
        const seenIds = new Set(baseRawTasks.map(t => t && t.id).filter(Boolean));
        const extraItems = [];
        for (const t of extraStateTasks) {
          if (!t) continue;
          if (t.id) {
            if (seenIds.has(t.id)) continue;
            seenIds.add(t.id);
          }
          extraItems.push(t);
        }
        if (extraItems.length) mergedRawTasks = [...baseRawTasks, ...extraItems];
      }
      const fpRunningCount = (isRemote ? mergedRawTasks.filter(isRemoteOwned) : mergedRawTasks)
        .filter(t => (t.platform === 'flow_paid' || String(t.id || '').startsWith('fp_')) && !['queued', 'paused', 'done', 'completed', 'failed', 'cancelled', 'canceled'].includes(String(t.status || '').toLowerCase())).length;
      const vidsRunningCount = (isRemote ? mergedRawTasks.filter(isRemoteOwned) : mergedRawTasks)
        .filter(t => (t.platform === 'vids' || String(t.id || '').startsWith('vids_')) && !['queued', 'paused', 'done', 'completed', 'failed', 'cancelled', 'canceled'].includes(String(t.status || '').toLowerCase())).length;
      const allRawTasks = gdrive ? gdrive.decorateTasks(mergedRawTasks) : mergedRawTasks;
      const allTasks = isRemote ? allRawTasks.filter(isRemoteOwned) : allRawTasks;
      const inferSummaryPlatform = t => {
        const raw = String(t?.platform || '').trim().toLowerCase();
        if (raw) return raw === 'muse' ? 'muses' : (raw === 'muse_image' ? 'muses_image' : raw);
        const tid = String(t?.id || '');
        if (tid.startsWith('fp_')) return 'flow_paid';
        if (tid.startsWith('vids_')) return 'vids';
        if (tid.startsWith('cb-')) return 'colab';
        if (tid.startsWith('dola_')) return 'dola';
        if (tid.startsWith('rh-')) return 'runninghub';
        if (tid.startsWith('nb_')) return 'nanobanana';
        if (tid.startsWith('gpt_')) return 'gpt';
        if (tid.startsWith('hf_')) return 'higgsfield';
        if (tid.startsWith('dm_')) return 'dreamina';
        if (tid.startsWith('heygen_')) return 'heygen';
        if (tid.startsWith('muses_img_')) return 'muses_image';
        if (tid.startsWith('muses_')) return 'muses';
        return 'flow';
      };
      const emptyPlatCounts = () => ({ total: 0, queued: 0, running: 0, downloading: 0, done: 0, failed: 0, cancelled: 0 });
      const byPlatform = {
        flow: emptyPlatCounts(),
        flow_paid: emptyPlatCounts(),
        vids: emptyPlatCounts(),
        muses: emptyPlatCounts(),
        muses_image: emptyPlatCounts(),
        heygen: emptyPlatCounts(),
        colab: emptyPlatCounts(),
        runninghub: emptyPlatCounts(),
        dreamina: emptyPlatCounts(),
        dola: emptyPlatCounts(),
        higgsfield: emptyPlatCounts()
      };
      const counts = { total: allTasks.length, queued: 0, running: 0, downloading: 0, done: 0, failed: 0, cancelled: 0, byPlatform };
      for (const t of allTasks) {
        const low = String(t.status || '').toLowerCase();
        const s = low === 'completed' ? 'done' : (low === 'canceled' ? 'cancelled' : low);
        const plat = inferSummaryPlatform(t);
        if (!byPlatform[plat]) byPlatform[plat] = emptyPlatCounts();
        byPlatform[plat].total++;
        if (s === 'queued' || s === 'paused') { counts.queued++; byPlatform[plat].queued++; }
        else if (s === 'downloading') { counts.downloading++; byPlatform[plat].downloading++; }
        else if (s === 'done') { counts.done++; byPlatform[plat].done++; }
        else if (s === 'failed') { counts.failed++; byPlatform[plat].failed++; }
        else if (s === 'cancelled') { counts.cancelled++; byPlatform[plat].cancelled++; }
        else { counts.running++; byPlatform[plat].running++; }
      }

      const geminiOptimizer = (gemini && typeof gemini.poolSummary === 'function') ? gemini.poolSummary() : null;

      function projectStrictMcpStatus() {
        const { elOkEnabled, elTotalRem } = computeElevenLabsQuota(elState);
        const rhStrictReady = rhReadyAccs.length;
        const dmStrictCredits = [...dmReady, ...dmCreditsOnly].reduce((sum, a) => sum + (Number.isFinite(Number(a?.totalCredits)) ? Number(a.totalCredits) : 0), 0);
        const strictPlatforms = {
          flow: {
            available: flowHealthy.length > 0 && flowCredits > 0 && !!st.settings?.running,
            availableQuota: flowCredits,
            quotaUnit: 'credits',
            models: ['Omni 1.2 Flash', 'Veo 3.1 - Lite']
          },
          flow_paid: {
            available: fpReadyZero.length > 0,
            models: ['Veo 3.1 - Lite [Lower Priority]']
          },
          vids: {
            available: vidsReady.length > 0 && vidsTotalRemainingSeconds >= 3,
            availableQuota: vidsTotalRemainingSeconds,
            quotaUnit: 'seconds',
            aspectRatios: ['9:16', '16:9']
          },
          nanobanana: {
            available: flowHealthy.length > 0,
            models: ['Nano Banana 3', 'Nano Banana 2.1', 'Nano Banana 2 Lite'],
            resolutions: ['720', '2k'],
            aspectRatios: ['16:9', '4:3', '1:1', '3:4', '9:16']
          },
          gpt: {
            available: gptReady.length > 0,
            aspectRatios: ['自动', '1:1', '2:3', '3:2', '9:16', '16:9']
          },
          runninghub: {
            available: rhStrictReady > 0 && rhEnabledPoints > 0,
            availableQuota: rhEnabledPoints,
            quotaUnit: 'points',
            modules: rhFreeOn ? ['qc_h3', 'multi', 'mv', 'inf'] : ['multi', 'mv', 'inf']
          },
          colab: {
            available: colabEnabled.length > 0,
            modules: ['multi', 'mv']
          },
          ...(root.BAM_FEATURES?.dola !== false ? {
            dola: {
              available: dolaEnabled.length > 0,
              models: ['Seedance 2.0 Fast', 'Seedance 2.0', 'Seedance 2.5']
            }
          } : {}),
          ...(root.BAM_FEATURES?.dreamina !== false ? {
            dreamina: {
              available: (dmReady.length > 0 || dmCreditsOnly.length > 0) && dmStrictCredits > 0,
              availableQuota: dmStrictCredits,
              quotaUnit: 'credits',
              models: ['seedance_26_flash', 'seedance_20_fast']
            }
          } : {}),
          ...(root.BAM_FEATURES?.higgsfield !== false ? {
            higgsfield: {
              available: hfReady.length > 0 && hfFreeTotal > 0,
              availableQuota: hfFreeTotal,
              quotaUnit: 'generations',
              models: ['happy_wan']
            }
          } : {}),
          muses: {
            available: musesReady.length > 0,
            models: ['Muse Video 2'],
            aspectRatios: ['9:16', '16:9']
          },
          muses_image: {
            available: musesImgReady.length > 0,
            modes: ['text_to_image', 'image_edit'],
            aspectRatios: ['9:16', '16:9', '1:1', '3:4', '4:3']
          },
          heygen: {
            available: heygenReady.length > 0 && heygenTotalQuotaRemaining > 0,
            availableQuota: heygenTotalQuotaRemaining,
            quotaUnit: 'videos',
            aspectRatios: ['9:16', '16:9']
          }
        };
        const strictTts = {
          elevenlabs: {
            available: elOkEnabled > 0 && elTotalRem > 0,
            availableQuota: elTotalRem,
            quotaUnit: 'chars'
          },
          gemini: {
            available: Boolean(geminiOptimizer && (geminiOptimizer.okKeys > 0 || geminiOptimizer.available))
          }
        };
        const ready = Object.values(strictPlatforms).some(p => Boolean(p?.available))
          || Boolean(strictTts.elevenlabs?.available)
          || Boolean(strictTts.gemini?.available);
        return {
          ok: true,
          online: true,
          ready,
          platforms: strictPlatforms,
          tts: strictTts
        };
      }
      if (strictMode) return projectStrictMcpStatus();
      const safeMuseBridge = museState ? (isRemote ? {
        enabled: !!museState.enabled,
        connected: !!museState.connected,
        workerOnline: Boolean(museState.connected || museState.workerOnline),
        defaultDeliveryMode: museState.defaultDeliveryMode || 'cloud'
      } : { ...museState, workerOnline: Boolean(museState.connected || museState.workerOnline) }) : null;

      const globalUi = typeof root.BAMGetGlobalUiSettings === 'function' ? root.BAMGetGlobalUiSettings() : null;
      const storedUi = (!globalUi && api?.storage?.local?.get)
        ? await api.storage.local.get(['bam_auto_send_to_review', 'bam_sidebar_cred_auto_close']).catch(() => ({}))
        : {};
      const autoSendToReview = globalUi
        ? Boolean(globalUi.autoSendToReview)
        : (storedUi?.bam_auto_send_to_review === true);
      const sidebarCredAutoClose = globalUi
        ? (globalUi.sidebarCredAutoClose !== false)
        : (storedUi?.bam_sidebar_cred_auto_close !== false);

      const colabSessions = (st.colab?.sessions || [])
        .filter(s => !isRemote || vmap.r2v.colab.has(s?.accountId))
        .map((s, idx) => ({
          accountId: isRemote ? (vmap.r2v.colab.get(s.accountId)?.vid || `colab_${idx + 1}`) : s.accountId,
          accountName: isRemote ? (vmap.r2v.colab.get(s.accountId)?.label || `Colab 账号 #${idx + 1}`) : s.accountName,
          state: s.state,
          step: s.step || ''
        }));

      return {
        ok: true,
        version: api.runtime.getManifest().version,
        variant: 'y',
        companionFor: 'new-muse',
        defaultLanguage: 'en',
        interopReady: Boolean(yCookieInterop && yPermissions),
        running: !!st.settings?.running,
        ...(!isRemote ? {
          maxConcurrency: 20,
          autoSendToReview,
          sidebarCredAutoClose
        } : {}),
        downloadDir: isRemote ? '[仅本机可见]' : (bootInfo?.downloadDir || st.settings?.downloadDir || ''),
        googleDrive: isRemote ? null : (driveCfg ? {
          enabled: driveCfg.enabled,
          autoUpload: driveCfg.autoUpload,
          configured: driveCfg.configured,
          mode: driveCfg.mode,
          rootFolder: driveCfg.rootFolder,
          localMirrorDir: driveCfg.localMirrorDir
        } : null),
        museBridge: safeMuseBridge,
        geminiOptimizer,
        longTasks: ltState ? {
          config: ltState.config,
          total: ltState.total,
          runningCount: (ltState.jobs || []).filter(j => j.status === 'running').length
        } : null,
        platforms: {
          flow: {
            ...(!isRemote ? { totalAccounts: flowAccounts.length } : {}),
            enabledAccounts: flowEnabled.length,
            healthyAccounts: flowHealthy.length,
            estimatedCredits: flowCredits,
            busyWorkers: (isRemote ? flowEnabled : flowAccounts).filter(a => a.busy).length,
            models: ['Omni 1.2 Flash', 'Veo 3.1 - Lite'],
            poolSummary: {
              total: isRemote ? flowEnabled.length : flowAccounts.length,
              enabled: flowEnabled.length,
              ready: flowHealthy.length,
              working: (isRemote ? flowEnabled : flowAccounts).filter(a => a.busy).length,
              availableQuota: flowCredits
            }
          },
          flow_paid: {
            lockedModel: 'Veo 3.1 - Lite [Lower Priority]',
            zeroCreditLocked: true,
            defaultCount: 'x1',
            concurrencyRange: [1, 5],
            defaultConcurrency: 2,
            projectModes: ['reuse', 'new'],
            running: Boolean(flowPaidState?.running ?? st.flowPaid?.running ?? true),
            totalAccounts: isRemote ? fpEnabled.length : fpAccs.length,
            enabledAccounts: fpEnabled.length,
            readyZeroCreditAccounts: fpReadyZero.length,
            runningCount: fpRunningCount
          },
          vids: {
            durations: '3~15s',
            resolution: '720p',
            countLocked: 1,
            aspectRatios: ['9:16', '16:9'],
            monthlyQuotaSeconds: 250,
            minRemainingSeconds: 3,
            totalRemainingSeconds: vidsTotalRemainingSeconds,
            running: Boolean(vidsState?.running ?? st.vids?.running ?? true),
            totalAccounts: isRemote ? vidsEnabled.length : vidsAccs.length,
            enabledAccounts: vidsEnabled.length,
            readyAccounts: vidsReady.length,
            quotaExhaustedAccounts: vidsQuotaExhausted.length,
            runningCount: vidsRunningCount,
            poolSummary: {
              total: isRemote ? vidsEnabled.length : vidsAccs.length,
              enabled: vidsEnabled.length,
              ready: vidsReady.length,
              working: vidsRunningCount,
              availableQuota: vidsTotalRemainingSeconds
            }
          },
          nanobanana: {
            sharedAccountPool: 'flow',
            independentPolling: true,
            running: !!st.nbRunning,
            ...(!isRemote ? { totalAccounts: flowAccounts.length } : {}),
            enabledAccounts: flowEnabled.length,
            healthyAccounts: flowHealthy.length,
            zeroCreditReadyAccounts: flowHealthy.filter(a => !a.busy && (a.credits ?? 0) < 6).length,
            models: ['Nano Banana 3', 'Nano Banana 2.1', 'Nano Banana 2 Lite'],
            resolutions: ['720', '2k'],
            aspectRatios: ['16:9', '4:3', '1:1', '3:4', '9:16']
          },
          colab: {
            ...(!isRemote ? { totalAccounts: colabAccs.length } : {}),
            enabledAccounts: colabEnabled.length,
            activeSessions: colabSessions,
            modules: ['multi', 'mv']
          },
          ...(root.BAM_FEATURES?.dola !== false ? {
            dola: {
              ...(!isRemote ? { totalAccounts: dolaAccs.length } : {}),
              enabledAccounts: dolaEnabled.length,
              models: ['Seedance 2.0 Fast', 'Seedance 2.0', 'Seedance 2.5']
            }
          } : {}),
          gpt: {
            sharedAccountPool: 'flow',
            independentPolling: true,
            running: !!st.gptRunning,
            ...(!isRemote ? { totalAccounts: gptAccs.length } : {}),
            enabledAccounts: gptEnabled.length,
            readyAccounts: gptReady.length,
            aspectRatios: ['自动', '1:1', '2:3', '3:2', '9:16', '16:9'],
            maxImagesPerSegment: 10,
            poolSummary: {
              total: isRemote ? gptEnabled.length : gptAccs.length,
              enabled: gptEnabled.length,
              ready: gptReady.length,
              working: (isRemote ? gptEnabled : gptAccs).filter(a => a && a.busy).length,
              availableQuota: null
            }
          },
          runninghub: {
            ...(!isRemote ? { totalAccounts: rhAccs.length, enabledPoints: rhEnabledPoints } : {}),
            selectedAccounts: rhSelectedCount,
            readyAccounts: rhReady,
            totalPoints: rhPoints,
            modules: rhFreeOn ? ['qc_h3', 'multi', 'mv', 'inf'] : ['multi', 'mv', 'inf'],
            poolSummary: {
              total: isRemote ? rhSelectedCount : rhAccs.length,
              enabled: rhSelectedCount,
              ready: rhReady,
              working: (isRemote ? rhSelectedAccs : rhAccs).filter(a => a && a.busy).length || byPlatform.runninghub.running,
              availableQuota: rhPoints
            }
          },
          ...(root.BAM_FEATURES?.dreamina !== false ? {
            dreamina: {
              running: !!dmRunningFlag,
              ...(!isRemote ? { totalAccounts: dmAccs.length } : {}),
              enabledAccounts: dmEnabled.length,
              readyAccounts: dmReady.length,
              unlimitedReadyAccounts: dmUnlimitedReady.length,
              creditsOnlyAccounts: dmCreditsOnly.length,
              totalCredits: dmTotalCredits,
              models: ['seedance_26_flash', 'seedance_20_fast'],
              defaultModel: 'seedance_26_flash',
              defaultAspect: '9:16',
              unlimitedDefault: false,
              durations: '4~30s (2.6 Flash) / 4~15s (2.0 Fast)',
              copiesRange: [1, 5],
              concurrencyRange: [1, 5],
              maxImagesPerSegment: 10,
              maxAudiosPerSegment: 5,
              poolSummary: {
                total: isRemote ? dmEnabled.length : dmAccs.length,
                enabled: dmEnabled.length,
                ready: dmReady.length,
                working: (isRemote ? dmEnabled : dmAccs).filter(a => a && (a.busy || a.status === 'busy')).length || byPlatform.dreamina.running,
                availableQuota: dmTotalCredits
              }
            }
          } : {}),
          ...(root.BAM_FEATURES?.higgsfield !== false ? {
            higgsfield: {
              running: !!st.hfRunning,
              ...(!isRemote ? { totalAccounts: hfAccs.length } : {}),
              enabledAccounts: hfEnabled.length,
              readyAccounts: hfReady.length,
              exhaustedAccounts: hfExhausted.length,
              freeRemainingTotal: hfFreeTotal,
              models: ['happy_wan'],
              maxImagesPerSegment: 10,
              maxAudiosPerSegment: 1
            }
          } : {}),
          muses: {
            running: Boolean(musesState?.running ?? st.muses?.running ?? st.settings?.running),
            ...(!isRemote ? { totalAccounts: musesAccs.length } : {}),
            enabledAccounts: musesEnabled.length,
            readyAccounts: musesReady.length,
            busyAccounts: musesBusy.length,
            models: ['Muse Video 2'],
            defaultAspect: '9:16',
            aspectRatios: ['9:16', '16:9'],
            durations: '4~30s',
            defaultDuration: 10,
            maxImagesPerSegment: 8,
            maxAudiosPerSegment: 3,
            audioFormats: ['mp3', 'wav', 'm4a', 'ogg'],
            optSupported: false,
            poolSummary: {
              total: isRemote ? musesEnabled.length : musesAccs.length,
              enabled: musesEnabled.length,
              ready: musesReady.length,
              working: musesBusy.length,
              availableQuota: null
            }
          },
          muses_image: {
            sharedAccountPool: 'muses',
            independentImageQuota: true,
            running: Boolean(musesImageState?.running ?? st.musesImage?.running ?? st.settings?.running),
            ...(!isRemote ? { totalAccounts: musesImgAccs.length } : {}),
            enabledAccounts: musesImgEnabled.length,
            readyAccounts: musesImgReady.length,
            modes: ['text_to_image', 'image_edit'],
            defaultAspect: '9:16',
            aspectRatios: ['9:16', '16:9', '1:1', '3:4', '4:3'],
            maxImagesPerSegment: 8,
            optSupported: false,
            poolSummary: {
              total: isRemote ? musesImgEnabled.length : musesImgAccs.length,
              enabled: musesImgEnabled.length,
              ready: musesImgReady.length,
              working: (isRemote ? musesImgEnabled : musesImgAccs).filter(a => a && (a.imageBusy || a.busy || a.status === 'busy')).length || byPlatform.muses_image.running,
              availableQuota: null
            }
          },
          heygen: {
            running: Boolean(heygenState?.running ?? st.heygen?.running ?? st.settings?.running),
            ...(!isRemote ? { totalAccounts: heygenAccs.length } : {}),
            enabledAccounts: heygenEnabled.length,
            readyAccounts: heygenReady.length,
            busyAccounts: heygenBusy.length,
            totalQuotaRemaining: heygenTotalQuotaRemaining,
            monthlyQuotaPerAccount: 3,
            maxAudioDurationSec: 60,
            defaultMode: 'standard',
            expressiveMotionDefault: true,
            defaultAspect: '9:16',
            aspectRatios: ['9:16', '16:9'],
            poolSummary: {
              total: isRemote ? heygenEnabled.length : heygenAccs.length,
              enabled: heygenEnabled.length,
              ready: heygenReady.length,
              working: heygenBusy.length,
              availableQuota: heygenTotalQuotaRemaining
            }
          }
        },
        containerGroups: isRemote ? [] : (engSnap?.groups || []).map(g => ({
          id: g.id,
          name: g.name,
          accountCount: (g.accounts || []).length
        })),
        tasksSummary: counts
      };
    }

    const schemaDocs = root.BAMAiModules?.createSchemaDocs?.({ api, museBridge });
    const handleGetSchema = (...args) => schemaDocs ? schemaDocs.handleGetSchema(...args) : Promise.reject(Error('schema-docs 模块未加载'));
    const handleGetAiDocs = (...args) => schemaDocs ? schemaDocs.handleGetAiDocs(...args) : Promise.reject(Error('schema-docs 模块未加载'));

    const accountsApi = root.BAMAiModules?.createAccountsApi?.({
      api, DB, flowTasks, colabTasks, dolaTasks, gptTasks, hfTasks, dmTasks, musesTasks, musesImageTasks, heygenTasks, runningHub, elevenLabs, engine, taskDispatch, dolaDispatch,
      buildVirtualAccountMap, isRemoteOwned, scrubRemoteText, pushRemoteLog, log
    });
    const FLOW_PAID_PROJECT_URL_RE = /^https:\/\/(?:flow\.google\.com|labs\.google)(?:\/.*)?\/project\/[a-zA-Z0-9_-]+/i;
    function validateFlowProjectUrl(raw) {
      const s = String(raw ?? '').trim();
      if (!s) return '';
      if (!FLOW_PAID_PROJECT_URL_RE.test(s)) {
        throw Error('projectUrl 格式无效，必须是有效的 Flow 项目链接（https://flow.google.com/project/...）');
      }
      return s.split('?')[0].replace(/\/edit\/.*$/, '');
    }

    async function formatFlowPaidAccountsList(st, flowPaidState, vmap, isRemote, includeDisabled) {
      const raw = flowPaidState?.accounts ?? st?.flowPaidAccounts ?? st?.flowPaid?.accounts;
      const arr = (Array.isArray(raw)
        ? raw.filter(Boolean)
        : Object.entries(raw || {}).map(([id, a]) => ({ id, ...(a || {}) }))
      ).filter(a => includeDisabled || a.enabled !== false);
      arr.sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
      return arr.map((a, idx) => ({
        id: isRemote ? (vmap.r2v.flow_paid?.get(a.id)?.vid || `flow_paid_${idx + 1}`) : a.id,
        name: isRemote ? (vmap.r2v.flow_paid?.get(a.id)?.label || `Flow付费 账号 #${idx + 1}`) : (a.name || a.id),
        ...(isRemote ? {} : { email: a.email || '' }),
        enabled: a.enabled !== false,
        status: a.status || 'unknown',
        hasLowerPriority: a.hasLowerPriority !== undefined ? !!a.hasLowerPriority : (a.lowerPriority !== undefined ? !!a.lowerPriority : true),
        zeroCreditConfirmed: Boolean(a.zeroCreditConfirmed ?? a.zeroCostConfirmed ?? false),
        activeCount: Number(a.activeCount || 0),
        maxConcurrency: Number(a.maxConcurrency ?? a.concurrency ?? 2),
        lastProjectUrl: a.lastProjectUrl || '',
        lastProjectTitle: a.lastProjectTitle || '',
        projectHistory: Array.isArray(a.projectHistory)
          ? a.projectHistory.slice(0, 15).map(p => ({
            url: p.url || '',
            title: p.title || '',
            lastUsedAt: Number(p.lastUsedAt || p.createdAt || 0)
          })).filter(p => p.url)
          : []
      }));
    }

    async function formatVidsAccountsList(st, vidsState, vmap, isRemote, includeDisabled) {
      const raw = vidsState?.accounts ?? st?.vidsAccounts ?? st?.vids?.accounts;
      const arr = (Array.isArray(raw)
        ? raw.filter(Boolean)
        : Object.entries(raw || {}).map(([id, a]) => ({ id, ...(a || {}) }))
      ).filter(a => includeDisabled || a.enabled !== false);
      arr.sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
      return arr.map((a, idx) => {
        const limitSeconds = Number.isFinite(Number(a.limitSeconds)) && Number(a.limitSeconds) > 0
          ? Math.floor(Number(a.limitSeconds))
          : 250;
        const remainingSeconds = (a.remainingSeconds !== undefined && a.remainingSeconds !== null && a.remainingSeconds !== '' && Number.isFinite(Number(a.remainingSeconds)))
          ? Math.max(0, Math.floor(Number(a.remainingSeconds)))
          : null;
        const usedSeconds = Number.isFinite(Number(a.usedSeconds)) && Number(a.usedSeconds) >= 0
          ? Math.floor(Number(a.usedSeconds))
          : (remainingSeconds !== null ? Math.max(0, limitSeconds - remainingSeconds) : 0);
        const resetAt = (a.resetAt !== undefined && a.resetAt !== null && Number.isFinite(Number(a.resetAt)) && Number(a.resetAt) > 0)
          ? Number(a.resetAt)
          : null;
        const quotaExhausted = Boolean(
          a.quotaExhausted === true
          || a.state === 'quota'
          || a.status === 'quota'
          || (remainingSeconds !== null && remainingSeconds < 3)
        );
        const limitClips = Number(a.limitClips || 6);
        const usedClips = Number(a.usedClips || 0);
        const remainingClips = a.remainingClips !== undefined ? Number(a.remainingClips) : Math.max(0, limitClips - usedClips);
        return {
          id: isRemote ? (vmap.r2v.vids?.get(a.id)?.vid || `vids_${idx + 1}`) : a.id,
          name: isRemote ? (vmap.r2v.vids?.get(a.id)?.label || `Google Vids 账号 #${idx + 1}`) : (a.name || a.id),
          ...(isRemote ? {} : { email: a.email || '' }),
          enabled: a.enabled !== false,
          status: a.status || 'unknown',
          remainingSeconds,
          limitSeconds,
          usedSeconds,
          resetAt,
          quotaExhausted,
          serverQuotaText: a.serverQuotaText || '',
          ...(a.via ? { via: a.via } : {}),
          usedClips,
          limitClips,
          remainingClips
        };
      });
    }

    async function handleListAccounts(query = {}, isRemote = false) {
      const rawPlat = String(query.platform || 'all').toLowerCase();
      const wantPlat = rawPlat === 'muse' ? 'muses' : rawPlat;
      const includeDisabled = !isRemote && (query.includeDisabled === '1' || query.includeDisabled === 'true' || query.includeDisabled === true);

      if (wantPlat === 'flow_paid' || wantPlat === 'vids') {
        const [st, flowPaidState, vidsState] = await Promise.all([
          taskDispatch({ op: 'state' }).catch(() => ({})),
          wantPlat === 'flow_paid' ? getFlowPaidStateSafe() : Promise.resolve(null),
          wantPlat === 'vids' ? getVidsStateSafe() : Promise.resolve(null)
        ]);
        const vmap = buildVirtualAccountMap(st, null, null, flowPaidState, vidsState);
        if (wantPlat === 'flow_paid') {
          return { ok: true, flow_paid: await formatFlowPaidAccountsList(st, flowPaidState, vmap, isRemote, includeDisabled) };
        }
        return { ok: true, vids: await formatVidsAccountsList(st, vidsState, vmap, isRemote, includeDisabled) };
      }

      const res = await accountsApi.handleListAccounts(query, isRemote);
      if (wantPlat === 'all' && res && typeof res === 'object') {
        const [st, flowPaidState, vidsState] = await Promise.all([
          taskDispatch({ op: 'state' }).catch(() => ({})),
          getFlowPaidStateSafe(),
          getVidsStateSafe()
        ]);
        const vmap = buildVirtualAccountMap(st, null, null, flowPaidState, vidsState);
        res.flow_paid = await formatFlowPaidAccountsList(st, flowPaidState, vmap, isRemote, includeDisabled);
        res.vids = await formatVidsAccountsList(st, vidsState, vmap, isRemote, includeDisabled);
      }
      return res;
    }

    async function handleAccountAction(body = {}, isRemote = false) {
      const plat = String(body.platform || '').trim().toLowerCase();
      const action = String(body.action || body.op || '').trim();
      if (plat !== 'flow_paid' && plat !== 'vids') {
        return accountsApi.handleAccountAction(body, isRemote);
      }

      const isReadOnlyCheck = action === 'check' || action === 'checkLogin' || action === 'points';
      if (isRemote && !isReadOnlyCheck) {
        throw Error(`安全拦截：远程通道禁止对 ${plat} 执行 ${action} 操作（仅允许 checkLogin/check）`);
      }

      const [st, flowPaidState, vidsState] = await Promise.all([
        taskDispatch({ op: 'state' }).catch(() => ({})),
        plat === 'flow_paid' ? getFlowPaidStateSafe() : Promise.resolve(null),
        plat === 'vids' ? getVidsStateSafe() : Promise.resolve(null)
      ]);
      const vmap = buildVirtualAccountMap(st, null, null, flowPaidState, vidsState);
      const mapVid = plat === 'flow_paid' ? vmap.v2r.flow_paid : vmap.v2r.vids;
      const rawIds = Array.isArray(body.ids) ? body.ids : (body.id ? [body.id] : []);
      const resolvedIds = rawIds.map(x => {
        const s = String(x || '').trim();
        return mapVid.get(s) || s;
      }).filter(Boolean);

      if (plat === 'flow_paid') {
        if (!flowPaidTasks) throw Error('Flow 付费模块未加载');
        const allIds = resolvedIds.length
          ? resolvedIds
          : [...mapVid.values()];
        if (action === 'enable' || action === 'disable') {
          const enabled = action === 'enable';
          if (!allIds.length) throw Error('请提供要操作的 Flow 付费账号 ids');
          for (const id of allIds) {
            await flowPaidTasks.dispatch({ op: 'enableAccount', id, enabled });
          }
          return { ok: true, platform: 'flow_paid', action, enabled, count: allIds.length };
        }
        if (action === 'checkLogin' || action === 'check' || action === 'points') {
          const r = await flowPaidTasks.dispatch({ op: 'checkAccounts', ids: allIds });
          return { ok: true, platform: 'flow_paid', action, ...(r && typeof r === 'object' ? r : { result: r }) };
        }
        if (action === 'autoLogin' || action === 'login') {
          if (!allIds.length) throw Error('请提供要自动登录的 Flow 付费账号 ids');
          const r = await flowPaidTasks.dispatch({ op: 'loginAccounts', ids: allIds });
          return { ok: true, platform: 'flow_paid', action, ...(r && typeof r === 'object' ? r : { result: r }) };
        }
        if (action === 'setConcurrency') {
          const rawVal = Number(body.concurrency ?? body.value);
          if (!Number.isFinite(rawVal) || rawVal < 1 || rawVal > 5) {
            throw Error('Flow 付费单号并发上限必须为 1~5 之间的整数');
          }
          const value = Math.max(1, Math.min(5, Math.round(rawVal)));
          if (resolvedIds.length) {
            for (const id of resolvedIds) {
              await flowPaidTasks.dispatch({ op: 'setConcurrency', id, value, concurrency: value });
            }
          } else {
            await flowPaidTasks.dispatch({ op: 'setConcurrency', value, concurrency: value });
          }
          return { ok: true, platform: 'flow_paid', action: 'setConcurrency', concurrency: value };
        }
        if (action === 'setProject') {
          if (isRemote) throw Error('安全拦截：远程通道禁止对 flow_paid 执行 setProject 操作（仅本机可用）');
          if (!allIds.length) throw Error('请提供要设置项目的 Flow 付费账号 ids');
          const projectUrl = validateFlowProjectUrl(body.projectUrl);
          if (!projectUrl) {
            throw Error('projectUrl 格式无效，必须是有效的 Flow 项目链接（https://flow.google.com/project/...）');
          }
          const projectTitle = String(body.projectTitle || '').trim();
          const results = [];
          for (const id of allIds) {
            const r = await flowPaidTasks.dispatch({ op: 'setProject', id, projectUrl, projectTitle });
            results.push(r && typeof r === 'object' ? r : { ok: true, id, projectUrl, projectTitle });
          }
          return {
            ok: true,
            platform: 'flow_paid',
            action: 'setProject',
            ...(results.length === 1 ? results[0] : {}),
            results
          };
        }
        if (action === 'newProject') {
          if (isRemote) throw Error('安全拦截：远程通道禁止对 flow_paid 执行 newProject 操作（仅本机可用）');
          if (!allIds.length) throw Error('请提供要新建项目的 Flow 付费账号 ids');
          const projectName = String(body.projectName || body.projectTitle || '').trim();
          const results = [];
          for (const id of allIds) {
            const r = await flowPaidTasks.dispatch({ op: 'newProject', id, projectName });
            results.push(r && typeof r === 'object' ? r : { ok: true, id, projectName });
          }
          return { ok: true, platform: 'flow_paid', action: 'newProject', results };
        }
        throw Error(`不支持的 Flow 付费账号操作：${action}（支持 enable / disable / checkLogin / autoLogin / setConcurrency / setProject / newProject）`);
      }

      if (!vidsTasks) throw Error('Google Vids 模块未加载');
      const allVidsIds = resolvedIds.length ? resolvedIds : [...mapVid.values()];
      if (action === 'enable' || action === 'disable') {
        const enabled = action === 'enable';
        if (!allVidsIds.length) throw Error('请提供要操作的 Google Vids 账号 ids');
        await vidsTasks.dispatch({ op: 'enableAccounts', ids: allVidsIds, enabled });
        return { ok: true, platform: 'vids', action, enabled, count: allVidsIds.length };
      }
      if (action === 'checkLogin' || action === 'check' || action === 'points') {
        const r = await vidsTasks.dispatch({ op: 'checkAccounts', ids: allVidsIds });
        return { ok: true, platform: 'vids', action, ...(r && typeof r === 'object' ? r : { result: r }) };
      }
      if (action === 'autoLogin' || action === 'login') {
        if (!allVidsIds.length) throw Error('请提供要自动登录的 Google Vids 账号 ids');
        const r = await vidsTasks.dispatch({ op: 'loginAccounts', ids: allVidsIds });
        return { ok: true, platform: 'vids', action, ...(r && typeof r === 'object' ? r : { result: r }) };
      }
      if (action === 'resetQuota' || action === 'reset') {
        if (!allVidsIds.length) throw Error('请提供要重置配额的 Google Vids 账号 ids');
        for (const id of allVidsIds) {
          await vidsTasks.dispatch({ op: 'resetQuota', id });
        }
        return { ok: true, platform: 'vids', action: 'resetQuota', count: allVidsIds.length };
      }
      throw Error(`不支持的 Google Vids 账号操作：${action}（支持 enable / disable / checkLogin / autoLogin / resetQuota）`);
    }

    const flowNbSubmitter = root.BAMAiModules?.createFlowNbSubmitter?.({
      DB, flowTasks, nbTasks, gptTasks, gdrive, museBridge, taskDispatch, fetchMediaBlob, normDurationLabel,
      resolveDeliveryMode, assertSafeDriveFolder, assertSafeRemoteBatchBody, markRemoteTaskId, pushRemoteLog, log
    });
    const submitFlowBatch = (...args) => flowNbSubmitter.submitFlowBatch(...args);
    const submitNanoBananaBatch = (...args) => flowNbSubmitter.submitNanoBananaBatch(...args);
    const submitGptBatch = (...args) => flowNbSubmitter.submitGptBatch(...args);

    const colabDolaSubmitter = root.BAMAiModules?.createColabDolaSubmitter?.({
      api, DB, colabTasks, dolaTasks, gdrive, museBridge, gemini, elevenLabs, taskDispatch,
      fetchMediaBlob, normDurationLabel, probeAudioDuration, resolveDeliveryMode, assertSafeDriveFolder, assertSafeRemoteBatchBody,
      buildVirtualAccountMap, markRemoteTaskId, pushRemoteLog, log, decodeBase64ToBytes, encodeBytesToBase64, parseWavDurationFromBytes, HOST_BASE
    });
    const synthesizeGeminiTts = (...args) => colabDolaSubmitter.synthesizeGeminiTts(...args);
    const handleTtsSynthesize = (...args) => colabDolaSubmitter.handleTtsSynthesize(...args);
    const submitColabBatch = (...args) => colabDolaSubmitter.submitColabBatch(...args);
    const submitDolaBatch = (...args) => colabDolaSubmitter.submitDolaBatch(...args);

    const rhSubmitter = root.BAMAiModules?.createRunningHubSubmitter?.({
      api, DB, rhTasks, museBridge, gdrive,
      fetchMediaBlob, probeAudioDuration, synthesizeGeminiTts,
      resolveDeliveryMode, assertSafeRemoteBatchBody,
      markRemoteTaskId, pushRemoteLog, log
    });
    async function submitRunningHubBatch(body, isRemote = false) {
      if (!rhSubmitter) throw Error('RunningHub 提交模块未加载');
      return rhSubmitter.submitRunningHubBatch(body, isRemote);
    }

    const hfSubmitter = root.BAMAiModules?.createHiggsfieldSubmitter?.({
      api, DB, hfTasks, gdrive, museBridge, taskDispatch,
      fetchMediaBlob, probeAudioDuration, synthesizeGeminiTts,
      resolveDeliveryMode, assertSafeDriveFolder, assertSafeRemoteBatchBody,
      markRemoteTaskId, pushRemoteLog, log, sniffMedia, parseWavDurationFromBytes
    });
    async function submitHiggsfieldBatch(body, isRemote = false) {
      if (root.BAM_FEATURES?.higgsfield === false) throw Error('Higgsfield 已下架');
      if (!hfSubmitter) throw Error('Higgsfield 提交模块未加载');
      return hfSubmitter.submitHiggsfieldBatch(body, isRemote);
    }

    const dreaminaSubmitter = root.BAMAiModules?.createDreaminaSubmitter?.({
      api, DB, dmTasks, gdrive, museBridge, taskDispatch,
      fetchMediaBlob, probeAudioDuration, synthesizeGeminiTts,
      resolveDeliveryMode, assertSafeDriveFolder, assertSafeRemoteBatchBody,
      markRemoteTaskId, pushRemoteLog, log, sniffMedia, parseWavDurationFromBytes
    });
    async function submitDreaminaBatch(body, isRemote = false) {
      if (root.BAM_FEATURES?.dreamina === false) throw Error('Dreamina 已下架');
      if (!dreaminaSubmitter) throw Error('Dreamina 提交模块未加载');
      return dreaminaSubmitter.submitDreaminaBatch(body, isRemote);
    }

    function extractCreatedBatchResult(res, fallbackCount = 0, fallbackBatchId = null) {
      const createdTasks = Array.isArray(res) ? res : (Array.isArray(res?.tasks) ? res.tasks : []);
      const mappedIds = createdTasks.map(t => t && t.id).filter(Boolean);
      const taskIds = mappedIds.length
        ? mappedIds
        : (Array.isArray(res?.taskIds) ? res.taskIds : (Array.isArray(res?.ids) ? res.ids : []));
      const addedCount = taskIds.length || Number(res?.added || res?.count || 0) || fallbackCount;
      const batchId = res?.batchId || createdTasks[0]?.batchId || fallbackBatchId || null;
      return { createdTasks, taskIds, addedCount, batchId };
    }

    async function submitMusesBatch(body = {}, isRemote = false) {
      if (!musesTasks) throw Error('Muses 模块未加载');
      const remoteFlag = Boolean(isRemote || (body && body.remote));
      if (remoteFlag) assertSafeRemoteBatchBody(body);
      if (body.driveFolder) assertSafeDriveFolder(body.driveFolder, 'driveFolder');

      const normMusesAspect = (raw, fallback = '9:16') => {
        const s = String(raw ?? '').trim().replace(/：/g, ':');
        if (!s) return fallback;
        const low = s.toLowerCase();
        if (s === '9:16' || s === '竖屏' || s === '竖版' || low === 'portrait') return '9:16';
        if (s === '16:9' || s === '横屏' || s === '横版' || low === 'landscape') return '16:9';
        throw Error(`不支持的 Muses 画面比例：${raw}（仅支持 9:16 / 16:9）`);
      };

      const normMusesDuration = (raw, fallback = 10) => {
        if (raw === undefined || raw === null || raw === '') return fallback;
        const s = String(raw).trim();
        if (!s) return fallback;
        const m = /^(\d+(?:\.\d+)?)\s*(?:秒|s)?$/i.exec(s);
        if (!m) throw Error(`Muses 视频时长格式无效：${raw}（需为 4~30 秒整数）`);
        const n = Math.round(Number(m[1]));
        if (!Number.isFinite(n) || n < 4 || n > 30) {
          throw Error(`Muses 视频时长必须在 4~30 秒之间（收到：${raw}）`);
        }
        return n;
      };

      const MAX_MUSES_AUDIOS = 3;
      const MAX_MUSES_AUDIO_BYTES = 20 * 1024 * 1024;

      const collectRawImages = node => {
        if (!node || typeof node !== 'object') return [];
        const out = [];
        if (Array.isArray(node.images)) {
          for (const x of node.images) {
            if (x) out.push(x);
          }
        }
        for (const k of ['image', 'imagePath', 'imageUrl', 'url', 'dataUrl', 'image1', 'image2', 'image3', 'image4', 'image5', 'image6', 'image7', 'image8']) {
          if (node[k]) out.push(node[k]);
        }
        return out;
      };

      const collectRawAudios = node => {
        if (!node || typeof node !== 'object') return [];
        const out = [];
        if (Array.isArray(node.audios)) {
          for (const x of node.audios) {
            if (x) out.push(x);
          }
        }
        for (const k of ['audio', 'audioUrl', 'audioPath', 'audio1', 'audio2', 'audio3']) {
          if (node[k]) out.push(node[k]);
        }
        return out;
      };

      const pickTtsSpec = node => (
        node && typeof node === 'object' && node.tts && typeof node.tts === 'object' && String(node.tts.text || '').trim()
          ? node.tts
          : null
      );

      const defaultAspect = normMusesAspect(body.aspect, '9:16');
      const defaultDuration = normMusesDuration(body.durationSec ?? body.duration, 10);
      const topImages = collectRawImages(body);
      const topAudios = collectRawAudios(body);
      const topTts = pickTtsSpec(body);
      const batchName = String(body.batchName || '').trim() || `Muses_${new Date().toISOString().slice(0, 10)}`;
      const batchDeliveryMode = resolveEffectiveDeliveryMode(body, remoteFlag);

      const rawSpecs = [];
      if (Array.isArray(body.products) && body.products.length) {
        for (const p of body.products) {
          if (!p || typeof p !== 'object') continue;
          const segs = Array.isArray(p.segments) && p.segments.length ? p.segments : [p];
          const pImgs = collectRawImages(p);
          const pAudios = collectRawAudios(p);
          const pTts = pickTtsSpec(p);
          const hasProductAudioOrTts = pAudios.length > 0 || Boolean(pTts);
          const inheritedProductAudios = hasProductAudioOrTts ? pAudios : topAudios;
          const inheritedProductTts = hasProductAudioOrTts ? pTts : topTts;
          for (const s of segs) {
            if (!s || typeof s !== 'object') continue;
            rawSpecs.push({
              ...s,
              name: s.name || p.name || '',
              productName: p.name || s.productName || '',
              aspect: s.aspect ?? p.aspect,
              durationSec: s.durationSec ?? s.duration ?? p.durationSec ?? p.duration,
              _inheritedImages: pImgs.length ? pImgs : topImages,
              _inheritedAudios: inheritedProductAudios,
              _inheritedTts: inheritedProductTts,
              deliveryMode: s.deliveryMode || p.deliveryMode,
              uploadToDrive: s.uploadToDrive ?? p.uploadToDrive,
              driveFolder: s.driveFolder || p.driveFolder,
              autoSendToReview: s.autoSendToReview ?? p.autoSendToReview
            });
          }
        }
      } else if (Array.isArray(body.segments) && body.segments.length) {
        for (const s of body.segments) {
          if (s && typeof s === 'object') {
            rawSpecs.push({ ...s, _inheritedImages: topImages, _inheritedAudios: topAudios, _inheritedTts: topTts });
          }
        }
      } else if (Array.isArray(body.items) && body.items.length) {
        for (const it of body.items) {
          if (it && typeof it === 'object') {
            rawSpecs.push({ ...it, _inheritedImages: topImages, _inheritedAudios: topAudios, _inheritedTts: topTts });
          }
        }
      } else if (body.prompt) {
        rawSpecs.push({ ...body, _inheritedImages: [], _inheritedAudios: [], _inheritedTts: null });
      }

      if (!rawSpecs.length) {
        throw Error('Muses 任务列表不能为空（请提供 prompt、items、segments 或 products）');
      }

      const tempImgIds = [];
      const cleanupTempImgs = async () => {
        if (!DB || typeof DB.deleteImage !== 'function') return;
        for (const id of tempImgIds) {
          await DB.deleteImage(id).catch(() => {});
        }
        tempImgIds.length = 0;
      };

      try {
        const preparedItems = [];
        for (let idx = 0; idx < rawSpecs.length; idx++) {
          const spec = rawSpecs[idx];
          const prompt = String(spec.prompt || body.prompt || '').trim();
          if (!prompt) throw Error(`第 ${idx + 1} 条 Muses 任务缺少提示词 prompt`);
          const aspect = normMusesAspect(spec.aspect, defaultAspect);
          const durationSec = normMusesDuration(spec.durationSec ?? spec.duration, defaultDuration);
          if (spec.driveFolder) assertSafeDriveFolder(spec.driveFolder, `items[${idx}].driveFolder`);

          const ownImgs = collectRawImages(spec);
          const refImgs = ownImgs.length ? ownImgs : (Array.isArray(spec._inheritedImages) ? spec._inheritedImages : []);
          if (refImgs.length > 8) {
            throw Error(`第 ${idx + 1} 条 Muses 任务参考图超过上限（最多 8 张，当前 ${refImgs.length} 张）`);
          }

          const resolvedImages = [];
          for (let j = 0; j < refImgs.length; j++) {
            const ref = refImgs[j];
            if (ref && typeof ref === 'object' && ref.id && !ref.dataUrl && !ref.url && !ref.imageUrl && !ref.path) {
              resolvedImages.push({ id: String(ref.id), name: String(ref.name || `img_${j + 1}.png`) });
              continue;
            }
            const refStr = typeof ref === 'string'
              ? ref.trim()
              : String(ref?.dataUrl || ref?.imageUrl || ref?.url || ref?.path || ref?.imagePath || ref?.data || '').trim();
            if (!refStr) continue;
            if (remoteFlag) assertSafeRemoteMediaRef(refStr, `items[${idx}].images[${j}]`);
            if (DB && typeof DB.putImage === 'function') {
              const mediaInput = (ref && typeof ref === 'object')
                ? { name: ref.name || '', url: ref.imageUrl || ref.url || '', data: ref.dataUrl || ref.data || '', path: ref.path || ref.imagePath || '' }
                : refStr;
              const stored = await fetchMediaBlob(mediaInput, 'image', { remote: remoteFlag });
              tempImgIds.push(stored.id);
              resolvedImages.push({ id: stored.id, name: stored.name });
            } else if (/^data:/i.test(refStr)) {
              resolvedImages.push({ dataUrl: refStr, name: String(ref?.name || `img_${j + 1}.png`) });
            } else {
              resolvedImages.push({ imageUrl: refStr, name: String(ref?.name || `img_${j + 1}.png`) });
            }
          }

          const ownAudios = collectRawAudios(spec);
          const ownTts = pickTtsSpec(spec);
          const hasOwnAudioOrTts = ownAudios.length > 0 || Boolean(ownTts);
          const refAudios = hasOwnAudioOrTts
            ? ownAudios
            : (Array.isArray(spec._inheritedAudios) ? spec._inheritedAudios : []);
          const effectiveTts = hasOwnAudioOrTts ? ownTts : (spec._inheritedTts || null);
          const totalAudioCount = refAudios.length + (effectiveTts ? 1 : 0);
          if (totalAudioCount > MAX_MUSES_AUDIOS) {
            throw Error(`第 ${idx + 1} 条 Muses 任务参考音频超过上限（最多 ${MAX_MUSES_AUDIOS} 个，当前 ${totalAudioCount} 个）`);
          }

          const resolvedAudios = [];
          for (let j = 0; j < refAudios.length; j++) {
            const ref = refAudios[j];
            if (ref && typeof ref === 'object' && ref.id && !ref.dataUrl && !ref.url && !ref.audioUrl && !ref.path && !ref.audioPath && !ref.data) {
              resolvedAudios.push({
                id: String(ref.id),
                name: String(ref.name || `audio_${j + 1}.wav`),
                type: String(ref.type || 'audio/wav')
              });
              continue;
            }
            const refStr = typeof ref === 'string'
              ? ref.trim()
              : String(ref?.dataUrl || ref?.audioUrl || ref?.url || ref?.path || ref?.audioPath || ref?.data || '').trim();
            if (!refStr) continue;
            if (remoteFlag) assertSafeRemoteMediaRef(refStr, `items[${idx}].audios[${j}]`);
            if (DB && typeof DB.putImage === 'function') {
              const mediaInput = (ref && typeof ref === 'object')
                ? { name: ref.name || '', url: ref.audioUrl || ref.url || '', data: ref.dataUrl || ref.data || '', path: ref.path || ref.audioPath || '' }
                : refStr;
              const stored = await fetchMediaBlob(mediaInput, 'audio', { remote: remoteFlag });
              tempImgIds.push(stored.id);
              if (stored.size > MAX_MUSES_AUDIO_BYTES) {
                throw Error(`第 ${idx + 1} 条 Muses 任务第 ${j + 1} 个参考音频超过 20MB 上限（当前 ${(stored.size / (1024 * 1024)).toFixed(2)} MB）`);
              }
              const audioMimeLow = String(stored.type || '').toLowerCase();
              const audioNameLow = String(stored.name || '').toLowerCase();
              const isSupportedAudio = /^(audio\/(mpeg|mp3|wav|x-wav|wave|mp4|x-m4a|m4a|ogg)|application\/ogg)$/.test(audioMimeLow)
                || /\.(mp3|wav|m4a|ogg)$/i.test(audioNameLow);
              if (!isSupportedAudio) {
                throw Error(`第 ${idx + 1} 条 Muses 任务第 ${j + 1} 个参考音频格式不支持（仅支持 MP3 / WAV / M4A / OGG，收到：${stored.name || stored.type}）`);
              }
              resolvedAudios.push({ id: stored.id, name: stored.name, type: stored.type || 'audio/wav' });
            } else if (/^data:/i.test(refStr)) {
              const mimeMatch = /^data:([^;,]+)/i.exec(refStr);
              resolvedAudios.push({
                dataUrl: refStr,
                name: String(ref?.name || `audio_${j + 1}.wav`),
                type: String(ref?.type || mimeMatch?.[1] || 'audio/wav')
              });
            } else {
              resolvedAudios.push({
                audioUrl: refStr,
                name: String(ref?.name || `audio_${j + 1}.wav`),
                type: String(ref?.type || 'audio/wav')
              });
            }
          }

          if (effectiveTts) {
            const ttsOut = await synthesizeGeminiTts(effectiveTts);
            if (!ttsOut?.blob || !ttsOut.blob.size) {
              throw Error(`第 ${idx + 1} 条 Muses 任务 Gemini TTS 配音生成失败`);
            }
            if (ttsOut.blob.size > MAX_MUSES_AUDIO_BYTES) {
              throw Error(`第 ${idx + 1} 条 Muses 任务 TTS 合成音频超过 20MB 上限（当前 ${(ttsOut.blob.size / (1024 * 1024)).toFixed(2)} MB）`);
            }
            const aid = `ai_tts_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
            const mime = ttsOut.mime || 'audio/wav';
            if (DB && typeof DB.putImage === 'function') {
              await DB.putImage({ id: aid, name: 'tts_audio.wav', type: mime, blob: ttsOut.blob, createdAt: Date.now() });
              tempImgIds.push(aid);
              resolvedAudios.push({ id: aid, name: 'tts_audio.wav', type: mime });
            } else {
              const bytes = new Uint8Array(await ttsOut.blob.arrayBuffer());
              resolvedAudios.push({
                dataUrl: `data:${mime};base64,${encodeBytesToBase64(bytes)}`,
                name: 'tts_audio.wav',
                type: mime
              });
            }
          }

          const itemDelivery = resolveDeliveryMode(spec) || batchDeliveryMode || '';
          const itemUploadToDrive = spec.uploadToDrive !== undefined
            ? Boolean(spec.uploadToDrive)
            : (body.uploadToDrive !== undefined ? Boolean(body.uploadToDrive) : undefined);

          preparedItems.push({
            name: String(spec.name || spec.productName || `${batchName}_${idx + 1}`).trim(),
            productName: String(spec.productName || spec.name || batchName).trim(),
            prompt,
            aspect,
            duration: durationSec,
            durationSec,
            images: resolvedImages,
            audios: resolvedAudios,
            ...(itemDelivery ? { deliveryMode: itemDelivery } : {}),
            ...(itemUploadToDrive !== undefined ? { uploadToDrive: itemUploadToDrive } : {}),
            ...(spec.driveFolder || body.driveFolder ? { driveFolder: String(spec.driveFolder || body.driveFolder || '').trim() } : {}),
            autoSendToReview: Boolean(spec.autoSendToReview ?? body.autoSendToReview),
            remoteOwned: remoteFlag
          });
        }

        const dispatchPayload = {
          op: 'add',
          platform: 'muses',
          batchName,
          ...(batchDeliveryMode ? { deliveryMode: batchDeliveryMode } : {}),
          ...(body.uploadToDrive !== undefined ? { uploadToDrive: Boolean(body.uploadToDrive) } : {}),
          ...(body.driveFolder ? { driveFolder: String(body.driveFolder).trim() } : {}),
          autoSendToReview: Boolean(body.autoSendToReview),
          remote: remoteFlag,
          remoteOwned: remoteFlag,
          items: preparedItems
        };

        const res = await musesTasks.dispatch(dispatchPayload);
        if (res && res.ok === false) {
          throw Error(res.error || 'Muses 任务提交失败');
        }
        const specBatchId = String(body.batchId || '').trim() || null;
        const { taskIds, addedCount, batchId } = extractCreatedBatchResult(res, preparedItems.length, specBatchId);
        if (taskIds.length > 0 || addedCount > 0) {
          tempImgIds.length = 0;
        } else {
          await cleanupTempImgs();
        }
        if (remoteFlag) {
          for (const id of taskIds) markRemoteTaskId(id);
        }
        if (gdrive && batchId && (body.uploadToDrive !== undefined || body.driveFolder || batchDeliveryMode)) {
          await gdrive.setBatchPolicy(batchId, {
            uploadToDrive: body.uploadToDrive !== undefined ? Boolean(body.uploadToDrive) : (batchDeliveryMode === 'cloud' || batchDeliveryMode === 'both'),
            driveFolder: body.driveFolder || '',
            deliveryMode: batchDeliveryMode
          });
        }
        log('info', `已接收 AI 提交的 Muses 批次「${batchName}」共 ${addedCount} 条任务${batchDeliveryMode === 'cloud' ? '（云端直链模式）' : ''}`);
        if (remoteFlag) {
          pushRemoteLog('info', `已提交 Muses 远程批次（${addedCount} 条）`, { batchId, taskIds });
        }
        return {
          ok: true,
          platform: 'muses',
          batchId,
          batchName,
          count: addedCount,
          added: addedCount,
          taskIds,
          deliveryMode: batchDeliveryMode || 'local'
        };
      } catch (err) {
        await cleanupTempImgs();
        throw err;
      }
    }

    async function submitHeyGenBatch(body = {}, isRemote = false) {
      if (!heygenTasks) throw Error('HeyGen 模块未加载');
      const remoteFlag = Boolean(isRemote || (body && body.remote));
      if (remoteFlag) assertSafeRemoteBatchBody(body);
      if (body.driveFolder) assertSafeDriveFolder(body.driveFolder, 'driveFolder');

      const normHeyGenAspect = (raw, fallback = '9:16') => {
        const s = String(raw ?? '').trim().replace(/：/g, ':');
        if (!s) return fallback;
        const low = s.toLowerCase();
        if (s === '9:16' || s === '竖屏' || s === '竖版' || low === 'portrait') return '9:16';
        if (s === '16:9' || s === '横屏' || s === '横版' || low === 'landscape') return '16:9';
        throw Error(`不支持的 HeyGen 画面比例：${raw}（仅支持 9:16 / 16:9）`);
      };

      const pickSingleImageRef = node => {
        if (!node || typeof node !== 'object') return null;
        for (const k of ['image', 'imagePath', 'imageUrl', 'avatarImage', 'photo', 'image1']) {
          if (node[k]) return node[k];
        }
        if (Array.isArray(node.images) && node.images.length) {
          const first = node.images.find(Boolean);
          if (first) return first;
        }
        return null;
      };

      const pickSingleAudioRef = node => {
        if (!node || typeof node !== 'object') return null;
        for (const k of ['audio', 'audioUrl', 'audioPath', 'audio1']) {
          if (node[k]) return node[k];
        }
        if (Array.isArray(node.audios) && node.audios.length) {
          const first = node.audios.find(Boolean);
          if (first) return first;
        }
        return null;
      };

      const defaultAspect = normHeyGenAspect(body.aspect, '9:16');
      const defaultMode = String(body.mode || 'standard').trim() || 'standard';
      const defaultResolution = String(body.resolution || '').trim();
      const defaultModel = String(body.model || '').trim();
      const defaultExpressiveMotion = body.expressiveMotion !== undefined ? Boolean(body.expressiveMotion) : true;
      const topImage = pickSingleImageRef(body);
      const topAudio = pickSingleAudioRef(body);
      const batchName = String(body.batchName || body.name || '').trim() || `HeyGen_${new Date().toISOString().slice(0, 10)}`;
      const batchDeliveryMode = resolveEffectiveDeliveryMode(body, remoteFlag);

      const rawSpecs = [];
      if (Array.isArray(body.products) && body.products.length) {
        for (const p of body.products) {
          if (!p || typeof p !== 'object') continue;
          const segs = Array.isArray(p.segments) && p.segments.length ? p.segments : [p];
          const pImg = pickSingleImageRef(p) || topImage;
          const pAud = pickSingleAudioRef(p) || topAudio;
          for (const s of segs) {
            if (!s || typeof s !== 'object') continue;
            rawSpecs.push({
              ...s,
              name: s.name || p.name || '',
              productName: p.name || s.productName || '',
              aspect: s.aspect ?? p.aspect,
              mode: s.mode ?? p.mode,
              resolution: s.resolution ?? p.resolution,
              model: s.model ?? p.model,
              expressiveMotion: s.expressiveMotion !== undefined ? s.expressiveMotion : p.expressiveMotion,
              audioDurationSec: s.audioDurationSec ?? p.audioDurationSec,
              _inheritedImage: pImg,
              _inheritedAudio: pAud,
              deliveryMode: s.deliveryMode || p.deliveryMode,
              uploadToDrive: s.uploadToDrive ?? p.uploadToDrive,
              driveFolder: s.driveFolder || p.driveFolder,
              autoSendToReview: s.autoSendToReview ?? p.autoSendToReview
            });
          }
        }
      } else if (Array.isArray(body.segments) && body.segments.length) {
        for (const s of body.segments) {
          if (s && typeof s === 'object') {
            rawSpecs.push({ ...s, _inheritedImage: topImage, _inheritedAudio: topAudio });
          }
        }
      } else if (Array.isArray(body.items) && body.items.length) {
        for (const it of body.items) {
          if (it && typeof it === 'object') {
            rawSpecs.push({ ...it, _inheritedImage: topImage, _inheritedAudio: topAudio });
          }
        }
      } else if (topImage || topAudio) {
        rawSpecs.push({ ...body, _inheritedImage: null, _inheritedAudio: null });
      }

      if (!rawSpecs.length) {
        throw Error('HeyGen 任务列表不能为空（每段必须同时提供 image 与 audio）');
      }

      const tempIds = [];
      const cleanupTempIds = async () => {
        if (!DB || typeof DB.deleteImage !== 'function') return;
        for (const id of tempIds) {
          await DB.deleteImage(id).catch(() => {});
        }
        tempIds.length = 0;
      };

      try {
        const preparedItems = [];
        for (let idx = 0; idx < rawSpecs.length; idx++) {
          const spec = rawSpecs[idx];
          if (spec.driveFolder) assertSafeDriveFolder(spec.driveFolder, `items[${idx}].driveFolder`);

          const imgRef = pickSingleImageRef(spec) || spec._inheritedImage;
          if (!imgRef) {
            throw Error(`第 ${idx + 1} 条 HeyGen 任务缺少人物参考图 (image)，HeyGen 严禁回退官方公共头像`);
          }
          const audRef = pickSingleAudioRef(spec) || spec._inheritedAudio;
          if (!audRef) {
            throw Error(`第 ${idx + 1} 条 HeyGen 任务缺少口播音频 (audio)，HeyGen 严禁回退内置 TTS`);
          }

          const rawDur = spec.audioDurationSec ?? body.audioDurationSec;
          let audioDurationSec = (rawDur !== undefined && rawDur !== null && rawDur !== '') ? Number(rawDur) : null;
          if (audioDurationSec !== null) {
            if (!Number.isFinite(audioDurationSec) || audioDurationSec <= 0) {
              throw Error(`第 ${idx + 1} 条 HeyGen 任务 audioDurationSec 无效：${rawDur}`);
            }
            if (audioDurationSec > 60.05) {
              throw Error(`第 ${idx + 1} 条 HeyGen 任务音频时长超限（${audioDurationSec}s > 60.05s），HeyGen 免费账号单段音频最长 60 秒`);
            }
          }

          let resolvedImage;
          if (imgRef && typeof imgRef === 'object' && imgRef.id && !imgRef.dataUrl && !imgRef.url && !imgRef.imageUrl && !imgRef.path) {
            resolvedImage = { id: String(imgRef.id), name: String(imgRef.name || `avatar_${idx + 1}.png`) };
          } else {
            const imgStr = typeof imgRef === 'string'
              ? imgRef.trim()
              : String(imgRef?.dataUrl || imgRef?.imageUrl || imgRef?.url || imgRef?.path || imgRef?.imagePath || imgRef?.data || '').trim();
            if (!imgStr) throw Error(`第 ${idx + 1} 条 HeyGen 任务人物参考图路径为空`);
            if (remoteFlag) assertSafeRemoteMediaRef(imgStr, `items[${idx}].image`);
            if (/^(?:ai_img_|hg_img_)/i.test(imgStr) && DB && typeof DB.getImage === 'function') {
              const existing = await DB.getImage(imgStr).catch(() => null);
              if (existing?.blob) {
                resolvedImage = { id: imgStr, name: existing.name || `avatar_${idx + 1}.png` };
              }
            }
            if (!resolvedImage) {
              if (DB && typeof DB.putImage === 'function') {
                const mediaInput = (imgRef && typeof imgRef === 'object')
                  ? { name: imgRef.name || '', url: imgRef.imageUrl || imgRef.url || '', data: imgRef.dataUrl || imgRef.data || '', path: imgRef.path || imgRef.imagePath || '' }
                  : imgStr;
                const stored = await fetchMediaBlob(mediaInput, 'image', { remote: remoteFlag });
                tempIds.push(stored.id);
                resolvedImage = { id: stored.id, name: stored.name, type: stored.type || 'image/png' };
              } else if (/^data:/i.test(imgStr)) {
                resolvedImage = { dataUrl: imgStr, name: String(imgRef?.name || `avatar_${idx + 1}.png`) };
              } else {
                resolvedImage = { imageUrl: imgStr, name: String(imgRef?.name || `avatar_${idx + 1}.png`) };
              }
            }
          }

          let resolvedAudio;
          if (audRef && typeof audRef === 'object' && audRef.id && !audRef.dataUrl && !audRef.url && !audRef.audioUrl && !audRef.path && !audRef.audioPath && !audRef.data) {
            resolvedAudio = { id: String(audRef.id), name: String(audRef.name || `audio_${idx + 1}.mp3`), type: String(audRef.type || 'audio/mpeg') };
          } else {
            const audStr = typeof audRef === 'string'
              ? audRef.trim()
              : String(audRef?.dataUrl || audRef?.audioUrl || audRef?.url || audRef?.path || audRef?.audioPath || audRef?.data || '').trim();
            if (!audStr) throw Error(`第 ${idx + 1} 条 HeyGen 任务口播音频路径为空`);
            if (remoteFlag) assertSafeRemoteMediaRef(audStr, `items[${idx}].audio`);
            if (/^(?:ai_aud_|hg_aud_)/i.test(audStr) && DB && typeof DB.getImage === 'function') {
              const existing = await DB.getImage(audStr).catch(() => null);
              if (existing?.blob) {
                const probed = await probeAudioDuration(existing.blob).catch(() => 0);
                if (probed > 60.05) {
                  throw Error(`第 ${idx + 1} 条 HeyGen 任务音频实测时长超限（${probed}s > 60.05s）`);
                }
                if (audioDurationSec === null && probed > 0) audioDurationSec = probed;
                resolvedAudio = { id: audStr, name: existing.name || `audio_${idx + 1}.mp3`, type: existing.type || 'audio/mpeg' };
              }
            }
            if (!resolvedAudio) {
              if (DB && typeof DB.putImage === 'function') {
                const mediaInput = (audRef && typeof audRef === 'object')
                  ? { name: audRef.name || '', url: audRef.audioUrl || audRef.url || '', data: audRef.dataUrl || audRef.data || '', path: audRef.path || audRef.audioPath || '' }
                  : audStr;
                const stored = await fetchMediaBlob(mediaInput, 'audio', { remote: remoteFlag });
                tempIds.push(stored.id);
                if (stored.blob) {
                  const probed = await probeAudioDuration(stored.blob).catch(() => 0);
                  if (probed > 60.05) {
                    throw Error(`第 ${idx + 1} 条 HeyGen 任务音频实测时长超限（${probed}s > 60.05s），HeyGen 免费账号单段音频最长 60 秒`);
                  }
                  if (audioDurationSec === null && probed > 0) audioDurationSec = probed;
                }
                resolvedAudio = { id: stored.id, name: stored.name, type: stored.type || 'audio/mpeg' };
              } else if (/^data:/i.test(audStr)) {
                const mimeMatch = /^data:([^;,]+)/i.exec(audStr);
                resolvedAudio = { dataUrl: audStr, name: String(audRef?.name || `audio_${idx + 1}.mp3`), type: String(audRef?.type || mimeMatch?.[1] || 'audio/mpeg') };
              } else {
                resolvedAudio = { audioUrl: audStr, name: String(audRef?.name || `audio_${idx + 1}.mp3`), type: String(audRef?.type || 'audio/mpeg') };
              }
            }
          }

          const aspect = normHeyGenAspect(spec.aspect, defaultAspect);
          const mode = String(spec.mode || defaultMode).trim() || 'standard';
          const resolution = String(spec.resolution || defaultResolution || '').trim();
          const model = String(spec.model || defaultModel || '').trim();
          const expressiveMotion = spec.expressiveMotion !== undefined ? Boolean(spec.expressiveMotion) : defaultExpressiveMotion;
          const itemDelivery = resolveDeliveryMode(spec) || batchDeliveryMode || '';
          const itemUploadToDrive = spec.uploadToDrive !== undefined
            ? Boolean(spec.uploadToDrive)
            : (body.uploadToDrive !== undefined ? Boolean(body.uploadToDrive) : undefined);

          preparedItems.push({
            name: String(spec.name || spec.productName || `${batchName}_${idx + 1}`).trim(),
            productName: String(spec.productName || spec.name || batchName).trim(),
            aspect,
            mode,
            ...(resolution ? { resolution } : {}),
            ...(model ? { model } : {}),
            expressiveMotion,
            image: resolvedImage,
            imageId: resolvedImage.id || null,
            imageName: resolvedImage.name || '',
            audio: resolvedAudio,
            audioId: resolvedAudio.id || null,
            audioName: resolvedAudio.name || '',
            ...(audioDurationSec !== null ? { audioDurationSec } : {}),
            ...(itemDelivery ? { deliveryMode: itemDelivery } : {}),
            ...(itemUploadToDrive !== undefined ? { uploadToDrive: itemUploadToDrive } : {}),
            ...(spec.driveFolder || body.driveFolder ? { driveFolder: String(spec.driveFolder || body.driveFolder || '').trim() } : {}),
            autoSendToReview: Boolean(spec.autoSendToReview ?? body.autoSendToReview),
            remoteOwned: remoteFlag
          });
        }

        const dispatchPayload = {
          op: 'add',
          platform: 'heygen',
          batchName,
          aspect: defaultAspect,
          mode: defaultMode,
          ...(defaultResolution ? { resolution: defaultResolution } : {}),
          ...(defaultModel ? { model: defaultModel } : {}),
          expressiveMotion: defaultExpressiveMotion,
          ...(batchDeliveryMode ? { deliveryMode: batchDeliveryMode } : {}),
          ...(body.uploadToDrive !== undefined ? { uploadToDrive: Boolean(body.uploadToDrive) } : {}),
          ...(body.driveFolder ? { driveFolder: String(body.driveFolder).trim() } : {}),
          autoSendToReview: Boolean(body.autoSendToReview),
          remote: remoteFlag,
          remoteOwned: remoteFlag,
          items: preparedItems
        };

        const res = await heygenTasks.dispatch(dispatchPayload);
        if (res && res.ok === false) {
          throw Error(res.error || 'HeyGen 任务提交失败');
        }
        const specBatchId = String(body.batchId || '').trim() || null;
        const { taskIds, addedCount, batchId } = extractCreatedBatchResult(res, preparedItems.length, specBatchId);
        if (taskIds.length > 0 || addedCount > 0) {
          tempIds.length = 0;
        } else {
          await cleanupTempIds();
        }
        if (remoteFlag) {
          for (const id of taskIds) markRemoteTaskId(id);
        }
        if (gdrive && batchId && (body.uploadToDrive !== undefined || body.driveFolder || batchDeliveryMode)) {
          await gdrive.setBatchPolicy(batchId, {
            uploadToDrive: body.uploadToDrive !== undefined ? Boolean(body.uploadToDrive) : (batchDeliveryMode === 'cloud' || batchDeliveryMode === 'both'),
            driveFolder: body.driveFolder || '',
            deliveryMode: batchDeliveryMode
          });
        }
        log('info', `已接收 AI 提交的 HeyGen 批次「${batchName}」共 ${addedCount} 条任务${batchDeliveryMode === 'cloud' ? '（云端直链模式）' : ''}`);
        if (remoteFlag) {
          pushRemoteLog('info', `已提交 HeyGen 远程批次（${addedCount} 条）`, { batchId, taskIds });
        }
        return {
          ok: true,
          platform: 'heygen',
          batchId,
          batchName,
          count: addedCount,
          added: addedCount,
          taskIds,
          deliveryMode: batchDeliveryMode || 'local'
        };
      } catch (err) {
        await cleanupTempIds();
        throw err;
      }
    }

    async function submitMusesImageBatch(body = {}, isRemote = false) {
      if (!musesImageTasks) throw Error('Muse 生图模块未加载');
      const remoteFlag = Boolean(isRemote || (body && body.remote));
      if (remoteFlag) assertSafeRemoteBatchBody(body);
      if (body.driveFolder) assertSafeDriveFolder(body.driveFolder, 'driveFolder');

      const normMusesImgAspect = (raw, fallback = '9:16') => {
        const s = String(raw ?? '').trim().replace(/：/g, ':');
        if (!s) return fallback;
        const low = s.toLowerCase();
        if (s === '9:16' || s === '竖屏' || s === '竖版' || low === 'portrait') return '9:16';
        if (s === '16:9' || s === '横屏' || s === '横版' || low === 'landscape') return '16:9';
        if (['1:1', '3:4', '4:3', '2:3', '3:2', 'auto'].includes(low)) return low;
        throw Error(`不支持的 Muse 生图画面比例：${raw}（支持 9:16 / 16:9 / 1:1 / 3:4 / 4:3）`);
      };

      const collectRawImages = node => {
        if (!node || typeof node !== 'object') return [];
        const out = [];
        if (Array.isArray(node.images)) {
          for (const x of node.images) {
            if (x) out.push(x);
          }
        }
        for (const k of ['image', 'imagePath', 'imageUrl', 'url', 'dataUrl', 'image1', 'image2', 'image3', 'image4', 'image5', 'image6', 'image7', 'image8']) {
          if (node[k]) out.push(node[k]);
        }
        return out;
      };

      const defaultAspect = normMusesImgAspect(body.aspect, '9:16');
      const topImages = collectRawImages(body);
      const batchName = String(body.batchName || body.name || '').trim() || `MuseImage_${new Date().toISOString().slice(0, 10)}`;
      const batchDeliveryMode = resolveEffectiveDeliveryMode(body, remoteFlag);

      const rawSpecs = [];
      if (Array.isArray(body.products) && body.products.length) {
        for (const p of body.products) {
          if (!p || typeof p !== 'object') continue;
          const segs = Array.isArray(p.segments) && p.segments.length ? p.segments : [p];
          const pImgs = collectRawImages(p);
          for (const s of segs) {
            if (!s || typeof s !== 'object') continue;
            rawSpecs.push({
              ...s,
              name: s.name || p.name || '',
              productName: p.name || s.productName || '',
              aspect: s.aspect ?? p.aspect,
              _inheritedImages: pImgs.length ? pImgs : topImages,
              deliveryMode: s.deliveryMode || p.deliveryMode,
              uploadToDrive: s.uploadToDrive ?? p.uploadToDrive,
              driveFolder: s.driveFolder || p.driveFolder,
              autoSendToReview: s.autoSendToReview ?? p.autoSendToReview
            });
          }
        }
      } else if (Array.isArray(body.segments) && body.segments.length) {
        for (const s of body.segments) {
          if (s && typeof s === 'object') {
            rawSpecs.push({ ...s, _inheritedImages: topImages });
          }
        }
      } else if (Array.isArray(body.items) && body.items.length) {
        for (const it of body.items) {
          if (it && typeof it === 'object') {
            rawSpecs.push({ ...it, _inheritedImages: topImages });
          }
        }
      } else if (body.prompt) {
        rawSpecs.push({ ...body, _inheritedImages: [] });
      }

      if (!rawSpecs.length) {
        throw Error('Muse 生图任务列表不能为空（请提供 prompt、items、segments 或 products）');
      }

      const tempImgIds = [];
      const cleanupTempImgs = async () => {
        if (!DB || typeof DB.deleteImage !== 'function') return;
        for (const id of tempImgIds) {
          await DB.deleteImage(id).catch(() => {});
        }
        tempImgIds.length = 0;
      };

      try {
        const preparedItems = [];
        for (let idx = 0; idx < rawSpecs.length; idx++) {
          const spec = rawSpecs[idx];
          const prompt = String(spec.prompt || body.prompt || '').trim();
          if (!prompt) throw Error(`第 ${idx + 1} 条 Muse 生图任务缺少提示词 prompt`);
          const aspect = normMusesImgAspect(spec.aspect, defaultAspect);
          if (spec.driveFolder) assertSafeDriveFolder(spec.driveFolder, `items[${idx}].driveFolder`);

          const ownImgs = collectRawImages(spec);
          const refImgs = ownImgs.length ? ownImgs : (Array.isArray(spec._inheritedImages) ? spec._inheritedImages : []);
          if (refImgs.length > 8) {
            throw Error(`第 ${idx + 1} 条 Muse 生图任务参考图超过上限（最多 8 张，当前 ${refImgs.length} 张）`);
          }

          const resolvedImages = [];
          for (let j = 0; j < refImgs.length; j++) {
            const ref = refImgs[j];
            if (ref && typeof ref === 'object' && ref.id && !ref.dataUrl && !ref.url && !ref.imageUrl && !ref.path) {
              resolvedImages.push({ id: String(ref.id), name: String(ref.name || `img_${j + 1}.png`) });
              continue;
            }
            const refStr = typeof ref === 'string'
              ? ref.trim()
              : String(ref?.dataUrl || ref?.imageUrl || ref?.url || ref?.path || ref?.imagePath || ref?.data || '').trim();
            if (!refStr) continue;
            if (remoteFlag) assertSafeRemoteMediaRef(refStr, `items[${idx}].images[${j}]`);
            if (/^(?:ai_img_|mi_img_)/i.test(refStr) && DB && typeof DB.getImage === 'function') {
              const existing = await DB.getImage(refStr).catch(() => null);
              if (existing?.blob) {
                resolvedImages.push({ id: refStr, name: existing.name || `img_${j + 1}.png` });
                continue;
              }
            }
            if (DB && typeof DB.putImage === 'function') {
              const mediaInput = (ref && typeof ref === 'object')
                ? { name: ref.name || '', url: ref.imageUrl || ref.url || '', data: ref.dataUrl || ref.data || '', path: ref.path || ref.imagePath || '' }
                : refStr;
              const stored = await fetchMediaBlob(mediaInput, 'image', { remote: remoteFlag });
              tempImgIds.push(stored.id);
              resolvedImages.push({ id: stored.id, name: stored.name });
            } else if (/^data:/i.test(refStr)) {
              resolvedImages.push({ dataUrl: refStr, name: String(ref?.name || `img_${j + 1}.png`) });
            } else {
              resolvedImages.push({ imageUrl: refStr, name: String(ref?.name || `img_${j + 1}.png`) });
            }
          }

          const mode = resolvedImages.length > 0 ? 'image_edit' : 'text_to_image';
          const itemDelivery = resolveDeliveryMode(spec) || batchDeliveryMode || '';
          const itemUploadToDrive = spec.uploadToDrive !== undefined
            ? Boolean(spec.uploadToDrive)
            : (body.uploadToDrive !== undefined ? Boolean(body.uploadToDrive) : undefined);

          preparedItems.push({
            name: String(spec.name || spec.productName || `${batchName}_${idx + 1}`).trim(),
            productName: String(spec.productName || spec.name || batchName).trim(),
            prompt,
            aspect,
            mode,
            images: resolvedImages,
            ...(itemDelivery ? { deliveryMode: itemDelivery } : {}),
            ...(itemUploadToDrive !== undefined ? { uploadToDrive: itemUploadToDrive } : {}),
            ...(spec.driveFolder || body.driveFolder ? { driveFolder: String(spec.driveFolder || body.driveFolder || '').trim() } : {}),
            autoSendToReview: Boolean(spec.autoSendToReview ?? body.autoSendToReview),
            remoteOwned: remoteFlag
          });
        }

        const dispatchPayload = {
          op: 'add',
          platform: 'muses_image',
          batchName,
          aspect: defaultAspect,
          ...(batchDeliveryMode ? { deliveryMode: batchDeliveryMode } : {}),
          ...(body.uploadToDrive !== undefined ? { uploadToDrive: Boolean(body.uploadToDrive) } : {}),
          ...(body.driveFolder ? { driveFolder: String(body.driveFolder).trim() } : {}),
          autoSendToReview: Boolean(body.autoSendToReview),
          remote: remoteFlag,
          remoteOwned: remoteFlag,
          items: preparedItems
        };

        const res = await musesImageTasks.dispatch(dispatchPayload);
        if (res && res.ok === false) {
          throw Error(res.error || 'Muse 生图任务提交失败');
        }
        const specBatchId = String(body.batchId || '').trim() || null;
        const { taskIds, addedCount, batchId } = extractCreatedBatchResult(res, preparedItems.length, specBatchId);
        if (taskIds.length > 0 || addedCount > 0) {
          tempImgIds.length = 0;
        } else {
          await cleanupTempImgs();
        }
        if (remoteFlag) {
          for (const id of taskIds) markRemoteTaskId(id);
        }
        if (gdrive && batchId && (body.uploadToDrive !== undefined || body.driveFolder || batchDeliveryMode)) {
          await gdrive.setBatchPolicy(batchId, {
            uploadToDrive: body.uploadToDrive !== undefined ? Boolean(body.uploadToDrive) : (batchDeliveryMode === 'cloud' || batchDeliveryMode === 'both'),
            driveFolder: body.driveFolder || '',
            deliveryMode: batchDeliveryMode
          });
        }
        log('info', `已接收 AI 提交的 Muse 生图批次「${batchName}」共 ${addedCount} 条任务${batchDeliveryMode === 'cloud' ? '（云端直链模式）' : ''}`);
        if (remoteFlag) {
          pushRemoteLog('info', `已提交 Muse 生图远程批次（${addedCount} 条）`, { batchId, taskIds });
        }
        return {
          ok: true,
          platform: 'muses_image',
          batchId,
          batchName,
          count: addedCount,
          added: addedCount,
          taskIds,
          deliveryMode: batchDeliveryMode || 'local'
        };
      } catch (err) {
        await cleanupTempImgs();
        throw err;
      }
    }

    async function resolveAiSubmissionImages(refImgs = [], remoteFlag = false, tempImgIds = [], itemIdx = 0) {
      const resolvedImages = [];
      for (let j = 0; j < refImgs.length; j++) {
        const ref = refImgs[j];
        if (ref && typeof ref === 'object' && ref.id && !ref.dataUrl && !ref.url && !ref.imageUrl && !ref.path) {
          resolvedImages.push({ id: String(ref.id), name: String(ref.name || `img_${j + 1}.png`) });
          continue;
        }
        const refStr = typeof ref === 'string'
          ? ref.trim()
          : String(ref?.dataUrl || ref?.imageUrl || ref?.url || ref?.path || ref?.imagePath || ref?.data || '').trim();
        if (!refStr) continue;
        if (remoteFlag) assertSafeRemoteMediaRef(refStr, `items[${itemIdx}].images[${j}]`);
        if (DB && typeof DB.putImage === 'function') {
          const mediaInput = (ref && typeof ref === 'object')
            ? { name: ref.name || '', url: ref.imageUrl || ref.url || '', data: ref.dataUrl || ref.data || '', path: ref.path || ref.imagePath || '' }
            : refStr;
          const stored = await fetchMediaBlob(mediaInput, 'image', { remote: remoteFlag });
          tempImgIds.push(stored.id);
          resolvedImages.push({ id: stored.id, name: stored.name });
        } else if (/^data:/i.test(refStr)) {
          resolvedImages.push({ dataUrl: refStr, name: String(ref?.name || `img_${j + 1}.png`) });
        } else {
          resolvedImages.push({ imageUrl: refStr, name: String(ref?.name || `img_${j + 1}.png`) });
        }
      }
      return resolvedImages;
    }

    function collectSubmissionImages(node) {
      if (!node || typeof node !== 'object') return [];
      const out = [];
      if (Array.isArray(node.images)) {
        for (const x of node.images) { if (x) out.push(x); }
      }
      for (const k of ['image', 'firstImage', 'startImage', 'endImage', 'lastImage', 'imagePath', 'imageUrl', 'url', 'dataUrl', 'image1', 'image2', 'image3', 'image4', 'image5', 'image6', 'image7']) {
        if (node[k]) out.push(node[k]);
      }
      return out;
    }

    async function submitFlowPaidBatch(body = {}, isRemote = false) {
      if (!flowPaidTasks) throw Error('Flow 付费模块未加载');
      const remoteFlag = Boolean(isRemote || (body && body.remote));
      if (remoteFlag) assertSafeRemoteBatchBody(body);
      if (body.driveFolder) assertSafeDriveFolder(body.driveFolder, 'driveFolder');

      const LOCKED_MODEL = 'Veo 3.1 - Lite [Lower Priority]';
      const checkLockedModel = m => {
        if (m === undefined || m === null || String(m).trim() === '') return;
        if (String(m).trim() !== LOCKED_MODEL) {
          throw Error(`Flow 付费版严格锁定 0 点通道模型「${LOCKED_MODEL}」，拒绝非 Lower Priority 模型：${m}`);
        }
      };
      checkLockedModel(body.model);

      const normCount = raw => {
        if (raw === undefined || raw === null || raw === '') return 'x1';
        const m = String(raw).trim().toLowerCase().match(/([1-4])/);
        if (!m) throw Error(`Flow 付费版 count 仅支持 x1~x4（或 1~4），收到：${raw}`);
        return `x${m[1]}`;
      };
      const normAspect = (raw, fallback = '9:16') => {
        const s = String(raw ?? '').trim().replace(/：/g, ':');
        if (!s) return fallback;
        if (s === '9:16' || s === '竖屏' || s === '竖版' || s.toLowerCase() === 'portrait') return '9:16';
        if (s === '16:9' || s === '横屏' || s === '横版' || s.toLowerCase() === 'landscape') return '16:9';
        throw Error(`不支持的 Flow 付费版画面比例：${raw}（仅支持 9:16 / 16:9）`);
      };
      const normFootage = (raw, imgCount = 0, fallback = '帧') => {
        if (imgCount >= 3) return '素材';
        const s = String(raw ?? '').trim();
        if (!s) return fallback;
        if (s === '帧' || s === '素材') return s;
        if (/^(reference|ingredient|ingredients)$/i.test(s)) return '素材';
        if (/^(frame|frames)$/i.test(s)) return '帧';
        throw Error(`不支持的 Flow 付费版 footage 模式：${raw}（仅支持 "帧" / "素材"）`);
      };
      const normDuration = (raw, footage = '帧', fallback = '8秒') => {
        if (footage === '素材') return '8秒';
        if (raw === undefined || raw === null || raw === '') return fallback;
        const m = /^(\d+)\s*(?:秒|s)?$/i.exec(String(raw).trim());
        const n = m ? Number(m[1]) : NaN;
        if (n === 4 || n === 6 || n === 8) return `${n}秒`;
        throw Error(`Flow 付费版仅支持 4秒 / 6秒 / 8秒，收到：${raw}`);
      };
      const normProjectMode = raw => {
        if (raw === undefined || raw === null || String(raw).trim() === '') return 'reuse';
        const s = String(raw).trim().toLowerCase();
        if (s === 'reuse' || s === 'new') return s;
        throw Error(`不支持的 Flow 付费版 projectMode：${raw}（仅支持 "reuse" / "new"）`);
      };

      const defaultAspect = normAspect(body.aspect, '9:16');
      const defaultFootage = normFootage(body.footage, 0, '帧');
      const defaultDuration = normDuration(body.duration, defaultFootage, '8秒');
      const defaultCount = normCount(body.count ?? body.copies);
      const defaultProjectMode = normProjectMode(body.projectMode);
      const defaultProjectName = String(body.projectName || '').trim();
      const defaultProjectUrl = validateFlowProjectUrl(body.projectUrl);
      const defaultProjectTitle = String(body.projectTitle || '').trim();
      const topImages = collectSubmissionImages(body);
      const batchName = String(body.batchName || '').trim() || `FlowPaid_${new Date().toISOString().slice(0, 10)}`;
      const batchDeliveryMode = resolveEffectiveDeliveryMode(body, remoteFlag);

      const rawSpecs = [];
      if (Array.isArray(body.products) && body.products.length) {
        for (const p of body.products) {
          if (!p || typeof p !== 'object') continue;
          checkLockedModel(p.model);
          const segs = Array.isArray(p.segments) && p.segments.length ? p.segments : [p];
          const pImgs = collectSubmissionImages(p);
          for (const s of segs) {
            if (!s || typeof s !== 'object') continue;
            checkLockedModel(s.model);
            rawSpecs.push({
              ...s,
              name: s.name || p.name || '',
              productName: p.name || s.productName || '',
              aspect: s.aspect ?? p.aspect,
              footage: s.footage ?? p.footage,
              duration: s.duration ?? p.duration,
              count: s.count ?? s.copies ?? p.count ?? p.copies,
              projectMode: s.projectMode ?? p.projectMode,
              projectName: s.projectName ?? p.projectName,
              projectUrl: s.projectUrl ?? p.projectUrl,
              projectTitle: s.projectTitle ?? p.projectTitle,
              _inheritedImages: pImgs.length ? pImgs : topImages,
              deliveryMode: s.deliveryMode || p.deliveryMode,
              uploadToDrive: s.uploadToDrive ?? p.uploadToDrive,
              driveFolder: s.driveFolder || p.driveFolder,
              autoSendToReview: s.autoSendToReview ?? p.autoSendToReview
            });
          }
        }
      } else if (Array.isArray(body.segments) && body.segments.length) {
        for (const s of body.segments) {
          if (!s || typeof s !== 'object') continue;
          checkLockedModel(s.model);
          rawSpecs.push({ ...s, _inheritedImages: topImages });
        }
      } else if (Array.isArray(body.items) && body.items.length) {
        for (const it of body.items) {
          if (!it || typeof it !== 'object') continue;
          checkLockedModel(it.model);
          rawSpecs.push({ ...it, _inheritedImages: topImages });
        }
      } else if (body.prompt) {
        rawSpecs.push({ ...body, _inheritedImages: [] });
      }

      if (!rawSpecs.length) {
        throw Error('Flow 付费版任务列表不能为空（请提供 prompt、items、segments 或 products）');
      }

      const tempImgIds = [];
      const cleanupTempImgs = async () => {
        if (!DB || typeof DB.deleteImage !== 'function') return;
        for (const id of tempImgIds) await DB.deleteImage(id).catch(() => {});
        tempImgIds.length = 0;
      };

      try {
        const preparedItems = [];
        for (let idx = 0; idx < rawSpecs.length; idx++) {
          const spec = rawSpecs[idx];
          const prompt = String(spec.prompt || body.prompt || '').trim();
          if (!prompt) throw Error(`第 ${idx + 1} 条 Flow 付费任务缺少提示词 prompt`);
          if (spec.driveFolder) assertSafeDriveFolder(spec.driveFolder, `items[${idx}].driveFolder`);

          const ownImgs = collectSubmissionImages(spec);
          const refImgs = ownImgs.length ? ownImgs : (Array.isArray(spec._inheritedImages) ? spec._inheritedImages : []);
          if (refImgs.length > 3) {
            throw Error(`第 ${idx + 1} 条 Flow 付费任务参考图超过上限（Veo 3.1 - Lite 最多 3 张，当前 ${refImgs.length} 张）`);
          }
          const resolvedImages = await resolveAiSubmissionImages(refImgs, remoteFlag, tempImgIds, idx);
          const footage = normFootage(spec.footage, resolvedImages.length, defaultFootage);
          const aspect = normAspect(spec.aspect, defaultAspect);
          const duration = normDuration(spec.duration, footage, defaultDuration);
          const count = spec.count !== undefined || spec.copies !== undefined ? normCount(spec.count ?? spec.copies) : defaultCount;
          const projectMode = spec.projectMode !== undefined ? normProjectMode(spec.projectMode) : defaultProjectMode;
          const projectName = String(spec.projectName ?? defaultProjectName).trim();
          const rawSpecProjectUrl = spec.projectUrl !== undefined ? validateFlowProjectUrl(spec.projectUrl) : defaultProjectUrl;
          const projectUrl = projectMode === 'reuse' ? rawSpecProjectUrl : '';
          const projectTitle = projectMode === 'reuse' ? String(spec.projectTitle ?? defaultProjectTitle).trim() : '';
          const itemDelivery = resolveDeliveryMode(spec) || batchDeliveryMode || '';
          const itemUploadToDrive = spec.uploadToDrive !== undefined
            ? Boolean(spec.uploadToDrive)
            : (body.uploadToDrive !== undefined ? Boolean(body.uploadToDrive) : undefined);

          preparedItems.push({
            name: String(spec.name || spec.productName || `${batchName}_${idx + 1}`).trim(),
            productName: String(spec.productName || spec.name || batchName).trim(),
            prompt,
            model: LOCKED_MODEL,
            requireZeroCost: true,
            resolution: '720p',
            footage,
            aspect,
            duration,
            count,
            projectMode,
            ...(projectName ? { projectName } : {}),
            ...(projectMode === 'reuse' && projectUrl ? { projectUrl } : {}),
            ...(projectMode === 'reuse' && projectTitle ? { projectTitle } : {}),
            images: resolvedImages,
            imageId: resolvedImages[0]?.id || null,
            imageIds: resolvedImages.map(x => x.id).filter(Boolean),
            ...(itemDelivery ? { deliveryMode: itemDelivery } : {}),
            ...(itemUploadToDrive !== undefined ? { uploadToDrive: itemUploadToDrive } : {}),
            ...(spec.driveFolder || body.driveFolder ? { driveFolder: String(spec.driveFolder || body.driveFolder || '').trim() } : {}),
            autoSendToReview: Boolean(spec.autoSendToReview ?? body.autoSendToReview),
            remoteOwned: remoteFlag
          });
        }

        const res = await flowPaidTasks.dispatch({
          op: 'add',
          platform: 'flow_paid',
          batchName,
          model: LOCKED_MODEL,
          requireZeroCost: true,
          count: defaultCount,
          projectMode: defaultProjectMode,
          ...(defaultProjectName ? { projectName: defaultProjectName } : {}),
          ...(defaultProjectMode === 'reuse' && defaultProjectUrl ? { projectUrl: defaultProjectUrl } : {}),
          ...(defaultProjectMode === 'reuse' && defaultProjectTitle ? { projectTitle: defaultProjectTitle } : {}),
          ...(batchDeliveryMode ? { deliveryMode: batchDeliveryMode } : {}),
          ...(body.uploadToDrive !== undefined ? { uploadToDrive: Boolean(body.uploadToDrive) } : {}),
          ...(body.driveFolder ? { driveFolder: String(body.driveFolder).trim() } : {}),
          autoSendToReview: Boolean(body.autoSendToReview),
          remote: remoteFlag,
          remoteOwned: remoteFlag,
          items: preparedItems,
          products: preparedItems.map(it => ({
            name: it.productName || it.name,
            segments: [it]
          }))
        });
        if (res && res.ok === false) throw Error(res.error || 'Flow 付费任务提交失败');
        const specBatchId = String(body.batchId || '').trim() || null;
        const { taskIds, addedCount, batchId } = extractCreatedBatchResult(res, preparedItems.length, specBatchId);
        if (taskIds.length > 0 || addedCount > 0) {
          tempImgIds.length = 0;
        } else {
          await cleanupTempImgs();
        }
        if (remoteFlag) {
          for (const id of taskIds) markRemoteTaskId(id);
        }
        if (gdrive && batchId && (body.uploadToDrive !== undefined || body.driveFolder || batchDeliveryMode)) {
          await gdrive.setBatchPolicy(batchId, {
            uploadToDrive: body.uploadToDrive !== undefined ? Boolean(body.uploadToDrive) : (batchDeliveryMode === 'cloud' || batchDeliveryMode === 'both'),
            driveFolder: body.driveFolder || '',
            deliveryMode: batchDeliveryMode
          });
        }
        log('info', `已接收 AI 提交的 Flow 付费批次「${batchName}」共 ${addedCount} 条任务`);
        if (remoteFlag) pushRemoteLog('info', `已提交 Flow 付费远程批次（${addedCount} 条）`, { batchId, taskIds });
        return {
          ok: true,
          platform: 'flow_paid',
          model: LOCKED_MODEL,
          requireZeroCost: true,
          batchId,
          batchName,
          projectMode: defaultProjectMode,
          ...(defaultProjectName ? { projectName: defaultProjectName } : {}),
          ...(defaultProjectMode === 'reuse' && defaultProjectUrl ? { projectUrl: defaultProjectUrl } : {}),
          count: addedCount,
          added: addedCount,
          taskIds,
          deliveryMode: batchDeliveryMode || 'local'
        };
      } catch (err) {
        await cleanupTempImgs();
        throw err;
      }
    }

    async function submitVidsBatch(body = {}, isRemote = false) {
      if (!vidsTasks) throw Error('Google Vids 模块未加载');
      const remoteFlag = Boolean(isRemote || (body && body.remote));
      if (remoteFlag) assertSafeRemoteBatchBody(body);
      if (body.driveFolder) assertSafeDriveFolder(body.driveFolder, 'driveFolder');

      const rejectModelOverride = m => {
        if (m === undefined || m === null || String(m).trim() === '') return;
        throw Error(`Google Vids 内置固定 Omni 1.2 Flash 模型，禁止传入自定义 model：${m}`);
      };
      rejectModelOverride(body.model);

      const normVidsAspect = (raw, fallback = '9:16') => {
        const s = String(raw ?? '').trim().replace(/：/g, ':');
        if (!s) return fallback;
        if (s === '9:16' || s === '竖屏' || s === '竖版' || s.toLowerCase() === 'portrait') return '9:16';
        if (s === '16:9' || s === '横屏' || s === '横版' || s.toLowerCase() === 'landscape') return '16:9';
        throw Error(`不支持的 Google Vids 画面比例：${raw}（仅支持 '9:16' | '16:9'）`);
      };
      const normVidsDuration = (raw, fallback = 8) => {
        if (raw === undefined || raw === null || raw === '') return fallback;
        const m = /^(\d+)\s*(?:秒|s)?$/i.exec(String(raw).trim());
        const n = m ? Number(m[1]) : NaN;
        if (!Number.isFinite(n) || n < 3 || n > 15) {
          throw Error(`Google Vids 视频时长仅支持 3~15 秒，收到：${raw}`);
        }
        return n;
      };
      const normVidsMode = (raw, imgCount = 0, fallback = 'auto') => {
        const s = String(raw ?? '').trim().toLowerCase();
        if (!s) {
          if (fallback === 'animate' && imgCount < 1) throw Error('Google Vids animate 模式至少需要 1 张参考图');
          return fallback;
        }
        if (s === 'auto' || s === 'create' || s === 'animate') {
          if (s === 'animate' && imgCount < 1) throw Error('Google Vids animate 模式至少需要 1 张参考图');
          return s;
        }
        throw Error(`不支持的 Google Vids mode：${raw}（仅支持 'auto' | 'create' | 'animate'）`);
      };

      const defaultAspect = normVidsAspect(body.aspect, '9:16');
      const defaultDuration = normVidsDuration(body.durationSec ?? body.duration, 8);
      const defaultMode = String(body.mode || 'auto').trim().toLowerCase() || 'auto';
      if (!['auto', 'create', 'animate'].includes(defaultMode)) {
        throw Error(`不支持的 Google Vids mode：${body.mode}（仅支持 'auto' | 'create' | 'animate'）`);
      }
      const topImages = collectSubmissionImages(body);
      const batchName = String(body.batchName || '').trim() || `Vids_${new Date().toISOString().slice(0, 10)}`;
      const batchDeliveryMode = resolveEffectiveDeliveryMode(body, remoteFlag);

      const rawSpecs = [];
      if (Array.isArray(body.products) && body.products.length) {
        for (const p of body.products) {
          if (!p || typeof p !== 'object') continue;
          rejectModelOverride(p.model);
          const segs = Array.isArray(p.segments) && p.segments.length ? p.segments : [p];
          const pImgs = collectSubmissionImages(p);
          for (const s of segs) {
            if (!s || typeof s !== 'object') continue;
            rejectModelOverride(s.model);
            rawSpecs.push({
              ...s,
              name: s.name || p.name || '',
              productName: p.name || s.productName || '',
              aspect: s.aspect ?? p.aspect,
              durationSec: s.durationSec ?? s.duration ?? p.durationSec ?? p.duration,
              mode: s.mode ?? p.mode,
              _inheritedImages: pImgs.length ? pImgs : topImages,
              deliveryMode: s.deliveryMode || p.deliveryMode,
              uploadToDrive: s.uploadToDrive ?? p.uploadToDrive,
              driveFolder: s.driveFolder || p.driveFolder,
              autoSendToReview: s.autoSendToReview ?? p.autoSendToReview
            });
          }
        }
      } else if (Array.isArray(body.segments) && body.segments.length) {
        for (const s of body.segments) {
          if (!s || typeof s !== 'object') continue;
          rejectModelOverride(s.model);
          rawSpecs.push({ ...s, _inheritedImages: topImages });
        }
      } else if (Array.isArray(body.items) && body.items.length) {
        for (const it of body.items) {
          if (!it || typeof it !== 'object') continue;
          rejectModelOverride(it.model);
          rawSpecs.push({ ...it, _inheritedImages: topImages });
        }
      } else if (body.prompt) {
        rawSpecs.push({ ...body, _inheritedImages: [] });
      }

      if (!rawSpecs.length) {
        throw Error('Google Vids 任务列表不能为空（请提供 prompt、items、segments 或 products）');
      }

      const tempImgIds = [];
      const cleanupTempImgs = async () => {
        if (!DB || typeof DB.deleteImage !== 'function') return;
        for (const id of tempImgIds) await DB.deleteImage(id).catch(() => {});
        tempImgIds.length = 0;
      };

      try {
        const preparedItems = [];
        for (let idx = 0; idx < rawSpecs.length; idx++) {
          const spec = rawSpecs[idx];
          const prompt = String(spec.prompt || body.prompt || '').trim();
          if (!prompt) throw Error(`第 ${idx + 1} 条 Google Vids 任务缺少提示词 prompt`);
          if (spec.driveFolder) assertSafeDriveFolder(spec.driveFolder, `items[${idx}].driveFolder`);

          const ownImgs = collectSubmissionImages(spec);
          const refImgs = ownImgs.length ? ownImgs : (Array.isArray(spec._inheritedImages) ? spec._inheritedImages : []);
          if (refImgs.length > 7) {
            throw Error(`第 ${idx + 1} 条 Google Vids 任务参考图超过上限（最多 7 张，当前 ${refImgs.length} 张）`);
          }
          const resolvedImages = await resolveAiSubmissionImages(refImgs, remoteFlag, tempImgIds, idx);
          const mode = normVidsMode(spec.mode, resolvedImages.length, defaultMode);
          const aspect = normVidsAspect(spec.aspect, defaultAspect);
          const durationSec = normVidsDuration(spec.durationSec ?? spec.duration, defaultDuration);
          const itemDelivery = resolveDeliveryMode(spec) || batchDeliveryMode || '';
          const itemUploadToDrive = spec.uploadToDrive !== undefined
            ? Boolean(spec.uploadToDrive)
            : (body.uploadToDrive !== undefined ? Boolean(body.uploadToDrive) : undefined);

          preparedItems.push({
            name: String(spec.name || spec.productName || `${batchName}_${idx + 1}`).trim(),
            productName: String(spec.productName || spec.name || batchName).trim(),
            prompt,
            mode,
            aspect,
            duration: `${durationSec}秒`,
            durationSec,
            resolution: '720p',
            count: 1,
            images: resolvedImages,
            imageId: resolvedImages[0]?.id || null,
            imageIds: resolvedImages.map(x => x.id).filter(Boolean),
            ...(itemDelivery ? { deliveryMode: itemDelivery } : {}),
            ...(itemUploadToDrive !== undefined ? { uploadToDrive: itemUploadToDrive } : {}),
            ...(spec.driveFolder || body.driveFolder ? { driveFolder: String(spec.driveFolder || body.driveFolder || '').trim() } : {}),
            autoSendToReview: Boolean(spec.autoSendToReview ?? body.autoSendToReview),
            remoteOwned: remoteFlag
          });
        }

        const res = await vidsTasks.dispatch({
          op: 'add',
          platform: 'vids',
          batchName,
          ...(batchDeliveryMode ? { deliveryMode: batchDeliveryMode } : {}),
          ...(body.uploadToDrive !== undefined ? { uploadToDrive: Boolean(body.uploadToDrive) } : {}),
          ...(body.driveFolder ? { driveFolder: String(body.driveFolder).trim() } : {}),
          autoSendToReview: Boolean(body.autoSendToReview),
          remote: remoteFlag,
          remoteOwned: remoteFlag,
          items: preparedItems,
          products: preparedItems.map(it => ({
            name: it.productName || it.name,
            segments: [it]
          }))
        });
        if (res && res.ok === false) throw Error(res.error || 'Google Vids 任务提交失败');
        const specBatchId = String(body.batchId || '').trim() || null;
        const { taskIds, addedCount, batchId } = extractCreatedBatchResult(res, preparedItems.length, specBatchId);
        if (taskIds.length > 0 || addedCount > 0) {
          tempImgIds.length = 0;
        } else {
          await cleanupTempImgs();
        }
        if (remoteFlag) {
          for (const id of taskIds) markRemoteTaskId(id);
        }
        if (gdrive && batchId && (body.uploadToDrive !== undefined || body.driveFolder || batchDeliveryMode)) {
          await gdrive.setBatchPolicy(batchId, {
            uploadToDrive: body.uploadToDrive !== undefined ? Boolean(body.uploadToDrive) : (batchDeliveryMode === 'cloud' || batchDeliveryMode === 'both'),
            driveFolder: body.driveFolder || '',
            deliveryMode: batchDeliveryMode
          });
        }
        log('info', `已接收 AI 提交的 Google Vids 批次「${batchName}」共 ${addedCount} 条任务`);
        if (remoteFlag) pushRemoteLog('info', `已提交 Google Vids 远程批次（${addedCount} 条）`, { batchId, taskIds });
        return {
          ok: true,
          platform: 'vids',
          resolution: '720p',
          countLocked: 1,
          batchId,
          batchName,
          count: addedCount,
          added: addedCount,
          taskIds,
          deliveryMode: batchDeliveryMode || 'local'
        };
      } catch (err) {
        await cleanupTempImgs();
        throw err;
      }
    }

    async function handleSubmitBatch(body = {}, isRemote = !!(body && body.remote), isMcpStrict = isRemote) {
      const remoteFlag = Boolean(isRemote || (body && body.remote));
      const strictMcp = Boolean(isMcpStrict || remoteFlag || (body && body.mcpMode));
      const safeBody = strictMcp ? stripAutoSendToReviewDeep(body) : body;
      if (remoteFlag) assertSafeRemoteBatchBody(safeBody);
      const rawPlat = String(safeBody.platform || 'flow').trim().toLowerCase();
      const tier = String(safeBody.tier || '').trim().toLowerCase();
      const platform = (rawPlat === 'flow' && tier === 'paid') ? 'flow_paid' : rawPlat;
      if (platform === 'flow') return submitFlowBatch(safeBody, remoteFlag);
      if (platform === 'flow_paid') return submitFlowPaidBatch(safeBody, remoteFlag);
      if (platform === 'vids') return submitVidsBatch(safeBody, remoteFlag);
      if (platform === 'nanobanana') return submitNanoBananaBatch(safeBody, remoteFlag);
      if (platform === 'gpt') return submitGptBatch(safeBody, remoteFlag);
      if (platform === 'colab') return submitColabBatch(safeBody, remoteFlag);
      if (platform === 'dola') {
        if (root.BAM_FEATURES?.dola === false) throw Error('Dola 已下架');
        return submitDolaBatch(safeBody, remoteFlag);
      }
      if (platform === 'runninghub') return submitRunningHubBatch(safeBody, remoteFlag);
      if (platform === 'higgsfield') return submitHiggsfieldBatch(safeBody, remoteFlag);
      if (platform === 'dreamina') return submitDreaminaBatch(safeBody, remoteFlag);
      if (platform === 'muses' || platform === 'muse') return submitMusesBatch(safeBody, remoteFlag);
      if (platform === 'muses_image' || platform === 'muse_image') return submitMusesImageBatch(safeBody, remoteFlag);
      if (platform === 'heygen') return submitHeyGenBatch(safeBody, remoteFlag);
      throw Error(`不支持的生成平台：${platform}（可选：flow / flow_paid / vids / nanobanana / gpt / colab / runninghub / muses / muses_image / heygen${root.BAM_FEATURES?.dreamina !== false ? ' / dreamina' : ''}${root.BAM_FEATURES?.higgsfield !== false ? ' / higgsfield' : ''}）`);
    }

    const tasksLogsApi = root.BAMAiModules?.createTasksLogsApi?.({
      api, DB, flowTasks, flowPaidTasks, vidsTasks, nbTasks, colabTasks, dolaTasks, hfTasks, dmTasks, rhTasks, musesTasks, musesImageTasks, heygenTasks, gdrive, taskDispatch, hostCall,
      listMergedTasks, formatTaskForAi, projectStrictMcpTask, scrubRemoteText, isRemoteOwned, assertSafeDriveFolder,
      markRemoteTaskId, remoteTaskIds, remoteEventLogs, pushRemoteLog, log
    });
    const queryTasksSnapshot = (...args) => tasksLogsApi.queryTasksSnapshot(...args);
    const handleGetTasks = (...args) => tasksLogsApi.handleGetTasks(...args);
    async function handleTaskAction(body = {}, isRemote = false, isMcpStrict = isRemote) {
      const strictMcp = Boolean(isMcpStrict || isRemote || body?.remote || body?.mcpMode);
      const action = String(body.action || body.op || '').trim();
      const id = String(body.id || body.taskId || '').trim();
      const batchId = String(body.batchId || '').trim();
      const rawPlat = String(body.platform || '').trim().toLowerCase();

      if (strictMcp && MCP_BLOCKED_TASK_ACTIONS.has(action)) {
        const err = Error(`forbidden: task action "${action}" is disabled on MCP`);
        err.httpStatus = 403;
        throw err;
      }

      const targetMod = (id.startsWith('fp_') || rawPlat === 'flow_paid' || batchId.startsWith('fp_'))
        ? (flowPaidTasks ? { plat: 'flow_paid', mod: flowPaidTasks } : null)
        : ((id.startsWith('vids_') || rawPlat === 'vids' || batchId.startsWith('vids_'))
          ? (vidsTasks ? { plat: 'vids', mod: vidsTasks } : null)
          : null);

      if (!targetMod) {
        return tasksLogsApi.handleTaskAction(body, isRemote, strictMcp);
      }

      if (isRemote && action === 'clearAll') {
        throw Error('安全拦截：远程通道禁止执行全局清空操作');
      }
      if (isRemote && (id || batchId)) {
        const allTasks = await listMergedTasks();
        if (id) {
          const match = allTasks.find(t => t && t.id === id);
          if (!isRemoteOwned(match)) throw Error('安全拦截：远程通道仅允许操作远程提交的任务');
        }
        if (batchId) {
          const matched = allTasks.filter(t => t && (t.batchId === batchId || t.productId === batchId));
          if (!matched.length || !matched.every(isRemoteOwned)) {
            throw Error('安全拦截：远程通道仅允许操作远程提交的批次任务');
          }
        }
      }

      const { plat, mod } = targetMod;
      if (action === 'setRunning') {
        if (isRemote) {
          const allTasks = await listMergedTasks();
          const ownTasks = allTasks.filter(t => isRemoteOwned(t) && (t.platform === plat || String(t.id || '').startsWith(plat === 'flow_paid' ? 'fp_' : 'vids_')));
          const wantRunning = !!body.running;
          let affected = 0;
          for (const t of ownTasks) {
            if (!wantRunning && t.status === 'queued') {
              await mod.dispatch({ op: 'pause', id: t.id }).catch(() => {});
              affected++;
            } else if (wantRunning && t.status === 'paused') {
              await mod.dispatch({ op: 'unpause', id: t.id }).catch(() => {});
              affected++;
            }
          }
          if (wantRunning) await mod.dispatch({ op: 'setRunning', running: true }).catch(() => {});
          return { ok: true, scope: 'remote', platform: plat, running: wantRunning, affected };
        }
        await mod.dispatch({ op: 'setRunning', running: !!body.running });
        return { ok: true, platform: plat, running: !!body.running };
      }

      if (action === 'retryBatch' && batchId) {
        const r = await mod.dispatch({ op: 'retryBatch', batchId, force: !!body.force });
        return { ok: true, platform: plat, batchId, ...(r && typeof r === 'object' ? r : {}) };
      }
      if (action === 'cancelBatch' && batchId) {
        const allTasks = await listMergedTasks();
        const matched = allTasks.filter(t => t && (t.batchId === batchId || t.productId === batchId) && (!isRemote || isRemoteOwned(t)));
        let cancelled = 0;
        for (const t of matched) {
          await mod.dispatch({ op: 'cancel', id: t.id }).catch(() => {});
          cancelled++;
        }
        return { ok: true, platform: plat, batchId, cancelled };
      }
      if (action === 'clearDone') {
        const r = await mod.dispatch({ op: 'clearDone' });
        return { ok: true, platform: plat, ...(r && typeof r === 'object' ? r : {}) };
      }

      const opMap = { pause: 'pause', resume: 'unpause', unpause: 'unpause', retry: 'retry', redownload: 'redownload', cancel: 'cancel', remove: 'remove', delete: 'remove' };
      const mappedOp = opMap[action];
      if (mappedOp && id) {
        const r = await mod.dispatch({ op: mappedOp, id, ...(mappedOp === 'retry' ? { force: !!body.force } : {}) });
        return { ok: true, platform: plat, action, id, ...(r && typeof r === 'object' ? r : {}) };
      }

      return tasksLogsApi.handleTaskAction(body, isRemote, strictMcp);
    }
    const handleLogs = (...args) => tasksLogsApi.handleLogs(...args);

    async function handleSignTransfer(body = {}, isRemote = false, callerAgent = '', isMcpStrict = isRemote) {
      const strictMcp = Boolean(isMcpStrict || isRemote);
      const rawFiles = Array.isArray(body?.files)
        ? body.files
        : ((body?.consoleTaskId || body?.name) ? [body] : []);
      if (!rawFiles.length) {
        throw Error('files 不能为空（请传 1~50 个文件项 { name, mimeType?, sha256?, consoleTaskId? }）');
      }
      if (rawFiles.length > 50) {
        throw Error('单次最多签发 50 个文件');
      }

      const hasConsoleTaskId = rawFiles.some(f => f && typeof f === 'object' && String(f.consoleTaskId || '').trim());
      let localTaskMap = null;
      if (hasConsoleTaskId) {
        const allTasks = await listMergedTasks().catch(() => []);
        localTaskMap = new Map();
        for (const t of allTasks) {
          if (isRemote && !isRemoteOwned(t)) continue;
          if (t && t.id) localTaskMap.set(String(t.id), t);
        }
      }

      const resolvedByIndex = new Map();
      const pendingForWorker = [];
      const pendingIndices = [];

      for (let i = 0; i < rawFiles.length; i++) {
        const rawItem = rawFiles[i];
        const item = (rawItem && typeof rawItem === 'object') ? rawItem : { name: String(rawItem || `file_${i + 1}`) };
        const cid = String(item.consoleTaskId || '').trim();
        if (cid && localTaskMap && localTaskMap.has(cid)) {
          const t = localTaskMap.get(cid);
          const cloudUrl = String(t.cloudVideoUrl || '').trim();
          const rawFile = String(t.file || t.filePath || '').trim();
          let resolvedLocalPath = '';
          if (!isRemote && !strictMcp && rawFile) {
            const r = await hostCall(`/internal/resolve-video?path=${encodeURIComponent(rawFile)}`, 'GET', null, 3000).catch(() => null);
            resolvedLocalPath = (r && r.exists && r.path) ? r.path : rawFile;
          }
          if (cloudUrl || (!isRemote && !strictMcp && resolvedLocalPath)) {
            const guessName = String(item.name || (rawFile ? rawFile.replace(/\\/g, '/').split('/').pop() : `${cid}.mp4`)).trim();
            const guessMime = String(item.mimeType || (
              /\.png$/i.test(guessName) ? 'image/png'
                : /\.jpe?g$/i.test(guessName) ? 'image/jpeg'
                  : /\.webp$/i.test(guessName) ? 'image/webp'
                    : /\.wav$/i.test(guessName) ? 'audio/wav'
                      : /\.mp3$/i.test(guessName) ? 'audio/mpeg'
                        : 'video/mp4'
            ));
            const entry = {
              name: guessName,
              mimeType: guessMime,
              consoleTaskId: cid,
              alreadyExists: true,
              uploadRequired: false,
              uploadUrl: '',
              downloadUrl: cloudUrl || '',
              cloudVideoUrl: cloudUrl || '',
              curlCommand: ''
            };
            if (!isRemote && !strictMcp) entry.localPath = resolvedLocalPath;
            resolvedByIndex.set(i, entry);
            continue;
          }
        }
        pendingIndices.push(i);
        pendingForWorker.push(item);
      }

      if (!pendingForWorker.length) {
        const items = rawFiles.map((_, idx) => resolvedByIndex.get(idx));
        const resObj = {
          ok: true,
          count: items.length,
          alreadyExistsCount: items.length,
          files: items,
          items
        };
        return strictMcp ? stripStrictKeys(resObj) : resObj;
      }

      if (typeof museBridge?.signTransfer === 'function') {
        const directRes = await museBridge.signTransfer({ ...body, files: pendingForWorker, ...(callerAgent ? { fromAgent: callerAgent } : {}) });
        const dList = Array.isArray(directRes?.files) ? directRes.files : (Array.isArray(directRes?.items) ? directRes.items : []);
        for (let j = 0; j < pendingIndices.length; j++) {
          if (dList[j] !== undefined) resolvedByIndex.set(pendingIndices[j], dList[j]);
        }
        const merged = rawFiles.map((_, idx) => resolvedByIndex.get(idx)).filter(Boolean);
        const resObj = { ...(directRes && typeof directRes === 'object' ? directRes : {}), ok: true, count: merged.length, files: merged, items: merged };
        return strictMcp ? stripStrictKeys(resObj) : resObj;
      }

      let credErr = '';
      let creds = null;
      if (typeof museBridge?.getCredentials === 'function') {
        creds = await museBridge.getCredentials().catch(e => { credErr = String(e?.message || e || ''); return null; });
      } else if (typeof museBridge?.dispatch === 'function') {
        creds = await museBridge.dispatch({ op: 'credentials' }).catch(e => { credErr = String(e?.message || e || ''); return null; });
      }
      const pub = typeof museBridge?.publicState === 'function' ? museBridge.publicState() : null;
      const workerUrl = String(creds?.workerUrl || pub?.workerUrl || '').trim().replace(/\/+$/, '');
      const apiKey = String(creds?.apiKey || creds?.museToken || '').trim();
      if (!workerUrl) {
        throw Error(credErr || '尚未配置火云 MCP 网关，无法签发跨账户高速直传链接');
      }
      if (!apiKey) {
        throw Error(credErr || '火云 API 密钥尚未就绪，请先解锁主密码或配置云网关');
      }

      const headers = {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      };
      if (callerAgent) {
        headers['X-BAM-Agent'] = /^[\x20-\x7e]+$/.test(callerAgent) ? callerAgent : encodeURIComponent(callerAgent);
      }

      const res = await fetch(`${workerUrl}/api/v1/assets/sign-transfer`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...body, files: pendingForWorker }),
        signal: AbortSignal.timeout(25000)
      });
      const workerData = await res.json().catch(() => ({}));
      if (!res.ok || workerData?.ok === false) {
        throw Error(workerData?.error || `火云直传签发失败（HTTP ${res.status}）`);
      }
      const workerList = Array.isArray(workerData.files)
        ? workerData.files
        : (Array.isArray(workerData.items) ? workerData.items : []);
      for (let j = 0; j < pendingIndices.length; j++) {
        if (workerList[j] !== undefined) resolvedByIndex.set(pendingIndices[j], workerList[j]);
      }
      const merged = rawFiles.map((_, idx) => resolvedByIndex.get(idx)).filter(Boolean);
      const outObj = {
        ...workerData,
        ok: true,
        count: merged.length,
        files: merged,
        items: merged
      };
      return strictMcp ? stripStrictKeys(outObj) : outObj;
    }

    async function routeRequest(req) {
      const safeReq = (req && typeof req === 'object') ? req : {};
      const method = String(safeReq.method || 'GET').toUpperCase();
      const path = String(safeReq.path || '');
      const query = (safeReq.query && typeof safeReq.query === 'object') ? safeReq.query : {};
      const body = (safeReq.body && typeof safeReq.body === 'object') ? safeReq.body : {};
      const isRemote = !!(safeReq.remote || safeReq.source === 'muse');
      const effectiveRemote = Boolean(isRemote || (body && body.remote));
      const isMcpStrict = Boolean(effectiveRemote || safeReq.mcpMode || String(safeReq.headers?.['x-bam-mcp'] || safeReq.headers?.['X-BAM-MCP'] || '') === '1');
      const callerAgent = extractCallerAgent(safeReq, query, body);
      if (isMcpStrict) {
        if (path === '/api/v1/accounts' || path === '/api/v1/accounts/action' || path === '/api/v1/accounts/manage' || path === '/api/v1/logs') {
          return { status: '403 Forbidden', data: { ok: false, error: 'forbidden: endpoint disabled on MCP' } };
        }
        if (!REVIEW_API_ENABLED && (path === '/api/v1/review' || path.startsWith('/api/v1/review/'))) {
          return { status: '403 Forbidden', data: { ok: false, error: 'review_api_disabled', message: '当前版本已暂时关闭审片台接口' } };
        }
      }
      if (isRemote) {
        const remoteAllowed = new Set([
          '/api/v1/status',
          '/api/v1/schema',
          '/api/v1/ai-docs',
          '/api/v1/tts',
          '/api/v1/elevenlabs/tts',
          '/api/v1/voice-lock/voices',
          '/api/v1/voice-lock/sts',
          '/api/v1/batches',
          '/api/v1/jobs/batch',
          '/api/v1/tasks',
          '/api/v1/tasks/action',
          '/api/v1/long-tasks',
          '/api/v1/long-tasks/action',
          '/api/v1/team/groups',
          '/api/v1/team/group-rules',
          '/api/v1/team/dispatch',
          '/api/v1/team/talk',
          '/api/v1/team/receipt',
          '/api/v1/assets/sign-transfer'
        ]);
        if (!remoteAllowed.has(path) && !/^\/api\/v1\/batches\/[^/]+$/.test(path)) {
          return { status: '403 Forbidden', data: { ok: false, error: '安全拦截：远程通道禁止访问本机磁盘配置或私有接口' } };
        }
        if (method === 'POST' && ['/api/v1/batches', '/api/v1/jobs/batch', '/api/v1/tasks', '/api/v1/long-tasks'].includes(path)) {
          assertSafeRemoteBatchBody(body);
        } else if (method === 'POST' && path === '/api/v1/tasks/action' && body?.driveFolder) {
          assertSafeDriveFolder(body.driveFolder, 'driveFolder');
        }
      } else if (effectiveRemote) {
        if (method === 'POST' && ['/api/v1/batches', '/api/v1/jobs/batch', '/api/v1/tasks', '/api/v1/long-tasks'].includes(path)) {
          assertSafeRemoteBatchBody(body);
        } else if (method === 'POST' && path === '/api/v1/tasks/action' && body?.driveFolder) {
          assertSafeDriveFolder(body.driveFolder, 'driveFolder');
        }
      }

      if (callerAgent) markMcpCall('start', callerAgent);
      try {
        return await executeRoute({ method, path, query, body, effectiveRemote, isMcpStrict, callerAgent });
      } catch (err) {
        if (err && err.httpStatus === 403) {
          return { status: '403 Forbidden', data: { ok: false, error: String(err.message || err) } };
        }
        throw err;
      } finally {
        if (callerAgent) markMcpCall('end', callerAgent);
      }
    }

    async function executeRoute({ method, path, query, body, effectiveRemote, isMcpStrict = effectiveRemote, callerAgent }) {
      const strictMcp = Boolean(isMcpStrict || effectiveRemote);

      const wrapOut = async fn => {
        const data = await fn();
        return { status: '200 OK', data: strictMcp ? redactRemoteOutput(data) : data };
      };

      if (method === 'GET' && path === '/api/v1/status') return wrapOut(() => handleStatus(effectiveRemote, strictMcp));
      if (method === 'GET' && path === '/api/v1/schema') return wrapOut(() => handleGetSchema(query, strictMcp));
      if (method === 'GET' && path === '/api/v1/ai-docs') return wrapOut(() => handleGetAiDocs(strictMcp));
      if (method === 'GET' && path === '/api/v1/accounts') {
        if (strictMcp) return { status: '403 Forbidden', data: { ok: false, error: 'forbidden: endpoint disabled on MCP' } };
        return wrapOut(() => handleListAccounts(query, effectiveRemote));
      }
      if (method === 'GET' && path === '/api/v1/interop/accounts') {
        if (strictMcp) return { status: '403 Forbidden', data: { ok: false, error: 'forbidden: local interop only' } };
        if (!yCookieInterop) return { status: '501 Not Implemented', data: { ok: false, error: 'interop module unavailable' } };
        return wrapOut(() => yCookieInterop.listInteropAccounts({ ...query, actor: callerAgent || 'new-muse' }));
      }
      if (method === 'POST' && path === '/api/v1/interop/import-accounts') {
        if (strictMcp) return { status: '403 Forbidden', data: { ok: false, error: 'forbidden: local interop only' } };
        if (!yCookieInterop) return { status: '501 Not Implemented', data: { ok: false, error: 'interop module unavailable' } };
        return wrapOut(() => yCookieInterop.importInteropAccounts(body || {}, { actor: callerAgent || 'new-muse' }));
      }
      if (method === 'POST' && path === '/api/v1/interop/cookies/import') {
        if (strictMcp) return { status: '403 Forbidden', data: { ok: false, error: 'forbidden: local interop only' } };
        if (!yCookieInterop) return { status: '501 Not Implemented', data: { ok: false, error: 'interop module unavailable' } };
        return wrapOut(() => yCookieInterop.importCookiesToContainer(body?.containerId || body?.storeId, body?.rawText ?? body?.cookies, {
          platform: body?.platform,
          domains: body?.domains,
          actor: callerAgent || 'new-muse'
        }));
      }
      if (method === 'POST' && path === '/api/v1/interop/cookies/export') {
        if (strictMcp) return { status: '403 Forbidden', data: { ok: false, error: 'forbidden: local interop only' } };
        if (!yCookieInterop) return { status: '501 Not Implemented', data: { ok: false, error: 'interop module unavailable' } };
        return wrapOut(() => yCookieInterop.exportContainerCookies(body?.containerId || body?.storeId, {
          platform: body?.platform,
          domains: body?.domains,
          actor: callerAgent || 'new-muse'
        }));
      }
      if (method === 'GET' && path === '/api/v1/interop/permissions') {
        if (strictMcp) return { status: '403 Forbidden', data: { ok: false, error: 'forbidden: local interop only' } };
        if (!yPermissions) return { status: '501 Not Implemented', data: { ok: false, error: 'permission module unavailable' } };
        return wrapOut(() => yPermissions.dispatch({ op: 'get' }));
      }
      if (method === 'POST' && path === '/api/v1/interop/permissions') {
        if (strictMcp) return { status: '403 Forbidden', data: { ok: false, error: 'forbidden: local interop only' } };
        if (!yPermissions) return { status: '501 Not Implemented', data: { ok: false, error: 'permission module unavailable' } };
        return wrapOut(() => yPermissions.dispatch({ op: body?.op || 'save', ...(body || {}) }));
      }
      if (method === 'POST' && (path === '/api/v1/accounts/action' || path === '/api/v1/accounts/manage')) {
        if (strictMcp) return { status: '403 Forbidden', data: { ok: false, error: 'forbidden: endpoint disabled on MCP' } };
        return wrapOut(() => handleAccountAction(body, effectiveRemote));
      }
      if (method === 'POST' && path === '/api/v1/tts') {
        return wrapOut(async () => {
          const res = await handleTtsSynthesize(body, strictMcp);
          return strictMcp ? stripStrictKeys(res) : res;
        });
      }
      if (method === 'POST' && path === '/api/v1/elevenlabs/tts') {
        return wrapOut(async () => {
          if (!elevenLabs) throw Error('ElevenLabs 模块未加载');
          const isBatch = Array.isArray(body?.items) && body.items.length > 0;
          const payload = {
            ...body,
            saveLocal: strictMcp ? false : (body?.saveLocal !== false)
          };
          const res = await elevenLabs.dispatch({ op: isBatch ? 'ttsBatch' : 'tts', ...payload });
          if (!isBatch && res && typeof res === 'object') {
            const copy = { ...res };
            if (strictMcp && copy.audioBase64 && body?.includeAudioBase64 !== false) {
              copy.audioDataUrl = `data:audio/mpeg;base64,${copy.audioBase64}`;
            }
            if (body?.includeAudioBase64 === false || (!strictMcp && body?.includeAudioBase64 !== true)) {
              delete copy.audioBase64;
            }
            return strictMcp ? stripStrictKeys(copy) : copy;
          }
          return strictMcp ? stripStrictKeys(res) : res;
        });
      }
      if (method === 'GET' && path === '/api/v1/voice-lock/voices') {
        return wrapOut(async () => {
          if (!elevenLabs) throw Error('ElevenLabs 模块未加载');
          const [st, vs] = await Promise.all([
            elevenLabs.dispatch({ op: 'state' }),
            elevenLabs.dispatch({ op: 'voices' })
          ]);
          if (strictMcp) {
            const { elOkEnabled, elTotalRem } = computeElevenLabsQuota(st);
            const customList = Array.isArray(vs?.custom) ? vs.custom : [];
            return {
              ok: true,
              available: elOkEnabled > 0 && elTotalRem > 0,
              availableQuota: elTotalRem,
              quotaUnit: 'chars',
              premadeVoices: Array.isArray(vs?.premade) ? vs.premade : [],
              customVoices: customList.map(v => ({
                voice_id: v?.voice_id || '',
                name: v?.name || ''
              })),
              ttsModels: vs?.ttsModels || [],
              stsModels: vs?.stsModels || []
            };
          }
          return {
            ok: true,
            elevenlabs: {
              totalKeys: st.totalKeys,
              okKeys: st.okKeys,
              totalRem: st.totalRem,
              estimatedMinutes: st.estimatedMinutes
            },
            premadeVoices: vs.premade,
            customVoices: vs.custom,
            ttsModels: vs.ttsModels || [],
            stsModels: vs.stsModels || [],
            stsDefaults: vs.stsDefaults
          };
        });
      }
      if (method === 'GET' && path === '/api/v1/voice-lock/keys-internal') {
        if (strictMcp) return { status: '403 Forbidden', data: { ok: false, error: '安全拦截：远程通道禁止读取本机 Key' } };
        if (!elevenLabs) return { status: '200 OK', data: { ok: true, keys: [] } };
        const keys = await elevenLabs.dispatch({ op: 'exportForLocalRunner' });
        return { status: '200 OK', data: { ok: true, keys } };
      }
      if (method === 'POST' && path === '/api/v1/voice-lock/sts') {
        return wrapOut(async () => {
          if (!elevenLabs) throw Error('ElevenLabs 模块未加载');
          const audioRef = body?.audio || body?.audioUrl || body?.audioDataUrl || '';
          if (!audioRef && (body?.text || (Array.isArray(body?.items) && body.items.length > 0))) {
            const isBatch = Array.isArray(body?.items) && body.items.length > 0;
            const payload = {
              ...body,
              saveLocal: strictMcp ? false : (body?.saveLocal !== false)
            };
            const res = await elevenLabs.dispatch({ op: isBatch ? 'ttsBatch' : 'tts', ...payload });
            if (!isBatch && res && typeof res === 'object') {
              const copy = { ...res };
              if (strictMcp && copy.audioBase64 && body?.includeAudioBase64 !== false) {
                copy.audioDataUrl = `data:audio/mpeg;base64,${copy.audioBase64}`;
                copy.dataUrl = copy.audioDataUrl;
              }
              if (body?.includeAudioBase64 === false || (!strictMcp && body?.includeAudioBase64 !== true)) {
                delete copy.audioBase64;
              }
              return strictMcp ? stripStrictKeys(copy) : copy;
            }
            return strictMcp ? stripStrictKeys(res) : res;
          }
          if (!audioRef) throw Error('请提供 audio（音频 URL、dataURL 或本机路径）或直接传 text 走 ElevenLabs TTS');
          if (effectiveRemote) assertSafeRemoteMediaRef(audioRef, 'audio');
          const au = await fetchMediaBlob(audioRef, 'audio', { remote: effectiveRemote });
          const out = await elevenLabs.convertSTS({
            audioBlob: au.blob,
            audioName: au.name || 'input.wav',
            voice: body.voice || body.voice_id || 'Brian',
            model_id: body.model_id || body.model || 'eleven_multilingual_sts_v2',
            seed: body.seed,
            stability: body.stability ?? body.voice_settings?.stability,
            similarity_boost: body.similarity_boost ?? body.voice_settings?.similarity_boost,
            style: body.style ?? body.voice_settings?.style,
            use_speaker_boost: body.use_speaker_boost ?? body.voice_settings?.use_speaker_boost,
            remove_background_noise: body.remove_background_noise
          });
          const buf = new Uint8Array(await out.blob.arrayBuffer());
          let bin = '';
          for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
          const outObj = {
            ok: true,
            engine: 'elevenlabs',
            model_id: out.model_id,
            voice: out.voice,
            ...(strictMcp ? {} : { keyMask: out.keyMask }),
            seed: out.seed,
            voice_settings: out.voice_settings,
            mime: out.mime,
            bytes: buf.length,
            audioDataUrl: `data:${out.mime};base64,${btoa(bin)}`
          };
          return strictMcp ? stripStrictKeys(outObj) : outObj;
        });
      }
      if (method === 'POST' && (path === '/api/v1/batches' || path === '/api/v1/jobs/batch' || path === '/api/v1/tasks')) return wrapOut(() => handleSubmitBatch(body, effectiveRemote, strictMcp));
      if (method === 'GET' && path === '/api/v1/tasks') return wrapOut(() => handleGetTasks(query, effectiveRemote, strictMcp));
      if (method === 'GET' && /^\/api\/v1\/batches\/[^/]+$/.test(path)) {
        const bid = safeDecodeUri(path.split('/').pop());
        return wrapOut(() => handleGetTasks({ ...query, batchId: bid }, effectiveRemote, strictMcp));
      }
      if (method === 'POST' && path === '/api/v1/tasks/action') return wrapOut(() => handleTaskAction(body, effectiveRemote, strictMcp));
      if (method === 'GET' && path === '/api/v1/logs') {
        if (strictMcp) return { status: '403 Forbidden', data: { ok: false, error: 'forbidden: endpoint disabled on MCP' } };
        return wrapOut(() => handleLogs(query, effectiveRemote));
      }
      if (method === 'GET' && path === '/api/v1/drive') {
        if (strictMcp) return { status: '403 Forbidden', data: { ok: false, error: '安全拦截：远程通道禁止访问本机配置接口' } };
        return { status: '200 OK', data: { ok: true, config: gdrive ? await gdrive.publicConfig() : null } };
      }
      if (method === 'POST' && path === '/api/v1/drive/config') {
        if (strictMcp) return { status: '403 Forbidden', data: { ok: false, error: '安全拦截：远程通道禁止访问本机配置接口' } };
        if (!gdrive) throw Error('Google 网盘模块未加载');
        const updated = await gdrive.dispatch({ op: 'saveConfig', config: body });
        return { status: '200 OK', data: { ok: true, config: updated } };
      }
      if (method === 'POST' && path === '/api/v1/drive/test') {
        if (strictMcp) return { status: '403 Forbidden', data: { ok: false, error: '安全拦截：远程通道禁止访问本机配置接口' } };
        if (!gdrive) throw Error('Google 网盘模块未加载');
        return { status: '200 OK', data: await gdrive.dispatch({ op: 'test' }) };
      }
      if (method === 'GET' && path === '/api/v1/long-tasks') {
        if (!longTasks) throw Error('本地长任务模块未加载');
        return wrapOut(() => longTasks.listJobs(query, effectiveRemote, strictMcp));
      }
      if (method === 'POST' && path === '/api/v1/long-tasks') {
        if (!longTasks) throw Error('本地长任务模块未加载');
        if (strictMcp) {
          const rawMode = String(body?.mode || '').trim().toLowerCase();
          if (rawMode === 'schedule' || body?.everyMinutes || body?.dailyAt || body?.routineOp === 'loginCheck' || body?.routineOp) {
            return { status: '403 Forbidden', data: { ok: false, error: 'forbidden: schedule and loginCheck long tasks are disabled on MCP' } };
          }
        }
        const safeLtBody = strictMcp ? stripAutoSendToReviewDeep(body) : body;
        return wrapOut(async () => ({ ok: true, job: await longTasks.createJob(safeLtBody, effectiveRemote, strictMcp) }));
      }
      if (method === 'POST' && path === '/api/v1/long-tasks/action') {
        if (!longTasks) throw Error('本地长任务模块未加载');
        if (strictMcp) {
          const ltAction = String(body?.action || body?.op || '').trim();
          if (['setAutoHeal', 'saveConfig', 'loginCheck', 'runNow'].includes(ltAction)) {
            return { status: '403 Forbidden', data: { ok: false, error: `forbidden: long-task action "${ltAction}" is disabled on MCP` } };
          }
        }
        return wrapOut(() => longTasks.manageJob(body, effectiveRemote, strictMcp));
      }
      if (method === 'GET' && path === '/api/v1/muse') {
        if (strictMcp) return { status: '403 Forbidden', data: { ok: false, error: '安全拦截：远程通道禁止访问本机配置接口' } };
        if (!museBridge) throw Error('远程 MCP 云桥接模块未加载');
        return { status: '200 OK', data: { ok: true, muse: await museBridge.dispatch({ op: 'state' }) } };
      }
      if (method === 'POST' && path === '/api/v1/muse/config') {
        if (strictMcp) return { status: '403 Forbidden', data: { ok: false, error: '安全拦截：远程通道禁止访问本机配置接口' } };
        if (!museBridge) throw Error('远程 MCP 云桥接模块未加载');
        return { status: '200 OK', data: { ok: true, muse: await museBridge.dispatch({ op: 'saveConfig', config: body }) } };
      }
      if (method === 'POST' && path === '/api/v1/muse/test') {
        if (strictMcp) return { status: '403 Forbidden', data: { ok: false, error: '安全拦截：远程通道禁止访问本机配置接口' } };
        if (!museBridge) throw Error('远程 MCP 云桥接模块未加载');
        return { status: '200 OK', data: await museBridge.dispatch({ op: 'test' }) };
      }
      const wrapTeamOut = fn => wrapOut(async () => {
        const data = await fn();
        return strictMcp ? sanitizeTeamPayloadForRemote(data) : data;
      });
      if (method === 'GET' && path === '/api/v1/team/groups') {
        if (!museTeam) throw Error('团队协同模块未加载');
        const includeAllGroups = strictMcp
          ? false
          : (query.includeAllGroups === '1' || query.includeAllGroups === 'true' || query.includeAllGroups === true);
        return wrapTeamOut(() => museTeam.dispatch({
          op: 'listTeamGroups',
          ...(callerAgent ? { callerAgent } : {}),
          remote: effectiveRemote,
          ...(strictMcp ? { mcpMode: true } : {}),
          includeAllGroups
        }));
      }
      if (method === 'GET' && path === '/api/v1/team/group-rules') {
        if (!museTeam) throw Error('团队协同模块未加载');
        return wrapTeamOut(() => museTeam.dispatch({
          op: 'getGroupRules',
          groupId: query.groupId || '',
          groupName: query.groupName || '',
          accountId: query.accountId || ''
        }));
      }
      if (method === 'POST' && path === '/api/v1/team/group-rules') {
        if (!museTeam) throw Error('团队协同模块未加载');
        return wrapTeamOut(() => museTeam.dispatch({
          op: 'setGroupRules',
          groupId: body.groupId || '',
          groupName: body.groupName || '',
          roleTitle: body.roleTitle || '',
          rulesMarkdown: body.rulesMarkdown || '',
          updatedBy: body.updatedBy || (effectiveRemote ? 'remote_mcp' : 'local_api')
        }));
      }
      if (method === 'POST' && path === '/api/v1/team/dispatch') {
        if (!museTeam) throw Error('团队协同模块未加载');
        const { payload: dpReq, dispatchId: preId, fromAgent, startedAt } = buildTeamDispatchReq(body, callerAgent);
        const dpP = museTeam.dispatch(dpReq);
        dpP.catch(() => {});
        let tm = null;
        const raceRes = await Promise.race([
          dpP.then(data => ({ done: true, data })),
          new Promise(resolve => { tm = setTimeout(() => resolve({ done: false }), 18000); tm?.unref?.(); })
        ]).finally(() => { if (tm) clearTimeout(tm); });
        if (raceRes.done) {
          const outObj = (raceRes.data && typeof raceRes.data === 'object') ? { ...raceRes.data } : { ok: true, result: raceRes.data };
          if (!outObj.dispatchId) outObj.dispatchId = preId;
          return {
            status: '200 OK',
            data: strictMcp ? redactRemoteOutput(sanitizeTeamPayloadForRemote(outObj)) : outObj
          };
        }
        let matched = null;
        try {
          const stRes = await Promise.race([
            museTeam.dispatch({ op: 'getDispatchStatus', limit: 5 }),
            new Promise(r => { const t2 = setTimeout(() => r(null), 1500); t2?.unref?.(); })
          ]);
          const list = Array.isArray(stRes?.dispatches) ? stRes.dispatches : [];
          matched = list.find(d => d && d.dispatchId === preId)
            || (body?.taskId ? list.find(d => d && d.taskId === String(body.taskId) && Number(d.createdAt || 0) >= startedAt - 1000) : null)
            || list.find(d => d && Number(d.createdAt || 0) >= startedAt - 1000)
            || null;
        } catch (_) {}
        const fallbackData = {
          ok: true,
          async: true,
          dispatchId: String(matched?.dispatchId || preId),
          status: String(matched?.status || 'running'),
          targetGroup: String(matched?.groupName || body?.targetGroup || ''),
          targetAccountId: String(matched?.targetAccountId || body?.targetAccountId || ''),
          targetLabel: String(matched?.targetLabel || ''),
          ...(fromAgent ? { fromAgent } : {}),
          note: '派单已送出并正在后台执行，可调用 GET /api/v1/team/dispatch 查看实时状态与回复'
        };
        return {
          status: '200 OK',
          data: strictMcp ? redactRemoteOutput(sanitizeTeamPayloadForRemote(fallbackData)) : fallbackData
        };
      }
      if (method === 'POST' && path === '/api/v1/team/talk') {
        if (!museTeam) throw Error('团队协同模块未加载');
        const talkStartedAt = Date.now();
        const fromAgent = String(body?.fromAgent || callerAgent || '').trim();
        const res = await museTeam.dispatch({
          op: 'talkToAgent',
          ...body,
          ...(strictMcp ? { remote: effectiveRemote, mcpMode: true, teamMembersOnly: true } : {}),
          ...(fromAgent ? { fromAgent } : {})
        });
        const r = (res && typeof res === 'object') ? res : {};
        if (r.ok === false && r.status === 403) {
          const errPayload = strictMcp ? redactRemoteOutput(sanitizeTeamPayloadForRemote(r)) : r;
          return { status: '403 Forbidden', data: errPayload };
        }
        const elapsedMs = Number.isFinite(Number(r.elapsedMs)) ? Number(r.elapsedMs) : (Date.now() - talkStartedAt);
        const replyText = r.replyText !== undefined ? r.replyText : (r.text !== undefined ? r.text : '');
        const outPayload = {
          ...r,
          ok: r.ok !== false,
          from: r.from || fromAgent || '',
          to: r.to || r.targetLabel || r.targetAccountId || String(body?.target || ''),
          targetLabel: r.targetLabel || r.to || '',
          replyText: String(replyText || ''),
          receipt: r.receipt !== undefined ? r.receipt : null,
          dispatchId: r.dispatchId || body?.dispatchId || '',
          elapsedMs
        };
        return {
          status: '200 OK',
          data: strictMcp ? redactRemoteOutput(sanitizeTeamPayloadForRemote(outPayload)) : outPayload
        };
      }
      if (method === 'GET' && path === '/api/v1/team/dispatch') {
        if (!museTeam) throw Error('团队协同模块未加载');
        return wrapTeamOut(() => museTeam.dispatch({
          op: 'getDispatchStatus',
          dispatchId: query.dispatchId || '',
          batch: query.batch || '',
          limit: query.limit ? Number(query.limit) : 20
        }));
      }
      if (method === 'POST' && path === '/api/v1/team/receipt') {
        if (!museTeam) throw Error('团队协同模块未加载');
        const receiptBody = (callerAgent && !body.fromAgent) ? { ...body, fromAgent: callerAgent } : { ...body };
        if (!REVIEW_API_ENABLED) {
          const dispatchIdRaw = String(receiptBody.dispatchId || '').replace(/^#+/, '').trim();
          const revId = String(receiptBody.revisionId || '').replace(/^#+/, '').trim();
          const taskIdRaw = String(receiptBody.taskId || '').replace(/^#+/, '').trim();
          const isPureReview = (!dispatchIdRaw && /^REV-/i.test(revId)) || (dispatchIdRaw && /^REV-/i.test(dispatchIdRaw));
          const hasValidDispatch = Boolean(
            (dispatchIdRaw && !/^REV-/i.test(dispatchIdRaw))
            || (revId && !/^REV-/i.test(revId))
            || (taskIdRaw && !/^REV-/i.test(taskIdRaw))
          );
          if (isPureReview || !hasValidDispatch) {
            return {
              status: '403 Forbidden',
              data: {
                ok: false,
                error: 'review_api_disabled',
                message: '当前版本已暂时关闭审片台接口，仅接受 Muse 组长派单回执'
              }
            };
          }
          receiptBody.reviewApiDisabled = true;
        }
        return wrapTeamOut(() => museTeam.dispatch({
          op: 'reportRevisionResult',
          reviewApiDisabled: !REVIEW_API_ENABLED,
          receipt: receiptBody
        }));
      }
      if (method === 'POST' && path === '/api/v1/assets/sign-transfer') {
        return wrapOut(() => handleSignTransfer(body, effectiveRemote, callerAgent, strictMcp));
      }
      if (method === 'POST' && path === '/api/v1/review/cleanup') {
        if (strictMcp && !REVIEW_API_ENABLED) {
          return { status: '403 Forbidden', data: { ok: false, error: 'review_api_disabled', message: '当前版本已暂时关闭审片台接口' } };
        }
        if (effectiveRemote && String(body?.mode || '').trim().toLowerCase() === 'all') {
          return { status: '403 Forbidden', data: { ok: false, error: '安全锁定：网络 MCP 已锁死全库清空审片台，请按批次/已审清理或在本机操作' } };
        }
        if (!museTeam) throw Error('团队协同模块未加载');
        return wrapOut(() => museTeam.dispatch({ op: 'cleanupReviewItems', ...body, fromRemote: effectiveRemote }));
      }
      if (path === '/api/v1/workbench/notify' && method === 'POST') {
        if (strictMcp) return { status: '403 Forbidden', data: { ok: false, error: '安全拦截：远程通道禁止访问本机配置接口' } };
        museTeam?.invalidateCloudCache?.();
        void museTeam?.dispatch?.({ op: 'state', force: true }).catch(() => {});
        api?.runtime?.sendMessage?.({
          event: 'bam.workbench.changed',
          reason: String(body?.reason || 'review_uploaded'),
          batch: body?.batch || '',
          slot: body?.slot || '',
          stageType: body?.stageType || '',
          id: body?.id || '',
          title: body?.title || ''
        }).catch(() => {});
        return { status: '200 OK', data: { ok: true } };
      }
      if (path === '/api/v1/workbench') {
        if (strictMcp) {
          return { status: '403 Forbidden', data: { ok: false, error: '安全拦截：仅允许本机调用 /api/v1/workbench' } };
        }
        if (method === 'GET') {
          return {
            status: '200 OK',
            data: {
              ok: true,
              state: museTeam ? await museTeam.dispatch({ op: 'state' }) : null,
              pool: museWeb ? await museWeb.getPoolStatus() : null
            }
          };
        }
        if (method === 'POST') {
          const op = String(body?.op || 'state');
          if (op === 'diagnose') {
            const allTabs = await api.tabs.query({});
            const filterAcct = String(body?.accountId || '').trim();
            let museTabs = allTabs.filter(t => /^https?:\/\/(?:[a-z0-9-]+\.)?(?:muse\.ai|meta\.com)\//i.test(t.url || '') && (!filterAcct || t.cookieStoreId === filterAcct));
            if (!museTabs.length && body?.ensureOpen && filterAcct) {
              const created = await api.tabs.create({ url: 'https://muse.ai/', cookieStoreId: filterAcct, active: false });
              await new Promise(r => setTimeout(r, 2500));
              const fresh = await api.tabs.get(created.id).catch(() => created);
              museTabs = [fresh];
            }
            const probeInPage = function () {
              try {
                const w = (typeof window.wrappedJSObject === 'object' && window.wrappedJSObject) ? window.wrappedJSObject : window;
                const bodyText = String(document.body?.innerText || '').replace(/\s+/g, ' ').trim();
                const vis = el => {
                  if (!el) return false;
                  try {
                    let cur = el;
                    while (cur && cur.nodeType === 1) {
                      const cs = getComputedStyle(cur);
                      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
                      cur = cur.parentElement;
                    }
                    if (document.hidden) return true;
                    const r = el.getBoundingClientRect();
                    return r.width > 0 || r.height > 0;
                  } catch (_) { return false; }
                };
                const composerInputs = [...document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]')].slice(0, 15).map(el => {
                  const r = el.getBoundingClientRect();
                  return {
                    tag: el.tagName,
                    id: el.id || '',
                    role: el.getAttribute('role') || '',
                    contentEditable: el.getAttribute('contenteditable') || '',
                    placeholder: el.getAttribute('placeholder') || '',
                    ariaLabel: el.getAttribute('aria-label') || '',
                    inHatchComposer: !!el.closest('[data-hatch-composer-chrome]'),
                    visible: vis(el),
                    w: Math.round(r.width),
                    h: Math.round(r.height)
                  };
                });
                const visibleButtons = [...document.querySelectorAll('button, [role="button"]')]
                  .filter(vis)
                  .slice(0, 40)
                  .map(b => ({
                    text: String(b.innerText || b.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60),
                    ariaLabel: b.getAttribute('aria-label') || '',
                    disabled: Boolean(b.disabled || b.getAttribute('aria-disabled') === 'true')
                  }));

                // Extract React Fiber ErrorBoundary captured Error instances via wrappedJSObject
                const reactErrors = [];
                const seenErrSig = new Set();
                const recordErr = (val, component, where) => {
                  if (!val || typeof val !== 'object') return;
                  try {
                    const msg = val.message !== undefined ? String(val.message) : '';
                    const stack = val.stack !== undefined ? String(val.stack) : '';
                    const name = val.name !== undefined ? String(val.name) : '';
                    if (!msg && !stack) return;
                    const sig = `${name}|${msg}|${stack.slice(0, 120)}`;
                    if (seenErrSig.has(sig)) return;
                    seenErrSig.add(sig);
                    reactErrors.push({
                      component: String(component || ''),
                      where: String(where || ''),
                      name,
                      message: msg.slice(0, 600),
                      stack: stack.slice(0, 2000)
                    });
                  } catch (_) {}
                };
                const scanObjForError = (obj, comp, where, depth = 0) => {
                  if (!obj || typeof obj !== 'object' || depth > 3) return;
                  try {
                    if (obj.message && (obj.stack || obj instanceof w.Error || obj instanceof Error)) {
                      recordErr(obj, comp, where);
                      return;
                    }
                    for (const k of ['error', 'err', 'caughtError', 'reason', 'value', 'payload']) {
                      if (k in obj && obj[k] && typeof obj[k] === 'object') {
                        scanObjForError(obj[k], comp, `${where}.${k}`, depth + 1);
                      }
                    }
                  } catch (_) {}
                };
                const visitedFibers = new Set();
                const allDom = [...document.querySelectorAll('*')];
                const errDomFirst = [
                  ...allDom.filter(el => /(出错了|出錯了|重试|重試|something went wrong|application error|critical error|try again)/i.test(el.textContent || '')),
                  ...allDom.slice(0, 500)
                ];
                for (const domEl of errDomFirst) {
                  if (reactErrors.length >= 10) break;
                  try {
                    const rawEl = domEl.wrappedJSObject || domEl;
                    const keys = Object.keys(rawEl);
                    const fKey = keys.find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
                    if (!fKey) continue;
                    let fib = rawEl[fKey];
                    let hops = 0;
                    while (fib && hops++ < 60 && !visitedFibers.has(fib)) {
                      visitedFibers.add(fib);
                      let comp = '';
                      try {
                        const t = fib.type || fib.elementType;
                        comp = typeof t === 'string' ? t : (t?.displayName || t?.name || '');
                      } catch (_) {}
                      try {
                        if (fib.stateNode && fib.stateNode.state) {
                          scanObjForError(fib.stateNode.state, comp, 'stateNode.state');
                        }
                      } catch (_) {}
                      try {
                        let ms = fib.memoizedState;
                        let mIdx = 0;
                        while (ms && mIdx++ < 25) {
                          scanObjForError(ms.memoizedState, comp, `hook[${mIdx}]`);
                          scanObjForError(ms, comp, `memoizedState[${mIdx}]`);
                          ms = ms.next;
                        }
                      } catch (_) {}
                      try {
                        if (fib.updateQueue) {
                          scanObjForError(fib.updateQueue, comp, 'updateQueue');
                          let eff = fib.updateQueue.firstEffect || fib.updateQueue.lastEffect;
                          let eIdx = 0;
                          while (eff && eIdx++ < 15) {
                            scanObjForError(eff.payload, comp, `effect[${eIdx}]`);
                            eff = eff.nextEffect;
                          }
                        }
                      } catch (_) {}
                      fib = fib.return;
                    }
                  } catch (_) {}
                }

                // Also inspect window.__lastError / console / performance resource entries
                let resourceIssues = [];
                try {
                  const resList = performance.getEntriesByType('resource') || [];
                  resourceIssues = resList
                    .filter(r => r.responseStatus >= 400 || (r.duration > 3000) || (/muse\.ai/i.test(r.name) && r.transferSize === 0 && r.decodedBodySize === 0 && r.initiatorType === 'fetch'))
                    .slice(-25)
                    .map(r => ({
                      name: String(r.name || '').slice(0, 180),
                      type: r.initiatorType || '',
                      status: r.responseStatus || 0,
                      duration: Math.round(r.duration || 0)
                    }));
                } catch (_) {}

                const hasValidInput = composerInputs.some(x => x.visible && !x.ariaLabel.includes('搜索'));
                const hasComposerChrome = !!document.querySelector('[data-hatch-composer-chrome]');
                const pageError = !hasValidInput && /(出错了|出錯了|something went wrong|unexpected error|application error|critical error occurred|try refreshing the page)/i.test(bodyText);
                const authRequired = /(auth\.muse\.ai|auth\.meta\.com|accountscenter\.meta\.com|\/login\b|\/signin\b)/i.test(location.href)
                  || (!hasValidInput && !hasComposerChrome && /(登入|登录|sign in|log in|continue with meta)/i.test(bodyText));

                let pageVisState = '';
                let shieldActive = false;
                try { pageVisState = String((w && w.document && w.document.visibilityState) || ''); } catch (_) { pageVisState = String(document.visibilityState || ''); }
                try { shieldActive = Boolean(w && w.__bamMuseVisShield); } catch (_) {}

                const compRoot = document.querySelector('[data-hatch-composer-chrome]');
                const compTa = compRoot ? compRoot.querySelector('textarea, [contenteditable="true"]') : document.querySelector('textarea');
                const isCompBtnVis = el => {
                  if (!el) return false;
                  try {
                    if (getComputedStyle(el).pointerEvents === 'none') return false;
                    let cur = el;
                    while (cur && cur.nodeType === 1) {
                      if (cur.hasAttribute('hidden') || cur.hasAttribute('inert') || cur.getAttribute('aria-hidden') === 'true') return false;
                      const cs = getComputedStyle(cur);
                      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
                      cur = cur.parentElement;
                    }
                    const r = el.getBoundingClientRect();
                    const docR = (document.body || document.documentElement)?.getBoundingClientRect?.() || { width: 0, height: 0 };
                    if (docR.width > 0 && docR.height > 0) return r.width > 1 && r.height > 1;
                    return true;
                  } catch (_) { return false; }
                };
                const composerState = {
                  present: Boolean(compRoot),
                  value: compTa ? String(compTa.tagName === 'TEXTAREA' ? (compTa.value || '') : (compTa.innerText || '')).slice(0, 300) : '',
                  valueLen: compTa ? String(compTa.tagName === 'TEXTAREA' ? (compTa.value || '') : (compTa.innerText || '')).length : 0,
                  removeAttachCount: compRoot ? [...compRoot.querySelectorAll('button[aria-label*="移除"], button[aria-label*="删除"], button[aria-label*="刪除"], button[aria-label*="Remove"], [role="button"][aria-label*="移除"], [role="button"][aria-label*="Remove"]')].filter(isCompBtnVis).length : 0,
                  buttons: compRoot ? [...compRoot.querySelectorAll('button, [role="button"]')].filter(isCompBtnVis).map(b => ({
                    text: String(b.innerText || b.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40),
                    ariaLabel: b.getAttribute('aria-label') || '',
                    type: b.getAttribute('type') || '',
                    disabled: Boolean(b.disabled || b.getAttribute('aria-disabled') === 'true')
                  })) : []
                };

                return {
                  ok: true,
                  url: location.href,
                  title: document.title || '',
                  readyState: document.readyState,
                  visibilityState: pageVisState || String(document.visibilityState || ''),
                  visibilityShieldActive: shieldActive,
                  language: navigator.language,
                  languages: [...(navigator.languages || [])],
                  userAgent: navigator.userAgent,
                  ready: hasValidInput && !pageError && !authRequired,
                  pageError,
                  authRequired,
                  bodyText: bodyText.slice(0, 900),
                  bodyTail: bodyText.slice(-1500),
                  composerState,
                  composerInputs,
                  visibleButtons,
                  reactErrors,
                  resourceIssues
                };
              } catch (err) {
                return { ok: false, probeError: String(err?.message || err), stack: String(err?.stack || '') };
              }
            };

            const reports = [];
            for (const t of museTabs) {
              if (t.discarded && body?.wakeDiscarded && api.tabs.reload) {
                await api.tabs.reload(t.id).catch(() => {});
                await new Promise(r => setTimeout(r, 2000));
              }
              let page = null;
              if (!t.discarded) {
                const [res] = await api.tabs.executeScript(t.id, {
                  code: `(${probeInPage.toString()})()`,
                  frameId: 0
                }).catch(e => [{ ok: false, execError: String(e?.message || e) }]);
                page = res;
              }
              reports.push({
                tabId: t.id,
                cookieStoreId: t.cookieStoreId || '',
                url: t.url || '',
                title: t.title || '',
                status: t.status || '',
                active: Boolean(t.active),
                hidden: Boolean(t.hidden),
                pinned: Boolean(t.pinned),
                discarded: Boolean(t.discarded),
                page
              });
            }
            return { status: '200 OK', data: { ok: true, count: reports.length, tabs: reports } };
          }
          if (op === 'reloadTab') {
            const targetTabId = Number(body?.tabId || 0);
            const filterAcct = String(body?.accountId || '').trim();
            const allTabs = await api.tabs.query({});
            const t = targetTabId
              ? allTabs.find(x => x.id === targetTabId)
              : allTabs.find(x => x.cookieStoreId === filterAcct && /^https?:\/\/(?:[a-z0-9-]+\.)?(?:muse\.ai|meta\.com)\//i.test(x.url || ''));
            if (!t) throw Error('未找到目标 Muse 标签页');
            if (body?.url) {
              await api.tabs.update(t.id, { url: String(body.url) });
            } else if (api.tabs.reload) {
              await api.tabs.reload(t.id, { bypassCache: body?.bypassCache !== false });
            }
            if (body?.waitMs) await new Promise(r => setTimeout(r, Math.min(10000, Number(body.waitMs) || 2500)));
            const after = await api.tabs.get(t.id).catch(() => t);
            return { status: '200 OK', data: { ok: true, tabId: after.id, url: after.url, status: after.status } };
          }
          if (op === 'inspectWorkbenchUi') {
            const wbUrl = api.runtime.getURL('workbench.html');
            let tabs = await api.tabs.query({});
            let wbTab = tabs.find(t => String(t.url || '').split(/[?#]/)[0] === wbUrl);
            if (!wbTab && typeof openWorkbenchPage === 'function') {
              const id = await openWorkbenchPage();
              await new Promise(r => setTimeout(r, 1200));
              wbTab = await api.tabs.get(id).catch(() => null);
            }
            if (!wbTab) throw Error('未能打开或定位 workbench.html 标签页');
            let wbWin = null;
            for (let i = 0; i < 20; i++) {
              const views = api.extension?.getViews?.({ type: 'tab' }) || [];
              wbWin = views.find(v => {
                try { return String(v.location?.href || '').split(/[?#]/)[0] === wbUrl; } catch (_) { return false; }
              }) || null;
              if (wbWin && wbWin.document?.readyState === 'complete') break;
              await new Promise(r => setTimeout(r, 250));
            }
            if (!wbWin || !wbWin.document) throw Error('未能获取 workbench.html 页面视图对象');
            await new Promise(r => setTimeout(r, 400));
            const doc = wbWin.document;
            const islandInfo = id => {
              const el = doc.getElementById(id);
              if (!el) return null;
              const cs = wbWin.getComputedStyle(el);
              const r = el.getBoundingClientRect();
              return {
                display: cs.display,
                borderRadius: cs.borderRadius,
                width: Math.round(r.width),
                height: Math.round(r.height)
              };
            };
            const vf = doc.querySelector('.wb-video-frame');
            const vfCs = vf ? wbWin.getComputedStyle(vf) : null;
            const approveBtn = doc.getElementById('theaterApproveNextBtn');
            const allTabBtns = [...doc.querySelectorAll('button, [role="tab"]')].map(b => (b.textContent || '').trim());
            const hasFieldsTab = allTabBtns.some(t => t === '字段');
            const chatMsgs = [...doc.querySelectorAll('#chatStream > *, #chatMessages .wb-msg, #chatMessages .wb-bubble, #chatMessages [data-role]')].map(el => ({
              cls: el.className || '',
              text: String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 180)
            })).filter(x => x.text);
            const memberTabsEl = doc.getElementById('roleTabs') || doc.getElementById('chatMemberTabs');
            const memberTabsCs = memberTabsEl ? wbWin.getComputedStyle(memberTabsEl) : null;
            const roleTabsAudit = memberTabsEl ? {
              flexWrap: memberTabsCs?.flexWrap || '',
              overflowX: memberTabsCs?.overflowX || '',
              scrollWidth: memberTabsEl.scrollWidth,
              clientWidth: memberTabsEl.clientWidth,
              hasHorizontalScrollbar: memberTabsEl.scrollWidth > memberTabsEl.clientWidth + 2 && memberTabsCs?.overflowX !== 'visible'
            } : null;
            const commentComp = doc.querySelector('.wb-comment-composer');
            const chatColEl = doc.getElementById('chatCol');
            const chatStreamEl = doc.getElementById('chatStream');
            const controlsAudit = {
              hasAutoBindTokensBtn: Boolean(doc.getElementById('autoBindTokensBtn')),
              hasTokenBindProgress: Boolean(doc.getElementById('tokenBindProgress')),
              hasToggleTimestampBtn: Boolean(doc.getElementById('toggleTimestampBtn')),
              hasStagePrevBtn: Boolean(doc.getElementById('stagePrevBtn')),
              hasStageNextBtn: Boolean(doc.getElementById('stageNextBtn')),
              hasSaveCommentBtn: Boolean(doc.getElementById('saveCommentBtn')),
              hasPushToOriginBtn: Boolean(doc.getElementById('pushToOriginBtn')),
              hasPushToLeaderBtn: Boolean(doc.getElementById('pushToLeaderBtn')),
              hasToggleChatDrawerBtn: Boolean(doc.getElementById('toggleChatDrawerBtn')),
              hasDrawerBadge: Boolean(doc.getElementById('drawerBadge')),
              hasRevisionQueueBox: Boolean(doc.getElementById('revisionQueueBox')),
              hasRolePickerBtn: Boolean(doc.getElementById('rolePickerBtn')),
              hasOneClickSetupBtn: Boolean(doc.getElementById('oneClickSetupBtn')),
              hasNativeSplitRoleBar: Boolean(doc.getElementById('nativeSplitRoleBar')),
              hasSyncCloudBtn: Boolean(doc.getElementById('syncCloudBtn')),
              composerPushInsideInputCard: Boolean(commentComp && (doc.getElementById('pushToOriginBtn') || doc.getElementById('pushCommentsBtn')) && commentComp.contains(doc.getElementById('pushToOriginBtn') || doc.getElementById('pushCommentsBtn'))),
              chatColDisplay: chatColEl ? wbWin.getComputedStyle(chatColEl).display : '',
              chatStreamDisplay: chatStreamEl ? wbWin.getComputedStyle(chatStreamEl).display : ''
            };
            const memberTabs = [...doc.querySelectorAll('#roleTabs button, #chatMemberTabs button')].map(b => (b.textContent || '').replace(/\s+/g, ' ').trim());
            wbTab = await api.tabs.get(wbTab.id).catch(() => wbTab);
            return {
              status: '200 OK',
              data: {
                ok: true,
                tab: { id: wbTab.id, pinned: Boolean(wbTab.pinned), active: Boolean(wbTab.active), url: wbTab.url },
                ui: {
                  ok: true,
                  title: doc.title,
                  dataView: doc.body?.dataset?.view || '',
                  chatOpen: doc.body?.dataset?.chatOpen || '',
                  nativeSplit: doc.body?.dataset?.nativeSplit || '0',
                  nativeSplitActive: false,
                  theme: doc.documentElement?.dataset?.theme || 'default',
                  islands: {
                    wbSidebar: islandInfo('wbSidebar'),
                    stageCol: islandInfo('stageCol'),
                    inspectorCol: islandInfo('inspectorCol'),
                    chatCol: islandInfo('chatCol')
                  },
                  videoFrame: vf ? { aspectRatio: vfCs?.aspectRatio || '', w: Math.round(vf.getBoundingClientRect().width), h: Math.round(vf.getBoundingClientRect().height) } : null,
                  approveButtonText: approveBtn ? (approveBtn.textContent || '').trim() : '',
                  hasFieldsTab,
                  roleTabsAudit,
                  controlsAudit,
                  memberTabs,
                  chatBubbleCount: chatMsgs.length,
                  chatBubbles: chatMsgs.slice(-10)
                }
              }
            };
          }
          if (!museTeam) throw Error('审片台模块未加载');
          if (op === 'send' || op === 'sendRevision' || op === 'autoBindTokens') {
            // Avoid hitting mozilla.cfg's 25s synchronous HTTP bridge timeout on long Muse replies or multi-tab binds:
            // wait up to 18s; if still running, return 200 OK { async: true } while background finishes.
            const sendPromise = museTeam.dispatch(body);
            sendPromise.catch(() => {});
            const raceRes = await Promise.race([
              sendPromise.then(r => ({ done: true, res: r })),
              new Promise(r => setTimeout(() => r({ done: false }), 18000))
            ]);
            if (raceRes.done) {
              return { status: '200 OK', data: { completed: true, ...raceRes.res } };
            }
            return {
              status: '200 OK',
              data: {
                ok: true,
                async: true,
                streaming: op !== 'autoBindTokens',
                binding: op === 'autoBindTokens',
                accountId: body?.accountId || '',
                note: op === 'autoBindTokens'
                  ? '正在后台逐个容器采集并校验设备 Token，可轮询 GET /api/v1/workbench 查看 tokenStatus'
                  : '消息已送达 Muse 并正在后台流式生成，可轮询 GET /api/v1/workbench 获取回复'
              }
            };
          }
          return { status: '200 OK', data: await museTeam.dispatch(body) };
        }
      }
      return { status: '404 Not Found', data: { ok: false, error: `unknown endpoint: ${method} ${path}` } };
    }

    async function processOne(req) {
      let out;
      try {
        out = await routeRequest(req);
      } catch (e) {
        out = {
          status: '400 Bad Request',
          data: { ok: false, error: String(e && e.message || e) }
        };
      }
      await hostCall(`/internal/reply?id=${encodeURIComponent(req.id)}`, 'POST', {
        id: req.id,
        status: out.status,
        data: out.data
      }, 15000).catch(() => {});
    }

    async function pollLoop() {
      if (pollRunning) return;
      pollRunning = true;
      let failDelay = 1500;
      while (!stopped) {
        const ctl = typeof AbortController === 'function' ? new AbortController() : null;
        pollAbort = ctl;
        try {
          if (!bootInfo) {
            const b = await hostCall('/internal/bootstrap', 'GET', null, 5000, ctl?.signal || null);
            if (stopped || (b && b.shutdown)) break;
            if (b?.ok) {
              bootInfo = b;
              failDelay = 1000;
            }
          }
          const data = await hostCall('/internal/poll', 'POST', {}, 25000, ctl?.signal || null);
          if (data && data.shutdown) break;
          if (stopped) break;
          failDelay = 1000;
          const reqs = Array.isArray(data?.requests) ? data.requests : [];
          for (const req of reqs) {
            void processOne(req);
          }
        } catch (_) {
          if (stopped) break;
          bootInfo = null;
          await new Promise(r => {
            pollRetryWake = r;
            const tm = setTimeout(() => {
              if (pollRetryTimer === tm) pollRetryTimer = null;
              if (pollRetryWake === r) pollRetryWake = null;
              r();
            }, failDelay);
            if (typeof tm?.unref === 'function') tm.unref();
            pollRetryTimer = tm;
          });
          failDelay = Math.min(8000, Math.round(failDelay * 1.6));
        } finally {
          if (pollAbort === ctl) pollAbort = null;
        }
      }
      pollRunning = false;
    }

    async function dispatch(msg = {}) {
      const op = msg.op;
      if (op === 'state') {
        if (msg.cachedOnly) {
          const b = bootInfo;
          return {
            online: !!b?.ok,
            url: b?.url || HOST_BASE,
            port: b?.port || root.BAM_AI_PORT || 19774,
            token: b?.token || '',
            mcpScriptPath: b?.mcpScriptPath || '',
            rcloneAvailable: !!b?.rcloneAvailable,
            downloadDir: b?.downloadDir || ''
          };
        }
        const b = await hostCall('/internal/bootstrap', 'GET', null, 3000).catch(() => null);
        if (b?.ok) bootInfo = b;
        return {
          online: !!b?.ok,
          url: b?.url || HOST_BASE,
          port: b?.port || root.BAM_AI_PORT || 19774,
          token: b?.token || bootInfo?.token || '',
          mcpScriptPath: b?.mcpScriptPath || bootInfo?.mcpScriptPath || '',
          rcloneAvailable: !!b?.rcloneAvailable,
          downloadDir: b?.downloadDir || ''
        };
      }
      if (op === 'rotateToken') {
        const r = await hostCall('/internal/rotate-token', 'POST', {}, 5000);
        if (r?.token && bootInfo) bootInfo.token = r.token;
        return r;
      }
      throw Error('未知的 AI 控制操作：' + op);
    }

    function connect() {
      stopped = false;
      bindWindowUnload();
      void pollLoop();
    }

    function disconnect() {
      stopped = true;
      if (unloadBound && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        try { window.removeEventListener('unload', onWindowUnload); } catch (_) {}
        unloadBound = false;
      }
      clearPollWait();
    }

    return {
      connect,
      disconnect,
      dispatch,
      handleSubmitBatch,
      handleAccountAction,
      handleGetSchema,
      routeRequest // exposed for unit testing & museBridge
    };
  }

  root.BAMAiControl = { createAiControl, sniffMedia, normDurationLabel, extractGoogleDriveFileId };
})(typeof globalThis === 'object' ? globalThis : this);
