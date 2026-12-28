/* 独立 Colab H3 / Dola 提交与 Gemini TTS 合成模块。 */
(() => {
  'use strict';
  const root = typeof globalThis !== 'undefined' ? globalThis : window;
  root.BAMAiModules = root.BAMAiModules || {};

  function createColabDolaSubmitter(ctx) {
    const { api, DB, colabTasks, dolaTasks, gdrive, museBridge, gemini, elevenLabs, taskDispatch, fetchMediaBlob, normDurationLabel, probeAudioDuration, resolveDeliveryMode, assertSafeDriveFolder, assertSafeRemoteBatchBody, buildVirtualAccountMap, markRemoteTaskId, pushRemoteLog, log, decodeBase64ToBytes, encodeBytesToBase64, parseWavDurationFromBytes, HOST_BASE } = ctx;

    async function synthesizeGeminiTts(ttsSpec = {}) {
      if (!gemini) throw Error('Gemini 配音模块未加载');
      const langs = Array.isArray(root.BAMTts?.LANGUAGES) ? root.BAMTts.LANGUAGES : [];
      const rawLang = String(ttsSpec?.language || ttsSpec?.lang || 'vi').trim();
      const matchedLang = langs.find(l => l.id.toLowerCase() === rawLang.toLowerCase() || l.name === rawLang);
      const language = matchedLang ? matchedLang.id : (rawLang || 'vi');

      const voices = Array.isArray(root.BAMTts?.VOICES) ? root.BAMTts.VOICES : [];
      const rawVoice = String(ttsSpec?.voice || 'Kore').trim();
      const matchedVoice = voices.find(x => String(x[0] || '').toLowerCase() === rawVoice.toLowerCase());
      const voice = matchedVoice ? matchedVoice[0] : rawVoice;

      const ttsRes = await gemini.dispatch({
        op: 'tts',
        language,
        text: String(ttsSpec?.text || ''),
        voice,
        style: String(ttsSpec?.style || '')
      });

      let blob = null;
      let mime = 'audio/wav';
      if (ttsRes && typeof ttsRes.arrayBuffer === 'function' && Number(ttsRes.size) > 0) {
        mime = ttsRes.type || 'audio/wav';
        blob = ttsRes;
      } else if (ttsRes?.base64) {
        const bytes = decodeBase64ToBytes(ttsRes.base64);
        mime = ttsRes.mimeType || 'audio/wav';
        blob = new Blob([bytes], { type: mime });
      }
      if (!blob || !blob.size) throw Error('Gemini TTS 配音生成未返回音频数据');
      const duration = await probeAudioDuration(blob);
      return { blob, mime, language, voice, duration };
    }

    async function handleTtsSynthesize(body = {}, isRemote = false) {
      const prov = String(body.provider || body.engine || '').trim().toLowerCase();
      const rawModel = String(body.model_id || body.modelId || body.model || '').trim().toLowerCase();
      const useElevenLabs = prov === 'elevenlabs' || prov === 'el' || rawModel.startsWith('eleven_') || rawModel === 'v3' || rawModel === 'v2' || ['v4', 'v4_turbo', 'v4turbo', 'turbo_v4', 'flash', 'turbo'].includes(rawModel);
      if (useElevenLabs) {
        if (!elevenLabs) throw Error('ElevenLabs 模块未加载');
        const isBatch = Array.isArray(body?.items) && body.items.length > 0;
        const payload = {
          ...body,
          ...((!body?.language_code && body?.language) ? { language_code: body.language } : {}),
          saveLocal: isRemote ? false : (body?.saveLocal !== false)
        };
        const res = await elevenLabs.dispatch({ op: isBatch ? 'ttsBatch' : 'tts', ...payload });
        if (!isBatch && res && typeof res === 'object') {
          const copy = { ...res };
          if (isRemote && copy.audioBase64 && body?.includeAudioBase64 !== false) {
            copy.audioDataUrl = `data:audio/mpeg;base64,${copy.audioBase64}`;
            copy.dataUrl = copy.audioDataUrl;
          }
          if (body?.includeAudioBase64 === false || (!isRemote && body?.includeAudioBase64 !== true)) {
            delete copy.audioBase64;
          }
          return copy;
        }
        return res;
      }
      const txt = String(body.text || '').trim();
      if (!txt) throw Error('配音文本 (text) 不能为空');
      if (isRemote && txt.length > 30000) throw Error('安全拦截：远程配音文本单次最长 30000 字');
      const { blob, mime, language, voice, duration } = await synthesizeGeminiTts({ ...body, text: txt });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const base64 = encodeBytesToBase64(bytes);
      if (isRemote) pushRemoteLog('info', `已合成 Gemini TTS 远程配音（${voice}, ${duration || 0}s）`);
      // Avoid doubling multi-MB payloads (both dataUrl and base64) over /bridge/reply on long scripts
      const attachDataUrl = isRemote && (body?.includeAudioBase64 === true || blob.size <= 512 * 1024);
      return {
        ok: true,
        model: root.BAMTts?.MODEL || 'gemini-3.8-flash-tts',
        language,
        voice,
        duration,
        size: blob.size,
        mimeType: mime,
        ...(attachDataUrl ? { dataUrl: `data:${mime};base64,${base64}` } : {}),
        base64
      };
    }

    async function submittedColabTasks(ids) {
      if (DB.getColabTask) return (await Promise.all(ids.map(id => DB.getColabTask(id)))).filter(Boolean);
      const byId = new Map((await DB.allColabTasks()).map(t => [t.id, t]));
      return ids.map(id => byId.get(id)).filter(Boolean);
    }

    async function submitColabBatch(body, isRemote = false) {
      const remoteFlag = Boolean(isRemote || (body && body.remote));
      if (remoteFlag) assertSafeRemoteBatchBody(body);
      if (body.driveFolder) assertSafeDriveFolder(body.driveFolder, 'driveFolder');
      const rawMod = String(body.module ?? body.model ?? '').trim().toLowerCase();
      let mod = (body.audio || body.tts) ? 'mv' : 'multi';
      if (rawMod) {
        if (rawMod === 'multi' || rawMod === 'h3_multi') mod = 'multi';
        else if (rawMod === 'mv' || rawMod === 'digital_human' || rawMod === 'h3_mv') mod = 'mv';
        else throw Error(`不支持的 Colab 功能模块：${body.module ?? body.model}（可选：multi / mv）`);
      }
      const clampColabRes = v => Math.max(0.6, Math.min(2.0, Number(v) || 1));
      const defaultRemoteDelivery = museBridge?.getDefaultDeliveryMode?.() || 'cloud';
      const deliveryMode = resolveDeliveryMode(body) || (remoteFlag ? defaultRemoteDelivery : (defaultRemoteDelivery === 'both' ? 'both' : ''));
      const batchKey = `cb_ai_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      let realAccountId = body.accountId || undefined;
      if (remoteFlag && realAccountId) {
        const st = await taskDispatch({ op: 'state' });
        const vmap = buildVirtualAccountMap(st);
        const rawAcc = String(realAccountId);
        if (vmap.v2r.colab.has(rawAcc)) {
          realAccountId = vmap.v2r.colab.get(rawAcc);
        } else if (!vmap.r2v.colab.has(rawAcc)) {
          throw Error('安全拦截：指定的 Colab 账号未启用或不可用');
        }
      }

      const tempIds = [];
      const cleanupTempIds = async () => {
        if (tempIds.length && DB.deleteImage) {
          await Promise.all(tempIds.splice(0).map(id => DB.deleteImage(id).catch(() => {})));
        }
      };

      try {
        if (mod === 'mv') {
          if (!body.audio && !(body.tts && body.tts.text)) {
            throw Error('Colab H3数字人 (module="mv") 需要提供 audio 音频路径/URL 或 tts { language, text, voice }');
          }
          const rawSegs = Array.isArray(body.segments) ? body.segments : [];
          if (!rawSegs.length) throw Error('Colab H3数字人请提供至少 1 段 segments');
          const prepSegs = rawSegs.map((s, i) => {
            const prompt = String(s?.prompt || '').trim();
            if (!prompt) throw Error(`第 ${i + 1} 段缺少生成词 (prompt)`);
            const imgRefs = Array.isArray(s?.images) ? s.images.filter(Boolean) : [s?.image].filter(Boolean);
            if (!imgRefs.length || imgRefs.length > 6) throw Error(`第 ${i + 1} 段请提供 1–6 张参考图片`);
            if (Number.isFinite(Number(s?.start)) && Number.isFinite(Number(s?.end)) && !(Number(s.end) > Number(s.start))) {
              throw Error(`第 ${i + 1} 段结束秒数 (${+Number(s.end).toFixed(2)}) 必须大于起点 (${+Number(s.start).toFixed(2)})`);
            }
            return { s, prompt, imgRefs };
          });

          let audioAsset = null;
          let probedTtsDur = 0;
          if (body.audio) {
            audioAsset = await fetchMediaBlob(body.audio, 'audio', { remote: remoteFlag });
            tempIds.push(audioAsset.id);
          } else {
            const ttsOut = await synthesizeGeminiTts(body.tts);
            probedTtsDur = ttsOut.duration || 0;
            const id = `ai_tts_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
            await DB.putImage({ id, name: 'tts_audio.wav', type: ttsOut.mime, blob: ttsOut.blob, createdAt: Date.now() });
            tempIds.push(id);
            audioAsset = { id, name: 'tts_audio.wav', type: ttsOut.mime, size: ttsOut.blob.size, blob: ttsOut.blob };
          }

          const totalDur = probedTtsDur > 0 ? probedTtsDur : await probeAudioDuration(audioAsset.blob);
          const segs = [];
          let cursor = 0;
          for (let i = 0; i < prepSegs.length; i++) {
            const { s, prompt, imgRefs } = prepSegs[i];
            const slots = [];
            for (const ref of imgRefs) {
              const im = await fetchMediaBlob(ref, 'image', { remote: remoteFlag });
              tempIds.push(im.id);
              slots.push({ id: im.id, name: im.name });
            }
            const start = Number.isFinite(Number(s.start)) ? +Number(s.start).toFixed(2) : cursor;
            const defaultDur = totalDur > start
              ? (prepSegs.length === 1 ? (totalDur - start) : Math.min(25, totalDur - start))
              : 10;
            const end = Number.isFinite(Number(s.end))
              ? +Number(s.end).toFixed(2)
              : +(start + (Number(s.duration) || defaultDur)).toFixed(2);
            if (!(end > start)) throw Error(`第 ${i + 1} 段结束秒数 (${end}) 必须大于起点 (${start})`);
            cursor = end;
            segs.push({ start, end, prompt, images: slots });
          }

          const itemId = `mv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
          const name = String(body.batchName || body.name || 'H3数字人').trim();
          const res = await colabTasks.dispatch({
            op: 'add',
            accountId: realAccountId,
            folder: body.folder || 'Colab',
            deliveryMode: deliveryMode || undefined,
            remoteOwned: remoteFlag,
            ...(body.autoSendToReview === true ? { autoSendToReview: true } : {}),
            ...(body.originAccountId ? { originAccountId: String(body.originAccountId) } : {}),
            items: [{
              id: itemId,
              module: 'mv',
              deliveryMode: deliveryMode || undefined,
              remoteOwned: remoteFlag,
            ...(body.autoSendToReview === true ? { autoSendToReview: true } : {}),
            ...(body.originAccountId ? { originAccountId: String(body.originAccountId) } : {}),
              draft: {
                name,
                opt: body.opt !== false,
                res: clampColabRes(body.res),
                aspect: body.aspect || '9:16',
                audio: { id: audioAsset.id, name: audioAsset.name, duration: totalDur || cursor },
                segs
              }
            }]
          });
          if (res && res.ok === false) throw Error(res.error || 'Colab H3数字人任务提交失败');

          const expectedIds = segs.map((_, i) => 'cb-' + itemId + '-s' + (i + 1));
          const created = await submittedColabTasks(expectedIds);
          if (created.length || !(res?.added > 0)) await cleanupTempIds();
          if (remoteFlag) for (const t of created) markRemoteTaskId(t.id);
          const productId = `cb-${itemId}`;
          if (gdrive && (body.uploadToDrive !== undefined || body.driveFolder || deliveryMode)) {
            await gdrive.setBatchPolicy(productId, {
              uploadToDrive: body.uploadToDrive !== undefined ? !!body.uploadToDrive : (deliveryMode === 'cloud' || deliveryMode === 'both'),
              driveFolder: body.driveFolder || '',
              deliveryMode
            });
          }
          log('info', `已接收 AI 提交的 Colab H3数字人「${name}」共 ${created.length} 段（无段数上限${deliveryMode === 'cloud' ? ' · 云端直达模式' : ''}）`);
          if (remoteFlag) pushRemoteLog('info', `已提交 Colab H3数字人远程批次（${created.length || res?.added || 0} 段）`, { batchId: productId, taskIds: created.map(t => t.id) });
          return {
            ok: true,
            platform: 'colab',
            module: 'mv',
            batchId: productId,
            batchName: created[0]?.batchName || name,
            batchFolder: created[0]?.batchName || name,
            audioDuration: totalDur || cursor,
            deliveryMode: deliveryMode || 'local',
            added: res?.added || created.length,
            taskIds: created.map(t => t.id)
          };
        }

        // Colab H3多参考 (module === 'multi')
        const rawItems = Array.isArray(body.segments) && body.segments.length
          ? body.segments
          : (Array.isArray(body.items) && body.items.length ? body.items : [body]);
        const prepItems = rawItems.map((it, i) => {
          const prompt = String(it?.prompt || '').trim();
          if (!prompt) throw Error(`第 ${i + 1} 条 Colab H3多参考任务缺少 prompt`);
          const imgRefs = Array.isArray(it?.images) ? it.images.filter(Boolean) : [it?.image].filter(Boolean);
          if (!imgRefs.length || imgRefs.length > 9) throw Error(`第 ${i + 1} 条 Colab H3多参考任务需提供 1–9 张图片`);
          return { it, prompt, imgRefs };
        });
        const items = [];
        for (let i = 0; i < prepItems.length; i++) {
          const { it, prompt, imgRefs } = prepItems[i];
          const images = [];
          for (const ref of imgRefs) {
            const im = await fetchMediaBlob(ref, 'image', { remote: remoteFlag });
            tempIds.push(im.id);
            images.push({ id: im.id, name: im.name });
          }
          const itemId = `m_${Date.now().toString(36)}_${i + 1}_${Math.random().toString(36).slice(2, 5)}`;
          items.push({
            id: itemId,
            module: 'multi',
            draft: {
              name: String(it.name || body.batchName || `H3多参考_${i + 1}`).trim(),
              prompt,
              images,
              duration: Math.max(1, Math.min(30, Number(String(it.duration ?? body.duration ?? 5).replace(/秒|s$/i, '')) || 5)),
              res: clampColabRes(it.res ?? body.res),
              aspect: it.aspect || body.aspect || '9:16',
              opt: (it.opt ?? body.opt) !== false
            }
          });
        }

        const res = await colabTasks.dispatch({
          op: 'add',
          accountId: realAccountId,
          folder: body.folder || 'Colab',
          deliveryMode: deliveryMode || undefined,
          remoteOwned: remoteFlag,
          items
        });
        if (res && res.ok === false) throw Error(res.error || 'Colab H3多参考任务提交失败');
        const created = await submittedColabTasks(items.map(item => 'cb-' + item.id));
        if (created.length || !(res?.added > 0)) await cleanupTempIds();
        if (remoteFlag) for (const t of created) markRemoteTaskId(t.id);
        if (gdrive && (body.uploadToDrive !== undefined || body.driveFolder || deliveryMode)) {
          for (const t of created) {
            await gdrive.setBatchPolicy(t.productId || t.id, {
              uploadToDrive: body.uploadToDrive !== undefined ? !!body.uploadToDrive : (deliveryMode === 'cloud' || deliveryMode === 'both'),
              driveFolder: body.driveFolder || '',
              deliveryMode
            });
          }
        }
        log('info', `已接收 AI 提交的 Colab H3多参考任务共 ${created.length} 条${deliveryMode === 'cloud' ? '（云端直达模式）' : ''}`);
        if (remoteFlag) pushRemoteLog('info', `已提交 Colab H3多参考远程批次（${created.length || res?.added || 0} 条）`, { batchId: created.length === 1 ? created[0].productId : batchKey, taskIds: created.map(t => t.id) });
        return {
          ok: true,
          platform: 'colab',
          module: 'multi',
          batchId: created.length === 1 ? created[0].productId : batchKey,
          deliveryMode: deliveryMode || 'local',
          added: res?.added || created.length,
          taskIds: created.map(t => t.id)
        };
      } catch (err) {
        await cleanupTempIds();
        throw err;
      }
    }

    async function submitDolaBatch(body, isRemote = false) {
      const remoteFlag = Boolean(isRemote || (body && body.remote));
      if (remoteFlag) assertSafeRemoteBatchBody(body);
      if (body.driveFolder) assertSafeDriveFolder(body.driveFolder, 'driveFolder');
      const batchName = String(body.batchName || body.name || 'Dola_AI批次').trim();
      const resolveDolaModel = (raw, fallback) => {
        const s = String(raw ?? '').trim();
        if (!s) return fallback;
        const fn = root.BAMPlatforms?.dola?.resolveModel;
        if (fn) {
          const hit = fn(s);
          if (!hit) throw Error(`不支持的 Dola 模型：${s}（可选：Seedance 2.0 Fast / Seedance 2.0 / Seedance 2.5）`);
          return hit.label || s;
        }
        const low = s.toLowerCase();
        if (['seedance 2.0 fast', 'seedance-2.0-fast', 'dreamina seedance 2.0 fast', '2.0-fast'].includes(low)) return 'Seedance 2.0 Fast';
        if (['seedance 2.0', 'seedance-2.0', 'seedance_v2.0', 'dreamina seedance 2.0', '2.0'].includes(low)) return s === 'Seedance 2.0' ? 'Seedance 2.0' : 'Seedance 2.0 Fast';
        if (['seedance 2.5', 'seedance-2.5', 'seedance_v2.5', 'dreamina seedance 2.5', '2.5'].includes(low)) return 'Seedance 2.5';
        throw Error(`不支持的 Dola 模型：${s}（可选：Seedance 2.0 Fast / Seedance 2.0 / Seedance 2.5）`);
      };
      const normDolaAspect = (raw, fallback = '9:16') => {
        const s = String(raw ?? '').trim();
        if (!s) return fallback;
        if (s === '自动' || s === '自動' || s.toLowerCase() === 'auto') return 'auto';
        if (['9:16', '16:9', '1:1', '4:3', '3:4', '21:9'].includes(s)) return s;
        throw Error(`不支持的 Dola 画面比例：${s}（可选：9:16 / 16:9 / 1:1 / 4:3 / 3:4 / 21:9 / auto）`);
      };
      const model = resolveDolaModel(body.model ?? body.settings?.model ?? '', 'Seedance 2.0 Fast');
      const defaultDuration = normDurationLabel(body.duration || body.settings?.duration, '5秒');
      const defaultAspect = normDolaAspect(body.aspect ?? body.settings?.aspect, '9:16');
      const rawSegs = Array.isArray(body.segments) && body.segments.length
        ? body.segments
        : (Array.isArray(body.items) ? body.items : []);
      if (!rawSegs.length) throw Error('Dola 任务请提供至少 1 条分镜 (segments)');

      const prepSegs = rawSegs.map((s, i) => {
        const prompt = String(s?.prompt || '').trim();
        if (!prompt) throw Error(`第 ${i + 1} 段缺少提示词 (prompt)`);
        const imgRefs = Array.isArray(s?.images) ? s.images.filter(Boolean) : [s?.image].filter(Boolean);
        if (imgRefs.length > 10) {
          throw Error(`Dola 单任务最多支持 10 张参考图（第 ${i + 1} 段提供了 ${imgRefs.length} 张）`);
        }
        const segModel = resolveDolaModel(s?.model ?? '', model);
        const segAspect = normDolaAspect(s?.aspect, defaultAspect);
        return { s, prompt, imgRefs, segModel, segAspect };
      });

      const segments = [];
      const tempDolaIds = [];
      const cleanupDolaTempIds = async () => {
        if (tempDolaIds.length && DB.deleteImage) {
          await Promise.all(tempDolaIds.splice(0).map(id => DB.deleteImage(id).catch(() => {})));
        }
      };
      try {
        for (let i = 0; i < prepSegs.length; i++) {
          const { s, prompt, imgRefs, segModel, segAspect } = prepSegs[i];
          const imageIds = [];
          let firstName = '';
          for (const ref of imgRefs) {
            const im = await fetchMediaBlob(ref, 'image', { remote: remoteFlag });
            tempDolaIds.push(im.id);
            imageIds.push(im.id);
            if (!firstName) firstName = im.name;
          }
          segments.push({
            name: s.name || `${batchName}_${i + 1}`,
            prompt,
            model: segModel,
            duration: normDurationLabel(s.duration, defaultDuration),
            aspect: segAspect,
            imageIds,
            imageName: firstName || (imageIds.length ? `${imageIds.length}张参考图` : '文生视频')
          });
        }

        const defaultRemoteDelivery = museBridge?.getDefaultDeliveryMode?.() || 'cloud';
        const deliveryMode = resolveDeliveryMode(body) || (remoteFlag ? defaultRemoteDelivery : (defaultRemoteDelivery === 'both' ? 'both' : ''));
        const res = await taskDispatch({
          op: 'add',
          platform: 'dola',
          batchName,
          deliveryMode: deliveryMode || undefined,
          remoteOwned: remoteFlag,
          settings: { model, duration: defaultDuration, aspect: defaultAspect },
          products: [{ name: batchName, segments }]
        });
        if (res && res.ok === false) throw Error(res.error || 'Dola 任务提交失败');
        const taskIds = res?.taskIds || [];
        if (taskIds.length > 0 || (res?.added || 0) > 0) {
          tempDolaIds.length = 0;
        } else {
          await cleanupDolaTempIds();
        }
        if (remoteFlag) for (const id of taskIds) markRemoteTaskId(id);
        if (gdrive && res?.batchId && (body.uploadToDrive !== undefined || body.driveFolder || deliveryMode)) {
          await gdrive.setBatchPolicy(res.batchId, {
            uploadToDrive: body.uploadToDrive !== undefined ? !!body.uploadToDrive : (deliveryMode === 'cloud' || deliveryMode === 'both'),
            driveFolder: body.driveFolder || '',
            deliveryMode
          });
        }
        log('info', `已接收 AI 提交的 Dola 批次「${batchName}」共 ${taskIds.length} 条任务${deliveryMode === 'cloud' ? '（云端直达模式）' : ''}`);
        if (remoteFlag) pushRemoteLog('info', `已提交 Dola 远程批次（${taskIds.length} 条）`, { batchId: res?.batchId, taskIds });
        return {
          ok: true,
          platform: 'dola',
          batchId: res?.batchId,
          batchName,
          deliveryMode: deliveryMode || 'local',
          added: res?.added || taskIds.length,
          taskIds
        };
      } catch (err) {
        await cleanupDolaTempIds();
        throw err;
      }
    }

    return { synthesizeGeminiTts, handleTtsSynthesize, submitColabBatch, submitDolaBatch };
  }

  root.BAMAiModules.createColabDolaSubmitter = createColabDolaSubmitter;
})();
