/* Higgsfield (https://higgsfield.ai) Container-Isolated Web Transport.
 * Runs all fnf-api-gw.higgsfield.ai calls inside the target Firefox container tab
 * to inherit container cookies/Clerk session and bypass DataDome interception. */
(root => {
  'use strict';

  const DEFAULT_WEB_URL = 'https://higgsfield.ai/zh/ai/video?model=happy-wan';
  const API_BASE = 'https://fnf-api-gw.higgsfield.ai';
  const isHfUrl = u => /^https:\/\/([a-z0-9-]+\.)?higgsfield\.ai\//i.test(String(u || ''));

  // Self-contained page script executed inside the target container's higgsfield.ai tab.
  async function pageRunner(req) {
    const apiBase = req.apiBase || 'https://fnf-api-gw.higgsfield.ai';
    let cachedWsId = req.workspaceId || '';

    async function fetchClerkTokenFromBase(clerkBase) {
      try {
        const cr = await fetch(`${clerkBase}/v1/client`, { credentials: 'include' });
        if (!cr.ok) return '';
        const cj = await cr.json().catch(() => null);
        const resp = cj?.response || cj || {};
        const sessions = Array.isArray(resp.sessions) ? resp.sessions : [];
        const lastId = resp.last_active_session_id;
        const activeSess = sessions.find(s => s && s.id === lastId && s.status === 'active')
          || sessions.find(s => s && s.status === 'active')
          || sessions[0];
        if (!activeSess?.id) return '';
        const tr = await fetch(`${clerkBase}/v1/client/sessions/${encodeURIComponent(activeSess.id)}/tokens`, {
          method: 'POST',
          credentials: 'include'
        });
        if (!tr.ok) return '';
        const tj = await tr.json().catch(() => null);
        return String(tj?.jwt || tj?.token || '');
      } catch (_) {
        return '';
      }
    }

    function readCookieJwt() {
      try {
        const rawCookie = typeof document !== 'undefined' ? String(document.cookie || '') : '';
        if (!rawCookie) return '';
        const m = /(?:^|;\s*)__session=([^;]+)/.exec(rawCookie);
        if (!m) return '';
        const tok = decodeURIComponent(m[1] || '').trim();
        const parts = tok.split('.');
        if (parts.length !== 3) return '';
        const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
        const payload = JSON.parse(atob(padded));
        if (payload && typeof payload.exp === 'number' && payload.exp * 1000 <= Date.now() + 5000) {
          return '';
        }
        return tok;
      } catch (_) {
        return '';
      }
    }

    async function getClerkJwt() {
      const tok1 = await fetchClerkTokenFromBase('/_clerk');
      if (tok1) return tok1;
      const tok2 = await fetchClerkTokenFromBase('https://clerk.higgsfield.ai');
      if (tok2) return tok2;
      const tokCookie = readCookieJwt();
      if (tokCookie) return tokCookie;
      try {
        const w = (typeof window !== 'undefined' && window.wrappedJSObject) || (typeof window !== 'undefined' ? window : null);
        const clerk = w?.Clerk || (typeof window !== 'undefined' ? window?.Clerk : null);
        const syncTok = clerk?.session?.lastActiveToken?.jwt?.raw
          || (typeof clerk?.session?.lastActiveToken?.getRawString === 'function' ? clerk.session.lastActiveToken.getRawString() : '');
        if (syncTok) return String(syncTok);
        if (clerk?.session && typeof clerk.session.getToken === 'function') {
          const p = clerk.session.getToken();
          if (p && typeof p.then === 'function') {
            const tok = await p;
            if (tok) return String(tok);
          } else if (p) {
            return String(p);
          }
        }
      } catch (_) {}
      return '';
    }

    function writeLocalConsentFlags() {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('hf:legal_accepted', 'true');
          localStorage.setItem('hf:guest-media-consent', 'true');
        }
      } catch (_) {}
    }

    function sanitizeHappyWanParams(raw) {
      const p = (raw && typeof raw === 'object') ? raw : {};
      return {
        prompt: p.prompt ?? '',
        resolution: p.resolution ?? '720p',
        aspect_ratio: p.aspect_ratio ?? '9:16',
        duration: p.duration ?? 10,
        generate_audio: p.generate_audio !== false,
        width: p.width,
        height: p.height,
        medias: Array.isArray(p.medias) ? p.medias : []
      };
    }

    function buildHeaders(jwt, wsId, extra = {}) {
      const h = {
        Authorization: `Bearer ${jwt}`,
        'Accept-Language': 'zh-CN',
        'hf-env': 'prod',
        ...extra
      };
      if (wsId) h['hf-workspace-id'] = wsId;
      return h;
    }

    function decodeBase64(b64) {
      const clean = String(b64 || '').replace(/\s+/g, '');
      const bin = atob(clean);
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      return u8;
    }

    async function readJsonSafe(res) {
      const text = await res.text().catch(() => '');
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch (_) {}
      return { ok: res.ok, status: res.status, text, json };
    }

    function isWafChallenge(parsed) {
      return !!(parsed && parsed.status === 403 && !parsed.json && /<!doctype|<html|just a moment|cf-browser-verification|datadome/i.test(parsed.text || ''));
    }

    function isAuthFailure(parsed) {
      if (!parsed) return false;
      if (parsed.status === 401) return true;
      return parsed.status === 403 && !isWafChallenge(parsed);
    }

    async function ensureWorkspace(jwt) {
      if (cachedWsId) return cachedWsId;
      const r = await fetch(`${apiBase}/fnf/user`, {
        method: 'GET',
        headers: buildHeaders(jwt, ''),
        credentials: 'include'
      });
      const parsed = await readJsonSafe(r);
      if (parsed.status === 401 || parsed.status === 403) {
        return { authError: true, status: parsed.status };
      }
      if (!parsed.ok) {
        throw Error(`读取 Higgsfield 用户信息失败 (HTTP ${parsed.status})`);
      }
      const u = parsed.json || {};
      const ws = u.workspace_id || u.default_workspace_id || (Array.isArray(u.workspaces) ? u.workspaces[0]?.id : '') || '';
      cachedWsId = String(ws || '');
      return { user: u, workspaceId: cachedWsId };
    }

    try {
      const jwt = await getClerkJwt();
      if (!jwt) {
        if (req.action === 'checkAccount') {
          return { ok: true, data: { loggedIn: false, status: 'not_logged_in', error: '未登录 Higgsfield（无有效会话）' } };
        }
        return { ok: false, code: 'not_logged_in', error: '未登录 Higgsfield（无法获取 Clerk 会话令牌）' };
      }

      if (req.action === 'checkAccount') {
        const ur = await fetch(`${apiBase}/fnf/user`, {
          method: 'GET',
          headers: buildHeaders(jwt, cachedWsId),
          credentials: 'include'
        });
        const uParsed = await readJsonSafe(ur);
        if (uParsed.status === 401 || uParsed.status === 403) {
          return { ok: true, data: { loggedIn: false, status: 'not_logged_in', error: 'Higgsfield 登录已失效' } };
        }
        if (!uParsed.ok) {
          return { ok: false, code: 'network_error', error: `查询 Higgsfield 账号失败 (HTTP ${uParsed.status})` };
        }
        const u = uParsed.json || {};
        const email = String(u.email || u.primary_email || u.user?.email || '');
        const userId = String(u.id || u.user_id || '');
        const wsId = String(u.workspace_id || u.default_workspace_id || (Array.isArray(u.workspaces) ? u.workspaces[0]?.id : '') || cachedWsId || '');
        cachedWsId = wsId;
        if (u.blocked_at) {
          return {
            ok: true,
            workspaceId: wsId,
            data: {
              loggedIn: true,
              blocked: true,
              status: 'blocked',
              email,
              userId,
              workspaceId: wsId,
              freeRemaining: 0,
              freeMode: 'none',
              walletCredits: 0,
              quotas: { happy_wan: 0 },
              exhausted: true
            }
          };
        }
        const fgr = await fetch(`${apiBase}/fnf/user/free-gens/v2`, {
          method: 'GET',
          headers: buildHeaders(jwt, wsId),
          credentials: 'include'
        });
        const fgParsed = await readJsonSafe(fgr);
        if (fgParsed.status === 401 || fgParsed.status === 403) {
          return { ok: true, data: { loggedIn: false, status: 'not_logged_in', error: 'Higgsfield 登录已失效' } };
        }
        if (!fgParsed.ok) {
          return { ok: false, code: 'network_error', error: `查询 Happy Wan 免费次数失败 (HTTP ${fgParsed.status})` };
        }

        let walletCredits = 0;
        try {
          const wr = await fetch(`${apiBase}/fnf/workspaces/wallet`, {
            method: 'GET',
            headers: buildHeaders(jwt, wsId),
            credentials: 'include'
          });
          if (wr.status === 401 || wr.status === 403) {
            return { ok: true, data: { loggedIn: false, status: 'not_logged_in', error: 'Higgsfield 登录已失效' } };
          }
          const wParsed = await readJsonSafe(wr);
          if (wParsed.ok && wParsed.json) {
            const wb = wParsed.json;
            const rawBal = wb.credits_balance ?? wb.wallet?.credits_balance ?? wb.data?.credits_balance ?? (Array.isArray(wb) ? wb[0]?.credits_balance : undefined);
            if (rawBal !== undefined && rawBal !== null && Number.isFinite(Number(rawBal))) {
              walletCredits = Number(rawBal);
            }
          }
        } catch (_) {}

        writeLocalConsentFlags();
        let mediaConsented = false;
        try {
          const mc = await fetch(`${apiBase}/fnf/user/settings/media-consent`, {
            method: 'POST',
            headers: buildHeaders(jwt, wsId, { 'Content-Type': 'application/json' }),
            body: JSON.stringify({ media_consent: true }),
            credentials: 'include'
          });
          if (mc.ok || mc.status === 409) mediaConsented = true;
        } catch (_) {}
        try {
          await fetch(`${apiBase}/fnf/user/settings/audio-consent`, {
            method: 'POST',
            headers: buildHeaders(jwt, wsId, { 'Content-Type': 'application/json' }),
            body: JSON.stringify({ audio_consent: true }),
            credentials: 'include'
          });
        } catch (_) {}

        const fgBody = fgParsed.json;
        const items = Array.isArray(fgBody)
          ? fgBody
          : (Array.isArray(fgBody?.items) ? fgBody.items : (Array.isArray(fgBody?.data) ? fgBody.data : []));
        const pools = Array.isArray(fgBody?.pools) ? fgBody.pools : [];
        const hw = items.find(x => x && x.job_set_type === 'happy_wan');
        const signupPool = pools.find(p => p && (
          p.id === 'happy_wan_signup'
          || p.pool_id === 'happy_wan_signup'
          || p.name === 'happy_wan_signup'
          || p.job_set_type === 'happy_wan'
        ));
        const hasHappyWanEntry = Boolean(hw) || Boolean(signupPool);
        const rawCounter = Number(hw?.counter);
        const poolCounter = Number(signupPool?.counter);
        const couponCounter = (Number.isFinite(rawCounter) && rawCounter > 0)
          ? rawCounter
          : ((Number.isFinite(poolCounter) && poolCounter > 0) ? poolCounter : 0);

        let freeRemaining = 0;
        let freeMode = 'none';
        let exhausted = true;
        if (couponCounter > 0) {
          freeRemaining = couponCounter;
          freeMode = 'coupon';
          exhausted = false;
        } else if (!hasHappyWanEntry && walletCredits >= 1000) {
          freeRemaining = 1;
          freeMode = 'signup_credits';
          exhausted = false;
        }

        return {
          ok: true,
          workspaceId: wsId,
          data: {
            loggedIn: true,
            blocked: false,
            status: exhausted ? 'exhausted' : 'ready',
            email,
            userId,
            workspaceId: wsId,
            freeRemaining,
            freeMode,
            walletCredits,
            mediaConsented,
            quotas: { happy_wan: freeRemaining },
            exhausted
          }
        };
      }

      if (!cachedWsId) {
        const wsInfo = await ensureWorkspace(jwt);
        if (wsInfo && wsInfo.authError) {
          return { ok: false, code: 'not_logged_in', error: 'Higgsfield 登录已失效' };
        }
      }

      if (req.action === 'ensureMediaConsent') {
        writeLocalConsentFlags();
        const cr = await fetch(`${apiBase}/fnf/user/settings/media-consent`, {
          method: 'POST',
          headers: buildHeaders(jwt, cachedWsId, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ media_consent: true }),
          credentials: 'include'
        });
        if (cr.status === 401 || cr.status === 403) {
          return { ok: false, code: 'not_logged_in', error: 'Higgsfield 登录已失效' };
        }
        if (!cr.ok && cr.status !== 409) {
          return { ok: false, code: 'network_error', error: `媒体授权确认失败 (HTTP ${cr.status})` };
        }
        for (const [ep, payload] of [
          ['/fnf/user/settings/audio-consent', { audio_consent: true }],
          ['/fnf/user/settings/character-sheets-consent', { character_sheets_consent: true }]
        ]) {
          try {
            await fetch(`${apiBase}${ep}`, {
              method: 'POST',
              headers: buildHeaders(jwt, cachedWsId, { 'Content-Type': 'application/json' }),
              body: JSON.stringify(payload),
              credentials: 'include'
            });
          } catch (_) {}
        }
        return { ok: true, workspaceId: cachedWsId, data: { consented: true } };
      }

      if (req.action === 'uploadImage') {
        const mime = req.mime || 'image/jpeg';
        const filename = req.filename || 'image.jpg';
        const step1 = await fetch(`${apiBase}/fnf/media/batch`, {
          method: 'POST',
          headers: buildHeaders(jwt, cachedWsId, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ mimetypes: [mime], source: 'user_upload', force_ip_check: false }),
          credentials: 'include'
        });
        const p1 = await readJsonSafe(step1);
        if (p1.status === 401 || p1.status === 403) return { ok: false, code: 'not_logged_in', error: 'Higgsfield 登录已失效' };
        if (!p1.ok) return { ok: false, code: 'network_error', error: `获取图片上传凭证失败 (HTTP ${p1.status})` };
        const item = Array.isArray(p1.json) ? p1.json[0] : (p1.json?.items?.[0] || p1.json?.[0] || p1.json);
        if (!item?.id || !item?.upload_url) return { ok: false, code: 'network_error', error: '图片预签名返回缺少 id 或 upload_url' };

        const putContentType = item.content_type || mime;
        const bin = decodeBase64(req.bytesBase64);
        const step2 = await fetch(item.upload_url, {
          method: 'PUT',
          headers: { 'Content-Type': putContentType },
          body: bin,
          credentials: 'omit'
        });
        if (!step2.ok) {
          return { ok: false, code: 'network_error', error: `图片直传存储失败 (HTTP ${step2.status})` };
        }

        const step3 = await fetch(`${apiBase}/fnf/media/${encodeURIComponent(item.id)}/upload`, {
          method: 'POST',
          headers: buildHeaders(jwt, cachedWsId, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ job_id: null, filename, force_nsfw_check: false, force_ip_check: false }),
          credentials: 'include'
        });
        const p3 = await readJsonSafe(step3);
        if (p3.status === 422 || p3.json?.status === 'nsfw') {
          return {
            ok: false,
            code: 'policy_violation',
            errorCategory: 'policy_violation',
            failureCode: 'content_refusal',
            error: '图片未通过 Higgsfield 内容安全审核 (NSFW)'
          };
        }
        if (p3.status === 401 || p3.status === 403) return { ok: false, code: 'not_logged_in', error: 'Higgsfield 登录已失效' };
        if (!p3.ok) return { ok: false, code: 'network_error', error: `确认图片上传失败 (HTTP ${p3.status})` };
        return {
          ok: true,
          workspaceId: cachedWsId,
          data: {
            id: p3.json?.id || item.id,
            url: p3.json?.url || item.url || '',
            type: 'media_input',
            raw: p3.json
          }
        };
      }

      if (req.action === 'uploadAudio') {
        const ext = String(req.extension || 'wav').replace(/^\./, '').toLowerCase() || 'wav';
        const filename = req.filename || `audio.${ext}`;
        const step1 = await fetch(`${apiBase}/fnf/audio`, {
          method: 'POST',
          headers: buildHeaders(jwt, cachedWsId, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ extension: ext, name: filename }),
          credentials: 'include'
        });
        const p1 = await readJsonSafe(step1);
        if (p1.status === 401 || p1.status === 403) return { ok: false, code: 'not_logged_in', error: 'Higgsfield 登录已失效' };
        if (!p1.ok) return { ok: false, code: 'network_error', error: `获取音频上传凭证失败 (HTTP ${p1.status})` };
        const item = p1.json?.data || p1.json || {};
        if (!item?.id || !item?.upload_url) return { ok: false, code: 'network_error', error: '音频预签名返回缺少 id 或 upload_url' };

        // Must strictly use server-returned content_type (e.g. "audio/x-wav" for .wav)
        const putContentType = item.content_type || (ext === 'mp3' ? 'audio/mpeg' : 'audio/x-wav');
        const bin = decodeBase64(req.bytesBase64);
        const step2 = await fetch(item.upload_url, {
          method: 'PUT',
          headers: { 'Content-Type': putContentType },
          body: bin,
          credentials: 'omit'
        });
        if (!step2.ok) {
          return { ok: false, code: 'network_error', error: `音频直传存储失败 (HTTP ${step2.status})` };
        }

        const step3 = await fetch(`${apiBase}/fnf/audio/${encodeURIComponent(item.id)}/upload`, {
          method: 'POST',
          headers: buildHeaders(jwt, cachedWsId, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ folder_id: null }),
          credentials: 'include'
        });
        const p3 = await readJsonSafe(step3);
        if (p3.status === 422 || p3.json?.status === 'nsfw') {
          return {
            ok: false,
            code: 'policy_violation',
            errorCategory: 'policy_violation',
            failureCode: 'content_refusal',
            error: '音频未通过 Higgsfield 内容审核'
          };
        }
        if (p3.status === 401 || p3.status === 403) return { ok: false, code: 'not_logged_in', error: 'Higgsfield 登录已失效' };
        if (!p3.ok) return { ok: false, code: 'network_error', error: `确认音频上传失败 (HTTP ${p3.status})` };
        const resObj = (p3.json && typeof p3.json === 'object') ? p3.json : {};
        return {
          ok: true,
          workspaceId: cachedWsId,
          data: {
            ...resObj,
            id: resObj.id || item.id,
            url: resObj.url || item.url || '',
            type: 'audio_input',
            durationSec: Number(resObj.duration || req.durationSec || 0)
          }
        };
      }

      if (req.action === 'submitHappyWan') {
        let useFreeGens = req.useFreeGens !== false;
        const walletCredits = Number(req.walletCredits) || 0;
        const sendSubmit = async (submitParams, flagFreeGens) => {
          const sr = await fetch(`${apiBase}/fnf/jobs/v2/happy_wan`, {
            method: 'POST',
            headers: buildHeaders(jwt, cachedWsId, { 'Content-Type': 'application/json' }),
            body: JSON.stringify({
              params: submitParams,
              use_unlim: false,
              use_free_gens: flagFreeGens
            }),
            credentials: 'include'
          });
          return readJsonSafe(sr);
        };
        const isFreeGenUnavailable = spObj => {
          if (!spObj || ![400, 402, 403, 422].includes(spObj.status)) return false;
          const msg = `${spObj.text || ''} ${spObj.json?.detail || ''} ${spObj.json?.message || ''}`;
          return /free[_\s-]?gen|free_gens|no\s*free|exhausted|quota|credits|insufficient/i.test(msg);
        };

        let cleanParams = sanitizeHappyWanParams(req.params);
        if (!useFreeGens && walletCredits > 0 && walletCredits <= 1000 && cleanParams.resolution === '720p' && Number(cleanParams.duration) > 5) {
          cleanParams = { ...cleanParams, duration: 5 };
        }

        let sp = await sendSubmit(cleanParams, useFreeGens);
        if (useFreeGens && walletCredits >= 1000 && isFreeGenUnavailable(sp)) {
          useFreeGens = false;
          if (walletCredits <= 1000 && cleanParams.resolution === '720p' && Number(cleanParams.duration) > 5) {
            cleanParams = { ...cleanParams, duration: 5 };
          }
          sp = await sendSubmit(cleanParams, false);
        }

        if (sp.status === 401 || sp.status === 403) {
          return { ok: false, code: 'not_logged_in', error: 'Higgsfield 登录已失效' };
        }
        if (sp.status === 422) {
          return {
            ok: false,
            code: 'policy_violation',
            errorCategory: 'policy_violation',
            failureCode: 'content_refusal',
            error: String(sp.json?.detail || sp.json?.message || 'Higgsfield 内容安全审核未通过')
          };
        }
        if (sp.status === 402 || (!sp.ok && /free_gens|insufficient|exhausted|quota/i.test(sp.text || ''))) {
          return {
            ok: false,
            code: 'quota_exhausted',
            errorCategory: 'quota_exhausted',
            error: String(sp.json?.detail || sp.json?.message || 'Happy Wan 免费次数已用完')
          };
        }
        if (sp.status === 429) {
          return { ok: false, code: 'rate_limited', error: 'Higgsfield 请求过于频繁 (429)' };
        }
        if (!sp.ok) {
          return { ok: false, code: 'upstream_failed', error: `Happy Wan 提交失败 (HTTP ${sp.status}): ${String(sp.json?.detail || sp.text || '').slice(0, 180)}` };
        }
        const body = sp.json || {};
        const jobSet = body.job_sets?.[0] || null;
        const job = jobSet?.jobs?.[0] || body.jobs?.[0] || null;
        return {
          ok: true,
          workspaceId: cachedWsId,
          data: {
            jobSetId: jobSet?.id || body.job_set_id || '',
            jobId: job?.id || body.job_id || '',
            freeGensAfter: body.free_gens_v2 ?? null,
            raw: body
          }
        };
      }

      if (req.action === 'pollJobsStatusBatch') {
        const jobIds = Array.isArray(req.jobIds) ? req.jobIds.filter(Boolean) : [];
        const jobSetId = String(req.jobSetId || '').trim();
        if (!jobIds.length && !jobSetId) return { ok: true, workspaceId: cachedWsId, data: { jobs: [] } };

        // Primary: GET /fnf/job-sets/{jobSetId} (avoids Cloudflare 403 WAF on /fnf/jobs/* routes)
        if (jobSetId) {
          const jsr = await fetch(`${apiBase}/fnf/job-sets/${encodeURIComponent(jobSetId)}`, {
            method: 'GET',
            headers: buildHeaders(jwt, cachedWsId),
            credentials: 'include'
          });
          const jsp = await readJsonSafe(jsr);
          if (isAuthFailure(jsp)) {
            return { ok: false, code: 'not_logged_in', error: 'Higgsfield 登录已失效' };
          }
          if (jsp.ok && jsp.json && Array.isArray(jsp.json.jobs)) {
            return { ok: true, workspaceId: cachedWsId, data: jsp.json };
          }
        }

        // Secondary: POST /fnf/jobs/status-batch (real frontend payload uses { ids })
        const pr = await fetch(`${apiBase}/fnf/jobs/status-batch`, {
          method: 'POST',
          headers: buildHeaders(jwt, cachedWsId, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ ids: jobIds }),
          credentials: 'include'
        });
        const pp = await readJsonSafe(pr);
        if (isAuthFailure(pp)) {
          return { ok: false, code: 'not_logged_in', error: 'Higgsfield 登录已失效' };
        }
        if (pp.ok && pp.json) {
          return { ok: true, workspaceId: cachedWsId, data: pp.json };
        }

        // Tertiary: individual GET /fnf/jobs/{id} (only if not WAF challenged)
        const list = [];
        for (const jid of jobIds) {
          const jr = await fetch(`${apiBase}/fnf/jobs/${encodeURIComponent(jid)}`, {
            method: 'GET',
            headers: buildHeaders(jwt, cachedWsId),
            credentials: 'include'
          });
          const jp = await readJsonSafe(jr);
          if (isAuthFailure(jp)) {
            return { ok: false, code: 'not_logged_in', error: 'Higgsfield 登录已失效' };
          }
          if (jp.ok && jp.json) list.push(jp.json);
        }
        if (list.length) {
          return { ok: true, workspaceId: cachedWsId, data: { jobs: list } };
        }

        // Fallback: list recent job-sets and extract matching job(s)
        const lr = await fetch(`${apiBase}/fnf/job-sets?limit=20`, {
          method: 'GET',
          headers: buildHeaders(jwt, cachedWsId),
          credentials: 'include'
        });
        const lp = await readJsonSafe(lr);
        if (isAuthFailure(lp)) {
          return { ok: false, code: 'not_logged_in', error: 'Higgsfield 登录已失效' };
        }
        if (lp.ok && lp.json) {
          const sets = Array.isArray(lp.json) ? lp.json : (Array.isArray(lp.json.items) ? lp.json.items : (Array.isArray(lp.json.job_sets) ? lp.json.job_sets : []));
          const matchedJobs = [];
          for (const s of sets) {
            if (!s || !Array.isArray(s.jobs)) continue;
            if (jobSetId && s.id === jobSetId) {
              matchedJobs.push(...s.jobs);
              break;
            }
            for (const j of s.jobs) {
              if (j && jobIds.includes(j.id)) matchedJobs.push(j);
            }
          }
          if (matchedJobs.length) {
            return { ok: true, workspaceId: cachedWsId, data: { jobs: matchedJobs } };
          }
        }
        if (isWafChallenge(pp)) {
          return { ok: false, code: 'rate_limited', error: 'Higgsfield 轮询接口触发安全挑战 (403)，稍后重试' };
        }
        return { ok: true, workspaceId: cachedWsId, data: { jobs: [] } };
      }

      if (req.action === 'getJobDetail') {
        const jobSetId = String(req.jobSetId || '').trim();
        if (jobSetId) {
          const jsr = await fetch(`${apiBase}/fnf/job-sets/${encodeURIComponent(jobSetId)}`, {
            method: 'GET',
            headers: buildHeaders(jwt, cachedWsId),
            credentials: 'include'
          });
          const jsp = await readJsonSafe(jsr);
          if (isAuthFailure(jsp)) {
            return { ok: false, code: 'not_logged_in', error: 'Higgsfield 登录已失效' };
          }
          if (jsp.ok && jsp.json && Array.isArray(jsp.json.jobs)) {
            const d = jsp.json.jobs.find(j => j && j.id === req.jobId) || jsp.json.jobs[0];
            if (d) {
              const videoUrl = d.results?.raw?.url || d.results?.min?.url || '';
              const thumbnailUrl = d.thumbnail_url || d.results?.min?.thumbnail_url || '';
              return {
                ok: true,
                workspaceId: cachedWsId,
                data: {
                  id: d.id || req.jobId,
                  status: d.status || '',
                  videoUrl,
                  thumbnailUrl,
                  error: d.error || d.detail || '',
                  raw: d
                }
              };
            }
          }
        }
        const jr = await fetch(`${apiBase}/fnf/jobs/${encodeURIComponent(req.jobId)}`, {
          method: 'GET',
          headers: buildHeaders(jwt, cachedWsId),
          credentials: 'include'
        });
        const jp = await readJsonSafe(jr);
        if (isAuthFailure(jp)) {
          return { ok: false, code: 'not_logged_in', error: 'Higgsfield 登录已失效' };
        }
        if (!jp.ok || !jp.json) {
          return { ok: false, code: isWafChallenge(jp) ? 'rate_limited' : 'network_error', error: `获取任务详情失败 (HTTP ${jp.status})` };
        }
        const d = jp.json;
        const videoUrl = d.results?.raw?.url || d.results?.min?.url || '';
        const thumbnailUrl = d.thumbnail_url || d.results?.min?.thumbnail_url || '';
        return {
          ok: true,
          workspaceId: cachedWsId,
          data: {
            id: d.id || req.jobId,
            status: d.status || '',
            videoUrl,
            thumbnailUrl,
            error: d.error || d.detail || '',
            raw: d
          }
        };
      }

      if (req.action === 'listJobSets') {
        const limit = Math.max(1, Math.min(50, Number(req.limit) || 10));
        const lr = await fetch(`${apiBase}/fnf/job-sets?limit=${limit}`, {
          method: 'GET',
          headers: buildHeaders(jwt, cachedWsId),
          credentials: 'include'
        });
        const lp = await readJsonSafe(lr);
        if (isAuthFailure(lp)) {
          return { ok: false, code: 'not_logged_in', error: 'Higgsfield 登录已失效' };
        }
        if (!lp.ok || !lp.json) {
          return { ok: false, code: 'network_error', error: `获取任务列表失败 (HTTP ${lp.status})` };
        }
        const sets = Array.isArray(lp.json) ? lp.json : (Array.isArray(lp.json.items) ? lp.json.items : (Array.isArray(lp.json.job_sets) ? lp.json.job_sets : []));
        return { ok: true, workspaceId: cachedWsId, data: { jobSets: sets } };
      }

      return { ok: false, error: `未知的 Higgsfield 网页操作：${req.action}` };
    } catch (e) {
      return {
        ok: false,
        code: 'network_error',
        error: String(e && e.message || e || 'Higgsfield 页面执行异常')
      };
    }
  }

  function createHiggsfieldWeb(api, deps = {}) {
    const WEB_URL = deps.webUrl || root.BAMHiggsfieldMeta?.WEB_URL || DEFAULT_WEB_URL;
    const IDLE_TAB_MS = Number.isFinite(Number(deps.idleTabMs)) ? Number(deps.idleTabMs) : 30000;
    const log = deps.log || (() => {});

    const workspaceCache = new Map(); // cookieStoreId -> workspace_id
    const consentedAccounts = new Set(); // cookieStoreId
    const openingTabs = new Map(); // cookieStoreId -> Promise<tab>
    const ownedTabIds = new Set(); // tabIds created by this module
    const inflightCounts = new Map(); // cookieStoreId -> count
    const idleTimers = new Map(); // cookieStoreId -> timer

    function clearIdleTimer(cookieStoreId) {
      const tm = idleTimers.get(cookieStoreId);
      if (tm) {
        clearTimeout(tm);
        idleTimers.delete(cookieStoreId);
      }
    }

    async function closeOwnedTabsForAccount(cookieStoreId) {
      clearIdleTimer(cookieStoreId);
      if (!api?.tabs?.query || !api?.tabs?.remove) return;
      const tabs = await api.tabs.query({ cookieStoreId }).catch(() => []);
      for (const t of tabs) {
        if (!t || t.id == null || t.pinned || t.active) continue;
        if (!isHfUrl(t.url) && !ownedTabIds.has(t.id)) continue;
        let isWorker = ownedTabIds.has(t.id);
        if (!isWorker && api.sessions?.getTabValue) {
          const mark = await api.sessions.getTabValue(t.id, 'bamHfWorker').catch(() => null);
          if (mark === '1') isWorker = true;
        }
        if (isWorker) {
          ownedTabIds.delete(t.id);
          await api.tabs.remove(t.id).catch(() => {});
        }
      }
    }

    function scheduleIdleCleanup(cookieStoreId) {
      clearIdleTimer(cookieStoreId);
      if ((inflightCounts.get(cookieStoreId) || 0) > 0) return;
      const tm = setTimeout(() => {
        idleTimers.delete(cookieStoreId);
        if ((inflightCounts.get(cookieStoreId) || 0) > 0) return;
        closeOwnedTabsForAccount(cookieStoreId).catch(() => {});
      }, IDLE_TAB_MS);
      tm?.unref?.();
      idleTimers.set(cookieStoreId, tm);
    }

    async function isTabReady(tabId) {
      if (!api?.tabs?.executeScript) return true;
      const out = await api.tabs.executeScript(tabId, {
        code: 'Boolean(typeof window !== "undefined" && typeof fetch === "function" && (!document || document.readyState === "interactive" || document.readyState === "complete"))'
      }).catch(() => [false]);
      const val = Array.isArray(out) ? out[0] : out;
      return Boolean(val);
    }

    async function ensureContainerTab(cookieStoreId) {
      if (!cookieStoreId) throw Error('缺少账号容器 ID (cookieStoreId)');
      if (!api?.tabs?.query || !api?.tabs?.create || !api?.tabs?.executeScript) {
        throw Error('浏览器标签页权限不可用');
      }
      clearIdleTimer(cookieStoreId);
      const existingList = await api.tabs.query({ cookieStoreId }).catch(() => []);
      const existing = existingList.find(t => isHfUrl(t?.url));
      if (existing) {
        if (existing.discarded && api.tabs.reload) {
          await api.tabs.reload(existing.id).catch(() => {});
        } else if (existing.status === 'complete' || !api.tabs.get || await isTabReady(existing.id)) {
          return existing;
        }
      }
      if (openingTabs.has(cookieStoreId)) return openingTabs.get(cookieStoreId);
      const job = (async () => {
        let tab = existing || null;
        if (!tab) {
          tab = await api.tabs.create({ url: WEB_URL, cookieStoreId, active: false });
          if (!tab || tab.id == null) throw Error('无法创建 Higgsfield 后台标签页');
          ownedTabIds.add(tab.id);
          if (api.sessions?.setTabValue) {
            api.sessions.setTabValue(tab.id, 'bamHfWorker', '1').catch(() => {});
          }
          if (api.tabs.update) {
            Promise.resolve(api.tabs.update(tab.id, { autoDiscardable: false })).catch(() => {});
          }
        }
        if (tab.status === 'complete' && isHfUrl(tab.url)) {
          return tab;
        }
        if (typeof api.tabs.get !== 'function') {
          return tab;
        }
        for (let i = 0; i < 45; i++) {
          const cur = await api.tabs.get(tab.id).catch(() => null);
          if (!cur) throw Error('Higgsfield 后台标签页在加载期间被关闭');
          if (!cur.discarded && isHfUrl(cur.url)) {
            if (cur.status === 'complete') return cur;
            if (i >= 2 && await isTabReady(cur.id)) return cur;
          }
          await new Promise(r => setTimeout(r, 1000));
        }
        if (ownedTabIds.has(tab.id)) {
          ownedTabIds.delete(tab.id);
          await api.tabs.remove?.(tab.id).catch(() => {});
        }
        throw Error('Higgsfield 页面加载超时，请检查该容器网络或代理');
      })().finally(() => openingTabs.delete(cookieStoreId));
      openingTabs.set(cookieStoreId, job);
      return job;
    }

    async function execInTab(cookieStoreId, payload, timeoutMs = 45000) {
      inflightCounts.set(cookieStoreId, (inflightCounts.get(cookieStoreId) || 0) + 1);
      try {
        const tab = await ensureContainerTab(cookieStoreId);
        const req = {
          ...payload,
          apiBase: API_BASE,
          workspaceId: workspaceCache.get(cookieStoreId) || ''
        };
        const code = `(${pageRunner.toString()})(${JSON.stringify(req)})`;
        let tm = null;
        const rawOut = await Promise.race([
          api.tabs.executeScript(tab.id, { code }),
          new Promise((_, rej) => {
            tm = setTimeout(() => rej(Error(`Higgsfield 页面脚本响应超时 (${Math.round(timeoutMs / 1000)}s)`)), timeoutMs);
            tm?.unref?.();
          })
        ]).finally(() => { if (tm) clearTimeout(tm); });
        const res = Array.isArray(rawOut) ? rawOut[0] : rawOut;
        if (!res || typeof res !== 'object') {
          throw Error('Higgsfield 页面脚本未返回有效结果');
        }
        if (res.workspaceId) {
          workspaceCache.set(cookieStoreId, String(res.workspaceId));
        }
        if (!res.ok) {
          const err = Error(res.error || 'Higgsfield 请求失败');
          if (res.code) err.code = res.code;
          if (res.errorCategory) err.errorCategory = res.errorCategory;
          if (res.failureCode) err.failureCode = res.failureCode;
          throw err;
        }
        return res.data;
      } finally {
        const next = Math.max(0, (inflightCounts.get(cookieStoreId) || 1) - 1);
        inflightCounts.set(cookieStoreId, next);
        if (next === 0) scheduleIdleCleanup(cookieStoreId);
      }
    }

    async function checkAccount(cookieStoreId) {
      const data = await execInTab(cookieStoreId, { action: 'checkAccount' }, 30000);
      if (data?.workspaceId) workspaceCache.set(cookieStoreId, String(data.workspaceId));
      if (data?.mediaConsented) consentedAccounts.add(cookieStoreId);
      return data;
    }

    async function ensureMediaConsent(cookieStoreId) {
      if (consentedAccounts.has(cookieStoreId)) return { consented: true, cached: true };
      const data = await execInTab(cookieStoreId, { action: 'ensureMediaConsent' }, 25000);
      consentedAccounts.add(cookieStoreId);
      return data;
    }

    async function uploadImage(cookieStoreId, { bytesBase64, filename, mime } = {}) {
      await ensureMediaConsent(cookieStoreId);
      return execInTab(cookieStoreId, {
        action: 'uploadImage',
        bytesBase64,
        filename: filename || 'image.jpg',
        mime: mime || 'image/jpeg'
      }, 90000);
    }

    async function uploadAudio(cookieStoreId, { bytesBase64, filename, extension, durationSec } = {}) {
      await ensureMediaConsent(cookieStoreId);
      const ext = String(extension || '').replace(/^\./, '').toLowerCase()
        || (/\.(mp3|wav)$/i.exec(filename || '')?.[1]?.toLowerCase())
        || 'wav';
      return execInTab(cookieStoreId, {
        action: 'uploadAudio',
        bytesBase64,
        filename: filename || `audio.${ext}`,
        extension: ext,
        durationSec: Number(durationSec) || 0
      }, 90000);
    }

    async function submitHappyWan(cookieStoreId, params, opts = {}) {
      const p = (params && typeof params === 'object') ? params : {};
      const cleanParams = {
        prompt: p.prompt ?? '',
        resolution: p.resolution ?? '720p',
        aspect_ratio: p.aspect_ratio ?? '9:16',
        duration: p.duration ?? 10,
        generate_audio: p.generate_audio !== false,
        width: p.width,
        height: p.height,
        medias: Array.isArray(p.medias) ? p.medias : []
      };
      return execInTab(cookieStoreId, {
        action: 'submitHappyWan',
        params: cleanParams,
        useFreeGens: opts.useFreeGens !== false,
        walletCredits: Number(opts.walletCredits) || 0
      }, 45000);
    }

    async function pollJobsStatusBatch(cookieStoreId, jobIds, opts = {}) {
      return execInTab(cookieStoreId, { action: 'pollJobsStatusBatch', jobIds, jobSetId: opts.jobSetId || '' }, 30000);
    }

    async function getJobDetail(cookieStoreId, jobId, opts = {}) {
      return execInTab(cookieStoreId, { action: 'getJobDetail', jobId, jobSetId: opts.jobSetId || '' }, 30000);
    }

    async function listJobSets(cookieStoreId, limit = 10) {
      return execInTab(cookieStoreId, { action: 'listJobSets', limit }, 30000);
    }

    function resetAccountConsent(cookieStoreId) {
      consentedAccounts.delete(cookieStoreId);
      workspaceCache.delete(cookieStoreId);
    }

    async function disconnect() {
      for (const id of [...idleTimers.keys()]) {
        await closeOwnedTabsForAccount(id).catch(() => {});
      }
      idleTimers.clear();
    }

    return {
      WEB_URL,
      API_BASE,
      ensureContainerTab,
      closeOwnedTabsForAccount,
      checkAccount,
      ensureMediaConsent,
      uploadImage,
      uploadAudio,
      submitHappyWan,
      pollJobsStatusBatch,
      getJobDetail,
      listJobSets,
      resetAccountConsent,
      disconnect
    };
  }

  root.BAMHiggsfieldWeb = {
    createHiggsfieldWeb,
    pageRunner
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
