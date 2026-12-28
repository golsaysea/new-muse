/* wb-player-draw.js — Frame.io V4 Player, Hover Scrub, SoM 3-Color Vector Draw & Synced Compare */
(function initWBPlayerDraw(global) {
  'use strict';

  const COLORS = {
    red: { hex: '#ef4444', label: '红', role: '局部修错' },
    yellow: { hex: '#eab308', label: '黄', role: '运动方向' },
    green: { hex: '#22c55e', label: '绿', role: '保护锁死' }
  };
  const TOOL_NAMES = { pen: '涂鸦', box: '框选', rect: '框选', arrow: '箭头', cross: '叉' };
  const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const pad2 = (n) => String(Math.floor(Math.max(0, n))).padStart(2, '0');
  const badgeChar = (idx) => (idx >= 1 && idx <= CIRCLED.length ? CIRCLED[idx - 1] : `(${idx})`);
  const pctStr = (v) => `${Math.round(clamp(v, 0, 1) * 100)}%`;
  /* 1. SMPTE Frame-Accurate Timecode Helpers */
  function formatSMPTE(sec, fps = 30) {
    const safeFps = Math.round(fps > 0 ? fps : 30);
    const s = Number.isFinite(sec) && sec > 0 ? sec : 0;
    const totalFrames = Math.floor(s * safeFps + 1e-6);
    const ff = totalFrames % safeFps;
    const totalSec = Math.floor(totalFrames / safeFps);
    return `${pad2(Math.floor(totalSec / 3600))}:${pad2(Math.floor(totalSec / 60) % 60)}:${pad2(totalSec % 60)}:${pad2(ff)}`;
  }

  function stepFrame(videoEl, dir, fps = 30) {
    if (!videoEl) return 0;
    const safeFps = fps > 0 ? fps : 30;
    if (!videoEl.paused) videoEl.pause();
    const dur = Number.isFinite(videoEl.duration) ? videoEl.duration : 0;
    const next = clamp((videoEl.currentTime || 0) + (dir >= 0 ? 1 : -1) / safeFps, 0, dur || 1e9);
    videoEl.currentTime = next;
    return next;
  }
  /* 2. Frame.io Card Hover Red-Line Scrubbing (Single Shared Hover Video) */
  let sharedHoverVideo = null;
  let activeHoverCard = null;

  function getSharedHoverVideo() {
    if (!sharedHoverVideo) {
      const v = document.createElement('video');
      v.muted = true; v.playsInline = true; v.preload = 'auto'; v.crossOrigin = 'anonymous';
      v.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;pointer-events:none;z-index:2;background:#000;';
      sharedHoverVideo = v;
    }
    return sharedHoverVideo;
  }

  function detachSharedHoverVideo() {
    if (sharedHoverVideo) {
      try { sharedHoverVideo.pause(); } catch (_) {}
      if (sharedHoverVideo.parentNode) sharedHoverVideo.parentNode.removeChild(sharedHoverVideo);
    }
    activeHoverCard = null;
  }

  function attachHoverScrub(cardPosterEl, opts = {}) {
    if (!cardPosterEl) {
      const noop = () => {};
      noop.update = () => {};
      return noop;
    }
    const sanitizeSpriteUrl = (u) => {
      const s = String(u || '').trim();
      if (!/^(https?:|data:image\/|blob:)/i.test(s)) return '';
      return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]/g, '');
    };
    let cols = opts.spriteCols || 5, rows = opts.spriteRows || 5, totalCells = cols * rows;
    const fps = opts.fps || 30;
    let spriteUrl = sanitizeSpriteUrl(opts.spriteUrl), videoUrl = opts.videoUrl || '';
    const resolveVideoUrl = typeof opts.resolveVideoUrl === 'function' ? opts.resolveVideoUrl : null;
    let dur = Number(opts.duration) || 0, spriteLayer = null, hoverTimer = null, lastSeekAt = 0, pendingPct = 0;
    const lineEl = cardPosterEl.querySelector('.wb-hover-scrub');
    const timeEl = cardPosterEl.querySelector('.wb-hover-time');

    const seekSharedVideo = (pct, force = false) => {
      if (!sharedHoverVideo || activeHoverCard !== cardPosterEl) return;
      const d = Number.isFinite(sharedHoverVideo.duration) && sharedHoverVideo.duration > 0 ? sharedHoverVideo.duration : dur;
      if (!d) return;
      dur = d;
      if (timeEl) {
        timeEl.textContent = formatSMPTE(pct * d, fps);
        timeEl.style.opacity = '1';
      }
      const now = performance.now();
      if (!force && now - lastSeekAt < 55) return;
      lastSeekAt = now;
      const target = clamp(pct * d, 0, Math.max(0, d - 0.04));
      if (typeof sharedHoverVideo.fastSeek === 'function') {
        try { sharedHoverVideo.fastSeek(target); } catch (_) { sharedHoverVideo.currentTime = target; }
      } else { sharedHoverVideo.currentTime = target; }
    };

    const ensureSpriteLayer = () => {
      const safeUrl = sanitizeSpriteUrl(spriteUrl);
      if (!safeUrl) return;
      if (!spriteLayer) {
        spriteLayer = document.createElement('div');
        spriteLayer.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:2;background-repeat:no-repeat;display:none;';
        cardPosterEl.appendChild(spriteLayer);
      }
      spriteLayer.style.backgroundImage = `url("${safeUrl}")`;
      spriteLayer.style.backgroundSize = `${cols * 100}% ${rows * 100}%`;
    };

    const onMove = (e) => {
      const rect = cardPosterEl.getBoundingClientRect();
      if (!rect.width) return;
      const pct = clamp((e.clientX - rect.left) / rect.width, 0, 1);
      pendingPct = pct;
      if (lineEl) { lineEl.style.left = `${(pct * 100).toFixed(2)}%`; lineEl.style.opacity = '1'; }
      if (timeEl) {
        const refDur = (activeHoverCard === cardPosterEl && sharedHoverVideo && Number.isFinite(sharedHoverVideo.duration))
          ? sharedHoverVideo.duration : dur;
        timeEl.textContent = formatSMPTE(pct * (refDur || 0), fps);
        timeEl.style.opacity = '1';
      }
      if (spriteUrl) {
        ensureSpriteLayer();
        const idx = clamp(Math.floor(pct * totalCells), 0, totalCells - 1);
        const xPct = cols > 1 ? ((idx % cols) / (cols - 1)) * 100 : 0;
        const yPct = rows > 1 ? (Math.floor(idx / cols) / (rows - 1)) * 100 : 0;
        spriteLayer.style.backgroundPosition = `${xPct}% ${yPct}%`;
        spriteLayer.style.display = 'block';
      } else {
        const targetUrl = (resolveVideoUrl && resolveVideoUrl()) || videoUrl;
        if (!targetUrl) return;
        if (activeHoverCard === cardPosterEl) { seekSharedVideo(pct); }
        else if (!hoverTimer) {
          hoverTimer = setTimeout(() => {
            hoverTimer = null;
            const latestUrl = (resolveVideoUrl && resolveVideoUrl()) || videoUrl;
            if (!latestUrl) return;
            const v = getSharedHoverVideo();
            if (activeHoverCard && activeHoverCard !== cardPosterEl) detachSharedHoverVideo();
            activeHoverCard = cardPosterEl;
            v.onloadedmetadata = () => {
              if (activeHoverCard === cardPosterEl) seekSharedVideo(pendingPct, true);
            };
            if (v.src !== latestUrl) { v.src = latestUrl; v.load(); }
            cardPosterEl.appendChild(v);
            if (v.readyState >= 1) seekSharedVideo(pendingPct, true);
          }, 120);
        }
      }
    };

    const onLeave = () => {
      if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null; }
      if (lineEl) lineEl.style.opacity = '0';
      if (timeEl) timeEl.style.opacity = '0';
      if (spriteLayer) spriteLayer.style.display = 'none';
      if (activeHoverCard === cardPosterEl) detachSharedHoverVideo();
    };

    cardPosterEl.addEventListener('pointermove', onMove);
    cardPosterEl.addEventListener('pointerleave', onLeave);
    const cleanup = () => {
      onLeave();
      cardPosterEl.removeEventListener('pointermove', onMove);
      cardPosterEl.removeEventListener('pointerleave', onLeave);
      if (spriteLayer && spriteLayer.parentNode) spriteLayer.parentNode.removeChild(spriteLayer);
    };
    cleanup.update = (patch = {}) => {
      if (patch.spriteCols) cols = patch.spriteCols;
      if (patch.spriteRows) rows = patch.spriteRows;
      totalCells = cols * rows;
      if (Number(patch.duration) > 0) dur = Number(patch.duration);
      if (patch.videoUrl) videoUrl = patch.videoUrl;
      if (patch.spriteUrl) {
        const safeUrl = sanitizeSpriteUrl(patch.spriteUrl);
        if (safeUrl) {
          spriteUrl = safeUrl;
          if (spriteLayer) ensureSpriteLayer();
          if (activeHoverCard === cardPosterEl) detachSharedHoverVideo();
        }
      }
    };
    return cleanup;
  }
  /* 3. Set-of-Mark (SoM) 3-Color AI Vector Drawing Engine */
  function renderShapesToCtx(ctx, w, h, shapes) {
    if (!ctx || !shapes || !shapes.length) return;
    const lw = Math.max(2.5, Math.min(w, h) * 0.0055);
    ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    shapes.forEach((s, i) => {
      const idx = s.index || (i + 1), col = (COLORS[s.color] || COLORS.red).hex;
      ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = lw;
      let bx = 0, by = 0;
      if (s.tool === 'pen' && Array.isArray(s.points) && s.points.length) {
        bx = s.points[0].x * w; by = s.points[0].y * h;
        ctx.beginPath(); ctx.moveTo(bx, by);
        for (let k = 1; k < s.points.length; k++) ctx.lineTo(s.points[k].x * w, s.points[k].y * h);
        ctx.stroke();
      } else if (s.tool === 'box' || s.tool === 'rect') {
        const x1 = s.x1 * w, y1 = s.y1 * h, x2 = s.x2 * w, y2 = s.y2 * h;
        bx = Math.min(x1, x2); by = Math.min(y1, y2);
        ctx.strokeRect(bx, by, Math.abs(x2 - x1), Math.abs(y2 - y1));
      } else if (s.tool === 'arrow') {
        const x1 = s.x1 * w, y1 = s.y1 * h, x2 = s.x2 * w, y2 = s.y2 * h;
        bx = x1; by = y1;
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
        const ang = Math.atan2(y2 - y1, x2 - x1), head = Math.max(12, lw * 4.2);
        ctx.beginPath(); ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - head * Math.cos(ang - 0.45), y2 - head * Math.sin(ang - 0.45));
        ctx.lineTo(x2 - head * Math.cos(ang + 0.45), y2 - head * Math.sin(ang + 0.45));
        ctx.closePath(); ctx.fill();
      } else if (s.tool === 'cross') {
        const x1 = s.x1 * w, y1 = s.y1 * h, x2 = s.x2 * w, y2 = s.y2 * h;
        bx = Math.min(x1, x2); by = Math.min(y1, y2);
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
        ctx.moveTo(x2, y1); ctx.lineTo(x1, y2); ctx.stroke();
      }
      const r = Math.max(12, Math.min(w, h) * 0.024);
      const cx = clamp(bx, r + 2, w - r - 2), cy = clamp(by, r + 2, h - r - 2);
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = col; ctx.fill();
      ctx.lineWidth = Math.max(2, lw * 0.6); ctx.strokeStyle = '#ffffff'; ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.font = `700 ${Math.round(r * 1.25)}px system-ui, -apple-system, sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(idx), cx, cy + 0.5);
    });
    ctx.restore();
  }

  const round1 = (v) => Math.round(clamp(v, 0, 1) * 1000) / 10;

  function buildAnnotations(shapes) {
    return (shapes || []).map((s, i) => {
      const idx = s.index || (i + 1);
      const c = COLORS[s.color] || COLORS.red;
      let xPct = 0, yPct = 0, wPct = 0, hPct = 0;
      if (s.tool === 'pen' && Array.isArray(s.points) && s.points.length) {
        let minX = 1, minY = 1, maxX = 0, maxY = 0;
        for (const p of s.points) {
          if (p.x < minX) minX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.x > maxX) maxX = p.x;
          if (p.y > maxY) maxY = p.y;
        }
        xPct = round1(minX); yPct = round1(minY);
        wPct = round1(Math.max(0, maxX - minX)); hPct = round1(Math.max(0, maxY - minY));
      } else if (s.tool === 'arrow') {
        const x1 = clamp(s.x1 || 0, 0, 1), y1 = clamp(s.y1 || 0, 0, 1);
        const x2 = clamp(s.x2 || 0, 0, 1), y2 = clamp(s.y2 || 0, 0, 1);
        xPct = round1(Math.min(x1, x2)); yPct = round1(Math.min(y1, y2));
        wPct = round1(Math.abs(x2 - x1)); hPct = round1(Math.abs(y2 - y1));
      } else {
        const x1 = clamp(s.x1 || 0, 0, 1), y1 = clamp(s.y1 || 0, 0, 1);
        const x2 = clamp(s.x2 || 0, 0, 1), y2 = clamp(s.y2 || 0, 0, 1);
        xPct = round1(Math.min(x1, x2)); yPct = round1(Math.min(y1, y2));
        wPct = round1(Math.abs(x2 - x1)); hPct = round1(Math.abs(y2 - y1));
      }
      return {
        index: idx,
        badge: badgeChar(idx),
        tool: s.tool || 'box',
        color: s.color || 'red',
        colorLabel: c.label,
        xPct,
        yPct,
        wPct,
        hPct
      };
    });
  }

  function buildLegendLines(shapes) {
    const anns = buildAnnotations(shapes);
    return (shapes || []).map((s, i) => {
      const a = anns[i] || { index: i + 1, badge: badgeChar(i + 1), xPct: 0, yPct: 0, wPct: 0, hPct: 0 };
      const c = COLORS[s.color] || COLORS.red, tName = TOOL_NAMES[s.tool] || '标记';
      const coord = s.tool === 'arrow'
        ? `(${pctStr(s.x1)},${pctStr(s.y1)} -> ${pctStr(s.x2)},${pctStr(s.y2)} | x:${a.xPct}%,y:${a.yPct}%,w:${a.wPct}%,h:${a.hPct}%)`
        : `(x:${a.xPct}%,y:${a.yPct}%,w:${a.wPct}%,h:${a.hPct}%)`;
      return `${a.badge} [${c.label}${tName} · ${coord}]`;
    });
  }

  function createDrawingBoard(canvasEl, videoEl, onChange, extraOpts) {
    const opts = (onChange && typeof onChange === 'object')
      ? onChange
      : (extraOpts && typeof extraOpts === 'object' ? extraOpts : {});
    const changeCb = typeof onChange === 'function' ? onChange : opts.onChange;
    const onStageClick = typeof opts.onStageClick === 'function' ? opts.onStageClick : null;
    const onDrawStart = typeof opts.onDrawStart === 'function' ? opts.onDrawStart : null;
    let tool = 'box', color = 'red', visible = true, shapes = [], activeShape = null;
    let pointerActive = false, dragging = false, sx = 0, sy = 0, downPt = null;
    const getShapes = () => shapes.map((s, i) => ({
      ...s, index: i + 1, points: s.points ? s.points.map((p) => ({ x: p.x, y: p.y })) : undefined
    }));
    const emit = () => { if (typeof changeCb === 'function') changeCb(getShapes()); };
    const redraw = () => {
      if (!canvasEl) return;
      const ctx = canvasEl.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
      if (!visible) return;
      renderShapesToCtx(ctx, canvasEl.width, canvasEl.height, activeShape ? shapes.concat([activeShape]) : shapes);
    };
    const resize = () => {
      if (!canvasEl) return;
      const rect = (videoEl || canvasEl).getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width)), h = Math.max(1, Math.round(rect.height));
      if (canvasEl.width !== w || canvasEl.height !== h) { canvasEl.width = w; canvasEl.height = h; }
      redraw();
    };
    const normPt = (e) => {
      const rect = canvasEl.getBoundingClientRect();
      return { x: clamp((e.clientX - rect.left) / (rect.width || 1), 0, 1), y: clamp((e.clientY - rect.top) / (rect.height || 1), 0, 1) };
    };
    const onDown = (e) => {
      if (e.button !== 0) return;
      pointerActive = true;
      dragging = false;
      sx = e.clientX || 0;
      sy = e.clientY || 0;
      downPt = (tool === 'select' || !visible) ? null : normPt(e);
      try { canvasEl.setPointerCapture?.(e.pointerId); } catch (_) {}
    };
    const onMove = (e) => {
      if (!pointerActive) return;
      if (!dragging) {
        if (Math.hypot((e.clientX || 0) - sx, (e.clientY || 0) - sy) < 6) return;
        dragging = true;
        if (tool === 'select' || !visible || !downPt) return;
        if (onDrawStart) onDrawStart(e);
        else if (videoEl && !videoEl.paused) videoEl.pause();
        resize();
        const nextIdx = shapes.length + 1;
        activeShape = tool === 'pen'
          ? { tool, color, index: nextIdx, points: [downPt] }
          : { tool, color, index: nextIdx, x1: downPt.x, y1: downPt.y, x2: downPt.x, y2: downPt.y };
      }
      if (!activeShape) return;
      const p = normPt(e);
      if (activeShape.tool === 'pen') activeShape.points.push(p);
      else { activeShape.x2 = p.x; activeShape.y2 = p.y; }
      redraw();
    };
    const onUp = (e) => {
      if (!pointerActive) return;
      pointerActive = false;
      try { canvasEl.releasePointerCapture?.(e.pointerId); } catch (_) {}
      if (!dragging) {
        activeShape = null;
        redraw();
        if (onStageClick) onStageClick(e);
        return;
      }
      if (!activeShape) return;
      const s = activeShape; activeShape = null;
      const valid = s.tool === 'pen' ? s.points.length >= 2 : Math.hypot(s.x2 - s.x1, s.y2 - s.y1) > 0.008;
      if (valid) { shapes.push(s); emit(); }
      redraw();
    };
    if (canvasEl) {
      canvasEl.style.pointerEvents = 'auto';
      canvasEl.addEventListener('pointerdown', onDown);
      canvasEl.addEventListener('pointermove', onMove);
      canvasEl.addEventListener('pointerup', onUp);
      canvasEl.addEventListener('pointercancel', onUp);
    }
    return {
      getTool() { return tool; },
      setTool(t) { tool = t || 'box'; if (canvasEl) canvasEl.style.pointerEvents = tool === 'select' ? 'none' : 'auto'; },
      setColor(c) { if (COLORS[c]) color = c; },
      undo() { if (shapes.length) { shapes.pop(); redraw(); emit(); } },
      clear() { if (shapes.length) { shapes = []; redraw(); emit(); } },
      setVisible(b) { visible = Boolean(b); redraw(); },
      getShapes,
      setShapes(arr) { shapes = Array.isArray(arr) ? arr.map((s, i) => ({ ...s, index: i + 1 })) : []; redraw(); },
      resize,
      exportDualForAI: (frameCode) => exportDualForAI(videoEl, getShapes(), frameCode)
    };
  }

  function exportDualForAI(videoEl, shapes, frameCode = '00:00:00:00') {
    const vw = (videoEl && videoEl.videoWidth) || 720, vh = (videoEl && videoEl.videoHeight) || 1280;
    const scale = Math.min(1, 720 / vh), fw = Math.max(1, Math.round(vw * scale)), fh = Math.max(1, Math.round(vh * scale)), gap = 8;
    const out = document.createElement('canvas');
    out.width = fw * 2 + gap; out.height = fh;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#0b0d12'; ctx.fillRect(0, 0, out.width, out.height);
    if (videoEl && videoEl.readyState >= 2) {
      ctx.drawImage(videoEl, 0, 0, fw, fh);
      ctx.drawImage(videoEl, fw + gap, 0, fw, fh);
    }
    ctx.save(); ctx.translate(fw + gap, 0); renderShapesToCtx(ctx, fw, fh, shapes || []); ctx.restore();
    const drawLabel = (text, x) => {
      ctx.save(); ctx.font = '700 16px system-ui, -apple-system, sans-serif';
      ctx.fillStyle = 'rgba(0,0,0,0.72)'; ctx.fillRect(x + 10, 10, ctx.measureText(text).width + 18, 28);
      ctx.fillStyle = '#ffffff'; ctx.textBaseline = 'middle'; ctx.fillText(text, x + 19, 24); ctx.restore();
    };
    drawLabel(`原帧 ${frameCode}`, 0);
    drawLabel(`标注帧 ${frameCode}`, fw + gap);
    const legendLines = buildLegendLines(shapes || []);
    const annotations = buildAnnotations(shapes || []);
    return { dataUrl: out.toDataURL('image/jpeg', 0.86), legendLines, legendText: legendLines.join('\n'), annotations };
  }
  /* 4. Side-by-Side Synced Version Comparison */
  function bindSyncedCompare(leftVideo, rightVideo, isComparingFn) {
    if (!leftVideo || !rightVideo) return () => {};
    let syncing = false;
    const active = () => (typeof isComparingFn === 'function' ? Boolean(isComparingFn()) : true);
    const guard = (fn) => {
      if (syncing || !active()) return;
      syncing = true;
      try { fn(); } finally { setTimeout(() => { syncing = false; }, 30); }
    };
    const cleanups = [];
    [[leftVideo, rightVideo], [rightVideo, leftVideo]].forEach(([src, dst]) => {
      const onPlay = () => guard(() => {
        if (Math.abs(dst.currentTime - src.currentTime) > 0.06) dst.currentTime = src.currentTime;
        if (dst.paused) dst.play().catch(() => {});
      });
      const onPause = () => guard(() => { if (!dst.paused) dst.pause(); });
      const onSeek = () => guard(() => { if (Math.abs(dst.currentTime - src.currentTime) > 0.04) dst.currentTime = src.currentTime; });
      const onRate = () => guard(() => { if (dst.playbackRate !== src.playbackRate) dst.playbackRate = src.playbackRate; });
      src.addEventListener('play', onPlay); src.addEventListener('pause', onPause);
      src.addEventListener('seeking', onSeek); src.addEventListener('ratechange', onRate);
      cleanups.push(() => {
        src.removeEventListener('play', onPlay); src.removeEventListener('pause', onPause);
        src.removeEventListener('seeking', onSeek); src.removeEventListener('ratechange', onRate);
      });
    });
    return () => cleanups.forEach((fn) => fn());
  }
  global.WBPlayerDraw = {
    COLORS, formatSMPTE, stepFrame, attachHoverScrub, detachSharedHoverVideo,
    create: opts => createDrawingBoard(opts?.canvasEl || opts?.canvas, opts?.videoEl || opts?.video, opts?.onChange, opts),
    createDrawingBoard, exportDualForAI, buildAnnotations, buildLegendLines, bindSyncedCompare
  };
})(globalThis);
