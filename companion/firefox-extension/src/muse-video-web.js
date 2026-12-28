/* Muse (https://muse.ai/) Muses 视频生成与 Blob/Files 抢救交付引擎 */
(root => {
  'use strict';

  function normalizeMusesDuration(raw, fallback = 10) {
    if (raw === undefined || raw === null || raw === '') return fallback;
    const s = String(raw).trim().replace(/秒|s(?:ec(?:onds?)?)?$/i, '');
    const n = Number(s);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(4, Math.min(30, Math.round(n)));
  }

  function normalizeMusesAspect(raw, fallback = '9:16') {
    const s = String(raw ?? '').trim().replace(/：/g, ':');
    if (!s) return fallback;
    const low = s.toLowerCase();
    if (s === '16:9' || s === '横屏' || s === '横版' || low === 'landscape' || low === 'horizontal') return '16:9';
    if (s === '9:16' || s === '竖屏' || s === '竖版' || low === 'portrait' || low === 'vertical') return '9:16';
    return fallback;
  }

  const MUSE_FILES_URL_RE = /^https:\/\/(?:[a-z0-9-]+\.)?muse\.ai\/(?:files|api\/[^/\s?#]+\/files)\/([^\s"'<>`]+)/i;
  const MUSE_CDN_VIDEO_HOST_RE = /^https:\/\/(?:[a-z0-9-]+\.)*(?:cloudfront\.net|amazonaws\.com|r2\.dev|fbcdn\.net|metaaivm\.com)\/[^\s"'<>`]+/i;
  const MUSE_MP4_HTTPS_RE = /^https:\/\/[^\s"'<>`]+\.mp4(?:[?#][^\s"'<>`]*)?$/i;
  const MUSE_SIGNED_QUERY_RE = /[?&](?:Signature|X-Amz-Signature|X-Goog-Signature|Policy|Expires|token|auth|sig|oh|oe)=/i;
  const MUSE_GENERATED_MEDIA_PATH_RE = /\/(?:files|renders|outputs?|generated|generations|videos?|media)\//i;
  const MUSE_STATIC_ASSET_RE = /\.(?:png|jpe?g|webp|gif|svg|ico|css|js|mjs|woff2?|ttf|eot|map|json|html?|xml)(?:[?#]|$)/i;
  const MUSE_STATIC_UI_PATH_RE = /\/(?:_next\/static|static\/chunks|static|assets|mascot|onboarding|avatars?|bundles?|chunks|favicon)\//i;
  const MUSE_MASCOT_FILE_RE = /(?:^|\/)(?:mascot|onboarding|avatar|plush|welcome|intro)[-_.\w]*\.mp4(?:[?#]|$)/i;
  const MUSE_USER_UPLOAD_PATH_RE = /\/(?:user[-_]?uploads?|uploaded[-_]?refs?|ref[-_]?images?)\//i;

  function isValidMuseFilesUrl(raw = '', opts = null) {
    const u = String(raw || '').trim();
    if (!u || /\.\.\./.test(u) || MUSE_USER_UPLOAD_PATH_RE.test(u)) return false;
    const mFiles = MUSE_FILES_URL_RE.exec(u);
    if (mFiles) {
      if (MUSE_STATIC_UI_PATH_RE.test(u)) return false;
      const tail = String(mFiles[1] || '').replace(/[?#].*$/, '');
      return tail.length >= 6 && /[A-Za-z0-9]/.test(tail);
    }
    if (MUSE_STATIC_UI_PATH_RE.test(u) || MUSE_STATIC_ASSET_RE.test(u) || MUSE_MASCOT_FILE_RE.test(u)) return false;
    if (MUSE_CDN_VIDEO_HOST_RE.test(u)) return true;
    if (MUSE_MP4_HTTPS_RE.test(u)) {
      if (opts && opts.strictGeneratedOnly) {
        return MUSE_SIGNED_QUERY_RE.test(u) || MUSE_GENERATED_MEDIA_PATH_RE.test(u);
      }
      return true;
    }
    return false;
  }

  function extractFirstMuseFilesUrl(text = '') {
    const s = String(text || '');
    if (!s || !s.includes('https://')) return '';
    const patterns = [
      /https:\/\/(?:[a-z0-9-]+\.)?muse\.ai\/(?:files|api\/[^/\s?#"'<>`]+\/files)\/[^\s"'<>`)\]]+/gi,
      /https:\/\/(?:[a-z0-9-]+\.)*(?:cloudfront\.net|amazonaws\.com|r2\.dev|fbcdn\.net|metaaivm\.com)\/[^\s"'<>`)\]]+/gi,
      /https:\/\/[^\s"'<>`)\]]+\.mp4(?:[?#][^\s"'<>`)\]]*)?/gi
    ];
    for (const re of patterns) {
      let m;
      while ((m = re.exec(s))) {
        const cand = m[0].replace(/[).,;!?。，；！？`'"\]]+$/, '');
        if (isValidMuseFilesUrl(cand)) return cand;
      }
    }
    return '';
  }

  function buildMusesVideoPrompt(rawPrompt, { duration, aspect, audioNames = [] }) {
    const base = String(rawPrompt || '').trim();
    const cleanAudioNames = Array.isArray(audioNames) ? audioNames.map(s => String(s || '').trim()).filter(Boolean) : [];
    const lines = [
      base,
      '',
      `[视频参数] 时长 ${duration} 秒，画面比例 ${aspect}。请直接使用 Muse Video 立即开始生成，不要反问或要求确认。如遇服务繁忙或模型过载请直接说明失败，不要创建定时任务。`
    ];
    if (cleanAudioNames.length > 0) {
      lines.push(`已附加 ${cleanAudioNames.length} 个参考音频文件（${cleanAudioNames.join('、')}），请结合所附参考音频生成视频并严格同步音频节奏/口型。`);
    }
    lines.push('[交付要求] 视频生成完成后，请立即调用 remote-storage upload-file 上传该视频并创建公开链接，请用反引号包裹公开下载链接直接发给我。');
    return lines.join('\n');
  }

  function createMuseVideoWeb(sharedCtx = {}) {
    const {
      api,
      log,
      pageInject,
      withMuseTabActiveGuard,
      execTabScriptWithTimeout,
      ensureOverlayAndRunOnTab,
      getMusesMeta,
      loadMusesMetaOnce,
      persistMusesMeta,
      makeQuotaBucket,
      pruneRecent7dTimestamps,
      resolveMusesEmailKey,
      listMusesContainers,
      pickNextMusesAccount,
      prepareFreshMusesThread,
      prewarmIdleMusesAccount,
      musesBusyLocks,
      livePorts,
      waitForLiveOrTimeout,
      emitAccountIdle,
      checkAccountBusyInMcp,
      normZh,
      isGenuineMuseOverload,
      isGenuineMuseRateLimit,
      parseServerQuotaResetAt,
      MUSE_NEW_THREAD_URL,
      MUSES_24H_MS,
      MUSES_7D_MS,
      MUSES_COOLDOWN_MS,
      MUSES_GENERATING_HINT_RE,
      MUSES_HARD_SAFETY_BLOCK_RE,
      MUSES_POLICY_REFUSAL_RE,
      MUSES_REGION_UNAVAILABLE_RE,
      MUSES_VIDEO_SALVAGE_MAX_BYTES,
      MUSES_VIDEO_SALVAGE_MIN_BYTES,
      MUSES_WEEKLY_QUOTA_RE
    } = sharedCtx;
    const {
      pageDismissMusesPromo,
      pageInspectMusesExtra,
      pageSalvageMusesBlobVideo,
      pageSnapshotAndStream,
      pageSubmitPromptAndImages
    } = pageInject || root.BAMMusePageInject || {};

    async function salvageMusesBlobVideoInTab(tabId, blobUrl, opts = {}) {
      const url = String(blobUrl || '').trim();
      if (tabId == null || !url || !/^(?:blob:|https:\/\/)/i.test(url) || !api?.tabs?.executeScript) {
        return { ok: false, error: 'salvage_unavailable' };
      }
      const isExplicitFilesUrl = /^https:\/\/(?:[a-z0-9-]+\.)?muse\.ai\/(?:files|api\/[^/\s?#]+\/files)\//i.test(url);
      const defaultMinBytes = (opts?.isMock || isExplicitFilesUrl) ? (10 * 1024) : MUSES_VIDEO_SALVAGE_MIN_BYTES;
      const minBytes = Number(opts?.minBytes) > 0 ? Number(opts.minBytes) : defaultMinBytes;
      const maxBytes = Number(opts?.maxBytes) > 0 ? Number(opts.maxBytes) : MUSES_VIDEO_SALVAGE_MAX_BYTES;
      const [res] = await execTabScriptWithTimeout(tabId, {
        code: `(${pageSalvageMusesBlobVideo.toString()})(${JSON.stringify({
          blobUrl: url,
          minBytes,
          maxBytes,
          isMock: Boolean(opts?.isMock)
        })})`,
        frameId: 0
      }, 45000).catch(err => [{ ok: false, error: String((err && err.message) || err) }]);
      if (res && res.ok && typeof res.base64Data === 'string' && res.base64Data.length > 0) {
        const bytes = Number(res.bytes || 0);
        if (bytes >= minBytes && bytes <= maxBytes) {
          return {
            ok: true,
            base64Data: res.base64Data,
            mimeType: String(res.mimeType || 'video/mp4').trim() || 'video/mp4',
            bytes
          };
        }
        return { ok: false, error: `bytes_out_of_range (${bytes})`, bytes };
      }
      return { ok: false, error: res?.error || 'salvage_failed' };
    }

    async function runMusesVideoJob(payload = {}) {
      await loadMusesMetaOnce();
      const rawPrompt = String(payload.prompt || '').trim();
      if (!rawPrompt) {
        throw Object.assign(Error('Muses 生成词不能为空'), { code: 'invalid_prompt', retryable: false });
      }
      const rawImages = Array.isArray(payload.images) ? payload.images.filter(Boolean) : [];
      if (rawImages.length > 8) {
        throw Object.assign(Error(`Muses 最多支持 8 张参考图（当前 ${rawImages.length} 张）`), { code: 'too_many_images', retryable: false });
      }
      const rawAudios = Array.isArray(payload.audios) ? payload.audios.filter(Boolean) : [];
      if (rawAudios.length > 3) {
        throw Object.assign(Error(`Muses 最多支持 3 个参考音频（当前 ${rawAudios.length} 个）`), { code: 'too_many_audios', retryable: false });
      }
      const duration = normalizeMusesDuration(payload.durationSec ?? payload.duration, 10);
      const aspect = normalizeMusesAspect(payload.aspect, '9:16');
      const deliveryMode = String(payload.deliveryMode || 'local').trim().toLowerCase() || 'local';
      const needRemoteFileUrl = deliveryMode !== 'local';

      // Select account from Muses linked containers (strict 1 task per account lock)
      let targetAcct = null;
      const hasCallerLease = Boolean(payload.leaseId);
      const { group, accounts } = await listMusesContainers(payload.enabledMap || null);
      if (payload.accountId) {
        const reqId = String(payload.accountId).trim();
        targetAcct = accounts.find(a => a.id === reqId) || null;
        if (!targetAcct && !group && !accounts.length) {
          throw Object.assign(Error('「火狐多账户管理」中未找到已关联 Muses 的账号容器'), { code: 'no_available_account', retryable: true });
        }
        if (!targetAcct) {
          throw Object.assign(Error(`Muses 账号池中找不到账号 ${reqId}`), { code: 'account_not_found', retryable: true });
        }
        if (musesBusyLocks.has(targetAcct.id) || (!hasCallerLease && targetAcct.busy)) {
          throw Object.assign(Error(`Muses 账号 ${targetAcct.label} 正在执行其他任务`), { code: 'account_busy', retryable: true, accountId: targetAcct.id });
        }
        const now = Date.now();
        if (targetAcct.status === 'auth_required') {
          throw Object.assign(Error(`Muses 账号 ${targetAcct.label} 未登录`), { code: 'auth_required', retryable: true, accountId: targetAcct.id });
        }
        if (targetAcct.status === 'captcha_required') {
          throw Object.assign(Error(`Muses 账号 ${targetAcct.label} 触发人机验证`), { code: 'captcha_required', retryable: true, accountId: targetAcct.id });
        }
        if (targetAcct.status === 'cooldown' && Number(targetAcct.cooldownUntil || 0) > now) {
          if (targetAcct.quotaReason === 'weekly_quota_exhausted') {
            throw Object.assign(Error(`Muses 账号 ${targetAcct.label} 每周视频生成额度冷却中`), {
              code: 'weekly_quota_exhausted',
              retryable: true,
              accountId: targetAcct.id,
              cooldownUntil: targetAcct.cooldownUntil,
              quotaReason: targetAcct.quotaReason,
              quotaResetConfidence: targetAcct.quotaResetConfidence || '',
              quotaRecoverEstimatedAt: targetAcct.quotaRecoverEstimatedAt ?? null,
              quotaResetAt: targetAcct.quotaResetAt ?? null
            });
          }
          throw Object.assign(Error(`Muses 账号 ${targetAcct.label} 处于 60 分钟冷却中`), { code: 'rate_limited', retryable: true, accountId: targetAcct.id, cooldownUntil: targetAcct.cooldownUntil, quotaReason: targetAcct.quotaReason || 'rate_limited' });
        }
      } else {
        if (!accounts.length) {
          throw Object.assign(Error('「火狐多账户管理」中未找到已关联 Muses 的账号容器'), { code: 'no_available_account', retryable: true });
        }
        targetAcct = await pickNextMusesAccount(accounts, {
          exclude: payload.exclude,
          enabledMap: payload.enabledMap || null
        });
        if (!targetAcct) {
          throw Object.assign(Error('Muses 账号池中暂无可用空闲账号'), { code: 'no_available_account', retryable: true });
        }
      }

      const acctId = targetAcct.id;
      let internalLease = null;
      let internalLeaseHb = null;
      const sched = root.BAMGlobalScheduler;
      if (!hasCallerLease && sched && typeof sched.tryAcquire === 'function') {
        const acq = sched.tryAcquire({
          platformId: 'muses',
          containerId: acctId,
          emailKey: resolveMusesEmailKey(acctId, targetAcct.email || ''),
          taskId: payload.taskId || `muses_direct_${Date.now()}`,
          kind: 'task',
          bypassStagger: true
        });
        if (!acq || !acq.ok) {
          throw Object.assign(Error(`Muses 账号 ${targetAcct.label} 正被其他平台占用 (${acq?.reason || 'container_busy'})`), {
            code: 'account_busy',
            retryable: true,
            accountId: acctId
          });
        }
        internalLease = acq.lease;
        if (internalLease?.leaseId && typeof sched.renew === 'function') {
          internalLeaseHb = setInterval(() => {
            try { sched.renew(internalLease.leaseId); } catch (_) {}
          }, 45_000);
          internalLeaseHb?.unref?.();
        }
      }
      const m = getMusesMeta(acctId, targetAcct.label || targetAcct.name || acctId);
      const prevNonBusyStatus = m.status === 'busy'
        ? ((m.everLoggedIn || Number(m.lastOkAt || 0) > 0) ? 'ready' : 'unknown')
        : m.status;
      musesBusyLocks.add(acctId);
      m.status = 'busy';
      m.lastUsedAt = Date.now();
      m.lastError = '';
      await persistMusesMeta();
      void prewarmIdleMusesAccount(acctId, payload.enabledMap || null);

      const recordMusesVideoSuccess = () => {
        const now = Date.now();
        m.status = 'ready';
        m.everLoggedIn = true;
        m.lastOkAt = now;
        m.lastError = '';
        m.cooldownUntil = 0;
        m.quotaReason = '';
        m.quotaResetAt = null;
        m.quotaRecoverEstimatedAt = null;
        m.quotaResetConfidence = '';
        m.videoQuota = makeQuotaBucket(null, now);
        m.recentVideoTimestamps = pruneRecent7dTimestamps([...(m.recentVideoTimestamps || []), now], now);
      };

      const throwWeeklyQuotaExhausted = replyTxt => {
        const now = Date.now();
        m.recentVideoTimestamps = pruneRecent7dTimestamps(m.recentVideoTimestamps, now);
        const serverExact = parseServerQuotaResetAt(replyTxt, now);
        if (serverExact) {
          m.quotaResetAt = serverExact;
          m.quotaRecoverEstimatedAt = null;
          m.cooldownUntil = serverExact;
          m.quotaResetConfidence = 'server_exact';
        } else if (m.recentVideoTimestamps.length >= 2) {
          const est = Math.min(...m.recentVideoTimestamps) + MUSES_7D_MS;
          m.quotaResetAt = null;
          m.quotaRecoverEstimatedAt = est;
          m.cooldownUntil = est;
          m.quotaResetConfidence = 'rolling_7d_local';
        } else {
          m.quotaResetAt = null;
          m.quotaRecoverEstimatedAt = null;
          m.cooldownUntil = now + MUSES_24H_MS;
          m.quotaResetConfidence = 'daily_probe_24h';
        }
        m.status = 'cooldown';
        m.quotaReason = 'weekly_quota_exhausted';
        m.videoQuota = {
          status: 'cooldown',
          cooldownUntil: m.cooldownUntil,
          quotaReason: m.quotaReason,
          quotaResetAt: m.quotaResetAt ?? m.quotaRecoverEstimatedAt ?? m.cooldownUntil
        };
        m.lastError = 'Muses 账号每周视频生成额度已用完';
        throw Object.assign(Error(m.lastError), {
          code: 'weekly_quota_exhausted',
          retryable: true,
          accountId: acctId,
          cooldownUntil: m.cooldownUntil,
          quotaReason: m.quotaReason,
          quotaResetConfidence: m.quotaResetConfidence,
          quotaRecoverEstimatedAt: m.quotaRecoverEstimatedAt,
          quotaResetAt: m.quotaResetAt
        });
      };

      const checkCancelled = () => {
        if (payload.signal?.aborted) return true;
        if (typeof payload.isCancelled === 'function' && payload.isCancelled()) return true;
        return false;
      };
      let currentConversationUrl = '';
      const notifyProgress = info => {
        if (typeof payload.onProgress === 'function') {
          try {
            const convUrl = String(info?.conversationUrl || currentConversationUrl || '').trim();
            payload.onProgress({
              accountId: acctId,
              accountLabel: m.label,
              ...(convUrl ? { conversationUrl: convUrl } : {}),
              ...info
            });
          } catch (_) {}
        }
      };

      let activeTabId = null;
      try {
        if (checkCancelled()) {
          throw Object.assign(Error('任务已取消'), { code: 'cancelled', retryable: false, accountId: acctId });
        }
        notifyProgress({ stage: 'preparing' });
        const tab = await prepareFreshMusesThread(acctId, m.label);
        activeTabId = tab.id;
        currentConversationUrl = String(tab.url || MUSE_NEW_THREAD_URL).trim();
        return await withMuseTabActiveGuard(tab.id, async () => {
        await execTabScriptWithTimeout(tab.id, { code: `(${pageDismissMusesPromo.toString()})()`, frameId: 0 }, 8000).catch(() => null);
        notifyProgress({ stage: 'submitting', tabId: tab.id, conversationUrl: currentConversationUrl });

        const audioNames = rawAudios.map((au, idx) => (
          au && typeof au === 'object' && au.name ? String(au.name).trim() : `audio_${idx + 1}`
        )).filter(Boolean);
        const finalPrompt = buildMusesVideoPrompt(rawPrompt, { duration, aspect, needRemoteFileUrl, audioNames });

        const readBaseline = async () => {
          const [snap] = await execTabScriptWithTimeout(tab.id, {
            code: `(${pageSnapshotAndStream.toString()})(${JSON.stringify({ mode: 'baseline' })})`,
            frameId: 0
          }, 15000).catch(() => [null]);
          return snap || {};
        };

        let baseSnap = await readBaseline();
        const baselineFilesUrls = new Set();
        const baselineVideoSrcs = new Set();
        const rejectedBlobUrls = new Set();
        const [baseExtra] = await execTabScriptWithTimeout(tab.id, {
          code: `(${pageInspectMusesExtra.toString()})({ autoScroll: false })`,
          frameId: 0
        }, 12000).catch(() => [null]);
        const recordBaselineUrl = u => {
          const cu = String(u || '').trim();
          if (!cu) return;
          baselineFilesUrls.add(cu);
          baselineVideoSrcs.add(cu);
        };
        for (const list of [
          baseExtra?.filesUrls,
          baseExtra?.resourceMp4Urls,
          baseExtra?.allVideoSrcs,
          baseSnap?.filesUrls,
          baseSnap?.baselineFilesUrls,
          baseSnap?.resourceMp4Urls
        ]) {
          if (Array.isArray(list)) {
            for (const u of list) recordBaselineUrl(u);
          }
        }
        for (const vList of [baseExtra?.videoAttachments, baseSnap?.videoAttachments]) {
          if (Array.isArray(vList)) {
            for (const v of vList) recordBaselineUrl(v?.src);
          }
        }

        const snifferFilesUrls = [];
        const snifferSeen = new Set();
        const recordSnifferUrl = details => {
          const u = String(details?.url || '').trim();
          if (!u || snifferSeen.has(u) || baselineFilesUrls.has(u) || baselineVideoSrcs.has(u)) return;
          if (details?.tabId !== tab.id) return;
          const rType = String(details?.type || '').toLowerCase();
          if (rType === 'image' || rType === 'stylesheet' || rType === 'script' || rType === 'font') return;
          const method = String(details?.method || '').toUpperCase();
          if (method && method !== 'GET' && method !== 'HEAD') return;
          if (isValidMuseFilesUrl(u, { strictGeneratedOnly: true })) {
            snifferSeen.add(u);
            snifferFilesUrls.push(u);
          }
        };
        let wrOnBeforeReq = null;
        let wrOnCompleted = null;
        const wrFilter = { urls: ['https://*/*'], tabId: tab.id };
        try {
          if (api?.webRequest?.onBeforeRequest?.addListener) {
            wrOnBeforeReq = details => {
              try { recordSnifferUrl(details); } catch (_) {}
            };
            api.webRequest.onBeforeRequest.addListener(wrOnBeforeReq, wrFilter);
          }
          if (api?.webRequest?.onCompleted?.addListener) {
            wrOnCompleted = details => {
              try {
                if (!details?.statusCode || (details.statusCode >= 200 && details.statusCode < 400)) {
                  recordSnifferUrl(details);
                }
              } catch (_) {}
            };
            api.webRequest.onCompleted.addListener(wrOnCompleted, wrFilter);
          }
        } catch (_) {}

        try {
        const submitPromptText = finalPrompt;
        const linesNonEmpty = submitPromptText.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        const firstLine = linesNonEmpty[0] || submitPromptText;
        const lastLine = linesNonEmpty[linesNonEmpty.length - 1] || firstLine;
        let promptSnippet = firstLine.slice(0, 48);
        let promptTail = lastLine.slice(0, 48);
        let sentPromptTail = submitPromptText.slice(-300);

        const totalImgChars = rawImages.reduce((sum, im) => {
          const du = typeof im === 'string' ? im : String(im?.dataUrl || '');
          return sum + du.length;
        }, 0);
        const totalAudioChars = rawAudios.reduce((sum, au) => {
          const du = typeof au === 'string' ? au : String(au?.dataUrl || '');
          return sum + du.length;
        }, 0);
        const totalFilesCount = rawImages.length + rawAudios.length;
        const useStashedImages = totalFilesCount > 0 && (totalImgChars + totalAudioChars) > 1000000;
        const submitTimeoutMs = Math.max(75000, 45000 + totalFilesCount * 15000 + (rawAudios.length > 0 ? 15000 : 0));
        let submitTimedOut = false;
        if (useStashedImages) {
          await execTabScriptWithTimeout(tab.id, {
            code: '(() => { const w = (typeof window.wrappedJSObject === "object" && window.wrappedJSObject) ? window.wrappedJSObject : window; w.__bamPendingMusesImages = []; window.__bamPendingMusesImages = []; w.__bamPendingMusesAudios = []; window.__bamPendingMusesAudios = []; return true; })()',
            frameId: 0
          }, 15000).catch(err => {
            if (err && (err.isExecTimeout || err.code === 'exec_script_timeout')) submitTimedOut = true;
            else throw err;
          });
          for (let imgIdx = 0; !submitTimedOut && imgIdx < rawImages.length; imgIdx++) {
            await execTabScriptWithTimeout(tab.id, {
              code: `((item) => { const w = (typeof window.wrappedJSObject === "object" && window.wrappedJSObject) ? window.wrappedJSObject : window; const cloned = (typeof cloneInto === "function" && w !== window) ? cloneInto(item, w) : item; if (Array.isArray(w.__bamPendingMusesImages)) w.__bamPendingMusesImages.push(cloned); if (Array.isArray(window.__bamPendingMusesImages)) window.__bamPendingMusesImages.push(item); return true; })(${JSON.stringify(rawImages[imgIdx])})`,
              frameId: 0
            }, 15000).catch(err => {
              if (err && (err.isExecTimeout || err.code === 'exec_script_timeout')) submitTimedOut = true;
              else throw err;
            });
          }
          for (let auIdx = 0; !submitTimedOut && auIdx < rawAudios.length; auIdx++) {
            await execTabScriptWithTimeout(tab.id, {
              code: `((item) => { const w = (typeof window.wrappedJSObject === "object" && window.wrappedJSObject) ? window.wrappedJSObject : window; const cloned = (typeof cloneInto === "function" && w !== window) ? cloneInto(item, w) : item; if (Array.isArray(w.__bamPendingMusesAudios)) w.__bamPendingMusesAudios.push(cloned); if (Array.isArray(window.__bamPendingMusesAudios)) window.__bamPendingMusesAudios.push(item); return true; })(${JSON.stringify(rawAudios[auIdx])})`,
              frameId: 0
            }, 15000).catch(err => {
              if (err && (err.isExecTimeout || err.code === 'exec_script_timeout')) submitTimedOut = true;
              else throw err;
            });
          }
        }

        const [submitRes] = submitTimedOut
          ? [{ ok: false, error: `executeScript timeout (${submitTimeoutMs}ms)` }]
          : await execTabScriptWithTimeout(tab.id, {
            code: `(${pageSubmitPromptAndImages.toString()})(${JSON.stringify({
              prompt: submitPromptText,
              images: useStashedImages ? [] : rawImages,
              audios: useStashedImages ? [] : rawAudios,
              useStashedImages,
              requireImages: totalFilesCount > 0
            })})`,
            frameId: 0
          }, submitTimeoutMs).catch(err => {
            if (err && (err.isExecTimeout || err.code === 'exec_script_timeout')) {
              submitTimedOut = true;
            }
            return [{ ok: false, error: String(err && err.message || err) }];
          });

        if (submitTimedOut) {
          log('warn', `Muses 提交脚本硬超时 (${submitTimeoutMs}ms) [${m.label}]，重载标签页并触发换号重试`, 'muse-web');
          if (api?.tabs?.reload) {
            await api.tabs.reload(tab.id).catch(() => {});
          }
          throw Object.assign(Error(`Muses 提交阶段超时 (${Math.round(submitTimeoutMs / 1000)}s)`), {
            code: 'submit_timeout',
            retryable: true,
            accountId: acctId
          });
        }

        if (!submitRes || !submitRes.ok) {
          log('warn', `Muses 提交失败 [${m.label}]: ${submitRes?.error || '未知错误'} (req=${submitRes?.requestedFiles ?? totalFilesCount}[${rawImages.length}图/${rawAudios.length}音频], att=${submitRes?.attachedBeforeSend ?? 'n/a'}, rem=${submitRes?.remainingAttach ?? 'n/a'}, tries=${submitRes?.sendAttempts ?? 0}, method=${submitRes?.attachMethod || 'none'}, clicked=${submitRes?.probe?.sentBtnInfo || 'none'}, refills=${submitRes?.probe?.refillCount ?? 0}, uDelta=${submitRes?.probe?.userTurnsDelta ?? 0})`, 'muse-web');
          if (submitRes?.probe) {
            log('warn', `Muses 按钮探针 [${m.label}] afterFill=${JSON.stringify(submitRes.probe.btnsAfterFill || [])}`, 'muse-web');
          }
          if (submitRes?.diag) {
            log('warn', `Muses 失败现场 [${m.label}] nonRmBtns=${JSON.stringify(submitRes.diag.nonRmBtns || [])} alerts=${JSON.stringify(submitRes.diag.alerts || [])}`, 'muse-web');
          }
          if (submitRes?.authRequired) {
            m.status = 'auth_required';
            m.lastError = submitRes.error || 'Muses 账号未登录';
            throw Object.assign(Error(m.lastError), { code: 'auth_required', retryable: true, accountId: acctId });
          }
          if (submitRes?.uiNotReady) {
            log('warn', `Muses 页面未就绪（非掉登录），重载标签页并触发重试 [${m.label}]`, 'muse-web');
            if (api?.tabs?.reload) {
              await api.tabs.reload(tab.id).catch(() => {});
            }
            throw Object.assign(Error(submitRes.error || '未找到 Muse 输入框（页面未就绪）'), {
              code: 'ui_not_ready',
              retryable: true,
              accountId: acctId
            });
          }
          throw Object.assign(Error(submitRes?.error || '发送 Muses 视频生成消息失败'), {
            code: submitRes?.attachFailed ? 'attach_failed' : 'submit_failed',
            retryable: true,
            accountId: acctId
          });
        }

        try {
          const latestTab = api?.tabs?.get ? await api.tabs.get(tab.id).catch(() => null) : null;
          const postSubmitUrl = String(submitRes?.url || latestTab?.url || '').trim();
          if (/^https:\/\//i.test(postSubmitUrl)) {
            currentConversationUrl = postSubmitUrl;
          }
        } catch (_) {}
        log('info', `Muses 已提交生成 [${m.label}] (${rawImages.length}图${rawAudios.length ? `+${rawAudios.length}音频` : ''}, att=${submitRes.attachedBeforeSend ?? 0}/${totalFilesCount}, ${duration}s, ${aspect}, method=${submitRes.attachMethod || 'text'})`, {
          accountId: acctId,
          tabId: tab.id
        });
        notifyProgress({ stage: 'generating', tabId: tab.id, conversationUrl: currentConversationUrl });

        const maxWallMs = Math.min(25 * 60 * 1000, Math.max(2000, Number(payload.timeoutMs) || 15 * 60 * 1000));
        const idleTimeoutMs = Math.min(maxWallMs, Math.max(5000, Number(payload.idleTimeoutMs) || 8 * 60 * 1000));
        const startAt = Date.now();
        let lastChangeAt = Date.now();
        let lastAliveAt = Date.now();
        let lastApproveAt = 0;
        let lastProactiveApproveAt = 0;
        let lastDiagSnap = null;
        let stableCount = 0;
        let sawAssist = false;
        let lastReplyText = '';
        let lastBlobUrl = '';
        let lastFilesUrl = '';
        let blobReadyAt = 0;
        let nudged = false;
        let followUpSent = false;
        let followUpSentAt = 0;
        const sentPrompts = new Set([submitPromptText.trim(), rawPrompt.trim()].filter(Boolean));
        const isEchoedUserPrompt = txt => {
          const t = String(txt || '').replace(/\s+/g, ' ').trim();
          if (!t) return false;
          if (extractFirstMuseFilesUrl(t)) return false;
          for (const sp of sentPrompts) {
            const ns = String(sp || '').replace(/\s+/g, ' ').trim();
            if (!ns) continue;
            if (t.length > ns.length + 30) continue;
            if (t === ns || (t.length >= 16 && ns.includes(t))) return true;
          }
          if (/^请不要提问或确认[，,]立即按原始描述直接生成/.test(t) && t.length <= 220) return true;
          if (/^请立即调用\s*remote-storage\s*upload-file\s*将刚才生成的视频上传/.test(t) && t.length <= 160) return true;
          return false;
        };
        const buildBlobFallbackResult = (blobUrl, convUrl, reply) => {
          recordMusesVideoSuccess();
          return {
            ok: true,
            accountId: acctId,
            accountLabel: m.label,
            tabId: tab.id,
            conversationUrl: convUrl || tab.url || MUSE_NEW_THREAD_URL,
            blobUrl,
            filesUrl: '',
            videoUrl: blobUrl,
            blobFallback: true,
            duration,
            aspect,
            replyText: reply
          };
        };
        const salvageBlobOrThrowMissingFilesUrl = async (blobUrl, convUrl, reply, errMessage) => {
          const salvaged = await salvageMusesBlobVideoInTab(tab.id, blobUrl);
          if (salvaged && salvaged.ok && salvaged.base64Data) {
            log('info', `Muses 未获取到公开链接，已从页内 blob: 成功抢救视频 [${m.label}] (${Math.round((salvaged.bytes || 0) / 1024)}KB)`, {
              accountId: acctId,
              tabId: tab.id
            });
            recordMusesVideoSuccess();
            return {
              ok: true,
              accountId: acctId,
              accountLabel: m.label,
              tabId: tab.id,
              conversationUrl: convUrl || tab.url || MUSE_NEW_THREAD_URL,
              blobUrl,
              filesUrl: '',
              videoUrl: '',
              base64Data: salvaged.base64Data,
              mimeType: salvaged.mimeType || 'video/mp4',
              bytes: salvaged.bytes,
              salvagedFromBlob: true,
              blobFallback: true,
              duration,
              aspect,
              replyText: reply
            };
          }
          if (salvaged && !salvaged.ok && salvaged.error && salvaged.error !== 'salvage_unavailable') {
            log('warn', `Muses 页内 blob: 视频抢救未成功 [${m.label}]: ${salvaged.error}`, {
              accountId: acctId,
              tabId: tab.id
            });
          }
          if (payload.allowBlobFallback === true) {
            return buildBlobFallbackResult(blobUrl, convUrl, reply);
          }
          throw Object.assign(Error(errMessage), {
            code: 'missing_files_url',
            retryable: true,
            accountId: acctId,
            blobUrl
          });
        };

        while (Date.now() - startAt < maxWallMs) {
          if (checkCancelled()) {
            throw Object.assign(Error('任务已取消'), { code: 'cancelled', retryable: false, accountId: acctId });
          }
          await waitForLiveOrTimeout(acctId, livePorts.has(acctId) ? 300 : 200);

          const [st] = await execTabScriptWithTimeout(tab.id, {
            code: `(${pageSnapshotAndStream.toString()})(${JSON.stringify({
              promptSnippet,
              promptTail,
              promptEndAnchor: '',
              sentPromptRaw: sentPromptTail,
              baselineTextLen: baseSnap.baselineTextLen || 0,
              baselineUserCount: baseSnap.baselineUserCount || 0,
              baselineAssistantCount: baseSnap.baselineAssistantCount || 0,
              baselineFailBadgeCount: baseSnap.baselineFailBadgeCount || 0,
              baselineDeliveringBadgeCount: baseSnap.baselineDeliveringBadgeCount || 0,
              baselineMarkerTail: baseSnap.baselineMarkerTail || ''
            })})`,
            frameId: 0
          }, 15000).catch(err => [{ ok: false, tabErr: String(err && err.message || err) }]);

          if (!st || !st.ok) {
            throw Object.assign(Error(st?.tabErr || st?.error || '读取 Muses 页面状态失败'), {
              code: 'stream_read_error',
              retryable: true,
              accountId: acctId
            });
          }

          const [mx] = await execTabScriptWithTimeout(tab.id, {
            code: `(${pageInspectMusesExtra.toString()})({ autoScroll: true })`,
            frameId: 0
          }, 12000).catch(() => [null]);

          await execTabScriptWithTimeout(tab.id, {
            code: `(${pageDismissMusesPromo.toString()})()`,
            frameId: 0
          }, 12000).catch(() => [null]);

          if (st.url && /^https:\/\//i.test(st.url) && st.url !== currentConversationUrl) {
            currentConversationUrl = st.url;
          }

          if (st.captchaHit) {
            m.status = 'captcha_required';
            m.lastError = 'Muses 会话触发人机验证';
            throw Object.assign(Error(m.lastError), { code: 'captcha_required', retryable: true, accountId: acctId, conversationUrl: currentConversationUrl });
          }

          const liveEntry = livePorts.get(acctId);
          const liveEv = (liveEntry && (Date.now() - (liveEntry.lastEventAt || 0) < 15000)) ? liveEntry.lastEvent : null;

          const videoMap = new Map();
          const noSrcVideos = [];
          for (const srcList of [mx?.videoAttachments, st.videoAttachments, liveEv?.videoAttachments]) {
            if (!Array.isArray(srcList)) continue;
            for (const v of srcList) {
              if (!v || typeof v !== 'object') continue;
              const vs = String(v.src || '').trim();
              if (!vs) {
                noSrcVideos.push(v);
                continue;
              }
              if (baselineVideoSrcs.has(vs) || baselineFilesUrls.has(vs) || rejectedBlobUrls.has(vs)) continue;
              const prev = videoMap.get(vs);
              if (!prev || (v.ready && !prev.ready) || (!v.loading && prev.loading)) {
                videoMap.set(vs, v);
              }
            }
          }
          const videoList = [...videoMap.values(), ...(videoMap.size ? [] : noSrcVideos)];
          const readyVideo = videoList.find(v => v && v.ready && v.src) || videoList.find(v => v && !v.loading && v.src) || null;
          const pickNonBaselineBlob = raw => {
            const cu = String(raw || '').trim();
            if (!cu || baselineVideoSrcs.has(cu) || baselineFilesUrls.has(cu) || rejectedBlobUrls.has(cu)) return '';
            return cu;
          };
          const blobVideoUrl = pickNonBaselineBlob(mx?.blobVideoUrl) || pickNonBaselineBlob(st.blobVideoUrl) || pickNonBaselineBlob(readyVideo?.src) || '';
          if (blobVideoUrl && !blobReadyAt) {
            blobReadyAt = Date.now();
          }

          const isMuseChromeNoise = txt => {
            const stripped = String(txt || '')
              .replace(/(?:Muse|Dash|已连接|已連線|Connected|批准记录|批准記錄|Approvals|新旁聊|打开聊天和旁聊|打開聊天和旁聊|未读聊天|未讀聊天|通话|通話|今天|昨天|Today|Yesterday|消息|Message)/gi, '')
              .replace(/[\s·•\-—–:|,.，。!！?？0-9]/g, '');
            return stripped.length === 0;
          };
          const rawReplyCandidate = String(st.replyText || '');
          const echoedPrompt = isEchoedUserPrompt(rawReplyCandidate);
          const rawReplyText = echoedPrompt ? '' : rawReplyCandidate;
          const cleanReplyText = isMuseChromeNoise(rawReplyText) ? '' : rawReplyText;
          if (cleanReplyText || (!echoedPrompt && (st.hasAssistRole || st.gainedAssistantTurn || st.siblingTurnFound) && !isMuseChromeNoise(rawReplyText))) {
            sawAssist = true;
          }
          const replyText = sawAssist ? cleanReplyText : '';

          const domFilesSet = new Set();
          for (const list of [mx?.filesUrls, st.filesUrls, liveEv?.filesUrls, snifferFilesUrls]) {
            if (!Array.isArray(list)) continue;
            for (const u of list) {
              const cu = String(u || '').trim();
              if (cu && !baselineFilesUrls.has(cu) && !baselineVideoSrcs.has(cu)) domFilesSet.add(cu);
            }
          }
          const domFilesList = [...domFilesSet];
          const replyFilesUrl = extractFirstMuseFilesUrl(replyText);
          const rawCandidates = [
            mx?.filesVideoUrl,
            st.filesVideoUrl,
            liveEv?.filesVideoUrl,
            ...domFilesList,
            ...videoList.map(v => v?.src),
            replyFilesUrl
          ].filter(u => {
            const cu = String(u || '').trim();
            return cu && !baselineFilesUrls.has(cu) && !baselineVideoSrcs.has(cu);
          });
          const filesVideoUrl = String(rawCandidates.find(u => isValidMuseFilesUrl(u)) || '').trim();

          const videoLoading = Boolean(mx?.videoLoading || st.videoLoading || videoList.some(v => v && v.loading) || (Array.isArray(liveEv?.videoAttachments) && liveEv.videoAttachments.some(v => v && v.loading)));
          const sideChatActive = Boolean(mx?.sideChatActive || st.sideChatActive);
          const hasPendingApproval = Boolean(mx?.hasPendingApproval || st.hasPendingApproval || st.hasPendingApprovalBtn || liveEv?.hasPendingApproval || liveEv?.hasPendingApprovalBtn);
          const hasActiveToolCard = Boolean(st.hasActiveToolCard || mx?.hasActiveToolCard || liveEv?.hasActiveToolCard);

          const hasHistoryListLeak = txt => /(?:(?:^|\n)\s*(?:今天|昨天|Today|Yesterday)\s*(?:\n|$)|今天[\s\S]{0,600}昨天|Today[\s\S]{0,600}Yesterday|(?:已连接|已連結|已連線|Connected)[\s\S]{0,160}(?:今天|昨天|Today|Yesterday|需要审核|需要審核))/i.test(String(txt || ''));

          if (replyText && !filesVideoUrl && !blobVideoUrl && !hasHistoryListLeak(replyText) && MUSES_REGION_UNAVAILABLE_RE.test(normZh(replyText))) {
            try {
              await execTabScriptWithTimeout(tab.id, {
                code: `(() => { const b = document.querySelector('button[data-pel-click="chat_stop_response"], button[aria-label*="停止"], button[aria-label*="Stop"]'); if (b && !b.disabled) b.click(); })()`,
                frameId: 0
              }, 8000).catch(() => {});
            } catch (_) {}
            m.status = 'region_blocked';
            m.cooldownUntil = 0;
            m.quotaReason = 'region_unavailable';
            m.lastError = '该账号所在地区不支持 Muse Video（已自动标记停用）';
            await persistMusesMeta();
            throw Object.assign(Error(m.lastError + '：' + replyText.slice(0, 100)), {
              code: 'region_unavailable',
              retryable: true,
              accountId: acctId,
              quotaReason: 'region_unavailable'
            });
          }

          if (st.rateHit && !blobVideoUrl && !filesVideoUrl) {
            m.status = 'cooldown';
            m.cooldownUntil = Date.now() + MUSES_COOLDOWN_MS;
            m.quotaReason = 'rate_limited';
            m.quotaResetAt = null;
            m.quotaRecoverEstimatedAt = null;
            m.quotaResetConfidence = '';
            m.videoQuota = { status: 'cooldown', cooldownUntil: m.cooldownUntil, quotaReason: 'rate_limited', quotaResetAt: null };
            m.lastError = 'Muses 账号请求频率/额度达上限，冷却 60 分钟';
            throw Object.assign(Error(m.lastError), {
              code: 'rate_limited',
              retryable: true,
              accountId: acctId,
              cooldownUntil: m.cooldownUntil,
              quotaReason: m.quotaReason
            });
          }

          if ((hasPendingApproval || hasActiveToolCard) && (Date.now() - lastApproveAt >= 4000)) {
            lastApproveAt = Date.now();
            lastProactiveApproveAt = lastApproveAt;
            await ensureOverlayAndRunOnTab(tab.id, {
              autoApprove: true,
              roleMeta: { role: 'worker', alias: m.label || '', groupName: 'Muses', roleLabel: 'Muses 视频' }
            }).catch(() => {});
          } else if (!filesVideoUrl && (Date.now() - Math.max(lastApproveAt, lastProactiveApproveAt) >= 2800)) {
            lastProactiveApproveAt = Date.now();
            await ensureOverlayAndRunOnTab(tab.id, {
              autoApprove: true,
              roleMeta: { role: 'worker', alias: m.label || '', groupName: 'Muses', roleLabel: 'Muses 视频' }
            }).catch(() => {});
          }

          const generating = Boolean(
            st.hasStopBtn
            || st.busyEl
            || st.stillThinkingHint
            || hasActiveToolCard
            || hasPendingApproval
            || sideChatActive
            || videoLoading
            || checkAccountBusyInMcp(acctId)
          );

          lastDiagSnap = {
            elapsedSec: Math.round((Date.now() - startAt) / 1000),
            sawAssist,
            userAppeared: Boolean(st.userAppeared),
            generating,
            hasStopBtn: Boolean(st.hasStopBtn),
            hasActiveToolCard,
            hasPendingApproval,
            sideChatActive,
            videoLoading,
            videoCnt: videoList.length,
            filesCnt: domFilesList.length,
            snifferCnt: snifferFilesUrls.length,
            blobLen: (blobVideoUrl || '').length,
            replyTail: (replyText || '').slice(-120)
          };

          if (generating) {
            if (Date.now() - lastChangeAt < 300000) {
              lastAliveAt = Date.now();
            }
            stableCount = 0;
          }

          if (replyText !== lastReplyText || blobVideoUrl !== lastBlobUrl || filesVideoUrl !== lastFilesUrl) {
            lastReplyText = replyText;
            lastBlobUrl = blobVideoUrl;
            lastFilesUrl = filesVideoUrl;
            lastChangeAt = Date.now();
            lastAliveAt = Date.now();
            stableCount = 0;
            notifyProgress({
              stage: filesVideoUrl ? 'uploaded' : (blobVideoUrl ? 'video_ready' : 'generating'),
              tabId: tab.id,
              conversationUrl: currentConversationUrl || st.url || tab.url || MUSE_NEW_THREAD_URL,
              blobUrl: blobVideoUrl,
              filesUrl: filesVideoUrl
            });
          } else if (!generating && (sawAssist || blobVideoUrl || filesVideoUrl)) {
            stableCount += 1;
          }

          const tryResolveVideoReady = async (bUrl, fUrl, rText, convUrl, allowEndFallback = false) => {
            const resolvedConvUrl = convUrl || currentConversationUrl || tab.url || MUSE_NEW_THREAD_URL;
            if (fUrl) {
              recordMusesVideoSuccess();
              return {
                ok: true,
                accountId: acctId,
                accountLabel: m.label,
                tabId: tab.id,
                conversationUrl: resolvedConvUrl,
                blobUrl: bUrl,
                filesUrl: fUrl,
                videoUrl: fUrl,
                duration,
                aspect,
                replyText: rText
              };
            }
            if (!needRemoteFileUrl && bUrl) {
              const localFilesGraceMs = maxWallMs > 30000 ? 12000 : Math.min(1500, Math.floor(maxWallMs * 0.25));
              const graceElapsed = allowEndFallback
                || (blobReadyAt > 0 && ((Date.now() - blobReadyAt >= localFilesGraceMs) || (Date.now() - startAt + 1200 >= maxWallMs)));
              if (!graceElapsed) return null;
              const salvaged = await salvageMusesBlobVideoInTab(tab.id, bUrl);
              if (salvaged && salvaged.ok && salvaged.base64Data) {
                recordMusesVideoSuccess();
                return {
                  ok: true,
                  accountId: acctId,
                  accountLabel: m.label,
                  tabId: tab.id,
                  conversationUrl: resolvedConvUrl,
                  blobUrl: bUrl,
                  filesUrl: '',
                  videoUrl: '',
                  base64Data: salvaged.base64Data,
                  mimeType: salvaged.mimeType || 'video/mp4',
                  bytes: salvaged.bytes,
                  salvagedFromBlob: true,
                  blobFallback: true,
                  duration,
                  aspect,
                  replyText: rText
                };
              }
              if (salvaged && salvaged.error && salvaged.error !== 'salvage_unavailable') {
                log('warn', `Muses 拒绝非成片或过小 blob 视频 [${m.label}]: ${salvaged.error}`, {
                  accountId: acctId,
                  tabId: tab.id
                });
                rejectedBlobUrls.add(bUrl);
                if (lastBlobUrl === bUrl) {
                  lastBlobUrl = '';
                  blobReadyAt = 0;
                }
                return null;
              }
              if (readyVideo && readyVideo.inWrapper === false && readyVideo.width === 480 && readyVideo.height === 480) {
                rejectedBlobUrls.add(bUrl);
                if (lastBlobUrl === bUrl) {
                  lastBlobUrl = '';
                  blobReadyAt = 0;
                }
                return null;
              }
              recordMusesVideoSuccess();
              return {
                ok: true,
                accountId: acctId,
                accountLabel: m.label,
                tabId: tab.id,
                conversationUrl: resolvedConvUrl,
                blobUrl: bUrl,
                filesUrl: '',
                videoUrl: bUrl,
                blobFallback: true,
                duration,
                aspect,
                replyText: rText
              };
            }
            return null;
          };

          // Fast-path return when filesVideoUrl is present, or when local mode waited out its 12s /files/ grace and verified blob salvage.
          const fastDone = await tryResolveVideoReady(blobVideoUrl, filesVideoUrl, replyText, st.url || currentConversationUrl, false);
          if (fastDone) return fastDone;

          const quietMs = Date.now() - lastChangeAt;
          const settled = !generating && !sideChatActive && !hasActiveToolCard && !videoLoading && !hasPendingApproval && (quietMs >= 250 || stableCount >= 2);

          if (settled) {
            const normReply = normZh(replyText);
            // 1a. Weekly quota exhausted -> honest 3-tier recovery (server_exact / rolling_7d_local / daily_probe_24h)
            if (!blobVideoUrl && !filesVideoUrl && normReply && MUSES_WEEKLY_QUOTA_RE.test(normReply)) {
              throwWeeklyQuotaExhausted(replyText);
            }

            // 1a-2. Video model overloaded / service busy / auto-scheduled retry -> fast fail (1x failover in muses-tasks)
            if (!blobVideoUrl && !filesVideoUrl && normReply && isGenuineMuseOverload(replyText)) {
              m.status = 'cooldown';
              m.cooldownUntil = Date.now() + 3 * 60000;
              m.videoQuota = { status: 'cooldown', cooldownUntil: m.cooldownUntil, quotaReason: 'service_overloaded', quotaResetAt: null };
              m.lastError = 'Muses 视频模型过载/服务繁忙：' + replyText.slice(0, 120);
              throw Object.assign(Error(m.lastError), {
                code: 'service_overloaded',
                retryable: true,
                accountId: acctId,
                cooldownUntil: m.cooldownUntil,
                replyText
              });
            }

            // 1b. Short-term rate limit in assistant reply -> 60 min cooldown
            if (!blobVideoUrl && !filesVideoUrl && normReply && isGenuineMuseRateLimit(replyText)) {
              m.status = 'cooldown';
              m.cooldownUntil = Date.now() + MUSES_COOLDOWN_MS;
              m.quotaReason = 'rate_limited';
              m.quotaResetAt = null;
              m.quotaRecoverEstimatedAt = null;
              m.quotaResetConfidence = '';
              m.videoQuota = { status: 'cooldown', cooldownUntil: m.cooldownUntil, quotaReason: 'rate_limited', quotaResetAt: null };
              m.lastError = 'Muses 账号额度/频率已达上限，冷却 60 分钟';
              throw Object.assign(Error(m.lastError), {
                code: 'rate_limited',
                retryable: true,
                accountId: acctId,
                cooldownUntil: m.cooldownUntil,
                quotaReason: m.quotaReason
              });
            }

            // 2. Policy / content refusal -> fast fail (retryable: false)
            if (!blobVideoUrl && !filesVideoUrl && normReply && (MUSES_HARD_SAFETY_BLOCK_RE.test(normReply) || (!MUSES_GENERATING_HINT_RE.test(normReply) && MUSES_POLICY_REFUSAL_RE.test(normReply)))) {
              throw Object.assign(Error('Muses 内容安全策略拒绝生成：' + replyText.slice(0, 160)), {
                code: 'policy_refusal',
                retryable: false,
                accountId: acctId,
                replyText
              });
            }

            // 3. Video ready and meets delivery requirement
            const settledDone = await tryResolveVideoReady(blobVideoUrl, filesVideoUrl, replyText, st.url || currentConversationUrl, false);
            if (settledDone) return settledDone;

            // 4. blob: ready without /files/ URL when remote delivery is required -> 1 follow-up
            if (needRemoteFileUrl && blobVideoUrl && !filesVideoUrl) {
              const settleTargetMs = maxWallMs > 30000 ? 6000 : 1000;
              const followWaitReady = quietMs >= settleTargetMs || (!followUpSent && maxWallMs <= 30000 && stableCount >= 3) || (Date.now() - startAt + 1200 >= maxWallMs);
              if (followWaitReady) {
                if (!followUpSent) {
                  followUpSent = true;
                  followUpSentAt = Date.now();
                  const followPrompt = '请立即调用 remote-storage upload-file 将刚才生成的视频上传到远程存储并创建公开链接，直接回复公开下载链接。';
                  sentPrompts.add(followPrompt.trim());
                  baseSnap = await readBaseline();
                  promptSnippet = followPrompt.slice(0, 48);
                  promptTail = followPrompt.slice(-48);
                  sentPromptTail = followPrompt.slice(-300);
        await execTabScriptWithTimeout(tab.id, { code: `(${pageDismissMusesPromo.toString()})()`, frameId: 0 }, 8000).catch(() => null);
                  const [fRes] = await execTabScriptWithTimeout(tab.id, {
                    code: `(${pageSubmitPromptAndImages.toString()})(${JSON.stringify({ prompt: followPrompt, images: [] })})`,
                    frameId: 0
                  }, 75000).catch(() => [{ ok: false }]);
                  if (!fRes || !fRes.ok) {
                    return await salvageBlobOrThrowMissingFilesUrl(blobVideoUrl, st.url, replyText, 'Muses 追问上传链接失败');
                  }
                  sawAssist = false;
                  lastReplyText = '';
                  lastChangeAt = Date.now();
                  lastAliveAt = Date.now();
                  stableCount = 0;
                  continue;
                }
                const postFollowMinMs = maxWallMs > 30000 ? 15000 : 800;
                if (Date.now() - followUpSentAt >= postFollowMinMs || (Date.now() - startAt + 1200 >= maxWallMs)) {
                  return await salvageBlobOrThrowMissingFilesUrl(
                    blobVideoUrl,
                    st.url,
                    replyText,
                    'Muses 视频已生成但未获取到 remote-storage 公开链接 (https://muse.ai/files/...)'
                  );
                }
              }
            }

            // 5. Text-only response (not generating hint, no video yet) -> 1 nudge on question/clarification
            const tooEarlyTinyReply = (Date.now() - startAt < 20000) && replyText.trim().length < 12;
            if (sawAssist && replyText && !blobVideoUrl && !filesVideoUrl && !tooEarlyTinyReply) {
              const isGenHint = Boolean(mx?.hasMuseVideoCard || MUSES_GENERATING_HINT_RE.test(normReply));
              const genGraceMs = Math.min(8 * 60 * 1000, Math.max(4000, Math.floor(maxWallMs * 0.8)));
              if (isGenHint && (Date.now() - lastChangeAt < genGraceMs)) {
                // Keep waiting for background Muse Video 2 sub-agent to mount video attachment (15s~30s videos take ~2-5 min)
              } else if (!nudged) {
                nudged = true;
                const nudgePrompt = needRemoteFileUrl
                  ? `请不要提问或确认，立即按原始描述直接生成 ${duration} 秒、${aspect} 比例的视频，完成后立即调用 remote-storage upload-file 返回公开下载链接。`
                  : `请不要提问或确认，立即按原始描述直接生成 ${duration} 秒、${aspect} 比例的视频。`;
                sentPrompts.add(nudgePrompt.trim());
                baseSnap = await readBaseline();
                promptSnippet = nudgePrompt.slice(0, 48);
                promptTail = nudgePrompt.slice(-48);
                sentPromptTail = nudgePrompt.slice(-300);
        await execTabScriptWithTimeout(tab.id, { code: `(${pageDismissMusesPromo.toString()})()`, frameId: 0 }, 8000).catch(() => null);
                const [nRes] = await execTabScriptWithTimeout(tab.id, {
                  code: `(${pageSubmitPromptAndImages.toString()})(${JSON.stringify({ prompt: nudgePrompt, images: [] })})`,
                  frameId: 0
                }, 75000).catch(() => [{ ok: false }]);
                if (!nRes || !nRes.ok) {
                  throw Object.assign(Error('Muses 催促直出视频失败'), {
                    code: 'no_video_generated',
                    retryable: true,
                    accountId: acctId
                  });
                }
                sawAssist = false;
                lastReplyText = '';
                lastChangeAt = Date.now();
                lastAliveAt = Date.now();
                stableCount = 0;
                continue;
              } else {
                throw Object.assign(Error('Muses 对话未生成视频：' + replyText.slice(0, 160)), {
                  code: 'no_video_generated',
                  retryable: true,
                  accountId: acctId,
                  replyText
                });
              }
            }
          }

          // Anti-stall guard: when blobVideoUrl is already ready but hasActiveToolCard/sideChatActive keeps settled=false
          if (!settled && needRemoteFileUrl && blobVideoUrl && !filesVideoUrl && blobReadyAt > 0) {
            if (!followUpSent && (Date.now() - blobReadyAt >= 25000)) {
              followUpSent = true;
              followUpSentAt = Date.now();
              const followPrompt = '请立即调用 remote-storage upload-file 将刚才生成的视频上传到远程存储并创建公开链接，直接回复公开下载链接。';
              sentPrompts.add(followPrompt.trim());
              baseSnap = await readBaseline();
              promptSnippet = followPrompt.slice(0, 48);
              promptTail = followPrompt.slice(-48);
              sentPromptTail = followPrompt.slice(-300);
        await execTabScriptWithTimeout(tab.id, { code: `(${pageDismissMusesPromo.toString()})()`, frameId: 0 }, 8000).catch(() => null);
              const [fRes] = await execTabScriptWithTimeout(tab.id, {
                code: `(${pageSubmitPromptAndImages.toString()})(${JSON.stringify({ prompt: followPrompt, images: [] })})`,
                frameId: 0
              }, 75000).catch(() => [{ ok: false }]);
              if (!fRes || !fRes.ok) {
                return await salvageBlobOrThrowMissingFilesUrl(blobVideoUrl, st.url, replyText, 'Muses 追问上传链接失败');
              }
              sawAssist = false;
              lastReplyText = '';
              lastChangeAt = Date.now();
              lastAliveAt = Date.now();
              stableCount = 0;
              continue;
            }
            if (followUpSent && followUpSentAt > 0 && (Date.now() - followUpSentAt >= 25000 || Date.now() - blobReadyAt >= 50000)) {
              return await salvageBlobOrThrowMissingFilesUrl(
                blobVideoUrl,
                st.url,
                replyText,
                'Muses 视频已生成但未获取到 remote-storage 公开链接 (https://muse.ai/files/...)'
              );
            }
          }

          if ((!generating || (Date.now() - lastChangeAt >= 300000)) && (Date.now() - lastAliveAt > idleTimeoutMs)) {
            break;
          }
        }

        if (lastFilesUrl) {
          recordMusesVideoSuccess();
          return {
            ok: true,
            accountId: acctId,
            accountLabel: m.label,
            tabId: tab.id,
            conversationUrl: currentConversationUrl || tab.url || MUSE_NEW_THREAD_URL,
            blobUrl: lastBlobUrl,
            filesUrl: lastFilesUrl,
            videoUrl: lastFilesUrl,
            duration,
            aspect,
            replyText: lastReplyText
          };
        }
        if (!needRemoteFileUrl && lastBlobUrl && !lastFilesUrl) {
          const salvagedEnd = await salvageMusesBlobVideoInTab(tab.id, lastBlobUrl);
          if (salvagedEnd && salvagedEnd.ok && salvagedEnd.base64Data) {
            recordMusesVideoSuccess();
            return {
              ok: true,
              accountId: acctId,
              accountLabel: m.label,
              tabId: tab.id,
              conversationUrl: currentConversationUrl || tab.url || MUSE_NEW_THREAD_URL,
              blobUrl: lastBlobUrl,
              filesUrl: '',
              videoUrl: '',
              base64Data: salvagedEnd.base64Data,
              mimeType: salvagedEnd.mimeType || 'video/mp4',
              bytes: salvagedEnd.bytes,
              salvagedFromBlob: true,
              blobFallback: true,
              duration,
              aspect,
              replyText: lastReplyText
            };
          }
          if (!salvagedEnd?.error || salvagedEnd.error === 'salvage_unavailable') {
            recordMusesVideoSuccess();
            return {
              ok: true,
              accountId: acctId,
              accountLabel: m.label,
              tabId: tab.id,
              conversationUrl: currentConversationUrl || tab.url || MUSE_NEW_THREAD_URL,
              blobUrl: lastBlobUrl,
              filesUrl: '',
              videoUrl: lastBlobUrl,
              blobFallback: true,
              duration,
              aspect,
              replyText: lastReplyText
            };
          }
        }
        if (needRemoteFileUrl && lastBlobUrl && !lastFilesUrl) {
          return await salvageBlobOrThrowMissingFilesUrl(
            lastBlobUrl,
            currentConversationUrl || tab.url,
            lastReplyText,
            'Muses 视频已生成但等待 remote-storage 链接超时'
          );
        }
        log('warn', `Muses 视频生成超时快照 [${m.label}]: ${JSON.stringify(lastDiagSnap || { elapsedSec: Math.round((Date.now() - startAt) / 1000), sawAssist, blobLen: lastBlobUrl.length, replyTail: lastReplyText.slice(-120) })}`, {
          accountId: acctId,
          tabId: tab.id
        });
        throw Object.assign(Error('Muses 视频生成超时'), {
          code: 'video_timeout',
          retryable: true,
          accountId: acctId
        });
        } finally {
          if (wrOnBeforeReq && api?.webRequest?.onBeforeRequest?.removeListener) {
            try { api.webRequest.onBeforeRequest.removeListener(wrOnBeforeReq); } catch (_) {}
          }
          if (wrOnCompleted && api?.webRequest?.onCompleted?.removeListener) {
            try { api.webRequest.onCompleted.removeListener(wrOnCompleted); } catch (_) {}
          }
        }
        });
      } finally {
        musesBusyLocks.delete(acctId);
        if (internalLeaseHb) clearInterval(internalLeaseHb);
        if (internalLease && sched && typeof sched.release === 'function') {
          sched.release(internalLease.leaseId);
        }
        if (m.status === 'busy') {
          if (m.everLoggedIn || Number(m.lastOkAt || 0) > 0 || prevNonBusyStatus === 'ready') {
            m.status = 'ready';
          } else {
            m.status = prevNonBusyStatus || 'unknown';
          }
        }
        await persistMusesMeta();
        emitAccountIdle(acctId);
        void prewarmIdleMusesAccount(acctId, payload.enabledMap || null);
      }
    }

    return {
      salvageMusesBlobVideoInTab,
      runMusesVideoJob,
      isValidMuseFilesUrl,
      extractFirstMuseFilesUrl
    };
  }

  root.BAMMuseVideoWeb = {
    createMuseVideoWeb,
    normalizeMusesDuration,
    normalizeMusesAspect,
    isValidMuseFilesUrl,
    extractFirstMuseFilesUrl,
    buildMusesVideoPrompt,
    MUSE_FILES_URL_RE,
    MUSE_CDN_VIDEO_HOST_RE,
    MUSE_MP4_HTTPS_RE,
    MUSE_SIGNED_QUERY_RE,
    MUSE_GENERATED_MEDIA_PATH_RE,
    MUSE_STATIC_ASSET_RE,
    MUSE_STATIC_UI_PATH_RE,
    MUSE_MASCOT_FILE_RE,
    MUSE_USER_UPLOAD_PATH_RE
  };
})(typeof globalThis === 'object' ? globalThis : this);
