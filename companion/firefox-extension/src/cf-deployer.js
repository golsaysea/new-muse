/* 独立 Cloudflare Worker 一键部署与 OAuth 编排模块（与 Muse 云桥长轮询彻底解耦）。 */
(() => {
  'use strict';
  const root = typeof globalThis !== 'undefined' ? globalThis : window;
  const CF_API = 'https://api.cloudflare.com/client/v4';
  const CF_CLIENT_ID = '54d11594-84e4-41aa-b438-e81b8fa78ee7';
  const CF_OAUTH_SCOPES = 'account:read user:read workers:write workers_scripts:write workers_kv:write workers_routes:write workers_tail:read d1:write pages:write offline_access';

  function createCfDeployer(ctx) {
    const {
      api, DB, V, KV_MUSE_CFG,
      getCfg, getRuntimeState, getUnlockedSecrets, setUnlockedSecrets,
      getSecrets, refreshKeyMask, saveConfig, testConnection, getInternalHeaders,
      setDeployStage, normalizeWorkerBase, generateDeviceApiKey,
      waitLoaded, notify, log, connect
    } = ctx;
    const safeWorkerBase = ctx.safeWorkerBase || (raw => { try { return normalizeWorkerBase(raw); } catch (_) { return ''; } });
    const flushBrowserNetCache = ctx.flushBrowserNetCache || (async () => false);
    const diagnoseWorkerNetworkError = ctx.diagnoseWorkerNetworkError || (async msg => String(msg || '网络请求失败'));
    const isKernelNetManaged = ctx.isKernelNetManaged || (() => false);
    const publicState = typeof ctx.publicState === 'function' ? ctx.publicState : (() => ({}));
    const cfgProxy = () => getCfg();
    const rtProxy = () => getRuntimeState();

    async function loadWorkerSource() {
      const extUrl = api.runtime?.getURL?.('tools/mcp-worker/worker.js');
      if (extUrl) {
        const r = await fetch(extUrl).catch(() => null);
        if (r?.ok) return await r.text();
      }
      const orig = String(api.runtime?.getURL?.('') || '').replace(/\/+$/, '');
      if (orig) {
        try {
          const aiBase = root.BAM_AI_ORIGIN || 'http://127.0.0.1:19774';
          const r = await fetch(`${aiBase}/internal/worker-source?ext=${encodeURIComponent(orig)}`, {
            headers: await getInternalHeaders(orig),
            signal: AbortSignal.timeout(5000)
          });
          const j = await r.json().catch(() => null);
          if (j?.ok && j.source) return j.source;
        } catch (_) {}
      }
      throw Error('找不到 worker.js 源码文件，请确认软件安装包完整');
    }

    async function cfApi(path, token, opts = {}) {
      let res = null;
      let lastNetErr = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          res = await fetch(`${CF_API}${path}`, {
            method: opts.method || 'GET',
            credentials: 'omit',
            headers: {
              Authorization: `Bearer ${token}`,
              ...(opts.headers || {})
            },
            body: opts.body,
            signal: AbortSignal.timeout(opts.timeoutMs || 30000)
          });
          lastNetErr = null;
          break;
        } catch (e) {
          lastNetErr = e;
          if (attempt < 2) {
            await flushBrowserNetCache({ force: true }).catch(() => {});
            await new Promise(r => setTimeout(r, 800 * (attempt + 1)));
          }
        }
      }
      if (lastNetErr) {
        throw Error(`连接 api.cloudflare.com 失败（请检查代理/网络是否可访问 Cloudflare）：${lastNetErr.message || lastNetErr}`);
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.success === false) {
        const msg = json?.errors?.map(e => e.message).filter(Boolean).join('; ') || json?.message || `HTTP ${res.status}`;
        if (/verify your email address/i.test(msg)) {
          throw Error('Cloudflare 账号尚未验证邮箱，暂时无法部署 Workers：请先打开注册邮箱点击 Cloudflare 验证链接（若未收到，请登录 dash.cloudflare.com → 右上角头像 → My Profile 重发验证邮件），验证通过后再点一次部署');
        }
        throw Error(`Cloudflare API 失败：${msg}`);
      }
      return json.result;
    }

    async function deployWorkerWithToken({ token, accountId, workerName }) {
      const cleanToken = String(token || '').trim();
      if (!cleanToken) throw Error('Cloudflare 凭据为空');
      await waitLoaded();
      await V.ready;

      setDeployStage('1/4 正在检查 Cloudflare 账号与免费子域名…');
      try {
        const source = await loadWorkerSource();

        let accId = String(accountId || '').trim();
        if (!accId) {
          const accs = await cfApi('/accounts?per_page=10', cleanToken);
          if (!Array.isArray(accs) || !accs.length) {
            throw Error('该 Cloudflare 账号下未找到可用 Account，请确认已开通 Workers 免费计划');
          }
          accId = accs[0].id;
        }

        let subdomain = '';
        try {
          const subRes = await cfApi(`/accounts/${accId}/workers/subdomain`, cleanToken);
          subdomain = subRes?.subdomain || '';
        } catch (_) {}
        if (!subdomain) {
          let lastSubErr = null;
          for (let attempt = 0; attempt < 4; attempt++) {
            const trySlug = 'huohu-' + generateDeviceApiKey().slice(4, 12);
            try {
              const created = await cfApi(`/accounts/${accId}/workers/subdomain`, cleanToken, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ subdomain: trySlug })
              });
              subdomain = created?.subdomain || trySlug;
              if (subdomain) break;
            } catch (e) {
              lastSubErr = e;
            }
          }
          if (!subdomain) {
            throw lastSubErr || Error('无法创建 Cloudflare workers.dev 免费子域名');
          }
        }

        let scriptName = String(workerName || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '');
        if (!scriptName) {
          const curBase = safeWorkerBase(getCfg().workerUrl);
          const escapedSub = subdomain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const m = curBase.match(new RegExp(`^https:\\/\\/([a-z0-9-]+)\\.${escapedSub}\\.workers\\.dev$`, 'i'));
          scriptName = m ? m[1].toLowerCase() : ('huohu-mcp-' + generateDeviceApiKey().slice(4, 10));
        }

        let existingTag = '';
        try {
          const svc = await cfApi(`/accounts/${accId}/workers/services/${scriptName}`, cleanToken);
          existingTag = svc?.default_environment?.script?.migration_tag || '';
        } catch (_) {}

        let r2Bound = false;
        try {
          const r2Res = await fetch(`${CF_API}/accounts/${accId}/r2/buckets`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${cleanToken}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ name: 'huohu-review-media' })
          });
          const r2Json = await r2Res.json().catch(() => ({}));
          const r2ErrCode = Number(r2Json?.errors?.[0]?.code || 0);
          if (r2Res.ok || r2Res.status === 409 || r2ErrCode === 10004) {
            r2Bound = true;
          }
        } catch (_) {}

        setDeployStage('2/4 正在上传私人云网关脚本（含 MCP + 审片台云端服务）与专属密钥…');
        const curSecrets = await getSecrets().catch(() => ({}));
        const bytesToHex = (u8) => [...u8].map(b => b.toString(16).padStart(2, '0')).join('');
        const generateMasterKey = () => {
          if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
            const b = new Uint8Array(32);
            crypto.getRandomValues(b);
            return 'fbk_' + bytesToHex(b);
          }
          const k1 = String(generateDeviceApiKey() || '');
          const k2 = String(generateDeviceApiKey() || '');
          const hex = (k1.replace(/^fbk_/i, '') + k2.replace(/^fbk_/i, '')).replace(/[^0-9a-f]/gi, '').padEnd(64, '0').slice(0, 64);
          return 'fbk_' + hex.toLowerCase();
        };
        const deriveClientToken = async (masterKey) => {
          const enc = new TextEncoder();
          const k = await crypto.subtle.importKey('raw', enc.encode(masterKey), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
          const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode('huohu-mcp-client-v1')));
          return 'fbk_' + bytesToHex(sig).slice(0, 48);
        };
        const existingMaster = String(curSecrets.bridgeSecret || '').trim();
        const bridgeMasterKey = /^fbk_[0-9a-f]{64}$/i.test(existingMaster) ? existingMaster : generateMasterKey();
        const clientToken = await deriveClientToken(bridgeMasterKey);
        const jwtSecret = generateMasterKey() + generateMasterKey().slice(4);
        const buildWorkerFormData = (metaObj) => {
          const fd = new FormData();
          fd.set('metadata', JSON.stringify(metaObj));
          if (typeof File === 'function') {
            fd.set('worker.js', new File([source], 'worker.js', { type: 'application/javascript+module' }));
          } else {
            fd.set('worker.js', new Blob([source], { type: 'application/javascript+module' }), 'worker.js');
          }
          return fd;
        };
        const metadata = {
          main_module: 'worker.js',
          compatibility_date: '2026-04-01',
          compatibility_flags: ['global_fetch_strictly_public'],
          observability: { enabled: true },
          bindings: [
            { type: 'durable_object_namespace', name: 'FLOW_HUB', class_name: 'FlowBrowserHub' },
            ...(r2Bound ? [{ type: 'r2_bucket', name: 'MUSE_FILES', bucket_name: 'huohu-review-media' }] : []),
            { type: 'plain_text', name: 'SINGLE_TENANT_ONLY', text: '1' },
            { type: 'secret_text', name: 'MUSE_API_TOKEN', text: clientToken },
            { type: 'secret_text', name: 'BRIDGE_SECRET', text: bridgeMasterKey },
            { type: 'secret_text', name: 'OAUTH_SIGNING_SECRET', text: jwtSecret }
          ]
        };
        if (!existingTag) {
          metadata.migrations = {
            new_tag: 'v1',
            new_sqlite_classes: ['FlowBrowserHub']
          };
        }

        try {
          await cfApi(`/accounts/${accId}/workers/scripts/${scriptName}`, cleanToken, {
            method: 'PUT',
            body: buildWorkerFormData(metadata),
            timeoutMs: 60000
          });
        } catch (deployErr) {
          if (!/compatibility_flags|global_fetch_strictly_public/i.test(String(deployErr?.message || deployErr))) {
            throw deployErr;
          }
          const fallbackMeta = { ...metadata };
          delete fallbackMeta.compatibility_flags;
          await cfApi(`/accounts/${accId}/workers/scripts/${scriptName}`, cleanToken, {
            method: 'PUT',
            body: buildWorkerFormData(fallbackMeta),
            timeoutMs: 60000
          });
        }

        // 同步配置每 6 小时定时清理触发器（45 分钟 MCP 临时成片 / 72 小时审片视频自动清理）；权限不足时降级由请求懒清理兜底
        try {
          await cfApi(`/accounts/${accId}/workers/scripts/${scriptName}/schedules`, cleanToken, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify([{ cron: '0 */6 * * *' }])
          });
        } catch (_) {}

        setDeployStage('3/4 正在开启 workers.dev 访问路由…');
        try {
          await cfApi(`/accounts/${accId}/workers/scripts/${scriptName}/subdomain`, cleanToken, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: true })
          });
        } catch (_) {
          await cfApi(`/accounts/${accId}/workers/scripts/${scriptName}/subdomain`, cleanToken, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: true })
          });
        }

        const workerUrl = `https://${scriptName}.${subdomain}.workers.dev`;
        getRuntimeState().lastDeployedAt = Date.now();
        await saveConfig({
          enabled: true,
          workerUrl,
          bridgeSecret: bridgeMasterKey,
          museToken: clientToken,
          defaultDeliveryMode: getCfg().defaultDeliveryMode || 'cloud',
          storeInMuseServer: true
        });

        setDeployStage('4/4 正在等待全球边缘节点生效并验证连通…');
        // Wait briefly for Cloudflare edge DNS to publish the new subdomain, then flush Firefox DNS before pinging
        await new Promise(r => setTimeout(r, 2000));
        let pingOk = false;
        for (let i = 0; i < 8; i++) {
          await flushBrowserNetCache({ force: true });
          const st = await testConnection({ quiet: true }).catch(() => null);
          if (st?.ok) {
            pingOk = true;
            break;
          }
          await new Promise(r => setTimeout(r, 2000));
        }

        getRuntimeState().deploying = false;
        getRuntimeState().deployStatus = '';
        if (pingOk) {
          getRuntimeState().lastError = '';
        } else if (!getRuntimeState().lastError) {
          getRuntimeState().lastError = await diagnoseWorkerNetworkError('NetworkError when attempting to fetch resource.', isKernelNetManaged());
        }
        notify();
        log('info', `私人 Cloudflare 云网关（MCP + 审片台共用）部署成功：${workerUrl} - ${pingOk ? '已连通' : '等待边缘节点就绪'}`);
        return {
          ok: true,
          pendingPropagation: !pingOk,
          accountId: accId,
          scriptName,
          workerUrl,
          mcpUrl: `${workerUrl}/mcp`,
          state: publicState()
        };
      } catch (err) {
        getRuntimeState().deploying = false;
        getRuntimeState().deployStatus = '';
        getRuntimeState().lastError = err?.message || String(err);
        log('error', '私人 Cloudflare 云网关部署失败：' + getRuntimeState().lastError);
        notify();
        throw err;
      }
    }

    function toBase64Url(bytes) {
      let s = '';
      for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
      return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }

    async function provisionCloudflare(opts = {}) {
      setDeployStage('正在等待浏览器完成 Cloudflare 登录授权…');
      const callerTabId = Number(opts.callerTabId) || 0;
      let authTab = null;
      const closeAuthTabAndFocusCaller = async () => {
        if (callerTabId > 0) {
          try { await api.tabs?.update?.(callerTabId, { active: true }); } catch (_) {}
        }
        if (authTab?.id) {
          try { await api.tabs?.remove?.(authTab.id); } catch (_) {}
          authTab = null;
        }
      };

      try {
        const orig = String(api.runtime?.getURL?.('') || '').replace(/\/+$/, '');
        if (!orig) throw Error('扩展 Origin 不可用');
        const hdrs = await getInternalHeaders(orig);
        const aiBase = root.BAM_AI_ORIGIN || 'http://127.0.0.1:19774';
        let useHostCallback = false;
        let oauthState = '';
        let redirectUri = 'http://localhost:8976/oauth/callback';
        try {
          const startRes = await fetch(`${aiBase}/internal/cf-oauth-start?ext=${encodeURIComponent(orig)}`, {
            method: 'POST',
            headers: hdrs,
            signal: AbortSignal.timeout(5000)
          });
          const startData = await startRes.json().catch(() => ({}));
          if (startRes.ok && startData?.ok && startData.state) {
            useHostCallback = true;
            oauthState = startData.state;
            redirectUri = startData.redirectUri || redirectUri;
          }
        } catch (_) {}

        if (!oauthState) {
          const stBytes = new Uint8Array(18);
          crypto.getRandomValues(stBytes);
          oauthState = toBase64Url(stBytes);
        }

        const verifierBytes = new Uint8Array(32);
        crypto.getRandomValues(verifierBytes);
        const codeVerifier = toBase64Url(verifierBytes);
        const challengeHash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier)));
        const codeChallenge = toBase64Url(challengeHash);

        const authUrl = 'https://dash.cloudflare.com/oauth2/auth?' + new URLSearchParams({
          response_type: 'code',
          client_id: CF_CLIENT_ID,
          redirect_uri: redirectUri,
          scope: CF_OAUTH_SCOPES,
          state: oauthState,
          code_challenge: codeChallenge,
          code_challenge_method: 'S256'
        }).toString();

        let capturedCode = '';
        let capturedErr = '';
        const onTabUpdated = (tabId, changeInfo, tab) => {
          const u = changeInfo?.url || tab?.url || '';
          if (!u || !u.startsWith('http://localhost:8976/oauth/callback')) return;
          if (authTab?.id && tabId !== authTab.id) return;
          try {
            const parsed = new URL(u);
            const st = parsed.searchParams.get('state') || '';
            if (!st || st !== oauthState) return;
            capturedErr = parsed.searchParams.get('error_description') || parsed.searchParams.get('error') || '';
            capturedCode = parsed.searchParams.get('code') || '';
          } catch (_) {}
        };
        api.tabs?.onUpdated?.addListener?.(onTabUpdated);

        try {
          authTab = await api.tabs.create({ url: authUrl, active: true });

          const deadline = Date.now() + 180000;
          let code = '', pollFails = 0;
          while (Date.now() < deadline) {
            if (capturedErr) {
              await closeAuthTabAndFocusCaller();
              throw Error(`Cloudflare 授权未完成：${capturedErr}`);
            }
            if (capturedCode) {
              code = capturedCode;
              await closeAuthTabAndFocusCaller();
              break;
            }
            await new Promise(r => setTimeout(r, 800));
            if (capturedErr || capturedCode) continue;
            if (useHostCallback) {
              const pollRes = await fetch(`${aiBase}/internal/cf-oauth-poll?ext=${encodeURIComponent(orig)}`, {
                headers: hdrs,
                signal: AbortSignal.timeout(3000)
              }).catch(() => null);
              if (!pollRes) {
                pollFails++;
                if (pollFails >= 8) useHostCallback = false;
                continue;
              }
              pollFails = 0;
              const poll = await pollRes.json().catch(() => null);
              if (poll?.done) {
                await closeAuthTabAndFocusCaller();
                if (poll.error) throw Error(`Cloudflare 授权未完成：${poll.error}`);
                if (poll.code) { code = poll.code; break; }
              }
            }
          }
          if (!code) {
            await closeAuthTabAndFocusCaller();
            throw Error('等待 Cloudflare 登录授权超时（180 秒），请重试');
          }

          setDeployStage('已收到授权，正在换取临时部署凭据…');
          let tokRes = null;
          let tokNetErr = null;
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              tokRes = await fetch('https://dash.cloudflare.com/oauth2/token', {
                method: 'POST',
                credentials: 'omit',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                  grant_type: 'authorization_code',
                  client_id: CF_CLIENT_ID,
                  code,
                  redirect_uri: redirectUri,
                  code_verifier: codeVerifier
                }).toString(),
                signal: AbortSignal.timeout(20000)
              });
              tokNetErr = null;
              break;
            } catch (e) {
              tokNetErr = e;
              if (attempt < 2) {
                await flushBrowserNetCache({ force: true }).catch(() => {});
                await new Promise(r => setTimeout(r, 800 * (attempt + 1)));
              }
            }
          }
          if (tokNetErr) {
            throw Error(`连接 dash.cloudflare.com/oauth2/token 失败（请检查网络/代理）：${tokNetErr.message || tokNetErr}`);
          }
          const tokData = await tokRes.json().catch(() => ({}));
          if (!tokRes.ok || !tokData?.access_token) {
            throw Error(tokData?.error_description || tokData?.error || `换取 Cloudflare Token 失败（HTTP ${tokRes.status}）`);
          }

          try {
            return await deployWorkerWithToken({
              token: tokData.access_token,
              workerName: opts.workerName
            });
          } finally {
            // Security best practice: revoke temporary OAuth token immediately after provisioning finishes
            await fetch('https://dash.cloudflare.com/oauth2/revoke', {
              method: 'POST',
              credentials: 'omit',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: new URLSearchParams({
                client_id: CF_CLIENT_ID,
                token: tokData.refresh_token || tokData.access_token,
                token_type_hint: tokData.refresh_token ? 'refresh_token' : 'access_token'
              }).toString(),
              signal: AbortSignal.timeout(8000)
            }).catch(() => {});
          }
        } finally {
          api.tabs?.onUpdated?.removeListener?.(onTabUpdated);
        }
      } catch (err) {
        await closeAuthTabAndFocusCaller();
        getRuntimeState().deploying = false;
        getRuntimeState().deployStatus = '';
        getRuntimeState().lastError = err?.message || String(err);
        log('error', '私人 Cloudflare 一键授权部署失败：' + getRuntimeState().lastError);
        notify();
        throw err;
      }
    }

    return { deployWorkerWithToken, provisionCloudflare };
  }

  root.BAMCfDeployer = { createCfDeployer };
})();
