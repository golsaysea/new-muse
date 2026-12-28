/* 火狐多账户管理 · MuseKnock 设备 Token (mgst_) 极简一键采集与纯文本直发通道 */
(root => {
  'use strict';

  const K_DEVICE_TOKENS = 'bam_muse_device_tokens_v1';
  const SDK_TOKENS_URL = 'https://gadgets.muse.ai/settings/sdk-tokens';
  const FETCH_VMS_URL = 'https://api.muse.ai/fetch_vms';
  const MGST_FULL_RE = /\b(mgst_[A-Za-z0-9_-]{20,})\b/;

  function maskSdkToken(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (s.length <= 14) return s.slice(0, 6) + '...';
    return s.slice(0, 9) + '...' + s.slice(-4);
  }

  function sanitizeEntry(entry, tunnelActive = false) {
    const isTunnel = Boolean(tunnelActive || entry?.tunnelActive || entry?.tunnelConnected);
    if (!entry || typeof entry !== 'object') {
      return {
        status: isTunnel ? 'tunnel' : 'unbound',
        bound: isTunnel,
        verified: false,
        tunnelActive: isTunnel,
        tunnelConnected: isTunnel,
        maskedToken: '',
        updatedAt: 0
      };
    }
    const status = entry.status || (entry.token ? 'bound' : 'unbound');
    const bound = Boolean((entry.token && (status === 'bound' || status === 'verified')) || isTunnel);
    const verified = status === 'verified';
    return {
      status,
      bound,
      verified,
      tunnelActive: isTunnel,
      tunnelConnected: isTunnel,
      maskedToken: entry.maskedToken || (entry.token ? maskSdkToken(entry.token) : ''),
      message: String(entry.message || (bound ? `已获取 ${entry.maskedToken || maskSdkToken(entry.token)}` : (status === 'need_login' ? '未登录 Muse' : '未绑定'))),
      fetchVmsStatus: Number(entry.fetchVmsStatus || 0),
      source: String(entry.source || ''),
      updatedAt: Number(entry.updatedAt || 0)
    };
  }

  // Runs inside https://gadgets.muse.ai/settings/sdk-tokens to read or create an mgst_ SDK token
  async function pageAcquireSdkToken() {
    const waitMs = ms => new Promise(r => setTimeout(r, ms));
    const w = (typeof window.wrappedJSObject === 'object' && window.wrappedJSObject) ? window.wrappedJSObject : window;
    const fullRe = /\b(mgst_[A-Za-z0-9_-]{20,})\b/;
    const href = String(location.href || '');
    const bodyTxt = String(document.body?.innerText || '').replace(/\s+/g, ' ').trim();

    if (/(auth\.muse\.ai|auth\.meta\.com|accountscenter\.meta\.com|\/login\b|\/signin\b|\/oidc\b)/i.test(href)) {
      return { ok: false, needLogin: true, url: href };
    }

    const scanFullTokenInDom = () => {
      const fields = document.querySelectorAll('textarea, input, code, pre, [data-testid*="token"]');
      for (const el of fields) {
        const val = String((el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') ? (el.value || '') : (el.textContent || '')).trim();
        const m = fullRe.exec(val);
        if (m) return m[1];
      }
      const mBody = fullRe.exec(String(document.body?.innerText || ''));
      return mBody ? mBody[1] : '';
    };

    const clickDoneIfPresent = async () => {
      const doneBtn = [...document.querySelectorAll('button, [role="button"]')].find(b => {
        const t = String(b.innerText || b.textContent || b.getAttribute('aria-label') || '').trim();
        return /^(完成了|完成|done|got it|確定|确定)$/i.test(t);
      });
      if (doneBtn) {
        try { (doneBtn.wrappedJSObject || doneBtn).click(); } catch (_) { try { doneBtn.click(); } catch (_2) {} }
        await waitMs(200);
      }
    };

    const copyViaIntercept = async copyBtn => {
      if (!copyBtn) return '';
      let captured = '';
      const clipObj = w.navigator && w.navigator.clipboard;
      const ClipProto = w.Clipboard && w.Clipboard.prototype;
      const origProtoWrite = ClipProto ? ClipProto.writeText : null;
      const origInstWrite = clipObj ? clipObj.writeText : null;
      try {
        if (typeof exportFunction === 'function') {
          const spy = exportFunction(function (txt) {
            captured = String(txt || '').trim();
            return w.Promise.resolve();
          }, w);
          if (ClipProto && origProtoWrite) {
            try { ClipProto.writeText = spy; } catch (_) {}
          }
          if (clipObj) {
            try { clipObj.writeText = spy; } catch (_) {}
          }
        }
        try { (copyBtn.wrappedJSObject || copyBtn).click(); } catch (_) { try { copyBtn.click(); } catch (_2) {} }
        for (let i = 0; i < 8 && !captured; i++) await waitMs(100);
      } finally {
        if (ClipProto && origProtoWrite) {
          try { ClipProto.writeText = origProtoWrite; } catch (_) {}
        }
        if (clipObj && origInstWrite) {
          try { clipObj.writeText = origInstWrite; } catch (_) {}
        }
      }
      const m = fullRe.exec(captured);
      return m ? m[1] : '';
    };

    // 1) Check if full mgst_ token is already visible in textarea/code
    let tok = scanFullTokenInDom();
    if (tok) {
      await clickDoneIfPresent();
      return { ok: true, token: tok, source: 'dom_visible' };
    }

    // 2) Check if an existing token row has a Copy button (e.g. aria-label="複製 mgst_8M2scvY...")
    const findCopyTokenBtn = () => {
      const btns = [...document.querySelectorAll('button, [role="button"]')];
      const explicit = btns.find(b => {
        const al = String(b.getAttribute('aria-label') || b.getAttribute('title') || '').trim();
        if (/撤銷|撤销|删除|刪除|revoke|delete/i.test(al)) return false;
        return /(複製|复制|copy)[\s\S]*mgst_/i.test(al);
      });
      if (explicit) return explicit;
      return btns.find(b => {
        const txt = String(b.innerText || b.textContent || '').trim();
        const al = String(b.getAttribute('aria-label') || '').trim();
        if (/撤銷|撤销|删除|刪除|revoke|delete/i.test(txt + ' ' + al)) return false;
        if (!/^(複製|复制|copy)$/i.test(txt) && !/^(複製|复制|copy)$/i.test(al)) return false;
        const rowTxt = String(b.parentElement?.parentElement?.innerText || b.parentElement?.innerText || '');
        return /mgst_/i.test(rowTxt);
      }) || null;
    };

    const existingCopyBtn = findCopyTokenBtn();
    if (existingCopyBtn) {
      tok = await copyViaIntercept(existingCopyBtn);
      if (tok) return { ok: true, token: tok, source: 'copy_intercept' };
    }

    // 3) Check if gadgets.muse.ai needs a 1-click SSO redirect via the container's existing muse.ai session
    const ssoLoginEl = [...document.querySelectorAll('button, a, [role="button"]')].find(el => {
      const txt = String(el.innerText || el.textContent || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
      return /^(登入|登录|sign\s*in|log\s*in|continue\s*with\s*muse|log\s*in\s*with\s*muse)$/i.test(txt);
    });
    if (ssoLoginEl && !existingCopyBtn) {
      if (!w.__bamGadgetSsoClicked) {
        w.__bamGadgetSsoClicked = true;
        try { (ssoLoginEl.wrappedJSObject || ssoLoginEl).click(); } catch (_) { try { ssoLoginEl.click(); } catch (_2) {} }
        return { ok: false, ssoRedirecting: true, url: href };
      }
      return { ok: false, needLogin: true, url: href };
    }

    const hasSdkHeading = /sdk\s*(代幣|令牌|tokens?)|muse\s*gadget\s*sdk/i.test(bodyTxt);
    if (!hasSdkHeading && /(登入|登录|sign in|log in|continue with meta)/i.test(bodyTxt)) {
      return { ok: false, needLogin: true, url: href };
    }

    // 4) First-time token generation requires checking "I agree to the Muse Gadget SDK Token Terms of Use" checkbox!
    const checkboxes = [...document.querySelectorAll('input[type="checkbox"], [role="checkbox"]')];
    for (const cb of checkboxes) {
      const isChecked = cb.tagName === 'INPUT' ? Boolean(cb.checked) : cb.getAttribute('aria-checked') === 'true';
      if (!isChecked) {
        const ctx = String(cb.closest('label, div, form, section')?.innerText || '').toLowerCase();
        if (/agree|terms|同意|條款|条款|sdk|token|代幣|令牌/i.test(ctx) || checkboxes.length === 1) {
          try { (cb.wrappedJSObject || cb).click(); } catch (_) { try { cb.click(); } catch (_2) {} }
          await waitMs(250);
        }
      }
    }

    // 5) Click Generate / Create token button (now enabled after Terms checkbox is checked; strictly excluding revoke/delete/logout)
    const createBtn = [...document.querySelectorAll('button, [role="button"]')].find(b => {
      if (b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
      const label = `${b.innerText || b.textContent || ''} ${b.getAttribute('aria-label') || ''}`.replace(/\s+/g, ' ').trim();
      if (/撤銷|撤销|删除|刪除|revoke|delete|登出|退出|log\s*out|sign\s*out/i.test(label)) return false;
      return /(產生|生成|建立|创建|創建|新增|获取|取得|create|generate|new|get)[\s\S]{0,20}(代幣|令牌|金鑰|密钥|token)/i.test(label)
        || /^(產生代幣|生成令牌|建立代幣|创建令牌|新代幣|新令牌|create token|generate token|new token|generate sdk token|create sdk token)$/i.test(label);
    });

    if (createBtn) {
      try { (createBtn.wrappedJSObject || createBtn).click(); } catch (_) { try { createBtn.click(); } catch (_2) {} }
      for (let k = 0; k < 20; k++) {
        await waitMs(220);
        tok = scanFullTokenInDom();
        if (tok) {
          await clickDoneIfPresent();
          return { ok: true, token: tok, source: 'generated' };
        }
        const cpBtn = findCopyTokenBtn();
        if (cpBtn) {
          tok = await copyViaIntercept(cpBtn);
          if (tok) {
            await clickDoneIfPresent();
            return { ok: true, token: tok, source: 'generated_copy' };
          }
        }
      }
    }

    return {
      ok: false,
      needLogin: !hasSdkHeading,
      error: hasSdkHeading ? '页面未找到可读取或生成的 SDK Token 控件' : '该容器尚未完成 Muse 登录授权',
      url: href
    };
  }

  function createMuseKnock(api, deps = {}) {
    const museWeb = deps.museWeb;
    const fetchImpl = deps.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    const noiseClient = deps.noiseClient
      || (root.BAMMuseNoiseClient && typeof root.BAMMuseNoiseClient.createMuseNoiseClient === 'function'
        ? root.BAMMuseNoiseClient.createMuseNoiseClient(api, deps)
        : null);
    const log = (lvl, msg, extra) => {
      try { deps.log?.(lvl, 'MuseKnock | ' + msg, extra); } catch (_) {}
    };

    let knockBridgeSecret = '';
    async function setKnockTabActive(tabId, active, ttlMs = 180000) {
      if (tabId == null) return false;
      try {
        if (root.BAMFlowLogin?.setTabActiveState) {
          return !!(await root.BAMFlowLogin.setTabActiveState(api, tabId, active, ttlMs));
        }
        const aiBase = root.BAM_AI_ORIGIN || root.BAMBuildChannel?.aiBase || 'http://127.0.0.1:19774';
        const extOrig = api?.runtime?.getURL ? String(api.runtime.getURL('')).replace(/\/+$/, '') : '';
        if (typeof fetch !== 'function' || !extOrig) return false;
        if (!knockBridgeSecret) {
          const br = await fetch(`${aiBase}/internal/bootstrap?ext=${encodeURIComponent(extOrig)}`, {
            method: 'GET',
            headers: { 'X-BAM-Ext': '1' }
          }).catch(() => null);
          const bj = br ? await br.json().catch(() => null) : null;
          if (bj?.ok && bj.bridgeSecret) knockBridgeSecret = bj.bridgeSecret;
        }
        const headers = { 'Content-Type': 'application/json', 'X-BAM-Ext': '1' };
        if (knockBridgeSecret) headers['X-BAM-Bridge'] = knockBridgeSecret;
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

    async function withKnockTabActiveGuard(tabId, fn) {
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
        held = await setKnockTabActive(tabId, true, 180000);
        if (held) {
          renewTimer = setInterval(() => {
            setKnockTabActive(tabId, true, 180000).catch(() => {});
          }, 60000);
          renewTimer?.unref?.();
        }
        return await fn();
      } finally {
        if (renewTimer) { clearInterval(renewTimer); renewTimer = null; }
        if (held) {
          held = false;
          await setKnockTabActive(tabId, false, 0).catch(() => {});
        }
      }
    }

    let tokenMap = {}; // accountId -> { token, maskedToken, status, fetchVmsStatus, source, updatedAt }
    let loaded = false;

    async function ensureLoaded() {
      if (loaded) return;
      loaded = true;
      try {
        const raw = await api.storage.local.get(K_DEVICE_TOKENS);
        if (raw && raw[K_DEVICE_TOKENS] && typeof raw[K_DEVICE_TOKENS] === 'object') {
          tokenMap = { ...raw[K_DEVICE_TOKENS] };
        }
      } catch (_) {}
    }

    async function persist() {
      try {
        await api.storage.local.set({ [K_DEVICE_TOKENS]: tokenMap });
      } catch (_) {}
    }

    async function getPublicStatus() {
      await ensureLoaded();
      const out = {};
      for (const [acctId, entry] of Object.entries(tokenMap)) {
        const tunnelActive = Boolean(noiseClient?.getStatus?.(acctId)?.connected);
        out[acctId] = sanitizeEntry(entry, tunnelActive);
      }
      return out;
    }

    async function verifyWithFetchVms(token) {
      if (!fetchImpl || !MGST_FULL_RE.test(String(token || ''))) {
        return { status: 'bound', fetchVmsStatus: 0 };
      }
      try {
        const res = await fetchImpl(FETCH_VMS_URL, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json'
          },
          credentials: 'omit',
          signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(4000) : undefined
        });
        // HTTP 401 on mgst_ SDK token is expected on fetch_vms; keep graceful 'bound' status and never break token saving
        return {
          status: res.ok ? 'verified' : 'bound',
          fetchVmsStatus: Number(res.status || 0)
        };
      } catch (_) {
        return { status: 'bound', fetchVmsStatus: 0 };
      }
    }

    async function autoAcquireToken(accountId, label = '') {
      await ensureLoaded();
      const cid = String(accountId || '').trim();
      const acctLabel = String(label || cid).trim();
      if (!cid) throw Error('缺少容器账号 ID');
      if (!api?.tabs?.query || !api?.tabs?.create || !api?.tabs?.executeScript) {
        throw Error('浏览器标签页接口不可用');
      }

      let tab = null;
      let openedByUs = false;
      const deadline = Date.now() + 11500; // Hard 12s ceiling per account so UI never hangs!
      try {
        const existingTabs = await api.tabs.query({ cookieStoreId: cid }).catch(() => []);
        tab = existingTabs.find(t => !t.discarded && /^https:\/\/gadgets\.muse\.ai\/settings\/sdk-tokens/i.test(t.url || '')) || null;
        if (!tab) {
          tab = await api.tabs.create({ url: SDK_TOKENS_URL, cookieStoreId: cid, active: false });
          openedByUs = true;
          api.sessions?.setTabValue?.(tab.id, 'bamWorker', '1')?.catch?.(() => {});
          if (api.tabs.hide) await api.tabs.hide([tab.id]).catch(() => {});
        }

        let acquireRes = null;
        let loginHits = 0;
        await withKnockTabActiveGuard(tab.id, async () => {
        while (Date.now() < deadline) {
          await new Promise(r => setTimeout(r, 500));
          const cur = await api.tabs.get(tab.id).catch(() => null);
          if (!cur) break;
          if (cur.status !== 'complete') continue;

          const urlNow = String(cur.url || '');
          if (/(auth\.muse\.ai|auth\.meta\.com|accountscenter\.meta\.com|\/login\b|\/signin\b|\/oidc\b)/i.test(urlNow)) {
            loginHits += 1;
            if (loginHits >= 4) {
              acquireRes = { ok: false, needLogin: true, error: '未登录 Muse' };
              break;
            }
            continue;
          }

          if (/^https:\/\/gadgets\.muse\.ai\//i.test(urlNow)) {
            if (!/\/settings\/sdk-tokens/i.test(urlNow)) {
              await api.tabs.update(cur.id, { url: SDK_TOKENS_URL }).catch(() => {});
              await new Promise(r => setTimeout(r, 650));
              continue;
            }
            const [res] = await api.tabs.executeScript(cur.id, {
              code: `(${pageAcquireSdkToken.toString()})()`,
              frameId: 0
            }).catch(e => [{ ok: false, execError: String(e?.message || e) }]);

            if (res?.ok && MGST_FULL_RE.test(res.token || '')) {
              acquireRes = res;
              break;
            }
            if (res?.ssoRedirecting) {
              await new Promise(r => setTimeout(r, 900));
              continue;
            }
            if (res?.needLogin) {
              loginHits += 1;
              if (loginHits >= 3) {
                acquireRes = res;
                break;
              }
            }
          }
        }
        });

        if (!acquireRes || !acquireRes.ok || !MGST_FULL_RE.test(acquireRes.token || '')) {
          const status = acquireRes?.needLogin ? 'need_login' : 'unbound';
          const readableErr = acquireRes?.needLogin
            ? '未登录 Muse'
            : String(acquireRes?.error || '获取超时，请确认该容器已登录 Muse');
          tokenMap[cid] = {
            ...(tokenMap[cid] || {}),
            status,
            message: readableErr,
            updatedAt: Date.now()
          };
          if (status === 'need_login') delete tokenMap[cid].token;
          await persist();
          return {
            ok: false,
            accountId: cid,
            label: acctLabel,
            ...sanitizeEntry(tokenMap[cid]),
            message: readableErr,
            error: readableErr
          };
        }

        const cleanToken = MGST_FULL_RE.exec(acquireRes.token)[1];
        const masked = maskSdkToken(cleanToken);
        const vmsCheck = await verifyWithFetchVms(cleanToken);
        const record = {
          token: cleanToken,
          maskedToken: masked,
          status: vmsCheck.status, // 'verified' | 'bound'
          message: `已获取 ${masked}`,
          fetchVmsStatus: vmsCheck.fetchVmsStatus,
          source: String(acquireRes.source || 'auto'),
          updatedAt: Date.now()
        };
        tokenMap[cid] = record;
        await persist();
        log('info', `已绑定容器 ${acctLabel} (${cid}) 设备 Token (${record.maskedToken}, status=${record.status})`);
        return {
          ok: true,
          accountId: cid,
          label: acctLabel,
          ...sanitizeEntry(record, Boolean(noiseClient?.getStatus?.(cid)?.connected))
        };
      } finally {
        if (openedByUs && tab?.id && api?.tabs?.remove) {
          await api.tabs.remove(tab.id).catch(() => {});
        }
      }
    }

    async function autoBindAll(accountIds = [], labelsById = {}) {
      await ensureLoaded();
      const ids = [...new Set((Array.isArray(accountIds) ? accountIds : []).map(x => String(x || '').trim()).filter(Boolean))];
      const results = new Array(ids.length);
      const concurrency = Math.min(3, Math.max(1, ids.length));
      let cursor = 0;

      const worker = async () => {
        while (cursor < ids.length) {
          const idx = cursor++;
          const id = ids[idx];
          const lbl = String((labelsById && labelsById[id]) || id);
          try {
            results[idx] = await autoAcquireToken(id, lbl);
          } catch (err) {
            const msg = String(err?.message || err || '获取失败');
            results[idx] = {
              ok: false,
              accountId: id,
              label: lbl,
              status: 'unbound',
              bound: false,
              verified: false,
              maskedToken: '',
              message: msg,
              error: msg
            };
          }
        }
      };

      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      return {
        ok: true,
        results,
        boundCount: results.filter(r => r && r.ok).length,
        tokenStatus: await getPublicStatus()
      };
    }

    async function knockSend(accountId, text, opts = {}) {
      await ensureLoaded();
      const cid = String(accountId || '').trim();
      const prompt = String(text || '').trim();
      if (!cid) throw Error('未指定目标 Muse 容器账号');
      if (!prompt) throw Error('发送文本不能为空');

      const entry = tokenMap[cid];
      const wantSubmitOnly = Boolean(opts.submitOnly);
      const tunnelOnly = opts.tunnelOnly !== false;
      const onComplete = typeof opts.onComplete === 'function' ? opts.onComplete : null;
      const makeTunnelError = reason => {
        const detail = String(reason || '连接失败').trim();
        const err = Error(`Muse Noise 隧道发送失败（${detail}），请点「看原窗」检查该容器是否已登录 muse.ai`);
        err.code = /未登录|凭证|auth|401|403/i.test(detail) ? 'auth_required' : 'tunnel_failed';
        return err;
      };

      // 1) Try official Muse Noise XX WebSocket tunnel first (0 tabs, supports both sync and submitOnly)
      if (noiseClient && typeof noiseClient.sendMessage === 'function') {
        if (wantSubmitOnly) {
          let ackResolved = false;
          let resolveAck;
          let rejectAck;
          const ackPromise = new Promise((res, rej) => {
            resolveAck = res;
            rejectAck = rej;
          });
          const jobId = `noise_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

          (async () => {
            try {
              const tunnelRes = await noiseClient.sendMessage({
                accountId: cid,
                token: entry?.token || '',
                text: prompt,
                sessionId: opts.sessionId,
                onChunk: opts.onStream,
                onAck() {
                  if (!ackResolved) {
                    ackResolved = true;
                    resolveAck({
                      ok: true,
                      submitted: true,
                      jobId,
                      accountId: cid,
                      via: 'noise_tunnel'
                    });
                  }
                },
                timeoutMs: opts.timeoutMs
              });
              const replyText = String(tunnelRes?.text ?? tunnelRes?.reply ?? (typeof tunnelRes === 'string' ? tunnelRes : '')).trim();
              if (!ackResolved) {
                ackResolved = true;
                resolveAck({
                  ok: true,
                  submitted: true,
                  jobId,
                  accountId: cid,
                  via: 'noise_tunnel'
                });
              }
              if (onComplete) {
                try {
                  onComplete({
                    ...(tunnelRes && typeof tunnelRes === 'object' ? tunnelRes : {}),
                    ok: true,
                    status: 'done',
                    text: replyText,
                    accountId: cid,
                    jobId,
                    via: 'noise_tunnel'
                  });
                } catch (_) {}
              }
            } catch (err) {
              if (!ackResolved) {
                ackResolved = true;
                rejectAck(err);
              } else if (onComplete) {
                try {
                  onComplete({
                    ok: false,
                    status: 'error',
                    error: String(err?.message || err || 'Noise 隧道流中断'),
                    accountId: cid,
                    jobId,
                    via: 'noise_tunnel'
                  });
                } catch (_) {}
              }
            }
          })();

          try {
            return await ackPromise;
          } catch (err) {
            if (tunnelOnly) {
              log('warn', `Noise 官方隧道派单失败（纯隧道模式已禁止回退网页打字）: ${err?.message || err}`);
              throw makeTunnelError(err?.message || err);
            }
            log('warn', `Noise 官方隧道派单不可用 (${err?.message || err})，回退纯文本直发`);
          }
        } else {
          try {
            const tunnelRes = await noiseClient.sendMessage({
              accountId: cid,
              token: entry?.token || '',
              text: prompt,
              sessionId: opts.sessionId,
              onChunk: opts.onStream,
              timeoutMs: opts.timeoutMs
            });
            const replyText = String(tunnelRes?.text ?? tunnelRes?.reply ?? (typeof tunnelRes === 'string' ? tunnelRes : '')).trim();
            if (tunnelRes?.ok !== false && replyText) {
              return {
                ...(tunnelRes && typeof tunnelRes === 'object' ? tunnelRes : {}),
                ok: true,
                text: replyText,
                accountId: cid,
                via: 'noise_tunnel'
              };
            }
            const reason = String(tunnelRes?.error || '空响应');
            if (tunnelOnly) {
              log('warn', `Noise 官方隧道未返回有效回复（纯隧道模式）: ${reason}`);
              throw makeTunnelError(reason);
            }
            log('warn', `Noise 官方隧道未返回有效回复 (${reason})，回退纯文本直发`);
          } catch (err) {
            if (tunnelOnly) {
              if (err?.code === 'auth_required' || err?.code === 'tunnel_failed') throw err;
              log('warn', `Noise 官方隧道不可用（纯隧道模式已禁止回退网页打字）: ${err?.message || err}`);
              throw makeTunnelError(err?.message || err);
            }
            log('warn', `Noise 官方隧道不可用 (${err?.message || err})，回退纯文本直发`);
          }
        }
      } else if (tunnelOnly && (!museWeb || typeof museWeb.ask !== 'function')) {
        throw makeTunnelError('Noise 隧道引擎未初始化');
      }

      // 2) Seamless fallback to 100% pure-text museWeb.ask (images: [] strictly enforced — zero DOM image upload!)
      if (!museWeb || typeof museWeb.ask !== 'function') {
        throw Error('Muse 对话引擎未初始化');
      }
      const res = await museWeb.ask({
        accountId: cid,
        strictAccount: true,
        cleanPrompt: true,
        prompt,
        images: [],
        timeoutMs: Number(opts.timeoutMs) || 105000,
        ...(wantSubmitOnly ? { submitOnly: true, onComplete } : {}),
        onStream: opts.onStream
      });
      if (wantSubmitOnly && res && res.submitted === true) {
        return {
          ...(res && typeof res === 'object' ? res : {}),
          ok: true,
          submitted: true,
          accountId: cid,
          via: res.via || 'plain_text'
        };
      }
      return {
        ...(res && typeof res === 'object' ? res : {}),
        ok: true,
        text: String(res?.text || ''),
        accountId: cid,
        via: 'plain_text'
      };
    }

    return {
      autoAcquireToken,
      autoBindAll,
      knockSend,
      getPublicStatus,
      maskSdkToken,
      noiseClient
    };
  }

  root.BAMMuseKnock = { createMuseKnock, maskSdkToken, K_DEVICE_TOKENS };
})(typeof globalThis === 'object' ? globalThis : this);
