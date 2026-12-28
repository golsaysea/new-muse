/* Runs one Flow submission in one tab: prepare → click once → watch → download.
 * Several jobs can run at once (one per account tab). Network traffic of each
 * job's tab is read in the background to confirm the submission, learn the new
 * video's ID and capture its complete signed download URL. */
(function (root) {
'use strict';
const FLOW_PROJECT = /^https:\/\/(flow\.google\.com|labs\.google\/fx)\/.*project\//;
// Flow 的生成请求：每种「素材/帧」方式各用一个 batchexecute RPC 名（从 Flow 页面代码读出，2026-11）。
// eb1hJf 首帧 START_FRAME · MZZa6b 素材 REFERENCES · nprQif 首尾帧 START_END_FRAMES · YhhmEf 纯文字 TEXT
// fZytfe 延长 EXTEND_VIDEO · jIps6 编辑 EDIT_VIDEO · IJhj9c 实验 EXPERIMENTAL · L2jnw FlowService/StreamGenerateContent
// 以前只认 eb1hJf（首帧）和 L2jnw：「素材」等方式的任务点了生成也确认不到，被报「点击后没有看到生成请求，结果未知」，
// 其实视频已经在生成。v116 从 GitHub 仓库 vavaaaaaa007-debug/flow-video 移植过来（只移这一处）。
const GENERATE_RPCS = new Set(['eb1hJf', 'MZZa6b', 'nprQif', 'YhhmEf', 'p0UkFb', 'fZytfe', 'jIps6', 'IJhj9c', 'L2jnw']);
// 一个请求可能同时带几个 RPC（rpcids=a,b），有一个是生成就算
const isGenerateRpc = rpc => String(rpc || '').split(',').some(r => GENERATE_RPCS.has(r.trim()));
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
// Signed video URL as it appears inside Flow's data responses (after unescaping).
const SIGNED_VIDEO = /https:\/\/flow-content\.google\/video\/([A-Za-z0-9_-]+)\?[^"'\s<>\\]*Signature=[^"'\s<>\\]*/g;
const DEFAULT_SETTINGS = { mode: '视频', footage: '帧', aspect: '9:16', model: 'Omni 1.2 Flash', resolution: '720p', duration: '8秒', count: 'x1' };
function createFlowRunner(api) {
  const jobs = new Map(); // tabId -> job
  const claimedDownloads = new Set(); // download ids already taken by a task
  const claimedGenMediaIds = new Map(); // mediaId -> { jobId, tabId, cookieStoreId, claimedAt, finishedAt }
  const CLAIMED_POST_FINISH_TTL_MS = 600_000;
  const CLAIMED_MAX_TTL_MS = 3_600_000;
  let jobSeq = 0;

  const sweepClaimedGenMediaIds = (now = Date.now()) => {
    for (const [mid, entry] of claimedGenMediaIds.entries()) {
      if (!entry) { claimedGenMediaIds.delete(mid); continue; }
      if ((entry.finishedAt && now - entry.finishedAt > CLAIMED_POST_FINISH_TTL_MS) ||
          (now - entry.claimedAt > CLAIMED_MAX_TTL_MS)) {
        claimedGenMediaIds.delete(mid);
      }
    }
  };

  const isClaimedBySibling = (mediaId, job) => {
    if (!mediaId) return false;
    const now = Date.now();
    const entry = claimedGenMediaIds.get(mediaId);
    if (entry) {
      if (entry.jobId === job?.jobId) return false;
      if (!entry.finishedAt || now - entry.finishedAt < CLAIMED_POST_FINISH_TTL_MS) {
        return true;
      }
      claimedGenMediaIds.delete(mediaId);
    }
    for (const other of jobs.values()) {
      if (other && other !== job && !other.closed && other.genIds && other.genIds.has(mediaId)) {
        return true;
      }
    }
    return false;
  };

  const claimMediaId = (mediaId, job) => {
    if (!mediaId || !job) return false;
    if (isClaimedBySibling(mediaId, job)) return false;
    const existing = claimedGenMediaIds.get(mediaId);
    if (!existing || existing.jobId !== job.jobId) {
      claimedGenMediaIds.set(mediaId, {
        jobId: job.jobId,
        tabId: job.tabId,
        cookieStoreId: job.cookieStoreId || '',
        claimedAt: Date.now(),
        finishedAt: 0
      });
    }
    return true;
  };

  const releaseJobClaimedMediaIds = job => {
    if (!job) return;
    const now = Date.now();
    let hasConcurrentSibling = false;
    for (const other of jobs.values()) {
      if (other && other !== job && !other.closed &&
          (!job.cookieStoreId || !other.cookieStoreId || other.cookieStoreId === job.cookieStoreId)) {
        hasConcurrentSibling = true;
        break;
      }
    }
    for (const [mid, entry] of claimedGenMediaIds.entries()) {
      if (entry && entry.jobId === job.jobId) {
        if (hasConcurrentSibling) {
          entry.finishedAt = now;
        } else {
          claimedGenMediaIds.delete(mid);
        }
      }
    }
    sweepClaimedGenMediaIds(now);
  };

  const rememberClaimed = id => {
    if (id == null) return;
    claimedDownloads.add(id);
    if (claimedDownloads.size > 500) claimedDownloads.delete(claimedDownloads.values().next().value);
  };
  const b64ToBytes = b64 => {
    const bin = atob(b64), out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };
  const sleep = ms => new Promise(r => setTimeout(r, ms * Math.max(0.7, Math.min(2, flags.speed || 1))));
  // Responses nest JSON inside JSON, so escapes can be doubled.
  const unescape = s => s.replace(/\\+u0026/g, '&').replace(/\\+u003d/g, '=').replace(/\\+\//g, '/');

  function onRequest(d) {
    const job = jobs.get(d.tabId);
    if (!job || job.closed) return {};
    let u; try { u = new URL(d.url); } catch (_) { return {}; }
    if (u.host === 'flow-content.google') {
      // The page itself loads the finished video: complete signed URL.
      if (u.pathname.startsWith('/video/') && u.searchParams.has('Signature')) {
        const id = u.pathname.split('/')[2];
        if (!job.signed[id]) { job.signed[id] = d.url; job.event(`页面加载了视频 ${id.slice(0, 8)}`); }
      }
      return {};
    }
    const rpc = u.searchParams.get('rpcids') || '';
    const generate = isGenerateRpc(rpc) || /generat/i.test(u.pathname);
    // What the page sends in the first 30 s after the click (for the run log: which call is Flow's generate call).
    const traced = job.trace && job.clickedAt > 1 && Date.now() - job.clickedAt < 30000 && d.method === 'POST' && job.trace.length < 40
      ? (job.trace.push({ p: u.pathname.split('/').slice(-2).join('/').slice(0, 40), rpc: rpc.slice(0, 24), n: 0 }), job.trace[job.trace.length - 1]) : null;
    // 600 个上限是防止页面请求太多一直缓存；生成请求本身不受这个上限限制，总是要读（同样移植自上面的仓库）
    if (!generate && job.requests++ > 600) return {};
    try {
      const f = api.webRequest.filterResponseData(d.requestId), dec = new TextDecoder(); let text = '';
      f.ondata = e => { if (text.length < 3000000) text += dec.decode(e.data, { stream: true }); f.write(e.data); };
      f.onstop = () => {
        f.close();
        const plain = unescape(text);
        const ids = new Set(plain.match(UUID) || []);
        if (job.allIds) for (const id of ids) job.allIds.add(id);
        // Finished videos come with a complete signed URL in Flow's own responses,
        // so the download does not depend on the page displaying the video.
        for (const m of plain.matchAll(SIGNED_VIDEO)) if (!job.signed[m[1]]) job.signed[m[1]] = m[0];
        if (!job.urlSample && /flow-content\.google\/video/.test(plain)) { const k = plain.indexOf('flow-content.google/video'); job.urlSample = plain.slice(Math.max(0, k - 20), k + 300); }
        if (!job.clickedAt) { for (const id of ids) job.seenBefore.add(id); return; }
        if (traced) traced.n = [...ids].filter(id => !job.seenBefore.has(id)).length;
        if (generate) {
          const prevSize = job.genIds.size;
          for (const id of ids) {
            if (job.seenBefore.has(id)) continue;
            if (claimMediaId(id, job)) {
              job.genIds.add(id);
            } else {
              job.seenBefore.add(id);
            }
          }
          if (!job.confirmed) { job.confirmed = true; job.event(`Flow 已接收生成请求（新编号 ${job.genIds.size} 个）`, { genIds: [...job.genIds] }); }
          else if (job.genIds.size > prevSize) { job.event('', { genIds: [...job.genIds] }); }
          const genErrRe = /(PUBLIC_ERROR[A-Z0-9_]*|AUDIO_GENERATION_FAILED|INVALID_ARGUMENT|RESOURCE_EXHAUSTED|INSUFFICIENT_CREDITS|PERMISSION_DENIED|UNUSUAL_ACTIVITY|ABUSE|POLICY_VIOLATION[A-Z0-9_]*|RAI_FILTER|RAI_BLOCKED|SAFETY_REASON|UNSAFE_GENERATION|include\s+a\s+minor|unsafe\s+context|this\s+result\s+was\s+blocked|violates?\s+our\s+polic(?:y|ies)|违反了?我们的政策|不安全的语境|未成年|音频生成失败|audio\s+generation\s+failed|policy)/i;
          const errMatch = plain.match(genErrRe);
          if (errMatch) {
            const idx = Number.isFinite(errMatch.index) ? errMatch.index : 0;
            job.generateError = plain.slice(Math.max(0, idx - 60), idx + 340);
          }
        }
      };
    } catch (_) {}
    return {};
  }
  function connect() {
    if (!api.webRequest?.filterResponseData) return;
    api.webRequest.onBeforeRequest.addListener(onRequest,
      { urls: ['https://flow.google.com/*', 'https://labs.google/*', 'https://*.googleapis.com/*', 'https://flow-content.google/*'], types: ['xmlhttprequest', 'other'] },
      ['blocking']);
  }

  const flags = { autoOnb: true, speed: 1 }; // set by the task scheduler from the ⚙ setting
  let bridgeSecretCache = '';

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
    if (typeof fetch !== 'function' || !extOrig) return { unavailable: true };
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
      const headers = { 'Content-Type': 'application/json', 'X-BAM-Ext': '1', 'X-BAM-Local': '1' };
      if (secret) headers['X-BAM-Bridge'] = secret;
      const r = await fetch(`${aiBase}/internal/trusted-click?ext=${encodeURIComponent(extOrig)}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload)
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j?.ok) {
        return {
          ok: false,
          error: j?.error || `宿主受信任点击 HTTP ${r.status}`,
          ...(j?.detail ? { detail: j.detail } : {})
        };
      }
      return { ok: true, method: j.method || 'host', target: j.target || '' };
    } catch (e) {
      return { unavailable: true, error: String(e && e.message || e) };
    }
  }

  // Security: Flow's Content-Security-Policy is never removed; frames upload natively through DOM slots.
  // A script injected into a hidden tab that never finishes loading waits forever (executeScript waits for the page).
  // Every phase gets a time limit, so a stuck tab frees its slot and the task moves on. Not the click: a click that
  // may have happened must never be treated as "not submitted".
  const PHASE_LIMIT = { prepare: 600000, click: 60000, locateClick: 60000, tileDownload: 180000, mediaDownload: 180000 };
  async function inject(tabId, phase, extra = {}) {
    const limit = PHASE_LIMIT[phase] ?? 120000;
    const state = { step: 0 };
    const run = injectNow(tabId, phase, extra, state);
    if (!limit) return run;
    let timer;
    try {
      return await Promise.race([run, new Promise((_, rej) => {
        timer = setTimeout(() => {
          const err = Error(`页面没有响应（${phase} 超过 ${limit / 1000} 秒）`);
          if ((phase === 'click' || (phase === 'locateClick' && extra.fallbackDomClick)) && state.step >= 2) err.maybeClicked = true;
          rej(err);
        }, limit);
      })]);
    } finally { clearTimeout(timer); }
  }
  async function injectNow(tabId, phase, extra, state = { step: 0 }) {
    // "Missing host permission for the tab" / "页面助手未加载": the tab is between pages (redirect / about:blank) for a moment: wait and try again.
    const transient = e => /host permission|about:blank|frame not found|no matching message handler|message manager disconnected|actor .* destroyed|unexpected error/i.test(String(e && e.message || e));
    const isHostPerm = e => /host permission|about:blank/i.test(String(e && e.message || e));
    const maxRetries = phase === 'snapshot' ? 0 : 5;
    const optsCode = `window.__bamSubmitOpts=${JSON.stringify({ phase, settings: DEFAULT_SETTINGS, autoOnb: !!flags.autoOnb, speed: flags.speed || 1, ...extra })};`;
    for (let n = 0; ; n++) {
      state.step = 0;
      try {
        await api.tabs.executeScript(tabId, { file: '/src/flow-page-lib.js' }); state.step = 1;
        await api.tabs.executeScript(tabId, { code: optsCode }); state.step = 2;
        const [result] = await api.tabs.executeScript(tabId, { file: '/src/flow-submit.js' });
        if (result && result.error === '页面助手未加载' && n < maxRetries) { await sleep(2000); continue; }
        return result;
      } catch (e) {
        // Never retry if phase === 'click' already entered flow-submit.js (step >= 2) and might have clicked.
        if (((phase === 'click' || (phase === 'locateClick' && extra.fallbackDomClick)) && state.step >= 2) || n >= maxRetries || !transient(e)) throw e;
        // On about:neterror / about:blank / discarded tabs, Firefox reports status==='complete' while throwing
        // "Missing host permission for the tab": after 1 retry, bail out so caller reloads/recreates the tab instead of wasting 12.5s.
        if (isHostPerm(e) && n >= 1 && api.tabs && typeof api.tabs.get === 'function') {
          const cur = await api.tabs.get(tabId).catch(() => null);
          if (!cur || cur.discarded || cur.status === 'complete') throw e;
        }
        await sleep(isHostPerm(e) ? 1500 : 2500);
      }
    }
  }

  const MIN_VIDEO_BYTES = 50 * 1024; // anything smaller is an error page, not a video
  async function downloadOnce(url, filename, cookieStoreId) {
    const runDownload = async () => {
      let id;
      try { id = await api.downloads.download({ url, filename, cookieStoreId, conflictAction: 'uniquify', saveAs: false }); rememberClaimed(id); }
      catch (e) { return { ok: false, error: '无法开始下载：' + (e.message || e) }; }
      for (let i = 0; i < 600; i++) {
        const [d] = await api.downloads.search({ id });
        if (d && d.state === 'complete') {
          const bytes = d.fileSize || d.bytesReceived || 0;
          if (!/^video\//i.test(d.mime || '') && !/application\/octet-stream/i.test(d.mime || '')) {
            await api.downloads.removeFile(id).catch(() => {}); await api.downloads.erase({ id }).catch(() => {});
            return { ok: false, error: `下载到的不是视频（${d.mime || '未知类型'}），已删除` };
          }
          if (bytes < MIN_VIDEO_BYTES) { await api.downloads.removeFile(id).catch(() => {}); await api.downloads.erase({ id }).catch(() => {}); return { ok: false, error: `下载的文件只有 ${bytes} 字节，不是完整视频` }; }
          return { ok: true, file: d.filename, bytes };
        }
        if (d && d.state === 'interrupted') { await api.downloads.erase({ id }).catch(() => {}); return { ok: false, error: '下载中断：' + d.error }; }
        await sleep(1000);
      }
      await api.downloads.cancel(id).catch(() => {});
      return { ok: false, error: '下载超过 10 分钟未完成' };
    };
    if (/^https?:/i.test(url || '') && root.BAMDownloadGate && typeof root.BAMDownloadGate.run === 'function') {
      return await root.BAMDownloadGate.run(runDownload);
    }
    return await runDownload();
  }
  // Let Flow start the download itself from the video tile's menu, then save that
  // file under our name. Works in hidden tabs (menus work there).
  async function downloadViaTile(tabId, ids, filename, cookieStoreId, strict = ids.length > 0, resolution = '720p') {
    const started = Date.now(); const seen = [];
    // Only this account's own download (several accounts may download at the same time).
    const onCreated = item => {
      if (seen.length || Date.parse(item.startTime) < started - 2000 || claimedDownloads.has(item.id)) return;
      if (item.cookieStoreId && item.cookieStoreId !== cookieStoreId) return;
      rememberClaimed(item.id); seen.push(item);
    };
    api.downloads.onCreated.addListener(onCreated);
    let menu;
    try {
      menu = await inject(tabId, 'tileDownload', { ids, strict, resolution }).catch(e => ({ error: String(e.message || e) }));
      if (!menu?.ok) {
        const ref = menu?.failed ? classifyFlowRefusal(menu.rawReason || menu.failed) : { matched: false };
        return {
          ok: false,
          error: ref.matched ? ref.message : ((menu?.pending || menu?.notFound || menu?.failed ? '' : '图块下载菜单：') + (menu?.error || '失败')),
          pending: !!menu?.pending,
          notFound: !!menu?.notFound,
          failed: ref.matched ? ref.message : (menu?.failed || null),
          ...(ref.matched || menu?.policy ? {
            policy: true,
            explicitPolicy: true,
            retryable: false,
            accountPenalty: false,
            refunded: true,
            errorClass: 'policy',
            policyCode: ref.policyCode || menu?.policyCode || '',
            rawReason: ref.rawReason || menu?.rawReason || ''
          } : {}),
          sample: menu?.sample || '',
          tiles: menu?.tiles,
          menu
        };
      }
      for (let i = 0; i < 60 && !seen.length; i++) await sleep(1000);
    } finally { api.downloads.onCreated.removeListener(onCreated); }
    const item = seen[0];
    if (!item) return { ok: false, error: '点了下载但浏览器没有开始下载', menu };
    if (/^https:/.test(item.url)) {
      // Re-save Flow's file under the task's name; drop Flow's copy.
      await api.downloads.cancel(item.id).catch(() => {}); await api.downloads.removeFile(item.id).catch(() => {}); await api.downloads.erase({ id: item.id }).catch(() => {});
      const r = await downloadOnce(item.url, filename, cookieStoreId);
      return { ...r, viaTile: true, menu };
    }
    // blob: download (a file held in the page): read the same bytes from the page and
    // save them under the task's name. If that fails, Flow's own copy is kept.
    if (/^blob:/.test(item.url)) {
      // Bytes cross from the page as a base64 string (binary page objects cannot be returned).
      const [res] = await api.tabs.executeScript(tabId, { code: `(async () => {
        try {
          // Page-owned blob: read it with the page's own fetch + FileReader (allowed in Firefox).
          const W = window.wrappedJSObject, url = ${JSON.stringify(item.url)};
          const resp = await W.fetch(url);
          if (!resp.ok) return { error: 'HTTP ' + resp.status };
          const blob = await resp.blob();
          const dataUrl = await new Promise((ok, fail) => { const fr = new W.FileReader();
            fr.addEventListener('load', () => ok(String(fr.result))); fr.addEventListener('error', () => fail(new Error('FileReader 失败'))); fr.readAsDataURL(blob); });
          return { b64: dataUrl.slice(dataUrl.indexOf(',') + 1) };
        } catch (e) { return { error: String(e && e.message || e) }; }
      })();` }).catch(e => [{ error: String(e.message || e) }]);
      const bytes = res?.b64 ? b64ToBytes(res.b64) : null;
      if (!bytes) menu.blobError = res?.error || '读取页面文件失败';
      if (bytes && bytes.byteLength >= MIN_VIDEO_BYTES) {
        const url = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
        let r;
        try {
          r = await downloadOnce(url, filename, cookieStoreId);
        } finally {
          try { URL.revokeObjectURL(url); } catch (_) {}
        }
        if (r.ok) {
          for (let i = 0; i < 30; i++) { const [d] = await api.downloads.search({ id: item.id }); if (!d || d.state !== 'in_progress') break; await sleep(1000); }
          await api.downloads.removeFile(item.id).catch(() => {}); await api.downloads.erase({ id: item.id }).catch(() => {});
          return { ...r, viaTile: true, menu };
        }
      }
    }
    // Otherwise keep Flow's file and verify it (the reason is kept in menu.blobError / keptFlowName).
    for (let i = 0; i < 600; i++) {
      const [d] = await api.downloads.search({ id: item.id });
      if (d?.state === 'complete') return /^video\//i.test(d.mime || '') || /\.mp4$/i.test(d.filename) ? { ok: true, file: d.filename, bytes: d.fileSize, viaTile: true, keptFlowName: true, menu } : { ok: false, error: '下载到的不是视频（' + d.mime + '）', menu };
      if (d?.state === 'interrupted') return { ok: false, error: '下载中断：' + d.error, menu };
      await sleep(1000);
    }
    return { ok: false, error: '下载超时', menu };
  }
  // Download one video by its media ID from its own page /project/<pid>/edit/<mediaId>
  // (video tiles carry no ID, so this is the only exact way). Flow's own file is never saved:
  // the page lib catches Flow's blob and we save the bytes under the task's name.
  const PROJECT_BASE = /^(https:\/\/[^/]+\/project\/[0-9a-f-]{36})/i;
  async function tabLoaded(tabId) {
    for (let i = 0; i < 60; i++) { const t = await api.tabs.get(tabId).catch(() => null); if (!t) return null; if (t.status === 'complete') return t; await sleep(500); }
    return api.tabs.get(tabId).catch(() => null);
  }
  async function downloadMedia(tabId, mediaId, filename, cookieStoreId, { reload = false, resolution = '720p' } = {}) {
    let tab = await api.tabs.get(tabId).catch(() => null);
    const base = (tab?.url || '').match(PROJECT_BASE)?.[1];
    if (!base) return { ok: false, error: '工作标签不在 Flow 项目里' };
    const target = `${base}/edit/${mediaId}?hl=zh-CN`; // same fixed UI language as everywhere
    let page = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      tab = await api.tabs.get(tabId).catch(() => null);
      if (!tab) return { ok: false, error: '工作标签被关闭' };
      if (reload || attempt > 0 || tab.url.split('?')[0] !== target.split('?')[0] || !/[?&]hl=zh-CN/.test(tab.url)) {
        await api.tabs.update(tabId, { url: target }); await sleep(800); await tabLoaded(tabId); await sleep(3000);
      }
      page = await inject(tabId, 'mediaDownload', { mediaId, resolution }).catch(e => ({ error: String(e.message || e) }));
      if (page?.ok || page?.pending || page?.failed || page?.emptyViewer) break;
    }
    if (!page?.ok) {
      const ref = page?.failed ? classifyFlowRefusal(page.rawReason || page.failed) : { matched: false };
      return {
        ok: false,
        pending: !!page?.pending,
        failed: ref.matched ? ref.message : (page?.failed || null),
        notFound: !!page?.notFound,
        emptyViewer: !!page?.emptyViewer,
        error: ref.matched ? ref.message : (page?.error || '失败'),
        ...(ref.matched || page?.policy ? {
          policy: true,
          explicitPolicy: true,
          retryable: false,
          accountPenalty: false,
          refunded: true,
          errorClass: 'policy',
          policyCode: ref.policyCode || page?.policyCode || '',
          rawReason: ref.rawReason || page?.rawReason || ''
        } : {}),
        menu: { ...(page || {}), b64: undefined }
      };
    }
    const bytes = b64ToBytes(page.b64);
    if (bytes.byteLength < MIN_VIDEO_BYTES) return { ok: false, error: `视频文件只有 ${bytes.byteLength} 字节` };
    const url = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
    try {
      const r = await downloadOnce(url, filename, cookieStoreId);
      return { ...r, flowName: page.flowName, viaMedia: true };
    } finally { try { URL.revokeObjectURL(url); } catch (_) {} }
  }
  const FLOW_AUDIO_REFUSAL_RE = /(?:音频生成失败|音訊產生失敗|音訊生成失敗|语音生成失败|語音產生失敗|audio\s+generation\s+failed|failed\s+to\s+generate\s+audio|couldn['’]t\s+generate\s+audio|AUDIO_GENERATION_FAILED|PUBLIC_ERROR_AUDIO[A-Z0-9_]*)/i;
  const FLOW_MINOR_SAFETY_RE = /(?:include\s+a\s+minor|unsafe\s+context|this\s+result\s+was\s+blocked|result\s+was\s+blocked|violates?\s+our\s+polic(?:y|ies)|违反了?我们的(?:政策|准则|条款)|違反了?我們的(?:政策|準則|條款)|不安全的语境|不安全的語境|未成年|儿童安全|兒童安全|此结果已被(?:拦截|屏蔽|封锁)|此結果已被(?:攔截|封鎖)|PUBLIC_ERROR_MINOR[A-Z0-9_]*|PUBLIC_ERROR_PROMINENT_PEOPLE[A-Z0-9_]*|POLICY_VIOLATION[A-Z0-9_]*|RAI_(?:FILTER|BLOCKED)[A-Z0-9_]*|SAFETY_REASON[A-Z0-9_]*|UNSAFE_GENERATION[A-Z0-9_]*)/i;
  const FLOW_UPSCALE_ONLY_RE = /(高清重塑失败|重塑失败|放大失败|upscale\s*failed|couldn['’]t\s*upscale|failed\s*to\s*upscale)/i;
  function classifyFlowRefusal(rawText) {
    const cleaned = String(rawText || '')
      .replace(/\s+/g, ' ')
      .replace(/^(?:生成失败[：:\s]*)/, '')
      .replace(/^(?:error_outline|error|warning|warning_amber|report|block|info)\s+/i, '')
      .replace(/\s+(?:close|dismiss|refresh|undo|delete_forever)$/i, '')
      .trim()
      .slice(0, 220);
    if (!cleaned || FLOW_UPSCALE_ONLY_RE.test(cleaned)) return { matched: false };
    if (FLOW_AUDIO_REFUSAL_RE.test(cleaned)) {
      const codeMatch = cleaned.match(/PUBLIC_ERROR_[A-Z0-9_]+|AUDIO_GENERATION_FAILED/i);
      return {
        matched: true,
        kind: 'audio',
        policy: true,
        explicitPolicy: true,
        retryable: false,
        accountPenalty: false,
        refunded: true,
        errorClass: 'policy',
        policyCode: (codeMatch ? codeMatch[0] : 'AUDIO_GENERATION_FAILED').toUpperCase(),
        rawReason: cleaned,
        message: 'Flow 音频生成失败（点数已退还，请调整提示词或改用无声视频）'
      };
    }
    if (FLOW_MINOR_SAFETY_RE.test(cleaned)) {
      const codeMatch = cleaned.match(/PUBLIC_ERROR_[A-Z0-9_]+|POLICY_VIOLATION[A-Z0-9_]*|RAI_(?:FILTER|BLOCKED)[A-Z0-9_]*|SAFETY_REASON[A-Z0-9_]*|UNSAFE_GENERATION[A-Z0-9_]*/i);
      const policyCode = (codeMatch ? codeMatch[0] : (/minor|未成年|儿童|兒童/i.test(cleaned) ? 'PUBLIC_ERROR_MINOR' : 'POLICY_VIOLATION')).toUpperCase();
      const prefix = '内容被 Flow 安全策略拦截（可能涉及未成年人或敏感画面，点数已退还，请勿换号重试，建议改用 Muse）';
      const onlyCode = /^[A-Z0-9_]+$/.test(cleaned);
      const message = cleaned.startsWith('内容被 Flow 安全策略拦截')
        ? cleaned
        : (onlyCode ? `${prefix} [${cleaned}]` : `${prefix}：${cleaned}`);
      return {
        matched: true,
        kind: 'minor_or_safety',
        policy: true,
        explicitPolicy: true,
        retryable: false,
        accountPenalty: false,
        refunded: true,
        errorClass: 'policy',
        policyCode,
        rawReason: cleaned,
        message
      };
    }
    return { matched: false };
  }
  function classifyFlowErrorText(text) {
    const s = String(text || '');
    if (!s) return '';
    if (classifyFlowRefusal(s).matched) return 'policy';
    if (/POLICY_VIOLATION|RAI_(?:FILTER|BLOCKED)|SAFETY_REASON|UNSAFE_GENERATION|PUBLIC_ERROR_MINOR|PUBLIC_ERROR_PROMINENT_PEOPLE/i.test(s)) return 'policy';
    if (/UNUSUAL_ACTIVITY|ABUSE|异常活动|異常活動|滥用|濫用/i.test(s)) return 'unusual';
    if (/RESOURCE_EXHAUSTED|INSUFFICIENT_CREDITS/i.test(s)) return 'quota';
    if (/INVALID_ARGUMENT/i.test(s)) return 'invalid';
    if (/PUBLIC_ERROR_|policy/i.test(s)) return 'policy';
    if (/MEDIA_GENERATION_STATUS_(?:FAILED|CANCELLED|CANCELED|REJECTED|BLOCKED)/i.test(s)) return 'failed';
    return '';
  }
  function summarizeSignedDiag(items) {
    return (items || []).map(i => {
      const tag = [i.errorClass, i.statusCode, i.policyCode].filter(Boolean).join('/') || (i.error ? `err:${i.error}` : `HTTP${i.status || '?'}`);
      const snip = i.snippet ? ` "${i.snippet.slice(0, 120)}"` : '';
      return `${String(i.id || '').slice(0, 8)}[${tag}]${snip}`;
    }).join(' ; ').slice(0, 360);
  }
  // Lightweight read-only as29s RPC probe: never triggers download.
  async function probeSignedUrls(tabId, ids) {
    const list = Array.isArray(ids) ? ids.filter(Boolean) : [];
    if (!list.length) return { ok: false, error: '没有视频编号', items: [], hit: null, failed: null, pending: false, diag: '' };
    const r = await inject(tabId, 'signedUrls', { ids: list }).catch(e => ({ ok: false, error: String(e && e.message || e) }));
    if (!r?.ok) return { ok: false, error: r?.error || '查询下载地址失败', items: [], hit: null, failed: null, pending: false, diag: '' };
    const items = Array.isArray(r.items) ? r.items : [];
    const diag = summarizeSignedDiag(items);
    const hit = items.find(i => i && i.url) || null;
    const failed = !hit ? (items.find(i => i && i.failed) || null) : null;
    const pending = !hit && !failed && items.some(i => i && i.pending);
    return { ok: true, items, hit, failed, pending, diag };
  }
  // Fast path (~2 s): ask Flow for the signed URL of the task's video and download it directly
  // under the task's name. The signed URL needs no cookies. Works from any page of the account.
  async function fastDownload(tabId, ids, filename, cookieStoreId, cloudDeliver, onDownloadReady) {
    const probe = await probeSignedUrls(tabId, ids);
    if (!probe.ok) return { ok: false, error: probe.error || '查询下载地址失败' };
    const diagSummary = probe.diag;
    const hit = probe.hit;
    if (hit) {
      if (typeof onDownloadReady === 'function') await onDownloadReady({ mediaId: hit.id, url: hit.url });
      let cloudVideoUrl = '';
      if (typeof cloudDeliver === 'function') {
        const cr = await cloudDeliver(hit.url).catch(() => null);
        if (cr?.cloudVideoUrl) cloudVideoUrl = cr.cloudVideoUrl;
        if (cr && cr.handled && cr.skipLocalDownload) {
          return { ok: true, file: '', cloudOnly: true, cloudVideoUrl, mediaId: hit.id, videoId: hit.videoId, fast: true, url: hit.url };
        }
      }
      const d = await downloadOnce(hit.url, filename, cookieStoreId);
      return { ...d, ...(cloudVideoUrl ? { cloudVideoUrl } : {}), mediaId: hit.id, videoId: hit.videoId, fast: true, url: hit.url };
    }
    const failed = probe.failed;
    if (failed) {
      const ref = classifyFlowRefusal(failed.rawReason || failed.refusalMessage || `${failed.policyCode || ''} ${failed.snippet || ''}`);
      const errorClass = ref.matched ? 'policy' : (failed.errorClass || (failed.explicitPolicy ? 'policy' : classifyFlowErrorText(`${failed.policyCode || ''} ${failed.statusCode || ''} ${failed.snippet || ''}`)) || 'failed');
      const isPolicy = errorClass === 'policy' || Boolean(failed.explicitPolicy);
      const codeTag = [ref.policyCode || failed.policyCode, failed.statusCode].filter(Boolean).join(' / ');
      const failMsg = ref.matched ? ref.message : (codeTag ? `云端生成失败（${codeTag}）` : '云端生成失败');
      return {
        ok: false,
        failed: failMsg,
        error: failMsg,
        policy: isPolicy,
        explicitPolicy: isPolicy,
        ...(isPolicy ? { retryable: false, accountPenalty: false, refunded: true } : {}),
        errorClass,
        policyCode: ref.policyCode || failed.policyCode || '',
        ...(ref.rawReason ? { rawReason: ref.rawReason } : {}),
        statusCode: failed.statusCode || '',
        mediaId: failed.id,
        diag: diagSummary
      };
    }
    return { ok: false, pending: probe.pending, error: '还没有下载地址', diag: diagSummary };
  }
  // Try each candidate ID (the generate response can list several UUIDs).
  async function downloadMediaAny(tabId, ids, filename, cookieStoreId, opts) {
    const fast = await fastDownload(tabId, ids, filename, cookieStoreId, opts?.cloudDeliver, opts?.onDownloadReady);
    if (fast.ok || fast.failed || fast.pending) return fast;
    let last = { ok: false, notFound: true, error: '没有视频编号' };
    for (const id of ids) {
      last = await downloadMedia(tabId, id, filename, cookieStoreId, opts);
      if (last.ok) {
        if (typeof opts?.onDownloadReady === 'function') await opts.onDownloadReady({ mediaId: id, url: null });
        return { ...last, mediaId: id };
      }
      if (last.pending || last.failed) return { ...last, mediaId: id };
    }
    return last;
  }

  // Download with retries; if the signed URL stopped working, fetch a fresh one
  // by reloading the project page (never regenerates).
  async function download(url, filename, cookieStoreId, refresh) {
    let r = await downloadOnce(url, filename, cookieStoreId);
    if (r.ok) return r;
    await sleep(3000);
    r = await downloadOnce(url, filename, cookieStoreId);
    if (r.ok || !refresh) return r;
    const fresh = await refresh().catch(() => null);
    if (!fresh) return { ok: false, error: r.error + '；重新获取下载地址也失败' };
    return downloadOnce(fresh, filename, cookieStoreId);
  }

  /* opts: { tabId, cookieStoreId, settings, prompt, image:{name,type,base64}, maxCost, filename }
   * onEvent(text, patch) reports progress. Resolves with
   * { clicked, ok, stage, cost, mediaId, file, error, unknown } — never clicks twice. */
  async function runJob(opts, onEvent = () => {}) {
    if (jobs.has(opts.tabId)) throw Error('这个标签已有任务在运行');
    const job = { jobId: `flow_${Date.now()}_${++jobSeq}`, tabId: opts.tabId, cookieStoreId: opts.cookieStoreId || '', requests: 0, signed: {}, genIds: new Set(), seenBefore: new Set(), clickedAt: 0, confirmed: false, closed: false, trace: [],
      event: (text, patch) => onEvent(text, patch) };
    jobs.set(opts.tabId, job);
    const allImages = Array.isArray(opts.images) && opts.images.length
      ? opts.images.filter(Boolean).slice(0, 4)
      : [opts.image, opts.endImage, ...(opts.extraImages || [])].filter(Boolean).slice(0, 4);
    const norm = root.BAMPlatforms?.flow?.normalize || (s => s); // Veo：固定 720p · 8 秒
    const settings = norm({ ...DEFAULT_SETTINGS, ...(opts.settings || {}), imageCount: allImages.length });
    try {
      return await withTabActiveGuard(opts.tabId, async () => {
      job.event(`准备：清理输入框、设置参数、上传图片（${allImages.length} 张）、写生成词`, { stage: '准备中' });
      let prep;
      try { prep = await inject(opts.tabId, 'prepare', { settings, prompt: opts.prompt, image: allImages[0], endImage: allImages[1] || null, extraImages: allImages.slice(2), images: allImages, fastOnly: false, maxCost: opts.maxCost || 0, cost: opts.cost ?? null }); }
      catch (e) { prep = { ok: false, error: String(e && e.message || e) }; }
      const cost = prep?.settings?.cost ?? null;
      if (!prep?.ok) return { clicked: false, ok: false, stage: 'prepare', cost, unusual: /异常活动/.test(prep?.error || ''), needsHuman: !!prep?.needsHuman, human: prep?.human || '', error: prep?.error || '准备失败', detail: prep };
      job.event(`准备完成（${prep.path === 'fast' ? '快速模式' : '点页面'}，消耗 ${cost ?? '?'} 点）`, { cost });
      // Paused while preparing: stop here, before anything is submitted (nothing spent).
      if (opts.stop && opts.stop()) return { clicked: false, ok: false, stage: 'prepare', paused: true, cost, error: '已暂停' };
      if (api.tabs?.get) {
        const preTab = await api.tabs.get(opts.tabId).catch(() => null);
        if (/\/404(?:\?|$)/i.test(preTab?.url || '')) {
          return { clicked: false, ok: false, stage: 'project', project404: true, requeue: true, free: true, error: 'Flow 项目页 404（找不到项目），自动重建项目重试' };
        }
      }
      // Sleep human jitter BEFORE locateClick so button bounding rect coordinates are 0ms fresh at click time
      await sleep(800 + Math.random() * 1000);
      if (opts.stop && opts.stop()) return { clicked: false, ok: false, stage: 'prepare', paused: true, cost, error: '已暂停' };
      const locateBtnCoords = () => inject(opts.tabId, 'locateClick', { settings, prompt: opts.prompt, imageCount: allImages.length })
        .catch(e => ({ ok: false, error: String(e && e.message || e) }));
      let loc = await locateBtnCoords();
      if (!loc?.ok || !loc.coords) {
        return { clicked: false, ok: false, stage: 'click', cost, unusual: /异常活动/.test(loc?.error || ''), error: loc?.error || '生成按钮定位失败' };
      }
      job.clickedAt = Date.now();
      // The request budget is for the watch after the click: preparing (uploads, polling) must not use it up.
      const prepRequests = job.requests; job.requests = 0;
      let trustedClickSucceeded = false;
      let lastTrustedClickErr = '';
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
      if (!clickRes?.ok) {
        const tcErr = clickRes?.error || clickRes?.detail || (clickRes?.unavailable ? 'trusted_click_unavailable' : 'trusted_click_failed');
        lastTrustedClickErr = tcErr;
        job.trace.push('tc_err:' + tcErr);
        job.event('受信任点击未命中：' + tcErr);
        // Retry locateClick + hostTrustedClick ONCE (250ms later after re-ensuring tab active state) before DOM fallback
        await sleep(250);
        await setTabActiveState(opts.tabId, true, 180000).catch(() => {});
        const loc2 = await locateBtnCoords();
        if (loc2?.ok && loc2.coords) {
          loc = loc2;
          job.clickedAt = Date.now();
          clickRes = await callHostClick(loc);
          if (!clickRes?.ok) {
            const tcErr2 = clickRes?.error || clickRes?.detail || (clickRes?.unavailable ? 'trusted_click_unavailable' : 'trusted_click_failed');
            lastTrustedClickErr = tcErr2;
            job.trace.push('tc_err:' + tcErr2);
            job.event('受信任点击重试仍未命中：' + tcErr2);
          }
        } else if (loc2?.error) {
          lastTrustedClickErr = loc2.error;
          job.trace.push('tc_locate_err:' + loc2.error);
          job.event('受信任点击重定位失败：' + loc2.error);
        }
      }
      if (clickRes?.ok) {
        trustedClickSucceeded = true;
        await sleep(5000);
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
                job.event(`受信任点击未触发请求（target=${retryRes.target || 'none'}），已补发一次受信任点击`, { stage: '生成中' });
              }
            }
          }
        }
      } else {
        const fbRes = await runDomFallbackClick();
        if (fbRes?.maybeClicked) return { clicked: true, ok: false, stage: 'generate', cost, unknown: true, error: fbRes.error };
        if (!fbRes?.ok && !fbRes?.clicked) {
          return {
            clicked: false,
            ok: false,
            stage: 'click',
            cost,
            clickFailed: true,
            unusual: /异常活动/.test(fbRes?.error || ''),
            error: fbRes?.error || (lastTrustedClickErr ? '受信任点击未生效：' + lastTrustedClickErr : '未点击')
          };
        }
      }
      if (!usedDomFallback) {
        job.event(`已点击生成（受信任点击 ${clickRes.method || 'host'}/${clickRes.target || '?'}）`, { stage: '生成中' });
      } else {
        job.event('已点击生成（按钮直点，仅一次）', { stage: '生成中' });
      }
      const before = {
        videos: new Set(prep.before?.videos || []),
        failures: (prep.before?.failures || []).length,
        failureSet: new Set(prep.before?.failures || []),
        toastSeq: Number(prep.before?.toastSeq) || 0,
        gridTiles: typeof prep.before?.gridTiles === 'number' ? prep.before.gridTiles : null
      };
      const initProjectTab = api.tabs?.get ? await api.tabs.get(opts.tabId).catch(() => null) : null;
      const projectBase = (initProjectTab?.url || '').match(PROJECT_BASE)?.[1] || '';
      const findNewFailure = stObj => {
        if (Array.isArray(stObj?.recentToasts)) {
          const freshToasts = stObj.recentToasts.filter(x => x && x.text && (
            (Number.isFinite(Number(x.seq)) && Number(x.seq) > before.toastSeq) ||
            (!Number.isFinite(Number(x.seq)) && Number(x.at) >= job.clickedAt)
          ));
          if (freshToasts.length) return freshToasts[freshToasts.length - 1].text;
        }
        const list = stObj?.failures || [];
        const fresh = list.filter(f => !before.failureSet.has(f));
        if (fresh.length) return fresh[fresh.length - 1];
        if (list.length > before.failures) return list[list.length - 1];
        return '';
      };
      const end = Date.now() + 15 * 60000;
      let nudged = 0, idleSince = 0, triedRedirect = false, tabFreed = false, watchIter = 0;
      let sawPendingTile = false, maxPercent = 0;
      const notifyDownloadReady = async info => {
        if (info?.mediaId) claimMediaId(info.mediaId, job);
        if (tabFreed) return;
        tabFreed = true;
        job.closed = true;
        jobs.delete(opts.tabId);
        job.event('视频已生成，开始下载', { stage: '下载中', mediaId: info.mediaId });
        if (typeof opts.onDownloadReady === 'function') await opts.onDownloadReady({ ...info, cost });
      };
      while (Date.now() < end) {
        await sleep(5000);
        watchIter++;
        // Stopped by the person (暂停 / 删除 after the click): stop watching; the video stays in the project.
        if (opts.abort && opts.abort()) {
          if (!tabFreed) { job.closed = true; jobs.delete(opts.tabId); }
          return { clicked: true, ok: false, stage: 'generate', cost, stopped: true, error: '已手动停止' };
        }
        if (!tabFreed && api.tabs?.get) {
          const liveTab = await api.tabs.get(opts.tabId).catch(() => null);
          if (!liveTab) return { clicked: true, ok: false, stage: 'generate', cost, genIds: job.genIds.size ? [...job.genIds] : undefined, unknown: true, error: '工作标签页已被关闭' };
          if (/\/404(?:\?|$)/i.test(liveTab.url || '') && !job.confirmed && job.genIds.size === 0) {
            return { clicked: false, ok: false, stage: 'project', project404: true, requeue: true, free: true, error: 'Flow 项目页 404（找不到项目），自动重建项目重试' };
          }
        }
        const pick = () => {
          const known = Object.keys(job.signed).filter(k => !isClaimedBySibling(k, job));
          const id = known.find(k => job.genIds.has(k)) || (job.genIds.size ? null : known.find(k => !job.seenBefore.has(k)));
          if (!id || !claimMediaId(id, job)) return null;
          return { id, url: job.signed[id] };
        };
        let found = pick();
        if (job.generateError && !found) {
          // Flow refused the request: nothing was generated and no credits were used.
          const ref = classifyFlowRefusal(job.generateError);
          const errorClass = ref.matched ? 'policy' : (classifyFlowErrorText(job.generateError) || 'failed');
          const unusual = errorClass === 'unusual';
          const policy = errorClass === 'policy';
          const quota = errorClass === 'quota';
          const errMsg = ref.matched
            ? ref.message
            : unusual
              ? 'Flow 判定该账号异常/滥用，拒绝了这次生成'
              : quota
                ? 'Flow 提示点数/配额不足：' + job.generateError.slice(0, 140)
                : policy
                  ? 'Flow 内容政策拒绝：' + job.generateError.slice(0, 160)
                  : 'Flow 拒绝：' + job.generateError.slice(0, 160);
          return {
            clicked: true, ok: false, stage: 'generate', cost, rejected: true,
            ...(policy ? { retryable: false, accountPenalty: false, refunded: true } : {}),
            ...(ref.policyCode ? { policyCode: ref.policyCode } : {}),
            ...(ref.rawReason ? { rawReason: ref.rawReason } : {}),
            unusual, policy, quota, errorClass,
            diag: job.generateError.slice(0, 220),
            error: errMsg
          };
        }
        let st = null;
        try { st = await inject(opts.tabId, 'status'); } catch (_) {}
        // Flow's abuse / unusual-activity notice and no sign the request was accepted: it was refused.
        if (st?.unusual && !job.confirmed && !found) return { clicked: true, ok: false, stage: 'generate', cost, rejected: true, unusual: true, errorClass: 'unusual', error: '页面提示异常活动/滥用，生成被拒绝' };
        if (st?.unusual) return { clicked: true, ok: false, stage: 'generate', cost, unusual: true, errorClass: 'unusual', genIds: job.genIds.size ? [...job.genIds] : undefined, error: '页面出现“异常活动”提示', unknown: !found };
        const newFail = st ? findNewFailure(st) : '';
        if (newFail && !found) {
          const ref = classifyFlowRefusal(newFail);
          if (ref.matched) {
            return {
              clicked: true, ok: false, stage: 'generate', cost,
              genIds: job.genIds.size ? [...job.genIds] : undefined,
              policy: true, retryable: false, accountPenalty: false, refunded: true,
              errorClass: 'policy', policyCode: ref.policyCode, rawReason: ref.rawReason,
              error: ref.message
            };
          }
          const refunded = /点数已退还|點數已退還|credits?\s+(?:have\s+been\s+|were\s+)?refunded/i.test(newFail);
          return { clicked: true, ok: false, stage: 'generate', cost, ...(refunded ? { refunded: true } : {}), genIds: job.genIds.size ? [...job.genIds] : undefined, error: '生成失败：' + newFail };
        }
        // 页面上出现了生成进度 = Flow 已经接收（2026-11-07：生成请求有时直到生成结束才被看到，进度跑到 100% 后
        // 先报了「没看到生成请求」，其实那条是被政策拒绝的失败片段）。看到进度就按已接收处理，后面照常认失败卡片 / 下载。
        if (st?.pendingTiles) {
          sawPendingTile = true;
          for (const p of (st.percents || [])) {
            const pctNum = parseInt(String(p).replace(/\D+/g, ''), 10);
            if (Number.isFinite(pctNum) && pctNum > maxPercent) maxPercent = pctNum;
          }
          if (!job.confirmed) { job.confirmed = true; job.event('页面出现生成进度，Flow 已接收', { stage: '生成中' }); }
        }
        if (!job.confirmed && Date.now() - job.clickedAt > 40000 && !st?.pendingTiles) {
          const formatTrace = x => typeof x === 'string'
            ? x
            : `${x.p}${x.rpc ? '?' + x.rpc : ''}${x.n ? '+' + x.n : ''}`;
          job.event('点击后的请求（准备阶段 ' + prepRequests + ' 个）：' + (job.trace.map(formatTrace).join(' ') || '无'));
          if (!trustedClickSucceeded && job.genIds.size === 0) {
            const tcErr = lastTrustedClickErr || 'trusted_click_failed';
            return {
              clicked: false,
              ok: false,
              stage: 'click',
              cost,
              unknown: false,
              clickFailed: true,
              requeue: true,
              error: '受信任点击未生效（未发出生成请求）：' + tcErr
            };
          }
          const recentTrace = job.trace.slice(-5).map(formatTrace).join(', ');
          return {
            clicked: true,
            ok: false,
            stage: 'generate',
            cost,
            genIds: job.genIds.size ? [...job.genIds] : undefined,
            unknown: true,
            error: `点击后没有看到生成请求，结果未知（不会重复提交，请在 Flow 中核对）${recentTrace ? ' [trace: ' + recentTrace + ']' : ''}`
          };
        }
        if (st) job.event(st.pendingTiles ? `生成中 ${st.percents.join(' ')}` : '等待视频出现', { stage: '生成中' });
        // RPC-First Polling: every 2nd loop (~10s), proactively query as29s even while DOM shows pendingTiles (or if status injection failed).
        let rpcPending = false;
        let probedThisTick = false;
        if (!found && job.confirmed && job.genIds.size > 0 && watchIter % 2 === 0) {
          probedThisTick = true;
          const probe = await probeSignedUrls(opts.tabId, [...job.genIds]);
          if (probe.hit) {
            const hit = probe.hit;
            await notifyDownloadReady({ mediaId: hit.id, url: hit.url });
            let cloudVideoUrl = '';
            if (typeof opts.cloudDeliver === 'function') {
              const cr = await opts.cloudDeliver(hit.url).catch(() => null);
              if (cr?.cloudVideoUrl) cloudVideoUrl = cr.cloudVideoUrl;
              if (cr && cr.handled && cr.skipLocalDownload) {
                return { clicked: true, ok: true, stage: 'done', cost, mediaId: hit.id, file: '', cloudOnly: true, cloudVideoUrl, url: hit.url };
              }
            }
            const d = await downloadOnce(hit.url, opts.filename, opts.cookieStoreId);
            return d.ok
              ? { clicked: true, ok: true, stage: 'done', cost, mediaId: hit.id, file: d.file || '', ...(cloudVideoUrl ? { cloudVideoUrl } : {}), bytes: d.bytes, url: hit.url }
              : { clicked: true, ok: false, stage: 'download', cost, mediaId: hit.id, genIds: [...job.genIds], url: hit.url, error: d.error || '下载未完成' };
          }
          if (probe.failed) {
            const item = probe.failed;
            const ref = classifyFlowRefusal(item.rawReason || item.refusalMessage || `${item.policyCode || ''} ${item.snippet || ''}`);
            const errorClass = ref.matched ? 'policy' : (item.errorClass || (item.explicitPolicy ? 'policy' : classifyFlowErrorText(`${item.policyCode || ''} ${item.statusCode || ''} ${item.snippet || ''}`)) || 'failed');
            const isPolicy = errorClass === 'policy';
            const codeTag = [ref.policyCode || item.policyCode, item.statusCode].filter(Boolean).join(' / ');
            if (probe.diag) job.event(`Flow as29s 轮询返回失败：${probe.diag}`);
            return {
              clicked: true,
              ok: false,
              stage: 'generate',
              cost,
              mediaId: item.id,
              policy: isPolicy,
              ...(isPolicy ? { retryable: false, accountPenalty: false, refunded: true } : {}),
              unusual: errorClass === 'unusual',
              quota: errorClass === 'quota',
              errorClass,
              policyCode: ref.policyCode || item.policyCode || '',
              ...(ref.rawReason ? { rawReason: ref.rawReason } : {}),
              diag: probe.diag || '',
              error: ref.matched ? ref.message : (codeTag ? `云端生成失败（${codeTag}）` : '云端生成失败')
            };
          }
          if (probe.pending) {
            rpcPending = true;
            idleSince = 0;
          }
        }
        // Fast path: as soon as Flow shows nothing generating, ask for this video's signed URL.
        if (!found && !probedThisTick && st && !st.pendingTiles && job.confirmed && job.genIds.size) {
          const fast = await fastDownload(opts.tabId, [...job.genIds], opts.filename, opts.cookieStoreId, opts.cloudDeliver, notifyDownloadReady);
          if (fast.ok) return { clicked: true, ok: true, stage: 'done', cost, mediaId: fast.mediaId, file: fast.file || '', cloudOnly: !!fast.cloudOnly, cloudVideoUrl: fast.cloudVideoUrl || '', bytes: fast.bytes, url: fast.url };
          if (fast.failed) {
            const ref = classifyFlowRefusal(fast.rawReason || fast.failed);
            const errorClass = ref.matched ? 'policy' : (fast.errorClass || (fast.explicitPolicy ? 'policy' : 'failed'));
            const isPolicy = errorClass === 'policy';
            if (fast.diag) job.event(`Flow as29s 抓包返回失败：${fast.diag}`);
            return {
              clicked: true,
              ok: false,
              stage: 'generate',
              cost,
              mediaId: fast.mediaId,
              policy: isPolicy,
              ...(isPolicy ? { retryable: false, accountPenalty: false, refunded: true } : {}),
              unusual: errorClass === 'unusual',
              quota: errorClass === 'quota',
              errorClass,
              policyCode: ref.policyCode || fast.policyCode || '',
              ...(ref.rawReason || fast.rawReason ? { rawReason: ref.rawReason || fast.rawReason } : {}),
              diag: fast.diag || '',
              error: ref.matched ? ref.message : (fast.failed || '生成失败（云端）')
            };
          }
          if (fast.pending) { rpcPending = true; idleSince = 0; }
          if (tabFreed || fast.mediaId) {
            return { clicked: true, ok: false, stage: 'download', cost, mediaId: fast.mediaId || [...job.genIds][0] || null, genIds: [...job.genIds], url: fast.url || null, error: fast.error || '下载未完成' };
          }
        }
        // When nothing is pending any more, make the page load the newest tile's video.
        if (!found && !rpcPending && st && !st.pendingTiles && job.confirmed && nudged < 3) {
          nudged++;
          await api.tabs.executeScript(opts.tabId, { code: `(() => { const t = document.querySelector('flow-grid-tile-container, [data-tile-id]'); if (t) { t.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); t.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true })); } })();` }).catch(() => {});
          await sleep(3000); found = pick();
        }
        // Generation finished (or vanished) and the hidden page has not loaded a signed video URL yet.
        // 2026-12-19: Omni 1.2 Flash often drops the % indicator around 12%-16% before the finished tile appears;
        // wait 28s instead of 10s so normal transcode/render gaps are never misclassified as mid-gen deletion.
        if (!found && st && !st.pendingTiles && !rpcPending && job.confirmed) idleSince = idleSince || Date.now(); else if (st?.pendingTiles || rpcPending) idleSince = 0;
        const idleThreshold = sawPendingTile ? 28000 : 35000;
        if (!found && !triedRedirect && idleSince && Date.now() - idleSince > idleThreshold) {
          triedRedirect = true;
          // Do NOT switch stage to '下载中' before confirming a video truly exists; notifyDownloadReady switches it once found.
          job.event(`校验视频页面与下载菜单（${settings.resolution || '720p'} 原始尺寸）`, { stage: '生成中', genIds: [...job.genIds] });
          job.closed = true; jobs.delete(opts.tabId);
          const dl = job.genIds.size ? await downloadMediaAny(opts.tabId, [...job.genIds], opts.filename, opts.cookieStoreId, { cloudDeliver: opts.cloudDeliver, onDownloadReady: notifyDownloadReady, resolution: settings.resolution })
            : await downloadViaTile(opts.tabId, [], opts.filename, opts.cookieStoreId, false, settings.resolution);
          if (dl.ok && !tabFreed) await notifyDownloadReady({ mediaId: dl.mediaId || [...job.genIds][0] || null, url: dl.url || null });
          if (dl.ok && dl.keptFlowName) job.event('未能按任务命名，保留了 Flow 的文件名：' + (dl.menu?.blobError || ''));
          if (dl.ok) return { clicked: true, ok: true, stage: 'done', cost, mediaId: dl.mediaId || [...job.genIds][0] || null, file: dl.file || '', cloudOnly: !!dl.cloudOnly, cloudVideoUrl: dl.cloudVideoUrl || '', url: dl.url || null, bytes: dl.bytes };
          if (dl.failed) {
            const ref = classifyFlowRefusal(dl.rawReason || dl.failed);
            const errorClass = ref.matched ? 'policy' : (dl.errorClass || (dl.explicitPolicy ? 'policy' : 'failed'));
            const isPolicy = errorClass === 'policy' || Boolean(dl.policy);
            return {
              clicked: true, ok: false, stage: 'generate', cost,
              mediaId: dl.mediaId || null,
              policy: isPolicy,
              ...(isPolicy ? { retryable: false, accountPenalty: false, refunded: true } : {}),
              unusual: errorClass === 'unusual',
              quota: errorClass === 'quota',
              errorClass,
              policyCode: ref.policyCode || dl.policyCode || '',
              ...(ref.rawReason || dl.rawReason ? { rawReason: ref.rawReason || dl.rawReason } : {}),
              diag: dl.diag || '',
              error: ref.matched ? ref.message : (/^(?:内容被 Flow|Flow 音频生成失败|生成失败：)/.test(String(dl.failed)) ? dl.failed : ('生成失败：' + dl.failed))
            };
          }
          if (tabFreed) return { clicked: true, ok: false, stage: 'download', cost, mediaId: dl.mediaId || [...job.genIds][0] || null, genIds: job.genIds.size ? [...job.genIds] : undefined, url: dl.url || null, error: dl.error || '下载未完成' };
          job.closed = false; jobs.set(opts.tabId, job);
          // Always restore the tab from /edit/<id> back to the project root page so we never spin blindly on an invalid edit URL!
          if (projectBase && api.tabs?.get && api.tabs?.update) {
            const curTab = await api.tabs.get(opts.tabId).catch(() => null);
            if (curTab && /\/edit\//i.test(curTab.url || '')) {
              await api.tabs.update(opts.tabId, { url: `${projectBase}?hl=zh-CN` }).catch(() => {});
              await sleep(800);
              await tabLoaded(opts.tabId);
              await sleep(2000);
            }
          }
          found = pick();
          if (!found && !dl.pending) {
            let stAfter = null;
            try { stAfter = await inject(opts.tabId, 'status'); } catch (_) {}
            const postFail = stAfter ? findNewFailure(stAfter) : '';
            if (postFail) {
              const ref = classifyFlowRefusal(postFail);
              if (ref.matched) {
                return {
                  clicked: true, ok: false, stage: 'generate', cost,
                  genIds: job.genIds.size ? [...job.genIds] : undefined,
                  policy: true, retryable: false, accountPenalty: false, refunded: true,
                  errorClass: 'policy', policyCode: ref.policyCode, rawReason: ref.rawReason,
                  error: ref.message
                };
              }
              return { clicked: true, ok: false, stage: 'generate', cost, genIds: job.genIds.size ? [...job.genIds] : undefined, error: '生成失败：' + postFail };
            }
            const hasNewTile = !!(stAfter && !stAfter.onEditPage && (
              (stAfter.videos || []).some(v => !before.videos.has(v)) ||
              (before.gridTiles != null && typeof stAfter.gridTiles === 'number' && stAfter.gridTiles > before.gridTiles)
            ));
            if (hasNewTile && job.genIds.size) {
              const tileDl = await downloadViaTile(opts.tabId, [], opts.filename, opts.cookieStoreId, false, settings.resolution);
              if (tileDl.ok) {
                await notifyDownloadReady({ mediaId: [...job.genIds][0] || null, url: null });
                if (tileDl.keptFlowName) job.event('未能按任务命名，保留了 Flow 的文件名：' + (tileDl.menu?.blobError || ''));
                return { clicked: true, ok: true, stage: 'done', cost, mediaId: [...job.genIds][0] || null, file: tileDl.file || '', bytes: tileDl.bytes };
              }
              if (tileDl.failed) {
                const ref = classifyFlowRefusal(tileDl.rawReason || tileDl.failed);
                if (ref.matched || tileDl.policy) {
                  return {
                    clicked: true, ok: false, stage: 'generate', cost,
                    genIds: job.genIds.size ? [...job.genIds] : undefined,
                    policy: true, retryable: false, accountPenalty: false, refunded: true,
                    errorClass: 'policy', policyCode: ref.policyCode || tileDl.policyCode || '',
                    ...(ref.rawReason || tileDl.rawReason ? { rawReason: ref.rawReason || tileDl.rawReason } : {}),
                    error: ref.matched ? ref.message : tileDl.failed
                  };
                }
                return { clicked: true, ok: false, stage: 'generate', cost, error: '生成失败：' + tileDl.failed };
              }
            }
            const fastAfter = job.genIds.size ? await fastDownload(opts.tabId, [...job.genIds], opts.filename, opts.cookieStoreId, opts.cloudDeliver, notifyDownloadReady) : null;
            if (fastAfter?.ok) return { clicked: true, ok: true, stage: 'done', cost, mediaId: fastAfter.mediaId, file: fastAfter.file || '', cloudOnly: !!fastAfter.cloudOnly, cloudVideoUrl: fastAfter.cloudVideoUrl || '', bytes: fastAfter.bytes, url: fastAfter.url };
            if (fastAfter?.failed) {
              const ref = classifyFlowRefusal(fastAfter.rawReason || fastAfter.failed);
              const errorClass = ref.matched ? 'policy' : (fastAfter.errorClass || (fastAfter.explicitPolicy ? 'policy' : 'failed'));
              const isPolicy = errorClass === 'policy';
              if (fastAfter.diag) job.event(`Flow as29s 抓包复检失败：${fastAfter.diag}`);
              return {
                clicked: true, ok: false, stage: 'generate', cost,
                mediaId: fastAfter.mediaId,
                policy: isPolicy,
                ...(isPolicy ? { retryable: false, accountPenalty: false, refunded: true } : {}),
                unusual: errorClass === 'unusual',
                quota: errorClass === 'quota',
                errorClass,
                policyCode: ref.policyCode || fastAfter.policyCode || '',
                ...(ref.rawReason || fastAfter.rawReason ? { rawReason: ref.rawReason || fastAfter.rawReason } : {}),
                diag: fastAfter.diag || '',
                error: ref.matched ? ref.message : (fastAfter.failed || '生成失败（云端）')
              };
            }
            if (tabFreed || fastAfter?.mediaId) {
              return { clicked: true, ok: false, stage: 'download', cost, mediaId: fastAfter?.mediaId || [...job.genIds][0] || null, genIds: [...job.genIds], url: fastAfter?.url || null, error: fastAfter?.error || '下载未完成' };
            }
            const stillPending = !!(stAfter?.pendingTiles || fastAfter?.pending);
            if (stillPending) {
              triedRedirect = false;
              idleSince = Date.now();
            } else if (!hasNewTile && (sawPendingTile || Date.now() - job.clickedAt > 60000)) {
              const pctNote = maxPercent > 0 ? `（进度曾到 ${maxPercent}%）` : (sawPendingTile ? '（曾出现生成进度）' : '');
              const elapsedSec = Math.round((Date.now() - job.clickedAt) / 1000);
              const diagLine = `elapsed=${elapsedSec}s tiles=${before.gridTiles ?? '?'}->${stAfter?.gridTiles ?? '?'} as29s=${fastAfter?.diag || '无'}`;
              job.event(`Flow 图块消失抓包诊断：${diagLine}`);
              return {
                clicked: true,
                ok: false,
                stage: 'generate',
                cost,
                policy: Boolean(fastAfter?.explicitPolicy),
                abortedMidGen: true,
                refunded: true,
                diag: diagLine,
                genIds: job.genIds.size ? [...job.genIds] : undefined,
                error: `生成失败：生成中途${pctNote}进度图块被 Flow 云端撤回删除（项目内无视频；${diagLine.slice(0, 140)}）`
              };
            } else {
              triedRedirect = false;
              idleSince = Date.now();
            }
          }
          if (dl.pending) { triedRedirect = false; idleSince = Date.now(); }
          if (!found) {
            job.event('图块下载未成功：' + dl.error + (dl.menu?.options ? '；选项：' + dl.menu.options.join('/') : dl.menu?.menu ? '；菜单：' + dl.menu.menu.join('/') : '') + '，继续等待', { stage: '生成中' });
          }
        }
        if (found) {
          await notifyDownloadReady({ mediaId: found.id, url: found.url });
          let cloudVideoUrl = '';
          if (typeof opts.cloudDeliver === 'function') {
            const cr = await opts.cloudDeliver(found.url).catch(() => null);
            if (cr?.cloudVideoUrl) cloudVideoUrl = cr.cloudVideoUrl;
            if (cr && cr.handled && cr.skipLocalDownload) {
              return { clicked: true, ok: true, stage: 'done', cost, mediaId: found.id, file: '', cloudOnly: true, cloudVideoUrl, url: found.url };
            }
          }
          const dl = await download(found.url, opts.filename, opts.cookieStoreId, tabFreed ? null : () => freshUrl(opts.tabId, found.id));
          return dl.ok ? { clicked: true, ok: true, stage: 'done', cost, mediaId: found.id, file: dl.file, ...(cloudVideoUrl ? { cloudVideoUrl } : {}), bytes: dl.bytes, url: found.url }
            : { clicked: true, ok: false, stage: 'download', cost, mediaId: found.id, genIds: job.genIds.size ? [...job.genIds] : undefined, url: found.url, error: dl.error };
        }
      }
      return { clicked: true, ok: false, stage: 'generate', cost, genIds: job.genIds.size ? [...job.genIds] : undefined, unknown: true, error: '15 分钟内没有拿到视频（不会重复提交，请在 Flow 中核对）' };
      });
    } finally {
      job.closed = true;
      if (jobs.get(opts.tabId) === job) jobs.delete(opts.tabId);
      releaseJobClaimedMediaIds(job);
    }
  }

  // Re-download a known video without regenerating: reload its project tab and
  // capture the signed URL the page requests.
  // Reload the project page and capture a fresh signed URL for a known video.
  async function freshUrl(tabId, mediaIds) {
    const ids = [].concat(mediaIds).filter(Boolean);
    const tab = await api.tabs.get(tabId).catch(() => null);
    if (!tab || !FLOW_PROJECT.test(tab.url || '')) throw Error('原来的 Flow 项目标签已关闭，请重新打开该项目');
    if (jobs.has(tabId)) throw Error('这个标签正在运行任务');
    const job = { requests: 0, signed: {}, genIds: new Set(), seenBefore: new Set(), clickedAt: 1, confirmed: true, closed: false, event: () => {} };
    jobs.set(tabId, job);
    try {
      await api.tabs.reload(tabId); // stays hidden in the background
      const end = Date.now() + 90000;
      while (Date.now() < end && !ids.some(id => job.signed[id])) {
        await sleep(2500);
        await api.tabs.executeScript(tabId, { code: `(() => { for (const t of [...document.querySelectorAll('flow-grid-tile-container, [data-tile-id]')].slice(0, 6)) t.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); })();` }).catch(() => {});
      }
      const id = ids.find(i => job.signed[i]);
      if (!id) throw Error('90 秒内没有取得这个视频的下载地址');
      return job.signed[id];
    } finally { job.closed = true; jobs.delete(tabId); }
  }
  // Which videos are in this project, for tasks whose video ID was never captured at submission.
  // Reload the project, collect every ID in Flow's responses, then ask Flow (as29s, the call of its
  // own download menu) for each one: only a finished video's own ID answers with a signed URL;
  // workflow / project / image IDs answer empty. `exclude`: IDs known not to be the task's video.
  async function projectVideos(tabId, exclude = [], waitMs = 45000) {
    const tab = await api.tabs.get(tabId).catch(() => null);
    if (!tab || !FLOW_PROJECT.test(tab.url || '')) throw Error('标签不在 Flow 项目页');
    if (jobs.has(tabId)) throw Error('这个标签正在运行任务');
    const job = { requests: 0, signed: {}, genIds: new Set(), seenBefore: new Set(), allIds: new Set(), clickedAt: 1, confirmed: true, closed: false, event: () => {} };
    jobs.set(tabId, job);
    let st = null;
    try {
      await api.tabs.reload(tabId);
      const end = Date.now() + waitMs; let lastN = -1, stableSince = Date.now();
      while (Date.now() < end) {
        await sleep(2500);
        st = await inject(tabId, 'status').catch(() => null);
        const n = job.allIds.size;
        if (n !== lastN) { lastN = n; stableSince = Date.now(); }
        else if (n && Date.now() - stableSince > (n >= 60 ? 8000 : 30000)) break; // responses stopped coming (a project that loaded only partly gives few IDs: wait longer)
      }
    } finally { job.closed = true; if (jobs.get(tabId) === job) jobs.delete(tabId); }
    const projectId = (tab.url.match(UUID) || [])[0];
    const skip = new Set([...exclude, projectId].filter(Boolean));
    const cand = [...job.allIds].filter(id => !skip.has(id)).slice(0, 360);
    const items = [];
    for (let i = 0; i < cand.length; i += 12) {
      const r = await inject(tabId, 'signedUrls', { ids: cand.slice(i, i + 12) }).catch(e => ({ ok: false, error: String(e.message || e) }));
      if (!r?.ok) return { ids: [], pendingIds: [], failedIds: [], candidates: cand.length, pending: st?.pendingTiles || 0, error: r?.error || '查询视频地址失败' };
      items.push(...r.items);
    }
    const ids = [...new Set(items.filter(x => x.url).map(x => x.videoId || x.id))];
    return { ids, signed: Object.fromEntries(items.filter(x => x.url).map(x => [x.videoId || x.id, x.url])),
      pendingIds: items.filter(x => x.pending).map(x => x.id), failedIds: items.filter(x => x.failed).map(x => x.id),
      candidates: cand.length, pending: st?.pendingTiles || 0, failures: st?.failures || [] };
  }
  async function redownload({ tabId, cookieStoreId, mediaId, mediaIds, filename, reload, resolution = '720p', cloudDeliver }) {
    return await withTabActiveGuard(tabId, async () => {
      const ids = [].concat(mediaIds || mediaId).filter(Boolean);
      if (ids.length) return downloadMediaAny(tabId, ids, filename, cookieStoreId, { reload, resolution, cloudDeliver });
      const viaTile = await downloadViaTile(tabId, ids, filename, cookieStoreId, ids.length > 0, resolution);
      if (viaTile.ok || viaTile.pending || viaTile.failed || viaTile.notFound) return viaTile;
      const url = await freshUrl(tabId, ids);
      return download(url, filename, cookieStoreId);
    });
  }
  // A playable address of a finished video (signed, valid for some hours) — for the in-console preview.
  async function videoUrl(tabId, ids) {
    const r = await inject(tabId, 'signedUrls', { ids }).catch(e => ({ ok: false, error: String(e.message || e) }));
    const hit = r?.ok && r.items.find(i => i.url);
    return hit ? hit.url : '';
  }
  root.BAMFlowBusyTab = tabId => jobs.has(tabId);
  return { connect, flags, inject, videoUrl, runJob, redownload, projectVideos, downloadMedia, fastDownload, probeSignedUrls, downloadViaTile, busy: tabId => jobs.has(tabId), getClaimedGenMediaIds: () => new Map(claimedGenMediaIds), DEFAULT_SETTINGS, FLOW_PROJECT };
}
root.BAMFlowRunner = { createFlowRunner };
})(typeof globalThis === 'object' ? globalThis : this);
