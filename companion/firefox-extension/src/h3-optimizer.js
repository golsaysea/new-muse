/* 独立 H3 生成词优化模块（供 RunningHub 与 Colab 共用，彼此解耦）：
 * 负责 Gemini Key 池轮换、90 秒硬总超时、任务取消主动中断、WAV 切片与 MV 口型护栏。 */
(root => {
  'use strict';

  const FREE_3_MODELS = [
    'gemini-4-hydrogen',
    'gemini-3.5-flash-lite',
    'gemini-3-flash-preview',
    'gemini-3.6-flash',
    'gemini-3.5-flash',
    'gemini-3.1-flash-lite',
    'gemini-3.8-flash',
    'gemma-4-31b-it'
  ];

  async function base64(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 32768) {
      text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    }
    return btoa(text);
  }

  // 仅用于发给 Gemini 看图写词的轻量缩略图（<=768px JPEG，单张 ~50KB，避免把 6-10MB 原图 Base64 POST 拖垮网络超时；绝不影响上传给视频平台的原图）
  async function shrinkImageForGemini(blob, mimeType) {
    if (!blob || blob.size <= 220 * 1024) return { blob, mimeType: mimeType || blob?.type || 'image/jpeg' };
    try {
      if (typeof createImageBitmap === 'function') {
        const bmp = await createImageBitmap(blob);
        try {
          const maxSide = 768;
          const scale = Math.min(1, maxSide / Math.max(bmp.width || 1, bmp.height || 1));
          const w = Math.max(1, Math.round((bmp.width || 1) * scale));
          const h = Math.max(1, Math.round((bmp.height || 1) * scale));
          let out = null;
          if (typeof OffscreenCanvas === 'function') {
            const cv = new OffscreenCanvas(w, h);
            cv.getContext('2d').drawImage(bmp, 0, 0, w, h);
            out = await cv.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
          } else if (typeof document !== 'undefined' && document.createElement) {
            const cv = document.createElement('canvas');
            cv.width = w; cv.height = h;
            cv.getContext('2d').drawImage(bmp, 0, 0, w, h);
            out = await new Promise(resolve => cv.toBlob(resolve, 'image/jpeg', 0.82));
          }
          if (out && out.size > 0 && out.size < blob.size) {
            return { blob: out, mimeType: 'image/jpeg' };
          }
        } finally {
          try { bmp.close?.(); } catch (_) {}
        }
      }
    } catch (_) {}
    return { blob, mimeType: mimeType || blob?.type || 'image/jpeg' };
  }

  async function callGeminiWithPool(gemini, body, onProgress, postProcess, isCancelled) {
    let lastErr = null;
    const triedKeys = [];
    const triedKeyModels = new Set();
    const poolSum = gemini.poolSummary?.();
    const enabledCount = poolSum?.enabledKeys || (gemini.count || 6);
    const maxAttempts = Math.min(24, Math.max(6, enabledCount));
    const startedAt = Date.now();
    const totalBudgetMs = 90000;
    const checkCancelled = () => typeof isCancelled === 'function' && !!isCancelled();

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (checkCancelled()) throw Error('任务已取消');
      const remainingMs = totalBudgetMs - (Date.now() - startedAt);
      if (remainingMs <= 3000) {
        lastErr = lastErr || Error('Gemini 优化总耗时已超 90 秒，已自动中止（未提交视频）');
        break;
      }
      let picked;
      try {
        picked = await gemini.pick({ exclude: triedKeys, allowCooling: false });
      } catch (e) {
        lastErr = e;
        break;
      }
      if (picked?.id && !triedKeys.includes(picked.id)) triedKeys.push(picked.id);
      const chain = (picked?.models && picked.models.length >= 6) ? picked.models : FREE_3_MODELS;
      let model = chain[attempt % chain.length] || FREE_3_MODELS[0];
      const pair = `${picked.id}:${model}`;
      if (triedKeyModels.has(pair)) {
        const untried = chain.find(m => !triedKeyModels.has(`${picked.id}:${m}`));
        if (untried) model = untried;
      }
      triedKeyModels.add(`${picked.id}:${model}`);

      if (onProgress) await onProgress(attempt > 0 ? `生成词优化重试 (${attempt + 1}/${maxAttempts} · ${model})` : `生成词优化 (1/${maxAttempts} · ${model})`);
      if (attempt > 0) {
        await new Promise(r => setTimeout(r, 200 + Math.floor(Math.random() * 200)));
        if (checkCancelled()) throw Error('任务已取消');
      }

      const ac = new AbortController();
      const singleTimeoutMs = Math.max(8000, Math.min(35000, totalBudgetMs - (Date.now() - startedAt)));
      const reqTimer = setTimeout(() => ac.abort(new Error('GEMINI_OPT_TIMEOUT')), singleTimeoutMs);
      reqTimer?.unref?.();
      const cancelWatcher = typeof isCancelled === 'function' ? setInterval(() => {
        if (checkCancelled()) ac.abort(new Error('TASK_CANCELLED'));
      }, 500) : null;
      cancelWatcher?.unref?.();
      let res, result;
      try {
        res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
          method: 'POST', credentials: 'omit', redirect: 'error', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': picked.key },
          signal: ac.signal, body
        });
        if (res.ok) {
          result = typeof res.json === 'function' ? await res.json() : JSON.parse(await res.text());
        }
      } catch (err) {
        clearTimeout(reqTimer);
        if (cancelWatcher) clearInterval(cancelWatcher);
        if (checkCancelled()) throw Error('任务已取消');
        await gemini.reportFailure?.(picked.id, 504, null, model);
        lastErr = Error(`Gemini 网络超时或中断（${model}），未提交视频`);
        if (attempt < maxAttempts - 1 && (totalBudgetMs - (Date.now() - startedAt)) > 4000) {
          await new Promise(r => setTimeout(r, Math.min(3000, 800 * (attempt + 1))));
          continue;
        }
        break;
      } finally {
        clearTimeout(reqTimer);
        if (cancelWatcher) clearInterval(cancelWatcher);
      }

      if (!res.ok) {
        const retryAfter = res.headers?.get?.('retry-after');
        await gemini.reportFailure?.(picked.id, res.status, retryAfter, model);
        lastErr = Error(`Gemini 优化失败（HTTP ${res.status} · ${model}），未提交视频`);
        if (attempt < maxAttempts - 1 && (totalBudgetMs - (Date.now() - startedAt)) > 4000) {
          const s = Number(retryAfter);
          const backoff = (res.status === 429 && triedKeys.length < enabledCount)
            ? 250
            : ((isFinite(s) && s > 0) ? Math.min(3000, s * 1000) : Math.min(3000, 800 * (attempt + 1)));
          await new Promise(r => setTimeout(r, backoff));
          continue;
        }
        break;
      }
      const candidate = result?.candidates?.[0];
      const textParts = (candidate?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join('').trim();
      if (candidate?.finishReason !== 'STOP' && !(candidate?.finishReason === 'MAX_TOKENS' && textParts.length >= 1200)) {
        lastErr = Error(`Gemini 未返回完整结果（${candidate?.finishReason || '未知'} · ${model}），未提交视频`);
        if (attempt < maxAttempts - 1) { await new Promise(r => setTimeout(r, 800)); continue; }
        break;
      }
      const text = postProcess ? postProcess(textParts) : textParts;
      if (!text) {
        lastErr = Error(`Gemini 返回空文本（${model}），未提交视频`);
        if (attempt < maxAttempts - 1) { await new Promise(r => setTimeout(r, 800)); continue; }
        break;
      }
      await gemini.reportSuccess?.(picked.id);
      return { text, model };
    }
    throw lastErr || Error('Gemini 优化失败，未提交视频');
  }

  async function optimize(t, gemini, onProgress, isCancelled) {
    const parts = [{ text: JSON.stringify({ mode: 'Ref2VA', durationSeconds: t.draft.duration, aspectRatio: /^\d+:\d+$/.test(t.draft.aspect || '') ? t.draft.aspect : '9:16', availablePictures: t.assets.map(a => `<Picture ${a.slot + 1}>`), userRequest: t.originalPrompt }) }];
    for (const a of t.assets) {
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(a.type)) throw Error('Gemini 参考图请使用 JPG、PNG 或 WebP');
      const slim = await shrinkImageForGemini(a.blob, a.type);
      parts.push({ text: `<Picture ${a.slot + 1}>` }, { inlineData: { mimeType: slim.mimeType, data: await base64(slim.blob) } });
    }
    const skill = root.BAMRhSkill;
    const skillText = skill?.loadSkill ? await skill.loadSkill('multi') : `${skill.H3_SKILL}\n${skill.H3_REFERENCE_GUIDE}`;
    const instruction = `${skillText}\nRewrite the user request, not the examples. Only supplied assets exist. Picture numbers are actual slots (preserve gaps). Target duration: ${t.draft.duration} seconds. Preserve story and dialogue. Return only the final prompt.`;
    const body = JSON.stringify({ systemInstruction: { parts: [{ text: instruction }] }, contents: [{ role: 'user', parts }], generationConfig: { maxOutputTokens: 16384 } });
    return callGeminiWithPool(gemini, body, onProgress, null, isCancelled);
  }

  function sliceWavSegment(bytes, startSec, durSec) {
    try {
      if (bytes.length < 44) return null;
      const str = (o, n) => String.fromCharCode(...bytes.subarray(o, o + n));
      if (str(0, 4) !== 'RIFF' || str(8, 4) !== 'WAVE') return null;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      let pos = 12, fmtPos = -1, fmtLen = 0, dataPos = -1, dataLen = 0;
      while (pos + 8 <= bytes.length) {
        const id = str(pos, 4), len = view.getUint32(pos + 4, true);
        if (id === 'fmt ') { fmtPos = pos + 8; fmtLen = len; }
        else if (id === 'data') { dataPos = pos + 8; dataLen = Math.min(len, bytes.length - (pos + 8)); break; }
        pos += 8 + len + (len & 1);
      }
      if (fmtPos < 0 || dataPos < 0 || fmtLen < 16) return null;
      const byteRate = view.getUint32(fmtPos + 8, true), blockAlign = view.getUint16(fmtPos + 12, true);
      if (!byteRate || !blockAlign) return null;
      const sByte = Math.min(dataLen, Math.max(0, Math.floor((Number(startSec) || 0) * byteRate / blockAlign) * blockAlign));
      const eByte = Math.min(dataLen, Math.max(sByte, Math.ceil(((Number(startSec) || 0) + (Number(durSec) || 5)) * byteRate / blockAlign) * blockAlign));
      const pcmLen = eByte - sByte;
      if (pcmLen <= 0) return null;
      const out = new Uint8Array(44 + pcmLen), outView = new DataView(out.buffer);
      out.set([82, 73, 70, 70], 0); outView.setUint32(4, 36 + pcmLen, true);
      out.set([87, 65, 86, 69, 102, 109, 116, 32], 8); outView.setUint32(16, 16, true);
      out.set(bytes.subarray(fmtPos, fmtPos + 16), 20);
      out.set([100, 97, 116, 97], 36); outView.setUint32(40, pcmLen, true);
      out.set(bytes.subarray(dataPos + sByte, dataPos + eByte), 44);
      return new Blob([out], { type: 'audio/wav' });
    } catch (_) { return null; }
  }

  function enforceMvLipSync(raw, t) {
    let s = String(raw || '').trim();
    if (!s) return s;
    s = s
      .replace(/\b(?:she|he|they|<Subject \d+>\s*(?:\(S\d+\))?)\s+(?:closes|shuts)\s+(?:her|his|their)\s+(?:lips|mouth)[^.\n]*\.?/gi, '')
      .replace(/\bwhile\s+(?:her|his|their)\s+lips\s+remain\s+(?:completely\s+)?closed[^.\n]*\.?/gi, '')
      .replace(/\bin\s+an\s+off-screen\s+voiceover\b/gi, '');
    s = s.replace(/<cutoff>/g, '<|cutoff|>');
    if (s.includes('</d>')) {
      s = s.replace(/(?:<\|cutoff\|>)?\s*(<\|lyrics_end\|>)?\s*<\/d>/g, (_, lyr) => ` <|cutoff|>${lyr || ''}</d>`);
    } else {
      const line = String(t?.originalPrompt || '').trim() || 'Speaking continuously with natural expression.';
      s += `\n<Subject 1> (S1) speaks continuously from 0.00s right through to the final frame with realistic, continuous lip articulation: <d>${line} <|cutoff|></d>`;
    }
    if (!/\(S1\)/.test(s)) s = s.replace(/<Subject 1>/, '<Subject 1> (S1)');
    return s.trim();
  }

  async function optimizeMv(t, gemini, onProgress, isCancelled) {
    const startSec = Number(t.draft?.start) || 0, durSec = Number(t.draft?.duration) || 5, endSec = +(startSec + durSec).toFixed(2);
    const meta = {
      mode: 'Ref2VA_DigitalHuman_LipSync',
      durationSeconds: durSec,
      audioSegmentStartSeconds: startSec,
      audioSegmentEndSeconds: endSec,
      aspectRatio: /^\d+:\d+$/.test(t.draft?.aspect || '') ? t.draft.aspect : '9:16',
      availablePictures: t.assets.map(a => `<Picture ${a.slot + 1}>`),
      userRequest: t.originalPrompt
    };
    const parts = [{ text: JSON.stringify(meta) }];
    for (const a of t.assets) {
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(a.type)) throw Error('Gemini 参考图请使用 JPG、PNG 或 WebP');
      const slim = await shrinkImageForGemini(a.blob, a.type);
      parts.push({ text: `<Picture ${a.slot + 1}>` }, { inlineData: { mimeType: slim.mimeType, data: await base64(slim.blob) } });
    }
    const au = t.audioAsset;
    if (au?.blob?.size > 0) {
      const rawBytes = new Uint8Array(await au.blob.arrayBuffer());
      const slicedWav = sliceWavSegment(rawBytes, startSec, durSec);
      const sendBlob = slicedWav || (au.blob.size <= 18 * 1024 * 1024 ? au.blob : null);
      if (sendBlob) {
        const mime = slicedWav ? 'audio/wav' : (/^audio\//i.test(au.type || '') ? au.type : 'audio/mpeg');
        const note = slicedWav
          ? `<Audio Segment (${durSec}s trimmed vocal track — transcribe and lip-sync 100% of this clip from 0.00s to ${durSec}s)>`
          : `<Audio Track (transcribe and lip-sync ONLY the segment from ${startSec}s to ${endSec}s, total ${durSec}s)>`;
        parts.push({ text: note }, { inlineData: { mimeType: mime, data: await base64(sendBlob) } });
      }
    }
    const skill = root.BAMRhSkill;
    const skillText = skill?.loadSkill ? await skill.loadSkill('mv') : (skill.H3_MV_SKILL || skill.H3_SKILL);
    const instruction = `${skillText}\nRewrite the user request into a 6-section MiniMax H3 Digital Human (Ref2VA) prompt. Only supplied picture slots exist (preserve gaps). Target duration: ${durSec} seconds. The main character <Subject 1> (S1) MUST speak or sing continuously on-screen from 0.00s to ${durSec}s using <d>[Language] ... <|cutoff|></d>. Return only the final prompt.`;
    const body = JSON.stringify({ systemInstruction: { parts: [{ text: instruction }] }, contents: [{ role: 'user', parts }], generationConfig: { maxOutputTokens: 16384 } });
    return callGeminiWithPool(gemini, body, onProgress, raw => enforceMvLipSync(raw, t), isCancelled);
  }

  root.BAMH3Optimizer = {
    FREE_3_MODELS,
    callGeminiWithPool,
    optimize,
    optimizeMv,
    sliceWavSegment,
    enforceMvLipSync
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
