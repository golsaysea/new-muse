/* Dreamina (https://dreamina.capcut.com/ai-tool/home) Web Protocol, Container Transport & MP4 Validator.
 * - Executes inside the user's logged-in Firefox container tab (Zero auto-login).
 * - Forces English UI & watermark-free defaults, validates Seedance 2.0 Fast Unlimited 0-credit guardrail,
 *   and isolates/cleans hidden bamWorker tabs on neterror, timeout, or host-permission failures. */
(root => {
  'use strict';

  const DEFAULT_WEB_URL = 'https://dreamina.capcut.com/ai-tool/generate?type=video';
  const isDreaminaUrl = u => /^https:\/\/([a-z0-9-]+\.)?dreamina\.capcut\.com(\/|$)/i.test(String(u || ''));
  const isNetErrorTab = t => Boolean(t && (
    /^(about:neterror|about:certerror|about:blocked)/i.test(String(t.url || '')) ||
    /页面加载出错|找不到服务器|连接超时|无法连接|安全连接失败|Problem loading page|Server Not Found|Unable to connect|The connection has timed out|Secure Connection Failed/i.test(String(t.title || ''))
  ));
  const isOtherPlatformBusyTab = id => Boolean(
    root.BAMFlowBusyTab?.(id) ||
    root.BAMFlowWorkerTabs?.has?.(id) ||
    root.BAMRhBusyTab?.(id) ||
    root.BAMNbBusyTab?.(id) ||
    root.BAMGptBusyTab?.(id) ||
    root.BAMRhLoginBusyTab?.(id)
  );

  // ---- Pure JS UTF-8 MD5 & Dreamina Request Signer ----
  const MD5_S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
  ];
  const MD5_K = [
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
    0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
    0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
    0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
    0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
    0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
    0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391
  ];

  function utf8ToBytes(str) {
    const s = String(str ?? '');
    if (typeof TextEncoder === 'function') {
      return new TextEncoder().encode(s);
    }
    const out = [];
    for (let i = 0; i < s.length; i++) {
      let c = s.charCodeAt(i);
      if (c < 0x80) {
        out.push(c);
      } else if (c < 0x800) {
        out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        const c2 = s.charCodeAt(++i);
        const cp = 0x10000 + (((c & 0x3ff) << 10) | (c2 & 0x3ff));
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      } else {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    }
    return new Uint8Array(out);
  }

  function md5Hex(str) {
    const src = utf8ToBytes(str);
    const bitLen = src.length * 8;
    const padLen = ((src.length + 8) >>> 6 << 6) + 64;
    const msg = new Uint8Array(padLen);
    msg.set(src, 0);
    msg[src.length] = 0x80;
    const dv = new DataView(msg.buffer);
    dv.setUint32(padLen - 8, bitLen >>> 0, true);
    dv.setUint32(padLen - 4, Math.floor(bitLen / 4294967296) >>> 0, true);

    let a0 = 0x67452301;
    let b0 = 0xefcdab89;
    let c0 = 0x98badcfe;
    let d0 = 0x10325476;
    const M = new Uint32Array(16);

    for (let off = 0; off < padLen; off += 64) {
      for (let j = 0; j < 16; j++) M[j] = dv.getUint32(off + j * 4, true);
      let A = a0, B = b0, C = c0, D = d0;
      for (let i = 0; i < 64; i++) {
        let F, g;
        if (i < 16) {
          F = (B & C) | ((~B) & D);
          g = i;
        } else if (i < 32) {
          F = (D & B) | ((~D) & C);
          g = (5 * i + 1) & 15;
        } else if (i < 48) {
          F = B ^ C ^ D;
          g = (3 * i + 5) & 15;
        } else {
          F = C ^ (B | (~D));
          g = (7 * i) & 15;
        }
        const sum = (A + F + MD5_K[i] + M[g]) | 0;
        const rot = MD5_S[i];
        const rotated = (sum << rot) | (sum >>> (32 - rot));
        A = D;
        D = C;
        C = B;
        B = (B + rotated) | 0;
      }
      a0 = (a0 + A) | 0;
      b0 = (b0 + B) | 0;
      c0 = (c0 + C) | 0;
      d0 = (d0 + D) | 0;
    }

    const toHexLE = n => {
      let s = '';
      for (let i = 0; i < 4; i++) {
        s += ((n >>> (i * 8)) & 0xff).toString(16).padStart(2, '0');
      }
      return s;
    };
    return toHexLE(a0) + toHexLE(b0) + toHexLE(c0) + toHexLE(d0);
  }

  function computeDreaminaSign(pathname, deviceTimeSec, pf = '7', appvr = '8.4.0', tdid = '') {
    const p = String(pathname || '');
    const g = p.length >= 7 ? p.slice(-7) : p;
    const ts = deviceTimeSec == null ? Math.floor(Date.now() / 1000) : deviceTimeSec;
    const raw = `9e2c|${g}|${String(pf ?? '7')}|${String(appvr ?? '8.4.0')}|${ts}|${String(tdid ?? '')}|11ac`;
    return md5Hex(raw);
  }

  // ---- Pure MP4 Box / Atom Parser & Validator (ftyp, moov, mdat) ----
  function parseMp4Boxes(bytes, opts = {}) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    const len = u8.byteLength;
    const totalBytes = Number(opts.totalBytes) > len ? Number(opts.totalBytes) : len;
    const partial = !!opts.partial || totalBytes > len;
    if (len < 32) return { valid: false, reason: '文件过小（不足 32 字节）', sizeBytes: totalBytes };
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const str4 = off => String.fromCharCode(u8[off], u8[off + 1], u8[off + 2], u8[off + 3]);

    let hasFtyp = false, hasMoov = false, hasMdat = false, mdatEndOffset = 0;
    let durationSec = 0, width = 0, height = 0, hasVideoTrack = false, hasAudioTrack = false;

    function walk(start, end) {
      let pos = start;
      while (pos + 8 <= end) {
        let size = dv.getUint32(pos, false);
        const type = str4(pos + 4);
        let headerSize = 8;
        if (size === 1) {
          if (pos + 16 > end) break;
          const hi = dv.getUint32(pos + 8, false);
          const lo = dv.getUint32(pos + 12, false);
          size = hi * 4294967296 + lo;
          headerSize = 16;
        } else if (size === 0) {
          size = (partial && start === 0 ? totalBytes : end) - pos;
        }
        if (size < headerSize) break;
        if (pos + size > end) {
          if (partial && type === 'mdat' && pos + size <= totalBytes) {
            hasMdat = true;
            mdatEndOffset = pos + size;
          } else if (partial && type === 'moov') {
            hasMoov = true;
            walk(pos + headerSize, end);
          }
          break;
        }
        const bodyStart = pos + headerSize;
        const boxEnd = pos + size;

        if (type === 'ftyp') hasFtyp = true;
        else if (type === 'mdat') hasMdat = true;
        else if (type === 'moov') {
          hasMoov = true;
          walk(bodyStart, boxEnd);
        } else if (type === 'trak' || type === 'mdia') {
          walk(bodyStart, boxEnd);
        } else if (type === 'mvhd' && bodyStart + 20 <= boxEnd) {
          const ver = u8[bodyStart];
          if (ver === 1 && bodyStart + 32 <= boxEnd) {
            const scale = dv.getUint32(pos + headerSize + 20, false);
            const durHi = dv.getUint32(pos + headerSize + 24, false);
            const durLo = dv.getUint32(pos + headerSize + 28, false);
            const dur = durHi * 4294967296 + durLo;
            if (scale > 0) durationSec = dur / scale;
          } else if (ver === 0 && bodyStart + 20 <= boxEnd) {
            const scale = dv.getUint32(pos + headerSize + 12, false);
            const dur = dv.getUint32(pos + headerSize + 16, false);
            if (scale > 0) durationSec = dur / scale;
          }
        } else if (type === 'tkhd' && bodyStart + 84 <= boxEnd) {
          const ver = u8[bodyStart];
          const wOff = ver === 1 ? bodyStart + 88 : bodyStart + 76;
          if (wOff + 8 <= boxEnd) {
            const w = dv.getUint32(wOff, false) >>> 16;
            const h = dv.getUint32(wOff + 4, false) >>> 16;
            if (w > width && h > height) { width = w; height = h; }
          }
        } else if (type === 'hdlr' && bodyStart + 8 <= boxEnd) {
          const h1 = bodyStart + 12 <= boxEnd ? str4(bodyStart + 8) : '';
          const h2 = str4(bodyStart + 4), h0 = str4(bodyStart);
          if (h1 === 'vide' || h2 === 'vide' || h0 === 'vide') hasVideoTrack = true;
          if (h1 === 'soun' || h2 === 'soun' || h0 === 'soun') hasAudioTrack = true;
        }
        pos = boxEnd;
      }
    }

    try { walk(0, len); } catch (_) {}
    const valid = hasFtyp && hasMoov && hasMdat && totalBytes >= 1024;
    const bitrateKbps = durationSec > 0 ? Math.round((totalBytes * 8) / 1000 / durationSec) : 0;
    return {
      valid,
      reason: valid ? '' : (!hasFtyp ? '缺少 MP4 ftyp 头' : !hasMoov ? '缺少 MP4 moov 元数据（文件可能未下载完整）' : !hasMdat ? '缺少 MP4 mdat 媒体数据' : '文件异常'),
      sizeBytes: totalBytes,
      mdatEndOffset,
      width,
      height,
      durationSec: Math.round(durationSec * 100) / 100,
      bitrateKbps,
      hasVideo: hasVideoTrack || (width > 0 && height > 0),
      hasAudio: hasAudioTrack
    };
  }

  // ---- Self-Contained Page Script Executed Inside Target Container Tab ----
  async function pageRunner(req) {
    const W = (typeof window !== 'undefined' && window.wrappedJSObject) || (typeof window !== 'undefined' ? window : globalThis);
    const hasXray = typeof window !== 'undefined' && Boolean(window.wrappedJSObject) && typeof exportFunction === 'function';
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const clean = s => String(s || '').replace(/\s+/g, ' ').trim();

    const MD5_S_IN = [
      7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
      5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
      4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
      6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
    ];
    const MD5_K_IN = [
      0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
      0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
      0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
      0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
      0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
      0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
      0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
      0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391
    ];

    function md5HexLocal(str) {
      const src = new TextEncoder().encode(String(str ?? ''));
      const bitLen = src.length * 8;
      const padLen = ((src.length + 8) >>> 6 << 6) + 64;
      const msg = new Uint8Array(padLen);
      msg.set(src, 0);
      msg[src.length] = 0x80;
      const dv = new DataView(msg.buffer);
      dv.setUint32(padLen - 8, bitLen >>> 0, true);
      dv.setUint32(padLen - 4, Math.floor(bitLen / 4294967296) >>> 0, true);
      let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
      const M = new Uint32Array(16);
      for (let off = 0; off < padLen; off += 64) {
        for (let j = 0; j < 16; j++) M[j] = dv.getUint32(off + j * 4, true);
        let A = a0, B = b0, C = c0, D = d0;
        for (let i = 0; i < 64; i++) {
          let F, g;
          if (i < 16) { F = (B & C) | ((~B) & D); g = i; }
          else if (i < 32) { F = (D & B) | ((~D) & C); g = (5 * i + 1) & 15; }
          else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) & 15; }
          else { F = C ^ (B | (~D)); g = (7 * i) & 15; }
          const sum = (A + F + MD5_K_IN[i] + M[g]) | 0;
          const rot = MD5_S_IN[i];
          const rotated = (sum << rot) | (sum >>> (32 - rot));
          A = D; D = C; C = B; B = (B + rotated) | 0;
        }
        a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
      }
      const hexLE = n => {
        let s = '';
        for (let i = 0; i < 4; i++) s += ((n >>> (i * 8)) & 0xff).toString(16).padStart(2, '0');
        return s;
      };
      return hexLE(a0) + hexLE(b0) + hexLE(c0) + hexLE(d0);
    }

    function signPath(pathname, ts, pf = '7', appvr = '8.4.0', tdid = '') {
      const p = String(pathname || '');
      const g = p.length >= 7 ? p.slice(-7) : p;
      return md5HexLocal(`9e2c|${g}|${pf}|${appvr}|${ts}|${tdid}|11ac`);
    }

    let cachedMwebOrigin = '';
    let cachedCommerceOrigin = '';
    let cachedIdc = '';

    function sniffOriginsFromPerf() {
      try {
        const locInfo = W.__locationInfo || (() => {
          try {
            const el = typeof document !== 'undefined' ? document.getElementById('__locationInfo') : null;
            return el?.textContent ? JSON.parse(el.textContent) : null;
          } catch (err) {
            globalThis.__bamSwallow?.('dreamina-web:locinfo-json', err);
            return null;
          }
        })();
        if (locInfo && typeof locInfo === 'object') {
          if (!cachedIdc && (locInfo.web_idc || locInfo.idc)) cachedIdc = String(locInfo.web_idc || locInfo.idc);
          if (!cachedCommerceOrigin && locInfo.domain?.commerce_domain) cachedCommerceOrigin = String(locInfo.domain.commerce_domain);
          if (!cachedMwebOrigin && locInfo.domain?.web_domain && /mweb|dreamina|capcut/i.test(locInfo.domain.web_domain)) {
            if (/mweb/i.test(locInfo.domain.web_domain)) cachedMwebOrigin = String(locInfo.domain.web_domain);
          }
        }
      } catch (err) {
        globalThis.__bamSwallow?.('dreamina-web:sniff-locinfo', err);
      }
      try {
        const entries = (typeof performance !== 'undefined' && performance.getEntriesByType)
          ? performance.getEntriesByType('resource')
          : [];
        for (let i = entries.length - 1; i >= 0; i--) {
          const name = String(entries[i]?.name || '');
          if (!cachedMwebOrigin && /\/mweb\/v\d+\//i.test(name)) {
            const m = /^(https:\/\/[^/]+)/i.exec(name);
            if (m) cachedMwebOrigin = m[1];
          }
          if (!cachedCommerceOrigin && /\/commerce\/v\d+\//i.test(name)) {
            const m = /^(https:\/\/[^/]+)/i.exec(name);
            if (m) cachedCommerceOrigin = m[1];
          }
          if (cachedMwebOrigin && cachedCommerceOrigin) break;
        }
      } catch (_) {}
    }

    function candidateOriginsForPath(pathname) {
      if (/^\/(passport|octo)\//i.test(pathname)) return [location.origin];
      sniffOriginsFromPerf();
      const isUs = /us|ttp|maliva|va/i.test(cachedIdc) || /us\.capcut\.com|capcutapi\.us/i.test(document.cookie || '');
      if (/^\/commerce\//i.test(pathname)) {
        const list = [
          cachedCommerceOrigin,
          ...(isUs
            ? ['https://commerce-api-va.capcutapi.us', 'https://commerce-api.us.capcut.com', 'https://commerce-api-us.capcut.com', 'https://dreamina-api.us.capcut.com', 'https://commerce-api-sg.capcut.com']
            : ['https://commerce-api-sg.capcut.com', 'https://commerce-api-va.capcutapi.us', 'https://commerce-api-us.capcut.com', 'https://dreamina-api.us.capcut.com']),
          location.origin
        ].filter(Boolean);
        return [...new Set(list)];
      }
      if (/^\/mweb\//i.test(pathname)) {
        const list = [
          cachedMwebOrigin,
          ...(isUs
            ? ['https://mweb-api-us.capcut.com', 'https://dreamina-api.us.capcut.com', 'https://mweb-api-sg.capcut.com']
            : ['https://mweb-api-sg.capcut.com', 'https://mweb-api-us.capcut.com', 'https://dreamina-api.us.capcut.com']),
          location.origin
        ].filter(Boolean);
        return [...new Set(list)];
      }
      return [location.origin];
    }

    async function dreaminaFetch(pathname, { method = 'POST', body = undefined, query = {} } = {}) {
      const ts = Math.floor(Date.now() / 1000);
      const pf = '7';
      const appvr = '8.4.0';
      const aid = '513641';
      const tdid = '';
      const sign = signPath(pathname, ts, pf, appvr, tdid);
      const isPassport = /^\/passport\//i.test(pathname);
      const params = new URLSearchParams(isPassport ? {
        aid,
        account_sdk_source: 'web',
        sdk_version: '2.1.10-tiktok',
        language: 'en',
        ...query
      } : {
        aid,
        da_version: '3.3.40',
        web_version: '7.5.0',
        aigc_features: 'app_lip_sync',
        ...query
      });
      const headers = isPassport ? {
        Accept: 'application/json, text/plain, */*'
      } : {
        Accept: 'application/json, text/plain, */*',
        appid: aid,
        appvr,
        'app-sdk-version': '48.0.0',
        'device-time': String(ts),
        pf,
        sign,
        'sign-ver': '1',
        lan: 'en',
        tdid
      };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const bodyStr = body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined;
      const origins = candidateOriginsForPath(pathname);
      let lastOut = { ok: false, status: 0, text: '', json: null };

      for (const orig of origins) {
        const url = `${orig}${pathname}?${params.toString()}`;
        try {
          let res;
          if (hasXray && typeof W.fetch === 'function') {
            const pageInit = cloneInto({
              method,
              headers,
              credentials: 'include',
              ...(bodyStr !== undefined ? { body: bodyStr } : {})
            }, W);
            res = await W.fetch(url, pageInit);
          } else {
            res = await fetch(url, {
              method,
              headers,
              credentials: 'include',
              ...(bodyStr !== undefined ? { body: bodyStr } : {})
            });
          }
          const text = await res.text().catch(err => { globalThis.__bamSwallow?.('dreamina-web:fetch-text', err); return ''; });
          let json = null;
          try { json = text ? JSON.parse(text) : null; } catch (err) { globalThis.__bamSwallow?.('dreamina-web:fetch-json', err); }
          lastOut = { ok: res.ok, status: res.status, text, json };
          if (json && typeof json === 'object') {
            if (res.status === 401 || res.status === 403 || Number(json.ret) === 401) return lastOut;
            if (/^\/commerce\//i.test(pathname) && json.ret !== undefined && String(json.ret) !== '0') {
              continue;
            }
            if (/^\/commerce\//i.test(pathname) && !cachedCommerceOrigin) cachedCommerceOrigin = orig;
            if (/^\/mweb\//i.test(pathname) && !cachedMwebOrigin) cachedMwebOrigin = orig;
            return lastOut;
          }
          if (res.status === 401 || res.status === 403) return lastOut;
        } catch (err) {
          globalThis.__bamSwallow?.('dreamina-web:fetch', err);
        }
      }
      return lastOut;
    }

    async function waitForAcrawlerReady(timeoutMs = 10000) {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        try {
          const hasSdk = Boolean(W.byted_acrawler && W._mssdk);
          const sendStr = String(W.XMLHttpRequest?.prototype?.send || '');
          const isHooked = hasSdk && sendStr.length > 0 && !/\[native code\]/.test(sendStr);
          if (isHooked) return true;
        } catch (_) {}
        await sleep(200);
      }
      return Boolean(W.byted_acrawler && W._mssdk);
    }

    async function dreaminaXhr(pathname, { method = 'POST', body = undefined, query = {}, timeoutMs = 45000 } = {}) {
      if (typeof W.XMLHttpRequest !== 'function') {
        return dreaminaFetch(pathname, { method, body, query });
      }
      const ts = Math.floor(Date.now() / 1000);
      const pf = '7';
      const appvr = '8.4.0';
      const aid = '513641';
      const tdid = '';
      const sign = signPath(pathname, ts, pf, appvr, tdid);
      const params = new URLSearchParams({
        aid,
        da_version: '3.3.40',
        web_version: '7.5.0',
        aigc_features: 'app_lip_sync',
        ...query
      });
      const headers = {
        Accept: 'application/json, text/plain, */*',
        appid: aid,
        appvr,
        'app-sdk-version': '48.0.0',
        'device-time': String(ts),
        pf,
        sign,
        'sign-ver': '1',
        lan: 'en',
        tdid
      };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const bodyStr = body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined;
      const origins = candidateOriginsForPath(pathname);
      let lastOut = { ok: false, status: 0, text: '', json: null, origin: '' };

      for (const orig of origins) {
        const url = `${orig}${pathname}?${params.toString()}`;
        const out = await new Promise(resolve => {
          let settled = false;
          let tm = null;
          const finish = val => {
            if (settled) return;
            settled = true;
            if (tm) clearTimeout(tm);
            resolve(val);
          };
          try {
            const xhr = new W.XMLHttpRequest();
            xhr.open(method, url, true);
            xhr.withCredentials = true;
            for (const [hk, hv] of Object.entries(headers)) {
              if (hv !== undefined && hv !== null) {
                try { xhr.setRequestHeader(hk, String(hv)); } catch (_) {}
              }
            }
            const onDone = () => {
              const status = Number(xhr.status) || 0;
              const text = String(xhr.responseText || '');
              let json = null;
              try { json = text ? JSON.parse(text) : null; } catch (err) { globalThis.__bamSwallow?.('dreamina-web:xhr-json', err); }
              finish({ ok: status >= 200 && status < 300, status, text, json, origin: orig });
            };
            const onErr = () => finish({ ok: false, status: 0, text: '', json: null, origin: orig });
            xhr.onloadend = hasXray ? exportFunction(onDone, W) : onDone;
            xhr.onerror = hasXray ? exportFunction(onErr, W) : onErr;
            xhr.ontimeout = hasXray ? exportFunction(onErr, W) : onErr;
            tm = setTimeout(() => finish({ ok: false, status: 0, text: 'xhr_timeout', json: null, origin: orig }), timeoutMs);
            xhr.send(bodyStr !== undefined ? bodyStr : null);
          } catch (e) {
            finish({ ok: false, status: 0, text: String(e?.message || e), json: null, origin: orig });
          }
        });
        lastOut = out;
        if (out.json && typeof out.json === 'object') {
          if (/^\/commerce\//i.test(pathname) && !cachedCommerceOrigin) cachedCommerceOrigin = orig;
          if (/^\/mweb\//i.test(pathname) && !cachedMwebOrigin) cachedMwebOrigin = orig;
          return out;
        }
        if (out.status === 401 || out.status === 403) return out;
      }
      return lastOut;
    }

    function deepFindVideoUrls(obj, seen = new Set(), out = []) {
      if (!obj || typeof obj !== 'object' || seen.has(obj)) return out;
      seen.add(obj);
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === 'string' && /^https:\/\/[^"'\s]+/i.test(v)) {
          if (/video_mp4|\.mp4(\?|$)|\/video\/tos\//i.test(v) && !/cover|avatar| resize/i.test(k)) {
            out.push({ key: k, url: v });
          }
        } else if (v && typeof v === 'object') {
          deepFindVideoUrls(v, seen, out);
        }
      }
      return out;
    }

    async function ensureEnglishAndWatermarkFree() {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('i18nextLng', 'en');
          localStorage.setItem('language', 'en');
          localStorage.setItem('lan', 'en');
        }
      } catch (_) {}
      try {
        if (typeof document !== 'undefined') {
          document.cookie = 'language=en; path=/; max-age=31536000';
          document.cookie = 'i18next=en; path=/; max-age=31536000';
        }
      } catch (_) {}
      try {
        await dreaminaFetch('/mweb/v1/update_settings', {
          method: 'POST',
          body: {
            lan: 'en',
            language: 'en',
            watermark: false,
            remove_watermark: true,
            is_remove_watermark: true,
            ai_watermark: false
          }
        });
      } catch (err) {
        globalThis.__bamSwallow?.('dreamina-web:update-settings', err);
      }
    }

    const isVisible = el => {
      if (!el || !(el instanceof HTMLElement)) return false;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };

    const elText = el => clean(el?.innerText || el?.textContent || el?.getAttribute?.('aria-label') || '');

    function fireClick(el) {
      if (!el) return;
      try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (_) {}
      try {
        const opts = hasXray ? cloneInto({ bubbles: true, cancelable: true, view: W }, W) : { bubbles: true, cancelable: true, view: W };
        for (const ev of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
          try { el.dispatchEvent(new W.MouseEvent(ev, opts)); } catch (_) {}
        }
      } catch (_) {}
      try { el.click(); } catch (_) {}
    }

    function findClickableByText(re, rootEl = document.body) {
      const nodes = [...(rootEl || document.body).querySelectorAll('button, [role="button"], [role="tab"], [role="menuitem"], [role="option"], li, a, label, span, div')];
      const matches = nodes.filter(el => {
        if (!isVisible(el)) return false;
        const txt = elText(el);
        if (!txt || txt.length > 80 || !re.test(txt)) return false;
        return ![...el.children].some(ch => isVisible(ch) && re.test(elText(ch)));
      });
      matches.sort((a, b) => elText(a).length - elText(b).length);
      return matches[0] || null;
    }

    async function waitFor(fn, timeoutMs = 10000, stepMs = 150) {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        try {
          const val = await fn();
          if (val) return val;
        } catch (_) {}
        await sleep(stepMs);
      }
      return null;
    }

    function decodeBase64(b64) {
      const bin = atob(String(b64 || '').replace(/\s+/g, ''));
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      return u8;
    }

    function parseUserCreditData(creditJson) {
      const rootObj = (creditJson && typeof creditJson === 'object') ? creditJson : {};
      const cRoot = (rootObj.data && typeof rootObj.data === 'object') ? rootObj.data : rootObj;
      const c = (cRoot.credit && typeof cRoot.credit === 'object') ? cRoot.credit : cRoot;
      const detail = (cRoot.credits_detail && typeof cRoot.credits_detail === 'object')
        ? cRoot.credits_detail
        : ((c.credits_detail && typeof c.credits_detail === 'object') ? c.credits_detail : {});
      const nowMs = Date.now();
      const numVal = v => {
        if (v === null || v === undefined || v === '') return 0;
        const n = Number(v);
        return Number.isFinite(n) ? n : 0;
      };
      const numOrNull = v => {
        if (v === null || v === undefined || v === '') return null;
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
      };
      const sumItems = arr => {
        if (!Array.isArray(arr)) return 0;
        let s = 0;
        for (const it of arr) {
          if (!it || typeof it !== 'object') {
            s += numVal(it);
            continue;
          }
          const exp = numVal(it.credits_life_end ?? it.expire_time ?? it.end_time ?? 0);
          if (exp > 0 && (exp < 1e11 ? exp * 1000 : exp) <= nowMs) continue;
          s += numVal(it.residual_credits ?? it.remain_credit ?? it.remaining_credits ?? it.credit ?? it.amount ?? it.balance ?? 0);
        }
        return s;
      };
      const sumModelCredits = mc => {
        if (mc === null || mc === undefined) return 0;
        if (typeof mc === 'number' || typeof mc === 'string') return numVal(mc);
        if (Array.isArray(mc)) return sumItems(mc);
        if (typeof mc === 'object') {
          let s = 0;
          for (const v of Object.values(mc)) s += sumModelCredits(v);
          return s;
        }
        return 0;
      };
      const pickBucket = (directVal, detailArr) => {
        const d = numOrNull(directVal);
        const arrSum = sumItems(detailArr);
        if (d !== null && d > 0) return d;
        if (arrSum > 0) return arrSum;
        return d !== null ? d : 0;
      };

      const vipCredits = pickBucket(
        c.vip_credit ?? c.vipCredits ?? cRoot.vip_credit ?? cRoot.vipCredits,
        detail.vip_credits ?? detail.vipCredits
      );
      const giftCredits = pickBucket(
        c.gift_credit ?? c.giftCredits ?? cRoot.gift_credit ?? cRoot.giftCredits,
        detail.gift_credits ?? detail.giftCredits
      );
      const purchaseCredits = pickBucket(
        c.purchase_credit ?? c.purchaseCredits ?? cRoot.purchase_credit ?? cRoot.purchaseCredits,
        detail.purchase_credits ?? detail.purchaseCredits
      );
      const freeCredits = pickBucket(
        c.free_credit ?? c.free_credits ?? c.freeCredits ?? cRoot.free_credit ?? cRoot.free_credits ?? cRoot.freeCredits,
        detail.free_credits ?? detail.freeCredits
      );
      const dailyCredits = pickBucket(
        c.daily_credit ?? c.daily_credits ?? c.dailyCredits ?? cRoot.daily_credit ?? cRoot.daily_credits ?? cRoot.dailyCredits,
        detail.daily_credits ?? detail.dailyCredits
      );
      const rewardCredits = pickBucket(
        c.reward_credit ?? c.reward_credits ?? c.rewardCredits ?? cRoot.reward_credit ?? cRoot.reward_credits ?? cRoot.rewardCredits,
        detail.reward_credits ?? detail.rewardCredits
      );
      const modelCredits = Math.max(
        sumModelCredits(c.model_credits ?? c.modelCredits ?? cRoot.model_credits ?? cRoot.modelCredits),
        sumModelCredits(detail.model_credits ?? detail.modelCredits)
      );

      const bucketSum = vipCredits + giftCredits + purchaseCredits + freeCredits + dailyCredits + rewardCredits + modelCredits;
      const listSum = Math.max(
        sumItems(cRoot.credit_list ?? c.credit_list),
        sumItems(detail.credits ?? detail.credit_list)
      );
      const explicitTotal = numOrNull(
        c.total_credit ?? c.total_credits ?? c.totalCredits ?? c.total_remain_credits
        ?? cRoot.total_credit ?? cRoot.total_credits ?? cRoot.totalCredits ?? cRoot.total_remain_credits
        ?? detail.total_remain_credits
      );
      const totalCredits = Math.max(explicitTotal !== null ? explicitTotal : 0, bucketSum, listSum);

      return {
        totalCredits,
        vipCredits,
        giftCredits,
        purchaseCredits,
        freeCredits,
        dailyCredits,
        rewardCredits,
        modelCredits
      };
    }

    try {
      if (req.action === 'checkAccount') {
        const accRes = await dreaminaFetch('/passport/web/account/info/', { method: 'GET' });
        if (accRes.status === 401 || accRes.status === 403) {
          return {
            ok: true,
            data: {
              loggedIn: false,
              status: 'not_logged_in',
              userId: '',
              screenName: '',
              email: '',
              totalCredits: 0,
              vipCredits: 0,
              giftCredits: 0,
              purchaseCredits: 0,
              freeCredits: 0,
              dailyCredits: 0,
              rewardCredits: 0,
              vipLevel: 0,
              vipExpireAt: 0,
              hasUnlimited: false,
              unlimitedResolution: '720p',
              unlimitedQuota: 0
            }
          };
        }
        const accJson = accRes.json || {};
        const accData = accJson.data || accJson || {};
        if (accData.biz_target_idc) cachedIdc = String(accData.biz_target_idc);
        const userId = String(accData.user_id_str || accData.user_id || accData.uid || '');
        const screenName = String(accData.screen_name || accData.name || accData.nickname || '');
        const email = String(accData.email || '');
        const isLoggedOut = accJson.message === 'error' || accData.error_code === 7 || (!userId && !screenName && !email);
        if (isLoggedOut) {
          return {
            ok: true,
            data: {
              loggedIn: false,
              status: 'not_logged_in',
              userId: '',
              screenName: '',
              email: '',
              totalCredits: 0,
              vipCredits: 0,
              giftCredits: 0,
              purchaseCredits: 0,
              freeCredits: 0,
              dailyCredits: 0,
              rewardCredits: 0,
              vipLevel: 0,
              vipExpireAt: 0,
              hasUnlimited: false,
              unlimitedResolution: '720p',
              unlimitedQuota: 0
            }
          };
        }

        await ensureEnglishAndWatermarkFree();

        const [creditRes, subRes] = await Promise.all([
          dreaminaFetch('/commerce/v1/benefits/user_credit', { method: 'POST', body: {} }).catch(() => null),
          dreaminaFetch('/commerce/v1/subscription/user_info', { method: 'POST', body: { aid: '513641', scene: 'vip' } }).catch(() => null)
        ]);

        const parsedCredit = parseUserCreditData(creditRes?.json || {});
        let {
          totalCredits,
          vipCredits,
          giftCredits,
          purchaseCredits,
          freeCredits,
          dailyCredits,
          rewardCredits
        } = parsedCredit;

        const creditRetOk = creditRes?.json?.ret === undefined || String(creditRes.json.ret) === '0';
        if ((!creditRes?.ok || !creditRetOk || !creditRes?.json?.data) && totalCredits <= 0) {
          const histRes = await dreaminaFetch('/commerce/v1/benefits/user_credit_history', {
            method: 'POST',
            body: { cursor: '0', count: 1, need_with_hold: true }
          }).catch(() => null);
          const histTotal = Number(histRes?.json?.data?.total_credit ?? histRes?.json?.data?.totalCredit ?? 0) || 0;
          if (histTotal > 0) totalCredits = histTotal;
        }

        const sData = subRes?.json?.data || {};
        const rawVipLvl = sData.cur_vip_level ?? sData.vip_level ?? sData.level ?? sData.subscription_info?.vip_level ?? (sData.flag || sData.is_vip ? 'standard' : '');
        const vipLevel = typeof rawVipLvl === 'string' && rawVipLvl ? rawVipLvl : (Number(rawVipLvl) || 0);
        const rawExp = Number(sData.cur_level_end_time ?? sData.expire_time ?? sData.end_time ?? sData.subscription_info?.expire_time ?? 0) || 0;
        const vipExpireAt = rawExp > 0 && rawExp < 1e11 ? rawExp * 1000 : rawExp;

        const hasUnlimited = false;
        const unlimitedQuota = 0;
        const status = totalCredits > 0 ? 'ready' : 'no_quota';

        return {
          ok: true,
          data: {
            loggedIn: true,
            status,
            userId,
            screenName,
            email,
            totalCredits,
            vipCredits,
            giftCredits,
            purchaseCredits,
            freeCredits,
            dailyCredits,
            rewardCredits,
            vipLevel,
            vipExpireAt,
            hasUnlimited,
            unlimitedResolution: '720p',
            unlimitedQuota
          }
        };
      }

      if (req.action === 'submitVideo') {
        await ensureEnglishAndWatermarkFree();
        const payload = req.payload || {};
        const rawModelKey = String(payload.model || 'seedance_26_flash').trim().toLowerCase().replace(/[\s_-]+/g, '');
        const is26Flash = (
          !rawModelKey
          || rawModelKey === 'seedance26flash'
          || rawModelKey === 'seedance2.6flash'
          || rawModelKey === '26flash'
          || rawModelKey === '2.6flash'
          || rawModelKey === 'dreaminaseedance26flash'
          || rawModelKey === 'dreaminaseedance2.6flash'
          || rawModelKey === 'dreaminaseedance46flash'
        );
        const modelReqKey = is26Flash ? 'dreamina_seedance_46_flash' : 'dreamina_seedance_40';
        const maxDurationSec = is26Flash ? 30 : 15;
        const wantAspect = String(payload.aspect || '9:16');
        const wantDuration = Math.max(4, Math.min(maxDurationSec, Math.round(Number(payload.duration || 5))));
        const rawRes = String(payload.resolution || '720p').toLowerCase();
        const wantResolution = is26Flash && rawRes !== '720p' && rawRes !== '1080p' ? '720p' : rawRes;
        const wantPrompt = String(payload.prompt || '').trim();
        const assets = Array.isArray(payload.assets) ? payload.assets : [];
        const hasInputVideo = (Array.isArray(payload.videos) && payload.videos.length > 0)
          || assets.some(a => a && (a.kind === 'video' || String(a.mime || a.type || '').startsWith('video/')));

        // 0. Wait for ByteDance acrawler/mssdk to hook XMLHttpRequest (auto-injects msToken + X-Bogus + X-Gnarly)
        const acReady = await waitForAcrawlerReady(10000);
        if (!acReady && typeof W.XMLHttpRequest === 'function') {
          return {
            ok: false,
            code: 'acrawler_not_ready',
            needsReload: true,
            retryable: true,
            rejected: true,
            error: 'Dreamina 安全签名组件 (acrawler/mssdk) 尚未就绪，自动刷新重载'
          };
        }

        // Pure JS helpers: UUID v4, CRC32, WebCrypto AWS4-HMAC-SHA256
        const uuid = () => {
          if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
            return crypto.randomUUID();
          }
          const hex = '0123456789abcdef';
          let s = '';
          for (let i = 0; i < 36; i++) {
            if (i === 8 || i === 13 || i === 18 || i === 23) s += '-';
            else if (i === 14) s += '4';
            else if (i === 19) s += hex[(Math.random() * 4 | 0) + 8];
            else s += hex[Math.random() * 16 | 0];
          }
          return s;
        };

        const crc32Hex = u8 => {
          let c = -1;
          for (let i = 0; i < u8.length; i++) {
            let v = (c ^ u8[i]) & 0xff;
            for (let k = 0; k < 8; k++) v = (v & 1) ? (0xedb88320 ^ (v >>> 1)) : (v >>> 1);
            c = (c >>> 8) ^ v;
          }
          return ((c ^ -1) >>> 0).toString(16).padStart(8, '0');
        };

        const enc = new TextEncoder();
        const sha256Hex = async data => {
          const buf = await crypto.subtle.digest('SHA-256', typeof data === 'string' ? enc.encode(data) : data);
          return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
        };
        const hmacSha256 = async (key, msg) => {
          const k = await crypto.subtle.importKey(
            'raw',
            typeof key === 'string' ? enc.encode(key) : key,
            { name: 'HMAC', hash: 'SHA-256' },
            false,
            ['sign']
          );
          return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
        };
        const hmacHex = async (key, msg) =>
          Array.from(await hmacSha256(key, msg)).map(b => b.toString(16).padStart(2, '0')).join('');

        const awsV4Headers = async ({ method, host, path = '/', queryObj = {}, region, service = 'imagex', accessKeyId, secretAccessKey, sessionToken = '', bodyStr = '' }) => {
          const nowDate = new Date();
          const amzDate = nowDate.toISOString().replace(/[:-]|\.\d{3}/g, '');
          const dateStamp = amzDate.slice(0, 8);
          const payloadHash = await sha256Hex(bodyStr || '');
          const canonicalQuery = Object.keys(queryObj).sort()
            .map(k => `${encodeURIComponent(k)}=${encodeURIComponent(queryObj[k])}`)
            .join('&');
          const hdrs = {
            host,
            'x-amz-date': amzDate
          };
          if (sessionToken) hdrs['x-amz-security-token'] = sessionToken;
          if (method === 'POST') hdrs['x-amz-content-sha256'] = payloadHash;
          const sortedKeys = Object.keys(hdrs).sort();
          const canonicalHeaders = sortedKeys.map(k => `${k}:${hdrs[k]}\n`).join('');
          const signedHeaders = sortedKeys.join(';');
          const canonicalRequest = [method, path, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join('\n');
          const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
          const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, await sha256Hex(canonicalRequest)].join('\n');
          const kDate = await hmacSha256('AWS4' + secretAccessKey, dateStamp);
          const kRegion = await hmacSha256(kDate, region);
          const kService = await hmacSha256(kRegion, service);
          const kSigning = await hmacSha256(kService, 'aws4_request');
          const signature = await hmacHex(kSigning, stringToSign);
          const out = {
            'X-Amz-Date': amzDate,
            Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
          };
          if (sessionToken) out['X-Amz-Security-Token'] = sessionToken;
          if (method === 'POST') out['X-Amz-Content-Sha256'] = payloadHash;
          return out;
        };

        const uploadImageViaApi = async (asset, idx) => {
          const bytes = decodeBase64(asset.dataBase64 || asset.bytesBase64 || asset.base64 || '');
          if (!bytes.length) throw Error(`参考图 ${idx + 1} 内容为空`);
          let lastUploadErr = '';
          for (let attempt = 1; attempt <= 3; attempt++) {
            try {
              const tokRes = await dreaminaFetch('/mweb/v1/get_upload_token', { method: 'POST', body: { scene: 2 } });
              if (tokRes.status === 401 || tokRes.status === 403) {
                throw Object.assign(Error('Dreamina 登录已失效'), { code: 'login_expired' });
              }
              const td = tokRes?.json?.data || {};
              const ak = String(td.access_key_id || '');
              const sk = String(td.secret_access_key || '');
              const st = String(td.session_token || '');
              const serviceId = String(td.service_id || td.space_name || '');
              const uploadDomain = String(td.upload_domain || 'imagex-sg.bytevcloudapi.com').replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
              const region = String(td.region || (/us/i.test(uploadDomain) ? 'us-east-1' : 'ap-singapore-1'));
              if (!ak || !sk || !serviceId) {
                throw Error(`获取上传凭证失败 (${tokRes?.json?.errmsg || tokRes?.status || 'empty'})`);
              }

              const randS = Math.random().toString(36).slice(2, 13);
              const applyQuery = {
                Action: 'ApplyImageUpload',
                FileSize: String(bytes.length),
                ServiceId: serviceId,
                Version: '2018-08-01',
                s: randS
              };
              const applyHdrs = await awsV4Headers({
                method: 'GET',
                host: uploadDomain,
                path: '/',
                queryObj: applyQuery,
                region,
                service: 'imagex',
                accessKeyId: ak,
                secretAccessKey: sk,
                sessionToken: st,
                bodyStr: ''
              });
              const applyQs = Object.keys(applyQuery).sort()
                .map(k => `${encodeURIComponent(k)}=${encodeURIComponent(applyQuery[k])}`)
                .join('&');
              const applyResp = await fetch(`https://${uploadDomain}/?${applyQs}`, {
                method: 'GET',
                headers: applyHdrs,
                credentials: 'omit'
              });
              const applyJson = await applyResp.json().catch(err => { globalThis.__bamSwallow?.('dreamina-web:imagex-apply-json', err); return {}; });
              const uploadAddr = applyJson?.Result?.UploadAddress
                || applyJson?.Result?.InnerUploadAddress?.UploadNodes?.[0]
                || {};
              const storeInfo = Array.isArray(uploadAddr.StoreInfos) ? uploadAddr.StoreInfos[0] : null;
              const uploadHost = (Array.isArray(uploadAddr.UploadHosts) ? uploadAddr.UploadHosts[0] : '') || uploadAddr.UploadHost || '';
              const sessionKey = String(uploadAddr.SessionKey || '');
              if (!storeInfo?.StoreUri || !storeInfo?.Auth || !uploadHost || !sessionKey) {
                throw Error(`ApplyImageUpload 失败 (${applyJson?.ResponseMetadata?.Error?.Message || applyResp.status})`);
              }

              const crc = crc32Hex(bytes);
              const putUrl = `https://${uploadHost}/upload/v1/${storeInfo.StoreUri}`;
              const putResp = await fetch(putUrl, {
                method: 'POST',
                headers: {
                  Authorization: storeInfo.Auth,
                  'Content-CRC32': crc,
                  'Content-Type': 'application/octet-stream'
                },
                body: new Blob([bytes], { type: 'application/octet-stream' }),
                credentials: 'omit'
              });
              const putJson = await putResp.json().catch(err => { globalThis.__bamSwallow?.('dreamina-web:imagex-put-json', err); return {}; });
              if (!putResp.ok || (putJson.code !== undefined && Number(putJson.code) !== 2000 && Number(putJson.code) !== 0)) {
                throw Error(`TOS 图片上传失败 (${putJson?.message || putResp.status})`);
              }

              const commitQuery = {
                Action: 'CommitImageUpload',
                ServiceId: serviceId,
                Version: '2018-08-01'
              };
              const commitBody = JSON.stringify({ SessionKey: sessionKey });
              const commitHdrs = await awsV4Headers({
                method: 'POST',
                host: uploadDomain,
                path: '/',
                queryObj: commitQuery,
                region,
                service: 'imagex',
                accessKeyId: ak,
                secretAccessKey: sk,
                sessionToken: st,
                bodyStr: commitBody
              });
              commitHdrs['Content-Type'] = 'application/json';
              const commitQs = Object.keys(commitQuery).sort()
                .map(k => `${encodeURIComponent(k)}=${encodeURIComponent(commitQuery[k])}`)
                .join('&');
              const commitResp = await fetch(`https://${uploadDomain}/?${commitQs}`, {
                method: 'POST',
                headers: commitHdrs,
                body: commitBody,
                credentials: 'omit'
              });
              const commitJson = await commitResp.json().catch(err => { globalThis.__bamSwallow?.('dreamina-web:imagex-commit-json', err); return {}; });
              const res0 = Array.isArray(commitJson?.Result?.Results) ? commitJson.Result.Results[0] : null;
              const plug0 = Array.isArray(commitJson?.Result?.PluginResult) ? commitJson.Result.PluginResult[0] : null;
              const uri = String(plug0?.ImageUri || res0?.Uri || storeInfo.StoreUri);
              const width = Number(plug0?.ImageWidth || asset.width || 0) || 1080;
              const height = Number(plug0?.ImageHeight || asset.height || 0) || 1920;
              return { uri, width, height, title: String(idx + 1) };
            } catch (upErr) {
              if (upErr?.code === 'login_expired') throw upErr;
              lastUploadErr = String((upErr && upErr.message) || upErr);
              if (attempt < 3) await sleep(800 * attempt);
            }
          }
          throw Error(`参考图 ${idx + 1} 上传失败（已重试 3 次）：${lastUploadErr}`);
        };

        try {
          // 1. Upload reference images via pure ImageX API (0..9 images, zero compression, zero DOM)
          const imageAssets = assets.filter(a => a && (!a.kind || a.kind === 'image' || String(a.mime || a.type || '').startsWith('image/')));
          const uploadedImages = [];
          for (let i = 0; i < imageAssets.length; i++) {
            const info = await uploadImageViaApi(imageAssets[i], i);
            uploadedImages.push(info);
          }

          if (uploadedImages.length > 0) {
            const uris = uploadedImages.map(x => x.uri);
            await dreaminaFetch('/mweb/v1/imagex/submit_audit_job', {
              method: 'POST',
              body: { uri_list: uris }
            }).catch(() => null);
            await dreaminaFetch('/mweb/v1/execute_generate_audit', {
              method: 'POST',
              body: {
                scene: 2,
                model_key: modelReqKey,
                material_list: uris.map(uri => ({ uri, material_type: 1 }))
              }
            }).catch(() => null);
          }

          // 2. Build exact /mweb/v1/aigc_draft/generate JSON payload (Credits-only, dynamic Seedance 2.6 Flash / 2.0 Fast)
          const submitId = uuid();
          const draftId = uuid();
          const mainCompId = uuid();
          const submitGroupId = uuid();
          const generateId = `gen-${uuid()}`;
          const benefitType = is26Flash
            ? (hasInputVideo
              ? `seedance_26_flash_${wantResolution}_output`
              : `seedance_26_flash_${wantResolution}_no_input_video`)
            : `seedance_20_fast_${wantResolution}_output`;
          const materialList = uploadedImages.map(img => ({
            type: '',
            id: uuid(),
            material_type: 'image',
            image_info: {
              type: 'image',
              id: uuid(),
              source_from: 'upload',
              platform_type: 1,
              name: '',
              image_uri: img.uri,
              width: img.width,
              height: img.height,
              format: '',
              title: img.title,
              uri: img.uri
            }
          }));
          const metaList = [
            ...uploadedImages.map((_, idx) => ({
              type: '',
              id: uuid(),
              meta_type: 'image',
              text: '',
              material_ref: { type: '', id: uuid(), material_idx: idx }
            })),
            {
              type: '',
              id: uuid(),
              meta_type: 'text',
              text: wantPrompt
            }
          ];
          const sceneOptions = JSON.stringify([{
            type: 'video',
            scene: 'BasicVideoGenerateButton',
            resolution: wantResolution,
            modelReqKey,
            videoDuration: wantDuration,
            batchNumber: 1,
            inputVideoDuration: 0,
            chargeInputVideoDuration: true,
            isLongVideo: false,
            hasInputVideo,
            hasReferenceImage: uploadedImages.length > 0,
            useSeedanceFast5sFreeTrial: false,
            reportParams: {
              enterSource: 'generate',
              vipSource: 'generate',
              extraVipFunctionKey: `${modelReqKey}-${wantResolution}`,
              useVipFunctionDetailsReporterHoc: true,
              cashierBusinessExtra: {}
            },
            materialTypes: uploadedImages.map(() => 1),
            enableUnlimited: false
          }]);
          const metricsExtra = JSON.stringify({
            isDefaultSeed: 1,
            originSubmitId: submitId,
            isRegenerate: false,
            enterFrom: 'click',
            position: 'page_bottom_box',
            enterScenario: 'create',
            hasTrimmedMaterial: 0,
            hasCroppedMaterial: 0,
            promptType: 'original_prompt',
            functionMode: 'omni_reference',
            generatorFeature: 'omniReference',
            sceneOptions,
            batchNumber: 1,
            submitGroupId,
            hasRejectedAudit: 0,
            isToolUse: 0
          });
          const draftContent = JSON.stringify({
            type: 'draft',
            id: draftId,
            min_version: '3.3.9',
            min_features: ['AIGC_Video_UnifiedEdit'],
            is_from_tsn: true,
            version: '3.3.40',
            main_component_id: mainCompId,
            component_list: [{
              type: 'video_base_component',
              id: mainCompId,
              min_version: '1.0.0',
              aigc_mode: 'workbench',
              metadata: {
                type: '',
                id: uuid(),
                created_platform: 3,
                created_platform_version: '',
                created_time_in_ms: String(Date.now()),
                created_did: ''
              },
              generate_type: 'gen_video',
              abilities: {
                type: '',
                id: uuid(),
                gen_video: {
                  type: '',
                  id: uuid(),
                  text_to_video_params: {
                    type: '',
                    id: uuid(),
                    video_gen_inputs: [{
                      type: '',
                      id: uuid(),
                      min_version: '3.3.9',
                      prompt: uploadedImages.length > 0 ? '' : wantPrompt,
                      video_mode: 2,
                      fps: 24,
                      duration_ms: wantDuration * 1000,
                      resolution: wantResolution,
                      idip_meta_list: [],
                      unified_edit_input: {
                        type: '',
                        id: uuid(),
                        material_list: materialList,
                        meta_list: metaList
                      }
                    }],
                    video_aspect_ratio: wantAspect,
                    seed: Math.floor(Math.random() * 2147483647),
                    model_req_key: modelReqKey,
                    priority: 0
                  },
                  video_task_extra: metricsExtra
                }
              },
              process_type: 1
            }]
          });
          const commerceInfo = {
            amount: wantDuration,
            benefit_type: benefitType,
            resource_id: 'generate_video',
            resource_id_type: 'str',
            resource_sub_type: 'aigc'
          };
          const genBody = {
            extend: {
              root_model: modelReqKey,
              m_video_commerce_info: commerceInfo,
              m_video_commerce_info_list: [commerceInfo]
            },
            submit_id: submitId,
            metrics_extra: metricsExtra,
            draft_content: draftContent,
            enable_unlimited: false,
            is_regenerate: false,
            http_common_info: { aid: 513641 }
          };
          // Pass raw JSON string so URLSearchParams encodes it once (no double encoding!)
          const babiParamRaw = JSON.stringify({
            feature_entrance: 'create',
            feature_entrance_detail: 'create-text_to_video',
            feature_key: 'text_to_video',
            scenario: 'image_video_generation',
            edit_type: 'tool',
            tool_id: 'tool_video',
            sub_tool_id: 'tool_video',
            tab_name: 'tool',
            enter_from: 'tool',
            template_id: '',
            scene_lv1: 'tool',
            scene_lv2: 'tool_video',
            extra_param: { model_id: modelReqKey, generate_type: uploadedImages.length > 0 ? 'i2v' : 't2v' }
          });

          // 3. Submit through Page-World XMLHttpRequest hooked by byted_acrawler/_mssdk (injects msToken + X-Bogus + X-Gnarly)
          const genRes = await dreaminaXhr('/mweb/v1/aigc_draft/generate', {
            method: 'POST',
            query: {
              device_platform: 'web',
              os: 'windows',
              web_component_open_flag: '1',
              generate_id: generateId,
              babi_param: babiParamRaw,
              commerce_with_input_video: '1'
            },
            body: genBody,
            timeoutMs: 45000
          });

          if (!genRes || (!genRes.json && genRes.status === 0)) {
            return {
              ok: false,
              code: 'network_error',
              rejected: true,
              retryable: true,
              error: `Dreamina 生成接口网络异常 (${genRes?.text || 'empty'})`
            };
          }

          const j = genRes.json || {};
          if (genRes.status === 401 || Number(j.ret) === 401 || /login|unauth/i.test(String(j.errmsg || ''))) {
            return { ok: false, code: 'login_expired', rejected: true, error: j.errmsg || 'Dreamina 登录已失效' };
          }
          if (j.ret !== undefined && String(j.ret) !== '0') {
            const retCode = String(j.ret);
            const msg = String(j.errmsg || j.message || `Dreamina 提交失败 (${retCode})`);
            const isShark = retCode === '1019' || retCode === '4013' || /shark\s*not\s*pass|risk_control|anti.?bot|verify/i.test(msg);
            if (isShark) {
              return { ok: false, code: 'shark_blocked', needsReload: true, retryable: true, rejected: true, error: `${msg} (ret=${retCode})` };
            }
            const isConcurrencyBusy = /at a time|up to \d+ generation|concurrent|too many|busy|queue full|并发|同时/i.test(msg);
            if (isConcurrencyBusy) {
              return { ok: false, code: 'concurrency_busy', rejected: true, error: msg };
            }
            const isNoCredits = /credit|quota|balance|insufficient|积分不足|余额不足/i.test(msg);
            if (isNoCredits) {
              return { ok: false, code: 'no_credits', rejected: true, error: msg };
            }
            const isPolicy = /audit|nsfw|violat|safety|sensitive|illegal|content.?block|违规|审核不通过/i.test(msg);
            if (isPolicy) {
              return { ok: false, code: 'policy_violation', rejected: true, error: msg };
            }
            return { ok: false, code: 'upstream_failed', rejected: true, error: `${msg} (ret=${retCode})` };
          }

          const d = j.data || j;
          const aigc = d.aigc_data || d;
          const retSubmitId = String(aigc.submit_id || d.submit_id || submitId);
          const historyRecordId = String(aigc.history_record_id || aigc.history_id || d.history_record_id || '');
          const remoteTaskId = String(aigc.task_id || d.task_id || retSubmitId || historyRecordId);
          if (!retSubmitId && !historyRecordId) {
            return { ok: false, code: 'upstream_failed', ambiguous: true, error: `Dreamina 未返回 submitId (HTTP ${genRes.status || 0})` };
          }
          return {
            ok: true,
            data: {
              submitId: retSubmitId,
              historyRecordId,
              remoteTaskId,
              reqMaterials: uploadedImages.length,
              uploadedUris: uploadedImages.map(x => x.uri)
            },
            submitId: retSubmitId,
            historyRecordId,
            remoteTaskId
          };
        } catch (err) {
          if (err?.code === 'login_expired') {
            return { ok: false, code: 'login_expired', rejected: true, error: String(err.message || 'Dreamina 登录已失效') };
          }
          return {
            ok: false,
            code: 'upstream_failed',
            rejected: true,
            error: String((err && err.message) || err || 'Dreamina 提交失败')
          };
        }
      }
      if (req.action === 'pollVideo') {
        const submitId = String(req.submitId || '');
        const historyRecordId = String(req.historyRecordId || '');
        const body = {
          image_info: { width: 2048, height: 2048, format: 'webp', image_scene_list: [] }
        };
        if (historyRecordId) body.history_ids = [historyRecordId];
        if (submitId) body.submit_ids = [submitId];
        const r = await dreaminaFetch('/mweb/v1/get_history_by_ids', { method: 'POST', body });
        if (r.status === 401 || r.status === 403) {
          return { ok: false, code: 'login_expired', error: 'Dreamina 登录已失效' };
        }
        if (!r.ok || !r.json) {
          return { ok: false, code: 'network_error', error: `Dreamina 轮询失败 (HTTP ${r.status})` };
        }
        const d = r.json.data || {};
        const rec = (historyRecordId && d[historyRecordId])
          || (submitId && d[submitId])
          || (Array.isArray(d.history_list) ? d.history_list[0] : null)
          || Object.values(d).find(v => v && typeof v === 'object' && ('status' in v || 'item_list' in v))
          || {};

        const rawStatus = rec.status;
        const items = Array.isArray(rec.item_list) ? rec.item_list : [];
        const item = items[0] || {};
        const vidObj = item.video || {};
        const videoUrl = String(
          vidObj.transcoded_video?.origin?.video_url
          || vidObj.download_info?.url
          || vidObj.origin_video?.video_url
          || vidObj.play_info?.main_url
          || vidObj.video_url
          || item.video_url
          || ''
        );
        const coverUrl = String(
          vidObj.cover_url
          || item.image?.large_images?.[0]?.image_url
          || item.cover_url
          || ''
        );
        const itemId = String(item.item_id || item.id || item.common_attr?.id || '');

        let state = 'running';
        const itemUrl = videoUrl || (deepFindVideoUrls(item)[0]?.url || deepFindVideoUrls(rec)[0]?.url || '');
        if (rawStatus === 50 || rawStatus === 102 || item.status === 102 || /^(completed|complete|success|succeed|done)$/i.test(String(rawStatus || '')) || itemUrl) {
          state = 'completed';
        } else if (rawStatus === 30 || rawStatus === 40 || /^(failed|fail|error|canceled|cancelled)$/i.test(String(rawStatus || ''))) {
          state = 'failed';
        }
        const failMsg = state === 'failed'
          ? String(rec.fail_msg || rec.errmsg || item.fail_reason || 'Dreamina 视频生成失败')
          : '';
        const rawProg = Number(
          rec.progress ?? rec.finish_rate ?? rec.task_progress ?? rec.process_rate
          ?? item.progress ?? item.finish_rate ?? rec.queue_info?.progress ?? 0
        ) || 0;
        const normProg = rawProg > 0 && rawProg <= 1 ? Math.round(rawProg * 100) : Math.round(rawProg);
        const progress = state === 'completed' ? 100 : Math.max(0, Math.min(99, normProg));

        const qPos = Number(rec.queue_info?.queue_position ?? rec.queue_info?.position ?? 0) || 0;
        let stageHint = '';
        if (state === 'running') {
          if (qPos > 0) {
            stageHint = `云端排队中（前有 ${qPos} 位）…`;
          } else if (progress > 0) {
            stageHint = `生成中 ${progress}%…`;
          } else {
            stageHint = '生成中…';
          }
        }
        return {
          ok: true,
          state,
          status: state,
          progress,
          itemId,
          videoUrl: itemUrl,
          coverUrl,
          stageHint,
          error: failMsg,
          data: { state, progress, itemId, videoUrl: itemUrl, coverUrl, stageHint, error: failMsg }
        };
      }

      if (req.action === 'getDownloadUrl') {
        let itemId = String(req.itemId || '');
        const historyRecordId = String(req.historyRecordId || '');
        const fallbackUrl = String(req.fallbackUrl || '');
        let resolvedFallback = fallbackUrl;

        if (!itemId && historyRecordId) {
          const hr = await dreaminaFetch('/mweb/v1/get_history_by_ids', {
            method: 'POST',
            body: {
              history_ids: [historyRecordId],
              image_info: { width: 2048, height: 2048, format: 'webp', image_scene_list: [] }
            }
          }).catch(() => null);
          const hd = hr?.json?.data || {};
          const rec = hd[historyRecordId] || (Array.isArray(hd.history_list) ? hd.history_list[0] : null) || {};
          const it = Array.isArray(rec.item_list) ? rec.item_list[0] : null;
          if (it) {
            itemId = String(it.item_id || it.id || it.common_attr?.id || '');
            if (!resolvedFallback) {
              resolvedFallback = String(it.video?.transcoded_video?.origin?.video_url || it.video?.play_info?.main_url || '');
            }
          }
        }

        const lr = await dreaminaFetch('/mweb/v1/get_local_item_list', {
          method: 'POST',
          body: {
            item_id_list: itemId ? [itemId] : [],
            history_record_id: historyRecordId,
            is_for_video_download: true,
            pack_item_opt: { scene: 1, need_data_integrity: true }
          }
        }).catch(() => null);

        const ld = lr?.json?.data || {};
        const list = Array.isArray(ld.item_list) ? ld.item_list
          : (Array.isArray(ld.list) ? ld.list
            : (Array.isArray(ld) ? ld : []));
        const found = list.find(x => !itemId || String(x?.item_id || x?.id || x?.common_attr?.id || '') === itemId) || list[0] || {};
        const v = found.video || {};
        const rawCandidates = [
          v.download_info?.url,
          v.transcoded_video?.origin?.video_url,
          v.origin_video?.video_url,
          v.play_info?.main_url,
          v.video_url,
          found.download_url,
          found.url,
          ...deepFindVideoUrls(found).map(x => x.url),
          resolvedFallback
        ];
        const urls = [];
        for (const cand of rawCandidates) {
          const s = typeof cand === 'string' ? cand.trim() : '';
          if (s && /^https?:\/\//i.test(s) && !urls.includes(s)) {
            urls.push(s);
          }
        }
        const cleanUrl = urls[0] || '';
        return { ok: true, data: { url: cleanUrl, urls } };
      }

      if (req.action === 'fetchVideoBytes' || req.action === 'fetchVideoBase64') {
        const targetUrl = String(req.url || '').trim();
        if (!/^https?:\/\//i.test(targetUrl)) {
          return { ok: false, code: 'invalid_url', error: '无效的视频下载地址' };
        }
        const timeoutMs = Math.max(5000, Math.min(180000, Number(req.timeoutMs) || 90000));
        let signal;
        let timerId = null;
        if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
          signal = AbortSignal.timeout(timeoutMs);
        } else if (typeof AbortController === 'function') {
          const ac = new AbortController();
          signal = ac.signal;
          timerId = setTimeout(() => ac.abort(), timeoutMs);
        }
        try {
          const fetchOpts = { credentials: 'omit' };
          if (signal) fetchOpts.signal = signal;
          const res = await fetch(targetUrl, fetchOpts);
          if (!res || !res.ok) {
            return { ok: false, code: 'http_error', status: res?.status || 0, error: `容器页拉取视频失败 (HTTP ${res?.status || 0})` };
          }
          const ab = await res.arrayBuffer();
          const u8 = new Uint8Array(ab);
          const CHUNK = 0x8000;
          const parts = [];
          for (let i = 0; i < u8.length; i += CHUNK) {
            parts.push(String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK)));
          }
          const base64 = btoa(parts.join(''));
          const contentType = String(res.headers?.get?.('content-type') || 'video/mp4');
          return {
            ok: true,
            data: { base64, contentType, sizeBytes: u8.byteLength }
          };
        } catch (fetchErr) {
          return {
            ok: false,
            code: 'network_error',
            error: String((fetchErr && fetchErr.message) || fetchErr || '容器页 fetch 视频异常')
          };
        } finally {
          if (timerId) clearTimeout(timerId);
        }
      }

      if (req.action === 'cancelVideo') {
        const cr = await dreaminaFetch('/mweb/v1/aigc_draft/cancel_generate', {
          method: 'POST',
          body: {
            submit_id: String(req.submitId || ''),
            history_record_id: String(req.historyRecordId || ''),
            task_id: String(req.remoteTaskId || '')
          }
        }).catch(() => null);
        const ret = cr?.json?.ret;
        if (cr && cr.ok && (ret === undefined || String(ret) === '0')) {
          return { ok: true, data: { cancelled: true } };
        }
        return { ok: true, data: { cancelled: false, status: cr?.status || 0 } };
      }

      return { ok: false, error: `未知的 Dreamina 网页操作：${req.action}` };
    } catch (err) {
      return {
        ok: false,
        code: 'network_error',
        error: String((err && err.message) || err || 'Dreamina 页面执行异常')
      };
    }
  }

  // ---- Hardened Hidden bamWorker Tab Transport ----
  const busyTabCheckers = new Set();
  const busyAccountCheckers = new Set();
  root.BAMDreaminaBusyTab = id => {
    for (const fn of busyTabCheckers) {
      if (fn(id)) return true;
    }
    return false;
  };
  root.BAMDreaminaBusyAccounts = () => {
    const out = new Set();
    for (const fn of busyAccountCheckers) {
      try {
        for (const acc of (fn() || [])) out.add(acc);
      } catch (_) {}
    }
    return out;
  };

  function createDreaminaWeb(api, { log, reloadDelayMs = 1500 } = {}) {
    const logger = typeof log === 'function' ? log : (() => {});
    const WEB_URL = root.BAMDreaminaMeta?.WEB_URL || DEFAULT_WEB_URL;
    const opening = new Map();
    const workerTabIds = new Set();
    const openingTabIds = new Set();
    const inUseCounts = new Map();
    const busyAccountCounts = new Map();
    const isTabBusy = id => openingTabIds.has(id) || (inUseCounts.get(id) || 0) > 0;
    const markAccountBusy = accId => {
      if (!accId) return () => {};
      busyAccountCounts.set(accId, (busyAccountCounts.get(accId) || 0) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const left = (busyAccountCounts.get(accId) || 1) - 1;
        if (left <= 0) busyAccountCounts.delete(accId);
        else busyAccountCounts.set(accId, left);
      };
    };
    busyTabCheckers.add(isTabBusy);
    busyAccountCheckers.add(() => busyAccountCounts.keys());

    if (api?.tabs?.onRemoved?.addListener) {
      api.tabs.onRemoved.addListener(id => {
        workerTabIds.delete(id);
        openingTabIds.delete(id);
        inUseCounts.delete(id);
      });
    }
    if (api?.tabs?.onActivated?.addListener) {
      api.tabs.onActivated.addListener(({ tabId }) => {
        if (!isTabBusy(tabId)) workerTabIds.delete(tabId);
      });
    }

    let dreaminaBridgeSecret = '';
    async function setDreaminaTabActive(tabId, active, ttlMs = 180000) {
      if (tabId == null) return false;
      try {
        if (root.BAMFlowLogin?.setTabActiveState) {
          return !!(await root.BAMFlowLogin.setTabActiveState(api, tabId, active, ttlMs).catch(() => false));
        }
        const aiBase = root.BAM_AI_ORIGIN || root.BAMBuildChannel?.aiBase || 'http://127.0.0.1:19774';
        const extOrig = api?.runtime?.getURL ? String(api.runtime.getURL('')).replace(/\/+$/, '') : '';
        if (typeof fetch !== 'function' || !extOrig) return false;
        if (!dreaminaBridgeSecret) {
          const br = await fetch(`${aiBase}/internal/bootstrap?ext=${encodeURIComponent(extOrig)}`, {
            method: 'GET',
            headers: { 'X-BAM-Ext': '1' }
          }).catch(() => null);
          const bj = br ? await br.json().catch(() => null) : null;
          if (bj?.ok && bj.bridgeSecret) dreaminaBridgeSecret = bj.bridgeSecret;
        }
        const headers = { 'Content-Type': 'application/json', 'X-BAM-Ext': '1' };
        if (dreaminaBridgeSecret) headers['X-BAM-Bridge'] = dreaminaBridgeSecret;
        const r = await fetch(`${aiBase}/internal/tab-active-state?ext=${encodeURIComponent(extOrig)}`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ tabId, active: !!active, ...(active && ttlMs > 0 ? { ttlMs } : {}) })
        }).catch(() => null);
        return !!r?.ok;
      } catch (_) {
        return false;
      }
    }

    async function withDreaminaTabActiveGuard(tabId, fn) {
      if (tabId == null) return await fn();
      const g = root.BAMTabActiveGuard;
      if (g && typeof g.withTabActiveGuard === 'function') {
        return await g.withTabActiveGuard(tabId, fn, { api, ttlMs: 180000, renewMs: 60000 });
      }
      if (root.BAMFlowLogin?.withTabActiveGuard) {
        return await root.BAMFlowLogin.withTabActiveGuard(api, tabId, fn);
      }
      let held = false;
      let renewTimer = null;
      try {
        held = await setDreaminaTabActive(tabId, true, 180000);
        if (held) {
          renewTimer = setInterval(() => {
            setDreaminaTabActive(tabId, true, 180000).catch(() => {});
          }, 60000);
          renewTimer?.unref?.();
        }
        return await fn();
      } finally {
        if (renewTimer) { clearInterval(renewTimer); renewTimer = null; }
        if (held) {
          held = false;
          await setDreaminaTabActive(tabId, false, 0).catch(() => {});
        }
      }
    }

    async function isWorkerTab(t) {
      if (!t || t.id == null) return false;
      if (workerTabIds.has(t.id)) return true;
      const v = await api?.sessions?.getTabValue?.(t.id, 'bamWorker').catch(() => null);
      if (v) {
        if (isDreaminaUrl(t.url)) workerTabIds.add(t.id);
        return true;
      }
      return false;
    }

    async function safeRemoveWorkerTab(id, { force = false } = {}) {
      if (id == null || !api?.tabs?.remove) return false;
      if (!force && (isTabBusy(id) || isOtherPlatformBusyTab(id))) return false;
      const cur = api.tabs.get ? await api.tabs.get(id).catch(() => null) : { id, active: false, pinned: false };
      if (!cur) {
        workerTabIds.delete(id);
        return false;
      }
      if (cur.active || cur.pinned) return false;
      workerTabIds.delete(id);
      await api.tabs.remove(id).catch(() => {});
      return true;
    }

    async function isDreaminaDomReady(tabId) {
      if (!api?.tabs?.executeScript) return true;
      const out = await api.tabs.executeScript(tabId, {
        code: 'Boolean(typeof window !== "undefined" && typeof fetch === "function" && (!document || document.readyState === "interactive" || document.readyState === "complete"))',
        frameId: 0,
        runAt: 'document_start'
      }).catch(() => [false]);
      return Boolean(Array.isArray(out) ? out[0] : out);
    }

    async function tab(accountId, opts = {}) {
      const forceReload = typeof opts === 'boolean' ? opts : !!opts.forceReload;
      const skipIds = (opts && opts.skipIds) || null;
      if (!accountId) throw Error('缺少 Dreamina 账号容器 ID (cookieStoreId)');
      if (!api?.tabs?.query || !api?.tabs?.create || !api?.tabs?.executeScript) {
        throw Error('浏览器标签页权限不可用');
      }

      const tabs = await api.tabs.query({ cookieStoreId: accountId }).catch(() => []);
      const usable = tabs.filter(t =>
        t &&
        isDreaminaUrl(t.url) &&
        !isNetErrorTab(t) &&
        !t.discarded &&
        (!skipIds || !skipIds.has(t.id)) &&
        (t.status == null || t.status === 'complete')
      );
      const old = usable.find(t => workerTabIds.has(t.id)) || usable.find(t => t.hidden) || usable[0];
      if (old && !forceReload) return old;

      if (opening.has(accountId)) return opening.get(accountId);
      const job = (async () => {
        let t = null;
        for (const cand of tabs) {
          if (!cand || cand.pinned || cand.active || isTabBusy(cand.id) || isOtherPlatformBusyTab(cand.id)) continue;
          if (skipIds && skipIds.has(cand.id)) continue;
          if (!isDreaminaUrl(cand.url) && !workerTabIds.has(cand.id)) continue;
          if (await isWorkerTab(cand)) { t = cand; break; }
        }
        if (t && api.tabs.update) {
          openingTabIds.add(t.id);
          workerTabIds.add(t.id);
          await api.tabs.update(t.id, { url: WEB_URL }).catch(() => { t = null; });
        } else {
          t = null;
        }
        if (!t) {
          t = await api.tabs.create({ url: WEB_URL, cookieStoreId: accountId, active: false });
          if (!t || t.id == null) throw Error('无法创建 Dreamina 后台标签页');
          openingTabIds.add(t.id);
          workerTabIds.add(t.id);
        }
        if (api.sessions?.setTabValue) await api.sessions.setTabValue(t.id, 'bamWorker', '1').catch(() => {});
        if (api.tabs.hide) await api.tabs.hide([t.id]).catch(() => {});
        Promise.resolve(api.tabs.update?.(t.id, { autoDiscardable: false })).catch(() => {});

        try {
          return await withDreaminaTabActiveGuard(t.id, async () => {
          if (typeof api.tabs.get !== 'function') {
            if (isNetErrorTab(t)) {
              throw Object.assign(Error('无法连接 Dreamina 服务器（页面加载出错，请检查网络或代理）'), { code: 'network_error', rejected: true });
            }
            return t;
          }
          let sawNetError = 0;
          for (let n = 0; n < 45; n++) {
            const current = await api.tabs.get(t.id).catch(() => null);
            if (!current) {
              throw Object.assign(Error('Invalid tab ID: Dreamina 后台标签页在加载期间被关闭'), { code: 'network_error', rejected: true });
            }
            if ((current.status == null || current.status === 'complete') && isNetErrorTab(current)) {
              sawNetError++;
              if (sawNetError >= 2) {
                throw Object.assign(Error('无法连接 Dreamina 服务器（页面加载出错，请检查网络或代理）'), { code: 'network_error', rejected: true });
              }
            } else if (!current.discarded && isDreaminaUrl(current.url)) {
              if (current.status == null || current.status === 'complete') return current;
              if (n >= 2 && await isDreaminaDomReady(current.id)) return current;
            }
            await new Promise(r => {
              const pollTm = setTimeout(r, 1000);
              if (pollTm && typeof pollTm.ref === 'function') pollTm.ref();
            });
          }
          throw Object.assign(Error('Dreamina 页面加载超时，请检查该容器网络或代理'), { code: 'network_error', rejected: true });
          });
        } catch (err) {
          openingTabIds.delete(t.id);
          await safeRemoveWorkerTab(t.id, { force: true });
          throw err;
        } finally {
          if (t?.id != null) openingTabIds.delete(t.id);
        }
      })().finally(() => opening.delete(accountId));
      opening.set(accountId, job);
      return job;
    }

    const hostPermErr = e => /missing host permission|host permission for the tab|about:neterror|error page|invalid tab id|no tab with id|tab .*(closed|not found)|could not establish connection|message manager disconnected/i.test(String((e && e.message) || e));
    const timeoutErr = e => /响应超时|timed out|timeout/i.test(String((e && e.message) || e));

    async function execInTab(accountId, reqPayload, timeoutMs = 45000) {
      const skipIds = new Set();
      let t = null;
      for (let round = 0; ; round++) {
        t = await tab(accountId, { forceReload: round > 0, skipIds });
        inUseCounts.set(t.id, (inUseCounts.get(t.id) || 0) + 1);
        let tm = null;
        try {
          const code = `(${pageRunner.toString()})(${JSON.stringify(reqPayload)})`;
          const rawOut = await withDreaminaTabActiveGuard(t.id, () => Promise.race([
            api.tabs.executeScript(t.id, { code, frameId: 0, runAt: 'document_end' }),
            new Promise((_, rej) => {
              tm = setTimeout(() => rej(Error(`Dreamina 页面脚本响应超时 (${Math.round(timeoutMs / 1000)}s)`)), timeoutMs);
              tm?.unref?.();
            })
          ]));
          const res = Array.isArray(rawOut) ? rawOut[0] : rawOut;
          if (!res || typeof res !== 'object') {
            throw Error('Dreamina 页面脚本未返回有效结果');
          }
          return res;
        } catch (e) {
          logger('warn', `Dreamina ${reqPayload?.action || 'exec'} 执行异常：${String((e && e.message) || e).slice(0, 180)}`, { account: accountId });
          if (hostPermErr(e) || timeoutErr(e)) {
            if (t?.id != null) {
              skipIds.add(t.id);
              const left = Math.max(0, (inUseCounts.get(t.id) || 1) - 1);
              if (left <= 0) inUseCounts.delete(t.id);
              else inUseCounts.set(t.id, left);
              if (await isWorkerTab(t)) await safeRemoveWorkerTab(t.id);
            }
            if (hostPermErr(e) && round < 1 && reqPayload?.action !== 'submitVideo') {
              await new Promise(r => {
                const rtm = setTimeout(r, 800);
                if (rtm && typeof rtm.ref === 'function') rtm.ref();
              });
              continue;
            }
          }
          throw e;
        } finally {
          if (tm) clearTimeout(tm);
          if (t?.id != null && inUseCounts.has(t.id)) {
            const left = (inUseCounts.get(t.id) || 1) - 1;
            if (left <= 0) inUseCounts.delete(t.id);
            else inUseCounts.set(t.id, left);
          }
        }
      }
    }

    async function checkAccount(accountId) {
      const res = await execInTab(accountId, { action: 'checkAccount' }, 30000);
      if (!res.ok) {
        const err = Error(res.error || '查询 Dreamina 账号状态失败');
        if (res.code) err.code = res.code;
        throw err;
      }
      return { ok: true, ...res.data, data: res.data };
    }

    const lastSubmitAtByAcct = new Map();
    async function staggerAccountSubmit(accountId, minGapMs = 350) {
      const prev = lastSubmitAtByAcct.get(accountId) || 0;
      const waitMs = prev + minGapMs - Date.now();
      const scheduled = Math.max(Date.now(), prev + minGapMs);
      lastSubmitAtByAcct.set(accountId, scheduled);
      if (waitMs > 0) {
        await new Promise(r => {
          const t = setTimeout(r, waitMs);
          t?.unref?.();
        });
      }
    }

    async function submitVideo(accountId, payload = {}) {
      const releaseAcct = markAccountBusy(accountId);
      let wrAudit = null;
      let sawSignedUrl = false;
      try {
        await staggerAccountSubmit(accountId, 350);
        if (api?.webRequest?.onBeforeRequest?.addListener) {
          wrAudit = details => {
            const u = String(details?.url || '');
            if (/\/mweb\/v\d+\/aigc_draft\/generate/i.test(u)) {
              if (u.includes('X-Bogus=') || u.includes('a_bogus=') || u.includes('X-Gnarly=')) {
                sawSignedUrl = true;
              }
            }
          };
          api.webRequest.onBeforeRequest.addListener(
            wrAudit,
            { urls: ['https://*.capcut.com/*', 'https://*.capcutapi.com/*'], types: ['xmlhttprequest', 'fetch'] }
          );
        }

        let res = await execInTab(accountId, { action: 'submitVideo', payload }, 110000);
        if (!res.ok && res.needsReload && res.rejected !== false) {
          logger('warn', `Dreamina 提交触发风控/签名未就绪 (${res.code || ''})，自动刷新容器标签页重载 acrawler 重试一次`, { account: accountId });
          await tab(accountId, { forceReload: true }).catch(() => null);
          if (reloadDelayMs > 0) {
            await new Promise(r => {
              const t = setTimeout(r, reloadDelayMs);
              t?.unref?.();
            });
          }
          res = await execInTab(accountId, { action: 'submitVideo', payload }, 110000);
        }
        if (!res.ok) {
          return {
            ok: false,
            code: res.code || 'upstream_failed',
            rejected: res.rejected !== false,
            ambiguous: !!res.ambiguous,
            error: res.error || 'Dreamina 视频提交失败'
          };
        }
        const sid = String(res.data?.submitId || res.submitId || '');
        const hid = String(res.data?.historyRecordId || res.historyRecordId || '');
        const rid = String(res.data?.remoteTaskId || res.remoteTaskId || sid || hid);
        const refs = Number(res.data?.reqMaterials ?? 0);
        logger('info', `Dreamina API 直调提交成功 (submitId=${sid.slice(0, 12)}, refs=${refs}, signed=${sawSignedUrl})`, { account: accountId });
        return {
          ok: true,
          data: res.data || { submitId: sid, historyRecordId: hid, remoteTaskId: rid, reqMaterials: refs },
          submitId: sid,
          historyRecordId: hid,
          remoteTaskId: rid
        };
      } finally {
        if (wrAudit && api?.webRequest?.onBeforeRequest?.removeListener) {
          try { api.webRequest.onBeforeRequest.removeListener(wrAudit); } catch (_) {}
        }
        releaseAcct();
      }
    }
    async function pollVideo(accountId, { submitId, historyRecordId } = {}) {
      const res = await execInTab(accountId, { action: 'pollVideo', submitId, historyRecordId }, 45000);
      if (!res.ok) {
        const err = Error(res.error || 'Dreamina 轮询任务失败');
        if (res.code) err.code = res.code;
        throw err;
      }
      return {
        ok: true,
        state: res.state || res.data?.state || 'running',
        status: res.state || res.data?.state || 'running',
        progress: res.progress ?? res.data?.progress ?? 0,
        stageHint: res.stageHint || res.data?.stageHint || '',
        itemId: res.itemId || res.data?.itemId || '',
        videoUrl: res.videoUrl || res.data?.videoUrl || '',
        coverUrl: res.coverUrl || res.data?.coverUrl || '',
        error: res.error || res.data?.error || '',
        data: res.data
      };
    }

    async function getDownloadCandidates(accountId, { itemId, historyRecordId, fallbackUrl } = {}) {
      const fb = String(fallbackUrl || '').trim();
      const res = await execInTab(accountId, {
        action: 'getDownloadUrl',
        itemId,
        historyRecordId,
        fallbackUrl: fb
      }, 30000);
      if (!res.ok) {
        return { url: fb, urls: fb ? [fb] : [] };
      }
      const list = Array.isArray(res.data?.urls) ? res.data.urls : [];
      const urls = [];
      for (const u of [...list, res.data?.url, fb]) {
        const s = typeof u === 'string' ? u.trim() : '';
        if (s && /^https?:\/\//i.test(s) && !urls.includes(s)) urls.push(s);
      }
      return { url: urls[0] || '', urls };
    }

    async function getDownloadUrl(accountId, opts = {}) {
      const cands = await getDownloadCandidates(accountId, opts);
      return cands.url;
    }

    async function fetchVideoBytes(accountId, url, { timeoutMs = 90000 } = {}) {
      const targetUrl = String(url || '').trim();
      if (!targetUrl) throw Error('缺少视频下载地址');
      const res = await execInTab(accountId, {
        action: 'fetchVideoBytes',
        url: targetUrl,
        timeoutMs
      }, timeoutMs + 15000);
      if (!res.ok || !res.data?.base64) {
        throw Error(res?.error || '容器页拉取视频字节失败');
      }
      const bin = atob(String(res.data.base64).replace(/\s+/g, ''));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const boxInfo = parseMp4Boxes(bytes);
      if (!boxInfo.valid) {
        throw Error(`容器页拉取视频校验失败：${boxInfo.reason || 'MP4 结构不完整'}`);
      }
      return {
        ok: true,
        bytes,
        base64: res.data.base64,
        contentType: res.data.contentType || 'video/mp4',
        sizeBytes: bytes.byteLength,
        boxInfo
      };
    }

    async function fetchVideoBase64(accountId, url, opts = {}) {
      return fetchVideoBytes(accountId, url, opts);
    }

    async function cancelVideo(accountId, { submitId, historyRecordId, remoteTaskId } = {}) {
      const res = await execInTab(accountId, {
        action: 'cancelVideo',
        submitId,
        historyRecordId,
        remoteTaskId
      }, 25000);
      return { ok: Boolean(res?.ok), data: res?.data || null };
    }

    async function openTab(accountId) {
      if (!accountId) throw Error('缺少 Dreamina 账号容器 ID');
      if (!api?.tabs?.query || !api?.tabs?.create) throw Error('浏览器标签页权限不可用');
      const tabs = await api.tabs.query({ cookieStoreId: accountId }).catch(() => []);
      const visibleUserTab = tabs.find(t => t && !t.hidden && isDreaminaUrl(t.url) && !isNetErrorTab(t));
      if (visibleUserTab) {
        if (api.tabs.update) await api.tabs.update(visibleUserTab.id, { active: true }).catch(() => {});
        if (visibleUserTab.windowId != null && api.windows?.update) {
          await api.windows.update(visibleUserTab.windowId, { focused: true }).catch(() => {});
        }
        return visibleUserTab;
      }
      const created = await api.tabs.create({ url: WEB_URL, cookieStoreId: accountId, active: true });
      if (created?.windowId != null && api.windows?.update) {
        await api.windows.update(created.windowId, { focused: true }).catch(() => {});
      }
      return created;
    }

    async function close(accountId) {
      if (!accountId || !api?.tabs?.query || !api?.tabs?.remove) return;
      try {
        const tabs = await api.tabs.query({ cookieStoreId: accountId }).catch(() => []);
        const ids = [];
        for (const t of tabs) {
          if (!t || t.id == null || t.pinned || t.active || isTabBusy(t.id) || isOtherPlatformBusyTab(t.id)) continue;
          const blankOrErr = Boolean(t.hidden && /^(about:blank|about:neterror|about:certerror|about:blocked)/i.test(String(t.url || '')));
          if (!isDreaminaUrl(t.url) && !workerTabIds.has(t.id) && !blankOrErr && !isNetErrorTab(t)) continue;
          if (await isWorkerTab(t)) ids.push(t.id);
        }
        if (ids.length) {
          for (const id of ids) workerTabIds.delete(id);
          await api.tabs.remove(ids).catch(() => {});
        }
      } catch (err) {
        globalThis.__bamSwallow?.('dreamina-web:close-tabs', err);
      }
    }

    async function closeIdle(keepAccounts = new Set()) {
      if (!api?.tabs?.query || !api?.tabs?.remove) return;
      const keepSet = keepAccounts instanceof Set
        ? keepAccounts
        : new Set(Array.isArray(keepAccounts) ? keepAccounts : []);
      try {
        const tabs = await api.tabs.query({}).catch(() => []);
        const keptPerAcct = new Map();
        const ids = [];
        for (const t of tabs) {
          if (!t || t.id == null || t.pinned || t.active || isTabBusy(t.id) || isOtherPlatformBusyTab(t.id)) continue;
          const blankOrErr = Boolean(t.hidden && /^(about:blank|about:neterror|about:certerror|about:blocked)/i.test(String(t.url || '')));
          if (!isDreaminaUrl(t.url) && !workerTabIds.has(t.id) && !blankOrErr && !isNetErrorTab(t)) continue;
          if (!(await isWorkerTab(t))) continue;
          if (!keepSet.has(t.cookieStoreId)) {
            ids.push(t.id);
            continue;
          }
          if (isNetErrorTab(t) || !isDreaminaUrl(t.url)) {
            ids.push(t.id);
            continue;
          }
          if (keptPerAcct.has(t.cookieStoreId)) {
            ids.push(t.id);
          } else {
            keptPerAcct.set(t.cookieStoreId, t.id);
          }
        }
        if (ids.length) {
          for (const id of ids) workerTabIds.delete(id);
          await api.tabs.remove(ids).catch(() => {});
        }
      } catch (err) {
        globalThis.__bamSwallow?.('dreamina-web:close-idle', err);
      }
    }

    return {
      checkAccount,
      submitVideo,
      pollVideo,
      getDownloadUrl,
      getDownloadCandidates,
      fetchVideoBytes,
      fetchVideoBase64,
      cancelVideo,
      openTab,
      tab,
      close,
      closeIdle
    };
  }

  root.BAMDreaminaWeb = {
    DEFAULT_WEB_URL,
    md5Hex,
    computeDreaminaSign,
    parseMp4Boxes,
    createDreaminaWeb
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
