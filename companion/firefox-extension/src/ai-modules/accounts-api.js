/* 独立多平台账号查询与管理路由模块（Flow / ChatGPT / Colab / RunningHub / ElevenLabs）。 */
(() => {
  'use strict';
  const root = typeof globalThis !== 'undefined' ? globalThis : window;
  root.BAMAiModules = root.BAMAiModules || {};

  function createAccountsApi(ctx) {
    const { api, DB, flowTasks, colabTasks, dolaTasks, gptTasks, hfTasks, dmTasks, musesTasks, musesImageTasks, heygenTasks, runningHub, elevenLabs, engine, taskDispatch, dolaDispatch, buildVirtualAccountMap, isRemoteOwned, scrubRemoteText, pushRemoteLog, log } = ctx;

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

    async function getMusesStateSafe() {
      if (!musesTasks) return null;
      if (typeof musesTasks.getState === 'function') {
        return musesTasks.getState().catch(() => null);
      }
      if (typeof musesTasks.dispatch === 'function') {
        return musesTasks.dispatch({ op: 'state' }).catch(() => null);
      }
      return null;
    }

    async function getHeyGenStateSafe() {
      if (!heygenTasks) return null;
      if (typeof heygenTasks.getState === 'function') {
        return heygenTasks.getState().catch(() => null);
      }
      if (typeof heygenTasks.dispatch === 'function') {
        return heygenTasks.dispatch({ op: 'state' }).catch(() => null);
      }
      return null;
    }

    async function getMusesImageStateSafe() {
      if (!musesImageTasks) return null;
      if (typeof musesImageTasks.getState === 'function') {
        return musesImageTasks.getState().catch(() => null);
      }
      if (typeof musesImageTasks.dispatch === 'function') {
        return musesImageTasks.dispatch({ op: 'state' }).catch(() => null);
      }
      return null;
    }

    async function handleListAccounts(query = {}, isRemote = false) {
      const rawPlat = String(query.platform || 'all').toLowerCase();
      const wantPlat = rawPlat === 'muse' ? 'muses' : (rawPlat === 'muse_image' ? 'muses_image' : rawPlat);
      const needSnap = !isRemote && (wantPlat === 'all' || wantPlat === 'containers');
      const [st, rhState, elState, musesState, musesImageState, heygenState, engSnap, recycledIds] = await Promise.all([
        taskDispatch({ op: 'state' }),
        runningHub ? runningHub.dispatch({ op: 'state' }).catch(() => null) : Promise.resolve(null),
        elevenLabs ? elevenLabs.dispatch({ op: 'state' }).catch(() => null) : Promise.resolve(null),
        (wantPlat === 'all' || wantPlat === 'muses' || wantPlat === 'muses_image') ? getMusesStateSafe() : Promise.resolve(null),
        (wantPlat === 'all' || wantPlat === 'muses' || wantPlat === 'muses_image') ? getMusesImageStateSafe() : Promise.resolve(null),
        (wantPlat === 'all' || wantPlat === 'heygen') ? getHeyGenStateSafe() : Promise.resolve(null),
        needSnap ? engine.dispatch({ type: 'snapshot' }).catch(() => null) : Promise.resolve(null),
        getRecycledIdSet()
      ]);
      let effectiveSt = st;
      if (root.BAM_FEATURES?.dreamina !== false && dmTasks && (!st?.dmAccounts || (Array.isArray(st.dmAccounts) && !st.dmAccounts.length))) {
        const dmState = await dmTasks.dispatch({ op: 'state' }).catch(() => null);
        if (dmState?.accounts) effectiveSt = { ...(st || {}), dmAccounts: dmState.accounts };
      }
      const vmap = buildVirtualAccountMap(effectiveSt, rhState, musesState, null, null, heygenState);
      const includeDisabled = !isRemote && (query.includeDisabled === '1' || query.includeDisabled === 'true' || query.includeDisabled === true);
      const out = { ok: true, summaries: {} };
      if (wantPlat === 'all' || wantPlat === 'flow' || wantPlat === 'nanobanana') {
        const flowEntries = Object.entries(st.accounts || {})
          .filter(([id, a]) => !recycledIds.has(id) && (includeDisabled || (a && a.enabled !== false)))
          .sort(([a], [b]) => a.localeCompare(b));
        const mappedFlow = flowEntries.map(([id, a]) => isRemote ? ({
          id: vmap.r2v.flow.get(id)?.vid || id,
          name: vmap.r2v.flow.get(id)?.label || 'Flow 账号',
          enabled: a.enabled !== false,
          status: a.status || 'unknown',
          credits: a.credits,
          busy: !!a.busy
        }) : ({
          id,
          name: a.name || '',
          email: a.email || '',
          enabled: a.enabled !== false,
          status: a.status || 'unknown',
          credits: a.credits,
          busy: !!a.busy,
          note: a.note || ''
        }));
        if (wantPlat === 'all' || wantPlat === 'flow') out.flow = mappedFlow;
        if (wantPlat === 'nanobanana') {
          out.sharedAccountPool = 'flow';
          out.nanobanana = mappedFlow;
        }
        const flowReadyEntries = flowEntries.filter(([, a]) => a && a.enabled !== false && !a.busy && a.status === 'ok');
        const flowAvailPoints = flowReadyEntries.reduce((sum, [, a]) => {
          const n = Number(a.credits);
          return sum + (Number.isFinite(n) && n > 0 ? n : 0);
        }, 0);
        out.flowSummary = {
          totalAccounts: flowEntries.length,
          readyAccounts: flowReadyEntries.length,
          availablePoints: flowAvailPoints
        };
        out.summaries = { ...(out.summaries || {}), flow: out.flowSummary };
      }
      if (wantPlat === 'all' || wantPlat === 'colab') {
        out.colabGpuMode = st.colab?.settings?.gpuMode || 'g4_auto_l4';
        const colabList = (st.colab?.accounts || [])
          .filter(a => a && !recycledIds.has(a.id) && (includeDisabled || Boolean(a.enabled)))
          .toSorted((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
        out.colab = colabList.map(a => {
          const sess = (st.colab?.sessions || []).find(s => s.accountId === a.id) || null;
          if (!isRemote) {
            return {
              id: a.id,
              name: a.name || '',
              enabled: !!a.enabled,
              session: sess ? {
                ...sess,
                gpuTier: sess.gpuTier || sess.targetGpu || 'G4',
                engine: sess.engine || 'g4_comfy',
                downgradedFromG4: !!sess.downgradedFromG4
              } : null
            };
          }
          const v = vmap.r2v.colab.get(a.id);
          return {
            id: v?.vid || a.id,
            name: v?.label || 'Colab 账号',
            enabled: !!a.enabled,
            session: sess ? {
              accountId: v?.vid || a.id,
              accountName: v?.label || 'Colab 账号',
              state: sess.state,
              step: sess.step || '',
              gpuTier: sess.gpuTier || sess.targetGpu || 'G4',
              engine: sess.engine || 'g4_comfy',
              downgradedFromG4: !!sess.downgradedFromG4
            } : null
          };
        });
      }
      if (wantPlat === 'dola' && root.BAM_FEATURES?.dola === false) {
        throw Error('Dola 已下架');
      }
      if ((wantPlat === 'all' || wantPlat === 'dola') && root.BAM_FEATURES?.dola !== false) {
        const dolaList = (st.dolaAccounts || [])
          .filter(a => a && !recycledIds.has(a.id) && (includeDisabled || a.enabled !== false))
          .toSorted((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
        out.dola = dolaList.map(a => isRemote ? ({
          id: vmap.r2v.dola.get(a.id)?.vid || a.id,
          name: vmap.r2v.dola.get(a.id)?.label || 'Dola 账号',
          enabled: a.enabled !== false,
          status: a.status || 'unknown'
        }) : ({
          id: a.id,
          name: a.name || '',
          email: a.email || '',
          enabled: a.enabled !== false,
          status: a.status || 'unknown',
          note: a.note || ''
        }));
      }
      if (wantPlat === 'all' || wantPlat === 'gpt') {
        const gptState = gptTasks ? await gptTasks.dispatch({ op: 'state' }).catch(() => null) : null;
        const gptRaw = gptState?.accounts || st.gptAccounts || {};
        const gptEntries = Object.entries(gptRaw)
          .filter(([id, a]) => !recycledIds.has(id) && (includeDisabled || (a && a.enabled !== false)))
          .sort(([a], [b]) => a.localeCompare(b));
        out.gpt = gptEntries.map(([id, a]) => isRemote ? ({
          id: vmap.r2v.gpt?.get(id)?.vid || id,
          name: vmap.r2v.gpt?.get(id)?.label || 'ChatGPT 账号',
          enabled: a.enabled !== false,
          loggedIn: !!a.loggedIn,
          status: a.status || 'unknown',
          dailyUsed: a.dailyUsed || 0,
          effectiveQuota: a.effectiveQuota ?? a.dailyQuota ?? 10,
          cooldownUntil: a.cooldownUntil || 0,
          busy: !!a.busy
        }) : ({
          id,
          name: a.name || id,
          email: a.email || '',
          enabled: a.enabled !== false,
          loggedIn: !!a.loggedIn,
          status: a.status || 'unknown',
          dailyUsed: a.dailyUsed || 0,
          dailyQuota: a.dailyQuota ?? null,
          effectiveQuota: a.effectiveQuota ?? a.dailyQuota ?? 10,
          remainingQuota: a.remainingQuota ?? Math.max(0, (a.effectiveQuota ?? 10) - (a.dailyUsed || 0)),
          cooldownUntil: a.cooldownUntil || 0,
          busy: !!a.busy,
          note: a.note || '',
          error: a.error || ''
        }));
      }
      if (wantPlat === 'all' || wantPlat === 'runninghub') {
        const rhFreeOn = root.BAM_FEATURES?.runninghubFree !== false;
        const rhSel = new Set(rhFreeOn ? (rhState?.selectedAccounts || []) : (rhState?.selectedAccountsCredits || []));
        const rhHasSel = rhFreeOn ? (rhState?.hasSelected || rhSel.size > 0) : (rhState?.hasSelectedCredits || rhSel.size > 0);
        const isRhSel = (id, a) => rhHasSel
          ? rhSel.has(id)
          : (rhFreeOn ? a.selected !== false : (a.selectedCredits !== undefined ? a.selectedCredits !== false : a.selected !== false));
        const rhEntries = Object.entries(rhState?.accounts || {})
          .filter(([id, a]) => !recycledIds.has(id) && (includeDisabled || (a && isRhSel(id, a))))
          .sort(([a], [b]) => a.localeCompare(b));
        out.runninghub = rhEntries.map(([id, a]) => isRemote ? ({
          id: vmap.r2v.runninghub.get(id)?.vid || id,
          name: vmap.r2v.runninghub.get(id)?.label || 'RunningHub 账号',
          selected: isRhSel(id, a),
          loggedIn: !!(a.loggedIn || a.status === 'ok'),
          status: a.status || 'unknown',
          points: a.points ?? null
        }) : ({
          id,
          name: a.name || id,
          email: a.email || '',
          selected: isRhSel(id, a),
          loggedIn: !!(a.loggedIn || a.status === 'ok'),
          status: a.status || 'unknown',
          points: a.points ?? null,
          wallet: a.wallet ?? null,
          note: a.note || ''
        }));
      }
      if (wantPlat === 'all' || wantPlat === 'elevenlabs') {
        const allElKeys = Object.values(elState?.keys || {});
        const enabledElKeys = allElKeys.filter(k => k && k.enabled !== false);
        const elKeys = (includeDisabled ? allElKeys : enabledElKeys)
          .sort((a, b) => String(a.label || '').localeCompare(String(b.label || '')));
        out.elevenlabs = elKeys.map((k, idx) => isRemote ? ({
          id: `el_${idx + 1}`,
          name: `ElevenLabs 密钥 #${idx + 1}`,
          enabled: k.enabled !== false,
          status: k.state || 'unchecked',
          tier: k.tier || 'free',
          rem: k.rem ?? null,
          limit: k.limit ?? null,
          ivc: !!k.ivc
        }) : ({
          id: k.id,
          name: k.label || k.mask || k.id,
          mask: k.mask || '',
          enabled: k.enabled !== false,
          status: k.state || 'unchecked',
          tier: k.tier || 'free',
          rem: k.rem ?? null,
          limit: k.limit ?? null,
          ivc: !!k.ivc,
          voices: Array.isArray(k.voices) ? k.voices : [],
          note: k.note || ''
        }));
        if (allElKeys.length > 0) {
          const enabledOkList = enabledElKeys.filter(k => k.state === 'ok');
          const enabledOkKeys = enabledOkList.length;
          const enabledTotalRem = enabledOkList.reduce((sum, k) => sum + (Number.isFinite(Number(k.rem)) ? Math.max(0, Number(k.rem)) : 0), 0);
          out.elevenlabsSummary = {
            totalKeys: enabledElKeys.length,
            okKeys: enabledOkKeys,
            totalRem: enabledTotalRem,
            estimatedMinutes: Math.round(enabledTotalRem / 1000)
          };
        } else {
          out.elevenlabsSummary = {
            totalKeys: elState?.totalKeys || 0,
            okKeys: elState?.okKeys || 0,
            totalRem: elState?.totalRem || 0,
            estimatedMinutes: elState?.estimatedMinutes || 0
          };
        }
        out.summaries = { ...(out.summaries || {}), elevenlabs: out.elevenlabsSummary };
      }
      if (wantPlat === 'dreamina' && root.BAM_FEATURES?.dreamina === false) {
        throw Error('Dreamina 已下架');
      }
      if ((wantPlat === 'all' || wantPlat === 'dreamina') && root.BAM_FEATURES?.dreamina !== false) {
        const dmRaw = effectiveSt?.dmAccounts;
        const dmArr = (Array.isArray(dmRaw)
          ? dmRaw.filter(Boolean)
          : Object.entries(dmRaw || {}).map(([id, a]) => ({ id, ...(a || {}) }))
        ).filter(a => !recycledIds.has(a.id) && (includeDisabled || a.enabled !== false));
        dmArr.sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
        out.dreamina = dmArr.map((a, idx) => isRemote ? ({
          id: vmap.r2v.dreamina?.get(a.id)?.vid || `dm_${idx + 1}`,
          name: vmap.r2v.dreamina?.get(a.id)?.label || `Dreamina 账号 #${idx + 1}`,
          enabled: a.enabled !== false,
          status: a.status || 'unverified',
          loggedIn: !!a.loggedIn,
          hasUnlimited: a.hasUnlimited ?? null,
          unlimitedQuota: a.unlimitedQuota ?? null,
          totalCredits: a.totalCredits ?? null,
          vipLevel: a.vipLevel || 'free',
          concurrency: Number(a.concurrency) || 1,
          busy: !!a.busy
        }) : ({
          id: a.id,
          name: a.name || a.id,
          email: a.email || '',
          screenName: a.screenName || '',
          enabled: a.enabled !== false,
          status: a.status || 'unverified',
          loggedIn: !!a.loggedIn,
          hasUnlimited: a.hasUnlimited ?? null,
          unlimitedQuota: a.unlimitedQuota ?? null,
          totalCredits: a.totalCredits ?? null,
          vipLevel: a.vipLevel || 'free',
          concurrency: Number(a.concurrency) || 1,
          busy: !!a.busy,
          note: a.note || '',
          error: a.error || ''
        }));
        const dmReadyList = dmArr.filter(a => a && a.enabled !== false && !a.busy && !a.loggingIn && a.status === 'ready');
        const dmAvailCredits = dmReadyList.reduce((sum, a) => {
          const n = Number(a.totalCredits);
          return sum + (Number.isFinite(n) && n > 0 ? n : 0);
        }, 0);
        out.dreaminaSummary = {
          totalAccounts: dmArr.length,
          readyAccounts: dmReadyList.length,
          availableCredits: dmAvailCredits,
          totalCredits: dmAvailCredits,
          note: '仅统计可用(ready)账号剩余积分'
        };
        out.summaries = { ...(out.summaries || {}), dreamina: out.dreaminaSummary };
      }
      if (wantPlat === 'higgsfield' && root.BAM_FEATURES?.higgsfield === false) {
        throw Error('Higgsfield 已下架');
      }
      if ((wantPlat === 'all' || wantPlat === 'higgsfield') && root.BAM_FEATURES?.higgsfield !== false) {
        let hfRaw = st.hfAccounts;
        if ((!hfRaw || (Array.isArray(hfRaw) && !hfRaw.length)) && hfTasks) {
          const hfState = await hfTasks.dispatch({ op: 'state' }).catch(() => null);
          if (hfState?.accounts) hfRaw = hfState.accounts;
        }
        const hfArr = (Array.isArray(hfRaw)
          ? hfRaw.filter(Boolean)
          : Object.entries(hfRaw || {}).map(([id, a]) => ({ id, ...(a || {}) }))
        ).filter(a => !recycledIds.has(a.id) && (includeDisabled || a.enabled !== false));
        hfArr.sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
        out.higgsfield = hfArr.map((a, idx) => isRemote ? ({
          id: vmap.r2v.higgsfield?.get(a.id)?.vid || `hf_${idx + 1}`,
          name: vmap.r2v.higgsfield?.get(a.id)?.label || `Higgsfield 账号 #${idx + 1}`,
          enabled: a.enabled !== false,
          status: a.status || 'unverified',
          loggedIn: !!a.loggedIn,
          exhausted: !!(a.exhausted || a.status === 'exhausted'),
          freeRemaining: a.freeRemaining ?? null,
          busy: !!a.busy
        }) : ({
          id: a.id,
          name: a.name || a.id,
          email: a.email || '',
          enabled: a.enabled !== false,
          status: a.status || 'unverified',
          loggedIn: !!a.loggedIn,
          exhausted: !!(a.exhausted || a.status === 'exhausted'),
          freeRemaining: a.freeRemaining ?? null,
          quotas: a.quotas || {},
          exhaustedAt: a.exhaustedAt || 0,
          checkedAt: a.checkedAt || 0,
          busy: !!a.busy,
          note: a.note || '',
          error: a.error || ''
        }));
      }
      if (wantPlat === 'all' || wantPlat === 'muses' || wantPlat === 'muses_image') {
        const musesRaw = musesState?.accounts ?? effectiveSt?.muses?.accounts ?? effectiveSt?.musesAccounts;
        const musesArr = (Array.isArray(musesRaw)
          ? musesRaw.filter(Boolean)
          : Object.entries(musesRaw || {}).map(([id, a]) => ({ id, ...(a || {}) }))
        ).filter(a => !recycledIds.has(a.id) && (includeDisabled || a.enabled !== false));
        musesArr.sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
        const imgQuotaById = new Map();
        const miAccsRaw = musesImageState?.accounts ?? musesImageState?.imageQuotas;
        if (Array.isArray(miAccsRaw)) {
          for (const item of miAccsRaw) {
            if (item && item.id && item.imageQuota !== undefined) imgQuotaById.set(item.id, item.imageQuota);
          }
        } else if (miAccsRaw && typeof miAccsRaw === 'object') {
          for (const [mid, mval] of Object.entries(miAccsRaw)) {
            if (mval && typeof mval === 'object' && mval.imageQuota !== undefined) imgQuotaById.set(mid, mval.imageQuota);
            else if (mval !== undefined) imgQuotaById.set(mid, mval);
          }
        }
        const mappedMuses = musesArr.map((a, idx) => {
          const imageQuota = a.imageQuota !== undefined ? a.imageQuota : (imgQuotaById.has(a.id) ? imgQuotaById.get(a.id) : null);
          return isRemote ? ({
            id: vmap.r2v.muses?.get(a.id)?.vid || `muses_${idx + 1}`,
            name: vmap.r2v.muses?.get(a.id)?.label || `Muses 账号 #${idx + 1}`,
            label: vmap.r2v.muses?.get(a.id)?.label || `Muses 账号 #${idx + 1}`,
            groupName: 'Muses',
            enabled: a.enabled !== false,
            status: a.status || 'unknown',
            busy: !!a.busy,
            hasTab: !!a.hasTab,
            lastUsedAt: Number(a.lastUsedAt || 0),
            lastError: a.lastError ? scrubRemoteText(a.lastError) : '',
            cooldownUntil: Number(a.cooldownUntil || 0),
            quotaReason: a.quotaReason || '',
            quotaResetAt: a.quotaResetAt || null,
            quotaRecoverEstimatedAt: a.quotaRecoverEstimatedAt || null,
            quotaResetConfidence: a.quotaResetConfidence || '',
            recent7dVideoCount: Number(a.recent7dVideoCount || 0),
            imageQuota
          }) : ({
            id: a.id,
            name: a.name || a.label || a.id,
            label: a.label || a.name || a.id,
            groupName: a.groupName || 'Muses',
            enabled: a.enabled !== false,
            status: a.status || 'unknown',
            busy: !!a.busy,
            hasTab: !!a.hasTab,
            lastUsedAt: Number(a.lastUsedAt || 0),
            lastError: a.lastError || '',
            cooldownUntil: Number(a.cooldownUntil || 0),
            quotaReason: a.quotaReason || '',
            quotaResetAt: a.quotaResetAt || null,
            quotaRecoverEstimatedAt: a.quotaRecoverEstimatedAt || null,
            quotaResetConfidence: a.quotaResetConfidence || '',
            recent7dVideoCount: Number(a.recent7dVideoCount || 0),
            imageQuota
          });
        });
        if (wantPlat === 'all' || wantPlat === 'muses') out.muses = mappedMuses;
        if (wantPlat === 'muses_image') {
          out.sharedAccountPool = 'muses';
          out.muses_image = mappedMuses;
        }
      }
      if (wantPlat === 'all' || wantPlat === 'heygen') {
        const hgRaw = heygenState?.accounts ?? effectiveSt?.heygen?.accounts ?? effectiveSt?.heygenAccounts;
        const hgArr = (Array.isArray(hgRaw)
          ? hgRaw.filter(Boolean)
          : Object.entries(hgRaw || {}).map(([id, a]) => ({ id, ...(a || {}) }))
        ).filter(a => !recycledIds.has(a.id) && (includeDisabled || a.enabled !== false));
        hgArr.sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
        const nowMs = Date.now();
        let hgReadyCnt = 0;
        let hgAvailQuota = 0;
        out.heygen = hgArr.map((a, idx) => {
          const quotaLimit = Number.isFinite(Number(a.quotaLimit)) ? Number(a.quotaLimit) : 3;
          const quotaUsed = Number.isFinite(Number(a.quotaUsed)) ? Number(a.quotaUsed) : 0;
          const quotaRemaining = (a.quotaRemaining !== undefined && a.quotaRemaining !== null && Number.isFinite(Number(a.quotaRemaining)))
            ? Math.max(0, Number(a.quotaRemaining))
            : Math.max(0, quotaLimit - quotaUsed);
          const cd = Number(a.cooldownUntil || 0);
          const isReady = (a.status === 'ready' || (a.status === 'cooldown' && cd <= nowMs)) && !(cd > nowMs) && quotaRemaining > 0;
          const usable = a.enabled !== false && (isReady || Boolean(a.busy || a.status === 'busy'));
          if (isReady && a.enabled !== false && !a.busy && a.status !== 'busy') {
            hgReadyCnt++;
            hgAvailQuota += quotaRemaining;
          }
          return isRemote ? ({
            id: vmap.r2v.heygen?.get(a.id)?.vid || `heygen_${idx + 1}`,
            name: vmap.r2v.heygen?.get(a.id)?.label || `HeyGen 账号 #${idx + 1}`,
            label: vmap.r2v.heygen?.get(a.id)?.label || `HeyGen 账号 #${idx + 1}`,
            groupName: 'HeyGen',
            enabled: a.enabled !== false,
            status: a.status || 'unknown',
            usable,
            busy: !!a.busy,
            hasTab: !!a.hasTab,
            lastUsedAt: Number(a.lastUsedAt || 0),
            lastError: a.lastError ? scrubRemoteText(a.lastError) : '',
            quotaMonth: a.quotaMonth || '',
            quotaUsed,
            quotaLimit,
            quotaRemaining,
            quotaResetAt: a.quotaResetAt || null,
            quotaSource: a.quotaSource || '',
            photoAvatarGroupId: a.photoAvatarGroupId || '',
            photoAvatarSlotsRemain: a.photoAvatarSlotsRemain ?? null,
            onboardingDone: Boolean(a.onboardingDone),
            cooldownUntil: cd,
            loginType: a.loginType || '',
            lastKeepAliveAt: Number(a.lastKeepAliveAt || 0)
          }) : ({
            id: a.id,
            name: a.name || a.label || a.id,
            label: a.label || a.name || a.id,
            groupName: a.groupName || 'HeyGen',
            enabled: a.enabled !== false,
            status: a.status || 'unknown',
            usable,
            busy: !!a.busy,
            hasTab: !!a.hasTab,
            lastUsedAt: Number(a.lastUsedAt || 0),
            lastError: a.lastError || '',
            quotaMonth: a.quotaMonth || '',
            quotaUsed,
            quotaLimit,
            quotaRemaining,
            quotaResetAt: a.quotaResetAt || null,
            quotaSource: a.quotaSource || '',
            photoAvatarGroupId: a.photoAvatarGroupId || '',
            photoAvatarSlotsRemain: a.photoAvatarSlotsRemain ?? null,
            onboardingDone: Boolean(a.onboardingDone),
            cooldownUntil: cd,
            loginType: a.loginType || '',
            lastKeepAliveAt: Number(a.lastKeepAliveAt || 0)
          });
        });
        out.heygenSummary = {
          totalAccounts: hgArr.length,
          readyAccounts: hgReadyCnt,
          availableQuotaRemaining: hgAvailQuota,
          note: '仅统计可用(ready)账号剩余额度，不含未检测/进行中/登录失败/冷却中账号'
        };
        out.summaries = { ...(out.summaries || {}), heygen: out.heygenSummary };
      }
      if (wantPlat === 'all' || wantPlat === 'containers') {
        out.groups = isRemote ? [] : (engSnap?.groups || []);
      }
      return out;
    }

    const REMOTE_SAFE_ACCOUNT_ACTIONS = new Set([
      'check', 'points', 'startSession', 'stopSession'
    ]);

    async function handleAccountAction(body = {}, isRemote = false) {
      const rawPlatform = String(body.platform || 'flow').toLowerCase();
      const platform = (rawPlatform === 'muse' || rawPlatform === 'muses_image' || rawPlatform === 'muse_image') ? 'muses' : rawPlatform;
      const action = String(body.action || body.op || '').trim();
      if (isRemote && !REMOTE_SAFE_ACCOUNT_ACTIONS.has(action)) {
        throw Error('安全锁定：网络 MCP 已锁死禁用/重置/删改账号及强制全停算力操作，请在本机界面执行');
      }
      if (!isRemote && platform === 'containers' && action === 'snapshot') {
        const snap = await engine.dispatch({ type: 'snapshot' });
        return { ok: true, platform, action, groups: snap.groups || [], accounts: snap.accounts || snap.items || [] };
      }
      if (!isRemote && platform === 'containers' && action === 'restoreAccounts') {
        const list = Array.isArray(body.accounts) ? body.accounts : [];
        const cs = await api.contextualIdentities.query({});
        const engSnap = await engine.dispatch({ type: 'snapshot' }).catch(() => null);
        const storedPrefs = await api.storage?.local?.get?.('bam_rebuild_prefs').catch(() => null);
        const prefsAccts = storedPrefs?.bam_rebuild_prefs?.accounts || {};
        const recycledIds = new Set([
          ...((Array.isArray(engSnap?.recycledAccounts) ? engSnap.recycledAccounts : []).map(a => a.id)),
          ...Object.entries(prefsAccts).filter(([, m]) => m && m.recycled === true).map(([cid]) => cid)
        ]);
        const emailKey = raw => {
          if (globalThis.BAMModel?.emailKey) return globalThis.BAMModel.emailKey(raw);
          const s = String(raw || '').trim().toLowerCase();
          const at = s.indexOf('@');
          if (at <= 0 || at !== s.lastIndexOf('@')) return '';
          let u = s.slice(0, at);
          let d = s.slice(at + 1);
          if (!u || !d || /\s/.test(d)) return '';
          if (d === 'googlemail.com') d = 'gmail.com';
          u = u.split('+')[0];
          if (d === 'gmail.com') u = u.replace(/\./g, '');
          return u ? `${u}@${d}` : '';
        };
        const validIds = new Set(cs.map(c => c.cookieStoreId));
        const byEmailActive = new Map();
        const byEmailRecycled = new Map();
        const emailOfCid = new Map();
        const recordEmail = (cid, raw) => {
          if (!validIds.has(cid) || typeof raw !== 'string' || !raw.trim()) return;
          const k = emailKey(raw);
          if (!k) return;
          if (!emailOfCid.has(cid)) emailOfCid.set(cid, k);
          if (recycledIds.has(cid)) {
            if (!byEmailRecycled.has(k)) byEmailRecycled.set(k, cid);
          } else if (!byEmailActive.has(k)) {
            byEmailActive.set(k, cid);
          }
        };
        const coordEmails = globalThis.BAMContainerCoordinator?.getAllKnownEmails?.();
        if (coordEmails) {
          const entries = coordEmails instanceof Map ? coordEmails.entries() : Object.entries(coordEmails);
          for (const [cid, raw] of entries) recordEmail(cid, raw);
        }
        for (const c of cs) {
          const coordOne = globalThis.BAMContainerCoordinator?.getKnownEmail?.(c.cookieStoreId);
          if (coordOne) recordEmail(c.cookieStoreId, coordOne);
          const prefEmail = prefsAccts[c.cookieStoreId]?.email;
          if (prefEmail) recordEmail(c.cookieStoreId, prefEmail);
        }
        const byName = new Map();
        for (const c of cs) {
          if (recycledIds.has(c.cookieStoreId)) continue;
          if (!byName.has(c.name)) byName.set(c.name, []);
          byName.get(c.name).push(c.cookieStoreId);
        }
        const claimedIds = new Set();
        const items = [];
        let created = 0, matched = 0, cookieN = 0, cookieFail = 0;
        for (const a of list) {
          const nm = String(a?.name || '账号').trim() || '账号';
          const ek = emailKey((a?.flow && a.flow.email) || a?.email || '');
          let id = null;
          if (!body.allowDuplicate) {
            const activeEmailId = ek ? byEmailActive.get(ek) : null;
            if (activeEmailId && !claimedIds.has(activeEmailId)) {
              id = activeEmailId;
            } else if (ek && byEmailRecycled.has(ek)) {
              const recId = byEmailRecycled.get(ek);
              if (recId && !claimedIds.has(recId)) {
                await engine.dispatch({ type: 'account.restore', ids: [recId] }).catch(() => {});
                recycledIds.delete(recId);
                byEmailRecycled.delete(ek);
                byEmailActive.set(ek, recId);
                if (!byName.has(nm)) byName.set(nm, []);
                byName.get(nm).push(recId);
                id = recId;
              }
            }
            if (!id) {
              const candidates = byName.get(nm) || [];
              id = candidates.find(cid => {
                if (recycledIds.has(cid) || claimedIds.has(cid)) return false;
                const knownEk = emailOfCid.get(cid) || emailKey(globalThis.BAMContainerCoordinator?.getKnownEmail?.(cid) || '');
                if (ek && knownEk && knownEk !== ek) return false;
                return true;
              }) || null;
            }
          }
          if (id) {
            matched++;
          } else {
            const c = await api.contextualIdentities.create({
              name: nm,
              color: a?.color || 'blue',
              icon: a?.icon || 'circle'
            });
            id = c.cookieStoreId;
            if (!byName.has(c.name)) byName.set(c.name, []);
            byName.get(c.name).push(id);
            created++;
          }
          claimedIds.add(id);
          if (ek) {
            emailOfCid.set(id, ek);
            byEmailActive.set(ek, id);
          }
          let okCk = 0, failCk = 0;
          for (const ck of (Array.isArray(a?.cookies) ? a.cookies : [])) {
            if (!ck.session && ck.expirationDate && ck.expirationDate * 1000 < Date.now()) continue;
            const host = String(ck.domain || '').replace(/^\./, '').trim();
            const cpath = String(ck.path || '/');
            if (!/^[a-z0-9.-]{1,253}$/i.test(host) || host.includes('..') || !/^\/[^\s\r\n]*$/.test(cpath)) {
              cookieFail++; failCk++; continue;
            }
            const o = {
              url: `${ck.secure ? 'https' : 'http'}://${host}${cpath}`,
              name: String(ck.name || ''),
              value: String(ck.value ?? ''),
              path: cpath,
              secure: !!ck.secure,
              httpOnly: !!ck.httpOnly,
              storeId: id
            };
            if (!ck.hostOnly) o.domain = ck.domain;
            if (ck.sameSite) o.sameSite = ck.sameSite;
            if (!ck.session && ck.expirationDate) o.expirationDate = ck.expirationDate;
            try {
              await api.cookies.set(o);
              cookieN++; okCk++;
            } catch (_) {
              let done = false;
              if (o.url.startsWith('http://')) {
                try { await api.cookies.set({ ...o, url: 'https://' + o.url.slice(7) }); cookieN++; okCk++; done = true; } catch (__) {}
              }
              if (!done && o.sameSite) {
                const o2 = { ...o };
                delete o2.sameSite;
                if (o2.url.startsWith('http://')) o2.url = 'https://' + o2.url.slice(7);
                try { await api.cookies.set(o2); cookieN++; okCk++; done = true; } catch (__) {}
              }
              if (!done) { cookieFail++; failCk++; }
            }
          }
          if (a?.group) {
            let snap = await engine.dispatch({ type: 'snapshot' });
            let grp = (snap.groups || []).find(g => g.name === a.group);
            if (!grp) {
              await engine.dispatch({ type: 'group.create', name: a.group }).catch(() => {});
              snap = await engine.dispatch({ type: 'snapshot' });
              grp = (snap.groups || []).find(g => g.name === a.group);
            }
            if (grp) await engine.dispatch({ type: 'account.move', ids: [id], groupId: grp.id, beforeId: null }).catch(() => {});
          }
          items.push({ name: nm, id, cookiesOk: okCk, cookiesFail: failCk });
        }
        return { ok: true, platform, action, created, matched, cookies: cookieN, cookieFail, items };
      }
      if (!isRemote && platform === 'containers' && action === 'restoreGroups') {
        const specs = Array.isArray(body.groups) ? body.groups : [];
        const restored = [];
        for (const spec of specs) {
          const gName = String(spec?.name || '').trim();
          const wantIds = Array.isArray(spec?.ids) ? spec.ids.filter(Boolean) : [];
          if (!gName) continue;
          let snap = await engine.dispatch({ type: 'snapshot' });
          let grp = (snap.groups || []).find(g => g.name === gName);
          if (!grp) {
            await engine.dispatch({ type: 'group.create', name: gName });
            snap = await engine.dispatch({ type: 'snapshot' });
            grp = (snap.groups || []).find(g => g.name === gName);
          }
          if (!grp) continue;
          const liveIds = new Set((snap.accounts || snap.items || []).map(a => a.id));
          const validIds = wantIds.filter(id => liveIds.has(id));
          if (validIds.length) {
            await engine.dispatch({ type: 'account.move', ids: validIds, groupId: grp.id, beforeId: null });
          }
          restored.push({ name: gName, groupId: grp.id, moved: validIds.length });
        }
        return { ok: true, platform, action, restored };
      }
      const rawIdList = Array.isArray(body.ids)
        ? body.ids
        : (Array.isArray(body.accountIds) ? body.accountIds : ((body.id || body.accountId) ? [body.id || body.accountId] : []));
      let rawIds = [...new Set(
        rawIdList
          .map(x => String(x || '').trim())
          .filter(Boolean)
      )];
      let ids = rawIds;
      let accountIdArg = body.accountId ? String(body.accountId).trim() : undefined;
      let cachedSt = null;
      let cachedRhState = null;
      let cachedMusesState = null;
      let cachedHeyGenState = null;
      let vmap = null;
      const ensureStateLoaded = async () => {
        if (!cachedSt) {
          [cachedSt, cachedRhState, cachedMusesState, cachedHeyGenState] = await Promise.all([
            taskDispatch({ op: 'state' }),
            runningHub ? runningHub.dispatch({ op: 'state' }).catch(() => null) : Promise.resolve(null),
            getMusesStateSafe(),
            getHeyGenStateSafe()
          ]);
          if (root.BAM_FEATURES?.dreamina !== false && dmTasks && (!cachedSt?.dmAccounts || (Array.isArray(cachedSt.dmAccounts) && !cachedSt.dmAccounts.length))) {
            const dmState = await dmTasks.dispatch({ op: 'state' }).catch(() => null);
            if (dmState?.accounts) cachedSt = { ...(cachedSt || {}), dmAccounts: dmState.accounts };
          }
        }
        return { st: cachedSt, rhState: cachedRhState, musesState: cachedMusesState, heygenState: cachedHeyGenState };
      };
      if (isRemote) {
        const { st, rhState, musesState, heygenState } = await ensureStateLoaded();
        vmap = buildVirtualAccountMap(st, rhState, musesState, null, null, heygenState);
        if (platform !== 'elevenlabs') {
          const mapKey = platform === 'nanobanana' ? 'flow' : platform;
          const mapForPlat = (vmap?.v2r && Object.prototype.hasOwnProperty.call(vmap.v2r, mapKey)) ? vmap.v2r[mapKey] : null;
          const r2vForPlat = (vmap?.r2v && Object.prototype.hasOwnProperty.call(vmap.r2v, mapKey)) ? vmap.r2v[mapKey] : null;
          const resolveEnabledRemoteId = (x) => {
            if (mapForPlat && mapForPlat instanceof Map && mapForPlat.has(x)) return mapForPlat.get(x);
            if (r2vForPlat && r2vForPlat instanceof Map && r2vForPlat.has(x)) return x;
            throw Error('安全拦截：目标账号未启用或不可用，远程通道禁止操作未启用账号');
          };
          if (rawIds.length) {
            ids = rawIds.map(resolveEnabledRemoteId);
          }
          if (accountIdArg) {
            accountIdArg = resolveEnabledRemoteId(accountIdArg);
          }
        }
      }
      const recycledIds = (platform !== 'containers' && platform !== 'elevenlabs') ? await getRecycledIdSet() : new Set();
      if (recycledIds.size > 0) {
        if (ids.length) {
          const nextIds = [];
          const nextRawIds = [];
          for (let i = 0; i < ids.length; i++) {
            if (!recycledIds.has(ids[i])) {
              nextIds.push(ids[i]);
              if (i < rawIds.length) nextRawIds.push(rawIds[i]);
            }
          }
          if (!nextIds.length) throw Error('目标账号已移入回收站，请先还原');
          ids = nextIds;
          rawIds = nextRawIds;
        }
        if (accountIdArg && recycledIds.has(accountIdArg)) {
          throw Error('目标账号已移入回收站，请先还原');
        }
      }

      if (platform === 'flow' || platform === 'nanobanana') {
        if (action === 'enable' || action === 'disable') {
          await flowTasks.dispatch({ op: 'enableAccounts', ids, enabled: action === 'enable' });
          return { ok: true, platform, action, ids: rawIds };
        }
        if (action === 'login') {
          const r = await flowTasks.dispatch({ op: 'loginAccounts', ids });
          return { ok: true, platform, action, result: r };
        }
        if (action === 'check' || action === 'points') {
          let targetIds = ids;
          let targetOutIds = rawIds;
          if (!targetIds.length) {
            const { st } = await ensureStateLoaded();
            targetIds = Object.entries(st?.accounts || {})
              .filter(([id, a]) => !recycledIds.has(id) && a && a.enabled !== false)
              .map(([id]) => id)
              .sort();
            targetOutIds = isRemote
              ? targetIds.map(id => vmap?.r2v.flow.get(id)?.vid || id)
              : targetIds;
          }
          if (!targetIds.length) {
            return { ok: true, platform, action, account: null, accounts: [] };
          }
          // Never hand out password / 2FA secrets (even encrypted) through the API; check every id given with bounded concurrency.
          const safe = (r, i) => r ? (isRemote
            ? { id: targetOutIds[i], name: vmap?.r2v.flow.get(targetIds[i])?.label || 'Flow 账号', status: r.status || 'unknown', credits: r.credits, enabled: r.enabled !== false }
            : (({ password, twoFactorCode, ...rest }) => ({ id: targetIds[i], ...rest }))(r)) : null;
          const results = new Array(targetIds.length);
          let cursor = 0;
          const workerCount = Math.min(4, targetIds.length);
          await Promise.all(Array.from({ length: workerCount }, async () => {
            while (cursor < targetIds.length) {
              const idx = cursor++;
              try { results[idx] = safe(await flowTasks.dispatch({ op: 'checkAccount', id: targetIds[idx] }), idx); }
              catch (e) { results[idx] = { id: targetOutIds[idx], error: isRemote ? scrubRemoteText(e?.message || e) : String(e && e.message || e) }; }
            }
          }));
          return { ok: true, platform, action, account: results[0] || null, accounts: results };
        }
      }
      if (platform === 'colab') {
        if (action === 'enable' || action === 'disable') {
          const r = await colabTasks.dispatch({ op: 'enableAccounts', ids, enabled: action === 'enable' });
          return { ok: true, platform, action, ...r };
        }
        if (action === 'setGpuMode') {
          const r = await colabTasks.dispatch({ op: 'setGpuMode', gpuMode: body.gpuMode || body.mode });
          return { ok: true, platform, action, ...r };
        }
        if (action === 'startSession') {
          const gpuOpt = body.gpuTier ? { gpuTier: body.gpuTier } : {};
          if (ids.length > 1) {
            const settled = await Promise.allSettled(ids.map(accId => colabTasks.dispatch({ op: 'startSession', accountId: accId, ...gpuOpt })));
            const started = settled.filter(r => r.status === 'fulfilled').length;
            const errors = settled.filter(r => r.status === 'rejected').map(r => String(r.reason?.message || r.reason || ''));
            return { ok: started > 0 || !errors.length, platform, action, started, ...(errors.length ? { errors } : {}) };
          }
          await colabTasks.dispatch({ op: 'startSession', accountId: ids[0] || accountIdArg, ...gpuOpt });
          return { ok: true, platform, action };
        }
        if (action === 'stopAllSessions' || action === 'stopSession') {
          if (isRemote && action === 'stopSession' && !ids.length && !accountIdArg) {
            throw Error('安全锁定：网络 MCP 停止 Colab 会话必须指定具体账号 ID，禁止全停算力');
          }
          // 远程通道强制锁定 deferIfBusy=true / force=false，忽略任何 force: true
          const deferIfBusy = isRemote ? true : !body.force;
          const forceStop = isRemote ? false : !!body.force;
          if (action === 'stopSession' && ids.length > 1) {
            const results = [];
            for (const accId of ids) {
              const r = await colabTasks.dispatch({ op: 'stopSession', accountId: accId, deferIfBusy, force: forceStop });
              results.push({ accountId: accId, deferIfBusy, ...(r && typeof r === 'object' ? r : {}) });
            }
            return { ok: true, platform, action, deferIfBusy: results.some(x => x.deferIfBusy), deferred: results.some(x => x.deferred), results };
          }
          const r = (action === 'stopAllSessions' || !ids.length)
            ? await colabTasks.dispatch({ op: 'stopAllSessions', deferIfBusy, force: forceStop })
            : await colabTasks.dispatch({ op: 'stopSession', accountId: ids[0], deferIfBusy, force: forceStop });
          return { ok: true, platform, action, deferIfBusy, ...(r && typeof r === 'object' ? r : {}) };
        }
      }
      if (platform === 'gpt') {
        if (!gptTasks) throw Error('ChatGPT 模块未加载');
        if (action === 'enable' || action === 'disable') {
          const enabled = action === 'enable';
          for (const id of ids) await gptTasks.dispatch({ op: 'setAccountEnabled', id, enabled });
          return { ok: true, platform, action, ids: rawIds };
        }
        if (action === 'login') {
          const r = await gptTasks.dispatch({ op: 'loginAccounts', ids });
          return { ok: true, platform, action, result: r };
        }
        if (action === 'stopLogin') {
          const r = await gptTasks.dispatch({ op: 'stopLogin' });
          return { ok: true, platform, action, result: r };
        }
        if (action === 'reset') {
          for (const id of ids) await gptTasks.dispatch({ op: 'resetAccount', id });
          return { ok: true, platform, action, ids: rawIds };
        }
        if (action === 'setQuota') {
          const id = ids[0] || accountIdArg;
          if (!id) throw Error('请提供账号 ID');
          const r = await gptTasks.dispatch({ op: 'setAccountQuota', id, dailyQuota: body.dailyQuota ?? body.quota });
          return { ok: true, platform, action, result: r };
        }
        if (action === 'check' || action === 'points') {
          const r = await gptTasks.dispatch({ op: 'state' });
          const entries = Object.entries(r?.accounts || {}).filter(([id, a]) => !recycledIds.has(id) && (!isRemote || (a && a.enabled !== false)));
          return {
            ok: true,
            platform,
            action,
            accounts: entries.map(([id, a]) => ({
              id: isRemote ? (vmap?.r2v?.gpt?.get(id)?.vid || id) : id,
              status: a.status,
              loggedIn: !!a.loggedIn,
              dailyUsed: a.dailyUsed || 0,
              effectiveQuota: a.effectiveQuota ?? 10
            }))
          };
        }
      }
      if (platform === 'dola') {
        if (root.BAM_FEATURES?.dola === false) throw Error('Dola 已下架');
        if (action === 'enable' || action === 'disable') {
          await dolaDispatch({ op: 'enableAccounts', ids, enabled: action === 'enable' });
          return { ok: true, platform, action, ids: rawIds };
        }
        if (action === 'login') {
          const r = await dolaDispatch({ op: 'login', ids });
          return { ok: true, platform, action, result: r };
        }
        if (action === 'points' || action === 'check') {
          let targetIds = ids;
          if (!targetIds.length) {
            const { st } = await ensureStateLoaded();
            targetIds = (st?.dolaAccounts || []).filter(a => a && a.id && !recycledIds.has(a.id) && a.enabled !== false).map(a => a.id);
          }
          const r = await dolaDispatch({ op: 'points', ids: targetIds });
          return { ok: true, platform, action, result: r };
        }
      }
      if (platform === 'runninghub') {
        if (!runningHub) throw Error('RunningHub 模块未加载');
        const rhFreeOn = root.BAM_FEATURES?.runninghubFree !== false;
        const rhChannel = rhFreeOn ? (body.channel || undefined) : 'credits';
        if (action === 'enable' || action === 'disable') {
          const r = await runningHub.dispatch({
            op: 'selectAccounts',
            ids,
            selected: action === 'enable',
            ...(rhChannel ? { channel: rhChannel } : {})
          });
          if (isRemote && r && typeof r === 'object') {
            const mappedSelected = Array.isArray(r.selectedAccounts)
              ? r.selectedAccounts.map(id => vmap?.r2v.runninghub.get(id)?.vid).filter(Boolean)
              : undefined;
            const mappedSelectedCredits = Array.isArray(r.selectedAccountsCredits)
              ? r.selectedAccountsCredits.map(id => vmap?.r2v.runninghub.get(id)?.vid).filter(Boolean)
              : undefined;
            return {
              ok: true,
              platform,
              action,
              ids: rawIds,
              ...r,
              ...(mappedSelected !== undefined ? { selectedAccounts: mappedSelected } : {}),
              ...(mappedSelectedCredits !== undefined ? { selectedAccountsCredits: mappedSelectedCredits } : {})
            };
          }
          return { ok: true, platform, action, ids: rawIds, ...(r && typeof r === 'object' ? r : {}) };
        }
        if (action === 'login') {
          const r = await runningHub.dispatch({ op: 'login', ids });
          return { ok: true, platform, action, result: r };
        }
        if (action === 'points' || action === 'check') {
          let targetIds = ids;
          if (!targetIds.length) {
            const { rhState } = await ensureStateLoaded();
            const selSet = new Set(rhFreeOn ? (rhState?.selectedAccounts || []) : (rhState?.selectedAccountsCredits || []));
            const hasSel = rhFreeOn ? (rhState?.hasSelected || selSet.size > 0) : (rhState?.hasSelectedCredits || selSet.size > 0);
            targetIds = Object.entries(rhState?.accounts || {})
              .filter(([id, a]) => !recycledIds.has(id) && (hasSel ? selSet.has(id) : (rhFreeOn ? a?.selected !== false : (a?.selectedCredits !== undefined ? a?.selectedCredits !== false : a?.selected !== false))))
              .map(([id]) => id);
          }
          const r = await runningHub.dispatch({ op: 'points', ids: targetIds });
          return { ok: true, platform, action, result: r };
        }
      }
      if (platform === 'elevenlabs') {
        if (!elevenLabs) throw Error('ElevenLabs 模块未加载');
        if (isRemote && !['check', 'points'].includes(action)) {
          throw Error('安全锁定：网络 MCP 已锁死禁用/重置/删改账号及强制全停算力操作，请在本机界面执行');
        }
        let elIds = ids;
        const elR2V = new Map();
        if (isRemote) {
          const elState = await elevenLabs.dispatch({ op: 'state' }).catch(() => null);
          const elKeys = Object.values(elState?.keys || {})
            .filter(k => k && k.enabled !== false)
            .sort((a, b) => String(a.label || '').localeCompare(String(b.label || '')));
          const elV2R = new Map();
          elKeys.forEach((k, idx) => {
            const vid = `el_${idx + 1}`;
            elV2R.set(vid, k.id);
            elR2V.set(k.id, vid);
          });
          if (ids.length) {
            elIds = ids.map(x => {
              if (elV2R.has(x)) return elV2R.get(x);
              if (elR2V.has(x)) return x;
              throw Error('安全拦截：目标 ElevenLabs 密钥未启用或不可用，远程通道禁止操作未启用密钥');
            });
          } else {
            elIds = elKeys.map(k => k.id);
          }
        }
        const sanitizeRemoteElResult = r => ({
          ok: true,
          platform,
          action,
          ...(r?.checked !== undefined ? { checked: r.checked } : {}),
          ...(r?.changed !== undefined ? { changed: r.changed } : {}),
          ...(Array.isArray(r?.results) ? {
            results: r.results.map(x => ({
              id: elR2V.get(x?.id) || 'el_unknown',
              ok: !!x?.ok,
              state: x?.state || 'unchecked',
              rem: x?.rem ?? null,
              limit: x?.limit ?? null,
              tier: x?.tier || 'free',
              ivc: !!x?.ivc,
              ...(x?.error ? { error: scrubRemoteText(x.error) } : {})
            }))
          } : {}),
          totalKeys: r?.totalKeys,
          okKeys: r?.okKeys,
          totalRem: r?.totalRem,
          estimatedMinutes: r?.estimatedMinutes
        });
        if (action === 'import' || action === 'add') {
          const r = await elevenLabs.dispatch({ op: 'import', text: body.text, keys: body.keys });
          if (r.ids?.length && body.autoCheck !== false) {
            void elevenLabs.dispatch({ op: 'test', ids: r.ids }).catch(() => {});
          }
          return { ok: true, platform, action, ...r };
        }
        if (action === 'check' || action === 'test') {
          const r = await elevenLabs.dispatch({ op: 'test', ids: elIds });
          return isRemote ? sanitizeRemoteElResult(r) : { ok: true, platform, action, ...r };
        }
        if (action === 'enable' || action === 'disable') {
          const r = await elevenLabs.dispatch({ op: action, ids: elIds });
          return isRemote ? sanitizeRemoteElResult(r) : { ok: true, platform, action, ...r };
        }
        if (action === 'remove' || action === 'delete') {
          const r = await elevenLabs.dispatch({ op: 'remove', ids });
          return { ok: true, platform, action, ...r };
        }
        if (action === 'rename') {
          const r = await elevenLabs.dispatch({ op: 'rename', id: body.id || ids[0], name: body.name || body.label });
          return { ok: true, platform, action, result: r };
        }
      }
      if (platform === 'dreamina') {
        if (root.BAM_FEATURES?.dreamina === false) throw Error('Dreamina 已下架');
        if (!dmTasks) throw Error('Dreamina 模块未加载');
        const sanitizeRemoteDmAccount = (item, idx = 0) => {
          const v = vmap?.r2v?.dreamina?.get(item?.id);
          return {
            id: v?.vid || `dm_${idx + 1}`,
            name: v?.label || `Dreamina 账号 #${idx + 1}`,
            enabled: item?.enabled !== false,
            status: item?.status || 'unverified',
            loggedIn: !!item?.loggedIn,
            hasUnlimited: item?.hasUnlimited ?? null,
            unlimitedQuota: item?.unlimitedQuota ?? null,
            totalCredits: item?.totalCredits ?? null,
            vipLevel: item?.vipLevel || 'free',
            concurrency: Number(item?.concurrency) || 1,
            busy: !!item?.busy,
            ...(item?.error ? { error: scrubRemoteText(item.error) } : {})
          };
        };
        const sanitizeRemoteDmAccounts = list => (Array.isArray(list) ? list : []).map((item, idx) => sanitizeRemoteDmAccount(item, idx));
        if (action === 'enable' || action === 'disable') {
          const r = await dmTasks.dispatch({ op: 'enableAccounts', ids, enabled: action === 'enable' });
          if (isRemote) {
            return {
              ok: true,
              platform,
              action,
              ids: rawIds,
              ...(Array.isArray(r?.accounts) ? { accounts: sanitizeRemoteDmAccounts(r.accounts) } : {}),
              ...(r?.account && typeof r.account === 'object' ? { account: sanitizeRemoteDmAccount(r.account, 0) } : {})
            };
          }
          return { ok: true, platform, action, ids: rawIds, ...(r && typeof r === 'object' ? r : {}) };
        }
        if (action === 'check' || action === 'points') {
          let targetIds = ids;
          if (!targetIds.length) {
            const { st } = await ensureStateLoaded();
            const dmRaw = st?.dmAccounts;
            const dmArr = Array.isArray(dmRaw)
              ? dmRaw
              : Object.entries(dmRaw || {}).map(([id, a]) => ({ id, ...(a || {}) }));
            targetIds = dmArr.filter(a => a && a.id && !recycledIds.has(a.id) && a.enabled !== false).map(a => a.id).sort();
          }
          if (!targetIds.length) {
            return { ok: true, platform, action, account: null, accounts: [] };
          }
          const singleExplicit = targetIds.length === 1 && !Array.isArray(body.ids) && !Array.isArray(body.accountIds) && Boolean(body.id || body.accountId);
          const r = singleExplicit
            ? await dmTasks.dispatch({ op: 'checkAccount', id: targetIds[0] })
            : await dmTasks.dispatch({ op: 'checkAccounts', ids: targetIds });
          if (isRemote && r && typeof r === 'object') {
            if (Array.isArray(r.results) || Array.isArray(r.accounts)) {
              const rawList = Array.isArray(r.results) ? r.results : r.accounts;
              return { ok: true, platform, action, accounts: sanitizeRemoteDmAccounts(rawList) };
            }
            if (r.account && typeof r.account === 'object') {
              const safeAcc = sanitizeRemoteDmAccount(r.account, 0);
              return { ok: true, platform, action, account: safeAcc, accounts: [safeAcc] };
            }
            if (r.id) {
              const safeAcc = sanitizeRemoteDmAccount(r, 0);
              return { ok: true, platform, action, account: safeAcc, accounts: [safeAcc] };
            }
            return { ok: true, platform, action, accounts: [] };
          }
          return { ok: true, platform, action, ...(r && typeof r === 'object' ? r : { result: r }) };
        }
        if (action === 'markLoggedIn') {
          const targetIds = ids.length ? ids : (accountIdArg ? [accountIdArg] : []);
          const r = await dmTasks.dispatch({
            op: 'markLoggedIn',
            ids: targetIds,
            ...(targetIds.length === 1 ? { id: targetIds[0] } : {})
          });
          if (isRemote) {
            return {
              ok: true,
              platform,
              action,
              ids: rawIds,
              ...(Array.isArray(r?.accounts) ? { accounts: sanitizeRemoteDmAccounts(r.accounts) } : {}),
              ...(r?.account && typeof r.account === 'object' ? { account: sanitizeRemoteDmAccount(r.account, 0) } : {})
            };
          }
          return { ok: true, platform, action, ids: rawIds, ...(r && typeof r === 'object' ? r : { result: r }) };
        }
        if (action === 'setConcurrency') {
          const conc = Number(body.concurrency);
          if (!Number.isInteger(conc) || conc < 1 || conc > 5) {
            throw Error('Dreamina 账号并发数必须为 1~5 之间的整数');
          }
          const targetIds = ids.length ? ids : (accountIdArg ? [accountIdArg] : []);
          if (!targetIds.length) throw Error('请提供要设置并发数的 Dreamina 账号 ID');
          const r = await dmTasks.dispatch({
            op: 'setConcurrency',
            ids: targetIds,
            ...(targetIds.length === 1 ? { id: targetIds[0] } : {}),
            concurrency: conc
          });
          if (isRemote) {
            return {
              ok: true,
              platform,
              action,
              ids: rawIds,
              concurrency: conc,
              ...(Array.isArray(r?.accounts) ? { accounts: sanitizeRemoteDmAccounts(r.accounts) } : {}),
              ...(r?.account && typeof r.account === 'object' ? { account: sanitizeRemoteDmAccount(r.account, 0) } : {})
            };
          }
          return { ok: true, platform, action, ids: rawIds, concurrency: conc, ...(r && typeof r === 'object' ? r : { result: r }) };
        }
        if (action === 'reset' || action === 'resetExhausted') {
          const targetIds = ids.length ? ids : (accountIdArg ? [accountIdArg] : []);
          const r = await dmTasks.dispatch({
            op: 'resetAccount',
            ids: targetIds,
            ...(targetIds.length === 1 ? { id: targetIds[0] } : {})
          });
          return { ok: true, platform, action, ids: rawIds, ...(r && typeof r === 'object' ? r : { result: r }) };
        }
        if (action === 'open') {
          const targetId = ids[0] || accountIdArg;
          if (!targetId) throw Error('请提供要打开网页的 Dreamina 账号 ID');
          const r = await dmTasks.dispatch({ op: 'open', id: targetId });
          return { ok: true, platform, action, id: targetId, ...(r && typeof r === 'object' ? r : { result: r }) };
        }
      }
      if (platform === 'higgsfield') {
        if (root.BAM_FEATURES?.higgsfield === false) throw Error('Higgsfield 已下架');
        if (!hfTasks) throw Error('Higgsfield 模块未加载');
        const sanitizeRemoteHfAccounts = list => (Array.isArray(list) ? list : []).map((item, idx) => {
          const v = vmap?.r2v?.higgsfield?.get(item?.id);
          return {
            id: v?.vid || `hf_${idx + 1}`,
            name: v?.label || `Higgsfield 账号 #${idx + 1}`,
            enabled: item?.enabled !== false,
            status: item?.status || 'unverified',
            loggedIn: !!item?.loggedIn,
            exhausted: !!(item?.exhausted || item?.status === 'exhausted'),
            freeRemaining: item?.freeRemaining ?? null,
            busy: !!item?.busy,
            ...(item?.error ? { error: scrubRemoteText(item.error) } : {})
          };
        });
        if (action === 'enable' || action === 'disable') {
          const r = await hfTasks.dispatch({ op: 'enableAccounts', ids, enabled: action === 'enable' });
          if (isRemote) {
            return {
              ok: true,
              platform,
              action,
              ids: rawIds,
              ...(Array.isArray(r?.accounts) ? { accounts: sanitizeRemoteHfAccounts(r.accounts) } : {})
            };
          }
          return { ok: true, platform, action, ids: rawIds, ...(r && typeof r === 'object' ? r : {}) };
        }
        if (action === 'check' || action === 'points') {
          let targetIds = ids;
          if (!targetIds.length) {
            const { st } = await ensureStateLoaded();
            const hfRaw = st?.hfAccounts;
            const hfArr = Array.isArray(hfRaw)
              ? hfRaw
              : Object.entries(hfRaw || {}).map(([id, a]) => ({ id, ...(a || {}) }));
            targetIds = hfArr.filter(a => a && a.id && !recycledIds.has(a.id) && a.enabled !== false).map(a => a.id).sort();
          }
          const r = await hfTasks.dispatch({ op: 'checkAccounts', ids: targetIds });
          if (isRemote && r && typeof r === 'object') {
            const rawList = Array.isArray(r.results) ? r.results : (Array.isArray(r.accounts) ? r.accounts : []);
            return { ok: true, platform, action, accounts: sanitizeRemoteHfAccounts(rawList) };
          }
          return { ok: true, platform, action, ...(r && typeof r === 'object' ? r : { result: r }) };
        }
        if (action === 'markLoggedIn') {
          const r = await hfTasks.dispatch({ op: 'markLoggedIn', ids });
          return { ok: true, platform, action, result: r };
        }
        if (action === 'reset' || action === 'resetExhausted') {
          const r = await hfTasks.dispatch({ op: 'resetExhausted', ids });
          return { ok: true, platform, action, result: r };
        }
      }
      if (platform === 'muses') {
        if (!musesTasks) throw Error('Muses 模块未加载');
        const sanitizeRemoteMusesAccount = (item, idx = 0) => {
          const v = vmap?.r2v?.muses?.get(item?.id);
          return {
            id: v?.vid || `muses_${idx + 1}`,
            name: v?.label || `Muses 账号 #${idx + 1}`,
            label: v?.label || `Muses 账号 #${idx + 1}`,
            groupName: 'Muses',
            enabled: item?.enabled !== false,
            status: item?.status || 'unknown',
            busy: !!item?.busy,
            hasTab: !!item?.hasTab,
            lastUsedAt: Number(item?.lastUsedAt || 0),
            lastError: item?.lastError ? scrubRemoteText(item.lastError) : '',
            cooldownUntil: Number(item?.cooldownUntil || 0),
            quotaReason: item?.quotaReason || '',
            quotaResetAt: item?.quotaResetAt || null,
            quotaRecoverEstimatedAt: item?.quotaRecoverEstimatedAt || null,
            quotaResetConfidence: item?.quotaResetConfidence || '',
            recent7dVideoCount: Number(item?.recent7dVideoCount || 0)
          };
        };
        const sanitizeRemoteMusesAccounts = list => (Array.isArray(list) ? list : []).map((item, idx) => sanitizeRemoteMusesAccount(item, idx));
        const targetIds = ids.length ? ids : (accountIdArg ? [accountIdArg] : []);
        if (action === 'enable' || action === 'disable') {
          const enabled = action === 'enable';
          const r = await musesTasks.dispatch({
            op: targetIds.length === 1 && body.id && !Array.isArray(body.ids) && !Array.isArray(body.accountIds) ? 'enableAccount' : 'enableAccounts',
            ...(targetIds.length === 1 ? { id: targetIds[0] } : {}),
            ids: targetIds,
            enabled
          });
          if (isRemote) {
            return {
              ok: true,
              platform,
              action,
              ids: rawIds,
              ...(Array.isArray(r?.accounts) ? { accounts: sanitizeRemoteMusesAccounts(r.accounts) } : {})
            };
          }
          return { ok: true, platform, action, ids: rawIds, ...(r && typeof r === 'object' ? r : {}) };
        }
        if (action === 'open' || action === 'openAccount') {
          const targetId = targetIds[0];
          if (!targetId) throw Error('请提供要打开网页的 Muses 账号 ID');
          const r = await musesTasks.dispatch({ op: 'openAccount', id: targetId });
          return { ok: true, platform, action, id: targetId, ...(r && typeof r === 'object' ? r : { result: r }) };
        }
        if (action === 'close' || action === 'closeAccount') {
          const targetId = targetIds[0];
          if (!targetId) throw Error('请提供要关闭网页的 Muses 账号 ID');
          const r = await musesTasks.dispatch({ op: 'closeAccount', id: targetId });
          return { ok: true, platform, action, id: targetId, ...(r && typeof r === 'object' ? r : { result: r }) };
        }
        if (action === 'check') {
          let checkIds = targetIds;
          if (isRemote && !checkIds.length) {
            checkIds = [...(vmap?.r2v?.muses?.keys() || [])].filter(id => !recycledIds.has(id));
            if (!checkIds.length) return { ok: true, platform, action, accounts: [] };
          }
          const r = await musesTasks.dispatch({
            op: 'checkAccounts',
            ...(checkIds.length ? { ids: checkIds } : {})
          });
          if (isRemote && r && typeof r === 'object') {
            const rawList = Array.isArray(r.results) ? r.results : (Array.isArray(r.accounts) ? r.accounts : []);
            const filtered = rawList.filter(item => item && (!vmap?.r2v?.muses || vmap.r2v.muses.has(item.id)));
            return { ok: true, platform, action, accounts: sanitizeRemoteMusesAccounts(filtered) };
          }
          return { ok: true, platform, action, ...(r && typeof r === 'object' ? r : { result: r }) };
        }
        if (action === 'clearCooldown' || action === 'resetCooldown' || action === 'reset') {
          await musesTasks.dispatch({ op: 'clearCooldown', ids, id: accountIdArg, accountId: accountIdArg });
          return { ok: true, platform: 'muses', action: 'clearCooldown', ids: rawIds };
        }
      }
      if (platform === 'heygen') {
        if (!heygenTasks) throw Error('HeyGen 模块未加载');
        if (isRemote && action !== 'check' && action !== 'checkLogin') {
          throw Error('安全锁定：网络 MCP 下 HeyGen 仅允许执行 check 检测操作，其他账号管理操作请在本机界面执行');
        }
        const sanitizeRemoteHeyGenAccount = (item, idx = 0) => {
          const v = vmap?.r2v?.heygen?.get(item?.id);
          const quotaLimit = Number.isFinite(Number(item?.quotaLimit)) ? Number(item.quotaLimit) : 3;
          const quotaUsed = Number.isFinite(Number(item?.quotaUsed)) ? Number(item.quotaUsed) : 0;
          const quotaRemaining = (item?.quotaRemaining !== undefined && item?.quotaRemaining !== null && Number.isFinite(Number(item.quotaRemaining)))
            ? Number(item.quotaRemaining)
            : Math.max(0, quotaLimit - quotaUsed);
          return {
            id: v?.vid || `heygen_${idx + 1}`,
            name: v?.label || `HeyGen 账号 #${idx + 1}`,
            label: v?.label || `HeyGen 账号 #${idx + 1}`,
            groupName: 'HeyGen',
            enabled: item?.enabled !== false,
            status: item?.status || 'unknown',
            busy: !!item?.busy,
            hasTab: !!item?.hasTab,
            lastUsedAt: Number(item?.lastUsedAt || 0),
            lastError: item?.lastError ? scrubRemoteText(item.lastError) : '',
            quotaMonth: item?.quotaMonth || '',
            quotaUsed,
            quotaLimit,
            quotaRemaining,
            quotaResetAt: item?.quotaResetAt || null,
            quotaSource: item?.quotaSource || '',
            photoAvatarGroupId: item?.photoAvatarGroupId || '',
            photoAvatarSlotsRemain: item?.photoAvatarSlotsRemain ?? null,
            onboardingDone: Boolean(item?.onboardingDone),
            cooldownUntil: Number(item?.cooldownUntil || 0),
            loginType: item?.loginType || '',
            lastKeepAliveAt: Number(item?.lastKeepAliveAt || 0)
          };
        };
        const sanitizeRemoteHeyGenAccounts = list => (Array.isArray(list) ? list : []).map((item, idx) => sanitizeRemoteHeyGenAccount(item, idx));
        const targetIds = ids.length ? ids : (accountIdArg ? [accountIdArg] : []);
        if (action === 'enable' || action === 'disable') {
          const enabled = action === 'enable';
          const r = await heygenTasks.dispatch({
            op: targetIds.length === 1 && body.id && !Array.isArray(body.ids) && !Array.isArray(body.accountIds) ? 'enableAccount' : 'enableAccounts',
            ...(targetIds.length === 1 ? { id: targetIds[0] } : {}),
            ids: targetIds,
            enabled
          });
          return { ok: true, platform: 'heygen', action, ids: rawIds, ...(r && typeof r === 'object' ? r : {}) };
        }
        if (action === 'open' || action === 'openAccount') {
          const targetId = targetIds[0];
          if (!targetId) throw Error('请提供要打开网页的 HeyGen 账号 ID');
          const r = await heygenTasks.dispatch({ op: 'openAccount', id: targetId });
          return { ok: true, platform: 'heygen', action: 'open', id: targetId, ...(r && typeof r === 'object' ? r : { result: r }) };
        }
        if (action === 'close' || action === 'closeAccount') {
          const targetId = targetIds[0];
          if (!targetId) throw Error('请提供要关闭网页的 HeyGen 账号 ID');
          const r = await heygenTasks.dispatch({ op: 'closeAccount', id: targetId });
          return { ok: true, platform: 'heygen', action: 'close', id: targetId, ...(r && typeof r === 'object' ? r : { result: r }) };
        }
        if (action === 'check' || action === 'checkLogin') {
          let checkIds = targetIds;
          if (isRemote && !checkIds.length) {
            checkIds = [...(vmap?.r2v?.heygen?.keys() || [])].filter(id => !recycledIds.has(id));
            if (!checkIds.length) return { ok: true, platform: 'heygen', action, accounts: [] };
          }
          const r = await heygenTasks.dispatch({
            op: 'checkAccounts',
            ...(checkIds.length ? { ids: checkIds } : {})
          });
          if (isRemote && r && typeof r === 'object') {
            const rawList = Array.isArray(r.results) ? r.results : (Array.isArray(r.accounts) ? r.accounts : []);
            const filtered = rawList.filter(item => item && (!vmap?.r2v?.heygen || vmap.r2v.heygen.has(item.id)));
            return { ok: true, platform: 'heygen', action, accounts: sanitizeRemoteHeyGenAccounts(filtered) };
          }
          return { ok: true, platform: 'heygen', action, ...(r && typeof r === 'object' ? r : { result: r }) };
        }
        if (action === 'clearCooldown' || action === 'resetCooldown') {
          const r = await heygenTasks.dispatch({ op: 'clearCooldown', ids: targetIds, id: accountIdArg || targetIds[0], accountId: accountIdArg || targetIds[0] });
          return { ok: true, platform: 'heygen', action: 'clearCooldown', ids: rawIds, ...(r && typeof r === 'object' ? r : {}) };
        }
        if (action === 'resetQuota' || action === 'reset') {
          const r = await heygenTasks.dispatch({ op: 'resetQuota', ids: targetIds, id: accountIdArg || targetIds[0], accountId: accountIdArg || targetIds[0] });
          return { ok: true, platform: 'heygen', action: 'resetQuota', ids: rawIds, ...(r && typeof r === 'object' ? r : {}) };
        }
        if (action === 'autoLogin' || action === 'login') {
          const r = await heygenTasks.dispatch({ op: 'autoLogin', ids: targetIds, ...(targetIds.length === 1 ? { id: targetIds[0] } : {}) });
          return { ok: true, platform: 'heygen', action: 'autoLogin', ids: rawIds, ...(r && typeof r === 'object' ? r : { result: r }) };
        }
        if (action === 'keepAlive') {
          const targetId = targetIds[0] || accountIdArg;
          const r = await heygenTasks.dispatch({ op: 'keepAlive', ...(targetId ? { id: targetId } : {}), ...(targetIds.length > 1 ? { ids: targetIds } : {}) });
          return { ok: true, platform: 'heygen', action: 'keepAlive', ...(targetId ? { id: targetId } : {}), ids: rawIds, ...(r && typeof r === 'object' ? r : { result: r }) };
        }
      }
      throw Error(`不支持的账号操作：platform=${platform}, action=${action}`);
    }

    return { handleListAccounts, handleAccountAction };
  }

  root.BAMAiModules.createAccountsApi = createAccountsApi;
})();
