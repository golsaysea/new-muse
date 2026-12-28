/* Dreamina (https://dreamina.capcut.com/ai-tool/home) Account Pool & Infinite-Loop Task Scheduler.
 * - 100% Zero Auto-Login: discovers Firefox containers in sidebar group "Dreamina" only.
 * - Supports per-account concurrency 1..5 (default 1), batch copies 1..5 (default 1).
 * - Unlimited 0-credit guardrail: forces 720p when unlimited !== false, fails over on
 *   { ok: false, code: 'no_unlimited' } with 0 credit loss onto the next eligible ready account.
 * - Infinite loop scheduling: accounts NEVER become exhausted on task completion and stay ready. */
(root => {
  'use strict';

  const DM_ACCOUNTS_KEY = 'dreaminaAccounts';
  const DM_SETTINGS_KEY = 'dreaminaSettings';
  const CONCURRENCY_OPTIONS = [1, 2, 3, 4, 5];
  const ACTIVE_STATUSES = new Set(['preparing', 'submitting', 'running', 'downloading']);
  const TERMINAL_STATUSES = new Set(['done', 'completed', 'failed']);
  const MIN_VALID_VIDEO_BYTES = 1024;
  const invokeCloudDeliver = (cd, taskArg, urlArg, optsArg) => {
    if (typeof cd === 'function') return cd(taskArg, urlArg, optsArg);
    if (cd && typeof cd.deliverRemoteUrl === 'function') return cd.deliverRemoteUrl(taskArg, urlArg, optsArg);
    return null;
  };
  const hasCloudDeliver = cd => typeof cd === 'function' || typeof cd?.deliverRemoteUrl === 'function';
  async function assertValidMediaBlob(blob, bytes, label = '媒体文件') {
    const size = bytes ? bytes.length : Number(blob?.size || 0);
    if (!(size > 0)) {
      throw Error(`${label}为空（0 B），已拒绝`);
    }
    const mime = String(blob?.type || '').toLowerCase();
    if (/^(text\/html|application\/json|application\/xhtml\+xml|text\/xml)/i.test(mime)) {
      throw Error(`${label}类型无效（${mime}），已拒绝`);
    }
    if (bytes && bytes.length >= 6) {
      let head = '';
      const len = Math.min(64, bytes.length);
      for (let i = 0; i < len; i++) head += String.fromCharCode(bytes[i]);
      if (/^\s*(<!doctype\s+html|<html\b|<head\b|<body\b|\{\s*"(?:error|code|message|detail)"\s*:)/i.test(head)) {
        throw Error(`${label}内容头部异常（非有效媒体数据），已拒绝`);
      }
    }
  }

  const uid = () => 'dm_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const cleanName = s => String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\.+$/, '').trim().slice(0, 60) || 'dreamina';
  const sleep = ms => new Promise(r => {
    const t = setTimeout(r, Math.max(0, ms));
    t?.unref?.();
  });

  function isFeatureEnabled() {
    return root.BAM_FEATURES?.dreamina !== false;
  }

  function encodeBytesToBase64(u8) {
    const bytes = u8 instanceof Uint8Array ? u8 : new Uint8Array(u8 || []);
    const CHUNK = 0x8000;
    const parts = [];
    for (let i = 0; i < bytes.length; i += CHUNK) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK)));
    }
    return btoa(parts.join(''));
  }

  async function readBlobBytes(blob) {
    if (!blob) return new Uint8Array(0);
    if (typeof blob.arrayBuffer === 'function') {
      return new Uint8Array(await blob.arrayBuffer());
    }
    if (blob instanceof Uint8Array) return blob;
    if (blob instanceof ArrayBuffer) return new Uint8Array(blob);
    return new Uint8Array(0);
  }

  function probeImageDimensionsFromBytes(u8) {
    if (!u8 || u8.length < 16) return null;
    if (u8.length >= 24 && u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47) {
      const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
      return { width: dv.getUint32(16, false), height: dv.getUint32(20, false), mime: 'image/png' };
    }
    if (u8.length >= 10 && u8[0] === 0x47 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x38) {
      const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
      return { width: dv.getUint16(6, true), height: dv.getUint16(8, true), mime: 'image/gif' };
    }
    if (u8.length >= 30 && u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46
      && u8[8] === 0x57 && u8[9] === 0x45 && u8[10] === 0x42 && u8[11] === 0x50) {
      const chunk = String.fromCharCode(u8[12], u8[13], u8[14], u8[15]);
      const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
      if (chunk === 'VP8 ' && u8.length >= 30) {
        return { width: dv.getUint16(26, true) & 0x3fff, height: dv.getUint16(28, true) & 0x3fff, mime: 'image/webp' };
      }
      if (chunk === 'VP8L' && u8.length >= 25) {
        const b0 = u8[21], b1 = u8[22], b2 = u8[23], b3 = u8[24];
        const w = 1 + (((b1 & 0x3f) << 8) | b0);
        const h = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
        return { width: w, height: h, mime: 'image/webp' };
      }
      if (chunk === 'VP8X' && u8.length >= 30) {
        const w = 1 + (u8[24] | (u8[25] << 8) | (u8[26] << 16));
        const h = 1 + (u8[27] | (u8[28] << 8) | (u8[29] << 16));
        return { width: w, height: h, mime: 'image/webp' };
      }
    }
    if (u8[0] === 0xff && u8[1] === 0xd8) {
      let pos = 2;
      while (pos + 9 < u8.length) {
        if (u8[pos] !== 0xff) { pos++; continue; }
        const marker = u8[pos + 1];
        if (marker === 0xff) { pos++; continue; }
        if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          pos += 2;
          continue;
        }
        const segLen = (u8[pos + 2] << 8) | u8[pos + 3];
        if (segLen < 2) break;
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          if (pos + 9 <= u8.length) {
            const h = (u8[pos + 5] << 8) | u8[pos + 6];
            const w = (u8[pos + 7] << 8) | u8[pos + 8];
            return { width: w, height: h, mime: 'image/jpeg' };
          }
          break;
        }
        pos += 2 + segLen;
      }
      return { width: 0, height: 0, mime: 'image/jpeg' };
    }
    return null;
  }

  function sniffImageMime(u8, fallback = 'image/jpeg') {
    if (u8 && u8.length >= 8 && u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47) return 'image/png';
    if (u8 && u8.length >= 3 && u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) return 'image/jpeg';
    if (u8 && u8.length >= 12 && u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46
      && u8[8] === 0x57 && u8[9] === 0x45 && u8[10] === 0x42 && u8[11] === 0x50) return 'image/webp';
    if (u8 && u8.length >= 4 && u8[0] === 0x47 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x38) return 'image/gif';
    return fallback || 'image/jpeg';
  }

  function parseWavDuration(bytes) {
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
        byteRate = v.getUint32(o + 16, true);
      } else if (id === 'data') {
        dataBytes = Math.min(sz, Math.max(0, bytes.length - (o + 8)));
        break;
      }
      if (end > bytes.length || sz === 0) break;
      o = end + (sz % 2);
    }
    return (byteRate > 0 && dataBytes > 0) ? +(dataBytes / byteRate).toFixed(3) : 0;
  }

  function parseMp3Duration(bytes) {
    if (!bytes || bytes.length < 16) return 0;
    let offset = 0;
    if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33 && bytes.length >= 10) {
      const tagSize = ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f);
      offset = 10 + tagSize;
    }
    const BITRATES_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
    const BITRATES_V2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
    const RATES_V1 = [44100, 48000, 32000, 0];
    const RATES_V2 = [22050, 24000, 16000, 0];
    const RATES_V25 = [11025, 12000, 8000, 0];
    for (let pos = offset; pos + 4 <= Math.min(bytes.length, offset + 4096); pos++) {
      if (bytes[pos] === 0xff && (bytes[pos + 1] & 0xe0) === 0xe0) {
        const verBits = (bytes[pos + 1] >> 3) & 0x03;
        const layerBits = (bytes[pos + 1] >> 1) & 0x03;
        const brIdx = (bytes[pos + 2] >> 4) & 0x0f;
        const srIdx = (bytes[pos + 2] >> 2) & 0x03;
        const chanMode = (bytes[pos + 3] >> 6) & 0x03;
        if (verBits === 1 || layerBits === 0 || brIdx === 0 || brIdx === 15 || srIdx === 3) continue;
        const isV1 = verBits === 3;
        const sr = isV1 ? RATES_V1[srIdx] : (verBits === 2 ? RATES_V2[srIdx] : RATES_V25[srIdx]);
        const kbps = isV1 ? BITRATES_V1_L3[brIdx] : BITRATES_V2_L3[brIdx];
        if (!sr || !kbps) continue;
        const sideInfo = isV1 ? (chanMode === 3 ? 17 : 32) : (chanMode === 3 ? 9 : 17);
        const xingPos = pos + 4 + sideInfo;
        if (xingPos + 12 <= bytes.length) {
          const xTag = String.fromCharCode(bytes[xingPos], bytes[xingPos + 1], bytes[xingPos + 2], bytes[xingPos + 3]);
          if (xTag === 'Xing' || xTag === 'Info') {
            const flags = (bytes[xingPos + 4] << 24) | (bytes[xingPos + 5] << 16) | (bytes[xingPos + 6] << 8) | bytes[xingPos + 7];
            if (flags & 1) {
              const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
              const frames = dv.getUint32(xingPos + 8, false);
              const spf = isV1 ? 1152 : 576;
              if (frames > 0) return +((frames * spf) / sr).toFixed(3);
            }
          }
        }
        const audioBytes = Math.max(0, bytes.length - pos);
        return +((audioBytes * 8) / (kbps * 1000)).toFixed(3);
      }
    }
    return 0;
  }

  function sniffAudioContainer(bytes, mime = '', name = '') {
    const lowMime = String(mime || '').toLowerCase();
    const lowName = String(name || '').toLowerCase();
    if (bytes && bytes.length >= 12) {
      const b0 = bytes[0], b1 = bytes[1], b2 = bytes[2], b3 = bytes[3];
      if (b0 === 0x52 && b1 === 0x49 && b2 === 0x46 && b3 === 0x46
        && bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45) {
        return { ok: true, ext: 'wav', mime: 'audio/wav' };
      }
      if ((b0 === 0x49 && b1 === 0x44 && b2 === 0x33) || (b0 === 0xff && (b1 & 0xe0) === 0xe0)) {
        return { ok: true, ext: 'mp3', mime: 'audio/mpeg' };
      }
      if ((b0 === 0x4f && b1 === 0x67 && b2 === 0x67 && b3 === 0x53)
        || (b0 === 0x66 && b1 === 0x4c && b2 === 0x61 && b3 === 0x43)
        || (b0 === 0x1a && b1 === 0x45 && b2 === 0xdf && b3 === 0xa3)
        || (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70)) {
        return { ok: false, ext: '', mime: lowMime };
      }
    }
    if (/^audio\/(wav|x-wav|wave)$/i.test(lowMime) || /\.wav$/i.test(lowName)) {
      return { ok: true, ext: 'wav', mime: 'audio/wav' };
    }
    if (/^audio\/(mpeg|mp3)$/i.test(lowMime) || /\.mp3$/i.test(lowName)) {
      return { ok: true, ext: 'mp3', mime: 'audio/mpeg' };
    }
    return { ok: false, ext: '', mime: lowMime };
  }

  let busyAccountsGetter = () => [];
  root.BAMDreaminaBusyAccounts = () => busyAccountsGetter();

  function createDreaminaTasks(api, deps = {}) {
    const DB = deps.db || root.BAMFlowDB;
    const Meta = deps.meta || root.BAMDreaminaMeta;
    const web = deps.web || (root.BAMDreaminaWeb ? root.BAMDreaminaWeb.createDreaminaWeb(api, deps) : null);
    const cloudDeliver = deps.cloudDeliver || null;
    const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
    const POLL_INTERVAL_MS = Number.isFinite(Number(deps.pollIntervalMs)) ? Number(deps.pollIntervalMs) : 3000;
    const OPT_BACKOFF_BASE_MS = Number.isFinite(Number(deps.optBackoffMs)) ? Number(deps.optBackoffMs) : 25000;
    const log = (lvl, msg, extra) => { try { deps.log?.(lvl, '[Dreamina] ' + msg, extra); } catch (_) {} };

    let accounts = {};
    let discoveredAccounts = [];
    let settings = { running: true };
    let tasks = [];
    let loaded = false;
    let loadPromise = null;
    let pumping = false;
    let pumpAgain = false;
    let pollTimer = null;
    let connected = false;
    let wakeUnsub = null;
    let seqCounter = 0;

    // taskId -> accountId (supports per-account concurrency 1..5 cleanly and idempotently)
    const runningTaskSlots = new Map();
    const runningTaskIds = new Set();
    const downloadingTaskIds = new Set();
    const cancelledTaskIds = new Set();
    const removedTaskIds = new Set();

    function getBusyAccountIds() {
      const set = new Set();
      for (const accId of runningTaskSlots.values()) {
        if (accId) set.add(accId);
      }
      return [...set];
    }
    busyAccountsGetter = getBusyAccountIds;

    function getAccountActiveCount(accountId) {
      let c = 0;
      for (const aid of runningTaskSlots.values()) {
        if (aid === accountId) c++;
      }
      return c;
    }

    function releaseTaskSlot(taskId) {
      if (taskId) runningTaskSlots.delete(taskId);
    }

    function clampConc(val) {
      const n = Number(val);
      if (!Number.isFinite(n)) return 1;
      return Math.max(1, Math.min(5, Math.round(n)));
    }

    function notify() {
      try {
        api?.runtime?.sendMessage?.({ event: 'bam.dreamina.changed' }).catch?.(() => {});
      } catch (_) {}
    }

    function ensureAccountRecord(id, metaInfo = {}) {
      if (!accounts[id]) {
        accounts[id] = {
          id,
          name: metaInfo.name || id,
          color: metaInfo.color || '',
          icon: metaInfo.icon || '',
          enabled: true,
          loggedIn: false,
          status: 'unverified',
          hasUnlimited: null,
          unlimitedResolution: '720p',
          unlimitedQuota: null,
          totalCredits: null,
          vipCredits: 0,
          giftCredits: 0,
          purchaseCredits: 0,
          vipLevel: 'free',
          vipExpireAt: null,
          userId: '',
          screenName: '',
          email: '',
          concurrency: 1,
          checkedAt: 0,
          note: '',
          error: ''
        };
      } else {
        if (metaInfo.name) accounts[id].name = metaInfo.name;
        if (metaInfo.color !== undefined) accounts[id].color = metaInfo.color;
        if (metaInfo.icon !== undefined) accounts[id].icon = metaInfo.icon;
        accounts[id].concurrency = clampConc(accounts[id].concurrency);
      }
      return accounts[id];
    }

    async function saveAccounts() {
      await DB.set(DM_ACCOUNTS_KEY, accounts);
      notify();
    }

    async function saveTask(t) {
      if (removedTaskIds.has(t.id)) return;
      if (cancelledTaskIds.has(t.id) && !(t.status === 'failed' && t.error === '已取消')) return;
      t.updatedAt = now();
      if (DB.putDreaminaTask) await DB.putDreaminaTask(t);
      notify();
    }

    async function discover() {
      const rawIds = api?.contextualIdentities?.query
        ? await api.contextualIdentities.query({}).catch(() => null)
        : null;
      const ids = Array.isArray(rawIds) ? rawIds : [];
      const containerSet = Array.isArray(rawIds)
        ? new Set(ids.map(i => i?.cookieStoreId).filter(Boolean))
        : null;
      if (!api?.storage?.local) {
        return {
          accounts: ids.map(i => ({ id: i.cookieStoreId, name: i.name, color: i.color || '', icon: i.icon || '' })),
          containerSet
        };
      }
      const stored = await api.storage.local.get('bam_rebuild_prefs').catch(() => ({}));
      const prefs = stored?.bam_rebuild_prefs && typeof stored.bam_rebuild_prefs === 'object' ? stored.bam_rebuild_prefs : {};
      const knownEmails = root.BAMContainerCoordinator?.getAllKnownEmails?.() || {};
      const eligibleContainers = typeof root.BAMPlatformRegistry?.listEligibleContainers === 'function'
        ? root.BAMPlatformRegistry.listEligibleContainers('dreamina', ids, prefs, knownEmails)
        : (() => {
            const groupName = String(Meta?.GROUP_NAME || 'Dreamina').trim().toLowerCase();
            const groups = new Set(
              (prefs.groups || [])
                .filter(g => String(g?.name || '').trim().toLowerCase() === groupName)
                .map(g => g.id)
            );
            return ids.filter(i => prefs.accounts?.[i.cookieStoreId]?.recycled !== true && groups.has(prefs.accounts?.[i.cookieStoreId]?.groupId));
          })();
      const list = eligibleContainers
        .slice()
        .sort((a, b) => (prefs.accounts?.[a.cookieStoreId]?.order || 0) - (prefs.accounts?.[b.cookieStoreId]?.order || 0))
        .map(i => ({
          id: i.cookieStoreId,
          name: prefs.accounts?.[i.cookieStoreId]?.label || i.name,
          color: i.color || '',
          icon: i.icon || ''
        }));
      return { accounts: list, containerSet };
    }

    async function syncAccounts() {
      const { accounts: list, containerSet } = await discover();
      discoveredAccounts = list;
      let dirty = false;
      for (const a of list) {
        const had = !!accounts[a.id];
        const beforeName = accounts[a.id]?.name;
        ensureAccountRecord(a.id, a);
        if (!had || beforeName !== a.name) dirty = true;
      }
      if (containerSet) {
        for (const id of Object.keys(accounts)) {
          if (!containerSet.has(id)) {
            delete accounts[id];
            dirty = true;
          }
        }
      }
      if (dirty) await DB.set(DM_ACCOUNTS_KEY, accounts).catch(() => {});
      return list;
    }

    function listAccountsView() {
      return discoveredAccounts.map(info => {
        const a = ensureAccountRecord(info.id, info);
        const ac = getAccountActiveCount(a.id);
        return {
          ...a,
          concurrency: clampConc(a.concurrency),
          activeCount: ac,
          busy: ac > 0
        };
      });
    }

    function computeStats() {
      const list = listAccountsView();
      let ready = 0;
      let creditsOnly = 0;
      let noQuota = 0;
      let notLoggedIn = 0;
      let unverified = 0;
      let blocked = 0;
      let busy = 0;
      let disabled = 0;
      let totalSlots = 0;
      let activeSlots = 0;
      for (const a of list) {
        if (a.busy) busy++;
        activeSlots += a.activeCount || 0;
        if (a.enabled === false) { disabled++; continue; }
        if (a.status === 'blocked') blocked++;
        else if (a.status === 'not_logged_in') notLoggedIn++;
        else if (a.status === 'no_quota') noQuota++;
        else if (a.status === 'credits_only') creditsOnly++;
        else if (a.status === 'ready') {
          ready++;
          totalSlots += clampConc(a.concurrency);
        } else {
          unverified++;
        }
      }
      return {
        total: list.length,
        ready,
        creditsOnly,
        noQuota,
        notLoggedIn,
        unverified,
        blocked,
        busy,
        disabled,
        totalSlots,
        activeSlots
      };
    }

    async function load() {
      if (loaded) return;
      if (loadPromise) return loadPromise;
      loadPromise = (async () => {
        const [savedTasks, savedAcc, savedSet] = await Promise.all([
          DB.allDreaminaTasks ? DB.allDreaminaTasks().catch(() => []) : Promise.resolve([]),
          DB.get(DM_ACCOUNTS_KEY).catch(() => null),
          DB.get(DM_SETTINGS_KEY).catch(() => null)
        ]);
        let healedAccounts = false;
        if (savedAcc && typeof savedAcc === 'object') {
          accounts = savedAcc;
          for (const a of Object.values(accounts)) {
            if (a && (a.status === 'busy' || a.busy === true)) {
              if (a.status === 'busy') a.status = (a.loggedIn || a.everLoggedIn) ? 'ready' : 'unverified';
              delete a.busy;
              healedAccounts = true;
            }
          }
        }
        if (savedSet && typeof savedSet === 'object') settings = { ...settings, ...savedSet };
        tasks = Array.isArray(savedTasks) ? savedTasks : [];
        for (const t of tasks) {
          if (Number(t?.seq) > seqCounter) seqCounter = Number(t.seq);
        }
        await syncAccounts();
        if (healedAccounts) await saveAccounts().catch(() => {});

        const modified = [];
        for (const t of tasks) {
          if (t.status === 'preparing' && !t.submittedAt && !t.submitId && !t.historyRecordId && !t.remoteTaskId) {
            t.status = 'queued';
            t.stage = '重启后自动重新排队';
            t.account = '';
            t.accountId = '';
            t.accountName = '';
            modified.push(t);
          } else if ((t.status === 'submitting' || t.status === 'preparing' || t.status === 'running' || t.status === 'generating') && !t.submitId && !t.historyRecordId && !t.remoteTaskId && !t.videoUrl && !t.outputUrl) {
            if (t.submittedAt > 0) {
              t.status = 'crash_uncertain';
              t.stage = '中断待确认';
              t.error = '提交时中断，结果待核对（不会自动重提，请确认后手动重试）';
            } else {
              t.status = 'queued';
              t.stage = '重启后自动重新排队';
              t.account = '';
              t.accountId = '';
              t.accountName = '';
            }
            modified.push(t);
          } else if (!TERMINAL_STATUSES.has(t.status) && t.status !== 'crash_uncertain' && (t.videoUrl || t.outputUrl)) {
            t.videoUrl = t.videoUrl || t.outputUrl;
            t.outputUrl = t.outputUrl || t.videoUrl;
            t.status = 'downloading';
            t.stage = '重启后继续下载';
            modified.push(t);
          } else if (t.status === 'downloading' && !t.videoUrl) {
            if ((t.submitId || t.historyRecordId || t.remoteTaskId) && (t.accountId || t.account)) {
              t.status = 'running';
              t.stage = '重启后继续轮询';
            } else if (t.submittedAt > 0) {
              t.status = 'crash_uncertain';
              t.stage = '中断待确认';
              t.error = '下载记录缺失远端地址与任务 ID，请核对后手动重试';
            } else {
              t.status = 'queued';
              t.stage = '重启后自动重新排队';
              t.account = '';
              t.accountId = '';
              t.accountName = '';
            }
            modified.push(t);
          } else if ((t.status === 'submitting' || t.status === 'preparing') && (t.submitId || t.historyRecordId || t.remoteTaskId)) {
            t.status = 'running';
            t.stage = '重启后继续轮询';
            modified.push(t);
          }
        }
        if (modified.length) {
          if (DB.putDreaminaTasks) await DB.putDreaminaTasks(modified).catch(() => {});
          else if (DB.putDreaminaTask) await Promise.all(modified.map(x => DB.putDreaminaTask(x).catch(() => {})));
        }
        loaded = true;
      })().finally(() => {
        if (!loaded) loadPromise = null;
      });
      return loadPromise;
    }

    function activeCount() {
      let n = 0;
      for (const t of tasks) {
        if (ACTIVE_STATUSES.has(t.status)) n++;
      }
      return Math.max(n, runningTaskIds.size, runningTaskSlots.size);
    }

    const isTaskCancelled = t => !!(t && (removedTaskIds.has(t.id) || cancelledTaskIds.has(t.id) || (t.status === 'failed' && t.error === '已取消')));

    function buildDownloadFilename(t) {
      const batchDir = cleanName(t.batchName || 'Dreamina');
      const prodStem = cleanName(t.productName || t.id);
      const segIdx = String(t.segNo || t.segIndex || 1).padStart(2, '0');
      const cp = Number(t.copy || 1) > 1 ? `_c${t.copy}` : '';
      const ver = Number(t.version || 1) > 1 ? `_v${t.version}` : '';
      return `${batchDir}/${prodStem}_s${segIdx}${cp}${ver}_${t.id.slice(-6)}.mp4`;
    }

    const isBrowserExtEnv = () => typeof location === 'object' && /^moz-extension:/i.test(location.protocol || '') && typeof fetch === 'function';

    async function aria2Download(t, url, filename, opts = {}) {
      if (!isBrowserExtEnv() || !url) return false;
      const helperBase = root.BAM_HELPER_ORIGIN || 'http://127.0.0.1:19773';
      const extOrig = (api?.runtime?.getURL ? api.runtime.getURL('') : location.origin).replace(/\/+$/, '');
      const u = helperBase + '/aria2?url=' + encodeURIComponent(url)
        + '&subpath=' + encodeURIComponent(filename)
        + '&ext=' + encodeURIComponent(extOrig);
      const r = await fetch(u, { method: 'POST', headers: { 'X-BAM-Local': '1' }, signal: AbortSignal.timeout(5000) }).catch(() => null);
      if (!r || !r.ok) return false;
      const start = await r.json().catch(() => null);
      if (!start?.ok || !start.id) return false;

      let lastPct = -1;
      let lastProgressAt = Date.now();
      const queuedSince = Date.now();
      const STALL_MS = 40000;
      const MAX_QUEUE_WAIT_MS = 90000;
      const deadline = Date.now() + 12 * 60000;
      while (Date.now() < deadline) {
        if (isTaskCancelled(t)) return true;
        await sleep(750);
        if (isTaskCancelled(t)) return true;
        const sr = await fetch(
          helperBase + '/aria2status?id=' + encodeURIComponent(start.id) + '&ext=' + encodeURIComponent(extOrig),
          { method: 'POST', headers: { 'X-BAM-Local': '1' }, signal: AbortSignal.timeout(5000) }
        ).catch(() => null);
        if (!sr || !sr.ok) {
          if (Date.now() - lastProgressAt > STALL_MS) return false;
          continue;
        }
        const st = await sr.json().catch(() => null);
        if (!st) continue;
        if (st.state === 'complete' && st.fileSize >= MIN_VALID_VIDEO_BYTES) {
          t.file = st.path;
          t.filePath = st.path;
          if (!opts.deferFinalize) {
            t.status = 'done';
            t.stage = '';
            t.error = '';
            t.doneAt = t.doneAt > 0 ? t.doneAt : now();
            await saveTask(t);
          }
          return true;
        }
        if (st.state === 'failed') return false;
        if (st.state === 'queued') {
          if (Date.now() - queuedSince > MAX_QUEUE_WAIT_MS) return false;
          lastProgressAt = Date.now();
          continue;
        }
        const pct = Number(st.pct) || 0;
        if (pct > lastPct) {
          lastProgressAt = Date.now();
          if (pct >= lastPct + 5 || lastPct < 0) {
            lastPct = pct;
            t.stage = `下载视频 ${pct}%`;
            await saveTask(t);
          }
        } else if (Date.now() - lastProgressAt > STALL_MS) {
          return false;
        }
      }
      return false;
    }

    async function downloadLocally(t, url, opts = {}) {
      const filename = buildDownloadFilename(t);
      if (await aria2Download(t, url, filename, opts).catch(() => false)) {
        return t.file || filename;
      }
      if (!api?.downloads?.download) {
        throw Error('浏览器下载接口不可用');
      }
      const cookieStoreId = t.accountId || t.account || '';
      const dlOpts = {
        url,
        filename,
        conflictAction: 'uniquify',
        saveAs: false,
        ...(cookieStoreId ? { cookieStoreId } : {})
      };
      let dlId;
      try {
        dlId = await api.downloads.download(dlOpts);
      } catch (e) {
        if (dlOpts.cookieStoreId) {
          delete dlOpts.cookieStoreId;
          dlId = await api.downloads.download(dlOpts);
        } else {
          throw e;
        }
      }
      t.downloadId = dlId;
      await saveTask(t);
      if (typeof api.downloads.search !== 'function') {
        t.file = filename;
        t.filePath = t.file;
        if (!opts.deferFinalize) {
          t.status = 'done';
          t.stage = '';
          t.doneAt = now();
        }
        await saveTask(t);
        return t.file;
      }
      const deadline = Date.now() + 15 * 60000;
      while (Date.now() < deadline) {
        if (isTaskCancelled(t)) return '';
        const found = await api.downloads.search({ id: dlId }).catch(() => []);
        const d = Array.isArray(found) ? found[0] : found;
        if (d?.state === 'complete' && d.exists !== false) {
          const minSz = isBrowserExtEnv() ? MIN_VALID_VIDEO_BYTES : 1;
          if (d.fileSize != null && !(d.fileSize >= minSz)) {
            throw Error(`下载视频文件为空或损坏（${d.fileSize} B）`);
          }
          t.file = d.filename || filename;
          t.filePath = t.file;
          if (!opts.deferFinalize) {
            t.status = 'done';
            t.stage = '';
            t.doneAt = t.doneAt > 0 ? t.doneAt : now();
          }
          await saveTask(t);
          return t.file;
        }
        if (d?.state === 'interrupted') {
          if (typeof api.downloads.removeFile === 'function') {
            await api.downloads.removeFile(dlId).catch(() => {});
          }
          if (typeof api.downloads.erase === 'function') {
            await api.downloads.erase({ id: dlId }).catch(() => {});
          }
          throw Error('视频下载中断' + (d.error ? '：' + d.error : ''));
        }
        await sleep(Math.min(1000, Math.max(10, POLL_INTERVAL_MS)));
      }
      throw Error('视频下载超时');
    }

    async function downloadFromBlobFallback(t, url, opts = {}) {
      const accountId = t.accountId || t.account || '';
      if (!accountId || typeof web?.fetchVideoBytes !== 'function') {
        throw Error('容器页 fetch 兜底不可用');
      }
      if (typeof URL?.createObjectURL !== 'function' || typeof Blob !== 'function') {
        throw Error('当前环境不支持 Blob 下载兜底');
      }
      const fetched = await web.fetchVideoBytes(accountId, url);
      const bytes = fetched?.bytes instanceof Uint8Array
        ? fetched.bytes
        : (fetched instanceof Uint8Array ? fetched : null);
      if (!bytes || !bytes.byteLength) {
        throw Error('容器页 fetch 未返回有效视频字节');
      }
      const contentType = fetched?.contentType || 'video/mp4';
      const blob = new Blob([bytes], { type: contentType });
      const blobUrl = URL.createObjectURL(blob);
      try {
        return await downloadLocally(t, blobUrl, opts);
      } finally {
        if (typeof URL?.revokeObjectURL === 'function') {
          try { URL.revokeObjectURL(blobUrl); } catch (_) {}
        }
      }
    }

    async function refreshDownloadUrls(t, currentUrl, knownUrls = []) {
      const accountId = t.accountId || t.account || '';
      const out = [];
      const pushUrl = u => {
        const s = typeof u === 'string' ? u.trim() : '';
        if (s && /^https?:\/\//i.test(s) && !out.includes(s)) out.push(s);
      };
      if (accountId && typeof web?.getDownloadCandidates === 'function') {
        const candRes = await web.getDownloadCandidates(accountId, {
          itemId: t.itemId || '',
          historyRecordId: t.historyRecordId || '',
          fallbackUrl: currentUrl
        }).catch(() => null);
        if (candRes && Array.isArray(candRes.urls)) {
          for (const u of candRes.urls) pushUrl(u);
        }
        if (candRes?.url) pushUrl(candRes.url);
      } else if (accountId && typeof web?.getDownloadUrl === 'function') {
        const dlRes = await web.getDownloadUrl(accountId, {
          itemId: t.itemId || '',
          historyRecordId: t.historyRecordId || '',
          fallbackUrl: currentUrl
        }).catch(() => null);
        if (typeof dlRes === 'string') {
          pushUrl(dlRes);
        } else if (dlRes && typeof dlRes === 'object') {
          if (Array.isArray(dlRes.urls)) {
            for (const u of dlRes.urls) pushUrl(u);
          }
          pushUrl(dlRes.url || dlRes.videoUrl || dlRes.data?.url || dlRes.data?.videoUrl);
        }
      }
      for (const u of knownUrls) pushUrl(u);
      pushUrl(currentUrl);
      return out;
    }

    async function deliverTaskVideo(t, rawUrl, initialCandidates = []) {
      if (downloadingTaskIds.has(t.id)) return;
      downloadingTaskIds.add(t.id);
      try {
        t.videoUrl = rawUrl;
        t.outputUrl = rawUrl;
        t.status = 'downloading';
        t.stage = '正在交付视频…';
        await saveTask(t);

        const effMode = t.deliveryMode
          || (typeof deps.getDefaultDeliveryMode === 'function' ? deps.getDefaultDeliveryMode() : '')
          || (t.remoteOwned ? 'cloud' : 'local');
        const wantCloud = Boolean(
          hasCloudDeliver(cloudDeliver) && (
            effMode === 'cloud'
            || effMode === 'both'
            || t.uploadToDrive
            || t.autoSendToReview
            || t.remoteOwned
          )
        );
        const filename = t.filename || buildDownloadFilename(t);
        if (!t.filename) t.filename = filename;
        if (effMode === 'cloud' && hasCloudDeliver(cloudDeliver)) {
          const cloudTask = {
            ...(t.deliveryMode === effMode ? t : { ...t, deliveryMode: effMode }),
            filename,
            file: t.file || filename
          };
          const cr = await invokeCloudDeliver(cloudDeliver, cloudTask, rawUrl, { skipLocal: true });
          if (cr && cr.handled && cr.skipLocalDownload === true) {
            t.cloudOnly = true;
            t.file = '';
            t.cloudVideoUrl = cr.cloudVideoUrl || '';
            if (cr.driveViewUrl) t.driveViewUrl = cr.driveViewUrl;
            if (cr.driveDownloadUrl) t.driveDownloadUrl = cr.driveDownloadUrl;
            t.status = 'done';
            t.stage = '';
            t.doneAt = t.doneAt > 0 ? t.doneAt : now();
            await saveTask(t);
            return;
          }
          throw Error(cr?.error || '云端直传失败（仅云端模式不标记完成）');
        }

        if (isTaskCancelled(t)) return;
        const needDualCloud = Boolean(wantCloud && effMode !== 'cloud');
        const runLocalWithRetries = async () => {
          let candidateUrls = [];
          for (const u of [rawUrl, ...(Array.isArray(initialCandidates) ? initialCandidates : [])]) {
            const s = typeof u === 'string' ? u.trim() : '';
            if (s && !candidateUrls.includes(s)) candidateUrls.push(s);
          }
          let activeUrl = candidateUrls[0] || rawUrl;
          const triedUrls = new Set();
          let lastDlErr = null;
          for (let dlTry = 1; dlTry <= 3; dlTry++) {
            if (isTaskCancelled(t)) return;
            try {
              if (dlTry < 3) {
                triedUrls.add(activeUrl);
                await downloadLocally(t, activeUrl, { deferFinalize: true });
              } else {
                await downloadFromBlobFallback(t, activeUrl, { deferFinalize: true });
              }
              lastDlErr = null;
              break;
            } catch (dlErr) {
              lastDlErr = dlErr;
              if (dlTry < 3 && !isTaskCancelled(t)) {
                const errMsg = String(dlErr?.message || dlErr || '');
                const isNetErr = /NETWORK_FAILED|NETWORK_TIMEOUT|TIMEOUT|中断|网络/i.test(errMsg);
                const refreshed = await refreshDownloadUrls(t, activeUrl, candidateUrls);
                if (refreshed.length) {
                  candidateUrls = refreshed;
                  const nextUntried = refreshed.find(u => !triedUrls.has(u));
                  const nextUrl = nextUntried || refreshed[0] || activeUrl;
                  if (nextUrl && nextUrl !== activeUrl) {
                    activeUrl = nextUrl;
                    t.videoUrl = activeUrl;
                    t.outputUrl = activeUrl;
                  }
                }
                t.stage = dlTry === 2
                  ? '视频下载切换容器页兜底…'
                  : (isNetErr ? '视频下载网络波动，换新直链重试…' : `视频下载重试 (${dlTry}/2)…`);
                await saveTask(t);
                await sleep(Math.min(8000, (isNetErr ? 2000 : 1500) * Math.pow(2, dlTry - 1)));
              }
            }
          }
          if (lastDlErr) {
            if (!t.videoUrl && activeUrl) t.videoUrl = activeUrl;
            throw lastDlErr;
          }
        };

        // 双存模式：先本地落盘并写入 t.file / t.filename，再调用 cloudDeliver；云端失败入后台重试队列
        await runLocalWithRetries();
        if (isTaskCancelled(t)) return;
        if (!t.file) {
          throw Error('本地视频落盘失败，未生成有效文件路径');
        }
        if (needDualCloud) {
          const cloudTask = {
            ...(t.deliveryMode === effMode ? t : { ...t, deliveryMode: effMode }),
            filename: t.filename || filename,
            file: t.file
          };
          const [cloudSettled] = await Promise.allSettled([
            Promise.resolve().then(() => invokeCloudDeliver(cloudDeliver, cloudTask, rawUrl, { skipLocal: false }))
          ]);
          const cr = cloudSettled.status === 'fulfilled' ? cloudSettled.value : null;
          if (cr?.cloudVideoUrl) t.cloudVideoUrl = cr.cloudVideoUrl;
          if (cr?.driveViewUrl) t.driveViewUrl = cr.driveViewUrl;
          if (cr?.driveDownloadUrl) t.driveDownloadUrl = cr.driveDownloadUrl;
          if (cloudSettled.status === 'rejected' || (cr && cr.error)) {
            t.cloudError = String(cloudSettled.reason?.message || cr?.error || '云端回传失败');
            t.cloudRetryPending = true;
            log('warn', `${t.productName || t.id} 云端交付失败，已入后台补传队列：${t.cloudError}`);
            try { root.BAMGDrive?.enqueueRetry?.(t); } catch (_) {}
            try { deps.enqueueCloudRetry?.(t); } catch (_) {}
          }
        }
        if (isTaskCancelled(t)) return;
        t.cloudOnly = false;
        t.status = 'done';
        t.stage = '';
        t.doneAt = t.doneAt > 0 ? t.doneAt : now();
        await saveTask(t);
      } catch (e) {
        if (!isTaskCancelled(t)) {
          t.status = 'failed';
          t.error = '视频下载失败：' + String(e?.message || e);
          t.stage = '';
          await saveTask(t);
        }
      } finally {
        downloadingTaskIds.delete(t.id);
      }
    }

    async function optimizeTaskPrompt(t, loadedImages, loadedAudio) {
      const normalizeMentions = s => (Meta?.normalizePromptMentions ? Meta.normalizePromptMentions(s) : String(s ?? ''));
      const imgCount = loadedImages.length;
      const hasAudio = !!loadedAudio;
      if (t.opt !== true || t.optimizedPrompt) {
        const base = t.optimizedPrompt || t.originalPrompt || '';
        const normalized = normalizeMentions(base);
        t.optimizedPrompt = normalized;
        t.prompt = normalized;
        return normalized;
      }
      const optMod = root.BAMH3Optimizer;
      if (!optMod || !deps.gemini) {
        const normalized = normalizeMentions(t.originalPrompt || '');
        t.optimizedPrompt = normalized;
        t.prompt = normalized;
        return normalized;
      }
      const optFn = hasAudio ? optMod.optimizeMv : (optMod.optimizeMulti || optMod.optimize);
      if (typeof optFn !== 'function') {
        const normalized = normalizeMentions(t.originalPrompt || '');
        t.optimizedPrompt = normalized;
        t.prompt = normalized;
        return normalized;
      }
      t.stage = '生成词优化';
      await saveTask(t);
      const assets = loadedImages.map((im, idx) => ({
        slot: idx,
        name: im.name || `image_${idx + 1}.jpg`,
        type: im.mime || 'image/jpeg',
        blob: im.blob
      }));
      const optPayload = {
        module: hasAudio ? 'mv' : 'multi',
        draft: {
          duration: t.durationSec || t.duration || 5,
          aspect: t.aspect || '9:16',
          start: 0
        },
        assets,
        ...(hasAudio ? {
          audioAsset: {
            name: loadedAudio.name || `audio.${loadedAudio.ext}`,
            type: loadedAudio.mime || 'audio/wav',
            blob: loadedAudio.blob
          }
        } : {}),
        originalPrompt: t.originalPrompt || ''
      };
      try {
        const out = await optFn(
          optPayload,
          deps.gemini,
          async st => {
            t.stage = st;
            await saveTask(t);
          },
          () => isTaskCancelled(t)
        );
        const rawText = String(out?.text || out || '').trim() || (t.originalPrompt || '');
        const normalized = normalizeMentions(rawText);
        t.optimizedPrompt = normalized;
        t.prompt = normalized;
        t.optRetryCount = 0;
        delete t.optNextAt;
        delete t.errorCategory;
        await saveTask(t);
        return normalized;
      } catch (e) {
        const msg = String(e?.message || e);
        if (isTaskCancelled(t)) throw e;
        if (!hasAudio && imgCount === 0 && /参考图|image|picture|asset/i.test(msg)) {
          const normalized = normalizeMentions(t.originalPrompt || '');
          t.optimizedPrompt = normalized;
          t.prompt = normalized;
          return normalized;
        }
        const isRateLimit = e?.code === 'GEMINI_ALL_COOLING' || /429|503|504|quota|rate limit|限流|冷却|timeout/i.test(msg);
        if (isRateLimit) {
          const retries = Number(t.optRetryCount || 0);
          if (retries < 3) {
            const nextRetry = retries + 1;
            const backoff = OPT_BACKOFF_BASE_MS * nextRetry;
            t.optRetryCount = nextRetry;
            t.optNextAt = now() + backoff;
            t.status = 'queued';
            t.account = '';
            t.accountId = '';
            t.accountName = '';
            t.stage = `Gemini 限流冷却中，稍后重试优化 (${nextRetry}/3)`;
            await saveTask(t);
            const err = Error(t.stage);
            err.requeued = true;
            throw err;
          }
          t.errorCategory = 'gemini_quota_exhausted';
          t.pointsCharged = false;
          t.retryableByAi = true;
          throw Object.assign(Error(`Gemini 优化失败（已冷却重试 3 轮仍限流）：${msg}`), {
            errorCategory: 'gemini_quota_exhausted',
            pointsCharged: false,
            retryableByAi: true
          });
        }
        throw e;
      }
    }

    async function loadAndValidateTaskMedia(t) {
      const modelSpec = (typeof Meta?.getModelSpec === 'function'
        ? Meta.getModelSpec(t.model)
        : (Meta?.MODELS?.[t.model] || Meta?.MODELS?.seedance_26_flash || Meta?.MODELS?.seedance_20_fast)) || {
        maxImages: 10,
        maxVideos: 5,
        maxTotalReferences: 50,
        maxImageBytes: 30 * 1048576,
        maxAudioBytes: 15 * 1048576,
        maxVideoBytes: 50 * 1048576
      };
      const imgIds = Array.isArray(t.imageIds) ? t.imageIds.filter(Boolean) : [];
      const vidIds = Array.isArray(t.videoIds) ? t.videoIds.filter(Boolean) : [];
      if (imgIds.length > modelSpec.maxImages) {
        throw Error(`Dreamina Omni reference 最多支持 ${modelSpec.maxImages} 张参考图`);
      }
      if (vidIds.length > modelSpec.maxVideos) {
        throw Error(`Dreamina Omni reference 最多支持 ${modelSpec.maxVideos} 个参考视频`);
      }
      const totalRefs = imgIds.length + vidIds.length + (t.audioImageId ? 1 : 0);
      if (totalRefs > modelSpec.maxTotalReferences) {
        throw Error(`Dreamina 参考素材总数不能超过 ${modelSpec.maxTotalReferences} 个`);
      }

      const loadedImages = [];
      const loadedVideos = [];
      let loadedAudio = null;
      const assets = [];

      for (let i = 0; i < imgIds.length; i++) {
        const rec = await DB.getImage(imgIds[i]);
        if (!rec?.blob) throw Error(`参考图 ${i + 1} 已丢失，请删掉重建`);
        const bytes = await readBlobBytes(rec.blob);
        await assertValidMediaBlob(rec.blob, bytes, `参考图 ${i + 1}`);
        if (bytes.length > modelSpec.maxImageBytes) {
          throw Error(`参考图 ${i + 1} 大小超过 30 MB 上限`);
        }
        const probed = probeImageDimensionsFromBytes(bytes);
        let width = Number(rec.width || probed?.width || 0);
        let height = Number(rec.height || probed?.height || 0);
        if ((!width || !height) && typeof createImageBitmap === 'function') {
          try {
            const bmp = await createImageBitmap(rec.blob);
            width = bmp.width;
            height = bmp.height;
            bmp.close?.();
          } catch (_) {}
        }
        const mime = sniffImageMime(bytes, rec.type || rec.blob.type || probed?.mime || 'image/jpeg');
        const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
        const item = {
          kind: 'image',
          role: 'image',
          slot: i + 1,
          imageId: imgIds[i],
          blob: rec.blob,
          bytes,
          bytesBase64: encodeBytesToBase64(bytes),
          mime,
          name: rec.name || `image_${i + 1}.${ext}`,
          width,
          height
        };
        loadedImages.push(item);
        assets.push(item);
      }

      for (let i = 0; i < vidIds.length; i++) {
        const vrec = await DB.getImage(vidIds[i]);
        if (!vrec?.blob) throw Error(`参考视频 ${i + 1} 已丢失，请删掉重建`);
        const bytes = await readBlobBytes(vrec.blob);
        await assertValidMediaBlob(vrec.blob, bytes, `参考视频 ${i + 1}`);
        if (bytes.length > modelSpec.maxVideoBytes) {
          throw Error(`参考视频 ${i + 1} 大小超过 50 MB 上限`);
        }
        const mime = vrec.type || vrec.blob.type || 'video/mp4';
        const item = {
          kind: 'video',
          role: 'video',
          slot: i + 1,
          imageId: vidIds[i],
          blob: vrec.blob,
          bytes,
          bytesBase64: encodeBytesToBase64(bytes),
          mime,
          name: vrec.name || `video_${i + 1}.mp4`
        };
        loadedVideos.push(item);
        assets.push(item);
      }

      if (t.audioImageId) {
        const arec = await DB.getImage(t.audioImageId);
        if (!arec?.blob) throw Error('参考音频已丢失，请删掉重建');
        const bytes = await readBlobBytes(arec.blob);
        await assertValidMediaBlob(arec.blob, bytes, '参考音频');
        if (bytes.length > modelSpec.maxAudioBytes) {
          throw Error('Dreamina 参考音频大小不能超过 15 MB');
        }
        const info = sniffAudioContainer(bytes, arec.type || arec.blob.type, arec.name);
        if (!info.ok) {
          throw Error('Dreamina 参考音频仅支持 MP3 或 WAV 格式');
        }
        let durSec = Number(t.audioDuration || arec.duration || 0);
        if (!durSec) {
          durSec = info.ext === 'wav' ? parseWavDuration(bytes) : parseMp3Duration(bytes);
        }
        loadedAudio = {
          kind: 'audio',
          role: 'audio',
          slot: 1,
          imageId: t.audioImageId,
          blob: arec.blob,
          bytes,
          bytesBase64: encodeBytesToBase64(bytes),
          ext: info.ext,
          mime: info.mime,
          name: arec.name || `audio.${info.ext}`,
          durationSec: durSec || Number(t.durationSec || t.duration || 5)
        };
        assets.push(loadedAudio);
      }

      return { loadedImages, loadedVideos, loadedAudio, assets };
    }

    async function pollExistingTask(task, accountId, onGenDone = null) {
      if (!accountId || (!task.submitId && !task.historyRecordId && !task.remoteTaskId)) return;
      const deadline = Date.now() + 60 * 60000;
      let consecutiveErrors = 0;
      while (Date.now() < deadline) {
        if (isTaskCancelled(task)) return;
        await sleep(POLL_INTERVAL_MS);
        if (isTaskCancelled(task)) return;

        let pollRes;
        try {
          pollRes = await web.pollVideo(accountId, {
            submitId: task.submitId,
            historyRecordId: task.historyRecordId,
            remoteTaskId: task.remoteTaskId
          });
          consecutiveErrors = 0;
        } catch (pollErr) {
          consecutiveErrors++;
          const errCode = String(pollErr?.code || '');
          if (errCode === 'not_logged_in' || errCode === 'login_expired' || errCode === 'auth_expired') {
            const acc = ensureAccountRecord(accountId);
            acc.loggedIn = false;
            acc.status = 'not_logged_in';
            acc.error = pollErr?.message || '登录已失效';
            acc.note = '未登录';
            await saveAccounts();
            throw pollErr;
          }
          if (consecutiveErrors > 5) {
            throw pollErr;
          }
          const retryStage = `生成中（轮询重试 ${consecutiveErrors}/5）…`;
          if (task.stage !== retryStage) {
            task.stage = retryStage;
            await saveTask(task);
          }
          continue;
        }

        const pData = (pollRes?.data && typeof pollRes.data === 'object') ? pollRes.data : (pollRes || {});
        const st = String(pData.state || pData.status || '').toLowerCase();
        const pCode = String(pData.code || pollRes?.code || '').toLowerCase();

        if (st === 'login_expired' || st === 'not_logged_in' || st === 'auth_expired' || pCode === 'login_expired' || pCode === 'not_logged_in' || pCode === 'auth_expired') {
          const acc = ensureAccountRecord(accountId);
          acc.loggedIn = false;
          acc.status = 'not_logged_in';
          acc.error = String(pData.error || pData.message || '登录已失效');
          acc.note = '未登录';
          await saveAccounts();
          throw Object.assign(Error(acc.error || 'Dreamina 登录已失效'), { code: 'login_expired' });
        }

        if (st === 'completed' || st === 'done' || st === 'succeeded' || st === 'success') {
          const itemId = pData.itemId || task.itemId || '';
          task.itemId = itemId;
          const fallbackUrl = pData.videoUrl || pData.url || '';
          let rawUrl = fallbackUrl;
          if (typeof web.getDownloadUrl === 'function') {
            const dlRes = await web.getDownloadUrl(accountId, {
              itemId,
              historyRecordId: task.historyRecordId,
              fallbackUrl
            }).catch(() => fallbackUrl);
            if (typeof dlRes === 'string' && dlRes) {
              rawUrl = dlRes;
            } else if (dlRes && typeof dlRes === 'object') {
              rawUrl = dlRes.url || dlRes.videoUrl || dlRes.data?.url || dlRes.data?.videoUrl || fallbackUrl;
            }
          }
          if (!rawUrl) throw Error('Dreamina 生成完成但未返回视频地址');
          if (pData.thumbnailUrl) task.thumbnailUrl = pData.thumbnailUrl;

          // Release concurrency slot & scheduler generation lease immediately on generation completion; NEVER mark account exhausted!
          releaseTaskSlot(task.id);
          if (typeof onGenDone === 'function') {
            try { onGenDone(); } catch (_) {}
          }
          void pump().catch(() => {});

          await deliverTaskVideo(task, rawUrl);
          return;
        }

        if (st === 'failed' || st === 'error' || st === 'nsfw' || st === 'moderated' || st === 'cancelled' || st === 'canceled') {
          if (st === 'nsfw' || st === 'moderated') {
            throw Object.assign(Error('Dreamina 内容安全审核未通过'), {
              errorCategory: 'policy_violation',
              failureCode: 'content_refusal',
              pointsCharged: false,
              retryableByAi: false
            });
          }
          throw Error(String(pData.error || pData.failMsg || pData.message || 'Dreamina 上游生成失败'));
        }

        const nextStage = pData.stageHint || (pData.progress > 0 ? `生成中 ${pData.progress}%…` : '生成中…');
        if (task.stage !== nextStage) {
          task.stage = nextStage;
          await saveTask(task);
        }
      }
      throw Error('Dreamina 生成超时（超过 60 分钟）');
    }

    async function runOneTask(accountId, task, leaseInfo = null) {
      let leaseId = leaseInfo?.lease?.leaseId || '';
      let leaseHb = leaseId && root.BAMGlobalScheduler?.renew
        ? setInterval(() => { try { root.BAMGlobalScheduler.renew(leaseId); } catch (_) {} }, 45_000)
        : null;
      leaseHb?.unref?.();
      const releaseGenLease = () => {
        if (leaseHb) { clearInterval(leaseHb); leaseHb = null; }
        if (leaseId) {
          const lid = leaseId;
          leaseId = '';
          try { root.BAMGlobalScheduler?.release?.(lid); } catch (_) {}
          getSharedPool()?.wakeAll?.();
          try { root.BAMGlobalScheduler?.requestPump?.('dreamina:done'); } catch (_) {}
        }
      };
      runningTaskIds.add(task.id);
      try {
        const acc = ensureAccountRecord(accountId);
        task.account = accountId;
        task.accountId = accountId;
        task.accountName = acc.name || accountId;
        task.status = 'preparing';
        task.stage = '准备素材…';
        task.error = '';
        task.startedAt = task.startedAt > 0 ? task.startedAt : now();
        await saveTask(task);

        const { loadedImages, loadedVideos, loadedAudio, assets } = await loadAndValidateTaskMedia(task);
        if (isTaskCancelled(task)) return;

        await optimizeTaskPrompt(task, loadedImages, loadedAudio);
        if (isTaskCancelled(task)) return;

        const isUnlimited = false;
        const modelSpec = typeof Meta?.getModelSpec === 'function'
          ? Meta.getModelSpec(task.model)
          : (Meta?.MODELS?.[task.model] || Meta?.MODELS?.seedance_26_flash || Meta?.MODELS?.seedance_20_fast);
        const effModel = modelSpec?.id || task.model || 'seedance_26_flash';
        const effModelShort = modelSpec?.shortName || (effModel === 'seedance_26_flash' ? 'Seedance 2.6 Flash' : 'Seedance 2.0 Fast');
        const effRes = task.resolution || '720p';
        task.model = effModel;
        task.unlimited = false;
        task.resolution = effRes;

        const payload = {
          prompt: task.prompt || task.optimizedPrompt || task.originalPrompt || '',
          model: effModel,
          aspect: task.aspect || '9:16',
          resolution: effRes,
          duration: Number(task.durationSec || task.duration || 5),
          unlimited: isUnlimited,
          opt: !!task.opt,
          assets,
          images: loadedImages,
          videos: loadedVideos,
          audio: loadedAudio
        };

        task.status = 'submitting';
        task.submittedAt = now();
        task.stage = `提交 ${effModelShort}…`;
        await saveTask(task);

        let subRes;
        try {
          subRes = await web.submitVideo(accountId, payload);
        } catch (subErr) {
          subRes = {
            ok: false,
            code: subErr?.code || '',
            error: String(subErr?.message || subErr)
          };
        }

        if (isTaskCancelled(task)) return;

        if (subRes && subRes.ok === false) {
          const subPolicyDiag = root.BAMPolicyGuard?.diagnosePolicyBlock
            ? root.BAMPolicyGuard.diagnosePolicyBlock({
                platform: 'dreamina',
                code: subRes.code || '',
                error: subRes.error || '',
                explicitPolicy: subRes.code === 'policy_violation',
                rawReason: subRes.error || '',
                hasRefImages: Boolean(task.imageId || (Array.isArray(task.imageIds) && task.imageIds.length)),
                hasAudio: Boolean(task.audioId || (Array.isArray(task.audioIds) && task.audioIds.length))
              })
            : (subRes.code === 'policy_violation'
                ? { isPolicyBlock: true, policyKind: 'prompt_safety', badgeLabel: '敏感内容审核拦截', remediationHint: '触发 Dreamina 内容安全审核拦截（未伤账号、不扣配额）。请点击「改词重投」或「去图重投」后再试。' }
                : { isPolicyBlock: false });
          if (subPolicyDiag?.isPolicyBlock) {
            delete task.submittedAt;
            throw Object.assign(Error(subRes.error || 'Dreamina 内容安全审核未通过'), {
              errorCategory: 'policy_violation',
              failureCode: 'content_refusal',
              policy: true,
              policyDiag: subPolicyDiag,
              pointsCharged: false,
              retryableByAi: false
            });
          }
          if (subRes.code === 'concurrency_busy') {
            delete task.submittedAt;
            const cRetries = Number(task.concurrencyBusyRetries || 0) + 1;
            task.concurrencyBusyRetries = cRetries;
            task.avoid = [...new Set([...(Array.isArray(task.avoid) ? task.avoid : []), accountId])];
            acc.cooldownUntil = Math.max(Number(acc.cooldownUntil || 0), now() + 10 * 60000);
            acc.note = '云端并发受限，冷却 10 分钟';
            await saveAccounts();
            if (cRetries >= 3) {
              throw Error(subRes.error || 'Dreamina 云端并发槽位持续占用（已重试 3 次）');
            }
            log('warn', `${acc.name || accountId}: ${subRes.error || '云端并发槽位占用中，换号重试'}`);
            task.status = 'queued';
            task.account = '';
            task.accountId = '';
            task.accountName = '';
            task.optNextAt = now() + 5000;
            task.stage = `账号云端并发受限，换号重试 (${cRetries}/3)…`;
            await saveTask(task);
            return;
          }
          if ((subRes.code === 'shark_blocked' || subRes.code === 'acrawler_not_ready' || subRes.code === 'network_error') && subRes.rejected !== false) {
            delete task.submittedAt;
            acc.cooldownUntil = Math.max(Number(acc.cooldownUntil || 0), now() + 2 * 60000);
            await saveAccounts();
            const retries = Number(task.submitRetryCount || 0);
            if (retries < 2) {
              task.submitRetryCount = retries + 1;
              task.status = 'queued';
              task.account = '';
              task.accountId = '';
              task.accountName = '';
              task.optNextAt = now() + 8000 * (retries + 1);
              task.stage = `临时风控/网络波动，自动重试 (${retries + 1}/2)…`;
              await saveTask(task);
              return;
            }
          }
          if (subRes.code === 'policy_violation') {
            delete task.submittedAt;
            throw Object.assign(Error(subRes.error || 'Dreamina 内容安全审核未通过'), {
              errorCategory: 'policy_violation',
              failureCode: 'content_refusal',
              pointsCharged: false,
              retryableByAi: false
            });
          }
          if (subRes.code === 'no_unlimited' || subRes.code === 'no_credits') {
            delete task.submittedAt;
            log('warn', `${acc.name || accountId}: ${subRes.error || subRes.code}`);
            acc.hasUnlimited = false;
            if (subRes.code === 'no_credits') {
              acc.totalCredits = 0;
              acc.status = 'no_quota';
              acc.note = '积分不足';
            } else {
              acc.status = Number(acc.totalCredits) > 0 ? 'credits_only' : 'no_quota';
              acc.note = Number(acc.totalCredits) > 0 ? `积分可用 (${acc.totalCredits})` : '无可用额度';
            }
            acc.error = subRes.error || '账号额度不足，自动切换下一可用账号';
            await saveAccounts();

            task.avoid = [...new Set([...(Array.isArray(task.avoid) ? task.avoid : []), accountId])];
            task.triedAccounts = [...new Set([...(Array.isArray(task.triedAccounts) ? task.triedAccounts : []), accountId])];
            task.status = 'queued';
            task.account = '';
            task.accountId = '';
            task.accountName = '';
            task.stage = subRes.code === 'no_credits' ? '账号积分不足，自动切换下一可用账号…' : '账号无无限权益，自动切换下一可用账号…';
            await saveTask(task);
            return;
          }
          if (subRes.code === 'not_logged_in' || subRes.code === 'auth_expired' || subRes.code === 'login_expired') {
            delete task.submittedAt;
            acc.loggedIn = false;
            acc.status = 'not_logged_in';
            acc.error = subRes.error || '登录已失效';
            acc.note = '未登录';
            await saveAccounts();

            task.avoid = [...new Set([...(Array.isArray(task.avoid) ? task.avoid : []), accountId])];
            task.triedAccounts = [...new Set([...(Array.isArray(task.triedAccounts) ? task.triedAccounts : []), accountId])];
            task.status = 'queued';
            task.account = '';
            task.accountId = '';
            task.accountName = '';
            task.stage = '账号登录失效，自动切换下一可用账号…';
            await saveTask(task);
            return;
          }
          if (subRes.code === 'no_quota' || subRes.code === 'credits_insufficient') {
            delete task.submittedAt;
            acc.status = 'no_quota';
            acc.totalCredits = 0;
            acc.error = subRes.error || '积分不足';
            acc.note = '无可用额度';
            await saveAccounts();

            task.avoid = [...new Set([...(Array.isArray(task.avoid) ? task.avoid : []), accountId])];
            task.triedAccounts = [...new Set([...(Array.isArray(task.triedAccounts) ? task.triedAccounts : []), accountId])];
            task.status = 'queued';
            task.account = '';
            task.accountId = '';
            task.accountName = '';
            task.stage = '账号积分不足，自动切换下一可用账号…';
            await saveTask(task);
            return;
          }
          throw Error(subRes.error || 'Dreamina 提交失败');
        }

        const subData = (subRes?.data && typeof subRes.data === 'object') ? subRes.data : (subRes || {});
        task.submitId = subData.submitId || '';
        task.historyRecordId = subData.historyRecordId || '';
        task.remoteTaskId = subData.remoteTaskId || '';
        if (!task.submitId && !task.historyRecordId && !task.remoteTaskId) {
          throw Error('Dreamina 提交成功但未返回任务 ID');
        }
        task.status = 'running';
        task.stage = '生成中…';
        task.submittedAt = task.submittedAt || now();
        await saveTask(task);

        await pollExistingTask(task, accountId, releaseGenLease);
      } catch (e) {
        if (e?.requeued || isTaskCancelled(task)) return;
        task.status = 'failed';
        task.error = String(e?.message || e).slice(0, 300);
        task.stage = '';
        if (e?.errorCategory) task.errorCategory = e.errorCategory;
        if (e?.failureCode) task.failureCode = e.failureCode;
        if (e?.pointsCharged !== undefined) task.pointsCharged = e.pointsCharged;
        if (e?.retryableByAi !== undefined) task.retryableByAi = e.retryableByAi;
        const catchDiag = e?.policyDiag || (root.BAMPolicyGuard?.diagnosePolicyBlock
          ? root.BAMPolicyGuard.diagnosePolicyBlock({
              platform: 'dreamina',
              code: e?.code || '',
              errorCategory: e?.errorCategory || '',
              failureCode: e?.failureCode || '',
              error: task.error,
              explicitPolicy: e?.policy === true || e?.errorCategory === 'policy_violation' || e?.failureCode === 'content_refusal',
              rawReason: task.error,
              hasRefImages: Boolean(task.imageId || (Array.isArray(task.imageIds) && task.imageIds.length)),
              hasAudio: Boolean(task.audioId || (Array.isArray(task.audioIds) && task.audioIds.length))
            })
          : ((e?.policy === true || e?.errorCategory === 'policy_violation')
              ? { isPolicyBlock: true, policyKind: 'prompt_safety', badgeLabel: '敏感内容审核拦截', remediationHint: '触发 Dreamina 内容安全审核拦截（未伤账号、不扣配额）。请点击「改词重投」或「去图重投」后再试。' }
              : { isPolicyBlock: false }));
        if (catchDiag?.isPolicyBlock) {
          task.policy = true;
          task.policyBlocked = true;
          task.policyKind = catchDiag.policyKind;
          task.policyBadge = catchDiag.badgeLabel;
          task.remediationHint = catchDiag.remediationHint;
          task.pointsCharged = false;
          task.retryableByAi = false;
          task.errorCategory = 'policy_violation';
          task.failureCode = 'content_refusal';
          task.stage = `失败（${catchDiag.badgeLabel}）`;
        }
        await saveTask(task);
        log(catchDiag?.isPolicyBlock ? 'warn' : 'error', `${task.productName || task.id} ${catchDiag?.isPolicyBlock ? '政策拦截（未伤账号）' : '失败'}：${task.error}`);
      } finally {
        runningTaskIds.delete(task.id);
        releaseTaskSlot(task.id);
        releaseGenLease();
        const wake = setTimeout(() => { pump().catch(() => {}); }, 0);
        wake?.unref?.();
      }
    }

    const getSharedPool = () => deps.sharedPool || deps.flowTasks?.sharedPool || root.BAMSharedPool || null;
    const bypassGlobalLaunchGate = deps.startGapMinMs === 0 && deps.startGapMaxMs === 0;
    let pumpWakeTimer = null;
    function stopPollInterval() {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    }
    function ensurePollInterval() {
      if (!connected || pollTimer) return;
      pollTimer = setInterval(() => {
        pump().catch(() => {});
      }, 5000);
      pollTimer?.unref?.();
    }
    function schedulePumpWakeup(delayMs) {
      const wait = Math.max(200, Math.min(2147483647, Number(delayMs) || 1000));
      if (pumpWakeTimer) clearTimeout(pumpWakeTimer);
      pumpWakeTimer = setTimeout(() => {
        pumpWakeTimer = null;
        ensurePollInterval();
        pump().catch(() => {});
      }, wait);
      if (pumpWakeTimer && typeof pumpWakeTimer.unref === 'function') pumpWakeTimer.unref();
    }

    function pickAccount(task) {
      const nowMs = now();
      const avoid = new Set([
        ...(Array.isArray(task?.avoid) ? task.avoid : []),
        ...(Array.isArray(task?.triedAccounts) ? task.triedAccounts : [])
      ]);
      const candidates = [];
      let recoveredAny = false;
      const sched = root.BAMGlobalScheduler;
      for (const info of discoveredAccounts) {
        const a = ensureAccountRecord(info.id, info);
        if (a.cooldownUntil && nowMs >= Number(a.cooldownUntil)) {
          a.cooldownUntil = 0;
          if (a.status === 'cooldown') a.status = 'ready';
          if (/冷却/.test(String(a.note || ''))) a.note = '';
          recoveredAny = true;
        }
        if (a.enabled === false) continue;
        if (avoid.has(a.id)) continue;
        if (a.cooldownUntil && nowMs < Number(a.cooldownUntil)) continue;
        const knownMail = a.email || root.BAMContainerCoordinator?.getKnownEmail?.(a.id) || '';
        const cap = clampConc(a.concurrency);
        const active = getAccountActiveCount(a.id);
        if (active >= cap) continue;
        const busyElsewhere = typeof sched?.isBusyElsewhere === 'function'
          ? sched.isBusyElsewhere(a.id, knownMail, 'dreamina')
          : (typeof sched?.isContainerBusy === 'function'
            ? (active > 0 ? false : sched.isContainerBusy(a.id, knownMail, { excludeSamePlatformTask: 'dreamina', maxContainerConcurrency: cap }))
            : false);
        if (busyElsewhere) continue;
        if (root.BAMContainerCoordinator?.isBusyElsewhere?.(a.id, knownMail, 'dreamina')) continue;
        const creditsOk = (a.status === 'ready' || a.status === 'credits_only') && (a.totalCredits === null || Number(a.totalCredits) > 0);
        if (!creditsOk) continue;
        candidates.push({ id: a.id, active, readyRank: a.status === 'ready' ? 0 : 1, lastUsedAt: Number(a.lastUsedAt || 0), credits: Number(a.totalCredits || 0) });
      }
      if (recoveredAny) void saveAccounts().catch(() => {});
      if (!candidates.length) return '';
      candidates.sort((x, y) => (x.readyRank - y.readyRank) || (x.active - y.active) || (x.lastUsedAt - y.lastUsedAt) || (y.credits - x.credits));
      return candidates[0].id;
    }

    async function pump() {
      await load();
      if (!isFeatureEnabled()) return;
      if (pumping) {
        pumpAgain = true;
        return;
      }
      pumping = true;
      try {
        const checkNow = now();
        const hasPendingOrActive = tasks.some(t => {
          if (isTaskCancelled(t) || TERMINAL_STATUSES.has(t.status) || t.status === 'paused' || t.status === 'crash_uncertain') return false;
          if (!runningTaskIds.has(t.id) && t.status === 'running' && (t.accountId || t.account) && (t.submitId || t.historyRecordId || t.remoteTaskId)) {
            return true;
          }
          if (t.status === 'downloading' && t.videoUrl && !downloadingTaskIds.has(t.id)) {
            return true;
          }
          if (settings.running !== false && t.status === 'queued' && !runningTaskIds.has(t.id) && (!t.optNextAt || t.optNextAt <= checkNow)) {
            return true;
          }
          return false;
        });
        if (!hasPendingOrActive) {
          const stillLive = runningTaskIds.size > 0 || downloadingTaskIds.size > 0 || tasks.some(t => ACTIVE_STATUSES.has(t.status));
          if (!stillLive) {
            stopPollInterval();
            let soonestWait = 0;
            if (settings.running !== false) {
              for (const t of tasks) {
                if (t.status === 'queued' && t.optNextAt > checkNow && (!soonestWait || t.optNextAt < soonestWait)) {
                  soonestWait = t.optNextAt;
                }
              }
              for (const a of Object.values(accounts)) {
                const cd = Number(a?.cooldownUntil || 0);
                if (cd > checkNow && (!soonestWait || cd < soonestWait)) soonestWait = cd;
              }
            }
            if (soonestWait > checkNow) schedulePumpWakeup(soonestWait - checkNow + 200);
          }
          return;
        }

        await syncAccounts();

        for (const t of tasks) {
          if (runningTaskIds.has(t.id) || isTaskCancelled(t)) continue;
          const acctId = t.accountId || t.account;
          if (t.status === 'running' && acctId && (t.submitId || t.historyRecordId || t.remoteTaskId)) {
            const accRec = accounts[acctId];
            const knownMail = accRec?.email || root.BAMContainerCoordinator?.getKnownEmail?.(acctId) || '';
            const pollLr = root.BAMGlobalScheduler?.tryAcquire?.({
              platformId: 'dreamina',
              containerId: acctId,
              emailKey: knownMail,
              taskId: t.id,
              kind: 'poll'
            });
            if (pollLr && !pollLr.ok) continue;
            let pollLeaseId = pollLr?.lease?.leaseId || '';
            let pollLeaseHb = pollLeaseId && root.BAMGlobalScheduler?.renew
              ? setInterval(() => { try { root.BAMGlobalScheduler.renew(pollLeaseId); } catch (_) {} }, 45_000)
              : null;
            pollLeaseHb?.unref?.();
            const releasePollLease = () => {
              if (pollLeaseHb) { clearInterval(pollLeaseHb); pollLeaseHb = null; }
              if (pollLeaseId) {
                const lid = pollLeaseId;
                pollLeaseId = '';
                try { root.BAMGlobalScheduler?.release?.(lid); } catch (_) {}
                getSharedPool()?.wakeAll?.();
                try { root.BAMGlobalScheduler?.requestPump?.('dreamina:pollDone'); } catch (_) {}
              }
            };
            runningTaskIds.add(t.id);
            runningTaskSlots.set(t.id, acctId);
            void (async () => {
              try {
                await pollExistingTask(t, acctId, releasePollLease);
              } catch (e) {
                if (!isTaskCancelled(t)) {
                  t.status = 'failed';
                  t.error = String(e?.message || e);
                  t.stage = '';
                  await saveTask(t);
                }
              } finally {
                runningTaskIds.delete(t.id);
                releaseTaskSlot(t.id);
                releasePollLease();
                const wake = setTimeout(() => { pump().catch(() => {}); }, 0);
                wake?.unref?.();
              }
            })();
          } else if (t.status === 'downloading' && t.videoUrl && !downloadingTaskIds.has(t.id)) {
            void deliverTaskVideo(t, t.videoUrl);
          }
        }

        if (settings.running !== false) {
          const tNow = now();
          const sp = getSharedPool();
          const queued = tasks
            .filter(t => t.status === 'queued' && !runningTaskIds.has(t.id) && (!t.optNextAt || t.optNextAt <= tNow))
            .sort((a, b) => ((a.createdAt || 0) - (b.createdAt || 0)) || ((a.seq || 0) - (b.seq || 0)));

          for (const t of queued) {
            if (settings.running === false) break;
            if (sp?.globalBusyCount && sp?.cap && sp.globalBusyCount() >= sp.cap()) break;
            const accId = pickAccount(t);
            if (!accId) {
              const hasAny = discoveredAccounts.length > 0;
              const avoidSet = new Set([
                ...(Array.isArray(t.avoid) ? t.avoid : []),
                ...(Array.isArray(t.triedAccounts) ? t.triedAccounts : [])
              ]);
              let hasUntriedHealthy = false;
              let soonestCooldown = 0;
              for (const info of discoveredAccounts) {
                const a = ensureAccountRecord(info.id, info);
                if (a.enabled === false || avoidSet.has(a.id)) continue;
                const creditsOk = (a.status === 'ready' || a.status === 'credits_only') && (a.totalCredits === null || Number(a.totalCredits) > 0);
                if (!creditsOk) continue;
                hasUntriedHealthy = true;
                const cdRem = Number(a.cooldownUntil || 0) - tNow;
                if (cdRem > 0 && (!soonestCooldown || cdRem < soonestCooldown)) soonestCooldown = cdRem;
              }
              if (hasAny && avoidSet.size > 0 && !hasUntriedHealthy) {
                t.status = 'failed';
                t.stage = '';
                t.error = '所有可用 Dreamina 账号均已尝试失败或额度不足，任务已止损';
                await saveTask(t);
                log('warn', `${t.productName || t.id}: ${t.error}`);
                continue;
              }
              if (soonestCooldown > 0) schedulePumpWakeup(soonestCooldown + 400);
              const waitStage = !hasAny
                ? '排队中（请在侧栏创建「Dreamina」分组并添加账号）'
                : '排队中（等待可用 Dreamina 账号或空闲并发槽位）';
              if (t.stage !== waitStage) {
                t.stage = waitStage;
                await saveTask(t);
              }
              continue;
            }
            if (settings.running === false) break;
            const accRec = accounts[accId];
            const knownMail = accRec?.email || root.BAMContainerCoordinator?.getKnownEmail?.(accId) || '';
            const accConc = clampConc(accRec?.concurrency);
            const lr = root.BAMGlobalScheduler?.tryAcquire?.({
              platformId: 'dreamina',
              containerId: accId,
              emailKey: knownMail,
              taskId: t.id,
              kind: 'task',
              maxContainerConcurrency: accConc,
              bypassStagger: bypassGlobalLaunchGate
            });
            if (lr && !lr.ok) {
              if (lr.reason === 'container_busy' || lr.reason === 'email_busy') continue;
              if (lr.retryAfterMs > 0) schedulePumpWakeup(lr.retryAfterMs + 80);
              break;
            }
            // Synchronous slot reservation BEFORE async runOneTask
            if (accRec) {
              accRec.lastUsedAt = Date.now();
              void saveAccounts().catch(() => {});
            }
            runningTaskSlots.set(t.id, accId);
            runningTaskIds.add(t.id);
            void runOneTask(accId, t, lr);
          }
        }
        const stillNeedsTimer = runningTaskIds.size > 0 || downloadingTaskIds.size > 0 || tasks.some(t =>
          !isTaskCancelled(t) && (ACTIVE_STATUSES.has(t.status) || (settings.running !== false && t.status === 'queued'))
        );
        if (!stillNeedsTimer) stopPollInterval();
        else ensurePollInterval();
      } finally {
        pumping = false;
        if (pumpAgain) {
          pumpAgain = false;
          void pump();
        }
      }
    }

    function normalizeTaskSpec(raw, batchMeta, idx, ts) {
      if (!isFeatureEnabled()) throw Error('Dreamina 已下架');
      const defaultModel = Meta?.DEFAULT_MODEL || 'seedance_26_flash';
      const model = Meta?.normalizeModel ? Meta.normalizeModel(raw.model || batchMeta.model || defaultModel) : (raw.model || batchMeta.model || defaultModel);
      const modelSpec = typeof Meta?.getModelSpec === 'function'
        ? Meta.getModelSpec(model)
        : (Meta?.MODELS?.[model] || Meta?.MODELS?.[defaultModel] || {});
      const unlimited = false;
      const rawAspect = raw.aspect || raw.ratio || batchMeta.aspect || '9:16';
      const aspect = Meta?.normalizeAspect ? Meta.normalizeAspect(rawAspect) : String(rawAspect || '9:16');
      const rawRes = raw.resolution || batchMeta.resolution || '720p';
      const resolution = unlimited
        ? '720p'
        : (Meta?.normalizeResolution ? Meta.normalizeResolution(rawRes, false, model) : String(rawRes || '720p'));
      const rawDur = raw.durationSec ?? raw.duration ?? batchMeta.duration;
      const durationSec = Meta?.clampDuration ? Meta.clampDuration(rawDur, 5, model) : 5;
      const opt = !!(raw.opt !== undefined ? raw.opt : batchMeta.opt);
      const copies = Meta?.clampCopies ? Meta.clampCopies(raw.copies ?? batchMeta.copies, 1) : 1;

      const rawPrompt = String(raw.prompt ?? raw.text ?? batchMeta.sharedPrompt ?? '').trim();
      const maxPromptLen = Number(modelSpec.maxPromptLength || 5000);
      if (rawPrompt.length > maxPromptLen) {
        throw Error(`提示词长度不能超过 ${maxPromptLen} 字符`);
      }

      const imageIds = (Array.isArray(raw.imageIds) && raw.imageIds.length
        ? raw.imageIds.filter(Boolean)
        : [raw.imageId, raw.image2Id, raw.image3Id, raw.image4Id].filter(Boolean)).map(String);
      const videoIds = (Array.isArray(raw.videoIds) && raw.videoIds.length
        ? raw.videoIds.filter(Boolean)
        : [raw.videoId].filter(Boolean)).map(String);
      const audioImageId = String(raw.audioImageId || raw.audioId || raw.audio?.id || '').trim();

      const maxImgs = Number(modelSpec.maxImages || 9);
      const maxVids = Number(modelSpec.maxVideos || 3);
      const maxTotalRefs = Number(modelSpec.maxTotalReferences || 10);
      if (!rawPrompt && !imageIds.length && !videoIds.length) {
        throw Error('请填写提示词或添加参考素材');
      }
      if (imageIds.length > maxImgs) throw Error(`Dreamina 最多支持 ${maxImgs} 张参考图片`);
      if (videoIds.length > maxVids) throw Error(`Dreamina 最多支持 ${maxVids} 个参考视频`);
      if (imageIds.length + videoIds.length + (audioImageId ? 1 : 0) > maxTotalRefs) {
        throw Error(`Dreamina 单条任务参考素材总数不能超过 ${maxTotalRefs} 个`);
      }

      const normalizedPrompt = Meta?.normalizePromptMentions ? Meta.normalizePromptMentions(rawPrompt, model) : rawPrompt;
      const productName = String(raw.productName || raw.name || raw.title || `任务${idx + 1}`).trim();
      const batchId = raw.batchId || batchMeta.batchId || `dm_b_${ts}`;
      const batchName = raw.batchName || batchMeta.batchName || 'Dreamina批次';
      const productId = raw.productId || `dm_p_${ts}_${idx}`;
      const segNo = Number(raw.segNo || raw.segIndex || 1);

      return {
        model,
        unlimited,
        aspect,
        resolution,
        durationSec,
        opt,
        copies,
        rawPrompt,
        normalizedPrompt,
        imageIds,
        videoIds,
        audioImageId,
        audioDuration: Number(raw.audioDuration || 0),
        imageName: raw.imageName || (imageIds.length ? `${imageIds.length}张图` : '文生视频') + (audioImageId ? '+音频' : '') + (videoIds.length ? `+${videoIds.length}视频` : ''),
        productName,
        batchId,
        batchName,
        productId,
        segNo,
        version: Number(raw.version || 1),
        deliveryMode: raw.deliveryMode || batchMeta.deliveryMode || '',
        uploadToDrive: !!(raw.uploadToDrive ?? batchMeta.uploadToDrive),
        autoSendToReview: !!(raw.autoSendToReview ?? batchMeta.autoSendToReview),
        remoteOwned: !!(raw.remoteOwned ?? batchMeta.remoteOwned),
        explicitId: raw.id && String(raw.id).startsWith('dm_') ? String(raw.id) : ''
      };
    }

    async function addTasks(msg) {
      await load();
      if (!isFeatureEnabled()) throw Error('Dreamina 已下架');
      const ts = now();
      const batchId = msg.batchId || `dm_b_${ts}`;
      const batchMeta = {
        ...(msg.settings || {}),
        batchId,
        batchName: msg.batchName || msg.settings?.batchName || 'Dreamina批次',
        model: msg.model || msg.settings?.model || Meta?.DEFAULT_MODEL || 'seedance_26_flash',
        unlimited: msg.unlimited ?? msg.settings?.unlimited,
        resolution: msg.resolution || msg.settings?.resolution || '720p',
        aspect: msg.aspect || msg.settings?.aspect || '9:16',
        duration: msg.duration ?? msg.durationSec ?? msg.settings?.duration,
        copies: msg.copies ?? msg.settings?.copies,
        opt: msg.opt ?? msg.settings?.opt,
        deliveryMode: msg.deliveryMode || '',
        uploadToDrive: !!msg.uploadToDrive,
        autoSendToReview: !!msg.autoSendToReview,
        remoteOwned: !!msg.remoteOwned
      };

      const rawItems = [];
      if (Array.isArray(msg.items) && msg.items.length) {
        for (const it of msg.items) rawItems.push(it);
      } else if (Array.isArray(msg.products) && msg.products.length) {
        msg.products.forEach((p, pi) => {
          const pid = `dm_p_${ts}_${pi}`;
          const pname = p.name || `任务${pi + 1}`;
          (p.segments || [p]).forEach((g, si) => {
            rawItems.push({
              ...g,
              productId: pid,
              productName: g.name || pname,
              segNo: si + 1,
              segIndex: si + 1
            });
          });
        });
      } else if (Array.isArray(msg.segments) && msg.segments.length) {
        msg.segments.forEach((g, si) => rawItems.push({ ...g, segNo: si + 1, segIndex: si + 1 }));
      } else if (msg.prompt !== undefined || msg.imageId || msg.imageIds || msg.videoIds || msg.audioImageId) {
        rawItems.push(msg);
      }

      for (const r of (msg.redo || [])) {
        const orig = tasks.find(x => x.id === r.of) || (DB.getDreaminaTask ? await DB.getDreaminaTask(r.of).catch(() => null) : null);
        rawItems.push({
          ...r,
          batchId: orig?.batchId || batchId,
          batchName: orig?.batchName || batchMeta.batchName,
          productId: orig?.productId || `dm_p_${ts}`,
          productName: orig?.productName || r.productName || '重做任务',
          segNo: orig?.segNo || orig?.segIndex || 1,
          segIndex: orig?.segIndex || orig?.segNo || 1,
          version: (orig?.version || 1) + 1,
          model: r.model || orig?.model || batchMeta.model,
          unlimited: r.unlimited !== undefined ? r.unlimited : (orig?.unlimited ?? batchMeta.unlimited),
          resolution: r.resolution || orig?.resolution || batchMeta.resolution,
          aspect: r.aspect || orig?.aspect || batchMeta.aspect,
          duration: r.duration ?? r.durationSec ?? orig?.durationSec ?? orig?.duration,
          opt: r.opt !== undefined ? r.opt : (orig?.opt ?? batchMeta.opt),
          copies: r.copies ?? 1,
          imageIds: (Array.isArray(r.imageIds) && r.imageIds.length) ? r.imageIds : (orig?.imageIds || []),
          videoIds: (Array.isArray(r.videoIds) && r.videoIds.length) ? r.videoIds : (orig?.videoIds || []),
          audioImageId: r.audioImageId !== undefined ? r.audioImageId : (orig?.audioImageId || ''),
          audioDuration: r.audioDuration ?? orig?.audioDuration
        });
      }

      if (!rawItems.length) throw Error('没有待提交的 Dreamina 任务');

      const created = [];
      let itemCursor = 0;
      for (let i = 0; i < rawItems.length; i++) {
        const spec = normalizeTaskSpec(rawItems[i] || {}, batchMeta, i, ts);
        for (let c = 0; c < spec.copies; c++) {
          itemCursor++;
          const copyNum = c + 1;
          const taskId = (spec.copies === 1 && spec.explicitId) ? spec.explicitId : `${uid()}_${itemCursor}`;
          const t = {
            id: taskId,
            seq: ++seqCounter,
            platform: 'dreamina',
            model: spec.model,
            unlimited: spec.unlimited,
            aspect: spec.aspect,
            resolution: spec.resolution,
            duration: spec.durationSec,
            durationSec: spec.durationSec,
            opt: spec.opt,
            copy: copyNum,
            copies: spec.copies,
            batchId: spec.batchId,
            batchName: spec.batchName,
            productId: spec.productId,
            productName: spec.productName,
            segNo: spec.segNo,
            segIndex: spec.segNo,
            version: spec.version,
            originalPrompt: spec.rawPrompt,
            optimizedPrompt: '',
            prompt: spec.normalizedPrompt,
            imageId: spec.imageIds[0] || '',
            imageIds: spec.imageIds.slice(),
            videoIds: spec.videoIds.slice(),
            audioImageId: spec.audioImageId,
            audioDuration: spec.audioDuration,
            imageName: spec.imageName,
            draft: {
              model: spec.model,
              unlimited: spec.unlimited,
              aspect: spec.aspect,
              resolution: spec.resolution,
              duration: spec.durationSec,
              opt: spec.opt
            },
            status: 'queued',
            stage: '排队中',
            error: '',
            account: '',
            accountId: '',
            accountName: '',
            submitId: '',
            historyRecordId: '',
            remoteTaskId: '',
            itemId: '',
            videoUrl: '',
            outputUrl: '',
            thumbnailUrl: '',
            file: '',
            avoid: [],
            triedAccounts: [],
            deliveryMode: spec.deliveryMode,
            uploadToDrive: spec.uploadToDrive,
            autoSendToReview: spec.autoSendToReview,
            remoteOwned: spec.remoteOwned,
            createdAt: ts + itemCursor,
            updatedAt: ts + itemCursor
          };
          created.push(t);
        }
      }

      for (const t of created) {
        cancelledTaskIds.delete(t.id);
        removedTaskIds.delete(t.id);
      }
      tasks.push(...created);
      if (DB.putDreaminaTask) {
        await Promise.all(created.map(t => DB.putDreaminaTask(t)));
      } else if (DB.putDreaminaTasks) {
        await DB.putDreaminaTasks(created);
      }
      notify();
      void pump().catch(() => {});

      const ids = created.map(t => t.id);
      return { ok: true, batchId, ids, taskIds: ids, count: ids.length, added: ids.length };
    }

    async function showAccountTab(accountId) {
      let cid = String(accountId || '').trim();
      if (cid.startsWith('dm_')) {
        const hit = tasks.find(x => x.id === cid);
        cid = hit?.accountId || hit?.account || '';
      }
      if (!cid) throw Error('该任务尚未分配或找不到 Dreamina 账号容器');
      if (typeof web?.openTab === 'function') {
        const r = await web.openTab(cid);
        return typeof r === 'object' ? (r?.tabId ?? null) : r;
      }
      const tabs = await api.tabs.query({ cookieStoreId: cid }).catch(() => []);
      const existing = tabs.find(t => /^https:\/\/([a-z0-9-]+\.)?dreamina\.capcut\.com\//i.test(t?.url || ''));
      if (existing) {
        if (api.tabs.show) await api.tabs.show([existing.id]).catch(() => {});
        await api.tabs.update(existing.id, { active: true }).catch(() => {});
        await api.windows?.update?.(existing.windowId, { focused: true }).catch(() => {});
        return existing.id;
      }
      const w = await api.windows?.getLastFocused?.({ windowTypes: ['normal'] }).catch(() => null);
      const webUrl = Meta?.WEB_URL || 'https://dreamina.capcut.com/ai-tool/home';
      const t = await api.tabs.create({
        url: webUrl,
        cookieStoreId: cid,
        active: true,
        ...(w?.id != null ? { windowId: w.id } : {})
      });
      await api.windows?.update?.(t.windowId, { focused: true }).catch(() => {});
      return t.id;
    }

    async function cleanupTaskMedia(removedList) {
      if (!DB.deleteImage || !removedList?.length) return;
      const keep = new Set();
      for (const rem of tasks) {
        if (rem?.imageId) keep.add(rem.imageId);
        if (rem?.audioImageId) keep.add(rem.audioImageId);
        if (Array.isArray(rem?.imageIds)) rem.imageIds.forEach(id => id && keep.add(id));
        if (Array.isArray(rem?.videoIds)) rem.videoIds.forEach(id => id && keep.add(id));
      }
      const cand = new Set();
      for (const t of removedList) {
        if (t?.imageId) cand.add(t.imageId);
        if (t?.audioImageId) cand.add(t.audioImageId);
        if (Array.isArray(t?.imageIds)) t.imageIds.forEach(id => id && cand.add(id));
        if (Array.isArray(t?.videoIds)) t.videoIds.forEach(id => id && cand.add(id));
      }
      await Promise.all([...cand].filter(id => !keep.has(id)).map(id => DB.deleteImage(id).catch(() => {})));
    }

    async function dispatch(msg = {}) {
      if (!isFeatureEnabled()) throw Error('Dreamina 已下架');
      await load();
      const op = msg.op;

      if (op === 'state') {
        await syncAccounts();
        return {
          tasks: tasks.map(t => ({ ...t })),
          running: settings.running !== false,
          accounts: listAccountsView(),
          stats: computeStats()
        };
      }

      if (op === 'setRunning') {
        settings.running = !!msg.running;
        await DB.set(DM_SETTINGS_KEY, settings).catch(() => {});
        if (!settings.running) {
          try { root.BAMGlobalScheduler?.notifyPause?.(); } catch (_) {}
          if (runningTaskIds.size === 0 && downloadingTaskIds.size === 0) stopPollInterval();
        } else {
          ensurePollInterval();
        }
        notify();
        if (settings.running) void pump().catch(() => {});
        return { ok: true, running: settings.running };
      }

      if (op === 'add') {
        const res = await addTasks(msg);
        ensurePollInterval();
        return res;
      }

      if (op === 'markLoggedIn') {
        await syncAccounts();
        const validSet = new Set(discoveredAccounts.map(a => a.id));
        const ids = (Array.isArray(msg.ids) && msg.ids.length ? msg.ids : (msg.id ? [msg.id] : []))
          .filter(id => validSet.has(id));
        let updated = 0;
        for (const id of ids) {
          const rec = ensureAccountRecord(id);
          rec.loggedIn = true;
          rec.everLoggedIn = true;
          rec.status = 'ready';
          rec.hasUnlimited = true;
          rec.unlimitedResolution = '720p';
          if (rec.totalCredits === 0) rec.totalCredits = null;
          rec.cooldownUntil = 0;
          rec.error = '';
          rec.note = '已手动标为已登录';
          updated++;
        }
        await saveAccounts();
        if (updated > 0) { ensurePollInterval(); void pump().catch(() => {}); }
        return { ok: true, updated, accounts: listAccountsView() };
      }

      if (op === 'resetAccount') {
        await syncAccounts();
        const validSet = new Set(discoveredAccounts.map(a => a.id));
        const ids = (Array.isArray(msg.ids) && msg.ids.length ? msg.ids : (msg.id ? [msg.id] : []))
          .filter(id => validSet.has(id));
        for (const id of ids) {
          const rec = ensureAccountRecord(id);
          rec.loggedIn = false;
          rec.status = 'unverified';
          rec.hasUnlimited = null;
          rec.unlimitedResolution = '720p';
          rec.unlimitedQuota = null;
          rec.totalCredits = null;
          rec.vipCredits = 0;
          rec.giftCredits = 0;
          rec.purchaseCredits = 0;
          rec.vipLevel = 'free';
          rec.vipExpireAt = null;
          rec.userId = '';
          rec.screenName = '';
          rec.email = '';
          rec.checkedAt = 0;
          rec.error = '';
          rec.note = '已手动重置，请重新检查登录或标为已登录';
          web?.resetAccount?.(id);
        }
        await saveAccounts();
        return { ok: true, reset: ids.length, accounts: listAccountsView() };
      }

      if (op === 'setConcurrency') {
        await syncAccounts();
        const conc = Number(msg.concurrency);
        if (!Number.isInteger(conc) || conc < 1 || conc > 5) {
          throw Error('Dreamina 账号并发数必须为 1~5 之间的整数');
        }
        const validSet = new Set(discoveredAccounts.map(a => a.id));
        const ids = (Array.isArray(msg.ids) && msg.ids.length ? msg.ids : (msg.id ? [msg.id] : []))
          .filter(id => validSet.has(id));
        if (!ids.length) throw Error('找不到目标 Dreamina 账号');
        for (const id of ids) {
          const rec = ensureAccountRecord(id);
          rec.concurrency = conc;
        }
        await saveAccounts();
        void pump().catch(() => {});
        return { ok: true, concurrency: conc, updated: ids.length, accounts: listAccountsView() };
      }

      if (op === 'checkAccount' || op === 'checkAccounts') {
        await syncAccounts();
        const validSet = new Set(discoveredAccounts.map(a => a.id));
        const ids = (Array.isArray(msg.ids) && msg.ids.length
          ? msg.ids
          : (msg.id ? [msg.id] : discoveredAccounts.map(a => a.id))).filter(id => validSet.has(id));
        let readyCount = 0;
        const results = [];
        const sched = root.BAMGlobalScheduler;
        let checkCursor = 0;
        const CHECK_CONC = Math.min(3, Math.max(1, ids.length));
        await Promise.all(Array.from({ length: CHECK_CONC }, async () => {
          while (checkCursor < ids.length) {
            const id = ids[checkCursor++];
            const rec = ensureAccountRecord(id);
            const knownMail = rec.email || root.BAMContainerCoordinator?.getKnownEmail?.(id) || '';
            const req = {
              platformId: 'dreamina',
              containerId: id,
              emailKey: knownMail,
              taskId: 'dreamina_check:' + id,
              kind: 'check'
            };
            const lr = sched
              ? (typeof sched.acquire === 'function' ? await sched.acquire(req, { timeoutMs: 60000 }) : sched.tryAcquire?.(req))
              : null;
            if (lr && !lr.ok) {
              results.push({ id, busy: true, error: '容器正在其他平台运行，跳过检测' });
              continue;
            }
            const leaseId = lr?.lease?.leaseId || '';
            const leaseHb = leaseId && root.BAMGlobalScheduler?.renew
              ? setInterval(() => { try { root.BAMGlobalScheduler.renew(leaseId); } catch (_) {} }, 45_000)
              : null;
            leaseHb?.unref?.();
            try {
              const rawRes = await web.checkAccount(id);
              const data = (rawRes?.data && typeof rawRes.data === 'object') ? rawRes.data : (rawRes || {});
              rec.checkedAt = now();
              if (!data.loggedIn) {
                rec.loggedIn = false;
                rec.status = 'not_logged_in';
                rec.hasUnlimited = false;
                rec.unlimitedQuota = null;
                rec.totalCredits = 0;
                rec.error = data.error || '未登录 Dreamina';
                rec.note = '未登录';
              } else if (data.blocked) {
                rec.loggedIn = true;
                rec.everLoggedIn = true;
                rec.status = 'blocked';
                rec.hasUnlimited = false;
                rec.email = data.email || rec.email;
                rec.screenName = data.screenName || rec.screenName;
                rec.userId = data.userId || rec.userId;
                rec.error = data.error || '账号已被封禁';
                rec.note = '已封禁';
              } else {
                rec.loggedIn = true;
                rec.everLoggedIn = true;
                rec.userId = data.userId ?? rec.userId ?? '';
                rec.screenName = data.screenName ?? rec.screenName ?? '';
                rec.email = data.email ?? rec.email ?? '';
                rec.hasUnlimited = data.hasUnlimited === true;
                rec.unlimitedResolution = data.unlimitedResolution || '720p';
                rec.unlimitedQuota = data.unlimitedQuota ?? null;
                rec.totalCredits = data.totalCredits != null ? Number(data.totalCredits) : Number(rec.totalCredits || 0);
                rec.vipCredits = Number(data.vipCredits || 0);
                rec.giftCredits = Number(data.giftCredits || 0);
                rec.purchaseCredits = Number(data.purchaseCredits || 0);
                rec.vipLevel = data.vipLevel || rec.vipLevel || 'free';
                rec.vipExpireAt = data.vipExpireAt ?? rec.vipExpireAt ?? null;
                rec.error = '';

                if (data.status && ['ready', 'credits_only', 'no_quota'].includes(data.status)) {
                  rec.status = data.status;
                } else {
                  rec.status = rec.totalCredits > 0 ? 'ready' : 'no_quota';
                }
                if (rec.status === 'ready') {
                  rec.note = `积分可用 (${rec.totalCredits})`;
                  readyCount++;
                } else if (rec.status === 'credits_only') {
                  rec.note = `仅积分可用 (${rec.totalCredits})`;
                  readyCount++;
                } else {
                  rec.note = '积分不足';
                }
              }
              results.push({ id, ...rec });
            } catch (e) {
              rec.checkedAt = now();
              rec.error = String(e?.message || e);
              rec.note = rec.error;
              results.push({ id, error: rec.error });
            } finally {
              if (leaseHb) clearInterval(leaseHb);
              if (leaseId) {
                try { root.BAMGlobalScheduler?.release?.(leaseId); } catch (_) {}
                try { root.BAMGlobalScheduler?.requestPump?.('dreamina:checkDone'); } catch (_) {}
              }
            }
          }
        }));
        await saveAccounts();
        if (readyCount > 0) void pump().catch(() => {});
        const view = listAccountsView();
        const singleAcct = op === 'checkAccount' && msg.id ? view.find(a => a.id === msg.id) : null;
        return {
          ok: true,
          ...(singleAcct ? { account: singleAcct } : {}),
          results,
          accounts: view,
          stats: computeStats()
        };
      }

      if (op === 'enableAccount' || op === 'enableAccounts') {
        await syncAccounts();
        const validSet = new Set(discoveredAccounts.map(a => a.id));
        const ids = (Array.isArray(msg.ids) && msg.ids.length ? msg.ids : (msg.id ? [msg.id] : []))
          .filter(id => validSet.has(id));
        const enabled = msg.enabled !== false;
        for (const id of ids) {
          const rec = ensureAccountRecord(id);
          rec.enabled = enabled;
        }
        await saveAccounts();
        if (enabled) void pump().catch(() => {});
        return { ok: true, accounts: listAccountsView() };
      }

      if (op === 'open') {
        const tabId = await showAccountTab(msg.id);
        return { ok: true, tabId };
      }

      if (op === 'clearDone' || op === 'clearAll') {
        if (op === 'clearAll' && !msg.force) {
          const busy = tasks.filter(t => ACTIVE_STATUSES.has(t.status));
          if (busy.length) throw Error(`有 ${busy.length} 条 Dreamina 任务正在执行，请等完成或取消后再清空`);
        }
        const targets = op === 'clearDone'
          ? tasks.filter(t => t.status === 'done' || t.status === 'completed')
          : tasks.slice();
        if (!targets.length) return { ok: true, deleted: 0 };
        const delSet = new Set(targets.map(t => t.id));
        for (const t of targets) {
          cancelledTaskIds.add(t.id);
          removedTaskIds.add(t.id);
          if (t.downloadId != null) void api?.downloads?.cancel?.(t.downloadId).catch?.(() => {});
          releaseTaskSlot(t.id);
        }
        tasks = tasks.filter(t => !delSet.has(t.id));
        if (DB.deleteDreaminaTasks) await DB.deleteDreaminaTasks([...delSet]);
        else if (DB.deleteDreaminaTask) await Promise.all([...delSet].map(id => DB.deleteDreaminaTask(id)));
        await cleanupTaskMedia(targets);
        notify();
        return { ok: true, deleted: delSet.size };
      }

      if (op === 'retryProduct' || op === 'retryBatch') {
        const pid = String(msg.productId || msg.batchId || '');
        const list = tasks.filter(t => (t.productId === pid || t.batchId === pid || t.id === pid) && ['failed', 'needs_review', 'unknown', 'crash_uncertain'].includes(t.status));
        for (const t of list) await dispatch({ op: 'retry', id: t.id, force: !!msg.force });
        return { ok: true, retried: list.length };
      }

      const task = tasks.find(t => t.id === msg.id);
      if (op === 'show') {
        const tabId = await showAccountTab(msg.account || task?.accountId || task?.account || msg.id);
        return { ok: true, tabId };
      }
      if (!task) throw Error('找不到该 Dreamina 任务');

      if (op === 'previewUrl') {
        return task.videoUrl || task.outputUrl || '';
      }

      if (op === 'pause') {
        if (task.status === 'paused') return 'paused';
        if (task.status !== 'queued') throw Error('只有排队中的 Dreamina 任务可以暂停');
        task.status = 'paused';
        task.stage = '已暂停';
        await saveTask(task);
        return 'paused';
      }

      if (op === 'unpause') {
        if (task.status !== 'paused') throw Error('这条任务没有暂停');
        task.status = 'queued';
        task.stage = '排队中';
        await saveTask(task);
        void pump().catch(() => {});
        return true;
      }

      if (op === 'cancel') {
        if (TERMINAL_STATUSES.has(task.status)) return true;
        cancelledTaskIds.add(task.id);
        if (task.downloadId != null) await api?.downloads?.cancel?.(task.downloadId).catch?.(() => {});
        const acctId = task.accountId || task.account;
        if (acctId && (task.submitId || task.remoteTaskId) && typeof web?.cancelVideo === 'function') {
          void web.cancelVideo(acctId, {
            submitId: task.submitId,
            historyRecordId: task.historyRecordId,
            remoteTaskId: task.remoteTaskId
          }).catch(() => {});
        }
        releaseTaskSlot(task.id);
        task.status = 'failed';
        task.error = '已取消';
        task.stage = '';
        await saveTask(task);
        void pump().catch(() => {});
        return true;
      }

      if (op === 'redownload') {
        const url = task.videoUrl || task.outputUrl;
        if (url) {
          cancelledTaskIds.delete(task.id);
          task.error = '';
          await deliverTaskVideo(task, url);
          return true;
        }
        return dispatch({ op: 'retry', id: task.id, force: !!msg.force });
      }

      if (op === 'dropImagesAndRetry') {
        if (ACTIVE_STATUSES.has(task.status) || runningTaskIds.has(task.id) || downloadingTaskIds.has(task.id)) {
          throw Error('任务正在执行或下载中，无法去图重投');
        }
        cancelledTaskIds.delete(task.id);
        releaseTaskSlot(task.id);
        task.imageId = '';
        task.imageIds = [];
        task.images = [];
        task.refImages = [];
        task.firstFrame = null;
        task.lastFrame = null;
        task.imageName = '';
        if (Array.isArray(task.assets)) {
          task.assets = task.assets.filter(a => a && a.kind !== 'image' && a.type !== 'image');
        }
        if (task.draft) {
          task.draft.imageIds = [];
          task.draft.images = [];
          if (Array.isArray(task.draft.assets)) {
            task.draft.assets = task.draft.assets.filter(a => a && a.kind !== 'image' && a.type !== 'image');
          }
        }
        task.policy = false;
        task.policyBlocked = false;
        task.policyKind = '';
        task.policyBadge = '';
        task.remediationHint = '';
        task.status = 'queued';
        task.error = '';
        task.stage = '去图重投排队中';
        task.account = '';
        task.accountId = '';
        task.accountName = '';
        task.submitId = '';
        task.historyRecordId = '';
        task.remoteTaskId = '';
        task.itemId = '';
        task.avoid = [];
        task.triedAccounts = [];
        task.optRetryCount = 0;
        task.submitRetryCount = 0;
        task.concurrencyBusyRetries = 0;
        delete task.submittedAt;
        delete task.cloudError;
        delete task.cloudRetryPending;
        delete task.optNextAt;
        delete task.errorCategory;
        delete task.failureCode;
        await saveTask(task);
        ensurePollInterval();
        void pump().catch(() => {});
        return { ok: true, task: { ...task } };
      }

      if (op === 'retry') {
        if (ACTIVE_STATUSES.has(task.status) && !msg.force) {
          throw Error('任务正在执行中，无法重试');
        }
        if (msg.dropImages === true) {
          return dispatch({ op: 'dropImagesAndRetry', id: task.id });
        }
        cancelledTaskIds.delete(task.id);
        if (task.videoUrl && !msg.force) {
          task.error = '';
          await deliverTaskVideo(task, task.videoUrl);
          return true;
        }
        releaseTaskSlot(task.id);
        task.policy = false;
        task.policyBlocked = false;
        task.policyKind = '';
        task.policyBadge = '';
        task.remediationHint = '';
        task.status = 'queued';
        task.error = '';
        task.stage = '排队中';
        task.account = '';
        task.accountId = '';
        task.accountName = '';
        task.submitId = '';
        task.historyRecordId = '';
        task.remoteTaskId = '';
        task.itemId = '';
        task.avoid = [];
        task.triedAccounts = [];
        task.optRetryCount = 0;
        task.submitRetryCount = 0;
        task.concurrencyBusyRetries = 0;
        delete task.submittedAt;
        delete task.cloudError;
        delete task.cloudRetryPending;
        delete task.optNextAt;
        delete task.errorCategory;
        delete task.failureCode;
        await saveTask(task);
        ensurePollInterval();
        void pump().catch(() => {});
        return true;
      }

      if (op === 'setPrompt') {
        if (ACTIVE_STATUSES.has(task.status) || runningTaskIds.has(task.id)) {
          throw Error('任务正在处理中，不能修改生成词');
        }
        const p = String(msg.prompt || '').trim();
        if (!p) throw Error('生成词不能为空');
        const normalized = Meta?.normalizePromptMentions ? Meta.normalizePromptMentions(p) : p;
        task.originalPrompt = p;
        task.optimizedPrompt = '';
        task.prompt = normalized;
        if (typeof msg.opt === 'boolean') task.opt = msg.opt;
        if (task.draft) {
          task.draft.prompt = normalized;
          if (typeof msg.opt === 'boolean') task.draft.opt = msg.opt;
        }
        task.optRetryCount = 0;
        delete task.optNextAt;
        delete task.errorCategory;
        if (msg.retry) {
          cancelledTaskIds.delete(task.id);
          task.policy = false;
          task.policyBlocked = false;
          task.policyKind = '';
          task.policyBadge = '';
          task.remediationHint = '';
          task.status = 'queued';
          task.error = '';
          task.stage = '排队中';
          task.account = '';
          task.accountId = '';
          task.accountName = '';
          task.submitId = '';
          task.historyRecordId = '';
          task.remoteTaskId = '';
          task.itemId = '';
          task.avoid = [];
          task.triedAccounts = [];
        }
        await saveTask(task);
        if (msg.retry) void pump().catch(() => {});
        return true;
      }

      if (op === 'updateTask') {
        if (ACTIVE_STATUSES.has(task.status) || runningTaskIds.has(task.id) || downloadingTaskIds.has(task.id)) {
          throw Error('任务正在执行或下载中，无法编辑');
        }
        if (task.status === 'done' || task.status === 'completed') {
          throw Error('已完成任务不能直接编辑，请使用「重做」');
        }
        if (msg.dropImages === true) {
          task.imageId = '';
          task.imageIds = [];
          task.images = [];
          task.refImages = [];
          task.firstFrame = null;
          task.lastFrame = null;
          task.imageName = '';
          if (Array.isArray(task.assets)) {
            task.assets = task.assets.filter(a => a && a.kind !== 'image' && a.type !== 'image');
          }
          if (task.draft) {
            task.draft.imageIds = [];
            task.draft.images = [];
            if (Array.isArray(task.draft.assets)) {
              task.draft.assets = task.draft.assets.filter(a => a && a.kind !== 'image' && a.type !== 'image');
            }
          }
        }
        const model = task.model || Meta?.DEFAULT_MODEL || 'seedance_26_flash';
        const modelSpec = typeof Meta?.getModelSpec === 'function'
          ? Meta.getModelSpec(model)
          : (Meta?.MODELS?.[model] || {});
        const maxPromptLen = Number(modelSpec.maxPromptLength || 5000);
        const hasRefs = (Array.isArray(task.imageIds) && task.imageIds.length > 0)
          || (Array.isArray(task.videoIds) && task.videoIds.length > 0);
        let nextRawPrompt = null;
        let nextNormalizedPrompt = null;
        if (msg.prompt !== undefined) {
          const p = String(msg.prompt ?? '').trim();
          if (!p && (!hasRefs || String(task.originalPrompt || task.prompt || '').trim())) {
            throw Error('提示词不能为空');
          }
          if (p.length > maxPromptLen) {
            throw Error(`提示词长度不能超过 ${maxPromptLen} 字符（当前 ${p.length} 字符）`);
          }
          nextRawPrompt = p;
          nextNormalizedPrompt = Meta?.normalizePromptMentions ? Meta.normalizePromptMentions(p, model) : p;
        }
        let nextDuration = null;
        const rawDur = msg.durationSec !== undefined ? msg.durationSec : msg.duration;
        if (rawDur !== undefined && rawDur !== null && String(rawDur).trim() !== '') {
          if (typeof Meta?.parseDurationStrict === 'function') {
            nextDuration = Meta.parseDurationStrict(rawDur, model);
          } else {
            const mDur = /^\s*(\d+)\s*(?:秒|s|sec|seconds?)?\s*$/i.exec(String(rawDur));
            const minD = Number(modelSpec.minDuration || 4);
            const maxD = Number(modelSpec.maxDuration || 30);
            const n = mDur ? Number(mDur[1]) : NaN;
            if (!Number.isInteger(n) || n < minD || n > maxD) {
              throw Error(`Dreamina 视频时长必须在 ${minD}~${maxD} 秒之间（整数）`);
            }
            nextDuration = n;
          }
        }
        let nextAspect = '';
        if (msg.aspect !== undefined && msg.aspect !== null && String(msg.aspect).trim() !== '') {
          if (typeof Meta?.normalizeAspect === 'function') {
            nextAspect = Meta.normalizeAspect(msg.aspect);
          } else {
            const allowedAspects = ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9'];
            const s = String(msg.aspect).trim().replace(/：/g, ':');
            if (!allowedAspects.includes(s)) throw Error(`不支持的 Dreamina 画面比例：${msg.aspect}`);
            nextAspect = s;
          }
        }
        if (nextRawPrompt !== null) {
          task.originalPrompt = nextRawPrompt;
          task.optimizedPrompt = '';
          task.prompt = nextNormalizedPrompt;
          if (task.draft) task.draft.prompt = nextNormalizedPrompt;
          task.optRetryCount = 0;
          delete task.optNextAt;
        }
        if (nextDuration !== null) {
          task.duration = nextDuration;
          task.durationSec = nextDuration;
          if (task.draft) task.draft.duration = nextDuration;
        }
        if (nextAspect) {
          task.aspect = nextAspect;
          if (task.draft) task.draft.aspect = nextAspect;
        }
        const requeueable = ['failed', 'error', 'stopped', 'canceled', 'cancelled', 'paused', 'needs_review', 'unknown', 'crash_uncertain'].includes(task.status);
        if ((msg.requeue === true || msg.dropImages === true) && (requeueable || task.status === 'queued')) {
          cancelledTaskIds.delete(task.id);
          task.policy = false;
          task.policyBlocked = false;
          task.policyKind = '';
          task.policyBadge = '';
          task.remediationHint = '';
          if (requeueable) {
            releaseTaskSlot(task.id);
            task.status = 'queued';
            task.stage = msg.dropImages === true ? '去图重投排队中' : '排队中';
            task.account = '';
            task.accountId = '';
            task.accountName = '';
            task.submitId = '';
            task.historyRecordId = '';
            task.remoteTaskId = '';
            task.itemId = '';
            task.avoid = [];
            task.triedAccounts = [];
            task.optRetryCount = 0;
            task.submitRetryCount = 0;
            task.concurrencyBusyRetries = 0;
            delete task.submittedAt;
            delete task.cloudError;
            delete task.cloudRetryPending;
            delete task.optNextAt;
            delete task.errorCategory;
            delete task.failureCode;
          }
          task.error = '';
        }
        await saveTask(task);
        if (msg.requeue === true) { ensurePollInterval(); void pump().catch(() => {}); }
        return { ok: true, task: { ...task } };
      }

      if (op === 'remove') {
        if (ACTIVE_STATUSES.has(task.status) || runningTaskIds.has(task.id)) {
          throw Error('任务正在处理，不能删除');
        }
        removedTaskIds.add(task.id);
        cancelledTaskIds.delete(task.id);
        releaseTaskSlot(task.id);
        tasks = tasks.filter(t => t.id !== task.id);
        await DB.deleteDreaminaTask?.(task.id);
        await cleanupTaskMedia([task]);
        notify();
        return true;
      }

      if (op === 'redo') {
        const assets = [];
        for (let i = 0; i < (task.imageIds || []).length; i++) {
          const r = await DB.getImage(task.imageIds[i]).catch(() => null);
          if (r?.blob) assets.push({ slot: i, imageId: task.imageIds[i], name: r.name, type: r.type || r.blob.type, blob: r.blob });
        }
        let audio = null;
        if (task.audioImageId) {
          const ar = await DB.getImage(task.audioImageId).catch(() => null);
          if (ar?.blob) audio = { imageId: task.audioImageId, name: ar.name, type: ar.type || ar.blob.type, duration: task.audioDuration || 0, blob: ar.blob };
        }
        return {
          platform: 'dreamina',
          model: task.model || Meta?.DEFAULT_MODEL || 'seedance_26_flash',
          unlimited: task.unlimited !== false,
          resolution: task.resolution || '720p',
          aspect: task.aspect || '9:16',
          durationSec: task.durationSec || task.duration || 5,
          opt: !!task.opt,
          prompt: task.originalPrompt || task.prompt,
          batchName: task.batchName,
          productName: task.productName,
          assets,
          audio
        };
      }

      throw Error('未知的 Dreamina 操作：' + op);
    }

    let prefsSyncTimer = null;
    const onPrefsStorageChanged = (changes, area) => {
      if ((!area || area === 'local') && changes && changes.bam_rebuild_prefs) {
        if (prefsSyncTimer) clearTimeout(prefsSyncTimer);
        prefsSyncTimer = setTimeout(() => {
          prefsSyncTimer = null;
          load().then(() => syncAccounts()).then(() => notify()).catch(() => {});
        }, 120);
        prefsSyncTimer?.unref?.();
      }
    };

    root.BAMDreaminaActiveCount = activeCount;
    const registerCoordinator = () => {
      root.BAMContainerCoordinator?.registerProvider?.('dreamina', () => ({
        busyIds: getBusyAccountIds(),
        emailsById: Object.fromEntries(
          Object.entries(accounts)
            .filter(([, a]) => a && a.email)
            .map(([id, a]) => [id, a.email])
        )
      }));
    };
    registerCoordinator();

    function connect() {
      connected = true;
      registerCoordinator();
      const sp = getSharedPool();
      if (wakeUnsub) { try { wakeUnsub(); } catch (_) {} wakeUnsub = null; }
      const wakeFn = () => { ensurePollInterval(); pump().catch(() => {}); };
      if (typeof root.BAMGlobalScheduler?.registerWake === 'function') {
        wakeUnsub = root.BAMGlobalScheduler.registerWake('dreamina', wakeFn) || null;
      } else {
        sp?.registerWake?.(wakeFn);
      }
      try {
        if (api?.storage?.onChanged?.addListener) {
          api.storage.onChanged.removeListener?.(onPrefsStorageChanged);
          api.storage.onChanged.addListener(onPrefsStorageChanged);
        }
      } catch (_) {}
      void pump().catch(() => {});
    }

    function disconnect() {
      connected = false;
      stopPollInterval();
      if (pumpWakeTimer) {
        clearTimeout(pumpWakeTimer);
        pumpWakeTimer = null;
      }
      if (prefsSyncTimer) {
        clearTimeout(prefsSyncTimer);
        prefsSyncTimer = null;
      }
      if (wakeUnsub) {
        try { wakeUnsub(); } catch (_) {}
        wakeUnsub = null;
      }
      try { api?.storage?.onChanged?.removeListener?.(onPrefsStorageChanged); } catch (_) {}
      root.BAMContainerCoordinator?.unregisterProvider?.('dreamina');
      runningTaskSlots.clear();
      runningTaskIds.clear();
      downloadingTaskIds.clear();
    }

    return {
      ready: () => load(),
      dispatch,
      connect,
      disconnect,
      activeCount
    };
  }

  root.BAMDreaminaTasks = {
    createDreaminaTasks,
    parseWavDuration,
    parseMp3Duration,
    CONCURRENCY_OPTIONS
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
