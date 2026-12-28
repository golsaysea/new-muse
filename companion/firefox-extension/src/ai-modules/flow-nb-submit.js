/* 独立 Google Flow 视频与 NanoBanana 生图提交模块。 */
(() => {
  'use strict';
  const root = typeof globalThis !== 'undefined' ? globalThis : window;
  root.BAMAiModules = root.BAMAiModules || {};

  function createFlowNbSubmitter(ctx) {
    const { DB, flowTasks, nbTasks, gptTasks, gdrive, museBridge, taskDispatch, fetchMediaBlob, normDurationLabel, resolveDeliveryMode, assertSafeDriveFolder, assertSafeRemoteBatchBody, markRemoteTaskId, pushRemoteLog, log } = ctx;

    // A queue diff can include unrelated concurrent submissions. Older dispatchers
    // without exact receipts may only resolve a batch explicitly returned by add.
    async function submittedIds(res, readTasks) {
      if (Array.isArray(res?.taskIds)) return res.taskIds;
      if (!res?.batchId || !readTasks) return [];
      return (await readTasks.call(DB)).filter(t => t.batchId === res.batchId)
        .sort((a, b) => a.seq - b.seq).map(t => t.id);
    }

    async function submitFlowBatch(body, isRemote = false) {
      const remoteFlag = Boolean(isRemote || (body && body.remote));
      if (remoteFlag) assertSafeRemoteBatchBody(body);
      if (body.driveFolder) assertSafeDriveFolder(body.driveFolder, 'driveFolder');
      const batchName = String(body.batchName || body.name || `AI批次_${new Date().toISOString().slice(11, 19).replace(/:/g, '')}`).trim();
      if (/^(图片|image)$/i.test(String(body.mode || body.settings?.mode || '').trim())) {
        throw Error('platform: "flow" 仅用于 Flow 视频生成；如需 Flow 生图（Nano Banana）请改传 platform: "nanobanana"');
      }
      const assertNotFlowPaidModel = (raw) => {
        if (/lower\s*priority/i.test(String(raw || ''))) {
          throw Error('免费 Flow 账号池不支持「Veo 3.1 - Lite [Lower Priority]」（该模型仅限 flow_paid 付费池），请改选「Omni 1.2 Flash」或「Veo 3.1 - Lite」');
        }
      };
      const resolveFlowModel = (raw, fallback) => {
        assertNotFlowPaidModel(raw);
        const s = String(raw ?? '').trim();
        if (!s) return fallback;
        if (/banana|imagen/i.test(s)) {
          throw Error(`模型「${s}」属于 Flow 生图模块（Nano Banana），请改传 platform: "nanobanana"（platform: "flow" 仅用于视频生成：Omni 1.2 Flash / Veo 3.1 - Lite）`);
        }
        const fn = root.BAMPlatforms?.flow?.resolveModel;
        if (fn) {
          const hit = fn(s, { strict: true });
          if (!hit) throw Error(`不支持的 Flow 模型：${s}（可选：Omni 1.2 Flash / Veo 3.1 - Lite）`);
          return hit === 'Omni 1.1 Flash' ? 'Omni 1.2 Flash' : hit;
        }
        if (['Omni 1.2 Flash', 'Veo 3.1 - Lite'].includes(s)) return s;
        if (s === 'Omni 1.1 Flash') return 'Omni 1.2 Flash';
        const k = s.toLowerCase().replace(/[\s_-]+/g, '');
        if (k === 'omni1.1flash' || k === 'omni1.1' || k === '1.1' || k === 'abra') return 'Omni 1.2 Flash';
        if (k === 'omni1.2flash' || k === 'omni1.2' || k === '1.2' || k === 'macaroncookie') return 'Omni 1.2 Flash';
        if (k === 'veo3.1lite' || k === 'veo3.1-lite' || k === 'veolite' || k === 'veo3.1' || k === 'veo') return 'Veo 3.1 - Lite';
        throw Error(`不支持的 Flow 模型：${s}（可选：Omni 1.2 Flash / Veo 3.1 - Lite）`);
      };
      const normFlowAspect = (raw, fallback = '9:16') => {
        const s = String(raw ?? '').trim();
        if (!s) return fallback;
        const low = s.toLowerCase();
        if (s === '9:16' || s === '竖屏' || s === '竖版' || low === 'portrait') return '9:16';
        if (s === '16:9' || s === '横屏' || s === '横版' || low === 'landscape') return '16:9';
        throw Error(`不支持的 Flow 画面比例：${s}（可选：9:16 / 16:9 / 竖版 / 横版 / 竖屏 / 横屏）`);
      };
      const normFlowFootage = (raw, fallback = '帧') => {
        const s = String(raw ?? '').trim();
        if (!s) return fallback;
        if (s === '帧' || s === '素材') return s;
        throw Error(`不支持的 Flow 参考模式：${s}（可选：帧 / 素材）`);
      };
      const rawTopModel = body.model ?? body.module ?? body.settings?.model ?? '';
      assertNotFlowPaidModel(rawTopModel);
      const model = resolveFlowModel(rawTopModel, 'Omni 1.2 Flash');
      const normFlowResolution = (v, m = model) => {
        if (/^Veo/i.test(m)) return '720p';
        const r = String(v || '').trim().toLowerCase();
        return r === '360' || r === '360p' ? '360p' : '720p';
      };
      const defaultResolution = normFlowResolution(body.resolution || body.settings?.resolution);
      const defaultAspect = normFlowAspect(body.aspect ?? body.settings?.aspect, '9:16');
      const defaultDuration = normDurationLabel(body.duration || body.settings?.duration, '8秒');
      const defaultFootage = normFlowFootage(body.footage ?? body.settings?.footage, '帧');
      const defaultCopies = Math.max(1, Math.min(4, parseInt(body.copies ?? body.settings?.copies, 10) || 1));

      const rawProducts = Array.isArray(body.products) && body.products.length
        ? body.products
        : [{
          name: body.productName || batchName,
          segments: Array.isArray(body.segments) && body.segments.length
            ? body.segments
            : (Array.isArray(body.items) && body.items.length
              ? body.items
              : (body.prompt ? [{
                name: body.name || batchName,
                prompt: body.prompt,
                images: body.images,
                image: body.image,
                image1: body.image1,
                image2: body.image2,
                image3: body.image3,
                image4: body.image4,
                imageId: body.imageId,
                imageIds: body.imageIds,
                firstFrame: body.firstFrame,
                lastFrame: body.lastFrame,
                model: body.model,
                duration: body.duration,
                aspect: body.aspect,
                resolution: body.resolution,
                footage: body.footage,
                copies: body.copies
              }] : []))
        }];

      if (!rawProducts.some(p => Array.isArray(p.segments) && p.segments.length)) {
        throw Error('请提供至少 1 条分镜任务（segments 或 products）');
      }

      // Pre-validate all products and segments before downloading any media to prevent partial temp blob writes
      const preparedProducts = [];
      for (let pi = 0; pi < rawProducts.length; pi++) {
        const rp = rawProducts[pi] || {};
        const prepSegs = [];
        for (let si = 0; si < (rp.segments || []).length; si++) {
          const s = rp.segments[si] || {};
          const prompt = String(s.prompt || '').trim();
          if (!prompt) throw Error(`第 ${pi + 1} 组第 ${si + 1} 段缺少提示词 (prompt)`);
          const allRefs = Array.isArray(s.images)
            ? s.images.filter(Boolean)
            : Array.isArray(s.refImages)
              ? s.refImages.filter(Boolean)
              : [
                s.image1 || s.image || s.firstImage || s.startImage || s.firstFrame || s.startFrame,
                s.image2 || s.endImage || s.lastImage || s.lastFrame || s.endFrame,
                s.image3,
                s.image4
              ].filter(Boolean);
          const existingIds = allRefs.length
            ? []
            : (Array.isArray(s.imageIds) && s.imageIds.length
              ? s.imageIds.filter(Boolean)
              : [s.imageId || s.firstFrameId || s.startImageId, s.endImageId, s.image3Id, s.image4Id].filter(Boolean));
          const totalRefCount = allRefs.length || existingIds.length;
          if (totalRefCount > 4) {
            throw Error(`Flow 单段最多支持 4 张参考图（第 ${pi + 1} 组第 ${si + 1} 段提供了 ${totalRefCount} 张）`);
          }
          const rawSegModel = s.model ?? s.module ?? rp.model ?? '';
          assertNotFlowPaidModel(rawSegModel);
          const segModel = resolveFlowModel(rawSegModel, model);
          if (/^Veo/i.test(segModel) && totalRefCount > 3) {
            throw Error(`${segModel} 最多支持 3 张参考图（第 ${pi + 1} 组第 ${si + 1} 段提供了 ${totalRefCount} 张），请改用 Omni 1.2 Flash 或删减图片`);
          }
          const segAspect = normFlowAspect(s.aspect, defaultAspect);
          const reqFootage = normFlowFootage(s.footage, defaultFootage);
          prepSegs.push({ s, prompt, imgRefs: allRefs, existingIds, segModel, segAspect, reqFootage });
        }
        preparedProducts.push({ rp, prepSegs });
      }

      const products = [];
      const tempIds = [];
      const cleanupFlowTempIds = async () => {
        if (tempIds.length && DB.deleteImage) {
          await Promise.all(tempIds.splice(0).map(id => DB.deleteImage(id).catch(() => {})));
        }
      };
      try {
        for (let pi = 0; pi < preparedProducts.length; pi++) {
          const { rp, prepSegs } = preparedProducts[pi];
          const segs = [];
          for (let si = 0; si < prepSegs.length; si++) {
            const { s, prompt, imgRefs, existingIds, segModel, segAspect, reqFootage } = prepSegs[si];
            const loadedAssets = [];
            for (const ref of imgRefs) {
              if (typeof ref === 'string' && /^(?:ai_img_|img_|nb_img_|gpt_img_|hf_img_|dm_img_|muses_img_|vids_img_|fp_img_|hg_img_|hg_aud_|mi_img_)/i.test(ref.trim()) && DB.getImage) {
                const existing = await DB.getImage(ref.trim()).catch(() => null);
                if (existing?.blob) {
                  loadedAssets.push({ id: ref.trim(), name: existing.name || 'image.png' });
                  continue;
                }
              }
              const asset = await fetchMediaBlob(ref, 'image', { remote: remoteFlag });
              tempIds.push(asset.id);
              loadedAssets.push(asset);
            }
            for (const eid of existingIds) {
              const existing = DB.getImage ? await DB.getImage(eid).catch(() => null) : null;
              if (existing?.blob) {
                loadedAssets.push({ id: eid, name: existing.name || 'image.png' });
              }
            }
            const segFootage = loadedAssets.length >= 3 ? '素材' : reqFootage;

            segs.push({
              name: s.name || s.segmentName || '',
              prompt,
              ...(segModel !== model ? { model: segModel } : {}),
              imageIds: loadedAssets.map(a => a.id),
              imageId: loadedAssets[0] ? loadedAssets[0].id : null,
              imageName: loadedAssets[0] ? loadedAssets[0].name : '',
              endImageId: loadedAssets[1] ? loadedAssets[1].id : null,
              endImageName: loadedAssets[1] ? loadedAssets[1].name : '',
              image3Id: loadedAssets[2] ? loadedAssets[2].id : null,
              image3Name: loadedAssets[2] ? loadedAssets[2].name : '',
              image4Id: loadedAssets[3] ? loadedAssets[3].id : null,
              image4Name: loadedAssets[3] ? loadedAssets[3].name : '',
              duration: normDurationLabel(s.duration, defaultDuration),
              aspect: segAspect,
              resolution: normFlowResolution(s.resolution || defaultResolution, segModel),
              footage: segFootage,
              copies: Math.max(1, Math.min(4, parseInt(s.copies ?? defaultCopies, 10) || 1))
            });
          }
          products.push({
            name: rp.name || `成品${pi + 1}`,
            segments: segs
          });
        }

        const hostDefaultDelivery = museBridge?.getDefaultDeliveryMode?.() || '';
        const defaultRemoteDelivery = hostDefaultDelivery || 'cloud';
        const deliveryMode = resolveDeliveryMode(body) || (remoteFlag ? defaultRemoteDelivery : (hostDefaultDelivery === 'both' ? 'both' : ''));
        const res = await taskDispatch({
          op: 'add',
          platform: 'flow',
          batchName,
          deliveryMode: deliveryMode || undefined,
          remoteOwned: remoteFlag,
          ...(body.autoSendToReview === true ? { autoSendToReview: true } : {}),
          ...(body.originAccountId ? { originAccountId: String(body.originAccountId) } : {}),
          settings: {
            model,
            aspect: defaultAspect,
            duration: defaultDuration,
            footage: defaultFootage,
            resolution: defaultResolution,
            mode: '视频',
            count: 'x1',
            copies: defaultCopies
          },
          products
        });
        if (res && res.ok === false) throw Error(res.error || 'Flow 任务提交失败');
        if (res?.added || res?.taskIds?.length) tempIds.length = 0;
        const taskIds = await submittedIds(res, DB.allTasks);
        if (taskIds.length) tempIds.length = 0;
        else await cleanupFlowTempIds();
        if (remoteFlag) taskIds.forEach(id => markRemoteTaskId(id));
        const batchId = res?.batchId || null;

        if (gdrive && batchId && (body.uploadToDrive !== undefined || body.driveFolder || deliveryMode)) {
          await gdrive.setBatchPolicy(batchId, {
            uploadToDrive: body.uploadToDrive !== undefined ? !!body.uploadToDrive : (deliveryMode === 'cloud' || deliveryMode === 'both'),
            driveFolder: body.driveFolder || '',
            deliveryMode
          });
        }
        const addedCount = taskIds.length || res?.added || 0;
        log('info', `已接收 AI 提交的 Flow 批次「${batchName}」共 ${addedCount} 条任务${deliveryMode === 'cloud' ? '（云端直达模式）' : ''}`);
        if (remoteFlag) pushRemoteLog('info', `已提交 Flow 远程批次（${addedCount} 条）`, { batchId, taskIds });
        return {
          ok: true,
          platform: 'flow',
          batchId,
          batchName,
          deliveryMode: deliveryMode || 'local',
          added: addedCount,
          taskIds
        };
      } catch (err) {
        await cleanupFlowTempIds();
        throw err;
      }
    }


    async function submitNanoBananaBatch(body, isRemote = false) {
      const remoteFlag = Boolean(isRemote || (body && body.remote));
      if (remoteFlag) assertSafeRemoteBatchBody(body);
      if (body.driveFolder) assertSafeDriveFolder(body.driveFolder, 'driveFolder');
      const batchName = String(body.batchName || body.name || `NanoBanana_${new Date().toISOString().slice(11, 19).replace(/:/g, '')}`).trim();
      const nbMeta = root.BAMPlatforms?.nanobanana;
      const resolveNbModel = (raw, fallback = 'Nano Banana 3') => {
        const s = String(raw ?? '').trim();
        if (!s) return fallback;
        if (/omni|veo/i.test(s)) {
          throw Error(`模型「${s}」属于 Flow 视频模块，请改传 platform: "flow"（platform: "nanobanana" 仅用于生图：Nano Banana 3 / Nano Banana 2.1 / Nano Banana 2 Lite）`);
        }
        if (nbMeta?.resolveModel) {
          const hit = nbMeta.resolveModel(s, { strict: true });
          if (hit) return hit;
        }
        if (['Nano Banana 3', 'Nano Banana 2.1', 'Nano Banana 2 Lite'].includes(s)) return s;
        throw Error(`不支持的 Nano Banana 模型：${s}（可选：Nano Banana 3 / Nano Banana 2.1 / Nano Banana 2 Lite）`);
      };
      const normNbResolution = (raw, fallback = '720') => {
        const s = String(raw ?? '').trim().toLowerCase();
        if (!s) return fallback;
        if (s === '720' || s === '720p' || s === '1k') return '720';
        if (s === '2k' || s === '2048' || s === 'hd') return '2k';
        throw Error(`不支持的 Nano Banana 分辨率：${raw}（可选：720 / 2k）`);
      };
      const normNbAspect = (raw, fallback = '16:9') => {
        const s = String(raw ?? '').trim();
        if (!s) return fallback;
        if (['16:9', '4:3', '1:1', '3:4', '9:16'].includes(s)) return s;
        throw Error(`不支持的 Nano Banana 比例：${s}（可选：16:9 / 4:3 / 1:1 / 3:4 / 9:16）`);
      };

      const defaultModel = resolveNbModel(body.model ?? body.settings?.model ?? '');
      const defaultResolution = normNbResolution(body.resolution ?? body.settings?.resolution ?? '');
      const defaultAspect = normNbAspect(body.aspect ?? body.settings?.aspect ?? '');
      const defaultCopies = Math.max(1, Math.min(4, parseInt(body.copies ?? body.settings?.copies, 10) || 1));

      const rawProducts = Array.isArray(body.products) && body.products.length
        ? body.products
        : [{
          name: body.productName || batchName,
          segments: Array.isArray(body.segments) && body.segments.length
            ? body.segments
            : (Array.isArray(body.items) && body.items.length
              ? body.items
              : (body.prompt || body.images || body.image ? [{
                name: body.name || batchName,
                prompt: body.prompt || '',
                images: body.images,
                image: body.image,
                model: body.model,
                resolution: body.resolution,
                aspect: body.aspect,
                copies: body.copies
              }] : []))
        }];

      if (!rawProducts.some(p => Array.isArray(p.segments) && p.segments.length)) {
        throw Error('请提供至少 1 条 Nano Banana 任务（segments 或 prompt）');
      }

      const preparedProducts = [];
      for (let pi = 0; pi < rawProducts.length; pi++) {
        const rp = rawProducts[pi] || {};
        const prepSegs = [];
        for (let si = 0; si < (rp.segments || []).length; si++) {
          const s = rp.segments[si] || {};
          const prompt = String(s.prompt || '').trim();
          const allRefs = Array.isArray(s.images)
            ? s.images.filter(Boolean)
            : [s.image1 || s.image, s.image2 || s.endImage, s.image3, s.image4].filter(Boolean);
          if (!prompt && !allRefs.length) {
            throw Error(`第 ${pi + 1} 组第 ${si + 1} 段缺少提示词或参考图`);
          }
          if (allRefs.length > 4) {
            throw Error(`Nano Banana 单次最多支持 4 张参考图（当前传入 ${allRefs.length} 张）`);
          }
          const segModel = resolveNbModel(s.model ?? rp.model ?? '', defaultModel);
          const segResolution = normNbResolution(s.resolution ?? rp.resolution ?? '', defaultResolution);
          const segAspect = normNbAspect(s.aspect ?? rp.aspect ?? '', defaultAspect);
          prepSegs.push({ s, prompt, imgRefs: allRefs, segModel, segResolution, segAspect });
        }
        preparedProducts.push({ rp, prepSegs });
      }

      const products = [];
      const tempIds = [];
      const cleanupTempIds = async () => {
        if (tempIds.length && DB.deleteImage) {
          await Promise.all(tempIds.splice(0).map(id => DB.deleteImage(id).catch(() => {})));
        }
      };

      try {
        for (let pi = 0; pi < preparedProducts.length; pi++) {
          const { rp, prepSegs } = preparedProducts[pi];
          const segs = [];
          for (let si = 0; si < prepSegs.length; si++) {
            const { s, prompt, imgRefs, segModel, segResolution, segAspect } = prepSegs[si];
            const loadedAssets = [];
            for (const ref of imgRefs) {
              const asset = await fetchMediaBlob(ref, 'image', { remote: remoteFlag });
              tempIds.push(asset.id);
              loadedAssets.push(asset);
            }
            const segCopies = Math.max(1, Math.min(4, parseInt(s.copies, 10) || defaultCopies));
            segs.push({
              name: String(s.name || rp.name || `${batchName}_${si + 1}`).trim(),
              prompt,
              imageIds: loadedAssets.map(a => a.id),
              imageId: loadedAssets[0]?.id || null,
              imageName: loadedAssets[0]?.name || '文生图',
              copies: segCopies,
              settings: {
                model: segModel,
                resolution: segResolution,
                aspect: segAspect,
                count: `x${segCopies}`,
                imageCount: loadedAssets.length
              }
            });
          }
          products.push({
            name: String(rp.name || batchName).trim(),
            segments: segs
          });
        }

        const hostDefaultDelivery = museBridge?.getDefaultDeliveryMode?.() || '';
        const defaultRemoteDelivery = hostDefaultDelivery || 'cloud';
        const deliveryMode = resolveDeliveryMode(body) || (remoteFlag ? defaultRemoteDelivery : (hostDefaultDelivery === 'both' ? 'both' : ''));
        const addPayload = {
          op: 'add',
          platform: 'nanobanana',
          batchName,
          remoteOwned: remoteFlag,
          ...(body.autoSendToReview === true ? { autoSendToReview: true } : {}),
          ...(body.originAccountId ? { originAccountId: String(body.originAccountId) } : {}),
          deliveryMode: deliveryMode || undefined,
          settings: { model: defaultModel, resolution: defaultResolution, aspect: defaultAspect, count: `x${defaultCopies}` },
          products
        };
        const res = nbTasks ? await nbTasks.dispatch(addPayload) : await taskDispatch(addPayload);
        if (res && res.ok === false) throw Error(res.error || 'Nano Banana 任务提交失败');
        if (res?.added || res?.taskIds?.length) tempIds.length = 0;
        const createdIds = await submittedIds(res, DB.allNbTasks);
        if (createdIds.length) tempIds.length = 0;
        else await cleanupTempIds();
        if (remoteFlag) {
          for (const tid of createdIds) markRemoteTaskId(tid);
        }
        if (gdrive && res?.batchId && (body.uploadToDrive !== undefined || body.driveFolder || deliveryMode)) {
          await gdrive.setBatchPolicy(res.batchId, {
            uploadToDrive: body.uploadToDrive !== undefined ? !!body.uploadToDrive : (deliveryMode === 'cloud' || deliveryMode === 'both'),
            driveFolder: body.driveFolder || '',
            deliveryMode
          });
        }
        if (nbTasks) await nbTasks.dispatch({ op: 'setRunning', running: true }).catch(() => {});
        else await taskDispatch({ op: 'setRunning', running: true }).catch(() => {});

        log('info', `已接收 AI 提交的 Nano Banana 批次「${batchName}」共 ${res?.added || createdIds.length} 条任务`);
        if (remoteFlag) pushRemoteLog('info', `已提交 Nano Banana 远程批次（${res?.added || createdIds.length} 条）`, { batchId: res?.batchId, taskIds: createdIds });
        return {
          ok: true,
          platform: 'nanobanana',
          batchId: res?.batchId || null,
          batchName,
          resolution: defaultResolution,
          aspect: defaultAspect,
          deliveryMode: deliveryMode || 'local',
          added: res?.added || createdIds.length,
          taskIds: createdIds
        };
      } catch (err) {
        await cleanupTempIds();
        throw err;
      }
    }

    async function submitGptBatch(body, isRemote = false) {
      const remoteFlag = Boolean(isRemote || (body && body.remote));
      if (remoteFlag) assertSafeRemoteBatchBody(body);
      if (body.driveFolder) assertSafeDriveFolder(body.driveFolder, 'driveFolder');
      const batchName = String(body.batchName || body.name || `ChatGPT_${new Date().toISOString().slice(11, 19).replace(/:/g, '')}`).trim();
      const gptMeta = root.BAMPlatforms?.gpt;
      const normGptAspect = (raw, fallback = '自动') => {
        const s = String(raw ?? '').trim();
        if (!s) return fallback;
        if (gptMeta?.normalizeAspect) {
          const hit = gptMeta.normalizeAspect(s, { strict: true });
          if (hit) return hit;
        }
        if (['自动', '1:1', '2:3', '3:2', '9:16', '16:9'].includes(s)) return s;
        throw Error(`不支持的 ChatGPT 比例：${s}（可选：自动 / 1:1 / 2:3 / 3:2 / 9:16 / 16:9）`);
      };

      const defaultAspect = normGptAspect(body.aspect ?? body.settings?.aspect ?? '');
      const defaultCopies = Math.max(1, Math.min(4, parseInt(body.copies ?? body.settings?.copies, 10) || 1));

      const rawProducts = Array.isArray(body.products) && body.products.length
        ? body.products
        : [{
          name: body.productName || batchName,
          segments: Array.isArray(body.segments) && body.segments.length
            ? body.segments
            : (Array.isArray(body.items) && body.items.length
              ? body.items
              : (body.prompt || body.images || body.image ? [{
                name: body.name || batchName,
                prompt: body.prompt || '',
                images: body.images,
                image: body.image,
                aspect: body.aspect,
                copies: body.copies
              }] : []))
        }];

      if (!rawProducts.some(p => Array.isArray(p.segments) && p.segments.length)) {
        throw Error('请提供至少 1 条 ChatGPT 任务（segments 或 prompt）');
      }

      const preparedProducts = [];
      for (let pi = 0; pi < rawProducts.length; pi++) {
        const rp = rawProducts[pi] || {};
        const prepSegs = [];
        for (let si = 0; si < (rp.segments || []).length; si++) {
          const s = rp.segments[si] || {};
          const prompt = String(s.prompt || '').trim();
          const allRefs = Array.isArray(s.images)
            ? s.images.filter(Boolean)
            : [
              s.image1 || s.image, s.image2 || s.endImage, s.image3, s.image4,
              s.image5, s.image6, s.image7, s.image8, s.image9, s.image10
            ].filter(Boolean);
          if (!prompt && !allRefs.length) {
            throw Error(`第 ${pi + 1} 组第 ${si + 1} 段缺少提示词或参考图`);
          }
          if (allRefs.length > 10) {
            throw Error(`ChatGPT 单次最多支持 10 张参考图（当前传入 ${allRefs.length} 张）`);
          }
          const segAspect = normGptAspect(s.aspect ?? rp.aspect ?? '', defaultAspect);
          prepSegs.push({ s, prompt, imgRefs: allRefs, segAspect });
        }
        preparedProducts.push({ rp, prepSegs });
      }

      const products = [];
      const tempIds = [];
      const cleanupTempIds = async () => {
        if (tempIds.length && DB.deleteImage) {
          await Promise.all(tempIds.splice(0).map(id => DB.deleteImage(id).catch(() => {})));
        }
      };

      try {
        for (let pi = 0; pi < preparedProducts.length; pi++) {
          const { rp, prepSegs } = preparedProducts[pi];
          const segs = [];
          for (let si = 0; si < prepSegs.length; si++) {
            const { s, prompt, imgRefs, segAspect } = prepSegs[si];
            const loadedAssets = [];
            for (const ref of imgRefs) {
              const asset = await fetchMediaBlob(ref, 'image', { remote: remoteFlag });
              tempIds.push(asset.id);
              loadedAssets.push(asset);
            }
            const segCopies = Math.max(1, Math.min(4, parseInt(s.copies, 10) || defaultCopies));
            segs.push({
              name: String(s.name || rp.name || `${batchName}_${si + 1}`).trim(),
              prompt,
              imageIds: loadedAssets.map(a => a.id),
              imageId: loadedAssets[0]?.id || null,
              imageName: loadedAssets[0]?.name || '文生图',
              aspect: segAspect,
              copies: segCopies,
              settings: {
                mode: loadedAssets.length > 0 ? '参考生图' : '文生图',
                aspect: segAspect,
                copies: segCopies,
                count: `x${segCopies}`,
                imageCount: loadedAssets.length
              }
            });
          }
          products.push({
            name: String(rp.name || batchName).trim(),
            segments: segs
          });
        }

        const hostDefaultDelivery = museBridge?.getDefaultDeliveryMode?.() || '';
        const defaultRemoteDelivery = hostDefaultDelivery || 'cloud';
        const deliveryMode = resolveDeliveryMode(body) || (remoteFlag ? defaultRemoteDelivery : (hostDefaultDelivery === 'both' ? 'both' : ''));
        const addPayload = {
          op: 'add',
          platform: 'gpt',
          batchName,
          remoteOwned: remoteFlag,
          ...(body.autoSendToReview === true ? { autoSendToReview: true } : {}),
          ...(body.originAccountId ? { originAccountId: String(body.originAccountId) } : {}),
          deliveryMode: deliveryMode || undefined,
          settings: { aspect: defaultAspect, copies: defaultCopies, count: `x${defaultCopies}` },
          products
        };
        const res = gptTasks ? await gptTasks.dispatch(addPayload) : await taskDispatch(addPayload);
        if (res && res.ok === false) throw Error(res.error || 'ChatGPT 任务提交失败');
        if (res?.added || res?.taskIds?.length) tempIds.length = 0;
        const createdIds = await submittedIds(res, DB.allGptTasks);
        if (createdIds.length) tempIds.length = 0;
        else await cleanupTempIds();
        if (remoteFlag) {
          for (const tid of createdIds) markRemoteTaskId(tid);
        }
        if (gdrive && res?.batchId && (body.uploadToDrive !== undefined || body.driveFolder || deliveryMode)) {
          await gdrive.setBatchPolicy(res.batchId, {
            uploadToDrive: body.uploadToDrive !== undefined ? !!body.uploadToDrive : (deliveryMode === 'cloud' || deliveryMode === 'both'),
            driveFolder: body.driveFolder || '',
            deliveryMode
          });
        }
        if (gptTasks) await gptTasks.dispatch({ op: 'setRunning', running: true }).catch(() => {});

        log('info', `已接收 AI 提交的 ChatGPT 批次「${batchName}」共 ${res?.added || createdIds.length} 条任务`);
        if (remoteFlag) pushRemoteLog('info', `已提交 ChatGPT 远程批次（${res?.added || createdIds.length} 条）`, { batchId: res?.batchId, taskIds: createdIds });
        return {
          ok: true,
          platform: 'gpt',
          batchId: res?.batchId || null,
          batchName,
          aspect: defaultAspect,
          deliveryMode: deliveryMode || 'local',
          added: res?.added || createdIds.length,
          taskIds: createdIds
        };
      } catch (err) {
        await cleanupTempIds();
        throw err;
      }
    }

    return { submitFlowBatch, submitNanoBananaBatch, submitGptBatch };
  }

  root.BAMAiModules.createFlowNbSubmitter = createFlowNbSubmitter;
})();
