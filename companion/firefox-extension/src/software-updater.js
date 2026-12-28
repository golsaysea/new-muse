/* 独立无感热更新模块（与 Muse 云桥解耦）：负责版本检测、SHA-256 校验、安全空闲等待与手动立即抢占热升级。 */
(() => {
  'use strict';
  const root = typeof globalThis !== 'undefined' ? globalThis : window;

  function compareVersions(a, b) {
    const pa = String(a || '').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
    const pb = String(b || '').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
      const va = pa[i] || 0;
      const vb = pb[i] || 0;
      if (va !== vb) return va - vb;
    }
    return 0;
  }

  async function sha256HexFromBuf(buf) {
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
  }

  function isIgnorableLegacyPrivateUpdateError(status, errMsg) {
    if (status === 403 || status === 404 || status === 405 || status === 501) return true;
    return /remote access to local system config|Not found|未知|legacyWorker/i.test(String(errMsg || ''));
  }

  function createSoftwareUpdater(ctx) {
    const {
      api,
      DB,
      V,
      KV_MUSE_CFG,
      DEFAULT_UPDATE_FEED_URL,
      getCfg,
      getRuntimeState,
      isConfigured,
      getSecrets,
      ensureHostBootstrap,
      getHostInfo,
      setHostPackagedInfo,
      getInternalHeaders,
      safeWorkerBase,
      normalizeWorkerBase,
      isSafeUpdateDownloadUrl,
      isSameOriginUrl,
      isIdleForUpdate,
      isStopped,
      waitLoaded,
      interruptibleSleep,
      notify,
      log
    } = ctx;

    let applyInFlight = null;
    let applyWaitingIdle = false;
    let forceImmediateApply = false;
    let wakeIdleApplySleep = null;
    let lastLoggedUpdateKey = '';
    let pendingApplyTarget = null;

    function wakeIdleWait() {
      if (wakeIdleApplySleep) wakeIdleApplySleep();
    }

    async function checkSoftwareUpdate(opts = {}) {
      const { quiet = false, autoApply = false } = opts || {};
      await waitLoaded();
      await ensureHostBootstrap({ refreshSha: true });
      const cfg = getCfg();
      const runtimeState = getRuntimeState();
      const { hostInstanceMode, hostPackagedXpiSha256, hostPackagedXpiMtime } = getHostInfo();
      const currentVersion = api.runtime?.getManifest?.()?.version || '1.8.4';
      const candidates = [];
      let lastCheckErr = null;
      const feedUrl = String(cfg.updateFeedUrl || DEFAULT_UPDATE_FEED_URL).trim();

      if (feedUrl) {
        try {
          const r2 = await fetch(feedUrl, {
            method: 'GET',
            cache: 'no-store',
            credentials: 'omit',
            signal: AbortSignal.timeout(15000)
          });
          const data2 = await r2.json().catch(() => ({}));
          if (r2.ok && data2.ok) {
            lastCheckErr = null;
            if (data2.latest && data2.latest.version) {
              const fallbackDl = feedUrl.replace(/\/latest(?:\?.*)?$/i, '/download');
              const rawPubDl = String(data2.latest.downloadUrl || '').trim();
              const safePubDl = (rawPubDl && isSafeUpdateDownloadUrl(rawPubDl) && isSameOriginUrl(rawPubDl, feedUrl))
                ? rawPubDl
                : fallbackDl;
              candidates.push({
                ...data2.latest,
                source: 'public',
                downloadUrl: safePubDl,
                authHeader: ''
              });
            }
          } else if (!candidates.length && !lastCheckErr) {
            lastCheckErr = Error(
              r2.status === 404
                ? '官方云端更新通道暂未发布新版本'
                : (data2.error || `检查官方更新源失败 (HTTP ${r2.status})`)
            );
          }
        } catch (e) {
          if (!candidates.length && !lastCheckErr) lastCheckErr = e;
        }
      }

      if (!candidates.length && lastCheckErr) {
        if (!quiet) throw lastCheckErr;
        return { ok: false, currentVersion, hasUpdate: false, latest: null };
      }

      const installedSha = String(cfg.installedUpdateSha256 || '').trim().toLowerCase();
      const isManualCheck = Boolean(opts?.manual === true || (opts?.manual !== false && !quiet && !autoApply));
      for (const c of candidates) {
        const cmp = compareVersions(c.version, currentVersion);
        const candSha = String(c.sha256 || '').trim().toLowerCase();
        const validSha = /^[0-9a-f]{64}$/.test(candSha);
        const validHostSha = /^[0-9a-f]{64}$/.test(hostPackagedXpiSha256);
        const candUpdatedAt = Number(c.updatedAt) || (typeof c.updatedAt === 'string' ? Date.parse(c.updatedAt) || 0 : 0);
        const explicitPatch = Boolean(c.isPatch === true || c.hotfix === true);
        const hasBothTimestamps = hostPackagedXpiMtime > 0 && candUpdatedAt > 0;
        const newerThanLocal = hasBothTimestamps
          ? (candUpdatedAt > hostPackagedXpiMtime)
          : (isManualCheck ? true : !(hostPackagedXpiMtime > 0 && candUpdatedAt === 0));
        const isHotfix = (cmp === 0) && validSha && newerThanLocal
          && (explicitPatch || isManualCheck)
          && (validHostSha || explicitPatch)
          && (!validHostSha || candSha !== hostPackagedXpiSha256)
          && (!installedSha || candSha !== installedSha || (validHostSha && hostPackagedXpiSha256 !== installedSha));
        c.isHotfixPatch = isHotfix;
      }

      candidates.sort((a, b) => {
        const vc = compareVersions(b.version, a.version);
        if (vc !== 0) return vc;
        return (b.isHotfixPatch ? 1 : 0) - (a.isHotfixPatch ? 1 : 0);
      });
      const latest = candidates[0] || null;
      const hasUpdate = !!(latest && latest.version && (compareVersions(latest.version, currentVersion) > 0 || latest.isHotfixPatch));
      const prev = runtimeState.softwareUpdate || {};
      runtimeState.softwareUpdate = {
        ...prev,
        checkedAt: Date.now(),
        currentVersion,
        latest,
        hasUpdate,
        autoUpdate: cfg.autoUpdate !== false
      };
      if (hasUpdate) {
        const candSha = String(latest.sha256 || '').trim().toLowerCase();
        const updateLogKey = `${latest.version}:${candSha}`;
        if (updateLogKey !== lastLoggedUpdateKey) {
          lastLoggedUpdateKey = updateLogKey;
          const tag = latest.isHotfixPatch ? `同版本热修复补丁 v${latest.version}` : `新版本 v${latest.version}`;
          log('info', `发现云端${tag}（当前 v${currentVersion}）：${latest.filename || ''}`);
        }
        if (autoApply && cfg.autoUpdate !== false && hostInstanceMode !== 'test') {
          void applySoftwareUpdate({ waitUntilIdle: true }).catch(err => {
            log('warn', '后台无感热更新暂未应用：' + (err?.message || err));
          });
        }
      } else {
        lastLoggedUpdateKey = '';
      }
      notify();
      return { ok: true, currentVersion, latest, hasUpdate };
    }

    async function applySoftwareUpdate({ waitUntilIdle = false } = {}) {
      const targetSignature = cand => cand ? `${cand.version || ''}:${String(cand.sha256 || '').trim().toLowerCase()}` : '';
      const isNewerCandidate = (cand, cur) => {
        if (!cand || !cand.version) return false;
        if (!cur || !cur.version) return true;
        const vc = compareVersions(cand.version, cur.version);
        if (vc > 0) return true;
        if (vc === 0 && targetSignature(cand) !== targetSignature(cur)) {
          return Boolean(cand.isHotfixPatch);
        }
        return false;
      };
      if (applyInFlight) {
        const newestInState = getRuntimeState().softwareUpdate?.latest;
        if (applyWaitingIdle && newestInState && isNewerCandidate(newestInState, pendingApplyTarget)) {
          pendingApplyTarget = newestInState;
          const rs = getRuntimeState();
          rs.softwareUpdate = {
            ...(rs.softwareUpdate || {}),
            pendingVersion: newestInState.version,
            pendingSha256: String(newestInState.sha256 || '').trim().toLowerCase()
          };
          log('info', `检测到云端更新目标已推进至 v${newestInState.version}，已自动刷新空闲等待队列目标`);
          notify();
        }
        if (!waitUntilIdle && applyWaitingIdle) {
          forceImmediateApply = true;
          if (wakeIdleApplySleep) wakeIdleApplySleep();
        }
        return applyInFlight;
      }
      forceImmediateApply = !waitUntilIdle;
      applyInFlight = (async () => {
        const runtimeState = getRuntimeState();
        const currentVersion = api.runtime?.getManifest?.()?.version || '1.8.4';
        const fresh = await checkSoftwareUpdate({ quiet: waitUntilIdle, autoApply: false, manual: !waitUntilIdle }).catch(() => null);
        const cfg = getCfg();
        const chk = fresh?.latest ? fresh : runtimeState.softwareUpdate;
        let latest = chk?.latest;
        const validateCandidate = cand => {
          if (!cand || !cand.version) throw Error('云端暂未发布软件更新包');
          if (compareVersions(cand.version, currentVersion) < 0 || (compareVersions(cand.version, currentVersion) === 0 && !cand.isHotfixPatch)) {
            return false;
          }
          if (!cand.sha256 || !/^[0-9a-f]{64}$/i.test(String(cand.sha256))) {
            throw Error('云端更新包缺少有效的 SHA-256 签名校验值，已拒绝热更新');
          }
          if (!isSafeUpdateDownloadUrl(cand.downloadUrl)) {
            throw Error('安全限制：热更新包下载地址必须使用 HTTPS 加密连接');
          }
          const privBase = safeWorkerBase(cfg.workerUrl);
          if (cand.authHeader && (!privBase || !isSameOriginUrl(cand.downloadUrl, privBase))) {
            throw Error('安全限制：禁止向跨源下载地址发送鉴权凭据');
          }
          const fname = String(cand.filename || '').toLowerCase();
          if (fname && !fname.endsWith('.xpi')) {
            throw Error(`当前云端包（${cand.filename}）为完整安装程序，请点击「下载更新包」覆盖安装`);
          }
          return true;
        };
        if (!validateCandidate(latest)) {
          return { ok: false, skipped: true, reason: 'already_up_to_date', currentVersion };
        }
        const { hostInstanceMode } = getHostInfo();
        if (hostInstanceMode === 'test' && waitUntilIdle && !forceImmediateApply) {
          return { ok: false, skipped: true, reason: 'test_instance_mode' };
        }

        let waitedInIdleQueue = false;
        if (waitUntilIdle && !forceImmediateApply && typeof isIdleForUpdate === 'function') {
          applyWaitingIdle = true;
          pendingApplyTarget = latest;
          try {
            while (!isStopped() && !forceImmediateApply) {
              const liveCand = runtimeState.softwareUpdate?.latest;
              if (liveCand && isNewerCandidate(liveCand, latest)) {
                let liveValid = false;
                try { liveValid = validateCandidate(liveCand); } catch (_) { liveValid = false; }
                if (liveValid) {
                  latest = liveCand;
                  pendingApplyTarget = liveCand;
                  runtimeState.softwareUpdate = {
                    ...(runtimeState.softwareUpdate || {}),
                    pendingVersion: latest.version,
                    pendingSha256: String(latest.sha256 || '').trim().toLowerCase()
                  };
                  notify();
                }
              } else if (pendingApplyTarget && isNewerCandidate(pendingApplyTarget, latest)) {
                let pendValid = false;
                try { pendValid = validateCandidate(pendingApplyTarget); } catch (_) { pendValid = false; }
                if (pendValid) latest = pendingApplyTarget;
              }
              const idle = await isIdleForUpdate().catch(() => true);
              if (idle || forceImmediateApply) break;
              waitedInIdleQueue = true;
              if (!runtimeState.softwareUpdate?.pendingIdleApply) {
                runtimeState.softwareUpdate = {
                  ...(runtimeState.softwareUpdate || {}),
                  pendingIdleApply: true,
                  pendingVersion: latest.version,
                  pendingSha256: String(latest.sha256 || '').trim().toLowerCase()
                };
                log('info', `检测到任务运行中或存在未锁密码库/未保存草稿，v${latest.version} 热更新已进入安全等待队列（绝不打断操作）`);
                notify();
              }
              await interruptibleSleep(15000, fn => { wakeIdleApplySleep = fn; });
            }
          } finally {
            applyWaitingIdle = false;
          }
          if (isStopped()) {
            if (runtimeState.softwareUpdate?.pendingIdleApply) {
              runtimeState.softwareUpdate = { ...(runtimeState.softwareUpdate || {}), pendingIdleApply: false };
            }
            return { ok: false, skipped: true, reason: 'stopped' };
          }
          if (waitedInIdleQueue) {
            const postWait = await checkSoftwareUpdate({ quiet: true, autoApply: false, manual: forceImmediateApply }).catch(() => null);
            const refreshedCand = postWait?.latest || runtimeState.softwareUpdate?.latest;
            if (refreshedCand) {
              latest = refreshedCand;
              if (!validateCandidate(latest)) {
                return { ok: false, skipped: true, reason: 'already_up_to_date', currentVersion };
              }
            }
          }
        }

        const orig = String(api.runtime?.getURL?.('') || '').replace(/\/+$/, '');
        if (!orig) throw Error('扩展运行环境不可用');
        const aiBase = root.BAM_AI_ORIGIN || 'http://127.0.0.1:19774';
        const hdrs = await getInternalHeaders(orig);
        hdrs['Content-Type'] = 'application/json';

        runtimeState.softwareUpdate = {
          ...(runtimeState.softwareUpdate || {}),
          pendingIdleApply: false,
          applying: true,
          lastApplyError: ''
        };
        notify();

        const invokeHostApply = async cand => {
          const candSha = String(cand.sha256).toLowerCase();
          const r = await fetch(`${aiBase}/internal/apply-update?ext=${encodeURIComponent(orig)}`, {
            method: 'POST',
            headers: hdrs,
            body: JSON.stringify({
              version: cand.version,
              downloadUrl: cand.downloadUrl,
              authHeader: cand.authHeader || '',
              sha256: candSha,
              expectedSize: Number(cand.size) || 0,
              allowTestInstance: !waitUntilIdle || forceImmediateApply
            }),
            signal: AbortSignal.timeout(120000)
          });
          const data = await r.json().catch(() => ({}));
          if (!r.ok || !data.ok) {
            const err = Error(data.error || `本机无感热升级失败 (HTTP ${r.status})`);
            err.httpStatus = r.status;
            throw err;
          }
          return { data, appliedSha: candSha };
        };

        try {
          let out;
          try {
            out = await invokeHostApply(latest);
          } catch (firstErr) {
            if (/SHA-256 校验不匹配|已发布更新版本|HTTP 409|下载流被.*截断/i.test(String(firstErr?.message || '')) || firstErr?.httpStatus === 409) {
              const refreshed = await checkSoftwareUpdate({ quiet: true, autoApply: false }).catch(() => null);
              if (refreshed?.latest && validateCandidate(refreshed.latest)) {
                latest = refreshed.latest;
                out = await invokeHostApply(latest);
              } else {
                throw firstErr;
              }
            } else {
              throw firstErr;
            }
          }
          const { data, appliedSha } = out;
          setHostPackagedInfo(appliedSha, Date.now());
          cfg.installedUpdateSha256 = appliedSha;
          await DB.set(KV_MUSE_CFG, cfg).catch(() => {});
          runtimeState.softwareUpdate = {
            ...(runtimeState.softwareUpdate || {}),
            applying: false,
            hasUpdate: false,
            appliedVersion: data.version || latest.version,
            appliedAt: Date.now(),
            lastApplyError: ''
          };
          log('info', `已完成 v${data.version || latest.version} 无感热升级（SHA-256 校验通过，正在秒级热重载）`);
          notify();
          return data;
        } catch (err) {
          runtimeState.softwareUpdate = {
            ...(runtimeState.softwareUpdate || {}),
            applying: false,
            lastApplyError: err?.message || String(err)
          };
          notify();
          throw err;
        }
      })().finally(() => {
        applyInFlight = null;
        applyWaitingIdle = false;
        forceImmediateApply = false;
        pendingApplyTarget = null;
      });
      return applyInFlight;
    }

    async function downloadSoftwareUpdate({ allowDowngrade = false } = {}) {
      const cfg = getCfg();
      const chk = await checkSoftwareUpdate({ quiet: false, autoApply: false });
      const latest = chk.latest;
      if (!latest || !latest.version) throw Error('云端暂未发布软件更新包');
      const currentVersion = chk.currentVersion || api.runtime?.getManifest?.()?.version || '1.8.4';
      if (!allowDowngrade && compareVersions(latest.version, currentVersion) < 0) {
        throw Error(`安全限制：拒绝降级下载旧版本（云端 v${latest.version} < 当前 v${currentVersion}）`);
      }
      if (!latest.sha256 || !/^[0-9a-f]{64}$/i.test(String(latest.sha256))) {
        throw Error('云端更新包缺少有效的 SHA-256 签名校验值，已拒绝下载');
      }
      const feedUrl = String(cfg.updateFeedUrl || DEFAULT_UPDATE_FEED_URL).trim();
      const dlUrl = latest.downloadUrl || '';
      if (!isSafeUpdateDownloadUrl(dlUrl) || (feedUrl && !isSameOriginUrl(dlUrl, feedUrl))) {
        throw Error('安全限制：更新包下载地址必须来自受信任的官方 HTTPS 发布源');
      }
      const r = await fetch(dlUrl, {
        method: 'GET',
        credentials: 'omit',
        signal: AbortSignal.timeout(120000)
      });
      if (!r.ok) {
        const errJson = await r.json().catch(() => ({}));
        throw Error(errJson.error || `下载更新包失败 (HTTP ${r.status})`);
      }
      const buf = await r.arrayBuffer();
      const actualSha = await sha256HexFromBuf(buf);
      if (actualSha !== String(latest.sha256).toLowerCase()) {
        throw Error('云端更新包 SHA-256 校验失败，已中止下载');
      }
      const filename = String(latest.filename || `flow-ext-${latest.version}.xpi`).replace(/[^a-zA-Z0-9._-]/g, '_');
      if (api.downloads?.download) {
        const blob = new Blob([buf], { type: 'application/octet-stream' });
        const blobUrl = URL.createObjectURL(blob);
        try {
          await api.downloads.download({
            url: blobUrl,
            filename,
            conflictAction: 'overwrite',
            saveAs: false
          });
        } finally {
          setTimeout(() => { try { URL.revokeObjectURL(blobUrl); } catch (_) {} }, 15000);
        }
      }
      log('info', `已从云端下载并校验更新包 ${filename}（v${latest.version}，SHA256=${actualSha.slice(0, 12)}…）`);
      return { ok: true, version: latest.version, filename, sha256: actualSha, size: buf.byteLength };
    }

    async function publishSoftwareUpdate({ version, filename, notes = '', dataBase64, isPublic = true } = {}) {
      await waitLoaded();
      const cfg = getCfg();
      const runtimeState = getRuntimeState();
      if (!cfg.enabled || !isConfigured()) throw Error('请先部署或连接 Cloudflare 云网关');
      const ver = String(version || '').trim();
      if (!ver) throw Error('请填写更新版本号（例如 1.7.5）');
      const b64 = String(dataBase64 || '').replace(/^data:[^;]+;base64,/, '');
      if (!b64) throw Error('请选择要上传的更新包文件（.xpi 或 .exe）');
      const binStr = atob(b64);
      const bytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
      const sha256 = await sha256HexFromBuf(bytes.buffer);
      const base = normalizeWorkerBase(cfg.workerUrl);
      const { museToken, bridgeSecret } = await getSecrets();
      const bearer = museToken || bridgeSecret;
      if (!bearer) throw Error('API 密钥尚未解锁');
      const r = await fetch(`${base}/api/v1/software-update`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${bearer}`,
          'Content-Type': 'application/octet-stream',
          'X-Update-Version': ver,
          'X-Update-Filename': encodeURIComponent(String(filename || `flow-ext-${ver}.xpi`)),
          'X-Update-Sha256': sha256,
          'X-Update-Notes': encodeURIComponent(String(notes || '')),
          'X-Update-Public': isPublic === false ? '0' : '1'
        },
        body: bytes,
        signal: AbortSignal.timeout(120000)
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || !data.ok) {
        if (isIgnorableLegacyPrivateUpdateError(r.status, data?.error)) {
          throw Error('当前私人云网关版本较旧（v1.5.0），请先在「部署与网关管理 → 更新网关（保留密钥）」一键升级网关后再上传发布');
        }
        throw Error(data.error || `发布更新失败 (HTTP ${r.status})`);
      }
      const curVer = api.runtime?.getManifest?.()?.version || '1.7.5';
      runtimeState.softwareUpdate = {
        checkedAt: Date.now(),
        currentVersion: curVer,
        latest: data.manifest ? { ...data.manifest, downloadUrl: `${base}/release/download` } : null,
        hasUpdate: compareVersions(data.manifest?.version, curVer) > 0,
        autoUpdate: cfg.autoUpdate !== false
      };
      notify();
      log('info', `已发布云端软件更新包 v${ver}（${data.storageBackend || 'do-sqlite'}，${Math.round(bytes.byteLength / 1024)} KB）`);
      return data;
    }

    return {
      checkSoftwareUpdate,
      applySoftwareUpdate,
      downloadSoftwareUpdate,
      publishSoftwareUpdate,
      wakeIdleWait
    };
  }

  root.BAMSoftwareUpdater = {
    compareVersions,
    sha256HexFromBuf,
    createSoftwareUpdater
  };
})();
