/* 任务预览（Flow 和 RunningHub 共用）：打开默认看视频，另一页「生成参数」按平台显示提交时用的参数。
 * 只读任务保存时的快照，不读当前编辑区。视频优先播放本机已下载的文件，没有时再用云端地址。 */
(() => {
  'use strict';
  const MOD = { qc_h3: 'H3原生视频', multi: 'H3多参考', firstlast: 'H3首尾帧', mv: 'H3数字人', inf: 'Inf数字人' };
  const fmtTime = ms => ms ? new Date(ms).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
  const fmtDur = ms => {
    const s = Math.max(0, Math.round(ms / 1000)), m = Math.floor(s / 60);
    return m ? `${m} 分 ${String(s % 60).padStart(2, '0')} 秒` : `${s} 秒`;
  };
  const STATUS = {
    queued: '排队中',
    preparing: '准备中',
    submitting: '提交中',
    accepted: '已受理',
    generating: '生成中',
    running: '生成中',
    downloading: '下载中',
    resume: '下载中',
    completed: '已完成',
    done: '已完成',
    failed: '失败',
    needs_review: '需手动处理',
    unknown: '状态未知'
  };

  let closePreview = null;
  const syncLoopbackCors = (mediaEl, u) => {
    if (!mediaEl) return;
    if (/^http:\/\/(?:127\.0\.0\.1|localhost):\d+\//i.test(String(u || ''))) mediaEl.crossOrigin = 'anonymous';
    else mediaEl.removeAttribute('crossOrigin');
  };
  Tk.preview = t => {
    const { el, btn, toast } = Tk;
    if (typeof Tk.closePopovers === 'function') Tk.closePopovers();
    if (closePreview) closePreview();
    const rh = t.platform === 'runninghub' || t.platform === 'colab', colab = t.platform === 'colab';
    const dola = t.platform === 'dola';
    const isImageTask = t.platform === 'nanobanana' || t.platform === 'gpt' || t.platform === 'muses_image' || t.mediaType === 'image' || /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(String(t.file || t.cloudVideoUrl || t.imageUrl || t.outputUrl || '').replace(/[?#].*$/, ''));
    const mask = el('div', 'ask-mask pv-mask'), box = el('div', 'pv2');
    box.classList.toggle('pv2-wide', /^(16:9|3:2|4:3|21:9)$/.test(String(t.aspect || t.ratio || t.settings?.aspect || '').trim()));
    const urls = [];
    const audios = [];
    let video = null, ac = typeof AbortController === 'function' ? new AbortController() : null;
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      if (closePreview === close) closePreview = null;
      if (ac) { try { ac.abort(); } catch (_) {} ac = null; }
      for (const au of audios) {
        try { au.pause(); au.removeAttribute('src'); au.load(); } catch (_) {}
      }
      audios.length = 0;
      if (video) {
        try {
          video.pause();
          video.onloadeddata = video.onerror = null;
          video.removeAttribute('src');
          while (video.firstChild) video.firstChild.remove();
          video.load();
        } catch (_) {}
        video = null;
      }
      for (const u of urls) URL.revokeObjectURL(u);
      urls.length = 0;
      mask.remove(); document.removeEventListener('keydown', key, true);
    };
    closePreview = close;
    const key = e => { if (e.key === 'Escape') { e.preventDefault(); close(); } };

    // ---- 顶部：名称 + 平台/状态 + 关闭 ----
    const head = el('div', 'pv2-head');
    const name = String(t.productName || Tk.stem(t.imageName) || '任务').trim();
    const title = el('div', 'pv2-title'); title.append(el('b', '', name));
    const meta = el('div', 'pv2-meta');
    meta.append(el('span', 'btag plat', Tk.plat(t.platform)?.name || t.platform || '历史任务'), el('span', 'status ' + t.status, STATUS[t.status] || t.status));
    if (!rh && t.productId) meta.append(el('span', 'muted', Tk.X.segLabel(t.segNo || t.segIndex || 1, t.copy, t.version)));
    title.append(meta);
    head.append(title, btn('✕', close, 'icon pv2-x', '关闭（Esc）'));

    // ---- 两页：视频 / 生成参数 ----
    const tabs = el('div', 'pv2-tabs'), body = el('div', 'pv2-body');
    const pageVideo = el('div', 'pv2-page pv2-video'), pageInfo = el('div', 'pv2-page pv2-info');
    const show = page => {
      for (const [b, p] of [[tV, pageVideo], [tI, pageInfo]]) { b.classList.toggle('on', p === page); p.hidden = p !== page; }
      if (page !== pageVideo && video) video.pause();
      if (page !== pageInfo) { for (const au of audios) { try { au.pause(); } catch (_) {} } }
    };
    const tV = btn(isImageTask ? '图片' : '视频', () => show(pageVideo), 'pv2-tab'), tI = btn('生成参数', () => show(pageInfo), 'pv2-tab');
    tabs.append(tV, tI); body.append(pageVideo, pageInfo);

    // 视频 / 图片页
    const frame = el('div', 'pv2-frame'), badge = el('div', 'pv2-badge');
    const hasVideo = (t.status === 'done' || t.status === 'completed') && !!(t.file || t.outputUrl || t.videoUrl || t.cloudVideoUrl || t.imageUrl || t.downloadId != null);
    if (hasVideo && isImageTask) {
      const im = el('img');
      frame.append(im, badge);
      badge.textContent = '加载图片中…';
      Tk.videoSources(t).then(({ list }) => {
        if (closed || !mask.isConnected) return;
        if (!list.length) { badge.textContent = '没有找到这张图片'; return; }
        let srcIdx = 0;
        im.onload = () => { badge.hidden = true; };
        im.onerror = () => {
          if (closed || !mask.isConnected) return;
          if (srcIdx + 1 < list.length) {
            const nextUrl = list[++srcIdx];
            syncLoopbackCors(im, nextUrl);
            im.src = nextUrl;
            return;
          }
          badge.hidden = false;
          badge.textContent = '图片加载失败';
        };
        syncLoopbackCors(im, list[0]);
        im.src = list[0];
      }).catch(e => { badge.textContent = e.message || '加载失败'; });
    } else if (hasVideo) {
      video = el('video'); video.controls = true; video.playsInline = true; video.loop = true; video.preload = 'auto';
      frame.append(video, badge);
      const fail = msg => { if (closed || !mask.isConnected || !video) return; video.hidden = true; badge.hidden = false; badge.textContent = msg; };
      Tk.videoSources(t).then(({ local, list }) => {
        if (closed || !mask.isConnected || !video) return;
        if (!list.length) return fail('没有找到这个视频');
        let srcIdx = 0;
        video.onloadeddata = () => { badge.hidden = true; };
        // 错误码 4 = 浏览器不支持这个视频格式。Dola 出的是 H.265（HEVC），这台电脑的火狐可能解不了；文件本身是好的。
        video.onerror = () => {
          if (closed || !mask.isConnected || !video || !video.getAttribute('src')) return;
          if (srcIdx + 1 < list.length) {
            const nextUrl = list[++srcIdx];
            syncLoopbackCors(video, nextUrl);
            video.src = nextUrl;
            const p2 = video.play(); if (p2 && p2.catch) p2.catch(() => {});
            return;
          }
          const unsupported = video.error && video.error.code === 4;
          // 把真实原因写进运行日志（错误码、浏览器给的说明、是本机还是云端），方便查
          Tk.call('log', { lvl: 'warn', where: 'preview', msg: `预览打不开：${name}｜错误码 ${video.error && video.error.code}｜${(video.error && video.error.message) || '无说明'}｜${local ? '本机 ' + (t.file || '') : '云端'}` }).catch(() => {});
          fail(unsupported ? '浏览器播放不了这个视频，请用「位置」打开后用系统播放器看' : local ? '本机视频打不开（文件可能被移动或删除）' : '视频打不开');
        };
        badge.hidden = true;
        syncLoopbackCors(video, list[0]);
        video.src = list[0]; const p = video.play(); if (p && p.catch) p.catch(() => {});
      }).catch(e => { if (!(ac && ac.signal.aborted)) fail(e.message || '加载失败'); });
    } else {
      const im = el('img'); Tk.thumb(t.imageIds?.[0] || t.imageId).then(u => { if (u && !closed && mask.isConnected) im.src = u; }, () => {});
      frame.append(im, badge); frame.classList.add('still');
      badge.textContent = t.status === 'failed' ? '生成失败' : t.status === 'queued' ? '等待生成' : (t.stage || '生成中…');
    }
    pageVideo.append(frame);

    // 生成参数页
    const kv = el('dl', 'pv2-kv');
    const put = (k, v) => { if (v == null || v === '') return; kv.append(el('dt', '', k), el('dd', '', String(v))); };
    const pics = el('div', 'pv2-pics');
    const pic = (u, label) => { const f = el('figure'); const im = el('img'); im.src = u; f.append(im, el('figcaption', '', label)); pics.append(f); };
    const text = (label, value) => {
      if (!value) return;
      const blk = el('div', 'pv2-text'), h = el('div', 'pv2-text-h');
      h.append(el('b', '', label), el('span', 'muted small', `${value.length} 字`), el('span', 'grow'), btn('复制', async () => {
        try { await navigator.clipboard.writeText(value); toast('已复制'); } catch (_) { toast('复制失败', true); }
      }, 'link sm'));
      blk.append(h, el('div', 'pv2-pre', value)); pageInfo.append(blk);
    };
    const genMs = t.genMs || (t.doneAt && t.startedAt ? t.doneAt - t.startedAt : 0);
    if (rh) {
      const d = t.draft || {};
      put('功能', MOD[t.module] || t.module);
      if (d.audio) put('音频', d.audio.name + (d.audio.dur ? `（${Math.ceil(d.audio.dur)} 秒）` : ''));
      put('账号', t.accountName);
      if (t.module === 'mv' && d.segCount > 1) put('段', `第 ${d.segIndex} 段 / 共 ${d.segCount} 段`);
      if (t.module === 'mv') put('起点', (d.start || 0) + ' 秒');
      put('时长', d.duration != null ? d.duration + ' 秒' : '');
      put('分辨率', d.res != null ? d.res + ' MP' : '');
      if (d.aspect) put('比例', d.aspect);
      if (!colab) put('Plus 高显存', d.plus ? '开' : '关');
      if (t.module !== 'inf') put('生成词优化', d.opt ? '开' + (t.model ? '（' + t.model + '）' : '') : '关');
      put('提交时间', fmtTime(t.attemptedAt || t.startedAt));
      if (genMs > 0) put('生成用时', fmtDur(genMs));
      put('远端任务 ID', t.taskId || t.promptId);
      put('文件', (t.file || t.filename || '').split(/[\\/]/).slice(-2).join('/'));
      if (t.status === 'failed') put('失败原因', t.error);
      if (colab) (t.assets || []).forEach(a => Tk.thumb(a.imageId).then(u => { if (u && !closed && mask.isConnected) pic(u, `图${a.slot + 1}`); }));
      else window.BAMFlowDB.getRhTask(t.id).then(full => {
        if (closed || !mask.isConnected) return;
        for (const a of (full && full.assets) || []) { const u = URL.createObjectURL(a.blob); urls.push(u); pic(u, `图${a.slot + 1}`); }
      }).catch(() => {});
      // 顺序：参考图 → 生成词 → 其他参数
      pageInfo.append(pics);
      text(t.optimizedPrompt ? '优化后的生成词（实际提交）' : '生成词', t.optimizedPrompt || t.originalPrompt || t.prompt);
      if (t.optimizedPrompt) text('原始生成词', t.originalPrompt);
      pageInfo.append(kv);
    } else if (dola) {
      put('平台', 'Dola');
      put('账号', t.accountName);
      put('模型', t.model);
      put('时长', t.duration || (t.durationSec ? `${t.durationSec}秒` : ''));
      put('比例', t.ratio || t.aspect);
      put('消耗额度', t.cost != null ? `${t.cost} 点` : '');
      put('上游会话 ID', t.conversationId);
      if (t.mediaInfo) {
        const m = t.mediaInfo;
        put('校验分辨率', m.width && m.height ? `${m.width}×${m.height}` : '');
        put('校验时长', m.durationSec ? `${m.durationSec} 秒` : '');
        put('校验码率', m.bitrateKbps ? `${m.bitrateKbps} kbps` : '');
        put('音轨校验', m.hasAudio ? '含音轨' : '无音轨');
      }
      put('文件', (t.file || t.filePath || '').split(/[\\/]/).slice(-2).join('/'));
      if (t.error) put('失败原因', t.error);
      const refIds = Array.isArray(t.imageIds) && t.imageIds.length ? t.imageIds : (t.imageId ? [t.imageId] : []);
      refIds.forEach((id, idx) => {
        Tk.thumb(id).then(u => { if (u && mask.isConnected) pic(u, `参考图 ${idx + 1}`); });
      });
      pageInfo.append(pics);
      text('生成词', t.prompt);
      pageInfo.append(kv);
    } else if (t.platform === 'nanobanana') {
      const s = t.settings || {};
      put('平台', 'Nano Banana');
      put('账号', t.accountName);
      put('批次', t.batchName);
      put('模型', s.model || 'Nano Banana 2.1');
      put('分辨率', s.resolution || '720');
      put('比例', s.aspect || '16:9');
      put('数量', s.count || 'x1');
      put('消耗点数', t.cost != null ? `${t.cost} 点` : (s.resolution === '720' ? '0 点' : '—'));
      put('文件', (t.file || '').split(/[\\/]/).slice(-2).join('/'));
      if (t.status === 'failed') put('失败原因', t.error);
      const refIds = Array.isArray(t.imageIds) && t.imageIds.length ? t.imageIds : [t.imageId, t.endImageId, t.image3Id, t.image4Id].filter(Boolean);
      refIds.forEach((id, idx) => {
        Tk.thumb(id).then(u => { if (u && !closed && mask.isConnected) pic(u, `图${idx + 1}`); });
      });
      pageInfo.append(pics);
      text('生成词', t.prompt);
      pageInfo.append(kv);
    } else {
      const s = t.settings || {}, fixed = (Tk.plat(t.platform) || {}).fixed || {};
      const isHeyGen = t.platform === 'heygen';
      put('账号', t.accountName || t.accountLabel);
      put('批次', t.batchName);
      put('片段', t.segmentName);
      put('模型', t.model || s.model || (isHeyGen ? (t.expressiveMotion === false ? 'tokyo_v2_2' : 'tokyo_v2_1_pde') : ''));
      if (isHeyGen) put('表情驱动', t.expressiveMotion === false ? '关' : '开');
      if (t.audioDurationSec) put('音频时长', `${Number(t.audioDurationSec).toFixed(1).replace(/\.0$/, '')} 秒`);
      put('时长', s.duration || (t.duration ? `${t.duration} 秒` : ''));
      put('参考模式', s.footage || (t.mode && t.mode !== 'standard' ? t.mode : ''));
      { const as = s.aspect || t.aspect || fixed.aspect || '9:16'; put('尺寸', (as === '16:9' ? '横屏 ' : as === '1:1' ? '方图 ' : '竖屏 ') + as); }
      put('清晰度', t.resolution || s.resolution || fixed.resolution || '720p');
      put('交付模式', t.deliveryMode);
      put('消耗点数', t.cost);
      put('提交时间', fmtTime(t.startedAt || t.createdAt));
      if (genMs > 0) put('生成用时', fmtDur(genMs));
      put('远端任务 ID', t.videoId || t.taskId);
      put('文件', (t.file || '').split(/[\\/]/).slice(-2).join('/'));
      if (t.status === 'failed') put('失败原因', t.error);
      const refIds = (Array.isArray(t.imageIds) && t.imageIds.length)
        ? t.imageIds.filter(Boolean)
        : [t.imageId || t.imageKey, t.endImageId, t.image3Id, t.image4Id].filter(Boolean);
      refIds.forEach((id, idx) => {
        const f = el('figure');
        pics.append(f);
        Tk.thumb(id).then(u => {
          if (closed || !mask.isConnected) return;
          if (!u) { f.remove(); return; }
          const im = el('img');
          im.src = u;
          f.append(im, el('figcaption', '', `图${idx + 1}`));
        }, () => {
          if (!closed && mask.isConnected) f.remove();
        });
      });
      pageInfo.append(pics);

      // 音频参考（HeyGen / Muse 视频等）
      const audioRefs = [];
      if (t.audioKey || t.audioId) {
        audioRefs.push({
          key: t.audioKey || t.audioId,
          label: t.audioName || (t.audioDurationSec ? `口播音频（${Number(t.audioDurationSec).toFixed(1).replace(/\.0$/, '')} 秒）` : '口播音频')
        });
      }
      if (Array.isArray(t.audioIds) && t.audioIds.length) {
        t.audioIds.forEach((aid, idx) => {
          if (!aid || audioRefs.some(x => x.key === aid)) return;
          const aMeta = Array.isArray(t.audios) ? t.audios[idx] : null;
          audioRefs.push({ key: aid, label: aMeta?.name || `参考音频 ${idx + 1}` });
        });
      }
      if (audioRefs.length && window.BAMFlowDB && typeof window.BAMFlowDB.getImage === 'function') {
        const audWrap = el('div', 'pv2-audios');
        audWrap.style.cssText = 'display:flex;flex-direction:column;gap:8px;margin:8px 0 12px';
        pageInfo.append(audWrap);
        for (const ar of audioRefs) {
          const row = el('div', 'pv2-audio-row');
          row.style.cssText = 'display:flex;flex-direction:column;gap:4px';
          const lbl = el('div', 'muted small', ar.label);
          const au = el('audio');
          au.controls = true;
          au.preload = 'metadata';
          au.style.cssText = 'width:100%;height:34px';
          row.append(lbl, au);
          audWrap.append(row);
          audios.push(au);
          window.BAMFlowDB.getImage(ar.key).then(rec => {
            if (closed || !mask.isConnected) return;
            let srcUrl = '';
            const blobObj = (typeof Blob !== 'undefined' && rec instanceof Blob)
              ? rec
              : (rec && typeof Blob !== 'undefined' && rec.blob instanceof Blob ? rec.blob : null);
            if (blobObj) {
              srcUrl = URL.createObjectURL(blobObj);
              urls.push(srcUrl);
            } else if (typeof rec === 'string' && rec.startsWith('data:')) {
              srcUrl = rec;
            } else if (rec && typeof rec.dataUrl === 'string' && rec.dataUrl.startsWith('data:')) {
              srcUrl = rec.dataUrl;
            }
            if (rec && typeof rec === 'object') {
              const nm = rec.name || rec.fileName || '';
              const dur = Number(rec.durationSec || t.audioDurationSec || 0);
              if (nm || dur) {
                lbl.textContent = [nm || '口播音频', dur > 0 ? `${dur.toFixed(1).replace(/\.0$/, '')} 秒` : ''].filter(Boolean).join(' · ');
              }
            }
            if (srcUrl) {
              au.src = srcUrl;
            } else {
              au.remove();
              lbl.textContent += '（音频已清理，无本地缓存）';
            }
          }).catch(() => {
            if (!closed && mask.isConnected) {
              au.remove();
              lbl.textContent += '（音频加载失败）';
            }
          });
        }
      }

      text('生成词', t.prompt);
      pageInfo.append(kv);
    }

    box.append(head, tabs, body);
    show(pageVideo);
    mask.append(box);
    mask.addEventListener('click', e => { if (e.target === mask) close(); });
    document.addEventListener('keydown', key, true);
    document.body.append(mask);
  };
  Tk.rhPreview = Tk.preview; // 旧名字
})();
