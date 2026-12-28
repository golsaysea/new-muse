/* One phase of a single Flow submission, chosen by window.__bamSubmitOpts.phase.
 *  prepare: settings → first-frame image → prompt → verify everything.
 *  click:   re-verify, then click the generate button exactly once.
 *  status:  report generation progress and video sources on the page.
 * The background script decides when to run each phase; no phase retries a click. */
(async () => {
  'use strict';
  const L = window.__bamFlowLib, o = window.__bamSubmitOpts || {};
  const RIGHTS = 'Flow 弹出了“此图片的使用权”确认窗口，要在这个账号里手动点一次“我同意”';
  const ONB = 'Flow 弹出了“体验并参与塑造 AI 创意工具”窗口，要在这个账号里手动点一次“下一步”';
  if (!L) return { ok: false, error: '页面助手未加载' };
  if (['credits', 'createProject', 'prepare', 'probePaid'].includes(o.phase) && L.onboardingDialog()) await L.dismissOnboarding();
  if (['credits', 'createProject', 'prepare', 'probePaid'].includes(o.phase) && L.changeLogDialog()) await L.closeChangeLog(); // “Introducing Omni 1.2!”这类更新说明窗口
  if (o.autoOnb !== false && o.phase === 'prepare' && L.rightsDialog()) await L.acceptRights();
  if (o.phase === 'probePaid') return L.probePaidModel();
  if (o.phase === 'renameProject') return L.renameProject(o.title || '');
  if (o.phase === 'status') {
    const btn = L.generateButton();
    const btnHasSpinner = !!(btn && (btn.querySelector('mat-spinner, mat-progress-spinner, [role="progressbar"]') || btn.closest('flow-generate-icon-button')?.querySelector('mat-spinner, mat-progress-spinner')));
    const btnReady = L.buttonReady(btn);
    const hasPromptText = !!L.clean(L.editor()?.textContent);
    return { ok: true, ...L.mediaState(), unusual: L.unusualActivity(), btnHasSpinner, btnReady, hasPromptText };
  }
  if (o.phase === 'credits') {
    const c = L.pageKind() === 'signedOut' ? { ok: false, error: '未登录' } : await L.readCredits();
    if (L.onboardingDialog()) await L.dismissOnboarding();
    return { kind: L.pageKind(), ...c };
  }
  if (o.phase === 'createProject') {
    const r = await L.createProject();
    if (L.onboardingDialog()) await L.dismissOnboarding();
    return { kind: L.pageKind(), ...r };
  }
  if (o.phase === 'snapshot') return L.snapshot();
  if (o.phase === 'reset') return L.clearPromptBox();
  if (o.phase === 'signedUrls') return L.signedUrls(o.ids || []);
  if (o.phase === 'mediaDownload') return L.mediaDownload(o.mediaId, o.resolution);
  if (o.phase === 'tileDownload') return L.tileDownload(o.ids || [], !!o.strict, o.resolution);

  // Works for Chinese and English UIs: "视频 · 720p · 8 秒 crop_9_16 x1" / "Video · 720p · 8s crop_9_16 x1".
  // 2026-12-15: Veo 3.1 - Lite now also displays 4/6/8 秒 toggles and summary "视频 · 720p · 8 秒 crop_16_9 x1" (still no resolution toggle in settings).
  const expectSummary = s => {
    const t = s.replace(/\s+/g, '').toLowerCase(), isVeo = /^veo/i.test(o.settings?.model || '');
    const sec = (o.settings?.duration || '').match(/\d+/)?.[0];
    const wantAspectIcon = o.settings?.aspect === '16:9' ? 'crop_16_9' : (o.settings?.aspect === '9:16' ? 'crop_9_16' : '');
    const aspectOk = !wantAspectIcon || !t.includes('crop_') || t.includes(wantAspectIcon);
    const secOk = !sec || !(/(秒|\d+s\b)/.test(t)) || new RegExp(`(^|\\D)${sec}(秒|s)`).test(t) || (isVeo && /(^|\D)8(秒|s)/.test(t));
    return /(视频|video|影片|動画|動畫|视讯|ビデオ)/.test(t)
      && (isVeo || !o.settings.resolution || t.includes(o.settings.resolution.toLowerCase()))
      && secOk
      && aspectOk
      && (!o.settings.count || t.includes(o.settings.count.toLowerCase()));
  };

  const buildImages = () => {
    if (Array.isArray(o.images) && o.images.length) return o.images.filter(x => x && x.base64).slice(0, 4);
    return [o.image, o.endImage, ...(o.extraImages || [])].filter(x => x && x.base64).slice(0, 4);
  };

  // Fast prepare: same steps as the plugin "Flow批量生成" (mode, ratio, count, duration, model, upload, place picture, prompt),
  // then the SAME checks as the click path (settings summary, picture visible, prompt text). Throws → caller falls back.
  async function fastPrepare(R, allImages) {
    const s = o.settings || {}, refs = s.footage === '素材' || allImages.length >= 3;
    const mode = refs ? 'VIDEO_REFERENCES' : 'VIDEO_FRAMES', sec = parseInt(s.duration, 10) || 8;
    // Flow 内部的模型 id 和清晰度编号（2026-11-07 在设置面板实测：720p = 1，360p = 4）。
    const MODEL_ID = { 'Omni 1.2 Flash': 'macaron_cookie', 'Omni 1.1 Flash': 'abra', 'Veo 3.1 - Lite': 'veo_3_1_lite', 'Veo 3.1 - Fast': 'veo_3_1_fast', 'Veo 3.1 - Quality': 'veo_3_1_quality' };
    const RES_ID = { '720p': 1, '360p': 4 }, omni = /^Omni/i.test(s.model || 'Omni');
    const F = R.fastSteps = [];
    const step = async (name, op, args, ms) => { const v = await L.fast(op, args, ms); F.push(name + '=' + JSON.stringify(v)); return v; };
    await step('清空', 'clear');
    // 先换模型再设模式(帧/素材)、比例、清晰度和时长：换模型时 Flow 会把模式改回「素材」并重置时长。
    if (s.model && !MODEL_ID[s.model]) throw Error('不认识的模型：' + s.model);
    if (MODEL_ID[s.model]) await step('模型', 'model', MODEL_ID[s.model]);
    await step('模式', 'mode', mode);
    await step('比例', 'aspect', s.aspect === '16:9' ? 'LANDSCAPE' : 'PORTRAIT');
    await step('数量', 'count', parseInt(String(s.count || 'x1').replace(/\D/g, ''), 10) || 1);
    if (omni && RES_ID[s.resolution]) {
      try { await step('清晰度', 'resolution', RES_ID[s.resolution]); }
      catch (e) { const r = await L.applySettings({ resolution: s.resolution }); F.push('清晰度(点选)=' + JSON.stringify(r.ok)); if (!r.ok) throw e; }
    }
    try { await step('时长', 'duration', sec); }
    catch (e) {
      if (omni) throw e;
      const r = await L.applySettings({ duration: s.duration || `${sec}秒` });
      F.push('时长(点选)=' + JSON.stringify(r.ok));
      if (!r.ok) throw e;
    }
    for (let idx = 0; idx < allImages.length; idx++) {
      const imgObj = allImages[idx];
      const tag = `图${idx + 1}`;
      const pic = await step(`上传${tag}`, 'upload', imgObj, 120000);
      const slot = refs ? 'REFERENCE' : (idx === 0 ? 'FIRST_FRAME' : 'LAST_FRAME');
      try { await step(`放${tag}`, 'place', { id: pic.id, slot }, 90000); }
      catch (e) { if (e && e.rights) throw e; if (!(await L.waitFor(() => L.slotImagesCount() >= idx + 1, 4000, 200))) throw e; F.push(`放${tag}=页面上已显示`); }
    }
    await step('写词', 'prompt', o.prompt);
    await L.sleep(800);
    // Model and price can only be seen in the settings panel: verify strictly and close panel.
    if (typeof L.verifyModelAndCost === 'function') {
      const mv = await L.verifyModelAndCost(s.model || '');
      if (s.model && !mv.ok) throw Error(`设置面板里模型不匹配（目标「${s.model}」，实际「${mv.actualModel || '未知'}」）`);
      R.settings = { ok: true, cost: mv.cost ?? (o.cost ?? null), fast: true };
    } else {
      if (!(await L.openSettings())) throw Error('设置面板打不开，无法核对模型和点数');
      const panel = L.clean(L.settingsPanel()?.textContent), squash = t => String(t || '').replace(/\s+/g, '').toLowerCase();
      await L.closeOverlays();
      if (s.model && !squash(panel).includes(squash(s.model))) throw Error('设置面板里不是 ' + s.model + '：' + panel.slice(0, 80));
      const m = panel.match(/(?:消耗|use|uses)\s*(\d+)\s*个?\s*(?:点数|點數|credits?)/i);
      R.settings = { ok: true, cost: m ? Number(m[1]) : (o.cost ?? null), fast: true };
    }
    if (o.maxCost && R.settings.cost != null && R.settings.cost > o.maxCost) throw Error(`消耗 ${R.settings.cost} 点，超过上限 ${o.maxCost}`);
    const sum = L.clean(L.settingsTrigger()?.textContent);
    if (!expectSummary(sum)) throw Error('设置摘要不对：' + sum);
    if (allImages.length > 0 && !(await L.waitFor(() => L.slotImagesCount() >= allImages.length, 6000, 200))) throw Error(`页面上放入的图片不足 ${allImages.length} 张`);
    const bare = t => String(t || '').replace(/\s+/g, '');
    if (bare(L.editor()?.textContent) !== bare(o.prompt)) throw Error('页面上的生成词和要写的不一致');
  }

  if (o.phase === 'prepare') {
    const R = { ok: false };
    const allImages = buildImages();
    const requireZeroCost = !!(o.settings && o.settings.requireZeroCost === true);
    if (allImages.length >= 3 && o.settings) o.settings = { ...o.settings, footage: '素材' };
    if (o.settings && o.settings.resolution) {
      const rr = String(o.settings.resolution).trim().toLowerCase();
      o.settings = { ...o.settings, resolution: rr === '360' || rr === '360p' ? '360p' : '720p' };
    }
    if (requireZeroCost) {
      const veoDur = o.settings.footage === '素材' ? '8秒' : (o.settings.duration || '8秒');
      o.settings = {
        ...o.settings,
        mode: '视频',
        model: 'Veo 3.1 - Lite [Lower Priority]',
        resolution: '',
        duration: veoDur,
        count: o.settings.count || 'x1',
        requireZeroCost: true
      };
    } else if (o.settings && /^Omni\s*1\.1\b|^abra$/i.test(String(o.settings.model || '').trim())) {
      o.settings = { ...o.settings, model: 'Omni 1.2 Flash' };
      if (o.maxCost && o.maxCost < 34) o.maxCost = 34;
    } else if (o.settings && /^Veo/i.test(o.settings.model || '')) {
      const veoDur = o.settings.footage === '素材' ? '8秒' : (o.settings.duration || '8秒');
      o.settings = { ...o.settings, resolution: '', duration: veoDur }; // Veo 面板无清晰度按钮，帧模式支持 4/6/8 秒，素材模式固定 8 秒
    }
    if (!/\/project\//.test(location.pathname)) { R.error = '当前标签不是 Flow 项目编辑页'; return R; }
    if (L.unusualActivity()) { R.error = '页面出现“异常活动”提示，已停止'; return R; }
    if (L.onboardingDialog()) { R.error = ONB; R.needsHuman = true; return R; }
    if (L.rightsDialog()) { R.error = RIGHTS; R.needsHuman = true; R.human = 'rights'; return R; }
    await L.closeOverlays();
    // FIRST turn Agent (智能体) mode off: it replaces the settings panel and the prompt box with different ones.
    R.agent = await L.disableAgent();
    if (!R.agent.ok && L.onboardingDialog()) await L.dismissOnboarding().then(async () => { R.agent = await L.disableAgent(); });
    if (!R.agent.ok) {
      // Usually not Agent mode at all: a new account's "您的数据和 Google Flow / 隐私权政策" window covers the page.
      if (L.onboardingDialog()) { R.error = 'Flow 的“隐私权政策”窗口挡住了页面，没能自动关掉，需要手动点一次'; R.needsHuman = true; R.human = 'onboarding'; return R; }
      R.error = 'Agent 模式无法关闭（它会换成另一个没有视频选项的设置面板）'; return R;
    }
    // Leftovers from the previous task (reference chips, frame slots, prompt) are cleared first.
    if (L.slotImagesCount() > 0 || L.clean(L.editor()?.textContent)) { R.reset = await L.clearPromptBox(); if (!R.reset.ok) { R.error = '清除上一条任务的残留失败（图片或生成词）'; return R; } }
    const isAgentActive = () => {
      const p = L.q('flow-agent-panel');
      if (p && L.visible(p)) return true;
      const ap = L.q('flow-creative-agent-prompt-box');
      if (ap && L.visible(ap)) return true;
      const c = L.q('flow-agent-mode-switch, flow-agent-mode-toggle-chip');
      if (!c) return false;
      const b = L.q('button', c) || c;
      const icon = L.clean(L.q('mat-icon', b)?.textContent);
      if (icon === 'spark_off') return false;
      return c.classList.contains('checked') || b.classList.contains('checked') || b.classList.contains('agent-mode-chip-checked')
        || b.getAttribute('aria-pressed') === 'true' || b.getAttribute('aria-checked') === 'true'
        || b.getAttribute('aria-selected') === 'true' || b.getAttribute('data-state') === 'on'
        || icon === 'spark';
    };
    // Fast mode first (Flow's own page objects, no clicking); on any problem fall back to clicking the page.
    // Guardrail Layer 2: when requireZeroCost === true, NEVER use fastPrepare model id mapping!
    R.path = 'dom';
    if (!requireZeroCost && o.fastMode !== false && await L.fastReady()) {
      try { await fastPrepare(R, allImages); R.path = 'fast'; }
      catch (e) {
        if (e && e.rights || L.rightsDialog()) { R.error = RIGHTS; R.needsHuman = true; R.human = 'rights'; return R; } // do not click around under a window that needs a person
        if (isAgentActive()) {
          R.agentRetry = await L.disableAgent();
          if (R.agentRetry?.ok && await L.fastReady()) {
            try { await fastPrepare(R, allImages); R.path = 'fast'; }
            catch (e2) { e = e2; }
          }
        }
        if (R.path !== 'fast') {
          R.fastError = String(e && e.message || e);
          if (L.slotImagesCount() > 0 || L.clean(L.editor()?.textContent)) { R.reset = await L.clearPromptBox(); if (!R.reset.ok) { R.error = '快速模式失败（' + R.fastError + '），清除后改用点页面也失败'; return R; } }
        }
      }
    } else if (!requireZeroCost) {
      R.fastError = '页面钩子没装上';
    }
    // Release build: pictures are only put in by direct control; clicking the page is kept in the local test build only.
    if (!requireZeroCost && R.path === 'dom' && o.fastOnly) { R.error = '直接控制上传没成功（' + R.fastError + '）'; return R; }
    if (R.path === 'dom') {
      if (requireZeroCost) {
        R.settings = await L.applyPaidSettings(o.settings);
        if (!R.settings.ok && isAgentActive()) {
          R.agentRetry = await L.disableAgent();
          if (R.agentRetry?.ok) R.settings = await L.applyPaidSettings(o.settings);
        }
        if (!R.settings.ok) {
          R.code = R.settings.code || 'zero_cost_guard_abort';
          R.cost = R.settings.cost ?? null;
          R.actualModel = R.settings.actualModel || '';
          R.options = R.settings.options || [];
          R.error = R.settings.failed || R.settings.error || '0 点付费通道参数设置失败';
          return R;
        }
      } else {
        R.settings = await L.applySettings(o.settings);
        if (!R.settings.ok && isAgentActive()) {
          R.agentRetry = await L.disableAgent();
          if (R.agentRetry?.ok) R.settings = await L.applySettings(o.settings);
        }
        if (!R.settings.ok) { R.error = '参数没有全部设置成功：' + (R.settings.failed || '原因未知'); return R; }
        if (o.maxCost && R.settings.cost != null && R.settings.cost > o.maxCost) { R.error = `消耗 ${R.settings.cost} 点，超过上限 ${o.maxCost}`; return R; }
      }
      R.images = [];
      for (let idx = 0; idx < allImages.length; idx++) {
        const imgObj = allImages[idx];
        const bin = atob(imgObj.base64), bytes = new Uint8Array(bin.length);
        for (let bi = 0; bi < bin.length; bi++) bytes[bi] = bin.charCodeAt(bi);
        const res = await L.attachSlotImage(bytes, imgObj.name, imgObj.type, idx, o.settings?.footage || '');
        R.images.push(res);
        if (idx === 0) R.image = res;
        if (idx === 1) R.endImage = res;
        if (!res.ok) {
          if (L.rightsDialog()) { R.error = RIGHTS; R.needsHuman = true; R.human = 'rights'; return R; }
          R.error = `图${idx + 1}图片：` + res.error;
          return R;
        }
      }
      R.prompt = await L.writePrompt(o.prompt);
      if (!R.prompt.ok && L.onboardingDialog()) { R.error = ONB; R.needsHuman = true; return R; }
      if (!R.prompt.ok) { R.error = '生成词写入后读回不一致（写入：' + String(R.prompt.got || '').slice(0, 60) + '）'; return R; }
      // Double-lock: re-open settings panel AFTER attaching images & writing prompt!
      if (requireZeroCost) {
        const zv = await L.verifyModelAndZeroCost();
        R.modelVerified = zv;
        if (!zv.ok) {
          R.code = zv.code || 'zero_cost_guard_abort';
          R.cost = zv.cost ?? null;
          R.actualModel = zv.actualModel || '';
          R.error = zv.error || '0 点护栏拦截：提交前复核未确认 0 点消耗，已终止提交';
          return R;
        }
        R.settings.cost = 0;
      } else if (o.settings?.model && typeof L.verifyModelAndCost === 'function') {
        let mv = await L.verifyModelAndCost(o.settings.model);
        if (!mv.ok) {
          const retrySet = await L.applySettings(o.settings);
          if (retrySet.ok) mv = await L.verifyModelAndCost(o.settings.model);
        }
        R.modelVerified = mv;
        if (!mv.ok) {
          R.error = `生成前复核模型不匹配（目标「${o.settings.model}」，页面实际「${mv.actualModel || '未知'}」），已拦截提交防止误跑错模型`;
          return R;
        }
        if (mv.cost != null) R.settings.cost = mv.cost;
        if (o.maxCost && R.settings.cost != null && R.settings.cost > o.maxCost) {
          R.error = `生成前复核消耗 ${R.settings.cost} 点，超过「${o.settings.model}」上限 ${o.maxCost} 点，已拦截提交`;
          return R;
        }
      }
    }
    // Final check right before handing control back.
    R.summary = L.clean(L.settingsTrigger()?.textContent);
    if (!expectSummary(R.summary)) { R.error = '设置摘要与目标不一致：' + R.summary; return R; }
    if (allImages.length > 0 && L.slotImagesCount() < allImages.length) { R.error = `图片丢失（已放入 ${L.slotImagesCount()}/${allImages.length} 张）`; return R; }
    if (allImages.length > 0 && o.settings?.footage === '帧' && allImages.length <= 2 && L.frameSlotsCount && L.frameSlotsCount() === 0) {
      R.error = '当前要求「帧」模式，但首帧槽位不存在（页面被重置回素材模式）';
      return R;
    }
    const btn = await L.waitFor(() => L.buttonReady(L.generateButton()) && L.generateButton(), 15000);
    if (!btn) { R.error = '生成按钮没有变成可点（不会强制点击）'; return R; }
    R.before = L.mediaState();
    L.captureUnusualBaseline?.();
    R.ok = true; return R;
  }

  function buttonCoords(btn) {
    if (!btn) return null;
    try { btn.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' }); } catch (_) {}
    let r = btn.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return null;
    const vw = window.innerWidth || document.documentElement?.clientWidth || 0;
    const vh = window.innerHeight || document.documentElement?.clientHeight || 0;
    if ((vw > 0 && (r.left < 0 || r.right > vw)) || (vh > 0 && (r.top < 0 || r.bottom > vh))) {
      try { btn.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); } catch (_) {}
      r = btn.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) return null;
    }
    return {
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2),
      width: Math.round(r.width),
      height: Math.round(r.height)
    };
  }

  function editorFromCoords(ed) {
    if (!ed) return null;
    const r = ed.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return null;
    return {
      x: Math.round(r.left + r.width * 0.65),
      y: Math.round(r.top + r.height / 2)
    };
  }

  function dispatchFallbackDomClick(btn, coords) {
    const cx = coords ? coords.x : 0;
    const cy = coords ? coords.y : 0;
    try {
      btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pointerType: 'mouse', isPrimary: true }));
      btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0 }));
      btn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pointerType: 'mouse', isPrimary: true }));
      btn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0 }));
    } catch (_) {}
    btn.click();
  }

  if (o.phase === 'locateClick') {
    const R = { ok: false, clicked: false };
    const wantCount = typeof o.imageCount === 'number'
      ? Math.max(0, o.imageCount)
      : (Array.isArray(o.images) ? o.images.length : (o.endImage && o.endImage.base64 ? 2 : (o.image && o.image.base64 ? 1 : 0)));
    if (L.unusualActivity()) { R.error = '页面出现“异常活动”提示，未点击'; return R; }
    await L.closeOverlays();
    // Dismiss covering tooltips cleanly via Escape / closeOverlays without mutating .cdk-overlay-pane DOM styles
    try {
      const hasTooltip = document.querySelectorAll('mat-tooltip-component, .mdc-tooltip, [role="tooltip"]').length > 0;
      if (hasTooltip) {
        if (typeof KeyboardEvent === 'function') {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true }));
          document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true }));
        }
        await L.closeOverlays();
      }
    } catch (_) {}
    if (wantCount > 0 && L.slotImagesCount() < wantCount) { R.error = `图片丢失（当前 ${L.slotImagesCount()}/${wantCount} 张），未点击`; return R; }
    if (wantCount > 0 && o.settings?.footage === '帧' && wantCount <= 2 && L.frameSlotsCount && L.frameSlotsCount() === 0) {
      R.error = '当前要求「帧」模式，但首帧槽位不存在（页面疑似退回素材模式），未点击';
      return R;
    }
    const bare = t => String(t || '').replace(/\s+/g, '');
    if (o.prompt && !bare(L.editor()?.textContent)) { R.error = '生成词被清空，未点击'; return R; }
    if (o.settings?.requireZeroCost === true) {
      const zv = await L.verifyModelAndZeroCost();
      if (!zv.ok) {
        R.code = zv.code || 'zero_cost_guard_abort';
        R.cost = zv.cost ?? null;
        R.actualModel = zv.actualModel || '';
        R.error = (zv.error || '0 点护栏拦截：点击前复核未通过') + ' [zero_cost_guard_abort]';
        return R;
      }
    }
    if (!expectSummary(L.clean(L.settingsTrigger()?.textContent))) { R.error = '设置已变化，未点击'; return R; }
    const btn = L.generateButton();
    if (!btn) { R.error = '生成按钮不可点，未点击'; return R; }
    try { btn.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' }); } catch (_) {}
    if (!L.buttonReady(btn)) { R.error = '生成按钮不可点，未点击'; return R; }
    const coords = buttonCoords(btn);
    if (!coords) { R.error = '无法定位生成按钮坐标'; return R; }
    R.ok = true;
    R.coords = coords;
    const fromCoords = editorFromCoords(L.editor());
    if (fromCoords) R.fromCoords = fromCoords;
    L.captureUnusualBaseline?.();
    if (o.fallbackDomClick) {
      if (o.hostTrustedClickSupported) {
        return { ok: false, clicked: false, error: 'hostTrustedClick 可用时禁止触发合成点击' };
      }
      dispatchFallbackDomClick(btn, coords); // Exactly one fallback click; the background never repeats this phase.
      R.clicked = true; R.at = new Date().toISOString();
      await L.sleep(1500);
      R.after = L.mediaState();
    }
    return R;
  }

  if (o.phase === 'click') {
    const R = { clicked: false };
    const wantCount = typeof o.imageCount === 'number'
      ? Math.max(0, o.imageCount)
      : (Array.isArray(o.images) ? o.images.length : (o.endImage && o.endImage.base64 ? 2 : (o.image && o.image.base64 ? 1 : 0)));
    if (L.unusualActivity()) { R.error = '页面出现“异常活动”提示，未点击'; return R; }
    if (wantCount > 0 && L.slotImagesCount() < wantCount) { R.error = `图片丢失（当前 ${L.slotImagesCount()}/${wantCount} 张），未点击`; return R; }
    if (wantCount > 0 && o.settings?.footage === '帧' && wantCount <= 2 && L.frameSlotsCount && L.frameSlotsCount() === 0) { R.error = '当前要求「帧」模式，但首帧槽位不存在（页面疑似退回素材模式），未点击'; return R; }
    // Lines of the prompt are separate paragraphs in the editor (no space between them when read back): compare without whitespace.
    const bare = t => String(t || '').replace(/\s+/g, '');
    // Prepare already verified the prompt; here only make sure the box was not emptied in between.
    if (o.prompt && !bare(L.editor()?.textContent)) { R.error = '生成词被清空，未点击'; return R; }
    if (o.settings?.requireZeroCost === true) {
      const zv = await L.verifyModelAndZeroCost();
      if (!zv.ok) {
        R.code = zv.code || 'zero_cost_guard_abort';
        R.cost = zv.cost ?? null;
        R.actualModel = zv.actualModel || '';
        R.error = (zv.error || '0 点护栏拦截：点击前复核未通过') + ' [zero_cost_guard_abort]';
        return R;
      }
    }
    if (!expectSummary(L.clean(L.settingsTrigger()?.textContent))) { R.error = '设置已变化，未点击'; return R; }
    const btn = L.generateButton();
    if (!L.buttonReady(btn)) { R.error = '生成按钮不可点，未点击'; return R; }
    btn.click(); // Exactly one click; the background never repeats this phase.
    R.clicked = true; R.at = new Date().toISOString();
    await L.sleep(1500);
    R.after = L.mediaState();
    return R;
  }
  return { ok: false, error: '未知阶段' };
})();
