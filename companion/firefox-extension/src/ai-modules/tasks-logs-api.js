/* 独立任务查询、批量操作与日志读取路由模块。 */
(() => {
  'use strict';
  const root = typeof globalThis !== 'undefined' ? globalThis : window;
  root.BAMAiModules = root.BAMAiModules || {};

  function createTasksLogsApi(ctx) {
    const { api, DB, flowTasks, flowPaidTasks, vidsTasks, nbTasks, colabTasks, dolaTasks, hfTasks, dmTasks, rhTasks, musesTasks, musesImageTasks, heygenTasks, gdrive, taskDispatch, hostCall, listMergedTasks, formatTaskForAi, projectStrictMcpTask, scrubRemoteText, isRemoteOwned, assertSafeDriveFolder, markRemoteTaskId, remoteTaskIds, remoteEventLogs, pushRemoteLog, log } = ctx;

    const MCP_BLOCKED_TASK_ACTIONS = new Set([
      'setRunning',
      'setConcurrency',
      'setAutoSendToReview',
      'start',
      'stop',
      'clearDone',
      'clearAll'
    ]);

    const fallbackProjectStrictMcpTask = t => {
      if (!t || typeof t !== 'object') return t;
      const status = t.status === 'completed' ? 'done' : (t.status === 'canceled' ? 'cancelled' : (t.status || 'queued'));
      const scrub = typeof scrubRemoteText === 'function' ? scrubRemoteText : (v => String(v || ''));
      const safeMediaParams = (t.mediaParams && typeof t.mediaParams === 'object') ? { ...t.mediaParams } : undefined;
      if (safeMediaParams) {
        delete safeMediaParams.accountId;
        delete safeMediaParams.accountName;
        delete safeMediaParams.accountLabel;
        delete safeMediaParams.localFile;
        delete safeMediaParams.file;
        delete safeMediaParams.filePath;
      }
      const out = {
        id: t.id || '',
        platform: t.platform || '',
        mediaType: t.mediaType || '',
        ...(safeMediaParams ? { mediaParams: safeMediaParams } : {}),
        batchId: t.batchId ?? null,
        batchName: scrub(t.batchName || ''),
        segNo: t.segNo ?? 1,
        copy: t.copy ?? 1,
        version: t.version ?? 1,
        status,
        ...(t.errorCategory ? { errorCategory: t.errorCategory } : {}),
        ...(t.errorMessage ? { errorMessage: scrub(t.errorMessage) } : {}),
        ...(t.retryableByAi !== undefined ? { retryableByAi: Boolean(t.retryableByAi) } : {}),
        createdAt: Number(t.createdAt || 0),
        updatedAt: Number(t.updatedAt || 0),
        startedAt: Number(t.startedAt || 0),
        doneAt: Number(t.doneAt || 0),
        durationMs: Number(t.durationMs || 0),
        formattedDoneAt: String(t.formattedDoneAt || ''),
        deliveryMode: String(t.deliveryMode || ''),
        cloudOnly: Boolean(t.cloudOnly),
        cloudVideoUrl: String(t.cloudVideoUrl || ''),
        ...(t.proxyVideoUrl ? { proxyVideoUrl: String(t.proxyVideoUrl) } : {}),
        driveStatus: String(t.driveStatus || ''),
        driveViewUrl: String(t.driveViewUrl || ''),
        driveDownloadUrl: String(t.driveDownloadUrl || ''),
        driveFolderUrl: String(t.driveFolderUrl || '')
      };
      return out;
    };
    const projectTask = typeof projectStrictMcpTask === 'function' ? projectStrictMcpTask : fallbackProjectStrictMcpTask;

    function readGlobalSchedulerDiagnostics(isRemote = false) {
      const diag = globalThis.BAMGlobalScheduler?.getDiagnostics?.() || null;
      if (!diag || !isRemote) return diag;
      const safeLeases = Array.isArray(diag.leases)
        ? diag.leases.map(l => ({
            leaseId: l?.leaseId || '',
            platformId: l?.platformId || '',
            taskId: l?.taskId || '',
            kind: l?.kind || '',
            ageMs: l?.ageMs ?? 0,
            ttlRemainMs: l?.ttlRemainMs ?? 0
          }))
        : [];
      return {
        ts: diag.ts || Date.now(),
        globalCap: diag.globalCap ?? 0,
        totalBusy: diag.totalBusy ?? 0,
        activeTaskLeases: diag.activeTaskLeases ?? 0,
        legacyBusyCount: diag.legacyBusyCount ?? 0,
        breakerOpen: !!diag.breakerOpen,
        stagger: diag.stagger || null,
        byPlatform: diag.byPlatform || {},
        leases: safeLeases,
        counters: diag.counters || null
      };
    }

    function normPlatformName(p) {
      const s = String(p || '').trim().toLowerCase();
      if (s === 'muse') return 'muses';
      if (s === 'muse_image') return 'muses_image';
      return s;
    }

    function normViewStatus(s) {
      const low = String(s || '').trim().toLowerCase();
      if (low === 'completed') return 'done';
      if (low === 'canceled') return 'cancelled';
      return low;
    }

    function inferTaskPlatform(t) {
      if (t?.platform) return normPlatformName(t.platform);
      const tid = String(t?.id || '');
      if (tid.startsWith('fp_')) return 'flow_paid';
      if (tid.startsWith('vids_')) return 'vids';
      if (tid.startsWith('cb-')) return 'colab';
      if (tid.startsWith('dola_')) return 'dola';
      if (tid.startsWith('rh-')) return 'runninghub';
      if (tid.startsWith('nb_')) return 'nanobanana';
      if (tid.startsWith('gpt_')) return 'gpt';
      if (tid.startsWith('hf_')) return 'higgsfield';
      if (tid.startsWith('dm_')) return 'dreamina';
      if (tid.startsWith('heygen_')) return 'heygen';
      if (tid.startsWith('muses_img_')) return 'muses_image';
      if (tid.startsWith('muses_')) return 'muses';
      return 'flow';
    }

    async function dispatchTaskOp(msg) {
      const tid = String(msg?.id || '');
      const bid = String(msg?.batchId || msg?.productId || '');
      const plat = normPlatformName(msg?.platform);
      if (flowPaidTasks && (tid.startsWith('fp_') || bid.startsWith('fp_') || plat === 'flow_paid')) {
        return flowPaidTasks.dispatch(msg);
      }
      if (vidsTasks && (tid.startsWith('vids_') || bid.startsWith('vids_') || plat === 'vids')) {
        return vidsTasks.dispatch(msg);
      }
      if (heygenTasks && (tid.startsWith('heygen_') || bid.startsWith('heygen_') || plat === 'heygen')) {
        return heygenTasks.dispatch(msg);
      }
      if (musesImageTasks && (tid.startsWith('muses_img_') || bid.startsWith('muses_img_') || plat === 'muses_image')) {
        return musesImageTasks.dispatch(msg);
      }
      if (musesTasks && (tid.startsWith('muses_') || bid.startsWith('muses_') || plat === 'muses')) {
        return musesTasks.dispatch(msg);
      }
      return taskDispatch(msg);
    }

    function buildFallbackMediaParams(t, plat) {
      const p = plat || inferTaskPlatform(t);
      const mediaType = t?.mediaType
        || ((p === 'nanobanana' || p === 'gpt' || p === 'muses_image') ? 'image'
          : ((p === 'gemini_tts' || p === 'elevenlabs' || p === 'tts') ? 'audio' : 'video'));
      const rawDur = t?.durationSec ?? t?.audioDurationSec ?? t?.duration ?? t?.settings?.duration;
      const parsedDur = typeof rawDur === 'number'
        ? (Number.isFinite(rawDur) && rawDur > 0 ? rawDur : undefined)
        : (() => {
            const m = /([0-9]+(?:\.[0-9]+)?)/.exec(String(rawDur || ''));
            return m ? Number(m[1]) : undefined;
          })();
      return {
        mediaType,
        platform: p,
        module: t?.module || t?.settings?.module || '',
        mode: t?.mode || t?.settings?.mode || '',
        model: t?.settings?.model || t?.model || '',
        aspect: t?.settings?.aspect || t?.aspect || t?.aspectRatio || '',
        resolution: t?.settings?.resolution || t?.resolution || '',
        ...(parsedDur !== undefined ? { durationSec: parsedDur } : {}),
        ...(t?.voice || t?.voiceId || t?.settings?.voice ? { voice: t?.voice || t?.voiceId || t?.settings?.voice } : {}),
        imageCount: Array.isArray(t?.imageIds) ? t.imageIds.filter(Boolean).length : (t?.imageId || t?.startImageId ? 1 : 0),
        hasAudio: Boolean(t?.audioId || t?.audioAsset || t?.audioUrl || t?.audioDurationSec)
      };
    }

    async function queryTasksSnapshot(query = {}, isRemote = false, isMcpStrict = isRemote) {
      const effectiveRemote = Boolean(isRemote || query?.remote);
      const strictMcp = Boolean(isMcpStrict || effectiveRemote || query?.mcpMode);
      const wantBatch = String(query.batchId || '').trim();
      const wantIds = query.taskIds
        ? new Set(String(query.taskIds).split(',').map(s => s.trim()).filter(Boolean))
        : (query.id ? new Set([String(query.id).trim()]) : null);
      const wantPlatform = normPlatformName(query.platform || '');
      const wantStatus = String(query.status || '').toLowerCase();
      const limit = Math.max(1, Math.min(500, parseInt(query.limit, 10) || 100));

      let list = await listMergedTasks();
      if (effectiveRemote) {
        list = list.filter(isRemoteOwned);
      }
      if (wantBatch) {
        list = list.filter(t => t.batchId === wantBatch || t.productId === wantBatch);
      }
      if (wantIds) {
        list = list.filter(t => wantIds.has(t.id));
      }
      if (wantPlatform && wantPlatform !== 'all') {
        list = list.filter(t => inferTaskPlatform(t) === wantPlatform);
      }
      if (wantStatus && wantStatus !== 'all') {
        const targetSt = normViewStatus(wantStatus);
        list = list.filter(t => normViewStatus(t.status) === targetSt);
      }
      list.sort((a, b) => (b.createdAt || b.seq || 0) - (a.createdAt || a.seq || 0));
      const sliced = list.slice(0, limit);
      let resolvedCache = null;
      if (!effectiveRemote && !strictMcp && sliced.length) {
        resolvedCache = new Map();
        const uniqueFiles = [...new Set(sliced.map(t => t.file || t.filePath || '').filter(Boolean))];
        let cursor = 0;
        const workerCount = Math.min(8, uniqueFiles.length);
        await Promise.all(Array.from({ length: workerCount }, async () => {
          while (cursor < uniqueFiles.length) {
            const rf = uniqueFiles[cursor++];
            const r = await hostCall(`/internal/resolve-video?path=${encodeURIComponent(rf)}`, 'GET', null, 5000).catch(() => null);
            resolvedCache.set(rf, r);
          }
        }));
      }
      const formatted = await Promise.all(sliced.map(async t => {
        const item = await formatTaskForAi(t, !effectiveRemote && !strictMcp, resolvedCache);
        if (item.status === 'canceled') item.status = 'cancelled';
        if (!item.platform) item.platform = inferTaskPlatform(t);
        if (!item.mediaParams) {
          item.mediaParams = buildFallbackMediaParams(t, item.platform);
          if (!item.mediaType) item.mediaType = item.mediaParams.mediaType;
        }
        if (item.status === 'crash_uncertain') {
          if (!item.statusLabel) item.statusLabel = '中断待确认';
          item.crashUncertain = true;
          item.needsConfirmation = true;
          if (!item.stage) item.stage = '中断待确认（重启前可能已提交，请核对后手动确认重试）';
        }
        if (!item.cloudVideoUrl && t.cloudVideoUrl) item.cloudVideoUrl = t.cloudVideoUrl;
        if (!effectiveRemote && !strictMcp && !item.localFile && (t.localFile || t.file || t.filePath)) {
          item.localFile = t.localFile || t.file || t.filePath || '';
        }
        if (strictMcp) {
          return projectTask(item);
        }
        if (effectiveRemote) {
          if (item.accountName) item.accountName = '已分配账号';
          if (item.accountLabel) item.accountLabel = '已分配账号';
          if (item.accountId && /^firefox-container-\d+$/i.test(String(item.accountId))) item.accountId = 'muses_acct';
          if (item.file) item.file = '';
        }
        return item;
      }));

      const summary = {
        total: formatted.length,
        queued: formatted.filter(t => t.status === 'queued' || t.status === 'paused').length,
        running: formatted.filter(t => !['queued', 'paused', 'done', 'failed', 'cancelled', 'canceled', 'crash_uncertain'].includes(t.status)).length,
        done: formatted.filter(t => t.status === 'done').length,
        failed: formatted.filter(t => t.status === 'failed').length,
        cancelled: formatted.filter(t => t.status === 'cancelled' || t.status === 'canceled').length,
        crashUncertain: formatted.filter(t => t.status === 'crash_uncertain').length,
        driveUploaded: formatted.filter(t => t.driveStatus === 'uploaded').length,
        driveUploading: formatted.filter(t => t.driveStatus === 'pending' || t.driveStatus === 'uploading').length,
        allFinished: formatted.length > 0 && formatted.every(t => t.status === 'done' || t.status === 'failed' || t.status === 'cancelled' || t.status === 'canceled' || t.status === 'crash_uncertain'),
        allDriveReady: formatted.length > 0 && formatted.every(t => t.status === 'failed' || t.status === 'cancelled' || t.status === 'canceled' || t.status === 'crash_uncertain' || !t.driveStatus || t.driveStatus === 'uploaded' || t.driveStatus === 'failed')
      };

      const folderUrls = [...new Set(formatted.map(t => t.driveFolderUrl).filter(Boolean))];
      if (strictMcp) {
        return {
          ok: true,
          batchId: wantBatch || null,
          driveFolderUrl: folderUrls[0] || '',
          summary,
          tasks: formatted
        };
      }
      return {
        ok: true,
        batchId: wantBatch || null,
        driveFolderUrl: folderUrls[0] || '',
        summary,
        globalScheduler: readGlobalSchedulerDiagnostics(isRemote),
        tasks: formatted
      };
    }

    async function handleGetTasks(query = {}, isRemote = false, isMcpStrict = isRemote) {
      const safeQuery = (query && typeof query === 'object') ? query : {};
      const waitSec = Math.max(0, Math.min(25, Number(safeQuery.waitSeconds || 0)));
      if (waitSec <= 0) return queryTasksSnapshot(safeQuery, isRemote, isMcpStrict);
      const deadline = Date.now() + waitSec * 1000;
      while (true) {
        const snap = await queryTasksSnapshot(safeQuery, isRemote, isMcpStrict);
        if (snap.summary.allFinished && snap.summary.allDriveReady) return snap;
        if ((typeof ctx.isStopped === 'function' && ctx.isStopped()) || Date.now() >= deadline) return snap;
        await new Promise(r => {
          const tm = setTimeout(r, 2000);
          if (typeof tm?.unref === 'function') tm.unref();
        });
      }
    }

    async function handleTaskAction(body = {}, isRemote = false, isMcpStrict = isRemote) {
      const effectiveRemote = Boolean(isRemote || body?.remote);
      const strictMcp = Boolean(isMcpStrict || effectiveRemote || body?.mcpMode);
      const action = String(body.action || body.op || '').trim();
      const id = body.id || body.taskId || '';
      const batchId = body.batchId || '';

      if (strictMcp && MCP_BLOCKED_TASK_ACTIONS.has(action)) {
        const err = Error(`forbidden: task action "${action}" is disabled on MCP`);
        err.httpStatus = 403;
        throw err;
      }
      if (effectiveRemote && action === 'clearAll') {
        throw Error('安全拦截：远程通道禁止执行全局清空操作');
      }

      const allTasks = await listMergedTasks();
      if (effectiveRemote && (id || batchId)) {
        if (id) {
          const match = allTasks.find(t => t.id === id);
          if (!isRemoteOwned(match)) throw Error('安全拦截：远程通道仅允许操作远程提交的任务');
        }
        if (batchId) {
          const matched = allTasks.filter(t => t.batchId === batchId || t.productId === batchId);
          if (!matched.length || !matched.every(isRemoteOwned)) {
            throw Error('安全拦截：远程通道仅允许操作远程提交的批次任务');
          }
        }
      }

      const hasLocalActiveTask = () => allTasks.some(
        t => !isRemoteOwned(t) && !['done', 'completed', 'failed', 'cancelled', 'canceled', 'paused', 'needs_review', 'crash_uncertain'].includes(String(t?.status || '').toLowerCase())
      );

      async function applyRemoteQueueState(wantRunning, plat = '') {
        if (!wantRunning && hasLocalActiveTask()) {
          throw Error('安全锁定：本机存在正在排队或运行的本地任务，禁止远程关停全局队列总开关');
        }
        const ownTasks = allTasks.filter(t => isRemoteOwned(t) && (!plat || inferTaskPlatform(t) === plat));
        let affected = 0;
        if (!wantRunning) {
          for (const t of ownTasks) {
            if (t.status === 'queued') {
              await dispatchTaskOp({ op: 'pause', id: t.id }).catch(() => {});
              affected++;
            }
          }
        } else {
          for (const t of ownTasks) {
            if (t.status === 'paused') {
              await dispatchTaskOp({ op: 'unpause', id: t.id }).catch(() => {});
              affected++;
            }
          }
          await dispatchTaskOp({
            op: 'setRunning',
            ...(plat === 'flow_paid' || plat === 'vids' || plat === 'gpt' || plat === 'higgsfield' || plat === 'dreamina' || plat === 'muses' || plat === 'muses_image' || plat === 'heygen' ? { platform: plat } : {}),
            running: true
          }).catch(() => {});
        }
        return affected;
      }

      if (action === 'setAutoSendToReview') {
        const enabled = !!body.enabled;
        if (api?.storage?.local?.set) {
          await api.storage.local.set({ bam_auto_send_to_review: enabled });
        }
        return { ok: true, action: 'setAutoSendToReview', enabled };
      }

      if (action === 'setConcurrency') {
        const raw = Number(body.value ?? body.concurrency);
        if (!Number.isFinite(raw) || raw < 1) throw Error('请提供有效的并发数 (1~20)');
        const value = Math.max(1, Math.min(20, Math.round(raw)));
        const r = await taskDispatch({ op: 'setConcurrency', value });
        return { ok: true, action: 'setConcurrency', concurrency: r?.concurrency ?? value };
      }

      if (action === 'setRunning') {
        const plat = normPlatformName(body.platform || '');
        if (isRemote) {
          const wantRunning = !!body.running;
          const affected = await applyRemoteQueueState(wantRunning, plat);
          pushRemoteLog('info', `远程队列状态切换为 ${wantRunning ? '运行' : '暂停'}，影响 ${affected} 条远程任务`);
          return { ok: true, scope: 'remote', running: wantRunning, affected };
        }
        await dispatchTaskOp({
          op: 'setRunning',
          ...(plat === 'flow_paid' || plat === 'vids' || plat === 'gpt' || plat === 'higgsfield' || plat === 'dreamina' || plat === 'muses' || plat === 'muses_image' || plat === 'heygen' ? { platform: plat } : {}),
          running: !!body.running
        });
        return { ok: true, ...(plat ? { platform: plat } : {}), running: !!body.running };
      }

      if (action === 'uploadDrive') {
        if (!gdrive) throw Error('Google 网盘模块未加载');
        if (body.driveFolder) assertSafeDriveFolder(body.driveFolder, 'driveFolder');
        return gdrive.enqueueUpload({ taskId: id || undefined, batchId: batchId || undefined, driveFolder: body.driveFolder || '' });
      }

      if (action === 'retryBatch' && batchId) {
        if (isRemote) {
          const matched = allTasks.filter(t => (t.batchId === batchId || t.productId === batchId) && isRemoteOwned(t) && ['failed', 'needs_review', 'unknown', 'cancelled', 'canceled'].includes(t.status));
          let retried = 0;
          for (const t of matched) {
            await dispatchTaskOp({ op: 'retry', id: t.id, force: !!body.force }).catch(() => {});
            retried++;
          }
          pushRemoteLog('info', `远程批次重试 ${batchId}，共重试 ${retried} 条`);
          return { ok: true, batchId, retried };
        }
        const fpMatched = allTasks.filter(t => (t.batchId === batchId || t.productId === batchId) && inferTaskPlatform(t) === 'flow_paid');
        if (flowPaidTasks && (fpMatched.length || String(batchId).startsWith('fp_') || normPlatformName(body.platform) === 'flow_paid')) {
          const r = await flowPaidTasks.dispatch({ op: 'retryBatch', batchId, force: !!body.force });
          return { ok: true, platform: 'flow_paid', batchId, ...(r && typeof r === 'object' ? r : {}) };
        }
        const vidsMatched = allTasks.filter(t => (t.batchId === batchId || t.productId === batchId) && inferTaskPlatform(t) === 'vids');
        if (vidsTasks && (vidsMatched.length || String(batchId).startsWith('vids_') || normPlatformName(body.platform) === 'vids')) {
          const r = await vidsTasks.dispatch({ op: 'retryBatch', batchId, force: !!body.force });
          return { ok: true, platform: 'vids', batchId, ...(r && typeof r === 'object' ? r : {}) };
        }
        const heygenMatched = allTasks.filter(t => (t.batchId === batchId || t.productId === batchId) && String(t.id || '').startsWith('heygen_') && ['failed', 'needs_review', 'unknown'].includes(t.status));
        if (heygenTasks && (heygenMatched.length || String(batchId).startsWith('heygen_') || normPlatformName(body.platform) === 'heygen')) {
          let retried = 0;
          for (const t of heygenMatched) {
            await heygenTasks.dispatch({ op: 'retry', id: t.id, force: !!body.force }).catch(() => {});
            retried++;
          }
          return { ok: true, platform: 'heygen', batchId, retried };
        }
        const musesImgMatched = allTasks.filter(t => (t.batchId === batchId || t.productId === batchId) && String(t.id || '').startsWith('muses_img_') && ['failed', 'needs_review', 'unknown'].includes(t.status));
        if (musesImageTasks && (musesImgMatched.length || String(batchId).startsWith('muses_img_') || normPlatformName(body.platform) === 'muses_image')) {
          let retried = 0;
          for (const t of musesImgMatched) {
            await musesImageTasks.dispatch({ op: 'retry', id: t.id, force: !!body.force }).catch(() => {});
            retried++;
          }
          return { ok: true, platform: 'muses_image', batchId, retried };
        }
        const musesMatched = allTasks.filter(t => (t.batchId === batchId || t.productId === batchId) && String(t.id || '').startsWith('muses_') && !String(t.id || '').startsWith('muses_img_') && ['failed', 'needs_review', 'unknown'].includes(t.status));
        if (musesTasks && (musesMatched.length || String(batchId).startsWith('muses_'))) {
          let retried = 0;
          for (const t of musesMatched) {
            await musesTasks.dispatch({ op: 'retry', id: t.id, force: !!body.force }).catch(() => {});
            retried++;
          }
          return { ok: true, batchId, retried };
        }
        const r = await taskDispatch({ op: 'retryBatch', batchId, force: !!body.force });
        return { ok: true, ...r };
      }

      if (action === 'cancelBatch' && batchId) {
        const matched = allTasks.filter(t => (t.batchId === batchId || t.productId === batchId) && (!isRemote || isRemoteOwned(t)));
        let cancelled = 0;
        let skipped = 0;
        for (const t of matched) {
          if (['done', 'completed', 'failed', 'cancelled', 'canceled'].includes(t.status)) {
            skipped++;
            continue;
          }
          const tid = String(t.id || '');
          const isSubEngine = tid.startsWith('fp_') || tid.startsWith('vids_') || tid.startsWith('cb-') || tid.startsWith('dola_') || tid.startsWith('rh-') || tid.startsWith('nb_') || tid.startsWith('gpt_') || tid.startsWith('hf_') || tid.startsWith('dm_') || tid.startsWith('heygen_') || tid.startsWith('muses_img_') || tid.startsWith('muses_');
          if (tid.startsWith('heygen_') && heygenTasks) {
            await heygenTasks.dispatch({ op: 'cancel', id: tid }).catch(() => heygenTasks.dispatch({ op: 'remove', id: tid }).catch(() => {}));
          } else if (tid.startsWith('muses_img_') && musesImageTasks) {
            await musesImageTasks.dispatch({ op: 'cancel', id: tid }).catch(() => musesImageTasks.dispatch({ op: 'remove', id: tid }).catch(() => {}));
          } else if (tid.startsWith('muses_') && musesTasks) {
            await musesTasks.dispatch({ op: 'cancel', id: tid }).catch(() => musesTasks.dispatch({ op: 'remove', id: tid }).catch(() => {}));
          } else {
            await dispatchTaskOp({ op: isSubEngine ? 'cancel' : 'pause', id: tid }).catch(() => {});
          }
          cancelled++;
        }
        if (isRemote) pushRemoteLog('info', `远程批次取消 ${batchId}：已取消 ${cancelled} 条，跳过已终态 ${skipped} 条`);
        return { ok: true, batchId, action: 'cancelBatch', cancelled, skipped };
      }

      if (action === 'clearDone') {
        const wantPlat = normPlatformName(body.platform || '');
        if (isRemote) {
          const doneOwned = allTasks.filter(t => (!wantPlat || wantPlat === inferTaskPlatform(t)) && isRemoteOwned(t) && (t.status === 'done' || t.status === 'completed'));
          let cleared = 0;
          for (const t of doneOwned) {
            const ok = await dispatchTaskOp({ op: 'remove', id: t.id, force: !!body.force }).then(() => true).catch(() => false);
            if (ok) {
              remoteTaskIds.delete(t.id);
              cleared++;
            }
          }
          pushRemoteLog('info', `远程清理已完成任务 ${cleared} 条`);
          return { ok: true, scope: 'remote', action: 'clearDone', cleared };
        }
        const r = await dispatchTaskOp({ op: 'clearDone', ...(wantPlat ? { platform: wantPlat } : {}) });
        return { ok: true, action, deleted: Number(r?.deleted || 0) };
      }

      if (action === 'clearAll') {
        const wantPlat = normPlatformName(body.platform || '');
        const r = await dispatchTaskOp({ op: 'clearAll', ...(wantPlat ? { platform: wantPlat } : {}), force: body.force !== false });
        return { ok: true, action, deleted: Number(r?.deleted || 0) };
      }

      if (!id && (action === 'start' || action === 'stop')) {
        const plat = normPlatformName(body.platform || 'flow');
        const running = action === 'start';
        if (isRemote) {
          const affected = await applyRemoteQueueState(running, plat);
          pushRemoteLog('info', `远程队列指令 ${action}（${plat}），影响 ${affected} 条远程任务`);
          return { ok: true, scope: 'remote', platform: plat, action, running, affected };
        }
        if (plat === 'flow_paid' || plat === 'vids' || plat === 'gpt' || plat === 'higgsfield' || plat === 'dreamina' || plat === 'muses' || plat === 'muses_image' || plat === 'heygen') {
          await dispatchTaskOp({ op: 'setRunning', platform: plat, running });
          return { ok: true, platform: plat, action, running };
        }
        await taskDispatch({ op: 'setRunning', running });
        return { ok: true, platform: plat, action, running };
      }

      if (!id) throw Error('请提供任务 ID (id / taskId)');

      if (action === 'regenerate') {
        const match = allTasks.find(t => t.id === id);
        if (!match) throw Error('任务不存在');
        const tid = String(id);
        const nextPrompt = body.prompt !== undefined ? String(body.prompt).trim() : '';
        if (tid.startsWith('fp_') || tid.startsWith('vids_')) {
          const platLabel = tid.startsWith('fp_') ? 'Flow 付费' : 'Google Vids';
          if (!['done', 'completed', 'failed', 'cancelled', 'canceled', 'queued', 'paused'].includes(match.status)) {
            await dispatchTaskOp({ op: 'cancel', id: tid }).catch(() => {});
          }
          if (nextPrompt && !['done', 'completed'].includes(match.status)) {
            await dispatchTaskOp({ op: 'updateTask', id: tid, prompt: nextPrompt, requeue: true });
          } else {
            await dispatchTaskOp({ op: 'retry', id: tid, force: true });
          }
          if (isRemote) pushRemoteLog('info', `远程重新生成 ${platLabel} 任务 ${tid}`);
          return { ok: true, id: tid, action: 'regenerate' };
        }
        if (tid.startsWith('cb-')) {
          if (nextPrompt) {
            await taskDispatch({ op: 'setPrompt', id: tid, prompt: nextPrompt, opt: body.opt, retry: true });
          } else {
            if (!['done', 'completed', 'failed'].includes(match.status)) {
              if (!body.force) throw Error('Colab 任务仍在执行中，请先取消或传入 force: true');
              await taskDispatch({ op: 'cancel', id: tid }).catch(() => {});
            }
            await taskDispatch({ op: 'retry', id: tid, force: true });
          }
          if (isRemote) pushRemoteLog('info', `远程重新生成 Colab 任务 ${tid}`);
          return { ok: true, id: tid, action: 'regenerate' };
        }
        if (tid.startsWith('gpt_')) {
          if (nextPrompt) {
            await taskDispatch({ op: 'setPrompt', id: tid, prompt: nextPrompt });
          }
          if (!['done', 'completed', 'failed', 'queued', 'paused'].includes(match.status)) {
            await taskDispatch({ op: 'cancel', id: tid }).catch(() => {});
          }
          await taskDispatch({ op: 'retry', id: tid, force: true });
          if (isRemote) pushRemoteLog('info', `远程重新生成 ChatGPT 任务 ${tid}`);
          return { ok: true, id: tid, action: 'regenerate' };
        }
        if (tid.startsWith('hf_')) {
          if (root.BAM_FEATURES?.higgsfield === false) throw Error('Higgsfield 已下架');
          if (nextPrompt) {
            await taskDispatch({ op: 'setPrompt', id: tid, prompt: nextPrompt, opt: body.opt });
          }
          if (!['done', 'completed', 'failed', 'queued', 'paused'].includes(match.status)) {
            await taskDispatch({ op: 'cancel', id: tid }).catch(() => {});
          }
          await taskDispatch({ op: 'retry', id: tid, force: true });
          if (isRemote) pushRemoteLog('info', `远程重新生成 Higgsfield 任务 ${tid}`);
          return { ok: true, id: tid, action: 'regenerate' };
        }
        if (tid.startsWith('heygen_')) {
          if (heygenTasks) {
            const r = await heygenTasks.dispatch({ op: 'redo', id: tid });
            const newIds = Array.isArray(r?.taskIds) ? r.taskIds : (r?.task?.id ? [r.task.id] : []);
            if (isRemote || isRemoteOwned(match)) newIds.forEach(nid => markRemoteTaskId(nid));
            if (isRemote) pushRemoteLog('info', `远程重新生成 HeyGen 任务 ${tid}`, { newTaskIds: newIds });
            return { ok: true, id: tid, ...(newIds.length ? { newTaskIds: newIds } : {}), action: 'regenerate' };
          }
          await dispatchTaskOp({ op: 'retry', id: tid, force: true });
          if (isRemote) pushRemoteLog('info', `远程重新生成 HeyGen 任务 ${tid}`);
          return { ok: true, id: tid, action: 'regenerate' };
        }
        if (tid.startsWith('muses_img_')) {
          if (musesImageTasks) {
            const r = await musesImageTasks.dispatch({ op: 'redo', id: tid, ...(nextPrompt ? { prompt: nextPrompt } : {}) });
            const newIds = Array.isArray(r?.taskIds) ? r.taskIds : (r?.task?.id ? [r.task.id] : []);
            if (isRemote || isRemoteOwned(match)) newIds.forEach(nid => markRemoteTaskId(nid));
            if (isRemote) pushRemoteLog('info', `远程重新生成 Muse 生图任务 ${tid}`, { newTaskIds: newIds });
            return { ok: true, id: tid, ...(newIds.length ? { newTaskIds: newIds } : {}), action: 'regenerate' };
          }
          await dispatchTaskOp({ op: 'retry', id: tid, force: true });
          if (isRemote) pushRemoteLog('info', `远程重新生成 Muse 生图任务 ${tid}`);
          return { ok: true, id: tid, action: 'regenerate' };
        }
        if (tid.startsWith('muses_')) {
          if (nextPrompt && musesTasks) {
            const r = await musesTasks.dispatch({ op: 'redo', id: tid, prompt: nextPrompt });
            const newIds = Array.isArray(r?.taskIds) ? r.taskIds : (r?.task?.id ? [r.task.id] : []);
            if (isRemote || isRemoteOwned(match)) newIds.forEach(nid => markRemoteTaskId(nid));
            if (isRemote) pushRemoteLog('info', `远程重新生成 Muses 任务 ${tid}`, { newTaskIds: newIds });
            return { ok: true, id: tid, ...(newIds.length ? { newTaskIds: newIds } : {}), action: 'regenerate' };
          }
          await dispatchTaskOp({ op: 'retry', id: tid, force: true });
          if (isRemote) pushRemoteLog('info', `远程重新生成 Muses 任务 ${tid}`);
          return { ok: true, id: tid, action: 'regenerate' };
        }
        if (tid.startsWith('dm_')) {
          if (root.BAM_FEATURES?.dreamina === false) throw Error('Dreamina 已下架');
          if (nextPrompt) {
            await taskDispatch({ op: 'setPrompt', id: tid, prompt: nextPrompt, opt: body.opt });
          }
          if (!['done', 'completed', 'failed', 'queued', 'paused'].includes(match.status)) {
            await taskDispatch({ op: 'cancel', id: tid }).catch(() => {});
          }
          await taskDispatch({ op: 'retry', id: tid, force: true });
          if (isRemote) pushRemoteLog('info', `远程重新生成 Dreamina 任务 ${tid}`);
          return { ok: true, id: tid, action: 'regenerate' };
        }
        if (tid.startsWith('rh-')) {
          const p = nextPrompt || String(match.originalPrompt || match.prompt || '').trim();
          if (p) {
            await taskDispatch({ op: 'setPrompt', id: tid, prompt: p, opt: body.opt, retry: true });
          } else {
            await taskDispatch({ op: 'retry', id: tid, force: true });
          }
          if (isRemote) pushRemoteLog('info', `远程重新生成 RunningHub 任务 ${tid}`);
          return { ok: true, id: tid, action: 'regenerate' };
        }
        if (tid.startsWith('dola_')) {
          if (root.BAM_FEATURES?.dola === false) throw Error('Dola 已下架');
          if (nextPrompt) {
            const r = await taskDispatch({
              op: 'add',
              platform: 'dola',
              batchName: match.batchName || 'Dola重新生成',
              deliveryMode: match.deliveryMode || (isRemote ? 'cloud' : ''),
              remoteOwned: isRemote || isRemoteOwned(match),
              redo: [{ of: tid, prompt: nextPrompt, imageIds: match.imageIds }]
            });
            const newIds = r?.taskIds || [];
            if (isRemote || isRemoteOwned(match)) newIds.forEach(nid => markRemoteTaskId(nid));
            if (isRemote) pushRemoteLog('info', `远程重新生成 Dola 任务 ${tid}`, { newTaskIds: newIds });
            return { ok: true, id: tid, newTaskIds: newIds, added: r?.added || newIds.length, action: 'regenerate' };
          }
          await taskDispatch({ op: 'retry', id: tid, force: true });
          if (isRemote) pushRemoteLog('info', `远程重新生成 Dola 任务 ${tid}`);
          return { ok: true, id: tid, action: 'regenerate' };
        }
        if (tid.startsWith('nb_')) {
          if (nextPrompt) {
            const r = await taskDispatch({
              op: 'add',
              platform: 'nanobanana',
              batchName: match.batchName || 'Nano Banana 重新生成',
              deliveryMode: match.deliveryMode || (isRemote ? 'cloud' : ''),
              remoteOwned: isRemote || isRemoteOwned(match),
              redo: [{ of: tid, prompt: nextPrompt, imageIds: match.imageIds, settings: match.settings }]
            });
            const newIds = r?.taskIds || [];
            if (isRemote || isRemoteOwned(match)) newIds.forEach(nid => markRemoteTaskId(nid));
            return { ok: true, id: tid, newTaskIds: newIds, added: r?.added || newIds.length, action: 'regenerate' };
          }
          await taskDispatch({ op: 'retry', id: tid, force: true });
          return { ok: true, id: tid, action: 'regenerate' };
        }
        // Flow 任务：failed 且无新提示词时原位 retry；done 或改词时创建 redo 新版本任务
        if (match.status === 'failed' && !nextPrompt) {
          await taskDispatch({ op: 'retry', id: tid, force: true });
          if (isRemote) pushRemoteLog('info', `远程重新生成 Flow 任务 ${tid}`);
          return { ok: true, id: tid, action: 'regenerate' };
        }
        const redoRes = await taskDispatch({
          op: 'add',
          remoteOwned: isRemote || isRemoteOwned(match),
          deliveryMode: match.deliveryMode || (isRemote ? 'cloud' : undefined),
          redo: [{
            of: tid,
            prompt: nextPrompt || match.prompt || '',
            imageId: match.imageId,
            imageName: match.imageName,
            endImageId: match.endImageId,
            endImageName: match.endImageName,
            image3Id: match.image3Id,
            image3Name: match.image3Name,
            image4Id: match.image4Id,
            image4Name: match.image4Name
          }]
        });
        const newIds = redoRes?.taskIds || [];
        if (isRemote || isRemoteOwned(match)) newIds.forEach(nid => markRemoteTaskId(nid));
        if (isRemote) pushRemoteLog('info', `远程重新生成 Flow 任务 ${tid}`, { newTaskIds: newIds });
        return { ok: true, id: tid, newTaskIds: newIds, added: redoRes?.added || newIds.length || 1, action: 'regenerate' };
      }

      if (action === 'redo') {
        const match = allTasks.find(t => t.id === id);
        const r = await dispatchTaskOp({
          op: 'redo',
          id,
          ...(body.prompt !== undefined ? { prompt: String(body.prompt).trim() } : {})
        });
        const newIds = Array.isArray(r?.taskIds) ? r.taskIds : (r?.task?.id ? [r.task.id] : []);
        if (isRemote || isRemoteOwned(match)) newIds.forEach(nid => markRemoteTaskId(nid));
        if (isRemote) pushRemoteLog('info', `远程重做任务 ${id}`, { newTaskIds: newIds });
        return { ok: true, id, ...(newIds.length ? { newTaskIds: newIds } : {}), action };
      }
      if (action === 'redownload') {
        await dispatchTaskOp({ op: 'redownload', id });
        if (isRemote) pushRemoteLog('info', `远程重新下载任务 ${id}`);
        return { ok: true, id, action };
      }
      if (action === 'retry') {
        await dispatchTaskOp({ op: 'retry', id, force: !!body.force });
        if (isRemote) pushRemoteLog('info', `远程重试任务 ${id}`);
        return { ok: true, id, action };
      }
      if (action === 'cancel') {
        const match = allTasks.find(t => t.id === id);
        if (match && ['done', 'completed', 'failed', 'cancelled', 'canceled'].includes(match.status)) {
          return { ok: true, id, action, skipped: true };
        }
        const tid = String(id);
        const isSubEngine = tid.startsWith('fp_') || tid.startsWith('vids_') || tid.startsWith('cb-') || tid.startsWith('dola_') || tid.startsWith('rh-') || tid.startsWith('nb_') || tid.startsWith('gpt_') || tid.startsWith('hf_') || tid.startsWith('dm_') || tid.startsWith('heygen_') || tid.startsWith('muses_img_') || tid.startsWith('muses_');
        if (tid.startsWith('heygen_') && heygenTasks) {
          try {
            await heygenTasks.dispatch({ op: 'cancel', id: tid });
          } catch (e) {
            if (/未知|unknown/i.test(String(e?.message || e))) {
              await heygenTasks.dispatch({ op: 'remove', id: tid });
            } else {
              throw e;
            }
          }
        } else if (tid.startsWith('muses_img_') && musesImageTasks) {
          try {
            await musesImageTasks.dispatch({ op: 'cancel', id: tid });
          } catch (e) {
            if (/未知|unknown/i.test(String(e?.message || e))) {
              await musesImageTasks.dispatch({ op: 'remove', id: tid });
            } else {
              throw e;
            }
          }
        } else if (tid.startsWith('muses_') && musesTasks) {
          try {
            await musesTasks.dispatch({ op: 'cancel', id: tid });
          } catch (e) {
            if (/未知|unknown/i.test(String(e?.message || e))) {
              await musesTasks.dispatch({ op: 'remove', id: tid });
            } else {
              throw e;
            }
          }
        } else {
          await dispatchTaskOp({ op: isSubEngine ? 'cancel' : 'pause', id: tid });
        }
        if (isRemote) pushRemoteLog('info', `远程取消任务 ${id}`);
        return { ok: true, id, action, delegatedOp: isSubEngine ? 'cancel' : 'pause' };
      }
      if (action === 'pause') {
        const r = await dispatchTaskOp({ op: 'pause', id });
        if (strictMcp) {
          return { ok: true, id, action: 'pause' };
        }
        return { ok: true, id, state: r };
      }
      if (action === 'unpause' || action === 'resume') {
        await dispatchTaskOp({ op: 'unpause', id });
        return { ok: true, id, action: 'unpause' };
      }
      if (action === 'remove' || action === 'delete') {
        const tid = String(id);
        if (body.force && (tid.startsWith('fp_') || tid.startsWith('vids_') || tid.startsWith('cb-') || tid.startsWith('dola_') || tid.startsWith('gpt_') || tid.startsWith('nb_') || tid.startsWith('hf_') || tid.startsWith('dm_') || tid.startsWith('heygen_') || tid.startsWith('muses_img_') || tid.startsWith('muses_'))) {
          const match = allTasks.find(t => t.id === tid);
          if (match && !['done', 'completed', 'failed', 'cancelled', 'canceled', 'queued', 'paused'].includes(match.status)) {
            await dispatchTaskOp({ op: 'cancel', id: tid }).catch(() => {});
          }
        }
        await dispatchTaskOp({ op: 'remove', id, force: !!body.force });
        if (isRemote) {
          remoteTaskIds.delete(id);
          pushRemoteLog('info', `远程移除任务 ${id}`);
        }
        return { ok: true, id, action };
      }
      if (action === 'setPrompt') {
        const tid = String(id);
        if (tid.startsWith('fp_') || tid.startsWith('vids_')) {
          await dispatchTaskOp({ op: 'updateTask', id: tid, prompt: body.prompt, requeue: !!body.retry });
          return { ok: true, id: tid, action };
        }
        await taskDispatch({ op: 'setPrompt', id, prompt: body.prompt, opt: body.opt, retry: body.retry });
        if (body.retry) await taskDispatch({ op: 'retry', id, force: !!body.force }).catch(() => {});
        return { ok: true, id, action };
      }
      throw Error(`未知的任务控制指令：${action}`);
    }

    async function handleLogs(query = {}, isRemote = false, isMcpStrict = isRemote) {
      if (isMcpStrict || isRemote || query?.remote || query?.mcpMode) {
        const err = Error('forbidden: endpoint disabled on MCP');
        err.httpStatus = 403;
        throw err;
      }
      const limit = Math.max(1, Math.min(500, parseInt(query.limit, 10) || 80));
      const res = await flowTasks.dispatch({ op: 'logs' });
      const list = Array.isArray(res?.list) ? res.list.slice(-limit) : [];
      return { ok: true, total: res?.total || list.length, summary: res?.summary || null, globalScheduler: readGlobalSchedulerDiagnostics(false), logs: list };
    }

    return { queryTasksSnapshot, handleGetTasks, handleTasks: handleGetTasks, handleTaskAction, handleManageTasks: handleTaskAction, handleLogs, inferTaskPlatform };
  }

  root.BAMAiModules.createTasksLogsApi = createTasksLogsApi;
})();
