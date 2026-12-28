/* 网络 AI 云端直连桥接模块（内置一键/零配置长轮询 + 自动生成专属密钥，打开软件立即可用） */
(function (root) {
  'use strict';

  const KV_MUSE_CFG = 'museBridgeConfig';
  const DEFAULT_GATEWAY_URL = '';
  const DEFAULT_UPDATE_FEED_URL = 'https://golsaysea.github.io/new-muse/releases/latest.json';
  const CF_CLIENT_ID = '54d11594-84e4-41aa-b438-e81b8fa78ee7';
  const CF_OAUTH_SCOPES = 'account:read user:read workers:write workers_scripts:write workers_kv:write workers_routes:write workers_tail:read d1:write pages:write offline_access';

  function normalizeWorkerBase(raw) {
    let s = String(raw || '').trim();
    if (!s) return '';
    if (/^http:\/\//i.test(s)) {
      if (!/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/i.test(s)) {
        throw Error('安全限制：远程云端网关必须使用 HTTPS 加密连接');
      }
    } else if (!/^https:\/\//i.test(s)) {
      s = 'https://' + s;
    }
    s = s.replace(/\/+$/, '');
    s = s.replace(/\/(mcp|openapi\.json|bridge(?:\/.*)?)$/i, '');
    return s;
  }

  function safeWorkerBase(raw) {
    try { return normalizeWorkerBase(raw); } catch (_) { return ''; }
  }

  function isSafeUpdateDownloadUrl(rawUrl) {
    const u = String(rawUrl || '').trim();
    return /^https:\/\//i.test(u) || /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(u);
  }

  function isSameOriginUrl(urlA, urlB) {
    try {
      const a = new URL(String(urlA || '').trim());
      const b = new URL(String(urlB || '').trim());
      return a.origin === b.origin;
    } catch (_) {
      return false;
    }
  }

  function generateDeviceApiKey() {
    const bytes = new Uint8Array(32);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    let hex = '';
    for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
    return 'fbk_' + hex;
  }

  async function sha256Hex(raw) {
    const data = new TextEncoder().encode(String(raw || ''));
    const digest = await crypto.subtle.digest('SHA-256', data);
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
  }

  async function deriveClientKey(bridgeSecret) {
    const sec = String(bridgeSecret || '').trim();
    if (!sec) return '';
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      enc.encode(sec),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const sig = await crypto.subtle.sign('HMAC', key, enc.encode('huohu-mcp-client-v1'));
    const hex = [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
    return 'fbk_' + hex.slice(0, 48);
  }

  function maskApiKey(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (s.length <= 14) return s.slice(0, 4) + '••••';
    return s.slice(0, 8) + '••••' + s.slice(-4);
  }

  function defaultConfig() {
    return {
      enabled: true,
      workerUrl: DEFAULT_GATEWAY_URL,
      bridgeSecret: '',
      museToken: '',
      defaultDeliveryMode: 'cloud', // 'cloud' | 'both' | 'local'
      storeInMuseServer: true,
      autoUpdate: false,
      updateFeedUrl: DEFAULT_UPDATE_FEED_URL
    };
  }

  function createMuseBridge(api, deps = {}) {
    const DB = deps.db || root.BAMFlowDB;
    const V = root.BAMVault || { ready: Promise.resolve(), enc: async v => v || '', dec: async v => v || '', isLocked: () => false };
    const log = (lvl, msg) => {
      try { deps.log?.(lvl, '网络AI连接 | ' + msg); } catch (_) {}
    };
    const notify = () => {
      try { api.runtime?.sendMessage?.({ event: 'bam.flow.changed' })?.catch?.(() => {}); } catch (_) {}
      try { api.runtime?.sendMessage?.({ event: 'bam.muse.changed' })?.catch?.(() => {}); } catch (_) {}
    };

    let cfg = defaultConfig();
    let stopped = false;
    let loopRunning = false;
    let cachedKeyMask = '';
    let provisionPromise = null;
    let hostInstanceMode = 'main';
    let hostPackagedXpiSha256 = '';
    let hostBootFetched = false;
    let startupUpdateTimer = null;
    let periodicUpdateTimer = null;
    let unlockedSecrets = { bridgeSecret: '', museToken: '' };
    let vaultHooks = { isConfigured: () => false, isUnlocked: () => false, onMutate: null };
    let runtimeState = {
      connected: false,
      lastConnectedAt: 0,
      lastDeployedAt: 0,
      lastError: '',
      deploying: false,
      deployStatus: '',
      r2Available: false,
      handledCount: 0,
      transport: 'idle'
    };
    let activeAbort = null;
    let activeWs = null;
    let closeActiveWs = null;
    let wakePollSleep = null;
    let wsFallbackBase = '';
    let wsFallbackUntil = 0;
    const wsRoomOverrideByBase = new Map();

    const WS_PING_INTERVAL_MS = 25000;
    const WS_PONG_TIMEOUT_MS = 65000;
    const WS_HANDSHAKE_TIMEOUT_MS = 8000;
    const WS_REPLY_MAX_BYTES = 900 * 1024;
    const WS_FALLBACK_COOLDOWN_MS = 120000;
    const wsPingIntervalMs = Math.max(50, Number(deps.wsPingIntervalMs) || WS_PING_INTERVAL_MS);
    const wsPongTimeoutMs = Math.max(wsPingIntervalMs * 2 + 500, Number(deps.wsPongTimeoutMs) || WS_PONG_TIMEOUT_MS);
    const wsHandshakeTimeoutMs = Math.max(100, Number(deps.wsHandshakeTimeoutMs) || WS_HANDSHAKE_TIMEOUT_MS);

    function resolveWebSocketCtor() {
      if (Object.prototype.hasOwnProperty.call(deps, 'WebSocket')) {
        return typeof deps.WebSocket === 'function' ? deps.WebSocket : null;
      }
      if (typeof root.WebSocket === 'function') return root.WebSocket;
      if (typeof globalThis !== 'undefined' && typeof globalThis.WebSocket === 'function') return globalThis.WebSocket;
      return null;
    }

    async function deriveBridgeRoomName(secret) {
      const clean = String(secret || '').trim();
      if (/^fbk_[0-9a-f]{32,128}$/i.test(clean)) {
        const digest = await sha256Hex('flowbrowser-room-v1:' + clean.toLowerCase());
        return 'room_' + digest.slice(0, 40);
      }
      return 'singleton';
    }

    function buildBridgeWsUrl(base, bridgeKeyHash, roomName) {
      const wsBase = String(base || '')
        .replace(/^https:\/\//i, 'wss://')
        .replace(/^http:\/\//i, 'ws://');
      const params = new URLSearchParams();
      if (bridgeKeyHash) params.set('keyHash', bridgeKeyHash);
      if (roomName) params.set('room', roomName);
      const qs = params.toString();
      return `${wsBase}/bridge/ws${qs ? '?' + qs : ''}`;
    }

    function attachWsEvent(ws, eventName, handler) {
      if (typeof ws.addEventListener === 'function') {
        ws.addEventListener(eventName, handler);
      } else {
        ws['on' + eventName] = handler;
      }
    }

    function utf8ByteLength(str) {
      const s = String(str || '');
      if (typeof TextEncoder === 'function') {
        return new TextEncoder().encode(s).length;
      }
      return s.length * 2;
    }

    function interruptibleSleep(ms, setWake) {
      return new Promise(resolve => {
        const done = () => {
          clearTimeout(tid);
          setWake(null);
          resolve();
        };
        const tid = setTimeout(done, ms);
        if (tid && typeof tid.unref === 'function') tid.unref();
        setWake(done);
      });
    }

    function setDeployStage(status) {
      runtimeState.deploying = true;
      runtimeState.deployStatus = String(status || '');
      runtimeState.lastError = '';
      notify();
    }

    if (typeof V.onRekey === 'function') {
      V.onRekey(async t => {
        if (!cfg.bridgeSecret && !cfg.museToken) return;
        if (cfg.bridgeSecret) cfg.bridgeSecret = await t(cfg.bridgeSecret);
        if (cfg.museToken) cfg.museToken = await t(cfg.museToken);
        await DB.set(KV_MUSE_CFG, cfg);
      });
    }

    const loaded = (async () => {
      try {
        const saved = await DB.get(KV_MUSE_CFG);
        if (saved && typeof saved === 'object') {
          cfg = { ...defaultConfig(), ...saved };
        }
      } catch (e) {
        log('warn', '读取网络 AI 配置失败：' + (e.message || e));
      }
    })();

    function hasAnySecret() {
      return !!(cfg.bridgeSecret || cfg.inVault || unlockedSecrets.bridgeSecret || cfg.museToken || unlockedSecrets.museToken);
    }

    function hasLocalEncryptedSecret() {
      return !!(cfg.bridgeSecret || cfg.museToken);
    }

    function hasReadySecret() {
      if (unlockedSecrets.bridgeSecret || unlockedSecrets.museToken) return true;
      if (!V.isLocked() && hasLocalEncryptedSecret()) return true;
      return false;
    }

    function needsVaultUnlock() {
      if (hasReadySecret()) return false;
      const kpConfigured = !!vaultHooks.isConfigured();
      if (kpConfigured) return !vaultHooks.isUnlocked();
      return Boolean(V.isLocked());
    }

    function isConfigured() {
      return !!(cfg.workerUrl && hasAnySecret());
    }

    async function getSecrets() {
      if (unlockedSecrets.bridgeSecret || unlockedSecrets.museToken) {
        return {
          bridgeSecret: unlockedSecrets.bridgeSecret || unlockedSecrets.museToken,
          museToken: unlockedSecrets.museToken || unlockedSecrets.bridgeSecret
        };
      }
      await V.ready;
      if (!V.isLocked() && (cfg.bridgeSecret || cfg.museToken)) {
        const bridgeSecret = cfg.bridgeSecret ? await V.dec(cfg.bridgeSecret) : '';
        const museToken = cfg.museToken ? await V.dec(cfg.museToken) : '';
        if (bridgeSecret || museToken) {
          unlockedSecrets = {
            bridgeSecret: bridgeSecret || museToken,
            museToken: museToken || bridgeSecret
          };
          return {
            bridgeSecret: unlockedSecrets.bridgeSecret,
            museToken: unlockedSecrets.museToken
          };
        }
      }
      const kpConfigured = !!vaultHooks.isConfigured();
      const kpUnlocked = !!vaultHooks.isUnlocked();
      if (kpConfigured && !kpUnlocked) {
        throw Error('密码库未解锁，无法读取 API 密钥（请先解锁密码库）');
      }
      if (cfg.inVault) {
        throw Error(kpConfigured
          ? '当前密码库中未找到云端网关密钥（可能已删除或更换了密码库），请点击「重新部署网关」恢复'
          : '密码库已卸载导致云端网关密钥不可读，请重新挂载原密码库或点击「重新部署网关」恢复');
      }
      if (!kpConfigured && V.isLocked()) {
        throw Error('主密码未解锁，无法读取 API 密钥');
      }
      return { bridgeSecret: '', museToken: '' };
    }

    async function resolveDualSecrets() {
      const { bridgeSecret, museToken } = await getSecrets();
      const master = String(bridgeSecret || museToken || '').trim();
      const rawMuse = String(museToken || '').trim();
      const clientKey = (rawMuse && master && rawMuse !== master)
        ? rawMuse
        : (master ? await deriveClientKey(master) : '');
      return { bridgeSecret: master, clientKey };
    }

    async function refreshKeyMask() {
      if (unlockedSecrets.museToken || unlockedSecrets.bridgeSecret) {
        const master = String(unlockedSecrets.bridgeSecret || unlockedSecrets.museToken || '').trim();
        const rawMuse = String(unlockedSecrets.museToken || '').trim();
        const displayKey = (rawMuse && master && rawMuse !== master)
          ? rawMuse
          : (master ? await deriveClientKey(master).catch(() => master) : '');
        cachedKeyMask = maskApiKey(displayKey);
        return cachedKeyMask;
      }
      if (cfg.keyPreview && !cachedKeyMask) cachedKeyMask = cfg.keyPreview;
      if (needsVaultUnlock() || !isConfigured()) return cachedKeyMask;
      try {
        const { clientKey, bridgeSecret } = await resolveDualSecrets();
        cachedKeyMask = maskApiKey(clientKey || bridgeSecret);
      } catch (_) {}
      return cachedKeyMask;
    }

    function publicState() {
      const base = safeWorkerBase(cfg.workerUrl);
      return {
        enabled: !!cfg.enabled,
        configured: isConfigured(),
        connected: !!runtimeState.connected,
        lastConnectedAt: runtimeState.lastConnectedAt,
        lastDeployedAt: runtimeState.lastDeployedAt || 0,
        lastError: runtimeState.lastError,
        deploying: !!runtimeState.deploying,
        deployStatus: runtimeState.deployStatus || '',
        r2Available: !!runtimeState.r2Available,
        handledCount: runtimeState.handledCount,
        transport: runtimeState.transport || 'idle',
        workerUrl: base,
        defaultGatewayUrl: '',
        isDefaultGateway: false,
        mcpUrl: base ? `${base}/mcp` : '',
        openApiUrl: base ? `${base}/openapi.json` : '',
        apiKeyPreview: cachedKeyMask || cfg.keyPreview || '',
        hasBridgeSecret: !!(cfg.bridgeSecret || cfg.inVault || unlockedSecrets.bridgeSecret),
        hasMuseToken: !!(cfg.museToken || cfg.inVault || unlockedSecrets.museToken),
        defaultDeliveryMode: cfg.defaultDeliveryMode || 'cloud',
        storeInMuseServer: cfg.storeInMuseServer !== false,
        autoUpdate: cfg.autoUpdate !== false,
        updateFeedUrl: cfg.updateFeedUrl || DEFAULT_UPDATE_FEED_URL,
        instanceMode: hostInstanceMode,
        softwareUpdate: runtimeState.softwareUpdate || null
      };
    }

    async function saveConfig(patch = {}) {
      await loaded;
      await V.ready;
      const prevEnabled = cfg.enabled;
      const next = { ...cfg };
      if (patch.enabled !== undefined) next.enabled = !!patch.enabled;
      if (patch.workerUrl !== undefined) {
        next.workerUrl = normalizeWorkerBase(patch.workerUrl);
      }
      if (patch.defaultDeliveryMode && ['cloud', 'both', 'local'].includes(patch.defaultDeliveryMode)) {
        next.defaultDeliveryMode = patch.defaultDeliveryMode;
      }
      if (patch.storeInMuseServer !== undefined) next.storeInMuseServer = !!patch.storeInMuseServer;
      if (patch.autoUpdate !== undefined) next.autoUpdate = !!patch.autoUpdate;
      if (patch.updateFeedUrl !== undefined) {
        const rawFeed = String(patch.updateFeedUrl || '').trim();
        if (!rawFeed) {
          next.updateFeedUrl = DEFAULT_UPDATE_FEED_URL;
        } else if (/^https:\/\//i.test(rawFeed) || /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(rawFeed)) {
          next.updateFeedUrl = rawFeed;
        } else {
          throw Error('安全限制：自动更新源必须使用 HTTPS 加密地址');
        }
      }

      const useVault = vaultHooks.isConfigured();
      let touchedSecret = false;
      let nextBridgePlain = unlockedSecrets.bridgeSecret;
      let nextMusePlain = unlockedSecrets.museToken;

      if (patch.apiKey !== undefined && patch.apiKey !== '***') {
        const cleanKey = String(patch.apiKey || '').trim();
        nextBridgePlain = cleanKey;
        nextMusePlain = cleanKey;
        touchedSecret = true;
        cachedKeyMask = maskApiKey(cleanKey);
        const sealed = cleanKey && !V.isLocked() ? await V.enc(cleanKey) : '';
        next.bridgeSecret = sealed;
        next.museToken = sealed;
        next.inVault = Boolean(useVault && cleanKey && !sealed);
        next.keyPreview = cachedKeyMask;
      }
      if (patch.bridgeSecret !== undefined && patch.bridgeSecret !== '***') {
        const cleanBr = String(patch.bridgeSecret || '').trim();
        nextBridgePlain = cleanBr;
        touchedSecret = true;
        if (!patch.museToken && cleanBr && !nextMusePlain) cachedKeyMask = maskApiKey(cleanBr);
        const sealed = cleanBr && !V.isLocked() ? await V.enc(cleanBr) : '';
        next.bridgeSecret = sealed;
        next.inVault = Boolean(useVault && (cleanBr || nextMusePlain) && !sealed && !next.museToken);
        next.keyPreview = cachedKeyMask;
      }
      if (patch.museToken !== undefined && patch.museToken !== '***') {
        const cleanTok = String(patch.museToken || '').trim();
        nextMusePlain = cleanTok;
        touchedSecret = true;
        if (cleanTok) cachedKeyMask = maskApiKey(cleanTok);
        const sealed = cleanTok && !V.isLocked() ? await V.enc(cleanTok) : '';
        next.museToken = sealed;
        next.inVault = Boolean(useVault && (cleanTok || nextBridgePlain) && !sealed && !next.bridgeSecret);
        next.keyPreview = cachedKeyMask;
      }
      if (touchedSecret) {
        unlockedSecrets = { bridgeSecret: nextBridgePlain || '', museToken: nextMusePlain || '' };
      }
      if (next.workerUrl && (next.bridgeSecret || next.inVault || unlockedSecrets.bridgeSecret) && patch.enabled === undefined) {
        next.enabled = true;
      }

      const workerUrlChanged = next.workerUrl !== cfg.workerUrl;
      const enabledChanged = next.enabled !== prevEnabled;
      const connectionChanged = workerUrlChanged || enabledChanged || touchedSecret;
      if (workerUrlChanged || touchedSecret) {
        runtimeState.connected = false;
        runtimeState.lastConnectedAt = 0;
        runtimeState.transport = 'idle';
        wsFallbackBase = '';
        wsFallbackUntil = 0;
        wsRoomOverrideByBase.clear();
      }
      cfg = next;
      if (connectionChanged) {
        runtimeState.lastError = '';
      }
      if (!cfg.enabled) {
        runtimeState.connected = false;
        runtimeState.transport = 'idle';
      }
      await DB.set(KV_MUSE_CFG, cfg);
      if (useVault && vaultHooks.isUnlocked() && (touchedSecret || workerUrlChanged)) {
        const curSec = await getSecrets().catch(() => ({ bridgeSecret: '', museToken: '' }));
        if (curSec.bridgeSecret || curSec.museToken) {
          await vaultHooks.onMutate?.({ workerUrl: cfg.workerUrl || '', ...curSec });
        }
      }
      await refreshKeyMask();
      if (connectionChanged) {
        if (closeActiveWs) {
          try { closeActiveWs(); } catch (_) {}
        }
        if (activeAbort) {
          try { activeAbort.abort(); } catch (_) {}
        }
        if (wakePollSleep) wakePollSleep();
      }
      notify();
      if (connectionChanged && cfg.enabled && isConfigured() && !stopped) {
        void pollLoop();
      }
      return publicState();
    }

    let hostPackagedXpiMtime = 0;
    async function ensureHostBootstrap({ refreshSha = false } = {}) {
      if (hostBootFetched && !refreshSha) return null;
      try {
        const orig = String(api.runtime?.getURL?.('') || '').replace(/\/+$/, '');
        const aiBase = root.BAM_AI_ORIGIN || 'http://127.0.0.1:19774';
        if (!orig) return null;
        const r = await fetch(`${aiBase}/internal/bootstrap?ext=${encodeURIComponent(orig)}`, {
          headers: { 'X-BAM-Ext': '1' },
          signal: AbortSignal.timeout(2500)
        });
        const boot = r.ok ? await r.json().catch(err => { globalThis.__bamSwallow?.('mcp-bridge:bootstrap-json', err); return null; }) : null;
        if (boot) {
          hostBootFetched = true;
          if (boot.instanceMode) hostInstanceMode = String(boot.instanceMode);
          if (boot.bridgeSecret) cachedBridgeHostSecret = boot.bridgeSecret;
          if (typeof boot.packagedXpiSha256 === 'string') {
            hostPackagedXpiSha256 = boot.packagedXpiSha256.trim().toLowerCase();
          }
          if (Number(boot.packagedXpiMtime) > 0) {
            hostPackagedXpiMtime = Number(boot.packagedXpiMtime);
          }
        }
        return boot;
      } catch (err) {
        globalThis.__bamSwallow?.('mcp-bridge:bootstrap', err);
        return null;
      }
    }

    async function ensureProvisioned() {
      if (provisionPromise) return provisionPromise;
      provisionPromise = (async () => {
        await loaded;
        await V.ready;
        const boot = await ensureHostBootstrap();
        if (hasReadySecret()) {
          await refreshKeyMask();
          return true;
        }
        if (V.isLocked() || (cfg.inVault && !hasLocalEncryptedSecret() && vaultHooks.isConfigured() && !vaultHooks.isUnlocked())) {
          provisionPromise = null;
          return false;
        }
        try {
          if (!cfg.workerUrl && !hasAnySecret()) {
            const mb = boot?.museBootstrap;
            const candSecret = String(mb?.bridgeSecret || '').trim();
            if (mb && mb.workerUrl && /^fbk_[0-9a-f]{32,128}$/i.test(candSecret)) {
              const tok = String(mb.museToken || candSecret).trim();
              await saveConfig({
                enabled: cfg.enabled !== false,
                workerUrl: mb.workerUrl,
                bridgeSecret: candSecret,
                museToken: tok,
                defaultDeliveryMode: mb.defaultDeliveryMode || cfg.defaultDeliveryMode || 'cloud',
                storeInMuseServer: true
              });
              log('info', '已无缝继承本机云端连接配置（免重绑立即可用）');
              return true;
            }
          }
        } catch (err) {
          globalThis.__bamSwallow?.('mcp-bridge:provision-inherit', err);
        }
        if (hasAnySecret()) {
          await refreshKeyMask();
          return true;
        }

        // No hardcoded shared public gateway: wait until user deploys their own Cloudflare private Worker
        const freshMaster = generateDeviceApiKey();
        const freshClient = await deriveClientKey(freshMaster);
        await saveConfig({
          enabled: cfg.enabled !== false,
          workerUrl: normalizeWorkerBase(cfg.workerUrl),
          bridgeSecret: freshMaster,
          museToken: freshClient,
          defaultDeliveryMode: cfg.defaultDeliveryMode || 'cloud',
          storeInMuseServer: true
        });
        log('info', '已预生成专属密钥，部署个人 Cloudflare 私人云网关后即可使用');
        return true;
      })().finally(() => {
        provisionPromise = null;
      });
      return provisionPromise;
    }

    async function getCredentials() {
      await loaded;
      if (!hasAnySecret() && !needsVaultUnlock()) {
        await ensureProvisioned();
      }
      const base = normalizeWorkerBase(cfg.workerUrl);
      if (!base) throw Error('尚未部署私人云网关，请先点击「一键部署私人云」');
      const { clientKey } = await resolveDualSecrets();
      const apiKey = clientKey;
      if (!apiKey) throw Error('API 密钥尚未生成，请稍候重试');
      cachedKeyMask = maskApiKey(apiKey);
      return {
        mcpUrl: `${base}/mcp`,
        openApiUrl: `${base}/openapi.json`,
        apiKey,
        workerUrl: base,
        isDefaultGateway: false
      };
    }

    async function getConnectorPrompt() {
      const creds = await getCredentials();
      const promptText = [
        `连接我的火狐多账户管理（远程 MCP）：`,
        `名称：火狐多账户管理`,
        `协议：Streamable HTTP`,
        `URL：${creds.mcpUrl}`,
        `Bearer 密钥：${creds.apiKey}`,
        ``,
        `【AI 调度说明】提交 Colab / RunningHub 的 H3 任务（multi 多参考 / mv 数字人）时，H3 生成词优化（opt: true）默认已自动开启，无需询问是否开启优化，除非我明确要求原样锁定提示词不优化才传 opt: false。`
      ].join('\n');
      return {
        mcpUrl: creds.mcpUrl,
        openApiUrl: creds.openApiUrl,
        museToken: creds.apiKey,
        apiKey: creds.apiKey,
        promptText
      };
    }

    async function resetKey(workerUrl) {
      await loaded;
      const freshMaster = generateDeviceApiKey();
      const freshClient = await deriveClientKey(freshMaster);
      const newClientKeyHash = await sha256Hex(freshClient);
      const oldBase = safeWorkerBase(cfg.workerUrl);
      const targetUrl = workerUrl !== undefined
        ? normalizeWorkerBase(workerUrl)
        : normalizeWorkerBase(cfg.workerUrl);
      const revokeBase = oldBase || targetUrl;
      if (revokeBase) {
        try {
          const oldSec = await getSecrets().catch(() => null);
          const oldMaster = String(oldSec?.bridgeSecret || oldSec?.museToken || '').trim();
          if (oldMaster) {
            const oldKeyHash = await sha256Hex(oldMaster);
            await fetch(`${revokeBase}/bridge/revoke-room`, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${oldMaster}`,
                'X-BAM-Bridge-KeyHash': oldKeyHash,
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({ newClientKeyHash }),
              signal: AbortSignal.timeout(3500)
            }).catch(err => {
              globalThis.__bamSwallow?.('mcp-bridge:revoke-room-fetch', err);
            });
          }
        } catch (err) {
          globalThis.__bamSwallow?.('mcp-bridge:revoke-room', err);
        }
      }
      const state = await saveConfig({
        enabled: true,
        workerUrl: targetUrl,
        bridgeSecret: freshMaster,
        museToken: freshClient
      });
      return { state, apiKey: freshClient, mcpUrl: state.mcpUrl };
    }

    let lastNetFlushAt = 0;
    let kernelNetManaged = false;
    let lastProbeAt = 0;
    let lastProbeHint = '';

    // Flush Firefox's internal DNS cache (including negative NXDOMAIN cache) and dead pooled proxy/TLS sockets
    // via our local loopback kernel helper. NEVER prune live active connections, and skip kernel flush completely
    // during background polling or whenever live interactive WebSocket tabs (muse.ai / colab / flow / chatgpt) are open.
    async function hasLiveInteractiveWebTabs() {
      if (!api?.tabs?.query) return false;
      try {
        const tabs = await api.tabs.query({});
        return Array.isArray(tabs) && tabs.some(t => (
          t && !t.discarded && /^https:\/\/(?:[a-z0-9-]+\.)?(?:muse\.ai|metaaivm\.com|colab\.research\.google\.com|flow\.google\.com|labs\.google|chatgpt\.com|capcut\.com)\//i.test(String(t.url || ''))
        ));
      } catch (_) {
        return false;
      }
    }

    async function flushBrowserNetCache({ force = false } = {}) {
      if (!force) return kernelNetManaged;
      const now = Date.now();
      if (now - lastNetFlushAt < 30000) return kernelNetManaged;
      if (typeof deps.hasActiveTasks === 'function' && deps.hasActiveTasks()) return kernelNetManaged;
      if (await hasLiveInteractiveWebTabs()) return kernelNetManaged;
      lastNetFlushAt = now;
      const orig = String(api.runtime?.getURL?.('') || '').replace(/\/+$/, '');
      if (!orig) return kernelNetManaged;
      const helperBase = root.BAM_HELPER_ORIGIN || 'http://127.0.0.1:19773';
      const aiBase = root.BAM_AI_ORIGIN || 'http://127.0.0.1:19774';
      try {
        const r = await fetch(`${helperBase}/netflush?ext=${encodeURIComponent(orig)}`, {
          method: 'POST',
          headers: { 'X-BAM-Local': '1' },
          cache: 'no-store',
          signal: AbortSignal.timeout(1500)
        });
        if (r.ok) {
          kernelNetManaged = true;
          return true;
        }
      } catch (err) {
        globalThis.__bamSwallow?.('mcp-bridge:netflush-helper', err);
      }
      try {
        const hdrs = await getInternalHeaders(orig);
        const r2 = await fetch(`${aiBase}/internal/net-flush?ext=${encodeURIComponent(orig)}`, {
          method: 'POST',
          headers: hdrs,
          cache: 'no-store',
          signal: AbortSignal.timeout(1500)
        });
        if (r2.ok) {
          kernelNetManaged = true;
          return true;
        }
      } catch (err) {
        globalThis.__bamSwallow?.('mcp-bridge:netflush-ai', err);
      }
      return kernelNetManaged;
    }

    async function diagnoseWorkerNetworkError(rawMsg, flushed) {
      const msg = String(rawMsg || '');
      if (/API 密钥校验失败|HTTP 401|401\b/i.test(msg)) {
        return 'API 密钥与云端不匹配，请重新部署或核对密钥。';
      }
      if (!/NetworkError|Failed to fetch|Load failed|fetch/i.test(msg)) {
        return msg.slice(0, 160);
      }
      const inFirst20s = runtimeState.lastDeployedAt && (Date.now() - runtimeState.lastDeployedAt < 20000);
      if (inFirst20s) {
        return '新域名部署中，正在等待边缘节点就绪…';
      }
      const now = Date.now();
      if (lastProbeHint && now - lastProbeAt < 15000) {
        return lastProbeHint;
      }
      lastProbeAt = now;
      try {
        const host = (() => {
          try { return new URL(normalizeWorkerBase(cfg.workerUrl)).hostname; } catch (_) { return ''; }
        })();
        if (host && /\.workers\.dev$/i.test(host)) {
          const dohUrls = [
            `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=A`,
            `https://dns.google/resolve?name=${encodeURIComponent(host)}&type=A`
          ];
          for (const dUrl of dohUrls) {
            try {
              const dr = await fetch(dUrl, {
                method: 'GET',
                headers: { Accept: 'application/dns-json' },
                cache: 'no-store',
                credentials: 'omit',
                signal: AbortSignal.timeout(2500)
              });
              if (dr.ok) {
                const dj = await dr.json().catch(err => { globalThis.__bamSwallow?.('mcp-bridge:doh-json', err); return null; });
                if (dj && dj.Status === 3) {
                  lastProbeHint = '私人云网关域名（*.workers.dev）在 Cloudflare 上不存在或尚未启用（NXDOMAIN），请点击「一键部署私人云」重新部署。';
                  return lastProbeHint;
                }
                const inCertWindow = runtimeState.lastDeployedAt && (Date.now() - runtimeState.lastDeployedAt < 180000);
                if (inCertWindow && dj && dj.Status === 0 && Array.isArray(dj.Answer) && dj.Answer.length > 0) {
                  lastProbeHint = '新域名 HTTPS 证书正在 Cloudflare 边缘节点签发同步中（通常需 1～3 分钟），软件正在自动后台重连…';
                  return lastProbeHint;
                }
                break;
              }
            } catch (err) {
              globalThis.__bamSwallow?.('mcp-bridge:doh-fetch', err);
            }
          }
        }
        const probe = await fetch('https://api.cloudflare.com/client/v4/ips', {
          method: 'GET',
          cache: 'no-store',
          credentials: 'omit',
          signal: AbortSignal.timeout(3500)
        });
        if (probe.ok) {
          lastProbeHint = flushed
            ? '无法连接私人云网关（*.workers.dev 被当前代理节点拦截或本机/路由器缓存了旧 DNS）。软件已自动开启安全 DNS（Cloudflare）并关闭 HTTP/3；请切换代理节点（或开启 TUN/全局模式）后点击「重新检测」，也可点「浏览器自检」查看详情。'
            : '无法连接私人云网关（本机/路由器 DNS 未解析出 *.workers.dev 或网络拦截）。请在火狐「设置 → 隐私与安全 → 基于 HTTPS 的 DNS」开启安全 DNS（Cloudflare），或切换代理节点后点击「重新检测」。';
          return lastProbeHint;
        }
      } catch (err) {
        globalThis.__bamSwallow?.('mcp-bridge:cf-probe', err);
      }
      lastProbeHint = '无法连接私人云网关（本机网络或代理未连通 Cloudflare）。请检查网络或切换代理节点后点击「重新检测」，也可点「浏览器自检」查看详情。';
      return lastProbeHint;
    }

    async function testConnection({ quiet = false } = {}) {
      await loaded;
      const base = normalizeWorkerBase(cfg.workerUrl);
      if (!base) throw Error('尚未部署私人云网关，请先点击「一键部署私人云」');
      const { bridgeSecret, clientKey } = await resolveDualSecrets();
      if (!bridgeSecret) throw Error('API 密钥尚未就绪');
      const bridgeKeyHash = await sha256Hex(bridgeSecret);
      const clientKeyHash = clientKey ? await sha256Hex(clientKey) : '';
      const sendPing = () => fetch(`${base}/bridge/ping`, {
        method: 'POST',
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${bridgeSecret}`,
          'X-BAM-Bridge-KeyHash': bridgeKeyHash,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          version: api.runtime?.getManifest?.()?.version || '1.8.4',
          ...(clientKeyHash ? { clientKeyHash } : {})
        }),
        signal: AbortSignal.timeout(12000)
      });
      let r;
      try {
        r = await sendPing();
      } catch (firstErr) {
        const flushed = await flushBrowserNetCache({ force: true });
        await new Promise(res => setTimeout(res, 500));
        try {
          r = await sendPing();
        } catch (secondErr) {
          const friendly = await diagnoseWorkerNetworkError(secondErr?.message || secondErr || firstErr, flushed);
          if (!quiet) {
            runtimeState.connected = false;
            runtimeState.lastError = friendly;
            notify();
          }
          throw Error(friendly);
        }
      }
      const data = await r.json().catch(() => ({}));
      if (!r.ok || !data.ok) {
        const rawErr = data.error || `云端网关返回 HTTP ${r.status}`;
        const errText = (r.status === 401 || /API 密钥校验失败|401\b/i.test(rawErr))
          ? 'API 密钥与云端不匹配，请重新部署或核对密钥。'
          : rawErr;
        if (!quiet) {
          runtimeState.connected = false;
          runtimeState.lastError = errText;
          notify();
        }
        throw Error(errText);
      }
      runtimeState.connected = true;
      runtimeState.lastConnectedAt = Date.now();
      runtimeState.lastError = '';
      lastProbeHint = '';
      runtimeState.r2Available = !!data.r2Available;
      notify();
      return { ok: true, r2Available: !!data.r2Available, mcpUrl: `${base}/mcp` };
    }

    const updater = root.BAMSoftwareUpdater ? root.BAMSoftwareUpdater.createSoftwareUpdater({
      api,
      DB,
      V,
      KV_MUSE_CFG,
      DEFAULT_UPDATE_FEED_URL,
      getCfg: () => cfg,
      getRuntimeState: () => runtimeState,
      isConfigured,
      getSecrets,
      ensureHostBootstrap,
      getHostInfo: () => ({ hostInstanceMode, hostPackagedXpiSha256, hostPackagedXpiMtime }),
      setHostPackagedInfo: (sha, mtime) => { hostPackagedXpiSha256 = sha; hostPackagedXpiMtime = mtime; },
      getInternalHeaders,
      safeWorkerBase,
      normalizeWorkerBase,
      isSafeUpdateDownloadUrl,
      isSameOriginUrl,
      isIdleForUpdate: deps.isIdleForUpdate,
      isStopped: () => stopped,
      waitLoaded: () => loaded,
      interruptibleSleep,
      notify,
      log
    }) : null;
    const checkSoftwareUpdate = (...args) => updater
      ? updater.checkSoftwareUpdate(...args)
      : Promise.reject(Error('software-updater 模块未加载'));
    const applySoftwareUpdate = (...args) => updater
      ? updater.applySoftwareUpdate(...args)
      : Promise.reject(Error('software-updater 模块未加载'));
    const downloadSoftwareUpdate = (...args) => updater
      ? updater.downloadSoftwareUpdate(...args)
      : Promise.reject(Error('software-updater 模块未加载'));
    const publishSoftwareUpdate = (...args) => updater
      ? updater.publishSoftwareUpdate(...args)
      : Promise.reject(Error('software-updater 模块未加载'));

    // Ask Cloudflare Worker to pull a finished cloud video URL directly into Muse Server (R2) and/or Google Drive resumable uploadUrl
    async function cloudTransfer({ taskId, sourceUrl, base64Data, fileName, mimeType = 'video/mp4', driveUploadUrl = '', storeInMuseServer, autoSendToReview, batch, slot, title, originAccountId, prompt, platform } = {}) {
      await loaded;
      if (!cfg.enabled || !isConfigured()) return null;
      const base = normalizeWorkerBase(cfg.workerUrl);
      const { bridgeSecret } = await resolveDualSecrets();
      if (!base || !bridgeSecret) return null;
      const bridgeKeyHash = await sha256Hex(bridgeSecret);

      const wantStore = storeInMuseServer !== undefined ? !!storeInMuseServer : (cfg.storeInMuseServer !== false);
      if (!driveUploadUrl && !wantStore) return null;
      if (typeof base64Data === 'string' && base64Data.length > 88 * 1024 * 1024) {
        throw Error('超过 64 MiB 的大媒体文件禁止全量 base64 编码，请改用 <= 16 MiB 流式分片传输（cloudTransferMultipart）');
      }

      const r = await fetch(`${base}/bridge/transfer`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bridgeSecret}`,
          'X-BAM-Bridge-KeyHash': bridgeKeyHash,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          taskId: taskId || '',
          sourceUrl: sourceUrl || '',
          ...(base64Data ? { base64Data } : {}),
          fileName: fileName || `${taskId || Date.now()}.mp4`,
          mimeType,
          driveUploadUrl: driveUploadUrl || '',
          storeInMuseServer: wantStore,
          ...(autoSendToReview === true ? {
            autoSendToReview: true,
            batch: batch || '',
            slot: slot || '',
            title: title || '',
            originAccountId: originAccountId || '',
            prompt: prompt || '',
            platform: platform || ''
          } : {})
        }),
        signal: AbortSignal.timeout(300000)
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || !data.ok) {
        const err = Error(data.error || `云端中继直传失败（HTTP ${r.status}）`);
        err.status = r.status;
        throw err;
      }
      return data; // { ok: true, key, cloudVideoUrl, driveUploaded, driveMeta, bytes }
    }

    async function cloudTransferBinary({ taskId, body, fileName, mimeType = 'video/mp4', autoSendToReview, batch, slot, title, originAccountId, prompt, platform } = {}) {
      await loaded;
      if (!cfg.enabled || !isConfigured()) return null;
      const base = normalizeWorkerBase(cfg.workerUrl);
      const { bridgeSecret } = await resolveDualSecrets();
      if (!base || !bridgeSecret) return null;
      const bridgeKeyHash = await sha256Hex(bridgeSecret);
      const finalName = fileName || `${taskId || Date.now()}.mp4`;
      const meta = {
        taskId: taskId || '',
        fileName: finalName,
        mimeType,
        ...(autoSendToReview === true ? {
          autoSendToReview: true,
          batch: batch || '',
          slot: slot || '',
          title: title || '',
          originAccountId: originAccountId || '',
          prompt: prompt || '',
          platform: platform || ''
        } : {})
      };
      const qs = new URLSearchParams({
        taskId: String(taskId || ''),
        fileName: finalName,
        mimeType
      });
      const r = await fetch(`${base}/bridge/transfer-binary?${qs.toString()}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bridgeSecret}`,
          'X-BAM-Bridge-KeyHash': bridgeKeyHash,
          'Content-Type': mimeType || 'application/octet-stream',
          'X-Transfer-Meta': encodeURIComponent(JSON.stringify(meta))
        },
        body,
        signal: AbortSignal.timeout(300000)
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || !data.ok) {
        const err = Error(data.error || `云端二进制直传失败（HTTP ${r.status}）`);
        err.status = r.status;
        throw err;
      }
      return data;
    }

    async function cloudTransferMultipart({
      taskId,
      fileName,
      mimeType = 'video/mp4',
      totalBytes,
      blob,
      readChunk,
      chunkSize = 16 * 1024 * 1024,
      autoSendToReview,
      batch,
      slot,
      title,
      originAccountId,
      prompt,
      platform,
      onProgress
    } = {}) {
      await loaded;
      if (!cfg.enabled || !isConfigured()) return null;
      const base = normalizeWorkerBase(cfg.workerUrl);
      const { bridgeSecret } = await resolveDualSecrets();
      if (!base || !bridgeSecret) return null;
      const effectiveTotalBytes = Number(totalBytes) || (blob && typeof blob.size === 'number' ? blob.size : 0);
      const chunkReader = typeof readChunk === 'function'
        ? readChunk
        : (blob && typeof blob.slice === 'function'
          ? async (offset, end) => blob.slice(offset, end + 1)
          : null);
      if (!(effectiveTotalBytes > 0) || typeof chunkReader !== 'function') {
        throw Error('cloudTransferMultipart 缺少有效的 totalBytes 或 readChunk');
      }
      totalBytes = effectiveTotalBytes;
      readChunk = chunkReader;
      const bridgeKeyHash = await sha256Hex(bridgeSecret);
      const finalName = fileName || `${taskId || Date.now()}.mp4`;
      const authHeaders = {
        Authorization: `Bearer ${bridgeSecret}`,
        'X-BAM-Bridge-KeyHash': bridgeKeyHash
      };

      const initRes = await fetch(`${base}/bridge/transfer-multipart/init`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          taskId: taskId || '',
          fileName: finalName,
          mimeType,
          totalBytes: Number(totalBytes),
          ...(autoSendToReview === true ? {
            autoSendToReview: true,
            batch: batch || '',
            slot: slot || '',
            title: title || '',
            originAccountId: originAccountId || '',
            prompt: prompt || '',
            platform: platform || ''
          } : {})
        }),
        signal: AbortSignal.timeout(30000)
      });
      const initData = await initRes.json().catch(() => ({}));
      if (!initRes.ok || !initData.ok || !initData.uploadId) {
        const err = Error(initData.error || `初始化云端分片直传失败（HTTP ${initRes.status}）`);
        err.status = initRes.status;
        throw err;
      }

      const uploadId = initData.uploadId;
      const MAX_STREAM_CHUNK_BYTES = 16 * 1024 * 1024;
      const maxPart = Math.min(MAX_STREAM_CHUNK_BYTES, Math.max(5 * 1024 * 1024, Number(initData.maxChunkBytes) || MAX_STREAM_CHUNK_BYTES));
      const effectiveChunk = Math.min(maxPart, Math.max(5 * 1024 * 1024, Number(initData.chunkSize) || Number(chunkSize) || MAX_STREAM_CHUNK_BYTES));
      const parts = [];

      try {
        let offset = 0;
        let partNumber = 1;
        while (offset < totalBytes) {
          const end = Math.min(offset + effectiveChunk, totalBytes) - 1;
          const chunkBody = await readChunk(offset, end);
          let partData = null;
          let lastErr = null;
          for (let attempt = 1; attempt <= 3; attempt++) {
            try {
              const partUrl = `${base}/bridge/transfer-multipart/part?uploadId=${encodeURIComponent(uploadId)}&partNumber=${partNumber}`;
              const partRes = await fetch(partUrl, {
                method: 'PUT',
                headers: { ...authHeaders, 'Content-Type': 'application/octet-stream' },
                body: chunkBody,
                signal: AbortSignal.timeout(180000)
              });
              const pj = await partRes.json().catch(() => ({}));
              if (partRes.ok && pj.ok) {
                partData = pj;
                lastErr = null;
                break;
              }
              const err = Error(pj.error || `云端分片 #${partNumber} 上传失败（HTTP ${partRes.status}）`);
              err.status = partRes.status;
              lastErr = err;
              if (partRes.status === 400 || partRes.status === 401 || partRes.status === 403 || partRes.status === 404 || partRes.status === 413) {
                break;
              }
            } catch (e) {
              lastErr = e;
            }
            if (attempt < 3) {
              await new Promise(res => setTimeout(res, 1000 * attempt));
            }
          }
          if (lastErr || !partData) throw lastErr || Error(`云端分片 #${partNumber} 上传失败`);
          parts.push({ partNumber, etag: partData.etag });
          offset = end + 1;
          partNumber += 1;
          if (typeof onProgress === 'function') {
            try { onProgress(Math.min(99, Math.max(1, Math.round((offset / totalBytes) * 100)))); } catch (_) {}
          }
        }

        const compRes = await fetch(`${base}/bridge/transfer-multipart/complete`, {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ uploadId, parts }),
          signal: AbortSignal.timeout(60000)
        });
        const compData = await compRes.json().catch(() => ({}));
        if (!compRes.ok || !compData.ok) {
          const err = Error(compData.error || `合并云端分片失败（HTTP ${compRes.status}）`);
          err.status = compRes.status;
          throw err;
        }
        if (typeof onProgress === 'function') {
          try { onProgress(100); } catch (_) {}
        }
        return compData;
      } catch (err) {
        await fetch(`${base}/bridge/transfer-multipart/abort`, {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ uploadId }),
          signal: AbortSignal.timeout(10000)
        }).catch(() => {});
        throw err;
      }
    }

    function stripProtoKeys(val, depth = 0) {
      if (depth > 20 || val === null || typeof val !== 'object') return val;
      if (Array.isArray(val)) return val.map(v => stripProtoKeys(v, depth + 1));
      const out = {};
      for (const [k, v] of Object.entries(val)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        out[k] = stripProtoKeys(v, depth + 1);
      }
      return out;
    }

    async function handleIncomingRequest(req, base, bridgeSecret, bridgeKeyHash = '', replyWs = null) {
      let out;
      try {
        const reqPath = String(req?.path || '');
        if (reqPath === '/api/v1/software-update' || reqPath.startsWith('/api/v1/software-update/')) {
          out = {
            status: '200 OK',
            data: { ok: true, available: false, latest: null, legacyWorker: true }
          };
        } else {
          if (!deps.getRouteHandler) throw Error('AI 路由处理器未就绪');
          const routeFn = deps.getRouteHandler();
          if (!routeFn) throw Error('AI 路由处理器尚未初始化');

          const cleanQuery = stripProtoKeys(req.query && typeof req.query === 'object' ? req.query : {});
          const cleanBody = req.body && typeof req.body === 'object' ? stripProtoKeys(req.body) : req.body;
          const enriched = {
            ...req,
            remote: true,
            mcpMode: true,
            source: 'muse',
            query: cleanQuery,
            body: cleanBody
          };
          // Default remote batch/task submissions to configured delivery mode.
          // When user explicitly enabled 'both' (云端+本地双存), upgrade remote AI 'cloud' requests to 'both'
          // so remote AI still gets cloudVideoUrl AND the user's local copy is never silently skipped.
          if (req.method === 'POST' && ['/api/v1/batches', '/api/v1/tasks', '/api/v1/long-tasks'].includes(req.path) && enriched.body && typeof enriched.body === 'object') {
            enriched.body.remote = true;
            const cfgMode = ['cloud', 'both', 'local'].includes(String(cfg.defaultDeliveryMode || '').toLowerCase())
              ? String(cfg.defaultDeliveryMode).toLowerCase()
              : 'cloud';
            const enforceBoth = cfgMode === 'both';
            const normalizeNodeDelivery = node => {
              if (!node || typeof node !== 'object') return;
              const raw = String(node.deliveryMode || '').toLowerCase();
              const explicit = ['cloud', 'both', 'local'].includes(raw) ? raw : '';
              if (enforceBoth && (!explicit || explicit === 'cloud')) {
                node.deliveryMode = 'both';
                if (node.cloudOnly === true) node.cloudOnly = false;
                if (node.skipLocalDownload === true) node.skipLocalDownload = false;
              } else if (!explicit && node === enriched.body) {
                node.deliveryMode = cfgMode;
              }
              if (Array.isArray(node.items)) node.items.forEach(normalizeNodeDelivery);
              if (Array.isArray(node.products)) node.products.forEach(normalizeNodeDelivery);
              if (Array.isArray(node.segments)) node.segments.forEach(normalizeNodeDelivery);
              if (node.payload && typeof node.payload === 'object') normalizeNodeDelivery(node.payload);
              if (Array.isArray(node.steps)) node.steps.forEach(normalizeNodeDelivery);
            };
            normalizeNodeDelivery(enriched.body);
            if (enriched.body.uploadToDrive === undefined && typeof deps.isDriveConfigured === 'function' && deps.isDriveConfigured()) {
              enriched.body.uploadToDrive = true;
            }
          }
          out = await routeFn(enriched);
        }
      } catch (e) {
        out = {
          status: '400 Bad Request',
          data: { ok: false, error: String(e && e.message || e) }
        };
      }

      runtimeState.handledCount += 1;
      const replyStatus = out.status || '200 OK';
      const targetWs = (replyWs && replyWs.readyState === 1)
        ? replyWs
        : (activeWs && activeWs.readyState === 1 ? activeWs : null);
      if (targetWs && typeof targetWs.send === 'function') {
        try {
          const frameText = JSON.stringify({
            type: 'reply',
            id: req.id,
            status: replyStatus,
            data: out.data
          });
          if (utf8ByteLength(frameText) <= WS_REPLY_MAX_BYTES) {
            targetWs.send(frameText);
            return;
          }
        } catch (err) {
          globalThis.__bamSwallow?.('mcp-bridge:ws-reply-send', err);
        }
      }

      const replyKeyHash = bridgeKeyHash || await sha256Hex(bridgeSecret);
      await fetch(`${base}/bridge/reply`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bridgeSecret}`,
          'X-BAM-Bridge-KeyHash': replyKeyHash,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          id: req.id,
          status: replyStatus,
          data: out.data
        }),
        signal: AbortSignal.timeout(90000)
      }).catch(e => {
        log('warn', `回传 Muse 指令结果失败（${req.id}）：${e.message || e}`);
      });
    }

    async function collectBridgeSyncPayload(syncedDocsSig) {
      let aiDocs = null;
      let candidateDocsSig = '';
      if (deps.getRouteHandler) {
        const routeFn = deps.getRouteHandler();
        if (routeFn) {
          // v1.14.0 zero-leakage: never push full raw status snapshots (with account counts/local paths) into Worker DO lastSnapshot
          // Sync latest AI usage manual & H3 skills to Cloudflare Worker whenever software updates or reconnects
          if (!syncedDocsSig || !runtimeState.connected) {
            const docRes = await routeFn({ method: 'GET', path: '/api/v1/ai-docs', remote: true, mcpMode: true, query: {}, body: {} }).catch(() => null);
            if (docRes?.data?.ok && docRes.data.manual) {
              aiDocs = docRes.data;
              candidateDocsSig = `${aiDocs.version}:${aiDocs.manual.length}:${(aiDocs.h3SkillGuide || '').length}`;
              if (candidateDocsSig === syncedDocsSig) aiDocs = null;
            }
          }
        }
      }
      return { snapshot: null, aiDocs, candidateDocsSig };
    }

    function runWebSocketSession({
      WsCtor,
      base,
      bridgeSecret,
      bridgeKeyHash,
      clientKeyHash,
      version,
      roomName,
      snapshot,
      aiDocs,
      onAuthOk
    }) {
      return new Promise(resolve => {
        let settled = false;
        let authed = false;
        let manualClose = false;
        let openHandled = false;
        let openedAt = 0;
        let lastPongAt = Date.now();
        let handshakeTimer = null;
        let pingTimer = null;
        let ws = null;

        const clearTimers = () => {
          if (handshakeTimer) { clearTimeout(handshakeTimer); handshakeTimer = null; }
          if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
        };

        const finish = (result) => {
          if (settled) return;
          settled = true;
          clearTimers();
          if (activeWs === ws) activeWs = null;
          if (closeActiveWs === abortSession) closeActiveWs = null;
          resolve(result);
        };

        const safeCloseWs = (code = 1000, reason = '') => {
          if (!ws) return;
          try {
            if (typeof ws.close === 'function') {
              if (reason) ws.close(code, reason);
              else ws.close(code);
            }
          } catch (_) {
            try { ws.close?.(); } catch (_) {}
          }
        };

        const abortSession = () => {
          manualClose = true;
          safeCloseWs(1000, 'client_disconnect');
          finish({ outcome: 'aborted' });
        };

        const wsUrl = buildBridgeWsUrl(base, bridgeKeyHash, roomName);
        try {
          ws = new WsCtor(wsUrl);
        } catch (e) {
          finish({ outcome: 'fallback', reason: String(e?.message || e || 'ws_ctor_error') });
          return;
        }

        activeWs = ws;
        closeActiveWs = abortSession;

        const markAuthed = (msg = {}) => {
          if (handshakeTimer) { clearTimeout(handshakeTimer); handshakeTimer = null; }
          const firstAuth = !authed;
          authed = true;
          if (!openedAt) openedAt = Date.now();
          lastPongAt = Date.now();
          const wasConnected = runtimeState.connected;
          const prevTransport = runtimeState.transport;
          runtimeState.connected = true;
          runtimeState.lastConnectedAt = lastPongAt;
          runtimeState.lastError = '';
          runtimeState.transport = 'ws';
          lastProbeHint = '';
          if (msg && msg.r2Available !== undefined) {
            runtimeState.r2Available = !!msg.r2Available;
          }
          if (firstAuth) {
            if (!wasConnected || prevTransport !== 'ws') {
              log('info', `已建立云端 WebSocket 持久直连：${base}`);
            }
            try { onAuthOk?.(msg); } catch (_) {}
            notify();
            if (!pingTimer) {
              pingTimer = setInterval(() => {
                if (stopped || settled || !ws || ws.readyState !== 1) {
                  clearTimers();
                  return;
                }
                if (Date.now() - lastPongAt > wsPongTimeoutMs) {
                  safeCloseWs(4000, 'ping_timeout');
                  return;
                }
                try {
                  ws.send(JSON.stringify({ type: 'ping' }));
                } catch (err) {
                  globalThis.__bamSwallow?.('mcp-bridge:ws-ping-send', err);
                  safeCloseWs(4000, 'ping_send_failed');
                }
              }, wsPingIntervalMs);
              if (pingTimer && typeof pingTimer.unref === 'function') pingTimer.unref();
            }
          }
        };

        const handleOpen = () => {
          if (openHandled || settled || manualClose) return;
          openHandled = true;
          openedAt = Date.now();
          const authFrame = {
            type: 'auth',
            bridgeSecret,
            bridgeKeyHash,
            version,
            ...(clientKeyHash ? { clientKeyHash } : {}),
            ...(snapshot ? { snapshot } : {}),
            ...(aiDocs ? { aiDocs } : {})
          };
          try {
            ws.send(JSON.stringify(authFrame));
          } catch (e) {
            safeCloseWs(1000, 'auth_send_failed');
            finish({ outcome: 'fallback', reason: String(e?.message || e || 'auth_send_failed') });
          }
        };

        const decodeFrameText = async (data) => {
          if (typeof data === 'string') return data;
          if (data && typeof data.text === 'function') return await data.text();
          if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
            return new TextDecoder().decode(data);
          }
          return '';
        };

        handshakeTimer = setTimeout(() => {
          if (!authed && !settled) {
            safeCloseWs(1000, 'handshake_timeout');
            finish({ outcome: 'fallback', reason: 'handshake_timeout' });
          }
        }, wsHandshakeTimeoutMs);
        if (handshakeTimer && typeof handshakeTimer.unref === 'function') handshakeTimer.unref();

        attachWsEvent(ws, 'open', handleOpen);

        attachWsEvent(ws, 'message', ev => {
          if (settled || manualClose) return;
          void (async () => {
            let msg = null;
            try {
              const raw = await decodeFrameText(ev?.data);
              if (!raw) return;
              msg = JSON.parse(raw);
            } catch (err) {
              globalThis.__bamSwallow?.('mcp-bridge:ws-msg-parse', err);
              return;
            }
            if (!msg || typeof msg !== 'object') return;
            const mType = String(msg.type || '').trim().toLowerCase();

            if (mType === 'auth_ok') {
              markAuthed(msg);
              return;
            }

            if (mType === 'auth_error') {
              const redirectRoom = String(msg.redirectRoom || '').trim();
              if (redirectRoom && (redirectRoom === 'singleton' || /^room_[0-9a-f]{40}$/.test(redirectRoom))) {
                wsRoomOverrideByBase.set(base, redirectRoom);
                safeCloseWs(1000, 'room_redirect');
                finish({ outcome: 'redirect', redirectRoom });
                return;
              }
              safeCloseWs(1000, 'auth_error');
              finish({ outcome: 'auth_error', error: String(msg.error || 'API 密钥校验失败') });
              return;
            }

            if (mType === 'pong') {
              lastPongAt = Date.now();
              runtimeState.lastConnectedAt = lastPongAt;
              if (msg.r2Available !== undefined) {
                runtimeState.r2Available = !!msg.r2Available;
              }
              return;
            }

            if (mType === 'requests' || mType === 'request') {
              if (!authed) markAuthed(msg);
              lastPongAt = Date.now();
              runtimeState.lastConnectedAt = lastPongAt;
              const reqs = mType === 'requests'
                ? (Array.isArray(msg.requests) ? msg.requests : [])
                : (msg.request ? [msg.request] : []);
              for (const req of reqs) {
                void handleIncomingRequest(req, base, bridgeSecret, bridgeKeyHash, ws);
              }
            }
          })();
        });

        attachWsEvent(ws, 'error', () => {
          if (settled) return;
          if (manualClose || stopped) {
            finish({ outcome: 'aborted' });
            return;
          }
          if (!authed) {
            safeCloseWs(1000, 'ws_error');
            finish({ outcome: 'fallback', reason: 'ws_error' });
          } else if (ws && ws.readyState >= 2) {
            finish({ outcome: 'closed', code: 1006, reason: 'ws_error', aliveMs: openedAt ? Date.now() - openedAt : 0 });
          }
        });

        attachWsEvent(ws, 'close', ev => {
          if (settled) return;
          if (manualClose || stopped) {
            finish({ outcome: 'aborted' });
            return;
          }
          const code = Number(ev?.code || 0);
          const reason = String(ev?.reason || '');
          if (!authed) {
            if (code === 4003) {
              finish({ outcome: 'auth_error', error: reason || 'API 密钥校验失败' });
            } else {
              finish({ outcome: 'fallback', code, reason });
            }
            return;
          }
          finish({ outcome: 'closed', code, reason, aliveMs: openedAt ? Date.now() - openedAt : 0 });
        });

        if (ws.readyState === 1) {
          queueMicrotask(handleOpen);
        }
      });
    }

    async function pollLoop() {
      if (loopRunning) return;
      loopRunning = true;
      let backoff = 2000;
      let syncedDocsSig = '';
      let didHealLegacyKey = false;
      while (!stopped) {
        await loaded;
        if (!hostBootFetched) await ensureHostBootstrap().catch(() => {});
        if (hostInstanceMode === 'test') {
          runtimeState.connected = false;
          runtimeState.transport = 'idle';
          runtimeState.lastError = '测试窗口已自动隔离云端轮询（避免抢占主窗口指令）';
          break;
        }
        if (!cfg.enabled || !isConfigured()) {
          if (runtimeState.connected || runtimeState.transport !== 'idle') {
            runtimeState.connected = false;
            runtimeState.transport = 'idle';
            notify();
          }
          break;
        }
        if (needsVaultUnlock()) {
          runtimeState.connected = false;
          runtimeState.transport = 'idle';
          runtimeState.lastError = '等待解锁主密码（解锁一次后即可始终自动保持连通）';
          await interruptibleSleep(5000, fn => { wakePollSleep = fn; });
          continue;
        }
        try {
          const base = safeWorkerBase(cfg.workerUrl);
          if (!base) break;
          const { bridgeSecret, clientKey } = await resolveDualSecrets();
          const bridgeKeyHash = await sha256Hex(bridgeSecret);
          const clientKeyHash = clientKey ? await sha256Hex(clientKey) : '';
          await refreshKeyMask();
          const version = api.runtime?.getManifest?.()?.version || '1.8.8';

          let syncPayload = null;
          const WsCtor = resolveWebSocketCtor();
          const canTryWs = !!WsCtor
            && hostInstanceMode !== 'test'
            && (!wsFallbackBase || wsFallbackBase !== base || Date.now() >= wsFallbackUntil);

          if (canTryWs) {
            syncPayload = await collectBridgeSyncPayload(syncedDocsSig);
            let roomName = wsRoomOverrideByBase.get(base) || await deriveBridgeRoomName(bridgeSecret);
            let wsRes = await runWebSocketSession({
              WsCtor,
              base,
              bridgeSecret,
              bridgeKeyHash,
              clientKeyHash,
              version,
              roomName,
              snapshot: syncPayload.snapshot,
              aiDocs: syncPayload.aiDocs,
              onAuthOk: () => {
                if (syncPayload.candidateDocsSig) syncedDocsSig = syncPayload.candidateDocsSig;
                backoff = 2000;
              }
            });
            if (wsRes.outcome === 'redirect' && wsRes.redirectRoom && wsRes.redirectRoom !== roomName && !stopped) {
              roomName = wsRes.redirectRoom;
              wsRes = await runWebSocketSession({
                WsCtor,
                base,
                bridgeSecret,
                bridgeKeyHash,
                clientKeyHash,
                version,
                roomName,
                snapshot: syncPayload.snapshot,
                aiDocs: syncPayload.aiDocs,
                onAuthOk: () => {
                  if (syncPayload.candidateDocsSig) syncedDocsSig = syncPayload.candidateDocsSig;
                  backoff = 2000;
                }
              });
            }
            if (wsRes.outcome === 'aborted') {
              continue;
            }
            if (wsRes.outcome === 'auth_error') {
              throw Error(wsRes.error || 'API 密钥校验失败');
            }
            if (wsRes.outcome === 'closed') {
              if (stopped) break;
              const wasConn = runtimeState.connected;
              runtimeState.connected = false;
              runtimeState.transport = 'idle';
              if (wasConn) notify();
              const reconnectDelay = (wsRes.aliveMs || 0) >= 5000 ? 1000 : backoff;
              if ((wsRes.aliveMs || 0) >= 5000) backoff = 2000;
              await interruptibleSleep(reconnectDelay, fn => { wakePollSleep = fn; });
              if ((wsRes.aliveMs || 0) < 5000) backoff = Math.min(6000, Math.round(backoff * 1.4));
              continue;
            }
            // outcome === 'fallback': remote worker doesn't support /bridge/ws yet (404/non-101/timeout) -> seamlessly fall through to HTTP /bridge/poll
            wsFallbackBase = base;
            wsFallbackUntil = Date.now() + WS_FALLBACK_COOLDOWN_MS;
          }

          // Quick /bridge/ping before blocking on 24s /bridge/poll so UI status turns green immediately
          if (!runtimeState.connected) {
            try {
              const pingRes = await fetch(`${base}/bridge/ping`, {
                method: 'POST',
                cache: 'no-store',
                headers: {
                  Authorization: `Bearer ${bridgeSecret}`,
                  'X-BAM-Bridge-KeyHash': bridgeKeyHash,
                  'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                  version,
                  ...(clientKeyHash ? { clientKeyHash } : {})
                }),
                signal: AbortSignal.timeout(8000)
              });
              const pingData = await pingRes.json().catch(err => { globalThis.__bamSwallow?.('mcp-bridge:poll-ping-json', err); return {}; });
              if (pingRes.ok && pingData.ok) {
                log('info', `已连接云端网关：${base}`);
                runtimeState.connected = true;
                runtimeState.lastConnectedAt = Date.now();
                runtimeState.lastError = '';
                runtimeState.transport = 'poll';
                lastProbeHint = '';
                runtimeState.r2Available = !!pingData.r2Available;
                backoff = 2000;
                notify();
              }
            } catch (err) {
              globalThis.__bamSwallow?.('mcp-bridge:poll-ping', err);
            }
          }

          if (!syncPayload) {
            syncPayload = await collectBridgeSyncPayload(syncedDocsSig);
          }
          const { aiDocs, candidateDocsSig } = syncPayload;

          const ctl = new AbortController();
          activeAbort = ctl;
          const timeoutId = setTimeout(() => ctl.abort(), 32000);
          let res;
          try {
            res = await fetch(`${base}/bridge/poll`, {
              method: 'POST',
              cache: 'no-store',
              headers: {
                Authorization: `Bearer ${bridgeSecret}`,
                'X-BAM-Bridge-KeyHash': bridgeKeyHash,
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({
                waitMs: 24000,
                version,
                ...(clientKeyHash ? { clientKeyHash } : {}),
                ...(aiDocs ? { aiDocs } : {})
              }),
              signal: ctl.signal
            });
          } finally {
            clearTimeout(timeoutId);
            if (activeAbort === ctl) activeAbort = null;
          }

          const data = await res.json().catch(err => { globalThis.__bamSwallow?.('mcp-bridge:poll-json', err); return {}; });
          if (!res.ok || !data.ok) {
            throw Error(data.error || `HTTP ${res.status}`);
          }
          if (candidateDocsSig) syncedDocsSig = candidateDocsSig;

          const wasConnected = runtimeState.connected;
          if (!wasConnected) {
            log('info', `已连接云端网关：${base}`);
          }
          runtimeState.connected = true;
          runtimeState.lastConnectedAt = Date.now();
          runtimeState.lastError = '';
          runtimeState.transport = 'poll';
          lastProbeHint = '';
          runtimeState.r2Available = !!data.r2Available;
          backoff = 2000;
          if (!wasConnected) notify();

          const reqs = Array.isArray(data.requests) ? data.requests : [];
          for (const req of reqs) {
            void handleIncomingRequest(req, base, bridgeSecret, bridgeKeyHash, null);
          }
        } catch (e) {
          if (stopped) break;
          const rawMsg = String(e && e.message || e);
          // One-time self-heal: if a legacy non-fbk_* token (e.g. muse_*) was imported in local non-vault mode and rejected with 401,
          // upgrade once to a permanent fbk_* self-provisioned key; never touch vault-managed secrets or rotate an existing fbk_* key.
          if (!didHealLegacyKey && !vaultHooks.isConfigured() && !cfg.inVault && /API 密钥校验失败|HTTP 401/.test(rawMsg) && !V.isLocked()) {
            const cur = await getSecrets().catch(() => null);
            if (cur?.bridgeSecret && !/^fbk_[0-9a-f]{32,128}$/i.test(cur.bridgeSecret)) {
              didHealLegacyKey = true;
              const healedMaster = generateDeviceApiKey();
              const healedClient = await deriveClientKey(healedMaster);
              cfg = { ...cfg, bridgeSecret: await V.enc(healedMaster), museToken: await V.enc(healedClient) };
              cachedKeyMask = maskApiKey(healedClient);
              await DB.set(KV_MUSE_CFG, cfg);
              log('info', '检测到历史旧格式密钥已失效，已自动修复为永久专属密钥');
              notify();
              continue;
            }
          }
          const isAuthErr = /API 密钥校验失败|HTTP 401|\b401\b/i.test(rawMsg);
          const isNetErr = /NetworkError|Failed to fetch|Load failed|fetch/i.test(rawMsg);
          // Never call flushBrowserNetCache from background pollLoop: pruning browser sockets severs live WebSockets in open muse.ai tabs.
          const flushed = kernelNetManaged;
          const inFirst20s = runtimeState.lastDeployedAt && (Date.now() - runtimeState.lastDeployedAt < 20000);
          const friendly = isAuthErr
            ? 'API 密钥与云端不匹配，请重新部署或核对密钥。'
            : isNetErr
              ? await diagnoseWorkerNetworkError(rawMsg, flushed)
              : rawMsg.slice(0, 160);
          if (!/abort/i.test(rawMsg)) {
            const changed = runtimeState.connected || runtimeState.lastError !== friendly;
            runtimeState.connected = false;
            runtimeState.transport = 'idle';
            runtimeState.lastError = friendly;
            if (changed) notify();
          }
          await interruptibleSleep(inFirst20s ? 2000 : backoff, fn => { wakePollSleep = fn; });
          if (!inFirst20s) backoff = Math.min(6000, Math.round(backoff * 1.4));
        }
      }
      loopRunning = false;
    }

    let cachedBridgeHostSecret = '';
    async function getInternalHeaders(orig) {
      const hdrs = { 'X-BAM-Ext': '1' };
      if (!cachedBridgeHostSecret && orig) {
        try {
          const aiBase = root.BAM_AI_ORIGIN || 'http://127.0.0.1:19774';
          const bRes = await fetch(`${aiBase}/internal/bootstrap?ext=${encodeURIComponent(orig)}`, {
            headers: hdrs,
            signal: AbortSignal.timeout(3000)
          });
          const bJson = await bRes.json().catch(err => { globalThis.__bamSwallow?.('mcp-bridge:internal-boot-json', err); return null; });
          if (bJson?.ok && bJson.bridgeSecret) cachedBridgeHostSecret = bJson.bridgeSecret;
          if (bJson?.instanceMode) hostInstanceMode = String(bJson.instanceMode);
        } catch (err) {
          globalThis.__bamSwallow?.('mcp-bridge:internal-boot', err);
        }
      }
      if (cachedBridgeHostSecret) hdrs['X-BAM-Bridge'] = cachedBridgeHostSecret;
      return hdrs;
    }

    const cfDeployer = root.BAMCfDeployer ? root.BAMCfDeployer.createCfDeployer({
      api, DB, V, KV_MUSE_CFG,
      getCfg: () => cfg, getRuntimeState: () => runtimeState,
      getUnlockedSecrets: () => unlockedSecrets,
      setUnlockedSecrets: s => { unlockedSecrets = s; },
      getSecrets, refreshKeyMask, saveConfig, testConnection, getInternalHeaders,
      setDeployStage, normalizeWorkerBase, safeWorkerBase, generateDeviceApiKey, deriveClientKey, sha256Hex,
      flushBrowserNetCache, diagnoseWorkerNetworkError, isKernelNetManaged: () => kernelNetManaged,
      publicState, waitLoaded: () => loaded, notify, log, connect
    }) : null;
    const deployWorkerWithToken = (...args) => cfDeployer ? cfDeployer.deployWorkerWithToken(...args) : Promise.reject(Error('cf-deployer 模块未加载'));
    const provisionCloudflare = (...args) => cfDeployer ? cfDeployer.provisionCloudflare(...args) : Promise.reject(Error('cf-deployer 模块未加载'));

    async function dispatch(msg = {}) {
      const op = msg.op;
      if (op === 'state') {
        await loaded;
        if (!hasAnySecret() && !needsVaultUnlock()) {
          await ensureProvisioned();
        }
        await refreshKeyMask();
        return publicState();
      }
      if (op === 'credentials') return getCredentials();
      if (op === 'resetKey') return resetKey(msg.workerUrl);
      if (op === 'saveConfig') return saveConfig(msg.config || msg);
      if (op === 'test') return testConnection();
      if (op === 'connectorPrompt') return getConnectorPrompt();
      if (op === 'provisionCloudflare') return provisionCloudflare(msg);
      if (op === 'deployWithApiToken') return deployWorkerWithToken({ token: msg.apiToken || msg.token, accountId: msg.accountId, workerName: msg.workerName });
      if (op === 'checkSoftwareUpdate') return checkSoftwareUpdate({ quiet: !!msg.quiet, autoApply: !!msg.autoApply });
      if (op === 'applySoftwareUpdate') return applySoftwareUpdate({ waitUntilIdle: !!msg.waitUntilIdle });
      if (op === 'downloadSoftwareUpdate') return downloadSoftwareUpdate();
      if (op === 'publishSoftwareUpdate') return publishSoftwareUpdate(msg);
      throw Error('未知的远程 MCP 云桥接指令：' + op);
    }

    function connect() {
      stopped = false;
      wsFallbackBase = '';
      wsFallbackUntil = 0;
      loaded.then(() => ensureProvisioned()).then(() => {
        if (stopped) return;
        if (cfg.enabled && isConfigured()) {
          void pollLoop();
        }
        if (startupUpdateTimer) clearTimeout(startupUpdateTimer);
        startupUpdateTimer = setTimeout(() => {
          if (!stopped) void checkSoftwareUpdate({ quiet: true, autoApply: cfg.autoUpdate !== false }).catch(() => {});
        }, 10000);
        if (startupUpdateTimer && typeof startupUpdateTimer.unref === 'function') startupUpdateTimer.unref();

        if (periodicUpdateTimer) clearInterval(periodicUpdateTimer);
        periodicUpdateTimer = setInterval(() => {
          if (!stopped && cfg.autoUpdate !== false) {
            void checkSoftwareUpdate({ quiet: true, autoApply: true }).catch(() => {});
          }
        }, 4 * 3600 * 1000);
        if (periodicUpdateTimer && typeof periodicUpdateTimer.unref === 'function') periodicUpdateTimer.unref();
      });
    }

    function disconnect() {
      stopped = true;
      runtimeState.connected = false;
      runtimeState.transport = 'idle';
      if (startupUpdateTimer) { clearTimeout(startupUpdateTimer); startupUpdateTimer = null; }
      if (periodicUpdateTimer) { clearInterval(periodicUpdateTimer); periodicUpdateTimer = null; }
      if (closeActiveWs) {
        try { closeActiveWs(); } catch (_) {}
      }
      if (activeAbort) {
        try { activeAbort.abort(); } catch (_) {}
      }
      if (wakePollSleep) wakePollSleep();
      if (updater) updater.wakeIdleWait();
    }

    function setVaultHooks(hooks = {}) {
      vaultHooks = { ...vaultHooks, ...hooks };
    }

    async function exportLegacySecrets() {
      await loaded;
      if (V.isLocked()) return null;
      const bridgeSecret = cfg.bridgeSecret ? await V.dec(cfg.bridgeSecret).catch(() => '') : unlockedSecrets.bridgeSecret;
      const museToken = cfg.museToken ? await V.dec(cfg.museToken).catch(() => '') : unlockedSecrets.museToken;
      if (!bridgeSecret && !museToken) return null;
      return {
        workerUrl: safeWorkerBase(cfg.workerUrl),
        bridgeSecret: bridgeSecret || museToken,
        museToken: museToken || bridgeSecret
      };
    }

    async function applyVaultSecrets(sec = null) {
      await loaded;
      await V.ready;
      if (!sec || (!sec.bridgeSecret && !sec.museToken)) {
        return;
      }
      const bs = String(sec.bridgeSecret || sec.museToken || '').trim();
      const mt = String(sec.museToken || sec.bridgeSecret || '').trim();
      unlockedSecrets = { bridgeSecret: bs, museToken: mt };
      cachedKeyMask = maskApiKey(mt || bs);
      let dirty = false;
      const secUrl = safeWorkerBase(sec.workerUrl);
      if (secUrl && !cfg.workerUrl) {
        cfg.workerUrl = secUrl;
        dirty = true;
      }
      if (!V.isLocked()) {
        const sealedBs = bs ? await V.enc(bs).catch(() => '') : '';
        const sealedMt = mt ? await V.enc(mt).catch(() => '') : '';
        if (sealedBs && (cfg.bridgeSecret !== sealedBs || cfg.museToken !== (sealedMt || sealedBs) || cfg.inVault || cfg.keyPreview !== cachedKeyMask)) {
          cfg.bridgeSecret = sealedBs;
          cfg.museToken = sealedMt || sealedBs;
          cfg.inVault = false;
          cfg.keyPreview = cachedKeyMask;
          dirty = true;
        }
      } else if (cfg.keyPreview !== cachedKeyMask) {
        cfg.keyPreview = cachedKeyMask;
        dirty = true;
      }
      if (dirty) await DB.set(KV_MUSE_CFG, cfg);
      if (/等待解锁主密码/.test(runtimeState.lastError || '')) runtimeState.lastError = '';
      if (wakePollSleep) wakePollSleep();
      notify();
      if (cfg.enabled && isConfigured() && !stopped) void pollLoop();
    }

    function clearUnlockedSecrets() {
      unlockedSecrets = { bridgeSecret: '', museToken: '' };
    }

    function lockVaultSecrets() {
      // SEC-GAP-07: Immediately wipe in-memory plaintext unlockedSecrets when vault locks
      clearUnlockedSecrets();
      notify();
    }

    if (api?.runtime?.onMessage?.addListener) {
      try {
        api.runtime.onMessage.addListener((msg, sender) => {
          if (sender?.tab) return;
          if (!msg || typeof msg !== 'object') return;
          if (
            msg.event === 'bam.vault.locked'
            || (msg.event === 'bam.vault.changed' && msg.locked === true)
            || (msg.type === 'bam.vault' && msg.op === 'lock')
          ) {
            clearUnlockedSecrets();
          }
        });
      } catch (_) {}
    }

    return {
      connect,
      disconnect,
      isConfigured: () => !!(cfg.enabled && isConfigured()),
      getDefaultDeliveryMode: () => cfg.defaultDeliveryMode || 'cloud',
      publicState,
      saveConfig,
      testConnection,
      cloudTransfer,
      cloudTransferBinary,
      cloudTransferMultipart,
      getCredentials,
      resetKey,
      checkSoftwareUpdate,
      applySoftwareUpdate,
      ensureHostBootstrap,
      setVaultHooks,
      exportLegacySecrets,
      applyVaultSecrets,
      clearUnlockedSecrets,
      lockVaultSecrets,
      hasUnlockedSecretsInMemory: () => Boolean(unlockedSecrets.bridgeSecret || unlockedSecrets.museToken),
      dispatch
    };
  }

  root.BAMMcpBridge = root.BAMMuseBridge = { createMuseBridge, normalizeWorkerBase, DEFAULT_GATEWAY_URL, DEFAULT_UPDATE_FEED_URL, generateDeviceApiKey, deriveClientKey, sha256Hex, maskApiKey };
})(typeof globalThis === 'object' ? globalThis : this);
