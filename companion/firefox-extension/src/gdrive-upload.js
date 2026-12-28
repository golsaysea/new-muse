/* Google Drive 自动上传与分享链接回传模块（本地视频始终完整保留，网盘上传解耦异步执行） */
(function (root) {
  'use strict';

  const KV_CFG = 'gdriveConfig';
  const KV_UPLOADS = 'gdriveUploads';
  const KV_POLICIES = 'gdriveBatchPolicies';
  const CHUNK_SIZE = 8 * 1024 * 1024; // 8 MiB (exact multiple of 256 KiB required by Google Drive resumable upload)
  const MAX_MUSE_BASE64_BYTES = 64 * 1024 * 1024; // 64 MiB legacy cap for base64 fallback on old Workers
  const MAX_MUSE_STREAM_BYTES = 300 * 1024 * 1024; // 300 MiB streaming/multipart cap for local-to-cloud transfer (>=250MB supported)
  const MUSE_UPLOAD_CHUNK_SIZE = 16 * 1024 * 1024; // 16 MiB per multipart chunk (<= 20 MiB Worker cap)
  const GAS_HTML_BREAKER_MS = 30 * 60 * 1000; // 30 minutes circuit breaker for broken HTML GAS deployments

  function createDownloadGate(initialCap = 3) {
    let cap = Math.max(1, Math.floor(Number(initialCap) || 3));
    let active = 0;
    const waiters = [];

    function pumpWaiters() {
      while (active < cap && waiters.length > 0) {
        const next = waiters.shift();
        active += 1;
        next();
      }
    }

    function setCap(n) {
      const num = Math.floor(Number(n));
      if (Number.isFinite(num) && num >= 1) {
        cap = num;
        pumpWaiters();
      }
      return cap;
    }

    function getStats() {
      return { active, queued: waiters.length, cap };
    }

    async function run(fn) {
      if (typeof fn !== 'function') throw TypeError('BAMDownloadGate.run requires a function');
      if (active < cap && waiters.length === 0) {
        active += 1;
      } else {
        await new Promise(resolve => {
          waiters.push(resolve);
        });
      }
      try {
        return await fn();
      } finally {
        active = Math.max(0, active - 1);
        pumpWaiters();
      }
    }

    return { run, setCap, getStats };
  }

  const downloadGate = (root.BAMDownloadGate && typeof root.BAMDownloadGate.run === 'function')
    ? root.BAMDownloadGate
    : createDownloadGate(3);
  root.BAMDownloadGate = downloadGate;

  const GAS_SCRIPT_TEMPLATE = `/**
 * 火狐多账户管理 · Google Drive 免密钥高速直传桥（支持超大 MP4 分块直传与自动生成分享预览链接）
 * 部署步骤：
 * 1. 打开 https://script.google.com 新建项目，清空原代码并粘贴本脚本，按 Ctrl+S 保存
 * 2. 点击右上角「部署」→「新建部署」→ 类型选「网页应用 (Web App)」
 * 3. 执行身份选「我」，谁可以访问选「任何人」，点击部署并授权 Google Drive 权限
 * 4. 复制生成的 https://script.google.com/macros/s/.../exec 链接粘贴到软件「设置 → AI 控制与 Google 网盘」
 */
function ensureFolderPath_(pathStr, shareAnyone) {
  var parts = String(pathStr || 'FlowBrowserVideos').split('/').map(function(s){ return s.trim(); }).filter(Boolean);
  var cur = DriveApp.getRootFolder();
  for (var i = 0; i < parts.length; i++) {
    var it = cur.getFoldersByName(parts[i]);
    cur = it.hasNext() ? it.next() : cur.createFolder(parts[i]);
  }
  if (shareAnyone) {
    try { cur.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) {}
  }
  return cur;
}

function doPost(e) {
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var expectedKey = PropertiesService.getScriptProperties().getProperty('BAM_SECRET') || '';
    if (expectedKey && req.secret !== expectedKey) {
      return ContentService.createTextOutput(JSON.stringify({ ok: false, error: 'secret mismatch' })).setMimeType(ContentService.MimeType.JSON);
    }
    var action = String(req.action || 'ping');
    if (action === 'ping') {
      var rootFolder = ensureFolderPath_(req.rootFolder || 'FlowBrowserVideos', false);
      return ContentService.createTextOutput(JSON.stringify({
        ok: true,
        mode: 'apps_script',
        folderId: rootFolder.getId(),
        folderUrl: 'https://drive.google.com/drive/folders/' + rootFolder.getId()
      })).setMimeType(ContentService.MimeType.JSON);
    }
    if (action === 'init_upload') {
      var share = req.shareLink !== false;
      var folder = ensureFolderPath_(req.folderPath || 'FlowBrowserVideos', share);
      var fileName = String(req.fileName || ('video_' + Date.now() + '.mp4'));
      var mimeType = String(req.mimeType || 'video/mp4');
      var meta = { name: fileName, parents: [folder.getId()], mimeType: mimeType };
      var resp = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,webViewLink,webContentLink', {
        method: 'post',
        contentType: 'application/json; charset=UTF-8',
        headers: {
          Authorization: 'Bearer ' + ScriptApp.getOAuthToken(),
          'X-Upload-Content-Type': mimeType
        },
        payload: JSON.stringify(meta),
        muteHttpExceptions: true
      });
      var code = resp.getResponseCode();
      var hdrs = resp.getAllHeaders();
      var uploadUrl = hdrs.Location || hdrs.location || '';
      if (code >= 300 || !uploadUrl) {
        return ContentService.createTextOutput(JSON.stringify({ ok: false, error: 'init upload HTTP ' + code + ': ' + resp.getContentText().slice(0, 200) })).setMimeType(ContentService.MimeType.JSON);
      }
      return ContentService.createTextOutput(JSON.stringify({
        ok: true,
        uploadUrl: uploadUrl,
        folderId: folder.getId(),
        folderUrl: 'https://drive.google.com/drive/folders/' + folder.getId() + (share ? '?usp=sharing' : '')
      })).setMimeType(ContentService.MimeType.JSON);
    }
    if (action === 'finalize_file') {
      var fid = String(req.fileId || '');
      if (!fid) throw new Error('missing fileId');
      var f = DriveApp.getFileById(fid);
      if (req.shareLink !== false) {
        try { f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e2) {}
      }
      return ContentService.createTextOutput(JSON.stringify({
        ok: true,
        fileId: fid,
        viewUrl: 'https://drive.google.com/file/d/' + fid + '/view?usp=sharing',
        downloadUrl: 'https://drive.google.com/uc?id=' + fid + '&export=download'
      })).setMimeType(ContentService.MimeType.JSON);
    }
    if (action === 'pull_url') {
      var srcUrl = String(req.sourceUrl || '');
      if (!/^https:\/\//i.test(srcUrl)) throw new Error('sourceUrl must be https');
      var sharePull = req.shareLink !== false;
      var pullFolder = ensureFolderPath_(req.folderPath || 'FlowBrowserVideos', sharePull);
      var pullName = String(req.fileName || ('video_' + Date.now() + '.mp4'));
      var pullMime = String(req.mimeType || 'video/mp4');
      var initResp = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,webViewLink,webContentLink', {
        method: 'post',
        contentType: 'application/json; charset=UTF-8',
        headers: {
          Authorization: 'Bearer ' + ScriptApp.getOAuthToken(),
          'X-Upload-Content-Type': pullMime
        },
        payload: JSON.stringify({ name: pullName, parents: [pullFolder.getId()], mimeType: pullMime }),
        muteHttpExceptions: true
      });
      var upHdrs = initResp.getAllHeaders();
      var resumableUrl = upHdrs.Location || upHdrs.location || '';
      if (initResp.getResponseCode() >= 300 || !resumableUrl) {
        throw new Error('pull init failed HTTP ' + initResp.getResponseCode());
      }
      var probe = UrlFetchApp.fetch(srcUrl, { method: 'get', headers: { Range: 'bytes=0-0' }, muteHttpExceptions: true, followRedirects: true });
      var pCode = probe.getResponseCode();
      var pHdrs = probe.getAllHeaders();
      var cr = String(pHdrs['Content-Range'] || pHdrs['content-range'] || '');
      var totalMatch = /\/(\d+)$/.exec(cr);
      var totalLen = (pCode === 206 && totalMatch) ? Number(totalMatch[1]) : 0;
      var doneJson = null;
      if (totalLen > 0) {
        var step = 16 * 1024 * 1024;
        var off = 0;
        while (off < totalLen) {
          var endByte = Math.min(off + step, totalLen) - 1;
          var partResp = UrlFetchApp.fetch(srcUrl, {
            method: 'get',
            headers: { Range: 'bytes=' + off + '-' + endByte },
            muteHttpExceptions: true,
            followRedirects: true
          });
          var bytes = partResp.getContent();
          var putResp = UrlFetchApp.fetch(resumableUrl, {
            method: 'put',
            headers: { 'Content-Range': 'bytes ' + off + '-' + endByte + '/' + totalLen },
            payload: bytes,
            muteHttpExceptions: true
          });
          var putCode = putResp.getResponseCode();
          if (putCode !== 308 && putCode !== 200 && putCode !== 201) {
            throw new Error('Drive chunk PUT HTTP ' + putCode);
          }
          if (putCode === 200 || putCode === 201) {
            doneJson = JSON.parse(putResp.getContentText() || '{}');
          }
          off = endByte + 1;
        }
      } else {
        var fullResp = UrlFetchApp.fetch(srcUrl, { method: 'get', muteHttpExceptions: true, followRedirects: true });
        if (fullResp.getResponseCode() >= 300) throw new Error('source GET HTTP ' + fullResp.getResponseCode());
        var fullBytes = fullResp.getContent();
        var singlePut = UrlFetchApp.fetch(resumableUrl, {
          method: 'put',
          headers: { 'Content-Range': 'bytes 0-' + (fullBytes.length - 1) + '/' + fullBytes.length },
          payload: fullBytes,
          muteHttpExceptions: true
        });
        if (singlePut.getResponseCode() !== 200 && singlePut.getResponseCode() !== 201) {
          throw new Error('Drive single PUT HTTP ' + singlePut.getResponseCode());
        }
        doneJson = JSON.parse(singlePut.getContentText() || '{}');
      }
      var createdId = (doneJson && doneJson.id) || '';
      if (createdId && sharePull) {
        try { DriveApp.getFileById(createdId).setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e3) {}
      }
      return ContentService.createTextOutput(JSON.stringify({
        ok: true,
        directCloud: true,
        fileId: createdId,
        viewUrl: createdId ? ('https://drive.google.com/file/d/' + createdId + '/view?usp=sharing') : '',
        downloadUrl: createdId ? ('https://drive.google.com/uc?id=' + createdId + '&export=download') : '',
        folderUrl: 'https://drive.google.com/drive/folders/' + pullFolder.getId() + (sharePull ? '?usp=sharing' : '')
      })).setMimeType(ContentService.MimeType.JSON);
    }
    if (action === 'download_file') {
      var dlId = String(req.fileId || '');
      if (!dlId) throw new Error('missing fileId');
      var df = DriveApp.getFileById(dlId);
      var blob = df.getBlob();
      return ContentService.createTextOutput(JSON.stringify({
        ok: true,
        name: df.getName(),
        mimeType: blob.getContentType() || 'application/octet-stream',
        base64: Utilities.base64Encode(blob.getBytes())
      })).setMimeType(ContentService.MimeType.JSON);
    }
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: 'unknown action: ' + action })).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: String(err && err.message || err) })).setMimeType(ContentService.MimeType.JSON);
  }
}`;

  const cleanSeg = s => {
    const cleaned = String(s || '').replace(/[\\:*?"<>|\x00-\x1f]+/g, '_').replace(/^\.+|\.+$/g, '').trim();
    if (!cleaned) return '';
    return /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i.test(cleaned) ? `_${cleaned}` : cleaned;
  };
  const cleanDrivePath = p => String(p || '').replace(/\\/g, '/').split('/').map(cleanSeg).filter(Boolean).join('/');

  function assertSafeLocalMirrorDir(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (/[\x00-\x1f]/.test(s)) throw Error('安全拦截：本地镜像目录包含非法控制字符');
    if (/^(?:\\\\|\/\/)/.test(s)) throw Error('安全拦截：本地镜像目录禁止使用 UNC 网络路径');
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) throw Error('安全拦截：本地镜像目录必须为本机文件夹路径');
    if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(s)) throw Error('安全拦截：本地镜像目录禁止包含 .. 路径越界');
    return s;
  }

  function defaultConfig() {
    return {
      enabled: false,
      autoUpload: false,
      mode: 'apps_script', // 'apps_script' | 'oauth' | 'rclone'
      rootFolder: 'FlowBrowserVideos',
      shareLink: true,
      gasUrl: '',
      gasSecret: '',
      oauthClientId: '',
      oauthClientSecret: '',
      oauthRefreshToken: '',
      oauthEmail: '',
      rcloneRemote: 'gdrive:FlowBrowserVideos',
      localMirrorDir: ''
    };
  }

  function createGDrive(api, deps = {}) {
    const DB = deps.db || root.BAMFlowDB;
    const V = root.BAMVault || { ready: Promise.resolve(), enc: async v => v || '', dec: async v => v || '', isSealed: () => false, isLocked: () => false };
    const log = (lvl, msg) => { try { deps.log?.(lvl, 'Google网盘 | ' + msg); } catch (_) {} };
    const notify = () => { try { api.runtime.sendMessage({ event: 'bam.flow.changed' }).catch(() => {}); } catch (_) {} };
    const extOrig = () => {
      try { return String(api.runtime.getURL('') || '').replace(/\/+$/, ''); } catch (_) { return ''; }
    };

    let cfg = defaultConfig();
    let uploads = {};
    let batchPolicies = {};
    const activeIds = new Set();
    const explicitQueue = new Set();
    let folderCache = new Map();
    let cachedAccessToken = { token: '', expiresAt: 0 };
    let gasHtmlBreakerUntil = 0;
    let scanTimer = null;
    let initScanTimer = null;
    let retryWakeTimer = null;
    let stopped = false;
    let pumping = false;
    let rescanRequested = false;
    let unlockedSecrets = { gasSecret: '', oauthClientSecret: '', oauthRefreshToken: '' };
    let vaultHooks = { isConfigured: () => false, isUnlocked: () => false, onMutate: null };

    const loaded = (async () => {
      try {
        const savedCfg = await DB.get(KV_CFG);
        if (savedCfg && typeof savedCfg === 'object') cfg = { ...defaultConfig(), ...savedCfg };
        const savedUp = await DB.get(KV_UPLOADS);
        if (savedUp && typeof savedUp === 'object' && !Array.isArray(savedUp)) uploads = savedUp;
        const savedPol = await DB.get(KV_POLICIES);
        if (savedPol && typeof savedPol === 'object' && !Array.isArray(savedPol)) batchPolicies = savedPol;
        for (const rec of Object.values(uploads)) {
          if (rec && rec.driveStatus === 'uploading') {
            rec.driveStatus = 'pending';
            rec.driveProgress = 0;
          }
        }
      } catch (e) {
        log('warn', '读取网盘配置失败：' + (e.message || e));
      }
    })();

    let persistTimer = null;
    function schedulePersistUploads() {
      clearTimeout(persistTimer);
      persistTimer = setTimeout(() => {
        persistTimer = null;
        DB.set(KV_UPLOADS, uploads).catch(() => {});
      }, 250);
      if (persistTimer && typeof persistTimer.unref === 'function') persistTimer.unref();
    }

    async function saveConfig(patch = {}) {
      await loaded;
      await V.ready;
      const next = { ...cfg };
      for (const k of ['enabled', 'autoUpload', 'shareLink']) {
        if (patch[k] !== undefined) next[k] = !!patch[k];
      }
      if (patch.mode && ['apps_script', 'oauth', 'rclone'].includes(patch.mode)) next.mode = patch.mode;
      if (patch.rootFolder !== undefined) next.rootFolder = cleanDrivePath(patch.rootFolder) || 'FlowBrowserVideos';
      if (patch.gasUrl !== undefined) {
        const gu = String(patch.gasUrl || '').trim();
        if (gu && !/^https:\/\//i.test(gu) && !/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(gu)) {
          throw Error('安全限制：Apps Script 部署链接必须使用 HTTPS 地址');
        }
        next.gasUrl = gu;
      }
      if (patch.rcloneRemote !== undefined) next.rcloneRemote = String(patch.rcloneRemote || '').trim() || 'gdrive:FlowBrowserVideos';
      if (patch.localMirrorDir !== undefined) next.localMirrorDir = assertSafeLocalMirrorDir(patch.localMirrorDir);
      if (patch.oauthClientId !== undefined) {
        const cid = String(patch.oauthClientId || '').trim();
        if (cid !== cfg.oauthClientId) cachedAccessToken = { token: '', expiresAt: 0 };
        next.oauthClientId = cid;
      }
      if (patch.oauthEmail !== undefined) next.oauthEmail = String(patch.oauthEmail || '').trim();

      await V.ready;
      const useVault = vaultHooks.isConfigured();
      let touchedSecret = false;
      let nextGasPlain = unlockedSecrets.gasSecret;
      let nextOAuthSecPlain = unlockedSecrets.oauthClientSecret;
      let nextOAuthRefPlain = unlockedSecrets.oauthRefreshToken;

      if (patch.gasSecret !== undefined && patch.gasSecret !== '***') {
        if (V.isLocked()) throw Error('主密码未解锁，请先在控制台解锁密码库');
        const gs = String(patch.gasSecret || '').trim();
        nextGasPlain = gs;
        touchedSecret = true;
        next.gasSecret = gs ? await V.enc(gs) : '';
        next.inVaultGas = false;
      }
      if (patch.oauthClientSecret !== undefined && patch.oauthClientSecret !== '***') {
        if (V.isLocked()) throw Error('主密码未解锁，请先在控制台解锁密码库');
        const cs = String(patch.oauthClientSecret || '').trim();
        nextOAuthSecPlain = cs;
        touchedSecret = true;
        next.oauthClientSecret = cs ? await V.enc(cs) : '';
        next.inVaultOAuth = false;
      }
      if (patch.oauthRefreshToken !== undefined && patch.oauthRefreshToken !== '***') {
        if (V.isLocked()) throw Error('主密码未解锁，请先在控制台解锁密码库');
        const rt = String(patch.oauthRefreshToken || '').trim();
        nextOAuthRefPlain = rt;
        touchedSecret = true;
        cachedAccessToken = { token: '', expiresAt: 0 };
        next.oauthRefreshToken = rt ? await V.enc(rt) : '';
        next.inVaultOAuth = false;
      }
      if (touchedSecret) {
        unlockedSecrets = {
          gasSecret: nextGasPlain || '',
          oauthClientSecret: nextOAuthSecPlain || '',
          oauthRefreshToken: nextOAuthRefPlain || ''
        };
      }

      if (next.mode === 'apps_script' && next.gasUrl && patch.enabled === undefined) next.enabled = true;
      if (next.mode === 'oauth' && (next.oauthRefreshToken || next.inVaultOAuth) && patch.enabled === undefined) next.enabled = true;
      if (next.mode === 'rclone' && next.rcloneRemote && patch.enabled === undefined) next.enabled = true;

      const gasMetaChanged = patch.gasUrl !== undefined && next.gasUrl !== cfg.gasUrl;
      const oauthMetaChanged = patch.oauthClientId !== undefined && next.oauthClientId !== cfg.oauthClientId;
      cfg = next;
      gasHtmlBreakerUntil = 0;
      folderCache.clear();
      await DB.set(KV_CFG, cfg);
      if (useVault && vaultHooks.isUnlocked() && (touchedSecret || ((gasMetaChanged || oauthMetaChanged) && (cfg.gasSecret || cfg.oauthRefreshToken || cfg.inVaultGas || cfg.inVaultOAuth)))) {
        await vaultHooks.onMutate?.({
          gasUrl: cfg.gasUrl || '',
          oauthClientId: cfg.oauthClientId || '',
          ...unlockedSecrets
        });
      }
      notify();
      void scanAndPump();
      return publicConfig();
    }

    function isConfigured() {
      if (cfg.mode === 'apps_script') return /^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec\b/i.test(cfg.gasUrl || '');
      if (cfg.mode === 'oauth') return !!(cfg.oauthClientId && (cfg.oauthRefreshToken || cfg.inVaultOAuth || unlockedSecrets.oauthRefreshToken));
      if (cfg.mode === 'rclone') return /^[A-Za-z0-9_.-]+:.+/.test(cfg.rcloneRemote || '');
      return false;
    }

    function publicConfig() {
      return {
        enabled: !!cfg.enabled,
        autoUpload: !!cfg.autoUpload,
        configured: isConfigured(),
        mode: cfg.mode,
        rootFolder: cfg.rootFolder || 'FlowBrowserVideos',
        shareLink: cfg.shareLink !== false,
        gasUrl: cfg.gasUrl || '',
        hasGasSecret: !!(cfg.gasSecret || cfg.inVaultGas || unlockedSecrets.gasSecret),
        oauthClientId: cfg.oauthClientId || '',
        hasOAuthSecret: !!(cfg.oauthClientSecret || unlockedSecrets.oauthClientSecret),
        hasOAuthToken: !!(cfg.oauthRefreshToken || cfg.inVaultOAuth || unlockedSecrets.oauthRefreshToken),
        oauthEmail: cfg.oauthEmail || '',
        rcloneRemote: cfg.rcloneRemote || 'gdrive:FlowBrowserVideos',
        localMirrorDir: cfg.localMirrorDir || '',
        gasTemplate: GAS_SCRIPT_TEMPLATE
      };
    }

    async function setBatchPolicy(batchKey, policy) {
      if (!batchKey) return;
      await loaded;
      const prev = batchPolicies[batchKey] || {};
      batchPolicies[batchKey] = {
        uploadToDrive: policy.uploadToDrive !== undefined ? !!policy.uploadToDrive : prev.uploadToDrive,
        driveFolder: policy.driveFolder ? cleanDrivePath(policy.driveFolder) : (prev.driveFolder || ''),
        deliveryMode: policy.deliveryMode || prev.deliveryMode || '',
        createdAt: Date.now()
      };
      const keys = Object.keys(batchPolicies);
      if (keys.length > 500) {
        keys.sort((a, b) => (batchPolicies[a]?.createdAt || 0) - (batchPolicies[b]?.createdAt || 0));
        for (const old of keys.slice(0, keys.length - 400)) delete batchPolicies[old];
      }
      await DB.set(KV_POLICIES, batchPolicies);
    }

    let hostBridgeSecret = '';
    async function callHostInternal(path, method = 'GET', body = null, timeoutMs = 30000) {
      if (path !== '/internal/bootstrap' && !hostBridgeSecret) {
        await callHostInternal('/internal/bootstrap', 'GET', null, 5000).catch(() => null);
      }
      const aiBase = root.BAM_AI_ORIGIN || 'http://127.0.0.1:19774';
      const sep = path.includes('?') ? '&' : '?';
      const url = `${aiBase}${path}${sep}ext=${encodeURIComponent(extOrig())}`;
      const opt = {
        method,
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'X-BAM-Ext': '1'
        }
      };
      if (hostBridgeSecret) opt.headers['X-BAM-Bridge'] = hostBridgeSecret;
      if (body !== null) {
        opt.headers['Content-Type'] = 'application/json';
        opt.body = JSON.stringify(body);
      }
      const r = await fetch(url, opt);
      const data = await r.json().catch(() => ({}));
      if (!r.ok && !data.error) throw Error(`宿主桥接 HTTP ${r.status}`);
      if (data?.bridgeSecret) hostBridgeSecret = String(data.bridgeSecret);
      return data;
    }

    let tokenRefreshInFlight = null;
    function invalidateOAuthToken() {
      cachedAccessToken = { token: '', expiresAt: 0 };
    }

    async function getOAuthAccessToken() {
      if (cachedAccessToken.token && Date.now() < cachedAccessToken.expiresAt - 60000) {
        return cachedAccessToken.token;
      }
      if (tokenRefreshInFlight) return tokenRefreshInFlight;
      tokenRefreshInFlight = (async () => {
        await V.ready;
        const clientId = cfg.oauthClientId;
        let clientSecret = unlockedSecrets.oauthClientSecret || '';
        let refreshToken = unlockedSecrets.oauthRefreshToken || '';
        if (!refreshToken && cfg.oauthRefreshToken) {
          if (V.isLocked()) throw Error('主密码未解锁，无法读取 Google 网盘授权令牌');
          clientSecret = cfg.oauthClientSecret ? await V.dec(cfg.oauthClientSecret) : '';
          refreshToken = cfg.oauthRefreshToken ? await V.dec(cfg.oauthRefreshToken) : '';
          if (refreshToken) {
            unlockedSecrets.oauthRefreshToken = refreshToken;
            unlockedSecrets.oauthClientSecret = clientSecret;
          }
        } else if (!refreshToken && cfg.inVaultOAuth) {
          throw Error('密码库已锁定且 Google 网盘授权令牌尚未同步到本地缓存：请先在控制台解锁密码库一次完成同步');
        }
        if (!clientId || !refreshToken) throw Error('未配置 Google OAuth Client ID 或 Refresh Token');

        const params = new URLSearchParams({
          client_id: clientId,
          refresh_token: refreshToken,
          grant_type: 'refresh_token'
        });
        if (clientSecret) params.set('client_secret', clientSecret);

        const r = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: params.toString(),
          signal: AbortSignal.timeout(25000)
        });
        const data = await r.json().catch(() => ({}));
        if (!r.ok || !data.access_token) {
          throw Error('刷新 Google 网盘令牌失败：' + (data.error_description || data.error || `HTTP ${r.status}`));
        }
        cachedAccessToken = {
          token: data.access_token,
          expiresAt: Date.now() + (Number(data.expires_in) || 3500) * 1000
        };
        return cachedAccessToken.token;
      })().finally(() => {
        tokenRefreshInFlight = null;
      });
      return tokenRefreshInFlight;
    }

    async function grantPublicReadPermission(fileId) {
      if (!fileId || cfg.shareLink === false) return;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const permToken = await getOAuthAccessToken();
          const pr = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${permToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ role: 'reader', type: 'anyone' }),
            signal: AbortSignal.timeout(15000)
          });
          if (pr.ok) return;
          if (pr.status === 401 && attempt === 0) {
            invalidateOAuthToken();
            continue;
          }
          log('warn', `设置网盘公开阅读权限返回 HTTP ${pr.status}（文件已上传成功，fileId=${fileId}）`);
          return;
        } catch (_) {
          return;
        }
      }
    }

    async function ensureOAuthFolder(folderPath, accessToken) {
      const clean = cleanDrivePath(folderPath || cfg.rootFolder || 'FlowBrowserVideos');
      if (folderCache.has(clean)) return folderCache.get(clean);
      const parts = clean.split('/').filter(Boolean);
      let parentId = 'root';
      let currentPath = '';
      for (const name of parts) {
        currentPath = currentPath ? `${currentPath}/${name}` : name;
        if (folderCache.has(currentPath)) {
          parentId = folderCache.get(currentPath).id;
          continue;
        }
        const escaped = name.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        const q = `name = '${escaped}' and '${parentId}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
        const listRes = await fetch(`https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=1`, {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(20000)
        });
        const listJson = await listRes.json().catch(() => ({}));
        if (listRes.status === 401) invalidateOAuthToken();
        if (!listRes.ok) throw Error('查询网盘目录失败：' + (listJson.error?.message || `HTTP ${listRes.status}`));

        let folderId = listJson.files?.[0]?.id || '';
        if (!folderId) {
          const createRes = await fetch('https://www.googleapis.com/drive/v3/files?fields=id,name', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              name,
              parents: [parentId],
              mimeType: 'application/vnd.google-apps.folder'
            }),
            signal: AbortSignal.timeout(20000)
          });
          const createJson = await createRes.json().catch(() => ({}));
          if (createRes.status === 401) invalidateOAuthToken();
          if (!createRes.ok || !createJson.id) throw Error('创建网盘目录失败：' + (createJson.error?.message || `HTTP ${createRes.status}`));
          folderId = createJson.id;
          if (cfg.shareLink !== false) {
            await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}/permissions`, {
              method: 'POST',
              headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({ role: 'reader', type: 'anyone' }),
              signal: AbortSignal.timeout(15000)
            }).catch(() => {});
          }
        }
        parentId = folderId;
        folderCache.set(currentPath, {
          id: folderId,
          url: `https://drive.google.com/drive/folders/${folderId}${cfg.shareLink !== false ? '?usp=sharing' : ''}`
        });
      }
      return folderCache.get(clean) || { id: parentId, url: `https://drive.google.com/drive/folders/${parentId}` };
    }

    async function readHeadBytes(blobOrBytes, maxBytes = 64) {
      if (!blobOrBytes) return new Uint8Array(0);
      if (blobOrBytes instanceof Uint8Array) return blobOrBytes.subarray(0, maxBytes);
      if (ArrayBuffer.isView(blobOrBytes)) {
        return new Uint8Array(blobOrBytes.buffer, blobOrBytes.byteOffset, Math.min(maxBytes, blobOrBytes.byteLength));
      }
      if (blobOrBytes instanceof ArrayBuffer) {
        return new Uint8Array(blobOrBytes, 0, Math.min(maxBytes, blobOrBytes.byteLength));
      }
      if (typeof Blob !== 'undefined' && blobOrBytes instanceof Blob) {
        const slice = blobOrBytes.slice(0, Math.min(maxBytes, blobOrBytes.size));
        if (typeof slice.arrayBuffer === 'function') {
          return new Uint8Array(await slice.arrayBuffer());
        }
        return new Uint8Array(await new Response(slice).arrayBuffer());
      }
      return new Uint8Array(0);
    }

    async function assertValidMediaBlob(blobOrBytes, { mimeType = '', fileName = '', minBytes = 1024, strictMagic = true } = {}) {
      const size = blobOrBytes
        ? (typeof blobOrBytes.size === 'number'
          ? blobOrBytes.size
          : (typeof blobOrBytes.byteLength === 'number' ? blobOrBytes.byteLength : 0))
        : 0;
      if (!(size > 0)) {
        throw Error('媒体文件无效：文件大小为 0 B');
      }
      if (minBytes > 0 && size < minBytes) {
        throw Error(`媒体文件无效：体积过小（${size} B < ${minBytes} B）`);
      }
      const head = await readHeadBytes(blobOrBytes, 64);
      if (head.length) {
        let ascii = '';
        for (let i = 0; i < Math.min(head.length, 32); i++) {
          const ch = head[i];
          ascii += (ch >= 32 && ch <= 126) ? String.fromCharCode(ch) : ' ';
        }
        const trimmed = ascii.trim().toLowerCase();
        if (
          trimmed.startsWith('<!doctype')
          || trimmed.startsWith('<html')
          || trimmed.startsWith('<head')
          || trimmed.startsWith('<body')
          || trimmed.startsWith('<?xml')
          || trimmed.startsWith('{"error"')
          || trimmed.startsWith('{"ok":false')
        ) {
          throw Error('媒体文件头损坏：内容为 HTML/JSON 错误页而非有效音视频/图片');
        }
        if (strictMagic && head.length >= 12) {
          const lowMime = String(mimeType || '').toLowerCase();
          const lowName = String(fileName || '').toLowerCase();
          const isPng = lowMime === 'image/png' || lowName.endsWith('.png');
          const isJpg = lowMime === 'image/jpeg' || /\.jpe?g$/i.test(lowName);
          const isWebp = lowMime === 'image/webp' || lowName.endsWith('.webp');
          const isWebm = lowMime === 'video/webm' || lowName.endsWith('.webm');
          const isMp4 = lowMime === 'video/mp4' || lowMime === 'video/quicktime' || /\.(mp4|mov|m4v)$/i.test(lowName);
          const isWav = lowMime === 'audio/wav' || lowName.endsWith('.wav');
          const isMp3 = lowMime === 'audio/mpeg' || lowName.endsWith('.mp3');
          if (isPng && !(head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4E && head[3] === 0x47)) {
            throw Error('媒体文件头损坏：非有效 PNG 头');
          }
          if (isJpg && !(head[0] === 0xFF && head[1] === 0xD8 && head[2] === 0xFF)) {
            throw Error('媒体文件头损坏：非有效 JPEG 头');
          }
          if (isWebp && !(head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46 && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50)) {
            throw Error('媒体文件头损坏：非有效 WebP 头');
          }
          if (isWebm && !(head[0] === 0x1A && head[1] === 0x45 && head[2] === 0xDF && head[3] === 0xA3)) {
            throw Error('媒体文件头损坏：非有效 WebM 头');
          }
          if (isMp4) {
            const box = String.fromCharCode(head[4], head[5], head[6], head[7]);
            if (!['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(box)) {
              throw Error(`媒体文件头损坏：非有效 MP4/MOV ISO-BMFF 头（${box}）`);
            }
          }
          if (isWav && !(head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46 && head[8] === 0x57 && head[9] === 0x41 && head[10] === 0x56 && head[11] === 0x45)) {
            throw Error('媒体文件头损坏：非有效 WAV 头');
          }
          if (isMp3 && !((head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) || (head[0] === 0xFF && (head[1] & 0xE0) === 0xE0))) {
            throw Error('媒体文件头损坏：非有效 MP3 头');
          }
        }
      }
      return { ok: true, size };
    }

    async function streamLocalVideoToResumableUrl(localPath, uploadUrl, onProgress) {
      const helperBase = root.BAM_HELPER_ORIGIN || 'http://127.0.0.1:19773';
      const baseVideoUrl = `${helperBase}/video?path=${encodeURIComponent(localPath)}&ext=${encodeURIComponent(extOrig())}`;
      const headRes = await fetch(baseVideoUrl, { method: 'HEAD', mode: 'cors', signal: AbortSignal.timeout(10000) });
      if (!headRes.ok) throw Error(`无法读取本地视频文件（HTTP ${headRes.status}）`);
      const totalBytes = Number(headRes.headers.get('content-length') || 0);
      if (!(totalBytes > 0)) throw Error('本地视频文件大小为 0');
      if (onProgress) onProgress(2);

      let offset = 0;
      let finalJson = null;
      while (offset < totalBytes) {
        const end = Math.min(offset + CHUNK_SIZE, totalBytes) - 1;
        const chunkLen = end - offset + 1;
        const sliceRes = await fetch(baseVideoUrl, {
          mode: 'cors',
          headers: { Range: `bytes=${offset}-${end}` },
          signal: AbortSignal.timeout(30000)
        });
        if (!sliceRes.ok && sliceRes.status !== 206) {
          throw Error(`读取本地视频分片失败（HTTP ${sliceRes.status}）`);
        }
        const chunkBlob = await sliceRes.blob();
        if (chunkBlob.size !== chunkLen) {
          throw Error(`视频分片长度异常（期望 ${chunkLen}，实际 ${chunkBlob.size}）`);
        }

        let putRes = null;
        let lastErr = null;
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            putRes = await fetch(uploadUrl, {
              method: 'PUT',
              headers: {
                'Content-Length': String(chunkLen),
                'Content-Range': `bytes ${offset}-${end}/${totalBytes}`
              },
              body: chunkBlob,
              signal: AbortSignal.timeout(120000)
            });
            if (putRes.status === 308 || putRes.status === 200 || putRes.status === 201) {
              lastErr = null;
              break;
            }
            const errTxt = await putRes.text().catch(() => '');
            lastErr = Error(`Google Drive 分片上传 HTTP ${putRes.status}: ${errTxt.slice(0, 160)}`);
            if (putRes.status === 401 || putRes.status === 403 || putRes.status === 404 || putRes.status === 410) {
              break;
            }
          } catch (e) {
            lastErr = e;
          }
          if (attempt < 3) {
            await new Promise(r => setTimeout(r, 1200 * attempt));
          }
        }
        if (lastErr) throw lastErr;

        offset = end + 1;
        if (onProgress) onProgress(Math.min(99, Math.max(2, Math.round((offset / totalBytes) * 100))));
        if (putRes && (putRes.status === 200 || putRes.status === 201)) {
          finalJson = await putRes.json().catch(() => ({}));
        }
      }
      return finalJson || {};
    }

    function getMuseBridge() {
      return deps.getMuseBridge ? deps.getMuseBridge() : (deps.museBridge || null);
    }

    function isMuseConfigured() {
      const mb = getMuseBridge();
      return !!(mb && mb.isConfigured && mb.isConfigured());
    }

    function encodeBytesToBase64(bytes) {
      const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      if (typeof Buffer === 'function') {
        return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString('base64');
      }
      const CHUNK = 0x8000;
      const parts = [];
      for (let i = 0; i < u8.length; i += CHUNK) {
        parts.push(String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK)));
      }
      return btoa(parts.join(''));
    }

    async function readLocalFileAsBase64(localPath, maxBytes = MAX_MUSE_BASE64_BYTES) {
      const helperBase = root.BAM_HELPER_ORIGIN || 'http://127.0.0.1:19773';
      const baseVideoUrl = `${helperBase}/video?path=${encodeURIComponent(localPath)}&ext=${encodeURIComponent(extOrig())}`;
      const headRes = await fetch(baseVideoUrl, { method: 'HEAD', mode: 'cors', signal: AbortSignal.timeout(10000) });
      if (!headRes.ok && headRes.status !== 405) {
        throw Error(`无法读取本地视频文件（HTTP ${headRes.status}）`);
      }
      const headLen = headRes.ok ? Number(headRes.headers.get('content-length') || 0) : 0;
      if (headLen > maxBytes) {
        throw Error(`本地文件体积超过 ${Math.round(maxBytes / (1024 * 1024))}MB 上限，跳过 base64 中转`);
      }
      const getRes = await fetch(baseVideoUrl, { mode: 'cors', cache: 'no-store', signal: AbortSignal.timeout(60000) });
      if (!getRes.ok && getRes.status !== 206) {
        throw Error(`读取本地视频文件失败（HTTP ${getRes.status}）`);
      }
      const resLen = Number(getRes.headers.get('content-length') || 0);
      if (resLen > maxBytes) {
        try { await getRes.body?.cancel?.(); } catch (_) {}
        throw Error(`本地文件体积超过 ${Math.round(maxBytes / (1024 * 1024))}MB 上限，跳过 base64 中转`);
      }
      const u8 = new Uint8Array(await getRes.arrayBuffer());
      if (!u8.length) throw Error('本地视频文件大小为 0');
      if (u8.length > maxBytes) {
        throw Error(`本地文件体积超过 ${Math.round(maxBytes / (1024 * 1024))}MB 上限，跳过 base64 中转`);
      }
      return encodeBytesToBase64(u8);
    }

    async function uploadLocalFileToMuseCloud(localPath, task, fileName, mimeType, onProgress) {
      const museBridge = getMuseBridge();
      if (!museBridge || !museBridge.isConfigured || !museBridge.isConfigured()) {
        return null;
      }
      const reviewMeta = task.autoSendToReview ? buildAutoReviewPayload(task, fileName) : {};
      const hasMultipart = typeof museBridge.cloudTransferMultipart === 'function';
      const hasBinary = typeof museBridge.cloudTransferBinary === 'function';

      if (!hasMultipart && !hasBinary) {
        const base64Data = await readLocalFileAsBase64(localPath);
        return await museBridge.cloudTransfer({
          taskId: task.id,
          sourceUrl: '',
          base64Data,
          fileName,
          mimeType,
          storeInMuseServer: true,
          ...reviewMeta
        });
      }

      const helperBase = root.BAM_HELPER_ORIGIN || 'http://127.0.0.1:19773';
      const baseVideoUrl = `${helperBase}/video?path=${encodeURIComponent(localPath)}&ext=${encodeURIComponent(extOrig())}`;
      const headRes = await fetch(baseVideoUrl, { method: 'HEAD', mode: 'cors', signal: AbortSignal.timeout(10000) });
      if (!headRes.ok && headRes.status !== 405) {
        throw Error(`无法读取本地视频文件（HTTP ${headRes.status}）`);
      }
      const totalBytes = headRes.ok ? Number(headRes.headers.get('content-length') || 0) : 0;
      if (headRes.ok && totalBytes === 0) {
        throw Error('本地媒体文件大小为 0 B，拒绝上传');
      }
      if (totalBytes > MAX_MUSE_STREAM_BYTES) {
        throw Error(`本地文件体积超过 ${Math.round(MAX_MUSE_STREAM_BYTES / (1024 * 1024))}MB 上限，跳过云端直传`);
      }

      const fallbackBase64IfLegacyWorker = async (err) => {
        const isNotFound = err?.status === 404 || /HTTP 404|\b404\b/i.test(String(err?.message || ''));
        if (!isNotFound) throw err;
        if (totalBytes > MAX_MUSE_BASE64_BYTES) {
          throw Error(`云端网关版本过旧不支持分片直传（文件 ${Math.round(totalBytes / (1024 * 1024))}MB 超过旧版 64MB 上限，请更新云端 Worker）`);
        }
        const base64Data = await readLocalFileAsBase64(localPath);
        return await museBridge.cloudTransfer({
          taskId: task.id,
          sourceUrl: '',
          base64Data,
          fileName,
          mimeType,
          storeInMuseServer: true,
          ...reviewMeta
        });
      };

      if (hasMultipart && (totalBytes > MUSE_UPLOAD_CHUNK_SIZE || !hasBinary) && totalBytes > 0) {
        try {
          return await museBridge.cloudTransferMultipart({
            taskId: task.id,
            fileName,
            mimeType,
            totalBytes,
            chunkSize: MUSE_UPLOAD_CHUNK_SIZE,
            onProgress,
            ...reviewMeta,
            readChunk: async (offset, end) => {
              const expectedLen = end - offset + 1;
              const sliceRes = await fetch(baseVideoUrl, {
                mode: 'cors',
                headers: { Range: `bytes=${offset}-${end}` },
                signal: AbortSignal.timeout(60000)
              });
              if (!sliceRes.ok && sliceRes.status !== 206) {
                throw Error(`读取本地视频分片失败（HTTP ${sliceRes.status}）`);
              }
              const chunkBlob = await sliceRes.blob();
              if (chunkBlob.size !== expectedLen) {
                throw Error(`视频分片长度异常（期望 ${expectedLen}，实际 ${chunkBlob.size}）`);
              }
              return chunkBlob;
            }
          });
        } catch (err) {
          return await fallbackBase64IfLegacyWorker(err);
        }
      }

      if (hasBinary) {
        try {
          const getRes = await fetch(baseVideoUrl, { mode: 'cors', cache: 'no-store', signal: AbortSignal.timeout(120000) });
          if (!getRes.ok && getRes.status !== 206) {
            throw Error(`读取本地视频文件失败（HTTP ${getRes.status}）`);
          }
          const blob = await getRes.blob();
          await assertValidMediaBlob(blob, { mimeType, fileName, minBytes: 1, strictMagic: false });
          if (blob.size > MAX_MUSE_STREAM_BYTES) {
            throw Error(`本地文件体积超过 ${Math.round(MAX_MUSE_STREAM_BYTES / (1024 * 1024))}MB 上限，跳过云端直传`);
          }
          return await museBridge.cloudTransferBinary({
            taskId: task.id,
            body: blob,
            fileName,
            mimeType,
            ...reviewMeta
          });
        } catch (err) {
          return await fallbackBase64IfLegacyWorker(err);
        }
      }

      const base64Data = await readLocalFileAsBase64(localPath);
      return await museBridge.cloudTransfer({
        taskId: task.id,
        sourceUrl: '',
        base64Data,
        fileName,
        mimeType,
        storeInMuseServer: true,
        ...reviewMeta
      });
    }

    function buildAutoReviewPayload(task, fileName) {
      return {
        autoSendToReview: true,
        batch: task.batchId || task.productId || new Date().toISOString().slice(0, 10),
        slot: task.slot || task.id,
        title: task.title || fileName || '',
        originAccountId: task.originAccountId || task.accountId || '',
        prompt: task.prompt || '',
        platform: task.platform || ''
      };
    }

    function notifyAutoSendToReview(task, fileName, cloudVideoUrl) {
      if (!cloudVideoUrl || typeof deps?.onAutoSendToReview !== 'function') return;
      void Promise.resolve(deps.onAutoSendToReview({
        id: `${task.batchId || 'raw'}_${task.id}_raw`,
        batchId: task.batchId || task.productId || new Date().toISOString().slice(0, 10),
        slot: task.slot || task.id,
        stageType: 'raw',
        title: task.title || fileName || '',
        originAccountId: task.originAccountId || task.accountId || '',
        prompt: task.prompt || '',
        platform: task.platform || '',
        consoleTaskId: task.id,
        cloudVideoUrl
      })).catch(() => {});
    }

    function inferTaskMediaSpec(task) {
      const raw = String(task?.file || task?.filePath || task?.filename || '').trim();
      const plat = String(task?.platform || '').toLowerCase();
      const isImageTask = plat === 'nanobanana'
        || plat === 'gpt'
        || plat === 'muses_image'
        || plat === 'muse_image'
        || String(task?.id || '').startsWith('nb_')
        || String(task?.id || '').startsWith('gpt_')
        || String(task?.id || '').startsWith('muses_img_');
      const isAudioTask = plat === 'gemini_tts' || plat === 'elevenlabs' || plat === 'tts' || task?.mediaType === 'audio';
      if (/\.png$/i.test(raw)) return { ext: '.png', mimeType: 'image/png' };
      if (/\.jpe?g$/i.test(raw)) return { ext: '.jpg', mimeType: 'image/jpeg' };
      if (/\.webp$/i.test(raw)) return { ext: '.webp', mimeType: 'image/webp' };
      if (/\.mp3$/i.test(raw)) return { ext: '.mp3', mimeType: 'audio/mpeg' };
      if (/\.wav$/i.test(raw)) return { ext: '.wav', mimeType: 'audio/wav' };
      if (/\.webm$/i.test(raw)) return { ext: '.webm', mimeType: 'video/webm' };
      if (/\.mov$/i.test(raw)) return { ext: '.mov', mimeType: 'video/quicktime' };
      if (isImageTask) return { ext: '.png', mimeType: 'image/png' };
      if (isAudioTask) return { ext: '.mp3', mimeType: 'audio/mpeg' };
      return { ext: '.mp4', mimeType: 'video/mp4' };
    }

    function targetPathForTask(task) {
      const policy = batchPolicies[task.batchId] || batchPolicies[task.productId] || null;
      const baseFolder = policy?.driveFolder || cfg.rootFolder || 'FlowBrowserVideos';
      const spec = inferTaskMediaSpec(task);
      const rawLocal = String(task.file || task.filePath || task.filename || '').replace(/\\/g, '/');
      const leaf = cleanSeg(rawLocal.split('/').filter(Boolean).pop() || `${task.id}${spec.ext}`) || `${task.id}${spec.ext}`;
      const finalLeaf = /\.(mp4|webm|mov|m4v|png|jpe?g|webp)$/i.test(leaf) ? leaf : `${leaf}${spec.ext}`;
      if (policy?.driveFolder) {
        return { folderPath: cleanDrivePath(baseFolder), fileName: finalLeaf, mimeType: spec.mimeType };
      }
      const platSub = cleanSeg(task.batchName || ({ flow: 'Flow', nanobanana: 'NanoBanana', gpt: 'ChatGPT', colab: 'Colab', dola: 'Dola', runninghub: 'RunningHub' }[task.platform] || 'Videos'));
      const folderPath = cleanDrivePath(`${baseFolder}/${platSub}`);
      return { folderPath, fileName: finalLeaf, mimeType: spec.mimeType };
    }

    function tripGasHtmlBreaker() {
      const now = Date.now();
      const alreadyTripped = now < gasHtmlBreakerUntil;
      gasHtmlBreakerUntil = now + GAS_HTML_BREAKER_MS;
      if (!alreadyTripped) {
        log('warn', 'Apps Script 部署权限异常返回 HTML，已自动熔断 30 分钟，改走 Cloudflare 云桥直传');
      }
    }

    async function callGas(payload) {
      if (!cfg.gasUrl) throw Error('尚未填写 Google Apps Script 部署链接');
      if (Date.now() < gasHtmlBreakerUntil) {
        throw Error('Apps Script 已处于 30 分钟熔断冷却期');
      }
      await V.ready;
      let secret = unlockedSecrets.gasSecret || '';
      if (!secret && cfg.gasSecret) {
        if (V.isLocked()) throw Error('主密码未解锁，无法读取 Google 网盘密钥');
        secret = await V.dec(cfg.gasSecret);
        if (secret) unlockedSecrets.gasSecret = secret;
      } else if (!secret && cfg.inVaultGas && !vaultHooks.isUnlocked()) {
        throw Error('密码库已锁定且 Google 网盘密钥尚未同步到本地缓存：请先在控制台解锁密码库一次完成同步');
      }
      if (Date.now() < gasHtmlBreakerUntil) {
        throw Error('Apps Script 已处于 30 分钟熔断冷却期');
      }
      const r = await fetch(cfg.gasUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ ...payload, secret }),
        redirect: 'follow',
        signal: AbortSignal.timeout(45000)
      });
      const text = await r.text();
      if (/<!doctype\s+html|<html\b/i.test(text)) {
        tripGasHtmlBreaker();
        throw Error('Apps Script 返回的不是 JSON（请确认部署权限已设为「任何人」）：' + text.slice(0, 120));
      }
      let data;
      try { data = JSON.parse(text); } catch (_) {
        tripGasHtmlBreaker();
        throw Error('Apps Script 返回的不是 JSON（请确认部署权限已设为「任何人」）：' + text.slice(0, 120));
      }
      if (!data || typeof data !== 'object') {
        tripGasHtmlBreaker();
        throw Error('Apps Script 返回的不是 JSON（请确认部署权限已设为「任何人」）：' + String(text).slice(0, 120));
      }
      if (!data.ok) {
        const errMsg = String(data.error || 'Apps Script 调用失败');
        if (/<!doctype\s+html|<html\b|返回的不是 JSON/i.test(errMsg)) {
          tripGasHtmlBreaker();
        }
        throw Error(errMsg);
      }
      return data;
    }

    async function initDirectUploadSession(task) {
      const { folderPath, fileName, mimeType } = targetPathForTask(task);
      const fullDrivePath = `${folderPath}/${fileName}`;
      if (cfg.mode === 'apps_script' && isConfigured()) {
        const init = await callGas({
          action: 'init_upload',
          folderPath,
          fileName,
          mimeType,
          shareLink: cfg.shareLink !== false
        });
        return {
          uploadUrl: init.uploadUrl,
          folderUrl: init.folderUrl || '',
          folderPath,
          fileName,
          mimeType,
          fullDrivePath,
          finalize: async (uploadedMeta = {}) => {
            const fileId = uploadedMeta.id || '';
            let viewUrl = fileId ? `https://drive.google.com/file/d/${fileId}/view?usp=sharing` : (uploadedMeta.webViewLink || '');
            let downloadUrl = fileId ? `https://drive.google.com/uc?id=${fileId}&export=download` : (uploadedMeta.webContentLink || '');
            if (fileId && cfg.shareLink !== false) {
              const fin = await callGas({ action: 'finalize_file', fileId, shareLink: true }).catch(() => null);
              if (fin?.viewUrl) viewUrl = fin.viewUrl;
              if (fin?.downloadUrl) downloadUrl = fin.downloadUrl;
            }
            return { fileId, viewUrl, downloadUrl, folderUrl: init.folderUrl || '', drivePath: fullDrivePath };
          }
        };
      }
      if (cfg.mode === 'oauth' && isConfigured()) {
        const accessToken = await getOAuthAccessToken();
        const folder = await ensureOAuthFolder(folderPath, accessToken);
        const initRes = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,webViewLink,webContentLink', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json; charset=UTF-8',
            'X-Upload-Content-Type': mimeType
          },
          body: JSON.stringify({ name: fileName, parents: [folder.id], mimeType }),
          signal: AbortSignal.timeout(25000)
        });
        const uploadUrl = initRes.headers.get('location') || '';
        if (initRes.status === 401) invalidateOAuthToken();
        if (!initRes.ok || !uploadUrl) {
          throw Error(`初始化 Google Drive 云端直传会话失败（HTTP ${initRes.status}）`);
        }
        return {
          uploadUrl,
          folderUrl: folder.url || '',
          folderPath,
          fileName,
          fullDrivePath,
          finalize: async (uploadedMeta = {}) => {
            const fileId = uploadedMeta.id || '';
            if (fileId && cfg.shareLink !== false) {
              await grantPublicReadPermission(fileId);
            }
            return {
              fileId,
              viewUrl: fileId ? `https://drive.google.com/file/d/${fileId}/view?usp=sharing` : (uploadedMeta.webViewLink || ''),
              downloadUrl: fileId ? `https://drive.google.com/uc?id=${fileId}&export=download` : (uploadedMeta.webContentLink || ''),
              folderUrl: folder.url || '',
              drivePath: fullDrivePath
            };
          }
        };
      }
      return null;
    }

    // Cloud-to-Cloud Direct Transfer (0 local download + 0 local upload when deliveryMode === 'cloud', or 0 local upload when 'both')
    // Also supports direct base64Data for cookie-gated Flow image URLs (e.g. Nano Banana /asb/...).
    async function deliverRemoteUrl(task, sourceUrl, opts = {}) {
      await loaded;
      const base64Data = typeof opts?.base64Data === 'string' ? opts.base64Data : '';
      if (opts?.blob !== undefined && opts?.blob !== null) {
        const specCheck = inferTaskMediaSpec(task);
        await assertValidMediaBlob(opts.blob, {
          mimeType: opts?.mimeType || specCheck.mimeType,
          fileName: task?.file || task?.filename || '',
          minBytes: opts?.minBytes ?? 1024,
          strictMagic: opts?.strictMagic !== false
        });
      }
      if (opts?.base64Data !== undefined && !base64Data) {
        throw Error('媒体文件无效：base64 数据为空（0 B）');
      }
      if (!base64Data && (!sourceUrl || !/^https:\/\//i.test(sourceUrl))) {
        return { handled: false, skipLocalDownload: false };
      }
      const pol = batchPolicies[task.batchId] || batchPolicies[task.productId] || null;
      const mode = task.deliveryMode || pol?.deliveryMode || '';
      const wantDrive = pol?.uploadToDrive !== undefined ? !!pol.uploadToDrive : (mode === 'cloud' || mode === 'both' || !!(cfg.enabled && cfg.autoUpload));
      const museBridge = getMuseBridge();
      const museReady = isMuseConfigured();
      const driveReady = isConfigured();

      if (!wantDrive && mode !== 'cloud' && mode !== 'both') {
        return { handled: false, skipLocalDownload: false };
      }
      if (!museReady && !driveReady) {
        return { handled: false, skipLocalDownload: false };
      }

      const { folderPath, fileName, mimeType } = targetPathForTask(task);
      const fullDrivePath = `${folderPath}/${fileName}`;
      const prevUpload = uploads[task.id] ? { ...uploads[task.id] } : null;
      uploads[task.id] = {
        ...(prevUpload || {}),
        driveStatus: 'uploading',
        driveProgress: 15,
        driveError: '',
        updatedAt: Date.now()
      };
      schedulePersistUploads();
      notify();

      let cloudVideoUrl = '';
      let driveResult = null;
      let tr = null;

      // Path 1: Cloudflare Worker (Muse Cloud Relay) pulls sourceUrl at 10Gbps edge speed -> R2 (Muse Server) + Google Drive resumable uploadUrl
      if (museReady) {
        try {
          const sessionInit = (wantDrive && driveReady) ? await initDirectUploadSession(task).catch(() => null) : null;
          tr = await museBridge.cloudTransfer({
            taskId: task.id,
            sourceUrl: sourceUrl || '',
            ...(base64Data ? { base64Data } : {}),
            fileName,
            mimeType: opts?.mimeType || mimeType,
            driveUploadUrl: sessionInit?.uploadUrl || '',
            storeInMuseServer: true,
            ...(task.autoSendToReview === true ? buildAutoReviewPayload(task, fileName) : {})
          });
          if (tr?.ok) {
            cloudVideoUrl = tr.cloudVideoUrl || '';
            if (!cloudVideoUrl) {
              log('warn', `远程云网关直传返回空 cloudVideoUrl（taskId=${task.id}, bytes=${tr.bytes || 0}, storageBackend=${tr.storageBackend || 'none'}），继续回退下一通道`);
            }
            if (task.autoSendToReview === true && cloudVideoUrl) {
              notifyAutoSendToReview(task, fileName, cloudVideoUrl);
            }
            if (tr.driveUploaded && sessionInit) {
              driveResult = await sessionInit.finalize(tr.driveMeta || {});
            }
          } else if (tr && tr.ok === false) {
            log('warn', `远程云网关直传返回失败（taskId=${task.id}）：${tr.error || '未知错误'}，继续回退下一通道`);
          } else if (!tr) {
            log('warn', `远程云网关直传未执行（taskId=${task.id}：cloudTransfer 返回空），继续回退下一通道`);
          }
        } catch (e) {
          log('warn', `远程云网关直传未成功（taskId=${task.id}），继续回退下一通道：${e.message || e}`);
        }
      }

      // Path 2: Google Apps Script server-side pull_url (Google Server -> Google Drive directly, zero home bandwidth)
      // Skip GAS pull_url for cookie-gated Flow /asb/ images (GAS lacks container cookies and would pull a login HTML page).
      // Also skip Path 2 when cloudVideoUrl already succeeded unless Drive upload is explicitly wanted, configured, and not yet uploaded via Path 1.
      const skipGasPull = !!cloudVideoUrl && !(wantDrive && driveReady && !tr?.driveUploaded);
      if (!skipGasPull && !driveResult && !base64Data && wantDrive && driveReady && cfg.mode === 'apps_script' && sourceUrl && !/flow\.google\.com|\/asb\//i.test(sourceUrl)) {
        try {
          const pulled = await callGas({
            action: 'pull_url',
            sourceUrl,
            folderPath,
            fileName,
            mimeType,
            shareLink: cfg.shareLink !== false
          });
          if (pulled?.ok && pulled.fileId) {
            driveResult = {
              fileId: pulled.fileId,
              viewUrl: pulled.viewUrl || '',
              downloadUrl: pulled.downloadUrl || '',
              folderUrl: pulled.folderUrl || '',
              drivePath: fullDrivePath
            };
          }
        } catch (e) {
          if (!/30 分钟熔断冷却期/.test(String(e?.message || e))) {
            log('warn', `Apps Script 云端直拉未成功（${e.message || e}）`);
          }
        }
      }

      if (!driveResult && !cloudVideoUrl) {
        if (mode === 'both' && task?.id) {
          // Local-first dual-save: enqueue failed cloud upload into background retry queue while local download proceeds
          explicitQueue.add(task.id);
          uploads[task.id] = {
            ...(prevUpload || {}),
            driveStatus: 'pending',
            driveProgress: 0,
            tries: Math.max(1, Number(prevUpload?.tries || 0)),
            nextTryAt: Date.now() + 8000,
            driveError: '云端直传暂未成功，本地落盘后将自动后台补传',
            updatedAt: Date.now()
          };
          schedulePersistUploads();
          syncScanTimer();
          notify();
          return { handled: false, skipLocalDownload: false, queuedForRetry: true };
        }
        if (prevUpload) {
          uploads[task.id] = prevUpload;
        } else {
          delete uploads[task.id];
        }
        schedulePersistUploads();
        syncScanTimer();
        notify();
        return { handled: false, skipLocalDownload: false };
      }

      const finalView = driveResult?.viewUrl || cloudVideoUrl;
      const finalDl = driveResult?.downloadUrl || cloudVideoUrl;
      uploads[task.id] = {
        driveStatus: 'uploaded',
        driveProgress: 100,
        directCloud: true,
        cloudVideoUrl,
        driveFileId: driveResult?.fileId || '',
        driveViewUrl: finalView,
        driveDownloadUrl: finalDl,
        driveFolderUrl: driveResult?.folderUrl || '',
        drivePath: driveResult?.drivePath || fullDrivePath,
        mirrorPath: uploads[task.id]?.mirrorPath || '',
        driveError: '',
        tries: 1,
        updatedAt: Date.now()
      };
      schedulePersistUploads();
      notify();
      log('info', `云端零中转直达完成：${fileName} → ${finalView}`);
      return {
        handled: true,
        skipLocalDownload: mode === 'cloud',
        driveViewUrl: finalView,
        driveDownloadUrl: finalDl,
        driveFolderUrl: driveResult?.folderUrl || '',
        cloudVideoUrl
      };
    }

    async function downloadDriveInputFile(fileId) {
      await loaded;
      if (!fileId) return null;
      if (cfg.mode === 'oauth' && isConfigured()) {
        let token = await getOAuthAccessToken();
        const metaRes = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=name,mimeType`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(15000)
        }).catch(() => null);
        if (metaRes?.status === 401) {
          invalidateOAuthToken();
          token = await getOAuthAccessToken();
        }
        const meta = metaRes?.ok ? await metaRes.json().catch(() => ({})) : {};
        const binRes = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(60000)
        });
        if (binRes.status === 401) invalidateOAuthToken();
        if (binRes.ok) {
          return { blob: await binRes.blob(), name: meta.name || '', mimeType: meta.mimeType || '' };
        }
      }
      if (cfg.mode === 'apps_script' && isConfigured()) {
        const res = await callGas({ action: 'download_file', fileId }).catch(() => null);
        if (res?.ok && res.base64) {
          const bin = atob(String(res.base64).replace(/\s+/g, ''));
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          return {
            blob: new Blob([bytes], { type: res.mimeType || 'application/octet-stream' }),
            name: res.name || '',
            mimeType: res.mimeType || ''
          };
        }
      }
      return null;
    }

    async function uploadSingleTask(task) {
      // Try zero-local-bandwidth cloud pull first if task still has a fresh upstream HTTPS video/image URL
      const upstreamUrl = task.outputUrl || task.videoUrl || task.imageUrl || '';
      if (upstreamUrl && /^https:\/\//i.test(upstreamUrl) && !cfg.localMirrorDir && !/\/asb\//i.test(upstreamUrl)) {
        const cloudRes = await deliverRemoteUrl({ ...task, deliveryMode: 'both' }, upstreamUrl).catch(() => null);
        if (cloudRes?.handled && uploads[task.id]?.driveStatus === 'uploaded') {
          return uploads[task.id];
        }
      }

      const rawLocal = task.file || task.filePath || '';
      if (!rawLocal) throw Error('任务尚无本地媒体文件');
      const resolved = await callHostInternal(`/internal/resolve-video?path=${encodeURIComponent(rawLocal)}`).catch(() => null);
      const localPath = (resolved && resolved.exists && resolved.path) ? resolved.path : rawLocal;
      const { folderPath, fileName, mimeType } = targetPathForTask(task);
      const fullDrivePath = `${folderPath}/${fileName}`;

      // Optional secondary local mirror copy (never removes primary local file)
      let mirrorPath = '';
      let mirrorErr = '';
      if (cfg.localMirrorDir) {
        const safeMirrorDir = assertSafeLocalMirrorDir(cfg.localMirrorDir);
        const mr = await callHostInternal('/internal/mirror-copy', 'POST', {
          localFile: localPath,
          mirrorDir: safeMirrorDir,
          relPath: `${folderPath}/${fileName}`
        }).catch(e => ({ ok: false, error: e?.message || String(e) }));
        if (mr && mr.ok) mirrorPath = mr.mirrorPath || '';
        else if (mr?.error) mirrorErr = String(mr.error);
      }

      // If local file has no cloudVideoUrl yet and Muse Bridge is configured, stream/multipart upload local bytes (up to 300MB) to Muse cloud relay
      let cloudVideoUrl = String(uploads[task.id]?.cloudVideoUrl || '').trim();
      let museErr = '';
      const museBridge = getMuseBridge();
      if (!cloudVideoUrl && museBridge && museBridge.isConfigured && museBridge.isConfigured()) {
        try {
          const tr = await uploadLocalFileToMuseCloud(localPath, task, fileName, mimeType, pct => {
            if (uploads[task.id] && !isConfigured()) {
              uploads[task.id].driveProgress = pct;
              notify();
            }
          });
          if (tr?.ok && tr.cloudVideoUrl) {
            cloudVideoUrl = String(tr.cloudVideoUrl).trim();
            uploads[task.id] = {
              ...(uploads[task.id] || {}),
              cloudVideoUrl,
              updatedAt: Date.now()
            };
            schedulePersistUploads();
            notify();
            if (task.autoSendToReview) {
              notifyAutoSendToReview(task, fileName, cloudVideoUrl);
            }
          } else if (tr && tr.ok === false) {
            museErr = tr.error || 'Muse 云桥返回失败';
          }
        } catch (e) {
          museErr = String(e && e.message || e);
          log('warn', `Muse 云桥本地直传未成功（${task.id}）：${museErr}`);
        }
      }

      if (!isConfigured()) {
        if (cloudVideoUrl) {
          return {
            driveStatus: 'uploaded',
            driveProgress: 100,
            cloudVideoUrl,
            driveFileId: '',
            driveViewUrl: cloudVideoUrl,
            driveDownloadUrl: cloudVideoUrl,
            driveFolderUrl: '',
            drivePath: fullDrivePath,
            mirrorPath,
            driveError: ''
          };
        }
        if (mirrorPath) {
          return {
            driveStatus: 'uploaded',
            driveProgress: 100,
            driveFileId: '',
            driveViewUrl: '',
            driveDownloadUrl: '',
            driveFolderUrl: '',
            drivePath: fullDrivePath,
            mirrorPath,
            driveError: ''
          };
        }
        if (mirrorErr) throw Error(`本地镜像目录写入失败：${mirrorErr}`);
        if (museErr) throw Error(`Muse 云桥上传失败：${museErr}`);
        throw Error('尚未配置 Google 网盘连接（请在「设置 → AI 控制与 Google 网盘」中配置）');
      }

      const setProg = pct => {
        if (uploads[task.id]) {
          uploads[task.id].driveProgress = pct;
          notify();
        }
      };

      if (cfg.mode === 'apps_script') {
        try {
          const init = await callGas({
            action: 'init_upload',
            folderPath,
            fileName,
            mimeType,
            shareLink: cfg.shareLink !== false
          });
          const uploadedMeta = await streamLocalVideoToResumableUrl(localPath, init.uploadUrl, setProg);
          const fileId = uploadedMeta.id || '';
          let viewUrl = fileId ? `https://drive.google.com/file/d/${fileId}/view?usp=sharing` : (uploadedMeta.webViewLink || '');
          let downloadUrl = fileId ? `https://drive.google.com/uc?id=${fileId}&export=download` : (uploadedMeta.webContentLink || '');
          if (fileId && cfg.shareLink !== false) {
            const fin = await callGas({ action: 'finalize_file', fileId, shareLink: true }).catch(() => null);
            if (fin?.viewUrl) viewUrl = fin.viewUrl;
            if (fin?.downloadUrl) downloadUrl = fin.downloadUrl;
          }
          return {
            driveStatus: 'uploaded',
            driveProgress: 100,
            ...(cloudVideoUrl ? { cloudVideoUrl } : {}),
            driveFileId: fileId,
            driveViewUrl: viewUrl,
            driveDownloadUrl: downloadUrl,
            driveFolderUrl: init.folderUrl || '',
            drivePath: fullDrivePath,
            mirrorPath,
            driveError: ''
          };
        } catch (gasErr) {
          if (cloudVideoUrl) {
            if (!/30 分钟熔断冷却期/.test(String(gasErr?.message || gasErr))) {
              log('warn', `Apps Script 本地上传未成功，已保留 Cloudflare 云桥直链（${task.id}）：${gasErr?.message || gasErr}`);
            }
            return {
              driveStatus: 'uploaded',
              driveProgress: 100,
              cloudVideoUrl,
              driveFileId: '',
              driveViewUrl: cloudVideoUrl,
              driveDownloadUrl: cloudVideoUrl,
              driveFolderUrl: '',
              drivePath: fullDrivePath,
              mirrorPath,
              driveError: ''
            };
          }
          throw gasErr;
        }
      }

      if (cfg.mode === 'oauth') {
        const accessToken = await getOAuthAccessToken();
        const folder = await ensureOAuthFolder(folderPath, accessToken);
        const initRes = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,webViewLink,webContentLink', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json; charset=UTF-8',
            'X-Upload-Content-Type': mimeType
          },
          body: JSON.stringify({
            name: fileName,
            parents: [folder.id],
            mimeType
          }),
          signal: AbortSignal.timeout(25000)
        });
        const uploadUrl = initRes.headers.get('location') || '';
        if (initRes.status === 401) invalidateOAuthToken();
        if (!initRes.ok || !uploadUrl) {
          const errTxt = await initRes.text().catch(() => '');
          throw Error(`初始化 Google Drive 上传失败（HTTP ${initRes.status}）：${errTxt.slice(0, 160)}`);
        }
        const uploadedMeta = await streamLocalVideoToResumableUrl(localPath, uploadUrl, setProg);
        const fileId = uploadedMeta.id || '';
        if (fileId && cfg.shareLink !== false) {
          await grantPublicReadPermission(fileId);
        }
        return {
          driveStatus: 'uploaded',
          driveProgress: 100,
          ...(cloudVideoUrl ? { cloudVideoUrl } : {}),
          driveFileId: fileId,
          driveViewUrl: fileId ? `https://drive.google.com/file/d/${fileId}/view?usp=sharing` : (uploadedMeta.webViewLink || ''),
          driveDownloadUrl: fileId ? `https://drive.google.com/uc?id=${fileId}&export=download` : (uploadedMeta.webContentLink || ''),
          driveFolderUrl: folder.url || '',
          drivePath: fullDrivePath,
          mirrorPath,
          driveError: ''
        };
      }

      if (cfg.mode === 'rclone') {
        const baseRemote = String(cfg.rcloneRemote || 'gdrive:FlowBrowserVideos').replace(/\/+$/, '');
        const subPart = fullDrivePath.startsWith((cfg.rootFolder || 'FlowBrowserVideos') + '/')
          ? fullDrivePath.slice((cfg.rootFolder || 'FlowBrowserVideos').length + 1)
          : fullDrivePath;
        const remoteSpec = `${baseRemote}/${subPart}`;
        const rc = await callHostInternal('/internal/rclone-upload', 'POST', {
          localFile: localPath,
          remoteSpec
        }, 320000);
        if (!rc || !rc.ok) throw Error(rc?.error || 'rclone 上传失败');
        return {
          driveStatus: 'uploaded',
          driveProgress: 100,
          ...(cloudVideoUrl ? { cloudVideoUrl } : {}),
          driveFileId: '',
          driveViewUrl: rc.viewUrl || '',
          driveDownloadUrl: rc.viewUrl || '',
          driveFolderUrl: '',
          drivePath: remoteSpec,
          mirrorPath,
          driveError: ''
        };
      }

      throw Error('未知的 Google 网盘上传模式：' + cfg.mode);
    }

    function hasQueuedOrRetryWork() {
      if (activeIds.size > 0 || explicitQueue.size > 0) return true;
      for (const u of Object.values(uploads)) {
        if (u && (u.driveStatus === 'pending' || u.driveStatus === 'uploading')) return true;
      }
      return false;
    }

    function syncScanTimer() {
      if (stopped || !hasQueuedOrRetryWork()) {
        if (scanTimer) {
          clearInterval(scanTimer);
          scanTimer = null;
        }
        return;
      }
      if (!scanTimer) {
        scanTimer = setInterval(() => { void scanAndPump(); }, 4000);
        if (scanTimer && typeof scanTimer.unref === 'function') scanTimer.unref();
      }
    }

    function shouldAutoUploadTask(t) {
      if (!t || !['done', 'completed'].includes(t.status)) return false;
      const localFile = t.file || t.filePath || '';
      if (!localFile) return false;
      if (explicitQueue.has(t.id)) return true;
      const pol = batchPolicies[t.batchId] || batchPolicies[t.productId];
      if (pol && pol.uploadToDrive === false) return false;
      if (pol && pol.uploadToDrive === true) return isConfigured() || !!cfg.localMirrorDir || isMuseConfigured();
      return !!(cfg.enabled && cfg.autoUpload && (isConfigured() || !!cfg.localMirrorDir));
    }

    async function scanAndPump() {
      if (stopped) return;
      if (pumping) {
        rescanRequested = true;
        return;
      }
      pumping = true;
      rescanRequested = false;
      try {
        await loaded;
        if (stopped || !deps.listAllTasks) return;
        const canUpload = isConfigured() || !!cfg.localMirrorDir || isMuseConfigured();
        const hasExplicit = explicitQueue.size > 0;
        const hasPending = Object.values(uploads).some(u => u && u.driveStatus === 'pending');
        const hasAutoUpload = !!(cfg.enabled && cfg.autoUpload && canUpload);
        const hasBatchPolicy = canUpload && Object.values(batchPolicies).some(p => p && p.uploadToDrive === true);
        if (!hasExplicit && !hasPending && !hasAutoUpload && !hasBatchPolicy) return;
        const allTasks = await deps.listAllTasks().catch(() => []);
        const byId = new Map(allTasks.map(t => [t.id, t]));

        // Prune orphan pending uploads for deleted tasks & cap completed history at 1500 entries
        let uploadsPruned = false;
        for (const uid of Object.keys(uploads)) {
          const u = uploads[uid];
          if (!u) { delete uploads[uid]; uploadsPruned = true; continue; }
          if (!byId.has(uid) && !activeIds.has(uid) && u.driveStatus === 'pending') {
            delete uploads[uid];
            explicitQueue.delete(uid);
            uploadsPruned = true;
          }
        }
        const totalKeys = Object.keys(uploads);
        if (totalKeys.length > 1500) {
          const removable = totalKeys
            .filter(uid => !byId.has(uid) && !activeIds.has(uid) && uploads[uid]?.driveStatus !== 'uploading')
            .sort((a, b) => (uploads[a]?.updatedAt || 0) - (uploads[b]?.updatedAt || 0));
          const dropCount = totalKeys.length - 1500;
          for (let i = 0; i < Math.min(dropCount, removable.length); i++) {
            delete uploads[removable[i]];
            uploadsPruned = true;
          }
        }
        if (uploadsPruned) schedulePersistUploads();

        for (const t of allTasks) {
          if (!shouldAutoUploadTask(t)) continue;
          const cur = uploads[t.id];
          if (!cur) {
            uploads[t.id] = {
              driveStatus: 'pending',
              driveProgress: 0,
              tries: 0,
              nextTryAt: 0,
              updatedAt: Date.now()
            };
            schedulePersistUploads();
          }
        }

        const now = Date.now();
        let earliestRetryAt = 0;
        const readyIds = Object.keys(uploads).filter(id => {
          const u = uploads[id];
          if (!u || activeIds.has(id)) return false;
          if (!byId.has(id)) return false;
          if (u.driveStatus === 'pending') {
            const nextAt = u.nextTryAt || 0;
            if (now >= nextAt) return true;
            if (!earliestRetryAt || nextAt < earliestRetryAt) earliestRetryAt = nextAt;
          }
          return false;
        });

        if (earliestRetryAt > now && !stopped) {
          clearTimeout(retryWakeTimer);
          retryWakeTimer = setTimeout(() => {
            retryWakeTimer = null;
            if (!stopped) void scanAndPump();
          }, Math.max(250, Math.min(30000, earliestRetryAt - now)));
          if (retryWakeTimer && typeof retryWakeTimer.unref === 'function') retryWakeTimer.unref();
        }

        while (activeIds.size < 2 && readyIds.length) {
          const id = readyIds.shift();
          const task = byId.get(id);
          if (!task) continue;
          activeIds.add(id);
          void (async () => {
            try {
              uploads[id] = {
                ...(uploads[id] || {}),
                driveStatus: 'uploading',
                driveProgress: 1,
                driveError: '',
                updatedAt: Date.now()
              };
              schedulePersistUploads();
              notify();
              const res = await uploadSingleTask(task);
              explicitQueue.delete(id);
              uploads[id] = {
                ...res,
                tries: (uploads[id]?.tries || 0) + 1,
                updatedAt: Date.now()
              };
              log('info', `已上传网盘：${res.drivePath}${res.driveViewUrl ? ' → ' + res.driveViewUrl : ''}`);
            } catch (e) {
              const tries = (uploads[id]?.tries || 0) + 1;
              const msg = String(e && e.message || e);
              if (tries < 3 && !/尚未配置|主密码未解锁|不是 JSON|熔断冷却期|安全拦截|安全限制|体积超过/.test(msg)) {
                uploads[id] = {
                  ...(uploads[id] || {}),
                  driveStatus: 'pending',
                  driveProgress: 0,
                  tries,
                  nextTryAt: Date.now() + tries * 8000,
                  driveError: `第 ${tries} 次上传失败，稍后自动重试：${msg}`,
                  updatedAt: Date.now()
                };
              } else {
                explicitQueue.delete(id);
                uploads[id] = {
                  ...(uploads[id] || {}),
                  driveStatus: 'failed',
                  driveProgress: 0,
                  tries,
                  driveError: msg,
                  updatedAt: Date.now()
                };
                log('warn', `上传失败（${task.id}）：${msg}`);
              }
            } finally {
              activeIds.delete(id);
              schedulePersistUploads();
              notify();
              if (!stopped) {
                const t = setTimeout(() => { if (!stopped) void scanAndPump(); }, 200);
                if (t && typeof t.unref === 'function') t.unref();
              }
            }
          })();
        }
      } finally {
        pumping = false;
        syncScanTimer();
        if (rescanRequested && !stopped) {
          rescanRequested = false;
          const t = setTimeout(() => { if (!stopped) void scanAndPump(); }, 50);
          if (t && typeof t.unref === 'function') t.unref();
        }
      }
    }

    async function enqueueUpload({ taskId, batchId, driveFolder } = {}) {
      await loaded;
      if (batchId && driveFolder) {
        await setBatchPolicy(batchId, { uploadToDrive: true, driveFolder });
      }
      const allTasks = deps.listAllTasks ? await deps.listAllTasks() : [];
      const targets = allTasks.filter(t => {
        if (taskId && t.id === taskId) return true;
        if (batchId && (t.batchId === batchId || t.productId === batchId)) return true;
        return false;
      });
      if (!targets.length) throw Error('未找到对应的任务');
      let queued = 0;
      for (const t of targets) {
        if (!['done', 'completed'].includes(t.status) || !(t.file || t.filePath)) {
          if (t.batchId) await setBatchPolicy(t.batchId, { uploadToDrive: true, driveFolder });
          continue;
        }
        explicitQueue.add(t.id);
        uploads[t.id] = {
          ...(uploads[t.id] || {}),
          driveStatus: 'pending',
          driveProgress: 0,
          tries: 0,
          nextTryAt: 0,
          driveError: '',
          updatedAt: Date.now()
        };
        queued++;
      }
      schedulePersistUploads();
      syncScanTimer();
      notify();
      void scanAndPump();
      return { ok: true, queued, totalMatched: targets.length };
    }

    async function testConnection() {
      await loaded;
      if (cfg.mode === 'apps_script') {
        const res = await callGas({ action: 'ping', rootFolder: cfg.rootFolder || 'FlowBrowserVideos' });
        return { ok: true, mode: 'apps_script', folderUrl: res.folderUrl || '' };
      }
      if (cfg.mode === 'oauth') {
        const token = await getOAuthAccessToken();
        const folder = await ensureOAuthFolder(cfg.rootFolder || 'FlowBrowserVideos', token);
        return { ok: true, mode: 'oauth', folderUrl: folder.url || '' };
      }
      if (cfg.mode === 'rclone') {
        const boot = await callHostInternal('/internal/bootstrap');
        if (!boot.rcloneAvailable) throw Error('本机未检测到 rclone 可执行文件');
        return { ok: true, mode: 'rclone', remote: cfg.rcloneRemote };
      }
      throw Error('未知的网盘连接方式');
    }

    async function startOAuthFlow({ clientId, clientSecret } = {}) {
      await loaded;
      if (clientId || clientSecret) {
        await saveConfig({ mode: 'oauth', oauthClientId: clientId ?? cfg.oauthClientId, oauthClientSecret: clientSecret ?? undefined });
      }
      if (!cfg.oauthClientId) throw Error('请先填写 Google OAuth Client ID');
      const start = await callHostInternal('/internal/oauth-start', 'POST', {});
      if (!start?.ok || !start.redirectUri) throw Error('无法启动本地 OAuth 回调监听');

      const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
        client_id: cfg.oauthClientId,
        redirect_uri: start.redirectUri,
        response_type: 'code',
        scope: 'https://www.googleapis.com/auth/drive.file email',
        access_type: 'offline',
        prompt: 'consent',
        state: start.state
      }).toString();

      await api.tabs.create({ url: authUrl, active: true });

      const deadline = Date.now() + 240000;
      while (Date.now() < deadline && !stopped) {
        await new Promise(r => setTimeout(r, 1500));
        const p = await callHostInternal('/internal/oauth-poll').catch(() => null);
        if (!p || !p.done) continue;
        if (p.error || !p.code) throw Error('Google 授权未完成：' + (p.error || '没有授权码'));
        const secret = unlockedSecrets.oauthClientSecret || (cfg.oauthClientSecret ? await V.dec(cfg.oauthClientSecret) : '');
        const params = new URLSearchParams({
          code: p.code,
          client_id: cfg.oauthClientId,
          redirect_uri: start.redirectUri,
          grant_type: 'authorization_code'
        });
        if (secret) params.set('client_secret', secret);
        const tr = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: params.toString(),
          signal: AbortSignal.timeout(25000)
        });
        const tj = await tr.json().catch(() => ({}));
        if (!tr.ok || (!tj.refresh_token && !tj.access_token)) {
          throw Error('换取令牌失败：' + (tj.error_description || tj.error || `HTTP ${tr.status}`));
        }
        let email = '';
        if (tj.access_token) {
          const ur = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
            headers: { Authorization: `Bearer ${tj.access_token}` },
            signal: AbortSignal.timeout(10000)
          }).catch(() => null);
          const uj = ur && ur.ok ? await ur.json().catch(() => null) : null;
          if (uj?.email) email = uj.email;
        }
        await saveConfig({
          enabled: true,
          mode: 'oauth',
          oauthRefreshToken: tj.refresh_token || undefined,
          oauthEmail: email || cfg.oauthEmail
        });
        if (tj.access_token) {
          cachedAccessToken = { token: tj.access_token, expiresAt: Date.now() + (Number(tj.expires_in) || 3500) * 1000 };
        }
        log('info', '已完成 Google 网盘 OAuth 绑定' + (email ? `（${email}）` : ''));
        return publicConfig();
      }
      throw Error('等待网页授权超时（4分钟）');
    }

    function decorateTask(t) {
      if (!t) return t;
      const u = uploads[t.id];
      if (!u) return t;
      return {
        ...t,
        driveStatus: u.driveStatus || '',
        driveProgress: u.driveProgress || 0,
        directCloud: !!u.directCloud,
        cloudVideoUrl: u.cloudVideoUrl || t.cloudVideoUrl || '',
        driveFileId: u.driveFileId || t.driveFileId || '',
        driveViewUrl: u.driveViewUrl || t.driveViewUrl || '',
        driveDownloadUrl: u.driveDownloadUrl || t.driveDownloadUrl || '',
        driveFolderUrl: u.driveFolderUrl || '',
        drivePath: u.drivePath || '',
        mirrorPath: u.mirrorPath || '',
        driveError: u.driveError || ''
      };
    }

    function decorateTasks(list) {
      return Array.isArray(list) ? list.map(decorateTask) : [];
    }

    function getUploadInfo(taskId) {
      return uploads[taskId] || null;
    }

    function connect() {
      stopped = false;
      if (scanTimer) { clearInterval(scanTimer); scanTimer = null; }
      loaded.then(async () => {
        if (stopped) return;
        if (!isConfigured() && !V.isLocked() && extOrig()) {
          try {
            const boot = await callHostInternal('/internal/bootstrap').catch(() => null);
            const gb = boot?.gdriveBootstrap;
            if (gb && gb.gasUrl && /^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec\b/i.test(gb.gasUrl)) {
              await saveConfig({
                enabled: true,
                autoUpload: gb.autoUpload !== false,
                mode: 'apps_script',
                gasUrl: gb.gasUrl,
                gasSecret: gb.gasSecret || '',
                rootFolder: gb.rootFolder || 'FlowBrowserVideos',
                shareLink: gb.shareLink !== false
              });
              log('info', '已从本机配置自动启用 Google 网盘云直传');
            }
          } catch (_) {}
        }
        syncScanTimer();
        if (initScanTimer) clearTimeout(initScanTimer);
        initScanTimer = setTimeout(() => { initScanTimer = null; if (!stopped) void scanAndPump(); }, 2000);
        if (initScanTimer && typeof initScanTimer.unref === 'function') initScanTimer.unref();
      });
    }

    function disconnect() {
      stopped = true;
      rescanRequested = false;
      if (scanTimer) { clearInterval(scanTimer); scanTimer = null; }
      if (initScanTimer) { clearTimeout(initScanTimer); initScanTimer = null; }
      if (retryWakeTimer) { clearTimeout(retryWakeTimer); retryWakeTimer = null; }
      if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    }

    async function dispatch(msg = {}) {
      await loaded;
      const op = msg.op;
      if (op === 'state' || op === 'getConfig') return publicConfig();
      if (op === 'saveConfig' || op === 'setConfig') return saveConfig(msg.config || msg);
      if (op === 'test') return testConnection();
      if (op === 'oauthStart') return startOAuthFlow(msg);
      if (op === 'upload') return enqueueUpload(msg);
      if (op === 'setBatchPolicy') {
        await setBatchPolicy(msg.batchId, msg);
        return { ok: true };
      }
      throw Error('未知的 Google 网盘操作：' + op);
    }

    function setVaultHooks(hooks = {}) {
      vaultHooks = { ...vaultHooks, ...hooks };
    }

    async function exportLegacySecrets() {
      await loaded;
      if (V.isLocked()) return null;
      const gasSecret = cfg.gasSecret ? await V.dec(cfg.gasSecret).catch(() => '') : unlockedSecrets.gasSecret;
      const oauthClientSecret = cfg.oauthClientSecret ? await V.dec(cfg.oauthClientSecret).catch(() => '') : unlockedSecrets.oauthClientSecret;
      const oauthRefreshToken = cfg.oauthRefreshToken ? await V.dec(cfg.oauthRefreshToken).catch(() => '') : unlockedSecrets.oauthRefreshToken;
      if (!gasSecret && !oauthClientSecret && !oauthRefreshToken) return null;
      return {
        gasUrl: cfg.gasUrl || '',
        oauthClientId: cfg.oauthClientId || '',
        gasSecret: gasSecret || '',
        oauthClientSecret: oauthClientSecret || '',
        oauthRefreshToken: oauthRefreshToken || ''
      };
    }

    async function applyVaultSecrets(sec = null) {
      await loaded;
      await V.ready;
      if (!sec || (!sec.gasSecret && !sec.oauthClientSecret && !sec.oauthRefreshToken)) {
        return;
      }
      unlockedSecrets = {
        gasSecret: String(sec.gasSecret || '').trim(),
        oauthClientSecret: String(sec.oauthClientSecret || '').trim(),
        oauthRefreshToken: String(sec.oauthRefreshToken || '').trim()
      };
      let dirty = false;
      const secGasUrl = String(sec.gasUrl || '').trim();
      if (secGasUrl && !cfg.gasUrl && /^https:\/\//i.test(secGasUrl)) {
        cfg.gasUrl = secGasUrl;
        dirty = true;
      }
      const secClientId = String(sec.oauthClientId || '').trim();
      if (secClientId && !cfg.oauthClientId) {
        cfg.oauthClientId = secClientId;
        dirty = true;
      }
      if (!V.isLocked()) {
        const sealedGas = unlockedSecrets.gasSecret ? await V.enc(unlockedSecrets.gasSecret).catch(() => '') : '';
        const sealedCs = unlockedSecrets.oauthClientSecret ? await V.enc(unlockedSecrets.oauthClientSecret).catch(() => '') : '';
        const sealedRt = unlockedSecrets.oauthRefreshToken ? await V.enc(unlockedSecrets.oauthRefreshToken).catch(() => '') : '';
        if (sealedGas && (cfg.gasSecret !== sealedGas || cfg.inVaultGas)) {
          cfg.gasSecret = sealedGas;
          cfg.inVaultGas = false;
          dirty = true;
        }
        if ((sealedCs || sealedRt) && (cfg.oauthClientSecret !== sealedCs || cfg.oauthRefreshToken !== sealedRt || cfg.inVaultOAuth)) {
          if (sealedCs) cfg.oauthClientSecret = sealedCs;
          if (sealedRt) cfg.oauthRefreshToken = sealedRt;
          cfg.inVaultOAuth = false;
          dirty = true;
        }
      }
      if (dirty) {
        gasHtmlBreakerUntil = 0;
        await DB.set(KV_CFG, cfg);
      }
      notify();
      void scanAndPump();
    }

    function lockVaultSecrets() {
      // Google 网盘上传独立于密码库锁定状态，锁定密码库后保持可用，不清空授权令牌
      return;
    }

    return {
      connect,
      disconnect,
      dispatch,
      saveConfig,
      setConfig: saveConfig,
      downloadGate,
      getGasBreakerUntil: () => gasHtmlBreakerUntil,
      publicConfig: () => loaded.then(publicConfig),
      isConfigured: () => isConfigured(),
      setBatchPolicy,
      enqueueUpload,
      deliverRemoteUrl,
      downloadDriveInputFile,
      decorateTask,
      decorateTasks,
      targetPathForTask,
      getUploadInfo,
      setVaultHooks,
      exportLegacySecrets,
      applyVaultSecrets,
      lockVaultSecrets,
      assertValidMediaBlob,
      inferTaskMediaSpec,
      hasActiveScanTimer: () => Boolean(scanTimer),
      scanNow: scanAndPump
    };
  }

  root.BAMGDrive = { createGDrive, createDownloadGate, downloadGate, GAS_SCRIPT_TEMPLATE };
  root.BAMAssertValidMediaBlob = async (blobOrBytes, opts = {}) => {
    const g = createGDrive({ runtime: {} }, {});
    return g.assertValidMediaBlob(blobOrBytes, opts);
  };
})(typeof globalThis === 'object' ? globalThis : this);
