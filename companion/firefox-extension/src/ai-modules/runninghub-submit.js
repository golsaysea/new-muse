/* 独立 RunningHub 提交模块（支持积分通道 multi / mv / inf；免费通道 qc_h3 受 BAM_FEATURES.runninghubFree 控制）。 */
(() => {
  'use strict';
  const root = typeof globalThis !== 'undefined' ? globalThis : window;
  root.BAMAiModules = root.BAMAiModules || {};

  function createRunningHubSubmitter(ctx) {
    const {
      api,
      DB,
      rhTasks,
      museBridge,
      gdrive,
      fetchMediaBlob,
      probeAudioDuration,
      synthesizeGeminiTts,
      resolveDeliveryMode,
      assertSafeRemoteBatchBody,
      markRemoteTaskId,
      pushRemoteLog,
      log
    } = ctx;

    const parseDur = (val, fallback, min, max) => {
      if (val === undefined || val === null || val === '' || val === 0 || val === '0') return fallback;
      const n = Number(String(val).replace(/秒|s$/i, ''));
      const num = Number.isFinite(n) && n !== 0 ? n : fallback;
      return Math.max(min, Math.min(max, num));
    };
    const clampRes = (val, fallback) => {
      if (val === undefined || val === null || val === '') return fallback;
      const n = Number(val);
      const num = Number.isFinite(n) ? n : fallback;
      return Math.max(0.6, Math.min(2.0, +num.toFixed(2)));
    };

    async function submitRunningHubBatch(body, isRemote = false) {
      const remoteFlag = !!(isRemote || (body && body.remote));
      if (remoteFlag) assertSafeRemoteBatchBody(body);

      if (Array.isArray(body.items) && !body.items.length) {
        throw Error('请提供至少 1 条 RunningHub 任务（没有待提交任务）');
      }
      if (Array.isArray(body.segments) && !body.segments.length) {
        throw Error('请提供至少 1 条 RunningHub 任务（没有待提交任务）');
      }

      const rhFreeOn = root.BAM_FEATURES?.runninghubFree !== false;
      const defaultMod = rhFreeOn ? 'qc_h3' : 'multi';
      const rawMod = String(body.module || defaultMod).trim().toLowerCase();
      let mod = defaultMod;
      if (rawMod === 'qc_h3' || rawMod === 'h3' || rawMod === 'native_h3' || rawMod === 'ai_generator') {
        if (!rhFreeOn) {
          throw Error('RunningHub 免费 H3 通道 (qc_h3) 已下架，请改用 RunningHub 积分通道 (multi / mv / inf)、Dreamina 或 Colab H3');
        }
        mod = 'qc_h3';
      } else if (rawMod === 'multi' || rawMod === 'h3_multi') {
        mod = 'multi';
      } else if (rawMod === 'mv' || rawMod === 'digital_human' || rawMod === 'h3_mv') {
        mod = 'mv';
      } else if (rawMod === 'inf' || rawMod === 'inf_mv' || rawMod === 'inf_digital_human') {
        mod = 'inf';
      } else {
        throw Error(`不支持的 RunningHub 功能模块：${body.module}（可选：${rhFreeOn ? 'qc_h3 / ' : ''}multi / mv / inf）`);
      }

      const folder = body.folder || 'RunningHub';
      const defaultRemoteDelivery = museBridge?.getDefaultDeliveryMode?.() || 'cloud';
      const deliveryMode = resolveDeliveryMode(body) || (remoteFlag ? defaultRemoteDelivery : (defaultRemoteDelivery === 'both' ? 'both' : ''));
      const batchName = String(body.batchName || body.name || `RunningHub_${mod}`).trim();
      const items = [];
      const tempRhIds = [];
      const cleanupRhTempIds = async () => {
        if (tempRhIds.length && DB.deleteImage) {
          await Promise.all(tempRhIds.splice(0).map(id => DB.deleteImage(id).catch(() => {})));
        }
      };

      const loadAudioOrTts = async (audioRef, ttsSpec) => {
        if (audioRef) {
          const au = await fetchMediaBlob(audioRef, 'audio', { remote: remoteFlag });
          tempRhIds.push(au.id);
          return { id: au.id, name: au.name, dur: au.size ? await probeAudioDuration(au.blob) : 0 };
        }
        if (ttsSpec && ttsSpec.text) {
          const ttsOut = await synthesizeGeminiTts(ttsSpec);
          const aid = `ai_tts_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
          await DB.putImage({ id: aid, name: 'tts_audio.wav', type: ttsOut.mime, blob: ttsOut.blob, createdAt: Date.now() });
          tempRhIds.push(aid);
          return { id: aid, name: 'tts_audio.wav', dur: ttsOut.blob.size ? await probeAudioDuration(ttsOut.blob) : 0 };
        }
        return null;
      };

      try {
        if (mod === 'qc_h3') {
          // RunningHub 原生 H3 视频（Minimax H3-RH Enhanced，固定 1080p，每号每日免费 1 条，支持 0~9 参考图、可选音频/TTS 与文生视频）
          const rawItems = Array.isArray(body.segments) && body.segments.length
            ? body.segments
            : (Array.isArray(body.items) && body.items.length ? body.items : (body.prompt ? [body] : []));
          if (!rawItems.length) throw Error('请提供至少 1 条 RunningHub H3 任务（没有待提交任务）');

          for (let i = 0; i < rawItems.length; i++) {
            const it = rawItems[i] || {};
            const prompt = String(it.prompt || body.prompt || '').trim();
            if (!prompt) throw Error(`第 ${i + 1} 条 RunningHub H3 任务缺少提示词`);
            const imgRefs = Array.isArray(it.images) ? it.images.filter(Boolean) : [it.image].filter(Boolean);
            if (imgRefs.length > 9) throw Error(`第 ${i + 1} 条 RunningHub H3 任务最多支持 9 张参考图`);
            const images = [];
            for (const ref of imgRefs) {
              const im = await fetchMediaBlob(ref, 'image', { remote: remoteFlag });
              tempRhIds.push(im.id);
              images.push({ id: im.id, name: im.name });
            }
            const audioRef = it.audio || body.audio;
            const ttsSpec = (it.tts && it.tts.text) ? it.tts : ((body.tts && body.tts.text) ? body.tts : null);
            const audioDraft = await loadAudioOrTts(audioRef, ttsSpec);
            const duration = Math.round(parseDur(it.duration ?? body.duration, 10, 5, 15));
            const resolution = '1080p';
            const aspect = it.aspect || body.aspect || '9:16';
            const itemId = `qch3_${Date.now().toString(36)}_${i + 1}_${Math.random().toString(36).slice(2, 6)}`;
            items.push({
              id: itemId,
              module: 'qc_h3',
              draft: {
                name: String(it.name || body.batchName || `H3原生_${i + 1}`).trim(),
                prompt,
                images,
                ...(audioDraft ? { audio: audioDraft } : {}),
                duration,
                resolution,
                aspect,
                opt: !!(it.opt !== undefined ? it.opt : body.opt)
              }
            });
          }
        } else if (mod === 'multi') {
          // RunningHub 积分通道：H3多参考（1~9 张参考图，默认 10s / 1.5MP / opt=true）
          const rawItems = Array.isArray(body.segments) && body.segments.length
            ? body.segments
            : (Array.isArray(body.items) && body.items.length ? body.items : (body.prompt || body.images || body.image ? [body] : []));
          if (!rawItems.length) throw Error('请提供至少 1 条 RunningHub H3多参考任务（没有待提交任务）');

          for (let i = 0; i < rawItems.length; i++) {
            const it = rawItems[i] || {};
            const prompt = String(it.prompt || body.prompt || '').trim();
            if (!prompt) throw Error(`第 ${i + 1} 条 RunningHub H3多参考任务缺少提示词`);
            const rawImgs = Array.isArray(it.images) ? it.images : (it.image ? [it.image] : (Array.isArray(body.images) ? body.images : [body.image]));
            const imgRefs = rawImgs.filter(Boolean);
            if (!imgRefs.length || imgRefs.length > 9) throw Error(`第 ${i + 1} 条 RunningHub H3多参考任务请添加 1–9 张参考图片`);
            const images = [];
            for (const ref of imgRefs) {
              const im = await fetchMediaBlob(ref, 'image', { remote: remoteFlag });
              tempRhIds.push(im.id);
              images.push({ id: im.id, name: im.name });
            }
            const duration = parseDur(it.duration ?? body.duration, 10, 1, 30);
            const resVal = clampRes(it.res ?? body.res, 1.5);
            const aspect = it.aspect || body.aspect || '9:16';
            const optFlag = (it.opt !== undefined ? it.opt : body.opt) !== false;
            const plusFlag = !!(it.plus !== undefined ? it.plus : body.plus);
            const itemId = `rhmulti_${Date.now().toString(36)}_${i + 1}_${Math.random().toString(36).slice(2, 6)}`;
            items.push({
              id: itemId,
              module: 'multi',
              draft: {
                name: String(it.name || body.batchName || `H3多参考_${i + 1}`).trim(),
                prompt,
                images,
                duration,
                res: resVal,
                aspect,
                opt: optFlag,
                plus: plusFlag
              }
            });
          }
        } else if (mod === 'mv') {
          // RunningHub 积分通道：H3数字人（共用音频/TTS + 多段，每段 1~6 图，默认 2MP / opt=true）
          const rawSegs = Array.isArray(body.segments) && body.segments.length
            ? body.segments
            : (Array.isArray(body.items) && body.items.length ? body.items : []);
          if (!rawSegs.length) throw Error('RunningHub H3数字人 (module="mv") 请提供至少 1 段 segments');
          const audioDraft = await loadAudioOrTts(body.audio, (body.tts && body.tts.text) ? body.tts : null);
          if (!audioDraft) throw Error('RunningHub H3数字人 (module="mv") 请提供 audio 音频路径/URL 或 tts { text }');

          const segs = [];
          let cursor = 0;
          for (let i = 0; i < rawSegs.length; i++) {
            const s = rawSegs[i] || {};
            const prompt = String(s.prompt || body.prompt || '').trim();
            if (!prompt) throw Error(`RunningHub H3数字人第 ${i + 1} 段缺少生成词`);
            const imgRefs = Array.isArray(s.images) ? s.images.filter(Boolean) : [s.image].filter(Boolean);
            if (!imgRefs.length || imgRefs.length > 6) throw Error(`RunningHub H3数字人第 ${i + 1} 段请添加 1–6 张参考图片`);
            const images = [];
            for (const ref of imgRefs) {
              const im = await fetchMediaBlob(ref, 'image', { remote: remoteFlag });
              tempRhIds.push(im.id);
              images.push({ id: im.id, name: im.name });
            }
            const hasStart = Number.isFinite(Number(s.start));
            const hasEnd = Number.isFinite(Number(s.end));
            const start = hasStart ? Math.max(0, Number(s.start)) : cursor;
            const segDur = parseDur(s.duration ?? body.duration, 10, 0.5, 600);
            const end = hasEnd ? Number(s.end) : +(start + segDur).toFixed(2);
            if (!(end > start)) throw Error(`RunningHub H3数字人第 ${i + 1} 段结束秒数必须大于起点`);
            cursor = end;
            segs.push({
              id: `s${i + 1}`,
              start,
              end,
              prompt,
              images
            });
          }
          const resVal = clampRes(body.res, 2);
          const aspect = body.aspect || '9:16';
          const optFlag = body.opt !== false;
          const plusFlag = !!body.plus;
          items.push({
            id: `rhmv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            module: 'mv',
            draft: {
              name: String(body.batchName || body.name || 'H3数字人').trim(),
              audio: audioDraft,
              segs,
              res: resVal,
              aspect,
              opt: optFlag,
              plus: plusFlag
            }
          });
        } else if (mod === 'inf') {
          // RunningHub 积分通道：Inf数字人（1 张人物图 + 音频/TTS + 可选生成词）
          const rawItems = Array.isArray(body.segments) && body.segments.length
            ? body.segments
            : (Array.isArray(body.items) && body.items.length ? body.items : [body]);
          if (!rawItems.length) throw Error('请提供至少 1 条 RunningHub Inf数字人任务');

          for (let i = 0; i < rawItems.length; i++) {
            const it = rawItems[i] || {};
            const imgRef = it.image || (Array.isArray(it.images) ? it.images.find(Boolean) : null)
              || body.image || (Array.isArray(body.images) ? body.images.find(Boolean) : null);
            if (!imgRef) throw Error(`第 ${i + 1} 条 RunningHub Inf数字人任务请添加人物图片`);
            const im = await fetchMediaBlob(imgRef, 'image', { remote: remoteFlag });
            tempRhIds.push(im.id);
            const audioRef = it.audio || body.audio;
            const ttsSpec = (it.tts && it.tts.text) ? it.tts : ((body.tts && body.tts.text) ? body.tts : null);
            const audioDraft = await loadAudioOrTts(audioRef, ttsSpec);
            if (!audioDraft) throw Error(`第 ${i + 1} 条 RunningHub Inf数字人任务请提供 audio 或 tts`);
            const prompt = String(it.prompt ?? body.prompt ?? '').trim();
            if (prompt.length > 5000) throw Error(`第 ${i + 1} 条 RunningHub Inf数字人生成词超过 5000 字`);
            const plusFlag = !!(it.plus !== undefined ? it.plus : body.plus);
            items.push({
              id: `rhinf_${Date.now().toString(36)}_${i + 1}_${Math.random().toString(36).slice(2, 6)}`,
              module: 'inf',
              draft: {
                name: String(it.name || body.batchName || `Inf数字人_${i + 1}`).trim(),
                images: [{ id: im.id, name: im.name }],
                audio: audioDraft,
                prompt,
                plus: plusFlag
              }
            });
          }
        }

        let res;
        if (rhTasks && typeof rhTasks.dispatch === 'function') {
          res = await rhTasks.dispatch({
            op: 'add',
            items,
            folder,
            remoteOwned: remoteFlag,
            ...(body.autoSendToReview === true ? { autoSendToReview: true } : {}),
            ...(body.originAccountId ? { originAccountId: String(body.originAccountId) } : {}),
            deliveryMode: deliveryMode || undefined
          });
          if (res && res.ok === false) throw Error(res.error || 'RunningHub 任务提交失败');
        } else if (api && api.runtime && typeof api.runtime.sendMessage === 'function') {
          const r = await api.runtime.sendMessage({ type: 'bam.rhTasks', op: 'add', items, folder, remoteOwned: remoteFlag, deliveryMode: deliveryMode || undefined });
          if (r && r.ok === false) throw Error(r.error || 'RunningHub 任务提交失败');
          res = r?.data || r;
        } else if (typeof browser !== 'undefined' && browser.runtime && typeof browser.runtime.sendMessage === 'function') {
          const r = await browser.runtime.sendMessage({ type: 'bam.rhTasks', op: 'add', items, folder, remoteOwned: remoteFlag, deliveryMode: deliveryMode || undefined });
          if (r && r.ok === false) throw Error(r.error || 'RunningHub 任务提交失败');
          res = r?.data || r;
        } else {
          throw Error('RunningHub 模块未启用或未加载');
        }

        const rhIdsOut = res?.ids || [];
        const created = DB.getRhTask
          ? (await Promise.all(rhIdsOut.map(id => DB.getRhTask(id)))).filter(Boolean)
          : [];
        if (created.length || (!res?.added && !rhIdsOut.length)) await cleanupRhTempIds();
        if (remoteFlag) for (const id of rhIdsOut) markRemoteTaskId(id);

        const batchKey = items[0]?.id ? `rh-${items[0].id}` : `rh_batch_${Date.now().toString(36)}`;
        const batchId = created[0]?.productId || created[0]?.id || (res?.ids && res.ids[0]) || batchKey;

        if (gdrive && (body.uploadToDrive !== undefined || body.driveFolder || deliveryMode)) {
          const driveTargets = created.length ? created : (res?.ids || []).map(id => ({ id, productId: id }));
          for (const t of driveTargets) {
            await gdrive.setBatchPolicy(t.productId || t.id, {
              uploadToDrive: body.uploadToDrive !== undefined ? !!body.uploadToDrive : (deliveryMode === 'cloud' || deliveryMode === 'both'),
              driveFolder: body.driveFolder || '',
              deliveryMode
            });
          }
        }

        if (remoteFlag) {
          pushRemoteLog('info', `已提交 RunningHub（${mod}）任务共 ${created.length || items.length} 条`, { batchId, taskIds: rhIdsOut });
        }
        log('info', `已接收 AI 提交的 RunningHub（${mod}）任务共 ${created.length || items.length} 条${deliveryMode === 'cloud' ? '（云端直达模式）' : ''}`);

        return {
          ok: true,
          platform: 'runninghub',
          module: mod,
          batchId,
          batchName: created[0]?.productName || batchName,
          deliveryMode: deliveryMode || 'local',
          added: res?.added || (res?.ids ? res.ids.length : 0) || created.length || items.length,
          taskIds: rhIdsOut
        };
      } catch (err) {
        await cleanupRhTempIds();
        throw err;
      }
    }

    return { submitRunningHubBatch };
  }

  root.BAMAiModules.createRunningHubSubmitter = createRunningHubSubmitter;
})();
