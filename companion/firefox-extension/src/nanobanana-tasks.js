/* Nano Banana 独立轮询调度器（与 Flow 视频完全共用 accounts 容器池，但拥有独立队列、独立轮询定时器、独立开关与游标）。
 * 720 分辨率 0 点数可调度 credits===0 的账号；有排队视频任务时优先选低点数 (<6) 账号，把高点号留给视频。 */
(function (root) {
  'use strict';

  const NB_SETTINGS_KEY = 'nbSettings';
  const NB_ACCOUNT_GAP = 20000;
  const UNUSUAL_PAUSE = 30 * 60 * 1000;
  const MAX_PREP_ATTEMPTS = 4;
  const MAX_FREE_REQUEUES = 4;
  const MAX_REGENS = 1;
  const uid = () => 'nb_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const now = () => Date.now();
  const cleanName = s => String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\.+$/, '').trim().slice(0, 60) || 'image';

  function assertValidMediaBlob(raw, label = '图片文件') {
    if (raw == null) throw Object.assign(Error(`${label}为空（0 B）`), { stage: 'prepare', fatal: true });
    if (typeof raw === 'string') {
      const s = raw.trim();
      if (!s) throw Object.assign(Error(`${label}内容为空（0 B）`), { stage: 'prepare', fatal: true });
      let head = '';
      try { head = atob(s.slice(0, 64)); } catch (_) { throw Object.assign(Error(`${label} Base64 编码损坏`), { stage: 'prepare', fatal: true }); }
      if (!head.length) throw Object.assign(Error(`${label}内容为空（0 B）`), { stage: 'prepare', fatal: true });
      if (/^\s*(?:<!doctype\s+html|<html[\s>]|<head[\s>]|\{\s*"(?:error|message|code)")/i.test(head)) {
        throw Object.assign(Error(`${label}文件头无效（疑似错误页面/JSON）`), { stage: 'prepare', fatal: true });
      }
      return;
    }
    const u8 = raw instanceof Uint8Array ? raw : (raw?.byteLength != null ? new Uint8Array(raw) : null);
    if (u8) {
      if (u8.byteLength === 0) throw Object.assign(Error(`${label}大小为 0 B`), { stage: 'prepare', fatal: true });
      let head = '';
      for (let i = 0; i < Math.min(48, u8.byteLength); i++) head += String.fromCharCode(u8[i]);
      if (/^\s*(?:<!doctype\s+html|<html[\s>]|<head[\s>]|\{\s*"(?:error|message|code)")/i.test(head)) {
        throw Object.assign(Error(`${label}文件头无效（疑似错误页面/JSON）`), { stage: 'prepare', fatal: true });
      }
      return;
    }
    if (typeof raw.size === 'number' && raw.size <= 0) {
      throw Object.assign(Error(`${label}大小为 0 B`), { stage: 'prepare', fatal: true });
    }
  }

  function hasCloudDeliver(deliverer) {
    return typeof deliverer === 'function' || Boolean(deliverer && typeof deliverer.deliverRemoteUrl === 'function');
  }

  function invokeCloudDeliver(deliverer, taskObj, url, extra = {}) {
    if (typeof deliverer === 'function') return deliverer(taskObj, url, extra);
    if (deliverer && typeof deliverer.deliverRemoteUrl === 'function') {
      return deliverer.deliverRemoteUrl(taskObj, url, extra);
    }
    return Promise.resolve(null);
  }

  function createNanoBananaTasks(api, runner, sharedPool, opts = {}) {
    const DB = opts.db || root.BAMFlowDB;
    const cloudDeliver = hasCloudDeliver(opts.cloudDeliver) ? opts.cloudDeliver : null;
    const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    let settings = { running: false };
    let queueCache = null;
    let queueDirty = true;
    const active = new Map(); // taskId -> cookieStoreId
    const downloading = new Set();
    const workJobs = new Map();
    const pauseReq = new Set();
    const stopReq = new Set();
    const removeReq = new Set();
    let tickRunning = false;
    let tickRequested = false;
    let needsIdleSweep = false;
    let connected = false;
    let tickInterval = null;
    let cooldownTimer = null;
    let unregPlatform = null;
    let unregWake = null;

    const notify = () => sharedPool.notify?.();
    const lg = (lvl, stage, a, t, summary, detail) => sharedPool.log?.(lvl, stage, a, t, summary, detail);
    const meta = () => root.BAMPlatforms?.nanobanana;
    const within = (p, ms, what, stage = 'setup', onTimeout = null) => {
      let timer = null;
      return Promise.race([
        p,
        new Promise((_, rej) => {
          timer = setTimeout(() => {
            try { onTimeout?.(); } catch (_) {}
            rej(Object.assign(
              Error(`${what}超时（${Math.round(ms / 1000)} 秒）`),
              { stage, requeue: stage === 'setup', free: stage === 'setup' }
            ));
          }, ms);
          if (timer && typeof timer.unref === 'function') timer.unref();
        })
      ]).finally(() => { if (timer) clearTimeout(timer); });
    };

    const loaded = (async () => {
      try {
        await sharedPool.ready();
        const saved = await DB.get(NB_SETTINGS_KEY);
        if (saved && typeof saved === 'object') settings = { running: false, ...saved };
        const list = await DB.allNbTasks();
        const interrupted = [];
        for (const t of list) {
          if (t && ['running', 'resume', 'downloading'].includes(t.status)) {
            const mediaUrl = String(t.mediaUrl || t.videoUrl || '').trim();
            const hasMediaUrl = /^https:\/\//i.test(mediaUrl);
            const hasResumeHandle = Boolean(
              t.account && (t.remoteId || t.mediaId || (Array.isArray(t.genIds) && t.genIds.length))
            );
            if (hasMediaUrl) {
              // Phase 3 WAL: mediaUrl already known -> resume direct download/cloud upload (0 re-submit)
              t.status = 'resume';
              t.resumePhase = 'download';
              t.mediaUrl = mediaUrl;
              t.stage = '重启后继续下载/回传（0 重投）';
            } else if ((t.clicked || t.submittedAt > 0) && hasResumeHandle) {
              // Phase 2a WAL: deterministic mediaId/remoteId -> auto-resume download/poll (0 re-submit)
              t.status = 'resume';
              t.resumePhase = 'poll';
              t.stage = '重启后等待继续下载';
            } else if (t.submittedAt > 0) {
              // Phase 2b WAL: generation click already persisted without deterministic remoteId -> NEVER silently re-submit!
              t.status = 'crash_uncertain';
              t.uncertain = true;
              t.stage = '中断待确认';
              t.error = '任务提交后程序中断且未拿到图片编号，为防止重复扣费请确认后点击「重试」';
            } else if (t.clicked) {
              t.status = 'queued';
              t.clicked = false;
              t.account = null;
              t.stage = '重启中断且未拿到图片编号，自动重新排队';
            } else {
              t.status = 'queued';
              t.stage = '重启后自动重新排队';
            }
            t.updatedAt = now();
            interrupted.push(t);
          }
        }
        if (interrupted.length) await DB.putNbTasks(interrupted);
        queueCache = list;
        queueDirty = false;
      } catch (e) {
        console.warn('Nano Banana 初始化失败', e);
      }
    })();

    async function allTasks() {
      await loaded;
      if (!queueDirty && Array.isArray(queueCache)) return queueCache;
      queueCache = await DB.allNbTasks();
      queueDirty = false;
      return queueCache;
    }

    async function saveTask(task) {
      await DB.putNbTask(task);
      queueDirty = true;
      notify();
      return task;
    }

    async function updateTask(task, patch, msg) {
      Object.assign(task, patch, { updatedAt: now() });
      if (msg) {
        task.lastLog = new Date().toTimeString().slice(0, 8) + ' ' + msg;
        task.log = [...(task.log || []), task.lastLog].slice(-50);
      }
      await saveTask(task);
      return task;
    }

    function taskImages(task) {
      if (Array.isArray(task.imageIds) && task.imageIds.length) return task.imageIds.filter(Boolean).slice(0, 4);
      return [task.imageId, task.endImageId, task.image3Id, task.image4Id].filter(Boolean).slice(0, 4);
    }

    async function loadTaskAssets(task) {
      const ids = taskImages(task);
      const out = [];
      for (const id of ids) {
        const rec = await DB.getImage(id);
        if (!rec?.blob) throw Object.assign(Error('参考图片已丢失（请删掉重建）'), { stage: 'prepare', fatal: true });
        assertValidMediaBlob(rec.blob, '参考图片');
        const buf = await rec.blob.arrayBuffer();
        const bytes = new Uint8Array(buf);
        assertValidMediaBlob(bytes, '参考图片');
        const CHUNK = 0x8000;
        const parts = [];
        for (let i = 0; i < bytes.length; i += CHUNK) {
          parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK)));
        }
        const rawName = String(rec.name || 'image.png').trim() || 'image.png';
        const ext = (rawName.match(/\.[^.]+$/) || ['.png'])[0];
        const stem = rawName.replace(/\.[^.]+$/, '') || 'image';
        const upNonce = Math.random().toString(36).slice(2, 6);
        const uniqName = `${stem}-s${out.length + 1}-${String(task.id || '').slice(-6)}-${upNonce}${ext}`;
        out.push({
          id,
          name: uniqName,
          type: rec.type || rec.blob.type || 'image/png',
          base64: btoa(parts.join(''))
        });
      }
      return out;
    }

    function clearCooldownTimer() {
      if (cooldownTimer) {
        clearTimeout(cooldownTimer);
        cooldownTimer = null;
      }
    }

    function earliestAccountCooldownMs() {
      const accounts = sharedPool.getAccounts?.() || {};
      const nowMs = now();
      let soonest = 0;
      for (const a of Object.values(accounts)) {
        if (!a || !a.enabled) continue;
        if (a.status === 'unusual' && a.unusualUntil && a.unusualUntil > nowMs && a.unusualUntil - nowMs <= 6 * 3600000) {
          if (!soonest || a.unusualUntil < soonest) soonest = a.unusualUntil;
        }
        if (a.loginCooldownUntil && a.loginCooldownUntil > nowMs) {
          if (!soonest || a.loginCooldownUntil < soonest) soonest = a.loginCooldownUntil;
        }
      }
      return soonest;
    }

    function scheduleCooldownWake(targetMs) {
      clearCooldownTimer();
      if (!targetMs || !settings.running) return;
      const delay = Math.max(100, targetMs - now() + 100);
      cooldownTimer = setTimeout(() => {
        cooldownTimer = null;
        tick().catch(() => {});
      }, delay);
      cooldownTimer?.unref?.();
    }

    function canTakeAccount(id, a, task, nowMs, { ignoreAvoid = false } = {}) {
      if (!a || !a.enabled || a.busy) return false;
      if (a.status === 'unusual' && (!a.unusualUntil || nowMs >= a.unusualUntil || a.unusualUntil - nowMs > 6 * 3600000)) {
        Object.assign(a, { status: a.everLoggedIn ? 'ok' : 'unknown', unusualUntil: null, note: '' });
        sharedPool.saveAccounts?.();
      }
      if (a.status === 'attention' && a.checkedAt && nowMs - a.checkedAt > UNUSUAL_PAUSE) {
        Object.assign(a, { status: 'unknown', note: '' });
        sharedPool.saveAccounts?.();
      }
      if (['signedOut', 'unusual', 'attention', 'noAccess', 'loginFailed'].includes(a.status)) return false;
      if ((a.loginCooldownUntil && nowMs < a.loginCooldownUntil) || sharedPool.isLoginCooling?.(a)) return false;
      const knownMail = a.email || root.BAMContainerCoordinator?.getKnownEmail?.(id) || '';
      if (root.BAMGlobalScheduler?.isContainerBusy?.(id, knownMail)) return false;
      if (root.BAMContainerCoordinator?.isBusyElsewhere?.(id, knownMail, 'nanobanana')) return false;
      if (sharedPool.underSameIpCap && !sharedPool.underSameIpCap(a)) return false;
      if (!ignoreAvoid && task?.avoid && task.avoid.includes(id)) return false;
      const lastActivity = Math.max(a.lastNbUsed || 0, a.lastSubmitAt || 0, a.lastUsed || 0);
      if (nowMs - lastActivity < NB_ACCOUNT_GAP) return false;
      return true;
    }

    async function pickAccount(task) {
      const accounts = sharedPool.getAccounts();
      const nowMs = now();
      const hasVideoBacklog = await sharedPool.hasQueuedVideoTasks().catch(() => false);
      let entries = Object.entries(accounts).filter(([id, a]) => canTakeAccount(id, a, task, nowMs));
      if (!entries.length && Array.isArray(task?.avoid) && task.avoid.length) {
        const hasUntriedHealthy = Object.entries(accounts).some(([id, a]) =>
          a && a.enabled && !task.avoid.includes(id) &&
          !['signedOut', 'unusual', 'attention', 'noAccess', 'loginFailed'].includes(a.status) &&
          !(a.loginCooldownUntil && nowMs < a.loginCooldownUntil)
        );
        if (!hasUntriedHealthy) {
          entries = Object.entries(accounts).filter(([id, a]) => canTakeAccount(id, a, task, nowMs, { ignoreAvoid: true }));
        }
      }
      if (!entries.length) return null;
      const res = task?.settings?.resolution === '2k' ? '2k' : '720';
      const statusRank = a => (a.status === 'ok' || a.status === 'ready') ? 0 : 1;
      entries.sort(([idA, a], [idB, b]) => {
        const rDiff = statusRank(a) - statusRank(b);
        if (rDiff !== 0) return rDiff;
        if (res === '720' && hasVideoBacklog) {
          const lowA = sharedPool.ledger(a) < 6 ? 0 : 1;
          const lowB = sharedPool.ledger(b) < 6 ? 0 : 1;
          if (lowA !== lowB) return lowA - lowB;
        }
        return (a.lastNbUsed || 0) - (b.lastNbUsed || 0) || String(idA).localeCompare(String(idB));
      });
      return entries[0][0];
    }

    async function runOne(id, task, leaseInfo = null) {
      const leaseId = leaseInfo?.lease?.leaseId || '';
      let leaseHb = null;
      let leaseReleased = false;
      const releaseLease = () => {
        if (leaseReleased) return;
        leaseReleased = true;
        if (leaseHb) { clearInterval(leaseHb); leaseHb = null; }
        if (leaseId) {
          try { root.BAMGlobalScheduler?.release?.(leaseId); } catch (_) {}
          try { root.BAMGlobalScheduler?.requestPump?.('nanobanana:done'); } catch (_) {}
        }
      };
      needsIdleSweep = true;
      const accounts = sharedPool.getAccounts();
      const a = accounts[id];
      if (!a) {
        releaseLease();
        return;
      }

      let slotReleased = false;
      let projectReused = false;
      let timedOut = false;
      let result = { clicked: false, ok: false, error: '未执行' };
      let eventWriteChain = Promise.resolve();
      let lastCloudRes = null;

      try {
        leaseHb = leaseId && root.BAMGlobalScheduler?.renew
          ? setInterval(() => { try { root.BAMGlobalScheduler.renew(leaseId); } catch (_) {} }, 45_000)
          : null;
        leaseHb?.unref?.();
        try {
          a.busy = true;
          a.lastNbUsed = now();
          active.set(task.id, id);
          await sharedPool.saveAccounts();
          notify();

          const res = task.settings?.resolution === '2k' ? '2k' : '720';
          await updateTask(task, {
            status: 'running',
            stage: '准备打开账号',
            account: id,
            accountName: a.name || id,
            startedAt: task.clicked ? (task.startedAt || now()) : now(),
            error: ''
          }, `${a.name || id} 接管 Nano Banana 任务`);

          const images = await loadTaskAssets(task);
          const prep = await within(sharedPool.prepareProjectTab(id, task), 120000, '打开并准备 Flow 项目');
          const tab = prep.tab;
          if (leaseId && tab?.id != null) {
            root.BAMGlobalScheduler?.attachTab?.(leaseId, tab.id, { releaseOnClose: false });
          }
          projectReused = !!prep.reused;
          await updateTask(task, { stage: '配置参数与上传素材' });

          if (pauseReq.has(task.id) || stopReq.has(task.id) || removeReq.has(task.id)) {
            result = { clicked: false, ok: false, stage: 'prepare', paused: true, error: '已暂停' };
          } else {
            const batchDir = cleanName(task.batchName || 'NanoBanana');
            const fileStem = cleanName(task.productName || task.imageStem || task.id);
            const filename = `NanoBanana/${batchDir}/${fileStem}_${String(task.copy || 1).padStart(2, '0')}.png`;
            // ALWAYS set deterministic filename & task.file BEFORE cloudDeliver so GDrive never saves as ${task.id}.png
            task.filename = filename;
            if (!task.file) task.file = filename;
            const effDeliveryMode = String(
              task.deliveryMode ||
              (typeof opts.getDefaultDeliveryMode === 'function' ? opts.getDefaultDeliveryMode() : '') ||
              (task.remoteOwned ? 'cloud' : 'local')
            ).trim() || 'local';
            const wantCloud = hasCloudDeliver(cloudDeliver) && Boolean(
              effDeliveryMode === 'cloud' || effDeliveryMode === 'both' || task.remoteOwned || task.uploadToDrive || task.autoSendToReview
            );
            const cloudHook = wantCloud
              ? async (url, extra = {}) => {
                  const cr = await invokeCloudDeliver(cloudDeliver, {
                    ...task,
                    platform: 'nanobanana',
                    deliveryMode: effDeliveryMode,
                    filename,
                    file: task.file || filename
                  }, url, extra);
                  if (cr && typeof cr === 'object') lastCloudRes = cr;
                  return cr;
                }
              : null;
            const onDownloadReady = info => {
              // Do NOT release a.busy / lease here — prevents tab hijack & cap bypass during download/cloudDeliver!
              downloading.add(task.id);
              const patch = { status: 'downloading' };
              if (info?.mediaId) {
                task.mediaId = info.mediaId;
                patch.mediaId = info.mediaId;
                patch.remoteId = task.remoteId || info.mediaId;
              }
              if (info?.url && /^https:\/\//i.test(info.url)) {
                task.mediaUrl = info.url;
                patch.mediaUrl = info.url;
                patch.videoUrl = info.url;
              }
              eventWriteChain = eventWriteChain.then(() => updateTask(task, patch)).catch(() => {});
              notify();
            };

            const norm = meta()?.normalize || (s => s);
            const taskSettings = norm({ ...(task.settings || {}), imageCount: images.length });
            result = await within(runner.runJob({
              tabId: tab.id,
              cookieStoreId: id,
              settings: taskSettings,
              prompt: task.prompt,
              images,
              image: images[0] || null,
              endImage: images[1] || null,
              extraImages: images.slice(2),
              filename,
              cloudDeliver: cloudHook,
              onDownloadReady,
              stop: () => timedOut || pauseReq.has(task.id) || stopReq.has(task.id) || removeReq.has(task.id),
              abort: () => timedOut || stopReq.has(task.id) || removeReq.has(task.id)
            }, (text, patch = {}) => {
              const p = { ...(patch || {}) };
              if (p.stage === '下载中') p.status = 'downloading';
              if (/^准备完成|^已点击生成|^提交中/.test(String(text || '')) || p.stage === '生成中' || p.clicked) {
                if (!task.submittedAt) p.submittedAt = now();
              }
              if (p.stage === '生成中' && !task.clicked) {
                p.clicked = true;
                p.projectUrl = a.projectUrl;
                a.lastSubmitAt = now();
                sharedPool.saveAccounts();
              }
              if (p.mediaId && !task.remoteId) p.remoteId = p.mediaId;
              eventWriteChain = eventWriteChain.then(() => updateTask(task, p, text)).catch(() => {});
            }), 12 * 60000, 'Nano Banana 生图', 'generate', () => {
              timedOut = true;
              stopReq.add(task.id);
            });
          }
        } catch (e) {
          result = {
            clicked: false,
            ok: false,
            stage: e.requeue ? 'setup' : (e.stage || 'setup'),
            error: String(e && e.message || e),
            requeue: e.requeue,
            free: e.free,
            fatal: e.fatal
          };
        } finally {
          await eventWriteChain.catch(() => {});
        }

        if ((projectReused || result.unusual) && !result.ok && !slotReleased) {
          await sharedPool.resetProject?.(id);
        }

        if (result.needsHuman) {
          await sharedPool.markHumanNeeded(id, result.human);
          result.requeue = true;
          result.free = true;
        }

        if (removeReq.has(task.id)) {
          await DB.deleteNbTask(task.id);
          queueDirty = true;
          return;
        }
        if (stopReq.has(task.id) && !timedOut) {
          await updateTask(task, { status: 'failed', stage: '已手动停止', error: '已手动停止' }, '已手动停止');
          return;
        }
        if (pauseReq.has(task.id) && !result.clicked) {
          pauseReq.delete(task.id);
          await updateTask(task, { status: 'paused', submittedAt: 0, startedAt: null, stage: '已暂停', account: null, accountName: '', error: '' }, '已暂停');
          return;
        }
        if (result.unusual) {
          // Always clear poisoned projectUrl even on newly created projects so failed cards never stay in DOM
          a.projectUrl = '';
          a.projectReuseCount = 0;
          a.projectUseCount = 0;
          await sharedPool.saveAccounts?.();
          await sharedPool.resetProject?.(id);
          sharedPool.restUnusual(id, 'Nano Banana 拒绝生图（异常活动）');
          const unusualAccounts = [...new Set([...(task.unusualAccounts || []), id])];
          if (unusualAccounts.length >= 2) {
            const stopMsg = '连续 2 个不同账号触发异常/拒单，疑似提示词触发风控，已止损暂停以保护其余账号';
            lg('warn', 'nb-unusual-stop', a, task, stopMsg, result.error || '');
            await updateTask(task, {
              status: 'failed',
              stage: '失败（风控止损）',
              clicked: false,
              submittedAt: 0,
              mediaId: null,
              genIds: null,
              account: null,
              accountName: '',
              unusualAccounts,
              error: stopMsg
            }, stopMsg);
            return;
          }
          lg('warn', 'nb-unusual-rotate', a, task, `换账号重新排队：${a.name || id} 被 Flow 拒绝（异常活动）`, result.error || '');
          await updateTask(task, {
            status: 'queued',
            startedAt: null,
            stage: `换账号重新排队：${a.name || id} 被 Flow 拒绝（异常活动）`,
            clicked: false,
            submittedAt: 0,
            mediaId: null,
            genIds: null,
            account: null,
            accountName: '',
            unusualAccounts,
            avoid: [...new Set([...(task.avoid || []), id])]
          }, result.error + '，换账号');
          return;
        }
        if (result.ok) {
          const effDeliveryMode = String(
            task.deliveryMode ||
            (typeof opts.getDefaultDeliveryMode === 'function' ? opts.getDefaultDeliveryMode() : '') ||
            (task.remoteOwned ? 'cloud' : 'local')
          ).trim() || 'local';
          const localFile = String(result.file || '').trim();
          const cloudUrl = result.cloudVideoUrl || lastCloudRes?.cloudVideoUrl || '';
          const driveView = result.driveViewUrl || lastCloudRes?.driveViewUrl || '';
          const cloudSucceeded = Boolean(cloudUrl || driveView || lastCloudRes?.handled || lastCloudRes?.ok);
          if (!result.cloudOnly && result.bytes !== undefined && Number(result.bytes) <= 0) {
            await updateTask(task, {
              status: 'failed',
              stage: '交付校验失败',
              error: '下载的图片大小为 0 B，拒绝标记完成'
            }, '下载图片 0 B');
            return;
          }
          if (effDeliveryMode === 'cloud' && hasCloudDeliver(cloudDeliver) && !cloudSucceeded && !result.cloudOnly) {
            await updateTask(task, {
              status: 'failed',
              stage: '云端投递失败',
              error: lastCloudRes?.error || '仅云端模式下云端上传失败，未标记完成'
            }, '云端投递失败');
            return;
          }
          if (!result.cloudOnly && !localFile && !cloudSucceeded) {
            await updateTask(task, {
              status: 'failed',
              stage: '交付失败',
              error: '本地与云端均未产生有效输出，未标记完成'
            }, '交付失败');
            return;
          }
          const alignedExtMatch = localFile.match(/\.(png|jpe?g|webp)$/i);
          const alignedExt = alignedExtMatch ? (alignedExtMatch[0].toLowerCase() === '.jpeg' ? '.jpg' : alignedExtMatch[0].toLowerCase()) : '';
          const alignedFilename = alignedExt && task.filename
            ? task.filename.replace(/\.[^.]+$/i, alignedExt)
            : task.filename;
          await updateTask(task, {
            status: 'done',
            stage: '完成',
            clicked: true,
            doneAt: task.doneAt > 0 ? task.doneAt : now(),
            mediaId: result.mediaId || task.mediaId || null,
            remoteId: result.mediaId || task.remoteId || task.mediaId || null,
            ...(alignedFilename ? { filename: alignedFilename } : {}),
            file: localFile,
            cloudOnly: !!result.cloudOnly,
            cloudVideoUrl: cloudUrl,
            driveViewUrl: driveView,
            videoUrl: result.url || null,
            mediaUrl: result.url || task.mediaUrl || null,
            cost: result.cost ?? (task.settings?.resolution === '720' ? 0 : null),
            error: ''
          }, result.cloudOnly ? '已云端直达' : ('已保存 ' + localFile));
          return;
        }
        const nbHasRefImgs = Boolean(task.imageId || (Array.isArray(task.imageIds) && task.imageIds.length) || (Array.isArray(task.images) && task.images.length) || (Array.isArray(task.refImages) && task.refImages.length));
        const nbPolicyDiag = (!result.upgradeRequired && !result.unusual)
          ? (root.BAMPolicyGuard?.diagnosePolicyBlock
              ? root.BAMPolicyGuard.diagnosePolicyBlock({
                  platform: 'nanobanana',
                  error: result.error || '',
                  code: result.code || '',
                  errorCode: result.errorCode || '',
                  policyCode: result.policyCode || '',
                  errorClass: result.errorClass || '',
                  policy: result.policy === true,
                  explicitPolicy: result.policy === true || result.errorClass === 'policy',
                  rawReason: result.error || '',
                  hasRefImages: nbHasRefImgs
                })
              : (result.policy
                  ? {
                      isPolicyBlock: true,
                      policyKind: 'prompt_safety',
                      badgeLabel: '敏感内容审核拦截',
                      accountPenalty: false,
                      allowAccountFailover: false,
                      pointsCharged: false,
                      canRetryDropImages: false,
                      remediationHint: '触发 Nano Banana 内容安全审核拦截（未伤账号、不扣配额）。请点击「改词重投」或更换参考图后再试。'
                    }
                  : { isPolicyBlock: false }))
          : { isPolicyBlock: false };
        if (nbPolicyDiag?.isPolicyBlock) {
          await updateTask(task, {
            status: 'failed',
            stage: `失败（${nbPolicyDiag.badgeLabel}）`,
            policy: true,
            policyBlocked: true,
            policyKind: nbPolicyDiag.policyKind,
            policyBadge: nbPolicyDiag.badgeLabel,
            remediationHint: nbPolicyDiag.remediationHint,
            pointsCharged: false,
            retryableByAi: false,
            clicked: !!result.clicked,
            error: result.error || nbPolicyDiag.badgeLabel
          }, `内容政策拦截（未伤账号）：${result.error || nbPolicyDiag.badgeLabel}`);
          return;
        }
        if (result.upgradeRequired || result.policy || result.fatal) {
          await updateTask(task, {
            status: 'failed',
            stage: '失败',
            policy: !!result.policy,
            clicked: !!result.clicked,
            error: result.error || '不可重试错误'
          }, result.error);
          return;
        }
        const freeRetries = (task.freeRetries || 0) + (result.free && !result.clicked ? 1 : 0);
        const attempts = (task.attempts || 0) + (result.clicked || result.free ? 0 : 1);
        if (result.clicked && result.mediaId) {
          lg('warn', 'nb-download', a, task, `下载未完成：${result.error || ''}`);
          await updateTask(task, {
            status: 'resume',
            stage: '下载未完成，自动重试下载',
            clicked: true,
            mediaId: result.mediaId,
            remoteId: result.mediaId,
            genIds: result.genIds || task.genIds || null,
            error: result.error || ''
          }, '下载未完成，自动重试下载：' + result.error);
        } else if (result.clicked && (task.regens || 0) < MAX_REGENS && !result.mediaId) {
          await updateTask(task, {
            status: 'queued',
            stage: '自动重试：' + result.error,
            clicked: false,
            submittedAt: 0,
            regens: (task.regens || 0) + 1,
            genIds: null,
            avoid: [...new Set([...(task.avoid || []), id])],
            account: null,
            accountName: ''
          }, '生图未成功，换账号自动重试：' + result.error);
        } else if (result.clicked) {
          await updateTask(task, {
            status: 'failed',
            stage: '失败',
            clicked: true,
            unknown: !!result.unknown,
            genIds: result.genIds || task.genIds || null,
            error: result.error
          }, result.error);
        } else if ((result.requeue && freeRetries <= MAX_FREE_REQUEUES) || (!result.free && attempts < MAX_PREP_ATTEMPTS)) {
          await updateTask(task, {
            status: 'queued',
            startedAt: null,
            submittedAt: 0,
            stage: `自动重试（第 ${(result.free ? freeRetries : attempts) + 1} 次）：${result.error}`,
            attempts,
            freeRetries,
            avoid: (result.free && freeRetries < 2 && !result.needsHuman) ? task.avoid : [...new Set([...(task.avoid || []), id])],
            account: null,
            accountName: ''
          }, '未提交，换账号自动重试：' + result.error);
        } else {
          await updateTask(task, {
            status: 'failed',
            stage: '失败',
            attempts,
            freeRetries,
            error: '多次准备失败：' + result.error
          }, result.error);
        }
      } finally {
        pauseReq.delete(task.id);
        stopReq.delete(task.id);
        removeReq.delete(task.id);
        workJobs.delete(task.id);
        downloading.delete(task.id);
        if (!slotReleased) {
          active.delete(task.id);
          await sharedPool.releaseAccount(id);
          releaseLease();
          notify();
        } else {
          releaseLease();
        }
        sharedPool.wakeAll?.();
      }
    }

    async function resumeDownload(task) {
      needsIdleSweep = true;
      const accounts = sharedPool.getAccounts();
      const a = task.account ? accounts[task.account] : null;
      const directMediaUrl = String(task.mediaUrl || task.videoUrl || '').trim();
      const hasDirectUrl = task.resumePhase === 'download' && /^https:\/\//i.test(directMediaUrl);
      if (!hasDirectUrl && (!task.account || !(task.mediaId || task.remoteId) || !a)) {
        if ((task.regens || 0) < MAX_REGENS) {
          await updateTask(task, {
            status: 'queued',
            clicked: false,
            submittedAt: 0,
            account: null,
            regens: (task.regens || 0) + 1,
            stage: '缺少图片编号或原账号不可用，自动重新排队'
          }, '缺少图片编号或原账号不可用，自动重新排队');
        } else {
          await updateTask(task, {
            status: 'failed',
            stage: '失败',
            error: '重启中断且未获取到图片编号，请重新生成'
          }, '重启中断且未获取到图片编号，请重新生成');
        }
        return false;
      }
      if (a && a.busy) return false;
      const knownMail = a?.email || root.BAMContainerCoordinator?.getKnownEmail?.(task.account) || '';
      if (task.account && root.BAMGlobalScheduler?.isContainerBusy?.(task.account, knownMail)) return false;
      const lr = task.account ? root.BAMGlobalScheduler?.tryAcquire?.({
        platformId: 'nanobanana',
        containerId: task.account,
        emailKey: knownMail,
        taskId: task.id,
        kind: 'task',
        bypassStagger: true
      }) : null;
      if (lr && !lr.ok) return false;
      const leaseId = lr?.lease?.leaseId || '';
      let leaseHb = null;
      try {
        leaseHb = leaseId && root.BAMGlobalScheduler?.renew
          ? setInterval(() => { try { root.BAMGlobalScheduler.renew(leaseId); } catch (_) {} }, 45_000)
          : null;
        leaseHb?.unref?.();
        if (a) a.busy = true;
        active.set(task.id, task.account || '');
        if (a) await sharedPool.saveAccounts();
        notify();
        const batchDir = cleanName(task.batchName || 'NanoBanana');
        const fileStem = cleanName(task.productName || task.imageStem || task.id);
        const filename = task.filename || `NanoBanana/${batchDir}/${fileStem}_${String(task.copy || 1).padStart(2, '0')}.png`;
        task.filename = filename;
        if (!task.file) task.file = filename;
        const effDeliveryMode = String(
          task.deliveryMode ||
          (typeof opts.getDefaultDeliveryMode === 'function' ? opts.getDefaultDeliveryMode() : '') ||
          (task.remoteOwned ? 'cloud' : 'local')
        ).trim() || 'local';
        const wantCloud = hasCloudDeliver(cloudDeliver) && Boolean(
          effDeliveryMode === 'cloud' || effDeliveryMode === 'both' || task.remoteOwned || task.uploadToDrive || task.autoSendToReview
        );
        const cloudHook = wantCloud
          ? (url, extra = {}) => invokeCloudDeliver(cloudDeliver, {
              ...task,
              platform: 'nanobanana',
              deliveryMode: effDeliveryMode,
              filename,
              file: task.file || filename
            }, url, extra)
          : null;

        // Phase 3 WAL: direct mediaUrl download / cloud upload without re-generating
        if (hasDirectUrl) {
          await updateTask(task, { stage: '重启后直接下载/云端回传…' });
          let cloudRes = null;
          if (cloudHook) {
            cloudRes = await cloudHook(directMediaUrl).catch(() => null);
          }
          let localFile = '';
          let finalFilename = filename;
          if (!(cloudRes && cloudRes.handled && cloudRes.skipLocalDownload) && typeof api?.downloads?.download === 'function') {
            if (typeof runner?.downloadUrlDirect === 'function') {
              const saved = await runner.downloadUrlDirect(directMediaUrl, filename, task.account || undefined);
              if (saved?.ok) {
                localFile = saved.file || filename;
                const extHit = localFile.match(/\.(png|jpe?g|webp)$/i);
                if (extHit) {
                  const normExt = extHit[0].toLowerCase() === '.jpeg' ? '.jpg' : extHit[0].toLowerCase();
                  finalFilename = filename.replace(/\.[^.]+$/i, normExt);
                }
              }
            } else {
              let targetFilename = filename;
              if (typeof fetch === 'function') {
                try {
                  const resp = await fetch(directMediaUrl, { headers: { Range: 'bytes=0-63' } }).catch(() => null);
                  if (resp && (resp.ok || resp.status === 206)) {
                    const buf = typeof resp.arrayBuffer === 'function' ? await resp.arrayBuffer().catch(() => null) : null;
                    let ext = '';
                    if (buf) {
                      const u8 = new Uint8Array(buf);
                      if (u8.byteLength >= 4 && u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) ext = '.jpg';
                      else if (u8.byteLength >= 4 && u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47) ext = '.png';
                      else if (u8.byteLength >= 12 && u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46 && u8[8] === 0x57 && u8[9] === 0x45 && u8[10] === 0x42 && u8[11] === 0x50) ext = '.webp';
                    }
                    if (!ext) {
                      const ct = String(resp.headers?.get?.('content-type') || '').split(';')[0].trim().toLowerCase();
                      if (ct === 'image/jpeg' || ct === 'image/jpg') ext = '.jpg';
                      else if (ct === 'image/webp') ext = '.webp';
                      else if (ct === 'image/png') ext = '.png';
                    }
                    if (ext) {
                      targetFilename = /\.(png|jpe?g|webp)$/i.test(filename) ? filename.replace(/\.[^.]+$/i, ext) : (filename + ext);
                    }
                  }
                } catch (_) {}
              }
              await api.downloads.download({
                url: directMediaUrl,
                filename: targetFilename,
                ...(task.account ? { cookieStoreId: task.account } : {}),
                conflictAction: 'uniquify',
                saveAs: false
              });
              localFile = targetFilename;
              finalFilename = targetFilename;
            }
          }
          const cloudUrl = cloudRes?.cloudVideoUrl || task.cloudVideoUrl || '';
          const driveView = cloudRes?.driveViewUrl || task.driveViewUrl || '';
          if (localFile || cloudUrl || driveView || cloudRes?.handled) {
            await updateTask(task, {
              status: 'done',
              stage: '完成',
              doneAt: task.doneAt > 0 ? task.doneAt : now(),
              filename: finalFilename,
              file: localFile,
              cloudOnly: Boolean(!localFile && (cloudUrl || driveView || cloudRes?.handled)),
              cloudVideoUrl: cloudUrl,
              driveViewUrl: driveView,
              videoUrl: directMediaUrl,
              mediaUrl: directMediaUrl,
              error: ''
            }, '重启续传成功');
            return true;
          }
        }

        await updateTask(task, { stage: '正在重新下载…' });
        const tab = await within(sharedPool.openExistingProjectTab(task.account, task.projectUrl), 90000, '打开原项目', 'download');
        if (leaseId && tab?.id != null) {
          root.BAMGlobalScheduler?.attachTab?.(leaseId, tab.id, { releaseOnClose: false });
        }
        const dl = await within(runner.redownload({
          tabId: tab.id,
          cookieStoreId: task.account,
          mediaId: task.mediaId || task.remoteId,
          mediaIds: task.genIds,
          filename,
          resolution: task.settings?.resolution || '720',
          cloudDeliver: cloudHook
        }), 270000, '重新下载图片', 'download');
        if (dl.ok) {
          await updateTask(task, {
            status: 'done',
            stage: '完成',
            doneAt: task.doneAt > 0 ? task.doneAt : now(),
            file: dl.file || '',
            cloudOnly: !!dl.cloudOnly,
            cloudVideoUrl: dl.cloudVideoUrl || '',
            videoUrl: dl.url || null,
            mediaUrl: dl.url || task.mediaUrl || null,
            error: ''
          }, '重试下载成功');
          return true;
        }
        lg('warn', 'nb-redownload', a, task, `重试下载失败：${dl.error || ''}`);
        const resumeTries = (task.resumeTries || 0) + 1;
        const fatalDl = !!dl.upgradeRequired || /高清重塑失败|不支持 2K/.test(dl.error || '');
        if (!fatalDl && resumeTries < 3) {
          await updateTask(task, {
            status: 'resume',
            resumeTries,
            stage: `下载重试中（${resumeTries}/3）：${dl.error || ''}`,
            error: dl.error || ''
          }, `下载重试（${resumeTries}/3）：${dl.error || ''}`);
        } else {
          await updateTask(task, {
            status: 'failed',
            resumeTries,
            stage: '失败',
            error: dl.error || '重试下载失败'
          }, dl.error || '重试下载失败');
        }
      } catch (e) {
        const msg = String(e && e.message || e);
        const resumeTries = (task.resumeTries || 0) + 1;
        if (resumeTries < 3) {
          await updateTask(task, {
            status: 'resume',
            resumeTries,
            stage: `打开原项目重试（${resumeTries}/3）：${msg}`,
            error: msg
          }, `打开原项目重试（${resumeTries}/3）：${msg}`);
        } else {
          await updateTask(task, {
            status: 'failed',
            resumeTries,
            stage: '失败',
            error: msg
          });
        }
      } finally {
        active.delete(task.id);
        if (task.account) await sharedPool.releaseAccount(task.account);
        if (leaseHb) clearInterval(leaseHb);
        if (leaseId) {
          try { root.BAMGlobalScheduler?.release?.(leaseId); } catch (_) {}
          try { root.BAMGlobalScheduler?.requestPump?.('nanobanana:resumeDone'); } catch (_) {}
        }
        notify();
        sharedPool.wakeAll?.();
      }
      return false;
    }

    const bypassGlobalLaunchGate = opts.startGapMinMs === 0 && opts.startGapMaxMs === 0;
    let tickWakeTimer = null;
    function scheduleTickWakeup(delayMs) {
      const wait = Math.max(200, Math.min(30000, Number(delayMs) || 1000));
      if (tickWakeTimer) clearTimeout(tickWakeTimer);
      tickWakeTimer = setTimeout(() => {
        tickWakeTimer = null;
        tick().catch(() => {});
      }, wait);
      if (tickWakeTimer && typeof tickWakeTimer.unref === 'function') tickWakeTimer.unref();
    }

    function stopTickInterval() {
      if (tickInterval) {
        clearInterval(tickInterval);
        tickInterval = null;
      }
    }

    function ensureTickInterval() {
      if (tickInterval) return;
      tickInterval = setInterval(() => { tick().catch(() => {}); }, 3500);
      tickInterval?.unref?.();
    }

    async function tick() {
      if (tickRunning) { tickRequested = true; return; }
      tickRunning = true;
      try {
        do {
          tickRequested = false;
          await loaded;
          if (!settings.running) {
            stopTickInterval();
            clearCooldownTimer();
            if (active.size === 0 && downloading.size === 0 && workJobs.size === 0 && needsIdleSweep) {
              const poolAccounts = sharedPool?.getAccounts?.() || {};
              const poolBusy = (typeof sharedPool?.hasBusyAccounts === 'function' && sharedPool.hasBusyAccounts())
                || Object.values(poolAccounts).some(a => a && a.busy);
              if (!poolBusy) {
                needsIdleSweep = false;
                await Promise.resolve(sharedPool?.closeIdleTabs?.()).catch(() => {});
                await Promise.resolve(sharedPool?.sweepMarkedTabs?.(true)).catch(() => {});
              }
            }
            continue;
          }
          const list = await allTasks();
          if (!settings.running) continue;
          const resumeList = list.filter(t => t && t.status === 'resume');
          for (const rt of resumeList) {
            if (!settings.running) break;
            if (active.has(rt.id) || workJobs.has(rt.id)) continue;
            if (sharedPool.globalBusyCount() >= sharedPool.cap() || active.size + downloading.size >= sharedPool.cap()) break;
            const job = resumeDownload(rt).finally(() => workJobs.delete(rt.id));
            workJobs.set(rt.id, job);
          }

          const queued = list.filter(t => t && t.status === 'queued').sort((x, y) => (x.seq || 0) - (y.seq || 0));
          if (!sharedPool.isBreakerOpen?.()) {
            for (const task of queued) {
              if (!settings.running) break;
              if (sharedPool.isBreakerOpen?.()) break;
              if (active.has(task.id) || workJobs.has(task.id)) continue;
              if (sharedPool.globalBusyCount() >= sharedPool.cap() || active.size + downloading.size >= sharedPool.cap()) break;
              const accId = await pickAccount(task);
              if (!settings.running || sharedPool.isBreakerOpen?.()) break;
              if (!accId) continue; // avoid HoL blocking if this task's avoid set excludes free accounts
              if (sharedPool.globalBusyCount() >= sharedPool.cap() || active.size + downloading.size >= sharedPool.cap()) break;
              const accObj = sharedPool.getAccounts?.()?.[accId];
              const knownMail = accObj?.email || root.BAMContainerCoordinator?.getKnownEmail?.(accId) || '';
              let lr = null;
              if (typeof root.BAMGlobalScheduler?.tryAcquire === 'function') {
                lr = root.BAMGlobalScheduler.tryAcquire({
                  platformId: 'nanobanana',
                  containerId: accId,
                  emailKey: knownMail,
                  taskId: task.id,
                  kind: 'task',
                  bypassStagger: bypassGlobalLaunchGate
                });
                if (lr && !lr.ok) {
                  if (lr.reason === 'container_busy' || lr.reason === 'email_busy') continue;
                  if (lr.retryAfterMs > 0) scheduleTickWakeup(lr.retryAfterMs + 80);
                  break;
                }
              } else {
                if (!bypassGlobalLaunchGate && typeof sharedPool?.canLaunchNow === 'function' && !sharedPool.canLaunchNow()) {
                  const waitMs = typeof sharedPool.msUntilNextLaunch === 'function' ? sharedPool.msUntilNextLaunch() : 500;
                  if (waitMs > 0) scheduleTickWakeup(waitMs + 80);
                  break;
                }
                sharedPool?.markLaunched?.('nanobanana');
              }
              const job = runOne(accId, task, lr).finally(() => workJobs.delete(task.id));
              workJobs.set(task.id, job);
            }
          }

          const hasWork = active.size > 0 || downloading.size > 0 || workJobs.size > 0 || resumeList.length > 0 || queued.length > 0;
          if (hasWork) {
            needsIdleSweep = true;
            if (active.size > 0 || downloading.size > 0 || workJobs.size > 0) {
              ensureTickInterval();
            } else {
              // No active jobs, only queued/resume waiting on cooldown or cap -> zero-timer sleep + single cooldown timeout!
              stopTickInterval();
              const soonestCd = earliestAccountCooldownMs();
              if (soonestCd > now()) scheduleCooldownWake(soonestCd);
              else clearCooldownTimer();
            }
          } else {
            // Idle Zero-Timer Sleep: clear all intervals and cooldown timers to 0!
            stopTickInterval();
            clearCooldownTimer();
            if (needsIdleSweep) {
              const poolAccounts = sharedPool?.getAccounts?.() || {};
              const poolBusy = (typeof sharedPool?.hasBusyAccounts === 'function' && sharedPool.hasBusyAccounts())
                || Object.values(poolAccounts).some(a => a && a.busy);
              if (!poolBusy) {
                needsIdleSweep = false;
                await Promise.resolve(sharedPool?.closeIdleTabs?.()).catch(() => {});
                await Promise.resolve(sharedPool?.sweepMarkedTabs?.(true)).catch(() => {});
              }
            }
          }
        } while (tickRequested);
      } finally {
        tickRunning = false;
      }
    }

    function connect() {
      if (connected) return;
      connected = true;
      if (typeof root.BAMGlobalScheduler?.registerPlatform === 'function') {
        unregPlatform = root.BAMGlobalScheduler.registerPlatform({
          id: 'nanobanana',
          priority: 1,
          costWeight: 1,
          isEnabled: () => !!settings.running,
          hasPendingWork: () => Array.isArray(queueCache) && queueCache.some(t => t && (t.status === 'queued' || t.status === 'resume')),
          nextRetryAt: () => earliestAccountCooldownMs(),
          onWake: () => { tick().catch(() => {}); }
        });
      }
      if (typeof root.BAMGlobalScheduler?.registerWake === 'function') {
        unregWake = root.BAMGlobalScheduler.registerWake('nanobanana', () => { tick().catch(() => {}); });
      } else {
        sharedPool.registerWake?.(() => { tick().catch(() => {}); });
      }
      // Event-driven startup: no permanent 3.5s setInterval when idle!
      tick().catch(() => {});
    }

    function disconnect() {
      connected = false;
      stopTickInterval();
      clearCooldownTimer();
      if (tickWakeTimer) { clearTimeout(tickWakeTimer); tickWakeTimer = null; }
      try { unregPlatform?.(); } catch (_) {}
      unregPlatform = null;
      try { unregWake?.(); } catch (_) {}
      unregWake = null;
    }

    async function createTasksFromAdd(msg = {}) {
      await loaded;
      const existing = await allTasks();
      let seq = existing.reduce((m, t) => Math.max(m, t.seq || 0), 0);
      const batchId = msg.batchId || ('nb_b_' + uid().slice(3));
      const batchName = String(msg.batchName || '').trim() || 'Nano Banana';
      const normFn = meta()?.normalize || (s => s);
      const baseSettings = normFn(msg.settings || {});
      const inheritedMode = typeof opts.getDefaultDeliveryMode === 'function'
        ? String(opts.getDefaultDeliveryMode() || '').trim()
        : '';
      const created = [];

      const pushTask = (product, prodIndex, seg, segIndex, copyIdx, totalCopies, overridePrompt, overrideVersion) => {
        const imgIds = Array.isArray(seg.imageIds) && seg.imageIds.length
          ? seg.imageIds.filter(Boolean).slice(0, 4)
          : [seg.imageId, seg.endImageId, seg.image3Id, seg.image4Id].filter(Boolean).slice(0, 4);
        const segOverrides = {};
        for (const k of ['model', 'aspect', 'resolution']) if (seg[k]) segOverrides[k] = seg[k];
        const tSettings = { ...normFn({ ...baseSettings, ...(seg.settings || {}), ...segOverrides, imageCount: imgIds.length }), count: 'x1', copies: 1 };
        const prompt = String(overridePrompt ?? seg.prompt ?? '').trim();
        const effDeliveryMode = String(
          seg.deliveryMode || product.deliveryMode || msg.deliveryMode || inheritedMode || (msg.remoteOwned ? 'cloud' : 'local')
        ).trim();
        const t = {
          id: uid(),
          platform: 'nanobanana',
          seq: ++seq,
          batchId,
          batchName,
          productId: product.id || ('nb_p_' + batchId + '_' + prodIndex),
          productNo: product.no || (prodIndex + 1),
          productName: product.name || seg.name || `图片_${prodIndex + 1}`,
          segNo: segIndex + 1,
          segmentName: seg.name || `图${segIndex + 1}`,
          copy: copyIdx,
          copies: totalCopies,
          version: overrideVersion || 1,
          prompt,
          imageId: imgIds[0] || null,
          imageName: seg.imageName || (imgIds.length ? `${imgIds.length}张参考图` : '文生图'),
          endImageId: imgIds[1] || null,
          image3Id: imgIds[2] || null,
          image4Id: imgIds[3] || null,
          imageIds: imgIds,
          settings: tSettings,
          deliveryMode: effDeliveryMode,
          remoteOwned: !!msg.remoteOwned,
          status: 'queued',
          stage: '排队中',
          createdAt: now(),
          updatedAt: now()
        };
        created.push(t);
      };

      const products = Array.isArray(msg.products) ? msg.products : [];
      products.forEach((p, pi) => {
        const segs = Array.isArray(p.segments) ? p.segments : [];
        segs.forEach((seg, si) => {
          const copies = Math.max(1, Math.min(4, Number(seg.copies) || Number(baseSettings.copies) || 1));
          for (let c = 1; c <= copies; c++) {
            pushTask(p, pi, seg, si, c, copies);
          }
        });
      });

      for (const r of (msg.redo || [])) {
        const orig = await DB.getNbTask(r.of).catch(() => null);
        const imgIds = Array.isArray(r.imageIds) && r.imageIds.length
          ? r.imageIds.filter(Boolean).slice(0, 4)
          : [r.imageId, r.endImageId, r.image3Id, r.image4Id].filter(Boolean).slice(0, 4);
        const seg = {
          name: orig?.segmentName || r.productName || '重新生成',
          prompt: r.prompt !== undefined ? r.prompt : (orig?.prompt || ''),
          imageIds: imgIds.length ? imgIds : (orig?.imageIds || []),
          imageName: r.imageName || orig?.imageName || '',
          deliveryMode: String(r.deliveryMode || msg.deliveryMode || inheritedMode || orig?.deliveryMode || '').trim(),
          settings: { ...(orig?.settings || baseSettings), ...(r.settings || {}), ...(r.model ? { model: r.model } : {}), ...(r.aspect ? { aspect: r.aspect } : {}), ...(r.resolution ? { resolution: r.resolution } : {}) }
        };
        pushTask(
          { id: orig?.productId || ('nb_p_' + Date.now().toString(36)), no: orig?.productNo || 1, name: orig?.productName || r.productName || '重做图片' },
          0,
          seg,
          (orig?.segNo || 1) - 1,
          orig?.copy || 1,
          orig?.copies || 1,
          seg.prompt,
          (orig?.version || 1) + 1
        );
      }

      if (created.length) {
        needsIdleSweep = true;
        await DB.putNbTasks(created);
        queueDirty = true;
        notify();
        tick().catch(() => {});
      }
      return { added: created.length, batchId, taskIds: created.map(t => t.id) };
    }

    async function dispatch(msg = {}) {
      await loaded;
      const op = msg.op;
      if (op === 'state') {
        const tasks = await allTasks();
        return { running: !!settings.running, tasks };
      }
      if (op === 'setRunning') {
        settings.running = !!msg.running;
        if (!settings.running) {
          stopTickInterval();
          clearCooldownTimer();
          if (tickWakeTimer) { clearTimeout(tickWakeTimer); tickWakeTimer = null; }
          try { root.BAMGlobalScheduler?.notifyPause?.(); } catch (_) {}
        }
        await DB.set(NB_SETTINGS_KEY, settings);
        notify();
        if (settings.running) tick().catch(() => {});
        return { running: settings.running };
      }
      if (op === 'add') {
        return createTasksFromAdd(msg);
      }
      if (op === 'pause') {
        const t = await DB.getNbTask(msg.id);
        if (!t) throw Error('任务不存在');
        if (t.status === 'queued') {
          await updateTask(t, { status: 'paused', stage: '已暂停' }, '已暂停');
          return 'paused';
        }
        pauseReq.add(t.id);
        await updateTask(t, { stage: '暂停中…' });
        return 'pending';
      }
      if (op === 'unpause') {
        const t = await DB.getNbTask(msg.id);
        if (!t) throw Error('任务不存在');
        pauseReq.delete(t.id);
        if (t.status === 'paused') {
          await updateTask(t, { status: 'queued', startedAt: null, stage: '排队中' }, '继续排队');
          tick().catch(() => {});
        }
        return { ok: true };
      }
      if (op === 'cancel') {
        const t = await DB.getNbTask(msg.id);
        if (!t) return { ok: true };
        if (t.status === 'queued' || t.status === 'paused') {
          await updateTask(t, { status: 'failed', stage: '已取消', error: '已手动取消' }, '已手动取消');
          return { ok: true };
        }
        stopReq.add(t.id);
        await updateTask(t, { stage: '停止中…' });
        return { ok: true };
      }
      if (op === 'retry') {
        const t = await DB.getNbTask(msg.id);
        if (!t) throw Error('任务不存在');
        const imgPatch = msg.dropImages === true ? { imageId: null, imageIds: [], images: [], refImages: [], imageName: '' } : {};
        await updateTask(t, {
          ...imgPatch,
          status: 'queued',
          startedAt: null,
          stage: msg.dropImages === true ? '去图重投排队中' : '重新排队',
          clicked: false,
          submittedAt: 0,
          uncertain: false,
          resumePhase: '',
          policy: false,
          policyBlocked: false,
          policyKind: '',
          policyBadge: '',
          remediationHint: '',
          error: '',
          attempts: 0,
          freeRetries: 0,
          regens: 0,
          resumeTries: 0,
          unusualAccounts: [],
          avoid: [],
          account: null,
          accountName: ''
        }, msg.dropImages === true ? '去图重投' : '手动重试');
        tick().catch(() => {});
        return { ok: true };
      }
      if (op === 'dropImagesAndRetry') {
        const t = await DB.getNbTask(msg.id);
        if (!t) throw Error('任务不存在');
        await updateTask(t, {
          imageId: null,
          imageIds: [],
          images: [],
          refImages: [],
          imageName: '',
          status: 'queued',
          startedAt: null,
          stage: '去图重投排队中',
          clicked: false,
          submittedAt: 0,
          uncertain: false,
          resumePhase: '',
          policy: false,
          policyBlocked: false,
          policyKind: '',
          policyBadge: '',
          remediationHint: '',
          error: '',
          attempts: 0,
          freeRetries: 0,
          regens: 0,
          resumeTries: 0,
          unusualAccounts: [],
          avoid: [],
          account: null,
          accountName: ''
        }, '去图重投');
        tick().catch(() => {});
        return { ok: true };
      }
      if (op === 'retryProduct' || op === 'retryBatch') {
        const pid = String(msg.productId || msg.batchId || '');
        const list = (await allTasks()).filter(t => (t.productId === pid || t.batchId === pid || t.id === pid) && (t.status === 'failed' || t.status === 'crash_uncertain'));
        for (const t of list) {
          await updateTask(t, {
            status: 'queued',
            startedAt: null,
            stage: '重新排队',
            clicked: false,
            submittedAt: 0,
            uncertain: false,
            resumePhase: '',
            policy: false,
            policyBlocked: false,
            policyKind: '',
            policyBadge: '',
            remediationHint: '',
            error: '',
            attempts: 0,
            freeRetries: 0,
            regens: 0,
            resumeTries: 0,
            unusualAccounts: [],
            avoid: [],
            account: null,
            accountName: ''
          }, '批量重试');
        }
        if (list.length) tick().catch(() => {});
        return { retried: list.length };
      }
      if (op === 'redownload') {
        const t = await DB.getNbTask(msg.id);
        if (!t) throw Error('任务不存在');
        if (!t.mediaId && !(t.genIds || []).length) throw Error('没有可重新下载的图片编号');
        await updateTask(t, { status: 'resume', stage: '等待重新下载', error: '' }, '手动触发重新下载');
        tick().catch(() => {});
        return { ok: true };
      }
      if (op === 'setPrompt' || op === 'updateTask') {
        const t = await DB.getNbTask(msg.id);
        if (!t) throw Error('任务不存在');
        const patch = {};
        if (msg.prompt !== undefined) {
          const p = String(msg.prompt || '').trim();
          if (!p) throw Error('提示词不能为空');
          patch.prompt = p;
        }
        if (msg.dropImages === true) {
          Object.assign(patch, { imageId: null, imageIds: [], images: [], refImages: [], imageName: '' });
        }
        const shouldRequeue = Boolean(msg.retry || msg.requeue || msg.dropImages === true);
        if (shouldRequeue) {
          Object.assign(patch, {
            status: 'queued',
            startedAt: null,
            stage: msg.dropImages === true ? '去图重投排队中' : '已更新提示词并重新排队',
            clicked: false,
            submittedAt: 0,
            uncertain: false,
            resumePhase: '',
            policy: false,
            policyBlocked: false,
            policyKind: '',
            policyBadge: '',
            remediationHint: '',
            error: '',
            attempts: 0,
            freeRetries: 0,
            regens: 0,
            unusualAccounts: [],
            avoid: [],
            account: null,
            accountName: ''
          });
        }
        await updateTask(t, patch, shouldRequeue ? '更新并重新排队' : '更新提示词');
        if (shouldRequeue) tick().catch(() => {});
        return { ok: true };
      }
      if (op === 'previewUrl') {
        const t = await DB.getNbTask(msg.id);
        if (!t) return '';
        if (t.videoUrl) return t.videoUrl;
        if (t.account && (t.mediaId || (t.genIds || []).length)) {
          const tab = await sharedPool.openExistingProjectTab(t.account, t.projectUrl).catch(() => null);
          if (tab) return runner.imageUrl(tab.id, t.mediaId ? [t.mediaId] : t.genIds).catch(() => '');
        }
        return '';
      }
      if (op === 'show') {
        const t = msg.id ? await DB.getNbTask(msg.id).catch(() => null) : null;
        return sharedPool.showProjectTab(msg.account || t?.account, t?.projectUrl);
      }
      if (op === 'remove') {
        const t = await DB.getNbTask(msg.id);
        if (!t) return false;
        if (active.has(t.id) || workJobs.has(t.id)) {
          removeReq.add(t.id);
          await updateTask(t, { stage: '删除中…' });
          return 'removing';
        }
        await DB.deleteNbTask(t.id);
        queueDirty = true;
        notify();
        return true;
      }
      if (op === 'clearDone') {
        const doneIds = (await allTasks()).filter(t => t && t.status === 'done').map(t => t.id);
        if (doneIds.length) {
          await DB.deleteNbTasks(doneIds);
          queueDirty = true;
          notify();
        }
        return { deleted: doneIds.length };
      }
      if (op === 'clearAll') {
        const list = await allTasks();
        const idleIds = [];
        for (const t of list) {
          if (!t) continue;
          if (active.has(t.id) || workJobs.has(t.id)) {
            if (msg.force) removeReq.add(t.id);
          } else {
            idleIds.push(t.id);
          }
        }
        if (idleIds.length) {
          await DB.deleteNbTasks(idleIds);
          queueDirty = true;
          notify();
        }
        return { deleted: idleIds.length };
      }
      throw Error('未知的 Nano Banana 任务操作：' + op);
    }

    root.BAMNbActiveCount = () => active.size + downloading.size;
    root.BAMNbBusyAccounts = () => [...active.values()];
    root.BAMNbHasActiveOrQueued = () => Array.isArray(queueCache) && queueCache.some(t => t && ['queued', 'running', 'resume', 'downloading'].includes(t.status));

    return { connect, disconnect, dispatch, activeCount: () => active.size + downloading.size };
  }

  root.BAMNanoBananaTasks = { createNanoBananaTasks };
})(typeof globalThis === 'object' ? globalThis : this);
