/* Google Vids 单任务执行与账号体检（后台）：
 * 1) run / runTask：开/复用该容器的工作标签 → 新建文档 → prepare → clickGenerate（只点一次）→
 *    轮询 status（最长 15 分钟）→ Insert → 导出整文档 MP4 → 捕获下载并校验 MP4 ftyp 文件头落盘。
 * 2) checkAccount：隐藏容器标签打开 docs.google.com/videos/create → 若跳 accounts.google.com 判未登录，
 *    否则注入 phase:'probe' 读取登录态、无权限、服务器实时配额，关闭临时标签并返回结构化状态。
 * 注入方式沿用三段注入：先注入 vids-page-lib，再写 window.__bamVidsOpts，最后注入 vids-submit 取返回值。 */
(function (root) {
  'use strict';
  const CREATE_URL = 'https://docs.google.com/videos/create?hl=zh-CN';
  const QUOTA_RPC_URL = 'https://appsgenaiserver-pa.clients6.google.com/v1/genai/quotaSummary';
  const QUOTA_RPC_ORIGIN = 'https://appsgenaiserver-pa.clients6.google.com';
  const QUOTA_RPC_BODY = '[null,1,[9],386,null,[[null,"1",1189]]]';
  const QUOTA_ORIGIN = 'https://docs.google.com';
  const RPC_CFG_STORAGE_KEY = 'bam_vids_rpc_cfg';
  const MIN_VIABLE_SECONDS = 3;
  const MIN_VIDEO_BYTES = 100 * 1024; // 小于 100KB 不是完整视频（多半是错误页）
  const GEN_TIMEOUT_MS = 15 * 60 * 1000;
  const PHASE_LIMIT = {
    prepare: 300000,
    clickGenerate: 60000,
    clickRetry: 30000,
    status: 30000,
    insert: 60000,
    exportMp4: 120000,
    probe: 45000,
    diagnose: 30000
  };
  const MAX_BLOB_BYTES = 300 * 1024 * 1024; // I7：blob 整段 base64 入后台上限 300MB，超限保留浏览器原下载不读入
  const MAX_CLOUD_BASE64_BYTES = 64 * 1024 * 1024; // 云端交付 base64 上限约 64MB
  // I6：MP4 文件头校验（ftyp box），防把错误页/其他文件当视频认领
  const isMp4Head = bytes => !!bytes && bytes.length >= 12
    && String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]) === 'ftyp';
  // 解析 MP4 moov -> trak -> tkhd 视频轨宽高（处理 version 0/1 与旋转矩阵）
  function parseMp4Dimensions(bytes) {
    if (!bytes || bytes.byteLength < 24) return null;
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const len = u8.byteLength;
    const readType = off => String.fromCharCode(u8[off], u8[off + 1], u8[off + 2], u8[off + 3]);
    const walkBoxes = (start, end, cb) => {
      let off = start;
      while (off + 8 <= end) {
        let size = view.getUint32(off, false);
        const type = readType(off + 4);
        let hdr = 8;
        if (size === 1) {
          if (off + 16 > end) break;
          const hi = view.getUint32(off + 8, false);
          const lo = view.getUint32(off + 12, false);
          size = hi * 4294967296 + lo;
          hdr = 16;
        } else if (size === 0) {
          size = end - off;
        }
        if (size < hdr || off + size > end) break;
        const stop = cb(type, off + hdr, off + size);
        if (stop) return stop;
        off += size;
      }
      return null;
    };
    return walkBoxes(0, len, (type, pStart, pEnd) => {
      if (type !== 'moov') return null;
      return walkBoxes(pStart, pEnd, (t2, s2, e2) => {
        if (t2 !== 'trak') return null;
        return walkBoxes(s2, e2, (t3, s3, e3) => {
          if (t3 !== 'tkhd') return null;
          if (s3 + 84 > e3) return null;
          const ver = u8[s3];
          if (ver !== 0 && ver !== 1) return null;
          const matOff = ver === 1 ? s3 + 52 : s3 + 40;
          const wOff = ver === 1 ? s3 + 88 : s3 + 76;
          if (wOff + 8 > e3) return null;
          const rawW = view.getUint32(wOff, false) >>> 16;
          const rawH = view.getUint32(wOff + 4, false) >>> 16;
          if (!(rawW > 0 && rawH > 0)) return null;
          const a = view.getInt32(matOff, false);
          const b = view.getInt32(matOff + 4, false);
          const c = view.getInt32(matOff + 12, false);
          const d = view.getInt32(matOff + 16, false);
          const rotated = a === 0 && d === 0 && (b !== 0 || c !== 0);
          return rotated ? { w: rawH, h: rawW } : { w: rawW, h: rawH };
        });
      });
    });
  }
  function checkAspectDimensions(w, h, wantAspect) {
    const nw = Number(w) || 0;
    const nh = Number(h) || 0;
    if (!(nw > 0 && nh > 0)) return { ok: true, skipped: true };
    const want = wantAspect === '16:9' ? '16:9' : (wantAspect === '9:16' ? '9:16' : '');
    if (!want) return { ok: true, skipped: true };
    const match = want === '16:9' ? (nw >= nh) : (nh >= nw);
    if (!match) {
      return { ok: false, w: nw, h: nh, want, error: `生成视频实际宽高 ${nw}x${nh} 与目标比例 ${want} 不符` };
    }
    return { ok: true, w: nw, h: nh, want };
  }
  const isLoginUrl = url => /^https:\/\/accounts\.google\.com\//i.test(url || '') || /ServiceLogin/i.test(url || '');
  const isVidsUrl = url => /^https:\/\/docs\.google\.com\/videos(\/|\?|#|$)/i.test(url || '');
  function isAllowedVidsMediaUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    let u;
    try { u = new URL(rawUrl); } catch (_) { return false; }
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    return /^(?:[a-z0-9-]+\.)*(?:usercontent\.google\.com|googleusercontent\.com|googlevideo\.com|docs\.google\.com)$/.test(host);
  }
  const safeRel = name => (root.BAMFlowPlan?.safePath
    ? root.BAMFlowPlan.safePath(name)
    : String(name || 'video.mp4').replace(/\\/g, '/').split('/').filter(x => x && x !== '..').join('/'));

  const toNonNegInt = v => {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
  };

  // 解析 Google appsgenaiserver-pa /v1/genai/quotaSummary 响应（JSON-array protobuf）
  // 实测样本：[[null,["250",null,"240",1,null,null,["1798790400"],0],"10",[9],1,17,51]]
  // 兼容 proto3 默认值 0 省略为 null 的情况（如 0 秒剩余或 0 秒已用）。
  function parseQuotaSummaryResponse(respText) {
    if (!respText || typeof respText !== 'string') return null;
    const clean = respText.replace(/^\)\]\}'\s*/, '').trim();
    if (!clean) return null;
    let data;
    try { data = JSON.parse(clean); } catch (_) { return null; }
    if (!Array.isArray(data) || !data.length) return null;

    const candidates = data.filter(e => Array.isArray(e) && Array.isArray(e[1]));
    if (!candidates.length) return null;
    const entry = candidates.find(e => Array.isArray(e[3]) && e[3].includes(9)) || candidates[0];
    const q = entry[1];
    let limitSeconds = toNonNegInt(q[0]);
    let remainingSeconds = toNonNegInt(q[2]);
    let usedSeconds = toNonNegInt(entry[2]);

    if (limitSeconds != null && remainingSeconds == null && usedSeconds != null) {
      remainingSeconds = Math.max(0, limitSeconds - usedSeconds);
    }
    if (limitSeconds != null && usedSeconds == null && remainingSeconds != null) {
      usedSeconds = Math.max(0, limitSeconds - remainingSeconds);
    }
    if (limitSeconds == null && remainingSeconds != null && usedSeconds != null) {
      limitSeconds = remainingSeconds + usedSeconds;
    }
    if (remainingSeconds == null) return null;

    const rawReset = Array.isArray(q[6]) ? q[6][0] : q[6];
    const rn = Number(rawReset);
    const resetAt = Number.isFinite(rn) && rn > 0
      ? (rn < 1e12 ? Math.floor(rn * 1000) : Math.floor(rn))
      : null;
    const quotaExhausted = remainingSeconds < MIN_VIABLE_SECONDS;
    const serverQuotaText = (limitSeconds != null && limitSeconds > 0)
      ? `剩余 ${remainingSeconds} / ${limitSeconds} 秒`
      : `剩余 ${remainingSeconds} 秒`;
    return {
      remainingSeconds,
      limitSeconds,
      usedSeconds,
      resetAt,
      quotaExhausted,
      serverQuotaText
    };
  }

  function extractQuotaFromSniffed(list) {
    if (!Array.isArray(list) || !list.length) return null;
    const scoreOf = item => {
      const b = String(item?.reqBody || '');
      if (/\b386\b/.test(b) && /\b1189\b/.test(b)) return 4;
      if (/\b386\b/.test(b)) return 3;
      if (/\b38[6-9]\b/.test(b)) return 2;
      return 1;
    };
    const ordered = list.slice().sort((a, b) => (scoreOf(b) - scoreOf(a)) || ((b.at || 0) - (a.at || 0)));
    for (const item of ordered) {
      const parsed = parseQuotaSummaryResponse(item?.respText);
      if (parsed) return parsed;
    }
    return null;
  }

  async function sha1Hex(str) {
    const subtle = (typeof crypto !== 'undefined' && crypto?.subtle)
      || (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle);
    if (!subtle) throw Error('WebCrypto subtle 不可用');
    const buf = await subtle.digest('SHA-1', new TextEncoder().encode(str));
    return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
  }

  async function buildSapisidAuthHeader(cookieMap, origin = QUOTA_ORIGIN) {
    const ts = Math.floor(Date.now() / 1000);
    const parts = [];
    const sapisid = cookieMap.get('SAPISID') || cookieMap.get('__Secure-3PAPISID') || '';
    const sapisid1p = cookieMap.get('__Secure-1PAPISID') || '';
    const sapisid3p = cookieMap.get('__Secure-3PAPISID') || '';
    if (sapisid) {
      parts.push(`SAPISIDHASH ${ts}_${await sha1Hex(`${ts} ${sapisid} ${origin}`)}`);
    }
    if (sapisid1p) {
      parts.push(`SAPISID1PHASH ${ts}_${await sha1Hex(`${ts} ${sapisid1p} ${origin}`)}`);
    }
    if (sapisid3p) {
      parts.push(`SAPISID3PHASH ${ts}_${await sha1Hex(`${ts} ${sapisid3p} ${origin}`)}`);
    }
    return parts.join(' ');
  }

  // 脱敏提取 appsgenaiserver-pa JSON-array protobuf 结构（剥离提示词/文档ID/长串/凭证，仅保留数值枚举、短枚举名与数组结构）
  function sanitizeRpcNode(node, depth = 0) {
    if (depth > 12) return '<depth>';
    if (node == null || typeof node === 'number' || typeof node === 'boolean') return node;
    if (typeof node === 'string') {
      if (!node) return '';
      if (/^[A-Z][A-Z0-9_]{1,35}$/.test(node) || /^[a-zA-Z0-9_.:/-]{1,16}$/.test(node)) {
        if (!/^[A-Za-z0-9_-]{12,}$/.test(node) || /^(?:720p|1080p|portrait|landscape)$/i.test(node)) {
          return node;
        }
      }
      return `<s:${node.length}>`;
    }
    if (Array.isArray(node)) {
      const cap = Math.min(node.length, 96);
      let nullCount = 0;
      for (let i = 0; i < cap; i++) if (node[i] == null) nullCount++;
      if (nullCount >= 3) {
        const sparse = {};
        for (let i = 0; i < cap; i++) {
          if (node[i] != null) sparse[i] = sanitizeRpcNode(node[i], depth + 1);
        }
        if (node.length > cap) sparse._more = node.length - cap;
        return sparse;
      }
      const out = [];
      for (let i = 0; i < cap; i++) out.push(sanitizeRpcNode(node[i], depth + 1));
      if (node.length > cap) out.push(`<+${node.length - cap}>`);
      return out;
    }
    if (typeof node === 'object') {
      const out = {};
      const entries = Object.entries(node).slice(0, 32);
      for (const [k, v] of entries) out[k] = sanitizeRpcNode(v, depth + 1);
      return out;
    }
    return `<${typeof node}>`;
  }
  function summarizeSanitizedRpcBody(requestBody) {
    try {
      const rawArr = Array.isArray(requestBody?.raw) ? requestBody.raw : [];
      if (!rawArr.length) return '';
      const chunks = [];
      let total = 0;
      const MAX_READ = 131072;
      for (const part of rawArr) {
        if (!part?.bytes) continue;
        const u8 = new Uint8Array(part.bytes);
        const take = Math.min(u8.byteLength, MAX_READ - total);
        if (take <= 0) break;
        chunks.push(take === u8.byteLength ? u8 : u8.subarray(0, take));
        total += take;
      }
      if (!total) return '';
      const merged = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) { merged.set(c, off); off += c.length; }
      const text = new TextDecoder('utf-8').decode(merged).replace(/^\)\]\}'\s*/, '').trim();
      if (!text) return '';
      try {
        const parsed = JSON.parse(text);
        return JSON.stringify(sanitizeRpcNode(parsed, 0)).slice(0, 700);
      } catch (_) {
        return `<non-json:${total}B>`;
      }
    } catch (_) {
      return '';
    }
  }

  // 解析 /v1/genai/generate POST 载荷中的视频比例枚举（body[4][15][4]：2=9:16 竖屏，0/1=16:9 横屏，body[4][15][8]=秒数）。
  // 若协议结构发生变化则 fail-open（known:false），绝不误拦合法请求。
  function inspectGenerateRpcAspect(requestBody, wantAspect) {
    try {
      const want = wantAspect === '16:9' ? '16:9' : (wantAspect === '9:16' ? '9:16' : '');
      if (!want) return { known: false };
      const rawArr = Array.isArray(requestBody?.raw) ? requestBody.raw : [];
      if (!rawArr.length) return { known: false };
      const chunks = [];
      let total = 0;
      const MAX_READ = 131072;
      for (const part of rawArr) {
        if (!part?.bytes) continue;
        const u8 = new Uint8Array(part.bytes);
        const take = Math.min(u8.byteLength, MAX_READ - total);
        if (take <= 0) break;
        chunks.push(take === u8.byteLength ? u8 : u8.subarray(0, take));
        total += take;
      }
      if (!total) return { known: false };
      const merged = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) { merged.set(c, off); off += c.length; }
      const text = new TextDecoder('utf-8').decode(merged).replace(/^\)\]\}'\s*/, '').trim();
      if (!text) return { known: false };
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed) || parsed.length < 5 || !Array.isArray(parsed[4])) return { known: false };
      const vidCfg = parsed[4][15];
      if (!Array.isArray(vidCfg) || vidCfg.length < 9) return { known: false };
      const dur = Number(vidCfg[8]);
      if (!(dur >= 3 && dur <= 15)) return { known: false };
      const rawEnum = vidCfg[4] == null ? 0 : Number(vidCfg[4]);
      if (!Number.isFinite(rawEnum)) return { known: false };
      const mismatch = want === '9:16' ? (rawEnum !== 2) : (rawEnum === 2);
      return { known: true, rawEnum, dur, want, mismatch };
    } catch (_) {
      return { known: false };
    }
  }

  function sanitizeRpcErrorSnippet(text) {
    const raw = String(text || '').replace(/^\)\]\}'\s*/, '');
    if (!raw) return '';
    return raw
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>')
      .replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, '<key>')
      .replace(/\bya29\.[A-Za-z0-9._-]{10,}\b/g, '<token>')
      .replace(/\b(?:Bearer|SAPISIDHASH|SAPISID1PHASH|SAPISID3PHASH)\s+[A-Za-z0-9._~+/=-]+/gi, '<auth>')
      .replace(/https?:\/\/[^\s"'<>\\]+/gi, '<url>')
      .replace(/\b[A-Za-z0-9+/_-]{24,}={0,2}\b/g, m => (/^[A-Z][A-Z0-9_]{2,40}$/.test(m) ? m : '<token>'))
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 140);
  }

  const VIDS_TERMS_REFUSAL_REASON = '内容被 Google Vids 条款拦截（REQUEST_REFUSED，未扣配额，请勿换号重试）';

  // 解析 /v1/genai/generate 响应体中的显式 Google RPC / JSON-protobuf 错误标记。
  // 仅当响应体不含已签名/usercontent 视频 URL 时分类错误，避免误判正常视频响应。
  function classifyGenerateRpcResponse(respText) {
    const raw = String(respText || '');
    if (!raw) return { errorClass: '', refusalCode: '', errorSnippet: '' };
    const unescaped = raw
      .replace(/\\+u0026/g, '&')
      .replace(/\\+u003d/g, '=')
      .replace(/\\+\//g, '/');
    if (/https:\/\/[^\s"'<>\\]*(?:usercontent\.google\.com|googleusercontent\.com|googlevideo\.com)/i.test(unescaped)) {
      return { errorClass: '', refusalCode: '', errorSnippet: '' };
    }
    let errorClass = '';
    let refusalCode = '';
    if (/RESOURCE_EXHAUSTED|QUOTA_EXCEEDED|RATE_LIMIT_EXCEEDED/i.test(unescaped)) {
      errorClass = 'quota';
    } else if (/REQUEST_REFUSED/i.test(unescaped)) {
      errorClass = 'blocked';
      refusalCode = 'REQUEST_REFUSED';
    } else if (/POLICY_VIOLATION|TERMS_VIOLATION|RAI_FILTER|RAI_BLOCKED|SAFETY_REASON|UNSAFE_GENERATION|该请求似乎违反了我们的条款|該請求似乎違反了我們的條款|违反了?我们的(?:条款|政策)|violates?\s+our\s+(?:terms|polic(?:y|ies))|试试问点别的吧|試試問點別的吧/i.test(unescaped)) {
      errorClass = 'blocked';
      refusalCode = (unescaped.match(/POLICY_VIOLATION|TERMS_VIOLATION|RAI_FILTER|RAI_BLOCKED|SAFETY_REASON|UNSAFE_GENERATION/i)?.[0] || 'REQUEST_REFUSED').toUpperCase();
    } else if (/UNAUTHENTICATED/i.test(unescaped)) {
      errorClass = 'login';
    } else if (/INTERNAL|UNAVAILABLE|DEADLINE_EXCEEDED|PUBLIC_ERROR|ABORTED|"error"\s*:\s*\{/i.test(unescaped)) {
      errorClass = 'gen_failed';
    }
    return {
      errorClass,
      refusalCode,
      errorSnippet: errorClass ? sanitizeRpcErrorSnippet(unescaped) : ''
    };
  }

  function createVidsRunner(api) {
    const tabsByAccount = new Map(); // cookieStoreId -> tabId（任务结束自动关闭隐藏工作标签，防泄露）
    const vidsOwnedTabIds = new Set(); // 仅记录本 runner 创建的 Vids 工作标签，便于 closeAllTabs 精准清理 workerTabs
    const claimedDownloads = new Set();
    const sniffed = new Map(); // tabId -> [{url, at}]（I6：只认导出动作之后嗅探到的）
    const quotaSniffed = new Map(); // tabId -> [{ reqBody, respText, at }]
    const genRpcAt = new Map(); // tabId -> 最近一次非 quotaSummary 生成/上传 POST RPC 时间戳
    const genRpcLogs = new Map(); // tabId -> [{ path, at, body, blocked }]（脱敏结构快照，仅用于比例/参数诊断）
    const tabWantAspect = new Map(); // tabId -> '9:16' | '16:9'（供发前网络防火墙校验 body[4][15][4]）
    const genRpcAspectBlocked = new Map(); // tabId -> { at, got, want, dur, path, reqId }（发前拦截记录，0 扣费）
    const genRpcWire = new Map(); // tabId -> { inFlight: Set<requestId>, startedAt, finishedAt, httpStatus, netError, errorClass, refusalCode, errorSnippet, lastGenReqId, wake }
    const aspectBlockedReqIds = new Set(); // 发前比例防火墙主动 cancel 的 requestId，避免 onErrorOccurred 误判 gen_failed
    const getGenRpcWire = tabId => {
      let w = genRpcWire.get(tabId);
      if (!w) {
        w = { inFlight: new Set(), startedAt: 0, finishedAt: 0, httpStatus: 0, netError: '', errorClass: '', refusalCode: '', errorSnippet: '', lastGenReqId: '', wake: null };
        genRpcWire.set(tabId, w);
      }
      return w;
    };
    const rememberAspectBlockedReq = reqId => {
      if (!reqId) return;
      aspectBlockedReqIds.add(reqId);
      if (aspectBlockedReqIds.size > 200) aspectBlockedReqIds.delete(aspectBlockedReqIds.values().next().value);
    };
    const pendingRpcAuth = new Map(); // tag -> { cookieHeader, authHeader, contentType, apiClient, authUser, exp }
    const rpcKeyWaiters = new Set(); // resolvers waiting for public client key capture
    const exportMarks = new Map(); // tabId -> 导出开始时间戳
    let tabQuotaCheckDepth = 0;
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const workerTabs = () => (root.BAMFlowWorkerTabs = root.BAMFlowWorkerTabs || new Set());
    let connected = false;
    const pendingMediaAuth = new Map(); // 一次性容器 Cookie 注入（仅用于云端直传内存拉取带鉴权的 Google Vids 视频）
    let rpcCfgLoaded = false;
    let keyDiscoveryInFlight = false;
    const SAFE_HEADER_BLOCKLIST = new Set([
      'cookie', 'authorization', 'host', 'content-length', 'connection',
      'user-agent', 'accept-encoding', 'accept-language', 'origin', 'referer',
      'x-origin', 'priority', 'te', 'cache-control', 'pragma', 'dnt', 'x-bam-vids-tag'
    ]);
    const isSafeStaticHeader = name => {
      const low = String(name || '').toLowerCase();
      if (!low || SAFE_HEADER_BLOCKLIST.has(low) || low.startsWith('sec-')) return false;
      return true;
    };
    const rpcCfg = {
      captured: false,
      url: '',
      key: '',
      reqOrigin: QUOTA_RPC_ORIGIN,
      xOrigin: QUOTA_ORIGIN,
      referer: `${QUOTA_RPC_ORIGIN}/`,
      contentType: 'application/json+protobuf',
      apiClient: '',
      authUser: '0',
      headers: {}, // 非敏感静态请求头（如 x-goog-api-key, x-goog-api-client, x-goog-authuser 等）
      updatedAt: 0
    };

    async function loadRpcCfg() {
      if (rpcCfgLoaded) return rpcCfg;
      rpcCfgLoaded = true;
      try {
        const stored = api?.storage?.local?.get
          ? await api.storage.local.get(RPC_CFG_STORAGE_KEY).catch(() => null)
          : null;
        const saved = stored && stored[RPC_CFG_STORAGE_KEY];
        if (saved && typeof saved === 'object') {
          if (typeof saved.url === 'string' && saved.url.startsWith(QUOTA_RPC_URL)) rpcCfg.url = saved.url;
          if (typeof saved.key === 'string' && /^AIza[0-9A-Za-z_-]{20,}$/.test(saved.key)) rpcCfg.key = saved.key;
          if (typeof saved.reqOrigin === 'string' && /^https:\/\//.test(saved.reqOrigin)) rpcCfg.reqOrigin = saved.reqOrigin;
          if (typeof saved.xOrigin === 'string' && /^https:\/\//.test(saved.xOrigin)) rpcCfg.xOrigin = saved.xOrigin;
          if (typeof saved.referer === 'string' && /^https:\/\//.test(saved.referer)) rpcCfg.referer = saved.referer;
          if (typeof saved.contentType === 'string' && saved.contentType) rpcCfg.contentType = saved.contentType;
          if (typeof saved.apiClient === 'string') rpcCfg.apiClient = saved.apiClient;
          if (typeof saved.authUser === 'string' && saved.authUser) rpcCfg.authUser = saved.authUser;
          if (saved.headers && typeof saved.headers === 'object') {
            const cleanH = {};
            for (const [k, v] of Object.entries(saved.headers)) {
              if (isSafeStaticHeader(k) && typeof v === 'string' && v) cleanH[k] = v;
            }
            rpcCfg.headers = cleanH;
          }
          rpcCfg.captured = !!(saved.captured && (rpcCfg.url || rpcCfg.key || rpcCfg.headers['x-goog-api-key']));
          rpcCfg.updatedAt = Number(saved.updatedAt) || 0;
        }
      } catch (_) {}
      return rpcCfg;
    }

    function saveRpcCfg(patch = {}) {
      let changed = false;
      if (typeof patch.captured === 'boolean' && patch.captured !== rpcCfg.captured) {
        rpcCfg.captured = patch.captured;
        changed = true;
      }
      if (typeof patch.url === 'string' && (patch.url === '' || patch.url.startsWith(QUOTA_RPC_URL)) && patch.url !== rpcCfg.url) {
        rpcCfg.url = patch.url;
        changed = true;
      }
      if (typeof patch.key === 'string' && /^AIza[0-9A-Za-z_-]{20,}$/.test(patch.key) && patch.key !== rpcCfg.key) {
        rpcCfg.key = patch.key;
        changed = true;
      } else if (patch.key === '' && rpcCfg.key !== '') {
        rpcCfg.key = '';
        changed = true;
      }
      if (typeof patch.reqOrigin === 'string' && /^https:\/\//.test(patch.reqOrigin) && patch.reqOrigin !== rpcCfg.reqOrigin) {
        rpcCfg.reqOrigin = patch.reqOrigin;
        changed = true;
      }
      if (typeof patch.xOrigin === 'string' && /^https:\/\//.test(patch.xOrigin) && patch.xOrigin !== rpcCfg.xOrigin) {
        rpcCfg.xOrigin = patch.xOrigin;
        changed = true;
      }
      if (typeof patch.referer === 'string' && /^https:\/\//.test(patch.referer) && patch.referer !== rpcCfg.referer) {
        rpcCfg.referer = patch.referer;
        changed = true;
      }
      if (typeof patch.contentType === 'string' && patch.contentType && patch.contentType !== rpcCfg.contentType) {
        rpcCfg.contentType = patch.contentType;
        changed = true;
      }
      if (typeof patch.apiClient === 'string' && patch.apiClient !== rpcCfg.apiClient) {
        rpcCfg.apiClient = patch.apiClient;
        changed = true;
      }
      if (typeof patch.authUser === 'string' && patch.authUser && patch.authUser !== rpcCfg.authUser) {
        rpcCfg.authUser = patch.authUser;
        changed = true;
      }
      if (patch.headers && typeof patch.headers === 'object') {
        const cleanH = {};
        for (const [k, v] of Object.entries(patch.headers)) {
          if (isSafeStaticHeader(k) && typeof v === 'string' && v) cleanH[k] = v;
        }
        if (JSON.stringify(cleanH) !== JSON.stringify(rpcCfg.headers)) {
          rpcCfg.headers = cleanH;
          changed = true;
        }
      }
      if (changed) {
        rpcCfg.updatedAt = Date.now();
        try {
          api?.storage?.local?.set?.({
            [RPC_CFG_STORAGE_KEY]: {
              captured: rpcCfg.captured,
              url: rpcCfg.url,
              key: rpcCfg.key,
              reqOrigin: rpcCfg.reqOrigin,
              xOrigin: rpcCfg.xOrigin,
              referer: rpcCfg.referer,
              contentType: rpcCfg.contentType,
              apiClient: rpcCfg.apiClient,
              authUser: rpcCfg.authUser,
              headers: rpcCfg.headers,
              updatedAt: rpcCfg.updatedAt
            }
          }).catch(() => {});
        } catch (_) {}
      }
      if ((rpcCfg.captured || rpcCfg.key || rpcCfg.url) && rpcKeyWaiters.size) {
        for (const resolve of [...rpcKeyWaiters]) {
          rpcKeyWaiters.delete(resolve);
          try { resolve(rpcCfg.key || rpcCfg.url || '1'); } catch (_) {}
        }
      }
    }

    function waitForRpcKey(ms = 15000) {
      if (rpcCfg.captured || rpcCfg.key || rpcCfg.url) return Promise.resolve(rpcCfg.key || rpcCfg.url || '1');
      return new Promise(resolve => {
        const done = val => {
          clearTimeout(timer);
          rpcKeyWaiters.delete(done);
          resolve(val || '');
        };
        const timer = setTimeout(() => done(''), ms);
        rpcKeyWaiters.add(done);
      });
    }

    let vidsBridgeSecret = '';
    async function setVidsTabActive(tabId, active, ttlMs = 180000) {
      if (tabId == null) return false;
      try {
        if (root.BAMFlowLogin?.setTabActiveState) {
          return !!(await root.BAMFlowLogin.setTabActiveState(api, tabId, active, ttlMs));
        }
        const aiBase = root.BAM_AI_ORIGIN || root.BAMBuildChannel?.aiBase || 'http://127.0.0.1:19774';
        const extOrig = api?.runtime?.getURL ? String(api.runtime.getURL('')).replace(/\/+$/, '') : '';
        if (typeof fetch !== 'function' || !extOrig) return false;
        if (!vidsBridgeSecret) {
          const br = await fetch(`${aiBase}/internal/bootstrap?ext=${encodeURIComponent(extOrig)}`, {
            method: 'GET',
            headers: { 'X-BAM-Ext': '1' }
          }).catch(() => null);
          const bj = br ? await br.json().catch(() => null) : null;
          if (bj?.ok && bj.bridgeSecret) vidsBridgeSecret = bj.bridgeSecret;
        }
        const headers = { 'Content-Type': 'application/json', 'X-BAM-Ext': '1' };
        if (vidsBridgeSecret) headers['X-BAM-Bridge'] = vidsBridgeSecret;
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

    async function withVidsTabActiveGuard(tabId, fn) {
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
        held = await setVidsTabActive(tabId, true, 180000);
        if (held) {
          renewTimer = setInterval(() => {
            setVidsTabActive(tabId, true, 180000).catch(() => {});
          }, 60000);
          renewTimer?.unref?.();
        }
        return await fn();
      } finally {
        if (renewTimer) { clearInterval(renewTimer); renewTimer = null; }
        if (held) {
          held = false;
          await setVidsTabActive(tabId, false, 0).catch(() => {});
        }
      }
    }

    function connect() {
      // 嗅探导出时页面请求的 MP4 响应，记下 URL 兜底直下（只记地址，不读内容）。
      if (connected || !api) return;
      connected = true;
      if (api?.tabs?.onRemoved?.addListener) {
        try {
          api.tabs.onRemoved.addListener(tabId => {
            sniffed.delete(tabId);
            quotaSniffed.delete(tabId);
            exportMarks.delete(tabId);
            genRpcAt.delete(tabId);
            genRpcLogs.delete(tabId);
            tabWantAspect.delete(tabId);
            genRpcAspectBlocked.delete(tabId);
            genRpcWire.delete(tabId);
            workerTabs().delete(tabId);
            vidsOwnedTabIds.delete(tabId);
            for (const [cid, tid] of tabsByAccount.entries()) {
              if (tid === tabId) tabsByAccount.delete(cid);
            }
          });
        } catch (_) {}
      }
      if (api?.webRequest?.onHeadersReceived?.addListener) {
        try {
          api.webRequest.onHeadersReceived.addListener(d => {
            if (d.tabId == null || d.tabId < 0) return;
            const ct = (d.responseHeaders || []).find(h => /^content-type$/i.test(h.name))?.value || '';
            if (/^video\/(?:mp4|webm|quicktime)/i.test(ct) || /\.mp4(\?|$)/i.test(d.url) || /videoplayback/i.test(d.url)) {
              const list = sniffed.get(d.tabId) || [];
              if (!list.some(x => x.url === d.url)) list.push({ url: d.url, at: Date.now() });
              sniffed.set(d.tabId, list.slice(-12));
            }
          }, {
            urls: [
              'https://docs.google.com/*',
              'https://*.googlevideo.com/*',
              'https://*.googleusercontent.com/*',
              'https://storage.googleapis.com/*',
              'https://*.googleapis.com/*'
            ]
          }, ['responseHeaders']);
        } catch (_) {}
      }
      // 监听 Google Vids 生成 RPC 请求：
      // 1) 脱敏记录 /v1/genai/* POST 结构（零凭证/零提示词）；
      // 2) 发前网络防火墙：对活跃 Vids 工作标签的 /v1/genai/generate 校验 body[4][15][4] 比例枚举，
      //    若与目标比例不符（如目标 9:16 却发出 0=横屏）直接在请求发出前 cancel:true（0 秒扣费！）。
      if (api?.webRequest?.onBeforeRequest?.addListener) {
        try {
          api.webRequest.onBeforeRequest.addListener(d => {
            if (!d || typeof d.tabId !== 'number' || d.tabId < 0 || d.method !== 'POST') return {};
            const urlStr = String(d.url || '');
            if (/\/quotaSummary\b/i.test(urlStr)) return {};
            const now = Date.now();
            let path = '';
            try { path = new URL(urlStr).pathname; } catch (_) {}
            const body = summarizeSanitizedRpcBody(d.requestBody);
            const reqId = d.requestId != null ? String(d.requestId) : '';
            if (/\/v1\/genai\/generate\b/i.test(path) && tabWantAspect.has(d.tabId)) {
              const chk = inspectGenerateRpcAspect(d.requestBody, tabWantAspect.get(d.tabId));
              if (chk.known && chk.mismatch) {
                rememberAspectBlockedReq(reqId);
                genRpcAspectBlocked.set(d.tabId, { at: now, got: chk.rawEnum, want: chk.want, dur: chk.dur, path, reqId });
                const list = genRpcLogs.get(d.tabId) || [];
                list.push({ path, at: now, body, blocked: true, got: chk.rawEnum, want: chk.want });
                genRpcLogs.set(d.tabId, list.slice(-8));
                return { cancel: true };
              }
            }
            genRpcAt.set(d.tabId, now);
            const list = genRpcLogs.get(d.tabId) || [];
            list.push({ path, at: now, body, blocked: false });
            genRpcLogs.set(d.tabId, list.slice(-8));
            const isGenUrl = /\/generate\b/i.test(urlStr);
            const wire = getGenRpcWire(d.tabId);
            if (reqId) wire.inFlight.add(reqId);
            wire.startedAt = now;
            if (isGenUrl) {
              wire.finishedAt = 0;
              wire.httpStatus = 0;
              wire.netError = '';
              wire.errorClass = '';
              wire.refusalCode = '';
              wire.errorSnippet = '';
              wire.lastGenReqId = reqId;
              // 仅对 /generate 挂载响应流嗅探（绝对排除 /quotaSummary，避免与下方 quotaSummary filterResponseData 冲突）
              if (typeof api?.webRequest?.filterResponseData === 'function' && d.requestId != null) {
                try {
                  const filter = api.webRequest.filterResponseData(d.requestId);
                  const dec = typeof TextDecoder === 'function' ? new TextDecoder('utf-8') : null;
                  let respText = '';
                  const MAX_SNIFF = 65536;
                  filter.ondata = ev => {
                    try {
                      if (respText.length < MAX_SNIFF && ev?.data) {
                        let chunk = '';
                        if (typeof ev.data === 'string') {
                          chunk = ev.data;
                        } else if (dec) {
                          chunk = dec.decode(ev.data, { stream: true });
                        } else if (typeof ev.data.byteLength === 'number') {
                          const u8 = ArrayBuffer.isView(ev.data)
                            ? new Uint8Array(ev.data.buffer, ev.data.byteOffset, ev.data.byteLength)
                            : new Uint8Array(ev.data);
                          chunk = String.fromCharCode.apply(null, u8.subarray(0, Math.min(u8.length, MAX_SNIFF - respText.length)));
                        }
                        if (chunk) respText = (respText + chunk).slice(0, MAX_SNIFF);
                      }
                    } catch (_) {}
                    try { filter.write(ev.data); } catch (_) {}
                  };
                  filter.onstop = () => {
                    try {
                      if (dec && respText.length < MAX_SNIFF) {
                        respText = (respText + dec.decode()).slice(0, MAX_SNIFF);
                      }
                    } catch (_) {}
                    try { filter.close(); } catch (_) {}
                    try {
                      const curWire = genRpcWire.get(d.tabId);
                      if (curWire) {
                        if (reqId) curWire.inFlight.delete(reqId);
                        if (!curWire.lastGenReqId || !reqId || curWire.lastGenReqId === reqId) {
                          if (!curWire.finishedAt || curWire.finishedAt < now) curWire.finishedAt = Date.now();
                          const cls = classifyGenerateRpcResponse(respText);
                          if (cls.errorClass) {
                            if (!curWire.errorClass || curWire.errorClass === 'gen_failed') {
                              curWire.errorClass = cls.errorClass;
                            }
                            if (cls.refusalCode) curWire.refusalCode = cls.refusalCode;
                            if (cls.errorSnippet) curWire.errorSnippet = cls.errorSnippet;
                            if (cls.errorClass === 'blocked' && typeof curWire.wake === 'function') {
                              const wakeFn = curWire.wake;
                              curWire.wake = null;
                              try { wakeFn(); } catch (_) {}
                            }
                          }
                        }
                      }
                    } catch (_) {}
                  };
                  filter.onerror = () => { try { filter.close(); } catch (_) {} };
                } catch (_) {}
              }
            }
            return {};
          }, { urls: ['https://appsgenaiserver-pa.clients6.google.com/*'] }, ['blocking', 'requestBody']);
        } catch (_) {}
      }
      if (api?.webRequest?.onCompleted?.addListener) {
        try {
          api.webRequest.onCompleted.addListener(d => {
            if (!d || typeof d.tabId !== 'number' || d.tabId < 0) return;
            if (d.method && d.method !== 'POST') return;
            const urlStr = String(d.url || '');
            if (/\/quotaSummary\b/i.test(urlStr)) return;
            const reqId = d.requestId != null ? String(d.requestId) : '';
            if (reqId && aspectBlockedReqIds.delete(reqId)) return;
            const isGenUrl = /\/generate\b/i.test(urlStr);
            const wire = genRpcWire.get(d.tabId) || (isGenUrl ? getGenRpcWire(d.tabId) : null);
            if (!wire) return;
            if (reqId) wire.inFlight.delete(reqId);
            if (isGenUrl && wire.lastGenReqId && reqId && wire.lastGenReqId !== reqId) return;
            wire.finishedAt = Date.now();
            if (isGenUrl) {
              const sc = Number(d.statusCode) || 0;
              if (sc) wire.httpStatus = sc;
              if (sc === 429) wire.errorClass = 'quota';
              else if (sc === 401) wire.errorClass = 'login';
              else if (sc >= 400 && !wire.errorClass) wire.errorClass = 'gen_failed';
            }
          }, { urls: ['https://appsgenaiserver-pa.clients6.google.com/*'] });
        } catch (_) {}
      }
      if (api?.webRequest?.onErrorOccurred?.addListener) {
        try {
          api.webRequest.onErrorOccurred.addListener(d => {
            if (!d || typeof d.tabId !== 'number' || d.tabId < 0) return;
            if (d.method && d.method !== 'POST') return;
            const urlStr = String(d.url || '');
            if (/\/quotaSummary\b/i.test(urlStr)) return;
            const reqId = d.requestId != null ? String(d.requestId) : '';
            if (reqId && aspectBlockedReqIds.delete(reqId)) return;
            const blk = genRpcAspectBlocked.get(d.tabId);
            if (blk && ((reqId && blk.reqId === reqId) || (/ABORT/i.test(String(d.error || '')) && Date.now() - blk.at < 5000))) {
              return;
            }
            const isGenUrl = /\/generate\b/i.test(urlStr);
            const wire = genRpcWire.get(d.tabId) || (isGenUrl ? getGenRpcWire(d.tabId) : null);
            if (!wire) return;
            if (reqId) wire.inFlight.delete(reqId);
            if (isGenUrl && wire.lastGenReqId && reqId && wire.lastGenReqId !== reqId) return;
            wire.finishedAt = Date.now();
            if (isGenUrl) {
              wire.netError = String(d.error || 'network_error');
              if (!wire.errorClass) wire.errorClass = 'gen_failed';
              if (!wire.errorSnippet) wire.errorSnippet = sanitizeRpcErrorSnippet(wire.netError);
            }
          }, { urls: ['https://appsgenaiserver-pa.clients6.google.com/*'] });
        } catch (_) {}
      }
      // 拦截 Google Vids 配额接口请求头：
      // 1) tabId === -1（后台扩展 checkAccountFast）：按一次性 X-BAM-Vids-Tag 注入目标容器 Cookie + SAPISIDHASH + Origin/Referer + 捕获到的静态请求头；
      // 2) tabId >= 0（真实 Vids 标签）：只读缓存完整 quotaSummary URL、公开 client key（支持 ?key= 与 X-Goog-Api-Key 两种位置）及非敏感静态请求头（严禁存 Cookie/Authorization）。
      if (api?.webRequest?.onBeforeSendHeaders?.addListener) {
        try {
          api.webRequest.onBeforeSendHeaders.addListener(d => {
            const headers = Array.isArray(d.requestHeaders) ? d.requestHeaders.slice() : [];
            if (d.tabId === -1) {
              let tag = '';
              for (const h of headers) {
                if (String(h?.name || '').toLowerCase() === 'x-bam-vids-tag') {
                  tag = String(h.value || '').trim();
                  break;
                }
              }
              if (!tag) return {};
              const rec = pendingRpcAuth.get(tag);
              pendingRpcAuth.delete(tag);
              if (!rec || rec.exp < Date.now()) return {};
              const extraHeaders = rec.headers && typeof rec.headers === 'object' ? rec.headers : {};
              const strip = new Set([
                'x-bam-vids-tag', 'cookie', 'authorization', 'origin', 'referer',
                'x-origin', 'x-goog-authuser', 'x-goog-api-client', 'content-type',
                ...Object.keys(extraHeaders).map(k => k.toLowerCase())
              ]);
              const next = headers.filter(h => !strip.has(String(h?.name || '').toLowerCase()));
              const reqOrigin = rec.reqOrigin || QUOTA_RPC_ORIGIN;
              const xOrigin = rec.xOrigin || QUOTA_ORIGIN;
              const reqReferer = rec.referer || `${reqOrigin}/`;
              next.push(
                { name: 'Cookie', value: rec.cookieHeader },
                { name: 'Authorization', value: rec.authHeader },
                { name: 'Origin', value: reqOrigin },
                { name: 'Referer', value: reqReferer },
                { name: 'X-Origin', value: xOrigin }
              );
              let hasCt = false;
              let hasAuthUser = false;
              for (const [k, v] of Object.entries(extraHeaders)) {
                if (!v || !isSafeStaticHeader(k)) continue;
                const low = k.toLowerCase();
                if (low === 'content-type') hasCt = true;
                if (low === 'x-goog-authuser') hasAuthUser = true;
                next.push({ name: k, value: v });
              }
              if (!hasAuthUser) next.push({ name: 'X-Goog-AuthUser', value: rec.authUser || '0' });
              if (!hasCt) next.push({ name: 'Content-Type', value: rec.contentType || 'application/json+protobuf' });
              if (rec.apiClient && !Object.keys(extraHeaders).some(k => k.toLowerCase() === 'x-goog-api-client')) {
                next.push({ name: 'X-Goog-Api-Client', value: rec.apiClient });
              }
              return { requestHeaders: next };
            }
            if (typeof d.tabId === 'number' && d.tabId >= 0 && d.method === 'POST') {
              try {
                const u = new URL(d.url);
                const getH = name => headers.find(h => String(h?.name || '').toLowerCase() === name)?.value || '';
                const keyFromQuery = u.searchParams.get('key') || '';
                const keyFromHeader = getH('x-goog-api-key') || '';
                const key = /^AIza[0-9A-Za-z_-]{20,}$/.test(keyFromQuery)
                  ? keyFromQuery
                  : (/^AIza[0-9A-Za-z_-]{20,}$/.test(keyFromHeader) ? keyFromHeader : '');
                const capturedHeaders = {};
                for (const h of headers) {
                  if (h?.name && typeof h.value === 'string' && h.value && isSafeStaticHeader(h.name)) {
                    capturedHeaders[h.name] = h.value;
                  }
                }
                const observedReqOrigin = getH('origin') || QUOTA_RPC_ORIGIN;
                const observedXOrigin = getH('x-origin') || QUOTA_ORIGIN;
                const observedReferer = getH('referer') || `${observedReqOrigin}/`;
                saveRpcCfg({
                  captured: true,
                  url: d.url,
                  ...(key ? { key } : {}),
                  reqOrigin: /^https:\/\//.test(observedReqOrigin) ? observedReqOrigin : QUOTA_RPC_ORIGIN,
                  xOrigin: /^https:\/\//.test(observedXOrigin) ? observedXOrigin : QUOTA_ORIGIN,
                  referer: /^https:\/\//.test(observedReferer) ? observedReferer : `${QUOTA_RPC_ORIGIN}/`,
                  contentType: getH('content-type') || 'application/json+protobuf',
                  apiClient: getH('x-goog-api-client') || '',
                  authUser: getH('x-goog-authuser') || '0',
                  headers: capturedHeaders
                });
              } catch (_) {}
            }
            return {};
          }, { urls: ['https://appsgenaiserver-pa.clients6.google.com/v1/genai/quotaSummary*'] }, ['blocking', 'requestHeaders']);
          // 一次性容器 Cookie 注入：仅响应后台扩展 fetchMediaInMemoryWithCookies（tabId === -1 + X-BAM-Vids-Media-Tag）
          api.webRequest.onBeforeSendHeaders.addListener(d => {
            if (d.tabId !== -1) return {};
            const headers = Array.isArray(d.requestHeaders) ? d.requestHeaders.slice() : [];
            let tag = '';
            for (const h of headers) {
              if (String(h?.name || '').toLowerCase() === 'x-bam-vids-media-tag') {
                tag = String(h.value || '').trim();
                break;
              }
            }
            if (!tag) return {};
            const rec = pendingMediaAuth.get(tag);
            pendingMediaAuth.delete(tag);
            if (!rec || rec.exp < Date.now()) return {};
            const strip = new Set(['x-bam-vids-media-tag', 'cookie', 'referer']);
            const next = headers.filter(h => !strip.has(String(h?.name || '').toLowerCase()));
            if (rec.cookieHeader) next.push({ name: 'Cookie', value: rec.cookieHeader });
            if (rec.referer) next.push({ name: 'Referer', value: rec.referer });
            return { requestHeaders: next };
          }, {
            urls: [
              'https://*.usercontent.google.com/*',
              'https://*.googleusercontent.com/*',
              'https://*.googlevideo.com/*',
              'https://docs.google.com/*'
            ]
          }, ['blocking', 'requestHeaders']);
        } catch (_) {}
      }
      // 拦截 Google Vids 配额接口 POST appsgenaiserver-pa.clients6.google.com/v1/genai/quotaSummary
      if (api?.webRequest?.onBeforeRequest?.addListener && typeof api.webRequest.filterResponseData === 'function') {
        try {
          api.webRequest.onBeforeRequest.addListener(d => {
            if (d.tabId == null || d.tabId < 0 || d.method !== 'POST') return;
            // O1：RPC 配置已捕获且当前无标签页兜底配额检测时，跳过冗余字节流拷贝缓冲
            if (rpcCfg.captured && tabQuotaCheckDepth <= 0) return;
            let reqBody = '';
            try {
              const raw = d.requestBody?.raw?.[0]?.bytes;
              if (raw) reqBody = new TextDecoder('utf-8').decode(new Uint8Array(raw)).slice(0, 600);
            } catch (_) {}
            try {
              const filter = api.webRequest.filterResponseData(d.requestId);
              const chunks = [];
              filter.ondata = ev => {
                chunks.push(new Uint8Array(ev.data));
                filter.write(ev.data);
              };
              filter.onstop = () => {
                filter.close();
                try {
                  let len = 0;
                  for (const c of chunks) len += c.length;
                  const merged = new Uint8Array(len);
                  let off = 0;
                  for (const c of chunks) { merged.set(c, off); off += c.length; }
                  const respText = new TextDecoder('utf-8').decode(merged).slice(0, 1200);
                  const arr = quotaSniffed.get(d.tabId) || [];
                  arr.push({ reqBody, respText, at: Date.now() });
                  quotaSniffed.set(d.tabId, arr.slice(-5));
                } catch (_) {}
              };
              filter.onerror = () => { try { filter.close(); } catch (_) {} };
            } catch (_) {}
          }, { urls: ['https://appsgenaiserver-pa.clients6.google.com/v1/genai/quotaSummary*'] }, ['blocking', 'requestBody']);
        } catch (_) {}
      }
    }

    async function inject(tabId, phase, extra = {}) {
      // I14：注入前校验标签域名，只往 docs.google.com/videos 注入；
      // 若标签仍在加载/跳转（about:blank 或 loading），先短等最多 8 秒落地；
      // 登录跳转页（accounts.google.com）直接返回 signedOut，不再 executeScript 避免触发 Missing host permission。
      let tab = await api.tabs.get(tabId).catch(() => null);
      let url = tab?.url || '';
      if (!isVidsUrl(url) && !isLoginUrl(url)) {
        const waitEnd = Date.now() + 8000;
        while (Date.now() < waitEnd) {
          await sleep(400);
          tab = await api.tabs.get(tabId).catch(() => null);
          url = tab?.url || '';
          if (isVidsUrl(url) || isLoginUrl(url)) break;
          if (tab && tab.status === 'complete' && url && url !== 'about:blank' && !/google\.com\/(ServiceLogin|v3\/signin|accounts)/i.test(url)) break;
        }
      }
      const isVids = isVidsUrl(url);
      const isLogin = isLoginUrl(url);
      if (isLogin) {
        return { ok: false, signedIn: false, signedOut: true, error: '未登录 Google 账号' };
      }
      if (!isVids) {
        throw Error(`工作标签不在 Google Vids 页面（当前：${url.slice(0, 60) || '空'}），已停止注入`);
      }
      const limit = PHASE_LIMIT[phase] ?? 60000;
      const state = { step: 0 };
      const runPhase = injectNow(tabId, phase, extra, state);
      let timer;
      try {
        return await Promise.race([runPhase, new Promise((_, rej) => {
          timer = setTimeout(() => {
            const err = Error(`页面没有响应（${phase} 超过 ${limit / 1000} 秒）`);
            if ((phase === 'clickGenerate' || phase === 'clickRetry') && state.step >= 2) err.maybeClicked = true;
            rej(err);
          }, limit);
        })]);
      } finally { clearTimeout(timer); }
    }

    async function injectNow(tabId, phase, extra, state) {
      const transient = e => /host permission|about:blank|frame not found|no matching message handler|message manager disconnected|actor .* destroyed|unexpected error/i.test(String((e && e.message) || e));
      const optsCode = `window.__bamVidsOpts=${JSON.stringify({ phase, ...extra })};`;
      for (let n = 0; ; n++) {
        state.step = 0;
        try {
          const curT = await api.tabs.get(tabId).catch(() => null);
          if (curT && !isVidsUrl(curT.url) && !isLoginUrl(curT.url) && n < 5) {
            await waitLoaded(tabId, 10000);
          }
          await api.tabs.executeScript(tabId, { file: '/src/vids-page-lib.js' }); state.step = 1;
          await api.tabs.executeScript(tabId, { code: optsCode }); state.step = 2;
          const [result] = await api.tabs.executeScript(tabId, { file: '/src/vids-submit.js' });
          if (result && result.error === '页面助手未加载' && n < 5) { await sleep(2000); continue; }
          return result;
        } catch (e) {
          // clickGenerate / clickRetry 已进入页面脚本后绝不重试：可能已经点了生成/重试。
          if (((phase === 'clickGenerate' || phase === 'clickRetry') && state.step >= 2) || n >= 5 || !transient(e)) throw e;
          await sleep(2000);
        }
      }
    }

    async function waitLoaded(tabId, ms = 60000) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const t = await api.tabs.get(tabId).catch(() => null);
        if (!t) return null;
        if (t.status === 'complete' && /^https:/.test(t.url || '')) return t;
        await sleep(600);
      }
      return api.tabs.get(tabId).catch(() => null);
    }

    async function hostWindow() {
      const w = await api.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
      if (w && w.type === 'normal' && !w.incognito) return w.id;
      const all = await api.windows.getAll({ windowTypes: ['normal'] }).catch(() => []);
      return all.find(x => !x.incognito)?.id;
    }

    async function workerTab(cookieStoreId, visible) {
      let tab = null;
      const known = tabsByAccount.get(cookieStoreId);
      if (known != null) {
        tab = await api.tabs.get(known).catch(() => null);
        if (tab && tab.cookieStoreId !== cookieStoreId) tab = null;
      }
      if (!tab) {
        const windowId = await hostWindow();
        tab = await api.tabs.create({
          ...(windowId != null ? { windowId } : {}),
          url: CREATE_URL,
          cookieStoreId,
          active: false
        });
        tabsByAccount.set(cookieStoreId, tab.id);
        workerTabs().add(tab.id);
        vidsOwnedTabIds.add(tab.id);
        if (api.sessions?.setTabValue) api.sessions.setTabValue(tab.id, 'bamWorker', '1').catch(() => {});
      } else {
        await api.tabs.update(tab.id, { url: CREATE_URL, active: false }).catch(() => {});
      }
      if (api.tabs.hide) await api.tabs.hide([tab.id]).catch(() => {});
      Promise.resolve(api.tabs.update?.(tab.id, { autoDiscardable: false })).catch(() => {});
      sniffed.delete(tab.id);
      genRpcAt.delete(tab.id);
      genRpcLogs.delete(tab.id);
      tabWantAspect.delete(tab.id);
      genRpcAspectBlocked.delete(tab.id);
      genRpcWire.delete(tab.id);
      const loaded = await waitLoaded(tab.id);
      if (!loaded) throw Error('工作标签被关闭');
      await sleep(2500); // 编辑器/重定向还要再稳定一会儿
      return (await waitLoaded(tab.id, 15000)) || loaded;
    }

    async function closeTab(cookieStoreId) {
      const id = tabsByAccount.get(cookieStoreId);
      tabsByAccount.delete(cookieStoreId);
      if (id != null) {
        workerTabs().delete(id);
        vidsOwnedTabIds.delete(id);
        sniffed.delete(id);
        quotaSniffed.delete(id);
        exportMarks.delete(id);
        genRpcAt.delete(id);
        genRpcLogs.delete(id);
        tabWantAspect.delete(id);
        genRpcAspectBlocked.delete(id);
        genRpcWire.delete(id);
        await api.tabs.remove(id).catch(() => {});
      }
    }

    async function closeAllTabs() {
      let closed = 0;
      const entries = [...tabsByAccount.entries()];
      for (const [cid, tid] of entries) {
        const curTab = await api.tabs.get(tid).catch(() => null);
        if (curTab && curTab.active === true && !curTab.hidden) {
          tabsByAccount.delete(cid);
          workerTabs().delete(tid);
          vidsOwnedTabIds.delete(tid);
          continue;
        }
        await closeTab(cid).catch(() => {});
        closed++;
      }
      for (const tid of [...vidsOwnedTabIds]) {
        const curTab = await api.tabs.get(tid).catch(() => null);
        workerTabs().delete(tid);
        vidsOwnedTabIds.delete(tid);
        if (curTab && !(curTab.active === true && !curTab.hidden)) {
          await api.tabs.remove(tid).catch(() => {});
          closed++;
        }
      }
      return { ok: true, closed };
    }

    async function showTab(cookieStoreId, docUrl) {
      const wantDoc = /^https:\/\/docs\.google\.com\/videos\//.test(docUrl || '') ? docUrl : '';
      const id = tabsByAccount.get(cookieStoreId);
      const tab = id != null ? await api.tabs.get(id).catch(() => null) : null;
      if (tab) {
        if (api.tabs.show) await api.tabs.show([tab.id]).catch(() => {});
        await api.tabs.update(tab.id, {
          active: true,
          ...(wantDoc && !(tab.url || '').startsWith(wantDoc.split('#')[0]) ? { url: wantDoc } : {})
        }).catch(() => {});
        await api.windows.update(tab.windowId, { focused: true }).catch(() => {});
        return tab.id;
      }
      const tabs = await api.tabs.query({ cookieStoreId }).catch(() => []);
      const hit = tabs.find(t => /^https:\/\/docs\.google\.com\/videos/.test(t.url || ''));
      if (hit) {
        if (api.tabs.show) await api.tabs.show([hit.id]).catch(() => {});
        await api.tabs.update(hit.id, { active: true }).catch(() => {});
        await api.windows.update(hit.windowId, { focused: true }).catch(() => {});
        return hit.id;
      }
      const w = await api.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
      const t = await api.tabs.create({
        url: wantDoc || 'https://docs.google.com/videos/',
        cookieStoreId,
        active: true,
        ...(w ? { windowId: w.id } : {})
      });
      await api.windows.update(t.windowId, { focused: true }).catch(() => {});
      return t.id;
    }

    // 纯接口极速配额体检（~1 秒，不新建任何空白 Vids 文档）：
    // 1) 从容器读取 Google Cookie，无 SID/SAPISID 立即判 signedOut；
    // 2) 计算 SAPISIDHASH 并通过 webRequest.onBeforeSendHeaders 一次性注入容器 Cookie/Header，
    //    直调 POST appsgenaiserver-pa.clients6.google.com/v1/genai/quotaSummary?key=...；
    // 3) 若尚未缓存公开 client key 或接口异常，返回 { ok: false, fallback: true } 由 checkAccount 无缝回退标签页探测。
    async function checkAccountFast(cookieStoreId) {
      if (!cookieStoreId) {
        return { ok: false, error: '缺少账号容器 ID' };
      }
      connect();
      await loadRpcCfg();
      if (!api?.cookies?.getAll) {
        return { ok: false, fallback: true, reason: 'no_cookies_api' };
      }
      const cookies = await api.cookies.getAll({
        url: QUOTA_RPC_URL,
        storeId: cookieStoreId
      }).catch(() => null);
      if (!Array.isArray(cookies)) {
        return { ok: false, fallback: true, reason: 'cookies_read_failed' };
      }
      const cookieMap = new Map();
      // 优先未分区（!partitionKey）的 .google.com 主会话 Cookie，防 dFPI 分区 Cookie 覆盖主登录态
      for (const c of cookies) {
        if (!c || !c.name || !c.value) continue;
        if (!cookieMap.has(c.name) || !c.partitionKey) {
          cookieMap.set(c.name, c.value);
        }
      }
      const hasAuthCookie = ['SAPISID', '__Secure-3PAPISID', '__Secure-1PAPISID', 'SID', '__Secure-1PSID', '__Secure-3PSID']
        .some(k => !!cookieMap.get(k));
      if (!hasAuthCookie) {
        return { ok: true, signedIn: false, state: 'signedOut', via: 'rpc' };
      }
      const hasSapisid = !!(cookieMap.get('SAPISID') || cookieMap.get('__Secure-3PAPISID') || cookieMap.get('__Secure-1PAPISID'));
      if (!hasSapisid) {
        return { ok: false, fallback: true, reason: 'no_sapisid' };
      }
      const hasRpcTarget = () => !!(rpcCfg.captured && (rpcCfg.url || rpcCfg.key || rpcCfg.headers?.['x-goog-api-key'] || rpcCfg.headers?.['X-Goog-Api-Key']));
      if (!hasRpcTarget() && keyDiscoveryInFlight) {
        await waitForRpcKey(15000);
      }
      if (!hasRpcTarget()) {
        return { ok: false, fallback: true, reason: 'missing_rpc_cfg' };
      }
      const reqOrigin = rpcCfg.reqOrigin || QUOTA_RPC_ORIGIN;
      const xOrigin = rpcCfg.xOrigin || QUOTA_ORIGIN;
      const reqReferer = rpcCfg.referer || `${reqOrigin}/`;
      let authHeader = '';
      try {
        authHeader = await buildSapisidAuthHeader(cookieMap, xOrigin);
      } catch (_) {
        return { ok: false, fallback: true, reason: 'sapisid_hash_failed' };
      }
      if (!authHeader) {
        return { ok: false, fallback: true, reason: 'empty_auth_header' };
      }
      const cookieHeader = Array.from(cookieMap.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
      const tag = `vids_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      const contentType = rpcCfg.contentType || 'application/json+protobuf';
      pendingRpcAuth.set(tag, {
        cookieHeader,
        authHeader,
        reqOrigin,
        xOrigin,
        referer: reqReferer,
        contentType,
        apiClient: rpcCfg.apiClient || '',
        authUser: rpcCfg.authUser || '0',
        headers: { ...(rpcCfg.headers || {}) },
        exp: Date.now() + 20000
      });
      try {
        const url = rpcCfg.url || `${QUOTA_RPC_URL}?key=${encodeURIComponent(rpcCfg.key)}`;
        const resp = await fetch(url, {
          method: 'POST',
          credentials: 'omit',
          headers: {
            'Content-Type': contentType,
            'X-BAM-Vids-Tag': tag
          },
          body: QUOTA_RPC_BODY,
          signal: AbortSignal.timeout(12000)
        });
        const text = await resp.text().catch(() => '');
        if (!resp.ok) {
          if ((resp.status === 400 || resp.status === 403) && /API_KEY_INVALID|API key not valid/i.test(text)) {
            saveRpcCfg({ captured: false, key: '', url: '' });
          }
          const snippet = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 140);
          return { ok: false, fallback: true, reason: `http_${resp.status}${snippet ? `: ${snippet}` : ''}` };
        }
        const parsed = parseQuotaSummaryResponse(text);
        if (!parsed) {
          const snippet = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
          return { ok: false, fallback: true, reason: `parse_failed${snippet ? `: ${snippet}` : ''}` };
        }
        return {
          ok: true,
          signedIn: true,
          noAccess: false,
          remainingSeconds: parsed.remainingSeconds,
          limitSeconds: parsed.limitSeconds,
          usedSeconds: parsed.usedSeconds,
          resetAt: parsed.resetAt,
          quotaExhausted: parsed.quotaExhausted,
          serverQuotaText: parsed.serverQuotaText,
          state: parsed.quotaExhausted ? 'quota' : 'healthy',
          via: 'rpc'
        };
      } catch (e) {
        return { ok: false, fallback: true, reason: String((e && e.message) || e) };
      } finally {
        pendingRpcAuth.delete(tag);
      }
    }

    // 标签页兜底体检：隐藏容器标签打开 docs.google.com/videos/create，同时解析 quotaSniffed RPC JSON 与 QuotaInfoIconButton DOM。
    async function checkAccountTab(cookieStoreId) {
      if (!cookieStoreId) {
        return { ok: false, error: '缺少账号容器 ID' };
      }
      connect();
      const startedDiscovery = !rpcCfg.captured && !keyDiscoveryInFlight;
      if (startedDiscovery) keyDiscoveryInFlight = true;
      tabQuotaCheckDepth++;
      try {
        const tab = await workerTab(cookieStoreId, false);
        return await withVidsTabActiveGuard(tab.id, async () => {
        const url = tab?.url || '';
        if (isLoginUrl(url)) {
          return { ok: true, signedIn: false, state: 'signedOut', via: 'dom' };
        }
        if (!isVidsUrl(url)) {
          const isMarketing = /workspace\.google\.com/i.test(url);
          return {
            ok: true,
            signedIn: isMarketing,
            quotaExhausted: false,
            remainingSeconds: null,
            limitSeconds: null,
            usedSeconds: null,
            resetAt: null,
            serverQuotaText: '',
            noAccess: isMarketing,
            via: 'dom',
            error: isMarketing ? '当前账号无 Google Vids 使用权限' : `页面跳转到非 Vids 地址（${url.slice(0, 80)}）`,
            state: isMarketing ? 'unusable' : 'signedOut'
          };
        }
        const res = await inject(tab.id, 'probe');
        if (!res || res.ok === false) {
          if (res?.code === 'login' || res?.signedIn === false) {
            return { ok: true, signedIn: false, state: 'signedOut', via: 'dom' };
          }
          if (res?.noAccess || res?.code === 'unusable') {
            return {
              ok: true,
              signedIn: true,
              quotaExhausted: false,
              remainingSeconds: null,
              limitSeconds: null,
              usedSeconds: null,
              resetAt: null,
              serverQuotaText: String(res?.serverQuotaText || ''),
              noAccess: true,
              via: 'dom',
              error: String(res?.error || '当前账号无 Google Vids 使用权限'),
              state: 'unusable'
            };
          }
          return { ok: false, error: String(res?.error || '检测 Google Vids 状态失败') };
        }
        const signedIn = res.signedIn !== undefined ? !!res.signedIn : res.kind !== 'login';
        const noAccess = !!res.noAccess;
        const rpcParsed = extractQuotaFromSniffed(quotaSniffed.get(tab.id));
        const domRemainingSeconds = typeof res.remainingSeconds === 'number' && Number.isFinite(res.remainingSeconds)
          ? res.remainingSeconds
          : null;
        const remainingSeconds = rpcParsed ? rpcParsed.remainingSeconds : domRemainingSeconds;
        const limitSeconds = rpcParsed ? rpcParsed.limitSeconds : null;
        const usedSeconds = rpcParsed ? rpcParsed.usedSeconds : null;
        const resetAt = rpcParsed ? rpcParsed.resetAt : null;
        const quotaExhausted = !!res.quotaExhausted
          || (rpcParsed ? rpcParsed.quotaExhausted : false)
          || (signedIn && !noAccess && remainingSeconds != null && remainingSeconds < MIN_VIABLE_SECONDS);
        const serverQuotaText = (rpcParsed && rpcParsed.serverQuotaText) || String(res.serverQuotaText || '');
        const error = res.error ? String(res.error) : '';
        const state = !signedIn ? 'signedOut'
          : noAccess ? 'unusable'
          : quotaExhausted ? 'quota'
          : 'healthy';
        return {
          ok: true,
          signedIn,
          quotaExhausted,
          remainingSeconds,
          limitSeconds,
          usedSeconds,
          resetAt,
          serverQuotaText,
          noAccess,
          via: rpcParsed ? 'tab-rpc' : 'dom',
          ...(error ? { error } : {}),
          state
        };
        });
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) };
      } finally {
        tabQuotaCheckDepth = Math.max(0, tabQuotaCheckDepth - 1);
        if (startedDiscovery) {
          keyDiscoveryInFlight = false;
          if (!rpcCfg.captured && rpcKeyWaiters.size) {
            for (const resolve of [...rpcKeyWaiters]) {
              rpcKeyWaiters.delete(resolve);
              try { resolve(''); } catch (_) {}
            }
          }
        }
        await closeTab(cookieStoreId).catch(() => {});
      }
    }

    // 账号体检：优先走 ~1 秒纯接口 checkAccountFast；失败时无缝回退隐藏标签页探测并透传 fastFallbackReason。
    async function checkAccount(cookieStoreId) {
      if (!cookieStoreId) {
        return { ok: false, error: '缺少账号容器 ID' };
      }
      const fast = await checkAccountFast(cookieStoreId);
      if (fast && fast.ok === true) return fast;
      const tabRes = await checkAccountTab(cookieStoreId);
      if (tabRes && typeof tabRes === 'object' && fast?.reason) {
        tabRes.fastFallbackReason = String(fast.reason);
      }
      return tabRes;
    }

    // I6：https 直链落盘前 Range 读前 16 字节验 MP4 ftyp 头；读不到头（需登录态等）不误杀，
    // 明确读到且不是 ftyp 才拒绝认领。
    async function verifyMp4Url(url) {
      try {
        const r = await fetch(url, { headers: { Range: 'bytes=0-15' }, credentials: 'omit', signal: AbortSignal.timeout(15000) });
        if (!r.ok && r.status !== 206) return null;
        const buf = new Uint8Array(await r.arrayBuffer());
        return isMp4Head(buf.subarray(0, 16));
      } catch (_) { return null; }
    }

    async function downloadOnce(url, filename, cookieStoreId) {
      const runDownload = async () => {
        const safeName = safeRel(filename);
        if (/^https:/.test(url || '')) {
          const headOk = await verifyMp4Url(url);
          if (headOk === false) return { ok: false, error: '下载地址返回的不是 MP4 视频（文件头校验失败），未认领' };
        }
        let id;
        try {
          id = await api.downloads.download({ url, filename: safeName, cookieStoreId, conflictAction: 'uniquify', saveAs: false });
          claimedDownloads.add(id);
        } catch (e) { return { ok: false, error: '无法开始下载：' + (e.message || e) }; }
        for (let i = 0; i < 600; i++) {
          const [d] = await api.downloads.search({ id }).catch(() => []);
          if (d && d.state === 'complete') {
            const bytes = d.fileSize || d.bytesReceived || 0;
            // I6：MIME 不再短路放行——video/* 直接过，octet-stream 必须同时是 .mp4 文件名
            if (!/^video\//i.test(d.mime || '') && !(/application\/octet-stream/i.test(d.mime || '') && /\.mp4$/i.test(d.filename || ''))) {
              await api.downloads.removeFile(id).catch(() => {});
              await api.downloads.erase({ id }).catch(() => {});
              return { ok: false, error: `下载到的不是视频（${d.mime || '未知类型'}），已删除` };
            }
            if (bytes < MIN_VIDEO_BYTES) {
              await api.downloads.removeFile(id).catch(() => {});
              await api.downloads.erase({ id }).catch(() => {});
              return { ok: false, error: `下载的文件只有 ${bytes} 字节，不是完整视频` };
            }
            claimedDownloads.delete(id);
            return { ok: true, file: d.filename, bytes, downloadId: id, ...(/^https:\/\//i.test(url || '') ? { videoUrl: url } : {}) };
          }
          if (d && d.state === 'interrupted') {
            claimedDownloads.delete(id);
            await api.downloads.erase({ id }).catch(() => {});
            return { ok: false, error: '下载中断：' + d.error };
          }
          await sleep(1000);
        }
        claimedDownloads.delete(id);
        await api.downloads.cancel(id).catch(() => {});
        return { ok: false, error: '下载超过 10 分钟未完成' };
      };
      if (/^https?:/i.test(url || '') && root.BAMDownloadGate && typeof root.BAMDownloadGate.run === 'function') {
        return await root.BAMDownloadGate.run(runDownload);
      }
      return await runDownload();
    }

    // 把页面自己触发的下载改名落盘：https 直链取消原下载后按任务名重下；
    // blob 读出字节再存；都失败就保留原文件（名字不对但视频在）。
    async function adoptDownload(item, filename, cookieStoreId, tabId, opts = {}) {
      try { return await adoptDownloadInner(item, filename, cookieStoreId, tabId, opts); }
      finally { claimedDownloads.delete(item.id); } // I23：认领记录终态清理
    }

    async function adoptDownloadInner(item, filename, cookieStoreId, tabId, opts = {}) {
      if (/^https:/.test(item.url || '')) {
        await api.downloads.cancel(item.id).catch(() => {});
        await api.downloads.removeFile(item.id).catch(() => {});
        await api.downloads.erase({ id: item.id }).catch(() => {});
        return downloadOnce(item.url, filename, cookieStoreId);
      }
      if (/^blob:/.test(item.url || '')) {
        const [res] = await api.tabs.executeScript(tabId, { code: `(async () => {
          try {
            const W = window.wrappedJSObject || window, url = ${JSON.stringify(item.url)};
            const resp = await W.fetch(url);
            if (!resp.ok) return { error: 'HTTP ' + resp.status };
            const blob = await resp.blob();
            if (blob.size > ${MAX_BLOB_BYTES}) return { error: 'blob 超过 300MB 上限', tooBig: true, size: blob.size };
            const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
            if (!(head.length >= 12 && String.fromCharCode(head[4], head[5], head[6], head[7]) === 'ftyp')) return { error: 'blob 不是 MP4（文件头校验失败）' };
            const dataUrl = await new Promise((ok, fail) => { const fr = new W.FileReader();
              fr.addEventListener('load', () => ok(String(fr.result))); fr.addEventListener('error', () => fail(new Error('FileReader 失败'))); fr.readAsDataURL(blob); });
            return { b64: dataUrl.slice(dataUrl.indexOf(',') + 1) };
          } catch (e) { return { error: String(e && e.message || e) }; }
        })();` }).catch(e => [{ error: String(e.message || e) }]);
        if (res?.tooBig) {
          // I7：超限不读入后台，保留浏览器自己的原下载（下方等待完成路径），不取消不删除
        } else if (res?.b64 && res.b64.length <= MAX_BLOB_BYTES * 1.4) {
          const bin = atob(res.b64), bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          if (bytes.byteLength >= MIN_VIDEO_BYTES && isMp4Head(bytes.subarray(0, 16))) {
            const url = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
            const r = await downloadOnce(url, filename, cookieStoreId);
            setTimeout(() => URL.revokeObjectURL(url), 60000);
            if (r.ok) {
              await api.downloads.cancel(item.id).catch(() => {});
              for (let i = 0; i < 30; i++) {
                const [d] = await api.downloads.search({ id: item.id }).catch(() => []);
                if (!d || d.state !== 'in_progress') break;
                await sleep(200);
              }
              await api.downloads.removeFile(item.id).catch(() => {});
              await api.downloads.erase({ id: item.id }).catch(() => {});
              if (opts?.needBase64 && res.b64 && res.b64.length <= MAX_CLOUD_BASE64_BYTES) {
                return { ...r, base64Data: res.b64 };
              }
              return r;
            }
          }
        }
      }
      for (let i = 0; i < 600; i++) {
        const [d] = await api.downloads.search({ id: item.id }).catch(() => []);
        if (d?.state === 'complete') {
          const bytes = d.fileSize || d.bytesReceived || 0;
          if (bytes < MIN_VIDEO_BYTES) return { ok: false, error: `导出的文件只有 ${bytes} 字节，不是完整视频` };
          return { ok: true, file: d.filename, bytes, downloadId: item.id, keptName: true };
        }
        if (d?.state === 'interrupted') return { ok: false, error: '导出下载中断：' + d.error };
        await sleep(1000);
      }
      return { ok: false, error: '导出下载超时' };
    }

    const fail = (stage, error, extra = {}) => ({ ok: false, stage, error: `${stage}：${error}`, ...extra });

    // opts: { task, cookieStoreId, filename, images, visible, hooks:{onStage,onClicked,shouldStop,log} }
    function bytesToBase64(uint8) {
      const CHUNK = 0x8000;
      const parts = [];
      for (let i = 0; i < uint8.length; i += CHUNK) {
        parts.push(String.fromCharCode.apply(null, uint8.subarray(i, i + CHUNK)));
      }
      return btoa(parts.join(''));
    }

    // 零落盘内存拉取带容器 Cookie 鉴权的 Google Vids 视频（用于 deliveryMode='cloud'/'both' 直推 Muse 云端）
    async function fetchMediaInMemoryWithCookies(startUrl, cookieStoreId) {
      if (!startUrl || typeof startUrl !== 'string') {
        return { ok: false, error: '无法使用容器 Cookie 内存拉取' };
      }
      let curUrl = startUrl;
      for (let hop = 0; hop < 6; hop++) {
        if (/^https:\/\/accounts\.google\.com\//i.test(curUrl)) {
          return { ok: false, error: '容器登录态已失效（重定向到登录页）' };
        }
        if (!isAllowedVidsMediaUrl(curUrl)) {
          return { ok: false, error: '安全拦截：非 Google 视频媒体域名重定向' };
        }
        if (!api?.cookies?.getAll) {
          return { ok: false, error: '无法使用容器 Cookie 内存拉取' };
        }
        const cookies = await api.cookies.getAll({ url: curUrl, storeId: cookieStoreId }).catch(() => []);
        const cookieHeader = cookies.map(c => `${c.name}=${c.value}`).join('; ');
        const tag = `vm_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
        pendingMediaAuth.set(tag, { cookieHeader, referer: 'https://docs.google.com/', exp: Date.now() + 60000 });
        const ac = typeof AbortController === 'function' ? new AbortController() : null;
        const abortTimer = ac ? setTimeout(() => {
          try { ac.abort(new Error('媒体拉取超时（45s）')); } catch (_) { try { ac.abort(); } catch (__) {} }
        }, 45000) : null;
        abortTimer?.unref?.();
        try {
          let resp;
          try {
            resp = await fetch(curUrl, {
              method: 'GET',
              redirect: 'manual',
              credentials: 'omit',
              headers: { 'X-BAM-Vids-Media-Tag': tag },
              ...(ac ? { signal: ac.signal } : {})
            });
          } finally {
            pendingMediaAuth.delete(tag);
          }
          if (resp.status >= 300 && resp.status < 400) {
            const loc = resp.headers.get('location') || '';
            if (!loc) return { ok: false, error: `重定向缺少 Location（HTTP ${resp.status}）` };
            let nextUrl = '';
            try {
              nextUrl = new URL(loc, curUrl).toString();
            } catch (_) {
              return { ok: false, error: '安全拦截：非 Google 视频媒体域名重定向' };
            }
            if (!/^https:\/\/accounts\.google\.com\//i.test(nextUrl) && !isAllowedVidsMediaUrl(nextUrl)) {
              return { ok: false, error: '安全拦截：非 Google 视频媒体域名重定向' };
            }
            curUrl = nextUrl;
            continue;
          }
          if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}` };
          const ct = String(resp.headers.get('content-type') || '').toLowerCase();
          if (ct.includes('text/html')) return { ok: false, error: '返回了 HTML 页面而非视频流' };
          const lenHdr = Number(resp.headers.get('content-length') || 0);
          if (lenHdr > MAX_CLOUD_BASE64_BYTES) return { ok: false, error: `视频体积 ${Math.round(lenHdr / 1048576)}MB 超过云端直传上限` };
          const buf = await resp.arrayBuffer();
          const bytes = new Uint8Array(buf);
          if (bytes.byteLength < MIN_VIDEO_BYTES) return { ok: false, error: `视频体积异常（${bytes.byteLength} B）` };
          if (bytes.byteLength > MAX_CLOUD_BASE64_BYTES) return { ok: false, error: '视频体积超过云端直传上限' };
          if (!isMp4Head(bytes.subarray(0, 16))) return { ok: false, error: '非 MP4 文件头' };
          return { ok: true, bytes };
        } catch (e) {
          return { ok: false, error: ac?.signal?.aborted ? '媒体拉取超时（45s）' : String(e?.message || e) };
        } finally {
          if (abortTimer != null) clearTimeout(abortTimer);
          pendingMediaAuth.delete(tag);
        }
      }
      return { ok: false, error: '重定向次数过多' };
    }

    async function run(opts) {
      connect();
      const { task, cookieStoreId, filename, images = [], hooks = {} } = opts;
      const onStage = s => { try { hooks.onStage && hooks.onStage(s); } catch (_) {} };
      const log = (lvl, msg) => { try { hooks.log && hooks.log(lvl, msg); } catch (_) {} };
      const stop = () => { try { return hooks.shouldStop ? hooks.shouldStop() : null; } catch (_) { return null; } };
      let clicked = false;
      let tab = null;
      try {
        onStage('打开 Vids 新建文档');
        tab = await workerTab(cookieStoreId, !!opts.visible);
        if (isLoginUrl(tab?.url)) {
          return fail('准备生成', '这个账号在 Vids 是未登录状态', { code: 'login', clicked: false });
        }
        const prepOpts = {
          mode: task.mode, aspect: task.aspect, durationSec: task.durationSec,
          resolution: task.resolution, prompt: task.prompt, images
        };
        const runOnActiveTab = async (activeTab, allowPrepRetry) => withVidsTabActiveGuard(activeTab.id, async () => {
        tab = activeTab;
        if (isLoginUrl(tab?.url)) {
          return fail('准备生成', '这个账号在 Vids 是未登录状态', { code: 'login', clicked: false });
        }
        onStage('准备生成（选模式/传图/写提示词/设参数）');
        const prep = await inject(tab.id, 'prepare', prepOpts).catch(e => ({ ok: false, error: e.message || String(e) }));
        if (!prep?.ok && allowPrepRetry && !['login', 'quota', 'unusable'].includes(prep?.code) && !prep?.quotaExhausted && !prep?.noAccess) {
          // 后台静默重开新文档重试一次，绝不弹出或抢占前台窗口！
          log('warn', `Vids 后台准备失败（${prep?.error || '未知'}），后台静默重试一次`);
          onStage('后台静默重试准备');
          return { __retryNewTab: true };
        }
        if (!prep?.ok) {
          const code = prep?.code === 'login' ? 'login'
            : (prep?.code === 'quota' || prep?.quotaExhausted) ? 'quota'
            : (prep?.code === 'unusable' || prep?.noAccess) ? 'unusable'
            : 'prepare';
          return fail('准备生成', prep?.error || '失败', {
            code,
            clicked: false,
            ...(prep?.quotaExhausted ? { quotaExhausted: true } : {}),
            ...(prep?.remainingSeconds != null ? { remainingSeconds: prep.remainingSeconds } : {}),
            ...(prep?.serverQuotaText ? { serverQuotaText: prep.serverQuotaText } : {}),
            ...(prep?.noAccess ? { noAccess: true } : {}),
            detail: prep?.detail || null
          });
        }
        for (const s of prep.steps || []) log('info', 'Vids 准备：' + s);
        if (stop()) return fail('已停止', '点生成之前被取消/暂停', { code: 'cancelled', clicked: false });

        onStage('点击 Generate（只点一次）');
        const wantAspectGuard = task.aspect === '16:9' ? '16:9' : (task.aspect === '9:16' ? '9:16' : '');
        if (wantAspectGuard) tabWantAspect.set(tab.id, wantAspectGuard);
        genRpcAspectBlocked.delete(tab.id);
        genRpcWire.delete(tab.id);
        let genStartedAt = Date.now();
        let click;
        try {
          click = await inject(tab.id, 'clickGenerate');
        } catch (e) {
          if (e.maybeClicked) {
            clicked = true;
            try { hooks.onClicked && hooks.onClicked({ uncertain: true }); } catch (_) {}
            return fail('点击生成', '点击后页面没有响应，是否已提交未知（已按已扣额度记账，不会自动重跑）',
              { code: 'uncertain', clicked: true, uncertain: true });
          }
          return fail('点击生成', e.message || String(e), { code: 'prepare', clicked: false });
        }
        if (!click?.ok) return fail('点击生成', click?.error || '失败', { code: 'prepare', clicked: false, detail: click?.detail || null });
        let clickConfirmed = false;
        const confirmClick = (uncertain = false) => {
          if (clickConfirmed) return;
          clickConfirmed = true;
          clicked = true;
          try { hooks.onClicked && hooks.onClicked({ uncertain: !!uncertain }); } catch (_) {}
        };
        let loggedRpcCount = 0;
        const flushGenRpcLogs = () => {
          const arr = (genRpcLogs.get(tab.id) || []).filter(x => x.at >= genStartedAt);
          while (loggedRpcCount < arr.length) {
            const item = arr[loggedRpcCount++];
            log(item.blocked ? 'warn' : 'info', `Vids 生成 RPC${item.blocked ? ' [已拦截错比例]' : ''}：${item.path} | body=${item.body || '<empty>'}`);
          }
        };
        const checkAspectBlocked = () => {
          const blk = genRpcAspectBlocked.get(tab.id);
          if (blk && blk.at >= genStartedAt) {
            flushGenRpcLogs();
            clicked = false;
            return fail('校验比例（发前拦截）', `页面生成 RPC 发出错误比例枚举 ${blk.got}（目标 ${blk.want}），已发前拦截 0 扣费并自动重试`, { code: 'prepare', clicked: false });
          }
          return null;
        };
        const preBlock = checkAspectBlocked();
        if (preBlock) return preBlock;
        if ((genRpcAt.get(tab.id) || 0) >= genStartedAt) {
          confirmClick(false);
          flushGenRpcLogs();
        }

        onStage('生成中（等待片段完成）');
        const deadline = Date.now() + GEN_TIMEOUT_MS;
        let lastState = '', unknownSince = 0, unknownElapsedMs = 0, totalSleptMs = 0;
        let inTabGenRetries = 0, idleAfterRpcSince = 0, idleAfterRpcElapsedMs = 0;
        let retryClickAttempted = false, retryAt = 0, retrySleptMs = 0, genBtnConfirmedDisabled = false;
        const hasGenRpc = () => (genRpcAt.get(tab.id) || 0) >= genStartedAt;
        const hasSniffedSinceGen = () => (sniffed.get(tab.id) || []).some(x => x.at >= genStartedAt);
        const waitStepOrBlocked = ms => new Promise(resolve => {
          let settled = false;
          let timer = null;
          const t0 = Date.now();
          const curW = getGenRpcWire(tab.id);
          const finish = early => {
            if (settled) return;
            settled = true;
            if (curW.wake === onWake) curW.wake = null;
            if (early && timer != null) clearTimeout(timer);
            resolve(early ? Math.max(0, Math.min(ms, Date.now() - t0)) : ms);
          };
          const onWake = () => finish(true);
          if (curW.errorClass === 'blocked' && curW.finishedAt >= genStartedAt && (!curW.inFlight || curW.inFlight.size === 0)) {
            finish(true);
            return;
          }
          curW.wake = onWake;
          timer = setTimeout(() => finish(false), ms);
        });
        const sleepStep = async ms => {
          const waited = await waitStepOrBlocked(ms);
          totalSleptMs += waited;
          if (unknownSince) unknownElapsedMs += waited;
          if (idleAfterRpcSince) idleAfterRpcElapsedMs += waited;
          if (retryClickAttempted) retrySleptMs += waited;
        };
        const tryInTabRetry = async reason => {
          if (inTabGenRetries >= 1) return false;
          inTabGenRetries++;
          log('warn', 'Vids ' + reason + '，自动点击卡片内「重试」原地恢复生成（1/1）');
          if (wantAspectGuard) tabWantAspect.set(tab.id, wantAspectGuard);
          genStartedAt = Date.now();
          loggedRpcCount = 0;
          genRpcAspectBlocked.delete(tab.id);
          unknownSince = 0;
          unknownElapsedMs = 0;
          idleAfterRpcSince = 0;
          idleAfterRpcElapsedMs = 0;
          lastState = '';
          const curW = genRpcWire.get(tab.id);
          if (curW) {
            curW.finishedAt = 0;
            curW.httpStatus = 0;
            curW.netError = '';
            curW.errorClass = '';
            curW.refusalCode = '';
            curW.errorSnippet = '';
            curW.lastGenReqId = '';
          }
          const rc = await inject(tab.id, 'clickRetry').catch(e => ({ ok: false, error: e.message || String(e) }));
          if (rc?.ok) {
            onStage('生成报错，已自动点击卡片内重试（1/1）');
            return true;
          }
          log('warn', 'Vids 原地点击「重试」未成功：' + (rc?.error || '未知原因'));
          return false;
        };
        for (;;) {
          if (stop()) {
            if (clickConfirmed || hasGenRpc()) {
              confirmClick(false);
              return fail('已停止', '生成中被取消（额度已扣，片段留在该账号的 Vids 文档里）', { code: 'cancelled', clicked: true });
            }
            clicked = false;
            return fail('已停止', '点生成后尚未确认提交即被取消', { code: 'cancelled', clicked: false });
          }
          if (Date.now() > deadline || totalSleptMs > GEN_TIMEOUT_MS) {
            confirmClick(true);
            const diag = await inject(tab.id, 'diagnose').catch(() => null);
            return fail('等待生成', '超过 15 分钟还没生成好（额度已扣，不会自动重跑）',
              { code: 'timeout', clicked: true, uncertain: true, detail: diag });
          }
          const stepMs = (retryClickAttempted && !clickConfirmed && !hasGenRpc()) ? 4000 : 5000;
          await sleepStep(stepMs);
          const loopBlock = checkAspectBlocked();
          if (loopBlock) return loopBlock;
          if (hasGenRpc()) { confirmClick(false); flushGenRpcLogs(); }
          const st = await inject(tab.id, 'status').catch(() => null);
          const state = st?.state || 'unknown';
          if (state !== lastState) { lastState = state; log('info', `Vids 生成状态：${state}${st?.detail ? '（' + st.detail + '）' : ''}`); }
          if (state !== 'unknown') confirmClick(state === 'login');
          // Case A: 视频已产出永远优先
          if (state === 'ready') break;
          const w = genRpcWire.get(tab.id);
          const rpcInFlight = !!(w?.inFlight && w.inFlight.size > 0);
          const rpcFinishedSinceGen = !!(w && w.finishedAt >= genStartedAt && !rpcInFlight);
          if (state === 'blocked' || (rpcFinishedSinceGen && w?.errorClass === 'blocked')) {
            confirmClick(false);
            return fail('生成', VIDS_TERMS_REFUSAL_REASON, {
              code: 'blocked',
              refusalCode: w?.refusalCode || st?.refusalCode || 'REQUEST_REFUSED',
              policy: true,
              retryable: false,
              accountPenalty: false,
              refunded: true,
              reason: VIDS_TERMS_REFUSAL_REASON,
              ...(st?.detail ? { refusalDetail: st.detail } : {}),
              ...(w?.errorSnippet ? { rpcErrorSnippet: w.errorSnippet } : {}),
              clicked: true
            });
          }
          if (state === 'quota') return fail('生成', '这个账号本月 Vids 额度已用完' + (st.detail ? `（${st.detail}）` : ''), { code: 'quota', clicked: true });
          if (state === 'login') return fail('生成', '账号掉登录了', { code: 'login', clicked: true, uncertain: true });
          // Case B: 侧栏内联「出了点问题，请重试」卡片 → 原地点击重试 1 次，仍失败立即 gen_failed 快速熔断
          if (state === 'retryable_failed') {
            if (await tryInTabRetry(st.detail || '页面出现「出了点问题/请重试」卡片')) continue;
            return fail('生成', st.detail || 'Vids 生成报错（出了点问题，请重试）', { code: 'gen_failed', clicked: true });
          }
          // Case C: 明确生成失败
          if (state === 'failed') {
            return fail('生成', st.detail || 'Vids 生成失败', { code: 'gen_failed', clicked: true });
          }
          // Case D: /v1/genai/generate 网络响应错误嗅探（仅当页面无进度条、按钮未禁用且非 ready）
          if (rpcFinishedSinceGen && w.errorClass && !st?.hasProgressbar && !st?.genDisabled && state !== 'ready') {
            confirmClick(w.errorClass === 'login');
            if (w.errorClass === 'quota') {
              return fail('生成', 'Vids 接口返回配额耗尽（HTTP ' + (w.httpStatus || 429) + '）', { code: 'quota', clicked: true });
            }
            if (w.errorClass === 'blocked') {
              return fail('生成', VIDS_TERMS_REFUSAL_REASON, {
                code: 'blocked',
                refusalCode: w.refusalCode || 'REQUEST_REFUSED',
                policy: true,
                retryable: false,
                accountPenalty: false,
                refunded: true,
                reason: VIDS_TERMS_REFUSAL_REASON,
                ...(w.errorSnippet ? { rpcErrorSnippet: w.errorSnippet } : {}),
                clicked: true
              });
            }
            if (w.errorClass === 'login') {
              return fail('生成', 'Vids 接口返回未登录（HTTP ' + (w.httpStatus || 401) + '）', { code: 'login', clicked: true, uncertain: true });
            }
            if (w.errorClass === 'gen_failed') {
              const probeVids = await inject(tab.id, 'videos', { waitMetaMs: 0 }).catch(() => null);
              if (probeVids?.httpsUrls?.length || probeVids?.blobUrls?.length) {
                log('info', 'Vids 接口虽返回异常标记但页面已产出视频源，转入下载');
                break;
              }
              if (await tryInTabRetry('生成接口返回异常（HTTP ' + (w.httpStatus || 'ERR') + '）')) continue;
              return fail('生成', 'Vids 生成接口返回错误（' + (w.errorSnippet || ('HTTP ' + (w.httpStatus || 'ERR'))) + '）', { code: 'gen_failed', clicked: true });
            }
          }
          if (state === 'unknown') {
            if (!unknownSince) {
              unknownSince = Date.now();
              unknownElapsedMs = stepMs;
            }
            // Case E: Flow 同款 32s Post-RPC 静默熔断（消除 15 分钟 unknown 死等）
            if (st?.hasProgressbar || st?.genDisabled || rpcInFlight) {
              idleAfterRpcSince = 0;
              idleAfterRpcElapsedMs = 0;
            } else if ((clickConfirmed || hasGenRpc()) && rpcFinishedSinceGen) {
              if (!idleAfterRpcSince) {
                idleAfterRpcSince = Date.now();
                idleAfterRpcElapsedMs = 0;
              }
              if (Math.max(Date.now() - idleAfterRpcSince, idleAfterRpcElapsedMs) >= 32000) {
                const probeVids = await inject(tab.id, 'videos', { waitMetaMs: 0 }).catch(() => null);
                if (probeVids?.httpsUrls?.length || probeVids?.blobUrls?.length) {
                  confirmClick(false);
                  log('info', 'Vids 生成请求已结束且探测到视频源，立即转入下载');
                  break;
                }
                if (await tryInTabRetry('生成请求已结束 32 秒且无进度条与视频')) continue;
                return fail('生成', '生成请求已结束但页面未产出视频（可能出现未识别报错卡片），已快速熔断', { code: 'gen_failed', clicked: true });
              }
            }
            const sinceGenMs = Math.max(Date.now() - genStartedAt, totalSleptMs);
            const continuousUnknownMs = Math.max(Date.now() - unknownSince, unknownElapsedMs);
            if (!clickConfirmed && !hasGenRpc() && !genBtnConfirmedDisabled) {
              if (!retryClickAttempted && sinceGenMs >= 15000) {
                retryClickAttempted = true;
                retryAt = Date.now();
                retrySleptMs = 0;
                log('warn', 'Vids 点击后 15 秒未见生成请求或进度条，尝试清理弹窗并补点一次 Generate');
                await api?.tabs?.executeScript?.(tab.id, { code: 'try{window.__bamVidsLib&&window.__bamVidsLib.dismissDialogs&&window.__bamVidsLib.dismissDialogs();}catch(_){}' }).catch(() => {});
                const retryClick = await inject(tab.id, 'clickGenerate').catch(() => null);
                if (retryClick && retryClick.ok === false && /灰的|disabled/i.test(String(retryClick.error || ''))) {
                  genBtnConfirmedDisabled = true;
                  confirmClick(false);
                }
                continue;
              }
              if (retryClickAttempted && Math.max(Date.now() - retryAt, retrySleptMs) >= 12000) {
                if (!hasGenRpc() && !hasSniffedSinceGen()) {
                  const probeVids = await inject(tab.id, 'videos', { waitMetaMs: 0 }).catch(() => null);
                  if (probeVids?.httpsUrls?.length || probeVids?.blobUrls?.length) {
                    confirmClick(false);
                    break;
                  }
                  clicked = false;
                  return fail('点击生成', '点击后未发出生成请求且页面无进度响应，自动换号重试', { code: 'prepare', clicked: false });
                }
                confirmClick(false);
              }
            }
            if (continuousUnknownMs > 150000) {
              const probeVids = await inject(tab.id, 'videos', { waitMetaMs: 0 }).catch(() => null);
              if (probeVids?.httpsUrls?.length || probeVids?.blobUrls?.length) {
                confirmClick(false);
                log('info', 'Vids 状态持续 unknown 但已探测到生成视频源，立即转入下载');
                break;
              }
              if (continuousUnknownMs > 240000 && !hasGenRpc() && !hasSniffedSinceGen()) {
                const hadConfirmed = clickConfirmed;
                clicked = hadConfirmed;
                return fail('等待生成', '页面连续 4 分钟无生成请求与视频响应，已快速熔断', {
                  code: hadConfirmed ? 'timeout' : 'prepare',
                  clicked: hadConfirmed,
                  ...(hadConfirmed ? { uncertain: true } : {})
                });
              }
            }
            if (continuousUnknownMs > 3 * 60 * 1000) onStage('生成中（页面状态读不到，继续等）');
          } else {
            unknownSince = 0;
            unknownElapsedMs = 0;
            if (st?.hasProgressbar || st?.genDisabled || rpcInFlight || state === 'generating') {
              idleAfterRpcSince = 0;
              idleAfterRpcElapsedMs = 0;
            }
          }
        }
        confirmClick(false);
        flushGenRpcLogs();

        const curReady = await api.tabs.get(tab.id).catch(() => null);
        const readyDocUrl = curReady?.url || '';

        // 优先走 Flow 同款直链/预览源直接下载：一次落盘精准进「批次目录/片段名.mp4」，跳过慢速插入+整文档导出！
        onStage('直链下载视频');
        const wantAspect = task.aspect === '16:9' ? '16:9' : (task.aspect === '9:16' ? '9:16' : '');
        const vidsInfo = await inject(tab.id, 'videos', { waitMetaMs: 1500 }).catch(() => null);
        const metaWithDims = Array.isArray(vidsInfo?.meta)
          ? vidsInfo.meta.find(m => m && Number(m.w) > 0 && Number(m.h) > 0)
          : null;
        if (metaWithDims && wantAspect) {
          const aspChk = checkAspectDimensions(metaWithDims.w, metaWithDims.h, wantAspect);
          log('info', `Vids 预览尺寸校验：${metaWithDims.w}x${metaWithDims.h}（目标 ${wantAspect}）`);
          if (!aspChk.ok) {
            return fail('校验比例', aspChk.error, { code: 'aspect_mismatch', clicked: true, docUrl: readyDocUrl });
          }
        }
        const sniffedSinceGen = (sniffed.get(tab.id) || []).filter(x => x.at >= genStartedAt).map(x => x.url).reverse();
        const httpsCandidates = [...new Set([...(vidsInfo?.httpsUrls || []), ...sniffedSinceGen].filter(u => /^https:\/\//i.test(u)))];
        const blobCandidates = [...new Set((vidsInfo?.blobUrls || []).filter(u => /^blob:/i.test(u)))];
        if (httpsCandidates.length || blobCandidates.length) {
          log('info', `Vids 发现生成预览源：https=${httpsCandidates.length}，blob=${blobCandidates.length}`);
        }
        for (const directUrl of httpsCandidates) {
          let urlHost = '';
          try { const u = new URL(directUrl); urlHost = `${u.host}${u.pathname.slice(0, 48)}`; } catch (_) {}
          if (urlHost) log('info', `Vids 候选直链源：${urlHost}`);
          let cloudVideoUrl = '';
          let memBytes = null;
          let memAttempted = false;
          const tryLoadMemAndCheck = async () => {
            if (memAttempted) return { ok: !!memBytes, bytes: memBytes };
            memAttempted = true;
            const mem = await fetchMediaInMemoryWithCookies(directUrl, cookieStoreId).catch(e => ({ ok: false, error: String(e?.message || e) }));
            if (mem?.ok && mem.bytes) {
              if (wantAspect) {
                const mp4Dims = parseMp4Dimensions(mem.bytes);
                if (mp4Dims) {
                  const aspChk = checkAspectDimensions(mp4Dims.w, mp4Dims.h, wantAspect);
                  log('info', `Vids MP4 尺寸校验：${mp4Dims.w}x${mp4Dims.h}（目标 ${wantAspect}）`);
                  if (!aspChk.ok) {
                    return { ok: false, aspectFail: aspChk.error };
                  }
                }
              }
              memBytes = mem.bytes;
              return { ok: true, bytes: mem.bytes };
            }
            return mem || { ok: false };
          };
          if (!metaWithDims && wantAspect) {
            const preMem = await tryLoadMemAndCheck();
            if (preMem?.aspectFail) {
              return fail('校验比例', preMem.aspectFail, { code: 'aspect_mismatch', clicked: true, docUrl: readyDocUrl });
            }
          }
          let driveViewUrl = '';
          let driveFileId = '';
          let cloudHandled = false;
          if (typeof opts?.cloudDeliver === 'function') {
            const needsCookieFetch = /usercontent\.google\.com|docs\.google\.com/i.test(directUrl);
            onStage('云端直传中');
            if (!needsCookieFetch && !memBytes) {
              const cr = await opts.cloudDeliver(directUrl, { mimeType: 'video/mp4' }).catch(() => null);
              if (cr?.cloudVideoUrl) cloudVideoUrl = cr.cloudVideoUrl;
              if (cr?.driveViewUrl) driveViewUrl = cr.driveViewUrl;
              if (cr?.driveFileId) driveFileId = cr.driveFileId;
              if (cr && (cr.handled || cr.cloudVideoUrl || cr.driveViewUrl)) cloudHandled = true;
              if (cr && cr.handled && cr.skipLocalDownload) {
                log('info', `Vids 走云端直链零下载交付成功 → ${cloudVideoUrl || driveViewUrl || 'Google Drive'}`);
                await closeTab(cookieStoreId);
                return { ok: true, file: '', cloudOnly: true, cloudDelivered: true, cloudVideoUrl, ...(driveViewUrl ? { driveViewUrl } : {}), ...(driveFileId ? { driveFileId } : {}), videoUrl: directUrl, keptName: false, docUrl: readyDocUrl, clicked: true };
              }
            }
            if (!cloudHandled) {
              const mem = await tryLoadMemAndCheck();
              if (mem?.aspectFail) {
                return fail('校验比例', mem.aspectFail, { code: 'aspect_mismatch', clicked: true, docUrl: readyDocUrl });
              }
              if (mem?.ok && mem.bytes) {
                const b64 = bytesToBase64(mem.bytes);
                const cr2 = await opts.cloudDeliver('', { base64Data: b64, mimeType: 'video/mp4' }).catch(() => null);
                if (cr2?.cloudVideoUrl) cloudVideoUrl = cr2.cloudVideoUrl;
                if (cr2?.driveViewUrl) driveViewUrl = cr2.driveViewUrl;
                if (cr2?.driveFileId) driveFileId = cr2.driveFileId;
                if (cr2 && (cr2.handled || cr2.cloudVideoUrl || cr2.driveViewUrl)) cloudHandled = true;
                if (cr2 && cr2.handled && cr2.skipLocalDownload) {
                  log('info', `Vids 走内存流零落盘直传云端成功 → ${cloudVideoUrl || driveViewUrl || 'Google Drive'}`);
                  await closeTab(cookieStoreId);
                  return { ok: true, file: '', cloudOnly: true, cloudDelivered: true, cloudVideoUrl, ...(driveViewUrl ? { driveViewUrl } : {}), ...(driveFileId ? { driveFileId } : {}), videoUrl: directUrl, keptName: false, docUrl: readyDocUrl, clicked: true };
                }
              } else if (mem?.error) {
                log('warn', `Vids 内存直拉跳过：${mem.error}`);
              }
            }
          }
          onStage('直链下载视频');
          let fastDl = null;
          if (memBytes) {
            const objUrl = URL.createObjectURL(new Blob([memBytes], { type: 'video/mp4' }));
            fastDl = await downloadOnce(objUrl, filename, cookieStoreId);
            setTimeout(() => URL.revokeObjectURL(objUrl), 60000);
          } else {
            fastDl = await downloadOnce(directUrl, filename, cookieStoreId);
          }
          if (fastDl?.ok) {
            log('info', `Vids 走 HTTPS 直链精准落盘成功 → ${fastDl.file}`);
            await closeTab(cookieStoreId);
            return { ok: true, file: fastDl.file, bytes: fastDl.bytes, downloadId: fastDl.downloadId, videoUrl: directUrl, ...(cloudHandled ? { cloudDelivered: true } : {}), ...(cloudVideoUrl ? { cloudVideoUrl } : {}), ...(driveViewUrl ? { driveViewUrl } : {}), ...(driveFileId ? { driveFileId } : {}), keptName: false, docUrl: readyDocUrl, clicked: true };
          }
        }
        for (const blobUrl of blobCandidates) {
          const [res] = await api.tabs.executeScript(tab.id, { code: `(async () => {
            try {
              const W = window.wrappedJSObject || window, url = ${JSON.stringify(blobUrl)};
              const resp = await W.fetch(url);
              if (!resp.ok) return { error: 'HTTP ' + resp.status };
              const blob = await resp.blob();
              if (blob.size > ${MAX_BLOB_BYTES}) return { error: 'blob 超过上限', tooBig: true };
              const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
              if (!(head.length >= 12 && String.fromCharCode(head[4], head[5], head[6], head[7]) === 'ftyp')) return { error: '非 MP4 文件头' };
              const dataUrl = await new Promise((ok, fail) => { const fr = new W.FileReader();
                fr.addEventListener('load', () => ok(String(fr.result))); fr.addEventListener('error', () => fail(new Error('FileReader 失败'))); fr.readAsDataURL(blob); });
              return { b64: dataUrl.slice(dataUrl.indexOf(',') + 1) };
            } catch (e) { return { error: String(e && e.message || e) }; }
          })();` }).catch(e => [{ error: String(e && e.message || e) }]);
          if (res?.b64 && res.b64.length <= MAX_BLOB_BYTES * 1.4) {
            const bin = atob(res.b64), bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            if (bytes.byteLength >= MIN_VIDEO_BYTES && isMp4Head(bytes.subarray(0, 16))) {
              if (wantAspect) {
                const mp4Dims = parseMp4Dimensions(bytes);
                if (mp4Dims) {
                  const aspChk = checkAspectDimensions(mp4Dims.w, mp4Dims.h, wantAspect);
                  log('info', `Vids Blob MP4 尺寸校验：${mp4Dims.w}x${mp4Dims.h}（目标 ${wantAspect}）`);
                  if (!aspChk.ok) {
                    return fail('校验比例', aspChk.error, { code: 'aspect_mismatch', clicked: true, docUrl: readyDocUrl });
                  }
                }
              }
              let cloudVideoUrl = '';
              let blobDriveViewUrl = '';
              let blobDriveFileId = '';
              let blobCloudHandled = false;
              if (typeof opts?.cloudDeliver === 'function' && res.b64.length <= MAX_CLOUD_BASE64_BYTES) {
                onStage('云端直传中');
                const cr = await opts.cloudDeliver('', { base64Data: res.b64, mimeType: 'video/mp4' }).catch(() => null);
                if (cr?.cloudVideoUrl) cloudVideoUrl = cr.cloudVideoUrl;
                if (cr?.driveViewUrl) blobDriveViewUrl = cr.driveViewUrl;
                if (cr?.driveFileId) blobDriveFileId = cr.driveFileId;
                if (cr && (cr.handled || cr.cloudVideoUrl || cr.driveViewUrl)) blobCloudHandled = true;
                if (cr && cr.handled && cr.skipLocalDownload) {
                  log('info', `Vids 走内存预览流零落盘直传云端成功 → ${cloudVideoUrl || blobDriveViewUrl || 'Google Drive'}`);
                  await closeTab(cookieStoreId);
                  return { ok: true, file: '', cloudOnly: true, cloudDelivered: true, cloudVideoUrl, ...(blobDriveViewUrl ? { driveViewUrl: blobDriveViewUrl } : {}), ...(blobDriveFileId ? { driveFileId: blobDriveFileId } : {}), keptName: false, docUrl: readyDocUrl, clicked: true };
                }
              }
              const objUrl = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
              const fastDl = await downloadOnce(objUrl, filename, cookieStoreId);
              setTimeout(() => URL.revokeObjectURL(objUrl), 60000);
              if (fastDl?.ok) {
                log('info', `Vids 走预览 blob 精准落盘成功 → ${fastDl.file}`);
                await closeTab(cookieStoreId);
                return { ok: true, file: fastDl.file, bytes: fastDl.bytes, downloadId: fastDl.downloadId, ...(blobCloudHandled ? { cloudDelivered: true } : {}), ...(cloudVideoUrl ? { cloudVideoUrl } : {}), ...(blobDriveViewUrl ? { driveViewUrl: blobDriveViewUrl } : {}), ...(blobDriveFileId ? { driveFileId: blobDriveFileId } : {}), keptName: false, docUrl: readyDocUrl, clicked: true };
              }
            }
          } else if (res?.error) {
            log('warn', `Vids 预览 blob 读取跳过：${res.error}`);
          }
        }

        onStage('插入片段到场景');
        let ins = await inject(tab.id, 'insert').catch(e => ({ ok: false, error: e.message || String(e) }));
        if (!ins?.ok) {
          await sleep(5000);
          ins = await inject(tab.id, 'insert').catch(e => ({ ok: false, error: e.message || String(e) }));
        }
        if (!ins?.ok) return fail('插入片段', ins?.error || '失败', { code: 'export', clicked: true, detail: ins?.detail || null });

        const cur = await api.tabs.get(tab.id).catch(() => null);
        const docUrl = cur?.url || '';

        onStage('导出 MP4');
        const started = Date.now();
        exportMarks.set(tab.id, started); // I6：嗅探兜底只认此刻之后的响应
        const seen = [];
        const onCreated = item => {
          // I5 联合匹配：容器必须一致（缺失不放行）+ 时间窗 + 来源信号（referrer/域名/blob/文件名）
          // 未知来源下载直接忽略：不认领、不取消、不删除，绝不碰用户自己的下载。
          if (seen.length || claimedDownloads.has(item.id)) return;
          const t0 = Date.parse(item.startTime);
          if (!Number.isFinite(t0) || t0 < started - 2000 || t0 > started + 480000) return;
          if (!item.cookieStoreId || item.cookieStoreId !== cookieStoreId) return;
          const url = item.url || '', ref = item.referrer || '';
          const fromVids = /^https:\/\/docs\.google\.com\//.test(ref)
            || /^https:\/\/([^/]+\.)?(googlevideo|googleusercontent)\.com\//.test(url)
            || /^https:\/\/docs\.google\.com\//.test(url)
            || /^blob:https:\/\/docs\.google\.com\//.test(url);
          const looksVideo = /\.mp4(\?|$)/i.test(url) || /\.mp4$/i.test(item.filename || '') || /^video\//i.test(item.mime || '');
          if (!fromVids && !looksVideo) return;
          claimedDownloads.add(item.id);
          seen.push(item);
        };
        api.downloads.onCreated.addListener(onCreated);
        try {
          let exp = await inject(tab.id, 'exportMp4', { filename }).catch(e => ({ ok: false, error: e.message || String(e) }));
          if (!exp?.ok) {
            log('warn', 'Vids 导出菜单第一次没走通：' + (exp?.error || ''));
            await sleep(3000);
            exp = await inject(tab.id, 'exportMp4', { filename }).catch(e => ({ ok: false, error: e.message || String(e) }));
          }
          if (!exp?.ok && !seen.length) {
            return fail('导出 MP4', exp?.error || '失败', { code: 'export', clicked: true, docUrl, detail: exp?.detail || null });
          }
          for (const s of exp?.steps || []) log('info', 'Vids 导出：' + s);
          onStage('等待导出下载');
          const waitEnd = Date.now() + 480000;
          while (!seen.length && Date.now() < waitEnd) {
            if (stop()) return fail('已停止', '导出中被取消', { code: 'cancelled', clicked: true, docUrl });
            await sleep(1000);
          }
        } finally {
          api.downloads.onCreated.removeListener(onCreated);
        }

        let dl = null;
        if (seen.length) {
          onStage('下载视频');
          dl = await adoptDownload(seen[0], filename, cookieStoreId, tab.id, opts);
        }
        if (!dl?.ok) {
          const mark = exportMarks.get(tab.id) || started;
          const urls = (sniffed.get(tab.id) || []).filter(x => x.at >= mark).map(x => x.url).reverse();
          for (const u of urls) {
            log('warn', 'Vids 导出下载没捕获到，改用嗅探到的 MP4 地址直下');
            dl = await downloadOnce(u, filename, cookieStoreId);
            if (dl.ok) break;
          }
        }
        if (!dl?.ok) {
          const diag = await inject(tab.id, 'diagnose').catch(() => null);
          return fail('下载视频', dl?.error || '点了导出但浏览器没有开始下载', { code: 'download', clicked: true, docUrl, detail: diag });
        }
        let exportCloudVideoUrl = '';
        let exportDriveViewUrl = '';
        let exportDriveFileId = '';
        let exportCloudHandled = false;
        if (typeof opts?.cloudDeliver === 'function' && (dl.base64Data || dl.videoUrl)) {
          onStage('云端直传中');
          if (dl.base64Data && dl.base64Data.length <= MAX_CLOUD_BASE64_BYTES) {
            const cr = await opts.cloudDeliver('', { base64Data: dl.base64Data, mimeType: 'video/mp4' }).catch(() => null);
            if (cr?.cloudVideoUrl) exportCloudVideoUrl = cr.cloudVideoUrl;
            if (cr?.driveViewUrl) exportDriveViewUrl = cr.driveViewUrl;
            if (cr?.driveFileId) exportDriveFileId = cr.driveFileId;
            if (cr && (cr.handled || cr.cloudVideoUrl || cr.driveViewUrl)) exportCloudHandled = true;
          } else if (dl.videoUrl) {
            const needsCookieFetch = /usercontent\.google\.com|docs\.google\.com/i.test(dl.videoUrl);
            if (!needsCookieFetch) {
              const cr = await opts.cloudDeliver(dl.videoUrl, { mimeType: 'video/mp4' }).catch(() => null);
              if (cr?.cloudVideoUrl) exportCloudVideoUrl = cr.cloudVideoUrl;
              if (cr?.driveViewUrl) exportDriveViewUrl = cr.driveViewUrl;
              if (cr?.driveFileId) exportDriveFileId = cr.driveFileId;
              if (cr && (cr.handled || cr.cloudVideoUrl || cr.driveViewUrl)) exportCloudHandled = true;
            }
            if (!exportCloudHandled) {
              const mem = await fetchMediaInMemoryWithCookies(dl.videoUrl, cookieStoreId).catch(() => null);
              if (mem?.ok && mem.bytes) {
                const cr2 = await opts.cloudDeliver('', { base64Data: bytesToBase64(mem.bytes), mimeType: 'video/mp4' }).catch(() => null);
                if (cr2?.cloudVideoUrl) exportCloudVideoUrl = cr2.cloudVideoUrl;
                if (cr2?.driveViewUrl) exportDriveViewUrl = cr2.driveViewUrl;
                if (cr2?.driveFileId) exportDriveFileId = cr2.driveFileId;
                if (cr2 && (cr2.handled || cr2.cloudVideoUrl || cr2.driveViewUrl)) exportCloudHandled = true;
              }
            }
          }
        }
        await closeTab(cookieStoreId);
        return {
          ok: true,
          file: dl.file,
          bytes: dl.bytes,
          downloadId: dl.downloadId,
          keptName: !!dl.keptName,
          docUrl,
          clicked: true,
          ...(dl.videoUrl ? { videoUrl: dl.videoUrl } : {}),
          ...(exportCloudHandled ? { cloudDelivered: true } : {}),
          ...(exportCloudVideoUrl ? { cloudVideoUrl: exportCloudVideoUrl } : {}),
          ...(exportDriveViewUrl ? { driveViewUrl: exportDriveViewUrl } : {}),
          ...(exportDriveFileId ? { driveFileId: exportDriveFileId } : {}),
          ...(dl.base64Data ? { base64Data: dl.base64Data } : {})
        };
        });
        let tabRes = await runOnActiveTab(tab, true);
        if (tabRes && tabRes.__retryNewTab) {
          await closeTab(cookieStoreId);
          tab = await workerTab(cookieStoreId, false);
          tabRes = await runOnActiveTab(tab, false);
        }
        return tabRes;
      } catch (e) {
        return fail('执行', e.message || String(e), { code: clicked ? 'uncertain' : 'prepare', clicked, uncertain: clicked });
      } finally {
        // I23：任务终态清理嗅探/导出标记，防跨任务串用旧 URL；同时关闭未切到前台的隐藏工作标签，避免 failover 残留标签堆积
        if (tab) { sniffed.delete(tab.id); exportMarks.delete(tab.id); genRpcAt.delete(tab.id); genRpcLogs.delete(tab.id); tabWantAspect.delete(tab.id); genRpcAspectBlocked.delete(tab.id); genRpcWire.delete(tab.id); }
        const remainId = tabsByAccount.get(cookieStoreId);
        if (remainId != null) {
          const curTab = await api.tabs.get(remainId).catch(() => null);
          if (curTab && curTab.active === true && !curTab.hidden) {
            tabsByAccount.delete(cookieStoreId);
            workerTabs().delete(remainId);
            vidsOwnedTabIds.delete(remainId);
          } else {
            await closeTab(cookieStoreId).catch(() => {});
          }
        }
      }
    }

    return {
      connect,
      run,
      runTask: run,
      checkAccount,
      checkAccountFast,
      checkAccountTab,
      fetchMediaInMemoryWithCookies,
      isAllowedVidsMediaUrl,
      inject,
      showTab,
      openAccount: showTab,
      closeTab,
      closeAllTabs,
      closeAccount: closeTab,
      tabIdOf: id => tabsByAccount.get(id) ?? null
    };
  }

  root.BAMVidsRunner = { createVidsRunner, parseQuotaSummaryResponse, extractQuotaFromSniffed, isAllowedVidsMediaUrl, parseMp4Dimensions, checkAspectDimensions, summarizeSanitizedRpcBody, inspectGenerateRpcAspect, sanitizeRpcErrorSnippet, classifyGenerateRpcResponse };
})(typeof globalThis === 'object' ? globalThis : this);
