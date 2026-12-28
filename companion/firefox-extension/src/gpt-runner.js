/* Runs one ChatGPT Image (gpt) submission in one tab:
 * prepare (with setTabActiveState) -> hostTrustedClick (+ safe fallbackDomClick) ->
 * poll (SSE webRequest + DOM stop-button/estuary) -> optional 1x nudge -> fetchImage ->
 * Magic Bytes (>= 10 KB) -> downloads.download + cloudDeliver. */
(function (root) {
  'use strict';

  const CHATGPT_HOME = 'https://chatgpt.com/';
  const MIN_IMAGE_BYTES = 10240; // 10 KB minimum valid generated image

  function sniffImageType(bytes) {
    if (!bytes || bytes.byteLength < 12) return null;
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return { ext: '.png', mime: 'image/png' };
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return { ext: '.jpg', mime: 'image/jpeg' };
    }
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
      && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
      return { ext: '.webp', mime: 'image/webp' };
    }
    return null;
  }

  const RATE_LIMIT_RE = /rate\s*limit|too many requests|you['’]ve reached|limit for image|image[- ]generation limit|image (?:creation|generation) is (?:currently |still |temporarily )?unavailable|text-only model|can['’]?t (?:directly )?render|unable to generate images|can['’]?t create images right now|i['’]?m a text|作为文本模型|目前无法生成图[像片]|暂时不能生成图[像片]|纯文本模型|当前模型不支持.*图|无法直接(?:生成|渲染)图|try again in|try again later|请稍后再试|达到.*上限|生成上限|次数已达上限|额度不足|暂时无法创建图[像片]?|更多额度可用|限流/i;

  function parseRateLimitCooldownSec(text, nowMs = Date.now()) {
    const s = String(text || '');
    if (!s) return 0;
    let total = 0;
    const hrM = s.match(/(\d+)\s*(?:hours?|hrs?|h|小时|小時)/i);
    const minM = s.match(/(\d+)\s*(?:minutes?|mins?|m|分钟|分鐘|分)/i);
    const secM = s.match(/(\d+)\s*(?:seconds?|secs?|s|秒)/i);
    if (hrM) total += Number(hrM[1]) * 3600;
    if (minM) total += Number(minM[1]) * 60;
    if (secM) total += Number(secM[1]);
    if (total > 0) return total;

    const hasTomorrow = /明天|tomorrow/i.test(s);
    const zhTimeM = hasTomorrow ? null : s.match(/(?:不过|将于|在|预计|至)?\s*(\d{1,2})[:：](\d{2})\s*(?:后|後|以后|之後|左右|恢复|可用)/);
    const enTimeM = (hasTomorrow || zhTimeM) ? null : s.match(/(?:after|at|until|around)\s+(\d{1,2}):(\d{2})\s*(am|pm)?/i);
    const timeM = zhTimeM || enTimeM;
    if (timeM) {
      let h = Number(timeM[1]);
      const m = Number(timeM[2]);
      const ampm = enTimeM && enTimeM[3] ? String(enTimeM[3]).toLowerCase() : '';
      let validHour = true;
      if (ampm) {
        if (h < 1 || h > 12) validHour = false;
        else if (ampm === 'pm' && h < 12) h += 12;
        else if (ampm === 'am' && h === 12) h = 0;
      }
      if (validHour && h >= 0 && h <= 23 && m >= 0 && m <= 59) {
        const target = new Date(nowMs);
        target.setHours(h, m, 0, 0);
        if (target.getTime() <= nowMs + 60000) {
          target.setDate(target.getDate() + 1);
        }
        return Math.min(24 * 3600, Math.max(120, Math.ceil((target.getTime() - nowMs) / 1000) + 120));
      }
    }

    if (/明天|tomorrow|额度不足|image[- ]generation limit has been reached/i.test(s)) {
      return 18 * 3600; // daily free-tier image quota exhausted until tomorrow
    }
    if (RATE_LIMIT_RE.test(s)) {
      return 1800; // default 30m when rate-limited without explicit duration
    }
    return 0;
  }

  function mergeSseAssistantText(prev, next) {
    const p = String(prev || '');
    const n = String(next || '');
    if (!n) return p;
    if (!p) return n.slice(-2000);
    if (n.includes(p)) return n.slice(-2000);
    if (p.includes(n)) return p;
    return (p + n).slice(-2000);
  }

  function classifyGptReply({ assistantText = '', toastText = '', imageUrls = [], cloudflare = false, notLoggedIn = false } = {}) {
    if (cloudflare) {
      return { kind: 'cloudflare', cloudflare: true, reason: '触发 Cloudflare 人机验证' };
    }
    if (notLoggedIn) {
      return { kind: 'notLoggedIn', notLoggedIn: true, reason: 'ChatGPT 登录态失效' };
    }
    const imgs = Array.isArray(imageUrls) ? imageUrls.filter(Boolean) : [];
    if (imgs.length > 0) {
      return { kind: 'image', imageUrls: imgs };
    }
    const combined = `${toastText || ''} ${assistantText || ''}`.trim();
    if (/upload limit|too many files|cannot upload|上传.*限制|上传.*上限/i.test(combined)) {
      return {
        kind: 'uploadLimited',
        uploadLimited: true,
        cooldownSec: parseRateLimitCooldownSec(combined) || 1800,
        reason: combined.slice(0, 200)
      };
    }
    if (RATE_LIMIT_RE.test(combined)) {
      return {
        kind: 'rateLimited',
        rateLimited: true,
        cooldownSec: parseRateLimitCooldownSec(combined) || 1800,
        reason: combined.slice(0, 200)
      };
    }
    if (/content policy|safety|guidelines|violat|third-party content|image request refusal|i can['’]t generate|i cannot generate|unable to create|unable to generate|第三方内容相似性|防护限制|暴力内容|生成图片遭到限制|违反|违规|政策|安全准则|无法生成|不能生成|修改提示语/i.test(combined)) {
      return {
        kind: 'refused',
        refused: true,
        reason: (assistantText || toastText || '内容安全策略拒画').slice(0, 300)
      };
    }
    const snippet = String(assistantText || toastText || '').replace(/\s+/g, ' ').trim();
    return {
      kind: 'nonImageText',
      nonImageText: true,
      assistantText: snippet.slice(0, 500),
      reason: snippet ? `ChatGPT 未生成图片（文本回复：${snippet.slice(0, 80)}）` : 'ChatGPT 未生成图片（无文本输出）'
    };
  }

  function replaceExt(filename, ext) {
    const clean = String(filename || 'image.png').trim() || 'image.png';
    if (/\.(png|jpe?g|webp)$/i.test(clean)) return clean.replace(/\.[^.]+$/i, ext);
    return clean + ext;
  }

  function detectSseImageSignals(rawSse) {
    const s = typeof rawSse === 'string' ? rawSse : '';
    if (!s) return { hasAssetPointer: false, hasImageTool: false };
    const hasAssetPointer = /image_asset_pointer|sediment:\/\/file[-_][A-Za-z0-9_-]+|file-service:\/\/file[-_][A-Za-z0-9_-]+/i.test(s);
    const hasImageTool = hasAssetPointer || /"recipient"\s*:\s*"(?:dalle|image_gen|t2uay3k)[^"]*"|"name"\s*:\s*"(?:image_gen|dalle)[^"]*"|"async_status"\s*:|"creating_image"|image_gen\.text2im/i.test(s);
    return { hasAssetPointer, hasImageTool };
  }

  function extractSseAssistantText(rawSse) {
    if (!rawSse || typeof rawSse !== 'string') return '';
    const messages = [];
    let currentMsg = null;
    let moderationHint = '';
    let titleHint = '';

    const ensureMsg = () => {
      if (!currentMsg) {
        currentMsg = { id: '', role: 'assistant', recipient: 'all', channel: '', contentType: 'text', text: '' };
        messages.push(currentMsg);
      }
      return currentMsg;
    };

    const applyPatch = (p, o, v) => {
      const pathStr = p == null ? '' : String(p);
      if (/\/recipient$/i.test(pathStr) && typeof v === 'string') {
        ensureMsg().recipient = v;
        return;
      }
      if (/\/channel$/i.test(pathStr) && typeof v === 'string') {
        ensureMsg().channel = v;
        return;
      }
      if (/\/content\/content_type$/i.test(pathStr) && typeof v === 'string') {
        ensureMsg().contentType = v;
        return;
      }
      if (/\/content\/parts$/i.test(pathStr) && Array.isArray(v)) {
        const joined = v.filter(x => typeof x === 'string').join('');
        const m = ensureMsg();
        if (o === 'append') m.text += joined;
        else m.text = joined;
        return;
      }
      if (typeof v === 'string' && (!pathStr || /\/content\/parts\/\d+$/i.test(pathStr))) {
        const m = ensureMsg();
        if (o === 'replace') m.text = v;
        else if (!o || o === 'append' || o === 'add') m.text += v;
      }
    };

    const lines = rawSse.split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let obj = null;
      try { obj = JSON.parse(payload); } catch (_) { continue; }
      if (!obj || typeof obj !== 'object') continue;

      const msg = (obj.message && typeof obj.message === 'object')
        ? obj.message
        : (obj.v && typeof obj.v === 'object' && !Array.isArray(obj.v) && obj.v.message && typeof obj.v.message === 'object'
          ? obj.v.message
          : null);

      if (msg) {
        const id = typeof msg.id === 'string' ? msg.id : '';
        const role = String(msg.author?.role || '');
        const recipient = String(msg.recipient || 'all');
        const channel = String(msg.channel || '');
        const contentType = String(msg.content?.content_type || '');
        const parts = msg.content?.parts;
        const hasStringParts = Array.isArray(parts);
        const joinedParts = hasStringParts ? parts.filter(p => typeof p === 'string').join('') : '';

        let target = id ? messages.find(m => m.id === id) : null;
        if (!target) {
          target = {
            id,
            role: role || 'assistant',
            recipient: recipient || 'all',
            channel,
            contentType: contentType || 'text',
            text: joinedParts
          };
          messages.push(target);
        } else {
          if (role) target.role = role;
          if (msg.recipient) target.recipient = recipient;
          if (channel) target.channel = channel;
          if (contentType) target.contentType = contentType;
          if (hasStringParts && (joinedParts.length >= target.text.length || !target.text)) {
            target.text = joinedParts;
          }
        }
        currentMsg = target;
      } else if (Array.isArray(obj.v)) {
        for (const patch of obj.v) {
          if (!patch || typeof patch !== 'object') continue;
          applyPatch(patch.p, patch.o || obj.o, patch.v);
        }
      } else {
        applyPatch(obj.p, obj.o, obj.v);
      }

      if (obj.moderation_response?.blocked || obj.moderation_response?.flagged) {
        moderationHint = moderationHint || '内容安全策略拦截（moderation_response）';
      }
      if (typeof obj.error === 'string' && obj.error.trim()) {
        moderationHint = obj.error.trim();
      } else if (obj.error && typeof obj.error.message === 'string' && obj.error.message.trim()) {
        moderationHint = obj.error.message.trim();
      }
      if (obj.type === 'title_generation' && typeof obj.title === 'string' && obj.title.trim()) {
        titleHint = obj.title.trim();
      }
    }

    const HIDDEN_CONTENT_TYPES = new Set([
      'thoughts',
      'reasoning_recap',
      'code',
      'execution_output',
      'tether_browsing_display',
      'tether_quote'
    ]);
    let visibleText = '';
    for (const m of messages) {
      if (m.role === 'user') continue;
      if (m.recipient && m.recipient !== 'all') continue;
      if (m.channel === 'commentary' || m.channel === 'thought') continue;
      if (m.contentType && HIDDEN_CONTENT_TYPES.has(m.contentType)) continue;
      const t = String(m.text || '').trim();
      if (!t) continue;
      if (/^\{[\s\S]*"(?:prompt|size|n|referenced_image_ids)"\s*:[\s\S]*\}$/.test(t)) continue;
      visibleText = t;
    }

    const best = (visibleText || moderationHint || (/refus|policy|violat|safety|违规|限制/i.test(titleHint) ? titleHint : '')).trim();
    return best.slice(0, 1500);
  }

  function createGptRunner(api) {
    const jobs = new Map();
    const flags = { speed: 1 };
    let bridgeSecretCache = '';

    const sleep = ms => new Promise(r => setTimeout(r, ms * Math.max(0.7, Math.min(2, flags.speed || 1))));
    const b64ToBytes = b64 => {
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    };
    const fingerprintBytes = bytes => {
      if (!bytes || !bytes.byteLength) return '0:0';
      let h1 = 0x811c9dc5;
      let h2 = 0x01000193;
      const step = Math.max(1, Math.floor(bytes.byteLength / 8192));
      for (let i = 0; i < bytes.byteLength; i += step) {
        h1 ^= bytes[i];
        h1 = Math.imul(h1, 0x01000193) >>> 0;
        h2 ^= (bytes[i] + (i & 255));
        h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
      }
      return `${bytes.byteLength}:${h1.toString(16)}:${h2.toString(16)}`;
    };

    function extractFileIdFromUrl(url) {
      const s = String(url || '');
      const qm = /[?&]id=([^&#\s]+)/i.exec(s);
      if (qm && qm[1]) {
        try {
          return decodeURIComponent(qm[1]).replace(/^sediment:\/\//i, '');
        } catch (_) {
          return qm[1];
        }
      }
      const pm = /\/((?:file|sediment)[-_][A-Za-z0-9_-]+)(?:[/?&#]|$)/i.exec(s);
      return pm ? pm[1] : '';
    }

    function isUserBlacklistedUrl(job, url) {
      if (!url || job.beforeSrcs.has(url)) return true;
      const fid = extractFileIdFromUrl(url);
      if (fid && job.userFileIds.has(fid)) return true;
      return false;
    }

    function onRequest(d) {
      const job = jobs.get(d.tabId);
      if (!job || job.closed) return {};
      let u;
      try { u = new URL(d.url); } catch (_) { return {}; }
      const isFilesUpload = u.hostname === 'chatgpt.com' && /^\/backend-api\/files\b/i.test(u.pathname);
      const isEstuary = u.hostname === 'chatgpt.com' && /\/backend-api\/estuary\/content/i.test(u.pathname);
      const isOaiImg = /\.oaiusercontent\.com$/i.test(u.hostname);
      const method = String(d.method || 'POST').toUpperCase();
      const isMainConvPost = u.hostname === 'chatgpt.com' && /^\/backend-api\/(?:f\/)?conversation\/?$/i.test(u.pathname) && method === 'POST';
      const isConvDetail = u.hostname === 'chatgpt.com' && /^\/backend-api\/(?:f\/)?conversation\/[0-9a-f-]{16,}(?:\/(?:async-status|stream_status))?\/?$/i.test(u.pathname);
      const isConv = isMainConvPost || isConvDetail;

      if (isFilesUpload) {
        const fidInPath = extractFileIdFromUrl(d.url);
        if (fidInPath) job.userFileIds.add(fidInPath);
        try {
          const f = api.webRequest.filterResponseData(d.requestId);
          const dec = new TextDecoder();
          let text = '';
          f.ondata = e => {
            if (text.length < 262144) text += dec.decode(e.data, { stream: true });
            f.write(e.data);
          };
          f.onstop = () => {
            f.close();
            const ids = text.match(/\bfile[-_][A-Za-z0-9_-]{6,}\b/g) || [];
            for (const id of ids) job.userFileIds.add(id);
          };
        } catch (_) {}
        return {};
      }

      if (isEstuary || isOaiImg) {
        const fid = extractFileIdFromUrl(d.url);
        if (!job.clickedAt) {
          job.beforeSrcs.add(d.url);
          if (fid) job.userFileIds.add(fid);
        } else if (!isUserBlacklistedUrl(job, d.url)) {
          job.sseImageUrls.add(d.url);
        }
        return {};
      }

      if (!isConv) return {};
      if (job.clickedAt && isMainConvPost) {
        job.convStarted = true;
      }
      try {
        const f = api.webRequest.filterResponseData(d.requestId);
        const dec = new TextDecoder();
        let text = '';
        f.ondata = e => {
          if (text.length < 2000000) text += dec.decode(e.data, { stream: true });
          f.write(e.data);
        };
        f.onstop = () => {
          f.close();
          if (job.clickedAt) {
            const sig = detectSseImageSignals(text);
            if (sig.hasAssetPointer) job.sseHasAssetPointer = true;
            if (sig.hasImageTool) job.sseHasImageTool = true;
            if (isMainConvPost) {
              if (/data:\s*\[DONE\]/i.test(text)) job.sseDone = true;
              const sseTxt = extractSseAssistantText(text);
              if (sseTxt) job.sseAssistantText = mergeSseAssistantText(job.sseAssistantText, sseTxt);
            }
            const matches = text.match(/https:\/\/(?:chatgpt\.com\/backend-api\/estuary\/content[^\s"'\\]+|[a-z0-9.-]+\.oaiusercontent\.com\/[^\s"'\\]+)/gi) || [];
            for (const m of matches) {
              if (!isUserBlacklistedUrl(job, m)) job.sseImageUrls.add(m);
            }
          }
        };
      } catch (_) {}
      return {};
    }

    function connect() {
      if (!api.webRequest?.filterResponseData) return;
      api.webRequest.onBeforeRequest.addListener(
        onRequest,
        {
          urls: [
            'https://chatgpt.com/backend-api/*conversation*',
            'https://chatgpt.com/backend-api/files*',
            'https://chatgpt.com/backend-api/estuary/content*',
            'https://*.oaiusercontent.com/*'
          ],
          types: ['xmlhttprequest', 'image', 'media', 'other']
        },
        ['blocking']
      );
    }

    async function ensureBridgeSecret(aiBase, extOrig) {
      if (bridgeSecretCache) return bridgeSecretCache;
      const r = await fetch(`${aiBase}/internal/bootstrap?ext=${encodeURIComponent(extOrig)}`, {
        method: 'GET',
        headers: { 'X-BAM-Ext': '1' }
      });
      const j = await r.json().catch(() => ({}));
      if (j?.ok && j.bridgeSecret) {
        bridgeSecretCache = j.bridgeSecret;
        return bridgeSecretCache;
      }
      return '';
    }

    async function setTabActiveState(tabId, active, ttlMs) {
      const aiBase = root.BAM_AI_ORIGIN || 'http://127.0.0.1:19774';
      const extOrig = (() => {
        try { return String(api.runtime?.getURL?.('') || '').replace(/\/+$/, ''); } catch (_) { return ''; }
      })();
      if (typeof fetch !== 'function' || !extOrig || !tabId) return { unavailable: true };
      try {
        const secret = await ensureBridgeSecret(aiBase, extOrig);
        const headers = { 'Content-Type': 'application/json', 'X-BAM-Ext': '1', 'X-BAM-Local': '1' };
        if (secret) headers['X-BAM-Bridge'] = secret;
        const body = { tabId, active: !!active };
        if (active && Number.isFinite(ttlMs) && ttlMs > 0) body.ttlMs = ttlMs;
        const r = await fetch(`${aiBase}/internal/tab-active-state?ext=${encodeURIComponent(extOrig)}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body)
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j?.ok) return { ok: false, error: j?.error || `HTTP ${r.status}` };
        return { ok: true, ...j };
      } catch (e) {
        return { unavailable: true, error: String(e && e.message || e) };
      }
    }

    async function hostTrustedClick(tabId, coords) {
      const aiBase = root.BAM_AI_ORIGIN || 'http://127.0.0.1:19774';
      const extOrig = (() => {
        try { return String(api.runtime?.getURL?.('') || '').replace(/\/+$/, ''); } catch (_) { return ''; }
      })();
      if (typeof fetch !== 'function' || !extOrig) return { unavailable: true };
      const payload = {
        tabId,
        x: coords.x,
        y: coords.y,
        ...(coords.width > 0 ? { width: coords.width } : {}),
        ...(coords.height > 0 ? { height: coords.height } : {}),
        ...(Number.isFinite(coords.fromX) ? { fromX: coords.fromX } : {}),
        ...(Number.isFinite(coords.fromY) ? { fromY: coords.fromY } : {})
      };
      try {
        const secret = await ensureBridgeSecret(aiBase, extOrig);
        const headers = { 'Content-Type': 'application/json', 'X-BAM-Ext': '1', 'X-BAM-Local': '1' };
        if (secret) headers['X-BAM-Bridge'] = secret;
        const r = await fetch(`${aiBase}/internal/trusted-click?ext=${encodeURIComponent(extOrig)}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload)
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j?.ok) return { ok: false, error: j?.error || `HTTP ${r.status}` };
        return { ok: true, method: j.method || 'host', target: j.target || '' };
      } catch (e) {
        return { unavailable: true, error: String(e && e.message || e) };
      }
    }

    async function inject(tabId, phase, extra = {}) {
      const optsCode = `window.__bamGptSubmitOpts=${JSON.stringify({ phase, ...extra })};`;
      await api.tabs.executeScript(tabId, { code: optsCode });
      const [result] = await api.tabs.executeScript(tabId, { file: '/src/gpt-submit.js' });
      return result;
    }

    async function saveImageBytes(bytes, wantFilename, cookieStoreId) {
      if (!bytes || bytes.byteLength < MIN_IMAGE_BYTES) {
        return { ok: false, error: `图片体积过小（${bytes ? bytes.byteLength : 0} 字节 < ${MIN_IMAGE_BYTES}）` };
      }
      const sniffed = sniffImageType(bytes);
      if (!sniffed) {
        return { ok: false, error: 'Magic Bytes 校验失败（非有效 PNG/JPEG/WebP 图片）' };
      }
      const targetName = replaceExt(wantFilename, sniffed.ext);
      const url = URL.createObjectURL(new Blob([bytes], { type: sniffed.mime }));
      let id;
      try {
        id = await api.downloads.download({
          url,
          filename: targetName,
          ...(cookieStoreId ? { cookieStoreId } : {}),
          conflictAction: 'uniquify',
          saveAs: false
        });
        for (let i = 0; i < 300; i++) {
          const [d] = await api.downloads.search({ id });
          if (d && d.state === 'complete') {
            return { ok: true, file: d.filename, bytes: d.fileSize || bytes.byteLength, mime: sniffed.mime, downloadId: id };
          }
          if (d && d.state === 'interrupted') {
            await api.downloads.erase({ id }).catch(() => {});
            return { ok: false, error: '图片保存中断：' + d.error };
          }
          await sleep(300);
        }
        await api.downloads.cancel(id).catch(() => {});
        return { ok: false, error: '图片保存超时' };
      } catch (e) {
        return { ok: false, error: '无法保存图片：' + (e.message || e) };
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
    }

    async function ensureTab(opts) {
      const targetUrl = (!opts.newChat && opts.chatUrl && /^https:\/\/chatgpt\.com\//i.test(opts.chatUrl))
        ? opts.chatUrl
        : CHATGPT_HOME;
      let tab = opts.tabId ? await api.tabs.get(opts.tabId).catch(() => null) : null;
      if (tab && opts.cookieStoreId && tab.cookieStoreId && tab.cookieStoreId !== opts.cookieStoreId) {
        tab = null;
      }
      if (api?.cookies?.set && opts.cookieStoreId) {
        for (const cUrl of ['https://chatgpt.com/', 'https://auth.openai.com/']) {
          await api.cookies.set({
            url: cUrl,
            name: 'oai-locale',
            value: 'zh-CN',
            path: '/',
            secure: true,
            storeId: opts.cookieStoreId
          }).catch(() => {});
        }
      }
      if (!tab) {
        const wins = await api.windows.getAll({ populate: false }).catch(() => []);
        const windowId = wins?.[0]?.id;
        tab = await api.tabs.create({
          windowId,
          url: targetUrl,
          ...(opts.cookieStoreId ? { cookieStoreId: opts.cookieStoreId } : {}),
          active: false
        });
        if (tab && tab.id) {
          await api.sessions?.setTabValue?.(tab.id, 'bamWorker', '1').catch(() => {});
        }
        if (tab && !tab.hidden && !tab.active && api.tabs.hide) {
          await api.tabs.hide([tab.id]).catch(() => {});
        }
      } else {
        await api.sessions?.setTabValue?.(tab.id, 'bamWorker', '1').catch(() => {});
        if (opts.newChat || !/^https:\/\/chatgpt\.com\//i.test(tab.url || '')) {
          await api.tabs.update(tab.id, { url: targetUrl }).catch(() => {});
        }
      }
      return tab.id;
    }

    async function waitForPageReady(tabId, timeoutMs = 30000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const t = await api.tabs.get(tabId).catch(() => null);
        if (!t) return { ok: false, error: '标签页已关闭' };
        if (t.status === 'complete' && /^https:\/\/chatgpt\.com\//i.test(t.url || '')) {
          const [ready] = await api.tabs.executeScript(tabId, {
            code: `(() => ({
              hasEditor: !!document.querySelector('#prompt-textarea, div[contenteditable="true"][id*="prompt"], textarea[name="prompt-textarea"]'),
              hasLogin: !!document.querySelector('button[data-login-button], button[data-testid="login-button"]'),
              hasCf: !!document.querySelector('iframe[src*="challenges.cloudflare.com"], .cf-turnstile'),
              hasOnb: /一切就绪|you['’]?re all set|聊天内容可能会被审核/i.test(document.body?.innerText || '')
            }))()`
          }).catch(() => [null]);
          if (ready && (ready.hasEditor || ready.hasLogin || ready.hasCf || ready.hasOnb)) {
            return { ok: true, url: t.url || CHATGPT_HOME };
          }
        }
        await sleep(700);
      }
      const t = await api.tabs.get(tabId).catch(() => null);
      return { ok: true, url: t?.url || CHATGPT_HOME };
    }

    async function sweepIdleRootTabs(cookieStoreId, currentTabId = null) {
      if (!cookieStoreId || typeof api?.tabs?.query !== 'function') return 0;
      const tabs = await api.tabs.query({ cookieStoreId }).catch(() => []);
      let swept = 0;
      for (const t of (Array.isArray(tabs) ? tabs : [])) {
        if (!t || t.id == null || t.id === currentTabId || jobs.has(t.id)) continue;
        if (t.attention) continue;
        let u;
        try { u = new URL(t.url || ''); } catch (_) { continue; }
        if (u.hostname !== 'chatgpt.com') continue;
        const p = u.pathname || '/';
        if (p !== '/' && p !== '') continue; // keep /c/* conversation detail tabs untouched

        const workerMark = await api.sessions?.getTabValue?.(t.id, 'bamWorker').catch(() => null);
        if (t.status === 'complete' && typeof api.tabs.executeScript === 'function') {
          const res = await inject(t.id, 'clearDraft', { clearIdleRootEditor: true }).catch(() => null);
          if (res && (res.clearedKeys > 0 || res.clearedEditor)) swept++;
          if (!t.active && (workerMark === '1' || (t.hidden && res && !res.hasTurns && !res.editorFocused))) {
            await api.sessions?.removeTabValue?.(t.id, 'bamWorker').catch(() => {});
            await api.tabs.remove?.(t.id).catch(() => {});
            swept++;
          }
        } else if (!t.active && workerMark === '1') {
          await api.sessions?.removeTabValue?.(t.id, 'bamWorker').catch(() => {});
          await api.tabs.remove?.(t.id).catch(() => {});
          swept++;
        }
      }
      return swept;
    }

    async function runJob(opts, onEvent = () => {}) {
      let tabId = opts.tabId || null;
      if (tabId && jobs.has(tabId)) throw Error('这个标签已有 ChatGPT 任务在运行');
      if (!tabId) {
        tabId = await ensureTab(opts);
      } else {
        tabId = await ensureTab({ ...opts, tabId });
      }
      if (jobs.has(tabId)) throw Error('这个标签已有 ChatGPT 任务在运行');
      const job = {
        clickedAt: 0,
        closed: false,
        convStarted: false,
        sseDone: false,
        sseHasAssetPointer: false,
        sseHasImageTool: false,
        beforeSrcs: new Set(),
        userFileIds: new Set(),
        sseImageUrls: new Set(),
        beforeAssistantCount: 0,
        beforeOnlyAssistantCount: 0,
        beforeUserCount: 0,
        beforeTurnCount: 0,
        nudgeAssistantCount: null,
        nudgeOnlyAssistantCount: null,
        nudgeUserCount: null,
        nudgeTurnCount: null,
        event: (text, patch) => onEvent(text, patch)
      };
      jobs.set(tabId, job);

      const allImages = Array.isArray(opts.images) ? opts.images.filter(x => x && x.base64).slice(0, 10) : [];
      const inputFingerprints = new Set();
      for (const im of allImages) {
        try { inputFingerprints.add(fingerprintBytes(b64ToBytes(im.base64))); } catch (_) {}
      }
      const batchDir = String(opts.batchName || 'default').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 48) || 'default';
      const stem = String(opts.fileStem || opts.filename || `gpt_${Date.now()}`).replace(/[\\/:*?"<>|]+/g, '_').replace(/\.(png|jpe?g|webp)$/i, '');
      const copyIdx = opts.copyIndex || opts.copy || 1;
      const wantFilename = opts.filename && /\//.test(opts.filename)
        ? opts.filename
        : `ChatGPT/${batchDir}/${stem}_${copyIdx}.png`;
      const aspect = opts.aspect || opts.settings?.aspect || '自动';
      const allowNudge = opts.allowNudge !== false && opts.enableNudge !== false;
      const getChatUrl = async () => {
        const t = await api.tabs.get(tabId).catch(() => null);
        return (t && /^https:\/\/chatgpt\.com\//i.test(t.url || '')) ? t.url : '';
      };

      const humanPause = (min = 350, max = 900) => sleep(min + Math.random() * (max - min));
      const clickCoordsWithFallback = async (coords, fromCoords, isSendButton = false) => {
        if (!coords) return false;
        const tc = await hostTrustedClick(tabId, {
          ...coords,
          ...(fromCoords ? { fromX: fromCoords.x, fromY: fromCoords.y } : {})
        });
        if (tc.unavailable || !tc.ok) {
          const fb = await inject(tabId, 'click', isSendButton ? {} : { targetCoords: coords }).catch(() => null);
          return !!fb?.clicked;
        }
        return true;
      };

      const isStopped = () => Boolean((opts.abort && opts.abort()) || (opts.stop && opts.stop()));
      const stoppedResult = (stage = 'generate') => ({ ok: false, tabId, stopped: true, stage, error: '已手动停止' });

      let activeHeld = false;
      let releaseTimer = null;
      let lastActiveKeepAliveAt = 0;
      const runWithActiveGuard = async fn => {
        const guard = root.BAMTabActiveGuard;
        if (guard && typeof guard.withTabActiveGuard === 'function') {
          return await guard.withTabActiveGuard(tabId, fn, { api, ttlMs: 180000, renewMs: 60000 });
        }
        const activeRes = await setTabActiveState(tabId, true, 240000);
        activeHeld = !!activeRes?.ok;
        lastActiveKeepAliveAt = Date.now();
        try {
          return await fn();
        } finally {
          if (activeHeld) {
            activeHeld = false;
            await setTabActiveState(tabId, false).catch(() => {});
          }
        }
      };

      try {
        return await runWithActiveGuard(async () => {
        if (isStopped()) return stoppedResult('prepare');

        job.event(`打开 ChatGPT 页面（${allImages.length} 张参考图）`, { stage: '准备中' });
        await sweepIdleRootTabs(opts.cookieStoreId, tabId).catch(() => {});
        const readyRes = await waitForPageReady(tabId, 30000);
        if (!readyRes.ok) return { ok: false, tabId, stage: 'prepare', error: readyRes.error || '页面加载失败' };
        if (isStopped()) return stoppedResult('prepare');
        await sleep(800);

        // Step 1: Check Cloudflare / login / "一切就绪 -> 继续" / blocking welcome dialog + React editor mount wait (up to 18 attempts)
        let probe = null;
        let onboardingClicked = false;
        for (let attempt = 0; attempt < 18; attempt++) {
          if (isStopped()) return stoppedResult('prepare');
          probe = await inject(tabId, 'probeState').catch(e => ({ ok: false, error: String(e && e.message || e) }));
          if (!probe?.ok) {
            return {
              ok: false,
              tabId,
              chatUrl: await getChatUrl(),
              stage: 'prepare',
              notLoggedIn: !!probe?.notLoggedIn,
              cloudflare: !!probe?.cloudflare,
              error: probe?.error || 'ChatGPT 页面检查失败'
            };
          }
          if (probe.needAction === 'onboarding_continue' && probe.coords) {
            if (!onboardingClicked) {
              onboardingClicked = true;
              await humanPause(350, 900);
              await clickCoordsWithFallback(probe.coords, probe.fromCoords, false);
              await sleep(900);
              continue;
            }
            const fbProbe = await inject(tabId, 'probeState', { forceDomDismiss: true }).catch(() => null);
            if (fbProbe?.ready) {
              probe = fbProbe;
              break;
            }
            await sleep(900);
            continue;
          }
          if (probe.ready || probe.editorReady || (!probe.waitingEditor && !probe.needAction)) break;
          await sleep(probe.waitingEditor ? 1200 : 700);
        }
        if (!probe?.ok || probe.waitingEditor || probe.needAction) {
          return {
            ok: false,
            tabId,
            chatUrl: await getChatUrl(),
            stage: 'prepare',
            error: `未找到 ChatGPT 输入框${probe?.snippet ? ' [' + probe.snippet.slice(0, 80) + ']' : ''}`
          };
        }

        // Step 2: Upload reference images (1~10) before activating tool pill
        if (allImages.length > 0) {
          let upRes = await inject(tabId, 'uploadRefs', { images: allImages }).catch(e => ({ ok: false, error: String(e && e.message || e) }));
          if (upRes?.ok && upRes.needAction === 'open_plus_for_upload' && upRes.coords) {
            await humanPause(350, 900);
            await clickCoordsWithFallback(upRes.coords, upRes.fromCoords, false);
            await humanPause(350, 900);
            upRes = await inject(tabId, 'uploadRefs', { images: allImages }).catch(e => ({ ok: false, error: String(e && e.message || e) }));
          }
          if (!upRes?.ok) {
            return {
              ok: false,
              tabId,
              chatUrl: await getChatUrl(),
              stage: 'prepare',
              cloudflare: !!upRes?.cloudflare,
              uploadLimited: !!upRes?.uploadLimited,
              error: upRes?.error || '参考图上传失败'
            };
          }
          await humanPause(350, 900);
        }

        // Step 3: Invoke "🖼️ 创建图像" pill via @ / / typeahead or "+" menu using hostTrustedClick
        const activateToolOnce = async () => {
          for (const ch of ['@', '/']) {
            const tRes = await inject(tabId, 'triggerAtTool', { triggerChar: ch }).catch(() => null);
            if (!tRes?.ok) continue;
            if (tRes.activePill) return 'ok';
            if (tRes.needAction === 'click_direct_tool' && tRes.coords) {
              await humanPause(350, 900);
              await clickCoordsWithFallback(tRes.coords, tRes.fromCoords, false);
              await humanPause(350, 900);
              const v = await inject(tabId, 'verifyToolPill').catch(() => null);
              if (v?.activePill) return 'ok';
            }
            if (tRes.menuFound && tRes.coords) {
              await humanPause(350, 900);
              await clickCoordsWithFallback(tRes.coords, tRes.fromCoords, false);
              await humanPause(350, 900);
              const v = await inject(tabId, 'verifyToolPill').catch(() => null);
              if (v?.activePill) return 'ok';
            }
            if (ch === '/' && tRes.plusCoords) {
              await humanPause(350, 900);
              await clickCoordsWithFallback(tRes.plusCoords, tRes.fromCoords, false);
              await humanPause(350, 900);
              let pm = await inject(tabId, 'probePlusMenu').catch(() => null);
              if (pm?.ok && pm.found === 'more' && pm.coords) {
                await humanPause(350, 900);
                await clickCoordsWithFallback(pm.coords, pm.fromCoords, false);
                await humanPause(350, 900);
                pm = await inject(tabId, 'probePlusMenu', { afterMore: true }).catch(() => null);
              }
              if (pm?.ok && pm.found === 'create_image' && pm.coords) {
                await humanPause(350, 900);
                await clickCoordsWithFallback(pm.coords, pm.fromCoords, false);
                await humanPause(350, 900);
                const v = await inject(tabId, 'verifyToolPill').catch(() => null);
                if (v?.activePill) return 'ok';
              }
              if (pm?.ok && pm.menuOpened && pm.toolUnavailable) {
                return 'tool_unavailable';
              }
            }
          }
          return 'none';
        };
        const toolStatus = await activateToolOnce();
        if (toolStatus === 'tool_unavailable') {
          return {
            ok: false,
            tabId,
            chatUrl: await getChatUrl(),
            stage: 'prepare',
            rateLimited: true,
            cooldownSec: 18 * 3600,
            error: '该账号当前无「创建图像」工具权限（今日免费生图额度已耗尽）'
          };
        }
        await humanPause(350, 900);

        // Step 4: Fill prompt (preserving active pill via end-append) and snapshot beforeSrcs
        const prep = await inject(tabId, 'fillAndPrepareSend', {
          prompt: opts.prompt,
          aspect
        }).catch(e => ({ ok: false, error: String(e && e.message || e) }));

        if (!prep?.ok) {
          return {
            ok: false,
            tabId,
            chatUrl: await getChatUrl(),
            stage: 'prepare',
            notLoggedIn: !!prep?.notLoggedIn,
            cloudflare: !!prep?.cloudflare,
            uploadLimited: !!prep?.uploadLimited,
            error: prep?.error || 'ChatGPT 准备失败'
          };
        }
        await humanPause(350, 900);

        for (const s of (prep.beforeSrcs || [])) job.beforeSrcs.add(s);
        for (const fid of (prep.userFileIds || [])) if (fid) job.userFileIds.add(String(fid));
        job.beforeAssistantCount = Number(prep.beforeAssistantCount) || 0;
        job.beforeOnlyAssistantCount = Number(prep.beforeOnlyAssistantCount) || 0;
        job.beforeUserCount = Number(prep.beforeUserCount) || 0;
        job.beforeTurnCount = Number(prep.beforeTurnCount) || 0;

        const pollOpts = () => ({
          beforeSrcs: [...job.beforeSrcs],
          userFileIds: [...job.userFileIds],
          beforeAssistantCount: job.beforeAssistantCount,
          beforeOnlyAssistantCount: job.beforeOnlyAssistantCount,
          beforeUserCount: job.beforeUserCount,
          beforeTurnCount: job.beforeTurnCount,
          ...(job.nudgeAssistantCount != null ? {
            nudgeAssistantCount: job.nudgeAssistantCount,
            nudgeOnlyAssistantCount: job.nudgeOnlyAssistantCount,
            nudgeUserCount: job.nudgeUserCount,
            nudgeTurnCount: job.nudgeTurnCount
          } : {})
        });

        const clickWithFallback = async (coords, fromCoords) => {
          await sleep(800 + Math.random() * 1000);
          if (isStopped()) return false;
          job.clickedAt = Date.now();
          job.convStarted = false;
          job.sseDone = false;
          job.sseHasAssetPointer = false;
          job.sseHasImageTool = false;
          if (typeof opts.onBeforeSubmit === 'function') {
            await opts.onBeforeSubmit({ tabId, submittedAt: job.clickedAt }).catch(() => {});
          }
          const tc = await hostTrustedClick(tabId, {
            ...coords,
            ...(fromCoords ? { fromX: fromCoords.x, fromY: fromCoords.y } : {})
          });
          if (tc.unavailable || !tc.ok) {
            const fb = await inject(tabId, 'click').catch(() => null);
            return !!fb?.clicked;
          }
          await sleep(2500);
          const st0 = await inject(tabId, 'poll', pollOpts()).catch(() => null);
          if (!st0?.sentConfirmed && !st0?.streaming && !(st0?.imageUrls?.length) && !job.convStarted && !job.sseDone) {
            const fb = await inject(tabId, 'click').catch(() => null);
            return !!fb?.clicked;
          }
          return true;
        };

        if (isStopped()) return stoppedResult('prepare');
        const clicked = await clickWithFallback(prep.coords, prep.fromCoords);
        if (isStopped()) return stoppedResult('click');
        if (!clicked) {
          return { ok: false, tabId, chatUrl: await getChatUrl(), stage: 'click', error: 'ChatGPT 发送按钮点击失败' };
        }
        await inject(tabId, 'clearDraft').catch(() => {});

        // Keep docShellIsActive=true throughout ChatGPT image generation (released in finally):
        // releasing after 4.5s froze Firefox background tab requestAnimationFrame & IntersectionObserver,
        // preventing React from mounting/decoding sediment:// generated images after SSE [DONE].
        if (!root.BAMTabActiveGuard?.withTabActiveGuard) {
          const refreshRes = await setTabActiveState(tabId, true, 240000);
          if (refreshRes?.ok) activeHeld = true;
          lastActiveKeepAliveAt = Date.now();
        }

        const postClickUrl = await getChatUrl();
        const convMatch = /\/c\/([0-9a-f-]{16,})/i.exec(postClickUrl || '');
        job.event('已发送指令，等待 ChatGPT 生成', {
          stage: '生成中',
          submittedAt: job.clickedAt || Date.now(),
          ...(convMatch ? { remoteId: convMatch[1] } : {})
        });

        let nudged = false;
        const deadline = Date.now() + 8 * 60000;
        let idlePolls = 0;
        let preSendPolls = 0;
        let pendingImgPolls = 0;
        let wokeOnSseDone = false;

        while (Date.now() < deadline) {
          await sleep(2500);
          if ((opts.abort && opts.abort()) || (opts.stop && opts.stop())) {
            return { ok: false, tabId, stopped: true, stage: 'generate', error: '已手动停止' };
          }

          const pollRes = await inject(tabId, 'poll', pollOpts()).catch(() => null);
          if (!pollRes) continue;

          if (pollRes.cloudflare || pollRes.notLoggedIn) {
            const clsEarly = classifyGptReply({
              assistantText: pollRes.assistantText,
              toastText: pollRes.toastText,
              imageUrls: [],
              cloudflare: pollRes.cloudflare,
              notLoggedIn: pollRes.notLoggedIn
            });
            return {
              ok: false,
              tabId,
              chatUrl: await getChatUrl(),
              stage: 'generate',
              ...clsEarly,
              error: clsEarly.reason || 'ChatGPT 登录或验证中断'
            };
          }

          if (pollRes.abBtnCoords && !pollRes.streaming) {
            await humanPause(350, 900);
            await clickCoordsWithFallback(pollRes.abBtnCoords, pollRes.abFromCoords, false);
            await sleep(1000);
            idlePolls = 0;
            continue;
          }

          for (const us of (pollRes.userSrcs || [])) if (us) job.beforeSrcs.add(us);
          for (const ufid of (pollRes.userFileIds || [])) if (ufid) job.userFileIds.add(String(ufid));

          if (!root.BAMTabActiveGuard?.withTabActiveGuard && ((job.sseDone && !wokeOnSseDone) || (Date.now() - lastActiveKeepAliveAt > 120000))) {
            if (job.sseDone) wokeOnSseDone = true;
            lastActiveKeepAliveAt = Date.now();
            const wakeRes = await setTabActiveState(tabId, true, 180000);
            if (wakeRes?.ok) activeHeld = true;
          }

          // Dual-channel image candidates: DOM-confirmed generated images (priority) + upload-filtered network URLs
          const domTxt = String(pollRes.assistantText || '').trim();
          const sseTxtCur = String(job.sseAssistantText || '').trim();
          const effectiveAssistantText = (sseTxtCur && (!domTxt || (sseTxtCur.length > domTxt.length && sseTxtCur.startsWith(domTxt))))
            ? sseTxtCur
            : (domTxt || sseTxtCur || '');
          let domCandidates = (Array.isArray(pollRes.imageUrls) ? pollRes.imageUrls : []).filter(u => u && !isUserBlacklistedUrl(job, u));
          let netCandidates = [...job.sseImageUrls].filter(u => u && !isUserBlacklistedUrl(job, u));
          const textBlockedCls = domCandidates.length === 0 ? classifyGptReply({
            assistantText: effectiveAssistantText,
            toastText: pollRes.toastText,
            imageUrls: []
          }) : null;
          const textBlockedCheck = !!(textBlockedCls && (textBlockedCls.refused || textBlockedCls.rateLimited || textBlockedCls.uploadLimited));
          const readyToCapture = !pollRes.streaming && (
            domCandidates.length > 0 ||
            (!textBlockedCheck && netCandidates.length > 0 && (pollRes.hasNewAssistant || job.sseDone))
          );

          if (readyToCapture) {
            // Settle 1.2s and re-poll once so progressive preview or A/B choice commits to final full-resolution PNG
            await sleep(1200);
            const settleRes = await inject(tabId, 'poll', pollOpts()).catch(() => null);
            if (settleRes) {
              for (const us of (settleRes.userSrcs || [])) if (us) job.beforeSrcs.add(us);
              for (const ufid of (settleRes.userFileIds || [])) if (ufid) job.userFileIds.add(String(ufid));
              if (settleRes.streaming) {
                idlePolls = 0;
                continue;
              }
              const settledDom = (Array.isArray(settleRes.imageUrls) ? settleRes.imageUrls : []).filter(u => u && !isUserBlacklistedUrl(job, u));
              if (settledDom.length > 0) domCandidates = settledDom;
            }
            netCandidates = [...job.sseImageUrls].filter(u => u && !isUserBlacklistedUrl(job, u));
            const domSet = new Set(domCandidates);
            // Put netCandidates first and domCandidates last so reverse-iteration tries DOM-verified images FIRST
            const ordered = [...new Set([...netCandidates.filter(u => !domSet.has(u)), ...domCandidates])];

            let captured = null;
            let lastFetchErr = '';
            for (let ci = ordered.length - 1; ci >= 0; ci--) {
              const candidateUrl = ordered[ci];
              const fetched = await inject(tabId, 'fetchImage', { imageUrl: candidateUrl, minUserIdx: job.beforeUserCount }).catch(e => ({ ok: false, error: String(e && e.message || e) }));
              if (!fetched?.ok || !fetched.b64) {
                lastFetchErr = fetched?.error || '页内抓图失败';
                continue;
              }
              const bytes = b64ToBytes(fetched.b64);
              const sniffed = sniffImageType(bytes);
              if (!sniffed || bytes.byteLength < MIN_IMAGE_BYTES) {
                lastFetchErr = `图片校验未通过（bytes=${bytes.byteLength}, validType=${!!sniffed}）`;
                continue;
              }
              // Never save a byte-identical copy of an uploaded reference image!
              if (inputFingerprints.has(fingerprintBytes(bytes))) {
                job.beforeSrcs.add(candidateUrl);
                continue;
              }
              // Never save Estuary's <250KB WebP/JPEG user-attachment thumbnail on Img2Img tasks (gpt-image-1 outputs full-res PNG)
              if (allImages.length > 0 && sniffed.ext !== '.png' && bytes.byteLength < 256000) {
                job.beforeSrcs.add(candidateUrl);
                continue;
              }
              captured = { imgUrl: candidateUrl, fetched, bytes, sniffed };
              break;
            }

            if (captured) {
              if (isStopped()) return stoppedResult('download');
              const { imgUrl, fetched, bytes, sniffed } = captured;
              const finalFilename = replaceExt(wantFilename, sniffed.ext);
              const effMode = String(opts.deliveryMode || 'local').trim().toLowerCase() || 'local';
              job.event(`已抓到图片（${Math.round(bytes.byteLength / 1024)} KB），正在保存`, {
                stage: '保存中',
                filename: finalFilename,
                imageUrl: imgUrl,
                outputUrl: imgUrl
              });
              const invokeCloud = typeof opts.cloudDeliver === 'function'
                ? opts.cloudDeliver
                : (opts.cloudDeliver && typeof opts.cloudDeliver.deliverRemoteUrl === 'function'
                  ? (u, ex) => opts.cloudDeliver.deliverRemoteUrl({ filename: finalFilename, file: ex?.file || finalFilename, deliveryMode: effMode }, u, ex)
                  : null);

              if (effMode === 'cloud') {
                if (!invokeCloud) {
                  return { ok: false, tabId, chatUrl: await getChatUrl(), stage: 'download', error: '云端交付未配置（cloudDeliver 不可用）' };
                }
                let cloudErr = '';
                const cr = await Promise.race([
                  Promise.resolve().then(() => invokeCloud(imgUrl, {
                    base64Data: fetched.b64,
                    mimeType: sniffed.mime,
                    ext: sniffed.ext,
                    filename: finalFilename,
                    file: finalFilename,
                    skipLocal: true
                  })).catch(e => { cloudErr = String(e?.message || e); return null; }),
                  sleep(35000).then(() => { cloudErr = '云端交付超时'; return null; })
                ]);
                const cloudUrl = cr?.cloudVideoUrl || cr?.url || '';
                const driveViewUrl = cr?.driveViewUrl || cr?.driveUrl || '';
                if (!cr || (!cloudUrl && !driveViewUrl && !(cr.handled && cr.skipLocalDownload))) {
                  return {
                    ok: false,
                    tabId,
                    chatUrl: await getChatUrl(),
                    stage: 'download',
                    error: '云端交付失败：' + (cr?.error || cloudErr || '未返回云端链接')
                  };
                }
                return {
                  ok: true,
                  tabId,
                  chatUrl: await getChatUrl(),
                  stage: 'done',
                  file: '',
                  filename: finalFilename,
                  cloudOnly: true,
                  cloudVideoUrl: cloudUrl,
                  driveViewUrl,
                  driveDownloadUrl: cr?.driveDownloadUrl || '',
                  driveFileId: cr?.driveFileId || '',
                  bytes: bytes.byteLength,
                  mime: sniffed.mime,
                  url: imgUrl
                };
              }

              // Local-first delivery (both / local): save >= 1024 B locally BEFORE cloudDeliver so task.file & filename are always populated
              const saved = await saveImageBytes(bytes, finalFilename, opts.cookieStoreId);
              if (!saved.ok || !saved.file || (saved.bytes != null && Number(saved.bytes) < 1024)) {
                return { ok: false, tabId, chatUrl: await getChatUrl(), stage: 'download', error: saved.error || '本地图片落盘失败或文件过小' };
              }
              let cloudVideoUrl = '';
              let driveViewUrl = '';
              let driveDownloadUrl = '';
              let driveFileId = '';
              let cloudError = '';
              let cloudPendingRetry = false;
              if (invokeCloud) {
                const cr = await Promise.race([
                  Promise.resolve().then(() => invokeCloud(imgUrl, {
                    base64Data: fetched.b64,
                    mimeType: sniffed.mime,
                    ext: sniffed.ext,
                    filename: finalFilename,
                    file: saved.file,
                    skipLocal: false
                  })).catch(e => { cloudError = String(e?.message || e); return null; }),
                  sleep(35000).then(() => { cloudError = '云端双存超时'; return null; })
                ]);
                if (cr?.cloudVideoUrl || cr?.url) cloudVideoUrl = cr.cloudVideoUrl || cr.url;
                if (cr?.driveViewUrl || cr?.driveUrl) driveViewUrl = cr.driveViewUrl || cr.driveUrl;
                if (cr?.driveDownloadUrl) driveDownloadUrl = cr.driveDownloadUrl;
                if (cr?.driveFileId) driveFileId = cr.driveFileId;
                if (cr?.error) cloudError = String(cr.error);
                if (effMode === 'both' && (cloudError || (!cloudVideoUrl && !driveViewUrl))) {
                  cloudPendingRetry = true;
                  cloudError = cloudError || '云端双存暂未完成，已进入后台补传';
                }
              }
              return {
                ok: true,
                tabId,
                chatUrl: await getChatUrl(),
                stage: 'done',
                file: saved.file,
                filename: finalFilename,
                bytes: saved.bytes,
                mime: saved.mime,
                ...(cloudVideoUrl ? { cloudVideoUrl } : {}),
                ...(driveViewUrl ? { driveViewUrl } : {}),
                ...(driveDownloadUrl ? { driveDownloadUrl } : {}),
                ...(driveFileId ? { driveFileId } : {}),
                ...(cloudError ? { cloudError } : {}),
                ...(cloudPendingRetry ? { cloudPendingRetry } : {}),
                url: imgUrl
              };
            }
            if (domCandidates.length > 0 && lastFetchErr) {
              return { ok: false, tabId, chatUrl: await getChatUrl(), stage: 'download', error: lastFetchErr };
            }
          }
          const allCandidates = [...domCandidates];

          if (pollRes.streaming) {
            idlePolls = 0;
            preSendPolls = 0;
            pendingImgPolls = 0;
            continue;
          }

          // An assistant <img> is already mounted in DOM and still downloading/unblurring (3-4MB PNG over proxy)
          if (Number(pollRes.pendingImageCount) > 0 && pendingImgPolls < 18) {
            pendingImgPolls++;
            preSendPolls = 0;
            continue;
          }

          // Wait for ChatGPT's new assistant turn (or toast error) to actually appear before classifying idle state!
          if (!pollRes.hasNewAssistant && !pollRes.toastText && !job.sseDone) {
            preSendPolls++;
            if (preSendPolls === 4 && !pollRes.sentConfirmed && !job.convStarted) {
              await inject(tabId, 'click').catch(() => null);
            }
            if (preSendPolls < 24) continue;
            return { ok: false, tabId, chatUrl: await getChatUrl(), stage: 'click', error: '发送后未收到 ChatGPT 响应（60s）' };
          }

          idlePolls++;
          const cls = classifyGptReply({
            assistantText: effectiveAssistantText,
            toastText: pollRes.toastText,
            imageUrls: allCandidates,
            cloudflare: pollRes.cloudflare,
            notLoggedIn: pollRes.notLoggedIn
          });
          const isHardBlocked = !!(cls.cloudflare || cls.notLoggedIn || cls.rateLimited || cls.uploadLimited || cls.refused);
          // Never classify a mounting assistant placeholder or mid-stream status text as a finished text-only reply while SSE hasn't completed (image_gen takes 45-90s!)
          const maxSseWaitPolls = job.convStarted ? 42 : 16;
          if (!job.sseDone && !isHardBlocked && idlePolls < maxSseWaitPolls) continue;
          if (job.sseDone && !effectiveAssistantText && !pollRes.toastText && allCandidates.length === 0) {
            const emptyWaitPolls = (job.sseHasAssetPointer || job.sseHasImageTool) ? 24 : 6;
            if (idlePolls < emptyWaitPolls) continue;
            return {
              ok: false,
              tabId,
              chatUrl: await getChatUrl(),
              stage: 'generate',
              emptyStream: true,
              error: 'ChatGPT 响应流提前结束（无图无文本，疑似该号静默断流）'
            };
          }
          const postSseSettlePolls = isHardBlocked
            ? 2
            : (job.sseHasAssetPointer ? 16 : (job.sseHasImageTool ? 10 : (effectiveAssistantText.length <= 4 ? 6 : 2)));
          if (job.sseDone && idlePolls < postSseSettlePolls) continue;

          if (cls.cloudflare || cls.notLoggedIn || cls.rateLimited || cls.uploadLimited || cls.refused) {
            return {
              ok: false,
              tabId,
              chatUrl: await getChatUrl(),
              stage: 'generate',
              ...cls,
              assistantText: effectiveAssistantText || cls.reason || '',
              error: cls.reason || 'ChatGPT 生成失败'
            };
          }

          if (cls.nonImageText) {
            if (!nudged && allowNudge) {
              nudged = true;
              idlePolls = 0;
              preSendPolls = 0;
              pendingImgPolls = 0;
              wokeOnSseDone = false;
              job.event('收到非图片回复，自动在原对话追发一次生成指令', { stage: '生成中' });
              const nPrep = await inject(tabId, 'nudge', { nudgePrompt: opts.nudgePrompt }).catch(() => null);
              if (nPrep?.ok && nPrep.coords) {
                job.sseAssistantText = '';
                if (Number.isFinite(nPrep.beforeAssistantCount)) job.nudgeAssistantCount = nPrep.beforeAssistantCount;
                if (Number.isFinite(nPrep.beforeOnlyAssistantCount)) job.nudgeOnlyAssistantCount = nPrep.beforeOnlyAssistantCount;
                if (Number.isFinite(nPrep.beforeUserCount)) job.nudgeUserCount = nPrep.beforeUserCount;
                if (Number.isFinite(nPrep.beforeTurnCount)) job.nudgeTurnCount = nPrep.beforeTurnCount;
                await humanPause(350, 900);
                await clickWithFallback(nPrep.coords, nPrep.fromCoords);
                continue;
              }
            }
            return {
              ok: false,
              tabId,
              chatUrl: await getChatUrl(),
              stage: 'generate',
              errorCode: 'non_image_reply',
              nonImageText: true,
              assistantText: cls.assistantText || pollRes.assistantText || '',
              error: cls.reason || 'ChatGPT 未生成图片（已返回文本回执）'
            };
          }
        }

        return { ok: false, tabId, chatUrl: await getChatUrl(), stage: 'generate', error: 'ChatGPT 生成超时（8 分钟）' };
        });
      } finally {
        if (releaseTimer) { clearTimeout(releaseTimer); releaseTimer = null; }
        if (activeHeld) {
          activeHeld = false;
          await setTabActiveState(tabId, false).catch(() => {});
        }
        if (job.clickedAt > 0 && typeof api?.tabs?.executeScript === 'function') {
          await inject(tabId, 'clearDraft').catch(() => {});
        }
        await sweepIdleRootTabs(opts.cookieStoreId, tabId).catch(() => {});
        job.closed = true;
        if (jobs.get(tabId) === job) jobs.delete(tabId);
      }
    }

    return {
      connect,
      flags,
      runJob,
      sweepIdleRootTabs,
      busy: tabId => jobs.has(tabId),
      CHATGPT_HOME,
      MIN_IMAGE_BYTES
    };
  }

  root.BAMGptRunner = {
    createGptRunner,
    sniffImageType,
    parseRateLimitCooldownSec,
    mergeSseAssistantText,
    classifyGptReply,
    extractSseAssistantText,
    detectSseImageSignals
  };
})(typeof globalThis === 'object' ? globalThis : this);
