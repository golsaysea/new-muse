/* 独立 Dreamina（Seedance 2.6 Flash / Seedance 2.0 Fast）提交与安全门禁模块。 */
(() => {
  'use strict';
  const root = typeof globalThis !== 'undefined' ? globalThis : window;
  root.BAMAiModules = root.BAMAiModules || {};

  const DEFAULT_MODEL = 'seedance_26_flash';
  const FALLBACK_MODELS = {
    seedance_26_flash: {
      id: 'seedance_26_flash',
      name: 'Dreamina Seedance 2.6 Flash',
      shortName: 'Seedance 2.6 Flash',
      resolutions: ['720p', '1080p'],
      defaultResolution: '720p',
      minDuration: 4,
      maxDuration: 30,
      defaultDuration: 5,
      maxImages: 10,
      maxAudios: 5,
      maxVideos: 5,
      maxTotalReferences: 50,
      maxPromptLength: 15000
    },
    seedance_20_fast: {
      id: 'seedance_20_fast',
      name: 'Dreamina Seedance 2.0 Fast',
      shortName: 'Seedance 2.0 Fast',
      resolutions: ['480p', '720p', '1080p', '2k', '4k'],
      defaultResolution: '720p',
      minDuration: 4,
      maxDuration: 15,
      defaultDuration: 5,
      maxImages: 9,
      maxAudios: 1,
      maxVideos: 3,
      maxTotalReferences: 10,
      maxPromptLength: 5000
    }
  };
  const MAX_IMAGE_BYTES = 30 * 1048576;
  const MAX_AUDIO_BYTES = 15 * 1048576;
  const MAX_VIDEO_BYTES = 50 * 1048576;
  const DEFAULT_DURATION = 5;
  const MIN_COPIES = 1;
  const MAX_COPIES = 5;
  const DEFAULT_COPIES = 1;
  const VALID_ASPECTS = ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9'];
  const MODEL_ALIASES_26 = new Set([
    'seedance_26_flash',
    'seedance26flash',
    'seedance_2_6_flash',
    'seedance_2.6_flash',
    'seedance2.6flash',
    '2_6_flash',
    '2.6_flash',
    '26flash',
    '2.6flash',
    'dreamina_seedance_26_flash',
    'dreamina_seedance_2_6_flash',
    'dreamina_seedance_2.6_flash',
    'dreamina_seedance_46_flash'
  ]);
  const MODEL_ALIASES_20 = new Set([
    'seedance_20_fast',
    'seedance20fast',
    'seedance_2_0_fast',
    'seedance_2.0_fast',
    'seedance2.0fast',
    '2_0_fast',
    '2.0_fast',
    '20fast',
    '2.0fast',
    'dreamina_seedance_20_fast',
    'dreamina_seedance_2_0_fast',
    'dreamina_seedance_2.0_fast',
    'dreamina_seedance_40'
  ]);

  function createDreaminaSubmitter(ctx) {
    const {
      DB,
      dmTasks,
      gdrive,
      museBridge,
      taskDispatch,
      fetchMediaBlob,
      probeAudioDuration,
      synthesizeGeminiTts,
      resolveDeliveryMode,
      assertSafeDriveFolder,
      assertSafeRemoteBatchBody,
      markRemoteTaskId,
      pushRemoteLog,
      log,
      sniffMedia,
      parseWavDurationFromBytes
    } = ctx;

    const normalizeModel = raw => {
      if (root.BAMDreaminaMeta && typeof root.BAMDreaminaMeta.normalizeModel === 'function') {
        return root.BAMDreaminaMeta.normalizeModel(raw);
      }
      const s = String(raw ?? '').trim();
      if (!s) return DEFAULT_MODEL;
      const k = s.toLowerCase().replace(/[\s-]+/g, '_');
      if (MODEL_ALIASES_26.has(k)) return 'seedance_26_flash';
      if (MODEL_ALIASES_20.has(k)) return 'seedance_20_fast';
      throw Error('当前 Dreamina 仅开放 Seedance 2.6 Flash (seedance_26_flash) 与 Seedance 2.0 Fast (seedance_20_fast) 模型');
    };

    const getModelSpec = modelId => {
      if (root.BAMDreaminaMeta && typeof root.BAMDreaminaMeta.getModelSpec === 'function') {
        return root.BAMDreaminaMeta.getModelSpec(modelId);
      }
      return FALLBACK_MODELS[modelId] || FALLBACK_MODELS[DEFAULT_MODEL];
    };

    const normalizeAspect = (raw, fallback = '9:16') => {
      const s = String(raw ?? '').trim().replace(/：/g, ':');
      if (!s) return fallback;
      if (root.BAMDreaminaMeta && typeof root.BAMDreaminaMeta.normalizeAspect === 'function') {
        return root.BAMDreaminaMeta.normalizeAspect(s);
      }
      const low = s.toLowerCase();
      if (s === '竖版' || s === '竖屏' || low === 'portrait') return '9:16';
      if (s === '横版' || s === '横屏' || low === 'landscape') return '16:9';
      if (s === '方形' || low === 'square') return '1:1';
      if (VALID_ASPECTS.includes(s)) return s;
      throw Error(`不支持的 Dreamina 画面比例：${s}（可选：9:16 / 16:9 / 1:1 / 4:3 / 3:4 / 21:9）`);
    };

    const normalizeResolutionStrict = (raw, unlimited = false, modelId = DEFAULT_MODEL) => {
      const spec = getModelSpec(modelId);
      const allowed = Array.isArray(spec.resolutions) && spec.resolutions.length ? spec.resolutions : ['720p', '1080p'];
      const s = String(raw ?? '').trim().toLowerCase();
      if (!s) return spec.defaultResolution || '720p';
      let norm = s;
      if (norm === '480') norm = '480p';
      else if (norm === '720') norm = '720p';
      else if (norm === '1080') norm = '1080p';
      if (!allowed.includes(norm)) {
        throw Error(`不支持的 ${spec.name} 分辨率：${raw}（可选：${allowed.join(' / ')}）`);
      }
      if (unlimited && norm !== '720p') {
        throw Error('Dreamina Unlimited 无限生成模式仅支持 720p 分辨率；如需其他分辨率请传 unlimited: false');
      }
      return norm;
    };

    const parseDurationStrict = (raw, modelId = DEFAULT_MODEL) => {
      if (raw === undefined || raw === null || raw === '') return null;
      const spec = getModelSpec(modelId);
      const minDur = Number(spec.minDuration || 4);
      const maxDur = Number(spec.maxDuration || 15);
      const s = String(raw).trim();
      if (!s) return null;
      const m = /^(\d+(?:\.\d+)?)\s*(?:秒|s)?$/i.exec(s);
      if (!m) {
        throw Error(`${spec.name} 视频时长格式无效：${raw}（需为 ${minDur}~${maxDur} 之间的整数秒）`);
      }
      const n = Number(m[1]);
      if (!Number.isInteger(n) || n < minDur || n > maxDur) {
        throw Error(`${spec.name} 视频时长必须在 ${minDur}~${maxDur} 秒之间（整数）`);
      }
      return n;
    };

    const parseCopiesStrict = (raw, fallback = DEFAULT_COPIES) => {
      if (raw === undefined || raw === null || raw === '') return fallback;
      const n = Number(raw);
      if (!Number.isInteger(n) || n < MIN_COPIES || n > MAX_COPIES) {
        throw Error(`Dreamina 生成条数 (copies) 必须为 ${MIN_COPIES}~${MAX_COPIES} 之间的整数`);
      }
      return n;
    };

    function collectReferenceImages(node) {
      if (Array.isArray(node.images)) return node.images.filter(Boolean);
      const list = [];
      for (const k of ['image', 'image1', 'image2', 'image3', 'image4', 'image5', 'image6', 'image7', 'image8', 'image9', 'image10']) {
        if (node[k]) list.push(node[k]);
      }
      return list;
    }

    function collectReferenceVideos(node) {
      if (Array.isArray(node.videos)) return node.videos.filter(Boolean);
      const list = [];
      for (const k of ['video', 'video1', 'video2', 'video3', 'video4', 'video5']) {
        if (node[k]) list.push(node[k]);
      }
      return list;
    }

    function collectAudioSpec(it, body) {
      const hasAudiosKey = it.audios !== undefined || body.audios !== undefined;
      const itAudios = Array.isArray(it.audios) ? it.audios.filter(Boolean) : [];
      const bodyAudios = Array.isArray(body.audios) ? body.audios.filter(Boolean) : [];
      if (hasAudiosKey && (itAudios.length > 1 || bodyAudios.length > 1)) {
        throw Error('Dreamina Seedance 2.0 Fast 最多支持 1 个参考音频');
      }
      if (Array.isArray(it.audio) || Array.isArray(body.audio)) {
        const arr = (Array.isArray(it.audio) ? it.audio : body.audio).filter(Boolean);
        if (arr.length > 1) throw Error('Dreamina Seedance 2.0 Fast 最多支持 1 个参考音频');
      }
      const audioRef = (Array.isArray(it.audio) ? it.audio[0] : it.audio)
        || itAudios[0]
        || (Array.isArray(body.audio) ? body.audio[0] : body.audio)
        || bodyAudios[0]
        || '';
      const ttsSpec = (it.tts && it.tts.text)
        ? it.tts
        : ((body.tts && body.tts.text) ? body.tts : null);
      if (audioRef && ttsSpec) {
        throw Error('Dreamina Seedance 2.0 Fast 最多支持 1 个参考音频（audio 与 tts 请二选一）');
      }
      return { audioRef: audioRef || null, ttsSpec };
    }

    async function probeAudioDurationSafe(blob, sniffedMime) {
      let dur = 0;
      const mimeLow = String(sniffedMime || blob?.type || '').toLowerCase();
      if (blob) {
        try {
          if (mimeLow === 'audio/wav' || /wav/.test(mimeLow)) {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            if (typeof parseWavDurationFromBytes === 'function') dur = parseWavDurationFromBytes(bytes);
            if (!(dur > 0) && root.BAMDreaminaTasks?.parseWavDuration) dur = root.BAMDreaminaTasks.parseWavDuration(bytes);
          } else if ((mimeLow === 'audio/mpeg' || /mp3/.test(mimeLow)) && root.BAMDreaminaTasks?.parseMp3Duration) {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            dur = root.BAMDreaminaTasks.parseMp3Duration(bytes);
          }
        } catch (_) {}
      }
      if (!(dur > 0) && typeof probeAudioDuration === 'function') {
        dur = await probeAudioDuration(blob);
      }
      return Number(dur) || 0;
    }

    async function submitDreaminaBatch(body = {}, isRemote = false) {
      if (root.BAM_FEATURES?.dreamina === false) {
        throw Error('Dreamina 已下架');
      }
      const remoteFlag = Boolean(isRemote || (body && body.remote));
      if (remoteFlag && typeof assertSafeRemoteBatchBody === 'function') {
        assertSafeRemoteBatchBody(body);
      }
      if (body.driveFolder && typeof assertSafeDriveFolder === 'function') {
        assertSafeDriveFolder(body.driveFolder, 'driveFolder');
      }

      const topModel = normalizeModel(body.model ?? body.module ?? body.settings?.model ?? '');
      const topSpec = getModelSpec(topModel);
      const defaultUnlimited = false;
      const defaultAspect = normalizeAspect(body.aspect ?? body.settings?.aspect ?? '', '9:16');
      const topRawRes = body.resolution ?? body.settings?.resolution;
      const defaultRes = normalizeResolutionStrict(topRawRes, defaultUnlimited, topModel);
      const defaultExplicitDur = parseDurationStrict(body.duration ?? body.durationSec ?? body.settings?.duration ?? body.settings?.durationSec, topModel);
      const defaultCopies = parseCopiesStrict(body.copies ?? body.settings?.copies, DEFAULT_COPIES);
      const defaultOpt = !!(body.opt ?? body.settings?.opt);
      const batchName = String(body.batchName || body.name || `Dreamina_${new Date().toISOString().slice(11, 19).replace(/:/g, '')}`).trim();

      const rawList = [];
      if (Array.isArray(body.products)) {
        if (!body.products.length) throw Error('请提供至少 1 条 Dreamina Seedance 2.0 Fast 任务');
        body.products.forEach((p, pi) => {
          const pname = String(p?.name || `成品${pi + 1}`).trim();
          const segs = Array.isArray(p?.segments) ? p.segments : [];
          segs.forEach((s, si) => {
            rawList.push({ node: s || {}, productName: pname, segIndex: si + 1 });
          });
        });
      } else if (Array.isArray(body.segments)) {
        if (!body.segments.length) throw Error('请提供至少 1 条 Dreamina Seedance 2.0 Fast 任务');
        body.segments.forEach((s, si) => {
          rawList.push({ node: s || {}, productName: body.productName || batchName, segIndex: si + 1 });
        });
      } else if (Array.isArray(body.items)) {
        if (!body.items.length) throw Error('请提供至少 1 条 Dreamina Seedance 2.0 Fast 任务');
        body.items.forEach((s, si) => {
          rawList.push({ node: s || {}, productName: body.productName || batchName, segIndex: si + 1 });
        });
      } else if (
        body.prompt !== undefined || body.image || body.images || body.audio || body.tts || body.video || body.videos
      ) {
        rawList.push({ node: body, productName: body.productName || batchName, segIndex: 1 });
      }

      if (!rawList.length) {
        throw Error('请提供至少 1 条 Dreamina Seedance 2.0 Fast 任务（prompt / segments / items / products）');
      }

      // 投前全量参数预校验（零写入提前拦截越界参数）
      const prepared = rawList.map(({ node, productName, segIndex }, idx) => {
        const segModel = normalizeModel(node.model ?? node.module ?? topModel);
        const segSpec = getModelSpec(segModel);
        const prompt = String(node.prompt ?? body.prompt ?? '').trim();
        if (!prompt) {
          throw Error(`第 ${idx + 1} 条 Dreamina 任务缺少提示词 (prompt)`);
        }
        const maxPromptLen = Number(segSpec.maxPromptLength || 5000);
        if (prompt.length > maxPromptLen) {
          throw Error(`第 ${idx + 1} 条 Dreamina 提示词超过 ${maxPromptLen} 字符上限`);
        }
        const segUnlimited = false;
        const segRes = node.resolution !== undefined
          ? normalizeResolutionStrict(node.resolution, segUnlimited, segModel)
          : (segUnlimited ? '720p' : normalizeResolutionStrict(defaultRes, segUnlimited, segModel));
        const segAspect = node.aspect !== undefined ? normalizeAspect(node.aspect, defaultAspect) : defaultAspect;
        const segRawDur = node.duration !== undefined ? node.duration : node.durationSec;
        const segExplicitDur = segRawDur !== undefined
          ? parseDurationStrict(segRawDur, segModel)
          : (defaultExplicitDur != null ? parseDurationStrict(defaultExplicitDur, segModel) : null);
        const segCopies = node.copies !== undefined
          ? parseCopiesStrict(node.copies, defaultCopies)
          : defaultCopies;
        const segOpt = node.opt !== undefined ? !!node.opt : defaultOpt;

        const maxImgs = Number(segSpec.maxImages || 9);
        const maxVids = Number(segSpec.maxVideos || 3);
        const maxTotalRefs = Number(segSpec.maxTotalReferences || 10);
        const imgRefs = collectReferenceImages(node);
        if (imgRefs.length > maxImgs) {
          throw Error(`Dreamina Omni reference 最多支持 ${maxImgs} 张参考图片`);
        }
        const vidRefs = collectReferenceVideos(node);
        if (vidRefs.length > maxVids) {
          throw Error(`Dreamina Omni reference 最多支持 ${maxVids} 个参考视频`);
        }
        const { audioRef, ttsSpec } = collectAudioSpec(node, body);
        const totalRefs = imgRefs.length + vidRefs.length + (audioRef || ttsSpec ? 1 : 0);
        if (totalRefs > maxTotalRefs) {
          throw Error(`Dreamina Omni reference 单条任务参考素材总数不能超过 ${maxTotalRefs} 个（图片 + 音频 + 视频）`);
        }

        return {
          node, productName, segIndex, idx,
          model: segModel, spec: segSpec, prompt,
          unlimited: segUnlimited, resolution: segRes, aspect: segAspect,
          explicitDur: segExplicitDur, copies: segCopies, opt: segOpt,
          imgRefs, vidRefs, audioRef, ttsSpec
        };
      });

      const tempIds = [];
      const cleanupTempIds = async () => {
        if (tempIds.length && DB?.deleteImage) {
          await Promise.all(tempIds.splice(0).map(id => DB.deleteImage(id).catch(() => {})));
        }
      };

      try {
        const items = [];
        for (const p of prepared) {
          const loadedImages = [];
          for (const ref of p.imgRefs) {
            const im = await fetchMediaBlob(ref, 'image', { remote: remoteFlag });
            tempIds.push(im.id);
            if (im.size > MAX_IMAGE_BYTES) {
              throw Error('Dreamina 单张参考图片不能超过 30 MB');
            }
            loadedImages.push(im);
          }

          const loadedVideos = [];
          for (const ref of p.vidRefs) {
            const vd = await fetchMediaBlob(ref, 'video', { remote: remoteFlag });
            tempIds.push(vd.id);
            if (vd.size > MAX_VIDEO_BYTES) {
              throw Error('Dreamina 单个参考视频不能超过 50 MB');
            }
            loadedVideos.push(vd);
          }

          let audioAsset = null;
          let audioDur = 0;
          if (p.ttsSpec) {
            const ttsOut = await synthesizeGeminiTts(p.ttsSpec);
            if (!ttsOut?.blob || !ttsOut.blob.size) {
              throw Error('Gemini TTS 配音生成失败');
            }
            if (ttsOut.blob.size > MAX_AUDIO_BYTES) {
              throw Error('Dreamina 参考音频不能超过 15 MB');
            }
            audioDur = Number(ttsOut.duration) || await probeAudioDurationSafe(ttsOut.blob, ttsOut.mime || 'audio/wav');
            const aid = `ai_tts_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
            const mime = ttsOut.mime || 'audio/wav';
            await DB.putImage({ id: aid, name: 'tts_audio.wav', type: mime, blob: ttsOut.blob, createdAt: Date.now() });
            tempIds.push(aid);
            audioAsset = { id: aid, name: 'tts_audio.wav', type: mime, size: ttsOut.blob.size };
          } else if (p.audioRef) {
            const au = await fetchMediaBlob(p.audioRef, 'audio', { remote: remoteFlag });
            tempIds.push(au.id);
            if (au.size > MAX_AUDIO_BYTES) {
              throw Error('Dreamina 参考音频不能超过 15 MB');
            }
            let info = null;
            if (au.blob && typeof au.blob.slice === 'function') {
              const headBuf = new Uint8Array(await au.blob.slice(0, 64).arrayBuffer());
              info = typeof sniffMedia === 'function' ? sniffMedia(headBuf) : null;
            }
            const mimeLow = String(info?.mime || au.type || au.blob?.type || '').toLowerCase();
            const isMp3OrWav = info
              ? (info.kind === 'audio' && (info.mime === 'audio/mpeg' || info.mime === 'audio/wav'))
              : /^(audio\/mpeg|audio\/mp3|audio\/wav|audio\/x-wav)$/.test(mimeLow);
            if (!isMp3OrWav) {
              throw Error('Dreamina 参考音频仅支持 MP3 或 WAV 格式');
            }
            audioDur = await probeAudioDurationSafe(au.blob, info?.mime || mimeLow);
            audioAsset = { id: au.id, name: au.name, type: info?.mime || au.type, size: au.size };
          }

          const segMinDur = Number(p.spec?.minDuration || 4);
          const segMaxDur = Number(p.spec?.maxDuration || 15);
          const resolvedDur = p.explicitDur != null
            ? p.explicitDur
            : (audioDur > 0 ? Math.max(segMinDur, Math.min(segMaxDur, Math.ceil(audioDur))) : DEFAULT_DURATION);

          items.push({
            name: String(p.node.name || p.productName || `${batchName}_${p.idx + 1}`).trim(),
            productName: p.productName,
            segIndex: p.segIndex,
            prompt: p.prompt,
            model: p.model,
            unlimited: p.unlimited,
            resolution: p.resolution,
            aspect: p.aspect,
            duration: resolvedDur,
            copies: p.copies,
            opt: p.opt,
            imageIds: loadedImages.map(x => x.id),
            images: loadedImages.map(x => ({ id: x.id, name: x.name })),
            ...(loadedVideos.length ? {
              videoIds: loadedVideos.map(x => x.id),
              videos: loadedVideos.map(x => ({ id: x.id, name: x.name, type: x.type }))
            } : {}),
            ...(audioAsset ? {
              audioId: audioAsset.id,
              audioImageId: audioAsset.id,
              audioName: audioAsset.name,
              audioDuration: audioDur || resolvedDur || 0,
              audio: { id: audioAsset.id, name: audioAsset.name, type: audioAsset.type, duration: audioDur || 0 }
            } : {})
          });
        }

        const defaultRemoteDelivery = museBridge?.getDefaultDeliveryMode?.() || 'cloud';
        const deliveryMode = (typeof resolveDeliveryMode === 'function' ? resolveDeliveryMode(body) : '') || (remoteFlag ? defaultRemoteDelivery : (defaultRemoteDelivery === 'both' ? 'both' : ''));
        const effectiveModel = prepared[0]?.model || topModel;
        const effectiveModelName = (prepared[0]?.spec || topSpec)?.name || effectiveModel;
        const dispatchPayload = {
          op: 'add',
          platform: 'dreamina',
          model: effectiveModel,
          batchName,
          deliveryMode: deliveryMode || undefined,
          uploadToDrive: body.uploadToDrive !== undefined ? !!body.uploadToDrive : undefined,
          autoSendToReview: !!body.autoSendToReview,
          driveFolder: body.driveFolder || '',
          remote: remoteFlag,
          remoteOwned: remoteFlag,
          ...(body.originAccountId ? { originAccountId: String(body.originAccountId) } : {}),
          settings: {
            model: effectiveModel,
            unlimited: defaultUnlimited,
            resolution: defaultRes,
            aspect: defaultAspect,
            duration: defaultExplicitDur ?? DEFAULT_DURATION,
            copies: defaultCopies,
            opt: defaultOpt
          },
          items
        };

        const dispatchFn = (dmTasks && typeof dmTasks.dispatch === 'function')
          ? dmTasks.dispatch
          : taskDispatch;
        if (typeof dispatchFn !== 'function') {
          throw Error('Dreamina 任务调度模块未初始化');
        }
        if (body.concurrency !== undefined && body.concurrency !== null && body.concurrency !== '') {
          const reqConc = Math.max(1, Math.min(5, Math.round(Number(body.concurrency) || 1)));
          const stView = await dispatchFn({ op: 'state' }).catch(() => null);
          const allIds = Array.isArray(stView?.accounts) ? stView.accounts.map(a => a.id).filter(Boolean) : [];
          if (allIds.length) {
            await dispatchFn({ op: 'setConcurrency', ids: allIds, concurrency: reqConc }).catch(() => {});
          }
        }
        const res = await dispatchFn(dispatchPayload);
        if (res && res.ok === false) {
          throw Error(res.error || 'Dreamina Seedance 2.0 Fast 任务提交失败');
        }

        const taskIds = Array.isArray(res?.taskIds)
          ? res.taskIds
          : (Array.isArray(res?.ids) ? res.ids : []);
        const addedCount = taskIds.length || Number(res?.count || res?.added || 0) || items.reduce((s, it) => s + (it.copies || 1), 0);
        if (taskIds.length > 0 || addedCount > 0) {
          tempIds.length = 0;
        } else {
          await cleanupTempIds();
        }
        if (remoteFlag && typeof markRemoteTaskId === 'function') {
          for (const id of taskIds) markRemoteTaskId(id);
        }

        const batchId = res?.batchId || null;
        if (gdrive && batchId && (body.uploadToDrive !== undefined || body.driveFolder || deliveryMode)) {
          await gdrive.setBatchPolicy(batchId, {
            uploadToDrive: body.uploadToDrive !== undefined ? !!body.uploadToDrive : (deliveryMode === 'cloud' || deliveryMode === 'both'),
            driveFolder: body.driveFolder || '',
            deliveryMode
          });
        }

        if (typeof log === 'function') {
          log('info', `已接收 AI 提交的 ${effectiveModelName} 批次「${batchName}」共 ${addedCount} 条任务${deliveryMode === 'cloud' ? '（云端直达模式）' : ''}`);
        }
        if (remoteFlag && typeof pushRemoteLog === 'function') {
          pushRemoteLog('info', `已提交 ${effectiveModelName} 远程批次（${addedCount} 条）`, { batchId, taskIds });
        }
        return {
          ok: true,
          platform: 'dreamina',
          model: effectiveModel,
          batchId,
          batchName,
          count: addedCount,
          added: addedCount,
          taskIds,
          deliveryMode: deliveryMode || 'local'
        };
      } catch (err) {
        await cleanupTempIds();
        throw err;
      }
    }

    return { submitDreaminaBatch };
  }

  root.BAMAiModules.createDreaminaSubmitter = createDreaminaSubmitter;
})();
