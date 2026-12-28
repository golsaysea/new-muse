/* One phase of a single Nano Banana (Flow Image) submission, chosen by window.__bamNbSubmitOpts.phase.
 *  prepare:     disableAgent → clearPromptBox → settings(图片 + Nano Banana model + aspect + count)
 *               → optional 0~4 reference images (素材 chips) → prompt → double-lock model & summary.
 *  locateClick: re-verify prompt/chips/summary/button, return button viewport coordinates { x, y }
 *               for host trusted click (or execute fallback DOM click when requested).
 *  status:      report generation progress, image tiles, pending tiles, and failures. */
(async () => {
  'use strict';
  const L = window.__bamFlowLib;
  const o = window.__bamNbSubmitOpts || window.__bamSubmitOpts || {};
  const RIGHTS = 'Flow 弹出了“此图片的使用权”确认窗口，要在这个账号里手动点一次“我同意”';
  const ONB = 'Flow 弹出了“体验并参与塑造 AI 创意工具”窗口，要在这个账号里手动点一次“下一步”';
  if (!L) return { ok: false, error: '页面助手未加载' };

  if (['credits', 'createProject', 'prepare'].includes(o.phase) && L.onboardingDialog()) await L.dismissOnboarding();
  if (['credits', 'createProject', 'prepare'].includes(o.phase) && L.changeLogDialog()) await L.closeChangeLog();
  if (o.autoOnb !== false && o.phase === 'prepare' && L.rightsDialog()) await L.acceptRights();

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
  if (o.phase === 'imageUrls') return L.imageUrls(o.ids || [], !!o.fetchBytes);
  if (o.phase === 'imageMediaDownload') return L.imageMediaDownload(o.mediaId, o.resolution || '720');

  const ASPECT_ICON = {
    '16:9': 'crop_16_9',
    '4:3': 'crop_landscape',
    '1:1': 'crop_square',
    '3:4': 'crop_portrait',
    '9:16': 'crop_9_16'
  };

  function expectNbSummary(rawSummary) {
    const s = o.settings || {};
    const text = String(rawSummary || '').trim();
    const compact = text.replace(/\s+/g, '').toLowerCase();
    if (!compact) return false;
    if (/(视频|video|影片|動画|動畫|ビデオ)/i.test(compact)) return false;
    if (s.model && !L.modelMatchesStrict(text, s.model)) return false;
    const wantIcon = ASPECT_ICON[s.aspect || '16:9'];
    if (wantIcon && compact.includes('crop_') && !compact.includes(wantIcon.toLowerCase())) return false;
    if (s.count && /x\d/i.test(compact) && !compact.includes(String(s.count).toLowerCase())) return false;
    return true;
  }

  const buildImages = () => {
    if (Array.isArray(o.images) && o.images.length) return o.images.filter(x => x && x.base64).slice(0, 4);
    return [o.image, o.endImage, ...(o.extraImages || [])].filter(x => x && x.base64).slice(0, 4);
  };

  function buttonCoords(btn) {
    if (!btn) return null;
    try { btn.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' }); } catch (_) {}
    const r = btn.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return null;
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

  if (o.phase === 'prepare') {
    const R = { ok: false };
    const allImages = buildImages();
    const promptText = String(o.prompt || '').trim();
    if (!promptText && !allImages.length) {
      R.error = '提示词与参考图不能同时为空';
      return R;
    }
    if (!/\/project\//.test(location.pathname)) { R.error = '当前标签不是 Flow 项目编辑页'; return R; }
    if (L.unusualActivity()) { R.error = '页面出现“异常活动”提示，已停止'; return R; }
    if (L.onboardingDialog()) { R.error = ONB; R.needsHuman = true; return R; }
    if (L.rightsDialog()) { R.error = RIGHTS; R.needsHuman = true; R.human = 'rights'; return R; }
    await L.closeOverlays();

    R.agent = await L.disableAgent();
    if (!R.agent.ok && L.onboardingDialog()) {
      await L.dismissOnboarding();
      R.agent = await L.disableAgent();
    }
    if (!R.agent.ok) {
      if (L.onboardingDialog()) {
        R.error = 'Flow 的“隐私权政策”窗口挡住了页面，没能自动关掉，需要手动点一次';
        R.needsHuman = true;
        R.human = 'onboarding';
        return R;
      }
      R.error = 'Agent 模式无法关闭（无法打开生图设置面板）';
      return R;
    }

    if (L.slotImagesCount() > 0 || L.clean(L.editor()?.textContent)) {
      R.reset = await L.clearPromptBox();
      if (!R.reset.ok) {
        R.error = '清除上一条任务的残留失败（参考图或提示词）';
        return R;
      }
    }

    const s = o.settings || {};
    const want2k = String(s.resolution || '720').trim().toLowerCase() === '2k';
    const panelTarget = {
      mode: '图片',
      model: s.model || 'Nano Banana 3',
      aspect: s.aspect || '16:9',
      count: s.count || 'x1',
      imageResolution: want2k ? '2K' : '1K'
    };

    R.settings = await L.applySettings(panelTarget);
    if (!R.settings.ok) {
      R.error = '生图参数没有全部设置成功：' + (R.settings.failed || '原因未知');
      return R;
    }

    R.images = [];
    for (let idx = 0; idx < allImages.length; idx++) {
      const imgObj = allImages[idx];
      const bin = atob(imgObj.base64);
      const bytes = new Uint8Array(bin.length);
      for (let bi = 0; bi < bin.length; bi++) bytes[bi] = bin.charCodeAt(bi);
      const res = await L.attachSlotImage(bytes, imgObj.name, imgObj.type || 'image/png', idx, '素材');
      R.images.push(res);
      if (!res.ok) {
        if (L.rightsDialog()) { R.error = RIGHTS; R.needsHuman = true; R.human = 'rights'; return R; }
        R.error = `参考图${idx + 1}：` + res.error;
        return R;
      }
    }

    if (promptText) {
      R.prompt = await L.writePrompt(promptText);
      if (!R.prompt.ok && L.onboardingDialog()) { R.error = ONB; R.needsHuman = true; return R; }
      if (!R.prompt.ok) {
        R.error = '提示词写入后读回不一致（读回：' + String(R.prompt.got || '').slice(0, 60) + '）';
        return R;
      }
    }

    if (panelTarget.model && typeof L.verifyModelAndCost === 'function') {
      let mv = await L.verifyModelAndCost(panelTarget.model);
      if (!mv.ok) {
        const retrySet = await L.applySettings(panelTarget);
        if (retrySet.ok) mv = await L.verifyModelAndCost(panelTarget.model);
      }
      R.modelVerified = mv;
      if (!mv.ok) {
        R.error = `生图前复核模型不匹配（目标「${panelTarget.model}」，页面实际「${mv.actualModel || '未知'}」），已拦截提交`;
        return R;
      }
      if (mv.cost != null) R.settings.cost = mv.cost;
    }

    R.summary = L.clean(L.settingsTrigger()?.textContent);
    if (!expectNbSummary(R.summary)) {
      R.error = '生图设置摘要与目标不一致：' + R.summary;
      return R;
    }
    if (L.slotImagesCount() < allImages.length) {
      R.error = `参考图丢失（已挂载 ${L.slotImagesCount()}/${allImages.length} 张）`;
      return R;
    }

    const btn = await L.waitFor(() => L.buttonReady(L.generateButton()) && L.generateButton(), 15000);
    if (!btn) {
      R.error = '生成按钮没有变成可点击状态（不会强制点击）';
      return R;
    }
    R.button = buttonCoords(btn);
    R.before = L.mediaState();
    L.captureUnusualBaseline?.();
    R.ok = true;
    return R;
  }

  if (o.phase === 'locateClick') {
    const R = { ok: false, clicked: false };
    const wantCount = Math.max(0, Number(o.imageCount) || 0);
    if (L.unusualActivity()) { R.error = '页面出现“异常活动”提示，未点击'; return R; }
    await L.closeOverlays();
    if (wantCount > 0 && L.slotImagesCount() < wantCount) {
      R.error = `参考图丢失（当前 ${L.slotImagesCount()}/${wantCount} 张），未点击`;
      return R;
    }
    const bare = t => String(t || '').replace(/\s+/g, '');
    if (o.prompt && String(o.prompt).trim() && !bare(L.editor()?.textContent)) {
      R.error = '提示词被清空，未点击';
      return R;
    }
    const curSum = L.clean(L.settingsTrigger()?.textContent);
    if (!expectNbSummary(curSum)) {
      R.error = '生图设置已变化（' + curSum + '），未点击';
      return R;
    }
    const btn = L.generateButton();
    if (!L.buttonReady(btn)) {
      R.error = '生成按钮不可点击，未点击';
      return R;
    }
    const coords = buttonCoords(btn);
    if (!coords) {
      R.error = '无法定位生成按钮坐标';
      return R;
    }
    R.ok = true;
    R.coords = coords;
    const fromCoords = editorFromCoords(L.editor());
    if (fromCoords) R.fromCoords = fromCoords;
    L.captureUnusualBaseline?.();
    if (o.fallbackDomClick) {
      if (o.hostTrustedClickSupported) {
        return { ok: false, clicked: false, error: 'hostTrustedClick 可用时禁止触发合成点击' };
      }
      btn.click();
      R.clicked = true;
      R.at = new Date().toISOString();
      await L.sleep(1200);
      R.after = L.mediaState();
    }
    return R;
  }

  return { ok: false, error: '未知阶段：' + o.phase };
})();
