/* Runs one Nano Banana (Flow Image) submission in one tab: prepare → trusted click once → watch → download.
 * Independent from flow-runner.js, using Flow's Image RPCs (ogiZ0b / Z9cAtf) and /asb/ / =d image downloads. */
(function (root) {
  'use strict';

  const FLOW_PROJECT = /^https:\/\/(flow\.google\.com|labs\.google\/fx)\/.*project\//;
  const GENERATE_RPCS = new Set(['ogiZ0b', 'Z9cAtf', 'cz8Z4b']);
  const UPSCALE_RPCS = new Set(['SPrCad', 'LcEY2c', 'oWTRd']);
  const isGenerateRpc = rpc => String(rpc || '').split(',').some(r => GENERATE_RPCS.has(r.trim()));
  const isUpscaleRpc = rpc => String(rpc || '').split(',').some(r => UPSCALE_RPCS.has(r.trim()));
  const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
  const ASB_IMAGE = /https:\/\/lh3\.googleusercontent\.com\/asb\/[A-Za-z0-9_=-]+/g;
  const FLOW_CONTENT_IMG = /https:\/\/flow-content\.google\/(?:image|media)\/[A-Za-z0-9_-]+\?[^"'\s<>\\]*/g;
  const POLICY_ERROR_RE = /PUBLIC_ERROR_IMAGE_OUTPUT_IP_FILTER|IP_FILTER|THIRD_PARTY|PROMINENT_PEOPLE|CELEBRIT/i;
  const DEFAULT_SETTINGS = {
    mode: '图片',
    model: 'Nano Banana 2.1',
    resolution: '720',
    aspect: '16:9',
    count: 'x1'
  };
  const MIN_IMAGE_BYTES = 2048;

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

  function sniffImageTypeFromMime(mime) {
    const m = String(mime || '').split(';')[0].trim().toLowerCase();
    if (m === 'image/jpeg' || m === 'image/jpg') return { ext: '.jpg', mime: 'image/jpeg' };
    if (m === 'image/webp') return { ext: '.webp', mime: 'image/webp' };
    if (m === 'image/png') return { ext: '.png', mime: 'image/png' };
    return null;
  }

  function replaceExt(filename, ext) {
    const clean = String(filename || 'image.png').trim() || 'image.png';
    if (/\.(png|jpe?g|webp|mp4|webm|mov|m4v)$/i.test(clean)) {
      return clean.replace(/\.[^.]+$/i, ext);
    }
    return clean + ext;
  }

  function createNanoBananaRunner(api) {
    const jobs = new Map();
    const flags = { autoOnb: true, speed: 1 };
    let bridgeSecretCache = '';

    const b64ToBytes = b64 => {
      const bin = atob(b64), out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    };
    const sleep = ms => new Promise(r => setTimeout(r, ms * Math.max(0.7, Math.min(2, flags.speed || 1))));
    const unescape = s => s.replace(/\\+u0026/g, '&').replace(/\\+u003d/g, '=').replace(/\\+\//g, '/');

    function onRequest(d) {
      const job = jobs.get(d.tabId);
      if (!job || job.closed) return {};
      let u;
      try { u = new URL(d.url); } catch (_) { return {}; }
      const rpc = u.searchParams.get('rpcids') || '';
      const generate = isGenerateRpc(rpc) || /generat/i.test(u.pathname);
      const upscale = isUpscaleRpc(rpc) || (!!job.watching2k && rpc.includes('as29s'));
      if (job.watching2k && d.method === 'POST' && job.trace2k && job.trace2k.length < 30) {
        job.trace2k.push(rpc || u.pathname.split('/').slice(-2).join('/').slice(0, 40));
      }
      const traced = job.trace && job.clickedAt > 1 && Date.now() - job.clickedAt < 30000 && d.method === 'POST' && job.trace.length < 40
        ? (job.trace.push({ p: u.pathname.split('/').slice(-2).join('/').slice(0, 40), rpc: rpc.slice(0, 24), n: 0 }), job.trace[job.trace.length - 1])
        : null;
      if (!generate && !upscale && job.requests++ > 600) return {};
      try {
        const f = api.webRequest.filterResponseData(d.requestId), dec = new TextDecoder();
        let text = '';
        const maxCapture = upscale ? 28000000 : 3000000;
        f.ondata = e => {
          if (text.length < maxCapture) text += dec.decode(e.data, { stream: true });
          f.write(e.data);
        };
        f.onstop = () => {
          f.close();
          const plain = upscale ? text.replace(/\\+u0026/g, '&').replace(/\\+u003d/g, '=').replace(/\\+\//g, '/').replace(/\\+"/g, '"') : unescape(text);
          const ids = new Set(plain.match(UUID) || []);
          const asbMatches = plain.match(ASB_IMAGE) || [];
          if (job.allIds) for (const id of ids) job.allIds.add(id);
          if (upscale) {
            const fcMatches = plain.match(FLOW_CONTENT_IMG) || [];
            const upscaledUrl = asbMatches.find(u2 => !job.seenUrlsBefore.has(u2))
              || fcMatches.find(u2 => !job.seenUrlsBefore.has(u2))
              || asbMatches[0]
              || fcMatches[0]
              || '';
            const b64Hit = plain.match(/data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=]{20000,})/)
              || plain.match(/"(iVBORw0KGgo[A-Za-z0-9+/=]{20000,}|\/9j\/[A-Za-z0-9+/=]{20000,}|UklGR[A-Za-z0-9+/=]{20000,})"/);
            if (b64Hit && b64Hit[1]) job.upscaleB64 = b64Hit[1];
            else if (upscaledUrl) {
              job.upscaleUrl = /\/asb\//i.test(upscaledUrl)
                ? (upscaledUrl.replace(/=[A-Za-z0-9_-]+$/, '') + '=d')
                : upscaledUrl;
            }
            job.upscaleSample = `${rpc}:len=${plain.length},asb=${asbMatches.length},fc=${fcMatches.length},b64=${!!(b64Hit && b64Hit[1])}`;
            if (job.watching2k && (job.upscaleB64 || job.upscaleUrl) && !job.bg2kNotified) {
              job.bg2kNotified = true;
              api.tabs?.executeScript?.(d.tabId, {
                code: 'window.__bam2kCapturedByBg=true;'
              }).catch(() => {});
            }
          }
          if (!job.clickedAt) {
            for (const id of ids) job.seenBefore.add(id);
            for (const aurl of asbMatches) job.seenUrlsBefore.add(aurl);
            return;
          }
          if (traced) traced.n = [...ids].filter(id => !job.seenBefore.has(id)).length;
          for (const aurl of asbMatches) {
            if (!job.seenUrlsBefore.has(aurl)) job.asbUrls.add(aurl);
          }
          if (generate) {
            const isGenError = /(PUBLIC_ERROR|IP_FILTER|THIRD_PARTY|PROMINENT_PEOPLE|CELEBRIT|INVALID_ARGUMENT|RESOURCE_EXHAUSTED|PERMISSION_DENIED|ABUSE|UNUSUAL_ACTIVITY|policy)/i.test(text);
            const prevSize = job.genIds.size;
            for (const id of ids) if (!job.seenBefore.has(id)) job.genIds.add(id);
            if (isGenError) {
              job.generateError = unescape(text).slice(0, 400);
            } else if (!job.confirmed) {
              job.confirmed = true;
              job.event(`Nano Banana 已接收生成请求（新编号 ${job.genIds.size} 个）`, { genIds: [...job.genIds] });
            } else if (job.genIds.size > prevSize) {
              job.event('', { genIds: [...job.genIds] });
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
            'https://flow.google.com/*',
            'https://labs.google/*',
            'https://*.googleapis.com/*',
            'https://*.googleusercontent.com/*',
            'https://flow-content.google/*'
          ],
          types: ['xmlhttprequest', 'other']
        },
        ['blocking']
      );
    }

    const PHASE_LIMIT = { prepare: 600000, locateClick: 60000, imageUrls: 90000, imageMediaDownload: 240000 };
    async function inject(tabId, phase, extra = {}) {
      const limit = PHASE_LIMIT[phase] ?? 120000;
      const state = { step: 0 };
      const run = injectNow(tabId, phase, extra, state);
      if (!limit) return run;
      let timer;
      try {
        return await Promise.race([
          run,
          new Promise((_, rej) => {
            timer = setTimeout(() => {
              const err = Error(`页面没有响应（${phase} 超过 ${limit / 1000} 秒）`);
              if (phase === 'locateClick' && state.step >= 2) err.maybeClicked = true;
              rej(err);
            }, limit);
          })
        ]);
      } finally {
        clearTimeout(timer);
      }
    }

    async function injectNow(tabId, phase, extra, state = { step: 0 }) {
      const transient = e => /host permission|about:blank|frame not found|no matching message handler|message manager disconnected|actor .* destroyed|unexpected error/i.test(String(e && e.message || e));
      const isHostPerm = e => /host permission|about:blank/i.test(String(e && e.message || e));
      const maxRetries = phase === 'snapshot' ? 0 : 5;
      const optsCode = `window.__bamNbSubmitOpts=${JSON.stringify({ phase, settings: DEFAULT_SETTINGS, autoOnb: !!flags.autoOnb, speed: flags.speed || 1, ...extra })};`;
      for (let n = 0; ; n++) {
        state.step = 0;
        try {
          await api.tabs.executeScript(tabId, { file: '/src/flow-page-lib.js' });
          state.step = 1;
          await api.tabs.executeScript(tabId, { code: optsCode });
          state.step = 2;
          const [result] = await api.tabs.executeScript(tabId, { file: '/src/nanobanana-submit.js' });
          if (result && result.error === '页面助手未加载' && n < maxRetries) {
            await sleep(2000);
            continue;
          }
          return result;
        } catch (e) {
          if ((phase === 'locateClick' && state.step >= 2) || n >= maxRetries || !transient(e)) throw e;
          if (isHostPerm(e) && n >= 1 && api.tabs && typeof api.tabs.get === 'function') {
            const cur = await api.tabs.get(tabId).catch(() => null);
            if (!cur || cur.discarded || cur.status === 'complete') throw e;
          }
          await sleep(isHostPerm(e) ? 1500 : 2500);
        }
      }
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
        const headers = { 'Content-Type': 'application/json', 'X-BAM-Ext': '1' };
        if (secret) headers['X-BAM-Bridge'] = secret;
        const body = { tabId, active: !!active };
        if (active && Number.isFinite(ttlMs) && ttlMs > 0) body.ttlMs = ttlMs;
        const r = await fetch(`${aiBase}/internal/tab-active-state?ext=${encodeURIComponent(extOrig)}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body)
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j?.ok) {
          return { ok: false, error: j?.error || `HTTP ${r.status}` };
        }
        return { ok: true, ...j };
      } catch (e) {
        return { unavailable: true, error: String(e && e.message || e) };
      }
    }

    async function withTabActiveGuard(tabId, fn) {
      if (tabId == null) return await fn();
      const g = root.BAMTabActiveGuard;
      if (g && typeof g.withTabActiveGuard === 'function') {
        return await g.withTabActiveGuard(tabId, fn, { api, ttlMs: 180000, renewMs: 60000 });
      }
      let held = false;
      let renewTimer = null;
      try {
        const res = await setTabActiveState(tabId, true, 180000);
        held = !!res?.ok;
        if (held) {
          renewTimer = setInterval(() => {
            setTabActiveState(tabId, true, 180000).catch(() => {});
          }, 60000);
          if (renewTimer && typeof renewTimer.unref === 'function') renewTimer.unref();
        }
        return await fn();
      } finally {
        if (renewTimer) { clearInterval(renewTimer); renewTimer = null; }
        if (held) {
          held = false;
          await setTabActiveState(tabId, false, 0).catch(() => {});
        }
      }
    }

    async function hostTrustedClick(tabId, coordsOrX, yArg) {
      const aiBase = root.BAM_AI_ORIGIN || 'http://127.0.0.1:19774';
      const extOrig = (() => {
        try { return String(api.runtime?.getURL?.('') || '').replace(/\/+$/, ''); } catch (_) { return ''; }
      })();
      if (typeof fetch !== 'function' || !extOrig) return { unavailable: true, unsupported: true };
      const payload = (coordsOrX && typeof coordsOrX === 'object')
        ? {
            tabId,
            x: coordsOrX.x,
            y: coordsOrX.y,
            ...(coordsOrX.width > 0 ? { width: coordsOrX.width } : {}),
            ...(coordsOrX.height > 0 ? { height: coordsOrX.height } : {}),
            ...(Number.isFinite(coordsOrX.fromX) ? { fromX: coordsOrX.fromX } : {}),
            ...(Number.isFinite(coordsOrX.fromY) ? { fromY: coordsOrX.fromY } : {})
          }
        : { tabId, x: coordsOrX, y: yArg };
      try {
        const secret = await ensureBridgeSecret(aiBase, extOrig);
        const headers = { 'Content-Type': 'application/json', 'X-BAM-Ext': '1' };
        if (secret) headers['X-BAM-Bridge'] = secret;
        const r = await fetch(`${aiBase}/internal/trusted-click?ext=${encodeURIComponent(extOrig)}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload)
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j?.ok) {
          return { ok: false, error: j?.error || `宿主受信任点击 HTTP ${r.status}` };
        }
        return { ok: true, method: j.method || 'host', target: j.target || '' };
      } catch (e) {
        return { unavailable: true, unsupported: true, error: String(e && e.message || e) };
      }
    }

    async function saveImageBytes(bytes, wantFilename, cookieStoreId) {
      if (!bytes || bytes.byteLength < MIN_IMAGE_BYTES) {
        return { ok: false, error: `下载的图片只有 ${bytes ? bytes.byteLength : 0} 字节` };
      }
      const sniffed = sniffImageType(bytes);
      if (!sniffed) {
        return { ok: false, error: '下载内容不是有效的 PNG / JPEG / WebP 图片' };
      }
      const targetName = replaceExt(wantFilename, sniffed.ext);
      const url = URL.createObjectURL(new Blob([bytes], { type: sniffed.mime }));
      let id;
      try {
        id = await api.downloads.download({
          url,
          filename: targetName,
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
          await sleep(400);
        }
        await api.downloads.cancel(id).catch(() => {});
        return { ok: false, error: '图片保存超时' };
      } catch (e) {
        return { ok: false, error: '无法保存图片：' + (e.message || e) };
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
    }

    const PROJECT_BASE = /^(https:\/\/[^/]+\/project\/[0-9a-f-]{36})/i;
    async function tabLoaded(tabId) {
      for (let i = 0; i < 60; i++) {
        const t = await api.tabs.get(tabId).catch(() => null);
        if (!t) return null;
        if (t.status === 'complete') return t;
        await sleep(500);
      }
      return api.tabs.get(tabId).catch(() => null);
    }

    async function downloadImageViaEdit(tabId, mediaId, resolution, filename, cookieStoreId, cloudDeliver, onDownloadReady) {
      let tab = await api.tabs.get(tabId).catch(() => null);
      const base = (tab?.url || '').match(PROJECT_BASE)?.[1];
      if (!base) return { ok: false, error: '工作标签不在 Flow 项目里' };
      const target = `${base}/edit/${mediaId}?hl=zh-CN`;
      const job = jobs.get(tabId);
      if (job) { job.watching2k = true; job.bg2kNotified = false; job.trace2k = []; job.upscaleUrl = ''; job.upscaleB64 = ''; job.upscaleSample = ''; }
      let page = null;
      for (let attempt = 0; attempt < 1; attempt++) {
        tab = await api.tabs.get(tabId).catch(() => null);
        if (!tab) return { ok: false, error: '工作标签被关闭' };
        if (attempt > 0 || tab.url.split('?')[0] !== target.split('?')[0] || !/[?&]hl=zh-CN/.test(tab.url)) {
          await api.tabs.update(tabId, { url: target });
          await sleep(800);
          await tabLoaded(tabId);
          await sleep(2500);
        }
        page = await inject(tabId, 'imageMediaDownload', { mediaId, resolution }).catch(e => ({ error: String(e.message || e) }));
        if (page?.ok || page?.pending || page?.failed || page?.upgradeRequired) break;
      }
      const hasPagePayload = !!(page?.ok && (page.b64 || page.url));
      if (!hasPagePayload) {
        if (job && page?.got2kBlob && !job.upscaleB64 && !job.upscaleUrl) {
          for (let w = 0; w < 20 && !job.upscaleB64 && !job.upscaleUrl; w++) await sleep(150);
        }
        if (job && (job.upscaleB64 || job.upscaleUrl)) {
          if (job.upscaleB64) page = { ok: true, b64: job.upscaleB64 };
          else if (job.upscaleUrl) page = { ok: true, url: job.upscaleUrl };
        } else if (page?.got2kBlob) {
          // 兜底：若 2K 图片走了前端缓存或新 RPC 未被 webRequest 截获，则从页面暂存的 blob URL 读回字节
          const fb = await api.tabs.executeScript(tabId, {
            code: `(async () => { try { const u = window.wrappedJSObject?.__bamLast2kBlobUrl || window.__bamLast2kBlobUrl; if (!u) return null; const r = await fetch(u); const b = await r.blob(); const buf = await b.arrayBuffer(); const u8 = new Uint8Array(buf); const parts = []; for (let i = 0; i < u8.length; i += 32768) parts.push(String.fromCharCode.apply(null, u8.subarray(i, i + 32768))); return btoa(parts.join('')); } catch (_) { return null; } })()`
          }).then(r => r?.[0]).catch(() => null);
          if (fb && fb.length > 20000) page = { ok: true, b64: fb };
        }
      }
      if (page?.upgradeRequired) {
        return { ok: false, upgradeRequired: true, failed: page.error || '当前账号不支持 2K 超分下载，请改用 720 分辨率', error: page.error };
      }
      if (!page?.ok || (!page.b64 && !page.url)) {
        const diag = [
          page?.error || '编辑页下载图片失败',
          page?.steps?.length ? `steps=${page.steps.join('>')}` : '',
          page?.options?.length ? `opts=${page.options.join('|')}` : '',
          page?.menu?.length ? `menu=${page.menu.join('|')}` : '',
          page?.headerBtns?.length ? `btns=${page.headerBtns.join('|')}` : '',
          page?.toast?.length ? `toast=${page.toast.join('|')}` : '',
          job?.trace2k?.length ? `rpcs=${job.trace2k.join(',')}` : 'rpcs=none',
          job?.upscaleSample ? `up=${job.upscaleSample}` : ''
        ].filter(Boolean).join(' ; ');
        return { ok: false, pending: !!page?.pending, failed: page?.failed || null, error: diag, mediaId };
      }
      if (page.url && !page.b64 && typeof cloudDeliver === 'function') {
        const inTab = await api.tabs.executeScript(tabId, {
          code: `(async () => { try { const r = await fetch(${JSON.stringify(page.url)}, { credentials: 'include' }); if (!r.ok) return null; const b = await r.blob(); const buf = await b.arrayBuffer(); const u8 = new Uint8Array(buf); const parts = []; for (let i = 0; i < u8.length; i += 32768) parts.push(String.fromCharCode.apply(null, u8.subarray(i, i + 32768))); return { b64: btoa(parts.join('')), mime: b.type || 'image/png' }; } catch (_) { return null; } })()`
        }).then(r => r?.[0]).catch(() => null);
        if (inTab?.b64 && inTab.b64.length > 20000) {
          page.b64 = inTab.b64;
          page.mimeType = inTab.mime || 'image/png';
        }
      }
      if (typeof onDownloadReady === 'function') await onDownloadReady({ mediaId, url: page.url || '' });
      let cloudVideoUrl = '';
      if (typeof cloudDeliver === 'function' && (page.b64 || (page.url && /^https:\/\//i.test(page.url)))) {
        const cr = await cloudDeliver(page.url || '', page.b64 ? { base64Data: page.b64, mimeType: page.mimeType || 'image/png' } : {}).catch(() => null);
        if (cr?.cloudVideoUrl) cloudVideoUrl = cr.cloudVideoUrl;
        if (cr && cr.handled && cr.skipLocalDownload) {
          return { ok: true, file: '', cloudOnly: true, cloudVideoUrl, mediaId, url: page.url };
        }
      }
      if (page.url && !page.b64) {
        const saved = await downloadUrlDirect(page.url, filename, cookieStoreId, { tabId });
        return { ...saved, ...(cloudVideoUrl ? { cloudVideoUrl } : {}), mediaId, url: page.url };
      }
      const bytes = b64ToBytes(page.b64);
      const saved = await saveImageBytes(bytes, filename, cookieStoreId);
      return { ...saved, ...(cloudVideoUrl ? { cloudVideoUrl } : {}), mediaId, url: page.url || '' };
    }

    async function probeImageTypeFromUrl(url, tabId) {
      if (!url || !/^https:\/\//i.test(url)) return null;
      if (typeof fetch === 'function') {
        const tryFetchProbe = async useRange => {
          const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
          const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, 8000) : null;
          try {
            const init = {
              ...(useRange ? { headers: { Range: 'bytes=0-63' } } : {}),
              ...(ctrl ? { signal: ctrl.signal } : {})
            };
            const resp = await fetch(url, init).catch(() => null);
            if (!resp) return { status: 0, sniffed: null };
            if (resp.ok || resp.status === 206) {
              const buf = typeof resp.arrayBuffer === 'function' ? await resp.arrayBuffer().catch(() => null) : null;
              if (buf) {
                const byMagic = sniffImageType(new Uint8Array(buf));
                if (byMagic) return { status: resp.status, sniffed: byMagic };
              }
              const byHeader = sniffImageTypeFromMime(resp.headers?.get?.('content-type'));
              if (byHeader) return { status: resp.status, sniffed: byHeader };
            }
            return { status: resp.status, sniffed: null };
          } finally {
            if (timer) clearTimeout(timer);
          }
        };
        const first = await tryFetchProbe(true);
        if (first.sniffed) return first.sniffed;
        if (first.status === 416) {
          const retry = await tryFetchProbe(false);
          if (retry.sniffed) return retry.sniffed;
        }
      }
      if (tabId != null && typeof api?.tabs?.executeScript === 'function') {
        const inTab = await api.tabs.executeScript(tabId, {
          code: `(async () => {
            try {
              const u = ${JSON.stringify(url)};
              let r = await fetch(u, { credentials: 'include', headers: { Range: 'bytes=0-63' } }).catch(() => null);
              if (r && r.status === 416) r = await fetch(u, { credentials: 'include' }).catch(() => null);
              if (!r || (!r.ok && r.status !== 206)) return null;
              const mime = r.headers ? (r.headers.get('content-type') || '') : '';
              const buf = await r.arrayBuffer();
              const u8 = new Uint8Array(buf);
              return { head: Array.from(u8.subarray(0, 16)), mime };
            } catch (_) { return null; }
          })()`
        }).then(r => r?.[0]).catch(() => null);
        if (inTab) {
          const byMagic = Array.isArray(inTab.head) ? sniffImageType(new Uint8Array(inTab.head)) : null;
          if (byMagic) return byMagic;
          const byMime = sniffImageTypeFromMime(inTab.mime);
          if (byMime) return byMime;
        }
      }
      return null;
    }

    async function downloadUrlDirect(url, wantFilename, cookieStoreId, opts = {}) {
      if (!url || !/^https:\/\//i.test(url)) return { ok: false, error: '图片地址无效' };
      const tabId = opts && typeof opts === 'object' ? opts.tabId : undefined;
      let sniffed = opts?.sniffHint && opts.sniffHint.ext ? opts.sniffHint : null;
      if (!sniffed) {
        sniffed = await probeImageTypeFromUrl(url, tabId);
      }
      let targetFilename = sniffed ? replaceExt(wantFilename, sniffed.ext) : wantFilename;
      let retriedMimeExt = false;

      for (let attempt = 0; attempt < 2; attempt++) {
        let id;
        try {
          id = await api.downloads.download({
            url,
            filename: targetFilename,
            cookieStoreId,
            conflictAction: 'uniquify',
            saveAs: false
          });
          let completed = null;
          for (let i = 0; i < 300; i++) {
            const [d] = await api.downloads.search({ id });
            if (d && d.state === 'complete') {
              completed = d;
              break;
            }
            if (d && d.state === 'interrupted') {
              await api.downloads.erase({ id }).catch(() => {});
              return { ok: false, error: '图片下载中断：' + d.error };
            }
            await sleep(400);
          }
          if (!completed) {
            await api.downloads.cancel(id).catch(() => {});
            return { ok: false, error: '图片下载超时' };
          }
          const bytes = completed.fileSize || completed.bytesReceived || 0;
          if (bytes < MIN_IMAGE_BYTES) {
            await api.downloads.removeFile(id).catch(() => {});
            await api.downloads.erase({ id }).catch(() => {});
            return { ok: false, error: `下载的图片只有 ${bytes} 字节` };
          }
          if (completed.mime && !/^image\/|^application\/octet-stream$/i.test(completed.mime)) {
            await api.downloads.removeFile(id).catch(() => {});
            await api.downloads.erase({ id }).catch(() => {});
            return { ok: false, error: `下载内容不是图片（${completed.mime}）` };
          }
          const byDownloadMime = sniffImageTypeFromMime(completed.mime);
          if (!retriedMimeExt && byDownloadMime && replaceExt(targetFilename, byDownloadMime.ext).toLowerCase() !== targetFilename.toLowerCase()) {
            retriedMimeExt = true;
            await api.downloads.removeFile(id).catch(() => {});
            await api.downloads.erase({ id }).catch(() => {});
            targetFilename = replaceExt(wantFilename, byDownloadMime.ext);
            continue;
          }
          const finalMime = (completed.mime && !/^application\/octet-stream$/i.test(completed.mime))
            ? completed.mime
            : (sniffed?.mime || completed.mime || 'image/png');
          return {
            ok: true,
            file: completed.filename || targetFilename,
            bytes,
            mime: finalMime,
            downloadId: id
          };
        } catch (e) {
          return { ok: false, error: '无法下载图片：' + (e.message || e) };
        }
      }
      return { ok: false, error: '图片下载失败' };
    }

    async function fastDownload720(tabId, ids, filename, cookieStoreId, cloudDeliver, onDownloadReady) {
      // Flow /asb/ image URLs require Google container cookies; fetch real bytes inside the signed-in tab when cloud delivery is enabled so Cloudflare Worker never pulls a Google login HTML page.
      const r = await inject(tabId, 'imageUrls', { ids, fetchBytes: typeof cloudDeliver === 'function' }).catch(e => ({ ok: false, error: String(e.message || e) }));
      if (!r?.ok) return { ok: false, error: r?.error || '查询图片地址失败' };
      const hit = (r.items || []).find(i => i.url || i.b64);
      if (hit) {
        if (typeof onDownloadReady === 'function') await onDownloadReady({ mediaId: hit.id, url: hit.url || '' });
        const hitBytes = hit.b64 ? b64ToBytes(hit.b64) : null;
        const hitSniffed = hitBytes ? sniffImageType(hitBytes) : null;
        let cloudVideoUrl = '';
        if (typeof cloudDeliver === 'function' && (hit.b64 || hit.url)) {
          const cr = await cloudDeliver(hit.url || '', hit.b64 ? { base64Data: hit.b64, mimeType: hitSniffed?.mime || 'image/png' } : {}).catch(() => null);
          if (cr?.cloudVideoUrl) cloudVideoUrl = cr.cloudVideoUrl;
          if (cr && cr.handled && cr.skipLocalDownload) {
            return { ok: true, file: '', cloudOnly: true, cloudVideoUrl, mediaId: hit.id, url: hit.url, fast: true };
          }
        }
        if (hit.url) {
          const saved = await downloadUrlDirect(hit.url, filename, cookieStoreId, { tabId, sniffHint: hitSniffed });
          if (saved.ok) return { ...saved, ...(cloudVideoUrl ? { cloudVideoUrl } : {}), mediaId: hit.id, url: hit.url, fast: true };
        }
        if (hitBytes) {
          const saved = await saveImageBytes(hitBytes, filename, cookieStoreId);
          return { ...saved, ...(cloudVideoUrl ? { cloudVideoUrl } : {}), mediaId: hit.id, url: hit.url || '', fast: true };
        }
      }
      const failed = (r.items || []).find(i => i.failed);
      if (failed) {
        const isUnusual = !!failed.unusual || failed.errorClass === 'unusual';
        const isPolicy = !isUnusual && (!!failed.explicitPolicy || failed.errorClass === 'policy');
        return {
          ok: false,
          unusual: isUnusual,
          policy: isPolicy,
          explicitPolicy: isPolicy,
          errorClass: failed.errorClass || '',
          policyCode: failed.policyCode || '',
          statusCode: failed.statusCode || '',
          failed: isUnusual ? '页面出现“异常活动”提示（云端拒绝生图）' : (failed.refusalMessage || '云端生图失败'),
          mediaId: failed.id
        };
      }
      return { ok: false, pending: (r.items || []).some(i => i.pending), error: '还没有生成图片地址' };
    }

    async function downloadImageAny(tabId, ids, resolution, filename, cookieStoreId, { cloudDeliver, onDownloadReady } = {}) {
      if (resolution !== '2k') {
        const fast = await fastDownload720(tabId, ids, filename, cookieStoreId, cloudDeliver, onDownloadReady);
        if (fast.ok || fast.failed || fast.pending) return fast;
      }
      // 2K 模式也先用 as29s 精准定位真正的 mediaId（避免拿 workflowId/projectId 去盲开 /edit 页）
      let editIds = ids.slice(0, 2);
      if (resolution === '2k' && ids.length > 0) {
        const probe = await inject(tabId, 'imageUrls', { ids, fetchBytes: false }).catch(() => null);
        if (probe?.ok && Array.isArray(probe.items)) {
          const hit = probe.items.find(i => i.url);
          if (hit?.id) {
            editIds = [hit.id];
          } else {
            const failed = probe.items.find(i => i.failed);
            if (failed) {
              const isUnusual = !!failed.unusual || failed.errorClass === 'unusual';
              const isPolicy = !isUnusual && (!!failed.explicitPolicy || failed.errorClass === 'policy');
              return {
                ok: false,
                unusual: isUnusual,
                policy: isPolicy,
                explicitPolicy: isPolicy,
                errorClass: failed.errorClass || '',
                policyCode: failed.policyCode || '',
                statusCode: failed.statusCode || '',
                failed: isUnusual ? '页面出现“异常活动”提示（云端拒绝生图）' : (failed.refusalMessage || '云端生图失败'),
                mediaId: failed.id
              };
            }
            if (probe.items.some(i => i.pending)) return { ok: false, pending: true, error: '图片仍在生成中' };
          }
        }
      }
      let last = { ok: false, notFound: true, error: '没有图片编号' };
      for (const id of editIds) {
        last = await downloadImageViaEdit(tabId, id, resolution, filename, cookieStoreId, cloudDeliver, onDownloadReady);
        if (last.ok || last.pending || last.failed || last.upgradeRequired) return { ...last, mediaId: id };
      }
      return last;
    }

    async function runJob(opts, onEvent = () => {}) {
      if (jobs.has(opts.tabId)) throw Error('这个标签已有任务在运行');
      const job = {
        requests: 0,
        genIds: new Set(),
        seenBefore: new Set(),
        seenUrlsBefore: new Set(),
        asbUrls: new Set(),
        clickedAt: 0,
        confirmed: false,
        closed: false,
        trace: [],
        event: (text, patch) => onEvent(text, patch)
      };
      jobs.set(opts.tabId, job);
      const allImages = Array.isArray(opts.images) && opts.images.length
        ? opts.images.filter(Boolean).slice(0, 4)
        : [opts.image, opts.endImage, ...(opts.extraImages || [])].filter(Boolean).slice(0, 4);
      const norm = root.BAMPlatforms?.nanobanana?.normalize || (s => s);
      const settings = norm({ ...DEFAULT_SETTINGS, ...(opts.settings || {}), imageCount: allImages.length });
      const resolution = settings.resolution === '2k' ? '2k' : '720';

      try {
        return await withTabActiveGuard(opts.tabId, async () => {
        job.event(`准备：设置 Nano Banana（${settings.model} · ${settings.aspect} · ${resolution} · ${allImages.length} 张参考图）`, { stage: '准备中' });
        let prep;
        try {
          prep = await inject(opts.tabId, 'prepare', {
            settings,
            prompt: opts.prompt,
            images: allImages,
            image: allImages[0] || null,
            endImage: allImages[1] || null,
            extraImages: allImages.slice(2),
            imageCount: allImages.length
          });
        } catch (e) {
          prep = { ok: false, error: String(e && e.message || e) };
        }
        const cost = prep?.settings?.cost ?? (resolution === '720' ? 0 : null);
        const native2k = !!prep?.settings?.native2k;
        if (!prep?.ok) {
          return {
            clicked: false,
            ok: false,
            stage: 'prepare',
            cost,
            unusual: /异常活动/.test(prep?.error || ''),
            needsHuman: !!prep?.needsHuman,
            human: prep?.human || '',
            error: prep?.error || '准备失败',
            detail: prep
          };
        }
        job.event(`准备完成（${settings.model} · ${resolution}）`, { cost });
        if (opts.stop && opts.stop()) {
          return { clicked: false, ok: false, stage: 'prepare', paused: true, cost, error: '已暂停' };
        }

        if (api.tabs?.get) {
          const preTab = await api.tabs.get(opts.tabId).catch(() => null);
          if (/\/404(?:\?|$)/i.test(preTab?.url || '')) {
            return { clicked: false, ok: false, stage: 'project', project404: true, requeue: true, free: true, error: 'Flow 项目页 404（找不到项目），自动重建项目重试' };
          }
        }

        const locateBtnCoords = () => inject(opts.tabId, 'locateClick', {
          settings,
          prompt: opts.prompt,
          imageCount: allImages.length
        }).catch(e => ({ ok: false, error: String(e && e.message || e) }));

        let loc = await locateBtnCoords();
        if (!loc?.ok || !loc.coords) {
          return { clicked: false, ok: false, stage: 'click', cost, unusual: /异常活动/.test(loc?.error || ''), error: loc?.error || '生成按钮定位失败' };
        }

        await sleep(800 + Math.random() * 1000);
        job.clickedAt = Date.now();
        const prepRequests = job.requests;
        job.requests = 0;

        const callHostClick = coordsLoc => hostTrustedClick(opts.tabId, {
          ...coordsLoc.coords,
          ...(coordsLoc.fromCoords ? { fromX: coordsLoc.fromCoords.x, fromY: coordsLoc.fromCoords.y } : {})
        });
        let clickRes = await callHostClick(loc);
        let usedDomFallback = false;
        const runDomFallbackClick = async () => {
          usedDomFallback = true;
          return inject(opts.tabId, 'locateClick', {
            settings,
            prompt: opts.prompt,
            imageCount: allImages.length,
            fallbackDomClick: true
          }).catch(e => {
            if (job.confirmed || job.genIds.size > 0) return { ok: true, clicked: true };
            if (e && e.maybeClicked) return { maybeClicked: true, error: String(e.message || e) };
            return { ok: false, error: String(e && e.message || e) };
          });
        };
        if (clickRes?.unsupported || clickRes?.unavailable) {
          clickRes = await runDomFallbackClick();
          if (clickRes?.maybeClicked) {
            return { clicked: true, ok: false, stage: 'generate', cost, unknown: true, error: clickRes.error };
          }
          if (!clickRes?.ok && !clickRes?.clicked) {
            return { clicked: false, ok: false, stage: 'click', cost, error: clickRes?.error || '未点击' };
          }
        } else if (!clickRes?.ok) {
          const tcErr = clickRes?.error || 'trusted_click_failed';
          job.trace.push('tc_err:' + tcErr);
          job.event('受信任点击未命中：' + tcErr);
          await sleep(250);
          await setTabActiveState(opts.tabId, true, 180000).catch(() => {});
          const loc2 = await locateBtnCoords();
          if (loc2?.ok && loc2.coords) {
            loc = loc2;
            job.clickedAt = Date.now();
            clickRes = await callHostClick(loc);
          }
          if (!clickRes?.ok) {
            const tcErr2 = clickRes?.error || tcErr;
            return { clicked: false, ok: false, stage: 'click', cost, clickFailed: true, requeue: true, error: '受信任点击未生效（未触发合成点击）：' + tcErr2 };
          }
        }
        if (!usedDomFallback && clickRes?.ok) {
          // Verify trusted click actually triggered Flow; wait 5500ms and do at most ONE hostTrustedClick retry if button is still enabled (never synthetic isTrusted:false click).
          await sleep(5500);
          if (!job.confirmed && job.genIds.size === 0) {
            let st0 = null;
            try { st0 = await inject(opts.tabId, 'status'); } catch (_) {}
            const promptUntouched = !String(opts.prompt || '').trim() || st0?.hasPromptText !== false;
            const buttonUntouched = st0?.btnReady !== false && !st0?.btnHasSpinner;
            if (!st0?.pendingTiles && !st0?.btnHasSpinner && !job.confirmed && job.genIds.size === 0 && promptUntouched && buttonUntouched) {
              const locRetry = await locateBtnCoords();
              if (locRetry?.ok && locRetry.coords) {
                const retryRes = await callHostClick(locRetry);
                if (retryRes?.ok) {
                  clickRes = retryRes;
                  job.clickedAt = Date.now();
                  job.event(`受信任点击 5.5s 未见请求（target=${retryRes.target || 'none'}），已补发一次受信任点击`, { stage: '生成中' });
                }
              }
            }
          }
        }

        if (!usedDomFallback) {
          job.event(`已点击生成（受信任点击 ${clickRes.method || 'host'}/${clickRes.target || '?'}）`, { stage: '生成中' });
        } else {
          job.event('已点击生成（按钮直点，仅一次）', { stage: '生成中' });
        }
        const beforeFailures = (prep.before?.failures || []).length;
        const end = Date.now() + 10 * 60000;
        let idleSince = 0;
        let triedDownload = false;
        let tabFreed = false;

        const notifyDownloadReady = async info => {
          if (tabFreed) return;
          tabFreed = true;
          job.event('图片已生成，开始下载', { stage: '下载中', mediaId: info.mediaId });
          if (typeof opts.onDownloadReady === 'function') await opts.onDownloadReady({ ...info, cost });
        };

        while (Date.now() < end) {
          await sleep(3000);
          if (opts.abort && opts.abort()) {
            if (!tabFreed) { job.closed = true; jobs.delete(opts.tabId); }
            return { clicked: true, ok: false, stage: 'generate', cost, stopped: true, error: '已手动停止' };
          }
          if (!tabFreed && api.tabs?.get) {
            const liveTab = await api.tabs.get(opts.tabId).catch(() => null);
            if (!liveTab) {
              return { clicked: true, ok: false, stage: 'generate', cost, genIds: job.genIds.size ? [...job.genIds] : undefined, unknown: true, error: '工作标签页已被关闭' };
            }
            if (/\/404(?:\?|$)/i.test(liveTab.url || '') && !job.confirmed && job.genIds.size === 0) {
              return { clicked: false, ok: false, stage: 'project', project404: true, requeue: true, free: true, error: 'Flow 项目页 404（找不到项目），自动重建项目重试' };
            }
          }
          if (job.generateError) {
            const unusual = /UNUSUAL_ACTIVITY|ABUSE|滥用/i.test(job.generateError);
            const ipPolicy = POLICY_ERROR_RE.test(job.generateError);
            return {
              clicked: true,
              ok: false,
              stage: 'generate',
              cost,
              rejected: true,
              unusual,
              ...(ipPolicy ? { policy: true } : {}),
              error: unusual
                ? 'Flow 判定该账号异常/滥用，拒绝了这次生图'
                : ipPolicy
                  ? '内容涉及第三方知识产权或政策限制（IP_FILTER），被 Google Flow 拦截（未扣点，请更换参考图或修改提示词）'
                  : 'Nano Banana 拒绝：' + job.generateError.slice(0, 160)
            };
          }

          let st = null;
          try { st = await inject(opts.tabId, 'status'); } catch (_) {}
          if (st?.unusual && !job.confirmed) {
            return { clicked: true, ok: false, stage: 'generate', cost, rejected: true, unusual: true, errorClass: 'unusual', error: '页面提示异常活动/滥用，生图被拒绝' };
          }
          if (st?.unusual) {
            return { clicked: true, ok: false, stage: 'generate', cost, unusual: true, errorClass: 'unusual', genIds: job.genIds.size ? [...job.genIds] : undefined, error: '页面出现“异常活动”提示', unknown: true };
          }
          if (st && (st.failures || []).length > beforeFailures) {
            const failTxt = st.failures.at(-1) || '';
            const isUnusualFail = /异常活动|異常活動|不尋常的活動|unusual\s*activity|本次生成不计费|本次生成不計費|修改页面的浏览器扩展程序|修改頁面的瀏覽器擴充功能/i.test(failTxt);
            if (isUnusualFail) {
              return { clicked: true, ok: false, stage: 'generate', cost, unusual: true, errorClass: 'unusual', rejected: true, genIds: job.genIds.size ? [...job.genIds] : undefined, error: '页面出现“异常活动”提示：' + failTxt };
            }
            return { clicked: true, ok: false, stage: 'generate', cost, genIds: job.genIds.size ? [...job.genIds] : undefined, error: '生图失败：' + failTxt };
          }
          if (st?.pendingTiles && !job.confirmed) {
            job.confirmed = true;
            job.event('页面出现生图进度，已接收任务', { stage: '生成中' });
          }
          if (!job.confirmed && Date.now() - job.clickedAt > 35000 && !st?.pendingTiles) {
            if (st?.hasPromptText && st?.btnReady) {
              return { clicked: false, ok: false, stage: 'click', cost, requeue: true, free: true, error: '点击后 35 秒未发出生图请求（提示词仍在输入框，未扣点），自动换号重试' };
            }
            job.event('点击后的请求（准备阶段 ' + prepRequests + ' 个）：' + (job.trace.map(x => `${x.p}${x.rpc ? '?' + x.rpc : ''}${x.n ? '+' + x.n : ''}`).join(' ') || '无'));
            return { clicked: true, ok: false, stage: 'generate', cost, genIds: job.genIds.size ? [...job.genIds] : undefined, unknown: true, error: '点击后没有看到生图请求，结果未知（不会重复提交，请在 Flow 中核对）' };
          }
          if (st) job.event(st.pendingTiles ? `生图中 ${(st.percents || []).join(' ')}` : '等待图片完成', { stage: '生成中' });

          if (st && !st.pendingTiles && job.confirmed && job.genIds.size && !triedDownload) {
            triedDownload = true;
            const dl = await downloadImageAny(opts.tabId, [...job.genIds], native2k ? '720' : resolution, opts.filename, opts.cookieStoreId, {
              cloudDeliver: opts.cloudDeliver,
              onDownloadReady: notifyDownloadReady
            });
            if (dl.ok) {
              return {
                clicked: true,
                ok: true,
                stage: 'done',
                cost,
                mediaId: dl.mediaId || [...job.genIds][0] || null,
                file: dl.file || '',
                cloudOnly: !!dl.cloudOnly,
                cloudVideoUrl: dl.cloudVideoUrl || '',
                bytes: dl.bytes,
                url: dl.url || ''
              };
            }
            if (dl.upgradeRequired) {
              return { clicked: true, ok: false, stage: 'download', cost, upgradeRequired: true, policy: true, mediaId: dl.mediaId || [...job.genIds][0] || null, error: dl.error };
            }
            if (dl.failed) {
              return {
                clicked: true,
                ok: false,
                stage: 'generate',
                cost,
                ...(dl.unusual ? { unusual: true, errorClass: 'unusual', rejected: true } : {}),
                ...(dl.policy ? { policy: true, explicitPolicy: !!dl.explicitPolicy, errorClass: dl.errorClass || 'policy', policyCode: dl.policyCode || '', statusCode: dl.statusCode || '' } : {}),
                mediaId: dl.mediaId || null,
                error: dl.unusual ? dl.failed : ('生图失败：' + dl.failed)
              };
            }
            if (dl.pending) {
              triedDownload = false;
              idleSince = Date.now();
            } else if (tabFreed || dl.mediaId) {
              return { clicked: true, ok: false, stage: 'download', cost, mediaId: dl.mediaId || [...job.genIds][0] || null, genIds: [...job.genIds], url: dl.url || null, error: dl.error || '图片下载失败' };
            }
          }

          if (st && !st.pendingTiles && job.confirmed) {
            idleSince = idleSince || Date.now();
            if (Date.now() - idleSince > 12000) triedDownload = false;
          } else {
            idleSince = 0;
          }
        }
        return { clicked: true, ok: false, stage: 'generate', cost, genIds: job.genIds.size ? [...job.genIds] : undefined, unknown: true, error: '10 分钟内没有拿到图片（不会重复提交，请在 Flow 中核对）' };
        });
      } finally {
        job.closed = true;
        if (jobs.get(opts.tabId) === job) jobs.delete(opts.tabId);
      }
    }

    async function imageUrl(tabId, ids) {
      const r = await inject(tabId, 'imageUrls', { ids, fetchBytes: false }).catch(() => null);
      const hit = r?.ok && (r.items || []).find(i => i.url);
      return hit ? hit.url : '';
    }

    async function redownload({ tabId, cookieStoreId, mediaId, mediaIds, filename, resolution = '720', cloudDeliver }) {
      const ids = [...new Set([mediaId, ...(Array.isArray(mediaIds) ? mediaIds : [])].filter(Boolean))];
      let tempJob = false;
      if (tabId && !jobs.has(tabId)) {
        tempJob = true;
        jobs.set(tabId, {
          requests: 0, genIds: new Set(), seenBefore: new Set(), seenUrlsBefore: new Set(), asbUrls: new Set(),
          clickedAt: 1, confirmed: true, closed: false, trace: [], watching2k: true, trace2k: [],
          event: () => {}
        });
      }
      try {
        return await withTabActiveGuard(tabId, async () => {
          return await downloadImageAny(tabId, ids, resolution === '2k' ? '2k' : '720', filename, cookieStoreId, { cloudDeliver });
        });
      } finally {
        if (tempJob) jobs.delete(tabId);
      }
    }

    root.BAMNbBusyTab = tabId => jobs.has(tabId);
    return {
      connect,
      flags,
      inject,
      imageUrl,
      downloadUrlDirect,
      runJob,
      redownload,
      busy: tabId => jobs.has(tabId),
      DEFAULT_SETTINGS,
      FLOW_PROJECT
    };
  }

  root.BAMNanoBananaRunner = { createNanoBananaRunner, sniffImageType, replaceExt };
})(typeof globalThis === 'object' ? globalThis : this);
