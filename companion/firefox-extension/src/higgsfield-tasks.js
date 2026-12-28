/* Higgsfield (https://higgsfield.ai) Happy Wan Account Pool & Task Scheduler.
 * - Zero auto-login: discovers Firefox containers in the "Higgsfield" sidebar group.
 * - Strict 1-account-1-task lock + free-gens/v2 counter check (never wallet.credits_balance).
 * - Automatically marks account "exhausted" immediately upon completing 1 generation.
 * - Enforces Happy Wan limits: <= 10 images (<=30MiB, 240~8000px, 1:8~8:1),
 *   <= 1 audio (MP3/WAV, 2~45s, <=15MiB), duration 2~45s, 720p/480p only. */
(root => {
  'use strict';

  const HF_ACCOUNTS_KEY = 'higgsfieldAccounts';
  const HF_SETTINGS_KEY = 'higgsfieldSettings';
  const ACTIVE_STATUSES = new Set(['preparing', 'submitting', 'running', 'downloading']);
  const TERMINAL_STATUSES = new Set(['done', 'completed', 'failed']);
  const BG_AUTO_RELOGIN_CAP = 1;
  const ACCOUNT_COOLDOWN_MS = 2 * 60 * 1000;
  const MIN_VALID_VIDEO_BYTES = 1024;
  const CLOUD_RETRY_BASE_MS = 15 * 1000;
  const CLOUD_RETRY_MAX_TRIES = 5;

  function hasValidImageHeader(u8) {
    if (!u8 || u8.length < 12) return false;
    // PNG
    if (u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47) return true;
    // JPEG
    if (u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) return true;
    // WebP
    if (u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46
      && u8[8] === 0x57 && u8[9] === 0x45 && u8[10] === 0x42 && u8[11] === 0x50) return true;
    // GIF
    if (u8[0] === 0x47 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x38) return true;
    return false;
  }

  function assertValidImageBytes(bytes, label = '图片') {
    if (!bytes || bytes.length === 0) {
      throw Error(`${label}为空 (0 B)`);
    }
    if (!hasValidImageHeader(bytes)) {
      throw Error(`${label}文件头无效或已损坏`);
    }
  }

  const uid = () => 'hf_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const cleanName = s => String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\.+$/, '').trim().slice(0, 60) || 'higgsfield';
  const sleep = ms => new Promise(r => {
    const t = setTimeout(r, Math.max(0, ms));
    t?.unref?.();
  });

  function isFeatureEnabled() {
    return root.BAM_FEATURES?.higgsfield !== false;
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
    // PNG
    if (u8.length >= 24 && u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47) {
      const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
      return { width: dv.getUint32(16, false), height: dv.getUint32(20, false), mime: 'image/png' };
    }
    // GIF
    if (u8.length >= 10 && u8[0] === 0x47 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x38) {
      const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
      return { width: dv.getUint16(6, true), height: dv.getUint16(8, true), mime: 'image/gif' };
    }
    // WebP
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
    // JPEG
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
        // Check Xing / Info VBR header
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
      // Explicitly reject other container signatures (OGG, FLAC, MP4/M4A, WEBM)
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

  function encodePcm16Wav(audioBuffer) {
    const ch = Math.min(2, audioBuffer.numberOfChannels || 1);
    const sr = audioBuffer.sampleRate || 44100;
    const len = audioBuffer.length || 0;
    const dataBytes = len * ch * 2;
    const out = new Uint8Array(44 + dataBytes);
    const dv = new DataView(out.buffer);
    out.set([82, 73, 70, 70], 0); dv.setUint32(4, 36 + dataBytes, true);
    out.set([87, 65, 86, 69, 102, 109, 116, 32], 8);
    dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true);
    dv.setUint16(22, ch, true);
    dv.setUint32(24, sr, true);
    dv.setUint32(28, sr * ch * 2, true);
    dv.setUint16(32, ch * 2, true);
    dv.setUint16(34, 16, true);
    out.set([100, 97, 116, 97], 36);
    dv.setUint32(40, dataBytes, true);
    const channels = [];
    for (let c = 0; c < ch; c++) channels.push(audioBuffer.getChannelData(c));
    let p = 44;
    for (let i = 0; i < len; i++) {
      for (let c = 0; c < ch; c++) {
        const s = Math.max(-1, Math.min(1, channels[c][i] || 0));
        dv.setInt16(p, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        p += 2;
      }
    }
    return out;
  }

  async function transcodeToWavWithBrowser(bytes) {
    const AudioCtx = root.AudioContext || root.webkitAudioContext;
    if (typeof AudioCtx !== 'function') return null;
    const ctx = new AudioCtx();
    try {
      const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const decoded = await ctx.decodeAudioData(ab);
      const wavBytes = encodePcm16Wav(decoded);
      return {
        bytes: wavBytes,
        durationSec: +(decoded.duration || 0).toFixed(3),
        ext: 'wav',
        mime: 'audio/wav'
      };
    } catch (_) {
      return null;
    } finally {
      try { await ctx.close?.(); } catch (_) {}
    }
  }

  function extractJobStatus(batchRes, jobId) {
    if (!batchRes) return null;
    if (Array.isArray(batchRes)) {
      return batchRes.find(j => j && j.id === jobId) || batchRes[0] || null;
    }
    if (Array.isArray(batchRes.jobs)) {
      return batchRes.jobs.find(j => j && j.id === jobId) || batchRes.jobs[0] || null;
    }
    if (Array.isArray(batchRes.items)) {
      return batchRes.items.find(j => j && j.id === jobId) || batchRes.items[0] || null;
    }
    const map = batchRes.statuses || batchRes;
    if (map && typeof map === 'object' && map[jobId] !== undefined) {
      const v = map[jobId];
      return typeof v === 'string' ? { id: jobId, status: v } : { id: jobId, ...v };
    }
    if (batchRes.status) return batchRes;
    return null;
  }

  function createHiggsfieldTasks(api, deps = {}) {
    const DB = deps.db || root.BAMFlowDB;
    const Meta = deps.meta || root.BAMHiggsfieldMeta;
    const web = deps.web || (root.BAMHiggsfieldWeb ? root.BAMHiggsfieldWeb.createHiggsfieldWeb(api, deps) : null);
    const cloudDeliver = deps.cloudDeliver || null;
    const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
    const POLL_INTERVAL_MS = Number.isFinite(Number(deps.pollIntervalMs)) ? Number(deps.pollIntervalMs) : 3000;
    const OPT_BACKOFF_BASE_MS = Number.isFinite(Number(deps.optBackoffMs)) ? Number(deps.optBackoffMs) : 25000;
    const log = (lvl, msg, extra) => { try { deps.log?.(lvl, '[Higgsfield] ' + msg, extra); } catch (_) {} };

    let accounts = {}; // cookieStoreId -> account state record
    let discoveredAccounts = []; // [{ id, name, color, icon }]
    let settings = { running: true };
    let tasks = [];
    let loaded = false;
    let loadPromise = null;
    let pumping = false;
    let pumpAgain = false;
    let pollTimer = null;
    let cooldownTimer = null;
    let cloudRetryTimer = null;
    const bgAutoReloginCap = BG_AUTO_RELOGIN_CAP;

    const busyAccounts = new Set();
    const runningTaskIds = new Set();
    const downloadingTaskIds = new Set();
    const cancelledTaskIds = new Set();
    const removedTaskIds = new Set();
    const cloudRetryMap = new Map(); // taskId -> { tries, nextAt }

    function notify(scope = 'all') {
      try {
        api?.runtime?.sendMessage?.({ event: 'bam.state.dirty', scope, platform: 'higgsfield' }).catch?.(() => {});
      } catch (_) {}
    }

    function sanitizeAccountForStorage(a) {
      if (!a || typeof a !== 'object') return a;
      const copy = { ...a };
      delete copy.busy;
      if (copy.status === 'busy') {
        copy.status = copy.exhausted ? 'exhausted' : (copy.loggedIn ? 'ready' : 'unverified');
      }
      return copy;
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
          everLoggedIn: false,
          status: 'unverified',
          email: '',
          userId: '',
          workspaceId: '',
          freeRemaining: null,
          freeMode: '',
          walletCredits: 0,
          completedOnce: false,
          quotas: {},
          exhausted: false,
          exhaustedAt: 0,
          cooldownUntil: 0,
          lastUsedAt: 0,
          checkedAt: 0,
          note: '',
          error: ''
        };
      } else {
        if (metaInfo.name) accounts[id].name = metaInfo.name;
        if (metaInfo.color !== undefined) accounts[id].color = metaInfo.color;
        if (metaInfo.icon !== undefined) accounts[id].icon = metaInfo.icon;
        if (accounts[id].status === 'busy' && !busyAccounts.has(id)) {
          accounts[id].status = accounts[id].exhausted ? 'exhausted' : (accounts[id].loggedIn ? 'ready' : 'unverified');
        }
        if (typeof accounts[id].everLoggedIn !== 'boolean') {
          accounts[id].everLoggedIn = Boolean(accounts[id].loggedIn || accounts[id].status === 'ready' || accounts[id].status === 'exhausted' || accounts[id].email);
        }
        if (accounts[id].cooldownUntil === undefined) accounts[id].cooldownUntil = 0;
        if (accounts[id].lastUsedAt === undefined) accounts[id].lastUsedAt = 0;
      }
      return accounts[id];
    }

    function expireCooldownIfDue(a, tNow) {
      if (a && a.status === 'cooldown' && (!a.cooldownUntil || Number(a.cooldownUntil) <= tNow)) {
        a.status = (a.exhausted || a.completedOnce) ? 'exhausted' : (a.loggedIn ? 'ready' : 'unverified');
        a.cooldownUntil = 0;
        return true;
      }
      return false;
    }

    function sweepExpiredCooldowns() {
      const tNow = now();
      let recovered = false;
      for (const a of Object.values(accounts)) {
        if (expireCooldownIfDue(a, tNow)) recovered = true;
      }
      if (recovered) {
        void saveAccounts().catch(() => {});
      }
      return recovered;
    }

    function getEarliestWakeAt() {
      const tNow = now();
      let earliest = 0;
      for (const info of discoveredAccounts) {
        const a = accounts[info.id];
        if (!a || a.enabled === false) continue;
        const cd = Number(a.cooldownUntil || 0);
        if (cd > tNow && (!earliest || cd < earliest)) earliest = cd;
      }
      for (const t of tasks) {
        if (t && t.status === 'queued' && Number(t.optNextAt || 0) > tNow) {
          const nt = Number(t.optNextAt);
          if (!earliest || nt < earliest) earliest = nt;
        }
      }
      return earliest;
    }

    function syncIdleTimers() {
      // Idle Zero-Timer Sleep: never keep any setInterval running when idle
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      const hasQueued = tasks.some(t => t && t.status === 'queued' && !runningTaskIds.has(t.id));
      if (!hasQueued || settings.running === false) {
        if (cooldownTimer) {
          clearTimeout(cooldownTimer);
          cooldownTimer = null;
        }
        return;
      }
      const earliest = getEarliestWakeAt();
      const tNow = now();
      if (earliest > tNow) {
        const delay = Math.max(50, Math.min(earliest - tNow + 20, 24 * 3600 * 1000));
        if (cooldownTimer) clearTimeout(cooldownTimer);
        cooldownTimer = setTimeout(() => {
          cooldownTimer = null;
          if (settings.running === false) return;
          sweepExpiredCooldowns();
          void pump().catch(() => {});
        }, delay);
        cooldownTimer?.unref?.();
      } else if (cooldownTimer) {
        clearTimeout(cooldownTimer);
        cooldownTimer = null;
      }
    }

    async function saveAccounts() {
      const clean = {};
      for (const [id, rec] of Object.entries(accounts)) {
        if (id && rec) clean[id] = sanitizeAccountForStorage(rec);
      }
      await DB.set(HF_ACCOUNTS_KEY, clean);
      notify();
    }

    async function saveTask(t) {
      if (removedTaskIds.has(t.id)) return;
      if (cancelledTaskIds.has(t.id) && !(t.status === 'failed' && t.error === '已取消')) return;
      t.updatedAt = now();
      if (DB.putHiggsfieldTask) await DB.putHiggsfieldTask(t);
      notify();
    }

    async function discover() {
      const ids = await api?.contextualIdentities?.query?.({}).catch(() => []) || [];
      if (!api?.storage?.local) {
        return {
          accounts: ids.map(i => ({ id: i.cookieStoreId, name: i.name, color: i.color || '', icon: i.icon || '' })),
          containerSet: new Set(ids.map(i => i.cookieStoreId))
        };
      }
      const stored = await api.storage.local.get('bam_rebuild_prefs').catch(() => ({}));
      const prefs = stored?.bam_rebuild_prefs || {};
      const groupName = (Meta?.GROUP_NAME || 'Higgsfield').toLowerCase();
      const groups = new Set(
        (prefs.groups || [])
          .filter(g => String(g?.name || '').trim().toLowerCase() === groupName)
          .map(g => g.id)
      );
      const list = ids
        .filter(i => prefs.accounts?.[i.cookieStoreId]?.recycled !== true && groups.has(prefs.accounts?.[i.cookieStoreId]?.groupId))
        .sort((a, b) => (prefs.accounts?.[a.cookieStoreId]?.order || 0) - (prefs.accounts?.[b.cookieStoreId]?.order || 0))
        .map(i => ({
          id: i.cookieStoreId,
          name: prefs.accounts?.[i.cookieStoreId]?.label || i.name,
          color: i.color || '',
          icon: i.icon || ''
        }));
      return { accounts: list, containerSet: new Set(ids.map(i => i.cookieStoreId)) };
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
      for (const id of Object.keys(accounts)) {
        if (!containerSet.has(id)) {
          delete accounts[id];
          dirty = true;
        }
      }
      if (dirty) await saveAccounts().catch(() => {});
      return list;
    }

    function listAccountsView() {
      sweepExpiredCooldowns();
      return discoveredAccounts.map(info => {
        const a = ensureAccountRecord(info.id, info);
        return {
          ...a,
          busy: busyAccounts.has(a.id)
        };
      });
    }

    function computeStats() {
      const list = listAccountsView();
      let ready = 0;
      let exhausted = 0;
      let notLoggedIn = 0;
      let unverified = 0;
      let blocked = 0;
      let busy = 0;
      let disabled = 0;
      let freeRemainingTotal = 0;
      for (const a of list) {
        if (a.busy) busy++;
        if (a.enabled === false) { disabled++; continue; }
        if (a.status === 'blocked') blocked++;
        else if (a.status === 'not_logged_in') notLoggedIn++;
        else if (a.exhausted || a.status === 'exhausted') exhausted++;
        else if (a.status === 'ready') {
          ready++;
          freeRemainingTotal += Number(a.freeRemaining) || 0;
        } else {
          unverified++;
        }
      }
      return {
        total: list.length,
        ready,
        exhausted,
        notLoggedIn,
        unverified,
        blocked,
        busy,
        disabled,
        freeRemainingTotal
      };
    }

    async function load() {
      if (loaded) return;
      if (loadPromise) return loadPromise;
      loadPromise = (async () => {
        const [savedTasks, savedAcc, savedSet] = await Promise.all([
          DB.allHiggsfieldTasks ? DB.allHiggsfieldTasks().catch(() => []) : Promise.resolve([]),
          DB.get(HF_ACCOUNTS_KEY).catch(() => null),
          DB.get(HF_SETTINGS_KEY).catch(() => null)
        ]);
        let sanitizedLegacyBusy = false;
        if (savedAcc && typeof savedAcc === 'object') {
          accounts = {};
          for (const [id, rec] of Object.entries(savedAcc)) {
            if (id && rec) {
              if (rec.status === 'busy' || rec.busy === true) sanitizedLegacyBusy = true;
              accounts[id] = sanitizeAccountForStorage(rec);
            }
          }
        }
        if (savedSet && typeof savedSet === 'object') settings = { ...settings, ...savedSet };
        tasks = Array.isArray(savedTasks) ? savedTasks : [];
        await syncAccounts();
        if (sanitizedLegacyBusy) await saveAccounts().catch(() => {});

        // 3-Phase WAL Crash Recovery
        const modified = [];
        for (const t of tasks) {
          if (!t || !ACTIVE_STATUSES.has(t.status)) continue;
          const mediaUrl = String(t.mediaUrl || t.outputUrl || t.videoUrl || '').trim();
          const remoteId = String(t.remoteId || t.jobId || t.taskId || '').trim();
          const submittedAt = Number(t.submittedAt || 0);
          if (mediaUrl) {
            t.videoUrl = mediaUrl;
            t.outputUrl = mediaUrl;
            t.status = 'downloading';
            t.stage = '重启后继续交付';
            t.error = '';
            modified.push(t);
          } else if (remoteId && t.accountId) {
            t.jobId = remoteId;
            t.remoteId = remoteId;
            t.status = 'running';
            t.stage = '重启后继续轮询';
            t.error = '';
            modified.push(t);
          } else if (submittedAt > 0) {
            t.status = 'crash_uncertain';
            t.stage = '中断待确认';
            t.error = '上次提交期间意外中断，未收到远端任务 ID，为防重复扣费请确认后手动重试';
            modified.push(t);
          } else {
            t.status = 'queued';
            t.stage = '重启后自动重新排队';
            t.accountId = '';
            t.error = '';
            modified.push(t);
          }
        }
        if (modified.length && DB.putHiggsfieldTasks) {
          await DB.putHiggsfieldTasks(modified).catch(() => {});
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
      return Math.max(n, runningTaskIds.size, busyAccounts.size);
    }

    const isTaskCancelled = t => !!(t && (removedTaskIds.has(t.id) || cancelledTaskIds.has(t.id) || (t.status === 'failed' && t.error === '已取消')));

    function buildDownloadFilename(t) {
      const batchDir = cleanName(t.batchName || 'Higgsfield');
      const prodStem = cleanName(t.productName || t.id);
      const segIdx = String(t.segIndex || 1).padStart(2, '0');
      const ver = Number(t.version || 1) > 1 ? `_v${t.version}` : '';
      return `${batchDir}/${prodStem}_s${segIdx}${ver}_${t.id.slice(-6)}.mp4`;
    }

    async function downloadLocally(t, url, opts = {}) {
      if (!api?.downloads?.download) {
        throw Error('浏览器下载接口不可用');
      }
      const filename = buildDownloadFilename(t);
      const dlId = await api.downloads.download({
        url,
        filename,
        conflictAction: 'uniquify',
        saveAs: false
      });
      t.downloadId = dlId;
      await saveTask(t);
      if (typeof api.downloads.search !== 'function') {
        t.file = filename;
        t.filePath = t.file;
        if (!opts.deferFinalize) {
          t.status = 'done';
          t.stage = '';
          t.doneAt = t.doneAt > 0 ? t.doneAt : now();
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
          if (typeof d.fileSize === 'number' && d.fileSize >= 0 && d.fileSize < MIN_VALID_VIDEO_BYTES) {
            throw Error(`视频下载文件为空或损坏 (${d.fileSize} B < ${MIN_VALID_VIDEO_BYTES} B)`);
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
          throw Error('视频下载中断' + (d.error ? '：' + d.error : ''));
        }
        await sleep(Math.min(1000, Math.max(10, POLL_INTERVAL_MS)));
      }
      throw Error('视频下载超时');
    }

    async function invokeCloudDeliver(cloudTask, rawUrl, extraOpts = {}) {
      if (!cloudDeliver) return null;
      if (typeof cloudDeliver === 'function') {
        return await cloudDeliver(cloudTask, rawUrl, extraOpts);
      }
      if (typeof cloudDeliver.deliver === 'function') {
        return await cloudDeliver.deliver({
          platform: 'higgsfield',
          task: cloudTask,
          url: rawUrl,
          videoUrl: rawUrl,
          deliveryMode: cloudTask.deliveryMode,
          filename: extraOpts.filename || cloudTask.filename || '',
          localPath: extraOpts.localPath || cloudTask.file || '',
          skipLocal: Boolean(extraOpts.skipLocal)
        });
      }
      return null;
    }

    function scheduleCloudRetryWake() {
      if (cloudRetryTimer) {
        clearTimeout(cloudRetryTimer);
        cloudRetryTimer = null;
      }
      if (!cloudRetryMap.size) return;
      const tNow = now();
      let earliest = 0;
      for (const entry of cloudRetryMap.values()) {
        if (entry && (!earliest || entry.nextAt < earliest)) earliest = entry.nextAt;
      }
      const delay = Math.max(100, (earliest || tNow) - tNow);
      cloudRetryTimer = setTimeout(() => {
        cloudRetryTimer = null;
        void pumpCloudRetries().catch(() => {});
      }, delay);
      cloudRetryTimer?.unref?.();
    }

    function enqueueCloudRetry(taskId) {
      if (!taskId || !cloudDeliver) return;
      const prev = cloudRetryMap.get(taskId);
      const tries = (prev ? prev.tries : 0) + 1;
      if (tries > CLOUD_RETRY_MAX_TRIES) {
        cloudRetryMap.delete(taskId);
        return;
      }
      cloudRetryMap.set(taskId, { tries, nextAt: now() + CLOUD_RETRY_BASE_MS * tries });
      scheduleCloudRetryWake();
    }

    async function pumpCloudRetries() {
      if (!cloudRetryMap.size || !cloudDeliver) return;
      const tNow = now();
      for (const [taskId, info] of Array.from(cloudRetryMap.entries())) {
        if (!info || info.nextAt > tNow) continue;
        const t = tasks.find(x => x.id === taskId);
        if (!t || !t.cloudPending || isTaskCancelled(t)) {
          cloudRetryMap.delete(taskId);
          continue;
        }
        const rawUrl = String(t.videoUrl || t.outputUrl || '').trim();
        const filename = t.filename || buildDownloadFilename(t);
        try {
          const cr = await invokeCloudDeliver(
            { ...t, deliveryMode: t.deliveryMode || 'both', filename, file: t.file || filename },
            rawUrl,
            { skipLocal: false, filename, localPath: t.file || '' }
          );
          const cloudVideoUrl = String(cr?.cloudVideoUrl || cr?.url || '');
          const driveViewUrl = String(cr?.driveViewUrl || cr?.driveUrl || '');
          if (cr && (cr.handled || cloudVideoUrl || driveViewUrl) && !cr.error) {
            if (cloudVideoUrl) t.cloudVideoUrl = cloudVideoUrl;
            if (driveViewUrl) { t.driveViewUrl = driveViewUrl; t.driveUrl = driveViewUrl; }
            if (cr.driveDownloadUrl) t.driveDownloadUrl = cr.driveDownloadUrl;
            t.cloudPending = false;
            t.cloudError = '';
            cloudRetryMap.delete(taskId);
            await saveTask(t);
          } else {
            enqueueCloudRetry(taskId);
          }
        } catch (err) {
          t.cloudError = String(err?.message || err);
          enqueueCloudRetry(taskId);
        }
      }
      scheduleCloudRetryWake();
    }

    async function deliverTaskVideo(t, rawUrl) {
      if (downloadingTaskIds.has(t.id)) return;
      downloadingTaskIds.add(t.id);
      try {
        const cleanUrl = String(rawUrl || '').trim();
        if (!cleanUrl) throw Error('缺少有效视频地址');
        t.videoUrl = cleanUrl;
        t.outputUrl = cleanUrl;
        const filename = t.filename || buildDownloadFilename(t);
        t.filename = filename;
        t.segNo = Number(t.segNo || t.segIndex || 1);
        t.status = 'downloading';
        t.stage = '正在交付视频…';
        await saveTask(t);

        const defaultMode = typeof deps.getDefaultDeliveryMode === 'function'
          ? String(deps.getDefaultDeliveryMode() || '').trim()
          : '';
        const effMode = t.deliveryMode
          || defaultMode
          || (t.remoteOwned ? 'cloud' : 'local');
        const wantCloud = Boolean(
          cloudDeliver && (
            effMode === 'cloud'
            || effMode === 'both'
            || t.uploadToDrive
            || t.autoSendToReview
            || t.remoteOwned
          )
        );

        if (effMode === 'cloud') {
          if (!cloudDeliver) {
            throw Error('云端直传未配置');
          }
          // Set task.file/filename BEFORE cloudDeliver so remote/Drive naming is always populated
          if (!t.file) t.file = filename;
          const cloudTask = { ...t, deliveryMode: effMode, filename, file: t.file };
          const cr = await invokeCloudDeliver(cloudTask, cleanUrl, { skipLocal: true, filename });
          const cloudVideoUrl = String(cr?.cloudVideoUrl || cr?.url || '');
          const driveViewUrl = String(cr?.driveViewUrl || cr?.driveUrl || '');
          if (cr && (cr.handled || cloudVideoUrl || driveViewUrl) && !cr.error) {
            t.cloudOnly = true;
            t.file = '';
            t.cloudVideoUrl = cloudVideoUrl;
            if (driveViewUrl) { t.driveViewUrl = driveViewUrl; t.driveUrl = driveViewUrl; }
            if (cr.driveDownloadUrl) t.driveDownloadUrl = cr.driveDownloadUrl;
            t.cloudPending = false;
            t.cloudError = '';
            t.status = 'done';
            t.stage = '';
            t.doneAt = t.doneAt > 0 ? t.doneAt : now();
            await saveTask(t);
            return;
          }
          t.file = '';
          throw Error(String(cr?.error || '云端直传失败（未返回云端链接）'));
        }

        if (isTaskCancelled(t)) return;
        // 'both' / 'local': save locally FIRST (>= 1024 B) so task.file is set BEFORE cloudDeliver
        const localPath = await downloadLocally(t, cleanUrl, { deferFinalize: true });
        if (isTaskCancelled(t)) return;
        if (!localPath) {
          throw Error('本地下载未返回有效文件路径');
        }
        t.file = localPath;
        t.filePath = localPath;
        t.filename = filename;

        if (wantCloud && cloudDeliver) {
          const cloudTask = { ...t, deliveryMode: effMode, filename, file: localPath };
          let cr = null;
          let cloudErrMsg = '';
          try {
            cr = await invokeCloudDeliver(cloudTask, cleanUrl, { skipLocal: false, filename, localPath });
          } catch (err) {
            cloudErrMsg = String(err?.message || err || '云端回传失败');
          }
          const cloudVideoUrl = String(cr?.cloudVideoUrl || cr?.url || '');
          const driveViewUrl = String(cr?.driveViewUrl || cr?.driveUrl || '');
          if (cloudVideoUrl) t.cloudVideoUrl = cloudVideoUrl;
          if (driveViewUrl) { t.driveViewUrl = driveViewUrl; t.driveUrl = driveViewUrl; }
          if (cr?.driveDownloadUrl) t.driveDownloadUrl = cr.driveDownloadUrl;
          if (cloudErrMsg || (cr && cr.error) || (!cr?.handled && !cloudVideoUrl && !driveViewUrl)) {
            t.cloudPending = true;
            t.cloudError = String(cloudErrMsg || cr?.error || '云端回传失败，已加入后台补传队列');
            log('warn', `${t.productName || t.id} 云端交付失败（本地已落盘，已入后台补传）：${t.cloudError}`);
            enqueueCloudRetry(t.id);
          } else {
            t.cloudPending = false;
            t.cloudError = '';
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
        syncIdleTimers();
      }
    }

    async function optimizeTaskPrompt(t, loadedImages, loadedAudio) {
      const imgCount = loadedImages.length;
      const hasAudio = !!loadedAudio;
      if (t.draft?.opt === false || t.optimizedPrompt) {
        const base = t.optimizedPrompt || t.originalPrompt || '';
        const normalized = Meta.normalizePromptTokens(base, imgCount, hasAudio);
        t.optimizedPrompt = normalized;
        t.prompt = normalized;
        return normalized;
      }
      const optMod = root.BAMH3Optimizer;
      if (!optMod || !deps.gemini) {
        const normalized = Meta.normalizePromptTokens(t.originalPrompt || '', imgCount, hasAudio);
        t.optimizedPrompt = normalized;
        t.prompt = normalized;
        return normalized;
      }
      const optFn = hasAudio ? optMod.optimizeMv : (optMod.optimizeMulti || optMod.optimize);
      if (typeof optFn !== 'function') {
        const normalized = Meta.normalizePromptTokens(t.originalPrompt || '', imgCount, hasAudio);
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
          duration: t.durationSec,
          aspect: t.aspect,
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
        const normalized = Meta.normalizePromptTokens(rawText, imgCount, hasAudio);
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
        // Graceful fallback if pure text-to-video has 0 images and optimizer rejects empty assets
        if (!hasAudio && imgCount === 0 && /参考图|image|picture|asset/i.test(msg)) {
          const normalized = Meta.normalizePromptTokens(t.originalPrompt || '', 0, false);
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
            t.accountId = '';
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
      const mode = t.mode === 'keyframes' ? 'keyframes' : 'references';
      const maxImageBytes = Meta.MODELS.happy_wan.maxImageBytes;
      const maxAudioBytes = Meta.MODELS.happy_wan.maxAudioBytes;
      const loadedImages = [];
      let sourceSize = null;

      async function loadOneImage(imageId, label) {
        const rec = await DB.getImage(imageId);
        if (!rec?.blob) throw Error(`${label}已丢失，请删掉重建`);
        const bytes = await readBlobBytes(rec.blob);
        assertValidImageBytes(bytes, label);
        if (bytes.length > maxImageBytes) {
          throw Error(`${label}大小超过 30 MB 上限`);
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
        if (width > 0 && height > 0) {
          const minSide = Math.min(width, height);
          const maxSide = Math.max(width, height);
          const ratio = width / height;
          if (minSide < 240 || maxSide > 8000) {
            throw Error(`${label}尺寸须在 240~8000 px 之间（当前 ${width}x${height}）`);
          }
          if (ratio < 0.125 || ratio > 8) {
            throw Error(`${label}宽高比须在 1:8~8:1 之间（当前 ${width}x${height}）`);
          }
          if (!sourceSize) sourceSize = { width, height };
        }
        const mime = sniffImageMime(bytes, rec.type || rec.blob.type || probed?.mime || 'image/jpeg');
        const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
        return {
          imageId,
          blob: rec.blob,
          bytes,
          bytesBase64: encodeBytesToBase64(bytes),
          mime,
          name: rec.name || `image.${ext}`,
          width,
          height
        };
      }

      if (mode === 'keyframes') {
        const hasExplicitKf = Boolean(t.startImageId || t.endImageId) || ('startImageId' in t) || ('endImageId' in t);
        const startId = hasExplicitKf ? String(t.startImageId || '') : String(t.imageIds?.[0] || '');
        const endId = hasExplicitKf ? String(t.endImageId || '') : String(t.imageIds?.[1] || '');
        if (!startId && !endId) throw Error('首尾帧模式至少需要上传 1 张首帧或尾帧图片');
        if (startId) loadedImages.push({ role: 'start_image', ...(await loadOneImage(startId, '首帧图片')) });
        if (endId) loadedImages.push({ role: 'end_image', ...(await loadOneImage(endId, '尾帧图片')) });
        return { loadedImages, loadedAudio: null, sourceSize };
      }

      const imgIds = Array.isArray(t.imageIds) ? t.imageIds.filter(Boolean) : [];
      if (imgIds.length > 10) throw Error('Higgsfield Happy Wan 最多支持 10 张参考图片');
      for (let i = 0; i < imgIds.length; i++) {
        loadedImages.push({ role: 'image', ...(await loadOneImage(imgIds[i], `参考图 ${i + 1}`)) });
      }

      let loadedAudio = null;
      if (t.audioImageId) {
        const arec = await DB.getImage(t.audioImageId);
        if (!arec?.blob) throw Error('参考音频已丢失，请删掉重建');
        let bytes = await readBlobBytes(arec.blob);
        if (!bytes || bytes.length === 0) {
          throw Error('参考音频为空 (0 B)');
        }
        if (bytes.length < 16) {
          throw Error('参考音频文件头无效或已损坏');
        }
        if (bytes.length > maxAudioBytes) {
          throw Error('Higgsfield Happy Wan 参考音频大小不能超过 15 MB');
        }
        let info = sniffAudioContainer(bytes, arec.type || arec.blob.type, arec.name);
        let durSec = Number(t.audioDuration || arec.duration || 0);
        if (!info.ok) {
          const transcoded = await transcodeToWavWithBrowser(bytes);
          if (!transcoded) {
            throw Error('Higgsfield Happy Wan 参考音频仅支持 MP3 或 WAV 格式');
          }
          bytes = transcoded.bytes;
          info = { ok: true, ext: 'wav', mime: 'audio/wav' };
          durSec = transcoded.durationSec || durSec;
          if (bytes.length > maxAudioBytes) {
            throw Error('转换 WAV 后音频大小超过 15 MB 上限');
          }
        }
        if (!durSec) {
          durSec = info.ext === 'wav' ? parseWavDuration(bytes) : parseMp3Duration(bytes);
        }
        if (durSec > 0 && (durSec < 1.99 || durSec > 45.01)) {
          throw Error('Higgsfield Happy Wan 参考音频时长必须在 2~45 秒之间');
        }
        loadedAudio = {
          imageId: t.audioImageId,
          blob: arec.blob,
          bytes,
          bytesBase64: encodeBytesToBase64(bytes),
          ext: info.ext,
          mime: info.mime,
          name: arec.name || `audio.${info.ext}`,
          durationSec: durSec || Number(t.durationSec) || 10
        };
      }
      return { loadedImages, loadedAudio, sourceSize };
    }

    async function markAccountExhausted(accountId, opts = {}) {
      const rec = ensureAccountRecord(accountId);
      rec.exhausted = true;
      rec.status = 'exhausted';
      rec.freeRemaining = 0;
      rec.freeMode = 'none';
      if (opts?.completed) rec.completedOnce = true;
      rec.quotas = { ...(rec.quotas || {}), happy_wan: 0 };
      rec.exhaustedAt = now();
      rec.error = '';
      rec.note = 'Happy Wan 免费次数已用完';
      await saveAccounts();
    }

    async function runOneTask(accountId, task) {
      runningTaskIds.add(task.id);
      // busyAccounts.add(accountId) is already held by pump() before spawning
      const acc = ensureAccountRecord(accountId);
      const knownMail = acc.email || root.BAMContainerCoordinator?.getKnownEmail?.(accountId) || '';
      const sched = root.BAMGlobalScheduler;
      let leaseId = '';
      let leaseHb = null;
      try {
        if (sched && (typeof sched.acquire === 'function' || typeof sched.tryAcquire === 'function')) {
          const req = {
            platformId: 'higgsfield',
            containerId: accountId,
            emailKey: knownMail,
            taskId: task.id,
            kind: 'task'
          };
          const lr = typeof sched.acquire === 'function'
            ? await sched.acquire(req, { shouldStop: () => isTaskCancelled(task) || settings.running === false })
            : sched.tryAcquire(req);
          if (isTaskCancelled(task)) return;
          if (settings.running === false) {
            task.status = 'queued';
            task.stage = '已暂停';
            task.accountId = '';
            task.accountName = '';
            await saveTask(task);
            return;
          }
          if (lr && !lr.ok) {
            task.status = 'queued';
            task.stage = lr.reason === 'container_busy' || lr.reason === 'email_busy'
              ? '排队中（容器正在其他平台运行）'
              : '排队中（等待全局调度槽位）';
            await saveTask(task);
            return;
          }
          leaseId = lr?.lease?.leaseId || '';
          if (leaseId && typeof sched.renew === 'function') {
            leaseHb = setInterval(() => { try { sched.renew(leaseId); } catch (_) {} }, 45_000);
            leaseHb?.unref?.();
          }
        }
        if (settings.running === false) {
          task.status = 'queued';
          task.stage = '已暂停';
          task.accountId = '';
          task.accountName = '';
          await saveTask(task);
          return;
        }
        acc.lastUsedAt = now();
        task.accountId = accountId;
        task.accountName = acc.name || accountId;
        task.status = 'preparing';
        task.stage = '准备素材…';
        task.error = '';
        task.startedAt = task.startedAt > 0 ? task.startedAt : now();
        await saveTask(task);

        const { loadedImages, loadedAudio, sourceSize } = await loadAndValidateTaskMedia(task);
        if (isTaskCancelled(task)) return;
        if (settings.running === false) {
          task.status = 'queued';
          task.stage = '已暂停';
          task.accountId = '';
          task.accountName = '';
          await saveTask(task);
          return;
        }

        await optimizeTaskPrompt(task, loadedImages, loadedAudio);
        if (isTaskCancelled(task)) return;
        if (settings.running === false) {
          task.status = 'queued';
          task.stage = '已暂停';
          task.accountId = '';
          task.accountName = '';
          await saveTask(task);
          return;
        }

        // Pre-flight check before uploading/submitting: verify account is still logged in and has free_gens > 0
        task.stage = '核验账号免费额度…';
        await saveTask(task);
        const chk = await web.checkAccount(accountId);
        if (isTaskCancelled(task)) return;
        if (settings.running === false) {
          task.status = 'queued';
          task.stage = '已暂停';
          task.accountId = '';
          task.accountName = '';
          await saveTask(task);
          return;
        }

        if (!chk?.loggedIn) {
          acc.loggedIn = false;
          acc.status = 'not_logged_in';
          acc.freeRemaining = 0;
          acc.quotas = { ...(acc.quotas || {}), happy_wan: 0 };
          acc.error = chk?.error || '未登录 Higgsfield';
          acc.checkedAt = now();
          await saveAccounts();
          task.triedAccounts = [...new Set([...(task.triedAccounts || []), accountId])];
          task.status = 'queued';
          task.accountId = '';
          task.accountName = '';
          task.stage = '账号未登录，自动切换下一可用账号…';
          await saveTask(task);
          return;
        }
        if (chk?.blocked) {
          acc.loggedIn = true;
          acc.status = 'blocked';
          acc.exhausted = true;
          acc.freeRemaining = 0;
          acc.quotas = { ...(acc.quotas || {}), happy_wan: 0 };
          acc.error = '账号已被封禁';
          acc.checkedAt = now();
          await saveAccounts();
          task.triedAccounts = [...new Set([...(task.triedAccounts || []), accountId])];
          task.status = 'queued';
          task.accountId = '';
          task.accountName = '';
          task.stage = '账号已封禁，自动切换下一可用账号…';
          await saveTask(task);
          return;
        }
        const rem = acc.completedOnce ? 0 : (Number(chk?.freeRemaining) || 0);
        const freeMode = rem > 0 ? (chk?.freeMode || 'coupon') : 'none';
        const walletCredits = Number(chk?.walletCredits) || 0;
        acc.loggedIn = true;
        acc.everLoggedIn = true;
        acc.email = chk.email || acc.email;
        acc.userId = chk.userId || acc.userId;
        acc.workspaceId = chk.workspaceId || acc.workspaceId;
        acc.freeMode = freeMode;
        acc.walletCredits = walletCredits;
        acc.checkedAt = now();
        if (rem <= 0) {
          await markAccountExhausted(accountId);
          task.triedAccounts = [...new Set([...(task.triedAccounts || []), accountId])];
          task.status = 'queued';
          task.accountId = '';
          task.accountName = '';
          task.stage = '该账号免费次数已用完，自动切换下一可用账号…';
          await saveTask(task);
          return;
        }
        acc.freeRemaining = rem;
        acc.quotas = { ...(acc.quotas || {}), happy_wan: rem };
        acc.status = 'ready';
        acc.exhausted = false;
        await saveAccounts();

        // Upload images
        const medias = [];
        for (let i = 0; i < loadedImages.length; i++) {
          if (isTaskCancelled(task)) return;
          const im = loadedImages[i];
          task.stage = `上传图片 ${i + 1}/${loadedImages.length}…`;
          await saveTask(task);
          const up = await web.uploadImage(accountId, {
            bytesBase64: im.bytesBase64,
            filename: im.name,
            mime: im.mime
          });
          medias.push({
            role: im.role,
            data: {
              id: up.id,
              url: up.url,
              type: 'media_input'
            }
          });
        }

        // Upload audio (if references mode with audio)
        if (loadedAudio) {
          if (isTaskCancelled(task)) return;
          task.stage = '上传参考音频…';
          await saveTask(task);
          const upAudio = await web.uploadAudio(accountId, {
            bytesBase64: loadedAudio.bytesBase64,
            filename: loadedAudio.name,
            extension: loadedAudio.ext,
            durationSec: loadedAudio.durationSec
          });
          medias.push({
            role: 'audio',
            data: {
              ...upAudio,
              id: upAudio.id,
              url: upAudio.url,
              type: 'audio_input',
              durationSec: Number(upAudio.durationSec || loadedAudio.durationSec || 0)
            }
          });
        }

        if (isTaskCancelled(task)) return;
        if (settings.running === false) {
          task.status = 'queued';
          task.stage = '已暂停';
          task.accountId = '';
          task.accountName = '';
          await saveTask(task);
          return;
        }

        // Build Happy Wan submit params (strictly 8 ZL.toProvider fields; never include model or mode)
        const effAspect = task.mode === 'keyframes' ? 'auto' : (task.aspect || '9:16');
        const dims = Meta.resolveDimensions(task.resolution || '720p', effAspect, sourceSize);
        let effDur = (loadedAudio && !task.explicitDuration && loadedAudio.durationSec > 0)
          ? Math.max(2, Math.min(45, Math.ceil(loadedAudio.durationSec)))
          : Number(task.durationSec || 10);
        if (acc.freeMode === 'signup_credits' && acc.walletCredits <= 1000 && dims.resolution === '720p' && effDur > 5) {
          effDur = 5;
          task.durationSec = 5;
          task.duration = '5秒';
        }

        const params = {
          prompt: task.prompt || task.optimizedPrompt || Meta.normalizePromptTokens(task.originalPrompt || '', loadedImages.length, !!loadedAudio),
          resolution: dims.resolution,
          aspect_ratio: task.mode === 'keyframes' ? 'auto' : effAspect,
          duration: effDur,
          generate_audio: task.draft?.generateAudio !== false,
          width: dims.width,
          height: dims.height,
          medias
        };

        // Phase 1 WAL: persist submittedAt BEFORE network submit so crash without jobId becomes crash_uncertain
        task.status = 'submitting';
        task.stage = '提交 Happy Wan 任务…';
        task.submittedAt = now();
        await saveTask(task);

        let subRes;
        try {
          subRes = await web.submitHappyWan(accountId, params, {
            useFreeGens: acc.freeMode !== 'signup_credits',
            freeMode: acc.freeMode,
            walletCredits: acc.walletCredits
          });
        } catch (subErr) {
          const hfSubDiag = root.BAMPolicyGuard?.diagnosePolicyBlock
            ? root.BAMPolicyGuard.diagnosePolicyBlock({
                platform: 'higgsfield',
                code: subErr?.code || '',
                errorCategory: subErr?.errorCategory || '',
                failureCode: subErr?.failureCode || '',
                error: String(subErr?.message || subErr || ''),
                explicitPolicy: subErr?.errorCategory === 'policy_violation' || subErr?.failureCode === 'content_refusal' || subErr?.policy === true,
                rawReason: String(subErr?.message || subErr || ''),
                hasRefImages: Boolean(task.imageId || (Array.isArray(task.imageIds) && task.imageIds.length))
              })
            : ((subErr?.errorCategory === 'policy_violation' || subErr?.policy === true)
                ? { isPolicyBlock: true, policyKind: 'prompt_safety', badgeLabel: '敏感内容审核拦截', remediationHint: '触发 Higgsfield 内容安全审核拦截（未伤账号、不扣配额）。请点击「改词重投」或「去图重投」后再试。' }
                : { isPolicyBlock: false });
          if (hfSubDiag?.isPolicyBlock) {
            throw Object.assign(subErr instanceof Error ? subErr : Error(String(subErr?.message || subErr)), {
              errorCategory: 'policy_violation',
              failureCode: 'content_refusal',
              policy: true,
              policyDiag: hfSubDiag,
              pointsCharged: false,
              retryableByAi: false
            });
          }
          if (subErr?.code === 'quota_exhausted') {
            await markAccountExhausted(accountId);
            task.triedAccounts = [...new Set([...(task.triedAccounts || []), accountId])];
            task.submittedAt = 0;
            task.status = 'queued';
            task.accountId = '';
            task.accountName = '';
            task.stage = '该账号免费次数已用完，自动切换下一可用账号…';
            await saveTask(task);
            return;
          }
          if (subErr?.code === 'not_logged_in') {
            acc.loggedIn = false;
            acc.status = 'not_logged_in';
            acc.error = '登录已失效';
            await saveAccounts();
            task.triedAccounts = [...new Set([...(task.triedAccounts || []), accountId])];
            task.submittedAt = 0;
            task.status = 'queued';
            task.accountId = '';
            task.accountName = '';
            task.stage = '账号登录失效，自动切换下一可用账号…';
            await saveTask(task);
            return;
          }
          if (subErr?.transient || subErr?.code === 'network_error' || Number(subErr?.status) >= 500) {
            acc.status = 'cooldown';
            acc.cooldownUntil = now() + ACCOUNT_COOLDOWN_MS;
            acc.error = String(subErr?.message || '临时网络或服务端异常');
            await saveAccounts();
          }
          throw subErr;
        }

        task.jobSetId = subRes?.jobSetId || '';
        task.jobId = subRes?.jobId || '';
        task.remoteId = task.jobId;
        if (!task.jobId) throw Error('Higgsfield 提交成功但未返回 jobId');
        task.status = 'running';
        task.stage = '生成中…';
        await saveTask(task);

        // Poll until completed / failed
        await pollExistingTask(task, accountId);
      } catch (e) {
        if (e?.requeued || isTaskCancelled(task)) return;
        task.status = 'failed';
        task.error = String(e?.message || e).slice(0, 300);
        task.stage = '';
        if (e?.errorCategory) task.errorCategory = e.errorCategory;
        if (e?.failureCode) task.failureCode = e.failureCode;
        if (e?.pointsCharged !== undefined) task.pointsCharged = e.pointsCharged;
        if (e?.retryableByAi !== undefined) task.retryableByAi = e.retryableByAi;
        const hfCatchDiag = e?.policyDiag || (root.BAMPolicyGuard?.diagnosePolicyBlock
          ? root.BAMPolicyGuard.diagnosePolicyBlock({
              platform: 'higgsfield',
              code: e?.code || '',
              errorCategory: e?.errorCategory || '',
              failureCode: e?.failureCode || '',
              error: task.error,
              explicitPolicy: e?.policy === true || e?.errorCategory === 'policy_violation' || e?.failureCode === 'content_refusal',
              rawReason: task.error,
              hasRefImages: Boolean(task.imageId || (Array.isArray(task.imageIds) && task.imageIds.length))
            })
          : ((e?.policy === true || e?.errorCategory === 'policy_violation')
              ? { isPolicyBlock: true, policyKind: 'prompt_safety', badgeLabel: '敏感内容审核拦截', remediationHint: '触发 Higgsfield 内容安全审核拦截（未伤账号、不扣配额）。请点击「改词重投」或「去图重投」后再试。' }
              : { isPolicyBlock: false }));
        if (hfCatchDiag?.isPolicyBlock) {
          task.policy = true;
          task.policyBlocked = true;
          task.policyKind = hfCatchDiag.policyKind;
          task.policyBadge = hfCatchDiag.badgeLabel;
          task.remediationHint = hfCatchDiag.remediationHint;
          task.pointsCharged = false;
          task.retryableByAi = false;
          task.errorCategory = 'policy_violation';
          task.failureCode = 'content_refusal';
          task.stage = `失败（${hfCatchDiag.badgeLabel}）`;
        }
        await saveTask(task);
        log(hfCatchDiag?.isPolicyBlock ? 'warn' : 'error', `${task.productName || task.id} ${hfCatchDiag?.isPolicyBlock ? '政策拦截（未伤账号）' : '失败'}：${task.error}`);
      } finally {
        runningTaskIds.delete(task.id);
        busyAccounts.delete(accountId);
        if (leaseHb) clearInterval(leaseHb);
        if (leaseId) {
          try { root.BAMGlobalScheduler?.release?.(leaseId); } catch (_) {}
          if (settings.running !== false) {
            try { root.BAMGlobalScheduler?.requestPump?.('higgsfield:done'); } catch (_) {}
          }
        }
        // Trigger pump in case queued tasks can run on other ready accounts (only when running)
        if (settings.running !== false) {
          const wake = setTimeout(() => { pump().catch(() => {}); }, 0);
          wake?.unref?.();
        }
        syncIdleTimers();
      }
    }

    async function pollExistingTask(task, accountId) {
      if (!task.jobId || !accountId) return;
      if (task.accountId) busyAccounts.add(accountId);
      const deadline = Date.now() + 25 * 60000;
      let consecutiveErrors = 0;
      while (Date.now() < deadline) {
        if (isTaskCancelled(task)) return;
        await sleep(POLL_INTERVAL_MS);
        if (isTaskCancelled(task)) return;

        let batchRes;
        try {
          batchRes = await web.pollJobsStatusBatch(accountId, [task.jobId], { jobSetId: task.jobSetId });
          consecutiveErrors = 0;
        } catch (pollErr) {
          consecutiveErrors++;
          if (pollErr?.code === 'not_logged_in' || consecutiveErrors > 5) {
            throw pollErr;
          }
          task.stage = `生成中（轮询重试 ${consecutiveErrors}/5）…`;
          await saveTask(task);
          continue;
        }
        const stObj = extractJobStatus(batchRes, task.jobId);
        const st = String(stObj?.status || '').toLowerCase();

        if (st === 'completed' || st === 'done' || st === 'succeeded' || st === 'success') {
          let detail = stObj;
          let rawUrl = stObj?.results?.raw?.url || stObj?.results?.min?.url || stObj?.videoUrl || '';
          if (!rawUrl) {
            detail = await web.getJobDetail(accountId, task.jobId, { jobSetId: task.jobSetId });
            rawUrl = detail?.videoUrl || detail?.raw?.results?.raw?.url || detail?.raw?.results?.min?.url || '';
          }
          if (!rawUrl) throw Error('Higgsfield 生成完成但未返回视频地址');
          task.thumbnailUrl = detail?.thumbnailUrl || stObj?.thumbnail_url || '';

          // Immediately mark this account exhausted & exit polling pool!
          await markAccountExhausted(accountId, { completed: true });
          busyAccounts.delete(accountId);

          await deliverTaskVideo(task, rawUrl);
          return;
        }
        if (st === 'failed' || st === 'error' || st === 'nsfw' || st === 'moderated' || st === 'cancelled' || st === 'canceled') {
          if (st === 'nsfw' || st === 'moderated') {
            throw Object.assign(Error('Higgsfield 内容安全审核未通过'), { errorCategory: 'policy_violation', failureCode: 'content_refusal', pointsCharged: false, retryableByAi: false });
          }
          throw Error(String(stObj?.error || stObj?.detail || 'Higgsfield 上游生成失败'));
        }
        task.stage = st ? `生成中 (${st})` : '生成中…';
        await saveTask(task);
      }
      throw Error('Higgsfield 生成超时（超过 25 分钟）');
    }

    function pickReadyAccount(task) {
      sweepExpiredCooldowns();
      const tNow = now();
      const tried = new Set(Array.isArray(task?.triedAccounts) ? task.triedAccounts : []);
      const candidates = [];
      for (const info of discoveredAccounts) {
        const a = ensureAccountRecord(info.id, info);
        if (a.enabled === false) continue;
        if (a.exhausted || a.status === 'exhausted') continue;
        if (a.status !== 'ready') continue;
        if (Number(a.cooldownUntil || 0) > tNow) continue;
        if (busyAccounts.has(a.id)) continue;
        if (tried.has(a.id)) continue;
        const knownMail = a.email || root.BAMContainerCoordinator?.getKnownEmail?.(a.id) || '';
        if (root.BAMGlobalScheduler?.isContainerBusy?.(a.id, knownMail)) continue;
        candidates.push(a);
      }
      candidates.sort((a, b) => {
        const ra = a.status === 'ready' ? 0 : 1;
        const rb = b.status === 'ready' ? 0 : 1;
        if (ra !== rb) return ra - rb;
        return (a.lastUsedAt || 0) - (b.lastUsedAt || 0);
      });
      return candidates[0]?.id || '';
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
        await syncAccounts();
        sweepExpiredCooldowns();

        // Resume any in-flight tasks after restart (0 re-submit)
        for (const t of tasks) {
          if (runningTaskIds.has(t.id) || isTaskCancelled(t)) continue;
          if (t.status === 'running' && (t.jobId || t.remoteId) && t.accountId) {
            if (!t.jobId && t.remoteId) t.jobId = t.remoteId;
            const accRec = accounts[t.accountId];
            const knownMail = accRec?.email || root.BAMContainerCoordinator?.getKnownEmail?.(t.accountId) || '';
            const pollLr = root.BAMGlobalScheduler?.tryAcquire?.({
              platformId: 'higgsfield',
              containerId: t.accountId,
              emailKey: knownMail,
              taskId: t.id,
              kind: 'poll'
            });
            if (pollLr && !pollLr.ok) continue;
            const pollLeaseId = pollLr?.lease?.leaseId || '';
            const pollLeaseHb = pollLeaseId && root.BAMGlobalScheduler?.renew
              ? setInterval(() => { try { root.BAMGlobalScheduler.renew(pollLeaseId); } catch (_) {} }, 45_000)
              : null;
            pollLeaseHb?.unref?.();
            runningTaskIds.add(t.id);
            busyAccounts.add(t.accountId);
            void (async () => {
              try { await pollExistingTask(t, t.accountId); }
              catch (e) {
                if (!isTaskCancelled(t)) {
                  t.status = 'failed';
                  t.error = String(e?.message || e);
                  t.stage = '';
                  await saveTask(t);
                }
              } finally {
                runningTaskIds.delete(t.id);
                busyAccounts.delete(t.accountId);
                if (pollLeaseHb) clearInterval(pollLeaseHb);
                if (pollLeaseId) {
                  try { root.BAMGlobalScheduler?.release?.(pollLeaseId); } catch (_) {}
                  try { root.BAMGlobalScheduler?.requestPump?.('higgsfield:pollDone'); } catch (_) {}
                }
                syncIdleTimers();
              }
            })();
          } else if (t.status === 'downloading' && (t.videoUrl || t.outputUrl) && !downloadingTaskIds.has(t.id)) {
            void deliverTaskVideo(t, t.videoUrl || t.outputUrl);
          }
        }

        if (settings.running !== false) {
          const tNow = now();
          const queued = tasks
            .filter(t => t.status === 'queued' && !runningTaskIds.has(t.id) && (!t.optNextAt || t.optNextAt <= tNow))
            .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
          for (const t of queued) {
            if (settings.running === false) break;
            const accId = pickReadyAccount(t);
            if (!accId) {
              const hasAny = discoveredAccounts.length > 0;
              const waitStage = !hasAny
                ? '排队中（请在侧栏创建「Higgsfield」分组并添加账号）'
                : '排队中（等待可用且有免费次数的 Higgsfield 账号）';
              if (t.stage !== waitStage) {
                t.stage = waitStage;
                await saveTask(t);
                if (settings.running === false) break;
              }
              break;
            }
            // Synchronous lock BEFORE awaiting inside runOneTask: guarantees 1 account = max 1 concurrent task
            busyAccounts.add(accId);
            runningTaskIds.add(t.id);
            void runOneTask(accId, t);
          }
        }
      } finally {
        pumping = false;
        syncIdleTimers();
        if (pumpAgain) {
          pumpAgain = false;
          void pump();
        }
      }
    }

    async function validateItemAndBuildTask(raw, batchMeta, idx, ts) {
      if (!isFeatureEnabled()) throw Error('Higgsfield 已下架');
      const model = Meta.normalizeModel(raw.model || batchMeta.model || 'happy_wan');
      const rawMode = String(raw.mode || batchMeta.mode || 'references').trim().toLowerCase();
      let mode = 'references';
      if (rawMode === 'keyframes' || rawMode === '首尾帧') mode = 'keyframes';
      else if (rawMode === 'references' || rawMode === 'generate' || rawMode === '全能参考' || !rawMode) mode = 'references';
      else throw Error(`不支持的 Higgsfield 生成模式：${raw.mode || batchMeta.mode}`);

      const rawRes = raw.resolution || batchMeta.resolution || '720p';
      const rawAspect = raw.aspect || raw.ratio || batchMeta.aspect || '9:16';
      const dimsCheck = Meta.resolveDimensions(rawRes, mode === 'keyframes' ? 'auto' : rawAspect, null);

      const prompt = String(raw.prompt ?? raw.text ?? batchMeta.sharedPrompt ?? '').trim();
      if (prompt.length > Meta.MODELS.happy_wan.maxPromptLength) {
        throw Error(`提示词长度不能超过 ${Meta.MODELS.happy_wan.maxPromptLength} 字符`);
      }

      if (Array.isArray(raw.audios) && raw.audios.length > 1) {
        throw Error('Higgsfield Happy Wan 最多支持 1 个参考音频');
      }
      const audioImageId = String(raw.audioImageId || raw.audioId || raw.audio?.id || '').trim();
      if (mode === 'keyframes' && audioImageId) {
        throw Error('首尾帧模式不支持参考音频');
      }

      let imageIds = [];
      let startImageId = '';
      let endImageId = '';
      if (mode === 'keyframes') {
        const hasExplicitKf = ('startImageId' in raw) || ('endImageId' in raw) || ('firstImageId' in raw) || ('lastImageId' in raw);
        if (hasExplicitKf) {
          startImageId = String(raw.startImageId || raw.firstImageId || '').trim();
          endImageId = String(raw.endImageId || raw.lastImageId || '').trim();
        } else {
          startImageId = String(raw.imageId || raw.imageIds?.[0] || '').trim();
          endImageId = String(raw.imageIds?.[1] || '').trim();
        }
        imageIds = [startImageId, endImageId].filter(Boolean);
        if (!imageIds.length) throw Error('首尾帧模式至少需要上传 1 张首帧或尾帧图片');
      } else {
        const rawList = Array.isArray(raw.imageIds) && raw.imageIds.length
          ? raw.imageIds.filter(Boolean)
          : [raw.imageId, raw.endImageId, raw.image3Id, raw.image4Id].filter(Boolean);
        if (rawList.length > 10) {
          throw Error('Higgsfield Happy Wan 最多支持 10 张参考图片');
        }
        imageIds = rawList.map(String);
      }

      if (!prompt && imageIds.length === 0) {
        throw Error('请填写提示词或添加参考图片');
      }

      // Check already-stored media blobs in DB synchronously at submit time to reject 0 B / oversized / bad-header media immediately
      let probedAudioDur = Number(raw.audioDuration || 0);
      if (audioImageId) {
        const arec = await DB.getImage(audioImageId).catch(() => null);
        if (arec?.blob) {
          const bytes = await readBlobBytes(arec.blob);
          if (!bytes || bytes.length === 0) {
            throw Error('Higgsfield Happy Wan 参考音频为空 (0 B)');
          }
          if (bytes.length > Meta.MODELS.happy_wan.maxAudioBytes) {
            throw Error('Higgsfield Happy Wan 参考音频大小不能超过 15 MB');
          }
          if (bytes.length < 16) {
            throw Error('Higgsfield Happy Wan 参考音频文件头无效或已损坏');
          }
          const aInfo = sniffAudioContainer(bytes, arec.type || arec.blob.type, arec.name);
          if (!aInfo.ok && typeof (root.AudioContext || root.webkitAudioContext) !== 'function') {
            throw Error('Higgsfield Happy Wan 参考音频仅支持 MP3 或 WAV 格式');
          }
          if (!probedAudioDur) {
            probedAudioDur = Number(arec.duration || 0) || (aInfo.ext === 'wav' ? parseWavDuration(bytes) : parseMp3Duration(bytes));
          }
          if (probedAudioDur > 0 && (probedAudioDur < 1.99 || probedAudioDur > 45.01)) {
            throw Error('Higgsfield Happy Wan 参考音频时长必须在 2~45 秒之间');
          }
        }
      }

      for (let i = 0; i < imageIds.length; i++) {
        const irec = await DB.getImage(imageIds[i]).catch(() => null);
        if (irec?.blob) {
          const bytes = await readBlobBytes(irec.blob);
          assertValidImageBytes(bytes, `第 ${i + 1} 张参考图`);
          if (bytes.length > Meta.MODELS.happy_wan.maxImageBytes) {
            throw Error(`第 ${i + 1} 张参考图大小超过 30 MB 上限`);
          }
          const probed = probeImageDimensionsFromBytes(bytes);
          const w = Number(irec.width || probed?.width || 0);
          const h = Number(irec.height || probed?.height || 0);
          if (w > 0 && h > 0) {
            const minSide = Math.min(w, h);
            const maxSide = Math.max(w, h);
            const ratio = w / h;
            if (minSide < 240 || maxSide > 8000) {
              throw Error(`第 ${i + 1} 张参考图尺寸须在 240~8000 px 之间（当前 ${w}x${h}）`);
            }
            if (ratio < 0.125 || ratio > 8) {
              throw Error(`第 ${i + 1} 张参考图宽高比须在 1:8~8:1 之间（当前 ${w}x${h}）`);
            }
          }
        }
      }

      const rawDur = raw.durationSec ?? raw.duration ?? batchMeta.duration;
      const explicitDuration = rawDur !== undefined && rawDur !== null && String(rawDur).trim() !== '';
      let durationSec;
      if (!explicitDuration) {
        durationSec = (audioImageId && probedAudioDur > 0)
          ? Math.max(2, Math.min(45, Math.ceil(probedAudioDur)))
          : 10;
      } else if (typeof rawDur === 'number') {
        durationSec = rawDur;
      } else {
        const m = String(rawDur).trim().match(/^(\d+)\s*(?:s|sec|seconds?|秒)?$/i);
        durationSec = m ? Number(m[1]) : NaN;
      }
      if (!Number.isInteger(durationSec) || durationSec < 2 || durationSec > 45) {
        throw Error('Higgsfield Happy Wan 视频时长须为 2~45 秒整数');
      }

      const opt = (raw.opt !== undefined ? raw.opt : batchMeta.opt) !== false;
      const generateAudio = (raw.generateAudio !== undefined ? raw.generateAudio : batchMeta.generateAudio) !== false;
      const normalizedPreview = opt ? prompt : Meta.normalizePromptTokens(prompt, imageIds.length, !!audioImageId);

      return {
        id: raw.id && String(raw.id).startsWith('hf_') ? String(raw.id) : `${uid()}_${idx}`,
        platform: 'higgsfield',
        model,
        mode,
        resolution: dimsCheck.resolution,
        aspect: mode === 'keyframes' ? 'auto' : Meta.normalizeAspect(rawAspect),
        durationSec,
        duration: `${durationSec}秒`,
        explicitDuration,
        batchId: raw.batchId || batchMeta.batchId || `hf_b_${ts}`,
        batchName: raw.batchName || batchMeta.batchName || 'Higgsfield批次',
        productId: raw.productId || `hf_p_${ts}_${idx}`,
        productName: raw.productName || raw.name || raw.title || `任务${idx + 1}`,
        segIndex: Number(raw.segIndex || 1),
        version: Number(raw.version || 1),
        originalPrompt: prompt,
        optimizedPrompt: '',
        prompt: normalizedPreview,
        imageId: imageIds[0] || '',
        imageIds,
        startImageId,
        endImageId,
        audioImageId,
        audioDuration: probedAudioDur || 0,
        imageName: raw.imageName || (imageIds.length ? `${imageIds.length}张图` : '文生视频') + (audioImageId ? '+音频' : ''),
        draft: {
          model,
          mode,
          resolution: dimsCheck.resolution,
          aspect: mode === 'keyframes' ? 'auto' : Meta.normalizeAspect(rawAspect),
          duration: durationSec,
          generateAudio,
          opt
        },
        status: 'queued',
        stage: '排队中',
        error: '',
        accountId: '',
        accountName: '',
        jobSetId: '',
        jobId: '',
        videoUrl: '',
        outputUrl: '',
        thumbnailUrl: '',
        file: '',
        triedAccounts: [],
        deliveryMode: raw.deliveryMode || batchMeta.deliveryMode || '',
        uploadToDrive: !!(raw.uploadToDrive ?? batchMeta.uploadToDrive),
        autoSendToReview: !!(raw.autoSendToReview ?? batchMeta.autoSendToReview),
        remoteOwned: !!(raw.remoteOwned ?? batchMeta.remoteOwned),
        createdAt: ts + idx,
        updatedAt: ts + idx
      };
    }

    async function addTasks(msg) {
      await load();
      if (!isFeatureEnabled()) throw Error('Higgsfield 已下架');
      const ts = now();
      const batchId = msg.batchId || `hf_b_${ts}`;
      const batchMeta = {
        ...(msg.settings || {}),
        batchId,
        batchName: msg.batchName || msg.settings?.batchName || 'Higgsfield批次',
        model: msg.model || msg.settings?.model || 'happy_wan',
        mode: msg.mode || msg.settings?.mode || 'references',
        resolution: msg.resolution || msg.settings?.resolution || '720p',
        aspect: msg.aspect || msg.settings?.aspect || '9:16',
        duration: msg.duration ?? msg.durationSec ?? msg.settings?.duration,
        opt: msg.opt ?? msg.settings?.opt,
        generateAudio: msg.generateAudio ?? msg.settings?.generateAudio,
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
          const pid = `hf_p_${ts}_${pi}`;
          const pname = p.name || `任务${pi + 1}`;
          (p.segments || [p]).forEach((g, si) => {
            rawItems.push({
              ...g,
              productId: pid,
              productName: g.name || pname,
              segIndex: si + 1
            });
          });
        });
      } else if (Array.isArray(msg.segments) && msg.segments.length) {
        msg.segments.forEach((g, si) => rawItems.push({ ...g, segIndex: si + 1 }));
      }
      for (const r of (msg.redo || [])) {
        const orig = tasks.find(x => x.id === r.of) || (DB.getHiggsfieldTask ? await DB.getHiggsfieldTask(r.of).catch(() => null) : null);
        rawItems.push({
          ...r,
          batchId: orig?.batchId || batchId,
          batchName: orig?.batchName || batchMeta.batchName,
          productId: orig?.productId || `hf_p_${ts}`,
          productName: orig?.productName || r.productName || '重做任务',
          segIndex: orig?.segIndex || 1,
          version: (orig?.version || 1) + 1,
          model: r.model || orig?.model || batchMeta.model,
          mode: r.mode || orig?.mode || batchMeta.mode,
          resolution: r.resolution || orig?.resolution || batchMeta.resolution,
          aspect: r.aspect || orig?.aspect || batchMeta.aspect,
          duration: r.duration ?? r.durationSec ?? orig?.durationSec,
          imageIds: (Array.isArray(r.imageIds) && r.imageIds.length) ? r.imageIds : (orig?.imageIds || []),
          startImageId: r.startImageId || orig?.startImageId || '',
          endImageId: r.endImageId || orig?.endImageId || '',
          audioImageId: r.audioImageId !== undefined ? r.audioImageId : (orig?.audioImageId || ''),
          audioDuration: r.audioDuration ?? orig?.audioDuration
        });
      }
      if (!rawItems.length) throw Error('没有待提交的 Higgsfield 任务');

      const created = [];
      for (let i = 0; i < rawItems.length; i++) {
        const t = await validateItemAndBuildTask(rawItems[i] || {}, batchMeta, i, ts);
        created.push(t);
      }

      for (const t of created) {
        cancelledTaskIds.delete(t.id);
        removedTaskIds.delete(t.id);
      }
      tasks.push(...created);
      if (DB.putHiggsfieldTasks) await DB.putHiggsfieldTasks(created);
      notify();
      void pump().catch(() => {});
      return { added: created.length, batchId, taskIds: created.map(t => t.id) };
    }

    async function showAccountTab(accountId) {
      let cid = String(accountId || '').trim();
      if (cid.startsWith('hf_')) {
        const hit = tasks.find(x => x.id === cid);
        cid = hit?.accountId || '';
      }
      if (!cid) throw Error('该任务尚未分配或找不到 Higgsfield 账号容器');
      const tabs = await api.tabs.query({ cookieStoreId: cid }).catch(() => []);
      const existing = tabs.find(t => /^https:\/\/([a-z0-9-]+\.)?higgsfield\.ai\//i.test(t?.url || ''));
      if (existing) {
        if (api.tabs.show) await api.tabs.show([existing.id]).catch(() => {});
        await api.tabs.update(existing.id, { active: true }).catch(() => {});
        await api.windows?.update?.(existing.windowId, { focused: true }).catch(() => {});
        return existing.id;
      }
      const w = await api.windows?.getLastFocused?.({ windowTypes: ['normal'] }).catch(() => null);
      const t = await api.tabs.create({
        url: Meta.WEB_URL,
        cookieStoreId: cid,
        active: true,
        ...(w?.id != null ? { windowId: w.id } : {})
      });
      await api.windows?.update?.(t.windowId, { focused: true }).catch(() => {});
      return t.id;
    }

    async function cleanupTaskImages(removedList) {
      if (!DB.deleteImage || !removedList?.length) return;
      const keep = new Set();
      for (const rem of tasks) {
        if (rem?.imageId) keep.add(rem.imageId);
        if (rem?.startImageId) keep.add(rem.startImageId);
        if (rem?.endImageId) keep.add(rem.endImageId);
        if (rem?.audioImageId) keep.add(rem.audioImageId);
        if (Array.isArray(rem?.imageIds)) rem.imageIds.forEach(id => id && keep.add(id));
      }
      const cand = new Set();
      for (const t of removedList) {
        if (t?.imageId) cand.add(t.imageId);
        if (t?.startImageId) cand.add(t.startImageId);
        if (t?.endImageId) cand.add(t.endImageId);
        if (t?.audioImageId) cand.add(t.audioImageId);
        if (Array.isArray(t?.imageIds)) t.imageIds.forEach(id => id && cand.add(id));
      }
      await Promise.all([...cand].filter(id => !keep.has(id)).map(id => DB.deleteImage(id).catch(() => {})));
    }

    async function dispatch(msg = {}) {
      if (!isFeatureEnabled()) throw Error('Higgsfield 已下架');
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
        await DB.set(HF_SETTINGS_KEY, settings).catch(() => {});
        notify();
        if (settings.running) {
          void pump().catch(() => {});
        } else {
          syncIdleTimers();
          try {
            if (typeof root.BAMGlobalScheduler?.notifyPause === 'function') root.BAMGlobalScheduler.notifyPause();
            else root.BAMGlobalScheduler?.wakeWaiters?.('pause');
          } catch (_) {}
        }
        return { running: settings.running };
      }

      if (op === 'add') {
        return addTasks(msg);
      }

      if (op === 'markLoggedIn') {
        await syncAccounts();
        const validSet = new Set(discoveredAccounts.map(a => a.id));
        const ids = (Array.isArray(msg.ids) && msg.ids.length ? msg.ids : (msg.id ? [msg.id] : []))
          .filter(id => validSet.has(id));
        let updated = 0;
        for (const id of ids) {
          const rec = ensureAccountRecord(id);
          // Never resurrect an already-exhausted account via batch/single markLoggedIn!
          if (rec.exhausted || rec.status === 'exhausted' || rec.completedOnce) continue;
          rec.loggedIn = true;
          rec.everLoggedIn = true;
          rec.status = 'ready';
          rec.freeRemaining = 1;
          rec.quotas = { ...(rec.quotas || {}), happy_wan: 1 };
          rec.exhausted = false;
          rec.cooldownUntil = 0;
          rec.error = '';
          rec.note = '已手动标为已登录';
          updated++;
        }
        await saveAccounts();
        if (updated > 0) void pump().catch(() => {});
        return { ok: true, updated, accounts: listAccountsView() };
      }

      if (op === 'resetExhausted') {
        await syncAccounts();
        const validSet = new Set(discoveredAccounts.map(a => a.id));
        const ids = (Array.isArray(msg.ids) && msg.ids.length ? msg.ids : (msg.id ? [msg.id] : []))
          .filter(id => validSet.has(id));
        for (const id of ids) {
          const rec = ensureAccountRecord(id);
          rec.exhausted = false;
          rec.exhaustedAt = 0;
          rec.completedOnce = false;
          rec.freeMode = '';
          rec.walletCredits = 0;
          rec.status = 'unverified';
          rec.loggedIn = false;
          rec.freeRemaining = null;
          rec.quotas = {};
          rec.email = '';
          rec.error = '';
          rec.note = '已手动复位，请换登新号后重新检查或标为已登录';
          web?.resetAccountConsent?.(id);
        }
        await saveAccounts();
        return { ok: true, reset: ids.length, accounts: listAccountsView() };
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
        await Promise.all(ids.map(async id => {
          const rec = ensureAccountRecord(id);
          const knownMail = rec.email || root.BAMContainerCoordinator?.getKnownEmail?.(id) || '';
          let chkLeaseId = '';
          let chkLeaseHb = null;
          if (sched && (typeof sched.acquire === 'function' || typeof sched.tryAcquire === 'function')) {
            const req = {
              platformId: 'higgsfield',
              containerId: id,
              emailKey: knownMail,
              taskId: `higgsfield_check:${id}`,
              kind: 'check'
            };
            const lr = typeof sched.acquire === 'function'
              ? await sched.acquire(req)
              : sched.tryAcquire(req);
            if (lr && !lr.ok) {
              results.push({ id, busy: true, error: '容器正在其他平台运行，跳过检测' });
              return;
            }
            chkLeaseId = lr?.lease?.leaseId || '';
            if (chkLeaseId && typeof sched.renew === 'function') {
              chkLeaseHb = setInterval(() => { try { sched.renew(chkLeaseId); } catch (_) {} }, 45_000);
              chkLeaseHb?.unref?.();
            }
          }
          try {
            const res = await web.checkAccount(id);
            rec.checkedAt = now();
            if (!res?.loggedIn) {
              rec.loggedIn = false;
              rec.status = 'not_logged_in';
              if (!rec.completedOnce) rec.exhausted = false;
              rec.freeMode = 'none';
              rec.freeRemaining = 0;
              rec.quotas = { ...(rec.quotas || {}), happy_wan: 0 };
              rec.error = res?.error || '未登录 Higgsfield';
              rec.note = '未登录';
            } else if (res.blocked) {
              rec.loggedIn = true;
              rec.status = 'blocked';
              rec.exhausted = true;
              rec.freeRemaining = 0;
              rec.quotas = { ...(rec.quotas || {}), happy_wan: 0 };
              rec.email = res.email || rec.email;
              rec.error = '账号已被封禁';
              rec.note = '已封禁';
            } else {
              rec.loggedIn = true;
              rec.everLoggedIn = true;
              rec.email = res.email || rec.email;
              rec.userId = res.userId || rec.userId;
              rec.workspaceId = res.workspaceId || rec.workspaceId;
              const rem = rec.completedOnce ? 0 : (Number(res.freeRemaining) || 0);
              const freeMode = rem > 0 ? (res.freeMode || 'coupon') : 'none';
              rec.freeMode = freeMode;
              rec.walletCredits = Number(res.walletCredits) || 0;
              rec.freeRemaining = rem;
              rec.quotas = { ...(rec.quotas || {}), happy_wan: rem };
              if (rem > 0) {
                rec.status = 'ready';
                rec.exhausted = false;
                rec.exhaustedAt = 0;
                rec.error = '';
                rec.note = freeMode === 'signup_credits' ? '新号10积分可用1次' : '';
                readyCount++;
              } else {
                rec.status = 'exhausted';
                rec.exhausted = true;
                rec.exhaustedAt = rec.exhaustedAt || now();
                rec.error = '';
                rec.note = 'Happy Wan 免费次数已用完';
              }
            }
            results.push({ id, ...rec });
          } catch (e) {
            rec.checkedAt = now();
            rec.error = String(e?.message || e);
            rec.note = rec.error;
            results.push({ id, error: rec.error });
          } finally {
            if (chkLeaseHb) clearInterval(chkLeaseHb);
            if (chkLeaseId) {
              try { root.BAMGlobalScheduler?.release?.(chkLeaseId); } catch (_) {}
              try { root.BAMGlobalScheduler?.requestPump?.('higgsfield:checkDone'); } catch (_) {}
            }
          }
        }));
        await saveAccounts();
        if (readyCount > 0) void pump().catch(() => {});
        return { ok: true, results, accounts: listAccountsView(), stats: computeStats() };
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
          if (busy.length) throw Error(`有 ${busy.length} 条 Higgsfield 任务正在执行，请等完成或取消后再清空`);
        }
        const targets = op === 'clearDone'
          ? tasks.filter(t => t.status === 'done' || t.status === 'completed')
          : tasks.slice();
        if (!targets.length) return { deleted: 0 };
        const delSet = new Set(targets.map(t => t.id));
        for (const t of targets) {
          cancelledTaskIds.add(t.id);
          removedTaskIds.add(t.id);
          cloudRetryMap.delete(t.id);
          if (t.downloadId != null) void api?.downloads?.cancel?.(t.downloadId).catch?.(() => {});
          if (t.accountId) busyAccounts.delete(t.accountId);
        }
        tasks = tasks.filter(t => !delSet.has(t.id));
        if (DB.deleteHiggsfieldTasks) await DB.deleteHiggsfieldTasks([...delSet]);
        else for (const id of delSet) await DB.deleteHiggsfieldTask?.(id);
        await cleanupTaskImages(targets);
        notify();
        syncIdleTimers();
        return { deleted: delSet.size };
      }

      if (op === 'retryProduct' || op === 'retryBatch') {
        const pid = String(msg.productId || msg.batchId || '');
        const list = tasks.filter(t => (t.productId === pid || t.batchId === pid || t.id === pid) && t.status === 'failed');
        for (const t of list) await dispatch({ op: 'retry', id: t.id, force: !!msg.force });
        return { retried: list.length };
      }

      const task = tasks.find(t => t.id === msg.id);
      if (op === 'show') {
        const tabId = await showAccountTab(msg.account || task?.accountId || msg.id);
        return { ok: true, tabId };
      }
      if (!task) throw Error('找不到该 Higgsfield 任务');

      if (op === 'previewUrl') {
        return task.videoUrl || task.outputUrl || '';
      }

      if (op === 'pause') {
        if (task.status === 'paused') return 'paused';
        if (task.status !== 'queued') throw Error('只有排队中的 Higgsfield 任务可以暂停');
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
        cloudRetryMap.delete(task.id);
        try { root.BAMGlobalScheduler?.wakeWaiters?.('cancel'); } catch (_) {}
        if (task.downloadId != null) await api?.downloads?.cancel?.(task.downloadId).catch?.(() => {});
        if (task.accountId) busyAccounts.delete(task.accountId);
        task.status = 'failed';
        task.error = '已取消';
        task.stage = '';
        await saveTask(task);
        void pump().catch(() => {});
        syncIdleTimers();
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
        const candAccounts = [...new Set([
          task.accountId,
          ...(Array.isArray(task.triedAccounts) ? task.triedAccounts : []),
          ...discoveredAccounts.map(a => a.id)
        ].filter(Boolean))];
        if (task.jobId && candAccounts[0] && typeof web?.getJobDetail === 'function') {
          const accId = task.accountId || candAccounts[0];
          const detail = await web.getJobDetail(accId, task.jobId, { jobSetId: task.jobSetId }).catch(() => null);
          if (detail?.videoUrl) {
            cancelledTaskIds.delete(task.id);
            task.accountId = accId;
            task.accountName = accounts[accId]?.name || accId;
            task.thumbnailUrl = detail.thumbnailUrl || '';
            task.error = '';
            await markAccountExhausted(accId, { completed: true });
            await deliverTaskVideo(task, detail.videoUrl);
            return true;
          }
          if (detail && detail.status && !/failed|error|nsfw|moderated|cancel/i.test(detail.status)) {
            cancelledTaskIds.delete(task.id);
            task.accountId = accId;
            task.accountName = accounts[accId]?.name || accId;
            task.status = 'running';
            task.stage = `生成中 (${detail.status})`;
            task.error = '';
            await saveTask(task);
            void pollExistingTask(task, accId).catch(() => {});
            return true;
          }
        }
        if (typeof web?.listJobSets === 'function' && candAccounts.length) {
          const targetPrompt = String(task.prompt || task.optimizedPrompt || task.originalPrompt || '').trim();
          for (const accId of candAccounts) {
            const listed = await web.listJobSets(accId, 10).catch(() => null);
            const sets = Array.isArray(listed?.jobSets) ? listed.jobSets : [];
            const matchedSet = sets.find(s => {
              const jobs = Array.isArray(s?.jobs) ? s.jobs : [];
              return jobs.some(j => {
                const jp = String(j?.input_params?.prompt || j?.params?.prompt || s?.input_params?.prompt || '').trim();
                const isHw = (s?.job_set_type === 'happy_wan' || j?.job_set_type === 'happy_wan' || j?.model === 'happy_wan');
                return (targetPrompt && jp && jp === targetPrompt) || (!jp && isHw);
              });
            });
            const job = matchedSet?.jobs?.[0];
            if (matchedSet && job?.id) {
              task.jobSetId = matchedSet.id || '';
              task.jobId = job.id;
              task.accountId = accId;
              task.accountName = accounts[accId]?.name || accId;
              const rawUrl = job.results?.raw?.url || job.results?.min?.url || '';
              if (rawUrl) {
                cancelledTaskIds.delete(task.id);
                task.thumbnailUrl = job.thumbnail_url || job.results?.min?.thumbnail_url || '';
                task.error = '';
                await markAccountExhausted(accId, { completed: true });
                await deliverTaskVideo(task, rawUrl);
                return true;
              }
              if (!/failed|error|nsfw|moderated|cancel/i.test(String(job.status || ''))) {
                cancelledTaskIds.delete(task.id);
                task.status = 'running';
                task.stage = job.status ? `生成中 (${job.status})` : '生成中…';
                task.error = '';
                await saveTask(task);
                void pollExistingTask(task, accId).catch(() => {});
                return true;
              }
            }
          }
        }
        return dispatch({ op: 'retry', id: task.id, force: !!msg.force });
      }

      if (op === 'dropImagesAndRetry') {
        if (ACTIVE_STATUSES.has(task.status) || runningTaskIds.has(task.id)) {
          throw Error('任务正在执行中，无法去图重投');
        }
        cancelledTaskIds.delete(task.id);
        cloudRetryMap.delete(task.id);
        task.imageId = '';
        task.imageIds = [];
        task.images = [];
        task.refImages = [];
        task.firstFrame = null;
        task.lastFrame = null;
        task.imageName = '';
        task.assets = [];
        task.policy = false;
        task.policyBlocked = false;
        task.policyKind = '';
        task.policyBadge = '';
        task.remediationHint = '';
        task.status = 'queued';
        task.error = '';
        task.stage = '去图重投排队中';
        task.accountId = '';
        task.accountName = '';
        task.jobSetId = '';
        task.jobId = '';
        task.remoteId = '';
        task.submittedAt = 0;
        task.cloudPending = false;
        task.cloudError = '';
        task.triedAccounts = [];
        task.optRetryCount = 0;
        delete task.optNextAt;
        delete task.errorCategory;
        await saveTask(task);
        void pump().catch(() => {});
        return true;
      }

      if (op === 'retry' || op === 'confirmRetry') {
        if (ACTIVE_STATUSES.has(task.status) && !msg.force) {
          throw Error('任务正在执行中，无法重试');
        }
        if (msg.dropImages === true) {
          return dispatch({ op: 'dropImagesAndRetry', id: task.id });
        }
        cancelledTaskIds.delete(task.id);
        cloudRetryMap.delete(task.id);
        if (task.videoUrl && !msg.force) {
          task.error = '';
          await deliverTaskVideo(task, task.videoUrl);
          return true;
        }
        task.policy = false;
        task.policyBlocked = false;
        task.policyKind = '';
        task.policyBadge = '';
        task.remediationHint = '';
        task.status = 'queued';
        task.error = '';
        task.stage = '排队中';
        task.accountId = '';
        task.accountName = '';
        task.jobSetId = '';
        task.jobId = '';
        task.remoteId = '';
        task.submittedAt = 0;
        task.cloudPending = false;
        task.cloudError = '';
        task.triedAccounts = [];
        task.optRetryCount = 0;
        delete task.optNextAt;
        delete task.errorCategory;
        await saveTask(task);
        void pump().catch(() => {});
        return true;
      }

      if (op === 'setPrompt' || op === 'updateTask') {
        if (ACTIVE_STATUSES.has(task.status) || runningTaskIds.has(task.id)) {
          throw Error('任务正在处理中，不能修改生成词');
        }
        if (msg.prompt !== undefined) {
          const p = String(msg.prompt || '').trim();
          if (!p) throw Error('生成词不能为空');
          task.originalPrompt = p;
          task.optimizedPrompt = '';
          task.prompt = p;
          if (task.draft) {
            task.draft.prompt = p;
            if (typeof msg.opt === 'boolean') task.draft.opt = msg.opt;
          }
        }
        if (msg.dropImages === true) {
          task.imageId = '';
          task.imageIds = [];
          task.images = [];
          task.refImages = [];
          task.firstFrame = null;
          task.lastFrame = null;
          task.imageName = '';
          task.assets = [];
        }
        task.optRetryCount = 0;
        delete task.optNextAt;
        delete task.errorCategory;
        const shouldRequeue = Boolean(msg.retry || msg.requeue || msg.dropImages === true);
        if (shouldRequeue) {
          cancelledTaskIds.delete(task.id);
          task.policy = false;
          task.policyBlocked = false;
          task.policyKind = '';
          task.policyBadge = '';
          task.remediationHint = '';
          task.status = 'queued';
          task.error = '';
          task.stage = msg.dropImages === true ? '去图重投排队中' : '排队中';
          task.accountId = '';
          task.jobId = '';
          task.jobSetId = '';
          task.triedAccounts = [];
        }
        await saveTask(task);
        if (shouldRequeue) void pump().catch(() => {});
        return true;
      }

      if (op === 'remove' || op === 'delete') {
        if (ACTIVE_STATUSES.has(task.status) || runningTaskIds.has(task.id)) {
          throw Error('任务正在处理，不能删除');
        }
        removedTaskIds.add(task.id);
        cancelledTaskIds.delete(task.id);
        cloudRetryMap.delete(task.id);
        tasks = tasks.filter(t => t.id !== task.id);
        await DB.deleteHiggsfieldTask?.(task.id);
        await cleanupTaskImages([task]);
        notify();
        syncIdleTimers();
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
          platform: 'higgsfield',
          model: task.model,
          mode: task.mode,
          resolution: task.resolution,
          aspect: task.aspect,
          durationSec: task.durationSec,
          generateAudio: task.draft?.generateAudio !== false,
          opt: task.draft?.opt !== false,
          prompt: task.originalPrompt || task.prompt,
          batchName: task.batchName,
          productName: task.productName,
          startImageId: task.startImageId || '',
          endImageId: task.endImageId || '',
          assets,
          audio
        };
      }

      throw Error('未知的 Higgsfield 操作：' + op);
    }

    let prefsSyncTimer = null;
    const onPrefsStorageChanged = (changes, area) => {
      if ((!area || area === 'local') && changes && changes.bam_rebuild_prefs) {
        if (prefsSyncTimer) clearTimeout(prefsSyncTimer);
        prefsSyncTimer = setTimeout(async () => {
          prefsSyncTimer = null;
          try {
            await load();
            await syncAccounts();
            notify('accounts');
          } catch (_) {}
        }, 120);
        prefsSyncTimer?.unref?.();
      }
    };

    function connect() {
      root.BAMGlobalScheduler?.registerWake?.('higgsfield', () => { pump().catch(() => {}); });
      // Idle Zero-Timer Sleep: no perpetual setInterval; syncIdleTimers arms setTimeout only for cooldown/backoff when work exists
      try {
        if (api?.storage?.onChanged?.addListener) {
          api.storage.onChanged.removeListener?.(onPrefsStorageChanged);
          api.storage.onChanged.addListener(onPrefsStorageChanged);
        }
      } catch (_) {}
      void pump().catch(() => {});
    }

    function disconnect() {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (cooldownTimer) {
        clearTimeout(cooldownTimer);
        cooldownTimer = null;
      }
      if (cloudRetryTimer) {
        clearTimeout(cloudRetryTimer);
        cloudRetryTimer = null;
      }
      if (prefsSyncTimer) {
        clearTimeout(prefsSyncTimer);
        prefsSyncTimer = null;
      }
      try { api?.storage?.onChanged?.removeListener?.(onPrefsStorageChanged); } catch (_) {}
      web?.disconnect?.();
    }

    return {
      ready: load,
      dispatch,
      pump,
      activeCount,
      connect,
      disconnect
    };
  }

  root.BAMHiggsfieldTasks = {
    createHiggsfieldTasks,
    probeImageDimensionsFromBytes,
    parseWavDuration,
    parseMp3Duration,
    sniffAudioContainer
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
