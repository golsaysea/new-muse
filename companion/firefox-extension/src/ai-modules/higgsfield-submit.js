/* 独立 Higgsfield（Happy Wan）提交与安全门禁模块。 */
(() => {
  'use strict';
  const root = typeof globalThis !== 'undefined' ? globalThis : window;
  root.BAMAiModules = root.BAMAiModules || {};

  const MAX_IMAGES = 10;
  const MAX_IMAGE_BYTES = 30 * 1048576;
  const MAX_AUDIO_BYTES = 15 * 1048576;
  const MIN_DURATION = 2;
  const MAX_DURATION = 45;
  const DEFAULT_DURATION = 10;
  const DURATION_TOLERANCE = 0.01;
  const MAX_PROMPT_LENGTH = 20000;
  const VALID_ASPECTS = ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9', 'auto'];

  function createHiggsfieldSubmitter(ctx) {
    const {
      DB,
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
      if (root.BAMHiggsfieldMeta && typeof root.BAMHiggsfieldMeta.normalizeModel === 'function') {
        return root.BAMHiggsfieldMeta.normalizeModel(raw);
      }
      const s = String(raw ?? '').trim();
      if (!s) return 'happy_wan';
      const k = s.toLowerCase().replace(/[\s-]+/g, '_');
      if (k === 'happy_wan' || k === 'happywan') return 'happy_wan';
      throw Error('当前 Higgsfield 仅开放 Happy Wan (happy_wan) 模型');
    };

    const normalizeMode = raw => {
      const s = String(raw ?? '').trim().toLowerCase();
      if (!s || s === 'references' || s === 'reference' || s === 'generate' || s === '全能参考') return 'references';
      if (s === 'keyframes' || s === 'keyframe' || s === 'first_last' || s === 'firstlast' || s === '首尾帧') return 'keyframes';
      throw Error(`不支持的 Higgsfield 生成模式：${raw}（可选：references / keyframes）`);
    };

    const normalizeResolution = raw => {
      const s = String(raw ?? '').trim().toLowerCase();
      if (!s || s === '720p' || s === '720') return '720p';
      if (s === '480p' || s === '480') return '480p';
      throw Error('Higgsfield 免费额度仅支持 720p 与 480p 分辨率');
    };

    const normalizeAspect = (raw, fallback = '9:16') => {
      const s = String(raw ?? '').trim();
      if (!s) return fallback;
      const low = s.toLowerCase();
      if (s === '竖版' || s === '竖屏' || low === 'portrait') return '9:16';
      if (s === '横版' || s === '横屏' || low === 'landscape') return '16:9';
      if (s === '自动' || s === '自動' || low === 'auto') return 'auto';
      if (VALID_ASPECTS.includes(s)) return s;
      throw Error(`不支持的 Higgsfield 画面比例：${s}（可选：9:16 / 16:9 / 1:1 / 4:3 / 3:4 / 21:9 / auto）`);
    };

    const parseDurationStrict = raw => {
      if (raw === undefined || raw === null || raw === '') return null;
      const s = String(raw).trim();
      if (!s) return null;
      const m = /^(\d+(?:\.\d+)?)\s*(?:秒|s)?$/i.exec(s);
      if (!m) {
        throw Error(`Higgsfield Happy Wan 视频时长格式无效：${raw}（需为 2~45 之间的整数秒）`);
      }
      const n = Number(m[1]);
      if (!Number.isInteger(n) || n < MIN_DURATION || n > MAX_DURATION) {
        throw Error(`Higgsfield Happy Wan 视频时长必须在 ${MIN_DURATION}~${MAX_DURATION} 秒之间（整数）`);
      }
      return n;
    };

    function collectReferencesImages(node) {
      if (Array.isArray(node.images)) return node.images.filter(Boolean);
      const list = [];
      for (const k of ['image', 'image1', 'image2', 'image3', 'image4', 'image5', 'image6', 'image7', 'image8', 'image9', 'image10']) {
        if (node[k]) list.push(node[k]);
      }
      return list;
    }

    function collectAudioSpec(it, body) {
      const hasAudiosKey = it.audios !== undefined || body.audios !== undefined;
      const itAudios = Array.isArray(it.audios) ? it.audios.filter(Boolean) : [];
      const bodyAudios = Array.isArray(body.audios) ? body.audios.filter(Boolean) : [];
      if (hasAudiosKey && (itAudios.length > 1 || bodyAudios.length > 1)) {
        throw Error('Higgsfield Happy Wan 最多支持 1 个参考音频');
      }
      if (Array.isArray(it.audio) || Array.isArray(body.audio)) {
        const arr = (Array.isArray(it.audio) ? it.audio : body.audio).filter(Boolean);
        if (arr.length > 1) throw Error('Higgsfield Happy Wan 最多支持 1 个参考音频');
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
        throw Error('Higgsfield Happy Wan 最多支持 1 个参考音频（audio 与 tts 请二选一）');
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
            if (!(dur > 0) && root.BAMHiggsfieldTasks?.parseWavDuration) dur = root.BAMHiggsfieldTasks.parseWavDuration(bytes);
          } else if ((mimeLow === 'audio/mpeg' || /mp3/.test(mimeLow)) && root.BAMHiggsfieldTasks?.parseMp3Duration) {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            dur = root.BAMHiggsfieldTasks.parseMp3Duration(bytes);
          }
        } catch (_) {}
      }
      if (!(dur > 0) && typeof probeAudioDuration === 'function') {
        dur = await probeAudioDuration(blob);
      }
      return Number(dur) || 0;
    }

    async function submitHiggsfieldBatch(body = {}, isRemote = false) {
      if (root.BAM_FEATURES?.higgsfield === false) {
        throw Error('Higgsfield 已下架');
      }
      const remoteFlag = Boolean(isRemote || (body && body.remote));
      if (remoteFlag) assertSafeRemoteBatchBody(body);
      if (body.driveFolder) assertSafeDriveFolder(body.driveFolder, 'driveFolder');

      const topModel = normalizeModel(body.model ?? body.module ?? body.settings?.model ?? '');
      const defaultMode = normalizeMode(body.mode ?? body.settings?.mode ?? '');
      const defaultRes = normalizeResolution(body.resolution ?? body.settings?.resolution ?? '');
      const hasTopAspect = Boolean(String(body.aspect ?? body.settings?.aspect ?? '').trim());
      const defaultAspect = normalizeAspect(
        body.aspect ?? body.settings?.aspect ?? '',
        defaultMode === 'keyframes' ? 'auto' : '9:16'
      );
      const defaultExplicitDur = parseDurationStrict(body.duration ?? body.settings?.duration);
      const defaultGenAudio = (body.generateAudio ?? body.settings?.generateAudio) !== false;
      const defaultOpt = (body.opt ?? body.settings?.opt) !== false;
      const batchName = String(body.batchName || body.name || `Higgsfield_${new Date().toISOString().slice(11, 19).replace(/:/g, '')}`).trim();

      const rawList = [];
      if (Array.isArray(body.products)) {
        if (!body.products.length) throw Error('请提供至少 1 条 Higgsfield Happy Wan 任务');
        body.products.forEach((p, pi) => {
          const pname = String(p?.name || `成品${pi + 1}`).trim();
          const segs = Array.isArray(p?.segments) ? p.segments : [];
          segs.forEach((s, si) => {
            rawList.push({ node: s || {}, productName: pname, segIndex: si + 1 });
          });
        });
      } else if (Array.isArray(body.segments)) {
        if (!body.segments.length) throw Error('请提供至少 1 条 Higgsfield Happy Wan 任务');
        body.segments.forEach((s, si) => {
          rawList.push({ node: s || {}, productName: body.productName || batchName, segIndex: si + 1 });
        });
      } else if (Array.isArray(body.items)) {
        if (!body.items.length) throw Error('请提供至少 1 条 Higgsfield Happy Wan 任务');
        body.items.forEach((s, si) => {
          rawList.push({ node: s || {}, productName: body.productName || batchName, segIndex: si + 1 });
        });
      } else if (
        body.prompt !== undefined || body.image || body.images || body.startImage || body.endImage || body.firstImage || body.lastImage || body.audio || body.tts
      ) {
        rawList.push({ node: body, productName: body.productName || batchName, segIndex: 1 });
      }

      if (!rawList.length) {
        throw Error('请提供至少 1 条 Higgsfield Happy Wan 任务（prompt / segments / products）');
      }

      // 投前全量参数预校验（零写入提前拦截越界参数）
      const prepared = rawList.map(({ node, productName, segIndex }, idx) => {
        const segModel = normalizeModel(node.model ?? node.module ?? topModel);
        const segMode = node.mode !== undefined ? normalizeMode(node.mode) : defaultMode;
        const prompt = String(node.prompt ?? body.prompt ?? '').trim();
        if (!prompt) {
          throw Error(`第 ${idx + 1} 条 Higgsfield Happy Wan 任务缺少提示词 (prompt)`);
        }
        if (prompt.length > MAX_PROMPT_LENGTH) {
          throw Error(`第 ${idx + 1} 条 Higgsfield Happy Wan 提示词超过 ${MAX_PROMPT_LENGTH} 字符上限`);
        }
        const segRes = node.resolution !== undefined ? normalizeResolution(node.resolution) : defaultRes;
        const segAspect = node.aspect !== undefined
          ? normalizeAspect(node.aspect, segMode === 'keyframes' ? 'auto' : '9:16')
          : (segMode === 'keyframes' && !hasTopAspect ? 'auto' : defaultAspect);
        const segExplicitDur = node.duration !== undefined
          ? parseDurationStrict(node.duration)
          : defaultExplicitDur;
        const segGenAudio = node.generateAudio !== undefined ? node.generateAudio !== false : defaultGenAudio;
        const segOpt = node.opt !== undefined ? node.opt !== false : defaultOpt;

        const { audioRef, ttsSpec } = collectAudioSpec(node, body);
        if (segMode === 'keyframes') {
          if (audioRef || ttsSpec) {
            throw Error('Higgsfield 首尾帧模式 (keyframes) 不支持参考音频，请改用全能参考模式 (references)');
          }
          if (Array.isArray(node.images) && node.images.length > 2) {
            throw Error('Higgsfield 首尾帧模式最多支持 2 张图片（首帧与尾帧）');
          }
          const startRef = node.startImage || node.firstImage || node.image || (Array.isArray(node.images) ? node.images[0] : null) || null;
          const endRef = node.endImage || node.lastImage || node.stopImage || (Array.isArray(node.images) ? node.images[1] : null) || null;
          if (!startRef && !endRef) {
            throw Error('Higgsfield 首尾帧模式至少需要提供 1 张首帧或尾帧图片');
          }
          return {
            node, productName, segIndex, idx,
            model: segModel, mode: segMode, prompt,
            resolution: segRes, aspect: segAspect,
            explicitDur: segExplicitDur, generateAudio: segGenAudio, opt: segOpt,
            startRef, endRef, imgRefs: [], audioRef: null, ttsSpec: null
          };
        }

        const imgRefs = collectReferencesImages(node);
        if (imgRefs.length > MAX_IMAGES) {
          throw Error(`Higgsfield Happy Wan 最多支持 ${MAX_IMAGES} 张参考图片`);
        }
        return {
          node, productName, segIndex, idx,
          model: segModel, mode: segMode, prompt,
          resolution: segRes, aspect: segAspect,
          explicitDur: segExplicitDur, generateAudio: segGenAudio, opt: segOpt,
          startRef: null, endRef: null, imgRefs, audioRef, ttsSpec
        };
      });

      const tempIds = [];
      const cleanupTempIds = async () => {
        if (tempIds.length && DB.deleteImage) {
          await Promise.all(tempIds.splice(0).map(id => DB.deleteImage(id).catch(() => {})));
        }
      };

      try {
        const items = [];
        for (const p of prepared) {
          const loadedImages = [];
          let startAsset = null;
          let endAsset = null;
          if (p.mode === 'keyframes') {
            if (p.startRef) {
              const im = await fetchMediaBlob(p.startRef, 'image', { remote: remoteFlag });
              tempIds.push(im.id);
              if (im.size > MAX_IMAGE_BYTES) {
                throw Error('Higgsfield Happy Wan 单张参考图片不能超过 30 MB');
              }
              startAsset = im;
              loadedImages.push(im);
            }
            if (p.endRef) {
              const im = await fetchMediaBlob(p.endRef, 'image', { remote: remoteFlag });
              tempIds.push(im.id);
              if (im.size > MAX_IMAGE_BYTES) {
                throw Error('Higgsfield Happy Wan 单张参考图片不能超过 30 MB');
              }
              endAsset = im;
              loadedImages.push(im);
            }
          } else {
            for (const ref of p.imgRefs) {
              const im = await fetchMediaBlob(ref, 'image', { remote: remoteFlag });
              tempIds.push(im.id);
              if (im.size > MAX_IMAGE_BYTES) {
                throw Error('Higgsfield Happy Wan 单张参考图片不能超过 30 MB');
              }
              loadedImages.push(im);
            }
          }

          let audioAsset = null;
          let audioDur = 0;
          if (p.ttsSpec) {
            const ttsOut = await synthesizeGeminiTts(p.ttsSpec);
            if (!ttsOut?.blob || !ttsOut.blob.size) {
              throw Error('Gemini TTS 配音生成失败');
            }
            if (ttsOut.blob.size > MAX_AUDIO_BYTES) {
              throw Error('Higgsfield Happy Wan 参考音频不能超过 15 MB');
            }
            audioDur = Number(ttsOut.duration) || await probeAudioDurationSafe(ttsOut.blob, ttsOut.mime || 'audio/wav');
            if (audioDur > 0 && (audioDur < MIN_DURATION - DURATION_TOLERANCE || audioDur > MAX_DURATION + DURATION_TOLERANCE)) {
              throw Error('Higgsfield Happy Wan 参考音频时长必须在 2~45 秒之间');
            }
            const aid = `ai_tts_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
            const mime = ttsOut.mime || 'audio/wav';
            await DB.putImage({ id: aid, name: 'tts_audio.wav', type: mime, blob: ttsOut.blob, createdAt: Date.now() });
            tempIds.push(aid);
            audioAsset = { id: aid, name: 'tts_audio.wav', type: mime, size: ttsOut.blob.size };
          } else if (p.audioRef) {
            const au = await fetchMediaBlob(p.audioRef, 'audio', { remote: remoteFlag });
            tempIds.push(au.id);
            if (au.size > MAX_AUDIO_BYTES) {
              throw Error('Higgsfield Happy Wan 参考音频不能超过 15 MB');
            }
            const headBuf = new Uint8Array(await au.blob.slice(0, 64).arrayBuffer());
            const info = typeof sniffMedia === 'function' ? sniffMedia(headBuf) : null;
            const mimeLow = String(info?.mime || au.type || au.blob?.type || '').toLowerCase();
            const isMp3OrWav = info
              ? (info.kind === 'audio' && (info.mime === 'audio/mpeg' || info.mime === 'audio/wav'))
              : /^(audio\/mpeg|audio\/mp3|audio\/wav|audio\/x-wav)$/.test(mimeLow);
            if (!isMp3OrWav) {
              throw Error('Higgsfield Happy Wan 参考音频仅支持 MP3 或 WAV 格式');
            }
            audioDur = await probeAudioDurationSafe(au.blob, info?.mime || mimeLow);
            if (audioDur > 0 && (audioDur < MIN_DURATION - DURATION_TOLERANCE || audioDur > MAX_DURATION + DURATION_TOLERANCE)) {
              throw Error('Higgsfield Happy Wan 参考音频时长必须在 2~45 秒之间');
            }
            audioAsset = { id: au.id, name: au.name, type: info?.mime || au.type, size: au.size };
          }

          const resolvedDur = p.explicitDur != null
            ? p.explicitDur
            : (audioDur > 0 ? Math.max(MIN_DURATION, Math.min(MAX_DURATION, Math.ceil(audioDur))) : undefined);

          items.push({
            name: String(p.node.name || p.productName || `${batchName}_${p.idx + 1}`).trim(),
            productName: p.productName,
            segIndex: p.segIndex,
            prompt: p.prompt,
            model: 'happy_wan',
            mode: p.mode,
            resolution: p.resolution,
            aspect: p.aspect,
            ...(resolvedDur !== undefined ? { duration: resolvedDur } : {}),
            generateAudio: p.generateAudio,
            opt: p.opt,
            imageIds: loadedImages.map(x => x.id),
            images: loadedImages.map(x => ({ id: x.id, name: x.name })),
            ...(p.mode === 'keyframes' ? {
              startImageId: startAsset ? startAsset.id : null,
              endImageId: endAsset ? endAsset.id : null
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
        const deliveryMode = resolveDeliveryMode(body) || (remoteFlag ? defaultRemoteDelivery : (defaultRemoteDelivery === 'both' ? 'both' : ''));
        const res = await taskDispatch({
          op: 'add',
          platform: 'higgsfield',
          model: 'happy_wan',
          batchName,
          deliveryMode: deliveryMode || undefined,
          uploadToDrive: body.uploadToDrive !== undefined ? !!body.uploadToDrive : undefined,
          autoSendToReview: !!body.autoSendToReview,
          driveFolder: body.driveFolder || '',
          remoteOwned: remoteFlag,
          ...(body.originAccountId ? { originAccountId: String(body.originAccountId) } : {}),
          settings: {
            model: 'happy_wan',
            mode: defaultMode,
            resolution: defaultRes,
            aspect: defaultAspect,
            ...(defaultExplicitDur != null ? { duration: defaultExplicitDur } : {}),
            generateAudio: defaultGenAudio,
            opt: defaultOpt
          },
          items
        });

        if (res && res.ok === false) {
          throw Error(res.error || 'Higgsfield Happy Wan 任务提交失败');
        }

        const taskIds = Array.isArray(res?.taskIds) ? res.taskIds : [];
        if (taskIds.length > 0 || (res?.added || 0) > 0) {
          tempIds.length = 0;
        } else {
          await cleanupTempIds();
        }
        if (remoteFlag) {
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

        const addedCount = taskIds.length || res?.added || items.length;
        log('info', `已接收 AI 提交的 Higgsfield Happy Wan 批次「${batchName}」共 ${addedCount} 条任务${deliveryMode === 'cloud' ? '（云端直达模式）' : ''}`);
        if (remoteFlag) {
          pushRemoteLog('info', `已提交 Higgsfield Happy Wan 远程批次（${addedCount} 条）`, { batchId, taskIds });
        }
        return {
          ok: true,
          platform: 'higgsfield',
          model: 'happy_wan',
          batchId,
          batchName,
          deliveryMode: deliveryMode || 'local',
          added: addedCount,
          taskIds
        };
      } catch (err) {
        await cleanupTempIds();
        throw err;
      }
    }

    return { submitHiggsfieldBatch };
  }

  root.BAMAiModules.createHiggsfieldSubmitter = createHiggsfieldSubmitter;
})();
