/* Muse (https://muse.ai/) Muses 文生图与参考图编辑引擎 */
(root => {
  'use strict';

  function normalizeMusesImageAspect(raw, fallback = '9:16') {
    const s = String(raw ?? '').trim().replace(/：/g, ':');
    if (!s) return fallback;
    const low = s.toLowerCase();
    if (s === '16:9' || s === '横屏' || s === '横版' || low === 'landscape' || low === 'horizontal') return '16:9';
    if (s === '9:16' || s === '竖屏' || s === '竖版' || low === 'portrait' || low === 'vertical') return '9:16';
    if (s === '1:1' || s === '方图' || s === '方形' || low === 'square') return '1:1';
    if (s === '3:4' || s === '4:3' || s === '2:3' || s === '3:2' || s === '4:5' || s === '5:4') return s;
    return fallback;
  }

  function buildMusesTextToImagePrompt(prompt, { aspect = '9:16', needRemoteFileUrl = true } = {}) {
    const base = String(prompt || '').trim();
    const normAspect = normalizeMusesImageAspect(aspect, '9:16');
    const lines = [
      base,
      '',
      `[生图参数] 画面比例 ${normAspect}，高清晰度成图。请直接使用生图工具立即生成图片，不要反问、不要要求确认、不要只输出文字方案。如遇服务繁忙或额度受限请直接说明失败，不要创建定时任务。`
    ];
    if (needRemoteFileUrl !== false) {
      lines.push('[交付要求] 图片生成完成后，请立即调用 remote-storage upload-file 上传该图片文件（PNG/JPG/WebP）并创建公开链接，请用反引号包裹公开下载链接直接发给我。');
    }
    return lines.join('\n');
  }

  function buildMusesImageEditPrompt(prompt, { aspect = '9:16', imagesCount = 1, needRemoteFileUrl = true } = {}) {
    const base = String(prompt || '').trim();
    const normAspect = normalizeMusesImageAspect(aspect, '9:16');
    const cnt = Math.max(1, Number(imagesCount) || 1);
    const lines = [
      base,
      '',
      `[图片编辑参数] 已附加 ${cnt} 张参考图，目标画面比例 ${normAspect}，高清晰度成图。请严格基于所附参考图立即进行图片编辑/合成并直接出图，保持主体一致性，不要反问或要求确认。如遇服务繁忙或额度受限请直接说明失败，不要创建定时任务。`
    ];
    if (needRemoteFileUrl !== false) {
      lines.push('[交付要求] 图片编辑完成后，请立即调用 remote-storage upload-file 上传最终成图文件（PNG/JPG/WebP）并创建公开链接，请用反引号包裹公开下载链接直接发给我。');
    }
    return lines.join('\n');
  }

  function detectImageMagicBytes(u8) {
    if (!u8 || u8.length < 12) return '';
    if (u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4E && u8[3] === 0x47
      && u8[4] === 0x0D && u8[5] === 0x0A && u8[6] === 0x1A && u8[7] === 0x0A) {
      return 'image/png';
    }
    if (u8[0] === 0xFF && u8[1] === 0xD8 && u8[2] === 0xFF) {
      return 'image/jpeg';
    }
    if (u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46
      && u8[8] === 0x57 && u8[9] === 0x45 && u8[10] === 0x42 && u8[11] === 0x50) {
      return 'image/webp';
    }
    if (u8[0] === 0x47 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x38
      && (u8[4] === 0x37 || u8[4] === 0x39) && u8[5] === 0x61) {
      return 'image/gif';
    }
    return '';
  }

  function decodeBase64ToUint8(b64) {
    const clean = String(b64 || '').replace(/\s+/g, '');
    if (!clean) return new Uint8Array(0);
    if (typeof atob === 'function') {
      const bin = atob(clean);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    if (typeof Buffer !== 'undefined') {
      return new Uint8Array(Buffer.from(clean, 'base64'));
    }
    return new Uint8Array(0);
  }

  function encodeUint8ToBase64(u8) {
    const bytes = u8 instanceof Uint8Array ? u8 : new Uint8Array(u8 || []);
    if (typeof btoa !== 'function') {
      return typeof Buffer !== 'undefined' ? Buffer.from(bytes).toString('base64') : '';
    }
    const CHUNK = 0x8000;
    const parts = [];
    for (let i = 0; i < bytes.length; i += CHUNK) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK)));
    }
    return btoa(parts.join(''));
  }

  function createMuseImageWeb(sharedCtx = {}) {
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
      MUSES_COOLDOWN_MS,
      MUSES_HARD_SAFETY_BLOCK_RE,
      MUSES_IMAGE_GENERATING_HINT_RE,
      MUSES_IMAGE_MIN_BYTES,
      MUSES_IMAGE_QUOTA_RE,
      MUSES_POLICY_REFUSAL_RE
    } = sharedCtx;
    const isValidMuseFilesUrl = sharedCtx.isValidMuseFilesUrl || root.BAMMuseVideoWeb?.isValidMuseFilesUrl;
    const extractFirstMuseFilesUrl = sharedCtx.extractFirstMuseFilesUrl || root.BAMMuseVideoWeb?.extractFirstMuseFilesUrl;
    const {
      pageDismissMusesPromo,
      pageInspectMusesImageExtra,
      pageSnapshotAndStream,
      pageSubmitPromptAndImages
    } = pageInject || root.BAMMusePageInject || {};

    async function fetchAndValidateMusesImage(candidateUrl, tabId) {
      const url = String(candidateUrl || '').trim();
      if (!url) return { ok: false, error: '图片地址为空' };

      if (/^data:image\//i.test(url)) {
        const commaIdx = url.indexOf(',');
        if (commaIdx < 0) return { ok: false, error: '无效的 data URL' };
        const b64 = url.slice(commaIdx + 1);
        const u8 = decodeBase64ToUint8(b64);
        const mimeType = detectImageMagicBytes(u8);
        if (!mimeType) return { ok: false, error: '图片 Magic Bytes 校验失败' };
        if (u8.length < MUSES_IMAGE_MIN_BYTES) return { ok: false, error: `图片体积过小 (${u8.length} bytes < 10KB)` };
        return { ok: true, imageUrl: url, mimeType, bytes: u8.length, base64Data: b64 };
      }

      if (/^https?:\/\//i.test(url)) {
        try {
          const resp = await fetch(url, { credentials: 'omit' });
          if (resp && resp.ok) {
            const u8 = new Uint8Array(await resp.arrayBuffer());
            const mimeType = detectImageMagicBytes(u8);
            if (mimeType && u8.length >= MUSES_IMAGE_MIN_BYTES) {
              return {
                ok: true,
                imageUrl: url,
                mimeType,
                bytes: u8.length,
                base64Data: encodeUint8ToBase64(u8)
              };
            }
            if (!mimeType) return { ok: false, error: '图片 Magic Bytes 校验失败（非 PNG/JPG/WebP/GIF）' };
            return { ok: false, error: `图片体积过小 (${u8.length} bytes < 10KB)` };
          }
        } catch (_) {}
      }

      if (tabId != null && api?.tabs?.executeScript) {
        const [inPage] = await execTabScriptWithTimeout(tabId, {
          code: `(async (targetUrl) => {
            try {
              const r = await fetch(targetUrl, { credentials: 'include' });
              if (!r.ok) return { ok: false, error: 'HTTP ' + r.status };
              const buf = await r.arrayBuffer();
              const u8 = new Uint8Array(buf);
              let bin = '';
              const CHUNK = 0x8000;
              for (let i = 0; i < u8.length; i += CHUNK) {
                bin += String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK));
              }
              return { ok: true, base64Data: btoa(bin), bytes: u8.length };
            } catch (e) {
              return { ok: false, error: String(e && e.message || e) };
            }
          })(${JSON.stringify(url)})`,
          frameId: 0
        }, 30000).catch(() => [null]);
        if (inPage && inPage.ok && inPage.base64Data) {
          const u8 = decodeBase64ToUint8(inPage.base64Data);
          const mimeType = detectImageMagicBytes(u8);
          if (!mimeType) return { ok: false, error: '页内图片 Magic Bytes 校验失败' };
          if (u8.length < MUSES_IMAGE_MIN_BYTES) return { ok: false, error: `页内图片体积过小 (${u8.length} bytes < 10KB)` };
          return {
            ok: true,
            imageUrl: url,
            mimeType,
            bytes: u8.length,
            base64Data: inPage.base64Data
          };
        }
        return { ok: false, error: inPage?.error || '页内拉取图片失败' };
      }

      return { ok: false, error: '无法下载并校验图片' };
    }

    async function runMusesImageJob(payload = {}) {
      await loadMusesMetaOnce();
      const rawPrompt = String(payload.prompt || '').trim();
      if (!rawPrompt) {
        throw Object.assign(Error('Muses 生图提示词不能为空'), { code: 'invalid_prompt', retryable: false });
      }
      const rawImages = Array.isArray(payload.images) ? payload.images.filter(Boolean) : [];
      if (rawImages.length > 8) {
        throw Object.assign(Error(`Muses 生图最多支持 8 张参考图（当前 ${rawImages.length} 张）`), { code: 'too_many_images', retryable: false });
      }
      const mode = rawImages.length >= 1 ? 'image_edit' : 'text_to_image';
      const aspect = normalizeMusesImageAspect(payload.aspect ?? payload.ratio, '9:16');
      const deliveryMode = String(payload.deliveryMode || 'local').trim().toLowerCase() || 'local';
      const needRemoteFileUrl = payload.needRemoteFileUrl !== undefined ? Boolean(payload.needRemoteFileUrl) : true;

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
        const nowTs = Date.now();
        if (targetAcct.status === 'auth_required') {
          throw Object.assign(Error(`Muses 账号 ${targetAcct.label} 未登录`), { code: 'auth_required', retryable: true, accountId: targetAcct.id });
        }
        if (targetAcct.status === 'captcha_required') {
          throw Object.assign(Error(`Muses 账号 ${targetAcct.label} 触发人机验证`), { code: 'captcha_required', retryable: true, accountId: targetAcct.id });
        }
        const iq = targetAcct.imageQuota || getMusesMeta(targetAcct.id).imageQuota;
        if (iq && iq.status === 'cooldown' && Number(iq.cooldownUntil || 0) > nowTs) {
          throw Object.assign(Error(`Muses 账号 ${targetAcct.label} 生图额度冷却中`), {
            code: 'rate_limited',
            quotaBucket: 'image',
            retryable: true,
            accountId: targetAcct.id,
            cooldownUntil: iq.cooldownUntil,
            quotaReason: iq.quotaReason || 'image_rate_limited',
            quotaResetAt: iq.quotaResetAt ?? null
          });
        }
      } else {
        if (!accounts.length) {
          throw Object.assign(Error('「火狐多账户管理」中未找到已关联 Muses 的账号容器'), { code: 'no_available_account', retryable: true });
        }
        targetAcct = await pickNextMusesAccount(accounts, {
          exclude: payload.exclude,
          enabledMap: payload.enabledMap || null,
          quotaBucket: 'image'
        });
        if (!targetAcct) {
          throw Object.assign(Error('Muses 账号池中暂无可用生图账号'), { code: 'no_available_account', retryable: true });
        }
      }

      const acctId = targetAcct.id;
      let internalLease = null;
      let internalLeaseHb = null;
      const sched = root.BAMGlobalScheduler;
      if (!hasCallerLease && sched && typeof sched.tryAcquire === 'function') {
        const acq = sched.tryAcquire({
          platformId: 'muses_image',
          containerId: acctId,
          emailKey: resolveMusesEmailKey(acctId, targetAcct.email || ''),
          taskId: payload.taskId || `muses_img_direct_${Date.now()}`,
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
      await persistMusesMeta();
      void prewarmIdleMusesAccount(acctId, payload.enabledMap || null);

      const markImageQuotaCooldown = (reason, replyTxt = '', fallbackMs = MUSES_COOLDOWN_MS) => {
        const nowTs = Date.now();
        const serverReset = parseServerQuotaResetAt(replyTxt, nowTs);
        const cdUntil = serverReset || (nowTs + fallbackMs);
        m.imageQuota = {
          status: 'cooldown',
          cooldownUntil: cdUntil,
          quotaReason: reason || 'image_rate_limited',
          quotaResetAt: serverReset || null
        };
        return { ...m.imageQuota };
      };

      const recordImageSuccess = () => {
        const nowTs = Date.now();
        m.everLoggedIn = true;
        m.lastOkAt = nowTs;
        m.imageQuota = makeQuotaBucket(null, nowTs);
      };

      const checkCancelled = () => {
        if (payload.signal?.aborted) return true;
        if (typeof payload.isCancelled === 'function' && payload.isCancelled()) return true;
        return false;
      };
      const notifyProgress = info => {
        if (typeof payload.onProgress === 'function') {
          try { payload.onProgress({ accountId: acctId, accountLabel: m.label, ...info }); } catch (_) {}
        }
      };

      let activeTabId = null;
      try {
        if (checkCancelled()) {
          throw Object.assign(Error('任务已取消'), { code: 'cancelled', retryable: false, accountId: acctId });
        }
        notifyProgress({ stage: 'preparing' });
        const tab = await prepareFreshMusesThread(acctId, m.label, { quotaBucket: 'image', roleLabel: 'Muses 生图' });
        activeTabId = tab.id;
        return await withMuseTabActiveGuard(tab.id, async () => {
        await execTabScriptWithTimeout(tab.id, { code: `(${pageDismissMusesPromo.toString()})()`, frameId: 0 }, 8000).catch(() => null);
        notifyProgress({ stage: 'submitting', tabId: tab.id });

        const finalPrompt = mode === 'image_edit'
          ? buildMusesImageEditPrompt(rawPrompt, { aspect, imagesCount: rawImages.length, needRemoteFileUrl })
          : buildMusesTextToImagePrompt(rawPrompt, { aspect, needRemoteFileUrl });

        const readBaseline = async () => {
          const [snap] = await execTabScriptWithTimeout(tab.id, {
            code: `(${pageSnapshotAndStream.toString()})(${JSON.stringify({ mode: 'baseline' })})`,
            frameId: 0
          }, 15000).catch(() => [null]);
          return snap || {};
        };

        const computeImageByteFingerprint = u8 => {
          if (!u8 || !u8.length) return '';
          const len = u8.length;
          const toHex = slice => {
            let h = '';
            for (let i = 0; i < slice.length; i++) h += slice[i].toString(16).padStart(2, '0');
            return h;
          };
          const head = u8.subarray(0, Math.min(32, len));
          const midStart = Math.max(0, Math.floor((len - 32) / 2));
          const mid = u8.subarray(midStart, Math.min(len, midStart + 32));
          const tail = u8.subarray(Math.max(0, len - 32), len);
          return `${len}:${toHex(head)}:${toHex(mid)}:${toHex(tail)}`;
        };

        const inputRefFingerprints = new Set();
        for (const im of rawImages) {
          try {
            let u8 = null;
            if (im && (im.bytes instanceof Uint8Array || Array.isArray(im.bytes))) {
              u8 = im.bytes instanceof Uint8Array ? im.bytes : new Uint8Array(im.bytes);
            } else {
              const rawStr = typeof im === 'string'
                ? im
                : String(im?.dataUrl || im?.base64Data || im?.base64 || '');
              const commaIdx = rawStr.indexOf(',');
              const b64 = commaIdx >= 0 ? rawStr.slice(commaIdx + 1) : rawStr;
              if (b64) u8 = decodeBase64ToUint8(b64);
            }
            const fp = computeImageByteFingerprint(u8);
            if (fp) inputRefFingerprints.add(fp);
          } catch (_) {}
        }

        let baseSnap = await readBaseline();
        const [baseExtra] = await execTabScriptWithTimeout(tab.id, {
          code: `(${pageInspectMusesImageExtra.toString()})({})`,
          frameId: 0
        }, 12000).catch(() => [null]);
        const baselineImageUrls = new Set([
          ...((Array.isArray(baseExtra?.filesUrls) ? baseExtra.filesUrls : []).filter(Boolean)),
          ...((Array.isArray(baseExtra?.assistantImages) ? baseExtra.assistantImages : []).map(im => im?.src).filter(Boolean)),
          ...((Array.isArray(baseExtra?.userImageUrls) ? baseExtra.userImageUrls : []).filter(Boolean))
        ]);
        let baselinePerfNow = Number(baseExtra?.perfNow || 0);
        const linesNonEmpty = finalPrompt.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        const firstLine = linesNonEmpty[0] || finalPrompt;
        const lastLine = linesNonEmpty[linesNonEmpty.length - 1] || firstLine;
        let promptSnippet = firstLine.slice(0, 48);
        let promptTail = lastLine.slice(0, 48);
        let sentPromptTail = finalPrompt.slice(-300);

        const totalImgChars = rawImages.reduce((sum, im) => {
          const du = typeof im === 'string' ? im : String(im?.dataUrl || '');
          return sum + du.length;
        }, 0);
        const useStashedImages = rawImages.length > 0 && totalImgChars > 1000000;
        const submitTimeoutMs = Math.max(75000, 45000 + rawImages.length * 15000);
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
        }

        const [submitRes] = submitTimedOut
          ? [{ ok: false, error: `executeScript timeout (${submitTimeoutMs}ms)` }]
          : await execTabScriptWithTimeout(tab.id, {
            code: `(${pageSubmitPromptAndImages.toString()})(${JSON.stringify({
              prompt: finalPrompt,
              images: useStashedImages ? [] : rawImages,
              audios: [],
              useStashedImages,
              requireImages: rawImages.length > 0
            })})`,
            frameId: 0
          }, submitTimeoutMs).catch(err => {
            if (err && (err.isExecTimeout || err.code === 'exec_script_timeout')) submitTimedOut = true;
            return [{ ok: false, error: String(err && err.message || err) }];
          });

        if (submitTimedOut) {
          if (api?.tabs?.reload) await api.tabs.reload(tab.id).catch(() => {});
          throw Object.assign(Error(`Muses 生图提交超时 (${Math.round(submitTimeoutMs / 1000)}s)`), {
            code: 'submit_timeout',
            retryable: true,
            accountId: acctId
          });
        }
        if (!submitRes || !submitRes.ok) {
          if (submitRes?.authRequired) {
            m.status = 'auth_required';
            m.lastError = submitRes.error || 'Muses 账号未登录';
            throw Object.assign(Error(m.lastError), { code: 'auth_required', retryable: true, accountId: acctId });
          }
          if (submitRes?.uiNotReady) {
            if (api?.tabs?.reload) {
              await api.tabs.reload(tab.id).catch(() => {});
            }
            throw Object.assign(Error(submitRes.error || '未找到 Muse 输入框（页面未就绪）'), {
              code: 'ui_not_ready',
              retryable: true,
              accountId: acctId
            });
          }
          throw Object.assign(Error(submitRes?.error || '发送 Muses 生图消息失败'), {
            code: submitRes?.attachFailed ? 'attach_failed' : 'submit_failed',
            retryable: true,
            accountId: acctId
          });
        }

        // Capture post-submit DOM image URLs & perfNow so uploaded reference blob: previews
        // rendered outside [data-message-author-role="user"] are excluded from generated candidates.
        const [postSubmitExtra] = await execTabScriptWithTimeout(tab.id, {
          code: `(${pageInspectMusesImageExtra.toString()})({})`,
          frameId: 0
        }, 12000).catch(() => [null]);
        if (postSubmitExtra) {
          for (const u of (Array.isArray(postSubmitExtra.filesUrls) ? postSubmitExtra.filesUrls : [])) {
            if (u) baselineImageUrls.add(u);
          }
          for (const im of (Array.isArray(postSubmitExtra.assistantImages) ? postSubmitExtra.assistantImages : [])) {
            if (im?.src) baselineImageUrls.add(im.src);
          }
          for (const uu of (Array.isArray(postSubmitExtra.userImageUrls) ? postSubmitExtra.userImageUrls : [])) {
            if (uu) baselineImageUrls.add(uu);
          }
          const postPerf = Number(postSubmitExtra.perfNow || 0);
          if (postPerf > baselinePerfNow) baselinePerfNow = postPerf;
        }

        log('info', `Muses 生图已提交 [${m.label}] (mode=${mode}, ${rawImages.length}图, ${aspect})`, { accountId: acctId, tabId: tab.id });
        notifyProgress({ stage: 'generating', tabId: tab.id });

        const maxWallMs = Math.min(12 * 60 * 1000, Math.max(2000, Number(payload.timeoutMs) || 6 * 60 * 1000));
        const idleTimeoutMs = Math.min(maxWallMs, Math.max(5000, Number(payload.idleTimeoutMs) || 3 * 60 * 1000));
        const startAt = Date.now();
        let lastChangeAt = Date.now();
        let lastAliveAt = Date.now();
        let lastApproveAt = 0;
        let stableCount = 0;
        let sawAssist = false;
        let firstAssistAt = 0;
        const parseAspectRatio = asp => {
          const m = String(asp || '').match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/);
          if (!m) return 0;
          const a = Number(m[1]), b = Number(m[2]);
          return (a > 0 && b > 0) ? (a / b) : 0;
        };
        const targetAspectRatio = parseAspectRatio(aspect);
        let lastReplyText = '';
        let lastFilesUrl = '';
        let lastImgSrc = '';
        let nudged = false;
        let followUpSent = false;
        let followUpSentAt = 0;
        const rejectedUrls = new Set();
        const sentPrompts = new Set([finalPrompt.trim()]);
        const isEchoedUserPrompt = txt => {
          const t = String(txt || '').replace(/\s+/g, ' ').trim();
          if (!t) return false;
          if (/^请不要反问或确认[，,]立即按原始要求直接生成/.test(t)) return true;
          if (/^请立即调用\s*remote-storage\s*upload-file\s*将刚才生成的图片上传/.test(t)) return true;
          for (const sp of sentPrompts) {
            const ns = String(sp || '').replace(/\s+/g, ' ').trim();
            if (!ns) continue;
            if (t === ns || (t.length >= 16 && ns.includes(t)) || (ns.length >= 16 && t.includes(ns))) return true;
          }
          return false;
        };

        const tryResolveCandidates = async (candidates, convUrl, replyTxt) => {
          for (const cand of candidates) {
            const u = String(cand || '').trim();
            if (!u || rejectedUrls.has(u) || baselineImageUrls.has(u)) continue;
            const check = await fetchAndValidateMusesImage(u, tab.id);
            if (check.ok) {
              if (inputRefFingerprints.size > 0 && check.base64Data) {
                try {
                  const candU8 = decodeBase64ToUint8(check.base64Data);
                  const candFp = computeImageByteFingerprint(candU8);
                  if (candFp && inputRefFingerprints.has(candFp)) {
                    log('warn', `Muses 生图候选校验被拒绝 [${m.label}] (rejected candidate matching uploaded ref image): ${u.slice(0, 140)}`, { accountId: acctId, tabId: tab.id });
                    rejectedUrls.add(u);
                    baselineImageUrls.add(u);
                    continue;
                  }
                } catch (_) {}
              }
              recordImageSuccess();
              return {
                ok: true,
                imageUrl: check.imageUrl,
                filesUrl: isValidMuseFilesUrl(check.imageUrl) ? check.imageUrl : '',
                mimeType: check.mimeType,
                bytes: check.bytes,
                base64Data: check.base64Data,
                mode,
                aspect,
                accountId: acctId,
                accountLabel: m.label,
                tabId: tab.id,
                conversationUrl: convUrl || tab.url || MUSE_NEW_THREAD_URL,
                replyText: replyTxt
              };
            }
            log('warn', `Muses 生图候选校验被拒绝 [${m.label}] (${check?.error || 'unknown_error'}): ${u.slice(0, 140)}`, { accountId: acctId, tabId: tab.id });
            rejectedUrls.add(u);
          }
          return null;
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
            throw Object.assign(Error(st?.tabErr || st?.error || '读取 Muses 生图页面状态失败'), {
              code: 'stream_read_error',
              retryable: true,
              accountId: acctId
            });
          }

          const [ix] = await execTabScriptWithTimeout(tab.id, {
            code: `(${pageInspectMusesImageExtra.toString()})(${JSON.stringify({ minPerfTime: baselinePerfNow })})`,
            frameId: 0
          }, 12000).catch(() => [null]);

          await execTabScriptWithTimeout(tab.id, {
            code: `(${pageDismissMusesPromo.toString()})()`,
            frameId: 0
          }, 8000).catch(() => [null]);

          if (st.captchaHit) {
            m.status = 'captcha_required';
            m.lastError = 'Muses 会话触发人机验证';
            throw Object.assign(Error(m.lastError), { code: 'captcha_required', retryable: true, accountId: acctId });
          }

          const rawReplyCandidate = String(st.replyText || '');
          const echoedPrompt = isEchoedUserPrompt(rawReplyCandidate);
          const rawReplyText = echoedPrompt ? '' : rawReplyCandidate;
          if (rawReplyText || (!echoedPrompt && (st.hasAssistRole || st.gainedAssistantTurn || st.siblingTurnFound))) {
            sawAssist = true;
            if (!firstAssistAt) firstAssistAt = Date.now();
          }
          const replyText = sawAssist ? rawReplyText : '';

          if (Array.isArray(ix?.userImageUrls)) {
            for (const uu of ix.userImageUrls) if (uu) baselineImageUrls.add(uu);
          }
          const domFilesList = (Array.isArray(ix?.filesUrls) ? ix.filesUrls : []).filter(u => u && !baselineImageUrls.has(u));
          const rawReplyFilesUrl = extractFirstMuseFilesUrl(replyText);
          const replyFilesUrl = (rawReplyFilesUrl && !baselineImageUrls.has(rawReplyFilesUrl)) ? rawReplyFilesUrl : '';
          const filesImageUrl = String([
            ...domFilesList,
            replyFilesUrl
          ].find(u => isValidMuseFilesUrl(u)) || '').trim();

          const assistImgs = (Array.isArray(ix?.assistantImages) ? ix.assistantImages : []).filter(im => im && im.src && !baselineImageUrls.has(im.src));
          const readyAssistImg = assistImgs.find(im => im && im.complete && im.src) || assistImgs[0] || null;
          const fallbackImgSrc = String(readyAssistImg?.src || '').trim();

          if (st.rateHit && !filesImageUrl && !fallbackImgSrc) {
            const iq = markImageQuotaCooldown('image_rate_limited', replyText, MUSES_COOLDOWN_MS);
            throw Object.assign(Error('Muses 生图请求频率/额度达上限，生图冷却 60 分钟'), {
              code: 'rate_limited',
              quotaBucket: 'image',
              retryable: true,
              accountId: acctId,
              cooldownUntil: iq.cooldownUntil,
              quotaReason: iq.quotaReason,
              quotaResetAt: iq.quotaResetAt
            });
          }

          const sideChatActive = Boolean(ix?.sideChatActive || st.sideChatActive);
          const hasPendingApproval = Boolean(ix?.hasPendingApproval || st.hasPendingApproval || st.hasPendingApprovalBtn);
          const hasActiveToolCard = Boolean(st.hasActiveToolCard);

          const approveCooldownMs = (hasPendingApproval || hasActiveToolCard || sideChatActive) ? 1500 : 3000;
          if ((!filesImageUrl || hasPendingApproval || hasActiveToolCard) && (Date.now() - lastApproveAt >= approveCooldownMs)) {
            lastApproveAt = Date.now();
            await ensureOverlayAndRunOnTab(tab.id, {
              autoApprove: true,
              roleMeta: { role: 'worker', alias: m.label || '', groupName: 'Muses', roleLabel: 'Muses 生图' }
            }).catch(() => {});
          }

          const generating = Boolean(
            st.hasStopBtn
            || st.busyEl
            || st.stillThinkingHint
            || hasActiveToolCard
            || hasPendingApproval
            || sideChatActive
            || checkAccountBusyInMcp(acctId)
          );

          if (generating) {
            if (Date.now() - lastChangeAt < 180000) lastAliveAt = Date.now();
            stableCount = 0;
          }

          if (replyText !== lastReplyText || filesImageUrl !== lastFilesUrl || fallbackImgSrc !== lastImgSrc) {
            lastReplyText = replyText;
            lastFilesUrl = filesImageUrl;
            lastImgSrc = fallbackImgSrc;
            lastChangeAt = Date.now();
            lastAliveAt = Date.now();
            stableCount = 0;
            notifyProgress({
              stage: filesImageUrl ? 'uploaded' : (fallbackImgSrc ? 'image_ready' : 'generating'),
              tabId: tab.id
            });
          } else if (!generating && (sawAssist || filesImageUrl || fallbackImgSrc)) {
            stableCount += 1;
          }

          // Fast path: remote-storage public image link is ready
          if (filesImageUrl && !rejectedUrls.has(filesImageUrl)) {
            const resolved = await tryResolveCandidates([filesImageUrl], st.url, replyText);
            if (resolved) return resolved;
          }

          const quietMs = Date.now() - lastChangeAt;
          const settled = !generating && !sideChatActive && !hasActiveToolCard && !hasPendingApproval && (quietMs >= 250 || stableCount >= 2);

          if (settled) {
            const normReply = normZh(replyText);
            if (!filesImageUrl && !fallbackImgSrc && normReply && isGenuineMuseRateLimit(replyText, MUSES_IMAGE_QUOTA_RE)) {
              const iq = markImageQuotaCooldown('image_quota_exhausted', replyText, MUSES_COOLDOWN_MS);
              throw Object.assign(Error('Muses 生图额度/频率已达上限：' + replyText.slice(0, 120)), {
                code: 'rate_limited',
                quotaBucket: 'image',
                retryable: true,
                accountId: acctId,
                cooldownUntil: iq.cooldownUntil,
                quotaReason: iq.quotaReason,
                quotaResetAt: iq.quotaResetAt
              });
            }

            if (!filesImageUrl && !fallbackImgSrc && normReply && isGenuineMuseOverload(replyText)) {
              const iq = markImageQuotaCooldown('service_overloaded', replyText, 3 * 60000);
              throw Object.assign(Error('Muses 生图服务过载/繁忙：' + replyText.slice(0, 120)), {
                code: 'service_overloaded',
                quotaBucket: 'image',
                retryable: true,
                accountId: acctId,
                cooldownUntil: iq.cooldownUntil,
                replyText
              });
            }

            if (!filesImageUrl && !fallbackImgSrc && normReply && (MUSES_HARD_SAFETY_BLOCK_RE.test(normReply) || (!MUSES_IMAGE_GENERATING_HINT_RE.test(normReply) && MUSES_POLICY_REFUSAL_RE.test(normReply)))) {
              throw Object.assign(Error('Muses 生图内容安全策略拒绝：' + replyText.slice(0, 160)), {
                code: 'policy_refusal',
                retryable: false,
                accountId: acctId,
                replyText
              });
            }

            // Try remote-storage link first, then in-page assistant <img> fallback
            const filteredAssistImgs = (mode === 'image_edit' && !filesImageUrl)
              ? assistImgs.filter(im => {
                if (!im?.src) return false;
                if (isValidMuseFilesUrl(im.src)) return true;
                const w = Number(im.width || 0);
                const h = Number(im.height || 0);
                if (targetAspectRatio > 0 && w > 0 && h > 0 && Math.max(w, h) < 900) {
                  const ratio = w / h;
                  const diff = Math.abs(ratio - targetAspectRatio) / targetAspectRatio;
                  if (diff > 0.25) return false;
                }
                return true;
              })
              : assistImgs;
            const i2iFallbackWaitMs = maxWallMs >= 30000 ? 12000 : 0;
            const i2iAssistGraceMs = maxWallMs >= 30000 ? 25000 : 0;
            const allowDomFallbackNow = !(
              mode === 'image_edit'
              && needRemoteFileUrl
              && !filesImageUrl
              && (quietMs < i2iFallbackWaitMs || (firstAssistAt > 0 && (Date.now() - firstAssistAt) < i2iAssistGraceMs))
            );
            const cands = [
              filesImageUrl,
              ...(allowDomFallbackNow ? filteredAssistImgs.map(im => im?.src) : [])
            ].filter(Boolean);
            if (cands.length) {
              if (deliveryMode === 'cloud' && !filesImageUrl && !followUpSent) {
                followUpSent = true;
                followUpSentAt = Date.now();
                const followPrompt = '请立即调用 remote-storage upload-file 将刚才生成的图片上传到远程存储并创建公开链接，直接用反引号包裹公开下载链接回复我。';
                sentPrompts.add(followPrompt.trim());
                baseSnap = await readBaseline();
                promptSnippet = followPrompt.slice(0, 48);
                promptTail = followPrompt.slice(-48);
                sentPromptTail = followPrompt.slice(-300);
                await execTabScriptWithTimeout(tab.id, {
                  code: `(${pageSubmitPromptAndImages.toString()})(${JSON.stringify({ prompt: followPrompt, images: [] })})`,
                  frameId: 0
                }, 45000).catch(() => [null]);
                sawAssist = false;
                lastReplyText = '';
                lastChangeAt = Date.now();
                lastAliveAt = Date.now();
                stableCount = 0;
                continue;
              }
              const resolved = await tryResolveCandidates(cands, st.url, replyText);
              if (resolved) return resolved;
            }

            // Text-only reply without image -> 1 nudge
            const tooEarlyTinyReply = (Date.now() - startAt < 15000) && replyText.trim().length < 12;
            if (sawAssist && replyText && !filesImageUrl && !fallbackImgSrc && !tooEarlyTinyReply) {
              const isGenHint = MUSES_IMAGE_GENERATING_HINT_RE.test(normReply);
              const genGraceMs = Math.min(3 * 60 * 1000, Math.max(4000, Math.floor(maxWallMs * 0.6)));
              if (isGenHint && (Date.now() - lastChangeAt < genGraceMs)) {
                // Keep waiting for background image tool
              } else if (!nudged) {
                nudged = true;
                const nudgePrompt = `请不要反问或确认，立即按原始要求直接生成 ${aspect} 比例的图片，完成后调用 remote-storage upload-file 返回公开下载链接。`;
                sentPrompts.add(nudgePrompt.trim());
                baseSnap = await readBaseline();
                promptSnippet = nudgePrompt.slice(0, 48);
                promptTail = nudgePrompt.slice(-48);
                sentPromptTail = nudgePrompt.slice(-300);
                await execTabScriptWithTimeout(tab.id, {
                  code: `(${pageSubmitPromptAndImages.toString()})(${JSON.stringify({ prompt: nudgePrompt, images: [] })})`,
                  frameId: 0
                }, 45000).catch(() => [null]);
                sawAssist = false;
                lastReplyText = '';
                lastChangeAt = Date.now();
                lastAliveAt = Date.now();
                stableCount = 0;
                continue;
              } else {
                throw Object.assign(Error('Muses 对话未生成图片：' + replyText.slice(0, 160)), {
                  code: 'no_image_generated',
                  retryable: true,
                  accountId: acctId,
                  replyText
                });
              }
            }
          }

          if (followUpSent && followUpSentAt > 0 && (Date.now() - followUpSentAt >= 45000) && lastImgSrc) {
            const resolved = await tryResolveCandidates([lastFilesUrl, lastImgSrc].filter(Boolean), st.url, replyText);
            if (resolved) return resolved;
          }

          if ((!generating || (Date.now() - lastChangeAt >= 180000)) && (Date.now() - lastAliveAt > idleTimeoutMs)) {
            break;
          }
        }

        const finalResolved = await tryResolveCandidates([lastFilesUrl, lastImgSrc].filter(Boolean), tab.url, lastReplyText);
        if (finalResolved) return finalResolved;

        throw Object.assign(Error('Muses 生图超时'), {
          code: 'image_timeout',
          retryable: true,
          accountId: acctId
        });
        });
      } finally {
        musesBusyLocks.delete(acctId);
        if (internalLeaseHb) clearInterval(internalLeaseHb);
        if (internalLease && sched && typeof sched.release === 'function') {
          sched.release(internalLease.leaseId);
        }
        if (m.status === 'busy') {
          if (m.videoQuota?.status === 'cooldown' && Number(m.videoQuota.cooldownUntil || 0) > Date.now()) {
            m.status = 'cooldown';
          } else if (prevNonBusyStatus === 'region_blocked') {
            m.status = 'region_blocked';
          } else if (m.everLoggedIn || Number(m.lastOkAt || 0) > 0 || prevNonBusyStatus === 'ready') {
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
      fetchAndValidateMusesImage,
      runMusesImageJob
    };
  }

  root.BAMMuseImageWeb = {
    createMuseImageWeb,
    normalizeMusesImageAspect,
    buildMusesTextToImagePrompt,
    buildMusesImageEditPrompt,
    detectImageMagicBytes,
    decodeBase64ToUint8,
    encodeUint8ToBase64
  };
})(typeof globalThis === 'object' ? globalThis : this);
