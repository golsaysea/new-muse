/* Muse 生图任务调度模块（muses_image）：
 * - 持久化键：'bam_muses_image_tasks_v1'、'bam_muses_image_settings_v1'，参考图以 Blob 存于 BAMFlowDB（前缀 'mi_img_'），storage.local 零 Base64。
 * - 与 Muse 视频共享 Muses 账号池（museWeb.listMusesAccounts）与单账号互斥锁，但额度完全独立：仅检查 imageQuota，不受 videoQuota 冷却影响。
 * - 0 张参考图自动为 'text_to_image'（文生图），1~8 张自动为 'image_edit'（图片编辑）。
 * - 接入 sharedPool 全局并发（registerBusyCounter）与全局错峰门禁（canLaunchNow / markLaunched），支持最多 4 账号自动故障转移、云端/本地双路交付与重新下载。 */
(root => {
  'use strict';

  const TASKS_KEY = 'bam_muses_image_tasks_v1';
  const SETTINGS_KEY = 'bam_muses_image_settings_v1';
  const MUSES_ACCOUNTS_KEY = 'bam_muses_accounts_v1';

  const MAX_IMAGES = 8;
  const MAX_FAILOVER_ACCOUNTS = 4;
  const DEFAULT_ASPECT = '9:16';
  const VALID_ASPECTS = new Set(['9:16', '16:9', '1:1', '3:4', '4:3', '自动']);
  const NO_ACCOUNT_RETRY_MS = 15000;
  const DOWNLOAD_TIMEOUT_MS = 120000;
  const MAX_TASKS_STORED = 400;

  const uid = p => `${p}${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  function normalizeAspect(raw) {
    const s = String(raw || '').trim();
    if (!s) return DEFAULT_ASPECT;
    if (/^(auto|自动)$/i.test(s)) return '自动';
    return VALID_ASPECTS.has(s) ? s : DEFAULT_ASPECT;
  }

  function sanitizeFilenameSeg(raw, fallback = 'image') {
    let v = String(raw ?? '')
      .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
      .replace(/^[\s.]+|[\s.]+$/g, '')
      .slice(0, 64)
      .replace(/[\s.]+$/g, '');
    if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(v)) v = '_' + v;
    return v || fallback;
  }

  function extFromMime(mime, url = '') {
    const m = String(mime || '').toLowerCase();
    if (m.includes('jpeg') || m.includes('jpg')) return '.jpg';
    if (m.includes('webp')) return '.webp';
    if (m.includes('png')) return '.png';
    const um = /\.(png|jpe?g|webp)(?:[?#]|$)/i.exec(String(url || ''));
    if (um) return um[1].toLowerCase() === 'jpeg' ? '.jpg' : '.' + um[1].toLowerCase();
    return '.png';
  }

  function encodeBytesToBase64(u8) {
    if (typeof Buffer !== 'undefined') return Buffer.from(u8).toString('base64');
    const CHUNK = 0x8000;
    let bin = '';
    for (let i = 0; i < u8.length; i += CHUNK) {
      bin += String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK));
    }
    return btoa(bin);
  }

  function decodeBase64ToUint8(b64) {
    const clean = String(b64 || '').replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
    if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(clean, 'base64'));
    const bin = atob(clean);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }

  async function blobToDataUrl(blob, fallbackMime = 'image/png') {
    if (!blob) return '';
    const mime = blob.type || fallbackMime || 'image/png';
    if (typeof blob.arrayBuffer === 'function') {
      const u8 = new Uint8Array(await blob.arrayBuffer());
      return `data:${mime};base64,${encodeBytesToBase64(u8)}`;
    }
    if (blob instanceof Uint8Array) {
      return `data:${mime};base64,${encodeBytesToBase64(blob)}`;
    }
    return '';
  }

  function dataUrlToBlob(dataUrl, fallbackMime = 'image/png') {
    const s = String(dataUrl || '').trim();
    const m = /^data:([^;,]+);base64,(.+)$/i.exec(s);
    const mime = m ? m[1] : fallbackMime;
    const u8 = decodeBase64ToUint8(m ? m[2] : s);
    return typeof Blob !== 'undefined' ? new Blob([u8], { type: mime }) : u8;
  }

  function createMusesImageTasks(api = {}, deps = {}) {
    const DB = deps.db || root.BAMFlowDB;
    const museWeb = deps.museWeb || null;
    const sharedPool = deps.sharedPool || null;
    const rawCloudDeliver = deps.cloudDeliver || null;
    const invokeCloudDeliver = typeof rawCloudDeliver === 'function'
      ? rawCloudDeliver
      : (rawCloudDeliver && typeof rawCloudDeliver.deliverRemoteUrl === 'function'
        ? (t, u, ex) => rawCloudDeliver.deliverRemoteUrl(t, u, ex)
        : null);
    const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
    const bypassLaunchGate = deps.startGapMinMs === 0 && deps.startGapMaxMs === 0;
    const log = (lvl, msg) => {
      try { deps.log?.(lvl, `[Muse生图] ${msg}`); } catch (_) {}
    };
    const getScheduler = () => deps.globalScheduler || root.BAMGlobalScheduler || null;
    function resolveEmailKey(acc) {
      const cid = String(acc?.id || '').trim();
      if (!cid) return '';
      const coord = root.BAMContainerCoordinator;
      const known = coord && typeof coord.getKnownEmail === 'function' ? coord.getKnownEmail(cid) : '';
      return String(known || acc?.email || '').trim();
    }
    const globalBusy = () => {
      if (typeof deps.globalBusy === 'function') return Number(deps.globalBusy() || 0);
      const sched = getScheduler();
      if (sched?.getGlobalBusyCount) return Number(sched.getGlobalBusyCount() || 0);
      if (sharedPool?.globalBusyCount) return Number(sharedPool.globalBusyCount() || 0);
      return activeTasks.size;
    };
    const globalCap = () => {
      if (typeof deps.globalCap === 'function') return Math.max(1, Number(deps.globalCap() || 10));
      if (sharedPool?.cap) return Math.max(1, Number(sharedPool.cap() || 10));
      return 10;
    };

    let tasks = [];
    let settings = { running: true };
    let loaded = false;
    let loadPromise = null;
    let pumping = false;
    let pumpAgain = false;
    let pollTimer = null;
    let wakeTimer = null;
    let prefsSyncTimer = null;
    let wakeUnsub = null;
    let wakeRegistered = false;
    let seqCounter = 0;
    const activeTasks = new Set();
    const busyAccountIds = new Set();
    const cancelledIds = new Set();

    function notifyChanged(reason = 'update') {
      try { api.runtime?.sendMessage?.({ event: 'bam.musesImage.changed', reason }).catch?.(() => {}); } catch (_) {}
      try { api.runtime?.sendMessage?.({ event: 'bam.flow.changed', reason: 'muses_image:' + reason }).catch?.(() => {}); } catch (_) {}
    }

    function clearWakeTimer() {
      if (wakeTimer) {
        clearTimeout(wakeTimer);
        wakeTimer = null;
      }
    }

    function syncIdleSleep() {
      const hasWork = activeTasks.size > 0
        || tasks.some(t => t && ['queued', 'preparing', 'submitting', 'generating', 'downloading', 'running'].includes(t.status));
      if (!hasWork || settings.running === false) {
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
        clearWakeTimer();
      }
    }

    function scheduleWake(ms) {
      if (settings.running === false) {
        clearWakeTimer();
        return;
      }
      const delay = Math.max(80, Number(ms) || 1000);
      clearWakeTimer();
      wakeTimer = setTimeout(() => {
        wakeTimer = null;
        void pump().catch(() => {});
      }, delay);
      wakeTimer?.unref?.();
    }

    async function load() {
      if (loaded) return;
      if (loadPromise) return loadPromise;
      loadPromise = (async () => {
        try {
          const got = await api.storage?.local?.get?.([TASKS_KEY, SETTINGS_KEY]);
          if (Array.isArray(got?.[TASKS_KEY])) {
            tasks = got[TASKS_KEY].map(t => {
              if (!t || typeof t !== 'object') return null;
              const st = t.status;
              if (['preparing', 'submitting', 'generating', 'downloading', 'running'].includes(st)) {
                const mediaUrl = String(t.imageUrl || t.mediaUrl || t.outputUrl || '').trim();
                const remoteId = String(t.remoteId || t.threadId || t.conversationId || '').trim();
                if (mediaUrl && /^https?:\/\//i.test(mediaUrl)) {
                  return { ...t, status: 'queued', stage: '重启恢复：已有成图链接，待直连交付', resumeDeliveryUrl: mediaUrl, updatedAt: now() };
                }
                if (remoteId) {
                  return { ...t, status: 'queued', stage: '重启恢复：续接远端任务轮询', resumeRemoteId: remoteId, updatedAt: now() };
                }
                if (Number(t.submittedAt || 0) > 0) {
                  return {
                    ...t,
                    status: 'crash_uncertain',
                    stage: '中断待确认（重启前已提交，请确认是否重试）',
                    error: '重启前已提交但未记录远端任务 ID，为防重复扣费已停止自动重投，请确认后手动重试',
                    updatedAt: now()
                  };
                }
                return { ...t, status: 'queued', stage: '重启后恢复排队', updatedAt: now() };
              }
              return t;
            }).filter(Boolean);
            for (const t of tasks) seqCounter = Math.max(seqCounter, Number(t.seq || 0));
          }
          if (got?.[SETTINGS_KEY] && typeof got[SETTINGS_KEY] === 'object') {
            settings = { running: got[SETTINGS_KEY].running !== false };
          }
        } catch (err) {
          log('warn', '加载任务状态失败：' + (err?.message || err));
        }
        loaded = true;
      })();
      try { await loadPromise; } finally { if (!loaded) loadPromise = null; }
    }

    async function saveTasks() {
      if (tasks.length > MAX_TASKS_STORED) {
        const keep = tasks.filter(t => !['done', 'completed', 'cancelled', 'failed'].includes(t.status));
        const hist = tasks.filter(t => ['done', 'completed', 'cancelled', 'failed'].includes(t.status)).slice(-Math.max(100, MAX_TASKS_STORED - keep.length));
        tasks = [...hist, ...keep];
      }
      try {
        await api.storage?.local?.set?.({ [TASKS_KEY]: tasks });
      } catch (err) {
        log('warn', '保存任务失败：' + (err?.message || err));
      }
    }

    async function saveSettings() {
      try {
        await api.storage?.local?.set?.({ [SETTINGS_KEY]: settings });
      } catch (_) {}
    }

    async function readEnabledMap() {
      try {
        const got = await api.storage?.local?.get?.(MUSES_ACCOUNTS_KEY);
        const raw = got?.[MUSES_ACCOUNTS_KEY];
        if (!raw || typeof raw !== 'object') return null;
        const map = {};
        if (Array.isArray(raw)) {
          for (const a of raw) if (a?.id) map[a.id] = a.enabled !== false;
        } else {
          for (const [k, v] of Object.entries(raw)) {
            if (v && typeof v === 'object') map[k] = v.enabled !== false;
          }
        }
        return Object.keys(map).length ? map : null;
      } catch (_) {
        return null;
      }
    }

    const localLastUsedAt = new Map();

    async function markAccountLoggedIn(accountId) {
      const id = String(accountId || '').trim();
      if (!id || !api?.storage?.local?.get || !api?.storage?.local?.set) return;
      try {
        const got = await api.storage.local.get(MUSES_ACCOUNTS_KEY);
        const raw = got?.[MUSES_ACCOUNTS_KEY];
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
        const rec = raw[id];
        if (!rec || typeof rec !== 'object') return;
        const ts = now();
        const needsUpdate = !rec.everLoggedIn
          || !rec.lastOkAt
          || rec.status === 'unknown'
          || rec.status === 'busy';
        if (!needsUpdate) return;
        rec.everLoggedIn = true;
        rec.lastOkAt = Math.max(Number(rec.lastOkAt || 0), ts);
        if (rec.status === 'unknown' || rec.status === 'busy') {
          rec.status = 'ready';
        }
        await api.storage.local.set({ [MUSES_ACCOUNTS_KEY]: raw });
      } catch (_) {}
    }

    async function listEligibleImageAccounts(excludeIds = [], enabledMap = null) {
      const ts = now();
      const excl = new Set(excludeIds || []);
      const sched = getScheduler();
      let accs = [];
      if (typeof museWeb?.pickNextMusesAccount === 'function') {
        const picked = await museWeb.pickNextMusesAccount({
          quotaBucket: 'image',
          excludeIds,
          enabledMap,
          now: ts,
          all: true
        }).catch(() => null);
        if (Array.isArray(picked)) accs = picked;
        else if (picked && picked.id) accs = [picked];
      }
      if (!accs.length && museWeb?.listMusesAccounts) {
        const res = await museWeb.listMusesAccounts(enabledMap).catch(() => ({ accounts: [] }));
        accs = Array.isArray(res) ? res : (Array.isArray(res?.accounts) ? res.accounts : []);
      }
      const filtered = accs.filter(a => {
        if (!a || !a.id || a.unlinked || excl.has(a.id)) return false;
        if (enabledMap && enabledMap[a.id] === false) return false;
        if (a.enabled === false) return false;
        if (a.busy || busyAccountIds.has(a.id) || museWeb.isMusesAccountBusy?.(a.id)) return false;
        if (sched && typeof sched.isContainerBusy === 'function' && sched.isContainerBusy(a.id, resolveEmailKey(a))) return false;
        if (a.status === 'auth_required' || a.status === 'captcha_required' || a.status === 'region_blocked') return false;
        const iq = a.imageQuota;
        if (iq && iq.status === 'cooldown' && Number(iq.cooldownUntil || 0) > ts) return false;
        return true;
      });
      filtered.sort((a, b) => {
        const ra = a.status === 'ready' ? 0 : 1;
        const rb = b.status === 'ready' ? 0 : 1;
        if (ra !== rb) return ra - rb;
        const la = Math.max(Number(a.lastUsedAt || 0) || 0, localLastUsedAt.get(a.id) || 0);
        const lb = Math.max(Number(b.lastUsedAt || 0) || 0, localLastUsedAt.get(b.id) || 0);
        if (la !== lb) return la - lb;
        const na = String(a.label || a.name || a.id || '');
        const nb = String(b.label || b.name || b.id || '');
        return na.localeCompare(nb, undefined, { numeric: true, sensitivity: 'base' });
      });
      return filtered;
    }

    async function hasUntriedImageCandidate(excludeIds = [], enabledMap = null, preferredAccountId = '') {
      if (!museWeb?.listMusesAccounts) return { hasPotential: true, earliestCooldownAt: 0 };
      const res = await museWeb.listMusesAccounts(enabledMap).catch(() => ({ accounts: [] }));
      const accs = Array.isArray(res) ? res : (Array.isArray(res?.accounts) ? res.accounts : []);
      if (!accs.length) return { hasPotential: true, earliestCooldownAt: 0 };
      const ts = now();
      const excl = new Set(excludeIds || []);
      let hasPotential = false;
      let earliestCooldownAt = 0;
      for (const a of accs) {
        if (!a || !a.id || a.unlinked) continue;
        if (preferredAccountId && a.id !== preferredAccountId) continue;
        if (excl.has(a.id)) continue;
        if (enabledMap && enabledMap[a.id] === false) continue;
        if (a.enabled === false) continue;
        if (a.status === 'auth_required' || a.status === 'captcha_required' || a.status === 'region_blocked') continue;
        hasPotential = true;
        const cd = Number(a.imageQuota?.cooldownUntil || 0);
        if (cd > ts && (!earliestCooldownAt || cd < earliestCooldownAt)) {
          earliestCooldownAt = cd;
        }
      }
      return { hasPotential, earliestCooldownAt };
    }

    async function persistIncomingImages(rawImages, rawImageIds) {
      const ids = [];
      const meta = [];
      const list = Array.isArray(rawImages) ? rawImages.filter(Boolean) : [];
      for (let i = 0; i < Math.min(MAX_IMAGES, list.length); i++) {
        const item = list[i];
        if (typeof item === 'string') {
          if (/^data:/i.test(item)) {
            const id = uid('mi_img_');
            const blob = dataUrlToBlob(item);
            if (Number(blob?.size ?? blob?.byteLength ?? 0) === 0) {
              throw Error(`参考图 ${i + 1} 为空文件（0 字节）`);
            }
            await DB?.putImage?.({ id, name: `ref_${i + 1}.png`, type: blob.type || 'image/png', blob, createdAt: now() });
            ids.push(id);
            meta.push({ id, name: `ref_${i + 1}.png`, type: blob.type || 'image/png' });
          } else if (item.trim()) {
            ids.push(item.trim());
            meta.push({ id: item.trim(), name: `ref_${i + 1}.png`, type: '' });
          }
          continue;
        }
        if (item.id && !item.dataUrl && !item.base64) {
          ids.push(item.id);
          meta.push({ id: item.id, name: item.name || `ref_${i + 1}.png`, type: item.type || item.mime || '' });
          continue;
        }
        const rawData = item.dataUrl || item.base64 || '';
        if (rawData) {
          const id = uid('mi_img_');
          const mime = item.mime || item.type || 'image/png';
          const blob = dataUrlToBlob(rawData, mime);
          if (Number(blob?.size ?? blob?.byteLength ?? 0) === 0) {
            throw Error(`参考图 ${i + 1} 为空文件（0 字节）`);
          }
          const name = item.name || `ref_${i + 1}${extFromMime(mime)}`;
          await DB?.putImage?.({ id, name, type: mime, blob, createdAt: now() });
          ids.push(id);
          meta.push({ id, name, type: mime });
        }
      }
      if (!ids.length && Array.isArray(rawImageIds)) {
        for (const id of rawImageIds.filter(Boolean).slice(0, MAX_IMAGES)) {
          ids.push(String(id));
          meta.push({ id: String(id), name: `ref_${ids.length}.png`, type: '' });
        }
      }
      return { imageIds: ids, images: meta };
    }

    async function hydrateImagesForJob(task) {
      const ids = Array.isArray(task.imageIds) ? task.imageIds.filter(Boolean) : [];
      if (!ids.length) return [];
      const out = [];
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i];
        const rec = await DB?.getImage?.(id).catch(() => null);
        if (!rec?.blob) throw Object.assign(Error(`参考图已失效或不存在 (${id})`), { code: 'missing_image', retryable: false });
        const mime = rec.type || rec.blob.type || 'image/png';
        const dataUrl = await blobToDataUrl(rec.blob, mime);
        out.push({ id, name: rec.name || `ref_${i + 1}.png`, type: mime, mime, dataUrl });
      }
      return out;
    }

    async function waitForDownloadComplete(dlId, taskId = '') {
      if (!api.downloads?.search) return '';
      const deadline = now() + DOWNLOAD_TIMEOUT_MS;
      while (now() < deadline) {
        if (taskId && cancelledIds.has(taskId)) {
          void api.downloads?.cancel?.(dlId)?.catch?.(() => {});
          throw Object.assign(Error('任务已取消'), { code: 'cancelled', retryable: false });
        }
        const list = await api.downloads.search({ id: dlId }).catch(() => []);
        const d = Array.isArray(list) ? list[0] : list;
        if (d?.state === 'complete' && d.exists !== false && d.filename) {
          if (d.fileSize !== undefined && Number(d.fileSize) < 1024) {
            throw Object.assign(Error(`图片文件过小或为空（${d.fileSize} 字节）`), { code: 'download_failed', retryable: false });
          }
          return String(d.filename).trim();
        }
        if (d?.state === 'interrupted') {
          throw Object.assign(Error(`图片下载中断：${d.error || 'NETWORK_FAILED'}`), { code: 'download_failed', retryable: false });
        }
        await new Promise(r => { const tm = setTimeout(r, 300); tm?.unref?.(); });
      }
      void api.downloads?.cancel?.(dlId)?.catch?.(() => {});
      throw Object.assign(Error('图片下载超时'), { code: 'download_timeout', retryable: false });
    }

    function buildLocalImageFilename(task, mimeType, imageUrl) {
      const batchSeg = sanitizeFilenameSeg(task.batchName || '默认批次', '默认批次');
      const titleSeg = sanitizeFilenameSeg(task.productName || task.name || task.id, 'image');
      const ext = extFromMime(mimeType, imageUrl);
      return `MuseImage/${batchSeg}/${titleSeg}${ext}`;
    }

    async function downloadLocalImage(task, imageUrl, mimeType, base64Data = '') {
      if (!api.downloads?.download) return '';
      const filename = buildLocalImageFilename(task, mimeType, imageUrl);

      let dlUrl = /^https?:\/\//i.test(String(imageUrl || '')) ? String(imageUrl).trim() : '';
      let objUrl = '';
      if (!dlUrl && base64Data && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const blob = dataUrlToBlob(base64Data, mimeType || 'image/png');
        objUrl = URL.createObjectURL(blob);
        dlUrl = objUrl;
      }
      if (!dlUrl) throw Object.assign(Error('缺少可下载的图片地址'), { code: 'download_failed', retryable: false });

      try {
        const runDownload = async () => {
          const dlId = await api.downloads.download({
            url: dlUrl,
            filename,
            conflictAction: 'uniquify',
            saveAs: false
          });
          task.downloadId = dlId;
          await saveTasks();
          const finalPath = await waitForDownloadComplete(dlId, task.id);
          return finalPath || filename;
        };
        return root.BAMDownloadGate?.run
          ? await root.BAMDownloadGate.run(runDownload)
          : await runDownload();
      } finally {
        if (objUrl) {
          const revokeTimer = setTimeout(() => { try { URL.revokeObjectURL(objUrl); } catch (_) {} }, 15000);
          if (revokeTimer && typeof revokeTimer.unref === 'function') revokeTimer.unref();
        }
      }
    }

    async function closeAccountTabForImage(accountId) {
      const id = String(accountId || '').trim();
      if (!id) return;
      if (typeof museWeb?.closeMusesAccountTab === 'function') {
        await museWeb.closeMusesAccountTab(id).catch(() => {});
        return;
      }
      if (api?.tabs?.query && api?.tabs?.remove) {
        const tabs = await api.tabs.query({ cookieStoreId: id }).catch(() => []);
        const museTabs = (tabs || []).filter(t => /^https:\/\/([a-z0-9-]+\.)?muse\.ai\//i.test(String(t?.url || '')));
        if (museTabs.length) {
          await api.tabs.remove(museTabs.map(t => t.id)).catch(() => {});
        }
      }
    }

    async function deliverTaskResult(task, res) {
      const deliveryMode = String(task.deliveryMode || deps.getDefaultDeliveryMode?.() || (task.remoteOwned ? 'cloud' : 'local')).trim().toLowerCase() || 'local';
      const wantCloud = deliveryMode === 'cloud' || deliveryMode === 'both' || Boolean(deps.isDriveAutoUpload?.());
      const wantLocal = deliveryMode !== 'cloud';
      const imageUrl = String(res.filesUrl || res.imageUrl || '').trim();
      const base64Data = typeof res.base64Data === 'string' ? res.base64Data.trim() : '';
      const mimeType = res.mimeType || res.mime || 'image/png';
      const ext = extFromMime(mimeType, imageUrl);
      const filename = buildLocalImageFilename(task, mimeType, imageUrl);

      if (res.bytes !== undefined && Number(res.bytes) === 0 && !base64Data) {
        throw Object.assign(Error('生成图片为空文件（0 字节）'), { code: 'media_invalid', retryable: false });
      }
      if (base64Data) {
        const u8 = decodeBase64ToUint8(base64Data);
        if (!u8 || u8.byteLength === 0) {
          throw Object.assign(Error('生成图片 Base64 数据为空（0 字节）'), { code: 'media_invalid', retryable: false });
        }
        if (u8.byteLength >= 12) {
          const head = String.fromCharCode(...u8.subarray(0, 16)).trim().toLowerCase();
          if (head.startsWith('<!doctype') || head.startsWith('<html')) {
            throw Object.assign(Error('生成图片内容无效（HTML 错误页）'), { code: 'media_invalid', retryable: false });
          }
        }
      }

      const hasHttpUrl = /^https?:\/\//i.test(imageUrl);
      if (!wantLocal && !hasHttpUrl && !base64Data) {
        throw Object.assign(Error('云端模式未获取到公开图片直链或图片数据'), {
          code: 'missing_files_url',
          retryable: true,
          accountId: res.accountId || task.accountId || ''
        });
      }

      task.imageUrl = imageUrl;
      task.outputUrl = imageUrl;
      task.mimeType = mimeType;
      task.filename = filename;
      task.bytes = Number(res.bytes || 0);
      task.status = 'downloading';
      task.stage = '交付成图中';
      task.updatedAt = now();
      await saveTasks();
      notifyChanged('downloading');

      if (wantLocal) {
        const localPath = await downloadLocalImage(task, imageUrl, mimeType, base64Data);
        if (!localPath) {
          throw Object.assign(Error('本地图片落盘失败'), { code: 'download_failed', retryable: false });
        }
        task.file = localPath;
        task.filePath = localPath;
      } else {
        task.cloudOnly = true;
      }

      let cloudErr = null;
      if (wantCloud && invokeCloudDeliver && (hasHttpUrl || base64Data)) {
        try {
          const cloudTask = {
            ...task,
            deliveryMode,
            filename,
            file: task.file || filename
          };
          const cloudExtra = {
            mimeType,
            ext,
            filename,
            skipLocal: !wantLocal,
            ...(base64Data ? { base64Data } : {})
          };
          const cloudRes = await invokeCloudDeliver(cloudTask, hasHttpUrl ? imageUrl : '', cloudExtra);
          const resolvedDriveView = cloudRes?.driveViewUrl || cloudRes?.driveUrl || '';
          const resolvedCloudUrl = cloudRes?.cloudVideoUrl || cloudRes?.url || resolvedDriveView || '';
          if (resolvedCloudUrl) task.cloudVideoUrl = resolvedCloudUrl;
          if (resolvedDriveView) task.driveViewUrl = resolvedDriveView;
          if (cloudRes?.driveDownloadUrl) task.driveDownloadUrl = cloudRes.driveDownloadUrl;
          if (cloudRes?.driveFileId) task.driveFileId = cloudRes.driveFileId;
          if (cloudRes?.error) {
            cloudErr = new Error(String(cloudRes.error));
          }
        } catch (err) {
          cloudErr = err;
          log('warn', `云端同步失败（${deliveryMode === 'cloud' ? '云端模式不可忽略' : '不影响本地落盘，已记入后台补传'}）：${err?.message || err}`);
        }
      }

      if (cloudErr && deliveryMode !== 'cloud') {
        task.cloudError = String(cloudErr?.message || cloudErr);
        task.cloudPendingRetry = true;
      } else if (!cloudErr) {
        task.cloudError = '';
        task.cloudPendingRetry = false;
      }

      if (deliveryMode === 'cloud' && !task.cloudVideoUrl && !task.driveViewUrl) {
        throw Object.assign(
          Error(`云端直传失败：${cloudErr?.message || '未返回 cloudVideoUrl 或 driveViewUrl'}`),
          { code: 'cloud_delivery_failed', retryable: false }
        );
      }
      task.resumeDeliveryUrl = '';
      task.resumeRemoteId = '';
    }

    async function executeTask(task, launchCtx = null) {
      const sched = getScheduler();
      const lease = launchCtx && launchCtx.lease ? launchCtx.lease : null;
      const preselectedAccountId = launchCtx && launchCtx.accountId ? String(launchCtx.accountId) : '';
      let hb = null;
      if (lease && sched && typeof sched.renew === 'function') {
        hb = setInterval(() => { sched.renew(lease.leaseId); }, 45000);
        hb?.unref?.();
      }
      activeTasks.add(task.id);
      if (preselectedAccountId) busyAccountIds.add(preselectedAccountId);
      const tried = Array.isArray(task.triedAccounts) ? [...task.triedAccounts] : [];
      let observedAccountId = preselectedAccountId;
      try {
        // Phase 3 WAL crash recovery: direct delivery if we already have mediaUrl (0 re-submit)
        if (task.resumeDeliveryUrl && /^https?:\/\//i.test(task.resumeDeliveryUrl)) {
          await deliverTaskResult(task, {
            ok: true,
            filesUrl: task.resumeDeliveryUrl,
            imageUrl: task.resumeDeliveryUrl,
            mimeType: task.mimeType || 'image/png'
          });
          task.status = 'done';
          task.stage = '已完成';
          task.doneAt = now();
          task.updatedAt = task.doneAt;
          await saveTasks();
          notifyChanged('done');
          return;
        }

        task.status = 'preparing';
        task.stage = '准备参考图';
        task.error = '';
        task.errorCode = '';
        task.startedAt = task.startedAt || now();
        task.updatedAt = now();
        await saveTasks();
        notifyChanged('started');

        const hydratedImages = await hydrateImagesForJob(task);
        if (cancelledIds.has(task.id)) throw Object.assign(Error('任务已取消'), { code: 'cancelled', retryable: false });

        task.status = 'submitting';
        task.submittedAt = now();
        task.stage = '提交生图指令';
        task.updatedAt = now();
        await saveTasks();

        const enabledMap = await readEnabledMap();
        const markedLoggedInIds = new Set();
        const res = await museWeb.runMusesImageJob({
          taskId: task.id,
          leaseId: lease?.leaseId || null,
          resumeRemoteId: task.resumeRemoteId || '',
          prompt: task.prompt,
          images: hydratedImages,
          aspect: task.aspect,
          deliveryMode: task.deliveryMode || deps.getDefaultDeliveryMode?.() || 'local',
          accountId: task.preferredAccountId || preselectedAccountId || '',
          exclude: tried,
          enabledMap,
          isCancelled: () => cancelledIds.has(task.id),
          onProgress: info => {
            if (info?.accountId) {
              task.accountId = info.accountId;
              observedAccountId = info.accountId;
              busyAccountIds.add(info.accountId);
              if ((info.stage === 'submitting' || info.stage === 'generating') && !markedLoggedInIds.has(info.accountId)) {
                markedLoggedInIds.add(info.accountId);
                void markAccountLoggedIn(info.accountId);
              }
            }
            if (info?.accountLabel) task.accountName = info.accountLabel;
            if (info?.remoteId || info?.threadId || info?.conversationId) {
              task.remoteId = String(info.remoteId || info.threadId || info.conversationId);
            }
            if (info?.stage) {
              task.status = ['preparing', 'submitting', 'generating', 'downloading'].includes(info.stage) ? info.stage : 'generating';
              task.stage = info.stage === 'preparing' ? '打开新对话' : info.stage === 'submitting' ? '提交生图指令' : '生图中';
            }
            task.updatedAt = now();
            notifyChanged('progress');
          }
        });

        if (cancelledIds.has(task.id)) throw Object.assign(Error('任务已取消'), { code: 'cancelled', retryable: false });

        if (res.accountId) {
          localLastUsedAt.set(res.accountId, now());
          observedAccountId = res.accountId;
          await markAccountLoggedIn(res.accountId);
        }
        task.accountId = res.accountId || task.accountId || '';
        task.accountName = res.accountLabel || task.accountName || '';
        task.mode = res.mode || task.mode;
        task.conversationUrl = res.conversationUrl || '';

        await deliverTaskResult(task, res);

        task.status = 'done';
        task.stage = '已完成';
        task.doneAt = now();
        task.updatedAt = task.doneAt;
        task.genMs = task.startedAt ? Math.max(0, task.doneAt - task.startedAt) : 0;
        await saveTasks();
        notifyChanged('done');
        log('info', `完成 [${task.productName}] (${task.mode}, ${task.aspect}) -> ${task.file || task.imageUrl}`);
      } catch (err) {
        const code = String(err?.code || 'unknown_error');
        const msg = String(err?.message || err || '生图失败');
        if (err?.accountId) {
          observedAccountId = err.accountId;
          if (!tried.includes(err.accountId)) tried.push(err.accountId);
        }
        task.triedAccounts = tried;

        if (code === 'cancelled' || cancelledIds.has(task.id)) {
          task.status = 'cancelled';
          task.stage = '已手动停止';
          task.error = '';
          task.errorCode = 'cancelled';
          task.updatedAt = now();
          await saveTasks();
          notifyChanged('cancelled');
          return;
        }

        const miHasRefs = Boolean(task.imageId || (Array.isArray(task.imageIds) && task.imageIds.length) || (Array.isArray(task.images) && task.images.length) || (Array.isArray(task.refImages) && task.refImages.length));
        const miPolicyDiag = root.BAMPolicyGuard?.diagnosePolicyBlock
          ? root.BAMPolicyGuard.diagnosePolicyBlock({
              platform: 'muses_image',
              code,
              error: msg,
              errorCode: code,
              policy: code === 'policy_refusal' || err?.policy === true,
              explicitPolicy: code === 'policy_refusal' || err?.policy === true,
              rawReason: msg,
              hasRefImages: miHasRefs
            })
          : (code === 'policy_refusal' || err?.policy === true
              ? {
                  isPolicyBlock: true,
                  policyKind: 'prompt_safety',
                  badgeLabel: '敏感内容审核拦截',
                  accountPenalty: false,
                  allowAccountFailover: false,
                  pointsCharged: false,
                  canRetryDropImages: false,
                  remediationHint: '触发 Muse 生图内容安全审核拦截（未伤账号、不扣配额）。请点击「改词重投」或「去图重投」后再试。'
                }
              : { isPolicyBlock: false });

        if (miPolicyDiag?.isPolicyBlock) {
          task.status = 'failed';
          task.policy = true;
          task.policyBlocked = true;
          task.policyKind = miPolicyDiag.policyKind;
          task.policyBadge = miPolicyDiag.badgeLabel;
          task.remediationHint = miPolicyDiag.remediationHint;
          task.pointsCharged = false;
          task.retryableByAi = false;
          task.stage = `失败（${miPolicyDiag.badgeLabel}）`;
          task.error = msg;
          task.errorCode = code === 'unknown_error' ? 'policy_refusal' : code;
          task.updatedAt = now();
          await saveTasks();
          notifyChanged('failed');
          log('warn', `政策拦截（未伤账号） [${task.productName}] (${miPolicyDiag.badgeLabel}): ${msg}`);
          return;
        }

        const canFailover = Boolean(err?.retryable)
          && !task.preferredAccountId
          && tried.length < MAX_FAILOVER_ACCOUNTS
          && code !== 'download_failed'
          && code !== 'download_timeout';

        if (code === 'no_available_account') {
          task.status = 'queued';
          task.submittedAt = 0;
          task.remoteId = '';
          task.stage = '等待可用生图账号（15s 后重试）';
          task.nextAttemptAt = now() + NO_ACCOUNT_RETRY_MS;
          task.updatedAt = now();
          await saveTasks();
          notifyChanged('wait_account');
          scheduleWake(NO_ACCOUNT_RETRY_MS);
          return;
        }

        if (canFailover) {
          task.status = 'queued';
          task.submittedAt = 0;
          task.remoteId = '';
          task.resumeDeliveryUrl = '';
          task.resumeRemoteId = '';
          task.stage = `切换账号重试 (${tried.length}/${MAX_FAILOVER_ACCOUNTS})`;
          task.error = msg;
          task.errorCode = code;
          task.nextAttemptAt = now() + 1500;
          task.updatedAt = now();
          await saveTasks();
          notifyChanged('failover');
          scheduleWake(1600);
          log('warn', `故障转移 [${task.productName}] (${code}, tried=${tried.length}/${MAX_FAILOVER_ACCOUNTS}): ${msg}`);
          return;
        }

        task.status = 'failed';
        task.stage = '生成失败';
        task.error = msg;
        task.errorCode = code;
        task.updatedAt = now();
        await saveTasks();
        notifyChanged('failed');
        log('error', `失败 [${task.productName}] (${code}): ${msg}`);
      } finally {
        const usedAccIds = new Set([task.accountId, preselectedAccountId, observedAccountId].filter(Boolean));
        for (const aid of usedAccIds) {
          busyAccountIds.delete(aid);
          void closeAccountTabForImage(aid).catch(() => {});
        }
        if (hb) clearInterval(hb);
        if (lease && sched && typeof sched.release === 'function') {
          sched.release(lease.leaseId);
        }
        activeTasks.delete(task.id);
        cancelledIds.delete(task.id);
        try { sharedPool?.wakeAll?.(); } catch (_) {}
        try { sched?.requestPump?.('muses_image:done'); } catch (_) {}
        void pump().catch(() => {});
      }
    }

    async function pump() {
      await load();
      if (pumping) { pumpAgain = true; return; }
      pumping = true;
      try {
        if (settings.running === false || !museWeb?.runMusesImageJob) {
          syncIdleSleep();
          return;
        }
        const hasQueued = tasks.some(t => t && t.status === 'queued' && !activeTasks.has(t.id));
        if (!hasQueued) {
          syncIdleSleep();
          return;
        }
        const ts = now();
        const enabledMap = await readEnabledMap();
        if (settings.running === false) {
          syncIdleSleep();
          return;
        }
        const sched = getScheduler();

        for (const task of tasks) {
          if (settings.running === false) break;
          if (task.status !== 'queued') continue;
          if (activeTasks.has(task.id)) continue;
          if (Number(task.nextAttemptAt || 0) > ts) {
            scheduleWake(Number(task.nextAttemptAt) - ts + 100);
            continue;
          }
          if (globalBusy() >= globalCap()) break;
          const eligible = await listEligibleImageAccounts(task.triedAccounts || [], enabledMap);
          if (settings.running === false) break;
          const candidates = task.preferredAccountId
            ? eligible.filter(a => a.id === task.preferredAccountId)
            : eligible;
          if (!candidates.length) {
            const { hasPotential, earliestCooldownAt } = await hasUntriedImageCandidate(task.triedAccounts || [], enabledMap, task.preferredAccountId || '');
            if (settings.running === false) break;
            if (!hasPotential) {
              task.status = 'failed';
              task.stage = '无可用生图账号（全部未登录或已尝试）';
              task.error = task.error || '没有可用的 Muse 生图账号（请先检测/登录账号）';
              task.errorCode = task.errorCode || 'no_available_account';
              task.updatedAt = now();
              await saveTasks();
              notifyChanged('failed');
              continue;
            }
            const waitMs = earliestCooldownAt > ts
              ? Math.max(1000, Math.min(NO_ACCOUNT_RETRY_MS, earliestCooldownAt - ts + 100))
              : NO_ACCOUNT_RETRY_MS;
            task.stage = '等待可用生图账号（仅检查生图额度）';
            task.nextAttemptAt = ts + waitMs;
            await saveTasks();
            scheduleWake(waitMs);
            continue;
          }
          if (sched && typeof sched.tryAcquire === 'function') {
            let acquired = null;
            let chosenCand = null;
            let gateBlocked = false;
            for (const cand of candidates) {
              const acq = sched.tryAcquire({
                platformId: 'muses_image',
                containerId: cand.id,
                emailKey: resolveEmailKey(cand),
                taskId: task.id,
                kind: 'task',
                bypassStagger: bypassLaunchGate
              });
              if (acq && acq.ok) {
                acquired = acq.lease;
                chosenCand = cand;
                break;
              }
              const reason = acq && acq.reason;
              if (reason === 'container_busy' || reason === 'email_busy') continue;
              if (reason === 'stagger_gate') {
                scheduleWake(Math.max(80, Number(acq.retryAfterMs || 1000) + 80));
              }
              gateBlocked = true;
              break;
            }
            if (gateBlocked) break;
            if (!acquired || !chosenCand) {
              task.stage = '等待可用生图账号（容器被其他平台占用）';
              task.nextAttemptAt = ts + 3000;
              await saveTasks();
              scheduleWake(3000);
              continue;
            }
            try {
              localLastUsedAt.set(chosenCand.id, now());
              void executeTask(task, { accountId: chosenCand.id, lease: acquired });
            } catch (launchErr) {
              try { sched.release(acquired.leaseId); } catch (_) {}
              log('error', `启动生图任务异常，已释放租约：${launchErr?.message || launchErr}`);
            }
            if (tasks.some(x => x.status === 'queued' && x.id !== task.id && !activeTasks.has(x.id))) {
              scheduleWake(bypassLaunchGate ? 20 : 150);
            }
            break;
          }
          void executeTask(task);
          if (tasks.some(x => x.status === 'queued' && x.id !== task.id && !activeTasks.has(x.id))) {
            scheduleWake(bypassLaunchGate ? 20 : 150);
          }
          break; // launch one per tick to respect staggered gate
        }
      } finally {
        pumping = false;
        if (pumpAgain) {
          pumpAgain = false;
          void pump().catch(() => {});
        } else {
          syncIdleSleep();
        }
      }
    }

    async function addTasks(msg = {}) {
      await load();
      const rawList = [];
      if (Array.isArray(msg.items) && msg.items.length) {
        rawList.push(...msg.items);
      } else if (Array.isArray(msg.products) && msg.products.length) {
        for (const p of msg.products) {
          const segs = Array.isArray(p.segments) && p.segments.length ? p.segments : [p];
          segs.forEach((g, si) => rawList.push({ ...g, segNo: g.segNo || g.segIndex || (si + 1), productName: g.name || p.name || msg.batchName || '' }));
        }
      } else if (msg.prompt) {
        rawList.push(msg);
      }
      if (!rawList.length) throw Error('没有可提交的 Muse 生图任务');

      const ts = now();
      const batchId = String(msg.batchId || `muses_img_b_${ts}`);
      const batchName = String(msg.batchName || '').trim();
      const created = [];

      for (let i = 0; i < rawList.length; i++) {
        const it = rawList[i] || {};
        const prompt = String(it.prompt || '').trim();
        if (!prompt) throw Error(`第 ${i + 1} 条任务缺少提示词`);
        const { imageIds, images } = await persistIncomingImages(it.images, it.imageIds || (it.imageId ? [it.imageId] : []));
        if (imageIds.length > MAX_IMAGES) throw Error(`参考图最多支持 ${MAX_IMAGES} 张`);
        const mode = imageIds.length > 0 ? 'image_edit' : 'text_to_image';
        const aspect = normalizeAspect(it.aspect || it.ratio || msg.aspect || msg.settings?.aspect);
        const name = String(it.name || it.productName || '').trim() || `Muse生图_${String(i + 1).padStart(2, '0')}`;
        const segNo = Number(it.segNo || it.segIndex || (i + 1));

        const task = {
          id: uid('muses_img_'),
          seq: ++seqCounter,
          segNo,
          segIndex: segNo,
          platform: 'muses_image',
          mode,
          aspect,
          batchId,
          batchName,
          productId: String(it.productId || `muses_img_p_${ts}_${i}`),
          productName: name,
          name,
          prompt,
          imageIds,
          imageId: imageIds[0] || '',
          images,
          imageName: it.imageName || (images.length ? (images.length === 1 ? images[0].name : `${images.length}张图`) : '文生图'),
          deliveryMode: String(it.deliveryMode || msg.deliveryMode || '').trim(),
          preferredAccountId: String(it.accountId || msg.accountId || '').trim(),
          status: 'queued',
          stage: '排队中',
          accountId: '',
          accountName: '',
          triedAccounts: [],
          imageUrl: '',
          outputUrl: '',
          file: '',
          filePath: '',
          downloadId: null,
          error: '',
          errorCode: '',
          createdAt: ts + i,
          updatedAt: ts + i
        };
        tasks.push(task);
        created.push(task);
      }

      await saveTasks();
      notifyChanged('added');
      if (settings.running !== false) void pump().catch(() => {});
      return { ok: true, added: created.length, batchId, taskIds: created.map(t => t.id), tasks: created };
    }

    async function getState() {
      await load();
      const stats = { total: tasks.length, queued: 0, running: 0, done: 0, failed: 0 };
      for (const t of tasks) {
        if (t.status === 'queued') stats.queued++;
        else if (['preparing', 'submitting', 'generating', 'downloading', 'running'].includes(t.status)) stats.running++;
        else if (t.status === 'done' || t.status === 'completed') stats.done++;
        else if (t.status === 'failed' || t.status === 'error') stats.failed++;
      }
      return {
        running: settings.running !== false,
        tasks: tasks.map(t => ({ ...t })),
        stats
      };
    }

    async function cleanupUnusedImages(ids = []) {
      const inUse = new Set();
      for (const t of tasks) {
        for (const id of (t.imageIds || [])) inUse.add(id);
        if (t.imageId) inUse.add(t.imageId);
      }
      for (const id of ids) {
        if (id && !inUse.has(id) && String(id).startsWith('mi_img_')) {
          await DB?.deleteImage?.(id).catch(() => {});
        }
      }
    }

    async function dispatch(msg = {}) {
      await load();
      const op = String(msg.op || '').trim();
      if (op === 'state') return getState();
      if (op === 'add') return addTasks(msg);
      if (op === 'setRunning') {
        settings.running = msg.running !== false;
        if (!settings.running) syncIdleSleep();
        await saveSettings();
        if (settings.running) void pump().catch(() => {});
        notifyChanged('running');
        return { ok: true, running: settings.running };
      }
      if (op === 'dropImagesAndRetry') {
        const t = tasks.find(x => x.id === msg.id);
        if (!t) throw Error('找不到该 Muse 生图任务');
        if (activeTasks.has(t.id)) throw Error('任务正在执行中，无法去图重投');
        cancelledIds.delete(t.id);
        t.imageId = '';
        t.imageIds = [];
        t.images = [];
        t.refImages = [];
        t.imageName = '';
        t.mode = 'text_to_image';
        t.policy = false;
        t.policyBlocked = false;
        t.policyKind = '';
        t.policyBadge = '';
        t.remediationHint = '';
        t.status = 'queued';
        t.stage = '去图重投排队中';
        t.error = '';
        t.errorCode = '';
        t.cloudError = '';
        t.cloudPendingRetry = false;
        t.submittedAt = 0;
        t.remoteId = '';
        t.resumeDeliveryUrl = '';
        t.resumeRemoteId = '';
        t.triedAccounts = [];
        t.nextAttemptAt = 0;
        t.updatedAt = now();
        await saveTasks();
        notifyChanged('retry');
        void pump().catch(() => {});
        return { ok: true, id: t.id };
      }
      if (op === 'setPrompt' || op === 'updateTask') {
        const t = tasks.find(x => x.id === msg.id);
        if (!t) throw Error('找不到该 Muse 生图任务');
        if (activeTasks.has(t.id)) throw Error('任务正在执行中，无法编辑');
        if (msg.prompt !== undefined) {
          const p = String(msg.prompt || '').trim();
          if (!p) throw Error('提示词不能为空');
          t.prompt = p;
          t.originalPrompt = p;
          t.promptEdited = (t.promptEdited || 0) + 1;
        }
        if (msg.dropImages === true) {
          t.imageId = '';
          t.imageIds = [];
          t.images = [];
          t.refImages = [];
          t.imageName = '';
          t.mode = 'text_to_image';
        }
        const shouldRequeue = Boolean(msg.retry || msg.requeue || msg.dropImages === true);
        if (shouldRequeue) {
          cancelledIds.delete(t.id);
          t.policy = false;
          t.policyBlocked = false;
          t.policyKind = '';
          t.policyBadge = '';
          t.remediationHint = '';
          t.status = 'queued';
          t.stage = msg.dropImages === true ? '去图重投排队中' : '排队重试';
          t.error = '';
          t.errorCode = '';
          t.cloudError = '';
          t.cloudPendingRetry = false;
          t.submittedAt = 0;
          t.remoteId = '';
          t.resumeDeliveryUrl = '';
          t.resumeRemoteId = '';
          t.triedAccounts = [];
          t.nextAttemptAt = 0;
        }
        t.updatedAt = now();
        await saveTasks();
        notifyChanged('retry');
        if (shouldRequeue) void pump().catch(() => {});
        return { ok: true, id: t.id };
      }
      if (op === 'retry') {
        const t = tasks.find(x => x.id === msg.id);
        if (!t) throw Error('找不到该 Muse 生图任务');
        if (msg.dropImages === true) {
          return dispatch({ op: 'dropImagesAndRetry', id: t.id });
        }
        cancelledIds.delete(t.id);
        t.policy = false;
        t.policyBlocked = false;
        t.policyKind = '';
        t.policyBadge = '';
        t.remediationHint = '';
        t.status = 'queued';
        t.stage = '排队重试';
        t.error = '';
        t.errorCode = '';
        t.cloudError = '';
        t.cloudPendingRetry = false;
        t.submittedAt = 0;
        t.remoteId = '';
        t.resumeDeliveryUrl = '';
        t.resumeRemoteId = '';
        t.triedAccounts = [];
        t.nextAttemptAt = 0;
        t.updatedAt = now();
        await saveTasks();
        notifyChanged('retry');
        void pump().catch(() => {});
        return { ok: true, id: t.id };
      }
      if (op === 'cancel') {
        const t = tasks.find(x => x.id === msg.id);
        if (!t) throw Error('找不到该 Muse 生图任务');
        cancelledIds.add(t.id);
        if (t.downloadId != null) void api.downloads?.cancel?.(t.downloadId)?.catch?.(() => {});
        if (t.accountId) void museWeb?.stopAccountGeneration?.(t.accountId)?.catch?.(() => {});
        if (!activeTasks.has(t.id)) {
          t.status = 'cancelled';
          t.stage = '已手动停止';
          t.updatedAt = now();
          await saveTasks();
          notifyChanged('cancelled');
        }
        return { ok: true, id: t.id };
      }
      if (op === 'remove' || op === 'delete') {
        const idx = tasks.findIndex(x => x.id === msg.id);
        if (idx < 0) return { ok: true, deleted: 0 };
        const [removed] = tasks.splice(idx, 1);
        cancelledIds.add(removed.id);
        await saveTasks();
        await cleanupUnusedImages(removed.imageIds || []);
        notifyChanged('removed');
        return { ok: true, deleted: 1 };
      }
      if (op === 'redownload') {
        const t = tasks.find(x => x.id === msg.id);
        if (!t) throw Error('找不到该 Muse 生图任务');
        const url = String(t.imageUrl || t.outputUrl || '').trim();
        if (!/^https?:\/\//i.test(url)) throw Error('该任务没有可重新下载的图片直链');
        const localPath = await downloadLocalImage(t, url, t.mimeType || 'image/png');
        t.file = localPath;
        t.filePath = localPath;
        t.status = 'done';
        t.stage = '已完成（已重新下载）';
        t.error = '';
        t.errorCode = '';
        t.doneAt = t.doneAt || now();
        t.updatedAt = now();
        await saveTasks();
        notifyChanged('redownload');
        return { ok: true, id: t.id, file: localPath };
      }
      if (op === 'redo') {
        const t = tasks.find(x => x.id === (msg.id || msg.of));
        if (!t) throw Error('找不到原 Muse 生图任务');
        return {
          ok: true,
          task: { ...t },
          draft: {
            name: t.productName || t.name || '',
            prompt: t.prompt || '',
            aspect: t.aspect || DEFAULT_ASPECT,
            images: Array.isArray(t.images) ? t.images : [],
            imageIds: Array.isArray(t.imageIds) ? t.imageIds : []
          }
        };
      }
      if (op === 'clearDone') {
        const before = tasks.length;
        const droppedIds = [];
        tasks = tasks.filter(t => {
          const isDone = t.status === 'done' || t.status === 'completed';
          if (isDone) droppedIds.push(...(t.imageIds || []));
          return !isDone;
        });
        await saveTasks();
        await cleanupUnusedImages(droppedIds);
        notifyChanged('clearDone');
        return { ok: true, deleted: before - tasks.length };
      }
      if (op === 'clearAll') {
        const before = tasks.length;
        const droppedIds = [];
        tasks = tasks.filter(t => {
          if (!msg.force && activeTasks.has(t.id)) return true;
          cancelledIds.add(t.id);
          droppedIds.push(...(t.imageIds || []));
          return false;
        });
        await saveTasks();
        await cleanupUnusedImages(droppedIds);
        notifyChanged('clearAll');
        return { ok: true, deleted: before - tasks.length };
      }
      throw Error('未知的 Muse 生图操作：' + op);
    }

    function activeCount() {
      return activeTasks.size;
    }

    const onPrefsStorageChanged = (changes, area) => {
      if ((!area || area === 'local') && changes && changes.bam_rebuild_prefs) {
        if (prefsSyncTimer) clearTimeout(prefsSyncTimer);
        prefsSyncTimer = setTimeout(() => {
          prefsSyncTimer = null;
          notifyChanged('prefs');
          if (settings.running !== false) void pump().catch(() => {});
        }, 120);
        prefsSyncTimer?.unref?.();
      }
    };

    function registerCoordinator() {
      const coord = root.BAMContainerCoordinator || (typeof globalThis !== 'undefined' ? globalThis.BAMContainerCoordinator : null);
      coord?.registerProvider?.('muses_image', () => ({
        busyIds: [...busyAccountIds],
        emailsById: {}
      }));
    }

    function connect() {
      registerCoordinator();
      const sched = getScheduler();
      if (!wakeRegistered && sched && typeof sched.registerWake === 'function') {
        const unsub = sched.registerWake('muses_image', () => { void pump().catch(() => {}); });
        wakeUnsub = typeof unsub === 'function' ? unsub : null;
        wakeRegistered = true;
      }
      try {
        if (api?.storage?.onChanged?.addListener) {
          api.storage.onChanged.removeListener?.(onPrefsStorageChanged);
          api.storage.onChanged.addListener(onPrefsStorageChanged);
        }
      } catch (_) {}
      // Idle Zero-Timer Sleep: no unconditional 5s setInterval when idle;
      // pump() uses one-shot setTimeout (scheduleWake) for earliest cooldown/retry expiry.
      void pump().catch(() => {});
    }

    function disconnect() {
      const coord = root.BAMContainerCoordinator || (typeof globalThis !== 'undefined' ? globalThis.BAMContainerCoordinator : null);
      coord?.unregisterProvider?.('muses_image');
      const sched = getScheduler();
      if (wakeRegistered) {
        try {
          if (typeof wakeUnsub === 'function') wakeUnsub();
          else sched?.unregisterWake?.('muses_image');
        } catch (_) {}
        wakeUnsub = null;
        wakeRegistered = false;
      }
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      clearWakeTimer();
      if (prefsSyncTimer) { clearTimeout(prefsSyncTimer); prefsSyncTimer = null; }
      try { api?.storage?.onChanged?.removeListener?.(onPrefsStorageChanged); } catch (_) {}
    }

    registerCoordinator();

    root.BAMMusesImageActiveCount = activeCount;
    root.BAMMusesImagePump = () => { void pump().catch(() => {}); };

    return { dispatch, getState, addTasks, activeCount, pump, connect, disconnect };
  }

  root.BAMMusesImageTasks = { createMusesImageTasks };
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
