/* Durable RH web tasks. A recorded create attempt is NEVER automatically replayed.
 * Separate store/dispatcher from Flow: retries here only query/download the original task. */
(root => {
  'use strict';
  const Web = root.BAMRhWeb;
  const terminal = t => ['done', 'failed'].includes(t.status);
  const LARGE_MEDIA_STREAM_BYTES = 64 * 1024 * 1024; // >64 MiB 禁用内存 fastFetchBlob，改走流式下载
  const MIN_VALID_VIDEO_BYTES = 1024;
  const SLIM_AGE_MS = 2 * 3600 * 1000;
  const SLIM_KEEP_LATEST = 10;
  const SLIM_MAX_DIM = 112;
  const invokeCloudDeliver = (depsObj, taskArg, urlArg, optsArg) => {
    const cd = depsObj?.cloudDeliver;
    if (typeof cd === 'function') return cd(taskArg, urlArg, optsArg);
    if (cd && typeof cd.deliverRemoteUrl === 'function') return cd.deliverRemoteUrl(taskArg, urlArg, optsArg);
    return null;
  };
  const hasCloudDeliver = depsObj => {
    const cd = depsObj?.cloudDeliver;
    return typeof cd === 'function' || typeof cd?.deliverRemoteUrl === 'function';
  };
  async function assertValidMediaBlob(blob, label = '媒体文件') {
    if (!blob || !(Number(blob.size) > 0)) {
      throw Error(`${label}为空（0 B），已拒绝`);
    }
    const mime = String(blob.type || '').toLowerCase();
    if (/^(text\/html|application\/json|application\/xhtml\+xml|text\/xml)/i.test(mime)) {
      throw Error(`${label}类型无效（${mime}），已拒绝`);
    }
    if (typeof blob.slice === 'function' && typeof blob.slice(0, 64).text === 'function') {
      const head = await blob.slice(0, 64).text().catch(() => '');
      if (/^\s*(<!doctype\s+html|<html\b|<head\b|<body\b|\{\s*"(?:error|code|message|detail)"\s*:)/i.test(head)) {
        throw Error(`${label}内容头部异常（非有效媒体数据），已拒绝`);
      }
    }
  }
  async function downsampleImageBlobToThumb(blob, maxDim = SLIM_MAX_DIM, quality = 0.72) {
    if (!blob || !(blob.size > 8192)) return blob;
    if (typeof createImageBitmap !== 'function') return blob;
    let bmp = null;
    try {
      bmp = await createImageBitmap(blob);
      const sw = bmp.width || 1;
      const sh = bmp.height || 1;
      const scale = Math.min(1, maxDim / Math.max(sw, sh));
      const tw = Math.max(1, Math.round(sw * scale));
      const th = Math.max(1, Math.round(sh * scale));
      let out = null;
      if (typeof OffscreenCanvas === 'function') {
        const cv = new OffscreenCanvas(tw, th);
        cv.getContext('2d').drawImage(bmp, 0, 0, tw, th);
        out = await cv.convertToBlob({ type: 'image/jpeg', quality });
      } else if (typeof document !== 'undefined' && document.createElement) {
        const cv = document.createElement('canvas');
        cv.width = tw; cv.height = th;
        cv.getContext('2d').drawImage(bmp, 0, 0, tw, th);
        out = await new Promise(resolve => cv.toBlob(resolve, 'image/jpeg', quality));
      }
      if (out && out.size > 0 && out.size < blob.size) return out;
    } catch (_) {
    } finally {
      try { bmp?.close?.(); } catch (_) {}
    }
    return blob;
  }
  const remoteId = v => typeof v === 'string' && /^\d+$/.test(v) ? v : typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : '';
  const rows = d => Array.isArray(d) ? d : Array.isArray(d?.records) ? d.records : [];
  const folderOf = (f, fallback = '') => String(f || '').split(/[\\/]+/).map(x => x.replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/^\.+$/, '').replace(/[ .]+$/g, '').trim()).filter(Boolean).join('/') || fallback;
  const safeName = s => String(s || '任务').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[ .]+$/g, '').slice(0, 70) || '任务';
  async function base64(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer()); let text = '';
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(text);
  }
  const MOD_NAME = { qc_h3: 'H3原生视频', multi: 'H3多参考', mv: 'H3数字人', inf: 'Inf数字人' };
  const beijingDayStart = (nowMs = Date.now()) => Math.floor((nowMs + 8 * 3600000) / 86400000) * 86400000 - 8 * 3600000;
  function validate(b) {
    const d = b.draft;
    if (b.module === 'qc_h3') {
      if (!d || !String(d.prompt || '').trim()) throw Error('请填写视频生成词');
      if (String(d.prompt || '').length > 20480) throw Error('生成词超过 20480 字，请缩短');
      if (Array.isArray(d.images) && d.images.length > 9) throw Error('最多支持 9 张参考图片');
      const dur = Number(d.duration ?? 5);
      if (!Number.isFinite(dur) || dur < 5 || dur > 15) throw Error('时长必须在 5–15 秒之间');
      return;
    }
    if (b.module === 'inf') {
      if (!d || !Array.isArray(d.images) || !d.images[0]) throw Error('请添加人物图片');
      if (!d.audio || !d.audio.id) throw Error('请添加音频');
      if (String(d.prompt || '').length > 5000) throw Error('生成词超过 5000 字，请缩短');
      return;
    }
    if (b.module === 'mv') {
      if (!d || !d.audio || !d.audio.id) throw Error('请添加音频');
      if (!Array.isArray(d.segs) || !d.segs.length) throw Error('请至少设置 1 段');
      if (!Number.isFinite(d.res) || d.res < 0.6 - 1e-9 || d.res > 2 + 1e-9) throw Error('分辨率必须在 0.6–2 MP 之间');
      d.segs.forEach((s, i) => {
        if (!Array.isArray(s.images) || s.images.length > 6 || !s.images.some(Boolean)) throw Error(`第 ${i + 1} 段请添加 1–6 张图片`);
        if (!String(s.prompt || '').trim()) throw Error(`第 ${i + 1} 段请填写生成词`);
        if (!(Number.isFinite(s.start) && Number.isFinite(s.end) && s.start >= 0 && s.end > s.start)) throw Error(`第 ${i + 1} 段时间不对（结束要大于起点）`);
      });
      return;
    }
    if (b.module !== 'multi') throw Error('暂不支持这个功能');
    if (!d || !Array.isArray(d.images) || d.images.length > 9 || !d.images.some(Boolean)) throw Error('请添加 1–9 张参考图片');
    if (!String(d.prompt || '').trim()) throw Error('请填写生成词');
    if (!Number.isFinite(d.duration) || d.duration < 1 || d.duration > 30) throw Error('时长必须在 1–30 秒之间');
    if (!Number.isFinite(d.res) || d.res < 0.6 - 1e-9 || d.res > 2 + 1e-9) throw Error('分辨率必须在 0.6–2 MP 之间');
  }
  const optimize = (...args) => root.BAMH3Optimizer
    ? root.BAMH3Optimizer.optimize(...args)
    : Promise.reject(Error('h3-optimizer 模块未加载'));
  const optimizeMv = (...args) => root.BAMH3Optimizer
    ? root.BAMH3Optimizer.optimizeMv(...args)
    : Promise.reject(Error('h3-optimizer 模块未加载'));
  const enforceMvLipSync = (...args) => root.BAMH3Optimizer
    ? root.BAMH3Optimizer.enforceMvLipSync(...args)
    : String(args[0] || '').trim();
  const RH_MAX_CONCURRENCY = 5;
  const RH_CONCURRENCY_OPTIONS = [1, 2, 3, 4, 5];
  const normRhConcurrency = v => {
    const n = Number(v);
    if (n >= RH_MAX_CONCURRENCY) return RH_MAX_CONCURRENCY;
    return RH_CONCURRENCY_OPTIONS.includes(n) ? n : 1;
  };
  function createTasks(api, deps) {
    const DB = deps.db || root.BAMFlowDB, transport = deps.transport || Web.createTransport(api, deps.log);
    const maxMissingPolls = deps.maxMissingPolls ?? 45;
    const maxMissingMs = deps.maxMissingMs ?? 45 * 60000;
    const maxRunMs = deps.maxRunMs ?? 4 * 3600000;
    const active = new Set(), remoteRunningIds = new Set(), leasedTaskIds = new Set(), downloadingActive = new Set(), rhBlobUrls = new Map(), rhCloudInFlight = new Map(), activeAccountCounts = new Map(), removedIds = new Set(), cancelledIds = new Set();
    const getUnleasedRemoteCount = () => {
      let n = 0;
      for (const id of remoteRunningIds) {
        if (!leasedTaskIds.has(id) && !downloadingActive.has(id) && !removedIds.has(id) && !cancelledIds.has(id)) n++;
      }
      return n;
    };
    function applyRhCloudSettled(t, settled) {
      if (!settled) return;
      const cr = settled.status === 'fulfilled' ? settled.value : null;
      if (cr?.cloudVideoUrl) t.cloudVideoUrl = cr.cloudVideoUrl;
      if (cr?.driveViewUrl) t.driveViewUrl = cr.driveViewUrl;
      if (cr?.driveDownloadUrl) t.driveDownloadUrl = cr.driveDownloadUrl;
      if (settled.status === 'rejected' || (cr && cr.error)) {
        t.cloudError = String(settled.reason?.message || cr?.error || '云端回传失败');
      }
    }
    async function awaitPendingRhCloud(t) {
      const p = rhCloudInFlight.get(t.id);
      if (!p) return;
      const [cs] = await Promise.allSettled([p]);
      rhCloudInFlight.delete(t.id);
      applyRhCloudSettled(t, cs);
    }
    const revokeRhBlob = id => {
      const u = rhBlobUrls.get(id);
      if (u) {
        rhBlobUrls.delete(id);
        try { URL.revokeObjectURL(u); } catch (_) {}
      }
    };
    const isDead = id => removedIds.has(id) || cancelledIds.has(id);
    let ticking = false, tickAgain = false, timer, connected = false, wakeUnsub = null, cooldownWakeTimer = null, serial = Promise.resolve();
    let settings = { running: true }, accountUse = {}, dailyH3UsedAt = {};
    const zeroPointsAt = {};
    const loaded = (async () => {
      settings = await DB.get('rhSettings') || settings;
      accountUse = await DB.get('rhAccountUse') || {};
      dailyH3UsedAt = await DB.get('rhDailyH3Used') || {};
      for (const t of await DB.allRhTasks()) {
        if (t.status === 'preparing' && !t.submittedAt && !t.attemptedAt) {
          t.status = 'queued'; delete t.account; await DB.putRhTask(t);
        } else if ((t.status === 'submitting' || t.status === 'preparing') && !t.taskId && (t.submittedAt || t.attemptedAt)) {
          t.status = 'crash_uncertain'; t.uncertain = true; t.stage = '中断待确认';
          t.error = '提交时中断，结果待核对；不会自动重提。请查看原账号网页。';
          await DB.putRhTask(t);
        } else if (t.outputUrl && !terminal(t) && t.status !== 'crash_uncertain') {
          t.status = 'downloading'; t.nextPoll = 0;
          if (t.downloadId != null) {
            const [d] = await api.downloads.search({ id: t.downloadId }).catch(() => []);
            if (!d || d.state === 'interrupted') delete t.downloadId;
          }
          await DB.putRhTask(t);
        } else if (t.taskId && !terminal(t) && t.status !== 'crash_uncertain') {
          // 重启浏览器后立即重连查询进度（清除旧 nextPoll 延迟，并清理失效的 downloadId 以便自动续传/重新下载）
          t.nextPoll = 0;
          if (t.status === 'running') remoteRunningIds.add(t.id);
          if (t.status === 'downloading' && t.downloadId != null) {
            const [d] = await api.downloads.search({ id: t.downloadId }).catch(() => []);
            if (!d || d.state === 'interrupted') delete t.downloadId;
          }
          await DB.putRhTask(t);
        }
      }
    })();
    let notifyTimer = null, lastNotifyAt = 0;
    const notify = () => {
      const elapsed = Date.now() - lastNotifyAt;
      if (elapsed >= 120 && !notifyTimer) {
        lastNotifyAt = Date.now();
        api.runtime.sendMessage({ event: 'bam.flow.changed' }).catch(() => {});
        return;
      }
      if (!notifyTimer) {
        notifyTimer = setTimeout(() => {
          notifyTimer = null;
          lastNotifyAt = Date.now();
          api.runtime.sendMessage({ event: 'bam.flow.changed' }).catch(() => {});
        }, Math.max(20, 120 - elapsed));
        notifyTimer?.unref?.();
      }
    };
    const save = async t => {
      if (removedIds.has(t.id)) return;
      if (cancelledIds.has(t.id) && t.status !== 'failed') return;
      t.updatedAt = Date.now();
      await DB.putRhTask(t);
      notify();
    };
    const serialize = fn => { const p = serial.then(fn); serial = p.catch(() => {}); return p; };
    const rlog = (lvl, t, msg, detail = '') => {
      try { deps.log?.(lvl, `${t?.accountName || t?.account || '未知账号'} | ${t?.productName || t?.id || ''} | ${msg}${detail ? ' · ' + detail : ''}`); } catch (_) {}
    };
    async function getRecycledIdSet() {
      const recycled = new Set();
      if (!api?.storage?.local?.get) return recycled;
      try {
        const stored = await api.storage.local.get('bam_rebuild_prefs').catch(() => ({}));
        const pAccts = stored?.bam_rebuild_prefs?.accounts;
        if (pAccts && typeof pAccts === 'object') {
          for (const [cid, metaObj] of Object.entries(pAccts)) {
            if (metaObj?.recycled === true) recycled.add(cid);
          }
        }
      } catch (_) {}
      return recycled;
    }
    async function queryActiveIdentities() {
      const [identities, recycled] = await Promise.all([
        api.contextualIdentities.query({}).catch(() => []),
        getRecycledIdSet()
      ]);
      return (Array.isArray(identities) ? identities : []).filter(a => a && a.cookieStoreId && !recycled.has(a.cookieStoreId));
    }
    const accountCooldownUntil = new Map();
    const RH_ACCOUNT_COOLDOWN_MS = 10 * 60 * 1000;
    async function eligible(avoidSet, moduleName = '', opts = {}) {
      const s = await deps.accounts();
      const rawIdentities = await api.contextualIdentities.query({}).catch(() => null);
      const rawArr = Array.isArray(rawIdentities) ? rawIdentities : [];
      if (Array.isArray(rawIdentities) && rawArr.length > 0) {
        const liveIdSet = new Set(rawArr.map(a => a?.cookieStoreId).filter(Boolean));
        let prunedUse = false, prunedH3 = false;
        for (const id of Object.keys(accountUse)) {
          if (!liveIdSet.has(id)) { delete accountUse[id]; prunedUse = true; }
        }
        for (const id of Object.keys(dailyH3UsedAt)) {
          if (!liveIdSet.has(id)) { delete dailyH3UsedAt[id]; prunedH3 = true; }
        }
        if (prunedUse) void DB.set('rhAccountUse', accountUse).catch(() => {});
        if (prunedH3) void DB.set('rhDailyH3Used', dailyH3UsedAt).catch(() => {});
      }
      let identities;
      if (typeof root.BAMPlatformRegistry?.listEligibleContainers === 'function' && api?.storage?.local?.get) {
        const stored = await api.storage.local.get('bam_rebuild_prefs').catch(() => ({}));
        const prefs = stored?.bam_rebuild_prefs && typeof stored.bam_rebuild_prefs === 'object' ? stored.bam_rebuild_prefs : {};
        const knownEmails = root.BAMContainerCoordinator?.getAllKnownEmails?.() || {};
        identities = root.BAMPlatformRegistry.listEligibleContainers('runninghub', rawArr, prefs, knownEmails);
      } else {
        const recycled = await getRecycledIdSet();
        identities = rawArr.filter(a => a && a.cookieStoreId && !recycled.has(a.cookieStoreId));
      }
      const isQcH3 = moduleName === 'qc_h3';
      const hasFreeList = Array.isArray(s?.selectedAccounts) && s?.hasSelected !== false;
      const freeSet = hasFreeList ? new Set(s.selectedAccounts) : null;
      const hasCreditsList = Array.isArray(s?.selectedAccountsCredits) && s?.hasSelectedCredits !== false;
      const creditsSet = hasCreditsList ? new Set(s.selectedAccountsCredits) : null;
      const reset = beijingDayStart();
      const list = identities.filter(a => {
        const id = a.cookieStoreId;
        const r = s?.accounts?.[id];
        if (!r || ['bad', 'failed', 'working', 'waiting'].includes(r.status)) return false;
        if (r.enabled === false) return false;
        const coolUntil = accountCooldownUntil.get(id) || 0;
        if (coolUntil > 0) {
          if (Date.now() < coolUntil) return false;
          accountCooldownUntil.delete(id);
        }
        if (r.cooldownUntil && Date.now() < Number(r.cooldownUntil)) return false;
        if (!opts.includeBusy) {
          const knownMail = r.email || root.BAMContainerCoordinator?.getKnownEmail?.(id) || '';
          if (root.BAMGlobalScheduler?.isContainerBusy?.(id, knownMail)) return false;
          if (root.BAMContainerCoordinator?.isBusyElsewhere?.(id, knownMail, 'runninghub')) return false;
        }
        if (isQcH3) {
          if (hasFreeList && !freeSet.has(id)) return false;
          if (r.selected === false) return false;
          // 严格按「每号每天 1 条」轮询：今日（北京时间 0 点后）已提交过或已确认无免费额度的账号直接跳过
          if ((dailyH3UsedAt[id] || 0) >= reset) return false;
          return true;
        }
        // 积分通道（multi / mv / inf）：优先严格使用独立的 selectedAccountsCredits / selectedCredits，未设置时兼容回退 selectedAccounts / selected
        if (hasCreditsList) {
          if (!creditsSet.has(id)) return false;
          if (r.selectedCredits === false) return false;
        } else {
          if (hasFreeList && !freeSet.has(id)) return false;
          if (r.selectedCredits !== undefined ? r.selectedCredits === false : r.selected === false) return false;
        }
        // 积分 0 且是今天（北京时间 0 点之后）读的、钱包也没余额，才跳过；0 点前读的 0 可能已经刷新了
        if (r.points != null && Number(r.points) <= 0 && !(Number(r.wallet) > 0) && (r.pointsAt || 0) >= reset) return false;
        if ((zeroPointsAt[id] || 0) >= reset && !(Number(r.points) > 0 || Number(r.wallet) > 0)) return false;
        return true;
      });
      const fresh = avoidSet?.size ? list.filter(a => !avoidSet.has(a.cookieStoreId)) : list;
      const pool = fresh;
      return pool.sort((a, b) => {
        const ra = s?.accounts?.[a.cookieStoreId] || {}, rb = s?.accounts?.[b.cookieStoreId] || {};
        const okA = ra.status === 'ok' || ra.loggedIn ? 0 : 1, okB = rb.status === 'ok' || rb.loggedIn ? 0 : 1;
        if (!isQcH3) {
          const ptsA = (Number(ra.points) || 0) + (Number(ra.wallet) || 0) * 100;
          const ptsB = (Number(rb.points) || 0) + (Number(rb.wallet) || 0) * 100;
          const tierA = ptsA > 0 ? 0 : (ra.points == null ? 1 : 2);
          const tierB = ptsB > 0 ? 0 : (rb.points == null ? 1 : 2);
          if (tierA !== tierB) return tierA - tierB;
          if (okA !== okB) return okA - okB;
          if (tierA === 0 && ptsA !== ptsB) return ptsB - ptsA;
        } else if (okA !== okB) {
          return okA - okB;
        }
        return (accountUse[a.cookieStoreId] || 0) - (accountUse[b.cookieStoreId] || 0);
      });
    }
    // 在账号网页里读余额，并更新账号池显示；读失败不阻止提交（服务器余额不足会直接拒绝，不扣费）
    async function balance(account) {
      try {
        const b = await transport.request(account, 'balance');
        if (b && Number.isFinite(b.points)) {
          if (b.points <= 0 && !(b.wallet > 0)) zeroPointsAt[account] = Date.now();
          else delete zeroPointsAt[account];
          await deps.setPoints?.(account, b);
        }
        return b;
      } catch (e) { if (Number(e.code) === 412) throw e; return null; }
    }
    async function markDailyH3Used(accountId) {
      if (!accountId) return;
      dailyH3UsedAt[accountId] = Date.now();
      await DB.set('rhDailyH3Used', dailyH3UsedAt).catch(() => {});
    }
    async function submitQcH3(t) {
      if (isDead(t.id)) return;
      t.status = 'preparing'; t.startedAt = t.startedAt || Date.now(); t.error = ''; await save(t);
      if (t.originalPrompt.length > 20480) throw Error('生成词超过 20480 字符上限，请缩短后重新提交');
      if (t.draft?.opt && !t.optimizedPrompt && t.assets?.length) {
        t.stage = '生成词优化'; await save(t);
        const optFn = deps.optimize || optimize;
        const out = await optFn(t, deps.gemini, async st => { if (!isDead(t.id)) { t.stage = st; await save(t); } }, () => isDead(t.id));
        if (isDead(t.id)) return;
        t.optimizedPrompt = out.text; t.model = out.model; await save(t);
      }
      t.prompt = t.optimizedPrompt || t.originalPrompt;

      // 1. 查询当前账号在 ai-generator 的实时 H3 模型与免费额度
      t.stage = '检查 H3 免费额度'; await save(t);
      let liveModel = null;
      try {
        const catalog = await transport.request(t.account, 'qcModels', { categoryIds: ['VIDEO'] });
        const vids = catalog?.categories?.VIDEO || [];
        const wantMulti = (t.assets && t.assets.length > 0) || !!t.audioAsset;
        const primaryKey = Web.QC_H3?.groupKey || 'grp_5947bf0b6892';
        const fallbackKey = Web.QC_H3?.fallbackGroupKey || 'grp_accab2bb26ef';
        const h3Groups = vids.filter(g => g?.groupKey === primaryKey || g?.groupKey === fallbackKey || /Minimax[\s-]*H3|海螺\s*H3|Hailuo\s*H3/i.test(JSON.stringify(g)));
        const allH3Children = h3Groups.flatMap(g => (g?.children || []).map(c => ({ ...c, _groupKey: g.groupKey, _groupName: g.groupName })));
        const isModeMatch = c => {
          const n = String(c?.name || '');
          if (wantMulti) return c.bindingId === Web.QC_H3?.multi?.bindingId || /多模态参考|reference|multi-?modal|multi-?ref|r2v/i.test(n);
          return c.bindingId === Web.QC_H3?.t2v?.bindingId || /文生视频|text-?to-?video|t2v/i.test(n);
        };
        const isFreeModel = c => c?.pricing?.isFree === true || Number(c?.pricing?.freeRemaining) > 0 || c?.pricing?.isTimeFree === true;
        // 优先锁定 Minimax H3-RH Enhanced (grp_5947bf0b6892) 组；其次挑带免费额度的 H3 模型；最后回退普通 H3 组
        const enhancedGrp = vids.find(g => g?.groupKey === primaryKey || /H3[\s-]*RH\s*Enhanced/i.test(String(g?.groupName || '')));
        const enhancedChildren = enhancedGrp?.children || [];
        const fallbackGrp = vids.find(g => g?.groupKey === fallbackKey);
        const fallbackChildren = fallbackGrp?.children || [];
        liveModel = enhancedChildren.find(c => isModeMatch(c) && isFreeModel(c))
          || enhancedChildren.find(isModeMatch)
          || enhancedChildren.find(isFreeModel)
          || allH3Children.find(c => isModeMatch(c) && isFreeModel(c))
          || enhancedChildren[0]
          || fallbackChildren.find(isModeMatch)
          || allH3Children.find(isModeMatch)
          || allH3Children[0]
          || null;
        if (liveModel) {
          const fSummary = (liveModel.fields || []).map(f => `${f.mappedApiParamKey || f.fieldKey}(${(f.options || []).map(o => o.value ?? o).slice(0, 4).join('/')})`).join(',');
          rlog('info', t, `H3 模型已选中：${liveModel.name} (bindingId=${liveModel.bindingId}, skuId=${liveModel.skuId}, isFree=${liveModel.pricing?.isFree}, rem=${liveModel.pricing?.freeRemaining}) fields=[${fSummary}]`);
        }
      } catch (me) {
        if (Number(me?.code) === 412) throw me;
        rlog('warn', t, `查询 qcModels 失败，使用内置 H3 参数继续 precheck：${me?.message || me}`);
      }
      if (isDead(t.id)) return;

      // 2. 上传可选参考图（0~9张）与可选音频到 RunningHub 存储（scene: qc）
      // RunningHub qcPrepare 仅允许 JPG / PNG（传 WEBP 会被 code 4450 拒绝），非 JPG/PNG 自动无损转 PNG
      const ensureQcImageFormat = async a => {
        const rawType = String(a.type || a.blob?.type || '').toLowerCase();
        const rawName = String(a.name || `image_${(a.slot || 0) + 1}.png`);
        const isAllowedType = rawType === 'image/jpeg' || rawType === 'image/jpg' || rawType === 'image/png';
        const isAllowedExt = /\.(jpe?g|png)$/i.test(rawName);
        if (isAllowedType && isAllowedExt) return { name: rawName, type: rawType === 'image/jpg' ? 'image/jpeg' : rawType, blob: a.blob };
        try {
          if (typeof createImageBitmap === 'function') {
            const bmp = await createImageBitmap(a.blob);
            try {
              let outBlob = null;
              if (typeof OffscreenCanvas === 'function') {
                const cv = new OffscreenCanvas(bmp.width, bmp.height);
                cv.getContext('2d').drawImage(bmp, 0, 0);
                outBlob = await cv.convertToBlob({ type: 'image/png' });
              } else if (typeof document !== 'undefined' && document.createElement) {
                const cv = document.createElement('canvas');
                cv.width = bmp.width; cv.height = bmp.height;
                cv.getContext('2d').drawImage(bmp, 0, 0);
                outBlob = await new Promise(resolve => cv.toBlob(resolve, 'image/png'));
              }
              if (outBlob && outBlob.size > 0) {
                const pngName = rawName.replace(/\.[^./\\]+$/, '') + '.png';
                rlog('info', t, `参考图 ${a.slot + 1} (${rawType || rawName}) 已自动转为 PNG 兼容 RunningHub`);
                return { name: pngName, type: 'image/png', blob: outBlob };
              }
            } finally {
              try { bmp.close?.(); } catch (_) {}
            }
          }
        } catch (ce) {
          rlog('warn', t, `参考图 ${a.slot + 1} 自动转 PNG 失败，尝试原样上传：${ce?.message || ce}`);
        }
        return { name: isAllowedExt ? rawName : (rawName.replace(/\.[^./\\]+$/, '') + '.png'), type: isAllowedType ? rawType : 'image/png', blob: a.blob };
      };
      const imageUrls = [];
      for (const a of (t.assets || [])) {
        if (isDead(t.id)) return;
        t.stage = `上传图片 ${a.slot + 1}`; await save(t);
        const normImg = await ensureQcImageFormat(a);
        const up = await transport.request(t.account, 'qcUpload', undefined, { name: normImg.name, type: normImg.type, data: await base64(normImg.blob) });
        if (isDead(t.id)) return;
        if (!up?.url) throw Error('图片上传未返回有效地址，未提交视频');
        imageUrls.push(up.url);
        rlog('info', t, `qcUpload 图片 ${a.slot + 1} 成功 -> ${up.url}`);
      }
      const audioUrls = [];
      if (t.audioAsset?.blob?.size) {
        if (isDead(t.id)) return;
        t.stage = '上传音频'; await save(t);
        const up = await transport.request(t.account, 'qcUpload', undefined, { name: t.audioAsset.name || 'audio.mp3', type: t.audioAsset.type || t.audioAsset.blob.type || 'audio/mpeg', data: await base64(t.audioAsset.blob) });
        if (isDead(t.id)) return;
        if (!up?.url) throw Error('音频上传未返回有效地址，未提交视频');
        audioUrls.push(up.url);
        rlog('info', t, `qcUpload 音频成功 -> ${up.url}`);
      }
      if (isDead(t.id)) return;

      // 3. prepare 费用预检：严格防扣费！若不是免费额度（free!==true 且有扣费金额）则绝不 commit，直接标记该号今日已用并换号
      const createRequest = Web.qcCreateRequest(t.draft, imageUrls, audioUrls, t.prompt, liveModel);
      t.stage = '预检费用（防扣费）'; await save(t);
      let prep;
      try {
        prep = await transport.request(t.account, 'qcPrepare', createRequest);
      } catch (pe) {
        if ([414, 433, 4438].includes(Number(pe?.code)) || /NOT_ENOUGH_POWER_VALUE|积分不足|余额不足|额度不足/i.test(String(pe?.message || ''))) {
          await markDailyH3Used(t.account);
          throw Object.assign(
            Error(`该账号当前模型无免费额度且积分不足（防扣费已拦截：${pe.message || pe}），自动换号`),
            { noFreeQuota: true, rejected: true }
          );
        }
        throw pe;
      }
      if (isDead(t.id)) return;
      const fp = prep?.feePreview || {};
      const cashAmt = Number(fp.requiredCashAmount ?? fp.cashAmount ?? 0) || 0;
      const rhAmt = Number(fp.requiredRhAmount ?? fp.rhAmount ?? 0) || 0;
      const isFree = fp.free === true || (fp.passed !== false && cashAmt === 0 && rhAmt === 0);
      rlog('info', t, `qcPrepare 费用预检：free=${fp.free} freeQuotaRemaining=${fp.freeQuotaRemaining} rh=${rhAmt} cash=${cashAmt} passed=${fp.passed}`);
      if (!isFree || fp.passed === false) {
        await markDailyH3Used(t.account);
        throw Object.assign(
          Error(`该账号今日 H3 免费额度已用完（防扣费已拦截：rh=${rhAmt}, cash=${cashAmt}${fp.errorMessage ? ', ' + fp.errorMessage : ''}），自动换号`),
          { noFreeQuota: true, rejected: true }
        );
      }
      if (!prep?.prepareToken) throw Object.assign(Error('qcPrepare 未返回 prepareToken，未提交'), { rejected: true });

      // 4. 确认免费后执行 commit
      t.payload = { createRequest, prepareToken: prep.prepareToken, quoteId: prep.quoteId || prep.prepareToken };
      t.stage = '提交 RunningHub H3'; t.status = 'submitting'; t.attemptedAt = Date.now(); t.submittedAt = t.attemptedAt;
      await save(t);
      if (isDead(t.id)) return;
      let data;
      try {
        data = await transport.request(t.account, 'qcCommit', t.payload);
      } catch (e) {
        if (isDead(t.id)) return;
        if (e.rejected) { delete t.attemptedAt; delete t.submittedAt; t.uncertain = false; }
        else t.uncertain = true;
        throw e;
      }
      const id = remoteId(data?.taskId);
      if (!id) { t.uncertain = true; throw Error('qcCommit 已返回但没有可靠 taskId；请查看网页，禁止自动重提'); }
      await markDailyH3Used(t.account);
      t.taskId = id; t.status = 'running'; t.startedAt = Date.now(); t.missingPolls = 0; t.stage = '等待远端 H3 生成'; t.nextPoll = Date.now() + 8000;
      remoteRunningIds.add(t.id);
      rlog('info', t, `提交 RunningHub H3 成功，远端 taskId=${id}（已登记该号今日 1/1 额度）`);
      await save(t);
    }
    const webappDetailCache = new Map();
    async function submit(t) {
      if (t.module === 'qc_h3') return submitQcH3(t);
      if (isDead(t.id)) return;
      t.status = 'preparing'; t.startedAt = t.startedAt || Date.now(); t.error = ''; await save(t);
      if (t.originalPrompt.length > 50000) throw Error('生成词超过 50000 字符上限，请缩短后重新提交；未截断原文');
      // 提交前当场读这个账号的积分（同时领取当天登录赠送）；没积分、钱包也没钱就换账号，不上传、不优化、不提交
      t.stage = '检查积分'; await save(t);
      const bal = await balance(t.account);
      if (isDead(t.id)) return;
      if (bal && bal.points != null && bal.points <= 0 && !(bal.wallet > 0)) throw Object.assign(Error('这个账号没有积分'), { noPoints: true, rejected: true });
      const inf = t.module === 'inf';
      rlog('info', t, inf || t.module === 'mv' ? `开始准备任务（${MOD_NAME[t.module]}，图片 ${t.assets.length} 张，音频 ${t.audioAsset ? t.audioAsset.name : '无'}${t.module === 'mv' ? `，起点 ${t.draft.start}s，时长 ${t.draft.duration}s，分辨率 ${t.draft.res}MP，比例 ${t.draft.aspect || '9:16'}，优化：${t.draft.opt ? '开' : '关'}` : ''}）`
        : `开始准备任务（图片 ${t.assets.length} 张，时长 ${t.draft.duration}s，分辨率 ${t.draft.res}MP，优化：${t.draft.opt ? '开' : '关'}）`);
      if (!inf && t.draft.opt && !t.optimizedPrompt) {
        t.stage = '生成词优化'; await save(t);
        const optFn = deps.optimize || (t.module === 'mv' ? optimizeMv : optimize);
        const out = await optFn(t, deps.gemini, async st => { if (!isDead(t.id)) { t.stage = st; await save(t); } }, () => isDead(t.id));
        if (isDead(t.id)) return;
        t.optimizedPrompt = out.text; t.model = out.model; await save(t);
      }
      t.prompt = t.optimizedPrompt || t.originalPrompt;
      if (t.prompt.length > 50000) throw Error('生成词超过 50000 字符上限，请缩短后重新提交；未截断原文');
      const uploaded = [];
      for (const a of t.assets) {
        if (isDead(t.id)) return;
        t.stage = `上传图片 ${a.slot + 1}`; await save(t);
        const data = await transport.request(t.account, 'upload', undefined, { name: a.name, type: a.type, data: await base64(a.blob) });
        if (isDead(t.id)) return;
        if (!data || typeof data.name !== 'string' || !data.name) throw Error('图片上传未返回文件名，未提交视频');
        uploaded[a.slot] = data.subfolder ? `${data.subfolder}/${data.name}` : data.name;
        rlog('info', t, `图片 ${a.slot + 1} 上传成功 -> ${uploaded[a.slot]}`);
      }
      let audioName = '';
      if (t.audioAsset) {
        if (isDead(t.id)) return;
        const a = t.audioAsset;
        if (!a || !a.blob || !a.blob.size) throw Error('音频已丢失，请重新添加');
        t.stage = '上传音频'; await save(t);
        const data = await transport.request(t.account, 'upload', undefined, { name: a.name, type: a.type || a.blob.type || 'audio/wav', data: await base64(a.blob) });
        if (isDead(t.id)) return;
        if (!data || typeof data.name !== 'string' || !data.name) throw Error('音频上传未返回文件名，未提交视频');
        audioName = data.subfolder ? `${data.subfolder}/${data.name}` : data.name;
        rlog('info', t, `音频上传成功 -> ${audioName}`);
      }
      if (isDead(t.id)) return;
      const webappId = Web.appOf(t.module || 'multi');
      const staticInputs = inf ? Web.infInputs(uploaded[0], audioName, t.prompt) : t.module === 'mv' ? Web.mvInputs(t.draft, uploaded, audioName, t.prompt) : Web.inputs(t.draft, uploaded, t.prompt);
      const rawVals = { uploaded, audio: audioName, prompt: t.prompt, start: t.draft?.start, duration: t.draft?.duration, res: t.draft?.res, aspect: t.draft?.aspect };
      let finalInputs = staticInputs;
      const cachedNodes = webappDetailCache.get(webappId);
      if (cachedNodes && Date.now() - cachedNodes.at < 15 * 60000 && typeof Web.adaptInputs === 'function') {
        finalInputs = Web.adaptInputs(t.module || 'multi', staticInputs, cachedNodes.nodes, rawVals);
      }
      t.payload = { webappId, inputs: finalInputs, ...(t.draft.plus ? { instanceType: 'plus' } : {}) };
      t.stage = '提交 RunningHub'; t.status = 'submitting'; t.attemptedAt = Date.now(); t.submittedAt = t.attemptedAt;
      await save(t); // write-ahead fence: no create unless durable storage succeeded
      if (isDead(t.id)) return;
      let data;
      try {
        data = await transport.request(t.account, 'create', t.payload);
      } catch (e) {
        if (isDead(t.id)) return;
        if (e.rejected && [301, 4436].includes(Number(e.code)) && typeof Web.adaptInputs === 'function') {
          const det = await transport.request(t.account, 'detail', { webappId }).catch(() => null);
          if (isDead(t.id)) return;
          const liveNodes = det?.inputNodes;
          if (Array.isArray(liveNodes) && liveNodes.length) {
            webappDetailCache.set(webappId, { at: Date.now(), nodes: liveNodes });
            t.payload = { ...t.payload, inputs: Web.adaptInputs(t.module || 'multi', staticInputs, liveNodes, rawVals) };
            await save(t);
            try {
              data = await transport.request(t.account, 'create', t.payload);
            } catch (e2) {
              if (e2.rejected) { delete t.attemptedAt; delete t.submittedAt; t.uncertain = false; }
              else t.uncertain = true;
              throw e2;
            }
          }
        }
        if (!data) {
          if (e.rejected) { delete t.attemptedAt; delete t.submittedAt; t.uncertain = false; }
          else t.uncertain = true;
          throw e;
        }
      }
      const id = remoteId(data?.taskId);
      if (isDead(t.id)) {
        if (id && t.account) void transport.request(t.account, 'cancel', { taskId: id }).catch(() => {});
        return;
      }
      if (!id) { t.uncertain = true; throw Error('提交已返回但没有可靠 taskId；请查看网页，禁止自动重提'); }
      t.taskId = id; t.status = 'running'; t.startedAt = Date.now(); t.missingPolls = 0; t.stage = '等待远端生成'; t.nextPoll = 0;
      remoteRunningIds.add(t.id);
      rlog('info', t, `提交 RunningHub 成功，远端 taskId=${id}`);
      await save(t);
    }
    async function queryQcH3(t, onSlotReleased) {
      if (isDead(t.id)) return;
      const res = await transport.request(t.account, 'qcBatchStatus', { taskIds: [t.taskId] });
      if (isDead(t.id)) return;
      const list = Array.isArray(res) ? res : (Array.isArray(res?.records) ? res.records : []);
      let hit = list.find(x => remoteId(x.taskId ?? x.id) === t.taskId) || list[0] || null;
      // 兜底：RunningHub 在任务完成/移出活跃队列后，batchStatus 会返回空数组 []，此时必须查 /qc-service/task/quick-creation/list 取回最终结果与下载链接
      let qcListOk = false;
      if (!hit) {
        for (let page = 1; page <= 2 && !hit; page++) {
          const hist = await transport.request(t.account, 'qcList', { current: page, size: 50 }).catch(() => null);
          if (isDead(t.id)) return;
          if (!hist) break;
          qcListOk = true;
          const recs = Array.isArray(hist) ? hist : (Array.isArray(hist?.records) ? hist.records : []);
          hit = recs.find(x => remoteId(x.taskId ?? x.id) === t.taskId) || null;
          if (!recs.length || recs.length < 50) break;
        }
      }
      const elapsed = Date.now() - (t.startedAt || t.attemptedAt || t.createdAt || Date.now());
      const failMissingOrTimeout = async (reason) => {
        t.status = 'failed';
        t.remoteFailed = true;
        t.error = reason || '远端未找到 H3 任务记录或生成已超时，请点网页核实或重试';
        t.stage = t.error;
        delete t.nextPoll;
        rlog('error', t, t.error);
        await save(t);
      };
      if (!hit) {
        t.missingPolls = (t.missingPolls || 0) + 1;
        // 若 batchStatus 与 qcList 均正常返回 200 但连续 4 次（约 60 秒）均查无此任务（RunningHub 官网对 batchStatus 空返回即判定 task not found），
        // 说明该任务已被远端风控/异常清理，立刻结束并释放并发槽位，不再死等 45 分钟
        const vanishedFromRemote = qcListOk && t.missingPolls >= 4 && elapsed >= 60 * 1000;
        if (vanishedFromRemote || (t.missingPolls >= maxMissingPolls && elapsed >= maxMissingMs) || elapsed >= maxRunMs) {
          await failMissingOrTimeout(
            vanishedFromRemote
              ? '远端 H3 任务已从 RunningHub 队列与历史记录中消失（可能被平台风控或异常中止），已释放并发位'
              : ''
          );
          return;
        }
        t.nextPoll = Date.now() + 15000;
        t.stage = '等待远端 H3 状态';
        await save(t);
        return;
      }
      t.missingPolls = 0;
      t.nextPoll = Date.now() + 12000;
      let outs = Array.isArray(hit.outputList) ? hit.outputList : (Array.isArray(hit.outputs) ? hit.outputs : []);
      if (!outs.length && hit.taskResult) {
        try {
          const parsed = typeof hit.taskResult === 'string' ? JSON.parse(hit.taskResult) : hit.taskResult;
          if (Array.isArray(parsed)) outs = parsed;
        } catch (_) {}
      }
      const firstOut = outs.find(o => /^https?:\/\//i.test(String(o?.fileUrl || o?.url || o?.videoUrl || o?.outputUrl || o?.filePreviewUrl || ''))) || outs[0];
      const url = String(firstOut?.fileUrl || firstOut?.url || firstOut?.videoUrl || firstOut?.outputUrl || firstOut?.filePreviewUrl || hit.fileUrl || hit.url || hit.videoUrl || hit.outputUrl || hit.filePreviewUrl || '').trim();
      const status = String(hit.taskStatus || hit.status || (url ? 'SUCCESS' : 'UNKNOWN')).toUpperCase();
      t.remoteStatus = status;
      if (['FAILED', 'ERROR', 'CANCELLED', 'CANCELED'].includes(status)) {
        const reason = hit.errorMessage || hit.failMsg || hit.errorMsg || hit.taskResultDesc || hit.failReason || '';
        const rhCode = hit.errorCode || hit.code || '';
        const hasRefs = Boolean(t.imageId || (Array.isArray(t.imageIds) && t.imageIds.length) || (Array.isArray(t.draft?.imageIds) && t.draft.imageIds.length) || (Array.isArray(t.draft?.images) && t.draft.images.length));
        const rhDiag = root.BAMPolicyGuard?.diagnosePolicyBlock
          ? root.BAMPolicyGuard.diagnosePolicyBlock({
              platform: 'runninghub',
              code: rhCode,
              error: String(reason),
              explicitPolicy: Number(rhCode) === 307 || Number(rhCode) === 308,
              rawReason: String(reason),
              hasRefImages: hasRefs
            })
          : ((Number(rhCode) === 307 || Number(rhCode) === 308)
              ? { isPolicyBlock: true, policyKind: 'prompt_safety', badgeLabel: '敏感内容审核拦截', remediationHint: '触发 RunningHub 内容安全审核拦截（未伤账号、不扣配额）。请点击「改词重投」或「去图重投」后再试。' }
              : { isPolicyBlock: false });
        t.status = 'failed';
        t.error = `远端 H3 任务 ${status}${reason ? '：' + String(reason).slice(0, 140) : ''}（未重新提交）`;
        if (rhDiag?.isPolicyBlock) {
          t.policy = true;
          t.policyBlocked = true;
          t.policyKind = rhDiag.policyKind;
          t.policyBadge = rhDiag.badgeLabel;
          t.remediationHint = rhDiag.remediationHint;
          t.pointsCharged = false;
          t.retryableByAi = false;
          t.stage = `失败（${rhDiag.badgeLabel}）`;
        }
        delete t.nextPoll;
        rlog(rhDiag?.isPolicyBlock ? 'warn' : 'error', t, t.error);
        await save(t);
        return;
      }
      if (status !== 'SUCCESS') {
        if (elapsed >= maxRunMs) { await failMissingOrTimeout(); return; }
        const pct = Number(hit.progress ?? hit.taskProgress ?? hit.percent);
        const pctTxt = Number.isFinite(pct) && pct > 0 && pct < 100 ? ` ${Math.round(pct)}%` : '';
        t.stage = `远端 H3 ${status === 'RUNNING' ? '生成中' : status === 'QUEUED' ? '排队中' : (status || '等待状态')}${pctTxt}`;
        await save(t);
        return;
      }
      if (!t.genMs && t.startedAt) t.genMs = Date.now() - t.startedAt;
      if (!/^https?:\/\//i.test(url)) {
        if (elapsed >= maxRunMs) { await failMissingOrTimeout(); return; }
        t.status = 'running';
        t.stage = 'H3 生成完成，等待下载地址';
        await save(t);
        return;
      }
      t.outputUrl = url; t.status = 'downloading'; t.stage = '下载视频'; t.nextPoll = Date.now() + 2000;
      remoteRunningIds.delete(t.id);
      downloadingActive.add(t.id);
      rlog('info', t, `远端 H3 生成完成，开始下载视频 -> ${t.filename}`);
      await save(t);
      if (typeof onSlotReleased === 'function') onSlotReleased();
      void tick().catch(() => {});
      await download(t);
    }
    async function query(t, onSlotReleased) {
      if (t.module === 'qc_h3') return queryQcH3(t, onSlotReleased);
      if (isDead(t.id)) return;
      const targetAppId = t.payload?.webappId || Web.appOf(t.module || 'multi');
      const common = { ...(targetAppId ? { webappId: targetAppId } : {}), size: 50, current: 1, taskType: ['WORKFLOW', 'WEBAPP'] };
      let hit = rows(await transport.request(t.account, 'list', { ...common, taskStatus: ['RUNNING', 'QUEUED'] })).find(x => remoteId(x.taskId) === t.taskId);
      if (isDead(t.id)) return;
      if (!hit) {
        // Persist a cursor between rounds; never declare failure merely because an old task is on another page.
        let fromId = t.historyCursor || '';
        for (let i = 0; i < 5; i++) {
          const list = rows(await transport.request(t.account, 'history', { ...common, fromId }));
          if (isDead(t.id)) return;
          hit = list.find(x => remoteId(x.taskId) === t.taskId);
          if (hit) { fromId = ''; break; }
          const next = remoteId(list.at(-1)?.taskId);
          if (!list.length || !next || next === fromId) { fromId = ''; break; }
          fromId = next;
        }
        // 兜底：若任务是由旧版应用 ID 提交的（或工作流曾更换过），不限定 webappId 再扫一次最近历史，确保断链后也能重新找回成品链接！
        if (!hit && common.webappId) {
          const fallbackList = rows(await transport.request(t.account, 'history', { size: 50, current: 1, taskType: ['WORKFLOW', 'WEBAPP'] }));
          if (isDead(t.id)) return;
          hit = fallbackList.find(x => remoteId(x.taskId) === t.taskId);
        }
        t.historyCursor = fromId;
      }
      if (isDead(t.id)) return;
      const elapsed = Date.now() - (t.startedAt || t.attemptedAt || t.createdAt || Date.now());
      const failMissingOrTimeout = async () => {
        t.status = 'failed';
        t.error = '远端未找到任务记录或生成已超时（可能已被平台清理），请点网页核实或重试';
        t.stage = t.error;
        delete t.nextPoll;
        rlog('error', t, t.error);
        await save(t);
      };
      if (!hit) {
        t.missingPolls = (t.missingPolls || 0) + 1;
        if ((t.missingPolls >= maxMissingPolls && elapsed >= maxMissingMs) || elapsed >= maxRunMs) {
          await failMissingOrTimeout();
          return;
        }
        t.nextPoll = Date.now() + 20000;
        t.stage = '等待远端结果';
        await save(t);
        return;
      }
      t.missingPolls = 0;
      t.nextPoll = Date.now() + 20000;
      const status = String(hit.taskStatus || hit.status || '').toUpperCase();
      t.remoteStatus = status;
      if (['FAILED', 'ERROR', 'CANCELLED', 'CANCELED'].includes(status)) {
        let reason = hit.errorMsg || hit.failedReason?.exception_message || hit.taskResultDesc || hit.errorMessage || hit.errorType || '';
        if (!reason) {
          try {
            const fr = await transport.request(t.account, 'failedReason', { taskId: t.taskId });
            reason = fr?.exception_message || fr?.failedReason || fr?.msg || (typeof fr === 'string' ? fr : '');
          } catch (_) {}
        }
        if (isDead(t.id)) return;
        const rhCode = hit.errorCode || hit.code || '';
        const hasRefs = Boolean(t.imageId || (Array.isArray(t.imageIds) && t.imageIds.length) || (Array.isArray(t.draft?.imageIds) && t.draft.imageIds.length) || (Array.isArray(t.draft?.images) && t.draft.images.length));
        const rhDiag = root.BAMPolicyGuard?.diagnosePolicyBlock
          ? root.BAMPolicyGuard.diagnosePolicyBlock({
              platform: 'runninghub',
              code: rhCode,
              error: String(reason),
              explicitPolicy: Number(rhCode) === 307 || Number(rhCode) === 308,
              rawReason: String(reason),
              hasRefImages: hasRefs
            })
          : ((Number(rhCode) === 307 || Number(rhCode) === 308)
              ? { isPolicyBlock: true, policyKind: 'prompt_safety', badgeLabel: '敏感内容审核拦截', remediationHint: '触发 RunningHub 内容安全审核拦截（未伤账号、不扣配额）。请点击「改词重投」或「去图重投」后再试。' }
              : { isPolicyBlock: false });
        t.status = 'failed';
        t.error = `远端任务 ${status}${reason ? '：' + String(reason).slice(0, 140) : ''}（未重新提交）`;
        if (rhDiag?.isPolicyBlock) {
          t.policy = true;
          t.policyBlocked = true;
          t.policyKind = rhDiag.policyKind;
          t.policyBadge = rhDiag.badgeLabel;
          t.remediationHint = rhDiag.remediationHint;
          t.pointsCharged = false;
          t.retryableByAi = false;
          t.stage = `失败（${rhDiag.badgeLabel}）`;
        }
        delete t.nextPoll;
        rlog(rhDiag?.isPolicyBlock ? 'warn' : 'error', t, t.error);
        await save(t); return;
      }
      if (status !== 'SUCCESS') {
        if (elapsed >= maxRunMs) { await failMissingOrTimeout(); return; }
        t.stage = `远端 ${status === 'RUNNING' ? '生成中' : status === 'QUEUED' ? '排队中' : (status || '等待状态')}`;
        await save(t);
        return;
      }
      if (!t.genMs && t.startedAt) t.genMs = Date.now() - t.startedAt; // 远端生成用时（提交成功 → 生成完成）
      const rawUrl = hit.fileUrl || hit.file_url || (Array.isArray(hit.fileList) && hit.fileList[0]?.fileUrl) || '';
      const url = typeof rawUrl === 'string' ? rawUrl : '';
      if (!/^https?:\/\//i.test(url)) {
        if (elapsed >= maxRunMs) { await failMissingOrTimeout(); return; }
        t.status = 'running';
        t.stage = '生成完成，等待下载地址';
        await save(t);
        return;
      }
      t.outputUrl = url; t.status = 'downloading'; t.stage = '下载视频'; t.nextPoll = Date.now() + 2000;
      remoteRunningIds.delete(t.id);
      downloadingActive.add(t.id);
      rlog('info', t, `远端生成完成，开始下载视频 -> ${t.filename}`);
      await save(t);
      // 进入下载阶段后立即释放账号槽位，允许下一条任务即刻接力上机，下载在后台独立推进
      if (typeof onSlotReleased === 'function') onSlotReleased();
      void tick().catch(() => {});
      await download(t);
    }
    const isBrowserExtEnv = () => typeof location === 'object' && /^moz-extension:/i.test(location.protocol || '') && typeof fetch === 'function';

    async function rhAria2Download(t, opts = {}) {
      if (!isBrowserExtEnv() || !t.outputUrl) return false;
      const helperBase = root.BAM_HELPER_ORIGIN || 'http://127.0.0.1:19773';
      const extOrig = (typeof api !== 'undefined' && api?.runtime?.getURL ? api.runtime.getURL('') : location.origin).replace(/\/+$/, '');
      const u = helperBase + '/aria2?url=' + encodeURIComponent(t.outputUrl) + '&subpath=' + encodeURIComponent(t.filename || 'RunningHub/video.mp4') + '&ext=' + encodeURIComponent(extOrig);
      const r = await fetch(u, { method: 'POST', headers: { 'X-BAM-Local': '1' }, signal: AbortSignal.timeout(5000) }).catch(() => null);
      if (!r || !r.ok) return false;
      const start = await r.json().catch(() => null);
      if (!start?.ok || !start.id) return false;
      let lastPct = -1;
      let lastProgressAt = Date.now();
      const queuedSince = Date.now();
      const STALL_MS = 40000;
      const MAX_QUEUE_WAIT_MS = 90000;
      const deadline = Date.now() + 12 * 60000;
      while (Date.now() < deadline) {
        if (isDead(t.id)) return true;
        await new Promise(res => setTimeout(res, 750));
        if (isDead(t.id)) return true;
        const sr = await fetch(helperBase + '/aria2status?id=' + encodeURIComponent(start.id) + '&ext=' + encodeURIComponent(extOrig), { method: 'POST', headers: { 'X-BAM-Local': '1' }, signal: AbortSignal.timeout(5000) }).catch(() => null);
        if (!sr || !sr.ok) {
          if (Date.now() - lastProgressAt > STALL_MS) return false;
          continue;
        }
        const st = await sr.json().catch(() => null);
        if (!st) continue;
        if (st.state === 'complete' && st.fileSize >= MIN_VALID_VIDEO_BYTES) {
          t.file = st.path;
          if (!opts.deferFinalize) {
            await awaitPendingRhCloud(t);
            if (isDead(t.id)) return true;
            t.cloudOnly = false;
            t.status = 'done';
            t.stage = '已下载';
            t.error = '';
            t.doneAt = t.doneAt || Date.now();
            delete t.nextPoll;
            delete t.downloadId;
            delete t.dlRetries;
            await save(t);
            if (t.module !== 'qc_h3') await balance(t.account).catch(() => {});
            rlog('info', t, `已通过高速流式通道下载完成 -> ${st.path}`);
          }
          return true;
        }
        if (st.state === 'failed') return false;
        if (st.state === 'queued') {
          if (Date.now() - queuedSince > MAX_QUEUE_WAIT_MS) return false;
          lastProgressAt = Date.now();
          continue;
        }
        const pct = Number(st.pct) || 0;
        if (pct > lastPct) {
          lastProgressAt = Date.now();
          if (pct >= lastPct + 5 || lastPct < 0) {
            lastPct = pct;
            t.stage = `下载视频 ${pct}%`;
            await save(t);
          }
        } else if (Date.now() - lastProgressAt > STALL_MS) {
          rlog('warn', t, `流式下载停滞超 40 秒（${pct}%），自动切换分片并发下载`);
          return false;
        }
      }
      return false;
    }

    async function rhFastFetchBlob(url, onProgress, taskId = '') {
      if (!isBrowserExtEnv() || typeof Blob !== 'function' || typeof URL?.createObjectURL !== 'function') return null;
      const probe = await fetch(url, { headers: { Range: 'bytes=0-0' }, credentials: 'omit', signal: AbortSignal.timeout(12000) }).catch(() => null);
      if (probe && probe.status === 206) {
        const cr = probe.headers?.get?.('content-range') || '';
        const m = cr.match(/\/(\d+)$/);
        const total = m ? Number(m[1]) : 0;
        try { if (probe.arrayBuffer) await probe.arrayBuffer(); } catch (_) {}
        if (total > LARGE_MEDIA_STREAM_BYTES) return null;
        if (total > 256 * 1024) {
          const CHUNK = 512 * 1024;
          const ranges = [];
          for (let start = 0; start < total; start += CHUNK) ranges.push([start, Math.min(total - 1, start + CHUNK - 1)]);
          const parts = new Array(ranges.length);
          let nextIdx = 0, loaded = 0;
          await Promise.all(Array.from({ length: Math.min(4, ranges.length) }, async () => {
            while (nextIdx < ranges.length) {
              if (taskId && isDead(taskId)) throw Error('已取消');
              const i = nextIdx++, [start, end] = ranges[i];
              let buf = null;
              for (let attempt = 0; attempt < 3; attempt++) {
                try {
                  const r = await fetch(url, { headers: { Range: `bytes=${start}-${end}` }, credentials: 'omit', signal: AbortSignal.timeout(25000) });
                  if (r.status !== 206) throw Error('status ' + r.status);
                  buf = await r.arrayBuffer();
                  if (buf.byteLength !== end - start + 1) throw Error('short read');
                  break;
                } catch (e) {
                  if (attempt === 2) throw e;
                  await new Promise(res => setTimeout(res, 600 * (attempt + 1)));
                }
              }
              parts[i] = buf;
              loaded += buf.byteLength;
              onProgress?.(loaded, total);
            }
          }));
          return new Blob(parts, { type: 'video/mp4' });
        }
      } else if (probe) {
        try { probe.body?.cancel?.(); } catch (_) {}
      }
      // Single-stream fetch fallback with 25s per-chunk stall guard
      const resp = await fetch(url, { credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(90000) });
      if (!resp.ok) throw Error('HTTP ' + resp.status);
      const total = Number(resp.headers?.get?.('content-length') || 0) || 0;
      if (total > LARGE_MEDIA_STREAM_BYTES) {
        try { await resp.body?.cancel?.(); } catch (_) {}
        return null;
      }
      if (resp.body && typeof resp.body.getReader === 'function') {
        const reader = resp.body.getReader();
        const chunks = [];
        let loaded = 0;
        for (;;) {
          if (taskId && isDead(taskId)) { try { await reader.cancel(); } catch (_) {} throw Error('已取消'); }
          let tm = null;
          const step = await Promise.race([
            reader.read(),
            new Promise((_, rej) => { tm = setTimeout(() => rej(Error('stream read timeout')), 25000); })
          ]).finally(() => { if (tm) clearTimeout(tm); });
          if (step.done) break;
          if (step.value?.byteLength) {
            loaded += step.value.byteLength;
            if (loaded > LARGE_MEDIA_STREAM_BYTES) {
              try { await reader.cancel(); } catch (_) {}
              return null;
            }
            chunks.push(step.value);
            if (total > 0) onProgress?.(loaded, total);
          }
        }
        if (loaded >= MIN_VALID_VIDEO_BYTES) return new Blob(chunks, { type: 'video/mp4' });
      }
      return null;
    }

    async function download(t) {
      if (isDead(t.id)) return;
      const effMode = t.deliveryMode
        || (typeof deps.getDefaultDeliveryMode === 'function' ? deps.getDefaultDeliveryMode() : '')
        || (t.remoteOwned ? 'cloud' : 'local');
      const wantCloud = hasCloudDeliver(deps)
        && Boolean(effMode === 'cloud' || effMode === 'both' || t.uploadToDrive || t.autoSendToReview || t.remoteOwned);
      if (!t.filename) t.filename = `${safeName(t.productName || 'RunningHub')}_${t.id}.mp4`;

      if (effMode === 'cloud' && hasCloudDeliver(deps) && t.outputUrl && t.downloadId == null) {
        t.stage = '云端直传网盘/云端 AI…'; await save(t);
        const cloudTask = { ...t, deliveryMode: effMode, filename: t.filename, file: t.file || t.filename };
        const cr = await invokeCloudDeliver(deps, cloudTask, t.outputUrl, { skipLocal: true });
        if (isDead(t.id)) return;
        if (cr && cr.handled && cr.skipLocalDownload) {
          t.cloudOnly = true; t.file = ''; t.cloudVideoUrl = cr.cloudVideoUrl || '';
          if (cr.driveViewUrl) t.driveViewUrl = cr.driveViewUrl;
          if (cr.driveDownloadUrl) t.driveDownloadUrl = cr.driveDownloadUrl;
          t.status = 'done'; t.stage = '已云端交付'; t.error = ''; t.doneAt = t.doneAt || Date.now();
          delete t.nextPoll; delete t.dlRetries;
          await save(t);
          scheduleSlimAfterDone();
          if (t.module !== 'qc_h3') await balance(t.account).catch(() => {});
          return;
        }
        throw Error(cr?.error || '云端直传失败（仅云端模式不标记完成）');
      }
      if (isDead(t.id)) return;
      const deliverCloudAfterLocal = async () => {
        if (!wantCloud || effMode === 'cloud' || !t.outputUrl || t.cloudVideoUrl || t.driveViewUrl || rhCloudInFlight.has(t.id)) return;
        t._cloudTriggered = true;
        const cloudTask = { ...t, deliveryMode: effMode, filename: t.filename, file: t.file || t.filename };
        const cloudPromise = Promise.resolve().then(() => invokeCloudDeliver(deps, cloudTask, t.outputUrl, { skipLocal: false }));
        rhCloudInFlight.set(t.id, cloudPromise);
        const [cloudSettled] = await Promise.allSettled([cloudPromise]);
        rhCloudInFlight.delete(t.id);
        applyRhCloudSettled(t, cloudSettled);
        if (t.cloudError) {
          t._cloudTriggered = false;
          t.cloudRetryPending = true;
          rlog('warn', t, `云端双存回传失败，已入后台补传队列：${t.cloudError}`);
          try { root.BAMGDrive?.enqueueRetry?.(t); } catch (_) {}
          try { deps.enqueueCloudRetry?.(t); } catch (_) {}
        }
      };
      if (t.downloadId != null) {
        const [d] = await api.downloads.search({ id: t.downloadId });
        if (isDead(t.id)) return;
        if (d?.state === 'complete' && d.exists !== false) {
          revokeRhBlob(t.id);
          const minSize = isBrowserExtEnv() ? MIN_VALID_VIDEO_BYTES : 1;
          if (!(d.fileSize >= minSize)) { delete t.downloadId; throw Error('下载文件为空或损坏，请重试下载'); }
          t.file = d.filename;
          await awaitPendingRhCloud(t);
          if (isDead(t.id)) return;
          await deliverCloudAfterLocal();
          if (isDead(t.id)) return;
          t.cloudOnly = false; t.status = 'done'; t.stage = '已下载'; t.error = ''; t.doneAt = t.doneAt || Date.now();
          delete t.nextPoll; delete t.dlRetries; delete t._dlBytes; delete t._dlMoveAt;
          await save(t);
          scheduleSlimAfterDone();
          if (t.module !== 'qc_h3') await balance(t.account).catch(() => {}); // 完成后更新积分；qc_h3 免费通道无需再读积分，立即释放并关闭容器
          return;
        }
        if (d?.state === 'in_progress') {
          const got = Number(d.bytesReceived) || 0;
          const tot = Number(d.totalBytes) || 0;
          if (got > (t._dlBytes || 0) || !t._dlMoveAt) {
            t._dlBytes = got;
            t._dlMoveAt = Date.now();
          } else if (Date.now() - t._dlMoveAt > 35000) {
            void api.downloads?.cancel?.(t.downloadId).catch(() => {});
            revokeRhBlob(t.id);
            delete t.downloadId; delete t._dlBytes; delete t._dlMoveAt;
            throw Error('下载停滞超 35 秒，正在自动切换通道重连下载');
          }
          const nextStage = tot > 0
            ? `下载视频 ${Math.min(99, Math.floor((got * 100) / tot))}%`
            : (got > 0 ? `下载视频 ${(got / 1048576).toFixed(1)}MB` : '下载视频');
          t.nextPoll = Date.now() + 1500;
          if (nextStage !== t.stage) { t.stage = nextStage; await save(t); }
          return;
        }
        revokeRhBlob(t.id);
        if (d?.state === 'interrupted') { delete t.downloadId; delete t._dlBytes; delete t._dlMoveAt; throw Error('下载中断，可点击重试下载原任务'); }
        delete t.downloadId; delete t._dlBytes; delete t._dlMoveAt; throw Error('下载记录不存在，可点击重试下载原任务');
      }

      const needDualCloud = Boolean(wantCloud && effMode !== 'cloud' && t.outputUrl && !t.cloudVideoUrl && !t.driveViewUrl && !rhCloudInFlight.has(t.id));
      const runLocalStart = async (deferFinalize = false) => {
        // Discover a download interrupted between browser acceptance and saving its ID.
        const found = (await api.downloads.search({ query: [t.id], limit: 50 })).find(d => d && d.state !== 'interrupted' && String(d.filename || '').replace(/\\/g, '/').endsWith(t.filename));
        if (isDead(t.id)) return 'dead';
        if (found) {
          t.downloadId = found.id;
          if (found.state === 'complete' && found.exists !== false && found.fileSize > 0) {
            t.file = found.filename;
            if (!deferFinalize) {
              await awaitPendingRhCloud(t);
              t.cloudOnly = false; t.status = 'done'; t.stage = '已下载'; t.error = ''; t.doneAt = t.doneAt || Date.now();
              delete t.nextPoll; delete t.dlRetries;
              await save(t);
              scheduleSlimAfterDone();
              if (t.module !== 'qc_h3') await balance(t.account).catch(() => {});
            }
            return 'complete';
          }
          t._dlMoveAt = Date.now(); t.nextPoll = Date.now() + 1500; await save(t);
          return 'in_progress';
        }

        // Fast Path 1: Native helper streaming downloader (/aria2 IOUtils with 20s header + 30s read stall timeout & live %)
        if (await rhAria2Download(t, { deferFinalize }).catch(() => false)) return 'aria2';
        if (isDead(t.id)) return 'dead';

        // Fast Path 2: 4-connection parallel HTTP Range chunk fetcher (<= 64 MiB only) -> local Blob -> instant browser download save
        let blobUrl = '';
        if (isBrowserExtEnv()) {
          let lastPct = -1;
          const blob = await rhFastFetchBlob(t.outputUrl, (loaded, total) => {
            const pct = Math.min(99, Math.floor((loaded * 100) / total));
            if (pct >= lastPct + 8) {
              lastPct = pct;
              t.stage = `下载视频 ${pct}%`;
              void save(t).catch(() => {});
            }
          }, t.id).catch(() => null);
          if (isDead(t.id)) return 'dead';
          if (blob && blob.size >= MIN_VALID_VIDEO_BYTES) {
            await assertValidMediaBlob(blob, '视频文件');
            blobUrl = URL.createObjectURL(blob);
            rhBlobUrls.set(t.id, blobUrl);
          }
        }

        // Path 3: Browser downloads API (with container cookieStoreId when available so container proxy/session is honored)
        const dlOpts = {
          url: blobUrl || t.outputUrl,
          filename: t.filename,
          conflictAction: 'uniquify',
          saveAs: false,
          ...(!blobUrl && /^firefox-container-/.test(String(t.account || '')) ? { cookieStoreId: t.account } : {})
        };
        const dlId = await api.downloads.download(dlOpts);
        if (isDead(t.id)) {
          if (dlId != null) void api.downloads?.cancel?.(dlId).catch(() => {});
          revokeRhBlob(t.id);
          return 'dead';
        }
        t.downloadId = dlId;
        t._dlBytes = 0;
        t._dlMoveAt = Date.now();
        t.nextPoll = Date.now() + 1200;
        await save(t);
        const maxFastChecks = blobUrl ? 20 : (deferFinalize ? 6 : 0);
        const minSize = isBrowserExtEnv() ? MIN_VALID_VIDEO_BYTES : 1;
        for (let w = 0; w < maxFastChecks && !isDead(t.id); w++) {
          if (w > 0 || blobUrl) await new Promise(res => setTimeout(res, blobUrl ? 250 : 50));
          const [bd] = await api.downloads.search({ id: dlId }).catch(() => []);
          if (bd?.state === 'complete' && bd.exists !== false && bd.fileSize >= minSize) {
            revokeRhBlob(t.id);
            t.file = bd.filename;
            if (!deferFinalize) {
              await awaitPendingRhCloud(t);
              t.cloudOnly = false; t.status = 'done'; t.stage = '已下载'; t.error = ''; t.doneAt = t.doneAt || Date.now();
              delete t.nextPoll; delete t.dlRetries; delete t._dlBytes; delete t._dlMoveAt;
              await save(t);
              scheduleSlimAfterDone();
              if (t.module !== 'qc_h3') await balance(t.account).catch(() => {});
            }
            return 'complete';
          }
          if (bd?.state === 'interrupted') break;
          if (!blobUrl && bd?.state === 'in_progress') break;
        }
        return 'in_progress';
      };

      if (needDualCloud) {
        // 双存模式：先本地落盘并写入 t.file，再调用 cloudDeliver；云端失败入后台重试队列
        const localRes = await runLocalStart(true);
        if (isDead(t.id)) return;
        if (t.file && (localRes === 'complete' || localRes === 'aria2')) {
          await deliverCloudAfterLocal();
          if (isDead(t.id)) return;
          t.cloudOnly = false;
          t.status = 'done';
          t.stage = '已下载';
          t.error = '';
          t.doneAt = t.doneAt || Date.now();
          delete t.nextPoll; delete t.dlRetries; delete t._dlBytes; delete t._dlMoveAt;
          if (localRes === 'aria2') delete t.downloadId;
          await save(t);
          scheduleSlimAfterDone();
          if (t.module !== 'qc_h3') await balance(t.account).catch(() => {});
          if (localRes === 'aria2') rlog('info', t, `已通过高速流式通道下载完成 -> ${t.file}`);
          return;
        }
        await save(t);
        return;
      }

      await runLocalStart(false);
    }
    async function releaseAccountIfIdle(acct) {
      if (!acct) return;
      try {
        const tasks = await DB.allRhTasks();
        const stillBusy = tasks.some(x => x.account === acct && !terminal(x) && x.status !== 'queued');
        if (!stillBusy && !(root.BAMRhWorkingAccounts?.() || []).includes(acct)) {
          await transport.close?.(acct);
        }
      } catch (_) {}
    }
    async function resolveAccountForTask(t) {
      const identities = await queryActiveIdentities();
      if (t.account && identities.some(a => a.cookieStoreId === t.account)) return t.account;
      if (t.accountName) {
        const byName = identities.find(a => a.name === t.accountName);
        if (byName) {
          t.account = byName.cookieStoreId;
          await save(t);
          return t.account;
        }
      }
      const s = await deps.accounts().catch(() => ({ accounts: {} }));
      for (const a of identities) {
        const r = s?.accounts?.[a.cookieStoreId];
        if (!r || ['bad', 'failed'].includes(r.status)) continue;
        const knownMail = r?.email || root.BAMContainerCoordinator?.getKnownEmail?.(a.cookieStoreId) || '';
        const probeLr = root.BAMGlobalScheduler?.tryAcquire?.({
          platformId: 'runninghub',
          containerId: a.cookieStoreId,
          emailKey: knownMail,
          taskId: 'rh_resolve:' + t.id,
          kind: 'poll'
        });
        if (probeLr && !probeLr.ok) continue;
        const probeLeaseId = probeLr?.lease?.leaseId || '';
        try {
          const hit = rows(await transport.request(a.cookieStoreId, 'history', { size: 50, current: 1, taskType: ['WORKFLOW', 'WEBAPP'] })).find(x => remoteId(x.taskId) === t.taskId);
          if (hit) {
            t.account = a.cookieStoreId;
            t.accountName = a.name;
            await save(t);
            return t.account;
          }
        } catch (_) {
        } finally {
          if (probeLeaseId) { try { root.BAMGlobalScheduler?.release?.(probeLeaseId); } catch (_) {} }
        }
      }
      return t.account;
    }
    async function work(t, leaseInfo = null) {
      const leaseId = leaseInfo?.lease?.leaseId || '';
      const leaseHb = leaseId && root.BAMGlobalScheduler?.renew
        ? setInterval(() => { try { root.BAMGlobalScheduler.renew(leaseId); } catch (_) {} }, 45_000)
        : null;
      leaseHb?.unref?.();
      if (isDead(t.id) || active.has(t.id)) {
        if (leaseHb) clearInterval(leaseHb);
        if (leaseId) { try { root.BAMGlobalScheduler?.release?.(leaseId); } catch (_) {} }
        return;
      }
      active.add(t.id);
      if (leaseId && leaseInfo?.lease?.kind === 'task') leasedTaskIds.add(t.id);
      if (t.status === 'downloading') downloadingActive.add(t.id);
      let prevAccount = t.account;
      let holdsAccountSlot = false;
      const releaseSlot = () => {
        if (prevAccount && holdsAccountSlot) {
          holdsAccountSlot = false;
          const left = (activeAccountCounts.get(prevAccount) || 1) - 1;
          if (left > 0) activeAccountCounts.set(prevAccount, left);
          else activeAccountCounts.delete(prevAccount);
        }
      };
      try {
        if (t.taskId && t.status !== 'downloading') {
          await resolveAccountForTask(t).catch(() => {});
          if (isDead(t.id)) return;
          const identities = await queryActiveIdentities();
          if (!t.account || !identities.some(a => a.cookieStoreId === t.account)) {
            t.status = 'failed';
            t.error = '原所属 RunningHub 账号容器已移除，无法继续查询远端结果';
            t.stage = t.error;
            delete t.nextPoll;
            rlog('error', t, t.error);
            await save(t);
            return;
          }
        }
        prevAccount = t.account;
        holdsAccountSlot = t.status !== 'downloading';
        if (prevAccount && holdsAccountSlot) activeAccountCounts.set(prevAccount, (activeAccountCounts.get(prevAccount) || 0) + 1);
        if (t.taskId) { if (t.status === 'downloading') await download(t); else await query(t, releaseSlot); }
        else if (!t.attemptedAt) await submit(t);
      } catch (e) {
        if (isDead(t.id)) return;
        t.error = String(e.message || e).slice(0, 250);
        const rhErrNum = Number(e?.code);
        const rhHasRefs = Boolean(t.imageId || (Array.isArray(t.imageIds) && t.imageIds.length) || (Array.isArray(t.draft?.imageIds) && t.draft.imageIds.length) || (Array.isArray(t.draft?.images) && t.draft.images.length));
        const rhPolicyDiag = root.BAMPolicyGuard?.diagnosePolicyBlock
          ? root.BAMPolicyGuard.diagnosePolicyBlock({
              platform: 'runninghub',
              code: e?.code || '',
              error: t.error,
              explicitPolicy: rhErrNum === 307 || rhErrNum === 308 || e?.policy === true,
              policy: rhErrNum === 307 || rhErrNum === 308 || e?.policy === true,
              rawReason: t.error,
              hasRefImages: rhHasRefs
            })
          : ((rhErrNum === 307 || rhErrNum === 308 || e?.policy === true)
              ? { isPolicyBlock: true, policyKind: 'prompt_safety', badgeLabel: '敏感内容审核拦截', remediationHint: '触发 RunningHub 内容安全审核拦截（未伤账号、不扣配额）。请点击「改词重投」或「去图重投」后再试。' }
              : { isPolicyBlock: false });
        if (rhPolicyDiag?.isPolicyBlock) {
          t.status = 'failed';
          t.policy = true;
          t.policyBlocked = true;
          t.policyKind = rhPolicyDiag.policyKind;
          t.policyBadge = rhPolicyDiag.badgeLabel;
          t.remediationHint = rhPolicyDiag.remediationHint;
          t.pointsCharged = false;
          t.retryableByAi = false;
          t.stage = `失败（${rhPolicyDiag.badgeLabel}）`;
          remoteRunningIds.delete(t.id);
          delete t.nextPoll;
          rlog('warn', t, `内容政策拦截（未伤账号，${rhPolicyDiag.badgeLabel}）：${t.error}`);
          try { await save(t); } catch (_) {}
          return;
        }
        rlog('error', t, `任务步骤出错（stage=${t.stage || ''}）：${t.error}`);
        const maxDlRetries = deps.maxDownloadRetries ?? (isBrowserExtEnv() ? 3 : 0);
        if (t.taskId && t.status === 'downloading' && (t.dlRetries || 0) < maxDlRetries) {
          t.dlRetries = (t.dlRetries || 0) + 1;
          revokeRhBlob(t.id);
          delete t.downloadId;
          delete t._dlBytes;
          delete t._dlMoveAt;
          if (t.dlRetries >= 2) {
            t.outputUrl = '';
            t.status = 'running';
            t.stage = `重新获取下载地址并重试（${t.dlRetries}/${maxDlRetries}）`;
          } else {
            t.stage = `下载中断，自动重连下载（${t.dlRetries}/${maxDlRetries}）`;
          }
          t.error = '';
          t.nextPoll = Date.now() + 1800;
        }
        else if (t.taskId && t.status !== 'downloading') {
          const runAge = Date.now() - (t.submittedAt || t.attemptedAt || t.createdAt || Date.now());
          if (runAge > maxRunMs) {
            t.status = 'failed';
            remoteRunningIds.delete(t.id);
            delete t.nextPoll;
          } else {
            t.stage = t.error;
            t.nextPoll = Date.now() + 25000;
          }
        }
        else if (!t.taskId && !t.attemptedAt && e.noFreeQuota) {
          // 今日 H3 免费额度已用完（防扣费拦截）：已记入今日已用，任务回到排队自动切下一个账号
          t.avoid = [...new Set([...(t.avoid || []), t.account])];
          t.avoidDay = beijingDayStart();
          t.status = 'queued'; t.stage = '今日免费额度已用，换下一个账号'; delete t.account; t.error = '';
        }
        else if (!t.taskId && !t.attemptedAt && e.noPoints) {
          // 没积分：记入本任务避让列表，且 eligible() 绝不再回退重挑已避让号；静默排队等新账号或次日刷新
          t.avoid = [...new Set([...(t.avoid || []), t.account])];
          t.avoidDay = beijingDayStart();
          t.status = 'queued'; t.stage = '等待有积分的空闲账号'; delete t.account; t.error = '';
        }
        else if (!t.taskId && !t.attemptedAt && (Number(e.code) === 414 || /NOT_ENOUGH_POWER_VALUE/i.test(String(e.message || '')))) {
          // 余额 >0 但不够本次付费工作流扣费（code 414）：记入避让列表，若有其他候选号（含当前忙碌号）则自动换号排队，仅在所有账号均已尝试过时才失败
          t.avoid = [...new Set([...(t.avoid || []), t.account])];
          t.avoidDay = beijingDayStart();
          const remaining = await eligible(new Set(t.avoid), t.module, { includeBusy: true }).catch(() => []);
          if (remaining.length > 0) {
            t.status = 'queued';
            t.stage = '当前号积分不够本工作流，换更高积分账号';
            delete t.account;
            t.error = '';
          } else {
            t.status = 'failed';
            t.error = '所有已选 RunningHub 账号积分均不足以运行当前付费工作流（若需免费生片请改用 H3 快捷通道 qc_h3，或为账号充值积分）';
            t.stage = t.error;
          }
        }
        else if (!t.taskId && !t.attemptedAt && !t.uncertain && [403, 412, 423, 424, 433, 4430, 4437, 4438].includes(Number(e.code)) && (t.switchCount || 0) < 3) {
          if (t.account) accountCooldownUntil.set(t.account, Date.now() + RH_ACCOUNT_COOLDOWN_MS);
          t.switchCount = (t.switchCount || 0) + 1;
          t.avoid = [...new Set([...(t.avoid || []), t.account])];
          t.avoidDay = beijingDayStart();
          t.status = 'queued'; t.stage = '换账号重试';
          delete t.account; t.error = '';
        }
        else t.status = 'failed';
        try { await save(t); } catch (_) { /* write fence remains; never replay create */ }
      } finally {
        active.delete(t.id);
        leasedTaskIds.delete(t.id);
        downloadingActive.delete(t.id);
        if (terminal(t) || t.status === 'queued' || t.status === 'crash_uncertain') {
          remoteRunningIds.delete(t.id);
        }
        if (terminal(t)) revokeRhBlob(t.id);
        releaseSlot();
        if (prevAccount && (terminal(t) || t.status === 'queued' || t.account !== prevAccount)) {
          await releaseAccountIfIdle(prevAccount);
        }
        if (leaseHb) clearInterval(leaseHb);
        if (leaseId) {
          try { root.BAMGlobalScheduler?.release?.(leaseId); } catch (_) {}
        }
        getSharedPool()?.wakeAll?.();
        try { root.BAMGlobalScheduler?.requestPump?.('runninghub:done'); } catch (_) {}
        if (!removedIds.has(t.id) && (terminal(t) || t.status === 'queued')) void tick().catch(() => {});
      }
    }
    const getSharedPool = () => deps.sharedPool || deps.flowTasks?.sharedPool || root.BAMSharedPool || null;
    const bypassGlobalLaunchGate = deps.startGapMinMs === 0 && deps.startGapMaxMs === 0;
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
    let lastBusySet = new Set();
    let slimDebounceTimer = null;
    let trimOnceTimer = null;
    function stopTickInterval() {
      if (timer) { clearInterval(timer); timer = null; }
    }
    function ensureTickInterval() {
      if (!connected || timer) return;
      timer = setInterval(() => tick().catch(() => {}), 5000);
      timer?.unref?.();
    }
    function armCooldownWake(targetTs) {
      if (cooldownWakeTimer) { clearTimeout(cooldownWakeTimer); cooldownWakeTimer = null; }
      if (!(targetTs > 0)) return;
      const delay = Math.max(200, Math.min(2147483647, targetTs - Date.now() + 100));
      cooldownWakeTimer = setTimeout(() => {
        cooldownWakeTimer = null;
        ensureTickInterval();
        tick().catch(() => {});
      }, delay);
      cooldownWakeTimer?.unref?.();
    }
    async function slimCompletedRhTasks(opts = {}) {
      await loaded;
      const nowTs = Number(opts.now) || Date.now();
      const maxAgeMs = Number(opts.maxAgeMs) > 0 ? Number(opts.maxAgeMs) : SLIM_AGE_MS;
      const keepLatest = Number.isFinite(Number(opts.keepLatest)) ? Number(opts.keepLatest) : SLIM_KEEP_LATEST;
      const all = await DB.allRhTasks();
      const done = all
        .filter(x => x && x.status === 'done' && !active.has(x.id))
        .sort((a, b) => ((b.doneAt || b.updatedAt || b.createdAt || 0) - (a.doneAt || a.updatedAt || a.createdAt || 0)));
      if (done.length <= keepLatest) return { slimmed: 0, bytesSaved: 0 };
      const candidates = done.slice(keepLatest).filter(x => {
        const ts = x.doneAt || x.updatedAt || x.createdAt || 0;
        return ts > 0 && (nowTs - ts) > maxAgeMs;
      });
      let slimmed = 0;
      let bytesSaved = 0;
      for (const t of candidates) {
        let changed = false;
        if (Array.isArray(t.assets) && t.assets.length > 0) {
          const primary = t.assets[0];
          if (primary?.blob && primary.blob.size > 8192) {
            const before = primary.blob.size;
            const thumb = await downsampleImageBlobToThumb(primary.blob, SLIM_MAX_DIM, 0.72);
            if (thumb && thumb !== primary.blob) {
              primary.blob = thumb;
              primary.type = 'image/jpeg';
              bytesSaved += Math.max(0, before - thumb.size);
              changed = true;
            }
          }
          if (t.assets.length > 1) {
            for (let i = 1; i < t.assets.length; i++) {
              if (t.assets[i]?.blob?.size) bytesSaved += t.assets[i].blob.size;
            }
            t.assets = [t.assets[0]];
            changed = true;
          }
        }
        if (t.audioAsset?.blob) {
          bytesSaved += t.audioAsset.blob.size || 0;
          t.audioAsset = { name: t.audioAsset.name || 'audio', type: t.audioAsset.type || '', slimmed: true };
          changed = true;
        }
        if (changed) {
          t._slimmed = true;
          await DB.putRhTask(t);
          slimmed++;
        }
      }
      return { slimmed, bytesSaved };
    }
    function scheduleSlimAfterDone() {
      if (slimDebounceTimer) clearTimeout(slimDebounceTimer);
      slimDebounceTimer = setTimeout(() => {
        slimDebounceTimer = null;
        serialize(() => slimCompletedRhTasks()).catch(() => {});
      }, 15000);
      slimDebounceTimer?.unref?.();
    }
    root.BAMRhStorageSlim = slimCompletedRhTasks;
    root.BAMRhActiveCount = () => Math.max(active.size, remoteRunningIds.size);
    const registerCoordinator = () => {
      root.BAMContainerCoordinator?.registerProvider?.('runninghub', () => ({
        busyIds: [...lastBusySet],
        emailsById: {}
      }));
    };
    registerCoordinator();
    root.BAMRhBusyAccounts = () => [...lastBusySet];
    async function tick() {
      if (ticking) { tickAgain = true; return; }
      ticking = true;
      try {
        await loaded;
        const tasks = await DB.allRhTasks();
        // 同步 remoteRunningIds 与真实持久化任务集合（避免陈旧 ID 泄漏）
        remoteRunningIds.clear();
        for (const t of tasks) {
          if (t.status === 'running' && t.taskId && !isDead(t.id)) remoteRunningIds.add(t.id);
        }
        const acctState = await deps.accounts().catch(() => ({ accounts: {} }));
        const concOf = id => normRhConcurrency(acctState?.accounts?.[id]?.concurrency);
        // RunningHub 并发上限严格服从全局并发设置（最高不超过 RH_MAX_CONCURRENCY，绝不硬地板 >=5）
        const totalLimit = Math.min(RH_MAX_CONCURRENCY, Math.max(1, Number(deps.concurrency?.()) || RH_MAX_CONCURRENCY));
        const cap = totalLimit;
        const busyCounts = new Map();
        for (const t of tasks) {
          // 下载阶段不占用账号生成并发位，立即释放给下一条排队任务
          if (!terminal(t) && t.status !== 'queued' && t.status !== 'paused' && t.status !== 'crash_uncertain' && t.status !== 'downloading' && t.account) {
            busyCounts.set(t.account, (busyCounts.get(t.account) || 0) + 1);
          }
        }
        for (const [accId, cnt] of activeAccountCounts.entries()) {
          if (cnt > (busyCounts.get(accId) || 0)) busyCounts.set(accId, cnt);
        }
        const busy = new Set(busyCounts.keys());
        lastBusySet = busy;
        await transport.closeIdle?.(new Set([...busy, ...(root.BAMRhWorkingAccounts?.() || [])]));
        const genActiveCount = () => {
          const ids = new Set(remoteRunningIds);
          for (const id of active) if (!downloadingActive.has(id)) ids.add(id);
          return ids.size;
        };
        const pollActiveCount = () => {
          let c = 0;
          for (const id of active) if (!downloadingActive.has(id)) c++;
          return c;
        };
        // Poll old tasks even when new submissions are paused; downloading tasks never block or wait on generation cap.
        for (const t of tasks) {
          if (!(t.taskId && !terminal(t) && t.status !== 'crash_uncertain' && !isDead(t.id) && !active.has(t.id) && (t.nextPoll || 0) <= Date.now() && (t.status === 'downloading' || pollActiveCount() < Math.max(cap, RH_MAX_CONCURRENCY)))) continue;
          const knownMail = t.account ? (acctState?.accounts?.[t.account]?.email || root.BAMContainerCoordinator?.getKnownEmail?.(t.account) || '') : '';
          const pollLr = t.account ? root.BAMGlobalScheduler?.tryAcquire?.({
            platformId: 'runninghub',
            containerId: t.account,
            emailKey: knownMail,
            taskId: t.id,
            kind: 'poll'
          }) : null;
          if (pollLr && !pollLr.ok) continue;
          void work(t, pollLr);
        }
        if (settings.running) {
          const todayStart = beijingDayStart();
          const sp = getSharedPool();
          let occupied = busy.size;
          for (const t of tasks.filter(t => t.status === 'queued' && !t.attemptedAt && !isDead(t.id) && !active.has(t.id))) {
            if (!settings.running) break;
            if (genActiveCount() >= cap) break;
            if (sp?.globalBusyCount && sp?.cap && sp.globalBusyCount() >= sp.cap()) break;
            // 跨天（北京时间 0 点后）自动清空昨天残留的避让列表，让账号池立即重新轮询
            if (t.avoid?.length && (t.avoidDay || 0) < todayStart) {
              t.avoid = [];
              t.avoidDay = todayStart;
              await save(t);
            }
            const accounts = (await eligible(new Set(t.avoid || []), t.module))
              .filter(a => {
                const used = busyCounts.get(a.cookieStoreId) || 0;
                if (used >= concOf(a.cookieStoreId)) return false;
                if (used === 0 && occupied >= totalLimit) return false;
                return true;
              })
              .sort((a, b) => (busyCounts.get(a.cookieStoreId) || 0) - (busyCounts.get(b.cookieStoreId) || 0));
            if (!accounts.length) {
              const waitMsg = t.module === 'qc_h3' ? '等待今日有免费额度的空闲账号' : '等待有积分的空闲账号';
              if (t.stage !== waitMsg) { t.stage = waitMsg; await save(t); }
              continue;
            }
            let pickedAcc = null;
            let pickedLr = null;
            let hitGlobalWait = false;
            for (const cand of accounts) {
              const knownMail = acctState?.accounts?.[cand.cookieStoreId]?.email || root.BAMContainerCoordinator?.getKnownEmail?.(cand.cookieStoreId) || '';
              const lr = root.BAMGlobalScheduler?.tryAcquire?.({
                platformId: 'runninghub',
                containerId: cand.cookieStoreId,
                emailKey: knownMail,
                taskId: t.id,
                kind: 'task',
                bypassStagger: bypassGlobalLaunchGate
              });
              if (lr && !lr.ok) {
                if (lr.reason === 'container_busy' || lr.reason === 'email_busy') continue;
                if (lr.retryAfterMs > 0) scheduleTickWakeup(lr.retryAfterMs + 80);
                hitGlobalWait = true;
                break;
              }
              pickedAcc = cand;
              pickedLr = lr;
              break;
            }
            if (hitGlobalWait) break;
            if (!pickedAcc) continue;
            try {
              const prevUsed = busyCounts.get(pickedAcc.cookieStoreId) || 0;
              busyCounts.set(pickedAcc.cookieStoreId, prevUsed + 1);
              busy.add(pickedAcc.cookieStoreId);
              lastBusySet = busy;
              t.account = pickedAcc.cookieStoreId; t.accountName = pickedAcc.name;
              if (!t.avoidDay) t.avoidDay = todayStart;
              accountUse[t.account] = Date.now(); await DB.set('rhAccountUse', accountUse);
              if (prevUsed === 0) occupied++;
              void work(t, pickedLr);
            } catch (launchErr) {
              if (pickedLr?.lease?.leaseId) {
                try { root.BAMGlobalScheduler?.release?.(pickedLr.lease.leaseId); } catch (_) {}
              }
              throw launchErr;
            }
          }
        }
        // 空载零定时器休眠：无活跃/排队/下载任务时彻底停止 setInterval，仅在存在冷却或下次轮询时挂单次 setTimeout
        const hasPendingWork = active.size > 0 || remoteRunningIds.size > 0 || downloadingActive.size > 0 || tasks.some(t =>
          !terminal(t) && t.status !== 'paused' && t.status !== 'crash_uncertain' && !isDead(t.id)
          && (t.status === 'running' || t.status === 'downloading' || t.status === 'preparing' || t.status === 'submitting' || (settings.running && t.status === 'queued'))
        );
        if (!hasPendingWork) {
          stopTickInterval();
          let soonest = 0;
          const nowTs = Date.now();
          for (const cd of accountCooldownUntil.values()) {
            if (cd > nowTs && (!soonest || cd < soonest)) soonest = cd;
          }
          armCooldownWake(soonest);
        } else {
          ensureTickInterval();
        }
      } finally {
        ticking = false;
        if (tickAgain) { tickAgain = false; Promise.resolve().then(() => tick().catch(() => {})); }
      }
    }
    async function dispatch(msg) {
      await loaded;
      if (msg.op === 'slimStorage') return serialize(() => slimCompletedRhTasks(msg));
      if (msg.op === 'state') return { running: settings.running, tasks: (await DB.allRhTasks()).map(({ assets, audioAsset, ...t }) => t) };
      if (msg.op === 'add') return serialize(async () => {
        if (!Array.isArray(msg.items) || !msg.items.length) throw Error('没有待提交任务');
        if (root.BAM_FEATURES?.runninghubFree === false && msg.items.some(b => b && b.module === 'qc_h3')) {
          throw Error('RunningHub 免费 H3 通道 (qc_h3) 已下架，请改用 RunningHub 积分通道 (multi / mv / inf)、Dreamina 或 Colab H3');
        }
        const existing = new Map((await DB.allRhTasks()).map(t => [t.id, t])); const list = [], fresh = [], tempAiIds = new Set();
        const markAiId = id => { if (/^ai_(?:img|aud|tts)_/.test(String(id || ''))) tempAiIds.add(id); };
        for (const b of msg.items) {
          if (!/^[a-zA-Z0-9_-]{1,100}$/.test(b.id || '')) throw Error('任务编号无效');
          if (b.module === 'mv') { // H3数字人：一段一个任务（共用音频），同一批次的几段放在一组
            if (b.draft.segs && b.draft.segs.every((_, i) => existing.has(`rh-${b.id}-s${i + 1}`))) { b.draft.segs.forEach((_, i) => list.push(existing.get(`rh-${b.id}-s${i + 1}`))); continue; }
            validate(b);
            markAiId(b.draft.audio.id);
            const au = await DB.getImage(b.draft.audio.id);
            if (!au?.blob?.size) throw Error('音频已丢失，请重新添加');
            await assertValidMediaBlob(au.blob, '音频文件');
            const audioAsset = { name: au.name || 'audio.wav', type: au.type || au.blob.type || 'audio/wav', blob: au.blob };
            const base = String(b.draft.name || '').trim() || 'H3数字人', at = Date.now(), n = b.draft.segs.length;
            for (let i = 0; i < n; i++) {
              const sid = `rh-${b.id}-s${i + 1}`; if (existing.has(sid)) { list.push(existing.get(sid)); continue; }
              const sg = b.draft.segs[i], assets = [];
              for (let slot = 0; slot < sg.images.length; slot++) if (sg.images[slot]) {
                markAiId(sg.images[slot].id);
                const a = await DB.getImage(sg.images[slot].id);
                if (!a?.blob?.size) throw Error(`第 ${i + 1} 段图片 ${slot + 1} 已丢失，请重新添加`);
                await assertValidMediaBlob(a.blob, `第 ${i + 1} 段图片 ${slot + 1}`);
                assets.push({ slot, name: a.name, type: a.type || a.blob.type, blob: a.blob });
              }
              const start = +Number(sg.start).toFixed(2), duration = +(Number(sg.end) - Number(sg.start)).toFixed(2);
              const d = { name: b.draft.name || '', plus: !!b.draft.plus, opt: !!b.draft.opt, res: b.draft.res, aspect: b.draft.aspect || '9:16',
                audio: structuredClone(b.draft.audio), start, duration, segIndex: i + 1, segCount: n, prompt: String(sg.prompt || ''), images: structuredClone(sg.images) };
              const name = n > 1 ? `${base} 第${i + 1}段` : base;
              const t = { id: sid, platform: 'runninghub', module: 'mv', draft: d, assets, audioAsset, originalPrompt: d.prompt, prompt: d.prompt,
                remoteOwned: !!(b.remoteOwned ?? msg.remoteOwned), deliveryMode: b.deliveryMode || msg.deliveryMode || '',
                batchId: 'rh-' + b.id, batchName: base,
                productId: 'rh-' + b.id, productName: name, productNo: 0, segNo: i + 1, copy: 1, seq: at + i, createdAt: at, updatedAt: at,
                imageId: 'rh-media:' + sid, imageName: assets[0].name, status: 'queued', stage: '等待账号', filename: `${folderOf(msg.folder, safeName(base))}/${safeName(name)}_${sid}.mp4` };
              existing.set(sid, t); list.push(t); fresh.push(t);
            }
            continue;
          }
          const id = 'rh-' + b.id; if (existing.has(id)) { list.push(existing.get(id)); continue; }
          validate(b);
          const assets = [];
          for (let slot = 0; slot < (b.draft.images || []).length; slot++) if (b.draft.images[slot]) {
            markAiId(b.draft.images[slot].id);
            const a = await DB.getImage(b.draft.images[slot].id);
            if (!a?.blob?.size) throw Error(`图片 ${slot + 1} 已丢失，请重新添加`);
            await assertValidMediaBlob(a.blob, `图片 ${slot + 1}`);
            assets.push({ slot, name: a.name, type: a.type || a.blob.type, blob: a.blob });
          }
          let audioAsset = null;
          if ((b.module === 'inf' || b.module === 'qc_h3') && b.draft.audio?.id) {
            markAiId(b.draft.audio.id);
            const au = await DB.getImage(b.draft.audio.id);
            if (!au?.blob?.size) throw Error('音频已丢失，请重新添加');
            await assertValidMediaBlob(au.blob, '音频文件');
            audioAsset = { name: au.name || 'audio.wav', type: au.type || au.blob.type || 'audio/wav', blob: au.blob };
          }
          const d = structuredClone(b.draft), at = Date.now();
          d.prompt = String(d.prompt || '');
          const name = String(d.name || '').trim() || MOD_NAME[b.module] || 'RunningHub';
          const t = { id, platform: 'runninghub', module: b.module, draft: d, assets, ...(audioAsset ? { audioAsset } : {}), originalPrompt: d.prompt, prompt: d.prompt,
            remoteOwned: !!(b.remoteOwned ?? msg.remoteOwned), deliveryMode: b.deliveryMode || msg.deliveryMode || '',
            productId: id, productName: name, productNo: 0, segNo: 1, copy: 1, seq: at, createdAt: at, updatedAt: at,
            imageId: assets[0] ? ('rh-media:' + id) : '', imageName: assets[0]?.name || (b.module === 'qc_h3' ? '文生视频' : ''), status: 'queued', stage: '等待账号', filename: `${folderOf(msg.folder, safeName(name))}/${safeName(name)}_${id}.mp4` };
          existing.set(id, t); list.push(t); fresh.push(t);
        }
        // Atomic batch write: lost UI reply can safely repeat with the same stable IDs.
        for (const x of fresh) { removedIds.delete(x.id); cancelledIds.delete(x.id); }
        await DB.putRhTasks(fresh);
        for (const tmpId of tempAiIds) await DB.deleteImage?.(tmpId).catch(() => {});
        notify(); ensureTickInterval(); void tick().catch(() => {});
        return { ids: list.map(t => t.id) };
      });
      if (msg.op === 'setRunning') {
        settings.running = !!msg.running;
        await DB.set('rhSettings', settings);
        if (!settings.running) {
          try { root.BAMGlobalScheduler?.notifyPause?.(); } catch (_) {}
        } else {
          ensureTickInterval();
        }
        notify(); void tick().catch(() => {});
        return settings;
      }
      if (msg.op === 'stopLogin' || msg.op === 'cancelLogin') {
        try {
          if (typeof deps.rhKeys?.stop === 'function') await deps.rhKeys.stop();
          else if (typeof deps.rhKeys?.dispatch === 'function') await deps.rhKeys.dispatch({ op: 'stop' });
          else if (typeof deps.stopLogin === 'function') await deps.stopLogin();
          else if (typeof root.BAMRhKeys?.stop === 'function') await root.BAMRhKeys.stop();
        } catch (_) {}
        notify();
        return { ok: true };
      }
      if (msg.op === 'clearDone') return serialize(async () => {
        const all = DB.allRhTasksView ? await DB.allRhTasksView() : await DB.allRhTasks();
        const done = all.filter(x => x.status === 'done');
        for (const x of done) {
          removedIds.add(x.id);
          active.delete(x.id);
        }
        if (done.length) {
          if (DB.deleteRhTasks) await DB.deleteRhTasks(done.map(x => x.id));
          else for (const x of done) await DB.deleteRhTask(x.id);
          notify();
        }
        return { deleted: done.length };
      });
      if (msg.op === 'clearAll') return serialize(async () => {
        const all = DB.allRhTasksView ? await DB.allRhTasksView() : await DB.allRhTasks();
        const force = !!msg.force;
        const removable = force
          ? all
          : all.filter(x => ['queued', 'paused', 'done', 'failed', 'cancelled'].includes(x.status) && !x.uncertain);
        const affectedAccounts = new Set();
        for (const x of removable) {
          removedIds.add(x.id);
          cancelledIds.add(x.id);
          active.delete(x.id);
          if (x.account) affectedAccounts.add(x.account);
          if (force) {
            if (x.taskId && x.account) void transport.request(x.account, 'cancel', { taskId: x.taskId }).catch(() => {});
            if (x.downloadId != null) void api.downloads?.cancel?.(x.downloadId).catch(() => {});
          }
        }
        if (removable.length) {
          if (DB.deleteRhTasks) await DB.deleteRhTasks(removable.map(x => x.id));
          else for (const x of removable) await DB.deleteRhTask(x.id);
        }
        for (const acct of affectedAccounts) void releaseAccountIfIdle(acct);
        notify();
        return { deleted: removable.length };
      });
      const t = await DB.getRhTask(msg.id); if (!t) throw Error('任务不存在');
      if (msg.op === 'previewUrl') return t.outputUrl || '';
      // 重新生成：把原任务的参数和图片交回新建任务页（不改动原任务）
      if (msg.op === 'redo') return { module: t.module, draft: t.draft, prompt: t.originalPrompt, audio: t.audioAsset ? { name: t.audioAsset.name, type: t.audioAsset.type, blob: t.audioAsset.blob } : null, assets: (t.assets || []).map(a => ({ slot: a.slot, name: a.name, type: a.type, blob: a.blob })) };
      if (msg.op === 'show') {
        const identities = await queryActiveIdentities();
        if (!t.account || !identities.some(a => a.cookieStoreId === t.account)) {
          throw Error('该任务原所属 RunningHub 账号容器已移除');
        }
        const tab = await transport.tab(t.account);
        await api.tabs.show([tab.id]);
        await api.tabs.update(tab.id, { active: true });
        return true;
      }
      if (msg.op === 'dropImagesAndRetry') {
        if (active.has(t.id)) throw Error('任务正在处理');
        removedIds.delete(t.id);
        cancelledIds.delete(t.id);
        t.imageId = '';
        t.imageIds = [];
        t.images = [];
        t.refImages = [];
        t.firstFrame = null;
        t.lastFrame = null;
        t.imageName = '';
        if (t.draft && typeof t.draft === 'object') {
          t.draft.imageId = '';
          t.draft.imageIds = [];
          t.draft.images = [];
          t.draft.refImages = [];
        }
        t.policy = false;
        t.policyBlocked = false;
        t.policyKind = '';
        t.policyBadge = '';
        t.remediationHint = '';
        t.error = ''; t.nextPoll = 0; t.missingPolls = 0;
        delete t._cloudTriggered; delete t.cloudError; delete t.cloudRetryPending;
        remoteRunningIds.delete(t.id);
        delete t.taskId;
        delete t.account;
        delete t.attemptedAt;
        delete t.submittedAt;
        delete t.startedAt;
        delete t.downloadId;
        delete t.outputUrl;
        delete t.fileUrl;
        delete t.payload;
        delete t.remoteFailed;
        delete t.switchCount;
        delete t.avoid;
        t.uncertain = false;
        t.status = 'queued';
        t.stage = '去图重投排队中';
        await save(t); ensureTickInterval(); void tick().catch(() => {}); return true;
      }
      if (msg.op === 'retry' || msg.op === 'redownload') {
        if (active.has(t.id)) throw Error('任务正在处理');
        if (msg.op === 'retry' && msg.dropImages === true) {
          return dispatch({ op: 'dropImagesAndRetry', id: t.id });
        }
        if (!t.taskId && (t.attemptedAt || t.submittedAt || t.status === 'crash_uncertain') && !msg.force) throw Error('已尝试提交，禁止重提。请先到原账号网页核对任务');
        removedIds.delete(t.id);
        cancelledIds.delete(t.id);
        const prevErr = String(t.error || '');
        const wasRemoteDead = msg.op === 'retry' && !!t.taskId && !(t.outputUrl || t.fileUrl) && (
          t.remoteFailed === true
          || (/消失|已取消|已手动取消|拒绝|FAILED/i.test(prevErr) && !/下载/i.test(prevErr))
        );
        t.policy = false;
        t.policyBlocked = false;
        t.policyKind = '';
        t.policyBadge = '';
        t.remediationHint = '';
        t.error = ''; t.nextPoll = 0; t.missingPolls = 0;
        delete t._cloudTriggered; delete t.cloudError; delete t.cloudRetryPending;
        if (t.taskId && !wasRemoteDead) {
          t.status = t.outputUrl ? 'downloading' : 'running';
          delete t.downloadId;
        } else {
          // 远端任务已确认失败/消失/取消或人工确认重试中断任务时，清空旧状态并重新派发给健康可用账号
          remoteRunningIds.delete(t.id);
          delete t.taskId;
          delete t.account;
          delete t.attemptedAt;
          delete t.submittedAt;
          delete t.startedAt;
          delete t.downloadId;
          delete t.outputUrl;
          delete t.fileUrl;
          delete t.payload;
          delete t.remoteFailed;
          delete t.switchCount;
          delete t.avoid;
          t.uncertain = false;
          t.status = 'queued';
          t.stage = '等待重新分配账号';
        }
        await save(t); ensureTickInterval(); void tick().catch(() => {}); return true;
      }
      if (msg.op === 'cancel') {
        cancelledIds.add(t.id);
        active.delete(t.id);
        remoteRunningIds.delete(t.id);
        if (terminal(t)) return true;
        if (t.taskId && t.account) void transport.request(t.account, 'cancel', { taskId: t.taskId }).catch(() => {});
        if (t.downloadId != null) void api.downloads?.cancel?.(t.downloadId).catch(() => {});
        t.status = 'failed';
        t.error = '已取消';
        t.stage = '已手动取消';
        t.uncertain = false;
        delete t.nextPoll;
        await save(t);
        notify();
        if (t.account) void releaseAccountIfIdle(t.account);
        void tick().catch(() => {});
        return true;
      }
      if (msg.op === 'pause') {
        if (t.status === 'queued') {
          t.status = 'paused';
          t.stage = '已暂停';
          await save(t);
          notify();
          return 'paused';
        }
        throw Error('只有排队中的 RunningHub 任务可以暂停');
      }
      if (msg.op === 'unpause') {
        if (t.status !== 'paused') throw Error('这条任务没有暂停');
        removedIds.delete(t.id);
        cancelledIds.delete(t.id);
        t.status = 'queued';
        t.stage = '等待账号';
        await save(t);
        void tick().catch(() => {});
        return true;
      }
      if (msg.op === 'setPrompt' || msg.op === 'updateTask') {
        if (active.has(t.id) || !['queued', 'paused', 'failed', 'done'].includes(t.status)) {
          throw Error('任务正在运行中，不能修改生成词');
        }
        if (msg.prompt !== undefined) {
          const p = String(msg.prompt || '').trim();
          if (!p) throw Error('生成词不能为空');
          t.originalPrompt = p;
          t.prompt = p;
          if (t.draft) {
            t.draft.prompt = p;
            if (typeof msg.opt === 'boolean') t.draft.opt = msg.opt;
          }
          delete t.optimizedPrompt;
          t.promptEdited = (t.promptEdited || 0) + 1;
        }
        if (msg.dropImages === true) {
          t.imageId = '';
          t.imageIds = [];
          t.images = [];
          t.refImages = [];
          t.firstFrame = null;
          t.lastFrame = null;
          t.imageName = '';
          if (t.draft && typeof t.draft === 'object') {
            t.draft.imageId = '';
            t.draft.imageIds = [];
            t.draft.images = [];
            t.draft.refImages = [];
          }
        }
        const shouldRequeue = Boolean(msg.retry || msg.requeue || msg.dropImages === true);
        if (shouldRequeue) {
          removedIds.delete(t.id);
          cancelledIds.delete(t.id);
          t.policy = false;
          t.policyBlocked = false;
          t.policyKind = '';
          t.policyBadge = '';
          t.remediationHint = '';
          t.status = 'queued';
          t.error = '';
          t.stage = msg.dropImages === true ? '去图重投排队中' : '等待账号';
          t.missingPolls = 0;
          delete t.taskId;
          delete t.attemptedAt;
          delete t.submittedAt;
          delete t.remoteFailed;
          t.uncertain = false;
        }
        await save(t);
        if (shouldRequeue) { ensureTickInterval(); void tick().catch(() => {}); }
        return true;
      }
      if (msg.op === 'remove') {
        if (msg.force === true) {
          removedIds.add(t.id);
          cancelledIds.add(t.id);
          active.delete(t.id);
          if (t.taskId && t.account) void transport.request(t.account, 'cancel', { taskId: t.taskId }).catch(() => {});
          if (t.downloadId != null) void api.downloads?.cancel?.(t.downloadId).catch(() => {});
          await DB.deleteRhTask(t.id);
          await DB.deleteImage?.('rh-thumb:' + t.id).catch(() => {});
          notify();
          if (t.account) void releaseAccountIfIdle(t.account);
          void tick().catch(() => {});
          return true;
        }
        const safeInactiveState = terminal(t) || t.status === 'queued' || t.status === 'paused';
        if (!safeInactiveState || t.uncertain || (active.has(t.id) && !safeInactiveState)) {
          throw Error('任务仍在运行或提交结果待核对，不能删除追踪记录');
        }
        removedIds.add(t.id);
        active.delete(t.id);
        await DB.deleteRhTask(t.id);
        await DB.deleteImage?.('rh-thumb:' + t.id).catch(() => {});
        notify();
        return true;
      }
      throw Error('未知 RunningHub 任务操作');
    }
    let trimInterval = null;
    async function autoTrimDoneRhTasks() {
      const all = DB.allRhTasksView ? await DB.allRhTasksView() : await DB.allRhTasks();
      const done = all.filter(x => x.status === 'done' && !active.has(x.id));
      if (done.length <= 500) return 0;
      done.sort((a, b) => ((b.doneAt || b.updatedAt || b.createdAt || 0) - (a.doneAt || a.updatedAt || a.createdAt || 0)));
      const nowTs = Date.now();
      const purge = done.slice(500).filter(x => {
        const ts = x.doneAt || x.updatedAt || x.createdAt || 0;
        return done.length > 1200 || !ts || (nowTs - ts) > 15 * 60000;
      });
      if (!purge.length) return 0;
      for (const x of purge) removedIds.add(x.id);
      if (DB.deleteRhTasks) await DB.deleteRhTasks(purge.map(x => x.id));
      else for (const x of purge) await DB.deleteRhTask(x.id);
      if (DB.deleteImages) await DB.deleteImages(purge.map(x => 'rh-thumb:' + x.id)).catch(() => {});
      else for (const x of purge) await DB.deleteImage?.('rh-thumb:' + x.id).catch(() => {});
      notify();
      return purge.length;
    }
    let prefsSyncTimer = null;
    const onPrefsStorageChanged = (changes, area) => {
      if ((!area || area === 'local') && changes && changes.bam_rebuild_prefs) {
        if (prefsSyncTimer) clearTimeout(prefsSyncTimer);
        prefsSyncTimer = setTimeout(() => {
          prefsSyncTimer = null;
          notify();
          void tick().catch(() => {});
        }, 120);
        prefsSyncTimer?.unref?.();
      }
    };
    return {
      dispatch,
      tick,
      slimStorage: slimCompletedRhTasks,
      activeCount: () => Math.max(active.size, remoteRunningIds.size),
      connect() {
        connected = true;
        registerCoordinator();
        try { root.BAMGlobalScheduler?.registerBusyCounter?.('runninghub', getUnleasedRemoteCount); } catch (_) {}
        const sp = getSharedPool();
        if (wakeUnsub) { try { wakeUnsub(); } catch (_) {} wakeUnsub = null; }
        const wakeFn = () => { ensureTickInterval(); tick().catch(() => {}); };
        if (typeof root.BAMGlobalScheduler?.registerWake === 'function') {
          wakeUnsub = root.BAMGlobalScheduler.registerWake('runninghub', wakeFn) || null;
        } else {
          sp?.registerWake?.(wakeFn);
        }
        if (trimOnceTimer) clearTimeout(trimOnceTimer);
        trimOnceTimer = setTimeout(() => {
          trimOnceTimer = null;
          serialize(async () => {
            await autoTrimDoneRhTasks();
            await slimCompletedRhTasks();
          }).catch(() => {});
        }, 6000);
        trimOnceTimer?.unref?.();
        try {
          if (api?.storage?.onChanged?.addListener) {
            api.storage.onChanged.removeListener?.(onPrefsStorageChanged);
            api.storage.onChanged.addListener(onPrefsStorageChanged);
          }
        } catch (_) {}
        void tick().catch(() => {});
      },
      disconnect() {
        connected = false;
        stopTickInterval();
        if (trimInterval) { clearInterval(trimInterval); trimInterval = null; }
        if (trimOnceTimer) { clearTimeout(trimOnceTimer); trimOnceTimer = null; }
        if (slimDebounceTimer) { clearTimeout(slimDebounceTimer); slimDebounceTimer = null; }
        if (cooldownWakeTimer) { clearTimeout(cooldownWakeTimer); cooldownWakeTimer = null; }
        if (tickWakeTimer) { clearTimeout(tickWakeTimer); tickWakeTimer = null; }
        clearTimeout(notifyTimer); notifyTimer = null;
        clearTimeout(prefsSyncTimer); prefsSyncTimer = null;
        if (wakeUnsub) { try { wakeUnsub(); } catch (_) {} wakeUnsub = null; }
        try { root.BAMGlobalScheduler?.unregisterBusyCounter?.('runninghub'); } catch (_) {}
        try { api?.storage?.onChanged?.removeListener?.(onPrefsStorageChanged); } catch (_) {}
        root.BAMContainerCoordinator?.unregisterProvider?.('runninghub');
      },
      ready: loaded
    };
  }
  root.BAMRhTasks = { createTasks, validate, remoteId, rows, optimize, optimizeMv, enforceMvLipSync };
})(globalThis);
